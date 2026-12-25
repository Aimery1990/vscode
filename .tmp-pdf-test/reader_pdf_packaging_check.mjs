/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0130 check (reader branch): the PDF library loads through a Trusted Types policy (the script
// and the worker src are wrapped, no plain-string src that the CSP refuses) and the packaged pdf.min.js
// / pdf.worker.min.js are the ones really loaded. It opens a Reader ticket with a PDF, reads the
// loader's recorded state (the script / worker src and the TrustedScriptURL type) and checks the
// console has no Trusted Types / CSP error for the reader. Takes screenshots, writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_pdf_packaging_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'PKG';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-pkg-')));
const WS = makeSyntheticWorkspace(src, 'PdfPackaging Reader', CODE, 'PdfPackaging Reader');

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

writeTicket(`${CODE}-0001`, 'Reader pkg.pdf', '{"fileName":"pkg.pdf"}', { 'pkg.pdf': pdf(5) });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_packaging', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-pdf-packaging-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(12000); // the PDF loads through the Trusted Types policy

	// the loader recorded the script / worker src and the TrustedScriptURL type (no plain-string src)
	await rec('loaderState', () => evalRetry(() => {
		const w = window;
		const state = w.__readerPdfjsState;
		const workerState = w.__readerWorkerState;
		return {
			pdfjsLoaded: !!w.pdfjsLib || !!(state && state.hasGlobalPdfjs),
			scriptSrc: state?.scriptSrc ?? '',
			scriptSrcType: state?.scriptSrcType ?? '',
			workerSrc: workerState?.workerSrc ?? '',
			hasPdfjsWorker: !!workerState?.hasPdfjsWorker,
			trustedTypesAvailable: !!w.trustedTypes
		};
	}));
	await h.shot('1-pdf-loaded').catch(() => { });

	// the packaged pdf.min.js / pdf.worker.min.js are the ones loaded (the script src points at them)
	await rec('packagedFiles', () => evalRetry(() => {
		const w = window;
		const state = w.__readerPdfjsState;
		const src = state?.scriptSrc ?? '';
		return {
			loadsPackagedPdfMin: /pdf\.min\.js/.test(src),
			loadsFromReaderMedia: /contrib\/reader\/browser\/media/.test(src),
			scriptSrcSample: src.slice(-80)
		};
	}));

	// no Trusted Types / CSP error for the reader in the console
	await rec('consoleClean', async () => h.consoleLines.map(String).filter(l => /Trusted|Content Security|CSP/i.test(l)).slice(0, 6).map(l => l.slice(0, 200)));
	await h.shot('2-console').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('PKG_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
