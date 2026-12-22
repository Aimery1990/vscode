/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-193 (ANYAG-0938): images and files sent with a message from AnyAgent Web (the phone or browser chat).
 *
 * The website reads the files and sends them with `chat.send`:
 * - an image: scaled down on the phone (longest side at most 2048 px) and sent as base64 (PNG / JPEG / GIF / WebP);
 * - a text file: its text (at most ATTACHMENT_TEXT_MAX characters, with the length of the whole text);
 * - any other file: its name, type and size only (its content is not sent, like on the computer).
 * Agent Central then handles them exactly like files added on the computer (UI-145 / UI-167): images go to the model as
 * images and are kept with the chat, a text file's content goes in the message, any other file is named.
 *
 * Everything goes through the relay in one message of at most 5 MB, so the total is limited here (and on the website).
 * The website shows a sent message's files again from what this computer sends back (`attachments` of a user message);
 * a kept image is read with `chat.image` (scaled down when large).
 */

import { ATTACHMENT_TEXT_MAX, MODEL_IMAGE_MIME_TYPES } from './agentCentralAttachments.js';

/** The most files in one web message. */
export const WEB_ATTACHMENTS_MAX_COUNT = 10;

/** The most base64 characters of one image from the web (about 2 MB of image). */
export const WEB_IMAGE_MAX_BASE64 = 2_800_000;

/** The most characters of all attachments of one web message together (base64 of the images + the text files). */
export const WEB_ATTACHMENTS_MAX_CHARS = 4_000_000;

/** The longest file name kept. */
const WEB_ATTACHMENT_NAME_MAX = 200;

export type WebAttachmentKind = 'image' | 'text' | 'file';

/** One attachment of a web message, checked. */
export interface IWebChatAttachment {
	readonly name: string;
	readonly kind: WebAttachmentKind;
	/** The size of the file on the phone, in bytes. */
	readonly size: number;
	readonly mimeType?: string;
	/** An image: its data (base64, no `data:` prefix). */
	readonly base64?: string;
	/** A text file: its text (maybe only the start of it, see `textLength`). */
	readonly text?: string;
	/** A text file: the length of its whole text, when only the start was sent. */
	readonly textLength?: number;
}

const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** A file name as shown: no folders, no control characters, not too long; "File" when nothing is left. */
export function webAttachmentName(raw: unknown): string {
	const name = String(typeof raw === 'string' ? raw : '').split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim();
	return (name || 'File').slice(0, WEB_ATTACHMENT_NAME_MAX);
}

/**
 * The attachments of a `chat.send` from the website, checked: undefined / empty gives none; anything wrong gives one
 * plain sentence (the message is not sent). Unknown fields are dropped.
 */
export function parseWebChatAttachments(raw: unknown): { readonly ok: true; readonly attachments: IWebChatAttachment[] } | { readonly ok: false; readonly error: string } {
	if (raw === undefined || raw === null) {
		return { ok: true, attachments: [] };
	}
	if (!Array.isArray(raw)) {
		return { ok: false, error: 'attachments must be a list.' };
	}
	if (raw.length > WEB_ATTACHMENTS_MAX_COUNT) {
		return { ok: false, error: `Too many attachments (${raw.length}). Send at most ${WEB_ATTACHMENTS_MAX_COUNT} files with one message.` };
	}
	const out: IWebChatAttachment[] = [];
	let total = 0;
	for (const item of raw) {
		if (!item || typeof item !== 'object' || Array.isArray(item)) {
			return { ok: false, error: 'An attachment is not valid.' };
		}
		const a = item as Record<string, unknown>;
		const name = webAttachmentName(a.name);
		const size = typeof a.size === 'number' && Number.isFinite(a.size) && a.size >= 0 ? Math.floor(a.size) : 0;
		const mimeType = typeof a.mime_type === 'string' && a.mime_type.length <= 100 ? a.mime_type : undefined;
		if (a.kind === 'image') {
			const data = typeof a.data === 'string' ? a.data : '';
			if (!mimeType || !MODEL_IMAGE_MIME_TYPES.includes(mimeType) || !data || !BASE64.test(data)) {
				return { ok: false, error: `${name} is not an image the computer can read (PNG, JPEG, GIF or WebP).` };
			}
			if (data.length > WEB_IMAGE_MAX_BASE64) {
				return { ok: false, error: `${name} is too large to send (over 2 MB after it was made smaller).` };
			}
			total += data.length;
			out.push({ name, kind: 'image', size, mimeType, base64: data });
		} else if (a.kind === 'text') {
			if (typeof a.text !== 'string') {
				return { ok: false, error: `${name} has no text.` };
			}
			const text = a.text.length > ATTACHMENT_TEXT_MAX ? a.text.slice(0, ATTACHMENT_TEXT_MAX) : a.text;
			const whole = typeof a.text_length === 'number' && Number.isFinite(a.text_length) ? Math.floor(a.text_length) : a.text.length;
			total += text.length;
			out.push({ name, kind: 'text', size, ...(mimeType ? { mimeType } : {}), text, ...(whole > text.length ? { textLength: whole } : {}) });
		} else if (a.kind === 'file') {
			out.push({ name, kind: 'file', size, ...(mimeType ? { mimeType } : {}) });
		} else {
			return { ok: false, error: `${name}: unknown kind of attachment.` };
		}
		if (total > WEB_ATTACHMENTS_MAX_CHARS) {
			return { ok: false, error: 'The attachments are too large together. Send fewer or smaller files with one message.' };
		}
	}
	return { ok: true, attachments: out };
}

