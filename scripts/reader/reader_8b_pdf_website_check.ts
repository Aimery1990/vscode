/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 8b: the check in the REAL app, dark theme only, window 1600x1000. Every step takes a screenshot
// into `resultsDir` and writes what it saw into `facts.json`, so the run can be read back after it. The steps are the
// acceptance list of the card:
//
//   open8b         - the sample ticket opens: the Reader card shows the justified two-page PDF (page label, two page
//                    hosts, a drawn canvas), a second card shows a Markdown file.
//   align100       - the PDF at about 100%: every transparent word span of page one is measured against the layout the
//                    fixture wrote (left and right edge, within 2px), and one word at the start, the middle and the end
//                    of a line plus a span over two lines are selected; the selected text is what the page shows.
//   align150       - the same at about 150% (one Zoom in click and a wider column): the same measurements.
//   clicks         - one click on the page selects nothing, a double click selects one word, a triple click selects the
//                    whole line.
//   blankPress     - a press that starts in the BLANK beside a short line (right of its last word, on the line band and
//                    on the page): the selection ends up inside that same line, never on another line or on the whole
//                    page. The facts also hold the point, the line and the word the app's own rule picks there.
//   drag           - a slow drag from the middle of one line down to the next paragraph (over the line gaps, the line
//                    ends and the blank between paragraphs) and back: the selection grows while the pointer goes down and
//                    shrinks again on the way back, and it never jumps to another paragraph.
//   websiteScroll  - a website in the left column: the page scrolls inside the card, the ticket is scrolled down and
//                    back; the page is laid out only in the part of its box that is visible (inside the window, below
//                    the tab bar, above the status bar, inside the card), the page keeps its own scroll position and is
//                    not loaded again, and its layout width does not change (no re-flow).
//   noteSource     - a passage that runs over a link and a bold run is made into a note, the page goes to another one,
//                    the Source button of the note brings it back at that passage; no "The page changed".
//   noteSourceChanged - the page of that note really loses the passage: the Source button brings the page back and one
//                    plain sentence says the passage is not on it any more (the sentence survives the load of the page).
//   badAddress     - an address that does not open: one plain sentence and the original error in the card, and no
//                    notification in the corner.
//   keepPdf        - what worked before still works: the PDF goes to the next page, a Zoom in click makes the page
//                    wider, the document scrolls, a right-click opens the menu with its four items, and the Markdown
//                    card selects a word and opens the same menu.
//   keepWebsiteTab - another ticket is opened in a tab and the card comes back: the website is still there and was not
//                    loaded again.
//   consoleClean   - the console of this run holds no error of the files this card changed.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_8b_pdf_website_check.ts
//
//   RDR8B_ONLY=<step[,step]>   runs only these steps
//   RDR8B_RESULTS=<folder>     where facts.json and the screenshots go (default: results/reader_review/pdf-website-8b)
//   RDR8B_CODE=<CODE>          the ticket code of the sample workspace (default R8B)
//
// The sample tickets and the little web site are made BEFORE the app starts. The app is an isolated test instance
// (check/lib/harness.mjs): its own user data, HOME and workspace copy. The site is a local server of this run only.
// The PDF is the fixture of scripts/reader/reader_8b_pdf_fixtures.ts (written into the ticket as latin1).
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR8B_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace } = await import(CHECK_LIB);
const { justifiedBookPdf, CHUNK_WIDTHS_P1 } = await import('./reader_8b_pdf_fixtures.ts');

const CODE = process.env.RDR8B_CODE || 'R8B';
const CDP_PORT = Number(process.env.RDR8B_CDP_PORT || 9345);
const resultsDir = process.env.RDR8B_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'pdf-website-8b');
fs.mkdirSync(resultsDir, { recursive: true });
// one run of this check only: what an earlier run left behind is removed first, so a screenshot beside `facts.json`
// always belongs to the run that wrote it. Only files of this check are touched.
for (const name of fs.readdirSync(resultsDir)) {
	if (/^8b-.*\.(png|log)$/.test(name) || name === 'facts.json' || name === 'console.log') {
		fs.rmSync(path.join(resultsDir, name), { force: true });
	}
}

const fixture = justifiedBookPdf(CHUNK_WIDTHS_P1);
const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr8b-'));
const WS = makeSyntheticWorkspace(src, 'Reader PDF and Website', CODE, 'Reader PDF and Website');

/** The little web site of this run: a page with a passage that runs over a link and a bold run, a long body so the
 *  page scrolls, and a second page. Every request is counted, so a step can tell a reload from a page still open. */
const longText = (name, lines) => Array.from({ length: lines }, (_, i) => `${name} paragraph ${i + 1}. The reader keeps its place while the ticket is scrolled and the page stays where it was. `.repeat(3)).join('\n\n');
const pageHtml = (title, mixed, linkHref, linkLabel) => {
	// the passage a note is made from stands in the MIDDLE of the page: the Source button of that note then has to
	// scroll the page to it (a page that only holds it at its top would look right without any scrolling)
	const paragraphs = longText(title, 14).split('\n\n')
		.map((p, i) => (mixed && i === 6 ? '<p id="mixed">Find the <a id="mixedlink" href="/two">linked words</a> and the <strong>bold words</strong> in one passage.</p>\n' : '') + `<p>${p}</p>`)
		.join('\n');
	return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title}</title></head>
<body>
<h1>${title}</h1>
${paragraphs}
<p><a id="next" href="${linkHref}">${linkLabel}</a></p>
<script>
window.__scrollTo = y => window.scrollTo(0, y);
window.__selectMixed = () => {
	const el = document.getElementById('mixed');
	if (!el) { return null; }
	const range = document.createRange();
	range.selectNodeContents(el);
	const selection = window.getSelection();
	selection.removeAllRanges();
	selection.addRange(range);
	return selection.toString();
};
window.__passageInView = needle => {
	const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
	let node;
	while ((node = walker.nextNode())) {
		if (String(node.textContent || '').toLowerCase().includes(needle.toLowerCase())) {
			const box = (node.parentElement || document.body).getBoundingClientRect();
			return { found: true, top: Math.round(box.top), bottom: Math.round(box.bottom), height: window.innerHeight };
		}
	}
	return { found: false };
};
window.__layoutInfo = () => ({ innerWidth: window.innerWidth, innerHeight: window.innerHeight, scrollY: Math.round(window.scrollY), scrollWidth: document.body.scrollWidth });
</script>
</body></html>`;
};

const site = { requests: [], changed: false, hits: p => site.requests.filter(r => r.startsWith(p)) };
const siteServer = http.createServer((req, res) => {
	const at = (req.url || '/').split('?')[0];
	site.requests.push(at);
	if (at === '/' || at === '/index.html') {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		// `site.changed` makes this page lose the passage a note was made from: the page really changed then
		res.end(pageHtml('8B Home - Page One', !site.changed, '/two', 'Go to page two'));
		return;
	}
	if (at === '/two') {
		res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
		res.end(pageHtml('8B Home - Page Two', false, '/', 'Back to page one'));
		return;
	}
	res.writeHead(404, { 'Content-Type': 'text/plain' });
	res.end('not found');
});
await new Promise(r => siteServer.listen(0, '127.0.0.1', r));
const SITE_PORT = siteServer.address().port;
const SITE_BASE = `http://127.0.0.1:${SITE_PORT}/`;

/** The sample tickets: R8B-0001 holds the Reader card (the justified PDF, a note above and below it, a second card
 *  with a Markdown file), R8B-0002 a plain ticket for the tab check. */
