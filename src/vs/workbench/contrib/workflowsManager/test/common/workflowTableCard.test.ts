/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, checkWorkflowGraph } from '../../common/workflowAiCanvas.js';

/*
 * AI-17: a run of the builder benchmark put a Data Table card with a list into a node. The tool said "set it as a
 * top-level property" for the list and then did not take that either; the empty card got no warning, and every run
 * stopped at it ("SQLite database path is empty").
 */

type Json = Record<string, unknown>;

const LIST = { tableColumns: [{ name: 'Stage', type: 'TEXT' }], tableRows: [{ Stage: '1' }] };

suite('AI-17 a Data Table card in a workflow node', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const node = (id: string, label: string, type: string, extra: Json = {}): Json => ({ id, label, type, x: 0, y: 0, width: 240, height: 80, ...extra });
	const base = (component?: Json) => ({
		nodes: [node('s', 'Start', 'circle'), node('a', 'Plan', 'round-rect', component ? { pipeline: [{ id: 'p', type: 'component', label: 'Documents', component: { id: 'c', type: 'table', label: 'Documents', tableColumns: [{ name: 'id' }], ...component } }] } : {})],
		links: [{ id: 'l', from: 's', to: 'a', label: 'always' }]
	});
	const add = (more: Json) => applyWorkflowEdits(base(), [{ op: 'add_card', node: 'a', type: 'table', title: 'Documents', ...more }]);
	const warnings = (component: Json) => checkWorkflowGraph(base(component)).filter(w => w.problem === 'missing_setting').map(w => w.message);

	test('its list, its file and its table are refused with what to take instead, not with another place to write them', () => {
		for (const settings of [LIST, { tableDbPath: 'documents.db' }, { tableDbTableName: 'documents' }]) {
			const r = add({ settings });
			assert.strictEqual(r.ok, false);
			assert.match(r.error!, /cannot be set with this tool\. .*only the user chooses the file.*use a Display card/);
			assert.doesNotMatch(r.error!, /top-level/);
		}
	});

	test('without a file and without a query it is warned about: every run stops there', () => {
		const r = add({});
		assert.ok(r.ok, r.error);
		const [warning, ...more] = checkWorkflowGraph(r.data).filter(w => w.problem === 'missing_setting');
		assert.deepStrictEqual([warning?.node, more.length], ['a', 0]);
		assert.match(warning.message, /^Card 'Documents' in node .* has no database file; it fails when it runs\..*remove_card/);
	});

	test('no warning with a file, with a query that needs none, or for a card that is switched off', () => {
		assert.deepStrictEqual([{ tableDbPath: 'a.db' }, { tableDbPath: '{db_file}' }, { tableSqlQuery: 'SELECT 1 AS n' }, { disabled: true }].map(warnings), [[], [], [], []]);
		assert.strictEqual(warnings({ tableDbPath: ' ' }).length, 1);
	});

	test('the settings a table card does take still work', () => {
		const r = add({ settings: { tableSqlQuery: 'SELECT 1 AS n' } });
		assert.ok(r.ok, r.error);
		assert.deepStrictEqual(checkWorkflowGraph(r.data).filter(w => w.problem === 'missing_setting'), []);
	});
});
