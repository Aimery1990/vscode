/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import {
	diffTicketFieldMaps, replaceTicketFieldValues, ITicketChangeActor, ITicketChangeRecord, ITicketFieldChange, locateTicketFieldSpans, planTicketFieldChange,
	renderTicketChangeEntry, TICKET_CHANGE_ENTRY_KIND, TicketChangeActorInput,
	TicketChangeCoalescer, ticketChangeCoalescer, toTicketChangeActor
} from '../common/ticketChangeLog.js';
import { mayHoldRunRecord, withoutUncheckedRuns } from '../../aiAgent/common/oldRunRecords.js';
import { isTicketFieldVersionRelativePath } from '../common/ticketFieldStore.js';
import { collectTicketFieldReferences } from '../common/ticketFieldReferences.js';
import { ensureExternalizedVersions, executeTicketFileWritePlan, gunzip, ITicketFileWritePlan, ITicketFileWritePlanItem, planTicketFileWrites, storeTicketFieldVersion, ticketConfigDirOf } from './ticketFieldFiles.js';
import { formatTicketTimestamp, readTicketRecency, stampTicketLastUpdated, ticketMdUntrackedText } from '../common/ticketRecency.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { TicketWorklogStorage } from './ticketWorklogStorage.js';
import { assertAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { Emitter } from '../../../../base/common/event.js';

/*
 * Ticket field change recorder (CI-50): the shared write path of a ticket's field files.
 *
 * Every writer of `.agents/ticket.md`, `README.md` or `instruction.md` goes through {@link writeTicketFiles} /
 * {@link writeTicketFile} with the actor (User / AI Agent / Workflow). It reads the persisted files, writes the new
 * contents, diffs the tracked fields and records the changes into the ticket's work log (one `Worklogs/*.log` entry,
 * coalesced for consecutive saves of the same actor, except that Status / Priority changes always get an entry of
 * their own, UI-19). Full versions of large values are stored per field in
 * `.agents/fields/<field_key>.versions/` (see `common/ticketFieldStore.ts`).
 * CI-51: long values are written to `.agents/fields/<field_key>.txt` and referenced from the field (see
 * `ticketFieldFiles.ts`); the change log compares the resolved values, never the reference lines.
 * Logging never fails a write: errors are only reported to the console.
 */

export interface ITicketFileWrite {
	readonly uri: URI;
	readonly content: string;
}

/** CI-163: a ticket's Status changed (recorded in its work log). */
export interface ITicketStatusChanged {
	/** The ticket's `.agents` folder. */
	readonly configDir: URI;
	readonly oldStatus: string;
	readonly newStatus: string;
	/** Who changed it (User, AI Agent, Workflow, System). */
	readonly actorKind: string;
}

const onDidRecordTicketStatusChangeEmitter = new Emitter<ITicketStatusChanged>();
/** CI-163: fires after a Status change was recorded in a ticket's work log (any writer in this window). */
export const onDidRecordTicketStatusChange = onDidRecordTicketStatusChangeEmitter.event;

function fireStatusChanges(configDir: URI, changes: readonly ITicketFieldChange[], actor: ITicketChangeActor): void {
	for (const c of changes) {
		if (c.field === 'status' && c.newValue.trim() !== c.oldValue.trim()) {
			try {
				onDidRecordTicketStatusChangeEmitter.fire({ configDir, oldStatus: c.oldValue.trim(), newStatus: c.newValue.trim(), actorKind: actor.kind });
			} catch (err) {
				console.warn('[TicketChangeRecorder] A listener of status changes failed:', err);
			}
		}
	}
}

/** CI-272: what of a changed value may go into the change log and its versions (aiAgent/browser/oldRunProtection.ts). */
export interface ITicketChangeGuard {
	changes(ticketFolder: URI, changes: readonly ITicketFieldChange[]): Promise<ITicketFieldChange[]>;
	value(ticketFolder: URI, text: string): Promise<string>;
}

let changeGuard: ITicketChangeGuard | undefined;

export function setTicketChangeGuard(guard: ITicketChangeGuard | undefined): void {
	changeGuard = guard;
}

/** Without the guard nothing says what an old AI Agent result holds: then its texts are left out. */
async function guardedChanges(configDir: URI, changes: readonly ITicketFieldChange[]): Promise<ITicketFieldChange[]> {
	try {
		if (changeGuard) {
			return await changeGuard.changes(dirname(configDir), changes);
		}
	} catch {
		console.warn('[TicketChangeRecorder] Checking a change for protected content failed: AI Agent results are left out of the change log.');
	}
	return changes.map(c => ({ ...c, oldValue: withoutUncheckedRuns(c.oldValue), newValue: withoutUncheckedRuns(c.newValue) }));
}

async function guardedValue(configDir: URI, text: string): Promise<string> {
	try {
		return !mayHoldRunRecord(text) ? text : changeGuard ? await changeGuard.value(dirname(configDir), text) : withoutUncheckedRuns(text);
	} catch {
		return withoutUncheckedRuns(text);
	}
}

/** Writes are serialized per ticket config folder so that "read old, write new, diff" never interleaves. */
const ticketQueues = new Map<string, Promise<unknown>>();

function enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
	const previous = ticketQueues.get(key) || Promise.resolve();
	const next = previous.then(task, task);
	const settled = next.then(() => undefined, () => undefined);
	ticketQueues.set(key, settled);
	settled.then(() => {
		if (ticketQueues.get(key) === settled) {
			ticketQueues.delete(key);
		}
	});
	return next;
}

