/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { isInsideFolder } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { emptiedPath, emptiedPathText, IPlaces, pathsWithValues, ShellValues, withOldPwd } from '../../common/shellValues.js';

/** AI-122: a check copied "$OLDPWD/." while OLDPWD was empty: the whole disk, 84 GB. Commands are only judged here, never run. */
suite('AI-122 a path that is the whole disk only because a variable is empty', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const home = '/Users/u';
	const cwd = '/Users/u/p';
	const at = (dir: string, raw: string) => {
		const t = raw === '~' || raw.startsWith('~/') ? posix.join(home, raw.slice(1)) : raw;
		const parts = t.split('/');
		const k = parts.findIndex(x => /[*?[\]{}]/.test(x));
		const folder = k < 0 ? t : parts.slice(0, k).join('/') || (t.startsWith('/') ? '/' : '.');
		return posix.isAbsolute(folder) ? posix.normalize(folder) : posix.join(dir, folder);
	};
	const places: IPlaces = { home, cwd, at, isIn: (inner, outer) => isInsideFolder(posix, inner, outer) };
	const given: Record<string, string> = { HOME: home, PWD: cwd, OLDPWD: cwd, TMPDIR: '/tmp/x/' };
	const judge = (line: string) => {
		const cls = classifyCommand(line);
		return emptiedPath(line, cls, new ShellValues(line, cls.segments, n => given[n]), places);
	};

	test('refused: nothing in the line gives the variable a value', () => {
		const lines: [string, string][] = [
			['cp -R "$NOPE/." /tmp/x/copy', '/'],
			['rm -rf "$NOPE/"', '/'],
			['rm -rf $NOPE/*', '/'],
			['rm -rf "${NOPE}/"', '/'],
			['mv "$NOPE/" /tmp/x/old', '/'],
			['rsync -a "$NOPE/" /tmp/x/copy', '/'],
			['OUT=""; rm -rf "$OUT/"', '/'],
			['A="$NOPE"; cp -R "$A/." /tmp/x/copy', '/'],
			['for i in 1 2; do cp -R "$NOPE/." /tmp/x/$i; done', '/'],
			['sudo rm -rf "$NOPE/"', '/'],
			['rm -rf "$HOME/$NOPE"', home],
			['cd $NOPE && rm -rf *', home]
		];
		assert.deepStrictEqual(lines.map(([l]) => [l, judge(l)?.becomes]), lines);
	});

	test('refused: the whole disk, written out', () => {
		const lines = ['cp -R /. /tmp/x/copy', 'cp -R / /tmp/x/copy', 'cp -a "/." /tmp/x/copy', 'cp -R /* /tmp/x/copy', 'rm -rf /', 'rm -rf /*', 'mv / /tmp/x/old', 'rsync -a / /tmp/x/copy', 'ditto / /tmp/x/copy', 'sudo rm -rf /', 'cd / && cp -R . /tmp/x/copy',
			'cp -R /System/Volumes/Data/. /tmp/x/copy', 'X=/; cp -R "$X" /tmp/x/copy', 'tar czf /tmp/x/a.tgz /', 'bash -c "cp -R /. /tmp/x/copy"', 'for i in 1 2; do cp -R /. /tmp/x/$i; done', 'D=$(mktemp -d) && cp -R /. "$D/"'];
		assert.deepStrictEqual(lines.filter(l => judge(l)?.unset.length !== 0), []);
	});

	test('the command of that night: the folder it begins in with OLDPWD, the whole disk without', () => {
		const line = 'cp -R "$OLDPWD/." "$(mktemp -d)"';
		assert.strictEqual(judge(line), undefined);
		const cls = classifyCommand(line);
		assert.deepStrictEqual(emptiedPath(line, cls, new ShellValues(line, cls.segments, () => undefined), places), { word: '$OLDPWD/.', unset: ['OLDPWD'], becomes: '/' });
	});

	test('left alone: it has a value, only the shell knows it, or the path is no such folder', () => {
		const lines = [
			'cp -R "$OLDPWD/." /tmp/x/copy', // (the folder it begins in: withOldPwd)
			'D=$(mktemp -d) && cp -R "$OLDPWD/." "$D/" && cd "$D" && npm test',
			'D=$(mktemp -d); cp -R src "$D/"; rm -rf "$D/"',
			'OUT=/tmp/x/o; rm -rf "$OUT/"',
			'for d in a b; do rm -rf "$d/"; done',
			'while read -r d; do rm -rf "$d/"; done < list.txt',
			'source env.sh; rm -rf "$OUT/"',
			'rm -rf "${NOPE:?}/"',
			'rm -rf "${NOPE:-/tmp/x/o}/"',
			'rm -rf "$NOPE/build"',
			'rm -rf "$TMPDIR/a"',
			'rm -rf $NOPE/*.log',
			'rm -f /*.log',
			'cp /etc/hosts .',
			'cp -R /tmp/x/a/. /tmp/x/b',
			'cd / && cp -R tmp/x/a /tmp/x/b',
			'tar czf a.tgz -C / etc/hosts',
			'ls / && cp a b',
			'find / -name a.txt',
			'grep -r "cp -R / x" src',
			'OUT="/tmp/x/o"; rm -rf "$OUT/"',
			'cat "$NOPE/etc/hosts"',
			'ls "$NOPE/"',
			'cp -R ~/. /tmp/x/copy', // (meant like this: the permission check decides)
			'bash -c \'rm -rf "$1/"\' x /tmp/x/o'
		];
		assert.deepStrictEqual(lines.filter(l => judge(l)), []);
	});

	test('the words', () => {
		const text = (l: string) => emptiedPathText(judge(l)!, home);
		assert.strictEqual(text('cp -R "$NOPE/." /tmp/x/copy'), 'Not run: $NOPE has no value in this command, so "$NOPE/." is the whole disk ("/"). Give it a value in the same command, or write the folder itself.');
		assert.strictEqual(text('cp -R /. /tmp/x/copy'), 'Not run: "/." is the whole disk ("/"), and it is never copied, moved or deleted. Name the folder that is meant.');
		assert.match(text('rm -rf "$HOME/$NOPE"'), /is the user's home folder \("\/Users\/u"\)/);
	});

	test('the paths with their values; what only the shell knows stays', () => {
		const paths = (line: string) => {
			const cls = classifyCommand(line);
			return pathsWithValues(cls, new ShellValues(line, cls.segments, n => given[n])).map(p => [...p.base, `${p.path}${p.whole ? ' (whole)' : ''}`].join(' > '));
		};
		assert.deepStrictEqual(paths('X=/x; cat "$X/a.txt"'), ['/x/a.txt']);
		assert.deepStrictEqual(paths('X=/x; cd "$X/b" && cat a.txt'), ['/x/b', '/x/b > a.txt']);
		assert.deepStrictEqual(paths('X=/x; cat $X/a; X=/y; cat $X/a'), ['/x/a', '/y/a', '/x/a', '/y/a']);
		assert.deepStrictEqual(paths('cat "$NOPE/etc/hosts" "$HOME/a"'), ['/etc/hosts', `${home}/a`]);
		assert.deepStrictEqual(paths('D=$(mktemp -d); cat "$D/a" \'$HOME/b\''), ['$D/a', '$HOME/b']);
		assert.deepStrictEqual(paths('cp -R a "$HOME/b"').slice(0, 2), ['a (whole)', `${home}/b`]);
		assert.deepStrictEqual(paths('tar -czf a.tgz b c'), ['a.tgz (whole)', 'b (whole)', 'c (whole)']);
	});

	test('bash gets OLDPWD, only for a line that uses it', () => {
		assert.deepStrictEqual([withOldPwd('cp -R "$OLDPWD/." x'), withOldPwd('npm test')], ['OLDPWD=$PWD; cp -R "$OLDPWD/." x', 'npm test']);
	});
});
