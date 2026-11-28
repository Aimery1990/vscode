/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { getTemplateFields, parseTemplateYaml } from '../../common/templateYaml.js';
import { stringifyYaml } from '../../browser/customModulesService.js';
import { optionRunOutcome } from '../../../workspacesExplorer/common/fieldRunOutcome.js';
import { evaluateSuccessCriteria, readSuccessCriteria } from '../../../workspacesExplorer/common/fieldSuccessCriteria.js';

/** The shape a user adds to a template (e.g. ~/.anyagent/entity_type/test-case.yaml), UI-38. */
const TEMPLATE_YAML = [
	'id: test-case',
	'name: Test Case',
	'fields:',
	'  - id: result',
	'    label: Result',
	'    type: select',
	'    options:',
	'      - Not Run',
	'      - Pass',
	'      - Fail',
	'      - Error',
	'      - Inconc',
	'    runOutcome:',
	'      success:',
	'        - Pass',
	'      unsuccessful:',
	'        - Fail',
	'        - Error',
	'        - Inconc',
	'  - id: notes',
	'    label: Notes',
	'    type: textarea',
	'storageScope: global',
].join('\n');

suite('template YAML: select field runOutcome (UI-38)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses the declaration and keeps the following fields', () => {
		const fields = getTemplateFields(parseTemplateYaml(TEMPLATE_YAML));
		assert.deepStrictEqual(fields.map(f => f.id), ['result', 'notes']);
		assert.deepStrictEqual(fields[0].runOutcome, { success: ['Pass'], unsuccessful: ['Fail', 'Error', 'Inconc'] });
		assert.deepStrictEqual(fields[0].options, ['Not Run', 'Pass', 'Fail', 'Error', 'Inconc']);
		assert.strictEqual(optionRunOutcome(fields[0], 'Inconc'), 'unsuccessful');
		assert.strictEqual(optionRunOutcome(fields[0], 'Not Run'), undefined);
	});

	test('round trip: stringify (how templates are saved) then parse gives the same template', () => {
		const parsed = parseTemplateYaml(TEMPLATE_YAML) as ICustomModule;
		const again = parseTemplateYaml(stringifyYaml(parsed));
		assert.deepStrictEqual(again, parsed);
		// one outcome only, and a field without declaration
		const partial = { ...parsed, fields: [{ ...parsed.fields![0], runOutcome: { success: ['Pass'] } }, { id: 'kind', label: 'Kind', type: 'select', options: ['A', 'B'] }] };
		assert.deepStrictEqual(parseTemplateYaml(stringifyYaml(partial)), partial);
	});
});

/** UI-39: the shapes the template editor writes (`successCriteria`), one per supported field kind. */
const CRITERIA_YAML = [
	'id: test-case',
	'name: Test Case',
	'fields:',
	'  - id: result',
	'    label: Result',
	'    type: select',
	'    options:',
	'      - Not Run',
	'      - Pass',
	'      - Fail',
	'      - Error',
	'      - Inconc',
	'    successCriteria:',
	'      values:',
	'        - Pass',
	'      notJudged:',
	'        - Not Run',
	'  - id: log',
	'    label: Log',
	'    type: textarea',
	'    successCriteria:',
	'      conditions:',
	'        - op: like',
	'          value: OK*',
	'          ignoreCase: true',
	'        - op: contains',
	'          value: all passed',
	'          ignoreCase: false',
	'  - id: score',
	'    label: Score',
	'    type: number',
	'    successCriteria:',
	'      min: 0',
	'      minInclusive: true',
	'      max: 100',
	'      maxInclusive: false',
	'  - id: count',
	'    label: Count',
	'    type: number',
	'    successCriteria:',
	'      equals: 3',
	'storageScope: global',
].join('\n');