// ---------------------------------------------------------------------------------------------------------------------
// The website shows a sent message's files (from the "Attached files:" part of the message and its kept images)
// ---------------------------------------------------------------------------------------------------------------------

/** One file of a sent user message, for the website. */
export interface IWebChatAttachmentShown {
	readonly name: string;
	readonly kind: WebAttachmentKind;
	/** An image kept with the chat: its file (the website reads it with `chat.image`). */
	readonly file?: string;
	/** An image that was not kept (or has no file): the line the computer shows instead. */
	readonly note?: string;
}

const LIST_LINE = /^\d+\. (.+) \((image, sent with this message|text file, content below|[^()]*; its content is not sent, only its name)\)$/;
const BLOCK_HEADER = 'Attached files:\n';

/**
 * A user message split into what the user wrote and its files: the "Attached files:" part (see attachmentsPromptBlock:
 * the numbered list, then the content of each text file) is taken out; anything after it (e.g. the tab chips' context)
 * stays. Undefined when the message has no such part.
 */
export function splitAttachmentsBlock(content: string): { readonly text: string; readonly files: readonly { readonly name: string; readonly kind: WebAttachmentKind }[] } | undefined {
	const text = String(content ?? '');
	let from = 0;
	while (from <= text.length) {
		const at = text.indexOf(BLOCK_HEADER, from);
		if (at === -1) {
			return undefined;
		}
		from = at + 1;
		if (at !== 0 && !text.startsWith('\n\n', at - 2)) {
			continue;
		}
		const parsed = parseBlockAt(text, at);
		if (parsed) {
			const before = text.slice(0, at).replace(/\s+$/, '');
			const after = text.slice(parsed.end).replace(/^\s+/, '');
			return { text: [before, after].filter(Boolean).join('\n\n'), files: parsed.files };
		}
	}
	return undefined;
}

function parseBlockAt(text: string, at: number): { end: number; files: { name: string; kind: WebAttachmentKind }[] } | undefined {
	let pos = at + BLOCK_HEADER.length;
	const files: { name: string; kind: WebAttachmentKind }[] = [];
	while (pos < text.length) {
		const nl = text.indexOf('\n', pos);
		const line = text.slice(pos, nl === -1 ? text.length : nl);
		const m = LIST_LINE.exec(line);
		if (!m || !line.startsWith(`${files.length + 1}. `)) {
			break;
		}
		files.push({ name: m[1], kind: m[2].startsWith('image') ? 'image' : m[2].startsWith('text file') ? 'text' : 'file' });
		pos = nl === -1 ? text.length : nl + 1;
	}
	if (!files.length) {
		return undefined;
	}
	let end = files.length ? pos : at;
	// the list's last line has no newline when nothing follows
	if (end > 0 && text[end - 1] === '\n') {
		end--;
	}
	for (const f of files.filter(x => x.kind === 'text')) {
		const start = `\n\n--- ${f.name} ---\n`;
		if (!text.startsWith(start, end)) {
			return undefined;
		}
		const close = text.indexOf(`\n--- end of ${f.name} ---`, end + start.length - 1);
		if (close === -1) {
			return undefined;
		}
		end = close + `\n--- end of ${f.name} ---`.length;
	}
	return { end, files };
}

/**
 * The files of a sent user message for the website, and its text without the "Attached files:" part. Images get the
 * kept file of the message's image records (in order); an image whose record says it was not kept gets `note`.
 */
export function webUserMessageAttachments(content: string, images: readonly { readonly name: string; readonly file?: string; readonly notKept?: string }[], notKeptText: (r: { readonly name: string; readonly notKept?: string; readonly size: number }) => string): { readonly text: string; readonly attachments?: IWebChatAttachmentShown[] } {
	const split = splitAttachmentsBlock(content);
	if (!split && !images.length) {
		return { text: content };
	}
	const shown: IWebChatAttachmentShown[] = [];
	const records = [...images];
	const withRecord = (name: string): IWebChatAttachmentShown => {
		const i = records.findIndex(r => r.name === name);
		const r = i === -1 ? undefined : records.splice(i, 1)[0];
		if (!r) {
			return { name, kind: 'image' };
		}
		return r.file && !r.notKept ? { name, kind: 'image', file: r.file } : { name, kind: 'image', note: notKeptText({ name: r.name, notKept: r.notKept, size: 0 }) };
	};
	for (const f of split?.files ?? []) {
		shown.push(f.kind === 'image' ? withRecord(f.name) : { name: f.name, kind: f.kind });
	}
	// kept images that the text does not list (older messages): shown too
	for (const r of records) {
		shown.push(r.file && !r.notKept ? { name: r.name, kind: 'image', file: r.file } : { name: r.name, kind: 'image', note: notKeptText({ name: r.name, notKept: r.notKept, size: 0 }) });
	}
	return { text: split ? split.text : content, ...(shown.length ? { attachments: shown } : {}) };
}

/** A kept image's file name as the website asks for it with `chat.image` (a plain file name, never a path). */
export function isWebChatImageFile(file: unknown): file is string {
	return typeof file === 'string' && /^[A-Za-z0-9_.-]{1,120}$/.test(file) && !file.startsWith('.');
}

/** The image the website shows for a kept image: at most this many base64 characters (else it is scaled down). */
export const WEB_IMAGE_SHOW_MAX_BASE64 = 2_000_000;
/** ... and at most this many pixels on its longest side. */
export const WEB_IMAGE_SHOW_MAX_SIDE = 1600;
