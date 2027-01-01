/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-332 (ANYAG-1329): the file of a ticket's MP3 / MP4 Player card for AnyAgent Web, to be played on the phone or
 * downloaded for the road. The website only names the card; which file is handed out is read from the card here, each
 * time, so a path never comes from the web. Only sound and video files (by name and by their first bytes) are sent,
 * never a link to somewhere else, in pieces of 2 MB. Pure module: no I/O.
 */

import { StringSHA1 } from '../../../../base/common/hash.js';
import { detectMediaFileInfo } from '../../entityPersistence/common/entityPersistence.js';

export const MEDIA_PLAYER_TYPE = 'media_player';

/** One piece per request: base64 of 2 MB is about 2.7 MB, under the relay's 5 MB per message. */
export const WEB_MEDIA_PIECE_BYTES = 2 * 1024 * 1024;

/** The largest file the web plays or downloads (a phone's browser does not keep larger ones reliably). */
export const WEB_MEDIA_MAX_BYTES = 2 * 1024 * 1024 * 1024;

/** `full`: the card's file; `sound`: only the sound of its video. */
export type WebMediaVariant = 'full' | 'sound';

interface IMediaOf {
	readonly workspaceId: string;
	readonly ticketId: string;
	readonly cardId: string;
}

export type WebMediaRequest =
	/** what the card plays; with `sound` also the size of the sound-only copy (made when it is not there yet) */
	| IMediaOf & { readonly action: 'info'; readonly sound: boolean }
	| IMediaOf & { readonly action: 'piece'; readonly variant: WebMediaVariant; readonly offset: number; readonly version?: string };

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
	const variant = p.variant === undefined ? 'full' : p.variant;
	if (variant !== 'full' && variant !== 'sound') {
		return { ok: false, error: 'variant must be "full" or "sound".' };
	}
	const offset = p.offset === undefined ? 0 : p.offset;
	if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) {
		return { ok: false, error: 'offset must be a whole number from 0.' };
	}
	return { ok: true, request: { ...of, action: 'piece', variant, offset, ...(text('version') ? { version: text('version') } : {}) } };
}

/** The player card with this id (or label). */
export function findMediaField(fields: readonly unknown[] | undefined, cardId: string): Json | undefined {
	const list = (fields ?? []).filter((f): f is Json => isRecord(f) && String(f.type || '').toLowerCase() === MEDIA_PLAYER_TYPE);
	const want = cardId.trim().toLowerCase();
	return list.find(f => String(f.id || '').toLowerCase() === want) ?? list.find(f => String(f.label || '').toLowerCase() === want);
}

export interface IWebMediaCard {
	readonly path: string;
	readonly name: string;
	readonly rate: number;
}

/** What the card plays now, worked out like the ticket page does: the ticket's value over the card's own settings. */
export function mediaOfCard(field: Json, stored: string | undefined): IWebMediaCard {
	const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
	let value: Json = {};
	const raw = text(stored);
	if (raw && raw !== 'None') {
		let parsed: unknown;
		if (raw.startsWith('{') && raw.endsWith('}')) {
			try { parsed = JSON.parse(raw); } catch { /* a plain path */ }
		}
		value = isRecord(parsed) ? parsed : { mediaFilePath: raw };
	}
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
