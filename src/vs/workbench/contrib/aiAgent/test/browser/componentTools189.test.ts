/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AGENT_CENTRAL_TOOL_IDS } from '../../../centeredChat/common/agentCentralTools.js';
import { buildFreestyleCards, isFreestyleCardsError } from '../../../customModules/common/freestyleCards.js';
import { AGENT_TOOLS, CARD_ONLY_TOOLS, CENTRAL_ONLY_TOOLS } from '../../common/agentToolRegistry.js';
import { AI_AGENT_GRID_ROWS, AI_AGENT_PERMISSIONS, allowedToolIds, permissionAt } from '../../common/aiAgentToolGroups.js';
import { ICodingToolContext, resolveAllowedPath } from '../../common/codingTools.js';
import { AGENT_WORK_GUIDE, componentRunPolicy, componentRunProblem } from '../../common/componentTools.js';
import { componentSpec, IComponentRunRequest, listComponents, runComponent, setComponentRunHost } from '../../browser/componentToolsRun.js';

/*
 * CI-189: one tool list for the AI Agent card and Agent Central (parity), components as tools (which run directly and
 * what each needs, SSH and web gating, folders), Freestyle tickets with cards, the shared guide.
 */
suite('CI-189 components as tools, one tool list', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	test('parity: every tool is declared once; the card can get every tool Central has, and Central every card tool', () => {
		const ids = AGENT_TOOLS.map(t => t.id);
		assert.strictEqual(new Set(ids).size, ids.length, 'a tool is declared twice');
		const cardTools = new Set(AI_AGENT_PERMISSIONS.flatMap(p => p.tools));
		const centralOnly = new Set(CENTRAL_ONLY_TOOLS.map(t => t.id));
		const cardOnly = new Set(CARD_ONLY_TOOLS.map(t => t.id));
		const missingOnCard = AGENT_CENTRAL_TOOL_IDS.filter(id => !cardTools.has(id) && !centralOnly.has(id));
		const missingInCentral = [...cardTools].filter(id => !AGENT_CENTRAL_TOOL_IDS.includes(id) && !cardOnly.has(id));
		assert.deepStrictEqual(missingOnCard, [], 'tools Agent Central has but no AI Agent card permission gives');
		assert.deepStrictEqual(missingInCentral, [], 'tools an AI Agent card has but Agent Central has not');
		for (const t of [...CENTRAL_ONLY_TOOLS, ...CARD_ONLY_TOOLS]) {
			assert.ok(t.reason.trim().length > 10, `${t.id} needs a reason`);
		}
		for (const id of ['anyagent_get_workflow', 'anyagent_get_workflow_context', 'anyagent_get_workflow_state', 'anyagent_read_run_log', 'anyagent_memory_list', 'anyagent_memory_read', 'anyagent_memory_write', 'anyagent_search_chat_history', 'anyagent_run_component']) {
			assert.ok(cardTools.has(id), `${id} is available to a card`);
		}
		assert.deepStrictEqual([...allowedToolIds(['memory.read'])].sort(), ['anyagent_memory_list', 'anyagent_memory_read', 'anyagent_search_chat_history']);
		assert.deepStrictEqual([...allowedToolIds(['components.run'])].sort(), ['anyagent_get_component_spec', 'anyagent_list_components', 'anyagent_run_component', 'anyagent_validate_component_config']);
		// CI-202: Read tickets also gives anyagent_run_component (for the read-only components)
		assert.ok(allowedToolIds(['tickets.read']).has('anyagent_run_component'));
	});

	test('grid rows: Memory (Read, Change), Components (Run), Remote computers (SSH), Web requests, MCP tools (CI-310)', () => {
		assert.deepStrictEqual(AI_AGENT_GRID_ROWS.map(r => r.label), ['Tickets', 'Templates', 'Files', 'Commands', 'Memory', 'Components', 'Remote computers (SSH)', 'Web requests', 'MCP tools', 'Web pages']);
		assert.strictEqual(permissionAt('memory', 'read')?.id, 'memory.read');
		assert.strictEqual(permissionAt('memory', 'change')?.id, 'memory.change');
		assert.strictEqual(permissionAt('components', 'run')?.id, 'components.run');
		assert.strictEqual(permissionAt('ssh', 'run')?.id, 'ssh.run');
		assert.strictEqual(permissionAt('web', 'run')?.id, 'web.request');
		assert.strictEqual(permissionAt('components', 'read'), undefined);
	});

	test('which components run directly and what they need; SSH and web gating', () => {
		assert.deepStrictEqual(componentRunPolicy('shell'), { runnable: true, needs: ['commands.run'], folderKeys: ['shellCwd'] });
		assert.strictEqual(componentRunPolicy('textarea').runnable, false);
		assert.strictEqual(componentRunPolicy('ai_agent').runnable, false);
		assert.strictEqual(componentRunPolicy('button_group').runnable, false);
		const base = ['components.run'];
		assert.match(componentRunProblem('ssh', { sshHost: 'h' }, [...base, 'commands.run'], 'this AI Agent')!, /"Remote computers \(SSH\)" is not allowed/);
		assert.strictEqual(componentRunProblem('ssh', { sshHost: 'h' }, [...base, 'ssh.run'], 'this AI Agent'), undefined);
		assert.strictEqual(componentRunProblem('http_request', { httpMethod: 'GET' }, base, 'x'), undefined);
		assert.match(componentRunProblem('http_request', { httpMethod: 'POST' }, base, 'x')!, /POST request can change things.*"Web requests"/);
		assert.strictEqual(componentRunProblem('http_request', { httpMethod: 'POST' }, [...base, 'web.request'], 'x'), undefined);
		assert.match(componentRunProblem('browser', {}, base, 'x')!, /"Web requests"/);
		assert.match(componentRunProblem('shell', {}, base, 'x')!, /"Run commands" is not allowed/);
		// CI-202: read-only components (AI Prompt, HTTP GET, Get Ticket(s) / Outputs) need no "Run components"
		assert.strictEqual(componentRunProblem('prompt', {}, [], 'x'), undefined);
		assert.strictEqual(componentRunProblem('http_request', { httpMethod: 'GET' }, [], 'x'), undefined);
		assert.match(componentRunProblem('get_tickets', {}, [], 'x')!, /"Read tickets" is not allowed/);
		assert.strictEqual(componentRunProblem('get_tickets', {}, ['tickets.read'], 'x'), undefined);
		assert.match(componentRunProblem('tts', {}, [], 'x')!, /"Run components" is not allowed/);
		assert.match(componentRunProblem('textarea', {}, base, 'x')!, /cannot run directly: it is an input field/);
		assert.match(componentRunProblem('nope', {}, base, 'x')!, /not a component type/);
	});

	test('list and spec come from the component registry', () => {
		const list = JSON.parse(listComponents(['components.run']).text);
		const shell = list.components.find((c: { type: string }) => c.type === 'shell');
		assert.strictEqual(shell.run_directly, 'needs components.run + commands.run');
		assert.strictEqual(list.components.find((c: { type: string }) => c.type === 'http_request').run_directly, 'yes');
		assert.match(list.components.find((c: { type: string }) => c.type === 'textarea').run_directly, /^no: /);
		const spec = JSON.parse(componentSpec('shell').text);
		assert.ok(spec.settings.some((p: { name: string }) => p.name === 'shellScript'));
		assert.ok(!spec.settings.some((p: { name: string }) => p.name === 'shellConfirmedHash'), 'state props are not settings');
		assert.ok(spec.outputs.length > 0);
		assert.strictEqual(JSON.parse(componentSpec('nope').text).success, false);
	});

	test('run_component: permissions, folders inside the allowed folders, then the runtime', async () => {
		const exists = new Set(['/proj', '/proj/sub', '/outside']);
		const realpath = async (p: string) => exists.has(p) ? p : undefined;
		const ctx = (permissions: string[]): ICodingToolContext => ({ allowedFolders: ['/proj'], permissions, who: 'this AI Agent', whereToAdd: 'the card' });
		const guard = (c: ICodingToolContext) => (raw: unknown, what: string) => resolveAllowedPath(posix, c, raw, realpath, what);
		const seen: IComponentRunRequest[] = [];
		store.add(setComponentRunHost({ runComponent: async r => { seen.push(r); return { status: 'success', output: 'ran', durationMs: 3, log: 'ok' }; } }));
		const run = (args: Record<string, unknown>, perms: string[]) => { const c = ctx(perms); return runComponent(args, c, guard(c), CancellationToken.None); };
		const err = async (args: Record<string, unknown>, perms: string[]) => String(JSON.parse((await run(args, perms)).text).error);
		assert.match(await err({ type: 'shell', config: { shellScript: 'npm test' } }, ['components.run']), /"Run commands" is not allowed/);
		// CI-202: a Shell run that only reads files is missing "Read files", not "Run commands"
		const readOnly = JSON.parse((await run({ type: 'shell', config: { shellScript: 'ls' } }, ['components.run'])).text);
		assert.deepStrictEqual([readOnly.missing_permission, /Read files/.test(readOnly.error), /Run commands" is not allowed/.test(readOnly.error)], ['files.read', true, false]);
		assert.match(await err({ type: 'shell', config: { shellScript: 'ls', shellCwd: '/outside' } }, ['components.run', 'commands.run']), /outside the folders this AI Agent may use/);
		const ok = await run({ type: 'shell', config: { shellScript: 'ls', shellCwd: 'sub' }, inputs: { n: 1 } }, ['components.run', 'commands.run']);
		assert.strictEqual(JSON.parse(ok.text).success, true);
		assert.deepStrictEqual(ok.ran, { type: 'shell', label: 'Shell', status: 'success', durationMs: 3 });
		assert.deepStrictEqual([seen[0].config.shellCwd, seen[0].workDir, seen[0].inputs], ['/proj/sub', '/proj', { n: 1 }]);
		assert.match(await err({ type: 'shell', config: { shellScript: 'ls', nope: 1 } }, ['components.run', 'commands.run']), /settings are not valid/);
		assert.match(await err({ type: 'ssh', config: { sshHost: 'h', sshCommands: ['ls'] } }, ['components.run']), /Remote computers \(SSH\)/);
		assert.strictEqual(seen.length, 1, 'refused runs never reach the runtime');
	});

	test('AI-84: who may run commands is told at once to run its own code as a command; nobody is asked for "Run components"', async () => {
		const seen: IComponentRunRequest[] = [];
		store.add(setComponentRunHost({ runComponent: async r => { seen.push(r); return { status: 'success', output: 'ran', durationMs: 3 }; } }));
		const run = async (type: string, config: Record<string, unknown>, permissions: string[]) => {
			const c: ICodingToolContext = { allowedFolders: ['/proj'], permissions, who: 'This AI Agent', whereToAdd: 'the card' };
			const r = JSON.parse((await runComponent({ type, config }, c, (raw, what) => resolveAllowedPath(posix, c, raw, async p => p, what), CancellationToken.None)).text);
			return [r.missing_permission, r.success, r.error];
		};
		const python = { pythonCode: 'import json\nprint(json.load(open("facts.json"))["a"])' };
		const card = ['files.read', 'files.change', 'commands.run', 'tickets.read'];
		assert.deepStrictEqual(await run('python', python, card), [undefined, false, 'Not run yet: run this code with anyagent_run_command (python3 - <<\'EOF\' ... EOF). This AI Agent may run commands, so no other permission is needed and nobody has to be asked.']);
		assert.deepStrictEqual(await run('shell', { shellScript: 'npm test' }, card), [undefined, false, 'Not run yet: run this code with anyagent_run_command. This AI Agent may run commands, so no other permission is needed and nobody has to be asked.']);
		// (without "Run commands", and for what is no code of its own, it is a missing permission as before)
		assert.deepStrictEqual((await Promise.all([run('python', python, ['tickets.read']), run('ssh', { sshHost: 'h', sshCommands: ['ls'] }, card), run('git', { gitOperation: 'status' }, card), run('tts', {}, card)])).map(r => r[0]), ['components.run', 'components.run', 'components.run', 'components.run']);
		assert.deepStrictEqual([seen.length, (await run('python', python, [...card, 'components.run']))[1], seen.length], [0, true, 1]);
	});

	test('Stop: the token of the call reaches the runtime, which stops only that component', async () => {
		const cts = store.add(new CancellationTokenSource());
		let seenToken: CancellationToken | undefined;
		let resolveRun: (r: { status: 'failed'; error: string; durationMs: number }) => void = () => { };
		store.add(setComponentRunHost({
			runComponent: r => {
				seenToken = r.token;
				return new Promise(resolve => { resolveRun = resolve; store.add(r.token.onCancellationRequested(() => resolve({ status: 'failed', error: 'Stopped by the user', durationMs: 5 }))); });
			}
		}));
		const c: ICodingToolContext = { allowedFolders: ['/proj'], permissions: ['components.run', 'commands.run'], who: 'this AI Agent', whereToAdd: 'the card' };
		const running = runComponent({ type: 'shell', config: { shellScript: 'sleep 60' } }, c, (raw, what) => resolveAllowedPath(posix, c, raw, async p => p === '/proj' ? p : undefined, what), cts.token);
		await new Promise(r => setTimeout(r, 0));
		assert.strictEqual(seenToken, cts.token, 'the call\'s own token is given to the runtime');
		cts.cancel();
		const out = JSON.parse((await running).text);
		assert.deepStrictEqual([out.success, out.status, out.error], [false, 'failed', 'Stopped by the user']);
		resolveRun({ status: 'failed', error: 'late', durationMs: 1 });
	});

	test('Freestyle tickets with cards: checked, ids unique, variable names', () => {
		const r = buildFreestyleCards([
			{ type: 'shell', title: 'Count', settings: { shellScript: 'wc -l a.txt' }, variable_name: 'count' },
			{ type: 'python', title: 'Count', settings: { pythonCode: 'OUTPUT = 1' } }
		]);
		assert.ok(!isFreestyleCardsError(r));
		if (!isFreestyleCardsError(r)) {
			assert.deepStrictEqual(r.fields.map(f => [f.id, f.label, f.type, f.outputVariableName]), [['count', 'Count', 'shell', 'count'], ['count_2', 'Count', 'python', undefined]]);
		}
		assert.match((buildFreestyleCards([{ type: 'warp_drive' }]) as { error: string }).error, /unknown component type 'warp_drive'/);
		assert.match((buildFreestyleCards([{ type: 'shell', settings: { notASetting: 1 } }]) as { error: string }).error, /card 1/);
		assert.match((buildFreestyleCards('x') as { error: string }).error, /must be a list/);
	});

	test('the shared guide is short and names the three ways', () => {
		// CI-218: + the flow rule (a flow / process is a Workflow ticket), once in the always-sent text
		assert.ok(AGENT_WORK_GUIDE.length < 1250, `${AGENT_WORK_GUIDE.length}`);
		assert.match(AGENT_WORK_GUIDE, /anyagent_run_component/);
		assert.match(AGENT_WORK_GUIDE, /Freestyle ticket/);
		assert.match(AGENT_WORK_GUIDE, /create a Workflow ticket \(anyagent_create_ticket, ticket_type "workflow"\)/);
		assert.match(AGENT_WORK_GUIDE, /never as Freestyle cards or a chain of linked ordinary tickets/);
	});
});
