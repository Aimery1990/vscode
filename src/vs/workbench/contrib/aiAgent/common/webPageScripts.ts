/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CARD_FIELD_WORDS, EXPIRY_FIELD_WORDS, ID_PART, REQUEST_RISKS, SEARCH_FIELD_WORDS, SECRET_FIELD_WORDS } from './webRisk.js';

/*
 * CI-322: what AnyAgent itself runs in the page the AI works on (never code of the AI). They are texts, not functions: a
 * function would be changed by the build and then miss its helpers in the page.
 */

/** Helpers of the scripts below; `secret(el)`: whether only a person fills it in. */
const HELPERS = `
	const [SECRET, CARD, EXPIRY, SEARCH] = ${JSON.stringify([SECRET_FIELD_WORDS, CARD_FIELD_WORDS, EXPIRY_FIELD_WORDS, SEARCH_FIELD_WORDS])}.map(w => new RegExp(w, 'i'));
	const words = t => String(t || '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_.]+/g, ' ').replace(/\\s+/g, ' ').trim();
	const cut = (t, n) => { const s = String(t || '').replace(/\\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) : s; };
	const byIds = (el, a) => (el.getAttribute(a) || '').split(/\\s+/).filter(Boolean).map(id => { const o = el.getRootNode().getElementById ? el.getRootNode().getElementById(id) : null; return o ? o.textContent : ''; }).join(' ');
	const labelOf = el => [el.getAttribute('aria-label'), byIds(el, 'aria-labelledby'), ...Array.from(el.labels || []).map(l => l.textContent), el.getAttribute('placeholder'), el.getAttribute('title')].map(t => cut(t, 120)).filter(Boolean);
	const TEXTS = ['text', 'search', 'email', 'url', 'tel', 'number', 'password', 'date', 'month', 'week', 'time', 'datetime-local', 'color', 'range'];
	const isText = el => el.tagName === 'TEXTAREA' || el.isContentEditable || (el.tagName === 'INPUT' && TEXTS.includes(el.type)) || ['textbox', 'searchbox', 'spinbutton'].includes(el.getAttribute('role'));
	const auto = el => (el.getAttribute('autocomplete') || '').toLowerCase();
	const plain = el => el.type === 'password' || /password|one-time-code|cc-(?!name|given|family|additional|type)/.test(auto(el)) || SECRET.test([...labelOf(el), el.getAttribute('name'), el.id].map(words).join(' | '));
	const cardForm = form => !!form && Array.from(form.elements).some(e => /cc-(?:number|csc)/.test(auto(e)) || (isText(e) && CARD.test([...labelOf(e), e.name, e.id].map(words).join(' | '))));
	const secret = el => {
		if (!(isText(el) || el.tagName === 'SELECT')) { return false; }
		if (plain(el)) { return !(el.tagName === 'SELECT' && !/^cc-/.test(auto(el))); }
		return cardForm(el.form) && EXPIRY.test([...labelOf(el), el.getAttribute('name'), el.id].map(words).join(' | '));
	};
`;

/**
 * CI-341: a frame of another site that did not load (an advertisement, a sign-in button) never answers; waiting for it made
 * every step take 10 s and more. Each frame is asked once; while the question is open nobody waits for that frame again.
 * `liveFrames(page)`: the frames that answer, and whether one that could hold something only now stopped answering.
 */
const FRAMES = `
	const liveFrames = async page => {
		const open = page.__anyagentAsked || (page.__anyagentAsked = new WeakMap()), live = [];
		let isNew = false;
		await Promise.all(page.frames().map(async f => {
			if (!open.has(f)) {
				open.set(f, true);
				const asked = f.evaluate(() => 1).then(() => { }, () => { }).then(() => { open.delete(f); });
				await Promise.race([asked, page.waitForTimeout(f === page.mainFrame() ? 5000 : 700).catch(() => { })]);
				if (open.has(f) && f.url() && f.url() !== 'about:blank') { isNew = true; }
			}
			if (!open.has(f)) { live.push(f); }
		}));
		return { live: page.frames().filter(f => live.includes(f)), isNew };
	};
`;

