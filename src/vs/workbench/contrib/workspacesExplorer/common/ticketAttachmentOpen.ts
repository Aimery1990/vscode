/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-97: clicking a file of an Attachment component opens it (Download is a separate button on the file).
 * - `editor`: files the workbench shows itself open in an editor tab: images, PDF, audio and video (the built-in
 *   media preview editors of `extensions/media-preview`: image / PDF / audio / video) and text-like files (text editor);
 * - `external`: anything else (Office documents, archives, other media, unknown types) opens with the system's default
 *   app: in an editor tab it would only say the file is binary.
 */

export type AttachmentOpenKind = 'editor' | 'external';

export const ATTACHMENT_OPEN_TOOLTIP = 'Open this file';
export const ATTACHMENT_DOWNLOAD_LABEL = 'Download';
export const ATTACHMENT_DOWNLOAD_TOOLTIP = 'Download a copy of this file';

/** `extensions/media-preview` custom editors (package.json `customEditors` selectors). */
const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpe', 'jpeg', 'gif', 'webp', 'avif', 'svg', 'bmp', 'ico']);
const MEDIA_PREVIEW_EXTENSIONS = new Set(['pdf', 'mp3', 'wav', 'ogg', 'oga', 'mp4', 'webm']);
const TEXT_EXTENSIONS = new Set([
	'txt', 'md', 'markdown', 'json', 'jsonl', 'csv', 'tsv', 'log', 'yaml', 'yml', 'xml', 'html', 'htm', 'css',
	'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'bash', 'zsh', 'ini', 'toml', 'cfg', 'conf', 'env',
	'srt', 'vtt', 'sql', 'java', 'kt', 'go', 'rs', 'rb', 'php', 'c', 'h', 'cpp', 'hpp', 'cs', 'swift', 'diff', 'patch'
]);

function extensionOf(name: string): string {
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

/** How a clicked attachment opens (see the module comment). */
export function attachmentOpenKind(name: string): AttachmentOpenKind {
	const ext = extensionOf(name);
	return IMAGE_EXTENSIONS.has(ext) || MEDIA_PREVIEW_EXTENSIONS.has(ext) || TEXT_EXTENSIONS.has(ext) ? 'editor' : 'external';
}

/**
 * An attachment name is a plain file name directly in the ticket's `attachments/` folder: no path separators, not
 * `.` / `..`, no control characters. Anything else (e.g. a crafted value `../../x`) is never opened or downloaded.
 */
export function isPlainAttachmentName(name: string): boolean {
	return !!name && name !== '.' && name !== '..' && !/[\/\\\u0000-\u001f]/.test(name);
}
