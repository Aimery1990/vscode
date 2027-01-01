/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-171 (ANYAG-0813): the sound of an Audio / TTS card for AnyAgent Web (`tts.audio`).
 * The website asks for the sound file a ticket's TTS card made (its `audioRelativePath`, e.g.
 * `attachments/tts_material_and_audio.mp3`) in pieces of at most 2 MB (a relay message may be 5 MB at most), and plays
 * them in the browser. Only this is ever sent:
 * - a file directly in THAT ticket's own `attachments` folder (no other folder, no `..`, no absolute path, no
 *   sub-folder, so never another ticket's file);
 * - with a sound file ending (mp3, wav, opus, ogg, aac, m4a, flac, webm) AND sound file content (its first bytes);
 * - not a link (neither the file nor the attachments folder may be a symbolic link to somewhere else);
 * - at most 25 MB.
 * Pure module: no I/O (the checks the reading code uses, so unit tests can try every refusal).
 */

/** The largest sound file the web may play (bigger ones are played on the computer). */
export const WEB_AUDIO_MAX_BYTES = 25 * 1024 * 1024;

/** One piece of a sound file per request: base64 of 2 MB is about 2.7 MB, under the relay's 5 MB per message. */
export const WEB_AUDIO_CHUNK_BYTES = 2 * 1024 * 1024;

/** The only folder of a ticket the web may read sound from. */
export const WEB_AUDIO_FOLDER = 'attachments';

/** File ending → the type the browser gets. */
export const WEB_AUDIO_TYPES: Readonly<Record<string, string>> = Object.freeze({
	mp3: 'audio/mpeg',
	wav: 'audio/wav',
	opus: 'audio/ogg',
	ogg: 'audio/ogg',
	aac: 'audio/aac',
	m4a: 'audio/mp4',
	flac: 'audio/flac',
	webm: 'audio/webm'
});

const ENDINGS_TEXT = Object.keys(WEB_AUDIO_TYPES).join(', ');

/** A sound file path the web may ask for, checked. */
export interface IWebAudioPath {
	/** `attachments/<name>` */
	readonly path: string;
	readonly name: string;
	readonly mime: string;
}

export type WebAudioCheck<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: string };

/**
 * Checks the path the web sent: exactly `attachments/<file name>` with a sound file ending. Refused: no path, a path
 * that is not text, absolute paths (`/x`, `C:\x`, `\\server`), backslashes, `.` / `..` parts, sub-folders, other
 * folders, hidden files (`.x`), control characters and other file types.
 */
export function checkWebAudioPath(raw: unknown): WebAudioCheck<IWebAudioPath> {
	if (typeof raw !== 'string' || !raw.trim()) {
		return { ok: false, error: 'path is missing (the sound file of the card, e.g. "attachments/tts_audio.mp3").' };
	}
	const p = raw.trim();
	const refused = (why: string): WebAudioCheck<IWebAudioPath> => ({ ok: false, error: `The web may only play sound files in the ticket's own attachments folder: ${why} ("${p.slice(0, 120)}").` });
	if (p.length > 300) {
		return refused('the path is too long');
	}
	if (/[\u0000-\u001f\u007f]/.test(p)) {
		return refused('the path has control characters');
	}
	if (p.includes('\\')) {
		return refused('the path has a backslash');
	}
	if (p.startsWith('/') || /^[a-zA-Z]:/.test(p) || /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(p)) {
		return refused('the path is not inside the ticket');
	}
	const parts = p.split('/');
	if (parts.some(s => s === '..' || s === '.')) {
		return refused('the path leaves the attachments folder');
	}
	if (parts.length !== 2 || parts[0] !== WEB_AUDIO_FOLDER || !parts[1]) {
		return refused('the file is not directly in the attachments folder');
	}
	const name = parts[1];
	if (name.startsWith('.')) {
		return refused('hidden files are not sent');
	}
	const dot = name.lastIndexOf('.');
	const ending = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
	const mime = WEB_AUDIO_TYPES[ending];
	if (!mime) {
		return { ok: false, error: `Only sound files (${ENDINGS_TEXT}) can be played from the web; "${name.slice(0, 120)}" is not one.` };
	}
	return { ok: true, value: { path: `${WEB_AUDIO_FOLDER}/${name}`, name, mime } };
}

/** Checks the piece the web asks for: a whole number from 0 (the first piece). */
export function checkWebAudioOffset(raw: unknown): WebAudioCheck<number> {
	if (raw === undefined || raw === null || raw === '') {
		return { ok: true, value: 0 };
	}
	const n = typeof raw === 'number' ? raw : typeof raw === 'string' && /^\d+$/.test(raw.trim()) ? Number(raw.trim()) : NaN;
	if (!Number.isSafeInteger(n) || n < 0) {
		return { ok: false, error: 'offset must be a whole number from 0 (where the next piece of the sound file starts).' };
	}
	return { ok: true, value: n };
}

