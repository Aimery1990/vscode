/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from 'fs';
import { homedir } from 'os';
import { Schemas } from '../../../../../base/common/network.js';
import { join } from '../../../../../base/common/path.js';
import { isWindows } from '../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { DiskFileSystemProvider } from '../../../../../platform/files/node/diskFileSystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { classifyCommand } from '../../common/commandKind.js';
import { IEndOfRun, ITemporaryPlaces, openCommand, openIn, OwnTemporary, temporaryPlaces, wayTo } from '../../common/orchestration/ownTemporary.js';

/** With the real file service, in a real shell, in the real temporary folder. */
(isWindows ? suite.skip : suite)('AI-104 what the check puts into a temporary folder goes when the run ends', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	/** One in the temporary folder, and one that stands for a real project outside of it. */
	let tmp: string;
	let real: string;
	let places: ITemporaryPlaces;

	setup(() => {
		tmp = mkdtempSync('/tmp/own104-');
		real = mkdtempSync(join(homedir(), '.own104-real-'));
		mkdirSync(`${real}/node_modules/lib`, { recursive: true });
		writeFileSync(`${real}/node_modules/lib/index.js`, 'module.exports = 1;');
		writeFileSync(`${real}/player.js`, 'const autoplay = true;');
		const files = store.add(new FileService(new NullLogService()));
		store.add(files.registerProvider(Schemas.file, store.add(new DiskFileSystemProvider(new NullLogService()))));
		places = temporaryPlaces(files);
	});
	teardown(() => {
		rmSync(tmp, { recursive: true, force: true });
		rmSync(real, { recursive: true, force: true });
	});

	const sh = (command: string) => execFileSync('/bin/sh', ['-c', `${command}\ntrue`], { encoding: 'utf8', cwd: real, stdio: ['ignore', 'pipe', 'ignore'] });
	const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));
	const END: IEndOfRun = { request: 'Make it play by itself', answer: 'It plays.', folders: ['/tmp'], open: async paths => openIn(sh(openCommand(paths))) };
	const newOne = () => new OwnTemporary(places, () => false);
	/** Runs the commands as the check does, and ends the run. */
	async function after(commands: readonly string[], end: Partial<IEndOfRun> = {}, own = newOne(), before?: () => void | Promise<void>) {
		for (const c of commands) {
			await own.around(c, async () => sh(c));
		}
		await before?.();
		const { gone, left } = await own.clear({ ...END, folders: [real, '/tmp'], ...end });
		return { gone: gone.map(short).sort(), left: left.map(l => `${short(l.path)}: ${l.why}`).sort(), there: readdirSync(tmp).sort() };
	}
	const short = (path: string) => path.replace(`${tmp}/`, '').replace(/before-.*/, 'before-');
	const outside = () => sh('find . -type f -o -type l | sort; cat player.js node_modules/lib/index.js');

	test('a link to a real folder outside: only the link goes, and outside not one file is missing', async () => {
		const had = outside();
		const r = await after([
			// (as in the real run: the old copy has a link to the node_modules of the project in it)
			`mkdir -p ${tmp}/old/src && cp player.js ${tmp}/old/src && ln -s ${real}/node_modules ${tmp}/old/node_modules`,
			`ln -s ${real} ${tmp}/link`, `ln -s ${real}/none ${tmp}/nowhere`,
			`echo 1 > ${tmp}/old/node_modules/of-the-command.txt; rm ${tmp}/old/node_modules/of-the-command.txt`
		]);
		assert.deepStrictEqual(r, { gone: ['link', 'nowhere', 'old'], left: [], there: [] });
		// (the disk is freed in the background)
		await wait(300);
		assert.strictEqual(outside(), had);
		assert.deepStrictEqual([readFileSync(`${real}/node_modules/lib/index.js`, 'utf8'), existsSync(`${real}/player.js`)], ['module.exports = 1;', true]);
	});

	test('what lies behind a link that was there before stays, also when the command has made it', async () => {
		symlinkSync(real, `${tmp}/way`);
		assert.deepStrictEqual(await after([`echo 1 > ${tmp}/way/new.txt`]), { gone: [], left: ['way/new.txt: a link leads there'], there: ['way'] });
		assert.strictEqual(readFileSync(`${real}/new.txt`, 'utf8'), '1\n');
	});

	test('what was there before stays with all that is in it; what the command makes beside it goes', async () => {
		mkdirSync(`${tmp}/of the user`);
		mkdirSync(`${tmp}/had`);
		writeFileSync(`${tmp}/had/a.txt`, 'a');
		assert.deepStrictEqual(await after([`echo b >> ${tmp}/had/a.txt; echo new > ${tmp}/had/b.txt; mkdir -p ${tmp}/made/x/y; echo 1 > ${tmp}/made/x/y/z.txt`]), { gone: ['had/b.txt', 'made'], left: [], there: ['had', 'of the user'] });
		assert.strictEqual(readFileSync(`${tmp}/had/a.txt`, 'utf8'), 'ab\n');
	});

	test('a file with an old date is still its own: an unpacked one has the dates of the packed one', async () => {
		mkdirSync(`${real}/src`);
		writeFileSync(`${real}/src/a.js`, 'a');
		utimesSync(`${real}/src/a.js`, 1577836800, 1577836800);
		utimesSync(`${real}/src`, 1577836800, 1577836800);
		const own = newOne();
		const command = `tar -cf - src | tar -xf - -C ${tmp}; mkdir ${tmp}/copy && cp -Rp src ${tmp}/copy/src; ls ${tmp}/src`;
		await own.around(command, async () => sh(command));
		assert.strictEqual(statSync(`${tmp}/src/a.js`).mtimeMs, 1577836800000);
		assert.deepStrictEqual(await after([], {}, own), { gone: ['copy', 'src'], left: [], there: [] });
	});

	test('"mktemp -d /tmp/old-XXXX": the folder with the name it gave goes, one of the same kind from before stays', async () => {
		mkdirSync(`${tmp}/old-abcd`);
		const r = await after([`OLD=$(mktemp -d ${tmp}/old-XXXX) && cp player.js "$OLD" && ls "$OLD"`, `ls ${tmp}`]);
		assert.deepStrictEqual([r.gone.length, /^old-\w{4}$/.test(r.gone[0]), r.left, r.there], [1, true, [], ['old-abcd']]);
	});

	test('it makes room for the next run of a command, and what was put aside goes too', async () => {
		const own = newOne();
		const command = `cp -R src ${tmp}/copy && cat ${tmp}/copy/v.txt`;
		mkdirSync(`${real}/src`);
		const run = (v: string) => {
			writeFileSync(`${real}/src/v.txt`, v);
			return own.around(command, async () => sh(command));
		};
		assert.deepStrictEqual([await run('old'), await run('new')], ['old', 'old'], 'the second copy goes into the first one');
		await own.makeRoom(command);
		assert.deepStrictEqual([await run('new'), readdirSync(tmp).map(short).sort()], ['new', ['copy', 'copy.before-']]);
		// (nothing is there: nothing to put aside)
		rmSync(`${tmp}/copy`, { recursive: true });
		await own.makeRoom(command);
		assert.deepStrictEqual(await after([], {}, own), { gone: ['copy.before-'], left: [], there: [] });
	});

	test('in doubt it stays, and it is said why', async () => {
		const makes = (name: string) => `mkdir ${tmp}/${name} && echo 1 > ${tmp}/${name}/a.txt`;
		assert.deepStrictEqual([
			(await after([makes('a')], { request: `Put the pages into ${tmp}/a\uFF0Cand then stop` })).left,
			(await after([makes('b')], { answer: `Look at \`${tmp}/b/a.txt\`.` })).left,
			(await after([makes('c')], { folders: [`/private${tmp}/c`] })).left,
			(await after([makes('d')], { folders: [`${tmp}/d/project`] })).left,
			(await after([makes('e')], {}, newOne(), async () => { await wait(20); rmSync(`${tmp}/e`, { recursive: true }); mkdirSync(`${tmp}/e`); })).left,
			(await after([makes('f')], {}, newOne(), () => utimesSync(`${tmp}/f`, Date.now() / 1000 + 60, Date.now() / 1000 + 60))).left,
			(await after([makes('g')], { open: async () => undefined })).left,
			(await after([`git init -q . && git -c user.name=a -c user.email=a@b.c commit -q --allow-empty -m a; git worktree add -q ${tmp}/h`])).left
		], [
			['a: the request names it'], ['b: the answer names it'], ['c: the card works there'], ['d: the card works there'], ['e: something else has made it anew'], ['f: something else has written there'],
			['g: nobody could see whether a program has it open'], ['h: git or the system still knows it']
		]);
		assert.deepStrictEqual(readdirSync(tmp).sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']);
	});

	test('what a program or another run uses stays', async () => {
		const command = `echo 1 > ${tmp}/log.txt; echo 1 > ${tmp}/other.txt; echo 1 > ${tmp}/third.txt`;
		const own = newOne();
		await own.around(command, async () => sh(command));
		const file = openSync(`${tmp}/log.txt`, 'r');
		const other = newOne();
		other.called(`cat /private${tmp}/other.txt`);
		try {
			assert.deepStrictEqual(await after([], {}, own), { gone: ['third.txt'], left: ['log.txt: a program has it open', 'other.txt: another run names it'], there: ['log.txt', 'other.txt'] });
		} finally {
			closeSync(file);
			await other.clear(END);
		}
		// (a late event of a run that is over does not count)
		other.called(`cat ${tmp}/log.txt`);
		const next = newOne();
		rmSync(`${tmp}/log.txt`);
		assert.deepStrictEqual((await after([`echo 1 > ${tmp}/log.txt`], {}, next)).gone, ['log.txt']);
	});

	test('no place outside of a temporary folder is ever one of its own, nor the temporary folder itself', async () => {
		assert.deepStrictEqual(['/tmp', '/tmp/a/b', '/var/folders/x/y/T/a/b', '/var/folders/x/y/C/a', '/Users/a/tmp/b', '/etc/a'].map(wayTo), [[], ['/tmp/a', '/tmp/a/b'], ['/var/folders/x/y/T/a', '/var/folders/x/y/T/a/b'], [], [], []]);
		assert.deepStrictEqual((await after([`echo 1 > ${real}/new.txt; mkdir ${real}/tmp; echo 1 > ${real}/tmp/x.txt`])).gone, []);
		// (the project itself can lie in a temporary folder)
		const inWork = new OwnTemporary(places, p => p.startsWith(`${tmp}/project`));
		assert.deepStrictEqual(await after([`mkdir ${tmp}/project; echo 1 > ${tmp}/project/a.js`], {}, inWork), { gone: [], left: [], there: ['project'] });
	});

	test('the command that looks who has it open is one a check may run', () => {
		assert.notStrictEqual(classifyCommand(openCommand([`/tmp/it's`, '/tmp/b'])).kind, 'high');
		assert.deepStrictEqual([openIn(sh(openCommand([`${tmp}/it's`]))), openIn(''), openIn('1\n0')], [new Set(), undefined, undefined]);
	});
});
