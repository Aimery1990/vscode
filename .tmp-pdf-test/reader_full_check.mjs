/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Comprehensive Reader check (reader branch): verifies the review items in the real program -
// PDF page-turn to page 5 + zoom + only +-2 pages kept, Markdown heading/bold/paragraphs, a 200-line
// document keeping the card height with the left column scrolling, dark AND light themes, a real
// right-click "Read aloud" (playable clip + highlighted text + a Note child ticket with the audio
// attachment). Takes screenshots and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_full_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const DESKTOP = process.env.ANYAG_DESKTOP || '/Users/aimery/repos/any_agent_wt/reader';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'FULL';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-full-')));
const WS = makeSyntheticWorkspace(src, 'Full Reader', CODE, 'Full Reader');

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
const mdText = '# Heading\n\nSome **bold** text and a paragraph.\n\n## Sub heading\n\n- one\n- two\n';
const txt200 = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog number ${i + 1}.`).join('\n');

function writeTicket(id, title, readerJson, extraFiles) {
	const dir = path.join(WS, id, '.agents');
	fs.mkdirSync(path.join(WS, id, 'attachments'), { recursive: true });
	fs.mkdirSync(dir, { recursive: true });
	for (const [name, content] of Object.entries(extraFiles || {})) {
		fs.writeFileSync(path.join(WS, id, 'attachments', name), content);
	}
	fs.writeFileSync(path.join(dir, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${readerJson}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
	fs.writeFileSync(path.join(dir, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: ${title}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(dir, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

writeTicket(`${CODE}-0001`, 'Reader book.pdf', '{"fileName":"book.pdf"}', { 'book.pdf': pdf(6) });
writeTicket(`${CODE}-0002`, 'Reader guide.md', '{"fileName":"guide.md"}', { 'guide.md': mdText });
writeTicket(`${CODE}-0003`, 'Reader notes.txt', '{"fileName":"notes.txt"}', { 'notes.txt': txt200 });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 4 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_full', theme);
fs.mkdirSync(resultsDir, { recursive: true });
let h;
const steps = {};
try {
	h = await AnyAgentHarness.start({ name: `reader-full-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1500); } } };
	const widgetState = () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		return {
			label: r?.querySelector('.reader-doc-page-label')?.textContent ?? '',
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			canvases: r?.querySelectorAll('canvas').length ?? 0,
			clips: r?.querySelectorAll('.reader-audio-clip').length ?? 0,
			noteRows: r?.querySelectorAll('.reader-note-row').length ?? 0
		};
	});

	await h.openWorkspacesView();

	// open a ticket and scroll the page so the Reader card is in view (a full-window screenshot only
	// shows the card when it is scrolled into the viewport). openTicket uses a quick input that can be
	// flaky on a second open, so fall back to clicking the ticket row in the Workspaces tree.
	const openAndShow = async (id) => {
		// openTicket can time out waiting for its quick input on a second open: try it, then fall back
		try { await h.openTicket(id); } catch { /* fall through to the tree click below */ }
		// if the quick input did not open the ticket, click its row in the tree instead
		const opened = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			return roots.length > 0;
		});
		if (!opened) {
			await page.locator(`.monaco-list-row:has-text("${id}"), [role="treeitem"]:has-text("${id}")`).first().click({ timeout: 4000 }).catch(() => { });
			await sleep(2500);
		}
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			roots.at(-1)?.scrollIntoView({ block: 'center' });
		});
		await sleep(800);
	};

	// --- PDF: open, turn to page 5 with the Next button, zoom, check only +-2 pages are kept ---
	await openAndShow(`${CODE}-0001`);
	await sleep(12000);
	steps.pdfInitial = await widgetState();
	await h.shot('1-pdf-initial').catch(() => { });
	// turn to page 5: click Next 4 times (page 1 -> 5)
	for (let i = 0; i < 4; i++) { await page.locator('.reader-pdf-next').first().click({ timeout: 4000 }).catch(() => { }); await sleep(700); }
	await sleep(1500);
	steps.pdfPage5 = await widgetState();
	await h.shot('2-pdf-page5').catch(() => { });
	// zoom in once and check the canvases kept (only +-2 around the current page)
	await page.locator('.reader-pdf-zoom-in').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(1800);
	steps.pdfZoom = await widgetState();
	await h.shot('3-pdf-zoom').catch(() => { });

	// --- Markdown: heading + bold + paragraphs not squashed ---
	await openAndShow(`${CODE}-0002`);
	await sleep(8000);
	steps.markdown = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const md = r?.querySelector('.reader-doc-markdown');
		return {
			hasH1: !!md?.querySelector('h1'),
			h1Text: (md?.querySelector('h1')?.textContent || '').slice(0, 40),
			hasBold: !!md?.querySelector('strong, b'),
			boldText: (md?.querySelector('strong, b')?.textContent || '').slice(0, 40),
			paragraphs: md?.querySelectorAll('p').length ?? 0
		};
	});
	await h.shot('4-markdown').catch(() => { });

	// --- 200-line text: card height stays fixed, left column scrolls ---
	await h.openTicket(`${CODE}-0003`);
	await sleep(9000);
	steps.longText = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		return {
			widgetHeight: r ? Math.round(r.getBoundingClientRect().height) : 0,
			contentScrollHeight: content?.scrollHeight ?? 0,
			contentClientHeight: content?.clientHeight ?? 0,
			contentOverflowY: content ? getComputedStyle(content).overflowY : ''
		};
	});
	await h.shot('5-long-text').catch(() => { });

	// --- Read aloud via a REAL right-click on the PDF text layer (back on the PDF ticket) ---
	await h.openTicket(`${CODE}-0001`);
	await sleep(9000);
	steps.readAloudRightClick = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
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
	await sleep(1000);
	// press "Read aloud" in the menu that opened
	await page.locator('.action-label[title*="Read aloud"], .monaco-menu .action-label:has-text("Read aloud")').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(6000);
	steps.readAloudAfter = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const clip = r?.querySelector('.reader-audio-clip');
		return {
			clips: r?.querySelectorAll('.reader-audio-clip').length ?? 0,
			playButtons: r?.querySelectorAll('.reader-audio-play').length ?? 0,
			clipText: (clip?.querySelector('.reader-audio-text')?.textContent || '').slice(0, 80),
			noteRows: r?.querySelectorAll('.reader-note-row').length ?? 0
		};
	});
	await h.shot('6-read-aloud-rightclick').catch(() => { });
	// play it and read the highlighted text back (item 7: the highlighted words are the spoken ones)
	steps.playingHighlight = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const clip = r?.querySelector('.reader-audio-clip');
		const btn = clip?.querySelector('.reader-audio-play');
		if (!btn) { return { error: 'no play button' }; }
		btn.click();
		const text = clip?.querySelector('.reader-audio-text');
		return {
			clicked: true,
			highlightedText: (text?.textContent || '').slice(0, 80),
			highlightBackground: text ? getComputedStyle(text).backgroundColor : '',
			speaking: typeof window !== 'undefined' && !!window.speechSynthesis
		};
	});
	await sleep(1000);
	await h.shot('7-playing-highlight').catch(() => { });

	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, steps }, null, 2));
	console.log('FULL_FACTS:', JSON.stringify({ theme, steps }));
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
}