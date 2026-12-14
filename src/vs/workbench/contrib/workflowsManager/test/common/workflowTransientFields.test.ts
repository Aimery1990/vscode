/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { canonicalCanvas } from '../../common/workflowCanvasLock.js';
import { serializeFlowchart, stripTransientFields } from '../../common/workflowTransientFields.js';

suite('UI-134 transient canvas fields', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const data = () => ({
		nodes: [{ id: 'a', label: 'A', _lastClickTime: 1765600000000, pipeline: [{ id: 's', label: 'keep' }] }],
		links: [{ id: 'l', from: 'a', to: 'b', _lastLineClickTime: 5, _lastLabelClickTime: 6, label: 'x' }],
		runFolders: true
	});

	test('saving leaves the double-click times out and keeps everything else', () => {
		const d = data();
		const saved = JSON.parse(serializeFlowchart(d));
		assert.deepStrictEqual(saved, { nodes: [{ id: 'a', label: 'A', pipeline: [{ id: 's', label: 'keep' }] }], links: [{ id: 'l', from: 'a', to: 'b', label: 'x' }], runFolders: true });
		// the in-memory canvas keeps them (double-click detection)
		assert.strictEqual(d.nodes[0]._lastClickTime, 1765600000000);
		assert.strictEqual(serializeFlowchart(d, 2).includes('\n\t') || serializeFlowchart(d, 2).includes('\n  '), true);
	});

	test('a click alone does not change the saved text', () => {
		const d = data();
		const before = serializeFlowchart(d);
		d.nodes[0]._lastClickTime = 1765609999999;
		assert.strictEqual(serializeFlowchart(d), before);
	});

	test('values read from an older file are dropped in memory', () => {
		const d = stripTransientFields(data());
		assert.deepStrictEqual(d.nodes[0], { id: 'a', label: 'A', pipeline: [{ id: 's', label: 'keep' }] });
		assert.deepStrictEqual(d.links[0], { id: 'l', from: 'a', to: 'b', label: 'x' });
		assert.strictEqual(stripTransientFields(undefined), undefined);
	});

	test('the canvas does not take its own save for an outside change because of a click time', () => {
		const inMemory = data();
		const onDisk = JSON.parse(serializeFlowchart(inMemory));
		assert.strictEqual(canonicalCanvas(onDisk), canonicalCanvas(inMemory));
	});
});
