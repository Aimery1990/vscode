/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

//@ts-check
'use strict';

process.env.MOCHA_COLORS = '1'; // Force colors (note that this must come before any mocha imports)

import * as assert from 'assert';
import Mocha from 'mocha';
import * as path from 'path';
import * as fs from 'fs';
import glob from 'glob';
import minimatch from 'minimatch';
import minimist from 'minimist';
import * as module from 'module';
import { fileURLToPath, pathToFileURL } from 'url';
import semver from 'semver';

/**
 * @type {{ build: boolean; run: string; runGlob: string; coverage: boolean; help: boolean; coverageFormats: string | string[]; coveragePath: string; }}
 */
const args = minimist(process.argv.slice(2), {
	boolean: ['build', 'coverage', 'help'],
	string: ['run', 'coveragePath', 'coverageFormats'],
	alias: {
		h: 'help'
	},
	default: {
		build: false,
		coverage: false,
		help: false
	},
	description: {
		build: 'Run from out-build',
		run: 'Run a single file',
		coverage: 'Generate a coverage report',
		coveragePath: 'Path to coverage report to generate',
		coverageFormats: 'Coverage formats to generate',
		help: 'Show help'
	}
});

if (args.help) {
	console.log(`Usage: node test/unit/node/index [options]

Options:
--build          Run from out-build
--run <file>     Run a single file
--coverage       Generate a coverage report
--help           Show help`);
	process.exit(0);
}

const TEST_GLOB = '**/test/**/*.test.js';

const excludeGlobs = [
	'**/{browser,electron-browser,electron-main,electron-utility}/**/*.test.js',
	'**/vs/platform/environment/test/node/nativeModules.test.js', // native modules are compiled against Electron and this test would fail with node.js
	'**/vs/base/parts/storage/test/node/storage.test.js', // same as above, due to direct dependency to sqlite native module
	'**/vs/workbench/contrib/testing/test/**', // flaky (https://github.com/microsoft/vscode/issues/137853)
	'**/vs/sessions/test/web.test.js', // web-only E2E test that imports CSS — cannot run in Node
	'**/vs/workbench/contrib/customModules/test/browser/*.test.js', // browser-layer tests: import modules with a real `window` and CSS imports — run in the browser test page (test/unit/browser)
	'**/vs/workbench/contrib/workspacesExplorer/test/browser/*.test.js', // browser-layer tests: import modules with a real `window` and CSS imports — run in the browser test page (test/unit/browser)
];

const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const out = args.build ? 'out-build' : 'out';
const src = path.join(REPO_ROOT, out);
const baseUrl = pathToFileURL(src);

//@ts-ignore
const requiredNodeVersion = semver.parse(/^target="(.*)"$/m.exec(fs.readFileSync(path.join(REPO_ROOT, 'remote', '.npmrc'), 'utf8'))[1]);
const currentNodeVersion = semver.parse(process.version);
//@ts-ignore
if (currentNodeVersion?.major < requiredNodeVersion?.major) {
	console.error(`node.js unit tests require a major node.js version of ${requiredNodeVersion?.major} (your version is: ${currentNodeVersion?.major})`);
	process.exit(1);
}

/**
 * UI-178 Reader: a tiny window stand-in for the Node unit-test process, modelled on
 * src/vs/workbench/contrib/reader/test/browser/nodeWindowShim.ts. A bare Node has no `window`,
 * `document` or `HTMLElement`, while the browser-layer code under test reads `base/browser/window.js`
 * (`const mainWindow = window`) and creates elements at import time. ESM runs every static import
 * before any statement of the importing file, so the stand-in has to be in place before the first
 * test module is imported. Under a browser test page the real `window` is already there and nothing
 * is changed.
 */
