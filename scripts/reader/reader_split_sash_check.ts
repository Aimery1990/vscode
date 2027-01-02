/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 7 (Reader: the width of the two columns can be dragged) — the check in the REAL app, dark theme
// only, window 1600x1000. Every step takes a screenshot into `resultsDir` and writes what it saw into `facts.json`,
// so the run can be read back after it. The steps are the acceptance list of the card:
//
//   setupModel      - a fake API key on the local fake service (chat and speech) of this run only; no real key.
//   split1_twoCards - a ticket with TWO Reader cards: A shows page 5 of the book PDF, a reading aloud plays and the
//                     chat input of A holds typed words that were not sent; the widths of both cards are recorded.
//   split2_dragLeft - A's sash is dragged 150px to the left: the left column is 150px narrower, the right one 150px
//                     wider, A is still on page 5, the reading still plays, the typed words are still there, and B
//                     did not change at all.
//   split3_limits   - dragged to the right end: the right column stops at 260px; dragged to the left end: the left
//                     column stops at 200px. Neither column disappears.
//   split4_restart  - the sash is left at a new share, the app is closed and opened again: A keeps that share and B
//                     is back at the default one.
//   split5_dblClick - a double click on A's sash: A goes back to the share it started with.
//   split6_narrow   - the window is made narrow: the card stacks its columns and the sash is not there any more.
//   consoleClean    - the console of this run holds no error of the files this card changed.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_split_sash_check.ts
//
//   RDR_SPLIT_ONLY=<step[,step]>   runs only these steps
//   RDR_SPLIT_RESULTS=<folder>     where facts.json and the screenshots go (default: results/reader_review/split-sash)
//   RDR_SPLIT_CODE=<CODE>          the ticket code of the sample workspace (default RSP)
//
// The sample tickets are written BEFORE the app starts. The app is an isolated test instance (check/lib/harness.mjs):
// its own user data, HOME and workspace copy. The fake chat / speech service below is a local server of this run only,
// with a fake API key.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace } = await import(CHECK_LIB);
// the sample book PDF (40 pages, every page its own text) lives in a file of its own, so a short probe can read it
const { bookPdf } = await import('./reader_chat_material_fixtures.ts');

const CODE = process.env.RDR_SPLIT_CODE || 'RSP';
const resultsDir = process.env.RDR_SPLIT_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'split-sash');
fs.mkdirSync(resultsDir, { recursive: true });
// one run of this check only: what an earlier run left behind is removed first, so a screenshot beside `facts.json`
// always belongs to the run that wrote it. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^split-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-split-'));
const WS = makeSyntheticWorkspace(src, 'Reader Split Sash', CODE, 'Reader Split Sash');

/** A short WAV of this run only (a sine tone) for the fake speech service: long enough (15-45 s) that the reading is
 *  still playing when the next steps drag the sash. */
const wavOf = text => {
	const rate = 16000, seconds = Math.min(45, Math.max(15, Math.round((text || '').length / 40)));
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

/** B shows a Markdown file instead of a PDF, so a card without pages is checked too. */
const GUIDE_MD = ['# The guide of the second card', '', 'MARK-SPLIT-GUIDE A short guide.', '', 'It has two sections and a list.', '', '- one', '- two'].join('\n');

/** One sample ticket: a ticket.md / README.md / freestyle_schema.json and the given attachments. */
const ticket = (id, extra, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	const custom = Object.entries(extra).map(([label, value]) => `  - **${label}**: ${value}`).join('\n') + '\n';
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Split sash ${id}\n- **Description**: fixture\n- **Status**: Todo\n\n### Custom\n${custom}`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Split sash ${id}\n- **Description**: fixture\n`);
	// TWO Reader cards on one ticket: A above (the book PDF), B below (the guide)
	const fields = [
		{ id: 'reader_a', label: 'Reader A', type: 'reader', required: false, readerFileName: 'book.pdf', readerFilePath: 'attachments/book.pdf', readerKind: 'pdf' },
		{ id: 'reader_b', label: 'Reader B', type: 'reader', required: false, readerFileName: 'guide.md', readerFilePath: 'attachments/guide.md', readerKind: 'markdown' }
	];
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields }));
};

