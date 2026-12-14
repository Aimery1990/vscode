/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { DEFAULT_STATUS_DEFINITIONS, ICustomField, ICustomModule, IStatusDefinition } from '../../entityPersistence/common/entityPersistence.js';
import {
	applyTemplateDecisions, findTemplateLocations, globalTemplateHistoryDir, hashTemplateFields,
	hasUnsavedChanges, IKnownTemplateVersion, isLegacyComponent, ITemplateSnapshot, ITemplateUpdateStep,
	knownTemplateVersion, normalizeTemplateFields, SAVED_BASE_FILE_NAME, savedTemplateContent, savedVersionHashOf,
	snapshotTemplateVersion, structuralFields, TEMPLATE_HISTORY_DIR_NAME, templateContentHash,
	templateHistoryDir, TemplateStepDecision, templateVersionOf, versionLabel, isTemplateContentHash, withoutRuntimeDataForWrite
} from './templateSnapshot.js';
import { hasTemplateRuntimeData, mayHaveTemplateRuntimeData, TEMPLATE_HASH_ALIASES_KEY } from './templateRuntimeData.js';
import { parseTemplateYaml, stringifyYaml } from './templateYaml.js';

export { globalTemplateHistoryDir, hasUnsavedChanges, SAVED_BASE_FILE_NAME, savedTemplateContent, savedVersionHashOf, templateContentHash, TEMPLATE_HISTORY_DIR_NAME, templateHistoryDir };

/*
 * CI-84: template versions, workspace copies and their history.
 *
 * - Every template file has an integer `version` (missing = 1). A save that changes the template's content (by
 *   {@link templateContentHash}, so a no-op save or the designer writing out defaults does not count) raises it.
 * - A workspace can have its own copy of a template (`<ws>/.agents/entity_type/<id>.yaml`); in that workspace the copy
 *   is the template (new tickets, the template list, comparisons). Saving the global template never overwrites
 *   copies; a copy records the global version it was taken from (`basedOnGlobalVersion`), and a workspace on an older
 *   one sees "Global template "X" has a newer version (v4). This workspace uses v3."
 * - Before a workspace copy is overwritten, the previous file is kept in
 *   `<ws>/.agents/entity_type_history/<id>/v<version>_<yyyyMMdd-HHmmss>.yaml` (never deleted automatically); "Version
 *   History" lists these and "Use This Version" puts one back (the current copy is kept in the history first).
 */


/** CI-84: the version a template gets when saved over `existing`: +1 only when the content really changed. */
export function nextTemplateVersion(existing: object | null | undefined, next: object): number {
	if (!existing) {
		return templateVersionOf(next);
	}
	const current = templateVersionOf(existing);
	return templateContentHash(existing) === templateContentHash(next) ? current : current + 1;
}

/** CI-84: the global version a workspace copy is based on (copies without it: their own version). */
export function basedOnGlobalVersionOf(copy: Pick<ICustomModule, 'version' | 'basedOnGlobalVersion'>): number {
	const v = copy.basedOnGlobalVersion;
	return typeof v === 'number' && Number.isInteger(v) && v >= 0 ? v : templateVersionOf(copy);
}

export interface IGlobalNewerState {
	readonly globalVersion: number;
	readonly workspaceVersion: number;
	/** The global template's (saved) content hash. */
	readonly globalHash: string;
	/** The global template is not the content the workspace copy was taken from: a merge is offered. */
	readonly newer: boolean;
	/** CI-90: the version numbers say otherwise (e.g. the global template was reset to v1): logged, never hidden. */
	readonly inconsistentNumbers?: boolean;
}

/**
 * CI-84 / CI-90: whether the global template has content the workspace copy was not taken from. Decided by content
 * hash, never by version numbers alone: `basedOnGlobalHash` (the global content the copy was taken from) when the copy
 * records it, else (legacy copies) the copy's own content: an equal copy means nothing new. When the numbers disagree
 * (the copy claims a global version at or above the current one, yet the content differs) the merge is still offered;
 * `inconsistentNumbers` tells the caller, which logs a warning ({@link inconsistentNumbersWarning}).
 */
export function globalNewerState(global: ICustomModule | undefined, workspaceCopy: ICustomModule | undefined): IGlobalNewerState | undefined {
	if (!global || !workspaceCopy) {
		return undefined;
	}
	const globalVersion = templateVersionOf(global);
	const workspaceVersion = templateVersionOf(workspaceCopy);
	const globalHash = templateContentHash(global);
	const basedOnHash = typeof workspaceCopy.basedOnGlobalHash === 'string' && workspaceCopy.basedOnGlobalHash ? workspaceCopy.basedOnGlobalHash : undefined;
	// CI-149: a copy based on the global content as hashed before its run results were removed is based on this content
	const newer = basedOnHash !== undefined ? !isTemplateContentHash(global, basedOnHash) : templateContentHash(workspaceCopy) !== globalHash;
	const inconsistentNumbers = newer && basedOnGlobalVersionOf(workspaceCopy) >= globalVersion;
	return { globalVersion, workspaceVersion, globalHash, newer, ...(inconsistentNumbers ? { inconsistentNumbers } : {}) };
}

