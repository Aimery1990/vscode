/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { VSBuffer, encodeHex } from '../../../../base/common/buffer.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ITicketFieldValue, replaceTicketFieldValues, ticketFieldSourceOf, TicketFieldSource } from '../common/ticketChangeLog.js';
import { IVoiceNoteAudioPlan, VoiceNoteAudioPlanBuilder } from '../../workflowsManager/common/subWorkflowVoiceNotes.js';
import { externalizeVoiceValueText, removeOrphanTicketVoiceFiles, ticketVoiceOwnerKey, voiceRefsDropped, writeTicketVoiceFiles } from '../common/ticketVoiceNotes.js';
import {
	collectTicketFieldReferences, inlineFormOfTicketFieldValue, ITicketFieldExternalization, ITicketFieldSlot, planTicketFieldSlots,
	resolveTicketFieldReferencesInContent, restoreUnchangedTicketFieldReferences, TicketFieldResolvedForm, ticketFieldSlotsOf
} from '../common/ticketFieldReferences.js';
import {
	decodeTicketFieldText, findTicketFieldVersionByHash, formatTicketFieldReference, mayContainTicketFieldReference, parseTicketFieldReference, parseTicketFieldVersionFileName,
	sanitizeTicketFieldKey, ticketFieldCurrentValueUri, TICKET_FIELD_VERSION_HASH_CHARS, TICKET_FIELD_VERSION_PLAIN_EXTENSION, ticketFieldVersionFileName, ticketFieldVersionRelativePath, ticketFieldVersionsDir
} from '../common/ticketFieldStore.js';

/*
 * Field files of a ticket (CI-50 / CI-51), IO side:
 * - versions: `.agents/fields/<key>.versions/<stamp>_<sha12>.txt.gz` (CI-50),
 * - current values of long fields: `.agents/fields/<key>.txt`, referenced from the field value in ticket.md /
 *   README.md / instruction.md (CI-51, format in `common/ticketFieldStore.ts`).
 *
 * Every READER of those three files resolves the references through {@link resolveTicketFileContent} /
 * {@link readTicketFileResolved}: the resolved text is exactly the text the file had before the value was moved out,
 * so the existing parsers work unchanged. Every WRITER goes through `writeTicketFiles` (ticketChangeRecorder.ts),
 * which splits long values out again.
 */

/** The ticket's `.agents` folder for a file in it (legacy tickets keep ticket.md in the ticket folder itself). */
export function ticketConfigDirOf(fileUri: URI): URI {
	const dir = dirname(fileUri);
	return basename(dir) === '.agents' ? dir : URI.joinPath(dir, '.agents');
}

/** The ticket folder of a ticket file (`<ticket>/.agents/ticket.md` or legacy `<ticket>/ticket.md`). */
export function ticketFolderOfFile(fileUri: URI): URI {
	return dirname(ticketConfigDirOf(fileUri));
}

export async function sha256Hex(text: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
	return encodeHex(VSBuffer.wrap(new Uint8Array(digest)));
}

