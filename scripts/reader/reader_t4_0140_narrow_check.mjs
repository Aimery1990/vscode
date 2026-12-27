/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0140 narrow-window check of the Reader "Read aloud" card, in the REAL app: real mouse clicks, no dev hook.
// It opens an isolated test instance on synthetic files (never the user's running AnyAgent) at a NARROW width
// (760 px), reads a selection aloud with the browser voice (no speech model set), and records facts + a screenshot.
// The Reader card stacks top-to-bottom at this width; the check confirms the words stay readable and nothing is
// covered. Run for dark and for light.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t4_0140_narrow_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to results/reader_review/<theme>-0140/ of the reader repository.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const REPO_RESULTS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'results', 'reader_review', `${theme}-0140`);
const resultsDir = process.env.RDR_0140_RESULTS || REPO_RESULTS;
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0140-narrow-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0140 narrow', CODE, 'RDR Reader 0140 narrow');
const ticket = (ws, id) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const doc = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'].join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), doc);
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
};
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

const facts = {};
const writeFacts = () => { fs.writeFileSync(path.join(resultsDir, 'facts-narrow.json'), JSON.stringify(facts, null, 2)); };
const rec = async (key, fn) => { try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; } console.log(key, JSON.stringify(facts[key]).slice(0, 300)); writeFacts(); };

let h;
try {
	h = await AnyAgentHarness.start({ name: `rdr-0140-narrow-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	// a narrow window: the Reader card stacks top-to-bottom (document above, notes and chat below)
	await page.setViewportSize({ width: 760, height: 1000 }).catch(() => { });
	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(3000);

	await rec('narrowReadAloud', async () => {
		// select a passage and read it aloud with the browser voice (no speech model is set in this fresh profile)
		const pt = await page.evaluate(() => {
			const e = document.querySelector('.reader-doc-text'); if (!e) { return null; }
			e.scrollIntoView({ block: 'center' });
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
			let n = w.nextNode(); while (n && !n.textContent.trim()) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; if (!b) { return null; }
			return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
		});
		// right-click on the document text (its real position, not a fixed point) so the Reader menu opens
		await page.mouse.click(pt ? pt.x : 380, pt ? pt.y : 380, { button: 'right' }); await sleep(900);
		const item = page.locator('.monaco-menu .action-item .action-label', { hasText: /^Read aloud$/ }).last();
		const menuOpened = await item.count() > 0;
		if (menuOpened) { await item.click({ timeout: 5000 }); await sleep(2500); }
		await page.evaluate(() => { const c = document.querySelector('.reader-widget'); c?.scrollIntoView({ block: 'center' }); }); await sleep(400);
		await h.shot('0140-narrow-760');
		return {
			menuOpened,
			selected: pt?.text ?? null,
			rows: await page.evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => ({ hasPlayButton: !!row.querySelector('button.reader-audio-play'), rowText: row.querySelector('.reader-audio-text')?.textContent?.slice(0, 80) ?? null, statusText: row.querySelector('.reader-audio-status')?.textContent ?? null }))),
			docText: await page.evaluate(() => document.querySelector('.reader-doc-text')?.textContent?.slice(0, 80) ?? null),
			viewport: { width: 760, height: 1000 }
		};
	});
	await rec('consoleErrors', () => (h.consoleErrors ? h.consoleErrors() : h.consoleLines.map(String)).filter(l => /reader|speech|audio|Disposable/i.test(l)).slice(0, 10).map(l => String(l).slice(0, 200)));
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	writeFacts();
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
