/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { ICheckCommandResult, IJobPoints } from '../../../browser/orchestration/jobHost.js';
import { ILoneResult, ILoneTest, ITestResults, newlyGone, runTestAlone } from '../../../browser/orchestration/loneTest.js';
import { cleanRestorePoints, endInterruptedTries, IRestoreHost, RestorePointRun } from '../../../browser/restorePointRun.js';
import { maybeResult, shapeOf } from '../../../common/orchestration/testResults.js';
import { contentsAt, NOT_KEPT, parseRestoreIndex, RESTORE_LIMITS } from '../../../common/restorePoints.js';
import { IFileBeforeAfter } from '../../../common/fileProgress.js';

/**
 * AI-07: what a test changed goes back, and what somebody else saved while it ran stays. The restore points and the files
 * are real ones (in memory); only the command is played.
 */
suite('AI-07 a test must not touch the work', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type Disk = Record<string, string | undefined>;
	/** What happens while the test runs the `n`-th time (what the test does, and what the user does). It changes `disk`. */
	type Play = (disk: Disk, n: number) => { exitCode?: number; beside?: string[]; timedOut?: boolean } | void;

	async function lone(texts: Disk, play: Play, o: { readonly command?: string; readonly ms?: number; readonly points?: false; readonly onRun?: (n: number) => void | Promise<void>; /** Names of files that are the test's own, or made by the build in it. */ readonly own?: readonly string[]; readonly built?: readonly string[]; /** Ignored by git, and gone after it. */ readonly gone?: readonly string[]; readonly isWork?: (path: string, as: 'own' | 'built') => boolean; /** AI-36: files of results are known; `asked`: the work has to bring these, `old`: it changed its code after it wrote these. */ readonly stays?: ILoneTest['stays']; readonly allBack?: boolean; readonly results?: { readonly asked?: readonly string[]; /** Asked for by its name (undefined: each of `asked`). */ readonly named?: readonly string[]; readonly old?: readonly string[] }; /** While the test runs the `n`-th time, before it changes anything. */ readonly during?: (n: number) => Promise<void>; readonly host?: Partial<IRestoreHost>; readonly provider?: InMemoryFileSystemProvider } = {}) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, o.provider ?? store.add(new InMemoryFileSystemProvider())));
		const read = async (p: string) => await files.exists(URI.file(p)) ? (await files.readFile(URI.file(p))).value.toString() : undefined;
		const write = (p: string, text: string | undefined) => text === undefined ? files.del(URI.file(p)) : files.writeFile(URI.file(p), VSBuffer.fromString(text));
		const filesIn = async (dir: string): Promise<string[]> => (await Promise.all(((await files.resolve(URI.file(dir))).children ?? []).map(async c => c.isDirectory ? filesIn(c.resource.path) : [c.resource.path]))).flat();
		const all = async (): Promise<Disk> => Object.fromEntries(await Promise.all((await filesIn('/p')).map(async p => [p.slice(3), await read(p)])));
		await files.createFolder(URI.file('/p'));
		for (const [name, text] of Object.entries(texts)) {
			if (text !== undefined) {
				await write(`/p/${name}`, text);
			}
		}
		const host: IRestoreHost = { files, root: URI.file('/points'), isProtected: async () => false, shown: p => p.replace('/p/', ''), notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true, ...o.host };
		const restore = await RestorePointRun.open(host, 'card', undefined);
		const points: IJobPoints = restore.forJob(() => { });
		const stop = store.add(new CancellationTokenSource());
		const notes: string[] = [];
		let runs = 0;
		const change = async (changes: Disk, task?: string) => {
			const call = restore.begin(task);
			const list: IFileBeforeAfter[] = [];
			for (const [name, after] of Object.entries(changes)) {
				const path = `/p/${name}`;
				const before = await read(path);
				call.hold(path, before === undefined ? undefined : VSBuffer.fromString(before).buffer);
				await call.aboutToChange(path);
				await write(path, after);
				list.push({ path, before, after });
			}
			await call.after(list);
		};
		const runCheck = async (): Promise<ICheckCommandResult> => {
			await o.during?.(runs + 1);
			const call = restore.begin('checks');
			const before = await all();
			Object.entries(before).forEach(([name, text]) => call.hold(`/p/${name}`, VSBuffer.fromString(text!).buffer));
			const disk = { ...before };
			const { exitCode = 0, beside = [], timedOut } = play(disk, ++runs) ?? {};
			const changed: IFileBeforeAfter[] = [];
			for (const name of new Set([...Object.keys(before), ...Object.keys(disk)])) {
				if (before[name] !== disk[name]) {
					await write(`/p/${name}`, disk[name]);
					if (!beside.includes(name)) {
						changed.push({ path: `/p/${name}`, before: before[name], after: disk[name] });
					}
				}
			}
			await call.after(changed);
			await o.onRun?.(runs);
			const [own, built] = [o.own, o.built].map(names => changed.map(f => f.path).filter(p => names?.includes(p.replace('/p/', ''))));
			return { exitCode, output: '', changed: changed.map(f => f.path).filter(p => !own.includes(p) && !built.includes(p)), own, built, ...(beside.length ? { beside: beside.map(b => `/p/${b}`) } : {}), ...(timedOut ? { timedOut } : {}), ...(o.gone ? { gone: o.gone.map(g => `/p/${g}`) } : {}), ms: o.ms ?? 1 };
		};
		const [toldBeside, toldGone] = [new Set<string>(), new Set<string>()];
		const [asked, named, old] = [o.results?.asked, o.results?.named ?? o.results?.asked, o.results?.old].map(names => (p: string) => !!names?.includes(p.replace('/p/', '')));
		const results: ITestResults | undefined = o.results && { isResult: p => maybeResult(p, ['/p']), written: { paths: new Set(), shapes: new Map() }, isAskedFor: asked, isNamed: named, isOld: old };
		const run = () => runTestAlone({ points: o.points === false ? undefined : points }, runCheck, { id: 'C1', command: o.command ?? 'npm test', timeoutSec: 60, note: text => { notes.push(text.replaceAll('/p/', '')); }, toldBeside, toldGone, ...(o.isWork ? { isWork: o.isWork } : {}), ...(o.allBack ? { allBack: true } : {}), ...(o.stays ? { stays: o.stays } : {}), results }, stop.token);
		const index = async () => parseRestoreIndex((await read(`/points/${restore.id}/index.json`))!)!;
		return { id: restore.id, host, index, write: (name: string, text: string) => write(`/p/${name}`, text), run, change, points, stop, notes, disk: all, runs: () => runs, changed: (r: ICheckCommandResult) => r.changed.map(p => p.replace('/p/', '')) };
	}

	test('it changes nothing: it runs once', async () => {
		const t = await lone({ 'a.txt': 'a' }, () => { });
		assert.deepStrictEqual([t.changed(await t.run()), t.runs(), t.notes], [[], 1, []]);
	});

	test('the same change every time: it goes back, a new file, a changed one and a deleted one, and the test does not count', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b' }, disk => { disk['a.txt'] = 'spoiled'; disk['new.txt'] = 'x'; disk['b.txt'] = undefined; });
		const r = await t.run();
		assert.deepStrictEqual([t.changed(r).sort(), t.runs(), await t.disk()], [['a.txt', 'b.txt', 'new.txt'], 2, { 'a.txt': 'a', 'b.txt': 'b' }], t.notes.join('\n'));
		assert.deepStrictEqual(t.notes, ['The test C1 itself changed a.txt, b.txt, new.txt. It was put back to what it was before the test. Should somebody else have saved it just then: what a.txt, new.txt were after the first run is in restore point 2.']);
	});

	test('AI-49: a file that git ignores is gone after it: that is said, and the test counts after one run', async () => {
		const t = await lone({ 'a.txt': 'a' }, () => { }, { gone: ['old.db', 'cache'] });
		const r = await t.run();
		assert.deepStrictEqual([r.exitCode, t.changed(r), t.runs(), t.notes], [0, [], 1, ['Deleted while the test C1 ran: old.db, cache. Git ignores that, so there is no copy to bring back.']]);
		// (told once of files with another number in the name each time, and of others when they are gone)
		await t.run();
		assert.strictEqual(t.notes.length, 1);
	});

	test('AI-49: what a build makes anew under another name each time is told once, another file in that folder is told', () => {
		const told = new Set<string>();
		assert.deepStrictEqual([['/p/a/app-7e29.css', '/p/a/x.js'], ['/p/a/app-e250.css', '/p/b/app-1.css'], ['/p/a/notes.txt', '/p/a/x.js'], undefined].map(gone => newlyGone(gone, told)), [['/p/a/app-7e29.css', '/p/a/x.js'], ['/p/b/app-1.css'], ['/p/a/notes.txt'], []]);
	});

	test('a file it makes only once (init), and one it formats only when needed: the second run begins from the same files, so both go back', async () => {
		const init = await lone({ 'cli.js': 'x' }, disk => {
			if (disk['config.json']) {
				return { exitCode: 1 };
			}
			disk['config.json'] = '{}';
			return {};
		});
		const r = await init.run();
		assert.deepStrictEqual([r.exitCode, init.changed(r), await init.disk()], [0, ['config.json'], { 'cli.js': 'x' }], init.notes.join('\n'));
		const format = await lone({ 'a.js': 'a  =  1' }, disk => { disk['a.js'] = disk['a.js']!.replace(/ +/g, ' '); });
		assert.deepStrictEqual([format.changed(await format.run()), await format.disk()], [['a.js'], { 'a.js': 'a  =  1' }], format.notes.join('\n'));
	});

	test('AI-34: it only writes its own log: it runs once and counts, nothing is said, and the log is gone before the next run reads it', async () => {
		const t = await lone({ 'a.txt': 'a', 'old.log': 'of before' }, disk => {
			// (test -s run.log || node check.js > run.log)
			disk['run.log'] ??= `a says ${disk['a.txt']}`;
			disk['old.log'] = 'of the test';
			disk['server.log'] = 'of a server';
			return { exitCode: disk['run.log'] === 'a says b' ? 0 : 1 };
		}, { command: 'test -s run.log || node check.js > run.log; date > old.log', own: ['run.log', 'old.log', 'server.log'] });
		const r = await t.run();
		assert.deepStrictEqual([r.exitCode, t.changed(r), t.runs(), t.notes, await t.disk()], [1, [], 1, [], { 'a.txt': 'a', 'old.log': 'of before', 'server.log': 'of a server' }]);
		await t.write('a.txt', 'b');
		assert.deepStrictEqual([(await t.run()).exitCode, t.runs()], [0, 2]);
	});

	test('AI-43: a file in a temporary folder that the test took away comes back, also when the command does not name it', async () => {
		const t = await lone({ 'tmp/keep.json': 'of the user' }, disk => { disk['tmp/keep.json'] = undefined; }, { command: 'rm -f tmp/*.json && node gen.js', own: ['tmp/keep.json'] });
		assert.deepStrictEqual([t.changed(await t.run()), t.runs(), await t.disk()], [[], 1, { 'tmp/keep.json': 'of the user' }]);
	});

	test('AI-34: what the build in it made stays, and it counts; what it does to the code goes back as before, and then it does not count', async () => {
		const build = (disk: Disk) => { disk['out.js'] = `built from ${disk['a.ts']}`; };
		const t = await lone({ 'a.ts': 'new', 'out.js': 'built from old' }, build, { built: ['out.js'] });
		assert.deepStrictEqual([t.changed(await t.run()), t.runs(), t.notes, await t.disk()], [[], 1, [], { 'a.ts': 'new', 'out.js': 'built from new' }]);
		const both = await lone({ 'a.ts': 'new', 'a.test.ts': 'expects old', 'out.js': 'built from old' }, disk => { build(disk); disk['a.test.ts'] = 'expects new'; disk['run.log'] = 'x'; }, { command: 'node t.js > run.log', built: ['out.js'], own: ['run.log'] });
		assert.deepStrictEqual([both.changed(await both.run()), both.runs(), await both.disk()], [['a.test.ts'], 2, { 'a.ts': 'new', 'a.test.ts': 'expects old', 'out.js': 'built from new' }]);
	});

	test('AI-34: a log the step has to deliver, and a file of a worker: a test that makes it itself does not count', async () => {
		const t = await lone({ 'a.txt': 'a' }, disk => { disk['proof.log'] = 'all passed'; disk['out.js'] = 'x'; }, { command: 'node t.js > proof.log', own: ['proof.log'], built: ['out.js'], isWork: (p, as) => as === 'own' && p === '/p/proof.log' });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['proof.log'], { 'a.txt': 'a', 'out.js': 'x' }]);
		const b = await lone({ 'a.txt': 'a' }, disk => { disk['out.js'] = 'x'; }, { built: ['out.js'], isWork: (_p, as) => as === 'built' });
		assert.deepStrictEqual([b.changed(await b.run()), await b.disk()], [['out.js'], { 'a.txt': 'a' }]);
	});

	test('a time, a number or an id in it, and a new file with another name every time: still the test', async () => {
		const t = await lone({ 'log.txt': 'start\n' }, (disk, n) => {
			disk['log.txt'] += `2026-12-25T15:0${n}:11.12${n}Z run 9f${n}c1b took ${n * 7} ms\n`;
			disk[`report-${n}.txt`] = `Report ${n}: ok`;
		});
		assert.deepStrictEqual([t.changed(await t.run()).sort(), await t.disk()], [['log.txt', 'report-1.txt', 'report-2.txt'], { 'log.txt': 'start\n' }], t.notes.join('\n'));
	});

	test('the user saves once while it runs: his text is there again, and the test counts', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' }, (disk, n) => {
			if (n === 1) {
				Object.assign(disk, { 'a.txt': 'a of the user', 'new.txt': 'of the user', 'c.txt': undefined });
			}
		});
		const r = await t.run();
		assert.deepStrictEqual([t.changed(r), r.notRun, await t.disk()], [[], undefined, { 'a.txt': 'a of the user', 'b.txt': 'b', 'c.txt': 'c', 'new.txt': 'of the user' }], t.notes.join('\n'));
		assert.deepStrictEqual(t.notes, [
			'c.txt was deleted while the test C1 ran, and not when it ran once more. Nobody can tell who did that, so it is there again.',
			'a.txt, new.txt changed while the test C1 ran, and not when it ran once more. Nobody can tell who wrote that, so it was left as it is.'
		]);
	});

	test('the user saves in both runs, each time more: his newest text stays, and the test does not count', async () => {
		let text = 'line one\n';
		const t = await lone({ 'notes.md': text, 'a.txt': 'a' }, (disk, n) => { disk['notes.md'] = text += n === 1 ? 'and a sentence of the user\n' : 'and one more\n'; });
		const r = await t.run();
		assert.deepStrictEqual([t.changed(r), (await t.disk())['notes.md']], [['notes.md'], 'line one\nand a sentence of the user\nand one more\n']);
		assert.match(t.notes.join('\n'), /^notes\.md changed each time the test C1 ran, with another text\. Nobody can tell whether the test wrote that, so it stays as it is now\. What it was after the first run is in restore point 2\.$/);
		// the same file named by the command as one it works on: it was the test
		text = 'line one\n';
		const named = await lone({ 'notes.md': text }, (disk, n) => { disk['notes.md'] = n === 1 ? 'something' : 'else'; }, { command: 'node gen.js notes.md' });
		assert.deepStrictEqual([named.changed(await named.run()), await named.disk()], [['notes.md'], { 'notes.md': 'line one\n' }]);
	});

	test('after many steps, when old points have to go: the text of the user is there again, and what the test wrote is gone', async () => {
		const t = await lone({ 'notes.md': 'old notes', 'log.txt': '', 'a.txt': 'a' }, (disk, n) => {
			disk['log.txt'] += 'ran\n';
			disk['notes.md'] = n === 1 ? 'two hours of work of the user' : disk['notes.md'];
		});
		for (let i = 0; i <= RESTORE_LIMITS.points; i++) {
			await t.change({ 'a.txt': `a${i}` });
			await t.points.keep(`step ${i}`);
		}
		await t.change({ 'a.txt': 'the newest' });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['log.txt'], { 'notes.md': 'two hours of work of the user', 'log.txt': '', 'a.txt': 'the newest' }], t.notes.join('\n'));
	});

	test('a file that the test adds to, and the user saves it once: the test does not count, and the point with his text is named', async () => {
		const t = await lone({ 'list.txt': 'first\n' }, (disk, n) => { disk['list.txt'] += n === 1 ? 'of the test\nof the user\n' : 'of the test\n'; });
		assert.deepStrictEqual(t.changed(await t.run()), ['list.txt']);
		const n = /What it was after the first run is in restore point (\d+)\.$/.exec(t.notes.join('\n'))?.[1];
		assert.ok(n, t.notes.join('\n'));
		assert.deepStrictEqual([await t.points.putBack(`${t.id}/${n}`, ['/p/list.txt'], true), (await t.disk())['list.txt']], [undefined, 'first\nof the test\nof the user\n']);
	});

	// ----- the user saves the same text again (review of 2026-12-25, A) -----

	/** The texts of a file in the restore points that the notes name. */
	const inPoints = async (t: Awaited<ReturnType<typeof lone>>, name: string) => {
		const index = await t.index();
		const texts: (string | undefined)[] = [];
		for (const [, n] of t.notes.join('\n').matchAll(/restore point (\d+)/g)) {
			assert.ok(index.points.some(p => p.n === Number(n) && p.kind !== 'test'), `point ${n} stays`);
			const hash = contentsAt(index, Number(n)).get(`/p/${name}`);
			texts.push(hash && hash !== NOT_KEPT ? (await t.host.files.readFile(URI.file(`/points/${t.id}/contents/${hash}`))).value.toString() : undefined);
		}
		return texts;
	};

	test('the user\'s editor saves the same text in both runs: it is taken for the test\'s, and the point that has his text is named and stays', async () => {
		const t = await lone({ 'notes.md': 'old notes', 'a.txt': 'a' }, disk => { disk['notes.md'] = 'two hours of work of the user'; });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['notes.md'], { 'notes.md': 'old notes', 'a.txt': 'a' }]);
		assert.deepStrictEqual(t.notes, ['The test C1 itself changed notes.md. It was put back to what it was before the test. Should somebody else have saved it just then: what notes.md was after the first run is in restore point 2.']);
		// (the points of many later tests do not push it out)
		for (let i = 0; i <= RESTORE_LIMITS.points; i++) {
			await t.change({ 'a.txt': `a${i}` });
			await t.points.release((await t.points.keep(`before the test ${i}`, true))!);
		}
		assert.deepStrictEqual(await inPoints(t, 'notes.md'), ['two hours of work of the user']);
	});

	test('the two saves differ in a number only: both texts are kept and named', async () => {
		const t = await lone({ 'prices.csv': 'apple,1\n' }, (disk, n) => { disk['prices.csv'] = `apple,${n + 4}\n`; });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['prices.csv'], { 'prices.csv': 'apple,1\n' }]);
		assert.match(t.notes.join('\n'), /Should somebody else have saved it just then: what prices\.csv was after the first run is in restore point \d+; what prices\.csv was after the second run is in restore point \d+\.$/);
		assert.deepStrictEqual(await inPoints(t, 'prices.csv'), ['apple,5\n', 'apple,6\n']);
	});

	/** Somebody saves a file when the files were put back after the first run, before the second one. */
	const whenPutBack = (t: Awaited<ReturnType<typeof lone>>, save: () => Promise<unknown>) => {
		const putBack = t.points.putBack;
		t.points.putBack = async (...args) => {
			t.points.putBack = putBack;
			const problem = await putBack(...args);
			await save();
			return problem;
		};
	};

	for (const when of ['right after the first run', 'when the files were put back after it']) {
		test(`the user saves ${when}, and the second run writes over it: nobody can tell who wrote what is there, so it stays, and his text is in a point that is named`, async () => {
			const save = () => t.write('data.json', '{"by":"the user"}');
			const t = await lone({ 'data.json': '{}', 'a.txt': 'a' }, disk => { disk['data.json'] = '{"run":true}'; disk['a.txt'] = 'spoiled'; }, { onRun: async n => { await (n === 1 && when.startsWith('right') ? save() : undefined); } });
			if (when.startsWith('when')) {
				whenPutBack(t, save);
			}
			assert.deepStrictEqual([t.changed(await t.run()).sort(), await t.disk()], [['a.txt', 'data.json'], { 'data.json': '{"run":true}', 'a.txt': 'a' }]);
			assert.strictEqual(t.notes.length, 2);
			assert.match(t.notes[0], /^The test C1 itself changed a\.txt\. It was put back to what it was before the test\./);
			assert.match(t.notes[1], when.startsWith('right')
				? /^data\.json changed each time the test C1 ran\. Nobody can tell whether only the test wrote that, so it stays as it is now\. Not put back: data\.json: somebody else changed it after the last change of this run, so it was left as it is\. Should somebody else have saved it just then: what data\.json was after the first run is in restore point \d+\.$/
				: /^data\.json changed each time the test C1 ran\. Nobody can tell whether only the test wrote that, so it stays as it is now\. Should somebody else have saved it just then: what data\.json was between the two runs is in restore point \d+\.$/);
			t.notes.shift();
			assert.deepStrictEqual(await inPoints(t, 'data.json'), ['{"by":"the user"}']);
		});
	}

	test('the user saves three times, and the test never touches the file: his newest text stays, the older ones are in points that are named, and nothing says that it was the test', async () => {
		const t = await lone({ 'notes.md': 'old notes' }, (disk, n) => { disk['notes.md'] = n === 1 ? 'the first text' : 'the third and newest text'; });
		whenPutBack(t, () => t.write('notes.md', 'the second text'));
		await t.run();
		assert.deepStrictEqual([await t.disk(), t.notes.length, t.notes[0].includes('itself')], [{ 'notes.md': 'the third and newest text' }, 1, false], t.notes[0]);
		assert.deepStrictEqual(await inPoints(t, 'notes.md'), ['the first text', 'the second text']);
	});

	test('the two texts differ in a password only, which is masked where they are compared: both points are named', async () => {
		const t = await lone({ 'app.yml': 'port: 80' }, (disk, n) => { disk['app.yml'] = n === 1 ? 'login: first-Pass-111' : 'port: 81'; });
		whenPutBack(t, () => t.write('app.yml', 'login: second-Pass-222'));
		const since = t.points.since;
		const mask = (text: string | undefined) => text?.replace(/login: \S+/, 'login: ***');
		t.points.since = async (...args) => (await since(...args)).map(f => ({ path: f.path, before: mask(f.before), after: mask(f.after) }));
		await t.run();
		assert.deepStrictEqual([await t.disk(), await inPoints(t, 'app.yml')], [{ 'app.yml': 'port: 81' }, ['login: first-Pass-111', 'login: second-Pass-222']], t.notes.join('\n'));
	});

	test('the command names the file it writes, and the user saves it between the two runs: his text is in a point that is named', async () => {
		const t = await lone({ 'data.json': '{}' }, disk => { disk['data.json'] = '{"run":true}'; }, { command: 'node gen.js > data.json' });
		whenPutBack(t, () => t.write('data.json', '{"by":"the user"}'));
		await t.run();
		assert.match(t.notes.join('\n'), /^The test C1 itself changed data\.json\. Not put back: data\.json: somebody else changed it too .* what data\.json was between the two runs is in restore point \d+\.$/);
		assert.deepStrictEqual(await inPoints(t, 'data.json'), ['{"by":"the user"}']);
	});

	test('the command names the file it writes, and the user saves it while the test runs the first time: his text is in a point that is named', async () => {
		const t = await lone({ 'data.json': '{}' }, (disk, n) => { disk['data.json'] = n === 1 ? '{"by":"the user"}' : '{"fixed":true}'; }, { command: 'node fix.js data.json' });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['data.json'], { 'data.json': '{}' }]);
		assert.match(t.notes.join('\n'), /^The test C1 itself changed data\.json\. It was put back to what it was before the test\. Should somebody else have saved it just then: what data\.json was after the first run is in restore point \d+; what data\.json was after the second run is in restore point \d+\.$/);
		assert.deepStrictEqual(await inPoints(t, 'data.json'), ['{"by":"the user"}', '{"fixed":true}']);
	});

	test('the command names a report it makes anew each time, with another time in it: nobody else is thought of, and no point is kept for it', async () => {
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['report.json'] = `{"at":${1000 + n},"passed":3}`; }, { command: 'node check.js --json > report.json' });
		assert.deepStrictEqual([t.changed(await t.run()), t.changed(await t.run()), await t.disk()], [['report.json'], ['report.json'], { 'a.txt': 'a' }]);
		assert.deepStrictEqual([t.notes, await inPoints(t, 'report.json')], [Array(2).fill('The test C1 itself changed report.json. It was put back to what it was before the test.'), []]);
		// it was there before the test, or its text is another one: somebody may have saved it
		for (const [files, play] of [[{ 'report.json': '{"at":7}' }, (n: number) => `{"at":${1000 + n}}`], [{ 'a.txt': 'a' }, (n: number) => n === 1 ? 'of the user' : '{"at":1}']] as const) {
			const other = await lone(files, (disk, n) => { disk['report.json'] = play(n); }, { command: 'node check.js --json > report.json' });
			await other.run();
			assert.deepStrictEqual(await inPoints(other, 'report.json'), [play(1), play(2)]);
		}
	});

	test('what cannot be put back for another reason: nobody saved it, and nothing says so', async () => {
		const large = await lone({ 'big.csv': 'x'.repeat(RESTORE_LIMITS.fileBytes + 1) }, disk => { disk['big.csv'] = 'short'; }, { command: 'node gen.js > big.csv' });
		assert.deepStrictEqual([large.changed(await large.run()), await large.disk()], [['big.csv'], { 'big.csv': 'short' }]);
		assert.match(large.notes.join('\n'), /^The test C1 itself changed big\.csv\. Not put back: big\.csv: its content at point 1 was not kept \(larger than \d+ MB\)\.$/);
		const secret = await lone({ 'state.json': '{"api_key":"sk-aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5"}' }, (disk, n) => { disk['state.json'] = `{"at":${n}}`; });
		await secret.run();
		assert.deepStrictEqual([await secret.disk(), secret.notes.length], [{ 'state.json': '{"at":2}' }, 1]);
		assert.match(secret.notes[0], /^state\.json changed each time the test C1 ran\. Nobody can tell whether only the test wrote that, so it stays as it is now\. Not put back: state\.json: its content at point 1 was not kept \(may hold secrets\)\./);
	});

	test('a new file saved again under the same name is kept too; one the command names, and a report with another name every time, are the test\'s', async () => {
		const t = await lone({ 'a.txt': 'a' }, disk => { disk['idea.md'] = 'an idea of the user'; });
		await t.run();
		assert.deepStrictEqual([await t.disk(), await inPoints(t, 'idea.md')], [{ 'a.txt': 'a' }, ['an idea of the user']]);
		const named = await lone({ 'out.txt': '' }, (disk, n) => { disk['out.txt'] = 'x'; disk[`report-${n}.txt`] = 'ok'; }, { command: 'node gen.js > out.txt' });
		await named.run();
		assert.deepStrictEqual([named.notes, await named.disk()], [['The test C1 itself changed out.txt, report-1.txt, report-2.txt. It was put back to what it was before the test.'], { 'out.txt': '' }]);
	});

	test('a test that spoils the same file each time it is tried keeps one point for it, not one for each time', async () => {
		const t = await lone({ 'data.json': '{}' }, disk => { disk['data.json'] = '{"run":true}'; });
		for (let i = 0; i < 5; i++) {
			await t.run();
		}
		assert.deepStrictEqual([new Set(t.notes).size, (await t.index()).points.filter(p => p.kind === 'saved').length], [1, 1], t.notes.join('\n'));
	});

	test('the same text is in an old point that is one of the next to go: the new one stays instead', async () => {
		const t = await lone({ 'notes.md': 'old notes', 'a.txt': 'a' }, disk => { disk['notes.md'] = 'of the user'; });
		await t.run();
		const steps = async (count: number) => {
			for (let i = 0; i < count; i++) {
				await t.change({ 'a.txt': `a${i} of ${count}` });
				await t.points.release((await t.points.keep(`step ${i}`))!);
			}
		};
		await steps(RESTORE_LIMITS.points - 4);
		t.notes.length = 0;
		await t.run();
		await steps(10);
		assert.deepStrictEqual(await inPoints(t, 'notes.md'), ['of the user']);
	});

	test('a very long line without a number is compared in no time', () => {
		const began = Date.now();
		assert.strictEqual(shapeOf(`${'x'.repeat(1_000_000)} at 10:42`), `${'x'.repeat(1_000_000)} at #`);
		assert.ok(Date.now() - began < 1000);
	});

	// ----- AnyAgent ends while the test runs once more (review of 2026-12-25, B) -----

	const endTries = async (host: IRestoreHost) => {
		const told: string[] = [];
		await endInterruptedTries(host, back => { told.push(back.text); });
		return told;
	};

	/** A disk that remembers what is on it after every write. */
	class Remembering extends InMemoryFileSystemProvider {
		readonly moments: ReadonlyMap<string, Uint8Array>[] = [];
		private disk = new Map<string, Uint8Array>();
		override async writeFile(...args: Parameters<InMemoryFileSystemProvider['writeFile']>): Promise<void> {
			await super.writeFile(...args);
			this.moments.push(this.disk = new Map([...this.disk, [args[0].path, args[1].slice()]]));
		}
		override async delete(...args: Parameters<InMemoryFileSystemProvider['delete']>): Promise<void> {
			await super.delete(...args);
			this.moments.push(this.disk = new Map([...this.disk].filter(([p]) => p !== args[0].path && !p.startsWith(`${args[0].path}/`))));
		}
	}

	const USER = 'two hours of work of the user';
	for (const [what, play, texts] of [
		['only in the first run', (disk, n) => { disk['a.txt'] = 'spoiled'; disk['b.txt'] = 'spoiled'; disk['notes.md'] = n === 1 ? USER : disk['notes.md']; }, [USER]],
		['the same in both runs', disk => { disk['a.txt'] = 'spoiled'; disk['notes.md'] = USER; }, [USER]],
		['with another number each time', (disk, n) => { disk['notes.md'] = `${USER} ${n}`; }, [`${USER} 1`, `${USER} 2`]],
		['with another text each time', (disk, n) => { disk['notes.md'] = n === 1 ? USER : 'and then something else'; }, [USER, 'and then something else']],
		['a new file, in both runs', disk => { disk['b.txt'] = 'spoiled'; disk['idea.md'] = USER; }, [USER]],
		['between the two runs, and the test writes over it', disk => { disk['notes.md'] = 'spoiled'; }, [USER]]
	] as [string, Play, string[]][]) {
		test(`the user saves ${what}, and AnyAgent ends at any moment: what he saved is in the file, or in a point the user is told of`, async () => {
			const provider = store.add(new Remembering());
			/** After which write each of these texts was saved, and a note was written. */
			const saved: number[] = [];
			const told: number[] = [];
			const t = await lone({ 'a.txt': 'a', 'b.txt': 'b', 'notes.md': 'old notes' }, play, {
				provider, onRun: () => {
					if (!what.startsWith('between')) {
						saved.push(provider.moments.length);
					}
				}
			});
			if (what.startsWith('between')) {
				whenPutBack(t, async () => { await t.write('notes.md', USER); saved.push(provider.moments.length); });
			}
			const push = t.notes.push.bind(t.notes);
			t.notes.push = (...notes) => { told.push(provider.moments.length); return push(...notes); };
			await t.run();
			const count = provider.moments.length;
			assert.ok(count > saved.at(-1)!, 'something is written after that');
			for (let i = saved[0]; i <= count; i++) {
				const files = store.add(new FileService(new NullLogService()));
				store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
				for (const [path, bytes] of provider.moments[i - 1]) {
					await files.writeFile(URI.file(path), VSBuffer.wrap(bytes));
				}
				const said = [...await endTries({ ...t.host, files }), ...t.notes.filter((_, at) => told[at] <= i)].join('\n');
				const named = [...said.matchAll(/restore point (\d+)/g)].map(m => m[1]);
				const record = URI.file(`/points/${t.id}`);
				const index = parseRestoreIndex((await files.readFile(URI.joinPath(record, 'index.json'))).value.toString())!;
				const there = new Set<string>();
				for (const c of (await files.resolve(URI.file('/p'))).children ?? []) {
					there.add((await files.readFile(c.resource)).value.toString());
				}
				for (const n of named) {
					for (const hash of contentsAt(index, Number(n)).values()) {
						if (hash && hash !== NOT_KEPT) {
							there.add((await files.readFile(URI.joinPath(record, 'contents', hash))).value.toString());
						}
					}
				}
				assert.deepStrictEqual(texts.slice(0, saved.filter(s => s <= i).length).filter(text => !there.has(text)), [], `after write ${i} of ${count}: ${said || 'nothing was said'}`);
				if (what === 'only in the first run') {
					assert.strictEqual((await files.readFile(URI.file('/p/notes.md'))).value.toString(), USER, `after write ${i} of ${count} it is in the file itself: ${said}`);
				}
				assert.strictEqual(index.tries, undefined, `after write ${i} of ${count}`);
			}
		});
	}

	test('a long run: the point with the text is not one of those that go when there are too many, and a record with something open is not cleaned away', async () => {
		let seen: unknown;
		const t = await lone({ 'notes.md': 'old notes', 'more.md': 'old', 'a.txt': 'a' }, (disk, n) => { if (n === 1) { disk['notes.md'] = USER; disk['more.md'] = USER; } }, {
			during: async n => {
				if (n === 2) {
					// (the user writes on in one of them, and starts AnyAgent again after three weeks)
					await t.write('more.md', 'begun again');
					await cleanRestorePoints(t.host.files, t.host.root, 'another run', Date.now() + 21 * 24 * 60 * 60 * 1000);
					const said = (await endTries(t.host)).join('\n');
					const index = await t.index();
					const point = Number(/restore point (\d+)\.$/.exec(said)?.[1]);
					seen = [(await t.disk())['notes.md'], (await t.disk())['more.md'], index.points.some(p => p.n === point && p.kind === 'saved'), index.points.length <= RESTORE_LIMITS.points];
				}
			}
		});
		for (let i = 0; i < RESTORE_LIMITS.points + 5; i++) {
			await t.change({ 'a.txt': `a${i}` });
			await t.points.release((await t.points.keep(`step ${i}`))!);
		}
		await t.run();
		assert.deepStrictEqual(seen, [USER, 'begun again', true, true]);
	});

	test('the next start tells of one card at once, also while a test of another one still runs in another window', async () => {
		const t = await lone({ 'notes.md': 'old notes' }, (disk, n) => { disk['notes.md'] = n === 1 ? USER : disk['notes.md']; }, {
			during: async n => {
				if (n === 2) {
					const other = `${t.id.slice(0, -4)}0000`;
					await t.host.files.copy(URI.file(`/points/${t.id}`), URI.file(`/points/${other}`));
					const told: string[] = [];
					void endInterruptedTries({ ...t.host, hold: id => id === other ? new Promise(() => { }) : Promise.resolve(() => { }) }, back => { told.push(...back.files); });
					await new Promise(resolve => setTimeout(resolve, 50));
					assert.deepStrictEqual(told, ['/p/notes.md']);
				}
			}
		});
		await t.run();
	});

	test('what the user saved cannot be written back: the point that has it stays and is named', async () => {
		let locked = false;
		class Locked extends InMemoryFileSystemProvider {
			override async writeFile(...args: Parameters<InMemoryFileSystemProvider['writeFile']>): Promise<void> {
				if (locked && args[0].path === '/p/notes.md') {
					throw new Error('EBUSY');
				}
				await super.writeFile(...args);
			}
		}
		const t = await lone({ 'notes.md': 'old notes' }, (disk, n) => { disk['notes.md'] = n === 1 ? USER : disk['notes.md']; }, { provider: store.add(new Locked()), onRun: n => { locked = n === 2; } });
		await t.run();
		locked = false;
		assert.match(t.notes.join('\n'), /could not be brought back\. .*EBUSY.* What it was after the first run is in restore point \d+\.$/);
		assert.deepStrictEqual(await inPoints(t, 'notes.md'), [USER]);
	});

	test('large files that a test writes anew each time do not push out the point from before the work', async () => {
		const t = await lone({ 'cli.js': 'as before' }, (disk, n) => { for (let i = 0; i < 4; i++) { disk[`out${'abcd'[i]}.txt`] = `${n} ${'abcd'[i].repeat(1_300_000)}`; } });
		await t.change({ 'cli.js': 'as after the first step' });
		const from = (await t.points.keep('before attempt 1'))!;
		await t.change({ 'cli.js': 'by the AI' });
		for (let i = 0; i < 12; i++) {
			await t.run();
		}
		assert.deepStrictEqual([await t.points.putBack(from, ['/p/cli.js']), (await t.disk())['cli.js']], [undefined, 'as after the first step']);
	}).timeout(20000);

	for (const how of ['Continue', 'the next start']) {
		test(`AnyAgent ends in the second run: ${how} brings the text of the user back and says so`, async () => {
			const seen: unknown[] = [];
			const t = await lone({ 'notes.md': 'old notes', 'a.txt': 'a' }, (disk, n) => { disk['notes.md'] = n === 1 ? 'two hours of work of the user' : disk['notes.md']; }, {
				during: async n => {
					if (n === 2) {
						seen.push((await t.disk())['notes.md']);
						const said = how === 'Continue' ? (await RestorePointRun.open(t.host, 'card', t.id)).broughtBack : (await endTries(t.host)).join('\n');
						seen.push((await t.disk())['notes.md'], said, (await t.index()).tries);
					}
				}
			});
			await t.run();
			assert.deepStrictEqual(seen, ['old notes', 'two hours of work of the user', 'AnyAgent was closed or stopped working while a test was tried out, and for that time some files were as before the test. As it was just before that again: notes.md. Nobody can tell whether the test wrote that or somebody saved it, so look whether you want it. A copy from just before that is in restore point 2.', undefined]);
		});
	}

	test('AnyAgent ends in the second run, which took away what the user had saved between the two: his newest text is there again, and the other one is named', async () => {
		const seen: unknown[] = [];
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['idea.md'] = n === 1 ? 'of the test' : undefined; }, {
			onRun: async n => {
				if (n === 2) {
					const { broughtBack } = await RestorePointRun.open(t.host, 'card', t.id);
					seen.push((await t.disk())['idea.md'], broughtBack);
				}
			}
		});
		whenPutBack(t, () => t.write('idea.md', USER));
		await t.run();
		const start = 'AnyAgent was closed or stopped working while a test was tried out, and for that time some files were as before the test.';
		assert.deepStrictEqual(seen, [USER, [
			`${start} As it was just before that again: idea.md. Nobody can tell whether the test wrote that or somebody saved it, so look whether you want it. A copy from just before that is in restore point 3.`,
			`${start} idea.md had another text while the test ran. A copy from just before that is in restore point 2.`
		].join(' ')]);
	});

	test('AnyAgent ends in the second run, and the file was changed since: it stays, and the point with the text is named; nothing is open after a test', async () => {
		let said: string | undefined;
		const t = await lone({ 'notes.md': 'old notes' }, (disk, n) => { disk['notes.md'] = n === 1 ? 'two hours of work of the user' : disk['notes.md']; }, {
			during: async n => {
				if (n === 2) {
					await t.write('notes.md', 'begun again');
					said = (await RestorePointRun.open(t.host, 'card', t.id)).broughtBack;
				}
			}
		});
		await t.run();
		assert.strictEqual(said, 'AnyAgent was closed or stopped working while a test was tried out, and for that time some files were as before the test. notes.md was changed since, so it stays as it is now. A copy from just before that is in restore point 2.');
		const clean = await lone({ 'a.txt': 'a' }, disk => { disk['a.txt'] = 'spoiled'; });
		await clean.run();
		assert.deepStrictEqual([(await clean.index()).tries, await endTries(clean.host)], [undefined, []]);
	});

	test('another window starts while the test runs: it waits until the test is over, and changes nothing', async () => {
		let free = Promise.resolve();
		const hold = async () => {
			const before = free;
			let done!: () => void;
			free = new Promise(resolve => { done = resolve; });
			await before;
			return done;
		};
		let other: Promise<readonly unknown[]> | undefined;
		const t = await lone({ 'notes.md': 'old notes', 'a.txt': 'a' }, (disk, n) => { disk['a.txt'] = 'spoiled'; disk['notes.md'] = n === 1 ? 'of the user' : disk['notes.md']; }, {
			host: { hold }, during: async n => { other = n === 2 ? endTries(t.host) : undefined; }
		});
		await t.run();
		assert.deepStrictEqual([await other, await t.disk()], [[], { 'notes.md': 'of the user', 'a.txt': 'a' }]);
	});

	test('the second run breaks with an error of AnyAgent: the text of the user is there again', async () => {
		const t = await lone({ 'notes.md': 'old notes' }, disk => { disk['notes.md'] = 'of the user'; }, { during: async n => { if (n === 2) { throw new Error('broken'); } } });
		await assert.rejects(() => t.run(), /broken/);
		assert.deepStrictEqual([await t.disk(), (await t.index()).tries], [{ 'notes.md': 'of the user' }, undefined]);
	});

	test('it breaks after the second run, while a point is written: the hold on the record is given back, so Continue opens it', async () => {
		let held = 0;
		const t = await lone({ 'notes.md': 'old notes' }, disk => { disk['notes.md'] = 'of the user'; }, { host: { hold: async () => { held++; return () => { held--; }; } } });
		t.points.release = async () => { throw new Error('disk full'); };
		await assert.rejects(() => t.run(), /disk full/);
		assert.deepStrictEqual([held, (await t.index()).tries], [0, undefined]);
	});

	test('what changes only in the second run stays and is said', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b' }, (disk, n) => { disk['a.txt'] = 'spoiled'; disk['b.txt'] = n === 2 ? 'b of the user' : disk['b.txt']; });
		assert.deepStrictEqual([t.changed(await t.run()), await t.disk()], [['a.txt'], { 'a.txt': 'a', 'b.txt': 'b of the user' }]);
		assert.ok(t.notes.includes('b.txt changed only when the test C1 ran once more. Nobody can tell who wrote that, so it stays as it is now.'), t.notes.join('\n'));
	});

	test('the two runs end differently and the change is not its own: the test says nothing', async () => {
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => {
			if (n === 1) {
				disk['a.txt'] = 'a of the user';
			}
			return { exitCode: n - 1 };
		});
		const r = await t.run();
		assert.deepStrictEqual([r.notRun, r.changed, await t.disk()], ['It ended with exit code 0 and then with 1, and files changed while it ran', [], { 'a.txt': 'a of the user' }]);
	});

	test('AI-43: one of the two runs was stopped, the other one ended: with more time it may give a result', async () => {
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => {
			if (n === 1) {
				disk['lock.js'] = 'mine';
			}
			return n === 1 ? { exitCode: 124, timedOut: true } : { exitCode: 1 };
		});
		const r = await t.run();
		assert.deepStrictEqual([r.notRun, r.timedOut, r.stoppedOnce], ['It ended with exit code 124 and then with 1, and files changed while it ran', undefined, true]);
	});

	test('a file no copy can be kept of: it stays and is said; made anew by the second run, it is the test\'s', async () => {
		const same = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['shot.png'] ??= 'PNG\0one'; return { exitCode: n - 1 }; });
		const r = await same.run();
		assert.deepStrictEqual([same.changed(r), !!r.notRun, Object.keys(await same.disk()).sort()], [[], true, ['a.txt', 'shot.png']]);
		assert.match(same.notes.join('\n'), /^shot\.png changed while the test C1 ran, and it stays as it is now\. Not put back: shot\.png: its content now cannot be kept first \(binary\)\.$/);
		const other = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['shot.png'] = `PNG\0${n}`; });
		assert.deepStrictEqual(other.changed(await other.run()), ['shot.png']);
		assert.ok(!other.notes.join('\n').includes('is in restore point'), `no point has it: ${other.notes.join('\n')}`);
	});

	test('the run is stopped after the first time: a deleted file comes back, the rest stays and is said', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b' }, disk => { disk['a.txt'] = 'whose?'; disk['b.txt'] = undefined; }, { onRun: () => t.stop.cancel() });
		await t.run();
		assert.deepStrictEqual([t.runs(), await t.disk()], [1, { 'a.txt': 'whose?', 'b.txt': 'b' }]);
		assert.deepStrictEqual(t.notes, ['a.txt changed while the test C1 ran, and then the run was stopped. Nobody could try out whether the test wrote that, so it stays as it is now.']);
	});

	test('the run is stopped while the test runs once more: the text of the user is not lost', async () => {
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['a.txt'] = n === 1 ? 'a of the user' : disk['a.txt']; }, { onRun: n => { if (n === 2) { t.stop.cancel(); } } });
		await t.run();
		assert.deepStrictEqual([await t.disk(), t.notes], [{ 'a.txt': 'a of the user' }, ['a.txt changed while the test C1 ran, and then the run was stopped. Nobody can tell who wrote that, so it was left as it is.']]);
	});

	test('AI-66: nothing a try changed stays, also when the run is stopped after the first time or while it runs once more; what the command does not name is kept as a copy, and named', async () => {
		for (const at of [1, 2]) {
			const t = await lone({ 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' }, disk => { disk['a.txt'] = 'x'; disk['b.txt'] = undefined; disk['c.txt'] = 'y'; disk['new.txt'] = 'z'; }, { command: 'node try.js a.txt', allBack: true, onRun: n => { if (n === at) { t.stop.cancel(); } } });
			await t.run();
			assert.deepStrictEqual([t.runs(), await t.disk()], [at, { 'a.txt': 'a', 'b.txt': 'b', 'c.txt': 'c' }], t.notes.join('\n'));
			assert.match(t.notes.join('\n'), /c\.txt.*restore point \d/, String(at));
		}
	});

	test('AI-120: a try that is stopped before its second run has written anything, takes too long there, or breaks: what the first run changed does not stay', async () => {
		for (const how of ['stop', 'time', 'error']) {
			const t = await lone({ 'a.txt': 'a', 'c.txt': 'c' }, (disk, n) => {
				if (n === 1) {
					disk['a.txt'] = 'x';
					disk['c.txt'] = 'y';
					disk['new.txt'] = 'z';
				}
				return { timedOut: how === 'time' && n === 2 };
			}, {
				command: 'node try.js a.txt', allBack: true, during: async n => {
					if (n === 2 && how === 'stop') {
						t.stop.cancel();
					} else if (n === 2 && how === 'error') {
						throw new Error('broken');
					}
				}
			});
			await t.run().catch(err => assert.deepStrictEqual([how, err.message], ['error', 'broken']));
			assert.deepStrictEqual([await t.disk(), (await t.index()).tries], [{ 'a.txt': 'a', 'c.txt': 'c' }, undefined], `${how}: ${t.notes.join('\n')}`);
			assert.match(t.notes.join('\n'), /c\.txt.*restore point \d/, how);
		}
	});

	test('AI-120: what only the second run changed before it was stopped does not stay either', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b' }, (disk, n) => { disk['a.txt'] = 'x'; disk['b.txt'] = n === 2 ? 'y' : disk['b.txt']; }, { allBack: true, onRun: n => { if (n === 2) { t.stop.cancel(); } } });
		await t.run();
		assert.deepStrictEqual(await t.disk(), { 'a.txt': 'a', 'b.txt': 'b' });
		assert.match(t.notes.join('\n'), /b\.txt changed while the test C1 ran once more, and then it was stopped\. It was put back[^]*restore point \d/);
	});

	test('AI-120: AnyAgent ends while a try runs once more: the next start leaves nothing of it, also when it ran on the files from before the work', async () => {
		for (const isOld of [false, true]) {
			for (const isWritten of [false, true]) {
				const seen: unknown[] = [];
				let said = '';
				const look = async (n: number) => {
					if (n === 2 && !said) {
						said = (await RestorePointRun.open(t.host, 'card', t.id)).broughtBack ?? 'nothing';
						seen.push(await t.disk());
					}
				};
				const t = await lone({ 'a.txt': 'old', 'data.json': 'mine' }, disk => { disk['a.txt'] = 'x'; disk['data.json'] = 'x'; }, { allBack: true, ...(isWritten ? { onRun: look } : { during: look }) });
				const from = (await t.points.keep('before the work'))!;
				await t.change({ 'a.txt': 'the work' });
				const work = (await t.points.keep('the work'))!;
				if (isOld) {
					await t.points.tryOut(from, work, ['/p/a.txt'], 'Make it red');
					await t.points.putBack(from, ['/p/a.txt'], true);
				}
				await t.run();
				assert.deepStrictEqual(seen, [{ 'a.txt': 'the work', 'data.json': 'mine' }], `${isOld} ${isWritten}: ${said}`);
				assert.match(said, /data\.json[^]*again as before that try\.[^]*a copy is in restore point \d/);
			}
		}
	});

	test('AI-66: nothing a try changed stays, also a file that gets another text each time: its texts are in points that are named', async () => {
		const words = ['one of them', 'quite another'];
		const t = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['a.txt'] = words[n - 1]; }, { allBack: true });
		await t.run();
		assert.deepStrictEqual([t.runs(), await t.disk()], [2, { 'a.txt': 'a' }]);
		assert.match(t.notes.join('\n'), /a\.txt.*restore point \d/);
	});

	test('AI-104: what a try of the look makes in a place of its own is there for the next one; what was there before goes back all the same', async () => {
		const files = new Set<string>();
		const o = { command: 'node tmp/look/probe.mjs > tmp/look/facts.json; date > tmp/look/of_user.json; touch tmp/other.txt', allBack: true, stays: { files, isPlace: (p: string) => p.startsWith('/p/tmp/look/') } };
		const all = ['probe.mjs', 'facts.json', 'of_user.json'].map(n => `tmp/look/${n}`);
		const t = await lone({ 'a.txt': 'a', 'tmp/look/of_user.json': 'of the user' }, (disk, n) => {
			disk['tmp/look/probe.mjs'] ??= 'measure()';
			disk['tmp/look/facts.json'] = `run ${n}`;
			disk['tmp/look/of_user.json'] = 'of the try';
			disk['tmp/other.txt'] = 'x';
		}, { ...o, own: [...all, 'tmp/other.txt'] });
		const kept = (n: number) => ({ 'a.txt': 'a', 'tmp/look/of_user.json': 'of the user', 'tmp/look/probe.mjs': 'measure()', 'tmp/look/facts.json': `run ${n}` });
		await t.run();
		assert.deepStrictEqual([t.runs(), await t.disk(), [...files].sort()], [1, kept(1), ['/p/tmp/look/facts.json', '/p/tmp/look/probe.mjs']]);
		// (it is its own the second time too, though it was there before that)
		await t.run();
		assert.deepStrictEqual([t.runs(), await t.disk(), t.notes], [2, kept(2), []]);
	});

	test('AI-104: a try that changes the work runs once more from the same files, also those of its own; the work goes back, they stay', async () => {
		const files = new Set<string>();
		const seen: (string | undefined)[] = [];
		const t = await lone({ 'a.txt': 'a' }, disk => {
			seen.push(disk['tmp/look/list.txt']);
			disk['tmp/look/list.txt'] = `${disk['tmp/look/list.txt'] ?? ''}milk\n`;
			disk['a.txt'] = 'spoiled';
		}, { command: 'echo milk >> tmp/look/list.txt; node spoil.js a.txt', allBack: true, own: ['tmp/look/list.txt'], stays: { files, isPlace: () => true } });
		const r = await t.run();
		assert.deepStrictEqual([seen, t.changed(r), await t.disk()], [[undefined, undefined], ['a.txt'], { 'a.txt': 'a', 'tmp/look/list.txt': 'milk\n' }]);
	});

	test('beside a program in the background a file is gone: that is what it says, not that the file changed', async () => {
		const t = await lone({ 'a.db': 'a', 'server.log': '' }, disk => { delete disk['a.db']; disk['server.log'] += 'GET /\n'; return { beside: ['a.db', 'server.log'] }; });
		await t.run();
		assert.deepStrictEqual(t.notes, ['a.db is gone since the test C1 and a program in the background ran. Nobody can tell which of them deleted that, so it was not brought back.',
			'server.log changed while the test C1 and a program in the background ran. Nobody can tell which of them wrote that, so it stays as it is.']);
	});

	test('beside a program in the background: said once, nothing goes back, the test counts', async () => {
		const t = await lone({ 'server.log': '' }, disk => { disk['server.log'] += 'GET /\n'; return { beside: ['server.log'] }; });
		assert.deepStrictEqual([t.changed(await t.run()), t.changed(await t.run()), await t.disk()], [[], [], { 'server.log': 'GET /\nGET /\n' }]);
		assert.deepStrictEqual(t.notes, ['server.log changed while the test C1 and a program in the background ran. Nobody can tell which of them wrote that, so it stays as it is.']);
	});

	test('no copies: it runs only once, and that the files stay changed is said', async () => {
		const t = await lone({ 'a.txt': 'a' }, disk => { disk['a.txt'] = 'spoiled'; }, { points: false });
		assert.deepStrictEqual([t.changed(await t.run()), t.runs(), await t.disk()], [['a.txt'], 1, { 'a.txt': 'spoiled' }]);
		assert.deepStrictEqual(t.notes, ['a.txt changed while the test C1 ran. There is no copy to go back to, so it stays as it is now.']);
	});

	test('what a test changed and what went back leaves no trace: the attempt can still be taken back', async () => {
		const t = await lone({ 'cli.js': 'old', 'data.json': '{}' }, (disk, n) => { disk['data.json'] = '{"run":1}'; });
		const start = (await t.points.keep('before the attempt'))!;
		await t.change({ 'cli.js': 'new', 'data.json': '{"v":2}' }, 'T1');
		await t.run();
		assert.deepStrictEqual(await t.disk(), { 'cli.js': 'new', 'data.json': '{"v":2}' });
		assert.deepStrictEqual([await t.points.putBack(start, ['/p/cli.js', '/p/data.json']), await t.disk()], [undefined, { 'cli.js': 'old', 'data.json': '{}' }]);
	});

	suite('AI-36: what a test writes in files of results', () => {
		/** A test that starts the program: facts with other numbers and other words each time, a picture, and one file only now and then. */
		const harness: Play = (disk, n) => {
			disk['results/e2e/facts.json'] = `{"ms": ${n * 7}, "said": "${['no', 'one', 'two', 'three', 'four'][n]}"}`;
			disk['results/e2e/shot.gif'] = `GIF89a run ${n}`;
			if (n === 1) {
				disk['results/e2e/slow.txt'] = 'the first start is slow';
			}
		};
		const leftOf = (r: ILoneResult) => Object.fromEntries((r.left ?? []).map(f => [f.path.replace('/p/', ''), f.bytes.toString()]));
		/** The text of a file at the restore point a note names. */
		const keptAt = async (t: Awaited<ReturnType<typeof lone>>, name: string, note = t.notes.findLast(x => x.includes(name))) => {
			const n = Number(new RegExp(`what [^;]*${name.replace(/^.*\//, '').replaceAll('.', '\\.')}[^;]*? is in restore point (\\d+)`).exec(note ?? '')?.[1] ?? 0);
			return (await t.points.contentOf(`${t.id}/${n}`, `/p/${name}`))?.toString();
		};

		test('it goes back and the test counts; the first time it runs twice, from then on once', async () => {
			const texts = { 'a.txt': 'a', 'results/e2e/facts.json': '{"ms": 1, "said": "of the work"}' };
			const t = await lone(texts, harness, { results: {} });
			const words = ['two', 'three', 'four'];
			for (const [i, runs] of [2, 3, 4].entries()) {
				const r = await t.run();
				assert.deepStrictEqual([t.changed(r), t.runs(), t.notes.length], [[], runs, i + 2], t.notes.join('\n'));
				// (a file it writes only now and then: nobody can tell who that was, so it stays)
				assert.deepStrictEqual(await t.disk(), { ...texts, 'results/e2e/slow.txt': 'the first start is slow' });
				// (whoever checks the work gets what the newest run wrote)
				assert.deepStrictEqual(leftOf(r), { 'results/e2e/facts.json': `{"ms": ${runs * 7}, "said": "${words[i]}"}`, 'results/e2e/shot.gif': `GIF89a run ${runs}` });
				// (somebody could have saved a file that was there before: a copy is named each time)
				assert.strictEqual(await keptAt(t, 'results/e2e/facts.json'), `{"ms": ${i ? runs * 7 : 7}, "said": "${i ? words[i] : 'one'}"}`, t.notes.join('\n'));
			}
		});

		test('without knowing files of results it is as before: it runs twice every time and does not count', async () => {
			const t = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['results/facts.json'] = `{"ms": ${n}}`; });
			assert.deepStrictEqual([[t.changed(await t.run()), t.changed(await t.run())], t.runs(), await t.disk()], [[['results/facts.json'], ['results/facts.json']], 4, { 'a.txt': 'a' }]);
		});

		test('it changes the work as well: it does not count, and it runs twice every time', async () => {
			const t = await lone({ 'a.txt': 'a' }, (disk, n) => { harness(disk, n); disk['a.txt'] = 'spoiled'; }, { results: {} });
			assert.deepStrictEqual([[t.changed(await t.run()), t.changed(await t.run())], t.runs(), (await t.disk())['a.txt']], [[['a.txt'], ['a.txt']], 4, 'a']);
		});

		test('the work has to bring it: a test that makes it itself counts only when it is there, and says the same but for what is another one in each run', async () => {
			const FILE = 'results/facts.json';
			const facts = (n: number, total = 1234, more = '') => `{"ms": ${n * 3}, "at": "2026-12-26 10:11:0${n}", "id": "a${n}f", "total": ${total}}${more}`;
			const play: Play = (disk, n) => { disk[FILE] = facts(n); };
			const lack = (r: ILoneResult) => r.lacks && `${r.lacks.asks ?? 'nobody'}: ${r.lacks.why.replace('/p/', '')}`;
			const asks = '. Only the request can say whether this is a fault. It is one when the ', shows = 'file has to show what the finished work gives, and none when it has to stay as it was, when the test gave the program something else to work on, or when every run writes something else';
			const says = 'says something else than the one the test made (', old = 'results/facts.json was made before the last change of the code (or is the same as then)';
			for (const [brought, isOld, isNamed, not] of [
				[facts(9), false, true, undefined],
				[facts(9), true, true, undefined],
				[undefined, false, true, `missing: results/facts.json is not there: only the test made one, and that was taken away again${asks}request wants the file itself: whoever looks for it now finds nothing. It is none when the request only says what the program does whenever somebody starts it, or when only the test needs the file`],
				// (the words only name the folder or the kind of file: perhaps nobody has to bring it)
				[undefined, false, false, 'nobody: results/facts.json is not there: only the test made one, and that was taken away again, so the test does not show whether it is right'],
				// (made of a part of the orders only: the test finds the number it made itself)
				[facts(9, 12), true, true, `other: ${old}, and it ${says}", total : 12 }", and the test made ", total : 1234 }")${asks}${shows}`],
				[facts(9, 1234, ' and an error'), true, true, `other: ${old}, and it ${says}"total : 1234 } and an error", and the test made "total : 1234 }")${asks}${shows}`],
				// (made after the last change of the code: the test can have an input of its own, or the program adds a line at every run)
				[facts(9, 12), false, true, `other: results/facts.json ${says}", total : 12 }", and the test made ", total : 1234 }")${asks}${shows}`],
				[facts(9, 12), true, false, `nobody: ${old}, and it ${says}", total : 12 }", and the test made ", total : 1234 }"), so the test does not show whether it is right`]
			] as const) {
				const t = await lone({ [FILE]: brought }, play, { results: { asked: [FILE], ...(isNamed ? {} : { named: [] }), ...(isOld ? { old: [FILE] } : {}) } });
				for (const runs of [2, brought ? 4 : 3]) {
					const r = await t.run();
					assert.deepStrictEqual([t.changed(r), t.runs(), lack(r), r.left], [not ? [FILE] : [], runs, not, undefined], t.notes.join('\n'));
					assert.deepStrictEqual(await t.disk(), brought ? { [FILE]: brought } : {});
				}
			}
		});

		test('the work has to bring a picture: it has to be there, and to be newer than the code', async () => {
			const FILE = 'results/shot.gif';
			for (const [brought, old, not] of [['GIF89a x', false, undefined], ['GIF89a x', true, 'made before the last change of the code (or is the same as then)'], [undefined, false, 'is not there: only the test made one, and that was taken away again']] as const) {
				const t = await lone({ [FILE]: brought }, (disk, n) => { disk[FILE] = `GIF89a ${n}`; }, { results: { asked: [FILE], ...(old ? { old: [FILE] } : {}) } });
				const r = await t.run();
				assert.deepStrictEqual([t.changed(r), await t.disk()], [not ? [FILE] : [], brought ? { [FILE]: brought } : {}]);
				assert.ok(not ? r.lacks?.asks && r.lacks.why.includes(not) : !r.lacks, r.lacks?.why);
			}
		});

		test('all files that are missing are told at once, each with its reason, and whether anything else changed', async () => {
			const names = ['a', 'b', 'c', 'd', 'e'].map(n => `results/${n}.json`);
			for (const spoils of [false, true]) {
				const t = await lone({ 'a.txt': 'a', [names[4]]: '{"n": 1}' }, disk => { names.forEach(n => { disk[n] = '{"n": 2}'; }); disk['a.txt'] = spoils ? 'spoiled' : 'a'; return { exitCode: 1 }; }, { results: { asked: names, old: names.slice(4) } });
				const { lacks, exitCode } = await t.run();
				assert.deepStrictEqual([exitCode, lacks?.asks, lacks?.differ.length, lacks?.alone], [1, 'missing', 5, !spoils], lacks?.why);
				assert.strictEqual(lacks?.why.replaceAll('/p/', '').split('. ')[0], [...names.slice(0, 3).map(n => `${n} is not there: only the test made one, and that was taken away again`), 'results/d.json is not there either', 'results/e.json is not as the test made it'].join('; '));
			}
		});

		test('the two runs end differently, and only files of results changed that the work did not bring: the test says nothing about the work, and nobody is asked for the file', async () => {
			const t = await lone({}, (disk, n) => { disk['results/a.json'] = `{"n": ${n}}`; return { exitCode: n - 1 }; }, { results: { asked: ['results/a.json'] } });
			const { notRun, lacks } = await t.run();
			assert.deepStrictEqual([notRun, lacks?.alone, await t.disk()], ['It ended with exit code 0 and then with 1, and files changed while it ran', true, {}]);
		});

		test('what differs each time is found out anew when the work brought another text: a number the repair made right may not be wrong in the file it brought', async () => {
			const FILE = 'reports/summary.json';
			const texts: Record<string, string> = { [FILE]: '{"total": 412}' };
			let isRepaired = false;
			const t = await lone(texts, (disk, n) => { disk[FILE] = `{"total": ${isRepaired ? 1234 : 900 - n}}`; }, { results: { asked: [FILE] } });
			assert.deepStrictEqual([(await t.run()).lacks, t.runs()], [undefined, 2]);
			isRepaired = true;
			const r = await t.run();
			assert.deepStrictEqual([t.changed(r), t.runs(), r.lacks?.why.includes('"{ total : 412 }", and the test made "{ total : 1234 }"')], [[FILE], 4, true], r.lacks?.why);
			// (the same text: nothing to try out)
			await t.write(FILE, '{"total": 1234}');
			assert.deepStrictEqual([t.changed(await t.run()), t.runs()], [[], 5]);
		});

		test('AI-64: a slow test showed it once: it runs once from then on, until the work brings another text; a result that is not right is still seen', async () => {
			const FILE = 'reports/summary.json';
			let total = 7;
			const t = await lone({ [FILE]: '{"total": 7, "took": 100}' }, (disk, n) => { disk[FILE] = `{"total": ${total}, "took": ${900 - n}}`; }, { results: { asked: [FILE] }, ms: 20_000 });
			const run = async () => { const before = t.runs(); const r = await t.run(); return [t.runs() - before, r.lacks?.why.includes('"total : 7')]; };
			assert.deepStrictEqual([await run(), await run()], [[2, undefined], [1, undefined]]);
			total = 8;
			assert.deepStrictEqual((await run())[0], 1);
			assert.ok((await t.run()).lacks?.why.includes('total : 8'));
			await t.write(FILE, '{"total": 8, "took": 100}');
			assert.deepStrictEqual([await run(), await run()], [[2, undefined], [1, undefined]]);
		});

		test('a name with the time in it, a file the test takes away, and a time of the clock: nobody is told to bring what is there', async () => {
			const stamp = await lone({ 'reports/2026-12-26-154001.json': '{"total": 7}' }, (disk, n) => { disk[`reports/2026-12-26-15400${n + 1}.json`] ??= '{"total": 7}'; }, { results: { asked: ['reports/2026-12-26-154002.json', 'reports/2026-12-26-154003.json'], named: [] } });
			const gone = await lone({ 'results/run-1.json': '{}' }, disk => { disk['results/run-1.json'] = undefined; }, { results: { asked: ['results/run-1.json'] } });
			for (const [t, why] of [[stamp, 'is not there: only the test made one, and that was taken away again, so the test does not show whether it is right'], [gone, 'the test itself takes /p/results/run-1.json away, so the test does not show whether it is right']] as const) {
				const r = await t.run();
				assert.deepStrictEqual([r.changed.length > 0, r.lacks?.why.endsWith(why), r.lacks?.asks], [true, true, undefined], r.lacks?.why);
			}
			const at = (minutes: number) => new Date(Date.now() - minutes * 60_000).toTimeString().slice(0, 5);
			// (a time that is far from what the clock says, here and in UTC, of 12 or 24 hours)
			const now = new Date();
			const far = [1, 4, 7, 10].find(h => [now.getHours() * 60 + now.getMinutes(), now.getUTCHours() * 60 + now.getUTCMinutes()].every(clock => {
				const off = Math.abs(clock - h * 60) % 720;
				return Math.min(off, 720 - off) > 60;
			}))!;
			const [right, wrong] = [far, far + 1].map(h => `${String(h).padStart(2, '0')}:00`);
			for (const opens of [right, wrong]) {
				const t = await lone({ 'reports/summary.txt': `Report of ${at(90)}\nopens ${opens}` }, disk => { disk['reports/summary.txt'] = `Report of ${at(0)}\nopens ${right} `; }, { results: { asked: ['reports/summary.txt'] } });
				const r = await t.run();
				assert.strictEqual(!r.lacks, opens === right, r.lacks?.why);
			}
		});

		test('two pictures the user saves outside of the results, one in each run, and a picture he saves twice: they stay', async () => {
			const mine = (n: number) => `Screenshot at 15.4${n}.12.gif`;
			const t = await lone({ 'design/logo.gif': 'GIF89a yesterday' }, (disk, n) => { harness(disk, n); disk[mine(n)] = `GIF89a ${n}`; disk['design/logo.gif'] = `GIF89a logo ${n}`; }, { results: {} });
			await t.run();
			const disk = await t.disk();
			assert.deepStrictEqual([disk[mine(1)], disk[mine(2)], disk['design/logo.gif'], disk['results/e2e/facts.json']], ['GIF89a 1', 'GIF89a 2', 'GIF89a logo 2', undefined], t.notes.join('\n'));
		});

		test('a new file of the user with a name like those of the test stays: only names that were others each time stand for each other', async () => {
			for (const [usual, mine] of [[['results/e2e.txt'], 'results/notes2.txt'], [['results/shot-1.gif', 'results/shot-2.gif'], 'results/shot-9.gif']] as const) {
				let isShort = false;
				const t = await lone({}, (disk, n) => {
					usual.slice(isShort ? 1 : 0).forEach(p => { disk[p] = p.endsWith('.gif') ? `GIF89a ${n}` : `run ${n}`; });
					if (isShort && t.runs() === 3) {
						disk[mine] = USER;
					}
				}, { results: {} });
				await t.run();
				assert.strictEqual(t.runs(), 2);
				isShort = true;
				await t.run();
				assert.deepStrictEqual(await t.disk(), { [mine]: USER }, t.notes.join('\n'));
			}
		});

		test('the test ends otherwise than it did: a copy of what went back is named, also of a new file', async () => {
			let isMine = false;
			const t = await lone({}, (disk, n) => {
				disk['results/facts.json'] = isMine ? USER : `${n}`;
				disk[`results/run-${n}.json`] = isMine ? 'an hour of measuring' : `{"ms": ${n}}`;
				return { exitCode: isMine ? 1 : 0 };
			}, { results: {} });
			await t.run();
			await t.run();
			assert.strictEqual(t.notes.length, 1, t.notes.join('\n'));
			isMine = true;
			await t.run();
			assert.deepStrictEqual([t.runs(), await t.disk(), await keptAt(t, 'results/facts.json'), await keptAt(t, 'results/run-4.json')], [4, {}, USER, 'an hour of measuring'], t.notes.join('\n'));
		});

		test('in a folder of logs a file of a server that runs beside the test stays, also one that was empty', async () => {
			const words = ['', 'one', 'two', 'three', 'four', 'five', 'six'];
			const t = await lone({ 'logs/state.json': '["zero"]', 'logs/dev.log': '' }, (disk, n) => { disk['logs/state.json'] = JSON.stringify(words.slice(1, n + 1)); disk['logs/dev.log'] += `GET /${words[n]}\n`; }, { results: {} });
			for (const n of [2, 4]) {
				await t.run();
				const disk = await t.disk();
				assert.deepStrictEqual([t.runs(), disk['logs/state.json'], disk['logs/dev.log']?.includes(`GET /${words[n]}`)], [n, JSON.stringify(words.slice(1, n + 1)), true], t.notes.join('\n'));
			}
		});

		test('the user saves a text or a picture beside the results while the test runs: it stays', async () => {
			for (const name of ['results/notes.txt', 'results/e2e/seen.txt', 'results/e2e/new.csv', 'results/e2e/bug.gif', 'results/e2e/old.gif']) {
				const mine = name.endsWith('.gif') ? 'GIF89a of the user' : USER;
				for (const at of [1, 2, 3]) {
					const t = await lone({ 'results/notes.txt': 'old', 'results/e2e/seen.txt': 'old', 'results/e2e/old.gif': 'GIF89a old' }, (disk, n) => { harness(disk, n); if (n === at) { disk[name] = mine; } }, { results: {} });
					const first = t.changed(await t.run());
					const second = t.changed(await t.run());
					assert.deepStrictEqual([first, second, (await t.disk())[name], (await t.disk())['results/e2e/facts.json'], t.runs()], [[], [], mine, undefined, at === 3 ? 4 : 3], `${name} ${at}: ${t.notes.join('\n')}`);
				}
			}
		});

		test('the user saves the very file the test writes: his text or picture is in a point that is named', async () => {
			for (const [name, mine] of [['results/e2e/facts.json', USER], ['results/e2e/shot.gif', 'GIF89a of the user']]) {
				for (const at of [1, 2, 3]) {
					const t = await lone({ 'results/e2e/facts.json': 'old', 'results/e2e/shot.gif': 'GIF89a old' }, (disk, n) => { harness(disk, n); if (n === at) { disk[name] = mine; } }, { results: {} });
					await t.run();
					if (at === 3) {
						await t.run();
					}
					const n = [...t.notes.join('\n').matchAll(/is in restore point (\d+)/g)].map(m => m[1]);
					const kept = await Promise.all(n.map(async p => (await t.points.contentOf(`${t.id}/${p}`, `/p/${name}`))?.toString()));
					assert.ok(kept.includes(mine), `${name} ${at}: ${kept.join(' | ')}\n${t.notes.join('\n')}`);
				}
			}
		});

		test('a log in such a folder that only gets longer: somebody else may write there too, so it stays as before, and a copy is named', async () => {
			const t = await lone({ 'results/server.log': 'up\n' }, (disk, n) => { harness(disk, n); disk['results/server.log'] += ['', 'one', 'two times', 'and three', 'or four'][n]; disk['results/e2e/server.log'] = 'x'; }, { results: {} });
			for (const text of ['up\ntwo times', 'up\ntwo timesor four']) {
				assert.deepStrictEqual([t.changed(await t.run()), (await t.disk())['results/server.log'], (await t.disk())['results/e2e/facts.json']], [['results/server.log'], text, undefined], t.notes.join('\n'));
				assert.ok(t.notes.at(-1)!.includes('results/server.log changed each time'), t.notes.join('\n'));
			}
		});

		test('a new file with another number in its name each time: it runs once from then on, and one more than the test makes is tried out', async () => {
			let mine: string | undefined;
			const t = await lone({}, (disk, n) => {
				disk[`results/run-${n}.json`] = `{"ms": ${n}}`;
				disk['results/facts.json'] = `${n}`;
				disk['results/shot-1.gif'] = `GIF89a ${n}`;
				if (mine) {
					disk[mine] = mine.endsWith('.gif') ? 'GIF89a of the user' : USER;
					mine = undefined;
				}
			}, { results: {} });
			for (const runs of [2, 3, 4]) {
				assert.deepStrictEqual([t.changed(await t.run()), t.runs(), await t.disk()], [[], runs, {}], t.notes.join('\n'));
			}
			mine = 'results/shot-7.gif';
			assert.deepStrictEqual([t.changed(await t.run()), t.runs(), await t.disk()], [[], 6, { 'results/shot-7.gif': 'GIF89a of the user' }], t.notes.join('\n'));
			mine = 'results/run-77.json';
			assert.deepStrictEqual([t.changed(await t.run()), t.runs(), (await t.disk())['results/run-77.json']], [[], 8, USER], t.notes.join('\n'));
			assert.deepStrictEqual([t.changed(await t.run()), t.runs()], [[], 9]);
		});

		test('one that cannot go back: the test does not count, and it is said', async () => {
			const t = await lone({ 'results/facts.json': '{"ms": 0}' }, (disk, n) => { disk['results/facts.json'] = `{"ms": ${n}}`; }, { results: {}, host: { mayChange: async () => false } });
			assert.deepStrictEqual([t.changed(await t.run()), t.notes.length > 0], [['results/facts.json'], true]);
		});
	});

	test('the shape of a text: only what is another one every time is left out', () => {
		assert.strictEqual(shapeOf('a 12:30:11.5 x9f\nb'), shapeOf('b\na 09:01:00.1 1c'));
		assert.notStrictEqual(shapeOf('one line'), shapeOf('one line\nand one more'));
		assert.notStrictEqual(shapeOf('the sky is blue'), shapeOf('the sky is grey'));
	});
});
