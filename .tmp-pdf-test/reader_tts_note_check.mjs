/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0123 check (reader branch): the read aloud note carries the audio as a real attachment. It
// opens a Reader ticket, drives "Read aloud" through the card's dev hook (a browser-voice clip plus a
// Note child ticket), then reads the created note and checks that its attachments/reader-audio/ really
// holds the audio file. Takes screenshots and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_tts_note_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'TNS';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-tns-')));
const WS = makeSyntheticWorkspace(src, 'TtsNote Reader', CODE, 'TtsNote Reader');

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
writeTicket(`${CODE}-0001`, 'Reader tts.txt', '{"fileName":"tts.txt"}', { 'tts.txt': long });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_tts_note', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };
const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && /-\d+/.test(d.name)).map(d => d.name);

try {
	h = await AnyAgentHarness.start({ name: `reader-tts-note-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(8000);

	// drive "Read aloud" through the card's dev hook (browser-voice fallback: a clip + a Note child ticket)
	const before = kids(`${CODE}-0001`).length;
	await rec('readAloud', async () => {
		const clip = await evalRetry(() => {
			const w = window;
			if (typeof w.__readerReadAloud !== 'function') { return 'no __readerReadAloud helper'; }
			return w.__readerReadAloud('The quick brown fox jumps over the lazy dog. This passage is read aloud.', 'tts.txt');
		});
		await sleep(7000); // the Note child ticket (with the audio attachment) is made in the background
		return { clip, notesBefore: before, notesAfter: kids(`${CODE}-0001`).length };
	});
	await h.shot('1-read-aloud').catch(() => { });

	// the created note must carry the audio as a real attachment under attachments/reader-audio/
	await rec('noteAttachment', () => {
		const list = kids(`${CODE}-0001`);
		const note = list[list.length - 1];
		if (!note) { return { error: 'no note child ticket' }; }
		const audioDir = path.join(h.mainWs, `${CODE}-0001`, note, 'attachments', 'reader-audio');
		let files = [];
		try { files = fs.readdirSync(audioDir); } catch { files = []; }
		const readme = path.join(h.mainWs, `${CODE}-0001`, note, '.agents', 'README.md');
		let desc = '';
		try { desc = fs.readFileSync(readme, 'utf8'); } catch { desc = ''; }
		return {
			noteFolder: note,
			audioFiles: files,
			hasAudioAttachment: files.some(f => /\.(wav|mp3|ogg|m4a)$/i.test(f)),
			descriptionHasAudioPath: /attachments\/reader-audio\//.test(desc)
		};
	});
	await h.shot('2-note-attachment').catch(() => { });
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('TNS_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
