/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 1 (scroll to the top): the check of the two things the scroll fix must NOT break, in the
// REAL app, plus the wheel over the chat:
//   readAloudKeepsPlace - a Read aloud pressed on a PDF: the voice is made by the fake speech service below and
//     starts playing by itself (the row shows data-reader-audio-started), and the ticket page does NOT jump away
//     on its own while the voice is made (page and document stay where they stood before the press).
//   tabSwitchKeepsPlace - switching to another ticket tab and back: the ticket page and the PDF stay where they
//     were left (the page scroll the same, the document on the same page).
//   wheelOverChat       - the wheel up over the chat input also walks the ticket to its top without a pull back.
//   scrollSequence      - a diagnostic step: the wheel up over the PDF while every scroll of the ticket page,
//     every wheel event and every DOM change of the card mount is recorded (the page must walk up to 0 in one
//     direction only, without a DOM re-draw of the card in between).
//   scrollbarDrag       - dragging the page scrollbar up also walks the ticket to its top (a scrollbar drag has
//     no wheel / touch / key event, so the small-step rule of the scroll fix is what keeps it from being pulled).
//
//   ANYAG_DESKTOP=/Users/aimery/repos/any_agent_wt/one/reader \
//     node scripts/reader/reader_scroll_top_check.ts [dark|light]
//   (TypeScript without type annotations: Node 24 runs it directly, like build/hygiene.ts)
//
//   RDR_SCROLL_ONLY=<step[,step]>  runs only these steps (a short try of one step)
//   RDR_SCROLL_RESULTS=<folder>    where facts.json and the screenshots go
//                                  (default: results/reader_review/scroll-top)
//   RDR_CODE=<CODE>                the ticket code of the sample workspace (default RSC)
//
// Dark theme by default. The sample cards are written BEFORE the app starts. The app is an isolated test
// instance (check/lib/harness.mjs): its own user data, HOME and workspace copy; the fake speech service below is
// a local server of this run only, with a fake API key. No real key and no outside service is used.
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CHECK_LIB = process.env.RDR_HARNESS || '/Users/aimery/repos/any_agent_wt/one/check/lib/harness.mjs';
const { AnyAgentHarness, sleep, makeSyntheticWorkspace, removeTempDirs } = await import(CHECK_LIB);

const theme = process.argv.includes('light') ? 'light' : 'dark';
const CODE = process.env.RDR_CODE || 'RSC';
const resultsDir = process.env.RDR_SCROLL_RESULTS || path.join(HERE, '..', '..', 'results', 'reader_review', 'scroll-top');
fs.mkdirSync(resultsDir, { recursive: true });

const src = fs.realpathSync(fs.mkdtempSync('/tmp/rdr-scroll-top-'));
const WS = makeSyntheticWorkspace(src, 'RDR Scroll Top', CODE, 'RDR Scroll Top');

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

/** A small 14-page PDF, the same shape the acceptance check uses. */
const pdf = pages => {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) { const s = `BT /F1 13 Tf 60 720 Td ${Array.from({ length: 22 }, (_, k) => `(Line ${k + 1} of page ${i}: the quick brown fox jumps over the lazy dog) Tj 0 -28 Td`).join(' ')} ET`; objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, `<< /Length ${s.length} >>\nstream\n${s}\nendstream`); }
	let out = '%PDF-1.4\n'; const off = []; objs.forEach((o, i) => { off.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; }); const x = out.length;
	return out + `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${off.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${x}\n%%EOF\n`;
};

const ticket = (id, fields, files = {}) => {
	const d = path.join(WS, id, '.agents'), a = path.join(WS, id, 'attachments');
	fs.mkdirSync(d, { recursive: true }); fs.mkdirSync(a, { recursive: true });
	for (const [n, t] of Object.entries(files)) { fs.writeFileSync(path.join(a, n), t); }
	fs.writeFileSync(path.join(d, 'ticket.md'), `# ${id}\n\n## Overview\n\n- **Workspace ID**: ${CODE}-0000\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: autotest\n- **Title**: Scroll ${id}\n- **Description**: fixture\n- **Status**: Todo\n`);
	fs.writeFileSync(path.join(d, 'README.md'), `# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: freestyle\n- **Title**: Scroll ${id}\n- **Description**: fixture\n`);
	fs.writeFileSync(path.join(d, 'freestyle_schema.json'), JSON.stringify({ id: 'freestyle', name: 'Freestyle', icon: 'edit', color: '#2dd4bf', description: 'fixture', prompt: '', fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...fields] }));
};
const R = file => ({ id: 'reader_1', label: 'Reader 1', type: 'reader', readerFileName: file, readerFilePath: `attachments/${file}`, readerKind: file.endsWith('pdf') ? 'pdf' : 'text' });
ticket(`${CODE}-0001`, [{ id: 'notes', label: 'Notes', type: 'text' }, R('book.pdf')], { 'book.pdf': pdf(14) });
ticket(`${CODE}-0002`, [{ id: 'notes', label: 'Notes', type: 'text' }], {});
fs.writeFileSync(path.join(WS, '.agents', 'sequences.json'), JSON.stringify({ [CODE]: 2 }));