async function gzip(text: string): Promise<Uint8Array | undefined> {
	if (typeof CompressionStream === 'undefined') {
		return undefined;
	}
	const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

export async function gunzip(bytes: Uint8Array): Promise<string> {
	const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
	return new Response(stream).text();
}

async function listFileNames(fileService: IFileService, dir: URI): Promise<string[]> {
	try {
		return ((await fileService.resolve(dir)).children || []).filter(c => !c.isDirectory).map(c => c.name);
	} catch {
		return []; // folder does not exist yet
	}
}

/**
 * Stores a full value as a version of its field (`.agents/fields/<key>.versions/<stamp>_<sha12>.txt.gz`), reusing an
 * existing version with the same hash. With `requireNewest`, an existing version is reused only when it is the newest
 * one (so the newest version always equals the current value file). Returns the full SHA-256 and the path relative to
 * the ticket folder. `fieldKey` overrides the key derived from the field id.
 */
export async function storeTicketFieldVersion(fileService: IFileService, configDir: URI, field: { id: string; label: string; key?: string }, text: string, at: Date, requireNewest = false): Promise<{ hash: string; path: string }> {
	const hash = await sha256Hex(text);
	const key = field.key ?? sanitizeTicketFieldKey(field.id, field.label);
	const dir = ticketFieldVersionsDir(configDir, key);
	const existing = await listFileNames(fileService, dir);
	let reuse = findTicketFieldVersionByHash(existing, hash);
	if (reuse && requireNewest) {
		const stamps = existing.map(n => parseTicketFieldVersionFileName(n)?.stamp).filter((s): s is string => !!s).sort();
		const newest = stamps[stamps.length - 1];
		const prefix = hash.slice(0, TICKET_FIELD_VERSION_HASH_CHARS);
		reuse = existing.find(n => {
			const p = parseTicketFieldVersionFileName(n);
			return p?.hashPrefix === prefix && p.stamp === newest;
		});
	}
	if (reuse) {
		return { hash, path: ticketFieldVersionRelativePath(key, reuse) };
	}
	const compressed = await gzip(text);
	const name = compressed ? ticketFieldVersionFileName(at, hash) : ticketFieldVersionFileName(at, hash, TICKET_FIELD_VERSION_PLAIN_EXTENSION);
	await fileService.writeFile(URI.joinPath(dir, name), compressed ? VSBuffer.wrap(compressed) : VSBuffer.fromString(text));
	return { hash, path: ticketFieldVersionRelativePath(key, name) };
}

// ------------------------------------------------------------------------------------------------
// Read path (CI-51)
// ------------------------------------------------------------------------------------------------

/** Reads current value files by their paths relative to the ticket folder; missing / unreadable files are left out. */
async function readCurrentValues(fileService: IFileService, ticketFolder: URI, paths: Iterable<string>): Promise<Map<string, string>> {
	const values = new Map<string, string>();
	for (const path of new Set(paths)) {
		const uri = URI.joinPath(ticketFolder, ...path.split('/'));
		try {
			values.set(path, (await fileService.readFile(uri)).value.toString());
		} catch {
			console.warn(`[TicketFieldFiles] Referenced field file is missing: ${uri.toString()}`);
		}
	}
	return values;
}

/**
 * Resolves the field references of a ticket file's content (ticket.md / README.md / instruction.md; other files are
 * returned unchanged): every `@file(.agents/fields/<key>.txt) ...` value is replaced by the content of that file.
 * A missing file leaves the reference text in place. The file is the source of truth: a stale `sha256` / `chars` in
 * the reference is ignored (and rewritten on the next save).
 */
export async function resolveTicketFileContent(fileService: IFileService, fileUri: URI, content: string, form: TicketFieldResolvedForm = 'flatten'): Promise<string> {
	const source = ticketFieldSourceOf(basename(fileUri));
	if (!source || !mayContainTicketFieldReference(content)) {
		return content;
	}
	return resolveTicketFileContentOf(fileService, source, ticketFolderOfFile(fileUri), content, form);
}

async function resolveTicketFileContentOf(fileService: IFileService, source: TicketFieldSource, ticketFolder: URI, content: string, form: TicketFieldResolvedForm): Promise<string> {
	const refs = collectTicketFieldReferences(source, content);
	if (refs.length === 0) {
		return content;
	}
	const values = await readCurrentValues(fileService, ticketFolder, refs.map(r => r.ref.path));
	return resolveTicketFieldReferencesInContent(source, content, values, form);
}

/**
 * Reads a ticket file with its field references resolved. Throws like `readFile` when the file is missing.
 * CI-158: `form: 'exact'` puts a value that cannot stand inline in its exact one line form (`@text:"..."`) instead of
 * its lossy one line form, for readers that decode it (`decodeTicketFieldText`) to show / return the full value.
 */
export async function readTicketFileResolved(fileService: IFileService, uri: URI, options?: { length?: number; form?: TicketFieldResolvedForm }): Promise<string> {
	const content = (await fileService.readFile(uri, options?.length !== undefined ? { length: options.length } : undefined)).value.toString();
	return resolveTicketFileContent(fileService, uri, content, options?.form);
}

/** {@link readTicketFileResolved}, or undefined when the file does not exist / cannot be read. */
export async function readTicketFileResolvedIfExists(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		if (!await fileService.exists(uri)) {
			return undefined;
		}
		return await readTicketFileResolved(fileService, uri);
	} catch {
		return undefined;
	}
}

/**
 * CI-106: the full value of one field value as stored (a reference is replaced by the content of its file; a missing
 * file leaves the reference text). Readers that need a field's full multi-line value use this instead of parsing the
 * resolved file text (where such a value is put on one line, see `resolveTicketFieldReferencesInContent`).
 */
export async function resolveTicketFieldValue(fileService: IFileService, ticketFolder: URI, value: string): Promise<string> {
	const ref = parseTicketFieldReference(value);
	if (!ref) {
		// CI-158: an exact one line form (not normally persisted) is its value
		return decodeTicketFieldText(value) ?? value;
	}
	const values = await readCurrentValues(fileService, ticketFolder, [ref.path]);
	return values.get(ref.path) ?? value;
}

