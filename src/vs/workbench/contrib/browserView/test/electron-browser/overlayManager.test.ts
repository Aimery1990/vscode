/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { BrowserOverlayManager, BrowserOverlayType } from '../../electron-browser/overlayManager.js';

suite('BrowserOverlayManager', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let manager: BrowserOverlayManager;
	let elements: HTMLElement[];

	function addElement(className: string, styles: Partial<CSSStyleDeclaration>, parent: HTMLElement = mainWindow.document.body): HTMLElement {
		const el = $(`.${className}`);
		Object.assign(el.style, styles);
		parent.appendChild(el);
		elements.push(el);
		return el;
	}

	setup(() => {
		elements = [];
		manager = store.add(new BrowserOverlayManager(mainWindow));
	});

	teardown(() => {
		for (const el of elements) {
			el.remove();
		}
		elements = [];
	});

	test('detects a modal overlay covering the browser container', () => {
		const browserContainer = addElement('browser-container', {
			position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px'
		});
		addElement('monaco-modal-editor-block', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '2540'
		});

		const overlays = manager.getOverlappingOverlays(browserContainer);

		assert.deepStrictEqual(overlays.map(o => o.type), [BrowserOverlayType.Dialog]);
	});

	test('UI-277: every panel over the page counts, whatever it is called; a tooltip too; what is below, hidden or beside does not', () => {
		const at = (left: number, width: number): Partial<CSSStyleDeclaration> => ({ position: 'fixed', left: `${left}px`, top: '0px', width: `${width}px`, height: '100px' });
		const page = addElement('browser-container', { position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px', zIndex: '1' });
		const seen = (styles: Partial<CSSStyleDeclaration>) => { const e = addElement('some-panel-of-ours', styles), n = manager.getOverlappingOverlays(page).length; e.remove(); return n; };
		assert.deepStrictEqual([
			seen({ ...at(0, 400), height: '400px', zIndex: '10' }), seen({ ...at(20, 100), zIndex: '10' }), seen({ ...at(20, 100), zIndex: '10', pointerEvents: 'none' }),
			seen({ ...at(20, 100), zIndex: '-1' }), seen({ ...at(20, 100), zIndex: '10', display: 'none' }), seen({ ...at(400, 100), zIndex: '10' }), seen({ ...at(0, 400), height: '400px', zIndex: '10', pointerEvents: 'none' }), seen({ width: '100px', height: '100px' })
		], [1, 1, 1, 0, 0, 0, 0, 0]);
	});

	test('UI-277: a panel that comes, is hidden and goes is told each time', async () => {
		const page = addElement('browser-container', { position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px' }), told: number[] = [];
		store.add(manager.onDidChangeOverlayState(() => told.push(manager.getOverlappingOverlays(page).length)));
		const wait = () => new Promise(r => setTimeout(r, 30));
		const panel = addElement('some-panel-of-ours', { position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '10' }); await wait(); const open = told.at(-1);
		panel.style.display = 'none'; await wait(); const hidden = told.at(-1); panel.style.display = ''; await wait(); const again = told.at(-1); panel.remove(); await wait();
		assert.deepStrictEqual([open, hidden, again, told.at(-1)], [1, 0, 1, 0]);
	});

	test('does not detect an overlay that does not overlap the browser container', () => {
		const browserContainer = addElement('browser-container', {
			position: 'absolute', left: '0px', top: '0px', width: '100px', height: '100px'
		});
		addElement('monaco-menu-container', {
			position: 'fixed', left: '500px', top: '500px', width: '100px', height: '100px', zIndex: '2575'
		});

		const overlays = manager.getOverlappingOverlays(browserContainer);

		assert.deepStrictEqual(overlays, []);
	});

	// Regression test for #321088: a context menu (e.g. the "Add Models"
	// dropdown) renders a full-screen `.context-view-block` inside `.context-view`
	// that stacks above an already-open modal. The block isn't a tracked overlay
	// class, but it's a descendant of the tracked `.context-view`, so the browser
	// must still be reported as obscured.
	test('detects obscuring when a context-view block covers the browser on top of a modal', () => {
		const browserContainer = addElement('browser-container', {
			position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px'
		});

		// Modal sitting on top of (and fully covering) the browser.
		addElement('monaco-modal-editor-block', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '2540'
		});

		// Context menu anchored outside the browser, so its own rect doesn't overlap.
		const contextView = addElement('context-view', {
			position: 'fixed', left: '320px', top: '320px', width: '60px', height: '60px', zIndex: '2575'
		});
		// Full-screen mouse-blocking child, stacked above the modal.
		addElement('context-view-block', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '-1'
		}, contextView);

		const overlays = manager.getOverlappingOverlays(browserContainer);

		// The transparent block is skipped, so the modal beneath it is topmost.
		assert.deepStrictEqual(overlays.map(o => o.type), [BrowserOverlayType.Dialog]);
	});

	test('detects obscuring when a context-view pointer block covers the browser on top of a modal', () => {
		const browserContainer = addElement('browser-container', {
			position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px'
		});

		addElement('monaco-modal-editor-block', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '2540'
		});

		const contextView = addElement('context-view', {
			position: 'fixed', left: '320px', top: '320px', width: '60px', height: '60px', zIndex: '2575'
		});
		addElement('context-view-pointerBlock', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '2'
		}, contextView);

		const overlays = manager.getOverlappingOverlays(browserContainer);

		assert.deepStrictEqual(overlays.map(o => o.type), [BrowserOverlayType.Dialog]);
	});

	// A notification toast fully covered by a modal must be reported as the
	// dialog, not the notification, so callers don't treat a hidden toast as
	// the active obscuring overlay.
	test('reports the dialog, not a notification covered by it', () => {
		const browserContainer = addElement('browser-container', {
			position: 'absolute', left: '0px', top: '0px', width: '300px', height: '300px'
		});
		addElement('notification-toast-container', {
			position: 'fixed', left: '0px', top: '0px', width: '200px', height: '200px', zIndex: '2000'
		});
		addElement('monaco-modal-editor-block', {
			position: 'fixed', left: '0px', top: '0px', width: '400px', height: '400px', zIndex: '2540'
		});

		const overlays = manager.getOverlappingOverlays(browserContainer);

		assert.deepStrictEqual(overlays.map(o => o.type), [BrowserOverlayType.Dialog]);
	});
});
