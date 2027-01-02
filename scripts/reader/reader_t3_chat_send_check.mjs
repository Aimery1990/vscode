/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0139: the Reader card's chat in the REAL app, with a real mouse and a real keyboard. It checks
// the acceptance criteria of the ticket:
//   1. the message area is at least 80px high and the input box, the Send button and the model picker are
//      fully inside the card's chat box (the Send button's bottom edge is inside the chat box);
//   2. the same holds at a 1000px-wide window (the card stacks its two columns);
//   3. a real mouse click on the Send button really sends a message (a user message bubble appears).
// It prints every measured number BEFORE judging, writes its screenshots and facts into its own
// resultsDir and never touches a running AnyAgent. It closes its own window.
// Run: node scripts/reader/reader_t3_chat_send_check.mjs [dark|light]   (ANYAG_DESKTOP defaults to the reader worktree)
// Results go to scripts/anyag_autotest/results/reader_review/<theme>-t3send/ (facts.json + screenshots).
// A failing step sets fail = 1 (the script exits with the failure count) but never hides the other items.
import fs from 'node:fs';
import path from 'node:path';
process.env.ANYAG_DESKTOP ??= '/Users/aimery/repos/any_agent_wt/reader';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import('/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs');

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const resultsDir = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review/' + (CODE === 'RDR' ? theme : `${theme}-${CODE}`) + '-t3send';
fs.mkdirSync(resultsDir, { recursive: true });

// a 6-page PDF, same generator style as reader_review_run.mjs (self-contained)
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
function ticket(ws, id) {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const long = Array.from({ length: 120 }, (_, i) => `Line ${i + 1}: some reading text for the chat send check.`).join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), long);
	fs.writeFileSync(path.join(a, 'b.md'), `# Heading\n\nSome **bold** text.\n\n${long.replace(/\n/g, '\n\n')}`);
	fs.writeFileSync(path.join(a, 'book.pdf'), pdf(6));
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
}

const facts = {};
let fail = 0;
const rec = async (key, fn) => {
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; fail = 1; }
	console.log(key, JSON.stringify(facts[key]));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};
