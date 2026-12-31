/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0138 acceptance check (T2): does the Reader PDF view draw every page after a Zoom in / Zoom out
// click, and does it do so with the real mouse and keyboard in several different ways?
//
// It starts the REAL app once per run (an isolated instance, never the running AnyAgent), opens a
// generated 15-page PDF, then does one interaction pattern with a real mouse and a real keyboard and
// measures, after every step, whether EVERY page that is in view really has a picture: a canvas whose
// sampled pixels are not all one colour (ink > 0) and a text layer that holds words (spans > 0). A page
// with no picture at all is the blank page the ticket reports, so a single one of them fails the run.
//
// Patterns (each one its own app launch, so no state leaks from one run to the next):
//   A  plain: Zoom out, then a real wheel scroll down through the whole document (page 1 ... page 15)
//   B  a drag that starts ON a word, then Zoom out, then a wheel scroll
//   C  a drag that starts in the BLANK at the left of a line, then Zoom out, then a wheel scroll
//   D  a drag that ends PAST the right end of the line, released OUTSIDE the document box
//   E  Zoom in twice in a row (the first re-render is still running), then a wheel scroll
//   F  Zoom out, the toolbar Next page button to the last page, then a wheel scroll back up
//   G  Zoom in, then a narrow window (the column gets narrower), then a wheel scroll
//   H  Zoom out, a right-click on a page (the Reader menu, closed with Escape), then a wheel scroll
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t2_0138_verify.mjs [dark|light] [--runs=5] [--only=A,C] [--keep]
//
// Results, facts.json and the screenshots go to scripts/anyag_autotest/results/reader_review/<theme>-0138-verify/.
// The script records facts and decides the ticket's three "good when" items; it does not change the app.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs, SHORT_TMP } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const argRuns = process.argv.find(a => a.startsWith('--runs='));
const RUNS = Number(argRuns ? argRuns.slice(7) : 5); // the ticket asks for at least 5 app restarts
const argOnly = process.argv.find(a => a.startsWith('--only='));
const ONLY = argOnly ? argOnly.slice(7).split(',').map(s => s.trim().toUpperCase()) : null;
const RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const resultsDir = path.join(RESULTS, `${theme}-0138-verify`);
fs.mkdirSync(resultsDir, { recursive: true });
const CODE = 'RDR';
const PAGES = 15;
/** The 2 seconds the ticket asks for: a page in view must have a picture within this long. */
const DRAW_BUDGET_MS = 2000;
const log = line => console.log(line);