function ensureNodeWindowShim() {
	const g = globalThis;
	if (typeof g.window === 'object' && g.window !== null) {
		return; // a real window is already there (a browser test page)
	}
	const w = g;
	w.window = w; // mainWindow = window, so globalThis stands in for the window object
	// base/browser/dom.js reads mainWindow.location.href at import time; a file:// href is enough for a test
	w.location ??= { href: 'file:///vscode-test/', protocol: 'file:', host: '', hostname: '', pathname: '/vscode-test/', search: '', hash: '' };
	// a little of the document, so the code that appends nodes has something to work on
	if (typeof w.document !== 'object' || w.document === null) {
		w.document = {
			body: { appendChild: () => undefined, removeChild: () => undefined },
			createElement: tag => new w.HTMLElement(tag),
			querySelector: () => null, querySelectorAll: () => [], addEventListener: () => undefined, removeEventListener: () => undefined
		};
	}
	// a stand-in HTMLElement with the bits the browser code touches at import / render time
	if (typeof w.HTMLElement !== 'function') {
		w.HTMLElement = class HTMLElement {
			constructor(tag) {
				this.tagName = String(tag).toUpperCase();
				this.style = new Proxy({
					setProperty: (name, value) => { this.attributes['style:' + String(name)] = String(value); },
					getPropertyValue: name => this.attributes['style:' + String(name)] ?? '',
					removeProperty: name => { delete this.attributes['style:' + String(name)]; }
				}, { get: (t, k) => (k in t ? t[k] : ''), set: (t, k, v) => { t[k] = v; return true; } });
				this.className = '';
				this.title = '';
				this.id = '';
				this.children = [];
				this.childNodes = [];
				this.dataset = {};
				this.attributes = {};
				this.textContent = '';
				this.value = '';
				this.checked = false;
				this.disabled = false;
				this.parentNode = null;
				this.firstChild = null;
				this.lastChild = null;
				this.isConnected = true;
				// a select carries its options; Array.from(select.options) must work (updateEffort does it)
				Object.defineProperty(this, 'options', { get: () => this.children.filter(c => c && c.tagName === 'OPTION'), set: v => { this.__options = v; }, configurable: true });
				const self = this;
				this.classList = {
					add(...names) { for (const n of names) { if (!self._classList().has(n)) { self._classList().add(n); } } },
					remove(...names) { for (const n of names) { self._classList().delete(n); } },
					toggle(name, force) { const s = self._classList(); const on = force === undefined ? !s.has(name) : !!force; if (on) { s.add(name); } else { s.delete(name); } return on; },
					contains(name) { return self._classList().has(name); },
					replace(oldName, newName) { const s = self._classList(); if (s.delete(oldName)) { s.add(newName); } }
				};
			}
			_classList() {
				if (!this.__classList) {
					this.__classList = new Set(String(this.className || '').split(/\s+/).filter(Boolean));
				}
				return this.__classList;
			}
			setAttribute(name, value) { this.attributes[name] = String(value); }
			getAttribute(name) { return this.attributes[name] ?? null; }
			removeAttribute(name) { delete this.attributes[name]; }
			hasAttribute(name) { return name in this.attributes; }
			toggleAttribute(name, force) {
				const on = force === undefined ? !(name in this.attributes) : !!force;
				if (on) { this.setAttribute(name, ''); } else { this.removeAttribute(name); }
				return on;
			}
			appendChild(child) {
				// a string child becomes a small text-node stand-in (the emmet helper appends strings)
				const node = (child === null || child === undefined) ? null
					: (typeof child === 'string' || typeof child === 'number') ? { nodeType: 3, textContent: String(child), parentNode: this }
					: child;
				this.children.push(node);
				this.childNodes.push(node);
				this.lastChild = node;
				this.firstChild ??= node;
				if (node && typeof node === 'object') {
					node.parentNode = this;
				}
				return node;
			}
			insertBefore(child, ref) {
				const node = (child === null || child === undefined) ? null
					: (typeof child === 'string' || typeof child === 'number') ? { nodeType: 3, textContent: String(child), parentNode: this }
					: child;
				const at = this.children.indexOf(ref);
				if (at >= 0) { this.children.splice(at, 0, node); } else { this.children.push(node); }
				this.childNodes = [...this.children];
				if (node && typeof node === 'object') {
					node.parentNode = this;
				}
				this.firstChild = this.children[0] ?? null;
				this.lastChild = this.children[this.children.length - 1] ?? null;
				return node;
			}
			remove() {
				if (this.parentNode) {
					const at = this.parentNode.children.indexOf(this);
					if (at >= 0) { this.parentNode.children.splice(at, 1); }
					this.parentNode.childNodes = [...this.parentNode.children];
					this.parentNode = null;
				}
				this.isConnected = false;
			}
			append(...nodes) { for (const n of nodes) { this.appendChild(n); } }
			prepend(...nodes) { for (const n of nodes.reverse()) { this.insertBefore(n, this.firstChild); } }
			replaceChildren(...nodes) { this.children = []; this.childNodes = []; this.firstChild = null; this.lastChild = null; for (const n of nodes) { this.appendChild(n); } }
			replaceWith(...nodes) { if (this.parentNode) { for (const n of nodes.reverse()) { this.parentNode.insertBefore(n, this); } } this.parentNode = null; }
			querySelector() { return null; }
			querySelectorAll() { return []; }
			getElementsByTagName() { return []; }
			getElementsByClassName() { return []; }
			addEventListener() { }
			removeEventListener() { }
			dispatchEvent() { return true; }
			focus() { }
			blur() { }
			click() { }
			scrollIntoView() { }
			getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, x: 0, y: 0 }; }
			get offsetWidth() { return 0; }
			get offsetHeight() { return 0; }
			get clientWidth() { return 0; }
			get clientHeight() { return 0; }
			get scrollWidth() { return 0; }
			get scrollHeight() { return 0; }
			set scrollTop(_v) { }
			get scrollTop() { return 0; }
			set scrollLeft(_v) { }
			get scrollLeft() { return 0; }
		};
	}
	// ...and registers it with customElements.get / .define at import time
	if (typeof w.customElements !== 'object' || w.customElements === null) {
		w.customElements = { get: () => undefined, define: () => undefined, whenDefined: () => Promise.resolve() };
	}
	// the DOM classes a browser-layer module extends or reads at import time (e.g. terminal.js does
	// `class TerminalLinkQuickPickEvent extends MouseEvent`)
	const eventClasses = ['Event', 'MouseEvent', 'KeyboardEvent', 'CustomEvent', 'UIEvent', 'WheelEvent', 'PointerEvent', 'TouchEvent', 'InputEvent', 'FocusEvent', 'AnimationEvent', 'TransitionEvent'];
	for (const name of eventClasses) {
		if (typeof w[name] !== 'function') {
			w[name] = class extends (w.Event ?? class Event { }) { };
		}
	}
	if (typeof w.getComputedStyle !== 'function') {
		w.getComputedStyle = () => ({ getPropertyValue: () => '' });
	}
	if (typeof w.matchMedia !== 'function') {
		w.matchMedia = () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined });
	}
	if (typeof w.requestAnimationFrame !== 'function') {
		w.requestAnimationFrame = cb => setTimeout(() => cb(Date.now()), 16);
		w.cancelAnimationFrame = id => clearTimeout(id);
	}
	if (typeof w.ResizeObserver !== 'function') {
		w.ResizeObserver = class ResizeObserver { observe() { } unobserve() { } disconnect() { } };
	}
	if (typeof w.IntersectionObserver !== 'function') {
		w.IntersectionObserver = class IntersectionObserver { observe() { } unobserve() { } disconnect() { } };
	}
	if (typeof w.MutationObserver !== 'function') {
		w.MutationObserver = class MutationObserver { observe() { } disconnect() { } };
	}
	if (typeof w.performance !== 'object' || w.performance === null) {
		w.performance = { now: () => Date.now() };
	}
}
ensureNodeWindowShim();

