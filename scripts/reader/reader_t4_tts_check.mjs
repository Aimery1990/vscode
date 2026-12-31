/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T4 check of the Reader "Read aloud" in the REAL app: real mouse clicks and real keys, no dev hook.
// It opens an isolated test instance on synthetic files (never the user's running AnyAgent), reads a
// selection in the document, clicks Read aloud, then really clicks the play button of the clip row.
// Facts only, it does not judge. It closes its own window.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/reader node scripts/reader/reader_t4_tts_check.mjs [dark|light]
//
// Results (facts.json + screenshots) go to scripts/anyag_autotest/results/reader_review/<theme>-t4/.
//
// Every item is its own step with its own short timeout, so one item failing never hides the rest, and the
// fact it records says what was actually seen (the notification text, the codicon class of the play button,
// the audio's paused / currentTime after the click, the spoken words, the Note child ticket folder with the
// wav files under its attachments/reader-audio/, the card value's audioClips, and the rows after a re-open).
//
// The run happens twice in a row: first with NO model set (the browser voice speaks the text, nothing is
// faked), then with a Default Model set (a wav file is saved and a Note child ticket carries it). Both are
// recorded, because the two paths answer different items of DEMOW-0123 / 0129 / 0131.
import fs from 'node:fs';
import path from 'node:path';
import { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs, accountKeyOf, accountStorageKeyOf } from '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/lib/harness.mjs';

const theme = process.argv.includes('light') ? 'light' : 'dark';
const HARNESS_RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review';
const CODE = process.env.RDR_CODE || 'RDR';
// The results (facts.json and the screenshots) are written into the reader repository by default, so a look
// at the card finds them next to the code; when the harness has its own results directory (the jobs copy)
// they are written there as well, and both copies are kept. .gitignore keeps results/reader_review/ out of
// git, so the repository stays clean while the check output still appears on disk.
const REPO_RESULTS = path.join(path.dirname(new URL(import.meta.url).pathname), '..', '..', 'results', 'reader_review', `${theme}-t4`);
const resultsDir = process.env.RDR_T4_RESULTS || REPO_RESULTS;
fs.mkdirSync(resultsDir, { recursive: true });
fs.mkdirSync(REPO_RESULTS, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-t4-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader TTS', CODE, 'RDR Reader TTS');

// a small sample ticket of its own (nothing of the user's): one txt document and one Reader card
const ticket = (ws, id) => {
	const d = path.join(ws, id, '.agents'), a = path.join(ws, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	const doc = [
		'The quick brown fox jumps over the lazy dog.',
		'A second line of reading text for the Reader card.',
		'One more line to read aloud and to listen to.'
	].join('\n');
	fs.writeFileSync(path.join(a, 'a.txt'), doc);
	fs.writeFileSync(path.join(d, 'ticket.md'), [`# ${id}`, '', '## Overview', '', `- **Workspace ID**: ${CODE}-0000`, `- **Ticket ID**: ${id}`, '- **Ticket Type**: freestyle', '', '### Profile Data', '- **Created By**: User', '- **Owner Account**: autotest', `- **Ticket Code**: ${CODE}`, '', '### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', `  - **Reader 1**: ${JSON.stringify({ fileName: 'a.txt' })}`, '', '- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '- **Parent Path**: .', ''].join('\n'));
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Reader a.txt\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, { id: 'reader_1', label: 'Reader 1', type: 'reader' }], statuses: [{ id: 'todo', label: 'Todo', color: '#818cf8', category: 'Todo' }] }, null, 2));
};
ticket(WS, `${CODE}-0001`);
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }, null, 2));