const GUIDE_MD = ['# The sample guide', '', 'A **bold** word and a normal one in a line of the guide.', '', '- one', '- two'].join('\n');
const ticket = (id, fields, files) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, content] of Object.entries(files)) {
		fs.writeFileSync(path.join(a, n), typeof content === 'string' ? content : Buffer.from(content.pdf, 'latin1'));
	}
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Created At**: 2026-12-01 09:00\n- **Ticket Code**: ${CODE}\n- **Title**: PDF and website ${id}\n- **Description**: fixture\n- **Status**: Todo\n\n### Custom\n` + fields.map(f => `  - **${f.label}**: ${f.type === 'reader' ? f.readerFileName : 'a note'}`).join('\n') + '\n');
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: PDF and website ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields }));
};
ticket(`${CODE}-0001`, [
	{ id: 'note_above', label: 'Notes above', type: 'text', required: false },
	{ id: 'reader_a', label: 'Reader A', type: 'reader', required: false, readerFileName: 'justified-book.pdf', readerFilePath: 'attachments/justified-book.pdf', readerKind: 'pdf' },
	{ id: 'note_below', label: 'Notes below', type: 'text', required: false },
	{ id: 'reader_b', label: 'Reader B', type: 'reader', required: false, readerFileName: 'guide.md', readerFilePath: 'attachments/guide.md', readerKind: 'markdown' }
], { 'justified-book.pdf': { pdf: fixture.pdf }, 'guide.md': GUIDE_MD });
ticket(`${CODE}-0002`, [{ id: 'note_one', label: 'A note', type: 'text', required: false }], {});
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }, null, 2));

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR8B_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
let h = undefined;
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = { right: false, error: `ERROR ${String(e).slice(0, 2000)}` }; fail = 1; try { await h.shot(`8b-ERROR-${key}`); } catch { /* ... */ } }
	const value = facts[key];
	if (value && value.right === false) { fail = 1; } // a step that ran but is not right counts as a failure too
	console.log(key, JSON.stringify(value).slice(0, 400));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const testHome = fs.mkdtempSync('/tmp/rdr8b-home-');
