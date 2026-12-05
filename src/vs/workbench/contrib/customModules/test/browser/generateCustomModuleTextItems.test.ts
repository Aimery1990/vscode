/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';

/*
 * CI-121 / ANYAG-0381: generateCustomModule keeps one list item per line in the prose it writes (type_definition,
 * type_prompt, card texts); code settings are never touched.
 */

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

function json(result: IToolResult) {
	const part = result.content[0];
	return JSON.parse(part && part.kind === 'text' ? part.value : '{}');
}

suite('ANYAG-0381 generateCustomModule: one list item per line in AI prose (CI-121)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the schema states the rule for type_definition, type_prompt and card texts', () => {
		const props = createTool([]).tool.getToolData().inputSchema!.properties!;
		const rule = /one item per line using a real newline \(\\n\); never '<br>'/;
		assert.match(String(props.type_definition.description), rule);
		assert.match(String(props.type_prompt.description), rule);
		const card = (props.fields.items as { properties: Record<string, { description?: string }> }).properties;
		assert.match(String(card.config.description), /Card texts the user reads \(defaultContent of text \/ textarea \/ prompt \/ tts, defaultUserPrompt, defaultUserPrompts\): Multi-item text/);
	});

	test('type_definition, type_prompt and prose card defaults are normalized and reported; code is not', async () => {
		const { tool, saved } = createTool([]);
		const res = json(await invoke(tool, {
			module_id: 'review', module_name: 'Review', auto_open: false,
			type_definition: 'Used for: 1. code review 2. design review',
			type_prompt: 'Check:<br>1) tests<br>2) docs',
			fields: [
				{ id: 'notes', label: 'Notes', type: 'textarea', config: { defaultContent: '（1）背景（2）结论' } },
				{ id: 'ask', label: 'Ask', type: 'prompt', config: { defaultContent: 'Rules: 1. short 2. exact', defaultUserPrompt: 'Review {notes}', defaultUserPrompts: ['a<br>b', 'plain'] } },
				{ id: 'calc', label: 'Calc', type: 'python', config: { pythonCode: 'print("1. a 2. b<br>")' } }
			]
		}));
		assert.strictEqual(res.status, 'success');
		const mod = saved[0][0];
		assert.strictEqual(mod.description, 'Used for:\n1. code review\n2. design review');
		assert.strictEqual(mod.prompt, 'Check:\n1) tests\n2) docs');
		const field = (id: string) => mod.fields!.find(f => f.id === id) as ICustomField;
		assert.strictEqual(field('notes').defaultContent, '（1）背景\n（2）结论');
		assert.strictEqual(field('ask').defaultContent, 'Rules:\n1. short\n2. exact');
		assert.strictEqual(field('ask').defaultUserPrompt, 'Review {notes}');
		assert.deepStrictEqual(field('ask').defaultUserPrompts, ['a\nb', 'plain']);
		assert.strictEqual(field('calc').pythonCode, 'print("1. a 2. b<br>")');
		assert.deepStrictEqual(res.text_normalized, ['fields[0].defaultContent', 'fields[1].defaultContent', 'fields[1].defaultUserPrompts[0]', 'type_definition', 'type_prompt']);
	});

	test('kept settings of an existing template are not rewritten; clean input reports nothing', async () => {
		const existing: ICustomModule = {
			id: 'review', name: 'Review', color: '#10b981', description: 'old 1. a 2. b', prompt: 'p<br>q',
			fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'notes', label: 'Notes', type: 'textarea', defaultContent: '1. a 2. b' }]
		};
		const { tool, saved } = createTool([existing]);
		const res = json(await invoke(tool, { module_id: 'review', auto_open: false, color: '#3b82f6' }));
		assert.strictEqual(res.text_normalized, undefined);
		assert.strictEqual(saved[0][0].description, 'old 1. a 2. b');
		assert.strictEqual(saved[0][0].prompt, 'p<br>q');
		assert.strictEqual(saved[0][0].fields![1].defaultContent, '1. a 2. b');
	});
});