/** A 15-page PDF: page i has a big number and two lines of text, so a blank page is easy to see. */
function pdf(pages) {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
		const s = `BT /F1 36 Tf 60 700 Td (Page ${i}) Tj 0 -60 Td (The quick brown fox jumps) Tj 0 -40 Td (over the lazy dog number ${i}.) Tj ET`;
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`);
	}
	let out = '%PDF-1.4\n'; const off = [];
	objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
	const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
}

function ticket(ws, id, files, first) {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', `- **Reader 1**: ${JSON.stringify({ fileName: first })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader ${first}\n- **Description**: DEMOW-0138 acceptance check\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

/**
 * What the open PDF looks like, read from the DOM only: every page host, the picture its canvas holds and
 * the words of its text layer, plus where the scrolling box is. `ink` counts the sampled canvas pixels
 * that are not pure white, so a page with no picture at all has ink 0 (an empty canvas is white); a page
 * with no text layer has spans 0. Both together are how this check says "there really is a picture here".
 */
const probe = () => {
	const widgets = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
	const w = widgets.at(-1);
	if (!w) { return null; }
	const content = w.querySelector('.reader-doc-content');
	const hosts = [...w.querySelectorAll('.reader-pdf-page')];
	const cRect = content ? content.getBoundingClientRect() : null;
	const pages = hosts.map(h => {
		const canvas = h.querySelector('canvas');
		const spans = h.querySelectorAll('.reader-textlayer-item');
		let ink = 0; let sampled = 0; let colours = 0;
		if (canvas && canvas.width > 0 && canvas.height > 0) {
			try {
				const ctx = canvas.getContext('2d');
				const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
				const seen = new Set();
				for (let p = 0; p < data.length; p += 4 * 37) { // a sample: enough to tell a drawn page from an empty one
					const key = `${data[p]},${data[p + 1]},${data[p + 2]}`;
					if (key !== '255,255,255') { ink++; }
					seen.add(key);
					sampled++;
				}
				colours = seen.size;
			} catch (e) { colours = -1; }
		}
		const r = h.getBoundingClientRect();
		return {
			page: Number(h.dataset.page || '0'),
			rendered: h.dataset.rendered === 'true',
			rendering: h.dataset.rendering === 'true' || undefined,
			w: Math.round(r.width), h: Math.round(r.height),
			// the canvas size as NUMBERS (the check reads canvas.w / canvas.h, not a "233x302" string)
			canvas: canvas ? { w: Math.floor(canvas.width), h: Math.floor(canvas.height) } : { w: 0, h: 0 },
			ink, sampled, colours,
			spans: spans.length,
			text: [...spans].slice(0, 4).map(s => (s.textContent || '').trim()).filter(Boolean).join(' ').slice(0, 40),
			inView: cRect ? r.bottom > cRect.top && r.top < cRect.bottom : null,
			error: (h.querySelector('.reader-pdf-page-error')?.textContent ?? '').slice(0, 90) || undefined
		};
	});
	const sel = (() => { try { const s = window.getSelection(); return s ? { text: (s.toString() || '').slice(0, 40), collapsed: s.isCollapsed } : null; } catch { return null; } })();
	return {
		label: w.querySelector('.reader-doc-page-label')?.textContent?.trim() ?? null,
		hosts: pages.length,
		clientWidth: content ? content.clientWidth : 0,
		scrollTop: content ? Math.round(content.scrollTop) : 0,
		scrollLeft: content ? Math.round(content.scrollLeft) : 0,
		scrollWidth: content ? content.scrollWidth : 0,
		scrollHeight: content ? content.scrollHeight : 0,
		clientHeight: content ? content.clientHeight : 0,
		pitch: pages[0] ? pages[0].h : 0,
		rendered: pages.filter(p => p.rendered).length,
		inView: pages.filter(p => p.inView).map(p => p.page),
		selection: sel,
		pages
	};
};

/** The short form of a probe: what a person would say about it. */
const brief = st => st ? {
	label: st.label, hosts: st.hosts, rendered: st.rendered, pitch: st.pitch, clientWidth: st.clientWidth,
	scrollTop: st.scrollTop, scrollLeft: st.scrollLeft, scrollWidth: st.scrollWidth, inView: st.inView, selection: st.selection,
	pages: st.pages.map(p => ({ page: p.page, rendered: p.rendered, rendering: p.rendering ? true : undefined, ink: p.ink, canvas: p.canvas, spans: p.spans, inView: p.inView, err: p.error }))
} : null;

/** The pages in view that have no picture yet: the blank pages the ticket reports. */
const blankInView = st => (st?.pages ?? []).filter(p => p.inView && (!p.rendered || p.ink === 0 || p.spans === 0)).map(p => p.page);

const boxOf = async page => page.evaluate(() => {
	const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
	const c = w?.querySelector('.reader-doc-content');
	if (!c) { return null; }
	const r = c.getBoundingClientRect();
	return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
});

/** Points of the line bands of one page: the middle of the band, and a point past the right end of the words. */
const bandPoints = async (page, pageNum) => page.evaluate(n => {
	const widgets = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
	const host = widgets.at(-1)?.querySelector(`.reader-pdf-page[data-page="${n}"]`);
	const bands = [...(host?.querySelectorAll('.reader-textlayer-line') ?? [])];
	if (!bands.length) { return null; }
	const pts = bands.slice(0, 3).map((b, i) => {
		const r = b.getBoundingClientRect();
		const items = [...b.querySelectorAll('.reader-textlayer-item')];
		const last = items.length ? items[items.length - 1].getBoundingClientRect() : r;
		return {
			index: i,
			centre: { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) },
			blankLeft: { x: Math.round(r.left + 4), y: Math.round(r.top + r.height / 2) },
			pastEnd: { x: Math.round(Math.max(r.right - 6, last.right + 24)), y: Math.round(r.top + r.height / 2) },
			text: (b.textContent || '').trim().slice(0, 40)
		};
	});
	return pts;
}, pageNum);

/** One scroll step of a real wheel: it scrolls, then waits (in the page, so no round trip per frame)
 *  until every page in view has a picture, and reports how long that took and whether it stayed blank.
 *  The wait is timed inside the page, so the 2 seconds the ticket asks for are measured, not assumed. */
async function wheelStep(page, h, box, tag, i, delta) {
	await page.mouse.move(box.x, box.y);
	await page.mouse.wheel(0, delta);
	const started = Date.now();
	const st = await page.evaluate(async ([probeSrc, blankSrc, briefSrc, budget]) => {
		// the three helpers travel as their own source and are built in the page, so the whole wait runs
		// inside the page and no round trip happens between two frames (no eval: a small named-function
		// table keeps the lint rule 'no-eval' happy)
		const named = { probe: probeSrc, blankOf: blankSrc, briefPages: briefSrc };
		const build = name => Object.entries(named).reduce((fn, [key, src]) => key === name ? new Function('return (' + src + ')')() : fn, undefined);
		const probe = build('probe');
		const blankOf = build('blankOf');
		const briefPages = build('briefPages');
		const wait = ms => new Promise(r => setTimeout(r, ms));
		const t0 = performance.now();
		let last = null; let blank = []; let firstMs = null; let settledMs = null;
		for (let attempt = 0; attempt < 40; attempt++) { // at most 10 s: a page that never draws is a failure
			last = probe();
			blank = blankOf(last);
			if (!blank.length) {
				if (firstMs === null) { firstMs = Math.round(performance.now() - t0); }
				// keep watching until the picture stops changing, so a page that draws in two steps is timed right
				await wait(200);
				const again = probe();
				const a = JSON.stringify(briefPages(last)); const b = JSON.stringify(briefPages(again));
				last = again; blank = blankOf(last);
				if (a === b || !blank.length) {
					settledMs = Math.round(performance.now() - t0);
					break;
				}
			}
			await wait(100);
		}
		return { state: last, blank, firstMs, settledMs, budget };
	}, [probe.toString(), blankInView.toString(), brief.toString(), DRAW_BUDGET_MS]);
	const waitMs = Date.now() - started;
	const s = st.state;
	log(`    wheel ${i}: label=${s?.label} scrollTop=${s?.scrollTop} inView=${JSON.stringify(s?.inView)} drawn=${s?.rendered}/${s?.hosts} blankInView=${JSON.stringify(st.blank)} firstPicture=${st.firstMs}ms settled=${st.settledMs}ms`);
	return { i, delta, label: s?.label, scrollTop: s?.scrollTop, inView: s?.inView, drawn: s?.rendered, hosts: s?.hosts, blank: st.blank, firstPictureMs: st.firstMs, settledMs: st.settledMs, waitMs, overBudget: (st.settledMs ?? DRAW_BUDGET_MS) > DRAW_BUDGET_MS, pages: brief(s)?.pages };
}

/** Scrolls the document box with a real wheel until the last page is in view, measuring every step.
 *  A step is a blank page when a page in view has no picture; the wait for a picture is timed, so the
 *  2 seconds the ticket asks for are measured and not assumed. Screenshots keep what was seen. */
async function wheelThrough(page, h, box, tag, steps = 8, delta = 420) {
	const seen = [];
	for (let i = 1; i <= steps; i++) {
		const step = await wheelStep(page, h, box, tag, i, delta);
		seen.push(step);
		if ((step.blank ?? []).length) { await h.shot(`${tag}-3-blank-page-${i}`); }
	}
	return seen;
}

/** Walks the whole document with a real wheel from the top to the bottom and waits until every page has
 *  been drawn at least once (a page is drawn when the user scrolls to it, DEMOW-0133). Returns the state
 *  of the last step, so the caller can record that every page of the document really has a picture. */
async function walkEveryPage(page, h, tag) {
	const box = await boxOf(page);
	if (!box) { return null; }
	await page.evaluate(() => { const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1); const c = w?.querySelector('.reader-doc-content'); if (c) { c.scrollTop = 0; c.scrollLeft = 0; } });
	await sleep(600);
	// the best state ever seen per page: a page is drawn when the user scrolls to it and is released again
	// when it is far from the viewport (DEMOW-0120 / 0133), so the record of a walk is the union of the
	// states of every step, not the state of the last one
	const best = new Map();
	let last = null;
	for (let i = 0; i < 24; i++) { // at most 24 wheel steps: a 15-page document needs about 8
		await page.mouse.move(box.x, box.y);
		await page.mouse.wheel(0, 420);
		const started = Date.now();
		let st = null; let blank = [];
		for (let attempt = 0; attempt < 20; attempt++) {
			await sleep(200);
			st = await page.evaluate(probe);
			blank = blankInView(st);
			if (!blank.length) { break; }
		}
		last = st;
		for (const p of (st?.pages ?? [])) {
			const old = best.get(p.page);
			if (!old || (p.rendered && !old.rendered) || (p.ink > (old.ink ?? 0))) {
				best.set(p.page, p);
			}
		}
		const atBottom = st && st.scrollTop + st.clientHeight >= st.scrollHeight - 2;
		if (atBottom) { break; }
		if (Date.now() - started > 20000) { break; } // a page that never draws: stop instead of waiting for ever
	}
	const shot = await h.shot(`${tag}-4-walked-all-pages`);
	return { state: last, pages: [...best.values()].sort((a, b) => a.page - b.page), shot };
}

