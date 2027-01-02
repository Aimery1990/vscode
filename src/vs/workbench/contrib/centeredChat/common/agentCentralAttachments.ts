/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-145: files and images attached to an Agent Central message (the "+" button, Cmd+V of an image, drag & drop from
 * Finder). Images go to the model as images (vision models); a text file's content goes in the message; any other file
 * is named in the message with a line saying its content is not sent.
 */

/** The text of the drop highlight over the input box. */
export const DROP_TO_ATTACH_TEXT = 'Drop to attach';

/** Image types every vision provider takes as they are; other images are converted to PNG first. */
export const MODEL_IMAGE_MIME_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

/** Longest side of an image sent to the model (a larger one is scaled down first). */
export const MODEL_IMAGE_MAX_SIDE = 2048;

/** Most base64 characters of one image sent to the model (a larger one is re-encoded as JPEG). */
export const MODEL_IMAGE_MAX_BASE64 = 5_000_000;

/** Most characters of a text file's content put in the message. */
export const ATTACHMENT_TEXT_MAX = 100_000;

const IMAGE_EXTENSIONS: Record<string, string> = {
	png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
	bmp: 'image/bmp', svg: 'image/svg+xml', tif: 'image/tiff', tiff: 'image/tiff', heic: 'image/heic', ico: 'image/x-icon'
};

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'html', 'htm', 'css', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'sh', 'zsh', 'java', 'c', 'h', 'cpp', 'hpp', 'go', 'rs', 'rb', 'php', 'swift', 'kt', 'sql', 'log', 'ini', 'toml', 'cfg', 'conf', 'env.example']);

