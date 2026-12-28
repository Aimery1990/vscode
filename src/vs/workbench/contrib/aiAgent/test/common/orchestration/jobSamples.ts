/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { AgentLoopEvent, IAgentToolOutcome } from '../../../common/agentLoop.js';
import { IRunLogLine, runLogLineText } from '../../../common/aiAgentRunLog.js';
import { AiAgentRunRecorder, IRunLogPlace, IRunLogRaw } from '../../../common/aiAgentRunRecorder.js';
import { AttemptStart, BlockedKind, CaseResult, Decision, FailureCause, IJobAction, IJobFile, JobEvent, JobEventInput, JobRole, JobStore, JudgedBy, ProgressClass } from '../../../common/orchestration/jobModel.js';

/*
 * AI-07: jobs as the engine plays them, for the tests of the log, the words, the older timeline and the facts. The events
 * go into a JobStore and into the recorder of the run log, the tool calls come from the loop as in a real run.
 */

/** A tool call: the tool, its arguments, what it was made on. */
export interface ISampleCall {
	readonly tool: string;
	readonly args: Readonly<Record<string, unknown>>;
	readonly on: string;
	readonly why?: string;
	readonly state?: Exclude<IJobAction['state'], 'running'>;
	readonly outcome?: Partial<IAgentToolOutcome>;
}

const plain = (path: string) => path.split('/').pop()!;
export const read = (path: string, why?: string): ISampleCall => ({ tool: 'anyagent_read_file', args: { path }, on: path, why });
export const edit = (path: string, why?: string): ISampleCall => ({ tool: 'anyagent_edit_file', args: { path, old_text: 'a', new_text: 'b' }, on: path, why, outcome: { realChange: true, made: [plain(path)], changedFiles: [`/p/${path}`] } });
export const run = (command: string, state: 'ok' | 'failed' = 'ok', output = ''): ISampleCall => ({
	tool: 'anyagent_run_command', args: { command }, on: command, state,
	outcome: { text: JSON.stringify({ success: state === 'ok', command, exit_code: state === 'ok' ? 0 : 1, stdout: output }), ...(state === 'ok' ? {} : { commandFailed: true }) }
});

/** What the test cases of an attempt gave, by their number: the result, why, what shows it. */
type Results = Readonly<Record<number, CaseResult | readonly [CaseResult, string, string?]>>;

interface ISampleAttempt {
	readonly start?: AttemptStart;
	readonly calls?: readonly ISampleCall[];
	readonly report?: string | { readonly kind: BlockedKind; readonly text: string };
	readonly files?: readonly IJobFile[];
	readonly got?: Results;
	/** Undefined: the attempt goes on. */
	readonly judge?: readonly [JudgedBy, ProgressClass, Decision, string, { readonly causes?: readonly FailureCause[]; readonly next?: string; readonly keep?: boolean; readonly evidence?: readonly string[]; readonly corrected?: string }?];
}

export class PlayedJob extends Disposable {
	readonly raws: IRunLogRaw[] = [];
	readonly recorder = new AiAgentRunRecorder(raw => this.raws.push(raw), () => this.ms);
	readonly store: JobStore;
	private ms: number;
	private no: number;

	/** `earlier`: the round before; it goes on in a new log. */
	constructor(request: string, earlier?: PlayedJob, from = Date.UTC(2026, 11, 25, 9)) {
		super();
		this.ms = earlier ? earlier.ms + 3600_000 : from;
		this.no = earlier?.no ?? 0;
		this.store = this._register(new JobStore('job-1', request, earlier?.store.events, () => new Date(this.ms)));
		this._register(this.store.onDidAdd(ev => this.recorder.job(ev)));
		const round = earlier ? this.store.job.round + 1 : 1;
		this.recorder.start({ card: 'Builder', goal: request, model: 'gpu-llm', provider: 'custom-openai', limits: {}, round });
		this.add({ e: 'start', id: 'job-1', round, request, model: 'gpu-llm' });
	}

