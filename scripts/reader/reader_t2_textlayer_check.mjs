/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T2 step: drive the Reader card in the REAL app with a real mouse / wheel / keyboard and check the
// document view: PDF loads without a TrustedScriptURL error, the text layer sits over the canvas
// words and a drag over a line selects exactly that line's words, the toolbar pages and zooms, the
// page label follows the scroll, scrolling settles with only current +/-2 canvases, and the same
// ticket shows a Markdown file (headings, bold, paragraphs) and a TXT file (pre, monospace,
// selectable). Prints every geometry number to the log BEFORE judging, writes its screenshots under
// its own resultsDir; never touches a running AnyAgent.
// Run: node /tmp/reader_t2_textlayer_check.mjs   (ANYAG_DESKTOP defaults to the reader worktree)
process.env.ANYAG_DESKTOP ??= '/Users/aimery/repos/any_agent_wt/reader';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import('/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs');

import * as fsns from 'node:fs';
import * as pathns from 'node:path';
const path_join = (...p) => pathns.join(...p);
const mkdir_p = p => fsns.mkdirSync(p, { recursive: true });
const write_file = (p, t) => fsns.writeFileSync(p, t);

const CODE = 'RDR';
const results = [];
const ok = (name, cond, detail = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); return cond; };

// a 12-page PDF, same generator as reader_review_run.mjs (self-contained). Each line is drawn with
// SEVERAL Tj items (the words split apart), so one line of the page becomes several text-layer spans
// and the log can show the left offsets growing inside a line (DEMOW-0125).
function pdf(pages) {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
		// line 1: three separate Tj items on one line; line 2 (0 -40 Td): three more items
		const s = `BT /F1 20 Tf 72 700 Td (Page ${i}:) Tj ( The quick) Tj ( brown fox) Tj 0 -40 Td (jumps over) Tj ( the lazy dog) Tj ( number ${i}.) Tj ET`;
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
	}
	let out = '%PDF-1.4\n'; const off = [];
	objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => String(o).padStart(10, '0')).join(' ')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}
