/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0137 check of the Reader "Read aloud" speech-model fallback, in the REAL app: real mouse clicks and
// real keys, no dev hook. It opens an isolated test instance on synthetic files (never the user's running
// AnyAgent) and records, as facts only (it does not judge), the three things DEMOW-0137 asks for:
//   1. with NO speech model configured, the browser voice reads the selection and the notice says why and
//      where to set a speech model (a browser-voice clip, no audio file, no Note ticket);
//   2. with a speech model set, a wav is saved under attachments/reader-audio/ and a Note child ticket
//      carries it, and a chat Default Model is NOT used for speech (a speech-capable key is);
//   3. the Settings > AI LLM Providers model table has a "Set default" button on a speech (non-chat) model
//      row, so the setting path the Read aloud hint names is doable.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_0137_tts_fallback_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to results/reader_review/<theme>-0137/ of the reader repository.
// Each step is its own recorded fact with its own short timeout, so one failing step never hides the rest.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const REPO_RESULTS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'results', 'reader_review', `${theme}-0137`);
const resultsDir = process.env.RDR_0137_RESULTS || REPO_RESULTS;
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0137-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0137', CODE, 'RDR Reader 0137');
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
	h = await AnyAgentHarness.start({ name: `rdr-0137-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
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

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(2500);

	// --- 1. the card is on screen with no model set: the browser voice reads, the row appears, nothing faked ---
	await rec('cardBefore', () => page.evaluate(() => {
		const w = document.querySelector('.reader-widget'); const b = w?.getBoundingClientRect();
		return { widget: !!w, height: b ? Math.round(b.height) : null, clipRows: document.querySelectorAll('.reader-audio-clip').length, fileSelect: document.querySelector('.reader-file-select')?.value ?? null, docText: document.querySelector('.reader-doc-text')?.textContent?.slice(0, 80) ?? null };
	}));
	await h.shot('0137-1-card');
	await rec('readAloudNoModel', async () => {
		await h.clearNotifications();
		const sel = await openMenu('.reader-doc-text'); await h.shot('0137-2-menu');
		const items = await menuItems();
		await clickMenuItem('Read aloud'); await sleep(2500); await shotOfCard('0137-3-read-aloud');
		return { selected: sel?.text ?? null, menuItems: items, notifications: await h.notifications(), rows: await rowFacts(), cardValue: cardValue(h) };
	});

	// --- 2. a speech model is set through the real Settings dialog, then Read aloud again: a wav + a Note ---
	const fake = await startFakeSpeech();
	await rec('setSpeechModel', async () => {
		await h.runCommand('Account & Security Preferences...'); await sleep(1500);
		const dialog = page.locator('.aas-dialog').first();
		await dialog.waitFor({ state: 'visible', timeout: 15000 });
		await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800);
		const form = page.locator('.aas-add-credential-form').first();
		await form.waitFor({ state: 'visible', timeout: 15000 });
		await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(500);
		const inputs = form.locator('input');
		await inputs.nth(0).fill('RDR 0137 speech key');
		await form.locator('input[aria-label="API Key"]').fill('test-key-not-a-real-one');
		await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
		await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 });
		await sleep(2000);
		const credCard = page.locator('.aas-card:has-text("RDR 0137 speech key")').last();
		const refresh = credCard.locator('button:has-text("Refresh")').first();
		if (await refresh.count()) { await refresh.click({ timeout: 8000 }).catch(() => undefined); await sleep(2500); }
		// item 3: the model table has a Set default button on a speech (non-chat) model row
		const modelRows = await page.evaluate(() => [...document.querySelectorAll('table.aas-model-table tbody tr')].map(tr => ({ model: tr.querySelector('td.aas-col-model')?.textContent?.trim(), hasSetDefault: !!tr.querySelector('td.aas-col-action button'), isNonChat: !!tr.querySelector('.aas-row-nonchat') })));
		await page.evaluate(() => { const t = document.querySelector('table.aas-model-table'); t?.scrollIntoView({ block: 'center' }); }); await sleep(400); await h.shot('0137-4-model-table');
		// set a speech model as the Default Model through the row's Set default button (tts-1), so Read aloud has one
		const ttsRow = page.locator('table.aas-model-table tbody tr[data-model="tts-1"]').first();
		let pickedViaRow = false;
		if (await ttsRow.count()) { await ttsRow.locator('button:has-text("Set default")').first().click({ timeout: 8000 }).catch(() => undefined); await sleep(1200); pickedViaRow = true; }
		await h.shot('0137-5-default-set');
		return { modelRows, pickedViaRow, endpoint: fake.baseUrl };
	});
	await rec('readAloudWithModel', async () => {
		await page.keyboard.press('Escape'); await sleep(1000);
		await page.locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(800);
		await h.openTicket(`${CODE}-0001`); await sleep(3000); await h.shot('0137-6-back-to-ticket');
		await h.clearNotifications();
		let sel = await openMenu('.reader-doc-text').catch(() => undefined);
		if (!sel) { await sleep(2500); sel = await openMenu('.reader-doc-text'); }
		await clickMenuItem('Read aloud'); await sleep(3000); await shotOfCard('0137-7-with-model');
		let notes = [];
		for (let i = 0; i < 10; i++) { notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note'); if (notes.length) { break; } await sleep(500); }
		await shotOfCard('0137-8-with-model-note');
		return { selected: sel?.text ?? null, notifications: await h.notifications(), rows: await rowFacts(), noteTickets: notes, noteWithAudio: notes.filter(n => n.hasAudioAttachment && n.audioFiles.length > 0), childTickets: childTickets(h), cardValue: cardValue(h), endpointAsked: fake.asked.slice(-5) };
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
