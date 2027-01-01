/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { timeout } from '../../../../base/common/async.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { NullLogService } from '../../../log/common/log.js';
import type { BrowserView } from '../../electron-main/browserView.js';
import { BrowserViewDebugger } from '../../electron-main/browserViewDebugger.js';

// (the debugger itself keeps a listener on each session)
// eslint-disable-next-line local/code-ensure-no-disposables-leak-in-test
suite('CI-322 requests that were stopped when the AnyAgent window goes away', () => {
	const store = new DisposableStore();
	teardown(() => store.clear());

	async function session(isClosed = () => false) {
		const sent: string[] = [];
		const electron = Object.assign(new EventEmitter(), {
			attach() { isAttached = true; }, detach() { isAttached = false; }, isAttached: () => isAttached,
			async sendCommand(method: string, params?: { requestId?: string }) {
				if (method === 'Target.attachToTarget') {
					electron.emit('message', {}, 'Target.attachedToTarget', { sessionId: 's1', targetInfo: { targetId: 't1' }, waitingForDebugger: false });
					return { sessionId: 's1' };
				}
				if (method.startsWith('Fetch.')) {
					sent.push(params?.requestId ? `${method} ${params.requestId}` : method);
				}
				return {};
			}
		});
		let isAttached = false;
		const view = { webContents: { debugger: electron, getOrCreateDevToolsTargetId: () => 't1', isDestroyed: isClosed } } as unknown as BrowserView;
		const s = await store.add(new BrowserViewDebugger(view, new NullLogService())).attach();
		const pause = (requestId: string, method: string) => electron.emit('message', {}, 'Fetch.requestPaused', { requestId, request: { method } }, 's1');
		return { s, sent, pause };
	}

	test('a waiting order is not sent, the others go on, and the page is free again', async () => {
		const { s, sent, pause } = await session();
		await s.sendCommand('Fetch.enable');
		pause('order', 'POST');
		pause('picture', 'GET');
		pause('allowed', 'POST');
		await s.sendCommand('Fetch.continueRequest', { requestId: 'allowed' });
		sent.length = 0;
		s.dispose();
		await timeout(5);
		assert.deepStrictEqual(sent, ['Fetch.failRequest order', 'Fetch.disable']);
	});

	test('a page that is being closed gets no command', async () => {
		let isClosed = false;
		const { s, sent, pause } = await session(() => isClosed);
		await s.sendCommand('Fetch.enable');
		pause('order', 'POST');
		sent.length = 0;
		s.dispose();
		assert.deepStrictEqual(sent, [], 'not while it is closing');
		isClosed = true;
		await timeout(5);
		assert.deepStrictEqual(sent, []);
	});

	test('a session that stops no requests sends nothing', async () => {
		const { s, sent } = await session();
		await s.sendCommand('Fetch.enable');
		await s.sendCommand('Fetch.disable');
		sent.length = 0;
		s.dispose();
		await timeout(5);
		assert.deepStrictEqual(sent, []);
	});
});
