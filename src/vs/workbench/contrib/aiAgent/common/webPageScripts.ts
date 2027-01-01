/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CARD_FIELD_WORDS, EXPIRY_FIELD_WORDS, SEARCH_FIELD_WORDS, SECRET_FIELD_WORDS } from './webRisk.js';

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

/** (page): what is in the fields for passwords, codes and card numbers, in every frame; undefined: a frame could not be read. */
export const READ_SECRETS = `async (page) => {
	const read = f => f.evaluate(() => {
		${HELPERS}
		const out = [];
		const walk = root => { for (const el of root.querySelectorAll('*')) { if (el.shadowRoot) { walk(el.shadowRoot); } if ((isText(el) || el.tagName === 'SELECT') && secret(el)) { const v = el.value !== undefined ? el.value : el.textContent; if (v) { out.push(String(v)); } } } };
		walk(document);
		return out;
	});
	const all = [];
	for (const f of page.frames()) {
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
		const common = { secret: isSecret, field, form: facts, dialog: dialogEl ? cut(dialogEl.innerText, 500) : undefined, heading, url };
		if (typed && key === 'Enter') {
			// Enter in a field sends its form: the same as its button
			if (el.tagName === 'TEXTAREA' || el.isContentEditable) { return { ...common, isField: false, names: [], submits: false, entersMessage: !el.closest('form') || !button }; }
			return form ? { ...common, isField: false, names: button ? namesOf(button) : [], submits: true, goes: sentTo(button) } : { ...common, isField: false, names: labelOf(el), submits: false, form: undefined };
		}
		const type = t.tagName === 'INPUT' ? t.type : '';
		const ticks = type === 'checkbox' || type === 'radio' || ['switch', 'checkbox', 'radio'].includes(t.getAttribute('role'));
		const isField = typed || isText(t) || t.tagName === 'SELECT' || t.tagName === 'OPTION' || ticks;
		const names = namesOf(t);
		if (key && key !== 'Enter' && key !== 'Space') { return { ...common, isField: true, names, submits: false }; }
		const submits = isSubmit(t) && !!form;
		const link = t.closest('a[href]');
		return { ...common, isField, atOnce: ticks && !button, names, submits, isButton: !link && (t.tagName === 'BUTTON' || ['button', 'submit', 'image'].includes(type) || t.getAttribute('role') === 'button'), goes: submits ? sentTo(t) : link ? address(link.getAttribute('href')) : undefined };
	};
	if (sel) { return page.locator(sel).evaluate(inPage, key, { timeout: 5000 }); }
	let frame = page.mainFrame();
	for (const f of page.frames()) {
		if (await f.evaluate(() => document.hasFocus() && !!document.activeElement && !['BODY', 'IFRAME', 'FRAME'].includes(document.activeElement.tagName)).catch(() => false)) { frame = f; }
	}
	const h = await frame.evaluateHandle(() => document.activeElement || document.body);
	return h.evaluate(inPage, key);
}`;

const ARROW_ID = 'anyagent-ai-arrow';

/** (page, selector): the AI's own small arrow goes to the element; it is only drawn, the page cannot be used through it. */
export const SHOW_ARROW = `async (page, sel) => {
	const l = page.locator(sel);
	await l.scrollIntoViewIfNeeded({ timeout: 3000 });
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
		await new Promise(r => setTimeout(r, 300));
	}, [b.x + b.width / 2, b.y + b.height / 2]);
}`;

/** (page): takes the arrow away. */
export const HIDE_ARROW = `async (page) => { await page.evaluate(() => { const e = document.getElementById(${JSON.stringify(ARROW_ID)}); if (e) { e.remove(); } }); }`;

/** The steps of the AI: (page, selector, ...). */
export const STEPS = {
	open: `async (page, url) => { await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 }); }`,
	click: `async (page, sel, double) => { const l = page.locator(sel); await (double ? l.dblclick({ timeout: 10000 }) : l.click({ timeout: 10000 })); }`,
	type: `async (page, sel, text, enter) => { const l = page.locator(sel); await l.fill(text, { timeout: 10000 }); if (enter) { await l.press('Enter', { timeout: 10000 }); } }`,
	select: `async (page, sel, option) => { await page.locator(sel).selectOption(option, { timeout: 10000 }); }`,
	key: `async (page, sel, key) => { await (sel ? page.locator(sel).press(key, { timeout: 10000 }) : page.keyboard.press(key)); }`,
	go: `async (page, where) => { const o = { waitUntil: 'domcontentloaded', timeout: 30000 }; await (where === 'back' ? page.goBack(o) : where === 'forward' ? page.goForward(o) : page.reload(o)); }`
} as const;