suite('template YAML: successCriteria (UI-39)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses every shape', () => {
		const fields = getTemplateFields(parseTemplateYaml(CRITERIA_YAML));
		assert.deepStrictEqual(fields.map(f => f.id), ['result', 'log', 'score', 'count']);
		assert.deepStrictEqual(fields[0].successCriteria, { values: ['Pass'], notJudged: ['Not Run'] });
		assert.deepStrictEqual(fields[1].successCriteria, { conditions: [{ op: 'like', value: 'OK*', ignoreCase: true }, { op: 'contains', value: 'all passed', ignoreCase: false }] });
		assert.deepStrictEqual(fields[2].successCriteria, { min: 0, minInclusive: true, max: 100, maxInclusive: false });
		assert.deepStrictEqual(fields[3].successCriteria, { equals: 3 });
		assert.strictEqual(evaluateSuccessCriteria(fields[0], 'Error'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(fields[0], 'Not Run'), undefined);
		assert.strictEqual(evaluateSuccessCriteria(fields[1], 'ok, 3 tests'), 'success');
		assert.strictEqual(evaluateSuccessCriteria(fields[1], 'All Passed'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(fields[2], '100'), 'unsuccessful');
		assert.strictEqual(evaluateSuccessCriteria(fields[3], '3'), 'success');
	});

	test('round trip: stringify then parse gives the same template (incomplete criteria too)', () => {
		const parsed = parseTemplateYaml(CRITERIA_YAML) as ICustomModule;
		assert.deepStrictEqual(parseTemplateYaml(stringifyYaml(parsed)), parsed);
		// what the editor writes right after turning the row on: an empty text condition, an empty range
		const fresh = {
			...parsed, fields: [
				{ id: 'out', label: 'Out', type: 'text', successCriteria: { conditions: [{ op: 'equals', value: '', ignoreCase: true }] } },
				{ id: 'n', label: 'N', type: 'number', successCriteria: {} },
				{ id: 'sel', label: 'Sel', type: 'select', options: ['Option1', 'Option2', 'Option3'], successCriteria: { values: ['Option1'] } },
			]
		};
		const again = parseTemplateYaml(stringifyYaml(fresh)) as ICustomModule;
		assert.deepStrictEqual(again, fresh);
		assert.ok(readSuccessCriteria(again.fields![0]), 'the row stays on');
		assert.ok(readSuccessCriteria(again.fields![1]), 'the row stays on');
	});

	test('the old runOutcome shape is read as success criteria', () => {
		const legacy = getTemplateFields(parseTemplateYaml(TEMPLATE_YAML))[0];
		assert.deepStrictEqual(readSuccessCriteria(legacy), { kind: 'select', values: ['Pass'], notJudged: ['Not Run'] });
	});
});

/** CI-71: "Ignore error" on a runnable card and the Check component, as the designer writes them. */
const CI71_YAML = [
	'id: self-check',
	'name: Self Check',
	'fields:',
	'  - id: checkout_nope',
	'    label: Checkout Nope',
	'    type: git',
	'    gitCommand: checkout',
	'    gitBranch: nope',
	'    ignoreError: true',
	'  - id: check_nope',
	'    label: Check Nope Error',
	'    type: check',
	'    checkValue: "{checkout_nope}"',
	'    checkMode: text',
	'    checkCriteria:',
	'      conditions:',
	'        - op: contains',
	'          value: did not match',
	'          ignoreCase: true',
	'storageScope: global',
].join('\n');

suite('template YAML: ignoreError + Check component (CI-71)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('parses and round-trips', () => {
		const parsed = parseTemplateYaml(CI71_YAML) as ICustomModule;
		const fields = getTemplateFields(parsed);
		assert.strictEqual(fields[0].ignoreError, true);
		assert.strictEqual(fields[1].type, 'check');
		assert.strictEqual(fields[1].checkValue, '{checkout_nope}');
		assert.deepStrictEqual(fields[1].checkCriteria, { conditions: [{ op: 'contains', value: 'did not match', ignoreCase: true }] });
		assert.deepStrictEqual(parseTemplateYaml(stringifyYaml(parsed)), parsed);
		// the Freestyle structure is JSON: same fields
		assert.deepStrictEqual(JSON.parse(JSON.stringify(parsed)), parsed);
	});
});
