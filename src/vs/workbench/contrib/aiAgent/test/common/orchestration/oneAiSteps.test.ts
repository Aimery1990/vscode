/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { oneAiNow } from '../../../common/orchestration/atWork.js';
import { IJob, JobEvent, JobEventInput, jobOfEvents, ONE_AI } from '../../../common/orchestration/jobModel.js';
import { changedAgain, stepsFor, stepsOfWork, toldIn } from '../../../common/orchestration/oneAiSteps.js';
import { PROTECTED_NOT_RECORDED } from '../../../common/protectedRecord.js';

const on = 'T1/S1';
const START: readonly JobEventInput[] = [
	{ e: 'start', id: 'j', round: 1, request: 'Do it', flow: ONE_AI },
	{ e: 'task', id: 'T1', title: 'Do it', serves: [], output: 'change', doneWhen: [], size: 'small', by: 'plan' }, { e: 'plan', task: 'T1', v: 1, by: 'program' }, { e: 'step', id: on, title: 'Do it', expected: [] },
	{ e: 'phase', phase: 'working' }, { e: 'attempt', on, n: 1, start: 'first' },
	...[1, 2, 3].map((n): JobEventInput => ({ e: 'req', id: `R${n}`, title: `Point ${n}`, doneWhen: [] }))
];
const at = (second: number) => new Date(Date.UTC(2026, 11, 28, 6, 0, second)).toISOString();
/** Each event a second after the one before it. */
const eventsOf = (more: readonly JobEventInput[]) => [...START, ...more].map((e, i): JobEvent => ({ ...e, at: at(i) } as JobEvent));
const played = (...more: JobEventInput[]): IJob => jobOfEvents(eventsOf(more))!;
const act = (no: number, said?: string, more: Partial<JobEventInput & { e: 'action' }> = {}): JobEventInput => ({ e: 'action', on, n: 1, no, tool: 'anyagent_read_file', target: 'a.txt', state: 'ok', ms: 100, ...(said ? { said } : {}), ...more });
const part = (n: number, title: string, working?: string[]): JobEventInput => ({ e: 'part', id: `P${n}`, title, ...(working ? { working } : {}) });
const working = (...ids: string[]): JobEventInput => ({ e: 'req_now', working: ids });
const seen = (job: IJob, live?: boolean) => stepsOfWork(job, live).map(s => `${s.no} ${s.title} [${s.actions.map(a => a.no)}] ${s.state}${s.serves.length ? ` for ${s.serves}` : ''}`);

