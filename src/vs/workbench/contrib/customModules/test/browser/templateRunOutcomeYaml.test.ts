/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { getTemplateFields, parseTemplateYaml } from '../../common/templateYaml.js';
import { stringifyYaml } from '../../browser/customModulesService.js';
import { optionRunOutcome } from '../../../workspacesExplorer/common/fieldRunOutcome.js';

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