/**
 * UI-178 Reader: Node has no loader for a `.css` import (ERR_UNKNOWN_FILE_EXTENSION). The browser
 * code imports its stylesheet next to the logic (`import './media/x.css'`), so the Node unit-test
 * process registers a tiny load hook for `.css` BEFORE the first test module is imported: the
 * stylesheet content becomes an empty text module and the import resolves. A real browser test page
 * already handles CSS through its own pipeline; this only touches the Node process.
 */
function ensureNodeCssLoader() {
	if (globalThis.__vscodeCssLoaderRegistered) {
		return; // registered once
	}
	globalThis.__vscodeCssLoaderRegistered = true;
	// Node 24 module.register(specifier, parentURL): the hooks live in a module (a data: URL here), so
	// the whole css resolve/load hook module is written as one data: URL and registered from index.js
	const hooksSource = [
		'export const resolve = (specifier, context, nextResolve) => {',
		'\tif (/\\.css$/i.test(specifier)) {',
		'\t\treturn { url: \'data:text/javascript,export%20default%20%27%27%3B\', shortCircuit: true };',
		'\t}',
		'\treturn nextResolve(specifier, context);',
		'};',
		'export const load = (url, context, nextLoad) => {',
		'\tif (/\\.css$/i.test(url)) {',
		'\t\treturn { format: \'data\', source: \'export default \;\n\', shortCircuit: true };',
		'\t}',
		'\treturn nextLoad(url, context);',
		'};'
	].join('\n');
	const hooksUrl = 'data:text/javascript,' + encodeURIComponent(hooksSource);
	module.register(hooksUrl, String(import.meta.url));
}
ensureNodeCssLoader();