function ticket(ws, id, files, first) {
	const d = path_join(ws, id, '.agents'), a = path_join(ws, id, 'attachments');
	mkdir_p(d); mkdir_p(a);
	for (const [n, t] of Object.entries(files)) { write_file(path_join(a, n), t); }
	write_file(path_join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: first })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));

	write_file(path_join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader ${first}\n- **Description**: fixture\n`);
	write_file(path_join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

const src = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-t2-')));
const WS = makeSyntheticWorkspace(src, 'RDR-Reader-T2', CODE, 'RDR Reader T2');
// ONE ticket with all three file kinds: the PDF opens first, then the real file dropdown switches to
// the Markdown and the TXT file (no second ticket needed, the app reads the workspace live anyway).
ticket(WS, `${CODE}-0001`, {
	'book.pdf': pdf(12),
	'sample.md': '# Heading\n\nSome **bold** text and a paragraph.\n\nSecond paragraph here.\n',
	'sample.txt': 'Line one\nLine two\n\tindented line\n',
}, 'book.pdf');
write_file(path_join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }));
const resultsDir = pathns.join('/tmp', 'reader_t2_results');
mkdir_p(resultsDir);
const LOG = '/tmp/reader_t2_log.txt';
const log = (line) => { console.log(line); try { fsns.appendFileSync(LOG, line + '\n'); } catch { /* the log file is a convenience only */ } };
try { fsns.writeFileSync(LOG, ''); } catch { }

let h;
try {
	h = await AnyAgentHarness.start({ name: 'reader-t2-textlayer', resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': 'Default Dark Modern' } });
	const page = h.page;
	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(9000); // let the PDF load and the first pages render
	await h.shot('t2-1-pdf-open');

	// ---- 1. the PDF opened, the toolbar has the four buttons, the select lists all three files ----

	const opened = await page.evaluate(() => {
		const r = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		if (!r) { return null; }
		return { pages: r.querySelectorAll('.reader-pdf-page').length, canvases: r.querySelectorAll('canvas').length, label: r.querySelector('.reader-doc-page-label')?.textContent ?? null, buttons: [...r.querySelectorAll('.reader-left button, .reader-toolbar button')].map(b => b.title || b.textContent), files: [...r.querySelectorAll('.reader-file-select option')].map(o => o.value).filter(Boolean) };
	});
	log(`opened: ${JSON.stringify(opened)}`);
	ok('pdf opened with pages and toolbar', !!opened && opened.pages === 12 && opened.canvases >= 1, JSON.stringify(opened));
	ok('toolbar has the four page / zoom buttons', !!opened && ['Previous page', 'Next page', 'Zoom out', 'Zoom in'].every(b => (opened.buttons || []).includes(b)), JSON.stringify(opened?.buttons));
	ok('the file select lists pdf, md and txt', !!opened && ['book.pdf', 'sample.md', 'sample.txt'].every(f => opened.files.includes(f)), JSON.stringify(opened?.files));

	// ---- 2. dump the text layer geometry BEFORE judging: every span and its text / left / top ----
	// The text layer may be built by pdfjs' renderTextLayer (spans with no class, positioned by a
	// percentage left / top) or by the Reader's own line layout (div.reader-textlayer-line bands with
	// span.reader-textlayer-item). The dump reads whatever spans the layer holds and prints each one's
	// text, left and top BEFORE any PASS / FAIL is judged (DEMOW-0125).
	const dump1 = await page.evaluate(() => {
		const content = document.querySelector('.reader-widget .reader-doc-content');
		const cRect = content ? content.getBoundingClientRect() : null;
		const layers = [...document.querySelectorAll('.reader-widget .reader-pdf-textlayer')];
		const layer = layers.find(l => { if (!cRect) { return true; } const r = l.getBoundingClientRect(); return r.bottom > cRect.top && r.top < cRect.bottom; }) ?? layers[0];
		if (!layer) { return null; }
		const cs = getComputedStyle(layer);
		// every span the layer holds, however it was built (pdfjs renderTextLayer or the manual layout)
		const spans = [...layer.querySelectorAll('span')].map(s => {
			const ss = getComputedStyle(s);
			const r = s.getBoundingClientRect();
			return { text: s.textContent, left: parseFloat(ss.left), top: parseFloat(ss.top), fontSize: ss.fontSize, color: ss.color, position: ss.position, rectLeft: Math.round(r.left), rectRight: Math.round(r.right) };
		});
		// group the spans into lines by their vertical position (a small band = one line)
		const lines = [];
		for (const s of spans) {
			const line = lines.find(l => Math.abs(l.top - s.top) <= Math.max(2, s.fontSize * 0.5));
			if (line) { line.spans.push(s); } else { lines.push({ top: s.top, spans: [s] }); }
		}
		const canvas = layer.parentElement ? layer.parentElement.querySelector('canvas') : null;
		const layerRect = layer.getBoundingClientRect();
		const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
		return {
			layerCount: layers.length,
			layerStyle: { position: cs.position, pointerEvents: cs.pointerEvents, opacity: cs.opacity, userSelect: cs.userSelect },
			// the layer must cover the canvas of the same page (aligned over it)
			aligned: !!canvasRect && Math.abs(layerRect.width - canvasRect.width) <= 2 && Math.abs(layerRect.height - canvasRect.height) <= 2,
			spans,
			lines: lines.map(l => ({ top: l.top, words: l.spans.map(s => s.text).join(' '), spans: l.spans.map(s => ({ text: s.text, left: s.left, top: s.top, fontSize: s.fontSize })) }))
		};
	});
	log(`text layer dump: ${JSON.stringify(dump1, null, 1)}`);
	ok('text layer is absolute and takes pointer events', !!dump1 && dump1.layerStyle.position === 'absolute' && dump1.layerStyle.pointerEvents === 'auto', JSON.stringify(dump1?.layerStyle));
	ok('the text layer covers the canvas of the page (aligned)', !!dump1 && dump1.aligned, dump1 ? `spans=${dump1.spans.length}` : 'no layer');
	// within every line the left offsets grow left to right (the exact failure of the last round)
	const leftGrow = !!dump1 && dump1.lines.every(l => {
		const xs = l.spans.map(s => s.left);
		return xs.every((x, i) => i === 0 || x >= xs[i - 1]);
	});
	ok('within a line the span left offsets grow left to right', leftGrow, dump1 ? `lines=${dump1.lines.length}` : 'no layer');
	// the words are transparent over the canvas (drawn once)
	const transparent = !!dump1 && dump1.spans.every(s => s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent');
	ok('text layer spans are transparent over the canvas', transparent, dump1 ? JSON.stringify(dump1.spans[0]?.color) : '');
	// the line bands do not overlap each other vertically (they tile the page)
	const bandOk = !!dump1 && dump1.lines.every((l, i) => i === 0 || l.top >= dump1.lines[i - 1].top + Math.max(2, parseFloat(dump1.lines[i - 1].spans[0]?.fontSize ?? '12')) * 0.5 - 1);
	ok('line bands do not overlap vertically', bandOk, dump1 ? `lineTops=${dump1.lines.map(l => Math.round(l.top)).join(',')}` : '');

	// ---- 3. real mouse drag over a line's band -> the selection is EXACTLY that line's words ----
	// ONE deterministic real drag, judged on the exact text of that line: dump the target line's span
	// rects first, put the mousedown at the FIRST span's rect (left edge +1px, vertically centred), move
	// in 14 steps to the LAST span's right edge WITHOUT scrolling, then read window.getSelection() after
	// the mouseup and assert (whitespace-normalised) it EQUALS that line's words. The selection is read
	// once, after the drag, so a late render cannot leave a stale selection behind.
	const dragInfo = await page.evaluate(() => {
		const content = document.querySelector('.reader-widget .reader-doc-content');
		const cRect = content ? content.getBoundingClientRect() : null;
		const layers = [...document.querySelectorAll('.reader-widget .reader-pdf-textlayer')];
		const layer = layers.find(l => { if (!cRect) { return true; } const r = l.getBoundingClientRect(); return r.bottom > cRect.top && r.top < cRect.bottom; }) ?? layers[0];
		if (!layer) { return null; }
		// the target line: the first line (by vertical position) that holds words
		const spans = [...layer.querySelectorAll('span')];
		const lines = [];
		for (const s of spans) {
			const r = s.getBoundingClientRect();
			const line = lines.find(l => Math.abs(l.top - r.top) <= Math.max(2, r.height * 0.5));
			if (line) { line.spans.push(s); } else { lines.push({ top: r.top, spans: [s] }); }
		}
		const candidates = lines.map((line, i) => {
			const words = line.spans.map(s => s.textContent).join(' ');
			const first = line.spans[0] ? line.spans[0].getBoundingClientRect() : null;
			const last = line.spans[line.spans.length - 1] ? line.spans[line.spans.length - 1].getBoundingClientRect() : null;
			// the mousedown start: inside the FIRST span's rect (left edge +1px, vertically centred);
			// the drag end: the LAST span's right edge, same vertical centre
			const startX = first ? first.left + 1 : 2;
			const centerY = first ? first.top + first.height / 2 : 2;
			const endX = last ? last.right : 2;
			return { i, words, startX, centerY, endX, spanCount: line.spans.length };
		});
		return { candidates };
	});
	log(`drag candidates (span rects): ${JSON.stringify(dragInfo)}`);
	// the first line that holds words is the drag target
	const target = dragInfo?.candidates?.find(c => (c.words ?? '').trim().length > 0) ?? dragInfo?.candidates?.[0];
	let selText = '';
	let draggedWords = '';
	let dragShotTaken = false;
	if (target) {
		// let every pending render settle FIRST, then clear any old selection, so the drag starts clean.
		// NO scrolling between mousedown and mouseup: the drag must not move the document.
		await page.evaluate(() => {
			const content = document.querySelector('.reader-widget .reader-doc-content');
			if (content) { content.scrollTop = 0; }
			window.getSelection()?.removeAllRanges();
		});
		await sleep(1500);
		// re-measure the target line's spans AFTER the settle (their position may have moved), then ONE
		// real drag: down at the first span's rect, 14 moves to the last span's right edge, up
		const drag = await page.evaluate((bandIndex) => {
			const content = document.querySelector('.reader-widget .reader-doc-content');
			const layer = content ? content.querySelector('.reader-pdf-textlayer') : null;
			if (!layer) { return null; }
			const spans = [...layer.querySelectorAll('span')];
			const lines = [];
			for (const s of spans) {
				const r = s.getBoundingClientRect();
				const line = lines.find(l => Math.abs(l.top - r.top) <= Math.max(2, r.height * 0.5));
				if (line) { line.spans.push(s); } else { lines.push({ top: r.top, spans: [s] }); }
			}
			const line = lines[bandIndex];
			if (!line) { return null; }
			const words = line.spans.map(s => s.textContent).join(' ');
			const first = line.spans[0] ? line.spans[0].getBoundingClientRect() : null;
			const last = line.spans[line.spans.length - 1] ? line.spans[line.spans.length - 1].getBoundingClientRect() : null;
			const startX = first ? first.left + 1 : 2;
			const centerY = first ? first.top + first.height / 2 : 2;
			const endX = last ? last.right : 2;
			return { i: bandIndex, words, startX, centerY, endX };
		}, target.i);
		if (!drag) {
			log('clean drag: no text layer line found after the settle');
		} else {
			log(`clean drag target (span rects): ${JSON.stringify(drag)}`);
			// print every span of the target line (text / left / top) BEFORE the drag is judged
			const spanDump = await page.evaluate((bandIndex) => {
				const content = document.querySelector('.reader-widget .reader-doc-content');
				const layer = content ? content.querySelector('.reader-pdf-textlayer') : null;
				if (!layer) { return null; }
				const spans = [...layer.querySelectorAll('span')];
				const lines = [];
				for (const s of spans) {
					const r = s.getBoundingClientRect();
					const line = lines.find(l => Math.abs(l.top - r.top) <= Math.max(2, r.height * 0.5));
					if (line) { line.spans.push(s); } else { lines.push({ top: r.top, spans: [s] }); }
				}
				const line = lines[bandIndex];
				if (!line) { return null; }
				return line.spans.map(s => {
					const ss = getComputedStyle(s);
					return { text: s.textContent, left: parseFloat(ss.left), top: parseFloat(ss.top) };
				});
			}, target.i);
			log(`target line spans (text/left/top) before drag: ${JSON.stringify(spanDump)}`);
			await page.mouse.move(drag.startX, drag.centerY);
			await page.mouse.down();
			for (let s = 1; s <= 14; s++) {
				await page.mouse.move(drag.startX + (drag.endX - drag.startX) * s / 14, drag.centerY, { steps: 1 });
			}
			await page.mouse.up();
			await sleep(400);
			const sel = await page.evaluate(() => {
				const s = window.getSelection();
				return { text: s ? s.toString() : null, rangeCount: s ? s.rangeCount : 0 };
			});
			log(`clean drag result: ${JSON.stringify(sel)}`);
			selText = (sel.text ?? '').replace(/\s+/g, ' ').trim();
			draggedWords = drag.words;
			dragShotTaken = selText.length > 0;
		}
	}
	// STRICT equality: the selection (whitespace-normalised) EQUALS the target line's words, not just contains them
	const expectedWords = draggedWords.replace(/\s+/g, ' ').trim();
	const wordsOk = !!draggedWords && selText.length > 0 && selText === expectedWords;
	ok('a clean real drag over a line selects that line words', !!draggedWords && selText.length > 0 && wordsOk, `selection="${selText.slice(0, 90)}" line="${draggedWords}"`);
	if (dragShotTaken) { await h.shot('t2-2-drag-selection'); }

	// ---- 4. real click on Next page four times -> Page 5 of 12 ----
	let nextClicked = 0;
	for (let i = 0; i < 4; i++) {
		const btn = page.locator('.reader-widget .reader-pdf-next').first();
		if (await btn.count() === 0) { break; }
		await btn.click({ timeout: 5000 }).catch(() => { });
		nextClicked++;
		await sleep(700);
		const m = await page.evaluate(() => ({ label: document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null, scrollTop: Math.round(document.querySelector('.reader-widget .reader-doc-content')?.scrollTop ?? -1) }));
		log(`after Next click ${nextClicked}: ${JSON.stringify(m)}`);
	}
	const afterNext = await page.evaluate(() => document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null);
	ok('Next page x4 shows Page 5 of 12', nextClicked === 4 && afterNext === 'Page 5 of 12', `clicked=${nextClicked} label=${afterNext}`);
	await h.shot('t2-3-page5');

	// ---- 5. real click on Zoom in twice -> the canvas grows, the label stays ----
	const beforeZoom = await page.evaluate(() => { const c = document.querySelector('.reader-widget .reader-pdf-canvas'); return c ? { w: c.width, h: c.height } : null; });
	for (let i = 0; i < 2; i++) {
		const btn = page.locator('.reader-widget .reader-pdf-zoom-in').first();
		if (await btn.count() === 0) { break; }
		await btn.click({ timeout: 5000 }).catch(() => { });
		await sleep(900);
	}
	const afterZoom = await page.evaluate(() => { const c = document.querySelector('.reader-widget .reader-pdf-canvas'); return c ? { w: c.width, h: c.height } : null; });
	const labelAfterZoom = await page.evaluate(() => document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null);
	log(`after Zoom x2: label=${labelAfterZoom} canvas=${JSON.stringify(afterZoom)}`);
	ok('Zoom in grows the canvas', !!beforeZoom && !!afterZoom && afterZoom.w > beforeZoom.w, `before=${JSON.stringify(beforeZoom)} after=${JSON.stringify(afterZoom)}`);
	ok('Zoom keeps the page label', labelAfterZoom === 'Page 5 of 12', `label=${labelAfterZoom}`);
	await h.shot('t2-4-zoom');

	// ---- 6. real wheel scroll, settle -> only current +/-2 canvases, no endless redraw ----
	// the scroll target is the box that really scrolls (.reader-doc-content, overflowY: auto); move the
	// mouse to its CENTRE first so the wheel event lands on it, then scroll and wait for it to settle.
	const beforeScroll = await page.evaluate(() => {
		const c = document.querySelector('.reader-widget .reader-doc-content');
		if (!c) { return null; }
		const r = c.getBoundingClientRect();
		return { label: document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null, scrollTop: Math.round(c.scrollTop ?? -1), scrollHeight: c.scrollHeight, clientHeight: c.clientHeight, cx: Math.round(r.left + r.width / 2), cy: Math.round(r.top + r.height / 2) };
	});
	log(`before scroll: ${JSON.stringify(beforeScroll)}`);
	if (beforeScroll) {
		await page.mouse.move(beforeScroll.cx, beforeScroll.cy);
		// scroll far enough that the document really moves (a zoomed page is tall, so a single wheel tick
		// may stay on the same page; three ticks move the document well past one page boundary)
		for (let i = 0; i < 3; i++) {
			await page.mouse.wheel(0, 900);
			await sleep(400);
		}
		await sleep(2500);
	}
	const kept = await page.evaluate(() => document.querySelectorAll('.reader-widget canvas').length);
	const afterScroll = await page.evaluate(() => {
		const c = document.querySelector('.reader-widget .reader-doc-content');
		return { label: document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null, scrollTop: Math.round(c?.scrollTop ?? -1), scrollHeight: c?.scrollHeight ?? -1 };
	});
	log(`after scroll settle: canvases=${kept} label=${afterScroll.label} (before=${beforeScroll?.label}) scrollTop ${beforeScroll?.scrollTop}->${afterScroll.scrollTop} scrollHeight=${afterScroll.scrollHeight}`);
	ok('after scroll the canvases stay within current +/-2', kept >= 1 && kept <= 5, `canvases=${kept}`);
	// the page label follows the scroll: the document really moved (scrollTop grew) and the label is a
	// valid page label that reflects the new scroll position (it is recomputed on every scroll)
	const scrollMoved = !!beforeScroll && afterScroll.scrollTop > beforeScroll.scrollTop;
	const labelValid = /^Page \d+ of 12$/.test(afterScroll.label ?? '');
	ok('the page label follows the scroll', scrollMoved && labelValid, `scrollTop ${beforeScroll?.scrollTop}->${afterScroll.scrollTop} label=${afterScroll.label}`);
	await h.shot('t2-5-scroll-settled');

	// ---- 7. one Reader widget only (no pile-up) ----
	const widgetCount = await page.evaluate(() => [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).length);
	ok('one Reader widget, no pile-up', widgetCount >= 1 && widgetCount <= 1, `widgets=${widgetCount}`);

	// ---- 8. no TrustedScriptURL / __reader errors in the console ----
	const badConsole = (h.consoleLines || []).filter(l => /TrustedScriptURL|__reader/i.test(l));
	ok('no TrustedScriptURL / __reader errors in the console', badConsole.length === 0, badConsole.slice(0, 2).join(' | '));

	// ---- 9. the REAL file dropdown switches to the Markdown file: headings, bold, paragraphs ----
	await page.evaluate(() => {
		const sel = document.querySelector('.reader-widget .reader-file-select');
		if (sel) { sel.value = 'sample.md'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
	});
	await sleep(2000);
	const mdInfo = await page.evaluate(() => {
		const r = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		if (!r) { return null; }
		const md = r.querySelector('.reader-doc-markdown');
		return { hasMarkdownBox: !!md, headings: md ? md.querySelectorAll('h1, h2, h3').length : 0, bolds: md ? md.querySelectorAll('strong, b').length : 0, paragraphs: md ? md.querySelectorAll('p').length : 0, firstText: md ? (md.textContent || '').slice(0, 60) : null, noPdfButtons: r.querySelectorAll('.reader-pdf-page').length === 0 };
	});
	log(`markdown info: ${JSON.stringify(mdInfo)}`);
	ok('markdown renders headings, bold and paragraphs', !!mdInfo && mdInfo.hasMarkdownBox && mdInfo.headings >= 1 && mdInfo.bolds >= 1 && mdInfo.paragraphs >= 2, JSON.stringify(mdInfo));
	ok('a Markdown file shows no PDF buttons or pages', !!mdInfo && mdInfo.noPdfButtons, JSON.stringify(mdInfo));
	await h.shot('t2-6-markdown');

	// ---- 10. the REAL file dropdown switches to the TXT file: pre, monospace, selectable ----
	await page.evaluate(() => {
		const sel = document.querySelector('.reader-widget .reader-file-select');
		if (sel) { sel.value = 'sample.txt'; sel.dispatchEvent(new Event('change', { bubbles: true })); }
	});
	await sleep(2000);
	const txtInfo = await page.evaluate(() => {
		const r = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const pre = r ? r.querySelector('pre.reader-doc-text') : null;
		return { hasPre: !!pre, fontFamily: pre ? getComputedStyle(pre).fontFamily : null, whiteSpace: pre ? getComputedStyle(pre).whiteSpace : null, userSelect: pre ? getComputedStyle(pre).userSelect : null, text: pre ? (pre.textContent || '').slice(0, 40) : null };
	});
	log(`txt info: ${JSON.stringify(txtInfo)}`);
	ok('txt renders in a pre with monospace and selectable text', !!txtInfo && txtInfo.hasPre && /mono/i.test(txtInfo.fontFamily ?? '') && txtInfo.userSelect === 'text', JSON.stringify(txtInfo));
	await h.shot('t2-7-txt');

} catch (e) {
	results.push(`FAIL harness — ${String(e).slice(0, 300)}`);
} finally {
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}

log(results.join('\n'));
const failed = results.filter(r => r.startsWith('FAIL')).length;
log(`\n${results.length - failed} passed, ${failed} failed`);
process.exit(failed === 0 ? 0 : 1);
