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
import { folderIndexFile } from '../../common/folderIndexPlace.js';
import { ICleanMapRequest, IMapProtection } from '../../common/projectMapService.js';

/*
 * CI-250 (ANYAG-1019): a location protected after a project map was made leaves the map files without a rebuild; a map
 * built from an older protection list is neither kept nor saved; a clean map costs one look at the file.
 */
suite('CI-250 project maps follow the protection list (shared process)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	class Log extends NullLogService {
		readonly lines: string[] = [];
		override info(m: string): void { this.lines.push(m); }
		override warn(m: string): void { this.lines.push(m); }
		override trace(m: string): void { this.lines.push(m); }
	}

	let root: string;
	let repo: string;
	let at = 1;
	const p = (sig: string): IMapProtection => ({ sig, at: at++ });
	const write = (rel: string, text: string) => { const f = join(root, rel); fs.mkdirSync(join(f, '..'), { recursive: true }); fs.writeFileSync(f, text); return f; };
	const request = (folder: string, protection: IMapProtection, leaveOut: string[] = []) => ({ folder, secretFile: '', secretFolder: '', mapFile: folderIndexFile(folder), protection, leaveOut });
	const clean = (file: string, folders: string[], protection: IMapProtection, leaveOut: string[], extra: Partial<ICleanMapRequest> = {}): ICleanMapRequest => ({ file, folders, leaveOut, secretFile: '', secretFolder: '', protection, ...extra });
	const text = (file: string) => fs.readFileSync(file, 'utf8');

	setup(() => {
		root = getRandomTestPath(tmpdir(), 'ci250');
		write('repo/package.json', '{"name":"repo","scripts":{"test":"x"}}\n');
		write('repo/README.md', '# Repo\n\nA project.\n');
		write('repo/src/open.ts', 'export function open(): void { }\n');
		write('repo/Vault/hidden.ts', 'export function hiddenThing(): void { }\n');
		write('repo/Vault/README.md', '# Hidden words\n');
		repo = fs.realpathSync(join(root, 'repo'));
	});
	teardown(() => fs.rmSync(root, { recursive: true, force: true }));

	test('the entries leave the file and the memory without reading the folder; removing the protection adds them again', async () => {
		const log = new Log();
		const svc = new ProjectMapNodeService(log);
		const file = folderIndexFile(repo);
		await svc.refresh(request(repo, p('none')));
		assert.ok(/Vault/.test(text(file)) && /hiddenThing/.test(text(file)));
		// a file added now is not in the map: cleaning is no rebuild
		write('repo/src/later.ts', 'export function later(): void { }\n');
		const vault = p('vault');
		assert.strictEqual(await svc.cleanMap(clean(file, [repo], vault, ['Vault'])), true);
		const after = text(file);
		assert.ok(!/Vault|hiddenThing|Hidden words/.test(after), after);
		assert.ok(/src\/open\.ts/.test(after) && !/later/.test(after), 'the other entries stay; nothing was scanned');
		assert.strictEqual(JSON.parse(after).stats.files, JSON.parse(after).index.files.length);
		const shown = (await svc.subtree(request(repo, vault, ['Vault']), { path: '', depth: 3, page: 1 }))!;
		assert.ok(!/Vault/.test(shown.text) && /later/.test(shown.text), shown.text);
		assert.ok(!/Vault/.test(text(file)));
		await svc.refresh(request(repo, p('none')));
		assert.ok(/hiddenThing/.test(text(file)), 'the next build adds them again');
		assert.ok(!log.lines.some(l => /Vault|hidden/.test(l)), log.lines.join('\n'));
	});

	test('a clean map is not read or written again; a map changed by another program is checked again', async () => {
		const svc = new ProjectMapNodeService(new NullLogService());
		const file = folderIndexFile(repo);
		await new ProjectMapNodeService(new NullLogService()).refresh(request(repo, p('none')));
		const old = text(file);
		const vault = p('vault');
		const find = () => svc.findMaps({ roots: [repo], protection: vault });
		assert.deepStrictEqual((await find()).files.map(f => [f.file, f.clean, f.folders]), [[file, false, [repo]]]);
		await svc.cleanMap(clean(file, [repo], vault, ['Vault']));
		const mtime = fs.statSync(file).mtimeMs;
		assert.deepStrictEqual((await find()).files.map(f => f.clean), [true]);
		await svc.cleanMap(clean(file, [repo], vault, ['Vault']));
		assert.strictEqual(fs.statSync(file).mtimeMs, mtime, 'not written again');
		fs.writeFileSync(file, old);
		assert.deepStrictEqual((await find()).files.map(f => f.clean), [false]);
		assert.deepStrictEqual((await svc.findMaps({ roots: [repo], protection: p('other') })).files.map(f => f.clean), [false], 'another list: checked again');
	});

	test('a build started before the protection does not bring the entries back', async () => {
		const svc = new ProjectMapNodeService(new NullLogService());
		for (let i = 0; i < 300; i++) {
			write(`repo/many/f${i}.ts`, `export function f${i}(): void { }\n`);
		}
		const file = folderIndexFile(repo);
		await svc.refresh(request(repo, p('none')));
		const slow = svc.refresh(request(repo, p('none')), { force: true });
		await svc.cleanMap(clean(file, [repo], p('vault'), ['Vault']));
		await slow;
		assert.ok(!/Vault/.test(text(file)));
		assert.strictEqual((await svc.stats(request(repo, p('vault'), ['Vault'])))?.files, JSON.parse(text(file)).index.files.length, 'nothing newer is held in memory');
	});

	test('nested maps, older workspace maps and copies are found; a protected folder\'s map and an unreadable map are deleted', async () => {
		const svc = new ProjectMapNodeService(new NullLogService());
		const nested = join(repo, 'Vault');
		await svc.refresh(request(nested, p('none')));
		await svc.refresh(request(repo, p('none')));
		const copy = write('repo/.agents/cache/code_map_repo.json', text(folderIndexFile(repo)));
		const copied = write('repo/copy/.anyagent/index/code_index.json', text(folderIndexFile(repo)));
		const broken = write('repo/broken/.anyagent/index/code_index.json', '{"folder":"/x","index":{"files":[{"p":"Vault/');
		write('repo/node_modules/x/.anyagent/index/code_index.json', '{}');
		const vault = p('vault');
		const real = fs.realpathSync(root);
		const found = await new ProjectMapNodeService(new NullLogService()).findMaps({ roots: [root], protection: vault });
		assert.deepStrictEqual(found.files.map(f => f.file.slice(real.length + 1)).sort(), ['repo/.agents/cache/code_map_repo.json', 'repo/.anyagent/index/code_index.json', 'repo/Vault/.anyagent/index/code_index.json', 'repo/broken/.anyagent/index/code_index.json', 'repo/copy/.anyagent/index/code_index.json']);
		assert.strictEqual(found.incomplete, false);
		assert.deepStrictEqual(found.files.find(f => f.file.includes('/copy/'))!.folders, [repo, join(repo, 'copy')], 'the folder it names and the one it lies in');
		for (const f of [copy, copied, broken]) {
			assert.strictEqual(await svc.cleanMap(clean(f, [repo], vault, ['Vault'])), true);
		}
		assert.ok(!/Vault/.test(text(copy)) && !/Vault/.test(text(copied)));
		assert.ok(!fs.existsSync(broken));
		await svc.cleanMap(clean(folderIndexFile(nested), [nested], vault, [], { remove: true }));
		assert.ok(!fs.existsSync(folderIndexFile(nested)));
	});

	test('case is ignored where the computer ignores it; secret names of older maps leave too; a map that cannot be written says so', async function () {
		const svc = new ProjectMapNodeService(new NullLogService());
		const file = folderIndexFile(repo);
		await svc.refresh(request(repo, p('none')));
		const o = JSON.parse(text(file));
		o.index.files.push({ ...o.index.files[0], p: 'conf/.env.local' });
		fs.writeFileSync(file, JSON.stringify(o));
		await svc.cleanMap(clean(file, [repo], p('v'), ['vault'], { hiddenIgnoreCase: true }));
		assert.ok(!/Vault|\.env/.test(text(file)));
		if (process.platform === 'win32' || process.getuid?.() === 0) {
			this.skip();
		}
		fs.chmodSync(join(file, '..'), 0o555);
		try {
			assert.strictEqual(await svc.cleanMap(clean(file, [repo], p('w'), ['src'])), false);
		} finally {
			fs.chmodSync(join(file, '..'), 0o755);
		}
	});
});
