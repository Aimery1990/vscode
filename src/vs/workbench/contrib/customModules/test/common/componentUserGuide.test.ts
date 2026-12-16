/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { componentDetailToMarkdown, getComponentDetail } from '../../common/componentDetail.js';
import { getAllComponentSpecs, getNodeComponentPalette, REUSABLE_CLASS_HELP } from '../../common/componentRegistry.js';
import { COMPONENT_USER_GUIDES, INTERNAL_REF_PATTERN, REUSABLE_CLASS_USER_GUIDE } from '../../common/componentUserGuide.js';
import { getMarketComponents } from '../../../market/common/marketCatalog.js';

/** Words of the developers that users should not read. */
const JARGON = /\bprimitive\b|\bagentGoal\b|\bagentTools\b|\bdefaultContent\b|\boutputSpecs\b|\bwfTicket\w*/i;

function userTexts(type: string): string[] {
	const d = getComponentDetail(type);
	return [d.name, d.tagline, d.about, d.group, ...d.howToUse, ...d.features, componentDetailToMarkdown(d)];
}

suite('componentUserGuide (UI-164)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every registered component type has plain user text: what it is, 2-4 steps, features', () => {
		for (const spec of getAllComponentSpecs()) {
			const g = COMPONENT_USER_GUIDES[spec.type];
			assert.ok(g, `${spec.type}: no user guide in componentUserGuide.ts`);
			assert.ok(g.about.length >= 20 && g.about.length <= 260, `${spec.type}: about length ${g.about.length}`);
			assert.ok(g.howToUse.length >= 2 && g.howToUse.length <= 4, `${spec.type}: ${g.howToUse.length} steps`);
			assert.ok(g.features.length >= 1 && g.features.length <= 5, `${spec.type}: ${g.features.length} features`);
			for (const line of [...g.howToUse, ...g.features]) {
				assert.ok(line.length <= 160, `${spec.type}: long line "${line}"`);
			}
		}
	});

	test('no user-visible component text names an internal ticket (CI-/UI-/ANYAG-) or developer jargon', () => {
		for (const spec of getAllComponentSpecs()) {
			for (const text of userTexts(spec.type)) {
				assert.ok(!INTERNAL_REF_PATTERN.test(text), `${spec.type}: ticket ref in "${text.slice(0, 120)}"`);
				assert.ok(!JARGON.test(text), `${spec.type}: jargon in "${text.slice(0, 120)}"`);
			}
		}
		for (const text of [...userTexts('reusable_class'), REUSABLE_CLASS_USER_GUIDE.about, REUSABLE_CLASS_HELP.badge]) {
			assert.ok(!INTERNAL_REF_PATTERN.test(text) && !JARGON.test(text), `reusable class: "${text.slice(0, 120)}"`);
		}
	});

	test('Market list and details texts have no ticket refs and are the user text, not the AI description', () => {
		for (const entry of getMarketComponents()) {
			for (const text of [entry.name, entry.description, entry.details, entry.group]) {
				assert.ok(!INTERNAL_REF_PATTERN.test(text), `${entry.type}: ticket ref in "${text.slice(0, 120)}"`);
			}
			assert.strictEqual(entry.details, COMPONENT_USER_GUIDES[entry.type as keyof typeof COMPONENT_USER_GUIDES]!.about);
		}
	});

	test('workflow palette tooltips are the plain user text', () => {
		for (const item of getNodeComponentPalette()) {
			assert.strictEqual(item.desc, COMPONENT_USER_GUIDES[item.compType]!.about, item.compType);
			assert.ok(!INTERNAL_REF_PATTERN.test(item.desc));
		}
	});

	test('the AI texts of the registry carry no ticket refs either (they only cost tokens)', () => {
		for (const spec of getAllComponentSpecs()) {
			const texts = [spec.description, spec.runtime, ...spec.notes, ...spec.props.map(p => p.description)];
			for (const text of texts) {
				assert.ok(!/\b(CI|UI)-\d+/.test(text), `${spec.type}: "${text.slice(0, 120)}"`);
			}
		}
	});
});
