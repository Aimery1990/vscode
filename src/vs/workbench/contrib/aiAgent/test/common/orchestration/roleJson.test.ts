/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { entriesIn, listsIn, mendedJson, roleJsonIn } from '../../../common/orchestration/roleJson.js';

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

	const KEYS = ['right', 'wrong', 'not_tried'];
	const listsOf = (text: string) => {
		assert.strictEqual(roleJsonIn(text), undefined, text);
		return listsIn(text, KEYS, 'case');
	};

	test('AI-94: a list with a slip that nothing puts right: every other entry of it counts, and the one with the slip is put right alone or given as it stands', () => {
		const good = { case: '1.1', quote: 'say "a}" {\\"case\\":\\"9.9\\"}', more: { n: [1] } };
		const cut = '{"case":"2.4","what":"It is blue,"quote":"blue"}';
		const reply = `<think>{"case":"0.0"}</think>{"right":[${JSON.stringify(good)}, {"case":"1.2"}],"wrong":[{"case":"2.1","what":"The "Total" line says 7","quote":"7},{"case":"2.2","what":"x"}, {"what":"y","case":"2.3"},${cut}],"not_tried":[]} That is "all" of it.`;
		assert.deepStrictEqual(listsOf(reply), {
			lists: { right: [good, { case: '1.2' }], wrong: [{ case: '2.1', what: 'The "Total" line says 7', quote: '7}' }, { case: '2.2', what: 'x' }, { what: 'y', case: '2.3' }], not_tried: [] },
			broken: [{ of: 'wrong', text: `${cut}],` }]
		});
	});

	test('AI-94: nothing of a list is left out without a word: what begins with the slip, or has lost its bracket, is given as broken', () => {
		const slip = '{"case":"1.1","quote":"red,"call":1}';
		for (const entry of ['{"case:"new","what":"a file is left"}', '{case":"new","what":"a file is left"}', '"case":"new","what":"a file is left"}']) {
			for (const before of ['', '{"case":"1.2"},']) {
				const read = listsOf(`{"right":[${slip}],"wrong":[${before}${entry}],"not_tried":[]}`);
				assert.deepStrictEqual([read?.lists.wrong.length, read?.broken.map(x => x.of), read?.broken[1].text.includes('a file is left')], [before ? 1 : 0, ['right', 'wrong'], true], before + entry);
			}
		}
	});

	test('AI-94: when it is not certain which list an entry is of, the reply is none: what is wrong would be taken for right', () => {
		const right = '{"case":"1.1"}', wrong = '{"case":"1.2","what":"It is blue"}';
		for (const key of ['"wrong:[', 'wrong":[', 'wrong:[', '\u201cwrong\u201d:[', '"wrong":', '"wrong"[', '"wrongs":[']) {
			for (const all of [`{"right":[${right}],${key}${wrong},${wrong}],"not_tried":[]}`, `{"right":[],${key}${wrong},${wrong}],"not_tried":[]}`, `{${key}${wrong}],"right":[${right}],"not_tried":[]}`]) {
				assert.strictEqual(listsIn(all, KEYS, 'case'), undefined, all);
			}
		}
		// (the first try of a reply, and the reply)
		assert.strictEqual(listsOf(`{"right":[${right}],"wrong":[]} No: {"right":[],"wrong":[${wrong}]} {`), undefined);
		for (const none of ['It is fine.', '{"case":"1.1"}', '"right": []', '{"right":[', `{"right":[${right}],"wrong":[]},"others":[{"what":"x"}]`]) {
			assert.strictEqual(listsIn(none, KEYS, 'case'), undefined, none);
		}
	});

	test('AI-123: single entries count only when it is certain which list they are of', () => {
		const of = { right: '', wrong: 'what', not_tried: 'why' };
		const read = (t: string) => entriesIn(t, of, 'case');
		const [a, b, w, n] = [{ case: '1.1', quote: 'a' }, { case: '1.2', quote: 'b' }, { case: '2.1', what: 'It is blue' }, { case: '3.1', why: 'no net' }];
		const [A, B, W, N] = [a, b, w, n].map(x => JSON.stringify(x));
		// (the name of a list has a slip: what is said to be wrong is never taken for right)
		assert.deepStrictEqual(read(`{"right":[${A},${B}],wrong:[${W}],"not_tried":[${N}]}`), { right: [a, b], wrong: [w], not_tried: [n] });
		assert.deepStrictEqual(read(`{"right":[${A}],wrong:[${B}]}`), { right: [a] });
		assert.deepStrictEqual(read(`{"right":[${A} and ${B}]}`), { right: [a] });
		assert.strictEqual(read(`{"right":[${W}]}`), undefined);
		// (said twice: the last list of what is right counts, and a case in two lists is in none)
		assert.deepStrictEqual(read(`{"right":[${A}],"wrong":[]} No: {"right":[${B}],"wrong":[${W}]}`), { right: [b], wrong: [w] });
		assert.strictEqual(read(`{"right":[],"wrong":[{"case":"1.1","what":"x"}]} No: {"right":[${A}],"wrong":[]}`), undefined);
		// (AI-146: a list nobody asked for, with entries that look like what is wrong. The next one that was asked for counts again)
		const same = JSON.stringify({ case: '4.1', what: 'The same in both' });
		assert.deepStrictEqual(read(`{"right":[${A} and ${B}],"wrong":[${W}],"not_tried":[],"as_before":[${same},{"case":"4.2","what":"It is "odd""},${same.replace('4.1', '4.3')}]}`), { right: [a], wrong: [w] });
		assert.deepStrictEqual(read(`{"right":[${A} and ${B}],"as_before":[${same}],"wrong":[${W}]}`), { right: [a], wrong: [w] });
		assert.deepStrictEqual(read(`{"right":[${A} and ${B}],"wrongs":[${W}]}`), { right: [a], wrong: [w] });
		for (const none of ['', 'It is fine.', A, '{"right":[{"case":"1.1","quote":"a']) {
			assert.strictEqual(read(none), undefined, none);
		}
	});
});
