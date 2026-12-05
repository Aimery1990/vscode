/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolImpl, IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { GenerateCustomModuleTool, ListCustomModulesTool, ToggleCustomModuleStatusTool } from '../../browser/tools/customModuleTools.js';

/*
 * CI-125: the template tools take workspace_id strictly. Omitted: the current workspace (as before); an exact code, ID
 * or name: that workspace; an unknown value: an error listing the known workspaces, and nothing is read or written.
 */
suite('CI-125 template tools: an unknown workspace_id is an error', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const alpha = URI.file('/w/alpha');
	const beta = URI.file('/w/beta');
	const explorer = { getWorkspaces: async () => [{ uri: alpha, name: 'Alpha', code: 'ALP', id: 'a1', isCurrent: true }, { uri: beta, name: 'Beta', code: 'BET', id: 'b1' }] } as unknown as IWorkspacesExplorerService;
	const stored = (): ICustomModule[] => [{ id: 'expense', name: 'Expense', color: '#10b981', fields: [{ id: 'title', label: 'Title', type: 'text' }] }];
	function services() {
		const reads: (string | undefined)[] = [];
		const writes: (string | undefined)[] = [];
		const modules = {
			getCustomModules: async (ws?: URI) => { reads.push(ws?.path); return stored(); },
			getCompositeComponents: async () => [],
			saveCustomModules: async (_m: ICustomModule[], ws?: URI) => { writes.push(ws?.path); },
			openSchemaDesigner: async () => { }
		} as unknown as ICustomModulesService;
		return { modules, reads, writes };
	}
	const run = (tool: IToolImpl, parameters: object): Promise<IToolResult> => tool.invoke({ parameters } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const unknownError = /^Unknown workspace_id 'gamma'\. .*Known workspaces: ALP \/ Alpha; BET \/ Beta\. Omit workspace_id to use the current workspace\.$/;
	const descOf = (tool: { getToolData(): { inputSchema?: { properties?: Record<string, unknown> } } }) => String((tool.getToolData().inputSchema?.properties?.workspace_id as { description?: string }).description);
	const rule = /Omitted: the current workspace\..*an unknown value is an error that lists the known workspaces/;

	test('ANYAG-0391 listCustomModules: omitted = current, a code = that workspace, unknown = error', async () => {
		const s = services();
		const tool = new ListCustomModulesTool(s.modules, explorer);
		assert.strictEqual((await run(tool, {})).toolResultError, undefined);
		assert.strictEqual((await run(tool, { workspace_id: 'bet' })).toolResultError, undefined);
		assert.deepStrictEqual(s.reads, [alpha.path, beta.path]);
		const bad = await run(tool, { workspace_id: 'gamma' });
		assert.match(String(bad.toolResultError), unknownError);
		assert.strictEqual(s.reads.length, 2, 'nothing read for an unknown workspace');
		assert.match(descOf(tool), rule);
	});

	test('ANYAG-0392 generateCustomModule: unknown workspace_id is an error and nothing is saved', async () => {
		const s = services();
		const tool = new GenerateCustomModuleTool(s.modules, explorer);
		const bad = await run(tool, { module_id: 'expense', auto_open: false, workspace_id: 'gamma', fields: [{ id: 'title', label: 'Title', type: 'text' }] });
		assert.match(String(bad.toolResultError), unknownError);
		assert.match(String(bad.toolResultError), /Nothing was created or changed\./);
		assert.deepStrictEqual(s.writes, []);
		assert.strictEqual((await run(tool, { module_id: 'expense', auto_open: false, workspace_id: 'Beta', fields: [{ id: 'title', label: 'Title', type: 'text' }] })).toolResultError, undefined);
		assert.strictEqual((await run(tool, { module_id: 'expense', auto_open: false, fields: [{ id: 'title', label: 'Title', type: 'text' }] })).toolResultError, undefined);
		assert.deepStrictEqual(s.writes, [beta.path, alpha.path]);
		assert.match(descOf(tool), rule);
	});

	test('ANYAG-0393 toggleCustomModuleStatus: unknown workspace_id is an error and nothing is changed', async () => {
		const s = services();
		const tool = new ToggleCustomModuleStatusTool(s.modules, explorer);
		const bad = await run(tool, { module_id: 'expense', action: 'disable', workspace_id: 'gamma' });
		assert.match(String(bad.toolResultError), unknownError);
		assert.match(String(bad.toolResultError), /Nothing was changed\./);
		assert.deepStrictEqual([s.reads, s.writes], [[], []]);
		assert.strictEqual((await run(tool, { module_id: 'expense', action: 'disable', workspace_id: 'ALP' })).toolResultError, undefined);
		assert.strictEqual((await run(tool, { module_id: 'expense', action: 'enable' })).toolResultError, undefined);
		assert.deepStrictEqual(s.reads, [alpha.path, alpha.path]);
		assert.match(descOf(tool), rule);
	});
});