/** CI-90: the warning logged when a copy's numbers disagree with the content (the merge is offered anyway). */
export function inconsistentNumbersWarning(templateId: string, state: IGlobalNewerState, basedOnGlobalVersion: number): string {
	return `[templateVersions] "${templateId}": the workspace copy says it is based on global ${versionLabel(basedOnGlobalVersion)}, the global template is ${versionLabel(state.globalVersion)} with other content; offering the merge.`;
}

/** `Global template "Task" has a new version (v4). This workspace uses v3.` */
export function globalNewerMessage(templateName: string, globalVersion: number, workspaceVersion: number): string {
	return `Global template "${templateName}" has a new version (${versionLabel(globalVersion)}). This workspace uses ${versionLabel(workspaceVersion)}.`;
}

/** The quiet hint of a ticket on an older version: `A newer template version is available (v4). This ticket uses v3.` */
export function ticketVersionHint(liveVersion: number | undefined, ticketVersion: number | undefined): string {
	return `A newer template version is available (${versionLabel(liveVersion)}). This ticket uses ${versionLabel(ticketVersion)}.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// Sealed tickets: never updated, never counted, no hint
// ---------------------------------------------------------------------------------------------------------------------

const SEALED_STATUS_NAMES = new Set(['done', 'removed', 'archived', 'closed', 'completed', 'cancelled', 'canceled']);

/**
 * CI-84: a ticket is sealed when its status is terminal: a status of the template whose category is Done, Archived (CI-88) or Removed,
 * or (statuses not defined) Done / Removed / Archived / Closed / Completed / Cancelled.
 */
export function isSealedTicketStatus(status: string | undefined, statuses: readonly IStatusDefinition[] | undefined): boolean {
	const s = (status || '').trim().toLowerCase();
	if (!s) {
		return false;
	}
	const def = (statuses && statuses.length ? statuses : DEFAULT_STATUS_DEFINITIONS)
		.find(d => (d.label || '').trim().toLowerCase() === s || (d.id || '').trim().toLowerCase() === s);
	if (def) {
		return def.category === 'Done' || def.category === 'Archived' || def.category === 'Removed';
	}
	return SEALED_STATUS_NAMES.has(s);
}

/** The `- **Status**:` of a ticket.md. */
export function ticketStatusOf(ticketMd: string): string | undefined {
	return ticketMd.match(/^-\s*\*\*Status\*\*:\s*(.+)$/m)?.[1].trim();
}

// ---------------------------------------------------------------------------------------------------------------------
// The "+" new-ticket type picker: "New template version available (v4)"
// ---------------------------------------------------------------------------------------------------------------------

/**
 * CI-84: the version hint of a type in the new-ticket picker: the global template is a newer version than this
 * workspace's copy and the person has not chosen "Don't Remind Me" for that version (`skippedGlobalVersion`).
 */
export function pickerHint(global: ICustomModule | undefined, workspaceCopy: ICustomModule | undefined): IGlobalNewerState | undefined {
	const state = globalNewerState(global, workspaceCopy);
	if (!state?.newer) {
		return undefined;
	}
	// CI-90: "Don't Remind Me" holds for the version AND the content it was chosen for
	const skippedVersion = workspaceCopy?.skippedGlobalVersion;
	const skippedHash = workspaceCopy?.skippedGlobalHash;
	const skipped = typeof skippedVersion === 'number' && skippedVersion === state.globalVersion
		&& (skippedHash === undefined ? !state.inconsistentNumbers : (skippedHash === state.globalHash || isTemplateContentHash(global!, skippedHash)));
	return skipped ? undefined : state;
}

/** The hint's tooltip: `New template version available (v4)`. */
export function pickerHintTooltip(globalVersion: number): string {
	return `New template version available (${versionLabel(globalVersion)})`;
}

/**
 * "Don't Remind Me for v4": records `skippedGlobalVersion` on the workspace copy (bookkeeping only: the template's
 * content and version stay, so no history entry is needed).
 */
export async function skipGlobalVersion(fileService: IFileService, copyFile: URI, globalVersion: number, globalHash?: string): Promise<void> {
	const mod = parseTemplateYaml((await fileService.readFile(copyFile)).value.toString()) as ICustomModule;
	mod.skippedGlobalVersion = globalVersion;
	if (globalHash) {
		mod.skippedGlobalHash = globalHash;
	} else {
		delete mod.skippedGlobalHash;
	}
	await fileService.writeFile(copyFile, VSBuffer.fromString(stringifyYaml(withoutRuntimeDataForWrite(mod)) + '\n'));
}

/**
 * "Merge All": new components merge in, modified ones take the new version; each deleted component is kept or removed
 * as the person answers (`deleted`). Nothing is deleted from tickets either way.
 */
export function mergeAllDecisions(steps: readonly ITemplateUpdateStep[], deleted: (step: ITemplateUpdateStep) => 'keep' | 'remove'): Map<string, TemplateStepDecision> {
	return new Map(steps.map(s => [s.key, s.kind === 'deleted' ? (deleted(s) === 'remove' ? 'hide' : 'skip') : 'apply']));
}

/**
 * CI-84: the template a NEW ticket uses: this workspace's copy, else the global template. Never asks anything (used by
 * automated creation: workflows, AI tools, scripts); a manual creation dialog may offer to merge a newer global version
 * first, but never blocks.
 */
export async function templateForNewTicket(fileService: IFileService, globalTemplateDir: URI, folder: URI, typeId: string): Promise<ICustomModule | undefined> {
	const found = await findTemplateLocations(fileService, globalTemplateDir, folder, typeId);
	return (found.workspaceCopy ?? found.global)?.module;
}

// ---------------------------------------------------------------------------------------------------------------------
// Tickets on several old versions
// ---------------------------------------------------------------------------------------------------------------------

export interface ITemplateVersionGroup<T> {
	/** `v:<n>` or, for a snapshot of unknown version, `hash:<hash>`. */
	readonly key: string;
	readonly version: number | undefined;
	/** "v3", or "v? (1a2b3c4)" for an unknown version. */
	readonly label: string;
	readonly items: T[];
}

/**
 * CI-84: tickets grouped by their snapshot's template version (recorded, or derived from `known` by hash; otherwise by
 * hash). Newest version first; groups of unknown version last (largest first).
 */
export function groupByTemplateVersion<T>(items: readonly T[], snapshotOf: (item: T) => Pick<ITemplateSnapshot, 'templateVersion' | 'hash'>, known: readonly IKnownTemplateVersion[] = []): ITemplateVersionGroup<T>[] {
	const groups = new Map<string, { key: string; version: number | undefined; label: string; items: T[] }>();
	for (const item of items) {
		const snapshot = snapshotOf(item);
		const version = snapshotTemplateVersion(snapshot, known);
		const key = version !== undefined ? `v:${version}` : `hash:${snapshot.hash}`;
		let g = groups.get(key);
		if (!g) {
			g = { key, version, label: version !== undefined ? versionLabel(version) : `v? (${snapshot.hash.slice(0, 7)})`, items: [] };
			groups.set(key, g);
		}
		g.items.push(item);
	}
	return [...groups.values()].sort((a, b) => {
		if (a.version !== undefined && b.version !== undefined) {
			return b.version - a.version;
		}
		if (a.version !== undefined) {
			return -1;
		}
		if (b.version !== undefined) {
			return 1;
		}
		return b.items.length - a.items.length;
	});
}

/** "3 tickets on v2 still need review." */
export function stillNeedsReviewMessage(group: Pick<ITemplateVersionGroup<unknown>, 'label' | 'items'>): string {
	return `${group.items.length} ticket${group.items.length === 1 ? '' : 's'} on ${group.label} still need${group.items.length === 1 ? 's' : ''} review.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// "Use these choices for new <Type> tickets from now on?"
// ---------------------------------------------------------------------------------------------------------------------

export type NewTicketsChoice = 'thisWorkspace' | 'allWorkspaces' | 'notNow';

export function newTicketsQuestion(typeName: string): string {
	return `Use these choices for new ${typeName} tickets from now on?`;
}

/**
 * CI-84: the template the choices make: the target (new global) version with the applied components, skipped ones at
 * their old version (`baseFields`: the structure the tickets had). Legacy-kept components are left out: they only
 * keep old tickets' data. Version and basedOnGlobalVersion are the target's version.
 */
export function templateFromChoices(target: ICustomModule, baseFields: readonly ICustomField[], decisions: ReadonlyMap<string, TemplateStepDecision>): ICustomModule {
	const { fields } = applyTemplateDecisions({}, structuralFields(baseFields), normalizeTemplateFields(target), decisions);
	const version = templateVersionOf(target);
	const result: ICustomModule = { ...JSON.parse(JSON.stringify(target)), fields: fields.filter(f => !isLegacyComponent(f)) };
	delete result.localVariant;
	delete result.skippedGlobalVersion;
	delete result.skippedGlobalHash;
	delete result.skippedGlobalChanges;
	delete result.versionHash;
	delete result.storageScope;
	Reflect.deleteProperty(result, TEMPLATE_HASH_ALIASES_KEY);
	result.version = version;
	result.basedOnGlobalVersion = version;
	// CI-90: the content it was taken from decides later whether the global template has something new
	result.basedOnGlobalHash = templateContentHash(target);
	return result;
}

/**
 * CI-84: the answer pre-selected for a group's choices: "Not now" when the workspace copy is already at (or past) the
 * version these choices make, e.g. a newer group's choices were taken for new tickets before this older group.
 */
export function defaultNewTicketsChoice(resultVersion: number, workspaceCopyVersion: number | undefined): NewTicketsChoice {
	return workspaceCopyVersion !== undefined && workspaceCopyVersion >= resultVersion ? 'notNow' : 'thisWorkspace';
}

/** Whether to ask at all: the choices give a template different from the one this workspace uses now. */
export function choicesDifferFromWorkspace(result: ICustomModule, current: ICustomModule | undefined): boolean {
	return !current || hashTemplateFields(normalizeTemplateFields(result)) !== hashTemplateFields(normalizeTemplateFields(current));
}

// ---------------------------------------------------------------------------------------------------------------------
// Workspace copies and their history
// ---------------------------------------------------------------------------------------------------------------------

function pad(n: number, w = 2): string {
	return String(n).padStart(w, '0');
}

function stamp(d: Date): string {
	return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}


/**
 * CI-149: the bytes of a template file as they may be written again (history, saved base, restore): unchanged unless the
 * template carries run results, which are then removed ({@link withoutRuntimeDataForWrite}).
 */
export function templateBytesForWrite(content: VSBuffer): VSBuffer {
	const text = content.toString();
	if (!mayHaveTemplateRuntimeData(text)) {
		return content;
	}
	let mod: unknown;
	try {
		mod = parseTemplateYaml(text);
	} catch {
		return content;
	}
	if (!mod || typeof mod !== 'object' || !hasTemplateRuntimeData(mod)) {
		return content;
	}
	return VSBuffer.fromString(stringifyYaml(withoutRuntimeDataForWrite(mod)) + '\n');
}

/** The default place of a workspace copy. */
export function workspaceCopyUri(workspaceRoot: URI, templateId: string): URI {
	return URI.joinPath(workspaceRoot, '.agents', 'entity_type', `${templateId}.yaml`);
}

/**
 * Keeps the current file of a workspace copy in its history before it is overwritten. Returns the history file, or
 * undefined when there was nothing to keep.
 */
export async function backupWorkspaceTemplate(fileService: IFileService, workspaceRoot: URI, templateId: string, copyFile: URI, now: Date = new Date()): Promise<URI | undefined> {
	return backupTemplateToDir(fileService, templateHistoryDir(workspaceRoot, templateId), copyFile, now);
}

/** Keeps the current content of a template file as `<historyDir>/v<version>_<stamp>.yaml`. */
export async function backupTemplateToDir(fileService: IFileService, dir: URI, copyFile: URI, now: Date = new Date()): Promise<URI | undefined> {
	if (!await fileService.exists(copyFile)) {
		return undefined;
	}
	// CI-149: the history keeps versions of the template, not the run results an older file still carried
	const content = templateBytesForWrite((await fileService.readFile(copyFile)).value);
	let version = 1;
	try {
		version = templateVersionOf(parseTemplateYaml(content.toString()) as ICustomModule);
	} catch { /* unreadable: kept as v1 */ }
	let target = URI.joinPath(dir, `v${version}_${stamp(now)}.yaml`);
	for (let n = 2; await fileService.exists(target); n++) {
		target = URI.joinPath(dir, `v${version}_${stamp(now)}_${n}.yaml`);
	}
	await fileService.writeFile(target, content);
	return target;
}

export interface ITemplateHistoryEntry {
	readonly uri: URI;
	readonly fileName: string;
	readonly version: number;
	readonly basedOnGlobalVersion: number | undefined;
	/** "2026-11-29 10:12:03" (from the file name). */
	readonly savedAt: string;
	readonly name: string;
}

/** The kept versions of a workspace copy, newest first. */
export async function listTemplateHistory(fileService: IFileService, workspaceRoot: URI, templateId: string): Promise<ITemplateHistoryEntry[]> {
	return listTemplateHistoryDir(fileService, templateHistoryDir(workspaceRoot, templateId), templateId);
}

/** The kept versions in one history folder, newest first. */
export async function listTemplateHistoryDir(fileService: IFileService, dir: URI, templateId: string): Promise<ITemplateHistoryEntry[]> {
	if (!await fileService.exists(dir)) {
		return [];
	}
	const entries: ITemplateHistoryEntry[] = [];
	for (const child of (await fileService.resolve(dir)).children ?? []) {
		const m = child.name.match(/^v(\d+)_(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})(?:_\d+)?\.ya?ml$/);
		if (child.isDirectory || !m) {
			continue;
		}
		let mod: ICustomModule | undefined;
		try {
			mod = parseTemplateYaml((await fileService.readFile(child.resource)).value.toString()) as ICustomModule | undefined;
		} catch { /* listed from its name */ }
		entries.push({
			uri: child.resource,
			fileName: child.name,
			version: mod ? templateVersionOf(mod) : Number(m[1]),
			basedOnGlobalVersion: typeof mod?.basedOnGlobalVersion === 'number' ? mod.basedOnGlobalVersion : undefined,
			savedAt: `${m[2]}-${m[3]}-${m[4]} ${m[5]}:${m[6]}:${m[7]}`,
			name: (mod && typeof mod.name === 'string' && mod.name) || templateId
		});
	}
	return entries.sort((a, b) => b.savedAt.localeCompare(a.savedAt) || b.fileName.localeCompare(a.fileName, undefined, { numeric: true }));
}

