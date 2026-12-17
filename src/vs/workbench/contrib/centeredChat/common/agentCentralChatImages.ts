/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-167 (ANYAG-0805): the images the user sends in an Agent Central chat are kept with the chat, so reopening it from
 * History shows them again (thumbnails that open the large view of UI-163).
 *
 * - The chats themselves are saved in profile storage (AGENT_CENTRAL_SESSIONS_STORAGE_KEY). The image files are NOT put
 *   in there (that text is read and written whole on every message); they are files in
 *   `<profile global storage>/agentCentralChatImages/<chat id>/`, next to the storage database. The message only keeps a
 *   short record per image: its name, its file name, its type and its size.
 * - Limits: one image up to CHAT_IMAGE_MAX_BYTES, one chat up to CHAT_IMAGES_MAX_BYTES and CHAT_IMAGES_MAX_COUNT images.
 *   An image over a limit is not kept; the chat is kept, and the message says plainly which image was not kept and why.
 * - Deleting a chat from History deletes its image folder.
 * - Old chats (messages without image records) open as before.
 */

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';

/** The folder (under the profile's global storage) with one folder of images per chat. */
export const CHAT_IMAGES_FOLDER_NAME = 'agentCentralChatImages';

/** The largest image kept with a chat (5 MB). */
export const CHAT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

/** The most image data kept for one chat (25 MB). */
export const CHAT_IMAGES_MAX_BYTES = 25 * 1024 * 1024;

/** The most images kept for one chat. */
export const CHAT_IMAGES_MAX_COUNT = 50;

/** An image of a sent message, as saved with the message. */
export interface IChatImageRecord {
	/** The name shown (the attachment's name). */
	readonly name: string;
	/** The file in the chat's image folder; missing when the image was not kept. */
	readonly file?: string;
	/** The image type (image/png ...). */
	readonly mimeType?: string;
	/** The size of the kept file in bytes (of the original image when not kept). */
	readonly size: number;
	/** Why the image was not kept (a plain sentence part); missing when it was kept. */
	readonly notKept?: string;
}

/** An image to keep with a message. */
export interface IChatImageToKeep {
	readonly name: string;
	readonly mimeType: string;
	readonly data: VSBuffer;
	/** A smaller copy (the one sent to the model) tried when `data` is over the limit. */
	readonly smaller?: { readonly mimeType: string; readonly data: VSBuffer };
}

