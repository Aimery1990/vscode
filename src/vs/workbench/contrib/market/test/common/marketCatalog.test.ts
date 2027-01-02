/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { COMPONENT_SPECS, getAllComponentSpecs } from '../../../customModules/common/componentRegistry.js';
import { compareComponentLabels } from '../../../customModules/common/componentSort.js';
import { COMPONENT_TAGS, filterMarketByScope, filterMarketComponents, getMarketComponents, groupMarketEntries, MARKET_BROWSE_ONLINE_MESSAGE, MARKET_GROUPS, MARKET_SCOPES, MARKET_SECTIONS, MARKET_TAGS, marketListEntries } from '../../common/marketCatalog.js';
import { DEFAULT_INSTALLED_COMPONENTS, MarketInstalledState } from '../../common/marketInstalled.js';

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

	// ---- UI-153: Apps, tags, scopes ----

	test('UI-153: every component is an App (kind component, id = type) with tags from the official list', () => {
		assert.deepStrictEqual([...MARKET_TAGS], ['AI', 'Tickets', 'Files', 'Web', 'Data', 'DevOps', 'Notifications', 'Testing', 'Documents', 'Input']);
		assert.ok(MARKET_TAGS.every(t => /^[A-Za-z]+$/.test(t)), 'one word, no slashes');
		assert.deepStrictEqual(Object.keys(COMPONENT_TAGS).sort(), Object.keys(COMPONENT_SPECS).sort());
		for (const e of getMarketComponents()) {
			assert.strictEqual(e.kind, 'component');
			assert.strictEqual(e.id, e.type);
			assert.strictEqual(e.publisher, 'AnyAgent');
			assert.ok(e.tags.length > 0, `${e.type}: tags`);
			assert.ok(e.tags.every(t => (MARKET_TAGS as readonly string[]).includes(t)), `${e.type}: ${e.tags.join(',')}`);
			assert.strictEqual(e.isDefault, (DEFAULT_INSTALLED_COMPONENTS as readonly string[]).includes(e.type));
		}
	});

	test('search matches tags', () => {
		const all = getMarketComponents();
		const devops = filterMarketComponents(all, 'devops').map(e => e.type);
		assert.ok(devops.includes('shell') && devops.includes('ssh') && devops.includes('git'), devops.join(','));
		assert.ok(filterMarketComponents(all, 'notifications').some(e => e.type === 'http_request'));
	});

	test('UI-279: every component is under exactly one heading, Education first', () => {
		const all = getMarketComponents();
		const groups = groupMarketEntries(all);
		assert.deepStrictEqual(groups.map(g => g.group), [...MARKET_GROUPS]);
		assert.deepStrictEqual(groups[0].entries.map(e => e.type).sort(), ['media_player', 'quiz', 'reader', 'tts', 'voice_note']);
		assert.deepStrictEqual(groups.flatMap(g => g.entries.map(e => e.type)).sort(), all.map(e => e.type).sort());
		const state = new MarketInstalledState();
		assert.deepStrictEqual(marketListEntries(all, { scope: 'all', group: 'AI' }, state).map(e => e.type).sort(), ['ai_agent', 'prompt']);
		assert.deepStrictEqual(groupMarketEntries(marketListEntries(all, { scope: 'all', query: 'ssh terminal' }, state)).map(g => g.group), ['IT Tools'], 'no empty heading');
	});

	test('UI-153: the switch All / AnyAgent / Installed', () => {
		assert.deepStrictEqual(MARKET_SCOPES.map(s => s.label), ['All', 'AnyAgent', 'Installed']);
		const all = getMarketComponents();
		const state = new MarketInstalledState();
		assert.strictEqual(filterMarketByScope(all, 'installed', state).length, all.length, 'nothing loaded: all installed');
		state.set({ version: 1, installed: DEFAULT_INSTALLED_COMPONENTS.map(id => ({ kind: 'component', id })), updatedAt: '' });
		assert.strictEqual(filterMarketByScope(all, 'installed', state).length, DEFAULT_INSTALLED_COMPONENTS.length);
		assert.strictEqual(filterMarketByScope(all, 'anyagent', state).length, all.length);
		assert.strictEqual(filterMarketByScope(all, 'all', state).length, all.length);
		const installedAi = marketListEntries(all, { scope: 'installed', group: 'AI', query: 'agent' }, state).map(e => e.type);
		assert.deepStrictEqual(installedAi, ['ai_agent']);
	});
});