// ------------------------------------------------------------------------------------------------
// Write path (CI-51)
// ------------------------------------------------------------------------------------------------

const TRACKED_FILE_NAMES = ['ticket.md', 'README.md', 'instruction.md'];

export interface ITicketFileWritePlanItem {
	readonly uri: URI;
	/** Content as given by the writer. */
	readonly content: string;
	readonly source: TicketFieldSource | undefined;
	/** Persisted content before the write (raw), undefined for a new or untracked file. */
	readonly oldRaw: string | undefined;
	/**
	 * Field values before / after the write with every reference resolved to its full value (what the change log
	 * compares). CI-106: taken from the spans of the RAW contents, never by parsing a resolved text (a resolved
	 * multi-line value is no valid ticket file text). `oldFields` is undefined for a new or untracked file.
	 */
	readonly oldFields: Map<string, ITicketFieldValue> | undefined;
	readonly newFields: Map<string, ITicketFieldValue>;
	/** What is written: long values (and values that cannot stand inline) replaced by references. */
	finalContent: string;
	/** What is written when a value file cannot be written: every value inline, in a form that keeps the structure. */
	readonly inlineContent: string;
	readonly externalized: ITicketFieldExternalization[];
}

export interface ITicketFileWritePlan {
	readonly configDir: URI;
	readonly ticketFolder: URI;
	readonly items: ITicketFileWritePlanItem[];
	/** Field keys referenced by the tracked files of the ticket that are not part of this write. */
	readonly otherKeys: Set<string>;
	/** CI-92: the Voice Note recording files to write before the ticket files (values keep only references). */
	readonly voiceAudio?: IVoiceNoteAudioPlan;
	/** CI-92: the write dropped a recording reference: unreferenced recording files go to the trash afterwards. */
	readonly voiceRefsDropped?: boolean;
}

async function readRaw(fileService: IFileService, uri: URI): Promise<string | undefined> {
	try {
		if (!await fileService.exists(uri)) {
			return undefined;
		}
		return (await fileService.readFile(uri)).value.toString();
	} catch {
		return undefined;
	}
}

/** CI-106: the field values of a raw ticket file content, references resolved (one read per referenced file). */
async function readTicketFieldSlots(fileService: IFileService, source: TicketFieldSource, ticketFolder: URI, rawContent: string): Promise<ITicketFieldSlot[]> {
	const refs = collectTicketFieldReferences(source, rawContent);
	const values = refs.length ? await readCurrentValues(fileService, ticketFolder, refs.map(r => r.ref.path)) : new Map<string, string>();
	return ticketFieldSlotsOf(source, rawContent, values);
}

/** CI-92: Voice Note values keep their recordings as files (`.agents/voice_notes/...`), not inline. */
function externalizeSlotVoice(source: TicketFieldSource, slots: ITicketFieldSlot[], builder: VoiceNoteAudioPlanBuilder): ITicketFieldSlot[] {
	if (source !== 'ticket.md') {
		return slots;
	}
	return slots.map(s => {
		if (!s.value.includes('"voiceClips"')) {
			return s;
		}
		const value = externalizeVoiceValueText(s.value, ticketVoiceOwnerKey(s.span.label), builder);
		return value === undefined || value === s.value ? s : { ...s, value };
	});
}

function fieldMapOf(source: TicketFieldSource, slots: readonly ITicketFieldSlot[]): Map<string, ITicketFieldValue> {
	return new Map(slots.map(s => [s.span.id, { id: s.span.id, label: s.span.label, source, value: s.value }]));
}

/**
 * Plans a write of one ticket's files: resolves the field values of the old and new contents and splits the long
 * values (and the values that cannot stand inline, CI-106) of the new contents into current value files. Nothing is
 * written here.
 *
 * CI-106: the new content is read as written (references stay single lines); a value a writer got resolved from a
 * reader and wrote back unchanged gets its reference back. A resolved multi-line value is never parsed out of text.
 */