/** One line of the Version History list: "v3 · saved 2026-11-29 10:12:03 · based on global v3". */
export function describeHistoryEntry(entry: ITemplateHistoryEntry): string {
	return `${versionLabel(entry.version)} · saved ${entry.savedAt}${entry.basedOnGlobalVersion !== undefined ? ` · based on global ${versionLabel(entry.basedOnGlobalVersion)}` : ''}`;
}

/** A module as written to a workspace copy (bookkeeping kept, run state dropped by the caller's normalisation). */
function workspaceCopyData(template: ICustomModule, now: Date): Record<string, unknown> {
	const data: Record<string, unknown> = JSON.parse(JSON.stringify(withoutRuntimeDataForWrite(template)));
	data.storageScope = 'workspace';
	data.updatedAt = now.getTime();
	return data;
}

/**
 * Writes a workspace copy (keeping the previous file in the history first). Returns the history file of the
 * previous version, if any.
 */
export async function writeWorkspaceTemplateCopy(fileService: IFileService, workspaceRoot: URI, copyFile: URI, template: ICustomModule, now: Date = new Date()): Promise<URI | undefined> {
	const kept = await backupWorkspaceTemplate(fileService, workspaceRoot, template.id, copyFile, now);
	await fileService.writeFile(copyFile, VSBuffer.fromString(stringifyYaml(workspaceCopyData(template, now)) + '\n'));
	return kept;
}

