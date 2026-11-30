/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { decodeBase64, encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';

/**
 * Voice Note recordings of a Sub-Workflow ticket (CI-89).
 *
 * A normal workflow keeps each recording inline in `workflow_flowchart.json` (`clip.audioDataUrl`, a base64 data URL).
 * A Sub-Workflow ticket keeps them as files in its ticket folder instead, one file per clip:
 *
 *     <ticket folder>/.agents/voice_notes/<node id>/<clip id>.<ext>      (e.g. .webm)
 *
 * and `sub_workflow.json` keeps only the reference on the clip (`audioFile`, relative to the ticket folder, plus
 * `audioBytes`). Transcript, duration and mime type stay on the clip as before. So running a Sub-Workflow never reads
 * the audio; its canvas reads the files when it is opened (and a clip is played).
 *
 * This file is pure logic (paths, data URL codec, the externalize plan); the IO is `subWorkflowVoiceNoteFiles.ts`.
 */

/** Folder of the recordings, relative to the ticket folder. */
export const SUB_WORKFLOW_VOICE_NOTES_REL_DIR = '.agents/voice_notes';

/** The clip fields this file reads and writes (a subset of `IVoiceNoteClip`). */
export interface IVoiceNoteClipAudioFields {
	id?: string;
	audioDataUrl?: string;
	audioFile?: string;
	audioBytes?: number;
	mimeType?: string;
}

/** A recording to write: `relPath` (relative to the ticket folder) gets the bytes of `dataUrl`. */
export interface IVoiceNoteAudioWrite {
	readonly relPath: string;
	readonly dataUrl: string;
	readonly bytes: number;
}

/** A recording file to copy inside the ticket folder (a copied / duplicated node keeps the clip of its source). */
export interface IVoiceNoteAudioCopy {
	readonly fromRelPath: string;
	readonly toRelPath: string;
}

/** What has to happen on disk so that a definition's clip references are all backed by files. */
export interface IVoiceNoteAudioPlan {
	readonly writes: IVoiceNoteAudioWrite[];
	readonly copies: IVoiceNoteAudioCopy[];
	/** Every recording file the definition references after the plan (anything else under the folder is an orphan). */
	readonly referenced: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function safeSegment(value: string | undefined, fallback: string): string {
	const cleaned = (value || '').replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 100);
	return cleaned || fallback;
}

/** `audio/webm;codecs=opus` → `audio/webm` (lowercase). */
export function baseAudioMime(mime: string | undefined): string {
	return (mime || '').split(';')[0].trim().toLowerCase();
}

/** File extension for an audio mime type (`webm` when unknown: what the recorder produces). */
export function audioExtensionForMime(mime: string | undefined): string {
	switch (baseAudioMime(mime)) {
		case 'audio/ogg': return 'ogg';
		case 'audio/mp4':
		case 'audio/x-m4a':
		case 'audio/m4a':
		case 'audio/aac': return 'm4a';
		case 'audio/mpeg':
		case 'audio/mp3': return 'mp3';
		case 'audio/wav':
		case 'audio/wave':
		case 'audio/x-wav': return 'wav';
		default: return 'webm';
	}
}

/** Mime type for a recording file name (used when the clip has none). */
export function audioMimeForFileName(name: string): string {
	const ext = (name.split('.').pop() || '').toLowerCase();
	switch (ext) {
		case 'ogg': return 'audio/ogg';
		case 'm4a': return 'audio/mp4';
		case 'mp3': return 'audio/mpeg';
		case 'wav': return 'audio/wav';
		default: return 'audio/webm';
	}
}

/** `.agents/voice_notes/<node id>/<clip id>.<ext>` (ids reduced to `[A-Za-z0-9_-]`). */
export function voiceNoteAudioRelPath(nodeId: string, clipId: string, mime: string | undefined): string {
	return `${SUB_WORKFLOW_VOICE_NOTES_REL_DIR}/${safeSegment(nodeId, 'node')}/${safeSegment(clipId, 'clip')}.${audioExtensionForMime(mime)}`;
}

/** True for a path this feature may read, write or delete: inside `.agents/voice_notes/`, no `..`, no absolute path. */
export function isVoiceNoteAudioRelPath(relPath: string | undefined): relPath is string {
	if (typeof relPath !== 'string' || !relPath.startsWith(`${SUB_WORKFLOW_VOICE_NOTES_REL_DIR}/`)) {
		return false;
	}
	const parts = relPath.split('/');
	return parts.every(p => p.length > 0 && p !== '.' && p !== '..') && !relPath.includes('\\');
}

/** Splits a base64 data URL; `undefined` when it is not one. */
export function parseAudioDataUrl(dataUrl: string | undefined): { mime: string; base64: string } | undefined {
	if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
		return undefined;
	}
	const comma = dataUrl.indexOf(',');
	if (comma < 0) {
		return undefined;
	}
	const header = dataUrl.slice(5, comma);
	if (!/;base64$/i.test(header)) {
		return undefined;
	}
	return { mime: header.slice(0, -';base64'.length), base64: dataUrl.slice(comma + 1) };
}

