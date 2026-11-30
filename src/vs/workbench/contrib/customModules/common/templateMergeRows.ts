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
 * template and the new global version is one row the person can check or uncheck:
 * - components added, removed or changed (with what changed);
 * - the status lifecycle, one row per status added, removed or changed (label, color, category);
 * - the after-run status defaults;
 * - other template settings (name, icon, color, type prompt, type definition, category, enabled).
 * Applying takes only the checked rows; everything else stays as the workspace has it. A removed component that is
 * checked asks Keep / Remove (data is never deleted: existing tickets are not changed).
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

/** The rows that are removed components (checked ones ask Keep / Remove). */
export function removedComponentRows(rows: readonly ITemplateMergeRow[]): ITemplateMergeRow[] {
	return rows.filter(r => r.kind === 'component' && r.change === 'removed');
}

/**
 * The workspace template after applying the checked rows (`selected`, by row key) of the new global version (`to`) to
 * this workspace's template (`from`). A checked removed component is removed only when it is in `removeComponents`
 * (the person chose Remove); otherwise it is kept. Unchecked rows keep the workspace's value. The result records the
 * global version and content it is based on (`basedOnGlobalVersion` / `basedOnGlobalHash`, so the hint does not come
 * back for the same content) and the row keys not taken (`skippedGlobalChanges`).
 */
export function applyMergeRows(from: ICustomModule, to: ICustomModule, rows: readonly ITemplateMergeRow[], selected: ReadonlySet<string>, removeComponents: ReadonlySet<string> = new Set()): ICustomModule {
	const decisions = new Map<string, TemplateStepDecision>();
	for (const r of rows) {
		if (r.kind !== 'component' || !r.step) {
			continue;
		}
		if (!selected.has(r.key)) {
			decisions.set(r.step.key, 'skip');
		} else if (r.change === 'removed') {
			decisions.set(r.step.key, removeComponents.has(r.key) ? 'hide' : 'skip');
		} else {
			decisions.set(r.step.key, 'apply');
		}
	}
	const result = templateFromChoices(to, normalizeTemplateFields(from), decisions);
	const out = result as unknown as Record<string, unknown>;
	const src = from as unknown as Record<string, unknown>;
	// settings: the unchecked ones keep the workspace's value
	for (const r of rows) {
		if (r.kind === 'setting' && r.target && !selected.has(r.key)) {
			if (src[r.target] === undefined) {
				delete out[r.target];
			} else {
				out[r.target] = JSON.parse(JSON.stringify(src[r.target]));
			}
		}
	}
	// statuses: the workspace's lifecycle with the checked status rows applied
	const statusRows = rows.filter(r => r.kind === 'status');
	if (statusRows.length) {
		const oldList = templateStatuses(from), newList = templateStatuses(to);
		const list: IStatusDefinition[] = JSON.parse(JSON.stringify(oldList));
		for (const r of statusRows) {
			if (!selected.has(r.key)) {
				continue;
			}
			const idx = list.findIndex(s => (s.id || '').toLowerCase() === (r.target || '').toLowerCase());
			const next = newList.find(s => (s.id || '').toLowerCase() === (r.target || '').toLowerCase());
			if (r.change === 'removed' && idx >= 0) {
				list.splice(idx, 1);
			} else if (r.change === 'modified' && idx >= 0 && next) {
				list[idx] = JSON.parse(JSON.stringify(next));
			} else if (r.change === 'added' && next) {
				// after the status that comes before it in the new version, when the workspace has it
				const at = newList.indexOf(next);
				let insertAt = list.length;
				for (let i = at - 1; i >= 0; i--) {
					const prevIdx = list.findIndex(s => sameStatus(s, newList[i]));
					if (prevIdx >= 0) {
						insertAt = prevIdx + 1;
						break;
					}
				}
				list.splice(insertAt, 0, JSON.parse(JSON.stringify(next)));
			}
		}
		result.statuses = list;
	}
	const skipped = rows.filter(r => !selected.has(r.key) || (r.change === 'removed' && r.kind === 'component' && !removeComponents.has(r.key))).map(r => r.key);
	if (skipped.length) {
		result.skippedGlobalChanges = skipped;
	} else {
		delete result.skippedGlobalChanges;
	}
	return result;
}
