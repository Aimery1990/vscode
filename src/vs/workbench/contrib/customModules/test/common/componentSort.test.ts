/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BASE_COMPONENT_PALETTE } from '../../common/componentPalette.js';
import { buildAiBasePrimitives, buildPrimitivesCatalog, getNodeComponentPalette } from '../../common/componentRegistry.js';
import { compareComponentLabels, sortByComponentLabel } from '../../common/componentSort.js';
import { getMarketComponents } from '../../../market/common/marketCatalog.js';

function assertAlphabetical(labels: readonly string[], what: string): void {
	for (let i = 1; i < labels.length; i++) {
		assert.ok(compareComponentLabels(labels[i - 1], labels[i]) <= 0, `${what}: "${labels[i - 1]}" before "${labels[i]}"`);
	}
}

suite('componentSort (UI-72)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('compares case-insensitively, letter by letter, on the full label', () => {
		assert.strictEqual(compareComponentLabels('apple', 'Apple'), 0);
		assert.ok(compareComponentLabels('AI Prompt', 'Audio / TTS') < 0);
		assert.ok(compareComponentLabels('Call Sub-Workflow', 'Check (Assert)') < 0);
		assert.ok(compareComponentLabels('Data Table', 'Display') < 0);
		assert.ok(compareComponentLabels('Get Outputs', 'Get Ticket') < 0);
		assert.ok(compareComponentLabels('Get Ticket', 'Get Tickets') < 0);
		assert.ok(compareComponentLabels('zeta', 'Alpha') > 0);
		assert.ok(compareComponentLabels('AI Prompt (Model / Agent)', 'AI Prompt') > 0);
	});

	test('sortByComponentLabel returns a sorted copy and keeps equal labels in order', () => {
		const input = [{ n: 'shell', k: 1 }, { n: 'Browser', k: 2 }, { n: 'ai prompt', k: 3 }, { n: 'BROWSER', k: 4 }];
		const sorted = sortByComponentLabel(input, i => i.n);
		assert.deepStrictEqual(sorted.map(i => i.k), [3, 2, 4, 1]);
		assert.deepStrictEqual(input.map(i => i.k), [1, 2, 3, 4]);
	});

	test('the designer / Freestyle toolbox is alphabetical by its label', () => {
		const labels = BASE_COMPONENT_PALETTE.map(i => i.label);
		assertAlphabetical(labels, 'toolbox');
		assert.deepStrictEqual(labels.slice(0, 4), ['Action Buttons (Approval Gate)', 'AI Prompt (Model / Agent)', 'Attachment (Files)', 'Audio / TTS (Text-to-Speech)']);
	});

	test('the workflow Node Components palette is alphabetical by its label', () => {
		const labels = getNodeComponentPalette().map(i => i.label);
		assertAlphabetical(labels, 'node palette');
		assert.deepStrictEqual(labels.slice(0, 4), ['AI Prompt', 'Approval Buttons', 'Audio / TTS', 'Browser']);
		assert.ok(labels.indexOf('Shell') < labels.indexOf('SSH Terminal'));
	});

	test('the Market Components and the AI catalogs are alphabetical by their label', () => {
		assertAlphabetical(getMarketComponents().map(e => e.name), 'market');
		assertAlphabetical(buildPrimitivesCatalog().map(e => e.label), 'primitives catalog');
		assertAlphabetical(buildAiBasePrimitives().map(e => e.label), 'base primitives');
	});
});
