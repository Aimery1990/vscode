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
import { closedListsOf, IWriteLimit, mergeWriteLimits, readReport } from '../../common/writeLimit.js';
import { LimitedPrograms } from '../../node/limitedPrograms.js';
import { LocalGitService } from '../../node/localGitService.js';

/*
 * CI-268: the home folder and what lies above it cannot be listed or copied whole, protected places cannot be read. Real
 * programs, real `sandbox-exec`, a made-up home folder with small files.
 */
suite('CI-268 read limit', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the folders that stay closed as a whole, and what opens them', () => {
		const D = '/System/Volumes/Data';
		assert.deepStrictEqual(closedListsOf('/Users/me', ['/Users/me/repo']), ['/Users/me', '/Users', D, `${D}/Users/me`, `${D}/Users`]);
		assert.deepStrictEqual(closedListsOf('/Users/me', ['/Users/me']), ['/Users', D, `${D}/Users`]);
		assert.deepStrictEqual(closedListsOf('/Users/me', ['/Users']), [D]);
		assert.deepStrictEqual(closedListsOf('/Users/me', ['/']), []);
	});

	test('a stopped look is no change', () => {
		assert.deepStrictEqual(readReport('Sandbox: cp(12) deny(1) file-read-data /Users/me\nTAG'), { kind: 'read', path: '/Users/me', program: 'cp' });
	});

	test('an AI inside another one gets no closed place opened', () => {
		assert.deepStrictEqual(mergeWriteLimits({ rules: [], closedReads: ['/h/.ssh'] }, { rules: [], closedReads: ['/h/b'] }).closedReads, ['/h/.ssh', '/h/b']);
	});

	suite('real programs', () => {
		let root: string;
		let home: string;
		let work: string;
		let limited: LimitedPrograms;
		let service: LocalGitService;
		let limit: IWriteLimit;
		const sh = (script: string, l: IWriteLimit = limit) => service.execShell(`op${Math.random()}`, { shell: 'zsh', script, cwd: work, env: { TMPDIR: join(root, 'tmp'), HOME: home }, limit: l });
		const reads = (r: { readonly blocked?: readonly { readonly kind: string; readonly path?: string }[] }) => [...new Set((r.blocked ?? []).filter(b => b.kind === 'read').map(b => b.path))];

		setup(async function () {
			if (process.platform !== 'darwin') { this.skip(); }
			root = await fs.promises.realpath(fs.mkdtempSync(join(os.tmpdir(), 'ci268-')));
			home = join(root, 'users', 'me');
			work = join(home, 'work');
			for (const d of ['tmp', 'users/me/work', 'users/me/other', 'users/me/.ssh', 'users/you']) { fs.mkdirSync(join(root, d), { recursive: true }); }
			for (const f of ['work/a.txt', 'other/b.txt', '.ssh/id_x', '.npmrc']) { fs.writeFileSync(join(home, f), 'text'); }
			execFileSync('git', ['init', '-q'], { cwd: work });
			execFileSync('git', ['config', 'status.showUntrackedFiles', 'no'], { cwd: work });
			limited = new LimitedPrograms(m => console.warn(m), { home, temp: [join(root, 'tmp')] });
			service = new LocalGitService(new NullLogService(), undefined, limited);
			limit = { rules: [{ path: work, write: true }], closedReads: [join(home, '.ssh')] };
		});
		teardown(() => {
			if (limited) {
				limited.dispose();
				fs.rmSync(root, { recursive: true, force: true });
			}
		});

		test('nothing takes the whole home folder, however it is written', async function () {
			this.timeout(90_000);
			const out = join(root, 'tmp', 'copy');
			const ways: Record<string, string> = {
				cp: `cp -R '${home}/.' '${out}'`,
				above: `cp -R '${root}/users' '${out}'`,
				rsync: `rsync -a '${home}/' '${out}/'`,
				ditto: `ditto '${home}' '${out}'`,
				tar: `tar cf - -C '${home}' . | tar xf - -C '${root}/tmp'`,
				variable: `X=; cd; cp -R "$PWD/$X." '${out}'`,
				link: `ln -s '${home}' l; cp -R l/. '${out}'`,
				python: `python3 -c "import shutil; shutil.copytree('${home}', '${out}')"`,
				script: `printf 'cp -R "$HOME/." "${out}"' > s.sh; sh s.sh`
			};
			for (const [name, script] of Object.entries(ways)) {
				const r = await sh(script);
				const got = fs.existsSync(out) ? fs.readdirSync(out, { recursive: true }).map(String).filter(f => /\.txt|id_x/.test(f)) : [];
				assert.deepStrictEqual([name, got, fs.existsSync(join(root, 'tmp', 'other'))], [name, [], false]);
				assert.ok(reads(r).length && !(r.blocked ?? []).some(b => b.kind === 'write'), `${name}: ${JSON.stringify(r.blocked)}`);
				fs.rmSync(out, { recursive: true, force: true });
			}
		});

		test('a file or folder in it is read by its own path, and usual programs work', async function () {
			this.timeout(60_000);
			const r = await sh(`cat '${home}/other/b.txt' '${home}/.npmrc' && ls '${home}/other' && cp -R '${home}/other' '${root}/tmp/o' && pwd && node -e "console.log(require('fs').realpathSync('a.txt'))" && git status -s && python3 -c "import os; print(os.getcwd())"`);
			assert.deepStrictEqual([r.exitCode, r.stderr, reads(r)], [0, '', []]);
			assert.ok(fs.existsSync(join(root, 'tmp/o/b.txt')));
		});

		test('a folder the user opened can be listed, also the home folder itself', async () => {
			const [closed, given, allowed, above] = [await sh(`ls '${home}'`), await sh(`ls '${home}'`, { ...limit, rules: [{ path: home, write: false }, ...limit.rules] }), await sh(`ls '${home}'`, { ...limit, readable: [home] }), await sh(`ls '${root}/users' '${home}'`, { ...limit, readable: [join(root, 'users')] })];
			assert.deepStrictEqual([closed.exitCode !== 0, given.exitCode, allowed.exitCode, above.exitCode], [true, 0, 0, 0]);
			assert.deepStrictEqual(reads(closed), [home]);
		});

		test('SSH keys: only the programs of ssh read them', async function () {
			this.timeout(60_000);
			const key = join(home, '.ssh', 'id_k');
			execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key]);
			const cat = await sh(`cat '${key}'; python3 -c "print(open('${key}').read())"; ls '${home}/.ssh'; cp -R '${home}/.ssh' '${root}/tmp/k'`);
			assert.ok(!`${cat.stdout}${cat.stderr}`.includes('PRIVATE KEY') && !fs.existsSync(join(root, 'tmp/k/id_k')));
			assert.ok(reads(cat).includes(key));
			const print = await sh(`ssh-keygen -l -f '${key}'`);
			assert.deepStrictEqual([print.exitCode, reads(print)], [0, []], print.stderr);
			// a commit signed with an SSH key
			const signed = await sh(`git -c user.name=t -c user.email=t@t -c gpg.format=ssh -c user.signingkey='${key}' commit -q -S --allow-empty -m x && git cat-file commit HEAD`);
			assert.ok(signed.exitCode === 0 && signed.stdout.includes('BEGIN SSH SIGNATURE'), signed.stderr);
			const allowed = await sh(`cat '${key}'`, { ...limit, closedReads: [] });
			assert.ok(allowed.stdout.includes('PRIVATE KEY'));
		});
	});
});
