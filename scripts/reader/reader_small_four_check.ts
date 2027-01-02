/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 2 (Reader: the file cross, the button colours, the new chat, the cursor): the check of the four
// changes in the REAL app, in the order of the acceptance list. Every step takes a screenshot into `resultsDir`.
//
//   setupChatModel      - the fake chat + speech service of THIS run and a fake API key are set up through the real
//                         Settings dialog (Models tab), a speech model is picked for the Read aloud steps.
//   freshChatOnOpen     - opening a ticket with a Reader shows an EMPTY chat (the conversation saved before is not
//                         shown any more) and the cursor does NOT sit in the chat input.
//   commandPalette      - Cmd+Shift+P opens the Command Palette right after the ticket opened, and again after a tab
//                         switch back (the cursor stayed out of the chat box both times).
//   navButtonColors     - the four buttons (previous page, next page, zoom out, zoom in) carry the background of their
//                         own toolbar row, the icon is in the normal text colour, and a hover makes it a bit lighter.
//   chatKeepsGoing      - a message sent in the Reader chat gets an answer from the fake model; a Read aloud and a tab
//                         switch away and back keep that conversation on screen.
//   removeFileCancel    - the cross next to the File dropdown asks `Remove "b.md" from this ticket?`; Cancel changes
//                         nothing (the dropdown and the attachments folder stay as they were).
//   removeFileConfirm   - Remove takes b.md out of the dropdown and of the ticket's attachments/ (the file the user
//                         imported is not touched), shows book.pdf, and the notes and the recordings stay.
//   historyKeepsOldChat - the conversation saved before is still in the History list of the Reader chat.
//   removeLastFile      - the last file goes: the card is back to its empty look and the cross is hidden.
//   removeFileFails     - the third sample ticket has a read-only attachments folder: the remove there cannot work, so
//                         the card shows one plain sentence first and the original error after it (the file stays).
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_small_four_check.ts [dark|light]
//   (TypeScript without type annotations: Node 24 runs it directly, like build/hygiene.ts)
//
//   RDR_SF_ONLY=<step[,step]>   runs only these steps (a short try of one step)
//   RDR_SF_RESULTS=<folder>     where facts.json and the screenshots go
//                               (default: results/reader_review/small-four)
//   RDR_CODE=<CODE>             the ticket code of the sample workspace (default RSF)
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

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RSF';
const resultsDir = process.env.RDR_SF_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'small-four');
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-small-four-'));
const WS = makeSyntheticWorkspace(src, 'RDR Small Four', CODE, 'RDR Small Four');

/** A short WAV of this run only (a sine tone), used by the fake speech service. */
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
	head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
	head.writeUInt16LE(2, 34); head.writeUInt16LE(16, 36);
	head.write('data', 36); head.writeUInt32LE(2 * samples, 40);
	return Buffer.concat([head, pcm]);
};

/** A small 6-page PDF: book.pdf of the sample ticket. */
const pdf = pages => {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) { const s = `BT /F1 13 Tf 60 720 Td ${Array.from({ length: 22 }, (_, k) => `(Line ${k + 1} of page ${i}: the quick brown fox jumps over the lazy dog) Tj 0 -28 Td`).join(' ')} ET`; objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); }
	let out = '%PDF-1.4\n'; const off = []; objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
};

/** One sample ticket: a ticket.md / README.md / freestyle_schema.json and the given attachments. `readOnly` makes the
 * attachments folder read-only (the file cannot be removed there: the check of the remove error path). */
const ticket = (id, fields, files, readOnly = false) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: Small four ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Small four ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...fields] }));
	if (readOnly) { fs.chmodSync(a, 0o555); } // the folder cannot take a new file: a remove in it fails
};
const readerCard = file => ({ id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : 'text' });

