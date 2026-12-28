/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { bothOutputs, compareRequests, LookList, pointsOfChanges, printedOf, readCompared, readStillWrong, readVerdict, withoutVerdict } from '../../../common/orchestration/oneAiText.js';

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

	test('UI-246: the points are put into stages; a small list, one stage for all or too many are none', () => {
		const list = (n: number, stage: (i: number) => string | undefined, stages?: unknown) => {
			const l = new LookList();
			l.add({ points: Array.from({ length: n }, (_, i) => ({ from: 'request', point: `Point number ${i + 1}`, cases: [`case of ${i + 1}`], stage: stage(i) })), stages }, []);
			return l.stages();
		};
		const half = (i: number) => i < 3 ? 'The data' : 'the page.';
		// (what is needed is taken as far as it is a stage, and never in a circle)
		assert.deepStrictEqual(list(6, half, [{ title: 'The data', needs: ['The page', 'the moon', 'The data'] }, { title: 'The page', needs: ['The data'] }, { title: 'Nothing in it' }]), [{ title: 'The data', points: [1, 2, 3], needs: [1] }, { title: 'The page', points: [4, 5, 6], needs: [] }]);
		assert.deepStrictEqual(list(7, i => i === 6 ? undefined : half(i)), [{ title: 'The data', points: [1, 2, 3], needs: [] }, { title: 'the page.', points: [4, 5, 6], needs: [] }]);
		assert.deepStrictEqual([list(5, half), list(6, () => 'All of it'), list(9, i => `Stage ${i}`), list(6, () => undefined, 'no list')], [[], [], [], []]);
	});

	test('what was printed for a case is found by its number at the beginning of a line', () => {
		const list = listOf({ point: 'Red', cases: ['one', 'two', 'three'] });
		assert.deepStrictEqual([...printedOf([{ text: 'exit_code: 0\n--- 1.1: {"a": 1}\n  more of it\ntest 1.2 ok', old: '1.2 was so' }, { text: '1.1 again\nversion 1.3 is no line of a case\n1.30 neither' }], list)], [
			['1.1', [{ now: '--- 1.1: {"a": 1}\n  more of it', before: '' }, { now: '1.1 again\nversion 1.3 is no line of a case\n1.30 neither' }]], ['1.2', [{ now: 'test 1.2 ok', before: '1.2 was so' }]]
		]);
		// an amount the program printed ends nothing; and when the cases are named as asked for, a line of the program is no case
		assert.deepStrictEqual([...printedOf([{ text: '1.1 total:\n12.50 EUR\nend' }, { text: 'case 1.1: hours\n1.3 h Ann\n1.2 h Bo\nCase 1.2 = 7' }], list)], [['1.1', [{ now: '1.1 total:\n12.50 EUR\nend' }, { now: 'case 1.1: hours\n1.3 h Ann\n1.2 h Bo' }]], ['1.2', [{ now: 'Case 1.2 = 7' }]]]);
		// a number alone shows nothing; but a case that is named printed nothing, or an empty list, and that may be what must come out
		assert.deepStrictEqual([...printedOf([{ text: '1.1\n---\n1.2: 5' }], list).keys()], ['1.2']);
		assert.deepStrictEqual([...printedOf([{ text: 'case 1.1: []\ncase 1.2:', old: 'case 1.1: []\ncase 1.2:' }], list)], [['1.1', [{ now: 'case 1.1: []', before: 'case 1.1: []' }]], ['1.2', [{ now: 'case 1.2:', before: 'case 1.2:' }]]]);
		// of the tries on the finished work the last two count; one on the old files stays, whatever is tried after it
		const [other, same] = [{ text: '1.1 late', old: '1.1 Ann' }, { text: '1.1 Bo', old: '1.1 Bo' }];
		assert.deepStrictEqual(printedOf([other, { text: '1.1 a' }, same, { text: '1.1 b' }, { text: '1.1 c' }], list).get('1.1'), [{ now: '1.1 late', before: '1.1 Ann' }, { now: '1.1 Bo', before: '1.1 Bo' }, { now: '1.1 b' }, { now: '1.1 c' }]);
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
		const groups = compareRequests(v.right, list, new Map(), { message: 'Make it red', known: [], changed: [], hasOld: false });
		assert.deepStrictEqual([groups.length, groups.flatMap(g => [...g.text.matchAll(/^(1\.\d+)$/gm)].map(m => m[1])), groups.flatMap(g => g.ids)], [3, list.ids(), list.ids()]);
		assert.deepStrictEqual(compareRequests(new Map(), list, new Map(), { message: 'Make it red', known: [], changed: [], hasOld: false }), []);
	});

	test('what has to be as before is marked in the list, and counts only when both outputs were seen', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The report stays as it is', cases: ['it has a new column'], as_before: ['the old columns'] }, { point: 'The rest', as_before: ['one', 'two'] }] }, []);
		assert.strictEqual(list.text(), '1. (request) The report stays as it is\n   1.1 it has a new column\n   1.2 [as before] the old columns\n2. (request) The rest\n   2.1 [as before] one\n   2.2 [as before] two');
		const v = { right: new Map([['1.1', ''], ['1.2', ''], ['2.1', '']]), wrong: [{ id: '2.2', what: 'x', seen: 'x' }], notTried: [] };
		const printed = printedOf([{ text: '1.1: a\n2.1: c' }, { text: '1.2: b', old: '1.2: b' }], list);
		const [{ text }] = compareRequests(v.right, list, printed, { message: 'Do what wish.md says', known: [{ kind: 'file', name: 'wish.md', text: 'The sums get two decimals.' }], changed: [], hasOld: true, language: 'French' });
		assert.match(text, /=== THE REQUEST[^]*wish\.md[^]*The sums get two decimals\.[^]*=== THE CHANGED FILES[^\n]*\nNone\.\n[^]*1\.1\n[^]*Must come out: it has a new column\n   Printed: 1\.1: a\n[^]*1\.2\n[^]*Must come out, the same as before: the old columns\n   Printed, the very same before the work and now: 1\.2: b\n[^]*2\.1\n[^]*   Printed: 2\.1: c\n   Then again\. Nobody ran it on the files as they were before the work\.\n[^]*in French/);
		assert.doesNotMatch(compareRequests(v.right, list, printed, { message: 'Write new.txt', known: [], changed: ['new.txt'], hasOld: false })[0].text, /Nobody ran it/);
		const out = (plain: string, note = '') => ({ plain, text: `${plain}${note}` });
		assert.match(bothOutputs(out('1.1: a\n1.2: b'), out('1.1: c\n1.2: b'), list), /^ON THE OLD FILES:\n1\.1: a\n1\.2: b\n\nON THE FINISHED WORK:\n1\.1: c\n1\.2: b\n\nThe very same in both: 1\.2\n\nNot the same: 1\.1$/);
		assert.match(bothOutputs(out('well'), out('well'), list), /^THE SAME CAME OUT [^]*\nwell\n\nNo line begins with "case"/);
		// (what AnyAgent says about the try is no output)
		assert.match(bothOutputs(out('1.2: b', '\n(It changed x.)'), out('1.2: b'), list), /\n\(It changed x\.\)[^]*The very same in both: 1\.2$/);
	});

	test('the mark is not lost: the same words in both lists, said later, or copied from the list', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The report', cases: ['the old report', '[as before] the footer', 'a new column'], as_before: ['The old report.'] }] }, []);
		assert.strictEqual(list.text(), '1. (request) The report\n   1.1 [as before] the old report\n   1.2 [as before] the footer\n   1.3 a new column');
		assert.match(list.add({ points: [{ point: 'The report', as_before: ['a new column'] }] }, []).text, /^These cases are in your list already[^]*1\.3 \[as before\] a new column$/);
		const other = listOf({ point: 'The report', cases: ['one'] });
		other.add({ points: [{ point: 'The report', as_before: ['1.1 one'] }] }, []);
		assert.deepStrictEqual([other.size, other.caseOf('1.1')?.case.asBefore], [1, true]);
	});

	test('two long outputs: what is different is read, wherever it stands', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The report', as_before: ['all rows'] }] }, []);
		const rows = (total: string) => `case 1.1: rows\n${Array.from({ length: 80 }, (_, i) => `row ${i} of the report: ${i === 40 ? total : i}`).join('\n')}`;
		const printed = printedOf([{ text: rows('75 h'), old: rows('70 h') }], list);
		const { text } = compareRequests(new Map([['1.1', '']]), list, printed, { message: 'Leave the report as it is', known: [], changed: ['report.py'], hasOld: true })[0];
		assert.match(text, /Printed before the work: \.\.\. [^]*row 40 of the report: 70 h\nrow 41[^]* \.\.\.\n   Printed now: \.\.\. [^]*row 40 of the report: 75 h\nrow 41/);
		assert.ok(text.length < 1500, String(text.length));
	});

	test('what the one who compares says: something else, or nothing seen; other texts are no answer', () => {
		const right = new Map([['1.1', ''], ['1.2', ''], ['1.3', '']]);
		assert.deepStrictEqual(readCompared('{"other":[{"case":"1.1","why":"blue"},{"case":"9.9","why":"x"}],"nothing_seen":["1.2",{"case":"1.1"}]}', right), [{ id: '1.1', other: 'blue' }, { id: '1.2' }]);
		assert.deepStrictEqual([readCompared('{"nothing_seen":[]}', right), readCompared('All are right.', right)], [[], undefined]);
	});

	test('AI-72: everything else as before is asked of the code that was there, not of what lies there to try something', () => {
		const had = (...paths: string[]) => pointsOfChanges(paths.map(path => ({ path, before: 'a', after: 'b' })))?.points as { point: string; cases: string[] }[] | undefined;
		assert.deepStrictEqual(had('src/a.ts', '/private/tmp/check.log', '/tmp/try.mjs', '/private/var/folders/x/y/T/a.py', 'results/run.log', 'tmp/kept.ts', 'data/a.json')?.map(p => [p.point, p.cases.map(c => c.split(':')[0])]), [['Everything else is as before', ['src/a.ts', 'tmp/kept.ts']], ['The data of the user is still his', ['data/a.json']]]);
		assert.strictEqual(had('/tmp/check.log', '/tmp/facts.json'), undefined);
	});

	test('what is still wrong is read by its number', () => {
		assert.deepStrictEqual([...readStillWrong('{"things":[{"n":1,"is":"wrong","why":"x"},{"n":"2","is":"Command","why":"another file"}]}')!], [[1, { is: 'wrong', why: 'x' }], [2, { is: 'command', why: 'another file' }]]);
		assert.strictEqual(readStillWrong('All is well.'), undefined);
	});
});
