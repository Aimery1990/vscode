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
import { runTestAlone, shapeOf } from '../../../browser/orchestration/loneTest.js';
import { RestorePointRun } from '../../../browser/restorePointRun.js';
import { RESTORE_LIMITS } from '../../../common/restorePoints.js';
import { IFileBeforeAfter } from '../../../common/fileProgress.js';

/**
 * AI-07: what a test changed goes back, and what somebody else saved while it ran stays. The restore points and the files
 * are real ones (in memory); only the command is played.
 */
suite('AI-07 a test must not touch the work', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	type Disk = Record<string, string | undefined>;
	/** What happens while the test runs the `n`-th time (what the test does, and what the user does). It changes `disk`. */
	type Play = (disk: Disk, n: number) => { exitCode?: number; beside?: string[] } | void;

	async function lone(texts: Disk, play: Play, o: { readonly command?: string; readonly points?: false; readonly times?: number; readonly onRun?: (n: number) => void } = {}) {
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const read = async (p: string) => await files.exists(URI.file(p)) ? (await files.readFile(URI.file(p))).value.toString() : undefined;
		const write = (p: string, text: string | undefined) => text === undefined ? files.del(URI.file(p)) : files.writeFile(URI.file(p), VSBuffer.fromString(text));
		const all = async (): Promise<Disk> => Object.fromEntries(await Promise.all(((await files.resolve(URI.file('/p'))).children ?? []).map(async c => [c.name, await read(c.resource.path)])));
		await files.createFolder(URI.file('/p'));
		for (const [name, text] of Object.entries(texts)) {
			await write(`/p/${name}`, text);
		}
		const restore = await RestorePointRun.open({ files, root: URI.file('/points'), isProtected: async () => false, shown: p => p.replace('/p/', ''), notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true }, 'card', undefined);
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
			const call = restore.begin('checks');
			const before = await all();
			Object.entries(before).forEach(([name, text]) => call.hold(`/p/${name}`, VSBuffer.fromString(text!).buffer));
			const disk = { ...before };
			const { exitCode = 0, beside = [] } = play(disk, ++runs) ?? {};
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
			o.onRun?.(runs);
			return { exitCode, output: '', changed: changed.map(f => f.path), ...(beside.length ? { beside: beside.map(b => `/p/${b}`) } : {}), ms: 1 };
		};
		const toldBeside = new Set<string>();
		const run = () => runTestAlone({ points: o.points === false ? undefined : points }, runCheck, { id: 'C1', command: o.command ?? 'npm test', timeoutSec: 60, note: text => { notes.push(text.replaceAll('/p/', '')); }, toldBeside }, stop.token);
		return { id: restore.id, run, change, points, stop, notes, disk: all, runs: () => runs, changed: (r: ICheckCommandResult) => r.changed.map(p => p.replace('/p/', '')) };
	}

	test('it changes nothing: it runs once', async () => {
		const t = await lone({ 'a.txt': 'a' }, () => { });
		assert.deepStrictEqual([t.changed(await t.run()), t.runs(), t.notes], [[], 1, []]);
	});

	test('the same change every time: it goes back, a new file, a changed one and a deleted one, and the test does not count', async () => {
		const t = await lone({ 'a.txt': 'a', 'b.txt': 'b' }, disk => { disk['a.txt'] = 'spoiled'; disk['new.txt'] = 'x'; disk['b.txt'] = undefined; });
		const r = await t.run();
		assert.deepStrictEqual([t.changed(r).sort(), t.runs(), await t.disk()], [['a.txt', 'b.txt', 'new.txt'], 2, { 'a.txt': 'a', 'b.txt': 'b' }], t.notes.join('\n'));
		assert.deepStrictEqual(t.notes, ['The test C1 itself changed a.txt, b.txt, new.txt. It was put back to what it was before the test.']);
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

	test('a file no copy can be kept of: it stays and is said; made anew by the second run, it is the test\'s', async () => {
		const same = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['shot.png'] ??= 'PNG\0one'; return { exitCode: n - 1 }; });
		const r = await same.run();
		assert.deepStrictEqual([same.changed(r), !!r.notRun, Object.keys(await same.disk()).sort()], [[], true, ['a.txt', 'shot.png']]);
		assert.match(same.notes.join('\n'), /^shot\.png changed while the test C1 ran, and it stays as it is now\. Not put back: shot\.png: its content now cannot be kept first \(binary\)\.$/);
		const other = await lone({ 'a.txt': 'a' }, (disk, n) => { disk['shot.png'] = `PNG\0${n}`; });
		assert.deepStrictEqual(other.changed(await other.run()), ['shot.png']);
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

	test('the shape of a text: only what is another one every time is left out', () => {
		assert.strictEqual(shapeOf('a 12:30:11.5 x9f\nb'), shapeOf('b\na 09:01:00.1 1c'));
		assert.notStrictEqual(shapeOf('one line'), shapeOf('one line\nand one more'));
		assert.notStrictEqual(shapeOf('the sky is blue'), shapeOf('the sky is grey'));
	});
});
