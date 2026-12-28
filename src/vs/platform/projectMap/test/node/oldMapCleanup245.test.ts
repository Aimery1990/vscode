/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as fs from 'fs';
import { tmpdir } from 'os';
import { join } from '../../../../base/common/path.js';
import { getRandomTestPath } from '../../../../base/test/node/testUtils.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { ProjectMapNodeService, nodeProjectFs } from '../../node/projectMapNodeService.js';
import { codeMapFileStart, findCodeMap, isWorkspaceCodeMapFile } from '../../common/workspaceCodeMaps.js';

/*
 * CI-245 (ANYAG-1005): an older map file (`<workspace>/.agents/cache/code_map_*.json`) seeds the folder index once and
 * is removed as soon as the folder index is saved; nothing else in the workspace is touched.
 */
suite('CI-245 older map files are removed once the folder index exists', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	const write = (rel: string, text: string) => { const p = join(root, rel); fs.mkdirSync(join(p, '..'), { recursive: true }); fs.writeFileSync(p, text); return p; };
	const request = (folder: string, extra: object = {}) => ({ folder, secretFile: '', secretFolder: '', ...extra });

	setup(() => {
		root = getRandomTestPath(tmpdir(), 'ci245-oldmap');
		write('plain/src/beta.ts', 'export function beta(): void { }\n');
	});

	teardown(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	test('the seed is read once, then removed; the other files of the cache stay; a second refresh finds no seed', async () => {
		const plain = join(root, 'plain');
		const oldFile = join(root, 'ws', '.agents', 'cache', 'code_map_plain.json');
		await new ProjectMapNodeService(new NullLogService()).refresh(request(plain, { mapFile: oldFile }));
		const other = write('ws/.agents/cache/notes.json', '{}');
		const otherMap = write('ws/.agents/cache/code_map_other.json', `${codeMapFileStart(join(root, 'other'))}}\n`);
		assert.strictEqual(await findCodeMap(nodeProjectFs, join(root, 'ws'), plain), oldFile);

		const svc = new ProjectMapNodeService(new NullLogService());
		const mapFile = (await svc.folderPlace({ folder: plain })).mapFile!;
		const seeded = await svc.refresh(request(plain, { mapFile, seedFile: oldFile }));
		assert.deepStrictEqual([seeded.read, seeded.reused], [0, 1], 'the seed was used');
		assert.ok(fs.existsSync(mapFile), 'the folder index is saved');
		assert.ok(!fs.existsSync(oldFile), 'the seed is removed');
		assert.ok(fs.existsSync(other) && fs.existsSync(otherMap), 'other files (and another folder\'s map) stay');
		assert.strictEqual(await findCodeMap(nodeProjectFs, join(root, 'ws'), plain), undefined);
	});

	test('a placeholder seed (no map in it) is removed too; a seed of another folder or outside .agents/cache is never removed', async () => {
		const plain = join(root, 'plain');
		const placeholder = write('ws/.agents/cache/code_map_plain.json', `${codeMapFileStart(plain)}}\n`);
		assert.strictEqual(await findCodeMap(nodeProjectFs, join(root, 'ws'), plain), placeholder);
		const svc = new ProjectMapNodeService(new NullLogService());
		const mapFile = (await svc.folderPlace({ folder: plain })).mapFile;
		await svc.refresh(request(plain, { mapFile, seedFile: placeholder }));
		assert.ok(!fs.existsSync(placeholder));

		const notMine = write('ws2/.agents/cache/code_map_plain.json', `${codeMapFileStart(join(root, 'elsewhere'))}}\n`);
		const outside = write('ws3/code_map_plain.json', `${codeMapFileStart(plain)}}\n`);
		await new ProjectMapNodeService(new NullLogService()).refresh(request(plain, { mapFile, seedFile: notMine }), { force: true });
		await new ProjectMapNodeService(new NullLogService()).refresh(request(plain, { mapFile, seedFile: outside }), { force: true });
		assert.ok(fs.existsSync(notMine) && fs.existsSync(outside));
	});

	test('the seed stays when the folder index could not be saved', async function () {
		if (process.platform === 'win32' || process.getuid?.() === 0) {
			this.skip();
		}
		const plain = join(root, 'plain');
		const oldFile = join(root, 'ws', '.agents', 'cache', 'code_map_plain.json');
		await new ProjectMapNodeService(new NullLogService()).refresh(request(plain, { mapFile: oldFile }));
		const ro = join(root, 'ro');
		fs.mkdirSync(ro);
		fs.chmodSync(ro, 0o555);
		try {
			await new ProjectMapNodeService(new NullLogService()).refresh(request(plain, { mapFile: join(ro, 'sub', 'code_index.json'), seedFile: oldFile }));
			assert.ok(fs.existsSync(oldFile));
		} finally {
			fs.chmodSync(ro, 0o755);
		}
	});

	test('names: only `<workspace>/.agents/cache/code_map_<name>.json`', () => {
		assert.ok(isWorkspaceCodeMapFile('/w/.agents/cache/code_map_shop.json'));
		assert.ok(isWorkspaceCodeMapFile('/w/.agents/cache/code_map_shop_from_copies_2.json'));
		for (const p of ['/w/.agents/cache/code_map_.json', '/w/.agents/cache/notes.json', '/w/.agents/code_map_shop.json', '/w/cache/code_map_shop.json', '/w/.agents/cache/code_map_shop.yaml', '/w/.anyagent/index/code_index.json']) {
			assert.ok(!isWorkspaceCodeMapFile(p), p);
		}
	});
});