/** What the reading code found on disk about the file and the attachments folder. */
export interface IWebAudioFileFacts {
	readonly folderIsLink: boolean;
	readonly folderIsDirectory: boolean;
	readonly isLink: boolean;
	readonly isFile: boolean;
	readonly size: number;
}

function megabytes(bytes: number): string {
	return (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '');
}

/** Why this file must not be sent to the web, or undefined. */
export function webAudioFileRefusal(name: string, f: IWebAudioFileFacts): string | undefined {
	if (f.folderIsLink) {
		return 'The attachments folder of this ticket is a link to somewhere else, so its files are not sent to the web.';
	}
	if (!f.folderIsDirectory) {
		return 'The attachments of this ticket are not a folder.';
	}
	if (f.isLink) {
		return `The sound file "${name}" is a link to somewhere else, so it is not sent to the web.`;
	}
	if (!f.isFile) {
		return `"${name}" is not a file.`;
	}
	if (f.size <= 0) {
		return `The sound file "${name}" is empty. Make the sound again on the computer.`;
	}
	if (f.size > WEB_AUDIO_MAX_BYTES) {
		return `The sound file "${name}" is too large to play on the web (${megabytes(f.size)} MB; the limit is ${megabytes(WEB_AUDIO_MAX_BYTES)} MB). Play it on the computer.`;
	}
	return undefined;
}

/** Whether the first bytes of a file look like a sound file (MP3, WAV, Ogg / Opus, FLAC, AAC, M4A, WebM). */
export function looksLikeAudio(head: Uint8Array): boolean {
	const b = (i: number) => (i < head.length ? head[i] : -1);
	const ascii = (from: number, text: string) => [...text].every((c, i) => b(from + i) === c.charCodeAt(0));
	if (ascii(0, 'ID3')) {
		return true; // MP3 with tags
	}
	if (b(0) === 0xff && (b(1) & 0xe0) === 0xe0) {
		return true; // MP3 frame / AAC (ADTS)
	}
	if (ascii(0, 'RIFF') && ascii(8, 'WAVE')) {
		return true;
	}
	if (ascii(0, 'OggS') || ascii(0, 'fLaC')) {
		return true;
	}
	if (ascii(4, 'ftyp')) {
		return true; // M4A / MP4 audio
	}
	if (b(0) === 0x1a && b(1) === 0x45 && b(2) === 0xdf && b(3) === 0xa3) {
		return true; // WebM
	}
	return false;
}

/** CI-336: the sound a template's card was saved with (`data:audio/wav;base64,...`), for tickets that made none of their own. */
export function parseTemplateSound(raw: unknown): { readonly name: string; readonly mime: string; readonly base64: string } | undefined {
	const m = typeof raw === 'string' ? /^data:audio\/([a-z0-9.+-]{1,40})(?:;[\w=.+-]+)*;base64,/i.exec(raw.slice(0, 200)) : null;
	if (!m) {
		return undefined;
	}
	const type = m[1].toLowerCase();
	const endings: Record<string, string> = { mpeg: 'mp3', 'x-wav': 'wav', wave: 'wav', mp4: 'm4a', 'x-m4a': 'm4a' };
	const ending = endings[type] ?? type;
	const mime = Object.hasOwn(WEB_AUDIO_TYPES, ending) ? WEB_AUDIO_TYPES[ending] : undefined;
	return mime ? { name: `sound.${ending}`, mime, base64: (raw as string).slice(m[0].length) } : undefined;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The Audio / TTS cards of a getTicket answer. */
export function ttsFieldsOf(ticket: Record<string, unknown>): Record<string, unknown>[] {
	const schema = ticket.schema_definition;
	return (isRecord(schema) && Array.isArray(schema.fields) ? schema.fields : []).filter(isRecord).filter(f => String(f.type ?? '').toLowerCase() === 'tts');
}

/**
 * CI-336: marks the cards that have the template's sound (`ttsTemplateSound`). The sound itself is left out of the
 * answer (it may be megabytes); the page asks for it with `tts.audio` and the card's id.
 */
export function markTemplateSounds(ticket: Record<string, unknown>, whole: Record<string, unknown>): void {
	const withSound = new Set(ttsFieldsOf(whole).filter(f => parseTemplateSound(f.ttsAudioDataUrl)).map(f => String(f.id || f.label || '')));
	for (const f of ttsFieldsOf(ticket)) {
		if (withSound.has(String(f.id || f.label || ''))) {
			f.ttsTemplateSound = true;
		}
	}
}

/** The piece [offset, offset + length) to read, or why the offset is wrong. */
export function webAudioPiece(size: number, offset: number): WebAudioCheck<{ readonly offset: number; readonly length: number; readonly done: boolean }> {
	if (offset >= size) {
		return { ok: false, error: `offset ${offset} is past the end of the sound file (${size} bytes).` };
	}
	const length = Math.min(WEB_AUDIO_CHUNK_BYTES, size - offset);
	return { ok: true, value: { offset, length, done: offset + length >= size } };
}
