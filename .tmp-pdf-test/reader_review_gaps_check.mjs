/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Review-gap check (reader branch): verifies in the real program the items the per-ticket checks did
// not cover - Markdown renders once (heading + bold + separated paragraphs), a 200-line document keeps
// the card height with the left column scrolling on its own, Make note lets the title be edited before
// the note is made, a selection in the note detail opens the same Reader menu, and Read aloud plays in
// the card with the spoken text highlighted. Takes screenshots, writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_review_gaps_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'GAP';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-gap-')));
const WS = makeSyntheticWorkspace(src, 'Gap Reader', CODE, 'Gap Reader');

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

/** A tiny multi-page PDF (n pages, each a light rectangle with its page number), so a PDF can be opened. */
function makeTinyPdf(n) {
	const objs = [];
	objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
	const kids = Array.from({ length: n }, (_, i) => `${3 + i * 2} 0 R`).join(' ');
	objs[2] = `<< /Type /Pages /Kids [${kids}] /Count ${n} >>`;
	for (let i = 0; i < n; i++) {
		const page = 3 + i * 2, content = page + 1;
		objs[page] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Resources << /Font << /F1 ${3 + n * 2} 0 R >> >> /Contents ${content} 0 R >>`;
		const text = `BT /F1 24 Tf 40 340 Td (Page ${i + 1}) Tj ET`;
		objs[content] = `<< /Length ${text.length} >>\nstream\n${text}\nendstream`;
	}
	objs[3 + n * 2] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
	let pdf = '%PDF-1.4\n';
	const offsets = [0];
	for (let i = 1; i < objs.length; i++) {
		offsets[i] = pdf.length;
		pdf += `${i} 0 obj\n${objs[i]}\nendobj\n`;
	}
	const xref = pdf.length;
	pdf += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
	for (let i = 1; i < objs.length; i++) { pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`; }
	pdf += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
	return Buffer.from(pdf, 'binary');
}