/** Waits until every queued ticket write and its change logging finished (tests). */
export async function flushTicketChangeRecorder(): Promise<void> {
	await Promise.all([...ticketQueues.values()]);
}

/** Options of a ticket file write. */
export interface ITicketWriteOptions {
	/**
	 * CI-242: the write is the relation logic's (`TicketRelationOps`), which writes both sides of a link together: only
	 * such a write may change Link To / Linked By of an existing ticket.md. Any other writer (a page save holding values
	 * it loaded earlier, a template update, the file writer of a run) keeps the file's current Link To / Linked By, so
	 * the two sides of a link can never be changed apart.
	 */
	readonly relations?: boolean;
}

/** CI-242: the ticket.md fields only the relation logic writes (see {@link ITicketWriteOptions.relations}). */
const RELATION_PAIR_FIELDS: readonly string[] = ['link_to', 'linked_by'];

/** Writes one ticket file and records its field changes. See {@link writeTicketFiles}. */
export function writeTicketFile(fileService: IFileService, uri: URI, content: string, actor?: TicketChangeActorInput, options?: ITicketWriteOptions): Promise<void> {
	return writeTicketFiles(fileService, [{ uri, content }], actor, options);
}

/**
 * Writes ticket files (any file is accepted; only ticket.md / README.md / instruction.md are diffed) and records the
 * changed field values of existing files into the ticket's work log. A newly created file records nothing.
 * `actor` defaults to User.
 */
export async function writeTicketFiles(fileService: IFileService, writes: readonly ITicketFileWrite[], actorInput?: TicketChangeActorInput, options?: ITicketWriteOptions): Promise<void> {
	// UI-40: no ticket change before the signed-in account is confirmed (the file write guard refuses it too)
	assertAnyAgentWriteAllowed();
	const actor = toTicketChangeActor(actorInput);
	const groups = new Map<string, { configDir: URI; writes: ITicketFileWrite[] }>();
	for (const w of writes) {
		const configDir = ticketConfigDirOf(w.uri);
		const key = configDir.toString();
		if (!groups.has(key)) {
			groups.set(key, { configDir, writes: [] });
		}
		groups.get(key)!.writes.push(w);
	}
	await Promise.all([...groups.entries()].map(([key, g]) => enqueue(key, () => writeGroup(fileService, g.configDir, g.writes, actor, options))));
}

