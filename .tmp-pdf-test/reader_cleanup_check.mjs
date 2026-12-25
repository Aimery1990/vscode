/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0132 check (reader branch): the production code carries a small dev handle (__readerWidgets,
// __readerReadAloud, __readerAddToNote) so a check can drive the card, and a closed Reader is taken out
// of memory. It opens a Reader ticket (the dev handle lists the open card), closes the ticket editor,
// then checks the handle no longer holds the closed card. Takes screenshots, writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_cleanup_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'CLN';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-cln-')));
const WS = makeSyntheticWorkspace(src, 'Cleanup Reader', CODE, 'Cleanup Reader');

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

const long = Array.from({ length: 25 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog.`).join('\n');
writeTicket(`${CODE}-0001`, 'Reader cln.txt', '{"fileName":"cln.txt"}', { 'cln.txt': long });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_cleanup', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-cleanup-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(8000);

	// the dev handle exists in the production code and lists the open card
	await rec('devHandleOpen', () => evalRetry(() => {
		const w = window;
		return {
			hasReaderWidgets: Array.isArray(w.__readerWidgets),
			widgetCount: w.__readerWidgets?.length ?? -1,
			hasReadAloud: typeof w.__readerReadAloud === 'function',
			hasAddToNote: typeof w.__readerAddToNote === 'function',
			openCards: [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width).length
		};
	}));
	await h.shot('1-dev-handle-open').catch(() => { });

	// close the ticket editor by clicking its tab's close button (the workbench "Close Editor"): the
	// closed Reader is disposed and taken out of the dev-handle list (ticket DEMOW-0132 item 2)
	await evalRetry(() => {
		const tab = document.querySelector('.tabs-container .tab.active, .tabs-container .tab');
		const close = tab?.querySelector('.tab .close-editor-action, .tab .close-action, .tab .codicon-close, [aria-label="Close"]');
		if (close) { close.click(); return; }
		// fall back to the tab's own close affordance
		tab?.querySelectorAll('span,div').forEach(el => { if (/close/i.test(el.className || '')) { el.click(); } });
	});
	await sleep(2500);

	await rec('afterClose', () => evalRetry(() => {
		const w = window;
		const openCards = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width).length;
		return {
			widgetCountAfterClose: w.__readerWidgets?.length ?? -1,
			openCardsAfterClose: openCards,
			// the closed card is gone from the dev handle when no card is open any more
			closedReaderRemoved: openCards === 0 ? (w.__readerWidgets?.length ?? 0) === 0 : (w.__readerWidgets?.length ?? 0) <= openCards
		};
	}));
	await h.shot('2-after-close').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('CLN_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
