/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { casesNamed, pointsSaid, pointsToName, withPoints } from '../../../common/orchestration/saidPoints.js';

suite('UI-246 the points the AI says it works on', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const call = (args: Record<string, unknown>) => ({ id: '1', name: 'write_file', args });

	test('every tool gets a place for them, and no tool ever sees it', () => {
		const [tool] = withPoints([{ name: 'write_file', description: '', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } }]);
		const schema = tool.inputSchema as { properties: object; required: string[] };
		assert.deepStrictEqual([Object.keys(schema.properties), schema.required], [['path', 'for_points', 'new_part'], ['path']]);
		const said = (points: unknown) => pointsSaid(call({ path: 'a', for_points: points }));
		assert.deepStrictEqual([said([2, 5]).call.args, said([2, 5]).points, said('3').points, said(['R4', '2.1', 2]).points, said(null).points], [{ path: 'a' }, [2, 5], [3], [4, 2], []]);
		const { call: sent, part, points } = pointsSaid(call({ path: 'a', step: 3, new_part: ' Change\nthe page ' }));
		assert.deepStrictEqual([sent.args, part, points, pointsSaid(call({ new_part: 5 })).part], [{ path: 'a', step: 3 }, 'Change the page', [], undefined]);
		const plain = call({ path: 'a' });
		assert.deepStrictEqual([pointsSaid(plain).call === plain, pointsSaid(plain).points], [true, []]);
	});

	test('the cases a command of the look is for', () => {
		assert.deepStrictEqual(casesNamed(`echo "case 2.1: $(cat a)"; echo 'case 2.2'; python3 -c "print('Case 11.3', 4.5)"; echo case 2.1`), ['2.1', '2.2', '11.3']);
		assert.deepStrictEqual(casesNamed('npm test -- 3.2'), []);
	});

	test('what the AI reads of them', () => {
		assert.match(pointsToName([{ n: 1, point: 'Make it\nred' }, { n: 3, point: 'Keep b' }]), /1\. Make it red\n3\. Keep b\n[^]*"for_points"/);
	});
});