export async function planTicketFileWrites(fileService: IFileService, configDir: URI, writes: readonly { uri: URI; content: string }[]): Promise<ITicketFileWritePlan> {
	const ticketFolder = dirname(configDir);
	const voiceBuilder = new VoiceNoteAudioPlanBuilder();
	interface IPending { uri: URI; content: string; source: TicketFieldSource; oldRaw: string | undefined; oldSlots: ITicketFieldSlot[] | undefined; written: string; slots: ITicketFieldSlot[] }
	const pending: { untracked?: ITicketFileWritePlanItem; tracked?: IPending; uri: URI }[] = [];
	for (const w of writes) {
		const source = ticketFieldSourceOf(basename(w.uri));
		if (!source) {
			pending.push({ uri: w.uri, untracked: { uri: w.uri, content: w.content, source, oldRaw: undefined, oldFields: undefined, newFields: new Map(), finalContent: w.content, inlineContent: w.content, externalized: [] } });
			continue;
		}
		const oldRaw = await readRaw(fileService, w.uri);
		let oldSlots = oldRaw === undefined ? undefined : await readTicketFieldSlots(fileService, source, ticketFolder, oldRaw);
		const written = oldSlots ? restoreUnchangedTicketFieldReferences(source, w.content, oldSlots) : w.content;
		const slots = externalizeSlotVoice(source, await readTicketFieldSlots(fileService, source, ticketFolder, written), voiceBuilder);
		// the old values in the same form, so moving inline audio to files is not recorded as a value change
		oldSlots = oldSlots && externalizeSlotVoice(source, oldSlots, new VoiceNoteAudioPlanBuilder());
		pending.push({ uri: w.uri, tracked: { uri: w.uri, content: w.content, source, oldRaw, oldSlots, written, slots } });
	}

	// Keys claimed by the other tracked files of the ticket (not written now) and by the previous contents.
	const claimed = new Map<string, string>();
	const otherKeys = new Set<string>();
	const writtenUris = new Set(pending.map(i => i.uri.toString()));
	for (const name of TRACKED_FILE_NAMES) {
		const source = ticketFieldSourceOf(name)!;
		for (const uri of [URI.joinPath(configDir, name), URI.joinPath(ticketFolder, name)]) {
			if (writtenUris.has(uri.toString())) {
				break;
			}
			const raw = await readRaw(fileService, uri);
			if (raw === undefined) {
				continue;
			}
			for (const r of collectTicketFieldReferences(source, raw)) {
				claimed.set(r.ref.fieldKey, `${source}:${r.fieldId}`);
				otherKeys.add(r.ref.fieldKey);
			}
			break;
		}
	}
	const previousKeysOf = new Map<IPending, Map<string, string>>();
	for (const { tracked: p } of pending) {
		if (!p) {
			continue;
		}
		const previous = new Map<string, string>();
		if (p.oldRaw !== undefined) {
			for (const r of collectTicketFieldReferences(p.source, p.oldRaw)) {
				previous.set(r.fieldId, r.ref.fieldKey);
				if (!claimed.has(r.ref.fieldKey)) {
					claimed.set(r.ref.fieldKey, `${p.source}:${r.fieldId}`);
				}
			}
		}
		previousKeysOf.set(p, previous);
	}

	const items: ITicketFileWritePlanItem[] = [];
	for (const { untracked, tracked: p } of pending) {
		if (!p) {
			items.push(untracked!);
			continue;
		}
		// CI-242: a value moved to another key of the same file with its reference kept (a renamed card) keeps its field
		// file: the claim of the old key by the previous content goes to the new key
		const newIds = new Set(p.slots.map(s => s.span.id));
		for (const slot of p.slots) {
			const key = slot.ref?.fieldKey;
			const owner = key ? claimed.get(key) : undefined;
			if (key && owner?.startsWith(`${p.source}:`) && !otherKeys.has(key) && !newIds.has(owner.slice(p.source.length + 1)) && previousKeysOf.get(p)?.get(owner.slice(p.source.length + 1)) === key) {
				claimed.set(key, `${p.source}:${slot.span.id}`);
			}
		}
		const { externalize, inline } = planTicketFieldSlots(p.source, p.slots, claimed, previousKeysOf.get(p));
		const byId = new Map(p.slots.map(s => [s.span.id, s]));
		const refs = new Map<string, string>(inline);
		for (const e of externalize) {
			refs.set(e.fieldId, formatTicketFieldReference({ fieldKey: e.fieldKey, sha256: await sha256Hex(e.value), chars: e.value.length }));
		}
		// voice values changed by the audio externalization are written in their new form
		for (const s of p.slots) {
			if (!refs.has(s.span.id) && !s.ref && s.value !== s.span.value) {
				refs.set(s.span.id, inlineFormOfTicketFieldValue(p.source, s.value));
			}
		}
		const replaceWith = (values: ReadonlyMap<string, string>) => values.size === 0 ? p.written : replaceTicketFieldValues(p.source, p.written, span => {
			const v = values.get(span.id);
			return v === undefined || v === span.value ? undefined : v;
		});
		const inlineValues = new Map<string, string>(refs);
		for (const e of externalize) {
			inlineValues.set(e.fieldId, inlineFormOfTicketFieldValue(p.source, byId.get(e.fieldId)?.value ?? e.value));
		}
		items.push({
			uri: p.uri, content: p.content, source: p.source, oldRaw: p.oldRaw,
			oldFields: p.oldSlots && fieldMapOf(p.source, p.oldSlots),
			newFields: fieldMapOf(p.source, p.slots),
			finalContent: replaceWith(refs),
			inlineContent: replaceWith(inlineValues),
			externalized: externalize
		});
	}
	const voiceAudio = voiceBuilder.build();
	const voiceText = (fields: Map<string, ITicketFieldValue> | undefined) => fields ? [...fields.values()].map(f => f.value).join('\n') : undefined;
	const dropped = items.some(i => i.source && voiceRefsDropped(voiceText(i.oldFields), voiceText(i.newFields) ?? ''));
	return { configDir, ticketFolder, items, otherKeys, voiceAudio, voiceRefsDropped: dropped };
}

