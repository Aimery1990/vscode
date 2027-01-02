/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-332 (ANYAG-1329): the file of a ticket's MP3 / MP4 Player card for AnyAgent Web, to be played on the phone or
 * downloaded for the road. The website only names the card; which file is handed out is read from the card here, each
 * time, so a path never comes from the web. Only sound and video files (by name and by their first bytes) are sent,
 * never a link to somewhere else, in pieces of 2 MB. Its subtitles go along, and `media.dictation` brings the dictation
 * answers given on the phone back into the card. An Audio / TTS card works the same: its sound file, or the sound saved
 * in its template; its sentences come from the text that was read. Pure module: no I/O.
 */

import { StringSHA1 } from '../../../../base/common/hash.js';
import { detectMediaFileInfo } from '../../entityPersistence/common/entityPersistence.js';
import { DictationUnitKind, IDictationAnswer } from '../../voiceModels/common/dictation.js';
import { IMediaSubtitleFieldProps, mediaSubtitlesFileName, parseMediaSubtitlesState, resolveMediaSubtitlesConfig, SubtitleDisplayMode } from '../../voiceModels/common/subtitleConfig.js';
import { ISubtitleDocument, ISubtitleMediaIdentity, ISubtitleSegment, matchSubtitleDocument } from '../../voiceModels/common/subtitles.js';

export const MEDIA_PLAYER_TYPE = 'media_player';
const TTS_TYPE = 'tts';

/** One piece per request: base64 of 2 MB is about 2.7 MB, under the relay's 5 MB per message. */
export const WEB_MEDIA_PIECE_BYTES = 2 * 1024 * 1024;

/** The largest file the web plays or downloads (a phone's browser does not keep larger ones reliably). */
export const WEB_MEDIA_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** `full`: the card's file; `sound`: only the sound of its video; `reading-<id>`: a reading of a Reader card (CI-335). */
export type WebMediaVariant = 'full' | 'sound' | `reading-${string}`;

const isVariant = (v: unknown): v is WebMediaVariant => v === 'full' || v === 'sound' || (typeof v === 'string' && /^reading-[0-9a-f]{20}$/.test(v));

interface IMediaOf {
	readonly workspaceId: string;
	readonly ticketId: string;
	readonly cardId: string;
}

export type WebMediaRequest =
	/** what the card plays; with `sound` also the size of the sound-only copy (made when it is not there yet) */
	| IMediaOf & { readonly action: 'info'; readonly sound: boolean }
	| IMediaOf & { readonly action: 'piece'; readonly variant: WebMediaVariant; readonly offset: number; /** at most so many bytes */ readonly length?: number; readonly version?: string }
	/** dictation answers given on the phone, to be kept in the ticket */
	| IMediaOf & { readonly action: 'dictation'; readonly answers: Readonly<Record<string, IDictationAnswer>> };

/** Answers per request (the phone sends more in several) and the longest text of one. */
const DICTATION_ANSWERS_MAX = 500;
const DICTATION_TEXT_MAX = 5000;

type Json = Record<string, unknown>;

const isRecord = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

export function parseWebMediaRequest(method: string, p: Json): { ok: true; request: WebMediaRequest } | { ok: false; error: string } {
	const text = (k: string) => { const v = p[k]; return typeof v === 'string' && v.trim() && v.length <= 200 ? v.trim() : undefined; };
	const workspaceId = text('workspace_id');
	const ticketId = text('ticket_id');
	const cardId = text('card_id');
	if (!workspaceId || !ticketId || !cardId) {
		return { ok: false, error: `${!workspaceId ? 'workspace_id' : !ticketId ? 'ticket_id' : 'card_id'} is missing.` };
	}
	const of = { workspaceId, ticketId, cardId };
	if (method === 'media.info') {
		return { ok: true, request: { ...of, action: 'info', sound: p.sound === true } };
	}
	if (method === 'media.dictation') {
		const answers = readDictationAnswers(p.answers, Date.now());
		return answers ? { ok: true, request: { ...of, action: 'dictation', answers } } : { ok: false, error: 'answers cannot be read.' };
	}
	const variant = p.variant === undefined ? 'full' : p.variant;
	if (!isVariant(variant)) {
		return { ok: false, error: 'variant must be "full", "sound" or a reading.' };
	}
	const offset = p.offset === undefined ? 0 : p.offset;
	if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
		return { ok: false, error: 'offset must be a whole number from 0.' };
	}
	const length = p.length;
	if (length !== undefined && (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1)) {
		return { ok: false, error: 'length must be a whole number from 1.' };
	}
	return { ok: true, request: { ...of, action: 'piece', variant, offset, ...(length ? { length } : {}), ...(text('version') ? { version: text('version') } : {}) } };
}

