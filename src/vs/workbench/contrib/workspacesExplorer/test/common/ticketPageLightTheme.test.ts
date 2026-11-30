/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TICKET_PAGE_LIGHT_THEME_CSS } from '../../common/ticketPageLightTheme.js';

suite('ticketPageLightTheme (UI-59)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const rules = TICKET_PAGE_LIGHT_THEME_CSS.split('}').map(r => r.trim()).filter(Boolean);
	const selectorsOf = (rule: string) => rule.split('{')[0].split(',\n').map(s => s.trim());

	test('every selector applies to light themes only (dark themes unchanged)', () => {
		assert.ok(rules.length > 10);
		for (const rule of rules) {
			for (const sel of selectorsOf(rule)) {
				assert.ok(/^\.monaco-workbench\.(vs|hc-light) \.entity-detail-editor /.test(sel), sel);
			}
		}
	});

	test('colors come from theme tokens; declarations are !important (they override inline styles)', () => {
		for (const rule of rules) {
			const body = rule.split('{')[1];
			for (const decl of body.split(';').map(d => d.trim()).filter(Boolean)) {
				assert.ok(decl.endsWith('!important'), decl);
				const isIslandText = decl.startsWith('color: #f1f5f9');
				assert.ok(isIslandText || decl.includes('var(--vscode-'), decl);
			}
		}
	});

	test('the JSON viewer, the Python interpreter chip and the dark-palette accents are covered', () => {
		const css = TICKET_PAGE_LIGHT_THEME_CSS;
		assert.ok(css.includes('.monaco-workbench.vs .entity-detail-editor .anyag-json-view'));
		assert.ok(css.includes('.monaco-workbench.vs .entity-detail-editor .python-env-badge'));
		assert.ok(css.includes('[style^="color: #818cf8" i]'));
		assert.ok(css.includes('[style*="; color: rgb(56, 189, 248)" i]'), 'the cssText-serialized form of #38bdf8');
		assert.ok(!css.includes('[style*="; color: #fff" i]'), 'white text on solid colored buttons is left alone');
	});

	test('text colors match the color declaration only, not border-color / background-color', () => {
		for (const sel of TICKET_PAGE_LIGHT_THEME_CSS.match(/\[style[*^]="[^"]*color: #[0-9a-f]+" i\]/g) ?? []) {
			assert.ok(/\[style\^="color: /.test(sel) || /\[style\*=";\s?color: /.test(sel), sel);
		}
	});
});
