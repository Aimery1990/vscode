/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { EventEmitter } from 'events';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../base/test/common/utils.js';
import { NullLogService } from '../../../log/common/log.js';
import { BrowserViewPageBoxes } from '../../electron-main/browserViewPageBoxes.js';

suite('CI-322 message boxes of a page while an AI works in it', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function page(hasEvent = true) {
		const source = new EventEmitter(), shown: string[] = [], answers: boolean[] = [];
		if (hasEvent) {
			// (Electron's own listener: the Mac message box)
			source.on('-run-dialog', (info: { messageText: string }) => shown.push(info?.messageText));
		}
		const d = store.add(new DisposableStore());
		const boxes = d.add(new BrowserViewPageBoxes(source, new NullLogService()));
		const ask = (messageText: string, dialogType = 'confirm') => source.emit('-run-dialog', { dialogType, messageText }, (ok: boolean) => answers.push(ok));
		return { source, shown, answers, boxes, ask, d };
	}

	test('without an AI, and once the user works in the tab, the box is shown as before', () => {
		const p = page();
		p.ask('A');
		p.boxes.hold(true);
		p.boxes.userWorks();
		p.ask('B');
		assert.deepStrictEqual([p.shown, p.answers, p.boxes.hold(false)], [['A', 'B'], [], undefined]);
	});

	test('while an AI works it is not shown; the end answers Cancel, once', () => {
		const p = page();
		p.boxes.hold(true);
		p.ask('A');
		assert.deepStrictEqual([p.shown, p.answers], [[], []]);
		// (a click of the user does not answer a box of the AI)
		p.boxes.userWorks();
		assert.deepStrictEqual([p.boxes.hold(false), p.boxes.hold(false), p.answers], ['A', undefined, [false]]);
	});

	test('a box the AI answered, and one of a page that is gone, is not answered again', () => {
		for (const e of ['-cancel-dialogs', 'render-process-gone', 'destroyed']) {
			const p = page();
			p.boxes.hold(true);
			p.ask('A');
			p.source.emit(e);
			assert.deepStrictEqual([p.boxes.hold(false), p.answers], [undefined, []], e);
		}
	});

	test('a tab that is closed answers what is open and leaves Electron\'s own listener', () => {
		const p = page();
		p.boxes.hold(true);
		p.ask('A');
		p.d.dispose();
		p.ask('B');
		assert.deepStrictEqual([p.answers, p.shown], [[false], ['B']]);
	});

	test('a prompt and an unknown kind of box go to Electron; without the event nothing is changed', () => {
		const p = page();
		p.boxes.hold(true);
		p.ask('A', 'prompt');
		p.source.emit('-run-dialog', undefined, undefined);
		assert.deepStrictEqual(p.answers, []);
		const none = page(false);
		none.boxes.hold(true);
		assert.strictEqual(none.source.listenerCount('-run-dialog'), 0);
	});
});