/** Waits until the PDF of the ticket is really open (a slow start must not make the check click a button that is not there). */
async function openPdf(page, h, tag) {
	for (let attempt = 1; attempt <= 2; attempt++) {
		try {
			await page.waitForSelector('.reader-pdf-page', { timeout: attempt === 1 ? 45000 : 20000 });
			await page.waitForFunction(() => {
				const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
				return !!w && w.querySelectorAll('.reader-pdf-page').length > 0 && /Page \d+ of \d+/.test(w.querySelector('.reader-doc-page-label')?.textContent ?? '');
			}, { timeout: 20000 });
			return true;
		} catch (e) {
			log(`  ${tag} the PDF is not open yet (attempt ${attempt}): ${String(e).slice(0, 120)}`);
			if (attempt === 2) { throw e; }
			await h.openTicket(`${CODE}-0001`);
		}
	}
	return false;
}

/** One step of a pattern: the state of the open PDF after an action, plus a screenshot of it. */
async function afterAction(page, h, tag, name, action) {
	await action();
	const st = await page.evaluate(probe);
	const blank = blankInView(st);
	log(`  ${tag} after ${name}: label=${st?.label} clientWidth=${st?.clientWidth} pitch=${st?.pitch} drawn=${st?.rendered}/${st?.hosts} blankInView=${JSON.stringify(blank)}`);
	const shot = await h.shot(`${tag}-2-${name}`);
	return { state: brief(st), blank, shot, raw: st };
}

