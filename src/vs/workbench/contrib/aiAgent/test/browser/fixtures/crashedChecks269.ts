/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** One step of a real run: `said`: the agent's own check of it, given with the next call. */
export interface IRecordedStep {
	readonly no: number;
	readonly item: number;
	readonly tool: 'anyagent_run_command' | 'anyagent_write_file' | 'anyagent_edit_file';
	readonly args: Record<string, unknown>;
	readonly expect: string;
	readonly result: Record<string, unknown>;
	readonly said: 'met' | 'partly' | 'not';
}

const RUN = 'anyagent_run_command';
const check = (n: string) => `cd /proj/.tmp-test && export PATH="/usr/local/bin:$PATH" && APP_DIR=/proj node only_check.mjs dark > /tmp/only_out${n}.txt 2>&1; echo "EXIT=$?"; cat /tmp/only_out${n}.txt | head -20`;
const wait = (n: string) => `sleep 200; echo "===OUT===" ; cat /tmp/only_out${n}.txt 2>/dev/null | head -25; echo "===PROC==="; pgrep -fl "only_check" | head -2; ls -la /proj/results/ 2>/dev/null`;
const started = (id: string, command: string) => ({ success: true, background_id: id, command, status: 'running in the background', running_for_sec: 2, time_limit_sec: 660, output_file: `/tmp/anyagent-output/${id}.log`, stdout: '', stderr: '', next: `Go on with other work. Later: background_id "${id}" with wait_sec waits for its end.` });
const ended = (command: string, stdout: string, bg?: string) => ({ success: true, command, cwd: '/proj', exit_code: 0, status: 'succeeded', duration_ms: 200062, stdout, stderr: '', output_size: 'stdout 360 bytes, stderr 0 bytes', ...(bg ? { background_ended: `${bg} (exit code 0): see it with background_id.` } : {}) });
// what every start of this app prints, also when all is well
const NOISE = 'CONSOLE: ["[log] Started initializing extensions in file:///tmp/app-1798097696745/ext","[error] Error: Activating extension \'auth\' failed: Cannot find module \'/proj/extensions/auth/out/extension.js\'"]';
const CLOSED = `PDF_FACTS: {"evaluateError":"Error: page.evaluate: Target page, context or browser has been closed"}\n${NOISE}\nTRUSTED_ERRORS: []\ntemp /tmp/only-iEwST3 (28K) removed: true\n===PROC===\n-rw-r--r-- 1 u staff 3609 facts.json\n`;

/** Steps 37 to 49 of the run of 2026-12-24, shortened, with neutral names. The program under test crashes when a PDF is opened. */
export const CRASHED_CHECKS: readonly IRecordedStep[] = [
	{ no: 37, item: 1, tool: 'anyagent_write_file', args: { path: '/proj/.tmp-test/only_check.mjs' }, expect: 'the script is written', result: { success: true, path: '/proj/.tmp-test/only_check.mjs', action: 'created' }, said: 'met' },
	{ no: 38, item: 1, tool: RUN, args: { command: check(''), timeout_sec: 240 }, expect: 'the check ends with page counts above 0', result: { success: false, error: 'Not started: the time limit of 240 s is likely too short. In this run node: more than 420 s (it was stopped at its limit).' }, said: 'not' },
	{ no: 39, item: 1, tool: RUN, args: { command: check(''), background: true }, expect: 'it runs in the background, no errors', result: started('bg1', check('')), said: 'met' },
	{ no: 40, item: 1, tool: RUN, args: { command: wait('') }, expect: 'page counts above 0, no TrustedScriptURL errors', result: ended(wait(''), '===OUT===\nFAILED Error: page.evaluate: Target crashed \ntemp /tmp/only-1wCgFL (28K) removed: true\n===PROC===\n-rw-r--r-- 1 u staff 30332 console.log\n', 'bg1'), said: 'partly' },
	{ no: 41, item: 1, tool: RUN, args: { command: 'L="/proj/results/console.log"; grep -n "pdfjs\\|crash\\|Error" "$L" | tail -30; tail -c 1500 "$L"' }, expect: 'why the renderer crashed', result: ended('grep console.log', '25:[error] Error: Activating extension \'auth\' failed\n[log] TextLayerRender'), said: 'met' },
	{ no: 42, item: 1, tool: 'anyagent_edit_file', args: { path: '/proj/.tmp-test/only_check.mjs' }, expect: 'small evaluates with a retry', result: { success: true, path: '/proj/.tmp-test/only_check.mjs', replaced: 1 }, said: 'met' },
	{ no: 43, item: 1, tool: RUN, args: { command: check('2'), background: true }, expect: 'page counts above 0 and a screenshot', result: started('bg2', check('2')), said: 'met' },
	{ no: 44, item: 1, tool: RUN, args: { command: wait('2') }, expect: 'page counts above 0', result: ended(wait('2'), CLOSED, 'bg2'), said: 'partly' },
	{ no: 45, item: 1, tool: RUN, args: { command: 'cat "/proj/results/facts.json"; grep -c "Reader" /proj/results/console.log' }, expect: 'all of facts.json (evaluateError or the counts)', result: ended('cat facts.json', '{ "pdf": { "evaluateError": "Error: page.evaluate: Target page, context or browser has been closed" } }\n2'), said: 'partly' },
	{ no: 46, item: 1, tool: 'anyagent_edit_file', args: { path: '/proj/.tmp-test/only_check.mjs' }, expect: 'a screenshot before evaluate', result: { success: true, path: '/proj/.tmp-test/only_check.mjs', replaced: 1 }, said: 'not' },
	{ no: 47, item: 1, tool: RUN, args: { command: check('3'), background: true }, expect: 'screenshots, then the counts', result: started('bg3', check('3')), said: 'met' },
	{ no: 48, item: 1, tool: RUN, args: { command: wait('3') }, expect: 'the counts (no evaluateError)', result: ended(wait('3'), CLOSED, 'bg3'), said: 'partly' },
	{ no: 49, item: 1, tool: RUN, args: { command: check('4'), background: true }, expect: 'the counts', result: started('bg4', check('4')), said: 'met' }
];
