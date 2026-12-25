/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0128 check (reader branch): the notes list shows the note title + excerpt (not the raw ticket
// data), "Add to note" builds a note, and Esc in a picker cancels without making a ticket. It opens a
// Reader ticket, makes a note (the list must show its title + excerpt), drives Add to note through the
// dev hook, and checks the Make ticket picker cancels on Esc. Takes screenshots, writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_notes_list_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'NTL';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-ntl-')));
const WS = makeSyntheticWorkspace(src, 'NotesList Reader', CODE, 'NotesList Reader');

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
writeTicket(`${CODE}-0001`, 'Reader ntl.txt', '{"fileName":"ntl.txt"}', { 'ntl.txt': long });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_notes_list', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };
const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && /-\d+/.test(d.name)).map(d => d.name);

try {
	h = await AnyAgentHarness.start({ name: `reader-notes-list-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(8000);

	// make a note (the notes list must show its title + excerpt, not the raw ticket data)
	const before = kids(`${CODE}-0001`).length;
	await rec('makeNote', async () => {
		await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const r = roots.at(-1);
			// select some document text, then open the Reader menu and press Make note
			const doc = r?.querySelector('.reader-doc-text, .reader-doc-markdown');
			if (doc) {
				const walker = document.createTreeWalker(doc, NodeFilter.SHOW_TEXT);
				const n = walker.nextNode();
				if (n) { const range = document.createRange(); range.setStart(n, 0); range.setEnd(n, Math.min(30, n.textContent.length)); const s = getSelection(); s.removeAllRanges(); s.addRange(range); }
			}
		});
		await sleep(400);
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Make note")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(1200);
		// Make note opens a title input (quickInputService.input): accept the suggested title with Enter
		// so the note is made and the input is gone before the next step (a headless check does not type)
		await page.keyboard.press('Enter').catch(() => { });
		await sleep(5000);
		return { notesBefore: before, notesAfter: kids(`${CODE}-0001`).length };
	});
	await h.shot('1-make-note').catch(() => { });

	// the notes list shows the note title + excerpt (not the raw ticket data: no "- **Ticket" text)
	await rec('notesList', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const rows = [...(r?.querySelectorAll('.reader-note-row') ?? [])];
		const titles = rows.map(x => (x.querySelector('.reader-note-row-title')?.textContent || '').trim());
		const excerpts = rows.map(x => (x.querySelector('.reader-note-row-excerpt')?.textContent || '').trim());
		const listText = (r?.querySelector('.reader-notes-list')?.textContent || '');
		return { rowCount: rows.length, titles, excerpts, showsRawTicketData: /\*\*Ticket|\*\*Title|Ticket Type/i.test(listText) };
	}));
	await h.shot('2-notes-list').catch(() => { });

	// Add to note builds a note (through the dev hook, no real chat answer needed)
	await rec('addToNote', async () => {
		const noteId = await evalRetry(() => {
			const w = window;
			if (typeof w.__readerAddToNote !== 'function') { return 'no __readerAddToNote helper'; }
			return w.__readerAddToNote('A passage about the notes list.', 'The notes list shows the note title and an excerpt.');
		});
		await sleep(4000);
		return { noteId, notesAfter: kids(`${CODE}-0001`).length };
	});
	await h.shot('3-add-to-note').catch(() => { });

	// Esc in the Make ticket type picker cancels without making a ticket
	await rec('escCancel', async () => {
		const before = kids(`${CODE}-0001`).length;
		const pos = await evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const b = roots.at(-1)?.querySelector('.reader-doc-text, .reader-doc-markdown')?.getBoundingClientRect();
			return b ? { x: b.x + 40, y: b.y + 20 } : null;
		});
		if (pos) { await page.mouse.click(pos.x, pos.y, { button: 'right' }); }
		await sleep(1000);
		await page.locator('.monaco-menu .action-label:has-text("Make ticket")').first().click({ timeout: 4000 }).catch(() => { });
		await sleep(1500);
		await page.keyboard.press('Escape');
		await sleep(3000);
		return { before, afterEsc: kids(`${CODE}-0001`).length, cancelWorked: kids(`${CODE}-0001`).length === before };
	});
	await h.shot('4-esc-cancel').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('NTL_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
