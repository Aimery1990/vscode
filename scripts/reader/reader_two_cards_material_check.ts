/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0163: two Reader cards open at the same time, each with its own chat session. This check asks a question in
// each card's chat and reads back what the fake model got: every answer must carry the material bound to IT (the file
// and page of its own card, its own reader_material tool result), not only a lastMaterial fallback. It builds its own
// small sample files and a fake model of this run only, opens an isolated test app (check/lib/harness.mjs), dark theme.

import fs from 'fs';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);
// the sample PDF (a 40-page book, every page its own text, only page 30 holds "insurance") is a fixture of its own
const { bookPdf } = await import('./reader_chat_material_fixtures.ts');

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'R2C';
const resultsDir = process.env.RDR_R2C_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'two-cards-material');
fs.mkdirSync(resultsDir, { recursive: true });
// This folder holds ONE run of this check: what an earlier run left behind is removed first, so a screenshot beside
// `facts.json` always belongs to the run that wrote it. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^r2c-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-two-cards-'));
const WS = makeSyntheticWorkspace(src, 'Reader Two Cards Material', CODE, 'Reader Two Cards Material');

const MARKDOWN = '# b\n\nThe markdown file b of this ticket. MARK-B-TEXT talks about the short file and its whole text.\n';

/** One sample ticket: a ticket.md / README.md / freestyle_schema.json and the given attachments. */
const ticket = (id, fields, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Two cards ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Two cards ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...fields] }));
};
const readerCard = file => ({ id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : 'text' });