/** Number of bytes encoded by a base64 string (without decoding it). */
export function base64ByteLength(base64: string): number {
	const clean = base64.replace(/[\s]/g, '');
	if (!clean) {
		return 0;
	}
	const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
	return Math.floor(clean.length * 3 / 4) - padding;
}

/** The bytes of a base64 audio data URL; `undefined` when it is not one. */
export function decodeAudioDataUrl(dataUrl: string | undefined): VSBuffer | undefined {
	const parsed = parseAudioDataUrl(dataUrl);
	return parsed ? decodeBase64(parsed.base64) : undefined;
}

/** `data:<mime>;base64,<bytes>` (the same shape the recorder produces). */
export function encodeAudioDataUrl(bytes: VSBuffer, mime: string): string {
	return `data:${mime || 'audio/webm'};base64,${encodeBase64(bytes)}`;
}

/** Calls `visit` for every Voice Note clip of the given canvas nodes (node → pipeline step → voice_note component). */
export function forEachVoiceNoteClip(nodes: readonly unknown[] | undefined, visit: (clip: IVoiceNoteClipAudioFields, nodeId: string) => void): void {
	for (const node of Array.isArray(nodes) ? nodes : []) {
		if (!isRecord(node) || !Array.isArray(node.pipeline)) {
			continue;
		}
		const nodeId = typeof node.id === 'string' ? node.id : '';
		for (const step of node.pipeline) {
			const comp = isRecord(step) && isRecord(step.component) ? step.component : undefined;
			if (!comp || comp.type !== 'voice_note' || !Array.isArray(comp.voiceClips)) {
				continue;
			}
			for (const clip of comp.voiceClips) {
				if (isRecord(clip)) {
					visit(clip as IVoiceNoteClipAudioFields, nodeId);
				}
			}
		}
	}
}

/**
 * Collects what has to happen on disk while clips are turned into file references (shared by Sub-Workflow tickets,
 * CI-89, and ticket Voice Note components, CI-92). {@link addClip} modifies the clip in place (pass copies):
 *
 * - a clip with audio (`audioDataUrl`) gets `audioFile` = its canonical path (owner key / clip id) and `audioBytes`;
 *   the audio is removed from the clip and listed in `writes`;
 * - a clip with only a reference keeps it; when the reference is not its canonical path (the node or component was
 *   copied, duplicated or renamed), the file is listed in `copies` and the reference moves to the canonical path;
 * - a clip with neither (a recording lost before CI-89) is left as is.
 *
 * The same canonical path used twice (two clips with the same owner key and clip id) is written once.
 */
export class VoiceNoteAudioPlanBuilder {
	private readonly _writes: IVoiceNoteAudioWrite[] = [];
	private readonly _copies: IVoiceNoteAudioCopy[] = [];
	private readonly _referenced = new Set<string>();