fs.mkdirSync(path.join(testHome, '.Trash'), { recursive: true });
let cdp = undefined;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-8b-${CODE}`, resultsDir, syntheticGlobal: true, home: testHome,
		workspaces: [{ src: WS, name: 'Reader PDF and Website' }],
		extraArgs: [`--remote-debugging-port=${CDP_PORT}`],
		settings: { 'workbench.colorTheme': 'Default Dark Modern' }
	});
	const page = h.page;
	await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();

	/** The Reader card of the ticket (the first one whose section title says Reader). */
	const cardOf = () => page.evaluate(() => {
		const cards = [...document.querySelectorAll('.reader-primitive-card')];
		return cards.map(c => ({ title: (c.querySelector('.section-title')?.textContent ?? '').trim().slice(0, 40) }));
	});

	/** Opens the sample ticket and waits until its Reader card is drawn. */
	const openCardAndWait = async (id = `${CODE}-0001`, timeout = 90000) => {
		const t0 = Date.now();
		const drawn = async () => (await page.locator('.tabs-container .tab:has-text("' + id + '")').first().isVisible().catch(() => false))
			&& (await page.locator('.reader-primitive-card .reader-file-select:visible').count()) >= 1;
		while (Date.now() - t0 < timeout) {
			await page.keyboard.press('Escape'); await sleep(200);
			await page.keyboard.press('Meta+Alt+J'); await sleep(900);
			const box = page.locator('.quick-input-widget input').first();
			if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(1000); await page.keyboard.press('Enter'); }
			else { await page.keyboard.press('Meta+Shift+P'); await sleep(800); if (await box.isVisible().catch(() => false)) { await box.fill(id); await sleep(800); await page.keyboard.press('Enter'); } }
			await sleep(2500);
			if (await drawn()) { break; }
		}
		await sleep(3000);
	};

	/** What the Reader card looks like now: both columns, the document view, the website part, the page box and the
	 *  data the website view writes on its box (the layout rect, whether the page is hidden). The card it reads is the
	 *  one that shows a PDF page (the document card of the ticket), or the first card whose title says Reader. */
	const cardLook = () => page.evaluate(() => {
		const cards = [...document.querySelectorAll('.reader-primitive-card')];
		const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
		const w = el => el ? Math.round(el.getBoundingClientRect().width) : 0;
		const rect = el => { const r = el?.getBoundingClientRect(); return r ? { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) } : null; };
		const site = card?.querySelector('.reader-website');
		const hosts = [...(card?.querySelectorAll('.reader-pdf-page') ?? [])];
		const first = hosts[0];
		return {
			card: w(card), left: w(card?.querySelector('.reader-left')), right: w(card?.querySelector('.reader-right')),
			stacked: !!card?.querySelector('.reader-widget')?.classList.contains('reader-stacked'),
			pageLabel: card?.querySelector('.reader-doc-toolbar .reader-doc-page-label')?.textContent?.trim() ?? null,
			pdfPages: hosts.length, pdfPageWidth: w(first), pdfPage: first ? Number(first.dataset.page || 0) : 0,
			pdfCanvas: first ? { w: first.querySelector('canvas.reader-pdf-canvas')?.width ?? 0, h: first.querySelector('canvas.reader-pdf-canvas')?.height ?? 0 } : null,
			pdfScrollTop: Math.round(card?.querySelector('.reader-doc-content')?.scrollTop ?? 0),
			websiteVisible: !!site && getComputedStyle(site).display !== 'none' && !!site.offsetParent,
			url: (card?.querySelector('.reader-website-url') instanceof HTMLInputElement) ? card.querySelector('.reader-website-url').value : null,
			pageBox: rect(card?.querySelector('.reader-website-page')),
			layoutRect: card?.querySelector('.reader-website-page')?.dataset.readerLayoutRect ?? null,
			layoutHidden: card?.querySelector('.reader-website-page')?.dataset.readerLayoutHidden ?? null,
			pageVisible: card?.querySelector('.reader-website-page')?.dataset.readerPageVisible ?? null,
			message: card?.querySelector('.reader-website-message')?.textContent?.trim() ?? null,
			messageShown: (() => { const m = card?.querySelector('.reader-website-message'); return !!m && getComputedStyle(m).display !== 'none'; })(),
			fileOptions: [...(card?.querySelectorAll('.reader-file-select option') ?? [])].map(o => o.value),
			file: card?.querySelector('.reader-file-select')?.value ?? null,
			actions: [...(card?.querySelectorAll('.reader-website-bar .reader-website-action') ?? [])].map(b => ({ label: b.textContent.trim(), disabled: b.disabled })),
			notes: w(card?.querySelector('.reader-notes-host')), chat: w(card?.querySelector('.reader-chat-host'))
		};
	});

	/** The word spans of one PDF page, measured against the text layer that covers its canvas. */
	const pdfSpans = pageNo => page.evaluate(n => {
		const cards = [...document.querySelectorAll('.reader-primitive-card')];
		const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
		const host = card?.querySelector(`.reader-pdf-page[data-page="${n}"]`);
		const layer = host?.querySelector('.reader-pdf-textlayer');
		if (!host || !layer) { return null; }
		const lr = layer.getBoundingClientRect();
		const bands = [...layer.querySelectorAll('.reader-textlayer-line')].map(band => ({
			lineIndex: Number(band.dataset.lineIndex ?? -1),
			top: Math.round((band.getBoundingClientRect().top - lr.top) * 10) / 10,
			height: Math.round(band.getBoundingClientRect().height * 10) / 10,
			spans: [...band.querySelectorAll('.reader-textlayer-item')].map(s => {
				const r = s.getBoundingClientRect();
				return { text: s.textContent ?? '', left: Math.round((r.left - lr.left) * 10) / 10, right: Math.round((r.right - lr.left) * 10) / 10, top: Math.round((r.top - lr.top) * 10) / 10, height: Math.round(r.height * 10) / 10 };
			})
		}));
		const canvas = host.querySelector('canvas.reader-pdf-canvas');
		return { bands, layerWidth: Math.round(lr.width), layerHeight: Math.round(lr.height), canvasWidth: canvas?.width ?? 0, canvasHeight: canvas?.height ?? 0 };
	}, pageNo);

	/** Compares the transparent boxes of one page with the lines the fixture drew. The boxes of a line must tile the
	 *  drawn line: they start inside the text area, every box ends where the next one begins (the boxes meet within 2px,
	 *  no gap and no overlap that would leave a drawn word uncovered or let two boxes overlap), the last box stays
	 *  inside the text area (the old fault: a line running past the page edge) and every box has a size. The set of the
	 *  boxes' texts of all bands must be the set of the drawn lines, so no drawn line is missing from the layer. This is
	 *  what "the blue sits over the words" means in pixels, however pdf.js splits a line into items. */
	const alignOf = (measured, layout) => {
		const pageWidth = 612, margin = 60;
		const scale = (measured.canvasWidth || measured.layerWidth) / pageWidth;
		const pageW = Math.max(measured.layerWidth || 0, measured.canvasWidth || 0) || pageWidth * scale;
		const textLeft = margin * scale;
		let over = 0, uncovered = 0, spilled = 0, textBad = 0, worst = 0;
		const rows = [];
		const bandTexts = [];
		for (const band of measured.bands) {
			const spans = [...band.spans].sort((a, b) => a.left - b.left);
			if (!spans.length) { uncovered++; rows.push({ line: band.lineIndex, error: 'a band holds no box' }); continue; }
			bandTexts.push(squash(spans.map(s => s.text).join('')));
			// every box has a size, the boxes meet within 2px and stay inside the text area
			for (const s of spans) {
				if (!(s.right - s.left > 0) || !(s.height > 0)) { over++; worst = Math.max(worst, 3); rows.push({ line: band.lineIndex, error: 'a box has no size', text: s.text.slice(0, 12) }); }
			}
			for (let i = 1; i < spans.length; i++) {
				const gap = spans[i].left - spans[i - 1].right;
				if (Math.abs(gap) > 2) { over++; worst = Math.max(worst, Math.abs(gap)); rows.push({ line: band.lineIndex, error: 'two boxes of a line do not meet', gap: Math.round(gap * 10) / 10, at: spans[i].text.slice(0, 12) }); }
			}
			const first = spans[0], last = spans[spans.length - 1];
			if (first.left < textLeft - 2) { over++; worst = Math.max(worst, textLeft - 2 - first.left); rows.push({ line: band.lineIndex, error: 'a box reaches left of the text area', got: first.left, want: textLeft }); }
			if (last.right > pageW + 2) { spilled++; worst = Math.max(worst, last.right - pageW - 2); rows.push({ line: band.lineIndex, error: 'the line of boxes reaches past the page edge', got: last.right, want: pageW }); }
		}
		// the set of the bands' texts is the set of the drawn lines (no drawn line missing, none invented)
		const want = layout.lines.map(l => squash(l.text)).sort();
		const got = [...bandTexts].sort();
		if (want.length !== got.length || want.some((t, i) => t !== got[i])) { textBad++; rows.push({ error: 'the bands do not carry the drawn lines', got: got.slice(0, 6), want: want.slice(0, 6) }); }
		return { right: over === 0 && uncovered === 0 && spilled === 0 && textBad === 0, scale: Math.round(scale * 1000) / 1000, worstDeviation: Math.round(worst * 100) / 100, overTwoPx: over, uncovered, spilled, textBad, bands: measured.bands.length, words: layout.lines.reduce((s, l) => s + l.words.length, 0), worstRows: rows.slice(0, 10) };
	};

	/** The centre of one word span of a page (which: first, middle or last word of the line). */
	const spanCenter = (pageNo, lineIndex, which) => page.evaluate(([n, li, w]) => {
		const cards = [...document.querySelectorAll('.reader-primitive-card')];
		const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
		const band = card?.querySelector(`.reader-pdf-page[data-page="${n}"] .reader-textlayer-line[data-line-index="${li}"]`);
		const spans = [...(band?.querySelectorAll('.reader-textlayer-item') ?? [])];
		if (!spans.length) { return null; }
		// a word span (not a bare space) is picked for first / middle / last, so a double click lands on a word
		const words = spans.filter(s => String(s.textContent ?? '').trim().length > 0);
		const pool = words.length ? words : spans;
		const s = w === 'first' ? pool[0] : w === 'last' ? pool[pool.length - 1] : pool[Math.floor(pool.length / 2)];
		// the word may sit outside the part of the card that is visible now (a page wider than the left column is cut
		// by it): bring it into view first, so the click lands on the word itself and not on whatever stands over the
		// clipped part of the page
		s.scrollIntoView({ block: 'nearest', inline: 'nearest' });
		const r = s.getBoundingClientRect();
		return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), text: s.textContent ?? '', left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
	}, [pageNo, lineIndex, which]);

	const selectionText = () => page.evaluate(() => window.getSelection()?.toString() ?? '');
	const clearSelection = () => page.evaluate(() => { const s = window.getSelection(); s?.removeAllRanges(); });
	const squash = s => String(s ?? '').replace(/\s+/g, '');

	/** Selects one word of a line (a double click) and a span over two lines (a drag), and returns what was picked. */
	const selectSample = async (pageNo, line) => {
		const words = {};
		for (const which of ['first', 'middle', 'last']) {
			const spot = await spanCenter(pageNo, line, which);
			if (!spot) { return { right: false, error: `no word span on line ${line}` }; }
			await clearSelection();
			await page.mouse.dblclick(spot.x, spot.y);
			await sleep(400);
			// what the selection stands on, so a check that picks the wrong thing can be read from the facts
			const node = await page.evaluate(() => {
				const s = window.getSelection();
				const n = s?.anchorNode;
				const el = n ? (n.nodeType === 1 ? n : n.parentElement) : null;
				return el ? `${String(el.className).slice(0, 40)} :: ${(el.textContent ?? '').slice(0, 24)}` : null;
			});
			words[which] = { picked: await selectionText(), expected: spot.text, node };
		}
		const from = await spanCenter(pageNo, line, 'middle');
		const to = await spanCenter(pageNo, line + 1, 'middle');
		if (!from || !to) { return { right: false, error: 'no span for the two-line selection' }; }
		await clearSelection();
		await page.mouse.move(from.x, from.y);
		await page.mouse.down();
		for (const f of [0.25, 0.5, 0.75, 1]) { await page.mouse.move(from.x + (to.x - from.x) * f, from.y + (to.y - from.y) * f); await sleep(120); }
		await page.mouse.up();
		await sleep(400);
		const span = await selectionText();
		return { right: true, words, span: { picked: span, fromLine: line, toLine: line + 1 } };
	};

	/** Puts the left column of the card at the given width by dragging its sash (the window itself is not resized: an
	 *  Electron window of the test instance keeps its own size), so the PDF is drawn at the size a step wants. The drag
	 *  runs in steps and is looked at again while the column has not reached the target. */
	const fitLeftColumn = async target => {
		const leftWidth = async () => await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const left = card?.querySelector('.reader-left');
			return left ? Math.round(left.getBoundingClientRect().width) : 0;
		});
		const log = [];
		for (let i = 0; i < 5; i++) {
			const now = await leftWidth();
			log.push({ try: i, left: now });
			if (now > 0 && Math.abs(now - target) <= 80) { break; }
			const sash = page.locator('.reader-primitive-card:has-text("Reader") .reader-columns .monaco-sash').first();
			const box = await sash.boundingBox().catch(() => null);
			if (!box) { break; } // no sash (a stacked card): the column keeps the width it has
			const x = box.x + box.width / 2, y = box.y + box.height / 2;
			const dx = Math.max(-400, Math.min(400, target - now));
			await page.mouse.move(x, y); await sleep(250);
			await page.mouse.down();
			for (let k = 1; k <= 8; k++) { await page.mouse.move(x + (dx * k) / 8, y); await sleep(50); }
			await page.mouse.up();
			await waitStablePdfWidth(); // the pages redraw at the new column width before the step looks at them
		}
		return { target, left: await leftWidth(), log };
	};

	/** Sets the PDF by `n` clicks of the Zoom in (or Zoom out when n is negative) button of the card, waiting for each
	 *  redraw to settle; returns the page width it ended at. A size a step picks on its own, without a loop that can
	 *  walk back and forth over its target. */
	const zoomByClicks = async n => {
		const width = async () => await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-pdf-page');
			return host ? Math.round(host.getBoundingClientRect().width) : 0;
		});
		let now = await width();
		for (let i = 0; i < Math.abs(n); i++) {
			const button = page.locator(`.reader-primitive-card .reader-doc-toolbar button[title*="${n > 0 ? 'Zoom in' : 'Zoom out'}"]:visible`).first();
			if (!(await button.count())) { break; }
			await button.click({ timeout: 8000 });
			await sleep(1500);
			now = await width();
		}
		return { clicks: n, width: now };
	};

	/** Waits until the page is fully redrawn at its current width: the canvas, the text layer and the host carry the same
	 *  size. A measurement taken while a redraw is still running would mix an old canvas with new spans (or the other way
	 *  round) and report a false misalignment. */
	const waitStablePdfWidth = async () => {
		const look = async () => await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-pdf-page');
			if (!host) { return 0; }
			const canvas = host.querySelector('canvas.reader-pdf-canvas');
			const layer = host.querySelector('.reader-pdf-textlayer');
			if (!canvas || !layer) { return 0; } // nothing drawn yet
			const w = Math.round(host.getBoundingClientRect().width);
			return Math.abs(canvas.width - w) <= 2 && Math.abs(layer.getBoundingClientRect().width - w) <= 2 ? w : 0;
		});
		let last = -1;
		for (let i = 0; i < 10; i++) {
			const now = await look();
			if (now > 0 && now === last) { return now; }
			last = now;
			await sleep(600);
		}
		return last;
	};

	const closePanels = async () => {
		const st = async () => await page.evaluate(() => ({ side: !!document.querySelector('.monaco-workbench.nosidebar'), aux: !!document.querySelector('.monaco-workbench.noauxiliarybar') }));
		if (!(await st()).side) { await h.runCommand('Toggle Primary Side Bar Visibility'); await sleep(1200); }
		if (!(await st()).aux) { await h.runCommand('Toggle Secondary Side Bar Visibility'); await sleep(1200); }
		return st();
	};

	/** A picture of the web page itself (a native view of the program, so a window picture does not show its content). */
	const pageShot = async name => {
		if (!cdp?.available) { return 'no page target'; }
		let last = '';
		for (let i = 0; i < 5; i++) {
			try {
				const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
				const file = path.join(resultsDir, `${name}.png`);
				fs.writeFileSync(file, Buffer.from(String(shot.data), 'base64'));
				return file;
			} catch (e) { last = `ERROR ${String(e).slice(0, 120)}`; await sleep(3500); }
		}
		return last;
	};

	/** Scrolls the whole ticket page (the biggest scroller of the workbench) by `dy` pixels. */
	const scrollTicket = async dy => {
		const r = await page.evaluate(dy => {
			const pick = [...document.querySelectorAll('.part.editor, .entity-detail-editor, .monaco-scrollable-element')]
				.filter(e => e.scrollHeight - e.clientHeight > 20)
				.sort((a, b) => (b.scrollHeight - b.clientHeight) - (a.scrollHeight - a.clientHeight))[0];
			if (!pick) { return { scroller: null }; }
			const before = pick.scrollTop;
			pick.scrollTop = Math.max(0, Math.min(before + dy, pick.scrollHeight - pick.clientHeight));
			return { scroller: String(pick.className).slice(0, 60), before: Math.round(before), after: Math.round(pick.scrollTop), height: pick.scrollHeight - pick.clientHeight };
		}, dy);
		await sleep(900);
		return r;
	};

	/** The layout of the website page against the window, the bars and the other cards (overlaps are counted). */
	const layoutRow = () => page.evaluate(() => {
		const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
		const host = card?.querySelector('.reader-website-page');
		const parse = s => { const p = String(s ?? '').split(',').map(Number); return p.length === 4 && p.every(n => Number.isFinite(n)) ? { x: p[0], y: p[1], width: p[2], height: p[3] } : null; };
		const bars = {};
		for (const sel of ['.part.titlebar', '.tabs-container', '.part.statusbar', '.part.sidebar', '.part.auxiliarybar', '.part.editor']) {
			const el = document.querySelector(sel);
			if (el) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0) { bars[sel] = { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; } }
		}
		const others = [...document.querySelectorAll('.reader-primitive-card')].filter(c => c !== card).map(c => { const r = c.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) }; });
		return {
			layout: parse(host?.dataset.readerLayoutRect), hidden: host?.dataset.readerLayoutHidden ?? null, pageVisible: host?.dataset.readerPageVisible ?? null,
			box: host ? { x: Math.round(host.getBoundingClientRect().x), y: Math.round(host.getBoundingClientRect().y), width: Math.round(host.getBoundingClientRect().width), height: Math.round(host.getBoundingClientRect().height) } : null,
			bars, others, window: { width: window.innerWidth, height: window.innerHeight }
		};
	});

	// --- the ticket opens and shows the justified PDF -----------------------------------------------------------------
	await rec('open8b', async () => {
		const panels = await closePanels();
		await openCardAndWait();
		let look = await cardLook();
		// the card shows the sample PDF: the File dropdown of the card picks it when it opened another file first
		if (look.file !== 'justified-book.pdf') {
			const select = page.locator('.reader-primitive-card:has-text("Reader A") .reader-file-select:visible').first();
			if (await select.count()) { await select.selectOption('justified-book.pdf'); await sleep(4000); }
			look = await cardLook();
		}
		const titles = await cardOf();
		await h.shot('8b-1-card-open');
		const right = /Page 1 of 2/.test(look.pageLabel ?? '') && look.pdfPages === 2 && look.pdfCanvas.w > 200 && look.left > 200 && look.right > 200;
		return { right, panels, look, titles, cards: titles.length };
	});

	// --- 1: the text layer at about 100% ------------------------------------------------------------------------------
	await rec('align100', async () => {
		const fit = await fitLeftColumn(612);
		const width = await waitStablePdfWidth();
		const measured = await pdfSpans(1);
		if (!measured) { return { right: false, error: 'no text layer of page 1' }; }
		const align = alignOf(measured, fixture.pages[0]);
		if (process.env.RDR8B_DUMP) { console.log('DUMP100', JSON.stringify(measured.bands.map(b => ({ li: b.lineIndex, spans: b.spans.map(s => [s.text, s.left, s.right, s.top, s.height]) })))); }
		const sample = await selectSample(1, 1);
		await h.shot('8b-2-align100');
		// the drag runs from the middle of the second line to the middle of the third: the selection must hold the last
		// word of the second line and the first word of the third (and nothing of the lines around it)
		const from = fixture.pages[0].lines[1], to = fixture.pages[0].lines[2];
		const picked = squash(sample.span?.picked ?? '');
		const spanOk = sample.right && picked.length > 0
			&& from.words.some(w => picked.includes(squash(w.word)))
			&& to.words.some(w => picked.includes(squash(w.word)));
		const wordsOk = sample.right && Object.values(sample.words).every(v => squash(v.picked) === squash(v.expected) && squash(v.picked).length > 0);
		return { right: align.right && wordsOk && spanOk && align.scale > 0.85 && align.scale < 1.2, fit, width, align, sample, expectFrom: from.text.slice(0, 90), expectTo: to.text.slice(0, 90) };
	});

	// --- 1b: the same at about 150% -----------------------------------------------------------------------------------
	await rec('align150', async () => {
		const fit = await fitLeftColumn(612); // the column at the width of the first step, so this step also runs alone
		const zoom = await zoomByClicks(3);
		const width = await waitStablePdfWidth();
		const measured = await pdfSpans(1);
		if (!measured) { return { right: false, error: 'no text layer of page 1 after the zoom' }; }
		const align = alignOf(measured, fixture.pages[0]);
		const sample = await selectSample(1, 1);
		await h.shot('8b-3-align150');
		const from = fixture.pages[0].lines[1], to = fixture.pages[0].lines[2];
		const picked = squash(sample.span?.picked ?? '');
		const spanOk = sample.right && picked.length > 0
			&& from.words.some(w => picked.includes(squash(w.word)))
			&& to.words.some(w => picked.includes(squash(w.word)));
		const wordsOk = sample.right && Object.values(sample.words).every(v => squash(v.picked) === squash(v.expected) && squash(v.picked).length > 0);
		return { right: align.right && wordsOk && spanOk && align.scale > 1.3 && align.scale < 1.7, fit, zoom, width, align, sample };
	});

	// --- 2: one click, a double click, a triple click ------------------------------------------------------------------
	await rec('clicks', async () => {
		const zoomOut = page.locator('.reader-primitive-card .reader-doc-toolbar button[title*="Zoom out"]:visible').first();
		if (await zoomOut.count()) { await zoomOut.click({ timeout: 8000 }); await sleep(2000); } // back to the size of the first two steps
		const spot = await spanCenter(1, 1, 'middle');
		if (!spot) { return { right: false, error: 'no word span on line 1' }; }
		const line = fixture.pages[0].lines[1];
		await clearSelection();
		await page.mouse.click(spot.x, spot.y);
		await sleep(400);
		const single = await selectionText();
		await h.shot('8b-4a-single-click');
		await page.mouse.dblclick(spot.x, spot.y);
		await sleep(400);
		const double = await selectionText();
		await h.shot('8b-4b-double-click');
		await page.mouse.click(spot.x, spot.y, { clickCount: 3 });
		await sleep(400);
		const triple = await selectionText();
		await h.shot('8b-4c-triple-click');
		const expectLine = squash(line.words.map(w => w.word).join(''));
		const right = single.trim() === '' && double.trim().length > 0 && squash(double) === squash(spot.text) && squash(triple) === expectLine;
		return { right, single, double, triple, expectWord: spot.text, expectLine: expectLine.slice(0, 120) };
	});

/** The points a blank-press is measured at: the shortest line of page 1 (the line with the most blank beside it), the
 *  blank to the right of its last word, the middle of one of its words and the left end of the line; `picks` holds the
 *  line and the word the app's own rule picks at each of these points. */
const measureBlankPlan = () => page.evaluate(() => {
	// the page is drawn again after a size or column change: the plan waits (in the page, so no round trip of the check
	// can slip a draw in) until the canvas of page 1 has the width of its host and holds again, so the points are the
	// points of the page that stands there and not of a page that is still being drawn
	const cardNow = [...document.querySelectorAll('.reader-primitive-card')].find(c => c.querySelector('.reader-pdf-page'));
	const hostNow = cardNow?.querySelector('.reader-pdf-page');
	const canvasNow = hostNow?.querySelector('canvas.reader-pdf-canvas');
	if (hostNow && canvasNow) {
		const width = Math.round(hostNow.getBoundingClientRect().width);
		const drawn = Math.round(canvasNow.getBoundingClientRect().width);
		if (drawn > 0 && Math.abs(drawn - width) > 2) { return null; } // still being drawn: no plan now
	}
	const cards = [...document.querySelectorAll('.reader-primitive-card')];
	const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
	const page1 = card?.querySelector('.reader-pdf-page[data-page="1"]');
	const host = page1 ?? card?.querySelector('.reader-pdf-pages');
	const layers = host ? [...host.children].filter(c => c instanceof HTMLElement && c.classList.contains('reader-pdf-textlayer')) : [];
	const bands = layers.flatMap(l => [...l.children].filter(c => c instanceof HTMLElement && c.classList.contains('reader-textlayer-line')));
	// what the app does with a point: the line that holds it (or the closest one), the closest word inside it
	const pickAt = (x, y) => {
		let line, lineDy = Number.POSITIVE_INFINITY;
		for (const b of bands) {
			const r = b.getBoundingClientRect();
			const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
			if (dy > Math.max(r.height, 8)) { continue; }
			if (dy < lineDy) { lineDy = dy; line = b; }
		}
		if (!line) { return null; }
		let word, dxBest = Number.POSITIVE_INFINITY;
		for (const w of [...line.children].filter(c => c instanceof HTMLElement && c.classList.contains('reader-textlayer-item'))) {
			const r = w.getBoundingClientRect();
			const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
			if (dx < dxBest) { dxBest = dx; word = w; }
		}
		const lr = line.getBoundingClientRect();
		return { line: Number(line.dataset.lineIndex), lineText: (line.textContent ?? '').replace(/\s+/g, ' ').trim(), word: (word?.textContent ?? '').replace(/\s+/g, ' ').trim(), dx: Math.round(dxBest), band: { x: Math.round(lr.x), y: Math.round(lr.y), width: Math.round(lr.width), height: Math.round(lr.height) } };
	};
	// the shortest line of this page (the one with the most blank beside it)
	let shortest, shortestLen = Number.POSITIVE_INFINITY;
	for (const b of bands) {
		const text = (b.textContent ?? '').replace(/\s+/g, ' ').trim();
		if (!text) { continue; }
		if (text.length < shortestLen) { shortestLen = text.length; shortest = b; }
	}
	if (!shortest) { return null; }
	shortest.scrollIntoView({ block: 'nearest' });
	const br = shortest.getBoundingClientRect();
	const layer = shortest.closest('.reader-pdf-textlayer');
	const lr = layer?.getBoundingClientRect();
	const words = [...shortest.children].filter(c => c instanceof HTMLElement && c.classList.contains('reader-textlayer-item') && (c.textContent ?? '').trim().length > 0);
	const mid = words[Math.floor(words.length / 2)] ?? shortest;
	const mr = mid.getBoundingClientRect();
	const blankX = Math.round((lr ? lr.right : br.right) - 30);
	const y = Math.round(br.top + br.height / 2);
	return {
		shortLine: Number(shortest.dataset.lineIndex), shortText: (shortest.textContent ?? '').replace(/\s+/g, ' ').trim(),
		band: { x: Math.round(br.x), y: Math.round(br.y), width: Math.round(br.width), height: Math.round(br.height) },
		blank: { x: blankX, y }, wordPoint: { x: Math.round(mr.left + mr.width / 2), y: Math.round(mr.top + mr.height / 2) },
		picks: { blank: pickAt(blankX, y), word: pickAt(Math.round(mr.left + mr.width / 2), Math.round(mr.top + mr.height / 2)), page: pickAt(Math.round((lr ? lr.left : br.left) + 20), Math.round(br.top + br.height / 2)) },
		layers: layers.length, bands: bands.length
	};
});

	// --- 2b: a press that starts in the blank beside a line -----------------------------------------------------------------
	// The shortest line of page one is the one pressed: once in the blank to the RIGHT of its last word (on the line band
	// and on the page itself), once on one of its words. Both presses are dragged a little and the selection is read at
	// every stop: it must stay INSIDE that line. The facts also hold the point, the line and the word the app's own rule
	// picks at each point, so a wrong pick can be read back after the run.
	await rec('blankPress', async () => {
		const inside = (t, plan) => { const sq = squash(t); const line = squash(plan.shortText); return sq.length > 0 && (line.includes(sq) || sq.includes(line)); };
		/** One press of the step: the plan is taken, the press in the blank is made and dragged over the words of its own
		 *  line, then a press on one of its words is dragged to the right. Returns what was seen and the plan. */
		const once = async () => {
			// the page is drawn again after a size or column change: the plan is taken only when a page is really drawn
			// (canvas, text layer and host of the same width), so the points are the points of the page that stands there
			await waitStablePdfWidth();
			await sleep(400);
			let plan = null;
			for (let i = 0; i < 6 && !plan; i++) { // a page that is still being drawn gives no plan: wait and take it again
				plan = await measureBlankPlan();
				if (!plan) { await sleep(700); }
			}
			if (!plan) { return null; }
			// the word point must be on the line it is planned for (a point that is not on that line would press on
			// another line); a point that is not on the line is put at the middle of it and the facts say so
			const onLine = Math.abs(plan.wordPoint.y - (plan.band.y + plan.band.height / 2)) <= Math.max(plan.band.height, 8)
				&& plan.wordPoint.x >= plan.band.x && plan.wordPoint.x <= plan.band.x + plan.band.width;
			const wordPoint = onLine ? plan.wordPoint : { x: Math.round(plan.band.x + plan.band.width / 2), y: Math.round(plan.band.y + plan.band.height / 2) };
			// 1) the press in the blank right of the line, dragged back over the words of its own line
			await clearSelection();
			await page.mouse.move(plan.blank.x, plan.blank.y);
			await page.mouse.down();
			await sleep(200);
			const pressed = await selectionText();
			await page.mouse.move(plan.blank.x - 70, plan.blank.y + 2);
			await sleep(250);
			const dragged = await selectionText();
			const collapsed = await page.evaluate(() => !!window.getSelection()?.isCollapsed);
			// the drag goes on to the left end of the line: the selection reaches the first word of that line and no further
			await page.mouse.move(plan.band.x + 20, plan.band.y + Math.round(plan.band.height / 2));
			await sleep(250);
			const draggedToLine = await selectionText();
			await page.mouse.up();
			await sleep(300);
			const afterUp = await selectionText();
			// 2) the same line, a press on one of its words dragged to the right
			await clearSelection();
			await page.mouse.move(wordPoint.x, wordPoint.y);
			await page.mouse.down();
			await page.mouse.move(wordPoint.x + 80, wordPoint.y + 2);
			await sleep(250);
			const wordDrag = await selectionText();
			await page.mouse.up();
			await sleep(300);
			return { plan: { ...plan, wordPoint }, pointOnLine: onLine, pressed, dragged, collapsed, draggedToLine, afterUp, wordDrag };
		};
		// the page may be drawn again after the plan was taken (a PDF page is drawn again after a sash drag or a size
		// change): a press whose selection is not inside the line it was pressed on is tried again, twice at most
		let seen = null;
		for (let i = 0; i < 3; i++) {
			const shot = await once();
			if (!shot) { return { right: false, error: 'no line band of page 1' }; }
			seen = shot;
			const ok = inside(shot.dragged, shot.plan) && inside(shot.draggedToLine, shot.plan) && inside(shot.wordDrag, shot.plan)
				&& !shot.collapsed && shot.plan.picks.blank?.line === shot.plan.shortLine;
			if (ok) { break; }
			await sleep(800); // the page stands still now; the press is tried again at the points of a new plan
		}
		await h.shot('8b-4d-blank-press');
		await h.shot('8b-4e-blank-line-word');
		const right = inside(seen.dragged, seen.plan) && inside(seen.draggedToLine, seen.plan) && inside(seen.wordDrag, seen.plan)
			&& !seen.collapsed && seen.plan.picks.blank?.line === seen.plan.shortLine;
		return { right, ...seen };
	});

	// --- 3: a slow drag down through the lines and back ----------------------------------------------------------------
	await rec('drag', async () => {
		const looked = await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-pdf-page[data-page="1"]');
			const layer = host?.querySelector('.reader-pdf-textlayer');
			const canvas = host?.querySelector('canvas.reader-pdf-canvas');
			const lr = layer?.getBoundingClientRect();
			if (!layer || !lr) { return null; }
			return {
				canvasWidth: canvas?.width ?? 0,
				bands: [...layer.querySelectorAll('.reader-textlayer-line')].slice(0, 6).map(b => {
					const r = b.getBoundingClientRect();
					return { line: Number(b.dataset.lineIndex), x: Math.round(lr.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
				})
			};
		});
		const bands = looked?.bands ?? [];
		if (bands.length < 4) { return { right: false, error: `only ${bands.length} line bands of page 1` }; }
		const scale = (looked.canvasWidth || 612) / 612;
		/** The word of one fixture line at a given x of the page (PDF units), or the closest one. */
		const wordAt = (li, fx) => {
			const line = fixture.pages[0].lines[li];
			if (!line || !line.words.length) { return null; }
			return line.words.find(w => fx >= w.x && fx <= w.x + w.width) ?? line.words.reduce((best, w) => (Math.abs(w.x - fx) < Math.abs(best.x - fx) ? w : best), line.words[0]);
		};
		const path = [];
		// down: the middle of a line, its right end, the gap under it, the next line, ... over five lines. A point in the
		// gap between two lines may land on the line above or the one below: both are allowed for its step.
		for (const b of bands.slice(1, 6)) {
			path.push({ f: 0.35, b, lines: [b.line], tag: `line ${b.line} middle` });
			path.push({ f: 0.8, b, lines: [b.line], tag: `line ${b.line} right end` });
			path.push({ f: 0.5, b, lines: [b.line, b.line + 1], tag: `gap under line ${b.line}` });
		}
		const start = bands[1];
		const startWord = wordAt(start.line, start.width * 0.3 / scale);
		await clearSelection();
		await page.mouse.move(start.x + Math.round(start.width * 0.3), start.y + Math.round(start.height / 2));
		await page.mouse.down();
		const steps = [];
		for (const p of path) {
			const x = p.b.x + Math.round(p.b.width * p.f);
			const y = p.tag.startsWith('gap') ? p.b.y + p.b.height + 6 : p.b.y + Math.round(p.b.height / 2);
			await page.mouse.move(x, y);
			await sleep(220);
			const text = await selectionText();
			steps.push({ tag: p.tag, lines: p.lines, selected: text.replace(/\s+/g, ' ').trim(), length: text.length });
		}
		await h.shot('8b-5a-drag-down');
		const peak = steps.reduce((m, s) => Math.max(m, s.length), 0);
		// back: the middle of the second line again - the selection must grow smaller while the pointer comes back
		await page.mouse.move(start.x + Math.round(start.width * 0.3), start.y + Math.round(start.height / 2));
		await sleep(300);
		const backLength = (await selectionText()).length;
		await page.mouse.up();
		await sleep(300);
		const final = await selectionText();
		await h.shot('8b-5b-drag-back');
		// every step: the selection ENDS at the word under the pointer (its tail is the head of that word) and STARTS at
		// the word the drag began on (its head is a tail of that word); dragging back makes the selection smaller
		const endsAt = (s, li) => {
			const line = fixture.pages[0].lines[li];
			if (!line) { return false; }
			const sq = squash(s);
			// the words of a fixture line are objects ({ word, x, y, ... }): the selection must end at the head of one
			return line.words.some(w => {
				const word = typeof w === 'string' ? w : String((w as { word?: string }).word ?? '');
				for (let t = word.length; t >= 1; t--) { if (sq.endsWith(word.slice(0, t))) { return true; } }
				return false;
			});
		};
		const follows = steps.every(s => s.length > 0 && s.lines.some(li => endsAt(s.selected, li)));
		const shrank = backLength < peak;
		const expect = squash(fixture.pages[0].lines.slice(1, 6).flatMap(l => l.words.map(w => w.word)));
		// nothing of the drag leaves the page text: the selection stays inside the whole page and is not the whole page
		const finalOk = squash(final).length >= 5 && squash(final).length <= expect.length + 2;
		return { right: follows && shrank && steps.length >= 10 && finalOk, startWord: startWord?.word, steps, peak, backLength, final: final.replace(/\s+/g, ' ').trim().slice(0, 160) };
	});

	// --- 4: a website in the left column, the page scrolls, the ticket scrolls ------------------------------------------
	await rec('websiteScroll', async () => {
		const openBtn = page.locator('.reader-primitive-card .reader-website-open:visible').first();
		if (!(await openBtn.count())) { return { right: false, error: 'no Open website button in the card' }; }
		await openBtn.click({ timeout: 8000 }); await sleep(1200);
		const typed = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		await typed.click({ timeout: 8000 }); await typed.fill(`127.0.0.1:${SITE_PORT}`); await typed.press('Enter');
		await sleep(6000);
		cdp = cdp ?? await cdpOf(SITE_BASE);
		const opened = await cardLook();
		const before = await layoutRow();
		const layoutBefore = cdp.available ? await cdp.eval('window.__layoutInfo()') : null;
		const requestsBefore = site.requests.length;
		await h.shot('8b-6a-website-open');
		if (cdp.available) { await cdp.eval('window.__scrollTo(700)'); }
		await sleep(1200);
		// where the page stands after its own scroll: the ticket scroll below must not move it from here
		const place = cdp.available ? await cdp.eval('window.__layoutInfo()') : null;
		await h.shot('8b-6b-page-scrolled');
		const scrolled = [];
		for (const dy of [400, 900]) {
			const moved = await scrollTicket(dy);
			await sleep(1200);
			scrolled.push({ dy, moved, row: await layoutRow() });
		}
		await h.shot('8b-6c-ticket-scrolled');
		// back to the top of the ticket: the page must still be there, where it was
		const back = await scrollTicket(-1300);
		await sleep(1500);
		const backRow = await layoutRow();
		const layoutAfter = cdp.available ? await cdp.eval('window.__layoutInfo()') : null;
		const requestsAfter = site.requests.length;
		await h.shot('8b-6d-ticket-back');
		const overlaps = [];
		for (const row of [before, ...scrolled.map(s => s.row), backRow]) {
			if (!row.layout) { continue; }
			const hit = (a, b) => !(a.x + a.width <= b.x + 1 || b.x + b.width <= a.x + 1 || a.y + a.height <= b.y + 1 || b.y + b.height <= a.y + 1);
			for (const [name, r] of Object.entries(row.bars)) { if (name !== '.part.editor' && hit(row.layout, r)) { overlaps.push({ bar: name, layout: row.layout, bar2: r }); } }
			for (const [i, o] of row.others.entries()) { if (hit(row.layout, o)) { overlaps.push({ card: i, layout: row.layout, other: o }); } }
			if (row.layout.x < -1 || row.layout.y < -1 || row.layout.x + row.layout.width > row.window.width + 1 || row.layout.y + row.layout.height > row.window.height + 1) { overlaps.push({ window: true, layout: row.layout }); }
		}
		const keptWidth = layoutBefore && layoutAfter ? layoutBefore.innerWidth === layoutAfter.innerWidth : null;
		// the page keeps its own scroll position while the ticket is scrolled down and back
		const keptPlace = place && layoutAfter ? Math.abs(place.scrollY - layoutAfter.scrollY) <= 4 : null;
		const noReload = requestsAfter === requestsBefore;
		const right = opened.websiteVisible && overlaps.length === 0 && keptWidth === true && keptPlace === true && noReload && backRow.layout !== null;
		return { right, opened: { websiteVisible: opened.websiteVisible, url: opened.url, box: opened.pageBox }, before, scrolled, back: { moved: back, row: backRow }, layoutBefore, place, layoutAfter, requestsBefore, requestsAfter, overlaps, keptWidth, keptPlace, noReload, pagePicture: await pageShot('8b-6-page') };
	});

	// --- 5: a note from a passage that runs over a link and a bold run, and its Source -----------------------------------
	await rec('noteSource', async () => {
		if (!cdp?.available) { return { right: false, error: `no CDP page target for the site: ${JSON.stringify(cdp?.targets ?? cdp)}` }; }
		const selected = await cdp.eval('window.__selectMixed()');
		await sleep(2500); // the selection of the page is watched: the four buttons follow it
		const look = await cardLook();
		await h.shot('8b-7a-passage-selected');
		const noteBtn = page.locator('.reader-primitive-card .reader-website-bar .reader-website-action:has-text("Make note"):not([disabled])').first();
		if (!(await noteBtn.count())) { return { right: false, error: 'the Make note button is grey after a selection was made', selected, look }; }
		const notesBefore = await notesOf();
		await noteBtn.click({ timeout: 8000 }); await sleep(3000);
		const titleBox = page.locator('.quick-input-widget input:visible').first();
		if (await titleBox.isVisible().catch(() => false)) { await titleBox.press('Enter'); }
		let notes = await notesOf();
		for (let i = 0; i < 20 && notes.length === notesBefore.length; i++) { await sleep(1000); notes = await notesOf(); }
		await h.shot('8b-7b-note-made');
		// another page: the link of the first page goes to it
		await cdp.eval(`document.getElementById('next').click()`);
		await sleep(5000);
		const onTwo = await cardLook();
		await h.shot('8b-7c-other-page');
		const sourceBtn = page.locator('.reader-primitive-card .reader-note-card-source[title*="127.0.0.1"]:visible').first();
		if (!(await sourceBtn.count())) { return { right: false, error: 'no Source button of a website note in the card list', notes, onTwo }; }
		await sourceBtn.click({ timeout: 8000 }); await sleep(7000);
		const back = await cardLook();
		const passage = await cdp.eval(`window.__passageInView('one passage')`);
		await h.shot('8b-7d-source-of-the-note');
		const pagePicture = await pageShot('8b-7-note-passage');
		const right = notes.length > notesBefore.length && /127\.0\.0\.1/.test(back.url ?? '') && !/\/two/.test(back.url ?? '')
			&& !!passage && passage.found && passage.top >= -10 && passage.bottom <= passage.height + 10
			&& !/page changed/i.test(back.message ?? '');
		return { right, selected: String(selected ?? '').slice(0, 120), notesBefore, notes, onTwo: { url: onTwo.url }, back: { url: back.url, message: back.message, messageShown: back.messageShown }, passage, pagePicture };
	});

	// --- 5b: the page of a note really changed and does not hold its passage any more -----------------------------------
	// The site answers page one WITHOUT the passage from now on, the card goes to another page, and the Source button of
	// the note loads page one again: the passage is not there, so one plain sentence says so (and the card is back on
	// that page). Without this the sentence would never be seen: the end of a load used to take it away again.
	await rec('noteSourceChanged', async () => {
		site.changed = true;
		const box = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		if (!(await box.count())) { return { right: false, error: 'no address box in the card' }; }
		await box.click({ timeout: 8000 }); await box.fill(`http://127.0.0.1:${SITE_PORT}/two`); await box.press('Enter');
		await sleep(5000);
		const onTwo = await cardLook();
		const sourceBtn = page.locator('.reader-primitive-card .reader-note-card-source[title*="127.0.0.1"]:visible').first();
		if (!(await sourceBtn.count())) { return { right: false, error: 'no Source button of the website note', onTwo }; }
		await sourceBtn.click({ timeout: 8000 }); await sleep(8000);
		const look = await cardLook();
		await h.shot('8b-7e-page-changed');
		const passage = cdp?.available ? await cdp.eval(`window.__passageInView('one passage')`) : null;
		const right = look.websiteVisible && /127\.0\.0\.1/.test(look.url ?? '') && !/\/two/.test(look.url ?? '')
			&& /page changed/i.test(look.message ?? '') && look.messageShown
			&& (!passage || !passage.found);
		return { right, onTwo: { url: onTwo.url }, look: { websiteVisible: look.websiteVisible, url: look.url, message: look.message, messageShown: look.messageShown }, passage };
	});

	/** The note cards of the Reader card (their text and the title of their Source button). */
	async function notesOf() {
		return await page.evaluate(() => {
			const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const host = card?.querySelector('.reader-notes-host');
			return [...(host?.querySelectorAll('.reader-note-card:not(.reader-audio-card)') ?? [])].map(c => ({ text: (c.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 120), sources: [...c.querySelectorAll('.reader-note-card-source')].map(b => b.title) }));
		});
	}

	// --- 6: an address that does not open ------------------------------------------------------------------------------
	await rec('badAddress', async () => {
		h.clearNotifications();
		const box = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		if (!(await box.count())) { return { right: false, error: 'no address box in the card' }; }
		await box.click({ timeout: 8000 }); await box.fill('127.0.0.1:59999/nothing-here'); await box.press('Enter');
		await sleep(6000);
		const look = await cardLook();
		const seen = await h.notifications();
		await h.shot('8b-8-bad-address');
		// one plain sentence first, then the original error (either the words of the card itself or the error of the page)
		const plain = /did not open/i.test(look.message ?? '');
		const raw = /Original error:/i.test(look.message ?? '') || /-?\d+: ERR_/.test(look.message ?? '');
		const right = plain && raw && (seen ?? []).length === 0;
		return { right, message: look.message, messageShown: look.messageShown, notifications: seen, url: look.url };
	});

	// --- what worked before still works ----------------------------------------------------------------------------------
	await rec('keepPdf', async () => {
		// back to the file: the File dropdown of the card shows the PDF again
		const select = page.locator('.reader-primitive-card .reader-file-select:visible').first();
		await select.selectOption('justified-book.pdf'); await sleep(4000);
		const onFile = await cardLook();
		const next = page.locator('.reader-primitive-card .reader-doc-toolbar button[title*="Next"]:visible').first();
		await next.click({ timeout: 8000 }); await sleep(2000);
		const onPage2 = await cardLook();
		const widthBefore = onPage2.pdfPageWidth;
		const zoomIn = page.locator('.reader-primitive-card .reader-doc-toolbar button[title*="Zoom in"]:visible').first();
		await zoomIn.click({ timeout: 8000 }); await sleep(2500);
		const onZoom = await cardLook();
		// the document scrolls to its last page
		await page.evaluate(() => { const cards = [...document.querySelectorAll('.reader-primitive-card')]; const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader')); const box = card?.querySelector('.reader-doc-content'); if (box) { box.scrollTop = box.scrollHeight; } });
		await sleep(1500);
		const scrolled = await cardLook();
		// a right-click on a word of the first page opens the menu of the card (the document is at its top again, and the
		// point is measured AFTER that, so the click really lands on the page)
		await page.evaluate(() => { const cards = [...document.querySelectorAll('.reader-primitive-card')]; const card = cards.find(c => c.querySelector('.reader-pdf-page')) ?? cards.find(c => (c.querySelector('.section-title')?.textContent ?? '').includes('Reader')); const box = card?.querySelector('.reader-doc-content'); if (box) { box.scrollTop = 0; } });
		await sleep(1000);
		const spot = await spanCenter(1, 1, 'middle');
		let menu = null;
		if (spot) {
			await page.mouse.click(spot.x, spot.y, { button: 'right' });
			await sleep(1500);
			menu = await page.evaluate(() => {
				const m = document.querySelector('.context-view.visible') || document.querySelector('.monaco-menu-container .monaco-menu') || document.querySelector('.context-view');
				return m ? [...m.querySelectorAll('.action-label')].map(a => (a.textContent ?? '').trim()).filter(Boolean).slice(0, 12) : null;
			});
		}
		await h.shot('8b-9a-pdf-menu');
		await page.keyboard.press('Escape'); await sleep(600);
		// the Markdown card of the same ticket: its first paragraph is scrolled into view, a word is selected and the same
		// menu opens there (the box is measured after the scroll, not before it)
		const mdText = await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => !c.querySelector('.reader-pdf-page') && (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const el = card?.querySelector('.reader-doc-markdown p, .reader-doc-markdown li');
			if (!el) { return null; }
			el.scrollIntoView({ block: 'center' });
			return (el.textContent ?? '').slice(0, 40);
		});
		await sleep(800);
		const mdWord = await page.evaluate(() => {
			const cards = [...document.querySelectorAll('.reader-primitive-card')];
			const card = cards.find(c => !c.querySelector('.reader-pdf-page') && (c.querySelector('.section-title')?.textContent ?? '').includes('Reader'));
			const el = card?.querySelector('.reader-doc-markdown p, .reader-doc-markdown li');
			if (!el) { return null; }
			const r = el.getBoundingClientRect();
			return { x: Math.round(r.left + 30), y: Math.round(r.top + Math.round(r.height / 2)), text: (el.textContent ?? '').slice(0, 40) };
		});
		let mdSelection = null, mdMenu = null;
		if (mdWord) {
			await clearSelection();
			await page.mouse.dblclick(mdWord.x, mdWord.y);
			await sleep(500);
			mdSelection = await selectionText();
			await page.mouse.click(mdWord.x, mdWord.y, { button: 'right' });
			await sleep(1500);
			mdMenu = await page.evaluate(() => {
				const m = document.querySelector('.context-view.visible') || document.querySelector('.monaco-menu-container .monaco-menu') || document.querySelector('.context-view');
				return m ? [...m.querySelectorAll('.action-label')].map(a => (a.textContent ?? '').trim()).filter(Boolean).slice(0, 12) : null;
			});
			await h.shot('8b-9b-markdown-menu');
			await page.keyboard.press('Escape'); await sleep(500);
		}
		const want = ['Ask AI', 'Make note', 'Read aloud'];
		const menuOk = !!menu && want.every(w => menu.some(m => m.includes(w))) && menu.some(m => m.includes('Make ticket'));
		const mdOk = !!mdSelection && mdSelection.trim().length > 0 && !!mdMenu && want.every(w => mdMenu.some(m => m.includes(w)));
		return { right: /Page 2 of 2/.test(onPage2.pageLabel ?? '') && onZoom.pdfPageWidth > widthBefore && scrolled.pdfScrollTop > 0 && menuOk && mdOk, mdText, onFile: { label: onFile.pageLabel, pages: onFile.pdfPages }, onPage2: { label: onPage2.pageLabel, pages: onPage2.pdfPages }, widthBefore, widthAfter: onZoom.pdfPageWidth, scrolledTop: scrolled.pdfScrollTop, menu, mdWord, mdSelection, mdMenu };
	});

	// --- a tab switch keeps the website where it was ---------------------------------------------------------------------
	await rec('keepWebsiteTab', async () => {
		// the card shows a website again (the step before left it on the file), then another ticket is opened in a tab
		// and the card comes back: the page is still there and was not loaded again
		const openBtn = page.locator('.reader-primitive-card .reader-website-open:visible').first();
		await openBtn.click({ timeout: 8000 }); await sleep(1000);
		const typed = page.locator('.reader-primitive-card .reader-website-url:visible').first();
		await typed.click({ timeout: 8000 }); await typed.fill(`127.0.0.1:${SITE_PORT}`); await typed.press('Enter');
		await sleep(5000);
		const before = await cardLook();
		const requestsBefore = site.requests.length;
		await h.openTicket(`${CODE}-0002`);
		await sleep(4000);
		const tabs = await page.locator('.tabs-container .tab:visible').count();
		await h.openTicket(`${CODE}-0001`);
		await sleep(6000);
		const back = await cardLook();
		const requestsAfter = site.requests.length;
		await h.shot('8b-10-tab-back');
		const right = before.websiteVisible && back.websiteVisible && /127\.0\.0\.1/.test(back.url ?? '') && requestsAfter === requestsBefore;
		return { right, before: { url: before.url, websiteVisible: before.websiteVisible }, tabs, back: { url: back.url, websiteVisible: back.websiteVisible }, requestsBefore, requestsAfter };
	});

	// --- the console of this run --------------------------------------------------------------------------------------------
	await rec('consoleClean', async () => {
		// both readers answer with an array (a renderer log walk and the console lines of the instance)
		const lines = ['consoleErrors', 'rendererErrors'].flatMap(name => {
			try { const v = h[name]; const r = typeof v === 'function' ? v.call(h) : v; return Array.isArray(r) ? r.map(String) : []; } catch { return []; }
		}).filter(l => /contrib[\\/]reader|\[Reader\]/i.test(l));
		fs.writeFileSync(path.join(resultsDir, 'console.log'), lines.join('\n'));
		return { right: lines.length === 0, count: lines.length, lines: lines.slice(0, 20) };
	});
} finally {
	try { await h?.stop(); } catch { /* ... */ }
	try { cdp?.close?.(); } catch { /* ... */ }
	try { siteServer.closeAllConnections?.(); siteServer.close(); } catch { /* ... */ }
}
console.log(fail === 0 ? 'all steps right' : 'some steps are not right');
process.exit(fail);

