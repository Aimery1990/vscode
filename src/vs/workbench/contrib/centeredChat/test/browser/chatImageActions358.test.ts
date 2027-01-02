/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileDialogService, ISaveDialogOptions } from '../../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { ChatImageSaver } from '../../browser/chatImageActions.js';

suite('CI-358 save a picture of the chat', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const picture = async () => ({ data: VSBuffer.fromString('picture'), mimeType: 'image/png' });

	function setup(answers: (URI | undefined)[], folders: string[] = []) {
		const offered: string[] = [];
		const written: [string, string][] = [];
		const dialogs = { showSaveDialog: async (o: ISaveDialogOptions) => { offered.push(o.defaultUri!.path); return answers.shift(); } } as Partial<IFileDialogService> as IFileDialogService;
		const files = {
			exists: async (u: URI) => folders.includes(u.path),
			writeFile: async (u: URI, data: VSBuffer) => { if (u.path.startsWith('/full')) { throw new Error('ENOSPC'); } written.push([u.path, data.toString()]); }
		} as unknown as IFileService;
		const paths = { userHome: () => URI.file('/me') } as unknown as IPathService;
		return { saver: new ChatImageSaver(dialogs, files, store.add(new InMemoryStorageService()), paths), offered, written };
	}

	test('the Desktop first, then the folder used last, the Desktop again when that is gone', async () => {
		const folders = ['/me/Pictures'];
		const { saver, offered, written } = setup([URI.file('/me/Pictures/a.png'), undefined, undefined], folders);
		assert.strictEqual((await saver.save('a.png', picture))?.path, '/me/Pictures/a.png');
		assert.strictEqual(await saver.save('b.png', picture), undefined);
		folders.length = 0;
		await saver.save('c.png', picture);
		assert.deepStrictEqual(offered, ['/me/Desktop/a.png', '/me/Pictures/b.png', '/me/Desktop/c.png']);
		assert.deepStrictEqual(written, [['/me/Pictures/a.png', 'picture']]);
	});

	test('a failure says it plainly and keeps the original error', async () => {
		const { saver } = setup([URI.file('/full/a.png')]);
		await assert.rejects(saver.save('a.png', picture), /^Error: The picture could not be saved\. Original error: ENOSPC$/);
	});
});