/** (page): what is in the fields for passwords, codes and card numbers, in every frame; undefined: a frame could not be read. */
export const READ_SECRETS = `async (page) => {
	const read = f => f.evaluate(() => {
		${HELPERS}
		const out = [];
		const walk = root => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { walk(el.shadowRoot); } if ((isText(el) || el.tagName === 'SELECT') && secret(el)) { const v = el.value !== undefined ? el.value : el.textContent; if (v) { out.push(String(v)); } } } };
		walk(document);
		return out;
	});
	${FRAMES}
	const all = [], { live, isNew } = await liveFrames(page);
	if (isNew) { return undefined; }
	for (const f of live) {
		try { all.push(...await read(f)); } catch {
			if (f.isDetached()) { continue; }
			await page.waitForTimeout(200);
			try { all.push(...await read(f)); } catch { if (!f.isDetached()) { return undefined; } }
		}
	}
	return all;
}`;

/** (page, selector or '' for the element with the focus, key: '' for a click): what a step on this element is (IWebElement). */
export const READ_ELEMENT = `async (page, sel, key) => {
	const inPage = (start, key) => {
		${HELPERS}
		let el = start;
		while (el && el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; }
		const url = location.href;
		const heading = cut([document.title, ...Array.from(document.querySelectorAll('h1')).slice(0, 2).map(h => h.textContent)].join(' | '), 300);
		if (!el || el === document.body || el === document.documentElement) { return { isField: true, secret: false, names: [], submits: false, heading, url }; }
		const isSecret = secret(el);
		const field = isSecret ? (labelOf(el)[0] || cut(words(el.getAttribute('name') || el.id), 60) || 'this field') : undefined;
		const typed = isText(el);
		const label = !typed && el.closest('label');
		const t = typed ? el : (label && label.control) || el.closest('button,a,input,select,summary,[role=button],[role=link],[role=menuitem],[role=switch],[role=checkbox],[role=radio],[role=option],[role=tab],[onclick]') || el;
		const form = t.form || t.closest('form');
		const isSubmit = e => (e.tagName === 'BUTTON' && e.type === 'submit') || (e.tagName === 'INPUT' && (e.type === 'submit' || e.type === 'image'));
		const button = form && Array.from(form.elements).find(e => isSubmit(e) && !e.disabled);
		const box = form || el.closest('[role=dialog],dialog') || document;
		const facts = form ? {
			card: cardForm(form),
			message: Array.from(form.elements).some(e => e.tagName === 'TEXTAREA') || !!form.querySelector('[contenteditable=true],[contenteditable=""]'),
			search: form.getAttribute('role') === 'search' || !!form.closest('[role=search]') || Array.from(form.elements).some(e => e.type === 'search') || (Array.from(form.elements).filter(isText).length === 1 && SEARCH.test(Array.from(form.elements).filter(isText).map(e => [...labelOf(e), e.name].map(words).join(' ')).join(' ')))
		} : undefined;
		const dialogEl = t.closest('dialog,[role=dialog],[role=alertdialog],[aria-modal=true]');
		const namesOf = e => { const own = cut(e.innerText || e.textContent, 400); return [...labelOf(e), ...(e.tagName === 'INPUT' ? [cut(e.value, 120)] : []), ...Array.from(e.querySelectorAll('img[alt],svg[aria-label],svg title')).slice(0, 3).map(i => cut(i.getAttribute('alt') || i.getAttribute('aria-label') || i.textContent, 80)), ...(own.length <= 120 || e.matches('button,a,[role=button]') ? [own.slice(0, 160)] : [])].filter(Boolean); };
		const address = a => { try { return a ? new URL(a, document.baseURI).href : undefined; } catch { return undefined; } };
		const sentTo = b => form && form.getAttribute('method') !== 'dialog' ? address((b && b.getAttribute('formaction')) || form.getAttribute('action')) : undefined;
		const posts = b => !!form && ((b && b.getAttribute('formmethod')) || form.getAttribute('method') || '').toLowerCase() === 'post';
		const common = { secret: isSecret, field, form: facts, dialog: dialogEl ? cut(dialogEl.innerText, 500) : undefined, heading, url };
		if (typed && key === 'Enter') {
			// Enter in a field sends its form: the same as its button
			if (el.tagName === 'TEXTAREA' || el.isContentEditable) { return { ...common, isField: false, names: [], submits: false, entersMessage: !el.closest('form') || !button }; }
			return form ? { ...common, isField: false, names: button ? namesOf(button) : [], submits: true, goes: sentTo(button), posts: posts(button) } : { ...common, isField: false, names: labelOf(el), submits: false, form: undefined };
		}
		const type = t.tagName === 'INPUT' ? t.type : '';
		const ticks = type === 'checkbox' || type === 'radio' || ['switch', 'checkbox', 'radio'].includes(t.getAttribute('role'));
		const isField = typed || isText(t) || t.tagName === 'SELECT' || t.tagName === 'OPTION' || ticks;
		const names = namesOf(t);
		if (key && key !== 'Enter' && key !== 'Space') { return { ...common, isField: true, names, submits: false }; }
		const submits = isSubmit(t) && !!form;
		const link = t.closest('a[href]');
		return { ...common, isField, atOnce: ticks && !button, names, submits, isButton: !link && (t.tagName === 'BUTTON' || ['button', 'submit', 'image'].includes(type) || t.getAttribute('role') === 'button'), goes: submits ? sentTo(t) : link ? address(link.getAttribute('href')) : undefined, posts: submits && posts(t) };
	};
	// (a ref that is not there any more is said at once)
	if (sel) { if (!await Promise.race([page.locator(sel).count(), page.waitForTimeout(5000)])) { throw new Error('It is not on the page.'); } return page.locator(sel).evaluate(inPage, key, { timeout: 5000 }); }
	${FRAMES}
	let frame = page.mainFrame();
	for (const f of (await liveFrames(page)).live) {
		if (await f.evaluate(() => document.hasFocus() && !!document.activeElement && !['BODY', 'IFRAME', 'FRAME'].includes(document.activeElement.tagName)).catch(() => false)) { frame = f; }
	}
	const h = await frame.evaluateHandle(() => document.activeElement || document.body);
	return h.evaluate(inPage, key);
}`;

