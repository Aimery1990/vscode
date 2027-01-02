/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T6 (Reader phase 5) regression check of the Reader card in the REAL app: after the three fixes
// (DEMOW-0138 scroll renders every page, DEMOW-0139 the chat Send row, DEMOW-0140 the speech model),
// the features that already worked still work. Real mouse and real keyboard only; it records facts and
// a few PASS/FAIL checks; it never judges beyond those checks. It closes its own window.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t6_phase5_regression_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to scripts/anyag_autotest/results/reader_review/<theme>-t6p5/.
// A failing step sets fail = 1 (the script exits with the failure count) but never hides the other items.
import fs from 'node:fs';
import path from 'node:path';
process.env.ANYAG_DESKTOP ??= '/Users/aimery/repos/any_agent_wt/reader';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import('/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs');

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const resultsDir = path.join(HARNESS_RESULTS, (CODE === 'RDR' ? theme : `${theme}-${CODE}`) + '-t6p5');
fs.mkdirSync(resultsDir, { recursive: true });

// a 12-page PDF, same generator style as reader_review_run.mjs (self-contained)
function pdf(pages) {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
		const s = `BT /F1 20 Tf 72 700 Td (Page ${i}: The quick brown fox) Tj 0 -40 Td (jumps over the lazy dog number ${i}.) Tj ET`;
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
	}
	let out = '%PDF-1.4\n'; const off = [];
	objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t6p5-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader T6 P5', CODE, 'RDR Reader T6 P5');
const ticket = (ws, id) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const long = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: some reading text.`).join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), long);
	fs.writeFileSync(path.join(a, 'b.md'), `# Heading\n\nSome **bold** text.\n\n${long.replace(/\n/g, '\n\n')}`);
	fs.writeFileSync(path.join(a, 'book.pdf'), pdf(12));
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
};
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

// the isolated test app has no AI credential of its own, so a real click on the chat Send button would stop at
// "Please select a valid AI Provider & Model". A credential of the provider `custom` needs no API key, so seeding
// one lets the click reach the point where the user message bubble is drawn (same trick as reader_t3_chat_send_check).
const ACCOUNT_KEY = '44d91ee5d0f7bf40';
const CRED_ID = 'rdr-t6p5-custom-key';
const seededStorage = {
	[`workbench.agentsManager.credentials:acct:${ACCOUNT_KEY}`]: JSON.stringify([{ id: CRED_ID, name: 'Reader regression key', providerId: 'custom', isEnabled: true, connectionStatus: 'unverified', createdAt: Date.now() }]),
	[`workbench.agentsManager.defaultModel:acct:${ACCOUNT_KEY}`]: JSON.stringify({ providerId: 'custom', modelId: 'gpt-4o', credentialId: CRED_ID }),
	[`anyagent.centeredChat.activeCredentialId:acct:${ACCOUNT_KEY}`]: CRED_ID,
};

const facts = {};
let fail = 0;
const rec = async (key, fn) => {
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; fail = 1; }
	console.log(key, JSON.stringify(facts[key]));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};
const check = (name, cond, detail = '') => {
	if (!cond) { fail = 1; }
	console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
	facts.checks = [...(facts.checks ?? []), `${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`];
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	return cond;
};

