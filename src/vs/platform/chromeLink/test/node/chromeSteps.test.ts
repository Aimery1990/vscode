/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../base/common/event.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { ChromeLinkMessage, IChromeLinkService } from '../../common/chromeLink.js';
import { ChromePages } from '../../node/chromeSteps.js';

suite('AnyAgent: Chrome for Playwright', () => {
	const store = new DisposableStore();
	teardown(() => store.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	function link(fails = false) {
		const messages = store.add(new Emitter<object>()), sent: ChromeLinkMessage[] = [];
		const service = { onCDPMessage: messages.event, send: async (m: ChromeLinkMessage) => { if (fails) { throw new Error('Chrome is not connected.'); } sent.push(m); } } as unknown as IChromeLinkService;
		return { service, sent, say: (m: object) => messages.fire(m), idOf: (i: number) => (sent[i] as { cdp: { id: number } }).cdp.id };
	}

	test('a page names its tab; late answers and events for an earlier connection are dropped; the end says idle', async () => {
		const l = link(), old = new ChromePages(l.service);
		await old.sendCDPMessage({ id: 1, method: 'Browser.getVersion' });
		old.dispose();
		const pages = store.add(new ChromePages(l.service)), got: unknown[] = [];
		store.add(pages.onCDPMessage(m => got.push(m)));
		await pages.sendCDPMessage({ id: 1, method: 'Browser.getVersion' });
		l.say({ id: l.idOf(0), result: { of: 'old' } });
		l.say({ method: 'Page.loadEventFired', sessionId: 'old' });
		assert.deepStrictEqual([...got], []);

		l.say({ id: l.idOf(2), result: { of: 'new' } });
		const info = { targetId: 'T', type: 'page', title: '', url: '', attached: true, canAccessOpener: false };
		l.say({ method: 'Target.attachedToTarget', params: { sessionId: 's', targetInfo: { ...info, tabId: 7 } } });
		l.say({ method: 'Target.attachedToTarget', sessionId: 's', params: { sessionId: 'f', targetInfo: { ...info, type: 'iframe' } } });
		assert.deepStrictEqual(got, [
			{ id: 1, result: { of: 'new' } },
			{ method: 'Target.attachedToTarget', params: { sessionId: 's', targetInfo: { ...info, tabId: 7, browserViewId: 'chrome-7' } } },
			{ method: 'Target.attachedToTarget', sessionId: 's', params: { sessionId: 'f', targetInfo: { ...info, type: 'iframe' } } }
		]);
		pages.dispose();
		pages.dispose();
		assert.deepStrictEqual(l.sent.filter(m => !(m as { cdp?: object }).cdp), [{ idle: true }, { idle: true }]);
	});

	test('without Chrome a command fails at once', async () => {
		const pages = store.add(new ChromePages(link(true).service)), got: unknown[] = [];
		store.add(pages.onCDPMessage(m => got.push(m)));
		await pages.sendCDPMessage({ id: 3, method: 'Page.enable', sessionId: 's' });
		assert.deepStrictEqual(got, [{ id: 3, sessionId: 's', error: { code: -32000, message: 'Chrome is not connected.' } }]);
	});
});
