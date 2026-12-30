/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { hasKey } from '../../../../../base/common/types.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { USER_APPROVAL_PARAM } from '../../../aiAgent/common/toolApproval.js';
import { USER_WORDS_PARAM } from '../../../aiAgent/common/userSaid.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { checkedArgs, claudeCommand, codexToml, mayUse, mcpJson, readAccess, toMcpTools, toolPool } from '../../common/mcpServerTools.js';

const tool = (id: string): IToolData => ({ id, displayName: id, modelDescription: `About ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { title: { type: 'string' }, attachments: { type: 'array' } } } });
const LAUNCH = { command: '/Apps/Any Agent.app/Any Agent', args: ['/x/cli.js', 'mcp', 'serve'], env: { ELECTRON_RUN_AS_NODE: '1' } };

suite('Tools for other AI apps', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('what each access gives', () => {
		const names = (a: 'off' | 'read' | 'create') => toMcpTools(toolPool(a, tool)).map(t => t.name);
		assert.deepStrictEqual(names('off'), []);
		assert.ok(names('read').includes('anyagent_get_ticket_data') && !names('read').includes('anyagent_create_ticket'));
		assert.deepStrictEqual(names('create').filter(n => !names('read').includes(n)), ['anyagent_create_ticket']);
		assert.deepStrictEqual(['anyagent_run_command', 'anyagent_read_file', 'anyagent_delete_ticket', 'anyagent_list_credentials', 'anyagent_memory_read'].filter(t => mayUse(t, 'create')), []);
		assert.deepStrictEqual([readAccess('full'), readAccess(undefined), readAccess('read')], ['off', 'off', 'read']);
	});

	test('reading tools say so, creating does not, files are left out', () => {
		const tools = toMcpTools(toolPool('create', tool));
		assert.deepStrictEqual(tools.filter(t => !t.annotations.readOnlyHint).map(t => t.name), ['anyagent_create_ticket']);
		const create = tools.find(t => t.name === 'anyagent_create_ticket')!;
		assert.deepStrictEqual(Object.keys((create.inputSchema as { properties: object }).properties), ['title']);
	});

	test('another program cannot say what the user allowed', () => {
		assert.deepStrictEqual(checkedArgs('anyagent_create_ticket', { title: 'x', [USER_APPROVAL_PARAM]: 'a', [USER_WORDS_PARAM]: ['b'] }), { args: { title: 'x' } });
		assert.ok(hasKey(checkedArgs('anyagent_create_ticket', { title: 'x', attachments: ['/etc/hosts'] }), { refused: true }));
	});

	test('the setups', () => {
		assert.strictEqual(claudeCommand(LAUNCH, false), `claude mcp add --scope user anyagent -e ELECTRON_RUN_AS_NODE=1 -- '/Apps/Any Agent.app/Any Agent' /x/cli.js mcp serve`);
		assert.strictEqual(codexToml(LAUNCH), '[mcp_servers.anyagent]\ncommand = "/Apps/Any Agent.app/Any Agent"\nargs = ["/x/cli.js", "mcp", "serve"]\nenv = { ELECTRON_RUN_AS_NODE = "1" }\n');
		assert.deepStrictEqual(JSON.parse(mcpJson(LAUNCH)), { mcpServers: { anyagent: LAUNCH } });
	});
});