async function writeGroup(fileService: IFileService, configDir: URI, writes: readonly ITicketFileWrite[], actor: ITicketChangeActor, options?: ITicketWriteOptions): Promise<void> {
	const plan = await planTicketFileWrites(fileService, configDir, writes);
	if (!options?.relations) {
		keepRelationPairs(plan);
	}
	const changes: ITicketFieldChange[] = [];
	for (const item of plan.items) {
		if (item.source && item.oldFields !== undefined) {
			// CI-242: a change's versions are kept in the folder of the field's value file (one key per field)
			const keys = ticketFieldKeysOfPlanItem(item);
			changes.push(...diffTicketFieldMaps(item.oldFields, item.newFields).map(c => keys.has(c.field) ? { ...c, fieldKey: keys.get(c.field) } : c));
		}
	}
	// UI-68: a content change sets Last Updated At / By of ticket.md (a no-op write or a re-serialization does not)
	const changed = changes.length > 0 || plan.items.some(isUntrackedTicketMdChange);
	const now = new Date();
	const stampedTicketMd = applyLastUpdated(plan, changed, actor, now);
	await executeTicketFileWritePlan(fileService, plan);
	if (changed && !stampedTicketMd) {
		// e.g. a Title / Description edit writes README.md only
		try {
			await stampTicketMdFile(fileService, configDir, actor, now);
		} catch (err) {
			console.warn('[TicketChangeRecorder] Failed to set Last Updated At:', err);
		}
	}
	try {
		if (changes.length > 0) {
			await recordTicketFieldChanges(fileService, configDir, changes, actor);
		}
	} catch (err) {
		console.warn('[TicketChangeRecorder] Failed to record ticket field changes:', err);
	}
	try {
		await ensureExternalizedVersions(fileService, plan, new Date(), v => guardedValue(configDir, v));
	} catch (err) {
		console.warn('[TicketChangeRecorder] Failed to store versions of externalized field values:', err);
	}
}

/**
 * CI-242: the file key of each field of a planned write that has a value file: the key it is written to now, else the
 * key it had before (a long value made short or removed). The same key names the field's `<key>.versions/` folder, so
 * the current value file and the history of a field are never in two folders (they were: `ai_agent` / `ai_agent_2`).
 */
export function ticketFieldKeysOfPlanItem(item: ITicketFileWritePlanItem): Map<string, string> {
	const keys = new Map<string, string>();
	if (item.source && item.oldRaw !== undefined) {
		for (const r of collectTicketFieldReferences(item.source, item.oldRaw)) {
			keys.set(r.fieldId, r.ref.fieldKey);
		}
	}
	if (item.source) {
		for (const r of collectTicketFieldReferences(item.source, item.finalContent)) {
			keys.set(r.fieldId, r.ref.fieldKey);
		}
	}
	for (const e of item.externalized) {
		keys.set(e.fieldId, e.fieldKey);
	}
	return keys;
}

/**
 * CI-242: puts the file's current Link To / Linked By back into the ticket.md items of a write that is not the relation
 * logic's (see {@link ITicketWriteOptions.relations}). A new ticket.md is written as given.
 */
function keepRelationPairs(plan: ITicketFileWritePlan): void {
	plan.items.forEach((item, idx) => {
		if (item.source !== 'ticket.md' || item.oldRaw === undefined || !item.oldFields) {
			return;
		}
		const restore = new Map<string, string>();
		for (const id of RELATION_PAIR_FIELDS) {
			const before = item.oldFields.get(id)?.value;
			const after = item.newFields.get(id)?.value;
			if (before !== undefined && after !== undefined && before !== after) {
				restore.set(id, before);
			}
		}
		if (restore.size === 0) {
			return;
		}
		const put = (text: string) => replaceTicketFieldValues('ticket.md', text, span => restore.get(span.id));
		const newFields = new Map(item.newFields);
		for (const [id, value] of restore) {
			const f = newFields.get(id);
			if (f) {
				newFields.set(id, { ...f, value });
			}
		}
		plan.items[idx] = { ...item, newFields, finalContent: put(item.finalContent), inlineContent: put(item.inlineContent) };
	});
}

/** UI-68: an existing ticket.md whose lines outside the tracked field values changed (e.g. Follow Children, sections). */
function isUntrackedTicketMdChange(item: ITicketFileWritePlanItem): boolean {
	if (item.source !== 'ticket.md' || item.oldRaw === undefined || item.oldRaw === item.finalContent) {
		return false;
	}
	const untracked = (text: string) => ticketMdUntrackedText(text, locateTicketFieldSpans('ticket.md', text));
	return untracked(item.oldRaw) !== untracked(item.finalContent);
}

/**
 * UI-68: sets Last Updated At / By in the ticket.md items of a planned write: now and the actor when `changed`, else
 * the persisted values again (a writer's own stamp on a write that changes nothing is dropped). Returns whether a
 * ticket.md item is part of the write.
 */
