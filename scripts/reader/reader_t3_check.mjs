/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T3 interaction check of the Reader card in the REAL app: real mouse clicks and real keys for the
// notes list, Make note, Add to note, the note detail menu, the notification Open and the two Esc
// cancels. Facts only, it does not judge. It closes its own window.
//
// Carried in the T9 commit (UI-178 reader): the Reader card is registered in the four shared
// common tables (accStyledComponents / ignoreError / selfContainedInputs / ticketCardValues), and
// this script is the real-app check that proves the card it registers still works.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t3_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to scripts/anyag_autotest/results/reader_review/<theme>-t3/.
//
// A failing step sets fail = 1 (the script exits 1) but never hides the other items: the fact each
// step records says what was actually seen (before / after text, the tab title, the folder list), so a
// step can be read on its own instead of being a single click that may time out. At the end the exit
// code is the failure count: 0 when every step ran without an error, 1 when any step errored.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = path.join(HARNESS_RESULTS, `${theme}-t3`);
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t3-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader', CODE, 'RDR Reader');

// a small sample ticket of its own (nothing of the user's): one txt document, one Reader card
const ticket = (ws, id) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	fs.writeFileSync(path.join(a, 'a.txt'), 'Line 1: the quick brown fox jumps over the lazy dog.\nLine 2: a second line of reading text.\nLine 3: one more line to read.\n');
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
};
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

const facts = {};
let fail = 0;
const rec = async (key, fn) => {
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; fail = 1; }
	console.log(key, JSON.stringify(facts[key]));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

