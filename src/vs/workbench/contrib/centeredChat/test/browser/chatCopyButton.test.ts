/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { chatCopyButton, COPY_FEEDBACK_MS, showCopied } from '../../browser/chatCopyButton.js';

suite('UI-177 Agent Central copy buttons are icons', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let clock: sinon.SinonFakeTimers;
	setup(() => { clock = sinon.useFakeTimers(); });
	teardown(() => { clock.restore(); });

	const icon = (b: HTMLElement) => b.firstElementChild!.className;

	test('the copy icon only, with a tooltip and an aria-label', () => {
		const b = chatCopyButton('centered-chat-bubble-copy-btn extra', 'Copy your message');
		assert.strictEqual(b.textContent, '');
		assert.strictEqual(b.title, 'Copy your message');
		assert.strictEqual(b.getAttribute('aria-label'), 'Copy your message');
		assert.ok(b.classList.contains('centered-chat-bubble-copy-btn') && b.classList.contains('extra'));
		assert.ok(icon(b).includes('codicon-copy'));
	});

	test('after a copy: the check icon for 2 s (no words), then the copy icon and the tooltip again', () => {
		const b = chatCopyButton('x', 'Copy the whole AI answer');
		showCopied(b);
		assert.ok(icon(b).includes('codicon-check'));
		assert.strictEqual(b.textContent, '');
		assert.strictEqual(b.title, 'Copied');
		showCopied(b); // a second click restarts the 2 s
		clock.tick(COPY_FEEDBACK_MS - 1);
		assert.ok(icon(b).includes('codicon-check'));
		clock.tick(1);
		assert.ok(icon(b).includes('codicon-copy'));
		assert.strictEqual(b.title, 'Copy the whole AI answer');
		showCopied(b, false);
		assert.ok(icon(b).includes('codicon-error'));
		clock.tick(COPY_FEEDBACK_MS);
		assert.ok(icon(b).includes('codicon-copy'));
	});
});
