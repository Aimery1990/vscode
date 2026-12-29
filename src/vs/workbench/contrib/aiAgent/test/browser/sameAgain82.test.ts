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
					return { text, ...(t.onResult(c.name, text, false, c.args, true) === 'remind' ? { told: t.note } : {}) };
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

	test('AI-89: where it decides itself, it is asked after 20, 40 and 80, never told to stop; and a real endless loop still ends at 100', async () => {
		const t = new NoProgressTracker(true);
		const asked: [number, string, boolean][] = [];
		LOOKS.slice(0, 130).forEach((a, i) => {
			if (t.onResult(LOOK_AT_IMAGE_TOOL, picture(a), false, a, true) === 'stalled') {
				asked.push([i + 1, t.repeated![0].slice(-31), t.isSpent]);
				t.restart();
			}
		});
		assert.deepStrictEqual(asked, [[20, ': almost the same thing 20 times', false], [40, ': almost the same thing 40 times', false], [80, ': almost the same thing 80 times', false], [100, 'almost the same thing 100 times', true], [120, 'almost the same thing 120 times', true]].map(([n, text, last]) => [n, String(text).slice(-31), last]));
		t.changed();
		assert.strictEqual(t.isSpent, false, 'after a real change it may look again');

		const loop = new NoProgressTracker(true);
		let calls = 0;
		const transport = new FakeLlmTransport(r => r.body.tools ? { tools: [{ name: LOOK_AT_IMAGE_TOOL, args: LOOKS[calls % LOOKS.length] }] } : { text: 'It could not be seen.' });
		const result = await runAgentLoop(transport, { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: LOOK_AT_IMAGE_TOOL, description: 'l', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: Infinity }, {
			invokeTool: async c => {
				calls++;
				const text = picture(c.args as { path: string });
				return { text, ...(loop.onResult(c.name, text, false, c.args, true) === 'remind' ? { told: loop.note } : {}) };
			},
			noProgress: { asks: true, isSpent: () => loop.isSpent, repeated: () => loop.repeated, restart: () => loop.restart(), bind: h => loop.bind(h) }
		}, CancellationToken.None);
		const last = (transport.requests.at(-1)!.body.messages as { role: string; content: unknown }[]).map(m => String(m.content));
		assert.deepStrictEqual([calls, result.stopReason, last.filter(m => m.startsWith('AnyAgent asks')).length, last.some(m => /CHANGE YOUR APPROACH|Not once more|Do not repeat/.test(m))], [100, 'no_progress', 3, false]);
		assert.strictEqual(last.find(m => m.startsWith('AnyAgent asks')), [
			'AnyAgent asks, because these calls brought nothing new:',
			`- ${SHOWN}: almost the same thing 20 times`,
			'Write the answer as text at the beginning of your next reply, in two or three lines, and make your next call in the same reply:',
			'1. What did they show you that you did not know before?',
			'2. What do you do next, and what will that show that they did not?',
			'With an answer to 2 go on; the same call runs too. Without one, write down what could not be seen or done, and go on with the next step of the task.'
		].join('\n'));
	});

	test('AI-89: where the run would end, another look says whether it gets further: it ends only at a no, and is looked at again at the next stall', async () => {
		const run = async (further: readonly boolean[]) => {
			const t = new NoProgressTracker(true);
			const looked: number[] = [];
			let calls = 0;
			const transport = new FakeLlmTransport(r => r.body.tools ? { tools: [{ name: LOOK_AT_IMAGE_TOOL, args: LOOKS[calls % LOOKS.length] }] } : { text: 'It could not be seen.' });
			const result = await runAgentLoop(transport, { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: LOOK_AT_IMAGE_TOOL, description: 'l', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: 300 }, {
				invokeTool: async c => {
					calls++;
					const text = picture(c.args as { path: string });
					return { text, ...(t.onResult(c.name, text, false, c.args, true) === 'remind' ? { told: t.note } : {}) };
				},
				noProgress: { asks: true, isSpent: () => t.isSpent, getsFurther: async () => (looked.push(calls), further[looked.length - 1] ?? true), repeated: () => t.repeated, restart: () => t.restart(), bind: h => t.bind(h) }
			}, CancellationToken.None);
			const last = (transport.requests.at(-1)!.body.messages as { content: unknown }[]).map(m => String(m.content));
			return [looked, calls, result.stopReason, last.filter(m => m.startsWith('AnyAgent asks')).length];
		};
		assert.deepStrictEqual(await run([false]), [[100], 100, 'no_progress', 3]);
		assert.deepStrictEqual(await run([true, true, false]), [[100, 120, 140], 140, 'no_progress', 5], 'at a yes it is asked again, and goes on');
	});

	test('AI-89: another call with the same few words may well be something new: it counts only a tenth; the very same call counts', () => {
		const searches = (n: number) => Array.from({ length: n }, (_, i) => ['anyagent_search_files', { folder: '/p', query: `name${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'xyz'[Math.floor(i / 26)]}` }, '{"success":true,"matches":[]}', true] as const);
		assert.deepStrictEqual(said(searches(7), new NoProgressTracker()), [[4, 'remind'], [7, 'stalled']], 'as it was');
		assert.deepStrictEqual(said(searches(30), new NoProgressTracker(true)), []);
		const found = JSON.stringify({ success: true, folder: '/p', matches: [], total_matches: 0, note: 'No matches. Searched for this text in the files.', engine: 'ripgrep' }, null, 2);
		assert.deepStrictEqual(said(searches(30).map(([tool, a, , only]) => [tool, a, found, only] as const), new NoProgressTracker(true)), [], 'as the tool says it');
		assert.deepStrictEqual(said(searches(61), new NoProgressTracker(true)), [[31, 'remind'], [61, 'stalled']], 'without end it still ends');
		assert.deepStrictEqual(said(Array.from({ length: 7 }, () => searches(1)[0]), new NoProgressTracker(true)), [[4, 'remind'], [7, 'stalled']]);
	});

	test('AI-89: a file that was read: told once where it is, and the same call sent again reads it', () => {
		const args = { path: '/proj/a.ts', start_line: 1, end_line: 5 };
		const [, , text] = ranges(1, () => [1, 5])[0];
		const read = (isAsked: boolean) => {
			const r = new RepeatedFileReads(undefined, '', isAsked);
			r.record(READ_FILE_TOOL, args, text, 1, false, true);
			const check = () => { const c = r.check(READ_FILE_TOOL, args, 2); return c && [c.kind, c.text]; };
			const all = [check(), check(), check()];
			r.record('anyagent_edit_file', { path: '/proj/a.ts' }, '{}', 3, false, false);
			r.record(READ_FILE_TOOL, args, text, 4, false, true);
			return [...all, check()];
		};
		const before = 'Not run again: you already read lines 1-5 of /proj/a.ts (this range is inside them) at step 1 of this answer, and nothing was changed since, so the content is the same. Its content is in that earlier result.';
		const [first, second, third, afterChange] = read(true);
		assert.deepStrictEqual(first, ['block', `${before} When you need it once more all the same, send the same call again: then it is read.`]);
		assert.deepStrictEqual([second, third], Array.from({ length: 2 }, () => ['reread', '(AnyAgent note: read again as you asked. It is the same content as at step 1.)']));
		assert.strictEqual(afterChange![0], 'block', 'after a change it is told once more');
		assert.deepStrictEqual(read(false).map(c => c![0]), ['block', 'block', 'block', 'block'], 'elsewhere as it was');

		const r = new RepeatedFileReads(undefined, '', true);
		r.record(READ_FILE_TOOL, args, text, 1, false, true);
		r.check(READ_FILE_TOOL, args, 2);
		const { isSame } = r.check(READ_FILE_TOOL, args, 3)!;
		assert.deepStrictEqual([isSame!(text), isSame!(text.replace(/(\d+: )[^"\\]+/, '$1something else')), isSame!(text.replace(/of \d+"/, 'of 900"'))], [true, false, false], 'somebody else wrote it meanwhile: then it is new');
	});

	test('a file read part by part, several pictures, a picture taken again: nothing is said', () => {
		assert.deepStrictEqual(said(ranges(60, i => [1 + i * 100, 100 + i * 100])), []);
		assert.deepStrictEqual(said(ranges(60, i => [1 + i * 80, 100 + i * 80])), [], 'parts that lap over');
		const others = Array.from({ length: 40 }, (_, i) => look(10, 20, 300, 200, `/proj/shots/step-${i}.png`));
		assert.deepStrictEqual(said(others.map(a => [LOOK_AT_IMAGE_TOOL, a, picture(a), true])), []);
		assert.deepStrictEqual(said(LOOKS.map((a, i) => [LOOK_AT_IMAGE_TOOL, a, picture(a, `2026-12-29T02:${10 + Math.floor(i / 5)}:22.305Z`, `${1600 + Math.floor(i / 5)} x 1000`), true])), [], 'taken again after every fifth look');
	});

	test('any tool: a part of what was read before, in whatever quotes the numbers stand', () => {
		const lines = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, k) => `${from + k}: line ${(from + k) * 31}`).join('\n');
		const parts = (command: (to: number) => string) => said(Array.from({ length: 23 }, (_, i) => ran(command(200 - i), lines(153, 200 - i), i)));
		const expected = [[10, 'remind'], [20, 'stalled'], [23, 'stalled']];
		assert.deepStrictEqual(parts(to => `sed -n '153,${to}p' /proj/a.txt`), expected);
		assert.deepStrictEqual(parts(to => `sed -n "153,${to}p" /proj/a.txt`), expected);
		assert.deepStrictEqual(parts(to => `sed -n 153,${to}p /proj/a.txt`), expected);
		assert.deepStrictEqual(said(Array.from({ length: 23 }, (_, i) => ['show', { path: '/proj/a.txt', text: `from = 153\nto = ${200 - i}\nprint` }, lines(153, 200 - i), true])), expected);
	});

	test('one line further each time brings one new line: it is said late, and it ends', () => {
		assert.deepStrictEqual(said(ranges(192, i => [100 + i, 160 + i])), [[91, 'remind'], [191, 'stalled']]);
	});

	test('items one after the other that look nearly the same: another number is another item', () => {
		const card = (i: number) => JSON.stringify({ title: `Card ${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'[i]}`, ...Object.fromEntries(Array.from({ length: 40 }, (_, k) => [`setting${k}`, k * 3])) }, null, 2);
		assert.deepStrictEqual(said(Array.from({ length: 25 }, (_, i) => ran(`jq '.cards[${i}]' template.json`, card(i), i))), []);
		assert.deepStrictEqual(said(Array.from({ length: 40 }, (_, i) => ['get_order', { id: i }, JSON.stringify({ id: i, status: 'open', currency: 'EUR', country: 'DE', paid: false, items: 1, weight: 'light' }), true])), []);
		const usual = Array.from({ length: 60 }, (_, k) => `"setting${k}": "on",`);
		assert.deepStrictEqual(said(Array.from({ length: 30 }, (_, i) => ran(`sed -n '${1 + i * 61},${61 + i * 61}p' big.json`, [`"name": "part ${i * 7919}",`, ...usual].join('\n'), i))), []);
	});

	test('calls that do something, and short answers: another number may be another item, so it is said late, and it still ends', () => {
		const press = (n: number) => Array.from({ length: n }, (_, i) => ['press_at', { x: 700 + i, y: 294 }, `{"success": true, "pressed": "${700 + i},294"}`] as const);
		assert.deepStrictEqual(said(press(191)), [[91, 'remind'], [191, 'stalled']]);
		assert.deepStrictEqual(said(Array.from({ length: 90 }, (_, i) => ran(`node import.mjs --page ${i}`, `page ${i} is in`, i))), []);
		assert.deepStrictEqual(said(Array.from({ length: 90 }, (_, i) => ran(`grep -c "case ${i} passed" run.log`, '1', i))), []);
		assert.deepStrictEqual(said(Array.from({ length: 40 }, (_, i) => ran(`grep -c "case ${i} passed" run.log`, String(i % 7 + 40), i))), [], 'answers that are only a number');
	});

	test('the same command between things that are new: 60 slides, one after the other', () => {
		assert.deepStrictEqual(said(Array.from({ length: 60 }, (_, i) => {
			const shot = { path: '/tmp/s.png' };
			return [ran('agent-browser press Right', '{"success": true}', i), ran('agent-browser screenshot /tmp/s.png', 'saved', i), [LOOK_AT_IMAGE_TOOL, shot, picture(shot, `2026-12-29T02:08:${i}.305Z`), true] as const];
		}).flat()), []);
		assert.deepStrictEqual(said(Array.from({ length: 20 }, (_, i) => ran('agent-browser press Right', '{"success": true}', i))), [[10, 'remind'], [20, 'stalled']], 'and with nothing in between');
	});

	test('something is done, and the same check looks at it each time: the acts are work', () => {
		const t = new NoProgressTracker();
		const calls = Array.from({ length: 30 }, (_, i) => [
			['set_row', { table: 'T', row: i + 1, state: 'Done' }, `{"success": true, "row": ${i + 1}}`] as const,
			ran('node check.mjs', 'the table is well formed', i)
		]).flat();
		assert.deepStrictEqual(said(calls, t), []);
	});

	test('waiting for something is asked often', () => {
		const wait = (n: number, command: string, of: (i: number) => string) => Array.from({ length: n }, (_, i) => ran(command, of(i), i));
		const head = Array.from({ length: 50 }, (_, i) => `loaded part-${i}`).join('\n');
		assert.deepStrictEqual(said(wait(90, 'sleep 60; tail -50 /tmp/build.log', () => head)), []);
		assert.deepStrictEqual(said(Array.from({ length: 90 }, (_, i) => [RUN_COMMAND_TOOL, { background_id: 'bg-1', wait_sec: 60 + i }, JSON.stringify({ background_id: 'bg-1', status: 'running', running_sec: 60 * i, stdout: '' }, null, 2)])), []);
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

	test('something new came: from then on only what differs after it is said', () => {
		const t = new NoProgressTracker();
		const line = (n: number, i: number) => ran(`sed -n '${n}p' /proj/a.txt`, `line ${n * 31}`, i);
		assert.deepStrictEqual(said([line(5, 0), ...Array.from({ length: 10 }, (_, i) => line(7, i))], t), [[11, 'remind']]);
		assert.match(t.note, /You have done the same thing 10 times: .*'7p'/);
	});

	test('a long result that is cut: the advice stands behind the cut, and the order comes', async () => {
		const t = new NoProgressTracker();
		const long = Array.from({ length: 2000 }, (_, i) => `row ${i} of the table`).join('\n');
		let calls = 0;
		const transport = new FakeLlmTransport(r => r.body.tools ? { tools: [{ name: 'list_rows', args: { table: 'T', offset: 100 + calls } }] } : { text: 'Done.' });
		const result = await runAgentLoop(transport, { provider: { providerId: 'custom-openai', model: 'm', apiKey: 'k', baseUrl: 'http://127.0.0.1:1/v1' }, systemPrompt: 'S', userMessage: 'Q', tools: [{ name: 'list_rows', description: 'l', inputSchema: { type: 'object', properties: {} } }], effort: 'default', maxSteps: Infinity, toolResultLimit: 20_000 }, {
			invokeTool: async c => {
				calls++;
				return { text: long, ...(t.onResult(c.name, long, false, c.args, true) === 'remind' ? { told: t.note } : {}) };
			},
			noProgress: { repeated: () => t.repeated, restart: () => t.restart(), bind: h => t.bind(h) }
		}, CancellationToken.None);
		const told = transport.requests.flatMap(r => r.body.messages as { content: unknown }[]).map(m => String(m.content)).find(m => m.includes('We strongly recommend another way'));
		assert.deepStrictEqual([result.stopReason, !!told && told.length < 21_000 && told.endsWith('go on.)')], ['no_progress', true]);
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
		r.madeChange();
		assert.strictEqual(r.repeated, undefined, 'a real change takes a waiting order back');
		r.approachChanged();
		assert.deepStrictEqual(calls(20, 29), Array.from({ length: 9 }, () => undefined));
		r.changedElsewhere();
		assert.deepStrictEqual(calls(29, 39).lastIndexOf('remind'), 9);
		assert.deepStrictEqual([r.noProgressRow, /If the repeats are needed for this work, go on\.\)/.test(r.noProgressReminder)], ['Note to the AI: its last calls repeated what it already has', true], 'also after the change of approach');
		const reads = new RepeatedFileReads();
		const t = new NoProgressTracker();
		const args = { path: '/proj/a.ts', start_line: 1, end_line: 5 };
		reads.record(READ_FILE_TOOL, args, ranges(1, () => [1, 5])[0][2], 1, false, true);
		const blocked = reads.check(READ_FILE_TOOL, args, 2)!;
		assert.deepStrictEqual([1, 2, 3].map(() => t.onResult(READ_FILE_TOOL, blocked.text, true, args)), [undefined, undefined, 'remind']);
		assert.strictEqual(t.note, NO_PROGRESS_NOTE);
	});
});
