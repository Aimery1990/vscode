/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0140 check of the Reader "Read aloud" speech-model behaviour, in the REAL app: real mouse clicks and real
// keys, no dev hook. It opens an isolated test instance on synthetic files (never the user's running AnyAgent) and
// records, as facts only (it does not judge), what DEMOW-0140 asks for:
//   1. two accounts, neither with a speech model set: Read aloud sends NO request to any AI service (the browser
//      voice reads the text), and the notice says where to set a speech model;
//   2. after a speech model is picked through the real Settings dialog (the "Select Speech Model" button on a speech
//      row, or the Speech Model picker), Read aloud asks that endpoint once and saves a wav + a Note child ticket;
//   3. the Default Model and the Speech Model are separate: picking a speech model leaves the Default Model alone.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t4_0140_speech_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to results/reader_review/<theme>-0140/ of the reader repository.
// Each step is its own recorded fact with its own short timeout, so one failing step never hides the rest.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const REPO_RESULTS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'results', 'reader_review', `${theme}-0140`);
const resultsDir = process.env.RDR_0140_RESULTS || REPO_RESULTS;
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0140-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0140', CODE, 'RDR Reader 0140');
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
const writeFacts = () => { fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2)); };
const rec = async (key, fn) => { try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; } console.log(key, JSON.stringify(facts[key]).slice(0, 300)); writeFacts(); };
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
const listDir = p => { try { return fs.readdirSync(p); } catch { return []; } };

// A small local speech endpoint for this run only: the OpenAI-compatible /audio/speech the Reader uses and the
// /models list the Settings page fetches. No paid API and no real key. Started by the check, closed at the end.
// It counts every request it receives, so "no request was sent" is a recorded fact.
async function startFakeSpeech() {
	const http = await import('node:http');
	const wavOf = text => {
		const rate = 16000, seconds = Math.min(6, Math.max(2, Math.round((text || '').length / 4)));
		const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
		for (let i = 0; i < samples; i++) {
			const env = Math.min(1, i / (rate * 0.05), (samples - i) / (rate * 0.05));
			pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 8000 * Math.max(0, env)), i * 2);
		}
		const head = Buffer.alloc(44);
		head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
		head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
		head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
		head.write('data', 36); head.writeUInt32LE(pcm.length, 40);
		return Buffer.concat([head, pcm]);
	};
	const asked = [];
	const server = http.createServer((req, res) => {
		let raw = ''; req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models$/.test(req.url)) {
				// a chat model AND a speech model, so the Default Model picker and the model table both have options
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }, { object: 'model', id: 'tts-1' }] }));
				asked.push({ url: req.url, kind: 'models' }); return;
			}
			if (req.method === 'POST' && /\/audio\/speech$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				asked.push({ url: req.url, kind: 'speech', bytes: audio.length });
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio); return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return { baseUrl: `http://127.0.0.1:${server.address().port}/v1`, asked, close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); }) };
}

