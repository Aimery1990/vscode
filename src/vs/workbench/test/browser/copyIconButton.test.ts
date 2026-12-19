/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../base/test/common/utils.js';
import { copyIconButton, COPY_FEEDBACK_MS, showCopied } from '../../browser/copyIconButton.js';

suite('UI-177 / UI-178 copy buttons are icons (shared helper)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let clock: sinon.SinonFakeTimers;
	setup(() => { clock = sinon.useFakeTimers(); });
	teardown(() => { clock.restore(); });

	const icon = (b: HTMLElement) => b.firstElementChild!.className;

	test('the copy icon only, with a tooltip and an aria-label', () => {
		const b = copyIconButton('centered-chat-bubble-copy-btn extra', 'Copy your message');
		assert.strictEqual(b.textContent, '');
		assert.strictEqual(b.title, 'Copy your message');
		assert.strictEqual(b.getAttribute('aria-label'), 'Copy your message');
		assert.ok(b.classList.contains('centered-chat-bubble-copy-btn') && b.classList.contains('extra'));
		assert.ok(icon(b).includes('codicon-copy'));
	});

	test('after a copy: the check icon for 2 s (no words), then the copy icon and the tooltip again', () => {
		const b = copyIconButton('x', 'Copy the whole AI answer');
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

	test('a name chip that copies on click: a small check icon is added for 2 s with its own tooltip, its text unchanged', () => {
		const chip = document.createElement('button');
		chip.title = 'Variable Name of this card';
		const warn = chip.appendChild(document.createElement('span'));
		warn.className = 'codicon codicon-warning';
		chip.appendChild(document.createTextNode('summary'));
		showCopied(chip, true, { tooltip: 'Copied {summary}' });
		assert.strictEqual(chip.textContent, 'summary');
		assert.strictEqual(warn.className, 'codicon codicon-warning');
		assert.strictEqual(chip.title, 'Copied {summary}');
		assert.ok(chip.classList.contains('copied'));
		assert.ok(chip.lastElementChild!.className.includes('codicon-check'));
		showCopied(chip, true, { tooltip: 'Copied {summary}' }); // no second icon
		assert.strictEqual(chip.querySelectorAll('.codicon-check').length, 1);
		clock.tick(COPY_FEEDBACK_MS);
		assert.strictEqual(chip.querySelectorAll('.copy-icon').length, 0);
		assert.strictEqual(chip.title, 'Variable Name of this card');
		assert.ok(!chip.classList.contains('copied'));
	});

	test('persist: a button drawn again within the 2 s keeps the check (same scope + key), then the copy icon', () => {
		const scope = {};
		const b1 = copyIconButton('x', 'Copy all steps', { persist: { scope, key: 'all' }, ariaLabel: 'Copy all' });
		assert.strictEqual(b1.getAttribute('aria-label'), 'Copy all');
		assert.strictEqual(b1.title, 'Copy all steps');
		showCopied(b1);
		clock.tick(1300);
		const b2 = copyIconButton('x', 'Copy all steps', { persist: { scope, key: 'all' } });
		assert.ok(icon(b2).includes('codicon-check'), 'redrawn button keeps the check');
		const other = copyIconButton('x', 'Copy answer', { persist: { scope, key: 'answer' } });
		assert.ok(icon(other).includes('codicon-copy'), 'another key is not affected');
		clock.tick(700);
		assert.ok(icon(b2).includes('codicon-copy'));
		assert.strictEqual(b2.title, 'Copy all steps');
		const b3 = copyIconButton('x', 'Copy all steps', { persist: { scope, key: 'all' } });
		assert.ok(icon(b3).includes('codicon-copy'), 'after 2 s a new drawing shows the copy icon');
	});
});
