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
import { CustomModulesService } from '../../browser/customModulesService.js';
import { DeleteCustomModuleTool, DeleteCustomModuleToolId } from '../../browser/tools/customModuleTools.js';
import { setTemplateSource, templateDeleteConfirmDetail, templateDeleteWorkspaceOf } from '../../common/templateVersions.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * CI-124 (ANYAG-0388): deleting a template deletes ONE scope: no workspace = the global template only; a workspace =
 * only that workspace's own copy. Other workspaces' copies (their tickets' backup) and ticket folders are never touched.
 */
suite('CI-124 deleteCustomModule deletes one scope only', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	let svc: CustomModulesService;
	let tool: DeleteCustomModuleTool;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsA = URI.file('/w/alpha');
	const wsB = URI.file('/w/beta');
	const workspaces = [{ uri: wsA, name: 'Alpha', code: 'ALP', id: 'a1', isCurrent: true }, { uri: wsB, name: 'Beta', code: 'BET', id: 'b1' }];
	const yaml = VSBuffer.fromString('id: expense\nname: Expense\n');
	const globalFile = URI.joinPath(globalDir, 'expense.yaml');
	const copyA = URI.joinPath(wsA, '.agents', 'entity_type', 'expense.yaml');
	const copyAPlural = URI.joinPath(wsA, '.agents', 'entity_types', 'Expense.yml');
	const copyB = URI.joinPath(wsB, '.agents', 'entity_type', 'expense.yaml');
	// a ticket folder of each workspace: its template snapshot and a same-named YAML must survive every delete
	const ticketFilesA = [URI.joinPath(wsA, 'EXP-1', 'template_snapshot.json'), URI.joinPath(wsA, 'EXP-1', '.agents', 'entity_type', 'expense.yaml'), URI.joinPath(wsA, 'EXP-1', 'expense.yaml')];
	const ticketFilesB = [URI.joinPath(wsB, 'EXP-2', 'template_snapshot.json')];
	const parentCopy = URI.joinPath(URI.file('/w'), '.agents', 'entity_type', 'expense.yaml');

	const exists = (u: URI) => fileService.exists(u);
	const invoke = (parameters: Record<string, unknown>) => tool.invoke({ callId: 'c', toolId: DeleteCustomModuleToolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const json = (res: IToolResult) => JSON.parse(String((res.content[0] as { value: string }).value));

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const explorer = { getWorkspaces: async () => workspaces.map(w => ({ ...w })) } as unknown as IWorkspacesExplorerService;
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			explorer, {} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		tool = new DeleteCustomModuleTool(svc, explorer);
		for (const f of [globalFile, copyA, copyAPlural, copyB, parentCopy, ...ticketFilesA, ...ticketFilesB]) {
			await fileService.writeFile(f, yaml);
		}
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('no workspace_id: only the global template; every workspace copy and ticket folder is kept', async () => {
		const res = invoke({ module_id: 'expense' });
		const out = json(await res);
		assert.strictEqual(out.scope, 'global');
		assert.deepStrictEqual(out.deleted_files, [globalFile.fsPath]);
		assert.deepStrictEqual([...out.kept_copies].sort(), [copyA, copyAPlural, copyB].map(u => u.fsPath).sort());
		assert.match(out.message, /deleted from the global templates \(1 file\)\. Also exists in: .*\(not deleted\)/);
		assert.ok(!(await exists(globalFile)));
		for (const f of [copyA, copyAPlural, copyB, parentCopy, ...ticketFilesA, ...ticketFilesB]) {
			assert.ok(await exists(f), f.fsPath);
		}
	});

	test('workspace_id: only that workspace\'s own copy; global, other workspaces, parent folder and tickets are kept', async () => {
		const out = json(await invoke({ module_id: 'EXPENSE', workspace_id: 'alp' }));
		assert.strictEqual(out.scope, 'workspace');
		assert.deepStrictEqual([...out.deleted_files].sort(), [copyA, copyAPlural].map(u => u.fsPath).sort());
		assert.match(out.message, /deleted from workspace 'ALP' \(2 files\)/);
		assert.ok(!(await exists(copyA)) && !(await exists(copyAPlural)));
		for (const f of [globalFile, copyB, parentCopy, ...ticketFilesA, ...ticketFilesB]) {
			assert.ok(await exists(f), f.fsPath);
		}
		// by name too; the other workspace is untouched by a delete in this one
		const outB = json(await invoke({ module_id: 'expense', workspace_id: 'Beta' }));
		assert.deepStrictEqual(outB.deleted_files, [copyB.fsPath]);
		assert.ok(await exists(globalFile));
	});

	test('an unknown workspace_id is an error listing the known workspaces; nothing is deleted', async () => {
		const res = await invoke({ module_id: 'expense', workspace_id: 'gamma' });
		assert.match(String(res.toolResultError), /Unknown workspace_id 'gamma'\. Nothing was deleted\. Known workspaces: ALP \/ Alpha; BET \/ Beta\./);
		for (const f of [globalFile, copyA, copyAPlural, copyB, parentCopy, ...ticketFilesA]) {
			assert.ok(await exists(f), f.fsPath);
		}
	});

	test('nothing in the scope is an error saying where it looked and where copies exist', async () => {
		await invoke({ module_id: 'expense' });
		const again = await invoke({ module_id: 'expense' });
		assert.match(String(again.toolResultError), /was not found in the global templates: .* exists in .*entity_type\. Nothing was deleted\. Also exists in: .*beta.*\(not deleted\)/);
		const none = await invoke({ module_id: 'no_such', workspace_id: 'BET' });
		assert.match(String(none.toolResultError), /was not found in workspace 'BET'/);
		assert.ok(!String(none.toolResultError).includes('Also exists in'));
	});

	test('the service: global only without a workspace, that workspace only with one', async () => {
		assert.deepStrictEqual((await svc.deleteCustomModule('expense', wsB)).map(u => u.fsPath), [copyB.fsPath]);
		assert.ok(await exists(globalFile) && await exists(copyA));
		assert.deepStrictEqual((await svc.deleteCustomModule('expense')).map(u => u.fsPath), [globalFile.fsPath]);
		assert.ok(await exists(copyA) && await exists(copyAPlural));
	});

	test('the UI scope follows the card: a workspace copy deletes that workspace, else global; the dialog says what is kept', () => {
		const copy = { id: 'expense' };
		setTemplateSource(copy, { kind: 'workspace', uri: copyA });
		assert.strictEqual(templateDeleteWorkspaceOf(copy)?.fsPath, wsA.fsPath);
		const global = { id: 'expense' };
		setTemplateSource(global, { kind: 'global', uri: globalFile });
		assert.strictEqual(templateDeleteWorkspaceOf(global), undefined);
		assert.strictEqual(templateDeleteWorkspaceOf(undefined), undefined);
		assert.match(templateDeleteConfirmDetail('expense', undefined), /deletes the template \(expense\.yaml\)\. Workspaces that have it keep the version they have\..*all existing tickets/);
		assert.match(templateDeleteConfirmDetail('expense', wsA), /version of the template saved in this workspace.*The template in Custom Modules is kept/);
	});

	test('the descriptions state the one-scope rule', () => {
		const data = tool.getToolData();
		const wsDescription = String((data.inputSchema?.properties?.workspace_id as { description?: string }).description);
		assert.match(wsDescription, /Omitted: only the global template is deleted/);
		assert.match(wsDescription, /An unknown value is an error/);
		assert.match(data.modelDescription, /never deletes the copies of other workspaces/);
		assert.match(data.modelDescription, /never touches ticket folders/);
	});
});
