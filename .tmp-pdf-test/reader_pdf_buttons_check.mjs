/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0127 check (reader branch): switching files does not pile up the PDF toolbar buttons, and the
// buttons use the theme colours (readable in dark AND light). It opens a Reader ticket with a PDF and
// a text file, switches between them a few times, then counts the toolbar buttons of the PDF card (one
// set of four, never more) and reads a button's background / colour. Takes screenshots, writes facts.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_pdf_buttons_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'BTN';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-btn-')));
const WS = makeSyntheticWorkspace(src, 'PdfButtons Reader', CODE, 'PdfButtons Reader');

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

const long = Array.from({ length: 30 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog.`).join('\n');
writeTicket(`${CODE}-0001`, 'Reader btn.pdf + btn.txt', '{"fileName":"btn.pdf"}', { 'btn.pdf': pdf(4), 'btn.txt': long });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_pdf_buttons', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-pdf-buttons-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };
	// switch the Reader card to another file through the file select (the card's own dropdown)
	const switchTo = async name => {
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const sel = roots.at(-1)?.querySelector('.reader-file-select');
			if (sel) { sel.value = name; sel.dispatchEvent(new Event('change', { bubbles: true })); }
		});
		await sleep(2500);
	};

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(10000); // the PDF loads and the toolbar is built

	// switch between the PDF and the text file a few times: the PDF toolbar must keep one set of buttons
	await switchTo('btn.txt');
	await switchTo('btn.pdf');
	await switchTo('btn.txt');
	await switchTo('btn.pdf');
	await sleep(2000);

	await rec('buttonCount', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const pdfRoot = roots.find(r => r.querySelector('.reader-pdf-page')) ?? roots.at(-1);
		const next = pdfRoot?.querySelectorAll('.reader-pdf-next');
		const prev = pdfRoot?.querySelectorAll('.reader-pdf-prev');
		const zoomIn = pdfRoot?.querySelectorAll('.reader-pdf-zoom-in');
		const zoomOut = pdfRoot?.querySelectorAll('.reader-pdf-zoom-out');
		return {
			nextCount: next?.length ?? 0, prevCount: prev?.length ?? 0,
			zoomInCount: zoomIn?.length ?? 0, zoomOutCount: zoomOut?.length ?? 0,
			pilesUp: (next?.length ?? 0) > 1 || (prev?.length ?? 0) > 1 || (zoomIn?.length ?? 0) > 1 || (zoomOut?.length ?? 0) > 1
		};
	}));
	await h.shot('1-buttons-no-pile').catch(() => { });

	// the buttons use the theme colours (a background and a colour are set, not the plain white default)
	await rec('buttonTheme', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const pdfRoot = roots.find(r => r.querySelector('.reader-pdf-page')) ?? roots.at(-1);
		const btn = pdfRoot?.querySelector('.reader-pdf-next');
		if (!btn) { return { error: 'no next button' }; }
		const cs = getComputedStyle(btn);
		// the button is visible when it has a non-transparent background OR a non-transparent text colour
		const visible = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || (cs.color !== 'rgba(0, 0, 0, 0)' && cs.color !== 'transparent');
		return { background: cs.backgroundColor, color: cs.color, border: cs.borderTopWidth, visible, hasThemeBg: cs.backgroundColor !== 'rgba(0, 0, 0, 0)' };
	}));
	await h.shot('2-button-theme').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('BTN_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