function extensionOf(name: string): string {
	const i = name.lastIndexOf('.');
	return i >= 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** The image type of a file (from its type, else its name), or undefined when it is not an image. */
export function imageMimeType(name: string, mimeType: string | undefined): string | undefined {
	if (mimeType && mimeType.startsWith('image/')) {
		return mimeType;
	}
	return IMAGE_EXTENSIONS[extensionOf(name)];
}

/** Whether a file is text whose content can go in the message. */
export function isTextAttachment(name: string, mimeType: string | undefined): boolean {
	if (mimeType && (mimeType.startsWith('text/') || mimeType === 'application/json' || mimeType === 'application/xml')) {
		return true;
	}
	return TEXT_EXTENSIONS.has(extensionOf(name));
}

/**
 * The chip name of a pasted file: clipboard images come as "image.png" (or with no name); they are numbered
 * "Pasted image 1.png", "Pasted image 2.png" ... so several pastes stay apart.
 */
export function pastedFileName(originalName: string, mimeType: string | undefined, index: number): string {
	const generic = !originalName || /^image\.(png|jpe?g|gif|webp|bmp|tiff?)$/i.test(originalName);
	if (!generic) {
		return originalName;
	}
	const ext = mimeType === 'image/jpeg' ? 'jpg' : (mimeType?.startsWith('image/') ? mimeType.slice(6).replace('svg+xml', 'svg') : (extensionOf(originalName) || 'png'));
	return `Pasted image ${index}.${ext}`;
}

/** CI-358: the name of a screenshot, like the Mac's own ones but sortable: "Screenshot 2027-01-02 at 02.40.12.png". */
export function screenshotFileName(at: Date): string {
	const two = (n: number) => String(n).padStart(2, '0');
	return `Screenshot ${at.getFullYear()}-${two(at.getMonth() + 1)}-${two(at.getDate())} at ${two(at.getHours())}.${two(at.getMinutes())}.${two(at.getSeconds())}.png`;
}

/** CI-358: the file name offered for a picture: its own name, with the ending of what it is (a kept copy can be a JPEG). */
export function imageSaveName(name: string, mimeType: string): string {
	const plain = name.replace(/[\/:]/g, '-').trim() || 'Picture';
	if (imageMimeType(plain, undefined) === mimeType) {
		return plain;
	}
	const ending = Object.entries(IMAGE_EXTENSIONS).find(([, type]) => type === mimeType)?.[0];
	if (!ending) {
		return plain;
	}
	return `${imageMimeType(plain, undefined) ? plain.slice(0, plain.lastIndexOf('.')) : plain}.${ending}`;
}

/** The type and base64 data of a `data:` URL, or undefined when it is not a base64 data URL. */
export function splitDataUrl(dataUrl: string): { mimeType: string; base64: string } | undefined {
	const m = /^data:([^;,]*)(?:;[^,]*)*;base64,(.*)$/s.exec(dataUrl || '');
	return m ? { mimeType: m[1] || 'application/octet-stream', base64: m[2] } : undefined;
}

/** Whether a drag carries files from outside the app (Finder, desktop, a screenshot thumbnail). */
export function dragHasFiles(types: readonly string[] | undefined): boolean {
	return !!types && Array.from(types).includes('Files');
}

/** What the message says about one attachment. */
export interface IAttachmentForPrompt {
	readonly name: string;
	readonly size: number;
	/** Sent to the model as an image. */
	readonly image?: boolean;
	/** The content of a text file (undefined: not text). */
	readonly text?: string;
	/** UI-193: the length of the whole text when `text` is only its start (a text file sent from AnyAgent Web). */
	readonly textLength?: number;
}

function sizeLabel(bytes: number): string {
	if (bytes < 1024) {
		return `${bytes} B`;
	}
	if (bytes < 1024 * 1024) {
		return `${(bytes / 1024).toFixed(1)} KB`;
	}
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * The part of the message that lists the attachments (numbered, one per line), then the content of each text file.
 * Empty when there are none.
 */
export function attachmentsPromptBlock(attachments: readonly IAttachmentForPrompt[]): string {
	if (attachments.length === 0) {
		return '';
	}
	const lines = attachments.map((a, i) => {
		const what = a.image
			? 'image, sent with this message'
			: a.text !== undefined
				? 'text file, content below'
				: `${sizeLabel(a.size)}; its content is not sent, only its name`;
		return `${i + 1}. ${a.name} (${what})`;
	});
	const contents = attachments.filter(a => !a.image && a.text !== undefined).map(a => {
		const whole = Math.max(a.text!.length, a.textLength ?? 0);
		const text = whole > ATTACHMENT_TEXT_MAX
			? `${a.text!.slice(0, ATTACHMENT_TEXT_MAX)}\n... (${whole - ATTACHMENT_TEXT_MAX} more characters not sent)`
			: a.text!;
		return `--- ${a.name} ---\n${text}\n--- end of ${a.name} ---`;
	});
	return [`Attached files:\n${lines.join('\n')}`, ...contents].join('\n\n');
}

/** UI-191: the muted line of a sent message that had a voice note whose transcription failed (its audio is never sent). */
export const VOICE_NOTE_NOT_SENT_TEXT = 'Voice note not transcribed — only your typed text was sent to the AI.';

/** UI-191: shown instead of sending when the only thing to send is a voice note that was not transcribed. */
export const VOICE_NOTE_ONLY_TEXT = 'Nothing to send: the voice note has no text.';

/**
 * UI-191: which attachments of a sent message get an "Attached: <name>" line (voice notes do not: what was said is in
 * the text, the audio never goes to the AI), and the one muted line for a voice note still attached because its
 * transcription failed ({@link VOICE_NOTE_NOT_SENT_TEXT}).
 */
export function sentAttachmentsShown<T extends { readonly name: string; readonly isVoiceNote?: boolean }>(attachments: readonly T[]): { listed: T[]; voiceNoteNotSent?: string } {
	const listed = attachments.filter(a => !a.isVoiceNote);
	return listed.length < attachments.length ? { listed, voiceNoteNotSent: VOICE_NOTE_NOT_SENT_TEXT } : { listed };
}