/**
 * "Use This Version": the history file becomes the workspace copy again (the current copy is kept in the history
 * first). Tickets are not changed.
 */
export async function restoreTemplateVersion(fileService: IFileService, workspaceRoot: URI, templateId: string, entry: Pick<ITemplateHistoryEntry, 'uri'>, copyFile: URI, now: Date = new Date()): Promise<URI | undefined> {
	const content = templateBytesForWrite((await fileService.readFile(entry.uri)).value);
	const kept = await backupWorkspaceTemplate(fileService, workspaceRoot, templateId, copyFile, now);
	await fileService.writeFile(copyFile, content);
	return kept;
}

/** The workspace copy's file for `templateId` under `workspaceRoot` (existing copy, else the default place). */
export async function workspaceCopyFileOf(fileService: IFileService, globalTemplateDir: URI, workspaceRoot: URI, templateId: string): Promise<URI> {
	const found = (await findTemplateLocations(fileService, globalTemplateDir, workspaceRoot, templateId)).workspaceCopy;
	return found && found.root.toString() === workspaceRoot.toString() ? found.uri : workspaceCopyUri(workspaceRoot, templateId);
}

export interface INewTicketsChoiceResult {
	/** The workspace copies written. */
	readonly written: URI[];
	/** History files of the versions they replaced. */
	readonly kept: URI[];
}

