/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { componentDetailToMarkdown, getComponentDetail, getTemplateDetail } from '../../common/componentDetail.js';
import { getAllComponentSpecs } from '../../common/componentRegistry.js';
import { COMPONENT_USER_GUIDES, REUSABLE_CLASS_USER_GUIDE } from '../../common/componentUserGuide.js';

suite('componentDetail (UI-77 / UI-164 / UI-165)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('every component type shows its plain user text and a preview card of its own type, never the AI text', () => {
		for (const spec of getAllComponentSpecs()) {
			const d = getComponentDetail(spec.type);
			const guide = COMPONENT_USER_GUIDES[spec.type]!;
			assert.strictEqual(d.kind, 'component');
			assert.strictEqual(d.name, spec.displayName);
			assert.strictEqual(d.tagline, spec.purpose);
			assert.strictEqual(d.about, guide.about);
			assert.deepStrictEqual(d.howToUse, guide.howToUse);
			assert.deepStrictEqual(d.features, guide.features);
			assert.ok(d.builtIn && d.publisher === 'AnyAgent', spec.type);
			assert.strictEqual(d.preview?.fields.length, 1, `${spec.type}: one preview card`);
			assert.strictEqual(d.preview?.fields[0].type, spec.type, `${spec.type}: preview card type`);
			const md = componentDetailToMarkdown(d);
			assert.ok(!md.includes(spec.description), `${spec.type}: AI description in the page`);
			for (const note of spec.notes) {
				assert.ok(!md.includes(note), `${spec.type}: AI note in the page`);
			}
		}
	});

	test('the preview card uses the guide sample values', () => {
		const d = getComponentDetail('ai_agent');
		assert.strictEqual(d.preview?.fields[0].agentGoal, COMPONENT_USER_GUIDES.ai_agent!.sample!.agentGoal);
	});

	test('a reusable class gets the class text and the class name', () => {
		const d = getComponentDetail('reusable_class', 'SEO Pack', 'class-1');
		assert.strictEqual(d.kind, 'class');
		assert.strictEqual(d.name, 'SEO Pack');
		assert.strictEqual(d.about, REUSABLE_CLASS_USER_GUIDE.about);
		assert.strictEqual(d.preview?.fields[0].componentRef, 'class-1');
	});

	test('an unknown type gets a generic detail', () => {
		const d = getComponentDetail('no_such_type', 'Mine');
		assert.ok(!d.builtIn);
		assert.ok(d.about.length > 0 && d.howToUse.length > 0);
	});

	test('UI-165: a template detail previews a new ticket of it and lists its cards', () => {
		const d = getTemplateDetail({ id: 'bug', name: 'Bug Report', color: '', description: 'One bug per ticket.', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'steps', label: 'Steps', type: 'textarea' }, { id: 'sev', label: 'Severity', type: 'select', options: ['High', 'Low'] }] });
		assert.strictEqual(d.kind, 'template');
		assert.strictEqual(d.tagline, 'One bug per ticket.');
		assert.strictEqual(d.preview?.fields.length, 3);
		assert.ok(d.features[0].includes('Steps (Textarea (Multiline))') && d.features[0].includes('Severity'), d.features[0]);
		assert.ok(!d.features[0].includes('Title ('), 'built-in Title is not listed');
	});

	test('UI-78: the Markdown copy holds the page text, in page order', () => {
		const d = getComponentDetail('shell');
		const md = componentDetailToMarkdown(d);
		const order = ['# Shell', d.tagline, '## What it is', d.about, '## How to use', `1. ${d.howToUse[0]}`, '## Features', `- ${d.features[0]}`, 'Use in:'];
		let at = -1;
		for (const part of order) {
			const i = md.indexOf(part, at + 1);
			assert.ok(i > at, `order: ${part}`);
			at = i;
		}
	});
});
