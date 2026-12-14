/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { componentTypeTag, getAllComponentSpecs } from '../../common/componentRegistry.js';

suite('UI-124 componentTypeTag', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('names a component by its display name, never its internal id', () => {
		assert.strictEqual(componentTypeTag('ai_agent'), 'AI AGENT');
		assert.strictEqual(componentTypeTag('AI_AGENT'), 'AI AGENT');
		assert.strictEqual(componentTypeTag('prompt'), 'AI PROMPT');
	});

	test('no known component tag has an underscore or a bracketed note', () => {
		for (const spec of getAllComponentSpecs()) {
			const tag = componentTypeTag(spec.type);
			assert.ok(tag && !/[_()]/.test(tag), `${spec.type} -> ${tag}`);
		}
	});

	test('an unknown type shows its id with spaces', () => {
		assert.strictEqual(componentTypeTag('my_custom-thing'), 'MY CUSTOM THING');
		assert.strictEqual(componentTypeTag(undefined), '');
	});
});