/*
 * The requests a page sends because of a step of the AI. Playwright stops every request of the page for a moment; one that
 * orders, pays, sends, publishes or deletes waits until the user has answered. Only its kind, its method, its site and its
 * path leave this script, never what is in it. What is known is kept on the page object, which is not in the web page.
 */

/** (page, allowed: the kinds the user allowed with this step): from now on they wait. */
export const HOLD_REQUESTS = `async (page, allowed) => {
	const rules = ${JSON.stringify(REQUEST_RISKS)}.map(([id, m, a]) => [id, new RegExp(m), new RegExp(a, 'i')]);
	const isId = new RegExp(${JSON.stringify(ID_PART)}, 'i');
	const split = url => { const m = /^https?:[/][/]([^/?#]*)([^?#]*)/i.exec(url); return m ? { host: m[1], path: m[2] || '/' } : undefined; };
	const riskOf = (method, parts) => { const r = rules.find(([, m, a]) => m.test(method) && [parts[parts.length - 1] || '', parts.join('/')].some(p => a.test(p))); return r && r[0]; };
	// "mutation placeOrder { ... }": the address says only /graphql
	const inGraphql = body => {
		for (const q of [].concat(JSON.parse(body))) {
			const text = String((q && q.query) || ''), m = /^\\s*mutation\\b\\s*(\\w*)[^{]*[{]\\s*(?:\\w+\\s*:\\s*)?(\\w*)/.exec(text.replace(/#.*/g, ''));
			for (const name of m ? [m[1], m[2], q.operationName] : text ? [] : [q && q.operationName]) { const r = name && riskOf('POST', [String(name)]); if (r) { return r; } }
		}
	};
	const w = page.__anyagentHold = { waiting: [], dropped: [], allowed, off: false, drop: false, boxAt: 0, isBox: false, at: Date.now() };
	// (the page that is open stays when it is the address of a page that is not loaded)
	w.no = route => route.abort(route.request().isNavigationRequest() ? 'aborted' : 'blockedbyclient').catch(() => { });
	w.route = async route => {
		const go = () => route.continue().catch(() => { });
		try {
			const q = route.request(), method = q.method(), at = split(q.url());
			if (w.off || !at || method === 'GET' || method === 'HEAD' || method === 'OPTIONS') { return go(); }
			const own = split(page.url());
			// (statistics for other sites)
			if (q.resourceType() === 'ping' && !(own && own.host === at.host)) { return go(); }
			const parts = at.path.split('/').filter(p => p && !isId.test(p));
			let risk = riskOf(method, parts);
			if (!risk && method === 'POST' && /^(?:graphql|gql)$/i.test(parts[parts.length - 1] || '')) { try { risk = inGraphql(q.postData() || ''); } catch { } }
			if (!risk) { return go(); }
			if (w.allowed.includes(risk)) { w.sent = true; return go(); }
			const r = { route, risk, method, host: at.host, path: at.path };
			// (sent just before the message box opened; what comes later comes after its answer and waits)
			if (w.drop || Date.now() - w.boxAt < 300) { w.dropped.push(r); return w.no(route); }
			w.waiting.push(r);
		} catch { return w.no(route); }
	};
	// while a message box is open nothing can be asked about the page: what waits then is not sent
	w.box = d => {
		if (d.type() === 'beforeunload') { return; }
		w.boxAt = Date.now(); w.isBox = true;
		const out = w.waiting.splice(0);
		w.dropped.push(...out);
		out.forEach(r => w.no(r.route));
	};
	w.end = async send => {
		if (page.__anyagentHold === w) { page.__anyagentHold = undefined; }
		w.off = true;
		page.off('dialog', w.box);
		await Promise.all(w.waiting.splice(0).map(r => send ? r.route.continue().catch(() => { }) : w.no(r.route)));
		await page.unroute('**/*', w.route).catch(() => { });
	};
	page.on('dialog', w.box);
	await page.route('**/*', w.route);
	// AnyAgent's window is gone (loaded again, crashed): the page must not wait for ever
	(async () => {
		while (page.__anyagentHold === w) {
			await page.waitForTimeout(1000);
			if (w.isBox) {
				const at = w.boxAt;
				await page.evaluate(() => 1).catch(() => { }); // (answers when the message box is closed)
				if (w.isBox && w.boxAt === at) { w.isBox = false; w.at = Date.now() - 4500; }
			} else if (page.__anyagentHold === w && Date.now() - w.at > 6000) { await w.end(false); }
		}
	})().catch(() => { });
}`;