	get job() { return this.store.job; }
	get events(): readonly JobEvent[] { return this.store.events; }

	/** Each event is a second later than the one before. */
	add(...events: readonly JobEventInput[]): void {
		for (const ev of events) {
			this.ms += 1000;
			this.store.add(ev);
		}
	}

	loop(event: AgentLoopEvent, place: IRunLogPlace): void {
		this.recorder.event(event, undefined, place);
	}

	/** A call begins; the function that comes back ends it (others may go on meanwhile). */
	begin(on: string, n: number, c: ISampleCall): () => void {
		const no = ++this.no;
		const place: IRunLogPlace = { role: 'executor', task: on.split('/')[0], step: on, attempt: n, no };
		const call = { id: `call-${no}`, name: c.tool, args: { ...c.args }, ...(c.why ? { why: c.why } : {}) };
		const action = { e: 'action' as const, on, n, no, tool: c.tool, target: c.on, ...(c.why ? { why: c.why } : {}) };
		this.add({ ...action, state: 'running' });
		this.loop({ kind: 'tool_call', step: 1, call }, place);
		return () => {
			const outcome: IAgentToolOutcome = { text: JSON.stringify({ success: c.state !== 'failed' }), ...(c.state === 'failed' ? { isError: true } : c.state === 'blocked' ? { blocked: 'not allowed', notRun: { by: 'user' } } : {}), ...c.outcome };
			this.add({ ...action, state: c.state ?? 'ok', ms: 2000, ...(outcome.made ? { changed: outcome.made } : {}) });
			this.loop({ kind: 'tool_result', step: 1, call, outcome, durationMs: 2000 }, place);
		};
	}

	/** The work of an attempt from its beginning to the decision. */
	attempt(on: string, n: number, o: ISampleAttempt): void {
		this.add({ e: 'attempt', on, n, start: o.start ?? (n === 1 ? 'first' : 'retry') });
		if (o.start !== 'recheck') {
			this.loop({ kind: 'step_start', step: 1 }, { role: 'executor', task: on.split('/')[0], step: on, attempt: n });
		}
		(o.calls ?? []).forEach(c => this.begin(on, n, c)());
		if (typeof o.report === 'string') {
			this.add({ e: 'report', on, n, by: 'text', text: o.report });
		} else if (o.report) {
			this.add({ e: 'report', on, n, by: 'blocked', ...o.report });
		}
		if (o.files) {
			this.add({ e: 'changed', on, n, files: o.files });
		}
		if (o.got) {
			this.add({ e: 'checking', on, n });
			for (const [c, r] of Object.entries(o.got)) {
				const [got, why, evidence] = typeof r === 'string' ? [r] : r;
				this.add({ e: 'got', on, n, id: `${on}/C${c}`, got, ...(why ? { why } : {}), ...(evidence ? { evidence } : {}), ms: 300 });
			}
		}
		if (o.judge) {
			const [by, progress, decision, why, more] = o.judge;
			this.add({ e: 'judge', on, n, by, progress, decision, why, ...more });
		}
	}

	use(role: JobRole, what: string, input: number, output: number, on?: string): void {
		this.add({ e: 'use', role, what, ...(on ? { task: on.split('/')[0], on } : {}), model: 'gpu-llm', calls: 1, input, output, ms: 1500 });
	}

	/** The lines as they come out of the masks: the call and its result beside the other fields. */
	lines(): IRunLogLine[] {
		return this.raws.map(({ line, call }) => ({
			...line, ...(call ? { call: typeof call.args === 'string' ? call.args : JSON.stringify(call.args) } : {}), ...(call?.result !== undefined ? { result: call.result } : {})
		}));
	}

	/** The log file. */
	text(): string {
		return this.lines().map(l => `${runLogLineText(l)}\n`).join('');
	}
}

const ALL_PASSED = (n: number) => ['rule', 'progress', 'continue', n === 1 ? 'The test passed' : `All ${n} tests passed`] as const;

