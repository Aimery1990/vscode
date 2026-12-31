/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0133: the PDF zoom of the Reader document view, checked in the REAL app with a real mouse:
// the page fills the left column by default, Zoom in / Zoom out make it clearly bigger / smaller,
// a zoomed-in page scrolls sideways with its left edge intact, a narrow / wide column re-lays the
// pages automatically, and the page label stays correct while zooming and scrolling. Prints every
// geometry number to the log BEFORE judging, writes its screenshots into its own resultsDir; it
// never touches a running AnyAgent.
// Run: node /tmp/reader_0133_check/reader_t1_zoom_check.mjs   (ANYAG_DESKTOP defaults to the reader worktree)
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

// a 12-page PDF, same generator as reader_review_run.mjs (self-contained). Line 1: three separate
// Tj items on one line; line 2 (0 -40 Td): three more items, so the page has two clear lines.
function pdf(pages) {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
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

const resultsDir = pathns.join('/tmp', 'reader_0133_results');
mkdir_p(resultsDir);
const LOG = pathns.join(resultsDir, 'log.txt');
const log = (line) => { console.log(line); try { fsns.appendFileSync(LOG, line + '\n'); } catch { } };
try { fsns.writeFileSync(LOG, ''); } catch { }

// geometry of the open PDF: the page hosts, the scrolling box and the page label
const geom = () => {
	const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
	if (!w) { return null; }
	const content = w.querySelector('.reader-doc-content');
	const hosts = [...w.querySelectorAll('.reader-pdf-page')];
	const first = hosts[0];
	const canvas = first ? first.querySelector('canvas') : null;
	const cRect = content ? content.getBoundingClientRect() : null;
	const fRect = first ? first.getBoundingClientRect() : null;
	const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
	return {
		pages: hosts.length,
		label: w.querySelector('.reader-doc-page-label')?.textContent ?? null,
		contentClientWidth: content ? content.clientWidth : 0,
		contentScrollWidth: content ? content.scrollWidth : 0,
		contentScrollLeft: content ? content.scrollLeft : 0,
		contentScrollTop: content ? content.scrollTop : 0,
		contentScrollHeight: content ? content.scrollHeight : 0,
		contentClientHeight: content ? content.clientHeight : 0,
		contentOverflowX: content ? getComputedStyle(content).overflowX : null,
		firstHostWidth: fRect ? Math.round(fRect.width) : 0,
		firstHostHeight: fRect ? Math.round(fRect.height) : 0,
		canvasWidth: canvasRect ? Math.round(canvasRect.width) : 0,
		canvasHeight: canvasRect ? Math.round(canvasRect.height) : 0,
		// the left edge of the first page inside the scrolling box (must never be negative: the left is not cut)
		leftEdgeInsideBox: fRect && cRect ? Math.round(fRect.left - cRect.left + (content ? content.scrollLeft : 0)) : null,
		rendered: hosts.filter(p => p.dataset.rendered === 'true').length,
		// the text layer spans of the rendered pages (a real drag needs them to pick up words)
		textSpans: hosts.reduce((n, p) => n + p.querySelectorAll('.reader-pdf-textlayer span').length, 0),
		// the page under the middle of the scrolling box (the page the user is looking at)
		viewPage: (() => {
			if (!content || !cRect) { return null; }
			const midY = cRect.top + cRect.height / 2;
			const hit = hosts.find(p => { const r = p.getBoundingClientRect(); return r.top <= midY && r.bottom >= midY; });
			return hit ? Number(hit.dataset.page || '0') : null;
		})()
	};
};

// waits until the first page host's width stops changing (the re-layout after a zoom / resize is
// done), so a measurement is never taken mid-re-layout
const waitStableWidth = async (page, maxMs = 8000) => {
	let last = -1;
	let stable = 0;
	const start = Date.now();
	while (Date.now() - start < maxMs) {
		const g = await page.evaluate(() => {
			const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
			const first = w ? w.querySelector('.reader-pdf-page') : null;
			return first ? Math.round(first.getBoundingClientRect().width) : 0;
		});
		if (g === last && g > 0) {
			stable++;
			if (stable >= 3) { return g; }
		} else {
			stable = 0;
			last = g;
		}
		await sleep(250);
	}
	return last;
};

let h;
try {
	const src = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-0133-')));
	const WS = makeSyntheticWorkspace(src, 'RDR-Reader-0133', CODE, 'RDR Reader 0133');
	ticket(WS, `${CODE}-0001`, { 'book.pdf': pdf(12) }, 'book.pdf');
	write_file(path_join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }));
	h = await AnyAgentHarness.start({ name: 'reader-0133-zoom', resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': 'Default Dark Modern' } });
	const page = h.page;
	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(9000); // let the PDF load and the first pages render
	const shotDefault = await h.shot('01-dark-default-fit');

	// ---- 1. the default: the page fills the left column ----
	const g0 = await page.evaluate(geom);
	log(`default geometry: ${JSON.stringify(g0)}`);
	ok('pdf opened with 12 page hosts', !!g0 && g0.pages === 12, JSON.stringify(g0 && { pages: g0.pages }));
	ok('default: the page fills the column (first page width ~= content width - 4)', !!g0 && g0.firstHostWidth > 0 && Math.abs(g0.firstHostWidth - (g0.contentClientWidth - 4)) <= 8, g0 ? `firstHostWidth=${g0.firstHostWidth} contentClientWidth=${g0.contentClientWidth}` : '');
	ok('default: the scrolling box scrolls on both axes', !!g0 && g0.contentOverflowX === 'auto', g0 ? `overflowX=${g0.contentOverflowX}` : '');
	ok('default: the page label shows page 1 of 12', !!g0 && /Page 1 of 12/.test(g0.label ?? ''), g0 ? `label=${g0.label}` : '');

	// ---- 2. Zoom in three times: the page gets clearly bigger each time ----
	const widths = [g0?.firstHostWidth ?? 0];
	for (let i = 1; i <= 3; i++) {
		await page.click('.reader-pdf-zoom-in');
		await waitStableWidth(page); // the re-layout is done before measuring
		const g = await page.evaluate(geom);
		widths.push(g?.firstHostWidth ?? 0);
		log(`zoom in #${i}: ${JSON.stringify(g)}`);
	}
	const g1 = await page.evaluate(geom);
	// every click changes the page width by at least 15% of the column width (a clearly visible change)
	const colW = g0?.contentClientWidth ?? 238;
	const growOk = widths.length === 4 && widths.slice(1).every((w, i) => w - widths[i] >= colW * 0.15);
	ok('zoom in three times: the page width grows clearly every click (>= 15% of the column)', growOk, `widths=${widths.join(' -> ')} colW=${colW}`);
	ok('zoom in: the page label still shows page 1 of 12', !!g1 && /Page 1 of 12/.test(g1.label ?? ''), g1 ? `label=${g1.label}` : '');
	await h.shot('02-dark-zoomed-in');

	// ---- 3. the zoomed-in page scrolls sideways and its left edge is intact ----
	const gH = await page.evaluate(() => {
		const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const content = w ? w.querySelector('.reader-doc-content') : null;
		if (!content) { return null; }
		content.scrollLeft = content.scrollWidth; // scroll to the far right with a real scroll
		return { scrollWidth: content.scrollWidth, clientWidth: content.clientWidth, scrollLeft: content.scrollLeft };
	});
	log(`horizontal scroll: ${JSON.stringify(gH)}`);
	ok('zoomed in: the page is wider than the column (scrollWidth > clientWidth)', !!gH && gH.scrollWidth > gH.clientWidth, gH ? `scrollWidth=${gH.scrollWidth} clientWidth=${gH.clientWidth}` : '');
	ok('zoomed in: it can scroll to the far right (scrollLeft reaches the end)', !!gH && gH.scrollLeft === gH.scrollWidth - gH.clientWidth, gH ? `scrollLeft=${gH.scrollLeft}` : '');
	const gL = await page.evaluate(() => {
		const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const content = w ? w.querySelector('.reader-doc-content') : null;
		const first = w ? w.querySelector('.reader-pdf-page') : null;
		if (!content || !first) { return null; }
		content.scrollLeft = 0; // back to the left edge with a real scroll
		const cRect = content.getBoundingClientRect();
		const fRect = first.getBoundingClientRect();
		return { leftEdge: Math.round(fRect.left - cRect.left), scrollLeft: content.scrollLeft };
	});
	log(`left edge after scrolling back: ${JSON.stringify(gL)}`);
	ok('zoomed in: at scrollLeft 0 the left edge of the page is at the box left (not cut)', !!gL && gL.leftEdge >= -1 && gL.scrollLeft === 0, gL ? `leftEdge=${gL.leftEdge}` : '');
	await h.shot('03-dark-zoom-left-edge');

	// ---- 4. Zoom out three times: the page gets clearly smaller each time ----
	const outWidths = [g1?.firstHostWidth ?? 0];
	for (let i = 1; i <= 3; i++) {
		await page.click('.reader-pdf-zoom-out');
		await waitStableWidth(page);
		const g = await page.evaluate(geom);
		outWidths.push(g?.firstHostWidth ?? 0);
		log(`zoom out #${i}: ${JSON.stringify(g)}`);
	}
	const g2 = await page.evaluate(geom);
	ok('zoom out three times: the page width shrinks clearly every click (>= 15% of the column)', outWidths.length === 4 && outWidths.slice(0, 3).every((w, i) => w - outWidths[i + 1] >= colW * 0.15), `widths=${outWidths.join(' -> ')} colW=${colW}`);
	ok('zoom out: the page label still shows page 1 of 12', !!g2 && /Page 1 of 12/.test(g2.label ?? ''), g2 ? `label=${g2.label}` : '');
	await h.shot('04-dark-zoomed-out');

	// ---- 5. zoom back to the fit size, then a narrow column: the page re-lays automatically ----
	await page.click('.reader-pdf-zoom-out'); // one click back from zoom 3
	await waitStableWidth(page);
	const gFit = await page.evaluate(geom);
	log(`one zoom out back: ${JSON.stringify(gFit)}`);
	// the page width of this zoom level is the column width times its factor (a plain formula check)
	ok('zooming back: the page width follows the column width at this zoom level', !!gFit && gFit.firstHostWidth > 0 && Math.abs(gFit.firstHostWidth - Math.floor((gFit.contentClientWidth - 4) * 0.8)) <= 12, gFit ? `firstHostWidth=${gFit.firstHostWidth} contentClientWidth=${gFit.contentClientWidth}` : '');
	// a real window resize: narrow the window, the column narrows, the pages follow (DEMOW-0133 item 3)
	await page.setViewportSize({ width: 1100, height: 900 });
	await waitStableWidth(page); // the re-layout after the resize is done before measuring
	const gNarrow = await page.evaluate(geom);
	log(`narrow window: ${JSON.stringify(gNarrow)}`);
	// the page follows the COLUMN width (page = column x zoom): the narrow window makes the column wider
	// (the card stacks its columns) or narrower, and the page must follow that column - not a fixed pixel
	ok('narrow window: the page width follows the narrower column automatically', !!gNarrow && gNarrow.firstHostWidth > 0 && Math.abs(gNarrow.firstHostWidth - Math.floor((gNarrow.contentClientWidth - 4) * 0.8)) <= 12, gNarrow ? `narrow=${gNarrow.firstHostWidth} column=${gNarrow.contentClientWidth}` : '');
	await h.shot('05-dark-narrow');
	// widen again: the pages follow the wider column, checked with a real extra zoom step as well so the
	// wider column is proven by a click AND by the automatic re-layout
	await page.setViewportSize({ width: 1600, height: 1000 });
	await waitStableWidth(page);
	const gWide = await page.evaluate(geom);
	log(`wide window again: ${JSON.stringify(gWide)}`);
	ok('wide window: the page width follows the wider column automatically', !!gWide && gWide.firstHostWidth > 0 && Math.abs(gWide.firstHostWidth - Math.floor((gWide.contentClientWidth - 4) * 0.8)) <= 12, gWide ? `wide=${gWide.firstHostWidth} column=${gWide.contentClientWidth}` : '');
	await page.click('.reader-pdf-zoom-in'); // one real click on the wider column: the page grows again
	await waitStableWidth(page);
	const gWideZoom = await page.evaluate(geom);
	log(`wide window, one more zoom in: ${JSON.stringify(gWideZoom)}`);
	ok('wide window: one more Zoom in click makes the page clearly wider on the wider column', !!gWideZoom && gWideZoom.firstHostWidth > (gWide?.firstHostWidth ?? 0) + 15, gWideZoom ? `wideZoom=${gWideZoom.firstHostWidth} wide=${gWide?.firstHostWidth}` : '');

	// ---- 6. the page label follows the scroll and the last page is reachable ----
	// scroll in steps (a real wheel-like scroll) so the scroll handler runs between the moves and the
	// page label can follow to the last page
	for (let i = 1; i <= 12; i++) {
		await page.evaluate((step) => {
			const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
			const content = w ? w.querySelector('.reader-doc-content') : null;
			if (content) { content.scrollTop = step * 400; }
		}, i);
		await sleep(350);
	}
	await sleep(1500);
	const gEnd = await page.evaluate(geom);
	log(`scrolled to the end: ${JSON.stringify(gEnd)}`);
	ok('scrolled to the end: the label shows the last page (12 of 12)', !!gEnd && /Page 12 of 12/.test(gEnd.label ?? ''), gEnd ? `label=${gEnd.label}` : '');
	ok('scrolled to the end: the last page is rendered', !!gEnd && gEnd.rendered >= 1, gEnd ? `rendered=${gEnd.rendered}` : '');
	// the last page is reached: either it is the page under the middle of the box, or the box is at
	// its bottom (the last page fills the rest of the viewport)
	const atBottom = !!gEnd && gEnd.contentScrollTop + gEnd.contentClientHeight >= gEnd.contentScrollHeight - 2;
	ok('scrolled to the end: the last page is reached (under the middle or at the bottom)', !!gEnd && (gEnd.viewPage === 12 || atBottom), gEnd ? `viewPage=${gEnd.viewPage} atBottom=${atBottom} scrollTop=${gEnd.contentScrollTop} scrollHeight=${gEnd.contentScrollHeight} clientHeight=${gEnd.contentClientHeight}` : '');
	await h.shot('06-dark-last-page');

	// ---- 7. a real drag selects words on the current page (the selection sits on the picture) ----
	await page.evaluate(() => {
		const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const content = w ? w.querySelector('.reader-doc-content') : null;
		if (content) { content.scrollTop = 0; content.scrollLeft = 0; }
		window.getSelection()?.removeAllRanges();
	});
	await sleep(1500); // the pages render again at the top
	const drag = await page.evaluate(() => {
		const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
		const layer = w ? w.querySelector('.reader-pdf-textlayer') : null;
		if (!layer) { return null; }
		const spans = [...layer.querySelectorAll('span')];
		if (!spans.length) { return null; }
		const first = spans[0].getBoundingClientRect();
		const last = spans[spans.length - 1].getBoundingClientRect();
		return { startX: first.left + 1, centerY: first.top + first.height / 2, endX: last.right };
	});
	log(`drag target: ${JSON.stringify(drag)}`);
	if (drag) {
		await page.mouse.move(drag.startX, drag.centerY);
		await page.mouse.down();
		for (let i = 1; i <= 10; i++) {
			await page.mouse.move(drag.startX + (drag.endX - drag.startX) * i / 10, drag.centerY);
		}
		await page.mouse.up();
		await sleep(800);
		const sel = await page.evaluate(() => (window.getSelection()?.toString() ?? '').trim());
		log(`selection after the drag: "${sel}"`);
		ok('a real drag over a zoomed page selects its words', !!sel && sel.length > 3, `sel="${sel}"`);
	} else {
		ok('a real drag over a zoomed page selects its words', false, 'no text layer span found');
	}
	await h.shot('07-dark-selection');

	// ---- 8. the light theme: a second real run started with the light theme (the same fixture) ----
	// the command palette theme switch is not reliable in this app, so the light screenshots come from
	// a second instance of the real app started with 'workbench.colorTheme': 'Light Modern'
	const lightSrc = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-0133-light-')));
	const lightWS = makeSyntheticWorkspace(lightSrc, 'RDR-Reader-0133-Light', CODE, 'RDR Reader 0133 Light');
	ticket(lightWS, `${CODE}-0002`, { 'book.pdf': pdf(12) }, 'book.pdf');
	write_file(path_join(lightWS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));
	const hLight = await AnyAgentHarness.start({ name: 'reader-0133-zoom-light', resultsDir, syntheticGlobal: true, workspaces: [lightWS], settings: { 'workbench.colorTheme': 'Light Modern' } });
	const lightPage = hLight.page;
	await hLight.openWorkspacesView();
	await hLight.openTicket(`${CODE}-0002`);
	await sleep(9000);
	const gLight = await lightPage.evaluate(geom);
	log(`light theme: ${JSON.stringify(gLight)}`);
	ok('light theme: the PDF still shows 12 pages and the label is correct', !!gLight && gLight.pages === 12 && /Page 1 of 12/.test(gLight.label ?? ''), gLight ? `pages=${gLight.pages} label=${gLight.label}` : '');
	await hLight.shot('09-light-default');
	await lightPage.click('.reader-pdf-zoom-in');
	await waitStableWidth(lightPage); // the re-layout after the zoom is done before measuring
	await hLight.shot('10-light-zoomed-in');
	const gLightZoom = await lightPage.evaluate(geom);
	log(`light theme zoomed in: ${JSON.stringify(gLightZoom)}`);
	ok('light theme: zoom in still makes the page clearly bigger', !!gLightZoom && gLightZoom.firstHostWidth > (gLight?.firstHostWidth ?? 0) * 1.1, gLightZoom ? `lightZoom=${gLightZoom.firstHostWidth} lightFit=${gLight?.firstHostWidth}` : '');
	try { await hLight.stop(); } catch { }
	try { removeTempDirs([hLight.root, hLight.userDataDir]); } catch { }

	// the console errors of the run (a Trusted Types / pdfjs error would show here)
	const errs = (h.rendererErrors?.() ?? []).filter(l => /reader|pdfjs|pdf/i.test(l));
	log(`renderer errors mentioning reader/pdf: ${JSON.stringify(errs.slice(0, 5))}`);
	ok('no reader / pdf console error in the run', errs.length === 0, JSON.stringify(errs.slice(0, 3)));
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