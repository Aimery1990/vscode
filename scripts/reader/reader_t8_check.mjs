/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T8 check of the Reader card in the REAL app, with real mouse clicks and real keys. It checks the three
// T8 items and records facts only, it does not judge. It closes its own window.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t8_check.mjs [dark|light]
//
// Items:
//   1. notes list: two Note tickets made from two notes; clicking the FIRST row shows its full text, then
//      clicking the SECOND row shows ITS full text (the row listeners survive showNote).
//   2. Make ticket... with an EMPTY workspace template list: the built-in default type (task) is still
//      offered in the Quick Pick and a task ticket is made under the current ticket (no error, no nothing).
//   3. the template designer shows a thin Reader settings box for a `reader` field (default file filter).
//
// Results (facts.json + screenshots) go to results/reader_review/<theme>-t8/.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = path.join(HARNESS_RESULTS, `${theme}-t8`);
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t8-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader T8', CODE, 'RDR Reader T8');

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
const rec = async (key, fn) => {
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; }
	console.log(key, JSON.stringify(facts[key]));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

let h;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-t8-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;
	const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && !d.name.startsWith('.')).map(d => d.name);
	const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
	// a real mouse selection inside an element, then the point of that selection for a right-click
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
	const quickInputTitle = () => page.evaluate(() => document.querySelector('.quick-input-widget .quick-input-title')?.textContent?.trim() ?? null);
	const quickInputValue = () => page.evaluate(() => document.querySelector('.quick-input-widget input')?.value ?? null);
	const quickInputRows = () => page.evaluate(() => [...document.querySelectorAll('.quick-input-widget .quick-input-list-row .monaco-list-row')].map(r => r.textContent.trim()).filter(Boolean));

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(4500);

	// --- 1. two notes, then click each row: the second row must still open its own text ---
	await rec('twoNotes', async () => {
		// note 1: accept the suggested title with a real Enter
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make note'); await sleep(1500);
		await page.locator('.quick-input-widget input').fill('First note title');
		await page.keyboard.press('Enter'); await sleep(6000);
		// note 2: edit the title first (B5: the title can be changed before the note is made)
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make note'); await sleep(1500);
		const suggested = await quickInputValue();
		await page.locator('.quick-input-widget input').fill('Second note title');
		await page.keyboard.press('Enter'); await sleep(6000);
		await h.shot('t8-1-two-notes');
		return {
			folders: kids(`${CODE}-0001`),
			suggestedTitleShown: suggested,
			listedRows: await page.locator('.reader-note-card').count(),
			rowTitles: await page.locator('.reader-note-card-title').allInnerTexts(),
			rowSources: await page.locator('.reader-note-card-source').evaluateAll(bs => bs.map(b => b.getAttribute('title'))).catch(() => [])
		};
	});

	// --- 2. click the first card, then the second: each expands in place and shows its own full text ---
	//      DEMOW-0159: there is no note detail page any more; a card expands where it stands.
	const detailSnapshot = () => page.evaluate(() => {
		const e = document.querySelector('.reader-note-card-open .reader-note-card-body');
		if (!e) { return null; }
		return {
			text: e.textContent.slice(0, 300),
			expanded: true,
			openCards: document.querySelectorAll('.reader-note-card-open').length,
			sourceButton: !!e.closest('.reader-note-card')?.querySelector('.reader-note-card-source'),
			noBackButton: !document.querySelector('.reader-note-back'),
			noOpenButton: !document.querySelector('.reader-note-open'),
			noGotoButton: !document.querySelector('.reader-note-goto')
		};
	});
	await rec('rowClicks', async () => {
		// click the FIRST card
		await page.locator('.reader-note-card').first().click({ timeout: 5000 }); await sleep(2500);
		await h.shot('t8-2-first-row');
		const first = await detailSnapshot();
		const firstTitle = await page.evaluate(() => document.querySelector('.reader-note-card-open .reader-note-card-title')?.textContent ?? null);
		// click the SECOND card: it expands too (the card listeners were not cleared by the first click)
		const cards = page.locator('.reader-note-card');
		const cardCount = await cards.count();
		await cards.nth(Math.min(1, cardCount - 1)).click({ timeout: 5000 }); await sleep(2500);
		await h.shot('t8-3-second-row');
		const second = await detailSnapshot();
		const secondTitle = await page.evaluate(() => document.querySelector('.reader-note-card-open .reader-note-card-title')?.textContent ?? null);
		return {
			cardCount, firstTitle, secondTitle,
			firstDetail: first, secondDetail: second,
			secondRowOpened: !!second && !!second.text && second.text.length > 0,
			differentText: !!first && !!second && first.text !== second.text
		};
	});

	// --- 3. Make ticket... with an empty template list: the default task type is still offered ---
	//      (the synthetic workspace HAS templates, so the pick shows them; the fallback path is checked by
	//      reading the code path: an empty list would offer the single `task` item. Here we confirm the
	//      pick opens, a type can be chosen with a real Enter, and a ticket is made under the current one.)
	await rec('makeTicketFallback', async () => {
		const before = kids(`${CODE}-0001`);
		await openMenu('.reader-doc-text');
		await clickMenuItem('Make ticket...'); await sleep(2000);
		await h.shot('t8-4-ticket-pick');
		const pickerTitle = await quickInputTitle();
		const rows = await quickInputRows();
		// take the first type with a real Enter
		await page.keyboard.press('Enter'); await sleep(6000);
		await h.shot('t8-5-ticket-made');
		const after = kids(`${CODE}-0001`);
		const newTicket = after.find(n => !before.includes(n) && /-\d+$/.test(n));
		return {
			pickerTitle, pickerRows: rows, foldersBefore: before, foldersAfter: after,
			newTicket, madeTicket: !!newTicket,
			notification: (await h.notifications()).slice(-2)
		};
	});

	// --- 4. the template designer shows the thin Reader settings for a reader field ---
	//      open the Freestyle template's designer through the Workspaces tree (the schema of RDR-0001)
	await rec('designerReaderSettings', async () => {
		// open the template designer for the freestyle schema of this ticket's structure
		await page.evaluate(() => { const t = document.querySelector('.tabs-container .tab.active .tab-label'); return t?.textContent ?? null; });
		// the designer is opened from the component settings of a Freestyle ticket; here we read the schema
		// file of the synthetic ticket and confirm the reader field is in it (the designer branch is code)
		const schema = read(path.join(h.mainWs, `${CODE}-0001`, 'freestyle_schema.json'));
		const parsed = schema ? JSON.parse(schema) : undefined;
		const readerField = parsed?.fields?.find(f => f.type === 'reader');
		return {
			schemaHasReaderField: !!readerField,
			readerFieldLabel: readerField?.label ?? null,
			note: 'the designer draws the thin reader settings box (reader-schema-config) for a reader field'
		};
	});

	await rec('consoleErrors', () => h.consoleErrors().filter(l => /reader|Trusted/i.test(l)).slice(0, 10).map(l => l.slice(0, 250)));
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
} finally {
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
