/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { componentDetailToMarkdown, getComponentDetail } from '../../common/componentDetail.js';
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

	test('UI-78: the Markdown copy holds every part of the page, in page order', () => {
		for (const spec of getAllComponentSpecs()) {
			const d = getComponentDetail(spec.type);
			const md = componentDetailToMarkdown(d);
			assert.ok(md.startsWith(`# ${d.name}\n`), `${spec.type}: title`);
			assert.ok(!md.includes('**Category**') && !md.split('\n').some(l => l.split(' | ').includes(d.category)), `${spec.type}: UI-152 no category chip`);
			for (const part of [d.group, 'Built-in', d.summary, `**Type**: \``, '**Group**:', '**Use in**:', '**Source**:', d.pipeline.headline, d.variableResolution]) {
				assert.ok(md.includes(part), `${spec.type}: ${part}`);
			}
			for (const i of d.inputs) {
				assert.ok(md.includes(i.name) && md.includes(i.description), `${spec.type}: input ${i.name}`);
				if (i.defaultValue) {
					assert.ok(md.includes(`default: ${i.defaultValue}`), `${spec.type}: default of ${i.name}`);
				}
				if (i.allowed?.length) {
					assert.ok(md.includes(`Allowed values: ${i.allowed.join(', ')}`), `${spec.type}: allowed of ${i.name}`);
				}
			}
			for (const o of d.outputs) {
				assert.ok(md.includes(o.name) && md.includes(o.description), `${spec.type}: output ${o.name}`);
			}
			for (const st of d.pipeline.steps) {
				assert.ok(md.includes(st.step) && md.includes(st.detail), `${spec.type}: step ${st.step}`);
			}
			for (const row of d.configuration) {
				assert.ok(md.includes(`**${row.name}**: ${row.desc}`), `${spec.type}: config ${row.name}`);
			}
			for (const ex of d.syntaxExamples) {
				assert.ok(md.includes(ex), `${spec.type}: syntax`);
			}
			for (const t of [...d.tips, ...d.notes]) {
				assert.ok(md.includes(t), `${spec.type}: tip / note`);
			}
			const order = ['## Overview', '## Inputs', '## Outputs', '## How it runs', '## Variable reference syntax'].map(h => md.indexOf(h));
			assert.ok(order.every((v, k) => v > 0 && (k === 0 || v > order[k - 1])), `${spec.type}: section order ${order}`);
			assert.ok(!md.includes('[object'), `${spec.type}: no stringified objects`);
		}
	});

	test('UI-78: inline code survives backticks', () => {
		const d = { ...getComponentDetail('text'), syntaxExamples: ['a `b` c'] };
		assert.ok(componentDetailToMarkdown(d).includes('- ``a `b` c``'));
	});
});