/** One small task, done at the first try. */
export function smallJob(): PlayedJob {
	const j = new PlayedJob('Fix the year in the footer: it still says 2025.');
	j.use('planner', 'plan', 900, 120);
	j.add(
		{ e: 'goal', goal: 'The footer shows the year of today', constraints: [] },
		{ e: 'req', id: 'R1', title: 'The footer shows the right year', quote: 'Fix the year in the footer', doneWhen: ['the footer shows 2026'] },
		{ e: 'task', id: 'T1', title: 'Show the year of today in the footer', why: 'The year is written by hand', serves: ['R1'], output: 'change', doneWhen: ['the footer shows 2026'], changes: ['web/footer.js'], size: 'small', by: 'plan' },
		{ e: 'phase', phase: 'working' },
		{ e: 'task_state', task: 'T1', state: 'ready' }, { e: 'task_state', task: 'T1', state: 'running' },
		{ e: 'plan', task: 'T1', v: 1, by: 'program' },
		{ e: 'step', id: 'T1/S1', title: 'Show the year of today in the footer', why: 'The year is written by hand', expected: ['the footer shows 2026'], files: ['web/footer.js'] },
		{ e: 'case', id: 'T1/S1/C1', covers: 'the footer shows 2026', what: 'The footer has the year of today', how: 'command', kind: 'new', command: 'node test/footer.mjs', by: 'verifier' },
		{ e: 'case_before', id: 'T1/S1/C1', got: 'fail', why: 'exit code 1' },
		{ e: 'step_state', id: 'T1/S1', state: 'running' });
	j.attempt('T1/S1', 1, {
		calls: [read('web/footer.js', 'See how the year gets there'), edit('web/footer.js', 'Take the year from the clock')], report: 'The footer takes the year from the clock now.',
		files: [{ path: 'web/footer.js', change: 'changed' }], got: { 1: ['pass', 'exit code 0', 'footer: 2026'] }, judge: ALL_PASSED(1)
	});
	j.use('executor', 'work', 5000, 400, 'T1/S1');
	j.add({ e: 'step_state', id: 'T1/S1', state: 'accepted' }, { e: 'result', task: 'T1', text: 'The footer takes the year from the clock now.', files: [{ path: 'web/footer.js', change: 'changed' }] },
		{ e: 'task_state', task: 'T1', state: 'completed' }, { e: 'req_state', id: 'R1', state: 'met' }, { e: 'end', state: 'done' });
	return j;
}

const WEATHER = 'Build a small weather page for our office: show the weather of today from the weather service, keep the last 7 days in a file, and write a short guide for the office. Use no new packages. If the service needs a key, tell me where to put it.';

/**
 * Six tasks, two of them worked on at the same time: a retry, a wrong test that is corrected, a second plan, a task that is split, one that waits
 * for the user, one that is not needed, one that could not be checked completely. It ends with one task waiting.
 */
