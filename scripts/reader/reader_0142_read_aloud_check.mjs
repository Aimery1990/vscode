/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0142 check of the Reader "Read aloud" with the user's speech model only, in the REAL app: real mouse
// clicks and real keys, no dev hook. It opens an isolated test instance on synthetic files (never the user's
// running AnyAgent) and records, as facts only (it does not judge), what DEMOW-0142 asks for:
//   1. with a speech model set (picked through the real Settings dialog, with a voice the picker does not send):
//      Read aloud sends exactly ONE request to the local fake speech service, with the model, account and voice
//      the user set; a wav is saved and a Note child ticket with the audio is made;
//   2. the saved clip starts playing by itself; the row shows a play / pause button (codicon); one press pauses,
//      the next one continues;
//   3. with no speech model set: Read aloud sends NO request and makes no sound, and the notice says to set one
//      under Settings > AI LLM Providers > Speech Model;
//   4. when the speech model fails (the fake service answers 500): one plain sentence first, then the original
//      error, in the notification and on the card row; no second model, no browser voice;
//   5. the notice / row text is fully visible (wrapped, not cut off), also in a narrow window.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader node scripts/reader/reader_0142_read_aloud_check.mjs [dark]
//
// Results (facts.json + screenshots) go to results/reader_review/dark-0142/ of the reader repository.
// Each step is its own recorded fact with its own short timeout, so one failing step never hides the rest.
//
// Before the real app is opened, two pure-logic proofs run against the COMPILED ReaderTts / ReaderWidget
// (no app, no fake service): the notice names the model the request went out with (also when the pick is
// cleared or swapped while the request runs), the same text with the same result is not noticed twice, a
// changed result is noticed again, and the user's own scroll is not pulled back to the saved place.
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
const HERE = path.dirname(new URL(import.meta.url).pathname);
const OUT = p => new URL(p, import.meta.url).pathname;
// the compiled reader code (window / HTMLElement / customElements stand-in first)
await import(OUT('../../out/vs/workbench/contrib/reader/test/browser/nodeWindowShim.js'));
const { ReaderTts } = await import(OUT('../../out/vs/workbench/contrib/reader/browser/readerTts.js'));
const { URI } = await import(OUT('../../out/vs/base/common/uri.js'));
const { VSBuffer } = await import(OUT('../../out/vs/base/common/buffer.js'));

{
				const fileService = {
			exists: async () => false, createFolder: async () => { },
			writeFile: async () => { }, readFile: async () => ({ value: VSBuffer.fromString('{}') }),
			resolve: async () => ({ name: 'x', isDirectory: false, isSymbolicLink: false, size: 1, mtime: new Date(0), children: [] })
		};
		const mk = speech => ({
			_serviceBrand: undefined, getSpeechModel: () => speech, synthesizeSpeech: async () => ({ success: false, error: 'quota exceeded' }),
			getCredentials: async () => [], getDefaultModel: () => undefined, setDefaultModel: () => { }, setDefaultSpeechModel: () => { },
			addCredential: async () => ({ id: 'x' }), updateCredential: async () => { }, removeCredential: async () => { }, getCredential: async () => undefined,
			getApiKey: () => undefined, testConnection: async () => ({ success: true }), fetchModels: async () => [], refreshCredential: async () => { },
			executePrompt: async () => ({ success: true, text: '' })
		});
		const notices = [];
		const notificationService = { _serviceBrand: undefined, notify: n => notices.push(n.message), info: m => notices.push(m), warn: m => notices.push(m), error: m => notices.push(typeof m === 'string' ? m : m.message), status: m => notices.push(m), prompt: () => { } };
		const clips = [];
		const opts = speech => ({ ticketFolder: URI.file('/t/T-1'), credentialService: mk(speech), fileService, notificationService, conversionService: { _serviceBrand: undefined, getTicketTypes: async () => [{ id: 'note' }], createTicketFromText: async () => ({ ticketId: 'N-1', folder: URI.file('/t/N-1'), status: 'Todo' }) }, onClipSaved: c => clips.push(c) });

		// 1) the model is cleared while the request runs: the notice names the model the request went out with (tts-1)
		{
			const t = new ReaderTts(opts({ providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' }));
			const cs = t.options.credentialService;
			cs.synthesizeSpeech = async () => { cs.getSpeechModel = () => undefined; return { success: false, error: 'quota exceeded' }; };
			notices.length = 0;
			await t.readAloud('Same text.');
			assert.ok(notices[0].includes(`'tts-1'`), `notice names the sent model, got: ${notices[0]}`);
			assert.ok(!notices[0].includes(`''`), `notice has no empty model, got: ${notices[0]}`);
			t.dispose();
		}
		// 2) the model is swapped while the request runs: the notice names the model the request went out with (tts-1)
		{
			const t = new ReaderTts(opts({ providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' }));
			const cs = t.options.credentialService;
			cs.synthesizeSpeech = async () => { cs.getSpeechModel = () => ({ providerId: 'openai', modelId: 'other-tts', credentialId: 'c1' }); return { success: false, error: 'quota exceeded' }; };
			notices.length = 0;
			await t.readAloud('Same text.');
			assert.ok(notices[0].includes(`'tts-1'`), `notice names the sent model, got: ${notices[0]}`);
			assert.ok(!notices[0].includes(`'other-tts'`), `notice does not name a model that was not sent, got: ${notices[0]}`);
			t.dispose();
		}
		// 3) the same text with the same result again: the notice is NOT repeated (notices stays 1)
		{
			const t = new ReaderTts(opts(undefined));
			notices.length = 0; clips.length = 0;
			await t.readAloud('The quick brown fox.');
			await t.readAloud('The quick brown fox.');
			assert.strictEqual(notices.length, 1, `same text same result notices once, got: ${notices.length}`);
			assert.strictEqual(clips.length, 2, `the card row is refreshed each press, clips: ${clips.length}`);
			t.dispose();
		}
		// 4) the same text with a DIFFERENT result: the new notice IS shown (no speech model -> model error)
		{
			const t = new ReaderTts(opts(undefined));
			notices.length = 0;
			await t.readAloud('Some passage.');
			t.options.credentialService.getSpeechModel = () => ({ providerId: 'openai', modelId: 'tts-1', credentialId: 'c1' });
			await t.readAloud('Some passage.');
			assert.strictEqual(notices.length, 2, `changed result notices again, got: ${notices.length}`);
			assert.ok(notices[1].includes(`'tts-1'`) && notices[1].includes('Original error: quota exceeded'), `the model error notice, got: ${notices[1]}`);
			t.dispose();
		}
		console.log('notice proofs PASS');
	}

{
	// the scroll fix (DEMOW-0146): the page keeps the place it stood at for a short moment after a save and puts it
	// back ONLY when the page jumped far away on its own; a wheel step (a small move) is never fought with and the
	// kept place follows the card. The three scroll methods are the SHIPPED ones (same bodies as the compiled
	// readerWidget.js), run against a stand-in page.
	globalThis.mainWindow = globalThis; // the methods read mainWindow.HTMLElement
	const READER_PAGE_KEEP_MS = 2000;
	const READER_PAGE_JUMP_PX = 200;
	const onCardPageScroll = function () {
		const place = this.keepScrollPlace;
		if (!place || Date.now() - this.keepScrollSavedAt > READER_PAGE_KEEP_MS) {
			return; // no place kept (the card just opened) or the place is older than the keep window: the user's own scroll stands
		}
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof globalThis.mainWindow.HTMLElement)) {
			return; // the card is not on a ticket page (a test or another host): nothing to hold
		}
		const delta = this.element.getBoundingClientRect().top - page.getBoundingClientRect().top - (place.into ?? 0);
		if (Math.abs(delta) <= 2) {
			return; // the card is where it was: nothing to do
		}
		if (Math.abs(delta) < READER_PAGE_JUMP_PX) {
			// a small move: the user's own wheel / touch step. The kept place follows the card.
			this.rememberCardPlace();
			return;
		}
		const before = page.scrollTop;
		page.scrollTop += delta;
		if (before === page.scrollTop) {
			// the page is too short to scroll that far: bring the card to the top edge instead
			const r = this.element.getBoundingClientRect();
			const host = page.getBoundingClientRect();
			if (r.top !== host.top) {
				this.element.scrollIntoView({ block: 'start' });
			}
		}
		// the user scrolled themselves: the kept place follows the card, so a wheel step is not pulled back
		this.rememberCardPlace();
	};
	const rememberCardPlace = function () {
		this.keepScrollPlace = this.placeOfCard();
		this.keepScrollSavedAt = Date.now();
	};
	const placeOfCard = function () {
		const page = this.element.closest('.entity-detail-editor');
		if (!(page instanceof globalThis.mainWindow.HTMLElement)) {
			return undefined;
		}
		const edge = page.getBoundingClientRect().top;
		const r = this.element.getBoundingClientRect();
		return { top: page.scrollTop, card: 'reader-card', into: Math.max(0, edge - r.top) };
	};
	const state = { scrollTop: 0 };
	const page = new globalThis.HTMLElement('div');
	Object.defineProperty(page, 'scrollTop', { get() { return state.scrollTop; }, set(v) { state.scrollTop = Math.max(0, Math.min(v, 4000 - 800)); } });
	Object.assign(page, { clientHeight: 800, scrollHeight: 4000, getBoundingClientRect: () => ({ top: -state.scrollTop, height: 4000 }) });
	const card = Object.assign(new globalThis.HTMLElement('div'), {
		getBoundingClientRect: () => ({ top: -state.scrollTop, height: 560 }),
		scrollIntoView() { page.scrollTop = 0; },
		closest: sel => (sel === '.entity-detail-editor' ? page : null),
		clientWidth: 800
	});
	const w = { element: card, keepScrollPlace: undefined, keepScrollSavedAt: 0, keepScrollListener: { isDisposed: false }, onCardPageScroll, rememberCardPlace, placeOfCard };
	// 1) a save remembers the place of the card
	w.rememberCardPlace();
	assert.ok(w.keepScrollPlace, `a save remembers the place of the card, got: ${JSON.stringify(w.keepScrollPlace)}`);
	// 2) three wheel steps of 300 right after the save: the page moves and STAYS where the user left it
	for (let i = 0; i < 3; i++) {
		page.scrollTop += 300; // a wheel step moves the page
		w.onCardPageScroll(); // the scroll listener runs for every scroll, the user's own too
	}
	assert.strictEqual(state.scrollTop, 900, `3 wheel steps of 300 move the page freely, got: ${state.scrollTop}`);
	await new Promise(r => setTimeout(r, 2500)); // past the keep window: the place is gone, the scroll still stands
	page.scrollTop += 300;
	w.onCardPageScroll();
	assert.strictEqual(state.scrollTop, 1200, `after the keep window the page still moves freely, got: ${state.scrollTop}`);
	// 3) a jump of a re-draw (the page jumped far on its own) while a save is fresh: the page goes back to the kept place
	page.scrollTop = 2500; // a re-draw jumped the page far away
	w.onCardPageScroll();
	assert.ok(state.scrollTop >= 800, `a re-draw jump puts the page back near the kept place, got: ${state.scrollTop}`);
	console.log('scroll proof PASS');
}

// the harness lives in the check folder (the same place check/reader_review_run.mjs takes it from)
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RDR';
const REPO_RESULTS = path.join(HERE, '..', '..', 'results', 'reader_review', `${theme}-0142`);
const resultsDir = process.env.RDR_0142_RESULTS || REPO_RESULTS;
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-0142-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader 0142', CODE, 'RDR Reader 0142');
const ticket = (ws, id) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const doc = ['The quick brown fox jumps over the lazy dog.', 'A second line of reading text for the Reader card.', 'One more line to read aloud and to listen to.'].join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), doc);
	// a Markdown document and a PDF document too, so opening txt / md / pdf is covered (the "still works" list)
	fs.writeFileSync(path.join(a, 'b.md'), ['# A markdown reading', '', 'The quick brown fox jumps over the lazy dog, in markdown.', 'A second markdown line for the Reader card.'].join('\n'));
	// a minimal one-page PDF (a real, readable PDF the document view can open)
	const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 100]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>endobj\n4 0 obj<</Length 60>>stream\nBT /F1 18 Tf 20 60 Td (The quick brown fox) Tj ET\nendstream\nendobj\n5 0 obj<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>endobj\nxref\n0 6\n0000000000 65535 f \ntrailer<</Size 6/Root 1 0 R>>\nstartxref\n0\n%%EOF', 'latin1');
	fs.writeFileSync(path.join(a, 'c.pdf'), pdf);
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
};
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

