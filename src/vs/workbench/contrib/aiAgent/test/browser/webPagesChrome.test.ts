/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ChromeLinkRequest, IChromeLinkEvent, IChromeLinkService, IChromeLinkState, IChromePage, IChromeStepsService } from '../../../../../platform/chromeLink/common/chromeLink.js';
import { ChromeWebPages } from '../../browser/webPagesChrome.js';
import { webPromptBlock, webToolDefs, WEB_TOOL_DEFS } from '../../common/webPages.js';

const FILES = { file: '', folder: '' };

suite('AnyAgent: web pages in the user\'s Chrome', () => {
	const store = new DisposableStore();
	teardown(() => store.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const page = (id: number, more: Partial<IChromePage> = {}): IChromePage => ({ id, title: `t${id}`, url: `https://${id}.example/`, visible: false, front: false, loading: false, loud: false, ...more });

	function chrome(state: IChromeLinkState = { isRegistered: true, ...FILES, extension: '0.1.0' }) {
		const pages = store.add(new Emitter<readonly IChromePage[]>()), states = store.add(new Emitter<IChromeLinkState>()), events = store.add(new Emitter<IChromeLinkEvent>());
		const calls: string[] = [], asked: ChromeLinkRequest[] = [];
		const link = { onDidChangePages: pages.event, onDidChangeState: states.event, onEvent: events.event, getState: async () => state, getPages: async () => [page(1, { loud: true, visible: true, front: true })], ask: async (r: ChromeLinkRequest) => { asked.push(r); return 5; } } as unknown as IChromeLinkService;
		const steps = {
			invokeFunctionAtOnce: async (s: string, id: string) => { calls.push(`${s} ${id}`); return { count: 2, loud: false }; },
			disposeSession: async (s: string) => { calls.push(`end ${s}`); }
		} as unknown as IChromeStepsService;
		const place = store.add(new ChromeWebPages(steps, link));
		return { place, calls, asked, pages, states, events };
	}

	test('what is open, in front and heard is what Chrome says; nothing is asked of the page only to look', async () => {
		const c = chrome();
		assert.strictEqual(await c.place.problem(), undefined);
		assert.deepStrictEqual([c.place.ids(), c.place.front(), c.place.isVisible('chrome-1'), c.place.about('chrome-1')], [['chrome-1'], 'chrome-1', true, { title: 't1', url: 'https://1.example/' }]);
		assert.deepStrictEqual(await c.place.media('chrome-1', 'look'), { count: 1, loud: true });
		c.pages.fire([page(2)]);
		assert.deepStrictEqual([c.place.has('chrome-1'), c.place.has('chrome-2'), c.place.has('2'), c.place.front()], [false, true, false, undefined]);
		assert.strictEqual(await c.place.create(true), 'chrome-5');
		assert.deepStrictEqual([c.asked, c.calls], [[{ do: 'open', on: true }], []]);
	});

	test('a pause begins to work in Chrome and ends with the chat that asked for it', async () => {
		const c = chrome();
		await c.place.problem();
		await c.place.steps.invokeFunctionAtOnce('chat', 'chrome-1', 'x');
		assert.deepStrictEqual(await c.place.media('chrome-1', 'look'), { count: 2, loud: false });
		await c.place.steps.disposeSession('other');
		await c.place.steps.disposeSession('chat');
		assert.deepStrictEqual(c.calls, ['chat chrome-1', 'anyagent-web-media chrome-1', 'end anyagent-web-media', 'end chat']);
	});

	test('after Cancel in Chrome nothing that comes late works there, the next answer does', async () => {
		const c = chrome();
		await c.place.problem();
		let stops = 0;
		store.add(c.place.onStopped(() => stops++));
		await c.place.steps.invokeFunctionAtOnce('chat', 'chrome-1', 'x');
		c.events.fire({ stopped: true });
		await assert.rejects(c.place.steps.invokeFunctionAtOnce('chat', 'chrome-1', 'y'), /The user stopped you/);
		await c.place.steps.disposeSession('chat');
		await c.place.steps.invokeFunctionAtOnce('chat', 'chrome-1', 'z');
		assert.deepStrictEqual([stops, c.calls], [1, ['chat chrome-1', 'end chat', 'chat chrome-1']]);
	});

	test('only what the user does on this page counts as theirs on it', async () => {
		const c = chrome(), p = await c.place.problem().then(() => c.place.resolve('chrome-1'));
		let n = 0;
		store.add(p!.onDidUserInput(() => n++));
		c.events.fire({ input: 2 });
		c.events.fire({ input: 1 });
		assert.strictEqual(n, 1);
	});

	test('one plain sentence when Chrome is not there', async () => {
		assert.match((await chrome({ isRegistered: false, ...FILES }).place.problem())!, /^AnyAgent is not connected to Chrome\./);
		const c = chrome({ isRegistered: true, ...FILES });
		assert.match((await c.place.problem())!, /^Chrome is not connected now: it is closed, or the AnyAgent extension is missing/);
		c.states.fire({ isRegistered: true, ...FILES, extension: '0.1.0' });
		assert.strictEqual(await c.place.problem(), undefined);
	});

	test('the AI is told where the pages are; for the built-in browser nothing changed', () => {
		assert.strictEqual(webToolDefs(false), WEB_TOOL_DEFS);
		const differ = webToolDefs(true).filter((t, i) => t !== WEB_TOOL_DEFS[i]);
		assert.deepStrictEqual(differ.map(t => t.name), ['anyagent_web_open']);
		assert.ok(/user's Chrome/.test(differ[0].description) && !/AnyAgent/.test(differ[0].description));
		const [a, b] = [webPromptBlock(true).split('\n'), webPromptBlock(true, true).split('\n')];
		assert.deepStrictEqual(a.slice(1), b.slice(1));
		assert.match(b[0], /user's own Chrome/);
	});
});