export function bigJob(): PlayedJob {
	const j = new PlayedJob(WEATHER);
	j.use('planner', 'plan', 2100, 800);
	const task = (id: string, title: string, serves: string, doneWhen: readonly string[], more: Partial<Extract<JobEventInput, { e: 'task' }>> = {}): JobEventInput =>
		({ e: 'task', id, title, why: `It is needed for ${serves}`, serves: [serves], output: 'change', doneWhen, size: 'small', by: 'plan', ...more });
	j.add(
		{ e: 'goal', goal: 'A weather page for the office', constraints: ['Use no new packages'] },
		{ e: 'question', id: 'Q1', question: 'How often should the page ask the service?', assume: 'once an hour' },
		{ e: 'req', id: 'R1', title: 'The page shows the weather of today', quote: 'show the weather of today from the weather service', doneWhen: ['the page shows degrees Celsius', 'the page shows one word for the sky'] },
		{ e: 'req', id: 'R2', title: 'The last 7 days are in a file', quote: 'keep the last 7 days in a file', doneWhen: ['data/days.json has at most 7 days'] },
		{ e: 'req', id: 'R3', title: 'A short guide', quote: 'write a short guide for the office', doneWhen: ['docs/guide.md says how to open the page'] },
		{ e: 'req', id: 'R4', title: 'Where the key goes', quote: 'If the service needs a key, tell me where to put it', doneWhen: ['the answer says whether a key is needed'] },
		task('T1', 'Read the weather from the service', 'R1', ['getWeather() gives degrees Celsius and one word'], { gives: ['weather function'], changes: ['src/weather.js'], size: 'large' }),
		task('T2', 'Show the weather on the page', 'R1', ['the page shows the weather of the office'], { changes: ['web/index.html'] }),
		task('T3', 'Keep the last 7 days', 'R2', ['data/days.json has at most 7 days'], { changes: ['src/days.js'], size: 'large' }),
		task('T4', 'Write the guide', 'R3', ['docs/guide.md says how to open the page'], { changes: ['docs/guide.md'] }),
		task('T5', 'Find out whether the service needs a key', 'R4', ['the answer says whether a key is needed'], { output: 'answer', gives: ['key needed'], changes: [] }),
		task('T6', 'Say in the guide where the key goes', 'R4', ['docs/guide.md says where the key goes'], { changes: ['docs/guide.md'] }),
		{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'weather function', state: 'open' },
		{ e: 'need', task: 'T4', on: 'T2', kind: 'completion', state: 'open' },
		{ e: 'need', task: 'T6', on: 'T5', kind: 'condition', when: 'the service needs a key', state: 'open' },
		{ e: 'phase', phase: 'working' },
		{ e: 'task_state', task: 'T2', state: 'blocked', why: 'Waits for "weather function" from T1' },
		{ e: 'task_state', task: 'T4', state: 'blocked', why: 'Waits for T2' },
		{ e: 'task_state', task: 'T6', state: 'blocked', why: 'Waits for T5' },
		{ e: 'task_state', task: 'T1', state: 'analyzing' },
		{ e: 'plan', task: 'T1', v: 1, by: 'planner' },
		{ e: 'step', id: 'T1/S1', title: 'Ask the service for the weather', why: 'The page needs its numbers', expected: ['the service answers with the weather of the office'], files: ['src/weather.js'], gives: ['weather function'] },
		{ e: 'step', id: 'T1/S2', title: 'Turn the answer into degrees and a word', why: 'The service sends Kelvin and codes', expected: ['the degrees are Celsius', 'the sky is one word'], files: ['src/weather.js'] },
		{ e: 'case', id: 'T1/S1/C1', covers: 'the service answers with the weather of the office', what: 'getWeather() gives an answer', how: 'command', kind: 'new', command: 'node test/weather.mjs', by: 'verifier' },
		{ e: 'case', id: 'T1/S1/C2', covers: 'the service answers with the weather of the office', what: 'The tests that are there go on passing', how: 'command', kind: 'still', command: 'npm test', by: 'program' },
		{ e: 'case_before', id: 'T1/S1/C1', got: 'fail', why: 'exit code 1' }, { e: 'case_before', id: 'T1/S1/C2', got: 'pass' },
		{ e: 'task_state', task: 'T1', state: 'running' }, { e: 'step_state', id: 'T1/S1', state: 'running' });
	j.use('verifier', 'cases', 3000, 500, 'T1/S1');

	// T3 begins beside T1: it is split, and its first part works between the calls of T1
	j.add(
		{ e: 'task_state', task: 'T3', state: 'analyzing' },
		{ e: 'split', task: 'T3', join: 'src/days.js calls both parts' },
		task('T3.1', 'Write the day into the file', 'R2', ['the file has the day of today'], { parent: 'T3', by: 'split', changes: ['src/save.js'] }),
		task('T3.2', 'Drop the days before the last 7', 'R2', ['the file has at most 7 days'], { parent: 'T3', by: 'split', changes: ['src/drop.js'] }),
		{ e: 'need', task: 'T3.2', on: 'T3.1', kind: 'logical', state: 'open' },
		{ e: 'plan', task: 'T3.1', v: 1, by: 'program' },
		{ e: 'step', id: 'T3.1/S1', title: 'Write the day into the file', why: 'It is needed for R2', expected: ['the file has the day of today'] },
		{ e: 'case', id: 'T3.1/S1/C1', covers: 'the file has the day of today', what: 'The day of today is in the file', how: 'file', kind: 'new', file: 'data/days.json', contains: '2026-12-25', by: 'verifier' },
		{ e: 'task_state', task: 'T3.1', state: 'running' },
		{ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' }, { e: 'attempt', on: 'T3.1/S1', n: 1, start: 'first' });
	j.loop({ kind: 'step_start', step: 1 }, { role: 'executor', task: 'T1', step: 'T1/S1', attempt: 1 });
	j.loop({ kind: 'step_start', step: 1 }, { role: 'executor', task: 'T3.1', step: 'T3.1/S1', attempt: 1 });
	const reads = j.begin('T1/S1', 1, read('package.json', 'See which packages are there'));
	const writes = j.begin('T3.1/S1', 1, edit('src/save.js', 'Write the day'));
	writes();
	reads();
	j.begin('T1/S1', 1, edit('src/weather.js', 'Ask the service'))();
	j.add(
		{ e: 'report', on: 'T3.1/S1', n: 1, by: 'text', text: 'saveDay() writes the day.' }, { e: 'changed', on: 'T3.1/S1', n: 1, files: [{ path: 'src/save.js', change: 'created' }] },
		{ e: 'checking', on: 'T3.1/S1', n: 1 }, { e: 'got', on: 'T3.1/S1', n: 1, id: 'T3.1/S1/C1', got: 'pass', evidence: '"day": "2026-12-25"' },
		{ e: 'report', on: 'T1/S1', n: 1, by: 'tool', text: 'The service is asked now.', selfTest: ['node test/weather.mjs: exit code 1'], problems: ['The service did not answer'] },
		{ e: 'before', on: 'T1/S1', n: 1, ref: '1' }, { e: 'changed', on: 'T1/S1', n: 1, files: [{ path: 'src/weather.js', change: 'created' }] },
		{ e: 'judge', on: 'T3.1/S1', n: 1, by: 'rule', progress: 'progress', decision: 'continue', why: 'All 1 tests passed' }, { e: 'step_state', id: 'T3.1/S1', state: 'accepted' },
		{ e: 'result', task: 'T3.1', text: 'saveDay() in src/save.js writes the day.', files: [{ path: 'src/save.js', change: 'created' }] }, { e: 'task_state', task: 'T3.1', state: 'completed' },
		{ e: 'checking', on: 'T1/S1', n: 1 },
		{ e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C1', got: 'fail', why: 'exit code 1', evidence: 'getaddrinfo ENOTFOUND api.weather.example', ms: 900 }, { e: 'got', on: 'T1/S1', n: 1, id: 'T1/S1/C2', got: 'pass', ms: 4000 },
		{ e: 'judge', on: 'T1/S1', n: 1, by: 'judge', progress: 'none', decision: 'retry', why: 'The address of the service is wrong', causes: ['executor'], evidence: ['T1/S1/C1: getaddrinfo ENOTFOUND'], next: 'Take the address from config/service.json' });
	j.use('judge', 'judge', 1800, 200, 'T1/S1');
	j.attempt('T1/S1', 2, {
		calls: [read('config/service.json', 'The address is there'), edit('src/weather.js'), run('node test/weather.mjs', 'ok', 'ok 1')],
		report: 'The address comes from config/service.json.', files: [{ path: 'src/weather.js', change: 'changed' }], got: { 1: 'pass', 2: 'pass' }, judge: ALL_PASSED(2)
	});
	j.add(
		{ e: 'step_state', id: 'T1/S1', state: 'accepted' }, { e: 'artifact', task: 'T1', name: 'weather function', from: 'T1/S1', text: 'getWeather(city) in src/weather.js' },
		{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: 'weather function', state: 'met' }, { e: 'need', task: 'T3.2', on: 'T3.1', kind: 'logical', state: 'met' },
		{ e: 'case', id: 'T1/S2/C1', covers: 'the degrees are Celsius', what: '300 Kelvin are 27 degrees', how: 'command', kind: 'new', command: 'node test/degrees.mjs 28', by: 'verifier' },
		{ e: 'case', id: 'T1/S2/C2', covers: 'the sky is one word', what: 'Code 800 is "clear"', how: 'command', kind: 'new', command: 'node test/sky.mjs', by: 'verifier' },
		{ e: 'case_before', id: 'T1/S2/C1', got: 'fail' }, { e: 'case_before', id: 'T1/S2/C2', got: 'not_run', why: 'the function is not there yet' });

	// the first test was wrong, then the way was
	j.attempt('T1/S2', 1, {
		calls: [edit('src/weather.js', 'Turn Kelvin into Celsius')], report: 'Degrees and a word come back.', files: [{ path: 'src/weather.js', change: 'changed' }],
		got: { 1: ['fail', 'exit code 1', 'expected 28, got 27'], 2: ['fail', 'exit code 1', 'got "800"'] },
		judge: ['judge', 'none', 'revise', 'The test asks for 28, but 300 Kelvin are 27 degrees', { causes: ['verifier'], next: 'Test for 27', evidence: ['T1/S2/C1'] }]
	});
	j.add({ e: 'case_out', id: 'T1/S2/C1', why: '300 Kelvin are 27 degrees, not 28', quote: 'the degrees are Celsius' },
		{ e: 'case', id: 'T1/S2/C3', covers: 'the degrees are Celsius', what: '300 Kelvin are 27 degrees', how: 'command', kind: 'new', command: 'node test/degrees.mjs 27', by: 'verifier', late: true, replaces: 'T1/S2/C1' });
	j.attempt('T1/S2', 2, {
		start: 'recheck', got: { 2: ['fail', 'exit code 1', 'got "800"'], 3: 'pass' },
		judge: ['judge', 'partial', 'replan', 'The service sends a code, and there is no list of the codes', { causes: ['planning'], next: 'Take the word from the field "main"', keep: false }]
	});
	j.add(
		{ e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'There is no list of the codes', differs: 'The word comes from the field "main" of the answer', basis: 'the answer of the service in call 3', keeps: ['T1/S1'] },
		{ e: 'step', id: 'T1/S3', title: 'Take the word from the field "main"', why: 'The service sends the word itself', expected: ['the sky is one word', 'the word is easy to understand'], files: ['src/weather.js'] },
		{ e: 'case', id: 'T1/S3/C1', covers: 'the sky is one word', what: 'The sky is one word', how: 'command', kind: 'new', command: 'node test/sky.mjs', by: 'verifier' },
		{ e: 'case', id: 'T1/S3/C2', covers: 'the word is easy to understand', what: 'The word is easy to understand', how: 'look', kind: 'new', by: 'criteria' });
	j.attempt('T1/S3', 1, {
		calls: [edit('src/weather.js', 'Use the field "main"')], report: 'The word comes from "main".', files: [{ path: 'src/weather.js', change: 'changed' }],
		got: { 1: 'pass', 2: ['unclear', 'Nobody can say here how people read it'] }, judge: ['rule', 'progress', 'continue', '1 of 2 tests passed, the other one could not be decided']
	});
	j.add({ e: 'step_state', id: 'T1/S3', state: 'unproven', why: 'The word is easy to understand: not clear' }, { e: 'result', task: 'T1', text: 'getWeather() gives degrees Celsius and one word.', files: [{ path: 'src/weather.js', change: 'created' }] },
		{ e: 'task_state', task: 'T1', state: 'completed' });

	// T2 needs an answer of the user
	j.add(
		{ e: 'task_state', task: 'T2', state: 'running' }, { e: 'plan', task: 'T2', v: 1, by: 'program' },
		{ e: 'step', id: 'T2/S1', title: 'Show the weather on the page', why: 'It is needed for R1', expected: ['the page shows the weather of the office'] },
		{ e: 'case', id: 'T2/S1/C1', covers: 'the page shows the weather of the office', what: 'The page has the degrees', how: 'command', kind: 'new', command: 'node test/page.mjs', by: 'verifier' },
		{ e: 'case_before', id: 'T2/S1/C1', got: 'fail' });
	j.attempt('T2/S1', 1, {
		calls: [read('web/index.html', 'See the page')], report: { kind: 'user', text: 'The office has two addresses' },
		judge: ['judge', 'blocked', 'block', 'Only the user knows which of the two addresses the page is for', { causes: ['context'], next: 'Which address should the page use?' }]
	});
	j.add({ e: 'question', id: 'Q2', question: 'Which address should the page use, the one in the north or the one in the south?', task: 'T2' },
		{ e: 'blocker', task: 'T2', kind: 'user', what: 'the address of the office', question: 'Q2' }, { e: 'task_state', task: 'T2', state: 'blocked', why: 'Waits for your answer' });

	// the second part of T3, then both are put together
	j.add(
		{ e: 'plan', task: 'T3.2', v: 1, by: 'program' }, { e: 'step', id: 'T3.2/S1', title: 'Drop the days before the last 7', why: 'It is needed for R2', expected: ['the file has at most 7 days'] },
		{ e: 'case', id: 'T3.2/S1/C1', covers: 'the file has at most 7 days', what: 'Of 9 days 7 stay', how: 'command', kind: 'new', command: 'node test/drop.mjs', by: 'verifier' }, { e: 'task_state', task: 'T3.2', state: 'running' });
	j.attempt('T3.2/S1', 1, { calls: [edit('src/drop.js')], report: 'dropOld() keeps 7 days.', files: [{ path: 'src/drop.js', change: 'created' }], got: { 1: 'pass' }, judge: ALL_PASSED(1) });
	j.add({ e: 'step_state', id: 'T3.2/S1', state: 'accepted' }, { e: 'result', task: 'T3.2', text: 'dropOld() in src/drop.js keeps 7 days.', files: [{ path: 'src/drop.js', change: 'created' }] }, { e: 'task_state', task: 'T3.2', state: 'completed' },
		{ e: 'task_state', task: 'T3', state: 'ready', why: 'Its parts are done, now they are put together' }, { e: 'plan', task: 'T3', v: 1, by: 'program' },
		{ e: 'step', id: 'T3/S1', title: 'Put the parts together', why: 'src/days.js calls both parts', expected: ['data/days.json has at most 7 days'] },
		{ e: 'case', id: 'T3/S1/C1', covers: 'data/days.json has at most 7 days', what: 'After 9 days the file has 7', how: 'command', kind: 'new', command: 'node test/days.mjs', by: 'verifier' }, { e: 'task_state', task: 'T3', state: 'running' });
	j.attempt('T3/S1', 1, { calls: [edit('src/days.js')], report: 'src/days.js calls both.', files: [{ path: 'src/days.js', change: 'created' }], got: { 1: 'pass' }, judge: ALL_PASSED(1) });
	j.add({ e: 'step_state', id: 'T3/S1', state: 'accepted' }, { e: 'result', task: 'T3', text: 'The last 7 days are in data/days.json.', files: [{ path: 'src/days.js', change: 'created' }] }, { e: 'task_state', task: 'T3', state: 'completed' });

	// the answer of T5 makes T6 needless
	j.add(
		{ e: 'plan', task: 'T5', v: 1, by: 'program' }, { e: 'step', id: 'T5/S1', title: 'Find out whether the service needs a key', why: 'It is needed for R4', expected: ['the answer says whether a key is needed'] },
		{ e: 'case', id: 'T5/S1/C1', covers: 'the answer says whether a key is needed', what: 'The answer says whether a key is needed', how: 'answer', kind: 'new', by: 'criteria' }, { e: 'task_state', task: 'T5', state: 'running' });
	j.attempt('T5/S1', 1, { calls: [read('config/service.json')], report: 'The service needs no key: "auth": "none" in config/service.json.', got: { 1: ['pass', 'It says so', '"auth": "none"'] }, judge: ALL_PASSED(1) });
	j.add({ e: 'step_state', id: 'T5/S1', state: 'accepted' }, { e: 'artifact', task: 'T5', name: 'key needed', from: 'T5/S1', text: 'no' },
		{ e: 'result', task: 'T5', text: 'The service needs no key: "auth": "none" in config/service.json.', files: [] }, { e: 'task_state', task: 'T5', state: 'completed' },
		{ e: 'need', task: 'T6', on: 'T5', kind: 'condition', when: 'the service needs a key', state: 'not_met', why: 'the service needs no key' }, { e: 'task_state', task: 'T6', state: 'cancelled', why: 'Not needed: the service needs no key' },
		{ e: 'note', text: 'Nothing can go on without your answer' },
		{ e: 'req_state', id: 'R1', state: 'partly', why: 'T2 was not finished' }, { e: 'req_state', id: 'R2', state: 'met' }, { e: 'req_state', id: 'R3', state: 'not_met', why: 'T4 was not finished' }, { e: 'req_state', id: 'R4', state: 'met' },
		{ e: 'end', state: 'not_done', why: 'T2 waits for your answer' });
	return j;
}

/** The user answers and presses Continue: the rest is done in a second log. */
export function secondRound(first: PlayedJob): PlayedJob {
	const j = new PlayedJob(WEATHER, first);
	j.add({ e: 'phase', phase: 'working' }, { e: 'reply', id: 'Q2', reply: 'The one in the south' }, { e: 'unblocked', task: 'T2', why: 'you answered' }, { e: 'task_state', task: 'T2', state: 'running' });
	j.attempt('T2/S1', 2, { start: 'resume', calls: [edit('web/index.html', 'Show the weather')], report: 'The page shows the weather of the south office.', files: [{ path: 'web/index.html', change: 'changed' }], got: { 1: 'pass' }, judge: ALL_PASSED(1) });
	j.add({ e: 'step_state', id: 'T2/S1', state: 'accepted' }, { e: 'result', task: 'T2', text: 'web/index.html shows the weather of the south office.', files: [{ path: 'web/index.html', change: 'changed' }] }, { e: 'task_state', task: 'T2', state: 'completed' },
		{ e: 'need', task: 'T4', on: 'T2', kind: 'completion', state: 'met' }, { e: 'plan', task: 'T4', v: 1, by: 'program' },
		{ e: 'step', id: 'T4/S1', title: 'Write the guide', why: 'It is needed for R3', expected: ['docs/guide.md says how to open the page'] },
		{ e: 'case', id: 'T4/S1/C1', covers: 'docs/guide.md says how to open the page', what: 'The guide names the page', how: 'file', kind: 'new', file: 'docs/guide.md', contains: 'web/index.html', by: 'verifier' }, { e: 'task_state', task: 'T4', state: 'running' });
	j.attempt('T4/S1', 1, { calls: [edit('docs/guide.md')], report: 'The guide is there.', files: [{ path: 'docs/guide.md', change: 'created' }], got: { 1: 'pass' }, judge: ALL_PASSED(1) });
	j.add({ e: 'step_state', id: 'T4/S1', state: 'accepted' }, { e: 'result', task: 'T4', text: 'docs/guide.md says how to open the page.', files: [{ path: 'docs/guide.md', change: 'created' }] }, { e: 'task_state', task: 'T4', state: 'completed' },
		{ e: 'phase', phase: 'accepting' }, { e: 'req_state', id: 'R1', state: 'met' }, { e: 'req_state', id: 'R3', state: 'met' }, { e: 'phase', phase: 'writing' });
	j.use('writer', 'answer', 2500, 600);
	j.add({ e: 'end', state: 'done' });
	return j;
}