// a judged check: prints PASS/FAIL and sets fail = 1 when the condition is false
const check = (name, cond, detail = '') => {
	if (!cond) { fail = 1; }
	console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`);
	facts.checks = [...(facts.checks ?? []), `${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`];
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	return cond;
};

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t3send-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader T3 Send', CODE, 'RDR Reader T3 Send');
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

// DEMOW-0139: the isolated test app has no AI credential of its own, so `sendMessageNow` would stop at
// "Please select a valid AI Provider & Model" and never render the user message bubble. A credential of
// the provider `custom` needs no API key (centeredChatWidget.ts: the key is only required for the other
// providers), so seeding one lets a real click on the Send button reach the point where the user message
// is drawn. The account key is the one the test identity `autotest` derives (sha256 of
// "anyagent-account:v1:autotest", first 16 hex characters), the same the app computes for this window.
const ACCOUNT_KEY = '44d91ee5d0f7bf40';
const CRED_ID = 'rdr-t3send-custom-key';
const seededStorage = {
	[`workbench.agentsManager.credentials:acct:${ACCOUNT_KEY}`]: JSON.stringify([{ id: CRED_ID, name: 'Reader check key', providerId: 'custom', isEnabled: true, connectionStatus: 'unverified', createdAt: Date.now() }]),
	[`workbench.agentsManager.defaultModel:acct:${ACCOUNT_KEY}`]: JSON.stringify({ providerId: 'custom', modelId: 'gpt-4o', credentialId: CRED_ID }),
	[`anyagent.centeredChat.activeCredentialId:acct:${ACCOUNT_KEY}`]: CRED_ID,
};

// the geometry of the card's chat box: the box itself, the messages list, the input area, the input box,
// the Send button and the model picker, each as a rect, plus whether each child is fully inside the box
const chatGeom = async () => {
	const w = [...document.querySelectorAll('.reader-widget')].filter(e => e.getBoundingClientRect().width).at(-1);
	if (!w) { return null; }
	const chat = w.querySelector('.reader-chat-host');
	if (!chat) { return null; }
	// card 10: the model picker is folded into the line under the input: shown first
	chat?.querySelector('.agent-central-reader-line[aria-expanded="false"]')?.click(); await new Promise(r => setTimeout(r, 300));
	const r = chat.getBoundingClientRect();
	const rect = e => { const b = e.getBoundingClientRect(); return { x: Math.round(b.left), y: Math.round(b.top), w: Math.round(b.width), h: Math.round(b.height), bottom: Math.round(b.bottom), right: Math.round(b.right) }; };
	const inside = e => { const b = e.getBoundingClientRect(); return b.left >= r.left - 1 && b.right <= r.right + 1 && b.top >= r.top - 1 && b.bottom <= r.bottom + 1; };
	const messages = chat.querySelector('.centered-chat-popup-messages');
	const inputArea = chat.querySelector('.centered-chat-popup-input-area');
	const input = chat.querySelector('.centered-chat-popup-input');
	const send = chat.querySelector('.centered-chat-popup-send-btn');
	const model = chat.querySelector('.centered-chat-model-picker-btn');
	// the docked widget's own children (the container, the header, the input area) with their computed
	// height, so the flex layout inside the card can be seen: which part takes the room and which overflows
	const docked = chat.querySelector('.reader-chat-docked');
	const container = chat.querySelector('.centered-chat-popup-container');
	const header = chat.querySelector('.centered-chat-popup-header');
	const parts = [];
	for (const el of (container ? [container, header, messages, inputArea] : [])) {
		if (!el) { continue; }
		const cs = getComputedStyle(el);
		parts.push({ cls: el.className.split(' ').slice(0, 3).join('.'), h: Math.round(el.getBoundingClientRect().height), flex: cs.flex, minHeight: cs.minHeight, display: cs.display });
	}
	// the input area's own children (the controls row, the input wrapper, the toolbar) with their rect,
	// so the 234px of the input area can be accounted for and the model picker's place seen
	const inputParts = [];
	if (inputArea) {
		for (const el of inputArea.children) {
			const b = el.getBoundingClientRect();
			inputParts.push({ cls: el.className.split(' ').slice(0, 3).join('.'), y: Math.round(b.top), h: Math.round(b.height), bottom: Math.round(b.bottom) });
		}
	}
	return {
		chat: rect(chat),
		messages: messages ? { ...rect(messages), scrollH: messages.scrollHeight, clientH: messages.clientHeight, overflowY: getComputedStyle(messages).overflowY } : null,
		inputArea: inputArea ? rect(inputArea) : null,
		input: input ? rect(input) : null,
		send: send ? rect(send) : null,
		model: model ? rect(model) : null,
		sendInside: send ? inside(send) : false,
		inputInside: input ? inside(input) : false,
		modelInside: model ? inside(model) : false,
		inputAreaInside: inputArea ? inside(inputArea) : false,
		stacked: w.classList.contains('reader-stacked'),
		dockedBox: docked ? rect(docked) : null,
		containerBox: container ? rect(container) : null,
		headerBox: header ? rect(header) : null,
		parts,
		inputParts,
	};
};

let h;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-t3send-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' },
		storage: seededStorage
	});
	const page = h.page;

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(4500); // let the card mount and the txt render

	// ---- 1. the normal window: the chat box, the messages and the input row are all inside ----
	await rec('wide.chatGeom', async () => {
		const g = await page.evaluate(chatGeom);
		await h.shot('t3send-1-wide');
		check('normal window: the message area is at least 80px high', !!g && !!g.messages && g.messages.h >= 80, g ? `messages h=${g.messages?.h}` : 'no chat box');
		check('normal window: the input box is fully inside the chat box', !!g && g.inputInside, g ? `input=${JSON.stringify(g.input)}` : '');
		check('normal window: the Send button is fully inside the chat box (its bottom edge is inside)', !!g && g.sendInside, g ? `send=${JSON.stringify(g.send)} chat.bottom=${g.chat.bottom}` : '');
		check('normal window: the model picker is fully inside the chat box', !!g && g.modelInside, g ? `model=${JSON.stringify(g.model)}` : '');
		check('normal window: the whole input area is inside the chat box', !!g && g.inputAreaInside, g ? `inputArea=${JSON.stringify(g.inputArea)}` : '');
		return g;
	});

	// ---- 2. a 1000px-wide window: the card stacks, the same holds ----
	await rec('narrow.chatGeom', async () => {
		await page.setViewportSize({ width: 1000, height: 900 });
		await sleep(1800); // let the stacked layout settle
		const g = await page.evaluate(chatGeom);
		await h.shot('t3send-2-narrow-stacked');
		check('1000px window: the card stacks its two columns', !!g && g.stacked, g ? `stacked=${g.stacked}` : '');
		check('1000px window: the message area is at least 80px high', !!g && !!g.messages && g.messages.h >= 80, g ? `messages h=${g.messages?.h}` : '');
		check('1000px window: the input box is fully inside the chat box', !!g && g.inputInside, g ? `input=${JSON.stringify(g.input)}` : '');
		check('1000px window: the Send button is fully inside the chat box', !!g && g.sendInside, g ? `send=${JSON.stringify(g.send)} chat.bottom=${g.chat.bottom}` : '');
		check('1000px window: the model picker is fully inside the chat box', !!g && g.modelInside, g ? `model=${JSON.stringify(g.model)}` : '');
		return g;
	});

	// ---- 3. a real mouse click on the Send button sends a message ----
	await rec('sendClick', async () => {
		// back to the normal window first, so the click lands on the wide layout
		await page.setViewportSize({ width: 1600, height: 1000 });
		await sleep(1200);
		// wait until the chat is unlocked (the account is confirmed): until then the input area is hidden
		// behind the "Signing in…" / "Not signed in" placeholder and a click would do nothing
		await page.waitForSelector('.reader-chat-host .centered-chat-popup-input', { timeout: 20000 });
		const before = await page.evaluate(() => document.querySelectorAll('.reader-chat-host .centered-chat-msg-user').length);
		// a real keyboard: click into the input box, then type the message (fill() alone does not always
		// trigger the widget's input state, so the Send button can stay disabled)
		await page.locator('.reader-chat-host .centered-chat-popup-input').first().click();
		await page.keyboard.type('Hello from the send button check.');
		await sleep(400);
		// the Send button must be enabled before the click (a disabled button ignores the mouse)
		const sendState = await page.evaluate(() => { const b = document.querySelector('.reader-chat-host .centered-chat-popup-send-btn'); return b ? { disabled: b.disabled, cls: b.className } : null; });
		if (!sendState) { throw new Error('no Send button found in the chat box'); }
		const sendBox = await page.evaluate(() => { const b = document.querySelector('.reader-chat-host .centered-chat-popup-send-btn')?.getBoundingClientRect(); return b ? { x: b.x + b.width / 2, y: b.y + b.height / 2 } : null; });
		if (!sendBox) { throw new Error('no Send button rect in the chat box'); }
		await page.mouse.click(sendBox.x, sendBox.y);
		await sleep(3000); // let the user message bubble render (and any answer start)
		const after = await page.evaluate(() => [...document.querySelectorAll('.reader-chat-host .centered-chat-msg-user')].map(e => e.textContent.trim().slice(0, 80)));
		await h.shot('t3send-3-sent');
		check('a real mouse click on the Send button sends a message (a user bubble appears)', after.length > before, `before=${before} after=${after.length} sendDisabled=${sendState.disabled} text=${JSON.stringify(after[after.length - 1])}`);
		return { before, afterCount: after.length, sendState, lastText: after[after.length - 1] ?? null };
	});

	// ---- 4. the console has no reader / chat layout error ----
	await rec('consoleErrors', () => h.consoleErrors().filter(l => /reader|chat|layout/i.test(l) && !/Activating extension/.test(l)).slice(0, 10).map(l => l.slice(0, 250)));
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
	fail = 1;
} finally {
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
	process.exit(fail);
}