/**
 * Applies the answer to "Use these choices for new <Type> tickets from now on?":
 * - thisWorkspace: `template` becomes this workspace's copy (created when it had none);
 * - allWorkspaces: the same for this workspace and every other workspace that has a copy of the template;
 * - notNow: nothing is written (new tickets keep using the current template).
 */
export async function applyNewTicketsChoice(fileService: IFileService, choice: NewTicketsChoice, template: ICustomModule, globalTemplateDir: URI, currentRoot: URI | undefined, allRoots: readonly URI[], now: Date = new Date()): Promise<INewTicketsChoiceResult> {
	const written: URI[] = [];
	const kept: URI[] = [];
	if (choice === 'notNow') {
		return { written, kept };
	}
	const targets: { root: URI; file: URI }[] = [];
	if (currentRoot) {
		targets.push({ root: currentRoot, file: await workspaceCopyFileOf(fileService, globalTemplateDir, currentRoot, template.id) });
	}
	if (choice === 'allWorkspaces') {
		for (const root of allRoots) {
			const copy = (await findTemplateLocations(fileService, globalTemplateDir, root, template.id)).workspaceCopy;
			if (copy) {
				targets.push({ root: copy.root, file: copy.uri });
			}
		}
	}
	const seen = new Set<string>();
	for (const t of targets) {
		if (seen.has(t.file.toString())) {
			continue;
		}
		seen.add(t.file.toString());
		const k = await writeWorkspaceTemplateCopy(fileService, t.root, t.file, template, now);
		written.push(t.file);
		if (k) {
			kept.push(k);
		}
	}
	return { written, kept };
}

