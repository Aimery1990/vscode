/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { classifyCommand } from './commandKind.js';
import { LOOK_AT_IMAGE_TOOL } from './codingTools.js';

/*
 * AI-35: pictures an agent looks at itself. A screenshot shows what no text output does, and a model that can see needs
 * the picture in its conversation: a command that opens it only shows it to the user. This file holds the pure parts: what
 * kind of picture a file is, how large it is sent, which commands only show something, and the words for a model that takes
 * no pictures.
 */

export type PictureType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';
/** The kinds of picture the models take as they are. */
export const PICTURE_TYPES: readonly string[] = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'] satisfies PictureType[];

/** What kind of picture these bytes are (the name of a file can say something else); undefined: none a model takes. */
export function pictureTypeOf(bytes: Uint8Array): PictureType | undefined {
	const at = (from: number, text: string) => [...text].every((c, i) => bytes[from + i] === c.charCodeAt(0));
	return bytes[0] === 0x89 && at(1, 'PNG\r\n') ? 'image/png'
		: bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF ? 'image/jpeg'
			: at(0, 'GIF8') ? 'image/gif'
				: at(0, 'RIFF') && at(8, 'WEBP') ? 'image/webp' : undefined;
}

/** A path that names a picture a model can be shown. */
const PICTURE_NAME = /\.(?:png|jpe?g|gif|webp)$/i;
export const isPictureName = (path: string): boolean => PICTURE_NAME.test(path.trim());