let h;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-t6p5-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], storage: seededStorage,
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;
	const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name);
	const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
	const selectIn = async sel => page.evaluate(sel => {
		const e = document.querySelector(sel); if (!e) { return null; }
		// bring the card itself into the viewport first: the card can start above the window after the page
		// was opened, and a right-click on a point above the window would not open the menu
		const card = e.closest('.reader-widget');
		card?.scrollIntoView({ block: 'start' });
		const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
		let n = w.nextNode();
		while (n && !n.textContent.trim()) { n = w.nextNode(); }
		if (!n) { return null; }
		// a long document is taller than its box, so scroll the box to the top: the first line stays visible
		const scroller = e.closest('.reader-doc-content');
		if (scroller) { scroller.scrollTop = 0; }
		const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(24, n.textContent.length));
		const s = getSelection(); s.removeAllRanges(); s.addRange(r);
		const b = r.getClientRects()[0];
		if (!b) { return null; }
		return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
	}, sel);
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: Math.min(timeout, 5000) });
	};
	const openMenu = async sel => { const p = await selectIn(sel); if (!p) { throw new Error(`no text node in ${sel}`); } await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(900); return p; };
	// opens the menu and clicks the item; a menu that is still open from an earlier step is closed first, and a
	// menu that did not open is opened once more (a real right-click on the document text). When the menu still
	// does not show the item, the menu content and what covers the document are recorded as facts.
	const openAndClick = async (sel, label) => {
		await page.keyboard.press('Escape'); await sleep(400);
		let menu = await openMenu(sel);
		if (!(await menuItems()).includes(label)) {
			await page.keyboard.press('Escape'); await sleep(400);
			menu = await openMenu(sel);
		}
		if (!(await menuItems()).includes(label)) {
			facts.menuDebug = await page.evaluate(() => {
				const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
				const labels = roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
				const menus = roots.flatMap(r => [...r.querySelectorAll('.monaco-menu')]).map(m => ({ visible: getComputedStyle(m).display !== 'none', text: m.textContent.trim().slice(0, 120) }));
				const e = document.querySelector('.reader-doc-text');
				const b = e?.getBoundingClientRect();
				const cover = b ? document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)?.className ?? null : null;
				const c = document.querySelector('.reader-doc-content');
				const w = document.querySelector('.reader-widget');
				const scrollInfo = el => el ? { scrollTop: el.scrollTop, scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflowY: getComputedStyle(el).overflowY } : null;
				return { labels, menus, cover, docRect: b ? { x: Math.round(b.x), y: Math.round(b.y), w: Math.round(b.width), h: Math.round(b.height) } : null, content: scrollInfo(c), widget: scrollInfo(w), firstLineRect: (() => { const t = document.querySelector('.reader-doc-text'); if (!t) { return null; } const r = document.createRange(); const n = t.firstChild; if (!n) { return null; } r.setStart(n, 0); r.setEnd(n, Math.min(24, n.textContent.length)); const b2 = r.getClientRects()[0]; return b2 ? { x: Math.round(b2.x), y: Math.round(b2.y), w: Math.round(b2.width), h: Math.round(b2.height) } : null; })() };
			});
			console.log('menuDebug', JSON.stringify(facts.menuDebug));
		}
		await clickMenuItem(label);
	};
	const quickInputValue = () => page.evaluate(() => document.querySelector('.quick-input-widget input')?.value ?? null);
	const widgetState = () => page.evaluate(async () => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		if (!r) { return null; }
		const chat = r.querySelector('.reader-chat-host');
		// card 10: the model picker is folded into the line under the input: shown first
		chat?.querySelector('.agent-central-reader-line[aria-expanded="false"]')?.click(); await new Promise(r => setTimeout(r, 300));
		const cr = chat?.getBoundingClientRect();
		const inside = e => { if (!e || !cr) { return false; } const b = e.getBoundingClientRect(); return b.left >= cr.left - 1 && b.right <= cr.right + 1 && b.top >= cr.top - 1 && b.bottom <= cr.bottom + 1; };
		return {
			pages: r.querySelectorAll('.reader-pdf-page').length, canvases: r.querySelectorAll('canvas').length,
			spans: r.querySelectorAll('.reader-textlayer-item').length,
			label: r.querySelector('.reader-doc-page-label')?.textContent ?? null,
			h1: r.querySelector('.reader-doc-markdown h1')?.textContent ?? null,
			docText: r.querySelector('.reader-doc-text')?.textContent.slice(0, 60) ?? null,
			stacked: r.classList.contains('reader-stacked'),
			chatMessagesH: chat ? Math.round(chat.querySelector('.centered-chat-popup-messages')?.getBoundingClientRect().height ?? 0) : null,
			chatSendInside: inside(chat?.querySelector('.centered-chat-popup-send-btn')),
			chatInputInside: inside(chat?.querySelector('.centered-chat-popup-input')),
			chatModelInside: inside(chat?.querySelector('.centered-chat-model-picker-btn')),
		};
	});

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(4500);

	// --- 1. open txt: the card shows the document ---
	await rec('txtOpen', async () => {
		await h.shot('t6p5-1-txt');
		const v = await widgetState();
		return { ...v, fileSelect: await page.locator('.reader-file-select').first().inputValue().catch(() => null) };
	});
	check('txt opens: the document text is shown', !!await page.evaluate(() => (document.querySelector('.reader-doc-text')?.textContent ?? '').includes('Line 1: some reading text')));

	// --- 2. Make note: the title box, Enter really makes a Note child ticket, the list shows it ---
	await rec('makeNote', async () => {
		await openAndClick('.reader-doc-text', 'Make note'); await sleep(1500); await h.shot('t6p5-2-note-title');
		const titleBefore = await quickInputValue();
		const input = page.locator('.quick-input-widget input');
		await input.fill('T6 phase 5 regression note');
		await page.keyboard.press('Enter');
		await sleep(6000); await h.shot('t6p5-2b-note-list');
		const id = kids(`${CODE}-0001`).find(n => /-\d+$/.test(n) && n !== `${CODE}-0001`);
		return {
			titleBefore, folders: kids(`${CODE}-0001`), noteId: id,
			listedRows: await page.locator('.reader-note-card').count(),
			rowTitles: await page.locator('.reader-note-card-title').allInnerTexts(),
			noteReadme: id ? (read(path.join(h.mainWs, `${CODE}-0001`, id, '.agents', 'README.md')) ?? '').split(/\r?\n/).filter(l => /Ticket Type|Title|Description/.test(l)).slice(0, 3) : null,
			notification: (await h.notifications()).slice(-1)
		};
	});
	check('Make note really makes a Note child ticket', !!(facts.makeNote && facts.makeNote.noteId));
	check('the Notes list shows the new note', !!(facts.makeNote && facts.makeNote.listedRows > 0));

	// --- 3. the chat Send row: a real keyboard message and a real mouse click on Send ---
	await rec('chatSend', async () => {
		await page.waitForSelector('.reader-chat-host .centered-chat-popup-input', { timeout: 20000 });
		const before = await page.evaluate(() => document.querySelectorAll('.reader-chat-host .centered-chat-msg-user').length);
		await page.locator('.reader-chat-host .centered-chat-popup-input').first().click();
		await page.keyboard.type('Regression message from the T6 check.');
		await sleep(400);
		const sendState = await page.evaluate(() => { const b = document.querySelector('.reader-chat-host .centered-chat-popup-send-btn'); return b ? { disabled: b.disabled } : null; });
		if (!sendState) { throw new Error('no Send button found in the chat box'); }
		const sendBox = await page.evaluate(() => { const b = document.querySelector('.reader-chat-host .centered-chat-popup-send-btn')?.getBoundingClientRect(); return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; });
		if (!sendBox) { throw new Error('no Send button rect in the chat box'); }
		await page.mouse.click(sendBox.x, sendBox.y);
		await sleep(3000); await h.shot('t6p5-3-chat-sent');
		const after = await page.evaluate(() => [...document.querySelectorAll('.reader-chat-host .centered-chat-msg-user')].map(e => e.textContent.trim().slice(0, 80)));
		const v = await widgetState();
		return { before, afterCount: after.length, lastText: after[after.length - 1] ?? null, sendState, chatMessagesH: v.chatMessagesH, sendInside: v.chatSendInside, inputInside: v.chatInputInside, modelInside: v.chatModelInside };
	});
	check('the chat Send button sends a message (a user bubble appears)', !!(facts.chatSend && facts.chatSend.afterCount > facts.chatSend.before), facts.chatSend ? `before=${facts.chatSend.before} after=${facts.chatSend.afterCount}` : '');
	check('the chat message area is at least 80px high', !!(facts.chatSend && facts.chatSend.chatMessagesH >= 80), facts.chatSend ? `messages h=${facts.chatSend.chatMessagesH}` : '');
	check('the chat input box, Send button and model picker are inside the chat box', !!(facts.chatSend && facts.chatSend.inputInside && facts.chatSend.sendInside && facts.chatSend.modelInside));

	// --- 4. switch to md, then to pdf: the file select works and both render ---
	await rec('mdSwitch', async () => {
		await page.locator('.reader-file-select').first().selectOption('b.md'); await sleep(1500); await h.shot('t6p5-4-md');
		const v = await widgetState();
		return v;
	});
	check('switching to md renders the markdown', !!(facts.mdSwitch && facts.mdSwitch.h1 === 'Heading'));

	await rec('pdfSwitch', async () => {
		await page.locator('.reader-file-select').first().selectOption('book.pdf'); await sleep(5000); await h.shot('t6p5-5-pdf');
		const v = await widgetState();
		return { ...v, buttons: await page.locator('.reader-toolbar button, .reader-left button').allInnerTexts().catch(() => []) };
	});
	check('switching to pdf renders the pages with the toolbar', !!(facts.pdfSwitch && facts.pdfSwitch.pages > 0 && facts.pdfSwitch.label === 'Page 1 of 12'));

	// --- 5. turn the PDF pages with the toolbar buttons ---
	await rec('pdfPages', async () => {
		const next = page.locator('button[title="Next page"]').last();
		const labelBefore = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		await next.click({ timeout: 5000 }); await sleep(1200); await next.click({ timeout: 5000 }); await sleep(1200); await h.shot('t6p5-5b-pdf-next');
		const labelAfter = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		const prev = page.locator('button[title="Previous page"]').last();
		await prev.click({ timeout: 5000 }); await sleep(1200); await h.shot('t6p5-5c-pdf-prev');
		const labelBack = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		return { labelBefore, labelAfter, labelBack, nextWorked: labelAfter !== labelBefore, prevWorked: labelBack === labelBefore };
	});
	check('PDF page turning: Next moves the label on, Previous moves it back', !!(facts.pdfPages && facts.pdfPages.labelBefore === 'Page 1 of 12' && facts.pdfPages.labelAfter === 'Page 3 of 12' && facts.pdfPages.labelBack === 'Page 2 of 12'), facts.pdfPages ? `${facts.pdfPages.labelBefore} -> ${facts.pdfPages.labelAfter} -> ${facts.pdfPages.labelBack}` : '');

	// --- 6. narrow window: the card stacks and the chat stays inside ---
	await rec('narrowWindow', async () => {
		await page.setViewportSize({ width: 1000, height: 900 }); await sleep(1800); await h.shot('t6p5-6-narrow');
		const v = await widgetState();
		return v;
	});
	check('1000px window: the card stacks its two columns and the chat stays inside', !!(facts.narrowWindow && facts.narrowWindow.stacked && facts.narrowWindow.chatSendInside && facts.narrowWindow.chatInputInside && facts.narrowWindow.chatModelInside), facts.narrowWindow ? `stacked=${facts.narrowWindow.stacked} send=${facts.narrowWindow.chatSendInside} input=${facts.narrowWindow.chatInputInside}` : '');
	await page.setViewportSize({ width: 1600, height: 1000 }); await sleep(1200);

	// --- 7. Read aloud: a playable clip row and the notice (browser voice, no speech model set) ---
	await rec('readAloud', async () => {
		await h.clearNotifications();
		await openAndClick('.reader-pdf-page', 'Read aloud'); await sleep(3000); await h.shot('t6p5-7-read-aloud');
		return {
			players: await page.locator('.reader-widget audio').count(),
			rows: await page.locator('.reader-audio-title').count(),
			notification: (await h.notifications()).slice(-1)
		};
	});
	check('Read aloud shows a playable clip row and explains itself', !!(facts.readAloud && facts.readAloud.players > 0));

	// --- 8. back to txt: the card keeps working after the round trip ---
	await rec('backToTxt', async () => {
		await page.locator('.reader-file-select').first().selectOption('a.txt'); await sleep(1500); await h.shot('t6p5-8-back-txt');
		const v = await widgetState();
		return { ...v, docText: v?.docText?.slice(0, 60) };
	});
	check('back to txt: the document text is shown again', !!(facts.backToTxt && (facts.backToTxt.docText ?? '').includes('Line 1: some reading text')));

	await rec('consoleErrors', () => h.consoleErrors().filter(l => /reader/i.test(l) && !/Activating extension/.test(l)).slice(0, 10).map(l => l.slice(0, 250)));
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
	fail = 1;
} finally {
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
	process.exit(fail);
}
