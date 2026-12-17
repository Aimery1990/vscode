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
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { describeWorkflowTicketTemplates, planTemplateInputs, ticketTemplatesHint } from '../../../workflowsManager/common/workflowTemplateInputs.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { GenerateCustomModuleTool } from '../../browser/tools/customModuleTools.js';
import { findUndefinedCardVariables, inputCandidateNames, setInCodeSentences, undefinedVariableNames } from '../../common/selfContainedInputs.js';
import { parseTemplateYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * CI-165 follow-up:
 * 1. A {name} that another card of the template sets only INSIDE its Python / Shell code is not an Input (a card passes
 *    on only its result): it is never added to Inputs; the AI is told to publish it from that card or fix the reference.
 * 2. A template that exists both as a workspace's own copy and globally: Create Tickets uses the workspace copy, so the
 *    fix (anyagent_generate_custom_module storage_scope "workspace") changes that copy; get_workflow's hint says so.
 */
suite('CI-165 follow-up: names set inside code; the workspace copy is the one fixed', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const title: ICustomField = { id: 'title', label: 'Title', type: 'text', required: true };
	const py: ICustomField = { id: 'compute_total', label: 'Compute Total', type: 'python', pythonCode: 'total = days * daily_cost\nOUTPUT = total' };
	const out: ICustomField = { id: 'results', label: 'Results', type: 'output', outputSpecs: [{ fieldKey: 'total', label: 'total', enabled: true, isCustom: true, sourceExpression: '{total}' }] };

	suite('pure', () => {
		ensureNoDisposablesAreLeakedInTestSuite();

		test('a name assigned in another card\'s Python code is not an Input candidate; the sentence says how to publish it', () => {
			const fields = [title, { id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'a', name: 'days' }, { id: 'b', name: 'daily_cost' }] } as ICustomField, py, out];
			const cards = findUndefinedCardVariables(fields);
			assert.deepStrictEqual(cards.map(c => [c.fieldLabel, c.variables, c.setInCode]), [['Results', ['total'], [{ name: 'total', card: 'Compute Total', cardVariable: 'calc_total' }]]]);
			assert.deepStrictEqual(undefinedVariableNames(cards), ['total'], 'the UI warning still names it (the run would fail)');
			assert.deepStrictEqual(inputCandidateNames(cards), []);
			const [sentence] = setInCodeSentences(cards);
			assert.strictEqual(sentence, 'Card "Results" uses {total}, but {total} is only set inside the code of card "Compute Total", and a card passes on only its result (OUTPUT in Python, the printed output in Shell), so it is not an Input either. Publish it from that card: set the card\'s Variable Name (outputVariableName) to "total" and make its result that value, or change the reference to the card\'s variable {calc_total}.');
			const plan = planTemplateInputs(fields);
			assert.strictEqual(plan.fields, undefined, 'CI-164 does not add it either');
			assert.match(String(plan.refused), /only set inside the code of card "Compute Total"/);
		});

		test('Shell assignments count too; a published variable or a truly unknown name behaves as before', () => {
			const sh: ICustomField = { id: 'sh', label: 'Build', type: 'shell', shellScript: 'export REPORT_PATH=/tmp/r.txt\nCOUNT=3\necho done' };
			const prompt: ICustomField = { id: 'p', label: 'Ask', type: 'prompt', defaultContent: 'Read {REPORT_PATH} and {count}; city {city}.' };
			const cards = findUndefinedCardVariables([title, sh, prompt]);
			assert.deepStrictEqual(cards[0].setInCode!.map(x => x.name), ['REPORT_PATH', 'count']);
			assert.deepStrictEqual(inputCandidateNames(cards), ['city']);
			const published: ICustomField = { ...py, outputVariableName: 'total' };
			assert.deepStrictEqual(findUndefinedCardVariables([title, published, out]), [], 'the card publishes {total}: nothing missing');
			assert.deepStrictEqual(findUndefinedCardVariables([title, { ...py, disabled: true }, out])[0].setInCode, undefined, 'a disabled card sets nothing');
		});

		test('get_workflow report: a workspace copy is storage workspace and the hint adds storage_scope "workspace"; code-only names are listed, not Inputs', () => {
			const flow = { nodes: [{ id: 'mk', label: 'Make', pipeline: [{ id: 's', component: { id: 'c1', label: 'Create', type: 'create_tickets', wfTicketType: 'spec' } }, { id: 's2', component: { id: 'c2', label: 'Create Budget', type: 'create_tickets', wfTicketType: 'budget' } }] }], links: [] };
			const agent: ICustomField = { id: 'ag', label: 'Agent', type: 'ai_agent', agentGoal: 'Spec {project_name}' } as ICustomField;
			const report = describeWorkflowTicketTemplates(flow, [
				{ id: 'spec', name: 'Spec', storageScope: 'global', copy: 'workspace', fields: [title, agent] },
				{ id: 'budget', name: 'Budget', fields: [title, py, out] }
			]);
			assert.deepStrictEqual(report.map(r => [r.template, r.storage, r.missing_inputs, r.status]), [['spec', 'workspace', ['project_name'], 'missing_inputs'], ['budget', 'global', [], 'missing_inputs']]);
			assert.strictEqual(report[1].set_only_inside_code?.length, 1);
			const hint = ticketTemplatesHint(report, 'ALP')!;
			assert.ok(hint.includes('e.g. {"workspace_id": "ALP", "module_id": "spec", "storage_scope": "workspace"}'), hint);
			assert.match(hint, /spec is this workspace's own copy \(storage: workspace\), which Create Tickets uses/);
			assert.match(hint, /Template budget uses a name another card sets only inside its code/);
			assert.match(hint, /Templates to fix: spec\. Change only these templates\./);
		});
	});

	suite('anyagent_generate_custom_module', () => {
		const disposables = new DisposableStore();
		let fileService: FileService;
		let svc: CustomModulesService;
		const wsA = URI.file('/w/alpha');
		const globalFile = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type/spec.yaml');
		const copyA = URI.joinPath(wsA, '.agents', 'entity_type', 'spec.yaml');
		const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: wsA.toString(), isCurrent: true }];
		const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
		const run = (parameters: object): Promise<IToolResult> => new GenerateCustomModuleTool(svc, explorer).invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));
		const read = async (u: URI) => (await fileService.readFile(u)).value.toString();
		const yaml = (name: string, goal: string) => `id: spec\nname: ${name}\ncolor: "#10b981"\nicon: tag\nfields:\n  - id: title\n    label: Title\n    type: text\n  - id: ag\n    label: Agent\n    type: ai_agent\n    agentGoal: "${goal}"\n`;

		setup(async () => {
			fileService = disposables.add(new FileService(new NullLogService()));
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			svc = disposables.add(new CustomModulesService(
				fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
				{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
				explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
			));
			await fileService.writeFile(globalFile, VSBuffer.fromString(yaml('Spec Global', 'Global {project_name}')));
			await fileService.writeFile(copyA, VSBuffer.fromString(yaml('Spec Copy', 'Copy {project_name} on {technology_stack}')));
		});
		teardown(() => disposables.clear());
		ensureNoDisposablesAreLeakedInTestSuite();

		test('a new template whose Output reads a name set inside a Python card is refused with the plain fix; nothing saved, no Input added', async () => {
			const res = await run({ module_id: 'trip', module_name: 'Trip', auto_open: false, fields: [{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ name: 'days' }, { name: 'daily_cost' }] }, { id: 'compute_total', label: 'Compute Total', type: 'python', config: { pythonCode: 'total = days * daily_cost\nOUTPUT = total' } }, { id: 'results', label: 'Results', type: 'output', outputSpecs: [{ label: 'total', sourceExpression: '{total}' }] }] });
			assert.match(String(res.toolResultError), /^Nothing was saved\. Card "Results" uses \{total\}, but \{total\} is only set inside the code of card "Compute Total".*set the card's Variable Name \(outputVariableName\) to "total"/);
			assert.ok(!(await svc.getCustomModules(wsA)).some(m => m.id === 'trip'));
			const fixed = json(await run({ module_id: 'trip', module_name: 'Trip', auto_open: false, fields: [{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ name: 'days' }, { name: 'daily_cost' }] }, { id: 'compute_total', label: 'Compute Total', type: 'python', config: { pythonCode: 'total = days * daily_cost\nOUTPUT = total', outputVariableName: 'total' } }, { id: 'results', label: 'Results', type: 'output', outputSpecs: [{ label: 'total', sourceExpression: '{total}' }] }] }));
			assert.strictEqual(fixed.action, 'created');
			assert.deepStrictEqual(fixed.changes.inputs_added, []);
		});

		test('storage_scope "workspace" changes the workspace\'s own copy (based on the copy) and leaves the global template alone', async () => {
			const globalBefore = await read(globalFile);
			const res = json(await run({ workspace_id: 'ALP', module_id: 'spec', storage_scope: 'workspace' }));
			assert.strictEqual(res.action, 'updated');
			assert.deepStrictEqual(res.changes.inputs_added.map((a: { name: string }) => a.name), ['project_name', 'technology_stack'], 'the copy\'s own cards are checked');
			const copy = parseTemplateYaml(await read(copyA)) as { name: string; fields: ICustomField[] };
			assert.strictEqual(copy.name, 'Spec Copy');
			assert.deepStrictEqual(copy.fields!.filter(f => f.type === 'parameters').flatMap(f => f.parameters!.map(p => p.name)), ['project_name', 'technology_stack']);
			assert.strictEqual(await read(globalFile), globalBefore);
			assert.ok(!(await fileService.exists(URI.file('/w/alpha/.agents/entity_types/spec.yaml'))));
		});

		test('without storage_scope the global template is changed as before (CI-84); the copy is untouched', async () => {
			const copyBefore = await read(copyA);
			const res = json(await run({ workspace_id: 'ALP', module_id: 'spec' }));
			assert.deepStrictEqual(res.changes.inputs_added.map((a: { name: string }) => a.name), ['project_name']);
			assert.strictEqual(await read(copyA), copyBefore);
			assert.match(await read(globalFile), /project_name/);
		});
	});
});
