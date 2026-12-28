/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { AiAgentRunLogWriter } from '../../../browser/aiAgentRunLogWriter.js';
import { jobRecordOf, savedJobOfFile, savedJobOfRun, tasksLeft } from '../../../browser/orchestration/savedJob.js';
import { IRunLogLine, RUN_LOG_FOLDER, RUN_LOG_LINE_MAX, runLogLineText } from '../../../common/aiAgentRunLog.js';
import { AiAgentRunRecorder } from '../../../common/aiAgentRunRecorder.js';
import { jobEventLine } from '../../../common/orchestration/jobLog.js';
import { JobEvent, JobEventInput, jobOfEvents, JobStore } from '../../../common/orchestration/jobModel.js';
import { PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';

/* AI-07: the job of a run, read from its log again. */
suite('Agent engine: the saved job of a run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	/** Counts how often a whole file is read. */
	class Files extends InMemoryFileSystemProvider {
		reads = 0;
		override readFile(resource: URI): Promise<Uint8Array> {
			this.reads++;
			return super.readFile(resource);
		}
	}

	const FIRST = 'agent_1.20261225-090000';
	const SECOND = 'agent_1.20261225-100000';
	let tickets = 0;

	/** A new ticket (the jobs read last are kept by their path). */
	function ticket() {
		const files = store.add(new FileService(new NullLogService()));
		const disk = store.add(new Files());
		store.add(files.registerProvider(Schemas.file, disk));
		const folder = URI.file(`/ws/saved-job/T-${++tickets}`);
		const file = (stem: string) => URI.joinPath(folder, ...RUN_LOG_FOLDER, `${stem}.log.jsonl`);
		return {
			files, disk, folder, file,
			write: (stem: string, ...lines: (IRunLogLine | string)[]) => files.writeFile(file(stem), VSBuffer.fromString(lines.map(l => `${typeof l === 'string' ? l : runLogLineText(l)}\n`).join('')))
		};
	}

	let clock = 0;
	const at = () => new Date(Date.UTC(2026, 11, 25, 9) + ++clock * 1000).toISOString();
	/** The lines of events, as the recorder writes them. */
	const job = (...events: JobEventInput[]) => events.map(ev => jobEventLine({ ...ev, at: at() } as JobEvent)!);
	const start = (id: string, round = 1) => job({ e: 'start', id, round, request: `The request of ${id}` })[0];
	const task = (id: string, state: 'running' | 'completed' | 'failed' | 'ready' = 'running') => job(
		{ e: 'task', id, title: `Task ${id}`, serves: ['R1'], output: 'change', doneWhen: ['it is there'], size: 'small', by: 'plan' },
		{ e: 'plan', task: id, v: 1, by: 'program' },
		{ e: 'step', id: `${id}/S1`, title: 'Do it', expected: ['it is there'] },
		{ e: 'attempt', on: `${id}/S1`, n: 1, start: 'first' },
		{ e: 'task_state', task: id, state });
	/** A tool call that ended. */
	const call = (no: number, o: Partial<IRunLogLine> = {}): IRunLogLine[] => {
		const line = { step: no, no, task: 'T1', on: 'T1/S1', n: 1, tool: 'anyagent_read_file', target: `f${no}.ts`, call: `{"path":"f${no}.ts"}` };
		return [{ t: 'step_started', at: at(), ...line }, { t: 'step', at: at(), ...line, status: 'ok', result: `text of f${no}.ts`, ...o }];
	};
	const run = (t: 'run_start' | 'continue' | 'interrupted' | 'run_end', o: object = {}): IRunLogLine => ({ t, at: at(), ...o });

	test('what the recorder and the writer save of a job is read back as the same job, with the texts of its calls', async () => {
		const { files, folder } = ticket();
		let now = Date.UTC(2026, 11, 25, 9);
		const w = new AiAgentRunLogWriter('agent_1', async () => folder, false, files, new NullLogService(), undefined, { write: 60_000, readable: 60_000 });
		const rec = new AiAgentRunRecorder(raw => w.add(raw), () => now);
		const live = store.add(new JobStore('job-1', 'Write the export', [], () => new Date(now)));
		store.add(live.onDidAdd(ev => rec.job(ev)));
		rec.start({ card: 'Builder', goal: 'g', model: 'm', provider: 'p', limits: {}, round: 1 });
		live.add({ e: 'start', id: 'job-1', round: 1, request: 'Write the export' });
		live.add({ e: 'goal', goal: 'The export \u5bfc\u51fa works', constraints: ['Keep the names'] });
		live.add({ e: 'req', id: 'R1', title: 'The export', doneWhen: ['a file is written'] });
		for (const id of ['T1', 'T2']) {
			live.add({ e: 'task', id, title: `Task ${id}`, serves: ['R1'], output: 'change', doneWhen: ['it is there'], size: 'small', by: 'plan' });
		}
		live.add({ e: 'plan', task: 'T1', v: 1, by: 'program' });
		live.add({ e: 'step', id: 'T1/S1', title: 'Write it', expected: ['a file is written'] });
		live.add({ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' });
		rec.event({ kind: 'step_start', step: 1 } as never, undefined, { role: 'executor', task: 'T1', step: 'T1/S1', attempt: 1 });
		for (const no of [1, 2]) {
			const place = { role: 'executor' as const, task: 'T1', step: 'T1/S1', attempt: 1, no };
			const action = { on: 'T1/S1', n: 1, no, tool: 'anyagent_write_file', target: `out${no}.csv` };
			const c = { id: `c${no}`, name: 'anyagent_write_file', args: { path: `out${no}.csv`, content: '\u5bfc\u51fa;1' } };
			live.add({ e: 'action', ...action, state: 'running' });
			rec.event({ kind: 'tool_call', step: 1, call: c } as never, undefined, place);
			now += 1500;
			live.add({ e: 'action', ...action, state: no === 1 ? 'ok' : 'failed', ms: 1500 });
			rec.event({ kind: 'tool_result', step: 1, call: c, outcome: { text: no === 1 ? 'written' : 'no space', ...(no === 1 ? {} : { isError: true }) }, durationMs: 1500 } as never, undefined, place);
		}
		live.add({ e: 'task_state', task: 'T1', state: 'completed' });
		await w.end();

		const ref = jobRecordOf(live.job, w.file);
		assert.deepStrictEqual(ref, { id: 'job-1', tasks: 2, done: 1, log: w.file });
		const saved = await savedJobOfRun(files, folder, ref);
		assert.ok(saved);
		assert.deepStrictEqual(saved.job, live.job);
		assert.deepStrictEqual(saved.events, live.events);
		assert.strictEqual(await saved.callText(1), 'Arguments: {"path":"out1.csv","content":"\u5bfc\u51fa;1"}\nResult:\nwritten');
		assert.strictEqual(await saved.callText(2), 'Arguments: {"path":"out2.csv","content":"\u5bfc\u51fa;1"}\nError:\nno space');
	});

	test('a very long result and long arguments are there in full, however many quotes and line breaks they have', async () => {
		const { files, folder, file } = ticket();
		const w = new AiAgentRunLogWriter('agent_1', async () => folder, false, files, new NullLogService(), undefined, { write: 60_000, readable: 60_000 });
		const long = `BEGIN ${'"\u5bfc\\\n'.repeat(9000)} \ud83d\ude00 END`;
		const lines = [run('run_start'), start('job-1'), ...task('T1'), ...call(1, { result: long }), ...call(2, { call: `{"content":${JSON.stringify(long)}}` }), ...call(3), run('run_end')];
		lines.forEach(line => w.add({ line }));
		await w.end();
		const text = (await files.readFile(file(w.file!))).value.toString();
		assert.ok(text.split('\n').every(l => l.length <= RUN_LOG_LINE_MAX) && !text.includes('\n\n'), 'no line is too long for the file tools');
		const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: w.file! });
		assert.deepStrictEqual([await saved!.callText(1), await saved!.callText(2), await saved!.callText(3)], [
			`Arguments: {"path":"f1.ts"}\nResult:\n${long}`, `Arguments: {"content":${JSON.stringify(long)}}\nResult:\ntext of f2.ts`, 'Arguments: {"path":"f3.ts"}\nResult:\ntext of f3.ts'
		]);
		assert.deepStrictEqual(saved!.job.tasks[0].steps[0].attempts[0].actions.map(a => [a.no, a.state]), [[1, 'ok'], [2, 'ok'], [3, 'ok']]);
		// the last part was not written to its end: what the line itself has is shown, and it says that something was cut
		const cut = text.slice(0, text.lastIndexOf('"last":true') - 200);
		await files.writeFile(file(w.file!), VSBuffer.fromString(cut));
		assert.ok(/^Arguments: .*characters cut/s.test((await (await savedJobOfRun(files, folder, { id: 'job-1', log: w.file! }))!.callText(2))!));
	});

	test('a call says what its helper looked at, and how its question to the user was answered', async () => {
		const { files, folder, write } = ticket();
		const helper = (o: object): IRunLogLine => ({ t: 'sub_step', at: at(), of_step: 2, task: 'anyagent_explore', model: 'small', status: 'ok', ...o });
		await write(FIRST, run('run_start'), start('job-1'), ...task('T1'), ...call(1),
			call(2)[0], { t: 'permission_wait', at: at(), phase: 'start', during_step: 2, tool: 'x', asks: 'access to a folder' },
			{ t: 'permission_wait', at: at(), phase: 'end', during_step: 2, tool: 'x', asks: 'access to a folder', answer: 'Allowed once', waited_ms: 5 },
			call(2)[1], helper({ sub_step: 1, tool: 'anyagent_search_files', call: '{"query":"coupon"}', result: 'total.js:7' }), helper({ sub_step: 2, call: '', result: 'It is in total.js.' }));
		const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST });
		assert.deepStrictEqual([await saved!.callText(1), await saved!.callText(2)], ['Arguments: {"path":"f1.ts"}\nResult:\ntext of f1.ts', [
			'Arguments: {"path":"f2.ts"}', 'Result:', 'text of f2.ts', 'You were asked (access to a folder): Allowed once',
			'', 'Helper (small), step 1: anyagent_search_files', 'Arguments: {"query":"coupon"}', 'Result:', 'total.js:7', '', 'Helper (small), step 2', 'It is in total.js.'
		].join('\n')]);
	});

	test('the text of a call: a result, an error, not run, not ended, of the Verifier, protected, not there', async () => {
		const { files, folder, write } = ticket();
		await write(FIRST, run('run_start'), start('job-1'), ...task('T1'),
			...call(1),
			...call(2, { status: 'failed', result: 'no such file' }),
			...call(3, { status: 'blocked', not_run: 'Not allowed: You did not allow it.', result: 'The user did not allow it.' }),
			call(4)[0],
			...call(5, { role: 'verifier', task: 'T1', on: undefined, n: undefined, result: 'exit code 0' }),
			...call(6, { call: PROTECTED_NOT_RECORDED, result: PROTECTED_NOT_RECORDED }),
			...call(8, { call: PROTECTED_NOT_RECORDED, result: PROTECTED_NOT_RECORDED, status: 'blocked', not_run: 'Not allowed (no answer in 10 s)' }),
			// (a later line of the worker names the call too)
			{ t: 'notice', at: at(), no: 1, task: 'T1', on: 'T1/S1', n: 1, text: 'A note' });
		const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST });
		const texts = await Promise.all([1, 2, 3, 4, 5, 6, 7, 8].map(no => saved!.callText(no)));
		assert.deepStrictEqual(texts, [
			'Arguments: {"path":"f1.ts"}\nResult:\ntext of f1.ts',
			'Arguments: {"path":"f2.ts"}\nError:\nno such file',
			'Arguments: {"path":"f3.ts"}\nWhy the call was not run:\nNot allowed: You did not allow it.\nThe user did not allow it.',
			'Arguments: {"path":"f4.ts"}\nNo result was saved: the call had not ended.',
			'Arguments: {"path":"f5.ts"}\nResult:\nexit code 0',
			undefined,
			'This call is not in the log of the run any more.',
			'Why the call was not run:\nNot allowed (no answer in 10 s)'
		]);
		// another call is at its place now: never the text of that one
		await write(FIRST, run('run_start'), start('job-1'), ...task('T1'), ...call(2), ...call(1));
		assert.strictEqual(await saved!.callText(1), 'This call is not in the log of the run any more.');
		// the logs of older runs are removed while the job is on the screen
		await files.del(URI.joinPath(folder, ...RUN_LOG_FOLDER), { recursive: true });
		assert.strictEqual(await saved!.callText(1), 'This call is not in the log of the run any more.');
	});

	test('Continue in a new file: the job is read over both files; a job that begins in the new one does not need the old one', async () => {
		const { files, disk, folder, file, write } = ticket();
		const old = [run('run_start'), start('job-1'), ...task('T1', 'completed'), ...call(1), ...task('T2'), run('run_end')];
		const goesOn = [run('run_start', { continued_from: `${FIRST}.log.jsonl`, note: 'x' }), run('continue', { round: 2 }), start('job-1', 2), ...call(2), ...task('T2', 'completed')];
		await write(FIRST, ...old);
		await write(SECOND, ...goesOn);
		const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: SECOND });
		assert.ok(saved);
		assert.deepStrictEqual(saved.job.tasks.map(t => [t.id, t.state]), [['T1', 'completed'], ['T2', 'completed']]);
		assert.strictEqual(saved.job.round, 2);
		assert.strictEqual(saved.events[0].e, 'start');
		assert.deepStrictEqual(saved.job, jobOfEvents(saved.events));
		assert.deepStrictEqual([await saved.callText(1), await saved.callText(2)], ['Arguments: {"path":"f1.ts"}\nResult:\ntext of f1.ts', 'Arguments: {"path":"f2.ts"}\nResult:\ntext of f2.ts'], 'each from its own file');
		// also when nobody says which job it is
		assert.deepStrictEqual((await savedJobOfFile(files, file(SECOND)))!.job, saved.job);

		// the request changed on Continue: a new job, all of it in the new file
		await write('agent_1.20261225-110000', run('run_start', { continued_from: `${FIRST}.log.jsonl` }), start('job-2'), ...task('T1'));
		disk.reads = 0;
		const next = await savedJobOfRun(files, folder, { id: 'job-2', log: 'agent_1.20261225-110000' });
		assert.deepStrictEqual([next!.job.id, next!.job.tasks.length, disk.reads], ['job-2', 1, 1]);
	});

	test('the first file of a job is gone, names itself or is no log of the folder: no job, never half of one', async () => {
		const { files, folder, write } = ticket();
		const goesOn = (from: unknown) => [run('run_start', { continued_from: from }), start('job-1', 2), ...task('T2')];
		await files.writeFile(URI.joinPath(folder, 'other.log.jsonl'), VSBuffer.fromString([start('job-1'), ...task('T1')].map(l => `${runLogLineText(l)}\n`).join('')));
		for (const from of [`${FIRST}.log.jsonl`, `${SECOND}.log.jsonl`, undefined, 7, '../../other.log.jsonl']) {
			await write(SECOND, ...goesOn(from));
			assert.strictEqual(await savedJobOfRun(files, folder, { id: 'job-1', log: SECOND }), undefined, String(from));
		}
		// a circle of two files ends too
		await write(FIRST, run('run_start', { continued_from: `${SECOND}.log.jsonl` }), start('job-1', 2));
		await write(SECOND, ...goesOn(`${FIRST}.log.jsonl`));
		assert.strictEqual(await savedJobOfRun(files, folder, { id: 'job-1', log: SECOND }), undefined);
	});

	test('several jobs in one log: the one that is asked for, else the newest', async () => {
		const { files, folder, file, write } = ticket();
		await write(FIRST, run('run_start'), start('job-1'), ...task('T1', 'completed'), ...call(1), run('run_end'),
			run('continue', { round: 2 }), start('job-1', 2), ...task('T2', 'completed'), run('run_end'),
			run('continue', { round: 3 }), start('job-2'), ...task('T1'), ...call(1, { result: 'of the second job' }));
		const [one, two, newest, none] = await Promise.all([savedJobOfFile(files, file(FIRST), 'job-1'), savedJobOfFile(files, file(FIRST), 'job-2'), savedJobOfFile(files, file(FIRST)), savedJobOfRun(files, folder, { id: 'job-3', log: FIRST })]);
		assert.deepStrictEqual([one, two, newest].map(s => [s!.job.id, s!.job.round, s!.job.tasks.map(t => `${t.id} ${t.state}`)]), [
			['job-1', 2, ['T1 completed', 'T2 completed']], ['job-2', 1, ['T1 running']], ['job-2', 1, ['T1 running']]
		]);
		assert.ok((await one!.callText(1))!.endsWith('text of f1.ts') && (await two!.callText(1))!.endsWith('of the second job'), 'each job counts its calls from 1');
		assert.strictEqual(none, undefined);
	});

	test('a damaged log: a line loses only itself; without its first line there is no job; nothing usable, no job', async () => {
		const { files, folder, write } = ticket();
		const read = async (...lines: (IRunLogLine | string)[]) => {
			await write(FIRST, ...lines);
			return (await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST }))?.job.tasks.map(t => t.id);
		};
		const [t1, t2] = [task('T1'), task('T2')];
		assert.deepStrictEqual(await read(start('job-1'), ...t1, '{"t":"job","at":"2026', '', 'not json', '[1]', 'null', ...t2), ['T1', 'T2']);
		assert.deepStrictEqual(await read(start('job-1'), '{"t":"job","e":"task","id":"T9"}', '{"t":"job","e":"no_such_event"}', ...t2), ['T2'], 'an event that lacks what it needs');
		assert.strictEqual(await read(...t1, ...t2), undefined, 'the first line is lost');
		assert.strictEqual(await read('{"t":"job","at":"x","e":"start","id":"job-1","round":1}', ...t1), undefined, 'the first line has no request');
		assert.strictEqual(await read(run('run_start'), run('run_end')), undefined, 'a run of the engine before');
		assert.strictEqual(await read('\u0000\u0001', ' '), undefined);
		await files.writeFile(URI.joinPath(folder, ...RUN_LOG_FOLDER, `${FIRST}.log.jsonl`), VSBuffer.alloc(0));
		assert.strictEqual(await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST }), undefined);
	});

	test('no log: a run without one, a log that was removed, a name that is no log of the folder', async () => {
		const { files, folder, write } = ticket();
		await write(FIRST, start('job-1'), ...task('T1'));
		await files.writeFile(URI.joinPath(folder, 'secret.log.jsonl'), VSBuffer.fromString(`${runLogLineText(start('job-1'))}\n`));
		for (const ref of [undefined, { id: 'job-1' }, { id: 'job-1', log: SECOND }, { id: 'job-1', log: '../../secret' }, { id: 'job-1', log: `../ai_agent_runs/${FIRST}` }, { id: 'job-1', log: '' }]) {
			assert.strictEqual(await savedJobOfRun(files, folder, ref), undefined, JSON.stringify(ref));
		}
		assert.ok(await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST }));
	});

	test('a log of the same size is read once; one that grew is read again; the five read last are kept', async () => {
		const { files, disk, folder, write } = ticket();
		const lines = [start('job-1'), ...task('T1')];
		const stem = (n: number) => `agent_${n}.20261225-090000`;
		for (let n = 1; n <= 6; n++) {
			await write(stem(n), ...lines);
		}
		const read = async (n: number) => {
			const before = disk.reads;
			const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: stem(n) });
			return { saved, reads: disk.reads - before };
		};
		const [a, b] = await Promise.all([savedJobOfRun(files, folder, { id: 'job-1', log: stem(1) }), savedJobOfRun(files, folder, { id: 'job-1', log: stem(1) })]);
		assert.ok(a && a === b, 'asked for twice at the same time');
		assert.strictEqual(disk.reads, 1);
		await write(stem(1), ...lines, ...task('T2'));
		const grown = await read(1);
		assert.deepStrictEqual([grown.saved!.job.tasks.length, grown.reads], [2, 1]);
		for (const n of [2, 3, 4, 5, 1, 6]) {
			await read(n);
		}
		assert.deepStrictEqual([(await read(1)).reads, (await read(6)).reads, (await read(2)).reads], [0, 0, 1], '2 was the one nobody asked for the longest');

		// what could not be read is tried again
		assert.strictEqual((await read(7)).saved, undefined);
		await write(stem(7), 'x'.repeat(200));
		assert.strictEqual((await read(7)).saved, undefined);
		const { reads, saved } = await read(7);
		assert.deepStrictEqual([reads, saved], [1, undefined]);
	});

	test('a log of some MB: every call is found at its place', async () => {
		const { files, folder, write } = ticket();
		const lines = [start('job-1'), ...task('T1')];
		for (let no = 1; no <= 400; no++) {
			lines.push(...call(no, { result: `${no} ${'\u5bfc'.repeat(1000 + no)}` }));
		}
		await write(FIRST, ...lines);
		const saved = await savedJobOfRun(files, folder, { id: 'job-1', log: FIRST });
		assert.strictEqual(saved!.job.tasks[0].steps[0].attempts[0].actions.length, 400);
		for (const no of [1, 199, 400]) {
			assert.strictEqual(await saved!.callText(no), `Arguments: {"path":"f${no}.ts"}\nResult:\n${no} ${'\u5bfc'.repeat(1000 + no)}`);
		}
	});

	test('what the tasks were left in: all but the finished ones; one nobody worked on keeps the text of the round before', () => {
		const events = [start('job-1'), ...task('T1', 'completed'), ...task('T2'), ...task('T3', 'failed'), ...task('T4', 'ready'), ...task('T5'), ...task('T6')].map(({ t: _t, ...ev }) => ev as unknown as JobEvent);
		const it = jobOfEvents(events)!;
		const now = new Map([['T1', () => assert.fail('T1 is done')], ['T2', () => 'notes of T2'], ['T3', () => 'notes of T3'], ['T6', () => '  ']]);
		assert.deepStrictEqual(tasksLeft(it, now, { T1: 'old 1', T2: 'old 2', T4: 'old 4', T9: 'no such task' }), { T2: 'notes of T2', T3: 'notes of T3', T4: 'old 4' });
		assert.deepStrictEqual(tasksLeft(it, new Map()), {});
		assert.deepStrictEqual(jobRecordOf(it, undefined), { id: 'job-1', tasks: 6, done: 1 });
	});
});
