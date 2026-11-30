/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import {
	base64ByteLength,
	isVoiceNoteAudioRelPath,
	IVoiceNoteAudioPlan,
	parseAudioDataUrl,
	SUB_WORKFLOW_VOICE_NOTES_REL_DIR,
	VoiceNoteAudioPlanBuilder
} from '../../workflowsManager/common/subWorkflowVoiceNotes.js';
import { applyVoiceNoteAudioPlan, hydrateVoiceClipList, removeOrphanVoiceNoteFiles } from '../../workflowsManager/common/subWorkflowVoiceNoteFiles.js';
import { CUSTOM_FIELD_ID_PREFIX, replaceTicketFieldValues, TicketFieldSource } from './ticketChangeLog.js';
import { sanitizeTicketFieldKey } from './ticketFieldStore.js';

/*
 * CI-92: Voice Note recordings of a ticket are files in the ticket folder, like a Sub-Workflow's (CI-89):
 *
 *     <ticket>/.agents/voice_notes/<component key>/<clip id>.<ext>
 *
 * The component key is the field key of the component's name (`Voice Memo` → `voice_memo`, the same key as its
 * `.agents/fields/` file). Wherever the ticket keeps clips, a clip holds only `audioFile` (relative to the ticket
 * folder) and `audioBytes`; transcript, duration and mime type stay on the clip:
 *
 * - the component's value in ticket.md (`{"voiceClips": [...], ...}`; also when it is an `@file` field value);
 * - the Freestyle structure (`freestyle_schema.json`) and the template snapshot (`template_snapshot.json`): the
 *   `voiceClips` of a `voice_note` component;
 * - archived values (`removed_values.json`): the value text of an entry.
 *
 * Old tickets with the audio inline (`audioDataUrl`) are read as before; their next save writes the files.
 */

/** The `voice_notes` sub-folder key of a ticket component (by its name, like ticket values are stored). */
export function ticketVoiceOwnerKey(label: string): string {
	return sanitizeTicketFieldKey(CUSTOM_FIELD_ID_PREFIX + label, label);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The value object of a Voice Note value text (`{"voiceClips": [...]}`), else `undefined`. */
export function parseVoiceValueText(text: string | undefined): Record<string, unknown> & { voiceClips: unknown[] } | undefined {
	if (typeof text !== 'string' || !text.includes('"voiceClips"')) {
		return undefined;
	}
	const trimmed = text.trim();
	if (!trimmed.startsWith('{')) {
		return undefined;
	}
	try {
		const parsed: unknown = JSON.parse(trimmed);
		return isRecord(parsed) && Array.isArray(parsed.voiceClips) ? parsed as Record<string, unknown> & { voiceClips: unknown[] } : undefined;
	} catch {
		return undefined;
	}
}

/** Externalizes the clips of a Voice Note value text; returns the new text, or `undefined` when nothing changed. */
export function externalizeVoiceValueText(text: string, ownerKey: string, builder: VoiceNoteAudioPlanBuilder): string | undefined {
	const value = parseVoiceValueText(text);
	if (!value) {
		return undefined;
	}
	// addClips also registers the references of unchanged clips
	return builder.addClips(value.voiceClips, ownerKey) ? JSON.stringify(value) : undefined;
}

/** Externalizes the Voice Note values of a ticket file's content (ticket.md); returns the (possibly same) content. */
export function externalizeTicketFileVoiceValues(source: TicketFieldSource, content: string, builder: VoiceNoteAudioPlanBuilder): string {
	if (source !== 'ticket.md' || !content.includes('"voiceClips"')) {
		return content;
	}
	return replaceTicketFieldValues(source, content, span => externalizeVoiceValueText(span.value, ticketVoiceOwnerKey(span.label), builder));
}

/** Externalizes the `voiceClips` of the `voice_note` components of a component list (modified in place). */
export function externalizeVoiceFields(fields: unknown, builder: VoiceNoteAudioPlanBuilder): boolean {
	let changed = false;
	for (const field of Array.isArray(fields) ? fields : []) {
		if (isRecord(field) && field.type === 'voice_note' && Array.isArray(field.voiceClips)) {
			const label = typeof field.label === 'string' && field.label ? field.label : (typeof field.id === 'string' ? field.id : 'voice_note');
			if (builder.addClips(field.voiceClips, ticketVoiceOwnerKey(label))) {
				changed = true;
			}
		}
	}
	return changed;
}

/** Externalizes the Voice Note values of archived entries (`{ label, value }`, modified in place). */
export function externalizeVoiceArchiveEntries(entries: unknown, builder: VoiceNoteAudioPlanBuilder): boolean {
	let changed = false;
	for (const entry of Array.isArray(entries) ? entries : []) {
		if (isRecord(entry) && typeof entry.value === 'string' && typeof entry.label === 'string') {
			const next = externalizeVoiceValueText(entry.value, ticketVoiceOwnerKey(entry.label), builder);
			if (next !== undefined) {
				entry.value = next;
				changed = true;
			}
		}
	}
	return changed;
}

/**
 * A clip as compared by template hashes and diffs: where the recording is stored (inline or a file) does not count,
 * only its size (a template keeps clips inline, its ticket snapshot keeps file references).
 */
export function canonicalVoiceClips(clips: readonly unknown[]): unknown[] {
	return clips.map(clip => {
		if (!isRecord(clip)) {
			return clip;
		}
		const { audioDataUrl, audioFile, audioBytes, audioInline, ...rest } = clip;
		void audioInline;
		const parsed = typeof audioDataUrl === 'string' ? parseAudioDataUrl(audioDataUrl) : undefined;
		const size = parsed ? base64ByteLength(parsed.base64) : (typeof audioBytes === 'number' && isVoiceNoteAudioRelPath(audioFile as string | undefined) ? audioBytes : undefined);
		return size !== undefined ? { ...rest, audio: size } : rest;
	});
}

const AUDIO_FILE_REF_RE = /\\*"audioFile\\*"\s*:\s*\\*"(\.agents\/voice_notes\/[^"\\]+)/g;