/** The pictures a text names, each once. A name with spaces counts only between quotes or backticks. */
export function picturesNamedIn(text: string): string[] {
	const quoted = [...text.matchAll(/["'`\u201c\u2018\u300c]([^"'`\u201d\u2019\u300d\n]+?\.(?:png|jpe?g|gif|webp))["'`\u201d\u2019\u300d]/gi)].map(m => m[1]);
	const rest = quoted.reduce((t, q) => t.replaceAll(q, ' '), text);
	const plain = [...rest.matchAll(/[\w@~$./\\:{}+-]*[\w}]\.(?:png|jpe?g|gif|webp)\b/gi)].map(m => m[0]);
	return [...new Set([...quoted, ...plain].map(p => p.trim()))].filter(p => !/^\w+:\/\//.test(p));
}

/**
 * Whether the picture at `path` is the one that `named` means: `named` is the end of the path, whole folder names, so
 * "light/x.png" is not "dark/x.png". A part in braces, like "{theme}/x.png", stands for any word there.
 */
export function isThatPicture(path: string, named: string): boolean {
	const parts = named.replace(/\\/g, '/').replace(/^(?:~\/|\.{1,2}\/|\/)+/, '').split(/\$?\{[^{}/]*\}/);
	return new RegExp(`(?:^|/)${parts.map(escapeRegExpCharacters).join('[^/]*')}$`, 'i').test(path.replace(/\\/g, '/'));
}

/** Where a picture lies that was shown with this name (a part of one is shown with where it was cut out). */
export const pathOfPicture = (name: string): string => name.replace(/ \(the part [^()]*\)$/, '');

/** The longest side a picture is sent with: the models make a larger one smaller themselves, and it costs more. */
export const PICTURE_MAX_SIDE = 1568;
/** A picture with a shorter side is drawn larger: some models refuse it, and none sees much in it. */
export const PICTURE_MIN_SIDE = 32;
/** A larger file is not read: no screenshot is that big. */
export const PICTURE_MAX_BYTES = 40 * 1024 * 1024;
/** Pictures that tools gave stay in a conversation up to `most`; then only the newest `keep` do (seldom, so that the cache of the model is used). */
export const PICTURES_IN_TALK = { most: 6, keep: 3 } as const;

export interface IPictureArea { readonly x: number; readonly y: number; readonly width: number; readonly height: number }

/** The part of a picture somebody wants to see larger, inside of it. A text: what is wrong with it. */
export function pictureArea(raw: unknown, size: { readonly width: number; readonly height: number }): IPictureArea | string | undefined {
	if (raw === undefined || raw === null || raw === '') {
		return undefined;
	}
	const r = (typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
	const [x, y, width, height] = [r.x, r.y, r.width, r.height].map(v => Math.round(Number(v)));
	if (![x, y, width, height].every(Number.isFinite) || width < 1 || height < 1) {
		return 'area needs x, y, width and height in pixels of the picture, e.g. {"x":0,"y":0,"width":400,"height":300}.';
	}
	const [left, top] = [Math.max(0, x), Math.max(0, y)];
	const [right, bottom] = [Math.min(size.width, x + width), Math.min(size.height, y + height)];
	return right > left && bottom > top ? { x: left, y: top, width: right - left, height: bottom - top } : `area lies outside of the picture, which is ${size.width} x ${size.height} pixels.`;
}

// ----- a model that takes no pictures -----

/** For the user, when a picture a tool opened was refused. */
export const PICTURE_REFUSED_NOTICE = 'This model cannot look at pictures, so a picture that a tool opened was left out. Pick a model that can read images when something has to be looked at.';

/** In the place of a picture the model did not take. */
export const pictureRefused = (names: string) => `[Not shown: this model takes no pictures, so nobody has seen ${names}. Do not say what it shows and do not say that you looked at it. What has to be looked at is still open: say that.]`;

/** The same when the model took other pictures before: it is this one that it does not take. */
export const pictureNotTaken = (names: string, error: string) => `[Not shown: the model did not take ${names}: ${error.slice(0, 300)}. You have not seen it, so do not say what it shows.]`;

/** In the place of an older picture. */
export const pictureGone = (names: string) => `[${names} is not in this conversation any more: look at it again when you need it.]`;

/** How many pictures a model takes in one request, when its answer says so (`At most 1 image(s) may be provided in one prompt.`). */
export function mostPictures(error: string): number | undefined {
	const n = /\bat most (\d+) (?:image|picture)/i.exec(error)?.[1];
	return n === undefined ? undefined : Number(n);
}

// ----- a command that only shows something to the user -----

/** The kinds of file somebody opens to look at them. */
const LOOKED_AT = /\.(?:png|jpe?g|gif|webp|bmp|tiff?|heic|svg|pdf|html?)$/i;
const OPENERS: ReadonlySet<string> = new Set(['open', 'xdg-open', 'gnome-open', 'kde-open', 'eog', 'feh']);

/** The files a command opens on the user's screen. `alone`: nothing else is done by it. */
export function openedOnScreen(command: string, windows: boolean): { readonly files: readonly string[]; readonly alone: boolean } {
	const parts = classifyCommand(command, windows).segments.map(s => {
		const name = s.name.replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
		const words = s.words.slice(1).map(w => w.v);
		// (qlmanage without -p makes a picture of a file and shows nothing)
		const opens = OPENERS.has(name) || (windows && name === 'start') || (name === 'qlmanage' && words.includes('-p'));
		return { files: opens ? words.filter(v => LOOKED_AT.test(v) && !/^\w+:\/\//.test(v)) : [], nothing: ['cd', 'echo', 'sleep', 'true', ':'].includes(name) };
	});
	return { files: parts.flatMap(p => p.files), alone: parts.every(p => p.nothing || p.files.length) };
}

/** What the agent hears the first time: nothing is opened, and the user is not asked. */
export function openShowsTheUser({ files, alone }: ReturnType<typeof openedOnScreen>): string {
	const pictures = files.filter(isPictureName);
	return [
		`Not run: ${alone ? 'this' : 'a part of it'} shows ${files.join(', ')} on the user's screen, not to you. You would only get back that it was opened.`,
		pictures.length ? `To see ${pictures.length > 1 ? 'these pictures' : 'the picture'} yourself, call ${LOOK_AT_IMAGE_TOOL} with ${pictures.length > 1 ? 'their full paths, one after the other' : 'its full path'}.` : `To see it yourself, make a picture of it (a screenshot) and call ${LOOK_AT_IMAGE_TOOL} with its full path.`,
		alone ? '' : 'Run the rest without that part.',
		'Only when the user asked to have it opened, send exactly the same command once more.'
	].filter(x => x).join(' ');
}
