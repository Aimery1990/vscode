/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
// eslint-disable-next-line local/code-import-patterns
import type { Browser } from 'playwright-core';
import { Emitter } from '../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { IAgentNetworkFilterService } from '../../../networkFilter/common/networkFilterService.js';
import { NullTelemetryService } from '../../../telemetry/common/telemetryUtils.js';
import { IBrowserViewGroup, IBrowserViewGroupViewEvent } from '../../common/browserViewGroup.js';
import { noteView, PlaywrightSession } from '../../node/playwrightService.js';

suite('CI-322 which page belongs to which tab', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** `knowsTarget`: false is a later Playwright that has the target elsewhere. */
	function setup(knowsTarget = true) {
		const context = Object.assign(new EventEmitter(), { pages: () => [] });
		const added = store.add(new Emitter<IBrowserViewGroupViewEvent>()), removed = store.add(new Emitter<IBrowserViewGroupViewEvent>());
		const group = { onDidAddView: added.event, onDidRemoveView: removed.event, dispose() { } } as unknown as IBrowserViewGroup;
		const browser = { contexts: () => [context], close: async () => { } } as unknown as Browser;
		const views = new Map<string, string>();
		const session = store.add(new PlaywrightSession('s', browser, group, { activeCalls: 0 }, views, new NullLogService(), { isUriAllowed: () => true } as unknown as IAgentNetworkFilterService, NullTelemetryService, async () => { }));
		return {
			addView: (viewId: string) => {
				added.fire({ viewId });
				noteView({ method: 'Target.attachedToTarget', params: { targetInfo: { targetId: `t-${viewId}`, type: 'page', browserViewId: viewId } } }, views);
				noteView({ method: 'Target.attachedToTarget', params: { targetInfo: { targetId: `frame-${viewId}`, type: 'iframe', browserViewId: viewId } } }, views);
			},
			/** Playwright has the page ready. */
			pageOf: (viewId: string) => {
				const page = Object.assign(new EventEmitter(), {
					name: viewId, context: () => context, url: () => 'about:blank', setDefaultTimeout() { }, consoleMessages: async () => [], pageErrors: async () => [],
					mainFrame: () => ({}), ...(knowsTarget ? { _connection: { toImpl: () => ({ delegate: { _targetId: `t-${viewId}` } }) } } : {})
				});
				context.emit('page', page);
			},
			run: (viewId: string, fn: string) => session.invokeFunctionAtOnce(viewId, fn),
			nameOf: (viewId: string) => session.invokeFunctionRaw<string>(viewId, 'async page => page.name')
		};
	}

	test('a page that hangs takes no other page with it', async () => {
		const s = setup();
		s.addView('hangs');
		s.addView('a');
		s.addView('b');
		s.pageOf('b');
		s.pageOf('a');
		assert.deepStrictEqual([await s.nameOf('a'), await s.nameOf('b')], ['a', 'b']);
		// it answers after all
		s.pageOf('hangs');
		assert.strictEqual(await s.nameOf('hangs'), 'hangs');
	});

	test('without the target of a page: in the order they come, as before', async () => {
		const s = setup(false);
		s.addView('a');
		s.pageOf('a');
		s.addView('b');
		s.pageOf('b');
		assert.deepStrictEqual([await s.nameOf('a'), await s.nameOf('b')], ['a', 'b']);
	});

	test('CI-356: what a script throws arrives as an Error with its message, also over the channel to the window', async () => {
		const s = setup();
		s.addView('a');
		s.pageOf('a');
		for (const fn of ['async () => { throw new Error("No such element"); }', '() => { throw new TypeError("No such element"); }', 'async () => { throw "No such element"; }']) {
			const err = await s.run('a', fn).then(() => undefined, err => err);
			assert.deepStrictEqual([err instanceof Error, err?.message], [true, 'No such element'], fn);
		}
	});
});
