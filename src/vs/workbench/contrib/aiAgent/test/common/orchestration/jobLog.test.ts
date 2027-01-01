/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { CREDENTIAL_MASK } from '../../../../customModules/common/credentialVault.js';
import { IRunLogLine, parseRunLogLines, RUN_LOG_LINE_MAX, runLogLineText } from '../../../common/aiAgentRunLog.js';
import { jobEventLine, jobEventsOf, JobLogReader, jobMarkdown, ownJobWords } from '../../../common/orchestration/jobLog.js';
import { applyJobEvent, Decision, DECISIONS, FAILURE_CAUSES, FailureCause, JOB_ROLES, JobEvent, JobEventKind, jobOfEvents, JobRole, newJob, TASK_STATES, TaskState } from '../../../common/orchestration/jobModel.js';
import { PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';
import { bigJob, PlayedJob, secondRound, smallJob } from './jobSamples.js';

type EventOf<K extends JobEventKind> = Extract<JobEvent, { readonly e: K }>;
type MayBeMissing<T> = { [F in keyof T]-?: undefined extends T[F] ? F : never }[keyof T];
/** An event in two parts: what it always has, and all it may have. A new kind or field is a compile error here. */
interface IParts<K extends JobEventKind> {
	readonly has: Omit<EventOf<K>, 'e' | 'at' | MayBeMissing<EventOf<K>>>;
	readonly may: Required<Pick<EventOf<K>, MayBeMissing<EventOf<K>>>>;
}

const EVERY: { readonly [K in Exclude<JobEventKind, 'action'>]: IParts<K> } = {
	start: { has: { id: 'job-1', round: 2, request: 'Write "it"\nand test it' }, may: { model: 'gpu-llm', asked: '1x2y-3z', flow: 'one_ai' } },
	own_rules: { has: { text: 'No new packages.\n\nAsk before you delete.' }, may: {} },
	phase: { has: { phase: 'accepting' }, may: {} },
	goal: { has: { goal: 'A page', constraints: ['no packages', ''] }, may: { commits: true } },
	question: { has: { id: 'Q1', question: 'Which one?' }, may: { assume: 'the first', task: 'T2' } },
	reply: { has: { id: 'Q1', reply: 'The second' }, may: {} },
	req: { has: { id: 'R1', title: 'It works', doneWhen: [] }, may: { quote: 'make it work', stage: 'S1' } },
	stage: { has: { id: 'S2', title: 'The page', needs: ['S1'] }, may: {} },
	stage_now: { has: { id: 'S2' }, may: {} },
	req_now: { has: {}, may: { working: ['R1', 'R2'], worked: ['R3'], checking: ['R1'], part: true } },
	part: { has: { id: 'P1', title: 'Test in the dark theme' }, may: { working: ['R3', 'R4'], unsaid: true } },
	req_state: { has: { id: 'R1', state: 'not_met' }, may: { now: 'correcting', why: 'T1 was not finished', missing: 'the page' } },
	task: { has: { id: 'T2.1', title: 'Write', serves: ['R1', 'R2'], output: 'change', doneWhen: ['it is there'], size: 'large', by: 'repair' }, may: { parent: 'T2', why: 'It is needed', gives: ['page'], changes: ['src/a.ts'], repairs: 'T1', broke: ['T1/S1/C1'], proofs: ['node a.js | grep x', ''] } },
	task_state: { has: { task: 'T1', state: 'queued' }, may: { why: 'Waits for its turn' } },
	split: { has: { task: 'T2' }, may: { join: 'put together' } },
	known: { has: { on: 'T1/S1', found: ['the port is taken', ''], ruledOut: [], open: ['who took it?'] }, may: {} },
	need: { has: { task: 'T2', on: 'T1', kind: 'condition', state: 'not_met' }, may: { what: 'page', when: 'it is large', why: 'it is small' } },
	blocker: { has: { task: 'T2', kind: 'aside', what: 'no server' }, may: { question: 'Q1' } },
	unblocked: { has: { task: 'T2' }, may: { why: 'you answered' } },
	start_now: { has: { task: 'T2' }, may: {} },
	plan: { has: { task: 'T1', v: 2, by: 'planner' }, may: { why: 'too slow', differs: 'one call', basis: 'C1 failed', keeps: ['T1/S1'] } },
	step: { has: { id: 'T1/S2', title: 'Write it', expected: ['a', 'b'] }, may: { why: 'so', calledLike: ['a() gives 1'], files: ['src/a.ts'], gives: ['page'], revised: 'it asked for too much' } },
	step_state: { has: { id: 'T1/S2', state: 'unproven' }, may: { why: 'one test could not run' } },
	case: { has: { id: 'T1/S2/C1', covers: 'a', what: 'a is there', how: 'file', kind: 'still', by: 'program' }, may: { command: 'npm test', file: 'src/a.ts', contains: 'a = 1', late: false, replaces: 'T1/S2/C0', inFiles: true } },
	case_before: { has: { id: 'T1/S2/C1', got: 'not_run' }, may: { why: 'no such file' } },
	case_out: { has: { id: 'T1/S2/C1', why: 'it is wrong' }, may: { quote: 'a' } },
	attempt: { has: { on: 'T1/S2', n: 3, start: 'recheck' }, may: {} },
	report: { has: { on: 'T1/S2', n: 3, by: 'blocked', text: 'No server' }, may: { kind: 'environment', selfTest: ['npm test: ok'], problems: ['slow'] } },
	before: { has: { on: 'T1/S2', n: 3, ref: '7' }, may: {} },
	not_back: { has: { on: 'T1/S2', n: 3, paths: ['src/a.ts'] }, may: {} },
	changed: { has: { on: 'T1/S2', n: 3, files: [{ path: 'src/a.ts', change: 'created' }, { path: 'C:\\p\\b.ts', change: 'deleted' }] }, may: {} },
	checking: { has: { on: 'T1/S2', n: 3 }, may: {} },
	look_try: { has: { on: 'T1/S2', n: 3, no: 2, command: 'npm test', cases: ['T1/S2/C1'] }, may: { ms: 40, notRun: 'It is not allowed' } },
	trying: { has: { on: 'T1/S2', n: 3 }, may: { id: 'T1/S2/C1', as: 'waits', for: ['T2', 'T3.1'], also: ['T1/S2/C2', 'T1/S2/C4'] } },
	asks: { has: { role: 'judge', what: 'decide' }, may: { task: 'T1', on: 'T1/S2' } },
	got: { has: { on: 'T1/S2', n: 3, id: 'T1/S2/C1', got: 'unclear' }, may: { why: 'exit code 1', evidence: 'expected 1\n  got 2', ms: 0, worked: true } },
	judge: { has: { on: 'T1/S2', n: 3, by: 'judge', progress: 'stagnation', decision: 'replan', why: 'no way' }, may: { causes: ['planning', 'context'], evidence: ['C1: got 2'], next: 'another way', keep: false, corrected: 'no copy' } },
	artifact: { has: { task: 'T1', name: 'page', from: 'T1/S2' }, may: { text: 'src/a.ts' } },
	result: { has: { task: 'T1', text: 'It is there', files: [{ path: 'src/a.ts', change: 'changed' }] }, may: {} },
	use: { has: { role: 'verifier', what: 'cases', calls: 1, input: 100, output: 10, ms: 5 }, may: { task: 'T1', on: 'T1/S2', model: 'gpu-llm', cached: 80, error: 'timeout', said: 'Hm, not good.' } },
	reading: { has: { of: 'rules.md', points: 12, wrong: ['3. Two places'], why: ['it has one'] }, may: {} },
	note: { has: { text: 'So it is' }, may: { progress: true, told: 'It did not pass 4 times', on: 'T1/S2', n: 1 } },
	end: { has: { state: 'stopped' }, may: { why: 'Stopped by you' } }
};
const AT = '2026-12-25T09:00:00.000Z';
const KINDS = Object.keys(EVERY) as (keyof typeof EVERY)[];
const least = (e: keyof typeof EVERY) => ({ e, at: AT, ...EVERY[e].has }) as JobEvent;
const whole = (e: keyof typeof EVERY) => ({ e, at: AT, ...EVERY[e].has, ...EVERY[e].may }) as JobEvent;

/** Written into a log and read again, as text in between. */
const written = (l: IRunLogLine) => parseRunLogLines(`${runLogLineText(l)}\n`)[0];
const throughLog = (ev: JobEvent) => jobEventsOf([written(jobEventLine(ev)!)]);

suite('Agent engine: the job in the log of its run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const small = () => store.add(smallJob());
	const big = () => store.add(bigJob());

	test('every event comes back as it was, with all it may have and with only what it must have', () => {
		assert.deepStrictEqual(KINDS.map(e => [throughLog(whole(e)), throughLog(least(e))]), KINDS.map(e => [[whole(e)], [least(e)]]));
	});

	test('AI-43: a changed file nobody knows the author of says so in the line, and comes back so', () => {
		const files = [{ path: 'src/a.ts', change: 'changed' as const, unsure: true as const }, { path: 'b.ts', change: 'created' as const }];
		for (const ev of [{ ...whole('changed'), files }, { ...whole('result'), files }] as JobEvent[]) {
			assert.deepStrictEqual([jobEventLine(ev)!.files, throughLog(ev)], [[{ path: 'src/a.ts', how_changed: 'changed', author: 'not known' }, { path: 'b.ts', how_changed: 'created' }], [ev]]);
		}
	});

	test('the lists of words have every word of their type: a line with another one would be lost', () => {
		const all = <T extends string>(words: Readonly<Record<T, true>>) => Object.keys(words).sort();
		assert.deepStrictEqual([TASK_STATES, DECISIONS, FAILURE_CAUSES, JOB_ROLES].map(words => [...words].sort()), [
			all<TaskState>({ draft: true, analyzing: true, blocked: true, ready: true, queued: true, running: true, completed: true, failed: true, cancelled: true }), all<Decision>({ continue: true, retry: true, revise: true, replan: true, block: true, abort: true }),
			all<FailureCause>({ executor: true, verifier: true, planning: true, context: true, dependency: true, environment: true }), all<JobRole>({ planner: true, executor: true, verifier: true, judge: true, writer: true })
		]);
	});

	test('no line uses a word of the other lines for something else', () => {
		const taken = ['t', 'at', 'step', 'turn', 'about', 'after_step', 'of_step', 'during_step', 'tool', 'status', 'change', 'phase', 'reason', 'nr'];
		const used = KINDS.flatMap(e => {
			const { t, at, ...fields } = jobEventLine(whole(e))!;
			const files = Array.isArray(fields.files) ? fields.files.filter(f => typeof f === 'object').flatMap(f => Object.keys(f)) : [];
			return [...Object.keys(fields), ...files].filter(k => taken.includes(k)).map(k => `${e}.${k}`);
		});
		assert.deepStrictEqual(used, []);
	});

	test('a line without a field it must have is no event; what it may have is left out when it is something else', () => {
		const found: string[] = [];
		for (const e of KINDS) {
			const line = jobEventLine(whole(e))!;
			const rename = (field: string) => e === 'phase' && field === 'phase' ? 'job_phase' : field;
			for (const field of Object.keys(EVERY[e].has).map(rename)) {
				const { [field]: _gone, ...rest } = line;
				for (const l of [rest as IRunLogLine, { ...line, [field]: { newer: true } }]) {
					found.push(...jobEventsOf([l]).map(() => `${e} without ${field}`));
				}
			}
			for (const field of Object.keys(EVERY[e].may)) {
				const { [field]: _gone, ...rest } = whole(e) as unknown as Record<string, unknown>;
				assert.deepStrictEqual(jobEventsOf([{ ...line, [field]: { newer: true } }]), [rest], `${e}.${field}`);
			}
		}
		assert.deepStrictEqual(found, []);
	});

	test('lines of a newer version: an unknown kind or word is left out, an unknown field is not in the way', () => {
		const line = (e: keyof typeof EVERY, o: object = {}): IRunLogLine => ({ ...jobEventLine(whole(e))!, ...o });
		assert.deepStrictEqual(jobEventsOf([
			line('note', { e: 'dream' }), line('note', { e: undefined }), line('note', { e: 'toString' }), line('task_state', { state: 'sleeping' }), line('use', { role: 'poet' }),
			{ t: 'dream', at: AT }, line('judge', { causes: ['planning', 'weather'], mood: 'good' }), line('changed', { files: [{ path: 'a.ts', how_changed: 'moved' }, { path: 'b.ts', how_changed: 'changed' }, 'c.ts', null] })
		]), [{ ...whole('judge'), causes: ['planning'] }, { ...whole('changed'), files: [{ path: 'b.ts', change: 'changed' }] }]);
	});

	test('very long texts: a line is never longer than the file tools show, it says what was cut, and the event is still there', () => {
		const long = (c: string) => `FIRST ${`${c}"\n\u5bfc`.repeat(9000)} LAST`;
		for (const e of KINDS) {
			const ev = whole(e) as unknown as Record<string, unknown>;
			const texts = Object.keys(ev).filter(k => !Array.isArray(ev[k]) && ['title', 'text', 'why', 'what', 'goal', 'request', 'question', 'reply', 'evidence', 'quote', 'missing', 'join', 'assume', 'next', 'corrected', 'covers', 'differs', 'basis', 'revised', 'error', 'when'].includes(k) && !(e === 'blocker' && k === 'question'));
			const lists = Object.keys(ev).filter(k => ['constraints', 'doneWhen', 'expected', 'selfTest', 'problems', 'gives', 'wrong'].includes(k) || (k === 'evidence' && e === 'judge') || (k === 'why' && e === 'reading'));
			if (e === 'task') {
				delete ev.proofs;
			}
			const huge = { ...ev, ...Object.fromEntries(texts.map(k => [k, long(k)])), ...Object.fromEntries(lists.map(k => [k, Array.from({ length: 40 }, (_, i) => long(`${k}${i}`))])) };
			const text = runLogLineText(jobEventLine(huge as unknown as JobEvent)!);
			assert.ok(text.length <= RUN_LOG_LINE_MAX, `${e}: ${text.length}`);
			const back = jobEventsOf(parseRunLogLines(text))[0] as unknown as Record<string, unknown>;
			assert.deepStrictEqual({ ...back, ...Object.fromEntries([...texts, ...lists].map(k => [k, ''])) }, { ...ev, ...Object.fromEntries([...texts, ...lists].map(k => [k, ''])) }, `${e}: the short fields stay`);
			for (const k of texts.filter(k => !(e === 'judge' && k === 'evidence'))) {
				assert.ok(/^FIRST .*characters cut.* LAST$/s.test(String(back[k])), `${e}.${k}: ${String(back[k]).slice(0, 80)}`);
				assert.strictEqual((parseRunLogLines(text)[0][`${k}_cut`] as { of: number }).of, long(k).length);
			}
			for (const k of lists) {
				assert.ok((back[k] as string[]).length > 0 && (back[k] as string[]).every(x => x.startsWith('FIRST ')), `${e}.${k}`);
			}
		}
	});

	test('how something is called is read back whole or not at all', () => {
		const step = (calledLike: string[]) => throughLog({ e: 'step', at: AT, id: 'T1/S1', title: 'Write it', expected: ['a'], calledLike })[0] as { readonly calledLike?: readonly string[] };
		assert.deepStrictEqual([step(['a() gives 1', 'b() gives 2']).calledLike?.length, step(Array.from({ length: 40 }, (_, i) => `f${i}(${'x'.repeat(800)})`)).calledLike], [2, undefined]);
	});

	test('a text that just fits is whole; hundreds of changed files: the first ones, each with its whole path', () => {
		const ev: JobEvent = { e: 'note', at: AT, text: 'x'.repeat(RUN_LOG_LINE_MAX - JSON.stringify({ t: 'job', at: AT, e: 'note', text: '' }).length) };
		assert.deepStrictEqual([throughLog(ev), runLogLineText(jobEventLine(ev)!).length], [[ev], RUN_LOG_LINE_MAX]);
		const files = Array.from({ length: 900 }, (_, i) => ({ path: `/p/${'deep/'.repeat(10)}file${i}.ts`, change: 'created' as const }));
		const [back] = throughLog({ e: 'changed', at: AT, on: 'T1/S1', n: 1, files });
		const kept = back.e === 'changed' ? back.files : [];
		assert.ok(kept.length > 50, String(kept.length));
		assert.deepStrictEqual(kept, files.slice(0, kept.length));
	});

	test('a test that was cut or masked is never run: it becomes one that is looked at', () => {
		const ev = { ...whole('case'), how: 'command' } as EventOf<'case'>;
		const { command: _c, file: _f, contains: _t, ...rest } = ev;
		const looked = { ...rest, how: 'look' };
		assert.deepStrictEqual(throughLog({ ...ev, command: `node -e "${'x'.repeat(20_000)}"; rm -rf build` }), [looked]);
		for (const masked of [{ command: `curl -H ${CREDENTIAL_MASK}` }, { file: PROTECTED_NOT_RECORDED }, { contains: `key=${CREDENTIAL_MASK}` }]) {
			assert.deepStrictEqual(jobEventsOf([{ ...jobEventLine(ev)!, ...masked }]), [looked]);
		}
		const { proofs: _p, ...task } = whole('task') as EventOf<'task'>;
		assert.deepStrictEqual(throughLog({ ...task, proofs: [`node -e "${'x'.repeat(20_000)}"; rm -rf build`] }), [task]);
		assert.deepStrictEqual(throughLog({ ...task, proofs: ['', `curl -H ${CREDENTIAL_MASK}`] }), [task]);
	});

	test('the masks of the log: ids, states and roles stay, every text is masked', () => {
		const mask = (v: unknown): unknown => typeof v === 'string' ? '#' : Array.isArray(v) ? v.map(mask) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)])) : v;
		const masked = (e: keyof typeof EVERY) => {
			const raw = jobEventLine(whole(e))!;
			return jobEventsOf([{ ...mask(raw) as IRunLogLine, t: 'job', at: AT, ...ownJobWords(raw) }])[0];
		};
		assert.deepStrictEqual(masked('judge'), { ...whole('judge'), why: '#', evidence: ['#'], next: '#', corrected: '#' });
		assert.deepStrictEqual(masked('task'), { ...whole('task'), title: '#', doneWhen: ['#'], why: '#', gives: ['#'], changes: ['#'], proofs: ['#', '#'] });
		assert.deepStrictEqual(masked('report'), { ...whole('report'), text: '#', selfTest: ['#'], problems: ['#'] });
		assert.deepStrictEqual(KINDS.filter(e => !masked(e)), [], 'no line is lost');
		// a text in the place of an id is no id
		assert.deepStrictEqual(ownJobWords({ t: 'job', at: AT, e: 'plan', task: '/secret/T1', v: 1, by: 'me', keeps: ['T1/S1', 'secret'] }), { e: 'plan' });
		assert.deepStrictEqual(ownJobWords({ t: 'step', at: AT, task: 'T1', on: 'T1/S1', role: 'judge', tool: 'secret', target: 'T1' }), { task: 'T1', on: 'T1/S1', role: 'judge' });
	});

	test('whole jobs with their tool calls, two workers at once, two rounds in two files', () => {
		const first = big();
		const second = store.add(secondRound(first));
		assert.deepStrictEqual(jobEventsOf(parseRunLogLines(small().text())), small().events);
		assert.deepStrictEqual(jobEventsOf(parseRunLogLines(first.text())), first.events);
		const both = jobEventsOf(parseRunLogLines(first.text() + second.text()));
		assert.deepStrictEqual(both, second.events);
		assert.deepStrictEqual(jobOfEvents(both), second.job);
	});

	test('a last line that was cut, damaged and foreign lines between: only what was hit is lost', () => {
		const job = small();
		const lines = job.text().trimEnd().split('\n');
		const last = lines.pop()!;
		const rest = job.events.slice(0, -1);
		for (let at = 0; at < last.length; at += 7) {
			assert.deepStrictEqual(jobEventsOf(parseRunLogLines([...lines, last.slice(0, at)].join('\n'))), rest, `cut after ${at}`);
		}
		const damaged = lines.map((l, i) => i % 3 ? l : `${l}\n{"t":"job","at":"x","e":"no\n[1]\nnull\n`).join('\r\n');
		assert.deepStrictEqual(jobEventsOf(parseRunLogLines(damaged)), rest);
	});

	test('lines that were written twice after a write that failed half way count once', () => {
		const job = small();
		const lines = job.lines();
		assert.deepStrictEqual(jobEventsOf([...lines.slice(0, 20), ...lines.slice(12)]).filter(ev => ev.e !== 'action'), job.events.filter(ev => ev.e !== 'action'));
	});

	test('several jobs in one log: the events and the numbers are those of the newest one', () => {
		// (both began at the same time: only the number of a line tells them apart)
		const old = big().lines().slice(2).map((l, i) => l.t === 'job' ? { ...l, nr: 1000 + i } : l);
		const job = small();
		const other: JobEvent = { e: 'start', at: AT, id: 'job-0', round: 1, request: 'another one' };
		const reader = new JobLogReader();
		[{ t: 'run_start', at: AT }, jobEventLine(other)!, ...old, ...job.lines()].forEach(l => reader.add(l));
		assert.deepStrictEqual([reader.events, reader.job], [job.events, jobOfEvents(job.events)]);
		assert.strictEqual(reader.job!.use.planner.input, 900, 'nothing of the job before is counted');
	});

	test('the first line of a job is lost: its later rounds still give the rest, another job takes its place', () => {
		const start = (id: string, round: number): JobEvent => ({ e: 'start', at: AT, id, round, request: `${id}` });
		const note = (text: string): JobEvent => ({ e: 'note', at: AT, text });
		const read = (...events: JobEvent[]) => {
			const reader = new JobLogReader();
			events.forEach(ev => reader.add(jobEventLine(ev)!));
			return [reader.job?.id, reader.job?.notes.map(n => n.text)];
		};
		assert.deepStrictEqual([
			read(), read(note('a'), start('A', 2), note('b')), read(start('A', 1), note('a'), start('B', 2), note('b')), read(start('A', 1), note('a'), start('A', 2), note('b'))
		], [[undefined, undefined], ['', ['a', 'b']], ['B', ['b']], ['A', ['a', 'b']]]);
	});

	test('UI-244: what the AI said stands with the call that followed it: its words, else what it thought', () => {
		const line = { step: 1, task: 'T1', on: 'T1/S1', n: 1, tool: 'read_file', target: 'a.txt' };
		const lines: IRunLogLine[] = [
			{ t: 'thinking', at: AT, no: 1, text: 'Hm.' }, { t: 'text', at: AT, no: 1, text: ' I look at it. ' }, { t: 'step_started', at: AT, no: 1, ...line }, { t: 'step', at: AT, no: 1, ...line, status: 'ok' },
			{ t: 'step_started', at: AT, no: 2, ...line }, { t: 'step', at: AT, no: 2, ...line, status: 'ok' },
			{ t: 'thinking', at: AT, no: 3, text: 'x'.repeat(1200) }, { t: 'step_started', at: AT, no: 3, ...line }
		];
		assert.deepStrictEqual(jobEventsOf(lines).map(e => e.e === 'action' && e.said), ['I look at it.', 'I look at it.', undefined, undefined, `${'x'.repeat(1000)}...`]);
	});

	test('a tool call that was still running when the program was closed is over; calls of the other roles are no actions', () => {
		const line = { step: 1, no: 4, task: 'T1', on: 'T1/S1', n: 2, tool: 'anyagent_run_command', target: 'npm test', why: 'see it' };
		const running = { e: 'action', at: AT, on: 'T1/S1', n: 2, no: 4, tool: 'anyagent_run_command', target: 'npm test', why: 'see it', state: 'running' };
		const started: IRunLogLine = { t: 'step_started', at: AT, ...line };
		const later = '2026-12-25T10:00:00.000Z';
		for (const t of ['interrupted', 'continue', 'run_start', 'run_end']) {
			assert.deepStrictEqual(jobEventsOf([started, { t, at: later }, { t, at: later }]), [running, { ...running, at: later, state: 'failed' }], t);
		}
		assert.deepStrictEqual(jobEventsOf([started, { t: 'step', at: later, ...line, target: undefined, why: undefined, status: 'blocked', not_run: 'Not allowed (no answer in 10 s): Nobody answered the request in 10 s.', duration_ms: 5, changed: ['a.ts', 7] }]),
			[running, { ...running, at: later, state: 'blocked', ms: 5, changed: ['a.ts'], notRun: 'Not allowed (no answer in 10 s)' }], 'what only the first line says is kept');
		assert.deepStrictEqual(jobEventsOf([{ ...started, role: 'verifier' }, { ...started, n: undefined }, { ...started, on: undefined }, { ...started, no: '4' }, { t: 'step', at: AT, step: 3, tool: 'x' }]), []);
		assert.deepStrictEqual(jobEventsOf([{ t: 'step_started', at: AT, step: 1, no: 1, role: 'planner', task: 'T1', tool: 'submit_plan' }, { t: 'step', at: AT, step: 1, no: 1, role: 'planner', task: 'T1', tool: 'submit_plan', status: 'ok', duration_ms: 3 }]).map(e => e.e === 'action' && [e.on, e.n, e.no, e.tool, e.state]),
			[['T1', 0, 1, 'submit_plan', 'running'], ['T1', 0, 1, 'submit_plan', 'ok']], 'what a worker calls while it plans its task belongs to the task');
	});

	// ----- the readable log -----

	test('the readable part of a small job', () => {
		assert.deepStrictEqual(jobMarkdown(small().job), [
			'## Tasks', '',
			'- Goal: The footer shows the year of today', '- State: Done',
			'- Model use:', '  - Planner: 1 call, 900 tokens in, 120 out, 1.5 s', '  - Executor: 1 call, 5,000 tokens in, 400 out, 1.5 s', '  - Together: 2 calls, 5,900 tokens in, 520 out, 3.0 s', '',
			'| What you asked for | State | Your words | Done when |', '|---|---|---|---|',
			'| R1 The footer shows the right year | Met | Fix the year in the footer | the footer shows 2026 |', '',
			'### T1 Show the year of today in the footer: Done', '',
			'- Why: The year is written by hand', '- Done when: the footer shows 2026', '',
			'**Show the year of today in the footer**', '',
			'- Reason: The year is written by hand', '- Step: Show the year of today in the footer', '- Expected:', '  - the footer shows 2026',
			'- Action: 2 tool calls, 1 file changed (call 1-2 below)', '- Result: The footer takes the year from the clock now.',
			'- Check: 1 of 1 test passed', '  - Passed: The footer has the year of today (command: node test/footer.mjs): exit code 0. What shows it: footer: 2026',
			'- Progress: Good progress', '- Decision: Go on. Decided by rule: the test passed.', ''
		]);
	});

	/** The rows and headings with their marks, without the ones that are escaped. */
	const cells = (row: string) => row.replace(/\\[|]/g, '').split('|').length;

	test('a large job: every step has its eight parts, earlier plans and attempts are there, no id of a step or test is left', () => {
		const lines = jobMarkdown(store.add(secondRound(big())).job);
		const labels = ['Reason', 'Step', 'Expected', 'Action', 'Result', 'Check', 'Progress', 'Decision'];
		const parts = lines.flatMap(l => /^- (Reason|Step|Expected|Action|Result|Check|Progress|Decision):/.exec(l)?.[1] ?? []);
		assert.deepStrictEqual(parts, Array.from({ length: 9 }, () => labels).flat());
		assert.deepStrictEqual(lines.filter(l => /T\d+(?:\.\d+)*\/S/.test(l) || /\bC\d+\b/.test(l)), []);
		assert.deepStrictEqual(lines.filter(l => /given up|Earlier attempts/.test(l)), [
			'- Plan 1 was given up: There is no list of the codes. What is different now: The word comes from the field "main" of the answer',
			'- Earlier attempts: 1. First try, then "Try again": The address of the service is wrong',
			'Steps of the plans that were given up:',
			'- Earlier attempts: 1. First try, then "Correct the test": The test asks for 28, but 300 Kelvin are 27 degrees',
			'- Earlier attempts: 1. First try, then "Wait": Only the user knows which of the two addresses the page is for'
		]);
		assert.deepStrictEqual(lines.filter(l => l.startsWith('### ')).map(l => l.split(' ')[1]), ['T1', 'T2', 'T3', 'T3.1', 'T3.2', 'T4', 'T5', 'T6']);
	});

	test('the Judge calls a test C1: the readable log has its name; what is not finished is said at the end only', () => {
		const j = store.add(new PlayedJob('Do it'));
		j.add({ e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: 'Do it', expected: ['x'] },
			{ e: 'case', id: 'T1/S1/C1', covers: '', what: 'It is there', how: 'look', kind: 'new', by: 'verifier' });
		j.attempt('T1/S1', 1, { got: { 1: 'fail' }, judge: ['judge', 'none', 'retry', 'C1 fails'] });
		j.attempt('T1/S1', 2, { got: { 1: 'fail' }, judge: ['judge', 'none', 'replan', 'C1 fails again'] });
		j.add({ e: 'plan', task: 'T1', v: 2, by: 'planner', why: 'C1 fails.', differs: 'without C1' }, { e: 'step', id: 'T1/S2', title: 'Do it', expected: ['x'] });
		const said = () => jobMarkdown(j.job).filter(l => /^- (?:Earlier|Plan 1|Not finished)/.test(l));
		const lines = ['- Plan 1 was given up: "It is there" fails. What is different now: without "It is there"', '- Earlier attempts: 1. First try, then "Try again": "It is there" fails'];
		assert.deepStrictEqual(said(), lines);
		j.add({ e: 'end', state: 'stopped' });
		assert.deepStrictEqual(said(), ['- Not finished:', ...lines]);
	});

	test('no text of a job can break the page: tables, headings and lists stay what they are', () => {
		const job = store.add(new PlayedJob('evil'));
		const evil = 'a | b\n# c <img src=x> `d` [e](f) **g** \\';
		job.add(
			{ e: 'goal', goal: evil, constraints: [evil] }, { e: 'req', id: 'R1', title: evil, quote: evil, doneWhen: [evil] },
			...['T1', 'T2'].map(id => ({ e: 'task' as const, id, title: evil, why: evil, serves: ['R1'], output: 'change' as const, doneWhen: [evil], size: 'small' as const, by: 'plan' as const })),
			{ e: 'need', task: 'T2', on: 'T1', kind: 'data', what: evil, state: 'open' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: 'T1/S1', title: evil, why: evil, expected: [evil] });
		job.attempt('T1/S1', 1, { report: evil, judge: ['judge', 'none', 'block', evil, { next: evil }] });
		job.add({ e: 'task_state', task: 'T1', state: 'failed', why: evil }, { e: 'end', state: 'not_done', why: evil });
		const lines = jobMarkdown(job.job);
		assert.deepStrictEqual(lines.filter(l => /\n|(?<!\\)[<`[]/.test(l)), []);
		assert.deepStrictEqual(lines.filter(l => l.startsWith('|')).map(cells), [6, 6, 6, 7, 7, 7, 7]);
	});

	test('a job that is only a request, and one in the middle of its work, can be read', () => {
		assert.deepStrictEqual(jobMarkdown(newJob('job-1', AT, 'Do it')), ['## Tasks', '', '- Goal: Do it', '- State: Planning', '']);
		const { events } = big();
		const job = newJob('job-1', AT, '');
		for (const ev of events) {
			applyJobEvent(job, ev);
			assert.ok(jobMarkdown(job).every(l => !l.includes('undefined') && !l.includes('NaN')), ev.at);
		}
		assert.ok(job.end);
	});
});
