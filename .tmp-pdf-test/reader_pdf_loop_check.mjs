/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0120 check (reader branch): the PDF view must stop redrawing when the user stops scrolling.
// It opens a 12-page PDF, scrolls it with the REAL mouse wheel, then after the scrolling stops counts
// for 60 s how many new scroll events and new canvases appear. Completion bar (ticket DEMOW-0120):
// after the scroll stops, within 60 s: 0 new canvases and 0 scroll events.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_pdf_loop_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const DESKTOP = process.env.ANYAG_DESKTOP || '/Users/aimery/repos/any_agent_wt/reader';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'LOOP';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-loop-')));
const WS = makeSyntheticWorkspace(src, 'Loop Reader', CODE, 'Loop Reader');

// a 12-page PDF (more than the 12-page bar in the ticket)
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

writeTicket(`${CODE}-0001`, 'Reader loop.pdf', '{"fileName":"loop.pdf"}', { 'loop.pdf': pdf(12) });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_loop', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-loop-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	// wait for the PDF to load and the first pages to render
	await sleep(12000);

	// find the scrolling box of the PDF view and make sure it is in view
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		r?.querySelector('.reader-doc-content')?.scrollIntoView({ block: 'center' });
	});
	await sleep(600);

	// install counters that count scroll events and canvas additions on the PDF scrolling box
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		if (!content) { return; }
		content.__loopScroll = 0;
		content.__loopCanvas = 0;
		content.addEventListener('scroll', () => { content.__loopScroll++; }, { passive: true });
		const mo = new MutationObserver(muts => {
			for (const m of muts) {
				for (const n of m.addedNodes) {
					if (n.nodeType === 1) {
						if (n.tagName === 'CANVAS') { content.__loopCanvas++; }
						content.querySelectorAll?.('canvas').forEach(() => { });
					}
				}
			}
		});
		mo.observe(content, { childList: true, subtree: true });
	});

	// scroll with the REAL mouse wheel over the PDF box, several steps, then stop
	const box = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const b = r?.querySelector('.reader-doc-content')?.getBoundingClientRect();
		return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
	});
	if (box) {
		await page.mouse.move(box.x, box.y);
		for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, 400); await sleep(350); }
	}
	await sleep(1500); // let the last renders settle

	// reset the counters so we only measure what happens AFTER the scrolling stops
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const content = roots.at(-1)?.querySelector('.reader-doc-content');
		if (content) { content.__loopScroll = 0; content.__loopCanvas = 0; }
	});

	// watch for 60 s while doing nothing: count new scroll events and new canvases
	await sleep(60000);
	await rec('afterStop', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		return {
			scrollEventsAfterStop: content?.__loopScroll ?? -1,
			newCanvasesAfterStop: content?.__loopCanvas ?? -1,
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			canvasesNow: r?.querySelectorAll('canvas').length ?? 0,
			label: r?.querySelector('.reader-doc-page-label')?.textContent ?? ''
		};
	}));
	// let the pages near the final scroll position finish rendering, then confirm the visible pages
	// really drew a canvas (the loop fix must not leave the view blank)
	await sleep(4000);
	await rec('afterSettle', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		const pageHosts = [...(r?.querySelectorAll('.reader-pdf-page') ?? [])];
		const withCanvas = pageHosts.filter(p => p.querySelector('canvas')).length;
		const withText = pageHosts.filter(p => p.querySelector('.reader-pdf-textlayer')).length;
		return {
			pages: pageHosts.length,
			pagesWithCanvas: withCanvas,
			pagesWithTextLayer: withText,
			scrollEventsAfterStop: content?.__loopScroll ?? -1,
			newCanvasesAfterStop: content?.__loopCanvas ?? -1,
			label: r?.querySelector('.reader-doc-page-label')?.textContent ?? ''
		};
	}));
	await h.shot('pdf-after-stop').catch(() => { });
	await h.shot('pdf-after-settle').catch(() => { });
	// selection check (DEMOW-0121 item 2): select a word in the text layer and read it back, so the
	// selected words are the words the canvas shows (the text layer must not be empty / misaligned)
	await rec('selection', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const span = r?.querySelector('.reader-pdf-textlayer span');
		if (!span) { return { error: 'no text layer span' }; }
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		const rect = span.getBoundingClientRect();
		return { selected: (sel.toString() || '').trim().slice(0, 60), spanWidth: Math.round(rect.width), spanHeight: Math.round(rect.height) };
	}));
	await h.shot('pdf-selection').catch(() => { });
	await rec('console', async () => h.consoleLines.map(String).filter(l => /pdf|reader|Trusted|Content Security/i.test(l)).slice(0, 10).map(l => l.slice(0, 300)));
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('LOOP_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