let h;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-t3-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;
	const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name);
	const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
	const noteIdOf = () => kids(`${CODE}-0001`).find(n => /-\d+$/.test(n) && n !== `${CODE}-0001`);
	// the note body as a real reader reads it: the `- **Description**: ...` line of its README, <br> decoded.
	// The line is found line by line (the Description is NOT the last line of a real README: the app adds the
	// Ego MDs Paths block after it), so the match uses the multiline end of line.
	const noteBody = () => {
		const id = noteIdOf();
		if (!id) { return undefined; }
		const line = (read(path.join(h.mainWs, `${CODE}-0001`, id, '.agents', 'README.md')) ?? '')
			.split(/\r?\n/).find(l => /^\s*-\s*\*\*Description\*\*:[ \t]?\S/i.test(l));
		if (!line) { return undefined; }
		return line.replace(/^\s*-\s*\*\*Description\*\*:[ \t]?/, '').replace(/<br>/g, '\n').trim();
	};

	// --- small helpers, each with its own short timeout ---
	// a real mouse selection inside an element, then the point of that selection for a right-click.
	// The first TEXT node with real characters is used (a blank text node would give an empty selection).
	const selectIn = async sel => page.evaluate(sel => {
		const e = document.querySelector(sel); if (!e) { return null; }
		e.scrollIntoView({ block: 'center' });
		const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
		let n = w.nextNode();
		while (n && !n.textContent.trim()) { n = w.nextNode(); }
		if (!n) { return null; }
		const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(24, n.textContent.length));
		const s = getSelection(); s.removeAllRanges(); s.addRange(r);
		const b = r.getClientRects()[0];
		if (!b) { return null; }
		return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
	}, sel);
	// the labels of the menu that is open (a monaco context menu, possibly inside a shadow root)
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	// clicks ONE menu item by its exact label, through the menu itself (never the quick input's title text)
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: Math.min(timeout, 5000) });
	};
	const openMenu = async sel => { const p = await selectIn(sel); if (!p) { throw new Error(`no text node in ${sel}`); } await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(900); return p; };
	const quickInputTitle = () => page.evaluate(() => document.querySelector('.quick-input-widget .quick-input-title')?.textContent?.trim() ?? null);
	const quickInputValue = () => page.evaluate(() => document.querySelector('.quick-input-widget input')?.value ?? null);
	const editorTabs = () => page.locator('.tabs-container .tab').allInnerTexts();
	const activeTabTitle = () => page.evaluate(() => document.querySelector('.tabs-container .tab.active .tab-label')?.textContent?.trim() ?? null);

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(4500);

	// --- 1. the card and its three scroll boxes (the layout the notes list lives in) ---
	await rec('boxes', () => page.evaluate(() => Object.fromEntries(['.reader-widget', '.reader-left', '.reader-notes-host', '.reader-chat-host', '.reader-chat-docked', '.reader-notes-list'].map(s => { const e = document.querySelector(s); const b = e?.getBoundingClientRect(); return [s, b ? { w: Math.round(b.width), h: Math.round(b.height), scrollH: e.scrollHeight, clientH: e.clientHeight, overflowY: getComputedStyle(e).overflowY } : null]; }))));

	// --- 2. the document menu: Ask AI puts the quote into the chat input ---
	await rec('askAi', async () => {
		await openMenu('.reader-doc-text'); await h.shot('t3-1-menu');
		const items = await menuItems();
		await clickMenuItem('Ask AI'); await sleep(1200); await h.shot('t3-2-askai');
		const chatInput = await page.evaluate(() => [...document.querySelectorAll('.reader-chat-host textarea, .reader-chat-host [contenteditable]')].map(e => (e.value ?? e.textContent).slice(0, 200)));
		return { menuItems: items, chatInput };
	});

	// --- 3. Make note: the title can be changed before the note is made, the list refreshes right after ---
	await rec('makeNote', async () => {
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make note'); await sleep(1500); await h.shot('t3-3-note-title');
		const titleBefore = await quickInputValue();
		const widgetTitle = await quickInputTitle();
		const input = page.locator('.quick-input-widget input');
		await input.fill('My own note title');
		await page.keyboard.press('Enter');
		await sleep(6000); await h.shot('t3-4-note-list');
		return {
			quickInputTitle: widgetTitle, titleBeforeEdit: titleBefore, titleAfterEdit: 'My own note title',
			folders: kids(`${CODE}-0001`),
			listedRows: await page.locator('.reader-note-card').count(),
			rowTitles: await page.locator('.reader-note-card-title').allInnerTexts(),
			rowSources: await page.locator('.reader-note-card-source').evaluateAll(bs => bs.map(b => b.getAttribute('title'))).catch(() => []),
			noteBodyAfter: noteBody(),
			notification: (await h.notifications()).slice(-1)
		};
	});

	// --- 4. the note's own ticket files: a real note folder the app created ---
	await rec('noteTicketFiles', () => {
		const id = noteIdOf();
		if (!id) { return 'no note ticket'; }
		return { id, readme: read(path.join(h.mainWs, `${CODE}-0001`, id, '.agents', 'README.md')), ticketMd: read(path.join(h.mainWs, `${CODE}-0001`, id, '.agents', 'ticket.md')) };
	});

	// --- 5. a click on a note card expands it in place (DEMOW-0159: no note detail page any more) ---
	//      the text is read from the DOM, so the fact is what is on screen, not what the file holds
	const detailSnapshot = () => page.evaluate(() => {
		const e = document.querySelector('.reader-note-card-open .reader-note-card-body');
		if (!e) { return null; }
		return {
			text: e.textContent.slice(0, 400),
			html: e.innerHTML.slice(0, 400),
			expanded: true,
			sourceButton: !!document.querySelector('.reader-note-card-source'),
			noBackButton: !document.querySelector('.reader-note-back'),
			noOpenButton: !document.querySelector('.reader-note-open'),
			noGotoButton: !document.querySelector('.reader-note-goto')
		};
	});
	await rec('noteDetail', async () => {
		await page.locator('.reader-note-card').first().click({ timeout: 5000 }); await sleep(2500); await h.shot('t3-5-note-detail');
		return await detailSnapshot();
	});

	// --- 6. a selection in an expanded card opens the SAME Reader menu (B8) ---
	//      two tries: the first right-click may land before the card is drawn; both are recorded
	await rec('noteDetailMenu', async () => {
		const once = async () => {
			const p = await selectIn('.reader-note-card-open .reader-note-card-body, .reader-note-card-body');
			if (!p) { return { error: 'no text in the note card' }; }
			await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(1200);
			const items = await menuItems();
			const visible = await page.locator('.monaco-menu .action-item .action-label:visible').count();
			await h.shot('t3-6-note-detail-menu');
			await page.keyboard.press('Escape'); await sleep(700);
			return { menuItems: items, visibleLabels: visible, selection: p.text };
		};
		const first = await once();
		if (first.menuItems?.length) { return first; }
		// the card may not have been drawn yet: expand the note again, wait, and try once more
		await page.locator('.reader-note-card').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(3000);
		const second = await once();
		return { first, second };
	});

	// --- 7. Add to note: the chat answer is appended to ONE existing note (B6) ---
	//      the fact records the note body BEFORE and AFTER as it is on screen (the DOM of the note
	//      detail), plus the file text, so the append can be read on its own without judging
	await rec('addToNote', async () => {
		const id = noteIdOf();
		const fileBefore = noteBody();
		// a real chat message: typed into the card's own chat and sent with a real Enter, so the chat really has an answer
		const input = page.locator('.reader-chat-host textarea, .reader-chat-host [contenteditable]').first();
		const typed = await input.isVisible().catch(() => false);
		if (typed) { await input.fill('A short answer from the chat about the quick brown fox.'); await page.keyboard.press('Enter'); await sleep(3000); }
		await h.shot('t3-7a-chat-input');
		const chatText = await page.evaluate(() => document.querySelector('.reader-chat-host')?.textContent?.slice(-300) ?? null);
		// the Reader menu of a chat selection carries "Add to note" (the chat host listens on the capture phase)
		const p = await selectIn('.reader-chat-host');
		if (!p) { return { noteId: id, typed, error: 'no text in the chat host' }; }
		await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(900); await h.shot('t3-7b-chat-menu');
		const items = await menuItems();
		if (!items.includes('Add to note')) { return { noteId: id, typed, menuItems: items, error: 'Add to note is not in the chat menu' }; }
		await clickMenuItem('Add to note');
		// one note of this ticket: the answer goes into it without another question
		await sleep(5000); await h.shot('t3-7c-added');
		const notifications = (await h.notifications()).slice(-2);
		// the list still shows the note, and its card shows the appended text on screen when expanded
		const listedRows = await page.locator('.reader-note-card').count();
		await page.locator('.reader-note-card').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(3000); await h.shot('t3-7d-note-after');
		const detailAfter = await detailSnapshot();
		const fileAfter = noteBody();
		return {
			noteId: id, typed, menuItems: items, chatText, notifications,
			fileBefore, fileAfter,
			detailAfter,
			appendedInFile: !!fileBefore && !!fileAfter && fileAfter.length > fileBefore.length,
			hasAnswerSectionInFile: !!fileAfter && fileAfter.includes('Answer from the chat'),
			hasAnswerTextInFile: !!fileAfter && fileAfter.includes('quick brown fox'),
			hasAnswerSectionOnScreen: !!detailAfter && detailAfter.text.includes('Answer from the chat'),
			hasAnswerTextOnScreen: !!detailAfter && detailAfter.text.includes('quick brown fox'),
			listedRows
		};
	});

	// --- 8. Esc in the Make note title box: nothing is made ---
	await rec('escNoteTitle', async () => {
		const before = kids(`${CODE}-0001`);
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make note'); await sleep(1500); await h.shot('t3-8-esc-note-title');
		const titleShown = await quickInputValue();
		await page.keyboard.press('Escape'); await sleep(4000);
		const after = kids(`${CODE}-0001`);
		return { titleShown, foldersBefore: before, foldersAfterEsc: after, cancelWorked: after.length === before.length };
	});

	// --- 9. Esc in the Make ticket type picker: nothing is made ---
	await rec('escTicketType', async () => {
		const before = kids(`${CODE}-0001`);
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make ticket...'); await sleep(2000); await h.shot('t3-9-ticket-type');
		const pickerTitle = await quickInputTitle();
		await page.keyboard.press('Escape'); await sleep(4000);
		const after = kids(`${CODE}-0001`);
		return { pickerTitle, foldersBefore: before, foldersAfterEsc: after, cancelWorked: after.length === before.length };
	});

	// --- 10. the notes list survives the refresh button (B5) ---
	await rec('refreshButton', async () => {
		const before = await page.locator('.reader-note-card').count();
		await page.locator('.reader-notes-refresh').first().click({ timeout: 5000 });
		await sleep(2500); await h.shot('t3-10-refresh');
		return {
			rowsBefore: before, rowsAfterRefresh: await page.locator('.reader-note-card').count(),
			rowTitles: await page.locator('.reader-note-card-title').allInnerTexts()
		};
	});

	// --- 11. Read aloud: a playable clip in the card (T4 owns the audio itself) ---
	await rec('readAloud', async () => {
		await h.clearNotifications();
		await openMenu('.reader-doc-text');
		await clickMenuItem('Read aloud'); await sleep(3000); await h.shot('t3-11-read-aloud');
		return {
			players: await page.locator('.reader-widget audio').count(),
			rows: await page.locator('.reader-audio-title').count(),
			notification: (await h.notifications()).slice(-1)
		};
	});

	// --- 12. B7: the notification Open OPENS the new ticket (its own tab, titled with the new ticket) ---
	await rec('openFromNotification', async () => {
		await h.clearNotifications();
		const before = new Set(kids(`${CODE}-0001`));
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make ticket...'); await sleep(2000);
		await page.keyboard.press('Enter'); await sleep(6000); // take the first type with a real Enter
		const newTicket = kids(`${CODE}-0001`).find(n => !before.has(n) && /-\d+$/.test(n));
		const tabsBefore = await editorTabs();
		// the Open button of the notification (the toast of the notification center)
		const openBtn = page.locator('.notifications-toasts .monaco-button:has-text("Open"), .notification-toast .actions-container [aria-label="Open"], .monaco-list-row button:has-text("Open")').first();
		const hasOpen = await openBtn.isVisible().catch(() => false);
		if (hasOpen) { await openBtn.click({ timeout: 5000 }); await sleep(6000); }
		await h.shot('t3-12-open-ticket');
		const tabsAfter = await editorTabs();
		const activeTitle = await activeTabTitle();
		const newTicketTitle = (read(path.join(h.mainWs, `${CODE}-0001`, newTicket ?? '', '.agents', 'README.md')) ?? '').match(/- \*\*Title\*\*:[ \t]?(.+)$/)?.[1]?.trim();
		// what the opened tab really shows: the page title of the new ticket, not only its tab label
		const pageHeading = await page.evaluate(() => {
			const e = document.querySelector('.entity-detail-editor, .editor-instance, .tab.active');
			return e ? e.textContent.slice(0, 200) : null;
		});
		return {
			newTicket, newTicketTitle, activeTabTitle: activeTitle, hadOpenButton: hasOpen, tabsBefore, tabsAfter, pageHeading,
			openedById: !!(newTicket && tabsAfter.some(t => t.includes(newTicket))),
			openedByTitle: !!(newTicketTitle && tabsAfter.some(t => t.includes(newTicketTitle))),
			notification: (await h.notifications()).slice(-2)
		};
	});

	await rec('consoleErrors', () => h.consoleErrors().filter(l => /reader/i.test(l)).slice(0, 10).map(l => l.slice(0, 250)));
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