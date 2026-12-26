/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { blockedPathsInOutput, mayWrite, mergeWriteLimits, readLockReport, readReport, runsLater, tagOfReport, withAllowedFolders, writeLimitProfile } from '../../common/writeLimit.js';

suite('CI-276 write limit (pure parts)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the innermost folder counts', () => {
		const rules = [{ path: '/a', write: true }, { path: '/a/ro/', write: false }, { path: '/a/ro/out', write: true }];
		assert.deepStrictEqual(['/a', '/a/x', '/a/ro', '/a/ro/x', '/a/ro/out/x', '/ab', '/b'].map(p => mayWrite(rules, p)), [true, true, false, false, true, false, false]);
	});

	test('an AI inside another one never gets more than its caller', () => {
		const merged = mergeWriteLimits(
			{ rules: [{ path: '/a', write: true }, { path: '/a/ro', write: false }], never: ['/own'] },
			{ rules: [{ path: '/', write: true }, { path: '/a/ro/deep', write: true }, { path: '/a/no', write: false }], never: ['/own2'], places: ['/p'] });
		assert.deepStrictEqual(['/a/x', '/a/ro/x', '/a/ro/deep/x', '/a/no/x', '/b'].map(p => mayWrite(merged.rules, p)), [true, false, false, false, false]);
		assert.deepStrictEqual([merged.never, merged.places], [['/own', '/own2'], ['/p']]);
	});

	test('a folder the user allowed replaces its Read only', () => {
		const l = withAllowedFolders({ rules: [{ path: '/a/', write: false }] }, ['/a', '/b']);
		assert.deepStrictEqual(['/a/x', '/b/x', '/c'].map(p => mayWrite(l.rules, p)), [true, true, false]);
	});

	test('profile: deny first, never last, odd paths quoted or refused', () => {
		const empty = { temp: [], caches: [], rules: [], gitAllow: [], gitDeny: [], places: [], own: [], never: [] };
		const p = writeLimitProfile({ ...empty, rules: [{ path: '/a "b\\', write: true }], places: ['/x'], never: ['/x/own'] }, 'T');
		assert.ok(p.includes('(allow file-write* (subpath "/a \\"b\\\\"))'));
		assert.ok(p.indexOf('(deny file-write* (with message "T"))') < p.indexOf('(allow file-write* (subpath "/x"))'));
		assert.ok(p.indexOf('(allow file-write* (subpath "/x"))') < p.indexOf('(deny file-write* (subpath "/x/own")'));
		assert.throws(() => writeLimitProfile({ ...empty, places: ['/a\n(allow file-write*)'] }, 'T'));
		assert.throws(() => writeLimitProfile({ ...empty, places: ['rel'] }, 'T'));
	});

	test('Git hooks and settings', () => {
		assert.deepStrictEqual(['/r/.git/hooks/pre-commit', '/r/.GIT/Config', '/r/.git/modules/m/config', '/r/.git/config.lock', '/r/.git/index', '/r/hooks/a', '/r/.github/config'].map(runsLater), [true, true, true, true, false, false, false]);
	});

	test('reports of the system', () => {
		const m = 'Sandbox: touch(123) deny(1) file-write-create /a b/ü.txt\nTAG_1';
		assert.strictEqual(tagOfReport(m, 'TAG_'), 'TAG_1');
		assert.deepStrictEqual(readReport(m), { kind: 'write', path: '/a b/ü.txt', program: 'touch' });
		assert.deepStrictEqual(readReport('Sandbox: ln(1) deny(1) forbidden-link-priv<file-write*> /a/b /c/d\nT'), { kind: 'write', path: '/a/b', program: 'ln' });
		assert.strictEqual(readReport('Sandbox: open(1) deny(1) lsopen\nT')?.kind, 'app');
		assert.strictEqual(readReport('Sandbox: x(1) deny(1) file-write-data /dev/dtracehelper\nT'), undefined);
		assert.strictEqual(readReport('something else'), undefined);
	});

	test('CI-281: reports about a git lock where it is allowed', () => {
		const empty = { temp: [], caches: [], rules: [{ path: '/r', write: true }], gitAllow: [], gitDeny: [], places: [], own: [], never: [] };
		assert.ok(writeLimitProfile(empty, 'T').includes('(allow file-write-create file-write-unlink (require-all (require-any (subpath "/r")) (regex "/\\\\.[gG][iI][tT]/(.+/)?index\\\\.lock$")) (with report) (with message "T"))'));
		assert.deepStrictEqual(readLockReport('Sandbox: git(71) allow file-write-create /r a/.git/index.lock\nT'), { made: true, path: '/r a/.git/index.lock', program: 'git', pid: 71 });
		assert.strictEqual(readLockReport('Sandbox: git(71) allow file-write-unlink /r/.git/index.lock\nT')?.made, false);
		assert.strictEqual(readLockReport('Sandbox: touch(71) allow file-write-create /r/.git/index.lock\nT'), undefined, 'not made by git');
		assert.strictEqual(readLockReport('Sandbox: git(71) deny(1) file-write-create /r/.git/index.lock\nT'), undefined);
		assert.strictEqual(readReport('Sandbox: git(71) allow file-write-create /r/.git/index.lock\nT'), undefined);
	});

	test('paths in the words of programs', () => {
		const out = [
			'rm: /o/a.txt: Operation not permitted',
			'fatal: Unable to create \'/o/.git/index.lock\': Operation not permitted',
			'Error: EPERM: operation not permitted, open \'/o/c d.txt\'',
			'zsh: operation not permitted: ../o/e.txt',
			'touch: /in/ok.txt: Operation not permitted',
			'Permission denied: /o/not-ours'
		].join('\n');
		assert.deepStrictEqual(blockedPathsInOutput(out, p => p.startsWith('/') ? p : p.replace('..', ''), p => p.startsWith('/in/')).map(b => b.path), ['/o/a.txt', '/o/.git/index.lock', '/o/c d.txt', '/o/e.txt']);
	});
});
