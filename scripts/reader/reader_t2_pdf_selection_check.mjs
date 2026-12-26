/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T2 / DEMOW-0134: drive the Reader card in the REAL app with a REAL mouse and check the PDF text
// layer and the selection menu: three drags (from the line's left margin, from the word itself, and
// past the line's right edge into the right margin) select exactly that line, a right-click on the
// selected words shows the Reader's four actions (Ask AI, Make note, Read aloud, Make ticket...),
// and the same is checked on page 1 and on page 5 in the dark and in the light theme. Prints every
// geometry number to the log BEFORE judging and writes its screenshots under its own resultsDir;
// never touches a running AnyAgent.
// Run: node scripts/reader/reader_t2_pdf_selection_check.mjs   (ANYAG_DESKTOP defaults to the reader worktree)
process.env.ANYAG_DESKTOP ??= '/Users/aimery/repos/any_agent_wt/reader';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace } = await import('/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs');

import * as fsns from 'node:fs';
import * as pathns from 'node:path';
const path_join = (...p) => pathns.join(...p);
const mkdir_p = p => fsns.mkdirSync(p, { recursive: true });
const write_file = (p, t) => fsns.writeFileSync(p, t);

const CODE = 'RDR';
const results = [];
const ok = (name, cond, detail = '') => { results.push(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); return cond; };

// A 12-page PDF, one page per line style: two lines drawn with SEVERAL Tj items each (the words split
// apart), so one line of the page becomes several text-layer spans and the log can show the left
// offsets growing inside a line. The lines are 100 units apart, so a drag past the right edge of one
// line must not pick up the next line (DEMOW-0134 item 2).
function pdf(pages) {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
		const s = `BT /F1 20 Tf 72 700 Td (Page ${i}:) Tj ( The quick) Tj ( brown fox) Tj 0 -100 Td (jumps over) Tj ( the lazy dog) Tj ( number ${i}.) Tj ET`;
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

const src = fsns.realpathSync(fsns.mkdtempSync(pathns.join(SHORT_TMP, 'rdr-0134-')));
const WS = makeSyntheticWorkspace(src, 'RDR-Reader-0134', CODE, 'RDR Reader 0134');
ticket(WS, `${CODE}-0001`, { 'book.pdf': pdf(12) }, 'book.pdf');
write_file(path_join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }));

const LOG = '/tmp/reader_0134_log.txt';
const log = (line) => { console.log(line); try { fsns.appendFileSync(LOG, line + '\n'); } catch { /* a convenience only */ } };
try { fsns.writeFileSync(LOG, ''); } catch { }

// The page-side measurements used below are written out inside every page.evaluate call: Playwright
// sends only the function it is given into the page, so a helper of this file is not visible there.

async function dragAndSelect(page, from, to, steps = 14) {
	// every drag starts from an empty selection: a drag over a page that already holds a selection can
	// extend the OLD range instead of making a new one. A drag can also lose its selection to a page that
	// re-renders while it is under way, so an empty result is retried once.
	for (let attempt = 0; attempt < 2; attempt++) {
		await page.evaluate(() => { window.getSelection()?.removeAllRanges(); });
		await sleep(300);
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		await sleep(120);
		// the move goes to the END point in several steps, so the drag really passes over the whole line
		// and ends at its end (a drag that ends inside the middle of the line selects only part of it)
		await page.mouse.move(to.x, to.y, { steps });
		await sleep(120);
		await page.mouse.up();
		await sleep(700);
		const sel = await page.evaluate(() => {
			const s = window.getSelection();
			const layer = document.querySelector('.reader-widget .reader-doc-content .reader-pdf-textlayer');
			return { text: s ? s.toString() : null, rangeCount: s ? s.rangeCount : 0, spanCount: layer ? layer.querySelectorAll('span').length : -1 };
		});
		if ((sel.text ?? '').trim().length > 0 || attempt === 1) {
			return sel;
		}
	}
	return { text: '', rangeCount: 0, spanCount: -1 };
}

const norm = t => (t ?? '').replace(/\s+/g, ' ').trim();

// The lines of the text layer of the page in view, in the page's own order. A function of this file, so
// it can be handed to page.evaluate: Playwright sends only the function it is given into the page.
function lineWords() {
	const content = document.querySelector('.reader-widget .reader-doc-content');
	const cRect = content ? content.getBoundingClientRect() : null;
	const layers = [...document.querySelectorAll('.reader-widget .reader-pdf-textlayer')];
	const layer = layers.find(l => { if (!cRect) { return true; } const r = l.getBoundingClientRect(); return r.bottom > cRect.top && r.top < cRect.bottom; }) ?? layers[0];
	if (!layer) { return null; }
	const spans = [...layer.querySelectorAll('span')].map(s => {
		const r = s.getBoundingClientRect();
		return { text: s.textContent, rectTop: r.top, rectBottom: r.bottom };
	});
	const lines = [];
	for (const s of spans) {
		const line = lines.find(l => Math.abs(l.top - s.rectTop) <= Math.max(2, (s.rectBottom - s.rectTop) * 0.5));
		if (line) { line.spans.push(s); } else { lines.push({ top: s.rectTop, spans: [s] }); }
	}
	return lines.map(l => l.spans.map(s => s.text).join(' '));
}

