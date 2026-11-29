/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import {
	OTHER_TICKETS_NOT_CHECKED, describeRenameReferences, duplicateNameNote, findComponentNameReferences, findWorkflowNameReferences,
	keepExistingComponentNames, keptNameNote, keptVariableNote, legacyComponentId, matchSavedComponents
} from '../../common/componentNames.js';

/** The Test Case template of the example: Result, a Check on {result}, Notes, a Python check, an unrelated card. */
function testCaseFields(): ICustomField[] {
	return [
		{ id: 'title', label: 'Title', type: 'text', required: true },
		{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'] },
		{ id: 'result_is_pass', label: 'Result Is Pass', type: 'check', checkValue: '{result}', checkCriteria: { conditions: [{ op: 'equals', value: 'Pass', ignoreCase: true }] } },
		{ id: 'notes', label: 'Notes', type: 'textarea', defaultContent: 'Copied from TICKET_CONTEXT["Result"] after the run.' },
		{ id: 'automated_check', label: 'Automated Check', type: 'python', pythonCode: 'OUTPUT = "PASS" if result == "Pass" else "FAIL"\n' },
		{ id: 'steps', label: 'Test Steps', type: 'textarea', defaultContent: 'Open the page. The results list shows.' }
	];
}

suite('componentNames (CI-82)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('AI edits keep the names of existing components', () => {
		test('a rename of an existing component (same id) is undone, with the note', () => {
			const saved = testCaseFields();
			const next: ICustomField[] = JSON.parse(JSON.stringify(saved));
			next[1].label = 'Outcome';
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.strictEqual(fields[1].id, 'result');
			assert.strictEqual(fields[1].label, 'Result');
			assert.deepStrictEqual(notes, [keptNameNote('Result')]);
			assert.strictEqual(notes[0], 'Component "Result" kept its name: names of existing components can\'t be changed.');
			assert.strictEqual(next[1].label, 'Outcome', 'input is not modified');
		});

		test('the saved output variable is kept: a stored (explicit) one and an automatic one', () => {
			const saved: ICustomField[] = [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'log', label: 'Log Step', type: 'shell', outputVariableName: 'my_log', outputVariableManual: true },
				{ id: 'branch', label: 'Branch List', type: 'shell' }
			];
			const next: ICustomField[] = [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'log', label: 'Run Log', type: 'shell', outputVariableName: 'run_log', outputVariableManual: false },
				{ id: 'branch', label: 'Branch List', type: 'shell', outputVariableName: 'branches', outputVariableManual: true }
			];
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.deepStrictEqual([fields[1].label, fields[1].outputVariableName, fields[1].outputVariableManual], ['Log Step', 'my_log', true]);
			assert.deepStrictEqual([fields[2].label, fields[2].outputVariableName, fields[2].outputVariableManual], ['Branch List', undefined, undefined]);
			assert.deepStrictEqual(notes, [keptNameNote('Log Step'), keptVariableNote('Branch List', 'branch_list')]);
		});

		test('new components (ids not saved) are named freely; other settings of existing ones may change', () => {
			const saved = testCaseFields();
			const next: ICustomField[] = JSON.parse(JSON.stringify(saved));
			next[3].defaultContent = 'Changed text';
			next.push({ id: 'final_score', label: 'Final Score', type: 'number', outputVariableName: 'score', outputVariableManual: true });
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.deepStrictEqual(notes, []);
			assert.strictEqual(fields[3].defaultContent, 'Changed text');
			const added = fields.find(f => f.id === 'final_score');
			assert.deepStrictEqual([added?.label, added?.outputVariableName], ['Final Score', 'score']);
		});

		test('a new component may not take the name of an existing one (values are stored by name)', () => {
			const saved = testCaseFields();
			const next: ICustomField[] = JSON.parse(JSON.stringify(saved));
			next[1].label = 'Outcome'; // kept as "Result"
			next.push({ id: 'result_2', label: 'Result', type: 'text' });
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.strictEqual(fields.filter(f => f.label === 'Result').length, 1);
			assert.ok(!fields.some(f => f.id === 'result_2'));
			assert.deepStrictEqual(notes, [keptNameNote('Result'), duplicateNameNote('Result')]);
		});

		test('removing a component and adding new ones is not a rename', () => {
			const saved = testCaseFields();
			const next = saved.filter(f => f.id !== 'steps').concat([{ id: 'steps_v2', label: 'Steps', type: 'textarea' }]);
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.deepStrictEqual(notes, []);
			assert.ok(fields.some(f => f.id === 'steps_v2' && f.label === 'Steps'));
		});
	});

	suite('matching with the saved structure', () => {
		test('by id (ignoring case), not by label', () => {
			const saved: ICustomField[] = [{ id: 'a', label: 'Alpha', type: 'text' }, { id: 'b', label: 'Beta', type: 'text' }];
			const next: ICustomField[] = [{ id: 'B', label: 'Alpha', type: 'text' }, { id: 'a', label: 'Gamma', type: 'text' }];
			const m = matchSavedComponents(saved, next);
			assert.strictEqual(m.get(next[0]), saved[1]);
			assert.strictEqual(m.get(next[1]), saved[0]);
		});

		test('legacy components saved without an id: by the id the loader derives from the label, or by label', () => {
			const saved = [{ label: 'Due Date', type: 'date' }, { label: 'Owner Name', type: 'text' }] as unknown as ICustomField[];
			assert.strictEqual(legacyComponentId('Due Date'), 'due_date');
			const next: ICustomField[] = [{ id: 'due_date', label: 'Deadline', type: 'date' }, { id: 'x1', label: 'owner_name', type: 'text' }];
			const m = matchSavedComponents(saved, next);
			assert.strictEqual(m.get(next[0]), saved[0]);
			assert.strictEqual(m.get(next[1]), saved[1]);
			const { fields, notes } = keepExistingComponentNames(saved, next);
			assert.deepStrictEqual(fields.map(f => f.label), ['Due Date', 'Owner Name']);
			assert.deepStrictEqual(notes, [keptNameNote('Due Date'), keptNameNote('Owner Name')]);
		});

		test('a component sent without an id is the saved one with its label; an unknown id with a saved label too', () => {
			const saved: ICustomField[] = [{ id: 'notes', label: 'Notes', type: 'textarea' }, { id: 'score', label: 'Score', type: 'number' }];
			const next = [{ label: 'Notes', type: 'textarea' }, { id: 'score_v2', label: 'Score', type: 'number' }, { id: 'n', label: 'New', type: 'text' }] as unknown as ICustomField[];
			const m = matchSavedComponents(saved, next);
			assert.strictEqual(m.get(next[0]), saved[0]);
			assert.strictEqual(m.get(next[1]), saved[1]);
			assert.strictEqual(m.get(next[2]), undefined);
			const { fields } = keepExistingComponentNames(saved, next);
			assert.deepStrictEqual(fields.map(f => f.id), ['notes', 'score', 'n'], 'existing components keep their saved ids');
		});
	});

	suite('references shown before a person renames', () => {
		test('same ticket / template: other cards\' text, Check values, Python code (self and unrelated cards are not listed)', () => {
			const fields = testCaseFields();
			const refs = findComponentNameReferences(fields, 'result', { label: 'Result', variable: 'result' });
			assert.deepStrictEqual(refs.map(r => r.place), ['Result Is Pass (Check)', 'Notes', 'Automated Check (python)']);
			const text = describeRenameReferences('Result', refs, 'ticket');
			assert.strictEqual(text.hasReferences, true);
			assert.strictEqual(text.message, '"Result" is used in 3 places in this ticket: Result Is Pass (Check), Notes, Automated Check (python). Rename anyway?');
			assert.strictEqual(text.detail, OTHER_TICKETS_NOT_CHECKED);
			assert.strictEqual(text.detail, 'Other tickets that use this name are not checked.');
		});

		test('no references: "No references in this ticket." and the rename goes ahead', () => {
			const fields = testCaseFields();
			const refs = findComponentNameReferences(fields, 'steps', { label: 'Test Steps', variable: 'test_steps' });
			assert.deepStrictEqual(refs, []);
			const text = describeRenameReferences('Test Steps', refs, 'ticket');
			assert.deepStrictEqual([text.hasReferences, text.message, text.detail], [false, 'No references in this ticket.', OTHER_TICKETS_NOT_CHECKED]);
			assert.strictEqual(describeRenameReferences('Result', [{ place: 'Notes', count: 2 }], 'template').message, '"Result" is used in 1 place in this template: Notes. Rename anyway?');
		});

		test('the plain variable counts in Python only; a label reference needs {…} or ["…"]', () => {
			const fields: ICustomField[] = [
				{ id: 'notes', label: 'Notes', type: 'textarea', defaultContent: 'result is fine' },
				{ id: 'py', label: 'Py', type: 'python', pythonCode: 'print(result)' },
				{ id: 'p', label: 'Ask', type: 'prompt', defaultUserPrompt: 'Summarize {Result}' }
			];
			const refs = findComponentNameReferences(fields, 'result', { label: 'Result', variable: 'result' });
			assert.deepStrictEqual(refs.map(r => r.place), ['Py (python)', 'Ask (prompt)']);
		});

		test('workflow node: this node\'s other components, other nodes, Python steps and line conditions', () => {
			const nodeComponents: ICustomField[] = [
				{ id: 'fetch', label: 'Fetch', type: 'shell', outputVariableName: 'fetch_out' },
				{ id: 'show', label: 'Show', type: 'display', wfDisplayValue: '{fetch_out}' }
			];
			const workflow = {
				nodes: [
					{ id: 'n1', label: 'Start', pipeline: nodeComponents.map((c, i) => ({ id: `s${i}`, label: c.label, component: c })) },
					{ id: 'n2', label: 'Review', pipeline: [{ label: 'Judge', component: { id: 'judge', label: 'Judge', type: 'check', checkValue: '{fetch_out}' } as ICustomField }, { label: 'Py step', expression: 'x = fetch_out + 1' }] },
					{ id: 'n3', label: 'Other', pipeline: [{ label: 'Unrelated', component: { id: 'u', label: 'Unrelated', type: 'textarea', defaultContent: 'nothing here' } as ICustomField }] }
				],
				links: [
					{ from: 'n1', to: 'n2', condition: 'fetch_out != ""' },
					{ from: 'n2', to: 'n3', condition: 'True' }
				]
			};
			const refs = findWorkflowNameReferences(workflow, 'n1', 'fetch', { label: 'Fetch', variable: 'fetch_out' });
			assert.deepStrictEqual(refs.map(r => r.place), ['Show', 'Review > Judge (Check)', 'Review > Py step (python)', 'Line Start → Review (condition)']);
			assert.strictEqual(describeRenameReferences('Fetch', refs, 'workflow').message, '"Fetch" is used in 4 places in this workflow: Show, Review > Judge (Check), Review > Py step (python), Line Start → Review (condition). Rename anyway?');
		});
	});
});
