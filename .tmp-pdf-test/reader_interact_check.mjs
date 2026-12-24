/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Interactive Reader check (reader branch): drives the PDF toolbar buttons, scrolls to a middle
// page, selects text in the PDF text layer and opens a pre-made Note child ticket, taking a
// screenshot and reading the state back after each step. Covers the page-turn / zoom / scroll /
// selection-alignment / note-open items that the static facts do not show.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_interact_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const DESKTOP = process.env.ANYAG_DESKTOP || '/Users/aimery/repos/any_agent_wt/reader';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'INT';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-int-')));
const WS = makeSyntheticWorkspace(src, 'INT Reader', CODE, 'INT Reader');

// a 6-page PDF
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

const ticketDir = path.join(WS, `${CODE}-0001`, '.agents');
fs.mkdirSync(path.join(WS, `${CODE}-0001`, 'attachments'), { recursive: true });
fs.writeFileSync(path.join(WS, `${CODE}-0001`, 'attachments', 'book.pdf'), pdf(6));
fs.mkdirSync(ticketDir, { recursive: true });
fs.writeFileSync(path.join(ticketDir, 'ticket.md'), [`# ${CODE}-0001`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${CODE}-0001`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', '  - **Reader 1**: {"fileName":"book.pdf"}', '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
fs.writeFileSync(path.join(ticketDir, 'README.md'), `# ${CODE}-0001\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${CODE}-0001\n- **Ticket Type**: freestyle\n- **Title**: Reader book.pdf\n- **Description**: fixture\n`);
fs.writeFileSync(path.join(ticketDir, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));

// a pre-made Note child ticket (so the notes list has an entry to open without a quick input)
const noteDir = path.join(WS, `${CODE}-0001`, `${CODE}-0002`, '.agents');
fs.mkdirSync(noteDir, { recursive: true });
fs.writeFileSync(path.join(noteDir, 'ticket.md'), [`# ${CODE}-0002`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${CODE}-0002`, `- **Ticket Path**: ${CODE}-0001/${CODE}-0002`, '- **Ticket Type**: note', '- **Title**: A prepared reading note', '- **Description**: > The quick brown fox jumps over the lazy dog. (Source: book.pdf, page 2)', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '- **Status**: Todo', '- **Priority**: Medium', ''].join('\n'));
fs.writeFileSync(path.join(noteDir, 'README.md'), `# ${CODE}-0002\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${CODE}-0002\n- **Ticket Type**: note\n- **Title**: A prepared reading note\n- **Description**: > The quick brown fox jumps over the lazy dog. (Source: book.pdf, page 2)\n`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 3 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_interact', theme);
fs.mkdirSync(resultsDir, { recursive: true });
let h;
const steps = {};
try {
	h = await AnyAgentHarness.start({ name: `reader-interact-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1500); } } };
	const state = () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		return {
			label: r?.querySelector('.reader-doc-page-label')?.textContent ?? '',
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			canvases: r?.querySelectorAll('canvas').length ?? 0,
			noteRows: r?.querySelectorAll('.reader-note-row').length ?? 0,
			audioPlayers: r?.querySelectorAll('audio').length ?? 0
		};
	});

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(14000); // the card mounts, the PDF loads and the first pages render
	steps.initial = await state();
	await h.shot('1-initial').catch(() => { });

	// item 7: click Next page a few times, the label must advance
	await page.locator('.reader-pdf-next').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(1200);
	await page.locator('.reader-pdf-next').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(1200);
	steps.afterNext = await state();
	await h.shot('2-after-next').catch(() => { });

	// item 7: click Zoom in, then scroll to a middle page; the label must follow the scroll
	await page.locator('.reader-pdf-zoom-in').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(1500);
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const content = roots.at(-1)?.querySelector('.reader-doc-content');
		if (content) { content.scrollTop = content.scrollHeight * 0.55; }
	});
	await sleep(2500);
	steps.afterZoomScroll = await state();
	await h.shot('3-after-zoom-scroll').catch(() => { });

	// item 8: select text in the PDF text layer and read it back (alignment: the selected words are the page words)
	steps.selection = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const layer = r?.querySelector('.reader-pdf-textlayer');
		const span = layer?.querySelector('span');
		if (!span) { return { selectedText: '', spanText: '' }; }
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		return { selectedText: sel.toString().trim(), spanText: (span.textContent || '').trim() };
	});
	await h.shot('4-selection').catch(() => { });

	// B4 / C2: Read aloud - select a rendered PDF text span, then fire a contextmenu on its page host
	// with that selection still in place (the code库 standard test move: a real Playwright right click
	// clears the selection, so we dispatch the event the widget listens for instead). With no speech
	// model the card falls back to the browser voice: a playable row with the text appears.
	steps.readAloudSelect = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const span = r?.querySelector('.reader-pdf-textlayer span');
		const pageHost = span?.closest('.reader-pdf-page');
		if (!span || !pageHost) { return { error: 'no span / page host' }; }
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		const rect = span.getBoundingClientRect();
		pageHost.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 12, clientY: rect.top + 12 }));
		return { selected: sel.toString().trim(), isCollapsed: sel.isCollapsed };
	});
	await sleep(1200);
	// diagnostic: what menu markup is on screen, and how many Reader actions are in it
	steps.menuDiag = await evalRetry(() => {
		const menus = [...document.querySelectorAll('.monaco-menu, .context-view, .monaco-menu-container')];
		const labels = [...document.querySelectorAll('.action-label')].map(a => (a.getAttribute('title') || a.textContent || '').trim()).filter(Boolean);
		const sel = window.getSelection();
		return {
			menuCount: menus.length,
			readerActions: labels.filter(t => /Read aloud|Make note|Ask AI|Make ticket/i.test(t)),
			allLabels: labels.slice(0, 20),
			selectionStill: sel ? sel.toString().trim().slice(0, 40) : ''
		};
	});
	await h.shot('6a-menu-open').catch(() => { });
	// press the "Read aloud" action in the context menu that just opened (try both menu markup shapes)
	await page.locator('.action-label[title*="Read aloud"], .monaco-menu .action-label:has-text("Read aloud")').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(2500);
	steps.readAloudAfter = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const clips = [...(r?.querySelectorAll('.reader-audio-clip') ?? [])];
		return {
			clipCount: clips.length,
			playButtons: clips.filter(c => c.querySelector('.reader-audio-play')).length,
			clipText: (clips[0]?.querySelector('.reader-audio-text')?.textContent || '').slice(0, 80),
			browserVoiceStatus: (clips[0]?.querySelector('.reader-audio-status')?.textContent || '').slice(0, 80)
		};
	});
	await h.shot('6-read-aloud').catch(() => { });

	// B5 / C2: Make note - select a rendered PDF text span and fire a contextmenu on its page host
	// with that selection (the notes list must show the new note right after).
	steps.makeNoteSelect = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const span = r?.querySelector('.reader-pdf-textlayer span');
		const pageHost = span?.closest('.reader-pdf-page');
		if (!span || !pageHost) { return { error: 'no span / page host' }; }
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		const rect = span.getBoundingClientRect();
		pageHost.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: rect.left + 12, clientY: rect.top + 12 }));
		return { selected: sel.toString().trim() };
	});
	await sleep(900);
	await page.locator('.action-label[title*="Make note"], .monaco-menu .action-label:has-text("Make note")').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(900);
	// the title quick input is open: keep the suggested title and press Enter
	await page.keyboard.press('Enter').catch(() => { });
	await sleep(3000);
	steps.makeNoteAfter = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const rows = [...(r?.querySelectorAll('.reader-note-row') ?? [])];
		return { noteRows: rows.length, rowTitles: rows.map(x => (x.textContent || '').slice(0, 40)) };
	});
	await h.shot('7-make-note').catch(() => { });

	// note-open screenshot: open the prepared note in the notes list
	await page.locator('.reader-note-row').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(2000);
	steps.noteOpened = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const detail = r?.querySelector('.reader-notes-detail');
		return { detailVisible: !!detail && getComputedStyle(detail).display !== 'none', detailText: (detail?.textContent || '').slice(0, 160), gotoBtn: !!r?.querySelector('.reader-note-goto') };
	});
	await h.shot('5-note-opened').catch(() => { });

	const consoleLines = h.consoleLines.map(String).filter(l => /Reader|pdfjs|Trusted|scale-factor/i.test(l)).slice(0, 8).map(l => l.slice(0, 250));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ steps, console: consoleLines }, null, 2));
	console.log('INTERACT_FACTS:', JSON.stringify(steps));
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
}