	/** Externalizes one clip owned by `ownerKey` (node id or component key). Returns true when the clip changed. */
	addClip(clip: IVoiceNoteClipAudioFields, ownerKey: string): boolean {
		const before = `${clip.audioDataUrl === undefined ? '' : 'd'}|${clip.audioFile ?? ''}|${clip.audioBytes ?? ''}|${clip.mimeType ?? ''}`;
		const parsed = parseAudioDataUrl(clip.audioDataUrl);
		if (parsed && parsed.base64.length > 0) {
			const relPath = voiceNoteAudioRelPath(ownerKey, clip.id || '', clip.mimeType || parsed.mime);
			const bytes = base64ByteLength(parsed.base64);
			if (!this._referenced.has(relPath)) {
				this._writes.push({ relPath, dataUrl: clip.audioDataUrl!, bytes });
			}
			this._referenced.add(relPath);
			clip.audioFile = relPath;
			clip.audioBytes = bytes;
			if (!clip.mimeType && parsed.mime) {
				clip.mimeType = parsed.mime;
			}
			delete clip.audioDataUrl;
			return true;
		}
		if (typeof clip.audioDataUrl === 'string') {
			// An empty or non-data URL is not audio worth keeping
			delete clip.audioDataUrl;
		}
		if (isVoiceNoteAudioRelPath(clip.audioFile)) {
			const relPath = voiceNoteAudioRelPath(ownerKey, clip.id || '', clip.mimeType || audioMimeForFileName(clip.audioFile));
			if (relPath !== clip.audioFile && !this._referenced.has(relPath)) {
				this._copies.push({ fromRelPath: clip.audioFile, toRelPath: relPath });
			}
			this._referenced.add(relPath);
			clip.audioFile = relPath;
		} else if (clip.audioFile !== undefined) {
			delete clip.audioFile;
			delete clip.audioBytes;
		}
		const after = `${clip.audioDataUrl === undefined ? '' : 'd'}|${clip.audioFile ?? ''}|${clip.audioBytes ?? ''}|${clip.mimeType ?? ''}`;
		return before !== after;
	}

	/** Externalizes every clip object of a `voiceClips` list. Returns true when any clip changed. */
	addClips(clips: unknown, ownerKey: string): boolean {
		let changed = false;
		for (const clip of Array.isArray(clips) ? clips : []) {
			if (isRecord(clip) && this.addClip(clip as IVoiceNoteClipAudioFields, ownerKey)) {
				changed = true;
			}
		}
		return changed;
	}

	build(): IVoiceNoteAudioPlan {
		return { writes: [...this._writes], copies: [...this._copies], referenced: [...this._referenced] };
	}
}

/** Turns the clips of `nodes` (modified in place: pass a copy) into file references; see {@link VoiceNoteAudioPlanBuilder}. */
export function externalizeVoiceNoteAudio(nodes: readonly unknown[] | undefined): IVoiceNoteAudioPlan {
	const builder = new VoiceNoteAudioPlanBuilder();
	forEachVoiceNoteClip(nodes, (clip, nodeId) => builder.addClip(clip, nodeId));
	return builder.build();
}

/** The recording files referenced by the clips of `nodes`. */
export function collectVoiceNoteAudioRefs(nodes: readonly unknown[] | undefined): string[] {
	const refs = new Set<string>();
	forEachVoiceNoteClip(nodes, clip => {
		if (isVoiceNoteAudioRelPath(clip.audioFile)) {
			refs.add(clip.audioFile);
		}
	});
	return [...refs];
}

/** True when a clip can be played: it has its audio, or a reference to its recording file. */
export function voiceNoteClipHasAudio(clip: IVoiceNoteClipAudioFields | undefined | null): boolean {
	return !!clip && ((typeof clip.audioDataUrl === 'string' && clip.audioDataUrl.length > 0) || isVoiceNoteAudioRelPath(clip.audioFile));
}
