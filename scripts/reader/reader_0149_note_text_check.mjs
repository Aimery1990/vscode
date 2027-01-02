/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0149 (DEMOW-0159 Notes cards): the check of the note text of the Reader card, in the REAL app.
// The right column is the Notes card column above the Agent Central chat: it measures how much of an EXPANDED
// card is visible (a card expands in place, there is no note detail page any more), whether a selection in a
// card opens the Reader menu (and one Esc closes it), whether its Source button goes back to the source, and
// what the card looks like with no, one and three voice cards. Every step is recorded in facts.json and
// screenshotted; the screenshots are read by hand afterwards.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_0149_note_text_check.mjs [dark|light]
//
//   RDR_0149_ONLY=<step[,step]>  runs only these steps (a short try of some steps)
//   RDR_0149_RESULTS=<folder>    where facts.json and the screenshots go (default: results/reader_review/<theme>-0149)
//   RDR_CODE=<CODE>              the ticket code of the sample workspace (default RDR)
//
// The six sample cards are written BEFORE the app starts, so the app's ticket index knows every one of them.
// The app is an isolated test instance (check/lib/harness.mjs): its own user data, HOME and workspace copy;
// the fake speech service below is a local server of this run only, with a fake API key. No real key and no
// outside service is used. The script closes its own window and exits 0 when every step ran.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// the harness lives in the check folder (the same place check/reader_review_run.mjs takes it from)
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = process.env.RDR_0149_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', `${theme}-0149`);
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0149-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0149', CODE, 'RDR Reader 0149');

/**
 * A small sample ticket of its own (nothing of the user's): one txt document and one Reader card.
 * `clips` is how many read aloud rows the card value already holds when it opens (the card adds its own rows
 * when a Read aloud is pressed); `longNote` writes a Note child with twelve lines of its own text, so the
 * note detail can be measured with a body that is longer than the room it gets.
 */
const ticket = (ws, id, { clips = 0, longNote = false } = {}) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const doc = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'].join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), doc);
	const texts = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'];
	const audioClips = texts.slice(0, clips).map((text, i) => ({ fileName: `2026010${i}-0900-a.txt.wav`, text, source: 'a.txt', createdAt: 1767225600000 + i * 60000 }));
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
	if (longNote) {
		// a Note child of this ticket with twelve lines of its own (a real note folder, read by the notes list)
		writeNoteChild(ws, id, `${id}L`, 'A long note about the fox', Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog number ${i + 1}.`));
	} else {
		// a short Note child of this ticket (a real note folder, read by the notes list): two notes so the list has
		// another row to click after "Back to list"
		writeNoteChild(ws, id, `${id}N`, 'Note about the quick brown fox', ['The quick brown fox jumps over the lazy dog.', 'A second line of the note text.', 'A third line of the note text.', 'A fourth line of the note text.', 'A fifth line of the note text.', 'A sixth line of the note text.', '(Source: a.txt)', 'My notes']);
		writeNoteChild(ws, id, `${id}M`, 'A second note for the list', ['A second note the Reader card lists.', 'Its own first line of text.', 'Its own second line of text.', 'Its own third line of text.', 'Its own fourth line of text.', 'Its own fifth line of text.', '(Source: a.txt)', 'More notes here.']);
	}
};

/** Writes one Note child ticket folder (ticket.md + README.md, the files the app writes for a note). */
const writeNoteChild = (ws, id, noteId, title, lines) => {
	const nd = path.join(ws, id, noteId, '.agents');
	fs.mkdirSync(nd, { recursive: true });
	fs.writeFileSync(path.join(nd, 'ticket.md'), `# ${noteId}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${noteId}\n- **Ticket Path**: ${id}/${noteId}\n- **Ticket Type**: note\n- **Type Definition**: A Note stores memos.\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Ticket Code**: ${CODE}\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: None\n- **Self Defined Data Value**: None\n\n- **Current AI Agent**: None\n- **Status**: Todo\n- **Priority**: Medium\n`);
	fs.writeFileSync(path.join(nd, 'README.md'), `# ${noteId}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${noteId}\n- **Ticket Type**: note\n- **Title**: ${title}\n- **Description**: ${lines.join('<br>')}<br>(Source: a.txt)\n`);
};
// the six sample cards, written before the app starts (the app's ticket index knows every one of them)
ticket(WS, `${CODE}-0001`, { clips: 2 });                    // three recordings after one Read aloud press
ticket(WS, `${CODE}-0002`, { clips: 0 });                    // one recording (one Read aloud press)
ticket(WS, `${CODE}-0003`, { clips: 0 });                    // no recording at all
ticket(WS, `${CODE}-0004`, { clips: 0, longNote: true });    // a long note body
ticket(WS, `${CODE}-0005`, { clips: 0 });                    // window 1200
ticket(WS, `${CODE}-0006`, { clips: 0 });                    // window 1000
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 6 }, null, 2));