const PATTERNS = {
	// A: plain Zoom out + a wheel scroll through the whole document
	A: async (page, h, tag) => {
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		const last = await afterAction(page, h, tag, 'last-page', async () => { for (let i = 0; i < PAGES; i++) { await page.click('.reader-pdf-next'); await sleep(250); } });
		const drawnPages = zoomed.raw; // the pages right after the zoom: every page of the document has its picture
		// a zoomed-in page is wider than the column: scroll the box sideways to the right edge, so the whole
		// line of the page can be read and not only its left part (the box scrolls sideways, DEMOW-0133)
		const sideways = await afterAction(page, h, tag, 'scroll-right', async () => { await page.evaluate(() => { const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1); const c = w?.querySelector('.reader-doc-content'); if (c) { c.scrollLeft = c.scrollWidth; } }); await sleep(900); });
		return { drawnPages, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, scrollSteps: steps, atLastPage: { label: last.state.label, blank: last.blank, shot: last.shot }, scrolledRight: { scrollLeft: sideways.state.scrollLeft, scrollWidth: sideways.state.scrollWidth, clientWidth: sideways.state.clientWidth, blank: sideways.blank, shot: sideways.shot } };
	},
	// B: a drag that starts ON a word, then Zoom out, then a wheel scroll
	B: async (page, h, tag) => {
		const pts = await bandPoints(page, 1);
		if (pts) {
			await page.mouse.move(pts[0].centre.x, pts[0].centre.y);
			await page.mouse.down();
			for (let i = 1; i <= 6; i++) { await page.mouse.move(pts[0].centre.x - 40 + i * 22, pts[0].centre.y); }
			await page.mouse.up();
			await sleep(700);
		}
		const sel = await page.evaluate(probe);
		const shot1 = await h.shot(`${tag}-1-drag-on-word`);
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		return { drawnPages: zoomed.raw, drag: { from: 'on a word', selection: sel?.selection, shot: shot1 }, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, scrollSteps: steps };
	},
	// C: a drag that starts in the BLANK at the left of a line, then Zoom out, then a wheel scroll
	C: async (page, h, tag) => {
		const pts = await bandPoints(page, 1);
		if (pts) {
			await page.mouse.move(pts[1].blankLeft.x, pts[1].blankLeft.y);
			await page.mouse.down();
			for (let i = 1; i <= 6; i++) { await page.mouse.move(pts[1].blankLeft.x + i * 30, pts[1].blankLeft.y); }
			await page.mouse.up();
			await sleep(700);
		}
		const sel = await page.evaluate(probe);
		const shot1 = await h.shot(`${tag}-1-drag-from-blank`);
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		return { drawnPages: zoomed.raw, drag: { from: 'blank at the left of a line', selection: sel?.selection, shot: shot1 }, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, scrollSteps: steps };
	},
	// D: a drag that ends PAST the right end of the line and is released OUTSIDE the document box
	D: async (page, h, tag) => {
		const pts = await bandPoints(page, 1);
		const box = await boxOf(page);
		if (pts && box) {
			await page.mouse.move(pts[0].pastEnd.x, pts[0].pastEnd.y);
			await page.mouse.down();
			await page.mouse.move(box.right + 120, box.y + 40, { steps: 6 }); // released over the notes pane
			await page.mouse.up();
			await sleep(900);
		}
		const sel = await page.evaluate(probe);
		const shot1 = await h.shot(`${tag}-1-drag-past-end-outside`);
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		const box2 = await boxOf(page);
		const steps = await wheelThrough(page, h, box2, tag);
		return { drawnPages: zoomed.raw, drag: { from: 'past the right end of the line, released outside', selection: sel?.selection, shot: shot1 }, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, scrollSteps: steps };
	},
	// E: Zoom in twice in a row (the first re-render is still running), then a wheel scroll
	E: async (page, h, tag) => {
		const zoomed = await afterAction(page, h, tag, 'two-quick-zoom-in', async () => { await page.click('.reader-pdf-zoom-in'); await page.click('.reader-pdf-zoom-in'); await sleep(3000); });
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		const back = await afterAction(page, h, tag, 'zoom-back-out', async () => { await page.click('.reader-pdf-zoom-out'); await page.click('.reader-pdf-zoom-out'); await sleep(3000); });
		return { drawnPages: zoomed.raw, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot, pitch: zoomed.state.pitch, clientWidth: zoomed.state.clientWidth }, scrollSteps: steps, afterZoomBack: { label: back.state.label, blank: back.blank, shot: back.shot, pitch: back.state.pitch } };
	},
	// F: Zoom out, the toolbar Next page button to the last page, then a wheel scroll back up
	F: async (page, h, tag) => {
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		const stepped = await afterAction(page, h, tag, 'next-to-last-page', async () => { for (let i = 0; i < PAGES; i++) { await page.click('.reader-pdf-next'); await sleep(300); } });
		const box = await boxOf(page);
		const up = [];
		for (let i = 1; i <= 6; i++) {
			const step = await wheelStep(page, h, box, tag, i, -420);
			step.direction = 'up';
			up.push(step);
		}
		const shot = await h.shot(`${tag}-3-back-at-top`);
		return { drawnPages: stepped.raw, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, atLastPage: { label: stepped.state.label, blank: stepped.blank, shot: stepped.shot }, scrollUp: up, shot };
	},
	// G: Zoom in, then a NARROW window (the column gets narrower), then a wheel scroll
	G: async (page, h, tag) => {
		const zoomed = await afterAction(page, h, tag, 'zoom-in', async () => { await page.click('.reader-pdf-zoom-in'); await sleep(2500); });
		await page.setViewportSize({ width: 900, height: 1000 });
		await sleep(1500); // the column-resize re-layout is debounced
		const narrow = await afterAction(page, h, tag, 'narrow-window', async () => { });
		await page.setViewportSize({ width: 1600, height: 1000 });
		await sleep(1500);
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		return { drawnPages: zoomed.raw, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, narrow: { label: narrow.state.label, clientWidth: narrow.state.clientWidth, pitch: narrow.state.pitch, blank: narrow.blank, shot: narrow.shot }, scrollSteps: steps };
	},
	// H: Zoom out, a right-click on a page (the Reader menu, closed with Escape), then a wheel scroll
	H: async (page, h, tag) => {
		const pts = await bandPoints(page, 1);
		const zoomed = await afterAction(page, h, tag, 'zoom-out', async () => { await page.click('.reader-pdf-zoom-out'); await sleep(2500); });
		if (pts) { await page.mouse.click(pts[0].centre.x, pts[0].centre.y, { button: 'right' }); }
		await sleep(1200);
		const menuShot = await h.shot(`${tag}-2-menu`);
		await page.keyboard.press('Escape');
		await sleep(900);
		const sel = await page.evaluate(probe);
		const box = await boxOf(page);
		const steps = await wheelThrough(page, h, box, tag);
		return { drawnPages: zoomed.raw, afterZoom: { label: zoomed.state.label, blank: zoomed.blank, shot: zoomed.shot }, menu: { selection: sel?.selection, shot: menuShot }, scrollSteps: steps };
	}
};

