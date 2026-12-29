/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { CARD_FOLDERS_WHERE, CARD_PERMISSIONS_WHERE, CARD_REFUSAL_ADVICE, IAccessRefusal, parseAccessRefusal, refusalResultFor } from '../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext, IPathRefusal, IResolvedPath, resolveAllowedPath } from '../../common/codingTools.js';
import { componentReadsFilesOnly, componentRunMissingPermission, componentRunProblem } from '../../common/componentTools.js';
import { buildPermissionRequest, centralSettingForPermission, grantFor, IPermissionAnswer, IPermissionRequest, nearestProjectFolder, runAskingPermission } from '../../common/permissionRequest.js';
import { parsePermissionHint, PERMISSION_HINT_SYSTEM_PROMPT } from '../../common/permissionHint.js';
import { smallestGuardGrant } from '../../common/aiAgentGuard.js';
import { DEFAULT_AI_AGENT_PERMISSIONS } from '../../common/aiAgentToolGroups.js';
import { centralModeOf } from '../../common/agentCentralSettings.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { askCardPermission, isRequestVisible, permissionRequests, renderPermissionRequest } from '../../browser/permissionRequests.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-202 (ANYAG-0873): reading files is on by default; a refused call asks the user (Allow once / Always allow / Don't
 * allow) and goes on; reading through Shell names "Read files", never "Run commands"; the smallest permission is named.
 */
