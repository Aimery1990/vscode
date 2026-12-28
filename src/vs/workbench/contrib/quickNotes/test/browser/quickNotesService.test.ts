/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { Event } from '../../../../../base/common/event.js';
import { mock } from '../../../../../base/test/common/mock.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { accountStorageKey } from '../../../customModules/common/anyagentAccountData.js';
import { QuickNotesService } from '../../browser/quickNotesService.js';
import { IQuickNoteItem, isBlankQuickNote } from '../../common/quickNotes.js';

const blank = (id: string): IQuickNoteItem => ({ id, content: '', status: 'todo', createdAt: 1000, updatedAt: 1000 });

suite('UI-219 New Note uses a blank note again', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function create(stored: IQuickNoteItem[]): { service: QuickNotesService; saved: () => IQuickNoteItem[] } {
		const storage = store.add(new InMemoryStorageService());
		const key = accountStorageKey('anyagent.quickNotes.items', storage);
		storage.store(key, JSON.stringify(stored), StorageScope.PROFILE, StorageTarget.USER);
		const authentication = new class extends mock<IAuthenticationService>() {
			override readonly onDidChangeSessions = Event.None;
			override readonly onDidRegisterAuthenticationProvider = Event.None;
			override readonly onDidChangeDeclaredProviders = Event.None;
			override readonly declaredProviders = [];
			override async getSessions() { return []; }
		};
		return {
			service: store.add(new QuickNotesService(storage, authentication)),
			saved: () => JSON.parse(storage.get(key, StorageScope.PROFILE, '[]'))
		};
	}

	test('only a note nothing was put into is blank', () => {
		assert.strictEqual(isBlankQuickNote(blank('a')), true);
		assert.strictEqual(isBlankQuickNote({ ...blank('a'), content: ' \n ', title: ' ', attachments: [] }), true);
		const used: Partial<IQuickNoteItem>[] = [
			{ content: 'x' }, { title: 'x' }, { status: 'done' }, { conversion: { kind: 'file', format: 'md' } },
			{ link: { kind: 'file', uri: 'file:///a', label: 'a' } },
			{ attachments: [{ id: '1', kind: 'image', mimeType: 'image/png', dataUrl: '', createdAt: 1 }] }
		];
		assert.deepStrictEqual(used.map(u => isBlankQuickNote({ ...blank('a'), ...u })), used.map(() => false));
	});

	test('the blank note moves to the top with a new time; no note is added', async () => {
		const { service, saved } = create([{ ...blank('text'), content: 'keep me' }, blank('empty')]);
		await timeout(0);
		const before = Date.now();
		const note = service.openBlankNote();
		assert.strictEqual(note.id, 'empty');
		assert.ok(note.createdAt >= before && note.updatedAt >= before);
		assert.deepStrictEqual(service.getNotes().map(n => n.id), ['empty', 'text']);
		assert.deepStrictEqual(saved().map(n => [n.id, n.createdAt]), [['empty', note.createdAt], ['text', 1000]]);
		assert.strictEqual(service.openBlankNote().id, 'empty');
		assert.strictEqual(service.getNotes().length, 2);
	});

	test('a new note when none is blank, or the blank one is being recorded', async () => {
		const { service } = create([{ ...blank('titled'), title: 'Title only' }]);
		await timeout(0);
		const first = service.openBlankNote();
		assert.strictEqual(service.getNotes().length, 2);
		const second = service.openBlankNote(id => id === first.id);
		assert.notStrictEqual(second.id, first.id);
		assert.strictEqual(service.getNotes().length, 3);
	});

	test('opened before the stored notes are loaded: one blank note stays, the opened one', async () => {
		const { service } = create([{ ...blank('text'), content: 'keep me' }, blank('old')]);
		const note = service.openBlankNote();
		await timeout(0);
		assert.deepStrictEqual(service.getNotes().map(n => n.id), [note.id, 'text']);
	});
});
