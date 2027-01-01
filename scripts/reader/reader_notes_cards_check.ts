/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 (Notes cards): the check of the new Notes card column of the Reader card, in the REAL app.
// The right column is TWO boxes now: the Notes box on top (ONE column of small cards: a plain note card per
// Note child ticket and a voice card per reading aloud clip) and the Agent Central chat below; the separate
// "Read aloud" box is gone. The seven acceptance steps of the goal are the seven steps below, each with a
// screenshot: 1 fixture, 2 two boxes with the three old cards, 3 Read aloud on book.pdf page 5 (one new voice
// card, autoplay, pause and continue), 4 a note from b.md below the voice card, 5 the long note expands and
// folds in place, 6 the Source button jumps back to book.pdf page 5 while b.md is open, 7 close and reopen:
// every card is there, the order is the same and nothing sounds by itself.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_notes_cards_check.ts dark
//   (TypeScript without type annotations: Node 24 runs it directly, like build/hygiene.ts)
//
//   RDR_NOTES_ONLY=<step[,step]>  runs only these steps (a short try of some steps)
//   RDR_NOTES_RESULTS=<folder>    where facts.json and the screenshots go
//   RDR_CODE=<CODE>               the ticket code of the sample workspace (default RDR)
//
// The sample card is written BEFORE the app starts. The app is an isolated test instance
// (check/lib/harness.mjs): its own user data, HOME and workspace copy; the fake speech service below is a
// local server of this run only, with a fake API key. No real key and no outside service is used.
// Dark theme only, as the goal asks.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = 'dark'; // the goal asks for the dark theme only
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = process.env.RDR_NOTES_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'dark-notes-cards');
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-notes-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader Notes cards', CODE, 'RDR Reader Notes cards');

/** A short WAV of this run only (a sine tone), used for the sample clip AND by the fake speech service. */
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