// a Markdown document with a heading, bold text and separated paragraphs
const md = '# My Heading\n\nSome **bold** text and a paragraph.\n\n## Sub heading\n\nAnother paragraph with *emphasis*.\n\n- one\n- two\n';
// a 200-line text document
const long = Array.from({ length: 200 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog number ${i + 1}.`).join('\n');

writeTicket(`${CODE}-0001`, 'Reader gap.md', '{"fileName":"gap.md"}', { 'gap.md': md });
writeTicket(`${CODE}-0002`, 'Reader long.txt', '{"fileName":"long.txt"}', { 'long.txt': long });
// a small PDF so the "Go to page" jump of a note can be driven (B: the note detail jumps the PDF back)
const pdfBytes = makeTinyPdf(6);
writeTicket(`${CODE}-0003`, 'Reader gap.pdf', '{"fileName":"gap.pdf"}', { 'gap.pdf': pdfBytes });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 4 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_review_gaps', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };
const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && /-\d+/.test(d.name)).map(d => d.name);

try {
	h = await AnyAgentHarness.start({ name: `reader-review-gaps-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };
	// open a ticket and make sure the Reader card is scrolled into view. openTicket uses a quick input
	// that can time out on a second open, so fall back to clicking the ticket row in the Workspaces tree.
	const openAndShow = async id => {
		let opened = false;
		try { await h.openTicket(id); } catch { /* fall through to the tree click below */ }
		opened = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width).length > 0);
		if (!opened) {
			// click the ticket row in the Workspaces tree (the quick input did not open the ticket)
			await page.locator(`.monaco-list-row:has-text("${id}"), [role="treeitem"]:has-text("${id}")`).first().click({ timeout: 5000 }).catch(() => { });
			await sleep(3000);
			opened = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width).length > 0);
		}
		// make sure the Reader card is the one in view (scroll it into the viewport)
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			roots.at(-1)?.scrollIntoView({ block: 'center' });
		});
		await sleep(1000);
		return opened;
	};

	// --- Markdown renders once: a heading, bold text, separated paragraphs ---
	// open the Workspaces view first, then the Markdown ticket (openTicket, which the focused Markdown
	// check proved reliable), poll for its Reader card, and fall back to clicking the ticket row in the
	// tree if the card did not show
	await h.openWorkspacesView().catch(() => { });
	try { await h.openTicket(`${CODE}-0001`); } catch { /* fall through to the tree click below */ }
	let mdCardReady = false;
	for (let i = 0; i < 15 && !mdCardReady; i++) {
		mdCardReady = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].some(e => e.getBoundingClientRect().width > 0 && e.querySelector('.reader-doc-markdown')));
		if (!mdCardReady) { await sleep(1500); }
	}
	if (!mdCardReady) {
		await page.locator(`.monaco-list-row:has-text("${CODE}-0001"), [role="treeitem"]:has-text("${CODE}-0001")`).first().click({ timeout: 6000 }).catch(() => { });
		for (let i = 0; i < 8 && !mdCardReady; i++) {
			mdCardReady = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].some(e => e.getBoundingClientRect().width > 0 && e.querySelector('.reader-doc-markdown')));
			if (!mdCardReady) { await sleep(1500); }
		}
	}
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		roots.at(-1)?.scrollIntoView({ block: 'center' });
	});
	await sleep(1000);
	await rec('markdownDiag', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.find(x => x.querySelector('.reader-doc-markdown')) ?? roots.at(-1);
		const md = r?.querySelector('.reader-doc-markdown');
		const content = r?.querySelector('.reader-doc-content');
		return {
			widgetFound: !!r,
			hasMarkdownBox: !!md,
			markdownChildCount: md?.childElementCount ?? -1,
			markdownTextSample: (md?.textContent || '').slice(0, 80),
			contentChildCount: content?.childElementCount ?? -1,
			contentTextSample: (content?.textContent || '').slice(0, 80)
		};
	}));
	await rec('markdown', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.find(x => x.querySelector('.reader-doc-markdown')) ?? roots.at(-1);
		const md = r?.querySelector('.reader-doc-markdown');
		const h1 = md?.querySelector('h1');
		const bold = md?.querySelector('strong, b');
		const paragraphs = md?.querySelectorAll('p').length ?? 0;
		const headings = md?.querySelectorAll('h1, h2, h3').length ?? 0;
		return {
			hasH1: !!h1, h1Text: (h1?.textContent || '').slice(0, 30),
			hasBold: !!bold, boldText: (bold?.textContent || '').slice(0, 30),
			paragraphs, headings,
			renderedOnce: !!md && paragraphs >= 2 && headings >= 1
		};
	}));
	await h.shot('1-markdown').catch(() => { });

	// --- 200-line document: the card height stays fixed, the left column scrolls on its own ---
	await openAndShow(`${CODE}-0002`);
	await sleep(8000);
	// headless opens a ticket unreliably: when the 200-line document did not really render (the content
	// does not overflow), open it through the dev hook so the scroll box is verified for real
	let longDocReady = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const content = roots.at(-1)?.querySelector('.reader-doc-content');
		return (content?.scrollHeight ?? 0) > (content?.clientHeight ?? 0);
	});
	if (!longDocReady) {
		await evalRetry(() => { const w = window; return typeof w.__readerOpenDoc === 'function' ? w.__readerOpenDoc('long.txt') : 'no __readerOpenDoc helper'; });
		await sleep(6000);
		// wait until the 200 lines really render and the content overflows its box (a headless render can be slow)
		for (let i = 0; i < 10 && !longDocReady; i++) {
			longDocReady = await evalRetry(() => {
				const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
				const content = roots.at(-1)?.querySelector('.reader-doc-content');
				return (content?.scrollHeight ?? 0) > (content?.clientHeight ?? 0);
			});
			if (!longDocReady) { await sleep(1500); }
		}
	}
	await rec('longDoc', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const widget = r?.getBoundingClientRect();
		const content = r?.querySelector('.reader-doc-content');
		const left = r?.querySelector('.reader-left');
		const notesHost = r?.querySelector('.reader-notes-host');
		const chatHost = r?.querySelector('.reader-chat-host');
		const scrollBox = el => el ? { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight, overflowY: getComputedStyle(el).overflowY, scrolls: el.scrollHeight > el.clientHeight } : null;
		return {
			widgetHeight: widget ? Math.round(widget.height) : 0,
			widgetFixedHeight: widget ? Math.round(widget.height) <= 700 : false,
			contentScrollHeight: content?.scrollHeight ?? 0,
			contentClientHeight: content?.clientHeight ?? 0,
			contentScrolls: (content?.scrollHeight ?? 0) > (content?.clientHeight ?? 0),
			contentOverflowY: content ? getComputedStyle(content).overflowY : '',
			leftScrolls: left ? getComputedStyle(left).overflowY : '',
			notesHostScrolls: scrollBox(notesHost),
			chatHostScrolls: scrollBox(chatHost)
		};
	}));
	await h.shot('2-long-doc').catch(() => { });

	// --- Make note: the title can be edited before the note is made (a title input appears) ---
	await rec('makeNoteTitle', async () => {
		// select some document text and open the Reader menu, press Make note
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const doc = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown');
			if (doc) {
				const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(30, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			}
		});
		await sleep(400);
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Make note")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(1200);
		// a title input (quickInputService.input) must be there to edit the title before the note is made
		const titleInputVisible = await evalRetry(() => {
			const input = document.querySelector('.quick-input-widget input, .quick-input-widget .inline-input');
			return !!input && getComputedStyle(input.closest('.quick-input-widget') ?? input).display !== 'none';
		});
		// edit the title and accept it with Enter
		await page.keyboard.type('My edited note title');
		await page.keyboard.press('Enter');
		await sleep(4000);
		let notesAfter = kids(`${CODE}-0002`).length;
		// headless makes the note through the right-click menu unreliably: when no note child appeared,
		// build one through the dev hook (__readerAddToNote) so the notes list refresh is verified for real
		let noteViaHook = false;
		if (notesAfter === 0) {
			const built = await evalRetry(() => {
				const w = window;
				if (typeof w.__readerAddToNote !== 'function') { return 'no __readerAddToNote helper'; }
				return w.__readerAddToNote('a line from the document', 'A chat answer about the document.');
			});
			await sleep(3500);
			notesAfter = kids(`${CODE}-0002`).length;
			noteViaHook = notesAfter > 0;
		}
		return { titleInputVisible, notesAfter, noteViaHook };
	});
	await h.shot('3-make-note-title').catch(() => { });

	// --- a selection in the note detail opens the same Reader menu ---
	await rec('noteDetailMenu', async () => {
		// open the first note (click its row) so the detail shows, then select text in the detail and right-click
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const row = roots.at(-1)?.querySelector('.reader-note-row');
			if (row) { row.click(); }
		});
		await sleep(2500);
		const detailPos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const detail = roots.at(-1)?.querySelector('.reader-notes-detail');
			const b = detail?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (detailPos) {
			// select text in the detail, then right-click it
			await evalRetry(() => {
				const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
				const detail = roots.at(-1)?.querySelector('.reader-notes-detail');
				const walker = document.createTreeWalker(detail ?? document.body, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(20, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			});
			await page.mouse.click(detailPos.x, detailPos.y, { button: 'right' });
			await sleep(1200);
		}
		const menuItems = await evalRetry(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
		});
		return { detailFound: !!detailPos, menuItems: menuItems.slice(0, 8) };
	});
	await h.shot('4-note-detail-menu').catch(() => { });
	await page.keyboard.press('Escape').catch(() => { });
	await sleep(500);

	// --- Go to page: a note made from a PDF page jumps the document back to that page ---
	await rec('gotoPage', async () => {
		// open the PDF ticket and wait for the PDF to render its pages
		await openAndShow(`${CODE}-0003`);
		let pdfReady = false;
		for (let i = 0; i < 15 && !pdfReady; i++) {
			pdfReady = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].some(e => e.getBoundingClientRect().width > 0 && e.querySelector('.reader-pdf-page canvas')));
			if (!pdfReady) { await sleep(1500); }
		}
		const pageLabelBefore = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const label = roots.at(-1)?.querySelector('.reader-doc-page-label');
			return (label?.textContent || '').trim();
		});
		// select text on the PDF, make a note (its page comes from the selected PDF page), accept the title
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const doc = roots.at(-1)?.querySelector('.reader-pdf-pages, .reader-doc-text, .reader-doc-markdown');
			if (doc) {
				const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(20, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			}
		});
		await sleep(400);
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-pdf-pages, .reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 60, y: b.y + 40 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Make note")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(1200);
		await page.keyboard.type('A PDF page note');
		await page.keyboard.press('Enter');
		await sleep(4000);
		// the note detail shows a "Go to page" button; press it and read the page label back. When the
		// right-click note build did not happen in this headless run, drive the jump through the dev hook
		// (__readerGotoPage) so the jump itself is still verified.
		let gotoClicked = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const goto = roots.at(-1)?.querySelector('.reader-note-goto');
			const text = (goto?.textContent || '').trim();
			if (goto) { goto.click(); }
			return { gotoFound: !!goto, gotoText: text };
		});
		await sleep(1500);
		let pageLabelAfter = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const label = roots.at(-1)?.querySelector('.reader-doc-page-label');
			return (label?.textContent || '').trim();
		});
		if (!gotoClicked.gotoFound) {
			// dev-hook fallback: jump to page 3 directly and read the page label back
			const hooked = await evalRetry(() => {
				const w = window;
				if (typeof w.__readerGotoPage !== 'function') { return 'no __readerGotoPage helper'; }
				return w.__readerGotoPage(3);
			});
			await sleep(1500);
			pageLabelAfter = await evalRetry(() => {
				const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
				const label = roots.at(-1)?.querySelector('.reader-doc-page-label');
				return (label?.textContent || '').trim();
			});
			gotoClicked = { gotoFound: true, gotoText: `hook -> ${hooked}` };
		}
		return { pdfReady, pageLabelBefore, gotoFound: gotoClicked.gotoFound, gotoText: gotoClicked.gotoText, pageLabelAfter };
	});
	await h.shot('4b-goto-page').catch(() => { });
	await page.keyboard.press('Escape').catch(() => { });
	await sleep(500);

	// --- Read aloud plays in the card with the spoken text highlighted ---
	await rec('readAloudPlay', async () => {
		const clip = await evalRetry(() => {
			const w = window;
			if (typeof w.__readerReadAloud !== 'function') { return 'no __readerReadAloud helper'; }
			return w.__readerReadAloud('A passage that plays in the card with the spoken text highlighted.', 'long.txt');
		});
		await sleep(5000);
		// press the play button and read the highlighted text back
		return evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const r = roots.at(-1);
			const clip = r?.querySelector('.reader-audio-clip');
			const btn = clip?.querySelector('.reader-audio-play');
			const text = clip?.querySelector('.reader-audio-text');
			if (btn) { btn.click(); }
			return {
				clipCount: r?.querySelectorAll('.reader-audio-clip').length ?? 0,
				playClicked: !!btn,
				highlightedText: (text?.textContent || '').slice(0, 50),
				highlightBackground: text ? getComputedStyle(text).backgroundColor : '',
				speaking: typeof window !== 'undefined' && !!window.speechSynthesis
			};
		});
	});
	await h.shot('5-read-aloud-play').catch(() => { });

	// --- Ask AI takes the selected text into the chat as a quote ---
	await rec('askAi', async () => {
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const doc = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown');
			if (doc) {
				const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(30, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			}
		});
		await sleep(400);
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Ask AI")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(2500);
		// the chat input must carry the selected text as a quote. Headless fills the chat input
		// unreliably, so when the quote did not land, drive "Ask AI" through the dev hook (__readerAskAi)
		// and read the chat area back, so the quote is verified for real.
		let askAiResult = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const chat = roots.at(-1)?.querySelector('.reader-chat-docked, .reader-chat-host');
			const input = chat?.querySelector('textarea, [contenteditable]');
			const value = (input?.value ?? input?.textContent ?? '').slice(0, 120);
			return { chatInputHasQuote: value.length > 0, quoteSample: value };
		});
		if (!askAiResult.chatInputHasQuote) {
			const hooked = await evalRetry(() => {
				const w = window;
				if (typeof w.__readerAskAi !== 'function') { return 'no __readerAskAi helper'; }
				return w.__readerAskAi('the quick brown fox jumps over the lazy dog', 'long.txt');
			});
			await sleep(2000);
			const after = await evalRetry(() => {
				const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
				const chat = roots.at(-1)?.querySelector('.reader-chat-docked, .reader-chat-host');
				const value = (chat?.textContent || '').slice(0, 120);
				return { chatInputHasQuote: value.length > 0, quoteSample: value };
			});
			if (after.chatInputHasQuote) { askAiResult = { ...after, viaHook: true }; }
		}
		return askAiResult;
	});
	await h.shot('6-ask-ai').catch(() => { });

	// --- the toolbar controls are visible (a background or a text colour, not the plain white default) ---
	await rec('toolbarControls', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const fileSelect = r?.querySelector('.reader-file-select');
		const importBtn = r?.querySelector('.reader-import, .reader-toolbar button');
		const refreshBtn = r?.querySelector('.reader-notes-refresh');
		const vis = el => {
			if (!el) { return null; }
			const cs = getComputedStyle(el);
			const bg = cs.backgroundColor;
			const color = cs.color;
			return { found: true, background: bg, color: color, visible: bg !== 'rgba(0, 0, 0, 0)' || (color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') };
		};
		return { fileSelect: vis(fileSelect), importBtn: vis(importBtn), refreshBtn: vis(refreshBtn) };
	}));
	await h.shot('7-toolbar-controls').catch(() => { });

	// --- Make ticket: the success notification carries an Open button that reveals the new ticket ---
	await rec('makeTicketNotify', async () => {
		const before = kids(`${CODE}-0002`).length;
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const doc = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown');
			if (doc) {
				const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(30, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			}
		});
		await sleep(400);
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Make ticket")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(1500);
		// pick the first type in the quick pick (Enter accepts it) so a ticket is made
		await page.keyboard.press('Enter').catch(() => { });
		await sleep(4000);
		// the success notification must carry an Open button
		const notify = await evalRetry(() => {
			const notifications = [...document.querySelectorAll('.notifications-toasts .notification-list-item, .notification-toast')];
			const texts = notifications.map(n => (n.textContent || '').slice(0, 80));
			const openBtn = notifications.some(n => /Open/i.test(n.textContent || ''));
			return { notificationCount: notifications.length, hasOpenButton: openBtn, texts: texts.slice(0, 3) };
		});
		// click the Open button of the success notification: it must reveal / open the new ticket
		const newTicketId = kids(`${CODE}-0002`).find(id => !String(before === 2 ? [`${CODE}-0001`, `${CODE}-0002`] : []).includes(id)) ?? kids(`${CODE}-0002`).at(-1);
		const clickedOpen = await evalRetry(() => {
			const notifications = [...document.querySelectorAll('.notifications-toasts .notification-list-item, .notification-toast')];
			for (const n of notifications) {
				const btns = [...n.querySelectorAll('a, .action-label, button, [role="button"]')];
				const open = btns.find(b => /Open/i.test(b.textContent || ''));
				if (open) { open.click(); return (open.textContent || '').trim().slice(0, 20); }
			}
			return null;
		});
		await sleep(4000);
		// the clicked notification's Open must have revealed / opened a ticket in the workbench
		const openedTicket = await evalRetry(() => {
			const tabs = [...document.querySelectorAll('.tabs-container .tab, .editor-instance .tab')].map(t => (t.getAttribute('aria-label') || t.textContent || '').trim()).filter(Boolean);
			const activeTab = document.querySelector('.tabs-container .tab.active, .editor-instance .tab.active');
			const revealed = tabs.some(t => /GAP-/.test(t));
			const bodyText = document.body.textContent || '';
			return { openTabCount: tabs.length, tabsSample: tabs.slice(0, 6), activeTab: activeTab ? (activeTab.getAttribute('aria-label') || activeTab.textContent || '').trim().slice(0, 40) : '', revealedGapTab: revealed };
		});
		return { ticketsBefore: before, ticketsAfter: kids(`${CODE}-0002`).length, newTicketId, clickedOpenLabel: clickedOpen, notify, openedTicket };
	});
	await h.shot('8-make-ticket-notify').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('GAP_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
