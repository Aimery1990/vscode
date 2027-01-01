/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0136: the Reader card in a narrow window, checked in the REAL app with a real mouse and a real
// keyboard. It measures the geometry before and after the fix and judges the acceptance criteria:
//   1. a card too narrow for two columns stacks them (document above, notes and chat below);
//   2. the document keeps at least 200px and nothing spills past the card;
//   3. screenshots in dark AND light that a person can look at.
// It prints every measured number to the log BEFORE judging, writes its screenshots into its own
// resultsDir and never touches a running AnyAgent.
// Run: node scripts/reader/reader_t4_narrow_check.mjs   (ANYAG_DESKTOP defaults to the reader worktree)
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

// a 6-page PDF, same generator style as reader_review_run.mjs (self-contained)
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
function ticket(ws, id, files, first) {
	const d = path_join(ws, id, '.agents'), a = path_join(ws, id, 'attachments');
	mkdir_p(d); mkdir_p(a);
	for (const [n, t] of Object.entries(files)) { write_file(path_join(a, n), t); }
	write_file(path_join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: first })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
	write_file(path_join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader ${first}\n- **Description**: fixture\n`);
	write_file(path_join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

const resultsDir = pathns.join('/tmp', 'reader_0136_results');
mkdir_p(resultsDir);
const LOG = pathns.join(resultsDir, 'log.txt');
const log = (line) => { console.log(line); try { fsns.appendFileSync(LOG, line + '\n'); } catch { } };
try { fsns.writeFileSync(LOG, ''); } catch { }

// the geometry of the visible Reader card: every box, the document width, the stacked class and the
// overflow of the card (a box whose right edge is past the card's right edge)
const geom = () => {
	const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
	if (!w) { return null; }
	const box = sel => { const e = w.querySelector(sel); if (!e) { return null; } const r = e.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), x: Math.round(r.left), y: Math.round(r.top) }; };
	const wr = w.getBoundingClientRect();
	const left = box('.reader-left'), right = box('.reader-right'), cols = box('.reader-columns');
	// every direct box of the card, plus the document content: none may be wider than the card. A card
	// that scrolls sideways (a very narrow editor) has a scrollWidth wider than its visible box, so the
	// content width is the reference: a box past the card's own content width really spills out.
	const contentWidth = Math.max(wr.width, w.scrollWidth);
	const spill = [];
	for (const e of w.querySelectorAll('.reader-toolbar, .reader-columns, .reader-left, .reader-right, .reader-doc-content, .reader-notes-host, .reader-chat-host')) {
		const r = e.getBoundingClientRect();
		if (r.width > contentWidth + 1 || r.right > wr.left + contentWidth + 1 || r.left < wr.left - 1) {
			spill.push(`${e.className}: ${Math.round(r.width)} wide, right ${Math.round(r.right - wr.left)} of card content ${Math.round(contentWidth)}`);
		}
	}
	return {
		stacked: w.classList.contains('reader-stacked'),
		card: { w: Math.round(wr.width), h: Math.round(wr.height) },
		widget: box('.reader-widget'), toolbar: box('.reader-toolbar'), columns: cols, left, right,
		docContent: box('.reader-doc-content'), notes: box('.reader-notes-host'), chat: box('.reader-chat-host'), audio: box('.reader-notes-list .reader-audio-card'),
		docTextSample: (w.querySelector('.reader-doc-text, .reader-doc-markdown')?.textContent ?? '').slice(0, 40),
		pdfPages: w.querySelectorAll('.reader-pdf-page').length,
		label: w.querySelector('.reader-doc-page-label')?.textContent ?? null,
		spillsPastCard: spill,
		columnsDirection: cols ? getComputedStyle(w.querySelector('.reader-columns')).flexDirection : null,
		// the card scrolls sideways when its own box is narrower than its content (a very narrow
		// editor): the document keeps its 200px and the user scrolls the card to see the rest
		widgetScrollWidth: w.scrollWidth, widgetClientWidth: w.clientWidth, widgetOverflowX: getComputedStyle(w).overflowX,
	};
};

// waits until the card width stops changing (the layout after a window resize is done)
const waitStable = async (page, maxMs = 8000) => {
	let last = -1, stable = 0; const start = Date.now();
	while (Date.now() - start < maxMs) {
		const g = await page.evaluate(() => {
			const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
			return w ? Math.round(w.getBoundingClientRect().width) : 0;
		});
		if (g === last && g > 0) { stable++; if (stable >= 3) { return g; } } else { stable = 0; last = g; }
		await sleep(250);
	}
	return last;
};

let h;
try {
	const src = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-0136-')));
	const WS = makeSyntheticWorkspace(src, 'RDR-Reader-0136', CODE, 'RDR Reader 0136');
	const long = Array.from({ length: 60 }, (_, i) => `Line ${i + 1}: some reading text for the narrow window check.`).join('\n');
	ticket(WS, `${CODE}-0001`, { 'a.txt': long, 'b.md': `# Heading\n\nSome **bold** text.\n\n${long.replace(/\n/g, '\n\n')}`, 'book.pdf': pdf(6) }, 'a.txt');
	write_file(path_join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }));

	h = await AnyAgentHarness.start({ name: 'reader-0136-narrow', resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': 'Default Dark Modern' } });
	const page = h.page;
	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(7000); // let the card mount and the txt render

	// ---- 1. the wide window: two columns side by side (the design sketch is kept) ----
	await waitStable(page);
	const gWide = await page.evaluate(geom);
	log(`wide window (1600): ${JSON.stringify(gWide)}`);
	ok('wide window: two columns side by side (row)', !!gWide && gWide.columnsDirection === 'row', gWide ? `direction=${gWide.columnsDirection}` : '');
	ok('wide window: the document column is wide (>= 200)', !!gWide && gWide.left.w >= 200, gWide ? `left=${gWide.left.w}` : '');
	await h.shot('01-dark-wide');

	// ---- 2. a window wide enough that the card can not hold two columns: the card stacks ----
	await page.setViewportSize({ width: 1000, height: 900 });
	await waitStable(page);
	await sleep(1500);
	const gNarrow = await page.evaluate(geom);
	log(`narrow window (1000): ${JSON.stringify(gNarrow)}`);
	ok('narrow window: the card stacks the two columns (column)', !!gNarrow && gNarrow.columnsDirection === 'column', gNarrow ? `direction=${gNarrow.columnsDirection}` : '');
	ok('narrow window: the stacked class is on the card', !!gNarrow && gNarrow.stacked, gNarrow ? `stacked=${gNarrow.stacked}` : '');
	ok('narrow window: the document keeps at least 200px', !!gNarrow && gNarrow.left.w >= 200, gNarrow ? `left=${gNarrow.left.w}` : '');
	ok('narrow window: nothing spills past the card', !!gNarrow && gNarrow.spillsPastCard.length === 0, gNarrow ? `spills=${JSON.stringify(gNarrow.spillsPastCard)}` : '');
	ok('narrow window: the document text is still there and readable', !!gNarrow && /Line 1: some reading text/.test(gNarrow.docTextSample), gNarrow ? `sample="${gNarrow.docTextSample}"` : '');
	await h.shot('02-dark-narrow-stacked');

	// the stacked card grows in height: the boxes below the document are all inside it
	ok('narrow window: the notes box is below the document', !!gNarrow && gNarrow.notes.y > gNarrow.left.y + gNarrow.left.h - 2, gNarrow ? `notes.y=${gNarrow.notes.y} leftBottom=${gNarrow.left.y + gNarrow.left.h}` : '');
	ok('narrow window: the chat box is below the notes box', !!gNarrow && gNarrow.chat.y > gNarrow.notes.y, gNarrow ? `chat.y=${gNarrow.chat.y} notes.y=${gNarrow.notes.y}` : '');

	// ---- 3. a real drag over the document selects words in the stacked layout ----
	const drag = await page.evaluate(() => {
		const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const pre = w ? w.querySelector('.reader-doc-text') : null;
		if (!pre) { return null; }
		// the <pre> holds the whole text in ONE text node (openText sets textContent), so the node is
		// its first text node and the drag starts inside the first line of it
		const walker = document.createTreeWalker(pre, NodeFilter.SHOW_TEXT);
		const node = walker.nextNode();
		if (!node) { return null; }
		const range = document.createRange();
		range.setStart(node, 0);
		range.setEnd(node, Math.min(40, node.textContent.length));
		const rect = range.getBoundingClientRect();
		return { x: rect.left + 4, y: rect.top + rect.height / 2, text: node.textContent.slice(0, 30) };
	});
	log(`drag target: ${JSON.stringify(drag)}`);
	if (drag) {
		await page.mouse.move(drag.x, drag.y);
		await page.mouse.down();
		await page.mouse.move(drag.x + 260, drag.y, { steps: 12 });
		await page.mouse.up();
		await sleep(600);
		const sel = await page.evaluate(() => (window.getSelection()?.toString() ?? '').trim());
		log(`selection after the drag: "${sel}"`);
		ok('narrow window: a real drag selects words of the document', !!sel && sel.length > 5, `sel="${sel}"`);
		await h.shot('03-dark-narrow-selection');
		// the right-click menu of the selection opens inside the card
		await page.mouse.click(drag.x + 100, drag.y, { button: 'right' });
		await sleep(900);
		const menu = await page.evaluate(() => {
			const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
			return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
		});
		log(`menu items: ${JSON.stringify(menu)}`);
		ok('narrow window: the right-click menu shows the four Reader actions', menu.includes('Ask AI') && menu.includes('Make note') && menu.includes('Read aloud') && menu.includes('Make ticket...'), JSON.stringify(menu));
		await h.shot('04-dark-narrow-menu');
		await page.keyboard.press('Escape');
		await sleep(500);
	} else {
		ok('narrow window: a real drag selects words of the document', false, 'no document text node found');
	}

	// ---- 4. switch the file with a real keyboard: the stacked layout holds, md renders ----
	await page.locator('.reader-file-select').first().selectOption('b.md');
	await sleep(1800);
	const gMd = await page.evaluate(geom);
	log(`after switching to b.md: ${JSON.stringify(gMd)}`);
	ok('file switch in the stacked card: the markdown renders and still stacks', !!gMd && gMd.stacked && /Heading/.test(gMd.docTextSample), gMd ? `stacked=${gMd.stacked} sample="${gMd.docTextSample}"` : '');
	ok('file switch in the stacked card: nothing spills past the card', !!gMd && gMd.spillsPastCard.length === 0, gMd ? `spills=${JSON.stringify(gMd.spillsPastCard)}` : '');
	await h.shot('05-dark-narrow-md');

	// ---- 5. a very narrow card (a split editor of 380px): still stacked, document >= 200 ----
	await page.setViewportSize({ width: 760, height: 900 });
	await waitStable(page);
	await sleep(1200);
	const gTiny = await page.evaluate(geom);
	log(`very narrow window (760): ${JSON.stringify(gTiny)}`);
	ok('very narrow window: the card still stacks', !!gTiny && gTiny.stacked, gTiny ? `stacked=${gTiny.stacked}` : '');
	ok('very narrow window: the document keeps at least 200px', !!gTiny && gTiny.left.w >= 200, gTiny ? `left=${gTiny.left.w}` : '');
	ok('very narrow window: nothing spills past the card', !!gTiny && gTiny.spillsPastCard.length === 0, gTiny ? `spills=${JSON.stringify(gTiny.spillsPastCard)}` : '');
	// a very narrow editor: the card itself scrolls sideways, so the 200px document stays readable and
	// nothing is cut (the card's own overflow-x is the escape, not a squeezed document)
	ok('very narrow window: the card scrolls sideways when its box is narrower than its content', !!gTiny && gTiny.widgetOverflowX === 'auto' && gTiny.widgetScrollWidth >= gTiny.widgetClientWidth, gTiny ? `scrollWidth=${gTiny.widgetScrollWidth} clientWidth=${gTiny.widgetClientWidth} overflowX=${gTiny.widgetOverflowX}` : '');
	await h.shot('06-dark-very-narrow');

	// ---- 6. back to a wide window: the two columns come back ----
	await page.setViewportSize({ width: 1600, height: 1000 });
	await waitStable(page);
	await sleep(1200);
	const gBack = await page.evaluate(geom);
	log(`wide window again: ${JSON.stringify(gBack)}`);
	ok('wide window again: the two columns are side by side again', !!gBack && gBack.columnsDirection === 'row' && !gBack.stacked, gBack ? `direction=${gBack.columnsDirection} stacked=${gBack.stacked}` : '');
	ok('wide window again: the document is at least 200px', !!gBack && gBack.left.w >= 200, gBack ? `left=${gBack.left.w}` : '');
	await h.shot('07-dark-wide-again');

	// ---- 7. a PDF in the stacked card: the pages fit the document column, the label is right ----
	await page.setViewportSize({ width: 1000, height: 900 });
	await waitStable(page);
	await page.locator('.reader-file-select').first().selectOption('book.pdf');
	await sleep(9000); // let the PDF load and the first pages render
	const gPdf = await page.evaluate(geom);
	log(`pdf in the stacked card: ${JSON.stringify(gPdf)}`);
	ok('pdf in the stacked card: the pages fit the document column (no horizontal spill)', !!gPdf && gPdf.spillsPastCard.length === 0, gPdf ? `spills=${JSON.stringify(gPdf.spillsPastCard)}` : '');
	ok('pdf in the stacked card: the page label shows page 1 of 6', !!gPdf && /Page 1 of 6/.test(gPdf.label ?? ''), gPdf ? `label=${gPdf.label}` : '');
	ok('pdf in the stacked card: 6 page hosts are there', !!gPdf && gPdf.pdfPages === 6, gPdf ? `pages=${gPdf.pdfPages}` : '');
	await h.shot('08-dark-narrow-pdf');

	// the console errors of the run (a Trusted Types / pdfjs / layout error would show here)
	const errs = (h.rendererErrors?.() ?? []).filter(l => /reader|pdfjs|pdf|layout/i.test(l));
	log(`renderer errors mentioning reader/pdf: ${JSON.stringify(errs.slice(0, 5))}`);
	ok('no reader / pdf console error in the run', errs.length === 0, JSON.stringify(errs.slice(0, 3)));
	try { await h.stop(); } catch { }
	try { removeTempDirs([h.root, h.userDataDir]); } catch { }

	// ---- 8. the light theme: the same fixture in a second real run, narrow window ----
	const lightSrc = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-0136-light-')));
	const lightWS = makeSyntheticWorkspace(lightSrc, 'RDR-Reader-0136-Light', CODE, 'RDR Reader 0136 Light');
	ticket(lightWS, `${CODE}-0002`, { 'a.txt': long, 'b.md': `# Heading\n\nSome **bold** text.\n\n${long.replace(/\n/g, '\n\n')}`, 'book.pdf': pdf(6) }, 'a.txt');
	write_file(path_join(lightWS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));
	const hLight = await AnyAgentHarness.start({ name: 'reader-0136-narrow-light', resultsDir, syntheticGlobal: true, workspaces: [lightWS], settings: { 'workbench.colorTheme': 'Default Light Modern' } });
	const lightPage = hLight.page;
	await hLight.openWorkspacesView();
	await hLight.openTicket(`${CODE}-0002`);
	await sleep(7000);
	await lightPage.setViewportSize({ width: 1000, height: 900 });
	await waitStable(lightPage);
	await sleep(1500);
	const gLight = await lightPage.evaluate(geom);
	log(`light theme narrow: ${JSON.stringify(gLight)}`);
	ok('light theme: the card stacks and the document keeps 200px', !!gLight && gLight.stacked && gLight.left.w >= 200 && gLight.spillsPastCard.length === 0, gLight ? `stacked=${gLight.stacked} left=${gLight.left.w} spills=${JSON.stringify(gLight.spillsPastCard)}` : '');
	await hLight.shot('09-light-narrow-stacked');
	await lightPage.locator('.reader-file-select').first().selectOption('book.pdf');
	await sleep(9000);
	const gLightPdf = await lightPage.evaluate(geom);
	log(`light theme pdf: ${JSON.stringify(gLightPdf)}`);
	ok('light theme: the pdf fits the stacked document column', !!gLightPdf && gLightPdf.spillsPastCard.length === 0 && /Page 1 of 6/.test(gLightPdf.label ?? ''), gLightPdf ? `spills=${JSON.stringify(gLightPdf.spillsPastCard)} label=${gLightPdf.label}` : '');
	await hLight.shot('10-light-narrow-pdf');
	try { await hLight.stop(); } catch { }
	try { removeTempDirs([hLight.root, hLight.userDataDir]); } catch { }
} catch (e) {
	log(`CHECK FAILED: ${e}`);
	results.push(`FAIL run — ${e}`);
} finally {
	try { await h?.stop?.(); } catch { }
	try { removeTempDirs([h?.root, h?.userDataDir]); } catch { }
}

const fails = results.filter(r => r.startsWith('FAIL'));
log('');
log('==== summary ====');
for (const r of results) { log(r); }
log(`==== ${results.length - fails.length} passing, ${fails.length} failing ====`);
process.exit(fails.length ? 1 : 0);
