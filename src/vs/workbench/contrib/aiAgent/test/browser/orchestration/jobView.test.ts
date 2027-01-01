/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../../base/browser/window.js';
import { timeout } from '../../../../../../base/common/async.js';
import { DisposableStore } from '../../../../../../base/common/lifecycle.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { drawKeyed } from '../../../browser/liveDraw.js';
import { toneClass } from '../../../browser/orchestration/jobIcons.js';
import { filesPart, IJobScreen } from '../../../browser/orchestration/jobStepView.js';
import { IJobViewHost, IJobViewSource, JobView } from '../../../browser/orchestration/jobView.js';
import { startNow } from '../../../common/orchestration/jobGraph.js';
import { applyJobEvent, IJob, IJobFile, IJobQuestion, JobEvent, JobEventInput, newJob, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { repliesOf } from '../../../common/orchestration/repliesNow.js';
import { stepFields, stillCounts } from '../../../common/orchestration/jobText.js';
import * as samples from '../../common/orchestration/jobSamples.js';

/** A job made of events with a clock of its own, as the engine makes them. */
export class JobScript {
	readonly job: IJob;
	readonly events: JobEvent[] = [];

	constructor(id: string, request: string, private at = Date.UTC(2026, 11, 25, 8, 0, 0), flow?: string) {
		this.job = newJob(id, new Date(at).toISOString(), request);
		this.add(0, { e: 'start', id, round: 1, request, model: 'gpu-llm', ...(flow ? { flow } : {}) });
	}

	/** `seconds` later all of this happens. */
	add(seconds: number, ...events: JobEventInput[]): this {
		this.at += seconds * 1000;
		for (const input of events) {
			const ev = { ...input, at: new Date(this.at).toISOString() } as JobEvent;
			this.events.push(ev);
			applyJobEvent(this.job, ev);
		}
		return this;
	}

	source(running = true) {
		return { job: this.job, events: this.events, version: this.events.length, running };
	}
}

/** One requirement, one task, one step: tested and taken. */
export function smallJob(start?: number, id = 'small'): JobScript {
	const on = 'T1/S1';
	return new JobScript(id, 'Give the button on the start page a blue background', start)
		.add(6,
			{ e: 'use', role: 'planner', what: 'plan', model: 'gpu-llm', calls: 1, input: 4200, output: 310, ms: 5800 },
			{ e: 'goal', goal: 'Give the button on the start page a blue background', constraints: [] },
			{ e: 'req', id: 'R1', title: 'The button is blue', quote: 'Give the button on the start page a blue background', doneWhen: ['The button "Start" has the background #0066cc'] },
			{ e: 'task', id: 'T1', title: 'Make the button blue', why: 'One rule in one style file: nothing to split.', serves: ['R1'], output: 'change', doneWhen: ['The button "Start" has the background #0066cc', 'The words on it can still be read'], changes: ['src/start.css'], size: 'small', by: 'plan' },
			{ e: 'phase', phase: 'working' },
			{ e: 'task_state', task: 'T1', state: 'running' },
			{ e: 'plan', task: 'T1', v: 1, by: 'program' },
			{ e: 'step', id: on, title: 'Make the button blue', why: 'One rule in one style file: nothing to split.', expected: ['The button "Start" has the background #0066cc', 'The words on it can still be read'], files: ['src/start.css'] },
			{ e: 'step_state', id: on, state: 'running' },
			{ e: 'attempt', on, n: 1, start: 'first' })
		.add(4, { e: 'action', on, n: 1, no: 1, tool: 'anyagent_read_file', target: 'src/start.css', why: 'To see the present rule', state: 'ok', ms: 38 })
		.add(5,
			{ e: 'use', role: 'verifier', what: 'cases', task: 'T1', on, model: 'gpu-llm', calls: 1, input: 6100, output: 420, ms: 4100 },
			{ e: 'case', id: `${on}/C1`, covers: 'The button "Start" has the background #0066cc', what: 'The rule of the button has the new colour', how: 'file', kind: 'new', file: 'src/start.css', contains: 'background: #0066cc', by: 'verifier' },
			{ e: 'case', id: `${on}/C2`, covers: 'The words on it can still be read', what: 'The words are white on the blue ground', how: 'look', kind: 'new', by: 'verifier' },
			{ e: 'case_before', id: `${on}/C1`, got: 'fail' })
		.add(3, { e: 'action', on, n: 1, no: 2, tool: 'anyagent_edit_file', target: 'src/start.css', why: 'The new colour', state: 'ok', ms: 52, changed: ['src/start.css'] })
		.add(6,
			{ e: 'use', role: 'executor', what: 'work', task: 'T1', on, model: 'gpu-llm', calls: 3, input: 21400, output: 900, ms: 11200 },
			{ e: 'report', on, n: 1, by: 'text', text: 'The button has a blue background now (#0066cc) and white words.', selfTest: ['Read the file again: the rule is there'] },
			{ e: 'changed', on, n: 1, files: [{ path: 'src/start.css', change: 'changed' }] },
			{ e: 'checking', on, n: 1 },
			{ e: 'got', on, n: 1, id: `${on}/C1`, got: 'pass', evidence: 'background: #0066cc;', ms: 4 })
		.add(5,
			{ e: 'use', role: 'verifier', what: 'look', task: 'T1', on, model: 'gpu-llm', calls: 1, input: 7300, output: 150, ms: 3900 },
			{ e: 'got', on, n: 1, id: `${on}/C2`, got: 'pass', why: 'The words are #ffffff on #0066cc', evidence: 'color: #ffffff;' },
			{ e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'Both tests passed' },
			{ e: 'step_state', id: on, state: 'accepted' },
			{ e: 'result', task: 'T1', text: 'The button has a blue background now (#0066cc) and white words.', files: [{ path: 'src/start.css', change: 'changed' }] },
			{ e: 'task_state', task: 'T1', state: 'completed' },
			{ e: 'req_state', id: 'R1', state: 'met' },
			{ e: 'end', state: 'done' });
}

const LONG_WORD = 'Verbindungsaufbaufehlermeldungsuebersetzungstabelle_with_a_name_that_never_ends_0123456789';

/**
 * Three requirements, seven tasks: one is split, one has its second plan, one waits for the user. There is a retry, a
 * corrected test, a corrected step, a late test, long words and Chinese text.
 */
export function bigJob(start?: number, id = 'big'): JobScript {
	const s = new JobScript(id, 'Add a login page to the shop and connect it to the server. \u5bc6\u7801\u9519\u8bef\u65f6\u8981\u663e\u793a\u4e2d\u6587\u63d0\u793a\uff0c\u767b\u5f55\u540e\u56de\u5230\u539f\u6765\u7684\u9875\u9762\u3002 Also write a short note for the team about how it works.', start);
	let no = 0;
	const call = (on: string, n: number, tool: string, target: string, o: { state?: 'ok' | 'failed' | 'blocked' | 'running'; ms?: number; why?: string; changed?: string[] } = {}): JobEventInput =>
		({ e: 'action', on, n, no: ++no, tool: `anyagent_${tool}`, target, state: o.state ?? 'ok', ms: o.state === 'running' ? undefined : o.ms ?? 40, why: o.why, changed: o.changed });
	const used = (role: 'planner' | 'executor' | 'verifier' | 'judge', task: string | undefined, on: string | undefined, calls: number, input: number, output: number, ms: number): JobEventInput =>
		({ e: 'use', role, what: role, task, on, model: role === 'judge' ? 'qwen3.7-max-2026-05-20' : 'gpu-llm', calls, input, output, ms });

	s.add(9,
		used('planner', undefined, undefined, 1, 18400, 1900, 8700),
		{ e: 'goal', goal: 'Add a login page to the shop, connect it to the server, show wrong passwords in Chinese, and explain it to the team', constraints: ['Do not change the look of the start page', '\u4e0d\u8981\u5f15\u5165\u65b0\u7684\u4f9d\u8d56'] },
		{ e: 'question', id: 'Q1', question: 'Which port does the server use?', assume: '8080, as in config/server.json' },
		{ e: 'req', id: 'R1', title: 'The user can log in', quote: 'Add a login page to the shop', doneWhen: ['The page /login has fields for name and password', 'After the login the page from before is shown'] },
		{ e: 'req', id: 'R2', title: 'The server checks the password', quote: 'connect it to the server', doneWhen: ['A wrong password gives the status 401'] },
		{ e: 'req', id: 'R3', title: '\u5bc6\u7801\u9519\u8bef\u65f6\u663e\u793a\u4e2d\u6587\u63d0\u793a', quote: '\u5bc6\u7801\u9519\u8bef\u65f6\u8981\u663e\u793a\u4e2d\u6587\u63d0\u793a', doneWhen: ['\u9875\u9762\u4e0a\u51fa\u73b0\u201c\u7528\u6237\u540d\u6216\u5bc6\u7801\u9519\u8bef\u201d'] },
		{ e: 'task', id: 'T1', title: 'User table', why: 'The page and the server both need to know where the users are.', serves: ['R1', 'R2'], output: 'change', doneWhen: ['The table users has name and hash'], gives: ['the user table'], changes: ['db/users.sql'], size: 'small', by: 'plan' },
		{ e: 'task', id: 'T2', title: 'Login page', why: 'What the user sees.', serves: ['R1', 'R3'], output: 'change', doneWhen: ['The page /login shows the form'], gives: ['the page'], changes: ['src/login/'], size: 'large', by: 'plan' },
		{ e: 'task', id: 'T3', title: 'Server route', why: 'The page needs somebody who checks the password.', serves: ['R2'], output: 'change', doneWhen: ['POST /api/login gives 200 or 401'], gives: ['the route'], changes: ['server/routes/login.js'], size: 'large', by: 'plan' },
		{ e: 'task', id: 'T4', title: 'Reset e-mail', why: 'Who forgot the password cannot log in.', serves: ['R1'], output: 'change', doneWhen: ['A mail with a link is sent'], changes: ['unknown'], size: 'small', by: 'plan' },
		{ e: 'task', id: 'T5', title: `Note for the team about ${LONG_WORD}`, why: 'You asked for it.', serves: [], output: 'answer', doneWhen: ['It says how the login works in at most 20 lines'], size: 'small', by: 'plan' },
		{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'the user table', state: 'open' },
		{ e: 'need', task: 'T3', on: 'T1', kind: 'data', what: 'the user table', state: 'open' },
		{ e: 'need', task: 'T5', on: 'T2', kind: 'completion', state: 'open' },
		{ e: 'need', task: 'T5', on: 'T3', kind: 'completion', state: 'open' },
		{ e: 'phase', phase: 'working' },
		{ e: 'task_state', task: 'T1', state: 'running' },
		{ e: 'task_state', task: 'T2', state: 'blocked', why: 'Needs the user table from T1' },
		{ e: 'task_state', task: 'T3', state: 'blocked', why: 'Needs the user table from T1' },
		{ e: 'task_state', task: 'T4', state: 'ready' },
		{ e: 'task_state', task: 'T5', state: 'blocked', why: 'Needs T2 and T3 to be finished' });

	// T1: one step, all well
	s.add(2,
		{ e: 'plan', task: 'T1', v: 1, by: 'program' },
		{ e: 'step', id: 'T1/S1', title: 'User table', why: 'The page and the server both need to know where the users are.', expected: ['The table users has name and hash'], files: ['db/users.sql'], gives: ['the user table'] },
		{ e: 'step_state', id: 'T1/S1', state: 'running' }, { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' })
		.add(8, call('T1/S1', 1, 'list_folder', 'db'), used('verifier', 'T1', 'T1/S1', 1, 8100, 500, 4000),
			{ e: 'case', id: 'T1/S1/C1', covers: 'The table users has name and hash', what: 'The table can be made in an empty database', how: 'command', kind: 'new', command: 'sqlite3 :memory: < db/users.sql', by: 'verifier' },
			{ e: 'case_before', id: 'T1/S1/C1', got: 'fail', why: 'db/users.sql: no such file' }, call('T1/S1', 1, 'write_file', 'db/users.sql', { changed: ['db/users.sql'] }))
		.add(12, used('executor', 'T1', 'T1/S1', 4, 31000, 1200, 15000), { e: 'report', on: 'T1/S1', n: 1, by: 'text', text: 'The table is in db/users.sql.' }, { e: 'changed', on: 'T1/S1', n: 1, files: [{ path: 'db/users.sql', change: 'created' }] },
			{ e: 'checking', on: 'T1/S1', n: 1 }, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'pass', ms: 110, evidence: '(exit code 0, no output)' },
			{ e: 'judge', on: 'T1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'The test passed' }, { e: 'step_state', id: 'T1/S1', state: 'accepted' },
			{ e: 'artifact', task: 'T1', name: 'the user table', from: 'T1/S1', text: 'users(name TEXT PRIMARY KEY, hash TEXT NOT NULL)' },
			{ e: 'result', task: 'T1', text: 'The table is in db/users.sql: users(name TEXT PRIMARY KEY, hash TEXT NOT NULL).', files: [{ path: 'db/users.sql', change: 'created' }] }, { e: 'task_state', task: 'T1', state: 'completed' },
			{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'the user table', state: 'met' }, { e: 'need', task: 'T3', on: 'T1', kind: 'data', what: 'the user table', state: 'met' });

	// T4: only the user knows
	s.add(3, { e: 'task_state', task: 'T4', state: 'running' }, { e: 'plan', task: 'T4', v: 1, by: 'program' },
		{ e: 'step', id: 'T4/S1', title: 'Reset e-mail', why: 'Who forgot the password cannot log in.', expected: ['A mail with a link is sent'] }, { e: 'step_state', id: 'T4/S1', state: 'running' }, { e: 'attempt', on: 'T4/S1', n: 1, start: 'first' },
		call('T4/S1', 1, 'search_files', 'smtp OR mailer', { why: 'Is there a way to send mails already?' }))
		.add(5, { e: 'report', on: 'T4/S1', n: 1, by: 'blocked', kind: 'user', text: 'Nothing in the project says which provider sends the mails, and each one needs its own key.' },
			used('judge', 'T4', 'T4/S1', 1, 5100, 300, 3300),
			{ e: 'judge', on: 'T4/S1', n: 1, by: 'judge', progress: 'blocked', decision: 'block', why: 'Only you know which provider has an account.', causes: ['context'], next: 'Go on when the provider is known' },
			{ e: 'question', id: 'Q2', question: 'Which e-mail provider should send the reset mails? (For example the one that sends the invoices.)', task: 'T4' },
			{ e: 'blocker', task: 'T4', kind: 'user', what: 'Which e-mail provider should be used?', question: 'Q2' }, { e: 'task_state', task: 'T4', state: 'blocked', why: 'Waits for your answer' });

	// T2: looks around, then two parts
	s.add(1, { e: 'task_state', task: 'T2', state: 'analyzing' }, { e: 'task_state', task: 'T3', state: 'analyzing' })
		.add(20, call('T2', 0, 'list_folder', 'src', { why: 'What is there already?' }), call('T2', 0, 'read_file', 'src/start/index.html'), used('planner', 'T2', undefined, 5, 61000, 2100, 19000), { e: 'split', task: 'T2', join: 'Put the form and its messages together' },
			{ e: 'task', id: 'T2.1', parent: 'T2', title: 'The form', why: 'The fields and the button.', serves: ['R1', 'R3'], output: 'change', doneWhen: ['The form sends name and password'], gives: ['the form'], changes: ['src/login/form.html'], size: 'large', by: 'split' },
			{ e: 'task', id: 'T2.2', parent: 'T2', title: '\u4e2d\u6587\u9519\u8bef\u63d0\u793a', why: '\u7528\u6237\u8981\u6c42\u7528\u4e2d\u6587\u663e\u793a\u9519\u8bef\u3002', serves: ['R3'], output: 'change', doneWhen: ['\u9875\u9762\u4e0a\u51fa\u73b0\u201c\u7528\u6237\u540d\u6216\u5bc6\u7801\u9519\u8bef\u201d'], changes: ['src/login/messages.json'], size: 'small', by: 'split' },
			{ e: 'need', task: 'T2.2', on: 'T2.1', kind: 'logical', state: 'open' }, { e: 'task_state', task: 'T2', state: 'running' }, { e: 'task_state', task: 'T2.1', state: 'analyzing' }, { e: 'task_state', task: 'T2.2', state: 'blocked', why: 'After T2.1, both change the same page' });

	// T3: a plan that did not work out
	const route = (step: string, n: number, title: string, expected: string[]): JobEventInput[] => [{ e: 'step', id: `T3/S${step}`, title, why: n === 1 ? 'Everything else calls it.' : 'The page asks the server.', expected, files: ['server/routes/login.js'] }];
	s.add(4, used('planner', 'T3', undefined, 4, 52000, 1500, 16000), { e: 'plan', task: 'T3', v: 1, by: 'planner' },
		...route('1', 1, 'Compare the password with the hash', ['The right password gives true', 'A wrong password gives false']),
		...route('2', 2, 'Answer POST /api/login with the session library', ['200 and a cookie for the right password', '401 for a wrong one']),
		{ e: 'task_state', task: 'T3', state: 'running' }, { e: 'step_state', id: 'T3/S1', state: 'running' }, { e: 'attempt', on: 'T3/S1', n: 1, start: 'first' })
		.add(15, call('T3/S1', 1, 'read_file', 'server/index.js'), { e: 'case', id: 'T3/S1/C1', covers: 'The right password gives true', what: 'verify("a", hash("a")) is true', how: 'command', kind: 'new', command: 'node --test test/verify.test.js', by: 'verifier' }, { e: 'case_before', id: 'T3/S1/C1', got: 'fail' },
			call('T3/S1', 1, 'write_file', 'server/verify.js', { changed: ['server/verify.js'] }), { e: 'report', on: 'T3/S1', n: 1, by: 'tool', text: 'server/verify.js compares with bcrypt.compare.' }, { e: 'changed', on: 'T3/S1', n: 1, files: [{ path: 'server/verify.js', change: 'created' }] },
			{ e: 'checking', on: 'T3/S1', n: 1 }, { e: 'got', on: 'T3/S1', n: 1, id: 'T3/S1/C1', got: 'pass', ms: 820 }, { e: 'judge', on: 'T3/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'The test passed' }, { e: 'step_state', id: 'T3/S1', state: 'accepted' })
		.add(2, { e: 'step_state', id: 'T3/S2', state: 'running' }, { e: 'attempt', on: 'T3/S2', n: 1, start: 'first' }, used('verifier', 'T3', 'T3/S2', 1, 12000, 700, 5200),
			{ e: 'case', id: 'T3/S2/C1', covers: '200 and a cookie for the right password', what: 'The right password gives 200 and a cookie', how: 'command', kind: 'new', command: 'node --test test/route.test.js', by: 'verifier' },
			{ e: 'case', id: 'T3/S2/C2', covers: '401 for a wrong one', what: 'A wrong password gives 401', how: 'command', kind: 'new', command: 'node --test test/route401.test.js', by: 'verifier' },
			{ e: 'case_before', id: 'T3/S2/C1', got: 'fail' }, { e: 'case_before', id: 'T3/S2/C2', got: 'fail' })
		.add(30, call('T3/S2', 1, 'run_command', 'npm ls express-session', { state: 'failed', ms: 900, why: 'Is the library there?' }), call('T3/S2', 1, 'write_file', 'server/routes/login.js', { changed: ['server/routes/login.js'] }), call('T3/S2', 1, 'run_command', 'npm install express-session', { state: 'blocked', ms: 3 }),
			{ e: 'report', on: 'T3/S2', n: 1, by: 'tool', text: 'The route answers, but there is no cookie: the library is not installed.', problems: ['express-session is not in package.json'] }, { e: 'changed', on: 'T3/S2', n: 1, files: [{ path: 'server/routes/login.js', change: 'created' }] },
			{ e: 'checking', on: 'T3/S2', n: 1 }, { e: 'got', on: 'T3/S2', n: 1, id: 'T3/S2/C1', got: 'fail', why: 'exit code 1', evidence: 'Error: Cannot find module \'express-session\'\n    at Module._resolveFilename (node:internal/modules/cjs/loader:1225:15)', ms: 640 }, { e: 'got', on: 'T3/S2', n: 1, id: 'T3/S2/C2', got: 'fail', why: 'exit code 1', evidence: 'Error: Cannot find module \'express-session\'', ms: 610 },
			used('judge', 'T3', 'T3/S2', 1, 9800, 420, 6100), { e: 'judge', on: 'T3/S2', n: 1, by: 'judge', progress: 'none', decision: 'retry', why: 'The library is missing; the route itself looks right.', causes: ['environment', 'executor'], evidence: ['T3/S2/C1'], next: 'Use a library that is already in package.json' })
		.add(1, { e: 'attempt', on: 'T3/S2', n: 2, start: 'retry' })
		.add(25, call('T3/S2', 2, 'edit_file', 'server/routes/login.js', { changed: ['server/routes/login.js'] }), { e: 'report', on: 'T3/S2', n: 2, by: 'stall', text: '' }, { e: 'changed', on: 'T3/S2', n: 2, files: [{ path: 'server/routes/login.js', change: 'changed' }] },
			{ e: 'checking', on: 'T3/S2', n: 2 }, { e: 'got', on: 'T3/S2', n: 2, id: 'T3/S2/C1', got: 'fail', why: 'exit code 1', evidence: 'AssertionError: no cookie' }, { e: 'got', on: 'T3/S2', n: 2, id: 'T3/S2/C2', got: 'pass' },
			{ e: 'judge', on: 'T3/S2', n: 2, by: 'judge', progress: 'partial', decision: 'replan', why: 'No session library may be added, so this way does not lead to the goal.', causes: ['planning'], evidence: ['T3/S2/C1'], next: 'Sign the cookie with the crypto module of Node', keep: false },
			{ e: 'plan', task: 'T3', v: 2, by: 'planner', why: 'No session library may be added.', differs: 'The cookie is signed with the crypto module of Node instead of a session library.', basis: 'The rule "no new dependencies" and the test that found no library.', keeps: ['T3/S1'] },
			{ e: 'step', id: 'T3/S3', title: 'Sign a cookie with crypto', why: 'The page must know who is logged in.', expected: ['A changed cookie is not taken'], files: ['server/cookie.js'] },
			{ e: 'step', id: 'T3/S4', title: 'Answer POST /api/login', why: 'The page asks the server.', expected: ['200 and a cookie for the right password', '401 for a wrong one'], files: ['server/routes/login.js'] },
			{ e: 'step_state', id: 'T3/S3', state: 'running' }, { e: 'attempt', on: 'T3/S3', n: 1, start: 'first' })
		.add(18, call('T3/S3', 1, 'write_file', 'server/cookie.js', { changed: ['server/cookie.js'] }),
			{ e: 'case', id: 'T3/S3/C1', covers: 'A changed cookie is not taken', what: 'A cookie with another name in it is refused', how: 'command', kind: 'new', command: 'node --test test/cookie.test.js', by: 'verifier' },
			{ e: 'case', id: 'T3/S3/C2', covers: 'A changed cookie is not taken', what: 'The cookie ends after one hour', how: 'command', kind: 'new', command: 'node --test test/expiry.test.js', by: 'verifier' },
			{ e: 'report', on: 'T3/S3', n: 1, by: 'tool', text: 'server/cookie.js signs and checks.' }, { e: 'changed', on: 'T3/S3', n: 1, files: [{ path: 'server/cookie.js', change: 'created' }] },
			{ e: 'checking', on: 'T3/S3', n: 1 }, { e: 'got', on: 'T3/S3', n: 1, id: 'T3/S3/C1', got: 'pass', ms: 300 }, { e: 'got', on: 'T3/S3', n: 1, id: 'T3/S3/C2', got: 'fail', why: 'exit code 1' },
			{ e: 'judge', on: 'T3/S3', n: 1, by: 'judge', progress: 'partial', decision: 'revise', why: 'Nobody asked for an end after one hour.', causes: ['verifier'], evidence: ['T3/S3/C2'] },
			{ e: 'case_out', id: 'T3/S3/C2', why: 'It asks for something the request does not ask for', quote: 'connect it to the server' },
			{ e: 'case', id: 'T3/S3/C3', covers: 'A changed cookie is not taken', what: 'A cookie without a signature is refused', how: 'command', kind: 'new', command: 'node --test test/unsigned.test.js', by: 'verifier', late: true, replaces: 'T3/S3/C2' },
			{ e: 'attempt', on: 'T3/S3', n: 2, start: 'recheck' }, { e: 'checking', on: 'T3/S3', n: 2 }, { e: 'got', on: 'T3/S3', n: 2, id: 'T3/S3/C1', got: 'pass', ms: 290 });

	// T2.1: a plan of four steps, at work in the second one
	s.add(3, { e: 'plan', task: 'T2.1', v: 1, by: 'planner' },
		{ e: 'step', id: 'T2.1/S1', title: 'Look at the pages there are', why: 'The new page has to look like the others.', expected: ['The styles to reuse are known'] },
		{ e: 'step', id: 'T2.1/S2', title: 'Write the form', why: 'The page needs a form that sends name and password.', expected: ['The form has the fields name and password', 'An empty field shows a message'], files: ['src/login/form.html'] },
		{ e: 'step', id: 'T2.1/S3', title: 'Send it to the server', why: 'Without it nothing happens.', expected: ['A click sends POST /api/login'] },
		{ e: 'step', id: 'T2.1/S4', title: 'Go back to the page from before', why: 'You asked for it.', expected: ['After the login the page from before is shown'] },
		{ e: 'task_state', task: 'T2.1', state: 'running' }, { e: 'step_state', id: 'T2.1/S1', state: 'running' }, { e: 'attempt', on: 'T2.1/S1', n: 1, start: 'first' }, call('T2.1/S1', 1, 'read_file', 'src/start/index.html'),
		{ e: 'case', id: 'T2.1/S1/C1', covers: 'The styles to reuse are known', what: 'The answer names the style files', how: 'answer', kind: 'new', by: 'criteria' }, { e: 'case', id: 'T2.1/S1/C2', covers: 'The styles to reuse are known', what: 'The page looks the same in Safari', how: 'look', kind: 'new', by: 'verifier' },
		{ e: 'report', on: 'T2.1/S1', n: 1, by: 'text', text: 'The pages use src/shared/base.css and src/shared/forms.css.' }, { e: 'checking', on: 'T2.1/S1', n: 1 }, { e: 'got', on: 'T2.1/S1', n: 1, id: 'T2.1/S1/C1', got: 'pass' }, { e: 'got', on: 'T2.1/S1', n: 1, id: 'T2.1/S1/C2', got: 'not_run', why: 'There is no Safari here' },
		{ e: 'judge', on: 'T2.1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'Nothing failed, 1 of 2 tests could not be run' }, { e: 'step_state', id: 'T2.1/S1', state: 'unproven', why: 'The page looks the same in Safari' })
		.add(2, { e: 'step', id: 'T2.1/S2', title: 'Write the form with its messages', why: 'The page needs a form that sends name and password.', expected: ['The form has the fields name and password', 'An empty field shows a message under it'], files: ['src/login/form.html'], revised: 'The message was not said where it has to be' },
			{ e: 'step_state', id: 'T2.1/S2', state: 'running' }, { e: 'attempt', on: 'T2.1/S2', n: 1, start: 'first' }, used('executor', 'T2.1', 'T2.1/S2', 9, 122000, 4100, 41000),
			call('T2.1/S2', 1, 'read_file', 'src/shared/forms.css', { why: 'The fields have to look like the others' }), call('T2.1/S2', 1, 'write_file', 'src/login/form.html', { why: 'The form with both fields', changed: ['src/login/form.html'] }),
			call('T2.1/S2', 1, 'run_command', `npm test -- --grep "login form" --reporter ${LONG_WORD}`, { state: 'running', why: 'Does it still build?' }));
	return s;
}

/** The big job when it is over: something was not finished. */
export function endedJob(start?: number, id = 'ended'): JobScript {
	return bigJob(start, id).add(60,
		{ e: 'task_state', task: 'T2.1', state: 'completed' }, { e: 'task_state', task: 'T2.2', state: 'cancelled', why: 'Not needed: the server sends the words' }, { e: 'task_state', task: 'T2', state: 'completed' },
		{ e: 'task_state', task: 'T3', state: 'failed', why: 'The cookie could not be checked after 3 plans' }, { e: 'task_state', task: 'T5', state: 'completed' },
		{ e: 'result', task: 'T5', text: 'How the login works:\n1. The page sends name and password.\n2. The server compares the hash.\n3. A signed cookie says who it is.\n4. The page goes back.', files: [] },
		{ e: 'req_state', id: 'R1', state: 'partly', why: 'The login works, the reset mail does not.', missing: 'the mail with the link' }, { e: 'req_state', id: 'R2', state: 'not_met', missing: 'the route' }, { e: 'req_state', id: 'R3', state: 'met' },
		{ e: 'end', state: 'not_done', why: 'One task waits for your answer and one could not be finished.' });
}

const textOf = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

suite('Agent engine: the view of a job', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	let jobs = 0;
	/** The view on a page of its own (what the user opened is kept by job, so each test has its own job). */
	function show(source: IJobViewSource, more: Partial<IJobViewHost> = {}, attach = false) {
		const el = mainWindow.document.createElement('div');
		el.style.width = '400px';
		const views = store.add(new DisposableStore());
		if (attach) {
			mainWindow.document.body.append(el);
			views.add({ dispose: () => el.remove() });
		}
		const copied: string[] = [];
		const host: IJobViewHost = { place: 'card', callText: async no => `the text of call ${no}`, copy: text => copied.push(text), ...more };
		const view = views.add(new JobView(el, host));
		view.draw(source);
		const all = (selector: string) => Array.from(el.querySelectorAll<HTMLElement>(selector));
		return {
			el, view, copied, all,
			close: () => views.dispose(),
			one: (selector: string) => el.querySelector<HTMLElement>(selector),
			texts: (selector: string) => all(selector).map(textOf),
			click: (selector: string) => el.querySelector<HTMLElement>(selector)!.click(),
			/** Opens or closes a kind of what is there (UI-248). */
			kind: (name: string) => el.querySelector<HTMLElement>(`.job-kind[data-kind="${name}"] > summary`)!.click(),
			/** Opens everything there is. */
			openAll: () => {
				for (let closed = all('details:not([open])'); closed.length; closed = all('details:not([open])')) {
					closed.forEach(d => d.querySelector<HTMLElement>('summary')!.click());
				}
			}
		};
	}
	const played = (job: samples.PlayedJob, running = false): IJobViewSource => {
		store.add(job);
		return { job: { ...job.job, id: id() }, events: job.events, version: job.events.length, running };
	};
	const id = () => `job-view-${++jobs}`;

	test('a job that goes on: how far it is, what is worked on, what waits; every task under what it is for', () => {
		const v = show(bigJob(undefined, id()).source());
		assert.deepStrictEqual({
			head: v.texts('.job-goal, .job-state'), question: v.texts('.job-question-head'), progress: v.texts('.job-progress-text, .job-now-text'), filters: v.texts('.job-filter'),
			tree: v.texts('.job-tree .job-row, .job-tree .job-task-link'), below: v.texts('.job-all-calls, .job-use, .job-history')
		}, {
			head: ['Goal: Add a login page to the shop, connect it to the server, show wrong passwords in Chinese, and explain it to the team', 'Working'],
			question: ['T4 Reset e-mail waits for your answerWhich e-mail provider should send the reset mails? (For example the one that sends the invoices.)'],
			progress: ['1 of 6 tasks done, 2 running, 3 waiting', 'T3 Server route: step 2 of 3, Sign a cookie with crypto testing, 1 of 2 done', 'T2.1 The form: step 2 of 4, Write the form with its messages working'],
			filters: ['All 6', 'Running 2', 'Waiting 3', 'Done 1'],
			tree: [
				'R1 The user can log in1 of 3 tasks', 'T1 User tableDone', 'T2 Login pageRunning0 of 2 parts done', 'T4 Reset e-mailWaiting for your answer',
				'R2 The server checks the password1 of 2 tasks', 'T1 User tablesee R1', 'T3 Server routeRunningstep 2 of 3',
				'R3 \u5bc6\u7801\u9519\u8bef\u65f6\u663e\u793a\u4e2d\u6587\u63d0\u793a0 of 2 tasks', 'T2 Login pagesee R1',
				`T5 Note for the team about ${LONG_WORD}Waiting for T2, T3`
			],
			below: ['All steps (16)', 'Model use27 calls, 332k tokens', 'History83 entries']
		});
		assert.deepStrictEqual(v.all('details[open]').map(d => d.dataset.req), ['R1', 'R2', 'R3'], 'nothing else is open');
	});

	test('AI-80: what the model read from the cache of the provider is said, for the whole job and per role', () => {
		const v = show(new JobScript(id(), 'Make it red')
			.add(1, { e: 'use', role: 'executor', what: 'work', model: 'claude', calls: 2, input: 128000, cached: 126000, output: 900, ms: 5000 })
			.add(1, { e: 'use', role: 'verifier', what: 'look at the work', model: 'claude', calls: 1, input: 4000, output: 100, ms: 5000 }).source());
		assert.deepStrictEqual(v.texts('.job-use > summary'), ['Model use3 calls, 133k tokens (126k cached)']);
		v.openAll();
		assert.deepStrictEqual(v.all('.job-use-table tbody tr').map(tr => tr.children[3].textContent), ['128k (126k cached)', '4.0k', '132k (126k cached)']);
	});

	test('a small job is short: no tree, no progress, no choice of the way it is shown', () => {
		const v = show(smallJob(undefined, id()).source(false));
		assert.deepStrictEqual(v.texts('.job-parts > *'), ['Goal: Give the button on the start page a blue backgroundDone', 'What you wrote', 'How the AI understood it', 'Steps1 step23 s', 'All steps (2)', 'Model use6 calls, 40.8k tokens', 'History14 entries']);
		v.kind('steps');
		assert.deepStrictEqual(v.texts('.job-plan > *'), ['Step 1 Make the button blue2 of 2 tests passedGo on']);
	});

	test('what you wrote is apart from what the AI made of it; the Rules only when the run has them', () => {
		const request = 'Make the page.\n\n   It has two parts.';
		const rules = 'No new packages.\nAsk before you delete.';
		const open = (s: JobScript) => {
			const v = show(s.source());
			v.openAll();
			return {
				rows: v.texts('.job-wrote > summary, .job-asked > summary'),
				wrote: v.all('.job-wrote .job-request').map(el => el.textContent), labels: v.texts('.job-wrote .job-label'),
				understood: v.texts('.job-asked .job-label')
			};
		};
		const planned = (s: JobScript) => s.add(1, { e: 'goal', goal: 'A page with two parts', constraints: ['No new packages'] });
		const script = () => new JobScript(id(), request);
		const wrote = { wrote: [request], labels: [] };
		assert.deepStrictEqual([open(script()), open(planned(script())), open(script().add(0, { e: 'own_rules', text: rules })), open(planned(script().add(0, { e: 'own_rules', text: rules })))], [
			{ rows: ['What you wrote'], ...wrote, understood: [] },
			{ rows: ['What you wrote', 'How the AI understood it'], ...wrote, understood: ['For all the work'] },
			{ rows: ['What you wrote: Goal and Rules'], wrote: [request, rules], labels: ['Goal', 'Rules'], understood: [] },
			{ rows: ['What you wrote: Goal and Rules', 'How the AI understood it'], wrote: [request, rules], labels: ['Goal', 'Rules'], understood: ['For all the work'] }
		]);
	});

	test('a step says its reason, what is expected, what was done, what came out, its tests, how it stands and the decision', () => {
		const v = show(bigJob(undefined, id()).source());
		v.view.reveal('T3/S2');
		const step = v.one('.job-target')!;
		const roles = Array.from(step.querySelectorAll('.job-role')).slice(0, 3);
		assert.deepStrictEqual(roles.map(r => textOf(r.querySelector('.job-role-head'))), ['Executor does the workgpu-llmpaused for a check', 'Verifier tests itgpu-llm1 of 2 passed', 'Judge decidesqwen3.7-max-2026-05-20']);
		const labels = (el: Element) => Array.from(el.querySelectorAll(':scope > .job-line > .job-label')).map(textOf);
		assert.deepStrictEqual([...labels(step.querySelector('.job-body')!), ...roles.flatMap(labels)], ['Reason', 'Step', 'Expected', 'Action', 'Result', 'Check', 'Progress', 'Decision']);
	});

	test('everything that happened can be read: each text of each event is somewhere in the view', () => {
		for (const source of [bigJob(undefined, id()).source(), endedJob(undefined, id()).source(false), played(samples.bigJob()), played(samples.secondRound(store.add(samples.bigJob())))]) {
			const v = show(source);
			v.openAll();
			const text = textOf(v.el);
			const missing = source.events.flatMap(ev => Object.entries(ev).flatMap(([field, value]) => {
				const own = ['e', 'at', 'ref', 'id', 'on', 'task', 'model'].includes(field) || ev.e === 'use' || ev.e === 'phase' || (ev.e === 'blocker' && ev.kind === 'user') || (ev.e === 'artifact' && field === 'text');
				// (ids in a text become names; what a task waits for is asked in the question; what it gives is the result of a step)
				const texts = own ? [] : typeof value === 'string' ? [value] : Array.isArray(value) ? value.map(x => typeof x === 'string' ? x : x.path) : [];
				return texts.filter(t => /\s|\//.test(t) && !/[TR]\d/.test(t) && !text.includes(textOf(Object.assign(mainWindow.document.createElement('p'), { textContent: t }))))
					.map(t => `${ev.e}.${field}: ${t}`);
			}));
			assert.deepStrictEqual(missing, []);
			v.close();
		}
	});

	test('a tool call is found by its number: in a step, in an earlier attempt, while a task was planned', () => {
		const v = show(bigJob(undefined, id()).source());
		const target = (no: number) => v.view.revealCall(no) && v.texts('.job-target > summary');
		assert.deepStrictEqual([target(13), target(8), target(4), target(99), v.view.hasCall(4), v.view.hasCall(99)], [
			['read file src/start/index.html0 s'], ['run command npm ls express-sessionfailed0.9 sIs the library there?'], ['list folder src0 sWhat is there already?'], false, true, false
		]);
		assert.deepStrictEqual(v.texts('.job-own-calls > summary'), ['Looked at before planning (2)']);
	});

	test('all calls in one list, each with the way to its place; one button copies them with their results', async () => {
		const v = show(bigJob(undefined, id()).source());
		assert.strictEqual(v.all('.job-call').length, 0, 'nothing is made before it is opened');
		v.click('.job-all-calls > summary');
		assert.deepStrictEqual(v.texts('.job-all-calls .job-call').slice(7, 10), [
			'8run command npm ls express-sessionT3, step 2 of plan 1failed0.9 sIs the library there?', '9write file server/routes/login.jsT3, step 2 of plan 10 s', '10run command npm install express-sessionT3, step 2 of plan 1not run0 s'
		]);
		v.click('.job-all-calls > summary .job-copy');
		await timeout(0);
		const lines = v.copied[0].split('\n');
		assert.deepStrictEqual([lines[0], lines[1], lines.filter(l => l.startsWith('the text of call')).length], ['1. list folder db (T1, done, 0 s)', 'the text of call 1', 16]);
		v.click('.job-head .job-copy');
		await timeout(0);
		assert.ok(v.copied[1].startsWith('Goal: Add a login page') && v.copied[1].endsWith(v.copied[0]), 'the whole work, with every call');
	});

	test('AI-43: a file nobody knows the author of stands by itself, after those the AI changed', () => {
		const files = (...list: IJobFile[]) => filesPart({ host: {} } as IJobScreen, 'k', list).map(p => Array.from(p.create().children).map(textOf));
		const mine: IJobFile = { path: 'a.txt', change: 'changed' }, other: IJobFile = { path: 'b.txt', change: 'created', unsure: true };
		assert.deepStrictEqual([files(other, mine), files(mine), files()], [[['changeda.txt', 'Changed while a command ran, nobody knows by whom:', 'createdb.txt']], [['changeda.txt']], []]);
		// (many of them: the first five, the others in a row that is closed)
		const many = (n: number) => Array.from({ length: n }, (_, i): IJobFile => ({ path: `f${i}`, change: 'created', unsure: true }));
		const open = new Set<string>();
		const screen = { host: {}, isOpen: (k: string) => open.has(k), setOpen: (k: string) => open.add(k) } as unknown as IJobScreen;
		const drawn = (n: number) => { const el = mainWindow.document.createElement('div'); drawKeyed(el, filesPart(screen, 'k', [mine, ...many(n)])); return [el.querySelectorAll('.job-file').length, textOf(el.querySelector('.job-same > summary'))]; };
		const closed = [drawn(6), drawn(7), drawn(40)];
		open.add('k:unsure');
		assert.deepStrictEqual([closed, drawn(40)], [[[7, ''], [6, '2 more files'], [6, '35 more files']], [41, '35 more files']]);
		const s = smallJob();
		const act = () => { const step = s.job.tasks[0].steps[0]; return stepFields(s.job, step).find(f => f.label === 'Action')?.text; };
		const before = act();
		s.add(1, { e: 'changed', on: 'T1/S1', n: s.job.tasks[0].steps[0].attempts.at(-1)!.n, files: [mine, other] });
		assert.strictEqual(act(), `${before!.replace(/, .*/, '')}, 1 file changed, 1 file changed by an unknown author`);
	});

	test('AI-45: a test that did not run again says so in its row and in its result, and does not read as if it had run', () => {
		const why = stillCounts(true, new Date(2026, 11, 26, 18, 3).getTime());
		const v = show(smallJob(undefined, id()).add(1, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'pass', why }).source(false));
		v.openAll();
		const row = v.all('.job-case')[0];
		assert.ok(/not run again/.test(textOf(row.querySelector('summary'))), textOf(row));
		assert.ok(textOf(row).endsWith(`Passed: ${why}`) && /^Not run again: it passed at \d.+, and since then AnyAgent saw no change of what it depends on$/.test(why), textOf(row));
	});

	test('a call that was not allowed says so everywhere and is seen at once, one that was only skipped is not', async () => {
		const on = 'T1/S1';
		const v = show(smallJob(undefined, id()).add(1, ...['Not allowed (no answer in 10 s)', 'Skipped (already read)'].map((notRun, i): JobEventInput => ({ e: 'action', on, n: 1, no: 3 + i, tool: 'anyagent_read_file', target: `f${i}`, state: 'blocked', ms: 5, notRun }))).source(false), { runText: () => 'The state of the run and its diffs' });
		v.click('.job-all-calls > summary');
		const rows = v.all('.job-all-calls .job-call').slice(2);
		assert.deepStrictEqual(rows.map(r => [/not allowed|skipped/i.exec(r.textContent!)?.[0].toLowerCase(), !!r.querySelector(`.${toneClass('accent')}`)]), [['not allowed', true], ['skipped', false]]);
		v.click('.job-head .job-copy');
		await timeout(0);
		assert.ok(/\nThe run\nThe state of the run and its diffs\n[^]*\nAll steps\n/.test(v.copied[0]) && /not allowed/i.test(v.copied[0].split('All steps')[1]), v.copied[0]);
	});

	test('what is open, and what is typed, stays: over many drawings, after the end, on a page that is opened again', () => {
		const name = id();
		const script = bigJob(undefined, name);
		const v = show(script.source(), { reply: async () => { } });
		v.view.revealCall(8);
		const answer = v.one('.job-answer') as HTMLTextAreaElement;
		answer.value = 'The one of the invoices';
		answer.dispatchEvent(new Event('input'));
		const open = (of: typeof v) => of.all('details[open]').map(d => d.dataset.row);
		const [before, row] = [open(v), v.one('.job-target')];
		assert.ok(before.length > 6);
		for (let i = 0; i < 50; i++) {
			v.view.draw(script.add(1, { e: 'use', role: 'executor', what: 'work', task: 'T3', on: 'T3/S3', model: 'gpu-llm', calls: 1, input: 10, output: 1, ms: 5 }).source());
		}
		assert.deepStrictEqual([open(v), v.one('.job-answer') === answer, answer.value, row!.isConnected || v.el.contains(row)], [before, true, 'The one of the invoices', true]);
		v.view.draw(script.source(false));
		// (what was open is in a row of its own then, which stays open for it)
		assert.deepStrictEqual(open(v).filter(k => k !== 'n:tasks'), before);
		v.close();
		const again = show(script.source(false), { reply: async () => { } });
		assert.deepStrictEqual([open(again).filter(k => k !== 'n:tasks'), (again.one('.job-answer') as HTMLTextAreaElement).value], [before, 'The one of the invoices']);
	});

	test('an answer: it goes to the job; when that fails the reason is said and the text stays', async () => {
		const sent: [IJobQuestion['id'], string][] = [];
		let fails = true;
		const v = show(bigJob(undefined, id()).source(), {
			reply: async (q, text) => {
				if (fails) {
					throw new Error('The run has ended meanwhile.');
				}
				sent.push([q.id, text]);
			}
		});
		const answer = v.one('.job-answer') as HTMLTextAreaElement;
		const send = async () => { v.click('.job-question > .acc-btn'); await timeout(0); };
		await send();
		answer.value = ' the invoices ';
		answer.dispatchEvent(new Event('input'));
		await send();
		assert.deepStrictEqual([v.texts('.job-answer-said'), answer.value], [['The answer could not be sent. The run has ended meanwhile.'], ' the invoices ']);
		fails = false;
		await send();
		assert.deepStrictEqual([sent, answer.value], [[['Q2', 'the invoices']], '']);
		// (nobody can take an answer here: only the question)
		assert.deepStrictEqual(show(bigJob(undefined, id()).source()).texts('.job-question :is(textarea, .acc-btn)'), []);
	});

	test('the step of a task that waits does not look as if it were worked on', () => {
		const v = show(bigJob(undefined, id()).source());
		v.openAll();
		assert.deepStrictEqual(['T3', 'T4'].map(t => {
			const row = v.one(`.job-tree .job-task[data-task="${t}"] .job-step[data-state="running"] > summary`)!;
			return [!!row.querySelector('.codicon-modifier-spin'), /not finished/.test(textOf(row))];
		}), [[true, false], [false, true]]);
	});

	test('UI-234: the test that runs has the running sign and a time; the others stay as they are; so do reading and deciding', () => {
		// (so long ago that every time has two figures for the minutes)
		const s = bigJob(Date.now() - 1800_000, id());
		const tested = s.job.tasks.find(t => t.id === 'T3')!.steps.find(x => x.attempts.at(-1)?.checking)!;
		const on = tested.id;
		const v = show(s.source(), {}, true);
		v.openAll();
		const step = () => v.one(`.job-step[data-step="${on}"]`)!;
		const state = () => ({
			row: textOf(step().querySelector('summary')!).replace(/\d\d:\d\d/g, '<time>'),
			head: Array.from(step().querySelectorAll('.job-attempt[data-n]:first-of-type .job-role-head, :scope > .job-body > .job-attempt .job-role-head')).slice(0, 3).map(el => textOf(el).replace(/\d\d:\d\d/g, '<time>')),
			tests: Array.from(step().querySelectorAll<HTMLElement>(':scope > .job-body > .job-attempt .job-case')).map(c => `${c.dataset.case!.split('/').pop()} ${c.querySelector('summary .codicon-modifier-spin') ? 'runs' : c.dataset.got || '-'}`),
			now: Array.from(step().querySelectorAll('.job-at-work')).map(el => textOf(el).replace(/\d\d:\d\d/g, '<time>')),
			judge: Array.from(step().querySelectorAll(':scope > .job-body > .job-attempt .job-none')).slice(-2).map(textOf)
		});
		const button = v.one('.job-now-line[data-task="T3"]')!;
		const seen: Record<string, ReturnType<typeof state>> = {};
		const after = (name: string, ...events: JobEventInput[]) => {
			v.view.draw(s.add(1, ...events).source());
			seen[name] = state();
		};
		const cases = tested.cases.map(c => c.id);
		const n = tested.attempts.length;
		after('runs', { e: 'trying', on, n, id: cases[cases.length - 1] });
		after('together', { e: 'trying', on, n, id: cases[cases.length - 1], also: [cases[0]] });
		after('waits', { e: 'trying', on, n, id: cases[cases.length - 1], as: 'waits', for: ['T2.1'] });
		after('reads', { e: 'trying', on, n }, { e: 'asks', role: 'verifier', what: 'look at the work', task: 'T3', on });
		after('decides', { e: 'use', role: 'verifier', what: 'look at the work', task: 'T3', on, calls: 1, input: 1, output: 1, ms: 1 }, { e: 'asks', role: 'judge', what: 'decide', task: 'T3', on });
		assert.deepStrictEqual(Object.fromEntries(Object.entries(seen).map(([k, x]) => [k, [x.row.includes('<time>'), x.now, x.tests.filter(t => t.endsWith(' runs')).length, x.judge]])), {
			runs: [true, ['Test 2 of 2 is running<time>'], 1, ['Waits for the check', 'Waits for the check']],
			together: [true, ['Test 2 of 2 and 1 other are running together<time>'], 2, ['Waits for the check', 'Waits for the check']],
			waits: [true, ['Test 2 of 2 waits for T2.1<time>'], 0, ['Waits for the check', 'Waits for the check']],
			reads: [true, ['The Verifier reads the work<time>'], 0, ['Waits for the check', 'Waits for the check']],
			decides: [true, [], 0, ['The Judge decides', 'The Judge decides']]
		}, JSON.stringify(seen, undefined, 1));
		assert.ok(seen.decides.head.some(h => /1 of 1 passed$/.test(h)), 'the tests are over while the Judge decides');
		assert.strictEqual(v.one('.job-now-line[data-task="T3"]'), button, 'the line keeps its element, and so the keyboard focus');
		assert.ok(/the Judge decides \d+:\d\d/.test(textOf(button)), textOf(button));
		// a reply of the Executor of the other task
		repliesOf(s.job).writing({}, { step: 1, part: 'arguments', chars: 2100, since: Date.now() - 71_000 }, { role: 'executor', task: 'T2.1', step: 'T2.1/S2' });
		v.view.draw(s.source());
		assert.ok(v.texts('.job-role-head').some(t => t.includes('writing a tool call, 2k characters 1:11')), v.texts('.job-role-head').join('\n'));
		// cut off: nothing looks as if it went on
		v.view.draw(s.source(false));
		assert.deepStrictEqual([v.all('.codicon-modifier-spin').length, v.all('.job-at-work').length, v.texts('.job-role-head').some(t => /deciding|writing/.test(t))], [0, 0, false]);
	});

	test('UI-234: between its last step and its end a task is not said to be planned', () => {
		const s = bigJob(Date.now() - 1800_000, id());
		const v = show(s.source(), {}, true);
		const steps = s.job.tasks.find(t => t.id === 'T3')!.steps;
		v.view.draw(s.add(1, ...steps.map((x): JobEventInput => ({ e: 'step_state', id: x.id, state: 'accepted' }))).source());
		assert.ok(/Server route finishing/.test(textOf(v.one('.job-now-line[data-task="T3"]')!)), textOf(v.one('.job-now-line[data-task="T3"]')!));
	});

	test('a task that was split: its parts come first, then the step that puts them together', () => {
		const join: JobEventInput[] = [{ e: 'plan', task: 'T2', v: 1, by: 'program' }, { e: 'step', id: 'T2/S1', title: 'Put the page together', why: 'The parts are done.', expected: ['The page has both'] }];
		const v = show(endedJob(undefined, id()).add(1, ...join).source(false));
		v.view.reveal('T2/S1');
		const rows = v.all('[data-task="T2"] > .job-body > *').map(textOf);
		const at = (word: string) => rows.findIndex(r => r.includes(word));
		assert.ok(at('T2.1') >= 0 && at('T2.1') < at('T2.2') && at('T2.2') < at('Put the page together'), rows.join('\n'));
	});

	test('a run that was cut off: what was at work is not shown as working', () => {
		const v = show(bigJob(undefined, id()).source(false));
		assert.deepStrictEqual(v.texts('.job-kind'), ['Tasks1 of 6 tasks done, 2 interrupted, 3 waiting']);
		v.kind('tasks');
		assert.deepStrictEqual([v.texts('.job-state'), v.texts('.job-progress-text'), v.texts('.job-filter').slice(0, 2), v.all('.job-now-line').length, v.all('.codicon-modifier-spin').length], [['Interrupted'], ['1 of 6 tasks done, 2 interrupted, 3 waiting'], ['All 6', 'Interrupted 2'], 0, 0]);
	});

	test('the name of a test in a text is a link that flows with the text; a long report ends at a word', () => {
		const job = samples.bigJob();
		job.add({ e: 'report', on: 'T1/S1', n: 1, by: 'text', text: `${'word '.repeat(47)}abcdefghijklmnop and more` });
		const v = show(played(job));
		v.view.reveal('T1/S1');
		v.click('.job-target > .job-body > .job-attempt > summary');
		assert.deepStrictEqual(v.texts('.job-target .job-attempt[data-n="1"] [data-field="result"] .job-text'), [`${'word '.repeat(47)}...`]);
		const link = v.one('.job-target .job-attempt[data-n="1"] [data-field="decision"] .job-name-link')!;
		link.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
		assert.deepStrictEqual([link.tagName, v.all('.job-target').map(t => t.dataset.case)], ['A', ['T1/S1/C1']]);
	});

	test('each plan says how it differs from the one before it, and why it was given up; the newest of the earlier ones comes first', () => {
		const v = show(bigJob(undefined, id())
			.add(1, { e: 'plan', task: 'T3', v: 3, by: 'planner', why: 'The cookie is too long.', differs: 'Only a number is in the cookie.', keeps: ['T3/S1'] })
			.add(1, { e: 'plan', task: 'T3', v: 4, by: 'planner', why: 'The number can be guessed.', differs: 'The number is random.', keeps: ['T3/S1'] }).source());
		v.openAll();
		const plans = '[data-row="v:T3"] > .job-body > .job-plan';
		assert.deepStrictEqual([v.texts('.job-plan-head'), v.all(plans).map(p => [p.dataset.v, textOf(p.querySelector(':scope > summary .job-note')), textOf(p.querySelector(':scope > .job-body > [data-fact="differs"]'))])], [
			['Plan 4: The number is random.'],
			[
				['3', 'Given up: The number can be guessed.', 'DifferentOnly a number is in the cookie.'],
				['2', 'Given up: The cookie is too long.', 'DifferentThe cookie is signed with the crypto module of Node instead of a session library.'],
				['1', 'Given up: No session library may be added.', '']
			]
		]);
	});

	test('UI-245: a point that is being corrected or could not be checked is no fault', () => {
		const s = new JobScript(id(), 'Make it red').add(1, { e: 'req', id: 'R1', title: 'It is red', quote: '', doneWhen: [] }, { e: 'req', id: 'R2', title: 'It is short', quote: '', doneWhen: [] },
			{ e: 'req_state', id: 'R1', state: 'open', now: 'correcting', why: 'It is green' }, { e: 'req_state', id: 'R2', state: 'open', now: 'not_checked', why: 'No command could run' });
		const v = show({ ...s.source(), running: true });
		const seen = () => v.all('.job-req').map(el => [textOf(el.querySelector('.job-aside')), [...el.querySelector('.job-icon')!.classList].filter(x => /^job-tone|^codicon-[a-z-]+$/.test(x)).join(' ')]);
		const now = seen();
		const long = Array.from({ length: 9 }, (_, i) => `thing number ${i} was tried and is wrong`).join('; ');
		s.add(1, { e: 'req_state', id: 'R1', state: 'not_met', missing: long });
		v.view.draw({ ...s.source(), running: true });
		assert.deepStrictEqual([now, seen()[0]], [
			[['Being corrected', 'job-tone-run codicon-loading codicon-modifier-spin'], ['Not checked', 'job-tone-muted codicon-question']],
			['Not met', 'job-tone-bad codicon-error']
		]);
		const closed = v.texts('.job-in-short');
		v.click('.job-in-short > summary');
		assert.deepStrictEqual([closed, v.texts('.job-in-short'), v.all('.job-in-short > summary .job-copy').length], [[`Missing: ${long}`], [`Missing: ${long}`], 1], 'closed it is one line; opened, all of it with a button to copy it');
	});

	/** One AI does all of it: four requirements, three of them in two stages. */
	const oneAiJob = (staged = true) => new JobScript(id(), 'Build it', undefined, ONE_AI).add(1,
		{ e: 'task', id: 'T1', title: 'Build it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'Build it', expected: [] },
		{ e: 'phase', phase: 'working' }, { e: 'task_state', task: 'T1', state: 'running' }, { e: 'step_state', id: 'T1/S1', state: 'running' }, { e: 'attempt', on: 'T1/S1', n: 1, start: 'first' },
		...(staged ? [{ e: 'stage', id: 'S1', title: 'The data', needs: [] }, { e: 'stage', id: 'S2', title: 'The page', needs: ['S1'] }] as const : []),
		...['S1', 'S1', 'S2', undefined].map((stage, i): JobEventInput => ({ e: 'req', id: `R${i + 1}`, title: `Point ${i + 1}`, quote: `Point ${i + 1}`, doneWhen: [`case ${i + 1}`], ...(stage && staged ? { stage } : {}) })),
		...[1, 2, 3, 4].map((n): JobEventInput => ({ e: 'case', id: `T1/S1/C${n}`, covers: `Point ${n}`, what: `case ${n}`, how: 'look', kind: 'new', by: 'verifier' })));
	const met = (n: number): JobEventInput => ({ e: 'req_state', id: `R${n}`, state: 'met' });

	test('UI-246: requirements in stages: what is worked on or wrong is open, the choice of the user stays, and there is a box for each stage inside of the work', () => {
		const s = oneAiJob();
		const v = show(s.source());
		const seen = () => v.all('.job-stage').map(el => `${(el as HTMLDetailsElement).open ? 'v' : '>'} ${textOf(el.querySelector('.job-title'))}: ${[...el.querySelector('.job-aside')!.children].map(x => x.textContent).join(', ')}`);
		const draw = (...more: JobEventInput[]) => { s.add(1, ...more); v.view.draw(s.source()); return seen(); };
		assert.deepStrictEqual([seen(), draw({ e: 'stage_now', id: 'S1' }), draw({ e: 'stage_now', id: 'S2' })], [
			['> Stage 1 The data: 2 requirements', '> Stage 2 The page: 1 requirement', '> For all stages: 1 requirement'],
			['v Stage 1 The data: Working on it, 2 requirements', '> Stage 2 The page: Not begun, 1 requirement', '> For all stages: 1 requirement'],
			['v Stage 1 The data: Worked on, not checked yet, 2 requirements', 'v Stage 2 The page: Working on it, 1 requirement', '> For all stages: 1 requirement']
		]);
		assert.ok(draw({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S2' }).slice(0, 2).every(x => x.startsWith('v')), 'UI-252: nothing closes itself while the run goes on');
		v.click('.job-stage[data-stage="Stage 2"] > summary');
		assert.ok(draw({ e: 'stage_now', id: 'S1' }, { e: 'stage_now', id: 'S2' })[1].startsWith('>'), 'the user closed it');
		assert.deepStrictEqual(draw(...[1, 2, 3, 4].map((n): JobEventInput => ({ e: 'got', on: 'T1/S1', n: 1, id: `T1/S1/C${n}`, got: n === 2 ? 'fail' : 'pass' })), met(1), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'x' }, met(3), met(4), { e: 'judge', on: 'T1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' }), [
			'v Stage 1 The data: Partly met, 1 of 2 met', '> Stage 2 The page: Met, 1 requirement', '> For all stages: Met, 1 requirement'
		]);
		assert.deepStrictEqual([v.all('.job-mode').length, v.all('.job-node').map(el => [textOf(el.querySelector('.job-node-title')), textOf(el.querySelector('.job-node-label'))])],
			[0, [['Read the task', 'Done'], ['Work', 'Done'], ['Stage 1 The data', 'Partly met'], ['Stage 2 The page', 'Met'], ['Check', '1 failed'], ['Corrections', 'Not needed'], ['Check again', 'Not needed'], ['Result', 'Finishing']]]);
		v.click('.job-node[data-stage="Stage 2"]');
		v.click('.job-node[data-check="Check"]');
		assert.deepStrictEqual([seen()[1].slice(0, 9), v.all('.job-detail [data-req]').map(el => el.dataset.req)], ['v Stage 2', ['R2']], 'a click on a stage opens it below; the check says what is wrong');
	});

	test('UI-272: what the AI did without a word what for has a row of its own, which is always there while the run goes on', () => {
		const s = oneAiJob();
		const v = show(s.source());
		const row = () => v.texts('.job-not-assigned > summary .job-aside');
		const draw = (...more: JobEventInput[]) => { s.add(1, ...more); v.view.draw(s.source()); return row(); };
		const call = (no: number): JobEventInput => ({ e: 'action', on: 'T1/S1', n: 1, no, tool: 'anyagent_edit_file', target: 'a.txt', state: 'ok' });
		const first = v.one('.job-not-assigned');
		assert.deepStrictEqual([row(), draw({ e: 'req_now', working: ['R3'] }, { e: 'stage_now', id: 'S2' }, call(1)), draw({ e: 'part', id: 'P1', title: 'Paint it', unsaid: true }, call(2))], [['none'], ['none'], ['1 step1 action']]);
		const box = () => v.all('.job-node[data-stage]').map(el => textOf(el).replace(/\s+/g, ' '));
		assert.match(box()[0], /The AI has not said.*if it began/);
		v.click('.job-not-assigned > summary');
		assert.deepStrictEqual(v.texts('.job-not-assigned .job-work-step .job-title'), ['Step 2 Paint it']);
		assert.deepStrictEqual([draw({ e: 'req_now', working: ['R1'], part: true }, { e: 'stage_now', id: 'S1' }, call(3)), v.one('.job-not-assigned') === first, v.texts('.job-not-assigned .job-none')], [['none'], true, ['Nothing so far.']]);
		assert.deepStrictEqual(draw({ e: 'end', state: 'stopped' }), [], 'over, and nothing was left without a word');
	});

	test('UI-246: one AI: the line about now, each requirement with what was done for it and how it was checked, and all of the work apart from the last one', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false);
		const v = show(s.source());
		const page = () => ({
			now: v.texts('.job-now-line').map(t => t.replace(/\d+:\d\d(?::\d\d)?/, '0:00')), head: v.texts('.job-part-head'),
			each: v.all('.job-req').map(el => [textOf(el.querySelector('.job-asked-head .job-aside')), ...Array.from(el.children).slice(1).map(x => `${(x as HTMLDetailsElement).open ? 'v ' : ''}${textOf(x.querySelector('.job-words')).replace(/\d+:\d\d(?::\d\d)?/, '0:00')}`)].join(' | '))
		});
		const draw = (...more: JobEventInput[]) => { s.add(1, ...more); v.view.draw(s.source()); return page(); };
		const call = (no: number, tool: string, state: 'running' | 'ok'): JobEventInput => ({ e: 'action', on, n: 1, no, tool, target: 'a.txt', state });
		assert.deepStrictEqual(page(), { now: ['Now: working'], head: ['Requirements4 not checked yet'], each: Array(4).fill('Not checked yet') });
		assert.ok(!/Step 1/.test(v.el.textContent!), 'nobody waits for a step 2');
		const parts = v.all('.job-part');
		assert.deepStrictEqual([parts.length, parts[0].contains(parts[1]), parts[1].querySelectorAll('.job-kind').length, parts[0].querySelectorAll('.job-kind').length], [2, false, 2, 0]);

		draw({ e: 'req_now', working: ['R1', 'R2'] }, call(1, 'anyagent_read_file', 'ok'));
		assert.deepStrictEqual(draw({ e: 'req_now', working: ['R2'] }, call(2, 'anyagent_run_command', 'running')), {
			now: ['Now: Step 2 Work on R2 \u00b7 running a command for 0:00'], head: ['Requirements1 being worked on, 1 worked on, 2 not begun'],
			each: ['Worked on, not checked yet | What the AI did for itStep 11 action', 'Working on it | What the AI did for itStep 1, Step 22 actions', 'Not begun', 'Not begun']
		});
		assert.strictEqual(v.all('.job-done-for .job-call').length, 0, 'nothing is drawn in a closed row');
		v.click('.job-req[data-req="R2"] > .job-done-for > summary');
		assert.deepStrictEqual([v.texts('.job-done-for .job-work-step .job-title'), v.all('.job-done-for .job-call').length], [['Step 1 Work on R1 and R2', 'Step 2 Work on R2'], 0]);
		v.click('.job-req[data-req="R2"] .job-work-step[data-work-step="2"] > summary');
		assert.deepStrictEqual(v.texts('.job-done-for .job-call .job-title'), ['2run command a.txt']);
		v.click('.job-req[data-req="R2"] > .job-done-for > summary');

		assert.deepStrictEqual(draw(call(2, 'anyagent_run_command', 'ok'), { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'step_state', id: on, state: 'checking' }, { e: 'checking', on, n: 1 }, { e: 'req_now', checking: ['R1'] }), {
			now: ['Now: checking R1 for 0:00 \u00b7 Check, 0 of 4 tried'], head: ['Requirements1 being checked, 1 worked on, 2 not checked yet'],
			each: ['Checking | What the AI did for itStep 11 action | How it was checked1 checkchecking', 'Worked on, not checked yet | What the AI did for itStep 1, Step 22 actions', 'Not checked yet', 'Not checked yet']
		}, 'the work is over: nobody says any more that something has not begun');
		const got = (n: number, is: 'pass' | 'fail' | 'not_run'): JobEventInput => ({ e: 'got', on, n: 1, id: `${on}/C${n}`, got: is, evidence: `seen ${n}` });
		const after = draw(got(1, 'pass'), got(2, 'fail'), got(3, 'not_run'), met(1), met(4), { e: 'req_state', id: 'R2', state: 'not_met' }, { e: 'req_state', id: 'R3', state: 'open', now: 'not_checked' }, { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' });
		assert.deepStrictEqual(after.each, [
			'Met | What the AI did for itStep 11 action | How it was checked1 checkall passed', 'Not met | What the AI did for itStep 1, Step 22 actions | How it was checked1 check1 failed', 'Not checked | How it was checked1 check1 not tried', 'Met'
		]);
		// (UI-249: also what failed is closed: the line "Missing" says it)
		v.click('.job-req[data-req="R2"] > .job-checks > summary');
		v.click('.job-req[data-req="R2"] .job-checks .job-case > summary');
		assert.ok(/seen 2/.test(textOf(v.one('.job-req[data-req="R2"] .job-checks')!.querySelector('.job-body'))) || v.one('.job-checks pre')?.textContent === 'seen 2');
		v.click('.job-req[data-req="R2"] > .job-checks > summary');
		assert.ok(!/\| v/.test(draw({ e: 'note', text: 'x' }).each[1]), 'the user closed it');
	});

	test('UI-246: all of the work is steps in their order, with the same number under a requirement; the list of what goes on is under the newest one', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false);
		const v = show(s.source());
		const act = (n: number, no: number, state: 'running' | 'ok' | 'failed' = 'ok', target = 'npm run build'): JobEventInput => ({ e: 'action', on, n, no, tool: 'anyagent_run_command', target, state, ...(state === 'running' ? {} : { ms: 2000 }) });
		const part = (id: number, title: string, working?: string[]): JobEventInput => ({ e: 'part', id: `P${id}`, title, ...(working ? { working } : {}) });
		const below = '.job-plan > ';
		const plain = (el: Element) => textOf(el).replace(/\d+:\d\d(?::\d\d)?/, '0:00');
		const rows = () => v.all(`${below}.job-work-step > summary`).map(plain);
		s.add(1, part(1, 'Look at the code', ['R1', 'R2', 'R3', 'R4']), act(1, 1), part(2, 'Build it', ['R1', 'R3']), act(1, 2, 'failed'), act(1, 3, 'failed'), act(1, 4), act(1, 5, 'running'));
		v.view.draw(s.source());
		// (closed: only the step it is at, with what it does)
		assert.deepStrictEqual([v.texts('.job-kind'), v.all('.job-work-step').map(el => el.dataset.workStep), v.all('.job-calls-now .job-last-call').length], [['Checksnot yet', 'Steps2 steps5 actions2 actions failed'], ['2'], 5]);
		v.kind('steps');
		v.kind('checks');
		assert.deepStrictEqual([rows(), v.texts(`${below}.job-calls-now .job-last-call .job-title`).length, v.all('.job-work-step .job-tone-ok').length], [
			['Step 1 Look at the codedone1 action2.0 s', 'Step 2 Build itrunning 0:004 actionsnpm run build ran 3 times, 2 of them failed'], 5, 0
		]);
		assert.match(plain(v.one('.job-now-line')!), /^Now: Step 2 Build it \u00b7 running a command for 0:00 \u00b7 R1 and R3$/);
		assert.deepStrictEqual([1, 2, 3].map(n => v.texts(`.job-req[data-req="R${n}"] > .job-done-for .job-aside`)), [['Step 24 actions'], [], ['Step 24 actions']], 'a step for all of them stands only below');
		assert.strictEqual(plain(v.one('.job-step > summary')!), 'The result and the checknot yet');
		// the row stays while it changes, and the choice of the user with it
		const row = v.one(`${below}.job-work-step[data-work-step="2"]`);
		v.click(`${below}.job-work-step[data-work-step="2"] > summary`);
		assert.strictEqual(v.all(`${below}.job-calls-now`).length, 0, 'its actions are there already');
		s.add(1, act(1, 5), { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }, { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'retry', why: 'x' }, { e: 'attempt', on, n: 2, start: 'retry' }, act(2, 6, 'running', 'npm test'));
		v.view.draw(s.source());
		assert.ok(row === v.one(`${below}.job-work-step[data-work-step="2"]`) && (row as HTMLDetailsElement).open);
		assert.deepStrictEqual(v.all('.job-plan > *').map(el => el.dataset.workStep ?? el.dataset.n ?? el.dataset.step ?? plain(el).replace(/after the check, since .*/, '')), ['1', '2', '1', 'Corrections', '3', 'Step 1 Look at the coderun command npm run buildStep 2 Build itrun command npm run buildfailedrun command npm run buildfailedrun command npm run buildrun command npm run buildStep 3 Corrections after the checkrun command npm test0:00']);
		assert.match(rows()[2], /^Step 3 Corrections after the check/);
		// a call that is looked for is found in its step
		assert.ok(v.view.revealCall(1));
		assert.strictEqual(v.one('.job-target')?.dataset.row, 'c:1');
		s.add(1, { e: 'end', state: 'stopped' });
		v.view.draw(s.source(false));
		assert.deepStrictEqual([/stopped/.test(rows()[2]), v.all('.codicon-modifier-spin').length], [true, 0]);
	});

	test('UI-251: the list of what goes on goes on over the steps, with a line where a step begins; it stays the same list and has the newest calls', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false);
		const v = show(s.source());
		const act = (n: number, no: number, said?: string): JobEventInput => ({ e: 'action', on, n, no, tool: 'anyagent_read_file', target: `f${no}.ts`, state: 'ok', ...(said ? { said } : {}) });
		const part = (id: number): JobEventInput => ({ e: 'part', id: `P${id}`, title: `Part ${id}` });
		const list = () => v.all('.job-calls-now-list > *').map(textOf);
		s.add(1, part(1), act(1, 1));
		v.view.draw(s.source());
		const [box, line] = ['.job-calls-now', '.job-last-call'].map(x => v.one(x));
		s.add(1, part(2), act(1, 2, 'Part 2.'), act(1, 3, 'And this.'), part(3), act(1, 4));
		v.view.draw(s.source());
		assert.ok(box && line && box === v.one('.job-calls-now') && line === v.one('.job-last-call'), 'nothing in it is made again');
		assert.deepStrictEqual(list(), ['Step 1 Part 1', 'read file f1.ts', 'Step 2 Part 2', 'read file f2.ts', 'And this.', 'read file f3.ts', 'Step 3 Part 3', 'read file f4.ts']);
		v.kind('steps');
		assert.strictEqual(list().length, 8, 'the same with the list of the steps open');
		v.kind('steps');
		s.add(1, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }, { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'retry', why: 'x' }, { e: 'attempt', on, n: 2, start: 'retry' }, part(4), act(2, 5));
		v.view.draw(s.source());
		assert.deepStrictEqual([list().length, list().slice(-2)], [10, ['Step 4 Part 4', 'read file f5.ts']], 'the corrections come behind the work before');
		assert.deepStrictEqual(v.all('.job-calls-now').length, 1);
		for (let no = 6; no <= 206; no++) {
			s.add(1, part(no), act(2, no));
		}
		v.view.draw(s.source());
		assert.deepStrictEqual([list().length, list()[0], list().at(-1)], [400, 'Step 6 Part 7', 'read file f206.ts'], 'the newest 200 calls');
		s.add(1, { e: 'end', state: 'stopped' });
		v.view.draw(s.source(false));
		assert.strictEqual(v.all('.job-calls-now').length, 0);
		// Continue: the calls of the round before are there before the first new one
		s.add(60, { e: 'start', id: s.job.id, round: 2, request: s.job.request, model: 'gpu-llm', flow: ONE_AI }, { e: 'attempt', on, n: 3, start: 'resume' });
		v.view.draw(s.source());
		assert.deepStrictEqual([list().length, list().at(-1), v.all('.job-calls-now').length], [400, 'read file f206.ts', 1]);
		s.add(1, part(207), act(3, 207));
		v.view.draw(s.source());
		assert.deepStrictEqual(list().slice(-3), ['read file f206.ts', 'Step 206 Part 207', 'read file f207.ts']);
	});

	test('UI-250: where the AI was told to judge its way anew, and what was corrected after the check with what came of it', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false);
		const act = (n: number, no: number, more: Partial<JobEventInput & { e: 'action' }> = {}): JobEventInput => ({ e: 'action', on, n, no, tool: 'anyagent_edit_file', target: 'src/a.ts', state: 'ok', ms: 2000, ...more });
		const part = (id: number, title: string): JobEventInput => ({ e: 'part', id: `P${id}`, title });
		const told = (n: number, why: string): JobEventInput => ({ e: 'note', text: `AnyAgent told the AI: ${why}`, progress: true, told: why, on, n });
		const long = 'The window never opened, so the check says nothing about the page. I read the finished page itself now and leave the window for the end.\nThen the rest.';
		s.add(1, part(1, 'Build it'), act(1, 1, { changed: ['src/a.ts', 'out/a.js'] }), told(1, 'check.mjs did not pass 4 times in a row'), act(1, 2, { said: long }), part(2, 'Test it'), act(1, 3));
		const v = show(s.source());
		v.kind('steps');
		const marks = () => v.all('.job-between').map(el => [el.dataset.mark, ...Array.from(el.children).map(x => textOf(x).replace(/\d+:\d\d(?::\d\d)?(?: [AP]M)?/, '0:00'))]);
		const order = () => v.all('.job-plan > *').flatMap(el => el.dataset.workStep ?? el.dataset.mark ?? []);
		// (the AI goes on with the same part: a step begins all the same, with its own words)
		assert.deepStrictEqual([order(), v.texts('.job-kind[data-kind="steps"] .job-toned')], [['1', 'told', '2', '3'], ['told to rethink']]);
		assert.deepStrictEqual(marks(), [['told', 'Told to rethinkat 0:00: check.mjs did not pass 4 times in a row.', `The AI then: ${long.replace('\n', ' ')}`, 'Step 2 to 3 came after that.']]);
		v.click('.job-between .job-long-point > summary');
		assert.strictEqual(v.all('.job-between .job-long-point[open]').length, 1);

		s.add(1, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }, { e: 'req_state', id: 'R1', state: 'not_met', missing: 'It is blue' }, { e: 'req_state', id: 'R2', state: 'partly', missing: 'Only half' }, { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'retry', why: 'x' },
			{ e: 'attempt', on, n: 2, start: 'retry' }, { e: 'req_state', id: 'R1', state: 'open', now: 'correcting', why: 'It is blue' }, { e: 'req_state', id: 'R2', state: 'open', now: 'correcting', why: 'Only half' },
			act(2, 4, { changed: ['/w/src/a.ts', '/w/out/a.js'] }), told(2, 'The last calls brought nothing new'));
		v.view.draw(s.source());
		assert.deepStrictEqual([order(), marks().slice(1)], [['1', 'told', '2', '3', 'corrections', '4', 'told'], [
			['corrections', 'Correctionsafter the check, since 0:00: 2 requirements, 2 being corrected', 'R1 It is blueBeing corrected', 'R2 Only halfBeing corrected'],
			['told', 'Told to rethinkat 0:00: The last calls brought nothing new.', 'The AI has not answered yet.']
		]]);

		s.add(1, act(2, 5), { e: 'changed', on, n: 2, files: [{ path: 'src/a.ts', change: 'changed' }] }, { e: 'report', on, n: 2, by: 'text', text: 'done' }, met(1), { e: 'req_state', id: 'R2', state: 'partly', missing: 'Still half' }, { e: 'end', state: 'not_done' });
		v.view.draw(s.source(false));
		assert.deepStrictEqual(marks().slice(1), [
			['corrections', 'Correctionsafter the check, since 0:00: 2 requirements, 1 failed, 1 met', 'R1 It is blueMet', 'R2 Only halfFailed'],
			['told', 'Told to rethinkat 0:00: The last calls brought nothing new.', 'The AI wrote nothing about it.', 'Step 5 came after that.']
		]);
		// the step before the check whose file was changed again says so, and leads there; what was only built is not said
		assert.deepStrictEqual(v.texts('.job-changed-again'), ['a.ts was changed again in Step 4']);
		v.click('.job-changed-again .acc-link');
		assert.strictEqual(v.one('.job-target')?.dataset.row, 'u:4');
		v.click('.job-between .job-name-link');
		assert.strictEqual(v.one('.job-target')?.dataset.row, 'r:R1');
	});

	test('UI-248: a run that is over: one closed line for each kind that says how many and what is wrong; inside, long lists are closed again', () => {
		const on = 'T1/S1';
		const long = 'The program could not be started here, so nobody could see what the page looks like after the change was made to it';
		const over = () => {
			const s = oneAiJob(false).add(1, ...Array.from({ length: 14 }, (_, i): JobEventInput => ({ e: 'case', id: `${on}/C${i + 10}`, what: `Point ${i + 1} is seen`, covers: 'x', how: 'look', kind: 'new', by: 'verifier' })));
			s.add(1, ...Array.from({ length: 20 }, (_, i): JobEventInput => ({ e: 'action', on, n: 1, no: i + 1, tool: 'read_file', target: 'a.txt', said: `Look ${i + 1}.`, state: i === 3 ? 'failed' : 'ok', ms: 1 })));
			s.add(1, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'step_state', id: on, state: 'checking' }, { e: 'checking', on, n: 1 });
			for (const c of s.job.tasks[0].steps[0].cases) {
				const no = Number(c.id.split('/C')[1]);
				s.add(0, { e: 'got', on, n: 1, id: c.id, ...(no === 1 ? { got: 'fail', why: 'It is red' } : no >= 10 ? { got: 'unclear', why: long } : { got: 'pass' }) });
			}
			return s.add(1, met(1), { e: 'req_state', id: 'R2', state: 'not_met', missing: 'the page' }, { e: 'judge', on, n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'x' },
				{ e: 'step_state', id: on, state: 'unproven' }, { e: 'task_state', task: 'T1', state: 'completed' }, { e: 'end', state: 'done' });
		};
		const s = over();
		const v = show(s.source(false));
		const passed = s.job.tasks[0].steps[0].cases.length - 15;
		assert.deepStrictEqual([v.texts('.job-kind'), v.all('details[open]').length, v.all('.job-work-step, .job-point, .job-long-point, .job-req').length], [
			['Requirements1 failed3 met', `Checks1 failed14 not checked${passed} passed`, 'Steps20 steps20 actions0 s1 action failed on the way'], 0, 0
		]);
		assert.deepStrictEqual(v.all('.job-kind .job-toned').map(el => [textOf(el), el.classList.contains(toneClass('bad'))]), [['1 failed', true], ['1 failed', true], ['14 not checked', false]]);

		v.kind('checks');
		assert.deepStrictEqual([v.all('.job-cases > .job-case').map(el => el.dataset.got).join(' '), v.texts('.job-cases > .job-same')], [`fail${' unclear'.repeat(10)}`, ['4 more not checked', '3 checks passed']], 'what failed first, then what was not checked');
		v.click('.job-cases > .job-same > summary');
		v.click('.job-cases > .job-same .job-case > summary');
		assert.ok(textOf(v.one('.job-case[open]')).includes(long), 'all of its text is there');
		// what is open stays, when it is drawn again and on a page that is opened again
		s.add(1, { e: 'note', text: 'x' });
		v.view.draw(s.source(false));
		const open = (of: typeof v) => of.all('details[open]').map(d => d.dataset.row);
		assert.deepStrictEqual([open(v), open(show(s.source(false)))], [['n:checks', 'p:end:more', `p:end:${on}/C20`], ['n:checks', 'p:end:more', `p:end:${on}/C20`]]);
		v.kind('checks');
		assert.strictEqual(v.all('details[open]').length, 0);

		// a link still finds its place in a closed line
		assert.deepStrictEqual([v.view.reveal('R2'), v.one('.job-target')?.dataset.row, v.view.reveal(`${on}/C2`), v.one('.job-target')?.dataset.row, v.view.revealCall(3), v.one('.job-target')?.dataset.row], [true, 'r:R2', true, `p:end:${on}/C2`, true, 'c:3']);
		// one state, one word: the line of the goal has the word of the card; "things to look at" leads to the checks
		assert.deepStrictEqual([v.texts('.job-state'), v.view.hasChecks, v.view.revealChecks(), v.one('.job-target')?.dataset.row], [['Done conditionally'], true, true, 'n:checks']);
		// where there is room they are open, and can be closed
		const tab = show(over().source(false), { place: 'tab' });
		tab.kind('steps');
		assert.deepStrictEqual(tab.all('.job-kind').map(el => (el as HTMLDetailsElement).open), [true, true, false]);
	});

	test('UI-248, UI-252: many requirements without stages: all of them in a line that opens; under it no row comes and goes with a step, only what is wrong stays there', () => {
		const s = oneAiJob(false).add(1, ...[5, 6, 7].map((n): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen: [] })), { e: 'req_now', working: ['R2'] }, { e: 'action', on: 'T1/S1', n: 1, no: 1, tool: 'read_file', target: 'a.txt', state: 'ok', ms: 1 });
		const v = show(s.source());
		const seen = () => v.all('.job-req').map(el => el.dataset.req);
		assert.deepStrictEqual([seen(), v.texts('.job-kind[data-kind="requirements"] > summary')], [[], ['Requirements1 being worked on6 not begun']]);
		v.kind('requirements');
		assert.deepStrictEqual(seen(), ['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7']);
		v.kind('requirements');
		s.add(1, { e: 'report', on: 'T1/S1', n: 1, by: 'text', text: 'done' }, { e: 'checking', on: 'T1/S1', n: 1 });
		v.view.draw(s.source());
		assert.deepStrictEqual([seen(), v.texts('.job-kind[data-kind="requirements"] > summary')], [[], ['Requirements7 being checked']]);
		s.add(1, { e: 'attempt', on: 'T1/S1', n: 2, start: 'retry' }, { e: 'req_state', id: 'R3', state: 'open', now: 'correcting', why: 'x' }, { e: 'req_state', id: 'R4', state: 'met' });
		v.view.draw(s.source());
		assert.deepStrictEqual(seen(), ['R3']);
	});

	test('UI-248: several tasks: one closed line that tells what went wrong, also a requirement that is not met', () => {
		const v = show(endedJob(undefined, id()).source(false));
		assert.deepStrictEqual([v.texts('.job-kind'), v.all('.job-kind .job-toned').map(el => el.classList.contains(toneClass('bad'))), v.all('.job-task').length],
			[['Tasks3 of 6 tasks done, 1 conditionally, 1 waiting, 1 failed, 1 not needed1 failed2 not checked2 requirements failed'], [true, true, false, true], 0]);
		assert.ok(v.view.reveal('T3'));
		assert.strictEqual(v.one('.job-target')?.dataset.row, 't:T3');
	});

	test('UI-248: what the user opened while the run went on is not taken away at its end', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false).add(1, { e: 'req_now', working: ['R1'] }, { e: 'action', on, n: 1, no: 1, tool: 'read_file', target: 'a.txt', state: 'ok', ms: 1 });
		const v = show(s.source());
		v.click('.job-req[data-req="R1"] > .job-done-for > summary');
		s.add(1, { e: 'end', state: 'stopped' });
		v.view.draw(s.source(false));
		assert.deepStrictEqual(v.all('details[open]').map(d => d.dataset.row), ['n:requirements', 'f:R1']);
		assert.match(v.texts('.job-kind[data-kind="steps"]')[0], /^Steps1 step1 action.*the last one was stopped$/);
		v.kind('requirements');
		assert.strictEqual(v.all('details[open]').length, 0);
	});

	test('UI-246: many steps: the newest ones stand there, the others are in one row, and a call in them is found', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false).add(1, ...Array.from({ length: 45 }, (_, i): JobEventInput => ({ e: 'action', on, n: 1, no: i + 1, tool: 'read_file', target: 'a.txt', said: `Look ${i + 1}.`, state: 'ok', ms: 1 })));
		const v = show(s.source());
		assert.strictEqual(v.all('.job-work-step').length, 1);
		v.kind('steps');
		const steps = () => v.all('.job-plan > .job-work-step').length;
		assert.deepStrictEqual([v.texts('.job-plan > .job-earlier'), steps(), v.all('.job-work-step').length], [['Earlier steps (Step 1 to 20)'], 25, 25]);
		assert.ok(v.view.revealCall(3));
		assert.deepStrictEqual([v.one('.job-target')?.dataset.row, v.all('.job-earlier .job-work-step').length], ['c:3', 20]);
	});

	test('UI-246: under each check the commands that were tried for it; the running one is seen at once, one that was cut off never looks as if it ran', () => {
		const on = 'T1/S1';
		const s = oneAiJob(false);
		const v = show(s.source());
		const tried = (no: number, cases: number[], more: { ms?: number; notRun?: string } = {}): JobEventInput => ({ e: 'look_try', on, n: 1, no, command: `try number ${no}\nand more`, cases: cases.map(c => `${on}/C${c}`), ...more });
		const rows = (at: string) => v.all(`${at} .job-try > summary`).map(el => textOf(el).replace(/\d+(?::\d\d)+$/, '0:00'));
		s.add(1, { e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'step_state', id: on, state: 'checking' }, { e: 'checking', on, n: 1 }, { e: 'req_now', checking: ['R1', 'R2'] }, tried(1, [1, 2]));
		v.view.draw(s.source());
		const [r1, r2, r3] = [1, 2, 3].map(n => `.job-req[data-req="R${n}"]`);
		assert.deepStrictEqual([rows(r1), rows(r2), rows(r3), rows('.job-try-now'), v.all('.job-checks[open]').length], [[], [], [], ['Checking now: try number 1 and more0:00'], 0], 'once, not under each requirement');
		s.add(1, tried(1, [1, 2], { ms: 3000 }), tried(2, [1], { ms: 1, notRun: 'It is not allowed' }), tried(3, []));
		v.view.draw(s.source());
		assert.deepStrictEqual([rows(r1), rows(r2)], [[], []]);
		s.add(1, tried(3, [], { ms: 5 }));
		v.view.draw(s.source());
		assert.deepStrictEqual(rows('.job-try-now'), ['Last check: try number 3 and moredone, 0 s'], 'UI-253: it stays between two commands');
		s.add(1, tried(3, []));
		v.view.draw(s.source());
		v.click(`${r1} > .job-checks > summary`);
		assert.deepStrictEqual([rows(r1).length, rows(r1)[1], v.one(`${r1} .codicon-terminal`) !== null], [2, 'try number 2 and morenot runIt is not allowed', true]);
		v.kind('checks');
		v.click('.job-step > summary');
		assert.deepStrictEqual([v.all('.job-try-now').length, v.all('.job-calls-now-list > *').map(el => textOf(el).replace(/\d+(?::\d\d)+$/, '0:00')), rows('.job-role[data-role="verifier"]')],
			[0, ['try number 1 and more3.0 s', 'try number 2 and morenot run', 'try number 3 and more0:00'], []], 'UI-253: Checks, opened, has all of them, the newest at the bottom, also one that is for no check');
		s.add(1, tried(4, [2]), { e: 'end', state: 'stopped' });
		v.view.draw(s.source(false));
		v.click(`${r2} > .job-checks > summary`);
		assert.deepStrictEqual([textOf(v.one(`${r2} > .job-checks > summary`)), rows(r2)[1], v.all('.codicon-modifier-spin').length], ['How it was checked1 check1 without a result', 'try number 4 and morestopped before it ended', 0]);
		v.click(`${r2} .job-try > summary`);
		assert.strictEqual(v.one(`${r2} .job-try pre`)!.textContent, 'try number 1\nand more');
	});

	test('UI-253: the line of the check always says something, and a command that is over at once does not flash', async () => {
		const on = 'T1/S1';
		const s = new JobScript(id(), 'Make it red', Date.now(), ONE_AI);
		const all = oneAiJob(false).events.slice(1);
		all.forEach(({ at: _at, ...ev }) => s.add(0, ev as JobEventInput));
		const v = show(s.source());
		const line = () => textOf(v.one('.job-try-now')).replace(/\d+:\d\d$/, '0:00');
		const tried = (no: number, ms?: number): JobEventInput => ({ e: 'look_try', on, n: 1, no, command: `cd "/a b" && node look${no}.mjs`, cases: [], ...(ms === undefined ? {} : { ms }) });
		const draw = (...more: JobEventInput[]) => { s.add(0, ...more); v.view.draw(s.source()); return line(); };
		assert.deepStrictEqual([
			draw({ e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }), draw(tried(1)), draw(tried(1, 200))
		], ['Checking now: no command yet', 'Checking now: node look1.mjs0:00', 'Checking now: node look1.mjs0:00']);
		const row = v.one('.job-try-now > *');
		await timeout(1150);
		assert.deepStrictEqual([line(), draw(tried(2)), row === v.one('.job-try-now > *')], ['Last check: node look1.mjsdone, 0.2 s', 'Checking now: node look2.mjs0:00', true]);
	});

	test('UI-244: what the AI does and says is a list that only grows; the row of the step and the list stay while the words change', () => {
		const on = 'T1/S1';
		const s = new JobScript(id(), 'Make it red')
			.add(1, { e: 'task', id: 'T1', title: 'Make it red', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Make it red', expected: [], files: [] },
				{ e: 'step_state', id: on, state: 'running' }, { e: 'attempt', on, n: 1, start: 'first' }, { e: 'action', on, n: 1, no: 1, tool: 'read_file', target: 'a.txt', said: 'First I look at the file.', state: 'ok', ms: 5 });
		const v = show(s.source());
		v.view.reveal(on);
		const kept = () => ['.job-step > summary > .job-row', '.job-calls-now', '.job-last-call', '.job-said', '.job-role-head'].map(x => v.one(x));
		const before = kept();
		assert.ok(before.every(x => x), before.map(String).join());
		const words = () => textOf(v.one('.job-step > summary .job-live'));
		const seen = [words()];
		const place = { role: 'executor' as const, task: 'T1', step: on };
		const replies = repliesOf(s.source().job);
		replies.event(s, { kind: 'step_start', step: 2 }, place, Date.now());
		s.add(1, { e: 'action', on, n: 1, no: 2, tool: 'edit_file', target: 'a.txt', said: 'It is blue. I make it red.', state: 'failed', ms: 5 });
		v.view.draw(s.source());
		seen.push(words());
		assert.deepStrictEqual(seen.map(x => x.replace(/ ?\d+:\d\d$/, '')), ['working', 'waiting for the model']);
		assert.deepStrictEqual(kept().map((x, i) => x === before[i]), [true, true, true, true, true]);
		assert.deepStrictEqual(v.all('.job-calls-now-list > *').map(textOf), ['First I look at the file.', 'read file a.txt', 'It is blue. I make it red.', 'edit file a.txtfailed']);
	});

	test('the attempts of a step stand from the newest to the oldest, also in the row of many; what is open stays with its attempt', () => {
		const on = 'T1/S1';
		const s = new JobScript(id(), 'Make it red')
			.add(1, { e: 'goal', goal: 'It is red', constraints: [] }, { e: 'task', id: 'T1', title: 'Make it red', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Make it red', expected: ['it is red'] });
		const attempt = (n: number) => s.add(1, { e: 'attempt', on, n, start: n === 1 ? 'first' : 'retry' });
		[1, 2, 3].forEach(attempt);
		const v = show(s.source());
		v.view.reveal(on);
		const shown = () => v.all('.job-attempt').map(el => el.dataset.n);
		const open = () => v.all('details.job-attempt[open]').map(el => el.dataset.n);
		const few = [shown(), v.all('.job-earlier').length];
		v.click('details.job-attempt[data-n="1"] > summary');
		attempt(4);
		v.view.draw(s.source());
		const four = [shown(), open()];
		[5, 6].forEach(attempt);
		v.view.draw(s.source());
		const closed = [shown(), v.texts('.job-earlier > summary')];
		v.click('.job-earlier > summary');
		assert.deepStrictEqual([few, four, closed, [shown(), open()]], [
			[['3', '2', '1'], 0], [['4', '3', '2', '1'], ['1']], [['6'], ['Earlier attempts (5)']], [['6', '5', '4', '3', '2', '1'], ['1']]
		]);
	});

	test('an attempt begins with what is different; what came out as before is closed, a failure never is (UI-230)', () => {
		const on = 'T1/S1';
		const s = new JobScript(id(), 'Make it red').add(1, { e: 'task', id: 'T1', title: 'Make it red', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Make it red', expected: [] },
			...[1, 2, 3, 4].map((n): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers: 'red', what: `red ${n}`, how: 'command', kind: 'new', command: 'npm test', by: 'verifier' })));
		const attempt = (n: number, passes: readonly number[]) => s.add(1, { e: 'attempt', on, n, start: n === 1 ? 'first' : 'retry' }, { e: 'checking', on, n },
			...[1, 2, 3, 4].map((c): JobEventInput => ({ e: 'got', on, n, id: `${on}/C${c}`, got: passes.includes(c) ? 'pass' : 'fail' })), { e: 'judge', on, n, by: 'judge', progress: 'none', decision: 'retry', why: 'no' });
		attempt(1, [1, 2]); attempt(2, [1, 2]); attempt(3, [1, 2, 3]);
		const v = show(s.source());
		v.view.reveal(on);
		const newest = '.job-attempt[data-n="3"]';
		assert.deepStrictEqual([v.texts(`${newest} > .job-change`), v.one(newest)!.firstElementChild!.className, v.texts(`${newest} .job-same > summary`)], [['1 newly passed, 1 still fails'], 'job-change', ['2 same as before']]);
		assert.deepStrictEqual(v.all(`${newest} .job-case`).map(c => c.dataset.case), [`${on}/C4`, `${on}/C3`]);
		assert.match(v.texts('details.job-attempt[data-n="2"] > summary').join(), /Same 2 failures as attempt 1$/);
		// (what could not be judged is no pass: the closed row says so)
		const two = new JobScript(id(), 'Make it red').add(1, { e: 'task', id: 'T1', title: 'Make it red', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Make it red', expected: [] },
			...[1, 2, 3, 4].map((n): JobEventInput => ({ e: 'case', id: `${on}/C${n}`, covers: 'red', what: `red ${n}`, how: 'command', kind: 'new', command: 'npm test', by: 'verifier' })));
		[1, 2].forEach(n => two.add(1, { e: 'attempt', on, n, start: n === 1 ? 'first' : 'retry' }, { e: 'checking', on, n },
			...(['pass', 'unclear', 'not_run', 'fail'] as const).map((got, i): JobEventInput => ({ e: 'got', on, n, id: `${on}/C${i + 1}`, got })), { e: 'judge', on, n, by: 'judge', progress: 'none', decision: 'retry', why: 'no' }));
		const w = show(two.source());
		w.view.reveal(on);
		assert.deepStrictEqual(w.texts('.job-attempt[data-n="2"] .job-same > summary'), ['3 same as before: 1 passed, 2 not judged']);
		// (a link to a test in the closed row opens it)
		v.view.reveal(`${on}/C1`);
		assert.strictEqual(v.all(`${newest} .job-same[open] .job-case[data-case="${on}/C1"]`).length, 1);
	});

	test('a job that ended with a question: only the box asks it; the words of the states are those of the tasks; the attempt before is one click away', () => {
		const v = show(played(samples.bigJob()));
		v.kind('tasks');
		assert.deepStrictEqual([v.texts('.job-state'), v.all('.job-question').length, v.all('.job-end-why').length, v.texts('.job-filter')], [['Goal not reached'], 1, 0, ['All 7', 'Waiting 2', 'Done conditionally 1', 'Done 3', 'Not needed 1']]);
		v.view.reveal('T1/S1');
		assert.deepStrictEqual(v.texts('.job-target > .job-body > .job-attempt > summary').map(t => t.replace(/ at [\d:]{8}/, ' ')), ['Attempt 1 First try 1 of 2 tests passedTry again']);
	});

	test('done conditionally: the row says only that; its details begin with the numbers and what could not be judged (UI-229)', () => {
		const v = show(endedJob(undefined, id()).source());
		v.openAll();
		const task = '.job-tree .job-task[data-task="T2.1"]';
		assert.match(textOf(v.one(`${task} > summary`)), /^T2\.1 The form ?Done conditionally$/);
		assert.ok(v.one(`${task} > summary .codicon-pass`)!.classList.contains(toneClass('ok')));
		const body = v.one(`${task} > .job-body`)!;
		assert.deepStrictEqual([body.firstElementChild!.className, textOf(body.querySelector('.job-judged > .job-text')), Array.from(body.querySelectorAll('.job-judged > .job-point')).map(textOf)],
			['job-judged', '1 of 2 checks passed. 1 could not be judged:', ['The page looks the same in Safari (There is no Safari here)']]);
		assert.match(v.texts('.job-progress-text').join(), /^3 of 6 tasks done, 1 conditionally, /);
	});

	test('only the tasks in one state; the graph and the list show the same tasks', () => {
		const v = show(bigJob(undefined, id()).source());
		try {
			v.click('.job-filter[data-state="blocked"]');
			assert.deepStrictEqual(v.all('.job-tree .job-task').map(t => t.dataset.task), ['T2', 'T4', 'T5']);
			v.click('.job-filter[data-state=""]');
			v.click('[data-mode="list"]');
			assert.deepStrictEqual(v.all('.job-pool .job-task').map(t => t.dataset.task), ['T3', 'T2.1', 'T4', 'T5', 'T2.2', 'T1']);
			v.click('[data-mode="graph"]');
			assert.deepStrictEqual([v.all('.job-graph').length, v.all('.job-tree').length], [1, 0]);
			v.view.reveal('T3');
			assert.deepStrictEqual(v.texts('.job-detail-head'), ['T3 Server routeRunning']);
		} finally {
			v.click('[data-mode="tree"]');
		}
	});

	test('a task begins now by a right-click or by the button in its details; a grey item says why not (UI-227)', async () => {
		const task = (n: number, title: string, file: string): JobEventInput => ({ e: 'task', id: `T${n}`, title, why: 'You asked for it.', serves: [], output: 'change', doneWhen: [title], changes: [file], size: 'small', by: 'plan' });
		const job = new JobScript(id(), 'Write the pages of the shop').add(1,
			task(1, 'Prices', 'a.txt'), task(2, 'Opening hours', 'b.txt'), task(3, 'Start page', 'c.txt'), task(4, 'Map', 'd.txt'), task(5, 'Old prices', 'a.txt'), task(6, 'Logo', 'e.txt'),
			{ e: 'need', task: 'T3', on: 'T1', kind: 'completion', state: 'open' }, { e: 'phase', phase: 'working' },
			{ e: 'task_state', task: 'T1', state: 'running' }, { e: 'task_state', task: 'T6', state: 'completed' },
			{ e: 'blocker', task: 'T4', kind: 'aside', what: 'Two tries did not work.' }, { e: 'task_state', task: 'T4', state: 'blocked' });
		const said: string[] = [];
		const v = show(job.source(), { startNow: t => { const now = startNow({ job: job.job, add: input => { job.add(1, input); return job.events.at(-1)!; } }, t); said.push(now.why ?? t); return now; } }, true);
		const body = mainWindow.document;
		const closeMenu = () => body.querySelector('.acc-menu')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
		const menu = () => Array.from(body.querySelectorAll<HTMLElement>('.acc-menu .acc-menu-item'));
		const rightClick = async (selector: string) => {
			await timeout(0); // (a popup listens for Escape after the click that opened it)
			closeMenu();
			v.one(selector)!.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 20 }));
			return menu().map(i => [textOf(i), i.getAttribute('aria-disabled')]);
		};
		try {
			for (const [mode, row] of [['graph', (t: string) => `.job-node[data-task="${t}"]`], ['tree', (t: string) => `.job-tree .job-task[data-task="${t}"] > summary`], ['list', (t: string) => `.job-pool .job-task[data-task="${t}"] > summary`]] as const) {
				v.click(`[data-mode="${mode}"]`);
				const menus = [];
				for (const t of ['T1', 'T2', 'T3', 'T4', 'T5', 'T6']) {
					menus.push(await rightClick(row(t)));
				}
				assert.deepStrictEqual(menus, [
					[],
					[['Run nowStarts it as an extra task. Uses more tokens at the same time.', null]],
					[['Run nowT1 has to be done first.', 'true']],
					[['Retry nowTries it again in another way.', null]],
					[['Run nowT1 is changing the same file: a.txt.', 'true']],
					[]
				], mode);
			}
			// (a grey item does nothing)
			await rightClick('.job-pool .job-task[data-task="T3"] > summary');
			menu()[0].click();
			assert.deepStrictEqual(said, []);

			v.view.reveal('T2');
			v.click('[data-mode="graph"]');
			v.click('.job-node[data-task="T2"]');
			assert.deepStrictEqual(v.texts('.job-detail .job-start'), ['Run nowStarts it as an extra task. Uses more tokens at the same time.']);
			v.click('.job-detail .job-start .acc-btn');
			assert.deepStrictEqual([said, v.texts('.job-node[data-task="T2"] .job-node-label'), v.all('.job-detail .job-start').length], [['T2'], ['Starting'], 0]);

			// the engine says no at the last moment: the reason stands under the tools until the task can begin
			await rightClick('.job-node[data-task="T4"]');
			job.add(1, { e: 'task_state', task: 'T1', state: 'completed' }, { e: 'task_state', task: 'T4', state: 'running' });
			menu()[0].click();
			assert.deepStrictEqual([said.length, menu().length], [2, 0]);
			job.add(1, { e: 'end', state: 'stopped', why: 'You stopped it.' });
			v.view.draw(job.source());
			assert.deepStrictEqual([await rightClick('.job-node[data-task="T5"]'), v.all('.job-not-started').length], [[], 0]);
		} finally {
			await timeout(0);
			closeMenu();
			v.click('[data-mode="tree"]');
		}
		// (nobody can start it here: neither menu nor button)
		const quiet = show(bigJob(undefined, id()).source());
		quiet.openAll();
		assert.strictEqual(quiet.all('.job-start').length, 0);
	});

	test('200 tasks with 5 steps each: a change is drawn within one frame, and closed rows make nothing', () => {
		const s = new JobScript(id(), 'A very large piece of work');
		s.add(1, { e: 'goal', goal: 'Much work', constraints: [] }, { e: 'req', id: 'R1', title: 'All of it', doneWhen: ['it is done'] });
		for (let t = 1; t <= 200; t++) {
			const task = `T${t}`;
			s.add(1, { e: 'task', id: task, title: `Part ${t}`, serves: ['R1'], output: 'change', doneWhen: ['it is there'], size: 'large', by: 'plan' }, { e: 'task_state', task, state: 'running' }, { e: 'plan', task, v: 1, by: 'planner' });
			for (let n = 1; n <= 5; n++) {
				const on = `${task}/S${n}`;
				s.add(1, { e: 'step', id: on, title: `Step ${n}`, expected: ['it is there'] }, { e: 'attempt', on, n: 1, start: 'first' }, { e: 'action', on, n: 1, no: t * 10 + n, tool: 'anyagent_read_file', target: `f${n}`, state: 'ok', ms: 1 }, { e: 'step_state', id: on, state: 'accepted' });
			}
		}
		const v = show(s.source());
		const elements = v.all('*').length;
		assert.ok(elements < 200 * 18, `${elements} elements for 200 closed tasks`);
		v.view.reveal('T100/S3');
		const times: number[] = [];
		for (let i = 0; i < 20; i++) {
			const source = s.add(1, { e: 'action', on: 'T100/S3', n: 1, no: 9000 + i, tool: 'anyagent_read_file', target: `g${i}`, state: 'ok', ms: 1 }).source();
			const from = performance.now();
			v.view.draw(source);
			times.push(performance.now() - from);
		}
		const middle = times.sort((a, b) => a - b)[10];
		assert.ok(middle < 50, `${middle.toFixed(1)} ms for one drawing`);
	});
});
