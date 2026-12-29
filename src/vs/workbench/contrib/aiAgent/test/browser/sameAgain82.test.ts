/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AgentCentralRepeatedReads } from '../../../centeredChat/common/agentCentralRepeatReads.js';
import { runAgentLoop } from '../../browser/agentLoopEngine.js';
import { LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { NO_PROGRESS_NOTE, NoProgressAction, NoProgressTracker, RepeatedFileReads } from '../../common/repeatFileReads.js';
import { SAME_AGAIN } from '../../common/sameAgain.js';
import { FakeLlmTransport, IRecordedRequest } from './fakeLlmTransport.js';

/*
 * AI-82: an AI that does almost the same thing again and again gets advice first, and after as many again an order.
 */
suite('AI-82 almost the same thing again and again', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const PICTURE = '/proj/results/dark-0142/0142-5-row.png';
	const look = (x: number, y: number, width: number, height: number, path = PICTURE) => ({ area: { x, y, width, height }, path });
	const picture = (args: { area?: object; path: string }, changed = '2026-12-29T02:08:22.305Z', size = '1600 x 1000') => JSON.stringify({ success: true, path: args.path, size, changed, ...(args.area ? { area: args.area } : {}), note: 'The picture follows.' }, null, 2);
	/** The looks of the real run (2026-12-28, from 21:11:02): smaller and smaller parts, then here and there, at the end one pixel further each time. */
	const LOOKS = [
		...[[285, 300, 620, 300], [290, 300, 300, 120], [620, 330, 420, 200], [630, 335, 200, 130], [632, 338, 130, 90], [640, 340, 90, 70], [645, 342, 60, 46], [648, 344, 50, 40], [650, 346, 40, 30], [652, 348, 30, 24], [655, 350, 34, 26], [652, 345, 44, 30], [280, 250, 260, 200], [540, 330, 200, 120], [548, 300, 90, 60], [552, 336, 60, 40], [700, 300, 70, 50], [705, 268, 44, 34], [748, 300, 30, 26], [792, 296, 40, 30]].map(([x, y, w, h]) => look(x, y, w, h)),
		...Array.from({ length: 275 }, (_, i) => look(640 + i, 294, 50, 40))
	];
	/** The calls (from 1) at which something is said. */
	const said = (calls: readonly (readonly [tool: string, args: unknown, result: string, onlyReads?: boolean])[], t = new NoProgressTracker()): [number, NoProgressAction][] =>
		calls.flatMap(([tool, args, result, onlyReads = false], i): [number, NoProgressAction][] => {
			const action = t.onResult(tool, result, false, args, onlyReads);
			return action ? [[i + 1, action]] : [];
		});
	const ranges = (n: number, part: (i: number) => [from: number, to: number]) => Array.from({ length: n }, (_, i) => {
		const [from, to] = part(i);
		return [READ_FILE_TOOL, { path: '/proj/a.ts', start_line: from, end_line: to }, JSON.stringify({ success: true, path: '/proj/a.ts', lines: `${from}-${to} of 27461`, content: Array.from({ length: to - from + 1 }, (_, k) => `${from + k}: const v${from + k} = ${(from + k) * 7};`).join('\n') }), true] as const;
	});

	/** A command, with what AnyAgent says about this one run of it. */
	const ran = (command: string, stdout: string, i: number) => [RUN_COMMAND_TOOL, { command }, JSON.stringify({ success: true, command, cwd: '/proj', exit_code: 0, status: 'succeeded', duration_ms: 20 + i, output_file: `/tmp/anyagent-output-GhPPq9/${618 + i}.log`, stdout, stderr: '' }, null, 2)] as const;

	const ONLY_NUMBERS = '(only the numbers shown as "..." differed)';
	const SHOWN = `${LOOK_AT_IMAGE_TOOL} {"area":{"height":...,"width":...,"x":...,"y":...},"path":"${PICTURE}"} ${ONLY_NUMBERS}`;

	test('the real run: advice at the 10th look, an order at the 20th, and after the change of approach soon the next one', () => {
		const t = new NoProgressTracker();
		const calls = LOOKS.map(a => [LOOK_AT_IMAGE_TOOL, a, picture(a), true] as const);
		assert.deepStrictEqual(said(calls.slice(0, 10), t), [[SAME_AGAIN, 'remind']]);
		assert.strictEqual(t.note, `(AnyAgent note: You have done almost the same thing 10 times: ${SHOWN}. The results brought nothing new. We strongly recommend another way: write down what you saw, or that it could not be seen, and go on with the next step. If the repeats are needed for this work, go on.)`);
		assert.deepStrictEqual([said(calls.slice(10, 19), t), t.repeated], [[], undefined]);
		assert.deepStrictEqual(said(calls.slice(19, 20), t), [[1, 'stalled']]);
		assert.deepStrictEqual(t.repeated, [`${SHOWN}: almost the same thing 20 times. Not once more, also not with other numbers: if it did not show what you need, write that down and go on with the next step.`]);
		t.restart();
		assert.strictEqual(t.repeated, undefined);
		assert.deepStrictEqual(said(calls.slice(20, 27), t), [[3, 'stalled'], [6, 'stalled']]);
	});

	test('the order waits until the loop has read it: other calls of the same step do not take it away', () => {
		const t = new NoProgressTracker();
		said(LOOKS.slice(0, 20).map(a => [LOOK_AT_IMAGE_TOOL, a, picture(a), true]), t);
		assert.deepStrictEqual(said([[READ_FILE_TOOL, { path: '/proj/b.ts' }, 'something new', true]], t), []);
		assert.deepStrictEqual([t.stalled, t.repeated?.length], [true, 1]);
	});

	test('the engine: the looks end after five stalls, not after hundreds; a model that is told and goes on is left alone', async () => {
		const run = async (looks: number) => {
			const t = new NoProgressTracker();
			let calls = 0;
			const transport = new FakeLlmTransport(r => r.body.tools && calls < looks ? { tools: [{ name: LOOK_AT_IMAGE_TOOL, args: LOOKS[calls % LOOKS.length] }] } : { text: 'It could not be seen.' });
			const result = await runAgentLoop(transport, { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: LOOK_AT_IMAGE_TOOL, description: 'l', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: Infinity }, {
				invokeTool: async c => {
					calls++;
					const text = picture(c.args as { path: string });
					return { text: t.onResult(c.name, text, false, c.args, true) === 'remind' ? `${text}\n\n${t.note}` : text };
				},
				noProgress: { repeated: () => t.repeated, restart: () => t.restart(), bind: h => t.bind(h) }
			}, CancellationToken.None);
			const texts = (r: IRecordedRequest) => (r.body.messages as { role: string; content: unknown }[]).map(m => String(m.content));
			const last = texts(transport.requests.at(-1)!);
			return [calls, result.stopReason, last.filter(m => m.includes('You have done almost the same thing')).length, last.filter(m => m.startsWith('CHANGE YOUR APPROACH')).length];
		};
		assert.deepStrictEqual(await run(10), [10, 'done', 1, 0]);
		assert.deepStrictEqual(await run(19), [19, 'done', 1, 0]);
		assert.deepStrictEqual(await run(20), [20, 'done', 1, 1]);
		assert.deepStrictEqual(await run(Infinity), [32, 'no_progress', 1, 4]);
	});

	test('a file read part by part, several pictures, a picture taken again: nothing is said', () => {
		assert.deepStrictEqual(said(ranges(60, i => [1 + i * 100, 100 + i * 100])), []);
		assert.deepStrictEqual(said(ranges(60, i => [1 + i * 80, 100 + i * 80])), [], 'parts that lap over');
		const others = Array.from({ length: 40 }, (_, i) => look(10, 20, 300, 200, `/proj/shots/step-${i}.png`));
		assert.deepStrictEqual(said(others.map(a => [LOOK_AT_IMAGE_TOOL, a, picture(a), true])), []);
		assert.deepStrictEqual(said(LOOKS.map((a, i) => [LOOK_AT_IMAGE_TOOL, a, picture(a, `2026-12-29T02:${10 + Math.floor(i / 5)}:22.305Z`, `${1600 + Math.floor(i / 5)} x 1000`), true])), [], 'taken again after every fifth look');
	});

	test('any tool: the lines of a file with another first or last line', () => {
		assert.deepStrictEqual(said(ranges(20, i => [100 + i, 160 + i])), [[10, 'remind'], [20, 'stalled']]);
		const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `${from + k}: line ${(from + k) * 31}`).join('\n');
		assert.deepStrictEqual(said(Array.from({ length: 23 }, (_, i) => ran(`sed -n '83,93p;153,${200 - i}p' /proj/a.txt | cat -n`, `${lines(83, 93)}\n${lines(153, 200 - i)}`, i))), [[10, 'remind'], [20, 'stalled'], [23, 'stalled']]);
	});

	test('calls that do something, and short answers: another number may be another piece of work, so it is said later, and it still ends', () => {
		const press = (n: number) => Array.from({ length: n }, (_, i) => ['press_at', { x: 700 + i, y: 294 }, `{"success": true, "pressed": "${700 + i},294"}`] as const);
		assert.deepStrictEqual(said(press(96)), [[46, 'remind'], [96, 'stalled']]);
		assert.deepStrictEqual(said(Array.from({ length: 45 }, (_, i) => ran(`node import.mjs --page ${i}`, `page ${i} is in`, i))), []);
		assert.deepStrictEqual(said(Array.from({ length: 45 }, (_, i) => ran(`grep -c "case ${i} passed" run.log`, '1', i))), []);
		assert.deepStrictEqual(said(Array.from({ length: 40 }, (_, i) => ran(`grep -c "case ${i} passed" run.log`, String(i % 7 + 40), i))), [], 'answers that are only a number');
	});

	test('something is done, and the same check looks at it each time: the acts are work', () => {
		const t = new NoProgressTracker();
		const calls = Array.from({ length: 9 }, (_, i) => [
			['set_row', { table: 'T', row: i + 1, state: 'Done' }, `{"success": true, "row": ${i + 1}}`] as const,
			ran('node check.mjs', 'the table is well formed', i)
		]).flat();
		assert.deepStrictEqual(said(calls, t), []);
	});

	test('waiting for something is asked often', () => {
		const wait = (n: number, command: string, of: (i: number) => string) => Array.from({ length: n }, (_, i) => ran(command, of(i), i));
		const head = Array.from({ length: 50 }, (_, i) => `loaded part-${i}`).join('\n');
		assert.deepStrictEqual(said(wait(45, 'sleep 60; tail -50 /tmp/build.log', () => head)), []);
		assert.deepStrictEqual(said(Array.from({ length: 45 }, (_, i) => [RUN_COMMAND_TOOL, { background_id: 'bg-1', wait_sec: 60 + i }, JSON.stringify({ background_id: 'bg-1', status: 'running', running_sec: 60 * i, stdout: '' }, null, 2)])), []);
	});

	test('the very same command again and again (2026-12-26: 19 times): the name of its output file is nothing new', () => {
		const print = `awk 'NR>=83 && NR<=93 {printf "%d: %s\\n", NR, $0}' out/cases.js`;
		const t = new NoProgressTracker();
		assert.deepStrictEqual(said(Array.from({ length: 23 }, (_, i) => ran(print, '83: a\n84: b', i)), t), [[10, 'remind'], [20, 'stalled'], [23, 'stalled']]);
		assert.match(t.repeated![0], /: the same thing 23 times\. Not once more: if it did not/);
		assert.deepStrictEqual(said(Array.from({ length: 40 }, (_, i) => ran('npm test', `${i} of 40 passed`, i))), []);
	});

	test('what the AI does not have any more it may do again: a new conversation, or the result has left this one', () => {
		const looks = (n: number, t: NoProgressTracker, from = 0) => said(LOOKS.slice(from, from + n).map(a => [LOOK_AT_IMAGE_TOOL, a, picture(a), true]), t);
		const t = new NoProgressTracker();
		assert.deepStrictEqual([looks(9, t), t.bind(() => true), looks(9, t, 9)], [[], undefined, []]);
		const lost = new NoProgressTracker();
		lost.bind(() => false);
		assert.deepStrictEqual(looks(60, lost), []);
	});

	test('no false alarm: a program that gives another number each time, a log that grows, the same names with other numbers in them', () => {
		const of = (command: (i: number) => string, output: (i: number) => string) => Array.from({ length: 40 }, (_, i) => ran(command(i), output(i), i));
		const head = Array.from({ length: 50 }, (_, i) => `loaded part-${i}`).join('\n');
		assert.deepStrictEqual(said(of(i => `node measure.mjs --rows ${i * 100}`, i => `${head}\ntook ${i * i + 3.5} ms`)), []);
		assert.deepStrictEqual(said(of(() => 'tail -20 /tmp/run.log', i => Array.from({ length: 20 }, (_, k) => `test ${i + k} passed`).join('\n'))), [], 'the same call, and the log has grown');
		assert.deepStrictEqual(said(Array.from({ length: 40 }, (_, i) => ['get_ticket', { id: `T-${i}` }, `{"id": "T-${i}", "title": "Same title", "status": "To Do"}`, true])), []);
	});

	test('after a real change the same calls are new again', () => {
		const t = new NoProgressTracker();
		let n = 10;
		const print = () => ran(`sed -n '1,${n++}p' /proj/a.txt`, 'one\ntwo\nthree\nfour\nfive', n);
		for (let i = 0; i < 20; i++) {
			assert.deepStrictEqual(said([print(), print(), print(), print()], t), []);
			t.restart();
			t.changed();
		}
	});

	test('Agent Central follows the same rule; a call that is blocked keeps the old words', () => {
		const r = new AgentCentralRepeatedReads(undefined, 'Answer in Chinese.');
		const calls = (from: number, to: number) => LOOKS.slice(from, to).map(a => r.afterCall(LOOK_AT_IMAGE_TOOL, picture(a), false, a));
		assert.deepStrictEqual([calls(0, 10).indexOf('remind'), /^\(AnyAgent note: You have done almost the same thing 10 times: .* Answer in Chinese\.$/s.test(r.noProgressReminder)], [9, true]);
		assert.deepStrictEqual([calls(10, 20).indexOf('stalled'), r.repeated?.length], [9, 1]);
		r.approachChanged();
		assert.strictEqual(r.repeated, undefined);
		r.madeChange();
		assert.deepStrictEqual(calls(20, 29), Array.from({ length: 9 }, () => undefined));
		r.changedElsewhere();
		assert.deepStrictEqual(calls(29, 38), Array.from({ length: 9 }, () => undefined));
		const reads = new RepeatedFileReads();
		const t = new NoProgressTracker();
		const args = { path: '/proj/a.ts', start_line: 1, end_line: 5 };
		reads.record(READ_FILE_TOOL, args, ranges(1, () => [1, 5])[0][2], 1, false, true);
		const blocked = reads.check(READ_FILE_TOOL, args, 2)!;
		assert.deepStrictEqual([1, 2, 3].map(() => t.onResult(READ_FILE_TOOL, blocked.text, true, args)), [undefined, undefined, 'remind']);
		assert.strictEqual(t.note, NO_PROGRESS_NOTE);
	});
});
