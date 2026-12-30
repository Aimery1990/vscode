/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { changedTicketFiles, ticketMdAttributes } from '../../browser/ticketFileState.js';

suite('UI-263 ticket page: what other programs changed in the shown files', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a file in another state, deleted or newly made is changed; an unchanged or unknown one is not', () => {
		const file = (name: string) => URI.file(`/ws/T-1/.agents/${name}`);
		const state = (values: Record<string, string | undefined>) => new Map(Object.entries(values).map(([name, etag]) => [file(name).toString(), etag]));
		const shown = state({ 'ticket.md': 'a', 'README.md': 'b', 'instruction.md': 'c', 'worklog.md': undefined, 'other.md': 'd' });
		const now = state({ 'ticket.md': 'a2', 'README.md': 'b', 'instruction.md': undefined, 'worklog.md': 'n' });
		assert.deepStrictEqual(changedTicketFiles(shown, now).map(uri => uri.path.split('/').pop()), ['ticket.md', 'instruction.md', 'worklog.md']);
	});

	test('attributes differ by a priority, not by component values or time stamps', () => {
		const md = (priority: string, note: string, at: string) => `# T\n- **Priority**: ${priority}\n- **Last Updated At**: ${at}\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Notes**: ${note}\n`;
		assert.strictEqual(ticketMdAttributes(md('Low', 'one', '1')), ticketMdAttributes(md('Low', 'two', '2')));
		assert.notStrictEqual(ticketMdAttributes(md('Low', 'one', '1')), ticketMdAttributes(md('High', 'one', '1')));
	});
});
