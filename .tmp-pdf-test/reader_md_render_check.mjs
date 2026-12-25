/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Markdown render check (reader branch): a focused check that opens ONE Markdown ticket and confirms
// the Reader card renders it once - a heading (h1), bold text (strong) and separated paragraphs (p).
// Takes a screenshot and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_md_render_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'MDR';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-mdr-')));
const WS = makeSyntheticWorkspace(src, 'MdRender Reader', CODE, 'MdRender Reader');

const md = '# My Heading\n\nSome **bold** text and a paragraph.\n\n## Sub heading\n\nAnother paragraph with *emphasis*.\n\n- one\n- two\n';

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

writeTicket(`${CODE}-0001`, 'Reader md.md', '{"fileName":"md.md"}', { 'md.md': md });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_md_render', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };

try {
	h = await AnyAgentHarness.start({ name: `reader-md-render-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	// wait until the Reader card with a Markdown box really shows (poll, do not assume)
	let ready = false;
	for (let i = 0; i < 15 && !ready; i++) {
		ready = await evalRetry(() => [...document.querySelectorAll('.reader-widget[data-reader-widget]')].some(e => e.getBoundingClientRect().width > 0 && e.querySelector('.reader-doc-markdown')));
		if (!ready) { await sleep(1500); }
	}
	await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		roots.at(-1)?.scrollIntoView({ block: 'center' });
	});
	await sleep(1000);

	await rec('markdownDiag', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.find(x => x.querySelector('.reader-doc-markdown')) ?? roots.at(-1);
		const md = r?.querySelector('.reader-doc-markdown');
		return {
			widgetCount: roots.length,
			widgetFound: !!r,
			hasMarkdownBox: !!md,
			markdownChildCount: md?.childElementCount ?? -1,
			markdownTextSample: (md?.textContent || '').slice(0, 100)
		};
	}));
	await rec('markdown', () => evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.find(x => x.querySelector('.reader-doc-markdown')) ?? roots.at(-1);
		const md = r?.querySelector('.reader-doc-markdown');
		const h1 = md?.querySelector('h1');
		const bold = md?.querySelector('strong, b');
		const paragraphs = md?.querySelectorAll('p').length ?? 0;
		const headings = md?.querySelectorAll('h1, h2, h3').length ?? 0;
		return {
			hasH1: !!h1, h1Text: (h1?.textContent || '').slice(0, 30),
			hasBold: !!bold, boldText: (bold?.textContent || '').slice(0, 30),
			paragraphs, headings,
			renderedOnce: !!md && paragraphs >= 2 && headings >= 1
		};
	}));
	await h.shot('1-md-render').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('MDR_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