/** Every recording reference (`"audioFile": ".agents/voice_notes/..."`, also inside escaped JSON) in a text. */
export function collectVoiceRefsInText(text: string | undefined): string[] {
	const refs = new Set<string>();
	if (typeof text === 'string' && text.includes('audioFile')) {
		for (const m of text.matchAll(AUDIO_FILE_REF_RE)) {
			if (isVoiceNoteAudioRelPath(m[1])) {
				refs.add(m[1]);
			}
		}
	}
	return [...refs];
}

/** True when a write dropped a reference the old text had (then orphan files may have to go). */
export function voiceRefsDropped(oldText: string | undefined, newText: string): boolean {
	const now = new Set(collectVoiceRefsInText(newText));
	return collectVoiceRefsInText(oldText).some(r => !now.has(r));
}

/**
 * GET_TICKET / GET_OUTPUTS: a value text without inline audio. A clip that still has its audio inline (an old ticket
 * not saved since CI-92) keeps its size (`audioBytes`) and `audioInline: true`; other text is returned unchanged.
 */
export function stripInlineVoiceAudioFromValueText(text: string): string {
	if (typeof text !== 'string' || !text.includes('audioDataUrl')) {
		return text;
	}
	const value = parseVoiceValueText(text);
	if (!value) {
		return text;
	}
	let changed = false;
	for (const clip of value.voiceClips) {
		if (isRecord(clip) && typeof clip.audioDataUrl === 'string') {
			const parsed = parseAudioDataUrl(clip.audioDataUrl);
			if (parsed) {
				clip.audioBytes = base64ByteLength(parsed.base64);
				clip.audioInline = true;
			}
			delete clip.audioDataUrl;
			changed = true;
		}
	}
	return changed ? JSON.stringify(value) : text;
}

/**
 * Copy Ticket Content (JSON): the copied value carries the recordings inline again (read from the ticket's files), so
 * pasting it into another ticket stores them there. Walks objects, arrays and JSON value texts (a few levels deep).
 */
export async function inlineVoiceAudioForCopy(fileService: IFileService, ticketFolder: URI, value: unknown, depth = 0): Promise<unknown> {
	if (depth > 6) {
		return value;
	}
	if (typeof value === 'string') {
		const parsed = parseVoiceValueText(value);
		if (!parsed || !value.includes('audioFile')) {
			return value;
		}
		const res = await hydrateVoiceClipList(fileService, ticketFolder, parsed.voiceClips);
		return res.loaded > 0 ? JSON.stringify(parsed) : value;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			value[i] = await inlineVoiceAudioForCopy(fileService, ticketFolder, value[i], depth + 1);
		}
		return value;
	}
	if (isRecord(value)) {
		if (Array.isArray(value.voiceClips)) {
			await hydrateVoiceClipList(fileService, ticketFolder, value.voiceClips);
		}
		for (const [k, v] of Object.entries(value)) {
			if (k !== 'voiceClips') {
				value[k] = await inlineVoiceAudioForCopy(fileService, ticketFolder, v, depth + 1);
			}
		}
	}
	return value;
}