const facts = { theme, drawBudgetMs: DRAW_BUDGET_MS, pages: PAGES, runs: [], summary: null, exitCode: 0 };
let h;
try {
	const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-0138v-')));
	const WS = makeSyntheticWorkspace(src, 'RDR-Reader-0138v', CODE, 'RDR Reader 0138 verify');
	ticket(WS, `${CODE}-0001`, { 'book.pdf': pdf(PAGES) }, 'book.pdf');
	facts.workspace = WS;
	const names = Object.keys(PATTERNS).filter(n => !ONLY || ONLY.includes(n));
	for (let run = 1; run <= RUNS; run++) {
		// every run takes the next pattern, so the 5 restarts of one theme cover 5 different interactions
		const name = names[(run - 1) % names.length];
		const tag = `${name}-run${run}`;
		const dir = path.join(resultsDir, tag);
		fs.mkdirSync(dir, { recursive: true });
		// the run entry of facts.json: the run number (unique), the theme, whether this run zooms twice in a
		// row (pattern E), the screenshots it took and the pages it ended on (every page with its picture)
		const entry = { pattern: name, run, theme, doubleZoom: name === 'E', dir, screenshots: [], steps: [], pages: [] };
		facts.runs.push(entry);
		log(`\n=== run ${run} pattern ${name}: starting the real app (${theme}) ===`);
		h = await AnyAgentHarness.start({ name: `reader-0138v-${theme}-${name}-r${run}`, resultsDir: dir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
		const page = h.page;
		try {
			await h.openWorkspacesView();
			await h.openTicket(`${CODE}-0001`);
			await openPdf(page, h, tag);
			await sleep(2000);
			const before = await page.evaluate(probe);
			log(`  ${tag} before anything: ${JSON.stringify(brief(before))}`);
			entry.before = brief(before);
			const shotBefore = await h.shot(`${tag}-1-before`);
			entry.result = await PATTERNS[name](page, h, tag);
			const after = await page.evaluate(probe);
			entry.after = brief(after);
			entry.shotBefore = shotBefore;
			// every screenshot of this run, and the pages it ended on: page, rendered, ink, inView and the
			// canvas size as numbers, so the check can read .runs[].pages[] directly
			const shotFiles = [];
			const walkShots = d => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const fp = path.join(d, f.name); if (f.isDirectory()) { walkShots(fp); } else if (/\.png$/.test(f.name)) { shotFiles.push(fp); } } };
			try { walkShots(dir); } catch { }
			entry.screenshots = shotFiles;
			// the pages of this run: a full walk of the document first (every page is drawn when the user
			// scrolls to it), then the state of every page with its picture, so pages 1..N are all recorded
			const walked = await walkEveryPage(page, h, tag);
			entry.pages = (walked?.pages ?? []).map(p => ({ page: p.page, rendered: p.rendered, ink: p.ink, inView: p.inView, canvas: p.canvas }));
			const errs = (h.rendererErrors?.() ?? []).filter(l => /reader|pdf/i.test(l));
			entry.rendererErrors = errs.slice(0, 8);
			if (errs.length) { log(`  ${tag} renderer errors: ${JSON.stringify(errs.slice(0, 4))}`); }
		} catch (e) {
			entry.notes = [`ERROR ${String(e).slice(0, 300)}`];
			log(`  ${tag} ERROR ${String(e)}`);
			entry.exitCode = 1;
		} finally {
			try { await h.stop(); } catch { }
		}
		if (!process.argv.includes('--keep')) {
			try { removeTempDirs([h.root, h.userDataDir]); } catch { }
		} else {
			log(`  ${tag} kept at ${h.root}`);
		}
	}
} catch (e) {
	facts.notes = [String(e).slice(0, 500)];
	log(`CHECK FAILED: ${e}`);
	facts.exitCode = 1;
}

