/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { IAgentLoopProvider, IAgentLoopResult } from '../../common/agentLoop.js';
import { AGENT_FOLD_AT_CHARS, AGENT_LONG_RUN_STUBS, AGENT_NOTES_SYSTEM_PROMPT, AgentLogItem } from '../../common/agentLongRun.js';
import { charsPerToken, contextChars, FOLD_AT_CONTEXT, keptReadsBudget, readsToKeep } from '../../common/contextLimits.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { aiAgentRunStatus } from '../../common/aiAgentOutput.js';
import { IAiAgentProgress, pickAiAgentProgress } from '../../common/aiAgentProgress.js';
import { IIntentTimeline, IntentTracker, MAX_STALLS_PER_ITEM, timelineText } from '../../common/intentPlan.js';
import { IRunLogRaw } from '../../common/aiAgentRunRecorder.js';
import { FileProgress } from '../../common/fileProgress.js';
import { LOST_REREADS_FREE, NO_PROGRESS_NOTE, NoProgressTracker, RepeatedFileReads } from '../../common/repeatFileReads.js';
import { createLlmAdapter, runAgentLoop } from '../../browser/agentLoopEngine.js';
import { ITEMS_LEFT_NOTICE, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { contextTokensIn } from '../../browser/modelContext.js';
import { FakeLlmTransport, IRecordedRequest, isReplanRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-247: an AI Agent run whose calls bring nothing new changes its approach and goes on; an item that stays stuck is
 * set aside and tried again later; the run ends for it only after a fixed number of stalls; and the model may read again
 * whatever it no longer has in full.
 */
suite('CI-247 change the approach and go on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const read = (path: string, more: Record<string, unknown> = {}): ScriptedReply => ({ tools: [{ name: 'anyagent_read_file', args: { path, ...more } }] });
	const write = (path: string, more: Record<string, unknown> = {}): ScriptedReply => ({ tools: [{ name: 'anyagent_write_file', args: { path, content: 'done', ...more } }] });
	const met = { step_why: 'w', step_expect: 'e', last_result: 'met: ok', last_progress: 'forward', last_decision: 'continue: ok' };
	const planOf = (...titles: string[]): ScriptedReply => ({ text: JSON.stringify({ items: titles.map(title => ({ title, done_when: `${title} is there` })), order: titles.map((_, i) => i + 1) }) });
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);
	const isNotes = (r: IRecordedRequest) => String(msgs(r)[0].content) === AGENT_NOTES_SYSTEM_PROMPT;
	const lastUser = (r: IRecordedRequest) => String(msgs(r).filter(m => m.role === 'user').at(-1)!.content);

	interface ICardRun {
		readonly replies: (r: IRecordedRequest, n: number) => ScriptedReply;
		readonly plan?: (r: IRecordedRequest, n: number) => ScriptedReply;
		readonly own?: boolean;
		readonly models?: readonly Record<string, unknown>[];
		readonly config?: IAiAgentConfig;
		readonly resume?: IAiAgentProgress;
		readonly goal?: string;
		readonly fileChars?: number;
	}

	async function runCard(o: ICardRun) {
		const transport = new FakeLlmTransport(o.replies, { plan: o.plan ?? (r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Write the file from what you have.","why":"reading again brings nothing"}' } : planOf('Write out.txt')), stepFields: 'fill', ...(o.models ? { models: o.models } : {}) });
		const cred: IAgentCredential = { id: 'c1', name: 'K', providerId: 'custom-openai', customUrl: o.own ? 'http://127.0.0.1:9/v1' : 'https://llm.example.com/v1', createdAt: 0, cachedModels: ['big'] };
		const calls: string[] = [];
		const disk = new Map<string, string>();
		const logged: IRunLogRaw[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'big', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {}, start_line: {}, end_line: {} } } }),
				invokeTool: async () => ({ content: [{ kind: 'text', value: '{"success": true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: ['files.read', 'files.create'], who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => {
					calls.push(`${toolId} ${args.path}`);
					if (toolId === 'anyagent_write_file') {
						const path = String(args.path);
						if (path.includes('refused')) {
							return { text: JSON.stringify({ success: false, error: 'read-only file' }), isError: true };
						}
						const before = disk.get(path);
						disk.set(path, String(args.content));
						return { text: JSON.stringify({ success: true, path }), isError: false, file: { path, before, after: String(args.content) } };
					}
					const body = `${args.path} `.repeat(Math.ceil((o.fileChars ?? 60) / (String(args.path).length + 1)));
					return { text: toolId === 'anyagent_read_file' ? JSON.stringify({ success: true, path: args.path, lines: '1-10 of 10', content: body }) : JSON.stringify({ success: true, path: args.path }), isError: false };
				}
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools: ['files.read', 'files.create'], agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'big', agentMaxSteps: 0, ...o.config }),
			cardLabel: 'AI Agent', cardKey: `/ws/U1-0001#agent-${Math.random()}`,
			ticket: { id: 'U1-0001', title: 'T', path: '/U1-0001', folder: '/ws/U1-0001' }, workspace: { folder: '/ws', code: 'U1' },
			goal: o.goal ?? 'Write out.txt from a.txt.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None,
			runLog: { add: raw => { logged.push(raw); }, setSecret: () => { } },
			...(o.resume ? { resume: o.resume } : {})
		});
		return { record, transport, calls, logged };
	}
	const replans = (t: IIntentTimeline | undefined) => (t?.entries ?? []).flatMap(e => e.k === 'replan' ? [e] : []);

	test('3 repeats: a gentle note; 6: one change of approach that names the repeated calls, the tools stay on and the run finishes its work', async () => {
		const { record, transport, calls } = await runCard({ replies: (_r, n) => n < 7 ? read('/proj/a.txt', met) : n === 7 ? write('/proj/out.txt', met) : { text: 'Written.' } });
		assert.deepStrictEqual(calls, ['anyagent_read_file /proj/a.txt', 'anyagent_write_file /proj/out.txt']);
		assert.strictEqual(record.stopReason, 'done');
		assert.strictEqual(record.output, 'Written.');
		const results = record.trace.filter(t => t.kind === 'blocked');
		assert.strictEqual(results.length, 6);
		const toolTexts = msgs(transport.requests.at(-1)!).filter(m => m.role === 'tool').map(m => String(m.content));
		assert.strictEqual(toolTexts.filter(t => t.includes(NO_PROGRESS_NOTE)).length, 1, 'one note, at the third repeat');
		assert.ok(toolTexts[3].includes(NO_PROGRESS_NOTE));
		assert.doesNotMatch(NO_PROGRESS_NOTE, /answer now/i);
		const re = transport.planRequests.filter(isReplanRequest);
		assert.strictEqual(re.length, 1, 'one re-plan for one stall');
		assert.match(lastUser(re[0]), /anyagent_read_file \{"path":"\/proj\/a\.txt"\} \(6 times\)/);
		assert.match(lastUser(transport.requests[7]), /Write the file from what you have\.[\s\S]*brought nothing new:\n- anyagent_read_file .*\(6 times\)/);
		assert.ok(transport.requests.every(r => !!r.body.tools), 'the tools stay on');
		assert.deepStrictEqual(replans(record.intent).map(e => [e.approach, e.capped, e.aside]), [['Write the file from what you have.', undefined, undefined]]);
	});

	test('bound, one item: a model that repeats for ever stops after 5 stalls (30 repeats); 4 re-plan calls; the end says what is not done; Continue works', async () => {
		const { record, transport, calls } = await runCard({ replies: r => r.body.tools ? read('/proj/a.txt', met) : { text: 'I read a.txt.' } });
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(record.toolCalls, 31, '1 read, 5 x 6 repeats');
		assert.strictEqual(transport.planRequests.filter(isReplanRequest).length, 4);
		assert.deepStrictEqual(replans(record.intent).map(e => e.back ?? (e.capped ? 'capped' : e.aside ? 'aside' : 'change')), ['change', 'change', 'only', 'change', 'capped'], 'the only item is not set aside');
		assert.strictEqual(record.stopReason, 'no_progress');
		assert.strictEqual(record.goalNotReached, true);
		assert.match(String(record.output), /I read a\.txt\.\n\nNot finished:\n1\. item 1 \(Write out\.txt\): no progress after 2 rounds with 4 changes of approach/);
		assert.deepStrictEqual(aiAgentRunStatus(record), { state: 'goal_not_reached', label: 'Goal not reached' });
		// Continue: the item gets a fresh round
		const saved = pickAiAgentRunRecord(JSON.parse(JSON.stringify(record)))!.progress!;
		assert.strictEqual(saved.plan?.items[0].state, 'aside');
		const next = await runCard({ resume: saved, replies: (_r, n) => n === 0 ? write('/proj/out.txt', met) : { text: 'Written now.' } });
		assert.deepStrictEqual(next.calls, ['anyagent_write_file /proj/out.txt']);
		assert.strictEqual(next.record.stopReason, 'done');
		assert.ok(next.transport.planRequests.every(isReplanRequest), 'no new plan call: the plan goes on');
	});

	test('bound, 3 items: at most 15 stalls (90 repeats) and 12 re-plan calls', async () => {
		const { record, transport } = await runCard({ goal: 'A, B and C.', plan: r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Other way."}' } : planOf('A', 'B', 'C'), replies: r => r.body.tools ? read('/proj/a.txt', met) : { text: 'Nothing done.' } });
		assert.strictEqual(record.stopReason, 'no_progress');
		assert.strictEqual(record.toolCalls, 91);
		assert.strictEqual(transport.planRequests.filter(isReplanRequest).length, 12);
		assert.deepStrictEqual(record.intent?.items.map(i => i.state), ['failed', 'failed', 'failed']);
	});

	test('bound without a plan: 4 changes of approach by message, the 5th stall ends the run', async () => {
		const own: IAgentLoopProvider = { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' };
		const transport = new FakeLlmTransport(r => r.body.tools ? read('/a') : { text: 'So far.' });
		const t = new NoProgressTracker();
		let calls = 0;
		const result: IAgentLoopResult = await runAgentLoop(transport, { provider: own, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: 'anyagent_read_file', description: 'r', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: Infinity }, {
			invokeTool: async c => { calls++; t.onResult(c.name, 'same', false, c.args); return { text: 'same' }; },
			noProgress: { repeated: () => t.repeated, restart: () => t.restart(), bind: h => t.bind(h) }
		}, CancellationToken.None);
		assert.strictEqual(calls, 31);
		assert.strictEqual(result.stopReason, 'no_progress');
		assert.strictEqual(msgs(transport.requests.at(-1)!).filter(m => m.role === 'user' && String(m.content).startsWith('CHANGE YOUR APPROACH')).length, 4);
	});

	test('a stuck item is set aside, the next one is done, then the run comes back with what was tried and finishes it', async () => {
		let back = false;
		const { record, transport, calls } = await runCard({
			goal: 'Write a and b.',
			plan: r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Another way."}' } : planOf('Write a', 'Write b'),
			replies: r => {
				const text = lastUser(r);
				back = back || text.includes('BACK TO item 1');
				const written = r.body.messages && JSON.stringify(r.body.messages);
				if (String(written).includes('out-a.txt')) {
					return { text: 'Both are written.' };
				}
				if (back) {
					return write('/proj/out-a.txt', { ...met, plan_item: 1 });
				}
				if (String(written).includes('was set aside') || String(written).includes('set aside')) {
					return String(written).includes('out-b.txt') ? read('/proj/b.txt', { ...met, plan_item: 2, item_done: '2: b is written' }) : write('/proj/out-b.txt', { ...met, plan_item: 2 });
				}
				return read('/proj/a.txt', { ...met, plan_item: 1 });
			}
		});
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.deepStrictEqual(calls.filter(c => c.startsWith('anyagent_write')), ['anyagent_write_file /proj/out-b.txt', 'anyagent_write_file /proj/out-a.txt']);
		assert.deepStrictEqual(replans(record.intent).map(e => [e.item, e.back ?? (e.capped ? 'capped' : e.aside ? 'aside' : 'change')]), [[1, 'change'], [1, 'change'], [1, 'aside'], [1, 'return']]);
		const last = transport.planRequests.filter(isReplanRequest).at(-1)!;
		assert.match(lastUser(last), /approach: Another way\./, 'the fresh approach is asked for with everything tried');
		const text = timelineText(record.intent!);
		assert.match(text, /Set aside for later/);
		assert.match(text, /Back to this item with a fresh approach: Another way\./);
	});

	/** Repeats for ever; after every 6 repeats one write of `next(k)`. */
	const stallAndWrite = (next: (k: number) => ScriptedReply, more: Record<string, unknown> = {}) => {
		let n = 0;
		let k = 0;
		return (r: IRecordedRequest): ScriptedReply => !r.body.tools ? { text: 'Stopped.' } : n++ === 0 ? read('/proj/a.txt', { ...met, ...more }) : (n - 1) % 7 === 0 ? next(k++) : read('/proj/a.txt', { ...met, ...more });
	};
	const kinds = (t: IIntentTimeline | undefined) => replans(t).map(e => e.back ?? (e.capped ? 'capped' : e.aside ? 'aside' : 'change'));

	test('a real change of a file starts the changes of approach again; the total of 20 stalls ends the run anyway', async () => {
		assert.strictEqual(MAX_STALLS_PER_ITEM, 20);
		const { record, transport } = await runCard({ replies: stallAndWrite(k => write('/proj/out.txt', { ...met, content: `text ${k}` })) });
		assert.strictEqual(record.stopReason, 'no_progress');
		assert.deepStrictEqual(kinds(record.intent), [...Array(19).fill('change'), 'capped'], 'every change is a first one: never set aside, never a second round');
		assert.strictEqual(transport.planRequests.filter(isReplanRequest).length, 19);
		assert.strictEqual(record.trace.filter(t => t.kind === 'blocked').length <= 20 * 6, true);
		assert.match(String(record.output), /Not finished:\n1\. item 1 \(Write out\.txt\): no progress 20 times in this run/);
		// Continue: a fresh round, with a fresh total
		const next = await runCard({ resume: record.progress, replies: stallAndWrite(() => read('/proj/a.txt', met)) });
		assert.deepStrictEqual(kinds(next.record.intent), ['return', 'change', 'capped']);
	});

	test('no new start for a write with the same content, a content the file had before, or a failed write', async () => {
		for (const next of [
			() => write('/proj/out.txt', { ...met, content: 'same' }),
			(k: number) => write('/proj/out.txt', { ...met, content: k % 2 ? 'A' : 'B' }),
			(k: number) => write('/proj/refused.txt', { ...met, content: `text ${k}` })
		]) {
			let first = true;
			const script = stallAndWrite(next);
			// the first writes happen before any stall, so nothing in the loop is new later
			const { record } = await runCard({ replies: (r, n) => first && n < 2 ? next(n) : (first = false, script(r)) });
			assert.strictEqual(record.stopReason, 'no_progress');
			assert.deepStrictEqual(kinds(record.intent), ['change', 'change', 'only', 'change', 'capped']);
		}
	});

	test('a set-aside item that changes files on its return gets its changes of approach again; the change counts for its own item only', () => {
		const t = new IntentTracker({ items: [{ title: 'A', doneWhen: 'x' }, { title: 'B', doneWhen: 'y' }], order: [1, 2] }, undefined, false, true);
		let step = 0;
		const work = (item: number, change: boolean) => {
			const i = t.onCall('anyagent_write_file', { item, why: 'w' }, ++step, { path: 'f' });
			t.onResult(i, 'ok');
			if (change) {
				t.onRealChange(i);
			}
		};
		const stall = () => t.startReplan(t.replanDue(true)!.item, 'r', true);
		work(1, false);
		assert.deepStrictEqual([stall(), stall(), stall()], ['call', 'call', 'aside']);
		work(2, true);
		assert.strictEqual(t.replansOf(1), 2, 'a change for item 2 gives item 1 nothing');
		t.onCall('x', { item: 2, done: { item: 2, evidence: 'ok' } }, ++step);
		assert.strictEqual(t.takeReturn(true), 1);
		work(1, false);
		assert.strictEqual(t.replansOf(1), 1);
		work(1, true);
		assert.strictEqual(t.replansOf(1), 0);
		assert.deepStrictEqual([stall(), stall()], ['call', 'call']);
	});

	test('without a plan: a real change starts the 4 changes again; the 20th stall ends the run', async () => {
		const run = async (realChange: boolean) => {
			const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' };
			const t = new NoProgressTracker();
			let stalls = 0;
			const transport = new FakeLlmTransport(r => r.body.tools ? read('/a') : { text: 'So far.' });
			const result = await runAgentLoop(transport, { provider, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: 'anyagent_read_file', description: 'r', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: Infinity }, {
				invokeTool: async c => { t.onResult(c.name, 'same', false, c.args); return { text: 'same', ...(realChange ? { realChange } : {}) }; },
				noProgress: { repeated: () => { const r = t.repeated; stalls += r ? 1 : 0; return r; }, restart: () => t.restart() }
			}, CancellationToken.None);
			return [result.stopReason, stalls];
		};
		assert.deepStrictEqual(await run(false), ['no_progress', 5]);
		assert.deepStrictEqual(await run(true), ['no_progress', 20]);
	});

	test('edits of one file with the same tool result but new contents are no repeats', async () => {
		const { record } = await runCard({ replies: (_r, n) => n < 12 ? write('/proj/out.txt', { ...met, content: `text ${n}` }) : { text: 'Done.' } });
		assert.strictEqual(record.stopReason, 'done');
		assert.deepStrictEqual(kinds(record.intent), []);
	});

	test('file progress: only a content a file did not have before in the run', () => {
		const p = new FileProgress();
		assert.deepStrictEqual([
			p.changed([]), p.changed([{ path: 'a', before: '1', after: '1' }]), p.changed([{ path: 'a', before: '1', after: '2' }]),
			p.changed([{ path: 'a', before: '2', after: '1' }]), p.changed([{ path: 'n', after: 'x' }]), p.changed([{ path: 'n', before: 'x' }]),
			p.changed([{ path: 'a', before: '1' }]), p.changed([{ path: 'a', before: '1', after: '2' }, { path: 'b', before: '1', after: '2' }])
		], [false, false, true, false, true, false, true, true]);
	});

	test('an answer while an item is still set aside goes back to that item first', async () => {
		let answers = 0;
		const { record } = await runCard({
			goal: 'A and B.', plan: r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Another way."}' } : planOf('A', 'B'),
			replies: r => {
				const all = JSON.stringify(r.body.messages);
				if (!all.includes('set aside')) {
					return read('/proj/a.txt', { ...met, plan_item: 1 });
				}
				return answers++ === 0 ? { text: 'B is done, A is not.' } : { text: 'Both are done.' };
			}
		});
		assert.strictEqual(answers, 2);
		assert.strictEqual(record.output, 'Both are done.');
		assert.ok(replans(record.intent).some(e => e.back === 'return'));
	});

	test('Continue keeps the set-aside items and the round of each item; the limits of the user still stop the run', async () => {
		const plan = (r: IRecordedRequest) => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Another way."}' } : planOf('A', 'B');
		const first = await runCard({ goal: 'A and B.', plan, config: { agentMaxSteps: 24 }, replies: () => read('/proj/a.txt', { ...met }) });
		assert.strictEqual(first.record.stopReason, 'max_steps');
		assert.strictEqual(first.record.steps, 24);
		const saved = pickAiAgentProgress(JSON.parse(JSON.stringify(first.record.progress)))!;
		assert.deepStrictEqual(saved.plan?.items.map(i => [i.state, i.round, i.changes]), [['aside', 1, 2], ['open', 1, 0]]);
		const second = await runCard({ goal: 'A and B.', plan, resume: saved, replies: r => r.body.tools ? read('/proj/a.txt', { ...met }) : { text: 'No.' } });
		assert.strictEqual(second.record.stopReason, 'no_progress');
		assert.strictEqual(second.transport.planRequests.filter(r => !isReplanRequest(r)).length, 0);
		// B: 2 changes, set aside; A: fresh + 1; B: fresh + 1 -> 3 + 2 + 2 stalls
		assert.strictEqual(second.record.toolCalls, 1 + 7 * 6);
		const other = await runCard({ goal: 'Something else.', plan, resume: saved, replies: () => ({ text: 'OK' }) });
		assert.strictEqual(other.transport.planRequests.filter(r => !isReplanRequest(r)).length, 1, 'another goal gets a new plan');
	});

	test('"not" checks: they change the approach, but in the last round only a stall gives an item up', () => {
		const t = new IntentTracker({ items: [{ title: 'A', doneWhen: 'x' }], order: [1] }, undefined, false, true);
		let step = 0;
		const twoNots = () => { for (let i = 0; i < 3; i++) { t.onResult(t.onCall('x', { why: 'w', ...(step ? { verdict: 'not' as const } : {}) }, ++step), 'ok'); } };
		const outcomes: string[] = [];
		for (let i = 0; i < 6; i++) {
			twoNots();
			const due = t.replanDue();
			if (due) {
				outcomes.push(t.startReplan(due.item, 'r'));
			}
		}
		assert.deepStrictEqual(outcomes, ['call', 'call', 'fresh', 'call']);
		assert.strictEqual(t.startReplan(t.replanDue(true)!.item, 'r'), 'cap');
	});

	// ----- what the model no longer has may be read again -----

	const result = (path: string, chars = 9000) => JSON.stringify({ success: true, path, lines: '1-10 of 10', content: 'x'.repeat(chars) });

	test('the guard blocks only what is whole in the conversation; a lost read runs again and does not count as nothing new, a few times', () => {
		let whole = true;
		const reads = new RepeatedFileReads();
		const tracker = new NoProgressTracker();
		reads.bind(() => whole);
		tracker.bind(() => whole);
		const args = { path: '/a.ts' };
		reads.record('anyagent_read_file', args, result('/a.ts'), 1, false, true);
		assert.strictEqual(reads.check('anyagent_read_file', args, 2)?.kind, 'block');
		whole = false;
		const kinds = Array.from({ length: LOST_REREADS_FREE + 1 }, (_, i) => {
			const c = reads.check('anyagent_read_file', args, 3 + i);
			reads.record('anyagent_read_file', args, result('/a.ts'), 3 + i, false, true);
			return [c?.kind, !!c?.counts];
		});
		assert.deepStrictEqual(kinds, [['reread', false], ['reread', false], ['reread', false], ['reread', true]]);
		reads.approachChanged();
		assert.strictEqual(reads.check('anyagent_read_file', args, 9)?.counts, undefined, 'free again after a change of approach');
		// any other tool's result: the same text again is no repeat when the model lost it
		tracker.onResult('anyagent_run_command', 'out', false);
		for (let i = 0; i < LOST_REREADS_FREE; i++) {
			tracker.onResult('anyagent_run_command', 'out', false);
		}
		assert.strictEqual(tracker.repeatsInARow, 0);
		tracker.onResult('anyagent_run_command', 'out', false);
		assert.strictEqual(tracker.repeatsInARow, 1);
	});

	test('every provider conversation says whether a result is whole in it', () => {
		for (const providerId of ['custom-openai', 'openai', 'anthropic', 'gemini']) {
			const a = createLlmAdapter({ transport: new FakeLlmTransport([]), provider: { providerId, model: 'm', apiKey: 'k', baseUrl: 'http://x/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [], effort: 'default' });
			const texts = [result('/a.ts', 3000), 'plain "text"\nwith lines '.repeat(100), result('/c.ts', 3000)];
			texts.forEach((text, i) => a.addToolExchange({ id: `c${i}`, name: 'anyagent_read_file', args: {} }, { text: i === 2 ? `${text}\n\n(note)` : text }));
			assert.deepStrictEqual(texts.map(t => a.holds(t)), [true, true, true], providerId);
			assert.strictEqual(a.holds(result('/b.ts', 3000)), false, providerId);
			a.fitInput(6000);
			assert.strictEqual(a.holds(texts[0]), false, `${providerId}: shortened`);
			assert.strictEqual(a.holds(texts[2]), true, `${providerId}: the newest is whole`);
		}
	});

	test('a fold keeps the newest file reads whole (still blocked), says what was cut, and an older read may run again', async () => {
		// each file is about 18k characters: the run folds after the 8th or so, and only the newest fit in the budget
		let folded = 0;
		const after: string[] = [];
		const { record, calls, transport } = await runCard({
			own: true, models: [{ id: 'big', max_model_len: 64000 }], fileChars: 17000,
			replies: (r, n) => {
				if (isNotes(r)) {
					folded++;
					return { text: 'NOTES: files read.' };
				}
				if (!folded) {
					return read(`/proj/f${n}.txt`, met);
				}
				const k = after.push('x');
				const newest = /=== FILES YOU READ LAST[\s\S]*?"path":\s*"(\/proj\/f\d+\.txt)"/.exec(lastUserWithNotes(r))?.[1] ?? '';
				return k === 1 ? read('/proj/f0.txt', met) : k === 2 ? read(newest, met) : { text: 'END' };
			}
		});
		function lastUserWithNotes(r: IRecordedRequest): string {
			return String(msgs(r).find(m => m.role === 'user')!.content);
		}
		assert.strictEqual(folded, 1);
		const first = lastUserWithNotes(transport.requests[transport.requests.findIndex(isNotes) + 1]);
		assert.match(first, /=== FILES YOU READ LAST \(whole, as they were when you read them\) ===/);
		const kept = [...first.slice(0, first.indexOf('=== YOUR MOST RECENT STEPS')).matchAll(/"path":"(\/proj\/f\d+\.txt)"/g)].map(m => m[1]);
		assert.ok(kept.length >= 1, first.slice(0, 500));
		// the cause: with fewer than 10 results since, the rule before CI-247 (age and length only) still blocked this read
		const readsBeforeFold = calls.lastIndexOf('anyagent_read_file /proj/f0.txt');
		assert.ok(readsBeforeFold > 1 && readsBeforeFold < AGENT_LONG_RUN_STUBS.keepRecent, `${readsBeforeFold}`);
		const before = new RepeatedFileReads({ keepRecent: AGENT_LONG_RUN_STUBS.keepRecent, maxChars: AGENT_LONG_RUN_STUBS.headChars });
		for (let i = 0; i < readsBeforeFold; i++) {
			before.record('anyagent_read_file', { path: `/proj/f${i}.txt` }, result(`/proj/f${i}.txt`, 17000), i, false, true);
		}
		assert.strictEqual(before.check('anyagent_read_file', { path: '/proj/f0.txt' }, 20)?.kind, 'block');
		assert.strictEqual(calls.filter(c => c.endsWith(' /proj/f0.txt')).length, 2, 'the lost file is read again');
		const blocked = record.trace.filter(t => t.kind === 'blocked');
		assert.strictEqual(blocked.length, 1, 'the kept file is whole in the conversation: blocked');
		assert.ok(record.trace.some(t => /earlier result was shortened to save room, so it was read again/.test(t.text ?? '')) || JSON.stringify(transport.requests.at(-1)!.body).includes('so it was read again'));
	});

	test('kept reads: the newest that fit, not a file changed since, not a range inside a kept one', () => {
		const item = (path: string, lines: string, chars: number): AgentLogItem => ({ kind: 'tool', name: 'anyagent_read_file', args: { path }, text: JSON.stringify({ success: true, path, lines, content: 'x'.repeat(chars) }) });
		const log: AgentLogItem[] = [item('a', '1-10 of 10', 3000), item('b', '1-10 of 10', 3000), { kind: 'tool', name: 'anyagent_edit_file', args: { path: 'b' }, text: '{}' }, item('c', '1-5 of 10', 3000), item('c', '1-10 of 10', 3000), item('d', '1-10 of 10', 90000)];
		assert.deepStrictEqual(readsToKeep(log, 7000).map(i => JSON.parse(i.text).path), ['a', 'c']);
		assert.deepStrictEqual([keptReadsBudget(160000, 60000), keptReadsBudget(160000, 200000), keptReadsBudget(2000000, 60000)], [35000, 10000, 200000]);
	});

	test('context size: read from the model list; the limits follow it, never below the usual ones', () => {
		const list = (e: object) => JSON.stringify({ data: [{ id: 'other', max_model_len: 5 }, { id: 'big', ...e }] });
		assert.strictEqual(contextTokensIn(list({ max_model_len: 1000000 }), 'big'), 1000000);
		assert.strictEqual(contextTokensIn(list({ meta: { n_ctx: 65536, n_ctx_train: 262144 } }), 'big'), 65536);
		assert.strictEqual(contextTokensIn(list({ context_length: 131072 }), 'big'), 131072);
		assert.strictEqual(contextTokensIn(list({}), 'big'), undefined);
		assert.strictEqual(contextTokensIn('<html>', 'big'), undefined);
		assert.strictEqual(contextChars(AGENT_FOLD_AT_CHARS, 1000000, FOLD_AT_CONTEXT, 3.5), 2100000);
		assert.strictEqual(contextChars(AGENT_FOLD_AT_CHARS, 32000, FOLD_AT_CONTEXT, 3.5), AGENT_FOLD_AT_CHARS);
		assert.strictEqual(contextChars(AGENT_FOLD_AT_CHARS, undefined, FOLD_AT_CONTEXT, 3.5), AGENT_FOLD_AT_CHARS);
		assert.deepStrictEqual([charsPerToken(3500, 1000), charsPerToken(100, 1000), charsPerToken(9000, 1000), charsPerToken(9000, 0)], [3.5, 1, 4, 1.5]);
	});

	test('the own server folds when its real context is nearly used', async () => {
		const { transport } = await runCard({ own: true, models: [{ id: 'big', max_model_len: 100000 }], fileChars: 17000, replies: (r, n) => isNotes(r) ? { text: 'NOTES' } : n < 25 ? { ...read(`/proj/f${n}.txt`, met), usage: { input: Math.ceil(JSON.stringify(r.body).length / 3.5), output: 5 } } as ScriptedReply : { text: 'END' } });
		const at = transport.requests.findIndex(isNotes);
		assert.ok(at > 0);
		const before = JSON.stringify(transport.requests[at - 1].body).length;
		assert.ok(before > 180000 && before < 230000, `folds after 0.6 x 100k tokens x 3.5 = 210k characters: ${before}`);
	});

	// ----- AI-98: one size for every model -----

	/** Reads so many files of 17,000 characters (about 4,900 tokens) one after the other; the notes are written when asked for. */
	const readsFiles = (many: number, refuse?: (tokens: number) => boolean) => (r: IRecordedRequest, n: number): ScriptedReply => {
		const tokens = Math.ceil(JSON.stringify(r.body).length / 3.5);
		return refuse?.(tokens) ? { status: 400, error: `prompt is too long: ${tokens} tokens` } : isNotes(r) ? { text: 'NOTES' } : n < many ? { ...read(`/proj/f${n}.txt`, met), usage: { input: tokens, output: 5 } } as ScriptedReply : { text: 'END' };
	};
	const sizeOf = (r: IRecordedRequest) => Math.ceil(JSON.stringify(r.body).length / 3.5);
	const foldedAt = (transport: FakeLlmTransport) => transport.requests.flatMap((r, i) => isNotes(r) && i ? [sizeOf(transport.requests[i - 1])] : []);

	test('AI-98: every model folds at 200k tokens, paid or on the own server, however much it can read; a server that reports less: inside that; what the card says goes first; its log says so', async () => {
		const line = (logged: readonly IRunLogRaw[]) => logged.map(l => String(l.line.text ?? '')).filter(text => text.startsWith('Context size'));
		for (const [o, most, says] of [
			[{}, 200_000, 'Context size: 200,000 tokens (Default).'],
			[{ own: true }, 200_000, 'Context size: 200,000 tokens (Default).'],
			[{ own: true, models: [{ id: 'big', max_model_len: 1_000_000 }] }, 200_000, 'Context size: 200,000 tokens (Default).'],
			[{ own: true, models: [{ id: 'big', max_model_len: 128_000 }] }, 76_800, 'Context size: inside the 128,000 tokens that the model can read, as its server says.'],
			[{ config: { agentContextTokens: 60_000 } }, 60_000, 'Context size: 60,000 tokens (set on the card).'],
			[{ config: { agentContextTokens: 300_000 } }, 300_000, 'Context size: 300,000 tokens (set on the card).'],
			[{ own: true, models: [{ id: 'big', max_model_len: 1_000_000 }], config: { agentContextTokens: 300_000 } }, 300_000, 'Context size: 300,000 tokens (set on the card).'],
			[{ own: true, models: [{ id: 'big', max_model_len: 128_000 }], config: { agentContextTokens: 300_000 } }, 108_800, 'Context size: 108,800 tokens, not the 300,000 set on the card: its server says that the model can read 128,000.']
		] as const) {
			const { transport, logged, record } = await runCard({ ...o, fileChars: 17000, replies: readsFiles(Math.ceil(most / 4500)) });
			const at = foldedAt(transport);
			assert.ok(at.length > 0 && at.every(t => t > most - 6000 && t <= most + 6000), `${most}: ${at}`);
			assert.deepStrictEqual(line(logged), [says]);
			assert.ok(!record.notices.some(n => n.includes('shortened')), record.notices.join('|'));
			const notes = transport.requests.findIndex(isNotes);
			assert.strictEqual(transport.requests[notes].body.model, 'big', 'the picked model writes the notes');
			// the files read last are whole in the request after the fold
			const after = JSON.stringify(transport.requests[notes + 1].body);
			const whole = transport.requests.slice(0, notes).map((_, i) => `/proj/f${i}.txt`).filter(p => after.split(`${p} `).length > 500);
			assert.ok(whole.length >= 3 && whole.at(-1) === `/proj/f${notes - 1}.txt`, `${whole}`);
		}
	});

	test('AI-98: a provider that refuses a request as too long: the run goes on and folds before that size from then on, whatever the card says', async () => {
		for (const config of [{}, { agentContextTokens: 900_000 }]) {
			const { transport, record } = await runCard({ fileChars: 17000, config, replies: readsFiles(60, tokens => tokens > 64_000) });
			assert.strictEqual(record.stopReason, 'done');
			const refused = transport.requests.filter(r => sizeOf(r) > 64_000);
			assert.strictEqual(refused.length, 1, `refused once, not at every fold: ${refused.length}`);
			assert.ok(foldedAt(transport).slice(1).every(t => t < 48_000), `${foldedAt(transport)}`);
		}
	});

	// ----- Continue -----

	test('a run that ends by itself with an item not met keeps its progress; Continue goes on with that item', async () => {
		const evaluation = '\n\n[eval]\nitem 1: met - written\nitem 2: not - no time\ndone: no - B is missing\nnext: continue - B\n[/eval]';
		const { record } = await runCard({ goal: 'A and B.', plan: () => planOf('A', 'B'), replies: (_r, n) => n === 0 ? write('/proj/a', { ...met, plan_item: 1 }) : { text: `A is written, B is not.${evaluation}` } });
		assert.strictEqual(record.stopReason, 'done');
		assert.ok(record.progress, JSON.stringify(record.intent?.final));
		assert.ok(record.notices.includes(ITEMS_LEFT_NOTICE));
		assert.deepStrictEqual(record.progress!.plan?.items.map(i => i.state), ['answered', 'open']);
		// everything met: no progress, no Continue
		const whole = await runCard({ replies: (_r, n) => n === 0 ? write('/proj/out.txt', met) : { text: 'Written.' } });
		assert.strictEqual(whole.record.progress, undefined);
	});

	const oldCapped = (more: object = {}) => ({
		output: 'Item 2 is done.', trace: [{ step: 1, kind: 'tool', tool: 'anyagent_read_file', args: '{"path":"/proj/a.txt"}' }], usage: { input: 10, output: 5, total: 15 }, stopReason: 'done', notices: [], lastExecuted: '2026-12-22T00:00:00Z', steps: 227, toolCalls: 300, durationMs: 1000,
		intent: { v: 1, items: [{ n: 1, title: 'Write out.txt', doneWhen: 'it is there', state: 'failed', evidence: 'no progress after 2 changes of approach' }, { n: 2, title: 'Compile', doneWhen: 'no errors', state: 'answered' }], order: [1, 2], entries: [{ k: 'step', item: 1, step: 1, tool: 'anyagent_read_file', state: 'ok', why: 'read it' }, { k: 'replan', item: 1, approach: 'Read less', why: 'loop' }, { k: 'replan', item: 1, approach: '', why: 'no progress after 2 changes of approach (the last calls brought nothing new)', capped: true }], ended: true }, ...more
	});

	test('an old run that gave an item up ("Could not finish") can be continued: that item is set aside, not finished', async () => {
		const old = pickAiAgentRunRecord(oldCapped())!;
		assert.match(timelineText(old.intent!), /Could not finish: no progress after 2 changes of approach/, 'the saved timeline still renders');
		assert.ok(old.progress, 'Continue appears');
		assert.deepStrictEqual(old.progress!.plan?.items.map(i => [i.state, i.round, i.changes]), [['aside', 1, 2], ['answered', 1, 0]]);
		assert.ok(old.progress!.plan!.items[0].tried.includes('approach: Read less'));
		const next = await runCard({ resume: old.progress, replies: (_r, n) => n === 0 ? write('/proj/out.txt', met) : { text: 'Written.' } });
		assert.match(JSON.stringify(next.transport.requests[0].body), /BACK TO item 1/);
		assert.strictEqual(next.record.stopReason, 'done');
		assert.deepStrictEqual(next.calls, ['anyagent_write_file /proj/out.txt']);
		// with saved progress (it was stopped later): the progress stays, the plan is added
		const stopped = pickAiAgentRunRecord(oldCapped({ stopReason: 'cancelled', progress: { version: 1, rounds: 1, text: 'SAVED', totals: {}, savedAt: 'x' } }))!;
		assert.strictEqual(stopped.progress!.text, 'SAVED');
		assert.strictEqual(stopped.progress!.plan?.items[0].state, 'aside');
		// a finished old run has no Continue
		assert.strictEqual(pickAiAgentRunRecord(oldCapped({ intent: undefined }))!.progress, undefined);
	});
});
