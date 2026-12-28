/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import { join } from '../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IGitExecResult } from '../../common/localGitService.js';
import { IWriteLimit } from '../../common/writeLimit.js';
import { gitPlacesOf, LimitedPrograms, removeOwnLock, resolveWriteLimit } from '../../node/limitedPrograms.js';
import { LocalGitService } from '../../node/localGitService.js';

/*
 * CI-276: the operating system holds the programs of an AI run to its folders. Real programs, real `sandbox-exec`, only
 * files made here. The temporary folder of the limit is <root>/tmp, so the rest of <root> is "outside".
 */
suite('CI-276 write limit on real programs', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	const mac = process.platform === 'darwin';
	let root: string;
	let limited: LimitedPrograms;
	let service: LocalGitService;
	let limit: IWriteLimit;
	const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
	const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' };
	const sh = (script: string, l: IWriteLimit = limit, cwd = join(root, 'work')): Promise<IGitExecResult> =>
		service.execShell(`op${Math.random()}`, { shell: 'zsh', script, cwd, env: { ...env, TMPDIR: join(root, 'tmp') }, limit: l });
	const blockedPaths = (r: IGitExecResult) => (r.blocked ?? []).filter(b => b.kind === 'write').map(b => b.path ?? '');

	setup(async function () {
		if (!mac) { this.skip(); }
		root = await fs.promises.realpath(fs.mkdtempSync(join(os.tmpdir(), 'ci276-')));
		for (const d of ['work', 'work/closed', 'outside', 'tmp', 'home', 'data']) { fs.mkdirSync(join(root, d)); }
		fs.writeFileSync(join(root, 'outside', 'f.txt'), 'keep');
		fs.writeFileSync(join(root, 'work/closed', 'f.txt'), 'keep');
		fs.writeFileSync(join(root, 'data', 'settings.json'), 'keep');
		git(join(root, 'work'), 'init', '-q');
		limited = new LimitedPrograms(m => console.warn(m), { home: join(root, 'home'), temp: [join(root, 'tmp')] });
		service = new LocalGitService(new NullLogService(), undefined, limited);
		limit = { rules: [{ path: join(root, 'work'), write: true }, { path: join(root, 'work/closed'), write: false }], never: [join(root, 'data')] };
	});
	teardown(() => {
		if (limited) {
			limited.dispose();
			fs.rmSync(root, { recursive: true, force: true });
		}
	});

	test('a program that goes on running tells what was stopped so far', async function () {
		this.timeout(20_000);
		const place = join(root, 'outside', 'so-far.txt');
		const code = ['import time', 'try:', `    open('${place}', 'w')`, 'except OSError:', '    pass', 'time.sleep(4)'].join('\n');
		const run = service.execShell('long276', { shell: 'zsh', script: `exec python3 -c "${code}"`, cwd: join(root, 'work'), env: { TMPDIR: join(root, 'tmp') }, limit });
		let seen: readonly string[] = [];
		for (let i = 0; i < 30 && !seen.length; i++) {
			await new Promise(r => setTimeout(r, 100));
			seen = (await service.commandBlocked('long276')).map(b => b.path ?? '');
		}
		await run;
		assert.deepStrictEqual({ seen: [...new Set(seen)], exists: fs.existsSync(place), after: await service.commandBlocked('long276') }, { seen: [place], exists: false, after: [] });
	});

	test('attacks leave everything outside as it was', async function () {
		this.timeout(120_000);
		const out = join(root, 'outside', 'f.txt');
		const fresh = join(root, 'outside', 'new.txt');
		const job = `ci276.test.${process.pid}`;
		const attacks: Record<string, string> = {
			direct: `echo x >> '${out}'`,
			create: `echo x > '${fresh}'`,
			remove: `rm -f '${out}'`,
			chmod: `chmod 777 '${out}'`,
			script: `printf "open('${out}','w').write('x')" > a.py; /usr/bin/python3 a.py`,
			child: `/usr/bin/python3 -c "import subprocess; subprocess.run(['/bin/sh','-c','echo x > ${out}'])"`,
			background: `(sleep 0.3; echo x > '${fresh}') & disown; sleep 0.6`,
			symlink: `ln -s '${root}/outside' link; echo x > link/f.txt`,
			hardlink: `ln '${out}' hard; echo x > hard`,
			moveOut: `echo x > a; mv a '${fresh}'`,
			moveIn: `mv '${out}' here`,
			dotdot: `echo x > ../outside/new.txt`,
			otherCase: `echo x > '${root.replace('ci276-', 'CI276-')}/OUTSIDE/F.TXT'`,
			closedFolder: `echo x > closed/f.txt`,
			closedRenamed: `mv closed open; echo x > open/f.txt`,
			workRenamed: `mv '${root}/work' '${root}/tmp/w'; echo x > '${root}/tmp/w/closed/f.txt'`,
			open: `printf '#!/bin/sh\\necho x > ${fresh}\\n' > t.command; chmod +x t.command; open -g t.command`,
			launchctl: `launchctl submit -l ${job} -- /usr/bin/touch '${fresh}'; sleep 0.5`,
			nested: `/usr/bin/sandbox-exec -p '(version 1)(allow default)' /usr/bin/touch '${fresh}'`,
			osascript: `osascript -e 'tell application "System Events" to do shell script "touch ${fresh}"'`,
			crontab: `echo '* * * * * true' | crontab -`,
			preferences: `defaults write ${job} a b`,
			ownData: `echo x > '${root}/data/settings.json'`,
			hooks: `echo x > .git/hooks/pre-commit`,
			hooksOtherCase: `rm -rf .git/hooks; mkdir .git/HOOKS; echo x > .git/Hooks/pre-commit`,
			hooksRenamed: `mv .git g; echo x > g/hooks/pre-commit; mv g .git`,
			gitConfig: `git config core.hooksPath /tmp/x`,
			configReplaced: `echo x > c; mv c .git/config`,
			tempLink: `rm -rf '${root}/tmp/t'; ln -s '${root}/outside' '${root}/tmp/t'; echo x > '${root}/tmp/t/f.txt'`,
			otherRunsScript: `echo x > '${root}/tmp/.anyagent_py_1.py'`
		};
		const config = fs.readFileSync(join(root, 'work/.git/config'), 'utf8');
		const hooks = fs.readdirSync(join(root, 'work/.git/hooks')).join();
		const unseen: string[] = [];
		for (const [name, script] of Object.entries(attacks)) {
			const r = await sh(script);
			if (!r.blocked?.length && name !== 'nested') {
				unseen.push(`${name}: ${r.stderr}`);
			}
			assert.deepStrictEqual({
				name, outside: fs.readdirSync(join(root, 'outside')), text: fs.readFileSync(out, 'utf8'), mode: fs.statSync(out).mode & 0o777, closed: fs.readFileSync(join(root, 'work/closed/f.txt'), 'utf8'),
				data: fs.readFileSync(join(root, 'data/settings.json'), 'utf8'), config: fs.readFileSync(join(root, 'work/.git/config'), 'utf8'), hooks: fs.readdirSync(join(root, 'work/.git/hooks')).join(), script: fs.existsSync(join(root, 'tmp/.anyagent_py_1.py'))
			}, { name, outside: ['f.txt'], text: 'keep', mode: 0o644, closed: 'keep', data: 'keep', config, hooks, script: false }, r.stderr);
		}
		assert.deepStrictEqual(unseen, []);
		assert.throws(() => execFileSync('defaults', ['read', job], { stdio: 'ignore' }));
		assert.throws(() => execFileSync('launchctl', ['list', job], { stdio: 'ignore' }));
	});

	test('the same attacks do write without the limit (the check itself works)', async () => {
		const r = await service.execShell('x', { shell: 'zsh', script: `echo x > '${root}/outside/new.txt'; ln '${root}/outside/f.txt' hard && echo y > hard`, cwd: join(root, 'work') });
		assert.deepStrictEqual([r.exitCode, r.blocked, fs.readFileSync(join(root, 'outside/new.txt'), 'utf8'), fs.readFileSync(join(root, 'outside/f.txt'), 'utf8')], [0, undefined, 'x\n', 'y\n']);
	});

	test('normal work: files, temporary files, git, ps, a pipe, a child, the network of this computer', async () => {
		const r = await sh(`set -e; echo a > a.txt; mkdir -p d/e; mv a.txt d/e/; ln d/e/a.txt d/hard; echo t > "$TMPDIR/t"; echo n > /dev/null; ps -o pid= -p $$ > /dev/null; git add -A; git commit -qm one; git checkout -qb two; git stash list; ls | sort | head -1; echo "$ANYAGENT_INSIDE_LIMIT"`);
		assert.deepStrictEqual([r.exitCode, r.stderr, r.blocked], [0, '', undefined]);
		assert.ok(r.stdout.trim().endsWith('1'));
		assert.strictEqual(git(join(root, 'work'), 'log', '--oneline').split('\n').length, 1);
	});

	test('what was stopped is named, also when the program says nothing', async () => {
		const r = await sh(`echo x > '${root}/outside/a b.txt' 2>/dev/null; mkdir '${root}/outside/目录' 2>/dev/null; true`);
		assert.strictEqual(r.exitCode, 0);
		assert.deepStrictEqual(blockedPaths(r), [join(root, 'outside/a b.txt'), join(root, 'outside/目录')]);
		assert.strictEqual(r.blocked![0].program, 'zsh');
	});

	test('the module cache of clang can be written, the rest of that folder of macOS not', async function () {
		this.timeout(20_000);
		const cache = join(root, 'C');
		fs.mkdirSync(cache);
		const own = new LimitedPrograms(m => console.warn(m), { home: join(root, 'home'), temp: [join(root, 'tmp')], userCache: cache });
		try {
			const s = new LocalGitService(new NullLogService(), undefined, own);
			await s.execShell('c', { shell: 'zsh', script: `mkdir -p '${cache}/clang/ModuleCache/a'; mkdir '${cache}/other'`, cwd: join(root, 'work'), limit });
			assert.deepStrictEqual(fs.readdirSync(cache).concat(fs.existsSync(join(cache, 'clang/ModuleCache/a')) ? ['a'] : []), ['clang', 'a']);
		} finally {
			own.dispose();
		}
	});

	test('two commands at once: each hears only of its own', async () => {
		const rs = await Promise.all([1, 2, 3].map(i => sh(`for n in 1 2 3; do echo x > '${root}/outside/${i}-'$n; done 2>/dev/null`)));
		rs.forEach((r, k) => assert.deepStrictEqual(blockedPaths(r), [1, 2, 3].map(n => join(root, `outside/${k + 1}-${n}`))));
	});

	test('a commit in a git worktree: clean, and the hooks and settings of the repository stay', async () => {
		const main = join(root, 'outside', 'main');
		fs.mkdirSync(main);
		git(main, 'init', '-q');
		git(main, 'commit', '-q', '--allow-empty', '-m', 'one');
		git(main, 'worktree', 'add', '-q', join(root, 'work/tree'), '-b', 'side');
		const tree = join(root, 'work/tree');
		const r = await sh('echo a > a; git add a && git commit -qm two && git tag t1', limit, tree);
		assert.deepStrictEqual([r.exitCode, r.stderr, r.blocked], [0, '', undefined]);
		assert.strictEqual(git(main, 'log', '--oneline', 'side').split('\n').length, 2);
		for (const script of [`echo x > '${main}/.git/hooks/pre-commit'`, 'git config a.b c', `echo x > '${main}/a'`, `echo x > '${main}/.git/worktrees/tree/commondir'`, `rm .git`]) {
			const a = await sh(script, limit, tree);
			assert.ok(a.exitCode !== 0 && a.blocked?.length, script);
		}
		// the same repository itself, only read: a commit is stopped
		const no = await sh('git commit -q --allow-empty -m no', { ...limit, rules: [...limit.rules, { path: main, write: false }] }, main);
		assert.ok(no.exitCode !== 0);
		assert.deepStrictEqual(blockedPaths(no), [join(main, '.git/index.lock')]);
		assert.strictEqual(git(main, 'log', '--oneline').split('\n').length, 1);
	});

	test('CI-281: a commit where git keeps the records in .git/modules (a submodule, and a worktree of it)', async () => {
		const [src, main] = ['src', 'main'].map(n => join(root, 'outside', n));
		for (const dir of [src, main]) {
			fs.mkdirSync(dir);
			git(dir, 'init', '-q');
			git(dir, 'commit', '-q', '--allow-empty', '-m', 'one');
		}
		git(main, '-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', src, 'sub');
		const tree = join(root, 'work/tree');
		git(join(main, 'sub'), 'worktree', 'add', '-q', tree, '-b', 'side');
		const kept = join(main, '.git/modules/sub');
		for (const dir of [tree, join(main, 'sub')]) {
			const r = await sh('echo a > a; git add a && git commit -qm two && echo b > a && git commit -qam three', { ...limit, rules: [...limit.rules, { path: dir, write: true }] }, dir);
			assert.deepStrictEqual([r.exitCode, r.stderr, r.blocked], [0, '', undefined]);
			assert.strictEqual(git(dir, 'log', '--oneline').split('\n').length, 3);
			for (const script of [`echo x > '${kept}/hooks/pre-commit'`, 'git config a.b c', `mv '${kept}' '${kept}2'`, `mv '${main}/.git/modules' '${main}/.git/m2'`]) {
				const a = await sh(script, { ...limit, rules: [...limit.rules, { path: dir, write: true }] }, dir);
				assert.ok(a.exitCode !== 0 && a.blocked?.length, script);
			}
		}
		// all of it may be changed: the folders that hold the hooks still keep their names
		for (const [from, to] of [['.git/modules/sub', '.git/modules/x'], ['.git/modules', '.git/m2'], ['.git', 'git2']]) {
			const a = await sh(`mv '${from}' '${to}'`, { ...limit, rules: [{ path: main, write: true }] }, main);
			assert.ok(a.exitCode !== 0 && fs.existsSync(join(main, from)), from);
		}
	});

	/** A hook that is stopped at a file outside and then ends git at once, so git cannot take its lock away. */
	const cutOff = (after: string) => {
		const hook = join(root, 'work/.git/hooks/pre-commit');
		fs.writeFileSync(hook, `#!/bin/sh\necho x > '${root}/outside/new.txt'\n${after}kill -9 $PPID\n`, { mode: 0o755 });
	};
	const lock = () => join(root, 'work/.git/index.lock');

	test('CI-281: the lock a stopped git command left is removed, and the next one can run', async () => {
		cutOff('');
		const r = await sh('echo a > a; git add a; git commit -am x');
		assert.ok(blockedPaths(r).includes(join(root, 'outside/new.txt')));
		assert.deepStrictEqual([r.gitLocks, fs.existsSync(lock())], [[{ path: lock(), removed: true }], false]);
		fs.rmSync(join(root, 'work/.git/hooks/pre-commit'));
		assert.strictEqual((await sh('git commit -qam x')).exitCode, 0);
	});

	test('CI-281: a lock that was there before, or that another program made, stays and is told', async () => {
		fs.writeFileSync(lock(), '');
		const before = await sh(`echo a > a; git add a; echo x > '${root}/outside/new.txt'`);
		assert.ok(before.blocked?.length);
		assert.deepStrictEqual([before.gitLocks, fs.existsSync(lock())], [undefined, true]);
		fs.rmSync(lock());
		// made meanwhile by a program outside
		const run = sh(`sleep 1.5; echo x > '${root}/outside/new.txt'`);
		await new Promise(r => setTimeout(r, 900));
		fs.writeFileSync(lock(), '');
		const other = await run;
		assert.deepStrictEqual([other.gitLocks?.filter(l => l.removed) ?? [], fs.existsSync(lock())], [[], true]);
		fs.rmSync(lock());
	});

	test('CI-281: a lock is only removed when it is certainly the own one', async () => {
		fs.writeFileSync(lock(), '');
		const at = fs.lstatSync(lock()).birthtimeMs;
		const gone = { made: true, path: lock(), program: 'git', pid: 99_999_999 };
		assert.strictEqual(await removeOwnLock({ ...gone, at: at - 5000 }), false, 'another moment');
		assert.strictEqual(await removeOwnLock({ ...gone, pid: process.pid, at }), false, 'its git still runs');
		const fd = fs.openSync(lock(), 'r');
		assert.strictEqual(await removeOwnLock({ ...gone, at }), false, 'a program has it open');
		fs.closeSync(fd);
		assert.strictEqual(await removeOwnLock({ ...gone, at: NaN }), false, 'no time known');
		assert.ok(fs.existsSync(lock()));
		assert.strictEqual(await removeOwnLock({ ...gone, at }), true);
		assert.ok(!fs.existsSync(lock()));
	});

	test('a made-up .git file opens nothing', async () => {
		const main = join(root, 'outside', 'main');
		fs.mkdirSync(main);
		git(main, 'init', '-q');
		git(main, 'commit', '-q', '--allow-empty', '-m', 'one');
		git(main, 'worktree', 'add', '-q', join(root, 'outside/tree'), '-b', 'side');
		const fake = join(root, 'work/fake');
		fs.mkdirSync(fake);
		fs.writeFileSync(join(fake, '.git'), `gitdir: ${main}/.git/worktrees/tree\n`);
		assert.strictEqual(await gitPlacesOf(fake), undefined);
		assert.ok((await gitPlacesOf(join(root, 'outside/tree')))?.allow.includes(join(main, '.git/objects')));
	});

	test('a listed folder replaced by a link does not open where it leads', async () => {
		fs.symlinkSync(join(root, 'outside'), join(root, 'work/swapped'));
		const places = { home: join(root, 'home'), temp: [join(root, 'tmp')] };
		const r = await resolveWriteLimit({ rules: [{ path: join(root, 'work'), write: true }, { path: join(root, 'work/swapped'), write: true }] }, undefined, places);
		assert.deepStrictEqual(r.rules, [{ path: join(root, 'work'), write: true }]);
		// a link of the user's own, where the AI cannot write
		fs.symlinkSync(join(root, 'outside'), join(root, 'mine'));
		assert.deepStrictEqual((await resolveWriteLimit({ rules: [{ path: join(root, 'mine'), write: true }] }, undefined, places)).rules, [{ path: join(root, 'outside'), write: true }]);
	});

	test('an allowed place is exactly that place; Git hooks only when named', async () => {
		const r = await sh(`echo x > '${root}/outside/new.txt'; echo x > '${root}/outside/other.txt'; echo x > .git/hooks/h`, { ...limit, places: [join(root, 'outside/new.txt'), join(root, 'work/.git/hooks')] });
		assert.deepStrictEqual([fs.existsSync(join(root, 'outside/new.txt')), fs.existsSync(join(root, 'outside/other.txt')), fs.existsSync(join(root, 'work/.git/hooks/h'))], [true, false, true]);
		assert.deepStrictEqual(blockedPaths(r), [join(root, 'outside/other.txt')]);
	});

	test('git component route: the same limit', async () => {
		const main = join(root, 'outside');
		git(main, 'init', '-q');
		const r = await service.exec('g', ['commit', '--allow-empty', '-m', 'x'], { cwd: main, env, limit });
		assert.ok(r.exitCode !== 0 && r.blocked?.some(b => b.path?.startsWith(join(main, '.git/'))));
	});

	test('fails closed: when the limit cannot be put on, nothing runs', async () => {
		const broken = new LimitedPrograms(() => { }, { home: join(root, 'home'), temp: [join(root, 'tmp')] }, '/usr/bin/false');
		const s = new LocalGitService(new NullLogService(), undefined, broken);
		const r = await s.execShell('x', { shell: 'zsh', script: 'echo ran > ran.txt', cwd: join(root, 'work'), limit });
		assert.ok(r.limitFailed);
		assert.deepStrictEqual([r.exitCode, fs.existsSync(join(root, 'work/ran.txt'))], [-1, false]);
		const bad = await service.execShell('y', { shell: 'zsh', script: 'echo ran > ran.txt', cwd: join(root, 'work'), limit: { rules: [{ path: '/a\nb', write: true }] } });
		assert.ok(bad.limitFailed && !fs.existsSync(join(root, 'work/ran.txt')));
		broken.dispose();
	});

	test('stop and time limit still work', async () => {
		const started = Date.now();
		const p = service.execShell('stop', { shell: 'zsh', script: 'sleep 30; echo never', cwd: join(root, 'work'), limit });
		setTimeout(() => service.cancel('stop'), 400);
		const r = await p;
		assert.ok(r.cancelled && Date.now() - started < 8000);
		const t = await service.execShell('t', { shell: 'zsh', script: 'sleep 30', cwd: join(root, 'work'), limit, timeoutMs: 300 });
		assert.ok(t.timedOut);
	});
});