function applyLastUpdated(plan: ITicketFileWritePlan, changed: boolean, actor: ITicketChangeActor, now: Date): boolean {
	let found = false;
	plan.items.forEach((item, idx) => {
		if (item.source !== 'ticket.md' || item.oldRaw === undefined) {
			return;
		}
		found = true;
		let at: string | undefined;
		let by: string | undefined;
		if (changed) {
			at = formatTicketTimestamp(now);
			by = actor.kind;
		} else {
			const old = readTicketRecency(item.oldRaw);
			at = old.updatedAt;
			by = old.updatedBy;
			if (!at || !by) {
				return;
			}
		}
		const finalContent = stampTicketLastUpdated(item.finalContent, at, by);
		if (finalContent !== item.finalContent) {
			plan.items[idx] = { ...item, finalContent, inlineContent: stampTicketLastUpdated(item.inlineContent, at, by) };
		}
	});
	return found;
}

/** UI-68: sets Last Updated At / By in the ticket's ticket.md (`.agents/ticket.md`, else the legacy one) on disk. */
async function stampTicketMdFile(fileService: IFileService, configDir: URI, actor: ITicketChangeActor, now: Date): Promise<void> {
	for (const uri of [URI.joinPath(configDir, 'ticket.md'), URI.joinPath(dirname(configDir), 'ticket.md')]) {
		if (!await fileService.exists(uri)) {
			continue;
		}
		const raw = (await fileService.readFile(uri)).value.toString();
		const next = stampTicketLastUpdated(raw, formatTicketTimestamp(now), actor.kind);
		if (next !== raw) {
			await fileService.writeFile(uri, VSBuffer.fromString(next));
		}
		return;
	}
}

/**
 * UI-68: records a change of the ticket that is not a ticket file write (e.g. a template version change that kept every
 * value) as its Last Updated At / By, serialized with the ticket's writes.
 */
export function touchTicketLastUpdated(fileService: IFileService, ticketFileUri: URI, actorInput?: TicketChangeActorInput, now: Date = new Date()): Promise<void> {
	const configDir = ticketConfigDirOf(ticketFileUri);
	return enqueue(configDir.toString(), () => stampTicketMdFile(fileService, configDir, toTicketChangeActor(actorInput), now));
}

// ------------------------------------------------------------------------------------------------
// Logging
// ------------------------------------------------------------------------------------------------

/** Reads a stored field version by its path relative to the ticket folder (from a change record), or undefined. */
export async function readTicketFieldVersion(fileService: IFileService, ticketFolderOrConfigDir: URI, relativePath: string): Promise<string | undefined> {
	if (!isTicketFieldVersionRelativePath(relativePath)) {
		return undefined;
	}
	const ticketFolder = basename(ticketFolderOrConfigDir) === '.agents' ? dirname(ticketFolderOrConfigDir) : ticketFolderOrConfigDir;
	const uri = URI.joinPath(ticketFolder, ...relativePath.split('/'));
	try {
		if (!await fileService.exists(uri)) {
			return undefined;
		}
		const bytes = (await fileService.readFile(uri)).value;
		return relativePath.endsWith('.gz') ? await gunzip(bytes.buffer) : bytes.toString();
	} catch (err) {
		console.warn('[TicketChangeRecorder] Failed to read field version:', err);
		return undefined;
	}
}

async function buildRecords(fileService: IFileService, configDir: URI, changes: readonly (ITicketFieldChange & { at: number })[], actor: ITicketChangeActor): Promise<ITicketChangeRecord[]> {
	const records: ITicketChangeRecord[] = [];
	for (const c of changes) {
		const at = new Date(c.at);
		const planned = planTicketFieldChange(c, actor, at);
		if (planned.blobs.old !== undefined) {
			const v = await storeTicketFieldVersion(fileService, configDir, { id: c.field, label: c.label, key: c.fieldKey }, planned.blobs.old, at);
			planned.record.oldHash = v.hash;
			planned.record.oldPath = v.path;
		}
		if (planned.blobs.new !== undefined) {
			const v = await storeTicketFieldVersion(fileService, configDir, { id: c.field, label: c.label, key: c.fieldKey }, planned.blobs.new, at);
			planned.record.newHash = v.hash;
			planned.record.newPath = v.path;
		}
		records.push(planned.record);
	}
	return records;
}

/**
 * Records field changes of one ticket into its work log: merged into the latest change entry when the same actor
 * saved within the coalescing window and no other entry was written since, otherwise as a new entry.
 */
