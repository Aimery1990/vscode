/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { FALSE_IS_UNSET, settingDisplayName, stableStringify } from './templateSnapshot.js';

/**
 * UI-265: a template is open in the designer and somebody else (an AI, another window) saves the same template. What they
 * changed is taken over setting by setting; what the person has changed and not saved yet stays.
 */
export interface ITemplateTracking {
	/** The template as it was on the disk when it was last looked at. */
	base: ICustomModule;
	/** The template in the designer without the person's unsaved changes. */
	clean: ICustomModule;
}

export interface ITemplateLiveMerge {
	/** The settings of the template itself that were taken over (`description`, `statuses`, ...). */
	readonly keys: readonly string[];
	/** The ids of the components with settings that were taken over. */
	readonly changed: readonly string[];
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly reordered: boolean;
	/** Changed by both sides: the person's own value was kept ("Prompt: Goal"). */
	readonly kept: readonly string[];
}

/** Bookkeeping of a template and results of test runs on a component: no content. */
const NO_CONTENT = new Set(['fields', 'id', 'storageScope', 'updatedAt', 'version', 'versionHash']);
const RUN_RESULTS = new Set(['lastSentPrompt', 'lastExecutionLog', 'lastExecutionOutput', 'lastExecutionStatus', 'lastExecutionDurationMs', 'lastStartedAt', 'lastExecutedAt',
	'lastExecutionExitCode', 'lastAiAgentRun', 'pythonOutput', 'pythonResult', 'pythonStructuredData', 'structuredData', 'debugPromptOutput', 'lastPromptTurns',
	'lastPromptCheck', 'debugSqlOutput', 'debugOutput', 'tableRows']);

type Settings = Record<string, unknown>;
const settingsOf = (o: object): Settings => o as Settings;
const copy = <T>(value: T): T => value === undefined ? value : JSON.parse(JSON.stringify(value));
/** Settings whose `false` means the same as not set (of others "not set" can mean on). */
const isUnset = (key: string, v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0) || (v === false && FALSE_IS_UNSET.has(key));
const isSame = (key: string, a: unknown, b: unknown) => (isUnset(key, a) && isUnset(key, b)) || stableStringify(a) === stableStringify(b);
const idOf = (f: ICustomField) => (f.id || '').toLowerCase();
const fieldsOf = (m: ICustomModule) => (m.fields ?? []).filter(f => !!f && typeof f === 'object');
/** The rows of a table on a database are what the database holds, not the template's own. */
const isContent = (key: string, f: Settings) => !RUN_RESULTS.has(key) || (key === 'tableRows' && !f.tableDbPath);

/** Takes the settings over that changed on the disk and not in the designer (`draft` and `clean` are changed). */
function takeSettings(base: Settings, clean: Settings, draft: Settings, disk: Settings, isSetting: (key: string) => boolean): { taken: string[]; kept: string[] } {
	const taken: string[] = [], kept: string[] = [];
	for (const key of new Set([...Object.keys(base), ...Object.keys(disk)])) {
		if (!isSetting(key) || isSame(key, base[key], disk[key])) {
			continue;
		}
		if (isSame(key, draft[key], disk[key])) {
			clean[key] = copy(disk[key]);
		} else if (isSame(key, clean[key], draft[key])) {
			for (const target of [draft, clean]) {
				if (disk[key] === undefined) {
					delete target[key];
				} else {
					target[key] = copy(disk[key]);
				}
			}
			taken.push(key);
		} else {
			kept.push(key);
		}
	}
	return { taken, kept };
}

/**
 * Brings `draft` (the template in the designer) and `tracking` up to `disk`. The component objects and the array of
 * components stay the same objects: the cards on screen hold them. `hold`: settings of the template to leave for later.
 */