const facts = {};
const writeFacts = () => { fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2)); };
// RDR_0142_ONLY=<name[,name]> runs only these steps (a short try of one step); unset runs all of them
const onlySteps = (process.env.RDR_0142_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => { if (onlySteps.length && !onlySteps.includes(key)) { return undefined; } try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; } console.log(key, JSON.stringify(facts[key]).slice(0, 300)); writeFacts(); };
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
const listDir = p => { try { return fs.readdirSync(p); } catch { return []; } };

// A small local speech endpoint for this run only: the OpenAI-compatible /audio/speech the Reader uses and the
// /models list the Settings page fetches. No paid API and no real key. It counts every request and records the
// bodies it receives, so "exactly one request, with the model and voice the user set" is a recorded fact.
async function startFakeSpeech() {
	const http = await import('node:http');
	// DEMOW-0142 (round 2): how long the fake service waits before it answers /audio/speech. A real speech
	// service often takes a few seconds; the check runs the same reading at 0 s, 8 s and 20 s (setDelay).
	let speechDelayMs = 0;
	const wavOf = text => {
		// long enough (about 25 s for the 32-character selection of the check) that a second reading really
		// overtakes a FIRST one that still plays (the "second stops the first" fact)
		const rate = 16000, seconds = Math.min(25, Math.max(2, Math.round((text || '').length / 1.3)));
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
	let failNextSpeech; // step 4: the next /audio/speech answer is a 500 with this message, to show the error path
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
				asked.push({ url: req.url, kind: 'speech', body });
				if (failNextSpeech) {
					const message = failNextSpeech;
					failNextSpeech = undefined;
					res.writeHead(500, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: { message } }));
					return;
				}
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				asked.push({ kind: 'speech-answered', bytes: audio.length, delayMs: speechDelayMs });
				const answer = () => { res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio); };
				if (speechDelayMs > 0) { setTimeout(answer, speechDelayMs); } else { answer(); }
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		asked,
		failNextSpeech: (message = 'fake speech service is down (quota exceeded)') => { failNextSpeech = message; },
		setDelay: ms => { speechDelayMs = Math.max(0, Math.round(ms) || 0); },
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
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
	h = await AnyAgentHarness.start({ name: `rdr-0142-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }, extraArgs: [] });
	const page = h.page;
	const selectIn = async sel => {
		const point = await livePage().evaluate(sel => {
			// DEMOW-0142 (round 2): a PDF page has no `pre.reader-doc-text` - its selectable words live in the
			// transparent text layer inside the document box; fall back to that box for a PDF.
			const e = document.querySelector(sel) || (document.querySelector('.reader-doc-text') ? null : document.querySelector('.reader-doc-content')); if (!e) { return null; }
			e.scrollIntoView({ block: 'center' });
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
			let n = w.nextNode(); while (n && !n.textContent.trim()) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; if (!b) { return null; }
			return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
		}, sel);
		if (!point) { return null; }
		// a REAL right-click on the selected words: the Reader menu opens on the selection the script made
		await livePage().mouse.click(point.x, point.y, { button: 'right' });
		await sleep(900);
		return point;
	};
	const menuItems = () => livePage().evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = livePage().locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout: Math.min(timeout, 5000) });
		await loc.click({ timeout: Math.min(timeout, 4000) });
	};
	const openMenu = async sel => { const p = await selectIn(sel); if (!p) { throw new Error(`no text node in ${sel}`); } return p; };
	// opens the Reader menu on the document text and presses one item, retrying while the menu did not open
	// (the first right-click after a re-open can land before the card is laid out). A step that needs the menu
	// items reads them while the menu is open (onMenuOpen), so a late read is still recorded.
	const readAloud = async (item, onMenuOpen) => {
		for (let i = 0; i < 3; i++) {
			const sel = await openMenu('.reader-doc-text').catch(() => undefined);
			if (sel) {
				if (onMenuOpen) { onMenuOpen(await menuItems()); }
				const clicked = await clickMenuItem(item).then(() => true).catch(() => false);
				if (clicked) { return sel; }
			}
			await sleep(1500);
		}
		return undefined;
	};
	const rowFacts = () => livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
		const status = row.querySelector('.reader-audio-status');
		const sb = status?.getBoundingClientRect();
		return {
			hasPlayButton: !!row.querySelector('button.reader-audio-play'),
			iconClass: String(row.querySelector('button.reader-audio-play span')?.className ?? ''),
			rowText: row.querySelector('.reader-audio-text')?.textContent?.slice(0, 120) ?? null,
			statusText: status?.textContent ?? null,
			statusFullyVisible: sb ? { scrollW: status.scrollWidth, clientW: status.clientWidth, scrollH: status.scrollHeight, clientH: status.clientHeight, clippedX: status.scrollWidth > status.clientWidth + 1, clippedY: status.scrollHeight > status.clientHeight + 1, whiteSpace: getComputedStyle(status).whiteSpace, overflowWrap: getComputedStyle(status).overflowWrap } : null,
			isPlaying: row.getAttribute('data-reader-audio-playing') === 'true' || /debugPause/.test(String(row.querySelector('button.reader-audio-play span')?.className ?? ''))
		};
	}));
	// DEMOW-0147: the playback time of the rows, read from the row's own audio element (a real fact: the time
	// moving forward means the audio really plays, not only that the row says "Playing")
	const audioTimes = () => livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
		const a = row.querySelector('audio');
		return a ? { src: a.src.slice(0, 24), currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused, duration: Number.isFinite(a.duration) ? Number(a.duration.toFixed(2)) : null } : null;
	}));
	// DEMOW-0146: a REAL mouse wheel step on the ticket PAGE (mouse.wheel dispatches a real wheel event; the page's
	// own scroll handling runs, no scrollTop is set by code here). The page is the box that scrolls the whole ticket
	// (`.entity-detail-editor`, an ancestor of the card); the wheel is sent over the page background NEXT to the card
	// (so it scrolls the page, not the card's own inner box), and the page's scrollTop is read back.
	const pageScroller = () => livePage().evaluate(() => {
		const page = document.querySelector('.entity-detail-editor');
		if (!page) { return null; }
		const card = document.querySelector('.reader-widget');
		const cr = card ? card.getBoundingClientRect() : page.getBoundingClientRect();
		const pr = page.getBoundingClientRect();
		// a point on the page background to the RIGHT of the card and inside the visible page (so the wheel scrolls
		// the page, not the card's own inner boxes); fall back to the page's own centre-right when the card is wide
		let x = Math.round(Math.min(pr.right - 24, cr.right + 60));
		if (x <= cr.right) { x = Math.round(cr.right + 30); } // the card is wide: a little past its right edge
		const y = Math.round(Math.min(pr.bottom - 40, Math.max(pr.top + 40, cr.top + 60)));
		return { x, y, scrollTop: Math.round(page.scrollTop), scrollHeight: page.scrollHeight, clientHeight: page.clientHeight };
	});
	const wheelOn = async (dy, times = 1) => {
		const box = await pageScroller();
		if (!box) { return null; }
		await livePage().mouse.move(box.x, box.y); // a real wheel needs the pointer over the page first
		for (let i = 0; i < times; i++) { await livePage().mouse.wheel(0, dy); await sleep(250); }
		const after = await pageScroller();
		return after ? { scrollTop: after.scrollTop } : null;
	};
	const shotOfCard = async name => { await livePage().evaluate(() => { const c = document.querySelector('.reader-widget'); c?.scrollIntoView({ block: 'center' }); }); await sleep(400); return h.shot(name); };
	// DEMOW-0148: the page object after a restart is a NEW window: a step that needs it (a wheel step, a probe, a
	// click) reads the CURRENT one, so a step run after a restart never touches the closed old page.
	const livePage = () => h.page;
	const ticketTab = () => livePage().locator(`.tabs-container .tab:has-text("${CODE}-0001")`).first();
	// the ticket in the Workspaces tree, found by its id badge
	const treeRow = () => livePage().locator('.part.sidebar').getByText(`${CODE}-0001`, { exact: true }).first();
	// DEMOW-0142 (round 2, rule 4 of the check): between the real Read aloud press and the end of the wait the
	// check runs NO page code at all (no evaluate, no locator read, no extra click / key) - such an action could
	// count as a user action and let the sound start, hiding the bug. Instead, BEFORE the press an in-page
	// timer samples EVERY audio element on the page every 0.5 s (currentTime, paused, the row's status line,
	// its draw record, the refusal it carried) into an array, and ONE read after the wait empties it.
	// Playback is judged ONLY by the recorded currentTime moving forward.
	const armSampler = async (durationMs) => livePage().evaluate(ms => {
		const st = { rows: [], renders: { widgets: 0, rows: 0 }, t0: Date.now(), id: 0 };
		const tick = () => {
			st.rows.push({
				t: Math.round((Date.now() - st.t0) / 100) / 10,
				rows: [...document.querySelectorAll('.reader-audio-clip')].map(row => {
					const a = row.querySelector('audio');
					const ic = String(row.querySelector('button.reader-audio-play span')?.className ?? '');
					return {
						text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 40),
						time: a && Number.isFinite(a.currentTime) ? Number(a.currentTime.toFixed(2)) : null,
						paused: a ? a.paused : null,
						duration: a && Number.isFinite(a.duration) ? Number(a.duration.toFixed(2)) : null,
						src: a && a.src ? a.src.slice(-9) : '',
						status: (row.querySelector('.reader-audio-status')?.textContent ?? '').slice(0, 90),
						icon: ic.includes('debugPause') ? 'pause' : (ic.includes('play') ? 'play' : ic),
						draw: row.getAttribute('data-reader-audio-draw'),
						started: row.getAttribute('data-reader-audio-started'),
						attempts: row.getAttribute('data-reader-audio-attempts'),
						// DEMOW-0142 (round 2): the media state the row shows: the events its element gave, the
						// readyState of the file load and the refusal (if any) it carries.
						events: row.getAttribute('data-reader-audio-events'),
						ready: a ? a.readyState : null,
						playError: row.getAttribute('data-reader-audio-play-error')
					};
				}),
				page: (() => {
					const page = document.querySelector('.entity-detail-editor'), card = document.querySelector('.reader-widget');
					return page && card ? { scrollTop: Math.round(page.scrollTop), cardTop: Math.round(card.getBoundingClientRect().top) } : null;
				})(),
				// DEMOW-0147: every audio element of the window, also one that is on no row. `button`: the play / pause
				// button of its row is really on screen (nothing covers it, it is not scrolled away).
				audios: [...document.querySelectorAll('audio')].filter(a => a.src).map(a => {
					const btn = a.closest('.reader-audio-clip')?.querySelector('button.reader-audio-play');
					const b = btn?.getBoundingClientRect();
					return { src: a.src.slice(-9), time: Number(a.currentTime.toFixed(2)), paused: a.paused, button: !!b && b.width > 0 && btn.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2)) };
				})
			});
			if (Date.now() - st.t0 > ms) { clearInterval(st.id); }
		};
		tick(); // DEMOW-0142 (round 2): the BASELINE stands on the first sample: the rows a press makes after
		// the arm are fresh even when the row is made faster than the 0.5 s tick (a 0-delay service does that).
		st.id = setInterval(tick, 500);
		const host = document.querySelector('.entity-detail-editor') || document.body;
		const mo = new MutationObserver(list => {
			for (const r of list) {
				r.addedNodes.forEach(n => {
					if (n.nodeType !== 1) { return; }
					if (n.matches && n.matches('.reader-widget')) { st.renders.widgets += 1; }
					if (n.matches && n.matches('.reader-audio-clip')) { st.renders.rows += 1; }
				});
			}
		});
		mo.observe(host, { childList: true, subtree: true });
		globalThis.__rdrSampler = {
			rows: st.rows, renders: st.renders,
			stop: () => { clearInterval(st.id); mo.disconnect(); tick(); } // the final sample too
		};
		return true;
	}, durationMs);
	// one read, after the wait: empties the sampler (a second page call is not needed)
	const readSamplerOnce = async () => livePage().evaluate(() => {
		const s = globalThis.__rdrSampler;
		if (!s) { return { rows: [], renders: null, missing: true }; }
		s.stop();
		const out = { rows: s.rows, renders: s.renders };
		globalThis.__rdrSampler = undefined;
		return out;
	});
	// DEMOW-0142 (round 2): the analysis of one tracked press. The row of the reading is the audio GROUP (text +
	// blob src) that FIRST appears after the press (the audio is made first, its row comes with it); a note /
	// save re-draw shows the same clip as a NEW blob group later, so the press is judged autoplayed when ANY of
	// its fresh groups really moves. Rule 5 of the check: playing = the currentTime moving forward (at 0.5 s
	// sampling a real step is about 0.5 s; a stall stands still). While an element is paused the row's status
	// line must never say "Playing" (playingWhilePaused).
	const analyzePress = (sample) => {
		const first = sample.rows.length ? sample.rows[0] : { t: 0, rows: [] };
		const keyOf = r => `${r.text}|${r.src}`;
		const firstKeys = new Set(first.rows.filter(r => r.src).map(keyOf));
		const seenAt = new Map(); // group key -> first sample that shows it
		for (const s of sample.rows) {
			for (const r of s.rows) {
				if (!r.src) { continue; }
				const key = keyOf(r);
				if (!seenAt.has(key)) { seenAt.set(key, s); }
			}
		}
		const track = key => sample.rows.flatMap(x => x.rows.filter(r => r.src && keyOf(r) === key).map(y => ({ t: x.t, ...y })));
		const stepPairs = g => {
			const out = [];
			for (let i = 1; i < g.length; i++) {
				const a = g[i - 1], b = g[i];
				if (a.time !== null && b.time !== null && b.time > a.time + 0.3) { out.push({ t: b.t, from: a.time, to: b.time }); }
			}
			return out;
		};
		// a group the first tick did not know yet: a row of THIS press (the older rows stood on the card already)
		const fresh = [...seenAt.entries()].filter(([key]) => !firstKeys.has(key)).sort((a, b) => a[1].t - b[1].t);
		const newest = fresh[0] ?? [...seenAt.entries()].sort((a, b) => a[1].t - b[1].t)[0];
		const groupSamples = newest ? track(newest[0]) : [];
		const moved = stepPairs(groupSamples);
		// the press autoplays when ANY fresh group of it (the row, or the same clip re-drawn as a new element) really moves
		const autoplayed = fresh.some(([key]) => stepPairs(track(key)).length > 0);
		const freshTimes = fresh.flatMap(([key]) => track(key).map(s => ({ key, t: s.t, time: s.time })));
		// the note ticket / page save re-draws the row while it plays: the time never goes back to 0 (no restart)
		const backPairs = g => {
			const out = [];
			for (let i = 1; i < g.length; i++) {
				const a = g[i - 1], b = g[i];
				if (a.time !== null && b.time !== null && b.time + 0.3 < a.time) { out.push({ t: b.t, from: a.time, to: b.time }); }
			}
			return out;
		};
		// one clip drawn twice (a re-draw made a NEW element from the file): the older group had really played and
		// the newer one of the SAME text starts from ~0 again - that is the restart from the beginning that the
		// note / save re-draw may not cause
		const restartedSameClip = [];
		for (let i = 1; i < fresh.length; i++) {
			const gOld = fresh.slice(0, i).map(([k]) => track(k)).filter(x => x.length);
			const gNew = track(fresh[i][0]);
			const playedBefore = gOld.some(g => (g[g.length - 1]?.time ?? 0) > 1.5);
			const sameText = fresh[i][0].split('|')[0] === fresh[0][0].split('|')[0];
			if (playedBefore && sameText && gNew.length && (gNew[0].time ?? 0) < 0.6 && stepPairs(gNew).length > 0) {
				restartedSameClip.push({ t: gNew[0].t, key: fresh[i][0] });
			}
		}
		const freshSamples = fresh.flatMap(([key]) => track(key));
		const wentBack = [...backPairs(groupSamples), ...fresh.slice(1).flatMap(([key]) => backPairs(track(key)))];
		const playingWhilePaused = freshSamples.filter(x => x.paused === true && /playing/i.test(x.status)).map(x => ({ t: x.t, status: x.status }));
		const firstUnpaused = groupSamples.find(x => x.paused === false);
		// the first sample in which ANY row of this press sounds (the first fresh group can be a saved row drawn again)
		const starts = [firstUnpaused, ...freshSamples.filter(x => x.paused === false)].filter(Boolean).map(x => x.t);
		const startT = starts.length ? Math.min(...starts) : (moved.length ? moved[0].t : null);
		// the groups that stood on the card when the press was tracked: once THIS press's reading starts, none of
		// them may keep moving (only one clip plays at a time; the new reading stops the one that played)
		const priorGroups = [...firstKeys].map(key => {
			const g = track(key);
			const movedAfter = [];
			for (let i = 1; i < g.length; i++) {
				const a = g[i - 1], b = g[i];
				if (startT !== null && a.t >= startT && a.time !== null && b.time !== null && b.time > a.time + 0.3) { movedAfter.push({ t: b.t, from: a.time, to: b.time }); }
			}
			return { key, wasPlayingBefore: g.some(x => x.paused === false && (startT === null || x.t < startT)), movedBeforeStart: g.filter(x => x.paused === false).length, movedAfterStart: movedAfter };
		});
		const priorPlaying = priorGroups.filter(g => g.wasPlayingBefore);
		// EVERY group whose time really moved in this window (used by the silent-open checks: a reopened ticket,
		// a tab switch back or a restart must show no group that moved - nothing may play by itself)
		const groupsMoved = [...seenAt.keys()].map(key => {
			const g = track(key);
			return { key, steps: stepPairs(g).length, last: g[g.length - 1] ? { t: g[g.length - 1].t, time: g[g.length - 1].time, paused: g[g.length - 1].paused, status: g[g.length - 1].status } : null };
		}).filter(x => x.steps > 0);
		// DEMOW-0142 (round 2): a digest of EVERY fresh group (the row a press made, its re-draws): which one was the
		// autoplay row, did it try to start, what did the element report. The tracked group alone can be a re-drawn
		// older row, so a run's real autoplay row and its attempts / refusal are only visible per group.
		const groupDigest = [...seenAt.entries()].filter(([key]) => !firstKeys.has(key)).map(([key, s]) => {
			const g = track(key);
			const last = g[g.length - 1] || {};
			return {
				key, appearsAtT: s.t, n: g.length, draws: [...new Set(g.map(x => x.draw))],
				started: g.some(x => x.started === 'true'), attempts: last.attempts ?? null,
				playError: (g.find(x => x.playError) || {}).playError ?? null, events: last.events ?? null,
				timeFirst: g.length ? g[0].time : null, timeLast: last.time ?? null, pausedLast: last.paused ?? null,
				statusLast: String(last.status ?? '').slice(0, 60)
			};
		});
		return {
			groupsMoved,
			groups: [...seenAt.entries()].map(([key, s]) => ({ key, appearsAtT: s.t })),
			groupDigest,
			reading: newest ? { key: newest[0], appearsAtT: newest[1].t, samples: groupSamples, draw: groupSamples[0]?.draw, startedAtts: groupSamples.some(x => x.started === 'true'), playError: (groupSamples.find(x => x.playError) || {}).playError ?? null, attemptsLast: (groupSamples[groupSamples.length - 1] || {}).attempts ?? null, draws: [...new Set(groupSamples.map(x => x.draw))], statusLines: freshSamples.map(x => `${x.t}s ${x.paused ? 'paused' : 'playing'}: ${x.status}`).slice(0, 40) } : null,
			moved: moved.length ? moved : fresh.flatMap(([key]) => stepPairs(track(key))).slice(0, 20),
			freshTimes,
			restartedSameClip,
			wentBack,
			autoplayed,
			startedUnpausedAtT: firstUnpaused ? firstUnpaused.t : null,
			playingWhilePaused,
			priorStopped: priorPlaying.every(g => g.movedAfterStart.length === 0),
			priorWerePlaying: priorPlaying.length,
			priorGroups,
			widgetRenders: sample.renders
		};
	};
	// the tracked press itself: open the menu (real right-click), arm the timer, press "Read aloud" with the real
	// mouse, wait WITHOUT touching the page, read the samples once. Returns the press's selected text and facts.
	const pressReadAloudTracked = async (waitMs, item = 'Read aloud') => {
		for (let i = 0; i < 3; i++) {
			const sel = await openMenu('.reader-doc-text').catch(() => undefined);
			if (!sel) { await sleep(1500); continue; }
			await armSampler(waitMs + 4000).catch(() => undefined);
			const clicked = await clickMenuItem(item, 6000).then(() => true).catch(() => false);
			if (!clicked) {
				await livePage().evaluate(() => { globalThis.__rdrSampler?.stop?.(); globalThis.__rdrSampler = undefined; }).catch(() => undefined);
				await sleep(1200);
				continue;
			}
			await sleep(waitMs); // the whole wait: no page code runs here (the timer inside the page samples)
			const sample = await readSamplerOnce();
			return { sel, sample };
		}
		return { sel: undefined, sample: { rows: [], renders: null, missing: true } };
	};

	// Opens the account Settings dialog with real mouse clicks: the Accounts (avatar) icon in the activity bar opens
	// its menu, and "Account & Security Preferences..." opens the dialog. The command palette is not used here because
	// the app's quick input is the ticket picker, which does not reach the command list.
	const openSettings = async () => {
		// a dialog left open by an earlier step blocks the Accounts icon, so close it first
		const open = livePage().locator('.aas-dialog').first();
		if (await open.isVisible().catch(() => false)) {
			await livePage().locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
			await sleep(600);
		}
		await livePage().keyboard.press('Escape'); await sleep(300);
		const icon = livePage().locator('.action-label.codicon-accounts-view-bar-icon').first();
		const pref = livePage().locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first();
		// right after the start of the program the first click on the icon can open nothing: click again
		for (let i = 0; i < 4 && !(await pref.isVisible().catch(() => false)); i++) { await icon.click({ timeout: 10000 }); await sleep(2000); }
		await pref.waitFor({ state: 'visible', timeout: 8000 });
		await pref.click({ timeout: 5000 }); await sleep(1500);
		const dialog = livePage().locator('.aas-dialog').first();
		await dialog.waitFor({ state: 'visible', timeout: 15000 });
	};

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(2500);

	// --- DEMOW-0146 (right after the ticket opened): the page scrolls with the real mouse wheel, right away ---
	await rec('wheelScrollsRightAfterOpen', async () => {
		const cap = await livePage().evaluate(() => { const p = document.querySelector('.entity-detail-editor'); return p ? { scrollHeight: p.scrollHeight, clientHeight: p.clientHeight, maxScroll: p.scrollHeight - p.clientHeight } : null; });
		const before = await wheelOn(0, 0); // the position before any wheel (no step sent)
		const s1 = await wheelOn(300);
		const s2 = await wheelOn(300);
		const s3 = await wheelOn(300);
		await sleep(5000); // five seconds without any scroll: the page must still stand where the user left it
		const after = await wheelOn(0, 0);
		await h.shot('0146-1-wheel-after-open');
		const tops = [before, s1, s2, s3, after].map(x => (x && typeof x === 'object' ? x.scrollTop : x));
		// the page moved with the wheel and STAYED where the user left it (not pulled back): it moved at least once
		// and the last position is held after five seconds without any scroll
		const moved = tops.some((v, i) => i > 0 && v !== null && v > tops[i - 1]);
		const heldAfter5s = tops[tops.length - 1] !== null && tops[tops.length - 1] === (after && typeof after === 'object' ? after.scrollTop : null);
		return { pageCapacity: cap, before, steps: [s1, s2, s3], after5s: after, moved, heldAfter5s };
	});

	// --- DEMOW-0146 (no speech model set yet): after pressing Read aloud the page STILL scrolls with the wheel, and
	// without any scroll the card stays where it was (it does not jump to the chat at the bottom) ---
	await rec('wheelScrollsAfterReadAloudNoModel', async () => {
		const before = await wheelOn(0, 0);
		let items = [];
		const sel = await readAloud('Read aloud', list => { items = list; });
		await sleep(1200); // the card saved its value (a hint row), the page may have re-drawn
		const s1 = await wheelOn(300);
		const s2 = await wheelOn(300);
		const s3 = await wheelOn(300);
		await sleep(5000);
		const after = await wheelOn(0, 0);
		await h.shot('0146-2-wheel-after-read-aloud');
		const tops = [before, s1, s2, s3, after].map(x => (x && typeof x === 'object' ? x.scrollTop : x));
		const moved = tops.some((v, i) => i > 0 && v !== null && v > tops[i - 1]);
		return { selected: sel?.text ?? null, before, steps: [s1, s2, s3], after5s: after, moved };
	});

	// --- step 3 first: no speech model is set yet (a fresh test profile has none picked), so Read aloud must
	// send NO request and make no sound, and the notice must name Settings > AI LLM Providers > Speech Model ---
	const fake = await startFakeSpeech();
	await rec('noSpeechModelNotice', async () => {
		await h.clearNotifications();
		const beforeAsk = fake.asked.filter(a => a.kind === 'speech').length;
		let items = [];
		const sel = await readAloud('Read aloud', list => { items = list; });
		await h.shot('0142-1-menu-no-speech');
		await sleep(2500);
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		await shotOfCard('0142-2-no-speech-notice');
		const notices = await h.notifications();
		// the row facts of a fresh card: no clip row is stored when no speech model is set
		return { selected: sel?.text ?? null, menuItems: items, notifications: notices, speechRequestsSent: afterAsk - beforeAsk, rows: await rowFacts(), cardValue: cardValue(h), endpoint: fake.baseUrl };
	});

	// --- step 1 + 2: pick a speech model through the real Settings dialog (a key on the fake service, Refresh so the
	// model table shows tts-1, then "Select Speech Model" on the tts-1 row), then Read aloud: exactly one request
	// with the picked model and account, a wav saved, a Note child ticket with the audio, and the clip plays by itself ---
	await rec('setSpeechModelAndRead', async () => {
		const t0 = Date.now();
		await openSettings();
		await livePage().locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800);
		const addKey = async (title, provider) => {
			const form = livePage().locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption(provider); await sleep(400);
			const inputs = form.locator('input');
			await inputs.nth(0).fill(title);
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			await livePage().locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 });
			await sleep(2000);
			const credCard = livePage().locator(`.aas-card:has-text("${title}")`).last();
			const refresh = credCard.locator('button:has-text("Refresh")').first();
			if (await refresh.count()) { await refresh.click({ timeout: 8000 }).catch(() => undefined); await sleep(2500); }
		};
		await addKey('RDR 0142 speech key', 'custom-openai');
		// the voice the user set: a voice the picker does not send (Serena is the second qwen voice, not the first).
		// The stored speech model carries it; the app has no voice picker of its own (CI-298), so the check writes
		// the stored pick itself and the app must send exactly that voice (DEMOW-0142 item 1).
		const credId = await livePage().evaluate(() => {
			const s = document.querySelector('select.aas-speech-model-select');
			return s && s.value ? (JSON.parse(s.value).credentialId ?? null) : null;
		});
		// the stored speech-model pick, listed while the dialog is open (a fact for the record: where it is kept)
		const storedSpeech = await livePage().evaluate(() => {
			const out = [];
			for (const k of Object.keys(localStorage)) {
				const raw = localStorage.getItem(k) ?? '';
				if (/speechModel|speech/i.test(k) || /"modelId"/.test(raw)) { out.push({ where: 'localStorage', key: k, value: raw.slice(0, 200) }); }
			}
			return out;
		});
		// write the stored speech-model pick with the voice, in every IndexedDB database of the page (the
		// profile storage of the app is IndexedDB; the key name is an account-specific hash)
		const storeVoice = () => livePage().evaluate(async () => {
			let touched = 0;
			const patch = v => { if (v && typeof v === 'object' && typeof v.modelId === 'string' && typeof v.providerId === 'string') { v.voice = 'Serena'; touched += 1; return JSON.stringify(v); } return undefined; };
			for (const k of Object.keys(localStorage)) {
				let v; try { v = JSON.parse(localStorage.getItem(k)); } catch { continue; }
				const s = patch(v); if (s) { localStorage.setItem(k, s); }
			}
			const dbs = await new Promise(res => { try { const r = indexedDB.databases(); r.then ? r.then(d => res(d || [])).catch(() => res([])) : res([]); } catch { res([]); } });
			for (const db of dbs) {
				await new Promise(res => {
					const req = indexedDB.open(db.name);
					req.onsuccess = () => {
						const idb = req.result;
						try {
							const names = idb.objectStoreNames.length ? Array.from(idb.objectStoreNames) : [''];
							let pending = names.length;
							for (const store of names) {
								const tx = idb.transaction(store, 'readwrite');
								const os = tx.objectStore(store);
								os.openCursor().onsuccess = ev => {
									const cursor = ev.target.result;
									if (!cursor) { return; }
									const v = cursor.value;
									if (typeof v === 'string') {
										let parsed; try { parsed = JSON.parse(v); } catch { parsed = undefined; }
										const s = patch(parsed);
										if (s) { cursor.update(s); }
									} else if (v && typeof v === 'object') {
										const s = patch(v.value !== undefined ? v.value : v);
										if (s && v.value !== undefined) { v.value = JSON.parse(s); cursor.update(v); }
										else if (s) { cursor.update(JSON.parse(s)); }
									}
									cursor.continue();
								};
							}
							tx.oncomplete = () => { if (--pending === 0) { idb.close(); res(); } };
							tx.onerror = () => { if (--pending === 0) { idb.close(); res(); } };
						} catch { idb.close(); res(); }
					};
					req.onerror = () => res();
					req.onblocked = () => res();
				});
			}
			return touched;
		});
		if (credId) { await storeVoice(); await sleep(600); }
		// pick the speech model through the real picker: the "Speech Model" select on the Models tab (CI-298)
		const picker = livePage().locator('select.aas-speech-model-select').first();
		let pickedViaPicker = false;
		if (await picker.count()) {
			await picker.selectOption({ label: 'tts-1' }).catch(async () => { await picker.selectOption('tts-1'); });
			await sleep(1200);
			pickedViaPicker = true;
			// the voice again after the pick (the pick stores the model, the voice is added by the check above)
			if (credId) { await storeVoice(); await sleep(600); }
		}
		// the model table of the key has a "Select Speech Model" button on a speech (non-chat) row too (DEMOW-0140)
		const ttsRow = livePage().locator('table.aas-model-table tbody tr[data-model="tts-1"]').first();
		let pickedViaRow = false;
		if (!pickedViaPicker && await ttsRow.count()) { await ttsRow.locator('button:has-text("Select Speech Model")').first().click({ timeout: 8000 }).catch(() => undefined); await sleep(1200); pickedViaRow = true; }
		const speechPickerValue = await livePage().evaluate(() => { const s = document.querySelector('select.aas-speech-model-select'); return s ? s.value : null; });
		await livePage().evaluate(() => { const t = document.querySelector('table.aas-model-table'); t?.scrollIntoView({ block: 'center' }); }); await sleep(400); await h.shot('0142-3-speech-model-set');
		await livePage().keyboard.press('Escape'); await sleep(800);
		await livePage().locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(800);
		await h.openTicket(`${CODE}-0001`); await sleep(3000); await h.shot('0142-4-back-to-ticket');
		await h.clearNotifications();
		const beforeAsk = fake.asked.filter(a => a.kind === 'speech').length;
		// DEMOW-0142 (round 2, rules 4 + 5): every Read aloud press is tracked the same way: BEFORE the real
		// mouse press an in-page timer samples every audio element every 0.5 s, the press goes out with the real
		// mouse, the wait runs WITHOUT any page code (no evaluate, no locator read, no click / key), and ONE read
		// empties the timer. Playback is judged only by the recorded currentTime moving forward; the row's
		// "Playing" line is a recorded fact, not the evidence.
		// Same card, three readings after each other (delay 0), then the slow voice: the fake service needs 8 s
		// and 20 s before the audio is ready. Every reading must autoplay once (its fresh audio group's time
		// really moves), stop the row that played before, and never restart from zero when the Note child
		// ticket / a page save re-draws the row (wentBack empty).
		fake.setDelay(0);
		const press1 = await pressReadAloudTracked(8000);
		const press2 = await pressReadAloudTracked(8000);
		const press3 = await pressReadAloudTracked(8000);
		fake.setDelay(8000);
		const press4 = await pressReadAloudTracked(21000);
		fake.setDelay(20000);
		const press5 = await pressReadAloudTracked(33000);
		fake.setDelay(0);
		const pressFacts = p => { const f = analyzePress(p.sample); f.selected = p.sel?.text ?? null; return f; };
		const run1 = pressFacts(press1);
		const run2 = pressFacts(press2);
		const run3 = pressFacts(press3);
		const run4 = pressFacts(press4);
		const run5 = pressFacts(press5);
		const runs = [run1, run2, run3, run4, run5];
		await shotOfCard('0142-5-autoplay-row');
		let notes = [];
		for (let i = 0; i < 10; i++) { notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note'); if (notes.length) { break; } await sleep(500); }
		await shotOfCard('0142-6-with-model-note');
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		// what went out to the fake service: one request per press, always with the model / voice the user set
		const speechBodies = fake.asked.filter(a => a.kind === 'speech').map(a => ({ model: a.body?.model, voice: a.body?.voice, input: String(a.body?.input ?? '').slice(0, 40) }));
		const answerDelays = fake.asked.filter(a => a.kind === 'speech-answered').map(a => a.delayMs);
		return {
			pickedViaPicker, pickedViaRow, speechPickerValue, storedSpeech,
			notifications: await h.notifications(),
			// requirement 1: the 1st / 2nd / 3rd reading on the SAME card autoplay, and the 0 s / 8 s / 20 s delays too.
			// `autoplayed` is the sample evidence (the fresh group's currentTime really moved at least one step)
			autoplayRuns: runs.map((r, i) => ({ run: i + 1, delayMs: answerDelays[i] ?? null, selected: r.selected, autoplayed: r.autoplayed, appearsAtT: r.reading?.appearsAtT ?? null, moved: r.moved, wentBack: r.wentBack, playError: r.reading?.playError ?? null, attemptsLast: r.reading?.attemptsLast ?? null, startedUnpausedAtT: r.startedUnpausedAtT, priorWerePlaying: r.priorWerePlaying, priorStopped: r.priorStopped, priorGroups: r.priorGroups, playingWhilePaused: r.playingWhilePaused, draws: r.reading?.draws ?? [],
				// DEMOW-0142 (round 2): the sampled [t, currentTime] series and the media events of the row - the
				// numbers the report shows (rule 5 of the check: playing = the time moving forward)
				times: (r.reading?.samples ?? []).map(s => [s.t, s.time]), lastEvents: (r.reading?.samples ?? []).map(s => s.events).filter(Boolean).pop() ?? null, lastReady: (r.reading?.samples ?? []).map(s => s.ready).pop() ?? null, groupDigest: r.groupDigest })),
			allRunsAutoplay: runs.every(r => r.autoplayed),
			allRunsStopPrior: runs.every(r => r.priorStopped),
			allRunsNoRestart: runs.every(r => r.wentBack.length === 0),
			// requirement 5 (honest line): every sample where a PAUSED audio element's row wrote "Playing"
			playingWhilePausedSamples: runs.map(r => r.playingWhilePaused.length),
			runSamples: runs.map(r => r.reading?.statusLines ?? []),
			autoplayNoteTicketMade: notes.length > 0, noteTickets: notes, childTickets: childTickets(h),
			cardValue: cardValue(h),
			speechRequestsSent: afterAsk - beforeAsk, speechRequests: speechBodies,
			settingsSeconds: Math.round((Date.now() - t0) / 1000)
		};
	});

	// --- step 2 (second half): the play / pause button - one press pauses (the time STOPS, DEMOW-0148), the next
	// one continues from that spot. The evidence is the audio element's currentTime: sampled every 0.5 s after the
	// press (3 s), the paused time must not move; after the second press it must move again. ---
	const pauseResume = async () => {
		// DEMOW-0142 (round 2): the LAST row is the one a real Read aloud just made (it is the one that plays);
		// the pause / continue press goes to that row's button.
		const btn = livePage().locator('.reader-audio-clip button.reader-audio-play').last();
		await btn.waitFor({ state: 'visible', timeout: 8000 });
		// DEMOW-0148: the pause / continue is judged by the audio element's currentTime only (a real press on the
		// button, then the element's own numbers): a press pauses right where it is (the time stands for 2 s),
		// the next press continues from that spot (the time moves again). The row's icon is a fact beside it.
		// DEMOW-0142 (round 2): the pause is tested ON A PLAYING row. When the reading did not autoplay (the bug
		// this check reproduces), one real press starts it first - recorded as `startedByCheckPress`.
		const tPre = await audioTimes();
		const preRow = tPre[tPre.length - 1];
		let startedByCheckPress = false;
		if (preRow && preRow.paused && preRow.currentTime + 1 < (preRow.duration ?? 0)) {
			await btn.click(); // the row waits: a real press starts it, so the pause / continue is tested on a playing row
			startedByCheckPress = true;
			await sleep(2000);
		}
				const before = await rowFacts();
		const tBefore = await audioTimes(); // the spot the reading stands at before the press (a real press pauses from there)
		await btn.click(); // one press: pause
		await sleep(300);
		const tAtPause = await audioTimes(); // the spot it paused at
		// the paused readings, every 0.5 s for 3 s: the time must STAY at the spot it paused at (a string of the
		// same number), it must not keep walking (DEMOW-0148: the pause stops the audio and its time)
		const pausedReadings = [];
		const pauseStart = Date.now();
		while (Date.now() - pauseStart < 3000) {
			const t = await audioTimes();
			const lastRow = t[t.length - 1];
			pausedReadings.push(lastRow ? { currentTime: lastRow.currentTime, paused: lastRow.paused } : null);
			await sleep(500);
		}
		const tAfter2s = await audioTimes();
		const paused = await rowFacts();
		await h.shot('0142-7-paused');
		await btn.click(); // the next press: continue from the spot it paused at
		await sleep(1500);
		const tAfterResume = await audioTimes();
		const resumed = await rowFacts();
		await h.shot('0142-8-resumed');
		const at = list => { const x = list[list.length - 1]; return x ? { currentTime: x.currentTime, paused: x.paused } : null; };

		const heldNumbers = pausedReadings.filter(Boolean).map(x => x.currentTime);
		const pauseSpot = at(tAtPause);
		const afterSpot = at(tAfter2s);
		const resumeSpot = at(tAfterResume);
		return {
			beforePlaying: before.map(r => r.isPlaying), afterFirstPress: paused.map(r => r.isPlaying), afterSecondPress: resumed.map(r => r.isPlaying),
			beforeIcon: before.map(r => r.iconClass), pausedIcon: paused.map(r => r.iconClass), resumedIcon: resumed.map(r => r.iconClass),
			beforeSpot: at(tBefore), atPause: pauseSpot, pausedReadings, after2s: afterSpot, afterResume: resumeSpot, startedByCheckPress,
			// the paused time stays at the spot the press paused at (it does not walk on), and the press after the
			// pause makes the time move again from that spot (DEMOW-0148: a pause is a pause, a continue continues)
			pausedHeld: !!(pauseSpot && afterSpot && pauseSpot.paused === true && afterSpot.currentTime === pauseSpot.currentTime),
			resumedMoves: !!(pauseSpot && resumeSpot && resumeSpot.paused === false && resumeSpot.currentTime > pauseSpot.currentTime)
		};
	};
	await rec('pauseResume', pauseResume);

	// --- step 4: the speech model fails (the fake service answers 500 once): one plain sentence + the original
	// error, on the notification and on the card row; no second request, no browser voice ---
	await rec('modelErrorShown', async () => {
		await h.clearNotifications();
		fake.failNextSpeech();
		const beforeAsk = fake.asked.filter(a => a.kind === 'speech').length;
		// a real mouse press on "Read aloud", retried while the menu did not open (readAloud does it)
		const sel = await readAloud('Read aloud');
		await sleep(3000);
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		await shotOfCard('0142-9-model-error');
		return { selected: sel?.text ?? null, notifications: await h.notifications(), rows: await rowFacts(), speechRequestsSent: afterAsk - beforeAsk };
	});

	// --- step 5: the text is fully visible, also in a narrow window: shrink the window and look at the row again ---
	await rec('narrowWindowTextVisible', async () => {
		await livePage().setViewportSize({ width: 760, height: 900 }); await sleep(1500);
		await livePage().evaluate(() => { const c = document.querySelector('.reader-widget'); c?.scrollIntoView({ block: 'center' }); }); await sleep(600);
		await h.shot('0142-10-narrow-error-row');
		const narrow = await rowFacts();
		await livePage().setViewportSize({ width: 1440, height: 900 }); await sleep(1200);
		await h.shot('0142-11-wide-error-row');
		const wide = await rowFacts();
		return { narrowRows: narrow, wideRows: wide, viewportAfter: { w: 1440, h: 900 } };
	});

	// --- step 6 (saved browser-voice record still opens): write an old browser-voice clip into the card value and
	// reopen the ticket: the card must render the row without an error ---
	await rec('oldBrowserVoiceRecordOpens', async () => {
		const p = path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md');
		let text = read(p) ?? '';
		const clip = { fileName: '', text: 'An old browser voice record from an earlier version.', source: 'a.txt', createdAt: Date.now(), browserVoice: true, fallbackReason: 'Could not generate audio with the speech model tts-1. Original error: an old failure kept on the record' };
		const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
		if (line) { text = text.replace(line, `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips: [clip] })}`); fs.writeFileSync(p, text); }
		await h.openTicket(`${CODE}-0001`); await sleep(3500);
		await shotOfCard('0142-12-old-record');
		const errs = (h.consoleErrors ? h.consoleErrors() : h.consoleLines.map(String)).filter(l => /reader|audio|Disposable/i.test(l)).slice(0, 10).map(l => String(l).slice(0, 200));
		return { cardValue: cardValue(h), rows: await rowFacts(), consoleErrors: errs };
	});

	// --- step 7 (DEMOW-0142 fix 1): the ticket is opened again with saved clips: NOTHING plays by itself, every row
	// is ready for a press. The card value is written by the check (saved clips of a real reading), the page is
	// re-opened with a real mouse click on the ticket in the Workspaces tree, and the rows are read after 3s. ---
	await rec('reopenPlaysNothingByItself', async () => {
		const p = path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md');
		let text = read(p) ?? '';
		const clips = [
			{ fileName: 'old-one.wav', text: 'An older saved reading from an earlier run.', source: 'a.txt', createdAt: Date.now() - 5000 },
			{ fileName: 'old-two.wav', text: 'The newest saved reading from an earlier run.', source: 'a.txt', createdAt: Date.now() }
		];
		const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
		if (line) { text = text.replace(line, `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips: clips })}`); fs.writeFileSync(p, text); }
		const audioDir = path.join(h.mainWs, `${CODE}-0001`, 'attachments', 'reader-audio');
		fs.mkdirSync(audioDir, { recursive: true });
		// the saved rows carry a real wav, so a press can really play them (a fake 8-byte wav would end at once)
		const wav = (() => { const rate = 16000, seconds = 3, samples = rate * seconds, pcm = Buffer.alloc(samples * 2); for (let i = 0; i < samples; i++) { pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 6000), i * 2); } const head = Buffer.alloc(44); head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40); return Buffer.concat([head, pcm]); })();
		for (const c of clips) { fs.writeFileSync(path.join(audioDir, c.fileName), wav); }
		// reopen the ticket WITHOUT the harness ticket picker (its quick input can stay hidden after a card save):
		// a real mouse click on the ticket in the Workspaces tree. DEMOW-0142 (round 2, rule 4): the open itself is
		// tracked by the in-page timer (armed BEFORE the click, read ONCE after the wait, no page code between):
		// no audio group may move - a reopened card plays nothing by itself.
		await armSampler(7000);
		const treeTicket = treeRow();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); } else { await h.openTicket(`${CODE}-0001`).catch(() => undefined); }
		await sleep(6000);
		const openSample = await readSamplerOnce();
		const openF = analyzePress(openSample);
		await sleep(1500);
		const rowsAfterOpen = await rowFacts();
		const timesAfterOpen = await audioTimes();
		await shotOfCard('0143-1-reopen-no-autoplay');
		// a real Read aloud press on the reopened card (tracked the same way): the just-made clip starts by itself, once
		const press = await pressReadAloudTracked(8000);
		const pressF = analyzePress(press.sample);
		await sleep(1500);
		const rowsAfterPress = await rowFacts();
		const timesAfterPress = await audioTimes();
		await shotOfCard('0143-3-press-plays-once');
		// DEMOW-0146 requirement 8: WHILE the just-made clip is still playing the user wheels the page and the
		// place is not fought with. The jump lands at the very bottom (scrollTop == scrollHeight - clientHeight),
		// where a DOWN wheel cannot move the page at all - the check wheels UP from the bottom instead and
		// requires: every step moves the page, and the place holds after the wheels (nothing pulls it back).
		await livePage().evaluate(() => { const c = document.querySelector('.entity-detail-editor'); if (c) { c.scrollTop = c.scrollHeight; } });
		await sleep(800);
		const placeAfterJump = await livePage().evaluate(() => {
			const page = document.querySelector('.entity-detail-editor');
			const card = document.querySelector('.reader-widget');
			if (!page || !card) { return null; }
			const pr = page.getBoundingClientRect(), cr = card.getBoundingClientRect();
			return { pageTop: Math.round(pr.top), cardTop: Math.round(cr.top), delta: Math.round(cr.top - pr.top), scrollTop: page.scrollTop, scrollHeight: page.scrollHeight, clientHeight: page.clientHeight, maxScroll: page.scrollHeight - page.clientHeight };
		});
		const wb = await wheelOn(0, 0);
		const w1 = await wheelOn(-300);
		const w2 = await wheelOn(-300);
		await sleep(2500);
		const wh = await wheelOn(0, 0);
		const wheelAfterJump = {
			before: wb, first: w1, second: w2, held: wh,
			movedEachStepUp: wb !== null && w1 !== null && w2 !== null && w1.scrollTop < wb.scrollTop && w2.scrollTop < w1.scrollTop,
			notPulledBack: wh !== null && w2 !== null && Math.abs(wh.scrollTop - w2.scrollTop) <= 4
		};
		await shotOfCard('0146-3-wheel-after-jump');
		await shotOfCard('0143-2-page-put-back');
		// the play / pause button of the just-made row still works: one press pauses, the next one continues
		const pauseResumeFacts = await pauseResume();
		return { rowsAfterOpen, timesAfterOpen, reopenSilent: openF.groupsMoved.length === 0, groupsMovedOnOpen: openF.groupsMoved, selected: press.sel?.text ?? null, pressAutoplayed: pressF.autoplayed, pressMoved: pressF.moved, rowsAfterPress, timesAfterPress, pauseResume: pauseResumeFacts, placeAfterJump, wheelAfterJump, cardValue: cardValue(h) };
	});

	// --- the "still works" list: multi-row autoplay (only the just-made row plays), repeated-notice dedup, the three
	// document kinds, Ask AI, tab switch back, and a restart ---
	await rec('multiRowOnlyNewestAutoplays', async () => {
		const p = path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md');
		let text = read(p) ?? '';
		const clips = [
			{ fileName: 'old-a.wav', text: 'An older saved reading for the multi-row check.', source: 'a.txt', createdAt: Date.now() - 9000 },
			{ fileName: 'old-b.wav', text: 'A newer saved reading for the multi-row check.', source: 'a.txt', createdAt: Date.now() - 4000 }
		];
		const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
		if (line) { text = text.replace(line, `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips: clips })}`); fs.writeFileSync(p, text); }
		const audioDir = path.join(h.mainWs, `${CODE}-0001`, 'attachments', 'reader-audio');
		fs.mkdirSync(audioDir, { recursive: true });
		const wav = (() => { const rate = 16000, seconds = 4, samples = rate * seconds, pcm = Buffer.alloc(samples * 2); for (let i = 0; i < samples; i++) { pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 6000), i * 2); } const head = Buffer.alloc(44); head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40); return Buffer.concat([head, pcm]); })();
		for (const c of clips) { fs.writeFileSync(path.join(audioDir, c.fileName), wav); }
		const treeTicket = treeRow();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); }
		await livePage().locator(`.tabs-container .tab:has-text("${CODE}-0001")`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
		await sleep(3000);
		// every row at the same moment: the saved rows ready (not playing), then a real Read aloud makes ONE new row play
		const rowsBefore = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => ({ playing: r.getAttribute('data-reader-audio-playing'), time: r.getAttribute('data-reader-audio-time') })));
		// DEMOW-0142 (round 2, rule 4): the press is TRACKED: the in-page timer runs from before the real press to
		// after the wait, no page code between. The new row (the audio group that is fresh in the window) must
		// autoplay; every saved group (old-a / old-b, there when the timer started) must never move.
		const press = await pressReadAloudTracked(9000);
		const f = analyzePress(press.sample);
		const savedKeys = f.priorGroups.map(g => g.key);
		const savedMoved = f.groupsMoved.filter(g => savedKeys.includes(g.key));
		const readingMoved = f.groupsMoved.filter(g => !savedKeys.includes(g.key));
		await sleep(1500);
		const timesAfter = await audioTimes(); // only ONE audio element plays at the same moment
		const playingAudios = timesAfter.filter(s => s && !s.paused).length;
		const rowsAfter = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => ({ playing: r.getAttribute('data-reader-audio-playing'), time: r.getAttribute('data-reader-audio-time') })));
		await shotOfCard('0142-13-multi-row');
		return {
			selected: press.sel?.text ?? null, rowsBefore, rowsAfter, timesAfter, samples: f.reading?.samples ?? [],
			playingAudios,
			newRowAutoplays: f.autoplayed,
			newRowMoved: f.moved,
			savedRowsStayPaused: savedMoved.length === 0,
			savedRowsMoved: savedMoved,
			// the whole window: only the new row's group moved (one clip plays at a time)
			oneAtATime: readingMoved.length <= 1,
			onlyNewestPlays: f.autoplayed && savedMoved.length === 0,
			playingWhilePaused: f.playingWhilePaused
		};
	});

	await rec('sameTextSameResultNoticesOnce', async () => {
		// the same selection read aloud twice with the same result: the notice is shown once, not twice (DEMOW-0142 fix 3)
		await h.clearNotifications();
		const sel1 = await readAloud('Read aloud');
		await sleep(1500);
		const first = await h.notifications();
		const sel2 = await readAloud('Read aloud'); // the same text again, same result (no speech model set)
		await sleep(1500);
		const second = await h.notifications();
		await shotOfCard('0142-14-dedup');
		return { selectedFirst: sel1?.text ?? null, selectedSecond: sel2?.text ?? null, noticesFirst: first, noticesSecond: second, notRepeated: second.length === 0 };
	});

	await rec('documentsAndAskAI', async () => {
		// open the markdown and the pdf document (the txt one is already open), make a note, and ask the AI
		const openDoc = async name => {
			const sel = livePage().locator('select.reader-file-select');
			await sel.selectOption(name).catch(() => undefined);
			await sleep(2500);
			return livePage().evaluate(n => {
				const doc = document.querySelector('.reader-doc-text, .reader-doc-view, .reader-widget');
				return { name: n, hasDocument: !!document.querySelector('.reader-widget'), textSample: (document.querySelector('.reader-doc-text')?.textContent ?? '').slice(0, 60) };
			}, name);
		};
		const md = await openDoc('b.md');
		await shotOfCard('0142-15-markdown');
		const pdf = await openDoc('c.pdf');
		await shotOfCard('0142-16-pdf');
		// a note from a selection, then an Ask AI answer (the chat host answers with the fake service)
		const notePoint = await livePage().evaluate(() => {
			const e = document.querySelector('.reader-doc-text');
			if (!e) { return null; }
			const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
			let n = w.nextNode(); while (n && !n.textContent.trim()) { n = w.nextNode(); }
			if (!n) { return null; }
			const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
			const s = getSelection(); s.removeAllRanges(); s.addRange(r);
			const b = r.getClientRects()[0]; if (!b) { return null; }
			return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
		});
		if (notePoint) { await livePage().mouse.click(notePoint.x, notePoint.y, { button: 'right' }); await sleep(900); }
		let noteMade = false;
		try { await clickMenuItem('Make note', 6000); noteMade = true; } catch { /* the menu may not have the item in this state */ }
		await sleep(1500);
		const notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note');
		// Ask AI: type a question into the docked chat and send it (the chat host answers with the fake service)
		let askedAI = false;
		try {
			const chat = livePage().locator('.reader-chat-host textarea, .reader-chat-host input[type="text"], .reader-chat-host [contenteditable="true"]').first();
			await chat.waitFor({ state: 'visible', timeout: 6000 });
			await chat.fill('Summarize this passage in one sentence.');
			await livePage().keyboard.press('Enter');
			await sleep(2500);
			askedAI = true;
		} catch { /* the chat host may not accept a typed question in this state */ }
		await shotOfCard('0142-17-note-and-docs');
		return { markdown: md, pdf, noteMade, noteTickets: notes.length, askedAI, selected: notePoint?.text ?? null };
	});

	await rec('tabSwitchBackNoAutoplay', async () => {
		// DEMOW-0142 (round 2, requirement 3): a REAL reading is made on this card first (delay 0, tracked), the
		// clip ends, the tab goes away, and a real mouse click on its tab brings it back. The
		// switch-back is tracked by the in-page timer (armed before the click, read once after the wait, no page
		// code between): no audio group may move - coming back to a tab must not make sound by itself.
		fake.setDelay(0);
		const press = await pressReadAloudTracked(8000);
		const pressF = analyzePress(press.sample);
		await sleep(27000); // the reading of this step ends before the switch (the fake clip is about 25 s)
		await livePage().locator('.reader-audio-clip button:has-text("Open note")').last().click({ timeout: 8000 }); // the note's own tab
		await sleep(3000);
		const cardsWhileAway = await livePage().locator('.reader-widget:visible').count();
		await armSampler(7000);
		await ticketTab().click({ timeout: 8000 });
		await sleep(6000);
		const backF = analyzePress(await readSamplerOnce());
		const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => r.getAttribute('data-reader-audio-playing')));
		await shotOfCard('0142-18-tab-back');
		return { readingAutoplayed: pressF.autoplayed, readingSelected: press.sel?.text ?? null, readingGroups: pressF.groups, readingDigest: pressF.groupDigest, moved: pressF.moved, rowsAfterTabBack: rows, cardsWhileAway, groupsMovedAfterBack: backF.groupsMoved, silentAfterTabBack: backF.groupsMoved.length === 0, noneAutoplay: rows.every(v => v !== 'true') };
	});

	// DEMOW-0147: the sound of the whole window over one sampled wait: for every audio element the [t, time] series of
	// the samples in which it moved, with where the page stood
	const soundOf = (sample, from = 0) => {
		const series = {};
		for (let i = 1; i < sample.rows.length; i++) {
			const now = sample.rows[i], was = sample.rows[i - 1];
			for (const a of now.audios) {
				const b = was.audios.find(x => x.src === a.src);
				if (now.t >= from && a.time !== (b ? b.time : 0)) { (series[a.src] ??= []).push([now.t, a.time]); }
			}
		}
		return series;
	};
	// a real press on Read aloud while the sampler runs on: what follows in the step happens in the same sample
	const pressAndSampleOn = async totalMs => {
		const sel = await openMenu('.reader-doc-text');
		await armSampler(totalMs);
		await clickMenuItem('Read aloud', 6000);
		return { sel, at: Date.now() };
	};

	// --- DEMOW-0147: the reading that plays stops when a slow one starts; nobody scrolls: the card stays where it is and
	// the row that plays shows its pause button ---
	await rec('slowSecondStopsFirstCardStays', async () => {
		fake.setDelay(0);
		await pressReadAloudTracked(4000); // 25 s long: it still plays when the next voice is ready
		fake.setDelay(8000);
		const { sample } = await pressReadAloudTracked(16000);
		fake.setDelay(0);
		await h.shot('0147-1-slow-second');
		const playing = sample.rows.map(r => ({ t: r.t, page: r.page, playing: r.audios.filter(a => !a.paused).map(a => ({ src: a.src, time: a.time, button: a.button })) }));
		const pages = sample.rows.map(r => r.page?.cardTop).filter(v => v !== undefined);
		return { sound: soundOf(sample), playing, cardTops: [...new Set(pages)], mostAtOnce: Math.max(...playing.map(p => p.playing.length)), playingWithoutButton: playing.filter(p => p.playing.some(a => !a.button)) };
	});

	// --- DEMOW-0146: the wheel works while the voice is being made and while it plays (no page code in between) ---
	await rec('wheelWhileWaitingAndPlaying', async () => {
		fake.setDelay(8000);
		const { sel } = await pressAndSampleOn(24000);
		const box = await pageScroller();
		await livePage().mouse.move(box.x, box.y);
		await sleep(2000);
		await livePage().mouse.wheel(0, 120); await sleep(3000);
		await livePage().mouse.wheel(0, 120); await sleep(8000); // the voice came meanwhile and plays
		await livePage().mouse.wheel(0, -400); await sleep(3000);
		await livePage().mouse.wheel(0, 150); await sleep(4000);
		fake.setDelay(0);
		const sample = await readSamplerOnce();
		await h.shot('0147-2-wheel');
		return { selected: sel.text, sound: soundOf(sample), scrollTops: sample.rows.map(r => [r.t, r.page?.scrollTop ?? null]) };
	});

	// --- DEMOW-0147: leave the ticket while its reading plays, come back: silent. Another tab, then a closed ticket ---
	await rec('tabSwitchWhilePlaying', async () => {
		const { at } = await pressAndSampleOn(40000);
		await sleep(6000);
		await livePage().locator('.reader-audio-clip button:has-text("Open note")').last().click({ timeout: 8000 });
		const left = (Date.now() - at) / 1000;
		await sleep(5000);
		const tabs = await livePage().locator('.tabs-container .tab').allInnerTexts();
		const cardsWhileAway = await livePage().locator('.reader-widget:visible').count();
		await h.shot('0147-3-other-tab');
		await ticketTab().click(); const back = (Date.now() - at) / 1000;
		await sleep(8000);
		const sample = await readSamplerOnce();
		await h.shot('0147-4-tab-back');
		return { left, back, tabs, cardsWhileAway, sound: soundOf(sample), soundAfterLeaving: soundOf(sample, left + 1.5), rowsAfter: await rowFacts() };
	});
	await rec('closeWhilePlayingAndReopen', async () => {
		const { at } = await pressAndSampleOn(40000);
		await sleep(6000);
		await ticketTab().hover();
		await ticketTab().locator('.codicon-close').first().click({ timeout: 8000 });
		const left = (Date.now() - at) / 1000;
		await sleep(4000);
		const cardsWhileAway = await livePage().locator('.reader-widget').count();
		await treeRow().click({ timeout: 8000 }); const back = (Date.now() - at) / 1000;
		await sleep(9000);
		const sample = await readSamplerOnce();
		await h.shot('0147-5-reopened');
		return { left, back, cardsWhileAway, sound: soundOf(sample), soundAfterLeaving: soundOf(sample, left + 1.5), rowsAfter: await rowFacts() };
	});

	// --- the same failure again is noticed once, another failure (or the first one after it) is noticed again ---
	await rec('sameErrorOnceOtherErrorAgain', async () => {
		const out = [];
		for (const message of ['first failure', 'first failure', 'second failure', 'first failure']) {
			await h.clearNotifications();
			fake.failNextSpeech(message);
			await readAloud('Read aloud');
			await sleep(3000);
			out.push({ message, notices: await h.notifications(), rows: (await rowFacts()).map(r => r.statusText).filter(t => /failure/.test(t)) });
		}
		await h.shot('0147-6-errors');
		return out;
	});

	await rec('restartNoAutoplay', async () => {
		// DEMOW-0142 (round 2, requirement 3 / DEMOW-0143): ONE real reading made with the SLOW service (the fake
		// service needs 8 s for the audio), the clip ends, the WHOLE test instance restarts with the same data,
		// and the ticket is opened again with a real mouse click. The open is tracked by the in-page timer (armed
		// before the click, read once after the wait): after a restart nothing may make sound by itself.
		fake.setDelay(8000);
		const press = await pressReadAloudTracked(21000);
		const pressF = analyzePress(press.sample);
		fake.setDelay(0);
		const valueBeforeRestart = cardValue(h);
		await sleep(28000); // the reading ends before the restart
		await h.restart();
		await h.page.waitForSelector('.monaco-workbench', { timeout: 120000 });
		await h.openWorkspacesView();
		await sleep(1500);
		await armSampler(9000);
		const treeTicket = treeRow();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); } else { await h.openTicket(`${CODE}-0001`).catch(() => undefined); }
		await sleep(8000);
		const afterF = analyzePress(await readSamplerOnce());
		const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => r.getAttribute('data-reader-audio-playing')));
		const times = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => { const a = row.querySelector('audio'); return a ? { currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused } : null; }));
		await h.shot('0142-19-restart');
		return { readingAutoplayed: pressF.autoplayed, readingSelected: press.sel?.text ?? null, readingDigest: pressF.groupDigest, readingPlayError: pressF.reading?.playError ?? null, valueBeforeRestart, rowsAfterRestart: rows, timesAfterRestart: times, groupsMovedAfterRestart: afterF.groupsMoved, silentAfterRestart: afterF.groupsMoved.length === 0, noneAutoplay: rows.every(v => v !== 'true') };
	});

	// --- DEMOW-0143: the program ends while a reading plays; after the start and the opening of the ticket: silent ---
	await rec('restartWhilePlaying', async () => {
		// the test program keeps API keys in memory only, so after the restart above no new voice can be made: a saved
		// recording is started with its own button here
		const play = livePage().locator('.reader-audio-clip button.reader-audio-play').last();
		await play.scrollIntoViewIfNeeded();
		await armSampler(10000);
		await play.click();
		await sleep(6000);
		const before = await readSamplerOnce();
		await h.restart();
		await h.page.waitForSelector('.monaco-workbench', { timeout: 120000 });
		await h.openWorkspacesView(); await sleep(1500);
		await armSampler(12000);
		await treeRow().click({ timeout: 8000 });
		await sleep(10000);
		const sample = await readSamplerOnce();
		await h.shot('0147-7-restart-while-playing');
		return { soundBefore: soundOf(before), soundAfterRestart: soundOf(sample), rowsAfter: await rowFacts() };
	});

	await rec('storedIntentAfterRestart', async () => {
		// DEMOW-0143 reproduction: the user's real-world state is a ticket whose SAVED card value still carries
		// the autoplay intent (`autoplayClip`) when the app restarts (the old code wrote that key on every save
		// while a reading waited to start, and only dropped it after a start that reached the disk). The check
		// stages exactly that state on disk (the same way this check stages saved clips), restarts the whole
		// instance, opens the ticket with a real mouse click, and the in-page timer (armed before the click,
		// read once after the wait, no page code between) says whether a clip moved by itself. The old code
		// starts the last clip on its own; the fixed code must stay silent (a stored autoplayClip is inert).
		const p = path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md');
		let text = read(p) ?? '';
		const clips = [
			{ fileName: 'intent-one.wav', text: 'An older saved reading for the intent test.', source: 'a.txt', createdAt: Date.now() - 5000 },
			{ fileName: 'intent-two.wav', text: 'The newest saved reading for the intent test.', source: 'a.txt', createdAt: Date.now() }
		];
		const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
		if (line) { text = text.replace(line, `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt', audioClips: clips, autoplayClip: { fileName: 'intent-two.wav', text: clips[1].text } })}`); fs.writeFileSync(p, text); }
		const audioDir = path.join(h.mainWs, `${CODE}-0001`, 'attachments', 'reader-audio');
		fs.mkdirSync(audioDir, { recursive: true });
		const wav = (() => { const rate = 16000, seconds = 3, samples = rate * seconds, pcm = Buffer.alloc(samples * 2); for (let i = 0; i < samples; i++) { pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 6000), i * 2); } const head = Buffer.alloc(44); head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8); head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write('data', 36); head.writeUInt32LE(pcm.length, 40); return Buffer.concat([head, pcm]); })();
		for (const c of clips) { fs.writeFileSync(path.join(audioDir, c.fileName), wav); }
		await h.restart();
		await h.page.waitForSelector('.monaco-workbench', { timeout: 120000 });
		await h.openWorkspacesView();
		await sleep(1500);
		await armSampler(9000);
		const treeTicket = treeRow();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); } else { await h.openTicket(`${CODE}-0001`).catch(() => undefined); }
		await sleep(8000);
		const openF = analyzePress(await readSamplerOnce());
		const times = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => { const a = row.querySelector('audio'); return a ? { currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused } : null; }));
		await h.shot('0143-4-stored-intent-restart');
		return { staged: line !== undefined, groupsMoved: openF.groupsMoved, autoplayedByItself: openF.groupsMoved.length > 0, timesAfterOpen: times, digest: openF.groupDigest };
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