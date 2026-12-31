/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0138 diagnosis (T1): WHY is a PDF page sometimes blank after a Zoom in / Zoom out click?
//
// It starts the REAL app once per interaction pattern (isolated instance, never the running AnyAgent),
// opens a generated 15-page PDF ticket, does the pattern with a real mouse and a real keyboard, then
// zooms and scrolls with a real wheel over every page. For every page it measures whether the page
// really has a picture (a canvas whose pixels are not all one colour) and whether the text layer holds
// words, and it screenshots what it saw. Facts only: it does not decide what is right.
//
// Patterns (each one its own app launch, so no state leaks from one to the next):
//   A  plain: zoom out, wheel scroll down through the whole document
//   B  a drag selects a line first, then zoom, then scroll
//   C  a right-click on a page (the Reader menu, closed with Escape), then zoom, then scroll
//   D  a drag that starts on a page and is RELEASED outside the document box (over the notes pane)
//   E  zoom, then the toolbar Next page button several times, then a wheel scroll
//   F  two quick Zoom in clicks while the first render is still running, then scroll
//   G  zoom, then a real wheel scroll UP from the middle of the document (back to page 1)
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t1_0138_blank_repro.mjs [dark|light] [--runs=7] [--only=A,C] [--keep]
//
// Results and screenshots go to scripts/anyag_autotest/results/reader_review/<theme>-0138/.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs, SHORT_TMP } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const argRuns = process.argv.find(a => a.startsWith('--runs='));
const RUNS = Number(argRuns ? argRuns.slice(7) : 7);
const argOnly = process.argv.find(a => a.startsWith('--only='));
const ONLY = argOnly ? argOnly.slice(7).split(',').map(s => s.trim().toUpperCase()) : null;
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const resultsDir = path.join(HARNESS_RESULTS, `${theme}-0138`);
fs.mkdirSync(resultsDir, { recursive: true });
const CODE = 'RDR';
const facts = { theme, patterns: [], exitCode: 0 };
const log = line => console.log(line);

/** A 15-page PDF: page i has a big number and two lines of text, so a blank page is obvious. */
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
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader ${first}\n- **Description**: DEMOW-0138 blank page diagnosis\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

/**
 * The state of the open PDF, read from the DOM only: the page hosts, what each holds and where the
 * scrolling box is. `ink` counts the sampled pixels of the canvas that are not pure white, so a page
 * with no picture at all has ink 0 (an empty canvas is white).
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
		const spans = h.querySelectorAll('.reader-pdf-textlayer span');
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
		let bandSample = null;
		const band = h.querySelector('.reader-textlayer-line');
		if (band) {
			const br = band.getBoundingClientRect();
			bandSample = { w: Math.round(br.width), h: Math.round(br.height), spans: band.querySelectorAll('span').length };
		}
		return {
			page: Number(h.dataset.page || '0'),
			rendered: h.dataset.rendered === 'true',
			rendering: h.dataset.rendering === 'true' || undefined,
			w: Math.round(r.width), h: Math.round(r.height),
			canvas: canvas ? { w: canvas.width, h: canvas.height } : null,
			ink, sampled, colours,
			spans: spans.length,
			text: [...spans].slice(0, 4).map(s => (s.textContent || '').trim()).filter(Boolean).join(' ').slice(0, 40),
			inView: cRect ? r.bottom > cRect.top && r.top < cRect.bottom : null,
			band: bandSample,
			error: (h.querySelector('.reader-pdf-page-error')?.textContent ?? '').slice(0, 90) || undefined
		};
	});
	const sel = (() => { try { const s = window.getSelection(); return s ? { text: (s.toString() || '').slice(0, 40), collapsed: s.isCollapsed } : null; } catch { return null; } })();
	return {
		label: w.querySelector('.reader-doc-page-label')?.textContent?.trim() ?? null,
		hosts: pages.length,
		clientWidth: content ? content.clientWidth : 0,
		scrollTop: content ? Math.round(content.scrollTop) : 0,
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
	scrollTop: st.scrollTop, inView: st.inView, selection: st.selection,
	pages: st.pages.map(p => ({ p: p.page, r: p.rendered, ing: p.rendering ? 1 : undefined, ink: p.ink, canvas: p.canvas ? `${p.canvas.w}x${p.canvas.h}` : null, spans: p.spans, band: p.band, inView: p.inView, err: p.error }))
} : null;

/** Scrolls the document box with a real wheel until the last page is in view (or `steps` moves).
 *  Screenshots every step where a page in view has no picture, so the blank is kept as evidence. */