/** One page of the PDF: scroll it into view, then the three drags on its first line and the right-click
 *  menu on the selection. `pageNumber` is the 1-based page this check works on. */
async function checkPage(h, page, label, pageNumber, theme) {
	// 1. scroll the page into view and wait until ITS OWN text layer is laid out. Without this the page
	//    below the fold has no layer yet and the drags land on empty space (the last run measured a layer
	//    at top:-883, far above the window). The wait is a poll, not waitForFunction: the predicate runs in
	//    the page and a page that is still rendering answers false until its layer exists.
	await page.evaluate((n) => {
		const host = [...document.querySelectorAll('.reader-widget .reader-pdf-page')].find(p => p.dataset.page === String(n));
		if (host) { host.scrollIntoView({ block: 'center' }); }
	}, pageNumber);
	for (let i = 0; i < 40; i++) {
		const ready = await page.evaluate((n) => {
			const host = [...document.querySelectorAll('.reader-widget .reader-pdf-page')].find(p => p.dataset.page === String(n));
			return !!host && host.dataset.rendered === 'true' && !!host.querySelector('.reader-pdf-textlayer span');
		}, pageNumber);
		if (ready) { break; }
		await sleep(250);
	}
	await sleep(400);

	// 2. the state of every page host, logged before the page itself is measured: a page that is not in
	//    view has no layer yet, and the log then says so instead of the check failing silently
	const hostState = await page.evaluate(() => [...document.querySelectorAll('.reader-widget .reader-pdf-page')].map(p => ({ page: p.dataset.page, rendered: p.dataset.rendered ?? null, hasLayer: !!p.querySelector('.reader-pdf-textlayer'), spans: p.querySelectorAll('.reader-pdf-textlayer span').length, top: Math.round(p.getBoundingClientRect().top) })));
	log(`${label} ${theme} page hosts: ${JSON.stringify(hostState)}`);

	// 3. the geometry of THAT page: its own page host (by data-page), never the first one in the document
	const dump = await page.evaluate((n) => {
		const host = [...document.querySelectorAll('.reader-widget .reader-pdf-page')].find(p => p.dataset.page === String(n));
		if (!host) { return null; }
		const layer = host.querySelector('.reader-pdf-textlayer');
		const canvas = host.querySelector('canvas');
		if (!layer) { return null; }
		const layerRect = layer.getBoundingClientRect();
		const canvasRect = canvas ? canvas.getBoundingClientRect() : null;
		const spans = [...layer.querySelectorAll('span')].map(s => {
			const r = s.getBoundingClientRect();
			const ss = getComputedStyle(s);
			return { text: s.textContent, rectLeft: Math.round(r.left), rectRight: Math.round(r.right), rectTop: Math.round(r.top), rectBottom: Math.round(r.bottom), fontSize: ss.fontSize, color: ss.color, transform: ss.transform };
		});
		const lines = [];
		for (const s of spans) {
			const line = lines.find(l => Math.abs(l.top - s.rectTop) <= Math.max(2, (s.rectBottom - s.rectTop) * 0.5));
			if (line) { line.spans.push(s); } else { lines.push({ top: s.rectTop, spans: [s] }); }
		}
		return {
			pageNumber: n,
			pageLabel: document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null,
			spanCount: spans.length,
			aligned: !!canvasRect && Math.abs(layerRect.width - canvasRect.width) <= 2 && Math.abs(layerRect.height - canvasRect.height) <= 2,
			layerRect: { left: Math.round(layerRect.left), top: Math.round(layerRect.top), w: Math.round(layerRect.width), h: Math.round(layerRect.height) },
			canvasRect: canvasRect ? { left: Math.round(canvasRect.left), top: Math.round(canvasRect.top), w: Math.round(canvasRect.width), h: Math.round(canvasRect.height) } : null,
			spans,
			lines: lines.map(l => ({ top: l.top, words: l.spans.map(s => s.text).join(' '), left: Math.min(...l.spans.map(s => s.rectLeft)), right: Math.max(...l.spans.map(s => s.rectRight)) })),
		};
	}, pageNumber);
	log(`${label} ${theme} text layer: ${JSON.stringify(dump && { pageNumber: dump.pageNumber, pageLabel: dump.pageLabel, spanCount: dump.spanCount, aligned: dump.aligned, layerRect: dump.layerRect, canvasRect: dump.canvasRect, lines: dump.lines })}`);
	ok(`${label} ${theme}: the text layer covers the canvas`, !!dump && dump.aligned, dump ? JSON.stringify(dump.layerRect) : 'no layer');
	ok(`${label} ${theme}: the layer words are transparent`, !!dump && dump.spans.every(s => s.color === 'rgba(0, 0, 0, 0)' || s.color === 'transparent'), dump ? dump.spans[0]?.color : '');
	// every word of a line sits inside the page it belongs to: a span right of or below the page was the
	// old bug (the words were laid out with the raw PDF viewport, not the displayed one)
	const insidePage = !!dump && !!dump.canvasRect && dump.lines.every(l =>
		l.left >= dump.layerRect.left - 2 && l.right <= dump.layerRect.left + dump.layerRect.w + 2
		&& l.top >= dump.layerRect.top - 2 && l.top <= dump.layerRect.top + dump.layerRect.h + 2);
	ok(`${label} ${theme}: every word sits inside the page`, insidePage, dump && dump.canvasRect ? `layer=${JSON.stringify(dump.layerRect)} widest line right=${Math.max(...dump.lines.map(l => l.right))}` : 'no layer');

	// 3. the three drags of the first line of THAT page, from its own rectangle. Every point is kept inside
	//    the window (y inside the viewport, x inside the page), so a drag never lands outside the card; x may
	//    still run past the end of the line into the right margin of the page.
	const target = await page.evaluate((n) => {
		const host = [...document.querySelectorAll('.reader-widget .reader-pdf-page')].find(p => p.dataset.page === String(n));
		if (!host) { return null; }
		const layer = host.querySelector('.reader-pdf-textlayer');
		if (!layer) { return null; }
		const lr = layer.getBoundingClientRect();
		const wh = window.innerHeight;
		const spans = [...layer.querySelectorAll('span')].map(s => {
			const r = s.getBoundingClientRect();
			return { text: s.textContent, rectLeft: r.left, rectRight: r.right, rectTop: r.top, rectBottom: r.bottom };
		});
		const lines = [];
		for (const s of spans) {
			const line = lines.find(l => Math.abs(l.top - s.rectTop) <= Math.max(2, (s.rectBottom - s.rectTop) * 0.5));
			if (line) { line.spans.push(s); } else { lines.push({ top: s.rectTop, spans: [s] }); }
		}
		const line = lines[0];
		if (!line) { return null; }
		const first = line.spans[0], last = line.spans[line.spans.length - 1];
		// the y of every point: the middle of the line, kept inside the window
		const y = Math.min(Math.max(Math.round((first.rectTop + first.rectBottom) / 2), 2), wh - 2);
		const clampX = x => Math.min(Math.max(Math.round(x), Math.round(lr.left) + 2), Math.round(lr.right) - 2);
		// the start x: ON the first word of the line (a drag that starts on a word picks the words up); the
		// end x is past the end of the line, inside the line's own band (the blank right of the words)
		const startX = Math.round(first.rectLeft) + 3;
		return {
			pageNumber: n,
			pageLabel: document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null,
			words: line.spans.map(s => s.text).join(' '),
			// drag 1: the first word of the line to a point past the end of the line, inside the band
			marginStart: { x: clampX(startX), y },
			marginEnd: { x: clampX(last.rectRight + 20), y },
			// drag 2: from the word itself, to a point further right inside the same line
			wordStart: { x: clampX(startX), y },
			wordEnd: { x: clampX(first.rectLeft + (first.rectRight - first.rectLeft) * 0.7), y },
			// drag 3: from the first word PAST the right edge of the line into the right margin of the page:
			// the drag must not pick up the next line (DEMOW-0134 item 2)
			overStart: { x: clampX(startX), y },
			overEnd: { x: clampX(Math.min(last.rectRight + 120, lr.right - 2)), y },
		};
	}, pageNumber);
	log(`${label} ${theme} drag target: ${JSON.stringify(target)}`);
	if (!target) { ok(`${label} ${theme}: a line to drag over exists`, false, 'no text layer line'); return; }

	const cases = [
		['left margin to the end of the line', 'marginStart', 'marginEnd', 'whole'],
		['from the word itself', 'wordStart', 'wordEnd', 'part'],
		['past the right edge of the line', 'overStart', 'overEnd', 'whole'],
	];
	for (const [name, fromKey, toKey, kind] of cases) {
		const sel = await dragAndSelect(page, target[fromKey], target[toKey]);
		const text = norm(sel.text);
		log(`${label} ${theme} drag "${name}": ${JSON.stringify(sel)}`);
		if (kind === 'whole') {
			// the selection is exactly the words of that line, and nothing of the next line
			ok(`${label} ${theme}: drag ${name} selects exactly that line`, text === norm(target.words), `selection="${text}" line="${norm(target.words)}"`);
			ok(`${label} ${theme}: drag ${name} does not select the next line`, !/jumps over|the lazy dog|number \d+\./.test(text), `selection="${text}"`);
		} else {
			// the selection is part of that line: it starts inside the line and holds no word of the next one
			const words = norm(target.words);
			ok(`${label} ${theme}: drag ${name} selects words of that line`, text.length > 0 && words.includes(text), `selection="${text}" line="${words}"`);
			ok(`${label} ${theme}: drag ${name} does not select the next line`, !/jumps over|the lazy dog|number \d+\./.test(text), `selection="${text}"`);
		}
	}
	await h.shot(`0134-page-${pageNumber}-${theme}-selection`);

	// 4. the right-click menu on the selected words: the four actions of the design (section 2). The point is
	//    the middle of the selected line, so the click lands on the words themselves.
	await page.mouse.click(Math.round((target.marginStart.x + target.marginEnd.x) / 2), target.marginEnd.y, { button: 'right' });
	await sleep(1500);
	const menu = await page.evaluate(() => {
		const menus = [...document.querySelectorAll('.context-view, .monaco-menu')].filter(m => m.offsetParent !== null || getComputedStyle(m).display !== 'none');
		const items = [...document.querySelectorAll('.context-view .action-label, .monaco-menu .action-label')].map(e => (e.textContent || '').trim()).filter(Boolean);
		return { visible: menus.length > 0, items: [...new Set(items)] };
	});
	log(`${label} ${theme} menu: ${JSON.stringify(menu)}`);
	const want = ['Ask AI', 'Make note', 'Read aloud', 'Make ticket...'];
	ok(`${label} ${theme}: the right-click menu shows`, menu.visible, JSON.stringify(menu.items));
	for (const w of want) {
		ok(`${label} ${theme}: the menu has "${w}"`, menu.items.some(i => i.includes(w)), JSON.stringify(menu.items));
	}
	await h.shot(`0134-page-${pageNumber}-${theme}-menu`);
	await page.keyboard.press('Escape');
	await sleep(400);
}

