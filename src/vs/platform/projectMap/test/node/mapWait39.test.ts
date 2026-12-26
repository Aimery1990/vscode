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
import { nodeIndexFs, ProjectMapNodeService } from '../../node/projectMapNodeService.js';
import { folderIndexFile } from '../../common/folderIndexPlace.js';
import { IProjectMapStats, PROJECT_MAP_LIMITS } from '../../common/projectMapIndex.js';
import { IMapProtection, IProjectMapRequest } from '../../common/projectMapService.js';
import { codeMapFileStart } from '../../common/workspaceCodeMaps.js';

/*
 * AI-39 (ANYAG-1182): nobody waits long for a project map. A folder of 150,000 files held up the start of a card for
 * 100 seconds: its map was made twice, one after the other. Now an answer with a time limit comes from the map that is
 * there, a map tells what is there and not what is missing when it is not up to date, a map that takes long is not made
 * again and again, and the computer's own folder for temporary files gets none by itself.
 */
suite('AI-39 nobody waits long for a project map (shared process)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let root: string;
	let repo: string;
	/** The folders listed so far: one listing of a project's own folder is one build of its map. */
	let listed: string[];
	let open: () => void;
	const shared = nodeIndexFs as { readdir: typeof nodeIndexFs.readdir };
	const readdir = shared.readdir;

	const write = (rel: string, text: string) => { const p = join(root, rel); fs.mkdirSync(join(p, '..'), { recursive: true }); fs.writeFileSync(p, text); };
	const request = (extra: Partial<IProjectMapRequest> = {}): IProjectMapRequest => ({ folder: repo, secretFile: '', secretFolder: '', mapFile: folderIndexFile(repo), ...extra });
	const service = () => new ProjectMapNodeService(new NullLogService());
	const builds = () => listed.filter(d => d === repo).length;
	/** From here on a folder is listed only after `open()`: a build that takes as long as the test wants. */
	const close = () => {
		const gate = new Promise<void>(resolve => { open = resolve; });
		shared.readdir = async dir => { listed.push(dir); await gate; return readdir(dir); };
	};
	const held = (svc: ProjectMapNodeService) => (svc as unknown as { held: Map<string, { checkedAt: number; since?: number; tookMs?: number; stats: IProjectMapStats }> }).held.get(repo)!;
	const until = async (what: () => boolean) => { for (let i = 0; i < 500 && !what(); i++) { await new Promise(resolve => setTimeout(resolve, 5)); } assert.ok(what()); };

	setup(() => {
		root = getRandomTestPath(tmpdir(), 'ai39');
		write('repo/src/cart.ts', 'export class Cart {\n\tadd(): void { }\n}\n');
		write('repo/src/total.ts', 'export function total(): number {\n\treturn 1;\n}\n');
		write('repo/Vault/key.ts', 'export function hiddenThing(): void { }\n');
		repo = fs.realpathSync(join(root, 'repo'));
		listed = [];
		open = () => { };
		shared.readdir = async dir => { listed.push(dir); return readdir(dir); };
	});

	teardown(() => {
		open();
		shared.readdir = readdir;
		fs.rmSync(root, { recursive: true, force: true });
	});

	test('no map yet: the answer comes without one, a second one does not wait for the same build again, and the map is made beside it', async () => {
		const svc = service();
		close();
		assert.deepStrictEqual(await svc.overview(request(), 4000, 60), { text: '' });
		const started = Date.now();
		assert.deepStrictEqual(await svc.overview(request(), 4000, 60), { text: '' });
		assert.ok(Date.now() - started < 50, `the second answer came after ${Date.now() - started} ms`);
		const answer = await svc.checkReferences(request(), { paths: [{ path: 'src/cart.ts', line: 3 }, { path: 'src/cart.ts', line: 9 }, { path: 'src/none.ts' }], names: ['Cart'] }, 60);
		assert.deepStrictEqual(answer, {
			folder: repo, knows: 'none', names: [{ name: 'Cart', state: 'unchecked' }],
			paths: [{ path: 'src/cart.ts', state: 'found', match: 'src/cart.ts', line: 3, lines: 3, lineOk: true }, { path: 'src/cart.ts', state: 'found', match: 'src/cart.ts', line: 9, lines: 3, lineOk: false }, { path: 'src/none.ts', state: 'unchecked' }]
		});
		assert.strictEqual(builds(), 1, 'one build for all of them');
		open();
		const ready = await svc.overview(request(), 4000);
		assert.match(ready.text, /^PROJECT OVERVIEW: .*repo\nSize: 3 files/);
		assert.deepStrictEqual([builds(), ready.asOf], [1, undefined]);
		// ready in time: as before
		assert.strictEqual((await svc.overview(request(), 4000, 60)).text, ready.text);
	});

	test('a map from before is there: the overview is made from it and says from when it is; its new map comes beside it', async () => {
		await service().overview(request(), 4000);
		const builtAt = JSON.parse(fs.readFileSync(folderIndexFile(repo), 'utf8')).stats.builtAt;
		write('repo/src/later.ts', 'export const later = 1;\n');
		const svc = service();
		close();
		const old = await svc.overview(request(), 4000, 60);
		assert.deepStrictEqual([/Size: (\d+) files/.exec(old.text)?.[1], old.asOf], ['3', builtAt]);
		open();
		await until(() => /later\.ts/.test(fs.readFileSync(folderIndexFile(repo), 'utf8')));
		const now = await svc.overview(request(), 4000, 60);
		assert.deepStrictEqual([/Size: (\d+) files/.exec(now.text)?.[1], now.asOf], ['4', undefined]);
	});

	test('protected locations: an older map gives an answer only without them; one of another protection list and an older copy elsewhere give none', async () => {
		const p = (sig: string, at: number): IMapProtection => ({ sig, at });
		const none = request({ protection: p('none', 1) });
		const vault = request({ protection: p('vault', 2), leaveOut: ['Vault'], hidden: ['Vault'] });
		const text = async (svc: ProjectMapNodeService, r: IProjectMapRequest) => { const a = await svc.overview(r, 4000, 60); open(); return a.text; };
		await service().overview(none, 4000);
		close();
		assert.match(await text(service(), vault), /Size: 2 files/, 'the file on the disk was cleaned first');

		// in memory: made with another list
		const svc = service();
		fs.rmSync(folderIndexFile(repo));
		await svc.overview({ ...none, mapFile: undefined }, 4000);
		close();
		assert.strictEqual(await text(svc, { ...vault, mapFile: undefined }), '');

		// the workspace's older copy: nobody checked it
		const seedFile = join(root, 'ws', '.agents', 'cache', 'code_map_repo.json');
		await service().refresh({ ...none, mapFile: seedFile });
		assert.ok(fs.readFileSync(seedFile, 'utf8').startsWith(codeMapFileStart(repo)));
		fs.rmSync(folderIndexFile(repo), { force: true });
		close();
		assert.strictEqual(await text(service(), { ...vault, seedFile }), '');
	});

	test('a map that takes longer than anybody waits: used as it is, and made again for a tenth of the time at most', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		const map = held(svc);
		const age = (ms: number, took: number, reused = 3) => { map.since = map.checkedAt = Date.now() - ms; map.tookMs = took; map.stats = { ...map.stats, reused, read: 0 }; };
		close();
		age(25_000, 3_000);
		assert.ok((await svc.overview(request(), 4000, 60)).asOf);
		assert.strictEqual(builds(), 1, '25 s old, 3 s of work: not made again');
		age(35_000, 3_000);
		const started = Date.now();
		assert.ok((await svc.overview(request(), 4000, 200)).asOf);
		assert.ok(Date.now() - started < 150, 'not waited for');
		// (made again beside the answer)
		await until(() => builds() === 2);
		open();
		await until(() => held(svc) !== map);

		// the first build had to read everything: the next one can be quick, so it gets its chance; a quick one is always waited for
		for (const [took, reused] of [[3_000, 0], [10, 3]]) {
			const mine = held(svc);
			mine.since = mine.checkedAt = Date.now() - 25_000;
			mine.tookMs = took;
			mine.stats = { ...mine.stats, reused, read: reused ? 0 : 3 };
			assert.strictEqual((await svc.overview(request(), 4000, 2_000)).asOf, undefined);
		}

		// a folder of pictures: they are listed, never read
		close();
		const pictures = held(svc);
		pictures.since = pictures.checkedAt = Date.now() - 35_000;
		pictures.tookMs = 3_000;
		pictures.stats = { ...pictures.stats, reused: 0, read: 0 };
		const again = Date.now();
		assert.ok((await svc.overview(request(), 4000, 200)).asOf);
		assert.ok(Date.now() - again < 150, 'not waited for');
	});

	test('the map tools: nothing yet, the older map with its time, the new one', async () => {
		const svc = service();
		const both = async (ms?: number) => [await svc.subtree(request(), { path: 'src', depth: 2, page: 1 }, ms), await svc.findSymbol(request(), { name: 'Cart' }, ms)] as const;
		close();
		assert.deepStrictEqual(await both(60), [undefined, undefined]);
		open();
		const [tree, hits] = await both();
		assert.deepStrictEqual([tree?.found, tree?.asOf, hits?.hits.length, hits?.asOf], [true, undefined, 1, undefined]);
		close();
		const map = held(svc);
		// (its build was over a moment ago and began before that: what was written meanwhile may be missing)
		map.since = Date.now() - 25_000;
		map.checkedAt = Date.now() - 5_000;
		assert.deepStrictEqual(await both(60), [{ ...tree, asOf: map.since }, { ...hits, asOf: map.since }]);
	});

	test('a folder with more files than a map holds: the answers say so', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		Object.assign((held(svc) as unknown as { index: object }).index, { truncated: true });
		const tree = await svc.subtree(request(), { path: 'none', depth: 2, page: 1 }, 60);
		assert.deepStrictEqual([tree?.found, tree?.part, (await svc.findSymbol(request(), { name: 'none' }, 60))?.part], [false, true, true]);
	});

	test('a file is gone, or a link to a protected one is in its place: find_symbol names only what is there, and never reads through the link', async () => {
		write('repo/src/use.ts', 'import { Cart } from "./cart";\nnew Cart();\n');
		write('repo/Vault/list.ts', 'export class Cart { hidden = 1; }\n');
		const svc = service();
		const mine = request({ hidden: ['Vault'], leaveOut: ['Vault'] });
		const find = async (name: string) => { const r = (await svc.findSymbol(mine, { name, references: true }, 2_000))!; return [r.total, r.hits.map(h => `${h.path} ${h.text}`), r.references ?? []]; };
		assert.deepStrictEqual(await find('Cart'), [1, ['src/cart.ts export class Cart {'], ['src/use.ts:1: import { Cart } from "./cart";', 'src/use.ts:2: new Cart();']]);
		fs.rmSync(join(repo, 'src', 'use.ts'));
		fs.symlinkSync(join('..', 'Vault', 'list.ts'), join(repo, 'src', 'use.ts'));
		assert.deepStrictEqual(await find('Cart'), [1, ['src/cart.ts export class Cart {'], []]);
		fs.rmSync(join(repo, 'src', 'cart.ts'));
		fs.symlinkSync(join('..', 'Vault', 'list.ts'), join(repo, 'src', 'cart.ts'));
		fs.rmSync(join(repo, 'src', 'total.ts'));
		assert.deepStrictEqual([await find('Cart'), await find('total')], [[0, [], []], [0, [], []]]);
		assert.strictEqual(builds(), 1);
	});

	test('the computer slept while a map was made: that is not the time the map takes', async () => {
		const svc = service();
		const now = Date.now;
		close();
		await svc.overview(request(), 4000, 30);
		try {
			Date.now = () => now() + 2 * 60 * 60_000;
			open();
			await until(() => !!held(svc));
			assert.ok(held(svc).tookMs! <= PROJECT_MAP_LIMITS.maxBuildMs, `${held(svc).tookMs}`);
		} finally {
			Date.now = now;
		}
	});

	test('a map that takes 5 seconds or more is not waited for again and again, also by a tool that has more time', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		const map = held(svc);
		Object.assign(map, { since: Date.now() - 31_000, checkedAt: Date.now() - 23_000, tookMs: 8_000, stats: { ...map.stats, reused: 3, read: 0 } });
		assert.ok((await svc.findSymbol(request(), { name: 'Cart' }, 10_000))?.asOf);
		assert.strictEqual(builds(), 1);
	});

	test('a file written while the map was being built is not called missing: a map counts from the start of its build for a check of references', async () => {
		const svc = service();
		const query = { paths: [{ path: 'src/fresh.ts' }], names: ['freshThing'] };
		const states = async () => { const a = await svc.checkReferences(request(), query, 2_000); return [a.knows, a.paths[0].state, a.names[0].state]; };
		await svc.overview(request(), 4000);
		// (it was ready just now, and took long)
		held(svc).since = Date.now() - 60_000;
		write('repo/src/fresh.ts', 'export function freshThing(): void { }\n');
		assert.deepStrictEqual(await states(), [undefined, 'found', 'found']);
		assert.strictEqual(builds(), 2, 'a new map');

		// one that is being built already was begun too early as well
		write('repo/src/Late.ts', 'export const x = 1;\n');
		held(svc).since = held(svc).checkedAt = 0;
		close();
		const running = (svc as unknown as { running: Map<string, { since: number }> }).running;
		const none = () => svc.checkReferences(request(), { paths: [{ path: 'src/none.ts' }], names: [] }, 60_000).then(a => [a.knows, a.paths[0].state]);
		const first = none();
		[...running.values()][0].since -= 1_000;
		open();
		assert.deepStrictEqual(await first, [undefined, 'missing']);
		held(svc).since = held(svc).checkedAt = 0;
		close();
		await svc.overview(request(), 4000, 60);
		[...running.values()][0].since -= 5_000;
		const joined = none();
		open();
		assert.deepStrictEqual(await joined, ['part', 'unchecked']);
	});

	test('an older map: what is gone or moved since is not found, and a line is past the end only of the very file that was named', async () => {
		write('repo/docs/plan.md', '# Plan\n');
		write('repo/a/x.ts', 'export const a = 1;\n');
		write('repo/bbbb/x.ts', 'export const b = 1;\n');
		const svc = service();
		await svc.overview(request(), 4000);
		held(svc).since = held(svc).checkedAt = 0;
		write('repo/src/cart.ts', '// moved\n');
		fs.rmSync(join(repo, 'src', 'total.ts'));
		fs.mkdirSync(join(repo, 'docs', 'old'));
		fs.renameSync(join(repo, 'docs', 'plan.md'), join(repo, 'docs', 'old', 'plan.md'));
		write('repo/bbbb/x.ts', 'export const b = 1;\n'.repeat(50));
		close();
		const a = await svc.checkReferences(request(), {
			paths: [{ path: 'src/total.ts' }, { path: 'plan.md' }, { path: 'docs/old/plan.md' }, { path: 'x.ts', line: 40 }, { path: './a/x.ts', line: 40 }, { path: 'bbbb/x.ts', line: 40 }, { path: 'src/cart.ts', line: 2 }], names: ['total', 'Cart', 'a']
		}, 60);
		assert.deepStrictEqual([a.knows, a.paths.map(p => `${p.path} ${p.state} ${p.match ?? ''} ${p.lineOk ?? ''}`.trim()), a.names.map(n => n.state)], ['part', [
			'src/total.ts unchecked', 'plan.md unchecked', 'docs/old/plan.md found docs/old/plan.md', 'x.ts found a/x.ts', './a/x.ts found a/x.ts false', 'bbbb/x.ts found bbbb/x.ts true', 'src/cart.ts found src/cart.ts false'
		], ['unchecked', 'unchecked', 'found']]);
	});

	test('a protected place is not confirmed by a look at the disk, also when it is a link to a file that is not protected', async () => {
		fs.symlinkSync(join('..', 'src', 'cart.ts'), join(repo, 'Vault', 'customers.ts'));
		write('repo/conf/dev.txt', 'A=1\n');
		fs.symlinkSync(join('conf', 'dev.txt'), join(repo, '.env'));
		close();
		const a = await service().checkReferences(request({ hidden: ['Vault'], leaveOut: ['Vault'] }), { paths: [{ path: 'Vault/customers.ts' }, { path: './Vault/./customers.ts' }, { path: '.env', line: 1 }, { path: 'conf/dev.txt' }], names: [] }, 60);
		assert.deepStrictEqual(a.paths.map(p => p.state), ['unchecked', 'unchecked', 'unchecked', 'found']);
	});

	test('the protection list changes: the map on the disk is used at once, and one that is being built with the older list is not kept', async () => {
		const p = (sig: string, at: number): IMapProtection => ({ sig, at });
		const one = request({ protection: p('one', 1) });
		const two = request({ protection: p('two', 2), leaveOut: ['Vault'], hidden: ['Vault'] });
		const svc = service();
		await svc.overview(one, 4000);
		close();
		assert.match((await svc.overview(two, 4000, 60)).text, /Size: 2 files/, 'the file on the disk, not the map in memory, which was made with the older list');
		open();
		await until(() => (svc as unknown as { running: Map<string, unknown> }).running.size === 0);

		fs.rmSync(folderIndexFile(repo));
		const fresh = service();
		close();
		assert.strictEqual((await fresh.overview(one, 4000, 60)).text, '');
		await fresh.findMaps({ roots: [repo], shallow: true, protection: p('two', 2) });
		open();
		await until(() => (fresh as unknown as { running: Map<string, unknown> }).running.size === 0);
		assert.deepStrictEqual([held(fresh), fs.existsSync(folderIndexFile(repo))], [undefined, false]);
	});

	test('the start of a run: a file the card before wrote a few seconds ago is found, and what is not there is said to be missing', async () => {
		const svc = service();
		const query = { paths: [{ path: 'cart.ts' }, { path: 'nobody_wrote_this.md' }], names: [], before: true };
		await svc.overview(request(), 4000);
		for (const [i, seconds] of [2, 8, 19, 60].entries()) {
			held(svc).since = held(svc).checkedAt = Date.now() - seconds * 1000;
			write(`repo/reports/report${i}.md`, '# Week\n');
			const a = await svc.checkReferences(request(), { ...query, paths: [{ path: `report${i}.md` }, ...query.paths] }, 3_000);
			// (of a name without a folder "unchecked" means: a whole map does not have it)
			assert.deepStrictEqual([a.knows, a.paths.map(p => p.state), builds()], [undefined, ['found', 'found', 'unchecked'], i + 2], `${seconds}`);
		}
	});

	test('names in the files the run changed: found as the files are now, whatever the map knows; not in a document, nor in a protected file', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		write('repo/src/week.py', 'def week_report():\n    return 1\n\ndef other_week():\n    pass\n');
		write('repo/plan.md', 'Use `only_planned`.\n');
		write('repo/Vault/key.ts', 'export function hiddenThing(): void { }\n');
		write('repo/.env', 'SECRET_THING=1\n');
		const names = ['week_report', 'renamed_since', 'only_planned', 'hiddenThing', 'SECRET_THING', 'Cart'];
		const changed = ['src/cart.ts', 'src/gone.py', 'plan.md', 'Vault/key.ts', '.env', '../outside.ts', 'src/week.py'];
		const mine = (extra: Partial<IProjectMapRequest> = {}) => request({ hidden: ['Vault'], leaveOut: ['Vault'], hideSecret: true, ...extra });
		const look = async (svc: ProjectMapNodeService, req: IProjectMapRequest) => { const a = await svc.checkReferences(req, { paths: [], names, changed }, 60); return [a.knows, ...a.names.map(n => `${n.name} ${n.state}${n.where ? ` ${n.where}` : ''}`)]; };
		const others = (state: string) => ['renamed_since', 'only_planned', 'hiddenThing', 'SECRET_THING'].map(n => `${n} ${state}`);
		// an older map
		held(svc).since = held(svc).checkedAt = 0;
		close();
		assert.deepStrictEqual(await look(svc, mine()), ['part', 'week_report found src/week.py:1', ...others('unchecked'), 'Cart found src/cart.ts:1']);
		// none yet
		fs.rmSync(folderIndexFile(repo));
		assert.deepStrictEqual(await look(service(), mine()), ['none', 'week_report found src/week.py:1', ...others('unchecked'), 'Cart found src/cart.ts:1']);
		// the computer's folder for temporary files: it says nothing about what it does not find
		assert.deepStrictEqual(await look(service(), mine({ mapFile: undefined, temporary: true })), ['part', 'week_report found src/week.py:1', 'Cart found src/cart.ts:1']);
		open();
		// an up-to-date one does not hold what is ignored
		write('repo/.gitignore', 'src/week.py\n');
		assert.deepStrictEqual(await look(service(), mine()).then(a => a.slice(0, 3)), [undefined, 'week_report found src/week.py:1', 'renamed_since missing']);
	});

	test('a file written just after the map was made, or one that is ignored, is not called missing', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		write('repo/src/after.ts', 'export const x = 1;\n\n');
		const a = await svc.checkReferences(request(), { paths: [{ path: 'src/after.ts', line: 2 }, { path: 'src/none.ts' }], names: [] }, 2_000);
		assert.deepStrictEqual([builds(), a.knows, a.paths], [1, undefined, [{ path: 'src/after.ts', state: 'found', match: 'src/after.ts', line: 2, lines: 2, lineOk: true }, { path: 'src/none.ts', state: 'missing' }]]);
	});

	test('references with an older map: what is there is found, on the disk too; nothing is called missing', async () => {
		const svc = service();
		await svc.overview(request(), 4000);
		held(svc).since = held(svc).checkedAt = 0;
		write('repo/src/new.ts', 'export function brandNew(): void { }\n\n\n');
		write('repo/src/total.ts', 'export function total(): number {\n\treturn 1;\n}\n\n\n\n');
		write('repo/.env', 'TOKEN=1\n');
		write('outside.ts', 'export const x = 1;\n');
		fs.symlinkSync(join(root, 'outside.ts'), join(repo, 'src', 'link.ts'));
		close();
		const query = {
			paths: [{ path: 'src/cart.ts' }, { path: 'src/new.ts', line: 2 }, { path: 'src/total.ts', line: 5 }, { path: 'src/crat.ts' }, { path: '.env' }, { path: 'Vault/key.ts' }, { path: '../outside.ts' }, { path: 'src/link.ts' }, { path: 'src' }],
			names: ['Cart', 'brandNew']
		};
		const mine = request({ hidden: ['Vault'], leaveOut: ['Vault'], hideSecret: true });
		const a = await svc.checkReferences(mine, query, 60);
		assert.deepStrictEqual([a.knows, a.paths.map(p => `${p.path} ${p.state}${p.lineOk === undefined ? '' : ` ${p.lineOk}`}`), a.names.map(n => `${n.name} ${n.state}`)], ['part', [
			'src/cart.ts found', 'src/new.ts found true', 'src/total.ts found true', 'src/crat.ts unchecked', '.env unchecked', 'Vault/key.ts unchecked', '../outside.ts unchecked', 'src/link.ts unchecked', 'src unchecked'
		], ['Cart found', 'brandNew unchecked']]);
		assert.strictEqual(a.paths[3].suggestion, 'src/cart.ts');
		open();
		// up to date: as before
		const b = await svc.checkReferences(mine, query);
		assert.deepStrictEqual([b.knows, b.paths[1].state, b.paths[3].state, b.names[1].state], [undefined, 'found', 'missing', 'found']);
	});

	test('the computer\'s folder for temporary files: no map and no index folder in it; a file in it is found where it is named; a project inside it is a project', async () => {
		const before = process.env.TMPDIR;
		process.env.TMPDIR = root;
		try {
			const svc = service();
			if (process.platform !== 'win32') {
				assert.deepStrictEqual(await svc.folderPlace({ folder: root }), { inFolder: false, temporary: true });
				assert.deepStrictEqual(await svc.folderPlace({ folder: '/tmp' }), { inFolder: false, temporary: true });
				assert.ok(!fs.existsSync(join(root, '.anyagent')));
			}
			assert.deepStrictEqual(await svc.folderPlace({ folder: repo }), { mapFile: folderIndexFile(repo), inFolder: true });
		} finally {
			if (before === undefined) {
				delete process.env.TMPDIR;
			} else {
				process.env.TMPDIR = before;
			}
		}
		const a = await service().checkReferences(request({ mapFile: undefined, temporary: true }), { paths: [{ path: 'src/cart.ts' }, { path: 'cart.ts' }], names: ['Cart'] }, 60);
		assert.deepStrictEqual(a, { folder: repo, knows: 'part', names: [], paths: [{ path: 'src/cart.ts', state: 'found', match: 'src/cart.ts' }, { path: 'cart.ts', state: 'unchecked' }] });
		assert.strictEqual(listed.length, 0, 'nothing was listed');
	});
});
