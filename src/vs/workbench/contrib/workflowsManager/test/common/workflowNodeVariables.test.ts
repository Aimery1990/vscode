/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { assignedNamesInCode, isCopyOfCardCode, nodeVariableSkipReason, nodeVariablesToApplyAfterCards, variablesSetByCards } from '../../common/workflowNodeVariables.js';

const py = (expression: string, targetVariable?: string) => ({ type: 'call_function', functionName: 'PYTHON', expression, targetVariable });
const names = (vs: { name: string }[]) => vs.map(v => v.name);

suite('CI-157 node variable operations run after the cards', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a node without cards: every variable is applied (unchanged behaviour)', () => {
		const vars = [{ name: 'counter', initialValue: '0', expression: '+= 1' }, { name: 'plain', initialValue: '1' }];
		assert.deepStrictEqual(names(nodeVariablesToApplyAfterCards(undefined, vars)), ['counter', 'plain']);
		assert.deepStrictEqual(names(nodeVariablesToApplyAfterCards([], vars)), ['counter', 'plain']);
	});

	test('a loop node with cards: the counter operation (+= 1) no card performs is applied', () => {
		const pipeline = [py(`wait_val = __import__('time').sleep(0.2) or counter`, 'wait_val'), { type: 'component', component: { outputVariableName: 'made_ticket' } }];
		const vars = [{ name: 'counter', initialValue: '0', expression: '+= 1' }];
		assert.deepStrictEqual(names(nodeVariablesToApplyAfterCards(pipeline, vars)), ['counter']);
		assert.strictEqual(nodeVariableSkipReason(pipeline, vars[0]), undefined);
	});

	test('the add_loop counter on a loop node with a Create Tickets card is applied', () => {
		const pipeline = [{ type: 'component', component: { type: 'create_tickets' } }];
		assert.deepStrictEqual(names(nodeVariablesToApplyAfterCards(pipeline, [{ name: 'attempt', initialValue: '0', expression: '+= 1' }])), ['attempt']);
	});

	test('the node\'s copies of card code (Python sync, "Sync to node") are not applied a second time', () => {
		const pipeline = [py('counter += 1', 'counter'), py('total = counter * 2'), py('a, b = 1, 2'), py('for i in range(3):\n    acc = i')];
		const vars = [
			{ name: 'counter', expression: 'counter += 1' },
			{ name: 'total', expression: 'total = counter * 2' },
			{ name: 'a', expression: 'a, b = 1, 2' },
			{ name: 'acc', expression: 'for i in range(3):\n    acc = i' }
		];
		assert.deepStrictEqual(nodeVariablesToApplyAfterCards(pipeline, vars), []);
		for (const v of vars) {
			assert.strictEqual(isCopyOfCardCode(pipeline, v), true, v.name);
			assert.strictEqual(nodeVariableSkipReason(pipeline, v), undefined, `no warning for the copy of ${v.name}`);
		}
	});

	test('an operation on a variable a card already sets is skipped, with a plain reason for the editor and the run log', () => {
		const pipeline = [py('counter = counter + 1', 'counter')];
		const v = { name: 'counter', initialValue: '0', expression: '+= 1' };
		assert.deepStrictEqual(nodeVariablesToApplyAfterCards(pipeline, [v]), []);
		assert.strictEqual(nodeVariableSkipReason(pipeline, v), 'A card on this node already sets counter, so this operation does not run after the cards (it would apply twice). Change counter in the card instead.');
	});

	test('variables without an operation on a node with cards are only read back', () => {
		assert.deepStrictEqual(nodeVariablesToApplyAfterCards([py('x = 1', 'x')], [{ name: 'shown', initialValue: '5' }]), []);
	});

	test('names Python code assigns', () => {
		assert.deepStrictEqual(assignedNamesInCode('x = 1\ny += 2\n  z //= 3\na, b = f()\nif x == 1:\n    pass'), ['x', 'y', 'z', 'a', 'b']);
		assert.deepStrictEqual(assignedNamesInCode('print(x == 1)'), []);
		assert.deepStrictEqual([...variablesSetByCards([py('p = 1', 'q'), { type: 'component', component: { outputVariableName: '@out' } }])].sort(), ['out', 'p', 'q']);
	});
});