/** (page): AnyAgent is still there (the question is open). */
export const KEEP_HOLDING = `async (page) => { const w = page.__anyagentHold; if (w) { w.at = Date.now(); } }`;

/** (page, allowed): those the user allowed go on; gives the others that wait, and those that were not sent without a question. */
export const WAITING_REQUESTS = `async (page, allowed) => {
	const w = page.__anyagentHold; if (!w) { return { waiting: [], dropped: [], went: false }; }
	w.allowed = allowed; w.at = Date.now(); w.isBox = false;
	const about = r => ({ risk: r.risk, method: r.method, host: r.host, path: r.path });
	const go = w.waiting.filter(r => allowed.includes(r.risk));
	w.waiting = w.waiting.filter(r => !go.includes(r));
	go.forEach(r => r.route.continue().catch(() => { }));
	return { waiting: w.waiting.map(about), dropped: w.dropped.splice(0).map(about), went: go.length > 0 };
}`;

/** (page): what waits is not sent, nor what comes until the step is over. */
export const DROP_REQUESTS = `async (page) => { const w = page.__anyagentHold; if (w) { w.drop = true; w.waiting.splice(0).forEach(r => w.no(r.route)); } }`;

/** (page, allowed): what was stopped before the question may come again; now it is sent. */
export const DROP_NO_MORE = `async (page, allowed) => { const w = page.__anyagentHold; if (w) { w.allowed = allowed; w.drop = false; w.dropped = []; w.sent = false; } }`;

/** (page): nothing the user allowed was sent since then. */
export const NOTHING_SENT = `async (page) => { const w = page.__anyagentHold; return !!w && w.sent === false; }`;

/** (page): the user works on the page now: what comes from now on is the user's. */
export const FREE_REQUESTS = `async (page) => { const w = page.__anyagentHold; if (w) { w.off = true; } }`;

/** (page, send): the step is over. What still waits is not sent; `send`: the user did it, so it is. */
export const END_HOLD = `async (page, send) => { const w = page.__anyagentHold; if (w) { await w.end(send); } }`;

/** (page): waits a moment for what was allowed late. */
export const SETTLE = `async (page) => { await page.waitForLoadState('networkidle', { timeout: 3000 }).catch(() => { }); }`;

const ARROW_ID = 'anyagent-ai-arrow';

