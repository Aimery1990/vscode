/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildChangeTemplateVersionButton, buildTemplateVersionControls, buildTemplateVersionHint, TEMPLATE_VERSION_HINT_CSS } from '../../browser/ticketTemplateNotice.js';

suite('UI-69 ticket template version controls (breadcrumb icon)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('"Change Template Version" is a small icon button with a tooltip and an aria-label, no text label', () => {
		let clicks = 0;
		const btn = buildChangeTemplateVersionButton(2, () => clicks++);
		assert.strictEqual(btn.tagName, 'BUTTON');
		assert.ok(btn.classList.contains('ticket-change-template-version-icon'));
		assert.strictEqual(btn.getAttribute('title'), 'Change Template Version');
		assert.match(btn.getAttribute('aria-label') ?? '', /^Change Template Version \(this ticket uses template v2\)$/);
		assert.strictEqual(btn.textContent, '', 'icon only, no visible text');
		assert.ok(btn.querySelector('.codicon.codicon-versions'), 'versions codicon');
		btn.click();
		assert.strictEqual(clicks, 1);
	});

	test('controls: the hint (when given) comes before the icon; without a hint only the icon', () => {
		const btn = buildChangeTemplateVersionButton(1, () => { });
		const only = buildTemplateVersionControls(btn);
		assert.ok(only.classList.contains('ticket-template-version-controls'));
		assert.deepStrictEqual([...only.children].map(c => c.className), ['ticket-change-template-version-icon']);

		const hint = buildTemplateVersionHint('v2 available', 'A newer template version is available (v2).', () => { }, () => { }, 'Dismiss: keep using v1');
		const both = buildTemplateVersionControls(buildChangeTemplateVersionButton(1, () => { }), hint);
		assert.deepStrictEqual([...both.children].map(c => c.className), ['ticket-template-version-pill', 'ticket-change-template-version-icon']);
		assert.ok(both.querySelector('.ticket-template-version-hint-dismiss'), 'the hint keeps its dismiss "×"');
	});

	test('CSS: the icon is plain grey (description foreground, no background or border); the controls never wrap', () => {
		const iconRule = /\.ticket-change-template-version-icon \{([^}]*)\}/.exec(TEMPLATE_VERSION_HINT_CSS)?.[1] ?? '';
		assert.match(iconRule, /color: var\(--vscode-descriptionForeground\)/);
		assert.match(iconRule, /background: transparent/);
		assert.match(iconRule, /border: none/);
		const controlsRule = /\.ticket-template-version-controls \{([^}]*)\}/.exec(TEMPLATE_VERSION_HINT_CSS)?.[1] ?? '';
		assert.match(controlsRule, /white-space: nowrap/);
		assert.match(controlsRule, /flex: none/);
	});
});
