/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { COMPLETION_CHECK_SYSTEM_PROMPT } from '../../common/completionCheck.js';
import { effectiveAiAgentConfig, IAiAgentConfig, pickAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { aiAgentRunStatus, formatAiAgentLog } from '../../common/aiAgentOutput.js';
import { IAiAgentProgress } from '../../common/aiAgentProgress.js';
import { changesText, coveringTests, coveringTestsSearch, DELIVERY_CHECK, DELIVERY_EXTRA_CALLS, DELIVERY_FINISH_NOW, DELIVERY_GRACE_CALLS, DELIVERY_MAX_REVIEWS, DELIVERY_ROUNDS, DELIVERY_SYSTEM_PROMPT, deliveryMessage, documentsNamedIn, goesBack, IDeliveryStep, readDeliveryReply, stepsText } from '../../common/deliveryCheck.js';
import { applyDelivery, deliveryText, IDeliveryVerdict, runShortfall } from '../../common/deliveryState.js';
import { answeredByConclusion, IIntentTimeline, IntentTracker, itemStateText, overallProgress, timelineText, unfinishedItems } from '../../common/intentPlan.js';
import { ITEMS_LEFT_NOTICE, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { renderIntentTimeline } from '../../browser/intentTimelineView.js';
import { FakeLlmTransport, IRecordedRequest, ScriptedReply } from './fakeLlmTransport.js';
import { ICodingToolRun } from '../../browser/codingToolsService.js';
import { IRepoChanges, IRepoEvidenceHost, IRepoSnapshot, repoChangesSince, takeRepoSnapshot } from '../../browser/repoEvidence.js';

/*
 * CI-252: when the work is done. A compile and tests of helpers do not prove how a program behaves, a requirement of the
 * named document that is missing is said, and a run that did its checks is not marked.
 */
suite('CI-252 review of the finished work', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const parts = { step_why: 'w', step_expect: 'e', last_result: 'met: ok', last_progress: 'half: going well', last_decision: 'continue: ok' };
	const tool = (name: string, args: Record<string, unknown>): ScriptedReply => ({ tools: [{ name, args: { ...parts, ...args } }] });
	const read = (path: string, more: object = {}) => tool('anyagent_read_file', { path, ...more });
	const write = (path: string, more: object = {}) => tool('anyagent_write_file', { path, content: `text of ${path} ${Math.random()}`, ...more });
	const command = (cmd: string, more: object = {}) => tool('anyagent_run_command', { command: cmd, ...more });
	const item = (title: string, doneWhen: string, output = 'change') => ({ title, done_when: doneWhen, output });
	const SPEC = '# Viewer\n1. A file opens and shows its text.\n2. Previous and next page buttons.\n3. The audio is played in the viewer.\n';
	const GOAL = 'Build the viewer by /proj/docs/viewer.md.';
	const PLAN = [item('Open a file', 'in the running viewer a .txt file shows its text'), item('Pages', 'an imported PDF shows by page'), item('Unit tests', 'the new tests pass')];
	const DONE = { text: 'All is implemented.\n[eval]\nitem 1: met: compiled; progress: done\nitem 2: met: compiled; progress: done\nitem 3: met: 17 pass; progress: done\ndone: yes: all done\nnext: done\n[/eval]' };

	const systemOf = (r: IRecordedRequest) => String((r.body.messages as { role: string; content: unknown }[])[0].content);
	const isReview = (r: IRecordedRequest) => systemOf(r) === DELIVERY_SYSTEM_PROMPT;
	const isGoalCheck = (r: IRecordedRequest) => systemOf(r) === COMPLETION_CHECK_SYSTEM_PROMPT;
	const userTexts = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]).filter(m => m.role === 'user').map(m => String(m.content));

	interface IRun {
		readonly replies: (n: number, r: IRecordedRequest) => ScriptedReply;
		/** The reply of review `n` (0-based); an object is sent as JSON. */
		readonly review?: (n: number, request: string) => object | ScriptedReply;
		readonly plan?: object[];
		readonly config?: IAiAgentConfig;
		readonly goal?: string;
		readonly resume?: IAiAgentProgress;
		readonly commandOutput?: (cmd: string) => string;
		/** What a command did to files and commits (as codingToolsService reports it). */
		readonly commandEffect?: (cmd: string) => Pick<ICodingToolRun, 'commandFiles' | 'commits'>;
		readonly repo?: { readonly start: IRepoSnapshot; readonly now: IRepoChanges };
	}
	async function runCard(o: IRun) {
		const reviews: string[] = [];
		const agent: IRecordedRequest[] = [];
		const plan = o.plan ?? PLAN;
		const transport = new FakeLlmTransport(r => {
			if (isGoalCheck(r)) {
				return { text: '{"done":true,"missing":"","reason":"ok"}', usage: { input: 10, output: 1 } };
			}
			if (isReview(r)) {
				reviews.push(userTexts(r)[0]);
				const v = o.review?.(reviews.length - 1, userTexts(r)[0]) ?? { items: [] };
				return (v as { items?: unknown }).items ? { text: JSON.stringify(v), usage: { input: 1000, output: 100 } } : v as ScriptedReply;
			}
			agent.push(r);
			return o.replies(agent.length - 1, r);
		}, { plan: () => ({ text: JSON.stringify({ items: plan, order: plan.map((_, i) => i + 1) }) }), stepFields: 'fill' });
		const cred: IAgentCredential = { id: 'c1', name: 'K', providerId: 'custom-openai', customUrl: 'https://llm.example.com/v1', createdAt: 0, cachedModels: ['big'] };
		const agentTools: IAiAgentConfig['agentTools'] = ['files.read', 'files.create', 'files.change', 'commands.run', 'tickets.read'];
		const disk = new Map<string, string>([['/proj/docs/viewer.md', SPEC], ['/proj/src/palette.ts', 'old']]);
		const ran: string[] = [];
		const record = await runAiAgentCard({
			credentials: { getCredentials: async () => [cred], getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'big', credentialId: 'c1' }), getApiKey: async () => 'key-of-test' } as unknown as IAgentCredentialService,
			transport, checkCompletion: true,
			tools: {
				getTool: (id: string): IToolData | undefined => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, content: {}, command: {}, query: {}, folder: {} } } }),
				invokeTool: async () => ({ content: [{ kind: 'text', value: '{"success":true}' }] })
			},
			resolveTicketFolder: async () => undefined,
			coding: {
				context: { allowedFolders: ['/proj'], permissions: agentTools!, who: 'This AI Agent', whereToAdd: 'the card' },
				...(o.repo ? { repoSnapshot: async () => { ran.push('snapshot'); return o.repo!.start; }, repoChanges: async (_: IRepoSnapshot, ids: readonly string[]) => { ran.push(`since ${ids.join()}`); return o.repo!.now; } } : {}),
				run: async (toolId: string, args: Record<string, unknown>) => {
					const path = String(args.path);
					ran.push(`${toolId} ${args.path ?? args.command ?? args.query}`);
					switch (toolId) {
						case 'anyagent_write_file': {
							const before = disk.get(path);
							disk.set(path, String(args.content));
							return { text: JSON.stringify({ success: true, path }), isError: false, file: { path, before, after: String(args.content) } };
						}
						case 'anyagent_run_command': {
							const cmd = String(args.command);
							const exitCode = cmd.includes('fails') ? 1 : 0;
							return { text: JSON.stringify({ success: !exitCode, exit_code: exitCode, stdout: o.commandOutput?.(cmd) ?? `output of ${cmd}` }), isError: false, command: { command: cmd, cwd: '/proj', exitCode, status: exitCode ? 'failed' : 'succeeded' }, ...o.commandEffect?.(cmd) };
						}
						case 'anyagent_search_files': return { text: JSON.stringify({ success: true, matches: ['test/palette.test.ts:3: import palette', 'test/palette.test.ts:9: palette()', 'src/a.ts:1: palette'] }), isError: false };
						default: return disk.has(path) ? { text: JSON.stringify({ success: true, path, text: disk.get(path) }), isError: false } : { text: JSON.stringify({ success: false, error: 'not found' }), isError: true };
					}
				}
			}
		}, {
			config: effectiveAiAgentConfig({}, { agentTools, agentFolders: ['/proj'], targetCredentialId: 'c1', targetProvider: 'custom-openai', targetModel: 'big', agentMaxSteps: 0, ...o.config }),
			cardLabel: 'AI Agent', cardKey: `/ws/U1-0001#review-${Math.random()}`,
			ticket: { id: 'U1-0001', title: 'T', path: '/U1-0001', folder: '/ws/U1-0001' }, workspace: { folder: '/ws', code: 'U1' },
			goal: o.goal ?? GOAL, instructions: '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [], token: CancellationToken.None,
			...(o.resume ? { resume: o.resume } : {})
		});
		return { record, reviews, agent, ran, transport };
	}
	const reviewSteps = (t: { trace: readonly { sub?: { tool: string }; text?: string }[] }) => t.trace.filter(x => x.sub?.tool === DELIVERY_CHECK).map(x => x.text!.split('\n')[0]);

	/** The real run in small: files written, a compile and tests of helpers, the program never opened. */
	const work = [read('/proj/docs/viewer.md', { plan_item: 1 }), write('/proj/src/viewer.ts', { plan_item: 1 }), command('tsc --noEmit', { plan_item: 1 }), write('/proj/src/pdf.ts', { plan_item: 2 }), write('/proj/src/palette.ts', { plan_item: 2 }), write('/proj/src/helpers.test.ts', { plan_item: 3 }), command('npm test helpers', { plan_item: 3 })];
	const NOT_OPENED = { items: [{ n: 1, proof: [3], missing: 'open a .txt file in the running viewer', tried: 0 }, { n: 2, proof: [], missing: 'open a PDF in the running viewer', tried: 0 }, { n: 3, proof: [7], missing: '', tried: 0 }], left_out: [{ what: 'previous / next page buttons', quote: 'Previous and next page buttons' }, { what: 'playing the audio', quote: 'The audio is played in the viewer.' }, { what: 'a search box', quote: 'A search box finds words' }], tests: ['test/palette.test.ts', 'test/made-up.test.ts'] };

	test('compile and helper tests only: sent back twice, then said plainly; not counted as done and not a failed run', async () => {
		const { record, reviews, agent, ran } = await runCard({ replies: n => work[n] ?? DONE, review: () => NOT_OPENED });
		// the review saw the request, the document, the steps, the changes and the existing test; not the agent's words
		assert.match(reviews[0], /=== REQUEST ===\nBuild the viewer by[\s\S]*=== DOCUMENT \/proj\/docs\/viewer\.md ===\n# Viewer[\s\S]*Items to judge: 1, 2, 3[\s\S]*3\. \[item 1\] anyagent_run_command tsc --noEmit -> ok: exit code 0; output of tsc[\s\S]*- test\/palette\.test\.ts[\s\S]*--- src\/viewer\.ts \(new file\)\n[\s\S]*\+text of \/proj\/src\/viewer\.ts/);
		assert.ok(!reviews[0].includes('All is implemented') && !reviews[0].includes('17 pass') && !reviews[0].includes('going well'));
		// one review: the second answer brought no new work, so the same findings hold and no further call is made
		assert.strictEqual(reviews.length, 1);
		assert.strictEqual(agent.length, work.length + 1 + DELIVERY_ROUNDS);
		const back = userTexts(agent[work.length + 1]).at(-1)!;
		assert.match(back, /^Not finished yet\. A review[\s\S]*- item 1: open a \.txt file in the running viewer\n- item 2: open a PDF in the running viewer\nAsked for, but not in your work:\n- previous \/ next page buttons\n- playing the audio\nExisting tests of the files you changed[^\n]*\n- test\/palette\.test\.ts\nDo this now with your tools/);
		assert.ok(back.length < 1200, String(back.length));
		assert.match(userTexts(agent[work.length + 2]).at(-1)!, /^Still open \(a check counts as impossible only after a real try in this run\)/);
		assert.strictEqual(ran.filter(x => x.startsWith('anyagent_search_files')).length, 1);

		const t = record.intent!;
		assert.deepStrictEqual(t.items.map(i => [i.n, i.state, itemStateText(t, i)]), [[1, 'unchecked', 'changed, not checked'], [2, 'unchecked', 'changed, not checked'], [3, 'answered', 'answered'], [4, 'open', 'not done']]);
		assert.strictEqual(overallProgress(t).text, '1 of 4 items done');
		assert.deepStrictEqual([t.final!.done, t.final!.items.map(i => i.check), t.final!.next.kind], [false, ['partly', 'partly', 'met', 'not'], 'continue']);
		// the run itself is no failure; its header, answer, copies and saved value say what is open
		assert.deepStrictEqual([record.stopReason, record.error, record.goalNotReached], ['done', undefined, undefined]);
		assert.deepStrictEqual(aiAgentRunStatus(record), { state: 'succeeded', label: 'Finished, not all done', partial: true });
		assert.match(String(record.output), /^All is implemented\.\n\nChanged, not checked:\n- 1\. Open a file: open a \.txt file[^\n]*\n- 2\. Pages: [^\n]*\n\nNot done:\n- previous \/ next page buttons\n- playing the audio\n\nExisting tests not run, or failed:\n- test\/palette\.test\.ts$/);
		assert.ok(record.notices.includes(ITEMS_LEFT_NOTICE));
		assert.match(formatAiAgentLog(record), /^AI Agent: Finished, not all done/);
		assert.match(timelineText(t), /1\. Open a file \[changed, not checked\][\s\S]*1 of 4 items done[\s\S]*Not checked yet: open a \.txt file[\s\S]*4\. Also asked for: previous \/ next page buttons; playing the audio \[not done\][\s\S]*Request done: no: item 1, item 2, item 4 \(auto\)/);
		const saved = pickAiAgentRunRecord(JSON.parse(JSON.stringify(record)))!;
		assert.deepStrictEqual([overallProgress(saved.intent!).text, runShortfall(saved.intent)], ['1 of 4 items done', 'Finished, not all done']);
		const host = document.createElement('div');
		renderIntentTimeline(host, saved.intent!, { stepText: () => undefined, write: () => { }, open: new Set() });
		assert.strictEqual(host.querySelector('.intent-overall-text')?.textContent, '1 of 4 items done');
		assert.strictEqual(host.querySelector('.intent-item[data-item="1"] .intent-item-state')?.textContent, ' (changed, not checked)');
		assert.strictEqual(host.querySelector('.intent-item[data-item="1"] .intent-shortfall')?.textContent, 'Not checked yet: open a .txt file in the running viewer');
		assert.strictEqual(host.querySelectorAll('.intent-item[data-item="1"] > .intent-node-head .intent-ok').length, 0);

		// Continue goes on with what is open, says so to the agent, and its result is reviewed again
		assert.deepStrictEqual(saved.progress!.plan!.items.map(i => i.state), ['open', 'open', 'answered', 'open']);
		const next = await runCard({ resume: saved.progress, plan: [], replies: n => [command('open-viewer --all', { plan_item: 1 })][n] ?? DONE, review: () => ({ items: [{ n: 1, proof: [1], missing: '' }, { n: 2, proof: [1], missing: '' }, { n: 4, proof: [1], missing: '' }], left_out: [], tests: [] }) });
		assert.match(userTexts(next.agent[0]).join('\n'), /1\. changed, but not checked: open a \.txt file/);
		assert.match(next.reviews[0], /CHANGED IN AN EARLIER ROUND \(not shown\) ===\nsrc\/viewer\.ts, src\/pdf\.ts/);
		assert.deepStrictEqual([overallProgress(next.record.intent!).text, aiAgentRunStatus(next.record).label, next.record.progress], ['4 of 4 items done', 'Succeeded', undefined]);
	});

	test('everything checked: one review, nothing sent back, nothing marked, nothing added to the answer', async () => {
		const good = [...work, command('open-viewer a.txt b.pdf', { plan_item: 2 }), command('npm test', { plan_item: 3 })];
		const { record, reviews, agent } = await runCard({ replies: n => good[n] ?? DONE, review: () => ({ items: [{ n: 1, proof: [8], missing: '' }, { n: 2, proof: [8], missing: '' }, { n: 3, proof: [9], missing: '' }], left_out: [], tests: [] }) });
		assert.deepStrictEqual([reviews.length, agent.length], [1, good.length + 1]);
		assert.deepStrictEqual([overallProgress(record.intent!).text, record.intent!.final!.done, aiAgentRunStatus(record).label, record.output, record.notices, record.progress], ['3 of 3 items done', true, 'Succeeded', 'All is implemented.', [], undefined]);
		assert.deepStrictEqual(reviewSteps(record), ['Every item was checked and nothing is left out.']);
		// its tokens count toward the run
		assert.ok(record.usage.input >= 1010);
	});

	test('sent back once, the checks are done: reviewed again and accepted', async () => {
		const { record, reviews, agent } = await runCard({
			replies: n => n < work.length ? work[n] : n === work.length ? DONE : [command('open-viewer', { plan_item: 1 }), write('/proj/src/pages.ts', { plan_item: 2 }), command('open-viewer pages', { plan_item: 2 })][n - work.length - 1] ?? DONE,
			review: n => n === 0 ? NOT_OPENED : { items: [{ n: 1, proof: [8], missing: '' }, { n: 2, proof: [10], missing: '' }, { n: 3, proof: [7], missing: '' }], left_out: [], tests: [] }
		});
		assert.deepStrictEqual([reviews.length, agent.length], [2, work.length + 1 + 4]);
		assert.deepStrictEqual([overallProgress(record.intent!).text, record.output, runShortfall(record.intent)], ['3 of 3 items done', 'All is implemented.', undefined]);
		assert.deepStrictEqual(reviewSteps(record), ['2 not checked, 2 left out, 1 existing test file to run (sent back)', 'Every item was checked and nothing is left out.']);
	});

	test('a check that was really tried and could not run is not asked for a second time, and is still not "done"', async () => {
		const { record, agent, reviews } = await runCard({
			replies: n => n < work.length ? work[n] : n === work.length + 1 ? command('open-viewer fails', { plan_item: 1 }) : DONE,
			review: n => ({ items: [{ n: 1, proof: [], missing: 'open a .txt file', tried: n ? 8 : 0 }, { n: 2, proof: [5], missing: '' }, { n: 3, proof: [7], missing: '' }], left_out: [], tests: [] })
		});
		assert.deepStrictEqual([reviews.length, agent.length], [2, work.length + 3]);
		assert.deepStrictEqual([record.intent!.items[0].state, record.intent!.items[0].unchecked], ['unchecked', 'open a .txt file (tried in step 8)']);
		assert.strictEqual(aiAgentRunStatus(record).label, 'Finished, not all checked');
	});

	test('small tasks and answers get no review call', async () => {
		const one = await runCard({ plan: [item('Open a file', 'it opens')], replies: n => work[n] ?? { text: 'Done.' }, review: () => NOT_OPENED });
		const answers = await runCard({ plan: [item('A', 'known', 'answer'), item('B', 'known', 'answer')], replies: n => n === 0 ? read('/proj/docs/viewer.md') : { text: 'It is so.' } });
		assert.deepStrictEqual([one.reviews.length, answers.reviews.length], [0, 0]);
		assert.deepStrictEqual([one.record.intent!.items[0].state, runShortfall(answers.record.intent)], ['answered', undefined]);
	});

	test('the review fails, answers nonsense or has no tokens: the run ends as before, with a notice', async () => {
		for (const review of [{ status: 500, error: 'down' }, { text: 'I think it is fine.' }]) {
			const { record, agent } = await runCard({ replies: n => work[n] ?? DONE, review: () => review });
			assert.strictEqual(agent.length, work.length + 1);
			assert.deepStrictEqual([record.stopReason, overallProgress(record.intent!).text], ['done', '3 of 3 items done']);
			assert.match(record.notices.join('\n'), /The review of the finished work did not run[^\n]*\n\nOriginal error: /);
		}
	});

	test('a later review that fails keeps what the first one found, except for the items worked on since then', async () => {
		const { record } = await runCard({ replies: n => n < work.length ? work[n] : n === work.length + 1 ? command('open-viewer', { plan_item: 1 }) : DONE, review: n => n === 0 ? { ...NOT_OPENED, left_out: [], tests: [] } : { status: 500, error: 'down' } });
		assert.deepStrictEqual(record.intent!.items.map(i => i.state), ['answered', 'unchecked', 'answered']);
	});

	test('the limits: at most two rounds and three reviews; the extra work is told to finish, then its calls are not run', async () => {
		const endless = await runCard({ replies: n => n < work.length ? work[n] : n % 2 ? DONE : command(`open-viewer ${n}`, { plan_item: 1 }), review: () => NOT_OPENED });
		assert.ok(endless.reviews.length <= DELIVERY_MAX_REVIEWS, String(endless.reviews.length));
		assert.ok(endless.agent.length <= work.length + 1 + DELIVERY_ROUNDS * 2 + 1, String(endless.agent.length));
		const busy = await runCard({ replies: (n, r) => n < work.length ? work[n] : n === work.length || userTexts(r).length && JSON.stringify(r.body).includes('Not run. ') ? DONE : command(`open-viewer ${n}`, { plan_item: 1 }), review: () => NOT_OPENED });
		assert.strictEqual(busy.ran.filter(x => x.includes('open-viewer')).length, DELIVERY_EXTRA_CALLS + DELIVERY_GRACE_CALLS);
		assert.strictEqual(JSON.stringify(busy.agent.at(-1)!.body).split(DELIVERY_FINISH_NOW).length - 1, 2);
		assert.strictEqual(busy.record.stopReason, 'done');
	});

	test('a JSON answer is held back the same way, and stays valid JSON', async () => {
		const submit = tool('submit_final_answer', { answer: { ok: true }, item_done: '1: compiled\n2: compiled\n3: 17 pass' });
		const { record, agent } = await runCard({ config: { agentAnswerFormat: 'json', agentAnswerSchema: '{"type":"object"}' } as IAiAgentConfig, replies: n => work[n] ?? submit, review: () => NOT_OPENED });
		assert.deepStrictEqual([agent.length, record.output, record.stopReason], [work.length + 1 + DELIVERY_ROUNDS, { ok: true }, 'done']);
		assert.ok(record.notices.some(n => n.startsWith('Changed, not checked:\n- 1. Open a file')));
	});

	// ----- the claims of the review are checked by code -----

	const step = (no: number, more: Partial<IDeliveryStep> = {}): IDeliveryStep => ({ no, tool: 'anyagent_run_command', call: `cmd ${no}`, text: '{"exit_code":0,"stdout":"ok"}', ok: true, readOnly: false, changed: [], ...more });
	const timeline = (...itemsOfSteps: number[]): IIntentTimeline => {
		const t = new IntentTracker({ items: [1, 2].map(n => ({ title: `I${n}`, doneWhen: `D${n}`, output: 'change' as const })), order: [1, 2] }, undefined, false, true);
		itemsOfSteps.forEach((n, i) => t.onResult(t.onCall('anyagent_run_command', { item: n, why: 'w' }, i + 1), 'ok', 'x', { changed: [`f${n}.ts`] }));
		t.finish('done', true);
		return t.timeline;
	};
	const reply = (...items: object[]) => JSON.stringify({ items, left_out: [], tests: [] });
	const verdict = (t: IIntentTimeline, steps: IDeliveryStep[], text: string) => readDeliveryReply(text, { goal: 'g', rules: '', documents: [], timeline: t, steps, tests: [] }) as IDeliveryVerdict;

	test('a proof must exist, have worked and not be older than the item\'s last change of a code file', () => {
		const t = timeline(1, 1, 1, 2);
		const steps = [step(1, { changed: ['a.ts'] }), step(2), step(3, { changed: ['a.ts'] }), step(4, { changed: ['b.ts'] })];
		assert.deepStrictEqual(verdict(t, steps, reply({ n: 1, proof: [2], missing: '' }, { n: 2, proof: [4], missing: '' })).unchecked, [{ n: 1, missing: 'check it again: the last check was before the last change (D1)' }]);
		assert.deepStrictEqual(verdict(t, steps, reply({ n: 1, proof: [99], missing: '' })).unchecked, [{ n: 1, missing: 'D1' }]);
		assert.deepStrictEqual(verdict(t, [steps[0], step(2), step(3, { ok: false }), steps[3]], reply({ n: 1, proof: [3], missing: '' })).unchecked.length, 1);
		// a note, a ticket field or another item's file after the check does not make it older; an item that was not judged is not accused
		const later = [step(1, { changed: ['a.ts'] }), step(2), step(3, { changed: ['README.md', 'ticket U1-0001'] }), step(4, { changed: ['b.ts'] })];
		assert.deepStrictEqual(verdict(t, later, reply({ n: 1, proof: [2], missing: '' })).unchecked, []);
		assert.strictEqual(typeof readDeliveryReply('fine', { goal: '', documents: [], timeline: t, steps, tests: [] }), 'string');
	});

	test('sent back a second time only for a check that was not tried, or left-out parts not (or partly) worked on', () => {
		const v = (o: Partial<IDeliveryVerdict>): IDeliveryVerdict => ({ unchecked: [], leftOut: [], tests: [], ...o });
		const steps = [step(1), step(2, { changed: ['a.ts'] })];
		const ask = { sentBack: 1, stepsAtAsk: 1, before: v({ leftOut: ['a', 'b'] }) };
		assert.deepStrictEqual([
			goesBack(v({}), { sentBack: 0, stepsAtAsk: 0 }, steps), goesBack(v({ tests: ['x'] }), { sentBack: 0, stepsAtAsk: 0 }, steps),
			goesBack(v({ unchecked: [{ n: 1, missing: 'm' }] }), ask, steps), goesBack(v({ unchecked: [{ n: 1, missing: 'm', tried: 2 }] }), ask, steps),
			goesBack(v({ leftOut: ['a'] }), ask, steps), goesBack(v({ leftOut: ['a', 'b'] }), ask, steps), goesBack(v({ leftOut: ['a', 'b'] }), { ...ask, stepsAtAsk: 2 }, steps),
			goesBack(v({ tests: ['x'] }), ask, steps), goesBack(v({ leftOut: ['a'] }), { ...ask, sentBack: DELIVERY_ROUNDS }, steps)
		], [false, true, true, false, true, false, true, false, false]);
	});

	test('the saved states: done items only; no review keeps what an earlier round left open; the conclusion call does not hide it', () => {
		const t = timeline(1, 2);
		applyDelivery(t, { unchecked: [{ n: 1, missing: 'open it' }], leftOut: ['zoom'], tests: [] });
		assert.deepStrictEqual([unfinishedItems(t), overallProgress(t).done], [[1, 3], 1]);
		const c = answeredByConclusion(t);
		assert.deepStrictEqual([overallProgress(c).text, c.final!.items.map(i => i.check), deliveryText(c)], ['1 of 3 items done', ['partly', 'met', 'not'], 'Changed, not checked:\n- 1. I1: open it\n\nNot done:\n- zoom']);
		const again = timeline(1, 2);
		again.items[0].unchecked = 'open it';
		applyDelivery(again, undefined);
		assert.strictEqual(again.items[0].state, 'unchecked');
		const plain = timeline(1, 2);
		const before = JSON.stringify(plain);
		applyDelivery(plain, undefined);
		assert.strictEqual(JSON.stringify(plain), before, 'a run without a review is as before');
	});

	test('what the review reads stays within its limits, and says what was cut', () => {
		const t = timeline(1, 2);
		const many = Array.from({ length: 900 }, (_, i) => step(i + 1, { call: 'x'.repeat(900), text: 'y'.repeat(3000), readOnly: i % 3 === 0 }));
		const text = stepsText(t, many);
		assert.ok(text.length <= 45200 && /^\[steps that only read are not listed\]\n\[cut: \d+ earlier steps\]\n/.test(text) && text.includes('\n900. '), String(text.length));
		const file = (id: string, n: number) => ({ kind: 'file_created' as const, id, title: id, open: 'file' as const, target: id, diff: 'z'.repeat(n) });
		const c = changesText([file('big.ts', 90000), file('small.ts', 100)] as never);
		assert.ok(c.cut && c.text.length < 70300 && c.text.includes('z'.repeat(100)) && /\[cut: 20100 more characters\]/.test(c.text));
		assert.ok(DELIVERY_SYSTEM_PROMPT.length < 2600, String(DELIVERY_SYSTEM_PROMPT.length));
	});

	test('documents and covering tests are found by name', () => {
		// allow-any-unicode-next-line
		assert.deepStrictEqual(documentsNamedIn('按 /a/docs/design_x.md 做（见 docs/b.txt），不是 x.mdx。See "c.markdown".'), ['/a/docs/design_x.md', 'docs/b.txt', 'c.markdown']);
		assert.deepStrictEqual(coveringTestsSearch(['src/index.ts', 'src/cardPalette.ts', 'src/x.test.ts', 'notes.md'])?.query, '\\b(cardPalette)\\b');
		assert.strictEqual(coveringTestsSearch(['notes.md']), undefined);
		assert.deepStrictEqual(coveringTests(['t/a.test.ts:1: x', 't/b.test.ts:1: x', 't/b.test.ts:2: x', 'src/c.ts:1: x', 't/own.test.ts:1: x'], ['/p/t/own.test.ts']), ['t/b.test.ts', 't/a.test.ts']);
		assert.match(deliveryMessage({ unchecked: [{ n: 1, missing: 'm', tried: 4 }], leftOut: [], tests: [] }, false), /- item 1: m \(step 4 tried it and could not\)/);
	});

	test('work done only by commands: the review sees the changes, the new files and the commits; an earlier check is too old; others are only named', async () => {
		const start: IRepoSnapshot = { at: 0, repos: [{ root: '/proj', state: { head: 'h1', files: new Map([['mine.ts', { isNew: false }]]) }, texts: new Map([['mine.ts', 'user text']]) }] };
		const now: IRepoChanges = { files: [{ path: '/proj/src/viewer.ts', after: 'open the text file' }, { path: '/proj/src/palette.ts', before: 'old', after: 'old\nviewer' }, { path: '/proj/other.ts', before: 'a', after: 'b' }], commits: new Map([['c1', ['/proj/src/palette.ts', '/proj/mine.ts']]]), more: 0 };
		const steps = [
			command('ls', { plan_item: 1 }),
			command('python3 write_viewer.py', { plan_item: 1 }),
			command('node viewer.js a.txt', { plan_item: 1 }),
			command('python3 edit.py && git commit -am x', { plan_item: 2 }),
			command('npm test', { plan_item: 3 }),
			// the program was run before this change of the same file
			command('python3 fix_viewer.py', { plan_item: 1 })
		];
		const effects: Record<string, Pick<ICodingToolRun, 'commandFiles' | 'commits'>> = {
			'python3 write_viewer.py': { commandFiles: [{ path: '/proj/src/viewer.ts', after: 'v1' }] },
			'python3 edit.py && git commit -am x': { commits: [{ id: 'c1', title: 'Add the viewer' }] },
			'python3 fix_viewer.py': { commandFiles: [{ path: '/proj/src/viewer.ts', before: '(its content before the command)', after: 'open the text file' }] }
		};
		const { reviews, agent, ran } = await runCard({
			goal: 'Build the viewer as docs/viewer.md says.', replies: n => steps[n] ?? DONE, repo: { start, now }, commandEffect: cmd => effects[cmd] ?? {},
			review: () => ({ items: [{ n: 1, proof: [3], missing: '' }, { n: 2, proof: [4], missing: '' }, { n: 3, proof: [5], missing: '' }], left_out: [], tests: [] })
		});
		assert.deepStrictEqual(ran.slice(0, 3), ['anyagent_run_command ls', 'snapshot', 'anyagent_run_command python3 write_viewer.py'], 'the state before the first command that may change something');
		assert.strictEqual(ran.filter(x => x.startsWith('since')).at(-1), 'since c1');
		const q = reviews[0];
		assert.match(q, /=== DOCUMENT \/proj\/docs\/viewer\.md ===/, 'named by its path in the project, and the agent never read it');
		assert.match(q, /--- src\/viewer\.ts \(new file\)\n[\s\S]*\+open the text file/);
		assert.match(q, /--- src\/palette\.ts \(changed\)\n[\s\S]*\+viewer/);
		assert.match(q, /4\. \[item 2\] CHANGED commit c1 "Add the viewer", src\/palette\.ts with anyagent_run_command/);
		assert.ok(!q.includes('its content before the command') && !q.includes('user text') && !q.includes('--- other.ts'), q);
		assert.match(q, /=== ALSO CHANGED SINCE THE START[^\n]*===\nother\.ts/);
		assert.match(q, /=== EXISTING TESTS[^\n]*===\n- test\/palette\.test\.ts/, 'tests of a file changed by a command');
		const back = userTexts(agent[steps.length + 1]).at(-1)!;
		assert.match(back, /- item 1: check it again: the last check was before the last change/);
		assert.ok(!/item [23]:/.test(back), back);
	});

	test('a check is not too old after a note, a new test, a report the run wrote or a commit', async () => {
		const steps = [write('/proj/src/viewer.ts', { plan_item: 1 }), command('node viewer.js a.txt', { plan_item: 1 }), write('/proj/src/viewer.test.ts', { plan_item: 1 }), write('/proj/docs/log.md', { plan_item: 1 }), command('git commit -am x', { plan_item: 1 }), command('node report.js', { plan_item: 1 })];
		const { agent } = await runCard({
			plan: PLAN.slice(0, 2), replies: n => steps[n] ?? DONE,
			commandEffect: cmd => cmd.startsWith('git') ? { commits: [{ id: 'c1', title: 'x' }] } : cmd.includes('report') ? { commandFiles: [{ path: '/proj/out/report.json', after: '{}' }] } : {},
			review: () => ({ items: [{ n: 1, proof: [2], missing: '' }], left_out: [], tests: [] })
		});
		assert.strictEqual(agent.length, steps.length + 1, 'nothing sent back');
	});

	test('what git says since the start: the text before and after, commits of this run only, no protected file, nothing that was there before', async () => {
		const h = (n: number) => String(n).repeat(40);
		const disk = new Map([['/p/dirty.ts', 'mine'], ['/p/dirty2.ts', 'mine 2'], ['/p/.env', 'KEY=1']]);
		let head = h(1);
		let state = ['? dirty.ts', '? dirty2.ts', '? .env'];
		const reads: string[] = [];
		const args: string[] = [];
		const host: IRepoEvidenceHost = {
			git: async a => {
				args.push(a.includes('status') ? 'status' : a[0]);
				const ok = (stdout: string) => ({ exitCode: 0, stdout });
				if (a.includes('status')) { return ok([`# branch.oid ${head}`, ...state, ''].join('\0')); }
				if (a[0] === 'show' && a[1] === '-s') { return ok(a[3] === 'new' ? '9999999999\n' : '1000\n'); }
				if (a[0] === 'show') { return a[2] === `${h(1)}:src/a.ts` ? ok('one\r\n') : a[2] === `${h(1)}:src/same.ts` ? ok('same\r\n') : { exitCode: 128, stdout: '' }; }
				return ok((a.at(-1) === 'new' || a.at(-1) === head ? ['src/a.ts', 'src/new.ts', 'src/same.ts'] : ['pulled.ts']).join('\0') + '\0');
			},
			read: async p => { reads.push(p); return disk.get(p); },
			join: (root, rel) => `${root}/${rel}`,
			isProtected: async (_root, rel) => rel === '.env'
		};
		const start = await takeRepoSnapshot(host, ['/p']);
		// the run changes one file that was changed before, and commits two others in one command; .env changes too
		disk.set('/p/dirty.ts', 'mine and the run').set('/p/src/a.ts', 'two').set('/p/src/new.ts', 'n').set('/p/src/same.ts', 'same\n').set('/p/.env', 'KEY=2');
		head = h(2);
		state = ['? dirty.ts', '? dirty2.ts', '? .env'];
		const r = await repoChangesSince(host, start, ['new', 'old']);
		assert.deepStrictEqual([...r.files].sort((a, b) => a.path < b.path ? -1 : 1), [{ path: '/p/dirty.ts', before: 'mine', after: 'mine and the run' }, { path: '/p/src/a.ts', before: 'one\r\n', after: 'two' }, { path: '/p/src/new.ts', after: 'n' }]);
		assert.deepStrictEqual([...r.commits], [['new', ['/p/src/a.ts', '/p/src/new.ts', '/p/src/same.ts']]]);
		assert.ok(!reads.includes('/p/.env'));
		assert.ok(args.every(a => ['status', 'show', 'diff-tree'].includes(a)), 'git only reads');
	});
});
