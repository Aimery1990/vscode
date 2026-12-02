/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { getComponentDetail } from '../../common/componentDetail.js';
import { documentedOutputs, getAllComponentSpecs } from '../../common/componentRegistry.js';

suite('componentDetail (UI-77)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every component type merges catalog facts and help guide, nothing lost', () => {
		for (const spec of getAllComponentSpecs()) {
			const d = getComponentDetail(spec.type);
			assert.strictEqual(d.type, spec.type);
			assert.strictEqual(d.name, spec.displayName);
			assert.strictEqual(d.icon, spec.icon);
			assert.strictEqual(d.builtIn, true);
			assert.ok(d.category && d.group && d.usableIn.length, `${spec.type}: facts`);
			assert.deepStrictEqual(d.inputs.map(i => i.name), spec.props.filter(p => (p.role ?? 'config') !== 'state').map(p => String(p.name)), `${spec.type}: inputs`);
			assert.strictEqual(d.outputs.length, documentedOutputs(spec.outputs).length, `${spec.type}: outputs`);
			assert.strictEqual(d.pipeline.headline, spec.help.headline);
			assert.deepStrictEqual(d.pipeline.steps.map(s => s.step), spec.help.steps.map(s => s.step));
			assert.deepStrictEqual(d.configuration.map(c => c.name), spec.help.designerConfig.map(c => c.name));
			assert.deepStrictEqual([...d.syntaxExamples], [...spec.help.syntaxExamples]);
			assert.deepStrictEqual([...d.tips], [...spec.help.tips]);
			assert.deepStrictEqual([...d.notes], [...spec.notes]);
			assert.strictEqual(d.variableResolution, spec.help.variableResolution);
		}
	});

	test('a reusable class gets the class guide and the class name', () => {
		const d = getComponentDetail('reusable_class', 'SEO Pack', 'cls-1');
		assert.strictEqual(d.type, 'reusable_class');
		assert.strictEqual(d.name, 'SEO Pack');
		assert.strictEqual(d.builtIn, false);
		assert.ok(d.pipeline.steps.length > 0);
	});

	test('an unknown type gets a generic detail', () => {
		const d = getComponentDetail('no_such_type');
		assert.strictEqual(d.builtIn, false);
		assert.ok(d.pipeline.steps.length > 0);
		assert.deepStrictEqual(d.inputs, []);
	});
});