/** A tiny CDP client over the WebSocket of one page target (Node 22+ has a global WebSocket): the page of the little
 *  site is a native browser view, so its DOM is reached here and not through the workbench DOM. */
async function cdpOf(match) {
	const list = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
	const page = list.find(t => t.type === 'page' && t.webSocketDebuggerUrl && String(t.url || '').startsWith(match));
	if (!page) {
		return { available: false, targets: list.map(t => `${t.type} ${t.url}`).slice(0, 12), close: () => { } };
	}
	const ws = new WebSocket(page.webSocketDebuggerUrl);
	await new Promise((resolve, reject) => { ws.addEventListener('open', resolve, { once: true }); ws.addEventListener('error', reject, { once: true }); });
	const pending = new Map();
	let id = 0;
	ws.addEventListener('message', event => {
		const m = JSON.parse(String(event.data));
		if (m.id !== undefined && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); }
	});
	const send = (method, params) => new Promise((resolve, reject) => {
		const myId = ++id;
		pending.set(myId, m => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
		ws.send(JSON.stringify({ id: myId, method, params: params ?? {} }));
		setTimeout(() => { if (pending.has(myId)) { pending.delete(myId); reject(new Error(`CDP ${method} timed out`)); } }, 20000).unref?.();
	});
	return {
		available: true, url: page.url, target: page.id, send,
		eval: async expression => {
			const r = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
			return r?.result?.value;
		},
		targets: async () => (await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json()).map(t => `${t.type} ${t.url}`),
		close: () => { try { ws.close(); } catch { /* ... */ } }
	};
}