export async function recordTicketFieldChanges(fileService: IFileService, configDir: URI, changes: readonly ITicketFieldChange[], actor: ITicketChangeActor, now: Date = new Date()): Promise<void> {
	const kept = await guardedChanges(configDir, changes);
	if (kept.length) {
		await recordTicketFieldChangesIn(fileService, configDir, kept, actor, now);
	}
	fireStatusChanges(configDir, changes, actor);
}

async function recordTicketFieldChangesIn(fileService: IFileService, configDir: URI, changes: readonly ITicketFieldChange[], actor: ITicketChangeActor, now: Date): Promise<void> {
	const storage = new TicketWorklogStorage(fileService);
	const ticketKey = URI.joinPath(configDir, 'Worklogs').toString();
	const nowMs = now.getTime();

	const target = ticketChangeCoalescer.mergeTarget(ticketKey, actor, nowMs, changes);
	if (target && await fileService.exists(URI.joinPath(configDir, 'Worklogs', target.filename))) {
		TicketChangeCoalescer.merge(target, changes, nowMs);
		if (target.fields.size === 0) {
			await storage.deleteSinglePartEntry(configDir, target.filename);
			ticketChangeCoalescer.invalidate(ticketKey);
			return;
		}
		const records = await buildRecords(fileService, configDir, [...target.fields.values()], actor);
		const text = renderTicketChangeEntry(records, actor, target.timestamp, storage.formatFullDateTime(now));
		await storage.rewriteSinglePartEntry(configDir, target.filename, target.timestamp, {
			raw_content: text.markdown,
			update_summary: text.summary,
			update_by: actor.kind,
			actor_name: actor.name,
			entry_kind: TICKET_CHANGE_ENTRY_KIND
		});
		return;
	}

	const records = await buildRecords(fileService, configDir, changes.map(c => ({ ...c, at: nowMs })), actor);
	const startedAt = storage.formatFullDateTime(now);
	const text = renderTicketChangeEntry(records, actor, startedAt);
	const entry = await storage.saveWorklog(configDir, {
		raw_content: text.markdown,
		update_summary: text.summary,
		update_by: actor.kind,
		actor_name: actor.name,
		entry_kind: TICKET_CHANGE_ENTRY_KIND
	}, { customDate: new Date(nowMs) });
	if (entry.meta.totalParts === 1) {
		// saveWorklog may have moved the time stamp forward to avoid a file name clash: keep the header consistent
		if (entry.meta.timestamp !== startedAt) {
			const fixed = renderTicketChangeEntry(records, actor, entry.meta.timestamp);
			await storage.rewriteSinglePartEntry(configDir, entry.meta.partFiles[0], entry.meta.timestamp, {
				raw_content: fixed.markdown,
				update_summary: fixed.summary,
				update_by: actor.kind,
				actor_name: actor.name,
				entry_kind: TICKET_CHANGE_ENTRY_KIND
			});
		}
		ticketChangeCoalescer.start(ticketKey, { filename: entry.meta.partFiles[0], timestamp: entry.meta.timestamp }, actor, changes, nowMs);
	} else {
		ticketChangeCoalescer.invalidate(ticketKey);
	}
}

/**
 * Writes ready-made change records (e.g. attachment changes) as a new change entry of the ticket, serialized with the
 * ticket's field writes. The entry is never coalesced; the next field change starts a new entry.
 */
export function recordTicketChangeEntry(fileService: IFileService, configDir: URI, records: readonly ITicketChangeRecord[], actor: ITicketChangeActor, now: Date = new Date()): Promise<void> {
	return enqueue(configDir.toString(), async () => {
		const storage = new TicketWorklogStorage(fileService);
		const startedAt = storage.formatFullDateTime(now);
		const save = (timestamp: string) => {
			const text = renderTicketChangeEntry(records, actor, timestamp);
			return {
				raw_content: text.markdown,
				update_summary: text.summary,
				update_by: actor.kind,
				actor_name: actor.name,
				entry_kind: TICKET_CHANGE_ENTRY_KIND
			};
		};
		const entry = await storage.saveWorklog(configDir, save(startedAt), { customDate: now });
		if (entry.meta.totalParts === 1 && entry.meta.timestamp !== startedAt) {
			await storage.rewriteSinglePartEntry(configDir, entry.meta.partFiles[0], entry.meta.timestamp, save(entry.meta.timestamp));
		}
		ticketChangeCoalescer.invalidate(URI.joinPath(configDir, 'Worklogs').toString());
	});
}
