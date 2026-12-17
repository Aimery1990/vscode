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
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { findTemplateLocations } from '../../common/templateSnapshot.js';
import { globalTemplateHistoryDir, hasUnsavedChanges, listTemplateHistoryDir, pickerHint, SAVED_BASE_FILE_NAME, templateContentHash, templateForNewTicket } from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

const BASE: ICustomField[] = [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Notes', type: 'textarea' }];
const CHECK: ICustomField = { id: 'check', label: 'Check', type: 'check', checkValue: '{notes}' };
const OWNER: ICustomField = { id: 'owner', label: 'Owner', type: 'text' };

suite('template versions come from explicit saves only (CI-87)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ws = URI.file('/ws');
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const globalFile = URI.joinPath(globalDir, 'xxx.yaml');
	const historyDir = globalTemplateHistoryDir(globalDir, 'xxx');
	const base = URI.joinPath(historyDir, SAVED_BASE_FILE_NAME);
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const history = async () => (await listTemplateHistoryDir(fileService, historyDir, 'xxx')).map(h => h.version);
	let svc: CustomModulesService;

	/** The designer: edit the fields of the module, then auto-save (or the explicit "Save Module Schema"). */
	const save = async (fields: ICustomField[], autoSave: boolean) => {
		const mods = await svc.getCustomModules(ws, { preferGlobal: true });
		const m: ICustomModule = JSON.parse(JSON.stringify(mods.find(x => x.id === 'xxx')));
		m.fields = fields;
		await svc.saveCustomModules(mods.map(x => x.id === 'xxx' ? m : x), ws, { autoSave });
		return m;
	};

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(globalFile, VSBuffer.fromString(stringifyYaml({ id: 'xxx', name: 'XXX', color: '#06b6d4', icon: 'beaker', version: 1, fields: BASE }) + '\n'));
		svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			{ info: () => { }, warn: () => { }, error: () => { } } as unknown as INotificationService,
			{ getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('auto-saves keep the version and write no history; the edits are persisted', async () => {
		const m = await save([...BASE, CHECK], true);
		const file = await read(globalFile);
		assert.deepStrictEqual([file.version, file.fields?.map(f => f.id).join()], [1, 'title,notes,check'], 'version 1, content kept');
		assert.deepStrictEqual(await history(), []);
		assert.strictEqual(hasUnsavedChanges(file), true);
		assert.strictEqual(m.version, 1);
		// the saved version stays readable: hints, merges, new tickets use it (never the draft)
		const saved = (await findTemplateLocations(fileService, globalDir, ws, 'xxx')).global?.module;
		assert.deepStrictEqual(saved?.fields?.map(f => f.id), ['title', 'notes']);
		assert.deepStrictEqual((await templateForNewTicket(fileService, globalDir, URI.joinPath(ws, 'NEW-1'), 'xxx'))?.fields?.map(f => f.id), ['title', 'notes'], 'new tickets too');
	});

	test('explicit save after several auto-saves: exactly one new version, the history holds the last saved one', async () => {
		await save([...BASE, CHECK], true);
		await save([...BASE, CHECK, OWNER], true);
		await save([...BASE, OWNER], true);
		assert.strictEqual((await read(globalFile)).version, 1);
		await save([...BASE, OWNER], false);
		const file = await read(globalFile);
		assert.deepStrictEqual([file.version, hasUnsavedChanges(file), file.versionHash === templateContentHash(file)], [2, false, true]);
		const entries = await listTemplateHistoryDir(fileService, historyDir, 'xxx');
		assert.deepStrictEqual(entries.map(e => e.version), [1]);
		assert.deepStrictEqual((await read(entries[0].uri)).fields?.map(f => f.id), ['title', 'notes'], 'v1 as it was saved');
		assert.strictEqual(await fileService.exists(base), false);
		// saving again with no change: still v2
		await save([...BASE, OWNER], false);
		assert.deepStrictEqual([(await read(globalFile)).version, await history()], [2, [1]]);
	});

	test('add a component, delete it, Save: identical to the last saved content, no new version', async () => {
		await save([...BASE, CHECK], true);
		await save(BASE, true);
		await save(BASE, false);
		const file = await read(globalFile);
		assert.deepStrictEqual([file.version, hasUnsavedChanges(file)], [1, false]);
		assert.deepStrictEqual(await history(), []);
		assert.strictEqual(await fileService.exists(base), false);
	});

	test('an explicit save without auto-saves (AI template tools, other deliberate actions) bumps once', async () => {
		await save([...BASE, CHECK], false);
		assert.deepStrictEqual([(await read(globalFile)).version, await history()], [2, [1]]);
	});

	test('the new-ticket picker hint compares saved versions only', async () => {
		const copy = URI.joinPath(ws, '.agents', 'entity_type', 'xxx.yaml');
		await fileService.writeFile(copy, VSBuffer.fromString(stringifyYaml({ id: 'xxx', name: 'XXX', color: '#06b6d4', icon: 'beaker', version: 1, basedOnGlobalVersion: 1, fields: BASE }) + '\n'));
		await save([...BASE, CHECK], true);
		let loc = await findTemplateLocations(fileService, globalDir, ws, 'xxx');
		assert.strictEqual(pickerHint(loc.global?.module, loc.workspaceCopy?.module), undefined, 'an unsaved draft triggers nothing');
		await save([...BASE, CHECK], false);
		loc = await findTemplateLocations(fileService, globalDir, ws, 'xxx');
		assert.strictEqual(pickerHint(loc.global?.module, loc.workspaceCopy?.module)?.globalVersion, 2, 'the saved v2 does');
	});
});
