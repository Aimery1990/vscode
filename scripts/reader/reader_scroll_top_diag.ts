/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 1 (scroll to the top): a DIAGNOSTIC run of the real app, not an acceptance check.
// It opens a ticket with a Reader card holding a small PDF, scrolls the wheel up 24 times over the PDF
// and records: every scroll of the ticket page (time, page scrollTop, document scrollTop), every wheel
// event, and every DOM change of the card mount (a re-draw of the page shows here). Prints the sequence
// so the pull-back can be seen coming from the page re-draw or from the card itself.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_scroll_top_diag.ts
//
//   RDR_SCROLL_RESULTS=<folder>  where the screenshot goes (default: results/reader_review/scroll-top-diag)
//
// The app is an isolated test instance (check/lib/harness.mjs): its own user data and workspace copy.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const resultsDir = process.env.RDR_SCROLL_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'scroll-top-diag');
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-scroll-diag-'));
const WS = makeSyntheticWorkspace(src, 'RDR Scroll Diag', 'RSD', 'RDR Scroll Diag');

/** A small 14-page PDF, the same shape the acceptance check uses. */
const pdf = pages => {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) { const s = `BT /F1 13 Tf 60 720 Td ${Array.from({ length: 22 }, (_, k) => `(Line ${k + 1} of page ${i}: the quick brown fox jumps over the lazy dog) Tj 0 -28 Td`).join(' ')} ET`; objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); }
	let out = '%PDF-1.4\n'; const off = []; objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
};

const d = path.join(WS, 'RSD-0001', '.agents'), a = path.join(WS, 'RSD-0001', 'attachments');
fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
fs.writeFileSync(path.join(a, 'book.pdf'), pdf(14));
fs.writeFileSync(path.join(d, 'ticket.md'), `# RSD-0001\n\n## Overview\n\n- **Workspace ID**: RSD-0000\n- **Ticket ID**: RSD-0001\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Title**: Scroll diag\n- **Description**: fixture\n- **Status**: Todo\n`);
fs.writeFileSync(path.join(d, 'README.md'), `# RSD-0001\n\n- **Ticket ID**: RSD-0001\n- **Ticket Type**: freestyle\n- **Title**: Scroll diag\n- **Description**: fixture\n`);
fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'notes', label: 'Notes', type: 'text' }, { id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: 'book.pdf', readerFilePath: 'attachments/book.pdf', readerKind: 'pdf' }] }));
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ RSD: 1 }));

let h;
try {
	h = await AnyAgentHarness.start({ name: 'scroll-diag', resultsDir, syntheticGlobal: true, workspaces: [{ src: WS, name: 'RDR Scroll Diag' }], settings: { 'workbench.colorTheme': 'Default Dark Modern' } });
	const { page } = h; await page.setViewportSize({ width: 1600, height: 1000 }); await h.openWorkspacesView();
	await h.openTicket('RSD-0001'); await sleep(1500);
	await page.locator('.reader-file-select:visible').first().selectOption('book.pdf'); await sleep(4000);

	// put the card 60px below the top of the page and the document at page ~3
	await page.evaluate(() => { const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent), w = p.querySelector('.reader-widget'); p.scrollTop += w.getBoundingClientRect().top - p.getBoundingClientRect().top - 60; w.querySelector('.reader-doc-content').scrollTop = 700; });
	await sleep(3500);

	// instrument: record scroll / wheel / DOM changes of the card mount
	await page.evaluate(() => {
		const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent);
		const doc = p.querySelector('.reader-doc-content');
		const mount = p.querySelector('.reader-widget').parentElement;
		const diag = { scrolls: [] as { t: number; top: number; doc: number }[], wheels: [] as { t: number; dy: number }[], muts: [] as { t: number; kind: string; added: number; removed: number }[], t0: performance.now() };
		(globalThis as unknown as { __diag: typeof diag }).__diag = diag;
		p.addEventListener('scroll', () => { diag.scrolls.push({ t: Math.round(performance.now() - diag.t0), top: Math.round(p.scrollTop), doc: Math.round(doc.scrollTop) }); }, { passive: true, capture: true });
		window.addEventListener('wheel', e => { diag.wheels.push({ t: Math.round(performance.now() - diag.t0), dy: (e as WheelEvent).deltaY }); }, { passive: true, capture: true });
		new MutationObserver(muts => { for (const m of muts) { diag.muts.push({ t: Math.round(performance.now() - diag.t0), kind: m.type, added: m.addedNodes.length, removed: m.removedNodes.length }); } }).observe(mount, { childList: true, subtree: false });
	});

	// move the mouse over the PDF, then wheel up 24 times
	const box = await page.locator('.reader-doc-content:visible').first().boundingBox();
	await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2));
	for (let k = 0; k < 24; k++) { await page.mouse.wheel(0, -120); await sleep(120); }
	await sleep(500);
	const diag = await page.evaluate(() => (globalThis as unknown as { __diag: { scrolls: { t: number; top: number; doc: number }[]; wheels: { t: number; dy: number }[]; muts: { t: number; kind: string; added: number; removed: number }[] } }).__diag);
	console.log('WHEELS', JSON.stringify(diag.wheels));
	console.log('MUTS', JSON.stringify(diag.muts));
	console.log('SCROLLS');
	for (const s of diag.scrolls) { console.log(`  t=${s.t} page=${s.top} doc=${s.doc}`); }
	await h.shot('diag-after-24-wheels');
} catch (e) {
	console.log('ERROR', String((e as Error)?.stack ?? e).slice(0, 800));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
	console.log(`Screenshots: ${resultsDir}`);
	setTimeout(() => process.exit(0), 300);
}