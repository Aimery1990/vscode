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
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import {
	globalFromCopy, listAllTemplateCopies, listTemplateCopies, readTemplateIds, restoreAsGlobalTemplate, restoreGlobalButtonLabel,
	restoreGlobalConfirm, templateLocationSummary, typeTemplateTooltip, updateAvailable, usedInChipText, workspaceLabelOf
} from '../../common/templateLocations.js';
import { templateContentHash } from '../../common/templateSnapshot.js';
import { describeAvailableVersion, IAvailableTemplateVersion, templateFromChoices } from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';

suite('UI-203: which workspaces use a template', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const globalDir = URI.file('/home/u/.anyagent/entity_type');
	const wsA = URI.file('/ws/Find-Jobs'), wsB = URI.file('/ws/Aimery'), wsC = URI.file('/ws/Empty');
	const workspaces = [{ uri: wsA, name: 'Find-Jobs' }, { uri: wsB, name: 'aimeryWorkspace' }, { uri: wsC, name: 'Empty' }];
	const g3: ICustomModule = { id: 'job_info', name: 'Job Info', color: '#06b6d4', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Notes', type: 'textarea' }], version: 3 };
	const g4: ICustomModule = { ...g3, fields: [...g3.fields!, { id: 'owner', label: 'Owner', type: 'text' }], version: 4 };
	const write = (uri: URI, mod: object) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(URI.joinPath(globalDir, 'job_info.yaml'), g4);
		await write(URI.joinPath(wsA, '.agents', 'entity_type', 'job_info.yaml'), templateFromChoices(g3, g3.fields!, new Map()));
		await write(URI.joinPath(wsB, '.agents', 'entity_types', 'job_info.yaml'), templateFromChoices(g4, g4.fields!, new Map()));
		await write(URI.joinPath(wsB, '.agents', 'entity_type', 'only_here.yaml'), { id: 'only_here', name: 'Only Here', version: 2, fields: [] });
		await fileService.createFolder(URI.joinPath(wsC, '.agents'));
	});
	teardown(() => disposables.clear());

	test('lists the workspaces that use a template, with their version', async () => {
		const copies = await listTemplateCopies(fileService, workspaces, 'job_info');
		assert.deepStrictEqual(copies.map(c => [c.workspaceName, c.version]), [['Find-Jobs', 3], ['aimeryWorkspace', 4]]);
		const all = await listAllTemplateCopies(fileService, workspaces);
		assert.deepStrictEqual([...all.keys()].sort(), ['job_info', 'only_here']);
		assert.deepStrictEqual([...await readTemplateIds(fileService, globalDir)], ['job_info']);
	});

	test('update available only for the workspace on the older content', async () => {
		const copies = await listTemplateCopies(fileService, workspaces, 'job_info');
		assert.strictEqual(updateAvailable(g4, copies[0].module), true);
		assert.strictEqual(updateAvailable(g4, copies[1].module), false);
		assert.strictEqual(usedInChipText(copies[0], true), 'Find-Jobs (v3, update available)');
		assert.strictEqual(usedInChipText(copies[1], false), 'aimeryWorkspace (v4)');
	});

	test('texts: usage, tooltip, no "workspace current"', () => {
		assert.strictEqual(templateLocationSummary(true, [{ workspaceName: 'Find-Jobs' }, { workspaceName: 'aimeryWorkspace' }]), 'Used in Find-Jobs, aimeryWorkspace');
		assert.strictEqual(templateLocationSummary(true, []), 'Not used in any workspace yet');
		assert.strictEqual(templateLocationSummary(false, [{ workspaceName: 'X' }], true), 'Only in workspace X (global template deleted)');
		assert.strictEqual(templateLocationSummary(false, [{ workspaceName: 'X' }]), 'Only in workspace X');
		assert.strictEqual(typeTemplateTooltip('Job', 4, 3), 'Job: template v4 (this workspace uses v3)');
		assert.strictEqual(typeTemplateTooltip('Job', 4, 4), 'Job');
		assert.strictEqual(restoreGlobalButtonLabel(true), 'Restore as global template');
		assert.match(restoreGlobalConfirm('Job Info', 'Find-Jobs', 3, true).detail, /Find-Jobs \(v3\) is copied to the global templates and keeps v3/);
		assert.strictEqual(workspaceLabelOf(URI.joinPath(wsA, 'T-1'), workspaces), 'Find-Jobs / T-1');
		const v = { version: 3, sources: ['workspace', 'globalHistory'], date: undefined } as unknown as IAvailableTemplateVersion;
		assert.strictEqual(describeAvailableVersion(v, 'Find-Jobs'), 'v3 · used in Find-Jobs, global history');
		assert.doesNotMatch(describeAvailableVersion(v), /workspace current/);
	});

	test('restore as global template keeps the version; never overwrites a global template', async () => {
		const copy = (await listAllTemplateCopies(fileService, workspaces)).get('only_here')![0];
		const file = await restoreAsGlobalTemplate(fileService, globalDir, copy);
		const restored = parseTemplateYaml((await fileService.readFile(file)).value.toString()) as ICustomModule;
		assert.strictEqual(restored.version, 2);
		assert.strictEqual(restored.basedOnGlobalVersion, undefined);
		assert.strictEqual(restored.versionHash, templateContentHash(globalFromCopy(copy.module)));
		await assert.rejects(() => restoreAsGlobalTemplate(fileService, globalDir, copy), /already exists/);
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