/** A small, valid multi-page PDF of this run only: one page per entry of `pages`, Helvetica text lines. */
const makePdf = pages => {
	const esc = s => s.replace(/[\\()]/g, m => '\\' + m);
	const contentOf = lines => {
		let s = 'BT\n/F1 12 Tf\n16 TL\n40 780 Td\n';
		for (const l of lines) { s += `(${esc(l)}) Tj T*\n`; }
		return s + 'ET\n';
	};
	const parts = [];
	const n = pages.length;
	const pageIds = pages.map((_, i) => 4 + i * 2);
	const kids = pageIds.map(id => `${id} 0 R`).join(' ');
	parts[1] = '<< /Type /Catalog /Pages 2 0 R >>';
	parts[2] = `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`;
	parts[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
	pages.forEach((lines, i) => {
		const pid = 4 + i * 2, cid = pid + 1;
		const content = contentOf(lines);
		parts[pid] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${cid} 0 R >>`;
		parts[cid] = `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`;
	});
	let out = '%PDF-1.4\n';
	const offsets = [];
	for (let i = 1; i < parts.length; i++) {
		offsets[i] = Buffer.byteLength(out);
		out += `${i} 0 obj\n${parts[i]}\nendobj\n`;
	}
	const xrefStart = Buffer.byteLength(out);
	const count = parts.length;
	out += `xref\n0 ${count}\n0000000000 65535 f \n`;
	for (let i = 1; i < count; i++) { out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`; }
	out += `trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
	return Buffer.from(out, 'latin1');
};

const PDF_PAGES = [
	['The Reader field guide', 'A short book about reading on a screen.', 'Chapter one: the page and the eye.'],
	['Chapter one: the page and the eye', 'Pages are the oldest window there is.', 'A page holds a line and a line holds a thought.'],
	['Chapter two: notes in the margin', 'Readers write what they read.', 'A note is a small door into a big book.'],
	['Chapter three: reading aloud', 'The voice carries the words out loud.', 'A reading keeps the place it was read from.'],
	['Chapter four: quiet rooms', 'The fifth page speaks of quiet reading rooms.', 'In a quiet room every line is easy to find.'],
	['Chapter five: sources', 'A source says where a passage came from.', 'File and page together point the way back.'],
	['Chapter six: cards', 'Notes can live on small cards.', 'One card, one thought, one clear border.'],
	['Chapter seven: order', 'Cards stand in the order they were made.', 'The earliest is on top and the newest is last.'],
	['Chapter eight: expand and fold', 'A long card shows its first lines only.', 'One click opens it where it stands.'],
	['Chapter nine: the button row', 'Every card carries its own small buttons.', 'A play button and a source button are enough.'],
	['Chapter ten: themes', 'Colors come from the theme, not from a value.', 'Dark and light both read the same card.'],
	['Chapter eleven: narrow cards', 'A narrow card keeps its column of cards.', 'The document keeps its reading width.'],
	['Chapter twelve: reopening', 'A reopened card shows every card again.', 'Nothing sounds by itself on a re-open.'],
	['The end', 'Thank you for reading the field guide.', 'The quick brown fox jumps over the lazy dog.']
];

/** The sample ticket: book.pdf (14 pages) + b.md in attachments, two old note children (one long, one with the
 *  user's own My notes words) and one old recording, all written BEFORE the app starts. The old cards get times a
 *  few days in the PAST (relative to now), so a card made by the check itself always sorts at the bottom. */
const daysAgo = n => new Date(Date.now() - n * 86400000).toISOString();
const writeTicket = () => {
	const id = `${CODE}-0001`;
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });

	// the attachments of the fixture
	fs.writeFileSync(path.join(a, 'book.pdf'), makePdf(PDF_PAGES));
	fs.writeFileSync(path.join(a, 'b.md'), [
		'# A short markdown document', '',
		'A short note on reading markdown in the Reader card.', '',
		'Markdown renders headings, quotes and lists. A note made from this file keeps its source.', '',
		'The quick brown fox jumps over the lazy dog.', ''
	].join('\n'));
	const audioDir = path.join(a, 'reader-audio');
	fs.mkdirSync(audioDir, { recursive: true });
	const oldClip = { fileName: '20260101-0900-old-read.wav', text: 'An old recording made before this check.', source: 'book.pdf', page: 3, createdAt: Date.now() - 8 * 86400000 };
	fs.writeFileSync(path.join(audioDir, oldClip.fileName), wavOf(oldClip.text));

	// the card value: the book shown, the one old recording as a voice card
	fs.writeFileSync(path.join(d, 'ticket.md'), [
		`# ${id}`, '', '## Overview', '',
		`- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '',
		'### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '',
		'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:',
		`  - **Reader 1**: ${JSON.stringify({ fileName: 'book.pdf', kind: 'pdf', audioClips: [oldClip] })}`, '',
		'- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''
	].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader notes cards\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));

	// the two old note children: a long one and one the user wrote their own My notes words in
	writeNoteChild(id, `${id}L`, 'A long note about the fox', daysAgo(10), [
		...Array.from({ length: 12 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog number ${i + 1}.`),
		'(Source: book.pdf)'
	]);
	writeNoteChild(id, `${id}M`, 'A note the user wrote their own words in', daysAgo(9), [
		'A note the Reader card lists with the user words under it.',
		'## My notes',
		'My own words about this note, written by the user.',
		'(Source: b.md, page 1)'
	]);
};

const writeNoteChild = (parentId, noteId, title, createdAt, lines) => {
	const nd = path.join(WS, parentId, noteId, '.agents');
	fs.mkdirSync(nd, { recursive: true });
	fs.writeFileSync(path.join(nd, 'ticket.md'), [
		`# ${noteId}`, '', '## Overview', '',
		`- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${noteId}`, `- **Ticket Path**: ${parentId}/${noteId}`,
		'- **Ticket Type**: note', '- **Type Definition**: A Note stores memos.', '',
		'### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`,
		`- **Created At**: ${createdAt}`, '', '- **Status**: Todo', '- **Priority**: Medium', ''
	].join('\n'));
	fs.writeFileSync(path.join(nd, 'README.md'), `# ${noteId}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${noteId}\n- **Ticket Type**: note\n- **Created At**: ${createdAt}\n- **Title**: ${title}\n- **Description**: ${lines.join('<br>')}<br>\n`);
};

