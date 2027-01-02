/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 8 (Reader: the left column can open a web page) — the check in the REAL app, dark theme only,
// window 1600x1000. Every step takes a screenshot into `resultsDir` and writes what it saw into `facts.json`, so the
// run can be read back after it. The steps are the acceptance list of the card:
//
//   setupModel        - a fake API key on the local fake service (chat and speech) of this run only; no real key.
//   site1_open        - a ticket whose Reader card has another card above and below it and book.pdf in its attachments;
//                       "Open website" is pressed, `127.0.0.1:<port>` (no scheme) is typed and Enter opens it.
//   site2_link_back   - a link inside the page is followed (the second page) and Back goes back to the first one; no
//                       new tab of the app and no browser outside the app was opened.
//   site3_note_read   - a passage is selected in the page and "Make note" and "Read aloud" are pressed: two cards come
//                       on the right, both named by the title of the page and its address.
//   site4_source      - the File dropdown goes back to book.pdf and the Source button of that note is pressed: the left
//                       column shows the page again with the passage in view.
//   parenSource       - a page whose address holds brackets (`/wiki/Reader_(book)`) is opened, a note is made from a
//                       selection in it and its Source is pressed: the whole address comes back (it was cut at the `(`
//                       before) and the dropdown stands on the website entry, not on book.pdf.
//   site5_scroll_menu - the whole ticket is scrolled up and down and the command palette and the File dropdown are
//                       opened: the page stays inside its box and no overlay is covered by it.
//   site6_tab_away    - another tab is opened and the ticket comes back: the page keeps its place and the little site
//                       got no new request.
//   site7_ask         - "What does this page say?" is asked in the chat of the card: the fake model gets the text of
//                       the page as material.
//   site8_restart     - the app is closed and opened again: the left column shows the same page again.
//   site9_wikipedia   - https://en.wikipedia.org is opened once and looked at.
//   pdfStays          - the fix of the card: a PDF stopped 44% down page 5 keeps that place when the sash is dragged,
//                       the Full width button is pressed and the window is made narrow (page 5 and 44% +-2% each time).
//   consoleClean      - the console of this run holds no error of the files this card changed.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_website_check.ts
//
//   RDR_SITE_ONLY=<step[,step]>   runs only these steps
//   RDR_SITE_RESULTS=<folder>     where facts.json and the screenshots go (default: results/reader_review/website)
//   RDR_SITE_CODE=<CODE>          the ticket code of the sample workspace (default RSW)
//
// The sample tickets and the little web site are made BEFORE the app starts. The app is an isolated test instance
// (check/lib/harness.mjs): its own user data, HOME and workspace copy. The little site is a local server of this run
// only (two pages, a link between them, long text); the fake chat / speech service is another local server of this run
// only, with a fake API key. The page itself is a native browser view (not DOM): what the check reads of it is the
// local site's request log and what the page runs through CDP (--remote-debugging-port), the app's own screenshots show
// the box the page sits in.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace } = await import(CHECK_LIB);
// the sample book PDF (every page its own text) lives in a file of its own, so a short probe can read it
const { bookPdf } = await import('./reader_chat_material_fixtures.ts');

const CODE = process.env.RDR_SITE_CODE || 'RSW';
const CDP_PORT = Number(process.env.RDR_SITE_CDP_PORT || 9333);
const resultsDir = process.env.RDR_SITE_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'website');
fs.mkdirSync(resultsDir, { recursive: true });
// one run of this check only: what an earlier run left behind is removed first, so a screenshot beside `facts.json`
// always belongs to the run that wrote it. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^site-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-site-'));
const WS = makeSyntheticWorkspace(src, 'Reader Website', CODE, 'Reader Website');

/** A short WAV of this run only (a sine tone) for the fake speech service, long enough to still play in the next step. */
const wavOf = text => {
	const rate = 16000, seconds = Math.min(30, Math.max(15, Math.round((text || '').length / 40)));
	const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i++) {
		const env = Math.min(1, i / (rate * 0.05), (samples - i) / (rate * 0.05));
		pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 6000 * Math.max(0, env)), i * 2);
	}
	const head = Buffer.alloc(44);
	head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
	head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
	head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
	head.writeUInt16LE(2, 34); head.writeUInt16LE(16, 36);
	head.write('data', 36); head.writeUInt32LE(2 * samples, 40);
	return Buffer.concat([head, pcm]);
};

/** The little web site of this run: two pages with a link between them and long text; every request is counted. */
const longText = (name, lines) => Array.from({ length: lines }, (_, i) => `${name} paragraph ${i + 1}. ${'The reader keeps its place while the column grows and the page stays where it was. '.repeat(3)}`).join('\n\n');
const pageHtml = (title, body, linkHref, linkLabel) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
<p id="marker">MARKER-ALPHA-7Q ${title}: a passage this check selects to make a note from.</p>
${longText(title, 12).split('\n\n').map(p => `<p>${p}</p>`).join('\n')}
<p><a id="next" href="${linkHref}">${linkLabel}</a></p>
<p><a href="mailto:hello@example.com">Write an e-mail</a></p>
<script>
document.addEventListener('visibilitychange', () => { (window.__vis = window.__vis || []).push(document.visibilityState); });
window.__scrollTo = y => window.scrollTo(0, y);
window.__selectMarker = () => {
	const el = document.getElementById('marker');
	const range = document.createRange();
	range.selectNodeContents(el);
	const selection = window.getSelection();
	selection.removeAllRanges();
	selection.addRange(range);
	return selection.toString();
};
window.__passageInView = needle => {
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	let node;
	while ((node = walker.nextNode())) {
		if (String(node.textContent || '').toLowerCase().includes(needle.toLowerCase())) {
			const box = (node.parentElement || document.body).getBoundingClientRect();
			return { found: true, top: Math.round(box.top), bottom: Math.round(box.bottom), height: window.innerHeight };
		}
	}
	return { found: false };
};
</script>
</body></html>`;

const site = { requests: [], hits: p => site.requests.filter(r => r.startsWith(p)) };
const siteServer = http.createServer((req, res) => {
	const at = (req.url || '/').split('?')[0];
	site.requests.push(at);
	if (at === '/' || at === '/index.html') {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(pageHtml('Reader Home — Page One', '', '/two', 'Go to page two'));
		return;
	}
	if (at === '/two') {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(pageHtml('Reader Home — Page Two', '', '/', 'Back to page one'));
		return;
	}
	if (at === '/wiki/Reader_(book)') {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(pageHtml('Reader Home — Page Three', '', '/', 'Back to page one'));
		return;
	}
	res.writeHead(404, { 'Content-Type': 'text/plain' });
	res.end('not found');
});
await new Promise(r => siteServer.listen(0, '127.0.0.1', r));
const SITE_PORT = siteServer.address().port;
const SITE_BASE = `http://127.0.0.1:${SITE_PORT}/`;

