/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, checkWorkflowGraph } from '../../common/workflowAiCanvas.js';
import { checkLinkCondition, expressionSyntaxProblem, goOnConditionToAlways, linkConditionRunError, nameKey } from '../../common/workflowLinkCondition.js';

/*
 * CI-174 (ANYAG-0773): a link condition written as a plain word ("Proceed") made the run stop with
 * "NameError: name 'Proceed' is not defined". "Go on" words are stored as "always" by anyagent_edit_workflow; other
 * conditions a run cannot work out are warned about (bad_condition); a run error gets one plain sentence first.
 */

type Json = Record<string, unknown>;

const node = (id: string, label: string, type = 'round-rect', extra: Json = {}): Json => ({ id, label, type, x: 0, y: 0, width: 240, height: 80, ...extra });
const card = (id: string, type: string, extra: Json = {}): Json => ({ pipeline: [{ id: `s_${id}`, type: 'component', label: id, component: { id: `c_${id}`, type, label: id, ...extra } }] });
const keys = (...names: string[]) => new Set(names.map(nameKey));

suite('CI-174 link conditions a run cannot work out', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('"go on" words become always (any case, trailing dot); run keywords, real checks and known variables stay', () => {
		for (const w of ['Proceed', 'proceed', 'NEXT', 'Done', 'Okay', 'next step.', 'Go on', 'Completed!']) {
			assert.strictEqual(goOnConditionToAlways(w), 'always', w);
		}
		// the run keywords already pass on every run: kept as written
		for (const w of ['always', 'Yes', 'OK', 'Success', 'Continue', '', 'status == "Pass"', 'approved', 'review', 'No', 'fail']) {
			assert.strictEqual(goOnConditionToAlways(w), undefined, w);
		}
		// a card publishing {done} makes "done" a real check
		assert.strictEqual(goOnConditionToAlways('done', keys('done')), undefined);
	});

	test('checkLinkCondition: bare unknown names and non-expressions are problems; real expressions are fine', () => {
		const known = keys('status', 'review_result', 'i', 'approved');
		const fine = ['', 'always', 'Yes', 'no', 'fail', 'status == "Pass"', 'status != \'Fail\'', 'i >= 3', 'approved', '@approved', 'True',
			'not approved', 'status is not None', 'len(items) > 0', 'x in [1, 2]', 'result[\'ok\'] == True', 'a and (b or c)', '-1 < i', 'f"{a}" == "b"', 'i < 3 if a else i < 5'];
		for (const c of fine) {
			assert.strictEqual(checkLinkCondition(c, known), undefined, c);
		}
		assert.deepStrictEqual(checkLinkCondition('Proceed', known), { kind: 'unknown_name', reason: '"Proceed" is not a variable of this workflow' });
		assert.strictEqual(checkLinkCondition('review', known)?.kind, 'unknown_name');
		const bad = ['Proceed to review', 'if approved', 'status = "Pass"', 'status == "Pass', '(i > 3', 'i > 3)', 'status ==', 'and i', 'all good?'];
		for (const c of bad) {
			assert.strictEqual(checkLinkCondition(c, known)?.kind, 'not_an_expression', c);
		}
		assert.match(expressionSyntaxProblem('Proceed to review'), /two words in a row/);
		assert.match(expressionSyntaxProblem('status = 1'), /use ==/);
	});

	test('anyagent_edit_workflow stores "Proceed" as always and reports it; other bad conditions warn', () => {
		const base = { nodes: [node('s', 'Start', 'circle'), node('a', 'Do it', 'round-rect', card('do', 'python', { pythonCode: 'status = "Pass"', outputVariableName: 'status' })), node('e', 'End', 'circle')], links: [] };
		const r = applyWorkflowEdits(base, [
			{ op: 'add_link', id: 'l1', from: 's', to: 'a', condition: 'Proceed' },
			{ op: 'add_link', id: 'l2', from: 'a', to: 'e', condition: 'review' }
		], { newId: p => `${p}_x` });
		assert.ok(r.ok, r.error);
		const links = r.data!.links;
		assert.strictEqual(links.find(l => l.id === 'l1')!.label, 'always');
		assert.strictEqual(links.find(l => l.id === 'l1')!.condition, 'always');
		assert.strictEqual(links.find(l => l.id === 'l2')!.label, 'review');
		assert.deepStrictEqual(r.conditionsFixed, [{ link: 'l1', was: 'Proceed', now: 'always' }]);
		assert.ok(r.done.some(d => d.includes('"Proceed" stored as "always"')));
		const warn = checkWorkflowGraph(r.data).filter(w => w.problem === 'bad_condition');
		assert.strictEqual(warn.length, 1);
		assert.strictEqual(warn[0].link, 'l2');
		assert.match(warn[0].message, /This link's condition "review" is not a check the app can work out\. Use always, or a check like status == "Pass"\./);
		// a check over the card's variable is fine
		const ok = applyWorkflowEdits(r.data, [{ op: 'set_link_condition', link: 'l2', condition: 'status == "Pass"' }]);
		assert.ok(ok.ok, ok.error);
		assert.strictEqual(ok.conditionsFixed, undefined);
		assert.strictEqual(checkWorkflowGraph(ok.data).filter(w => w.problem === 'bad_condition').length, 0);
	});

	test('links this call did not write are not changed (a person\'s "Yes" stays); a node variable counts as known', () => {
		const base = { nodes: [node('s', 'Start', 'circle'), node('a', 'A', 'round-rect', { outputVariables: [{ name: 'go_on', initialValue: 'True' }] }), node('e', 'End', 'circle')], links: [{ id: 'l1', from: 's', to: 'a', label: 'Yes' }] };
		const r = applyWorkflowEdits(base, [{ op: 'add_link', id: 'l2', from: 'a', to: 'e', condition: 'go_on' }]);
		assert.ok(r.ok, r.error);
		assert.strictEqual(r.data!.links.find(l => l.id === 'l1')!.label, 'Yes');
		assert.strictEqual(r.conditionsFixed, undefined);
		assert.strictEqual(checkWorkflowGraph(r.data).filter(w => w.problem === 'bad_condition').length, 0);
	});

	test('run error: plain sentence first, original error kept', () => {
		const raw = 'Condition error on branch from \'Start\': NameError: name \'Proceed\' is not defined';
		const msg = linkConditionRunError('Proceed', raw);
		assert.ok(msg.startsWith('This link\'s condition "Proceed" is not a check the app can work out. Use always, or a check like status == "Pass".'));
		assert.ok(msg.endsWith(`Original error: ${raw}`));
	});
});
