/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// DEMOW-0163: the material of a Reader card is bound to the answer, not only kept as a fallback: every answer with a
// chat session has its own binding (the material when its file could be read, `undefined` when it could not), so a
// reader_material call of that answer reads the material of THIS answer, also when two Reader cards are open at once.

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { IReaderMaterialProvider, IReaderMaterialSend } from '../../browser/readerMaterialEntry.js';

/** The chat, as far as a material is bound to its answers and a material call runs against it. */
interface IMaterialChat {
	readerMaterialFor(chatSessionId: string | undefined): Promise<IReaderMaterialSend | undefined>;
	runReaderMaterial(chatSessionId: string | undefined, args: Record<string, unknown>): Promise<{ content: ReadonlyArray<{ kind: string; value: string }> }>;
}

/** One material of one card: its text says which card it is, so a test can tell the two apart. */
function sendOf(label: string): IReaderMaterialSend {
	return { label, promptText: `Text of ${label}`, run: async args => `ran ${label} ${JSON.stringify(args)}` };
}

/** The provider of one Reader card (a card whose read fails when `fails` is set). */
function providerOf(label: string, fails = false): IReaderMaterialProvider {
	return { label: () => label, send: async () => { if (fails) { throw new Error('the file cannot be read'); } return sendOf(label); } };
}

/** A chat with these fields, as the widget has them when an answer of it begins. */
function chatOf(provider: IReaderMaterialProvider | undefined): IMaterialChat {
	return Object.assign(Object.create(CenteredChatWidget.prototype), {
		answerMaterial: new Map<string, IReaderMaterialSend | undefined>(), lastMaterial: undefined,
		readerMaterial: provider, readerMaterialOn: true
	}) as IMaterialChat;
}

const text = (r: { content: ReadonlyArray<{ kind: string; value: string }> }) => r.content.map(c => c.value).join('\n');

suite('DEMOW-0163: the material of a Reader answer is bound to that answer, not only the last material', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('two answers each keep the material bound to them, also while the other answer begins', async () => {
		const chat = chatOf(providerOf('book.pdf'));
		// the answer of card A begins and reads its file
		const a = await chat.readerMaterialFor('a1');
		assert.strictEqual(a?.label, 'book.pdf');
		// the answer of card B begins in the same chat (another file on the card): it binds its own material
		(chat as unknown as { readerMaterial: IReaderMaterialProvider }).readerMaterial = providerOf('b.md');
		const b = await chat.readerMaterialFor('b1');
		assert.strictEqual(b?.label, 'b.md');
		// a material call of each answer reads the material bound to THAT answer
		assert.match(text(await chat.runReaderMaterial('a1', { action: 'search', term: 'x' })), /ran book\.pdf/);
		assert.match(text(await chat.runReaderMaterial('b1', { action: 'read', pages: [2] })), /ran b\.md/);
	});

	test('an answer whose material cannot be read gets no material, not the last one of an earlier answer', async () => {
		const chat = chatOf(providerOf('book.pdf'));
		await chat.readerMaterialFor('a1'); // an earlier answer read book.pdf: lastMaterial is now book.pdf
		(chat as unknown as { readerMaterial: IReaderMaterialProvider }).readerMaterial = providerOf('scan.pdf', true);
		const now = await chat.readerMaterialFor('a2'); // the read fails: this answer goes on without a material
		assert.strictEqual(now, undefined);
		assert.strictEqual(text(await chat.runReaderMaterial('a2', {})), 'This chat has no material of a Reader card to search or read.');
	});

	test('an answer whose material is turned off binds no material either', async () => {
		const chat = chatOf(providerOf('book.pdf'));
		await chat.readerMaterialFor('a1');
		(chat as unknown as { readerMaterialOn: boolean }).readerMaterialOn = false;
		assert.strictEqual(await chat.readerMaterialFor('a2'), undefined);
		assert.strictEqual(text(await chat.runReaderMaterial('a2', {})), 'This chat has no material of a Reader card to search or read.');
	});

	test('a call without an answer at all still finds the last material of the chat', async () => {
		const chat = chatOf(providerOf('book.pdf'));
		await chat.readerMaterialFor('a1');
		assert.match(text(await chat.runReaderMaterial(undefined, { action: 'search', term: 'y' })), /ran book\.pdf/);
	});
});