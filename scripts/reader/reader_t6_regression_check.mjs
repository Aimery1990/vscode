/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T6 regression check of the Reader card in the REAL app: the original features still work after the
// five fixes (DEMOW-0133..0137). Real mouse and real keyboard only; facts only, it does not judge.
// It closes its own window.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t6_regression_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to scripts/anyag_autotest/results/reader_review/<theme>-t6/.
//
// A failing step sets fail = 1 (the script exits 1) but never hides the other items. At the end the
// exit code is the failure count: 0 when every step ran without an error, 1 when any step errored.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = path.join(HARNESS_RESULTS, `${theme}-t6`);
fs.mkdirSync(resultsDir, { recursive: true });

// a 12-page PDF of the same shape the other checks use (Helvetica, one page per number)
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

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t6-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader T6', CODE, 'RDR Reader');

// a small sample ticket of its own (nothing of the user's): txt + md documents, one Reader card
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
		name: `rdr-t6-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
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
	const quickInputValue = () => page.evaluate(() => document.querySelector('.quick-input-widget input')?.value ?? null);
	const visibleWidget = () => page.evaluate(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		if (!r) { return null; }
		return { pages: r.querySelectorAll('.reader-pdf-page').length, canvases: r.querySelectorAll('canvas').length, spans: r.querySelectorAll('.reader-textlayer-item').length, label: r.querySelector('.reader-doc-page-label')?.textContent, h1: r.querySelector('.reader-doc-markdown h1')?.textContent ?? null, docText: r.querySelector('.reader-doc-text')?.textContent.slice(0, 120) ?? null, stacked: r.classList.contains('reader-stacked') };
	});

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(4500);

	// --- 1. open txt: the card shows the document ---
	await rec('txtOpen', async () => {
		await h.shot('t6-1-txt');
		const v = await visibleWidget();
		return { ...v, fileSelect: await page.locator('.reader-file-select').first().inputValue().catch(() => null) };
	});

	// --- 2. scroll txt (page turning for a long txt is scrolling; the doc box scrolls) ---
	await rec('txtScroll', async () => {
		const before = await page.evaluate(() => { const e = document.querySelector('.reader-doc-content'); e.scrollTop = 0; return e.scrollTop; });
		await page.evaluate(() => { const e = document.querySelector('.reader-doc-content'); e.scrollTop = 800; });
		await sleep(600); await h.shot('t6-2-txt-scrolled');
		const after = await page.evaluate(() => document.querySelector('.reader-doc-content').scrollTop);
		const line = await page.evaluate(() => document.querySelector('.reader-doc-text')?.textContent.slice(0, 60) ?? null);
		return { scrollTopBefore: before, scrollTopAfter: after, scrolled: after > before, firstLineVisible: line };
	});

	// --- 3. switch to md: the file select works and the markdown renders ---
	await rec('mdSwitch', async () => {
		await page.locator('.reader-file-select').first().selectOption('b.md'); await sleep(1500); await h.shot('t6-3-md');
		const v = await visibleWidget();
		return { ...v, h1: v?.h1 };
	});

	// --- 4. switch to pdf: pages render, label and buttons are there ---
	await rec('pdfSwitch', async () => {
		await page.locator('.reader-file-select').first().selectOption('book.pdf'); await sleep(5000); await h.shot('t6-4-pdf');
		const v = await visibleWidget();
		return { ...v, buttons: await page.locator('.reader-toolbar button, .reader-left button').allInnerTexts().catch(() => []) };
	});

	// --- 5. turn the PDF pages with the toolbar buttons (icon buttons carry their name in the title) ---
	await rec('pdfPages', async () => {
		const next = page.locator('button[title="Next page"]').last();
		const labelBefore = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		await next.click({ timeout: 5000 }); await sleep(1200); await next.click({ timeout: 5000 }); await sleep(1200); await h.shot('t6-5-pdf-next');
		const labelAfter = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		const prev = page.locator('button[title="Previous page"]').last();
		await prev.click({ timeout: 5000 }); await sleep(1200); await h.shot('t6-5b-pdf-prev');
		const labelBack = await page.evaluate(() => document.querySelector('.reader-doc-page-label')?.textContent ?? null);
		return { labelBefore, labelAfter, labelBack, nextWorked: labelAfter !== labelBefore, prevWorked: labelBack === labelBefore };
	});

	// --- 6. Ask AI: the quote goes into the card chat (on the PDF page, whose menu works without a selection) ---
	await rec('askAi', async () => {
		await openMenu('.reader-pdf-page'); await h.shot('t6-6-menu');
		const items = await menuItems();
		await clickMenuItem('Ask AI'); await sleep(1500); await h.shot('t6-6b-askai');
		const chatInput = await page.evaluate(() => [...document.querySelectorAll('.reader-chat-host textarea, .reader-chat-host [contenteditable]')].map(e => (e.value ?? e.textContent).slice(0, 200)));
		return { menuItems: items, chatInput };
	});

	// --- 7. Make note: the title box, Enter makes a real Note child ticket, the list shows it ---
	await rec('makeNote', async () => {
		await openMenu('.reader-pdf-page');
		await clickMenuItem('Make note'); await sleep(1500); await h.shot('t6-7-note-title');
		const titleBefore = await quickInputValue();
		const input = page.locator('.quick-input-widget input');
		await input.fill('T6 regression note');
		await page.keyboard.press('Enter');
		await sleep(6000); await h.shot('t6-7b-note-list');
		const id = kids(`${CODE}-0001`).find(n => /-\d+$/.test(n) && n !== `${CODE}-0001`);
		return {
			titleBefore, folders: kids(`${CODE}-0001`), noteId: id,
			listedRows: await page.locator('.reader-note-card').count(),
			rowTitles: await page.locator('.reader-note-card-title').allInnerTexts(),
			noteReadme: id ? (read(path.join(h.mainWs, `${CODE}-0001`, id, '.agents', 'README.md')) ?? '').split(/\r?\n/).filter(l => /Ticket Type|Title|Description/.test(l)).slice(0, 3) : null,
			notification: (await h.notifications()).slice(-1)
		};
	});

	// --- 8. Read aloud: a playable clip row appears (the browser voice fallback) ---
	await rec('readAloud', async () => {
		await h.clearNotifications();
		await openMenu('.reader-pdf-page');
		await clickMenuItem('Read aloud'); await sleep(3000); await h.shot('t6-8-read-aloud');
		return {
			players: await page.locator('.reader-widget audio').count(),
			rows: await page.locator('.reader-audio-title').count(),
			notification: (await h.notifications()).slice(-1)
		};
	});

	// --- 9. the card still works after the round trip back to txt (switching files keeps the card alive) ---
	await rec('backToTxt', async () => {
		await page.locator('.reader-file-select').first().selectOption('a.txt'); await sleep(1500); await h.shot('t6-9-back-txt');
		const v = await visibleWidget();
		return { ...v, docText: v?.docText?.slice(0, 60) };
	});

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