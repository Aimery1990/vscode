/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';

/** The template as saved on disk before the AI's edit. */
function savedTemplate(): ICustomModule {
	return {
		id: 'test-case',
		name: 'Test Case',
		color: '#10b981',
		fields: [
			{ id: 'title', label: 'Title', type: 'text', required: true },
			{ id: 'result', label: 'Result', type: 'select', options: ['Pass', 'Fail'] },
			{ id: 'notes', label: 'Notes', type: 'textarea' }
		]
	};
}

function createTool(stored: ICustomModule[]) {
	const saved: ICustomModule[][] = [];
	const modules = {
		getCustomModules: async () => JSON.parse(JSON.stringify(stored)),
		saveCustomModules: async (mods: ICustomModule[]) => { saved.push(JSON.parse(JSON.stringify(mods))); },
		openSchemaDesigner: async () => { }
	} as unknown as ICustomModulesService;
	const explorer = { getWorkspaces: async () => [] } as unknown as IWorkspacesExplorerService;
	return { tool: new GenerateCustomModuleTool(modules, explorer), saved };
}

async function invoke(tool: GenerateCustomModuleTool, parameters: object): Promise<IToolResult> {
	return tool.invoke({ parameters } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
}

function textOf(result: IToolResult): string {
	const part = result.content[0];
	return part && part.kind === 'text' ? part.value : '';
}

suite('anyagent_generate_custom_module keeps the names of existing components (CI-82)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('an existing field renamed by the AI keeps its saved name; a new field takes the AI\'s name', async () => {
		const { tool, saved } = createTool([savedTemplate()]);
		const result = await invoke(tool, {
			module_id: 'test-case',
			auto_open: false,
			fields: [
				{ id: 'result', label: 'Outcome', type: 'select', options: ['Pass', 'Fail'] },
				{ id: 'notes', label: 'Notes', type: 'textarea' },
				{ id: 'reviewer_comment', label: 'Reviewer Comment', type: 'textarea' }
			]
		});
		assert.strictEqual(result.toolResultError, undefined, textOf(result));
		const written = saved[0].find(m => m.id === 'test-case');
		assert.deepStrictEqual(written?.fields?.map(f => `${f.id}:${f.label}`), ['title:Title', 'result:Result', 'notes:Notes', 'reviewer_comment:Reviewer Comment']);
		const note = 'Component "Result" kept its name: names of existing components can\'t be changed.';
		assert.deepStrictEqual(JSON.parse(textOf(result)).notes, [note]);
		assert.ok(String(result.toolResultMessage).includes(note));
	});

	test('a brand-new template is named as the AI says (nothing saved yet)', async () => {
		const { tool, saved } = createTool([]);
		const result = await invoke(tool, {
			module_id: 'expense',
			module_name: 'Expense',
			auto_open: false,
			fields: [{ id: 'amount', label: 'Total Amount', type: 'number' }]
		});
		assert.strictEqual(result.toolResultError, undefined, textOf(result));
		assert.deepStrictEqual(saved[0][0].fields?.map(f => f.label), ['Title', 'Inputs', 'Total Amount', 'Output'], 'CI-166: plus the default Inputs and Output cards');
		assert.strictEqual(JSON.parse(textOf(result)).notes, undefined);
	});
});
