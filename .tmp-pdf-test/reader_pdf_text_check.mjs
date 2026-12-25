/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0125 check (reader branch): the PDF text is drawn once (a transparent text layer over the
// canvas, so the words are not duplicated visibly) and selecting lands on the right lines. It opens a
// multi-page PDF, checks the text layer spans are transparent, and selects a span to read the words
// back. Takes screenshots and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_pdf_text_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'PXT';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-pxt-')));
const WS = makeSyntheticWorkspace(src, 'PdfText Reader', CODE, 'PdfText Reader');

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

writeTicket(`${CODE}-0001`, 'Reader pxt.pdf', '{"fileName":"pxt.pdf"}', { 'pxt.pdf': pdf(6) });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_text', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-pdf-text-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(12000); // the PDF loads and the first pages render

	// the text layer must be transparent (the words are not drawn twice visibly) and aligned over the canvas
	await rec('textLayer', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const layer = r?.querySelector('.reader-pdf-textlayer');
		const span = layer?.querySelector('span');
		if (!span) { return { error: 'no text layer span' }; }
		const cs = getComputedStyle(span);
		const canvas = r?.querySelector('canvas.reader-pdf-canvas');
		const canvasRect = canvas?.getBoundingClientRect();
		const spanRect = span.getBoundingClientRect();
		// every span in the text layer (pdfjs may nest them), so the check reflects what is really drawn
		const allSpans = [...(layer?.querySelectorAll('span') ?? [])];
		const opaque = allSpans.filter(s => { const c = getComputedStyle(s).color; return c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent'; });
		return {
			spanColor: cs.color,
			transparent: cs.color === 'rgba(0, 0, 0, 0)' || cs.color === 'transparent',
			allSpanCount: allSpans.length,
			opaqueSpanCount: opaque.length,
			spanText: (span.textContent || '').slice(0, 40),
			spanOverCanvas: !!canvasRect && spanRect.top >= canvasRect.top - 2 && spanRect.left >= canvasRect.left - 2,
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			canvases: r?.querySelectorAll('canvas.reader-pdf-canvas').length ?? 0,
			textLayers: r?.querySelectorAll('.reader-pdf-textlayer').length ?? 0
		};
	}));
	await h.shot('1-text-layer').catch(() => { });

	// selecting a span reads the words the canvas shows (the selection lands on the right lines)
	await rec('selection', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const spans = [...(r?.querySelectorAll('.reader-pdf-textlayer span') ?? [])];
		if (!spans.length) { return { error: 'no spans' }; }
		const span = spans[Math.min(1, spans.length - 1)]; // the second line, not the first
		const range = document.createRange();
		range.selectNodeContents(span);
		const sel = window.getSelection();
		sel.removeAllRanges();
		sel.addRange(range);
		return { selected: (sel.toString() || '').trim().slice(0, 60), spanCount: spans.length };
	}));
	await h.shot('2-selection').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('PXT_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
