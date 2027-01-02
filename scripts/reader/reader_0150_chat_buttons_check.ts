/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0149 (the chat send button fix): the check of the chat input area of the Reader card, in the REAL app.
// It measures, with no / one / three recordings and with a card expanded and folded, where the chat box, the
// input box, the Send button and the model picker stand, and whether each of them is fully inside the card
// (bottom of the element <= bottom of the card, no scrolling needed). Since DEMOW-0159 (Notes cards) the right
// column is the Notes card column on top and the chat below it: the recordings are voice cards in that column
// and a note card expands in place instead of a detail page. The check still measures the document keeping
// 200px, the voice cards keeping their play buttons and the window widths 1600 / 1200 / 1000 all working.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_0150_chat_buttons_check.ts [dark|light]
//   (TypeScript without type annotations: Node 24 runs it directly, like build/hygiene.ts)
//
//   RDR_0150_ONLY=<step[,step]>  runs only these steps (a short try of some steps)
//   RDR_0150_RESULTS=<folder>    where facts.json and the screenshots go (default: results/reader_review/<theme>-0150)
//   RDR_CODE=<CODE>              the ticket code of the sample workspace (default RDR)
//
// The sample cards are written BEFORE the app starts. The app is an isolated test instance
// (check/lib/harness.mjs): its own user data, HOME and workspace copy; the fake speech service below is a
// local server of this run only, with a fake API key. No real key and no outside service is used.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = process.env.RDR_0150_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', `${theme}-0150`);
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0150-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0150', CODE, 'RDR Reader 0150');

/** A short WAV of this run only (a sine tone), used for the sample clips AND by the fake speech service. */
const wavOf = text => {
	const rate = 16000, seconds = Math.min(4, Math.max(2, Math.round((text || '').length / 6)));
	const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i++) {
		const env = Math.min(1, i / (rate * 0.05), (samples - i) / (rate * 0.05));
		pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 8000 * Math.max(0, env)), i * 2);
	}
	const head = Buffer.alloc(44);
	head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
	head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
	head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
	head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
	return Buffer.concat([head, pcm]);
};

/** A small sample ticket: one txt document, a Reader card and its Note children (written before the app starts). */
const ticket = (ws, id, { clips = 0, longNote = false } = {}) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const doc = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'].join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), doc);
	const texts = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'];
	const audioClips = texts.slice(0, clips).map((text, i) => ({ fileName: `2026010${i}-0900-a.txt.wav`, text, source: 'a.txt', createdAt: 1767225600000 + i * 60000 }));
	// the clip files themselves, where the card reads them (attachments/reader-audio): a row whose file is
	// missing shows an error message instead of its play button
	const audioDir = path.join(a, 'reader-audio');
	fs.mkdirSync(audioDir, { recursive: true });
	for (const clip of audioClips) { fs.writeFileSync(path.join(audioDir, clip.fileName), wavOf(clip.text)); }
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
	if (longNote) {
		writeNoteChild(ws, id, `${id}L`, 'A long note about the fox', Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog number ${i + 1}.`));
	} else {
		writeNoteChild(ws, id, `${id}N`, 'Note about the quick brown fox', ['The quick brown fox jumps over the lazy dog.', 'A second line of the note text.', 'A third line of the note text.', 'A fourth line of the note text.', 'A fifth line of the note text.', 'A sixth line of the note text.', '(Source: a.txt)', 'My notes']);
		writeNoteChild(ws, id, `${id}M`, 'A second note for the list', ['A second note the Reader card lists.', 'Its own first line of text.', 'Its own second line of text.', 'Its own third line of text.', 'Its own fourth line of text.', 'Its own fifth line of text.', '(Source: a.txt)', 'More notes here.']);
	}
};

const writeNoteChild = (ws, id, noteId, title, lines) => {
	const nd = path.join(ws, id, noteId, '.agents');
	fs.mkdirSync(nd, { recursive: true });
	fs.writeFileSync(path.join(nd, 'ticket.md'), `# ${noteId}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${noteId}\n- **Ticket Path**: ${id}/${noteId}\n- **Ticket Type**: note\n- **Type Definition**: A Note stores memos.\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Ticket Code**: ${CODE}\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: None\n- **Self Defined Data Value**: None\n\n- **Current AI Agent**: None\n- **Status**: Todo\n- **Priority**: Medium\n`);
	fs.writeFileSync(path.join(nd, 'README.md'), `# ${noteId}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${noteId}\n- **Ticket Type**: note\n- **Title**: ${title}\n- **Description**: ${lines.join('<br>')}<br>(Source: a.txt)\n`);
};

ticket(WS, `${CODE}-0001`, { clips: 2 });                 // three recordings after one Read aloud press
ticket(WS, `${CODE}-0002`, { clips: 0 });                 // one recording (one Read aloud press)
ticket(WS, `${CODE}-0003`, { clips: 0 });                 // no recording at all
ticket(WS, `${CODE}-0004`, { clips: 0, longNote: true }); // a long note body
ticket(WS, `${CODE}-0005`, { clips: 0 });                 // window 1200
ticket(WS, `${CODE}-0006`, { clips: 0 });                 // window 1000
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 6 }, null, 2));

