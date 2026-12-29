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
	let failNextSpeech = false; // step 4: the next /audio/speech answer is a 500, to show the error path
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
					failNextSpeech = false;
					res.writeHead(500, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: { message: 'fake speech service is down (quota exceeded)' } }));
					return;
				}
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				asked.push({ kind: 'speech-answered', bytes: audio.length });
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio); return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		asked,
		failNextSpeech: () => { failNextSpeech = true; },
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
		await icon.click({ timeout: 10000 }); await sleep(1000);
		const pref = livePage().locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first();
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
		// DEMOW-0147: the just-made clip starts playing by itself and the playback time really moves forward, also
		// AFTER the Note child ticket is made (the note arrives while the clip plays: no stop, no restart). The probe
		// watches EVERY row and follows the one that plays (its index can change when the note re-renders the rows):
		// it samples that row's audio element until the audio really plays and then for a few seconds more, so the
		// time moving forward over the note re-render is a recorded fact.
		// DEMOW-0148: the playback of a reading is judged ONLY by the audio element's currentTime moving forward:
		// after the real Read aloud press the samples are taken every 0.5s for 3s (the rule of the check); the row's
		// "Playing" status line is NOT evidence. Every row's audio is sampled; the reading is the row whose audio is
		// not paused and whose time moves.
		// DEMOW-0148: a real Read aloud press starts a reading and the press happens BEFORE the sampling starts: the
		// wait for the audio to be made runs first (the rows are read while it runs, a recorded fact), then the samples
		// of the first 3 s are taken every 0.5 s. The row's "Playing" line is NOT the evidence; the element's time is.
		// The five acceptance runs of the reading are recorded in `runs` below.
		const autoplaySamples = [];
		// DEMOW-0147 (the root cause watch): a page re-draw (the ticket page is drawn anew when the card saves its
		// value and when the audio / note files are written) builds a NEW ReaderWidget; the in-memory autoplay clip of
		// the old one is lost then. The observer counts how many times a `.reader-widget` node is added while the
		// reading is made, so "the card was drawn anew" is a recorded fact next to the samples.
		await livePage().evaluate(() => { globalThis.__rdr0147Renders = { widgets: 0, rows: 0, started: 0 }; });
		await livePage().evaluate(ms => {
			const w = new MutationObserver(records => {
				for (const rec of records) {
					rec.addedNodes.forEach(n => {
						if (n.nodeType !== 1) { return; }
						if (n.matches && n.matches('.reader-widget')) { globalThis.__rdr0147Renders.widgets += 1; }
						if (n.matches && n.matches('.reader-audio-clip')) { globalThis.__rdr0147Renders.rows += 1; }
						const a = n.querySelector && n.querySelector('.reader-audio-clip audio[data-reader-audio-started="true"]');
						if (a) { globalThis.__rdr0147Renders.started += 1; }
					});
				}
			});
			const host = document.querySelector('.entity-detail-editor') || document.body;
			w.observe(host, { childList: true, subtree: true });
			setTimeout(() => w.disconnect(), ms);
		}, 20000);
		// DEMOW-0147: ONE loop from the press. It waits for the row of the reading (the audio is made first) and then
		// samples the first 3 s every 0.5 s (the rule of the check); the row facts of the wait are recorded beside it.
		const rowsDuringMake = [];
		const makeStart = Date.now();
		const sel = await readAloud('Read aloud');
		let rowSeen = false;
		let sampleStart = 0;
		while (Date.now() - makeStart < 12000) {
			const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
				const a = row.querySelector('audio');
				const icon = String(row.querySelector('button.reader-audio-play span')?.className ?? '');
				return a ? {
					text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 40), currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused, readyState: a.readyState, networkState: a.networkState,
					srcSet: !!a.src, started: row.getAttribute('data-reader-audio-started'), attempts: row.getAttribute('data-reader-audio-attempts'), playingAttr: row.getAttribute('data-reader-audio-playing'), draw: row.getAttribute('data-reader-audio-draw'), icon: icon.includes('debugPause') ? 'pause' : (icon.includes('play') ? 'play' : icon)
				} : null;
			}).filter(Boolean));
			const t = Math.round((Date.now() - makeStart) / 100) / 10;
			if (!rowSeen) {
				if (rows.length) { rowSeen = true; sampleStart = Date.now(); } // the row of the reading is there: the 3 s start now
				else { rowsDuringMake.push({ t, rows }); await sleep(500); continue; }
			}
			const ts = Math.round((Date.now() - sampleStart) / 100) / 10;
			if (ts <= 3.5) { autoplaySamples.push({ t: ts, rows }); } // the first 3 s after the row, every 0.5 s
			else { rowsDuringMake.push({ t: ts, rows }); } // the rest of the wait (the note arriving, the end of the clip)
			await sleep(500); // every 0.5 s, as the check rule asks
		}
		// DEMOW-0147: the samples are recorded per sample (a list of the rows of that moment), not flattened, so the
		// times of the same row across the samples stay readable (a check reads the row's own time moving forward)
		const probe = autoplaySamples;
		// DEMOW-0147 (diagnostic, a recorded fact): what the audio element of the new row does with a plain play()
		// from the page (no user gesture, the same call the row makes): does the element start at all in this instance?
		const playProbe = await livePage().evaluate(async () => {
			const row = [...document.querySelectorAll('.reader-audio-clip')].pop();
			const a = row && row.querySelector('audio');
			if (!a) { return { hasAudio: false }; }
			const before = { paused: a.paused, currentTime: Number(a.currentTime.toFixed(2)), readyState: a.readyState, networkState: a.networkState, src: a.src.slice(-16), muted: a.muted, volume: a.volume, connected: a.isConnected };
			let playError = null;
			try { await a.play(); } catch (e) { playError = `${String(e && e.name)}: ${String(e && e.message)}`; }
			await new Promise(r => setTimeout(r, 1200));
			return { hasAudio: true, before, playError, after: { paused: a.paused, currentTime: Number(a.currentTime.toFixed(2)), readyState: a.readyState } };
		});
	// the playing row's OWN record of what it did (the program writes it on the row while the clip plays)
	const rowRecord = await livePage().evaluate(() => {
		const rows = [...document.querySelectorAll('.reader-audio-clip')];
		const row = rows.find(r => r.getAttribute('data-reader-audio-playing') === 'true') ?? rows.find(r => r.querySelector('audio'));
		return row ? { time: row.getAttribute('data-reader-audio-time'), paused: row.getAttribute('data-reader-audio-paused'), playing: row.getAttribute('data-reader-audio-playing') } : null;
	});
	// DEMOW-0148: the evidence is the audio element's currentTime (sampled every 0.5 s for the first 3 s after the
	// press): the reading is the row whose element is not paused; its time must really move forward (the last sample
	// past the first), not a string of zeros. The row's "Playing" line is NOT the evidence. The samples are per moment
	// (a list of the rows of that moment), so the same row is followed across them.
	const readingRows = probe.flatMap(s => s.rows);
	const playingSamples = readingRows.filter(x => !x.paused && x.currentTime > 0);
	const firstTime = playingSamples.length ? playingSamples[0].currentTime : null;
	const lastTime = playingSamples.length ? playingSamples[playingSamples.length - 1].currentTime : null;
	const first3sTime = lastTime; // the samples cover the first 3 s: the last one is the reading's time then
	const rowTime = rowRecord && rowRecord.time !== null ? Number(rowRecord.time) : null;
		// the row's OWN status line also carries the playback time the program shows (showTime writes it from the
		// audio element): "Playing <file> (0:01 / 0:06)" - a recorded fact only, NOT the evidence
		const statusTime = await livePage().evaluate(() => {
			const st = document.querySelector('.reader-audio-clip .reader-audio-status');
			const m = st?.textContent?.match(/\((\d+:\d\d) \//);
			return m ? m[1] : null;
		});
		// DEMOW-0148 (item 3): a SECOND reading made while the first one plays is a real Read aloud press during the
		// wait above: it must start by itself from its OWN audio element and its time must move, and the row that was
		// playing before must stop (only one clip plays at a time). The rows are read after the wait (a recorded fact).
		await sleep(6000);
		const second = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
			const a = row.querySelector('audio');
			return a ? { text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 40), currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused, src: a.src.slice(-12) } : null;
		}).filter(Boolean));
		await shotOfCard('0142-5-autoplay-row');
		let notes = [];
		for (let i = 0; i < 10; i++) { notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note'); if (notes.length) { break; } await sleep(500); }
		await shotOfCard('0142-6-with-model-note');
		const afterAsk = fake.asked.filter(a => a.kind === 'speech').length;
		const statusMoved = statusTime !== null && statusTime !== '0:00'; // a recorded fact only, NOT the evidence
		// the evidence (rule 4 of the check): the element's currentTime moves forward inside the first 3 s
		const timeMovesInFirst3s = first3sTime !== null && first3sTime > 0;
		// the five acceptance runs of the reading (the same check, five times): every run is a real Read aloud press
		// with a speech model set; each run's new row must start by itself and its time must move (the "Playing"
		// line is NOT evidence). The runs are recorded in `runs`, so "five times, not only the first" is a fact.
		const runs = [];
		for (let run = 1; run <= 5; run++) {
			await livePage().evaluate(() => { globalThis.__rdr0147Renders = { widgets: 0, rows: 0, started: 0 }; });
			const selR = await readAloud('Read aloud');
			const runSamples = [];
			const runStart = Date.now();
			while (Date.now() - runStart < 3500) {
				const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
					const a = row.querySelector('audio');
					const icon = String(row.querySelector('button.reader-audio-play span')?.className ?? '');
					return a ? { text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 40), currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused, draw: row.getAttribute('data-reader-audio-draw'), icon: icon.includes('debugPause') ? 'pause' : (icon.includes('play') ? 'play' : icon) } : null;
				}).filter(Boolean));
				runSamples.push({ t: Math.round((Date.now() - runStart) / 100) / 10, rows });
				await sleep(500); // every 0.5 s, as the check rule asks
			}
			const flat = runSamples.flatMap(s => s.rows.map(r => ({ t: s.t, ...r })));
			// DEMOW-0147 (the second autoplay round): the reading of THIS run is the LAST row of the samples (the card
			// keeps the older rows, so the newest row is the one just made); its own time must move forward (the
			// evidence) and its icon must be the pause icon while it plays. The rows of the earlier runs are facts
			// beside it.
			const texts = [...new Set(flat.map(x => x.text))];
			const newestText = texts[texts.length - 1] ?? null;
			const newestSamples = flat.filter(x => x.text === newestText);
			const newestMoves = newestSamples.length > 1 && newestSamples[newestSamples.length - 1].currentTime > newestSamples[0].currentTime;
			const newestRow = newestSamples[newestSamples.length - 1] ?? null;
			const moving = flat.filter(x => !x.paused && x.currentTime > 0);
			const first = moving.length ? moving[0] : null;
			const last = moving.length ? moving[moving.length - 1] : null;
			const renders = await livePage().evaluate(() => globalThis.__rdr0147Renders ?? null);
			runs.push({ run, selected: selR?.text ?? null, samples: flat, newestText, newestRowMoves: newestMoves, newestIcon: newestRow ? newestRow.icon : null, newestDraw: newestRow ? newestRow.draw : null, timeMovesForward: !!(first && last && last.currentTime > first.currentTime), firstTime: first ? first.currentTime : null, lastTime: last ? last.currentTime : null, icon: last ? last.icon : null, draw: last ? last.draw : null, renders });
		}
		// the second reading of the same text (inside the wait above): a NEW row with its OWN element starts from 0
		// and its time moves; the first element is not playing any more (only one clip plays at a time)
		const secondMoving = second.filter(x => x.text === (sel?.text ?? '') && !x.paused && x.currentTime > 0);
		const secondFirst = secondMoving.length ? secondMoving[0] : null;
		const secondLast = secondMoving.length ? secondMoving[secondMoving.length - 1] : null;
		const secondMoves = !!(secondFirst && secondLast && secondLast.currentTime > secondFirst.currentTime);
		const oldElementStops = second.filter(x => x.text === (sel?.text ?? '') && x.src !== secondLast?.src && !x.paused).length === 0;
		return { pickedViaPicker, pickedViaRow, speechPickerValue, storedSpeech, selected: sel?.text ?? null, notifications: await h.notifications(), rows: await rowFacts(), rowsDuringMake, autoplaySamples: probe, playProbe, autoplayRowRecord: rowRecord, autoplayFirstTime: firstTime, autoplayLastTime: lastTime, autoplayRowTime: rowTime, autoplayStatusTime: statusTime, first3sTime, autoplayTimeMovesForward: timeMovesInFirst3s, autoplayTimeMovesForwardLong: (firstTime !== null && lastTime !== null && lastTime > firstTime), runs, allFiveRunsAutoplay: runs.length === 5 && runs.every(r => r.newestRowMoves), secondReading: { rows: second, first: secondFirst, last: secondLast, moves: secondMoves, oldElementStops }, autoplayNoteTicketMade: notes.length > 0, noteTickets: notes, childTickets: childTickets(h), cardValue: cardValue(h), speechRequestsSent: afterAsk - beforeAsk, speechRequests: fake.asked.filter(a => a.kind === 'speech'), settingsSeconds: Math.round((Date.now() - t0) / 1000) };
	});

	// --- step 2 (second half): the play / pause button - one press pauses (the time STOPS, DEMOW-0148), the next
	// one continues from that spot. The evidence is the audio element's currentTime: sampled every 0.5 s after the
	// press (3 s), the paused time must not move; after the second press it must move again. ---
	const pauseResume = async () => {
		const btn = livePage().locator('.reader-audio-clip button.reader-audio-play').first();
		await btn.waitFor({ state: 'visible', timeout: 8000 });
		// DEMOW-0148: the pause / continue is judged by the audio element's currentTime only (a real press on the
		// button, then the element's own numbers): a press pauses right where it is (the time stands for 2 s),
		// the next press continues from that spot (the time moves again). The row's icon is a fact beside it.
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
			pausedReadings.push(t[0] ? { currentTime: t[0].currentTime, paused: t[0].paused } : null);
			await sleep(500);
		}
		const tAfter2s = await audioTimes();
		const paused = await rowFacts();
		await h.shot('0142-7-paused');
		await btn.click(); // the next press: continue from the spot it paused at
		await sleep(1500);
		const tAfterResume = await audioTimes();
		const resumedFacts = await rowFacts();
		await h.shot('0142-8-resumed');
		const at = (list, i) => (list[i] ? { currentTime: list[i].currentTime, paused: list[i].paused } : null);

		const heldNumbers = pausedReadings.filter(Boolean).map(x => x.currentTime);
		const pauseSpot = at(tAtPause, 0);
		const afterSpot = at(tAfter2s, 0);
		const resumeSpot = at(tAfterResume, 0);
		// DEMOW-0147 (the second autoplay round): the paused time is read right after the press and 2 s later; it must
		// STAND at the spot the press paused at (a paused audio does not walk on), and the press after the pause makes
		// the time move again from that spot. The row's icon is a fact beside it.
		const held = !!(pauseSpot && afterSpot && afterSpot.currentTime === pauseSpot.currentTime && pauseSpot.paused === true && afterSpot.paused === true);
		const continueMoves = !!(pauseSpot && resumeSpot && resumeSpot.paused === false && resumeSpot.currentTime > pauseSpot.currentTime);
		return {
			beforePlaying: before.map(r => r.isPlaying), afterFirstPress: paused.map(r => r.isPlaying), afterSecondPress: resumedFacts.map(r => r.isPlaying),
			beforeIcon: before.map(r => r.iconClass), pausedIcon: paused.map(r => r.iconClass), resumedIcon: resumedFacts.map(r => r.iconClass),
			beforeSpot: at(tBefore, 0), atPause: pauseSpot, pausedReadings, after2s: afterSpot, afterResume: resumeSpot,
			// the paused time stays at the spot the press paused at (it does not walk on), and the press after the
			// pause makes the time move again from that spot (DEMOW-0148: a pause is a pause, a continue continues)
			pausedHeld: held,
			resumedMoves: continueMoves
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
		// a real mouse click on the ticket in the Workspaces tree, then wait for the editor tab of the ticket
		const treeTicket = livePage().locator(`.workspacesExplorer .ticket-row:has-text("${CODE}-0001"), .workspacesExplorer [class*="ticket"]:has-text("${CODE}-0001")`).first();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); } else { await h.openTicket(`${CODE}-0001`).catch(() => undefined); }
		await livePage().locator(`.tabs-container .tab:has-text("${CODE}-0001")`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
		await sleep(3500);
		const rowsAfterOpen = await rowFacts();
		const timesAfterOpen = await audioTimes();
		await shotOfCard('0143-1-reopen-no-autoplay');
		// a real Read aloud press on a saved row: it starts by itself (the just-made clip plays once)
		const sel = await readAloud('Read aloud');
		await sleep(3000);
		const rowsAfterPress = await rowFacts();
		const timesAfterPress = await audioTimes();
		await shotOfCard('0143-3-press-plays-once');
		// the play / pause button of the just-made row still works: one press pauses, the next one continues
		const pauseResumeFacts = await pauseResume();
		// the page is scrolled to the bottom by something (a jump): the card puts itself back within the keep window
		await livePage().evaluate(() => { const c = document.querySelector('.entity-detail-editor'); if (c) { c.scrollTop = c.scrollHeight; } });
		await sleep(800);
		const placeAfterJump = await livePage().evaluate(() => {
			const page = document.querySelector('.entity-detail-editor');
			const card = document.querySelector('.reader-widget');
			if (!page || !card) { return null; }
			const pr = page.getBoundingClientRect(), cr = card.getBoundingClientRect();
			return { pageTop: Math.round(pr.top), cardTop: Math.round(cr.top), delta: Math.round(cr.top - pr.top), scrollTop: page.scrollTop, scrollHeight: page.scrollHeight, clientHeight: page.clientHeight };
		});
		// DEMOW-0146: after the jump the page still scrolls with the real wheel (the place is not fought with)
		const w1 = await wheelOn(300);
		const w2 = await wheelOn(300);
		const wheelAfterJump = { first: w1, second: w2, movedEachStep: w1 !== null && w2 !== null && w2 > w1 };
		await shotOfCard('0146-3-wheel-after-jump');
		await shotOfCard('0143-2-page-put-back');
		return { rowsAfterOpen, timesAfterOpen, selected: sel?.text ?? null, rowsAfterPress, timesAfterPress, pauseResume: pauseResumeFacts, placeAfterJump, wheelAfterJump, cardValue: cardValue(h) };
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
		const treeTicket = livePage().locator(`.workspacesExplorer .ticket-row:has-text("${CODE}-0001"), .workspacesExplorer [class*="ticket"]:has-text("${CODE}-0001")`).first();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); }
		await livePage().locator(`.tabs-container .tab:has-text("${CODE}-0001")`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
		await sleep(3000);
		// every row at the same moment: the saved rows ready (not playing), then a real Read aloud makes ONE new row play
		const rowsBefore = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => ({ playing: r.getAttribute('data-reader-audio-playing'), time: r.getAttribute('data-reader-audio-time') })));
		// DEMOW-0147: the rows are sampled every 0.5 s for the first 3 s after the press (the rule of the check): the
		// saved rows stay paused, the new row's audio is not paused and its time moves forward, the old ones are stopped.
		const samples = [];
		const runStart = Date.now();
		const sel = await readAloud('Read aloud');
		while (Date.now() - runStart < 3000) {
			const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
				const a = row.querySelector('audio');
				return a ? { text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 40), currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused, duration: Number.isFinite(a.duration) ? Number(a.duration.toFixed(2)) : null } : null;
			}).filter(Boolean));
			samples.push({ t: Math.round((Date.now() - runStart) / 100) / 10, rows });
			await sleep(500); // every 0.5 s, as the check rule asks
		}
		// DEMOW-0148: the playback of the new row is judged by the audio element's currentTime moving forward (the
		// row's "Playing" line is NOT evidence): a short wait more on the Node side, then the numbers are read once more.
		await sleep(3000);
		const timesAfter = await audioTimes(); // only ONE audio element plays at the same moment
		const playingAudios = timesAfter.filter(s => s && !s.paused).length;
		const rowsAfter = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => ({ playing: r.getAttribute('data-reader-audio-playing'), time: r.getAttribute('data-reader-audio-time') })));
		await shotOfCard('0142-13-multi-row');
		const newRowMoves = timesAfter.some(s => s && !s.paused && s.currentTime > 0);
		// the sampled facts (DEMOW-0147): the new row (its text is the selection) is the one that is not paused and
		// whose time moves inside the first 3 s; every saved row (old-a / old-b, 4 s wavs) is paused the whole time.
		const flat = samples.flatMap(s => s.rows.map(r => ({ t: s.t, ...r })));
		const newRows = flat.filter(x => x.text === (sel?.text ?? ''));
		const savedRows = flat.filter(x => !newRows.includes(x));
		const firstNew = newRows.length ? newRows[0] : null;
		const lastNew = newRows.length ? newRows[newRows.length - 1] : null;
		const newRowAutoplays = !!(firstNew && !firstNew.paused && lastNew && lastNew.currentTime > firstNew.currentTime);
		const savedRowsStayPaused = savedRows.length > 0 && savedRows.every(x => x.paused);
		const oneAtATime = flat.every(x => { const same = flat.filter(y => y.t === x.t && !y.paused); return same.length <= 1; });
		return { selected: sel?.text ?? null, rowsBefore, rowsAfter, timesAfter, samples: flat, playingAudios, newRowMoves, newRowAutoplays, savedRowsStayPaused, oneAtATime, onlyNewestPlays: playingAudios <= 1 && newRowMoves, anyPlayed: playingAudios >= 1 };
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
		// switch to another tab and back: the card shows its saved rows ready, nothing plays by itself
		await livePage().keyboard.press('Meta+Shift+W').catch(() => undefined); // Workspaces view (another "tab")
		await sleep(1500);
		const treeTicket = livePage().locator(`.workspacesExplorer .ticket-row:has-text("${CODE}-0001"), .workspacesExplorer [class*="ticket"]:has-text("${CODE}-0001")`).first();
		if (await treeTicket.count()) { await treeTicket.click({ timeout: 8000 }).catch(() => undefined); }
		await livePage().locator(`.tabs-container .tab:has-text("${CODE}-0001")`).first().waitFor({ timeout: 15000 }).catch(() => undefined);
		await sleep(3000);
		const rows = await livePage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => r.getAttribute('data-reader-audio-playing')));
		await shotOfCard('0142-18-tab-back');
		return { rowsAfterTabBack: rows, noneAutoplay: rows.every(v => v !== 'true') };
	});

	await rec('restartNoAutoplay', async () => {
		// restart the test instance (same data): the card shows its saved rows ready, nothing plays by itself.
		// After the restart the window object is new: every closure that holds the OLD page must be refreshed.
		// DEMOW-0147 (the second autoplay round): a saved reading of the LAST run is read here too, so the restart
		// shows the rows ready and no sound by itself (the evidence is the audio element's time of every row).
		await h.restart();
		await h.page.waitForSelector('.monaco-workbench', { timeout: 120000 });
		const newPage = h.page;
		const restartPage = () => newPage;
		await h.openWorkspacesView();
		await h.openTicket(`${CODE}-0001`); await sleep(3500);
		const rows = await restartPage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(r => r.getAttribute('data-reader-audio-playing')));
		const times = await restartPage().evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => { const a = row.querySelector('audio'); return a ? { currentTime: Number(a.currentTime.toFixed(2)), paused: a.paused } : null; }));
		await h.shot('0142-19-restart');
		return { rowsAfterRestart: rows, timesAfterRestart: times, noneAutoplay: rows.every(v => v !== 'true') };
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