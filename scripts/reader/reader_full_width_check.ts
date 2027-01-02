/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 6 (Reader: one press makes it wide) — the check in the REAL app, dark theme only, window 1600x1000.
// Every step takes a screenshot into `resultsDir` and writes what it saw into `facts.json`, so the run can be read
// back after it. Four groups, in this order:
//
//   chipStaysRemoved  - B: the material chip is removed, then the page is turned and the file changed: the chip does
//                       not come back and no material goes with the question; reopening the ticket brings it back.
//   longMarkdownParts - C: a 200-part Markdown file, the first 100 parts one short line, the last 100 parts several
//                       lines. The parts the screen shows are read from the DOM, a question is sent, and EVERY part
//                       the screen showed must be in what the model got (also with the part before and after).
//   newNoteInView     - D: the notes list holds six notes, the user scrolls it, a new note is made: the new note is
//                       put in view; a scroll of the user afterwards keeps the list where the user put it.
//   protectedLocation - A: the ticket's attachments folder is set as a protected location in Settings > Workspace
//                       Permissions: the question carries only "This file is in a protected location, so the AI did
//                       not read it.", the reader_material tool answers the same sentence and no page text of the book.
//   fw1..fw6          - the six steps of the acceptance list of the Full width button (see the report).
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_full_width_check.ts
//
//   RDR_FW_ONLY=<step[,step]>   runs only these steps
//   RDR_FW_RESULTS=<folder>     where facts.json and the screenshots go (default: results/reader_review/full-width)
//   RDR_FW_CODE=<CODE>          the ticket code of the sample workspace (default RFW)
//
// The sample tickets are written BEFORE the app starts. The app is an isolated test instance (check/lib/harness.mjs):
// its own user data, HOME and workspace copy. The fake chat / speech service below is a local server of this run only,
// with a fake API key. No real key and no outside service is used.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace } = await import(CHECK_LIB);
// the sample book PDF (40 pages, every page its own text) lives in a file of its own, so a short probe can read it
const { bookPdf } = await import('./reader_chat_material_fixtures.ts');

const CODE = process.env.RDR_FW_CODE || 'RFW';
const resultsDir = process.env.RDR_FW_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'full-width');
fs.mkdirSync(resultsDir, { recursive: true });
// one run of this check only: what an earlier run left behind is removed first, so a screenshot beside `facts.json`
// always belongs to the run that wrote it. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^fw-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-full-width-'));
const WS = makeSyntheticWorkspace(src, 'Reader Full Width', CODE, 'Reader Full Width');

/** A short WAV of this run only (a sine tone), for the fake speech service (the read aloud of step 1). Long enough
 *  (15-45 s) that the reading is still playing when the next steps click the Full width button. */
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

/** C: a Markdown file of 200 parts - the first 100 one short line, the last 100 several lines each. */
const LONG_MD = [
	'# The long file of this card',
	'',
	...Array.from({ length: 200 }, (_, i) => {
		const n = String(i + 1).padStart(4, '0');
		return i < 100
			? `PARA-${n} Short line.`
			: `PARA-${n} A longer part of the file.\nIt talks about the topic ${n} in a second line.\nA third line says more about it.\nAnd a fourth line finishes the thought of part ${n}.`;
	})
].join('\n\n');

/** One sample ticket: a ticket.md / README.md / freestyle_schema.json and the given attachments. */
const ticket = (id, fields, extra, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	const custom = Object.entries(extra).map(([label, value]) => `  - **${label}**: ${value}`).join('\n') + '\n';
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Full width ${id}\n- **Description**: fixture\n- **Status**: Todo\n\n### Custom\n${custom}`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Full width ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'summaryAbove', label: 'Summary Above', type: 'text', required: false }, { id: 'reader_1', label: 'Reader 1', type: 'reader', required: false }, { id: 'bottomNote', label: 'Bottom Note', type: 'text', required: false }, ...fields] }));
};
const readerCard = file => ({ id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : 'markdown' });

// the Reader ticket: a card above and a card below it, a book PDF and the long Markdown file
ticket(`${CODE}-0001`, [readerCard('book.pdf')], { 'Summary Above': 'A short line above the Reader card.', 'Bottom Note': 'A short line below the Reader card.' },
	{ 'book.pdf': bookPdf(40), 'long.md': LONG_MD });
