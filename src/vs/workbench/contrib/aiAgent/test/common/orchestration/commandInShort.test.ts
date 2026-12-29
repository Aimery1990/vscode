/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { commandInShort } from '../../../common/orchestration/commandInShort.js';

suite('Agent engine: a command on one line', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('UI-252: it begins with what really runs: without the folder and the settings before it', () => {
		const cases: readonly (readonly [string, string])[] = [
			['cd /a/b && THEME=dark node check.mjs dark', 'node check.mjs dark'],
			['cd "/a folder/b" && npm test', 'npm test'],
			['cd /a\\ folder/\'b c\' && npm test', 'npm test'],
			['cd "$HOME/x" && A=1 B="two words" C= node x.mjs', 'node x.mjs'],
			['A=1 B=\'x y\' npm run build && echo A=1', 'npm run build && echo A=1'],
			['cd x; y', 'y'], ['cd x\ny', 'y'], ['cd x && cd y && z', 'z'], ['cd x && \\\n  node y', 'node y'],
			['  cd x &&   y | tail -5  ', 'y | tail -5'], ['cd x && node - <<EOF\ncd y && z\nEOF', 'node - <<EOF\ncd y && z\nEOF']
		];
		assert.deepStrictEqual(cases.map(([command]) => commandInShort(command)), cases.map(([, short]) => short));
	});

	test('UI-252: what is nothing but that, or cannot be told apart safely, stays as it is', () => {
		const same = ['cd /a/b', 'cd "/a folder"', 'cd x || y', 'cd x & y', 'cd', 'cd x && ', 'A=1', 'A=1 && b', 'A=$(date) node x', 'cd $(git root) && y', 'cd `pwd` && y', 'cdx && y', 'cd "x && y', 'echo cd x && y', 'cd x > log && y', '(cd x && y)', ''];
		assert.deepStrictEqual(same.map(commandInShort), same.map(x => x.trim()));
	});
});
