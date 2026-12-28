/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { createFileSystemProviderError, FileSystemProviderCapabilities, FileSystemProviderErrorCode, FilePermission, FileType } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { filesOfCommand } from '../../../common/commandFiles.js';
import { IFileBeforeAfter } from '../../../common/fileProgress.js';
import { changedSince, contentsAt, IRestoreCall, IRestoreIndex, lastPointWithout, newRestoreIndex, NOT_KEPT, parseRestoreIndex, pointTitle, RESTORE_LIMITS } from '../../../common/restorePoints.js';
import { IJobPoints } from '../../../browser/orchestration/jobHost.js';
import { TEXT_NOT_KNOWN } from '../../../common/repoEvidence.js';
import { IRestoreHost, RestorePointRun } from '../../../browser/restorePointRun.js';

/*
 * AI-07: several tasks of a run change files at the same time. What a file was before a call belongs to that call; the
 * record is one for all; going back touches the named files only, and never what somebody else or another task did.
 */
suite('AI-07 restore points of several tasks at the same time', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const ROOT = URI.file('/home/u/appdata/User/anyagent/restorePoints');
	const A = '/proj/a.ts';
	const B = '/proj/b.ts';

	class Disk extends InMemoryFileSystemProvider {
		/** Writes of files with this in their path fail. */
		full: string | undefined;
		/** Files that cannot be read. */
		readonly locked = new Set<string>();
		override get capabilities() { return super.capabilities | FileSystemProviderCapabilities.FileRealpath; }
		/** Links: the path and where it leads. */
		readonly links = new Map<string, string>();
		/** Files that can be run. */
		readonly programs = new Set<string>();
		/** Runs once, right after the record was saved the next time. */
		onSaved: (() => Promise<unknown>) | undefined;
		override async writeFile(...args: Parameters<InMemoryFileSystemProvider['writeFile']>): Promise<void> {
			if (this.full && args[0].path.includes(this.full)) {
				throw new Error('ENOSPC: no space left on device');
			}
			await super.writeFile(this.follow(args[0]), args[1], args[2]);
			if (this.onSaved && args[0].path.endsWith('/index.json')) {
				const then = this.onSaved;
				this.onSaved = undefined;
				await then();
			}
		}
		private follow(resource: URI): URI {
			const link = [...this.links].find(([from]) => resource.path === from || resource.path.startsWith(`${from}/`));
			return link ? resource.with({ path: link[1] + resource.path.slice(link[0].length) }) : resource;
		}
		async realpath(resource: URI): Promise<string> {
			await super.stat(this.follow(resource));
			return this.follow(resource).path;
		}
		override async stat(resource: URI) {
			const s = await super.stat(this.follow(resource));
			return this.links.has(resource.path) ? { ...s, type: s.type | FileType.SymbolicLink } : this.programs.has(resource.path) ? { ...s, permissions: FilePermission.Executable } : s;
		}
		override async readFile(resource: URI): Promise<Uint8Array> {
			resource = this.follow(resource);
			if (this.locked.has(resource.path)) {
				throw createFileSystemProviderError('EACCES: permission denied', FileSystemProviderErrorCode.NoPermissions);
			}
			return super.readFile(resource);
		}
	}

	async function disk(texts: Record<string, string | VSBuffer> = {}) {
		const files = store.add(new FileService(new NullLogService()));
		const provider = store.add(new Disk());
		store.add(files.registerProvider(Schemas.file, provider));
		const write = (path: string, text: string | VSBuffer) => files.writeFile(URI.file(path), typeof text === 'string' ? VSBuffer.fromString(text) : text);
		const bytes = async (path: string) => await files.exists(URI.file(path)) ? (await files.readFile(URI.file(path))).value : undefined;
		for (const [path, text] of Object.entries(texts)) {
			await write(path, text);
		}
		return { files, provider, write, bytes, read: async (path: string) => (await bytes(path))?.toString(), del: (path: string) => files.del(URI.file(path)) };
	}
	type D = Awaited<ReturnType<typeof disk>>;

	async function open(d: D, o: Partial<IRestoreHost> = {}, id?: string) {
		const run = await RestorePointRun.open({ files: d.files, root: ROOT, isProtected: async p => p.startsWith('/proj/vault'), shown: p => p.replace('/proj/', ''), notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true, ...o }, 'card', id);
		const back: IFileBeforeAfter[][] = [];
		const job = run.forJob(files => { back.push([...files]); });
		// (a job names a point with the record it is in; here its number is enough)
		const ref = (n: string) => `${run.id}/${n}`;
		const points: IJobPoints = {
			keep: async (title, forTest) => (await job.keep(title, forTest))?.replace(`${run.id}/`, ''),
			since: (n, paths) => job.since(ref(n), paths), putBack: (n, paths, proven) => job.putBack(ref(n), paths, proven), release: (n, keepAs, files) => job.release(ref(n), keepAs, files),
			tryOut: (before, after, paths, work) => job.tryOut(ref(before), ref(after), paths, work), contentOf: (n, path) => job.contentOf(ref(n), path)
		};
		return { run, points, back, job };
	}
	const indexOf = async (d: D, run: RestorePointRun): Promise<IRestoreIndex> => parseRestoreIndex((await d.read(`${ROOT.path}/${run.id}/index.json`))!)!;
	/** The texts of the files at a point, as they are on disk. */
	const kept = async (d: D, run: RestorePointRun, n: number): Promise<Record<string, string | null | undefined>> => Object.fromEntries(await Promise.all(
		[...contentsAt(await indexOf(d, run), n)].map(async ([path, hash]) => [path, hash === null || hash === NOT_KEPT ? hash : await d.read(`${ROOT.path}/${run.id}/contents/${hash}`)])));

	type Step = 'hold' | 'write' | 'after';
	/** A call of a file tool in its steps, so that two of them can be mixed. `text` undefined: it deletes the file. */
	function fileCall(d: D, call: IRestoreCall, path: string, text: string | undefined): Record<Step, () => Promise<void>> {
		let before: VSBuffer | undefined;
		return {
			hold: async () => {
				before = await d.bytes(path);
				call.hold(path, before?.buffer);
			},
			write: async () => {
				await call.aboutToChange(path);
				await (text === undefined ? d.del(path) : d.write(path, text));
			},
			after: () => call.after([{ path, before: before?.toString(), after: text }])
		};
	}
	async function change(d: D, run: RestorePointRun, path: string, text: string | undefined, task?: string) {
		const call = fileCall(d, run.begin(task), path, text);
		await call.hold();
		await call.write();
		await call.after();
	}
	/** A command: it holds the files it may change before it runs, and only its end tells what it changed. `line`: names some of them. */
	async function command(d: D, run: RestorePointRun, watched: readonly string[], work: () => Promise<unknown>, task?: string, line = '') {
		const call = run.begin(task);
		call.names(filesOfCommand(line));
		const before = new Map<string, string | undefined>();
		for (const path of watched) {
			const bytes = await d.bytes(path);
			before.set(path, bytes?.toString());
			if (bytes) {
				call.hold(path, bytes.buffer);
			}
		}
		await work();
		const changed: IFileBeforeAfter[] = [];
		for (const [path, old] of before) {
			const now = await d.read(path);
			if (now !== old) {
				changed.push({ path, before: old, after: now });
			}
		}
		await call.after(changed);
	}
	const use = async (call: IRestoreCall, args: Record<string, unknown>) => {
		const r = await call.runTool(args, async path => ({ real: path.startsWith('/') ? path : `/proj/${path}` }));
		assert.ok(r.data);
		return r as { data: Record<string, unknown>; error?: string };
	};
	const known = (text: string | undefined) => text === undefined || !TEXT_NOT_KNOWN.some(t => text.startsWith(t));

	// ----- calls at the same time -----

	test('two calls on different files: each one keeps the bytes its own file had, before it writes', async () => {
		// (a text in another encoding: only the held bytes bring it back, the text the tool reports does not)
		const latin = VSBuffer.wrap(new Uint8Array([0x63, 0x61, 0x66, 0xe9, 0x0a]));
		const d = await disk({ [A]: latin, [B]: 'b0' });
		const { run, points } = await open(d);
		const one = fileCall(d, run.begin('T1'), A, 'a1');
		await one.hold();
		const two = fileCall(d, run.begin('T2'), B, 'b1');
		await two.hold();
		await two.write();
		await two.after();
		await one.write();
		assert.deepStrictEqual(Object.keys((await indexOf(d, run)).points[0].files).sort(), [A, B], 'saved before the end of the call: the app may be gone');
		await one.after();
		assert.strictEqual(await points.putBack('1', [A]), undefined);
		assert.deepStrictEqual([...(await d.bytes(A))!.buffer], [...latin.buffer]);
		assert.strictEqual(await d.read(B), 'b1', 'the file of the other task is not touched');
	});

	test('two calls on the same file, in every order of their steps: going back brings the file before both, and neither takes the other for somebody else', async () => {
		const steps: readonly Step[] = ['hold', 'write', 'after'];
		const orders: string[] = [];
		const mix = (done: string, i: number, j: number) => {
			if (i + j === 6) {
				orders.push(done);
			}
			if (i < 3) {
				mix(`${done}1`, i + 1, j);
			}
			if (j < 3) {
				mix(`${done}2`, i, j + 1);
			}
		};
		mix('', 0, 0);
		assert.strictEqual(orders.length, 20);
		for (const order of orders) {
			for (const isNew of [true, false]) {
				const what = `${order}, ${isNew ? 'new to the run' : 'the run changed it before'}`;
				const d = await disk({ [A]: 'a0' });
				const { run, points } = await open(d);
				if (!isNew) {
					await change(d, run, A, 'a0+');
				}
				const start = (await points.keep('start'))!;
				const calls = { '1': fileCall(d, run.begin(), A, 'a1'), '2': fileCall(d, run.begin(), A, 'a2') };
				const at = { '1': 0, '2': 0 };
				for (const n of order as Iterable<'1' | '2'>) {
					await calls[n][steps[at[n]++]]();
				}
				const last = await d.read(A);
				const r = await use(run.begin(), { action: 'restore', point: Number(start) });
				assert.deepStrictEqual(r.data, { success: true, put_back: ['a.ts'], undo: `restore point ${Number(start) + 1}` }, what);
				assert.strictEqual(await d.read(A), isNew ? 'a0' : 'a0+', what);
				assert.strictEqual(await points.putBack(String(Number(start) + 1), [A]), undefined, what);
				assert.strictEqual(await d.read(A), last, what);
			}
		}
	});

	test('a command that runs while another task writes files: each of the two is put back alone', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		await command(d, run, [A, B, '/proj/made.ts'], async () => {
			await d.write(B, 'b by the command');
			await change(d, run, '/proj/other.ts', 'o1', 'T2');
			await d.write('/proj/made.ts', 'm');
		}, 'T1', 'node gen.js b.ts > made.ts');
		assert.deepStrictEqual(await kept(d, run, 1), { '/proj/other.ts': null, [B]: 'b0', '/proj/made.ts': null });
		assert.strictEqual(await points.putBack('1', [B, '/proj/made.ts']), undefined);
		assert.deepStrictEqual([await d.read(B), await d.read('/proj/made.ts'), await d.read('/proj/other.ts')], ['b0', undefined, 'o1']);
	});

	test('many calls and points at once: the record stays whole', async () => {
		const files = Array.from({ length: 12 }, (_, i) => `/proj/f${i}.ts`);
		const d = await disk(Object.fromEntries(files.map((f, i) => [f, `${i}.0`])));
		const { run, points } = await open(d);
		const numbers = await Promise.all(files.flatMap((f, i) => [change(d, run, f, `${i}.1`, `T${i % 4}`), points.keep(`point ${i}`), change(d, run, `/proj/new${i}.ts`, 'n', `T${i % 4}`)]));
		const index = await indexOf(d, run);
		assert.deepStrictEqual(index.points.map(p => p.n), index.points.map((_, i) => i + 1), 'each point has its own number');
		assert.ok(numbers.every(n => n === undefined || index.points.some(p => String(p.n) === n)));
		assert.deepStrictEqual(await kept(d, run, 1), Object.fromEntries(files.flatMap((f, i) => [[f, `${i}.0`], [`/proj/new${i}.ts`, null]])));
		const all = [...files, ...files.map((_, i) => `/proj/new${i}.ts`)];
		assert.strictEqual(await points.putBack('1', all), undefined);
		assert.deepStrictEqual(await Promise.all(all.map(f => d.read(f))), [...files.map((_, i) => `${i}.0`), ...files.map(() => undefined)]);
	});

	test('one call ends while another one still writes: a change of the user in the file of the other is still seen', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		const one = fileCall(d, run.begin('T1'), A, 'a1');
		const two = fileCall(d, run.begin('T2'), B, 'b1');
		for (const c of [one, two]) {
			await c.hold();
			await c.write();
		}
		await one.after();
		await d.write(B, 'b by the user');
		await two.after();
		assert.strictEqual(await points.putBack('1', [A, B]), 'Not put back: b.ts: somebody else changed it after the last change of this run, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a0', 'b by the user']);
	});

	test('a call that holds a file twice: what it was at first counts', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run } = await open(d);
		const call = run.begin('T1');
		call.hold(A, VSBuffer.fromString('a0').buffer);
		await d.write(A, 'a1');
		call.hold(A, VSBuffer.fromString('a1').buffer);
		await d.write(A, 'a2');
		await call.after([{ path: A, before: 'a1', after: 'a2' }]);
		assert.deepStrictEqual(await kept(d, run, 1), { [A]: 'a0' });
	});

	test('several tasks go back, compare and keep a point at the same time: one after the other, each point has its own number', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1', 'T1');
		await change(d, run, B, 'b1', 'T2');
		const did = await Promise.all([points.putBack('1', [A]), points.since('1', [A, B]), points.putBack('1', [B]), points.keep('T3 accepted'), points.since('1', [A, B])]);
		assert.deepStrictEqual(did, [undefined, [{ path: B, before: 'b0', after: 'b1' }], undefined, '4', []]);
		assert.deepStrictEqual((await indexOf(d, run)).points.map(p => [p.n, p.kind, Object.keys(p.files)]), [[1, 'start', [A, B]], [2, 'back', [A, B]], [3, 'back', [A]], [4, 'job', [B]]]);
	});

	test('a call that never says how it ended does not stop the others', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		const lost = fileCall(d, run.begin('T1'), A, 'a1');
		await lost.hold();
		await lost.write();
		await change(d, run, A, 'a2', 'T1');
		assert.strictEqual(await points.putBack('1', [A]), undefined);
		assert.strictEqual(await d.read(A), 'a0');
	});

	// ----- keep -----

	test('keep: the number of the point as text; nothing changed since: the number of the last one; nothing at all: point 1, and nothing is stored', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points, back } = await open(d);
		assert.strictEqual(await points.keep('before task 1'), '1');
		assert.ok(!await d.files.exists(ROOT));
		await change(d, run, A, 'a1');
		// (two at once: one point, not two with the same number)
		assert.deepStrictEqual(await Promise.all([points.keep('step 1 (Page) accepted'), points.keep('before a test')]), ['2', '2']);
		assert.strictEqual(await points.keep('step 2 (Notes) accepted'), '2');
		await change(d, run, A, 'a2');
		assert.strictEqual(await points.keep('step 3 (Menu) accepted'), '3');
		assert.deepStrictEqual((await use(run.begin(), { action: 'list' })).data.points, ['1: before your first change', '2: step 1 (Page) accepted (a.ts)', '3: step 3 (Menu) accepted (a.ts)']);
		assert.deepStrictEqual((await indexOf(d, run)).points.map(p => p.n), [1, 2, 3]);
		assert.deepStrictEqual(back, []);
	});

	test('a full disk: the point is not kept, nothing is put back that could not be undone, and the user is told once', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points, back } = await open(d);
		await change(d, run, A, 'a1');
		d.provider.full = ROOT.path;
		assert.strictEqual(await points.keep('step 1 accepted'), undefined);
		assert.match((await points.putBack('1', [A]))!, /^Nothing was put back: the files as they are now could not be kept first\. Original error: .*ENOSPC/);
		assert.strictEqual(await d.read(A), 'a1');
		assert.deepStrictEqual(back, []);
		assert.match(run.takeProblem()!, /ENOSPC/);
		assert.strictEqual(run.takeProblem(), undefined);
		// later calls go on
		d.provider.full = undefined;
		await change(d, run, B, 'b1');
		assert.strictEqual(await points.putBack('1', [B]), undefined);
		assert.strictEqual(await d.read(B), undefined);
	});

	// ----- since -----

	test('since: the text at the point and now, only of the named files that differ; new and deleted ones', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0', '/proj/gone.ts': 'g0', '/proj/same.ts': 's0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		const n = (await points.keep('before the step'))!;
		await change(d, run, A, 'a2');
		await change(d, run, B, 'b1');
		await change(d, run, '/proj/new.ts', 'n1');
		await change(d, run, '/proj/gone.ts', undefined);
		await change(d, run, '/proj/same.ts', 's1');
		await change(d, run, '/proj/same.ts', 's0');
		assert.deepStrictEqual(await points.since(n, [A, A, '/proj/new.ts', '/proj/gone.ts', '/proj/same.ts']), [
			{ path: A, before: 'a1', after: 'a2' },
			{ path: '/proj/new.ts', after: 'n1' },
			{ path: '/proj/gone.ts', before: 'g0' }
		]);
		assert.deepStrictEqual(await points.since('1', [A]), [{ path: A, before: 'a0', after: 'a2' }]);
		// what is on disk now counts, whoever wrote it
		await d.write(A, 'by the user');
		assert.deepStrictEqual(await points.since(n, [A]), [{ path: A, before: 'a1', after: 'by the user' }]);
	});

	test('since: what was not kept or may not be read is said, never as "no change", and nothing of it is shown', async () => {
		const big = 'h'.repeat(RESTORE_LIMITS.fileBytes + 1);
		const key = `AKIA${'ABCDEFGHIJKLMNOP'}`;
		const texts = { '/proj/big.txt': big, '/proj/pic.dat': 'x\0y', '/proj/.env': 'ENV0=1', '/proj/vault/x.ts': 'VAULT0', '/proj/conf.ts': `const k = '${key}'` };
		const d = await disk(texts);
		const { run, points } = await open(d);
		for (const path of Object.keys(texts)) {
			await change(d, run, path, 'small');
		}
		await change(d, run, A, 'a1');
		const then = await points.since('1', Object.keys(texts));
		assert.deepStrictEqual(then.map(f => [f.path, f.before, known(f.after) ? f.after : 'not known']), [
			['/proj/big.txt', '(its content before the command) is not known: larger than 2 MB', 'small'],
			['/proj/pic.dat', '(its content before the command) is not known: binary', 'small'],
			['/proj/.env', '(its content before the command) is not known: protected, or may hold secrets', 'not known'],
			['/proj/vault/x.ts', '(its content before the command) is not known: it is in a protected location', 'not known'],
			['/proj/conf.ts', '(its content before the command) is not known: may hold secrets', 'small']
		]);
		// not known on both sides, and now
		await change(d, run, '/proj/pic.dat', 'x\0z');
		await change(d, run, A, big);
		for (const f of await points.since('1', ['/proj/pic.dat', '/proj/.env', '/proj/vault/x.ts', A, '/proj/never-changed.ts'])) {
			assert.notStrictEqual(f.before, f.after, f.path);
			assert.ok(!known(f.before) || !known(f.after), f.path);
			assert.ok(!/ENV|VAULT|hhh/.test(JSON.stringify(f)), f.path);
		}
	});

	// ----- putBack -----

	test('putBack: new files are removed, deleted ones made again (their folder too), other files are not touched; it can be undone', async () => {
		const d = await disk({ [A]: 'a0', '/proj/sub/deep/gone.ts': 'g0', [B]: 'b0' });
		const { run, points, back } = await open(d);
		await change(d, run, B, 'b1');
		const n = (await points.keep('before the attempt'))!;
		await change(d, run, A, 'a1');
		await change(d, run, '/proj/new.ts', 'n1');
		await change(d, run, '/proj/sub/deep/gone.ts', undefined);
		await d.files.del(URI.file('/proj/sub'), { recursive: true });
		await change(d, run, B, 'b2');
		const paths = [A, '/proj/new.ts', '/proj/sub/deep/gone.ts'];
		assert.strictEqual(await points.putBack(n, paths), undefined);
		assert.deepStrictEqual(await Promise.all([...paths, B].map(p => d.read(p))), ['a0', undefined, 'g0', 'b2']);
		assert.deepStrictEqual(back, [[{ path: A, before: 'a1', after: 'a0' }, { path: '/proj/new.ts', before: 'n1' }, { path: '/proj/sub/deep/gone.ts', after: 'g0' }]], 'the host hears of it');
		assert.deepStrictEqual(await points.since(n, paths), []);
		// already so: nothing to do, nothing to say
		assert.strictEqual(await points.putBack(n, paths), undefined);
		assert.strictEqual(back.length, 1);
		// the state before is a point of its own
		assert.deepStrictEqual((await use(run.begin(), { action: 'list' })).data.points, ['1: before your first change', '2: before the attempt (b.ts)', '3: before going back to point 2 (b.ts, a.ts, new.ts, sub/deep/gone.ts)'], 'also that gone.ts was not there');
		assert.strictEqual(await points.putBack('3', paths), undefined);
		assert.deepStrictEqual(await Promise.all([...paths, B].map(p => d.read(p))), ['a1', 'n1', undefined, 'b2']);
	});

	test('putBack: a file somebody else changed after the last change of the run is left alone and named, also when the call has not ended yet', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0', '/proj/c.ts': 'c0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await change(d, run, B, 'b1');
		// the user saves the file between the write of the tool and the end of the call
		const call = fileCall(d, run.begin(), '/proj/c.ts', 'c1');
		await call.hold();
		await call.write();
		await d.write('/proj/c.ts', 'c by the user');
		await call.after();
		await d.write(A, 'a by the user');
		assert.strictEqual(await points.putBack('1', [A, B, '/proj/c.ts']),
			'Not put back: a.ts: somebody else changed it after the last change of this run, so it was left as it is; c.ts: somebody else changed it after the last change of this run, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), await d.read(B), await d.read('/proj/c.ts')], ['a by the user', 'b0', 'c by the user']);
		// deleted by somebody else: not brought back either
		await change(d, run, B, 'b2');
		await d.del(B);
		assert.match((await points.putBack('1', [B]))!, /b\.ts: somebody else changed it/);
		assert.strictEqual(await d.read(B), undefined);
	});

	test('putBack: a change of somebody else the run then built on stays, unless the point has it', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await points.keep('step 1');
		await d.write(A, 'a1 + user');
		assert.strictEqual(await points.keep('step 2'), '3');
		await change(d, run, A, 'a1 + user + run');
		assert.strictEqual(await points.putBack('3', [A]), undefined);
		assert.strictEqual(await d.read(A), 'a1 + user');
		await change(d, run, A, 'a1 + user + run');
		assert.strictEqual(await points.putBack('2', [A]), 'Not put back: a.ts: somebody else changed it too after point 2, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), (await indexOf(d, run)).points.length], ['a1 + user + run', 4]);
		// (the tool was asked for it: it goes back and says so. The text now is the one point 4 has already: no second point for it)
		assert.match(String((await use(run.begin(), { action: 'restore', point: 2 })).data.note), /^Changes somebody else made to a\.ts after point 2 are gone from the file too; they are in point 4\.$/);
		assert.deepStrictEqual([await d.read(A), (await kept(d, run, 4))[A], (await indexOf(d, run)).points.length], ['a1', 'a1 + user + run', 4]);
		// what is gone does not stand in the way any more
		await change(d, run, A, 'a2');
		assert.strictEqual(await points.putBack('2', [A]), undefined);
		assert.strictEqual(await d.read(A), 'a1');
	});

	test('putBack: what changed while a command ran that does not name it stays: the user may have saved it', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0', '/proj/c.ts': 'c0', '/proj/d.ts': 'd0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		assert.strictEqual(await points.keep('step 1'), '2');
		// `npm test` runs for a minute; meanwhile the user saves a file the run works on and one it never touched
		await command(d, run, [A, B, '/proj/c.ts', '/proj/d.ts'], async () => {
			await d.write(A, 'a1 + user');
			await d.write(B, 'b by the user');
			await d.write('/proj/c.ts', 'c by the command');
			await d.del('/proj/d.ts');
		}, undefined, 'npm test && node fix.js ./c.ts');
		const nobody = 'it changed while a command ran, and nobody can tell who wrote that, so it was left as it is';
		assert.strictEqual(await points.putBack('2', [A, B, '/proj/c.ts', '/proj/d.ts']), `Not put back: a.ts: ${nobody}; b.ts: ${nobody}.`);
		assert.deepStrictEqual([await d.read(A), await d.read(B), await d.read('/proj/c.ts'), await d.read('/proj/d.ts')], ['a1 + user', 'b by the user', 'c0', 'd0'], 'a file that is gone holds nobody\'s work: it is there again');
		// the same after the run went on with the file, and after a restart
		await change(d, run, A, 'a1 + user + run');
		const again = await open(d, {}, run.id);
		assert.match((await again.points.putBack('2', [A]))!, /nobody can tell who wrote that/);
		assert.strictEqual(await d.read(A), 'a1 + user + run');
		// a point that has it: it goes back to that
		assert.strictEqual(await again.points.keep('step 2'), '4');
		await change(d, again.run, A, 'a2');
		assert.strictEqual(await again.points.putBack('4', [A]), undefined);
		assert.strictEqual(await d.read(A), 'a1 + user + run');
		// proven: a test that wrote it once more when it ran again
		assert.strictEqual(await again.points.putBack('2', [A, B], true), undefined);
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a1', 'b0']);
	});

	test('a point with the work of somebody else in it: whoever goes back to it, and then further back, still leaves that work', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await points.keep('step 1');
		await d.write(A, 'a1 + user');
		await points.keep('before the test', true);
		await command(d, run, [A], () => d.write(A, 'by the test'), 'checks');
		assert.strictEqual(await points.putBack('3', [A], true), undefined);
		assert.strictEqual(await points.putBack('2', [A]), 'Not put back: a.ts: somebody else changed it too after point 2, so it was left as it is.');
		await change(d, run, A, 'a1 + user + run');
		assert.strictEqual(await points.putBack('2', [A]), 'Not put back: a.ts: somebody else changed it too after point 2, so it was left as it is.');
		assert.strictEqual(await d.read(A), 'a1 + user + run');
	});

	test('the user saves a key into a file of the run, and the run writes it once more: there is no copy of his text, so nothing takes it away', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await d.write(A, 'token = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX"');
		await change(d, run, A, 'a2 with the line of the user');
		assert.strictEqual(await points.putBack('1', [A]), 'Not put back: a.ts: somebody else changed it too after point 1, so it was left as it is.');
		assert.strictEqual(await d.read(A), 'a2 with the line of the user');
	});

	test('the points for tests: the agent does not see them, they go first when there are too many, and one that is needed longer stays', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		const list = async () => (await use(run.begin(), { action: 'list' })).data.points as string[];
		await change(d, run, A, 'a1');
		assert.strictEqual(await points.keep('step 1'), '2');
		await change(d, run, A, 'a2');
		assert.strictEqual(await points.keep('before the test C1', true), '3');
		assert.deepStrictEqual((await list()).map(l => l.split(':')[0]), ['1', '2']);
		// nothing changed since: the same one, and now it is a point of the work
		assert.strictEqual(await points.keep('step 2'), '3');
		assert.deepStrictEqual((await list()).map(l => l.split(':')[0]), ['1', '2', '3']);
		for (let i = 0; i < RESTORE_LIMITS.points * 2; i++) {
			await change(d, run, A, `test ${i}`);
			await points.release((await points.keep(`before the test ${i}`, true))!);
		}
		const left = (await indexOf(d, run)).points;
		assert.deepStrictEqual([left.length, left.slice(0, 3).map(p => p.kind)], [RESTORE_LIMITS.points, ['start', 'job', 'job']]);
		assert.strictEqual(await points.putBack('2', [A]), undefined);
		assert.strictEqual(await d.read(A), 'a1');
	});

	test('too many points: one that a test needs now stays, also when it is the only one of a test; so does the way back the agent was told', async () => {
		const d = await disk({ [A]: 'a0' });
		const { run, points } = await open(d);
		const pointsNow = async () => (await indexOf(d, run)).points;
		for (let i = 1; i < RESTORE_LIMITS.points; i++) {
			await change(d, run, A, `a${i}`);
			await points.keep(`step ${i}`);
		}
		await change(d, run, A, 'the work');
		const before = (await points.keep('before the test C1', true))!;
		await change(d, run, A, 'spoiled');
		const after = (await points.keep('after the test C1', true))!;
		assert.deepStrictEqual([await points.putBack(before, [A], true), await d.read(A), await points.putBack(after, [A], true), await d.read(A)], [undefined, 'the work', undefined, 'spoiled']);
		assert.deepStrictEqual([(await pointsNow()).length, (await pointsNow()).slice(-3).map(p => p.kind)], [RESTORE_LIMITS.points, ['test', 'test', 'test']]);
		// the test is over: its points are the first to go, but for the one that is kept for the user
		assert.deepStrictEqual([await points.release(before), await points.release(after, 'after the first run of the test C1')], [Number(before), Number(after)]);
		const r = await use(run.begin(), { action: 'restore', point: 50, path: A });
		assert.match(String(r.data.undo), /^restore point \d+$/);
		for (let i = 0; i < 5; i++) {
			await change(d, run, A, `later ${i}`);
			await points.keep(`later step ${i}`);
		}
		const left = await pointsNow();
		assert.deepStrictEqual([left.some(p => `${p.n}` === before), left.find(p => `${p.n}` === after)?.title, left.some(p => `restore point ${p.n}` === r.data.undo)], [false, 'after the first run of the test C1', true]);
		// (the agent gets the first one and the newest ones)
		const list = (await use(run.begin(), { action: 'list' })).data.points as string[];
		assert.deepStrictEqual([list.length, list[0].split(':')[0], list.at(-1)!.includes('later step 4')], [RESTORE_LIMITS.listed, '1', true]);
	});

	test('a program that was deleted is one again when it comes back; when that cannot be done, it is said', async () => {
		const d = await disk({ [A]: 'run', [B]: 'text' });
		const made: string[] = [];
		const { run, points } = await open(d, { makeProgram: async p => { made.push(p); return made.length < 2; } });
		const drop = async () => {
			const call = run.begin();
			for (const [path, program] of [[A, true], [B, false]] as const) {
				call.hold(path, (await d.bytes(path))!.buffer, program);
				await call.aboutToChange(path);
				await d.del(path);
			}
			await call.after([{ path: A, before: 'run' }, { path: B, before: 'text' }]);
		};
		await drop();
		assert.strictEqual(await points.putBack('1', [A, B]), undefined);
		await drop();
		assert.strictEqual(await points.putBack('1', [A, B]), 'Not put back: a.ts: it is back, but it cannot be run as a program now.');
		assert.deepStrictEqual([made, await d.read(A), await d.read(B)], [[A, A], 'run', 'text']);
	});

	test('AI-66: a program that going back takes away is one again when the work comes back', async () => {
		const d = await disk({ [A]: 'a0' });
		const made: string[] = [];
		const { run, points } = await open(d, { makeProgram: async p => { made.push(p); return true; } });
		await change(d, run, A, 'a1');
		await change(d, run, B, 'run');
		const before = (await points.keep('before', true))!;
		d.provider.programs.add(B);
		assert.strictEqual(await points.putBack('1', [A, B], true), undefined);
		assert.strictEqual(await d.read(B), undefined);
		assert.strictEqual(await points.putBack(before, [A, B], true), undefined);
		assert.deepStrictEqual([made, await d.read(A), await d.read(B)], [[B], 'a1', 'run']);
	});

	test('putBack: a file the run may not change now without asking stays (the user allowed one call, or the folder is read only by now); the tool asks by itself', async () => {
		const d = await disk({ [A]: 'a0', '/notes/n.md': 'n0' });
		const asked: string[] = [];
		const { run, points } = await open(d, { mayChange: async path => { asked.push(path); return path.startsWith('/proj/'); } });
		await change(d, run, A, 'a1');
		await change(d, run, '/notes/n.md', 'n1');
		assert.strictEqual(await points.putBack('1', [A, '/notes/n.md']), 'Not put back: /notes/n.md: this run may not change it without asking, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), await d.read('/notes/n.md'), asked], ['a0', 'n1', [A, '/notes/n.md']]);
		await use(run.begin(), { action: 'restore', point: 1, path: '/notes/n.md' });
		assert.deepStrictEqual([await d.read('/notes/n.md'), asked.length], ['n0', 2]);
	});

	test('a link that leads away by now, the file itself or a folder above it: nothing is read or written there', async () => {
		const d = await disk({ '/proj/src/a.ts': 'a0', '/proj/src/new.ts': 'n0', [B]: 'b0' });
		const { run, points } = await open(d);
		await change(d, run, '/proj/src/a.ts', 'a1');
		await change(d, run, '/proj/src/new.ts', undefined);
		await change(d, run, B, 'b1');
		await d.write('/outside/a.ts', 'of somebody else');
		await d.write('/outside/b.ts', 'secret of somebody else');
		// src and b.ts are links now, as a test command could make them
		await d.del('/proj/src/a.ts');
		d.provider.links.set('/proj/src', '/outside').set(B, '/outside/b.ts');
		const link = 'its content now cannot be kept first (a link leads to another place there now)';
		assert.strictEqual(await points.putBack('1', ['/proj/src/a.ts', '/proj/src/new.ts', B]), `Not put back: src/a.ts: ${link}; src/new.ts: ${link}; b.ts: ${link}.`);
		assert.deepStrictEqual([await d.read('/outside/a.ts'), await d.read('/outside/b.ts'), await d.read('/outside/new.ts')], ['of somebody else', 'secret of somebody else', undefined]);
		assert.ok(!JSON.stringify(await points.since('1', ['/proj/src/a.ts', B])).includes('somebody else'));
		await points.keep('with links');
		const contents = (await d.files.resolve(URI.file(`${ROOT.path}/${run.id}/contents`))).children ?? [];
		assert.ok((await Promise.all(contents.map(c => d.read(c.resource.path)))).every(t => !t?.includes('somebody else')), 'no copy of a file outside');
	});

	test('a point of another record is not taken for one of this: the records are gone when Continue comes, or the ticket was copied', async () => {
		const d = await disk({ [A]: 'a0' });
		const first = await open(d);
		await change(d, first.run, A, 'a1');
		const ref = (await first.job.keep('step 1'))!;
		assert.strictEqual(ref, `${first.run.id}/2`);
		await change(d, first.run, A, 'a2');
		// a copy of the ticket goes on with a copy of the record, twice
		const copy = await RestorePointRun.open({ files: d.files, root: ROOT, isProtected: async () => false, shown: p => p, notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true }, 'card 2', first.run.id);
		const second = await RestorePointRun.open({ files: d.files, root: ROOT, isProtected: async () => false, shown: p => p, notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true }, 'card 3', copy.id);
		assert.strictEqual(new Set([first.run.id, copy.id, second.id]).size, 3);
		assert.strictEqual(await second.forJob(() => { }).putBack(ref, [A]), undefined);
		assert.strictEqual(await d.read(A), 'a1');
		// cleaned up meanwhile: a new record, whose point 2 is another one
		await d.files.del(URI.joinPath(ROOT, first.run.id), { recursive: true });
		const fresh = await open(d, {}, first.run.id);
		await change(d, fresh.run, A, 'a3');
		await fresh.points.keep('something else');
		await change(d, fresh.run, A, 'a4');
		assert.match((await fresh.job.putBack(ref, [A]))!, /^Nothing was put back: restore point 2 is not there any more/);
		assert.match((await fresh.job.since(ref, [A]))[0].before!, /restore point 2 is not there any more/);
		assert.strictEqual(await d.read(A), 'a4');
	});

	test('putBack: a file that changes while the state before is kept, or whose state cannot be kept, is left alone and named', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await change(d, run, B, 'b1');
		d.provider.onSaved = () => d.write(A, 'a by the user');
		assert.strictEqual(await points.putBack('1', [A, B]), 'Not put back: a.ts: somebody else is changing it, so it was not overwritten.');
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a by the user', 'b0']);
		// only the copy cannot be written, the record can
		await change(d, run, B, 'b2');
		d.provider.full = '/contents/';
		assert.strictEqual(await points.putBack('1', [B]), 'Not put back: b.ts: its content now could not be kept first (it could not be saved).');
		assert.strictEqual(await d.read(B), 'b2');
	});

	test('putBack: a protected file stays as it is and is not named, also one that is protected only since then', async () => {
		const d = await disk({ '/proj/vault/x.ts': 'v0', '/proj/.env': 'E=0', [A]: 'a0', [B]: 'b0' });
		let isNow = false;
		const { run, points } = await open(d, { isProtected: async p => p.startsWith('/proj/vault') || (isNow && p === A) });
		for (const path of ['/proj/vault/x.ts', '/proj/.env', A, B]) {
			await change(d, run, path, 'changed');
		}
		isNow = true;
		assert.deepStrictEqual((await points.since('1', [A])).filter(f => known(f.before) || known(f.after)), []);
		assert.strictEqual(await points.putBack('1', ['/proj/vault/x.ts', '/proj/.env', A, B]),
			'Not put back: .env: its content at point 1 was not kept (protected, or may hold secrets); 2 files in protected locations (never copied).');
		assert.deepStrictEqual(await Promise.all(['/proj/vault/x.ts', '/proj/.env', A, B].map(p => d.read(p))), ['changed', 'changed', 'changed', 'b0']);
		// changed while it was protected: its name is not said later either
		const since = await open(d, { isProtected: async p => isNow && p === A });
		await change(d, since.run, A, 'again');
		isNow = false;
		assert.strictEqual(await since.points.putBack('1', [A]), 'Not put back: 1 file in protected locations (never copied).');
		assert.ok((await since.points.since('1', [A])).every(f => !known(f.before) && !known(f.after)));
		// nobody can tell whether it is protected: then it is
		const broken = await open(d, { isProtected: async () => { throw new Error('no list'); } });
		assert.match((await broken.points.putBack('1', [B]))!, /1 file in protected locations/);
	});

	test('putBack: too large, binary, with a key in it, or never changed by the run: left alone and named with the reason', async () => {
		const big = 'h'.repeat(RESTORE_LIMITS.fileBytes + 1);
		const d = await disk({ '/proj/big.txt': big, '/proj/pic.dat': 'x\0y', [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		// the file tools do not hold a file of this size, they only say how large it was
		const call = run.begin();
		await call.aboutToChange('/proj/big.txt');
		await d.write('/proj/big.txt', 'small');
		await call.after([{ path: '/proj/big.txt', before: `[large file, ${big.length} bytes]`, after: 'small' }]);
		await change(d, run, '/proj/pic.dat', 'text');
		await change(d, run, A, big);
		assert.strictEqual(await points.putBack('1', ['/proj/big.txt', '/proj/pic.dat', A, B, '/proj/.git']), 'Not put back: '
			+ 'big.txt: its content at point 1 was not kept (larger than 2 MB); '
			+ 'pic.dat: its content at point 1 was not kept (binary); '
			+ 'a.ts: its content now cannot be kept first (larger than 2 MB); '
			+ 'b.ts: no copy of it was kept; '
			+ '.git: no copy of it was kept.');
		assert.deepStrictEqual([await d.read('/proj/big.txt'), await d.read('/proj/pic.dat'), (await d.read(A))!.length, await d.read(B)], ['small', 'text', big.length, 'b0']);
		// many: the text stays short
		const many = Array.from({ length: 13 }, (_, i) => `/proj/m${i}.ts`);
		assert.match((await points.putBack('1', many))!, /m9\.ts: no copy of it was kept; and 3 more\.$/);
	});

	test('a point that was dropped (more than 100): putBack says so and changes nothing, since says that it is not known', async () => {
		const d = await disk({ [A]: 'v0' });
		const { run, points, back } = await open(d);
		await change(d, run, A, 'v1');
		const early = (await points.keep('the first'))!;
		for (let i = 2; i <= RESTORE_LIMITS.points + 1; i++) {
			await change(d, run, A, `v${i}`);
			await points.keep(`point ${i}`);
		}
		const last = `v${RESTORE_LIMITS.points + 1}`;
		assert.strictEqual(await points.putBack(early, [A]), 'Nothing was put back: restore point 2 is not there any more (the oldest ones go at 100 points or 50 MB).');
		assert.deepStrictEqual([await d.read(A), back], [last, []]);
		assert.deepStrictEqual(await points.since(early, [A]), [{ path: A, before: '(its content before the command) is not known: restore point 2 is not there any more', after: last }]);
		// the first and the newer ones are there
		assert.strictEqual(await points.putBack('4', [A]), undefined);
		assert.strictEqual(await d.read(A), 'v3');
		assert.strictEqual(await points.putBack('1', [A]), undefined);
		assert.strictEqual(await d.read(A), 'v0');
	});

	test('the tool: a point that went while the paths were checked is said, and nothing is changed', async () => {
		const d = await disk({ [A]: 'v0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'v1');
		await points.keep('the first');
		const r = await run.begin().runTool({ action: 'restore', point: 2 }, async path => {
			for (let i = 2; i <= RESTORE_LIMITS.points + 1; i++) {
				await change(d, run, A, `v${i}`);
				await points.keep(`point ${i}`);
			}
			return { real: path };
		});
		assert.match((r as { error?: string }).error!, /^There is no restore point 2\. Points: 1, /);
		assert.strictEqual(await d.read(A), `v${RESTORE_LIMITS.points + 1}`);
	});

	// ----- who changed it -----

	test('a file two tasks changed after the point: the work of the other one is not lost; what was put back does not count any more', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a by T1', 'T1');
		await change(d, run, A, 'a by T1, T2', 'T2');
		await change(d, run, B, 'b by T2', 'T2');
		assert.strictEqual(await points.putBack('1', [A, B]), 'Not put back: a.ts: another task changed it too after point 1, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a by T1, T2', 'b0']);
		// T1 is finished: only T2 changes it after this point
		const n = (await points.keep('T1 is finished'))!;
		await change(d, run, A, 'broken by T2', 'T2');
		assert.strictEqual(await points.putBack(n, [A]), undefined);
		assert.strictEqual(await d.read(A), 'a by T1, T2');
		// the tries of both begin at the same point; the one of T1 is put back before T2 changes the file
		await change(d, run, A, 'second try of T1', 'T1');
		assert.strictEqual(await points.putBack(n, [A]), undefined);
		await change(d, run, A, 'second try of T2', 'T2');
		assert.strictEqual(await points.putBack(n, [A]), undefined);
		assert.strictEqual(await d.read(A), 'a by T1, T2');
		// a point kept between the write of T1 and the end of its call has the work of T1 already
		const late = fileCall(d, run.begin('T1'), A, 'more by T1');
		await late.hold();
		await late.write();
		const m = (await points.keep('T2 accepted'))!;
		await late.after();
		await change(d, run, A, 'broken by T2 again', 'T2');
		assert.strictEqual(await points.putBack(m, [A]), undefined);
		assert.strictEqual(await d.read(A), 'more by T1');
	});

	test('the tool of a task: its own files by default, and never the later work of another task', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0', '/proj/both.ts': 'x0' });
		const { run } = await open(d);
		await change(d, run, A, 'a1', 'T1');
		await change(d, run, B, 'b1', 'T2');
		await change(d, run, '/proj/both.ts', 'x1', 'T2');
		assert.deepStrictEqual((await use(run.begin('T1'), { action: 'list' })).data.files_you_changed, ['a.ts']);
		assert.strictEqual((await use(run.begin('T3'), { action: 'list' })).data.note, 'You changed no file yet.');
		assert.deepStrictEqual((await use(run.begin(), { action: 'list' })).data.files_you_changed, ['a.ts', 'b.ts', 'both.ts'], 'without a task: all of the run');
		assert.deepStrictEqual((await use(run.begin('T1'), { action: 'restore', point: 1 })).data.put_back, ['a.ts']);
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a0', 'b1']);
		await change(d, run, '/proj/both.ts', 'x2', 'T1');
		const r = await use(run.begin('T1'), { action: 'restore', point: 1, path: 'both.ts' });
		assert.strictEqual(r.error, 'Nothing was put back. both.ts: another task changed it too after point 1, so it was not overwritten. Read it and edit it instead.');
		assert.strictEqual(await d.read('/proj/both.ts'), 'x2');
		// going back and taking that back again is work of the task that did it
		await change(d, run, A, 'a2', 'T1');
		const undo = String((await use(run.begin('T1'), { action: 'restore', point: 1, path: 'a.ts' })).data.undo).split(' ').pop();
		await use(run.begin('T1'), { action: 'restore', point: Number(undo), path: 'a.ts' });
		await change(d, run, A, 'a2 + T2', 'T2');
		assert.match((await use(run.begin('T2'), { action: 'restore', point: 1, path: 'a.ts' })).error!, /another task changed it too/);
		assert.strictEqual(await d.read(A), 'a2 + T2');
	});

	// ----- a file that is gone or cannot be read, and the record -----

	test('a file that is gone or locked when a call ends does not cost the others their copies', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0', '/proj/c.ts': 'c0' });
		const { run, points } = await open(d);
		await command(d, run, [A, B, '/proj/c.ts'], async () => {
			await d.write(A, 'a1');
			await d.write(B, 'b1');
			await d.write('/proj/c.ts', 'c1');
		}, undefined, 'format a.ts b.ts c.ts');
		// a command of another task removes the folder while this one ends
		const call = run.begin();
		call.names(() => true);
		for (const [path, text] of [[A, 'a1'], [B, 'b1'], ['/proj/c.ts', 'c1']]) {
			call.hold(path, VSBuffer.fromString(text).buffer);
			await d.write(path, `${text}+`);
		}
		await d.del(A);
		d.provider.locked.add(B);
		await call.after([A, B, '/proj/c.ts'].map(path => ({ path, before: 'x', after: 'y' })));
		assert.strictEqual(run.takeProblem(), undefined);
		assert.ok(!known((await points.since('1', [B]))[0].after));
		assert.match((await points.putBack('1', [A, B, '/proj/c.ts']))!, /^Not put back: b\.ts: its content now cannot be kept first \(could not be read: .*EACCES/);
		d.provider.locked.clear();
		assert.deepStrictEqual([await d.read(A), await d.read(B), await d.read('/proj/c.ts')], ['a0', 'b1+', 'c0']);
	});

	test('a copy that is gone or was changed is not put back', async () => {
		const d = await disk({ [A]: 'a0', [B]: 'b0' });
		const { run, points } = await open(d);
		await change(d, run, A, 'a1');
		await change(d, run, B, 'b1');
		const first = (await indexOf(d, run)).points[0].files;
		await d.del(`${ROOT.path}/${run.id}/contents/${first[A]}`);
		await d.write(`${ROOT.path}/${run.id}/contents/${first[B]}`, 'something else');
		assert.deepStrictEqual((await points.since('1', [A, B])).map(f => f.before), Array(2).fill('(its content before the command) is not known: its copy is gone'));
		assert.match((await points.putBack('1', [A, B]))!, /a\.ts: its content at point 1 was not kept; b\.ts: its content at point 1 was not kept/);
		assert.deepStrictEqual([await d.read(A), await d.read(B)], ['a1', 'b1']);
	});

	test('a record of the code before AI-07 goes on: its points, and who changed what from now on', async () => {
		const d = await disk({ [A]: 'by the user, a2', '/proj/new.ts': 'n1', [B]: 'b0' });
		const id = '67abc70f-f2f3-4d25-9497-6dfeb8c5cf90';
		// (written by the code of 1.0 as it was: a.ts changed, item 1 finished, the user's change, two more changes)
		await d.write(`${ROOT.path}/${id}/index.json`, '{"v":1,"id":"67abc70f-f2f3-4d25-9497-6dfeb8c5cf90","key":"card","startedAt":"2026-12-25T09:33:09.035Z","usedAt":"2026-12-25T09:33:09.040Z","files":{"/proj/a.ts":{"last":"f918659e3af539a28f3833d978db3b51c9784dc1","others":2},"/proj/new.ts":{"last":"40b3eab63f3f1d4fa48e09559401c5ed4efceaa6"}},"points":[{"n":1,"kind":"start","title":"","at":"2026-12-25T09:33:09.035Z","files":{"/proj/a.ts":"40b25eac438260c9ad4e3142adc38a8d0885e5f3","/proj/new.ts":null}},{"n":2,"kind":"item","title":"item 1 (Page)","at":"2026-12-25T09:33:09.039Z","files":{"/proj/a.ts":"f29bc91bbdab169fc0c0a326965953d11c7dff83"}}],"sizes":{"40b25eac438260c9ad4e3142adc38a8d0885e5f3":2,"f29bc91bbdab169fc0c0a326965953d11c7dff83":2}}');
		await d.write(`${ROOT.path}/${id}/contents/40b25eac438260c9ad4e3142adc38a8d0885e5f3`, 'a0');
		await d.write(`${ROOT.path}/${id}/contents/f29bc91bbdab169fc0c0a326965953d11c7dff83`, 'a1');
		const { run, points } = await open(d, {}, id);
		assert.strictEqual(run.id, id);
		assert.deepStrictEqual((await use(run.begin(), { action: 'list' })).data.points, ['1: before your first change', '2: after item 1 (Page) (a.ts)']);
		assert.strictEqual(await points.keep('Continue'), '3');
		await change(d, run, B, 'b1', 'T1');
		assert.strictEqual(await points.putBack('2', [A, B, '/proj/new.ts']), 'Not put back: a.ts: somebody else changed it too after point 2, so it was left as it is.');
		assert.deepStrictEqual([await d.read(A), await d.read(B), await d.read('/proj/new.ts')], ['by the user, a2', 'b0', undefined]);
		// what the code before AI-07 looks at has not changed its shape
		const saved = JSON.parse((await d.read(`${ROOT.path}/${id}/index.json`))!);
		assert.deepStrictEqual([saved.v, saved.id, saved.key, saved.points[0].kind, saved.points.map((p: { n: number }) => p.n)], [1, id, 'card', 'start', [1, 2, 3, 4]]);
		assert.ok(Object.values(saved.files).every(f => (f as { last?: unknown }).last !== undefined));
	});

	test('AnyAgent ends while the work of a task is taken away for a try, and a test in it runs once more: the work is there again, and one window waits for the other', async () => {
		const d = await disk({ [A]: 'before', [B]: 'b' });
		const locks = new Map<string, Promise<void>>();
		const hold = async (id: string) => {
			const before = locks.get(id);
			let done!: () => void;
			locks.set(id, new Promise(resolve => { done = resolve; }));
			await before;
			return done;
		};
		const { run, points } = await open(d, { hold });
		await change(d, run, B, 'b1', 'T1');
		const from = (await points.keep('attempt 1'))!;
		await change(d, run, A, 'the work', 'T1');
		const now = (await points.keep('before the change of T1 is taken back'))!;
		const over = await points.tryOut(from, now, [A], 'the work of "Write a"');
		await points.putBack(from, [A]);
		// a test in it: it changes both files, and runs once more
		const clean = (await points.keep('before the test', true))!;
		await change(d, run, A, 'spoiled', 'checks');
		await change(d, run, B, 'b2', 'checks');
		const spoiled = (await points.keep('after the test', true))!;
		const testOver = await points.tryOut(clean, spoiled, [A, B]);
		await points.putBack(clean, [A, B], true);
		assert.deepStrictEqual([await d.read(A), await d.read(B), (await indexOf(d, run)).tries?.length], ['before', 'b1', 2]);

		// the computer goes off here: the next AnyAgent sees the same files (it has no locks of the old one)
		const copy = await disk({ [A]: 'before', [B]: 'b1' });
		const folder = `${ROOT.path}/${run.id}`;
		for (const file of [`${folder}/index.json`, ...((await d.files.resolve(URI.file(`${folder}/contents`))).children ?? []).map(c => c.resource.path)]) {
			await copy.write(file, (await d.bytes(file))!);
		}
		const next = await open(copy, {}, run.id);
		assert.deepStrictEqual([await copy.read(A), await copy.read(B), (await indexOf(copy, next.run)).tries], ['the work', 'b2', undefined]);
		assert.strictEqual(next.run.broughtBack!, [
			`AnyAgent was closed or stopped working while the work of "Write a" was taken away for a try. It is there again: a.ts. A copy from just before that is in restore point ${now}.`,
			`AnyAgent was closed or stopped working while a test was tried out, and for that time some files were as before the test. As it was just before that again: b.ts. Nobody can tell whether the test wrote that or somebody saved it, so look whether you want it. a.ts had another text while the test ran. A copy from just before that is in restore point ${spoiled}.`
		].join(' '));
		assert.deepStrictEqual([(await open(copy, {}, run.id)).run.broughtBack], [undefined], 'it is said once');

		// and without that: another window waits until both are over, then nothing is left to do
		let waited = true;
		const other = open(d, { hold }, run.id).then(o => { waited = false; return o; });
		await testOver();
		await testOver();
		await new Promise(resolve => setTimeout(resolve, 20));
		assert.strictEqual(waited, true);
		await points.putBack(now, [A]);
		await over();
		assert.deepStrictEqual([(await other).run.broughtBack, await d.read(A), (await indexOf(d, run)).tries], [undefined, 'the work', undefined]);
	});

	test('Continue: who changed a file is known after a restart; a damaged record is not used', async () => {
		const d = await disk({ [A]: 'a0' });
		const first = await open(d);
		await change(d, first.run, A, 'a1', 'T1');
		await change(d, first.run, A, 'a2', 'T2');
		const again = await open(d, {}, first.run.id);
		assert.match((await again.points.putBack('1', [A]))!, /another task changed it too/);
		const file = `${ROOT.path}/${first.run.id}/index.json`;
		const text = (await d.read(file))!;
		for (const [from, to] of [['{"T1":1,"T2":1}', '{"T1":"1"}'], ['{"T1":1,"T2":1}', '[1]'], ['{"T1":1,"T2":1}', 'null'], ['"/proj/a.ts":{', '"/proj/b.ts":7,"/proj/a.ts":{']]) {
			assert.ok(text.includes(from), from);
			await d.write(file, text.replace(from, to));
			assert.notStrictEqual((await open(d, {}, first.run.id)).run.id, first.run.id, to);
		}
	});

	test('the pure parts: the newest point without a content, who changed a file since, the title of a point', () => {
		const index = newRestoreIndex('i', 'k', 't');
		index.points[0].files = { a: '1', b: null };
		index.points.push({ n: 2, kind: 'job', title: 'step 1 accepted', at: 't', files: { a: '2' } }, { n: 5, kind: 'job', title: 'x', at: 't', files: { b: '3' } }, { n: 6, kind: 'back', title: 'y', at: 't', files: { a: '1' } });
		const last = (path: string, content: string | null) => lastPointWithout(index, path, content);
		assert.deepStrictEqual([last('a', '1'), last('a', '2'), last('a', '9'), last('b', null), last('b', '3'), last('new', '1')], [5, 6, 6, 6, 2, 6]);
		index.points = index.points.slice(0, 1);
		assert.strictEqual(last('a', '1'), undefined, 'every point has it');
		assert.deepStrictEqual([changedSince({ last: '1' }, 1), changedSince({ last: '1', by: { T1: 2, T2: 4 } }, 3), changedSince({ last: '1', by: { T1: 3, T2: 4 } }, 3)], [[], ['T2'], ['T1', 'T2']]);
		assert.deepStrictEqual((['start', 'item', 'back', 'job', 'saved'] as const).map(kind => pointTitle({ n: 1, kind, title: 'step 1', at: '', files: {} })), ['before your first change', 'after step 1', 'before step 1', 'step 1', 'step 1']);
	});
});
