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
import { globalFromCopy, listAllTemplateCopies, readTemplateIds, restoreDeletedTemplate, workspaceLabelOf } from '../../common/templateLocations.js';
import { templateContentHash } from '../../common/templateSnapshot.js';
import { describeAvailableVersion, IAvailableTemplateVersion, templateFromChoices } from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';

suite('UI-203 / UI-204: saved template versions in workspaces; no location labels', () => {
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

	test('finds the versions workspaces saved', async () => {
		const all = await listAllTemplateCopies(fileService, workspaces);
		assert.deepStrictEqual([...all.keys()].sort(), ['job_info', 'only_here']);
		assert.deepStrictEqual(all.get('job_info')!.map(c => [c.workspaceName, c.version]), [['Find-Jobs', 3], ['aimeryWorkspace', 4]]);
		assert.deepStrictEqual([...await readTemplateIds(fileService, globalDir)], ['job_info']);
	});

	test('texts: versions and dates only; never "global" / "used in" / "workspace copy"', () => {
		assert.strictEqual(workspaceLabelOf(URI.joinPath(wsA, 'T-1'), workspaces), 'Find-Jobs / T-1');
		const rows = [
			describeAvailableVersion({ version: 4, sources: ['global'], date: '2026-11-30 03:43:00' } as unknown as IAvailableTemplateVersion),
			describeAvailableVersion({ version: 3, sources: ['workspace', 'globalHistory'], date: '2026-11-29 10:12:03' } as unknown as IAvailableTemplateVersion),
			describeAvailableVersion({ version: 2, sources: ['workspaceHistory', 'globalHistory'] } as unknown as IAvailableTemplateVersion)
		];
		assert.deepStrictEqual(rows, ['v4 · 2026-11-30 03:43:00 · latest', 'v3 · 2026-11-29 10:12:03 · in use in this workspace', 'v2']);
		for (const text of rows) {
			assert.doesNotMatch(text, /global|used in|workspace copy/i, text);
		}
	});

	test('Use This Version writes the saved content without workspace bookkeeping, version kept', () => {
		const copy = { ...g3, basedOnGlobalVersion: 3, basedOnGlobalHash: 'x', skippedGlobalVersion: 4, storageScope: 'workspace' as const };
		const t = globalFromCopy(copy);
		assert.strictEqual(t.version, 3);
		assert.strictEqual(t.basedOnGlobalVersion, undefined);
		assert.strictEqual(t.skippedGlobalVersion, undefined);
		assert.strictEqual(t.storageScope, 'global');
	});

	test('Restore to Custom Modules keeps the version; never overwrites a template of the same id or name', async () => {
		const copy = (await listAllTemplateCopies(fileService, workspaces)).get('only_here')![0];
		const file = await restoreDeletedTemplate(fileService, globalDir, copy.module);
		const restored = parseTemplateYaml((await fileService.readFile(file)).value.toString()) as ICustomModule;
		assert.strictEqual(restored.version, 2);
		assert.strictEqual(restored.basedOnGlobalVersion, undefined);
		assert.strictEqual(restored.versionHash, templateContentHash(globalFromCopy(copy.module)));
		await assert.rejects(() => restoreDeletedTemplate(fileService, globalDir, copy.module), /already exists in Custom Modules; nothing was changed/);
		const before = (await fileService.readFile(URI.joinPath(globalDir, 'job_info.yaml'))).value.toString();
		await assert.rejects(() => restoreDeletedTemplate(fileService, globalDir, { ...copy.module, id: 'other_id', name: 'Job Info' }), /"Job Info" already exists/);
		assert.strictEqual((await fileService.readFile(URI.joinPath(globalDir, 'job_info.yaml'))).value.toString(), before);
		assert.ok(!await fileService.exists(URI.joinPath(globalDir, 'other_id.yaml')));
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