/**
 * A local OpenAI-compatible speech endpoint of THIS run only (the Reader TTS uses /v1/audio/speech and the model
 * table comes from /v1/models). It makes a short wav, so a Read aloud needs no paid service and no real key.
 */
async function startFakeSpeech() {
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

const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
const listDir = p => { try { return fs.readdirSync(p); } catch { return []; } };
/** The child ticket folders of a ticket and which of them are Note tickets. */
const childrenOf = (h, id) => {
	const base = path.join(h.mainWs, id);
	return listDir(base).filter(n => n !== 'attachments' && !n.startsWith('.') && fs.statSync(path.join(base, n)).isDirectory()).map(n => {
		const readme = read(path.join(base, n, '.agents', 'README.md')) ?? '';
		return { id: n, ticketType: (readme.match(/-\s*\*\*Ticket Type\*\*:\s*(\S+)/) || [])[1], title: (readme.match(/-\s*\*\*Title\*\*:\s*(.+)$/) || [])[1]?.trim() };
	});
};

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_0149_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1; try { await h.shot(`0149-ERROR-${key}`); } catch { } }
	console.log(key, JSON.stringify(facts[key]).slice(0, 500));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

let h;
const fake = await startFakeSpeech();
try {
	h = await AnyAgentHarness.start({
		name: `rdr-0149-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], extraArgs: [],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;
	console.log('SCRIPT VERSION 32 (Back to list before a refresh; six-line note fixture)');

	// --- small helpers (each one a REAL mouse / key action where the user does it with a mouse) ---
	/** A REAL mouse click on the centre of a CSS selector (fails when the element is not clickable there). */
	const realClick = async (selector, nth = 0) => { await page.locator(selector).nth(nth).click({ timeout: 15000 }); await sleep(1200); };
	/** Opens a ticket and waits until its Reader card is drawn (a REAL wait on the card, retried).
	 *  The ticket is opened with a REAL Ctrl+Alt+J and "AnyAgent: Go to Ticket" (the harness helper's quick input stays
	 *  hidden in some windows); when that does not draw the card, the command palette with the title is tried instead. */
	const openCardAndWait = async (id, timeout = 60000) => {
		const t0 = Date.now();
		const drawn = async () => await page.locator('.reader-widget .reader-doc-text').first().isVisible().catch(() => false);
		let byPalette = false;
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('ControlOrMeta+Alt+J'); await sleep(800);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) {
				await box.fill(id); await sleep(1000); await page.keyboard.press('Enter');
			} else {
				byPalette = true; // the Go to Ticket input never showed: the command palette with the ticket title instead
				await page.keyboard.press('ControlOrMeta+Shift+P'); await sleep(800);
				if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); }
			}
			await sleep(2500);
			if (await drawn()) { break; }
		console.log(`openCardAndWait: card not drawn for ${id} after ${Math.round((Date.now() - t0) / 1000)}s${byPalette ? ' (palette path)' : ''}`);
			await sleep(1000);
		}
		await sleep(1500);
	};
	/** A REAL mouse click on ONE item of the open Reader menu, by its exact label (through the menu itself). */
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: Math.min(timeout, 5000) });
		await sleep(800);
	};
	/** The menu items that are open now (a monaco context menu, also inside a shadow root). */
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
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
			const inputs = form.locator('input');
			await inputs.nth(0).fill('RDR 0149 speech key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('refresh', async () => {
			const credCard = page.locator('.aas-card:has-text("RDR 0149 speech key")').last();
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
		await h.shot('0149-0-settings');
		return { endpoint: fake.baseUrl, log, requests: fake.asked.filter(a => a.kind === 'speech').length };
	};
	// A REAL mouse selection of the words of the document (the first text node, or the one holding `want`).
	const selectInDocument = async (want) => {
		const point = await page.evaluate(want => {
			const e = want
				? ([...document.querySelectorAll('.reader-doc-text p, .reader-doc-text div, .reader-doc-text span, .reader-doc-text')].find(x => x.textContent.includes(want.slice(0, 12))) ?? document.querySelector('.reader-doc-text'))
				: document.querySelector('.reader-doc-text');
			if (!e) { return null; }
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n = w.nextNode();
			while (n && !n.textContent.trim()) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; return b ? { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() } : null;
		}, want ?? null);
		if (!point) { throw new Error('no text node in the document'); }
		return point;
	};
	// A REAL mouse selection of the words of an EXPANDED note card (DEMOW-0159: a card expands in place, there is no
	// note detail page any more); the card is scrolled into the window first.
	const selectInNoteBody = async () => {
		await page.locator('.reader-note-card').first().click({ timeout: 8000 }).catch(() => undefined); // expand the first card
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
		await page.mouse.move(x0 + Math.min(160, box.w - 20), y0 + Math.min(40, box.h - 10), { steps: 6 });
		await page.mouse.up();
		await sleep(400);
		const text = await page.evaluate(() => { const s = getSelection(); return s && !s.isCollapsed ? s.toString().slice(0, 40) : null; });
		if (text === null) { throw new Error('no selection in the note card'); }
		return { text, x: x0, y: y0 };
	};
	/** The whole layout of the card, in pixels: what the card and its boxes measure now. */
	const layout = () => page.evaluate(async () => {
		const card = document.querySelector('.reader-widget');
		if (!card) { return null; }
		const box = e => { if (!e) { return null; } const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), bottom: Math.round(r.bottom), right: Math.round(r.right), scrollH: e.scrollHeight, clientH: e.clientHeight }; };
		// card 10: the model picker is folded into the line under the input: shown first
		card?.querySelector('.agent-central-reader-line[aria-expanded="false"]')?.click(); await new Promise(r => setTimeout(r, 300));
		const q = s => card.querySelector(s);
		// DEMOW-0159 (Notes cards): ONE column of small cards; the voice cards are cards in it
		const list = q('.reader-notes-list');
		const openCard = list ? [...list.querySelectorAll('.reader-note-card')].find(c => c.classList.contains('reader-note-card-open')) ?? null : null;
		const openBody = openCard ? openCard.querySelector('.reader-note-card-body') : null;
		const lines = openBody ? [...openBody.querySelectorAll('p, li, h1, h2, h3, blockquote')] : [];
		const chatMessages = card.querySelector('.centered-chat-popup-messages');
		const doc = q('.reader-left');
		return {
			card: box(card), stacked: card.classList.contains('reader-stacked'),
			left: doc ? box(doc) : null, right: box(q('.reader-right')),
			toolbar: box(q('.reader-toolbar')),
			notesHost: box(q('.reader-notes-host')),
			notesBody: box(card.querySelector('.reader-notes-body')),
			list: list ? { ...box(list), cards: [...list.querySelectorAll('.reader-note-card')].length, voiceCards: [...list.querySelectorAll('.reader-audio-clip')].length, playButtons: [...list.querySelectorAll('button.reader-audio-play')].length, hidden: false } : null,
			openCard: openCard ? {
				...box(openCard), shown: true,
				scrollHeight: openCard.scrollHeight, clientHeight: openCard.clientHeight, canScroll: openCard.scrollHeight > openCard.clientHeight + 1,
				body: box(openBody), bodyScrollHeight: openBody?.scrollHeight ?? null,
				bodyScrolls: !!openBody && openBody.scrollHeight > openBody.clientHeight + 1,
				sourceButton: box(openCard.querySelector('.reader-note-card-source')), myNotesTitle: box(openCard.querySelector('.reader-note-card-mynotes-title')),
				titleText: openCard.querySelector('.reader-note-card-title')?.textContent ?? null,
				bodyTextLines: lines.length, bodyLineHeight: lines[0] ? Number(getComputedStyle(lines[0]).lineHeight.replace('px', '')) : null,
				bodyFontPx: openBody ? Number(getComputedStyle(openBody).fontSize.replace('px', '')) : null
			} : null,
			chatHost: box(q('.reader-chat-host')),
			chatMessages: chatMessages ? { ...box(chatMessages), scrollHeight: chatMessages.scrollHeight, minH: getComputedStyle(chatMessages).minHeight } : null,
			chatInput: box(card.querySelector('.centered-chat-popup-input-area')),
			chatSend: box(card.querySelector('.centered-chat-popup-send-btn')),
			chatModelPick: box(card.querySelector('.centered-chat-model-picker-btn')),
			chatControlsRow: box(card.querySelector('.agent-central-controls')),
			chatInputBox: box(card.querySelector('.centered-chat-popup-input')),
			chatDocked: box(card.querySelector('.reader-chat-docked')),
			viewport: { w: innerWidth, h: innerHeight }
		};
	});
	/** The pixels of an expanded card that are inside the notes column AND inside the card (what the user can read). */
	const visibleBody = async () => page.evaluate(() => {
		const card = document.querySelector('.reader-widget');
		const list = card?.querySelector('.reader-notes-list');
		const open = list?.querySelector('.reader-note-card-open') ?? null;
		const body = open?.querySelector('.reader-note-card-body');
		if (!body) { return null; }
		const clip = (a, b) => a && b ? { top: Math.max(a.top, b.top), bottom: Math.min(a.bottom, b.bottom), left: Math.max(a.left, b.left), right: Math.min(a.right, b.right) } : null;
		const cardRect = card.getBoundingClientRect();
		const dRect = list.getBoundingClientRect();
		const box = e => e.getBoundingClientRect();
		// every text line of the card body (a paragraph, a list item or a heading), cut at the boxes it is inside
		const lineRects = [...body.querySelectorAll('p, li, blockquote, h1, h2, h3')].map(e => box(e));
		const visibleLines = clipRect => { let px = 0; for (const r of (lineRects.length ? lineRects : [body.getBoundingClientRect()])) { const c = clip(r, clipRect); if (c) { px += Math.max(0, c.bottom - c.top); } } return Math.round(px); };
		const source = open.querySelector('.reader-note-card-source');
		const sRect = source ? source.getBoundingClientRect() : null;
		const sClip = sRect ? clip(sRect, cardRect) : null;
		const sCard = sRect ? clip(sRect, dRect) : null;
		const lineHeight = Number(getComputedStyle(body).lineHeight.replace('px', '')) || 18;
		return {
			bodyPx: Math.round(box(body).height), bodyScrollPx: body.scrollHeight, detailPx: Math.round(dRect.height), detailScrollPx: list.scrollHeight,
			visibleBodyPx: visibleLines(dRect), visibleBodyInCardPx: visibleLines(cardRect), cardPx: Math.round(cardRect.height),
			visibleBodyLines: visibleLines(dRect) / lineHeight, lineHeightPx: lineHeight,
			sourceVisibleInCard: !!sClip && sClip.bottom - sClip.top >= Math.min(18, (sRect?.height ?? 18)), sourceVisibleInList: !!sCard && sCard.bottom - sCard.top >= Math.min(18, (sRect?.height ?? 18)),
			sourceBox: sRect ? { y: Math.round(sRect.y), h: Math.round(sRect.height), bottom: Math.round(sRect.bottom) } : null,
			bodyText: (body.textContent || '').slice(0, 80)
		};
	});
	/**
	 * One card of the sample workspace: the card is opened (its Note children are on disk from the fixture), its layout
	 * measured, then the first note row is clicked and the note detail is measured: the pixels of its body, a real mouse
	 * wheel scroll, a selection in the body with its right-click menu and one Esc. `readAloud` presses Read aloud in
	 * the document first (a real recording row).
	 */
	const cardWithNote = async (id, { readAloud = false } = {}) => {
		await openCardAndWait(id);
		const opened = await layout();
		let docMenu = null;
		if (readAloud) {
			const sel = await selectInDocument();
			// the right-click is tried again while the app is still busy and the menu does not open (a real user clicks again)
			for (let i = 0; i < 4; i++) {
				await page.mouse.click(sel.x, sel.y, { button: 'right' }); await sleep(1200);
				const items = await menuItems();
				if (items.length) { docMenu = items; await clickMenuItem('Read aloud'); await sleep(5000); break; }
				await sleep(1500);
			}
			await page.keyboard.press('Escape'); await sleep(300);
		} else {
			const sel = await selectInDocument();
			for (let i = 0; i < 4; i++) {
				await page.mouse.click(sel.x, sel.y, { button: 'right' }); await sleep(1200);
				const items = await menuItems();
				if (items.length) { docMenu = items; break; }
				await sleep(1500);
			}
			await page.keyboard.press('Escape'); await sleep(300);
		}
		const withRecording = await layout();
		await h.shot(`0149-${id}-card`);
		// the card: clicked again while the app is still busy and the click does not land (a real user clicks again);
		// a second click on an already expanded card folds it again (DEMOW-0159: no detail page, no Back to list)
		for (let i = 0; i < 4; i++) {
			const open = await page.locator('.reader-note-card-open').first().isVisible().catch(() => false);
			if (open) { await realClick('.reader-note-card-open'); await sleep(600); }
			await realClick('.reader-note-card');
			if (await page.locator('.reader-note-card-open').first().isVisible().catch(() => false)) { break; }
			await sleep(1500);
		}
		await h.shot(`0149-${id}-detail`).catch(() => undefined);
		const l = await layout();
		const visible = await visibleBody();
		// a REAL mouse wheel inside the notes column: a longer card is read by scrolling the column
		const box = await page.evaluate(() => { const e = document.querySelector('.reader-notes-list'); const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
		await page.mouse.move(box.x, box.y);
		for (let i = 0; i < 6; i++) { await page.mouse.wheel(0, 200); await sleep(150); }
		await sleep(400);
		const scrolled = await page.evaluate(() => {
			const e = document.querySelector('.reader-notes-list');
			const b = e.querySelector('.reader-note-card-open .reader-note-card-body');
			if (!e || !b) { return null; }
			const er = e.getBoundingClientRect();
			const last = b;
			const lr = last.getBoundingClientRect();
			return { detailScrollTop: Math.round(e.scrollTop), bodyScrollTop: Math.round(b.scrollTop), bodyScrollHeight: b.scrollHeight, bodyClientHeight: b.clientHeight, lastLineVisiblePx: lr ? Math.max(0, Math.round(Math.min(lr.bottom, er.bottom) - Math.max(lr.top, er.top))) : null, lastLineText: last.textContent.slice(0, 40) };
		});
		await h.shot(`0149-${id}-note-scrolled`);
		const point = await selectInNoteBody();
		// the right-click point is the middle of the notes column (the selection is put into the window's selection by
		// selectInNoteBody; the expanded card is scrolled into the window first so the click always lands in it)
		const clicked = await page.evaluate(() => { const e = document.querySelector('.reader-notes-list'); if (!e) { return null; } const r = e.getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; });
		if (!clicked) { throw new Error('no notes column to right-click'); }
		// the right-click is tried again while the app is still busy and the menu does not open (a real user clicks again)
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(clicked.x, clicked.y, { button: 'right' }); await sleep(900);
			const items = await menuItems();
			if (i === 0) { console.log(`DIAG ${id} note right-click: selected=${JSON.stringify(point.text)} at=${clicked.x},${clicked.y} menu=${JSON.stringify(items)}`); }
			if (items.length) { break; }
			await sleep(1200);
		}
		const menu = await menuItems();
		await h.shot(`0149-${id}-note-open`);
		await page.keyboard.press('Escape'); await sleep(600);
		const afterEsc = await menuItems();
		return { opened, docMenu, cards: withRecording?.list, layout: l, detail: l?.openCard, visible, selected: point.text, menuItems: menu, afterOneEsc: afterEsc, scrolled, noteMadeByHand: false };
	};

	await h.openWorkspacesView();

	await openCardAndWait(`${CODE}-0001`);

	// --- 1. the card with no note open (the layout that must not change) ---
	await rec('layoutNoNoteOpen', async () => {
		const l = await layout();
		await h.shot('0149-1-no-note-open');
		return l;
	});

	// --- 2. a note is opened: the body, the Open note button, the menu, one Esc ---
	await rec('openFirstNoteAndMeasure', async () => {
		const notes = childrenOf(h, `${CODE}-0001`);
		const r = await cardWithNote(`${CODE}-0001`);
		await h.shot('0149-2-note-open');
		return { notesBefore: notes, visible: r.visible, detail: r.detail, layout: r.layout, menuItems: r.menuItems, afterOneEsc: r.afterOneEsc };
	});

	// --- 3. a speech model, so a Read aloud makes a real clip row ---
	await rec('setSpeechModel', async () => pickSpeechModel());

		// --- 4. three readings: the notes column with its voice cards, a card expanded, its text selected, another card
	//         expanded in place (DEMOW-0159: the Source button of a card goes back to the source, no Open note button) ---
	await rec('threeRecordingsAndNotes', async () => {
		await cardWithNote(`${CODE}-0001`, { readAloud: true }); // one more reading: a voice card per reading
		const r = await cardWithNote(`${CODE}-0001`, { readAloud: true }); // and one more: the card keeps its cards
		// the card text can be SELECTED with a REAL mouse drag (the words of a card are selectable)
		const dragBox = await page.evaluate(() => { const e = document.querySelector('.reader-note-card-open .reader-note-card-body'); if (!e) { return null; } const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
		if (dragBox) { await page.mouse.move(dragBox.x + 4, dragBox.y + 6); await page.mouse.down(); await page.mouse.move(dragBox.x + Math.min(160, dragBox.w - 10), dragBox.y + 6, { steps: 8 }); await page.mouse.up(); await sleep(400); }
		const dragSelected = await page.evaluate(() => { const s = getSelection(); return { text: s ? s.toString().slice(0, 60) : '', inBody: !!(s && s.anchorNode && document.querySelector('.reader-note-card-open .reader-note-card-body')?.contains(s.anchorNode.nodeType === 1 ? s.anchorNode : s.anchorNode.parentElement)) }; });
		await h.shot('0149-4-note-body-selected');
		// the Source button of a card: a REAL mouse click on it (no expand or fold of the card, DEMOW-0159 item 5)
		const sourceBefore = await page.evaluate(() => ({ expanded: !!document.querySelector('.reader-note-card-open'), tip: document.querySelector('.reader-note-card .reader-note-card-source')?.getAttribute('title') ?? null }));
		await realClick('.reader-note-card .reader-note-card-source');
		const tabs = await page.locator('.tabs-container .tab').allInnerTexts();
		await h.shot('0149-5-open-note-tab');
		const sourceAfter = await page.evaluate(() => ({ expanded: !!document.querySelector('.reader-note-card-open'), cards: document.querySelectorAll('.reader-notes-list .reader-note-card').length, file: document.querySelector('.reader-widget .reader-file-select')?.value ?? null }));
		// the card column stays: another card of the same ticket is expanded in place
		await openCardAndWait(`${CODE}-0001`);
		const beforeBack = await page.evaluate(() => ({ expanded: !!document.querySelector('.reader-notes-list .reader-note-card-open'), cards: document.querySelectorAll('.reader-notes-list .reader-note-card').length }));
		const cards = await page.locator('.reader-notes-list .reader-note-card').count();
		const titles = await page.locator('.reader-notes-list .reader-note-card .reader-note-card-title').allInnerTexts();
		const pick = Math.min(1, Math.max(0, cards - 1)); // another card than the one expanded before
		for (let i = 0; i < 5; i++) {
			const open = await page.locator('.reader-note-card-open').first().isVisible().catch(() => false);
			console.log(`DIAG card loop ${i}: open=${open} widgets=${await page.locator('.reader-widget').count()} cards=${cards} pick=${pick}`);
			if (open) { await realClick('.reader-note-card-open'); await sleep(600); } // fold it again
			await realClick('.reader-notes-list .reader-note-card', pick); await sleep(800);
			const t = await page.evaluate(() => document.querySelector('.reader-note-card-open .reader-note-card-title')?.textContent ?? null);
			if (t === titles[pick]) { break; }
			await sleep(1500);
		}
		const afterBack = await page.evaluate(() => ({ expanded: !!document.querySelector('.reader-notes-list .reader-note-card-open'), cards: document.querySelectorAll('.reader-notes-list .reader-note-card').length }));
		const backVisible = await visibleBody();
		const backLayout = await layout();
		// the note body can be RIGHT-CLICKED with a selection: the four Reader items, and one Esc closes the menu
		const point = await selectInNoteBody();
		// the right-click is tried again while the app is still busy and the menu does not open (a real user clicks again)
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(point.x, point.y, { button: 'right' }); await sleep(900);
			if ((await menuItems()).length) { break; }
			await sleep(1200);
		}
		const menu = await menuItems();
		await h.shot('0149-4b-note-body-menu');
		await page.keyboard.press('Escape'); await sleep(600);
		const afterEsc = await menuItems();
		await h.shot('0149-6-back-to-list-and-another-note');
		return { dragSelected, sourceBefore, sourceAfter, tabsAfterOpen: tabs, beforeBack, afterBack, titles, cardPicked: pick, backVisible, backDetailTitle: backLayout?.openCard?.titleText, cards: r.cards, notes: childrenOf(h, `${CODE}-0001`), menuItems: menu, afterOneEsc: afterEsc, selected: point.text };
	});

	// --- 5. an expanded card with ONE voice card ---
	await rec('noteDetailWithOneRecording', async () => {
		const r = await cardWithNote(`${CODE}-0002`, { readAloud: true });
		return { cards: r.cards, visible: r.visible, detail: r.detail, menuItems: r.menuItems, afterOneEsc: r.afterOneEsc, scrolled: r.scrolled };
	});

	// --- 6. an expanded card with NO voice card at all ---
	await rec('noteDetailNoRecording', async () => {
		const r = await cardWithNote(`${CODE}-0003`);
		return { cards: r.cards, detail: r.detail, visible: r.visible, menuItems: r.menuItems, afterOneEsc: r.afterOneEsc, scrolled: r.scrolled };
	});

	// --- 7. a LONG note card: its three folded lines, then its whole text when it is expanded ---
	await rec('longNoteBodyScrolls', async () => {
		const r = await cardWithNote(`${CODE}-0004`);
		return { atTop: r.visible, layout: r.layout, scrolled: r.scrolled };
	});

	// --- 8. the narrow windows: the document keeps 200px and nothing spills out of the card ---
	await rec('narrowWindows', async () => {
		const out = [];
		for (const [w, name, id] of [[1200, '1200', `${CODE}-0005`], [1000, '1000', `${CODE}-0006`]]) {
			await page.setViewportSize({ width: w, height: 1000 }); await sleep(1500);
			const r = await cardWithNote(id);
			const l2 = r.layout;
			const card = l2?.card;
			const inside = [l2?.left, l2?.right, l2?.notesHost, l2?.chatHost, l2?.list, l2?.openCard].every(b => !b || (card && b.right <= card.right + 1 && b.bottom <= card.bottom + 1));
			out.push({ width: w, stacked: l2?.stacked, leftWidth: l2?.left?.w, documentAtLeast200: (l2?.left?.w ?? 0) >= 200, cardW: card?.w, rightW: l2?.right?.w, chatHost: l2?.chatHost, chatMessages: l2?.chatMessages, notesHost: l2?.notesHost, detail: l2?.openCard, visible: r.visible, nothingOutsideCard: inside, noNoteOpen: r.opened });
		}
		await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(1200);
		return out;
	});

	// --- 9. the document does not jump while a card is expanded or the list is refreshed ---
	await rec('documentDoesNotJump', async () => {
		const r = await cardWithNote(`${CODE}-0003`);
		const withNote = r.layout;
		// a refresh with a card expanded: the refresh button of the column is clicked (the cards do not cover it)
		await realClick('.reader-notes-refresh'); await sleep(2000);
		for (let i = 0; i < 4; i++) {
			await realClick('.reader-notes-list .reader-note-card');
			if (await page.locator('.reader-note-card-open').first().isVisible().catch(() => false)) { break; }
			await sleep(1500);
		}
		const stillOpen = await layout();
		// the document box compared WITHIN the card (the page itself may scroll a few pixels when the ticket re-draws;
		// the card must not move the reading document inside itself)
		const rel = (l, card) => l && card ? { x: l.x - card.x, y: l.y - card.y, w: l.w, h: l.h } : null;
		const same = (a, b) => a && b && a.x === b.x && a.y === b.y && a.w === b.w && a.h === b.h;
		const noCard = r.opened?.card, withCard = withNote?.card, stillCard = stillOpen?.card;
		return { noNoteOpen: r.opened?.left, withNote: withNote?.left, stillOpen: stillOpen?.left, documentBoxStays: same(rel(r.opened?.left, noCard), rel(withNote?.left, withCard)) && same(rel(withNote?.left, withCard), rel(stillOpen?.left, stillCard)), cardStaysExpanded: !!stillOpen?.openCard };
	});

	// --- 10. the console errors of this run (a plain sentence first, then the raw ones) ---
	await rec('rendererAndConsoleErrors', async () => ({ console: h.consoleErrors().slice(0, 40), renderer: h.rendererErrors().slice(0, 40) }));
} finally {
	await fake.close();
	if (h) { await h.stop(); }
	removeTempDirs([src, h?.home, h?.root]);
}
console.log(fail ? 'FACTS WRITTEN WITH ERRORS' : 'ALL STEPS RAN');
process.exit(fail);