writeTicket();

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
			// a chat answer of THIS run only (no outside service)
			if (req.method === 'POST' && /\/chat\/completions$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				asked.push({ url: req.url, kind: 'chat', model: body.model });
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
const onlySteps = (process.env.RDR_NOTES_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1; try { await h.shot(`notes-ERROR-${key}`); } catch { } }
	console.log(key, JSON.stringify(facts[key]).slice(0, 700));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

let h;
const fake = await startFakeSpeech();
try {
	h = await AnyAgentHarness.start({
		name: `rdr-notes-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], extraArgs: [],
		settings: { 'workbench.colorTheme': 'Default Dark Modern' }
	});
	const page = h.page;
	console.log('SCRIPT VERSION 1 (Notes cards check, DEMOW-0159)');

	/** Opens the sample ticket and waits until its Reader card is drawn (a PDF or a text document). */
	const openCardAndWait = async (id, timeout = 60000) => {
		const t0 = Date.now();
		const drawn = async () => await page.locator('.reader-widget .reader-pdf-page, .reader-widget .reader-doc-text, .reader-widget .reader-doc-markdown').first().isVisible().catch(() => false);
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
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 10000 }); await sleep(1000); return 'menu opened'; });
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
			await form.locator('input').nth(0).fill('RDR notes cards speech key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		await step('fetchModels', async () => {
			// Save Credential only stores models that were fetched: click Fetch Models first (the fake service lists gpt-4o-mini and tts-1)
			const fetch = page.locator('.aas-add-credential-form button:has-text("Fetch Models")').first();
			await fetch.waitFor({ state: 'visible', timeout: 8000 });
			await fetch.click({ timeout: 5000 });
			await sleep(3000);
			return 'fetched';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			await picker.waitFor({ state: 'visible', timeout: 20000 });
			// the option values are JSON references: pick by evaluate (a TTS model when there is one, else the last)
			const picked = await page.evaluate(() => {
				const sel = document.querySelector('select.aas-speech-model-select');
				if (!sel) { return 'no picker'; }
				const opts = [...sel.options].filter(o => o.value !== '');
				if (!opts.length) { return 'no models in the picker'; }
				const pick = opts.find(o => /tts/i.test(`${o.value} ${o.label}`)) ?? opts[opts.length - 1];
				sel.value = pick.value;
				sel.dispatchEvent(new Event('change', { bubbles: true }));
				return pick.value.slice(0, 120);
			});
			await sleep(1000);
			return 'picked ' + picked;
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		return { endpoint: fake.baseUrl, log };
	};

	/** A REAL mouse selection of a passage that holds `needle` inside `selector` (the first match). */
	const selectPassage = async (selector, needleRe) => {
		const point = await page.evaluate(({ selector, source }) => {
			const e = document.querySelector(selector);
			if (!e) { return null; }
			const re = new RegExp(source, 'i');
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT); let n = w.nextNode();
			while (n && !re.test(n.textContent)) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange();
			const m = n.textContent.match(re);
			const at = m ? m.index : 0;
			r.setStart(n, at); r.setEnd(n, Math.min(n.textContent.length, at + 60));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; return b ? { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() } : null;
		}, { selector, source: needleRe });
		if (!point) { throw new Error(`no text matching ${needleRe} in ${selector}`); }
		return point;
	};

	/** The card column as it stands: every card with its kind, its text head and its Source button title. */
	const cardsNow = () => page.evaluate(() => {
		const cards = [...document.querySelectorAll('.reader-notes-list .reader-note-card')];
		return cards.map(c => ({
			// the card states its kind: 'note' for a note card, 'clip' for a voice card of a reading
			kind: (c.getAttribute('data-reader-card-kind') ?? (c.classList.contains('reader-audio-card') ? 'clip' : 'note')) === 'clip' ? 'voice' : 'note',
			time: c.getAttribute('data-reader-card-time'),
			title: c.querySelector('.reader-note-card-title')?.textContent ?? null,
			open: c.classList.contains('reader-note-card-open'),
			source: c.querySelector('.reader-note-card-source')?.getAttribute('title') ?? null,
			playing: c.getAttribute('data-reader-audio-playing'),
			text: (c.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80)
		}));
	});

	await h.openWorkspacesView();

	// --- 1. the fixture: the ticket with book.pdf (14 pages), b.md, two old notes and one old recording ---
	await rec('fixture', () => {
		const id = `${CODE}-0001`;
		const a = path.join(WS, id, 'attachments');
		const files = fs.readdirSync(a).sort();
		const kids = fs.readdirSync(path.join(WS, id)).filter(n => fs.statSync(path.join(WS, id, n)).isDirectory() && n !== 'attachments').sort();
		const pdf = fs.statSync(path.join(a, 'book.pdf')).size;
		return { attachments: files, noteChildren: kids, pdfBytes: pdf, oldClip: '20260101-0900-old-read.wav', created: ['long note 10 days ago', 'my notes note 9 days ago', 'old recording 8 days ago'] };
	});

	// --- 0. the fake key and speech model through the real Settings dialog (before anything reads aloud) ---
	await openCardAndWait(`${CODE}-0001`);
	await rec('settingsFakeKey', () => pickSpeechModel());

	// --- 2. the right column is TWO boxes: Notes above, Agent Central below, no Read aloud box; three cards ---
	await rec('openTwoBoxes', async () => {
		const boxes = await page.evaluate(() => {
			const card = document.querySelector('.reader-widget');
			const notes = card?.querySelector('.reader-notes-host');
			const chat = card?.querySelector('.reader-chat-host');
			const audio = card?.querySelector('.reader-audio-host');
			const list = card?.querySelector('.reader-notes-list');
			const style = list ? getComputedStyle(list) : null;
			const cardBorder = list?.querySelector('.reader-note-card') ? getComputedStyle(list.querySelector('.reader-note-card')).borderTopWidth : null;
			return {
				notesHost: !!notes, chatHost: !!chat, audioHostGone: !audio,
				voiceCardInList: !!card?.querySelector('.reader-notes-list .reader-audio-clip'),
				noteCardBorder: cardBorder,
				listGap: style ? (style.rowGap || style.gap) : null,
				notesAboveChat: !!(notes && chat && notes.getBoundingClientRect().top < chat.getBoundingClientRect().top)
			};
		});
		const cards = await cardsNow();
		await h.shot('notes-2-open');
		const ok = boxes.notesHost && boxes.chatHost && boxes.audioHostGone && boxes.voiceCardInList && boxes.notesAboveChat
			&& cards.length === 3 && boxes.noteCardBorder === '1px'
			&& cards[0].kind === 'note' && /long note/i.test(cards[0].text)
			&& cards[1].kind === 'note' && /own words/i.test(cards[1].text)
			&& cards[2].kind === 'voice' && /old recording/i.test(cards[2].text);
		if (!ok) { fail = 1; }
		return { boxes, cards, ok };
	});

	// --- 3. Read aloud on book.pdf page 5: ONE new voice card at the bottom, it plays by itself, pauses and goes on ---
	await rec('readAloudPage5', async () => {
		// scroll to page 5 and select its sentence in the PDF text layer
		let sel = null;
		for (let i = 0; i < 12 && !sel; i++) {
			sel = await page.evaluate(() => {
				const hosts = [...document.querySelectorAll('.reader-pdf-page')];
				const host = hosts[4];
				if (!host) { return null; }
				host.scrollIntoView({ block: 'start' });
				const band = [...host.querySelectorAll('.reader-textlayer-line, .reader-pdf-textlayer span')].find(b => /fifth page speaks/i.test(b.textContent ?? ''));
				if (!band) { return null; }
				const w = document.createTreeWalker(band, NodeFilter.SHOW_TEXT); const n = w.nextNode();
				if (!n) { return null; }
				const r = document.createRange(); r.selectNodeContents(n);
				const s = getSelection(); s.removeAllRanges(); s.addRange(r);
				const b = r.getClientRects()[0]; return b ? { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() } : null;
			});
			if (!sel) { await sleep(1500); }
		}
		if (!sel) { throw new Error('page 5 of book.pdf did not render its text layer'); }
		// the right-click menu of the selection: Read aloud
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(sel.x, sel.y, { button: 'right' }); await sleep(1200);
			const items = await menuItems();
			if (items.length) { await clickMenuItem('Read aloud'); break; }
			await sleep(1500);
		}
		// the new voice card must start by itself; a short reading can end before a fixed wait is over, so poll
		let sawPlaying = false;
		for (let i = 0; i < 40; i++) {
			const cards = await cardsNow();
			const v = cards.filter(c => c.kind === 'voice' && /fifth page speaks/i.test(c.text)).pop();
			if (v && v.playing === 'true') { sawPlaying = true; break; }
			await sleep(500);
		}
		await page.keyboard.press('Escape'); await sleep(300);
		// the pause button of the new card: pause, then continue (right away, before a short reading ends)
		const btn = page.locator('.reader-notes-list .reader-note-card.reader-audio-card').last().locator('button.reader-audio-play');
		let paused = null, continued = null;
		if (await btn.count()) {
			await btn.click(); await sleep(500);
			paused = (await cardsNow()).slice(-1)[0]?.playing;
			await btn.click(); await sleep(500);
			continued = (await cardsNow()).slice(-1)[0]?.playing;
		}
		const after = await cardsNow();
		const playingByItself = sawPlaying;
		await h.shot('notes-3-read-aloud');
		const voiceCardsForPhrase = after.filter(c => c.kind === 'voice' && /fifth page speaks/i.test(c.text)).length;
		const ok = after.length === 4 && playingByItself && voiceCardsForPhrase === 1 && paused === 'false' && continued === 'true';
		if (!ok) { fail = 1; }
		return { cards: after, playingByItself, voiceCardsForPhrase, paused, continued, ok };
	});

	// --- 4. a note from b.md: it stands below the voice card ---
	await rec('noteFromB', async () => {
		await page.locator('.reader-file-select').selectOption('b.md'); await sleep(3000);
		const sel = await selectPassage('.reader-doc-markdown', 'reading markdown in the Reader card');
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(sel.x, sel.y, { button: 'right' }); await sleep(1200);
			const items = await menuItems();
			if (items.length) { break; }
			await sleep(1500);
		}
		await clickMenuItem('Make note'); await sleep(1500);
		await page.locator('.quick-input-widget input').fill('A note from b.md');
		await page.keyboard.press('Enter'); await sleep(8000);
		await page.keyboard.press('Escape'); await sleep(300);
		const cards = await cardsNow();
		const last = cards[cards.length - 1];
		const voiceAt = cards.findIndex(c => c.kind === 'voice' && /fifth page speaks/i.test(c.text));
		const times = cards.map(c => Number(c.time));
		const sorted = times.every((t, i) => i === 0 || t >= times[i - 1]);
		const ok = cards.length === 5 && last.kind === 'note' && last.title === 'A note from b.md' && voiceAt >= 0 && cards.length - 1 > voiceAt && sorted;
		await h.shot('notes-4-note-from-b');
		// debug: what the app wrote for the new note (the copied workspace), so the sort can be checked against the real file
		const noteDump = [];
		try {
			const root = path.join(h.mainWs, `${CODE}-0001`);
			for (const kid of fs.readdirSync(root).sort()) {
				const kd = path.join(root, kid);
				if (!fs.statSync(kd).isDirectory() || kid.startsWith('.')) { continue; }
				for (const f of ['.agents/README.md', '.agents/ticket.md', 'README.md', 'ticket.md']) {
					const p = path.join(kd, f);
					if (fs.existsSync(p)) { noteDump.push({ kid, file: f, head: fs.readFileSync(p, 'utf8').split('\n').slice(0, 14).join('\n') }); break; }
				}
			}
		} catch (e) { noteDump.push(String(e)); }
		if (!ok) { fail = 1; }
		return { cards, noteDump, ok };
	});

	// --- 5. the long note expands in place on a click, and folds again on the next click ---
	await rec('expandLongNote', async () => {
		const card = page.locator('.reader-note-card', { hasText: 'Line 12' }).first();
		const before = await card.evaluate(c => {
			const b = c.querySelector('.reader-note-card-body');
			return { open: c.classList.contains('reader-note-card-open'), clamped: b ? getComputedStyle(b).webkitLineClamp || getComputedStyle(b).lineClamp : null, bodyH: b?.clientHeight ?? 0, bodySH: b?.scrollHeight ?? 0 };
		});
		await card.click(); await sleep(600);
		const openState = await card.evaluate(c => {
			const b = c.querySelector('.reader-note-card-body');
			return { open: c.classList.contains('reader-note-card-open'), fullTextShown: !!b && b.scrollHeight <= b.clientHeight + 2, text: (b?.textContent ?? '').slice(0, 120), hasLine12: /Line 12/.test(b?.textContent ?? '') };
		});
		await h.shot('notes-5-expanded');
		await card.click(); await sleep(600);
		const closed = await page.evaluate(() => {
			const c = [...document.querySelectorAll('.reader-note-card')].find(x => /Line 12/.test(x.textContent ?? ''));
			return { open: c?.classList.contains('reader-note-card-open') ?? null };
		});
		await h.shot('notes-5-folded');
		// item 3 (second review round): the note the user wrote their own My notes words in shows the "My notes"
		// title and the user's words when it is expanded; a note WITHOUT My notes words shows no title at all
		const myNotesCard = page.locator('.reader-note-card', { hasText: 'own words' }).first();
		await myNotesCard.click(); await sleep(600);
		const myNotesState = await myNotesCard.evaluate(c => {
			const long = [...document.querySelectorAll('.reader-note-card')].find(x => /Line 12/.test(x.textContent ?? ''));
			return {
				open: c.classList.contains('reader-note-card-open'),
				titleShown: !!c.querySelector('.reader-note-card-mynotes-title'),
				wordsShown: /My own words about this note/.test(c.querySelector('.reader-note-card-mynotes-body')?.textContent ?? ''),
				longNoteHasNoMyNotesTitle: !!long && !long.querySelector('.reader-note-card-mynotes-title')
			};
		});
		await h.shot('notes-5-mynotes');
		await myNotesCard.click(); await sleep(400); // fold it back so the next step sees the list as before
		const ok = before.open === false && openState.open === true && openState.fullTextShown === true && openState.hasLine12 === true && closed.open === false
			&& myNotesState.open === true && myNotesState.titleShown === true && myNotesState.wordsShown === true && myNotesState.longNoteHasNoMyNotesTitle === true;
		if (!ok) { fail = 1; }
		return { before, openState, closed, myNotesState, ok };
	});

	// --- 6. b.md is open: the voice card's Source button jumps the document back to book.pdf page 5 ---
	await rec('sourceJumpsBack', async () => {
		const orderBefore = await cardsNow();
		const listTopBefore = await page.evaluate(() => document.querySelector('.reader-notes-list')?.scrollTop ?? null);
		// the voice card of step 3 is the one this step looks at; when this step runs ALONE (RDR_NOTES_ONLY without
		// step 3) the old recording of the fixture stands in: any Source button of book.pdf, and then only the file
		// switch, the folded card and the still list are asked for (the page-5 passage is not there to be seen)
		let src = page.locator('.reader-note-card-source[title="Source: book.pdf, page 5"]').first();
		const fromStepThree = await src.count() > 0;
		if (!fromStepThree) { src = page.locator('.reader-note-card-source[title^="Source: book.pdf"]').first(); }
		if (!(await src.count())) { throw new Error('no Source button of book.pdf on a card'); }
		const sourceTitle = await src.getAttribute('title');
		// a DOM click on the button (the app's own handler runs): a mouse click would first scroll the button into
		// view inside the list, which is the test moving the list and not the app (item 5: the list does not move)
		await src.evaluate(el => el.click()); await sleep(4000);
		const after = await page.evaluate(() => {
			const file = document.querySelector('.reader-file-select');
			const content = document.querySelector('.reader-doc-content');
			const band = [...(content?.querySelectorAll('.reader-pdf-page, .reader-textlayer-line, p, pre') ?? [])].find(e => /fifth page speaks/i.test(e.textContent ?? ''));
			const cr = content?.getBoundingClientRect();
			const br = band?.getBoundingClientRect();
			const voice = [...document.querySelectorAll('.reader-notes-list .reader-note-card.reader-audio-card')].pop();
			return {
				fileShown: file?.value ?? null,
				passageVisible: !!(cr && br && br.top >= cr.top - 2 && br.bottom <= cr.bottom + 2 && br.height > 0),
				voiceCardStillFolded: voice ? !voice.classList.contains('reader-note-card-open') : null,
				listTop: document.querySelector('.reader-notes-list')?.scrollTop ?? null
			};
		});
		await h.shot('notes-6-source');
		const orderAfter = (await cardsNow()).map(c => c.kind).join(',');
		// the list stands where it stood and shows the same cards in the same order (item 5: it does not move); the
		// passage of page 5 is asked for only when the voice card of step 3 is there to be clicked
		const ok = after.fileShown === 'book.pdf' && after.voiceCardStillFolded === true
			&& after.listTop === listTopBefore && orderAfter === orderBefore.map(c => c.kind).join(',')
			&& (!fromStepThree || after.passageVisible);
		if (!ok) { fail = 1; }
		return { sourceTitle, fromStepThree, listTopBefore, orderBefore: orderBefore.map(c => c.kind).join(','), orderAfter, after, ok };
	});

	// --- 7. close the ticket and open it again: every card is there, the order is the same, nothing sounds by itself ---
	await rec('reopen', async () => {
		await page.keyboard.press('Escape'); await sleep(300);
		await page.keyboard.press('ControlOrMeta+w'); await sleep(2500);
		const closedGone = await page.locator('.reader-widget').count() === 0;
		await openCardAndWait(`${CODE}-0001`);
		const cards = await cardsNow();
		await h.shot('notes-7-reopen');
		const kinds = cards.map(c => c.kind).join(',');
		const ok = closedGone && cards.length === 5
			&& kinds === 'note,note,voice,voice,note'
			&& cards[0].title === 'A long note about the fox'
			&& cards[2].text.includes('old recording')
			&& cards.slice(3).every(c => c.playing !== 'true');
		if (!ok) { fail = 1; }
		return { closedGone, cards, ok };
	});

	// --- 8. the console errors of this run ---
	await rec('rendererAndConsoleErrors', async () => ({ console: h.consoleErrors().slice(0, 40), renderer: h.rendererErrors().slice(0, 40) }));
} finally {
	await fake.close().catch(() => undefined);
	await h?.stop().catch(() => undefined);
	try { removeTempDirs?.(src); } catch { /* keep the folder when removal fails */ }
}
console.log(fail ? 'CHECK FAILED' : 'CHECK DONE');
process.exit(fail);
