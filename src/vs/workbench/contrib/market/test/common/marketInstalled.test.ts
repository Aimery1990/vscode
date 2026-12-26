/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BASE_COMPONENT_PALETTE, installedComponentPalette } from '../../../customModules/common/componentPalette.js';
import { getAllComponentSpecs, getNodeComponentPalette } from '../../../customModules/common/componentRegistry.js';
import {
	addedCardTypesOfWorkflowOps, allComponentIds, canvasUsesComponent, decideFirstRunOrigin, DEFAULT_INSTALLED_COMPONENTS, deleteConfirmDetail, DELETED_COMPONENT_NOTICE, ensureComponentsInstalled,
	fieldsUseComponent, filterInstalledComponents, IInstalledFile, IMarketItemRef, initialInstalledFile, installedComponentsSentence, MarketInstalledState, marketInstalledState, parseInstalledFile,
	serializeInstalledFile, setMarketInstaller, withInstalled, withNewDefaultComponents, withoutInstalled
} from '../../common/marketInstalled.js';

/** An installed list with exactly these component ids. */
function fileOf(ids: readonly string[]): IInstalledFile {
	return { version: 1, installed: ids.map(id => ({ kind: 'component', id })), updatedAt: '2026-12-15T00:00:00.000Z' };
}

suite('marketInstalled (UI-153: every component is an App)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => {
		marketInstalledState.set(undefined);
		setMarketInstaller(undefined);
	});

	test('the default components (CI-179: Schedule, CI-220: Quiz, UI-178: Reader) + the Market ones = every registry component', () => {
		// the count follows the real list: the Reader component (UI-178) is installed by default, so the
		// number is read from DEFAULT_INSTALLED_COMPONENTS instead of being hard-coded
		assert.ok(DEFAULT_INSTALLED_COMPONENTS.includes('reader'), 'the Reader component is installed by default');
		assert.strictEqual(DEFAULT_INSTALLED_COMPONENTS.length, 27);
		assert.strictEqual(new Set(DEFAULT_INSTALLED_COMPONENTS).size, DEFAULT_INSTALLED_COMPONENTS.length);
		const all = allComponentIds();
		assert.strictEqual(all.length, getAllComponentSpecs().length);
		assert.strictEqual(all.length, 40);
		assert.ok(DEFAULT_INSTALLED_COMPONENTS.every(t => all.includes(t)));
		const market = all.filter(t => !(DEFAULT_INSTALLED_COMPONENTS as readonly string[]).includes(t)).sort();
		assert.deepStrictEqual(market, ['browser', 'datetime', 'datetime_range', 'get_outputs', 'get_ticket', 'get_tickets', 'git', 'media_player', 'ssh', 'time', 'time_range', 'tts', 'voice_note']);
	});

	test('new install vs existing user: anything that shows AnyAgent was used counts as existing (in doubt: existing)', () => {
		const none = { workspaces: 0, userTemplates: 0, globalWorkflows: 0, hasChats: false };
		assert.strictEqual(decideFirstRunOrigin(none), 'new-install');
		assert.strictEqual(decideFirstRunOrigin({ ...none, workspaces: 1 }), 'existing-user');
		assert.strictEqual(decideFirstRunOrigin({ ...none, userTemplates: 3 }), 'existing-user');
		assert.strictEqual(decideFirstRunOrigin({ ...none, globalWorkflows: 1 }), 'existing-user');
		assert.strictEqual(decideFirstRunOrigin({ ...none, hasChats: true }), 'existing-user');
		assert.strictEqual(decideFirstRunOrigin({ ...none, workspaces: undefined }), 'existing-user');
	});

	test('the first installed list: defaults for a new install, all 39 for an existing user', () => {
		const now = new Date('2026-12-15T10:00:00.000Z');
		const fresh = initialInstalledFile('new-install', now);
		assert.deepStrictEqual(fresh.installed.map(e => e.id), [...DEFAULT_INSTALLED_COMPONENTS]);
		assert.ok(fresh.installed.every(e => e.kind === 'component' && e.by === 'default'));
		assert.strictEqual(fresh.origin, 'new-install');
		const existing = initialInstalledFile('existing-user', now);
		assert.deepStrictEqual(existing.installed.map(e => e.id).sort(), allComponentIds().sort());
		assert.strictEqual(existing.updatedAt, now.toISOString());
	});

	test('installed.json: round trip, tolerant reading, unknown kinds kept, bad text refused', () => {
		const file = withInstalled(fileOf(['text']), [{ kind: 'component', id: 'browser' }], 'ai', new Date('2026-12-15T11:00:00.000Z'));
		const text = serializeInstalledFile(file);
		const back = parseInstalledFile(text)!;
		assert.deepStrictEqual(back.installed.map(e => `${e.kind}:${e.id}:${e.by ?? ''}`), ['component:text:', 'component:browser:ai']);
		assert.strictEqual(back.version, 1);
		const loose = parseInstalledFile(JSON.stringify({ version: 1, installed: ['python', 'python', { id: 'slack_message', kind: 'app' }, { kind: 'component' }, 7], updatedAt: 'x' }))!;
		assert.deepStrictEqual(loose.installed.map(e => `${e.kind}:${e.id}`), ['component:python', 'app:slack_message']);
		for (const bad of ['', '   ', 'not json', '[]', '{"installed": 3}']) {
			assert.strictEqual(parseInstalledFile(bad), undefined, bad);
		}
	});

	test('CI-179: a list written before Schedule gets it once; a later Delete is kept; a deleted older component is not re-added', () => {
		const now = new Date('2026-12-16T12:00:00.000Z');
		// a new-install list of UI-153 (24 defaults, the user deleted "check" since), no knownComponents
		const old: IInstalledFile = { ...fileOf(DEFAULT_INSTALLED_COMPONENTS.filter(id => id !== 'schedule' && id !== 'check')), origin: 'new-install' };
		const migrated = withNewDefaultComponents(old, now);
		const ids = migrated.installed.map(e => e.id);
		assert.ok(ids.includes('schedule'), 'Schedule added');
		assert.ok(!ids.includes('check'), 'a component the user deleted before stays deleted');
		assert.ok(!ids.includes('ssh'), 'a non-default component is not added to a new-install list');
		assert.strictEqual(migrated.installed.find(e => e.id === 'schedule')?.by, 'default');
		assert.deepStrictEqual([...(migrated.knownComponents ?? [])].sort(), [...allComponentIds()].sort());
		// once migrated nothing changes; the same file object comes back
		assert.strictEqual(withNewDefaultComponents(migrated, now), migrated);
		// the user deletes Schedule: it is never added again (also after a round trip through the file)
		const deleted = withoutInstalled(migrated, { kind: 'component', id: 'schedule' }, now);
		const reread = parseInstalledFile(serializeInstalledFile(deleted))!;
		assert.strictEqual(withNewDefaultComponents(reread, now), reread);
		assert.ok(!reread.installed.some(e => e.id === 'schedule'));
		// an existing-user list without knownComponents gets the new component too
		const existing: IInstalledFile = { ...fileOf(allComponentIds().filter(id => id !== 'schedule')), origin: 'existing-user' };
		assert.ok(withNewDefaultComponents(existing, now).installed.some(e => e.id === 'schedule'));
		// a list made now already knows every component
		const fresh = initialInstalledFile('new-install', now);
		assert.strictEqual(withNewDefaultComponents(fresh, now), fresh);
	});

	test('withInstalled / withoutInstalled change only what is asked (and return the same file when nothing changes)', () => {
		const base = fileOf(['text', 'python']);
		assert.strictEqual(withInstalled(base, [{ kind: 'component', id: 'python' }], 'user'), base);
		const plus = withInstalled(base, [{ kind: 'component', id: 'git' }, { kind: 'component', id: 'git' }], 'user');
		assert.deepStrictEqual(plus.installed.map(e => e.id), ['text', 'python', 'git']);
		const minus = withoutInstalled(plus, { kind: 'component', id: 'python' });
		assert.deepStrictEqual(minus.installed.map(e => e.id), ['text', 'git']);
		assert.strictEqual(withoutInstalled(minus, { kind: 'component', id: 'python' }), minus);
	});

	test('state: everything counts as installed until a list is loaded; then only the list; changes are announced', () => {
		const state = new MarketInstalledState();
		assert.strictEqual(state.loaded, false);
		assert.ok(state.isComponentInstalled('browser'));
		let fired = 0;
		const l = state.onDidChange(() => fired++);
		state.set(fileOf(DEFAULT_INSTALLED_COMPONENTS));
		assert.strictEqual(fired, 1);
		assert.ok(state.isComponentInstalled('python'));
		assert.ok(!state.isComponentInstalled('browser'));
		assert.ok(state.isComponentInstalled('PYTHON '), 'type ids are matched like the registry does');
		assert.ok(state.isComponentInstalled('no_such_type'), 'unknown types are never hidden');
		assert.strictEqual(state.installedComponents().length, DEFAULT_INSTALLED_COMPONENTS.length);
		assert.strictEqual(state.notInstalledComponents().length, allComponentIds().length - DEFAULT_INSTALLED_COMPONENTS.length);
		state.set(fileOf(DEFAULT_INSTALLED_COMPONENTS));
		assert.strictEqual(fired, 1, 'the same list again is no change');
		l.dispose();
	});

	test('palettes offer only installed components; the lookup of existing cards still finds deleted ones', () => {
		assert.strictEqual(installedComponentPalette().length, BASE_COMPONENT_PALETTE.length);
		marketInstalledState.set(fileOf(DEFAULT_INSTALLED_COMPONENTS.filter(t => t !== 'python')));
		const toolbox = installedComponentPalette().map(i => i.type);
		assert.ok(!toolbox.includes('python'), 'deleted Python is not in the template / Freestyle toolbox');
		assert.ok(!toolbox.includes('browser'), 'Browser (not a default) is not in the toolbox');
		assert.ok(toolbox.includes('shell'));
		assert.ok(BASE_COMPONENT_PALETTE.some(i => i.type === 'python'), 'the full palette (used to open existing cards) keeps it');
		const nodes = filterInstalledComponents(getNodeComponentPalette(), i => i.compType).map(i => i.compType);
		assert.ok(!nodes.includes('python') && !nodes.includes('browser') && nodes.includes('shell'), 'workflow Node Components too');
	});

	test('AI: a card of a component that is not installed installs it; the result lists what was installed', async () => {
		marketInstalledState.set(fileOf(DEFAULT_INSTALLED_COMPONENTS));
		const calls: IMarketItemRef[][] = [];
		setMarketInstaller({
			install: async refs => {
				calls.push([...refs]);
				const cur: string[] = [...DEFAULT_INSTALLED_COMPONENTS, ...refs.map(r => r.id)];
				marketInstalledState.set(fileOf(cur));
				return [...refs];
			}
		});
		const res = await ensureComponentsInstalled(['browser', 'python', 'Browser', 'no_such_type', undefined]);
		assert.deepStrictEqual(res.installed, ['browser']);
		assert.deepStrictEqual(calls, [[{ kind: 'component', id: 'browser' }]]);
		assert.ok(marketInstalledState.isComponentInstalled('browser'));
		assert.deepStrictEqual((await ensureComponentsInstalled(['browser'])).installed, [], 'already installed: nothing to do');
		assert.strictEqual(installedComponentsSentence(['browser']), 'Installed from the Market because the new cards use it: Browser (Web Application).');
		assert.strictEqual(installedComponentsSentence([]), '');
	});

	test('AI: a failing install is reported (no throw); without an installer nothing happens', async () => {
		marketInstalledState.set(fileOf(['text']));
		assert.deepStrictEqual(await ensureComponentsInstalled(['git']), { installed: [] });
		setMarketInstaller({ install: async () => { throw new Error('disk full'); } });
		const res = await ensureComponentsInstalled(['git']);
		assert.deepStrictEqual(res.installed, []);
		assert.match(res.error ?? '', /Could not install git from the Market\. Original error: disk full/);
	});

	test('edit_workflow operations: the card types it adds (add_card, update_card type, add_node cards)', () => {
		assert.deepStrictEqual(addedCardTypesOfWorkflowOps([
			{ op: 'add_node', id: 'a', cards: [{ type: 'browser' }, { type: 'python' }, {}] },
			{ op: 'add_card', node: 'a', type: 'git' },
			{ op: 'update_card', node: 'a', card: 'x', type: 'ssh' },
			{ op: 'update_card', node: 'a', card: 'x', title: 'only a title' },
			{ op: 'move_card', node: 'a', card: 'x', to_node: 'b' },
			null
		]).sort(), ['browser', 'git', 'python', 'ssh']);
		assert.deepStrictEqual(addedCardTypesOfWorkflowOps(undefined), []);
	});

	test('where a component is used: template cards (incl. Container sub-fields) and workflow canvases', () => {
		assert.ok(fieldsUseComponent([{ type: 'text' }, { type: 'Python' }], 'python'));
		assert.ok(fieldsUseComponent([{ type: 'dynamic_list', itemFields: [{ type: 'time' }] }], 'time'));
		assert.ok(!fieldsUseComponent([{ type: 'text' }], 'python'));
		assert.ok(!fieldsUseComponent(undefined, 'python'));
		const canvas = { nodes: [{ id: 'n1', pipeline: [{ id: 's', component: { type: 'browser' } }] }, { id: 'n2' }] };
		assert.ok(canvasUsesComponent(canvas, 'browser'));
		assert.ok(!canvasUsesComponent(canvas, 'python'));
		assert.ok(!canvasUsesComponent('garbage', 'python'));
	});

	test('Delete confirmation text says how many use it and that they keep working; nothing to say when unused', () => {
		assert.match(deleteConfirmDetail(3, 0)!, /^3 templates use it\. They keep working/);
		assert.match(deleteConfirmDetail(1, 0)!, /^1 template uses it\. It keeps working/);
		assert.match(deleteConfirmDetail(2, 1)!, /^2 templates and 1 workflow use it\. They keep working/);
		assert.strictEqual(deleteConfirmDetail(0, 0), undefined);
		assert.strictEqual(DELETED_COMPONENT_NOTICE, 'This component is deleted. It still works here; get it again in the Market to add new ones.');
	});
});