// Two tickets, one Reader card each: card A shows the book, card B the short markdown file. Both are open at once.
ticket(`${CODE}-0001`, [readerCard('book.pdf')], { 'book.pdf': bookPdf(40) });
ticket(`${CODE}-0002`, [readerCard('b.md')], { 'b.md': MARKDOWN });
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
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }] }));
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
					user: said, tail: tail.map(m => ({ role: m.role, content: typeof m.content === 'string' ? m.content.slice(0, 1200) : JSON.stringify(m.content ?? '').slice(0, 1200) }))
				};
				asked.push(entry);
				const label = /MATERIAL THE USER IS READING: (.*)/.exec(messages.map(m => typeof m.content === 'string' ? m.content : '').join('\n'))?.[1];
				const toolCall = (name, args) => { entry.fakeToolCalls.push(args); return chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_fake_${entry.fakeToolCalls.length}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls'); };
				// a question about the word "insurance" (card A): the material tool is called twice (search, then read)
				const toolText = tail.filter(m => m.role === 'tool').map(m => typeof m.content === 'string' ? m.content : '').join('\n');
				if (/insurance/i.test(said)) {
					const results = tail.filter(m => m.role === 'tool').length;
					if (results === 0) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(toolCall('reader_material', { action: 'search', term: 'insurance' }) + 'data: [DONE]\n\n'); return; }
					if (results === 1) { res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(toolCall('reader_material', { action: 'read', pages: [30] }) + 'data: [DONE]\n\n'); return; }
				}
				// a question about "markdown" (card B): its own material tool is called once (search in b.md)
				if (/markdown/i.test(said) && !toolText) {
					res.writeHead(200, { 'Content-Type': 'text/event-stream' }); res.end(toolCall('reader_material', { action: 'search', term: 'markdown' }) + 'data: [DONE]\n\n'); return;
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
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_R2C_ONLY ?? process.env.RDR_R2C_STEPS ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	// the chosen steps still get the model of this run: every step needs the fake credential
	if (onlySteps.length && !onlySteps.includes(key) && !(key === 'setupModel' && onlySteps.length > 0)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`r2c-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	console.log(key, JSON.stringify(typeof value === 'object' ? { right: value?.right } : value).slice(0, 300));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
const testHome = fs.mkdtempSync('/tmp/rdr-two-cards-home-');
try {
	h = await AnyAgentHarness.start({
		name: `rdr-two-cards-${theme}`, resultsDir, syntheticGlobal: true, home: testHome, workspaces: [{ src: WS, name: 'Reader Two Cards Material' }],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const { page } = h;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** Opens a ticket and waits until its Reader card is the card shown now. The earlier tickets stay open as other tabs. */
	const openCardAndWait = async (id, timeout = 90000) => {
		const t0 = Date.now();
		// the asked ticket must be the ACTIVE tab (a hidden tab of an earlier step would otherwise satisfy the wait)
		const drawn = async () => await page.locator('.tabs-container .tab.active:has-text("' + id + '")').first().isVisible().catch(() => false)
			&& await page.locator('.reader-widget .reader-file-select:visible').first().isVisible().catch(() => false);
		while (Date.now() - t0 < timeout) {
			// a tab of this ticket that is already open: click it (the quick input below is for OPENING a new ticket)
			const tab = page.locator('.tabs-container .tab:has-text("' + id + '")').first();
			if (await tab.isVisible().catch(() => false)) {
				await tab.click({ timeout: 5000 }).catch(() => { /* ... */ });
			} else {
				await page.keyboard.press('Escape'); await sleep(200);
				await page.keyboard.press('Meta+Alt+J'); await sleep(900);
				const box = page.locator('.quick-input-widget input').first();
				if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(1000); await page.keyboard.press('Enter'); }
				else { await page.keyboard.press('Meta+Shift+P'); await sleep(800); if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); } }
			}
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(3000); // the PDF pages render and the chat draws itself
	};

	/** The visible Reader card: the file shown, the material chip, the page label of the document toolbar. */
	const look = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		if (!card) { return null; }
		const chat = card.querySelector('.reader-chat-host');
		const chip = chat?.querySelector('.agent-central-material-chip');
		return {
			files: [...(card.querySelector('.reader-file-select')?.options ?? [])].map(o => o.value),
			shown: card.querySelector('.reader-file-select')?.value ?? null,
			chip: chip?.textContent?.trim() ?? null,
			pageLabel: card.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			// the tabs open right now (both cards must be open at the same time for this check)
			openTabs: [...document.querySelectorAll('.tabs-container .tab')].map(t => t.textContent?.trim().slice(0, 40)).filter(Boolean)
		};
	});

	/** Picks the fake model for the chat of the visible Reader card (the user's own choice; the code never changes it). */
	const pickModel = async () => {
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator('.reader-widget .reader-chat-host .centered-chat-model-picker-btn:visible').first();
		if (!(await picker.count())) { return 'no picker'; }
		await picker.click({ timeout: 8000 }); await sleep(900);
		await page.locator('.reader-widget .centered-chat-model-search-input').first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
		// only the dropdown of the VISIBLE card (the other open card keeps its own, hidden dropdown)
		const item = page.locator('.reader-widget .reader-chat-host .centered-chat-model-dropdown .centered-chat-model-item:visible[data-model="gpt-4o-mini"]').first();
		if ((await item.count()) > 0) { await item.click({ timeout: 8000 }); await sleep(900); return 'gpt-4o-mini'; }
		const seen = await page.evaluate(() => [...document.querySelectorAll('.centered-chat-model-item')].map(e => e.getAttribute('data-model') ?? (e.textContent ?? '').trim().slice(0, 40)).slice(0, 12));
		await page.keyboard.press('Escape'); await sleep(400);
		return `no gpt-4o-mini item; the items seen were: ${JSON.stringify(seen)}`;
	};

	/** Types a question in the chat of the visible Reader card, sends it and waits until the fake model got it. */
	const askInCard = async (text) => {
		const before = fake.chats().length;
		const input = page.locator('.reader-widget .reader-chat-host .centered-chat-popup-input:visible').first();
		await input.click({ timeout: 8000 }); await sleep(300);
		await input.fill(text); await sleep(300);
		await page.locator('.reader-widget .reader-chat-host .centered-chat-popup-send-btn:visible').first().click({ timeout: 8000 });
		const t0 = Date.now();
		while (Date.now() - t0 < 40000) { await sleep(500); if (fake.chats().length > before) { break; } }
		await sleep(4500); // with a tool call the model is asked once more
		const all = fake.chats().slice(before);
		return { all, main: all.filter(c => (c.said ?? '').includes(text)) };
	};

	/** Steps the PDF of the visible card to a page with its own toolbar buttons. */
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

	/** The calls of one question that were given a material of a Reader card. */
	const materialCalls = sent => sent.all.filter(c => (c.system ?? '').includes('MATERIAL THE USER IS READING'));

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
			await form.locator('input').nth(0).fill('R2C material key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		const CRED = 'R2C material key';
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		let saved = null;
		await step('refreshCredential', async () => {
			const card = page.locator(`.aas-provider-card[data-credential="${CRED}"]`).first();
			await card.waitFor({ state: 'visible', timeout: 20000 });
			await card.locator('button', { hasText: /^Refresh$/ }).first().click({ timeout: 8000 });
			const t0 = Date.now();
			while (Date.now() - t0 < 25000) {
				const text = await card.innerText().catch(() => '');
				if (/gpt-4o-mini/.test(text)) {
					saved = { listed: true, endpoint: /Endpoint: (\S+)/.exec(text)?.[1] ?? null };
					return JSON.stringify(saved);
				}
				await sleep(700);
			}
			return 'the card shows no model of the key after Refresh';
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		await h.shot('r2c-0-models');
		const errors = log.filter(l => l.includes('ERROR'));
		const right = !!saved?.listed && !!saved?.endpoint?.includes('127.0.0.1') && errors.length === 0;
		return { right, endpoint: fake.baseUrl, credential: saved, errors, log };
	});

	// --- 1: card A (book.pdf, page 5): its own material, bound to its own answer --------------------------
	await rec('cardAQuestion', async () => {
		await openCardAndWait(`${CODE}-0002`); // card B is opened first so that it stays open as the other tab
		await openCardAndWait(`${CODE}-0001`); // and card A is the card shown now, the one this step asks
		const reached = await gotoPage(5);
		const before = await look();
		const model = await pickModel();
		const sent = await askInCard('What does this page talk about?');
		await h.shot('r2c-1-card-a');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const has = n => sys.includes(`MARK-BOOK-PAGE-${n}`);
		const bothOpen = (before.openTabs ?? []).length >= 2;
		const right = bothOpen && reached && mat.length > 0 && has(4) && has(5) && has(6) && !has(30)
			&& !sys.includes('MARK-B-TEXT') && (before.chip ?? '').includes('book.pdf') && (before.chip ?? '').includes('page 5');
		return { right, bothOpen, openTabs: before.openTabs, reached, model, pageLabel: before.pageLabel, chip: before.chip, calls: sent.all.length, materialCalls: mat.length, hasPage4: has(4), hasPage5: has(5), hasPage6: has(6), hasPage30: has(30), hasOtherCardText: sys.includes('MARK-B-TEXT'), systemHead: sys.slice(0, 1200) };
	});

	// --- 2: card B (b.md), its own session: its own material, none of book.pdf ----------------------------
	await rec('cardBQuestion', async () => {
		await openCardAndWait(`${CODE}-0002`); // card B becomes the card shown now, the one this step asks
		const before = await look();
		const model = await pickModel();
		const sent = await askInCard('What does this file say?');
		await h.shot('r2c-2-card-b');
		const mat = materialCalls(sent);
		const sys = mat.map(c => c.system).join('\n');
		const right = mat.length > 0 && sys.includes('MARK-B-TEXT') && !sys.includes('MARK-BOOK-PAGE-') && (before.chip ?? '').trim() === 'b.md';
		return { right, model, chip: before.chip, shown: before.shown, calls: sent.all.length, materialCalls: mat.length, hasOwnText: sys.includes('MARK-B-TEXT'), hasOtherCardText: sys.includes('MARK-BOOK-PAGE-'), systemHead: sys.slice(0, 900) };
	});

	// --- 3: card A asks about another place: its reader_material tool reads book.pdf ----------------------
	await rec('cardAToolSearch', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const sent = await askInCard('Where in the book is insurance mentioned?');
		await h.shot('r2c-3-card-a-tool');
		const mat = materialCalls(sent);
		const toolTexts = sent.all.flatMap(c => (c.tail ?? []).filter(m => m.role === 'tool').map(m => m.content ?? ''));
		const searchFound = toolTexts.some(t => /Found "insurance"/.test(t) && /--- page 30 ---/.test(t));
		const readHappened = toolTexts.some(t => /^--- page 30 ---/.test(t.trim()) && /Insurance covers the voyage/.test(t));
		const toolSys = mat.map(c => c.system).join('\n');
		const right = mat.length > 0 && searchFound && readHappened && !toolTexts.some(t => t.includes('MARK-B-TEXT')) && toolSys.includes('MARK-BOOK-PAGE-') && !toolSys.includes('MARK-B-TEXT');
		return { right, calls: sent.all.length, materialCalls: mat.length, searchFound, readHappened, toolCallsTheModelMade: [...new Set(sent.all.flatMap(c => (c.fakeToolCalls ?? []).map(a => JSON.stringify(a))))], searchResult: toolTexts.find(t => /Found "insurance"/.test(t))?.slice(0, 400) ?? null, readResult: toolTexts.find(t => /^--- page 30 ---/.test(t.trim()))?.slice(0, 300) ?? null };
	});

	// --- 4: card B asks about another place: its reader_material tool reads b.md, not book.pdf ------------
	await rec('cardBToolSearch', async () => {
		await openCardAndWait(`${CODE}-0002`);
		const sent = await askInCard('What does this file say about markdown?');
		await h.shot('r2c-4-card-b-tool');
		const mat = materialCalls(sent);
		const toolTexts = sent.all.flatMap(c => (c.tail ?? []).filter(m => m.role === 'tool').map(m => m.content ?? ''));
		const searchFound = toolTexts.some(t => /Found "markdown"/.test(t) && /MARK-B-TEXT/.test(t));
		const toolSys = mat.map(c => c.system).join('\n');
		const right = mat.length > 0 && searchFound && !toolTexts.some(t => t.includes('MARK-BOOK-PAGE-')) && toolSys.includes('MARK-B-TEXT') && !toolSys.includes('MARK-BOOK-PAGE-');
		return { right, calls: sent.all.length, materialCalls: mat.length, searchFound, toolCallsTheModelMade: [...new Set(sent.all.flatMap(c => (c.fakeToolCalls ?? []).map(a => JSON.stringify(a))))], searchResult: toolTexts.find(t => /Found "markdown"/.test(t))?.slice(0, 400) ?? null };
	});

	await h.stop();
} finally {
	await fake.close();
	try { removeTempDirs?.(src); } catch { /* ... */ }
}

console.log(fail ? 'CHECK FAILED (see facts.json)' : 'CHECK DONE');
fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
process.exitCode = fail;