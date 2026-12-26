/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IBlockedAction, IWriteLimit } from '../../../../../platform/git/common/writeLimit.js';
import { AiRunLimit } from '../../browser/aiRunLimit.js';
import { ILimitedResult } from '../../common/aiRunLimit.js';
import { gitRecordsOf, gitWords } from '../../common/gitRecords.js';
import { IPermissionAnswer, IPermissionRequest } from '../../common/permissionRequest.js';
import { placeLine, plainRequest } from '../../common/plainRequest.js';

/*
 * CI-281 (ANYAG-1115): a git command stopped at the records of a repository outside the folders: said in everyday words,
 * only those records are opened, only once; and what the AI and the user hear of a lock git left.
 */
suite('CI-281 git records of a repository outside the folders', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const git = (path: string): IBlockedAction => ({ kind: 'write', path, program: 'git' });
	const ok: ILimitedResult = { exitCode: 0, stdout: '', stderr: '' };
	const stopped = (paths: readonly (string | IBlockedAction)[], more: Partial<ILimitedResult> = {}): ILimitedResult => ({ exitCode: 128, stdout: '', stderr: 'fatal: Operation not permitted', blocked: paths.map(p => typeof p === 'string' ? git(p) : p), ...more });
	const repos = ['/u/me/main/.git', '/u/me/main/.git/modules/lib'];
	const exists = new Set(repos.flatMap(r => [`${r}/HEAD`, `${r}/objects`]));

	function limitOf(answers: (IPermissionAnswer['answer'])[], o: { protectedAt?: string } = {}) {
		const asked: IPermissionRequest[] = [];
		const stored: IPermissionRequest[] = [];
		const limit = new AiRunLimit({
			asker: 'card', key: 'k', who: 'AI Agent "Builder"', folders: () => ({ allowed: ['/u/me/app'] }), memory: { always: [], denied: [] },
			ask: async r => { asked.push(r); return { answer: answers.shift() ?? 'deny' }; }, persist: async r => { stored.push(r); }
		}, {
			home: '/u/me', ignoreCase: true, enforced: true, never: [],
			realpath: async p => /\/(HEAD|objects)$/.test(p) ? (exists.has(p) ? p : undefined) : p, suggestFolder: async f => /^\/u\/me\/[^/]+/.exec(f)?.[0] ?? f,
			protectedHit: async p => o.protectedAt && p.startsWith(o.protectedAt) ? { entry: 'e', path: p, access: 'change' as const } : undefined, confirm: async () => true
		});
		return { limit, asked, stored };
	}
	const run = { action: 'Run the command: git add a && git commit -m x', text: 'git add a && git commit -m x', cwd: '/u/me/app' };
	/** Stopped at `paths` the first time, then fine. */
	const twice = (first: ILimitedResult, limits: (IWriteLimit | undefined)[] = []) => async (l: IWriteLimit | undefined) => { limits.push(l); return limits.length === 1 ? first : ok; };

	test('everyday words, the repository, no internal files, no Always allow; only its records are opened', async () => {
		const { limit, asked, stored } = limitOf(['once']);
		const limits: (IWriteLimit | undefined)[] = [];
		const inside = ['/u/me/main/.git/modules/lib/objects/a3/tmp_obj_x', '/u/me/main/.git/modules/lib/index', '/u/me/main/.git/modules/lib/index.lock'];
		const end = await limit.run(run, twice(stopped(inside), limits));
		assert.strictEqual(end.result.exitCode, 0);
		assert.strictEqual(asked.length, 1);
		const [r, p] = [asked[0], plainRequest(asked[0])];
		assert.deepStrictEqual([r.kind, r.alwaysLabel, stored.length], ['once', '', 0]);
		assert.strictEqual(p.title, 'Wants to save code changes (git commit) in the part "lib" (a submodule) of the repository /u/me/main');
		assert.ok(![r.sentence, p.title, ...p.does, ...p.places.map(placeLine), p.covers].some(t => /tmp_obj|index/.test(t)), 'git\'s own files are not named');
		assert.ok(p.details.some(d => d.label === 'The files git wanted to change' && d.text === inside.join('\n')));
		// the rule of a folder, not a "place": hooks and settings in it stay closed (writeLimitProfile)
		assert.deepStrictEqual([limits[1]?.rules.filter(x => !limits[0]?.rules.some(y => y.path === x.path)), limits[1]?.places], [[{ path: '/u/me/main/.git/modules/lib', write: true }], undefined]);
	});

	test('no: said in the same words, and not asked again in this run', async () => {
		const { limit, asked } = limitOf(['deny']);
		const first = await limit.run(run, async () => stopped(['/u/me/main/.git/index.lock']));
		const again = await limit.run(run, async () => stopped(['/u/me/main/.git/objects/b1/tmp_obj_y']));
		assert.strictEqual(asked.length, 1);
		for (const e of [first, again]) {
			assert.match(e.note!, /wanted to save code changes \(git commit\) in the repository \/u\/me\/main, and that is outside/);
			assert.ok(!/tmp_obj|index\.lock/.test(e.note!));
		}
	});

	test('hooks and settings in those records are asked for by themselves, exactly; a protected place first', async () => {
		const { limit, asked } = limitOf(['once', 'once']);
		const limits: (IWriteLimit | undefined)[] = [];
		await limit.run({ ...run, text: 'git config a.b c' }, twice(stopped(['/u/me/main/.git/config.lock']), limits));
		assert.deepStrictEqual([asked.map(r => [r.heading, r.kind]), limits[1]?.places], [[['Git hooks and settings', 'once']], ['/u/me/main/.git/config', '/u/me/main/.git/config.lock']]);
		const secret = limitOf(['deny'], { protectedAt: '/u/me/main' });
		await secret.limit.run(run, async () => stopped(['/u/me/main/.git/index.lock']));
		assert.deepStrictEqual(secret.asked.map(r => r.kind), ['protected']);
	});

	test('another program that writes there, and files of the project, are asked for as before', async () => {
		const other = limitOf(['once']);
		await other.limit.run({ ...run, text: 'node x.js' }, twice(stopped([{ kind: 'write', path: '/u/me/main/.git/index', program: 'node' }])));
		assert.deepStrictEqual(other.asked.map(r => [r.kind, r.missing]), [['folder', '/u/me/main']]);
		const pull = limitOf(['once', 'once']);
		await pull.limit.run({ ...run, text: 'git pull' }, twice(stopped(['/u/me/main/.git/index.lock', '/u/me/main/a.txt'])));
		assert.deepStrictEqual(pull.asked.map(r => [r.kind, r.limit?.what]), [['once', 'records'], ['folder', 'files']]);
	});

	test('a lock git left: removed or still there, the AI and the user hear it', async () => {
		const lock = '/u/me/app/.git/index.lock';
		const gone = limitOf(['deny']);
		const a = await gone.limit.run(run, async () => stopped([{ kind: 'write', path: '/u/me/other/x', program: 'sh' }], { gitLocks: [{ path: lock, removed: true }] }));
		assert.match(a.note!, /AnyAgent removed that file, because this command had made it/);
		assert.ok(plainRequest(gone.asked[0]).does.some(d => d.includes('AnyAgent removed that file')));
		const left = limitOf(['once']);
		let n = 0;
		const b = await left.limit.run(run, async () => n++ ? { exitCode: 128, stdout: '', stderr: 'fatal: Unable to create index.lock: File exists.' } : stopped([{ kind: 'write', path: '/u/me/other/x', program: 'sh' }], { gitLocks: [{ path: lock, removed: false }] }));
		assert.match(b.note!, /still there: \/u\/me\/app\/\.git\/index\.lock\. AnyAgent did not delete it, because it is not certain/);
		assert.ok(plainRequest(left.asked[0]).does.some(d => d.includes('AnyAgent did not delete it')));
		// it went well in the end: nothing about a lock
		const fine = limitOf(['once']);
		const c = await fine.limit.run(run, twice(stopped([{ kind: 'write', path: '/u/me/other/x', program: 'sh' }], { gitLocks: [{ path: lock, removed: false }] })));
		assert.ok(!/lock/.test(c.note ?? ''));
	});

	test('words and records', async () => {
		assert.deepStrictEqual(['git add . && git commit -m x', 'git -C /r status; git stash', 'git frobnicate', 'python3 x.py'].map(gitWords),
			['save code changes (git commit)', 'put changes aside (git stash)', 'change the git records (git frobnicate)', 'change the git records']);
		const is = async (p: string) => exists.has(p);
		assert.deepStrictEqual([
			(await gitRecordsOf('/u/me/main/.git/worktrees/t/index.lock', is))?.folder, (await gitRecordsOf('/u/me/main/.git/modules/lib/worktrees/t/index.lock', is))?.folder,
			await gitRecordsOf('/u/me/new/.git/HEAD.lock', is), await gitRecordsOf('/u/me/main/a.txt', is)
		], ['/u/me/main/.git', '/u/me/main/.git/modules/lib', undefined, undefined]);
	});
});
