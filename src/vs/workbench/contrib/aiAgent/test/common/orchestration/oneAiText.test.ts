/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { compareRequests, LookList, printedOf, readStillWrong, readVerdict, withoutVerdict } from '../../../common/orchestration/oneAiText.js';

const listOf = (...points: { point: string; cases: string[] }[]) => {
	const list = new LookList();
	list.add({ points }, []);
	return list;
};

suite('AI-66 the list and the verdict of the look', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the program gives the numbers; numbers of the model would hit other cases', () => {
		const list = listOf({ point: 'Red', cases: ['2.1 one is red', '2.2: many are red'] }, { point: 'Blue', cases: ['2.3 one is blue'] });
		assert.strictEqual(list.text(), '1. (request) Red\n   1.1 one is red\n   1.2 many are red\n2. (request) Blue\n   2.1 one is blue');
		// an amount at the beginning of one case is no number of a case
		assert.deepStrictEqual(listOf({ point: 'Hours', cases: ['1.5 h booked: 1.5 h shown', 'none: 0 h', 'two of 1.5 h: 3 h'] }).points[0].cases.map(c => c.text), ['1.5 h booked: 1.5 h shown', 'none: 0 h', 'two of 1.5 h: 3 h']);
	});

	test('a list that was sent as a text is read as a list; a text that is none is sent back', () => {
		const list = new LookList();
		assert.ok(list.add({ points: '[{"from":"request","point":"Red","cases":["one is red"' }, []).isError);
		assert.strictEqual(list.size, 0);
		list.add({ points: '[{"from":"request","point":"Red","cases":["one is red"]}]' }, []);
		assert.deepStrictEqual(list.points.map(p => [p.point, p.cases.map(c => c.id)]), [['Red', ['1.1']]]);
	});

	test('added later: more cases of a point, no case twice, the numbers stay', () => {
		const list = listOf({ point: 'Red', cases: ['one is red'] });
		list.add({ points: [{ point: 'red.', cases: ['One is red', 'none'] }, { point: 'As before', cases: [] }] }, []);
		assert.deepStrictEqual(list.ids().map(id => [id, list.caseOf(id)!.case.text]), [['1.1', 'one is red'], ['1.2', 'none'], ['2.1', 'As before']]);
	});

	test('a case that is in the list with its number is not written a second time, also in other words', () => {
		const list = listOf({ point: 'Red', cases: ['every entry is red or blue, another color is refused', 'none'] });
		const again = list.add({ points: [{ point: 'Red ... or blue', cases: ['1.1 Every entry is red or blue; an entry with another color (green) is refused.'] }] }, []);
		assert.deepStrictEqual([list.size, again.isError, /in your list already/.test(again.text)], [2, undefined, true]);
		// a number of an amount, or of another case, is a new one
		list.add({ points: [{ point: 'Hours', cases: ['1.1 h booked: 1.1 h shown'] }] }, []);
		assert.deepStrictEqual(list.caseOf('2.1')?.case.text, '1.1 h booked: 1.1 h shown');
	});

	test('a fault beside the list gets one number, however often it is said', () => {
		const list = listOf({ point: 'Red', cases: ['one'] });
		assert.deepStrictEqual([list.also('b.txt is gone'), list.also('b.txt is gone.'), list.also('c.txt is gone'), list.points[1].point], ['2.1', '2.1', '2.2', 'Nothing else is wrong']);
	});

	test('what was printed for a case is found by its number at the beginning of a line', () => {
		const list = listOf({ point: 'Red', cases: ['one', 'two', 'three'] });
		const printed = printedOf(['exit_code: 0\n--- 1.1: {"a": 1}\n  more of it\ncase 1.2 ok\n9.9 no such case\nof nobody', '1.1 again\nversion 1.3 is no line of a case\n1.30 neither'], list);
		assert.deepStrictEqual([...printed], [['1.1', '--- 1.1: {"a": 1}\n  more of it\n   Then again: 1.1 again\nversion 1.3 is no line of a case'], ['1.2', 'case 1.2 ok']]);
	});

	test('numbered points of a document that are missing are named', () => {
		const documents = [{ name: 'spec.md', text: '1. It is red.\n2. It is round.\n3. It is small.' }];
		const list = new LookList();
		const first = list.add({ points: [{ from: 'spec.md', point: '1. It is red.', cases: ['red'] }] }, documents);
		assert.match(first.text, /Not in your list yet: of spec\.md: 2, 3\./);
		assert.ok(!first.complete);
		assert.ok(list.add({ points: [{ from: 'spec.md', point: '2. It is round.', cases: ['round'] }, { from: 'spec.md', point: '3. It is small.', cases: ['small'] }] }, documents).complete);
	});

	test('a verdict: wrong wins over right, unknown numbers are left out, what is missing is named', () => {
		const list = listOf({ point: 'Red', cases: ['one', 'two', 'three', 'four'] });
		const v = readVerdict('```json\n{"right":[{"case":"1.1","seen":"red"},{"case":"1.2","seen":"red"},{"case":"9.1","seen":"?"}],"wrong":[{"case":"1.2","what":"It is blue","seen":"blue"}],"not_tried":[{"case":"1.3","why":"no screen"}]}\n```', list);
		assert.ok(typeof v !== 'string');
		assert.deepStrictEqual([[...v.right], v.wrong.map(w => w.id), v.notTried, withoutVerdict(v, list)], [[['1.1', 'red']], ['1.2'], [{ id: '1.3', why: 'no screen' }], ['1.4']]);
		assert.strictEqual(typeof readVerdict('It is fine.', list), 'string');
	});

	test('what was called right is compared in groups, each case once', () => {
		const list = listOf({ point: 'Red', cases: Array.from({ length: 30 }, (_, i) => `case number ${i}`) });
		const v = readVerdict(JSON.stringify({ right: list.ids().map(id => ({ case: id, seen: 'red' })) }), list);
		assert.ok(typeof v !== 'string');
		const groups = compareRequests(v, list);
		assert.deepStrictEqual([groups.length, groups.flatMap(g => [...g.matchAll(/^(1\.\d+)$/gm)].map(m => m[1]))], [3, list.ids()]);
		assert.deepStrictEqual(compareRequests({ ...v, right: new Map() }, list), []);
	});

	test('what is still wrong is read by its number', () => {
		assert.deepStrictEqual([...readStillWrong('{"things":[{"n":1,"is":"wrong","why":"x"},{"n":"2","is":"Command","why":"another file"}]}')!], [[1, { is: 'wrong', why: 'x' }], [2, { is: 'command', why: 'another file' }]]);
		assert.strictEqual(readStillWrong('All is well.'), undefined);
	});
});
