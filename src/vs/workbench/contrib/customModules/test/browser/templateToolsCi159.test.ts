/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { findUnresolvedTemplateVariables } from '../../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';
import { extractVariableReferences } from '../../common/selfContainedInputs.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * CI-159: generateCustomModule makes a template self-contained: {variables} its runnable cards use that no Input or card
 * defines are added to the Inputs card (created when absent) and reported; {x.y} of an undefined x is refused.
 */
suite('CI-159 generateCustomModule adds missing variables to Inputs', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	let svc: CustomModulesService;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsA = URI.file('/w/alpha');
	const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: wsA.toString(), isCurrent: true }];
	const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
	const run = (parameters: object): Promise<IToolResult> => new GenerateCustomModuleTool(svc, explorer).invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));
	const read = async (u: URI) => (await fileService.readFile(u)).value.toString();
	const agentCard = { id: 'ai_agent_1', label: 'Generate Spec (AI Agent)', type: 'ai_agent', config: { agentGoal: 'Write the spec for {project_name} ({technology_stack}), type {spec_type}.' } };
	const specType = { id: 'spec_type', label: 'Spec Type', type: 'select', options: ['Requirements Analysis', 'System Design Document'] };

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a new template whose AI Agent uses {project_name}: an Inputs card is created with the missing names and reported', async () => {
		const res = await run({ module_id: 'spec', module_name: 'Spec', auto_open: false, fields: [specType, agentCard], input_defaults: { technology_stack: 'TypeScript', unused_name: 'x' } });
		assert.strictEqual(res.toolResultError, undefined);
		const data = json(res);
		assert.deepStrictEqual(data.changes.inputs_added, [
			{ name: 'project_name', used_by: ['Generate Spec (AI Agent)'] },
			{ name: 'technology_stack', default: 'TypeScript', used_by: ['Generate Spec (AI Agent)'] }
		]);
		assert.ok(data.changes.cards.added.some((c: string) => /^Inputs \(inputs, parameters\)$/.test(c)), JSON.stringify(data.changes.cards));
		assert.ok(data.changes.ignored.some((s: string) => s.startsWith('input_defaults.unused_name: not used')));
		const inputs = data.module.fields.find((f: { type: string }) => f.type === 'parameters');
		assert.deepStrictEqual(data.module.fields.map((f: { id: string }) => f.id), ['title', 'inputs', 'spec_type', 'ai_agent_1', 'output'], 'CI-166: the default Output card is last');
		assert.deepStrictEqual(inputs.parameters.map((p: { name: string; defaultValue: string }) => [p.name, p.defaultValue]), [['project_name', ''], ['technology_stack', 'TypeScript']]);
		assert.match(inputs.parameters[0].description, /^Used by \{project_name\} in "Generate Spec \(AI Agent\)"\./);
		assert.match(res.content.map(c => (c as { value: string }).value).join(' '), /./);
		const yaml = await read(URI.joinPath(globalDir, 'spec.yaml'));
		assert.match(yaml, /name: project_name/);
		assert.match(yaml, /name: technology_stack/);
	});

	test('an existing Inputs card gets only the missing names; a self-contained template gets nothing', async () => {
		const withInputs = { id: 'params', label: 'Project Inputs', type: 'parameters', parameters: [{ name: 'project_name', defaultValue: 'Shop', description: 'Name' }] };
		const data = json(await run({ module_id: 'spec2', module_name: 'Spec 2', auto_open: false, fields: [withInputs, specType, agentCard] }));
		assert.deepStrictEqual(data.changes.inputs_added.map((a: { name: string }) => a.name), ['technology_stack']);
		const params = data.module.fields.find((f: { id: string }) => f.id === 'params').parameters;
		assert.deepStrictEqual(params.map((p: { name: string; defaultValue: string }) => [p.name, p.defaultValue]), [['project_name', 'Shop'], ['technology_stack', '']]);
		// again, unchanged cards: nothing more to add
		const again = json(await run({ module_id: 'spec2', type_prompt: 'x', auto_open: false }));
		assert.deepStrictEqual(again.changes.inputs_added, []);
		assert.strictEqual(again.changes.cards, 'unchanged (fields not sent: every card kept as it was)');
	});

	test('{x.y} of an undefined x is refused with a plain sentence listing what is missing; nothing is saved', async () => {
		const bad = await run({ module_id: 'spec3', module_name: 'Spec 3', auto_open: false, fields: [{ id: 'chk', label: 'Check Api', type: 'check', config: { checkValue: '{api.status} {limit}' } }] });
		assert.match(String(bad.toolResultError), /^Nothing was saved\. Card "Check Api" uses \{api\.status\}, but nothing on this ticket defines it.*Also used but not defined: \{limit\}/);
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'spec3.yaml'))));
	});

	test('an existing template with a missing variable is not given Inputs when it is read (warnings only)', async () => {
		const file = URI.joinPath(globalDir, 'old.yaml');
		const text = 'id: old\nname: Old\ncolor: "#10b981"\nfields:\n  - id: title\n    label: Title\n    type: text\n  - id: a\n    label: A\n    type: ai_agent\n    agentGoal: Use {missing_one}\n';
		await fileService.writeFile(file, VSBuffer.fromString(text));
		const mods = await svc.getCustomModules(wsA, { preferGlobal: true });
		const old = mods.find(m => m.id === 'old');
		assert.deepStrictEqual(old?.fields?.map(f => f.type), ['text', 'ai_agent']);
		assert.doesNotMatch(await read(file), /parameters/);
		assert.match(await read(file), /Use \{missing_one\}/);
	});

	test('the detection uses the run\'s placeholder syntax: the names the run reports unresolved', () => {
		const text = 'a {x} b {{y}} c @{z} d {w.k}';
		assert.deepStrictEqual(extractVariableReferences(text).map(r => r.text).sort(), findUnresolvedTemplateVariables(text, text).sort());
	});

	test('the description states the rule', () => {
		const tool = new GenerateCustomModuleTool(svc, explorer);
		const data = tool.getToolData();
		assert.match(String(data.modelDescription), /SELF-CONTAINED RULE/);
		assert.ok((data.inputSchema as { properties: Record<string, unknown> }).properties.input_defaults);
	});
});
