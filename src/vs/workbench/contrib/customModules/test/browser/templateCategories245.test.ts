/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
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
import { categoriesFromTemplates, storedCategories } from '../../common/templateCategories.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';

/*
 * CI-245 (ANYAG-1005): template categories have one source, the stored list. A template's `category` only points at a
 * listed one, so a deleted category never comes back from a template that still names it.
 */
suite('CI-245 template categories: one list', () => {
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	const ws = URI.file('/ws');
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const wsDir = URI.joinPath(ws, '.agents', 'entity_type');
	let fileService: FileService;
	let store: Map<string, string>;
	let svc: CustomModulesService;
	const writeTemplate = (dir: URI, mod: Partial<ICustomModule>) => fileService.writeFile(URI.joinPath(dir, `${mod.id}.yaml`), VSBuffer.fromString(stringifyYaml({ name: mod.id, description: '', prompt: '', icon: 'note', color: '#888888', fields: [], ...mod })));
	const categoryOf = async (dir: URI, id: string) => (parseTemplateYaml((await fileService.readFile(URI.joinPath(dir, `${id}.yaml`))).value.toString()) as ICustomModule).category;

	setup(async () => {
		store = new Map();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const storage = {
			get: (k: string, _s: unknown, d?: string) => store.has(k) ? store.get(k) : d,
			store: (k: string, v: string) => { store.set(k, v); }
		} as unknown as IStorageService;
		svc = disposables.add(new CustomModulesService(
			fileService, storage, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			{ getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		await fileService.createFolder(globalDir);
		await writeTemplate(globalDir, { id: 'expense', category: 'Money' });
		await writeTemplate(globalDir, { id: 'resume', category: 'Jobs' });
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('pure rules: the stored list in order, each once, without Built-in or bad entries; the templates\' names', () => {
		assert.deepStrictEqual(storedCategories('["Jobs", " jobs ", "", 3, "Built-in", "Money"]'), ['Jobs', 'Money']);
		assert.deepStrictEqual(storedCategories('not json'), []);
		assert.deepStrictEqual(storedCategories('{"a":1}'), []);
		assert.deepStrictEqual(categoriesFromTemplates([{ id: 'a', category: 'X' }, { id: 'job', category: 'Y' }, { id: 'b', category: 'x' }, { id: 'c' }, { id: 'd', category: 'Built-in' }]), ['X']);
	});

	test('a profile that never stored a list makes it once from the templates; then only the list counts', async () => {
		const first = await svc.getCategories();
		assert.deepStrictEqual([...first].sort(), ['Jobs', 'Money']);
		assert.strictEqual(store.size, 1, 'stored once');
		// a template that names a category not in the list does not add it (it is uncategorized)
		await writeTemplate(globalDir, { id: 'stray', category: 'Stray' });
		assert.deepStrictEqual([...(await svc.getCategories())].sort(), ['Jobs', 'Money']);
	});

	test('a deleted category does not come back from a template that still names it (another workspace, a failed save)', async () => {
		await svc.addCategory('Empty');
		await svc.getCategories();
		await svc.deleteCategory('Money');
		assert.deepStrictEqual([...(await svc.getCategories())].sort(), ['Empty', 'Jobs']);
		assert.strictEqual(await categoryOf(globalDir, 'expense'), undefined, 'the template\'s name is cleared too');
		// a template the delete did not see (it was not in that list of templates) still names it: not listed again
		await writeTemplate(wsDir, { id: 'ws_only', category: 'Money' });
		assert.deepStrictEqual([...(await svc.getCategories())].sort(), ['Empty', 'Jobs']);
		// an empty category stays until it is deleted
		await svc.deleteCategory('empty');
		assert.deepStrictEqual(await svc.getCategories(), ['Jobs']);
	});

	test('rename keeps one entry; moving a template into a new category lists it', async () => {
		await svc.getCategories();
		await svc.addCategory('Work');
		await svc.renameCategory('Jobs', 'work');
		assert.deepStrictEqual((await svc.getCategories()).map(c => c.toLowerCase()).sort(), ['money', 'work']);
		assert.strictEqual(await categoryOf(globalDir, 'resume'), 'work');
		await svc.setModuleCategory('expense', 'Finance');
		assert.ok((await svc.getCategories()).includes('Finance'));
		assert.strictEqual(await categoryOf(globalDir, 'expense'), 'Finance');
	});
});
