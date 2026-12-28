/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { IAgentImage } from '../common/agentLoop.js';
import { IPictureArea, PICTURE_MIN_SIDE, PICTURE_TYPES } from '../common/pictures.js';

/*
 * UI-145, AI-35: a picture as a model gets it, drawn anew where it has to be: too large, of a kind no model takes, or only
 * a part of it.
 */

export interface IModelImage {
	readonly image: IAgentImage;
	/** The size it is sent with. */
	readonly width: number;
	readonly height: number;
}

export interface IOpenPicture {
	/** Its own size; 0: the picture could not be drawn here, so its size is not known. */
	readonly width: number;
	readonly height: number;
	/** `maxSide` pixels and `maxBase64` characters at most; `readable`: a very small one is drawn larger. Undefined: it cannot be sent. */
	forModel(o: { readonly maxSide: number; readonly maxBase64: number; readonly area?: IPictureArea; readonly readable?: boolean }): IModelImage | undefined;
}

/** Never throws. */
export async function openPicture(name: string, mimeType: string, base64: string): Promise<IOpenPicture> {
	const img = mainWindow.document.createElement('img');
	const loaded = await new Promise<boolean>(resolve => {
		img.onload = () => resolve(true);
		img.onerror = () => resolve(false);
		img.src = `data:${mimeType};base64,${base64}`;
	});
	const [width, height] = loaded ? [img.naturalWidth, img.naturalHeight] : [0, 0];
	const taken = PICTURE_TYPES.includes(mimeType);
	return {
		width, height,
		forModel: ({ maxSide, maxBase64, area, readable }) => {
			const fits = taken && base64.length <= maxBase64;
			if (!width || !height) {
				return fits ? { image: { name, mimeType, base64 }, width, height } : undefined;
			}
			const part = area ?? { x: 0, y: 0, width, height };
			const longest = Math.max(part.width, part.height);
			const larger = readable ? PICTURE_MIN_SIDE / Math.min(part.width, part.height) : 0;
			if (fits && !area && longest <= maxSide && larger <= 1) {
				return { image: { name, mimeType, base64 }, width, height };
			}
			// (a small part is drawn larger, up to 4 times: that is what it was asked for)
			const scale = Math.min(maxSide / longest, Math.max(area ? 4 : 1, larger));
			const canvas = mainWindow.document.createElement('canvas');
			canvas.width = Math.max(1, Math.round(part.width * scale));
			canvas.height = Math.max(1, Math.round(part.height * scale));
			const ctx = canvas.getContext('2d');
			if (!ctx) {
				return undefined;
			}
			ctx.drawImage(img, part.x, part.y, part.width, part.height, 0, 0, canvas.width, canvas.height);
			let out = canvas.toDataURL('image/png');
			if (out.length > maxBase64) {
				out = canvas.toDataURL('image/jpeg', 0.85);
			}
			const [, type, data] = /^data:([^;,]+);base64,(.+)$/.exec(out) ?? [];
			return data ? { image: { name, mimeType: type, base64: data }, width: canvas.width, height: canvas.height } : undefined;
		}
	};
}