/** A local OpenAI-compatible speech endpoint of THIS run only (fake key, no outside service). */
async function startFakeSpeech() {
	const asked = [];
	const server = http.createServer((req, res) => {
		let raw = ''; req.setEncoding('utf8');
		req.on('data', d => { raw += d; });
		req.on('end', () => {
			if (req.method === 'GET' && /\/models$/.test(req.url)) {
				asked.push({ url: req.url, kind: 'models' });
				res.writeHead(200, { 'Content-Type': 'application/json' });
				res.end(JSON.stringify({ object: 'list', data: [{ object: 'model', id: 'gpt-4o-mini' }, { object: 'model', id: 'tts-1' }] }));
				return;
			}
			if (req.method === 'POST' && /\/audio\/speech$/.test(req.url)) {
				let body = {}; try { body = JSON.parse(raw || '{}'); } catch { /* empty */ }
				asked.push({ url: req.url, kind: 'speech', body });
				const audio = wavOf(String(body.input ?? body.text ?? ''));
				res.writeHead(200, { 'Content-Type': 'audio/wav' }); res.end(audio);
				return;
			}
			res.writeHead(404, { 'Content-Type': 'application/json' }); res.end('{}');
		});
	});
	await new Promise(r => server.listen(0, '127.0.0.1', r));
	return {
		baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
		asked,
		close: () => new Promise(r => { server.closeAllConnections?.(); server.close(() => r()); })
	};
}

const facts = {};
let fail = 0;
/** True once a speech model was set for this run (so a step that needs one does not set it a second time). */
let speechReady = false;
const onlySteps = (process.env.RDR_SCROLL_ONLY ?? '').split(',').map(s => s.trim()).filter(Boolean);
const rec = async (key, fn) => {
	if (onlySteps.length && !onlySteps.includes(key)) { return undefined; }
	try { facts[key] = await fn(); } catch (e) { facts[key] = `ERROR ${String(e).slice(0, 2000)}`; fail = 1; try { await h.shot(`scroll-ERROR-${key}`); } catch { } }
	console.log(key, JSON.stringify(facts[key]).slice(0, 600));
	fs.writeFileSync(path.join(resultsDir, 'facts.json'), JSON.stringify(facts, null, 2));
};