/** The versions a workspace knows of a template (global, its copy, its history): to recognise legacy snapshots. */
export async function knownTemplateVersions(fileService: IFileService, templates: readonly (ICustomModule | undefined)[], historyOf?: { root: URI; templateId: string }): Promise<IKnownTemplateVersion[]> {
	const known: IKnownTemplateVersion[] = templates.filter((t): t is ICustomModule => !!t).map(knownTemplateVersion);
	if (historyOf) {
		for (const e of await listTemplateHistory(fileService, historyOf.root, historyOf.templateId)) {
			try {
				known.push(knownTemplateVersion(parseTemplateYaml((await fileService.readFile(e.uri)).value.toString()) as ICustomModule));
			} catch { /* unreadable */ }
		}
	}
	return known;
}

// ---------------------------------------------------------------------------------------------------------------------
// Where a loaded template came from (never written to a file: non-enumerable, lost on JSON copies)
// ---------------------------------------------------------------------------------------------------------------------

export interface ITemplateSource {
	readonly kind: 'global' | 'workspace';
	readonly uri: URI;
}

const TEMPLATE_SOURCE_KEY = '__templateSource';

export function setTemplateSource(template: object, source: ITemplateSource): void {
	Object.defineProperty(template, TEMPLATE_SOURCE_KEY, { value: source, enumerable: false, configurable: true, writable: true });
}

export function templateSourceOf(template: object): ITemplateSource | undefined {
	const v = Reflect.get(template, TEMPLATE_SOURCE_KEY);
	return v && typeof v === 'object' ? v as ITemplateSource : undefined;
}

/**
 * CI-124: the scope a UI delete of this loaded template acts on: for a workspace copy
 * (`<workspace>/.agents/entity_type(s)/<id>.yaml`) that workspace's folder, else undefined (the global template).
 */
export function templateDeleteWorkspaceOf(template: object | undefined): URI | undefined {
	const source = template ? templateSourceOf(template) : undefined;
	return source?.kind === 'workspace' ? dirname(dirname(dirname(source.uri))) : undefined;
}