// ---------------------------------------------------------------------------------------------------------------------
// IO
// ---------------------------------------------------------------------------------------------------------------------

/** Writes the recording files of a plan into the ticket folder (before the file that references them). */
export async function writeTicketVoiceFiles(fileService: IFileService, ticketFolder: URI, plan: IVoiceNoteAudioPlan): Promise<void> {
	if (plan.writes.length > 0 || plan.copies.length > 0) {
		const res = await applyVoiceNoteAudioPlan(fileService, ticketFolder, plan, false);
		if (res.missing.length > 0) {
			console.warn(`[TicketVoiceNotes] Voice Note recording file(s) not found in ${ticketFolder.toString()}: ${res.missing.join(', ')}`);
		}
	}
}

/**
 * Every recording file the ticket references anywhere: the text files of its `.agents` folder (ticket files, the
 * structure, the snapshot, the archive, `@file` field values; also escaped JSON). Wider is safer: a file referenced
 * by anything is kept.
 */
export async function readTicketVoiceRefs(fileService: IFileService, ticketFolder: URI): Promise<Set<string>> {
	const refs = new Set<string>();
	const agents = URI.joinPath(ticketFolder, '.agents');
	const scan = async (dir: URI, recurse: boolean) => {
		let stat;
		try {
			stat = await fileService.resolve(dir, { resolveMetadata: true });
		} catch {
			return;
		}
		for (const child of stat.children || []) {
			if (child.isDirectory) {
				if (recurse && child.name === 'fields') {
					await scan(child.resource, false);
				}
				continue;
			}
			if (!/\.(md|json|txt|yaml|yml)$/i.test(child.name) || (child.size ?? 0) > 64 * 1024 * 1024) {
				continue;
			}
			try {
				const text = (await fileService.readFile(child.resource)).value.toString();
				collectVoiceRefsInText(text).forEach(r => refs.add(r));
			} catch {
				// unreadable: nothing referenced from it
			}
		}
	};
	await scan(agents, true);
	return refs;
}

/** Moves the ticket's recording files that nothing references any more to the trash. */
export async function removeOrphanTicketVoiceFiles(fileService: IFileService, ticketFolder: URI): Promise<string[]> {
	if (!await fileService.exists(URI.joinPath(ticketFolder, ...SUB_WORKFLOW_VOICE_NOTES_REL_DIR.split('/')))) {
		return [];
	}
	const refs = await readTicketVoiceRefs(fileService, ticketFolder);
	return removeOrphanVoiceNoteFiles(fileService, ticketFolder, [...refs]);
}

/**
 * Writes a JSON store of the ticket (`freestyle_schema.json`, `template_snapshot.json`, `removed_values.json`) with
 * its clips as file references: `serialize` gets a builder, turns the clips of a COPY of its value into references
 * (e.g. {@link externalizeVoiceFields}) and returns the file text. The recording files are written first. With
 * `cleanup`, recordings the old file referenced and nothing references now go to the trash.
 */
export async function writeTicketStoreWithVoiceFiles(fileService: IFileService, ticketFolder: URI, uri: URI, serialize: (builder: VoiceNoteAudioPlanBuilder) => string, cleanup: boolean): Promise<void> {
	const builder = new VoiceNoteAudioPlanBuilder();
	const text = serialize(builder);
	await writeTicketVoiceFiles(fileService, ticketFolder, builder.build());
	let oldText: string | undefined;
	if (cleanup) {
		try {
			oldText = (await fileService.exists(uri)) ? (await fileService.readFile(uri)).value.toString() : undefined;
		} catch {
			oldText = undefined;
		}
	}
	await fileService.writeFile(uri, VSBuffer.fromString(text));
	if (cleanup && voiceRefsDropped(oldText, text)) {
		await removeOrphanTicketVoiceFiles(fileService, ticketFolder);
	}
}
