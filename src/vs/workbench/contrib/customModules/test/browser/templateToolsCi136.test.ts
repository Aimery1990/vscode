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
import { IToolImpl, IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { DeleteCustomModuleTool, GenerateCustomModuleTool, ListCustomModulesTool, ToggleCustomModuleStatusTool } from '../../browser/tools/customModuleTools.js';
import { ListCredentialsTool } from '../../browser/tools/credentialTools.js';
import { ICredentialVaultService } from '../../common/credentialVault.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * CI-136: the template tools take the root ticket ID (ALP-0000) as workspace_id; toggleCustomModuleStatus changes the
 * same copy as generateCustomModule (the global template when there is one); generateCustomModule declares and checks
 * tableRows; listCredentials returns an {error} result instead of throwing.
 */
suite('CI-136 template and credential tools match the tool reference', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	let svc: CustomModulesService;
	let notified: string[];
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsA = URI.file('/w/alpha');
	const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: wsA.toString(), isCurrent: true }, { uri: URI.file('/w/beta'), name: 'Beta', code: 'BET', id: URI.file('/w/beta').toString() }];
	const globalFile = URI.joinPath(globalDir, 'expense.yaml');
	const copyA = URI.joinPath(wsA, '.agents', 'entity_type', 'expense.yaml');

	const run = (tool: IToolImpl, parameters: object): Promise<IToolResult> => tool.invoke({ callId: 'c', toolId: 't', parameters, context: undefined } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));
	const read = async (u: URI) => (await fileService.readFile(u)).value.toString();

	setup(async () => {
		notified = [];
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: (m: unknown) => { notified.push(String(m)); } } as unknown as INotificationService,
			explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		await fileService.writeFile(globalFile, VSBuffer.fromString('id: expense\nname: Expense Global\ncolor: "#10b981"\nicon: tag\nfields:\n  - id: title\n    label: Title\n    type: text\n'));
		await fileService.writeFile(copyA, VSBuffer.fromString('id: expense\nname: Expense Copy\ncolor: "#10b981"\nicon: tag\nfields:\n  - id: title\n    label: Title\n    type: text\n'));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const explorer = () => ({ getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService);

	test('15 / 17 / 18 accept the root ticket ID (any case); an unknown root ticket ID is still an error', async () => {
		const list = await run(new ListCustomModulesTool(svc, explorer()), { workspace_id: 'alp-0000' });
		assert.strictEqual(list.toolResultError, undefined);
		assert.ok(json(list).custom_modules.some((m: { id: string }) => m.id === 'expense'));
		assert.strictEqual((await run(new ToggleCustomModuleStatusTool(svc, explorer()), { module_id: 'expense', action: 'enable', workspace_id: 'ALP-0000' })).toolResultError, undefined);
		const bad = await run(new ToggleCustomModuleStatusTool(svc, explorer()), { module_id: 'expense', action: 'enable', workspace_id: 'ZZZ-0000' });
		assert.match(String(bad.toolResultError), /^Unknown workspace_id 'ZZZ-0000'\. Nothing was changed\. Known workspaces: ALP \/ Alpha; BET \/ Beta\./);
		const del = json(await run(new DeleteCustomModuleTool(svc, explorer()), { module_id: 'expense', workspace_id: 'ALP-0000' }));
		assert.strictEqual(del.scope, 'workspace');
		assert.deepStrictEqual(del.deleted_files, [copyA.fsPath]);
		assert.ok(await fileService.exists(globalFile));
		// the descriptions say so
		const desc = (t: { getToolData(): { inputSchema?: { properties?: Record<string, { description?: string }> } } }) => String(t.getToolData().inputSchema?.properties?.workspace_id?.description);
		assert.match(desc(new ListCustomModulesTool(svc, explorer())), /root ticket ID \(DEMO-0000\)/);
		assert.match(desc(new DeleteCustomModuleTool(svc, explorer())), /root ticket ID \(DEMO-0000\)/);
	});

	test('17 changes the same copy as 16: the global template, never the workspace copy, when both exist', async () => {
		const toggle = json(await run(new ToggleCustomModuleStatusTool(svc, explorer()), { module_id: 'expense', action: 'disable', workspace_id: 'ALP' }));
		assert.strictEqual(toggle.module_name, 'Expense Global');
		assert.match(await read(globalFile), /isDeprecated: true/);
		assert.doesNotMatch(await read(copyA), /isDeprecated/);
		const gen = json(await run(new GenerateCustomModuleTool(svc, explorer()), { module_id: 'expense', type_prompt: 'Check it.', auto_open: false, workspace_id: 'ALP' }));
		assert.strictEqual(gen.module.name, 'Expense Global');
		assert.match(await read(globalFile), /Check it\./);
		assert.doesNotMatch(await read(copyA), /Check it\./);
		// without a global template, both change the workspace copy
		await fileService.del(globalFile);
		await run(new ToggleCustomModuleStatusTool(svc, explorer()), { module_id: 'expense', action: 'disable', workspace_id: 'ALP' });
		assert.match(await read(copyA), /isDeprecated: true/);
	});

	test('16 declares tableRows; rows are saved; tableRows that is not a list of row objects is an error', async () => {
		const tool = new GenerateCustomModuleTool(svc, explorer());
		const items = (tool.getToolData().inputSchema as { properties: { fields: { items: { properties: Record<string, { type?: string }> } } } }).properties.fields.items.properties;
		assert.strictEqual(items.tableRows?.type, 'array');
		const table = { id: 'ledger', label: 'Ledger', type: 'table', tableColumns: [{ name: 'id', dataType: 'INTEGER', primaryKey: true }, { name: 'amount', dataType: 'REAL' }] };
		const ok = json(await run(tool, { module_id: 'ledger_t', module_name: 'Ledger T', auto_open: false, fields: [{ ...table, tableRows: [{ id: 1, amount: 42 }] }] }));
		assert.deepStrictEqual(ok.module.fields.find((f: { id: string }) => f.id === 'ledger').tableRows, [{ id: 1, amount: 42 }]);
		const bad = await run(tool, { module_id: 'ledger_u', module_name: 'Ledger U', auto_open: false, fields: [{ ...table, tableRows: 'id=1' }] });
		assert.match(String(bad.toolResultError), /'tableRows' must be an array of row objects keyed by column name.*Nothing was saved\./);
		assert.ok(!(await fileService.exists(URI.joinPath(globalDir, 'ledger_u.yaml'))));
	});

	test('19 listCredentials: a vault failure is an {error} result, not an exception', async () => {
		const vault = { listNames: async () => { throw new Error('vault locked'); } } as unknown as ICredentialVaultService;
		const res = await run(new ListCredentialsTool(vault), {});
		assert.strictEqual(res.toolResultError, 'Failed to list credentials: vault locked');
		assert.deepStrictEqual(json(res), { error: 'Failed to list credentials: vault locked' });
	});

	test('16 / 17: a template file that could not be written is an error (the notification is still shown); 18: a failed delete is an error', async () => {
		// the service logs the failed writes (console.error); expected here
		const realConsoleError = console.error;
		console.error = () => { };
		try {
			await failedWrites();
		} finally {
			console.error = realConsoleError;
		}
	});

	async function failedWrites() {
		const realWrite = fileService.writeFile.bind(fileService);
		fileService.writeFile = (async (resource: URI, ...rest: unknown[]) => {
			if (/\/entity_type\/expense\.yaml$/.test(resource.path)) {
				throw new Error('disk full');
			}
			return (realWrite as (...a: unknown[]) => unknown)(resource, ...rest);
		}) as typeof fileService.writeFile;
		const before = await read(globalFile);
		const gen = await run(new GenerateCustomModuleTool(svc, explorer()), { module_id: 'expense', type_prompt: 'Not saved.', auto_open: false, workspace_id: 'ALP' });
		assert.match(String(gen.toolResultError), /^Failed to generate custom module: The template file was not saved: .*expense\.yaml: disk full/);
		const toggle = await run(new ToggleCustomModuleStatusTool(svc, explorer()), { module_id: 'expense', action: 'disable', workspace_id: 'ALP' });
		assert.match(String(toggle.toolResultError), /^Failed to toggle custom module status: The template file was not saved: .*disk full/);
		assert.strictEqual(await read(globalFile), before, 'nothing was written');
		assert.ok(notified.some(n => /Failed to write custom module YAML file/.test(n)), 'the user still sees the notification');
		// a UI save (no throwOnError) still only notifies
		await svc.saveCustomModules([{ id: 'expense', name: 'Changed', color: '#10b981', fields: [] }]);
		fileService.del = (async () => { throw new Error('read-only'); }) as typeof fileService.del;
		const del = await run(new DeleteCustomModuleTool(svc, explorer()), { module_id: 'expense' });
		assert.match(String(del.toolResultError), /^Failed to delete custom module: read-only$/);
	}
});
