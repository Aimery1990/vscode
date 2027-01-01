/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { againRequest, bothOutputs, compareRequests, findingsMessage, ICommandRead, isCode, laterVerdict, LookList, placeOf, pointsOfChanges, printedOf, readAgain, readCompared, readStillWrong, readVerdict, suspectsText, verdictAgain, withoutVerdict } from '../../../common/orchestration/oneAiText.js';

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

	test('AI-94: an entry with a slip takes no other one with it: a fault in it stays one that nothing shows yet, what it calls right is said again', () => {
		const list = listOf({ point: 'Red', cases: ['one', 'two', 'three', 'four'] });
		// (a quotation mark is missing in the middle of three of them)
		const v = readVerdict('{"right":[{"case":"1.1","call":1,"quote":"red"},{"case":"1.2","quote":"red,"call":1}],"wrong":[{"case":"1.3","what":"It is blue","call":2,"quote":"blue"},{"case":"1.4","what":"The "round" one is flat","quote":"flat,"call":2},{"case":"new","what":"A file is left,"call":2,"quote":"x.tmp"}],"not_tried":[]}', list);
		assert.ok(typeof v !== 'string');
		assert.deepStrictEqual([[...v.right], v.wrong.map(w => [w.id, w.what, w.shown?.quote]), v.beside.map(w => [w.id, w.what, w.shown?.quote]), withoutVerdict(v, list), v.broken.length],
			[[['1.1', 'red']], [['1.3', 'It is blue', 'blue'], ['1.4', 'The "round" one is flat', undefined]], [['', 'A file is left,"call":2,"quote":"x.tmp', undefined]], ['1.2'], 3]);
		assert.match(verdictAgain({ missing: ['1.2'], broken: v.broken, noProof: [], doubts: [] }), /^These entries of your reply are no JSON[^\n]*whole:\n- \{"case":"1\.2","quote":"red,"call":1\}\],[^\n]*\n- \{"case":"1\.4"[^\n]*\n- \{"case":"new"[^\n]*\nYour reply says nothing about these cases: 1\.2\./);
	});

	test('what was called right is compared in groups, each case once', () => {
		const list = listOf({ point: 'Red', cases: Array.from({ length: 30 }, (_, i) => `case number ${i}`) });
		const v = readVerdict(JSON.stringify({ right: list.ids().map(id => ({ case: id, seen: 'red' })) }), list);
		assert.ok(typeof v !== 'string');
		const groups = compareRequests(v.right, list, new Map(), { message: 'Make it red', known: [], changed: [], hasOld: false });
		assert.deepStrictEqual([groups.length, groups.flatMap(g => [...g.text.matchAll(/^(1\.\d+)$/gm)].map(m => m[1])), groups.flatMap(g => g.ids)], [6, list.ids(), list.ids()]);
		assert.deepStrictEqual(compareRequests(new Map(), list, new Map(), { message: 'Make it red', known: [], changed: [], hasOld: false }), []);
	});

	test('AI-132: a suspicion is told by what must not happen, however the situation is worded', () => {
		const list = listOf({ point: 'The list stays where it was scrolled to', cases: ['It stays there'] });
		const { id } = list.suspect({ must: 'The list is pulled back after a new card', from: 'list.ts:5', what: 'It jumps to 280: list.ts:9 scrolls for 6 seconds' });
		const texts = (ids: readonly string[]) => compareRequests(new Map(ids.map(x => [x, 'seen'])), list, new Map(), { message: 'Keep the place', known: [], changed: [], hasOld: false })[0].text;
		const text = texts(['1.1', id]);
		assert.match(text, /1\.1\n.*\n {3}Must come out: It stays there/);
		assert.ok(text.includes(`Must not happen: It jumps to 280: list.ts:9 scrolls for 6 seconds\n   The situation he says it happens in: The list is pulled back after a new card`), text);
		assert.ok(!text.includes('Must come out: The list is pulled back') && text.includes(`suspected a fault in ${id}.`), text);
		assert.ok(!texts(['1.1']).includes('suspected a fault'));
		assert.match(suspectsText([{ id, must: 'The list is pulled back', from: 'list.ts:5', what: 'It jumps to 280' }]), /He says this goes wrong: It jumps to 280\n {2}The situation: The list is pulled back\n/);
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

	test('AI-104: as before is also seen in a run of his own on a copy of the old files: whoever compares reads the command, and what came out of both', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The rest', as_before: ['the quiz'] }] }, []);
		const ask = (outputs: Parameters<typeof printedOf>[0], quote: string, commandOf?: (no: number) => ICommandRead | undefined) =>
			compareRequests(new Map([['1.1', 'the same']]), list, printedOf(outputs, list), { message: 'Change the player', known: [], changed: ['player.js'], hasOld: true, shown: new Map([['1.1', { now: quote, no: 7 }]]), commandOf })[0];
		const commandOf = (no: number) => no === 7 ? { what: 'node quiz.js; (cd /tmp/old && node quiz.js)', before: ['ls -la', 'git archive HEAD~1 | tar -x -C /tmp/old'], printed: 'new score: 2\nold score: 2\nIDENTICAL' } : undefined;
		// (what an earlier call printed under its number hides nothing)
		const { text, own } = ask([{ text: 'case 1.1 files:\nno old one', no: 6 }], 'new score: 2', commandOf);
		assert.match(text, /=== THE COMMANDS ===\nBefore that: \$ git archive HEAD~1 [^\n]*\n7\. \$ node quiz\.js; \(cd \/tmp\/old && node quiz\.js\)\nAll that command 7 printed:\nnew score: 2\nold score: 2\nIDENTICAL\n\n=== THE CASES/);
		assert.match(text, /\n   Printed: case 1\.1 files:\nno old one\n   Then again\. Printed by command 7: new score: 2\n   Then again\. AnyAgent did not run it on the files as they were before the work\. Whether command 7 ran them itself[^]*AnyAgent did not run these cases [^:]*: 1\.1\. [^]*\"both\":/);
		assert.doesNotMatch(text, /Nobody ran it|ls -la/);
		assert.deepStrictEqual([...own], [['1.1', { printed: 'new score: 2\nold score: 2\nIDENTICAL', about: 'the quiz\nnode quiz.js; (cd /tmp/old && node quiz.js)\nnew score: 2\nold score: 2\nIDENTICAL', changed: ['player.js'] }]]);
		// (a long script in the command does not hide what the command runs)
		const long = ask([], 'new score: 2', no => ({ ...commandOf(no)!, what: `cat > a.js <<'EOF'\nfirst line\n${'let x = 1;\n'.repeat(600)}last line\nEOF\nDIR=/tmp/old node a.js; DIR=. node a.js` })).text;
		assert.match(long, /7\. \$ cat > a\.js <<'EOF'\nfirst line\n[^]{0,500}last line\nEOF\nDIR=\/tmp\/old node a\.js; DIR=\. node a\.js\n/);
		// (only looked at in the files: no command, and nobody ran it)
		assert.match(ask([], 'score: 2').text, /Printed: score: 2\n   Then again\. Nobody ran it on the files as they were before the work\./);
		// (AnyAgent ran it on both)
		const both = { text: 'case 1.1: 2', old: 'case 1.1: 2', no: 7 };
		assert.doesNotMatch(ask([both], '', commandOf).text, /THE COMMANDS|Nobody|AnyAgent did not/);
	});

	test('AI-104: a run of his own on the old files counts only when both results were printed and are copied', () => {
		const right = new Map([['1.1', ''], ['1.2', '']]);
		const read = (both: object[], printed = 'new score: 2\nold score: 2\nIDENTICAL', more: object = {}) => {
			const r = readCompared(JSON.stringify({ other: [], nothing_seen: [], both, ...more }), right, new Map([['1.1', { printed, about: 'git diff --stat -- src/quiz docs/a.md', changed: ['src/player.js', 'docs/b.md'] }]]))!;
			return [r.doubts, [...r.both], r.bare];
		};
		const NOTHING = [[{ id: '1.1' }], [], ['1.1']];
		assert.deepStrictEqual(read([{ case: '1.1', before: 'old score:  2', now: 'new score: 2' }]), [[], [['1.1', 'old score:  2\nnew score: 2']], []]);
		// (the same words both times: they stand there twice; or both in one line)
		assert.deepStrictEqual([read([{ case: '1.1', before: 'score: 2', now: 'score: 2' }]), read([{ case: '1.1', before: 'old 2', now: 'new 2' }], 'case 1.1: old 2, new 2')].map(r => r[2]), [[], []]);
		assert.deepStrictEqual([
			read([]),
			read([{ case: '1.1', before: 'IDENTICAL', now: '' }]),
			read([{ case: '1.1', before: 'IDENTICAL', now: 'IDENTICAL' }]),
			// (printed once, and what he only says he saw)
			read([{ case: '1.1', before: 'score: 2', now: 'score: 2' }], 'score: 2\nIDENTICAL'),
			read([{ case: '1.1', before: 'old: 3 questions', now: 'new: 3 questions' }])
		], Array(5).fill(NOTHING));
		// (the files themselves: named before, and none of the changed ones)
		const unchanged = (...files: string[]) => read([], undefined, { unchanged: [{ case: '1.1', files }] })[2];
		assert.deepStrictEqual([unchanged('src/quiz'), unchanged('./src/quiz/', 'docs/a.md')], [[], []]);
		assert.deepStrictEqual([unchanged(), unchanged('.'), unchanged('src'), unchanged('docs/b.md'), unchanged('src/list.js'), unchanged('docs/a.md', 'src')], Array(6).fill(['1.1']));
		// (what he calls other, or not seen, stays that)
		assert.deepStrictEqual(read([], undefined, { other: [{ case: '1.1', why: '2, not 3' }] }), [[{ id: '1.1', other: '2, not 3' }], [], []]);
		assert.deepStrictEqual(read([], undefined, { nothing_seen: ['1.1'] }), [[{ id: '1.1' }], [], []]);
	});

	test('AI-104: the word for the side between the number of a case and its colon is no difference; everywhere else it counts', () => {
		const list = listOf({ point: 'The rest', cases: ['the quiz', 'the list'] });
		const both = (old: string, now: string) => /(The very same in both|Not the same): 1\.1/.exec(bothOutputs({ text: old, plain: old }, { text: now, plain: now }, list))?.[1];
		const [same, other] = ['The very same in both', 'Not the same'];
		assert.deepStrictEqual([both('case 1.1 (old): 5', 'case 1.1 (new): 5'), both('case 1.1 before: 5\nmore', 'case 1.1 now: 5\nmore'), both('--- case 1.1 [OLD] : 5', '--- case 1.1 [NEW] : 5')], [same, same, same]);
		assert.deepStrictEqual([
			// what came out is another value
			both('case 1.1 (old): 5', 'case 1.1 (new): 6'),
			// the word itself is what came out
			both('case 1.1: old', 'case 1.1: new'), both('case 1.1 old', 'case 1.1 new'), both('case 1.1 (old):', 'case 1.1 (new):'), both('case 1.1: state (old): 5', 'case 1.1: state (new): 5'), both('case 1.1 old 5', 'case 1.1 new 5'),
			// on a line of the program
			both('case 1.1:\nold: 5', 'case 1.1:\nnew: 5'), both('case 1.1 renewed: 5', 'case 1.1 new: 5')
		], Array(8).fill(other));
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

	test('AI-85: what is seen by looking is marked by the one who writes the list, and nobody else can say so later', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The help', cases: ['the button stops it', 'the text says how'], in_files: ['The text says how.', 'CHANGELOG.md has a line'], as_before: ['the old report'] }] }, []);
		const TEXT = '1. (request) The help\n   1.1 the button stops it\n   1.2 [in files] the text says how\n   1.3 [in files] CHANGELOG.md has a line\n   1.4 [as before] the old report';
		assert.strictEqual(list.text(), TEXT);
		// (the look adds cases with the same tool)
		for (const again of ['the button stops it', '1.1 the button stops it', '[in files] the button stops it']) {
			list.add({ points: [{ point: 'The help', in_files: [again] }] }, [], true);
		}
		assert.strictEqual(list.text(), TEXT);
		list.add({ points: [{ point: 'The help', in_files: ['the button is red'], as_before: ['the button stops it'] }] }, [], true);
		assert.strictEqual(list.text(), TEXT.replace('1.1 the', '1.1 [as before] the') + '\n   1.5 the button is red', 'it can only make it harder');
	});

	test('AI-85: a verdict names a call and a line; the newest one counts, and what nothing shows is asked for', () => {
		const list = listOf({ point: 'Red', cases: ['one', 'two', 'three'] });
		const read = (o: object) => {
			const v = readVerdict(JSON.stringify(o), list);
			assert.ok(typeof v !== 'string');
			return v;
		};
		const v = read({ right: [{ case: '1.1', call: 3, quote: 'color: red' }, { case: '1.2', call: '2', quote: 'size: 4' }], wrong: [{ case: '1.3', what: 'It is blue', call: 'call 4', quote: 'color: blue' }] });
		assert.deepStrictEqual([[...v.shown!], v.right.get('1.1'), v.wrong], [[['1.1', { call: 3, quote: 'color: red' }], ['1.2', { call: 2, quote: 'size: 4' }]], 'color: red', [{ id: '1.3', what: 'It is blue', seen: 'color: blue', proof: undefined, shown: { call: 4, quote: 'color: blue' } }]]);
		const later = laterVerdict(v, read({ right: [{ case: '1.3', call: 5, quote: 'color: green' }, { case: '1.1', seen: 'red' }], not_tried: [{ case: '1.2', why: 'no screen' }] }));
		assert.deepStrictEqual([[...later.shown!], later.wrong], [[['1.1', { call: 3, quote: 'color: red' }], ['1.3', { call: 5, quote: 'color: green' }]], []], 'right stays shown; what showed another verdict is gone');
		assert.deepStrictEqual([...laterVerdict(later, read({ wrong: [{ case: '1.1', what: 'It is blue' }] })).shown!.keys()], ['1.3']);
		// (two things wrong with one case, and one that has no case: each has its own line)
		const two = read({ right: [{ case: '1.1', call: 1, quote: 'light: true' }], wrong: [{ case: '1.1', what: 'dark', call: 2, quote: 'dark: false' }, { case: '1.1', what: 'light', call: 3, quote: 'light: false' }, { case: 'none', what: 'It crashes', call: 1, quote: 'empty: TypeError' }, { case: '2.10', what: 'It is slow' }] });
		assert.deepStrictEqual([[...two.shown!], two.wrong.map(w => w.shown?.quote), two.beside.map(w => w.shown)], [[], ['dark: false', 'light: false'], [{ call: 1, quote: 'empty: TypeError' }, undefined]]);
		// (AI-112: it is told which of its calls have printed them, so that nothing runs again for a line)
		const came = new Map([['1.1', [{ now: 'x', no: 4 }, { now: 'y', no: 6 }]], ['1.2', [{ now: 'x', no: 4 }]], ['2.1', []]]);
		assert.match(verdictAgain({ missing: [], noProof: [], doubts: [{ id: '1.1' }, { id: '1.2' }, { id: '2.1' }], printed: came }), /nothing that came out shows it: 1\.1, 1\.2, 2\.1\. What your calls have printed already counts, also a line of another case that asks for the same: [^.]*\. Lines with their number came out of call 4 \(1\.1, 1\.2\), call 6 \(1\.1\)\. For what has to be as before/);
		assert.match(verdictAgain({ missing: [], noProof: [], doubts: [], bare: [{ id: '1.2', why: 'call 2 only reads' }] }), /^Nothing shows these verdicts:\n- 1\.2: call 2 only reads\nGive for each the "call" and the "quote" that show it\.[^]*\nThen reply with the same JSON for these cases only\./);
	});

	test('AI-85: whoever compares reads the line that shows it, where nothing was printed under the number of the case', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'The report', cases: ['a new column'], as_before: ['the sums', 'the rows'] }] }, []);
		const printed = printedOf([{ text: 'case 1.3: 4 rows' }], list);
		const [{ text }] = compareRequests(new Map(list.ids().map(id => [id, 'x'])), list, printed, { message: 'A new column', known: [], changed: ['report.py'], hasOld: true, shown: new Map([['1.1', { now: 'columns: 5' }], ['1.2', { now: 'sum: 3', before: 'sum: 3' }], ['1.3', { now: 'rows: 4', before: 'rows: 5' }]]) });
		assert.match(text, /1\.1\n[^]*Printed: columns: 5\n[^]*1\.2\n[^]*Printed, the very same before the work and now: sum: 3\n[^]*1\.3\n[^]*Printed: case 1\.3: 4 rows\n   Then again\. Printed before the work: rows: 5\n   Printed now: rows: 4\n/);
		assert.doesNotMatch(text, /Nobody ran it/);
	});

	test('AI-85: after the corrections each case has its own number, also two of the same one', () => {
		const list = listOf({ point: 'Red', cases: ['It is red'] });
		const now = { no: 1, what: 'node a.js', isCommand: true, runs: true, text: 'dark: red', at: 0, ms: 1 };
		const text = againRequest([{ id: '1.1', now, quote: 'dark: blue', wrong: 'blue in dark' }, { id: '1.1', now, quote: 'light: blue', wrong: 'blue in light' }], list, { message: 'Red', known: [] });
		assert.match(text, /OUTPUT 1 ===\n\$ node a\.js\ndark: red\n[^]*\n1\. \(output 1\)\n   Must come out: It is red\n   Before the corrections: wrong, blue in dark, shown by: dark: blue\n2\. \(output 1\)\n[^]*blue in light/);
		assert.deepStrictEqual([...readAgain('{"right":[{"n":1,"quote":"dark: red"}],"wrong":[{"n":"2","what":"still blue","quote":"light: blue"}],"not_shown":[{"n":3,"why":"only one"}]}')!], [[1, { is: 'right', quote: 'dark: red', what: '' }], [2, { is: 'wrong', quote: 'light: blue', what: 'still blue' }], [3, { is: 'not_shown', quote: '', what: 'only one' }]].sort((a, b) => Number(b[0] === 3) - Number(a[0] === 3)));
		assert.strictEqual(readAgain('All is well.'), undefined);
		// (AI-104: a text the case is about stands there as it is now, once for all cases)
		const report = { no: 9, what: 'read_file report.md', isCommand: false, runs: false, text: 'Before: 571', at: 0, ms: 1 };
		const withText = againRequest([{ id: '1.1', now, texts: [report], quote: '41:Before: 571' }, { id: '1.1', now, texts: [report], quote: 'x' }, { id: '1.1', now, quote: 'y' }], list, { message: 'Red', known: [] });
		assert.match(withText, /OUTPUT 2 ===\n\$ read_file report\.md\nBefore: 571\n[^]*\n1\. \(output 1; the text itself: output 2\)\n[^]*\n2\. \(output 1; the text itself: output 2\)\n[^]*\n3\. \(output 1\)\n/);
		assert.doesNotMatch(withText, /OUTPUT 3/);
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
		assert.deepStrictEqual(readCompared('{"other":[{"case":"1.1","why":"blue"},{"case":"9.9","why":"x"}],"nothing_seen":["1.2",{"case":"1.1"}]}', right)?.doubts, [{ id: '1.1', other: 'blue' }, { id: '1.2' }]);
		assert.deepStrictEqual([readCompared('{"nothing_seen":[]}', right)?.doubts, readCompared('All are right.', right)], [[], undefined]);
	});

	test('AI-121: changed code is no entry of the list, whoever reads the changes looks at it; what nobody reads is looked at, and the data of the user always', () => {
		const had = (isRead: boolean, ...paths: string[]) => (pointsOfChanges(paths.map(path => ({ path, before: 'a', after: 'b' })), isRead)?.points as { point: string; in_files: string[] }[] | undefined)?.map(p => [p.point, p.in_files.map(c => c.split(':')[0])]);
		const ALL = ['src/a.ts', '/private/tmp/check.log', '/tmp/try.mjs', '/private/var/folders/x/y/T/a.py', 'results/run.log', 'site/style.css', 'data/a.json'];
		assert.deepStrictEqual(had(true, ...ALL), [['The data of the user is still his', ['data/a.json']]]);
		assert.deepStrictEqual(had(true, 'src/a.ts', '/tmp/facts.json'), undefined);
		assert.deepStrictEqual(had(false, 'site/style.css', '.gitignore', 'LICENSE', 'logo.png', 'index.html'), [['Everything else is as before', ['site/style.css', '.gitignore', 'LICENSE', 'index.html']]]);
	});

	test('what is a program: it runs, or a page with a script in it', () => {
		assert.deepStrictEqual(['a.css', 'a.png', '.eslintrc', 'README.md', 'a.py', 'Makefile'].map(path => isCode({ path, after: '' })), [false, false, false, false, true, true]);
		assert.deepStrictEqual(['<p>Hello</p>', '<script src="a.js"></script>', '<button onclick="go()">'].map(after => isCode({ path: 'index.html', after })), [false, true, true]);
	});

	test('AI-104: what goes back says what AnyAgent does itself after the next answer; without commands the AI has to look at all of it once more', () => {
		const list = listOf({ point: 'Four buttons', cases: ['They are all whole'] });
		const [runs, reads] = [true, false].map(runsAgain => findingsMessage([{ id: '1.1', what: 'The last one is cut off', seen: 'send (cut off)' }], list, runsAgain));
		assert.match(runs, /They are all whole\. The last one is cut off\n {3}Seen: send \(cut off\)[^]*AnyAgent itself runs the commands once more[^\n]*does not come back to you[^\n]*run only what has to do with this list/);
		assert.doesNotMatch(runs, /run the tests again at the end/);
		assert.match(reads, /run the tests again at the end\. Nobody looks again after this/);
	});

	test('AI-130: another place of the same fault is told in the words of whoever suspected it', () => {
		const c = { id: '12.2', text: 'The sheet says 37:50', suspect: 'The sheet says 13:50.' };
		const words = 'The sheet says 13:50. This must be so: The sheet says 37:50';
		assert.deepStrictEqual(['same as 12.1', 'Same as case 12.1.', 'same as, 7.3 and 7.4', 'the same fault as 12.1', 'Same as 12.1: the sheet wraps', 'It wraps'].map(w => placeOf(c, w)), [words, words, words, words, 'Same as 12.1: the sheet wraps', 'It wraps']);
		// said once more, and a case of the request
		assert.deepStrictEqual([placeOf({ ...c, text: 'x', fault: words }, 'same as 12.1'), placeOf({ id: '1.3', text: 'x' }, 'same as 1.2')], [words, 'same as 1.2']);
	});

	test('AI-121: the words that everything else stays as it is get one case, whatever was thought up for them', () => {
		const list = new LookList();
		const only = 'Only what the request asks for was changed: the list of the changed files shows it';
		const points = [
			{ from: 'request', point: 'The label is red', cases: ['a label is red'] },
			{ from: 'request', point: 'Everything else stays as it is.', as_before: ['the plan shows what it showed', 'the report too'] },
			{ from: 'request', point: 'The sum of the month stays in the report, and everything else stays as it is', as_before: ['the sum of March is 3'] }
		];
		list.add({ points, rest_stays: 'everything else stays as it is' }, []);
		assert.deepStrictEqual(list.points.map(p => [p.point, p.cases.map(c => [c.text, !!c.asBefore, !!c.inFiles])]), [
			['The label is red', [['a label is red', false, false]]],
			['The sum of the month stays in the report, and everything else stays as it is', [['the sum of March is 3', true, false]]],
			['everything else stays as it is', [[only, false, true]]]
		]);
		// said once more, and by itself
		list.add({ points: [], rest_stays: 'everything else stays as it is' }, []);
		assert.deepStrictEqual([list.size, new LookList().add({ points: [], rest_stays: ' ' }, []).isError, new LookList().add({ rest_stays: 'Change nothing else.' }, []).isError], [3, true, undefined]);
	});

	test('what is still wrong is read by its number', () => {
		assert.deepStrictEqual([...readStillWrong('{"things":[{"n":1,"is":"wrong","why":"x"},{"n":"2","is":"Command","why":"another file"}]}')!], [[1, { is: 'wrong', why: 'x' }], [2, { is: 'command', why: 'another file' }]]);
		assert.strictEqual(readStillWrong('All is well.'), undefined);
	});
});
