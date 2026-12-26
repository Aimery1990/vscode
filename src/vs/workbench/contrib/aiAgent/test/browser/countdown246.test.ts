/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { effectiveAiAgentConfig, failedAiAgentRunRecord, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../common/aiAgentConfig.js';
import { formatAiAgentLog, formatAiAgentStep } from '../../common/aiAgentOutput.js';
import { INotRun } from '../../common/notRun.js';
import { resultSentence } from '../../common/intentPlan.js';
import { buildOnceRequest, buildPermissionRequest, buildProjectRequest, buildProtectedRequest, buildRiskRequest, buildWaitRequest, countsDown, IPermissionAnswer, IPermissionRequest, PAUSED_TEXT, permissionNoteText, runAskingPermission } from '../../common/permissionRequest.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService, requestForAsk } from '../../browser/codingToolsService.js';
import { askCardPermission, permissionRequests, renderPermissionRequest } from '../../browser/permissionRequests.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { renderAiAgentRunView } from '../../../customModules/browser/aiAgentComponentView.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-246 (ANYAG-1015): a card about protected items can be paused; a protected location nobody answers is not run (and
 * nothing is allowed); no other request ends by itself; a repeated read is "Skipped", not "Not allowed".
 */
suite('CI-246 countdown, pause, no answer, skipped reads', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		permissionRequests.all().forEach(r => permissionRequests.answer(r.id, { answer: 'cancelled' }));
		document.querySelectorAll('.t246').forEach(e => e.remove());
		resetCurrentAnyAgentAccountForTests();
	});

	const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
	const outputFor: (script: string) => string = () => 'ok\n';
	const host = () => {
		const h = document.body.appendChild(document.createElement('div'));
		h.className = 't246';
		return h;
	};

	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const write = (path: string, text: string) => files.writeFile(URI.file(path), VSBuffer.fromString(text));
		await write('/p/.git/HEAD', 'ref: refs/heads/main\n');
		await write('/p/README.md', '# P\n');
		await write('/p/src/a.ts', 'export const a = 1;\n');
		await write('/p/Vault/plan.txt', 'MARK-PRIV-217\n');
		await write('/p/.env', 'APP_MODE_217\n');
		await write('/p/sub/n.md', 'n\n');
		await write('/home/u/Library/Keychains/login.keychain-db', 'x');
		const storage = s.add(new TestStorageService());
		const secrets = new TestSecretStorageService();
		const config = new TestConfigurationService();
		const identity = s.add(new Emitter<IAnyAgentIdentityChange>());
		const ran: IShellExecRequest[] = [];
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, storage);
		inst.stub(ISecretStorageService, secrets);
		inst.stub(IConfigurationService, config);
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, {
			execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => { ran.push(req); return { exitCode: 0, stdout: outputFor(req.script), stderr: '', durationMs: 1, timedOut: false }; },
			cancel: async () => { }
		} as unknown as ILocalGitService);
		const svc = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, svc);
		const coding = inst.createInstance(CodingToolsService);
		return { files, write, storage, secrets, config, identity, ran, svc, coding };
	}

	const wait = (id: string, waitMs: number) => buildWaitRequest({ id, key: 'k', asker: 'card', who: 'A', tool: 'anyagent_run_command', args: { command: 'grep -rn foo .' }, entries: ['e1'], waitMs });
	const prot = (id: string, waitMs?: number) => buildProtectedRequest({ id, key: 'k', asker: 'card', who: 'A', tool: 'anyagent_read_file', args: { path: '/p/.env' }, hit: { entry: 'builtin:env', path: '/p/.env' }, neutralFolder: '/p', waitMs });
	const draw = (r: IPermissionRequest) => renderPermissionRequest(host(), r, a => permissionRequests.answer(r.id, a));
	const line = (box: HTMLElement) => (box.querySelector('.anyagent-permission-request-countdown') ?? box.querySelector('.anyagent-permission-request-sentence'))!.textContent;
	const pauseOf = (box: HTMLElement) => box.querySelector('.anyagent-permission-pause') as HTMLButtonElement;

	test('Pause, a click on the card, or Tab into it stop the countdown; it then waits with no limit, in every view and after a redraw', async () => {
		const ways: [string, (box: HTMLElement) => void][] = [
			['button', box => pauseOf(box).click()],
			['click', box => (box.querySelector('.anyagent-permission-request-title') as HTMLElement).click()],
			['tab', box => box.querySelector('button')!.dispatchEvent(new KeyboardEvent('keyup', { key: 'Tab', bubbles: true }))]
		];
		for (const [way, act] of ways) {
			for (const r of [wait(`w-${way}`, 400), prot(`p-${way}`, 400)]) {
				let got: IPermissionAnswer | undefined;
				void permissionRequests.ask(r, CancellationToken.None).then(a => got = a);
				const box = draw(r);
				const other = draw(r);
				assert.match(line(box)!, r.kind === 'wait' ? /^Running in 1 s with them left out\.$/ : /^Not run in 1 s if you do not answer; the AI goes on without it\.$/);
				assert.strictEqual(pauseOf(box).textContent, 'Pause');
				act(box);
				assert.strictEqual(line(box), PAUSED_TEXT);
				assert.strictEqual(pauseOf(box).style.display, 'none');
				await sleep(600);
				assert.strictEqual(got, undefined, `${way} ${r.kind}: no time limit after a pause`);
				assert.strictEqual(line(other), PAUSED_TEXT, 'the other view shows it too');
				box.remove();
				assert.strictEqual(line(draw(r)), PAUSED_TEXT, 'a redraw keeps it paused');
				permissionRequests.answer(r.id, { answer: 'deny' });
			}
		}
	});

	test('a redraw or a focus set by code does not pause', async () => {
		const r = prot('f1', 60_000);
		void permissionRequests.ask(r, CancellationToken.None);
		const box = draw(r);
		(box.querySelector('.anyagent-permission-deny') as HTMLButtonElement).focus();
		draw(r);
		await sleep(20);
		assert.ok(permissionRequests.isCounting(r.id));
	});

	test('nobody answers: the 10 s card runs, a protected location ends with "timeout"; 0 s: at once, never allowed; other kinds never end', async () => {
		assert.deepStrictEqual(await permissionRequests.ask(wait('t1', 20), CancellationToken.None), { answer: 'once' });
		assert.deepStrictEqual(await permissionRequests.ask(prot('t2', 20), CancellationToken.None), { answer: 'timeout', waitedSec: 0 });
		assert.deepStrictEqual(await permissionRequests.ask(prot('t3', 0), CancellationToken.None), { answer: 'timeout', waitedSec: 0 });
		const o = { key: 'k', asker: 'card' as const, who: 'A', tool: 'anyagent_run_command', args: { command: 'rm -r x' } };
		const others: IPermissionRequest[] = [
			buildPermissionRequest({ ...o, id: 'o1', refusal: { kind: 'permission', missing: 'files.read', whereToAdd: 'w', error: 'e' } }),
			buildPermissionRequest({ ...o, id: 'o2', refusal: { kind: 'folder', missing: '/q', whereToAdd: 'w', error: 'e' } }),
			buildProjectRequest({ ...o, id: 'o3', project: '/p', permission: 'commands.run' }),
			buildRiskRequest({ ...o, id: 'o4', project: '/p', command: 'rm -r x', reason: 'deletes', risks: ['delete'] as never }),
			buildOnceRequest({ ...o, id: 'o5', why: 'w', needs: 'n' }),
			{ ...prot('o6'), kind: 'private' }
		];
		for (const r of others) {
			// even with a wait set by mistake
			const forced = { ...r, autoAnswerMs: 10 };
			assert.strictEqual(countsDown(forced), false, r.kind);
			void permissionRequests.ask(forced, CancellationToken.None);
			assert.strictEqual(draw(forced).querySelector('.anyagent-permission-pause'), null);
		}
		await sleep(60);
		assert.strictEqual(permissionRequests.all().length, others.length, 'all of them still wait');
	});

	test('a protected location: not read, no grant, told apart from "Don\'t allow"; no time limit while "Allow access…" is open', async function () {
		this.timeout(20000);
		const { svc, coding, ran } = await setup(store);
		await svc.setPin('482913', '482913');
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w' };
		let confirmed = 0;
		const call = (tool: string, args: Record<string, unknown>, waitMs: number | undefined, during?: (r: IPermissionRequest) => void) => {
			const notes: string[] = [];
			return runAskingPermission({
				tool, args, context: () => ctx, run: c => coding.run(tool, args, c, CancellationToken.None), parse: () => undefined, request: async () => undefined,
				special: async result => requestForAsk(result, { id: `s${Math.random()}`, key: 'k', asker: 'card', who: 'A', tool, args, protectedWaitMs: waitMs }),
				ask: r => { const p = permissionRequests.ask(r, CancellationToken.None); during?.(r); return p; },
				confirm: async () => { confirmed++; return true; },
				persist: async () => { throw new Error('nothing may be stored'); },
				onAnswer: (r, a) => notes.push(permissionNoteText(r, a))
			}).then(result => ({ text: result.text, isError: result.isError, notRun: (result as { notRun?: INotRun }).notRun, notes }));
		};
		const file = await call('anyagent_read_file', { path: '/p/.env' }, 1000);
		assert.deepStrictEqual(file.notRun, { by: 'no_answer', sec: 1 });
		assert.ok(file.isError && !file.text.includes('APP_MODE_217'));
		const told = JSON.parse(file.text);
		assert.strictEqual(told.user_answer, 'no answer');
		assert.match(told.error, /^Not run: nobody answered the permission request in 1 s .*The user did not say no/);
		assert.match(told.what_to_do, /another way that does not use this location/);
		assert.ok(!/protect/i.test(file.text), 'the model is not told that it is protected (CI-216)');
		assert.deepStrictEqual(file.notes, ['Read /p/.env (needs the folder /p): No answer in 1 s, so it was not run.']);
		const command = await call('anyagent_run_command', { command: 'cat .env' }, 30);
		assert.strictEqual(command.notRun?.by, 'no_answer');
		const atOnce = await call('anyagent_read_file', { path: '/p/.env' }, 0, r => assert.ok(!permissionRequests.isWaiting(r.id), 'no card'));
		assert.deepStrictEqual(atOnce.notRun, { by: 'no_answer', sec: 0 });
		assert.ok(!atOnce.text.includes('APP_MODE_217'));
		assert.deepStrictEqual([ran.length, confirmed, svc.grants().length], [0, 0, 0], 'no command ran, no identity check, no grant');
		const denied = await call('anyagent_read_file', { path: '/p/.env' }, 60_000, r => permissionRequests.answer(r.id, { answer: 'deny' }));
		assert.strictEqual(denied.notRun?.by, 'user');
		assert.match(denied.notes[0], /Not allowed by you\.$/);
		// "Allow access…" open: the panel has no time limit
		let id = '';
		const open = call('anyagent_read_file', { path: '/p/.env' }, 300, r => { id = r.id; (draw(r).querySelector('.anyagent-permission-access') as HTMLButtonElement).click(); });
		await sleep(500);
		assert.ok(permissionRequests.isWaiting(id));
		permissionRequests.answer(id, { answer: 'deny' });
		await open;
	});

	test('the notification of a card nobody looks at says it ends by itself; Pause keeps it open and changes its words', async () => {
		const r = prot('n1', 60_000);
		let message = '';
		let choices: { label: string; run: () => void }[] = [];
		let after: string[] = [];
		const notifications = {
			prompt: (_s: unknown, m: string, c: typeof choices) => { message = m; choices = c; return { onDidClose: () => ({ dispose() { } }), close() { }, updateMessage: (t: string) => message = t, updateActions: (a: { primary: { label: string }[] }) => after = a.primary.map(x => x.label) }; }
		} as unknown as INotificationService;
		const p = askCardPermission(notifications, r, CancellationToken.None, 20);
		await sleep(60);
		assert.match(message, /If you do not answer in 60 s, it is not run and the AI goes on without it\.$/);
		assert.deepStrictEqual(choices.map(c => c.label), ['Review', 'Don\'t allow', 'Pause']);
		choices[2].run();
		assert.match(message, /Paused\. The run waits for your answer\.$/);
		assert.deepStrictEqual(after, ['Review', 'Don\'t allow']);
		assert.ok(!permissionRequests.isCounting(r.id) && permissionRequests.isWaiting(r.id));
		permissionRequests.answer(r.id, { answer: 'deny' });
		await p;
	});

	// ---- the AI Agent card ----
	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	async function card(coding: CodingToolsService, replies: ScriptedReply[], waitMs: number, ask = true) {
		const transport = new FakeLlmTransport(replies);
		const context: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w', protectedWaitMs: waitMs };
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => creds, getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }), getApiKey: async () => 'k' } as unknown as IAgentCredentialService,
			transport,
			tools: { getTool: (id: string): IToolData => ({ id, displayName: id, modelDescription: id, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {} } } }), invokeTool: async (): Promise<IToolResult> => ({ content: [{ kind: 'text', value: '{"success": true}' }] }) },
			coding: { context, run: (toolId, args, token, c) => coding.run(toolId, args, c ?? context, token) },
			...(ask ? { askPermission: (r: IPermissionRequest, token: CancellationToken) => permissionRequests.ask(r, token) } : {}),
			resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: ['files.read'], agentFolders: [] }),
			cardLabel: 'R', cardKey: `workflow:run#n#${Math.random()}`, workspace: { folder: '/p', code: 'SYN' },
			goal: 'Read it.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None
		});
		return { record, transport };
	}
	const read = (path: string): ScriptedReply => ({ tools: [{ name: 'anyagent_read_file', args: { path } }] });
	const view = (state: Partial<Parameters<typeof renderAiAgentRunView>[1]>) => {
		const el = host();
		renderAiAgentRunView(el, { running: false, maxSteps: 20, trace: [], notices: [], ...state }, () => { });
		el.querySelectorAll<HTMLElement>('.job-record > summary').forEach(s => s.click());
		return [...el.querySelectorAll('details.ai-agent-step')].map(s => ({ title: s.querySelector('.ai-agent-step-title')!.textContent!, pill: s.querySelector('summary [class*="pill"]') as HTMLElement | null, reason: s.querySelector('.ai-agent-step-not-run-reason')?.textContent }));
	};

	test('the card: a protected read nobody answers and a repeated read: the run goes on to its end; the steps, the log and the live view say which is which', async function () {
		this.timeout(20000);
		const { coding } = await setup(store);
		const { record, transport } = await card(coding, [read('/p/README.md'), read('/p/README.md'), read('/p/.env'), { text: 'Done without it.' }], 1000);
		assert.deepStrictEqual([record.stopReason, record.output], ['done', 'Done without it.']);
		const calls = record.trace.filter(t => t.tool);
		assert.deepStrictEqual(calls.map(t => [t.kind, t.notRun]), [['tool', undefined], ['blocked', { by: 'skipped' }], ['blocked', { by: 'no_answer', sec: 1 }]]);
		assert.ok(!JSON.stringify([record, transport.requests.map(r => r.body)]).includes('APP_MODE_217'));
		const sent = JSON.stringify(transport.requests[2].body);
		assert.ok(/Use the earlier result and go on with the task; do not read it again\./.test(sent) && !/answer now with what you have/.test(sent));
		assert.strictEqual(formatAiAgentStep(calls[1]).split('\n')[0], 'Step 2 · Skipped (already read): anyagent_read_file');
		assert.match(formatAiAgentStep(calls[2]), /^Step 3 · Not allowed \(no answer in 1 s\): anyagent_read_file\n.*\nWhy the call was not run:\nNobody answered the request in 1 s\.\n/);
		assert.ok(formatAiAgentLog(record).includes('Step 2 · Skipped (already read): anyagent_read_file'));
		for (const rows of [view({ record }), view({ running: true, trace: record.trace })]) {
			const [skipped, none] = rows.filter(r => r.pill);
			assert.deepStrictEqual([skipped.pill!.textContent!.trim(), skipped.title], ['Skipped', 'Step 2 · Skipped (already read): anyagent_read_file']);
			assert.deepStrictEqual([none.pill!.textContent!.trim(), none.title, none.reason], ['Not allowed', 'Step 3 · Not allowed (no answer in 1 s): anyagent_read_file', 'Nobody answered the request in 1 s.']);
			assert.notStrictEqual(skipped.pill!.className, none.pill!.className, 'neutral, not the warning color');
		}
	});

	test('the card: refused by the user, by a setting, by a protected location with nobody to ask', async function () {
		this.timeout(20000);
		const { coding } = await setup(store);
		const sub = permissionRequests.onDidChange(r => { if (permissionRequests.isWaiting(r.id)) { setTimeout(() => permissionRequests.answer(r.id, { answer: 'deny' })); } });
		const byUser = await card(coding, [read('/p/.env'), { text: 'ok' }], 60_000);
		sub.dispose();
		assert.deepStrictEqual(byUser.record.trace.find(t => t.tool)?.notRun, { by: 'user' });
		assert.ok(byUser.record.trace.some(t => t.kind === 'notice' && /Not allowed by you\./.test(t.text ?? '')));
		const alone = await card(coding, [{ tools: [{ name: 'anyagent_read_file', args: { path: '/p/.env' } }, { name: 'anyagent_update_ticket', args: { ticket_id: 'SYN-0001' } }] }, { text: 'ok' }], 60_000, false);
		assert.deepStrictEqual(alone.record.trace.filter(t => t.tool).map(t => [t.kind, t.notRun?.by]), [['blocked', 'protected'], ['blocked', 'setting']]);
	});

	test('steps saved before CI-246 still show: a skipped read is known by its text, a refusal stays "Not allowed"', () => {
		const old: IAiAgentTraceEntry[] = [
			{ step: 1, kind: 'blocked', tool: 'anyagent_read_file', args: '{}', text: 'Not run again: you already read lines 1-9 of a.ts (the whole file) at step 1 of this answer, and nothing was changed since' },
			{ step: 2, kind: 'blocked', tool: 'anyagent_delete_ticket', args: '{}', text: 'Not run: anyagent_delete_ticket is not allowed' },
			{ step: 3, kind: 'blocked', tool: 'anyagent_delete_ticket' }
		];
		const record: IAiAgentRunRecord = { ...failedAiAgentRunRecord(''), stopReason: 'done', error: undefined, output: 'x', trace: old };
		assert.deepStrictEqual(view({ record }).map(r => [r.pill!.textContent!.trim(), r.title, r.reason]), [
			['Skipped', 'Step 1 · Skipped (already read): anyagent_read_file', 'It was already read earlier in this run, so the earlier result is used.'],
			['Not allowed', 'Step 2 · Not allowed: anyagent_delete_ticket', undefined],
			['Not allowed', 'Step 3 · Not allowed: anyagent_delete_ticket', undefined]
		]);
		assert.strictEqual(formatAiAgentStep(old[2]), 'Step 3 · Not allowed: anyagent_delete_ticket');
		assert.strictEqual(resultSentence(old[0].text!, 'blocked'), 'Skipped: the same as an earlier call');
		assert.strictEqual(resultSentence('{"success": false, "error": "Not run: no."}', 'blocked'), 'Not run: no.');
	});
});
