/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../../workspacesExplorer/common/templateStatuses.js';
import { IStatusOption } from '../../../workspacesExplorer/common/ticketStatusPicker.js';
import { deriveAccountKey, resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import {
	buildNoteFileContent, builtInDefaultTicketType, cleanGeneratedTitle, defaultNoteConversion, pickDefaultTicketStatus, cleanPolishedText, describeConversion, fallbackTitleFromContent, fileBaseNameFromTitle,
	migrateStoredQuickNotes, normalizeQuickNoteStatus, QUICK_NOTE_STATUS_LABELS, QUICK_NOTE_STATUSES, parseQuickNoteConversion, pickTicketStatusForNote, readDefaultConversion,
	readRememberPromptSuppressed, sameConversion, shouldAskToRemember, uniqueFileName, writeDefaultConversion, writeRememberPromptSuppressed
} from '../../common/quickNotesConversion.js';

suite('UI-88 Quick Notes conversion', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	suite('statuses', () => {
		test('"Doing" (and other spellings) become In Progress; unknown values To Do', () => {
			assert.strictEqual(normalizeQuickNoteStatus('doing'), 'inProgress');
			assert.strictEqual(normalizeQuickNoteStatus('Doing'), 'inProgress');
			assert.strictEqual(normalizeQuickNoteStatus('in_progress'), 'inProgress');
			assert.strictEqual(normalizeQuickNoteStatus('In Progress'), 'inProgress');
			assert.strictEqual(normalizeQuickNoteStatus('inProgress'), 'inProgress');
			assert.strictEqual(normalizeQuickNoteStatus('done'), 'done');
			assert.strictEqual(normalizeQuickNoteStatus('archived'), 'archived');
			assert.strictEqual(normalizeQuickNoteStatus('Archived'), 'archived');
			assert.strictEqual(normalizeQuickNoteStatus('todo'), 'todo');
			assert.strictEqual(normalizeQuickNoteStatus(undefined), 'todo');
			assert.strictEqual(normalizeQuickNoteStatus(42), 'todo');
		});

		test('stored notes are migrated once: doing -> inProgress, malformed entries and fields dropped', () => {
			const { notes, changed } = migrateStoredQuickNotes([
				{ id: 'a', content: 'one', status: 'doing', createdAt: 1, updatedAt: 1 },
				{ id: 'b', content: 'two', status: 'done', createdAt: 1, updatedAt: 1, conversion: { kind: 'ticket', ticketType: 'task', status: 'Todo' } },
				{ id: 'c', content: 'three', createdAt: 1, updatedAt: 1, conversion: { kind: 'file', format: 'pdf' }, link: { kind: 'x' } },
				{ id: 4, content: 'bad id' },
				null
			]);
			assert.strictEqual(changed, true);
			assert.deepStrictEqual(notes.map(n => [n.id, n.status]), [['a', 'inProgress'], ['b', 'done'], ['c', 'todo']]);
			assert.deepStrictEqual(notes[1].conversion, { kind: 'ticket', ticketType: 'task', status: 'Todo' });
			assert.strictEqual(notes[2].conversion, undefined);
			assert.strictEqual(notes[2].link, undefined);
		});

		test('an already migrated list is not rewritten', () => {
			const { changed } = migrateStoredQuickNotes([{ id: 'a', content: 'x', status: 'inProgress', createdAt: 1, updatedAt: 1, link: { kind: 'ticket', uri: 'file:///w/T-1', label: 'T-1' } }]);
			assert.strictEqual(changed, false);
			assert.deepStrictEqual(migrateStoredQuickNotes('not a list'), { notes: [], changed: false });
		});
	});

	suite('status mapping', () => {
		const custom: IStatusOption[] = [
			{ status: 'Backlog', category: 'Todo' },
			{ status: 'Ready', category: 'Todo' },
			{ status: 'In Dev', category: 'In Progress' },
			{ status: 'Shipped', category: 'Done' },
			{ status: 'Dropped', category: 'Removed' }
		];

		test('the first status of the matching category (To Do -> Todo, In Progress -> In Progress, Done -> Done)', () => {
			assert.strictEqual(pickTicketStatusForNote(custom, 'todo'), 'Backlog');
			assert.strictEqual(pickTicketStatusForNote(custom, 'inProgress'), 'In Dev');
			assert.strictEqual(pickTicketStatusForNote(custom, 'done'), 'Shipped');
			assert.strictEqual(pickTicketStatusForNote(custom, undefined), 'Backlog');
			assert.strictEqual(pickTicketStatusForNote(DEFAULT_TICKET_STATUS_INFO.options, 'inProgress'), 'In Progress');
		});

		test('Archived is the fourth status (after To Do / In Progress / Done) and maps to the Archived category', () => {
			assert.deepStrictEqual(QUICK_NOTE_STATUSES.map(st => QUICK_NOTE_STATUS_LABELS[st]), ['To Do', 'In Progress', 'Done', 'Archived']);
			assert.strictEqual(pickTicketStatusForNote(DEFAULT_TICKET_STATUS_INFO.options, 'archived'), 'Archived');
			assert.strictEqual(pickTicketStatusForNote(custom, 'archived'), 'Backlog');
			assert.strictEqual(migrateStoredQuickNotes([{ id: 'x', content: '', status: 'archived', createdAt: 1, updatedAt: 1 }]).changed, false);
		});

		test('the user\'s pick wins when the template has it (case-insensitive), else the mapping', () => {
			assert.strictEqual(pickTicketStatusForNote(custom, 'todo', 'ready'), 'Ready');
			assert.strictEqual(pickTicketStatusForNote(custom, 'todo', 'In Progress'), 'Backlog');
		});

		test('no matching category: the first Todo status, else the first status, else none', () => {
			const noProgress: IStatusOption[] = [{ status: 'Open', category: 'Todo' }, { status: 'Closed', category: 'Done' }];
			assert.strictEqual(pickTicketStatusForNote(noProgress, 'inProgress'), 'Open');
			assert.strictEqual(pickTicketStatusForNote([{ status: 'Closed', category: 'Done' }], 'inProgress'), 'Closed');
			assert.strictEqual(pickTicketStatusForNote([], 'todo'), undefined);
		});
	});

	suite('titles and file names', () => {
		test('fallback title: the first non-empty line without Markdown marks, capped at a word', () => {
			assert.strictEqual(fallbackTitleFromContent('\n\n## Fix the login timeout\nmore'), 'Fix the login timeout');
			assert.strictEqual(fallbackTitleFromContent('- buy milk'), 'buy milk');
			assert.strictEqual(fallbackTitleFromContent(''), '');
			const long = fallbackTitleFromContent('word '.repeat(40));
			assert.ok(long.length <= 60 && !long.endsWith(' '), long);
		});

		test('model titles are cleaned: first line, prefixes, quotes, final period', () => {
			assert.strictEqual(cleanGeneratedTitle('"Fix login timeout on slow networks."'), 'Fix login timeout on slow networks');
			assert.strictEqual(cleanGeneratedTitle('Title: Ship the beta\nBecause ...'), 'Ship the beta');
			assert.strictEqual(cleanGeneratedTitle('**Weekly sync notes**'), 'Weekly sync notes');
			assert.strictEqual(cleanGeneratedTitle('\u6807\u9898\uff1a\u4fee\u590d\u3002'), '\u4fee\u590d');
			assert.strictEqual(cleanGeneratedTitle(undefined), '');
		});

		test('polished text: a surrounding code fence is removed', () => {
			assert.strictEqual(cleanPolishedText('```markdown\n1. One\n2. Two\n```'), '1. One\n2. Two');
			assert.strictEqual(cleanPolishedText('  plain  '), 'plain');
		});

		test('file base names drop characters file systems refuse and never come out empty', () => {
			assert.strictEqual(fileBaseNameFromTitle('Plan: Q1 / Q2 "draft"?'), 'Plan Q1 Q2 draft');
			assert.strictEqual(fileBaseNameFromTitle('  ...  '), 'Quick Note');
			assert.strictEqual(fileBaseNameFromTitle('a\u0001b'), 'a b');
			assert.ok(fileBaseNameFromTitle('long '.repeat(30)).length <= 60);
		});

		test('unique file names never overwrite: a number is added', async () => {
			const taken = new Set(['notes.md', 'notes (2).md']);
			assert.strictEqual(await uniqueFileName('notes', 'md', async n => taken.has(n)), 'notes (3).md');
			assert.strictEqual(await uniqueFileName('notes', 'txt', async n => taken.has(n)), 'notes.txt');
		});

		test('file content: Markdown heading or plain first line', () => {
			assert.strictEqual(buildNoteFileContent('Plan', ' body ', 'md'), '# Plan\n\nbody\n');
			assert.strictEqual(buildNoteFileContent('Plan', 'body', 'txt'), 'Plan\n\nbody\n');
		});
	});

	suite('preferences', () => {
		// CI-186: stored per signed-in account (the window's account key), never under the e-mail
		const A = deriveAccountKey('a@x.com')!;
		const B = deriveAccountKey('b@x.com')!;
		teardown(() => resetCurrentAnyAgentAccountForTests());

		test('the default conversion is stored per account and validated', () => {
			const storage = store.add(new InMemoryStorageService());
			setCurrentAnyAgentAccount(A);
			assert.strictEqual(readDefaultConversion(storage, 'a@x.com'), undefined);
			writeDefaultConversion(storage, 'a@x.com', { kind: 'ticket', ticketType: 'task', status: 'In Progress' });
			assert.deepStrictEqual(readDefaultConversion(storage, 'a@x.com'), { kind: 'ticket', ticketType: 'task', status: 'In Progress' });
			assert.ok(storage.get(`anyagent.quickNotes.defaultConversion:acct:${A}`, StorageScope.PROFILE));
			assert.ok(!storage.keys(StorageScope.PROFILE, StorageTarget.USER).some(k => k.includes('a@x.com')), 'no e-mail in a key');
			setCurrentAnyAgentAccount(undefined);
			writeDefaultConversion(storage, '', { kind: 'file', format: 'txt' });
			assert.deepStrictEqual(readDefaultConversion(storage, ''), { kind: 'file', format: 'txt' });
			setCurrentAnyAgentAccount(B);
			assert.strictEqual(readDefaultConversion(storage, 'b@x.com'), undefined);
			setCurrentAnyAgentAccount(A);
			writeDefaultConversion(storage, 'a@x.com', undefined);
			assert.strictEqual(readDefaultConversion(storage, 'a@x.com'), undefined);
		});

		test('"Don\'t Ask Again" is stored per account', () => {
			const storage = store.add(new InMemoryStorageService());
			setCurrentAnyAgentAccount(A);
			assert.strictEqual(readRememberPromptSuppressed(storage, 'a'), false);
			writeRememberPromptSuppressed(storage, 'a', true);
			assert.strictEqual(readRememberPromptSuppressed(storage, 'a'), true);
			setCurrentAnyAgentAccount(B);
			assert.strictEqual(readRememberPromptSuppressed(storage, 'b'), false);
		});

		test('ask to remember only for a new choice, and never after "Don\'t Ask Again"', () => {
			const task = { kind: 'ticket' as const, ticketType: 'task', status: 'Todo' };
			assert.strictEqual(shouldAskToRemember(task, undefined, false), true);
			assert.strictEqual(shouldAskToRemember(task, { kind: 'ticket', ticketType: 'Task', status: 'todo' }, false), false);
			assert.strictEqual(shouldAskToRemember(task, { kind: 'file', format: 'md' }, false), true);
			assert.strictEqual(shouldAskToRemember(task, undefined, true), false);
			assert.strictEqual(sameConversion({ kind: 'file', format: 'md' }, { kind: 'file', format: 'md' }), true);
		});

		test('conversions are validated and described', () => {
			assert.strictEqual(parseQuickNoteConversion({ kind: 'ticket', ticketType: ' ' }), undefined);
			assert.deepStrictEqual(parseQuickNoteConversion({ kind: 'ticket', ticketType: 'bug', status: '' }), { kind: 'ticket', ticketType: 'bug' });
			assert.strictEqual(describeConversion({ kind: 'ticket', ticketType: 'task', status: 'Todo' }, 'Task'), 'Task · Todo');
			assert.strictEqual(describeConversion({ kind: 'file', format: 'md' }), 'File · Markdown (.md)');
		});
	});
	suite('UI-90 default conversion (Task · To Do)', () => {
		const types = [{ id: 'bug', name: 'Bug' }, { id: 'task', name: 'Task' }, { id: 'story', name: 'Story' }];
		const custom: IStatusOption[] = [
			{ status: 'Fixing', category: 'In Progress' },
			{ status: 'Backlog', category: 'Todo' },
			{ status: 'Triage', category: 'Todo' },
			{ status: 'Fixed', category: 'Done' }
		];

		test('Task is the built-in type (by id or name); without it the first available type; none without types', () => {
			assert.strictEqual(builtInDefaultTicketType(types), 'task');
			assert.strictEqual(builtInDefaultTicketType([{ id: 'my-task', name: 'task' }, { id: 'bug', name: 'Bug' }]), 'my-task');
			assert.strictEqual(builtInDefaultTicketType([{ id: 'bug', name: 'Bug' }, { id: 'story', name: 'Story' }]), 'bug');
			assert.strictEqual(builtInDefaultTicketType([]), undefined);
		});

		test('no remembered default: Task (status left to the first Todo status)', () => {
			assert.deepStrictEqual(defaultNoteConversion(undefined, types), { kind: 'ticket', ticketType: 'task' });
			assert.deepStrictEqual(defaultNoteConversion(undefined, [{ id: 'bug', name: 'Bug' }]), { kind: 'ticket', ticketType: 'bug' });
			assert.strictEqual(defaultNoteConversion(undefined, []), undefined);
		});

		test('a remembered Default Conversion wins; one whose type is gone falls back to Task', () => {
			assert.deepStrictEqual(defaultNoteConversion({ kind: 'ticket', ticketType: 'Bug', status: 'Triage' }, types), { kind: 'ticket', ticketType: 'Bug', status: 'Triage' });
			assert.deepStrictEqual(defaultNoteConversion({ kind: 'file', format: 'txt' }, types), { kind: 'file', format: 'txt' });
			assert.deepStrictEqual(defaultNoteConversion({ kind: 'ticket', ticketType: 'epic', status: 'Open' }, types), { kind: 'ticket', ticketType: 'task' });
		});

		test('the status is the first Todo status (not the note status); a requested status the template has wins', () => {
			assert.strictEqual(pickDefaultTicketStatus(DEFAULT_TICKET_STATUS_INFO.options), 'Todo');
			assert.strictEqual(pickDefaultTicketStatus(custom), 'Backlog');
			assert.strictEqual(pickDefaultTicketStatus(custom, 'triage'), 'Triage');
			assert.strictEqual(pickDefaultTicketStatus(custom, 'Unknown'), 'Backlog');
			assert.strictEqual(pickDefaultTicketStatus([{ status: 'Open', category: 'In Progress' }]), 'Open');
			assert.strictEqual(pickDefaultTicketStatus([]), undefined);
		});
	});
});