/** (page, selector): the AI's own small arrow goes to the element; it is only drawn, the page cannot be used through it. */
export const SHOW_ARROW = `async (page, sel) => {
	const l = page.locator(sel);
	await l.scrollIntoViewIfNeeded({ timeout: 500 });
	const b = await l.boundingBox({ timeout: 1000 });
	if (!b) { return; }
	await page.evaluate(async ([x, y]) => {
		if (document.visibilityState !== 'visible') { return; }
		const key = Symbol.for(${JSON.stringify(ARROW_ID)});
		let host = window[key];
		if (!host || !host.isConnected) {
			host = document.createElement('div');
			host.id = ${JSON.stringify(ARROW_ID)};
			host.setAttribute('aria-hidden', 'true');
			Object.assign(host.style, { all: 'initial', position: 'fixed', left: '0', top: '0', width: '0', height: '0', zIndex: '2147483647', pointerEvents: 'none', transition: 'transform 250ms ease-out', transform: 'translate(' + innerWidth / 2 + 'px,' + innerHeight / 2 + 'px)' });
			const root = host.attachShadow({ mode: 'closed' });
			const ns = 'http://www.w3.org/2000/svg';
			const svg = document.createElementNS(ns, 'svg');
			for (const [k, v] of [['width', '46'], ['height', '34'], ['viewBox', '0 0 46 34']]) { svg.setAttribute(k, v); }
			svg.style.display = 'block';
			const add = (n, a) => { const e = document.createElementNS(ns, n); for (const k of Object.keys(a)) { e.setAttribute(k, a[k]); } svg.appendChild(e); return e; };
			add('path', { d: 'M1 1 L1 17 L5.5 13 L8.5 20 L11.5 18.7 L8.5 12 L14.5 12 Z', fill: '#0e639c', stroke: '#ffffff', 'stroke-width': '1.2', 'stroke-linejoin': 'round' });
			add('rect', { x: '15', y: '17', width: '24', height: '15', rx: '4', fill: '#0e639c', stroke: '#ffffff', 'stroke-width': '1' });
			const t = add('text', { x: '27', y: '28.5', fill: '#ffffff', 'font-size': '11', 'font-family': 'sans-serif', 'font-weight': '700', 'text-anchor': 'middle' });
			t.textContent = 'AI';
			root.appendChild(svg);
			document.documentElement.appendChild(host);
			window[key] = host;
			host.getBoundingClientRect();
		}
		host.style.transform = 'translate(' + Math.round(x) + 'px,' + Math.round(y) + 'px)';
		await new Promise(r => setTimeout(r, 100));
	}, [b.x + b.width / 2, b.y + b.height / 2]);
}`;

/** (page, ms): takes the arrow away, at once or (CI-346: he talks and wants to see where it clicked) after a while without a new step. */
export const HIDE_ARROW = `async (page, ms) => { await page.evaluate(ms => { const e = document.getElementById(${JSON.stringify(ARROW_ID)}); if (!e) { return; } if (!ms) { e.remove(); return; } const at = e.style.transform; setTimeout(() => { if (e.style.transform === at) { e.remove(); } }, ms); }, ms || 0); }`;

/** (page): true as soon as the page answers. */
export const IS_ALIVE = `async (page) => { await page.evaluate(() => 1); return true; }`;

/** The steps of the AI: (page, selector, ...). */
export const STEPS = {
	open: `async (page, url) => { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); }`,
	click: `async (page, sel, double) => { const l = page.locator(sel); await (double ? l.dblclick({ timeout: 10000 }) : l.click({ timeout: 10000 })); }`,
	type: `async (page, sel, text, enter) => { const l = page.locator(sel); await l.fill(text, { timeout: 10000 }); if (enter) { await l.press('Enter', { timeout: 10000 }); } }`,
	select: `async (page, sel, option) => { await page.locator(sel).selectOption(option, { timeout: 10000 }); }`,
	key: `async (page, sel, key) => { await (sel ? page.locator(sel).press(key, { timeout: 10000 }) : page.keyboard.press(key)); }`,
	go: `async (page, where) => { const o = { waitUntil: 'domcontentloaded', timeout: 30000 }; await (where === 'back' ? page.goBack(o) : where === 'forward' ? page.goForward(o) : page.reload(o)); }`
} as const;
