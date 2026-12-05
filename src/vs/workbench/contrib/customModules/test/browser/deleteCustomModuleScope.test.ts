/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { DeleteCustomModuleTool, DeleteCustomModuleToolId } from '../../browser/tools/customModuleTools.js';

/*
 * ANYAG-0372: deleteCustomModule deletes same-named template files everywhere; workspace_id does not limit it. The
 * scope is unchanged (product decision pending); the tool says it plainly and returns every deleted file.
 */
suite('ANYAG-0372 deleteCustomModule states its scope', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the descriptions say workspace_id does not limit the deletion and show a deleted_files example', () => {
		const data = new DeleteCustomModuleTool({} as ICustomModulesService, {} as IWorkspacesExplorerService).getToolData();
		const wsDescription = String((data.inputSchema?.properties?.workspace_id as { description?: string }).description);
		assert.match(wsDescription, /It does NOT limit the deletion/);
		assert.match(wsDescription, /EVERY workspace, whatever workspace_id says/);
		assert.match(data.modelDescription, /workspace_id does not limit the deletion/);
		assert.match(data.modelDescription, /"deleted_files": \[/);
	});

	test('every deleted file is returned, in every workspace', async () => {
		const files = [URI.file('/tmp/home/.anyagent/entity_type/expense.yaml'), URI.file('/tmp/ws-a/.agents/entity_type/expense.yaml'), URI.file('/tmp/ws-b/.agents/entity_type/Expense.yml')];
		const modules = { deleteCustomModule: async () => files } as unknown as ICustomModulesService;
		const explorer = { getWorkspaces: async () => [{ uri: URI.file('/tmp/ws-a'), name: 'A', code: 'A', isCurrent: true }] } as unknown as IWorkspacesExplorerService;
		const res = await new DeleteCustomModuleTool(modules, explorer).invoke({ callId: 'c', toolId: DeleteCustomModuleToolId, parameters: { module_id: 'expense', workspace_id: 'A' }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const part = res.content[0];
		const out = JSON.parse(part && part.kind === 'text' ? part.value : '{}');
		assert.deepStrictEqual(out.deleted_files, files.map(f => f.fsPath));
		assert.match(out.message, /\(3 files\)/);
	});
});
