/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 5 (Reader: the chat understands the material) — the check in the REAL app, in the order of the
// acceptance list. Every step takes a screenshot into `resultsDir` and writes what the FAKE model received into
// `facts.json`, so what the AI was given can be read back after the run.
//
//   notesScrollStays   - A: a new note / a new voice card is put in view, then a scroll of the user keeps the list where
//                        the user put it (no pull back, no seconds of a list that cannot be scrolled).
//   askAtPageFive      - 1: book.pdf (40 pages, only page 30 says "insurance"), on page 5, a plain typed question: the
//                        model gets pages 4, 5 and 6 and NOT page 30; the material chip names `book.pdf, page 5`.
//   askAtPageEight     - 2: page 8 -> the model gets pages 7, 8 and 9.
//   searchAndRead      - 3: "insurance": the model calls reader_material (search), gets page 30, reads page 30 and
//                        answers with the page number; the whole book is never sent at once.
//   askOnMarkdown      - 4: b.md -> the model gets the text of b.md and none of book.pdf any more.
//   chipRemovesIt      - 5: the cross of the chip -> the next question carries no material at all.
//   noTextPdf          - 6: a PDF whose pages are pictures only -> the user sees "This PDF has no text the AI can read."
//   sidePanelUnchanged - 7: the Agent Central panel at the far right asks a question: no material in what it sends.
//   askAiStillWorks    - the selection "Ask AI" still carries the selected words and their source (nothing of the old
//                        behaviour broke); the model choice of the chat is the user's own (never changed by the code).
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_chat_material_check.ts [dark|light]
//
//   RDR_CM_ONLY=<step[,step]>   runs only these steps
//   RDR_CM_RESULTS=<folder>     where facts.json and the screenshots go (default: results/reader_review/chat-material)
//   RDR_CODE=<CODE>             the ticket code of the sample workspace (default RCM)
//
// Dark theme by default. The sample tickets are written BEFORE the app starts. The app is an isolated test instance
// (check/lib/harness.mjs): its own user data, HOME and workspace copy; the fake chat / speech service below is a local
// server of this run only, with a fake API key. No real key and no outside service is used.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);
// the two sample PDFs (a 40-page book, a scanned document) live in a file of their own, so a short probe can read them
const { bookPdf, scannedPdf } = await import('./reader_chat_material_fixtures.ts');

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RCM';
const resultsDir = process.env.RDR_CM_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'chat-material');
fs.mkdirSync(resultsDir, { recursive: true });
// This folder holds ONE run of this check: what an earlier run of it left behind (its screenshots, its facts.json, its
// console log) is removed first, so a screenshot beside `facts.json` always belongs to the run that wrote it and a run
// never looks like it failed where it did not. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^cm-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-chat-material-'));
const WS = makeSyntheticWorkspace(src, 'Reader Chat Material', CODE, 'Reader Chat Material');

/** A short WAV of this run only (a sine tone), for the fake speech service (the voice card of A). */
const wavOf = text => {
	const rate = 16000, seconds = Math.min(3, Math.max(2, Math.round((text || '').length / 8)));
	const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i++) {
		const env = Math.min(1, i / (rate * 0.05), (samples - i) / (rate * 0.05));
		pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 7000 * Math.max(0, env)), i * 2);
	}
	const head = Buffer.alloc(44);
	head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
	head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
	head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
	head.writeUInt16LE(2, 34); head.writeUInt16LE(16, 36);
	head.write('data', 36); head.writeUInt32LE(2 * samples, 40);
	return Buffer.concat([head, pcm]);
};

const MARKDOWN = '# b\n\nThe markdown file b of this ticket. MARK-B-TEXT talks about the short file and its whole text.\n';

/** One sample ticket: a ticket.md / README.md / freestyle_schema.json and the given attachments. */
const ticket = (id, fields, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Chat material ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Chat material ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...fields] }));
};
const readerCard = file => ({ id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : 'text' });

ticket(`${CODE}-0001`, [readerCard('book.pdf')], {
	'book.pdf': bookPdf(40), 'b.md': MARKDOWN, 'scan.pdf': scannedPdf(3)
});
// Five notes already under the ticket, so the notes list of the card is taller than its box and really scrolls (A: a
// list that fits in its box cannot show whether the place the user chose stays). The files are in the real note format
// (`.agents/ticket.md` with `- **Ticket Type**: note`, `.agents/README.md` with Title and Description).
for (let i = 1; i <= 5; i++) {
	const id = `${CODE}-000${i + 1}`;
	const d = path.join(WS, `${CODE}-0001`, id, '.agents');
	fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Path**: ${CODE}-0001/${id}\n- **Ticket Type**: note\n- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.\n- **Title**: Existing note ${i}\n- **Description**: > The line ${i} of an existing note\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Path**: ${CODE}-0001/${id}\n- **Ticket Type**: note\n- **Title**: Existing note ${i}\n- **Description**: > The line ${i} of an existing note<br>(Source: book.pdf, page ${i})<br><br>## My notes\n`);
}
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

