/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { getTemplateFields, parseTemplateYaml } from '../../common/templateYaml.js';
import { stringifyYaml } from '../../browser/customModulesService.js';

/** A template written before CI-72: `runOutcome` (UI-38) and `successCriteria` (UI-39) on its fields. */
const LEGACY_YAML = [
	'id: test-case',
	'name: Test Case',
	'fields:',
	'  - id: result',
	'    label: Result',
	'    type: select',
	'    options:',
	'      - Not Run',
	'      - Pass',
	'      - Error',
	'    runOutcome:',
	'      success:',
	'        - Pass',
	'    successCriteria:',
	'      values:',
	'        - Pass',
	'      notJudged:',
	'        - Not Run',
	'  - id: score',
	'    label: Score',
	'    type: number',
	'    successCriteria:',
	'      min: 0',
	'  - id: notes',
	'    label: Notes',
	'    type: textarea',
	'storageScope: global',
].join('\n');

suite('template YAML: legacy successCriteria / runOutcome (CI-72)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('still loads: the fields and their options are intact, the old keys are ignored', () => {
		const parsed = parseTemplateYaml(LEGACY_YAML) as ICustomModule;
		const fields = getTemplateFields(parsed);
		assert.deepStrictEqual(fields.map(f => f.id), ['result', 'score', 'notes']);
		assert.deepStrictEqual(fields[0].options, ['Not Run', 'Pass', 'Error']);
		assert.strictEqual(fields[1].type, 'number');
		// saving and loading again does not fail either
		assert.deepStrictEqual(getTemplateFields(parseTemplateYaml(stringifyYaml(parsed))).map(f => f.id), ['result', 'score', 'notes']);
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