export function mergeTemplateLive(tracking: ITemplateTracking, draft: ICustomModule, disk: ICustomModule, hold?: ReadonlySet<string>): ITemplateLiveMerge {
	const { base, clean } = tracking;
	const top = takeSettings(settingsOf(base), settingsOf(clean), settingsOf(draft), settingsOf(disk), key => !NO_CONTENT.has(key) && !hold?.has(key));
	const kept = top.kept.map(settingDisplayName);
	const changed: string[] = [], added: string[] = [], removed: string[] = [];
	const draftFields = draft.fields ??= [], cleanFields = clean.fields ??= [];
	const byId = (list: readonly ICustomField[], id: string) => list.find(f => f && idOf(f) === id);
	const diskFields = fieldsOf(disk), baseIds = fieldsOf(base).map(idOf), diskIds = diskFields.map(idOf);
	const orderOf = (list: readonly ICustomField[], ids: readonly string[]) => fieldsOf({ ...draft, fields: [...list] }).map(idOf).filter(id => ids.includes(id)).join('\n');
	const wasReorderedHere = orderOf(cleanFields, draftFields.map(idOf)) !== orderOf(draftFields, cleanFields.map(idOf));

	for (const theirs of diskFields) {
		const id = idOf(theirs), mine = byId(draftFields, id), known = byId(fieldsOf(base), id);
		if (!known && !mine) {
			// new: behind the component it follows there
			const before = diskIds.slice(0, diskIds.indexOf(id)).reverse().find(other => byId(draftFields, other));
			for (const list of [draftFields, cleanFields]) {
				const at = before === undefined ? -1 : list.findIndex(f => idOf(f) === before);
				list.splice(at < 0 ? Math.min(1, list.length) : at + 1, 0, copy(theirs));
			}
			added.push(theirs.id);
		} else if (known && mine) {
			const mineClean = byId(cleanFields, id) ?? copy(known);
			const r = takeSettings(settingsOf(known), settingsOf(mineClean), settingsOf(mine), settingsOf(theirs), key => key !== 'id' && isContent(key, settingsOf(theirs)));
			if (r.taken.length) {
				changed.push(mine.id);
			}
			kept.push(...r.kept.map(key => `${mine.label || mine.id}: ${settingDisplayName(key)}`));
		}
	}
	for (const id of baseIds) {
		const mine = byId(draftFields, id), mineClean = byId(cleanFields, id);
		if (diskIds.includes(id) || !mine || id === 'title') {
			continue;
		}
		const hasOwnChanges = !mineClean || Object.keys({ ...mineClean, ...mine }).some(key => isContent(key, settingsOf(mine)) && !isSame(key, settingsOf(mineClean)[key], settingsOf(mine)[key]));
		if (hasOwnChanges) {
			kept.push(mine.label || mine.id);
			continue;
		}
		draftFields.splice(draftFields.indexOf(mine), 1);
		cleanFields.splice(cleanFields.indexOf(mineClean!), 1);
		removed.push(mine.id);
	}
	let reordered = false;
	const common = baseIds.filter(id => diskIds.includes(id)).join('\n');
	if (common !== diskIds.filter(id => baseIds.includes(id)).join('\n') && !wasReorderedHere) {
		for (const list of [draftFields, cleanFields]) {
			const before = list.map(idOf).join('\n');
			sortLike(list, diskIds);
			reordered ||= list === draftFields && before !== list.map(idOf).join('\n');
		}
	}
	const heldBefore = hold && Object.fromEntries([...hold].map(key => [key, settingsOf(base)[key]]));
	tracking.base = Object.assign(copy(disk), heldBefore);
	return { keys: top.taken, changed, added, removed, reordered, kept };
}

/** Sorts by `ids`; a component that is not there stays behind the one it follows now. */
function sortLike(list: ICustomField[], ids: readonly string[]): void {
	const groups = new Map<string, ICustomField[]>();
	let last = '';
	for (const f of list) {
		const id = idOf(f);
		last = ids.includes(id) ? id : last;
		groups.set(last, [...groups.get(last) ?? [], f]);
	}
	list.splice(0, list.length, ...['', ...ids].flatMap(id => groups.get(id) ?? []));
}