/** A local OpenAI-compatible endpoint of THIS run only: it keeps what it was given, so a step can read it back. */
async function startFakeModel() {
	const asked = [];
	// DEMOW-0162: when the check sets this, the chat calls answer "503 service down" (a model that cannot be reached)
	let failing = false;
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
				if (failing) {
					// DEMOW-0162: the model cannot be reached: no answer text at all (the chat tries again for a short while)
					asked.push({ kind: 'chat', model: body.model, stream: !!body.stream, tools: [], said: '(the model could not answer)', system: '', tail: [], fakeToolCalls: [], failing: true });
					res.writeHead(503, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ error: { message: 'fake service is down for this check' } }));
					return;
				}
				const messages = Array.isArray(body.messages) ? body.messages : [];
				const lastUser = [...messages].reverse().find(m => m.role === 'user');
				const said = typeof lastUser?.content === 'string' ? lastUser.content : JSON.stringify(lastUser?.content ?? '');
				// the messages of THIS question only (the conversation of the chat holds the earlier turns)
				const at = messages.lastIndexOf(lastUser);
				const tail = at >= 0 ? messages.slice(at) : messages;
				const tools = (body.tools ?? []).map(t => t?.function?.name ?? t?.name).filter(Boolean);
				const entry = {
					kind: 'chat', model: body.model, stream: !!body.stream, tools, said, fakeToolCalls: [],
					system: messages.filter(m => m.role === 'system').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n'),
					user: said, tail: tail.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 1200) : JSON.stringify(m.content ?? '').slice(0, 1200) }))
				};
				asked.push(entry);
				const label = /MATERIAL THE USER IS READING: (.*)/.exec(messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n'))?.[1];
				// the fake model of a question about a word: it calls the material tool twice (search the whole file, then
				// read the page the search named), so the check can see both halves of the search-and-read path
				const toolCall = n => {
					const args = n === 1 ? { action: 'search', term: 'insurance' } : { action: 'read', pages: [30] };
					entry.fakeToolCalls.push(args);
					return chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_fake_${n}`, type: 'function', function: { name: 'reader_material', arguments: JSON.stringify(args) } }] }, 'tool_calls');
				};
				const toolText = tail.filter(m => m.role === 'tool').map(m => typeof m.content === 'string' ? m.content : '').join('\n');
				if (/insurance/i.test(said)) {
					const results = tail.filter(m => m.role === 'tool').length;
					if (results === 0) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(toolCall(1) + 'data: [DONE]\n\n'); return; }
					if (results === 1) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(toolCall(2) + 'data: [DONE]\n\n'); return; }
				}
				// the answer: a page the material tool named is named back (the AI must say which page it used)
				const pageHit = /---\s*page\s+(\d+)\s+---/.exec(toolText)?.[1];
				const answer = pageHit
					? `According to the material this is on page ${pageHit}.`
					: label
						? `Answer from the material ${label}. The page used is named here (page 5 for a question about page 5).`
						: 'This is a local test answer from the fake service.';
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
		// DEMOW-0162: the check turns the "model cannot be reached" mode on and off for one step
		setFailing: (on: boolean) => { failing = on; },
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_CM_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`cm-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	console.log(key, JSON.stringify(typeof value === 'object' ? { right: value?.right } : value).slice(0, 300));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
const testHome = fs.mkdtempSync('/tmp/rdr-chat-material-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
try {
	h = await AnyAgentHarness.start({
		name: `rdr-chat-material-${theme}`, resultsDir, syntheticGlobal: true, home: testHome, workspaces: [{ src: WS, name: 'Reader Chat Material' }],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const { page } = h;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** Opens the sample ticket and waits until its Reader card is drawn. */
	const openCardAndWait = async (id = `${CODE}-0001`, timeout = 90000) => {
		const t0 = Date.now();
		const drawn = async () => await page.locator('.tabs-container .tab:has-text("' + id + '")').first().isVisible().catch(() => false)
			&& await page.locator('.reader-widget .reader-file-select:visible').first().isVisible().catch(() => false);
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('Meta+Alt+J'); await sleep(900);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(1000); await page.keyboard.press('Enter'); }
			else { await page.keyboard.press('Meta+Shift+P'); await sleep(800); if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); } }
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(3000); // the PDF pages render and the chat draws itself
	};

	/** The visible Reader card: the file shown, the chat, the material chip, the notes list. */
	const look = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		if (!card) { return null; }
		const chat = card.querySelector('.reader-chat-host');
		const chip = chat?.querySelector('.agent-central-material-chip');
		const list = card.querySelector('.reader-notes-list');
		const last = arr => (arr.length ? arr[arr.length - 1] : null);
		return {
			files: [...(card.querySelector('.reader-file-select')?.options ?? [])].map(o => o.value),
			shown: card.querySelector('.reader-file-select')?.value ?? null,
			chip: chip?.textContent?.trim() ?? null,
			chipCross: !!chat?.querySelector('.agent-central-remove-material-btn'),
			chipVisible: !!chip && chip.offsetParent !== null,
			// the page label of the document toolbar (`reader-doc-page-label`, shown for a PDF only)
			pageLabel: card.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			pages: card.querySelectorAll('.reader-pdf-page').length,
			cards: card.querySelectorAll('.reader-note-card').length,
			asked: chat ? [...chat.querySelectorAll('.centered-chat-msg-user')].map(m => m.textContent.trim().slice(0, 200)) : [],
			answered: chat ? last([...chat.querySelectorAll('.centered-chat-msg-ai')])?.textContent?.trim().slice(0, 1200) ?? null : null,
			notesList: list ? (() => {
				const lr = list.getBoundingClientRect();
				const cards = [...list.querySelectorAll('.reader-note-card')];
				const lastCard = cards[cards.length - 1];
				const r = lastCard?.getBoundingClientRect();
				return {
					top: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight,
					// the card that arrived last is fully inside the list box (A: a fresh card is put in view)
					cards: cards.length, lastTitle: lastCard?.querySelector('.reader-note-card-title')?.textContent?.trim() ?? null,
					freshFullyInView: !!r && r.height > 0 && r.top >= lr.top - 1 && r.bottom <= lr.bottom + 1
				};
			})() : null
		};
	});

	/** Picks the fake model for the chat of the Reader card (the user's own choice; the code never changes it). */
	const pickModel = async () => {
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator('.reader-chat-host .centered-chat-model-picker-btn:visible').first();
		if (!(await picker.count())) { return 'no picker'; }
		await picker.click({ timeout: 8000 }); await sleep(900);
		await page.locator('.reader-widget .centered-chat-model-search-input').first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
		const item = page.locator('.reader-chat-host .centered-chat-model-dropdown .centered-chat-model-item[data-model="gpt-4o-mini"]').first();
		if ((await item.count()) > 0) { await item.click({ timeout: 8000 }); await sleep(900); return 'gpt-4o-mini'; }
		const seen = await page.evaluate(() => [...document.querySelectorAll('.centered-chat-model-item')].map(e => e.getAttribute('data-model') ?? (e.textContent ?? '').trim().slice(0, 40)).slice(0, 12));
		await page.keyboard.press('Escape'); await sleep(400);
		return `no gpt-4o-mini item; the items seen were: ${JSON.stringify(seen)}`;
	};

	/** Types a question in the chat of the Reader card, sends it and waits until the fake model got it.
	 *  One question makes more than one model call (the answer itself, the check of the answer, a summary), so the calls
	 *  of THIS question are the ones whose last user message holds the question; `all` keeps every call of the step. */
	const askInCard = async (text, where = '.reader-chat-host') => {
		const before = fake.chats().length;
		const input = page.locator(`${where} .centered-chat-popup-input:visible`).first();
		await input.click({ timeout: 8000 }); await sleep(300);
		await input.fill(text); await sleep(300);
		await page.locator(`${where} .centered-chat-popup-send-btn:visible`).first().click({ timeout: 8000 });
		const t0 = Date.now();
		while (Date.now() - t0 < 40000) { await sleep(500); if (fake.chats().length > before) { break; } }
		await sleep(3500); // the answer is written and, with a tool call, the model is asked once more
		const all = fake.chats().slice(before);
		return { all, main: all.filter(c => (c.said ?? '').includes(text)) };
	};

	/** The material lines of one system prompt (what the model was told about the file), for the report. */
	const materialOf = sys => /MATERIAL THE USER IS READING[\s\S]{0,700}/.exec(sys ?? '')?.[0] ?? null;

	/** Waits until the chat of a Reader card shows an AI bubble whose words match, and gives back its text. An answer is
	 *  written while the answer runs, so one read after the send can still see the progress line of a half-written
	 *  bubble; the check waits for the words it looks for and falls back to the last read when they never come. */
	const waitAnswer = async (re: RegExp, where = '.reader-chat-host', ms = 30000) => {
		const t0 = Date.now();
		while (Date.now() - t0 < ms) {
			const text = await page.evaluate(sel => {
				const bubbles = [...document.querySelectorAll(`${sel} .centered-chat-msg-ai`)];
				return bubbles.length ? bubbles[bubbles.length - 1].textContent.trim() : null;
			}, where);
			if (text && re.test(text)) { return text; }
			await sleep(500);
		}
		return (await look())?.answered ?? null;
	};

	/** What every model call of one question was given, in short (which call is the answer, which the check). */
	const callsOf = sent => sent.all.map(c => ({ model: c.model, toolCount: (c.tools ?? []).length, tools: (c.tools ?? []).slice(0, 6), said: (c.said ?? '').replace(/\s+/g, ' ').slice(0, 160), system: (c.system ?? '').replace(/\s+/g, ' ').slice(0, 120) }));

	/** The calls of one question that were given the material: the answering calls of the chat (the planning, the test
	 *  cases and the check of the flow around an answer have their own prompt and get no material). */
	const materialCalls = sent => sent.all.filter(c => (c.system ?? '').includes('MATERIAL THE USER IS READING'));

	/** Shows one file of the Reader card and waits until the pages / the text are there. */
	const showFile = async (file) => {
		await page.locator('.reader-widget .reader-file-select:visible').first().selectOption(file);
		await sleep(3500);
	};

	/** Steps the PDF to a page with its own toolbar buttons. */
	const gotoPage = async (to) => {
		for (let i = 0; i < 45; i++) {
			const now = await page.evaluate(() => {
				const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
				const label = card?.querySelector('.reader-doc-toolbar .reader-doc-page-label');
				return label?.textContent?.match(/(\d+)/)?.[1] ?? null;
			});
			if (now === String(to)) { return true; }
			const btn = page.locator(`.reader-widget .reader-doc-toolbar button${Number(now) < to ? '.reader-pdf-next' : '.reader-pdf-prev'}:visible`).first();
			if (!(await btn.count())) { return false; }
			await btn.click({ timeout: 5000 }); await sleep(700);
		}
		return false;
	};

	// --- the model of this run: a fake key on the local fake service ---------------------------------------
	await rec('setupModel', async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 160)}`); return undefined; } };
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 10000 }); await sleep(1000); return 'clicked'; });
		await step('preferencesItem', async () => { await page.locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first().click({ timeout: 8000 }); await sleep(1500); return 'clicked'; });
		await step('dialog', async () => { await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 15000 }); return 'visible'; });
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(400);
			await form.locator('input').nth(0).fill('RCM material key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		const CRED = 'RCM material key'; // the title typed into the form above: the name of the key in the list
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		// The key is verified with the "Refresh" button of its own card: that asks the endpoint for its models, so the
		// models of the key are known. Without it the key has no models at all and the Speech Model list holds only
		// "Not set" (which is what made the pick below time out before).
		let saved = null;
		await step('refreshCredential', async () => {
			const card = page.locator(`.aas-provider-card[data-credential="${CRED}"]`).first();
			await card.waitFor({ state: 'visible', timeout: 20000 });
			await card.locator('button', { hasText: /^Refresh$/ }).first().click({ timeout: 8000 });
			const t0 = Date.now();
			while (Date.now() - t0 < 25000) {
				const text = await card.innerText().catch(() => '');
				if (/gpt-4o-mini/.test(text)) {
					saved = { listed: true, connected: /Connected/.test(text), endpoint: /Endpoint: (\S+)/.exec(text)?.[1] ?? null };
					return JSON.stringify(saved);
				}
				await sleep(700);
			}
			return 'the card shows no model of the key after Refresh';
		});
		// The Speech Model of this key: its list holds every model of the keys of the user, so the tts-1 of the fake
		// service can be picked here. The pick and what the list held are kept, so the step says what it really did.
		let speech = null;
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			await picker.waitFor({ state: 'visible', timeout: 20000 });
			const options = await picker.evaluate(sel => [...(sel as HTMLSelectElement).options].map(o => ({ value: o.value, label: o.label || (o.textContent ?? '').trim() })));
			const pick = options.find(o => /tts-1/.test(`${o.label} ${o.value}`));
			if (!pick) { return `no tts-1 in the list; the options were: ${JSON.stringify(options.map(o => o.label)).slice(0, 300)}`; }
			await picker.selectOption({ label: pick.label });
			await sleep(1500); // the dialog draws itself anew after a pick
			const value = await page.locator('select.aas-speech-model-select').first().evaluate(sel => (sel as HTMLSelectElement).value).catch(() => '');
			speech = { picked: pick.label, value: value.slice(0, 200), options: options.map(o => o.label) };
			return JSON.stringify({ picked: speech.picked, value: speech.value });
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		await h.shot('cm-0-models');
		const modelsSeen = fake.asked.filter(a => a.kind === 'models').map(a => a.url);
		const errors = log.filter(l => l.includes('ERROR'));
		// right: the key is saved and listed with its endpoint, the app really asked the fake service for its models, a
		// speech model is picked, and no step of the setup ran into an error
		const right = !!saved?.listed && !!saved?.endpoint?.includes('127.0.0.1') && modelsSeen.length > 0 && !!speech && errors.length === 0;
		return { right, endpoint: fake.baseUrl, credential: saved, speech, modelsSeen, errors, log };
	});

	// --- A: a new note and a new voice card, then a scroll of the user stays where it is ------------------------
	await rec('notesScrollStays', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		const model = await pickModel();
		// a note: right-click in the document, Make note, Enter accepts the suggested title
		const box = await page.locator('.reader-widget .reader-doc-content:visible').first().boundingBox();
		const x = box.x + Math.round(box.width / 2), y = box.y + Math.min(200, Math.round(box.height / 3));
		await page.mouse.click(x, y, { button: 'right' }); await sleep(1200);
		const menu = async () => await page.evaluate(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim());
		});
		let items = await menu();
		if (!items.length) { await page.mouse.click(x, y, { button: 'right' }); await sleep(1200); items = await menu(); }
		const noteItem = items.find(t => /^Make note$/.test(t));
		if (!noteItem) { throw new Error(`no "Make note" in the Reader menu; the items were: ${JSON.stringify(items)}`); }
		await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Make note$/ }).last().click({ timeout: 5000 });
		await sleep(1500);
		await page.locator('.quick-input-widget input').first().fill('A note made by the material check'); await sleep(500);
		await page.keyboard.press('Enter');
		await sleep(4000); // the note is made and the list shows the new card
		const afterNote = await look();
		await h.shot('cm-A1-note-made');
		// the user scrolls the list up: it stays there, also after the card keeps growing
		const listBox = await page.locator('.reader-widget .reader-notes-list:visible').first().boundingBox();
		await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
		await page.mouse.wheel(0, -2000); await sleep(600);
		const scrolledUp = (await look()).notesList;
		await sleep(1000);
		const afterOneSecond = (await look()).notesList;
		await h.shot('cm-A2-scrolled-up');
		await sleep(9000); // ten seconds in all: no watch pulls the list back during this time
		const afterTenSeconds = (await look()).notesList;
		// and the list can still be scrolled (it is not held still)
		await page.mouse.wheel(0, 1200); await sleep(600);
		const afterWheelDown = (await look()).notesList;
		await h.shot('cm-A3-scrolled-down');
		// a voice card: the same for a reading that was just made
		await page.mouse.click(x, y, { button: 'right' }); await sleep(1200);
		items = await menu();
		const voiceItem = items.find(t => /^Read aloud$/.test(t));
		let voice = null;
		if (voiceItem) {
			await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Read aloud$/ }).last().click({ timeout: 5000 });
			await sleep(12000); // the fake speech service makes the voice and the card draws the row again
			await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
			await page.mouse.wheel(0, -2000); await sleep(600);
			const up = (await look()).notesList;
			await sleep(9000);
			voice = { up, after: (await look()).notesList };
			await h.shot('cm-A4-voice-card');
		}
		// the list stood where the user put it (one second later and ten seconds later) and it still scrolls
		const stayed = afterOneSecond?.top === scrolledUp?.top && afterTenSeconds?.top === scrolledUp?.top;
		const moved = afterWheelDown?.top !== afterTenSeconds?.top;
		const grew = (afterNote?.cards ?? 0) > 0;
		const voiceStayed = !voice || voice.up.top === voice.after.top;
		// the list is tall enough to scroll and the user's scroll put it at the top, where it stands; a card that just
		// arrived was fully in view when it appeared (a list short enough to hold every card is in view as it stands,
		// so there it is only read, never required)
		const scrollable = !!scrolledUp && scrolledUp.scrollHeight > scrolledUp.clientHeight;
		const atTop = scrolledUp?.top === 0;
		const listFits = !!scrolledUp && scrolledUp.scrollHeight <= scrolledUp.clientHeight;
		const freshInView = afterNote?.notesList?.freshFullyInView === true || listFits;
		return {
			right: stayed && moved && grew && voiceStayed && !!scrolledUp && (scrollable || listFits) && atTop && freshInView,
			model, grew, cards: afterNote?.cards, freshCardTitle: afterNote?.notesList?.lastTitle ?? null, freshInView, listFits, scrollable, atTop,
			scrolledUp, afterOneSecond, afterTenSeconds, afterWheelDown, voice, stayed, moved, voiceStayed
		};
	});

	// --- 1: a plain question on page 5 of book.pdf -----------------------------------------------------------
	await rec('askAtPageFive', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		const reached = await gotoPage(5);
		const before = await look();
		const sent = await askInCard('What does this page talk about?');
		const after = await look();
		await h.shot('cm-1-page-five');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const tools = [...new Set(mat.flatMap(c => c.tools ?? []))];
		const has = n => sys.includes(`MARK-BOOK-PAGE-${n}`);
		const right = reached && has(4) && has(5) && has(6) && !has(30) && sys.includes('book.pdf') && tools.includes('reader_material');
		return { right, reached, pageLabel: before.pageLabel, calls: sent.all.length, materialCalls: mat.length, allCalls: callsOf(sent), material: materialOf(sys), chip: before.chip, chipCross: before.chipCross, chipVisible: before.chipVisible, pages: before.pages, model: mat.at(-1)?.model, tools, systemHead: sys.slice(0, 1600), hasPage4: has(4), hasPage5: has(5), hasPage6: has(6), hasPage30: has(30), answered: after.answered, askedInChat: after.asked };
	});

	// --- 2: page 8 -> pages 7, 8, 9 ---------------------------------------------------------------------------
	await rec('askAtPageEight', async () => {
		const reached = await gotoPage(8);
		const before = await look();
		const sent = await askInCard('And what does page eight say?');
		await h.shot('cm-2-page-eight');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const has = n => sys.includes(`MARK-BOOK-PAGE-${n}`);
		const right = reached && has(7) && has(8) && has(9) && !has(30) && (before.chip ?? '').includes('page 8');
		return { right, reached, pageLabel: before.pageLabel, chip: before.chip, calls: sent.all.length, materialCalls: mat.length, material: materialOf(sys), hasPage7: has(7), hasPage8: has(8), hasPage9: has(9), hasPage30: has(30), systemHead: sys.slice(0, 1200), answered: (await look()).answered };
	});

	// --- 3: "insurance": the model searches, reads page 30 and names the page -------------------------------
	await rec('searchAndRead', async () => {
		const sent = await askInCard('Where in the book is insurance mentioned?');
		await h.shot('cm-3-insurance');
		const mat = materialCalls(sent);
		// what the material tool answered: a search names the pages that hold the term, a read returns their text
		const toolTexts = sent.all.flatMap(c => (c.tail ?? []).filter(m => m.role === 'tool').map(m => m.content ?? ''));
		const searchFound = toolTexts.some(t => /Found "insurance"/.test(t) && /--- page 30 ---/.test(t));
		const readHappened = toolTexts.some(t => /^--- page 30 ---/.test(t.trim()) && /Insurance covers the voyage/.test(t));
		const answer = await waitAnswer(/page 30/i) ?? '';
		const namesPage = /page 30/i.test(answer);
		const right = mat.length > 0 && searchFound && readHappened && namesPage;
		return {
			right, calls: sent.all.length, materialCalls: mat.length,
			toolCallsTheModelMade: [...new Set(sent.all.flatMap(c => (c.fakeToolCalls ?? []).map(a => JSON.stringify(a))))],
			searchFound, readHappened, namesPage,
			searchResult: toolTexts.find(t => /Found "insurance"/.test(t))?.slice(0, 600) ?? null,
			readResult: toolTexts.find(t => /^--- page 30 ---/.test(t.trim()))?.slice(0, 600) ?? null,
			answer: answer.slice(0, 300), wholeBookNeverSent: !sent.all.some(s => (s.system ?? '').includes('MARK-BOOK-PAGE-20'))
		};
	});

	// --- 4: b.md -> the text of b.md and none of book.pdf ----------------------------------------------------
	await rec('askOnMarkdown', async () => {
		await openCardAndWait();
		await showFile('b.md');
		const before = await look();
		const sent = await askInCard('What does this file say?');
		await h.shot('cm-4-markdown');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const right = mat.length > 0 && sys.includes('MARK-B-TEXT') && !sys.includes('MARK-BOOK-PAGE-') && before.chip === 'b.md';
		return { right, chip: before.chip, shown: before.shown, calls: sent.all.length, materialCalls: mat.length, material: materialOf(sys), hasMarkdown: sys.includes('MARK-B-TEXT'), hasBook: sys.includes('MARK-BOOK-PAGE-'), systemHead: sys.slice(0, 900), answered: (await look()).answered };
	});

	// --- 5: the cross of the chip -> the next question carries no material ----------------------------------
	await rec('chipRemovesIt', async () => {
		const before = await look();
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		await page.locator('.reader-chat-host .agent-central-remove-material-btn:visible').first().click({ timeout: 8000 });
		await sleep(800);
		const afterCross = await look();
		await h.shot('cm-5-chip-removed');
		const sent = await askInCard('What can you tell me without the file?');
		await h.shot('cm-5b-asked-without');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		// after the cross the chip is gone from the chat: with no material and no tab of its own the chips box is
		// hidden altogether, so "no chip" is what "the material is not sent any more" looks like on the screen
		const right = !!before.chip && !afterCross.chip && mat.length === 0;
		return { right, chipBefore: before.chip, chipAfterCross: afterCross.chip, chipAfterCrossVisible: afterCross.chipVisible, calls: sent.all.length, materialCalls: mat.length, noMaterial: mat.length === 0 && !(sent.all.some(c => (c.system ?? '').includes('MARK-B-TEXT'))), anySystem: (sent.all[0]?.system ?? '').slice(0, 200) };
	});

	// --- 6: a PDF of pictures only -> the one plain sentence for the user ------------------------------------
	await rec('noTextPdf', async () => {
		// the ticket opens again: the material comes back (the cross above was only for that one question)
		await page.keyboard.press('Meta+W'); await sleep(1500);
		await openCardAndWait();
		const reopened = await look();
		await showFile('scan.pdf');
		const before = await look();
		const sent = await askInCard('What is in this PDF?');
		await h.shot('cm-6-scanned-pdf');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const answer = await waitAnswer(/This PDF has no text the AI can read\./) ?? '';
		const right = mat.length > 0 && sys.includes('This PDF has no text the AI can read.') && answer.includes('This PDF has no text the AI can read.');
		return { right, chipAfterReopen: reopened.chip, chip: before.chip, shown: before.shown, pages: before.pages, calls: sent.all.length, materialCalls: mat.length, material: materialOf(sys), inPrompt: sys.includes('This PDF has no text the AI can read.'), inAnswer: answer.slice(0, 400) };
	});

	// --- DEMOW-0162: the one sentence of a material notice: once per chat session, never for a model that cannot answer
	await rec('noticeOncePerSession', async () => {
		await openCardAndWait();
		await showFile('scan.pdf');
		// a NEW conversation of this card, so the three asks of this step are the whole session of the check
		await page.locator('.reader-chat-host button[aria-label="New Chat"]:visible').first().click({ timeout: 8000 });
		await sleep(1500);
		const NOTICE = 'This PDF has no text the AI can read.';
		/** The answer text of every AI bubble of the card's chat, in order (the markdown of the bubble, not its step rows). */
		const bubbles = async () => await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			return [...(card?.querySelectorAll('.reader-chat-host .centered-chat-msg-ai') ?? [])].map(b => {
				const c = b.querySelector('.centered-chat-ai-markdown-content');
				return (c?.textContent ?? b.textContent ?? '').trim();
			});
		});
		// 1. the model cannot be reached: the answer block holds the plain error, never the sentence written first
		fake.setFailing(true);
		await askInCard('What is in this scanned PDF?');
		await sleep(36000); // the chat tries the model again for a short while (CHAT_REACH), then gives up
		const whenFailing = await bubbles();
		await h.shot('cm-9-notice-unreachable');
		const noNoticeWhenFailing = whenFailing.length > 0 && !whenFailing.some(t => t.includes(NOTICE));
		// 2. the model answers: the sentence goes at the start of the first answer of this session
		fake.setFailing(false);
		await askInCard('And what else can you say about it?');
		await sleep(4000);
		const afterFirst = await bubbles();
		await h.shot('cm-9-notice-first-answer');
		const firstHasNotice = afterFirst.length > whenFailing.length && (afterFirst.at(-1) ?? '').startsWith(NOTICE);
		// 3. the second question of the SAME session: its answer starts without the sentence again (once per session)
		await askInCard('One more word about this PDF.');
		await sleep(4000);
		const afterSecond = await bubbles();
		await h.shot('cm-9-notice-second-answer');
		const secondWithout = afterSecond.length > afterFirst.length && !(afterSecond.at(-1) ?? '').startsWith(NOTICE);
		const oncePerSession = afterSecond.filter(t => t.startsWith(NOTICE)).length === 1;
		const right = noNoticeWhenFailing && firstHasNotice && secondWithout && oncePerSession;
		return { right, noNoticeWhenFailing, firstHasNotice, secondWithout, oncePerSession, bubbles: afterSecond.map(t => t.slice(0, 140)) };
	});

	// --- 7: the Agent Central panel at the far right --------------------------------------------------------
	await rec('sidePanelUnchanged', async () => {
		// the side panel of the far right, opened by its own command. Two ways, each recorded, so a step that does not
		// open it names what it saw: the command through the Command Palette (retried, because a quick input an earlier
		// step left behind can keep the palette from coming up) and the icon of its own view container in the far-right bar.
		const side = page.locator('.auxiliarybar .centered-chat-popup-input:visible').first();
		const sideOpen = async () => await side.isVisible().catch(() => false);
		const diag: Record<string, unknown> = {};
		let route = '';
		for (let i = 0; i < 4 && !route && !(await sideOpen()); i++) {
			route = 'command palette';
			await page.keyboard.press('Escape'); await sleep(500);
			await page.keyboard.press('Meta+Shift+P'); await sleep(1200);
			const input = page.locator('.quick-input-widget input:visible').first();
			diag.paletteUp = await input.isVisible().catch(() => false);
			if (!diag.paletteUp) { continue; }
			await input.fill('>Open Agent Central in the Side Bar'); await sleep(1000);
			diag.paletteItems = await page.evaluate(() => [...document.querySelectorAll('.quick-input-widget .monaco-list-row')].map(e => e.textContent.trim().slice(0, 60)).slice(0, 8));
			await page.keyboard.press('Enter'); await sleep(2500);
			if (await sideOpen()) { break; }
		}
		if (!route || !(await sideOpen())) {
			route = 'view container icon';
			diag.containerIcons = await page.evaluate(() => [...document.querySelectorAll('.auxiliarybar .composite-bar .action-label')].map(e => e.getAttribute('aria-label') ?? e.getAttribute('title') ?? String(e.className).slice(0, 44)).slice(0, 12));
			const icon = page.locator('.auxiliarybar .composite-bar .action-label[class*="codicon-sparkle"]').first();
			if (await icon.isVisible().catch(() => false)) { await icon.click({ timeout: 8000 }); }
			else { await page.locator('.auxiliarybar .composite-bar .action-label').first().click({ timeout: 8000 }); }
			const openAt = Date.now();
			while (Date.now() - openAt < 10000 && !(await sideOpen())) { await sleep(500); }
		}
		const open = await sideOpen();
		if (!open) { throw new Error(`the Agent Central side panel has no input box on the screen (the last way was ${route}; what was seen: ${JSON.stringify(diag).slice(0, 600)})`); }
		await sleep(600);
		const before = fake.chats().length;
		await side.click({ timeout: 8000 }); await sleep(300);
		await side.fill('A question in the side panel.'); await sleep(300);
		await page.locator('.auxiliarybar .centered-chat-popup-send-btn:visible').first().click({ timeout: 8000 });
		const t0 = Date.now();
		while (Date.now() - t0 < 40000) { await sleep(500); if (fake.chats().length > before) { break; } }
		await sleep(9000); // the side panel answers with a plan, an answer and a check, so it takes a while
		const mine = fake.chats().slice(before).filter(c => (c.said ?? '').includes('A question in the side panel.'));
		await h.shot('cm-7-side-panel');
		// The LOOK of the panel of the far right is measured too, so "it looks as it did" is read, not assumed: the panel
		// has its own input, its own Send button and its own answer bubble, no material chip of a Reader card, and the bar
		// keeps its own width. A panel without a Reader material shows no material chip and no material box.
		const lookSide = await page.evaluate(() => {
			const bar = document.querySelector('.auxiliarybar');
			const seen = el => !!el && (el as HTMLElement).offsetParent !== null;
			const buttons = bar ? [...new Set([...bar.querySelectorAll('button')].filter(seen).map(b => (b.getAttribute('aria-label') || b.getAttribute('title') || (b.textContent ?? '').trim()).trim()).filter(Boolean))] : [];
			return {
				barWidth: bar ? Math.round(bar.getBoundingClientRect().width) : null,
				inputVisible: seen(bar?.querySelector('.centered-chat-popup-input')),
				sendVisible: seen(bar?.querySelector('.centered-chat-popup-send-btn')),
				answerVisible: seen(bar?.querySelector('.centered-chat-msg-ai')),
				materialChips: bar ? bar.querySelectorAll('.agent-central-material-chip').length : 0,
				materialBox: bar ? bar.querySelectorAll('.agent-central-material-chips').length : 0,
				buttons: buttons.slice(0, 24)
			};
		});
		const mat = materialCalls({ all: mine });
		const allSys = mine.map(c => c.system ?? '').join('\n');
		const right = mine.length > 0 && mat.length === 0 && !allSys.includes('MARK-BOOK-PAGE-') && !allSys.includes('MARK-B-TEXT') && !mine.some(c => (c.tools ?? []).includes('reader_material'))
			&& lookSide.inputVisible && lookSide.sendVisible && lookSide.answerVisible && lookSide.materialChips === 0 && lookSide.materialBox === 0 && (lookSide.barWidth ?? 0) > 0;
		return { right, route, ...diag, lookSide, calls: mine.length, materialCalls: mat.length, noMaterialText: !allSys.includes('MARK-BOOK-PAGE-') && !allSys.includes('MARK-B-TEXT'), tools: [...new Set(mine.flatMap(c => c.tools ?? []))].slice(0, 10), allCalls: callsOf({ all: mine }), answered: await page.evaluate(() => { const el = document.querySelector('.auxiliarybar .centered-chat-msg-ai'); return el?.textContent?.trim().slice(0, 200) ?? null; }) };
	});

	// --- the old behaviour still holds: a selection with Ask AI carries the words and the source -------------
	await rec('askAiStillWorks', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		await gotoPage(5);
		const box = await page.locator('.reader-widget .reader-doc-content:visible').first().boundingBox();
		const x = box.x + Math.max(20, Math.round(box.width * 0.15)), y = box.y + Math.min(160, Math.round(box.height * 0.25));
		await page.mouse.move(x, y); await page.mouse.down();
		await page.mouse.move(x + Math.min(220, box.width - 30), y + 2, { steps: 12 }); await page.mouse.up();
		await sleep(500);
		const before = fake.chats().length;
		let asked = false;
		for (let i = 0; i < 4 && !asked; i++) {
			await page.mouse.click(x, y, { button: 'right' }); await sleep(1200);
			const items = await page.evaluate(() => {
				const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
				return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim());
			});
			if (items.some(t => /^Ask AI$/.test(t))) {
				await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Ask AI$/ }).last().click({ timeout: 5000 });
				await sleep(1500);
				// Ask AI filled the input with the quote and its source; the question is written AFTER it, so the caret
				// goes to the end first (a click in the middle of the box would put the words inside the source line)
				const input = page.locator('.reader-chat-host .centered-chat-popup-input:visible').first();
				const box2 = await input.boundingBox();
				await input.click({ timeout: 8000, position: box2 ? { x: Math.max(12, Math.round(box2.width) - 40), y: Math.max(12, Math.round(box2.height) - 14) } : undefined });
				await sleep(300);
				await page.keyboard.press('Meta+ArrowDown'); await sleep(200); // the end of the text (macOS)
				await page.keyboard.type('Summarise this passage.'); await sleep(300);
				await page.locator('.reader-chat-host .centered-chat-popup-send-btn:visible').first().click({ timeout: 8000 });
				const t0 = Date.now();
				while (Date.now() - t0 < 40000) { await sleep(500); if (fake.chats().length > before) { break; } }
				await sleep(2500);
				asked = true;
			} else { await sleep(900); }
		}
		const mine = fake.chats().slice(before).filter(c => (c.said ?? '').includes('Summarise this passage.'));
		await h.shot('cm-8-ask-ai');
		const mat = materialCalls({ all: mine });
		// What one Ask AI question was given, read apart: the selected words with their source line (the old behaviour,
		// unchanged) AND the material of the page being read (every question carries it). A question that came from a
		// selection is not a different kind of question: it is the user's own text in the input, so it goes like any
		// other question, with the material of what the card shows on top of it.
		const withQuote = mine.filter(c => /Source: book\.pdf, page \d+/.test(c.said ?? '') && (c.said ?? '').includes('Summarise this passage.'));
		const sysOfAsk = mat.map(c => c.system ?? '').join('\n');
		const right = mine.length > 0 && withQuote.length > 0 && mat.length > 0 && mat.some(c => /MARK-BOOK-PAGE-/.test(c.system ?? ''));
		return {
			right, asked, calls: mine.length, materialCalls: mat.length,
			// every call of this question, so what each of them was given can be read after the run
			allCalls: callsOf({ all: mine }),
			materialCallSaid: mat.map(c => (c.said ?? '').replace(/\s+/g, ' ').slice(0, 300)),
			// the question as the model got it: the quote, its source line and the user's words in one message
			quoteAndSource: withQuote[0]?.said?.slice(0, 500) ?? null,
			// the material of that same question: which file and which pages the AI was told about
			materialOfTheAsk: materialOf(sysOfAsk), pagesOfTheAsk: [4, 5, 6].filter(n => sysOfAsk.includes(`MARK-BOOK-PAGE-${n}`)),
			// the history of the chat holds the user's own words only (the quote the input was filled with)
			askedInChat: (await look())?.asked ?? [],
			said: mine[0]?.said?.slice(0, 400) ?? null, materialStillOn: mat.length > 0, chip: (await look())?.chip ?? null
		};
	});

	await h.stop();
} finally {
	await fake.close();
	try { removeTempDirs?.(src); } catch { /* ... */ }
}

console.log(fail ? 'CHECK FAILED (see facts.json)' : 'CHECK DONE');
fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
process.exitCode = fail;