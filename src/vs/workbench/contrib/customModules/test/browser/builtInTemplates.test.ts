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
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { DEFAULT_STATUS_DEFINITIONS, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { resolveTicketTypeVisual } from '../../../workspacesExplorer/browser/ticketRowVisuals.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { buildTicketStatusInfo, DEFAULT_TICKET_STATUS_INFO } from '../../../workspacesExplorer/common/templateStatuses.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { DeleteCustomModuleTool, ToggleCustomModuleStatusTool } from '../../browser/tools/customModuleTools.js';
import { BUILT_IN_TEMPLATE_CATEGORY, BUILT_IN_TEMPLATE_IDS, BUILT_IN_TYPE_DEFINITIONS, BUILT_IN_TYPE_PROMPTS, WORKFLOW_BUILT_IN_DESCRIPTION, createBuiltInTemplate, isBuiltInCanvasTypeId, isBuiltInTemplateCategory, isBuiltInTemplateId, isRetiredTemplateId, materializeBuiltInTemplates, retiredTicketTypeCreateError } from '../../common/builtInTemplates.js';
import { templateContentHash } from '../../common/templateSnapshot.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

suite('built-in ticket type templates (CI-112)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ws = URI.file('/ws');
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const yamlNames = async () => ((await fileService.resolve(globalDir)).children ?? []).map(c => c.name).sort();
	let errors: string[];
	let svc: CustomModulesService;

	setup(async () => {
		errors = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: (m: string) => { errors.push(String(m)); } } as unknown as INotificationService,
			{ getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the built-in list: every picker type with a template; not Freestyle, Workflow, Sub-Workflow, Folder, File, user types', () => {
		assert.deepStrictEqual([...BUILT_IN_TEMPLATE_IDS], ['job', 'task', 'project', 'case', 'issue', 'note']);
		for (const id of ['JOB', 'Issue', 'note']) {
			assert.ok(isBuiltInTemplateId(id), id);
		}
		// CI-151: the old "AI Agent" type (agent) is retired, not built-in
		for (const id of ['agent', 'Agent', 'freestyle', 'workflow', 'sub_workflow', 'folder', 'file', 'workspace', 'test-case', 'workflow-agent', 'job-info', '', undefined]) {
			assert.ok(!isBuiltInTemplateId(id), String(id));
		}
		assert.ok(isBuiltInTemplateCategory('built-in') && isBuiltInTemplateCategory(` ${BUILT_IN_TEMPLATE_CATEGORY} `) && !isBuiltInTemplateCategory('Builtin'));
	});

	test('the default template reproduces the type without a template: fields, statuses (Error, Archived), texts, look', () => {
		for (const id of BUILT_IN_TEMPLATE_IDS) {
			const t = createBuiltInTemplate(id);
			assert.strictEqual(t.id, id);
			assert.deepStrictEqual(t.fields?.map(f => [f.id, f.type]), [['title', 'text'], ['description', 'textarea']], `${id}: Title and Description only`);
			assert.deepStrictEqual(t.statuses, DEFAULT_STATUS_DEFINITIONS, `${id}: the default statuses`);
			assert.ok(t.statuses?.some(s => s.id === 'error') && t.statuses?.some(s => s.id === 'archived'), `${id}: Error and Archived`);
			assert.strictEqual(t.description, BUILT_IN_TYPE_DEFINITIONS[id]);
			assert.strictEqual(t.prompt, BUILT_IN_TYPE_PROMPTS[id]);
			assert.ok(t.description && t.prompt);
			assert.strictEqual(t.version, 1);
			assert.strictEqual(t.versionHash, templateContentHash(t));
			assert.strictEqual(t.isDeprecated, false);
			// the Workspaces tree draws the type exactly as before (icon and colour of the built-in type)
			const before = resolveTicketTypeVisual(id, undefined);
			assert.deepStrictEqual([t.icon, t.color], [before.icon.id, before.color], `${id}: look`);
			// the ticket's status lifecycle is the system default it borrowed before
			const info = buildTicketStatusInfo(t.statuses);
			assert.deepStrictEqual(info.statuses, DEFAULT_TICKET_STATUS_INFO.statuses);
			assert.deepStrictEqual(info.options.map(o => [o.status, o.category]), DEFAULT_TICKET_STATUS_INFO.options.map(o => [o.status, o.category]));
			assert.deepStrictEqual([info.initialStatus, info.removedStatus], [DEFAULT_TICKET_STATUS_INFO.initialStatus, DEFAULT_TICKET_STATUS_INFO.removedStatus]);
			for (const s of ['Todo', 'Done', 'Error', 'Archived', 'Removed', 'Waiting for review']) {
				assert.deepStrictEqual([info.getCategory(s), info.getColor(s)], [DEFAULT_TICKET_STATUS_INFO.getCategory(s), DEFAULT_TICKET_STATUS_INFO.getColor(s)], `${id}: ${s}`);
			}
		}
		assert.throws(() => createBuiltInTemplate('workflow'));
		assert.throws(() => createBuiltInTemplate('agent'), 'CI-151: no built-in AI Agent template any more');
	});

	test('materialization writes only the missing templates and never overwrites an existing file', async () => {
		const ownTask = stringifyYaml({ id: 'task', name: 'Task', color: '#123456', icon: 'checklist', version: 7, fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'steps', label: 'Steps', type: 'textarea' }] }) + '\n';
		await fileService.writeFile(URI.joinPath(globalDir, 'task.yaml'), VSBuffer.fromString(ownTask));
		// a template with the id "note" in a file of another name counts as the note template
		await fileService.writeFile(URI.joinPath(globalDir, 'my-note.yml'), VSBuffer.fromString(stringifyYaml({ id: 'note', name: 'Note', color: '#2dd4bf', fields: [] }) + '\n'));
		await fileService.writeFile(URI.joinPath(globalDir, 'test-case.yaml'), VSBuffer.fromString(stringifyYaml({ id: 'test-case', name: 'Test Case', color: '#06b6d4', fields: [] }) + '\n'));

		const first = await materializeBuiltInTemplates(fileService, globalDir);
		assert.deepStrictEqual(first.failed, []);
		assert.deepStrictEqual(first.created.map(u => u.path.split('/').pop()).sort(), ['case.yaml', 'issue.yaml', 'job.yaml', 'project.yaml']);
		assert.strictEqual((await fileService.readFile(URI.joinPath(globalDir, 'task.yaml'))).value.toString(), ownTask, 'task.yaml untouched');
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'note.yaml'))), 'no second note template');
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'agent.yaml'))), 'CI-151: no AI Agent template is written');

		const issue = await read(URI.joinPath(globalDir, 'issue.yaml'));
		const expected = createBuiltInTemplate('issue');
		assert.deepStrictEqual([issue.id, issue.name, issue.icon, issue.color, issue.description, issue.prompt, issue.version, issue.storageScope], [expected.id, expected.name, expected.icon, expected.color, expected.description, expected.prompt, 1, 'global']);
		assert.deepStrictEqual(issue.fields, expected.fields);
		assert.deepStrictEqual(issue.statuses, expected.statuses);
		assert.strictEqual(templateContentHash(issue), expected.versionHash, 'the file holds exactly the default template');

		// edited by the user: a second run changes nothing
		const edited = { ...issue, fields: [...issue.fields!, { id: 'screenshots', label: 'Screenshots', type: 'attachment' }] };
		const editedText = stringifyYaml(edited) + '\n';
		await fileService.writeFile(URI.joinPath(globalDir, 'issue.yaml'), VSBuffer.fromString(editedText));
		const second = await materializeBuiltInTemplates(fileService, globalDir);
		assert.deepStrictEqual([second.created.length, second.failed.length], [0, 0]);
		assert.strictEqual((await fileService.readFile(URI.joinPath(globalDir, 'issue.yaml'))).value.toString(), editedText, 'edited template kept');
	});

	test('the service materializes lazily into an empty global folder and lists every built-in template once', async () => {
		const mods = await svc.getCustomModules(ws, { preferGlobal: true });
		assert.deepStrictEqual(mods.map(m => m.id).sort(), [...BUILT_IN_TEMPLATE_IDS].sort());
		assert.deepStrictEqual(await yamlNames(), BUILT_IN_TEMPLATE_IDS.map(id => `${id}.yaml`).sort());
		const again = await svc.getCustomModules(ws);
		assert.strictEqual(again.length, BUILT_IN_TEMPLATE_IDS.length, 'no duplicates on later reads');
		assert.deepStrictEqual(errors, []);
	});

	test('a built-in template cannot be deleted: service, a save that leaves it out, the AI tool', async () => {
		await svc.getCustomModules(ws, { preferGlobal: true });
		const issueFile = URI.joinPath(globalDir, 'issue.yaml');
		await assert.rejects(svc.deleteCustomModule('Issue', ws), /built-in ticket type: its template cannot be deleted/);
		assert.ok(await fileService.exists(issueFile));

		// a caller saving a list without the built-in templates (e.g. an AI tool) does not delete them
		await svc.saveCustomModules([{ id: 'mine', name: 'Mine', color: '#06b6d4', storageScope: 'global', fields: [{ id: 'title', label: 'Title', type: 'text' }] }], ws);
		assert.deepStrictEqual(await yamlNames(), [...BUILT_IN_TEMPLATE_IDS.map(id => `${id}.yaml`), 'mine.yaml'].sort());

		const tool = new DeleteCustomModuleTool(svc, { getWorkspaces: async () => [{ uri: ws, name: 'ws' }] } as unknown as IWorkspacesExplorerService);
		const invoke = (moduleId: string) => tool.invoke({ parameters: { module_id: moduleId } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const refused = await invoke('note');
		const text = JSON.parse(String((refused.content[0] as { value: string }).value)).error;
		assert.match(text, /^Refused: "Note" is a built-in ticket type: its template cannot be deleted/);
		assert.ok(await fileService.exists(URI.joinPath(globalDir, 'note.yaml')));

		// a user template is still deleted as before
		const ok = await invoke('mine');
		assert.match(String((ok.content[0] as { value: string }).value), /has been deleted/);
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'mine.yaml'))));
	});

	test('built-in templates are edited like any other: an explicit save with a new component makes v2', async () => {
		const mods = await svc.getCustomModules(ws, { preferGlobal: true });
		const issue: ICustomModule = JSON.parse(JSON.stringify(mods.find(m => m.id === 'issue')));
		issue.fields = [...issue.fields!, { id: 'screenshots', label: 'Screenshots', type: 'attachment' }];
		await svc.saveCustomModules(mods.map(m => m.id === 'issue' ? issue : m), ws);
		const saved = await read(URI.joinPath(globalDir, 'issue.yaml'));
		assert.deepStrictEqual([saved.version, saved.fields?.map(f => f.id).join()], [2, 'title,description,screenshots']);
	});

	test('workspace copies work for built-in templates: the copy wins in its workspace and is saved back to itself', async () => {
		await svc.getCustomModules(ws, { preferGlobal: true });
		const copyFile = URI.joinPath(ws, '.agents', 'entity_type', 'issue.yaml');
		const copy = { ...createBuiltInTemplate('issue'), storageScope: 'workspace', basedOnGlobalVersion: 1, fields: [...createBuiltInTemplate('issue').fields!, { id: 'severity', label: 'Severity', type: 'text' }] };
		await fileService.writeFile(copyFile, VSBuffer.fromString(stringifyYaml(copy) + '\n'));
		const inWs = (await svc.getCustomModules(ws)).find(m => m.id === 'issue')!;
		assert.deepStrictEqual(inWs.fields?.map(f => f.id), ['title', 'description', 'severity'], 'the workspace copy is the template there');
		const global = (await svc.getCustomModules(ws, { preferGlobal: true })).find(m => m.id === 'issue')!;
		assert.deepStrictEqual(global.fields?.map(f => f.id), ['title', 'description'], 'the designer edits the global one');
		const all = await svc.getCustomModules(ws);
		const edited: ICustomModule = JSON.parse(JSON.stringify(inWs));
		edited.fields = [...edited.fields!, { id: 'shots', label: 'Shots', type: 'attachment' }];
		await svc.saveCustomModules(all.map(m => m.id === 'issue' ? Object.assign(m, { fields: edited.fields }) : m), ws);
		assert.deepStrictEqual((await read(copyFile)).fields?.map(f => f.id), ['title', 'description', 'severity', 'shots'], 'saved to the copy');
		assert.deepStrictEqual((await read(URI.joinPath(globalDir, 'issue.yaml'))).fields?.map(f => f.id), ['title', 'description'], 'global untouched');
		await assert.rejects(svc.deleteCustomModule('issue', ws));
		assert.ok(await fileService.exists(copyFile));
	});

	test('"Built-in" is not a user category; built-in templates keep it', async () => {
		await svc.getCustomModules(ws, { preferGlobal: true });
		await svc.addCategory('built-in');
		assert.ok(errors.some(e => /reserved for the built-in ticket types/.test(e)));
		assert.ok(!(await svc.getCategories()).some(c => isBuiltInTemplateCategory(c)));
		await svc.setModuleCategory('job', 'Work');
		assert.strictEqual((await read(URI.joinPath(globalDir, 'job.yaml'))).category, undefined, 'a built-in template is not moved');
	});
	test('ANYAG-0354: deleting a template that does not exist is a tool error; a real delete lists the deleted files (CI-124: the global template only)', async () => {
		await svc.getCustomModules(ws, { preferGlobal: true });
		const otherWs = URI.file('/other');
		const svcTwo = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			{ getWorkspaces: async () => [{ uri: ws, name: 'ws' }, { uri: otherWs, name: 'other' }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		const yaml = VSBuffer.fromString('id: mine\nname: Mine\n');
		await fileService.writeFile(URI.joinPath(globalDir, 'mine.yaml'), yaml);
		await fileService.writeFile(URI.joinPath(otherWs, '.agents', 'entity_type', 'Mine.yml'), yaml);
		const tool = new DeleteCustomModuleTool(svcTwo, { getWorkspaces: async () => [{ uri: ws, name: 'ws' }, { uri: otherWs, name: 'other' }] } as unknown as IWorkspacesExplorerService);
		const invoke = (moduleId: string) => tool.invoke({ parameters: { module_id: moduleId, workspace_id: 'other' } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);

		const missing = await invoke('no_such_template');
		assert.match(String(missing.toolResultError), /Custom module 'no_such_template' was not found in workspace 'other': no template file named 'no_such_template.yaml' exists in .*\. Nothing was deleted/);

		const ok = await invoke('mine');
		assert.strictEqual(ok.toolResultError, undefined);
		const result = JSON.parse(String((ok.content[0] as { value: string }).value));
		assert.deepStrictEqual(result.deleted_files, [URI.joinPath(otherWs, '.agents', 'entity_type', 'Mine.yml').fsPath], 'only the named workspace copy');
		assert.ok(await fileService.exists(URI.joinPath(globalDir, 'mine.yaml')), 'the global template is kept');
		const globalOk = await tool.invoke({ parameters: { module_id: 'mine' } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.deepStrictEqual(JSON.parse(String((globalOk.content[0] as { value: string }).value)).deleted_files, [URI.joinPath(globalDir, 'mine.yaml').fsPath]);
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'mine.yaml'))));
		const again = await invoke('mine');
		assert.match(String(again.toolResultError), /was not found/);
		assert.match(tool.getToolData().modelDescription, /Without workspace_id it deletes only the global template/);
	});

	test('ANYAG-0353: toggleCustomModuleStatus accepts enable/disable in any case; any other action is an error and changes nothing', async () => {
		await svc.saveCustomModules([{ id: 'mine', name: 'Mine', color: '#06b6d4', storageScope: 'global', fields: [{ id: 'title', label: 'Title', type: 'text' }] }], ws);
		const tool = new ToggleCustomModuleStatusTool(svc, { getWorkspaces: async () => [{ uri: ws, name: 'ws' }] } as unknown as IWorkspacesExplorerService);
		const invoke = (action: unknown) => tool.invoke({ parameters: { module_id: 'mine', action } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const deprecated = async () => (await svc.getCustomModules(ws)).find(m => m.id === 'mine')?.isDeprecated === true;

		assert.strictEqual((await invoke(' Disable ')).toolResultError, undefined);
		assert.strictEqual(await deprecated(), true);
		for (const bad of ['disabled', 'off', 'toggle', 42]) {
			const res = await invoke(bad);
			assert.match(String(res.toolResultError), /Invalid action .*: use 'enable' or 'disable'\. Nothing was changed\./, String(bad));
			assert.strictEqual(await deprecated(), true, `'${bad}' did not enable`);
		}
		assert.strictEqual((await invoke('ENABLE')).toolResultError, undefined);
		assert.strictEqual(await deprecated(), false);
	});
	test('CI-151: a leftover template of the retired "AI Agent" type is not listed, not regenerated and never deleted', async () => {
		const agentFile = URI.joinPath(globalDir, 'agent.yaml');
		const leftover = stringifyYaml({ id: 'agent', name: 'AI Agent', icon: 'robot', color: '#38bdf8', fields: [{ id: 'title', label: 'Title', type: 'text' }] }) + '\n';
		await fileService.writeFile(agentFile, VSBuffer.fromString(leftover));
		const wsAgentFile = URI.joinPath(ws, '.agents', 'entity_type', 'agent.yaml');
		await fileService.writeFile(wsAgentFile, VSBuffer.fromString(leftover));
		assert.ok(isRetiredTemplateId('agent') && isRetiredTemplateId(' Agent ') && !isRetiredTemplateId('ai_agent') && !isRetiredTemplateId('task'));

		const listed = await svc.getCustomModules(ws);
		assert.ok(!listed.some(m => m.id.toLowerCase() === 'agent'), 'not in the template list (library, new-ticket picker, AI tools)');
		assert.ok(!(await svc.getCustomModules(ws, { preferGlobal: true })).some(m => m.id.toLowerCase() === 'agent'));
		// a save of the listed templates (which leave it out) keeps the user's files untouched
		await svc.saveCustomModules(listed, ws);
		assert.strictEqual((await fileService.readFile(agentFile)).value.toString(), leftover, 'global leftover kept as is');
		assert.strictEqual((await fileService.readFile(wsAgentFile)).value.toString(), leftover, 'workspace leftover kept as is');
		assert.deepStrictEqual(errors, []);
	});

	test('CI-228: the retired "Analysis" type: not built-in, not listed, not written, never deleted; plain create error', async () => {
		assert.ok(isRetiredTemplateId('analysis') && isRetiredTemplateId(' Analysis ') && !isBuiltInTemplateId('analysis'));
		assert.throws(() => createBuiltInTemplate('analysis'));
		assert.match(retiredTicketTypeCreateError('analysis'), /^Nothing was created: the "Analysis" ticket type \(analysis\) was removed\./);
		assert.match(retiredTicketTypeCreateError('agent'), /"AI Agent" ticket type \(agent\) was removed/);
		const file = URI.joinPath(globalDir, 'analysis.yaml');
		const leftover = stringifyYaml({ id: 'analysis', name: 'Analysis', icon: 'graph', color: '#34d399', fields: [{ id: 'title', label: 'Title', type: 'text' }] }) + '\n';
		await fileService.writeFile(file, VSBuffer.fromString(leftover));
		const listed = await svc.getCustomModules(ws);
		assert.ok(!listed.some(m => m.id.toLowerCase() === 'analysis'));
		await svc.saveCustomModules(listed, ws);
		assert.strictEqual((await fileService.readFile(file)).value.toString(), leftover, 'leftover analysis.yaml kept as is');
		assert.ok(!(await materializeBuiltInTemplates(fileService, URI.joinPath(globalDir, '..', 'fresh'))).created.some(u => u.path.endsWith('/analysis.yaml')));
	});

	test('UI-203: a save never deletes non-template files of the template folders (the UI-95 deleted-templates record)', async () => {
		const record = URI.joinPath(globalDir, '.deleted_templates.json');
		await fileService.writeFile(record, VSBuffer.fromString('{"deleted":[{"id":"gone","deletedAt":"2026-12-20T10:00:00.000Z"}]}\n'));
		const wsNote = URI.joinPath(ws, '.agents', 'entity_type', 'notes.txt');
		await fileService.writeFile(wsNote, VSBuffer.fromString('keep\n'));
		await svc.saveCustomModules(await svc.getCustomModules(ws, { preferGlobal: true }), ws);
		assert.ok(await fileService.exists(record), 'record kept');
		assert.ok(await fileService.exists(wsNote), 'other workspace file kept');
	});

	test('CI-228: Workflow is a built-in canvas type (no template)', () => {
		assert.ok(isBuiltInCanvasTypeId('workflow') && isBuiltInCanvasTypeId('Workflow') && !isBuiltInTemplateId('workflow'));
		assert.match(WORKFLOW_BUILT_IN_DESCRIPTION, /canvas/);
	});

	test('CI-151: an empty global folder gets no agent.yaml', async () => {
		await svc.getCustomModules(ws);
		assert.ok(!(await yamlNames()).includes('agent.yaml'));
		assert.ok(!(await materializeBuiltInTemplates(fileService, globalDir)).created.some(u => u.path.endsWith('/agent.yaml')));
	});
});
