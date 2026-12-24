/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Minimal PDF-only check (reader branch): opens ONE ticket with a Reader card and a 5-page PDF,
// waits for the pages to render, prints the verdict items (TrustedScriptURL errors, script / worker
// tag state, __readerPdfjsState, --scale-factor, pages / canvases / text spans) and a screenshot.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node pdf_only_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const DESKTOP = process.env.ANYAG_DESKTOP || '/Users/aimery/repos/any_agent_wt/reader';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'PDF';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-pdfonly-')));
const WS = makeSyntheticWorkspace(src, 'PDF Reader', CODE, 'PDF Reader');

// a 5-page PDF (same minimal generator the review script uses)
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

const ticketDir = path.join(WS, `${CODE}-0001`, '.agents');
fs.mkdirSync(path.join(WS, `${CODE}-0001`, 'attachments'), { recursive: true });
fs.writeFileSync(path.join(WS, `${CODE}-0001`, 'attachments', 'book.pdf'), pdf(5));
fs.mkdirSync(ticketDir, { recursive: true });
fs.writeFileSync(path.join(ticketDir, 'ticket.md'), [`# ${CODE}-0001`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${CODE}-0001`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', '  - **Reader 1**: {"fileName":"book.pdf"}', '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
fs.writeFileSync(path.join(ticketDir, 'README.md'), `# ${CODE}-0001\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${CODE}-0001\n- **Ticket Type**: freestyle\n- **Title**: Reader book.pdf\n- **Description**: fixture\n`);
fs.writeFileSync(path.join(ticketDir, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_only', theme);
fs.mkdirSync(resultsDir, { recursive: true });
let h;
try {
	h = await AnyAgentHarness.start({ name: `reader-pdfonly-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(14000); // the card mounts, the PDF script and worker load, pages render (script execution is async)
	// screenshot FIRST: the renderer crashed once during a big evaluate, the shot must not be lost
	await h.shot('1-pdf-top').catch(() => { });
	// scroll the PDF column to the last page so page 5 renders too (C1: page 5 shows)
	await page.evaluate(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const content = r?.querySelector('.reader-doc-content');
		if (content) { content.scrollTop = content.scrollHeight; }
	}).catch(() => { });
	await sleep(6000);
	await h.shot('2-pdf-bottom').catch(() => { });
	// small evaluates with a retry: a big single evaluate once crashed the renderer (Target crashed)
	const evalWithRetry = async fn => {
		for (let attempt = 0; attempt < 3; attempt++) {
			try {
				return await page.evaluate(fn);
			} catch (e) {
				if (attempt === 2) {
					return { evaluateError: String(e).slice(0, 200) };
				}
				await sleep(2000);
			}
		}
	};
	const facts = { ...(await evalWithRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		return {
			widgets: roots.length,
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			canvases: r?.querySelectorAll('canvas').length ?? 0,
			spans: r?.querySelectorAll('.reader-textlayer-item, .reader-pdf-textlayer span').length ?? 0,
			label: r?.querySelector('.reader-doc-page-label')?.textContent ?? '',
			error: r?.querySelector('.reader-doc-error, .reader-pdf-page-error, .reader-pdf-status')?.textContent ?? '',
			buttons: [...(r?.querySelectorAll('.reader-left button, .reader-toolbar button') ?? [])].map(b => b.textContent || b.title)
		};
	})) };
	Object.assign(facts, await evalWithRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const firstTextLayer = r?.querySelector('.reader-pdf-textlayer');
		return {
			scaleFactor: firstTextLayer ? getComputedStyle(firstTextLayer).getPropertyValue('--scale-factor').trim() : '',
			pdfKeys: Object.keys(window).filter(k => /pdf/i.test(k)),
			scriptTags: [...document.querySelectorAll('script[src*="pdf"]')].map(s => ({ src: (s.getAttribute('src') || '').slice(-60), hasTrustedSrc: s.src instanceof Object })),
			pdfjsState: window.__readerPdfjsState ?? null,
			workerState: window.__readerWorkerState ?? null
		};
	}));
	const consoleLines = h.consoleLines.map(String).filter(l => /Reader|pdfjs|Trusted|Content Security|scale-factor/i.test(l)).slice(0, 12).map(l => l.slice(0, 300));
	const trustedErrors = h.consoleLines.map(String).filter(l => /TrustedScriptURL|Trusted Types/i.test(l));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ pdf: facts, console: consoleLines, trustedErrors }, null, 2));
	await h.shot('1-pdf').catch(() => { });
	console.log('PDF_FACTS:', JSON.stringify(facts));
	console.log('CONSOLE:', JSON.stringify(consoleLines));
	console.log('TRUSTED_ERRORS:', JSON.stringify(trustedErrors));
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
}