// six notes under it, so its notes list is taller than its box and really scrolls (D)
for (let i = 1; i <= 6; i++) {
	const id = `${CODE}-000${i + 1}`;
	const d = path.join(WS, `${CODE}-0001`, id, '.agents');
	fs.mkdirSync(d, { recursive: true });
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Path**: ${CODE}-0001/${id}\n- **Ticket Type**: note\n- **Type Definition**: A Note stores unstructured research, memos, and knowledge-base items.\n- **Title**: Existing note ${i}\n- **Description**: > The line ${i} of an existing note\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Path**: ${CODE}-0001/${id}\n- **Ticket Type**: note\n- **Title**: Existing note ${i}\n- **Description**: > The line ${i} of an existing note\n`);
}
// a second, plain ticket (step 6: another ticket opens at the normal width, its Attributes column as it was)
ticket(`${CODE}-0008`, [], { 'Summary Above': 'The other ticket, plain.', 'Bottom Note': 'Nothing special here.' }, { 'note.txt': 'A plain text file of the other ticket.\n' });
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
				const at = messages.lastIndexOf(lastUser);
				const tail = at >= 0 ? messages.slice(at) : messages;
				const tools = (body.tools ?? []).map(t => t?.function?.name ?? t?.name).filter(Boolean);
				const entry = {
					kind: 'chat', model: body.model, stream: !!body.stream, tools, said, fakeToolCalls: [],
					system: messages.filter(m => m.role === 'system').map(m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)).join('\n'),
					user: said, tail: tail.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 2000) : JSON.stringify(m.content ?? '').slice(0, 2000) }))
				};
				asked.push(entry);
				// A: a question marked PROTECTED-CHECK makes the fake model call the material tool once, then answer (the same for the
				// file the user allowed afterwards, so the tool of the material can be read back in both cases)
				const toolTexts = tail.filter(m => m.role === 'tool').map(m => typeof m.content === 'string' ? m.content : '');
				if (/PROTECTED-CHECK/.test(said) && !toolTexts.length) {
					entry.fakeToolCalls.push({ action: 'read', pages: [5] });
					res.writeHead(200, { 'Content-Type': 'text/event-stream' });
					res.end(chunk({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_fake_1', type: 'function', function: { name: 'reader_material', arguments: JSON.stringify({ action: 'read', pages: [5] }) } }] }, 'tool_calls') + 'data: [DONE]\n\n');
					return;
				}
				const answer = /PROTECTED-CHECK/.test(said) ? 'The material tool was called and the answer is ready.' : 'This is a local test answer from the fake service.';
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
/** The width of the Reader card at the normal (not wide) layout, kept for the restore step (fw3). */
let normalWidth = 0;
const onlySteps = (process.env.RDR_FW_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`fw-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	console.log(key, JSON.stringify(typeof value === 'object' ? { right: value?.right, width: value?.width } : value).slice(0, 400));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
const testHome = fs.mkdtempSync('/tmp/rdr-fw-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
try {
	h = await AnyAgentHarness.start({
		name: `rdr-full-width-${CODE}`, resultsDir, syntheticGlobal: true, home: testHome, workspaces: [{ src: WS, name: 'Reader Full Width' }],
		settings: { 'workbench.colorTheme': 'Default Dark Modern' }
	});
	const { page } = h;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** Opens a sample ticket and waits until its Reader card is drawn. */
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

	/** What the window and the Reader card look like now (the width of the card is in every step). */
	const look = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		const box = card?.closest('.reader-primitive-card') ?? card;
		const chat = card?.querySelector('.reader-chat-host');
		const chip = chat?.querySelector('.agent-central-material-chip');
		const list = card?.querySelector('.reader-notes-list');
		const workbench = document.querySelector('.monaco-workbench');
		const partWidth = sel => { const el = document.querySelector(sel); if (!el || !el.offsetParent) { return 0; } const r = el.getBoundingClientRect(); return Math.round(r.width); };
		const r = box?.getBoundingClientRect();
		return {
			width: r ? Math.round(r.width) : 0,
			widgetWidth: card ? Math.round(card.getBoundingClientRect().width) : 0,
			left: r ? Math.round(r.left) : 0,
			// the three parts of the window (a class of the layout when a part is hidden)
			sidebarHidden: !!workbench?.classList.contains('nosidebar'),
			auxHidden: !!workbench?.classList.contains('noauxiliarybar'),
			sidebarWidth: partWidth('.monaco-workbench .part.sidebar'),
			auxWidth: partWidth('.monaco-workbench .part.auxiliarybar'),
			attributesCollapsed: !!document.querySelector('.attributes-collapsed'),
			// the cards of the ticket page, in order (the Reader card and its neighbours stay)
			cards: [...document.querySelectorAll('.entity-detail-editor .section-card')].map(c => ({ label: (c.querySelector('.section-title')?.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40), reader: !!c.querySelector('.reader-primitive-card') || c.classList.contains('reader-primitive-card') })),
			shown: card?.querySelector('.reader-file-select')?.value ?? null,
			chip: chip?.textContent?.trim() ?? null,
			chipVisible: !!chip && chip.offsetParent !== null,
			pageLabel: card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			pages: card ? card.querySelectorAll('.reader-pdf-page').length : 0,
			pdfPageWidth: card ? Math.round(card.querySelector('.reader-pdf-page')?.getBoundingClientRect().width ?? 0) : 0,
			ttsPlaying: !!card?.querySelector('[data-reader-audio-playing="true"]'),
			asked: chat ? [...chat.querySelectorAll('.centered-chat-msg-user')].map(m => m.textContent.trim().slice(0, 200)) : [],
			notes: list ? (() => {
				const lr = list.getBoundingClientRect();
				const cards = [...list.querySelectorAll('.reader-note-card')];
				const last = cards[cards.length - 1];
				const rr = last?.getBoundingClientRect();
				return {
					top: list.scrollTop, scrollHeight: list.scrollHeight, clientHeight: list.clientHeight, cards: cards.length,
					lastTitle: last?.querySelector('.reader-note-card-title')?.textContent?.trim() ?? null,
					freshFullyInView: !!rr && rr.height > 0 && rr.top >= lr.top - 1 && rr.bottom <= lr.bottom + 1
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
		await page.keyboard.press('Escape'); await sleep(400);
		return 'no gpt-4o-mini item';
	};

	/** Types a question in the chat of the Reader card, sends it and waits until the fake model got it. */
	const askInCard = async (text, where = '.reader-chat-host') => {
		const before = fake.chats().length;
		const input = page.locator(`${where} .centered-chat-popup-input:visible`).first();
		await input.click({ timeout: 8000 }); await sleep(300);
		await input.fill(text); await sleep(300);
		await page.locator(`${where} .centered-chat-popup-send-btn:visible`).first().click({ timeout: 8000 });
		const t0 = Date.now();
		while (Date.now() - t0 < 40000) { await sleep(500); if (fake.chats().length > before) { break; } }
		await sleep(3500);
		const all = fake.chats().slice(before);
		return { all, material: all.filter(c => (c.system ?? '').includes('MATERIAL THE USER IS READING')) };
	};

	/** The material lines of one system prompt (what the model was told about the file). */
	const materialOf = sys => /MATERIAL THE USER IS READING[\s\S]{0,900}/.exec(sys ?? '')?.[0] ?? null;

	/** Shows one file of the Reader card and waits until the pages / the text are there. */
	const showFile = async file => { await page.locator('.reader-widget .reader-file-select:visible').first().selectOption(file); await sleep(3500); };

	/** Steps the PDF to a page with its own toolbar buttons. */
	const gotoPage = async to => {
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

	/** The parts of a Markdown document the screen shows now, read from the DOM (C). */
	const visibleParagraphs = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		const box = card?.querySelector('.reader-doc-content');
		if (!box) { return null; }
		const view = box.getBoundingClientRect();
		const ids = [];
		for (const el of box.querySelectorAll('p, h1, h2, h3, li')) {
			const m = /PARA-(\d{4})/.exec(el.textContent ?? '');
			if (!m) { continue; }
			const r = el.getBoundingClientRect();
			if (r.height > 0 && r.bottom > view.top + 1 && r.top < view.bottom - 1) { ids.push(Number(m[1])); }
		}
		return { ids: [...new Set(ids)], scrollTop: box.scrollTop, scrollHeight: box.scrollHeight, clientHeight: box.clientHeight };
	});

	/** Scrolls the document of the card to a part (C). */
	const scrollDocTo = (part: number) => page.evaluate(p => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		const box = card?.querySelector('.reader-doc-content');
		const el = box && [...box.querySelectorAll('p')].find(x => (x.textContent ?? '').includes(`PARA-${String(p).padStart(4, '0')}`));
		if (!box || !el) { return false; }
		box.scrollTop = Math.max(0, box.scrollTop + el.getBoundingClientRect().top - box.getBoundingClientRect().top - 8);
		return true;
	}, part);

	/** Starts a read aloud of the document with the Reader menu (right-click, "Read aloud"). */
	const readAloud = async () => {
		const box = await page.locator('.reader-widget .reader-doc-content:visible').first().boundingBox();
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

	/** Opens the AnyAgent Settings dialog (the accounts icon in the view bar, else its command). What it saw is kept, so a
	 *  step that does not open it names what it found instead of only failing. */
	const openSettings = async () => {
		const seen = { icons: 0, visibleIcons: 0, menu: [] as string[], dialogAfterIcon: false, dialogAfterCommand: false, dom: [] as string[] };
		const roots = () => page.evaluate(() => {
			const all = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return all.flatMap(r => [...r.querySelectorAll('*')].map(e => String(e.className)).filter(c => /dialog|overlay|modal|aas-/i.test(c)));
		});
		seen.icons = await page.locator('.codicon-accounts-view-bar-icon').count();
		const icon = page.locator('.codicon-accounts-view-bar-icon:visible').first();
		if (await icon.count()) {
			seen.visibleIcons = 1;
			await icon.click({ timeout: 10000 }); await sleep(900);
			seen.menu = await page.evaluate(() => {
				const all = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
				return all.flatMap(r => [...r.querySelectorAll('.action-item .action-label')]).map(e => e.textContent.trim()).slice(0, 20);
			});
			const item = page.locator('.monaco-menu .action-item .action-label, .action-label', { hasText: /Account & Security Preferences/ }).first();
			if (await item.isVisible().catch(() => false)) { await item.click({ timeout: 8000 }); } else { await page.keyboard.press('Escape'); }
			await sleep(2000);
			seen.dialogAfterIcon = await page.locator('.aas-dialog').first().isVisible().catch(() => false);
		}
		if (!seen.dialogAfterIcon) {
			await page.locator('.monaco-workbench .part.editor').first().click({ position: { x: 5, y: 5 } }).catch(() => { }); await sleep(400);
			await h.runCommand('Account & Security Preferences'); await sleep(2000);
			seen.dialogAfterCommand = await page.locator('.aas-dialog').first().isVisible().catch(() => false);
		}
		if (!seen.dialogAfterIcon && !seen.dialogAfterCommand) { seen.dom = (await roots()).slice(0, 30); }
		await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 25000 });
		return JSON.stringify(seen).slice(0, 900);
	};

	/** Opens Settings > Workspace Permissions and protects one path (A). */
	const setProtected = async (folder: string) => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 160)}`); } };
		await step('openSettings', openSettings);
		await step('permissionsTab', async () => { await page.locator('.aas-nav-item[data-tab="Permissions"]').first().click({ timeout: 8000 }); await sleep(1200); return 'clicked'; });
		await step('addPath', async () => {
			const input = page.locator('.aas-protected-add-path').first();
			await input.waitFor({ state: 'visible', timeout: 15000 });
			await input.fill(folder);
			await page.locator('.aas-protected-add-btn').first().click({ timeout: 8000 });
			await sleep(2000);
			return (await page.locator('.aas-protected-count').first().innerText().catch(() => '')).trim();
		});
		await h.shot('fw-A-settings-protected');
		await step('closeSettings', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		return { folder, log, count: await page.locator('.aas-protected-count').first().innerText().catch(() => 'gone') };
	};

	/** The user allows the protected location through the way the program already has: Settings > Workspace Permissions,
	 *  the "Allow in a workspace..." button of the entry, then "Allow" of the access panel (A). What it saw is kept. */
	const allowProtectedInWorkspace = async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 200)}`); } };
		let workspace = null;
		await step('openSettings', openSettings);
		await step('permissionsTab', async () => { await page.locator('.aas-nav-item[data-tab="Permissions"]').first().click({ timeout: 8000 }); await sleep(1200); return 'clicked'; });
		await step('allowInWorkspaceButton', async () => {
			const btn = page.locator('.aas-protected-row .aas-protected-allow-ws').first();
			await btn.waitFor({ state: 'visible', timeout: 10000 });
			await btn.click({ timeout: 8000 });
			await sleep(2000);
			return 'clicked';
		});
		// the identity check comes first (the way the program already has it): a PIN is set once, then the panel follows
		await step('setPin', async () => {
			const next = page.locator('.anyagent-identity-new').first();
			const repeat = page.locator('.anyagent-identity-repeat').first();
			await next.waitFor({ state: 'visible', timeout: 15000 });
			await next.fill('246813');
			await repeat.fill('246813');
			await page.locator('.anyagent-identity-set').first().click({ timeout: 8000 });
			await sleep(3000);
			return 'pin set';
		});
		await step('panelWorkspace', async () => {
			const sel = page.locator('select.anyagent-access-workspace').first();
			await sel.waitFor({ state: 'visible', timeout: 10000 });
			const options = await sel.locator('option').allInnerTexts();
			workspace = await sel.inputValue();
			return `options=${JSON.stringify(options)} picked=${workspace}`;
		});
		await h.shot('fw-A-allow-panel');
		await step('allow', async () => { await page.locator('.anyagent-access-allow').first().click({ timeout: 8000 }); await sleep(3000); return 'allowed'; });
		await step('grants', async () => `${await page.locator('.aas-protected-grant-row').count()} grant row(s)`);
		await step('closeSettings', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		return { log, workspace };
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
			await form.locator('input').nth(0).fill('RFW full width key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		const CRED = 'RFW full width key'; // the title typed into the form above: the name of the key in the list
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
			await picker.selectOption({ label: pick.label });
			await sleep(1500);
			speech = { picked: pick.label };
			return JSON.stringify(speech);
		});
		await step('closeSettings', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		await h.shot('fw-0-models');
		const errors = log.filter(l => l.includes('ERROR'));
		const modelsSeen = fake.asked.filter(a => a.kind === 'models').length;
		const right = !!saved?.listed && !!saved?.endpoint?.includes('127.0.0.1') && modelsSeen > 0 && !!speech && errors.length === 0;
		return { right, endpoint: fake.baseUrl, credential: saved, speech, modelsSeen, errors, log };
	});

	// --- B: the chip is removed and does not come back when the page turns or the file changes -------------------------
	await rec('chipStaysRemoved', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		await pickModel();
		const before = await look();
		await page.locator('.reader-chat-host .agent-central-remove-material-btn:visible').first().click({ timeout: 8000 });
		await sleep(800);
		const afterCross = await look();
		// turn the page and change the file: neither brings the chip back
		const reached = await gotoPage(6);
		await sleep(600);
		const afterPage = await look();
		const sent = await askInCard('What does page six say, without the file?');
		await h.shot('fw-B-chip-removed');
		await showFile('long.md');
		const afterFile = await look();
		// the ticket is closed and opened again: only THEN the material comes back. The close goes through the tab's own
		// close button (a key press or a command can be swallowed by whatever has the focus), and the check waits until
		// no tab is left.
		const closeTab = page.locator('.tabs-container .tab').first();
		await closeTab.hover().catch(() => { }); await sleep(300);
		const crossBtn = closeTab.locator('.tab .close-editor-action, .tab .action-label[class*="close"]').first();
		if (await crossBtn.count()) { await crossBtn.click({ timeout: 5000 }).catch(() => { }); } else { await closeTab.click({ button: 'middle' }).catch(() => { }); }
		const t0Close = Date.now();
		while (Date.now() - t0Close < 10000 && (await page.locator('.tabs-container .tab').count()) > 0) { await sleep(500); }
		const tabsAfterClose = await page.locator('.tabs-container .tab').count();
		await openCardAndWait();
		const reopened = await look();
		await h.shot('fw-B-reopen');
		// what the window holds after the reopen (for reading the run back when the chip is not there)
		const reopenDiag = await page.evaluate(() => ({
			tabs: [...document.querySelectorAll('.tabs-container .tab')].map(t => t.textContent.replace(/\s+/g, ' ').trim().slice(0, 40)),
			chipsAnywhere: document.querySelectorAll('.agent-central-material-chip').length,
			chipContainers: document.querySelectorAll('.agent-central-focus-chips').length,
			chatHosts: document.querySelectorAll('.reader-chat-host').length,
			visibleWidgets: [...document.querySelectorAll('.reader-widget')].filter(w => w.offsetParent).length,
			shownFile: document.querySelector('.reader-widget .reader-file-select')?.value ?? null
		}));
		const sys = sent.material.map(c => c.system).join('\n');
		const right = !!before.chip && !afterCross.chip && !afterPage.chip && !afterFile.chip && reached && sent.material.length === 0
			&& !sys.includes('MARK-BOOK-PAGE-') && !!reopened.chip;
		return {
			right, reached, width: before.width, chipBefore: before.chip, chipAfterCross: afterCross.chip, chipAfterPageTurn: afterPage.chip, chipAfterFileChange: afterFile.chip, chipAfterReopen: reopened.chip,
			tabsAfterClose, reopenDiag,
			calls: sent.all.length, materialCalls: sent.material.length, anyMaterial: sent.all.some(c => (c.system ?? '').includes('MARK-BOOK-PAGE-')), material: materialOf(sys)
		};
	});

	// --- C: a long file without pages: the parts on the screen go with the question -----------------------------------
	await rec('longMarkdownParts', async () => {
		await openCardAndWait();
		await showFile('long.md');
		// (a) the middle of the file: every part the screen shows must be in what the model got
		await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			const box = card?.querySelector('.reader-doc-content');
			if (box) { box.scrollTop = Math.round((box.scrollHeight - box.clientHeight) / 2); }
		});
		await sleep(800);
		const middle = await visibleParagraphs();
		const sentMiddle = await askInCard('What does the part on the screen say?');
		await h.shot('fw-C1-middle');
		// (b) the example of the request: the screen shows parts 143 to 146, all four must be in the text
		await scrollDocTo(143);
		await sleep(800);
		const at143 = await visibleParagraphs();
		const sent143 = await askInCard('And what does the part starting at 143 say?');
		await h.shot('fw-C2-at-143');
		const inPrompt = (sent, n) => sent.material.map(c => c.system).join('\n').includes(`PARA-${String(n).padStart(4, '0')}`);
		const missingMiddle = (middle?.ids ?? []).filter(n => !inPrompt(sentMiddle, n));
		const missing143 = [143, 144, 145, 146].filter(n => !inPrompt(sent143, n));
		const first = at143?.ids?.[0] ?? 0, last = at143?.ids?.[at143.ids.length - 1] ?? 0;
		const before = first > 1 && inPrompt(sent143, first - 1);
		const after = last < 200 && inPrompt(sent143, last + 1);
		const right = !!middle?.ids?.length && missingMiddle.length === 0 && missing143.length === 0 && before && after;
		return {
			right, middleVisible: middle?.ids, missingMiddle, at143Visible: at143?.ids, missing143, neighbourBefore: before, neighbourAfter: after,
			width: (await look()).width, scrollTop: middle?.scrollTop, scrollHeight: middle?.scrollHeight, clientHeight: middle?.clientHeight,
			callsMiddle: sentMiddle.all.length, calls143: sent143.all.length, material143: materialOf(sent143.material.map(c => c.system).join('\n'))?.slice(0, 900) ?? null
		};
	});

	// --- D: a note the user makes is put in view, a scroll of the user after it stays ----------------------------------
	await rec('newNoteInView', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		const before = await look();
		// the user scrolls the notes list to its end
		await page.locator('.reader-widget .reader-notes-list:visible').first().evaluate(el => { el.scrollTop = el.scrollHeight; });
		await sleep(600);
		const scrolled = await look();
		await h.shot('fw-D1-list-scrolled');
		// a note is made from the document: right-click, Make note, Enter accepts the suggested title
		const box = await page.locator('.reader-widget .reader-doc-content:visible').first().boundingBox();
		const x = box.x + Math.round(box.width / 2), y = box.y + Math.min(200, Math.round(box.height / 3));
		const menu = async () => await page.evaluate(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim());
		});
		await page.mouse.click(x, y, { button: 'right' }); await sleep(1200);
		let items = await menu();
		if (!items.length) { await page.mouse.click(x, y, { button: 'right' }); await sleep(1200); items = await menu(); }
		if (!items.find(t => /^Make note$/.test(t))) { throw new Error(`no "Make note" in the Reader menu; the items were: ${JSON.stringify(items)}`); }
		await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Make note$/ }).last().click({ timeout: 5000 });
		await sleep(1500);
		await page.locator('.quick-input-widget input').first().fill('A note made by the full width check'); await sleep(500);
		await page.keyboard.press('Enter');
		await sleep(4000);
		const afterNote = await look();
		await h.shot('fw-D2-new-note');
		// and afterwards a scroll of the user keeps the list where the user put it (no pull back)
		const listBox = await page.locator('.reader-widget .reader-notes-list:visible').first().boundingBox();
		await page.mouse.move(listBox.x + listBox.width / 2, listBox.y + listBox.height / 2);
		await page.mouse.wheel(0, -900); await sleep(700);
		const up = (await look()).notes;
		await sleep(4000);
		const later = (await look()).notes;
		await h.shot('fw-D3-user-scroll');
		const scrollable = !!before.notes && before.notes.scrollHeight > before.notes.clientHeight;
		const grew = (afterNote.notes?.cards ?? 0) > (before.notes?.cards ?? 0);
		const inView = afterNote.notes?.freshFullyInView === true;
		const stayed = !!up && !!later && up.top === later.top;
		return { right: scrollable && grew && inView && stayed && afterNote.notes.cards >= 7, width: before.width, cardsBefore: before.notes?.cards, cardsAfter: afterNote.notes?.cards, scrollable, newNoteInView: inView, lastTitle: afterNote.notes?.lastTitle, scrolledTo: scrolled.notes, afterNote: afterNote.notes, userScroll: { up, later }, stayed };
	});

	// --- A: a protected location: only the one plain sentence goes with the question ----------------------------------
	await rec('protectedLocation', async () => {
		await openCardAndWait();
		await showFile('book.pdf');
		await pickModel();
		const reached = await gotoPage(5);
		const settings = await setProtected(path.join(h.ws['Reader Full Width']));
		const before = await look();
		const sent = await askInCard('PROTECTED-CHECK What does this page talk about?');
		await h.shot('fw-A-protected-question');
		const sys = sent.material.map(c => c.system).join('\n');
		const toolTexts = sent.all.flatMap(c => (c.tail ?? []).filter(m => m.role === 'tool').map(m => m.content ?? ''));
		const SENTENCE = 'This file is in a protected location, so the AI did not read it.';
		const answer = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			const bubbles = [...(card?.querySelectorAll('.centered-chat-msg-ai') ?? [])];
			return bubbles.length ? bubbles[bubbles.length - 1].textContent.trim() : null;
		});
		const has = n => sys.includes(`MARK-BOOK-PAGE-${n}`);
		const notAllowedRight = reached && sys.includes(SENTENCE) && !has(4) && !has(5) && !has(6) && toolTexts.some(t => t.trim() === SENTENCE) && (answer ?? '').includes(SENTENCE);
		// the same file after the user allowed the location the way the program already has: its text goes with the next
		// question again and the reader_material tool reads it
		const allowed = await allowProtectedInWorkspace();
		// wait until the answer of the last question is over (the send button is no longer streaming), so the second
		// call of the fake model (the material tool) is done before what the model got is read back
		await page.waitForFunction(() => {
			const hosts = [...document.querySelectorAll('.reader-chat-host')].filter(h => h.offsetParent);
			return !hosts.some(h => h.querySelector('.centered-chat-popup-send-btn.is-streaming'));
		}, undefined, { timeout: 60000 }).catch(() => { });
		await sleep(2000);
		const sentAfter = await askInCard('PROTECTED-CHECK What does this page talk about after I allowed it?');
		await h.shot('fw-A-protected-allowed');
		const sysAfter = sentAfter.material.map(c => c.system).join('\n');
		const toolsAfter = sentAfter.all.flatMap(c => (c.tail ?? []).filter(m => m.role === 'tool').map(m => m.content ?? ''));
		const hasAfter = n => sysAfter.includes(`MARK-BOOK-PAGE-${n}`);
		const allowedRight = hasAfter(4) && hasAfter(5) && hasAfter(6) && !sysAfter.includes(SENTENCE) && toolsAfter.some(t => t.includes('MARK-BOOK-PAGE-5'));
		const right = notAllowedRight && allowedRight;
		return { right, notAllowedRight, allowedRight, reached, width: before.width, pageLabel: before.pageLabel, settings, allowed, sentenceInPrompt: sys.includes(SENTENCE), hasPage4: has(4), hasPage5: has(5), hasPage6: has(6), toolAnswers: toolTexts.map(t => t.slice(0, 200)), answer: (answer ?? '').slice(0, 400), material: materialOf(sys)?.slice(0, 600) ?? null, calls: sent.all.length, afterAllow: { hasPage4: hasAfter(4), hasPage5: hasAfter(5), hasPage6: hasAfter(6), sentenceStillThere: sysAfter.includes(SENTENCE), toolReadsPage: toolsAfter.some(t => t.includes('MARK-BOOK-PAGE-5')), toolAnswers: toolsAfter.map(t => t.slice(0, 200)), material: materialOf(sysAfter)?.slice(0, 400) ?? null } };
	});

	// --- 1: the state the button starts from --------------------------------------------------------------------------
	await rec('fw1_before', async () => {
		// the left panel: Workspaces; the right panel: AnyAgent; Attributes: open (the page's own default)
		await h.openWorkspacesView();
		await openCardAndWait();
		await showFile('book.pdf');
		await pickModel();
		const reached = await gotoPage(5);
		// the read aloud plays (the fake speech service makes the audio; a reading starts by itself)
		const voice = await readAloud();
		await sleep(12000);
		const st = await look();
		await h.shot('fw-1-before');
		if (st.width > 0) { normalWidth = st.width; } // the width the card has at the normal layout (fw3 compares with it)
		const right = reached && st.width > 0 && st.sidebarWidth > 0 && st.auxWidth > 0 && !st.attributesCollapsed && (st.pageLabel ?? '').includes('5') && st.ttsPlaying === true && st.cards.length >= 3;
		return { right, reached, voice, width: st.width, widgetWidth: st.widgetWidth, left: st.left, sidebarWidth: st.sidebarWidth, auxWidth: st.auxWidth, attributesCollapsed: st.attributesCollapsed, pageLabel: st.pageLabel, ttsPlaying: st.ttsPlaying, cards: st.cards, chip: st.chip };
	});

	// --- 2: one press: the three parts go away, the card fills the window ----------------------------------------------
	await rec('fw2_wide', async () => {
		const before = await look();
		const btn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		const title = await btn.getAttribute('title');
		await btn.click({ timeout: 8000 });
		await sleep(4000); // the PDF pages re-lay out at the new width
		const after = await look();
		await h.shot('fw-2-wide');
		// the card fills the room the panels left, and the PDF pages are laid out again at the new width (no page cut,
		// no blur: every page keeps its width and the page the reader is on is still the one on screen)
		const wideEnough = after.width > before.width + 150;
		const pdfBigger = after.pdfPageWidth > before.pdfPageWidth + 60 && after.pdfPageWidth > 0;
		const right = title === 'Full width' && after.sidebarHidden && after.auxHidden && after.attributesCollapsed
			&& wideEnough && pdfBigger && (after.pageLabel ?? '').includes('5') && after.ttsPlaying === true && after.cards.length === before.cards.length && after.cards.length >= 3;
		return { right, title, widthBefore: before.width, width: after.width, sidebarHidden: after.sidebarHidden, auxHidden: after.auxHidden, attributesCollapsed: after.attributesCollapsed, pdfPageWidthBefore: before.pdfPageWidth, pdfPageWidth: after.pdfPageWidth, pageLabel: after.pageLabel, ttsPlaying: after.ttsPlaying, cardsBefore: before.cards, cards: after.cards, wideEnough, pdfBigger };
	});

	// --- 3: another press: the three parts come back ------------------------------------------------------------------
	await rec('fw3_restore', async () => {
		const before = await look();
		const btn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		const title = await btn.getAttribute('title');
		await btn.click({ timeout: 8000 });
		await sleep(4000);
		const after = await look();
		await h.shot('fw-3-restored');
		// the card is back at the width it had BEFORE the full width press (the normal layout), not at the wide one
		const sameWidth = normalWidth > 0 ? Math.abs(after.width - normalWidth) <= 2 : after.width < before.width - 150;
		const right = title === 'Restore panels' && !after.sidebarHidden && !after.auxHidden && !after.attributesCollapsed && sameWidth && (after.pageLabel ?? '').includes('5');
		return { right, title, widthBefore: before.width, width: after.width, sameWidth, sidebarWidth: after.sidebarWidth, auxWidth: after.auxWidth, attributesCollapsed: after.attributesCollapsed, pageLabel: after.pageLabel, pdfPageWidth: after.pdfPageWidth };
	});

	// --- 4: the right panel is closed before: it stays closed ---------------------------------------------------------
	await rec('fw4_auxClosed', async () => {
		// the AnyAgent view is closed with its own command (the right panel goes away); the command's title is
		// "Toggle Secondary Side Bar Visibility" (workbench.action.toggleAuxiliaryBar)
		await h.runCommand('Toggle Secondary Side Bar Visibility'); await sleep(1500);
		const closed = await look();
		await h.shot('fw-4a-aux-closed');
		const btn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		await btn.click({ timeout: 8000 }); await sleep(3000);
		const wide = await look();
		await h.shot('fw-4b-wide');
		await btn.click({ timeout: 8000 }); await sleep(3000);
		const after = await look();
		await h.shot('fw-4c-restored');
		const right = closed.auxHidden && wide.auxHidden && after.auxHidden && !after.sidebarHidden;
		return { right, auxHiddenBefore: closed.auxHidden, auxHiddenWide: wide.auxHidden, auxHiddenAfter: after.auxHidden, sidebarWidth: after.sidebarWidth, auxWidth: after.auxWidth, width: after.width };
	});

	// --- 5: the right panel holds Quick Notes with typed words --------------------------------------------------------
	await rec('fw5_quickNotes', async () => {
		await h.runCommand('Quick Notes: New Note'); await sleep(2500);
		const typed = 'Words typed in Quick Notes before the Reader goes wide.';
		const noteBox = page.locator('.quick-note-card textarea.quick-note-textarea:visible').first();
		await noteBox.click({ timeout: 8000 }); await noteBox.fill(typed); await sleep(1200);
		const before = await look();
		await h.shot('fw-5a-quick-notes');
		const btn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		await btn.click({ timeout: 8000 }); await sleep(3000);
		const wide = await look();
		await h.shot('fw-5b-wide');
		const quickWide = await page.locator('.quick-note-card:visible').count();
		await btn.click({ timeout: 8000 }); await sleep(3000);
		const after = await look();
		await h.shot('fw-5c-restored');
		const quickAfter = await page.locator('.quick-note-card:visible').count();
		const textAfter = await page.locator('.quick-note-card textarea.quick-note-textarea:visible').first().inputValue().catch(() => '');
		const right = quickAfter > 0 && textAfter.includes(typed) && wide.auxHidden && quickWide >= 0;
		return { right, quickNotesVisibleAfter: quickAfter, textAfter: textAfter.slice(0, 200), auxHiddenWide: wide.auxHidden, auxWidth: after.auxWidth, width: after.width, attributesCollapsed: after.attributesCollapsed };
	});

	// --- 6: the ticket is closed while the card is wide: the panels come back, another ticket is normal ------------------
	await rec('fw6_closeTicket', async () => {
		await openCardAndWait();
		await h.runCommand('Quick Notes: New Note').catch(() => { }); await sleep(600);
		await page.locator('.monaco-workbench .part.editor').first().click({ position: { x: 5, y: 5 } }).catch(() => { }); await sleep(300);
		await h.runCommand('Open Agent Central in the Side Bar'); await sleep(2000);
		await openCardAndWait();
		const before = await look();
		const btn = page.locator('.reader-primitive-card .reader-full-width-btn:visible').first();
		await btn.click({ timeout: 8000 }); await sleep(3000);
		const wide = await look();
		await h.shot('fw-6a-wide');
		// the ticket is closed while it is wide
		await page.keyboard.press('Meta+W'); await sleep(2500);
		const closed = await look();
		await h.shot('fw-6b-closed');
		// another ticket opens: it is at the normal width, its Attributes column as the user left it
		await openCardAndWait(`${CODE}-0008`);
		const other = await page.evaluate(() => ({ attributesCollapsed: !!document.querySelector('.attributes-collapsed'), sidebarHidden: !!document.querySelector('.monaco-workbench.nosidebar'), auxHidden: !!document.querySelector('.monaco-workbench.noauxiliarybar') }));
		await h.shot('fw-6c-other-ticket');
		// while the card is wide the panels are away; with the ticket closed they are back; another ticket opens at the
		// normal width with its Attributes column as the user left it
		const right = wide.sidebarHidden && wide.auxHidden && !closed.sidebarHidden && !closed.auxHidden && other.attributesCollapsed === false && other.sidebarHidden === false && other.auxHidden === false;
		return { right, before, wide: { sidebarHidden: wide.sidebarHidden, auxHidden: wide.auxHidden, attributesCollapsed: wide.attributesCollapsed, width: wide.width }, closed: { sidebarHidden: closed.sidebarHidden, auxHidden: closed.auxHidden, attributesCollapsed: closed.attributesCollapsed }, other, note: 'closed = the panels are back while no ticket of the Reader is open' };
	});

	// the console of this run is READ, not only counted: an error that comes from the files this card changed makes the
	// acceptance fail. An extension whose own out folder is not built in this source checkout (they are all missing here)
	// is not this card, and is recorded without deciding pass or fail.
	await rec('consoleClean', async () => {
		const all = [...h.consoleErrors()];
		const own = all.filter(l => /contrib\/reader|contrib\/centeredChat|entityDetailEditor|readerMaterial|readerWidget|readerDocumentView|readerNotesView|readerChatHost|reader-primitive/i.test(l));
		return { right: own.length === 0, total: all.length, own, others: all.length - own.length };
	});

	await h.shot('fw-9-final');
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
