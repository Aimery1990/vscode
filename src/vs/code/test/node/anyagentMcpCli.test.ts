/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { splitMcpArgs } from '../../node/anyagentMcpCli.js';

suite('AnyAgent MCP - terminal arguments', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('mcp is only a command in the first place', () => {
		assert.deepStrictEqual(splitMcpArgs(['mcp', 'add', 'x', '--', 'node', '--version']), { before: [], words: ['add', 'x', '--', 'node', '--version'] });
		assert.deepStrictEqual(splitMcpArgs(['--user-data-dir', 'mcp', 'mcp', 'list']), { before: ['--user-data-dir', 'mcp'], words: ['list'] });
		assert.deepStrictEqual(splitMcpArgs(['--user-data-dir=/x', '--verbose', 'mcp']), { before: ['--user-data-dir=/x', '--verbose'], words: [] });
		for (const args of [[], ['src', 'mcp'], ['./mcp'], ['--', 'mcp'], ['--goto', 'a:1', 'mcp'], ['chat', 'mcp']]) {
			assert.strictEqual(splitMcpArgs(args), undefined, args.join(' '));
		}
	});
});
