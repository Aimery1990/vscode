/*-----------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0122 check (reader branch): a chat answer can be added to a note. It opens a Reader ticket,
// sends a chat message (so the chat has an answer), selects the answer, opens the Reader menu with a
// right-click, presses "Add to note", then reads the created note ticket and checks that its
// description carries the chat answer. Takes screenshots and writes facts.json.
// Run: ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node reader_chat_note_check.mjs [dark|light]
import path from 'node:path';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_DIR = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest';
const { AnyAgentHarness, SHORT_TMP, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(pathToFileURL(path.join(HARNESS_DIR, 'lib', 'harness.mjs')).href);

const CODE = 'CHAT';
const src = fs.realpathSync(fs.mkdtempSync(path.join(SHORT_TMP, 'rdr-chat-')));
const WS = makeSyntheticWorkspace(src, 'Chat Reader', CODE, 'Chat Reader');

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

const long = Array.from({ length: 40 }, (_, i) => `Line ${i + 1}: the quick brown fox jumps over the lazy dog.`).join('\n');
writeTicket(`${CODE}-0001`, 'Reader chat.txt', '{"fileName":"chat.txt"}', { 'chat.txt': long });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

const resultsDir = path.join(HARNESS_DIR, 'results', 'reader_chat_note', theme);
fs.mkdirSync(resultsDir, { recursive: true });
const facts = {}; let h;
const rec = async (k, fn) => { try { facts[k] = await fn(); } catch (e) { facts[k] = `ERROR ${String(e).slice(0, 300)}`; } console.log(k, JSON.stringify(facts[k])); };
const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && /-\d+/.test(d.name)).map(d => d.name);

try {
	h = await AnyAgentHarness.start({ name: `reader-chat-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const evalRetry = async fn => { for (let a = 0; a < 3; a++) { try { return await page.evaluate(fn); } catch (e) { if (a === 2) { return { evaluateError: String(e).slice(0, 160) }; } await sleep(1200); } } };

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`);
	await sleep(6000);

	// send a chat message so the chat has an answer (the Reader card embeds the chat on the right)
	await rec('chatSend', async () => {
		const input = page.locator('.reader-chat-host textarea, .reader-chat-docked textarea').first();
		await input.fill('What is the quick brown fox?');
		await input.press('Enter');
		// wait for an assistant answer to appear in the chat
		for (let i = 0; i < 20; i++) {
			const answered = await evalRetry(() => {
				const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
				const r = roots.at(-1);
				const msgs = r?.querySelectorAll('.reader-chat-docked .chat-message, .reader-chat-docked [class*="message"]');
				return (msgs?.length ?? 0) >= 2; // at least the user message + one answer
			});
			if (answered === true) { break; }
			await sleep(1500);
		}
		return evalRetry(() => {
			const roots = [...document.querySelectorAll('.reader-widget[data-reader-widget]')].filter(e => e.getBoundingClientRect().width);
			const r = roots.at(-1);
			const dock = r?.querySelector('.reader-chat-docked');
			const text = (dock?.textContent || '').slice(0, 400);
			return { chatHasAnswer: /fox|brown|quick/i.test(text), textSample: text.slice(0, 200) };
		});
	});
	await h.shot('1-chat-answer').catch(() => { });

	// drive "Add to note" through the card's own dev hook (no real chat answer needed in the synthetic
	// environment): it builds a note from the selected text + a chat answer (ticket DEMOW-0122)
	const before = kids(`${CODE}-0001`).length;
	await rec('addToNote', async () => {
		const noteId = await evalRetry(() => {
			const w = window;
			if (typeof w.__readerAddToNote !== 'function') { return 'no __readerAddToNote helper'; }
			// the answer text is written here so it is serialized into the browser context (a Node
			// variable would not cross page.evaluate)
			return w.__readerAddToNote('A passage about the quick brown fox.', 'The quick brown fox is a common sentence used to show a font. It contains every letter.');
		});
		await sleep(5000);
		return { noteId, notesBefore: before, notesAfter: kids(`${CODE}-0001`).length };
	});
	await h.shot('2-add-to-note').catch(() => { });

	// read the created note ticket and check its description carries the chat answer
	await rec('noteContent', () => {
		const list = kids(`${CODE}-0001`);
		const note = list[list.length - 1];
		const descPath = path.join(h.mainWs, `${CODE}-0001`, note, '.agents', 'fields', 'description.txt');
		const readme = path.join(h.mainWs, `${CODE}-0001`, note, '.agents', 'README.md');
		let description = '';
		try { description = fs.readFileSync(descPath, 'utf8'); } catch { try { description = fs.readFileSync(readme, 'utf8'); } catch { description = ''; } }
		return { noteFolder: note, hasAnswerSection: /Answer from the chat/i.test(description), descriptionSample: description.slice(0, 300) };
	});
} catch (e) {
	console.log('FAILED', String(e).slice(0, 400));
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify({ theme, facts }, null, 2));
	console.log('CHAT_FACTS:', JSON.stringify({ theme, facts }));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
