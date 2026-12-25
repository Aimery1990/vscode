/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { IAiAgentProgress } from '../../common/aiAgentProgress.js';
import { recordChanges, FileProgress } from '../../common/fileProgress.js';
import { IIntentPlan, IIntentTimeline, IntentTracker, itemMadeText, MAX_PLAN_ITEMS, MAX_PLAN_PIECES, MAX_RUN_PIECES, noChangeReason, overallProgress, parseDecision, parseIntentPlan, parseItemDone, parseProgress, parseReplan, PIECES_PLAN_SYSTEM_PROMPT, PIECES_REPLAN_SYSTEM_PROMPT, planBlock, readIntentTimeline, REMIND_TO_WRITE_AFTER, REPLAN_SYSTEM_PROMPT, stepChain, stripStepFields, timelineText } from '../../common/intentPlan.js';
import { NO_PROGRESS_NOTE } from '../../common/repeatFileReads.js';
import { ITEMS_LEFT_NOTICE, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { renderIntentTimeline } from '../../browser/intentTimelineView.js';
import { FakeLlmTransport, IRecordedRequest, isReplanRequest, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-249: an AI Agent works in small pieces, and only what a step really produced counts as progress: reading alone is
 * shown as such, gets a reminder to write, and never makes a change item done.
 */
suite('CI-249 small pieces and progress by real output', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const parts = { step_why: 'w', step_expect: 'e', last_result: 'met: ok', last_progress: 'half: going well', last_decision: 'continue: ok' };
	const tool = (name: string, args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name, args: { ...parts, ...args } }] });
	const read = (n: number, more: Record<string, unknown> = {}) => tool('anyagent_read_file', { path: `/proj/f${n}.ts`, ...more });
	const write = (path: string, more: Record<string, unknown> = {}) => tool('anyagent_write_file', { path, content: `text of ${path}`, ...more });
	const command = (cmd: string, more: Record<string, unknown> = {}) => tool('anyagent_run_command', { command: cmd, ...more });
	const item = (title: string, output?: string) => ({ title, done_when: `${title} is there`, ...(output ? { output } : {}) });
	const planOf = (...items: object[]): ScriptedReply => ({ text: JSON.stringify({ items, order: items.map((_, i) => i + 1) }) });
	const msgs = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);
	const userTexts = (r: IRecordedRequest) => msgs(r).filter(m => m.role === 'user').map(m => String(m.content));
	const REMINDER = /Write a first working version of this piece now/;
	const reminders = (r: IRecordedRequest) => userTexts(r).filter(t => REMINDER.test(t));

	interface ICardRun {
		readonly replies: (r: IRecordedRequest, n: number) => ScriptedReply;
		readonly plan: ScriptedReply | ((r: IRecordedRequest, n: number) => ScriptedReply);
		readonly config?: IAiAgentConfig;
		readonly resume?: IAiAgentProgress;
		readonly ticketTool?: (name: string, args: Record<string, unknown>) => object;
	}
	async function runCard(o: ICardRun) {
		const transport = new FakeLlmTransport(o.replies, { plan: typeof o.plan === 'function' ? o.plan : () => o.plan as ScriptedReply, stepFields: 'fill' });
		const cred: IAgentCredential = { id: 'c1', name: 'K', providerId: 'custom-openai', customUrl: 'https://llm.example.com/v1', createdAt: 0, cachedModels: ['big'] };
		const calls: string[] = [];
		const disk = new Map<string, string>();
		const agentTools: IAiAgentConfig['agentTools'] = ['files.read', 'files.create', 'files.change', 'commands.run', 'tickets.read', 'tickets.change', 'tickets.create'];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'big', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {}, command: {}, ticket_id: {}, updates: {} } } }),
				invokeTool: async inv => { calls.push(inv.toolId); return { content: [{ kind: 'text', value: JSON.stringify(o.ticketTool?.(inv.toolId, inv.parameters as Record<string, unknown>) ?? { success: true }) }] }; }
			},
			resolveTicketFolder: async ref => ref === 'U1-0001' ? '/ws/U1-0001' : undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: agentTools!, who: 'This AI Agent', whereToAdd: 'the card' },
				run: async (toolId: string, args: Record<string, unknown>) => {
					calls.push(`${toolId} ${args.path ?? args.command}`);
					const path = String(args.path);
					if (toolId === 'anyagent_write_file') {
						const before = disk.get(path);
						disk.set(path, String(args.content));
						return { text: JSON.stringify({ success: true, path }), isError: false, file: { path, before, after: String(args.content) } };
					}
					if (toolId === 'anyagent_run_command') {
						const exitCode = String(args.command).includes('fails') ? 1 : 0;
						return { text: JSON.stringify({ success: !exitCode, exit_code: exitCode, stdout: `${calls.length}` }), isError: false, command: { command: String(args.command), cwd: '/proj', exitCode, status: exitCode ? 'failed' : 'succeeded' } };
					}
					return { text: JSON.stringify({ success: true, path, lines: '1-10 of 10', content: `${path} text` }), isError: false };
				}
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools, agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'big', agentMaxSteps: 0, ...o.config }),
			cardLabel: 'AI Agent', cardKey: `/ws/U1-0001#agent-${Math.random()}`,
			ticket: { id: 'U1-0001', title: 'T', path: '/U1-0001', folder: '/ws/U1-0001' }, workspace: { folder: '/ws', code: 'U1' },
			goal: 'Do it.', instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None,
			...(o.resume ? { resume: o.resume } : {})
		});
		return { record, transport, calls };
	}
	const stepsOf = (t: IIntentTimeline | undefined) => (t?.entries ?? []).flatMap(e => e.k === 'step' ? [e] : []);

	// ----- 1. small pieces -----

	const plan = (items: object[], pieces = true) => parseIntentPlan(JSON.stringify({ items }), 'q', pieces).plan;

	test('the plan: a small request stays one item; each piece says its output; more than the bound is joined, never dropped', () => {
		assert.deepStrictEqual(plan([item('Fix the typo', 'change')]), { items: [{ title: 'Fix the typo', doneWhen: 'Fix the typo is there', output: 'change' }], order: [1] });
		assert.match(PIECES_PLAN_SYSTEM_PROMPT, /small task is 1 item: do not pad it/);
		const nine = plan(Array.from({ length: 9 }, (_, i) => item(`P${i + 1}`, i === 7 ? 'change' : 'answer')));
		assert.strictEqual(nine.items.length, MAX_PLAN_PIECES);
		assert.deepStrictEqual([nine.items[5].title, nine.items[5].output], ['P6; P7; P8; P9', 'change']);
		assert.strictEqual(plan(Array.from({ length: 9 }, (_, i) => item(`P${i}`, 'change')), false).items.length, MAX_PLAN_ITEMS, 'Agent Central stays at 3, without outputs');
		assert.ok(plan([item('A', 'change')], false).items[0].output === undefined);
	});

	test('a missing or unknown output is left out: such an item is never refused, never pushed, and nothing is guessed from its title', () => {
		const p = plan([item('Create the file'), item('Write the page', 'whatever')]);
		assert.deepStrictEqual(p.items.map(i => i.output), [undefined, undefined]);
		const t = new IntentTracker(p, undefined, false, true);
		for (let i = 0; i < 3 * REMIND_TO_WRITE_AFTER; i++) {
			t.onResult(t.onCall('anyagent_read_file', { item: 1, why: 'w' }, i + 1, { path: `f${i}` }), 'ok', 'x');
			assert.strictEqual(t.writeReminder(), undefined);
		}
		t.onCall('anyagent_read_file', { item: 1, done: { item: 1, evidence: 'it is there' } }, 999);
		assert.strictEqual(t.timeline.items[0].state, 'done');
	});

	const trackerOf = (...items: IIntentPlan['items']) => new IntentTracker({ items, order: items.map((_, i) => i + 1) }, undefined, false, true);
	const change = (title: string) => ({ title, doneWhen: `${title} works`, output: 'change' as const });
	const answer = (title: string) => ({ title, doneWhen: 'answered', output: 'answer' as const });

	test('split by the model ("split: a | b"): the first piece keeps the number, the rest follows it, and the model is told', () => {
		const t = trackerOf(change('The Reader'), change('Docs'));
		t.onResult(t.onCall('anyagent_read_file', { item: 1, why: 'w' }, 1), 'ok', 'x');
		const { fields } = stripStepFields({ plan_item: 1, step_why: 'w', step_expect: 'e', last_result: 'met', last_progress: 'little', last_decision: 'split: Open a file (done when: it shows) | Search box | Page numbers' });
		assert.deepStrictEqual(t.gate(fields, 2, 'anyagent_read_file'), { run: true, auto: [] });
		t.onResult(t.onCall('anyagent_read_file', fields, 2), 'ok', 'y');
		assert.deepStrictEqual(t.timeline.items.map(i => [i.n, i.title, i.output, i.state]), [[1, 'Open a file', 'change', 'active'], [2, 'Docs', 'change', 'open'], [3, 'Search box', 'change', 'open'], [4, 'Page numbers', 'change', 'open']]);
		assert.deepStrictEqual(t.timeline.order, [1, 3, 4, 2]);
		assert.match(t.stepNote(2, false)!, /Item 1 is split into smaller pieces:\n1\. Open a file \(change; done when: it shows\)\n3\. Search box \(change\)\n4\. Page numbers \(change\)\nOrder: 1 → 3 → 4 → 2\. Finish item 1 first\./);
		assert.match(t.splitPlanBlock(), /the plan is now:\n1\. Open a file/);
		const text = timelineText(t.timeline);
		assert.match(text, /Split into smaller pieces: 1\. Open a file, 3\. Search box, 4\. Page numbers \(was: The Reader\)/);
		assert.match(text, /Decision: Split into smaller pieces: Open a file/);
	});

	test('split by the re-plan call, within the bound of the run; without room its first piece is the new approach', () => {
		assert.ok(PIECES_REPLAN_SYSTEM_PROMPT.startsWith(REPLAN_SYSTEM_PROMPT.split('\n')[0]));
		assert.match(PIECES_REPLAN_SYSTEM_PROMPT, /- "split": [\s\S]*"new_approach" or "answer" or "split"[\s\S]*"pieces":\[/);
		const d = parseReplan('{"decision":"split","why":"too large","pieces":[{"title":"A1","done_when":"x"},{"title":"A2","done_when":"y","output":"answer"}]}');
		const t = trackerOf(change('A'));
		t.applyReplan(1, d);
		assert.deepStrictEqual(t.timeline.items.map(i => [i.n, i.title, i.output]), [[1, 'A1', 'change'], [2, 'A2', 'answer']]);
		assert.match(t.replanMessage(1, d), /^PLAN CHANGE\. Item 1 is split into smaller pieces:[\s\S]*Why: too large$/);
		for (let i = 0; i < 10; i++) {
			t.applyReplan(1, { ...d, pieces: ['a', 'b', 'c', 'd', 'e', 'f'].map(x => ({ title: `${x}${i}`, doneWhen: '' })) });
		}
		assert.strictEqual(t.timeline.items.length, MAX_RUN_PIECES);
		const last = t.timeline.entries.at(-1);
		assert.deepStrictEqual(last?.k === 'replan' && [last.split, last.approach], [undefined, 'a9']);
	});

	test('a split gives no new stalls: the total of an item stays 20', () => {
		const t = trackerOf(change('A'));
		for (let i = 0; i < 19; i++) {
			t.startReplan(1, 'r', true);
			t.onRealChange(t.onCall('anyagent_write_file', { item: 1 }, i + 1));
		}
		t.applyReplan(1, { answerNow: false, approach: '', why: '', pieces: [{ title: 'x', doneWhen: '' }, { title: 'y', doneWhen: '' }] });
		assert.strictEqual(t.startReplan(2, 'r', true), 'cap');
	});

	// ----- 2. progress by real output -----

	test('ticket and template changes: only a new content counts', () => {
		const p = new FileProgress();
		const run = (name: string, args: Record<string, unknown>, result: object) => p.changed(recordChanges(name, args, JSON.stringify(result)));
		const update = (updates: object, more: object = {}) => run('anyagent_update_ticket', { ticket_id: 'U1-0002', updates, worklog_record: { n: Math.random() } }, { success: true, ticket_id: 'U1-0002', ...more });
		assert.deepStrictEqual([
			run('anyagent_create_ticket', { title: 'T' }, { success: true, ticket_id: 'U1-0002' }),
			update({ '/Description': 'a' }), update({ '/Description': 'a' }), update({ '/Description': 'b' }), update({ '/Description': 'a' }),
			update({ '/Status': 'Done' }, { status_change: { from: 'Todo', to: 'Done' } }), update({ '/Status': 'Todo' }, { status_change: { from: 'Done', to: 'Todo' } }),
			update({ '/Title': 'same as it was' }, { nothing_changed: true }),
			run('anyagent_edit_components', { template_id: 'tpl', operations: [1] }, { template_id: 'tpl', added: ['x'], changed: [], removed: [] }),
			run('anyagent_edit_components', { template_id: 'tpl', operations: [2] }, { template_id: 'tpl', added: [], changed: [], removed: [] }),
			run('anyagent_generate_custom_module', { module_id: 'm' }, { status: 'success', action: 'created', module: { id: 'm' } }),
			run('anyagent_generate_custom_module', { module_id: 'm', x: 1 }, { status: 'success', action: 'updated', module: { id: 'm' }, changes: { settings_changed: [], cards: 'unchanged (...)' } }),
			run('anyagent_manage_attachments', { ticket_id: 'U1-0002', action: 'list' }, { success: true, ticket_id: 'U1-0002' }),
			run('anyagent_operate_ticket_table', { ticket_id: 'U1-0002', operation: 'get_table' }, { success: true }),
			run('anyagent_get_ticket_data', { ticket_id: 'U1-0002' }, { ticket_id: 'U1-0002' }),
			run('anyagent_update_ticket', { ticket_id: 'U1-0002', updates: { '/Title': 'z' } }, { success: false, error: 'no' })
		], [true, true, false, true, false, true, false, false, true, false, true, false, false, false, false, false]);
	});

	test('a run that only reads a change item: every check is met, yet no progress, no "done", and it says so everywhere', async () => {
		const { record, transport } = await runCard({ plan: planOf(item('Reader component', 'change')), replies: (_r, n) => n < 5 ? read(n, n === 4 ? { item_done: '1: I know how to do it' } : {}) : { text: 'The Reader is implemented.' } });
		const t = record.intent!;
		assert.deepStrictEqual(stepsOf(t).map(e => [e.made, e.verdict]), [['none', 'met'], ['none', 'met'], ['none', 'met'], ['none', 'met'], ['none', undefined]]);
		assert.deepStrictEqual([t.items[0].state, overallProgress(t).text, t.final?.done], ['open', '0 of 1 item done', false]);
		assert.deepStrictEqual([t.final?.items[0].check, t.final?.items[0].why], ['not', 'nothing was changed for it']);
		assert.ok(transport.requests.some(r => userTexts(r).some(x => x.includes('Item 1 is not done yet: no file, ticket or template was changed for it.'))), 'item_done was refused');
		assert.strictEqual(transport.requests.length, 7, 'the answer was sent back once');
		assert.match(userTexts(transport.requests[6]).at(-1)!, /^Nothing was changed for item 1 \(Reader component\)\. Make the change now, or give the reason/);
		assert.ok(record.notices.includes(ITEMS_LEFT_NOTICE), 'Continue goes on with it');
		const text = timelineText(t);
		assert.match(text, /5 steps: 4 met, 0 partly, 0 not · 5 produced nothing\n  Output: a change · Read only, nothing produced yet/);
		assert.match(text, /Progress: Read only, nothing produced yet \(the AI said: about half done: going well\)/);
		const host = document.createElement('div');
		renderIntentTimeline(host, t, { stepText: () => undefined, write: () => { }, open: new Set() });
		assert.strictEqual(host.querySelectorAll('.intent-steps .intent-seg-ok').length, 0);
		assert.strictEqual(host.querySelectorAll('.intent-step[data-made="none"] .codicon-check.intent-ok').length, 0, 'no green check');
		assert.strictEqual(host.querySelector('.intent-made')?.textContent, 'Output: a change · Read only, nothing produced yet');
		// Continue goes on with the same item and its output, without a new plan call
		const saved = pickAiAgentRunRecord(JSON.parse(JSON.stringify(record)))!.progress!;
		assert.strictEqual(saved.plan?.items[0].output, 'change');
		const next = await runCard({ plan: planOf(item('?')), resume: saved, replies: (_r, n) => n === 0 ? write('/proj/reader.ts') : { text: 'Written.' } });
		assert.strictEqual(next.transport.planRequests.length, 0);
		assert.deepStrictEqual([next.record.intent?.items[0].state, next.record.intent?.items[0].made?.changes], ['answered', ['reader.ts']]);
	});

	test('"done" on the very call that makes the change counts; a ticket change counts and gives the changes of approach back', async () => {
		const { record } = await runCard({
			plan: planOf(item('Page', 'change'), item('Ticket text', 'change')),
			ticketTool: name => name === 'anyagent_update_ticket' ? { success: true, ticket_id: 'U1-0001' } : { success: true },
			replies: (_r, n) => n === 0 ? write('/proj/page.ts', { plan_item: 1, item_done: '1: page.ts is written' }) : n === 1 ? tool('anyagent_update_ticket', { ticket_id: 'U1-0001', updates: { '/Description': 'new' }, plan_item: 2, item_done: '2: described' }) : { text: 'Both.' }
		});
		assert.deepStrictEqual(record.intent?.items.map(i => [i.state, i.made?.changes]), [['done', ['page.ts']], ['done', ['ticket U1-0001']]]);
		assert.match(timelineText(record.intent!), /Changed: ticket U1-0001/);
		const t = trackerOf(change('A'));
		t.startReplan(1, 'r', true);
		assert.strictEqual(t.replansOf(1), 1);
		t.onResult(t.onCall('anyagent_update_ticket', { item: 1 }, 1), 'ok', '{}', { changed: ['ticket U1-0001'] });
		assert.strictEqual(t.replansOf(1), 0);
	});

	test('no change needed: with the AI\'s reason the item is done and the reason is shown (item_done or the final answer)', async () => {
		assert.deepStrictEqual([noChangeReason('no change needed: it is there'), noChangeReason('no change needed'), noChangeReason('all done')], ['it is there', undefined, undefined]);
		const byCall = await runCard({ plan: planOf(item('Fix', 'change'), item('Second', 'change')), replies: (_r, n) => n === 0 ? read(1, { plan_item: 1 }) : n === 1 ? write('/proj/b.ts', { plan_item: 2, item_done: '1: no change needed: a.ts already does it' }) : { text: 'ok' } });
		assert.deepStrictEqual(byCall.record.intent?.items.map(i => [i.state, i.noChange]), [['done', 'a.ts already does it'], ['answered', undefined]]);
		assert.match(timelineText(byCall.record.intent!), /No change of its own: a\.ts already does it/);
		const byAnswer = await runCard({ plan: planOf(item('Fix', 'change')), replies: (_r, n) => n === 0 ? read(1) : { text: 'Fine.\n[eval]\nitem 1: met: no change needed: it is right already; progress: done\ndone: yes\nnext: done\n[/eval]' } });
		assert.strictEqual(byAnswer.transport.requests.length, 2, 'not sent back');
		assert.deepStrictEqual([byAnswer.record.intent?.items[0].state, byAnswer.record.intent?.items[0].noChange, byAnswer.record.intent?.final?.done], ['done', 'it is right already', true]);
	});

	test('pieces covered by the change of another item: the AI\'s words count and are shown; the answer is not sent back', async () => {
		const evals = (more: string) => ({ text: `Built.\n[eval]\nitem 1: met: reader.ts opens files; progress: done\n${more}\ndone: yes\nnext: done\n[/eval]` });
		const plan = planOf(item('Open', 'change'), item('Search', 'change'), item('Bookmarks', 'change'));
		const all = await runCard({ plan, replies: (_r, n) => n === 0 ? write('/proj/reader.ts', { plan_item: 1 }) : evals('item 2: met; find() is in reader.ts; progress: done\nitem 3: met: toggle() is in reader.ts; progress: done') });
		assert.strictEqual(all.transport.requests.length, 2, 'not sent back');
		assert.deepStrictEqual(all.record.intent?.items.map(i => i.state), ['answered', 'done', 'done']);
		assert.strictEqual(overallProgress(all.record.intent!).text, '3 of 3 items done');
		assert.match(timelineText(all.record.intent!), /No change of its own: toggle\(\) is in reader\.ts/);
		// one piece is not mentioned: asked once, without pushing for a change; the same answer again is taken
		const one = await runCard({ plan, replies: (_r, n) => n === 0 ? write('/proj/reader.ts', { plan_item: 1 }) : evals('item 2: met: find() is in reader.ts; progress: done') });
		assert.strictEqual(one.transport.requests.length, 3);
		assert.match(userTexts(one.transport.requests[2]).at(-1)!, /^No change is recorded for item 3 \(Bookmarks\)\. If something is missing there, do it now\. If other changes cover it, change nothing more/);
		assert.strictEqual(one.record.intent?.items[2].state, 'answered');
		// the AI says itself that it is not done
		const not = await runCard({ plan, replies: (_r, n) => n === 0 ? write('/proj/reader.ts', { plan_item: 1 }) : evals('item 2: met: find() is in reader.ts; progress: done\nitem 3: not: not written; progress: none') });
		assert.deepStrictEqual([not.transport.requests.length, not.record.intent?.final?.items.map(i => i.check).join()], [2, 'met,met,not']);
	});

	test('several items in one item_done are all read; a failed change is not told to the model as done', () => {
		assert.deepStrictEqual(parseItemDone('1: a.ts is there; ok\n2: find() works, 3: is a number\n3: saved'), { item: 1, evidence: 'a.ts is there; ok', also: [{ item: 2, evidence: 'find() works, 3: is a number' }, { item: 3, evidence: 'saved' }] });
		assert.deepStrictEqual(parseItemDone('2: checks pass; 1: is not the next item'), { item: 2, evidence: 'checks pass; 1: is not the next item' });
		const t = trackerOf(change('A'), change('B'), change('C'));
		t.onResult(t.onCall('anyagent_write_file', { item: 1 }, 1, { path: 'a.ts' }), 'ok', '{}', { changed: ['a.ts'] });
		t.onResult(t.onCall('anyagent_write_file', { item: 1, ...{ done: parseItemDone('1: written\n2: in a.ts too') } }, 2, { path: 'b.ts' }), 'failed', '{}');
		t.settleDone();
		assert.deepStrictEqual(t.timeline.items.map(i => i.state), ['done', 'done', 'active']);
		assert.match(t.stepNote(1, false) ?? '', /\[step 1 = Wrote a\.ts\]/);
		assert.match(t.stepNote(2, false) ?? '', /\[step 2 = Wrote b\.ts: FAILED\]/);
	});

	test('commands: one that passed counts once until something changes; reading with a command or a failed one does not', async () => {
		const { record } = await runCard({ plan: planOf(item('Code', 'change')), replies: (_r, n) => [write('/proj/a.ts'), command('npm test'), command('npm test'), command('cat a.ts'), command('npm run fails'), write('/proj/a.ts', { content: 'v2' }), command('npm test')][n] ?? { text: 'ok' } });
		assert.deepStrictEqual(stepsOf(record.intent).map(e => e.made), ['change', 'check', 'none', 'none', 'none', 'change', 'check']);
		assert.strictEqual(itemMadeText(record.intent!, record.intent!.items[0]), 'Output: a change · Changed: a.ts · Passed: npm test');
	});

	test('an answer item: a new finding is its progress, another read is not; the same finding again is not new; it is never pushed to write', async () => {
		assert.deepStrictEqual(parseProgress('half: read both; found: the limit is 20 (a.ts)'), { level: 'half', why: 'read both', found: 'the limit is 20 (a.ts)' });
		assert.deepStrictEqual(parseProgress('none; found: nothing'), { level: 'none' });
		const n0 = 3 * REMIND_TO_WRITE_AFTER;
		const { record, transport } = await runCard({ plan: planOf(item('How does it work', 'answer')), replies: (_r, n) => n < n0 ? read(n, n === 1 || n === 2 ? { last_progress: 'little; found: the limit is 20 (a.ts)' } : {}) : { text: 'It works like this.' } });
		assert.strictEqual(reminders(transport.requests.at(-1)!).length, 0);
		assert.strictEqual(record.stopReason, 'done');
		assert.deepStrictEqual(stepsOf(record.intent).slice(0, 3).map(e => e.made), ['found', 'none', 'none']);
		assert.strictEqual(record.intent?.items[0].state, 'answered', 'an answer needs no change');
		assert.match(timelineText(record.intent!), /Output: an answer · Found: the limit is 20 \(a\.ts\)[\s\S]*Progress: Found: the limit is 20 \(a\.ts\)[\s\S]*Progress: Read only, no new finding/);
	});

	test('an answered item without a recorded finding does not say that nothing was found; its item_done evidence is its finding', () => {
		const t = trackerOf(answer('A'), answer('B'));
		t.onResult(t.onCall('anyagent_read_file', { item: 1 }, 1), 'ok', 'x');
		assert.strictEqual(itemMadeText(t.timeline, t.timeline.items[0]), 'Output: an answer · Read only, no new finding');
		t.onResult(t.onCall('anyagent_read_file', { item: 2, done: { item: 1, evidence: 'it is 20' } }, 2), 'ok', 'y');
		t.finish('done', true);
		assert.deepStrictEqual(t.timeline.items.map(i => itemMadeText(t.timeline, i)), ['Output: an answer · Found: it is 20', 'Output: an answer']);
	});

	// ----- 3. the reminder -----

	test('the reminder: after 30 steps, then at 90, tools stay on, the run goes on and finishes; no added model calls', async () => {
		const { record, transport } = await runCard({ plan: planOf(item('Reader', 'change')), replies: (_r, n) => n < 100 ? read(n) : n === 100 ? write('/proj/reader.ts') : { text: 'Written.' } });
		const last = transport.requests.at(-1)!;
		assert.strictEqual(reminders(transport.requests[29]).length, 0);
		assert.strictEqual(reminders(transport.requests[30]).length, 1);
		assert.strictEqual(reminders(transport.requests[89]).length, 1);
		assert.strictEqual(reminders(last).length, 2);
		assert.match(reminders(last)[0], /^Item 1 \(Reader\): 30 steps and no change yet\. Write a first working version of this piece now with what you know, and look up the rest when you need it\./);
		assert.match(reminders(last)[1], /90 steps[\s\S]*Too large\? last_decision "split:/);
		assert.ok(transport.requests.every(r => !!r.body.tools), 'the tools stay on');
		assert.deepStrictEqual([record.stopReason, transport.requests.length, transport.planRequests.length], ['done', 102, 1]);
		assert.match(timelineText(record.intent!), /Reminded to write a first version \(30 steps without a change\)/);
	});

	test('the reminder never comes with the repeat note or a change of approach for the same stall', async () => {
		const { transport } = await runCard({
			plan: r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Write it."}' } : planOf(item('Reader', 'change')),
			// 28 reads, then one file again and again until the approach changes, then new files
			replies: (r, n) => n < 28 ? read(n) : !userTexts(r).some(t => t.includes('PLAN CHANGE')) ? read(0) : n < 60 ? read(n) : { text: 'Stopped.\n[eval]\nitem 1: not: not written; progress: none\ndone: no\nnext: continue: write it\n[/eval]' }
		});
		const last = transport.requests.at(-1)!;
		const notes = msgs(last).filter(m => m.role === 'tool' && String(m.content).includes(NO_PROGRESS_NOTE)).length;
		assert.deepStrictEqual([notes, userTexts(last).filter(t => t.includes('PLAN CHANGE')).length, reminders(last).length], [1, 1, 0], 'step 34 changed the approach: the next reminder is due 30 steps later');
	});

	test('no reminder without a tool that can change something', async () => {
		const { transport } = await runCard({ plan: planOf(item('Reader', 'change')), config: { agentTools: ['files.read'] }, replies: (_r, n) => n < 40 ? read(n) : { text: 'No.' } });
		assert.strictEqual(transport.requests.length, 42, '40 reads, the answer, the answer after it was sent back once');
		assert.ok(transport.requests.every(r => !reminders(r).length));
	});

	test('a JSON answer submitted while nothing was changed is held back once; with a reason it is accepted', async () => {
		const json = { agentAnswerFormat: 'json', agentAnswerSchema: '{"type":"object"}' } as IAiAgentConfig;
		const submit = (more: Record<string, unknown> = {}) => tool('submit_final_answer', { answer: { ok: true }, ...more });
		const { record, transport } = await runCard({ plan: planOf(item('Fix', 'change')), config: json, replies: (_r, n) => n === 0 ? read(1) : n === 1 ? submit() : submit({ item_done: '1: no change needed: it is right' }) });
		assert.deepStrictEqual([record.stopReason, transport.requests.length, record.intent?.items[0].noChange], ['done', 3, 'it is right']);
		assert.match(String(msgs(transport.requests[2]).at(-1)!.content), /Not yet: nothing was changed for item 1 \(Fix\)|PLAN|step_/);
		const stubborn = await runCard({ plan: planOf(item('Fix', 'change')), config: json, replies: (_r, n) => n === 0 ? read(1) : submit() });
		assert.deepStrictEqual([stubborn.transport.requests.length, stubborn.record.intent?.items[0].state], [3, 'open']);
	});

	// ----- 4. texts, 5. older data -----

	test('the texts for the model stay short', () => {
		const items = [change('A'), answer('B')];
		const added = planBlock({ items, order: [1, 2] }, false, true).length - planBlock({ items, order: [1, 2] }).length;
		assert.ok(added < 400, String(added));
		const none = planBlock({ items: [{ title: 'Q', doneWhen: '' }], order: [1] }, false, true).length - planBlock({ items: [{ title: 'Q', doneWhen: '' }], order: [1] }).length;
		assert.ok(none < 80, String(none));
	});

	test('a timeline saved before CI-249 renders and reads exactly as before; Agent Central is not judged by output', () => {
		const old: IIntentTimeline = readIntentTimeline({
			v: 1, order: [1], ended: true, items: [{ n: 1, title: 'Read it', doneWhen: 'x', state: 'answered' }],
			entries: [{ k: 'step', item: 1, tool: 'anyagent_read_file', why: 'w', verdict: 'met', state: 'ok', step: 1, no: 1, act: 'Read a.ts', expect: 'e', got: 'OK', progress: { level: 'half', why: 'p' }, decision: { kind: 'continue' } }]
		})!;
		assert.strictEqual(itemMadeText(old, old.items[0]), undefined);
		const step = stepsOf(old)[0];
		assert.strictEqual(stepChain(old, step).find(l => l.part === 'progress')?.text, 'about half done: p');
		assert.doesNotMatch(timelineText(old), /Output:|produced/);
		const host = document.createElement('div');
		renderIntentTimeline(host, old, { stepText: () => undefined, write: () => { }, open: new Set() });
		assert.strictEqual(host.querySelectorAll('.intent-step .codicon-check.intent-ok').length, 1);
		assert.strictEqual(host.querySelector('.intent-made'), null);
		const central = new IntentTracker({ items: [{ title: 'Q', doneWhen: '' }], order: [1] });
		central.onResult(central.onCall('anyagent_read_file', { item: 1 }, 1), 'ok', 'x');
		assert.strictEqual(stepsOf(central.timeline)[0].made, undefined);
		assert.strictEqual(parseDecision('split the file').kind, undefined);
	});
});