async function wheelThrough(page, h, box, tag, steps = 8, delta = 900) {
	const seen = [];
	for (let i = 1; i <= steps; i++) {
		await page.mouse.move(box.x, box.y);
		await page.mouse.wheel(0, delta);
		await sleep(1200); // the pages must draw within the 2 seconds the ticket asks for
		const st = await page.evaluate(probe);
		const blank = (st?.pages ?? []).filter(p => p.inView && (!p.rendered || p.ink === 0));
		log(`    wheel ${i}: label=${st?.label} scrollTop=${st?.scrollTop} inView=${JSON.stringify(st?.inView)} rendered=${st?.rendered} blankInView=${JSON.stringify(blank.map(b => b.page))}`);
		seen.push({ i, label: st?.label, scrollTop: st?.scrollTop, inView: st?.inView, rendered: st?.rendered, blank: blank.map(b => ({ page: b.page, rendered: b.rendered, ink: b.ink, canvas: b.canvas, spans: b.spans, rendering: b.rendering })) });
		if (blank.length) { await h.shot(`${tag}-3-blank-page-${i}`); }
	}
	return seen;
}

const boxOf = async page => page.evaluate(() => {
	const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
	const c = w?.querySelector('.reader-doc-content');
	if (!c) { return null; }
	const r = c.getBoundingClientRect();
	return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
});

/** The centre of a line band of one page, for a real drag / right-click. */
const bandPoint = async (page, pageNum, which = 0) => page.evaluate(([n, w]) => {
	const widgets = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
	const host = widgets.at(-1)?.querySelector(`.reader-pdf-page[data-page="${n}"]`);
	const band = host?.querySelector('.reader-textlayer-line');
	if (!band) { return null; }
	const bands = [...host.querySelectorAll('.reader-textlayer-line')];
	const b = bands[Math.min(w, bands.length - 1)].getBoundingClientRect();
	return { x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2), right: Math.round(b.right), text: (band.textContent || '').trim().slice(0, 40) };
}, [pageNum, which]);