// 1. the ticket the acceptance opens: a Reader with book.pdf and b.md next to it
ticket(`${CODE}-0001`, [readerCard('book.pdf')], { 'book.pdf': pdf(6), 'b.md': '# b\n\nThe second file of this ticket.\n' });
// 2. a plain ticket, for the tab switch away and back
ticket(`${CODE}-0002`, [{ id: 'notes', label: 'Notes', type: 'text' }], {});
// 3. a Reader whose attachments folder is read-only: removing a file there cannot work (the error path of item 6)
ticket(`${CODE}-0003`, [readerCard('c.txt')], { 'c.txt': 'A file of a read-only ticket.\n' }, true);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 3 }, null, 2));

/** A local OpenAI-compatible endpoint of THIS run only: a chat answer and a speech file (fake key, no outside service). */
async function startFakeModel() {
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
				asked.push({ url: req.url, kind: 'speech' });
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio);
				return;
			}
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

/** The conversation the user had BEFORE this check (saved before the app starts, so History must still hold it). */
const EARLIER_CHAT = {
	id: 'session_previous_reader_chat',
	title: 'Previous Reader chat',
	createdAt: Date.now() - 3600_000,
	updatedAt: Date.now() - 3600_000,
	messages: [
		{ role: 'user', content: 'An older question about the Reader.' },
		{ role: 'assistant', content: 'An older answer that belongs to the Reader chat before this run.' }
	]
};

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_SF_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1; try { await h.shot(`sf-ERROR-${key}`); } catch { } }
	console.log(key, JSON.stringify(facts[key]).slice(0, 700));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeModel();
