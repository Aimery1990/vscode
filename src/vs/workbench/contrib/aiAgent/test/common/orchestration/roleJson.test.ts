/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { mendedJson, roleJsonIn } from '../../../common/orchestration/roleJson.js';

suite('AI-07 the JSON of a role\'s reply', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a right reply is read as it is, also with thinking, a fence or words around it', () => {
		const right = { cases: [{ what: 'a "quoted" word\nand a second line, with a \\ in it', n: 1 }], keep: false, none: null };
		const json = JSON.stringify(right, null, 1);
		for (const reply of [json, `<think>{"no":1}</think>${json}`, `Here it is:\n\`\`\`json\n${json}\n\`\`\``, `Sure. ${json} Done.`]) {
			assert.deepStrictEqual(roleJsonIn(reply), right);
		}
		assert.deepStrictEqual(JSON.parse(mendedJson(json)), right, 'mending leaves right JSON as it was');
	});

	test('the slips a model makes are put right', () => {
		const cases: [slip: string, reply: string, value: unknown][] = [
			['quotation marks inside a text', '{"why":"the test looks for "late" in the page","keep":true}', { why: 'the test looks for "late" in the page', keep: true }],
			['one at the end of a text', '{"what":"it shows "0"","n":2}', { what: 'it shows "0"', n: 2 }],
			['a comma too many', '{"a":[1,2,],"b":"x",}', { a: [1, 2], b: 'x' }],
			['a missing bracket in the middle', '{"cases":[{"a":1},{"a":2}],"list":[{"b":1],"c":3}', { cases: [{ a: 1 }, { a: 2 }], list: [{ b: 1 }], c: 3 }],
			['missing brackets at the end', '{"a":{"b":[{"c":1}', { a: { b: [{ c: 1 }] } }],
			['only the last one is missing', '{"a":[{"b":1}]', { a: [{ b: 1 }] }],
			['a bracket too many', '{"a":[1]],"b":2}', { a: [1], b: 2 }],
			['a real line end in a text', '{"next":"first line\nsecond line"}', { next: 'first line\nsecond line' }],
			['a lone backslash', '{"command":"grep \'\\d+\' a.txt"}', { command: 'grep \'\\d+\' a.txt' }],
			['a stray comma and mark', '{"evidence":["C1","C2","],"next":"x"}', { evidence: ['C1', 'C2'], next: 'x' }],
			['in a fence', '```json\n{"a":"b",}\n```', { a: 'b' }]
		];
		for (const [slip, reply, value] of cases) {
			assert.deepStrictEqual(roleJsonIn(reply), value, slip);
		}
	});

	test('what is no JSON object stays none', () => {
		for (const reply of ['', 'The work is done.', '[1,2]', '{', '{"a" 1}', 'a } b {', '```\ntext\n```']) {
			assert.strictEqual(roleJsonIn(reply), undefined, reply);
		}
	});

	test('a reply that was cut off is not taken for a whole one', () => {
		for (const reply of ['{"tasks":[{"id":"T1"},{"id":"T2","title":"Wri', '{"tasks":[{"id":"T1"},{"id":', '{"a":{"b":1},"c":[', '```json\n{"tasks":[{"id":"T1"},{"id":"T2","ti\n```']) {
			assert.strictEqual(roleJsonIn(reply), undefined, reply);
		}
	});
});