suite('CI-202 read files by default, ask and go on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const refusal = (kind: 'folder' | 'permission', missing: string, label?: string): IAccessRefusal => ({ kind, missing, ...(label ? { label } : {}), whereToAdd: 'x', error: 'Refused: test' });

	test('defaults: Agent Central reads unless set off; a new AI Agent card has Read files; changes and commands stay off', () => {
		assert.deepStrictEqual([centralModeOf(undefined), centralModeOf('read'), centralModeOf('off'), centralModeOf('full'), centralModeOf('weird')], ['read', 'read', 'off', 'full', 'read']);
		assert.ok(DEFAULT_AI_AGENT_PERMISSIONS.includes('files.read'));
		assert.ok(!DEFAULT_AI_AGENT_PERMISSIONS.some(p => ['files.create', 'files.change', 'files.delete', 'commands.run'].includes(p)));
	});

	test('a Shell / Python run that only reads files needs "Read files", not "Run commands"', () => {
		assert.ok(componentReadsFilesOnly('shell', { shellScript: 'cat /Users/x/repos/jobs/prompt.md' }));
		assert.ok(componentReadsFilesOnly('shell', { shellScript: 'ls -la src && head -n 20 README.md | grep foo' }));
		assert.ok(componentReadsFilesOnly('shell', { shellScript: 'sed -n 1,40p a.txt' }));
		assert.ok(componentReadsFilesOnly('python', { pythonCode: 'print(open("/a/b.md").read())' }));
		assert.ok(!componentReadsFilesOnly('shell', { shellScript: 'cat a > b' }));
		assert.ok(!componentReadsFilesOnly('shell', { shellScript: 'npm test' }));
		assert.ok(!componentReadsFilesOnly('shell', { shellScript: 'sed -i s/a/b/ x' }));
		assert.ok(!componentReadsFilesOnly('shell', { shellScript: 'find . -delete' }));
		assert.ok(!componentReadsFilesOnly('python', { pythonCode: 'open("a","w").write("x")' }));
		assert.ok(!componentReadsFilesOnly('python', { pythonCode: 'import subprocess; open("a").read()' }));
		const cat = { shellScript: 'cat /tmp/p.md' };
		assert.strictEqual(componentRunMissingPermission('shell', cat, ['components.run']), 'files.read');
		assert.strictEqual(componentRunMissingPermission('shell', cat, ['components.run', 'files.read']), undefined);
		assert.strictEqual(componentRunMissingPermission('shell', { shellScript: 'make' }, ['components.run']), 'commands.run');
		const off = componentRunProblem('shell', cat, ['components.run'], 'Agent Central')!;
		assert.match(off, /Reading a file needs "Read files"/);
		assert.match(off, /Do not use Shell, Python or other components to read files/);
		assert.ok(!/"Run commands" is not allowed\./.test(off));
		assert.match(componentRunProblem('shell', cat, ['components.run', 'files.read'], 'Agent Central')!, /use anyagent_read_file/);
	});

	test('the permission hint names "Read files" for a goal that only reads a file', () => {
		assert.match(PERMISSION_HINT_SYSTEM_PROMPT, /reading, listing or searching files needs only files\.read, never commands\.run/);
		const hint = parsePermissionHint('{"needs":[{"permission":"commands.run","because":"read the prompt file /a/b.md"}],"reason":"x"}', ['files.read', 'commands.run']);
		assert.deepStrictEqual(typeof hint === 'string' ? hint : hint.needs.map(n => n.permission), ['files.read']);
		const build = parsePermissionHint('{"needs":[{"permission":"commands.run","because":"run the tests"}],"reason":"x"}', ['files.read', 'commands.run']);
		assert.deepStrictEqual(typeof build === 'string' ? build : build.needs.map(n => n.permission), ['commands.run']);
	});

	test('requests: the sentence, the exact call and the smallest Always allow per case', () => {
		const base = { id: 'r1', key: 'k', asker: 'central' as const, who: 'Agent Central' };
		const read = buildPermissionRequest({ ...base, refusal: refusal('permission', 'files.read', 'Read files'), tool: 'anyagent_read_file', args: { path: '/a/b.md' } });
		assert.strictEqual(read.sentence, 'Agent Central wants to read /a/b.md. This needs the permission "Read files".');
		assert.strictEqual(read.alwaysLabel, 'Always allow reading files');
		assert.match(read.args, /"path": "\/a\/b\.md"/);
		assert.strictEqual(read.offerAll, false, 'CI-216: Allow all is in Settings');
		const folder = buildPermissionRequest({ ...base, refusal: refusal('folder', '/repo/docs'), tool: 'anyagent_read_file', args: { path: '/repo/docs/p.md' }, folder: '/repo' });
		assert.strictEqual(folder.alwaysLabel, 'Always allow looking at files in /repo');
		assert.match(folder.sentence, /needs the folder \/repo\.$/);
		const write = buildPermissionRequest({ ...base, refusal: refusal('permission', 'files.change', 'Change files'), tool: 'anyagent_write_file', args: { path: 'a.ts' } });
		assert.strictEqual(write.alwaysLabel, 'Always allow changing files');
		// C1: one action at a time (writing does not turn on commands)
		assert.deepStrictEqual(centralSettingForPermission('files.change'), { key: 'alsoAllowed', value: 'files.change' });
		assert.deepStrictEqual(centralSettingForPermission('files.read'), { key: 'filesAndCommands', value: 'read' });
		const card = buildPermissionRequest({ ...base, asker: 'card', who: 'AI Agent "Reader"', refusal: refusal('permission', 'commands.run', 'Run commands'), tool: 'anyagent_run_command', args: { command: 'npm test' } });
		assert.strictEqual(card.alwaysTitle, 'Tick "Run commands" on this card');
		assert.strictEqual(card.offerAll, false);
	});

	test('the folder offered: the git project root, never the home folder', async () => {
		const git = new Set(['/Users/u/repos/jobs']);
		assert.strictEqual(await nearestProjectFolder('/Users/u/repos/jobs/any/docs', async d => git.has(d), '/Users/u'), '/Users/u/repos/jobs');
		assert.strictEqual(await nearestProjectFolder('/Users/u/notes', async () => false, '/Users/u'), '/Users/u/notes');
		assert.strictEqual(await nearestProjectFolder('/Users/u/notes', async d => d === '/Users/u', '/Users/u'), '/Users/u/notes');
	});

	test('Allow once runs the same call with the grant; a read-only Shell run also gets commands for that call', () => {
		const ctx = { permissions: ['components.run'], allowedFolders: ['/ws'] };
		assert.deepStrictEqual(grantFor(ctx, { kind: 'folder', missing: '/x', tool: 'anyagent_read_file' }, {}).allowedFolders, ['/ws', '/x']);
		assert.deepStrictEqual(grantFor(ctx, { kind: 'permission', missing: 'files.read', tool: 'anyagent_run_component' }, { type: 'shell', config: { shellScript: 'cat /a' } }).permissions, ['components.run', 'files.read', 'commands.run']);
		assert.deepStrictEqual(grantFor(ctx, { kind: 'permission', missing: 'files.read', tool: 'anyagent_run_component' }, { type: 'shell', config: { shellScript: 'rm -rf /' } }).permissions, ['components.run', 'files.read']);
	});

	async function asking(answers: IPermissionAnswer[], needs: (c: { permissions: readonly string[]; allowedFolders: readonly string[] }) => IAccessRefusal | undefined) {
		const asked: IPermissionRequest[] = [];
		const persisted: string[] = [];
		let runs = 0;
		const result = await runAskingPermission({
			tool: 'anyagent_read_file', args: { path: '/out/p.md' },
			context: () => ({ permissions: [] as string[], allowedFolders: ['/ws'] }),
			run: async c => {
				runs++;
				const r = needs(c);
				return r ? { text: refusalResultFor({ whereToAdd: 'x' }, r), isError: true } : { text: '{"success": true, "content": "hi"}', isError: false };
			},
			parse: parseAccessRefusal,
			request: async r => buildPermissionRequest({ id: `r${asked.length}`, key: 'k', asker: 'card', who: 'AI Agent "R"', refusal: r, tool: 'anyagent_read_file', args: { path: '/out/p.md' } }),
			ask: async r => { asked.push(r); return answers.shift() ?? { answer: 'deny' }; },
			persist: async r => { persisted.push(r.missing); }
		});
		return { result, asked, persisted, runs };
	}
	const needsBoth = (c: { permissions: readonly string[]; allowedFolders: readonly string[] }) => !c.permissions.includes('files.read') ? refusal('permission', 'files.read', 'Read files') : !c.allowedFolders.includes('/out') ? refusal('folder', '/out') : undefined;

	test('ask and go on: once, then a folder, then the same call runs; always persists; don\'t allow goes on without it', async () => {
		const once = await asking([{ answer: 'once' }, { answer: 'always' }], needsBoth);
		assert.deepStrictEqual([once.result.isError, once.asked.map(r => r.missing), once.persisted, once.runs], [false, ['files.read', '/out'], ['/out'], 3]);
		const deny = await asking([{ answer: 'deny' }], needsBoth);
		const d = JSON.parse(deny.result.text);
		assert.strictEqual(d.user_answer, 'not allowed');
		assert.match(d.what_to_do, /Go on with the rest of the task without it\. Do not try it another way/);
		assert.strictEqual(d.refused, undefined, 'not an access refusal: the run is not ended for it');
		const cancelled = await asking([{ answer: 'cancelled' }], needsBoth);
		assert.match(JSON.parse(cancelled.result.text).error, /stopped while it waited/);
	});

	test('the request registry: a click answers once; Stop answers "cancelled"', async () => {
		const r = buildPermissionRequest({ id: 'reg-1', key: 'k-reg', asker: 'central', who: 'Agent Central', refusal: refusal('permission', 'files.read', 'Read files'), tool: 'anyagent_read_file', args: { path: '/a' } });
		const p = permissionRequests.ask(r, CancellationToken.None);
		assert.strictEqual(permissionRequests.waitingFor('k-reg')?.id, 'reg-1');
		assert.ok(permissionRequests.answer('reg-1', { answer: 'once' }));
		assert.ok(!permissionRequests.answer('reg-1', { answer: 'deny' }));
		assert.deepStrictEqual(await p, { answer: 'once' });
		const cts = new CancellationTokenSource();
		const p2 = permissionRequests.ask({ ...r, id: 'reg-2' }, cts.token);
		cts.cancel();
		assert.deepStrictEqual(await p2, { answer: 'cancelled' });
		cts.dispose();
	});

	test('the request view: sentence, the call, Allow once / Always allow / Don\'t allow (CI-216: "Allow all" is in Settings now)', () => {
		const host = document.createElement('div');
		const r = buildPermissionRequest({ id: 'v1', key: 'k', asker: 'central', who: 'Agent Central', refusal: refusal('folder', '/repo'), tool: 'anyagent_read_file', args: { path: '/repo/a.md' } });
		const got: IPermissionAnswer[] = [];
		const box = renderPermissionRequest(host, r, a => got.push(a));
		const buttons = Array.from(box.querySelectorAll<HTMLButtonElement>('.anyagent-permission-request-buttons button'));
		assert.deepStrictEqual(buttons.map(b => b.textContent), ['Allow once', 'Always allow', 'Don\'t allow']);
		assert.match(box.getElementsByClassName('anyagent-permission-request-covers')[0].textContent ?? '', /\/repo/, 'UI-210: what it covers is under the buttons');
		assert.match(box.textContent ?? '', /Agent Central asks for your permission[\s\S]*Wants to look at a file[\s\S]*Look at\/repo\/a\.md/);
		assert.match(box.textContent ?? '', /outside this project/, 'CI-216: a read outside the project says so');
		buttons[1].click();
		assert.deepStrictEqual(got, [{ answer: 'always' }]);
		buttons[0].click();
		assert.strictEqual(got.length, 1, 'answered once only');
		assert.ok(buttons.every(b => b.disabled));
	});

	test('card request: the notification only when the request is not in view; it stays until an answer closes it', async () => {
		const r = buildPermissionRequest({ id: 'n1', key: 'k-n', asker: 'card', who: 'AI Agent "R"', refusal: refusal('folder', '/repo'), tool: 'anyagent_read_file', args: { path: '/repo/a.md' } });
		const host = document.createElement('div');
		renderPermissionRequest(host, r, () => { });
		assert.strictEqual(isRequestVisible('n1'), false, 'not in the document');
		document.body.appendChild(host);
		assert.strictEqual(isRequestVisible('n1'), true, 'shown');
		host.remove();
		const shown: string[] = [];
		let closed = 0;
		const notifications = { prompt: (_s: unknown, message: string) => { shown.push(message); return { close: () => { closed++; }, onDidClose: () => ({ dispose: () => { } }) }; } } as unknown as INotificationService;
		const p = askCardPermission(notifications, r, CancellationToken.None, 20);
		await new Promise(res => setTimeout(res, 120));
		assert.strictEqual(shown.length, 1, 'shown once while nobody sees the card');
		assert.match(shown[0], /The run waits for your answer/);
		// CI-231: the card comes into view: the notification is not pulled away (it stays in the bell until answered)
		document.body.appendChild(host);
		renderPermissionRequest(host, r, () => { });
		await new Promise(res => setTimeout(res, 120));
		assert.strictEqual(closed, 0, 'not closed when the card is seen');
		host.remove();
		permissionRequests.answer('n1', { answer: 'once' });
		assert.deepStrictEqual(await p, { answer: 'once' });
		assert.strictEqual(closed, 1, 'answered: the notification is closed');
	});

	test('CI-308: with another program in front the system tells it once; a click stops the countdown, an answer takes it away', async () => {
		const has = Object.getOwnPropertyDescriptor(document, 'hasFocus');
		let front = false;
		Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => front });
		try {
			const notifications = { prompt: () => ({ close: () => { }, updateMessage: () => { }, updateActions: () => { }, onDidClose: () => ({ dispose: () => { } }) }) } as unknown as INotificationService;
			const told: { title: string; silent?: boolean }[] = [];
			let gone = 0, focused = 0;
			let click: (r: { supported: boolean; clicked: boolean }) => void = () => { };
			const host = {
				showToast: (o: { title: string; silent?: boolean }, t: CancellationToken) => { told.push(o); const l = t.onCancellationRequested(() => { gone++; l.dispose(); }); return new Promise<{ supported: boolean; clicked: boolean }>(res => click = res); },
				focus: async () => { focused++; }
			};
			const ask = (id: string) => askCardPermission(notifications, { ...buildPermissionRequest({ id, key: id, asker: 'card', who: 'AI Agent "R"', refusal: refusal('folder', '/repo'), tool: 'anyagent_read_file', args: { path: '/repo/a.md' } }), autoAnswerMs: 5000 }, CancellationToken.None, 20, host);
			const wait = () => new Promise(res => setTimeout(res, 100));

			const first = ask('s1');
			await wait();
			assert.strictEqual(told.length, 1, 'once, however often it is looked at');
			assert.strictEqual(told[0].silent, false, 'with the sound of the system');
			assert.strictEqual(permissionRequests.isCounting('s1'), true);
			click({ supported: true, clicked: true });
			await wait();
			assert.strictEqual(permissionRequests.isCounting('s1'), false, 'the click stops the countdown');
			assert.strictEqual(focused, 1);
			assert.strictEqual(permissionRequests.isWaiting('s1'), true, 'a click on it allows nothing');
			permissionRequests.answer('s1', { answer: 'deny' });
			await first;
			await wait();
			assert.strictEqual(gone, 1, 'answered: taken away');

			front = true;
			const second = ask('s2');
			await wait();
			assert.strictEqual(told.length, 1, 'AnyAgent is in front: nothing from the system');
			permissionRequests.answer('s2', { answer: 'deny' });
			await second;
		} finally {
			has ? Object.defineProperty(document, 'hasFocus', has) : delete (document as unknown as { hasFocus?: unknown }).hasFocus;
		}
	});

	test('the card guard names the smallest grant from the arguments (Change templates for an existing template; scope)', async () => {
		const ctx = { permissions: ['templates.read'] as never[], scope: 'ticket' as const, cardLabel: 'A', workspaceCode: 'SYN', workspaceFolder: '/ws', chainTicketIds: [], resolveTicketFolder: async () => undefined, templateExists: async () => true };
		assert.deepStrictEqual(await smallestGuardGrant(ctx, 'anyagent_generate_custom_module', { module_id: 'm' }), { kind: 'permission', permission: 'templates.change' });
		assert.deepStrictEqual(await smallestGuardGrant({ ...ctx, templateExists: async () => false }, 'anyagent_generate_custom_module', { module_id: 'm' }), { kind: 'permission', permission: 'templates.create' });
	});

	// ---- the AI Agent card: a refused read asks, Allow once runs it, the run finishes ----
	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }),
		getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {} } } });
	const files = new Set(['/ws', '/ws/a.txt', '/elsewhere', '/elsewhere/data.csv']);

	async function card(replies: ScriptedReply[], answer: IPermissionAnswer, config: IAiAgentConfig = {}) {
		const transport = new FakeLlmTransport(replies);
		let context: ICodingToolContext = { allowedFolders: ['/ws'], permissions: ['tickets.read', 'files.read'], who: 'this AI Agent', whereToAdd: CARD_FOLDERS_WHERE, whereToAddPermission: () => CARD_PERMISSIONS_WHERE, refusalAdvice: CARD_REFUSAL_ADVICE };
		const asked: IPermissionRequest[] = [];
		const grants: IPermissionRequest[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials, transport,
			tools: { getTool: id => toolData(id), invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: '{"success": true}' }] }) },
			coding: {
				get context() { return context; },
				run: async (_toolId, args, _t, ctx) => {
					const c = ctx ?? context;
					const g = await resolveAllowedPath(posix, c, args.path, async p => files.has(p) ? p : undefined);
					const refused = g as IPathRefusal;
					if (typeof refused.error === 'string') {
						return { text: refused.refusal ? refusalResultFor(c, refused.refusal, { allowed_folders: c.allowedFolders }) : JSON.stringify({ success: false, error: refused.error }), isError: true };
					}
					return { text: JSON.stringify({ success: true, path: (g as IResolvedPath).real, content: '1: a,b' }), isError: false };
				}
			},
			askPermission: async r => { asked.push(r); return answer; },
			persistGrant: r => { grants.push(r); context = { ...context, allowedFolders: [...context.allowedFolders, r.missing] }; },
			resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: ['tickets.read', 'files.read'], agentFolders: [], ...config }),
			cardLabel: 'Reader', cardKey: `workflow:run#n#agent-${Math.random()}`, workspace: { folder: '/ws', code: 'SYN' },
			goal: 'Read /elsewhere/data.csv and summarize it.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None
		});
		return { record, transport, asked, grants };
	}
	const read = (path: string) => ({ tools: [{ name: 'anyagent_read_file', args: { path } }] });
	const lastToolResult = (t: FakeLlmTransport) => (t.requests[t.requests.length - 1].body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content).pop()!;

	test('card: a read outside its folders asks; Allow once runs the same call and the run finishes', async () => {
		const { record, transport, asked, grants } = await card([read('/elsewhere/data.csv'), { text: 'Summary: a,b' }], { answer: 'once' });
		assert.strictEqual(record.stopReason, 'done');
		assert.strictEqual(record.output, 'Summary: a,b');
		assert.deepStrictEqual([asked.length, asked[0].kind, asked[0].missing, grants.length], [1, 'folder', '/elsewhere', 0]);
		assert.strictEqual(JSON.parse(lastToolResult(transport)).success, true);
		assert.ok(record.trace.some(t => t.kind === 'notice' && /Permission: Read \/elsewhere\/data\.csv \(needs the folder \/elsewhere\): Allowed once by you\./.test(t.text || '')));
	});

	test('card: Always allow adds the folder on the card; Don\'t allow goes on and the run ends without the file', async () => {
		const always = await card([read('/elsewhere/data.csv'), read('/elsewhere/data.csv'), { text: 'done' }], { answer: 'always' });
		assert.deepStrictEqual([always.record.stopReason, always.asked.length, always.grants.map(g => g.missing)], ['done', 1, ['/elsewhere']]);
		const deny = await card([read('/elsewhere/data.csv'), { text: 'I could not read the file: the user did not allow it.' }], { answer: 'deny' });
		assert.strictEqual(deny.record.stopReason, 'done');
		assert.ok(!deny.record.goalNotReached);
		assert.strictEqual(JSON.parse(lastToolResult(deny.transport)).user_answer, 'not allowed');
	});
});
