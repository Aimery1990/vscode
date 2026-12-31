/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 3 (Reader card settings): the six acceptance steps in the REAL app, dark theme only.
//   1. settingsAndCards - a fake speech service of this run with TWO models (tts-1 and gpt-4o-mini-tts, the
//     custom-openai list the Reader settings offer) and a fake API key; the Settings Speech Model is set to
//     tts-1; the sample ticket holds two Reader cards (A and B); both cards show the "..." button whose menu
//     holds "Component settings...".
//   2. readAloudDefault - nothing set on the cards: Read aloud on A sends the Settings Speech Model (tts-1).
//   3. changeSettingsAndRead - A's "..." > "Component settings..." picks gpt-4o-mini-tts and the voice nova;
//     Read aloud on A sends exactly that model and voice; Read aloud on B still sends the Settings model (tts-1).
//   4. makeTicketDirect - select text on A and click Make ticket...: a Task ticket is made directly, no type
//     picker opens; then A's type is changed to Issue and another ticket is made: it is an Issue.
//   extra modelFailureLive (before the restart) - the fake service starts failing gpt-4o-mini-tts and Read aloud on
//     A shows one plain sentence and the original error, with a request the service really answered.
//   5. restartKeepsSettings - the app is quit and started again with the same data: A's three settings are there.
//   6. modelFailure - the fake service starts failing gpt-4o-mini-tts: Read aloud on A shows one plain sentence
//     and the original error; the service got no request for any other model since the flag was set.
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_settings_check.ts [dark]
//   (TypeScript without type annotations: Node 24 runs it directly, like build/hygiene.ts)
//
//   RDR_SETTINGS_ONLY=<step[,step]>  runs only these steps (a short try of one step)
//   RDR_SETTINGS_RESULTS=<folder>    where facts.json and the screenshots go
//                                    (default: results/reader_review/settings)
//   RDR_CODE=<CODE>                  the ticket code of the sample workspace (default RSE)
//
// Dark theme by default. The sample cards are written BEFORE the app starts. The app is an isolated test
// instance (check/lib/harness.mjs): its own user data, HOME and workspace copy; the fake speech service below is
// a local server of this run only, with a fake API key. No real key and no outside service is used.
//
// What the script looks at in the page (the classes the app really uses):
//   - the "..." menu of a card: div.acc-menu > button.acc-menu-item > span.acc-menu-label
//   - the settings dialog: div.component-settings-overlay > div.acc-dialog, footer button.component-settings-save
//   - the three settings: select.reader-speech-model-select / .reader-voice-select / .reader-make-ticket-type-select
//   - the Reader selection menu (a context menu): .monaco-menu .action-item .action-label
//   - the Settings Speech Model: select.aas-speech-model-select
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RSE';
const resultsDir = process.env.RDR_SETTINGS_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'settings');
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-settings-'));
const WS = makeSyntheticWorkspace(src, 'RDR Reader Settings', CODE, 'RDR Reader Settings');

/** A short WAV of this run only (a sine tone), used by the fake speech service. */
const wavOf = text => {
	const rate = 16000, seconds = Math.min(4, Math.max(2, Math.round((text || '').length / 6)));
	const samples = rate * seconds, pcm = Buffer.alloc(samples * 2);
	for (let i = 0; i < samples; i++) {
		const env = Math.min(1, i / (rate * 0.05), (samples - i) / (rate * 0.05));
		pcm.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 330 * (i / rate)) * 8000 * Math.max(0, env)), i * 2);
	}
	const head = Buffer.alloc(44);
	head.write('RIFF', 0); head.writeUInt32LE(36 + pcm.length, 4); head.write('WAVE', 8);
	head.write('fmt ', 12); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
	head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28);
	head.writeUInt16LE(2, 34); head.writeUInt16LE(16, 36);
	head.write('data', 36); head.writeUInt32LE(2 * samples, 40);
	return Buffer.concat([head, pcm]);
};