/** The answers as the phone sent them, or undefined. An answer from a clock that is ahead counts as given now. */
export function readDictationAnswers(raw: unknown, now: number): Record<string, IDictationAnswer> | undefined {
	const list = isRecord(raw) ? Object.entries(raw) : [];
	if (!list.length || list.length > DICTATION_ANSWERS_MAX) {
		return undefined;
	}
	const count = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= DICTATION_TEXT_MAX;
	const out: Record<string, IDictationAnswer> = {};
	for (const [key, a] of list) {
		if (!/^(?:read:)?(?:seg|s\d{1,5})@\d{1,7}\.\d\d$/.test(key) || !isRecord(a) || typeof a.text !== 'string' || !a.text.trim() || a.text.length > DICTATION_TEXT_MAX
			|| !count(a.correct) || !count(a.total) || a.correct > a.total || typeof a.score !== 'number' || !(a.score >= 0 && a.score <= 1) || typeof a.at !== 'number' || !(a.at > 0)) {
			return undefined;
		}
		out[key] = { text: a.text, correct: a.correct, total: a.total, score: a.score, at: Math.min(Math.round(a.at), now) };
	}
	return out;
}

/** The player, Audio / TTS or Reader card with this id (or label). */
export function findMediaField(fields: readonly unknown[] | undefined, cardId: string): Json | undefined {
	const list = (fields ?? []).filter((f): f is Json => isRecord(f) && [MEDIA_PLAYER_TYPE, TTS_TYPE, 'reader'].includes(String(f.type || '').toLowerCase()));
	const want = cardId.trim().toLowerCase();
	return list.find(f => String(f.id || '').toLowerCase() === want) ?? list.find(f => String(f.label || '').toLowerCase() === want);
}

export interface IWebMediaCard {
	readonly path: string;
	readonly name: string;
	readonly rate: number;
}

/** A card's stored value as an object (a plain path is the file of an old value). */
export function mediaValueOf(stored: string | undefined): Json {
	const raw = (stored ?? '').trim();
	if (!raw || raw === 'None') {
		return {};
	}
	let parsed: unknown;
	if (raw.startsWith('{') && raw.endsWith('}')) {
		try { parsed = JSON.parse(raw); } catch { /* a plain path */ }
	}
	return isRecord(parsed) ? parsed : { mediaFilePath: raw };
}

/** What an Audio / TTS card plays and the text it reads, like the card on the computer has them. */
export interface IWebTtsCard {
	/** the sound the ticket made, `attachments/<name>` */
	readonly path: string;
	/** the sound saved in the template, when the ticket made none */
	readonly template: unknown;
	readonly rate: number;
	readonly label: string;
	/** exactly what is heard; empty when that is not known */
	readonly text: string;
}

export const isTtsCard = (field: Json): boolean => String(field.type || '').toLowerCase() === TTS_TYPE;

export function ttsOfCard(field: Json, stored: string | undefined): IWebTtsCard {
	const raw = (stored ?? '').trim();
	const value = raw.startsWith('{') ? mediaValueOf(raw) : {};
	const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
	const path = text(value.audioRelativePath);
	const rate = Number(value.ttsPlaybackRate ?? field.ttsPlaybackRate);
	// what was read for sure, else the card's text, unless it has a {variable}: then it is not what is heard
	const written = (path && text(value.text)) || text(field.defaultContent);
	return {
		path, template: path ? undefined : field.ttsAudioDataUrl, rate: rate >= 0.25 && rate <= 2.5 ? rate : 1, label: text(field.label) || text(field.id) || 'Audio',
		text: (path && text(value.lastSynthesizedText)) || (/\{[^{}\n]+\}/.test(written) ? '' : written)
	};
}

/** Where the dictation answers of an Audio / TTS card are kept: the card on the computer writes its own value anew. */
export function ttsDictationFile(fieldKey: string): string {
	return mediaSubtitlesFileName(fieldKey).replace('subtitles_', 'dictation_');
}

/** The answers in that file, as long as they belong to this sound and ticket (the copy of a ticket begins without any). */
export function readTtsDictation(json: string, ticketId: string, sound: string): Readonly<Record<string, IDictationAnswer>> {
	let doc: unknown;
	try { doc = JSON.parse(json); } catch { /* not readable: no answers */ }
	return isRecord(doc) && doc.ticket === ticketId && doc.sound === sound ? parseMediaSubtitlesState(doc).dictation ?? {} : {};
}

/** The sentences of an Audio / TTS card for the phone; `segments` are timed by the computer. */
export function ttsSubtitlesForWeb(segments: readonly ISubtitleSegment[], answers: Readonly<Record<string, IDictationAnswer>>): WebMediaSubtitles {
	const config = resolveMediaSubtitlesConfig({});
	return { state: 'ready', segments, mode: config.displayMode, unit: config.dictationUnit, seconds: config.dictationSeconds, autoPause: config.autoPause, answers };
}

/**
 * The subtitles of a card for the phone: `off` are switched off in the card's settings, `none` are not made yet, or
 * cannot be made (`note` says why).
 */
export type WebMediaSubtitles = { readonly state: 'off' | 'none'; readonly note?: string } | {
	readonly state: 'ready';
	/** why the subtitles may not fit the file, like the card says it */
	readonly note?: string;
	readonly segments: readonly ISubtitleSegment[];
	readonly duration?: number;
	readonly mode: SubtitleDisplayMode;
	readonly unit: DictationUnitKind;
	readonly seconds: number;
	readonly autoPause: boolean;
	readonly answers: Readonly<Record<string, IDictationAnswer>>;
};

