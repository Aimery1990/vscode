/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// Minimal Read aloud check (reader branch): opens a Reader ticket with a PDF, then calls the
// card's own "Read aloud" entry directly through the __readerTts handle on the widget DOM (no
// right-click menu in the way). It prints the audio area's DOM and the clip count into facts.json
// so we can see, in one run, whether the playable audio control is really generated.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_tts_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const DESKTOP = process.env.ANYAG_DESKTOP || '/Users/aimery/repos/any_agent_wt/reader';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'TTS';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-tts-')));
const WS = makeSyntheticWorkspace(src, 'TTS Reader', CODE, 'TTS Reader');

// a 3-page PDF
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
fs.writeFileSync(path.join(WS, `${CODE}-0001`, 'attachments', 'book.pdf'), pdf(3));
fs.mkdirSync(ticketDir, { recursive: true });
fs.writeFileSync(path.join(ticketDir, 'ticket.md'), [`# ${CODE}-0001`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${CODE}-0001`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', '  - **Reader 1**: {"fileName":"book.pdf"}', '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''].join('\n'));
fs.writeFileSync(path.join(ticketDir, 'README.md'), `# ${CODE}-0001\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${CODE}-0001\n- **Ticket Type**: freestyle\n- **Title**: Reader book.pdf\n- **Description**: fixture\n`);
fs.writeFileSync(path.join(ticketDir, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_tts', theme);
fs.mkdirSync(resultsDir, { recursive: true });
let h;
const steps = {};
try {
	h = await AnyAgentHarness.start({ name: `reader-tts-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1500); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(14000); // the card mounts, the PDF loads and the first pages render
	steps.before = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		return {
			widget: !!r,
			hasHelper: typeof window.__readerReadAloud === 'function',
			pages: r?.querySelectorAll('.reader-pdf-page').length ?? 0,
			clipCountBefore: r?.querySelectorAll('.reader-audio-clip').length ?? 0
		};
	});
	await h.shot('1-before').catch(() => { });

	// call the card's own "Read aloud" entry directly through the global helper (no context menu):
	// the browser-voice fallback makes a clip, the card renders a playable row with the text and makes
	// a Note child ticket.
	steps.called = await evalRetry(() => {
		const w = window;
		if (typeof w.__readerReadAloud !== 'function') { return { error: 'no __readerReadAloud helper' }; }
		w.__readerReadAloud('The quick brown fox jumps over the lazy dog.', 'book.pdf');
		return { called: true };
	});
	await sleep(8000); // the Note child ticket is made in the background; give it time to land
	steps.after = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const clips = [...(r?.querySelectorAll('.reader-audio-clip') ?? [])];
		const audioHost = r?.querySelector('.reader-audio-title')?.parentElement;
		return {
			clipCount: clips.length,
			playButtons: clips.filter(c => c.querySelector('.reader-audio-play')).length,
			clipText: (clips[0]?.querySelector('.reader-audio-text')?.textContent || '').slice(0, 90),
			browserVoiceStatus: (clips[0]?.querySelector('.reader-audio-status')?.textContent || '').slice(0, 90),
			audioHostHtml: (audioHost?.innerHTML || '').slice(0, 400)
		};
	});
	await h.shot('2-after-read-aloud').catch(() => { });

	// item 7: press the play button of the clip (the browser voice speaks it) and read the highlighted
	// text back; the clip row shows the words it speaks next to the play control.
	steps.playing = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const clip = r?.querySelector('.reader-audio-clip');
		const btn = clip?.querySelector('.reader-audio-play');
		if (!btn) { return { error: 'no play button' }; }
		btn.click();
		return {
			clicked: true,
			shownText: (clip?.querySelector('.reader-audio-text')?.textContent || '').slice(0, 90),
			statusText: (clip?.querySelector('.reader-audio-status')?.textContent || '').slice(0, 90),
			speaking: typeof window !== 'undefined' && !!window.speechSynthesis
		};
	});
	await sleep(1200);
	await h.shot('3-playing').catch(() => { });

	// item 8: the read aloud also made a Note child ticket (text + audio path). Check the notes list.
	steps.noteTicket = await evalRetry(() => {
		const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
		const r = roots.at(-1);
		const rows = [...(r?.querySelectorAll('.reader-note-row') ?? [])];
		return { noteRows: rows.length, rowTitles: rows.map(x => (x.querySelector('.reader-note-row-title')?.textContent || x.textContent || '').slice(0, 50)) };
	});
	await h.shot('4-note-ticket').catch(() => { });

	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(steps, null, 2));
	console.log('TTS_FACTS:', JSON.stringify(steps));
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	await h?.stop().catch(() => { });
	removeTempDirs([src]);
}