const facts = {};
// Writes facts.json into both result directories (the repository copy and, when set and different, the
// harness copy), so each place a look happens finds the same facts.
const writeFacts = () => {
	const text = JSON.stringify(facts, null, 2);
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), text);
	if (path.resolve(REPO_RESULTS) !== path.resolve(resultsDir)) {
		fs.writeFileSync(path.join(REPO_RESULTS, 'facts.json'), text);
	}
};
const rec = async (key, fn) => {
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 300)}`; }
	console.log(key, JSON.stringify(facts[key]).slice(0, 400));
	writeFacts();
};

const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return undefined; } };
const listDir = p => { try { return fs.readdirSync(p); } catch { return []; } };

/**
 * A small local speech endpoint for this run only: the OpenAI-compatible `/audio/speech` the Reader uses and the
 * `/models` list the Settings page fetches. No paid API and no real key. It answers `tts-1` with a real, short
 * WAV (a soft tone whose length follows the text, like a spoken line would be), so the card has a real audio file
 * to play. It is started by the check itself and closed when the check ends.
 */
async function startFakeSpeech() {
	const http = await import('node:http');
	const wavOf = text => {
		const rate = 16000, seconds = Math.min(6, Math.max(2, Math.round((text || '').length / 4)));
		const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
		for (let i = 0; i < samples; i++) {
			// a soft tone that fades in and out, so the file is a real audio file and not a click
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
		let raw = '';
		req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models$/.test(req.url)) {
				// a chat model AND a speech model: the Settings page lists the chat models in the Default Model
				// picker (a model whose name says "tts" is filtered out of that picker by isNonChatModelId), while
				// Read aloud asks the speech endpoint. Both are served here, so a key can be picked either way.
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }, { object: 'model', id: 'tts-1' }] }));
				asked.push({ url: req.url, kind: 'models' });
				return;
			}
			if (req.method === 'POST' && /\/(audio\/speech|chat\/completions|completions|responses)$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				if (/\/audio\/speech$/.test(req.url)) {
					const audio = wavOf(String(body.input ?? body.text ?? ''));
					asked.push({ url: req.url, kind: 'speech', bytes: audio.length });
					res.writeHead(200, { 'Content-Type': 'audio/wav' });
					res.end(audio);
					return;
				}
				// a chat answer, so a connection test or a chat in the app also gets something back
				asked.push({ url: req.url, kind: 'chat' });
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ id: 'chatcmpl-1', object: 'chat.completion', model: body.model || 'tts-1', choices: [{ index: 0, message: { role: 'assistant', content: 'OK' }, finish_reason: 'stop' }] }));
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' });
			res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		asked,
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

/** The card value the app stored for the Reader card of `${CODE}-0001` (its audioClips included). */
const cardValue = h => {
	const text = read(path.join(h.mainWs, `${CODE}-0001`, '.agents', 'ticket.md')) ?? '';
	const line = text.split(/\r?\n/).find(l => /\*\*Reader 1\*\*:/.test(l));
	if (!line) { return { found: false }; }
	const raw = line.replace(/^\s*-\s*\*\*Reader 1\*\*:\s*/, '').trim();
	try { return { found: true, value: JSON.parse(raw) }; } catch { return { found: true, raw: raw.slice(0, 400) }; }
};

/** The child tickets of the Reader ticket (the `attachments` folder is not a ticket), each with the audio files
 *  under its own attachments/reader-audio/. */
const childTickets = h => {
	const base = path.join(h.mainWs, `${CODE}-0001`);
	const isTicket = n => n !== 'attachments' && !n.startsWith('.') && fs.statSync(path.join(base, n)).isDirectory();
	return listDir(base).filter(isTicket).map(n => {
		const folder = path.join(base, n);
		const audioDir = path.join(folder, 'attachments', 'reader-audio');
		const readme = read(path.join(folder, '.agents', 'README.md')) ?? read(path.join(folder, '.agents', 'ticket.md')) ?? '';
		return {
			id: n,
			ticketType: (readme.match(/-\s*\*\*Ticket Type\*\*:\s*(\S+)/) || [])[1],
			title: (readme.match(/-\s*\*\*Title\*\*:\s*(.+)$/) || [])[1]?.trim(),
			hasAudioAttachment: fs.existsSync(audioDir),
			audioFiles: listDir(audioDir),
			audioBytes: listDir(audioDir).map(f => { try { return fs.statSync(path.join(audioDir, f)).size; } catch { return 0; } })
		};
	});
};

let h;
try {
	h = await AnyAgentHarness.start({
		name: `rdr-t4-${theme}`, resultsDir, syntheticGlobal: true, workspaces: [WS],
		settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' }
	});
	const page = h.page;

	// The harness writes each screenshot into resultsDir; the same picture is copied into the repository
	// result directory as well (when they differ), so a look at the card finds the shots next to the code.
	const harnessShot = h.shot.bind(h);
	h.shot = async (name, opts) => {
		const f = await harnessShot(name, opts);
		if (path.resolve(REPO_RESULTS) !== path.resolve(resultsDir)) {
			try { fs.copyFileSync(f, path.join(REPO_RESULTS, path.basename(f))); } catch { /* the harness copy stays */ }
		}
		return f;
	};

	// --- small helpers, each with its own short timeout ---
	// a real mouse selection inside an element, then the point of that selection for a right-click.
	// The first TEXT node with real characters is used (a blank text node would give an empty selection).
	const selectIn = sel => page.evaluate(sel => {
		const e = document.querySelector(sel); if (!e) { return null; }
		e.scrollIntoView({ block: 'center' });
		const w = document.createTreeWalker(e, NodeFilter.SHOW_TEXT);
		let n = w.nextNode();
		while (n && !n.textContent.trim()) { n = w.nextNode(); }
		if (!n) { return null; }
		const r = document.createRange(); r.setStart(n, 0); r.setEnd(n, Math.min(32, n.textContent.length));
		const s = getSelection(); s.removeAllRanges(); s.addRange(r);
		const b = r.getClientRects()[0];
		if (!b) { return null; }
		return { x: b.x + 8, y: b.y + b.height / 2, text: s.toString() };
	}, sel);

	// the labels of the menu that is open (a monaco context menu, possibly inside a shadow root)
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});

	// clicks ONE menu item by its exact label, through the menu itself (never a title text elsewhere)
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout: Math.min(timeout, 5000) });
		await loc.click({ timeout: Math.min(timeout, 4000) });
	};

	const openMenu = async sel => { const p = await selectIn(sel); if (!p) { throw new Error(`no text node in ${sel}`); } await page.mouse.click(p.x, p.y, { button: 'right' }); await sleep(900); return p; };

	/** One clip row as it is on screen: the button's codicon class, its title, the words and the status line. */
	const rowFacts = () => page.evaluate(() => [...document.querySelectorAll('.reader-audio-clip')].map(row => {
		const btn = row.querySelector('button.reader-audio-play');
		const icon = btn?.querySelector('span');
		const audio = row.querySelector('audio');
		const iconClass = String(icon?.className ?? '');
		// a row is "playing" either because its audio element runs, or because the browser voice is reading it:
		// that one has no audio file, so its play button turns into the pause icon and the row states it on itself
		const audioPlaying = !!audio && audio.paused === false;
		const voicePlaying = /debugPause/.test(iconClass);
		const statePlaying = row.getAttribute('data-reader-audio-playing') === 'true';
		return {
			hasPlayButton: !!btn,
			iconClass: icon?.className ?? null,
			isCodicon: /^codicon(\s|$)/.test(iconClass),
			buttonTitle: btn?.getAttribute('title') ?? btn?.getAttribute('aria-label') ?? null,
			rowText: row.querySelector('.reader-audio-text')?.textContent?.slice(0, 120) ?? null,
			plays: Number(row.getAttribute('data-reader-audio-plays') ?? 0),
			originText: row.querySelector('.reader-audio-origin')?.textContent ?? null,
			statusText: row.querySelector('.reader-audio-status')?.textContent ?? null,
			audioElements: row.querySelectorAll('audio').length,
			audioPaused: audio ? audio.paused : null,
			audioCurrentTime: audio ? Math.round(audio.currentTime * 100) / 100 : null,
			audioDuration: audio && Number.isFinite(audio.duration) ? Math.round(audio.duration * 100) / 100 : null,
			audioSrcKind: audio?.src ? (audio.src.startsWith('blob:') ? 'blob' : audio.src.slice(0, 40)) : null,
			textHighlighted: (() => { const t = row.querySelector('.reader-audio-text'); return !!t && String(t.style.background || '') !== ''; })(),
			isPlaying: audioPlaying || voicePlaying || statePlaying,
			hasOpenNoteButton: !!row.querySelector('button.reader-audio-note')
		};
	}));

	/**
	 * Takes `during` right after a real click and keeps the liveliest sample of a few samples taken while the
	 * audio runs: the browser voice on a machine without a sound device ends almost at once, so one sample can
	 * miss it, while the wav row keeps playing. The sample that played (or, failing that, the first one) is what
	 * is recorded and what the shot shows, so the fact says what really happened instead of guessing a time.
	 */
	const sampleDuring = async (ms = 2400) => {
		const end = Date.now() + ms;
		let best = null;
		while (Date.now() < end) {
			const r = await waitPlaying(600);
			if (r && r.isPlaying) { return r; }
			if (!best && r) { best = r; }
			if (best && best.plays > 0) { return best; } // this row started its playback: it is the one played
			await sleep(250);
		}
		return best;
	};

	/**
	 * Waits (up to `ms`) until one of the clip rows really plays, polling the DOM and not guessing a fixed time.
	 * The row it returns is the one whose audio is running, because the row that is played is not always the first
	 * one (`playWithModel` plays the last row, the one the model made). When nothing runs within the time the first
	 * row is returned as it is, so the fact still says what the row looks like.
	 */
	const waitPlaying = async (ms = 9000) => {
		const end = Date.now() + ms;
		while (Date.now() < end) {
			const r = await rowFacts();
			const running = r.find(x => x.isPlaying);
			if (running) { return running; }
			await sleep(300);
		}
		return (await rowFacts())[0] ?? null;
	};

	/**
	 * Scrolls the card so its clip rows are on screen, then takes the shot: a screenshot must show the read aloud
	 * row and the words it speaks, not only the document (B4). `last` scrolls the last row into view instead of
	 * the first one, which is what the shots after a second Read aloud need.
	 */
	const shotOfCard = async (name, last = false) => {
		await page.evaluate(last => {
			const rows = [...document.querySelectorAll('.reader-audio-clip')];
			const row = last ? rows.at(-1) : rows[0];
			const card = document.querySelector('.reader-widget');
			(row ?? card)?.scrollIntoView({ block: 'center' });
		}, last);
		await sleep(400);
		return h.shot(name);
	};

	await h.openWorkspacesView();
	await h.openTicket(`${CODE}-0001`); await sleep(2500);

	// --- 1. the card and its clip host, before anything is read aloud ---
	await rec('cardBefore', () => page.evaluate(() => {
		const w = document.querySelector('.reader-widget'); const b = w?.getBoundingClientRect();
		return {
			widget: !!w, height: b ? Math.round(b.height) : null,
			clipRows: document.querySelectorAll('.reader-audio-clip').length,
			fileSelect: document.querySelector('.reader-file-select')?.value ?? null,
			docText: document.querySelector('.reader-doc-text')?.textContent?.slice(0, 120) ?? null
		};
	}));
	await h.shot('t4-1-card');

	// --- 2. no model set: the browser voice reads the text, the row appears, nothing is faked (0131) ---
	await rec('readAloudNoModel', async () => {
		await h.clearNotifications();
		const before = cardValue(h);
		const sel = await openMenu('.reader-doc-text'); await h.shot('t4-2-menu');
		const items = await menuItems();
		await clickMenuItem('Read aloud'); await sleep(2500); await shotOfCard('t4-3-read-aloud');
		return {
			selected: sel?.text ?? null, menuItems: items,
			notifications: await h.notifications(),
			rows: await rowFacts(),
			cardValueBefore: before, cardValueAfter: cardValue(h)
		};
	});

	// --- 3. a real click on the play button of that row: it plays and the words are shown (B4) ---
	await rec('playNoModel', async () => {
		const before = await rowFacts();
		// a REAL mouse click on the play button itself (its centre, found from the DOM of the row)
		const box = await page.locator('.reader-audio-clip button.reader-audio-play').first().boundingBox();
		if (!box) { return { error: 'no play button box' }; }
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		// `during` is taken WHILE the audio runs (waitPlaying polls until paused is false), and only then is the
		// shot taken, so the picture shows a row that really plays and not one that has already stopped
		const during = await sampleDuring();
		await shotOfCard('t4-4-playing');
		// a second real click stops it again (the icon always shows what the next press does)
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2); await sleep(700); await shotOfCard('t4-5-stopped');
		return { before, during, after: (await rowFacts())[0] ?? null, played: !!during && during.plays > 0, clickedAt: { x: Math.round(box.x), y: Math.round(box.y) } };
	});

	// --- 4. a Default Model is set through the real Settings dialog, then Read aloud again (0123 / 0129) ---
	// The local speech endpoint of this very run serves the audio and the model list, so no paid API and no real key.
	const fake = await startFakeSpeech();
	await rec('setDefaultModel', async () => {
		// the credential is added through the real dialog: Account & Security Preferences > AI LLM Providers.
		// The page is drawn asynchronously (it loads the price catalog first), so the controls are waited for
		// instead of being assumed to be there after a fixed sleep.
		await h.runCommand('Account & Security Preferences...'); await sleep(1500);
		const dialog = page.locator('.aas-dialog').first();
		await dialog.waitFor({ state: 'visible', timeout: 15000 });
		await h.shot('t4-6-settings');
		const nav = page.locator('.aas-nav-item[data-tab="Models"]').first();
		await nav.click({ timeout: 8000 }); await sleep(800);
		// the "Configure New API Credential" form (aas-add-credential-form) is what adds a key
		const form = page.locator('.aas-add-credential-form').first();
		await form.waitFor({ state: 'visible', timeout: 15000 }); await h.shot('t4-7-credential-form');
		// the fake endpoint of a Custom / Other Endpoint key (the endpoint field only shows for that provider)
		await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(500);
		const inputs = form.locator('input');
		await inputs.nth(0).fill('RDR TTS test key'); // Credential Custom Title
		await form.locator('input[aria-label="API Key"]').fill('test-key-not-a-real-one');
		await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl); // Custom Endpoint Base URL
		await h.shot('t4-8-credential-form-filled');
		await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 });
		await sleep(2000); await h.shot('t4-9-credential-saved');
		// the new key has no models yet ("Not verified yet. Click Refresh to query models."): ask the local
		// endpoint for its models, so the Default Model picker has something to choose. The Refresh button is
		// taken inside the credential card of this key, not any button of the page.
		const credCard = page.locator('.aas-card:has(select.aas-provider-picker) , .aas-card:has-text("RDR TTS test key")').last();
		const refresh = credCard.locator('button:has-text("Refresh")').first();
		if (await refresh.count()) { await refresh.click({ timeout: 8000 }).catch(() => undefined); await sleep(2500); }
		// the page is not redrawn by the fetch itself, so the tab is switched away and back: the Default Model
		// picker is drawn again and now lists the models the local endpoint returned
		await nav.click({ timeout: 8000 }).catch(() => undefined); await sleep(800);
		await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }).catch(() => undefined); await sleep(1200);
		await h.shot('t4-9b-models-fetched');
		// now the Default Model picker of the same page: the key's model, so Read aloud has a speech model
		const model = page.locator('select.aas-default-model-select').first();
		await model.waitFor({ state: 'visible', timeout: 15000 });
		let options = await model.locator('option').evaluateAll(es => es.map(e => e.value || e.textContent));
		// a chat model of the key (the picker lists the chat models; Read aloud still asks the speech endpoint,
		// which falls back to `tts-1` for a chat model id), else any option that carries the credential
		let value = options.find(o => String(o).startsWith('{'));
		if (!value && await refresh.count()) {
			// nothing to pick yet: fetch the models once more and read the picker again
			await refresh.click({ timeout: 8000 }).catch(() => undefined); await sleep(2000);
			await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }).catch(() => undefined); await sleep(1200);
			options = await model.locator('option').evaluateAll(es => es.map(e => e.value || e.textContent));
			value = options.find(o => String(o).startsWith('{'));
		}
		let picked = null;
		if (value) {
			await model.selectOption(String(value)); await sleep(1500); picked = String(value);
		}
		await h.shot('t4-9c-default-model');
		const after = await model.inputValue().catch(() => null);
		// what the local endpoint saw, so the fact says whether the app really asked it for its models and for audio
		return { dialogOpened: true, formFound: true, pickerOptions: options, picked, selectedAfter: after, endpointAsked: fake.asked, endpoint: fake.baseUrl };
	});

	await rec('readAloudWithModel', async () => {
		await page.keyboard.press('Escape'); await sleep(1200);
		// close the Settings dialog for good, then open the ticket again: the card is built fresh with the
		// Default Model now set
		await page.locator('.aas-dialog button[aria-label="Close Settings"], .aas-close').first().click({ timeout: 5000 }).catch(() => undefined);
		await sleep(800);
		await h.openTicket(`${CODE}-0001`); await sleep(3000); await h.shot('t4-10-back-to-ticket');
		await h.clearNotifications();
		const rowsBefore = (await rowFacts()).length;
		// the card may still be loading, so the right-click is retried once when the menu did not open
		let sel = await openMenu('.reader-doc-text').catch(() => undefined);
		if (!sel) { await sleep(2500); sel = await openMenu('.reader-doc-text'); }
		await clickMenuItem('Read aloud'); await sleep(3000); await shotOfCard('t4-11-with-model', true);
		// the Note child ticket and its audio copy are made after the clip; wait for the row that carries a
		// note button (the card stores the note folder on the clip), then read the folders off the disk
		let notes = [];
		for (let i = 0; i < 10; i++) {
			notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note');
			if (notes.length) { break; }
			await sleep(500);
		}
		await shotOfCard('t4-12-with-model-note', true);
		return {
			selected: sel?.text ?? null, rowsBefore, rowsAfter: (await rowFacts()).length,
			notifications: await h.notifications(),
			rows: await rowFacts(),
			noteTickets: notes,
			noteWithAudio: notes.filter(n => n.hasAudioAttachment && n.audioFiles.length > 0),
			childTickets: childTickets(h), cardValue: cardValue(h),
			endpointAsked: fake.asked.slice(-5) // the last requests the local endpoint saw (models list, then the speech)
		};
	});

	// --- 5. a real click on the play button of the new row: the wav really plays (0123) ---
	await rec('playWithModel', async () => {
		// the last row is the one the model made (the first is the browser voice row of the first run)
		const rows = await rowFacts();
		const box = await page.locator('.reader-audio-clip button.reader-audio-play').last().boundingBox();
		if (!box) { return { rows, error: 'no play button box' }; }
		await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
		// the same as above: `during` is sampled while the wav of the model really runs, then the shot is taken
		const during = await sampleDuring();
		await shotOfCard('t4-13-playing-model', true);
		await shotOfCard('t4-14-playing-model-2', true);
		return { rowsBeforeClick: rows, during, after: (await rowFacts()).slice(-1)[0] ?? null, played: !!during && (during.isPlaying === true || during.plays > 0) };
	});

	// --- 6. re-open the ticket page: the clip rows come back from the stored card value (item 3) ---
	await rec('reopenCard', async () => {
		const rowsBefore = (await rowFacts()).length;
		await page.keyboard.press('Escape'); await sleep(600);
		// close the tab of the ticket, then open the same ticket again: a re-open, not a refresh in place
		await page.locator('.tabs-container .tab .tab-close, .tabs-container .tab .tab .close').first().click({ timeout: 5000 }).catch(async () => { await page.keyboard.press('Meta+w'); });
		await sleep(1500);
		await h.openTicket(`${CODE}-0001`); await sleep(3000); await shotOfCard('t4-15-reopened');
		return { rowsBefore, rowsAfterReopen: (await rowFacts()).length, rows: await rowFacts(), cardValue: cardValue(h) };
	});

	// --- 7. the note the read aloud made, as a real Note child ticket with the audio attachment ---
	await rec('noteTicket', () => {
		const notes = childTickets(h).filter(c => (c.ticketType || '').toLowerCase() === 'note');
		return {
			children: childTickets(h),
			noteCount: notes.length,
			noteWithAudio: notes.filter(n => n.hasAudioAttachment && n.audioFiles.length > 0),
			readmeOfFirstNote: notes[0] ? read(path.join(h.mainWs, `${CODE}-0001`, notes[0].id, '.agents', 'README.md'))?.slice(0, 900) : null
		};
	});

	await rec('consoleErrors', () => h.consoleErrors ? h.consoleErrors().filter(l => /reader|speech|audio/i.test(l)).slice(0, 10).map(l => String(l).slice(0, 250)) : h.consoleLines.map(String).filter(l => /reader|speech|audio/i.test(l)).slice(0, 10).map(l => l.slice(0, 250)));

	await fake.close().catch(() => undefined);
} catch (e) {
	console.log('FAILED', e);
	facts.fatal = String(e).slice(0, 400);
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	await h?.stop().catch(() => undefined);
	removeTempDirs([src]);
}
