/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 1: a MINIMAL probe of the check app (not a check): opens one workspace with one Reader
// ticket and prints what the UI does after each step (tree rows, quick input, tabs), so the way the real check
// opens a second ticket can be chosen from what is really on the screen. Dark theme, isolated test instance.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const resultsDir = path.join(HERE, '..', '..', 'results', 'reader_review', 'scroll-top-probe');
fs.mkdirSync(resultsDir, { recursive: true });
const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-probe-'));
const WS = makeSyntheticWorkspace(src, 'RDR Probe', 'RSP', 'RDR Probe');

const pdf = pages => {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) { const s = `BT /F1 13 Tf 60 720 Td ${Array.from({ length: 22 }, (_, k) => `(Line ${k + 1} of page ${i}: the quick brown fox jumps over the lazy dog) Tj 0 -28 Td`).join(' ')} ET`; objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); }
	let out = '%PDF-1.4\n'; const off = []; objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
};

const ticket = (id) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	fs.writeFileSync(path.join(a, 'book.pdf'), pdf(14));
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: RSP-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Title**: Probe ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Probe ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'notes', label: 'Notes', type: 'text' }, { id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: 'book.pdf', readerFilePath: 'attachments/book.pdf', readerKind: 'pdf' }] }));
};
ticket('RSP-0001'); ticket('RSP-0002');
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ RSP: 2 }));

const state = async (page, tag) => {
	const s = await page.evaluate(() => ({
		tabs: [...document.querySelectorAll('.tabs-container .tab')].map(t => t.textContent.trim()),
		visiblePages: [...document.querySelectorAll('.entity-detail-editor')].filter(x => x.offsetParent).length,
		qi: (() => { const w = document.querySelector('.quick-input-widget'); return w ? { visible: w.offsetParent !== null || getComputedStyle(w).display !== 'none', cls: w.className } : null; })(),
		treeKids: [...document.querySelectorAll('.tree-box > *')].map(c => c.className || c.tagName).slice(0, 10),
		goToIcon: !!document.querySelector('[aria-label="Go to Ticket"]')
	}));
	console.log(tag, JSON.stringify(s));
};

let h;
try {
	h = await AnyAgentHarness.start({ name: 'scroll-probe', resultsDir, syntheticGlobal: true, workspaces: [{ src: WS, name: 'RDR Probe' }], settings: { 'workbench.colorTheme': 'Default Dark Modern' } });
	const { page } = h; await page.setViewportSize({ width: 1600, height: 1000 });
	await h.openWorkspacesView();
	await sleep(4000); // the tree of the workspace renders slowly
	await state(page, 'after workspaces view + 4s:');

	const goTo = async () => {
		const icon = page.locator('[aria-label="Go to Ticket"]').first();
		await icon.click({ timeout: 8000 }); await sleep(1200);
	};
	const pick = async id => {
		const input = page.locator('.quick-input-widget input').first();
		if (!(await input.isVisible().catch(() => false))) { return false; }
		await input.fill(id); await sleep(1200);
		await page.keyboard.press('Enter'); await sleep(2500);
		return true;
	};

	// open the first ticket through the Go to Ticket icon of the workspaces view
	await goTo();
	console.log('opened pick for RSP-0001:', await pick('RSP-0001'));
	await state(page, 'after RSP-0001:');

	// now open the second one the same way
	await goTo();
	console.log('opened pick for RSP-0002:', await pick('RSP-0002'));
	await state(page, 'after RSP-0002:');

	await h.shot('probe-final').catch(() => console.log('shot failed'));
} catch (e) {
	console.log('ERROR', String(e?.stack ?? e).slice(0, 600));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
	setTimeout(() => process.exit(0), 300);
}