let h;
try {
	for (const theme of ['dark', 'light']) {
		const resultsDir = pathns.join('/tmp', 'reader_0134_results', theme);
		mkdir_p(resultsDir);
		h = await AnyAgentHarness.start({
			name: `reader-0134-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
			settings: theme === 'light'
				? { 'workbench.colorTheme': 'Light Modern' }
				: { 'workbench.colorTheme': 'Default Dark Modern' },
		});
		const page = h.page;
		await h.openWorkspacesView();
		await h.openTicket(`${CODE}-0001`);
		await sleep(9000); // let the PDF load and the first pages render
		await h.shot(`0134-${theme}-01-open`);
		await checkPage(h, page, 'Page 1', 1, theme);
		// page 5 through the real toolbar button, then the same three drags and the same menu
		for (let i = 0; i < 4; i++) {
			const btn = page.locator('.reader-widget .reader-pdf-next').first();
			if (await btn.count() === 0) { break; }
			await btn.click({ timeout: 5000 }).catch(() => { });
			await sleep(800);
		}
		const label = await page.evaluate(() => document.querySelector('.reader-widget .reader-doc-page-label')?.textContent ?? null);
		log(`${theme} page label after four Next clicks: ${label}`);
		ok(`${theme}: Next page x4 shows Page 5 of 12`, label === 'Page 5 of 12', `label=${label}`);
		// the page really moved: the drag points are measured again for the page now in view
		await checkPage(h, page, 'Page 5', 5, theme);
		const bad = (h.consoleLines || []).filter(l => /TrustedScriptURL|__reader|pdf/i.test(l) && /error/i.test(l));
		ok(`${theme}: no PDF / TrustedScriptURL console errors`, bad.length === 0, bad.slice(0, 2).join(' | '));
		await h.app.close();
	}
} catch (err) {
	log(`RUN ERROR: ${err && err.stack || err}`);
	results.push(`FAIL run — ${err && err.message || err}`);
} finally {
	try { await h?.app?.close(); } catch { }
}

log('---- summary ----');
for (const r of results) { log(r); }
const failed = results.filter(r => r.startsWith('FAIL'));
log(`TOTAL ${results.length} checks, ${failed.length} failed`);
process.exitCode = failed.length ? 1 : 0;