function sizeText(bytes: number): string {
	if (bytes < 1024 * 1024) {
		return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

/** The folder of one chat's images; undefined for an id that is not a plain chat id (never leaves the images folder). */
export function chatImagesFolder(root: URI, sessionId: string): URI | undefined {
	if (!/^[A-Za-z0-9_-]{1,120}$/.test(sessionId || '')) {
		return undefined;
	}
	return URI.joinPath(root, sessionId);
}

/** The file of one kept image; undefined when the record has no (plain) file name. */
export function chatImageFile(root: URI, sessionId: string, record: IChatImageRecord): URI | undefined {
	const folder = chatImagesFolder(root, sessionId);
	if (!folder || !record.file || !/^[A-Za-z0-9_.-]{1,120}$/.test(record.file) || record.file.startsWith('.')) {
		return undefined;
	}
	return URI.joinPath(folder, record.file);
}

/** The image records of a saved message: anything that is not a list of records gives an empty list (old messages). */
export function parseChatImageRecords(value: unknown): IChatImageRecord[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const out: IChatImageRecord[] = [];
	for (const v of value) {
		if (!v || typeof v !== 'object' || typeof (v as IChatImageRecord).name !== 'string') {
			continue;
		}
		const r = v as IChatImageRecord;
		out.push({
			name: r.name,
			size: typeof r.size === 'number' && isFinite(r.size) ? r.size : 0,
			...(typeof r.file === 'string' ? { file: r.file } : {}),
			...(typeof r.mimeType === 'string' ? { mimeType: r.mimeType } : {}),
			...(typeof r.notKept === 'string' ? { notKept: r.notKept } : {})
		});
	}
	return out;
}

/** The kept images of a chat: how many and how many bytes. */
export function keptChatImages(messages: readonly { readonly images?: unknown }[]): { count: number; bytes: number } {
	let count = 0;
	let bytes = 0;
	for (const m of messages) {
		for (const r of parseChatImageRecords(m.images)) {
			if (r.file && !r.notKept) {
				count++;
				bytes += r.size;
			}
		}
	}
	return { count, bytes };
}

/**
 * Whether an image of `size` bytes can be kept in a chat that already keeps `used`: undefined when it can, else why not
 * (the part after "not kept: ").
 */
export function chatImageLimitReason(size: number, used: { count: number; bytes: number }): string | undefined {
	if (size > CHAT_IMAGE_MAX_BYTES) {
		return `it is larger than ${sizeText(CHAT_IMAGE_MAX_BYTES)}`;
	}
	if (used.count >= CHAT_IMAGES_MAX_COUNT) {
		return `this chat already keeps ${CHAT_IMAGES_MAX_COUNT} images`;
	}
	if (used.bytes + size > CHAT_IMAGES_MAX_BYTES) {
		return `this chat already keeps ${sizeText(used.bytes)} of images (at most ${sizeText(CHAT_IMAGES_MAX_BYTES)})`;
	}
	return undefined;
}

/** The line shown in the message for an image that was not kept. */
export function chatImageNotKeptText(record: IChatImageRecord): string {
	return `Image not kept in History: ${record.name} (${record.notKept || 'it could not be saved'}). The chat is kept without it.`;
}

/** The line shown when a kept image file is missing or cannot be read. */
export function chatImageMissingText(name: string): string {
	return `Image not found: ${name}. Its saved file is missing.`;
}

const EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/bmp': 'bmp', 'image/svg+xml': 'svg', 'image/tiff': 'tiff', 'image/heic': 'heic', 'image/x-icon': 'ico' };

/** A file name for the `index`-th image of a message sent at `stamp`. */
export function chatImageFileName(stamp: number, index: number, mimeType: string): string {
	return `img_${Math.max(0, Math.floor(stamp))}_${index + 1}.${EXTENSIONS[mimeType] ?? 'img'}`;
}

/**
 * Saves the images of a message in the chat's folder (within the limits; `existing` are the messages of the chat before
 * this one). Returns one record per image, in order: kept ones with their file, the others with why they were not kept.
 * A write that fails gives a "not kept" record with the error; it never throws.
 */
export async function saveChatImages(fileService: IFileService, root: URI, sessionId: string, images: readonly IChatImageToKeep[], existing: readonly { readonly images?: unknown }[], stamp: number = Date.now()): Promise<IChatImageRecord[]> {
	const used = keptChatImages(existing);
	const folder = chatImagesFolder(root, sessionId);
	const records: IChatImageRecord[] = [];
	for (let i = 0; i < images.length; i++) {
		const image = images[i];
		// the original image, else the smaller copy (scaled for the model) when the original is over the limit
		let pick: { mimeType: string; data: VSBuffer } = image;
		let reason = chatImageLimitReason(image.data.byteLength, used);
		if (reason && image.smaller && image.smaller.data.byteLength < image.data.byteLength && !chatImageLimitReason(image.smaller.data.byteLength, used)) {
			pick = image.smaller;
			reason = undefined;
		}
		if (!folder) {
			reason = 'the chat id is not valid';
		}
		if (reason) {
			records.push({ name: image.name, size: image.data.byteLength, notKept: reason });
			continue;
		}
		const file = chatImageFileName(stamp, i, pick.mimeType);
		try {
			await fileService.writeFile(URI.joinPath(folder!, file), pick.data);
			used.count++;
			used.bytes += pick.data.byteLength;
			records.push({ name: image.name, file, mimeType: pick.mimeType, size: pick.data.byteLength });
		} catch (err) {
			records.push({ name: image.name, size: image.data.byteLength, notKept: `saving it failed. Original error: ${err instanceof Error ? err.message : String(err)}` });
		}
	}
	return records;
}

/** The content of a kept image, or undefined when it was not kept or its file is missing. */
export async function readChatImage(fileService: IFileService, root: URI, sessionId: string, record: IChatImageRecord): Promise<VSBuffer | undefined> {
	const file = record.notKept ? undefined : chatImageFile(root, sessionId, record);
	if (!file) {
		return undefined;
	}
	try {
		return (await fileService.readFile(file)).value;
	} catch {
		return undefined;
	}
}

/** Deletes the image folder of a chat (nothing happens when it has none). Returns false when deleting failed. */
export async function deleteChatImages(fileService: IFileService, root: URI, sessionId: string): Promise<boolean> {
	const folder = chatImagesFolder(root, sessionId);
	if (!folder) {
		return true;
	}
	try {
		if (await fileService.exists(folder)) {
			await fileService.del(folder, { recursive: true, useTrash: false });
		}
		return true;
	} catch {
		return false;
	}
}
