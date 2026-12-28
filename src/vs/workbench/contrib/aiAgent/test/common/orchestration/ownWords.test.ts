/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { LookList, ownWordsText, printedOf } from '../../../common/orchestration/oneAiText.js';
import { isOwnWords, ownWords } from '../../../common/orchestration/ownWords.js';

suite('AI-71 words that stand in the command itself show nothing', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ids = (command: string) => [...ownWords(command).keys()].join();

	test('printed, and nothing ran for it', () => {
		assert.deepStrictEqual([
			'echo "case 7.1: nobody else is touched"',
			'cd /tmp/x && echo "case 7.1: a, \\"b\\"" && echo \'case 8.1: c\'; exit 0',
			'printf \'case %s: %s\\n\' 1.1 same 1.2 same',
			'printf "case 1.1: 100%% the same\\ncase 1.2: so\\n"',
			'cat <<\'EOF\'\ncase 1.1: the code does it\ncase 1.2: so does this\nEOF',
			'node a.js; echo "case 1.1: ran"; echo "case 1.2: ran too"',
			'echo -n "case 2.1: well"; true; :'
		].map(ids), ['7.1', '7.1,8.1', '1.1', '1.1,1.2', '1.1,1.2', '1.2', '2.1']);
	});

	test('something ran for it: before it, after it, in it, or it is only printed when that went well', () => {
		assert.deepStrictEqual([
			'node a.js && echo "case 1.1: ok" && echo "case 1.2: ok"',
			'test -f a.txt && echo "case 1.1: there" || echo "case 1.1: not there"',
			'if grep -q red a.txt; then\n\techo "case 1.1: red"\n\techo "case 1.2: red"\nfi',
			'for f in a b; do echo "case 1.1: x"; echo "case 1.2: y"; done',
			'set -e\nnode a.js\necho "case 1.1: ok"\necho "case 1.2: ok"',
			'node a.js || exit 1; echo "case 1.1: ok"; echo "case 1.2: ok"',
			'echo "case 1.1: what is in it:"; cat a.txt',
			'echo "case 1.1: the word is nowhere:"; grep foo a.txt; echo "case 1.2: $(cat b.txt)"',
			'diff a b; echo "case 1.1: nothing above"',
			'echo "case 1.1: $OUT"',
			'echo "case 1.1: into a file" > note.txt; echo "case 1.2: in" | node read.js',
			'cat > /tmp/c.js <<\'EOF\'\nconsole.log("case 1.1: ok");\nEOF\nnode /tmp/c.js',
			'cat <<EOF\ncase 1.1: $(cat a.txt)\nEOF',
			'node -e \'console.log("case 1.1:", 1 + 1)\'',
			'echo "case 1.1: a"; node a.js; echo "case 1.1: a"',
			'echo "no case at all"',
			'echo "an open quote'
		].map(ids), Array(17).fill(''));
	});

	test('it counts only as own words when all that was printed stands there', () => {
		assert.deepStrictEqual([
			isOwnWords('case 1.1:  a\n\n', ['case 1.1: a']), isOwnWords('case 1.1: a\nTypeError: x', ['case 1.1: a']), isOwnWords('case 1.1: b', ['case 1.1: a'])
		], [true, false, false]);
	});

	test('such a line is no output of a case, also when it is the same on the old files, and that is said', () => {
		const list = new LookList();
		list.add({ points: [{ point: 'It is red', cases: ['a', 'b'], as_before: ['the rest'] }] }, []);
		const text = 'exit_code: 0\ncase 1.1: it is\ncase 1.2: 3\ncase 1.3: as it was';
		const command = 'echo "case 1.1: it is"; echo "case 1.2: $(wc -l < a.txt)"; echo "case 1.3: as it was"';
		// (1.2 runs something beside both of them)
		assert.deepStrictEqual([...printedOf([{ text, command }], list).keys()], ['1.1', '1.2', '1.3']);
		const only = { text: 'exit_code: 0\ncase 1.1: it is\ncase 1.3: as it was', command: 'echo "case 1.1: it is" && echo "case 1.3: as it was"' };
		const twice = { ...only, old: only.text };
		assert.deepStrictEqual([[...printedOf([only], list).keys()], [...printedOf([twice], list).keys()]], [[], []]);
		// (what a real try showed before that stays)
		assert.deepStrictEqual([...printedOf([{ text: 'case 1.1: 7' }, only], list)], [['1.1', [{ now: 'case 1.1: 7' }]]]);
		assert.match(ownWordsText(twice, list), /^\n\nFor 1\.1, 1\.3 this command only printed words that stand in the command itself: nothing ran for them, .*"not_tried"\.$/);
		assert.strictEqual(ownWordsText({ text, command }, list), '');
	});
});
