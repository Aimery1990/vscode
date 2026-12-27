/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// T8 check of the Reader document view unit test, run as ONE FILE with a bare node:
//
//   cd <reader repo> && node scripts/reader/reader_t8_unit_view_check.mjs
//
// It records facts only, it does not judge. It runs the compiled document view test with the project's own
// unit test entry (`node test/unit/node/index.js --runGlob ...`), waits for it to end on its own (a hard
// timeout so it can never hang) and writes what the run reported: the exit code, the counts of the test
// summary, the name of every test that passed or failed and the first lines of the failure output. The log
// filter keeps the lines of the reader component AND of scripts/reader, so one run shows both sides of the
// check. Results go to scripts/anyag_autotest/results/reader_review/unit-view/ as facts.json plus unit.log.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const REPO = process.env.RDR_REPO || '/Users/aimery/repos/any_agent_wt/reader';
const RESULTS = '/Users/aimery/repos/jobs/any_agent_202607/scripts/anyag_autotest/results/reader_review/unit-view';
const TEST_FILE = 'out/vs/workbench/contrib/reader/test/browser/readerDocumentView.test.js';
const RUN_GLOB = 'vs/workbench/contrib/reader/test/browser/readerDocumentView.test.js'; // the project's own unit test entry
const HARD_TIMEOUT_MS = 180000; // the command ends by itself, whatever happens

fs.mkdirSync(RESULTS, { recursive: true });
const facts = {
	repo: REPO,
	testFile: TEST_FILE,
	exitCode: null,
	timedOut: false,
	counts: {},
	passed: [],
	failed: [],
	failures: [],
	logLines: 0
};

const child = spawn(process.execPath, ['test/unit/node/index.js', '--runGlob', RUN_GLOB], { cwd: REPO, stdio: ['ignore', 'pipe', 'pipe'] });
let timedOut = false;
const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, HARD_TIMEOUT_MS);
const out = [];
child.stdout.on('data', chunk => out.push(String(chunk)));
child.stderr.on('data', chunk => out.push(String(chunk)));

const code = await new Promise(resolve => child.on('close', c => resolve(c)));
clearTimeout(timer);
const text = out.join('');
const lines = text.split('\n');
facts.exitCode = code;
facts.timedOut = timedOut;
facts.logLines = lines.length;

// the node:test summary (the summary lines of `node --test`)
for (const line of lines) {
	// allow-any-unicode-next-line
	const m = /^ℹ\s+(tests|suites|pass|fail|cancelled|skipped|todo|duration_ms)\s+(.+)$/.exec(line.trim());
	if (m) {
		facts.counts[m[1]] = m[2].trim();
	}
}
// every test line, kept when it is from the reader component or from scripts/reader
for (const line of lines) {
	const trimmed = line.trim();
	const isReader = /reader/i.test(trimmed) || /scripts\/reader/.test(trimmed);
	if (!isReader) {
		continue;
	}
	// allow-any-unicode-next-line
	if (/^\s*(✔|ok)\s/.test(trimmed)) {
		facts.passed.push(trimmed.replace(/^\s*(✔|ok)\s*/, ''));
		// allow-any-unicode-next-line
	} else if (/^\s*(✖|not ok)\s/.test(trimmed)) {
		// allow-any-unicode-next-line
		facts.failed.push(trimmed.replace(/^\s*(✖|not ok)\s*/, ''));
	}
}
// the first lines of each failure block (the runner prints them after "failing tests:")
const atFailures = lines.findIndex(l => /failing tests:/.test(l));
if (atFailures >= 0) {
	for (const line of lines.slice(atFailures + 1, atFailures + 40)) {
		if (line.trim()) {
			facts.failures.push(line.trim());
		}
	}
}

fs.writeFileSync(path.join(RESULTS, 'unit.log'), text);
fs.writeFileSync(path.join(RESULTS, 'facts.json'), JSON.stringify(facts, null, 2));
console.log(`exit code: ${facts.exitCode}${facts.timedOut ? ' (timed out, killed)' : ''}`);
console.log(`tests ${facts.counts['tests'] ?? '?'}  pass ${facts.counts['pass'] ?? '?'}  fail ${facts.counts['fail'] ?? '?'}`);
for (const name of facts.passed) { console.log(`  pass  ${name}`); }
for (const name of facts.failed) { console.log(`  FAIL  ${name}`); }
for (const line of facts.failures.slice(0, 6)) { console.log(`  ${line}`); }
console.log(`results: ${RESULTS}`);
process.exit(facts.exitCode === 0 && facts.counts['fail'] === '0' ? 0 : 1);
