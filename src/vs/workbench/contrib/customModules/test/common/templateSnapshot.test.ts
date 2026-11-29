/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import {
	applyTemplateDecisions, describeTemplateStep, isLegacyComponent, planTemplateBatch, snapshotAfterUpdate, structuralFields, TemplateStepDecision, templateUpdateSteps,
	computeTemplateChangeState, createTemplateSnapshot, describeTemplateDiffEntry, diffTemplateFields, filterRunValues, hashTemplateFields,
	isSnapshotTicketType, matchTemplateFields, moduleFromSnapshot, normalizeTemplateFields, parseTicketValues, planTemplateUpdate,
	replaceTicketValues, stableStringify, templateChangedMessage
} from '../../common/templateSnapshot.js';

const OLD_CODE = 'OUTPUT = "PASS"\n';
const NEW_CODE = 'OUTPUT = "PASS" if True else "FAIL"\n';

function template(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'ci83-case', name: 'CI83 Case', color: '#06b6d4', updatedAt: 1000, fields, ...extra };
}

function oldFields(): ICustomField[] {
	return [
		{ id: 'title', label: 'Title', type: 'text' },
		{ id: 'notes', label: 'Notes', type: 'textarea', defaultContent: 'note default' },
		{ id: 'amount', label: 'Amount', type: 'number' },
		{ id: 'check_code', label: 'Check Code', type: 'python', pythonCode: OLD_CODE, pythonPath: '' },
		{ id: 'prompt', label: 'Ask', type: 'prompt', defaultContent: 'old system', targetModel: 'm1' },
		{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'], defaultContent: 'Fail' }
	];
}

suite('templateSnapshot (CI-83)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('snapshot creation: fields normalized, run state dropped, ids filled, meta kept', () => {
		const t = template([
			{ id: 'a', label: 'A', type: 'text', lastExecutionLog: 'x', checkLastResult: { passed: true, actual: '', expected: '' } } as ICustomField,
			{ label: 'Second One', type: 'result' } as unknown as ICustomField,
			{ id: 'a', label: 'Dup', type: 'text' }
		]);
		const snap = createTemplateSnapshot(t, 'created', new Date('2026-11-29T10:00:00Z'));
		assert.strictEqual(snap.templateId, 'ci83-case');
		assert.strictEqual(snap.templateName, 'CI83 Case');
		assert.strictEqual(snap.templateUpdatedAt, 1000);
		assert.strictEqual(snap.source, 'created');
		assert.strictEqual(snap.takenAt, '2026-11-29T10:00:00.000Z');
		assert.deepStrictEqual(snap.fields.map(f => f.id), ['a', 'second_one', 'dup']);
		assert.strictEqual(snap.fields[1].type, 'output', 'legacy type renamed');
		assert.strictEqual(Reflect.has(snap.fields[0], 'lastExecutionLog'), false);
		assert.strictEqual(Reflect.has(snap.fields[0], 'checkLastResult'), false);
		assert.strictEqual(snap.hash, hashTemplateFields(snap.fields));
		assert.strictEqual(Reflect.get(t.fields![0], 'lastExecutionLog'), 'x', 'the template is not modified');
	});

	test('hash: key order and run state do not matter, a setting does', () => {
		const a = normalizeTemplateFields(template([{ id: 'x', label: 'X', type: 'text', defaultContent: '1' }]));
		const b = normalizeTemplateFields({ fields: [{ defaultContent: '1', type: 'text', label: 'X', id: 'x', lastExecutedAt: 5 }] });
		const c = normalizeTemplateFields(template([{ id: 'x', label: 'X', type: 'text', defaultContent: '2' }]));
		assert.strictEqual(hashTemplateFields(a), hashTemplateFields(b));
		assert.notStrictEqual(hashTemplateFields(a), hashTemplateFields(c));
		assert.strictEqual(stableStringify({ b: 1, a: [1, { d: 2, c: undefined }] }), '{"a":[1,{"d":2}],"b":1}');
	});

	test('snapshot ticket types: templates only', () => {
		assert.ok(isSnapshotTicketType('test-case'));
		for (const t of ['freestyle', 'Free Style', 'workflow', 'sub_workflow', 'agent', 'workspace', 'folder', '', undefined]) {
			assert.strictEqual(isSnapshotTicketType(t), false, String(t));
		}
	});

	test('diff: added, removed, renamed by id, moved, setting changed', () => {
		const next: ICustomField[] = [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'check_code', label: 'Check Code', type: 'python', pythonCode: NEW_CODE, pythonPath: '' },
			{ id: 'notes', label: 'Remarks', type: 'textarea', defaultContent: 'note default' },
			{ id: 'prompt', label: 'Ask', type: 'prompt', defaultContent: 'old system', targetModel: 'm1' },
			{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'], defaultContent: 'Fail' },
			{ id: 'owner', label: 'Owner', type: 'text' }
		];
		const diff = diffTemplateFields(oldFields(), next);
		assert.deepStrictEqual(diff.map(describeTemplateDiffEntry), [
			'Moved "Check Code"',
			'Changed "Check Code": Python code',
			'Renamed "Notes" → "Remarks"',
			'Added "Owner" (text)',
			'Removed "Amount" (number)'
		]);
		assert.deepStrictEqual(diffTemplateFields(oldFields(), oldFields()), []);
	});

	test('diff: rename matched by previousLabels when the id changed too', () => {
		const next: ICustomField[] = [
			...oldFields().filter(f => f.id !== 'notes'),
			{ id: 'remarks_new', label: 'Remarks', type: 'textarea', defaultContent: 'note default', previousLabels: ['Notes'] } as ICustomField
		];
		const m = matchTemplateFields(oldFields(), next);
		assert.strictEqual(m.added.length, 0);
		assert.strictEqual(m.removed.length, 0);
		const diff = diffTemplateFields(oldFields(), next).map(describeTemplateDiffEntry);
		assert.ok(diff.includes('Renamed "Notes" → "Remarks"'), diff.join('\n'));
		assert.ok(diff.some(l => l.startsWith('Moved "Remarks"')), diff.join('\n'));
		assert.ok(!diff.some(l => l.startsWith('Changed "Remarks"')), 'id / previousLabels are identity, not settings');
	});

	test('update mapping: rename moves the value, untouched setting takes the new default, edited setting is kept', () => {
		const next: ICustomField[] = [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'notes', label: 'Remarks', type: 'textarea', defaultContent: 'note default' },
			{ id: 'check_code', label: 'Check Code', type: 'python', pythonCode: NEW_CODE, pythonPath: '' },
			{ id: 'prompt', label: 'Ask', type: 'prompt', defaultContent: 'new system', targetModel: 'm2' },
			{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'], defaultContent: 'Pass' }
		];
		const values = {
			'Notes': 'my note',
			'Amount': '42',
			'Check Code': JSON.stringify({ pythonPath: '', pythonEnvMode: 'existing', code: OLD_CODE, output: 'PASS' }),
			'Ask': JSON.stringify({ preInjectedPrompt: 'my own system', targetModel: 'm1', userPrompt: 'q', output: '' }),
			'Result': 'Fail',
			'Extra': 'kept as is'
		};
		const plan = planTemplateUpdate(values, oldFields(), next);
		assert.deepStrictEqual(Object.keys(plan.values), ['Remarks', 'Check Code', 'Ask', 'Result', 'Extra']);
		assert.strictEqual(plan.values['Remarks'], 'my note');
		const code = JSON.parse(plan.values['Check Code']);
		assert.strictEqual(code.code, NEW_CODE, 'untouched code takes the new template code');
		assert.strictEqual(code.output, 'PASS', 'run results stay');
		const ask = JSON.parse(plan.values['Ask']);
		assert.strictEqual(ask.preInjectedPrompt, 'my own system', 'edited prompt is kept');
		assert.strictEqual(ask.targetModel, 'm2', 'untouched model takes the new default');
		assert.strictEqual(plan.values['Result'], 'Pass', 'a value equal to the old default takes the new default');
		assert.strictEqual(plan.values['Extra'], 'kept as is');
		assert.deepStrictEqual(plan.renamed, [{ from: 'Notes', to: 'Remarks' }]);
		assert.deepStrictEqual(plan.removed, [{ label: 'Amount', id: 'amount', type: 'number', value: '42' }]);
		assert.deepStrictEqual(plan.keptSettings, [{ label: 'Ask', setting: 'defaultContent' }]);
		assert.deepStrictEqual(plan.updatedSettings.map(s => `${s.label}:${s.setting}`).sort(), ['Ask:targetModel', 'Check Code:pythonCode', 'Result:defaultContent']);
	});

	test('update mapping: an edited python code is kept and reported', () => {
		const next = oldFields().map(f => f.id === 'check_code' ? { ...f, pythonCode: NEW_CODE } : f);
		const values = { 'Check Code': JSON.stringify({ code: 'print("mine")', pythonPath: '' }) };
		const plan = planTemplateUpdate(values, oldFields(), next);
		assert.strictEqual(JSON.parse(plan.values['Check Code']).code, 'print("mine")');
		assert.deepStrictEqual(plan.keptSettings, [{ label: 'Check Code', setting: 'pythonCode' }]);
		assert.deepStrictEqual(plan.updatedSettings, []);
	});

	test('removed values are not injected into runs', () => {
		const fields = normalizeTemplateFields(template(oldFields().filter(f => f.id !== 'amount')));
		const values = { 'Notes': 'n', 'Amount': '42', 'Extra': 'x' };
		assert.deepStrictEqual(filterRunValues(values, fields, [{ label: 'Amount' }]), { 'Notes': 'n', 'Extra': 'x' });
		assert.deepStrictEqual(filterRunValues(values, fields, []), values, 'no archive: unchanged');
		assert.deepStrictEqual(filterRunValues(values, fields, [{ label: 'Notes' }]), values, 'a component of the structure keeps its value');
	});

	test('ticket.md values: parse and replace keep the other lines', () => {
		const md = '# T\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: .agents/entity_type/x.yaml\n- **Self Defined Data Value**:\n  - **Notes**: a\n  - **Amount**: 4\n\n- **Status**: Todo\n';
		assert.deepStrictEqual(parseTicketValues(md), { Notes: 'a', Amount: '4' });
		const out = replaceTicketValues(md, { Remarks: 'a' });
		assert.strictEqual(out, '# T\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: .agents/entity_type/x.yaml\n- **Self Defined Data Value**:\n  - **Remarks**: a\n\n- **Status**: Todo\n');
		assert.ok(replaceTicketValues(md, {}).includes('- **Self Defined Data Value**: None\n\n- **Status**: Todo'));
	});

	test('change state: notice, ignore, deleted template, module from snapshot', () => {
		const snap = createTemplateSnapshot(template(oldFields()), 'created');
		assert.strictEqual(computeTemplateChangeState(snap, template(oldFields())).changed, false);
		const changedTpl = template(oldFields().filter(f => f.id !== 'amount'), { name: 'Test Case' });
		const state = computeTemplateChangeState(snap, changedTpl);
		assert.strictEqual(state.showNotice, true);
		assert.deepStrictEqual(state.diff.map(describeTemplateDiffEntry), ['Removed "Amount" (number)']);
		assert.strictEqual(computeTemplateChangeState({ ...snap, ignoredHash: state.liveHash }, changedTpl).showNotice, false, 'ignored');
		const deleted = computeTemplateChangeState(snap, undefined);
		assert.strictEqual(deleted.changed, false);
		assert.strictEqual(deleted.showNotice, false);
		const mod = moduleFromSnapshot(snap, changedTpl);
		assert.strictEqual(mod.name, 'Test Case');
		assert.deepStrictEqual(mod.fields.map(f => f.id), snap.fields.map(f => f.id), 'structure comes from the snapshot');
		assert.strictEqual(moduleFromSnapshot(snap, undefined).fields.length, snap.fields.length);
		assert.strictEqual(templateChangedMessage('Test Case'), 'Template "Test Case" has been updated.');
	});

	function nextFields(): ICustomField[] {
		return [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'notes', label: 'Remarks', type: 'textarea', defaultContent: 'note default' },
			{ id: 'check_code', label: 'Check Code', type: 'python', pythonCode: NEW_CODE, pythonPath: '' },
			{ id: 'owner', label: 'Owner', type: 'text' },
			{ id: 'prompt', label: 'Ask', type: 'prompt', defaultContent: 'old system', targetModel: 'm1' },
			{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'], defaultContent: 'Fail' }
		];
	}

	test('steps: new, modified (renamed / changed), deleted; moves alone are no step', () => {
		const steps = templateUpdateSteps(oldFields(), nextFields());
		assert.deepStrictEqual(steps.map(describeTemplateStep), [
			'Modified "Remarks" (renamed from "Notes")',
			'Modified "Check Code"',
			'New component "Owner"',
			'Deleted component "Amount"'
		]);
		assert.deepStrictEqual(steps.map(s => s.key), ['modified:notes', 'modified:check_code', 'added:owner', 'deleted:amount']);
	});

	test('decisions: apply / skip per component; deleted: hide archives, legacy keeps a read-only card', () => {
		const values = { 'Notes': 'my note', 'Amount': '42', 'Check Code': JSON.stringify({ code: OLD_CODE }) };
		const all = (deleted: TemplateStepDecision) => new Map<string, TemplateStepDecision>([['modified:notes', 'apply'], ['modified:check_code', 'apply'], ['added:owner', 'apply'], ['deleted:amount', deleted]]);
		const hidden = applyTemplateDecisions(values, oldFields(), nextFields(), all('hide'));
		assert.deepStrictEqual(hidden.fields.map(f => f.id), nextFields().map(f => f.id));
		assert.deepStrictEqual(hidden.removed, [{ label: 'Amount', id: 'amount', type: 'number', value: '42' }]);
		assert.strictEqual(hidden.values['Amount'], undefined);
		assert.strictEqual(hidden.values['Remarks'], 'my note');
		const snap = snapshotAfterUpdate(createTemplateSnapshot(template(oldFields()), 'created'), template(nextFields()), hidden.fields);
		assert.strictEqual(snap.hash, hashTemplateFields(normalizeTemplateFields(template(nextFields()))), 'fully applied: up to date');

		const legacy = applyTemplateDecisions(values, oldFields(), nextFields(), all('legacy'));
		const amount = legacy.fields.find(f => f.id === 'amount')!;
		assert.ok(isLegacyComponent(amount));
		assert.strictEqual(legacy.fields.indexOf(amount), legacy.fields.findIndex(f => f.id === 'notes') + 1, 'stays after the component before it (Notes)');
		assert.strictEqual(legacy.values['Amount'], '42', 'Legacy keeps its value');
		assert.deepStrictEqual(legacy.removed, []);
		assert.deepStrictEqual(structuralFields(legacy.fields).map(f => f.id), nextFields().map(f => f.id));
		const legacySnap = snapshotAfterUpdate(snap, template(nextFields()), legacy.fields);
		assert.strictEqual(computeTemplateChangeState(legacySnap, template(nextFields())).showNotice, false, 'Legacy cards do not keep the notice');
		assert.deepStrictEqual(Object.keys(filterRunValues(legacy.values, legacy.fields, [])), ['Remarks', 'Check Code'], 'Legacy values are not injected');
		assert.strictEqual(moduleFromSnapshot(legacySnap, undefined).fields.some(isLegacyComponent), false, 'runs never see Legacy cards');
		assert.strictEqual(moduleFromSnapshot(legacySnap, undefined, true).fields.some(isLegacyComponent), true, 'the ticket page shows them');

		const partial = applyTemplateDecisions(values, oldFields(), nextFields(), new Map([['modified:notes', 'apply'], ['modified:check_code', 'skip'], ['added:owner', 'skip']]));
		assert.strictEqual(partial.fields.find(f => f.id === 'check_code')!.pythonCode, OLD_CODE, 'skipped: old version kept');
		assert.strictEqual(partial.fields.some(f => f.id === 'owner'), false, 'skipped new component left out');
		assert.ok(partial.fields.some(f => f.id === 'amount' && !isLegacyComponent(f)), 'skipped deletion keeps the component');
		assert.strictEqual(JSON.parse(partial.values['Check Code']).code, OLD_CODE);
		assert.deepStrictEqual(partial.skipped.map(s => s.key), ['modified:check_code', 'added:owner', 'deleted:amount']);
		const partialSnap = snapshotAfterUpdate(snap, template(nextFields()), partial.fields);
		const after = computeTemplateChangeState(partialSnap, template(nextFields()));
		assert.strictEqual(after.showNotice, true, 'skipped components keep the ticket marked');
		assert.deepStrictEqual(templateUpdateSteps(partialSnap.fields, nextFields()).map(s => s.key), ['modified:check_code', 'added:owner', 'deleted:amount'], 'only the skipped steps remain');
	});

	test('batch: union of steps; a ticket with another old version of a component is incompatible', () => {
		const mid = oldFields().map(f => f.id === 'check_code' ? { ...f, pythonCode: 'print("v2")' } : f);
		const plan = planTemplateBatch([oldFields(), oldFields(), mid, oldFields().filter(f => f.id !== 'amount')], nextFields());
		assert.deepStrictEqual(plan.steps.map(s => s.key), ['modified:notes', 'modified:check_code', 'added:owner', 'deleted:amount']);
		assert.deepStrictEqual(plan.incompatible, [2]);
		assert.strictEqual(plan.steps[1].oldField!.pythonCode, OLD_CODE, 'the version most tickets have');
		assert.deepStrictEqual(plan.perTicket[3].map(s => s.key), ['modified:notes', 'modified:check_code', 'added:owner'], 'a ticket without the deletion: that decision does not apply to it');
	});
});