/** Where the card's subtitles are kept in the ticket; undefined when it has none (or names a file of another kind). */
export function webSubtitlesFile(field: Json, value: Json): string | undefined {
	const file = field.mediaSubtitlesEnabled === true ? parseMediaSubtitlesState(value).subtitlesFile : undefined;
	return file && /^attachments\/subtitles_[a-z0-9_-]+\.json$/.test(file) ? file : undefined;
}

export function subtitlesForWeb(field: Json, value: Json, doc: ISubtitleDocument | undefined, media: ISubtitleMediaIdentity): WebMediaSubtitles {
	if (field.mediaSubtitlesEnabled !== true) {
		return { state: 'off' };
	}
	if (!doc?.segments.length) {
		return { state: 'none' };
	}
	const config = resolveMediaSubtitlesConfig(field as IMediaSubtitleFieldProps);
	const state = parseMediaSubtitlesState(value);
	const match = matchSubtitleDocument(doc, media);
	const note = match === 'other-file' ? `These subtitles were extracted from "${doc.mediaName}". Extract them again on the computer.` : match === 'changed' ? 'The file changed since its subtitles were extracted. Extract them again on the computer.' : undefined;
	return {
		state: 'ready', ...(note ? { note } : {}), segments: doc.segments, ...(doc.duration ? { duration: doc.duration } : {}),
		mode: state.subtitleDisplayMode ?? config.displayMode, unit: state.dictationUnit ?? config.dictationUnit, seconds: state.dictationSeconds ?? config.dictationSeconds,
		autoPause: state.dictationAutoPause ?? config.autoPause, answers: state.dictation ?? {}
	};
}

/** What the card plays now, worked out like the ticket page does: the ticket's value over the card's own settings. */
export function mediaOfCard(field: Json, stored: string | undefined): IWebMediaCard {
	const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
	const value = mediaValueOf(stored);
	const path = text(value.mediaFilePath ?? value.filePath ?? field.mediaFilePath);
	const fromPath = path.split(/[\\/]/).pop() ?? '';
	const rate = Number(value.mediaPlaybackRate ?? field.mediaPlaybackRate);
	return { path, name: text(value.mediaFileName ?? value.fileName ?? (value.mediaFilePath ? '' : field.mediaFileName)) || fromPath, rate: Number.isFinite(rate) && rate > 0 ? Math.min(2, Math.max(0.25, rate)) : 1 };
}

/** A name for this state of the file: another file or a changed one has another name. Never shows the path. */
export function webMediaVersion(path: string, size: number, mtime: number): string {
	const h = new StringSHA1();
	h.update(`${path}\n${size}\n${mtime}`);
	return h.digest().slice(0, 20);
}

/** Why this path or file is not sent to the web, or its kind and type. `{x}` is only worked out on the computer. */
export function checkWebMediaPath(card: IWebMediaCard): { readonly error: string } | { readonly kind: 'audio' | 'video'; readonly mime: string } {
	if (!card.path) {
		return { error: 'No file chosen yet. Choose one in this card on the computer.' };
	}
	const info = detectMediaFileInfo(card.path);
	if (!info.isRecognizedMedia) {
		return { error: `"${card.name}" is not a sound or video file, so it is not sent to the web.` };
	}
	return { kind: info.kind, mime: info.mimeType };
}

export function webMediaFileError(name: string, f: { readonly isFile: boolean; readonly isLink: boolean; readonly size: number }): string | undefined {
	if (f.isLink) {
		return `"${name}" is a link to somewhere else, so it is not sent to the web.`;
	}
	if (!f.isFile || !f.size) {
		return f.isFile ? `"${name}" is empty.` : `"${name}" is not a file.`;
	}
	return f.size > WEB_MEDIA_MAX_BYTES ? `"${name}" is larger than 2 GB. Play it on the computer.` : undefined;
}

/** Do the first bytes look like a sound or video file (whatever its name says)? */
export function looksLikeMedia(head: Uint8Array): boolean {
	const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
	const four = ascii(0, 4);
	return ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip'].includes(ascii(4, 8))
		|| (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) // Matroska / WebM
		|| (four === 'RIFF' && ['WAVE', 'AVI '].includes(ascii(8, 12)))
		|| four === 'OggS' || four === 'fLaC' || ascii(0, 3) === 'ID3' || ascii(0, 3) === 'FLV'
		|| (head[0] === 0xff && (head[1] & 0xe0) === 0xe0) // MP3 / AAC frames
		|| (head[0] === 0x30 && head[1] === 0x26 && head[2] === 0xb2 && head[3] === 0x75); // WMA / WMV
}

/** "lesson 3.mp4" → "lesson 3 (sound).m4a" */
export function soundCopyName(name: string): string {
	return `${name.replace(/\.[^.]+$/, '')} (sound).m4a`;
}