/** A local OpenAI-compatible speech endpoint of THIS run only (fake key, no outside service). */
async function startFakeSpeech() {
	const asked = [];
	const server = http.createServer((req, res) => {
		let raw = ''; req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models$/.test(req.url)) {
				asked.push({ url: req.url, kind: 'models' });
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }, { object: 'model', id: 'tts-1' }] }));
				return;
			}
			if (req.method === 'POST' && /\/audio\/speech$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				asked.push({ url: req.url, kind: 'speech', body });
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio);
				return;
			}
			// a chat answer of THIS run only (no outside service): a plain completion or an SSE stream
			if (req.method === 'POST' && /\/chat\/completions$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				asked.push({ url: req.url, kind: 'chat', model: body.model, stream: !!body.stream });
				const answer = 'This is a local test answer from the fake service.';
				if (body.stream) {
					res.writeHead(200, { 'Content-Type': 'text/event-stream' });
					res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 1767225600, model: body.model || 'gpt-4o-mini', choices: [{ index: 0, delta: { role: 'assistant', content: answer }, finish_reason: null }] })}\n\n`);
					res.write(`data: ${JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion.chunk', created: 1767225600, model: body.model || 'gpt-4o-mini', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`);
					res.end('data: [DONE]\n\n');
				} else {
					res.writeHead(200, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ id: 'chatcmpl-fake', object: 'chat.completion', created: 1767225600, model: body.model || 'gpt-4o-mini', choices: [{ index: 0, message: { role: 'assistant', content: answer }, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 } }));
				}
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		asked,
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

const facts = {};
let fail = 0;
/** Set to the layout() reader once the app is up (rec records the card height after every step). */
let measureLayout = null;
const onlySteps = (process.env.RDR_0150_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1; try { await h.shot(`0150-ERROR-${key}`); } catch { } }
	// DEMOW-0150 item 5: the card height right after every step (it must be the same in all of them)
	try {
		const l = measureLayout ? await measureLayout() : null;
		if (facts[key] && typeof facts[key] === 'object' && !Array.isArray(facts[key])) { facts[key].cardAfter = l?.card ?? null; facts[key].stackedAfter = l?.stacked ?? null; }
	} catch { /* the card may be gone (a step that closed it): no height to record */ }
	console.log(key, JSON.stringify(facts[key]).slice(0, 600));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

