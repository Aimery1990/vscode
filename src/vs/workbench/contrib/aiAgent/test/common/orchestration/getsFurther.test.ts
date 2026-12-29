/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { LastCalls, readGetsFurther } from '../../../common/orchestration/getsFurther.js';

/*
 * AI-89: where a run that repeats itself would end, another look reads the last calls and says whether the work gets further.
 */
suite('AI-89 whether the work gets further', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const look = (calls: LastCalls, no: number, x: number) => calls.add(no, 'anyagent_look_at_image', { path: '/p/row.png', area: { x, y: 294 } }, `{"path": "/p/row.png",\n "area": ${x}}`, []);

	test('it reads the task, what the program counted, and the last calls with what came out', () => {
		const calls = new LastCalls();
		calls.add(1, 'anyagent_run_command', { command: 'node check.mjs' }, 'exit 1', []);
		calls.add(2, 'anyagent_edit_file', { path: '/p/src/row.ts' }, 'ok', ['/p/src/row.ts'], 'The row is not drawn, I put that right.');
		[640, 641, 642].forEach((x, i) => look(calls, 3 + i, x));
		assert.strictEqual(calls.request('Make the row play\nby itself.'), [
			'=== THE TASK ===', 'Make the row play by itself.', '',
			'=== WHAT THE PROGRAM COUNTED ===', 'The last change of a file: call 2. Calls since then: 3.', 'Almost the same ones among them (N: another number each time):',
			'- 3 times: look_at_image {"path":"/p/row.png","area":{"x":N,"y":N}}', '',
			'=== ITS LAST CALLS, THE NEWEST AT THE END ===',
			'1. run_command {"command":"node check.mjs"}', '   -> exit 1',
			'(the AI says: The row is not drawn, I put that right.)',
			'2. edit_file {"path":"/p/src/row.ts"}', '   -> ok', '   changed: row.ts',
			...[640, 641, 642].flatMap((x, i) => [`${3 + i}. look_at_image {"path":"/p/row.png","area":{"x":${x},"y":294}}`, `   -> {"path": "/p/row.png", "area": ${x}}`])
		].join('\n'));
	});

	test('of a long run it reads only the end, and a long result by its beginning and its end; what was counted is of the whole run', () => {
		const calls = new LastCalls();
		for (let i = 1; i <= 500; i++) {
			calls.add(i, 'anyagent_look_at_image', { x: i }, `first ${'x'.repeat(50_000)} last ${i}`, [], 'I look once more. '.repeat(100));
		}
		const text = calls.request('t'.repeat(50_000));
		assert.ok(text.length < 45_000, String(text.length));
		assert.match(text, /No file was changed so far\. Calls since then: 500\.\n[^\n]+\n- 500 times: look_at_image \{"x":N\}\n/);
		assert.match(text, /\n500\. look_at_image \{"x":500\}\n {3}-> first x+ \.\.\. x+ last 500$/);
		assert.ok(!text.includes('\n400. '));
	});

	test('what is counted together is the same but for its numbers, however long it is; after Continue nobody knows what was changed before', () => {
		const calls = new LastCalls();
		calls.isContinued = true;
		const run = (no: number, file: string) => calls.add(no, 'anyagent_run_command', { command: `cd /Users/somebody/projects/${'a'.repeat(100)} && npx vitest run src/${file}.test.ts ${'--flag '.repeat(40)} 2>&1 | tail -40` }, 'ok', []);
		['row', 'player', 'toolbar', 'sidebar', 'header', 'footer'].forEach((file, i) => run(i + 1, file));
		assert.match(calls.request('T'), /=== WHAT THE PROGRAM COUNTED ===\nNo file was changed since the user pressed Continue\. Calls since then: 6\.\n\n===/);
		[7, 8].forEach(no => run(no, 'row'));
		assert.match(calls.request('T'), /Calls since then: 8\.\nAlmost the same ones among them \(N: another number each time\):\n- 3 times: run_command [^\n]+\n\n===/);
	});

	test('odd calls: arguments that are no JSON, none at all, half of an emoji at a cut', () => {
		const calls = new LastCalls();
		calls.add(1, 'anyagent_write_file', '{"path": "a.txt", "content": red', 'Not run: its arguments were not valid JSON', []);
		calls.add(2, 'anyagent_tool_help', undefined, `${'x'.repeat(299)}${'\u{1F680}'.repeat(400)}`, []);
		const text = calls.request('');
		assert.match(text, /\n1\. write_file \{"path": "a\.txt", "content": red\n {3}-> Not run: its arguments were not valid JSON\n2\. tool_help \{\}\n {3}-> x{299} \.\.\. /);
		assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text));
		assert.match(new LastCalls().request('Do it.'), /^=== THE TASK ===\nDo it\.\n\n=== WHAT THE PROGRAM COUNTED ===\nNo file was changed so far\. Calls since then: 0\.\n*$/);
	});

	test('only a clear word counts', () => {
		assert.deepStrictEqual(readGetsFurther('```json\n{"new": "", "same": [3, 4], "further": false}\n```'), { further: false, brought: '' });
		assert.deepStrictEqual(readGetsFurther('{"new": "another error", "same": [], "further": "True"}'), { further: true, brought: 'another error' });
		assert.deepStrictEqual(['', 'It goes in circles.', '{"new": ""}', '{"further": "perhaps"}', '{"further": 0}'].map(readGetsFurther), Array.from({ length: 5 }, () => undefined));
	});
});