const fake = await startFakeSpeech();
let h;
try {
	h = await AnyAgentHarness.start({ name: 'scroll-top', resultsDir, syntheticGlobal: true, workspaces: [{ src: WS, name: 'RDR Scroll Top' }], settings: { 'workbench.colorTheme': theme === 'light' ? 'Default Light Modern' : 'Default Dark Modern' } });
	const { page } = h; await page.setViewportSize({ width: 1600, height: 1000 }); await h.openWorkspacesView();

	/** The page of the ticket and the document now (the same two values the acceptance check reads). */
	const look = () => page.evaluate(() => { const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent), d = p.querySelector('.reader-doc-content'); return { page: Math.round(p.scrollTop), doc: Math.round(d.scrollTop), label: (p.querySelector('.reader-doc-page-label')?.textContent ?? '').trim() }; });

	/** Opens a ticket through the "Go to Ticket" quick pick (the search icon of the workspaces view, or its
	 * keybinding when the icon is not on screen): type the ID, Enter. This is the path the probe showed to open
	 * one ticket after another reliably. */
	const openTicket = async (id) => {
		for (let i = 0; i < 3; i++) {
			const icon = page.locator('[aria-label="Go to Ticket"]').first();
			if (await icon.isVisible().catch(() => false)) {
				await icon.click({ timeout: 8000 }).catch(() => { });
			} else {
				await page.keyboard.press('Escape'); await sleep(250);
				await page.keyboard.press('ControlOrMeta+Alt+J');
			}
			await sleep(1200);
			const input = page.locator('.quick-input-widget input').first();
			if (await input.isVisible().catch(() => false)) {
				await input.fill(id); await sleep(1200);
				await page.keyboard.press('Enter'); await sleep(2200);
				if (await page.locator(`.tabs-container .tab:has-text("${id}")`).first().isVisible().catch(() => false)) { return; }
			}
			await sleep(600);
		}
		await h.shot('scroll-debug-openfail').catch(() => { });
		throw new Error(`could not open ${id}`);
	};

	/** Opens a ticket, picks the file and waits until the document is drawn. */
	const open = async (id, file) => { await openTicket(id); await sleep(1500); const s = page.locator('.reader-file-select:visible').first(); await s.selectOption(file); await sleep(4000); };

	/** Puts the Reader card 60px below the top of the page and the document at a scrolled-in place. */
	const place = async (docTop) => page.evaluate(top => { const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent), w = p.querySelector('.reader-widget'); p.scrollTop += w.getBoundingClientRect().top - p.getBoundingClientRect().top - 60; w.querySelector('.reader-doc-content').scrollTop = top; }, docTop);

	/** The menu items that are open now (a monaco context menu, also inside a shadow root). */
	const menuItems = () => page.evaluate(() => {
		const roots = [document, ...[...document.querySelectorAll('*')].filter(e => e.shadowRoot).map(e => e.shadowRoot)];
		return roots.flatMap(r => [...r.querySelectorAll('.monaco-menu .action-item .action-label')]).map(e => e.textContent.trim()).filter(Boolean);
	});
	const clickMenuItem = async (label, timeout = 8000) => {
		const loc = page.locator('.monaco-menu .action-item .action-label', { hasText: new RegExp(`^${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`) }).last();
		await loc.waitFor({ state: 'visible', timeout });
		await loc.click({ timeout: Math.min(timeout, 5000) });
		await sleep(800);
	};

	/** Picks a speech model through the real Settings dialog (a fake key on the local fake service). */
	const pickSpeechModel = async () => {
		const log = [];
		const step = async (name, fn) => { try { const r = await fn(); log.push(`${name}: ok ${r ?? ''}`); return r; } catch (e) { log.push(`${name}: ERROR ${String(e).slice(0, 120)}`); return undefined; } };
		await step('escape', async () => { await page.keyboard.press('Escape'); await sleep(300); return undefined; });
		await step('accountsIcon', async () => { await page.locator('.action-label.codicon-accounts-view-bar-icon').first().click({ timeout: 10000 }); await sleep(1000); return (await page.locator('.monaco-menu .action-item .action-label').count()) + ' menu items'; });
		await step('preferencesItem', async () => {
			const pref = page.locator('.monaco-menu .action-item .action-label', { hasText: /Account & Security Preferences/ }).first();
			await pref.waitFor({ state: 'visible', timeout: 8000 });
			await pref.click({ timeout: 5000 }); await sleep(1500);
			return 'clicked';
		});
		await step('dialog', async () => { await page.locator('.aas-dialog').first().waitFor({ state: 'visible', timeout: 15000 }); return 'visible'; });
		await step('modelsTab', async () => { await page.locator('.aas-nav-item[data-tab="Models"]').first().click({ timeout: 8000 }); await sleep(800); return 'clicked'; });
		await step('form', async () => {
			const form = page.locator('.aas-add-credential-form').first();
			await form.waitFor({ state: 'visible', timeout: 15000 });
			await form.locator('select[aria-label="Model Provider"]').selectOption('custom-openai'); await sleep(400);
			await form.locator('input').nth(0).fill('RSC scroll speech key');
			await form.locator('input[aria-label="API Key"]').fill('fake-key-for-the-check-only');
			await form.locator('input[placeholder*="deepseek"]').fill(fake.baseUrl);
			return 'filled';
		});
		await step('save', async () => { await page.locator('.aas-form-actions button:has-text("Save Credential")').first().click({ timeout: 8000 }); await sleep(2500); return 'saved'; });
		await step('refresh', async () => {
			const credCard = page.locator('.aas-card:has-text("RSC scroll speech key")').last();
			const refresh = credCard.locator('button:has-text("Refresh")').first();
			if (await refresh.count()) { await refresh.click({ timeout: 8000 }); await sleep(2500); return 'refreshed'; }
			return 'no refresh button';
		});
		await step('speechPicker', async () => {
			const picker = page.locator('select.aas-speech-model-select').first();
			if (!(await picker.count())) { return 'no picker'; }
			await picker.selectOption({ label: 'tts-1' }).catch(async () => { await picker.selectOption('tts-1'); });
			await sleep(1000);
			return 'picked ' + (await picker.inputValue().catch(() => '?'));
		});
		await step('closeDialog', async () => { await page.locator('.aas-close').first().click({ timeout: 8000 }); await sleep(800); return 'closed by its close button'; });
		await h.shot('scroll-0-settings');
		speechReady = true;
		return { endpoint: fake.baseUrl, log, speechRequests: fake.asked.filter(a => a.kind === 'speech').length };
	};

	// --- the fake speech model first (the Read aloud step uses it) ---
	await rec('settingsFakeKey', () => pickSpeechModel());

	// --- 1. Read aloud on a PDF: the voice plays by itself, the page does not jump away ---
	await rec('readAloudKeepsPlace', async () => {
		// the voice is only made when a speech model is set: set it here too, so this step is right on its own
		// (RDR_SCROLL_ONLY=readAloudKeepsPlace) and not only after the step above
		const setup = speechReady ? undefined : await pickSpeechModel();
		await open(`${CODE}-0001`, 'book.pdf');
		await place(700);
		await sleep(3500); // the PDF pages render at this place
		const before = await look();
		// a REAL mouse selection of words of the PDF (its transparent text layer), then the menu on it
		const box = await page.locator('.reader-doc-content:visible').first().boundingBox();
		const x0 = box.x + Math.max(20, Math.round(box.width * 0.15)), y0 = box.y + Math.min(160, Math.round(box.height * 0.25));
		await page.mouse.move(x0, y0); await page.mouse.down();
		await page.mouse.move(x0 + Math.min(220, box.width - 30), y0 + 2, { steps: 12 }); await page.mouse.up();
		await sleep(400);
		const selected = await page.evaluate(() => { const s = getSelection(); return s && !s.isCollapsed ? s.toString().slice(0, 60) : null; });
		for (let i = 0; i < 4; i++) {
			await page.mouse.click(x0, y0, { button: 'right' }); await sleep(1200);
			const items = await menuItems();
			if (items.length) { await clickMenuItem('Read aloud'); break; }
			await sleep(1500);
		}
		await page.keyboard.press('Escape'); await sleep(300);
		// wait until the voice starts playing by itself (the row says so), at most 20 s
		let started = null;
		for (let i = 0; i < 40; i++) {
			started = await page.evaluate(() => {
				const rows = [...document.querySelectorAll('.reader-notes-list .reader-audio-clip')];
				const row = rows.find(r => r.getAttribute('data-reader-audio-started') === 'true');
				return row ? { rows: rows.length, draw: row.getAttribute('data-reader-audio-draw'), text: (row.querySelector('.reader-audio-text')?.textContent ?? '').slice(0, 60) } : null;
			});
			if (started) { break; }
			await sleep(500);
		}
		const after = await look();
		await h.shot('scroll-1-read-aloud');
		const right = !!started && after.page === before.page && after.doc === before.doc;
		return { right, selected, before, after, started, speechRequests: fake.asked.filter(a => a.kind === 'speech').length, speechSetup: setup ? setup.log : 'already set' };
	});

	// --- 2. switch to another ticket and back: page and PDF stay where they were ---
	await rec('tabSwitchKeepsPlace', async () => {
		await open(`${CODE}-0001`, 'book.pdf');
		await place(700);
		await sleep(1500); // the page change of this place is saved on the card
		const before = await look();
		await openTicket(`${CODE}-0002`); await sleep(2500);
		const other = await page.evaluate(() => { const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent); return p ? Math.round(p.scrollTop) : null; });
		await openTicket(`${CODE}-0001`); await sleep(4000);
		const after = await look();
		await h.shot('scroll-2-tab-back');
		const samePage = Math.abs(after.page - before.page) <= 2;
		const sameDocPage = after.label && before.label ? after.label === before.label : Math.abs(after.doc - before.doc) <= 150;
		return { right: samePage && sameDocPage, before, otherTicketPage: other, after, samePage, sameDocPage };
	});

	// --- 3. the wheel over the chat input also walks the ticket to its top ---
	await rec('wheelOverChat', async () => {
		await open(`${CODE}-0001`, 'book.pdf');
		await place(700);
		await sleep(3500);
		const start = await look();
		const box = await page.locator('.reader-chat-host:visible').first().boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + Math.min(120, box.height / 2));
		const seen = [];
		for (let k = 0; k < 24; k++) { await page.mouse.wheel(0, -120); await sleep(120); seen.push((await look()).page); }
		await h.shot('scroll-3-chat-to-top');
		const back = seen.filter((x, i) => i && x > seen[i - 1]).length;
		return { right: start.page > 100 && seen.at(-1) === 0 && !back, start: start.page, seen, pulledBack: back };
	});

	// --- 4. the scroll sequence itself (a diagnostic step): wheel up over the PDF while every scroll of the
	// ticket page, every wheel event and every DOM change of the card mount is recorded, so the pull-back of a
	// bug can be seen coming from the page re-draw or from the card itself ---
	await rec('scrollSequence', async () => {
		await open(`${CODE}-0001`, 'book.pdf');
		await place(700);
		await sleep(3500);
		await page.evaluate(() => {
			const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent);
			const doc = p.querySelector('.reader-doc-content');
			const mount = p.querySelector('.reader-widget').parentElement;
			const diag = { scrolls: [] as { t: number; top: number; doc: number }[], wheels: [] as { t: number; dy: number }[], muts: [] as { t: number; kind: string; added: number; removed: number }[], t0: performance.now() };
			(globalThis as unknown as { __diag: typeof diag }).__diag = diag;
			p.addEventListener('scroll', () => { diag.scrolls.push({ t: Math.round(performance.now() - diag.t0), top: Math.round(p.scrollTop), doc: Math.round(doc.scrollTop) }); }, { passive: true, capture: true });
			window.addEventListener('wheel', e => { diag.wheels.push({ t: Math.round(performance.now() - diag.t0), dy: (e as WheelEvent).deltaY }); }, { passive: true, capture: true });
			new MutationObserver(muts => { for (const m of muts) { diag.muts.push({ t: Math.round(performance.now() - diag.t0), kind: m.type, added: m.addedNodes.length, removed: m.removedNodes.length }); } }).observe(mount, { childList: true, subtree: false });
		});
		const box = await page.locator('.reader-doc-content:visible').first().boundingBox();
		await page.mouse.move(box.x + box.width / 2, box.y + Math.min(200, box.height / 2));
		for (let k = 0; k < 24; k++) { await page.mouse.wheel(0, -120); await sleep(120); }
		await sleep(500);
		const diag = await page.evaluate(() => (globalThis as unknown as { __diag: { scrolls: { t: number; top: number; doc: number }[]; wheels: { t: number; dy: number }[]; muts: { t: number; kind: string; added: number; removed: number }[] } }).__diag);
		await h.shot('scroll-4-sequence');
		const pages = diag.scrolls.map((s: { top: number }) => s.top);
		const monotone = pages.every((x: number, i: number) => i === 0 || x <= pages[i - 1]);
		return { right: monotone && pages.at(-1) === 0, monotone, end: pages.at(-1), wheels: diag.wheels.length, muts: diag.muts.length, scrolls: diag.scrolls };
	});

	// --- 5. the scrollbar itself (an INFO step, not a pass/fail one): the page scrollbar of the workbench is an
	// overlay scrollbar (0px wide, sbw 0) that Playwright's synthetic mouse and dragTo do not move in this test
	// environment, so the drag is recorded (the position before and after) and judged by eye in the screenshot;
	// the small-step rule of the scroll fix is what keeps a scrollbar drag from being pulled back ---
	await rec('scrollbarDrag', async () => {
		await open(`${CODE}-0001`, 'book.pdf');
		await place(700);
		await sleep(3500);
		const start = await look();
		const bar = await page.evaluate(() => {
			const p = [...document.querySelectorAll('.entity-detail-editor')].find(x => x.offsetParent);
			const w = p.querySelector('.reader-widget');
			const r = w.getBoundingClientRect(), pr = p.getBoundingClientRect();
			const thumbTop = pr.y + 10 + p.scrollTop / (p.scrollHeight - p.clientHeight) * (pr.height - 20);
			return { trackX: Math.round(pr.right - 8), y0: Math.round(thumbTop), y1: Math.round(pr.y + 20), sbw: p.offsetWidth - p.clientWidth };
		});
		await page.mouse.move(bar.trackX, bar.y0);
		await page.mouse.down();
		const steps = 8;
		for (let k = 1; k <= steps; k++) { await page.mouse.move(bar.trackX, bar.y0 + (bar.y1 - bar.y0) * (k / steps)); await sleep(80); }
		await page.mouse.up();
		await sleep(600);
		const after = await look();
		await h.shot('scroll-5-scrollbar-drag');
		return { info: true, note: 'overlay scrollbar: the synthetic drag does not move it here; read the position from the screenshot', start: start.page, after: after.page, track: bar };
	});
} catch (e) {
	console.log('ERROR', String(e?.stack ?? e).slice(0, 800));
	fail = 1;
} finally {
	await h?.stop().catch(() => { });
	await fake.close().catch(() => { });
	removeTempDirs([src]);
	console.log(`${fail ? 'FAIL' : 'DONE'} facts: ${path.join(resultsDir, 'facts.json')}`);
	setTimeout(() => process.exit(fail), 300);
}