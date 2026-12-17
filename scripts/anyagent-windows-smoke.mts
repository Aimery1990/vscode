/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// CI-180: smoke check of an installed AnyAgent on Windows (user setup), also usable on a source checkout on any OS.
// Made from the Linux check of CI-182 (scripts/anyagent-linux-smoke.mts on linux-package).
//
//   node scripts/anyagent-windows-smoke.mts --bin "%LOCALAPPDATA%\Programs\Any Agent\Any Agent.exe" --out <folder>
//   node scripts/anyagent-windows-smoke.mts --dev <repo root> --electron <electron binary> --out <folder>   (source run)
//
// The app starts with a temporary home folder (HOME, and on Windows USERPROFILE / APPDATA / LOCALAPPDATA), user data
// folder and extensions folder, so nothing of a real user is read or changed (~/.anyagent included). It checks: the window opens, the sign-in screen of a fresh profile shows, the Workspaces view, Agent Central
// and the Market (with the Python and Shell components) render, and the renderer log has no errors. Screenshots go to
// --out. Prints one line per check, `ALL PASS n/n` when everything passed, and a last line
// `RESULT {"ok":...,"total":n,"passed":n,"failed":[...]}`. Needs playwright-core: from this repo's node_modules or the
// folder in ANYAG_PLAYWRIGHT_DIR (e.g. `npm install --prefix /tmp/pw playwright-core`).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import type { ElectronApplication, Page } from 'playwright-core';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
const arg = (name: string): string | undefined => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const binPath = arg('--bin');
const devRoot = arg('--dev');
const electronPath = arg('--electron');
const outDir = path.resolve(arg('--out') || path.join(os.tmpdir(), `anyagent-smoke-${Date.now()}`));
const keep = args.includes('--keep');
if (!binPath && !(devRoot && electronPath)) {
	console.error('Usage: --bin <installed app binary> | --dev <repo root> --electron <electron binary>; optional --out <folder>');
	process.exit(2);
}

const pwDir = process.env.ANYAG_PLAYWRIGHT_DIR || repoRoot;
const require = createRequire(path.join(pwDir, 'package.json'));
const { _electron } = require('playwright-core') as typeof import('playwright-core');

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));
const results: { name: string; ok: boolean; detail: string }[] = [];
function check(name: string, ok: unknown, detail: unknown = ''): void {
	results.push({ name, ok: !!ok, detail: String(detail ?? '') });
	console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${String(detail).slice(0, 300)})` : ''}`);
}
async function waitFor<T>(fn: () => Promise<T | undefined> | T | undefined, timeoutMs: number, stepMs = 500): Promise<T | undefined> {
	const end = Date.now() + timeoutMs;
	for (; ;) {
		try { const v = await fn(); if (v) { return v; } } catch { /* retry */ }
		if (Date.now() > end) { return undefined; }
		await sleep(stepMs);
	}
}

// ---- isolated profile ----
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aas-'));
const home = path.join(root, 'home');
const userDataDir = path.join(root, 'udd');
const extensionsDir = path.join(root, 'ext');
const logsDir = path.join(root, 'logs');
for (const d of [home, path.join(userDataDir, 'User'), extensionsDir, logsDir, outDir]) { fs.mkdirSync(d, { recursive: true }); }
fs.writeFileSync(path.join(userDataDir, 'User', 'settings.json'), JSON.stringify({
	'window.restoreWindows': 'none', 'workbench.startupEditor': 'none', 'update.mode': 'none', 'telemetry.telemetryLevel': 'off',
	'workbench.tips.enabled': false, 'extensions.autoUpdate': false, 'window.titleBarStyle': 'custom', 'window.dialogStyle': 'custom'
}, null, 2));

