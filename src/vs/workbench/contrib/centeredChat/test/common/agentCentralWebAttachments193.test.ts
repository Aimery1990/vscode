/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { attachmentsPromptBlock, ATTACHMENT_TEXT_MAX } from '../../common/agentCentralAttachments.js';
import { isWebChatImageFile, parseWebChatAttachments, splitAttachmentsBlock, WEB_ATTACHMENTS_MAX_CHARS, WEB_ATTACHMENTS_MAX_COUNT, WEB_IMAGE_MAX_BASE64, webAttachmentName, webUserMessageAttachments } from '../../common/agentCentralWebAttachments.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

suite('UI-193: images and files sent from AnyAgent Web', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the attachments of chat.send are checked: an image, a text file, a file by name only; unknown fields dropped', () => {
		const out = parseWebChatAttachments([
			{ name: 'photo.png', kind: 'image', mime_type: 'image/png', size: 70, data: PNG, extra: 'x' },
			{ name: 'notes.txt', kind: 'text', mime_type: 'text/plain', size: 11, text: 'hello world' },
			{ name: 'report.pdf', kind: 'file', mime_type: 'application/pdf', size: 123456, data: 'AAAA' }
		]);
		assert.deepStrictEqual(out, {
			ok: true,
			attachments: [
				{ name: 'photo.png', kind: 'image', size: 70, mimeType: 'image/png', base64: PNG },
				{ name: 'notes.txt', kind: 'text', size: 11, mimeType: 'text/plain', text: 'hello world' },
				{ name: 'report.pdf', kind: 'file', size: 123456, mimeType: 'application/pdf' }
			]
		});
		assert.deepStrictEqual(parseWebChatAttachments(undefined), { ok: true, attachments: [] });
		assert.deepStrictEqual(parseWebChatAttachments([]), { ok: true, attachments: [] });
	});

	test('bad attachments are refused with one plain sentence', () => {
		const err = (v: unknown) => { const r = parseWebChatAttachments(v); return r.ok ? '' : r.error; };
		assert.ok(err('x'));
		assert.ok(err([null]));
		assert.match(err([{ name: 'a.heic', kind: 'image', mime_type: 'image/heic', data: PNG }]), /not an image the computer can read/);
		assert.match(err([{ name: 'a.png', kind: 'image', mime_type: 'image/png', data: 'not base64!' }]), /not an image/);
		assert.match(err([{ name: 'a.png', kind: 'image', mime_type: 'image/png', data: 'A'.repeat(WEB_IMAGE_MAX_BASE64 + 4) }]), /too large/);
		assert.match(err([{ name: 'a.txt', kind: 'text' }]), /has no text/);
		assert.match(err([{ name: 'a', kind: 'zip' }]), /unknown kind/);
		assert.match(err(Array.from({ length: WEB_ATTACHMENTS_MAX_COUNT + 1 }, () => ({ name: 'f', kind: 'file' }))), /Too many attachments \(11\)/);
		const big = 'A'.repeat(WEB_IMAGE_MAX_BASE64 - 400);
		assert.match(err([1, 2].map(i => ({ name: `${i}.png`, kind: 'image', mime_type: 'image/png', data: big }))), /too large together/);
		assert.ok(2 * big.length > WEB_ATTACHMENTS_MAX_CHARS);
	});

	test('names lose folders and control characters; a long text keeps its start and the whole length', () => {
		assert.strictEqual(webAttachmentName('../../etc/pass\u0000wd'), 'passwd');
		assert.strictEqual(webAttachmentName('C:\\Users\\me\\a.txt'), 'a.txt');
		assert.strictEqual(webAttachmentName(''), 'File');
		const long = 'x'.repeat(ATTACHMENT_TEXT_MAX + 50);
		const r = parseWebChatAttachments([{ name: 'big.log', kind: 'text', text: long, text_length: 500_000 }]);
		assert.ok(r.ok);
		const a = r.attachments[0];
		assert.strictEqual(a.text!.length, ATTACHMENT_TEXT_MAX);
		assert.strictEqual(a.textLength, 500_000);
		// the message says how much of the whole text was not sent
		const block = attachmentsPromptBlock([{ name: 'big.log', size: 500_000, text: a.text, textLength: a.textLength }]);
		assert.ok(block.includes(`... (${500_000 - ATTACHMENT_TEXT_MAX} more characters not sent)`));
	});

	test('chat.send: a message of only files is allowed; bad files make the request an error; chat.image takes a plain file name', () => {
		const plan = planAnyAgentWebRequest('chat.send', { text: '', attachments: [{ name: 'a.txt', kind: 'text', text: 'hi' }], role: 'system' });
		assert.deepStrictEqual(plan, { kind: 'chatSend', text: '', sessionId: undefined, attachments: [{ name: 'a.txt', kind: 'text', size: 0, text: 'hi' }] });
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi', attachments: [] }), { kind: 'chatSend', text: 'hi', sessionId: undefined });
		assert.strictEqual(planAnyAgentWebRequest('chat.send', { text: '', attachments: [] }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('chat.send', { text: 'hi', attachments: [{ name: 'x', kind: 'image', mime_type: 'image/png', data: '' }] }).kind, 'error');
		assert.deepStrictEqual(planAnyAgentWebRequest('chat.image', { session_id: 's1', file: 'img_1_1.png' }), { kind: 'chatImage', sessionId: 's1', file: 'img_1_1.png' });
		for (const file of ['../x.png', '.hidden', 'a/b.png', '', 5]) {
			assert.strictEqual(planAnyAgentWebRequest('chat.image', { session_id: 's1', file }).kind, 'error', String(file));
		}
		assert.strictEqual(planAnyAgentWebRequest('chat.image', { file: 'a.png' }).kind, 'error');
		assert.ok(isWebChatImageFile('img_1766_2.jpg'));
	});

	test('a sent message is split into its words and its files (the "Attached files:" part of attachmentsPromptBlock)', () => {
		const block = attachmentsPromptBlock([
			{ name: 'photo (1).png', size: 10, image: true },
			{ name: 'notes.txt', size: 5, text: 'line 1\n\nAttached files:\nnot a block' },
			{ name: 'report.pdf', size: 2048 }
		]);
		const content = `Look at these\n\n${block}\n\n[Tab: U-0001]`;
		const split = splitAttachmentsBlock(content);
		assert.deepStrictEqual(split, {
			text: 'Look at these\n\n[Tab: U-0001]',
			files: [{ name: 'photo (1).png', kind: 'image' }, { name: 'notes.txt', kind: 'text' }, { name: 'report.pdf', kind: 'file' }]
		});
		assert.deepStrictEqual(splitAttachmentsBlock(block)?.text, '');
		assert.strictEqual(splitAttachmentsBlock('Attached files: none, just words'), undefined);
		assert.strictEqual(splitAttachmentsBlock('plain message'), undefined);
	});

	test('the website gets the files of a user message: kept images with their file, others by name, a not-kept image with its line', () => {
		const block = attachmentsPromptBlock([{ name: 'a.png', size: 1, image: true }, { name: 'b.png', size: 1, image: true }, { name: 'c.txt', size: 1, text: 'c' }]);
		const out = webUserMessageAttachments(`hi\n\n${block}`, [{ name: 'a.png', file: 'img_1_1.png' }, { name: 'b.png', notKept: 'it is larger than 5 MB' }], r => `Image not kept in History: ${r.name} (${r.notKept})`);
		assert.deepStrictEqual(out, {
			text: 'hi',
			attachments: [
				{ name: 'a.png', kind: 'image', file: 'img_1_1.png' },
				{ name: 'b.png', kind: 'image', note: 'Image not kept in History: b.png (it is larger than 5 MB)' },
				{ name: 'c.txt', kind: 'text' }
			]
		});
		assert.deepStrictEqual(webUserMessageAttachments('just words', [], () => ''), { text: 'just words' });
	});
});
