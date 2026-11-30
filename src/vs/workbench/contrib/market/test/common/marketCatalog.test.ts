/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { COMPONENT_SPECS, getAllComponentSpecs } from '../../../customModules/common/componentRegistry.js';
import { compareComponentLabels } from '../../../customModules/common/componentSort.js';
import { filterMarketComponents, getMarketComponents, MARKET_BROWSE_ONLINE_MESSAGE, MARKET_SECTIONS } from '../../common/marketCatalog.js';

suite('marketCatalog (UI-53)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the Components section lists every registered component type, alphabetically by name (UI-72)', () => {
		const entries = getMarketComponents();
		const registered = getAllComponentSpecs().map(s => s.type);
		assert.deepStrictEqual([...entries.map(e => e.type)].sort(), [...registered].sort());
		const names = entries.map(e => e.name);
		assert.deepStrictEqual(names, [...names].sort(compareComponentLabels));
		assert.deepStrictEqual([...entries.map(e => e.type)].sort(), Object.keys(COMPONENT_SPECS).sort());
		for (const required of ['shell', 'python', 'ssh', 'check', 'text', 'select', 'prompt', 'http_request', 'git']) {
			assert.ok(entries.some(e => e.type === required), `missing ${required}`);
		}
	});

	test('each entry has its registry texts, a Built-in badge, a category and inputs / outputs', () => {
		for (const entry of getMarketComponents()) {
			const spec = getAllComponentSpecs().find(s => s.type === entry.type)!;
			assert.strictEqual(entry.name, spec.displayName);
			assert.strictEqual(entry.description, spec.purpose);
			assert.strictEqual(entry.icon, spec.icon);
			assert.strictEqual(entry.builtIn, true);
			assert.ok(entry.category, `${entry.type}: category`);
			assert.ok(entry.usableIn.length, `${entry.type}: usableIn`);
			assert.ok(entry.inputs.every(i => i.name && i.kind), `${entry.type}: inputs`);
			assert.ok(entry.outputs.every(o => o.name && o.type), `${entry.type}: outputs`);
		}
		const shell = getMarketComponents().find(e => e.type === 'shell')!;
		assert.ok(shell.inputs.length > 0 && shell.outputs.length > 0);
	});

	test('search filters by name, type id, description and category; all words must match', () => {
		const all = getMarketComponents();
		assert.strictEqual(filterMarketComponents(all, '').length, all.length);
		assert.strictEqual(filterMarketComponents(all, '   ').length, all.length);
		const ssh = filterMarketComponents(all, 'SSH');
		assert.ok(ssh.some(e => e.type === 'ssh'));
		assert.ok(ssh.length < all.length);
		assert.ok(filterMarketComponents(all, 'python').some(e => e.type === 'python'));
		assert.ok(filterMarketComponents(all, 'input').length > 0);
		assert.deepStrictEqual(filterMarketComponents(all, 'zzz-no-such-component'), []);
	});

	test('three sections: Components, Templates, Workflows (no Tickets); Browse Online is a coming-soon message', () => {
		assert.deepStrictEqual(MARKET_SECTIONS.map(s => s.label), ['Components', 'Templates', 'Workflows']);
		assert.ok(MARKET_SECTIONS.filter(s => s.id !== 'components').every(s => /^Coming soon/.test(s.comingSoon ?? '')));
		assert.ok(/^Coming soon: connect to the official AnyAgent Market/.test(MARKET_BROWSE_ONLINE_MESSAGE));
	});
});
