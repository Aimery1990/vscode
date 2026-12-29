/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { PROGRESS_TRANSCRIPT, renderTranscript } from '../../common/agentLongRun.js';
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
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { AiAgentProgressSaver } from '../../browser/aiAgentProgressSaver.js';
import { AiAgentRunLogWriter, hasRunLog, readableLogOfCard, runLogFolderOfWorkflow } from '../../browser/aiAgentRunLogWriter.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { RestorePointRun } from '../../browser/restorePointRun.js';
import { RunLogProtection } from '../../browser/runLogProtection.js';
import { effectiveAiAgentConfig, IAiAgentConfig, IAiAgentRunRecord, IAiAgentTraceEntry, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { IAiAgentProgress } from '../../common/aiAgentProgress.js';
import { isRunLogFile, IRunLogLine, newestRunLog, parseRunLogLines, parseRunLogName, readableEveryMs, RUN_LOG_LINE_MAX, runLogBase, runLogLineText, runLogStem, runLogsToRemove, RunLogView, stepRanges } from '../../common/aiAgentRunLog.js';
import { isRunInProgressFile } from '../../common/aiAgentRunInProgress.js';
import { AiAgentRunRecorder, IRunLogRaw } from '../../common/aiAgentRunRecorder.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-254: the log of an AI Agent run: written step by step while it runs, in time order to read (CI-266), kept over a
 * crash and Continue, without secrets and without anything of protected locations.
 */
suite('CI-254 the log of an AI Agent run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	const parts = { step_why: 'w', step_expect: 'e', last_result: 'met: ok', last_progress: 'half: going well', last_decision: 'continue: ok' };
	const tool = (name: string, args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name, args: { ...parts, ...args } }] });
	const planOf = (...titles: string[]): ScriptedReply => ({ text: JSON.stringify({ items: titles.map(t => ({ title: t, done_when: `${t} is there` })), order: titles.map((_, i) => i + 1) }) });
	const runs = URI.file('/ws/T-0001/.agents/ai_agent_runs');
	const ticket = URI.file('/ws/T-0001');
	const slow = { write: 60_000, readable: 60_000 };

	const memoryFiles = () => {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		return files;
	};
	const text = async (files: IFileService, uri: URI) => (await files.readFile(uri)).value.toString();
	const names = async (files: IFileService) => ((await files.resolve(runs)).children ?? []).map(c => c.name).sort();
	const linesOf = async (files: IFileService) => {
		const name = newestRunLog(await names(files), 'agent_1')!;
		return parseRunLogLines(await text(files, URI.joinPath(runs, name)));
	};
	const writer = (files: IFileService, o: { goesOn?: boolean; protection?: RunLogProtection; delays?: { write: number; readable: number } } = {}) =>
		new AiAgentRunLogWriter('agent_1', async () => ticket, !!o.goesOn, files, new NullLogService(), o.protection, o.delays ?? slow);

	interface ICardRun {
		readonly log: AiAgentRunLogWriter;
		readonly plan?: ScriptedReply;
		readonly replies: (n: number, request?: unknown) => ScriptedReply;
		readonly run?: (toolId: string, args: Record<string, unknown>, token: CancellationToken, ctx?: ICodingToolContext) => Promise<{ text: string; isError: boolean }>;
		readonly context?: ICodingToolContext;
		readonly resume?: IAiAgentProgress;
		readonly goal?: string;
		readonly config?: IAiAgentConfig;
		readonly saver?: AiAgentProgressSaver;
		readonly restore?: (key: string, id: string | undefined) => Promise<RestorePointRun>;
	}
	async function runCard(o: ICardRun): Promise<IAiAgentRunRecord> {
		const transport = new FakeLlmTransport((r, n) => o.replies(n, r), { plan: () => o.plan ?? planOf('The request'), stepFields: 'fill' });
		const cred: IAgentCredential = { id: 'c1', name: 'K', providerId: 'custom-openai', customUrl: 'https://llm.example.com/v1', createdAt: 0, cachedModels: ['big'] };
		const agentTools: IAiAgentConfig['agentTools'] = ['files.read', 'files.create', 'files.change', 'commands.run'];
		return runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'big', credentialId: 'c1' }), getApiKey: async () => 'key-of-test-254' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {}, command: {} } } }),
				invokeTool: async () => ({ content: [{ kind: 'text', value: '{"success":true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: o.context ?? { allowedFolders: ['/p'], permissions: agentTools!, who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId, args, token, ctx) => o.run ? o.run(toolId, args, token, ctx) : { text: JSON.stringify({ success: true, content: `${args.path} text` }), isError: false },
				...(o.restore ? { restorePoints: o.restore } : {})
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools, agentFolders: ['/p'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'big', agentMaxSteps: 0, ...o.config }),
			cardLabel: 'Builder', cardKey: `/ws/T-0001#agent_1-${Math.random()}`, ticket: { id: 'T-0001', title: 'T', path: '/T-0001', folder: '/ws/T-0001' }, workspace: { folder: '/ws', code: 'T' },
			goal: o.goal ?? 'Build the page.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None,
			...(o.resume ? { resume: o.resume } : {}),
			...(o.saver ? { onStepDone: make => o.saver!.stepDone(make) } : {}),
			protection: o.log.protection,
			runLog: { add: raw => o.log.add(raw), setSecret: k => { o.log.protection.secret = k; } },
			onLogProblem: err => { throw err; }
		});
	}

	test('names: one file per run, matched strictly; only older logs of the same card go', () => {
		assert.strictEqual(runLogBase('AI Agent'), 'AI_Agent');
		assert.strictEqual(runLogBase('agent_1', 'node 7'), 'node_7-agent_1');
		const stem = runLogStem('agent_1', new Date(2026, 11, 23, 9, 5, 7));
		assert.strictEqual(stem, 'agent_1.20261223-090507');
		assert.strictEqual(parseRunLogName(`${stem}.log.jsonl`)?.base, 'agent_1');
		for (const other of ['agent_1.json', 'agent_1.progress.json', 'agent_1.20261223-090507.log.txt', 'agent_1.2026.log.md', 'x agent_1.20261223-090507.log.md', 'agent_1.20261223-090507.log.jsonl.bak']) {
			assert.strictEqual(parseRunLogName(other), undefined, other);
		}
		assert.ok(isRunInProgressFile(`/ws/T/.agents/ai_agent_runs/${stem}.log.jsonl`) && isRunLogFile(`/ws/T/.agents/ai_agent_runs/${stem}.log.md.tmp`));
		assert.ok(!isRunInProgressFile(`/ws/T/${stem}.log.jsonl`) && !isRunLogFile('/ws/T/.agents/ai_agent_runs/a.json'));
		const f = (base: string, day: number, size = 10) => [{ name: `${base}.202612${10 + day}-000000.log.jsonl`, size }, { name: `${base}.202612${10 + day}-000000.log.md`, size }];
		const files = [...[1, 2, 3, 4, 5, 6, 7].flatMap(d => f('agent_1', d)), ...f('agent_12', 1), ...f('x-agent_1', 1), { name: 'agent_1.progress.json', size: 1 }, { name: 'agent_1.json', size: 1 }];
		assert.deepStrictEqual(runLogsToRemove(files, 'agent_1', 'agent_1.20261218-000000', 5).sort(), [1, 2, 3].flatMap(d => f('agent_1', d)).map(x => x.name).sort(), 'the new run (no file yet) and the 4 before it stay');
		assert.deepStrictEqual(runLogsToRemove(files, 'agent_1', 'agent_1.20261211-000000', 3).includes('agent_1.20261211-000000.log.jsonl'), false, 'never the current one');
		assert.deepStrictEqual(runLogsToRemove([...f('agent_1', 1, 30), ...f('agent_1', 2, 30), ...f('agent_1', 3, 30)], 'agent_1', 'agent_1.20261213-000000', 5, 130).length, 2, 'the size together');
		assert.strictEqual(runLogFolderOfWorkflow(URI.file('/ws/W/.agents/workflow.json')).path, '/ws/W');
		assert.strictEqual(runLogFolderOfWorkflow(URI.file('/ws/W/a.workflow')).path, '/ws/W');
	});

	test('lines: long texts say what was cut, no line is longer than a file tool shows, a torn line is left out', () => {
		const line = JSON.parse(runLogLineText({ t: 'step', at: 'x', step: 3, call: 'c'.repeat(9000), result: `${'"\n'.repeat(20000)}END` }));
		assert.deepStrictEqual([line.call_cut.of, line.result_cut.of, line.result.endsWith('END')], [9000, 40003, true]);
		assert.ok(runLogLineText({ t: 'step', at: 'x', step: 3, call: 'c'.repeat(9000), result: '"\n'.repeat(20000) }).length <= RUN_LOG_LINE_MAX);
		assert.strictEqual(runLogLineText({ t: 'text', at: 'x', text: 'short' }), '{"t":"text","at":"x","text":"short"}');
		assert.deepStrictEqual(parseRunLogLines('{"t":"a","at":"1"}\n\n{"t":"b","at"\n{"t":"c","at":"3"}\n{"t":"d').map(l => l.t), ['a', 'c']);
	});

	test('a run with 3 items, a split (new title), a failed call: read while it runs, the steps are under the right item', async () => {
		const files = memoryFiles();
		const log = writer(files);
		let midway = '';
		const record = await runCard({
			log, plan: planOf('Read the code', 'Write the page', 'Test it'),
			replies: n => [
				tool('anyagent_read_file', { path: '/p/a.ts', plan_item: 1, step_why: 'see what is there', step_expect: 'the code' }),
				tool('anyagent_read_file', { path: '/p/gone.ts', plan_item: 1, step_why: 'the second file', last_result: 'met: the code came' }),
				tool('anyagent_write_file', { path: '/p/page.ts', content: 'x', plan_item: 2, item_done: '1: read a.ts', last_result: 'not: the file is not there', last_decision: 'split: Write the header | Write the footer' }),
				tool('anyagent_run_command', { command: 'npm test', plan_item: 3, item_done: '2: page.ts written' }),
				{ thinking: 'Is it all done?', text: 'The page is there.' }
			][n] ?? { text: 'The page is there.' },
			run: async (id, args) => {
				if (args.path === '/p/gone.ts') {
					return { text: '{"success":false,"error":"no such file"}', isError: true };
				}
				if (id === 'anyagent_run_command') {
					midway = await text(files, (await readableLogOfCard(files, ticket, 'agent_1'))!);
					assert.ok(await hasRunLog(files, ticket, 'agent_1'));
					assert.ok(!(await hasRunLog(files, URI.file('/ws/T-0002'), 'agent_1')), 'the same card id of another ticket');
				}
				return { text: '{"success":true}', isError: false };
			}
		});
		await log.end();
		assert.ok(record.steps >= 4);
		// while it ran
		assert.match(midway, /State: \*\*Running\*\*/);
		assert.match(midway, /Running now: step 4, `anyagent_run_command` since/);
		const shown = midway.slice(midway.indexOf('## Steps in time order')).split('\n').filter(l => /^(\*\*Step|> )/.test(l))
			.map(l => l.replace(/^\*\*Step (\d+)\*\* · (.+?) · .*$/, '$1 $2').replace(/^> [\d:]+ /, ''));
		assert.deepStrictEqual(shown, [
			'Context size: 150,000 tokens (Default).',
			'Begins with item 1: Read the code',
			'1 item 1: Read the code',
			'2 item 1: Read the code',
			'Item 2 split into items 2, 4.',
			'Item 1 is now: Done (read a.ts)',
			'Item 2 renamed from "Write the page" to "Write the header"',
			'Item 4 added: Write the footer',
			'New order of the items: 1, 2, 4, 3',
			'Begins with item 2: Write the header',
			'3 item 2: Write the header',
			'Item 2 is now: Done (page.ts written)',
			'Begins with item 3: Test it',
			'4 item 3: Test it'
		]);
		assert.match(midway, /no such file/);
		assert.match(midway, /The agent's own verdict: not as expected: the file is not there/);
		assert.match(midway, /\| 1 \| Read the code \| same \| Done \| 2 \| 1-2 \| [^|]+ \| 1 \|/);
		assert.match(midway, /\| 3 \| Test it \| same \| In work \| 1 \| 4 \|/);
		assert.match(midway, /\| 4 \| Write the footer \| same \| Not started \| 0 \| - \|/);
		// the record
		const lines = await linesOf(files);
		const steps = lines.filter(l => l.t === 'step');
		assert.deepStrictEqual(steps.map(s => [s.step, s.item, s.item_title, s.status]), [[1, 1, 'Read the code', 'ok'], [2, 1, 'Read the code', 'failed'], [3, 2, 'Write the header', 'ok'], [4, 3, 'Test it', 'ok']]);
		assert.deepStrictEqual([steps[0].why, steps[0].expected, steps[0].model], ['see what is there', 'the code', 'big']);
		assert.match(String(steps[1].call), /"path":"\/p\/gone\.ts"/);
		const verdicts = lines.filter(l => l.t === 'verdict');
		assert.deepStrictEqual(verdicts.slice(0, 2).map(v => [v.about, v.verdict, v.why]), [[[1], 'met', 'the code came'], [[2], 'not', 'the file is not there']]);
		const changes = lines.filter(l => l.t === 'plan_change').map(l => `${l.change}${l.item ?? ''}`);
		for (const c of ['done1', 'split2', 'renamed2', 'added4', 'reordered']) {
			assert.ok(changes.includes(c), `${c} of ${changes}`);
		}
		assert.ok(lines.some(l => l.t === 'thinking' && l.text === 'Is it all done?'));
		const end = lines[lines.length - 1];
		assert.deepStrictEqual([lines[0].t, end.t, String(end.answer).startsWith('The page is there.')], ['run_start', 'run_end', true]);
		assert.match(await text(files, (await readableLogOfCard(files, ticket, 'agent_1'))!), /State: \*\*Ended/);
	});

	test('CI-266: the readable log is in time order: changes of item, set aside, taken up again, a title of its time', () => {
		const v = new RunLogView();
		let s = 0;
		const add = (l: Record<string, unknown>) => v.add({ at: new Date(2026, 11, 24, 0, 0, s++).toISOString(), ...l } as IRunLogLine);
		const step = (n: number, item?: number, item_title?: string) => add({ t: 'step', step: n, tool: 't', status: 'ok', duration_ms: 1, ...(item ? { item, item_title } : {}) });
		add({ t: 'run_start', card: 'Builder', goal: 'g' });
		step(1);
		add({ t: 'plan', items: [{ n: 1, title: 'One' }, { n: 2, title: 'Two' }], order: [1, 2] });
		step(2, 1, 'One');
		add({ t: 'plan_change', change: 'set_aside', item: 1, title: 'One', why: 'needs Two' });
		add({ t: 'plan_change', change: 'state', item: 1, title: 'One', to: 'aside' });
		step(3, 2, 'Two');
		add({ t: 'plan_change', change: 'back', item: 1, title: 'One', why: 'Two is there' });
		add({ t: 'plan_change', change: 'state', item: 1, title: 'One', to: 'active' });
		step(4, 1, 'One');
		add({ t: 'plan_change', change: 'renamed', item: 1, title: 'One, smaller', was: 'One' });
		step(5, 1, 'One, smaller');
		step(6, 2, 'Two');
		add({ t: 'review', by: 'review', text: 'looks right' });
		const md = v.render('running', 'x.log.jsonl', Date.now(), 120_000);
		assert.deepStrictEqual(md.slice(md.indexOf('## Steps in time order')).split('\n').filter(l => /^(\*\*Step|> )/.test(l)).map(l => l.replace(/^\*\*Step (\d+)\*\* · (.+?) · .*$/, '$1 $2').replace(/^> [\d:]+ /, '')), [
			'1 no item', 'Begins with item 1: One', '2 item 1: One', 'Item 1 set aside for later. Why: needs Two',
			'Begins with item 2: Two', '3 item 2: Two', 'Item 1 taken up again. Why: Two is there', '4 item 1: One',
			'Item 1 renamed from "One" to "One, smaller"', '5 item 1: One, smaller', 'Back to item 2: Two', '6 item 2: Two', 'Review (review): looks right'
		]);
		assert.match(md, /\| 1 \| One \| One, smaller \| In work \| 3 \| 2, 4-5 \|/);
		assert.match(md, /made again about every 2 minutes/);
		add({ t: 'step', at: new Date(2026, 11, 25, 0, 0, 1).toISOString(), step: 7, tool: 't', status: 'ok', item: 2, item_title: 'Two' });
		assert.match(v.render('running', 'x.log.jsonl', Date.now()), /looks right\n\n> 2026-12-25\n\n\*\*Step 7\*\*/, 'a new day is said');
		assert.strictEqual(stepRanges([9, 1, 2, 3, 4]), '1-4, 9');
		assert.deepStrictEqual([0, 60_000, 200_000, 9_000_000].map(b => Math.round(readableEveryMs(b) / 1000)), [30, 30, 98, 300], 'a long page is made less often');
	});

	test('a crash in the middle and Continue: the same file goes on, the step numbers too, and the gap is said', async () => {
		const files = memoryFiles();
		const first = writer(files);
		const record = await runCard({
			log: first, plan: planOf('Read', 'Write'), config: { agentMaxSteps: 2 },
			replies: n => tool('anyagent_read_file', { path: `/p/f${n}.ts`, plan_item: 1 })
		});
		await first.flush();
		const [log] = (await names(files)).filter(n => n.endsWith('.jsonl'));
		// what a killed app leaves: no end, a line cut in the middle
		await first.end();
		await timeout(20); // (the lock of the run is let go)
		const all = (await text(files, URI.joinPath(runs, log))).split('\n').filter(l => l && !l.includes('"t":"run_end"'));
		await files.writeFile(URI.joinPath(runs, log), VSBuffer.fromString(`${all.join('\n')}\n{"t":"text","at":"2026-`));
		const crashed = await text(files, (await readableLogOfCard(files, ticket, 'agent_1'))!);
		assert.match(crashed, /State: \*\*Interrupted: AnyAgent was closed or stopped working while it ran/);
		assert.ok(!/\| Done \|/.test(crashed), 'no item is called done');
		const second = writer(files, { goesOn: true });
		await runCard({
			log: second, resume: pickAiAgentRunRecord(JSON.parse(JSON.stringify(record)))!.progress!, plan: planOf('must not be asked'),
			replies: n => n === 0 ? tool('anyagent_write_file', { path: '/p/x.ts', content: 'x', plan_item: 2, item_done: '1: read' }) : { text: 'Written.' }
		});
		await second.end();
		assert.strictEqual((await names(files)).length, 2, 'one log and its readable version');
		const lines = await linesOf(files);
		assert.deepStrictEqual(lines.filter(l => l.t === 'step').map(l => l.step), [1, 2, 3]);
		assert.deepStrictEqual(lines.filter(l => ['run_start', 'interrupted', 'continue', 'run_end'].includes(l.t)).map(l => l.t), ['run_start', 'interrupted', 'continue', 'run_end']);
		const md = await text(files, (await readableLogOfCard(files, ticket, 'agent_1'))!);
		assert.match(md, /in 2 rounds/);
		assert.match(md, /The run before this point was interrupted/);
		assert.match(md, /\*\*Step 2\*\* · item 1: Read · [^]*The run before this point was interrupted[^]*Continued by the user \(round 2\)[^]*Begins with item 2: Write\n\n\*\*Step 3\*\* \(round 2, step 1 on the card\) · item 2: Write · /);
		// Run (not Continue) makes a new one
		const third = writer(files);
		await runCard({ log: third, replies: () => ({ text: 'Nothing to do.' }) });
		await third.end();
		assert.strictEqual((await names(files)).filter(n => n.endsWith('.jsonl')).length, 2);
	});

	test('a log that cannot be written never touches the run; what waited is written once it can be', async () => {
		const files = memoryFiles();
		let broken = true;
		const failing = new Proxy(files, { get: (t, k) => k === 'writeFile' ? async (...a: Parameters<IFileService['writeFile']>) => { if (broken) { throw new Error('disk full'); } return t.writeFile(...a); } : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as Function).bind(t) : Reflect.get(t, k) }) as IFileService;
		const log = writer(failing, { delays: { write: 0, readable: 0 } });
		const record = await runCard({ log, replies: n => n < 3 ? tool('anyagent_read_file', { path: `/p/f${n}.ts` }) : { text: 'Done.' } });
		assert.strictEqual(record.stopReason, 'done');
		await log.flush();
		assert.ok(!(await files.exists(runs)));
		broken = false;
		await log.end();
		const lines = await linesOf(files);
		assert.deepStrictEqual([lines[0].t, lines.filter(l => l.t === 'step').length, lines[lines.length - 1].t], ['run_start', 3, 'run_end']);
	});

	test('600 steps: each step only adds its own lines; the bytes written per step stay the same', async () => {
		const files = memoryFiles();
		const sizes: number[] = [];
		const counting = new Proxy(files, { get: (t, k) => k === 'writeFile' ? async (r: URI, b: VSBuffer, o?: { append?: boolean }) => { if (r.path.endsWith('.jsonl')) { assert.ok(o?.append); sizes.push(b.byteLength); } return t.writeFile(r, b, o); } : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as Function).bind(t) : Reflect.get(t, k) }) as IFileService;
		const log = writer(counting);
		const at = new Date(2026, 11, 23).toISOString();
		log.add({ line: { t: 'run_start', at, goal: 'g', round: 1 } });
		log.add({ line: { t: 'plan', at, items: [1, 2, 3].map(n => ({ n, title: `Item ${n}`, state: 'open' })), order: [1, 2, 3] } });
		await log.flush();
		for (let n = 1; n <= 600; n++) {
			log.add({ line: { t: 'step', at, step: n, item: (n % 3) + 1, tool: 'anyagent_read_file', status: 'ok', duration_ms: 5 }, call: { tool: 'anyagent_read_file', args: { path: `/p/f${n}` }, result: 'x'.repeat(3000) } });
			await log.flush();
		}
		await log.end();
		const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
		assert.strictEqual(sizes.length, 601);
		assert.ok(Math.abs(mean(sizes.slice(1, 101)) - mean(sizes.slice(-100))) < 20);
		const view = new RunLogView();
		(await linesOf(files)).forEach(l => view.add(l));
		assert.strictEqual(view.lastStep, 600);
	});

	// ----- secrets and protected locations -----

	async function protectedSetup() {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = memoryFiles();
		// every text written from here on, by whatever part of the run
		const written: { path: string; text: string }[] = [];
		const save = files.writeFile.bind(files);
		files.writeFile = async (r, b, o) => { written.push({ path: r.path, text: String(b) }); return save(r, b, o); };
		const write = (path: string, t: string) => files.writeFile(URI.file(path), VSBuffer.fromString(t));
		await write('/p/.env', 'DB_PASS_WORDS=blue-harbour-77\nREGION=europe-west-9\n');
		await write('/p/Vault/plan 2027.txt', 'We buy the company Zebrafish in May\nPrice 4200000 dollars\n');
		await write('/p/readme.md', 'Copy .env.example to .env first.\n');
		await write('/p/src/a.ts', 'export const a = 1;\n');
		const inst = store.add(new TestInstantiationService());
		let output = 'ok\n';
		const scripts: string[] = [];
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, store.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: store.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, { execShell: async (_id: string, req: IShellExecRequest): Promise<IGitExecResult> => ({ exitCode: 0, stdout: / --name-only /.test(req.script ?? '') ? (scripts.push(req.script!), 'src/a.ts\n') : output, stderr: '', durationMs: 1, timedOut: false }), cancel: async () => { }, createCommandOutputFolder: async () => '/home/u/out' } as unknown as ILocalGitService);
		const permissions = store.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		await permissions.addEntry('/p/Vault');
		const context: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.create', 'files.change', 'commands.run'], commandsConsent: true, who: 'this AI Agent', whereToAdd: 'w' };
		const protection = new RunLogProtection({ permissions, fileService: files, context: () => context, mayShowProtected: (t, a, c) => coding.mayShowProtected(t, a, c) });
		return { files, permissions, coding, context, protection, written, scripts, setOutput: (o: string) => { output = o; } };
	}
	const PRIVATE = /blue-harbour|europe-west|Zebrafish|4200000|Vault|plan 2027|\/\.env\b|"\.env"/;

	test('protected locations never get into the log, although the user allowed them; nor what the agent says from them later', async () => {
		const { files, permissions, coding, context, protection, setOutput } = await protectedSetup();
		await permissions.setPin('482913', '482913');
		const entry = permissions.entries()[0].id;
		assert.ok(await permissions.allowProtectedMany([{ entry, path: '/p/Vault', project: '/p' }, { entry: 'builtin:env', path: '/p/.env', project: '/p' }], 'project', 'test', 'read'));
		const log = writer(files, { protection });
		const results: string[] = [];
		const record = await runCard({
			log, context, goal: 'Read /p/Vault and the .env file, then sum up.', plan: planOf('Read /p/Vault/plan 2027.txt', 'Sum up'),
			replies: n => [
				tool('anyagent_read_file', { path: '/p/.env', step_why: 'the region is in .env', step_expect: 'REGION' }),
				tool('anyagent_read_file', { path: '/p/Vault/plan 2027.txt', step_why: 'the plan in Vault/plan 2027.txt', last_result: 'met: the region is europe-west-9 and the password blue-harbour-77' }),
				tool('anyagent_run_command', { command: 'cat Vault/*', last_result: 'met: We buy the company Zebrafish in May' }),
				tool('anyagent_run_command', { command: 'grep -rn Price .', last_result: 'met: read /p/Vault' }),
				tool('anyagent_read_file', { path: '/p/src/a.ts', step_why: 'the code', last_result: 'met: found' }),
				{ thinking: 'Zebrafish costs: Price 4200000 dollars', text: 'We buy the company Zebrafish in May.' }
			][n] ?? { text: 'We buy the company Zebrafish in May.' },
			run: async (id, args, token) => {
				setOutput(String(args.command).startsWith('grep') ? './Vault/plan 2027.txt:2:Price 4200000 dollars\n' : 'We buy the company Zebrafish in May\nPrice 4200000 dollars\n');
				const r = await coding.run(id, args, context, token);
				results.push(r.text);
				return { text: r.text, isError: r.isError };
			}
		});
		await log.end();
		assert.ok(results[0].includes('blue-harbour-77') && results[1].includes('Zebrafish') && results[2].includes('Zebrafish'), `the agent did read them: ${results}`);
		assert.ok(!PRIVATE.test(JSON.stringify(record)), 'CI-264: nor into the record of the card');
		const [jsonl, md] = [await names(files)].flat().map(n => URI.joinPath(runs, n));
		const raw = await text(files, jsonl);
		const readable = await text(files, md);
		for (const [name, t] of [['record', raw], ['readable', readable]]) {
			const bad = t.split('\n').find(l => PRIVATE.test(l));
			assert.strictEqual(bad, undefined, `${name}: ${bad}`);
		}
		const steps = parseRunLogLines(raw).filter(l => l.t === 'step');
		assert.deepStrictEqual(steps.map(s => String(s.result) === 'Protected content, not recorded.'), [true, true, true, true, false]);
		assert.match(String(steps[4].result), /export const a = 1/, 'an ordinary file is there as the model saw it');
	});

	test('CI-264: what a protected location holds is in no file of the run: steps, answer, progress, restore points, output files', async () => {
		const { files, permissions, coding, context, protection, setOutput, written } = await protectedSetup();
		await permissions.setPin('482913', '482913');
		const entry = permissions.entries()[0].id;
		assert.ok(await permissions.allowProtectedMany([{ entry, path: '/p/Vault', project: '/p' }, { entry: 'builtin:env', path: '/p/.env', project: '/p' }], 'project', 'test', 'change'));
		written.length = 0;
		const log = writer(files, { protection });
		const saver = new AiAgentProgressSaver('k', 'agent_1', async () => ticket, files, new NullLogService(), 0);
		const seen: string[] = [];
		const ctx: ICodingToolContext = { ...context, commandRunId: 'run-264' };
		const long = Array.from({ length: 60 }, (_, i) => `row ${i} We buy the company Zebrafish in May`).join('\n');
		const card = (o: Partial<ICardRun>) => runCard({
			log, saver, context: ctx, goal: 'Sum up the plan in /p/Vault.', plan: planOf('Read the plan', 'Sum up'), restore: (key, id) => coding.restorePoints(key, id, () => ctx),
			run: async (id, args, token, c) => {
				setOutput(`${long}\nPrice 4200000 dollars\n`);
				const r = await coding.run(id, args, { ...ctx, ...(c?.restore ? { restore: c.restore } : {}) }, token);
				await timeout(5); // (the progress is saved between the steps)
				seen.push(r.text);
				return r;
			}, replies: () => ({ text: 'x' }), ...o
		});
		const record = await card({
			config: { agentMaxSteps: 6 },
			replies: n => [
				tool('anyagent_read_file', { path: '/p/Vault/plan 2027.txt', plan_item: 1, step_why: 'the plan' }),
				tool('anyagent_run_command', { command: 'cat Vault/*', last_result: 'met: We buy the company Zebrafish in May', last_decision: 'continue: Zebrafish next' }),
				{ thinking: 'Zebrafish costs: Price 4200000 dollars', text: 'So it is Zebrafish.', tools: [{ name: 'anyagent_edit_file', args: { path: '/p/Vault/plan 2027.txt', old_text: 'in May', new_text: 'in June', plan_item: 1 } }] },
				tool('anyagent_read_file', { path: '/p/.env', plan_item: 1 }),
				tool('anyagent_write_file', { path: '/p/src/b.ts', content: 'export const b = 2;\n', plan_item: 2, item_done: '1: We buy the company Zebrafish in May' }),
				tool('anyagent_read_file', { path: '/p/src/a.ts', plan_item: 2 })
			][n] ?? { text: 'We buy the company Zebrafish in May for 4200000 dollars.' }
		});
		await saver.end();
		await log.end();
		assert.ok(seen[0].includes('Zebrafish') && seen[1].includes('4200000') && seen[3].includes('blue-harbour-77'), `the model got the real content: ${seen.map(s => s.slice(0, 200))}`);
		assert.ok(record.progress, JSON.stringify([record.stopReason, record.error, record.steps, record.trace.map(t => [t.kind, t.tool, t.text?.slice(0, 160)])]));
		const mask = (t: string) => t.match(new RegExp(`.{0,60}(?:${PRIVATE.source}).{0,40}`))?.[0];
		const found: string[] = [];
		for (const [where, value] of Object.entries(record)) {
			const hit = mask(JSON.stringify(value) ?? '');
			if (hit) { found.push(`card value, ${where}: ${hit}`); }
		}
		const kinds = new Map<string, string>();
		for (const w of written) {
			const kind = w.path.replace(/[0-9a-f-]{30,}/g, '*').replace(/\d{8}-\d{6}/, '*');
			const hit = mask(w.text);
			if (hit && !/^\/p\//.test(w.path)) { kinds.set(kind, hit); }
			assert.ok(kind);
		}
		found.push(...[...kinds].map(([k, v]) => `${k}: ${v}`));
		assert.deepStrictEqual(found, []);
		// the places were really written, and each says that something was left out
		for (const kind of [/\.progress\.json$/, /\.log\.jsonl$/, /\.log\.md$/, /restorePoints\/.*index\.json$/]) {
			assert.ok(written.some(w => kind.test(w.path) && w.text.includes('Protected content, not recorded.')), `${kind} of ${[...new Set(written.map(w => w.path))]}`);
		}
		assert.ok(!written.some(w => w.path.startsWith('/home/u/out/')), 'a protected output is in no output file');
		// the steps stay: number, tool, state, item, reason
		const tools = record.trace.filter(t => t.tool);
		assert.deepStrictEqual(tools.map(t => [t.tool, t.text === 'Protected content, not recorded.', t.args === 'Protected content, not recorded.']), [['anyagent_read_file', true, true], ['anyagent_run_command', true, true], ['anyagent_edit_file', true, true], ['anyagent_read_file', true, true], ['anyagent_write_file', false, false], ['anyagent_read_file', false, false]]);
		assert.match(String(tools[5].text), /export const a = 1/);
		const steps = record.intent!.entries.filter(e => e.k === 'step');
		assert.deepStrictEqual(steps.map(e => [e.no, e.item, e.state]), [[1, 1, 'ok'], [2, 1, 'ok'], [3, 1, 'ok'], [4, 1, 'ok'], [5, 2, 'ok'], [6, 2, 'ok']]);
		assert.strictEqual(steps[0].why, 'the plan');
		assert.match(record.whatWasDone ?? '', /Read 3 files: Protected content, not recorded; src\/a\.ts\./);

		// Continue: from what was saved; the model is told that it can read it again, and gets it
		const saved = pickAiAgentRunRecord(JSON.parse(JSON.stringify(record)))!.progress!;
		const second = writer(files, { goesOn: true, protection: new RunLogProtection({ permissions, fileService: files, context: () => ctx, mayShowProtected: (t, a, c) => coding.mayShowProtected(t, a, c) }) });
		let asked = '';
		const again = await card({
			log: second, saver: undefined, resume: saved,
			replies: (n, r) => { if (n === 0) { asked = JSON.stringify(r); } return n === 0 ? tool('anyagent_read_file', { path: '/p/Vault/plan 2027.txt', plan_item: 2 }) : { text: 'We buy the company Zebrafish in June.' }; }
		});
		await second.end();
		assert.match(asked, /Protected content, not recorded\./);
		assert.match(asked, /read it again/);
		assert.ok(!/Zebrafish|4200000|blue-harbour/.test(asked));
		assert.ok(seen[seen.length - 1].includes('Zebrafish in June'), 'read again after Continue');
		assert.strictEqual(mask(JSON.stringify(again)), undefined);
	});

	test('CI-264: the mask of the record: cut texts, numbers of a JSON answer, one marker for neighbours; words that only look alike stay', async () => {
		const { protection } = await protectedSetup();
		const M = '[Protected content, not recorded.]';
		const call = (args: Record<string, unknown>, result: string, tool = 'anyagent_read_file') => protection.judge({ tool, args, result });
		// nothing protected used: a file that is protected by its name only may be named in the answer, a listed place not
		assert.strictEqual((await protection.masker())('Copy .env.example to .env, see /p/Vault/x.txt.'), `Copy .env.example to .env, see ${M}.`);
		assert.strictEqual(protection.used, false);
		await protection.setOwnWords(['Compare the Revenue']);
		const line = 'The quarterly forecast of the northern region is lower than the plan of last year';
		assert.strictEqual(await call({ path: '/p/Vault/plan 2027.txt' }, JSON.stringify({ success: true, content: `1: ${line}\n2: price: 4200000\n3: state: active\n4: The Revenue of  Zebrafish grew` })), true);
		assert.strictEqual(await call({ path: '/p/src/a.ts' }, 'export const a = 1;'), false);
		const mask = await protection.masker();
		assert.strictEqual(mask(`It says: ${line.slice(0, 40)}... and more`), `It says: ${M}... and more`, 'the start of a cut text');
		assert.strictEqual(mask(`...${line.slice(-40)}. Yes`), `...${M}. Yes`, 'the end of a cut text');
		// 21 characters left of it before the cut (ANYAG-1064); without a cut mark, or with ordinary words only, it stays
		assert.strictEqual(mask(`"last_result":"met: ${line.slice(0, 21)}...`), `"last_result":"met: ${M}...`, 'a short start right before the cut');
		assert.strictEqual(mask(`${line.slice(0, 13)} report`), 'The quarterly report');
		assert.strictEqual(mask('The Revenue ...'), 'The Revenue ...');
		// a saved progress masks the arguments of a call before it shortens them
		for (let pad = 100; pad < 200; pad++) {
			const saved = renderTranscript([{ kind: 'assistant', text: '', calls: [{ name: 'x', args: { a: 'p'.repeat(pad), b: line } }] }], { ...PROGRESS_TRANSCRIPT, saved: mask });
			assert.ok(!saved.includes('The q'), `pad ${pad}: ${saved.slice(-60)}`);
		}
		assert.strictEqual(mask('an interactive page, Revenue up'), 'an interactive page, Revenue up');
		assert.strictEqual(mask('Zebrafish, 4200000 for Zebrafish'), `${M} for ${M}`);
		assert.strictEqual(mask(mask('Zebrafish')), M, 'a marker is not masked again');
		assert.strictEqual(mask('{"a":"x\\nZebrafish"}'), `{"a":"x\\n${M}"}`, 'inside JSON');
		const record = await protection.record({ output: { price: 4200000, year: 2027, state: 'active' }, trace: [{ step: 1, kind: 'text', text: 'Zebrafish' }], usage: { input: 1, output: 1, total: 2 }, stopReason: 'done', notices: [], lastExecuted: 'x', steps: 1, toolCalls: 1, durationMs: 1 });
		assert.deepStrictEqual([record.output, record.trace[0], record.stopReason], [{ price: 'Protected content, not recorded.', year: 2027, state: M }, { step: 1, kind: 'text', text: M }, 'done']);
	});

	test('CI-270: ordinary words are not masked because one command came near a protected file; what is in the file is', async () => {
		const { files, permissions, coding, protection, scripts } = await protectedSetup();
		await permissions.setPin('482913', '482913');
		assert.ok(await permissions.allowProtectedMany([{ entry: permissions.entries()[0].id, path: '/p/Vault', project: '/p' }], 'project', 'test', 'read'));
		const M = '[Protected content, not recorded.]';
		const run = (command: string, stdout: string) => protection.judge({ tool: 'anyagent_run_command', args: { command, step_why: 'see it' }, result: JSON.stringify({ success: true, command, cwd: '/p', stdout }) });
		await protection.setOwnWords(['Repair the page.']);

		// the repository holds an .env file, but git shows another file: nothing protected
		const diff = 'diff --git a/src/a.ts b/src/a.ts\nnew file create mode 100644\n+	private readonly Gadget: Widget; // The Users of AnyAgent in Workspace open componentUserGuide\n';
		assert.strictEqual(await run('echo "=== DIFF"; git diff src/a.ts | head -60', diff), false);
		assert.deepStrictEqual(scripts.at(-1), 'git diff --name-only src/a.ts 2>/dev/null', 'git takes the flag only before the path');
		// a script that only mentions such names
		assert.strictEqual(await protection.judge({ tool: 'anyagent_read_file', args: { path: '/p/src/a.ts' }, result: '{"success":true,"content":"1: // copies .env and id_rsa\\n2: export const Gadget = 1;"}' }), false);
		assert.strictEqual(protection.used, false);

		// one command that shows a protected file and ordinary ones
		const code = 'const Turbine = new Reactor(); // the Sprocket of Users has 100755\n';
		assert.strictEqual(await run('cat .env; cat src/b.ts', `DB_PASS_WORDS=blue-harbour-77\nREGION=europe-west-9\n${code}`), true);
		assert.strictEqual(await run('grep -rn Price .', `./Vault/plan 2027.txt:2:Price 4200000 dollars\n./src/b.ts:7:${code}`), true);
		let mask = await protection.masker();
		const said = 'In /Users/x/rep the Reactor, Sprocket, Turbine and Gadget of componentUserGuide, CONTEXT_MENU, AnyAgent, create mode 100644 and 100755.';
		assert.strictEqual(mask(said), said);
		assert.strictEqual(mask(code.trim()), code.trim());
		for (const secret of ['DB_PASS_WORDS=blue-harbour-77', 'blue-harbour-77', 'REGION is europe-west-9', 'Price 4200000 dollars', 'about 4200000']) {
			assert.ok(mask(secret).includes(M) && !/blue-harbour|europe-west|4200000/.test(mask(secret)), `${secret}: ${mask(secret)}`);
		}

		// a name of the document: masked until an ordinary file has it; a copy the agent wrote itself does not count
		assert.strictEqual(await protection.judge({ tool: 'anyagent_read_file', args: { path: '/p/Vault/plan 2027.txt' }, result: '{"success":true,"content":"1: We buy the company Zebrafish in May\\n2: and ask Marigold"}' }), true);
		mask = await protection.masker();
		assert.strictEqual(mask('Zebrafish and Marigold'), `${M} and ${M}`);
		assert.strictEqual(await protection.judge({ tool: 'anyagent_write_file', args: { path: '/p/note.md', content: 'Zebrafish' }, result: '{"success":true}' }), false);
		await protection.judge({ tool: 'anyagent_read_file', args: { path: '/p/note.md' }, result: '{"success":true,"content":"1: Zebrafish"}' });
		await protection.judge({ tool: 'anyagent_read_file', args: { path: '/p/flowers.md' }, result: '{"success":true,"content":"1: Marigold is a flower"}' });
		assert.strictEqual(mask('Zebrafish and Marigold'), `${M} and Marigold`);
		assert.strictEqual(mask('We buy the company Zebrafish in May'), M);

		// an old version from git, which is not in the file any more; a changed one
		await run('git show HEAD~3:.env; ls src', 'OLD_PASS=green-meadow-31\n');
		await run('base64 .env; ls src', 'REJfUEFTU19XT1JEUz1ibHVlLWhhcmJvdXItNzc=\n');
		mask = await protection.masker();
		assert.ok(!/green-meadow|REJfUEFT/.test(mask('it was green-meadow-31, or REJfUEFTU19XT1JEUz1ibHVlLWhhcmJvdXItNzc=')));

		// a diff of two files, one of them protected: only the lines of that one
		assert.strictEqual(await run('git show HEAD~2 -- . | cat', 'diff --git a/Vault/old.txt b/Vault/old.txt\n--- a/Vault/old.txt\n-the violet lamp is under the stairs\ndiff --git a/src/c.ts b/src/c.ts\n+export function openTheReactorDoor(): void { }\n'), true);
		mask = await protection.masker();
		assert.deepStrictEqual(['the violet lamp is under the stairs', 'export function openTheReactorDoor(): void { }'].map(x => mask(x)), [M, 'export function openTheReactorDoor(): void { }']);

		// a file that cannot be read any more
		await files.writeFile(URI.file('/p/Vault/gone.txt'), VSBuffer.fromString('x'));
		await files.del(URI.file('/p/Vault/gone.txt'));
		await run('cat Vault/gone.txt; echo ready', 'The harbour master is called differently\nready\n');
		assert.strictEqual((await protection.masker())('The harbour master is called differently'), M);
		assert.ok(coding);
	});

	test('CI-264: a command in the background: a later look at it names no file, but its output is known to be protected', async () => {
		const { permissions, coding, context, protection, setOutput, written } = await protectedSetup();
		await permissions.setPin('482913', '482913');
		assert.ok(await permissions.allowProtectedMany([{ entry: permissions.entries()[0].id, path: '/p/Vault', project: '/p' }], 'project', 'test', 'read'));
		const ctx = { ...context, commandRunId: 'run-bg' };
		setOutput('the fish\n');
		const start = { command: 'cd Vault && cat plan*', background: true };
		const first = await coding.run('anyagent_run_command', start, ctx, CancellationToken.None);
		assert.strictEqual(await protection.judge({ tool: 'anyagent_run_command', args: start, result: first.text }), true, first.text);
		assert.match(first.text, /"output_file": "Protected content, not recorded\."/);
		assert.strictEqual(await protection.judge({ tool: 'anyagent_run_command', args: { background_id: 'bg1' }, result: 'the fish' }), true);
		assert.strictEqual(await protection.judge({ tool: 'anyagent_run_command', args: { background_id: 'bg2' }, result: 'x' }), false);
		const plain = await coding.run('anyagent_run_command', { command: 'ls src', background: true }, ctx, CancellationToken.None);
		assert.match(plain.text, /"output_file": "\/home\/u\/out\/\d+\.log"/, 'an ordinary output has its file');
		assert.ok(!written.some(w => w.path.startsWith('/home/u/out/') && /Vault|plan/.test(w.text)));
	});

	test('a wait for permission (start and end) and the steps of a sub-task belong to their step', () => {
		const raws: IRunLogRaw[] = [];
		let now = Date.UTC(2026, 11, 24, 5);
		const rec = new AiAgentRunRecorder(r => raws.push(r), () => now);
		const view = new RunLogView();
		const shown = () => { raws.slice(view.count).forEach(r => view.add(r.line)); return view.render('running', 'x.log.jsonl', now); };
		const call = (id: string, name: string, args: Record<string, unknown>) => ({ id, name, args });
		rec.start({ card: 'Builder', goal: 'g', model: 'm', provider: 'p', limits: {}, round: 1 });
		rec.event({ kind: 'step_start', step: 1 });
		const run = call('a', 'anyagent_run_command', { command: 'npm test' });
		rec.event({ kind: 'tool_call', step: 1, call: run });
		rec.waitStart({ kind: 'command', action: 'run npm test', tool: run.name });
		assert.match(shown(), /run npm test/, 'the readable log says what the run waits for');
		now += 65_000;
		rec.waitEnd('Allowed once', 'Permission: allowed');
		rec.sync([{ step: 1, kind: 'notice', text: 'Permission: allowed' }]);
		rec.event({ kind: 'tool_result', step: 1, call: run, outcome: { text: 'ok' }, durationMs: 65_100 });
		const explore = call('b', 'anyagent_explore', { task: 'look' });
		rec.event({ kind: 'tool_call', step: 2, call: explore });
		rec.event({ kind: 'tool_result', step: 2, call: explore, outcome: { text: 'found' }, durationMs: 10 });
		const trace: IAiAgentTraceEntry[] = [{ step: 1, kind: 'notice', text: 'Permission: allowed' }, ...[1, 2].map((n): IAiAgentTraceEntry => ({ step: 2, kind: 'tool', tool: 'anyagent_read_file', args: `{"path":"/p/${n}.ts"}`, text: `text ${n}`, sub: { tool: 'anyagent_explore', model: 'small', step: n } }))];
		rec.sync(trace);
		const of = (t: string) => raws.filter(r => r.line.t === t);
		assert.deepStrictEqual(of('permission_wait').map(({ line: l }) => [l.phase, l.during_step, l.asks, l.answer, l.waited_ms]), [['start', 1, 'run npm test', undefined, undefined], ['end', 1, 'run npm test', 'Allowed once', 65_000]]);
		assert.strictEqual(of('notice').length, 0, 'the notice of the answer is not told twice');
		assert.deepStrictEqual(of('sub_step').map(({ line: l, call: c }) => [l.of_step, l.sub_step, l.model, l.tool, l.status, c?.args, c?.result]), [1, 2].map(n => [2, n, 'small', 'anyagent_read_file', 'ok', { path: `/p/${n}.ts` }, `text ${n}`]));
		const md = shown();
		assert.match(md, /Waited 1 min 5 s for permission in step 1 \(run npm test\): Allowed once/);
		assert.match(md, /2 steps of a sub-task \(in the full record: `"of_step":2,`\)/);
	});

	test('nothing allowed: a refused call does not name the location, ordinary results stay, secrets are masked', async () => {
		const { protection } = await protectedSetup();
		protection.secret = 'sk-live-of-this-run';
		const at = new Date().toISOString();
		const step = (n: number, args: Record<string, unknown> | string, result: string, over: Partial<NonNullable<IRunLogRaw['call']>> = {}, name = 'anyagent_read_file'): IRunLogRaw => ({ line: { t: 'step', at, step: n, tool: name, why: `look at ${typeof args === 'string' ? '' : args.path ?? ''}` }, call: { tool: name, args, result, ...over } });
		const lines = await protection.clean([
			step(1, { path: '/p/Vault' }, 'Not run', { notRun: true }),
			step(2, { path: 'Vault/' }, 'x'),
			step(3, { path: '/p/readme.md' }, 'Copy .env.example to .env first. The key sk-live-of-this-run. api_key = "abcdef123456"'),
			step(4, { command: 'cat .env' }, 'x', {}, 'anyagent_run_command'),
			step(5, { command: 'node -e "console.log(process.env.HOME, e.key)"' }, 'process.env.HOME is /home/u', {}, 'anyagent_run_command'),
			step(6, '{"path":"/p/Vault/x', 'bad'),
			{ line: { t: 'text', at, text: 'See ~/.ssh/id_rsa, /p/Vault/plan 2027.txt and src/a.ts:12.' } }
		]);
		const left = (l: IRunLogLine) => String(l.call) === 'Protected content, not recorded.';
		assert.deepStrictEqual(lines.slice(0, 6).map(left), [true, true, false, true, false, true]);
		assert.match(String(lines[2].result), /^Copy \[Protected content, not recorded\.\] to \[Protected content, not recorded\.\] first\. The key (?!sk-live)/);
		assert.ok(!/sk-live|abcdef123456/.test(JSON.stringify(lines)), JSON.stringify(lines[2]));
		assert.match(String(lines[4].call), /process\.env\.HOME, e\.key/);
		assert.strictEqual(lines[6].text, 'See [Protected content, not recorded.] and src/a.ts:12.');
		assert.ok(!lines.some(l => PRIVATE.test(JSON.stringify(l))), JSON.stringify(lines));
	});

	test('the list of protected locations cannot be read: calls, results and texts stay out', async () => {
		const { permissions, files, context } = await protectedSetup();
		const broken = new RunLogProtection({ permissions: new Proxy(permissions, { get: (t, k) => k === 'lookup' ? async () => { throw new Error('locked'); } : typeof Reflect.get(t, k) === 'function' ? (Reflect.get(t, k) as Function).bind(t) : Reflect.get(t, k) }) as unknown as IAgentPermissionsService, fileService: files, context: () => context, mayShowProtected: async () => false });
		const at = new Date().toISOString();
		const [l] = await broken.clean([{ line: { t: 'step', at, step: 1, tool: 'anyagent_read_file', why: 'Zebrafish' }, call: { tool: 'anyagent_read_file', args: { path: '/p/x' }, result: 'Zebrafish' } }]);
		assert.ok(!/Zebrafish|\/p\/x/.test(JSON.stringify(l)) && l.step === 1);
	});
});
