/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { CHAT_IMAGE_MAX_BYTES, CHAT_IMAGES_MAX_BYTES, CHAT_IMAGES_MAX_COUNT, chatImageFile, chatImageLimitReason, chatImageNotKeptText, chatImagesFolder, deleteChatImages, IChatImageRecord, keptChatImages, parseChatImageRecords, readChatImage, saveChatImages } from '../../common/agentCentralChatImages.js';
import { parseSavedSessions } from '../../common/agentCentralSessions.js';

suite('Agent Central keeps sent images with the chat (UI-167)', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let disposables: DisposableStore;
	let fileService: FileService;
	const root = URI.from({ scheme: Schemas.inMemory, path: '/profile/globalStorage/agentCentralChatImages' });
	const png = (n: number, fill = 7) => VSBuffer.wrap(new Uint8Array(n).fill(fill));

	setup(() => {
		disposables = store.add(new DisposableStore());
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
	});

	test('saves an image as a file in the chat folder and reads it back', async () => {
		const records = await saveChatImages(fileService, root, 'session_1_abc', [{ name: 'shot.png', mimeType: 'image/png', data: png(100) }], [], 1000);
		assert.deepStrictEqual(records, [{ name: 'shot.png', file: 'img_1000_1.png', mimeType: 'image/png', size: 100 }]);
		const file = URI.joinPath(root, 'session_1_abc', 'img_1000_1.png');
		assert.strictEqual(await fileService.exists(file), true);
		const back = await readChatImage(fileService, root, 'session_1_abc', records[0]);
		assert.strictEqual(back?.byteLength, 100);
		// the record survives the round trip through the saved chats (only a short record, no image data)
		const saved = JSON.stringify([{ id: 'session_1_abc', messages: [{ role: 'user', content: 'hi', images: records }] }]);
		assert.ok(saved.length < 300);
		const loaded = parseSavedSessions<{ id: string; messages: { images?: unknown }[] }>(saved);
		assert.deepStrictEqual(parseChatImageRecords(loaded[0].messages[0].images), records);
	});

	test('an image over the limit is not kept, the smaller copy is used when it fits', async () => {
		const big = png(CHAT_IMAGE_MAX_BYTES + 1);
		const records = await saveChatImages(fileService, root, 's2', [
			{ name: 'huge.bmp', mimeType: 'image/bmp', data: big },
			{ name: 'large.png', mimeType: 'image/png', data: big, smaller: { mimeType: 'image/jpeg', data: png(50) } },
		], [], 5);
		assert.strictEqual(records[0].file, undefined);
		assert.strictEqual(records[0].notKept, 'it is larger than 5 MB');
		assert.strictEqual(chatImageNotKeptText(records[0]), 'Image not kept in History: huge.bmp (it is larger than 5 MB). The chat is kept without it.');
		assert.deepStrictEqual(records[1], { name: 'large.png', file: 'img_5_2.jpg', mimeType: 'image/jpeg', size: 50 });
		assert.strictEqual(await readChatImage(fileService, root, 's2', records[0]), undefined);
	});

	test('per chat limits: total bytes and number of images', () => {
		assert.strictEqual(chatImageLimitReason(10, { count: 0, bytes: 0 }), undefined);
		assert.strictEqual(chatImageLimitReason(10, { count: CHAT_IMAGES_MAX_COUNT, bytes: 0 }), `this chat already keeps ${CHAT_IMAGES_MAX_COUNT} images`);
		assert.match(chatImageLimitReason(2 * 1024 * 1024, { count: 3, bytes: CHAT_IMAGES_MAX_BYTES - 1024 * 1024 })!, /^this chat already keeps 24 MB of images \(at most 25 MB\)$/);
		const earlier = [{ images: [{ name: 'a', file: 'a.png', size: 300 }, { name: 'b', size: 999, notKept: 'x' }] }, {}, { images: 'bad' }];
		assert.deepStrictEqual(keptChatImages(earlier), { count: 1, bytes: 300 });
	});

	test('the chat limit counts the images kept earlier in the chat and in the same message', async () => {
		const four = png(4 * 1024 * 1024);
		const earlier = [{ images: [{ name: 'old', file: 'old.png', size: CHAT_IMAGES_MAX_BYTES - 6 * 1024 * 1024 }] }];
		const records = await saveChatImages(fileService, root, 's3', [
			{ name: 'one.png', mimeType: 'image/png', data: four },
			{ name: 'two.png', mimeType: 'image/png', data: four },
		], earlier, 9);
		assert.ok(records[0].file && !records[0].notKept);
		assert.ok(!records[1].file && records[1].notKept?.startsWith('this chat already keeps'));
	});

	test('deleting a chat deletes its image folder and nothing else', async () => {
		await saveChatImages(fileService, root, 'keep_me', [{ name: 'k.png', mimeType: 'image/png', data: png(10) }], [], 1);
		await saveChatImages(fileService, root, 'drop_me', [{ name: 'd.png', mimeType: 'image/png', data: png(10) }], [], 1);
		assert.strictEqual(await deleteChatImages(fileService, root, 'drop_me'), true);
		assert.strictEqual(await fileService.exists(URI.joinPath(root, 'drop_me')), false);
		assert.strictEqual(await fileService.exists(URI.joinPath(root, 'keep_me', 'img_1_1.png')), true);
		// a chat without images: nothing to do, no error
		assert.strictEqual(await deleteChatImages(fileService, root, 'never_had_images'), true);
	});

	test('old messages without images and bad records read as no images', () => {
		assert.deepStrictEqual(parseChatImageRecords(undefined), []);
		assert.deepStrictEqual(parseChatImageRecords('x'), []);
		assert.deepStrictEqual(parseChatImageRecords([null, 3, { file: 'no-name.png' }, { name: 'ok', size: 'big' }]), [{ name: 'ok', size: 0 }]);
	});

	test('chat ids and file names never leave the images folder', async () => {
		assert.strictEqual(chatImagesFolder(root, '../etc'), undefined);
		assert.strictEqual(chatImagesFolder(root, ''), undefined);
		assert.strictEqual(chatImagesFolder(root, 'a/b'), undefined);
		const bad: IChatImageRecord = { name: 'x', file: '../../secret.png', size: 1 };
		assert.strictEqual(chatImageFile(root, 'ok_id', bad), undefined);
		assert.strictEqual(await readChatImage(fileService, root, 'ok_id', bad), undefined);
		assert.strictEqual(await deleteChatImages(fileService, root, '../..'), true);
		const records = await saveChatImages(fileService, root, '../x', [{ name: 'a.png', mimeType: 'image/png', data: png(5) }], []);
		assert.strictEqual(records[0].notKept, 'the chat id is not valid');
	});

	test('a missing file reads as nothing (the message says the file is missing)', async () => {
		assert.strictEqual(await readChatImage(fileService, root, 'gone', { name: 'g.png', file: 'img_1_1.png', size: 3 }), undefined);
	});
});
