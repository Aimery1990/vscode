/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { orderSelectionTicketTypes, SELECTION_TICKET_DEFAULT_TITLE, SELECTION_TICKET_TITLE_MAX, selectionTicketDescription, selectionTicketSourceLine, selectionTicketTarget, selectionTicketTitle } from '../../common/selectionTicket.js';

suite('UI-177 Make ticket from selected text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('title: the first line with words, without Markdown marks, at most 60 characters', () => {
		assert.strictEqual(selectionTicketTitle('\n\n## Fix the **login** page\nmore text'), 'Fix the login page');
		assert.strictEqual(selectionTicketTitle('- [Read the docs](https://x.test) first'), 'Read the docs first');
		assert.strictEqual(selectionTicketTitle('```ts\nconst a = 1;\n```'), 'const a = 1;');
		const long = selectionTicketTitle('word '.repeat(40));
		assert.ok(long.length <= SELECTION_TICKET_TITLE_MAX, long);
		assert.ok(long.startsWith('word word'));
		assert.strictEqual(selectionTicketTitle('x'.repeat(100)).length, SELECTION_TICKET_TITLE_MAX);
		assert.strictEqual(selectionTicketTitle('  \n---\n'), SELECTION_TICKET_DEFAULT_TITLE);
		assert.strictEqual(selectionTicketTitle('中文的标题'), '中文的标题');
	});

	test('source line in the work log time format', () => {
		const when = new Date(2026, 11, 19, 2, 53, 38);
		assert.strictEqual(selectionTicketSourceLine({ label: 'Agent Central chat' }, when), 'From Agent Central chat, 2026-12-19 02:53:38');
		assert.strictEqual(selectionTicketSourceLine({ label: 'the AI Agent card "Research" on DEMOW-0116' }, when), 'From the AI Agent card "Research" on DEMOW-0116, 2026-12-19 02:53:38');
	});

	test('description: the text as it is, then the source line', () => {
		const md = '## Plan\n\n1. First\n2. Second\n\n```js\nx  =  1\n```';
		assert.strictEqual(selectionTicketDescription(`\n${md}\n\n\n`, 'From X, 2026-12-19 02:53:38'), `${md}\n\nFrom X, 2026-12-19 02:53:38`);
		assert.strictEqual(selectionTicketDescription('a\r\nb', 'S'), 'a\nb\n\nS');
		assert.strictEqual(selectionTicketDescription('   ', 'S'), 'S');
	});

	test('ticket types: Note first, the others keep their order', () => {
		const types = [{ id: 'bug' }, { id: 'Note' }, { id: 'task' }];
		assert.deepStrictEqual(orderSelectionTicketTypes(types).map(t => t.id), ['Note', 'bug', 'task']);
		assert.deepStrictEqual(orderSelectionTicketTypes([{ id: 'task' }]).map(t => t.id), ['task']);
	});

	test('where the ticket goes', () => {
		const roots = ['file:///w/a', 'file:///w/b'];
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x', ticketFolder: 'file:///w/a/A-0001', workspaceRoot: 'file:///w/a' }, roots), { kind: 'ticket', folder: 'file:///w/a/A-0001' });
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x', workspaceRoot: 'file:///w/b' }, roots, 'file:///w/a'), { kind: 'workspace', root: 'file:///w/b' });
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x' }, roots, 'file:///w/a'), { kind: 'workspace', root: 'file:///w/a' });
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x' }, ['file:///w/a']), { kind: 'workspace', root: 'file:///w/a' });
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x' }, roots), { kind: 'pick', roots });
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x' }, []), { kind: 'none' });
		// a current workspace that is not in the list (missing) is not used
		assert.deepStrictEqual(selectionTicketTarget({ label: 'x' }, roots, 'file:///w/gone'), { kind: 'pick', roots });
	});
});
