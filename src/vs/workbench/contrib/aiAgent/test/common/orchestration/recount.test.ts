/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { LookList } from '../../../common/orchestration/oneAiText.js';
import { chooseText, readChosen, readRecount } from '../../../common/orchestration/recount.js';

suite('AI-125: a case is worked out anew', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const ASKED = '1 公斤的包裹按价格表算：前半公斤 8.90 欧，之后每半公斤加 0.90 欧。';
	const cases = [{ id: '1.1', point: '价格按价格表算', text: '1 公斤的包裹，报价是 8.90 欧' }, { id: '1.2', point: '价格按价格表算', text: '2 公斤的包裹，报价是 11.60 欧' }];
	const other = (more = {}) => ({ case: '1.1', is: 'other', words: '前半公斤 8.90 欧，之后每半公斤加 0.90 欧', steps: '8.90 + 0.90 = 9.80', text: '1.1 1 公斤的包裹，报价是 9.80 欧', ...more });
	const read = (...all: object[]) => readRecount(JSON.stringify({ cases: all }), cases, [ASKED])?.map(r => [r.id, r.text]);

	test('only what comes to another result, for the same example, with words that stand there', () => {
		assert.deepStrictEqual(read(other(), { case: '1.2', is: 'holds' }), [['1.1', '1 公斤的包裹，报价是 9.80 欧']]);
		assert.deepStrictEqual(readRecount(JSON.stringify({ cases: [other({ words: '价格表' + '里没有的话' })] }), cases, [ASKED])?.map(r => [r.id, r.words]), [['1.1', '']]);
		assert.deepStrictEqual(read(other({ text: '1.1 (for the point: 价格按价格表算)\n   1 公斤的包裹，报价是 9.80 欧' })), [['1.1', '1 公斤的包裹，报价是 9.80 欧']]);
		assert.deepStrictEqual(read(other({ text: '1 公斤的包裹有价格' })), []);
		assert.deepStrictEqual(read(other({ is: 'open' }), other({ case: '9.9' })), []);
		assert.strictEqual(readRecount('I think 9.80.', cases, [ASKED]), undefined);
	});

	test('the second one sees both without knowing which is which', () => {
		const now = [{ id: '1.1', text: '1 公斤的包裹，报价是 9.80 欧', words: '', steps: '' }, { id: '1.2', text: '2 公斤的包裹，报价是 10.70 欧', words: '', steps: '' }];
		assert.strictEqual(chooseText(cases, now), 'THE EXAMPLES\n1.1 (for the point: 价格按价格表算)\n   A: 1 公斤的包裹，报价是 8.90 欧\n   B: 1 公斤的包裹，报价是 9.80 欧\n1.2 (for the point: 价格按价格表算)\n   A: 2 公斤的包裹，报价是 10.70 欧\n   B: 2 公斤的包裹，报价是 11.60 欧');
		const chosen = (a: string, b: string) => readChosen(JSON.stringify({ cases: [{ case: '1.1', is: a }, { case: '1.2', is: b }] }), cases, now)?.map(n => n.id);
		assert.deepStrictEqual([chosen('B', 'A'), chosen('A', 'B'), chosen('none', 'none')], [['1.1', '1.2'], [], []]);
	});

	test('the case gets a number of its own', () => {
		const list = new LookList();
		list.add({ points: [{ from: 'request', point: 'The price', cases: ['It costs 8.90', 'It has a sign'] }] }, []);
		assert.deepStrictEqual([list.correct('1.1', 'It costs 9.80'), list.ids(), list.caseOf('1.3')?.case.text, list.correct('1.1', 'x')], ['1.3', ['1.3', '1.2'], 'It costs 9.80', undefined]);
	});
});
