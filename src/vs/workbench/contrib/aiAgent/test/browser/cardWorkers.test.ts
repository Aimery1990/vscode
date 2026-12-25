/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IReferenceQuery } from '../../../../../platform/projectMap/common/projectReferences.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICardWorker, openCardRun } from '../../browser/aiAgentCardRunner.js';
import { aiAgentLiveRuns } from '../../browser/aiAgentLiveRuns.js';
import { ICodingToolRun } from '../../browser/codingToolsService.js';
import { RunLogProtection } from '../../browser/runLogProtection.js';
import { AgentLoopEvent, IAgentToolCall } from '../../common/agentLoop.js';
import { refusalResultFor } from '../../common/aiAgentAccessRefusal.js';
import { effectiveAiAgentConfig, IAiAgentConfig, IAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { IRunLogCall, IRunLogRaw } from '../../common/aiAgentRunRecorder.js';
import { ANSWER_CHECK } from '../../common/answerAccuracy.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { EXPLORE_TOOL } from '../../common/exploreTool.js';
import { leftOutCallOf } from '../../common/leftOutCalls.js';
import { IPermissionAnswer, IPermissionRequest } from '../../common/permissionRequest.js';
import { PROTECTED_NOT_RECORDED } from '../../common/protectedRecord.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * AI-07: a run of an AI Agent card can have several conversations (openCardRun, makeWorker). Two of them take turns here in
 * one run, and their models give the same call ids and turn numbers: what belongs to one never counts for the other;
 * what the run shares (what the user allowed, the changed files, the steps, the log) is there for both.
 */
suite('AI-07 two conversations in one run of an AI Agent card', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const keys: string[] = [];
	teardown(() => keys.splice(0).forEach(k => aiAgentLiveRuns.finish(k, {} as IAiAgentRunRecord)));

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-max', 'fake-flash'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-max', credentialId: 'c-fake' }),
		getApiKey: async () => 'k'
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, workspace_id: {} } } });

	const readResult = (path: unknown) => ({ text: JSON.stringify({ success: true, path, lines: '1-2 of 2', content: `1: ${path}\n2: end` }), isError: false });

	interface IOpen {
		readonly config?: IAiAgentConfig;
		/** The user's answer to a question; undefined: nobody can be asked. */
		readonly answer?: (r: IPermissionRequest) => IPermissionAnswer;
		readonly replies?: (r: IRecordedRequest) => ScriptedReply;
		/** What a file or command tool gives back (default: the file was read). */
		readonly run?: (toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext) => ICodingToolRun;
		readonly missing?: readonly string[];
		readonly protection?: RunLogProtection;
	}

	async function open(o: IOpen = {}) {
		const key = `/ws/ANYAG-0001#agent-${Math.random()}`;
		keys.push(key);
		const live = aiAgentLiveRuns.start(key, 0, store.add(new CancellationTokenSource()));
		const asked: IPermissionRequest[] = [];
		const ran: string[] = [];
		const lines: IRunLogRaw[] = [];
		const progress: string[] = [];
		const callIds: string[] = [];
		const context: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.change'], who: 'This AI Agent', whereToAdd: 'the card' };
		const run = await openCardRun({
			credentials,
			transport: new FakeLlmTransport(r => o.replies?.(r) ?? { text: '' }),
			tools: {
				getTool: toolData,
				invokeTool: async inv => {
					callIds.push(inv.callId);
					return { content: [{ kind: 'text', value: JSON.stringify({ status: 'success', action: 'created', module: { id: inv.parameters.module_id, name: inv.parameters.module_id } }) }] };
				}
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context,
				run: async (toolId, args, _token, ctx) => {
					ran.push(`${toolId} ${args.path ?? args.command}`);
					return o.run?.(toolId, args, ctx ?? context) ?? readResult(args.path);
				},
				...(o.missing ? {
					checkReferences: async (q: IReferenceQuery) => [{ folder: '/p', paths: q.paths.map(p => ({ path: p.path, state: o.missing!.includes(p.path) ? 'missing' as const : 'found' as const })), names: [] }]
				} : {})
			},
			...(o.answer ? { askPermission: async (r: IPermissionRequest) => { asked.push(r); return o.answer!(r); } } : {})
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-max', agentTools: ['files.read', 'files.change'], agentMaxSteps: 0, ...o.config }),
			cardLabel: 'Builder',
			cardKey: key,
			ticket: { id: 'ANYAG-0001', title: 'T', path: '/ANYAG-0001', folder: '/ws/ANYAG-0001' },
			workspace: { folder: '/ws', code: 'ANYAG' },
			goal: 'Build it.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...(o.protection ? { protection: o.protection } : {}),
			runLog: { add: raw => lines.push(raw), setSecret: () => { } },
			onLogProblem: err => { throw err; },
			onProgress: m => progress.push(m)
		}, live, Date.now());
		if (run.failed) {
			throw new Error(run.failed.error);
		}
		return { run, live, asked, ran, lines, progress, callIds, a: run.makeWorker('T1', 'executor'), b: run.makeWorker('T2', 'executor') };
	}

	// (both models call their first call "call_0")
	const call = (name: string, args: Record<string, unknown>): IAgentToolCall => ({ id: 'call_0', name, args });
	const read = (path: string) => call('anyagent_read_file', { path });
	const invoke = (w: ICardWorker, c: IAgentToolCall) => w.invokeTool(c, CancellationToken.None);
	/** One model turn with one call, as the loop reports it. */
	const turn = async (w: ICardWorker, step: number, c: IAgentToolCall) => {
		w.onEvent({ kind: 'step_start', step });
		w.onEvent({ kind: 'tool_call', step, call: c });
		const outcome = await invoke(w, c);
		w.onEvent({ kind: 'tool_result', step, call: c, outcome, durationMs: 1 });
		return outcome;
	};

	test('the same file read in both is no repetition; a repetition in one is no stall of the other', async () => {
		const { a, b, ran } = await open();
		assert.ok(!(await turn(a, 1, read('a.ts'))).blocked);
		assert.ok(!(await turn(b, 1, read('first.ts'))).blocked);
		assert.ok(!(await turn(b, 2, read('a.ts'))).blocked, 'the other conversation has not seen it');
		assert.deepStrictEqual(ran, ['anyagent_read_file a.ts', 'anyagent_read_file first.ts', 'anyagent_read_file a.ts']);
		// a reads the same file again and again, b goes on
		for (let step = 2; step <= 7; step++) {
			assert.ok((await turn(a, step, read('a.ts'))).blocked);
			assert.ok(!(await turn(b, step + 1, read(`b${step}.ts`))).blocked);
		}
		assert.match(a.noProgress.repeated()!.join(), /^anyagent_read_file .*a\.ts.* \(6 times\)$/);
		assert.deepStrictEqual([a.noProgress.repeating(), b.noProgress.repeated(), b.noProgress.repeating()], [true, undefined, false]);
		// the model is told the step of its own conversation, not the one of the run
		assert.match((await turn(b, 9, read('a.ts'))).text, /at step 2 of this answer/);
		// a change of approach of one starts only its own count again
		a.noProgress.restart();
		assert.deepStrictEqual([a.noProgress.repeating(), b.noProgress.repeating()], [false, true]);
		// what one model still holds says nothing about the other
		a.noProgress.bind(() => false);
		b.noProgress.bind(() => true);
		assert.ok(!(await turn(a, 8, read('a.ts'))).blocked, 'lost: it is read again');
		assert.ok((await turn(b, 10, read('a.ts'))).blocked);
		assert.deepStrictEqual([a.filesRead(), b.filesRead().slice(0, 2), b.filesRead().slice(-2)], [['a.ts'], ['b7.ts', 'b6.ts'], ['a.ts', 'first.ts']]);
	});

	test('a file one of them changed can be read again by the other', async () => {
		const { a, b } = await open();
		await turn(a, 1, read('a.ts'));
		await turn(b, 1, read('a.ts'));
		assert.ok((await turn(a, 2, read('a.ts'))).blocked);
		await turn(b, 2, call('anyagent_edit_file', { path: 'a.ts', old_text: 'x', new_text: 'y' }));
		assert.ok(!(await turn(a, 3, read('a.ts'))).blocked, 'it is not the same any more');
	});

	test('equal turn numbers and equal call ids: thinking, text, parameters and steps stay with their conversation', async () => {
		const { a, b, live, lines, progress, callIds } = await open({ config: { agentTools: ['templates.create', 'templates.change'] } });
		const [bug, task] = ['bug', 'task'].map(id => call('anyagent_generate_custom_module', { module_id: id }));
		a.onEvent({ kind: 'step_start', step: 1 });
		b.onEvent({ kind: 'step_start', step: 1 });
		for (const part of ['one', 'two']) {
			for (const [w, who] of [[a, 'a'], [b, 'b']] as const) {
				w.onEvent({ kind: 'thinking', step: 1, text: `${who} thinks ${part}. ` });
				w.onEvent({ kind: 'text_delta', step: 1, text: `${who} says ${part}. ` });
			}
		}
		a.onEvent({ kind: 'tool_call', step: 1, call: bug });
		b.onEvent({ kind: 'tool_call', step: 1, call: task });
		const [ofA, ofB] = await Promise.all([invoke(a, bug), invoke(b, task)]);
		b.onEvent({ kind: 'tool_result', step: 1, call: task, outcome: ofB, durationMs: 1 });
		a.onEvent({ kind: 'tool_result', step: 1, call: bug, outcome: ofA, durationMs: 1 });
		// the first turn of the second conversation is the second turn of the run
		const module = (id: string) => JSON.stringify({ module_id: id, workspace_id: 'ANYAG', auto_open: false });
		assert.deepStrictEqual(live.trace.map(t => [t.step, t.kind, t.args ?? t.text]), [
			[1, 'thinking', 'a thinks one. a thinks two.'], [1, 'text', 'a says one. a says two.'],
			[2, 'thinking', 'b thinks one. b thinks two.'], [2, 'text', 'b says one. b says two.'],
			[2, 'tool', module('task')], [1, 'tool', module('bug')]
		]);
		assert.deepStrictEqual([live.step, live.toolCalls], [2, 2]);
		assert.deepStrictEqual(progress, ['Step 1', 'Step 2', 'Step 1 · anyagent_generate_custom_module', 'Step 2 · anyagent_generate_custom_module']);
		// the log of the run: each result belongs to its own call (step 1: of a, step 2: of b)
		assert.deepStrictEqual(lines.filter(l => l.line.t === 'step').map(l => [l.line.step, l.line.turn, (l.call?.args as Record<string, unknown>).module_id]), [[2, 2, 'task'], [1, 1, 'bug']]);
		assert.deepStrictEqual(callIds, ['T1/call_0', 'T2/call_0'], 'the tools see two calls');
		// what a turn without a call thought is still there at the end of the run
		a.onEvent({ kind: 'step_start', step: 2 });
		b.onEvent({ kind: 'step_start', step: 2 });
		b.onEvent({ kind: 'thinking', step: 2, text: 'b is done' });
		a.onEvent({ kind: 'thinking', step: 2, text: 'a is done' });
		assert.deepStrictEqual(live.trace.length, 6);
	});

	test('equal call ids: the steps of the explore helper are under the call that asked it, and a question is asked once per conversation', async () => {
		const { a, b, live } = await open({
			replies: r => {
				const said = JSON.stringify(r.body.messages);
				const what = /Where is (\w+)\?/.exec(said)![1];
				return { text: `Answer: ${what} is in ${what}.ts\nEvidence:\n- ${what}.ts:1: x\nCONFIDENCE: not sure`, usage: { input: 10, output: 1 } };
			}
		});
		const [alpha, beta] = ['alpha', 'beta'].map(what => call(EXPLORE_TOOL, { question: `Where is ${what}?` }));
		for (const [w, c] of [[a, alpha], [b, beta]] as const) {
			w.onEvent({ kind: 'step_start', step: 1 });
			w.onEvent({ kind: 'tool_call', step: 1, call: c });
		}
		const [ofA, ofB] = await Promise.all([invoke(a, alpha), invoke(b, beta)]);
		b.onEvent({ kind: 'tool_result', step: 1, call: beta, outcome: ofB, durationMs: 1 });
		a.onEvent({ kind: 'tool_result', step: 1, call: alpha, outcome: ofA, durationMs: 1 });
		assert.deepStrictEqual(live.trace.map(t => [t.step, t.sub ? 'helper' : t.tool, /\b(alpha|beta)\b/.exec(`${t.args} ${t.text}`)?.[1]]), [
			[2, EXPLORE_TOOL, 'beta'], [2, 'helper', 'beta'], [1, EXPLORE_TOOL, 'alpha'], [1, 'helper', 'alpha']
		]);
		// the helper was not sure: the same conversation does not ask it again, the other one may
		assert.match((await turn(a, 2, alpha)).text, /Not run again/);
		assert.ok(!/Not run again/.test((await turn(b, 2, alpha)).text));
	});

	test('equal call ids: a submitted answer and what is wrong with it stay with their conversation', async () => {
		const { a, b, live } = await open({ config: { agentAnswerFormat: 'json', agentAnswerSchema: '{"type":"object","required":["open"]}' } });
		const submit = (answer: unknown) => call('submit_final_answer', { answer });
		// 100 steps of 10 s are not 5 hours: the check of the answer says so
		const wrong = submit({ open: '100 steps x 10 s per step = 5 hours' });
		const fine = submit({ open: 2 });
		for (const [w, c] of [[a, wrong], [b, fine]] as const) {
			w.onEvent({ kind: 'step_start', step: 1 });
			w.onEvent({ kind: 'tool_call', step: 1, call: c });
		}
		const ofA = await invoke(a, wrong);
		const ofB = await invoke(b, fine);
		assert.deepStrictEqual([ofA.final, ofB.final], [undefined, true]);
		b.onEvent({ kind: 'tool_result', step: 1, call: fine, outcome: ofB, durationMs: 1 });
		a.onEvent({ kind: 'tool_result', step: 1, call: wrong, outcome: ofA, durationMs: 1 });
		assert.deepStrictEqual(live.trace.map(t => [t.step, t.tool ?? t.sub?.tool]), [[2, 'submit_final_answer'], [1, 'submit_final_answer'], [1, ANSWER_CHECK]]);
		await turn(a, 2, submit({ closed: 1 }));
		await turn(a, 3, call('report_goal_not_reached', { reason: 'no access' }));
		const [endOfA, endOfB] = [a.end(), b.end()];
		assert.deepStrictEqual([endOfA.jsonAnswer, endOfA.schemaProblem, endOfA.notReached], [undefined, 'answer must have "open"', 'no access']);
		assert.deepStrictEqual([endOfB.jsonAnswer, endOfB.schemaProblem, endOfB.notReached], [{ value: { open: 2 } }, undefined, undefined]);
	});

	test('equal call ids: a step that touched a protected location is left out only where it happened', async () => {
		// (which files are protected is not under test)
		const protection = new class extends RunLogProtection {
			override async judge(c: IRunLogCall): Promise<boolean> { return !!c.protected || (typeof c.args === 'object' && c.args.path === 'vault.txt'); }
		}();
		const { a, b, live } = await open({
			protection,
			answer: () => ({ answer: 'deny' }),
			run: (_tool, args) => args.path === 'ask.txt' ? { text: '{"success":false}', isError: true, ask: { kind: 'protected', hit: { entry: 'p1', path: '/p/ask.txt' }, neutralFolder: '' } }
				: args.whole_text ? { text: JSON.stringify({ success: true, text: 'x' }), isError: false } : readResult(args.path)
		});
		// one asks for a protected file, then writes a text copied from one; the other works on ordinary files
		await turn(a, 1, read('ask.txt'));
		await turn(b, 1, read('b.ts'));
		await turn(a, 2, call('anyagent_write_file', { path: 'a.md', content: { copy: { file: 'vault.txt' } } }));
		await turn(b, 2, call('anyagent_write_file', { path: 'b.md', content: 'y' }));
		assert.deepStrictEqual(live.trace.filter(t => t.tool).map(t => [t.step, t.args]), [
			[1, PROTECTED_NOT_RECORDED], [2, '{"path":"b.ts"}'], [3, PROTECTED_NOT_RECORDED], [4, '{"path":"b.md","content":"y"}']
		]);
	});

	test('what the user allows in one holds in the other; a question has the turn of the call that asks', async () => {
		const { a, b, live, asked, progress, run } = await open({ answer: () => ({ answer: 'always' }) });
		const list = call('anyagent_list_custom_modules', {});
		a.onEvent({ kind: 'step_start', step: 1 });
		b.onEvent({ kind: 'step_start', step: 1 });
		assert.ok(!(await invoke(a, list)).isError);
		assert.deepStrictEqual(asked.map(r => r.missing), ['templates.read']);
		assert.ok(!(await invoke(b, list)).isError);
		assert.strictEqual(asked.length, 1, 'not asked again');
		// b's turn began last, but a asked
		assert.ok(progress.includes('Step 1 · Waiting for your permission'));
		assert.deepStrictEqual(live.trace.map(t => [t.step, t.kind]), [[1, 'notice']]);
		assert.strictEqual(live.permissionRequest, undefined);
		assert.strictEqual(run.trace, live.trace);
	});

	test('"Don\'t ask again in this run" holds for both', async () => {
		const { a, b, asked } = await open({
			answer: () => ({ answer: 'once', noWaitAgain: true }),
			run: (_tool, args, ctx) => ctx.protectedWaitMs === 0 ? readResult(args.path) : { text: '{"success":false,"error":"waiting"}', isError: true, ask: { kind: 'wait', entries: ['p1'], waitMs: 10_000, level: 'read' } }
		});
		assert.ok(!(await turn(a, 1, read('a.ts'))).isError);
		assert.ok(!(await turn(b, 1, read('b.ts'))).isError);
		assert.deepStrictEqual(asked.map(r => r.kind), ['wait']);
	});

	test('what one changed is no evidence for the claim of the other, but it is in the list of the run', async () => {
		const { a, b, live } = await open({
			run: (_tool, args) => ({ text: JSON.stringify({ success: true, path: args.path }), isError: false, file: { path: `/p/${args.path}`, before: 'old', after: 'new' } })
		});
		await turn(a, 1, call('anyagent_edit_file', { path: 'src/login.ts', old_text: 'old', new_text: 'new' }));
		assert.deepStrictEqual(live.changes.map(c => `${c.kind} ${c.id}`), ['file_changed /p/src/login.ts']);
		assert.strictEqual(a.did().list, '1. Changed file src/login.ts\n2. Tools called: anyagent_edit_file');
		assert.strictEqual(b.did().list, 'Nothing: no tool was called and nothing was changed.');
		assert.deepStrictEqual([a.did().calls.succeeded, a.did().calls.changedNames?.length, b.did().calls.succeeded, b.did().calls.changedNames], [1, 1, 0, []]);
		const check = (w: ICardWorker, text: string) => w.checkText(text, CancellationToken.None);
		const claim = '- src/login.ts: done';
		assert.strictEqual(await check(a, claim), undefined);
		assert.match((await check(b, claim))!, /src\/login\.ts is done, but no commit, diff or file change of this run shows/);
		// said once: after that it is a notice; the other conversation has a count of its own
		assert.strictEqual(await check(b, claim), undefined);
		assert.strictEqual(live.notices.length, 1);
		assert.match((await check(a, '- src/other.ts: done'))!, /src\/other\.ts is done, but/);
		await turn(b, 1, call('anyagent_edit_file', { path: 'src/other.ts', old_text: 'old', new_text: 'new' }));
		assert.deepStrictEqual(live.changes.map(c => c.id), ['/p/src/login.ts', '/p/src/other.ts']);
		assert.strictEqual(b.did().list, '1. Changed file src/other.ts\n2. Tools called: anyagent_edit_file');
	});

	test('a document is checked with the text of the conversation that wrote it', async () => {
		const { a, b } = await open({
			missing: ['src/gone.ts'],
			run: (_tool, args) => ({ text: JSON.stringify({ success: true, path: args.path }), isError: false, file: { path: `/p/${args.path}`, after: 'See `src/gone.ts`.' } })
		});
		await turn(a, 1, call('anyagent_write_file', { path: 'docs/plan.md', content: 'x' }));
		assert.strictEqual(await b.checkText('Nothing to add.', CancellationToken.None), undefined);
		assert.match((await a.checkText('The plan is written.', CancellationToken.None))!, /src\/gone\.ts/);
	});

	test('nobody can be asked: refusals end only the conversation that goes on after them', async () => {
		const refused = refusalResultFor({ whereToAdd: 'the card' }, { kind: 'folder', missing: '/out', whereToAdd: 'the card', error: 'Refused: /out is not allowed.' });
		const { a, b } = await open({ run: (_tool, args) => String(args.path).startsWith('/out') ? { text: refused, isError: true } : readResult(args.path) });
		const finals: (boolean | undefined)[] = [];
		for (let step = 1; step <= 3; step++) {
			finals.push((await turn(a, step, read(`/out/${step}.ts`))).final);
			assert.ok(!(await turn(b, step, read(`b${step}.ts`))).final);
		}
		assert.deepStrictEqual(finals, [undefined, undefined, true]);
		const [endOfA, endOfB] = [a.end(), b.end()];
		assert.deepStrictEqual([endOfA.accessStopped, endOfA.access.refusals.length, endOfB.accessStopped, endOfB.access.refusals.length], [true, 3, false, 0]);
	});

	test('a call the user ran again goes to its own conversation, until that one ends', async () => {
		const { a, b, live } = await open({ answer: () => ({ answer: 'once' }), run: (_tool, args) => ({ ...readResult(args.path), leftOut: ['p1'] }) });
		await turn(a, 1, read('a.ts'));
		await turn(b, 1, read('b.ts'));
		const [againA, againB] = live.leftOut!.map(key => leftOutCallOf(key)!.rerun);
		assert.match(await againA(['p1']), /^Ran again/);
		assert.deepStrictEqual([b.takeToolExchanges().length, a.takeToolExchanges().map(x => x.args.path), a.takeToolExchanges().length], [0, ['a.ts'], 0]);
		a.end();
		assert.match(await againA(['p1']), /has ended/);
		assert.match(await againB(['p1']), /^Ran again/);
		assert.deepStrictEqual(b.takeToolExchanges().map(x => x.args.path), ['b.ts']);
	});

	test('the screen: the text of the conversation that answers, the tokens of both, the number of the newest turn', async () => {
		const { a, b, live } = await open();
		const answers = { answers: true };
		const usage = (input: number, output: number, all: number, cached?: number): AgentLoopEvent => ({ kind: 'usage', step: 1, usage: { input, output, ...(cached ? { cached } : {}) }, total: { input: all, output: all } });
		a.onEvent({ kind: 'step_start', step: 1 }, answers);
		a.onEvent({ kind: 'text_delta', step: 1, text: 'The ' }, answers);
		b.onEvent({ kind: 'step_start', step: 1 }, {});
		b.onEvent({ kind: 'text_delta', step: 1, text: 'work' }, {});
		a.onEvent({ kind: 'text_delta', step: 1, text: 'answer' }, answers);
		assert.deepStrictEqual([live.text, live.step], ['The answer', 2]);
		a.onEvent(usage(100, 10, 110));
		b.onEvent(usage(50, 5, 55, 20));
		a.onEvent(usage(200, 20, 330));
		assert.deepStrictEqual([live.tokens, live.cached], [385, 20]);
		// what the other one wrote is in the steps
		b.onEvent({ kind: 'tool_call', step: 1, call: read('a.ts') }, {});
		assert.deepStrictEqual([live.text, live.trace.map(t => [t.step, t.text])], ['The answer', [[2, 'work']]]);
	});
});