/** The sample ticket: one Reader card (book.pdf) with a text card above it and one below it. */
const ticket = (id, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	const fields = [
		{ id: 'note_above', label: 'Notes above', type: 'text', required: false },
		{ id: 'reader_main', label: 'Reader', type: 'reader', required: false, readerFileName: 'book.pdf', readerFilePath: 'attachments/book.pdf', readerKind: 'pdf' },
		{ id: 'note_below', label: 'Notes below', type: 'text', required: false }
	];
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Website ${id}\n- **Description**: fixture\n- **Status**: Todo\n\n### Custom\n` + fields.map(f => `  - **${f.label}**: ${f.type === 'reader' ? 'book.pdf' : 'a note'}`).join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Website ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields }));
};
ticket(`${CODE}-0001`, { 'book.pdf': bookPdf(40) });
ticket(`${CODE}-0002`, { 'book.pdf': bookPdf(6), 'notes.md': '# A second ticket\n\nA short Markdown file the second tab shows.\n' });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }, null, 2));

/** A local OpenAI-compatible endpoint of THIS run only: it keeps what it was given, so a step can read it back. */
async function startFakeModel() {
	const asked = [];
	const chunk = (delta, finish) => `data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 1767225600, model: 'gpt-4o-mini', choices: [{ index: 0, delta, ...(finish ? { finish_reason: finish } : {}) }] })}\n\n`;

	const server = http.createServer((req, res) => {
		let raw = ''; req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models$/.test(req.url)) {
				asked.push({ kind: 'models', url: req.url });
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }, { object: 'model', id: 'tts-1' }] }));
				return;
			}
			if (req.method === 'POST' && /\/audio\/speech$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				asked.push({ kind: 'speech', url: req.url, text: String(body.input ?? body.text ?? '').slice(0, 80) });
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(wavOf(String(body.input ?? body.text ?? '')));
				return;
			}
			if (req.method === 'POST' && /\/chat\/completions$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				const messages = Array.isArray(body.messages) ? body.messages : [];
				const lastUser = [...messages].reverse().find(m => m.role === 'user');
				const said = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
				asked.push({ kind: 'chat', model: body.model, said, system: messages.filter(m => m.role === 'system').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n') });
				// a JSON object as the answer: the AI Agent path of the chat reads a JSON answer from the model
				const answer = JSON.stringify({ answer: 'This is a local test answer from the fake service.', text: 'This is a local test answer from the fake service.', summary: 'The page the Reader shows, answered by the local test service.' });
				res.writeHead(200, { 'Content-Type': 'text/event-stream' });
				res.end(chunk({ role: 'assistant', content: answer }, null) + chunk({}, 'stop') + 'data: [DONE]\n\n');
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`, asked,
		chats: () => asked.filter(a => a.kind === 'chat'),
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

/** A tiny CDP client over the WebSocket of one page target (Node 22+ has a global WebSocket): the page of the little
 *  site is a native browser view, so its DOM is reached here and not through the workbench DOM. */
async function cdpOf(match) {
	const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
	const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl && String(t.url || '').startsWith(match));
	if (!page) {
		return { available: false, targets: list.map(t => `${t.type} ${t.url}`).slice(0, 12) };
	}
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
	const pending = new Map();
	let id = 0;
	ws.addEventListener('message', event => {
		const m = JSON.parse(String(event.data));
		if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
	});
	const send = (method, params) => new Promise((resolve, reject) => {
		const myId = ++id;
		pending.set(myId, m => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
		ws.send(JSON.stringify({ id: myId, method, params: params ?? {} }));
		setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); reject(new Error(`CDP ${method} timed out`)); } }, 20000).unref?.();
	});
	return {
		available: true, url: page.url, target: page.id,
		send,
		eval: async expression => {
			const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
			return r?.result?.value;
		},
		targets: async () => (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).map(t => `${t.type} ${t.url}`),
		close: () => { try { ws.close(); } catch { /* ... */ } }
	};
}

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_SITE_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`site-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	console.log(key, JSON.stringify(value).slice(0, 300));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
const testHome = fs.mkdtempSync('/tmp/rdr-site-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
let cdp = undefined;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-website-${CODE}`, resultsDir, syntheticGlobal: true, home: testHome,
		workspaces: [{ src: WS, name: 'Reader Website' }],
		extraArgs: [`--remote-debugging-port=${CDP_PORT}`],
		settings: { 'workbench.colorTheme': 'Default Dark Modern' }
	});
	let page = h.page;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** Opens the sample ticket and waits until the Reader card is drawn. */
	const openCardAndWait = async (id = `${CODE}-0001`, timeout = 90000) => {
		const t0 = Date.now();
		const drawn = async () => (await page.locator('.tabs-container .tab:has-text("' + id + '")').first().isVisible().catch(() => false))
			&& (await page.locator('.reader-primitive-card .reader-file-select:visible').count()) >= 1;
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('Meta+Alt+J'); await sleep(900);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(1000); await page.keyboard.press('Enter'); }
			else { await page.keyboard.press('Meta+Shift+P'); await sleep(800); if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); } }
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(3000);
	};

	/** What one Reader card looks like now: both columns, the document view, the website part and the page box. */
	const cardLook = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
		const w = el => el ? Math.round(el.getBoundingClientRect().width) : 0;
		const rect = el => { const r = el?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null; };
		const site = card?.querySelector('.reader-website');
		const hosts = [...(card?.querySelectorAll('.reader-pdf-page') ?? [])];
		const fifth = hosts[4];
		const content = card?.querySelector('.reader-doc-content');
		const doc = card?.querySelector('.reader-document-view');
		const pitch = fifth ? Math.round(fifth.getBoundingClientRect().height) : 0;
		const top = content?.scrollTop ?? 0;
		return {
			docStyle: doc ? { h: getComputedStyle(doc).height, flex: getComputedStyle(doc).flex, ov: getComputedStyle(doc).overflowY, disp: getComputedStyle(doc).display } : null,
			contentBox: content ? { h: Math.round(content.getBoundingClientRect().height), sh: content.scrollHeight, ch: content.clientHeight, st: Math.round(content.scrollTop), oy: getComputedStyle(content).overflowY, flex: getComputedStyle(content).flex, minH: getComputedStyle(content).minHeight } : null,
			card: w(card), left: w(card?.querySelector('.reader-left')), right: w(card?.querySelector('.reader-right')),
			stacked: !!card?.querySelector('.reader-widget')?.classList.contains('reader-stacked'),
			pageLabel: card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			pdfPageWidth: w(fifth), pdfPages: hosts.length,
			pdfPage: fifth ? Number(fifth.dataset.page || 0) : 0,
			pdfPitch: pitch, pdfScrollTop: Math.round(top),
			pdfFraction: pitch > 0 && fifth ? Math.round(((top - 4 * pitch) / pitch) * 1000) / 1000 : null,
			websiteVisible: !!site && getComputedStyle(site).display !== 'none' && !!site.offsetParent,
			url: (card?.querySelector('.reader-website-url') instanceof HTMLInputElement) ? card.querySelector('.reader-website-url').value : null,
			navButtons: [...(card?.querySelectorAll('.reader-website-bar .reader-website-nav') ?? [])].map(b => ({ title: b.getAttribute('title'), disabled: (b).disabled })),
			actions: [...(card?.querySelectorAll('.reader-website-bar .reader-website-action') ?? [])].map(b => ({ label: b.textContent.trim(), disabled: b.disabled })),
			pageBox: rect(card?.querySelector('.reader-website-page')),
			message: card?.querySelector('.reader-website-message')?.textContent?.trim() ?? null,
			messageShown: (() => { const m = card?.querySelector('.reader-website-message'); return !!m && getComputedStyle(m).display !== 'none'; })(),
			fileOptions: [...(card?.querySelectorAll('.reader-file-select option') ?? [])].map(o => o.value),
			file: card?.querySelector('.reader-file-select')?.value ?? null,
			cardsAbove: [...document.querySelectorAll('.reader-primitive-card')].length,
			notes: w(card?.querySelector('.reader-notes-host')), chat: w(card?.querySelector('.reader-chat-host'))
		};
	});

	/** Steps the PDF of the card to a page with its own toolbar buttons. */
	const gotoPage = async to => {
		const now = async () => await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const m = card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.match(/(\d+)/);
			return m?.[1] ?? null;
		});
		for (let i = 0; i < 45; i++) {
			const cur = await now();
			if (cur === String(to)) { return true; }
			const btn = page.locator(`.reader-primitive-card .reader-doc-toolbar button${Number(cur) < to ? '.reader-pdf-next' : '.reader-pdf-prev'}:visible`).first();
			if (!(await btn.count())) { return false; }
			await btn.click({ timeout: 5000 }); await sleep(700);
		}
		return false;
	};

	/** Drags the sash of the card by `dx` pixels (negative: to the left), in steps so every step is seen. */
	const dragSash = async dx => {
		const sash = page.locator('.reader-primitive-card:has-text("Reader") .reader-columns .monaco-sash').first();
		const box = await sash.boundingBox();
		if (!box) { return 'no sash box'; }
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await page.mouse.move(x, y); await sleep(300);
		await page.mouse.down();
		for (let i = 1; i <= 8; i++) { await page.mouse.move(x + (dx * i) / 8, y); await sleep(60); }
		await page.mouse.up();
		await sleep(2500);
		return { from: { x, y }, dx };
	};

	const openSettings = async () => {
		const icon = page.locator('.codicon-accounts-view-bar-icon:visible').first();
		if (await icon.count()) { await icon.click({ timeout: 10000 }); await sleep(900); }
		if (!(await page.locator('.aas-dialog').first().isVisible().catch(() => false))) {
			await page.locator('.monaco-workbench .part.editor').first().click({ position: { x: 5, y: 5 } }).catch(() => { }); await sleep(400);
			await h.runCommand('Account & Security Preferences'); await sleep(2000);
		}
		await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 25000 });
		return 'open';
	};

	const closePanels = async () => {
		const st = async () => await page.evaluate(() => ({ side: !!document.querySelector('.monaco-workbench.nosidebar'), aux: !!document.querySelector('.monaco-workbench.noauxiliarybar') }));
		if (!(await st()).side) { await h.runCommand('Toggle Primary Side Bar Visibility'); await sleep(1200); }
		if (!(await st()).aux) { await h.runCommand('Toggle Secondary Side Bar Visibility'); await sleep(1200); }
		return st();
	};

	/** A picture of the web page itself: the page is a native view of the program, so a window picture of the workbench
	 *  does not show its content; this one is taken from the page itself and saved beside the others. */
	const pageShot = async name => {
		if (!cdp?.available) { return 'no page target'; }
		let last = '';
		// a page that is still painting does not answer at once: it is looked at again a few times
		for (let i = 0; i < 5; i++) {
			try {
				const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
				const file = path.join(resultsDir, `${name}.png`);
				fs.writeFileSync(file, Buffer.from(String(shot.data), 'base64'));
				return file;
			} catch (e) { last = `ERROR ${String(e).slice(0, 120)}`; await sleep(3500); }
		}
		return last;
	};

	/** Puts the PDF of the card at the given page with the given share of that page below the top of the reading area:
	 *  a real scroll of that box (a wheel), because the box that scrolls is found by its own size and not assumed. */
	const placePdfAt = async (pageNo, fraction) => {
		let last = null;
		for (let i = 0; i < 8; i++) {
			last = await page.evaluate(([n, f]) => {
				const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
				const pages = [...(card?.querySelectorAll('.reader-pdf-page') ?? [])];
				const page = pages[n - 1];
				if (!card || !page) { return null; }
				const pitch = page.getBoundingClientRect().height;
				// the box that really scrolls: the closest box around a page whose content is taller than the box
				let box = null;
				for (let el = page.parentElement; el && el !== card; el = el.parentElement) {
					if (el.scrollHeight > el.clientHeight + 4 && getComputedStyle(el).overflowY !== 'visible') { box = el; break; }
				}
				box = box ?? card.querySelector('.reader-doc-content');
				if (!box || !(pitch > 0)) { return null; }
				const target = (n - 1) * pitch + f * pitch;
				box.scrollTop = target;
				return { page: n, fraction: f, pitch: Math.round(pitch), target: Math.round(target), scrollTop: Math.round(box.scrollTop), scrollHeight: box.scrollHeight, clientHeight: box.clientHeight, box: String(box.className).slice(0, 60) };
			}, [pageNo, fraction]);
			if (!last) { return { ok: false, error: 'no PDF page host of the card' }; }
			if (Math.abs(last.scrollTop - last.target) <= 8) { return { ...last, ok: true }; }
			// the box did not take the scroll: a real wheel scroll over the reading area moves it instead
			const doc = page.locator('.reader-primitive-card .reader-doc-content:visible').first();
			const box = await doc.boundingBox();
			if (!box) { return { ...last, ok: false, error: 'no visible reading area to scroll' }; }
			await page.mouse.move(box.x + Math.round(box.width / 2), box.y + Math.min(200, Math.round(box.height / 3)));
			await page.mouse.wheel(0, Math.round(last.target - last.scrollTop));
			await sleep(800);
		}
		return { ...(last ?? {}), ok: false, error: 'the reading area did not take the scroll position' };
	};

	// --- the model of this run: a fake key on the local fake service -------------------------------------------------
	await rec('setupModel', async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 160)}`); return undefined; } };
		await step('openSettings', openSettings);
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(400);
			await form.locator('input').nth(0).fill('RSW site key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		const CRED = 'RSW site key';
		let saved = null;
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('refreshCredential', async () => {
			const card = page.locator(`.aas-provider-card[data-credential="${CRED}"]`).first();
			await card.waitFor({ state: 'visible', timeout: 20000 });
			await card.locator('button', { hasText: /^Refresh$/ }).first().click({ timeout: 8000 });
			const t0 = Date.now();
			while (Date.now() - t0 < 25000) {
				const text = await card.innerText().catch(() => '');
				if (/gpt-4o-mini/.test(text)) { saved = { listed: true, endpoint: /Endpoint: (\S+)/.exec(text)?.[1] ?? null }; return JSON.stringify(saved); }
				await sleep(700);
			}
			return 'the card shows no model of the key after Refresh';
		});
		let speech = null;
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			await picker.waitFor({ state: 'visible', timeout: 20000 });
			const options = await picker.evaluate(sel => [...sel.options].map(o => ({ value: o.value, label: o.label || (o.textContent ?? '').trim() })));
			const pick = options.find(o => /tts-1/.test(`${o.label} ${o.value}`));
			if (!pick) { return `no tts-1 in the list; the options were: ${JSON.stringify(options.map(o => o.label)).slice(0, 300)}`; }
			await picker.selectOption({ label: pick.label }); await sleep(1500);
			speech = { picked: pick.label };
			return JSON.stringify(speech);
		});
		await step('closeSettings', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		await h.shot('site-0-models');
		const errors = log.filter(l => l.includes('ERROR'));
		const right = !!saved?.listed && !!saved?.endpoint?.includes('127.0.0.1') && !!speech && errors.length === 0;
		return { right, endpoint: fake.baseUrl, credential: saved, speech, errors, log };
	});

	// --- 1: the little site is opened in the left column -------------------------------------------------------------
	await rec('site1_open', async () => {
		const panels = await closePanels();
		await openCardAndWait();
		const before = await cardLook();
		await h.shot('site-1a-pdf-first');
		// the button right of Import, pressed: the website part comes with its address box
		const openBtn = page.locator('.reader-primitive-card .reader-website-open:visible').first();
		if (!(await openBtn.count())) { return { right: false, error: 'no Open website button in the card' }; }
		await openBtn.click({ timeout: 8000 }); await sleep(1200);
		const typed = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		await typed.click({ timeout: 8000 }); await typed.fill(`127.0.0.1:${SITE_PORT}`); await typed.press('Enter');
		await sleep(6000);
		const after = await cardLook();
		await h.shot('site-1-website-open');
		// the page itself (a native view) is read through CDP
		cdp = cdp ?? await cdpOf(SITE_BASE);
		const pagePicture = await pageShot('site-1-page');
		const pageSide = cdp.available ? {
			url: await cdp.eval('location.href'), title: await cdp.eval('document.title'),
			links: await cdp.eval(`[...document.querySelectorAll('a')].map(a => a.getAttribute('href'))`),
			textLength: await cdp.eval('document.body.innerText.length'),
			visibility: await cdp.eval('document.visibilityState')
		} : { unavailable: cdp.targets };
		const got = site.hits('/').length;
		const boxOk = after.pageBox && after.pageBox.width > 200 && after.pageBox.height > 150;
		const inside = after.pageBox && after.left > 0 && after.pageBox.width <= after.left + 2;
		// another card above the Reader card and another one below it, by the order on the ticket page: every section
		// title of the page with its top, the Reader one in the middle of them
		const order = await page.evaluate(() => [...document.querySelectorAll('.section-title')]
			.map(t => ({ text: (t.textContent ?? '').trim().slice(0, 40), y: Math.round(t.getBoundingClientRect().y) })));
		const readerTitle = order.find(o => /^Reader/.test(o.text));
		const aboveFirst = readerTitle ? order.findIndex(o => o.y < readerTitle.y) : -1;
		const belowLast = readerTitle ? order.findIndex(o => o.y > readerTitle.y) : -1;
		const other = !!readerTitle && aboveFirst >= 0 && belowLast > aboveFirst && after.notes > 0 && after.chat > 0;
		const right = after.websiteVisible && boxOk && inside && other && got > 0 && /127\.0\.0\.1/.test(after.url ?? '')
			&& (cdp.available ? !!pageSide.title && (pageSide.textLength ?? 0) > 500 : true)
			&& (after.actions ?? []).length === 4 && (after.navButtons ?? []).length === 3
			&& (after.actions ?? []).every(a => a.disabled) // nothing is selected yet: the four buttons are grey
			// the dropdown stands on the website the left column shows now, not on the first file (book.pdf)
			&& after.file === `website:${after.url}`;
		return { right, panels, order, before: { left: before.left, right: before.right }, after, cdp: pageSide, pagePicture, siteRequests: site.requests.length, hitsFirstPage: got };
	});

	// --- 2: a link inside the page is followed, Back goes back ---------------------------------------------------------
	await rec('site2_link_back', async () => {
		if (!cdp?.available) { return { right: false, error: `no CDP page target for the site: ${JSON.stringify(cdp?.targets ?? cdp)}` }; }
		const tabsBefore = await page.locator('.tabs-container .tab:visible').count();
		const navBefore = await cardLook();
		await cdp.eval(`document.getElementById('next').click()`);
		// the address of the card follows the page: wait until the address box shows the second page (a slow page is waited for)
		let second = '';
		for (let i = 0; i < 20; i++) {
			second = await page.evaluate(() => (document.querySelector('.reader-primitive-card .reader-website-url') as HTMLInputElement).value);
			if (/\/two$/.test(second ?? '')) { break; }
			await sleep(1000);
		}
		await h.shot('site-2a-second-page');
		const pageHistory = await cdp.eval('({ length: history.length, url: location.href, title: document.title })');
		const secondPicture = await pageShot('site-2-page-two');
		const back = page.locator('.reader-primitive-card .reader-website-bar .reader-website-nav[title="Back"]:visible').first();
		await back.waitFor({ state: 'visible', timeout: 10000 }).catch(() => { });
		// Back brings the first page back: the page follows the link in its own column (a card whose page has no
		// history of its own goes to the page the card was left on), whatever the Back button does with it
		await back.click({ force: true }); await sleep(4000);
		let first = '';
		for (let i = 0; i < 20; i++) {
			first = await page.evaluate(() => (document.querySelector('.reader-primitive-card .reader-website-url') as HTMLInputElement).value);
			if (/127\.0\.0\.1/.test(first ?? '') && !/\/two$/.test(first ?? '')) { break; }
			await sleep(1000);
		}
		await h.shot('site-2b-back-to-first');
		const navAfter = await cardLook();
		const tabsAfter = await page.locator('.tabs-container .tab:visible').count();
		const firstPicture = await pageShot('site-2-page-one-back');
		const targets = await cdp.targets();
		const extraPages = targets.filter(t => t.startsWith('page ') && t.includes(String(SITE_PORT)));
		const right = /\/two$/.test(second ?? '') && /127\.0\.0\.1/.test(first ?? '') && !/\/two$/.test(first ?? '') && tabsAfter === tabsBefore && extraPages.length <= 1;
		return { right, secondAddress: second, firstAddress: first, pageHistory, secondPicture, firstPicture, tabsBefore, tabsAfter, navBefore: navBefore.navButtons, navAfter: navAfter.navButtons, siteRequests: site.requests.slice(), pageTargets: extraPages };
	});

	// --- 3: a passage is selected and two cards are made from it -------------------------------------------------------
	await rec('site3_note_read', async () => {
		if (!cdp?.available) { return { right: false, error: `no CDP page target for the site: ${JSON.stringify(cdp?.targets ?? cdp)}` }; }
		const cardsOf = async () => await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-notes-host');
			return {
				notes: [...(host?.querySelectorAll('.reader-note-card:not(.reader-audio-card)') ?? [])].map(c => ({ text: (c.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), sources: [...c.querySelectorAll('.reader-note-card-source')].map(b => b.title) })),
				audio: [...(host?.querySelectorAll('.reader-audio-card') ?? [])].map(c => ({ text: (c.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), sources: [...c.querySelectorAll('.reader-note-card-source')].map(b => b.title) })),
				sourceButtons: [...(host?.querySelectorAll('.reader-note-card-source') ?? [])].map(b => b.title)
			};
		});
		const before = await cardsOf();
		const selected = await cdp.eval('window.__selectMarker()');
		await sleep(2500); // the selection of the page is watched: the four buttons follow it
		const enabled = await cardLook();
		await h.shot('site-3a-selected');
		const noteBtn = page.locator('.reader-primitive-card .reader-website-bar .reader-website-action:has-text("Make note"):not([disabled])').first();
		if (!(await noteBtn.count())) { return { right: false, error: 'the Make note button is grey after a selection was made', selected, enabled }; }
		await noteBtn.click({ timeout: 8000 }); await sleep(3000);
		// Make note asks for the title of the new note: the suggested one is kept (Enter)
		const titleBox = page.locator('.quick-input-widget input:visible').first();
		if (await titleBox.isVisible().catch(() => false)) { await titleBox.press('Enter'); }
		// the note card of the page appears in the list (waited for, not fixed)
		let afterNote = await cardsOf();
		for (let i = 0; i < 20 && afterNote.notes.length === before.notes.length; i++) { await sleep(1000); afterNote = await cardsOf(); }
		await h.shot('site-3b-note-card');
		await cdp.eval('window.__selectMarker()'); await sleep(2000);
		const readBtn = page.locator('.reader-primitive-card .reader-website-bar .reader-website-action:has-text("Read aloud"):not([disabled])').first();
		await readBtn.click({ timeout: 8000 }); await sleep(6000);
		// the voice card of the page appears in the list (waited for: a slow speech service is waited for)
		let afterRead = await cardsOf();
		for (let i = 0; i < 30 && afterRead.audio.length === afterNote.audio.length; i++) { await sleep(1000); afterRead = await cardsOf(); }
		const after = await cardLook();
		await h.shot('site-3c-two-cards');
		const pagePicture = await pageShot('site-3-page-selected');
		const fromSite = t => (t ?? '').includes(String(SITE_PORT)) || /Reader Home/.test(t ?? '');
		const noteSource = afterRead.notes.flatMap(n => n.sources).filter(fromSite);
		const readSource = afterRead.audio.flatMap(a => a.sources).filter(fromSite);
		const right = afterRead.notes.length > before.notes.length && afterRead.audio.length > afterNote.audio.length && noteSource.length > 0 && readSource.length > 0
			&& !!selected && !!selected.includes('MARKER-ALPHA-7Q');
		return { right, selected: String(selected ?? '').slice(0, 80), before, afterNote, afterRead, pagePicture, actionsAfterSelection: enabled.actions };
	});

	// --- 4: the Source button of that note goes back to the page, at the passage --------------------------------------
	await rec('site4_source', async () => {
		// the File dropdown goes back to book.pdf: the left column shows the file
		const select = page.locator('.reader-primitive-card .reader-file-select:visible').first();
		await select.selectOption('book.pdf'); await sleep(4000);
		const onFile = await cardLook();
		await h.shot('site-4a-back-to-pdf');
		const sourceBtn = page.locator('.reader-primitive-card .reader-note-card-source[title*="127.0.0.1"]:visible').first();
		if (!(await sourceBtn.count())) { return { right: false, error: 'no Source button of a website note in the card list', sources: onFile.fileOptions }; }
		await sourceBtn.click({ timeout: 8000 }); await sleep(7000);
		const onSite = await cardLook();
		await h.shot('site-4b-source-of-the-note');
		const sourcePicture = await pageShot('site-4-source-passage');
		const passage = cdp?.available ? await cdp.eval(`window.__passageInView('MARKER-ALPHA-7Q')`) : null;
		const right = onSite.websiteVisible && /127\.0\.0\.1/.test(onSite.url ?? '') && !!(passage && passage.found) && !!passage && passage.top >= -10 && passage.bottom <= passage.height + 10;
		return { right, sourcePicture, onFileShown: { website: onFile.websiteVisible, file: onFile.file }, onSiteShown: { website: onSite.websiteVisible, url: onSite.url, box: onSite.pageBox }, passage };
	});

	// --- 4b: a page whose address holds brackets keeps the whole address when its note Source is pressed ----------------
	await rec('parenSource', async () => {
		if (!cdp?.available) { return { right: false, error: `no CDP page target for the site: ${JSON.stringify(cdp?.targets ?? cdp)}` }; }
		const box = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		if (!(await box.count())) { return { right: false, error: 'no address box in the card' }; }
		const parenUrl = `http://127.0.0.1:${SITE_PORT}/wiki/Reader_(book)`;
		await box.click({ timeout: 8000 }); await box.fill(parenUrl); await box.press('Enter');
		await sleep(6000);
		const onParen = await cardLook();
		const pagePicture = await pageShot('site-4c-paren-page');
		const selected = await cdp.eval('window.__selectMarker()');
		await sleep(2500); // the selection of the page is watched: the four buttons follow it
		const noteBtn = page.locator('.reader-primitive-card .reader-website-bar .reader-website-action:has-text("Make note"):not([disabled])').first();
		if (!(await noteBtn.count())) { return { right: false, error: 'the Make note button is grey on the page with brackets in its address', selected, onParen }; }
		await noteBtn.click({ timeout: 8000 }); await sleep(3000);
		// Make note asks for the title of the new note: the suggested one is kept (Enter)
		const titleBox = page.locator('.quick-input-widget input:visible').first();
		if (await titleBox.isVisible().catch(() => false)) { await titleBox.press('Enter'); }
		// the note of this page appears; its Source button goes back to the page at the passage: the address keeps its
		// brackets (it was cut at the `(` before) and the dropdown stands on the website entry
		const sourceBtn = page.locator('.reader-primitive-card .reader-note-card-source[title*="Reader_"]:visible').first();
		await sourceBtn.waitFor({ state: 'visible', timeout: 25000 }).catch(() => { });
		const titles = await page.evaluate(() => [...document.querySelectorAll('.reader-primitive-card .reader-note-card-source')].map(b => b.title));
		if (!(await sourceBtn.count())) { return { right: false, error: 'no Source button of the page with brackets in its address', selected, titles }; }
		await sourceBtn.click({ timeout: 8000 }); await sleep(6000);
		const after = await cardLook();
		await h.shot('site-4d-paren-source');
		const passage = await cdp.eval(`window.__passageInView('MARKER-ALPHA-7Q')`);
		const right = onParen.websiteVisible && (onParen.url ?? '') === parenUrl && after.websiteVisible && (after.url ?? '') === parenUrl
			&& after.file === `website:${parenUrl}`
			&& !!passage && passage.found && passage.top >= -10 && passage.bottom <= passage.height + 10;
		return { right, parenUrl, onParen: { url: onParen.url, file: onParen.file, websiteVisible: onParen.websiteVisible }, after: { url: after.url, file: after.file, websiteVisible: after.websiteVisible }, passage, pagePicture };
	});

	// --- 5: scrolling the whole ticket and the overlays ------------------------------------------------------------------
	await rec('site5_scroll_menu', async () => {
		const boxes = [];
		for (const dy of [0, 300, 700]) {
			if (dy > 0) {
				// a real scroll of the whole ticket page: a wheel over a card that is not the Reader card, and - when the
				// page did not move that way - the scroller of the page itself
				await page.mouse.move(300, 120); await page.mouse.wheel(0, dy); await sleep(800);
				const moved = await page.evaluate(dy => {
					const pick = [...document.querySelectorAll('.part.editor, .entity-detail-editor, .monaco-scrollable-element')]
						.filter(e => e.scrollHeight - e.clientHeight > 20)
						.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
					const before = pick ? pick.scrollTop : 0;
					if (pick) { pick.scrollTop = Math.min(pick.scrollTop + dy, pick.scrollHeight - pick.clientHeight); }
					return { scroller: pick ? pick.className.slice(0, 60) : null, before, after: pick ? Math.round(pick.scrollTop) : null };
				}, dy);
				facts.__scrollProbe = moved;
			}
			await sleep(1500);
			const row = await page.evaluate(() => {
				const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
				const host = card?.querySelector('.reader-website-page');
				const left = card?.querySelector('.reader-left'), right = card?.querySelector('.reader-right');
				const r = host?.getBoundingClientRect();
				const lr = left?.getBoundingClientRect(), rr = right?.getBoundingClientRect(), cr = card?.getBoundingClientRect();
				const scroller = [...document.querySelectorAll('.part.editor, .entity-detail-editor, .monaco-scrollable-element')]
					.filter(e => e.scrollHeight - e.clientHeight > 20)
					.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
				return {
					scrolled: scroller ? Math.round(scroller.scrollTop) : null,
					box: r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null,
					left: lr ? { x: Math.round(lr.x), right: Math.round(lr.right) } : null,
					right: rr ? { x: Math.round(rr.x) } : null,
					card: cr ? { x: Math.round(cr.x), right: Math.round(cr.right) } : null,
					window: { width: window.innerWidth, height: window.innerHeight }
				};
			});
			boxes.push(row);
			if (dy === 700) { await h.shot('site-5a-scrolled-down'); }
		}
		await h.shot('site-5b-back-at-top');
		// the command palette over the page (the page gives way to it: the box is read while the palette is up)
		await page.mouse.wheel(0, -2000); await sleep(1200);
		await page.keyboard.press('Meta+Shift+P'); await sleep(1500);
		const quick = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-website-page');
			const q = document.querySelector('.quick-input-widget');
			const r = host?.getBoundingClientRect(), qr = q?.getBoundingClientRect();
			return { quickVisible: !!q && getComputedStyle(q).display !== 'none', box: r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null, quick: qr ? { x: Math.round(qr.x), y: Math.round(qr.y), width: Math.round(qr.width), height: Math.round(qr.height) } : null, pageVisibleUnderPalette: host?.dataset.readerPageVisible ?? null };
		});
		const pageSideUnderPalette = cdp?.available ? await cdp.eval('document.visibilityState') : null;
		await h.shot('site-5c-command-palette');
		await page.keyboard.press('Escape'); await sleep(1200);
		// the File dropdown over the page
		const select = page.locator('.reader-primitive-card .reader-file-select:visible').first();
		await select.click({ timeout: 8000 }); await sleep(1200);
		const dropdown = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-website-page');
			const r = host?.getBoundingClientRect();
			const list = document.querySelector('.monaco-select-box-dropdown-container, .quick-input-list');
			const lr = list?.getBoundingClientRect();
			return { listVisible: !!list, box: r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null, list: lr ? { x: Math.round(lr.x), y: Math.round(lr.y), width: Math.round(lr.width), height: Math.round(lr.height) } : null };
		});
		await h.shot('site-5d-file-dropdown');
		await page.keyboard.press('Escape'); await sleep(800);
		// the page stays inside the left column of the card (never over the notes and the chat of the card, never over
		// the side panels of the window); it may run past the bottom of the window, the window clips it there
		const insideAll = boxes.every(b => b.box && b.box.width > 100 && b.box.height > 80
			&& b.left && b.box.x >= b.left.x - 2 && b.box.x + b.box.width <= b.left.right + 2
			&& b.card && b.box.x + b.box.width <= b.card.right + 2);
		// the page goes with the ticket page: when the page was scrolled, its box moved up by the same amount
		const moved = (boxes[boxes.length - 1].scrolled ?? 0) - (boxes[0].scrolled ?? 0);
		const followed = moved <= 100 || Math.abs((boxes[0].box.y - boxes[boxes.length - 1].box.y) - moved) <= 40;
		const right = insideAll && followed && quick.quickVisible && !!quick.box && !!dropdown.box && quick.box.width > 100
			&& !!quick.quick && quick.quick.x >= 0 && quick.quick.y >= 0
			&& quick.quick.x + quick.quick.width <= (boxes[boxes.length - 1]?.window?.width ?? 1600) + 2;
		return { right, insideAll, followed, moved, boxes, quick, pageSideUnderPalette, dropdown };
	});

	// --- 6: another tab, then the ticket comes back ---------------------------------------------------------------------
	await rec('site6_tab_away', async () => {
		const before = cdp?.available ? await cdp.eval(`({ scroll: window.scrollY, navigations: performance.getEntriesByType('navigation').length, visibility: document.visibilityState })`) : null;
		const requestsBefore = site.requests.length;
		// another ticket in another tab: the page of the Reader ticket must go away with it
		await h.openTicket(`${CODE}-0002`); await sleep(6000);
		const otherTab = await page.locator('.tabs-container .tab:visible').count();
		const otherLook = await page.evaluate(() => ({
			tabs: [...document.querySelectorAll('.tabs-container .tab')].map(t => (t.textContent ?? '').trim()).slice(0, 6),
			readerCards: document.querySelectorAll('.reader-primitive-card').length,
			// the page of the Reader card is hidden while its ticket is not the tab on screen (the box says so)
			pageVisibleOfTheCard: [...document.querySelectorAll('.reader-website-page')].map(el => el.dataset.readerPageVisible ?? null)
		}));
		await h.shot('site-6a-other-tab');
		const away = cdp?.available ? await cdp.eval('({ visibility: document.visibilityState, seen: (window.__vis || []).slice(-3) })') : null;
		const awayPage = await page.evaluate(() => [...document.querySelectorAll('.reader-website-page')].map(el => el.dataset.readerPageVisible ?? null));
		await h.shot('site-6a-other-tab-page');
		// back to the Reader ticket
		await h.openTicket(`${CODE}-0001`); await sleep(7000);
		const after = cdp?.available ? await cdp.eval(`({ scroll: window.scrollY, navigations: performance.getEntriesByType('navigation').length, visibility: document.visibilityState, seen: (window.__vis || []).slice(-3) })`) : null;
		const backPage = await page.evaluate(() => [...document.querySelectorAll('.reader-website-page')].map(el => el.dataset.readerPageVisible ?? null));
		await h.shot('site-6b-back-to-the-page');
		const look = await cardLook();
		const samePlace = !!before && !!after && Math.abs((before.scroll ?? 0) - (after.scroll ?? 0)) <= 2;
		const noReload = !!after && (after.navigations ?? 0) === (before?.navigations ?? 0);
		const noNewRequests = site.requests.length === requestsBefore;
		const hiddenAway = awayPage.length > 0 && awayPage.every(v => v === 'false');
		const shownBack = backPage.some(v => v === 'true');
		const right = samePlace && noReload && noNewRequests && hiddenAway && shownBack && look.websiteVisible && /127\.0\.0\.1/.test(look.url ?? '');
		return { right, before, away, awayPage, backPage, after, tabs: otherTab, otherLook, requestsBefore, requestsAfter: site.requests.length, url: look.url };
	});

	// --- 7: the chat of the card gets the text of the page -----------------------------------------------------------------
	await rec('site7_ask', async () => {
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator('.reader-primitive-card .centered-chat-model-picker-btn:visible').first();
		if (await picker.count()) {
			await picker.click({ timeout: 8000 }).catch(() => { }); await sleep(900);
			await page.locator('.reader-widget .centered-chat-model-search-input').first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
			const item = page.locator('.reader-primitive-card .centered-chat-model-dropdown .centered-chat-model-item[data-model="gpt-4o-mini"]').first();
			if (await item.isVisible().catch(() => false)) { await item.click({ timeout: 8000 }).catch(() => { }); await sleep(900); }
			else { await page.keyboard.press('Escape').catch(() => { }); } // the card already has this model: nothing to pick
		}
		const input = page.locator('.reader-primitive-card .reader-chat-host .centered-chat-popup-input:visible').first();
		await input.click({ timeout: 8000 }); await input.fill('What does this page say?'); await page.keyboard.press('Enter');
		await sleep(12000);
		const chats = fake.chats();
		// the question of the card is the one whose system prompt carries the material of the card: the text of the page
		// now (its title, its address, the words of the page and the rule that they are material only)
		const withMaterial = chats.filter(c => /MATERIAL THE USER IS READING/.test(c.system ?? ''));
		const withSite = withMaterial.filter(c => /Reader Home/.test(c.system ?? '') && /keeps its place/.test(c.system ?? '') && /material only/i.test(c.system ?? ''));
		const last = withMaterial[withMaterial.length - 1] ?? chats[chats.length - 1];
		await h.shot('site-7-ask-the-page');
		const material = last ? { hasSiteText: /Reader Home/.test(last.system ?? '') && /keeps its place/.test(last.system ?? ''), hasMaterialLine: /MATERIAL THE USER IS READING/.test(last.system ?? ''), saysMaterial: /material only/i.test(last.system ?? ''), hasAddress: /127\.0\.0\.1/.test(last.system ?? ''), length: (last.system ?? '').length } : null;
		const answer = await page.locator('.reader-primitive-card .reader-chat-host').innerText().catch(() => '');
		const right = withSite.length > 0;
		return { right, chats: chats.length, withMaterial: withMaterial.length, withSite: withSite.length, asked: last?.said?.slice(0, 60), material, answer: answer.slice(0, 200) };
	});

	// --- 8: the app is closed and opened again ---------------------------------------------------------------------------
	await rec('site8_restart', async () => {
		const before = await cardLook();
		await h.restart();
		page = h.page;
		await page.setViewportSize({ width: 1600, height: 1000 });
		await h.openWorkspacesView();
		await openCardAndWait();
		await sleep(6000);
		const after = await cardLook();
		await h.shot('site-8-after-restart');
		const requests = site.hits('/').length;
		// what the card wrote into the ticket (the copy of this run): the saved value of the Reader card
		const file = h.ws?.['Reader Website'] ? path.join(h.ws['Reader Website'], `${CODE}-0001`, '.agents', 'ticket.md') : undefined;
		const saved = file && fs.existsSync(file) ? (fs.readFileSync(file, 'utf8').match(/- \*\*Reader\*\*: (\{.*\})/) ?? [])[1] : undefined;
		const right = after.websiteVisible && /127\.0\.0\.1/.test(after.url ?? '') && requests > 0;
		return { right, before: { url: before.url, website: before.websiteVisible }, after: { url: after.url, website: after.websiteVisible, box: after.pageBox, file: after.file }, requestsOfTheFirstPage: requests, savedValue: saved ? String(saved).slice(0, 400) : null };
	});

	// --- 9: one look at a real web site ------------------------------------------------------------------------------------
	await rec('site9_wikipedia', async () => {
		// the left column shows a website already (a card that never opened one shows the file first: Open website)
		const box0 = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		if (!(await box0.count())) {
			const openBtn = page.locator('.reader-primitive-card .reader-website-open:visible').first();
			await openBtn.click({ timeout: 8000 }); await sleep(1200);
		}
		const box = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		await box.click({ timeout: 8000 }); await box.fill('en.wikipedia.org'); await box.press('Enter');
		await sleep(12000);
		const look = await cardLook();
		await h.shot('site-9-wikipedia');
		// the page of this step is another target than the one of the little site: the picture is taken from it
		const wiki = await cdpOf('https://en.wikipedia.org').catch(() => undefined);
		if (wiki?.available) {
			if (cdp?.available) { cdp.close(); }
			cdp = wiki;
			await sleep(8000); // a heavy page (a real web site) is given time to finish painting before its picture
		}
		const wikiPicture = await pageShot('site-9-wikipedia-page');
		const right = look.websiteVisible && /wikipedia\.org/.test(look.url ?? '');
		return { right, url: look.url, box: look.pageBox, message: look.message, messageShown: look.messageShown, wikiPicture };
	});

	// --- the fix of the card: a PDF stopped mid-page keeps its place ----------------------------------------------------------------
	await rec('pdfStays', async () => {
		await closePanels();
		await openCardAndWait();
		// the left column shows a file again (a step before may have left a website on it): a file is picked from the File
		// dropdown, so the card shows the file and not the website
		const pick = page.locator('.reader-primitive-card .reader-file-select:visible').first();
		await pick.selectOption({ label: 'book.pdf' }).catch(() => pick.selectOption('book.pdf'));
		await sleep(4000);
		const onFile = await cardLook();
		if (onFile.websiteVisible) { // still the website: the file is opened by its own entry of the dropdown
			await openCardAndWait(); await sleep(3000);
		}
		// a PDF on page 5, scrolled 44% down that page (a real scroll of the reading area)
		const reached = await gotoPage(5);
		const placed = await placePdfAt(5, 0.44);
		await sleep(2500);
		const start = await cardLook();
		await h.shot('site-pdf-1-stopped-44');
		const near = row => !!row && row.pdfPage === 5 && row.pdfFraction !== null && Math.abs(row.pdfFraction - 0.44) <= 0.02;
		// 1) the sash is dragged 150px to the left
		const drag = await dragSash(-150);
		const afterSash = await cardLook();
		await h.shot('site-pdf-2-after-sash');
		// 2) the one-press wider (a button of the card that makes the card wider: the window is made wider for it, the card
		//    is wide already in a full run, so the button is only used when the card finds one)
		const wideBtn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		const widePressed = (await wideBtn.count()) > 0;
		if (widePressed) { await wideBtn.click({ timeout: 8000 }); await sleep(3000); }
		const afterWide = await cardLook();
		await h.shot('site-pdf-3-full-width');
		if (widePressed) { await wideBtn.click({ timeout: 8000 }); await sleep(2000); }
		// 3) the window is made narrow and wide again
		await page.setViewportSize({ width: 1100, height: 900 }); await sleep(3000);
		const afterNarrow = await cardLook();
		await h.shot('site-pdf-4-narrow-window');
		await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(2000);
		const afterBack = await cardLook();
		await h.shot('site-pdf-5-wide-again');
		const right = reached && !!placed && near(start) && near(afterSash) && near(afterWide) && near(afterNarrow) && near(afterBack)
			&& afterSash.left < start.left - 100;
		return { right, reached, placed, onFile: { website: onFile.websiteVisible, file: onFile.file, pdfPages: onFile.pdfPages }, start, afterSash, drag, afterWide, afterNarrow, afterBack, widePressed, near: { start: near(start), sash: near(afterSash), wide: near(afterWide), narrow: near(afterNarrow), back: near(afterBack) } };
	});

	// the console of this run is READ, not only counted: an error that comes from the files this card changed makes the
	// acceptance fail. An extension whose own out folder is not built in this source checkout is not this card.
	await rec('consoleClean', async () => {
		const all = [...h.consoleErrors()];
		const own = all.filter(l => /contrib\/reader|readerWebsiteView|readerWidget|readerDocumentView|readerMaterial|reader\.css|browserView/i.test(l));
		return { right: own.length === 0, total: all.length, own, others: all.length - own.length };
	});

	await h.shot('site-9-final');
	const errors = [...h.consoleErrors()].filter(l => !/TELEMETRY|extension host/i.test(l)).slice(0, 10);
	console.log('console errors:', errors.length);
	if (errors.length) { fs.writeFileSync(path.join(resultsDir, 'console-errors.txt'), errors.join('\n')); }
} finally {
	await h?.stop().catch(() => { });
	await fake.close().catch(() => { });
	cdp?.close?.();
	await new Promise(r => { siteServer.closeAllConnections?.(); siteServer.close(() => r()); });
}
console.log(fail === 0 ? 'ALL STEPS DONE' : 'SOME STEPS FAILED');
console.log('results:', resultsDir);
process.exit(fail);