function main() {

	// VSCODE_GLOBALS: package/product.json
	const _require = module.createRequire(import.meta.url);
	globalThis._VSCODE_PRODUCT_JSON = _require(`${REPO_ROOT}/product.json`);
	globalThis._VSCODE_PACKAGE_JSON = _require(`${REPO_ROOT}/package.json`);

	// VSCODE_GLOBALS: file root
	globalThis._VSCODE_FILE_ROOT = baseUrl.href;

	if (args.build) {
		// when running from `out-build`, ensure to load the default
		// messages file, because all `nls.localize` calls have their
		// english values removed and replaced by an index.
		globalThis._VSCODE_NLS_MESSAGES = _require(`${REPO_ROOT}/${out}/nls.messages.json`);
	}

	// Test file operations that are common across platforms. Used for test infra, namely snapshot tests
	Object.assign(globalThis, {
		// __analyzeSnapshotInTests: takeSnapshotAndCountClasses,
		__readFileInTests: (/** @type {string} */ path) => fs.promises.readFile(path, 'utf-8'),
		__writeFileInTests: (/** @type {string} */ path, /** @type {BufferEncoding} */ contents) => fs.promises.writeFile(path, contents),
		__readDirInTests: (/** @type {string} */ path) => fs.promises.readdir(path),
		__unlinkInTests: (/** @type {string} */ path) => fs.promises.unlink(path),
		__mkdirPInTests: (/** @type {string} */ path) => fs.promises.mkdir(path, { recursive: true }),
	});

	// Configure Node.js diagnostic reports for crash investigation.
	// Reports are written to .build/crashes so the existing CI artifact
	// collection picks them up alongside Electron crash dumps.
	const crashDir = path.join(REPO_ROOT, '.build', 'crashes');
	fs.mkdirSync(crashDir, { recursive: true });
	if (process.report) {
		process.report.directory = crashDir;
		process.report.reportOnFatalError = true;
		process.report.reportOnUncaughtException = true;
	}

	process.on('uncaughtException', function(e) {
		console.error(e.stack || e);
	});

	process.on('unhandledRejection', function(reason) {
		console.error('Unhandled promise rejection:');
		console.error(reason && (/** @type {Error} */ (reason)).stack || reason);
	});

	/**
	 * @param modules
	 * @param onLoad
	 * @param onError
	 */
	const loader = function(modules, onLoad, onError) {
		const loads = modules.map(mod => import(`${baseUrl}/${mod}.js`).catch(err => {
			console.error(`FAILED to load ${mod} as ${baseUrl}/${mod}.js`);
			throw err;
		}));
		Promise.all(loads).then(onLoad, onError);
	};


	let didErr = false;
	const write = process.stderr.write;
	process.stderr.write = function(...args) {
		didErr = didErr || !!args[0];
		return write.apply(process.stderr, args);
	};


	const runner = new Mocha({
		ui: 'tdd'
	});

	/**
	 * @param modules
	 */
	async function loadModules(modules) {
		for (const file of modules) {
			runner.suite.emit(Mocha.Suite.constants.EVENT_FILE_PRE_REQUIRE, globalThis, file, runner);
			const m = await new Promise((resolve, reject) => loader([file], resolve, reject));
			runner.suite.emit(Mocha.Suite.constants.EVENT_FILE_REQUIRE, m, file, runner);
			runner.suite.emit(Mocha.Suite.constants.EVENT_FILE_POST_REQUIRE, globalThis, file, runner);
		}
	}

	/** @type { null|((callback:(err:any)=>void)=>void) } */
	let loadFunc = null;

	if (args.runGlob) {
		loadFunc = (cb) => {
			const doRun = /** @param tests */(tests) => {
				const modulesToLoad = tests.map(test => {
					if (path.isAbsolute(test)) {
						test = path.relative(src, path.resolve(test));
					}

					return test.replace(/(\.js)|(\.d\.ts)|(\.js\.map)$/, '');
				});
				loadModules(modulesToLoad).then(() => cb(null), cb);
			};

			glob(args.runGlob, { cwd: src }, function(err, files) { doRun(files); });
		};
	} else if (args.run) {
		const tests = (typeof args.run === 'string') ? [args.run] : args.run;
		const modulesToLoad = tests.map(function(test) {
			test = test.replace(/^src/, 'out');
			test = test.replace(/\.ts$/, '.js');
			return path.relative(src, path.resolve(test)).replace(/(\.js)|(\.js\.map)$/, '').replace(/\\/g, '/');
		});
		loadFunc = (cb) => {
			loadModules(modulesToLoad).then(() => cb(null), cb);
		};
	} else {
		loadFunc = (cb) => {
			glob(TEST_GLOB, { cwd: src }, function(err, files) {
				/** @type {string[]} */
				const modules = [];
				for (const file of files) {
					if (!excludeGlobs.some(excludeGlob => minimatch(file, excludeGlob))) {
						modules.push(file.replace(/\.js$/, ''));
					}
				}
				loadModules(modules).then(() => cb(null), cb);
			});
		};
	}

	loadFunc(function(err) {
		if (err) {
			console.error(err);
			return process.exit(1);
		}

		process.stderr.write = write;

		if (!args.run && !args.runGlob) {
			// set up last test
			Mocha.suite('Loader', function() {
				test('should not explode while loading', function() {
					assert.ok(!didErr, `should not explode while loading: ${didErr}`);
				});
			});
		}

		// report failing test for every unexpected error during any of the tests
		const unexpectedErrors = [];
		Mocha.suite('Errors', function() {
			test('should not have unexpected errors in tests', function() {
				if (unexpectedErrors.length) {
					unexpectedErrors.forEach(function(stack) {
						console.error('');
						console.error(stack);
					});

					assert.ok(false);
				}
			});
		});

		// replace the default unexpected error handler to be useful during tests
		import(`${baseUrl}/vs/base/common/errors.js`).then(errors => {
			errors.setUnexpectedErrorHandler(function(err) {
				const stack = (err && err.stack) || (new Error().stack);
				unexpectedErrors.push((err && err.message ? err.message : err) + '\n' + stack);
			});

			// fire up mocha
			runner.run(failures => process.exit(failures ? 1 : 0));
		});
	});
}

main();