// the sample ticket of this card: one Reader card A and one Reader card B
ticket(`${CODE}-0001`, {}, { 'book.pdf': bookPdf(40), 'guide.md': GUIDE_MD });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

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
				const answer = 'This is a local test answer from the fake service.';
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

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_SPLIT_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`split-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	console.log(key, JSON.stringify(typeof value === 'object' ? { right: value?.right, aLeft: value?.a?.left, aRight: value?.a?.right } : value).slice(0, 400));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
const testHome = fs.mkdtempSync('/tmp/rdr-split-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
try {
	h = await AnyAgentHarness.start({
		name: `rdr-split-sash-${CODE}`, resultsDir, syntheticGlobal: true, home: testHome, workspaces: [{ src: WS, name: 'Reader Split Sash' }],
		settings: { 'workbench.colorTheme': 'Default Dark Modern' }
	});
	// the window is the acceptance one (1600x1000); the two side panels are closed for the split steps so the card is
	// wide enough for two columns with the design share (the panels are the user's own, only hidden here, see facts)
	let page = h.page;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** Opens the sample ticket and waits until BOTH Reader cards are drawn. */
	const openCardAndWait = async (id = `${CODE}-0001`, timeout = 90000) => {
		const t0 = Date.now();
		const drawn = async () => (await page.locator('.tabs-container .tab:has-text("' + id + '")').first().isVisible().catch(() => false))
			&& (await page.locator('.reader-primitive-card .reader-file-select:visible').count()) >= 2;
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('Meta+Alt+J'); await sleep(900);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(1000); await page.keyboard.press('Enter'); }
			else { await page.keyboard.press('Meta+Shift+P'); await sleep(800); if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); } }
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(3000); // the PDF pages render and the chats draw themselves
	};

	/** What one Reader card looks like now: the width of both columns, the sash and the state of the card. */
	const cardLook = label => page.evaluate(l => {
		const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes(l));
		const widget = card?.querySelector('.reader-widget');
		const left = card?.querySelector('.reader-left'), right = card?.querySelector('.reader-right'), sash = card?.querySelector('.reader-columns > .monaco-sash');
		const w = el => el ? Math.round(el.getBoundingClientRect().width) : 0;
		const input = card?.querySelector('.centered-chat-popup-input');
		return {
			left: w(left), right: w(right), card: w(card), columns: w(card?.querySelector('.reader-columns')), stacked: !!widget?.classList.contains('reader-stacked'),
			sashVisible: !!sash && getComputedStyle(sash).display !== 'none' && !!sash.offsetParent,
			// the sash of the program: its own line in a theme colour, the left-right cursor on hover, the theme hover colour when it lights up
			sashCursor: sash ? getComputedStyle(sash).cursor : null,
			sashLine: sash ? getComputedStyle(sash).backgroundColor : null,
			sashHoverLine: sash ? getComputedStyle(sash, ':before').backgroundColor : null,
			pageLabel: card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			pdfPageWidth: w(card?.querySelector('.reader-pdf-page')),
			pdfPages: card ? card.querySelectorAll('.reader-pdf-page').length : 0,
			ttsPlaying: !!card?.querySelector('[data-reader-audio-playing="true"]'),
			typed: input instanceof HTMLTextAreaElement || input instanceof HTMLInputElement ? input.value : (input?.textContent ?? null),
			file: card?.querySelector('.reader-file-select')?.value ?? null,
			notes: w(card?.querySelector('.reader-notes-host')), chat: w(card?.querySelector('.reader-chat-host'))
		};
	}, label);

	const bothCards = async () => ({ a: await cardLook('Reader A'), b: await cardLook('Reader B') });

	/** Picks the fake model for the chat of one Reader card. */
	const pickModel = async where => {
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator(`${where} .agent-central-reader-line[aria-expanded="false"]:visible`).first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator(`${where} .centered-chat-model-picker-btn:visible`).first();
		if (!(await picker.count())) { return 'no picker'; }
		await picker.click({ timeout: 8000 }); await sleep(900);
		await page.locator(`${where} .centered-chat-model-search-input`).first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
		const item = page.locator(`${where} .centered-chat-model-dropdown .centered-chat-model-item[data-model="gpt-4o-mini"]`).first();
		if ((await item.count()) > 0) { await item.click({ timeout: 8000 }); await sleep(900); return 'gpt-4o-mini'; }
		await page.keyboard.press('Escape'); await sleep(400);
		return 'no gpt-4o-mini item';
	};

	/** The card element of one Reader card (by the label in its title). */
	const cardOf = label => page.locator(`.reader-primitive-card:has-text("${label}")`).first();

	/** Steps the PDF of one card to a page with its own toolbar buttons. */
	const gotoPage = async (label, to) => {
		const now = async () => await page.evaluate(l => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes(l));
			const m = card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.match(/(\d+)/);
			return m?.[1] ?? null;
		}, label);
		for (let i = 0; i < 45; i++) {
			const cur = await now();
			if (cur === String(to)) { return true; }
			const btn = cardOf(label).locator(`.reader-doc-toolbar button${Number(cur) < to ? '.reader-pdf-next' : '.reader-pdf-prev'}:visible`).first();
			if (!(await btn.count())) { return false; }
			await btn.click({ timeout: 5000 }); await sleep(700);
		}
		return false;
	};

	/** Drag the sash of one card by `dx` pixels (negative: to the left), in steps so every step is seen. */
	const dragSash = async (label, dx) => {
		const sash = cardOf(label).locator('.reader-columns .monaco-sash').first();
		const box = await sash.boundingBox();
		if (!box) { return `no sash box on ${label}`; }
		const x = box.x + box.width / 2, y = box.y + box.height / 2;
		await page.mouse.move(x, y); await sleep(500); // hover: the sash shows its cursor and lights up
		await page.mouse.down();
		for (let i = 1; i <= 8; i++) { await page.mouse.move(x + (dx * i) / 8, y); await sleep(60); }
		await page.mouse.up();
		await sleep(2500); // the PDF pages re-lay out at the new width
		return { from: { x, y }, dx };
	};

	/** The read aloud of one card with its own menu (right-click in the document, "Read aloud"). */
	const readAloud = async label => {
		const box = await cardOf(label).locator('.reader-doc-content:visible').first().boundingBox();
		if (!box) { return 'no document box'; }
		const x = box.x + Math.round(box.width / 2), y = box.y + Math.min(200, Math.round(box.height / 3));
		const menu = async () => await page.evaluate(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim());
		});
		await page.mouse.click(x, y, { button: 'right' }); await sleep(1200);
		let items = await menu();
		if (!items.length) { await page.mouse.click(x, y, { button: 'right' }); await sleep(1200); items = await menu(); }
		if (!items.find(t => /^Read aloud$/.test(t))) { return `no "Read aloud" in the Reader menu; the items were: ${JSON.stringify(items)}`; }
		await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Read aloud$/ }).last().click({ timeout: 5000 });
		return 'clicked';
	};

	/** Opens the AnyAgent Settings dialog (the accounts icon in the view bar, else its command). */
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
			await form.locator('input').nth(0).fill('RSP split key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		const CRED = 'RSP split key';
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
		await h.shot('split-0-models');
		const errors = log.filter(l => l.includes('ERROR'));
		const right = !!saved?.listed && !!saved?.endpoint?.includes('127.0.0.1') && !!speech && errors.length === 0;
		return { right, endpoint: fake.baseUrl, credential: saved, speech, errors, log };
	});

	/** The two side panels are closed (only when they are open), so the card is wide enough for two columns. */
	const closePanels = async () => {
		const st = async () => await page.evaluate(() => ({ side: !!document.querySelector('.monaco-workbench.nosidebar'), aux: !!document.querySelector('.monaco-workbench.noauxiliarybar') }));
		if (!(await st()).side) { await h.runCommand('Toggle Primary Side Bar Visibility'); await sleep(1200); }
		if (!(await st()).aux) { await h.runCommand('Toggle Secondary Side Bar Visibility'); await sleep(1200); }
		return st();
	};

	// --- 1: the state the sash starts from ----------------------------------------------------------------------------
	await rec('split1_twoCards', async () => {
		// the two side panels are closed so the card is wide enough for two columns (recorded, nothing else changes)
		const panels = await closePanels();
		await openCardAndWait();
		await pickModel('.reader-primitive-card:has-text("Reader A") .reader-chat-host');
		const reached = await gotoPage('Reader A', 5);
		// a reading aloud plays on card A while the columns are dragged
		const voice = await readAloud('Reader A');
		await sleep(10000);
		// the mouse rests on the sash of card A: its hover state (the theme colour it lights up in) is read here
		const sashBox = await cardOf('Reader A').locator('.reader-columns .monaco-sash').first().boundingBox();
		await page.mouse.move(sashBox.x + sashBox.width / 2, sashBox.y + sashBox.height / 2); await sleep(900);
		const hover = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader A'));
			const sash = card?.querySelector('.reader-columns > .monaco-sash');
			return { hoverClass: sash ? sash.classList.contains('hover') : null, line: sash ? getComputedStyle(sash, ':before').backgroundColor : null };
		});
		await h.shot('split-1a-hover');
		await page.mouse.move(10, 10); await sleep(400);
		// typed words in the chat of card A that were NOT sent (the drag must not lose them)
		const TYPED = 'Words typed in the chat of card A before the drag.';
		const input = page.locator('.reader-primitive-card:has-text("Reader A") .reader-chat-host .centered-chat-popup-input:visible').first();
		await input.click({ timeout: 8000 }); await sleep(300); await input.fill(TYPED); await sleep(600);
		const before = await bothCards();
		await h.shot('split-1-two-cards');
		const a = before.a;
		// the two columns are side by side and fill the box they are in; the sash is there with the left-right cursor
		// and a theme colour, and the share of the left column is the design one (the right column keeps at least 260)
		const fits = a.columns > 0 && Math.abs((a.columns - 10) - (a.left + a.right)) <= 2;
		const share = a.columns > 0 ? a.left / (a.columns - 10) : 0;
		const right = reached && a.stacked === false && a.sashVisible && /resize/.test(a.sashCursor ?? '') && !/rgba\(0, 0, 0, 0\)/.test(a.sashLine ?? '') && hover.hoverClass === true && !/rgba\(0, 0, 0, 0\)/.test(hover.line ?? '') && (a.pageLabel ?? '').includes('5') && a.ttsPlaying === true && (a.typed ?? '').includes('Words typed') && fits && before.b.sashVisible && before.b.stacked === false;
		return { right, a, b: before.b, reached, voice, typed: TYPED, fits, share, hover, panels };
	});

	// --- 2: the sash of card A is dragged 150px to the left -----------------------------------------------------------
	await rec('split2_dragLeft', async () => {
		const before = await bothCards();
		const drag = await dragSash('Reader A', -150);
		const after = await bothCards();
		await h.shot('split-2-drag-left-150');
		const a = after.a, b = after.b;
		const narrower = before.a.left - a.left, wider = a.right - before.a.right;
		const otherSame = Math.abs(before.b.left - b.left) <= 2 && Math.abs(before.b.right - b.right) <= 2;
		// the page in view, the reading and the typed words survive the drag
		const right = Math.abs(narrower - 150) <= 3 && Math.abs(wider - 150) <= 3 && (a.pageLabel ?? '').includes('5') && a.ttsPlaying === true && (a.typed ?? '').includes('Words typed') && otherSame && a.stacked === false && a.sashVisible;
		return { right, drag, before: { left: before.a.left, right: before.a.right }, after: { left: a.left, right: a.right }, narrower, wider, pageLabel: a.pageLabel, ttsPlaying: a.ttsPlaying, typed: a.typed, pdfPageWidth: a.pdfPageWidth, pdfPages: a.pdfPages, otherCard: { left: b.left, right: b.right, same: otherSame } };
	});

	// --- 3: the two ends of the drag ------------------------------------------------------------------------------------
	await rec('split3_limits', async () => {
		// to the right end: the right column stops at 260px, the left keeps what is left and neither column is gone
		await dragSash('Reader A', 4000);
		const wide = await bothCards();
		await h.shot('split-3a-right-end');
		// to the left end: the left column stops at 200px
		await dragSash('Reader A', -6000);
		const narrow = await bothCards();
		await h.shot('split-3b-left-end');
		const a = narrow.a, w = wide.a;
		const right = a.left >= 200 && a.right >= 260 && w.left >= 200 && w.right >= 260 && a.left === 200 && w.right === 260 && a.sashVisible && a.stacked === false;
		return { right, wideRight: { left: w.left, right: w.right }, narrowLeft: { left: a.left, right: a.right }, pageLabel: a.pageLabel, notes: a.notes, chat: a.chat };
	});

	// --- 4: a new share, then the app is closed and opened again --------------------------------------------------------
	await rec('split4_restart', async () => {
		// a share that is neither the default nor an end: the sash is dragged so the left column is about 45% of the card
		const now = await cardLook('Reader A');
		const target = Math.round((now.card - 10) * 0.45);
		await dragSash('Reader A', target - now.left);
		const moved = await bothCards();
		await h.shot('split-4a-new-share');
		const share = moved.a.left / (moved.a.columns - 10);
		// the app is closed and opened again with the same user data and the same workspace copy
		await h.restart();
		page = h.page; // the restart made a new window: every step below works on it
		await page.setViewportSize({ width: 1600, height: 1000 });
		await h.openWorkspacesView();
		// the panels the steps above closed are open again after a start: they are closed again, so the card is at the
		// width of the steps before and the share can be compared with them
		const panels = await closePanels();
		await openCardAndWait();
		const again = await bothCards();
		await h.shot('split-4b-after-restart');
		const back = again.a.left / (again.a.columns - 10);
		const right = Math.abs(share - back) <= 0.02 && again.a.sashVisible && again.b.sashVisible && again.a.stacked === false;
		return { right, shareBefore: share, shareAfter: back, a: again.a, b: again.b, before: moved.a, panels };
	});

	// --- 5: a double click on the sash goes back to the share the card started with ---------------------------------------
	await rec('split5_dblClick', async () => {
		const first = facts.split1_twoCards?.a; // the share the card had before anything was dragged
		const before = await cardLook('Reader A');
		const box = await cardOf('Reader A').locator('.reader-columns .monaco-sash').first().boundingBox();
		if (!box) { return { right: false, error: 'no sash to double click' }; }
		await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
		await sleep(2500);
		const after = await cardLook('Reader A');
		await h.shot('split-5-double-click');
		const right = !!first && Math.abs(after.left - first.left) <= 3 && Math.abs(after.right - first.right) <= 3 && after.sashVisible;
		return { right, before: { left: before.left, right: before.right }, after: { left: after.left, right: after.right }, startedWith: first ? { left: first.left, right: first.right } : null };
	});

	// --- 6: a card too narrow for two columns stacks them and shows no sash -------------------------------------------------
	await rec('split6_narrow', async () => {
		await openCardAndWait(); // the ticket is open already in a full run; alone it opens it here
		await page.setViewportSize({ width: 520, height: 900 });
		await sleep(2500);
		const narrow = await bothCards();
		await h.shot('split-6-narrow');
		// in the stacked layout the right column is `display: contents`: its boxes (the notes and the chat) are measured
		const right = narrow.a.stacked && !narrow.a.sashVisible && narrow.a.left > 0 && narrow.a.notes > 0 && narrow.a.chat > 0;
		await page.setViewportSize({ width: 1600, height: 1000 });
		await sleep(1500);
		const wide = await bothCards();
		await h.shot('split-6b-wide-again');
		return { right, narrow: { a: narrow.a, b: narrow.b }, wideAgain: { a: wide.a, b: wide.b }, sashBack: wide.a.sashVisible };
	});

	// --- 7: the card at the narrow widths of the two-column layout: the two columns plus the gap stay inside the card ---
	// At a column width just above the width the card stacks below (470 = 200 + 260 + 10), the left column, the right
	// column and their gap must still fit inside the card, so `.reader-widget` shows NO horizontal scrollbar.
	await rec('split7_cardWidths', async () => {
		await openCardAndWait(); // alone this step opens the ticket; in a full run it is open already
		await closePanels();
		const rows = [];
		for (const width of [700, 780, 840, 900, 940, 965, 1000, 1200]) {
			await page.setViewportSize({ width, height: 1000 });
			await sleep(2200); // the columns re-lay out and the PDF pages re-layout at the new width
			const row = await page.evaluate(() => {
				const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader A'));
				const widget = card?.querySelector('.reader-widget');
				const left = card?.querySelector('.reader-left'), right = card?.querySelector('.reader-right');
				const w = el => el ? Math.round(el.getBoundingClientRect().width) : 0;
				return {
					window: window.innerWidth, card: w(card), columns: w(card?.querySelector('.reader-columns')), left: w(left), right: w(right),
					widgetClient: widget?.clientWidth ?? 0, widgetScroll: widget?.scrollWidth ?? 0,
					stacked: !!widget?.classList.contains('reader-stacked'), sashVisible: (() => { const s = card?.querySelector('.reader-columns > .monaco-sash'); return !!s && getComputedStyle(s).display !== 'none' && !!s.offsetParent; })(),
					pageLabel: card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
					pdfPageWidth: w(card?.querySelector('.reader-pdf-page'))
				};
			});
			const fits = row.left + row.right + 10 <= row.card + 1;
			const noHScroll = row.widgetScroll <= row.widgetClient + 1;
			const mins = row.stacked || (row.left >= 200 && row.right >= 260);
			const layout = row.stacked ? !row.sashVisible : (row.sashVisible && fits && noHScroll && mins);
			rows.push({ ...row, fits, noHScroll, mins, layout });
			if (width === 965) { await h.shot('split-7-card-965'); }
		}
		await page.setViewportSize({ width: 1600, height: 1000 });
		await sleep(1500);
		const back = await cardLook('Reader A');
		await h.shot('split-7b-back-wide');
		const inBand = rows.filter(r => !r.stacked && r.columns >= 470 && r.columns <= 479).map(r => r.columns);
		const right = rows.every(r => r.layout) && rows.some(r => r.stacked) && rows.some(r => !r.stacked) && inBand.length > 0;
		return { right, inBand, rows, back };
	});

	// the console of this run is READ, not only counted: an error that comes from the files this card changed makes the
	// acceptance fail. An extension whose own out folder is not built in this source checkout is not this card.
	await rec('consoleClean', async () => {
		const all = [...h.consoleErrors()];
		const own = all.filter(l => /contrib\/reader|readerWidget|readerDocumentView|readerMaterial|reader\.css|monaco-sash/i.test(l));
		return { right: own.length === 0, total: all.length, own, others: all.length - own.length };
	});

	await h.shot('split-9-final');
	const errors = [...h.consoleErrors()].filter(l => !/TELEMETRY|extension host/i.test(l)).slice(0, 10);
	console.log('console errors:', errors.length);
	if (errors.length) { fs.writeFileSync(path.join(resultsDir, 'console-errors.txt'), errors.join('\n')); }
} finally {
	await h?.stop().catch(() => { });
	await fake.close().catch(() => { });
}
console.log(fail === 0 ? 'ALL STEPS DONE' : 'SOME STEPS FAILED');
console.log('results:', resultsDir);
process.exit(fail);