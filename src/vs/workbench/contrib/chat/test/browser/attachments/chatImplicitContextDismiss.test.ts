/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../../base/common/uri.js';
import { Range } from '../../../../../../editor/common/core/range.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { ChatImplicitContexts } from '../../../browser/attachments/chatImplicitContext.js';

/*
 * UI-140 (ANYAG-0710): the chat's dashed "+ file" suggestion. x removes it until another file is suggested, and a
 * dashed (not added) suggestion is never sent with a message.
 */
suite('UI-140 chat implicit context suggestion', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const a = URI.file('/ws/a.md');
	const b = URI.file('/ws/b.md');
	const names = (c: ChatImplicitContexts) => c.values.map(v => v.name);

	test('an empty value list clears the suggestion (non-text active tab)', () => {
		const c = store.add(new ChatImplicitContexts());
		c.setValues([{ value: a, isSelection: false }]);
		assert.deepStrictEqual(names(c), ['file:a.md']);
		c.setValues([{ value: undefined, isSelection: false }, { value: undefined, isSelection: false }]);
		assert.deepStrictEqual(names(c), []);
		assert.strictEqual(c.hasValue, false);
	});

	test('dismiss removes the suggestion; it stays gone for the same file and comes back after another file', () => {
		const c = store.add(new ChatImplicitContexts());
		c.setValues([{ value: a, isSelection: false }]);
		c.dismiss(c.values[0]);
		assert.deepStrictEqual(names(c), []);
		c.setValues([{ value: a, isSelection: false }]);
		assert.deepStrictEqual(names(c), [], 'same file: still dismissed');
		c.setValues([{ value: undefined, isSelection: false }]);
		c.setValues([{ value: a, isSelection: false }]);
		assert.deepStrictEqual(names(c), [], 'no file in between does not reset it');
		c.setValues([{ value: b, isSelection: false }]);
		assert.deepStrictEqual(names(c), ['file:b.md'], 'another file is suggested');
		assert.strictEqual(c.dismissedUri, undefined);
		c.setValues([{ value: a, isSelection: false }]);
		assert.deepStrictEqual(names(c), ['file:a.md'], 'the first file again after another file');
	});

	test('a selection in the dismissed file is still shown', () => {
		const c = store.add(new ChatImplicitContexts());
		c.setValues([{ value: a, isSelection: false }]);
		c.dismiss(a);
		c.setValues([{ value: { uri: a, range: new Range(1, 1, 2, 3) }, isSelection: true }]);
		assert.strictEqual(c.values.length, 1);
		assert.strictEqual(c.values[0].isSelection, true);
	});

	test('a dashed (not added) suggestion is never sent; a selection and an added one are', () => {
		const c = store.add(new ChatImplicitContexts());
		c.setValues([{ value: a, isSelection: false }]);
		assert.deepStrictEqual(c.enabledBaseEntries(true), []);
		c.setValues([{ value: { uri: a, range: new Range(1, 1, 5, 1) }, isSelection: false }]);
		assert.deepStrictEqual(c.enabledBaseEntries(true), [], 'a not-added visible range is not sent');
		c.setValues([{ value: { uri: a, range: new Range(1, 1, 2, 3) }, isSelection: true }]);
		assert.strictEqual(c.enabledBaseEntries(true).length, 1, 'a selection is sent');
		c.setValues([{ value: b, isSelection: false }]);
		c.setEnabled(true);
		assert.deepStrictEqual(c.enabledBaseEntries(true).map(e => e.name), ['file:b.md'], 'an added suggestion is sent');
	});
});
