/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../../base/common/hash.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { DEFAULT_STATUS_DEFINITION_LISTS, ICustomField, ICustomModule, normalizeLegacyFieldTypes } from '../../entityPersistence/common/entityPersistence.js';
import { legacyComponentId, matchSavedComponents } from './componentNames.js';
import { isFreestyleTicketType } from './freestyleTicket.js';
import { parseTemplateYaml } from './templateYaml.js';
import { hasTemplateRuntimeData, isTemplateRuntimeKey, storedHashAliasesOf, TEMPLATE_HASH_ALIASES_KEY, withoutTemplateRuntimeData } from './templateRuntimeData.js';
import { canonicalVoiceClips, externalizeVoiceArchiveEntries, externalizeVoiceFields, writeTicketStoreWithVoiceFiles } from '../../workspacesExplorer/common/ticketVoiceNotes.js';

/*
 * CI-83 (template update policy B): a ticket created from a template keeps a snapshot of the template's component
 * structure in `.agents/template_snapshot.json`. Opening and running the ticket use the snapshot, not the live
 * template; when the live template's hash differs, the ticket page shows "Template changed" with a diff and an
 * "Update to latest template" button. A ticket without a snapshot keeps the old live behaviour.
 *
 * What is snapshotted: the template's `fields` (the components with all their settings). Statuses and the
 * after-run statuses stay live (they are workspace lifecycle, shared by every ticket of the type).
 *
 * Values of components removed by an update go to `.agents/removed_values.json`: not shown as cards, not injected
 * into runs; the ticket page lists them read-only.
 */

export const TEMPLATE_SNAPSHOT_FILE_NAME = 'template_snapshot.json';
export const REMOVED_VALUES_FILE_NAME = 'removed_values.json';
export const TEMPLATE_SNAPSHOT_VERSION = 1;

export type TemplateSnapshotSource = 'created' | 'updated' | 'pinned';

export interface ITemplateSnapshot {
	version: number;
	templateId: string;
	templateName: string;
	icon?: string;
	color?: string;
	/** The template's `updatedAt` when the snapshot was taken. */
	templateUpdatedAt?: number;
	/**
	 * CI-84: the template version (`version` of the template file) the snapshot was taken from. Missing on snapshots
	 * taken before versions existed ("v?"; {@link snapshotTemplateVersion} derives it when the hash matches a known version).
	 */
	templateVersion?: number;
	/** {@link hashTemplateFields} of `fields`. */
	hash: string;
	/** ISO time the snapshot was taken. */
	takenAt: string;
	source: TemplateSnapshotSource;
	/** "Ignore": the live template hash the person chose not to update to (the notice is hidden while it stays). */
	ignoredHash?: string;
	/**
	 * CI-99: the "vN available" hint dismissed ("Dismiss: keep using v1") for this workspace version (number and
	 * components hash); the hint comes back when the workspace's template becomes another version.
	 */
	dismissedTemplateVersion?: number;
	dismissedTemplateHash?: string;
	fields: ICustomField[];
}

export interface IRemovedValue {
	label: string;
	id?: string;
	type?: string;
	value: string;
	/** ISO time of the update that removed the component. */
	removedAt: string;
}

/** Marks a snapshot component kept "as Legacy" after the template removed it: shown read-only, never run. */
export const TEMPLATE_LEGACY_KEY = 'templateLegacy';

export function isLegacyComponent(field: ICustomField): boolean {
	return Reflect.get(field, TEMPLATE_LEGACY_KEY) === true;
}

/** The components of a snapshot that are template components (Legacy cards left out). */
export function structuralFields(fields: readonly ICustomField[]): ICustomField[] {
	return fields.filter(f => !isLegacyComponent(f));
}

/** Ticket types that never get a snapshot: built-in containers, Freestyle, Sub-Workflow, workflow and agent tickets. */
const NON_TEMPLATE_TYPES = new Set(['workspace', 'folder', 'file', 'sub_workflow', 'workflow', 'agent']);

export function isSnapshotTicketType(type: string | undefined): boolean {
	const t = (type || '').trim().toLowerCase();
	return !!t && !NON_TEMPLATE_TYPES.has(t) && !isFreestyleTicketType(t);
}

/**
 * The run results the structure left out before CI-149 (the content hashes stored before CI-149 were computed without
 * these only: {@link legacyTemplateContentHash}). Since CI-149 every {@link TEMPLATE_RUNTIME_ONLY_KEYS} key is left out.
 */
const LEGACY_TRANSIENT_FIELD_KEYS = new Set([
	'lastSentPrompt', 'lastSentPayload', 'lastExecutionLog', 'lastExecutionOutput', 'lastExecutionStatus', 'lastExecutionDurationMs',
	'lastExecutedAt', 'lastExecutionExitCode', 'pythonOutput', 'pythonResult', 'pythonStructuredData', 'structuredData',
	'debugPromptOutput', 'debugSqlOutput', 'debugOutput', 'checkLastResult', 'lastResolvedUrl'
]);

/**
 * The template's components as snapshotted: legacy types renamed, run results dropped (CI-149: every
 * {@link TEMPLATE_RUNTIME_ONLY_KEYS} key, so a new ticket never starts with another run's audio, rows or responses),
 * every component with an id.
 */
export function normalizeTemplateFields(template: unknown): ICustomField[] {
	return normalizeFields(template, false);
}

function normalizeFields(template: unknown, legacy: boolean): ICustomField[] {
	if (!template || typeof template !== 'object' || Array.isArray(template)) {
		return [];
	}
	const raw = (template as { fields?: unknown }).fields;
	if (!Array.isArray(raw)) {
		return [];
	}
	const fields: ICustomField[] = normalizeLegacyFieldTypes(JSON.parse(JSON.stringify(raw.filter(f => !!f && typeof f === 'object' && !Array.isArray(f)))));
	const used = new Set<string>();
	fields.forEach((f, idx) => {
		for (const k of Object.keys(f)) {
			if (legacy ? LEGACY_TRANSIENT_FIELD_KEYS.has(k) : (isTemplateRuntimeKey(k) || LEGACY_TRANSIENT_FIELD_KEYS.has(k))) {
				Reflect.deleteProperty(f, k);
			}
		}
		const id = (typeof f.id === 'string' ? f.id : '').trim();
		if (id && !used.has(id.toLowerCase())) {
			used.add(id.toLowerCase());
			return;
		}
		const base = legacyComponentId(String(f.label || f.type || `field_${idx + 1}`)) || `field_${idx + 1}`;
		let candidate = base;
		let n = 2;
		while (used.has(candidate.toLowerCase())) {
			candidate = `${base}_${n++}`;
		}
		f.id = candidate;
		used.add(candidate.toLowerCase());
	});
	return fields;
}

