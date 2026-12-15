/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { DEFAULT_INSTALLED_COMPONENTS, IInstalledFile, marketInstalledState, setMarketInstaller } from '../../../market/common/marketInstalled.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { GenerateCustomModuleTool, ListCustomModulesTool, newCardComponentTypes } from '../../browser/tools/customModuleTools.js';

/*
 * UI-153 (ANYAG-0755): the AI may use any component. A template card of a component that is not installed (deleted in
 * the Market, or never installed) installs it, and the tool result says installed: [...]. The list tool shows the
 * installed components as base_primitives and the others as not_installed_components.
 */

function fileOf(ids: readonly string[]): IInstalledFile {
	return { version: 1, installed: ids.map(id => ({ kind: 'component', id })), updatedAt: '' };
}

function tools(stored: ICustomModule[]) {
	const saved: ICustomModule[][] = [];
	const modules = {
		getCustomModules: async () => JSON.parse(JSON.stringify(stored)),
		getCompositeComponents: async () => [],
		saveCustomModules: async (mods: ICustomModule[]) => { saved.push(JSON.parse(JSON.stringify(mods))); },
		openSchemaDesigner: async () => { }
	} as unknown as ICustomModulesService;
	const explorer = { getWorkspaces: async () => [] } as unknown as IWorkspacesExplorerService;
	return { gen: new GenerateCustomModuleTool(modules, explorer), list: new ListCustomModulesTool(modules, explorer), saved };
}

async function invoke(tool: GenerateCustomModuleTool | ListCustomModulesTool, parameters: object): Promise<IToolResult> {
	return tool.invoke({ parameters } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
}

function json(result: IToolResult) {
	const part = result.content[0];
	return JSON.parse(part && part.kind === 'text' ? part.value : '{}');
}

const NOTES: ICustomModule = {
	id: 'notes', name: 'Notes', color: '#10b981',
	fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'old_py', label: 'Old Py', type: 'python', pythonCode: 'OUTPUT = 1' }]
};

suite('UI-153 AI tools: a not-installed component is installed automatically', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let installs: string[][] = [];
	setup(() => {
		installs = [];
		marketInstalledState.set(fileOf(DEFAULT_INSTALLED_COMPONENTS.filter(t => t !== 'python')));
		setMarketInstaller({
			install: async refs => {
				installs.push(refs.map(r => r.id));
				marketInstalledState.set(fileOf([...marketInstalledState.installedComponents(), ...refs.map(r => r.id)]));
				return [...refs];
			}
		});
	});
	teardown(() => {
		marketInstalledState.set(undefined);
		setMarketInstaller(undefined);
	});

	test('generate: a new Browser card installs Browser; installed: ["browser"] and tell_the_user say so', async () => {
		const { gen, saved } = tools([JSON.parse(JSON.stringify(NOTES))]);
		const res = json(await invoke(gen, {
			module_id: 'notes', auto_open: false,
			fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'old_py', label: 'Old Py', type: 'python' }, { id: 'site', label: 'Site', type: 'browser' }]
		}));
		assert.strictEqual(res.status, 'success', JSON.stringify(res));
		assert.strictEqual(saved.length, 1);
		assert.deepStrictEqual(res.installed, ['browser']);
		assert.match(res.tell_the_user, /Installed from the Market because the new cards use it: Browser \(Web Application\)\./);
		assert.deepStrictEqual(installs, [['browser']], 'the unchanged (deleted) Python card is NOT re-installed');
		assert.ok(marketInstalledState.isComponentInstalled('browser'));
		assert.ok(!marketInstalledState.isComponentInstalled('python'));
	});

	test('generate: only installed components used -> no installed field, nothing installed', async () => {
		const { gen } = tools([]);
		const res = json(await invoke(gen, { module_id: 'plain', module_name: 'Plain', auto_open: false, fields: [{ id: 'a', label: 'A', type: 'text' }] }));
		assert.strictEqual(res.status, 'success', JSON.stringify(res));
		assert.strictEqual(res.installed, undefined);
		assert.deepStrictEqual(installs, []);
	});

	test('newCardComponentTypes: new cards, cards given another type, new Container sub-fields', () => {
		const before = [{ id: 'a', label: 'A', type: 'text' as const }, { id: 'l', label: 'L', type: 'dynamic_list' as const, itemFields: [{ id: 's1', label: 'S1', type: 'text' as const }] }];
		const after = [
			{ id: 'a', label: 'A', type: 'time' as const },
			{ id: 'l', label: 'L', type: 'dynamic_list' as const, itemFields: [{ id: 's1', label: 'S1', type: 'text' as const }, { id: 's2', label: 'S2', type: 'datetime' as const }] },
			{ id: 'g', label: 'G', type: 'git' as const }
		];
		assert.deepStrictEqual(newCardComponentTypes(before, after).sort(), ['datetime', 'git', 'time']);
		assert.deepStrictEqual(newCardComponentTypes(after, after), []);
	});

	test('list: base_primitives has the installed components only; not_installed_components the others', async () => {
		const { list } = tools([]);
		const res = json(await invoke(list, {}));
		const base = (res.base_primitives as { type: string }[]).map(p => p.type);
		const missing = (res.not_installed_components as { type: string }[]).map(p => p.type);
		assert.ok(!base.includes('python') && !base.includes('browser') && base.includes('shell'), base.join(','));
		assert.ok(missing.includes('python') && missing.includes('browser') && !missing.includes('shell'), missing.join(','));
		assert.match(res.not_installed_hint, /installs it automatically/);
		const desc = list.getToolData().modelDescription;
		assert.match(desc, /not_installed_components/);
	});
});
