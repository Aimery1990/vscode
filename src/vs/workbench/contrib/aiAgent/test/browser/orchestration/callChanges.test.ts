/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { AGENT_TOOL_IDS } from '../../../common/agentToolRegistry.js';
import { GOAL_NOT_REACHED_TOOL } from '../../../common/agentLoop.js';
import { RESTORE_POINTS_TOOL } from '../../../common/restorePoints.js';
import { TOOL_HELP_TOOL } from '../../../common/toolSlim.js';
import { SUBMIT_FINAL_ANSWER_TOOL } from '../../../browser/aiAgentCardRunner.js';
import { changesOf } from '../../../browser/orchestration/callChanges.js';

suite('AI-07 what a tool call can change', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const of = (name: string, args: unknown = {}, windows = false) => changesOf({ name, args: args as Record<string, unknown> }, windows) ?? 'nothing';

	/** What each tool changes; `args`: it is told by the arguments (tests below). A tool that is new needs a line here. */
	const EVERY_TOOL: Readonly<Record<string, 'files' | 'other' | 'nothing' | 'args'>> = {
		anyagent_list_workspaces: 'nothing',
		anyagent_create_workspace: 'other',
		anyagent_add_existing_workspace: 'other',
		anyagent_get_ticket_data: 'nothing',
		anyagent_get_ticket_history: 'nothing',
		anyagent_query_workspace_tree: 'nothing',
		anyagent_create_ticket: 'other',
		anyagent_update_ticket: 'other',
		anyagent_delete_ticket: 'other',
		anyagent_move_ticket: 'other',
		anyagent_manage_links: 'other',
		anyagent_check_ticket_relations: 'nothing',
		anyagent_run_ticket: 'other',
		anyagent_operate_ticket_table: 'args',
		anyagent_edit_components: 'other',
		anyagent_manage_attachments: 'args',
		anyagent_list_custom_modules: 'nothing',
		anyagent_generate_custom_module: 'other',
		anyagent_toggle_custom_module_status: 'other',
		anyagent_delete_custom_module: 'other',
		anyagent_list_credentials: 'nothing',
		anyagent_get_workflow_context: 'nothing',
		anyagent_get_workflow: 'nothing',
		anyagent_edit_workflow: 'other',
		anyagent_workflow_code: 'args',
		anyagent_execute_workflow: 'other',
		anyagent_get_workflow_state: 'nothing',
		anyagent_resume_workflow_step: 'other',
		anyagent_stop_workflow: 'other',
		anyagent_read_run_log: 'nothing',
		CREATE_TICKETS: 'other',
		GET_TICKET: 'nothing',
		GET_TICKETS: 'nothing',
		GET_OUTPUTS: 'nothing',
		GET_PRIMITIVES_CATALOG: 'nothing',
		anyagent_memory_list: 'nothing',
		anyagent_memory_read: 'nothing',
		anyagent_memory_write: 'other',
		anyagent_search_chat_history: 'nothing',
		anyagent_list_files: 'nothing',
		anyagent_read_file: 'nothing',
		anyagent_search_files: 'nothing',
		anyagent_look_at_image: 'nothing',
		anyagent_write_file: 'files',
		anyagent_edit_file: 'files',
		anyagent_copy_lines: 'files',
		anyagent_delete_file: 'files',
		anyagent_run_command: 'args',
		anyagent_explore: 'nothing',
		anyagent_project_map: 'nothing',
		anyagent_find_symbol: 'nothing',
		anyagent_file_outline: 'nothing',
		anyagent_save_project_note: 'other',
		anyagent_list_components: 'nothing',
		anyagent_get_component_spec: 'nothing',
		anyagent_validate_component_config: 'nothing',
		anyagent_run_component: 'args',
	};
	/** The tools that are in no list of permissions. */
	const BESIDE: Readonly<Record<string, 'nothing' | 'args'>> = {
		[RESTORE_POINTS_TOOL]: 'args',
		[TOOL_HELP_TOOL]: 'nothing',
		[GOAL_NOT_REACHED_TOOL]: 'nothing',
		[SUBMIT_FINAL_ANSWER_TOOL]: 'nothing',
		submit_plan: 'nothing',
		submit_step_result: 'nothing',
		split_task: 'nothing',
		report_blocked: 'nothing',
	};

	test('every tool that exists has its answer', () => {
		assert.deepStrictEqual([...AGENT_TOOL_IDS].sort(), Object.keys(EVERY_TOOL).sort(), 'a tool is new or gone: say here what it changes');
		for (const [name, expected] of [...Object.entries(EVERY_TOOL), ...Object.entries(BESIDE)]) {
			if (expected !== 'args') {
				assert.strictEqual(of(name), expected, name);
			}
		}
	});

	test('a command: only one that just looks changes nothing', () => {
		const run = (command: unknown, windows = false) => of('anyagent_run_command', { command }, windows);
		for (const look of ['ls -la', 'git status && git diff', 'cat a.txt | grep x', 'cd src && rg "foo" .', 'dir', '  git log -3  ']) {
			assert.strictEqual(run(look, look === 'dir'), 'nothing', look);
		}
		for (const change of ['npm test', 'echo x > a.txt', 'git commit -m x', 'rm -rf build', 'git push', 'ls; touch a', 'node -e "1"', 'a program nobody knows', 'cat $(make)']) {
			assert.strictEqual(run(change), 'files', change);
		}
	});

	test('a command in the background: its start is judged, a look at it changes nothing', () => {
		assert.strictEqual(of('anyagent_run_command', { command: 'npm run build', background: true }), 'files');
		assert.strictEqual(of('anyagent_run_command', { background_id: 'bg1', wait_sec: 20 }), 'nothing');
		assert.strictEqual(of('anyagent_run_command', { background_id: 'bg1', stop: true }), 'nothing');
		assert.strictEqual(of('anyagent_run_command', { background_id: '', command: 'npm run build' }), 'files');
	});

	test('restore points, attachments, workflow code: the action says it, an unknown one counts as a change', () => {
		for (const [name, looks, changes, what] of [
			[RESTORE_POINTS_TOOL, ['list', 'compare', ' List '], ['restore', ' restore ', 'back'], 'files'],
			['anyagent_manage_attachments', ['list'], ['add', 'remove', 'copy'], 'other'],
			['anyagent_workflow_code', ['read', 'READ'], ['write', 'save'], 'other'],
		] as const) {
			looks.forEach(action => assert.strictEqual(of(name, { action }), 'nothing', `${name} ${action}`));
			changes.forEach(action => assert.strictEqual(of(name, { action }), what, `${name} ${action}`));
			assert.strictEqual(of(name), what, `${name} without an action`);
		}
	});

	test('the table of a ticket: only reading it, and SQL that only reads', () => {
		const table = (operation: string, more: object = {}) => of('anyagent_operate_ticket_table', { operation, ...more });
		assert.strictEqual(table('get_table'), 'nothing');
		// (load_from_sqlite writes the rows of the database into the ticket)
		for (const change of ['define_columns', 'insert_rows', 'update_rows', 'set_rows', 'delete_rows', 'clear_rows', 'bind_sqlite', 'save_to_sqlite', 'update_in_sqlite', 'load_from_sqlite', 'delete_from_sqlite', 'an operation that is new', '']) {
			assert.strictEqual(table(change), 'other', change);
		}
		for (const sql of ['SELECT * FROM jobs', 'with x as (select 1) select * from x', '-- all\nSELECT 1; PRAGMA table_info(jobs)', 'SELECT "a;b" FROM t']) {
			assert.strictEqual(table('sql_query', { sql_query: sql }), 'nothing', sql);
		}
		for (const sql of ['UPDATE jobs SET a = 1', 'SELECT 1; DELETE FROM jobs', 'CREATE TABLE t (a)', 'PRAGMA user_version = 3', 'WITH x AS (SELECT 1) INSERT INTO jobs SELECT * FROM x']) {
			assert.strictEqual(table('sql_query', { sql_query: sql }), 'other', sql);
		}
	});

	test('a component that is run directly: its settings say it', () => {
		const run = (type: string, config: object = {}) => of('anyagent_run_component', { type, config });
		const cases: readonly (readonly [string, object, 'files' | 'other' | 'nothing'])[] = [
			['shell', { shellScript: 'ls -la\ncat {file}' }, 'nothing'],
			['shell', { shellScript: 'npm run build' }, 'files'],
			['shell', { shellScript: '{command}' }, 'files'],
			['Shell', { shellScript: 'echo 1 > x' }, 'files'],
			['python', { pythonCode: 'print(open("a.txt").read())' }, 'nothing'],
			['python', { pythonCode: 'open("a.txt", "w").write("x")' }, 'files'],
			['python', { pythonCode: 'print(1)' }, 'files'],
			['git', { gitRepoPath: '/p' }, 'nothing'],
			['git', { gitRepoPath: '{repo}', gitCommand: 'status' }, 'nothing'],
			['git', { gitRepoPath: '/p', gitCommand: 'log', gitLogCount: 5 }, 'nothing'],
			['git', { gitRepoPath: '/p', gitCommand: 'diff', gitDiffTarget: 'HEAD~1 -- src' }, 'nothing'],
			['git', { gitRepoPath: '/p', gitCommand: 'diff', gitDiffTarget: '--output=patch.txt' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'branch' }, 'nothing'],
			['git', { gitRepoPath: '/p', gitCommand: 'branch', gitBranch: 'new' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'checkout', gitBranch: 'main' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'checkout', gitBranch: '{Branch name}' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'commit', gitMessage: 'x' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'push' }, 'files'],
			['git', { gitRemoteUrl: 'https://example.com/a.git', gitCommand: 'clone' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'custom', gitCustomArgs: 'show HEAD' }, 'nothing'],
			['git', { gitRepoPath: '/p', gitCommand: 'custom', gitCustomArgs: 'git stash' }, 'files'],
			['git', { gitRepoPath: '/p', gitCommand: 'custom', gitCustomArgs: '{what}' }, 'files'],
			['tts', { defaultContent: 'Hello' }, 'files'],
			['ssh', { sshHost: 'h', sshCommands: ['uptime', 'df -h'] }, 'nothing'],
			['ssh', { sshHost: 'h', sshCommands: ['uptime', 'systemctl restart x'] }, 'other'],
			['ssh', { sshHost: 'h', sshCommands: ['ls {folder}'] }, 'other'],
			['ssh', { sshHost: 'h', sshCommand: 'touch a' }, 'other'],
			['ssh', { sshHost: 'h', defaultContent: 'touch a' }, 'other'],
			['http_request', { httpUrl: 'https://example.com' }, 'nothing'],
			['http_request', { httpUrl: 'https://example.com', httpMethod: 'post' }, 'other'],
			['browser', {}, 'other'],
			['create_tickets', {}, 'other'],
			['run_tickets', {}, 'other'],
			['get_tickets', {}, 'nothing'],
			['prompt', {}, 'nothing'],
			// not run directly: the call is refused
			['parameters', {}, 'nothing'],
			['nothing like this', {}, 'nothing'],
		];
		for (const [type, config, expected] of cases) {
			assert.strictEqual(run(type, config), expected, `${type} ${JSON.stringify(config)}`);
		}
	});

	test('a tool nobody knows counts as a change, damaged arguments do no harm', () => {
		assert.strictEqual(of('some_new_tool'), 'other');
		assert.strictEqual(of(''), 'other');
		for (const args of [undefined, null, 'x', 3, [], ['command'], { command: 5 }, { command: null }, { command: '  ' }]) {
			assert.strictEqual(of('anyagent_run_command', args), 'nothing', JSON.stringify(args));
		}
		for (const args of [undefined, null, [], { type: 'shell' }, { type: 'shell', config: 'ls' }, { type: 7, config: [] }, { type: 'ssh', config: null }]) {
			assert.strictEqual(of('anyagent_run_component', args), 'nothing', JSON.stringify(args));
		}
		assert.strictEqual(of('anyagent_run_component', { type: 'ssh', config: { sshCommands: [null, 5] } }), 'other');
		assert.strictEqual(of('anyagent_operate_ticket_table', { operation: 'sql_query', sql_query: { a: 1 } }), 'other');
		assert.strictEqual(of('anyagent_write_file', undefined), 'files');
		assert.strictEqual(of('anyagent_get_ticket_data', 'x'), 'nothing');
	});
});
