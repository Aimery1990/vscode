/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { renderIntentTimeline } from '../../browser/intentTimelineView.js';
import { IAgentLoopRequest, IAgentToolOutcome } from '../../common/agentLoop.js';
import { formatCommandResult } from '../../common/codingTools.js';
import { GOAL_MS, GOAL_STEPS, ISaidApproach, MAX_CAUSE_REFUSALS } from '../../common/goalProgress.js';
import { buildReplanRequest, IIntentPlan, IIntentTimeline, IntentTracker, mapIntentResume, planBlock, readIntentResume, stripStepFields, timelineText } from '../../common/intentPlan.js';
import { IStepCheckReply } from '../../common/stepCheck.js';
import { NoProgressTracker } from '../../common/repeatFileReads.js';
import { FakeLlmTransport, IRecordedRequest, isReplanRequest, ScriptedReply } from './fakeLlmTransport.js';

suite('CI-255 what was tried for a goal, and whether it gets nearer', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const RUN = 'anyagent_run_command';
	const READ = 'anyagent_read_file';
	const EDIT = 'anyagent_edit_file';
	const PDF = 'Show the first PDF page';
	const PDF_DONE = 'the first page of book.pdf is drawn in the card';
	const f = (extra: Record<string, unknown> = {}) => stripStepFields({ step_why: 'Because', step_expect: 'The page is drawn', last_result: 'met: ran', last_progress: 'half', last_decision: 'continue: go on', ...extra }).fields;
	const plan = (n = 2): IIntentPlan => ({ items: Array.from({ length: n }, (_, i) => ({ title: i ? `Item ${i + 1}` : PDF, doneWhen: i ? 'it works' : PDF_DONE, output: 'change' as const })), order: Array.from({ length: n }, (_, i) => i + 1) });
	const result = (stdout: string, exit = 0) => JSON.stringify(formatCommandResult({ exitCode: exit, stdout, stderr: '', durationMs: 5, timedOut: false }, 'node check.mjs', '/proj', 300));
	const said = (n: number, what: string, outcome: ISaidApproach['outcome'] = 'failed', evidenceStep?: number): ISaidApproach => ({ n, what, outcome, why: 'pdfjsLib is undefined', ...(evidenceStep ? { evidenceStep } : {}) });

	/** A tracker with a clock and short ways to make steps. */
	function goalRun(items = 2) {
		let now = 0;
		let turn = 0;
		const t = new IntentTracker(plan(items), undefined, false, true, () => now);
		const step = (tool: string, extra: Record<string, unknown> = {}, ms = 1000) => {
			now += ms;
			turn++;
			const fields = f(extra);
			const gate = t.gate(fields, turn, tool);
			if (gate.run) {
				t.onResult(t.onCall(tool, fields, turn, tool === RUN ? { command: 'node check.mjs' } : { path: 'loader.ts' }), 'ok', tool === RUN ? result(`undefined ${turn}`) : 'text', tool === EDIT ? { changed: ['loader.ts'] } : undefined);
			}
			return gate;
		};
		/** Edit, run, edit, run ... until a check is due; gives it `reply`. */
		const until = (reply: Partial<IStepCheckReply>, extra: Record<string, unknown> = {}) => {
			for (let i = 0; i < 400; i++) {
				step(i % 2 ? RUN : EDIT, extra);
				const due = t.checkDue();
				if (due) {
					return { due, stuck: t.applyCheck(due, { steps: [], nearer: { yes: false }, ...reply }), steps: i + 1 };
				}
			}
			throw new Error('no check was due');
		};
		return { t, step, until, note: () => t.stepNote(turn, false) ?? '', wait: (ms: number) => { now += ms; } };
	}

	// ----- 1. and 4.: kept for the whole run -----

	test('a split and a second split keep the first title and done-when; the pieces share the approaches and the counts; Continue too', () => {
		const r = goalRun();
		r.until({ approaches: [said(1, 'script tag')] });
		r.step(EDIT, { last_decision: 'split: Make loader.ts compile (done when: 0 errors) | Page buttons' });
		r.step(EDIT, { last_decision: 'split: Fix line 155 (done when: it compiles) | Text layer' });
		const first = { title: PDF, doneWhen: PDF_DONE };
		assert.deepStrictEqual(r.t.timeline.items.map(i => [i.n, i.title, i.first, i.goal]), [[1, 'Fix line 155', first, 1], [2, 'Item 2', undefined, undefined], [3, 'Page buttons', first, 1], [4, 'Text layer', first, 1]]);
		assert.match(r.note(), /Item 1 is split into smaller pieces:[\s\S]*The goal stays: Show the first PDF page \(done when: the first page of book\.pdf is drawn in the card\)\./);
		const goal = r.t.timeline.goals!.find(g => g.n === 1)!;
		assert.deepStrictEqual([goal.title, goal.approaches.map(a => a.what), goal.steps], [PDF, ['script tag'], 9]);
		// saved with secrets masked, read back and restored
		const saved = readIntentResume(JSON.parse(JSON.stringify(mapIntentResume(r.t.resumeState(1)!, x => x.replace('undefined', '***')))))!;
		const t2 = new IntentTracker(saved, undefined, false, true);
		t2.restore(saved);
		assert.deepStrictEqual(t2.timeline.items.map(i => [i.title, i.first?.title, i.goal]), r.t.timeline.items.map(i => [i.title, i.first?.title, i.goal]));
		const g2 = t2.timeline.goals!.find(g => g.n === 1)!;
		assert.deepStrictEqual([g2.steps, g2.approaches[0].why, g2.approaches[0].outcome], [9, 'pdfjsLib is ***', 'failed']);
		assert.match(t2.goalsBlock(), /Items 1, 3, 4 are parts of: Show the first PDF page \(done when: .*\)\. That stays the goal\.\nTried so far for "Show the first PDF page":\n1\. script tag: failed \(pdfjsLib is \*\*\*\)/);
		assert.match(buildReplanRequest('Q', t2.timeline, 3, 'x', undefined, {}), /It is a part of: Show the first PDF page[\s\S]*1\. script tag: failed/);
	});

	test('when all pieces are finished, the model is reminded of the first done-when', () => {
		const r = goalRun();
		r.step(EDIT);
		r.step(EDIT, { last_decision: 'split: It compiles | It loads' });
		r.note();
		r.step(READ, { plan_item: 3, item_done: '1: 0 errors' });
		assert.doesNotMatch(r.note(), /All parts/);
		r.step(EDIT, { plan_item: 3 });
		r.step(READ, { plan_item: 3, item_done: '3: loaded' });
		assert.match(r.note(), /All parts of "Show the first PDF page" are finished\. It is done when: the first page of book\.pdf is drawn in the card\. If no result shows that yet, show it now/);
	});

	test('a plan saved before CI-255 is read as before; broken goals are left out', () => {
		const old = { v: 1, items: [{ title: 'A', doneWhen: 'a', state: 'open', round: 1, changes: 0, tried: [] }], order: [1] };
		assert.strictEqual(readIntentResume(old)!.goals, undefined);
		assert.strictEqual(readIntentResume({ ...old, goals: [{ n: 'x' }, undefined, 5] })!.goals, undefined);
		assert.deepStrictEqual(readIntentResume({ ...old, goals: [{ n: 1, title: 'A', cause: { approach: 9 }, steps: -4, stretch: 99 }] })!.goals, [{ n: 1, title: 'A', doneWhen: '', approaches: [], causes: [], steps: 0, ms: 0, stretch: 4, misses: 0, circles: 0 }]);
	});

	// ----- 2. back at a failed approach -----

	/** script tag fails, then eval fails, then the work is back at the script tag. */
	const circle = () => {
		const r = goalRun();
		r.until({ approaches: [said(1, 'script tag')] });
		assert.match(r.note(), /Tried so far for "Show the first PDF page":\n1\. script tag: failed \(pdfjsLib is undefined\)\nDo not go back to a failed one without a new fact\./);
		r.until({ approaches: [said(1, 'script tag'), said(2, 'eval')] });
		assert.strictEqual(r.t.timeline.goals![0].cause, undefined, 'the approach it just left is no return');
		r.until({ approaches: [said(2, 'eval'), said(1, 'the script tag again', 'open')] });
		return r;
	};

	test('back at a failed approach without a new fact: a change is not run until its cause was shown by a step', () => {
		const r = circle();
		assert.match(r.note(), /STOP: FIND THE CAUSE FIRST\. You are back at an approach that already failed: script tag \(pdfjsLib is undefined\)[\s\S]*2\. eval: failed/);
		const refused = r.step(EDIT);
		assert.ok(!refused.run && /^Not run: the cause of the failure of "script tag" is not known yet\./.test(refused.message));
		const noCheck = r.step(EDIT, { last_decision: 'cause: the define of the window takes the library' });
		assert.ok(!noCheck.run && /no step since then shows a cause/.test(noCheck.message));
		assert.ok(r.step(EDIT, { last_decision: 'diagnose: print whether define exists' }).run, 'a change that only looks for the cause runs');
		assert.ok(r.step(RUN).run);
		const at = r.t.timeline.entries.filter(e => e.k === 'step').length;
		assert.ok(r.step(EDIT, { last_decision: `cause: the define of the window takes the library, shown by step ${at}` }).run);
		const g = r.t.timeline.goals![0];
		assert.deepStrictEqual([g.cause, g.causes], [undefined, [`the define of the window takes the library (step ${at})`]]);
		assert.ok(r.step(EDIT).run);
		// with the cause known the approach may be tried again; when it fails again, the next return counts
		assert.strictEqual(r.until({ approaches: [said(1, 'script tag')] }).stuck, undefined);
		assert.strictEqual(r.until({ approaches: [said(1, 'script tag')] }).stuck?.trigger, 'back again at an approach that had failed (script tag)');
		assert.match(timelineText(r.t.timeline), /Back at an approach that had failed, so its cause comes first: script tag: pdfjsLib is undefined/);
	});

	test('a new fact named by a later step, or only looking into the failure, is no return', () => {
		const r = goalRun();
		const { due } = r.until({ approaches: [said(1, 'script tag')] });
		r.step(READ);
		const fact = due.to + 2;
		r.until({ approaches: [said(1, 'script tag', 'open', fact)] });
		assert.strictEqual(r.t.timeline.goals![0].cause, undefined);
		assert.strictEqual(r.t.timeline.goals![0].approaches[0].outcome, 'open');
		const r2 = goalRun();
		r2.until({ approaches: [said(1, 'script tag')] });
		for (let i = 0; i < 8; i++) {
			r2.step(RUN);
			const d = r2.t.checkDue();
			if (d) {
				r2.t.applyCheck(d, { steps: [], nearer: { yes: false }, approaches: [said(1, 'script tag')] });
			}
		}
		// the last edit was made before the failure was known
		assert.strictEqual(r2.t.timeline.goals![0].cause, undefined, 'commands that look for the reason');
	});

	test('"change: <an approach that failed>" is noticed before anything is changed', () => {
		const r = goalRun();
		r.until({ approaches: [said(1, 'script tag')] });
		r.step(READ, { last_decision: 'change: insert a script element again' });
		const due = r.t.checkDue()!;
		assert.strictEqual(due.turn, 'insert a script element again');
		r.t.applyCheck(due, { steps: [], nearer: { yes: false }, approaches: [said(1, 'script tag', 'open')] });
		assert.ok(!r.step(EDIT).run);
	});

	test('an agent that will not look for the cause gets another strategy instead of being blocked for ever', () => {
		const r = circle();
		const gates = Array.from({ length: MAX_CAUSE_REFUSALS }, () => r.step(EDIT).run);
		assert.deepStrictEqual(gates, [false, false, true]);
		assert.strictEqual(r.t.applyCheck(r.t.checkDue()!, { steps: [], nearer: { yes: false } })?.trigger, 'back at an approach that had failed, and its cause was not looked for');
	});

	// ----- 3. limits -----

	/** Goes on without getting nearer; what the goal's limit leads to each time. */
	const stuckTimes = (r: ReturnType<typeof goalRun>, n: number, each: (k: number) => void = () => { }) => {
		const out: string[] = [];
		for (let i = 0; i < 1000 && out.length < n; i++) {
			const { stuck } = r.until({});
			if (stuck) {
				out.push(r.t.startGoalChange(stuck));
				each(out.length);
			}
		}
		return out;
	};

	test('no nearer: another strategy, then set aside with all its parts, then once more, then it could not be finished; edits, renames and splits change nothing', () => {
		const r = goalRun(3);
		r.step(EDIT);
		r.step(EDIT, { last_decision: 'split: It compiles | It loads' });
		const before = r.t.timeline.entries.length;
		assert.deepStrictEqual(stuckTimes(r, 2, k => k === 1 && r.t.applyReplan(1, { answerNow: false, approach: '', why: '', pieces: [{ title: 'New name', doneWhen: 'x' }, { title: 'More', doneWhen: 'y' }] })), ['call', 'aside']);
		assert.ok(r.t.timeline.entries.length - before < 2 * GOAL_STEPS + 12, 'about 80 steps, not hours');
		assert.deepStrictEqual(r.t.timeline.items.map(i => i.state), ['aside', 'active', 'open', 'aside', 'aside']);
		assert.deepStrictEqual(r.t.timeline.order, [2, 3, 1, 5, 4]);
		assert.match(r.t.replanMessage(1, 'aside', undefined, undefined, '', 'no nearer to its goal after 40 steps'), /item 1 \(New name\) and the other parts of its goal are set aside for now: no nearer to its goal after 40 steps\. .* Go on with item 2\./);
		r.step(READ, { plan_item: 3, item_done: '2: no change needed: there' });
		r.step(READ, { plan_item: 3, item_done: '3: no change needed: there' });
		assert.strictEqual(r.t.takeReturn(), 1);
		assert.deepStrictEqual(stuckTimes(r, 2), ['call', 'cap']);
		assert.match(r.t.timeline.items[0].evidence!, /^no nearer to its goal after \d+ steps/);
	});

	test('the only item left is not set aside: its second round starts at once', () => {
		assert.deepStrictEqual(stuckTimes(goalRun(1), 4), ['call', 'fresh', 'call', 'cap']);
	});

	test('the time counts too, but not one long command, nor the hours the user needed to answer', () => {
		const r = goalRun();
		r.step(READ, {}, 10 * GOAL_MS);
		assert.ok(r.t.timeline.goals![0].ms < GOAL_MS);
		for (let i = 0; i < 8 && !r.t.checkDue(); i++) {
			r.step(READ, {}, GOAL_MS / 6);
		}
		const g = r.t.timeline.goals![0];
		assert.ok(g.steps < GOAL_STEPS && r.t.checkDue()?.limit, `${g.steps} steps`);
	});

	test('a goal that gets nearer is never stuck, and is asked less and less; "nearer" needs a step that shows it', () => {
		const r = goalRun();
		let limits = 0;
		let checks = 0;
		for (let i = 0; i < 600; i++) {
			r.step(i % 2 ? RUN : EDIT);
			const due = r.t.checkDue();
			if (due) {
				checks++;
				limits += due.limit ? 1 : 0;
				assert.strictEqual(r.t.applyCheck(due, { steps: [], nearer: { yes: true, step: due.to } }), undefined);
			}
		}
		assert.ok(checks <= 16, `${checks} short calls in 600 steps`);
		assert.strictEqual(r.t.timeline.goals![0].misses, 0);
		const r2 = goalRun();
		assert.deepStrictEqual([r2.until({ nearer: { yes: true, step: 999 } }).due.to > 0, r2.t.timeline.goals![0].steps > 0], [true, true], 'an unknown step shows nothing');
	});

	test('without an answer of the check the facts decide: a finished item or a new passed command is something, edits alone are not', () => {
		const r = goalRun();
		const go = (passed: boolean) => {
			for (let i = 0; i < 200; i++) {
				r.step(EDIT);
				if (passed) {
					r.t.onResult(r.t.onCall(RUN, f(), 1000 + i, { command: `t${i}` }), 'ok', result('ok'), { passed: `t${i}` });
				}
				const due = r.t.checkDue();
				const stuck = due && r.t.applyCheck(due, undefined);
				if (due?.limit) {
					return !!stuck;
				}
			}
			return undefined;
		};
		assert.deepStrictEqual([go(true), go(false)], [false, true]);
	});

	// ----- the replay -----

	interface IReplay {
		readonly items: readonly { title: string; done_when: string; output: string }[];
		readonly agent: (r: IRecordedRequest, last: string) => ScriptedReply;
		readonly tool: (name: string, args: Record<string, unknown>) => string;
		readonly check?: (r: IRecordedRequest) => ScriptedReply;
		readonly maxSteps: number;
	}
	const textOf = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]);
	async function replay(o: IReplay) {
		const llm = new FakeLlmTransport(r => o.agent(r, String(textOf(r).filter(m => m.role === 'user').at(-1)?.content)), {
			stepFields: 'as-is', check: o.check,
			plan: r => isReplanRequest(r) ? { text: '{"decision":"new_approach","approach":"Read how the window loads other libraries, then do the same.","why":"the ways tried all failed"}' } : { text: JSON.stringify({ items: o.items }) }
		});
		const np = new NoProgressTracker();
		const inputSchema = { type: 'object', properties: { path: { type: 'string' }, command: { type: 'string' } } };
		const request: IAgentLoopRequest = { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'key-of-test', baseUrl: 'https://llm.example.com/v1' }, systemPrompt: 's', userMessage: 'u', tools: [RUN, READ, EDIT].map(name => ({ name, description: name, inputSchema })), effort: 'default', maxSteps: o.maxSteps, intent: { request: 'Finish the Reader' } };
		let n = 0;
		const r = await runAgentLoop(llm, request, {
			invokeTool: async (call): Promise<IAgentToolOutcome> => {
				const text = `${o.tool(call.name, call.args)} #${++n}`;
				np.restart();
				return call.name === EDIT ? { text, realChange: true, made: [String(call.args.path)] } : { text: call.name === RUN ? result(text) : text };
			},
			noProgress: { repeated: () => np.repeated, restart: () => np.restart() }
		}, CancellationToken.None);
		return { r, llm, steps: r.intent!.entries.flatMap(e => e.k === 'step' ? [e] : []) };
	}
	/** What a careful reader of the steps says: the approach is in the agent's own words ("[script tag]"). */
	const reader = (r: IRecordedRequest): ScriptedReply => {
		const text = String(textOf(r).at(-1)!.content);
		const known = [...text.matchAll(/^(\d+)\. (.+?): (?:failed|works|not decided yet)/gm)].map(m => ({ n: Number(m[1]), what: m[2] }));
		const approaches: object[] = [];
		const checks: object[] = [];
		let drawn = 0;
		for (const part of text.split(/\n(?=Step \d+: )/).slice(1)) {
			const no = Number(/^Step (\d+)/.exec(part)![1]);
			const what = /Edited .*\[(.+?)\]/.exec(part)?.[1];
			if (what) {
				let k = known.find(x => x.what === what);
				if (!k) {
					known.push(k = { n: known.length + 1, what });
				}
				approaches.push({ n: k.n, what, outcome: 'failed', why: 'pdfjsLib stays undefined', new_fact_step: 0 });
			}
			if (part.includes('page 1 is drawn')) {
				drawn = no;
			} else if (part.includes('came back:')) {
				checks.push({ step: no, check: 'not', why: 'pdfjsLib is undefined, no page' });
			}
		}
		return { text: JSON.stringify({ steps: checks, approaches, nearer: !!drawn, nearer_step: drawn }) };
	};
	const call = (name: string, args: Record<string, unknown>, more: Record<string, unknown> = {}): ScriptedReply => ({ tools: [{ name, args: { ...args, step_why: 'go on', step_expect: 'the first PDF page is shown', last_result: 'met: pdfjsLib still undefined', last_progress: 'half: going on', last_decision: 'continue: next', ...more } }] });
	const ITEMS = [{ title: PDF, done_when: PDF_DONE, output: 'change' }, { title: 'Fix the notes list', done_when: 'notes are listed', output: 'change' }];
	const WAYS = ['script tag', 'blob worker', 'eval', 'module script', 'script tag', 'eval'];
	/** As in the real run: one way after the other and round again, each edit a new text, "met" for whatever ran, and a split that renames the item. */
	const circling = () => {
		let k = 0;
		return (extra: Record<string, unknown> = {}): ScriptedReply => {
			const i = k++;
			const way = WAYS[Math.floor(i / 2) % WAYS.length];
			return i === 13 ? call(RUN, { command: 'node check.mjs' }, { last_decision: 'split: Make loader.ts compile (done when: 0 errors) | Page buttons (done when: they turn the page)', ...extra })
				: i % 2 ? call(RUN, { command: 'node check.mjs' }, extra) : call(EDIT, { path: 'loader.ts' }, { step_why: `Load it with a [${way}]`, ...extra });
		};
	};
	const tool = (name: string, args: Record<string, unknown>) => name === RUN ? String(args.command).includes('notes') ? 'notes are listed' : 'pdfjsLib: undefined, script loaded: false' : 'text';

	test('REPLAY of the real run, an agent that listens: the circle is caught, the cause is found, the page is drawn', async () => {
		const next = circling();
		let stage = 0;
		const { r, llm, steps } = await replay({
			items: ITEMS, maxSteps: 300, check: reader,
			tool: (name, args) => name === RUN && args.command === 'node check.mjs' && stage > 3 ? 'page 1 is drawn' : name === RUN && args.command === 'node why.mjs' ? 'define exists: true' : tool(name, args),
			agent: (_r, last) => {
				if (stage === 0 && !last.includes('FIND THE CAUSE')) {
					return next();
				}
				switch (stage++) {
					case 0: return call(RUN, { command: 'node why.mjs' }, { step_expect: 'whether define exists' });
					case 1: return call(EDIT, { path: 'loader.ts' }, { step_why: 'Hide define while it loads [script tag without define]', last_result: 'met: define exists', last_decision: 'cause: the define of the window takes the library' });
					case 2: return call(READ, { path: 'loader.ts' });
					case 3: return call(RUN, { command: 'node check.mjs' });
					case 4: return call(EDIT, { path: 'notes.ts' }, { plan_item: 2, last_result: 'met: page 1 is drawn', item_done: '1: page 1 is drawn' });
					default: return { text: 'Both work.' };
				}
			}
		});
		assert.strictEqual(r.stopReason, 'done');
		const caught = r.intent!.entries.findIndex(e => e.k === 'replan' && e.note === 'circle');
		const before = r.intent!.entries.slice(0, caught).filter(e => e.k === 'step').length;
		assert.ok(caught > 0 && before <= 14, `caught after ${before} steps`);
		const g = r.intent!.goals![0];
		assert.deepStrictEqual(g.approaches.slice(0, 4).map(a => `${a.what} ${a.outcome}`), ['script tag failed', 'blob worker failed', 'eval failed', 'module script failed']);
		assert.match(g.causes[0], /define of the window takes the library/);
		assert.ok(steps.filter(s => s.tool === RUN && s.corrected).length >= 4, 'the checks of the runs are corrected');
		assert.ok(llm.checkRequests.length <= 6, `${llm.checkRequests.length} short calls`);
	});

	test('REPLAY, an agent that never listens: the PDF is set aside, the other item gets done, and the run ends and says so', async () => {
		const next = circling();
		let notes = 0;
		const { r, steps } = await replay({
			items: ITEMS, maxSteps: 1000, check: reader, tool,
			agent: (req, last) => {
				if (!req.body.tools || /tools are now turned off/.test(last)) {
					return { text: 'The notes list works. The PDF page does not show.' };
				}
				const now = /\[PLAN: [^\]]*?(\d+) working/.exec(last)?.[1];
				if (now === '2') {
					return notes++ ? call(RUN, { command: 'node notes.mjs' }, { plan_item: 2, last_result: 'met: written', item_done: '2: notes are listed' }) : call(EDIT, { path: 'notes.ts' }, { plan_item: 2 });
				}
				return next(now ? { plan_item: Number(now) } : {});
			}
		});
		const firstOther = steps.findIndex(s => s.item === 2);
		assert.ok(firstOther > 0 && firstOther <= 2 * GOAL_STEPS + 5, `the other item starts after ${firstOther} steps`);
		assert.strictEqual(r.intent!.items[1].state, 'done');
		assert.strictEqual(r.intent!.items[0].state, 'failed');
		assert.strictEqual(r.stopReason, 'no_progress');
		assert.ok(steps.length < 400, `${steps.length} steps in all`);
		assert.deepStrictEqual([r.intent!.items[0].title, r.intent!.items[0].first?.title], ['Make loader.ts compile', PDF]);
	});

	test('a healthy long run (edit, compile, fix, test) is not disturbed', async () => {
		let i = 0;
		let errors = 60;
		const { r, llm, steps } = await replay({
			items: ITEMS.slice(0, 1), maxSteps: 400,
			tool: name => name === RUN ? `${errors = Math.max(0, errors - 1)} errors left` : 'text',
			check: req => {
				const last = [...String(textOf(req).at(-1)!.content).matchAll(/^Step (\d+): Ran/gm)].at(-1);
				return { text: JSON.stringify({ steps: [], approaches: [{ n: 1, what: 'port it file by file', outcome: 'open', why: 'errors go down', new_fact_step: 0 }], nearer: true, nearer_step: Number(last?.[1] ?? 0) }) };
			},
			agent: () => ++i > 240 ? { text: 'Done.' } : [call(EDIT, { path: 'a.ts' }), call(RUN, { command: 'tsc' }, { last_result: 'met: changed' }), call(EDIT, { path: 'b.ts' }, { last_result: 'not: errors are left' }), call(RUN, { command: 'npm test' }, { last_result: 'met: changed' })][i % 4]
		});
		assert.strictEqual(steps.length, 240);
		assert.strictEqual(r.intent!.entries.filter(e => e.k === 'replan').length, 0);
		assert.strictEqual(r.intent!.gate?.rejected ?? 0, 0);
		assert.ok(!/STOP: FIND|CHANGE YOUR STRATEGY|PLAN CHANGE|counts as not/.test(JSON.stringify(llm.requests.at(-1)!.body)));
		assert.ok(llm.checkRequests.length <= 8, `${llm.checkRequests.length} short calls in 240 steps`);
	});

	// ----- what the user sees; the size of the prompt -----

	test('the tree shows the first goal of a piece, what was tried, and the return to a failed approach', () => {
		const r = circle();
		r.step(READ, { last_decision: 'split: Make loader.ts compile | Page buttons' });
		const t: IIntentTimeline = r.t.snapshot();
		const host = document.createElement('div');
		renderIntentTimeline(host, t, { running: false, stepText: () => undefined, write: () => { }, open: new Set() });
		assert.deepStrictEqual([...host.querySelectorAll('.intent-first-goal')].map(e => e.textContent), [`First goal: ${PDF} (done when: ${PDF_DONE})`, `First goal: ${PDF} (done when: ${PDF_DONE})`]);
		assert.deepStrictEqual([...host.querySelectorAll('.intent-tried-line')].map(e => e.textContent), ['1. script tag: failed (pdfjsLib is undefined), tried 2 times', '2. eval: failed (pdfjsLib is undefined)']);
		assert.ok(timelineText(t).includes('Tried for this goal:\n    1. script tag: failed'));
	});

	test('nothing of this is in the plan block', () => {
		assert.doesNotMatch(planBlock(plan(), false, true), /diagnose|cause|strategy/i);
	});
});