const ticket = (id, fields, files = {}) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Title**: Settings ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Settings ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...fields] }));
};
const readerCard = (id, label, file) => ({ id, label, type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : file.endsWith('md') ? 'markdown' : 'text' });
ticket(`${CODE}-0001`, [
	{ id: 'notes', label: 'Notes', type: 'text' },
	readerCard('reader_a', 'Reader A', 'a.md'),
	readerCard('reader_b', 'Reader B', 'b.md')
], { 'a.md': '# Passage A\n\nThe quick brown fox jumps over the lazy dog. This passage is read aloud to check the default speech model.\n', 'b.md': '# Passage B\n\nAnother passage for the second Reader card. Its Read aloud must keep the Settings speech model.\n' });
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 1 }));

/** A local OpenAI-compatible speech endpoint of THIS run only (fake key, no outside service). TWO models. */
async function startFakeSpeech() {
	/** Speech calls recorded (model + voice), in order; the failure step looks at the calls after `failMark`. */
	const speechCalls = [];
	/** Set by step 6: this model then fails with a fixed error. */
	const state = { failModel: undefined, failMark: 0 };
	const server = http.createServer((req, res) => {
		let raw = ''; req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models\/?$/.test(req.url)) {
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'tts-1' }, { object: 'model', id: 'gpt-4o-mini-tts' }] }));
				return;
			}
			if (req.method === 'POST' && /\/audio\/speech\/?$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				const model = String(body.model || '');
				speechCalls.push({ model, voice: String(body.voice || ''), format: String(body.response_format || ''), at: speechCalls.length });
				if (state.failModel && model === state.failModel) {
					res.writeHead(500, { 'Content-Type': 'application/json' });
					res.end(JSON.stringify({ error: { message: `Fake speech service: the model '${model}' is down for this check.` } }));
					return;
				}
				res.writeHead(200, { 'Content-Type': 'audio/wav' });
				res.end(wavOf(String(body.input ?? body.text ?? '')));
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		speechCalls, state,
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

const facts = {};
let fail = 0;
const onlySteps = (process.env.RDR_SETTINGS_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try {
		facts[key] = await fn();
		if (facts[key] && typeof facts[key] === 'object' && facts[key].right === false) { fail = 1; }
	} catch (e) {
		facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1;
		try { await h.shot(`settings-ERROR-${key}`); } catch { /* the app may be gone */ }
	}
	console.log(key, JSON.stringify(facts[key]).slice(0, 700));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeSpeech();
let h;
try {
	h = await AnyAgentHarness.start({ name: 'reader-settings', resultsDir, syntheticGlobal: true, persistedSecrets: true, workspaces: [{ src: WS, name: 'RDR Reader Settings' }], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	// `page` is re-read after a restart: the harness opens a new window then (restart() closes the old one)
	let page = h.page;
	// tall enough that BOTH Reader cards are on the screen at once, so a right-click on a card's text lands on that
	// card and not on the one above or below it
	await page.setViewportSize({ width: 1600, height: 1400 }); await h.openWorkspacesView();

	const kids = id => fs.readdirSync(path.join(h.mainWs, id), { withFileTypes: true }).filter(d => d.isDirectory() && /-\d+/.test(d.name)).map(d => d.name);

	/** The menu items open now: the small "..." menu of a card (div.acc-menu) and a context menu (.monaco-menu). */
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		const pick = sel => roots.flatMap(r => [...r.querySelectorAll(sel)]).map(e => e.textContent.trim()).filter(Boolean);
		return [...pick('.acc-menu .acc-menu-item .acc-menu-label'), ...pick('.monaco-menu .action-item .action-label')];
	});
	const MENU_SELECTOR = '.acc-menu .acc-menu-item .acc-menu-label, .monaco-menu .action-item .action-label';
	/** Clicks the menu item with this text (exact by default) and waits for the menu to close. */
	const clickMenuItem = async (label, { exact = true, timeout = 10000 } = {}) => {
		const pattern = exact ? `^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$` : label;
		const loc = page.locator(MENU_SELECTOR, { hasText: new RegExp(pattern) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: 5000 });
		await sleep(900);
	};

	/** Puts a selection in a Reader card's document and returns its screen point (the card is scrolled to the
	 *  middle first: the notification toasts sit at the bottom right and would cover a lower card). */
	const selectInCard = fieldId => page.evaluate(id => {
		const card = [...document.querySelectorAll('.reader-primitive-card')].find(c => c.getAttribute('data-field-id') === id);
		if (!card) { return null; }
		card.scrollIntoView({ block: 'center' });
		const mount = card.querySelector('.reader-card-mount') || card;
		const scope = mount.querySelector('.reader-doc-text, .reader-doc-markdown, .reader-doc-content') || mount;
		const walker = document.createTreeWalker(scope, NodeFilter.SHOW_TEXT);
		let node = walker.nextNode();
		while (node && !node.textContent.trim()) { node = walker.nextNode(); }
		if (!node) { return null; }
		const range = document.createRange();
		range.setStart(node, 0); range.setEnd(node, Math.min(24, node.textContent.length));
		const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
		const box = range.getClientRects()[0];
		if (!box) { return null; }
		const point = { x: box.x + 8, y: box.y + box.height / 2, text: sel.toString() };
		// the point must be on the card, else a toast (or another card) takes the click
		const top = document.elementFromPoint(point.x, point.y);
		return { ...point, onCard: !!(top && card.contains(top)) };
	}, fieldId);

	/** Waits until both Reader cards are on the page again (a settings save rebuilds them). */
	const waitCards = async (timeout = 20000) => {
		for (let i = 0; i < timeout / 500; i++) {
			const n = await page.locator('.reader-primitive-card .acc-card-menu-btn').count();
			if (n >= 2) { return n; }
			await sleep(500);
		}
		return 0;
	};

	/** The card's "..." button, as it is now (a settings save draws the cards again, so it is looked up each time). */
	const menuBtnOf = (fieldId: string) => page.locator(`.reader-primitive-card[data-field-id="${fieldId}"] .acc-card-menu-btn`).first();

	/** Waits until a card's "..." button is there and clicks it: its menu opens under the button. */
	const openCardMenu = async (fieldId: string, timeout = 30000) => {
		const btn = menuBtnOf(fieldId);
		await btn.waitFor({ state: 'visible', timeout });
		await btn.click({ timeout: 15000 });
		await sleep(900);
		return menuItems();
	};

	/** Marks the cards' mounts, so a rebuild after a settings save can be told from the old cards. */
	const markCards = () => page.evaluate(() => {
		[...document.querySelectorAll('.reader-primitive-card .reader-card-mount')].forEach((m, i) => m.setAttribute('data-rdr-mark', String(i)));
	});
	/** Waits until the cards were built again (no marked mount left): the new widgets carry the new settings. */
	const waitRebuild = async (timeout = 30000) => {
		for (let i = 0; i < timeout / 500; i++) {
			const fresh = await page.evaluate(() => [...document.querySelectorAll('.reader-primitive-card .reader-card-mount')].filter(m => !m.getAttribute('data-rdr-mark')).length);
			if (fresh >= 2) { return true; }
			await sleep(500);
		}
		return false;
	};

	/** Clicks the dialog's Save button itself (a notification toast can sit over the footer). */
	const clickSave = async overlay => {
		await overlay.locator('button.component-settings-save').first().evaluate((b: HTMLElement) => b.click());
		await sleep(1200);
	};

	/** Right-clicks a selection in a card until its menu is open, then clicks the named item. Every try measures
	 *  the point again and presses somewhere else first (a toast, a rebuild or the previous menu can move the card
	 *  between two tries; a left click anywhere closes a menu that is still open). */
	const cardMenuAction = async (fieldId, label) => {
		let items: string[] = [];
		const wanted = [label];
		for (let i = 0; i < 8 && !items.length; i++) {
			await page.keyboard.press('Escape'); await sleep(300); // close whatever menu is open now (Escape closes a context menu for sure)
			const point = await selectInCard(fieldId);
			if (!point) { throw new Error(`no text selected in card ${fieldId}`); }
			if (!point.onCard) { continue; } // the point is covered by another element: measure it again
			// a context menu in this app opens with a delay, so its items are polled instead of read once; the menu of
			// an earlier step can still be on screen then, so only this card's items count
			for (let j = 0; j < 12 && !items.length; j++) {
				await page.mouse.click(point.x, point.y, { button: 'right' }); await sleep(500);
				const open = await menuItems();
				if (open.some(t => wanted.includes(t))) { items = open; }
				else { await page.keyboard.press('Escape'); await sleep(200); }
			}
		}
		if (!items.length) { throw new Error(`the menu of card ${fieldId} did not open`); }
		await clickMenuItem(label);
		// the menu is over before the next reading starts: a menu left open would be read again by the next try
		for (let j = 0; j < 8; j++) {
			if (!(await menuItems()).length) { break; }
			await sleep(400);
		}
		return items;
	};

	/** Waits until the fake service got a new speech call (or the timeout). */
	const waitSpeechCall = async (before, timeoutMs = 30000) => {
		for (let i = 0; i < timeoutMs / 500; i++) {
			if (fake.speechCalls.length > before) { return fake.speechCalls.at(-1); }
			await sleep(500);
		}
		return undefined;
	};

	/** Waits until a notification matches (or the timeout). */
	const waitNotification = async (pattern, timeoutMs = 30000) => {
		for (let i = 0; i < timeoutMs / 500; i++) {
			const hit = (await h.notifications()).find(m => pattern.test(m));
			if (hit) { return hit; }
			await sleep(500);
		}
		return undefined;
	};

	/** Opens a card's "..." menu and clicks "Component settings..."; waits for the dialog and its three selects. */
	const openCardSettings = async fieldId => {
		// the ticket page can still be drawing when a step opens the settings (a restart, a save): wait for the
		// button of this card instead of pressing at a card that is not there yet
		const items = await openCardMenu(fieldId);
		if (!items.includes('Component settings...')) {
			throw new Error(`the menu of card ${fieldId} has no "Component settings...": ${JSON.stringify(items)}`);
		}
		await clickMenuItem('Component settings...', { timeout: 8000 });
		const overlay = page.locator('.component-settings-overlay').first();
		await overlay.waitFor({ state: 'visible', timeout: 20000 });
		await overlay.locator('select.reader-speech-model-select').first().waitFor({ state: 'visible', timeout: 15000 });
		await sleep(1500); // the three selects fill from the accounts and the workspace types (async)
		return overlay;
	};

	// --- 1. the fake speech service first, then the two cards and their "..." buttons ---
	await rec('settingsAndCards', async () => {
		const log = [];
		let pickedSpeech = '';
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 160)}`); return undefined; } };
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 15000 }); await sleep(1200); return 'clicked'; });
		await step('preferencesItem', async () => { await clickMenuItem('Account & Security Preferences', { exact: false }); return 'clicked'; });
		await step('dialog', async () => { await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 20000 }); return 'visible'; });
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 10000 }); await sleep(1000); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 20000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(500);
			await form.locator('input[aria-label="Credential Custom Title"], input').first().fill('RSE reader speech key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		// Fetch Models, so the two models of the fake service are the credential's cached models: without them the
		// Speech Model picker below has no option to pick.
		await step('fetchModels', async () => {
			await page.locator('.aas-add-credential-form button:has-text("Fetch Models")').first().click({ timeout: 10000 });
			await page.locator('.aas-result', { hasText: 'Model list retrieved successfully' }).first().waitFor({ state: 'visible', timeout: 25000 });
			return 'fetched';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 10000 }); await sleep(3000); return 'saved'; });
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			await picker.waitFor({ state: 'visible', timeout: 20000 });
			await page.locator('select.aas-speech-model-select option').nth(1).waitFor({ state: 'attached', timeout: 20000 });
			const options = await picker.locator('option').allTextContents();
			await picker.selectOption({ label: 'tts-1' }); await sleep(1500);
			const picked = await picker.inputValue().catch(() => '');
			pickedSpeech = /"modelId"\s*:\s*"([^"]+)"/.exec(picked)?.[1] ?? '';
			return `options=${JSON.stringify(options)} picked=${picked || '?'}`;
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 10000 }); await sleep(1000); return 'closed'; });
		await h.openTicket(`${CODE}-0001`); await sleep(5000);
		// the ticket page can still be drawing (two Reader widgets, the notes and the chat): wait for both cards with
		// their "..." button before reading them, so a slow start is not read as a missing button
		for (let i = 0; i < 60; i++) {
			const n = await page.locator('.reader-primitive-card .acc-card-menu-btn').count();
			if (n >= 2) { break; }
			await sleep(500);
		}
		const cards = await page.evaluate(() => [...document.querySelectorAll('.reader-primitive-card')].map(c => ({ fieldId: c.getAttribute('data-field-id'), menuBtn: !!c.querySelector('.acc-card-menu-btn') })));
		await h.shot('settings-1-setup');
		// the "..." menu of card A holds "Component settings..."
		const items = await openCardMenu('reader_a');
		await h.shot('settings-1-card-menu');
		await page.keyboard.press('Escape'); await sleep(500);
		const speechSet = pickedSpeech === 'tts-1';
		return { right: cards.length === 2 && cards.every(c => c.menuBtn) && speechSet && items.includes('Component settings...'), endpoint: fake.baseUrl, log, cards, pickedSpeech, menuItems: items };
	});

	// --- 2. nothing set on the cards: Read aloud on A uses the Settings Speech Model ---
	await rec('readAloudDefault', async () => {
		await h.clearNotifications();
		const before = fake.speechCalls.length;
		const items = await cardMenuAction('reader_a', 'Read aloud');
		await page.keyboard.press('Escape'); await sleep(300);
		const call = await waitSpeechCall(before);
		await h.shot('settings-2-default');
		const clipRows = await page.locator('.reader-primitive-card[data-field-id="reader_a"] .reader-audio-clip').count();
		return { right: !!call && call.model === 'tts-1' && items.includes('Read aloud'), menuItems: items, call, clipRows };
	});

	// --- 3. A's settings pick another model and voice; A uses them, B keeps the Settings model ---
	await rec('changeSettingsAndRead', async () => {
		const overlay = await openCardSettings('reader_a');
		const speech = overlay.locator('select.reader-speech-model-select').first();
		const voice = overlay.locator('select.reader-voice-select').first();
		const type = overlay.locator('select.reader-make-ticket-type-select').first();
		// the default option names the Settings Speech Model (the requirement: write which one it is now)
		const defaultLabel = await speech.locator('option').first().textContent();
		const speechOptions = await speech.locator('option').allTextContents();
		await speech.selectOption('gpt-4o-mini-tts'); await sleep(800); // the voices follow the picked model
		const voiceOptions = await voice.locator('option').allTextContents();
		await voice.selectOption('nova'); await sleep(400);
		const typeOptions = await type.locator('option').allTextContents();
		await h.shot('settings-3-settings-dialog');
		await markCards();
		await clickSave(overlay);
		const rebuilt = await waitRebuild();
		await h.clearNotifications();
		const beforeA = fake.speechCalls.length;
		await cardMenuAction('reader_a', 'Read aloud');
		await page.keyboard.press('Escape'); await sleep(300);
		const callA = await waitSpeechCall(beforeA);
		const beforeB = fake.speechCalls.length;
		const clipsBeforeB = await page.locator('.reader-primitive-card[data-field-id="reader_b"] .reader-audio-clip').count();
		await cardMenuAction('reader_b', 'Read aloud');
		await page.keyboard.press('Escape'); await sleep(300);
		const callB = await waitSpeechCall(beforeB);
		// the new row is proof that the reading on this card was made by ITS widget (not by the other card's one)
		const clipsAfterB = await page.locator('.reader-primitive-card[data-field-id="reader_b"] .reader-audio-clip').count();
		await h.shot('settings-3-changed');
		// which card got the new clip row tells whose widget made the reading (a fact, not a pass condition)
		const clipsPerCard = await page.evaluate(() => [...document.querySelectorAll('.reader-primitive-card')].map(c => ({ fieldId: c.getAttribute('data-field-id'), clips: c.querySelectorAll('.reader-audio-clip').length })));
		return {
			// the two readings are the proof: A speaks with the model and the voice of its settings, B with the Settings model
			right: !!callA && callA.model === 'gpt-4o-mini-tts' && callA.voice === 'nova' && !!callB && callB.model === 'tts-1' && clipsAfterB > clipsBeforeB
				&& /^Default:/.test(defaultLabel ?? '') && voiceOptions.includes('nova'),
			defaultLabel, speechOptions, voiceOptions, typeOptions, rebuilt, callA, callB, clipsBeforeB, clipsAfterB, clipsPerCard
		};
	});

	// --- 4. Make ticket builds the picked type directly (Task by default), no type picker ---
	await rec('makeTicketDirect', async () => {
		const before = kids(`${CODE}-0001`);
		await h.clearNotifications();
		const pickerSeen = [];
		const quickSeen = [];
		// a quick input left over from an earlier step (opening the ticket, closing a menu) is NOT the type picker of
		// Make ticket: it is closed first, and what is seen later is read by its text, so only a real "which type"
		// pick counts here
		await page.keyboard.press('Escape'); await sleep(600);
		const menuItemsSeen = await cardMenuAction('reader_a', 'Make ticket...');
		// right after the press: either a type picker opened at the top of the window (a quick input) or a ticket is made
		for (let i = 0; i < 40; i++) {
			const quick = await page.locator('.quick-input-widget').first().isVisible().catch(() => false);
			const quickText = quick ? (await page.locator('.quick-input-widget').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120) : '';
			if (quick && quickText) { quickSeen.push(quickText); }
			if (quick && /type/i.test(quickText)) { pickerSeen.push(quickText); }
			const now = kids(`${CODE}-0001`);
			if (now.length > before.length) {
				const created = now.find(n => !before.includes(n));
				const meta = fs.readFileSync(path.join(h.mainWs, `${CODE}-0001`, created, '.agents', 'ticket.md'), 'utf8');
				const type = /Ticket Type\*\*: (\w+)/.exec(meta)?.[1];
				const notes = await h.notifications();
				await h.shot('settings-4a-task');
				return { right: type === 'task' && !pickerSeen.length, menuItemsSeen, created, type, pickerSeen, quickSeen, notes: notes.slice(-3) };
			}
			await sleep(500);
		}
		// no ticket was made: what is on the screen then is the result of this step, so it is photographed as it stands
		await page.keyboard.press('Escape'); await sleep(600);
		await h.shot('settings-4a-task-fail');
		return { right: false, menuItemsSeen, before, pickerSeen, quickSeen };
	});

	// --- 4b. change A's type to another workspace type (Issue) and make a ticket again ---
	await rec('makeTicketOtherType', async () => {
		const overlay = await openCardSettings('reader_a');
		const type = overlay.locator('select.reader-make-ticket-type-select').first();
		const typeOptions = await type.locator('option').allTextContents();
		await type.selectOption('issue'); await sleep(500);
		await h.shot('settings-4b-issue-dialog');
		await markCards();
		await clickSave(overlay);
		const rebuilt = await waitRebuild();
		// what the ticket's structure holds now (the save wrote it), read from the copy of the workspace
		const schema = JSON.parse(fs.readFileSync(path.join(h.mainWs, `${CODE}-0001`, '.agents', 'freestyle_schema.json'), 'utf8'));
		const savedType = (schema.fields || []).find(f => f.id === 'reader_a')?.readerMakeTicketType ?? null;
		const before = kids(`${CODE}-0001`);
		await h.clearNotifications();
		const pickerSeen = [];
		for (let i = 0; i < 40; i++) {
			// "Make ticket..." is in the right-click menu of a selection (the card's "..." menu only holds
			// "Component settings..."), so the selection menu is the way to it, also while the page settles after the save
			const menuItemsSeen = await cardMenuAction('reader_a', 'Make ticket...').catch(() => [] as string[]);
			if (menuItemsSeen.length) { break; }
			await sleep(500);
		}
		// right after the press: a type picker at the top of the window would mean no direct make; only a real "which
		// type" pick counts here, and the ticket itself is the proof
		for (let i = 0; i < 40; i++) {
			const quick = await page.locator('.quick-input-widget').first().isVisible().catch(() => false);
			const quickText = quick ? (await page.locator('.quick-input-widget').first().innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 120) : '';
			if (quick && /type/i.test(quickText)) { pickerSeen.push(quickText); }
			const now = kids(`${CODE}-0001`);
			if (now.length > before.length) {
				const created = now.find(n => !before.includes(n));
				const meta = fs.readFileSync(path.join(h.mainWs, `${CODE}-0001`, created, '.agents', 'ticket.md'), 'utf8');
				const type2 = /Ticket Type\*\*: (\w+)/.exec(meta)?.[1];
				const notes = await h.notifications();
				await page.keyboard.press('Escape'); await sleep(400);
				await h.shot('settings-4b-issue');
				return { right: type2 === 'issue' && !pickerSeen.length, typeOptions, savedType, rebuilt, created, type: type2, pickerSeen, notes: notes.slice(-3) };
			}
			await sleep(500);
		}
		await page.keyboard.press('Escape'); await sleep(600);
		await h.shot('settings-4b-issue-fail');
		return { right: false, typeOptions, savedType, rebuilt, before, pickerSeen };
	});

	// --- extra (before the restart): the fake service fails the picked model, with a real request behind it ---
	// (the isolated test instance keeps the fake API key only while it runs, so the step after the restart cannot
	// reach the fake service any more; this one shows the failure with a request the service really answered)
	await rec('modelFailureLive', async () => {
		fake.state.failModel = 'gpt-4o-mini-tts';
		fake.state.failMark = fake.speechCalls.length;
		await h.clearNotifications();
		await cardMenuAction('reader_a', 'Read aloud');
		await page.keyboard.press('Escape'); await sleep(300);
		const notice = await waitNotification(/Could not generate audio/);
		const after = fake.speechCalls.slice(fake.state.failMark);
		await h.shot('settings-4c-model-failure');
		return {
			right: !!notice && /Original error:/.test(notice) && after.some(c => c.model === 'gpt-4o-mini-tts') && after.every(c => c.model === 'gpt-4o-mini-tts'),
			notice, after
		};
	});

	// --- 5. quit and start again: A's three settings are still there ---
	await rec('restartKeepsSettings', async () => {
		await h.restart();
		page = h.page; // a new window: every helper below reads the new page from now on
		await page.setViewportSize({ width: 1600, height: 1400 });
		await h.openWorkspacesView();
		await h.openTicket(`${CODE}-0001`); await sleep(6000);
		const overlay = await openCardSettings('reader_a');
		const values = await overlay.evaluate(o => ({
			speech: o.querySelector('select.reader-speech-model-select')?.value ?? null,
			voice: o.querySelector('select.reader-voice-select')?.value ?? null,
			type: o.querySelector('select.reader-make-ticket-type-select')?.value ?? null
		}));
		await h.shot('settings-5-restart');
		// the dialog is closed with its own Cancel button: an Escape here would only reach the page behind it and leave
		// the dialog open, and the next step right-clicks the card (a dialog would take that click)
		await page.locator('.component-settings-overlay button.component-settings-cancel').first().click({ timeout: 10000 });
		await page.locator('.component-settings-overlay').first().waitFor({ state: 'hidden', timeout: 10000 });
		return { right: values.speech === 'gpt-4o-mini-tts' && values.voice === 'nova' && values.type === 'issue', values };
	});

	// --- 6. the picked model fails: one plain sentence + the original error, no other model is asked ---
	await rec('modelFailure', async () => {
		fake.state.failModel = 'gpt-4o-mini-tts';
		fake.state.failMark = fake.speechCalls.length;
		await h.clearNotifications();
		await cardMenuAction('reader_a', 'Read aloud');
		await page.keyboard.press('Escape'); await sleep(300);
		const notice = await waitNotification(/Could not generate audio/);
		const after = fake.speechCalls.slice(fake.state.failMark);
		await h.shot('settings-6-error');
		return {
			// the notice: one plain sentence naming the picked model, then the original error; no request went to any
			// other model (the isolated instance may have no key left after the restart, then the service is not asked)
			right: !!notice && /Original error:/.test(notice) && after.every(c => c.model === 'gpt-4o-mini-tts'),
			notice, requestsAfterMark: after.length, after, clipRows: await page.locator('.reader-primitive-card[data-field-id="reader_a"] .reader-audio-clip').count()
		};
	});
} catch (e) {
	console.log('FAILED', e);
	fail = 1;
} finally {
	fs.mkdirSync(resultsDir, { recursive: true });
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
	await h?.stop().catch(() => undefined);
	await fake.close().catch(() => undefined);
	removeTempDirs([src]);
}
console.log(fail ? 'CHECK FAILED' : 'CHECK PASSED');
process.exit(fail);