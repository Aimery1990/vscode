/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyNodeText, INodeTextFields, nodeHoverText, nodePanelName, readNodeText } from '../../common/workflowNodeText.js';

suite('UI-134 node text', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('title and description are the two lines', () => {
		assert.deepStrictEqual(readNodeText({ label: 'End', description: '流程结束' }), { title: 'End', secondLine: '流程结束', secondLineIn: 'description' });
		assert.deepStrictEqual(readNodeText({ label: 'Start' }), { title: 'Start', secondLine: '', secondLineIn: 'description' });
		assert.deepStrictEqual(readNodeText({}), { title: '', secondLine: '', secondLineIn: 'description' });
	});

	test('a second line kept inside an older label is shown as the second line', () => {
		assert.deepStrictEqual(readNodeText({ label: 'End\n流程结束' }), { title: 'End', secondLine: '流程结束', secondLineIn: 'label' });
		// with a description, the whole label is the title
		assert.deepStrictEqual(readNodeText({ label: 'A\nB', description: 'C' }), { title: 'A\nB', secondLine: 'C', secondLineIn: 'description' });
		// a trailing empty line is not a second line
		assert.deepStrictEqual(readNodeText({ label: 'End\n  ' }), { title: 'End\n  ', secondLine: '', secondLineIn: 'description' });
	});

	test('clearing the second line removes the description', () => {
		const node: INodeTextFields = { label: 'End', description: '流程结束' };
		assert.strictEqual(applyNodeText(node, { secondLine: '  ' }), true);
		assert.deepStrictEqual(node, { label: 'End' });
		assert.strictEqual(applyNodeText(node, { secondLine: '' }), false);
	});

	test('setting the second line and the title', () => {
		const node: INodeTextFields = { label: 'End' };
		assert.strictEqual(applyNodeText(node, { secondLine: ' Flow ends ' }), true);
		assert.deepStrictEqual(node, { label: 'End', description: 'Flow ends' });
		assert.strictEqual(applyNodeText(node, { title: '  Finish ' }), true);
		assert.deepStrictEqual(node, { label: 'Finish', description: 'Flow ends' });
		assert.strictEqual(applyNodeText(node, { title: 'Finish', secondLine: 'Flow ends' }), false);
	});

	test('a second line inside the label stays in the label', () => {
		const node: INodeTextFields = { label: 'End\n流程结束' };
		assert.strictEqual(applyNodeText(node, { title: 'Done' }), true);
		assert.deepStrictEqual(node, { label: 'Done\n流程结束' });
		assert.strictEqual(applyNodeText(node, { secondLine: '' }), true);
		assert.deepStrictEqual(node, { label: 'Done' });
	});

	test('an empty title is allowed; the panel name falls back', () => {
		const node: INodeTextFields = { label: 'End', description: 'x' };
		assert.strictEqual(applyNodeText(node, { title: '' }), true);
		assert.strictEqual(node.label, '');
		assert.strictEqual(nodePanelName(readNodeText(node)), 'Untitled node');
		assert.strictEqual(nodePanelName(readNodeText({ label: 'Line one\nline two', description: 'd' })), 'Line one');
	});

	test('hover text has every line', () => {
		assert.strictEqual(nodeHoverText({ label: 'Circle Node', description: 'More words' }), 'Circle Node\n\nMore words');
		assert.strictEqual(nodeHoverText({ label: 'End' }), 'End');
		assert.strictEqual(nodeHoverText({ label: '' }), '');
	});
});
