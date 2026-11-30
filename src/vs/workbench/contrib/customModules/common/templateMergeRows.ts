/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DEFAULT_STATUS_DEFINITIONS, ICustomModule, IStatusDefinition } from '../../entityPersistence/common/entityPersistence.js';
import {
	changedSettings, ITemplateUpdateStep, normalizeTemplateFields, settingDisplayName, stableStringify, TemplateStepDecision, templateUpdateSteps
} from './templateSnapshot.js';
import { templateFromChoices } from './templateVersions.js';

/*
 * UI-57: the rows of the merge panel ("New template version available"): every difference between this workspace's
 * template and the new global version is one row (UI-61: shown aligned and read-only):
 * - components added, removed or changed (with what changed);
 * - the status lifecycle, one row per status added, removed or changed (label, color, category);
 * - the after-run status defaults;
 * - other template settings (name, icon, color, type prompt, type definition, category, enabled).
 * UI-61: the panel is a read-only comparison; "Update to vN" takes the new version as a whole, keeping the items it
 * deleted (hidden or visible, see DeletedItemChoice). Existing tickets are not changed and data is never deleted.
 */

export type MergeRowKind = 'component' | 'status' | 'setting';
export type MergeRowChange = 'added' | 'removed' | 'modified';

export interface ITemplateMergeRow {
	/** `component:<step key>`, `status:<status id>` or `setting:<key>`. */
	readonly key: string;
	readonly kind: MergeRowKind;
	readonly change: MergeRowChange;
	/** e.g. `+ Status: Archived (category Removed)`. */
	readonly label: string;
	/** What changed, e.g. `Python code, time limit`. */
	readonly detail?: string;
	/** Components: the CI-83 step. */
	readonly step?: ITemplateUpdateStep;
	/** Statuses: the status id; settings: the template key. */
	readonly target?: string;
}

const SETTING_ROWS: readonly [string, string][] = [
	['name', 'Name'], ['icon', 'Icon'], ['color', 'Color'], ['prompt', 'Type prompt'], ['description', 'Type definition'],
	['category', 'Category'], ['isDeprecated', 'Enabled / disabled'],
	['statusOnSuccessfulRun', 'After a successful run, set status to'], ['statusOnFailedRun', 'After a failed run, set status to']
];

/** The statuses a template uses (none written: the default lifecycle). */
export function templateStatuses(template: Pick<ICustomModule, 'statuses'>): IStatusDefinition[] {
	return Array.isArray(template.statuses) && template.statuses.length ? template.statuses : DEFAULT_STATUS_DEFINITIONS;
}

function sameStatus(a: IStatusDefinition, b: IStatusDefinition): boolean {
	return (a.id || '').toLowerCase() === (b.id || '').toLowerCase();
}

function emptyish(v: unknown): boolean {
	return v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0);
}

function shortValue(v: unknown): string {
	if (emptyish(v)) {
		return '(none)';
	}
	if (typeof v === 'boolean') {
		return v ? 'yes' : 'no';
	}
	const s = typeof v === 'string' ? v : JSON.stringify(v);
	return s.length > 40 ? `${s.slice(0, 40)}…` : s;
}

/** The status rows: added, removed, and changed (label, color, category) per status id. */
export function statusMergeRows(from: Pick<ICustomModule, 'statuses'>, to: Pick<ICustomModule, 'statuses'>): ITemplateMergeRow[] {
	const a = templateStatuses(from), b = templateStatuses(to);
	const rows: ITemplateMergeRow[] = [];
	for (const s of b) {
		const old = a.find(o => sameStatus(o, s));
		if (!old) {
			rows.push({ key: `status:${s.id}`, kind: 'status', change: 'added', label: `+ Status: ${s.label} (category ${s.category})`, target: s.id });
			continue;
		}
		const parts: string[] = [];
		if (old.label !== s.label) {
			parts.push(`renamed from "${old.label}"`);
		}
		if ((old.color || '').toLowerCase() !== (s.color || '').toLowerCase()) {
			parts.push(`color ${old.color} → ${s.color}`);
		}
		if (old.category !== s.category) {
			parts.push(`category ${old.category} → ${s.category}`);
		}
		if ((old.description || '') !== (s.description || '')) {
			parts.push('description');
		}
		if (parts.length) {
			rows.push({ key: `status:${s.id}`, kind: 'status', change: 'modified', label: `Status: ${s.label}`, detail: parts.join(', '), target: s.id });
		}
	}
	for (const s of a) {
		if (!b.some(n => sameStatus(n, s))) {
			rows.push({ key: `status:${s.id}`, kind: 'status', change: 'removed', label: `\u2212 Status: ${s.label}`, target: s.id });
		}
	}
	return rows;
}