let h;
const fake = await startFakeSpeech();
try {
	h = await AnyAgentHarness.start({
		name: `rdr-0150-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], extraArgs: [],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;
	console.log('SCRIPT VERSION 1 (chat send button / model picker check, DEMOW-0149)');

	/** A REAL mouse click on the centre of a CSS selector. */
	const realClick = async (selector, nth = 0) => { await page.locator(selector).nth(nth).click({ timeout: 15000 }); await sleep(1200); };

	/** Opens a ticket and waits until its Reader card is drawn. */
	const openCardAndWait = async (id, timeout = 60000) => {
		const t0 = Date.now();
		const drawn = async () => await page.locator('.reader-widget .reader-doc-text').first().isVisible().catch(() => false);
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('ControlOrMeta+Alt+J'); await sleep(800);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) {
				await box.fill(id); await sleep(1000); await page.keyboard.press('Enter');
			} else {
				await page.keyboard.press('ControlOrMeta+Shift+P'); await sleep(800);
				if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); }
			}
			await sleep(2500);
			if (await drawn()) { break; }
			await sleep(1000);
		}
		await sleep(1500);
	};

	/** The menu items that are open now (a monaco context menu, also inside a shadow root). */
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: Math.min(timeout, 5000) });
		await sleep(800);
	};

	/** Picks a speech model through the real Settings dialog (a fake key on the local fake service). */
	const pickSpeechModel = async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 120)}`); return undefined; } };
		await step('escape', async () => { await page.keyboard.press('Escape'); await sleep(300); return undefined; });
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 10000 }); await sleep(1000); return (await page.locator('.monaco-menu .action-item .action-label').count()) + ' menu items'; });
		await step('preferencesItem', async () => {
			const pref = page.locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first();
			await pref.waitFor({ state: 'visible', timeout: 8000 });
			await pref.click({ timeout: 5000 }); await sleep(1500);
			return 'clicked';
		});
		await step('dialog', async () => { await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 15000 }); return 'visible'; });
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(400);
			await form.locator('input').nth(0).fill('RDR 0150 speech key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('refresh', async () => {
			const credCard = page.locator('.aas-card:has-text("RDR 0150 speech key")').last();
			const refresh = credCard.locator('button:has-text("Refresh")').first();
			if (await refresh.count()) { await refresh.click({ timeout: 8000 }); await sleep(2500); return 'refreshed'; }
			return 'no refresh button';
		});
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			if (!(await picker.count())) { return 'no picker'; }
			await picker.selectOption({ label: 'tts-1' }).catch(async () => { await picker.selectOption('tts-1'); });
			await sleep(1000);
			return 'picked ' + (await picker.inputValue().catch(() => '?'));
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed by its close button'; });
		await h.shot('0150-0-settings');
		return { endpoint: fake.baseUrl, log, requests: fake.asked.filter(a => a.kind === 'speech').length };
	};

	/** A REAL mouse selection of the words of the document. */
	const selectInDocument = async () => {
		const point = await page.evaluate(() => {
			const e = document.querySelector('.reader-doc-text');
			if (!e) { return null; }
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n = w.nextNode();
			while (n && !n.textContent.trim()) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; return b ? { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() } : null;
		});
		if (!point) { throw new Error('no text node in the document'); }
		return point;
	};

	/** A REAL mouse selection of the words of an EXPANDED note card (DEMOW-0159: a card expands in place). */
	const selectInNoteBody = async () => {
		// the first note card is expanded first (a click on it), so it holds enough text to select in
		await page.locator('.reader-note-card').first().click({ timeout: 8000 }).catch(() => undefined);
		await sleep(600);
		await page.evaluate(() => document.querySelector('.reader-note-card-open')?.scrollIntoView({ block: 'center' }));
		await sleep(400);
		const box = await page.evaluate(() => {
			const e = document.querySelector('.reader-note-card-open .reader-note-card-body');
			if (!e) { return null; }
			const r = e.getBoundingClientRect();
			return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) };
		});
		if (!box) { throw new Error('no text in an expanded note card'); }
		const x0 = box.x + Math.max(4, Math.round(box.w * 0.08)), y0 = box.y + Math.min(24, Math.max(6, Math.round(box.h * 0.2)));
		await page.mouse.move(x0, y0);
		await page.mouse.down();
		await page.mouse.move(x0 + Math.min(160, box.w - 20), y0 + 2, { steps: 12 });
		await page.mouse.up();
		await sleep(400);
		const text = await page.evaluate(() => { const s = getSelection(); return s && !s.isCollapsed ? s.toString().slice(0, 40) : null; });
		if (text === null) { throw new Error('no selection in the note card'); }
		return { text, x: x0, y: y0 };
	};

	/** The layout of the card in pixels, with the chat controls checked against the card box. */
	const layout = () => page.evaluate(() => {
		const card = document.querySelector('.reader-widget');
		if (!card) { return null; }
		const box = e => { if (!e) { return null; } const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom), right: Math.round(r.right), scrollH: e.scrollHeight, clientH: e.clientHeight }; };
		const q = s => card.querySelector(s);
		const cardR = card.getBoundingClientRect();
		const inside = e => { if (!e) { return null; } const r = e.getBoundingClientRect(); return { visible: r.height > 0 && r.top >= cardR.top - 1 && r.bottom <= cardR.bottom + 1 && r.left >= cardR.left - 1 && r.right <= cardR.right + 1, top: Math.round(r.top), bottom: Math.round(r.bottom), h: Math.round(r.height) }; };
		const chatHost = q('.reader-chat-host');
		const chatScrollable = chatHost ? chatHost.scrollHeight > chatHost.clientHeight + 1 : null;
		// DEMOW-0159 (Notes cards): the notes box is ONE column of small cards; the voice cards live inside it.
		const list = q('.reader-notes-list');
		const clip = (a, b) => ({ top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom) });
		const cards = list ? [...list.querySelectorAll('.reader-note-card')] : [];
		const openCard = cards.find(c => c.classList.contains('reader-note-card-open')) ?? null;
		const openBody = openCard ? openCard.querySelector('.reader-note-card-body') : null;
		const bodyLines = openBody ? [...openBody.querySelectorAll('p, li, h1, h2, h3, blockquote')] : [];
		const visibleBodyPx = (() => { let px = 0; const box = openCard ? openCard.getBoundingClientRect() : cardR; for (const l of (bodyLines.length ? bodyLines : (openBody ? [openBody] : []))) { const r = l.getBoundingClientRect(); const c = clip(r, box); px += Math.max(0, c.bottom - c.top); } return Math.round(px); })();
		const voiceCards = list ? [...list.querySelectorAll('.reader-audio-clip')] : [];
		const playBtns = voiceCards.map(r => r.querySelector('button.reader-audio-play')).filter(Boolean);
		const listBox = list ? list.getBoundingClientRect() : cardR;
		const playVisibleNow = playBtns.filter(b => { const r = b.getBoundingClientRect(); return r.top >= listBox.top - 1 && r.bottom <= listBox.bottom + 1; }).length;
		const doc = q('.reader-left');
		return {
			card: box(card), stacked: card.classList.contains('reader-stacked'),
			left: doc ? { ...box(doc), atLeast200: doc.getBoundingClientRect().width >= 200 } : null,
			right: box(q('.reader-right')),
			toolbar: box(q('.reader-toolbar')),
			notesHost: box(q('.reader-notes-host')),
			list: list ? { ...box(list), cards: cards.length, voiceCards: voiceCards.length, playButtons: playBtns.length, playVisibleNow, scrollable: list.scrollHeight > list.clientHeight + 1 } : null,
			openCard: openCard ? { ...box(openCard), title: openCard.querySelector('.reader-note-card-title')?.textContent ?? null, sourceButton: !!openCard.querySelector('.reader-note-card-source'), hasMyNotes: !!openCard.querySelector('.reader-note-card-mynotes-title'), visibleBodyPx, bodyClamped: openBody ? getComputedStyle(openBody).webkitLineClamp : null } : null,
			chatHost: chatHost ? { ...box(chatHost), scrollable: chatScrollable } : null,
			chatMessages: box(q('.centered-chat-popup-messages')),
			chatInput: box(q('.centered-chat-popup-input-area')),
			chatInputBox: box(q('.centered-chat-popup-input')),
			chatSend: box(q('.centered-chat-popup-send-btn')),
			chatModelPick: box(q('.centered-chat-model-picker-btn')),
			chatControlsRow: box(q('.agent-central-controls')),
			chatDocked: box(q('.reader-chat-docked')),
			sendInsideCard: inside(q('.centered-chat-popup-send-btn')),
			modelPickInsideCard: inside(q('.centered-chat-model-picker-btn')),
			inputInsideCard: inside(q('.centered-chat-popup-input-area')),
			viewport: { w: innerWidth, h: innerHeight }
		};
	});
	measureLayout = layout;

	/** One card: opened, measured, optionally a Read aloud pressed, then the first note card expanded and measured. */
	const cardFull = async (id, { readAloud = false } = {}) => {
		await openCardAndWait(id);
		const opened = await layout();
		if (readAloud) {
			const sel = await selectInDocument();
			for (let i = 0; i < 4; i++) {
				await page.mouse.click(sel.x, sel.y, { button: 'right' }); await sleep(1200);
				const items = await menuItems();
				if (items.length) { await clickMenuItem('Read aloud'); await sleep(5000); break; }
				await sleep(1500);
			}
			await page.keyboard.press('Escape'); await sleep(300);
		}
		const withRecording = await layout();
		await h.shot(`0150-${id}-chat`);
		// DEMOW-0159: a click on a note card expands it in place (no note detail page any more)
		for (let i = 0; i < 4; i++) {
			const open = await page.locator('.reader-note-card-open').first().isVisible().catch(() => false);
			if (open) { await realClick('.reader-note-card-open'); await sleep(600); } // a second click folds it again
			await realClick('.reader-note-card');
			if (await page.locator('.reader-note-card-open').first().isVisible().catch(() => false)) { break; }
			await sleep(1500);
		}
		await h.shot(`0150-${id}-note`);
		const l = await layout();
		return { opened, withRecording, layout: l };
	};

	await h.openWorkspacesView();
	await openCardAndWait(`${CODE}-0001`);

	// --- 0. the fake key and speech model through the real Settings dialog (no real key, local service only) ---
	await rec('settingsFakeKey', () => pickSpeechModel());

	// --- 1. the card as it opens (two recordings on it): the chat controls must be inside the card ---
	await rec('layoutTwoClips', async () => {
		const l = await layout();
		await h.shot('0150-1-two-clips');
		return { chatHost: l.chatHost, chatMessages: l.chatMessages, chatInput: l.chatInput, chatSend: l.chatSend, chatModelPick: l.chatModelPick, sendInsideCard: l.sendInsideCard, modelPickInsideCard: l.modelPickInsideCard, inputInsideCard: l.inputInsideCard, left: l.left, notesHost: l.notesHost, list: l.list };
	});

	// --- 2. no recordings: open the card with clips 0 and hide the rows by pressing nothing (fresh card) ---
	await rec('noRecordings', async () => {
		await openCardAndWait(`${CODE}-0003`);
		const l = await layout();
		await h.shot('0150-2-no-recordings');
		// a note card expanded and folded again on this card too (DEMOW-0159: it expands in place)
		await realClick('.reader-note-card'); await sleep(800);
		const withNote = await layout();
		await h.shot('0150-2b-no-recordings-note-open');
		return { chatHost: l.chatHost, chatMessages: l.chatMessages, chatSend: l.chatSend, chatModelPick: l.chatModelPick, sendInsideCard: l.sendInsideCard, modelPickInsideCard: l.modelPickInsideCard, inputInsideCard: l.inputInsideCard, withNote: { chatHost: withNote.chatHost, chatSend: withNote.chatSend, chatModelPick: withNote.chatModelPick, sendInsideCard: withNote.sendInsideCard, modelPickInsideCard: withNote.modelPickInsideCard, openCard: withNote.openCard } };
	});

	// --- 3. one recording: a real Read aloud on the empty card ---
	await rec('oneRecording', async () => {
		const r = await cardFull(`${CODE}-0002`, { readAloud: true });
		return { opened: { chatHost: r.opened.chatHost, chatSend: r.opened.chatSend, chatModelPick: r.opened.chatModelPick, sendInsideCard: r.opened.sendInsideCard, modelPickInsideCard: r.opened.modelPickInsideCard }, withRecording: { list: r.withRecording.list, chatHost: r.withRecording.chatHost, chatSend: r.withRecording.chatSend, chatModelPick: r.withRecording.chatModelPick, sendInsideCard: r.withRecording.sendInsideCard, modelPickInsideCard: r.withRecording.modelPickInsideCard }, cardExpanded: { chatHost: r.layout.chatHost, chatSend: r.layout.chatSend, chatModelPick: r.layout.chatModelPick, sendInsideCard: r.layout.sendInsideCard, modelPickInsideCard: r.layout.modelPickInsideCard, openCard: r.layout.openCard } };
	});

	// --- 4. three recordings: two more Read aloud presses on the card with two ---
	await rec('threeRecordings', async () => {
		const r = await cardFull(`${CODE}-0001`, { readAloud: true });
		return { withRecording: { list: r.withRecording.list, chatHost: r.withRecording.chatHost, chatSend: r.withRecording.chatSend, chatModelPick: r.withRecording.chatModelPick, sendInsideCard: r.withRecording.sendInsideCard, modelPickInsideCard: r.withRecording.modelPickInsideCard }, cardExpanded: { chatHost: r.layout.chatHost, chatSend: r.layout.chatSend, chatModelPick: r.layout.chatModelPick, sendInsideCard: r.layout.sendInsideCard, modelPickInsideCard: r.layout.modelPickInsideCard, openCard: r.layout.openCard } };
	});

	// --- 5. a long note card: expanded in place, its whole text and the notes list scrolled to its end ---
	await rec('longNoteBodyScrolls', async () => {
		const r = await cardFull(`${CODE}-0004`);
		// the card is expanded by cardFull; scroll the notes list to its end with a real wheel over it: the last
		// line of the long card must become visible (the card itself does not scroll, the list does)
		const bodyBox = await page.locator('.reader-note-card-open .reader-note-card-body').first().boundingBox();
		await page.mouse.move(bodyBox.x + bodyBox.width / 2, bodyBox.y + bodyBox.height / 2);
		await page.mouse.wheel(0, 2000); await sleep(800);
		const endSeen = await page.evaluate(() => {
			const b = document.querySelector('.reader-note-card-open .reader-note-card-body');
			const list = document.querySelector('.reader-notes-list');
			if (!b || !list) { return null; }
			const lr = list.getBoundingClientRect();
			// the last text node of the expanded card is its last line
			const walker = document.createTreeWalker(b, NodeFilter.SHOW_TEXT);
			let lastNode = null;
			for (let n = walker.nextNode(); n; n = walker.nextNode()) { if (n.textContent.trim()) { lastNode = n; } }
			const txt = lastNode?.textContent ?? '';
			const end = txt.replace(/\s+$/, '').length;
			const range = lastNode && end > 0 ? document.createRange() : null;
			range?.setStart(lastNode, Math.max(0, end - 1));
			range?.setEnd(lastNode, end);
			const box = range?.getBoundingClientRect();
			return { scrollTop: list.scrollTop, scrollH: list.scrollHeight, clientH: list.clientHeight, atEnd: list.scrollTop + list.clientHeight >= list.scrollHeight - 2, lastLineText: txt.slice(Math.max(0, end - 40), end) || null, lastLineFullyVisible: box ? box.top >= lr.top - 1 && box.bottom <= lr.bottom + 1 : false };
		});
		await h.shot('0150-5-long-note-scrolled');
		await page.mouse.wheel(0, -2000); await sleep(500);
		return { openCard: r.layout.openCard, endSeen, chatHost: r.layout.chatHost, chatSend: r.layout.chatSend, chatModelPick: r.layout.chatModelPick, sendInsideCard: r.layout.sendInsideCard, modelPickInsideCard: r.layout.modelPickInsideCard };
	});

	// --- 6. the chat really works: pick a model from the list, type in the input, click Send with the mouse ---
	await rec('chatWorks', async () => {
		await openCardAndWait(`${CODE}-0001`);
		// the model picker: a real click opens the list; pick the fake key's gpt-4o-mini from it
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator('.reader-widget .centered-chat-model-picker-btn').first();
		const pickerBox = await picker.boundingBox();
		await picker.click({ timeout: 8000 }); await sleep(800);
		await page.locator('.reader-widget .centered-chat-model-search-input').first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
		const dropdown = await page.locator('.reader-widget .centered-chat-model-dropdown').first().isVisible().catch(() => false);
		const modelItems = await page.locator('.reader-widget .centered-chat-model-dropdown .centered-chat-model-item:not(.is-empty):not(.centered-chat-model-configure)').count();
		const itemTexts = await page.locator('.reader-widget .centered-chat-model-dropdown .centered-chat-model-item').allInnerTexts();
		await h.shot('0150-6-model-dropdown');
		let picked = null;
		const item = page.locator('.reader-widget .centered-chat-model-dropdown .centered-chat-model-item[data-model="gpt-4o-mini"]').first();
		if (await item.count()) { await item.click({ timeout: 8000 }); await sleep(800); picked = 'gpt-4o-mini'; }
		else { await page.keyboard.press('Escape'); await sleep(400); }
		const pickerLabel = await page.locator('.reader-widget .centered-chat-model-picker-label').first().innerText().catch(() => null);
		// type in the input and press Send with a real mouse click; the fake service answers locally
		const input = page.locator('.reader-widget .centered-chat-popup-input').first();
		await input.click({ timeout: 8000 }); await sleep(300);
		await input.fill('A test question for the Reader chat'); await sleep(300);
		await h.shot('0150-6-typed');
		const send = page.locator('.reader-widget .centered-chat-popup-send-btn').first();
		const sendBox = await send.boundingBox();
		const chatBefore = fake.asked.filter(a => a.kind === 'chat').length;
		await send.click({ timeout: 8000 }); await sleep(4000);
		const chatAfter = fake.asked.filter(a => a.kind === 'chat').length;
		const answerSeen = await page.locator('.reader-widget .centered-chat-popup-messages').first().innerText().catch(() => '');
		await h.shot('0150-6-after-send');
		return { typed: 'A test question for the Reader chat', sendBox, pickerBox, dropdownVisible: dropdown, modelItems, itemTexts: itemTexts.slice(0, 8), picked, pickerLabel, chatRequests: chatAfter - chatBefore, answerSeen: answerSeen.includes('local test answer'), messagesText: answerSeen.slice(-200) };
	});

	// --- 7. the narrow windows 1200 and 1000 ---
	await rec('narrowWindows', async () => {
		const out = [];
		for (const [w, id] of [[1200, `${CODE}-0005`], [1000, `${CODE}-0006`]]) {
			await page.setViewportSize({ width: w, height: 1000 }); await sleep(1500);
			await openCardAndWait(id);
			const l = await layout();
			out.push({ width: w, stacked: l.stacked, leftWidth: l.left?.w, leftAtLeast200: l.left?.atLeast200, cardW: l.card?.w, rightW: l.right?.w, cardH: l.card?.h, chatHost: l.chatHost, chatMessages: l.chatMessages, chatSend: l.chatSend, chatModelPick: l.chatModelPick, sendInsideCard: l.sendInsideCard, modelPickInsideCard: l.modelPickInsideCard, inputInsideCard: l.inputInsideCard });
			await h.shot(`0150-7-window-${w}`);
			// item 2 at this width too: expand a card, the input area stays visible, then fold it again
			await realClick('.reader-notes-list .reader-note-card'); await sleep(900);
			const ln = await layout();
			out.push({ width: w, cardExpanded: true, cardH: ln.card?.h, stacked: ln.stacked, sendInsideCard: ln.sendInsideCard, modelPickInsideCard: ln.modelPickInsideCard, inputInsideCard: ln.inputInsideCard, chatMessages: ln.chatMessages, openCard: ln.openCard });
			await h.shot(`0150-7-window-${w}-note-open`);
			await realClick('.reader-note-card-open'); await sleep(600);
		}
		await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(1200);
		return out;
	});

	// --- 8. a note menu on a card: four items, one Esc closes; another card expanded in place ---
	await rec('noteMenuAndAnotherCard', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const point = await selectInNoteBody().catch(async () => { await realClick('.reader-note-card'); await sleep(800); return selectInNoteBody(); });
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(point.x, point.y, { button: 'right' }); await sleep(900);
			if ((await menuItems()).length) { break; }
			await sleep(1200);
		}
		const menu = await menuItems();
		await h.shot('0150-8-note-menu');
		await page.keyboard.press('Escape'); await sleep(600);
		const afterEsc = await menuItems();
		// another card: a click on it expands it in place (no Back to list any more, DEMOW-0159)
		await realClick('.reader-note-card-open'); await sleep(600); // fold the first one again
		const cards = await page.locator('.reader-note-card').count();
		const titles = await page.locator('.reader-note-card .reader-note-card-title').allInnerTexts();
		const pick = Math.min(1, Math.max(0, cards - 1));
		await realClick('.reader-note-card', pick); await sleep(1000);
		const afterPick = await layout();
		await h.shot('0150-8b-another-note');
		return { menuItems: menu, afterOneEsc: afterEsc, titles, cardPicked: pick, anotherCardExpanded: { title: afterPick.openCard?.title, open: !!afterPick.openCard, sendInsideCard: afterPick.sendInsideCard, modelPickInsideCard: afterPick.modelPickInsideCard } };
	});

	// --- 9. the voice cards: every play button is reached by scrolling the notes card column ---
	await rec('audioScrollAllRows', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const before = await layout();
		const host = page.locator('.reader-notes-list').first();
		await host.hover();
		await page.mouse.wheel(0, 600); await sleep(800);
		const afterScroll = await page.evaluate(() => {
			const h = document.querySelector('.reader-notes-list');
			if (!h) { return null; }
			const hr = h.getBoundingClientRect();
			const btns = [...h.querySelectorAll('.reader-audio-clip button')];
			return { scrollTop: h.scrollTop, scrollH: h.scrollHeight, clientH: h.clientHeight, buttons: btns.length, visibleNow: btns.filter(b => { const r = b.getBoundingClientRect(); return r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1; }).length };
		});
		await h.shot('0150-9-audio-scrolled');
		await page.evaluate(() => { const h = document.querySelector('.reader-notes-list'); if (h) { h.scrollTop = 0; } });
		await sleep(300);
		// every play button must be reachable: scroll through the column and collect which card buttons were fully seen
		const seenRows = await page.evaluate(async () => {
			const h = document.querySelector('.reader-notes-list');
			if (!h) { return null; }
			const btns = [...h.querySelectorAll('.reader-audio-clip button')];
			const seen = new Set();
			for (let top = 0; top <= h.scrollHeight; top += 60) {
				h.scrollTop = top;
				await new Promise(r => setTimeout(r, 60));
				const hr = h.getBoundingClientRect();
				btns.forEach((b, i) => { const r = b.getBoundingClientRect(); if (r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1) { seen.add(i); } });
			}
			h.scrollTop = 0;
			return { buttons: btns.length, seen: [...seen].sort((a, b) => a - b) };
		});
		await page.mouse.wheel(0, -1200); await sleep(600);
		// the play / pause button of a row really works: a mouse press starts the audio (the row shows the pause
		// icon and its time moves), a second press pauses it. The clip files of the sample tickets are real WAVs.
		const rowState = () => page.evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => ({
			draw: r.getAttribute('data-reader-audio-draw'),
			playing: r.getAttribute('data-reader-audio-playing'),
			time: r.getAttribute('data-reader-audio-time'),
			status: r.querySelector('.reader-audio-status')?.textContent ?? null,
			buttonTitle: r.querySelector('button.reader-audio-play')?.title ?? null,
			icon: r.querySelector('button.reader-audio-play span')?.className ?? null
		})));
		const ready = await rowState();
		await realClick('.reader-audio-play'); await sleep(1500);
		const playing = await rowState();
		await h.shot('0150-9b-audio-playing');
		await realClick('.reader-audio-play'); await sleep(800);
		const paused = await rowState();
		await h.shot('0150-9c-audio-paused');
		return { before: { cards: before.list?.cards, voiceCards: before.list?.voiceCards, playVisibleNow: before.list?.playVisibleNow, scrollable: before.list?.scrollable }, afterScroll, seenRows, allButtonsReachable: seenRows ? seenRows.seen.length === seenRows.buttons : false, playPause: { ready, playing, paused }, card: before.card };
	});

	// --- 10. the Source button of a card: it goes back to the source in the document and does NOT expand or fold
	//         the card, and the card column does not move (DEMOW-0159 item 5) ---
	await rec('sourceButtonGoesToSource', async () => {
		await openCardAndWait(`${CODE}-0001`);
		// a card may still be expanded from an earlier step: the first card is folded again here
		if (await page.locator('.reader-note-card-open').first().isVisible().catch(() => false)) { await realClick('.reader-note-card-open'); await sleep(600); }
		const before = await layout();
		const source = page.locator('.reader-note-card .reader-note-card-source').first();
		const tip = await source.getAttribute('title').catch(() => null);
		await source.click({ timeout: 8000 }); await sleep(1500);
		const after = await layout();
		await h.shot('0150-10-source-click');
		const shown = await page.evaluate(() => ({
			file: document.querySelector('.reader-widget .reader-file-select')?.value ?? null,
			docText: (document.querySelector('.reader-widget .reader-doc-text, .reader-widget .reader-doc-markdown, .reader-widget .reader-pdf-page')?.textContent ?? '').slice(0, 120)
		}));
		return {
			sourceTip: tip, shown,
			cardNotExpandedBySource: !after.openCard, sameCardCount: after.list?.cards === before.list?.cards,
			cardHeightSame: after.card?.h === before.card?.h, sendInsideCard: after.sendInsideCard, modelPickInsideCard: after.modelPickInsideCard
		};
	});

	// --- 10b. the stacked card (window 1000) WITH voice cards and a card expanded: an expanded card must NOT cover
	// the voice cards or the document: every play button is hit-testable and clickable, every card button is reached
	// by scrolling the notes column, the document is not covered, and the expanded card shows its whole text. ---
	await rec('stackedNoteOpenKeepsAudio', async () => {
		const out = [];
		// what a real mouse hits at a point (the element under it, named by its class)
		const hitAt = (x, y) => page.evaluate(([x, y]) => {
			const e = document.elementFromPoint(x, y);
			if (!e) { return null; }
			if (e.closest('.reader-audio-clip button')) { return 'play-button'; }
			if (e.closest('.reader-notes-list')) { return 'notes-card-column'; }
			if (e.closest('.reader-left')) { return 'document'; }
			return (e.className && String(e.className).split(' ')[0]) || e.tagName;
		}, [x, y]);
		// the play buttons of every voice card: fully inside the notes column AND a real click reaches the button
		const probeAudio = async () => page.evaluate(() => {
			const h = document.querySelector('.reader-notes-list');
			if (!h) { return null; }
			const hr = h.getBoundingClientRect();
			const btns = [...h.querySelectorAll('.reader-audio-clip button')];
			return {
				scrollTop: h.scrollTop, scrollH: h.scrollHeight, clientH: h.clientHeight, buttons: btns.length,
				hits: btns.map(b => {
					const r = b.getBoundingClientRect();
					const inBox = r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1;
					const e = inBox ? document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) : null;
					return { top: Math.round(r.top), bottom: Math.round(r.bottom), inBox, hit: e ? (e.closest('.reader-audio-clip button') ? 'play-button' : (e.closest('.reader-notes-list') ? 'notes-card-column' : String(e.className).split(' ')[0] || e.tagName)) : null };
				})
			};
		});
		// scroll the notes column through its whole height and collect which card buttons were fully seen AND hit-testable
		const seenRows = () => page.evaluate(async () => {
			const h = document.querySelector('.reader-notes-list');
			if (!h) { return null; }
			const btns = [...h.querySelectorAll('.reader-audio-clip button')];
			const seen = new Set();
			for (let top = 0; top <= h.scrollHeight; top += 60) {
				h.scrollTop = top;
				await new Promise(r => setTimeout(r, 60));
				const hr = h.getBoundingClientRect();
				btns.forEach((b, i) => {
					const r = b.getBoundingClientRect();
					if (r.top >= hr.top - 1 && r.bottom <= hr.bottom + 1) {
						const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
						if (e && e.closest('.reader-audio-clip button')) { seen.add(i); }
					}
				});
			}
			h.scrollTop = 0;
			return { buttons: btns.length, seen: [...seen].sort((a, b) => a - b) };
		});
		for (const [label, id] of [['one-clip', `${CODE}-0002`], ['three-clips', `${CODE}-0001`]]) {
			await page.setViewportSize({ width: 1000, height: 1000 }); await sleep(1500);
			const r = await cardFull(id, { readAloud: true }); // opens the card, presses Read aloud, expands the first card
			const open = await layout();
			const audioOpen = await probeAudio();
			const seenOpen = await seenRows();
			// the document must not be covered by the notes column either
			const docR = await page.locator('.reader-left').first().boundingBox();
			const docHit = docR ? await hitAt(docR.x + docR.width / 2, docR.y + docR.height / 2) : null;
			await h.shot(`0150-10b-stacked-${label}-note-open`);
			// a REAL mouse click on the first play button while a card is expanded (must not be intercepted)
			await page.evaluate(() => { const h = document.querySelector('.reader-notes-list'); if (h) { h.scrollTop = 0; } });
			await sleep(300);
			let clickResult = 'no button';
			const btn = page.locator('.reader-notes-list .reader-audio-clip button').first();
			if (await btn.count()) {
				try { await btn.click({ timeout: 5000 }); clickResult = 'clicked'; } catch (e) { clickResult = 'ERROR ' + String(e).slice(0, 200); }
				await sleep(800);
				// stop it again (a second press pauses); only this run's own sound
				try { await btn.click({ timeout: 5000 }); } catch { /* the card may have re-drawn */ }
				await sleep(400);
			}
			// fold the expanded card again: the same probes with the card folded
			await realClick('.reader-note-card-open'); await sleep(600);
			const closed = await layout();
			const audioClosed = await probeAudio();
			out.push({
				label, stacked: open.stacked, cardH: open.card?.h, cards: open.list?.cards, voiceCards: open.list?.voiceCards,
				cardExpanded: { openCard: open.openCard, audio: audioOpen, seenRows: seenOpen, allRowsReachable: seenOpen ? seenOpen.seen.length === seenOpen.buttons : false, docHitAtCenter: docHit, playClick: clickResult, sendInsideCard: open.sendInsideCard, modelPickInsideCard: open.modelPickInsideCard, inputInsideCard: open.inputInsideCard },
				cardFolded: { cardH: closed.card?.h, audio: audioClosed, firstPlayHit: audioClosed?.hits?.[0]?.hit ?? null }
			});
		}
		await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(1200);
		return out;
	});

	// --- 11. the card height is the same in every state (item 5): no / two voice cards, a card expanded / folded ---
	await rec('heightStability', async () => {
		const heights = [];
		const grab = async (label) => { const l = await layout(); heights.push({ label, h: l?.card?.h, stacked: l?.stacked, msgH: l?.chatMessages?.h, cardExpanded: !!l?.openCard, visibleBodyPx: l?.openCard?.visibleBodyPx, sendVisible: l?.sendInsideCard?.visible, modelPickVisible: l?.modelPickInsideCard?.visible }); };
		await openCardAndWait(`${CODE}-0003`); await grab('none-folded');
		await realClick('.reader-note-card'); await sleep(800); await grab('none-expanded');
		await realClick('.reader-note-card-open'); await sleep(600); await grab('none-folded-again');
		await openCardAndWait(`${CODE}-0001`); await grab('two-folded');
		await realClick('.reader-note-card'); await sleep(800); await grab('two-expanded');
		await realClick('.reader-note-card-open'); await sleep(600); await grab('two-folded-again');
		await page.setViewportSize({ width: 1000, height: 1000 }); await sleep(1500);
		await grab('two-folded-1000');
		await realClick('.reader-note-card'); await sleep(800); await grab('two-expanded-1000');
		await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(1200);
		const hs = heights.map(x => x.h);
		return { heights, allSame: hs.every(v => v === hs[0]), max: Math.max(...hs), atMost750: Math.max(...hs) <= 750 };
	});

	// --- 12. the console errors of this run ---
	await rec('rendererAndConsoleErrors', async () => ({ console: h.consoleErrors().slice(0, 40), renderer: h.rendererErrors().slice(0, 40) }));
} finally {
	await fake.close().catch(() => undefined);
	await h?.stop().catch(() => undefined);
	try { removeTempDirs?.(src); } catch { /* keep the folder when removal fails */ }
}
console.log(fail ? 'CHECK FAILED' : 'CHECK DONE');
process.exit(fail);
