/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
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
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { DELETED_GLOBAL_TEMPLATES_FILE, DELETED_TEMPLATE_SELECTED_LINE, deletedTemplateStatus, globalDeletedTemplateNotice, GLOBAL_DELETED_TEMPLATE_TOOLTIP, listAvailableTemplateLabels, readDeletedGlobalTemplates, RESTORE_TO_CUSTOM_MODULES_LABEL, restoreToCustomModulesConfirm } from '../../common/deletedTemplates.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

/*
 * UI-95 (ANYAG-0389) / UI-204: deleting a template records it (.deleted_templates.json); it is gone from the Custom
 * Modules list; a workspace that still has its saved version offers it with a red dot and "Restore to Custom Modules";
 * a workspace without one does not offer it. A workspace-only template is never marked.
 */
suite('UI-95 templates deleted from the global templates', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	let svc: CustomModulesService;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsA = URI.file('/w/alpha');
	const wsB = URI.file('/w/beta');
	const yaml = (id: string, name: string) => VSBuffer.fromString(`id: ${id}\nname: ${name}\n`);

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			{ getWorkspaces: async () => [{ uri: wsA, name: 'Alpha', isCurrent: true }, { uri: wsB, name: 'Beta' }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		await fileService.writeFile(URI.joinPath(globalDir, 'expense.yaml'), yaml('expense', 'Expense'));
		await fileService.writeFile(URI.joinPath(wsA, '.agents', 'entity_type', 'expense.yaml'), yaml('expense', 'Expense'));
		await fileService.writeFile(URI.joinPath(wsA, '.agents', 'entity_type', 'local.yaml'), yaml('local', 'Local'));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a global delete is recorded; a workspace delete is not', async () => {
		await svc.deleteCustomModule('local', wsA);
		assert.deepStrictEqual(await readDeletedGlobalTemplates(fileService, globalDir), []);
		await svc.deleteCustomModule('Expense');
		const list = await readDeletedGlobalTemplates(fileService, globalDir);
		assert.deepStrictEqual(list.map(e => [e.id, e.name]), [['expense', 'Expense']]);
		assert.ok(await fileService.exists(URI.joinPath(globalDir, DELETED_GLOBAL_TEMPLATES_FILE)));
		// the record is not a template
		assert.ok(!(await svc.getCustomModules(wsB)).some(m => m.id === 'expense'));
	});

	test('the workspace with a copy: globalDeleted (offered, red dot); without a copy: deleted (not offered)', async () => {
		await svc.deleteCustomModule('expense');
		const inA = await deletedTemplateStatus(fileService, globalDir, URI.joinPath(wsA, 'EXP-1'), 'expense');
		assert.strictEqual(inA?.kind, 'globalDeleted');
		assert.strictEqual(inA?.workspaceCopy?.fsPath, URI.joinPath(wsA, '.agents', 'entity_type', 'expense.yaml').fsPath);
		assert.ok((await svc.getCustomModules(wsA)).some(m => m.id === 'expense'), 'still offered in Alpha');
		assert.strictEqual((await deletedTemplateStatus(fileService, globalDir, wsB, 'Expense'))?.kind, 'deleted');
		assert.ok(!(await svc.getCustomModules(wsB)).some(m => m.id === 'expense'), 'not offered in Beta');

		// the workspace copy deleted too: not offered there either
		await svc.deleteCustomModule('expense', wsA);
		assert.strictEqual((await deletedTemplateStatus(fileService, globalDir, wsA, 'expense'))?.kind, 'deleted');
		assert.ok(!(await svc.getCustomModules(wsA)).some(m => m.id === 'expense'));
	});

	test('a workspace-only template and a template created again are never marked', async () => {
		assert.strictEqual(await deletedTemplateStatus(fileService, globalDir, wsA, 'local'), undefined);
		await svc.deleteCustomModule('expense');
		await fileService.writeFile(URI.joinPath(globalDir, 'expense.yaml'), yaml('expense', 'Expense'));
		assert.strictEqual(await deletedTemplateStatus(fileService, globalDir, wsA, 'expense'), undefined);
	});

	test('texts (no "global") and the available templates', async () => {
		assert.strictEqual(GLOBAL_DELETED_TEMPLATE_TOOLTIP, 'Deleted from Custom Modules. This workspace still has its saved version, so you can still use it.');
		assert.strictEqual(DELETED_TEMPLATE_SELECTED_LINE, 'This template was deleted from Custom Modules. This workspace still has its saved version.');
		assert.strictEqual(RESTORE_TO_CUSTOM_MODULES_LABEL, 'Restore to Custom Modules');
		assert.strictEqual(globalDeletedTemplateNotice('Expense'), `Template 'Expense' was deleted from Custom Modules; this ticket was created from the version this workspace still has.`);
		const confirm = restoreToCustomModulesConfirm('Expense', 2);
		assert.strictEqual(confirm.message, 'Restore "Expense" v2 to Custom Modules?');
		for (const t of [GLOBAL_DELETED_TEMPLATE_TOOLTIP, DELETED_TEMPLATE_SELECTED_LINE, globalDeletedTemplateNotice('X'), confirm.message, confirm.detail]) {
			assert.doesNotMatch(t, /global|used in|workspace copy/i);
		}
		assert.deepStrictEqual(await listAvailableTemplateLabels(fileService, globalDir, URI.joinPath(wsA, 'EXP-1')), ['Expense (expense)', 'Local (local)']);
	});
});