/** CI-124: the confirm-dialog text of a UI template delete in that scope. */
export function templateDeleteConfirmDetail(moduleId: string, workspaceUri: URI | undefined): string {
	const what = workspaceUri
		? `This deletes only this workspace's copy of the template (${moduleId}.yaml in ${workspaceUri.fsPath}/.agents/entity_type). The global template is kept.`
		: `This deletes only the global template (${moduleId}.yaml). The copies of this template saved in workspaces are kept.`;
	return `${what} Other workspaces' copies and all existing tickets of this type (with their template snapshots) are kept and keep their data.`;
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-85 / CI-99: the versions of a template a ticket can move to. CI-99 (two-level push): a new global version first
// reaches a workspace; tickets only see the versions of their own workspace (its copy and its history, or the global
// template and its history when the workspace has no copy). Global versions the workspace has not taken are not listed.
// ---------------------------------------------------------------------------------------------------------------------


export type TemplateVersionSource = 'workspace' | 'global' | 'workspaceHistory' | 'globalHistory';

export interface IAvailableTemplateVersion {
	readonly version: number;
	readonly template: ICustomModule;
	/** Components hash. */
	readonly hash: string;
	/** "2026-11-29 10:12:03", when known. */
	readonly date?: string;
	/** Where it comes from; the first (most current) source wins when two sources hold the same version. */
	readonly sources: TemplateVersionSource[];
	/** CI-99: the workspace's current template (its copy, else the global template). */
	readonly latest: boolean;
}

const SOURCE_LABELS: Record<TemplateVersionSource, string> = {
	workspace: 'workspace current', global: 'global current', workspaceHistory: 'workspace history', globalHistory: 'global history'
};

/** "v3 · 2026-11-29 10:12:03 · workspace current, global history" */
export function describeAvailableVersion(v: IAvailableTemplateVersion): string {
	return [versionLabel(v.version), ...(v.date ? [v.date] : []), v.sources.map(s => SOURCE_LABELS[s]).join(', ')].join(' · ');
}

function dateOf(mod: ICustomModule | undefined): string | undefined {
	const t = mod?.updatedAt;
	if (typeof t !== 'number' || !Number.isFinite(t) || t <= 0) {
		return undefined;
	}
	const d = new Date(t);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

interface IFoundTemplateVersion {
	readonly source: TemplateVersionSource;
	readonly template: ICustomModule;
	readonly date?: string;
}

async function readHistoryVersions(fileService: IFileService, source: TemplateVersionSource, entries: readonly ITemplateHistoryEntry[]): Promise<IFoundTemplateVersion[]> {
	const found: IFoundTemplateVersion[] = [];
	for (const e of entries) {
		try {
			const mod = parseTemplateYaml((await fileService.readFile(e.uri)).value.toString()) as ICustomModule;
			if (mod && typeof mod === 'object') {
				found.push({ source, template: mod, date: e.savedAt });
			}
		} catch { /* unreadable */ }
	}
	return found;
}

/**
 * CI-99: one entry per version and content; the first entry (the current template) is "Latest"; newest version first
 * (same version: Latest first, then the most recent date).
 */
export function composeAvailableVersions(found: readonly IFoundTemplateVersion[]): IAvailableTemplateVersion[] {
	const byKey = new Map<string, { version: number; template: ICustomModule; hash: string; date?: string; sources: TemplateVersionSource[]; latest: boolean }>();
	found.forEach((f, i) => {
		const k = knownTemplateVersion(f.template);
		const key = `${k.version}:${k.hash}`;
		const existing = byKey.get(key);
		if (existing) {
			if (!existing.sources.includes(f.source)) {
				existing.sources.push(f.source);
			}
		} else {
			byKey.set(key, { version: k.version, template: f.template, hash: k.hash, date: f.date, sources: [f.source], latest: i === 0 && (f.source === 'workspace' || f.source === 'global') });
		}
	});
	return [...byKey.values()].sort((a, b) => b.version - a.version || Number(b.latest) - Number(a.latest) || (b.date ?? '').localeCompare(a.date ?? ''));
}

/**
 * CI-99: the versions a ticket of `typeId` in `startFolder` can move to: the versions of ITS workspace only. With a
 * workspace copy: the copy (Latest) and the workspace history; without one: the global template (Latest) and the
 * global history. Newest version first.
 */
export async function listAvailableTemplateVersions(fileService: IFileService, globalTemplateDir: URI, startFolder: URI, typeId: string): Promise<IAvailableTemplateVersion[]> {
	const loc = await findTemplateLocations(fileService, globalTemplateDir, startFolder, typeId);
	if (loc.workspaceCopy) {
		const copy = loc.workspaceCopy.module;
		const history = await listTemplateHistory(fileService, loc.workspaceCopy.root, copy.id ?? typeId);
		return composeAvailableVersions([{ source: 'workspace', template: copy, date: dateOf(copy) }, ...await readHistoryVersions(fileService, 'workspaceHistory', history)]);
	}
	return listGlobalTemplateVersions(fileService, globalTemplateDir, typeId, loc.global?.module);
}

/** CI-99: the global template (Latest) and its history: the versions of a workspace without its own copy. */
export async function listGlobalTemplateVersions(fileService: IFileService, globalTemplateDir: URI, typeId: string, global?: ICustomModule): Promise<IAvailableTemplateVersion[]> {
	const mod = global ?? (await findTemplateLocations(fileService, globalTemplateDir, undefined, typeId)).global?.module;
	const id = mod?.id ?? typeId;
	const history = await listTemplateHistoryDir(fileService, globalTemplateHistoryDir(globalTemplateDir, id), id);
	return composeAvailableVersions([...(mod ? [{ source: 'global' as const, template: mod, date: dateOf(mod) }] : []), ...await readHistoryVersions(fileService, 'globalHistory', history)]);
}

/** CI-99: whether `version` is one of the versions a workspace has (same content). */
export function hasAvailableVersion(versions: readonly IAvailableTemplateVersion[], target: { hash: string }): boolean {
	return versions.some(v => v.hash === target.hash);
}

/** CI-99: a row of the ticket's "Change Template Version" pick. */
export interface ITicketVersionPick {
	readonly label: string;
	readonly description: string;
	readonly version: IAvailableTemplateVersion;
	/** The ticket's own version. */
	readonly current: boolean;
}

/**
 * CI-99: the rows of the ticket's "Change Template Version" pick: the workspace's versions (newest first); the
 * workspace's current template is tagged "Latest", the ticket's own version "Current", the others upgrade / downgrade.
 */
export function ticketVersionPicks(versions: readonly IAvailableTemplateVersion[], ticketHash: string, ticketVersion: number | undefined): ITicketVersionPick[] {
	return versions.map(v => {
		const current = v.hash === ticketHash;
		const direction = versionChangeDirection(ticketVersion, v.version);
		const tags = [...(v.latest ? ['Latest'] : []), ...(current ? ['Current'] : [])];
		const move = current ? [] : [direction === 'upgrade' ? 'upgrade' : direction === 'downgrade' ? 'downgrade' : 'change'];
		return { label: describeAvailableVersion(v), description: [...tags, ...move].join(' · '), version: v, current };
	});
}

/** CI-99: the quiet hint of a ticket whose version differs from its workspace's current template. */
export interface ITicketVersionHint {
	/** `older`: the workspace has a newer version; `workspaceOlder`: the ticket is on a newer version than the workspace. */
	readonly kind: 'older' | 'workspaceOlder';
	/** The pill: "v2 available" / "Workspace uses v2". */
	readonly label: string;
	readonly tooltip: string;
}

/** CI-99: the hint was dismissed for exactly this workspace version (same components hash). */
export function isTemplateHintDismissed(snapshot: Pick<ITemplateSnapshot, 'dismissedTemplateHash'>, workspaceHash: string | undefined): boolean {
	return !!workspaceHash && snapshot.dismissedTemplateHash === workspaceHash;
}

/** CI-99: the tooltip of the hint's "×". */
export function dismissHintTooltip(ticketVersion: number | undefined): string {
	return `Dismiss: keep using ${versionLabel(ticketVersion)}`;
}

/**
 * CI-99: the hint compares the ticket's snapshot with its WORKSPACE's current template (the copy, else the global
 * template), never with a global version the workspace has not taken. A legacy snapshot without a version shows "v?".
 * `changed`: the workspace template's content differs from the snapshot; `dismissed`: hidden for this workspace version
 * ({@link isTemplateHintDismissed}).
 */
export function ticketVersionHintState(changed: boolean, workspaceVersion: number | undefined, ticketVersion: number | undefined, dismissed = false): ITicketVersionHint | undefined {
	if (!changed || workspaceVersion === undefined || dismissed) {
		return undefined;
	}
	if (ticketVersion === undefined || ticketVersion < workspaceVersion) {
		return { kind: 'older', label: `${versionLabel(workspaceVersion)} available`, tooltip: ticketVersionHint(workspaceVersion, ticketVersion) };
	}
	if (ticketVersion > workspaceVersion) {
		return {
			kind: 'workspaceOlder',
			label: `Workspace uses ${versionLabel(workspaceVersion)}`,
			tooltip: `This workspace uses template ${versionLabel(workspaceVersion)}. This ticket uses ${versionLabel(ticketVersion)}. Click to move it to the workspace's version.`
		};
	}
	return undefined;
}

/** "upgrade" / "downgrade" / "change" (same or unknown version). */
export function versionChangeDirection(from: number | undefined, to: number): 'upgrade' | 'downgrade' | 'change' {
	if (from === undefined || from === to) {
		return 'change';
	}
	return to > from ? 'upgrade' : 'downgrade';
}

// ---------------------------------------------------------------------------------------------------------------------
// CI-87: versions come from explicit saves only
// ---------------------------------------------------------------------------------------------------------------------

/**
 * The template designer auto-persists every edit. Those auto-saves keep `version` (and `versionHash`, the content hash
 * of the last versioned save) and write no history entry; the content the file had at the last versioned save is kept
 * aside in `<history dir>/saved_base.yaml` so that the saved version stays readable. A new version is made only by an
 * explicit save ("Save Module Schema", AI template tools, other deliberate template actions), compared with the last
 * versioned content: identical (e.g. a component added, then deleted) means no new version and no history entry.
 */
export interface ITemplateSavePlan {
	readonly version: number;
	readonly versionHash: string;
	/** A new version was made (the previous one went to the history). */
	readonly bumped: boolean;
	/** Edits since the last versioned save remain (auto-save). */
	readonly unsaved: boolean;
}

/**
 * Decides the version of a save over `existing` and keeps the history consistent (call it before the file is written):
 * - auto-save: same version; the last versioned content is kept aside once (`saved_base.yaml`), dropped again when the
 *   content is back to it;
 * - explicit save: +1 only when the content differs from the last versioned content; the previous version goes to the
 *   history (the kept-aside content, or the file itself when there were no auto-saves).
 */
export async function prepareTemplateSave(fileService: IFileService, historyDir: URI, file: URI, existing: object | null | undefined, next: object, autoSave: boolean, now: Date = new Date()): Promise<ITemplateSavePlan> {
	const nextHash = templateContentHash(next);
	if (!existing) {
		return { version: templateVersionOf(next), versionHash: nextHash, bumped: false, unsaved: false };
	}
	const version = templateVersionOf(existing);
	const savedHash = savedVersionHashOf(existing);
	const base = URI.joinPath(historyDir, SAVED_BASE_FILE_NAME);
	if (autoSave) {
		if (nextHash === savedHash) {
			if (await fileService.exists(base)) {
				await fileService.del(base);
			}
			return { version, versionHash: savedHash, bumped: false, unsaved: false };
		}
		if (!await fileService.exists(base) && templateContentHash(existing) === savedHash && await fileService.exists(file)) {
			await fileService.writeFile(base, templateBytesForWrite((await fileService.readFile(file)).value));
		}
		return { version, versionHash: savedHash, bumped: false, unsaved: true };
	}
	if (nextHash === savedHash) {
		if (await fileService.exists(base)) {
			await fileService.del(base);
		}
		return { version, versionHash: savedHash, bumped: false, unsaved: false };
	}
	if (await fileService.exists(base)) {
		await backupTemplateToDir(fileService, historyDir, base, now);
		await fileService.del(base);
	} else {
		await backupTemplateToDir(fileService, historyDir, file, now);
	}
	return { version: version + 1, versionHash: nextHash, bumped: true, unsaved: false };
}
