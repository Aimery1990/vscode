/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise } from '../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { describeTreeLoadError, describeTreeLoadProgress, firstInOrder, workspacesViewPlaceholder, WorkspacesTreeLoadState } from '../../common/workspacesTreeLoading.js';

suite('workspacesTreeLoading (UI-54)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	suite('placeholder', () => {
		test('identity first: "Signing in…" / "Not signed in" whatever the tree does', () => {
			for (const phase of ['idle', 'loading', 'loaded', 'failed'] as const) {
				assert.strictEqual(workspacesViewPlaceholder('resolving', false, phase), 'resolving');
				assert.strictEqual(workspacesViewPlaceholder('signedOut', true, phase), 'signedOut');
			}
		});

		test('UI-42 "Signed in as" stays up while its hold runs, even when the tree is ready', () => {
			assert.strictEqual(workspacesViewPlaceholder('signedIn', true, 'loading'), 'signedIn');
			assert.strictEqual(workspacesViewPlaceholder('signedIn', true, 'loaded'), 'signedIn');
		});

		test('signed in: "Loading workspaces…" until the first tree is on screen (never nothing)', () => {
			assert.strictEqual(workspacesViewPlaceholder('signedIn', false, 'idle'), 'loading');
			assert.strictEqual(workspacesViewPlaceholder('signedIn', false, 'loading'), 'loading');
			assert.strictEqual(workspacesViewPlaceholder('signedIn', false, 'loaded'), '');
			// the error (with Retry) is shown in the tree area
			assert.strictEqual(workspacesViewPlaceholder('signedIn', false, 'failed'), '');
		});
	});

	suite('WorkspacesTreeLoadState', () => {
		test('idle → loading → loaded; later renders keep the tree (no loading screen again)', () => {
			const s = new WorkspacesTreeLoadState();
			assert.strictEqual(s.phase, 'idle');
			const t1 = s.begin();
			assert.strictEqual(s.phase, 'loading');
			assert.strictEqual(s.commit(t1), true);
			assert.strictEqual(s.phase, 'loaded');
			assert.strictEqual(s.isLoaded, true);
			const t2 = s.begin();
			assert.strictEqual(s.phase, 'loaded');
			assert.strictEqual(s.commit(t2), false, 'not a first load any more');
			assert.strictEqual(s.fail(t2, new Error('x')), false, 'an error after the tree is up keeps the tree');
			assert.strictEqual(s.phase, 'loaded');
		});

		test('a replaced render cannot commit, fail or report progress', () => {
			const s = new WorkspacesTreeLoadState();
			const old = s.begin();
			const newer = s.begin();
			assert.strictEqual(s.report(old, { workspaceName: 'A', index: 1, total: 2, tickets: 0 }), false);
			assert.strictEqual(s.commit(old), false);
			assert.strictEqual(s.fail(old, new Error('stale')), false);
			assert.strictEqual(s.phase, 'loading');
			assert.strictEqual(s.currentToken, newer);
			assert.strictEqual(s.commit(newer), true);
		});

		test('progress: reported while loading, unchanged reports ignored, cleared on commit', () => {
			const s = new WorkspacesTreeLoadState();
			const t = s.begin();
			assert.strictEqual(s.report(t, { workspaceName: 'Any-Agent-Development', index: 2, total: 6, tickets: 40 }), true);
			assert.strictEqual(s.report(t, { workspaceName: 'Any-Agent-Development', index: 2, total: 6, tickets: 40 }), false);
			assert.deepStrictEqual(s.progress, { workspaceName: 'Any-Agent-Development', index: 2, total: 6, tickets: 40 });
			s.commit(t);
			assert.strictEqual(s.progress, undefined);
			assert.strictEqual(s.report(s.begin(), { workspaceName: 'X', index: 1, total: 1, tickets: 1 }), false, 'no progress once loaded');
		});

		test('failed → Retry (reset) → loading → loaded; a new render after a failure loads again', () => {
			const s = new WorkspacesTreeLoadState();
			const t = s.begin();
			const err = new Error('EACCES');
			assert.strictEqual(s.fail(t, err), true);
			assert.strictEqual(s.phase, 'failed');
			assert.strictEqual(s.error, err);
			s.reset();
			assert.strictEqual(s.phase, 'idle');
			assert.strictEqual(s.error, undefined);
			const t2 = s.begin();
			assert.strictEqual(s.phase, 'loading');
			assert.strictEqual(s.commit(t2), true);
			// another failure path: a render triggered after a failure clears the error and shows loading again
			const s2 = new WorkspacesTreeLoadState();
			s2.fail(s2.begin(), err);
			s2.begin();
			assert.strictEqual(s2.phase, 'loading');
			assert.strictEqual(s2.error, undefined);
		});

		test('reset (another account) makes the next render a first load again and invalidates running renders', () => {
			const s = new WorkspacesTreeLoadState();
			s.commit(s.begin());
			const running = s.begin();
			s.reset();
			assert.strictEqual(s.phase, 'idle');
			assert.strictEqual(s.commit(running), false, 'a render of the previous account cannot end the new first load');
			assert.strictEqual(s.commit(s.begin()), true);
		});
	});

	suite('texts', () => {
		test('progress line', () => {
			assert.strictEqual(describeTreeLoadProgress(undefined), '');
			assert.strictEqual(describeTreeLoadProgress({ index: 0, total: 0, tickets: 0 }), '');
			assert.strictEqual(describeTreeLoadProgress({ workspaceName: 'Any-Agent-Development', index: 2, total: 6, tickets: 0 }), 'Loading Any-Agent-Development (2 of 6)…');
			assert.strictEqual(describeTreeLoadProgress({ workspaceName: 'Demo', index: 6, total: 6, tickets: 1 }), 'Loading Demo (6 of 6)… · 1 ticket so far');
			assert.strictEqual(describeTreeLoadProgress({ workspaceName: 'Demo', index: 7, total: 6, tickets: 149 }), 'Loading Demo (6 of 6)… · 149 tickets so far');
		});

		test('error line', () => {
			assert.strictEqual(describeTreeLoadError(new Error('Permission denied')), `Couldn't load workspaces: Permission denied`);
			assert.strictEqual(describeTreeLoadError('timeout'), `Couldn't load workspaces: timeout`);
			assert.strictEqual(describeTreeLoadError(undefined), `Couldn't load workspaces.`);
		});
	});

	suite('firstInOrder', () => {
		test('same answer as Promise.all + find, as soon as the earlier entries have answered', async () => {
			const a = new DeferredPromise<string | null>();
			const b = new DeferredPromise<string | null>();
			const c = new DeferredPromise<string | null>();
			let result: string | undefined | 'pending' = 'pending';
			const p = firstInOrder([a.p, b.p, c.p]).then(r => { result = r; });
			b.complete('github');
			await Promise.resolve();
			assert.strictEqual(result, 'pending', 'the first entry has not answered yet');
			a.complete(null);
			await p;
			assert.strictEqual(result, 'github', 'the third entry is not waited for');
		});

		test('the first entry wins over later ones; rejections count as no result; nothing → undefined', async () => {
			assert.strictEqual(await firstInOrder([Promise.resolve('google'), Promise.resolve('github')]), 'google');
			assert.strictEqual(await firstInOrder([Promise.reject(new Error('x')), Promise.resolve('github')]), 'github');
			assert.strictEqual(await firstInOrder([Promise.resolve(null), Promise.resolve(undefined)]), undefined);
			assert.strictEqual(await firstInOrder([]), undefined);
		});
	});
});
