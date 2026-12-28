/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { ICodingToolContext } from '../../common/codingTools.js';
import { ICodingToolRun, writtenBy } from '../../browser/codingToolsService.js';
import { forgetPrograms } from '../../browser/orchestration/cardJob.js';
import { act, Args, Card, cases, Computer, edit, plan, read, say } from './orchestration/cardOnComputer.js';

/** CI-297: anyagent_copy_lines with files (the texts alone: test/common/copyLines297.test.ts). */
suite('CI-297 copy lines: the files', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => {
		forgetPrograms();
		resetCurrentAnyAgentAccountForTests();
	});

	const A = 'a1\na2\na3\na4\na5\n';
	const B = 'b1\nb2\nb3\n';

	async function begin(files: Readonly<Record<string, string | VSBuffer>> = { 'a.ts': A, 'b.ts': B }, more: Partial<ICodingToolContext> = {}, seen = Object.keys(files)) {
		const on = store.add(new Computer());
		await on.begin(files);
		const run = async ([tool, args]: readonly [string, Args], once: Partial<ICodingToolContext> = {}): Promise<ICodingToolRun & { data: Record<string, any> }> => {
			const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.create', 'files.change', 'files.delete'], commandRunId: 'run-1', reader: 'T1/1', watchedFiles: [], who: 'this AI Agent', whereToAdd: 'the card', protectedWaitMs: 0, ...more, ...once };
			const r = await on.coding.run(tool, args, ctx, CancellationToken.None);
			return { ...r, data: JSON.parse(r.text) };
		};
		for (const name of seen) {
			await run(read(name), { permissions: ['files.read'] });
		}
		const copy = (from: number, to: number, args: Args, once?: Partial<ICodingToolContext>) => run(['anyagent_copy_lines', { from_path: 'a.ts', to_path: 'b.ts', from_line: from, to_line: to, ...args }], once);
		const texts = async (...names: string[]) => Promise.all(names.map(n => on.text(n)));
		return { on, run, copy, texts };
	}

	test('a copy: the source is not written at all; the answer shows the lines where they are now', async () => {
		const { on, copy, texts } = await begin();
		const wrote: string[] = [];
		const { writeFile } = on.files;
		on.files.writeFile = (uri, ...rest) => { wrote.push(uri.path); return writeFile.call(on.files, uri, ...rest); };
		const r = await copy(2, 3, { after_line: 1 });
		assert.deepStrictEqual([r.isError, r.data.action, r.data.lines, r.data.lines_now, writtenBy(r), wrote], [false, 'copied 2 lines', '2-3', '1: b1\n2: a2\n3: a3\n4: b2\n5: b3\n6: ', [{ path: '/p/b.ts', before: B, after: 'b1\na2\na3\nb2\nb3\n' }], ['/p/b.ts']]);
		assert.deepStrictEqual(await texts('a.ts', 'b.ts'), [A, 'b1\na2\na3\nb2\nb3\n']);
		// in place of lines, and to a new file in a new folder
		assert.strictEqual((await copy(1, 1, { to_path: 'a.ts', replace_from: 4, replace_to: 5 })).isError, false);
		assert.strictEqual((await copy(1, 2, { to_path: 'new/c.ts' })).isError, false);
		assert.deepStrictEqual(await texts('a.ts', 'new/c.ts'), ['a1\na2\na3\na1\n', 'a1\na2\n']);
	});

	test('a move: up and down in one file with one single write, and to another file; both files are in the result', async () => {
		const { on, run, copy, texts } = await begin();
		let writes = 0;
		const { writeFile } = on.files;
		on.files.writeFile = (...args) => { writes++; return writeFile.apply(on.files, args); };
		assert.strictEqual((await copy(1, 2, { to_path: 'a.ts', after_line: 4, move: true })).isError, false);
		assert.deepStrictEqual([...await texts('a.ts'), writes], ['a3\na4\na1\na2\na5\n', 1]);
		await run(read('a.ts'));
		assert.strictEqual((await copy(4, 5, { to_path: 'a.ts', after_line: 0, move: true })).isError, false);
		assert.deepStrictEqual([...await texts('a.ts'), writes], ['a2\na5\na3\na4\na1\n', 2]);
		await run(read('a.ts'));
		const r = await copy(2, 4, { after_line: 3, move: true });
		assert.deepStrictEqual([r.isError, ...await texts('a.ts', 'b.ts'), writtenBy(r).map(f => f.path), r.data.taken_out_of.path], [false, 'a2\na1\n', 'b1\nb2\nb3\na5\na3\na4\n', ['/p/b.ts', '/p/a.ts'], '/p/a.ts']);
	});

	const MOVED = ['a1\na4\na5\n', 'b1\na2\na3\nb2\nb3\n'];

	test('a move that fails at any write, in any way, loses nothing and says how the files are', async () => {
		// (as disks fail: nothing written, a part, nothing at all left, all written but an error; a part without an error)
		const ways: Record<string, (put: (b: VSBuffer) => Promise<unknown>, b: VSBuffer) => Promise<unknown>> = {
			nothing: async () => { throw new Error('disk full'); },
			part: async (put, b) => { await put(b.slice(0, 4)); throw new Error('disk full'); },
			empty: async (put, b) => { await put(b.slice(0, 0)); throw new Error('disk full'); },
			all: async (put, b) => { await put(b); throw new Error('disk full'); },
			silent: async (put, b) => put(b.slice(0, 4))
		};
		for (const target of ['b.ts', 'new.ts']) {
			const place = target === 'b.ts' ? { after_line: 1 } : {};
			const before = [A, target === 'b.ts' ? B : undefined];
			for (const [name, way] of Object.entries(ways)) {
				// the writes that fail, by their number: one, or this one and all after it (the disk is gone)
				for (const failing of [[1], [2], [1, 2, 3, 4], [2, 3, 4], [2, 4]]) {
					const { on, copy, texts } = await begin();
					let n = 0;
					const { writeFile, del } = on.files;
					on.files.writeFile = (async (uri: URI, b: VSBuffer) => failing.includes(++n) ? way(x => writeFile.call(on.files, uri, x), b) : writeFile.call(on.files, uri, b)) as typeof writeFile;
					on.files.del = async (...args) => { if (failing.includes(++n)) { throw new Error('disk gone'); } return del.apply(on.files, args); };
					const r = await copy(2, 3, { to_path: target, move: true, ...place });
					const now = await texts('a.ts', target);
					const what = `${target} ${name} ${failing}: ${JSON.stringify(now)} ${r.data.error}`;
					assert.ok(r.isError, what);
					const isBefore = now[0] === before[0] && now[1] === before[1];
					assert.strictEqual(/Every file is as it was before\./.test(r.data.error), isBefore, what);
					assert.deepStrictEqual(writtenBy(r).map(f => [f.path, f.after]).sort(), ['a.ts', target].flatMap((f, i) => now[i] !== before[i] ? [[`/p/${f}`, now[i]]] : []).sort(), what);
					// the moved lines are somewhere, whatever happened
					assert.ok(now.some(t => t?.includes('a2\na3\n')), what);
					if (failing.length === 1) {
						assert.ok(isBefore, what);
					}
				}
			}
		}
	});

	test('somebody else writes at the same moment: their text stays, and the lines are not lost', async () => {
		const during = async (n: number, path: string, text: string) => {
			const t = await begin();
			let count = 0;
			const { writeFile } = t.on.files;
			t.on.files.writeFile = async (...args) => { const r = await writeFile.apply(t.on.files, args); if (++count === n) { await t.on.put(path, text, t.on.disk); } return r; };
			const r = await t.copy(2, 3, { after_line: 1, move: true });
			return [r.isError, ...await t.texts('a.ts', 'b.ts'), r.data.error];
		};
		const mine = `${A}mine\n`;
		const [failed, a, b, said] = await during(1, 'a.ts', mine);
		assert.deepStrictEqual([failed, a, b], [true, mine, B], 'the old place was changed after the new one was written');
		assert.match(String(said), /Every file is as it was before.*"a\.ts" was changed by somebody else/);
		assert.deepStrictEqual((await during(1, 'b.ts', 'theirs\n')).slice(0, 3), [true, A, 'theirs\n']);
		const last = await during(2, 'a.ts', mine);
		assert.deepStrictEqual(last.slice(0, 3), [true, mine, MOVED[1]]);
		assert.match(String(last[3]), /"a\.ts" was changed by somebody else meanwhile, so it was left as it is\. "b\.ts" keeps the lines/);
	});

	test('numbers of before a change are refused, and the answer shows the lines as they are now', async () => {
		const { on, run, copy, texts } = await begin();
		assert.strictEqual((await run(edit('a.ts', 'a1\n', 'a0\na1\n'))).isError, false);
		const old = await copy(2, 3, { after_line: 1, move: true });
		assert.match(old.data.error, /^Nothing was changed: you have not seen lines 2 to 3 of "a\.ts" with the numbers they have now/);
		assert.deepStrictEqual([old.notRun, old.data.now, ...await texts('b.ts')], [{ by: 'read_first' }, [{ path: 'a.ts', lines: '1-6 of 6', content: '1: a0\n2: a1\n3: a2\n4: a3\n5: a4\n6: a5' }], B]);
		assert.strictEqual((await copy(3, 4, { after_line: 1, move: true })).isError, false, 'shown now');
		assert.deepStrictEqual(await texts('a.ts', 'b.ts'), ['a0\na1\na4\na5\n', MOVED[1]]);
		// (a change that keeps the number of lines moves none of them)
		await run(read('a.ts'));
		await run(edit('a.ts', 'a0', 'A0'));
		await run(edit('a.ts', 'A0', 'a0'));
		assert.strictEqual((await copy(3, 3, { to_path: 'n.ts' })).isError, false);
		// a move in one file keeps the number of lines, and still the numbers are others
		await run(read('a.ts'));
		assert.strictEqual((await copy(1, 1, { to_path: 'a.ts', after_line: 3, move: true })).isError, false);
		assert.match((await copy(3, 3, { to_path: 'a.ts', after_line: 0 })).data.error, /have not seen lines 3 to 3/);
		// somebody else changed the target; never read at all
		await on.put('b.ts', `x\n${B}`);
		assert.match((await copy(1, 1, { to_path: 'b.ts', after_line: 2 })).data.error, /have not seen lines 2 to 2 of "b\.ts"/);
		const fresh = await begin(undefined, {}, ['b.ts']);
		assert.match((await fresh.copy(2, 3, { after_line: 1 })).data.error, /have not seen lines 2 to 3 of "a\.ts"/);
		assert.deepStrictEqual([(await fresh.copy(2, 3, { after_line: 1 }, { reader: undefined })).isError, ...await fresh.texts('b.ts')], [true, B]);
	});

	test('line breaks of the target; a file that is not UTF-8 is left alone', async () => {
		const latin = VSBuffer.wrap(new Uint8Array([0x61, 0x0A, 0xE9, 0x0A]));
		const { on, copy, texts } = await begin({ 'a.ts': A, 'b.ts': 'b1\r\nb2\r\n', 'l.txt': latin });
		assert.strictEqual((await copy(1, 2, { after_line: 1 })).isError, false);
		assert.deepStrictEqual(await texts('b.ts'), ['b1\r\na1\r\na2\r\nb2\r\n']);
		assert.match((await copy(1, 1, { to_path: 'l.txt', after_line: 0 })).data.error, /not UTF-8/);
		assert.ok((await on.files.readFile(URI.file('/p/l.txt'))).value.equals(latin));
	});

	test('protected places, folders that may only be read, and permissions hold for both files; secrets are not copied', async () => {
		const token = 'sk-verysecretvalue297abcdefghijk';
		const { copy, texts } = await begin({ 'a.ts': A, 'b.ts': B, 's.ts': `one\nconst apiKey = "${token}";\n`, '.env': 'A=1\n', '/p2/c.ts': 'c1\nc2\n' }, { allowedFolders: ['/p', '/p2'], readOnlyFolders: ['/p2'] });
		for (const args of [{ to_path: '.env', after_line: 0 }, { from_path: '.env', after_line: 0 }, { from_path: '.env', after_line: 0, move: true }, { to_path: '/other/x.ts' }]) {
			const r = await copy(1, 1, args);
			assert.ok(r.isError && !writtenBy(r).length, JSON.stringify(args));
		}
		assert.strictEqual((await copy(1, 1, { to_path: '.env', after_line: 0 })).ask?.kind, 'protected');
		assert.strictEqual((await copy(1, 1, { from_path: '/p2/c.ts', after_line: 0, move: true })).ask?.kind, 'readOnly');
		assert.deepStrictEqual([(await copy(1, 1, { after_line: 0 }, { permissions: ['files.read', 'files.create'] })).isError, (await copy(1, 1, { to_path: 'n.ts' }, { permissions: ['files.read', 'files.change'] })).isError, (await copy(1, 1, { to_path: 'n.ts', move: true }, { permissions: ['files.read', 'files.create'] })).isError], [true, true, true]);
		assert.deepStrictEqual(await texts('a.ts', 'b.ts', '.env', '/p2/c.ts', 'n.ts'), [A, B, 'A=1\n', 'c1\nc2\n', undefined]);
		assert.match((await copy(2, 2, { from_path: 's.ts', after_line: 0, move: true })).data.error, /looks like a secret/);
		const masked = await copy(2, 2, { from_path: 's.ts', after_line: 0 });
		assert.ok(/pasted as ••••/.test(masked.data.note) && !(await texts('b.ts'))[0]!.includes(token));
		// (a copy may come from a folder that is only read)
		assert.strictEqual((await copy(1, 1, { from_path: '/p2/c.ts', to_path: 'n.ts' })).isError, false);
	});

	test('the restore point: both files of a move, and a new one, go back', async () => {
		const { on, copy, texts } = await begin();
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read', 'files.change'], who: 'x', whereToAdd: 'x' };
		const points = await on.coding.restorePoints('card', undefined, () => ctx);
		for (const [target, place] of [['b.ts', { after_line: 1 }], ['c.ts', {}]] as const) {
			const call = points.begin();
			const r = await copy(target === 'b.ts' ? 2 : 1, target === 'b.ts' ? 3 : 1, { to_path: target, move: true, ...place }, { restore: call });
			assert.strictEqual(r.isError, false, r.text);
			await call.after(writtenBy(r));
		}
		assert.deepStrictEqual(await texts('a.ts', 'b.ts', 'c.ts'), ['a4\na5\n', MOVED[1], 'a1\n']);
		const back = await on.coding.run('anyagent_restore_points', { action: 'restore', point: 1 }, { ...ctx, restore: points.begin() }, CancellationToken.None);
		assert.deepStrictEqual([back.isError, ...await texts('a.ts', 'b.ts', 'c.ts')], [false, A, B, undefined], back.text);
	});

	test('a card moves lines: both files are among its changes', async () => {
		const on = store.add(new Computer());
		await on.begin({ 'a.ts': A, 'b.ts': B });
		const r = await store.add(new Card(on)).run({
			roles: { planner: () => plan({ title: 'Move the lines', done_when: ['b.ts has a2'], changes: ['a.ts', 'b.ts'] }), cases: () => cases(['b.ts has a2', 'has b.ts a2']) },
			work: { T1: [act(read('a.ts'), read('b.ts')), act(['anyagent_copy_lines', { from_path: 'a.ts', from_line: 2, to_line: 3, to_path: 'b.ts', after_line: 1, move: true }]), say('The lines are moved.')] }
		});
		assert.deepStrictEqual([await on.text('a.ts'), await on.text('b.ts'), r.changes?.filter(c => c.kind === 'file_changed').map(c => c.title).sort()], [...MOVED, ['a.ts', 'b.ts']]);
	});

	test('what the call says wrong is told, and nothing is changed', async () => {
		const { copy, texts } = await begin();
		const said = async (args: Args) => String((await copy(1, 1, args)).data.error);
		assert.match(await said({}), /"b\.ts" exists\. Say where the lines go/);
		assert.match(await said({ after_line: 1, replace_from: 1, replace_to: 1 }), /"after_line" alone/);
		assert.match(await said({ replace_from: 1 }), /together/);
		assert.match(await said({ to_line: 'x', after_line: 0 }), /whole number|numbers of/);
		assert.match(await said({ to_line: 9, after_line: 0 }), /lines 1 to 5/);
		assert.match(await said({ to_path: 'new.ts', after_line: 3 }), /does not exist, so it has no such line/);
		assert.match(await said({ from_path: 'gone.ts', after_line: 0 }), /"gone\.ts" does not exist/);
		assert.deepStrictEqual(await texts('a.ts', 'b.ts', 'new.ts'), [A, B, undefined]);
	});
});