/** JSON with object keys sorted (undefined members dropped): equal structures give equal text. */
export function stableStringify(value: unknown): string {
	if (value === undefined) {
		return 'null';
	}
	if (value === null || typeof value !== 'object') {
		return JSON.stringify(value) ?? 'null';
	}
	if (Array.isArray(value)) {
		return `[${value.map(v => stableStringify(v)).join(',')}]`;
	}
	const obj = value as Record<string, unknown>;
	const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort();
	return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

/** Settings whose `false` means the same as not set (the designer writes them out when it saves). */
const FALSE_IS_UNSET = new Set(['pythonLocked', 'required', 'disabled', 'ignoreError', 'outputVariableManual', 'isDeprecated']);

function autoVariableName(label: string | undefined): string {
	return (label || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

/**
 * A component without the settings that mean "not set": '' / null / [], `false` of {@link FALSE_IS_UNSET}, and an
 * `outputVariableName` equal to the automatic one. Opening and saving a template in the designer writes such defaults
 * out; they must not count as a template change.
 */
export function canonicalTemplateField(field: ICustomField): Record<string, unknown> {
	return canonicalField(field, false);
}

/** `legacy`: run results count (how hashes were computed before CI-149). */
function canonicalField(field: ICustomField, legacy: boolean): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(field)) {
		// CI-149: run results are never content (also in snapshots written before CI-149)
		if (!legacy && isTemplateRuntimeKey(k)) {
			continue;
		}
		if (v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (v === false && FALSE_IS_UNSET.has(k))) {
			continue;
		}
		if (k === 'outputVariableName' && typeof v === 'string' && v === autoVariableName(field.label)) {
			continue;
		}
		if (k === 'voiceClips' && Array.isArray(v)) {
			// CI-92: a snapshot keeps the recordings as files, the template inline: the same clips
			out[k] = canonicalVoiceClips(v);
			continue;
		}
		out[k] = v;
	}
	return out;
}

/** Content hash of a component structure (SHA-1 of {@link stableStringify} of the canonical components). */
export function hashTemplateFields(fields: readonly ICustomField[]): string {
	const sha = new StringSHA1();
	sha.update(stableStringify(fields.map(f => canonicalField(f, false))));
	return sha.digest();
}

/** CI-84: a template's version: its integer `version` (1 or more); missing or invalid means 1. */
export function templateVersionOf(template: { version?: unknown } | null | undefined): number {
	const v = template?.version;
	return typeof v === 'number' && Number.isInteger(v) && v >= 1 ? v : 1;
}

/** CI-84: "v3", or "v?" when unknown. */
export function versionLabel(version: number | undefined): string {
	return typeof version === 'number' ? `v${version}` : 'v?';
}

export function createTemplateSnapshot(template: Pick<ICustomModule, 'id' | 'name' | 'icon' | 'color' | 'updatedAt' | 'version'> & { fields?: unknown }, source: TemplateSnapshotSource, now: Date = new Date()): ITemplateSnapshot {
	const fields = normalizeTemplateFields(template);
	return {
		version: TEMPLATE_SNAPSHOT_VERSION,
		templateId: template.id,
		templateName: template.name || template.id,
		...(template.icon ? { icon: template.icon } : {}),
		...(template.color ? { color: template.color } : {}),
		...(typeof template.updatedAt === 'number' ? { templateUpdatedAt: template.updatedAt } : {}),
		templateVersion: templateVersionOf(template),
		hash: hashTemplateFields(fields),
		takenAt: now.toISOString(),
		source,
		fields
	};
}

/**
 * The template module a snapshot ticket opens and runs with: live module properties (or the snapshot's), snapshot
 * fields. Legacy cards are included only for the ticket page (`includeLegacy`): runs never see them.
 */
export function moduleFromSnapshot<T extends object>(snapshot: ITemplateSnapshot, live: T | null | undefined, includeLegacy = false): T & { fields: ICustomField[] } {
	const base = (live ?? { id: snapshot.templateId, name: snapshot.templateName, icon: snapshot.icon, color: snapshot.color || '#38bdf8' }) as T;
	const fields = includeLegacy ? snapshot.fields : structuralFields(snapshot.fields);
	return { ...base, fields: JSON.parse(JSON.stringify(fields)) };
}

// ---------------------------------------------------------------------------------------------------------------------
// Matching and diff
// ---------------------------------------------------------------------------------------------------------------------

export interface ITemplateFieldPair {
	readonly old: ICustomField;
	readonly new: ICustomField;
	readonly oldIndex: number;
	readonly newIndex: number;
}

export interface ITemplateFieldMatch {
	readonly pairs: ITemplateFieldPair[];
	readonly added: { field: ICustomField; index: number }[];
	readonly removed: { field: ICustomField; index: number }[];
}

function sameText(a: string | undefined, b: string | undefined): boolean {
	return (a || '').trim().toLowerCase() === (b || '').trim().toLowerCase();
}

function previousLabelsOf(field: ICustomField): string[] {
	const prev = (field as ICustomField & { previousLabels?: unknown }).previousLabels;
	return Array.isArray(prev) ? prev.filter((p): p is string => typeof p === 'string') : [];
}

/** Which old component each new component is: CI-82's id → label matching, then the new component's `previousLabels`. */
export function matchTemplateFields(oldFields: readonly ICustomField[], newFields: readonly ICustomField[]): ITemplateFieldMatch {
	const matches = matchSavedComponents(oldFields, newFields);
	const claimed = new Set<ICustomField>();
	const pairOf = new Map<ICustomField, ICustomField>();
	for (const [candidate, found] of matches) {
		if (found) {
			claimed.add(found);
			pairOf.set(candidate, found);
		}
	}
	for (const candidate of newFields) {
		if (pairOf.has(candidate)) {
			continue;
		}
		const prevs = previousLabelsOf(candidate);
		const found = prevs.length ? oldFields.find(o => !claimed.has(o) && prevs.some(p => sameText(p, o.label))) : undefined;
		if (found) {
			claimed.add(found);
			pairOf.set(candidate, found);
		}
	}
	const pairs: ITemplateFieldPair[] = [];
	const added: { field: ICustomField; index: number }[] = [];
	newFields.forEach((f, newIndex) => {
		const o = pairOf.get(f);
		if (o) {
			pairs.push({ old: o, new: f, oldIndex: oldFields.indexOf(o), newIndex });
		} else {
			added.push({ field: f, index: newIndex });
		}
	});
	const removed = oldFields.map((field, index) => ({ field, index })).filter(e => !claimed.has(e.field));
	return { pairs, added, removed };
}

/** Indices (into `seq`) of one longest increasing subsequence. */
function longestIncreasing(seq: readonly number[]): Set<number> {
	const tails: number[] = [];
	const prev: number[] = new Array(seq.length).fill(-1);
	for (let i = 0; i < seq.length; i++) {
		let lo = 0, hi = tails.length;
		while (lo < hi) {
			const mid = (lo + hi) >> 1;
			if (seq[tails[mid]] < seq[i]) { lo = mid + 1; } else { hi = mid; }
		}
		prev[i] = lo > 0 ? tails[lo - 1] : -1;
		tails[lo] = i;
	}
	const result = new Set<number>();
	let k = tails.length ? tails[tails.length - 1] : -1;
	while (k >= 0) {
		result.add(k);
		k = prev[k];
	}
	return result;
}

const IDENTITY_KEYS = new Set(['id', 'label', 'previousLabels']);

/** Setting names shown in the diff (anything else shows its key). */
const SETTING_NAMES: Record<string, string> = {
	type: 'type', pythonCode: 'Python code', defaultContent: 'default value', defaultValue: 'default value', options: 'options',
	pythonPath: 'Python path', pythonEnvMode: 'Python environment', pythonTimeLimitSec: 'time limit', externalScripts: 'external scripts',
	checkValue: 'Check value', checkCriteria: 'Check condition', checkMode: 'Check mode', outputVariableName: 'variable name',
	defaultUserPrompt: 'user prompt', defaultUserPrompts: 'user prompts', targetModel: 'model', targetProvider: 'provider',
	defaultUrl: 'URL', ignoreError: 'Ignore error', disabled: 'disabled', required: 'required', itemFields: 'item fields',
	outputSpecs: 'outputs', parameters: 'parameters', tableColumns: 'table columns', buttons: 'buttons'
};

export function settingDisplayName(key: string): string {
	return SETTING_NAMES[key] ?? key;
}

function isEmptyish(v: unknown): boolean {
	return v === undefined || v === null || v === '';
}

/** Equal settings: undefined, null and '' are the same; otherwise structural equality. */
export function sameSetting(a: unknown, b: unknown): boolean {
	if (isEmptyish(a) && isEmptyish(b)) {
		return true;
	}
	return stableStringify(a) === stableStringify(b);
}

/** Keys whose values differ between two versions of a component (identity keys excluded). */
export function changedSettings(oldField: ICustomField, newField: ICustomField): string[] {
	const a = canonicalTemplateField(oldField);
	const b = canonicalTemplateField(newField);
	const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
	const changed: string[] = [];
	for (const k of keys) {
		if (!IDENTITY_KEYS.has(k) && !sameSetting(a[k], b[k])) {
			changed.push(k);
		}
	}
	return changed.sort();
}

export type TemplateDiffKind = 'added' | 'removed' | 'renamed' | 'moved' | 'changed';

export interface ITemplateDiffEntry {
	readonly kind: TemplateDiffKind;
	/** The component's current label (for removed: its old label). */
	readonly label: string;
	readonly oldLabel?: string;
	readonly type?: string;
	/** For `changed`: the setting keys. */
	readonly settings?: string[];
}

/** Added / removed / renamed / moved / settings changed, per component, in the new template's order (removed last). */
export function diffTemplateFields(oldFields: readonly ICustomField[], newFields: readonly ICustomField[]): ITemplateDiffEntry[] {
	const { pairs, added, removed } = matchTemplateFields(oldFields, newFields);
	const inOrder = longestIncreasing(pairs.map(p => p.oldIndex));
	const byNewIndex: { index: number; entries: ITemplateDiffEntry[] }[] = [];
	pairs.forEach((p, i) => {
		const label = p.new.label || p.new.id;
		const entries: ITemplateDiffEntry[] = [];
		const oldLabel = p.old.label || p.old.id;
		if (oldLabel !== label) {
			entries.push({ kind: 'renamed', label, oldLabel, type: p.new.type });
		}
		if (!inOrder.has(i)) {
			entries.push({ kind: 'moved', label, type: p.new.type });
		}
		const settings = changedSettings(p.old, p.new);
		if (settings.length) {
			entries.push({ kind: 'changed', label, type: p.new.type, settings });
		}
		byNewIndex.push({ index: p.newIndex, entries });
	});
	for (const a of added) {
		byNewIndex.push({ index: a.index, entries: [{ kind: 'added', label: a.field.label || a.field.id, type: a.field.type }] });
	}
	byNewIndex.sort((x, y) => x.index - y.index);
	const result = byNewIndex.flatMap(e => e.entries);
	for (const r of removed) {
		result.push({ kind: 'removed', label: r.field.label || r.field.id, type: r.field.type });
	}
	return result;
}

/** One line of the readable diff, e.g. `Renamed "Notes" → "Remarks"`. */
export function describeTemplateDiffEntry(e: ITemplateDiffEntry): string {
	const t = e.type ? ` (${e.type})` : '';
	switch (e.kind) {
		case 'added': return `Added "${e.label}"${t}`;
		case 'removed': return `Removed "${e.label}"${t}`;
		case 'renamed': return `Renamed "${e.oldLabel}" → "${e.label}"`;
		case 'moved': return `Moved "${e.label}"`;
		case 'changed': return `Changed "${e.label}": ${(e.settings || []).map(settingDisplayName).join(', ')}`;
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Update mapping
// ---------------------------------------------------------------------------------------------------------------------

type SettingGetter = string | ((f: ICustomField) => unknown);

/** Ticket value property ← template component setting, where the names differ (CI-83 update mapping). */
const VALUE_SETTING_ALIASES: Record<string, ReadonlyArray<readonly [string, SettingGetter]>> = {
	python: [['code', f => f.pythonCode ?? f.defaultContent]],
	prompt: [
		['preInjectedPrompt', 'defaultContent'],
		['userPrompt', 'defaultUserPrompt'],
		['userPrompts', f => (Array.isArray(f.defaultUserPrompts) && f.defaultUserPrompts.length > 0) ? f.defaultUserPrompts : [f.defaultUserPrompt || '']]
	],
	tts: [['text', 'defaultContent'], ['displayText', 'ttsDisplayText']],
	browser: [['url', 'defaultUrl']],
	table: [['columns', 'tableColumns'], ['dbEngine', 'tableDbEngine'], ['dbPath', 'tableDbPath'], ['tableName', 'tableDbTableName'], ['sqlQuery', 'tableSqlQuery']]
};

/** Ticket value properties that are run results / state, never settings. */
const VALUE_RESULT_KEYS = new Set(['output', 'result', 'exitCode', 'durationMs', 'history', 'content', 'interpolatedCode', 'checkLastResult', 'rows', 'sqlOutput', 'prompt']);

/** Components whose ticket value is the plain value itself (its template default is `defaultContent`). */
const PLAIN_VALUE_TYPES = new Set(['text', 'textarea', 'select', 'single_select', 'multiselect', 'tags', 'number', 'date', 'time', 'datetime',
	'date_range', 'time_range', 'datetime_range', 'switch', 'boolean', 'url', 'email', 'markdown', 'rich_text']);

function getSetting(field: ICustomField, getter: SettingGetter): unknown {
	return typeof getter === 'string' ? Reflect.get(field, getter) : getter(field);
}

function settingNameOf(getter: SettingGetter, valueKey: string): string {
	return typeof getter === 'string' ? getter : (valueKey === 'code' ? 'pythonCode' : valueKey);
}

export interface ITemplateSettingNote {
	readonly label: string;
	readonly setting: string;
}

export interface ITemplateUpdatePlan {
	/** The ticket's new values (ticket.md "Self Defined Data Value"), in the original order. */
	readonly values: Record<string, string>;
	/** Values of removed components, for the archive. */
	readonly removed: { label: string; id?: string; type?: string; value: string }[];
	readonly renamed: { from: string; to: string }[];
	/** Settings the ticket had not changed: they take the new template value. */
	readonly updatedSettings: ITemplateSettingNote[];
	/** Settings the ticket changed: its value is kept ("kept your change"). */
	readonly keptSettings: ITemplateSettingNote[];
}

function findValueKey(values: Record<string, string>, field: ICustomField, taken: Set<string>): string | undefined {
	const keys = Object.keys(values).filter(k => !taken.has(k));
	const candidates = [field.label, field.id, ...previousLabelsOf(field)].filter((c): c is string => !!c);
	for (const c of candidates) {
		if (keys.includes(c)) {
			return c;
		}
	}
	const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, ' ').trim();
	for (const c of candidates) {
		const k = keys.find(key => norm(key) === norm(c));
		if (k) {
			return k;
		}
	}
	return undefined;
}

function mapValueSettings(value: string, oldField: ICustomField, newField: ICustomField, label: string, updated: ITemplateSettingNote[], kept: ITemplateSettingNote[]): string {
	const type = String(newField.type || oldField.type || '');
	const trimmed = value.trim();
	if (trimmed.startsWith('{')) {
		let obj: Record<string, unknown> | undefined;
		try {
			const parsed = JSON.parse(trimmed);
			obj = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
		} catch { /* not JSON: a plain value */ }
		if (obj) {
			const mappings: (readonly [string, SettingGetter])[] = [...(VALUE_SETTING_ALIASES[type] ?? [])];
			const aliased = new Set(mappings.map(m => m[0]));
			for (const k of Object.keys(obj)) {
				if (!aliased.has(k) && !VALUE_RESULT_KEYS.has(k) && !k.startsWith('last') && !IDENTITY_KEYS.has(k) && k !== 'type'
					&& (Reflect.has(oldField, k) || Reflect.has(newField, k))) {
					mappings.push([k, k]);
				}
			}
			let changed = false;
			for (const [valueKey, getter] of mappings) {
				if (!Reflect.has(obj, valueKey)) {
					continue; // not stored in the ticket: it follows the structure (the snapshot)
				}
				const oldDefault = getSetting(oldField, getter);
				const newDefault = getSetting(newField, getter);
				if (sameSetting(oldDefault, newDefault)) {
					continue;
				}
				const note = { label, setting: settingNameOf(getter, valueKey) };
				if (sameSetting(obj[valueKey], oldDefault)) {
					if (newDefault === undefined) {
						delete obj[valueKey];
					} else {
						obj[valueKey] = newDefault;
					}
					changed = true;
					updated.push(note);
				} else {
					kept.push(note);
				}
			}
			return changed ? JSON.stringify(obj) : value;
		}
	}
	if (PLAIN_VALUE_TYPES.has(type)) {
		const oldDefault = oldField.defaultContent ?? oldField.defaultValue;
		const newDefault = newField.defaultContent ?? newField.defaultValue;
		if (!sameSetting(oldDefault, newDefault)) {
			const note = { label, setting: 'defaultContent' };
			if (sameSetting(value, oldDefault)) {
				updated.push(note);
				return newDefault === undefined || newDefault === null ? '' : String(newDefault);
			}
			kept.push(note);
		}
	}
	return value;
}

/**
 * Every change applied (deleted components hidden, i.e. archived): what "Update to latest template" does when the
 * person applies every step.
 */
export function planTemplateUpdate(values: Record<string, string>, oldFields: readonly ICustomField[], newFields: readonly ICustomField[]): ITemplateDecisionResult {
	const decisions = new Map<string, TemplateStepDecision>(templateUpdateSteps(oldFields, newFields).map(s => [s.key, s.kind === 'deleted' ? 'hide' : 'apply']));
	return applyTemplateDecisions(values, oldFields, newFields, decisions);
}

/**
 * The values a run of a snapshot ticket injects: archived (removed) components' values are never injected, even
 * when a stale write put them back into ticket.md, unless a component of the structure still has that name.
 */
export function filterRunValues(values: Record<string, string>, fields: readonly ICustomField[], removed: readonly Pick<IRemovedValue, 'label'>[]): Record<string, string> {
	const legacy = fields.filter(isLegacyComponent);
	fields = structuralFields(fields);
	removed = [...removed, ...legacy.map(f => ({ label: f.label || f.id }))];
	if (removed.length === 0) {
		return values;
	}
	const norm = (s: string) => s.toLowerCase().replace(/[_\s]+/g, ' ').trim();
	const live = new Set<string>();
	for (const f of fields) {
		for (const n of [f.label, f.id]) {
			if (n) {
				live.add(norm(n));
			}
		}
	}
	const dropped = new Set(removed.map(r => norm(r.label)).filter(n => !live.has(n)));
	const result: Record<string, string> = {};
	for (const [k, v] of Object.entries(values)) {
		if (!dropped.has(norm(k))) {
			result[k] = v;
		}
	}
	return result;
}

// ---------------------------------------------------------------------------------------------------------------------
// ticket.md values
// ---------------------------------------------------------------------------------------------------------------------

/** The "Self Defined Data Value" entries of a ticket.md (single-line values, as the app writes them). */
export function parseTicketValues(content: string): Record<string, string> {
	const values: Record<string, string> = {};
	const lines = content.split(/\r?\n/);
	let inValues = false;
	for (const line of lines) {
		if (/^-\s*\*\*Self Defined Data Value\*\*:/.test(line)) {
			inValues = true;
			continue;
		}
		if (!inValues) {
			continue;
		}
		const m = line.match(/^\s+-\s*\*\*([^*]+)\*\*:\s?(.*)$/);
		if (m) {
			values[m[1].trim()] = m[2].trim();
			continue;
		}
		if (line.trim() === '') {
			continue;
		}
		break;
	}
	return values;
}

/** The ticket.md with its "Self Defined Data Value" entries replaced by `values` (other lines untouched). */
export function replaceTicketValues(content: string, values: Record<string, string>): string {
	const lines = content.split(/\r?\n/);
	const entries = Object.entries(values).map(([k, v]) => `  - **${k}**: ${String(v ?? '').trim().replace(/\r?\n/g, ' ')}`);
	const header = entries.length ? '- **Self Defined Data Value**:' : '- **Self Defined Data Value**: None';
	const idx = lines.findIndex(l => /^-\s*\*\*Self Defined Data Value\*\*:/.test(l));
	if (idx === -1) {
		const sectionIdx = lines.findIndex(l => l.startsWith('### Self Defined Data'));
		if (sectionIdx === -1) {
			return [...lines, '', '### Self Defined Data (If any)', header, ...entries, ''].join('\n');
		}
		lines.splice(sectionIdx + 1, 0, header, ...entries);
		return lines.join('\n');
	}
	let end = idx + 1;
	while (end < lines.length && (/^\s+-\s*\*\*[^*]+\*\*:/.test(lines[end]))) {
		end++;
	}
	lines.splice(idx, end - idx, header, ...entries);
	return lines.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------------------------------

export function templateSnapshotUri(ticketFolder: URI): URI {
	return URI.joinPath(ticketFolder, '.agents', TEMPLATE_SNAPSHOT_FILE_NAME);
}

export function removedValuesUri(ticketFolder: URI): URI {
	return URI.joinPath(ticketFolder, '.agents', REMOVED_VALUES_FILE_NAME);
}

function isSnapshot(value: unknown): value is ITemplateSnapshot {
	if (!value || typeof value !== 'object') {
		return false;
	}
	const v = value as Partial<ITemplateSnapshot>;
	return typeof v.templateId === 'string' && typeof v.hash === 'string' && Array.isArray(v.fields);
}

/** The ticket's snapshot, or `undefined` (no snapshot: the ticket keeps the old live behaviour). */
export async function readTemplateSnapshot(fileService: IFileService, ticketFolder: URI): Promise<ITemplateSnapshot | undefined> {
	try {
		const uri = templateSnapshotUri(ticketFolder);
		if (!await fileService.exists(uri)) {
			return undefined;
		}
		const parsed: unknown = JSON.parse((await fileService.readFile(uri)).value.toString());
		return isSnapshot(parsed) ? parsed : undefined;
	} catch {
		return undefined;
	}
}

export async function writeTemplateSnapshot(fileService: IFileService, ticketFolder: URI, snapshot: ITemplateSnapshot): Promise<void> {
	// CI-92: default Voice Note recordings of the template are files in the ticket folder (the clips keep references)
	await writeTicketStoreWithVoiceFiles(fileService, ticketFolder, templateSnapshotUri(ticketFolder), builder => {
		const copy = JSON.parse(JSON.stringify(snapshot)) as ITemplateSnapshot;
		externalizeVoiceFields(copy.fields, builder);
		return JSON.stringify(copy, null, '\t') + '\n';
	}, false);
}

export async function readRemovedValues(fileService: IFileService, ticketFolder: URI): Promise<IRemovedValue[]> {
	try {
		const uri = removedValuesUri(ticketFolder);
		if (!await fileService.exists(uri)) {
			return [];
		}
		const parsed = JSON.parse((await fileService.readFile(uri)).value.toString()) as { entries?: unknown };
		return Array.isArray(parsed?.entries)
			? parsed.entries.filter((e): e is IRemovedValue => !!e && typeof e === 'object' && typeof (e as IRemovedValue).label === 'string')
			: [];
	} catch {
		return [];
	}
}

/** CI-85: replaces the archive (an archived value restored by a version change leaves it). */
export async function writeRemovedValues(fileService: IFileService, ticketFolder: URI, entries: readonly IRemovedValue[]): Promise<void> {
	await writeRemovedValuesFile(fileService, ticketFolder, entries);
}

/** CI-92: archived Voice Note values keep their recordings as files in the ticket folder. Never removes recordings. */
async function writeRemovedValuesFile(fileService: IFileService, ticketFolder: URI, entries: readonly IRemovedValue[]): Promise<void> {
	await writeTicketStoreWithVoiceFiles(fileService, ticketFolder, removedValuesUri(ticketFolder), builder => {
		const copy = JSON.parse(JSON.stringify(entries)) as IRemovedValue[];
		externalizeVoiceArchiveEntries(copy, builder);
		return JSON.stringify({ version: 1, entries: copy }, null, '\t') + '\n';
	}, false);
}

/** CI-85: the archived value of a component that comes back (by id, then by label or a previous label); -1 when none. */
export function findArchivedValue(entries: readonly IRemovedValue[], field: ICustomField): number {
	const names = [field.label, field.id, ...previousLabelsOf(field)].filter((n): n is string => !!n);
	for (let i = entries.length - 1; i >= 0; i--) {
		if (field.id && entries[i].id === field.id) {
			return i;
		}
	}
	for (let i = entries.length - 1; i >= 0; i--) {
		if (names.some(n => sameText(n, entries[i].label))) {
			return i;
		}
	}
	return -1;
}

export async function appendRemovedValues(fileService: IFileService, ticketFolder: URI, entries: readonly IRemovedValue[]): Promise<void> {
	if (entries.length === 0) {
		return;
	}
	const all = [...await readRemovedValues(fileService, ticketFolder), ...entries];
	await writeRemovedValuesFile(fileService, ticketFolder, all);
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-84 / CI-87: content hash, history folders, the last versioned (saved) content
// ---------------------------------------------------------------------------------------------------------------------

export const TEMPLATE_HISTORY_DIR_NAME = 'entity_type_history';

/** Template keys that are bookkeeping, not content: they never change the content hash. */
const TEMPLATE_META_KEYS = new Set(['updatedAt', 'storageScope', 'version', 'basedOnGlobalVersion', 'basedOnGlobalHash', 'localVariant', 'skippedGlobalVersion', 'skippedGlobalHash', 'skippedGlobalChanges', 'versionHash', TEMPLATE_HASH_ALIASES_KEY]);

/**
 * CI-84: hash of everything a template defines (components canonicalised like the snapshot hash; bookkeeping keys left
 * out). CI-149: run results ({@link TEMPLATE_RUNTIME_ONLY_KEYS}) are not content either.
 */
export function templateContentHash(template: object): string {
	return contentHash(template, false);
}

/**
 * CI-149: the content hash as computed before CI-149 (run results such as inline audio or cached query rows counted as
 * content); undefined when it is the same as {@link templateContentHash} (the template has no such run results).
 * Hashes stored before CI-149 (`versionHash`, a copy's `basedOnGlobalHash`, `skippedGlobalHash`) are this hash.
 */
export function legacyTemplateContentHash(template: object): string | undefined {
	if (!hasTemplateRuntimeData(template)) {
		return undefined;
	}
	const legacy = contentHash(template, true);
	return legacy === contentHash(template, false) ? undefined : legacy;
}

/**
 * CI-149: other hashes that stand for this template's current content: its pre-CI-149 hash while it still carries run
 * results, and the hashes it had before its run results were removed ({@link TEMPLATE_HASH_ALIASES_KEY}, written by the
 * save that removed them or by the cleanup script).
 */
export function templateHashAliases(template: object): string[] {
	const current = templateContentHash(template);
	const legacy = legacyTemplateContentHash(template);
	return [...new Set([...(legacy ? [legacy] : []), ...storedHashAliasesOf(template)])].filter(h => h !== current);
}

/** CI-149: `hash` stands for the template's current content (its content hash or one of its {@link templateHashAliases}). */
export function isTemplateContentHash(template: object, hash: string | undefined): boolean {
	return !!hash && (hash === templateContentHash(template) || templateHashAliases(template).includes(hash));
}

/**
 * CI-149: a template just read from its file whose `versionHash` is one of its {@link templateHashAliases} gets its
 * current content hash as `versionHash` (in memory), so later edits of the loaded module compare with the right hash.
 */
export function resolveVersionHashAlias(template: object): void {
	const h = Reflect.get(template, 'versionHash');
	if (typeof h !== 'string' || !h || (!hasTemplateRuntimeData(template) && storedHashAliasesOf(template).length === 0)) {
		return;
	}
	const current = templateContentHash(template);
	if (h !== current && templateHashAliases(template).includes(h)) {
		Reflect.set(template, 'versionHash', current);
	}
}

/** At most this many aliases are kept in a file. */
const MAX_HASH_ALIASES = 8;

/**
 * CI-149: the aliases a template file written with `next` keeps: hashes that stood for `next`'s content (its pre-CI-149
 * hash), and, when `next` has the content of the file it replaces (`existing`), that file's aliases. Empty when none.
 */
export function carriedHashAliases(next: object, existing: object | null | undefined): string[] {
	const nextHash = templateContentHash(next);
	// `next`'s own stored aliases may be stale (an edited module keeps the key it was loaded with): only its pre-CI-149
	// hash counts; stored aliases come from the file it replaces, when that has the same content
	const legacy = legacyTemplateContentHash(next);
	const fromNext = legacy ? [legacy] : [];
	const fromExisting = existing && templateContentHash(existing) === nextHash ? templateHashAliases(existing) : [];
	return [...new Set([...fromNext, ...fromExisting])].filter(h => h !== nextHash).slice(-MAX_HASH_ALIASES);
}

/**
 * CI-149: the data to write for a template file: `next` without run results ({@link withoutTemplateRuntimeData}) and
 * with the hashes that still stand for its content ({@link carriedHashAliases}; `existing`: the file it replaces, when
 * known). Use it for every template file written (designer, AI tools, workspace copies, history, restores).
 */
export function withoutRuntimeDataForWrite<T extends object>(next: T, existing?: object | null): T {
	const plain = (t: object | null | undefined) => !t || (!hasTemplateRuntimeData(t) && storedHashAliasesOf(t).length === 0);
	if (plain(next) && plain(existing)) {
		return next;
	}
	const aliases = carriedHashAliases(next, existing === undefined ? next : existing);
	const out: T = { ...withoutTemplateRuntimeData(next) };
	if (aliases.length) {
		Reflect.set(out, TEMPLATE_HASH_ALIASES_KEY, aliases);
	} else {
		Reflect.deleteProperty(out, TEMPLATE_HASH_ALIASES_KEY);
	}
	return out;
}

function contentHash(template: object, legacy: boolean): string {
	const rest: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(template)) {
		if (TEMPLATE_META_KEYS.has(k) || k === 'fields' || v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (k === 'isDeprecated' && v === false)) {
			continue;
		}
		// the designer writes the default statuses out when it saves: the same as none
		// (the pre-CI-94 and CI-94 defaults too: hashes of existing templates stay as they were; Archived / Error are always there)
		if (k === 'statuses' && DEFAULT_STATUS_DEFINITION_LISTS.some(d => stableStringify(v) === stableStringify(d))) {
			continue;
		}
		rest[k] = v;
	}
	rest.fields = normalizeFields(template, legacy).map(f => canonicalField(f, legacy));
	const sha = new StringSHA1();
	sha.update(stableStringify(rest));
	return sha.digest();
}

function fileSafeId(id: string): string {
	return id.trim().replace(/[^A-Za-z0-9_.-]+/g, '_') || 'template';
}

export function templateHistoryDir(workspaceRoot: URI, templateId: string): URI {
	return URI.joinPath(workspaceRoot, '.agents', TEMPLATE_HISTORY_DIR_NAME, fileSafeId(templateId));
}

/** `<global root>/entity_type_history/<id>`: the global template's versions, kept before each content change. */
export function globalTemplateHistoryDir(globalTemplateDir: URI, templateId: string): URI {
	return URI.joinPath(globalTemplateDir, '..', TEMPLATE_HISTORY_DIR_NAME, fileSafeId(templateId));
}

export const SAVED_BASE_FILE_NAME = 'saved_base.yaml';

/** The content hash of the template's last versioned save (files without it: their current content). */
export function savedVersionHashOf(template: object): string {
	const h = (template as { versionHash?: unknown }).versionHash;
	if (typeof h !== 'string' || !h) {
		return templateContentHash(template);
	}
	// CI-149: a hash stored before CI-149 (or before the run results were removed) of this same content is this content
	return templateHashAliases(template).includes(h) ? templateContentHash(template) : h;
}

/** The file has edits since its last versioned save. */
export function hasUnsavedChanges(template: object): boolean {
	return savedVersionHashOf(template) !== templateContentHash(template);
}

/**
 * The last versioned (saved) content of a template file: the file itself, or, while it has unsaved edits, the content
 * kept aside at the last versioned save. Hints, merges, version lists and new tickets use this, never a draft.
 */
export async function savedTemplateContent(fileService: IFileService, historyDir: URI, template: ICustomModule): Promise<ICustomModule> {
	if (!hasUnsavedChanges(template)) {
		return template;
	}
	try {
		const base = URI.joinPath(historyDir, SAVED_BASE_FILE_NAME);
		if (await fileService.exists(base)) {
			const saved = parseTemplateYaml((await fileService.readFile(base)).value.toString()) as ICustomModule;
			if (saved && typeof saved === 'object' && typeof saved.id === 'string') {
				return saved;
			}
		}
	} catch { /* the file as it is */ }
	return template;
}

/** CI-84: a template file found for a ticket type. */
export interface ITemplateLocation {
	readonly module: ICustomModule;
	readonly uri: URI;
}

/** CI-84: a workspace copy, with the folder that holds its `.agents` folder (the workspace root). */
export interface IWorkspaceTemplateLocation extends ITemplateLocation {
	readonly root: URI;
}

export interface ITemplateLocations {
	/** The global template (`<global>/entity_type/<id>.yaml`). */
	readonly global?: ITemplateLocation;
	/** The nearest workspace copy: `.agents/entity_type` (or `entity_types`) of the start folder or a folder above it. */
	readonly workspaceCopy?: IWorkspaceTemplateLocation;
}

function templateTypeMatches(mod: ICustomModule, target: string): boolean {
	const norm = (s: string) => s.trim().toLowerCase().replace(/[-_\s]+/g, '_');
	return norm(mod.id) === norm(target) || norm(mod.name || '') === norm(target);
}

export async function readTemplateFile(fileService: IFileService, uri: URI): Promise<ICustomModule | undefined> {
	try {
		const mod = parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule | undefined;
		return mod && typeof mod === 'object' && typeof mod.id === 'string' ? mod : undefined;
	} catch {
		return undefined;
	}
}

/** The template of `typeId` in one template folder (by file name, then by id / name of any file). */
export async function findTemplateInDir(fileService: IFileService, dir: URI, typeId: string): Promise<ITemplateLocation | undefined> {
	const target = (typeId || '').trim().toLowerCase();
	if (!target) {
		return undefined;
	}
	try {
		if (!await fileService.exists(dir)) {
			return undefined;
		}
		for (const name of new Set([`${target}.yaml`, `${target}.yml`, `${target.replace(/[-_\s]+/g, '-')}.yaml`, `${target.replace(/[-_\s]+/g, '_')}.yaml`, `${typeId}.yaml`])) {
			const uri = URI.joinPath(dir, name);
			if (await fileService.exists(uri)) {
				const mod = await readTemplateFile(fileService, uri);
				if (mod) {
					return { module: mod, uri };
				}
			}
		}
		const stat = await fileService.resolve(dir);
		for (const child of stat.children ?? []) {
			if (!child.isDirectory && /\.ya?ml$/i.test(child.name)) {
				const mod = await readTemplateFile(fileService, child.resource);
				if (mod && templateTypeMatches(mod, target)) {
					return { module: mod, uri: child.resource };
				}
			}
		}
	} catch { /* unreadable folder */ }
	return undefined;
}

/**
 * CI-84: the global template and the nearest workspace copy of a ticket type. The workspace copy is searched in
 * `.agents/entity_type` (and `entity_types`) of `startFolder` and every folder above it.
 */
export async function findTemplateLocations(fileService: IFileService, globalTemplateDir: URI, startFolder: URI | undefined, typeId: string): Promise<ITemplateLocations> {
	if (!(typeId || '').trim()) {
		return {};
	}
	let workspaceCopy: IWorkspaceTemplateLocation | undefined;
	let curr = startFolder;
	while (!workspaceCopy && curr && curr.path !== '/' && curr.path !== '.' && curr.path !== '') {
		for (const dir of [URI.joinPath(curr, '.agents', 'entity_type'), URI.joinPath(curr, '.agents', 'entity_types')]) {
			const found = await findTemplateInDir(fileService, dir, typeId);
			if (found) {
				workspaceCopy = { ...found, root: curr };
				break;
			}
		}
		const parent = dirname(curr);
		if (parent.path === curr.path) {
			break;
		}
		curr = parent;
	}
	const global = await findTemplateInDir(fileService, globalTemplateDir, typeId);
	// CI-87: the last versioned content, never an unsaved draft of the designer
	const savedGlobal = global && { ...global, module: await savedTemplateContent(fileService, globalTemplateHistoryDir(globalTemplateDir, global.module.id), global.module) };
	const savedCopy = workspaceCopy && { ...workspaceCopy, module: await savedTemplateContent(fileService, templateHistoryDir(workspaceCopy.root, workspaceCopy.module.id), workspaceCopy.module) };
	return { ...(savedGlobal ? { global: savedGlobal } : {}), ...(savedCopy ? { workspaceCopy: savedCopy } : {}) };
}

/**
 * The template a ticket type uses (CI-84: the workspace copy wins): the nearest `.agents/entity_type` (and
 * `entity_types`) of the ticket folder or a folder above it; the global template only when there is no workspace
 * copy. `undefined` when deleted.
 */
export async function findLiveTemplate(fileService: IFileService, globalTemplateDir: URI, startFolder: URI | undefined, typeId: string): Promise<ICustomModule | undefined> {
	const found = await findTemplateLocations(fileService, globalTemplateDir, startFolder, typeId);
	return (found.workspaceCopy ?? found.global)?.module;
}

/** Live template state for a snapshot ticket: whether the notice shows, and the diff. */
export interface ITemplateChangeState {
	readonly snapshot: ITemplateSnapshot;
	readonly live: ICustomModule | undefined;
	readonly liveFields: ICustomField[];
	readonly liveHash: string | undefined;
	/** CI-84: the ticket's template version (undefined: unknown, a snapshot taken before versions). */
	readonly ticketVersion: number | undefined;
	/** CI-84: the live template's version (undefined when deleted). */
	readonly liveVersion: number | undefined;
	/** The live template differs from the snapshot (false when the template was deleted). */
	readonly changed: boolean;
	/** Changed and not ignored for this live hash. */
	readonly showNotice: boolean;
	readonly diff: ITemplateDiffEntry[];
}

/**
 * UI-66: the hash of the components the ticket has now, computed from the snapshot's fields (Legacy cards left out),
 * never the `hash` stored when the snapshot was written: a hash stored by an older canonicalisation (or a hand-edited
 * snapshot) must not make a ticket that matches its template look different.
 */
export function snapshotContentHash(snapshot: Pick<ITemplateSnapshot, 'fields' | 'hash'>): string {
	return Array.isArray(snapshot.fields) ? hashTemplateFields(structuralFields(snapshot.fields)) : snapshot.hash;
}

export function computeTemplateChangeState(snapshot: ITemplateSnapshot, live: ICustomModule | undefined): ITemplateChangeState {
	const liveFields = live ? normalizeTemplateFields(live) : [];
	const liveHash = live ? hashTemplateFields(liveFields) : undefined;
	const changed = !!liveHash && liveHash !== snapshotContentHash(snapshot);
	const liveVersion = live ? templateVersionOf(live) : undefined;
	// UI-66: a ticket whose components are the workspace template's IS on that version, whatever number its snapshot
	// recorded (e.g. "v3" kept after the template's versions were renumbered): no "uses v3" next to "v1 · Latest · Current"
	const ticketVersion = live && !changed ? liveVersion : snapshotTemplateVersion(snapshot, live ? [{ version: templateVersionOf(live), hash: liveHash! }] : []);
	// CI-84: a ticket already on a newer version than the template this workspace uses (updated to a newer global
	// version while the workspace kept its copy) is not offered the older one
	const ticketIsNewer = ticketVersion !== undefined && liveVersion !== undefined && ticketVersion > liveVersion;
	return {
		snapshot,
		live,
		liveFields,
		liveHash,
		ticketVersion,
		liveVersion,
		changed,
		showNotice: changed && !ticketIsNewer && snapshot.ignoredHash !== liveHash,
		diff: changed ? diffTemplateFields(structuralFields(snapshot.fields), liveFields) : []
	};
}

/** CI-84: a template version and its component hash (to recognise the version of a snapshot taken before versions). */
export interface IKnownTemplateVersion {
	readonly version: number;
	readonly hash: string;
}

export function knownTemplateVersion(template: { version?: unknown; fields?: unknown }): IKnownTemplateVersion {
	return { version: templateVersionOf(template), hash: hashTemplateFields(normalizeTemplateFields(template)) };
}

/** CI-84: the snapshot's template version: recorded, else the version whose hash it matches, else undefined ("v?"). */
export function snapshotTemplateVersion(snapshot: Pick<ITemplateSnapshot, 'templateVersion' | 'hash'>, known: readonly IKnownTemplateVersion[]): number | undefined {
	if (typeof snapshot.templateVersion === 'number') {
		return snapshot.templateVersion;
	}
	return known.find(k => k.hash === snapshot.hash)?.version;
}

/**
 * The notice headline: `Template "<name>" has been updated. v3 → v4 available.` (CI-84: with the versions when the
 * template's version is newer than the ticket's, or the ticket's is unknown).
 */
export function templateChangedMessage(templateName: string, ticketVersion?: number, liveVersion?: number): string {
	const base = `Template "${templateName}" has been updated.`;
	if (liveVersion === undefined || (ticketVersion !== undefined && ticketVersion >= liveVersion)) {
		return base;
	}
	return `${base} ${versionLabel(ticketVersion)} → ${versionLabel(liveVersion)} available.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Component-by-component update (CI-83 update UX)
// ---------------------------------------------------------------------------------------------------------------------

export type TemplateStepKind = 'added' | 'modified' | 'deleted';

/** One component the person confirms: a new, modified (renamed and / or settings changed) or deleted component. */
export interface ITemplateUpdateStep {
	/** `<kind>:<component id>`: the live component's id for added / modified, the old one's for deleted. */
	readonly key: string;
	readonly kind: TemplateStepKind;
	/** The component's label (new label; for deleted: the old label). */
	readonly label: string;
	readonly renamedFrom?: string;
	readonly type?: string;
	readonly oldField?: ICustomField;
	readonly newField?: ICustomField;
	/** Hash of the old version (bulk compatibility: a decision applies cleanly to tickets with the same old version). */
	readonly oldVersion?: string;
}

/** apply = take the new version / add; skip = keep the current version; hide / legacy = a deleted component's choice. */
export type TemplateStepDecision = 'apply' | 'skip' | 'hide' | 'legacy';

/** The components to confirm, in the new template's order (deleted ones last). Moves alone are not steps. */
export function templateUpdateSteps(snapshotFields: readonly ICustomField[], newFields: readonly ICustomField[]): ITemplateUpdateStep[] {
	const oldFields = structuralFields(snapshotFields);
	const { pairs, added, removed } = matchTemplateFields(oldFields, newFields);
	const byIndex: { index: number; step: ITemplateUpdateStep }[] = [];
	for (const p of pairs) {
		const label = p.new.label || p.new.id;
		const oldLabel = p.old.label || p.old.id;
		if (oldLabel !== label || changedSettings(p.old, p.new).length > 0) {
			byIndex.push({
				index: p.newIndex, step: {
					key: `modified:${p.new.id}`, kind: 'modified', label, type: p.new.type, oldField: p.old, newField: p.new,
					oldVersion: hashTemplateFields([p.old]), ...(oldLabel !== label ? { renamedFrom: oldLabel } : {})
				}
			});
		}
	}
	for (const a of added) {
		byIndex.push({ index: a.index, step: { key: `added:${a.field.id}`, kind: 'added', label: a.field.label || a.field.id, type: a.field.type, newField: a.field } });
	}
	byIndex.sort((x, y) => x.index - y.index);
	const steps = byIndex.map(e => e.step);
	for (const r of removed) {
		steps.push({ key: `deleted:${r.field.id}`, kind: 'deleted', label: r.field.label || r.field.id, type: r.field.type, oldField: r.field, oldVersion: hashTemplateFields([r.field]) });
	}
	return steps;
}

/** The step's title, e.g. `Modified "Remarks" (renamed from "Notes")`. */
export function describeTemplateStep(step: ITemplateUpdateStep): string {
	switch (step.kind) {
		case 'added': return `New component "${step.label}"`;
		case 'deleted': return `Deleted component "${step.label}"`;
		case 'modified': return `Modified "${step.label}"${step.renamedFrom ? ` (renamed from "${step.renamedFrom}")` : ''}`;
	}
}

export interface ITemplateDecisionResult extends ITemplateUpdatePlan {
	/** The ticket's new structure (snapshot fields), Legacy cards included. */
	readonly fields: ICustomField[];
	readonly applied: ITemplateUpdateStep[];
	readonly skipped: ITemplateUpdateStep[];
	readonly legacy: ITemplateUpdateStep[];
	readonly hidden: ITemplateUpdateStep[];
}

/**
 * Applies the person's decisions (by step key; a step without a decision is skipped) to one ticket: the new structure
 * (new template order; skipped modified components keep their old version, skipped new ones are left out, skipped and
 * Legacy deleted ones stay at their old place) and the mapped values (renames move values; a setting the ticket never
 * changed takes the new default, a changed one is kept; hidden components' values go to the archive).
 */
export function applyTemplateDecisions(values: Record<string, string>, snapshotFields: readonly ICustomField[], newFields: readonly ICustomField[], decisions: ReadonlyMap<string, TemplateStepDecision>): ITemplateDecisionResult {
	const oldFields = structuralFields(snapshotFields);
	const steps = new Map(templateUpdateSteps(snapshotFields, newFields).map(s => [s.key, s]));
	const { pairs, added } = matchTemplateFields(oldFields, newFields);
	const decisionOf = (key: string): TemplateStepDecision => decisions.get(key) ?? 'skip';
	const applied: ITemplateUpdateStep[] = [], skipped: ITemplateUpdateStep[] = [], legacy: ITemplateUpdateStep[] = [], hidden: ITemplateUpdateStep[] = [];
	const clone = (f: ICustomField): ICustomField => JSON.parse(JSON.stringify(f));
	const taken = new Set<string>();
	const moves = new Map<string, { newKey: string; value: string }>();
	const renamed: { from: string; to: string }[] = [];
	const updatedSettings: ITemplateSettingNote[] = [];
	const keptSettings: ITemplateSettingNote[] = [];
	const isRootField = (f: ICustomField) => sameText(f.id, 'title') || sameText(f.id, 'description');

	// 1. new template order
	const result: ICustomField[] = [];
	const placed = new Map<ICustomField, ICustomField>(); // old snapshot component -> its component in the result
	const addedByIndex = new Map(added.map(a => [a.index, a.field]));
	const pairByIndex = new Map(pairs.map(p => [p.newIndex, p]));
	for (let i = 0; i < newFields.length; i++) {
		const p = pairByIndex.get(i);
		if (p) {
			const step = steps.get(`modified:${p.new.id}`);
			if (step && decisionOf(step.key) !== 'apply') {
				skipped.push(step);
				const kept = clone(p.old);
				result.push(kept);
				placed.set(p.old, kept);
				continue;
			}
			if (step) {
				applied.push(step);
				if (!isRootField(p.new)) {
					const key = findValueKey(values, p.old, taken);
					const newKey = p.new.label || p.new.id;
					if (step.renamedFrom) {
						renamed.push({ from: step.renamedFrom, to: newKey });
					}
					if (key !== undefined) {
						taken.add(key);
						moves.set(key, { newKey, value: mapValueSettings(values[key], p.old, p.new, newKey, updatedSettings, keptSettings) });
					}
				}
			}
			const next = clone(p.new);
			result.push(next);
			placed.set(p.old, next);
			continue;
		}
		const a = addedByIndex.get(i);
		if (a) {
			const step = steps.get(`added:${a.id}`)!;
			if (decisionOf(step.key) === 'apply') {
				applied.push(step);
				result.push(clone(a));
			} else {
				skipped.push(step);
			}
		}
	}

	// 2. deleted components and earlier Legacy cards stay after the nearest earlier component still in the ticket
	const removedValues: { label: string; id?: string; type?: string; value: string }[] = [];
	const removedKeys = new Set<string>();
	let lastPlaced: ICustomField | undefined;
	for (const f of snapshotFields) {
		const already = placed.get(f);
		if (already) {
			lastPlaced = already;
			continue;
		}
		let keep: ICustomField | undefined;
		if (isLegacyComponent(f)) {
			keep = clone(f);
		} else {
			const step = steps.get(`deleted:${f.id}`);
			if (!step) {
				continue;
			}
			const d = decisionOf(step.key);
			if (d === 'hide' || d === 'apply') {
				hidden.push(step);
				const key = isRootField(f) ? undefined : findValueKey(values, f, taken);
				if (key !== undefined) {
					taken.add(key);
					removedKeys.add(key);
					removedValues.push({ label: f.label || f.id, id: f.id, type: f.type, value: values[key] });
				}
				continue;
			}
			keep = clone(f);
			if (d === 'legacy') {
				legacy.push(step);
				Reflect.set(keep, TEMPLATE_LEGACY_KEY, true);
			} else {
				skipped.push(step);
			}
		}
		const at = lastPlaced ? result.indexOf(lastPlaced) + 1 : 0;
		result.splice(at, 0, keep);
		lastPlaced = keep;
		if (keep) {
			const key = findValueKey(values, f, taken);
			if (key !== undefined) {
				taken.add(key);
			}
		}
	}

	// 3. values in their original order
	const newValues: Record<string, string> = {};
	for (const [k, v] of Object.entries(values)) {
		if (removedKeys.has(k)) {
			continue;
		}
		const move = moves.get(k);
		if (move) {
			newValues[move.newKey] = move.value;
		} else if (newValues[k] === undefined) {
			newValues[k] = v;
		}
	}
	return { fields: result, values: newValues, removed: removedValues, renamed, updatedSettings, keptSettings, applied, skipped, legacy, hidden };
}

/** The ticket's snapshot after an update: its new structure, hashed without Legacy cards (equal to the live hash when nothing was skipped). */
export function snapshotAfterUpdate(previous: ITemplateSnapshot, live: Pick<ICustomModule, 'id' | 'name' | 'icon' | 'color' | 'updatedAt' | 'version'> & { fields?: unknown }, fields: ICustomField[], now: Date = new Date()): ITemplateSnapshot {
	const hash = hashTemplateFields(structuralFields(fields));
	// CI-84: the ticket is on the template's version only when nothing was skipped; otherwise it keeps its version
	const templateVersion = hash === hashTemplateFields(normalizeTemplateFields(live)) ? templateVersionOf(live) : previous.templateVersion;
	return {
		version: TEMPLATE_SNAPSHOT_VERSION,
		templateId: live.id || previous.templateId,
		templateName: live.name || previous.templateName,
		...(live.icon ? { icon: live.icon } : {}),
		...(live.color ? { color: live.color } : {}),
		...(typeof live.updatedAt === 'number' ? { templateUpdatedAt: live.updatedAt } : {}),
		...(templateVersion !== undefined ? { templateVersion } : {}),
		hash,
		takenAt: now.toISOString(),
		source: 'updated',
		fields
	};
}

export interface ITemplateBatchPlan {
	/** The union of every ticket's steps (the first ticket's version of each). */
	readonly steps: ITemplateUpdateStep[];
	/** Per ticket index: its own steps. */
	readonly perTicket: ITemplateUpdateStep[][];
	/** Indices of tickets with a different old version of a component than the step shows: not updated together. */
	readonly incompatible: number[];
}

/**
 * Bulk update (CI-83): one confirmation for many tickets. Steps are the union of the tickets' changes (by key); a
 * ticket whose old version of a component differs from the step's (another snapshot version) can't take that
 * decision cleanly and is excluded.
 */
export function planTemplateBatch(snapshots: readonly (readonly ICustomField[])[], newFields: readonly ICustomField[]): ITemplateBatchPlan {
	const perTicket = snapshots.map(fields => templateUpdateSteps(fields, newFields));
	// The version most tickets have is the step shown (ties: the first ticket's)
	const versions = new Map<string, Map<string, { step: ITemplateUpdateStep; count: number }>>();
	for (const steps of perTicket) {
		for (const s of steps) {
			const byVersion = versions.get(s.key) ?? new Map<string, { step: ITemplateUpdateStep; count: number }>();
			versions.set(s.key, byVersion);
			const v = byVersion.get(s.oldVersion ?? '') ?? { step: s, count: 0 };
			v.count++;
			byVersion.set(s.oldVersion ?? '', v);
		}
	}
	const union = new Map<string, ITemplateUpdateStep>();
	for (const [key, byVersion] of versions) {
		let best: { step: ITemplateUpdateStep; count: number } | undefined;
		for (const v of byVersion.values()) {
			if (!best || v.count > best.count) {
				best = v;
			}
		}
		union.set(key, best!.step);
	}
	const incompatible: number[] = [];
	perTicket.forEach((steps, i) => {
		if (steps.some(s => union.get(s.key)!.oldVersion !== s.oldVersion)) {
			incompatible.push(i);
		}
	});
	const order = (s: ITemplateUpdateStep) => {
		const idx = newFields.findIndex(f => s.newField && f.id === s.newField.id);
		return s.kind === 'deleted' ? Number.MAX_SAFE_INTEGER : idx;
	};
	const steps = [...union.values()].sort((a, b) => order(a) - order(b));
	return { steps, perTicket, incompatible };
}