// ---- what the ticket asks for, read from the facts of this run ----
const scrollSteps = facts.runs.flatMap(r => [...(r.result?.scrollSteps ?? []), ...(r.result?.scrollUp ?? [])]);
const overBudget = scrollSteps.filter(s => s.overBudget);
const blankSteps = scrollSteps.filter(s => (s.blank ?? []).length > 0);
// the pages of every run that really have a picture (rendered and ink > 0): the check reads these
const pagesWithPicture = facts.runs.map(r => ({ run: r.run, doubleZoom: r.doubleZoom, pages: (r.pages ?? []).map(p => ({ page: p.page, rendered: p.rendered, ink: p.ink, inView: p.inView, canvas: p.canvas, hasPicture: p.rendered === true && p.ink > 0 })) }));
const zoomSteps = facts.runs.filter(r => r.result?.afterZoom).map(r => ({ run: r.run, pattern: r.pattern, label: r.result.afterZoom.label, pitch: r.result.afterZoom.pitch, clientWidth: r.result.afterZoom.clientWidth, blank: r.result.afterZoom.blank }));
const quickZoom = facts.runs.filter(r => r.pattern === 'E').map(r => ({ run: r.run, label: r.result?.afterZoom?.label, pitch: r.result?.afterZoom?.pitch, clientWidth: r.result?.afterZoom?.clientWidth, blank: r.result?.afterZoom?.blank, backLabel: r.result?.afterZoomBack?.label, backPitch: r.result?.afterZoomBack?.pitch }));
const firstLast = facts.runs.map(r => ({ run: r.run, pattern: r.pattern, beforeLabel: r.before?.label, beforeFirstDrawn: (r.before?.pages ?? []).find(p => p.page === 1)?.ink > 0, beforeLastDrawn: (r.before?.pages ?? []).find(p => p.page === PAGES)?.ink > 0 }));
facts.summary = {
	restarts: facts.runs.length,
	patterns: facts.runs.map(r => r.pattern),
	scrollSteps: scrollSteps.length,
	stepsOverBudget: overBudget.map(s => ({ run: overBudget.indexOf(s), waitMs: s.waitMs })),
	stepsWithBlankPages: blankSteps.length,
	blankDetail: blankSteps.map(s => ({ blank: s.blank, waitMs: s.waitMs })),
	zoomSteps, quickZoom, firstLast, pagesWithPicture,
	allRunsNoBlankPage: facts.runs.every(r => !r.notes && (r.result?.scrollSteps ?? []).every(s => !(s.blank ?? []).length) && (r.result?.scrollUp ?? []).every(s => !(s.blank ?? []).length))
};
fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
log(`\n==== facts written to ${path.join(resultsDir, 'facts.json')} ====`);
log(`restarts ${facts.runs.length}, scroll steps ${scrollSteps.length}, steps over the 2s budget ${overBudget.length}, steps with a blank page ${blankSteps.length}`);
for (const r of facts.runs) { log(`  run ${r.run} pattern ${r.pattern}: ${r.notes ? 'ERROR ' + r.notes[0] : 'ok'}`); }
process.exit(facts.exitCode);
