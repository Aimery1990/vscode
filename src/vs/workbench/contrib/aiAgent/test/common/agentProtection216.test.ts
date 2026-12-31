/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import {
	activeGrants, builtInNameGlobs, builtInProtectedOf, isNeverReadableBuiltIn, EMPTY_PROTECTION_STATE, entryApplies, grantUntil, hashIndex, IProtectionState, isInsideLocation, LocationHasher, matchProtectedHash,
	normalizeLocation, pathFlavor, projectGrantFor, projectOfPath, projectsNamed, protectedGrantFor, readProtectionState, selfAndParents, withGrant, withoutExpired, withoutGrant, withoutProject
} from '../../common/agentProtection.js';
import { afterWrongPin, hashPin, isValidPin, newPinProblem, NO_TRIES, PIN_LOCK_MS, pinTryState, pinWaitText, readPinHash, verifyPinHash, waitAfterFails } from '../../common/identityPin.js';
import { ICodingToolContext, isNeverReadablePath, resolveAllowedPath } from '../../common/codingTools.js';
import { posix } from '../../../../../base/common/path.js';

/*
 * CI-216 (ANYAG-0927): protected locations (normalised paths, salted hashes of the path and its parents, built-in
 * ones), grants per project with their scope and end, cleanup when a project is removed, and the PIN (slow salted hash,
 * wrong tries, lock).
 */
