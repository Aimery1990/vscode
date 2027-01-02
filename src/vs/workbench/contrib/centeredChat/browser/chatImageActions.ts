/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { Schemas } from '../../../../base/common/network.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { imageSaveName } from '../common/agentCentralAttachments.js';

/** CI-358: the bytes of a picture in the chat, the best copy there is. */
export interface IChatImageData {
	readonly data: VSBuffer;
	readonly mimeType: string;
}

const SAVE_FOLDER_KEY = 'anyagent.agentCentral.imageSaveFolder';

/** An error whose message is "<plain sentence> Original error: <raw>". */
function fail(sentence: string, e: unknown): Error {
	return new Error(`${sentence} Original error: ${e instanceof Error ? e.message : String(e)}`);
}

/**
 * "Save as...": the system's save dialog (the folder used last, the Desktop the first time), then the picture is
 * written as it is. Returns the file, or undefined when the user cancelled.
 */
export class ChatImageSaver {

	constructor(
		@IFileDialogService private readonly dialogs: IFileDialogService,
		@IFileService private readonly files: IFileService,
		@IStorageService private readonly storage: IStorageService,
		@IPathService private readonly paths: IPathService
	) { }

	async save(name: string, read: () => Promise<IChatImageData>): Promise<URI | undefined> {
		try {
			const image = await read();
			const target = await this.dialogs.showSaveDialog({
				title: 'Save picture as',
				defaultUri: joinPath(await this.folder(), imageSaveName(name, image.mimeType)),
				availableFileSystems: [Schemas.file]
			});
			if (!target) {
				return undefined;
			}
			await this.files.writeFile(target, image.data);
			this.storage.store(SAVE_FOLDER_KEY, dirname(target).toString(), StorageScope.APPLICATION, StorageTarget.MACHINE);
			return target;
		} catch (e) {
			throw fail('The picture could not be saved.', e);
		}
	}

	private async folder(): Promise<URI> {
		const last = this.storage.get(SAVE_FOLDER_KEY, StorageScope.APPLICATION);
		if (last) {
			const folder = URI.parse(last);
			if (await this.files.exists(folder)) {
				return folder;
			}
		}
		return joinPath(this.paths.userHome({ preferLocal: true }), 'Desktop');
	}
}

/** "Copy image": puts the picture on the clipboard (as PNG, the type every app takes). */
export async function copyImage(win: Window & typeof globalThis, read: () => Promise<IChatImageData>): Promise<void> {
	try {
		const image = await read();
		const blob = new Blob([image.data.buffer as Uint8Array<ArrayBuffer>], { type: image.mimeType });
		await win.navigator.clipboard.write([new win.ClipboardItem({ 'image/png': image.mimeType === 'image/png' ? blob : await toPng(win, blob) })]);
	} catch (e) {
		throw fail('The picture could not be copied.', e);
	}
}

async function toPng(win: Window & typeof globalThis, blob: Blob): Promise<Blob> {
	const url = URL.createObjectURL(blob);
	try {
		const img = new win.Image();
		img.src = url;
		await img.decode();
		const canvas = win.document.createElement('canvas');
		canvas.width = img.naturalWidth;
		canvas.height = img.naturalHeight;
		canvas.getContext('2d')!.drawImage(img, 0, 0);
		const png = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/png'));
		if (!png) {
			throw new Error('The picture cannot be read.');
		}
		return png;
	} finally {
		URL.revokeObjectURL(url);
	}
}
