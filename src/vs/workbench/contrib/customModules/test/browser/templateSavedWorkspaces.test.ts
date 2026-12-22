/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IMergePanelInput, MergePanel } from '../../../workspacesExplorer/browser/templatePickerUpgrade.js';
import { noCopiesMessage, offerWorkspaceUpdates, updateChosenCopies } from '../../browser/templateSavedWorkspaces.js';
import { globalTemplateHistoryDir, templateContentHash } from '../../common/templateSnapshot.js';
import { listTemplateHistory, pickerHint, templateFromChoices } from '../../common/templateVersions.js';
import { findWorkspaceTemplateCopies } from '../../common/templateWorkspaceCopies.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

const V1: ICustomField[] = [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Notes', type: 'textarea' }];
const V2: ICustomField[] = [...V1, { id: 'owner', label: 'Owner', type: 'text' }];

function tpl(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'xxx', name: 'xxx', color: '#06b6d4', icon: 'beaker', fields, ...extra };
}

suite('after "Save Module Schema": the workspaces with a copy (CI-93)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const g1 = tpl(V1, { version: 1 });
	const g2 = tpl(V2, { version: 2 });
	const wsA = URI.file('/wsA'), wsB = URI.file('/wsB'), wsC = URI.file('/wsC'), wsD = URI.file('/wsD'), wsE = URI.file('/wsE');
	const copyIn = (folder: URI) => URI.joinPath(folder, '.agents', 'entity_type', 'xxx.yaml');
	const write = (uri: URI, mod: object) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const notes: string[] = [];
	const notification = { info: (m: string) => notes.push(m) } as unknown as INotificationService;
	const workspaces = [{ uri: wsA, name: 'Alpha' }, { uri: wsB, name: 'Beta' }, { uri: wsC, name: 'Gamma' }, { uri: wsD, name: 'Delta' }, { uri: wsE, name: 'Echo' }];

	setup(async () => {
		notes.length = 0;
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(globalDir, 'xxx.yaml'), g2);
		// the previous global version is in the global history (CI-85 / CI-87)
		await write(URI.joinPath(globalTemplateHistoryDir(globalDir, 'xxx'), 'v1_20261129-100000.yaml'), g1);
		// A: taken from v1, unchanged
		await write(copyIn(wsA), templateFromChoices(g1, V1, new Map()));
		// B: a nested copy (a ticket folder), changed locally
		await write(copyIn(URI.joinPath(wsB, 'B-0001')), { ...templateFromChoices(g1, V1, new Map()), fields: [...V1, { id: 'local', label: 'Local', type: 'text' }] });
		await fileService.createFolder(URI.joinPath(wsB, '.agents'));
		// C: no copy
		await fileService.createFolder(URI.joinPath(wsC, '.agents'));
		// D: already on v2
		await write(copyIn(wsD), templateFromChoices(g2, V2, new Map()));
		// E: a copy made before CI-90 (no hash): its basis is found in the global history; content equal to v1
		await write(copyIn(wsE), tpl(V1, { version: 1, basedOnGlobalVersion: 1 }));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('lists every workspace copy (nested ones too), Unchanged vs Changed locally by content hash', async () => {
		const copies = await findWorkspaceTemplateCopies(fileService, globalDir, workspaces, 'xxx', g2);
		assert.deepStrictEqual(copies.map(c => [c.label, c.version, c.basedOnGlobalVersion, c.unchanged]), [
			['Alpha', 1, 1, true],
			['Beta / B-0001', 1, 1, false],
			['Echo', 1, 1, true]
		]);
	});

	test('an unchanged copy takes the new version (old one kept in Version History); a changed one opens the merge panel', async () => {
		const copies = await findWorkspaceTemplateCopies(fileService, globalDir, workspaces, 'xxx', g2);
		const shown: IMergePanelInput[] = [];
		const mergePanel: MergePanel = async input => {
			shown.push(input);
			return { kind: 'merge', deleted: new Map(), scope: 'thisWorkspace' };
		};
		const r = await updateChosenCopies({ fileService, notificationService: notification, globalTemplateDir: globalDir }, g2, copies, mergePanel);
		assert.deepStrictEqual(r, { updated: ['Alpha', 'Echo'], merged: ['Beta / B-0001'], notMerged: [] });
		const a = await read(copyIn(wsA));
		assert.deepStrictEqual([a.version, a.basedOnGlobalVersion, a.basedOnGlobalHash, a.fields?.length], [2, 2, templateContentHash(g2), 3]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, wsA, 'xxx')).map(h => h.version), [1], 'backed up first');
		assert.strictEqual(pickerHint(g2, a), undefined, 'no hint any more');
		// the merge panel was shown for B only, labelled with the workspace
		assert.deepStrictEqual(shown.map(s => [s.workspaceLabel, s.rows.map(x => x.key).join()]), [['Beta / B-0001', 'component:added:owner,component:deleted:local']]);
		const b = await read(copyIn(URI.joinPath(wsB, 'B-0001')));
		assert.deepStrictEqual([b.version, b.basedOnGlobalHash], [2, templateContentHash(g2)]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, URI.joinPath(wsB, 'B-0001'), 'xxx')).map(h => h.version), [1]);
	});

	test('nothing chosen: nothing written; no copy anywhere: only the short message', async () => {
		const before = (await fileService.readFile(copyIn(wsA))).value.toString();
		const r = await offerWorkspaceUpdates({ fileService, notificationService: notification, globalTemplateDir: globalDir, workspaces }, g2, async input => {
			assert.ok(input.copies.length === 3);
			return undefined; // "Later"
		}, async () => { throw new Error('no merge'); });
		assert.deepStrictEqual([r.shown, r.updated, r.merged], [true, [], []]);
		assert.strictEqual((await fileService.readFile(copyIn(wsA))).value.toString(), before);
		let panelShown = false;
		const none = await offerWorkspaceUpdates({ fileService, notificationService: notification, globalTemplateDir: globalDir, workspaces: [{ uri: wsC, name: 'Gamma' }] }, g2, async () => { panelShown = true; return undefined; }, async () => { throw new Error('no merge'); });
		assert.deepStrictEqual([none.shown, panelShown], [false, false]);
		assert.deepStrictEqual(notes, [noCopiesMessage(g2)]);
		assert.strictEqual(noCopiesMessage(g2), 'Saved as v2. No workspace uses an older version; new tickets use the new version.');
	});
});