suite('CI-216 protected locations, grants and the PIN', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const mac = pathFlavor('mac', '/Users/u');
	const linux = pathFlavor('linux', '/home/u');
	const win = pathFlavor('windows', 'C:\\Users\\u');
	const key = new Uint8Array(32).map((_, i) => i + 1);

	test('normalised paths: ~, .., quotes, file://, trailing slashes, case on macOS and Windows, relative from a base', () => {
		assert.strictEqual(normalizeLocation('~/Secret/Plans/', mac), '/users/u/secret/plans');
		assert.strictEqual(normalizeLocation('~/Secret/Plans/', linux), '/home/u/Secret/Plans');
		assert.strictEqual(normalizeLocation('"/a/b/../c/./d"', linux), '/a/c/d');
		assert.strictEqual(normalizeLocation('file:///a/b%20c', linux), '/a/b c');
		assert.strictEqual(normalizeLocation('$HOME/x', linux), '/home/u/x');
		assert.strictEqual(normalizeLocation('rel/x', linux), undefined, 'a relative path needs a base');
		assert.strictEqual(normalizeLocation('rel/x', linux, '/p'), '/p/rel/x');
		assert.strictEqual(normalizeLocation('/', linux), '/');
		assert.strictEqual(normalizeLocation('c:/Users/U/Docs\\', win), 'c:\\users\\u\\docs');
		assert.strictEqual(normalizeLocation('~\\x', win), 'c:\\users\\u\\x');
		assert.strictEqual(normalizeLocation('', linux), undefined);
	});

	test('a path and its parents (the hashes of all of them are compared)', () => {
		assert.deepStrictEqual(selfAndParents('/a/b/c', linux), ['/a/b/c', '/a/b', '/a', '/']);
		assert.deepStrictEqual(selfAndParents('/', linux), ['/']);
		assert.deepStrictEqual(selfAndParents('c:\\a\\b', win), ['c:\\a\\b', 'c:\\a', 'c:\\']);
		assert.ok(isInsideLocation('/a/b/c', '/a/b', linux));
		assert.ok(!isInsideLocation('/a/bc', '/a/b', linux), 'a name that only starts the same is not inside');
		assert.ok(isInsideLocation('/a/b', '/a/b', linux));
	});

	test('matching by salted hash: the path itself or any parent; case on macOS; another key never matches', async () => {
		const hasher = new LocationHasher(key);
		const entry = normalizeLocation('~/Proj/Private', mac)!;
		const hashes = new Map([[await hasher.hash(entry), 'e1']]);
		assert.notStrictEqual(await hasher.hash(entry), entry, 'never the plain path');
		assert.match(await hasher.hash(entry), /^[0-9a-f]{64}$/);
		assert.deepStrictEqual(await matchProtectedHash(normalizeLocation('/Users/u/proj/PRIVATE/notes/a.txt', mac)!, mac, hashes, hasher), { entry: 'e1', at: entry });
		assert.deepStrictEqual(await matchProtectedHash(normalizeLocation('/Users/u/Proj/Private', mac)!, mac, hashes, hasher), { entry: 'e1', at: entry });
		assert.strictEqual(await matchProtectedHash(normalizeLocation('/Users/u/Proj/Public/a', mac)!, mac, hashes, hasher), undefined);
		assert.strictEqual(await matchProtectedHash(normalizeLocation('/Users/u/Proj', mac)!, mac, hashes, hasher), undefined, 'a parent of the entry is not protected itself');
		const other = new LocationHasher(new Uint8Array(32).fill(9));
		assert.strictEqual(await matchProtectedHash(entry, mac, hashes, other), undefined, 'the hashes need this installation\'s key');
		// Linux is case-sensitive
		const lin = new Map([[await hasher.hash('/home/u/Private'), 'e2']]);
		assert.strictEqual(await matchProtectedHash('/home/u/private/x', linux, lin, hasher), undefined);
		assert.ok(await matchProtectedHash('/home/u/Private/x', linux, lin, hasher));
	});

	test('a symlink: the entry keeps the hash of its real path too, so the real target matches', async () => {
		const hasher = new LocationHasher(key);
		// the user protected /p/link, which is a link to /data/real
		const hashes = new Map([[await hasher.hash('/p/link'), 'e1'], [await hasher.hash('/data/real'), 'e1']]);
		assert.ok(await matchProtectedHash('/data/real/file.txt', linux, hashes, hasher), 'the tools resolve links first: the real path matches');
		// and the tools' guard: a protected hit answers with exactly the words of a path outside the folders
		const exists = new Set(['/p', '/p/a.txt', '/data', '/data/real', '/data/real/file.txt', '/q', '/q/b.txt']);
		const realpath = async (x: string) => x === '/p/link' ? '/data/real' : x.startsWith('/p/link/') ? `/data/real/${x.slice(8)}` : exists.has(x) ? x : undefined;
		const base: ICodingToolContext = { allowedFolders: ['/p'], permissions: ['files.read'], who: 'this AI Agent', whereToAdd: 'w' };
		const ctx: ICodingToolContext = { ...base, protectedCheck: async real => (await matchProtectedHash(real, linux, hashes, hasher)) ? { entry: 'e1', path: real } : undefined };
		const hit = await resolveAllowedPath(posix, ctx, '/p/link/file.txt', realpath);
		const out = await resolveAllowedPath(posix, base, '/q/b.txt', realpath);
		const h = hit as { error?: string; protectedHit?: { entry: string } };
		assert.ok(h.protectedHit?.entry === 'e1');
		assert.ok(typeof h.error === 'string' && typeof (out as { error?: string }).error === 'string');
		assert.strictEqual((hit as { error: string }).error, 'Refused: "/p/link/file.txt" is outside the folders this AI Agent may use ("/p").');
		assert.strictEqual((out as { error: string }).error, 'Refused: "/q/b.txt" is outside the folders this AI Agent may use ("/p").');
		assert.ok(!/protect|blacklist/i.test(JSON.stringify((hit as { refusal?: unknown }).refusal)), 'the refusal the model reads says nothing about protection');
		assert.strictEqual((await resolveAllowedPath(posix, ctx, '/p/a.txt', realpath) as { error?: string }).error, undefined, 'other paths are not touched');
	});

	test('built-in locations (CI-217: .ssh, .env, keys, credentials and cloud keys ask with the PIN; only the keychain never)', () => {
		const id = (p: string, f = mac) => builtInProtectedOf(normalizeLocation(p, f)!, f)?.id;
		assert.strictEqual(id('~/.anyagent/memory/x.md'), 'builtin:anyagent');
		// CI-210: the installed skills are no secret, but the user is asked before they are read; the way there is no way out
		const skills = (path: string, forAccess: boolean) => builtInProtectedOf(normalizeLocation(path, mac)!, mac, forAccess)?.id;
		assert.deepStrictEqual([skills('~/.anyagent/skills/pdf/SKILL.md', true), skills('~/.anyagent/skills/pdf/SKILL.md', false), skills('~/.anyagent/skills/../memory/x', false), skills('~/.anyagent/skills2/x', false)], ['builtin:anyagent', undefined, 'builtin:anyagent', 'builtin:anyagent']);
		assert.strictEqual(id('~/Library/Application Support/Google/Chrome/Default/Cookies'), 'builtin:browser');
		assert.strictEqual(id('~/.mozilla/firefox/x', linux), 'builtin:browser');
		assert.strictEqual(id('~/repos/app/src'), undefined);
		assert.strictEqual(id('~/.ssh/config'), 'builtin:ssh');
		assert.strictEqual(id('/repos/app/deploy/.ssh/known_hosts'), 'builtin:ssh', 'a .ssh folder anywhere');
		assert.strictEqual(id('/repos/app/.env'), 'builtin:env');
		assert.strictEqual(id('/repos/app/.env.production'), 'builtin:env');
		assert.strictEqual(id('/repos/app/.environment.ts'), undefined);
		assert.strictEqual(id('/repos/app/certs/server.pem'), 'builtin:keys');
		assert.strictEqual(id('/home/u/id_ed25519.pub', linux), 'builtin:keys');
		assert.strictEqual(id('/repos/app/.npmrc'), 'builtin:credentials');
		assert.strictEqual(id('~/.aws/credentials'), 'builtin:credentials', 'the file name rule comes first; both ask');
		assert.strictEqual(id('~/.kube/config'), 'builtin:cloud');
		assert.strictEqual(id('~/.config/gcloud/x.json'), 'builtin:cloud');
		assert.strictEqual(id('~/Library/Keychains/login.keychain-db'), undefined, 'the keychain is never readable (no request)');
		assert.ok(isNeverReadableBuiltIn(normalizeLocation('~/Library/Keychains/login.keychain-db', mac)!, mac));
		assert.ok(isNeverReadablePath('/Users/u/Library/Keychains/login.keychain-db') && isNeverReadablePath('/Users/u/.anyagent/accounts/a/x') && !isNeverReadablePath('/r/.env') && !isNeverReadablePath('/Users/u/.ssh/id_rsa'));
		assert.ok(builtInNameGlobs(['builtin:env']).includes('**/.env') && !builtInNameGlobs(['builtin:env']).includes('**/*.pem'));
	});

	test('project grants: scope is the project and the folders inside it; shared by every AI; revoke', () => {
		let s: IProtectionState = EMPTY_PROTECTION_STATE;
		s = withGrant(s, { id: 'g1', type: 'project', project: '/repos/app', what: 'change', at: 1 });
		assert.ok(projectGrantFor(s, '/repos/app', 'change', linux));
		assert.ok(projectGrantFor(s, '/repos/app/packages/web', 'change', linux), 'a folder inside the project');
		assert.strictEqual(projectGrantFor(s, '/repos/other', 'change', linux), undefined, 'another project asks again');
		assert.strictEqual(projectGrantFor(s, '/repos/app', 'risk:push', linux), undefined, 'git push is its own grant');
		s = withGrant(s, { id: 'g2', type: 'project', project: '/repos/app', what: 'change', at: 2 });
		assert.strictEqual(s.grants.length, 1, 'the same grant again replaces it');
		s = withoutGrant(s, 'g2');
		assert.strictEqual(projectGrantFor(s, '/repos/app', 'change', linux), undefined);
		assert.strictEqual(projectOfPath('/repos/app/src/a.ts', ['/repos/other', '/repos/app', '/repos/app/src'], linux), '/repos/app/src', 'the closest allowed folder');
		assert.strictEqual(projectOfPath('/elsewhere/a', ['/repos/app'], linux), '/repos/app', 'outside: the run\'s first folder');
	});

	test('grants on protected locations: 15 minutes / 1 hour / today end on time; always is per project', () => {
		const now = new Date(2026, 11, 21, 15, 0, 0).getTime();
		assert.strictEqual(grantUntil('15m', now), now + 15 * 60_000);
		assert.strictEqual(grantUntil('1h', now), now + 3_600_000);
		assert.strictEqual(grantUntil('today', now), new Date(2026, 11, 22, 0, 0, 0).getTime());
		assert.strictEqual(grantUntil('project', now), undefined);
		let s: IProtectionState = EMPTY_PROTECTION_STATE;
		s = withGrant(s, { id: 'p1', type: 'protected', entry: 'e1', project: '/repos/app', length: '15m', until: grantUntil('15m', now), at: now });
		s = withGrant(s, { id: 'p2', type: 'protected', entry: 'e2', project: '/repos/app', length: 'project', at: now });
		assert.ok(protectedGrantFor(s, 'e1', '/repos/app', now + 14 * 60_000, linux));
		assert.strictEqual(protectedGrantFor(s, 'e1', '/repos/app', now + 15 * 60_000, linux), undefined, 'ended');
		assert.strictEqual(protectedGrantFor(s, 'e1', '/repos/other', now, linux), undefined, 'only in the project it was allowed in');
		assert.ok(protectedGrantFor(s, 'e2', '/repos/app', now + 1e10, linux), 'always in this project');
		assert.deepStrictEqual(activeGrants(s, now + 16 * 60_000).map(g => g.id), ['p2']);
		assert.deepStrictEqual(withoutExpired(s, now + 16 * 60_000).grants.map(g => g.id), ['p2']);
	});

	test('per-project entries apply in their project only; entries for all projects everywhere', () => {
		const one = { id: 'e1', hashes: ['h'], project: '/repos/app', at: 0 };
		const all = { id: 'e2', hashes: ['h2'], at: 0 };
		assert.ok(entryApplies(one, '/repos/app/x', ['/somewhere'], linux));
		assert.ok(entryApplies(one, '/data/x', ['/repos/app'], linux), 'the run works in that project');
		assert.ok(!entryApplies(one, '/data/x', ['/repos/other'], linux));
		assert.ok(entryApplies(all, '/data/x', [], linux));
	});

	test('cleanup: removing a project (or a workspace that holds it) removes its entries and grants only', () => {
		const s: IProtectionState = {
			v: 1,
			entries: [{ id: 'e1', hashes: ['a'], project: '/ws/app', at: 0 }, { id: 'e2', hashes: ['b'], at: 0 }, { id: 'e3', hashes: ['c'], project: '/other', at: 0 }],
			grants: [
				{ id: 'g1', type: 'project', project: '/ws/app', what: 'change', at: 0 },
				{ id: 'g2', type: 'protected', entry: 'e2', project: '/ws/app/sub', length: 'project', at: 0 },
				{ id: 'g3', type: 'project', project: '/other', what: 'risk:push', at: 0 },
				{ id: 'g4', type: 'protected', entry: 'e3', project: '/other', length: 'project', at: 0 }
			]
		};
		assert.deepStrictEqual(projectsNamed(s).sort(), ['/other', '/ws/app', '/ws/app/sub']);
		const r = withoutProject(s, '/ws', linux);
		assert.deepStrictEqual(r.removedEntries, ['e1']);
		assert.strictEqual(r.removedGrants, 2);
		assert.deepStrictEqual(r.state.entries.map(e => e.id), ['e2', 'e3'], 'entries for all projects stay');
		assert.deepStrictEqual(r.state.grants.map(g => g.id), ['g3', 'g4']);
		assert.deepStrictEqual(withoutProject(s, '/nothing', linux).removedGrants, 0);
		// stored and read back; anything broken is the empty state
		assert.deepStrictEqual(readProtectionState(JSON.stringify(s)), s);
		assert.deepStrictEqual(readProtectionState('{"v":2}'), EMPTY_PROTECTION_STATE);
		assert.deepStrictEqual(readProtectionState('not json'), EMPTY_PROTECTION_STATE);
		assert.deepStrictEqual([...hashIndex(s).entries()], [['a', 'e1'], ['b', 'e2'], ['c', 'e3']]);
	});

	test('PIN: 6 digits only, not too easy; stored as a slow salted hash with the installation key; verify', async () => {
		assert.ok(isValidPin('482913'));
		assert.ok(!isValidPin('48291') && !isValidPin('4829134') && !isValidPin('48a913'));
		assert.match(newPinProblem('111111', '111111'), /harder to guess/);
		assert.match(newPinProblem('123456', '123456'), /harder to guess/);
		assert.match(newPinProblem('482913', '482914'), /not the same/);
		assert.strictEqual(newPinProblem('482913', '482913'), '');
		const stored = await hashPin('482913', key, 2000);
		assert.strictEqual(stored.alg, 'pbkdf2-sha256');
		assert.ok(!JSON.stringify(stored).includes('482913'), 'the PIN is never stored');
		assert.match(stored.salt, /^[0-9a-f]{32}$/);
		assert.ok(await verifyPinHash('482913', stored, key));
		assert.ok(!await verifyPinHash('482914', stored, key));
		assert.ok(!await verifyPinHash('482913', stored, new Uint8Array(32)), 'another installation key does not verify');
		const again = await hashPin('482913', key, 2000);
		assert.notStrictEqual(again.hash, stored.hash, 'a new salt every time');
		assert.deepStrictEqual(readPinHash(JSON.stringify(stored)), stored);
		assert.strictEqual(readPinHash('{"v":1,"alg":"md5"}'), undefined);
	});

	test('PIN: the default is 600,000 PBKDF2 iterations', async () => {
		const stored = await hashPin('482913', key);
		assert.strictEqual(stored.iter, 600_000);
		assert.ok(await verifyPinHash('482913', stored, key));
	});

	test('wrong PINs: longer waits, then a 5-minute lock after 5; the lock ends', () => {
		assert.deepStrictEqual([1, 2, 3, 4].map(waitAfterFails), [0, 1000, 2000, 4000]);
		let t = NO_TRIES;
		let now = 1_000_000;
		for (let i = 1; i <= 4; i++) {
			t = afterWrongPin(t, now);
			const st = pinTryState(t, now);
			assert.strictEqual(st.locked, false, `try ${i}`);
			assert.strictEqual(st.triesLeft, 5 - i);
			now += waitAfterFails(i);
			assert.strictEqual(pinTryState(t, now).waitMs, 0, 'the wait is over');
		}
		assert.match(pinWaitText(pinTryState(afterWrongPin(afterWrongPin(NO_TRIES, 0), 0), 10)), /Wait 1 second/);
		t = afterWrongPin(t, now);
		const locked = pinTryState(t, now);
		assert.strictEqual(locked.locked, true);
		assert.match(pinWaitText(locked), /Too many wrong PINs\. Try again in 5 minutes\./);
		assert.strictEqual(pinTryState(t, now + PIN_LOCK_MS - 1).locked, true);
		const after = pinTryState(t, now + PIN_LOCK_MS);
		assert.deepStrictEqual([after.locked, after.triesLeft], [false, 5], 'after the lock: 5 tries again');
		assert.strictEqual(afterWrongPin(t, now + PIN_LOCK_MS).fails, 1);
	});
});
