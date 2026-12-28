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
import { ProjectMapNodeService } from '../../node/projectMapNodeService.js';
import { fallbackIndexFile, folderIndexFile, gitExcludeLine } from '../../common/folderIndexPlace.js';
import { codeMapFileStart } from '../../common/workspaceCodeMaps.js';

/*
 * UI-181 (ANYAG-0896): the index of a folder is kept in the folder itself (`<folder>/.anyagent/index/code_index.json`),
 * shared by every workspace (a second user of the folder reuses it without reading a file again), kept out of Git through
 * `.git/info/exclude`, never indexed itself, refreshed when a file changes, seeded once from an older map.
 */
suite('UI-181 folder index (shared process)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	const write = (rel: string, text: string) => { const p = join(root, rel); fs.mkdirSync(join(p, '..'), { recursive: true }); fs.writeFileSync(p, text); };
	const request = (folder: string, extra: object = {}) => ({ folder, secretFile: '', secretFolder: '', ...extra });

	setup(() => {
		root = getRandomTestPath(tmpdir(), 'ui181-index');
		write('repo/.git/HEAD', 'ref: refs/heads/main\n');
		write('repo/.git/info/exclude', '# git ls-files --others --exclude-from=.git/info/exclude\n');
		write('repo/app/src/alpha.ts', 'export class Alpha {\n\trun(): number {\n\t\treturn 1;\n\t}\n}\n');
		write('repo/app/README.md', '# App\n');
		write('plain/src/beta.ts', 'export function beta(): void { }\n');
	});

	teardown(() => {
		fs.rmSync(root, { recursive: true, force: true });
	});

	test('the place: inside the folder; inside a Git repository the index folder is added to .git/info/exclude once', async () => {
		const app = join(root, 'repo', 'app');
		const svc = new ProjectMapNodeService(new NullLogService());
		const place = await svc.folderPlace({ folder: app });
		assert.deepStrictEqual(place, { mapFile: join(app, '.anyagent', 'index', 'code_index.json'), inFolder: true, gitExcluded: join(root, 'repo', '.git', 'info', 'exclude') });
		assert.ok(fs.statSync(join(app, '.anyagent', 'index')).isDirectory());
		const exclude = fs.readFileSync(join(root, 'repo', '.git', 'info', 'exclude'), 'utf8');
		assert.ok(exclude.split('\n').includes('/app/.anyagent/index/'), exclude);
		// a second service (another window) finds the line there and adds nothing
		const again = await new ProjectMapNodeService(new NullLogService()).folderPlace({ folder: app });
		assert.strictEqual(again.gitExcluded, undefined);
		assert.strictEqual(fs.readFileSync(join(root, 'repo', '.git', 'info', 'exclude'), 'utf8'), exclude);
		// not a repository: no exclude
		assert.deepStrictEqual(await svc.folderPlace({ folder: join(root, 'plain') }), { mapFile: folderIndexFile(join(root, 'plain')), inFolder: true });
	});

	test('one index for every user of the folder: the second reads no file again; a changed file is read on the next refresh; the index is never indexed', async () => {
		const app = join(root, 'repo', 'app');
		const first = new ProjectMapNodeService(new NullLogService());
		const mapFile = (await first.folderPlace({ folder: app })).mapFile!;
		const built = await first.refresh(request(app, { mapFile }));
		assert.deepStrictEqual([built.files, built.read, built.reused], [2, 2, 0]);
		const saved = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
		assert.strictEqual(saved.folder, app);
		assert.ok(saved.index.files.every((f: { p: string }) => !f.p.startsWith('.anyagent')), 'the index folder is not in the index');
		assert.ok(!(saved.index.skipped ?? []).some((p: string) => p.startsWith('.anyagent')), 'nor listed as left out');
		// another workspace / window (a new service, nothing in memory) uses the same folder: everything reused
		const second = new ProjectMapNodeService(new NullLogService());
		const reused = await second.refresh(request(app, { mapFile: (await second.folderPlace({ folder: app })).mapFile }));
		assert.deepStrictEqual([reused.files, reused.read, reused.reused], [2, 0, 2]);
		// a new file: the next refresh reads only it
		write('repo/app/src/gamma.ts', 'export function gamma(): number {\n\treturn 3;\n}\n');
		const third = new ProjectMapNodeService(new NullLogService());
		const fresh = await third.refresh(request(app, { mapFile }));
		assert.deepStrictEqual([fresh.files, fresh.read, fresh.reused], [3, 1, 2]);
		assert.ok(fs.readFileSync(mapFile, 'utf8').includes('gamma.ts'));
	});

	test('an older map (CI-199 workspace store) seeds the folder index once', async () => {
		const plain = join(root, 'plain');
		const old = new ProjectMapNodeService(new NullLogService());
		const oldFile = join(root, 'ws', '.agents', 'cache', 'code_map_plain.json');
		await old.refresh(request(plain, { mapFile: oldFile }));
		assert.ok(fs.readFileSync(oldFile, 'utf8').startsWith(codeMapFileStart(plain)));
		const svc = new ProjectMapNodeService(new NullLogService());
		const mapFile = (await svc.folderPlace({ folder: plain })).mapFile!;
		const seeded = await svc.refresh(request(plain, { mapFile, seedFile: oldFile }));
		assert.deepStrictEqual([seeded.read, seeded.reused], [0, 1]);
		assert.ok(fs.existsSync(mapFile));
	});

	test('a folder that cannot be written to: the index goes to AnyAgent\'s own data folder, keyed by the folder path', async function () {
		if (process.platform === 'win32' || process.getuid?.() === 0) {
			this.skip();
		}
		const ro = join(root, 'readonly');
		write('readonly/a.ts', 'export const a = 1;\n');
		fs.chmodSync(ro, 0o555);
		const home = process.env.HOME;
		process.env.HOME = join(root, 'home');
		try {
			const place = await new ProjectMapNodeService(new NullLogService()).folderPlace({ folder: ro });
			assert.strictEqual(place.inFolder, false);
			assert.ok(place.mapFile?.startsWith(join(root, 'home', '.anyagent', 'folder_indexes', 'readonly_')), place.mapFile);
			assert.ok(!fs.existsSync(join(ro, '.anyagent')));
		} finally {
			process.env.HOME = home;
			fs.chmodSync(ro, 0o755);
		}
	});

	test('names: the Git exclude line, the fallback file in AnyAgent\'s own data folder', () => {
		assert.strictEqual(gitExcludeLine('/r', '/r'), '/.anyagent/index/');
		assert.strictEqual(gitExcludeLine('/r', '/r/a/b'), '/a/b/.anyagent/index/');
		assert.strictEqual(fallbackIndexFile('/home/me/.anyagent', '/Volumes/ro/shop', '0123456789abcdef0123'), '/home/me/.anyagent/folder_indexes/shop_0123456789ab.json');
	});
});