const PATTERNS = {
	// A: plain zoom + wheel scroll
	A: async (page, h, tag) => {
		await page.click('.reader-pdf-zoom-out');
		await sleep(2500);
		const st = await page.evaluate(probe);
		log(`  ${tag} after Zoom out: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-after-zoom`);
		const box = await boxOf(page);
		const seen = await wheelThrough(page, h, box, tag);
		await h.shot(`${tag}-4-after-scroll`);
		return { afterZoom: brief(st), scrollSteps: seen };
	},
	// B: a real drag selects a line, then zoom, then scroll
	B: async (page, h, tag) => {
		const p = await bandPoint(page, 1, 0);
		if (p) {
			await page.mouse.move(p.x - 40, p.y);
			await page.mouse.down();
			for (let i = 1; i <= 6; i++) { await page.mouse.move(p.x - 40 + i * 20, p.y); }
			await page.mouse.up();
			await sleep(600);
		}
		const sel = await page.evaluate(probe);
		log(`  ${tag} after the drag: selection=${JSON.stringify(sel?.selection)}`);
		await h.shot(`${tag}-1-after-drag`);
		await page.click('.reader-pdf-zoom-out');
		await sleep(2500);
		const st = await page.evaluate(probe);
		log(`  ${tag} after Zoom out: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-after-zoom`);
		const box = await boxOf(page);
		const seen = await wheelThrough(page, h, box, tag);
		await h.shot(`${tag}-4-after-scroll`);
		return { selection: sel?.selection, afterZoom: brief(st), scrollSteps: seen };
	},
	// C: a right-click on a page (the Reader menu), Escape, then zoom, then scroll
	C: async (page, h, tag) => {
		const p = await bandPoint(page, 1, 0);
		if (p) { await page.mouse.click(p.x, p.y, { button: 'right' }); }
		await sleep(1200);
		await h.shot(`${tag}-1-menu`);
		await page.keyboard.press('Escape');
		await sleep(800);
		const sel = await page.evaluate(probe);
		log(`  ${tag} after the right-click: selection=${JSON.stringify(sel?.selection)}`);
		await page.click('.reader-pdf-zoom-out');
		await sleep(2500);
		const st = await page.evaluate(probe);
		log(`  ${tag} after Zoom out: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-after-zoom`);
		const box = await boxOf(page);
		const seen = await wheelThrough(page, h, box, tag);
		await h.shot(`${tag}-4-after-scroll`);
		return { selection: sel?.selection, afterZoom: brief(st), scrollSteps: seen };
	},
	// D: a drag that starts on a page and is released OUTSIDE the document box (over the notes pane)
	D: async (page, h, tag) => {
		const p = await bandPoint(page, 1, 0);
		const box = await boxOf(page);
		if (p && box) {
			await page.mouse.move(p.x, p.y);
			await page.mouse.down();
			await page.mouse.move(box.right + 120, box.y + 40, { steps: 6 }); // released over the notes pane
			await page.mouse.up();
			await sleep(800);
		}
		const sel = await page.evaluate(probe);
		log(`  ${tag} after the drag released outside: selection=${JSON.stringify(sel?.selection)}`);
		await h.shot(`${tag}-1-drag-outside`);
		await page.click('.reader-pdf-zoom-out');
		await sleep(2500);
		const st = await page.evaluate(probe);
		log(`  ${tag} after Zoom out: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-after-zoom`);
		const box2 = await boxOf(page);
		const seen = await wheelThrough(page, h, box2, tag);
		await h.shot(`${tag}-4-after-scroll`);
		return { selection: sel?.selection, afterZoom: brief(st), scrollSteps: seen };
	},
	// E: zoom, then the toolbar Next page button several times, then a wheel scroll
	E: async (page, h, tag) => {
		await page.click('.reader-pdf-zoom-out');
		await sleep(2000);
		for (let i = 1; i <= 4; i++) {
			await page.click('.reader-pdf-next');
			await sleep(900);
		}
		const st = await page.evaluate(probe);
		log(`  ${tag} after four Next page clicks: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-after-next`);
		const box = await boxOf(page);
		const seen = await wheelThrough(page, h, box, tag, 6);
		await h.shot(`${tag}-4-after-scroll`);
		return { afterNext: brief(st), scrollSteps: seen };
	},
	// F: two quick Zoom in clicks while the first render is still running, then scroll
	F: async (page, h, tag) => {
		await page.click('.reader-pdf-zoom-in');
		await page.click('.reader-pdf-zoom-in'); // no wait: the first re-render is still running
		await sleep(3000);
		const st = await page.evaluate(probe);
		log(`  ${tag} after two quick Zoom in: ${JSON.stringify(brief(st))}`);
		await h.shot(`${tag}-2-two-quick-zooms`);
		const box = await boxOf(page);
		const seen = await wheelThrough(page, h, box, tag);
		await h.shot(`${tag}-4-after-scroll`);
		return { afterZoom: brief(st), scrollSteps: seen };
	},
	// G: zoom, then scroll UP from the middle of the document back to page 1
	G: async (page, h, tag) => {
		await page.click('.reader-pdf-zoom-in');
		await sleep(2500);
		const box = await boxOf(page);
		await page.mouse.move(box.x, box.y);
		await page.mouse.wheel(0, 2600);
		await sleep(1200);
		const mid = await page.evaluate(probe);
		log(`  ${tag} after scrolling down: ${JSON.stringify(brief(mid))}`);
		await h.shot(`${tag}-2-scrolled-down`);
		for (let i = 1; i <= 6; i++) {
			await page.mouse.wheel(0, -900);
			await sleep(1200);
			const st = await page.evaluate(probe);
			const blank = (st?.pages ?? []).filter(p => p.inView && (!p.rendered || p.ink === 0));
			log(`    wheel up ${i}: label=${st?.label} scrollTop=${st?.scrollTop} blankInView=${JSON.stringify(blank.map(b => b.page))}`);
		}
		const end = await page.evaluate(probe);
		await h.shot(`${tag}-4-back-at-top`);
		return { scrolledDown: brief(mid), backAtTop: brief(end) };
	}
};