const cardValue = h => {
	const text = read(path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md')) ?? '';
	const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
	if (!line) { return { found: false }; }
	const raw = line.replace(/^\s*-\s*\*\*Reader 1\*\*:\s*/, '').trim();
	try { return { found: true, value: JSON.parse(raw) }; } catch { return { found: true, raw: raw.slice(0, 400) }; }
};
const childTickets = h => {
	const base = path.join(h.mainWs, `${CODE}-0001`);
	const isTicket = n => n !== 'attachments' && !n.startsWith('.') && fs.statSync(path.join(base, n)).isDirectory();
	return listDir(base).filter(isTicket).map(n => {
		const folder = path.join(base, n);
		const audioDir = path.join(folder, 'attachments', 'reader-audio');
		const readme = read(path.join(folder, '.agents', 'README.md')) ?? read(path.join(folder, '.agents', 'ticket.md')) ?? '';
		return { id: n, ticketType: (readme.match(/-\s*\*\*Ticket Type\*\*:\s*(\S+)/) || [])[1], title: (readme.match(/-\s*\*\*Title\*\*:\s*(.+)$/) || [])[1]?.trim(), hasAudioAttachment: fs.existsSync(audioDir), audioFiles: listDir(audioDir) };
	});
};

let h;
try {
	h = await AnyAgentHarness.start({ name: `rdr-0140-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const page = h.page;
	const selectIn = sel => page.evaluate(sel => {
		const e = document.querySelector(sel); if (!e) { return null; }
		e.scrollIntoView({ block: 'center' });
		const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
		let n = w.nextNode(); while (n && !n.textContent.trim()) { n = w.nextNode(); }
		if (!n) { return null; }
		const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
		const s = getSelection(); s.removeAllRanges(); s.addRange(r);
		const b = r.getClientRects()[0]; if (!b) { return null; }
		return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
	}, sel);
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout: Math.min(timeout, 5000) });
		await loc.click({ timeout: Math.min(timeout, 4000) });
	};
	const openMenu = async sel => { const p = await selectIn(sel); if (!p) { throw new Error(`no text node in ${sel}`); } await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(900); return p; };
	const rowFacts = () => page.evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => ({
		hasPlayButton: !!row.querySelector('button.reader-audio-play'),
		rowText: row.querySelector('.reader-audio-text')?.textContent?.slice(0, 120) ?? null,
		statusText: row.querySelector('.reader-audio-status')?.textContent ?? null,
		isPlaying: row.getAttribute('data-reader-audio-playing') === 'true' || /debugPause/.test(String(row.querySelector('button.reader-audio-play span')?.className ?? ''))
	})));
	const shotOfCard = async name => { await page.evaluate(() => { const c = document.querySelector('.reader-widget'); c?.scrollIntoView({ block: 'center' }); }); await sleep(400); return h.shot(name); };
	// Opens the account Settings dialog with real mouse clicks: the Accounts (avatar) icon in the activity bar opens
	// its menu, and "Account & Security Preferences..." opens the dialog. The command palette is not used here because
	// the app's quick input is the ticket picker, which does not reach the command list.
	const openSettings = async () => {
		// a dialog left open by an earlier step blocks the Accounts icon, so close it first
		const open = page.locator('.aas-dialog').first();
		if (await open.isVisible().catch(() => false)) {
			await page.locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
			await sleep(600);
		}
		await page.keyboard.press('Escape'); await sleep(300);
		const icon = page.locator('.action-label.codicon-accounts-view-bar-icon').first();
		await icon.click({ timeout: 10000 }); await sleep(1000);
		const pref = page.locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first();
		await pref.waitFor({ state: 'visible', timeout: 8000 });
		await pref.click({ timeout: 5000 }); await sleep(1500);
		const dialog = page.locator('.aas-dialog').first();
		await dialog.waitFor({ state: 'visible', timeout: 15000 });
	};

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(2500);

	// --- 1. two accounts, neither with a speech model: Read aloud sends NO request, the browser voice reads it ---
	const fake = await startFakeSpeech();
	await rec('readAloudNoSpeechModel', async () => {
		// two credentials, neither gets a "Select Speech Model" pick: open Settings > Models, add both keys, Refresh each
		await openSettings();
		await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800);
		const addKey = async (title, provider) => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption(provider); await sleep(400);
			const inputs = form.locator('input');
			await inputs.nth(0).fill(title);
			await form.locator('input[aria-label="API Key"]').fill('test-key-not-a-real-one');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 });
			await sleep(2000);
			const credCard = page.locator(`.aas-card:has-text("${title}")`).last();
			const refresh = credCard.locator('button:has-text("Refresh")').first();
			if (await refresh.count()) { await refresh.click({ timeout: 8000 }).catch(() => undefined); await sleep(2500); }
		};
		await addKey('RDR 0140 chat key one', 'custom-openai');
		await addKey('RDR 0140 chat key two', 'custom-openai');
		// neither key gets a speech model picked; the Default Model stays on a chat model
		const beforeAsk = fake.asked.filter(a => a.kind === 'speech').length;
		await page.keyboard.press('Escape'); await sleep(800);
		await page.locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(800);
		await h.openTicket(`${CODE}-0001`); await sleep(3000);
		await h.clearNotifications();
		const sel = await openMenu('.reader-doc-text'); await h.shot('0140-1-menu-no-speech');
		const items = await menuItems();
		await clickMenuItem('Read aloud'); await sleep(2500); await shotOfCard('0140-2-read-aloud-no-speech');
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		return { selected: sel?.text ?? null, menuItems: items, notifications: await h.notifications(), rows: await rowFacts(), cardValue: cardValue(h), speechRequestsBefore: beforeAsk, speechRequestsAfter: afterAsk, speechRequestsSent: afterAsk - beforeAsk, endpoint: fake.baseUrl };
	});

	// --- 2. pick a speech model through the real Settings dialog, then Read aloud: one request, wav + a Note ---
	await rec('setSpeechModelAndRead', async () => {
		await openSettings();
		await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800);
		// the model table of the first key has a "Select Speech Model" button on a speech (non-chat) row (DEMOW-0140)
		const speechRows = await page.evaluate(() => [...document.querySelectorAll('table.aas-model-table tbody tr')].map(tr => ({ model: tr.querySelector('td.aas-col-model')?.textContent?.trim(), button: tr.querySelector('td.aas-col-action button')?.textContent?.trim(), isNonChat: !!tr.querySelector('.aas-row-nonchat') })));
		const ttsRow = page.locator('table.aas-model-table tbody tr[data-model="tts-1"]').first();
		let pickedViaRow = false;
		if (await ttsRow.count()) { await ttsRow.locator('button:has-text("Select Speech Model")').first().click({ timeout: 8000 }).catch(() => undefined); await sleep(1200); pickedViaRow = true; }
		// the Default Model and the Speech Model are separate: the Speech Model picker exists next to the Default Model
		const hasSpeechPicker = await page.evaluate(() => !!document.querySelector('select.aas-speech-model-select'));
		const defaultStillChat = await page.evaluate(() => { const s = document.querySelector('select.aas-default-model-select'); return s ? s.value : null; });
		await page.evaluate(() => { const t = document.querySelector('table.aas-model-table'); t?.scrollIntoView({ block: 'center' }); }); await sleep(400); await h.shot('0140-3-speech-model-set');
		// back to the ticket and read aloud once more: the endpoint is asked exactly once and a wav + Note appear
		await page.keyboard.press('Escape'); await sleep(800);
		await page.locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(800);
		await h.openTicket(`${CODE}-0001`); await sleep(3000); await h.shot('0140-4-back-to-ticket');
		await h.clearNotifications();
		const beforeAsk = fake.asked.filter(a => a.kind === 'speech').length;
		let sel = await openMenu('.reader-doc-text').catch(() => undefined);
		if (!sel) { await sleep(2500); sel = await openMenu('.reader-doc-text'); }
		await clickMenuItem('Read aloud'); await sleep(3000); await shotOfCard('0140-5-read-aloud-with-model');
		let notes = [];
		for (let i = 0; i < 10; i++) { notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note'); if (notes.length) { break; } await sleep(500); }
		await shotOfCard('0140-6-with-model-note');
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		return { speechRows, pickedViaRow, hasSpeechPicker, defaultStillChat, selected: sel?.text ?? null, notifications: await h.notifications(), rows: await rowFacts(), noteTickets: notes, noteWithAudio: notes.filter(n => n.hasAudioAttachment && n.audioFiles.length > 0), childTickets: childTickets(h), cardValue: cardValue(h), speechRequestsBefore: beforeAsk, speechRequestsAfter: afterAsk, speechRequestsSent: afterAsk - beforeAsk, endpointAsked: fake.asked.slice(-5) };
	});
	await rec('consoleErrors', () => (h.consoleErrors ? h.consoleErrors() : h.consoleLines.map(String)).filter(l => /reader|speech|audio|Disposable/i.test(l)).slice(0, 10).map(l => String(l).slice(0, 200)));
	await fake.close().catch(() => undefined);
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	writeFacts();
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
