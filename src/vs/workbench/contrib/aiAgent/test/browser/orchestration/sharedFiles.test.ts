/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { setTimeout0 } from '../../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { mayWriteFiles, SharedFiles } from '../../../browser/orchestration/sharedFiles.js';
import { pathFlavor } from '../../../common/agentProtection.js';

const CHANGED = 'This file was changed by another task since you read it. Read it again, then change it.';
const NOT_READ = 'Another task wrote this file and you have not read it. Read it, then change it.';

const ok = async () => 'ok';

/** Everything that can go on has gone on. */
const settled = () => new Promise<void>(resolve => setTimeout0(resolve));

suite('AI-07 shared files', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let files: SharedFiles;
	setup(() => files = new SharedFiles(() => '/p', pathFlavor('mac', '~')));

	/** A call that goes on until the test ends it. */
	function begin(worker: string, paths: readonly string[], whole = false, token?: CancellationToken) {
		const d = new DeferredPromise<string>();
		let began = false;
		return {
			get began() { return began; },
			result: files.change(worker, paths, whole, () => {
				began = true;
				return d.p;
			}, token),
			end: async () => {
				void d.complete('ok');
				await settled();
			}
		};
	}

	const write = (worker: string, path: string) => files.change(worker, [path], true, ok);
	const edit = (worker: string, path: string) => files.change(worker, [path], false, ok);

	suite('one after the other', () => {
		test('calls of several workers on one file, in the order they came', async () => {
			const calls = ['T1', 'T2', 'T3', 'T4'].map(w => begin(w, ['src/a.ts']));
			for (let i = 0; i < calls.length; i++) {
				await settled();
				assert.deepStrictEqual(calls.map(c => c.began), calls.map((_, k) => k <= i));
				await calls[i].end();
			}
			assert.deepStrictEqual(await Promise.all(calls.map(c => c.result)), ['ok', 'ok', 'ok', 'ok']);
		});

		test('no edit is lost', async () => {
			let text = '';
			const add = (worker: string, line: string) => files.change(worker, ['notes.md'], false, async () => {
				const before = text;
				await timeout(1);
				text = `${before}${line} `;
			});
			await Promise.all(['T1', 'T2', 'T3'].map(async w => {
				for (const n of [1, 2, 3, 4]) {
					await add(w, `${w}.${n}`);
				}
			}));
			assert.deepStrictEqual(text.trim().split(' ').sort(), ['T1', 'T2', 'T3'].flatMap(w => [1, 2, 3, 4].map(n => `${w}.${n}`)));
		});

		test('other files do not wait', async () => {
			const a = begin('T1', ['src/a.ts']);
			assert.strictEqual(await edit('T2', 'src/b.ts'), 'ok');
			// only the end of its path is the same
			assert.strictEqual(await edit('T2', 'a.ts'), 'ok');
			assert.strictEqual(await edit('T2', '/q/src/a.ts'), 'ok');
			await a.end();
			await a.result;
		});

		test('several files at once: nobody waits for ever', async () => {
			const ab = begin('T1', ['a', 'b']);
			const ba = begin('T2', ['b', 'a']);
			const bc = begin('T3', ['b', 'c']);
			const c = begin('T4', ['c']);
			const d = begin('T5', ['d']);
			const began = async () => { await settled(); return [ab, ba, bc, c, d].map(x => x.began); };
			// (T4 came after T3, which has its place for c already)
			assert.deepStrictEqual(await began(), [true, false, false, false, true]);
			await ab.end();
			assert.deepStrictEqual(await began(), [true, true, false, false, true]);
			await ba.end();
			assert.deepStrictEqual(await began(), [true, true, true, false, true]);
			await bc.end();
			assert.deepStrictEqual(await began(), [true, true, true, true, true]);
			await c.end();
			await d.end();
			await Promise.all([ab, ba, bc, c, d].map(x => x.result));
		});

		test('many calls: never two workers in one file, and all of them end', async () => {
			const names = ['a', 'b', 'c', 'd'];
			const inside = new Map<string, string>();
			let seed = 7;
			const random = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
			let ended = 0;
			await Promise.all(['T1', 'T2', 'T3', 'T4', 'T5'].map(async w => {
				for (let i = 0; i < 25; i++) {
					const paths = names.filter(() => random(2) === 1);
					await files.change(w, paths.reverse(), false, async () => {
						for (const p of paths) {
							assert.strictEqual(inside.get(p), undefined, `${w} came into ${p}`);
							inside.set(p, w);
						}
						await (random(3) ? Promise.resolve() : settled());
						paths.forEach(p => inside.delete(p));
					});
					ended++;
				}
			}));
			assert.strictEqual(ended, 125);
		});

		test('a call that fails lets the next one go, and its error goes to its caller', async () => {
			const broken = files.change('T1', ['a'], false, async () => { await settled(); throw new Error('disk full'); });
			const thrown = files.change('T2', ['a'], false, () => { throw new Error('at once'); });
			const next = edit('T3', 'a');
			await Promise.all([assert.rejects(broken, /disk full/), assert.rejects(thrown, /at once/)]);
			assert.strictEqual(await next, 'ok');
		});
	});

	suite('one name for one file', () => {
		async function same(shared: SharedFiles, a: string, b: string): Promise<boolean> {
			files = shared;
			const first = begin('T1', [a]);
			const second = begin('T2', [b]);
			await settled();
			const waits = !second.began;
			await first.end();
			await second.end();
			await Promise.all([first.result, second.result]);
			// a command that reports the file by the other name does not claim it either
			const command = shared.start('T3');
			await shared.change('T1', [a], false, ok);
			assert.strictEqual(command.own([b]).length, waits ? 0 : 1, `${a} | ${b}`);
			return waits;
		}

		test('macOS', async () => {
			const mac = new SharedFiles(() => '/Users/me/Project', pathFlavor('mac', '~'));
			const a = '/Users/me/Project/src/a.ts';
			for (const b of ['src/a.ts', './src/a.ts', 'src/../src//a.ts', 'SRC/A.ts', a, '/users/me/project/src/A.TS', `file://${a}`, ' src/a.ts ', '"src/a.ts"']) {
				assert.strictEqual(await same(mac, a, b), true, b);
			}
			for (const b of ['a.ts', '/src/a.ts', 'src/a.tsx', 'src/a.ts/b', '../src/a.ts', '~/src/a.ts']) {
				assert.strictEqual(await same(mac, a, b), false, b);
			}
			// two ways to write one letter
			assert.strictEqual(await same(mac, 'caf\u00e9.md', 'cafe\u0301.md'), true);
			// the tools name the real path of a temporary folder
			assert.strictEqual(await same(new SharedFiles(() => '/var/folders/x/T/fix', pathFlavor('mac', '~')), 'a.ts', '/private/var/folders/x/T/fix/a.ts'), true);
			assert.strictEqual(await same(new SharedFiles(() => '/tmp/fix/', pathFlavor('mac', '~')), 'a.ts', '/private/tmp/fix/a.ts'), true);
			assert.strictEqual(await same(mac, '/private/x/a.ts', '/x/a.ts'), false);
		});

		test('Windows', async () => {
			const win = new SharedFiles(() => 'C:\\Users\\me\\Project', pathFlavor('windows', '~'));
			const a = 'C:\\Users\\me\\Project\\src\\a.ts';
			for (const b of ['src\\a.ts', 'src/a.ts', '.\\src\\a.ts', 'c:/users/me/project/SRC/a.ts', a]) {
				assert.strictEqual(await same(win, a, b), true, b);
			}
			assert.strictEqual(await same(win, a, 'D:\\Users\\me\\Project\\src\\a.ts'), false);
		});

		test('Linux: upper and lower case are two files', async () => {
			const linux = new SharedFiles(() => '/home/me/p', pathFlavor('linux', '~'));
			assert.strictEqual(await same(linux, 'src/a.ts', '/home/me/p/src/a.ts'), true);
			assert.strictEqual(await same(linux, 'src/a.ts', 'src/A.ts'), false);
		});

		test('the first folder can come later, and there can be none', async () => {
			const run: { folder?: string } = {};
			const late = new SharedFiles(() => run.folder);
			assert.strictEqual(await same(late, 'src/a.ts', 'src/a.ts'), true);
			run.folder = '/p';
			assert.strictEqual(await same(late, 'src/a.ts', '/p/src/a.ts'), true);
		});

		test('paths that are none do not break a call', async () => {
			for (const paths of [[], [''], ['a', ''], [undefined as unknown as string], [5 as unknown as string]]) {
				assert.strictEqual(await files.change('T1', paths, true, ok), 'ok');
				assert.strictEqual(await files.change('T1', paths, false, ok), 'ok');
				files.noteChanged('T1', paths);
				assert.deepStrictEqual(files.start('T1').own(paths), paths);
			}
		});
	});

	suite('a file somebody else changed', () => {
		let runs: number;
		setup(() => runs = 0);
		const replace = (worker: string, ...paths: string[]) => files.change(worker, paths, true, async () => ++runs && 'ok');

		test('is not replaced or deleted before it is read again', async () => {
			files.noteRead('T1', 'src/a.ts');
			await edit('T2', '/p/src/a.ts');
			assert.deepStrictEqual(await replace('T1', './src/a.ts'), { refused: CHANGED });
			// also not when it tries once more
			assert.deepStrictEqual(await replace('T1', './src/a.ts'), { refused: CHANGED });
			assert.strictEqual(runs, 0);
			files.noteRead('T1', 'src/a.ts');
			assert.strictEqual(await replace('T1', 'src/a.ts'), 'ok');
			assert.strictEqual(await replace('T1', 'src/a.ts'), 'ok');
			assert.strictEqual(runs, 2);
		});

		test('is not replaced by a worker that never read it', async () => {
			await write('T2', 'src/new.ts');
			assert.deepStrictEqual(await replace('T1', 'src/new.ts'), { refused: NOT_READ });
			files.noteRead('T1', 'src/new.ts');
			assert.strictEqual(await replace('T1', 'src/new.ts'), 'ok');
		});

		test('can be edited: old and new text say themselves whether they fit', async () => {
			files.noteRead('T1', 'a');
			await write('T2', 'a');
			assert.strictEqual(await edit('T1', 'a'), 'ok');
			// but the edit showed only a part of it
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
		});

		test('nobody touched it: a new file, one it read, one it wrote', async () => {
			assert.strictEqual(await replace('T1', 'new'), 'ok');
			files.noteRead('T1', 'read');
			assert.strictEqual(await replace('T1', 'read'), 'ok');
			assert.strictEqual(await replace('T1', 'new'), 'ok');
			// what others did to other files says nothing
			await write('T2', 'other');
			assert.strictEqual(await replace('T1', 'new'), 'ok');
		});

		test('who wrote all of it knows it until somebody changes it', async () => {
			await write('T2', 'a');
			files.noteRead('T1', 'a');
			await write('T1', 'a');
			assert.strictEqual(await replace('T1', 'a'), 'ok');
			await edit('T2', 'a');
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
			assert.deepStrictEqual(await replace('T2', 'a'), { refused: CHANGED });
		});

		test('changed while the call waited for it', async () => {
			files.noteRead('T1', 'a');
			files.noteRead('T2', 'a');
			const first = begin('T1', ['a'], true);
			const second = replace('T2', 'a');
			await first.end();
			await first.result;
			assert.deepStrictEqual(await second, { refused: CHANGED });
			assert.strictEqual(runs, 0);
			// (a refused call lets the next one go)
			assert.strictEqual(await edit('T3', 'a'), 'ok');
		});

		test('deleted: the worker was told that it is gone, then it can write it', async () => {
			files.noteRead('T1', 'a');
			await write('T2', 'a');
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
			files.noteRead('T1', 'a');
			assert.strictEqual(await replace('T1', 'a'), 'ok');
		});

		test('changed while the worker read it: nobody knows which text it saw', async () => {
			const began = files.now;
			await edit('T2', 'a');
			files.noteRead('T1', 'a', began);
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
			files.noteRead('T1', 'a', files.now);
			// an older look takes nothing away
			files.noteRead('T1', 'a', began);
			assert.strictEqual(await replace('T1', 'a'), 'ok');
		});

		test('changed by a command', async () => {
			files.noteRead('T1', 'a');
			files.noteChanged('T2', ['/p/a', '/p/b']);
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
			assert.deepStrictEqual(await replace('T1', 'b'), { refused: NOT_READ });
		});

		test('several files: the refusal names those that count, and none is changed', async () => {
			files.noteRead('T1', 'a');
			files.noteRead('T1', 'b');
			await edit('T2', 'b');
			await edit('T2', 'c');
			assert.deepStrictEqual(await replace('T1', 'a', 'b', 'c'), { refused: `b: ${CHANGED}\nc: ${NOT_READ}` });
			assert.strictEqual(runs, 0);
		});

		test('a call that did nothing changed nothing', async () => {
			files.noteRead('T1', 'a');
			for (const result of [{ text: 'old_text was not found', isError: true }, { text: 'x', blocked: 'x' }, { text: 'x', notRun: { by: 'user' } }]) {
				assert.deepStrictEqual(await files.change('T2', ['a'], false, async () => result), result);
				assert.deepStrictEqual(await files.change('T2', ['a'], true, async () => result), result);
			}
			assert.strictEqual(await replace('T1', 'a'), 'ok');
			// one that failed did not write the file, so it does not know it now
			await edit('T2', 'a');
			await files.change('T1', ['a'], true, async () => ({ isError: true }));
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
		});

		test('a call that broke may have changed it', async () => {
			files.noteRead('T1', 'a');
			await assert.rejects(files.change('T2', ['a'], true, async () => { throw new Error('broke'); }));
			assert.deepStrictEqual(await replace('T1', 'a'), { refused: CHANGED });
		});

		test('results of any kind are given back', async () => {
			for (const result of [undefined, '', 0, { isError: false, text: 'x' }]) {
				assert.strictEqual(await files.change<unknown>('T1', ['a'], true, async () => result), result);
			}
		});
	});

	test('one worker: nothing waits, nothing is refused, every file is its own', async () => {
		const command = files.start('T1');
		const long = begin('T1', ['a', 'b'], true);
		const again = begin('T1', ['b'], true);
		// (it begins at once, as without this class)
		assert.deepStrictEqual([long.began, again.began], [true, true]);
		assert.deepStrictEqual(command.own(['/p/a', '/p/b']), ['/p/a', '/p/b']);
		await long.end();
		await again.end();
		await Promise.all([long.result, again.result]);
		files.noteChanged('T1', ['a']);
		assert.strictEqual(await write('T1', 'a'), 'ok');
		assert.deepStrictEqual(command.own(['/p/a', '/p/b']), ['/p/a', '/p/b']);
	});

	suite('files a command changed', () => {
		test('are not those another worker wrote while it ran', async () => {
			await edit('T2', 'before.ts');
			const command = files.start('T1');
			await edit('T2', 'src/theirs.ts');
			await edit('T1', 'mine.ts');
			assert.deepStrictEqual(command.own(['/p/Src/theirs.ts', '/p/out/z.js', '/p/before.ts', '/p/mine.ts', '/p/out/a.js']), ['/p/out/z.js', '/p/before.ts', '/p/mine.ts', '/p/out/a.js']);
			// (a command in the background is asked more than once)
			await edit('T2', 'out/z.js');
			assert.deepStrictEqual(command.own(['/p/out/z.js', '/p/out/a.js']), ['/p/out/a.js']);
			assert.deepStrictEqual(command.own([]), []);
		});

		test('are not those of a call that still runs: the file can be there already', async () => {
			const command = files.start('T1');
			const theirs = begin('T2', ['a']);
			const waits = begin('T3', ['a', 'b']);
			await settled();
			// (nothing of T3 has begun)
			assert.deepStrictEqual(command.own(['/p/a', '/p/b']), ['/p/b']);
			await theirs.end();
			await waits.end();
			await Promise.all([theirs.result, waits.result]);
			assert.deepStrictEqual(command.own(['/p/a', '/p/b']), []);
		});

		test('an edit of another worker that failed because of the command takes nothing from it', async () => {
			const command = files.start('T1');
			await files.change('T2', ['a'], false, async () => ({ isError: true, text: 'old_text was not found' }));
			assert.deepStrictEqual(command.own(['/p/a']), ['/p/a']);
		});

		test('two commands at the same time: the first that is noted has the file', async () => {
			const one = files.start('T1');
			const two = files.start('T2');
			const mine = one.own(['/p/a', '/p/b']);
			assert.deepStrictEqual(mine, ['/p/a', '/p/b']);
			files.noteChanged('T1', mine);
			assert.deepStrictEqual(two.own(['/p/a', '/p/b', '/p/c']), ['/p/c']);
			// one that begins now has nothing to do with it
			assert.deepStrictEqual(files.start('T2').own(['/p/a']), ['/p/a']);
		});

		test('which commands of others ran at any time while one did: also one that ended before, or works in the background; none that only reads, none of its own', () => {
			const one = files.start('T1', true);
			const two = files.start('T2', true);
			two.end();
			const own = files.start('T1', true);
			assert.deepStrictEqual([one.met(), one.others(), own.met(), two.met()], [['T2'], [], [], ['T1']]);
			own.end();
			one.end();
			files.noteBackground('T2', { command: 'node import.js', background: true }, '{ "background_id": "bg1" }');
			files.noteBackground('T1', { command: 'node serve.js', background: true }, '{ "background_id": "bg2" }');
			const three = files.start('T1', true);
			assert.deepStrictEqual([['bg1'], ['bg2'], ['bg7'], ['bg2', 'another run'], undefined].map(ids => three.met(ids)), [['T2'], [], [], ['another run'], []]);
			assert.deepStrictEqual(three.others(['bg1', 'another run']), ['T2', 'another run']);
			three.end();
			const may = (tool: string, args: Record<string, unknown>) => mayWriteFiles(tool, args);
			assert.deepStrictEqual([
				may('anyagent_run_command', { command: 'npm test' }), may('anyagent_run_command', { background_id: 'bg1' }), may('anyagent_run_component', {}),
				may('anyagent_run_command', { command: 'sleep 30' }), may('anyagent_run_command', { command: 'git status' }), may('anyagent_read_file', { path: 'a' })
			], [true, true, true, false, false, false]);
		});

		test('a file named by a link: its real path is noted too', async () => {
			const command = files.start('T1');
			await files.change('T2', ['link/a.ts'], false, async () => { files.noteChanged('T2', ['/real/a.ts']); });
			assert.deepStrictEqual(command.own(['/real/a.ts', '/real/b.ts']), ['/real/b.ts']);
		});
	});

	suite('Stop', () => {
		let cts: CancellationTokenSource;
		setup(() => cts = new CancellationTokenSource());
		teardown(() => cts.dispose());

		test('a call that waits is not run any more', async () => {
			const first = begin('T1', ['a']);
			const second = begin('T2', ['a'], false, cts.token);
			const third = begin('T3', ['a']);
			await settled();
			cts.cancel();
			assert.deepStrictEqual(await second.result, { refused: 'Not run: the run was stopped.' });
			await settled();
			// (the first one still has the file)
			assert.deepStrictEqual([second.began, third.began], [false, false]);
			await first.end();
			await settled();
			assert.strictEqual(third.began, true);
			await third.end();
			await Promise.all([first.result, third.result]);
		});

		test('nothing begins after it, and nothing counts as changed', async () => {
			cts.cancel();
			for (const token of [cts.token, CancellationToken.Cancelled]) {
				const call = begin('T1', ['a'], true, token);
				assert.deepStrictEqual([await call.result, call.began], [{ refused: 'Not run: the run was stopped.' }, false]);
			}
			assert.strictEqual(files.now, 0);
			assert.strictEqual(await write('T2', 'a'), 'ok');
		});
	});
});
