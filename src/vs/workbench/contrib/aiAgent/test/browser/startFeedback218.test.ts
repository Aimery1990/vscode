/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { toDisposable } from '../../../../../base/common/lifecycle.js';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { aiAgentLiveRuns } from '../../browser/aiAgentLiveRuns.js';
import { RunLogProtection } from '../../browser/runLogProtection.js';
import { formatStartingLine, failedAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { ICodingToolContext, resolveAllowedPath } from '../../common/codingTools.js';
import { builtInProtectedOf, isInsideLocation, locationsFrom, normalizeLocation, pathFlavor } from '../../common/agentProtection.js';

/* UI-218 (ANYAG-1091): a pressed Run / Continue is known at once; the check of old results asks for each path once. */
suite('UI-218 start of an AI Agent card', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	let no = 0;
	const newKey = () => aiAgentLiveRuns.cardKey(`file:///ws/U218-${++no}`, 'card');
	const newCts = () => {
		const cts = new CancellationTokenSource();
		store.add(toDisposable(() => cts.dispose(true)));
		return cts;
	};
	const record = { ...failedAiAgentRunRecord('x'), stopReason: 'done' as const, error: undefined };

	test('a second press does nothing while the card starts or runs; the run takes the place of the start', () => {
		const key = newKey();
		let fired = 0;
		store.add(aiAgentLiveRuns.onDidChange(k => { fired += k === key ? 1 : 0; }));
		assert.deepStrictEqual([aiAgentLiveRuns.beginStart(key), aiAgentLiveRuns.beginStart(key), aiAgentLiveRuns.isStarting(key), aiAgentLiveRuns.isRunning(key), fired], [true, false, true, false, 1]);
		aiAgentLiveRuns.start(key, 0, newCts());
		assert.deepStrictEqual([aiAgentLiveRuns.isStarting(key), aiAgentLiveRuns.isRunning(key), aiAgentLiveRuns.beginStart(key)], [false, true, false]);
		aiAgentLiveRuns.finish(key, record);
		assert.strictEqual(aiAgentLiveRuns.endStart(key, 'the error of the run'), false, 'a run shows its own error');
		assert.strictEqual(aiAgentLiveRuns.startOf(key), undefined);
		assert.strictEqual(aiAgentLiveRuns.beginStart(key), true, 'after the run it can start again');
		assert.strictEqual(aiAgentLiveRuns.endStart(key), false);
		assert.strictEqual(aiAgentLiveRuns.startOf(key), undefined);
	});

	test('a start that failed keeps its error until the next start', () => {
		const key = newKey();
		aiAgentLiveRuns.beginStart(key);
		assert.strictEqual(aiAgentLiveRuns.endStart(key, 'ENOENT: x'), true);
		assert.deepStrictEqual([aiAgentLiveRuns.startOf(key)?.error, aiAgentLiveRuns.isStarting(key)], ['ENOENT: x', false]);
		assert.strictEqual(aiAgentLiveRuns.beginStart(key), true);
		assert.deepStrictEqual([aiAgentLiveRuns.startOf(key)?.error, aiAgentLiveRuns.isStarting(key)], [undefined, true]);
		aiAgentLiveRuns.endStart(key);
	});

	test('a run that ended before it began (no goal) ends the start too', () => {
		const key = newKey();
		aiAgentLiveRuns.beginStart(key);
		aiAgentLiveRuns.ended(key, record);
		assert.deepStrictEqual([aiAgentLiveRuns.isStarting(key), aiAgentLiveRuns.endStart(key, 'No goal')], [false, false]);
		store.add(toDisposable(() => aiAgentLiveRuns.get(key)?.cts.dispose(true)));
	});

	test('the run of a workflow node: the right workflow only', () => {
		const [a, b] = [newKey(), newKey()].map(k => `${k}#agent#c1`);
		aiAgentLiveRuns.start(a, 0, newCts()).workflow = 'file:///flow-a';
		aiAgentLiveRuns.start(b, 0, newCts()).workflow = 'file:///flow-b';
		assert.strictEqual(aiAgentLiveRuns.newestOfNode('file:///flow-a', '#agent#c1')?.key, a);
		assert.strictEqual(aiAgentLiveRuns.newestOfNode('file:///flow-a', '#other#c1'), undefined);
		aiAgentLiveRuns.finish(a, record);
		aiAgentLiveRuns.finish(b, record);
	});

	test('the words while it starts: seconds only when it takes a while', () => {
		assert.deepStrictEqual([0, 2999, 3000, 24500].map(formatStartingLine), ['Starting...', 'Starting...', 'Starting... 3 s', 'Starting... 24 s']);
	});

	test('locationsFrom gives what normalizeLocation gives from each base', () => {
		const flavors = [pathFlavor('mac', '/Users/u'), pathFlavor('linux', '/home/u'), pathFlavor('windows', 'C:\\Users\\u')];
		const tokens = ['', '   ', '"', '.', '..', '/', '~', '~/a', '~\\a', '$HOME', '$HOME/x', 'a', 'a/b/../c', './a//b/', '../../../../x', '/a/./b/..', '"/q r/s"', `'t'`, 'file:///a/b%20c', 'file://', 'file:///', 'file://%zz', 'C:\\x\\..\\y', 'c:/Users/U', 'C:', '\\\\srv\\share\\x', '//srv/x', 'Ä/ö.ts', '.env', 'https://x.y/z'];
		const raws = ['/', '/p/One', '/p/one/two/', '~/work', 'C:\\Work', 'D:/x/'];
		for (const f of flavors) {
			const bases = raws.map(b => normalizeLocation(b, f)).filter((b): b is string => !!b);
			for (const t of tokens) {
				const expected = new Set(bases.map(b => normalizeLocation(t, f, b)).filter(p => p !== undefined));
				assert.deepStrictEqual(new Set(locationsFrom(t, f, bases)), expected, t);
			}
		}
	});

	test('the calls of one ended run look up each allowed folder once; a normal call looks it up every time; the answers are the same', async () => {
		const asked: string[] = [];
		const real = async (p: string) => { asked.push(p); return p.startsWith('/link') ? `/real${p.slice(5)}` : p.startsWith('/none') ? undefined : p; };
		const ctx: ICodingToolContext = { allowedFolders: ['/link', '/none', '/a'], permissions: [], who: 'x', whereToAdd: 'y' };
		const shared: ICodingToolContext = { ...ctx, realFolders: new Map() };
		const paths = ['/link/f', '/none/f', '/a/../b', '/a/f', '/link/.env'];
		const all = async (c: ICodingToolContext) => { asked.length = 0; const out = []; for (const p of paths) { out.push(await resolveAllowedPath(posix, c, p, real)); } return { out, folders: asked.filter(p => c.allowedFolders.includes(p)).length }; };
		const [each, once] = [await all(ctx), await all(shared)];
		assert.deepStrictEqual(once.out, each.out);
		assert.ok(each.folders >= 15 && once.folders <= 4, `${each.folders} ${once.folders}`);
	});

	test('the mask for many texts hides exactly the paths that are protected from one of the folders', async () => {
		const f = pathFlavor('linux', '/home/u');
		const bases = ['/p/shop', '/p/shop/src/deep', '~/work'];
		const vault = '/p/vault';
		const hit = (p: string) => isInsideLocation(p, vault, f) ? { entry: 'e1', path: p } : undefined;
		const permissions = { flavor: () => f, grants: () => [], entries: () => [{ id: 'e1' }], lookup: async () => ({ entryCount: 1, isProtected: hit, insideAll: () => [] }) } as unknown as IAgentPermissionsService;
		const protection = new RunLogProtection({ permissions, fileService: {} as IFileService, context: () => ({ allowedFolders: bases, permissions: [], who: '', whereToAdd: '' }), mayShowProtected: async () => false });
		const tokens = ['./a.js', '../vault/x.md', '../../vault/x', '../../../vault/x', '/p/vault', '/p/vaults/x', '/p/shop/../vault/y', '~/.ssh/id_rsa', '.env', 'src/.env', '../x/.env.local', 'src/env.ts', '/etc/hosts', '~/work/../.aws/credentials', 'lib/key.pem', 'https://x.y/z', 'a/../../vault/q', '/home/u/.anyagent/x'];
		const expected = tokens.map(t => bases.some(b => { const p = normalizeLocation(t, f, b); return !!p && (!!hit(p) || !!builtInProtectedOf(p, f)); }));
		const mask = await protection.pathMasker();
		assert.deepStrictEqual(tokens.map(t => !mask(`see ${t} here`).includes(` ${t} `)), expected);
		assert.deepStrictEqual(await Promise.all(tokens.map(t => protection.maskPaths(`see ${t} here`))), tokens.map(t => mask(`see ${t} here`)));
		assert.ok(expected.includes(true) && expected.includes(false));
	});
});