let h;
try {
	const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-0138-')));
	const WS = makeSyntheticWorkspace(src, 'RDR-Reader-0138', CODE, 'RDR Reader 0138');
	ticket(WS, `${CODE}-0001`, { 'book.pdf': pdf(15) }, 'book.pdf');
	facts.workspace = WS;
	const names = Object.keys(PATTERNS).filter(n => !ONLY || ONLY.includes(n));
	for (let run = 1; run <= RUNS; run++) {
		for (const name of names) {
		const tag = `${name}-run${run}`;
		const dir = path.join(resultsDir, tag);
		fs.mkdirSync(dir, { recursive: true });
		const entry = { pattern: name, run, steps: [] };
		facts.patterns.push(entry);
		log(`\n=== pattern ${name} run ${run}: starting the real app (${theme}) ===`);
		h = await AnyAgentHarness.start({ name: `reader-0138-${theme}-${name}-r${run}`, resultsDir: dir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
		const page = h.page;
		try {
			await h.openWorkspacesView();
			await h.openTicket(`${CODE}-0001`);
			// wait until the PDF is really open (page hosts and a page label), not a fixed sleep: a slow
			// start must not make the check click a button that is not there yet. The ticket is tried again
			// when the first one did not open a document at all (an app start can be slow).
			let opened = false;
			for (let attempt = 1; attempt <= 2 && !opened; attempt++) {
				try {
					await page.waitForSelector('.reader-pdf-page', { timeout: attempt === 1 ? 45000 : 20000 });
					await page.waitForFunction(() => {
						const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
						return !!w && w.querySelectorAll('.reader-pdf-page').length > 0 && /Page \d+ of \d+/.test(w.querySelector('.reader-doc-page-label')?.textContent ?? '');
					}, { timeout: 20000 });
					opened = true;
				} catch (e) {
					log(`  ${tag} the PDF is not open yet (attempt ${attempt}): ${String(e).slice(0, 120)}`);
					if (attempt === 2) { throw e; }
					await h.openTicket(`${CODE}-0001`);
				}
			}
			await sleep(2000);
			const before = await page.evaluate(probe);
			log(`  ${tag} before anything: ${JSON.stringify(brief(before))}`);
			entry.before = brief(before);
			await h.shot(`${tag}-1-before`);
			entry.result = await PATTERNS[name](page, h, tag);
			const errs = (h.rendererErrors?.() ?? []).filter(l => /reader|pdf/i.test(l));
			entry.rendererErrors = errs.slice(0, 8);
			if (errs.length) { log(`  ${tag} renderer errors: ${JSON.stringify(errs.slice(0, 4))}`); }
		} catch (e) {
			entry.notes = [`ERROR ${String(e).slice(0, 300)}`];
			log(`  ${tag} ERROR ${String(e)}`);
		} finally {
			try { await h.stop(); } catch { }
		}
		if (!process.argv.includes('--keep')) {
			try { removeTempDirs([h.root, h.userDataDir]); } catch { }
		} else {
			log(`  ${tag} kept at ${h.root}`);
		}
		}
	}
} catch (e) {
	facts.notes = [String(e).slice(0, 500)];
	log(`CHECK FAILED: ${e}`);
	facts.exitCode = 1;
}
fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
log(`\n==== facts written to ${path.join(resultsDir, 'facts.json')} ====`);
for (const p of facts.patterns) {
	const blankRuns = (p.result?.scrollSteps ?? []).filter(s => s.blank.length > 0).length;
	log(`pattern ${p.pattern}: blank pages seen in ${blankRuns} of ${(p.result?.scrollSteps ?? []).length} scroll steps`);
}
process.exit(facts.exitCode);