// The test app runs with its own HOME (the harness sets it): its system trash is that HOME's `.Trash`. It is made here
// BEFORE the app starts, so a file the card moves to the trash has a place to go (item 3 can then be seen).
const testHome = fs.mkdtempSync('/tmp/rdr-small-four-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
try {
	h = await AnyAgentHarness.start({
		name: `rdr-small-four-${theme}`, resultsDir, syntheticGlobal: true, home: testHome, workspaces: [{ src: WS, name: 'RDR Small Four' }],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' },
		storage: { 'anyagent.centeredChat.sessions.v1': JSON.stringify([EARLIER_CHAT]) }
	});
	const { page } = h; await page.setViewportSize({ width: 1600, height: 1000 }); await h.openWorkspacesView();

	/** Opens a ticket through the "Go to Ticket" quick pick and waits until its Reader card is drawn. */
	const openCardAndWait = async (id, timeout = 60000) => {
		const t0 = Date.now();
		const drawn = async () => await page.locator(`.tabs-container .tab:has-text("${id}")`).first().isVisible().catch(() => false)
			&& await page.locator('.reader-widget .reader-file-select:visible').first().isVisible().catch(() => false);
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('Meta+Alt+J'); await sleep(900);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) {
				await box.fill(id); await sleep(1000); await page.keyboard.press('Enter');
			} else {
				await page.keyboard.press('Meta+Shift+P'); await sleep(800);
				if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); }
			}
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(2500); // the PDF pages render and the chat draws itself
	};

	/** What the Reader card shows now: the file dropdown, the chat conversation and the notes / recordings. */
	const look = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
		if (!card) { return null; }
		const chat = card.querySelector('.reader-chat-host');
		const active = document.activeElement;
		return {
			files: [...(card.querySelector('.reader-file-select')?.options ?? [])].map(o => o.value),
			shown: card.querySelector('.reader-file-select')?.value ?? null,
			removeButtonVisible: !!card.querySelector('.reader-file-remove') && card.querySelector('.reader-file-remove').offsetParent !== null,
			removeButtonTitle: card.querySelector('.reader-file-remove')?.getAttribute('title') ?? null,
			chatMessages: chat ? [...chat.querySelectorAll('.centered-chat-msg-record')].map(m => m.textContent.trim().slice(0, 80)) : [],
			// only the bubbles of this conversation (the greeting of the chat is not a message of it); the slice is long
			// enough to hold the question itself, which comes after the tab / selection context line of the bubble
			chatAsked: chat ? [...chat.querySelectorAll('.centered-chat-msg-user')].map(m => m.textContent.trim().slice(0, 400)) : [],
			chatAnswered: chat ? [...chat.querySelectorAll('.centered-chat-msg-ai')].map(m => m.textContent.trim().slice(0, 400)) : [],
			chatText: (chat?.querySelector('.centered-chat-popup-messages')?.textContent ?? '').trim().slice(0, 300),
			chatName: (chat?.querySelector('.centered-chat-popup-chat-name-text')?.textContent ?? '').trim(),
			chatInput: (chat?.querySelector('.centered-chat-popup-input')?.value ?? '').slice(0, 60),
			notes: card.querySelectorAll('.reader-note-card').length,
			recordings: card.querySelectorAll('.reader-audio-clip').length,
			focusInChat: !!active && !!chat?.contains(active) && active.tagName === 'TEXTAREA',
			focusTag: active ? `${active.tagName}${active.className ? '.' + String(active.className).split(' ')[0] : ''}` : null
		};
	});

	/** The buttons of the workbench dialogs on the screen now, in the order the DOM holds them (a monaco dialog is in a
	 * shadow root, so the plain page query does not see its buttons; the check prints these to click them right). */
	const dialogButtons = () => page.evaluate(() => {
		const out = [];
		const walk = (root, depth) => {
			for (const e of root.querySelectorAll('*')) {
				if (depth < 4 && e.children.length === 0 && (e.textContent ?? '').trim()) { out.push(`${e.tagName}.${String(e.className).slice(0, 46)}="${(e.textContent ?? '').trim().slice(0, 42)}"`); }
				if (e.shadowRoot && depth < 3) { walk(e.shadowRoot, depth + 1); }
			}
		};
		walk(document, 0);
		return [...new Set(out.slice(-30))];
	});

	/** True while a workbench (monaco) dialog is on the screen, also inside a shadow root. */
	const dialogOpen = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.some(r => !!r.querySelector('.monaco-dialog-box'));
	});

	/** Clicks one button of a workbench dialog and gives back what it saw, so a step that cannot click names the cause.
	 * The dialog is a monaco dialog in a shadow root; its buttons are the ButtonBar `Button`s, that is
	 * `<a class="monaco-button" role="button">` with the words in a nested `.monaco-button-label` (src/vs/base/browser/ui/
	 * button/button.ts). The click goes into every shadow root the page holds. */
	const clickDialogButton = async (label: string) => {
		const found = await page.evaluate(({ text }) => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			const seen = [];
			for (const r of roots) {
				for (const b of r.querySelectorAll('.monaco-dialog-box .monaco-button, .monaco-dialog-box button, .dialog-buttons .monaco-button')) {
					const words = ((b.querySelector('.monaco-button-label') ?? b.querySelector('.label-label') ?? b).textContent ?? '').trim();
					seen.push(`${b.tagName}.${String(b.className).slice(0, 40)}="${words.slice(0, 30)}"`);
					if (words === text) { (b as HTMLElement).click(); return { done: words, seen: [...new Set(seen)].slice(0, 20) }; }
				}
			}
			return { done: undefined, seen: [...new Set(seen)].slice(0, 20) };
		}, { text: label });
		if (found.done) { await sleep(1500); return found.done; }
		throw new Error(`no dialog button "${label}"; the buttons seen were: ${JSON.stringify(found.seen)}`);
	};

	/** Closes a dialog that a step left on the screen (Cancel changes nothing), so the next step can click. */
	const clearDialog = async () => {
		if (await dialogOpen()) { await clickDialogButton('Cancel'); }
		await sleep(500);
	};

	// --- 1. the fake chat + speech model of this run ---
	await rec('setupChatModel', async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 160)}`); return undefined; } };
		await step('escape', async () => { await page.keyboard.press('Escape'); await sleep(300); });
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 10000 }); await sleep(1000); return 'clicked'; });
		await step('preferencesItem', async () => { await page.locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first().click({ timeout: 8000 }); await sleep(1500); return 'clicked'; });
		await step('dialog', async () => { await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 15000 }); return 'visible'; });
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(400);
			await form.locator('input').nth(0).fill('RSF small four key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('refresh', async () => {
			const card = page.locator('.aas-card:has-text("RSF small four key")').last();
			const refresh = card.locator('button:has-text("Refresh")').first();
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
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed'; });
		await h.shot('sf-0-models');
		return { endpoint: fake.baseUrl, log };
	});

	// --- 2. opening the ticket: an empty chat, the cursor out of the chat box ---
	await rec('freshChatOnOpen', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const r = await look();
		await h.shot('sf-1-open-ticket');
		const right = !!r && r.chatMessages.length === 0 && !r.chatText.includes('An older answer') && r.focusInChat === false && r.files.includes('book.pdf') && r.files.includes('b.md');
		return { right, ...r };
	});

	// --- 3. Cmd+Shift+P right after the ticket opened, and after a tab switch back ---
	await rec('commandPalette', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const beforeOpen = await look();
		await page.keyboard.press('Meta+Shift+P'); await sleep(1200);
		const paletteOpen = await page.locator('.quick-input-widget').first().isVisible().catch(() => false);
		const wherePalette = await page.evaluate(() => { const a = document.activeElement; return a ? `${a.tagName}.${String(a.className).split(' ')[0]}` : null; });
		await page.screenshot({ path: path.join(resultsDir, 'sf-2-command-palette.png') });
		await page.keyboard.press('Escape'); await sleep(400);
		// a tab away and back: the cursor must stay out of the chat box here too
		await openCardAndWait(`${CODE}-0002`); await sleep(2000);
		await openCardAndWait(`${CODE}-0001`);
		const afterSwitch = await look();
		await page.keyboard.press('Meta+Shift+P'); await sleep(1200);
		const paletteAfterSwitch = await page.locator('.quick-input-widget').first().isVisible().catch(() => false);
		await page.screenshot({ path: path.join(resultsDir, 'sf-2b-palette-after-tab.png') });
		await page.keyboard.press('Escape'); await sleep(400);
		return { right: paletteOpen && paletteAfterSwitch && !beforeOpen.focusInChat && !afterSwitch.focusInChat, paletteOpen, paletteAfterSwitch, beforeOpen, afterSwitch, wherePalette };
	});

	// --- 4. the four navigation buttons: the row's background, the normal text colour, a lighter hover ---
	await rec('navButtonColors', async () => {
		await openCardAndWait(`${CODE}-0001`);
		// the four buttons belong to the PDF toolbar: show a PDF first (the sample ticket starts on the sorted first file)
		await page.locator('.reader-widget .reader-file-select:visible').first().selectOption('book.pdf'); await sleep(4000);
		const read = () => page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			const bar = card?.querySelector('.reader-doc-toolbar');
			if (!bar) { return null; }
			const cs = e => getComputedStyle(e);
			const hoverEl = bar.querySelector('button:hover');
			return {
				row: { background: cs(bar).backgroundColor, color: cs(bar).color },
				// a plain screenshot never shows the real hover, so the colours of the button under the mouse are read
				// from the live element instead (null when the mouse is not over one of them)
				hovered: hoverEl ? { cls: hoverEl.className, background: cs(hoverEl).backgroundColor, color: cs(hoverEl).color } : null,
				buttons: [...bar.querySelectorAll('button')].map(b => ({ cls: b.className, title: b.getAttribute('title'), background: cs(b).backgroundColor, color: cs(b).color, inline: b.getAttribute('style') ?? '' }))
			};
		});
		const before = await read();
		await h.shot('sf-3-nav-buttons');
		const first = page.locator('.reader-widget .reader-doc-toolbar button:visible').first();
		await first.hover(); await sleep(700);
		const hover = await read();
		await h.shot('sf-3b-nav-hover');
		const same = before && before.buttons.length === 4 && before.buttons.every(b => b.background === before.row.background);
		const readable = before && before.buttons.every(b => b.color && b.color !== 'rgba(0, 0, 0, 0)');
		const lighter = !!hover.hovered && !!before && hover.hovered.background !== before.row.background;
		const noHardcoded = before && before.buttons.every(b => !/#|rgb\(\d|rgb\(\s*\d/.test(b.inline));
		return { right: !!same && !!readable && !!lighter && !!noHardcoded, sameAsRow: !!same, readable: !!readable, hoverChanges: !!lighter, noHardcodedColour: !!noHardcoded, before, hover };
	});

	// --- 5. the chat keeps going: a message answered, a Read aloud, a tab switch away and back ---
	await rec('chatKeepsGoing', async () => {
		await openCardAndWait(`${CODE}-0001`);
		// the PDF first: the Read aloud step below drags a selection over its pages
		await page.locator('.reader-widget .reader-file-select:visible').first().selectOption('book.pdf'); await sleep(4000);
		// the model of this chat: the fake key's gpt-4o-mini from the picker of the Reader chat
		// card 10: the pickers of the chat are folded into the line under its input
		await page.locator('.reader-widget .agent-central-reader-line[aria-expanded="false"]:visible').first().click({ timeout: 2000 }).catch(() => undefined);
		const picker = page.locator('.reader-chat-host .centered-chat-model-picker-btn:visible').first();
		await picker.click({ timeout: 8000 }); await sleep(800);
		await page.locator('.reader-widget .centered-chat-model-search-input').first().fill('gpt-4o-mini').catch(() => undefined); await sleep(300); // (a search unfolds the models of the key)
		const item = page.locator('.reader-chat-host .centered-chat-model-dropdown .centered-chat-model-item[data-model="gpt-4o-mini"]').first();
		const picked = (await item.count()) > 0;
		if (picked) { await item.click({ timeout: 8000 }); await sleep(800); } else { await page.keyboard.press('Escape'); await sleep(400); }
		// type a message and send it with a real click
		const input = page.locator('.reader-chat-host .centered-chat-popup-input:visible').first();
		await input.click({ timeout: 8000 }); await sleep(300);
		await input.fill('What does this Reader card do?'); await sleep(300);
		const chatBefore = fake.asked.filter(a => a.kind === 'chat').length;
		await page.locator('.reader-chat-host .centered-chat-popup-send-btn:visible').first().click({ timeout: 8000 }); await sleep(6000);
		const answered = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			const chat = card?.querySelector('.reader-chat-host');
			return { text: (chat?.querySelector('.centered-chat-popup-messages')?.textContent ?? '').trim().slice(-300), messages: chat ? chat.querySelectorAll('.centered-chat-msg-record').length : 0 };
		});
		await h.shot('sf-4-chat-answered');
		const beforeSwitch = await look();
		// a Read aloud on the document: a selection of the PDF, then the Reader menu, then the voice row
		const box = await page.locator('.reader-widget .reader-doc-content:visible').first().boundingBox();
		const x0 = box.x + Math.max(20, Math.round(box.width * 0.15)), y0 = box.y + Math.min(160, Math.round(box.height * 0.25));
		await page.mouse.move(x0, y0); await page.mouse.down();
		await page.mouse.move(x0 + Math.min(220, box.width - 30), y0 + 2, { steps: 12 }); await page.mouse.up();
		await sleep(400);
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(x0, y0, { button: 'right' }); await sleep(1200);
			const roots = await page.evaluate(() => {
				const r = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
				return r.flatMap(x => [...x.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim());
			});
			if (roots.length) { await page.locator('.monaco-menu .action-item .action-label', { hasText: /^Read aloud$/ }).last().click({ timeout: 5000 }); break; }
			await sleep(1200);
		}
		await sleep(9000); // the voice is made by the fake speech service and the card draws the row again
		const afterReadAloud = await look();
		await h.shot('sf-4b-after-read-aloud');
		// a tab away and back: the conversation must still be there (with the focus check, item 4)
		await openCardAndWait(`${CODE}-0002`); await sleep(2000);
		await openCardAndWait(`${CODE}-0001`);
		const afterTab = await look();
		await h.shot('sf-4c-after-tab');
		const chatRequests = fake.asked.filter(a => a.kind === 'chat').length - chatBefore;
		const speechRequests = fake.asked.filter(a => a.kind === 'speech').length;
		// the conversation is kept when the card after the Read aloud / the tab switch still shows the question of this
		// run and an answer (the greeting of the chat is not a message of it, so it is not counted)
		const asked = (r: { chatAsked: string[] }) => r.chatAsked.some(m => m.includes('What does this Reader card do?'));
		const answeredOk = (r: { chatAsked: string[]; chatAnswered: string[] }) => asked(r) && r.chatAnswered.length >= 1;
		const keptAfterReadAloud = answeredOk(afterReadAloud);
		const keptAfterTab = answeredOk(afterTab);
		return { right: asked(beforeSwitch) && keptAfterReadAloud && keptAfterTab && chatRequests > 0 && afterReadAloud.recordings > 0, picked, chatRequests, speechRequests, answered, afterReadAloud: { recordings: afterReadAloud.recordings, notes: afterReadAloud.notes, chatAsked: afterReadAloud.chatAsked, chatAnswered: afterReadAloud.chatAnswered.length, keptAfterReadAloud }, afterTab: { chatAsked: afterTab.chatAsked, chatAnswered: afterTab.chatAnswered.length, keptAfterTab } };
	});

	// --- 6. the cross: Cancel changes nothing ---
	await rec('removeFileCancel', async () => {
		await openCardAndWait(`${CODE}-0001`);
		await page.locator(`.reader-widget .reader-file-select:visible`).first().selectOption('b.md'); await sleep(2500);
		const before = await look();
		const dirBefore = fs.readdirSync(path.join(h.ws['RDR Small Four'], `${CODE}-0001`, 'attachments')).sort();
		await page.locator('.reader-widget .reader-file-remove:visible').first().click({ timeout: 8000 }); await sleep(1500);
		const dialog = await page.evaluate(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			const boxes = roots.flatMap(r => [...r.querySelectorAll('[role="dialog"], .monaco-dialog-box, .next-dialog')]);
			return boxes.map(b => (b.textContent ?? '').trim().slice(0, 200));
		});
		await h.shot('sf-5-remove-asked');
		// Cancel: nothing changes
		await clickDialogButton('Cancel'); await sleep(1500);
		const after = await look();
		const dirAfter = fs.readdirSync(path.join(h.ws['RDR Small Four'], `${CODE}-0001`, 'attachments')).sort();
		await h.shot('sf-5b-remove-cancelled');
		const asked = dialog.some(t => t.includes('Remove "b.md" from this ticket?'));
		const pick = r => ({ shown: r.shown, files: r.files, removeButtonVisible: r.removeButtonVisible, notes: r.notes, recordings: r.recordings, chatName: r.chatName });
		const same = JSON.stringify(pick(before)) === JSON.stringify(pick(after)) && JSON.stringify(dirBefore) === JSON.stringify(dirAfter);
		return { right: asked && same, asked, dialog, dialogButtons: await dialogButtons(), before: pick(before), after: pick(after), dirBefore, dirAfter };
	});

	// --- 7. the cross: Remove takes b.md out of the ticket, book.pdf stays, notes and recordings stay ---
	await rec('removeFileConfirm', async () => {
		await clearDialog(); // a leftover dialog of the step before would block the click
		const before = await look();
		await page.locator(`.reader-widget .reader-file-select:visible`).first().selectOption('b.md'); await sleep(2500);
		await page.locator('.reader-widget .reader-file-remove:visible').first().click({ timeout: 8000 }); await sleep(1500);
		await clickDialogButton('Yes'); await sleep(3000);
		const after = await look();
		const dirAfter = fs.readdirSync(path.join(h.ws['RDR Small Four'], `${CODE}-0001`, 'attachments')).sort();
		await h.shot('sf-6-remove-confirmed');
		// the error the card showed when the file could not be removed, if any (item 6: a plain sentence first, then
		// the original error)
		const cardError = await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.notification-toast-container, .notifications-toasts, .notification-center')];
			return cards.flatMap(c => [...c.querySelectorAll('.notification-list-item-description, .notification-list-item-message')]).map(e => (e.textContent ?? '').trim()).filter(Boolean).slice(-4);
		});
		const gone = !after.files.includes('b.md') && after.files.includes('book.pdf') && after.shown === 'book.pdf' && !dirAfter.includes('b.md');
		const kept = after.recordings >= (before.recordings ?? 0) && after.notes >= (before.notes ?? 0);
		// the file the user imported from their own computer is not touched: the fixture source (the copy the app runs on
		// was made from it) still holds b.md next to book.pdf
		const sourceUntouched = fs.existsSync(path.join(WS, `${CODE}-0001`, 'attachments', 'b.md')) && fs.existsSync(path.join(WS, `${CODE}-0001`, 'attachments', 'book.pdf'));
		// item 3: the copy in the ticket is asked for the system trash (fileService.del with useTrash; Electron does it
		// with shell.trashItem). What the run shows: whether the trash took it (`trashed`: a `b.md` entry in the trash of
		// the test HOME or of this computer), or whether the plain-delete fallback had to step in (`trashFallback`). An
		// unreadable trash is left out of the answer, never an error; the fallback itself is not a failure of the card.
		const trashFallback = (h.consoleLines ?? []).filter(l => l.includes('to the trash, it is deleted instead'));
		const trash = [path.join(h.home, '.Trash'), path.join(process.env.HOME || '', '.Trash')]
			.map(d => { try { return { dir: d, entries: fs.readdirSync(d).filter(n => n.startsWith('b')).slice(0, 10) }; } catch { return { dir: d, entries: null }; } });
		// the copy really sits in a trash folder now (an entry `b.md` there)
		const trashed = trash.some(t => (t.entries ?? []).includes('b.md'));
		return { right: gone && kept && sourceUntouched, gone, kept, sourceUntouched, trashed, trashFallback, trash, cardError, before: { shown: before.shown, files: before.files, notes: before.notes, recordings: before.recordings }, after: { shown: after.shown, files: after.files, notes: after.notes, recordings: after.recordings }, dirAfter };
	});

	// --- 8. the conversation from before is still in the History of the Reader chat ---
	await rec('historyKeepsOldChat', async () => {
		await openCardAndWait(`${CODE}-0001`);
		const history = page.locator('.reader-chat-host .centered-chat-header-btn:has-text("History"):visible').first();
		await history.click({ timeout: 8000 }); await sleep(1200);
		const listed = await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-widget')].find(w => w.offsetParent);
			const box = card?.querySelector('.centered-chat-history-dropdown');
			return { open: !!box && box.offsetParent !== null, text: (box?.textContent ?? '').trim().slice(0, 300) };
		});
		await h.shot('sf-7-history');
		const right = listed.open && listed.text.includes('Previous Reader chat');
		await page.keyboard.press('Escape'); await sleep(400);
		return { right, ...listed };
	});

	// --- 9. the last file goes: the card is back to its empty look and the cross is hidden ---
	await rec('removeLastFile', async () => {
		await clearDialog();
		await openCardAndWait(`${CODE}-0001`);
		await page.locator('.reader-widget .reader-file-select:visible').first().selectOption('book.pdf'); await sleep(4000);
		await page.locator('.reader-widget .reader-file-remove:visible').first().click({ timeout: 8000 }); await sleep(1500);
		await clickDialogButton('Yes'); await sleep(3000);
		const after = await look();
		const dirAfter = fs.readdirSync(path.join(h.ws['RDR Small Four'], `${CODE}-0001`, 'attachments')).sort();
		await h.shot('sf-8-no-file-left');
		// the empty look: the dropdown holds the empty entry and nothing else, the cross is hidden and the attachments
		// folder holds no file (a recording folder of the card is not a file of the dropdown)
		const right = after.files.length === 1 && after.files[0] === '' && after.shown === '' && after.removeButtonVisible === false && dirAfter.filter(n => !n.startsWith('.')).length === 1 && dirAfter[0] === 'reader-audio';
		return { right, after: { files: after.files, shown: after.shown, removeButtonVisible: after.removeButtonVisible }, dirAfter };
	});

	// --- 10. the file cannot be removed: one plain sentence first, then the original error (item 6) ---
	// The third sample ticket has a read-only attachments folder, so the remove there cannot work.
	await rec('removeFileFails', async () => {
		await clearDialog();
		await openCardAndWait(`${CODE}-0003`);
		const before = await look();
		const dir = path.join(h.ws['RDR Small Four'], `${CODE}-0003`, 'attachments');
		const dirBefore = fs.readdirSync(dir).sort();
		await h.clearNotifications();
		await page.locator('.reader-widget .reader-file-remove:visible').first().click({ timeout: 8000 }); await sleep(1500);
		await clickDialogButton('Yes'); await sleep(5000);
		const after = await look();
		const dirAfter = fs.readdirSync(dir).sort();
		// the message of the card: the toasts the harness saw (they can vanish before the check reads them) and the ones
		// still on the screen
		const notes = (await h.notifications()).filter(t => t.trim());
		const toast = await page.evaluate(() => [...document.querySelectorAll('.notification-toast-container, .notifications-toasts, .notification-center')]
			.flatMap(c => [...c.querySelectorAll('.notification-list-item-description, .notification-list-item-message')])
			.map(e => (e.textContent ?? '').trim()).filter(Boolean));
		await h.shot('sf-9-remove-fails');
		const all = [...notes, ...toast];
		const plain = all.find(t => t.includes('Could not remove the file.')) ?? null;
		const original = all.filter(t => t.includes('Original error:'));
		// a plain sentence first and the original error after it; the file stays and the card does not change
		const right = !!plain && original.length > 0 && after.files.includes('c.txt') && after.shown === 'c.txt'
			&& after.removeButtonVisible === true && JSON.stringify(dirBefore) === JSON.stringify(dirAfter);
		const pick = r => ({ shown: r?.shown ?? null, files: r?.files ?? [], removeButtonVisible: r?.removeButtonVisible ?? null });
		return { right, plain, original, notes: notes.slice(-6), toast, before: pick(before), after: pick(after), dirBefore, dirAfter };
	});
} catch (e) {
	console.log('ERROR', String(e?.stack ?? e).slice(0, 800));
	fail = 1;
} finally {
	await h?.stop().catch(() => { });
	await fake.close().catch(() => { });
	// the read-only attachments folder of the third sample ticket would keep its file from being removed, so every
	// sample folder is writable again before the temp folders go
	for (const id of [`${CODE}-0001`, `${CODE}-0002`, `${CODE}-0003`]) {
		try { fs.chmodSync(path.join(WS, id, 'attachments'), 0o755); } catch { }
	}
	removeTempDirs([src]);
	try { fs.rmSync(testHome, { recursive: true, force: true }); } catch { }
	console.log(`${fail ? 'FAIL' : 'DONE'} facts: ${path.join(resultsDir, 'facts.json')}`);
	setTimeout(() => process.exit(fail), 300);
}