suite('UI-246 the work of one AI in steps', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the parts the AI names are the steps; what it says in between begins none', () => {
		const job = played(part(1, 'Look at the code'), act(1), act(2, 'And one more.'), part(2, 'Never begun'), part(3, 'Test it', ['R2']), act(3), working('R2', 'R3'), act(4, undefined, { state: 'running', ms: undefined }));
		assert.deepStrictEqual(seen(job), ['1 Look at the code [1,2] over', '2 Test it [3,4] running for R2,R3']);
		assert.deepStrictEqual([...stepsFor(stepsOfWork(job))].map(([id, all]) => [id, ...all.map(s => s.no)]), [['R2', 2], ['R3', 2]]);
	});

	test('without parts: a sentence begins a step, or other requirements; without either it goes on', () => {
		assert.deepStrictEqual(seen(played(
			act(1), act(2), act(3, '**Now** I look at `a.ts`. Then more.\nAnd more.'), act(4), working('R1'), act(5), act(6), act(7, 'Next:'), working('R1', 'R2', 'R3'), act(8), act(9, `${'long '.repeat(40)}end`)
		)), [
			'1 Read files [1,2] over', '2 Now I look at a.ts [3,4] over', '3 Work on R1 [5,6] over for R1', '4 Next [7] over for R1', '5 Read files [8] over', `6 ${'long '.repeat(40).slice(0, 87)}... [9] running`
		]);
		assert.deepStrictEqual(stepsOfWork(played()), []);
	});

	test('before the first part of an attempt the sentences count; after a retry or an interruption the numbers go on', () => {
		const more = [act(1, 'First a look.'), part(1, 'Build it', ['R1']), act(2), act(3, 'Go on.')];
		const over: JobEventInput[] = [{ e: 'report', on, n: 1, by: 'text', text: 'done' }, { e: 'checking', on, n: 1 }];
		const again = (start: 'retry' | 'resume'): JobEventInput[] => [{ e: 'attempt', on, n: 2, start }, act(4, undefined, { n: 2 })];
		assert.deepStrictEqual([seen(played(...more), false).at(-1), seen(played(...more, ...over)).at(-1), seen(played(...more, ...over, ...again('retry'))), seen(played(...more, ...again('resume')))], [
			'2 Build it [2,3] stopped for R1', '2 Build it [2,3] over for R1',
			['1 First a look [1] over', '2 Build it [2,3] over for R1', '3 Corrections after the check [4] running'],
			['1 First a look [1] over', '2 Build it [2,3] stopped for R1', '3 After the interruption [4] running']
		]);
		assert.deepStrictEqual(seen(played(...more, { e: 'end', state: 'stopped' })).at(-1), '2 Build it [2,3] stopped for R1');
	});

	test('UI-250: what is known after the AI was told: its next words, none, a protected text, its answer, the end', () => {
		const told: JobEventInput = { e: 'note', text: 'x', progress: true, told: 'why', on, n: 1 };
		const seenOf = (more: JobEventInput[], live = true) => { const job = played(part(1, 'Build it'), act(1), told, ...more); return toldIn(job.tasks[0].steps[0].attempts[0], stepsOfWork(job, live), live).map(t => [t.why, t.after, t.then, t.said, t.steps.map(w => w.no).join()]); };
		assert.deepStrictEqual([
			seenOf([act(2, 'Another way.'), part(2, 'Test it'), act(3), told, act(4)]), seenOf([]), seenOf([], false), seenOf([{ e: 'report', on, n: 1, by: 'text', text: 'done' }]), seenOf([act(2, '')])
		], [
			[['why', 1, 'acted', 'Another way.', '2,3'], ['why', 3, 'acted', undefined, '4']], [['why', 1, 'goes_on', undefined, '']], [['why', 1, 'ended', undefined, '']], [['why', 1, 'answered', undefined, '']], [['why', 1, 'acted', undefined, '2']]
		]);
		// (a log from before has none of it)
		assert.deepStrictEqual(toldIn(played(act(1), { e: 'note', text: 'AnyAgent told the AI: x', progress: true }).tasks[0].steps[0].attempts[0], [], true), []);
	});

	test('UI-250: a file that was changed again after the check stands with the last step before it that changed it', () => {
		const changed = (no: number, n: number, ...files: string[]) => act(no, `Step ${no}.`, { n, changed: files });
		const job = played(changed(1, 1, 'a.ts'), changed(2, 1, 'a.ts', 'b.ts'), act(3, 'A look.'), { e: 'attempt', on, n: 2, start: 'retry' }, act(4, 'A look.', { n: 2 }), changed(5, 2, '/w/a.ts', 'c.ts', 'b.log'), changed(6, 2, 'a.ts'),
			{ e: 'changed', on, n: 2, files: [{ path: 'a.ts', change: 'changed' }, { path: 'c.ts', change: 'created' }] });
		assert.deepStrictEqual([...changedAgain(stepsOfWork(job))].map(([no, all]) => [no, all.map(x => [x.file, x.by.no])]), [[2, [['a.ts', 5]]]]);
	});

	test('how long: from the first action to the end of the last one', () => {
		const [first] = stepsOfWork(played(act(1), act(2, undefined, { ms: 5000 }), act(3, 'Next.')));
		assert.deepStrictEqual([first.begun, first.ms], [Date.parse(at(START.length)), 6000]);
	});

	test('the line about now names the step, but not what must not be told', () => {
		const events = eventsOf([act(1, 'The secret place.'), working('R3'), act(2, undefined, { tool: 'anyagent_run_command', state: 'running' })]);
		const line = (list: readonly JobEvent[], hides?: (no: number) => boolean) => { const { step, words, place } = oneAiNow(jobOfEvents(list)!, list, undefined, undefined, hides)!; return [step, words, place]; };
		assert.deepStrictEqual([line(events), line(events.slice(0, -2)), line(events.slice(0, -2), no => no === 1), line(eventsOf([part(5, 'Test it', ['R3']), act(1)]), () => true)], [
			['Step 2 Work on R3', 'running a command', undefined], ['Step 1 The secret place', 'working', undefined], ['Step 1', 'working', undefined], ['Step 1 Test it', 'working', 'R3']
		]);
	});

	test('what ran again and again: the same script, however the edits before it differ; what cannot be told is left out', () => {
		const again = (...commands: (string | [string, 'failed' | 'blocked'])[]) => stepsOfWork(played(...commands.map((c, i) => typeof c === 'string' ? act(i + 1, undefined, { tool: 'anyagent_run_command', target: c })
			: act(i + 1, undefined, { tool: 'anyagent_run_command', target: c[0], state: c[1] }))))[0].again;
		const edit = (n: number, end: string) => `cd /p && python3 - <<'EOF'\nprint('node x.mjs; ${n}')\nit's "open\nEOF\nnode --check s/check.mjs && echo OK; A=/b node s/check.mjs dark > /tmp/${n}.log 2>&1; ${end}`;
		assert.deepStrictEqual([
			again(edit(1, 'cat /tmp/1.log'), [edit(2, 'ls'), 'failed'], 'node /p/s/check.mjs light'),
			again('npm run build', 'cd /p && npm test', 'npm run -s build > a.txt', 'npm run build 2>&1 | tail -3'),
			again('cd /p; node test/unit/browser/index.js a', 'node /p/test/unit/browser/index.js b', 'cd /p && node ./test/unit/browser/index.js'),
			again('ls -la', 'ls -la', ['ls -la', 'failed'])
		], [{ what: 'check.mjs', times: 3, failed: 1 }, { what: 'npm run build', times: 3, failed: 0 }, { what: 'browser/index.js', times: 3, failed: 0 }, { what: 'ls -la', times: 3, failed: 1 }]);
		const three = (c: string) => again(`${c} 1`, `${c} 2`, `${c} 3`);
		const none = ['cat s/check.mjs', 'node --check a.mjs', 'node -e a.js', 'node --test a.test.js', 'grep x y && node a.mjs', 'false || node a.mjs', 'echo "x; node a.mjs"', '# node a.mjs', 'node a.mjs \'', 'cat <<EOF\nnode a.mjs\nEOF\necho', 'for i in 1; do node a.mjs; done; echo'];
		assert.deepStrictEqual(none.filter(three), []);
		assert.deepStrictEqual([again('node a.mjs', 'node a.mjs'), again(['node a.mjs', 'blocked'], ['node a.mjs', 'blocked'], ['node a.mjs', 'blocked']), again(...Array(3).fill(PROTECTED_NOT_RECORDED)), three('cd /a; node a.mjs;')?.what, again('cd /a && node a.mjs', 'cd /b && node a.mjs', 'cd /c && node a.mjs')],
			[undefined, undefined, undefined, 'a.mjs', undefined], 'twice says nothing; not run; not known; three times the same; three scripts of one name');
	});

	test('hundreds of actions cost little', () => {
		const job = played(...Array.from({ length: 2000 }, (_, i) => act(i + 1, i % 7 ? undefined : 'Next.', { tool: 'anyagent_run_command', target: `python3 - <<'EOF'\n${'x = 1\n'.repeat(300)}EOF\nnode s/check.mjs ${i}` })));
		stepsOfWork(job);
		const before = performance.now();
		for (let i = 0; i < 20; i++) {
			stepsOfWork(job);
		}
		assert.ok(performance.now() - before < 1000);
	});
});
