/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0126 check (reader branch): the PDF page fits the box, the page number follows the scroll and
// the Next / zoom buttons do not break scrolling. It opens a multi-page PDF, steps to page 5 with the
// Next button (the label must read "Page 5 of N"), scrolls (the label follows), zooms (the view still
// scrolls) and checks the page fits the scrolling box. Takes screenshots and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_pdf_page_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'PPG';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-ppg-')));
const WS = makeSyntheticWorkspace(src, 'PdfPage Reader', CODE, 'PdfPage Reader');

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

writeTicket(`${CODE}-0001`, 'Reader ppg.pdf', '{"fileName":"ppg.pdf"}', { 'ppg.pdf': pdf(8) });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_page', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-pdf-page-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };
	const label = () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		return roots.at(-1)?.querySelector('.reader-doc-page-label')?.textContent ?? '';
	});

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(12000); // the PDF loads and the first pages render

	// the page fits the scrolling box (the page host is not wider than the content box)
	await rec('pageFits', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		const firstPage = r?.querySelector('.reader-pdf-page');
		if (!content || !firstPage) { return { error: 'no content / page' }; }
		const cw = content.clientWidth;
		const pw = firstPage.getBoundingClientRect().width;
		return { contentWidth: Math.round(cw), pageWidth: Math.round(pw), fits: pw <= cw + 2, overflowY: getComputedStyle(content).overflowY };
	}));
	await h.shot('1-page-fits').catch(() => { });

	// Next steps to page 5: the label must read "Page 5 of 8". The PDF card is the one whose document
	// view rendered PDF pages (the ticket also holds Reader cards of the notes it made, which show a
	// text document and have no PDF toolbar), so pick the card that really has the PDF pages.
	const pdfCard = () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const pdfRoot = roots.find(r => r.querySelector('.reader-pdf-page'));
		return pdfRoot ? (pdfRoot.querySelector('.reader-doc-page-label')?.textContent ?? '') : null;
	});
	await rec('nextDiag', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const pdfRoot = roots.find(r => r.querySelector('.reader-pdf-page'));
		const next = pdfRoot?.querySelector('.reader-pdf-next');
		const before = pdfRoot?.querySelector('.reader-doc-page-label')?.textContent ?? '';
		if (next) { next.click(); }
		// list every button of the PDF card's toolbar so the Next button's real class / title is visible
		const toolbarButtons = [...(pdfRoot?.querySelectorAll('.reader-doc-toolbar button, .reader-left button') ?? [])].map(b => ({ cls: b.className, title: b.getAttribute('title') || '' }));
		return { hasNext: !!next, widgetCount: roots.length, pdfWidgetFound: !!pdfRoot, nextTitle: next?.getAttribute('title') ?? '', labelBefore: before, toolbarButtons };
	}));
	await sleep(800);
	for (let i = 0; i < 4; i++) {
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const pdfRoot = roots.find(r => r.querySelector('.reader-pdf-page'));
			const next = pdfRoot?.querySelector('.reader-pdf-next');
			if (next) { next.click(); }
		});
		await sleep(600);
	}
	await sleep(1200);
	await rec('nextToPage5', async () => ({ label: await pdfCard() }));
	await h.shot('2-next-page5').catch(() => { });

	// scrolling moves the page label (the label follows the scroll, not stuck on page 5)
	await rec('scrollUpdatesLabel', async () => {
		const box = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-content')?.getBoundingClientRect();
			return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
		});
		if (box) { await page.mouse.move(box.x, box.y); await page.mouse.wheel(0, -1200); } // scroll back up
		await sleep(1500);
		return { labelAfterScrollUp: await label() };
	});
	await h.shot('3-scroll-label').catch(() => { });

	// zoom does not break scrolling: after zooming in, the view still scrolls
	await page.locator('.reader-pdf-zoom-in').first().click({ timeout: 4000 }).catch(() => { });
	await sleep(1500);
	await rec('zoomKeepsScroll', async () => {
		const box = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-content')?.getBoundingClientRect();
			return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null;
		});
		if (box) { await page.mouse.move(box.x, box.y); await page.mouse.wheel(0, 800); }
		await sleep(1200);
		return evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const content = roots.at(-1)?.querySelector('.reader-doc-content');
			return { scrollTop: Math.round(content?.scrollTop ?? -1), scrollable: (content?.scrollHeight ?? 0) > (content?.clientHeight ?? 0), label: roots.at(-1)?.querySelector('.reader-doc-page-label')?.textContent ?? '' };
		});
	});
	await h.shot('4-zoom-scroll').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('PPG_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