/**
 * Executes a planned write: current value files first (an unchanged file is not rewritten), then the ticket files,
 * then removes current value files that are no longer referenced (versions are kept). When a value file cannot be
 * written, its ticket file is written with the values inline instead.
 */
export async function executeTicketFileWritePlan(fileService: IFileService, plan: ITicketFileWritePlan): Promise<void> {
	if (plan.voiceAudio) {
		await writeTicketVoiceFiles(fileService, plan.ticketFolder, plan.voiceAudio);
	}
	for (const item of plan.items) {
		try {
			for (const e of item.externalized) {
				const uri = ticketFieldCurrentValueUri(plan.configDir, e.fieldKey);
				if (await readRaw(fileService, uri) !== e.value) {
					await fileService.writeFile(uri, VSBuffer.fromString(e.value));
				}
			}
		} catch (err) {
			console.warn('[TicketFieldFiles] Failed to write a field value file, keeping the values inline:', err);
			item.finalContent = item.inlineContent;
			item.externalized.length = 0;
		}
	}
	for (const item of plan.items) {
		// CI-130: ticket.md (relations, status, ...) is written atomically (temp file + rename) when the file system can,
		// so a failed write never leaves a half-written ticket
		const atomic = basename(item.uri).toLowerCase() === 'ticket.md' && fileService.hasCapability(item.uri, FileSystemProviderCapabilities.FileAtomicWrite);
		await fileService.writeFile(item.uri, VSBuffer.fromString(item.finalContent), atomic ? { atomic: { postfix: '.vsctmp' } } : undefined);
	}

	// Remove current value files the written files referenced before and nothing references now.
	const referenced = new Set(plan.otherKeys);
	const previous = new Set<string>();
	for (const item of plan.items) {
		if (!item.source) {
			continue;
		}
		collectTicketFieldReferences(item.source, item.finalContent).forEach(r => referenced.add(r.ref.fieldKey));
		if (item.oldRaw !== undefined) {
			collectTicketFieldReferences(item.source, item.oldRaw).forEach(r => previous.add(r.ref.fieldKey));
		}
	}
	for (const key of previous) {
		if (referenced.has(key)) {
			continue;
		}
		try {
			const uri = ticketFieldCurrentValueUri(plan.configDir, key);
			if (await fileService.exists(uri)) {
				await fileService.del(uri);
			}
		} catch (err) {
			console.warn('[TicketFieldFiles] Failed to remove an unreferenced field value file:', err);
		}
	}
	if (plan.voiceRefsDropped) {
		try {
			await removeOrphanTicketVoiceFiles(fileService, plan.ticketFolder);
		} catch (err) {
			console.warn('[TicketFieldFiles] Failed to remove unreferenced Voice Note recordings:', err);
		}
	}
}

/** Makes sure the newest version of every externalized value is that value (links current value and history). `kept`: the value as a version may hold it (CI-272). */
export async function ensureExternalizedVersions(fileService: IFileService, plan: ITicketFileWritePlan, at: Date, kept: (value: string) => Promise<string> = async v => v): Promise<void> {
	for (const item of plan.items) {
		for (const e of item.externalized) {
			await storeTicketFieldVersion(fileService, plan.configDir, { id: e.fieldId, label: e.label, key: e.fieldKey }, await kept(e.value), at, true);
		}
	}
}