/** Every difference from this workspace's template (`from`) to the new global version (`to`), one row each. */
export function templateMergeRows(from: ICustomModule, to: ICustomModule): ITemplateMergeRow[] {
	const rows: ITemplateMergeRow[] = [];
	for (const step of templateUpdateSteps(normalizeTemplateFields(from), normalizeTemplateFields(to))) {
		const type = step.type ? ` (${step.type})` : '';
		if (step.kind === 'added') {
			rows.push({ key: `component:${step.key}`, kind: 'component', change: 'added', label: `+ Component: ${step.label}${type}`, step });
		} else if (step.kind === 'deleted') {
			rows.push({ key: `component:${step.key}`, kind: 'component', change: 'removed', label: `\u2212 Component: ${step.label}${type}`, step });
		} else {
			const what = [
				...(step.renamedFrom ? [`renamed from "${step.renamedFrom}"`] : []),
				...(step.oldField && step.newField ? changedSettings(step.oldField, step.newField).map(settingDisplayName) : [])
			];
			rows.push({ key: `component:${step.key}`, kind: 'component', change: 'modified', label: `Component: ${step.label}${type}`, detail: what.join(', '), step });
		}
	}
	rows.push(...statusMergeRows(from, to));
	const a = from as unknown as Record<string, unknown>, b = to as unknown as Record<string, unknown>;
	for (const [k, name] of SETTING_ROWS) {
		const va = k === 'isDeprecated' ? !!a[k] : a[k];
		const vb = k === 'isDeprecated' ? !!b[k] : b[k];
		if ((emptyish(va) && emptyish(vb)) || stableStringify(va) === stableStringify(vb)) {
			continue;
		}
		rows.push({
			key: `setting:${k}`, kind: 'setting', change: emptyish(va) ? 'added' : emptyish(vb) ? 'removed' : 'modified',
			label: `${name}: ${shortValue(va)} → ${shortValue(vb)}`, target: k
		});
	}
	return rows;
}

/**
 * UI-61: the workspace user's only choice in the merge panel, for each item (component or status) the new version
 * deleted: `hide` (the default: it stays in the workspace's template but hidden / disabled, so existing tickets keep
 * their data while new tickets do not show it) or `keep` (it stays visible, as it is). Nothing is ever removed.
 */
export type DeletedItemChoice = 'hide' | 'keep';

/** The rows that offer Hide / Keep visible: components and statuses the new version deleted. */
export function isDeletedItemRow(row: ITemplateMergeRow): boolean {
	return row.change === 'removed' && (row.kind === 'component' || row.kind === 'status');
}

/** The counts of the panel header ("3 new · 4 changed · 1 deleted"). */
export function mergeRowCounts(rows: readonly ITemplateMergeRow[]): { added: number; modified: number; removed: number } {
	return {
		added: rows.filter(r => r.change === 'added').length,
		modified: rows.filter(r => r.change === 'modified').length,
		removed: rows.filter(r => r.change === 'removed').length
	};
}

/**
 * UI-61 "Update to vN": this workspace's template becomes exactly the new global version (`to`), plus the components
 * and statuses the new version deleted, each kept where it was: hidden (`disabled` component / `hidden` status, the
 * default) or visible (`deleted` choice `keep`). Every other difference takes the new version. The result records the
 * global version and content it is based on (`basedOnGlobalVersion` / `basedOnGlobalHash`): no hint afterwards.
 */
export function applyTemplateUpdate(from: ICustomModule, to: ICustomModule, rows: readonly ITemplateMergeRow[], deleted: ReadonlyMap<string, DeletedItemChoice> = new Map()): ICustomModule {
	const choiceOf = (r: ITemplateMergeRow): DeletedItemChoice => deleted.get(r.key) ?? 'hide';
	const decisions = new Map<string, TemplateStepDecision>();
	const hideComponents = new Set<string>();
	for (const r of rows) {
		if (r.kind !== 'component' || !r.step) {
			continue;
		}
		if (r.change === 'removed') {
			// kept in the template ('skip' keeps the workspace's component in place); hidden unless "Keep visible"
			decisions.set(r.step.key, 'skip');
			if (choiceOf(r) === 'hide' && r.step.oldField) {
				hideComponents.add(r.step.oldField.id);
			}
		} else {
			decisions.set(r.step.key, 'apply');
		}
	}
	const result = templateFromChoices(to, normalizeTemplateFields(from), decisions);
	if (hideComponents.size && result.fields) {
		result.fields = result.fields.map(f => hideComponents.has(f.id) ? { ...f, disabled: true } : f);
	}
	// statuses: the new version's, plus each deleted one after the status it followed in the workspace's lifecycle
	const statusRows = rows.filter(r => r.kind === 'status');
	if (statusRows.length) {
		const oldList = templateStatuses(from);
		const list: IStatusDefinition[] = JSON.parse(JSON.stringify(templateStatuses(to)));
		for (const r of statusRows.filter(isDeletedItemRow)) {
			const at = oldList.findIndex(s => (s.id || '').toLowerCase() === (r.target || '').toLowerCase());
			if (at < 0) {
				continue;
			}
			let insertAt = 0;
			for (let i = at - 1; i >= 0; i--) {
				const prevIdx = list.findIndex(s => sameStatus(s, oldList[i]));
				if (prevIdx >= 0) {
					insertAt = prevIdx + 1;
					break;
				}
			}
			const kept: IStatusDefinition = JSON.parse(JSON.stringify(oldList[at]));
			if (choiceOf(r) === 'hide') {
				kept.hidden = true;
			} else {
				delete kept.hidden;
			}
			list.splice(insertAt, 0, kept);
		}
		result.statuses = list;
	}
	delete result.skippedGlobalChanges;
	return result;
}