const inherited = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(VSCODE_|ELECTRON_)/.test(k)));
const env: Record<string, string | undefined> = { ...inherited, HOME: home, XDG_CONFIG_HOME: path.join(home, '.config'), ELECTRON_ENABLE_LOGGING: '1' };
if (process.platform === 'win32') {
	for (const d of ['Roaming', 'Local']) { fs.mkdirSync(path.join(home, 'AppData', d), { recursive: true }); }
	Object.assign(env, { USERPROFILE: home, APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') });
}
if (devRoot) { Object.assign(env, { VSCODE_DEV: '1', VSCODE_CLI: '1', VSCODE_SKIP_PRELAUNCH: '1', NODE_ENV: 'development' }); }
const appArgs = [
	...(devRoot ? [devRoot] : []),
	'--skip-release-notes', '--skip-welcome', '--disable-telemetry', '--disable-updates', '--disable-workspace-trust', '--new-window',
	`--user-data-dir=${userDataDir}`, `--extensions-dir=${extensionsDir}`, `--logsPath=${logsDir}`, '--use-inmemory-secretstorage',
	...(process.env.ANYAG_SMOKE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])
];

let app: ElectronApplication | undefined;
let page: Page | undefined;
const consoleErrors: string[] = [];
try {
	const t0 = Date.now();
	app = await _electron.launch({ executablePath: (binPath || electronPath)!, args: appArgs, env, cwd: devRoot || home, timeout: 180000 });
	if (process.platform === 'darwin' && process.env.ANYAG_AUTOTEST_VISIBLE !== '1') {
		// a check run on a developer's Mac stays out of the way (transparent, never focused, no Dock icon, muted)
		await app.evaluate(({ app: a, BrowserWindow }) => {
			const quiet = (w: import('electron').BrowserWindow) => { try { w.webContents.setAudioMuted(true); w.setOpacity(0); w.setIgnoreMouseEvents(true); w.setFocusable(false); w.blur(); } catch { } };
			try { a.dock?.hide(); } catch { }
			BrowserWindow.getAllWindows().forEach(quiet);
			a.on('browser-window-created', (_e: unknown, w: import('electron').BrowserWindow) => { quiet(w); w.once('show', () => quiet(w)); });
		}).catch(() => { });
	}
	page = app.windows()[0] || await app.waitForEvent('window', { timeout: 180000 });
	const p = page;
	p.on('console', m => { if (m.type() === 'error') { consoleErrors.push(m.text()); } });
	p.on('pageerror', e => consoleErrors.push(`[pageerror] ${e.message}`));
	await p.waitForSelector('.monaco-workbench', { timeout: 180000 });
	check('1. the window opens and the workbench loads', true, `${Math.round((Date.now() - t0) / 1000)} s`);
	await p.setViewportSize?.({ width: 1440, height: 900 }).catch(() => { });
	await sleep(4000);

	const info = await app.evaluate(({ app: a }) => ({ name: a.getName(), version: a.getVersion(), platform: process.platform }));
	const appHome = await app.evaluate(() => process.getBuiltinModule('os').homedir());
	check('2b. the app uses the temporary home folder (no real user data)', path.resolve(appHome) === path.resolve(home), appHome);
	const title = await p.title();
	// a source run takes its name from package.json (code-oss-dev); the window title names the product in both cases
	check('2. the app calls itself Any Agent', (devRoot || info.name === 'Any Agent') && /Any Agent/.test(title), `${JSON.stringify(info)} title "${title}"`);

	// a fresh profile has no account: the sign-in screen shows
	const signIn = await waitFor(() => p.locator('.anyagent-signin-modal-overlay').count(), 60000);
	await p.screenshot({ path: path.join(outDir, '01_start_sign_in.png') });
	check('3. a fresh profile shows the sign-in screen', !!signIn, signIn ? '' : 'no .anyagent-signin-modal-overlay');
	// the sign-in screen is taken out of the page (only in this test instance) to look at the views behind it
	await p.evaluate(() => {
		const kill = () => document.querySelectorAll('.anyagent-signin-modal-overlay').forEach(e => e.remove());
		kill();
		new MutationObserver(kill).observe(document.body, { childList: true, subtree: true });
	});

	const activity = (label: string) => p.locator(`.activitybar .action-label[aria-label^="${label}"]`).first();
	// Workspaces view
	await activity('Workspaces').click({ timeout: 15000 }).catch(() => { });
	const wsView = await waitFor(async () => {
		const title = await p.locator('.part.sidebar .composite.title h2, .part.sidebar .title-label h2').first().textContent().catch(() => '');
		return /workspaces/i.test(title || '') ? title : undefined;
	}, 20000);
	await p.screenshot({ path: path.join(outDir, '02_workspaces.png') });
	check('4. the Workspaces view opens', !!wsView, wsView || 'side bar title is not Workspaces');

	// Agent Central in the side bar (command palette: Ctrl+Shift+P on Windows / Linux, Cmd+Shift+P on macOS)
	const mod = process.platform === 'darwin' ? 'Meta' : 'Control';
	await p.keyboard.press('Escape');
	await p.keyboard.press(`${mod}+Shift+P`);
	const input = p.locator('.quick-input-widget input');
	await input.waitFor({ state: 'visible', timeout: 15000 });
	await input.fill('>Open Agent Central in the Side Bar');
	await sleep(800);
	await p.keyboard.press('Enter');
	const chat = await waitFor(async () => {
		const n = await p.locator('.part.auxiliarybar textarea, .part.auxiliarybar [contenteditable="true"]').count();
		const label = await p.locator('.part.auxiliarybar').first().innerText().catch(() => '');
		return n > 0 && /Agent Central|AnyAgent/i.test(label) ? `${n} input(s)` : undefined;
	}, 20000);
	await p.screenshot({ path: path.join(outDir, '03_agent_central.png') });
	check('5. Agent Central opens with a message box', !!chat, chat || 'no input in the secondary side bar');

	// Market lists the built-in components (Python and Shell among them)
	await p.keyboard.press('Escape');
	await activity('Market').click({ timeout: 15000 }).catch(() => { });
	const market = await waitFor(async () => {
		const types = await p.locator('.anyag-mkt .anyag-mkt-components .anyag-mkt-item').evaluateAll(els => els.map(e => e.getAttribute('data-type')));
		return types.length >= 5 ? types : undefined;
	}, 20000);
	await p.screenshot({ path: path.join(outDir, '04_market.png') });
	check('6. the Market lists components', !!market, market ? `${market.length} components` : 'no Market items');
	check('7. the Market has the Python and Shell components', !!market && market.includes('python') && market.includes('shell'), market ? market.join(',') : '');

	// renderer log + console: no errors
	await sleep(1500);
	const logErrors: string[] = [];
	const walk = (d: string): void => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) { walk(p); } else if (/renderer.*\.log$/.test(f.name)) { logErrors.push(...fs.readFileSync(p, 'utf8').split(/\r?\n/).filter(l => l.includes('[error]'))); } } };
	try { walk(logsDir); } catch { /* no logs */ }
	// A fresh profile has no signed-in account: the sign-in providers time out. These lines are expected here and are
	// listed, not counted; every other [error] line fails the check.
	const expected = /Timed out waiting for authentication provider '[a-z-]+' to register/;
	const unexpected = logErrors.filter(l => !expected.test(l));
	console.log(`renderer [error] lines: ${logErrors.length} (${logErrors.length - unexpected.length} expected sign-in timeouts of a signed-out profile)`);
	unexpected.forEach(l => console.log(`  ${l.slice(0, 400)}`));
	check('8. no unexpected errors in the renderer log', unexpected.length === 0, unexpected.slice(0, 5).join(' | '));
	check('9. no uncaught page errors', !consoleErrors.some(e => e.startsWith('[pageerror]')), consoleErrors.filter(e => e.startsWith('[pageerror]')).slice(0, 5).join(' | '));
} catch (e) {
	check('the smoke run finished without an exception', false, (e as Error)?.stack || e);
	if (page) { await page.screenshot({ path: path.join(outDir, '99_error.png') }).catch(() => { }); }
} finally {
	if (app) { await Promise.race([app.close().catch(() => { }), sleep(15000)]); try { app.process()?.kill('SIGKILL'); } catch { } }
	if (!keep) {
		await sleep(2000); // Windows: the app must release its files before the folder can be removed
		try { fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 1000 }); } catch (e) { console.log(`could not remove ${root}: ${(e as Error)?.message}`); }
	}
}

const passed = results.filter(r => r.ok).length;
const failed = results.filter(r => !r.ok).map(r => r.name);
if (!failed.length) { console.log(`ALL PASS ${passed}/${results.length}`); }
console.log(`Screenshots: ${outDir}`);
console.log(`RESULT ${JSON.stringify({ ok: failed.length === 0, total: results.length, passed, failed })}`);
process.exit(failed.length ? 1 : 0);
