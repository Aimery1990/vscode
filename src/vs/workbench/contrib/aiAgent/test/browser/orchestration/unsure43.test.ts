/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { jobEventLine } from '../../../common/orchestration/jobLog.js';
import { act, EngineBench, IScript, planOf, proof, say, tool, write } from './engineBench.js';

/** AI-43: a file changed while a command ran that does not name it, and no tool of the run wrote it: nobody knows who did. It is no fault, nobody puts it back, and the user is told. */
suite('AI-43 a file somebody else may have changed', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const LIB = '/p/lib/start.mjs', OLD = 'one\nstart(a, b)\ntwo', NEW = 'one\nstart(a, b, delay)\ntwo', HEAD = 'CHANGED MEANWHILE, NOBODY KNOWS BY WHOM';
	const command = (line: string) => ({ name: RUN_COMMAND_TOOL, args: { command: line } });
	const TWO = planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }]);
	const complains = { requirements: [{ id: 'R1', state: 'met', why: '', missing: '', untested: '' }], left_out: [], changed: [{ what: 'start() takes one more value', was: 'start(a, b)' }] };
	/** `by`: the command during which the file changes. */
	const bench = (script: Partial<IScript> & Pick<IScript, 'work'>, over: object = {}, by = 'has a.txt red'): EngineBench => {
		const b = disposables.add(new EngineBench({ 'a.txt': 'blue', [LIB]: OLD }, {
			planner: () => TWO, cases: user => ({ cases: user.includes('Put back') ? [proof('As before', `has ${LIB} start(a, b)`)] : [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			accept: () => complains, ...script
		}, {
			folders: () => ['/p'], changes: call => call.name === 'write_file' || call.name === RUN_COMMAND_TOOL ? 'files' : undefined,
			loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file', RUN_COMMAND_TOOL].map(tool) }, ...over
		}));
		b.meanwhile = (line, n) => { if (line === by && n < 4 && b.files.get(LIB) === OLD && b.files.get('a.txt') !== 'blue') { b.files.set(LIB, NEW); } };
		return b;
	};
	const notes = (b: EngineBench) => b.store.job.notes.map(n => n.text).filter(t => t.includes(LIB));

	test('the last check does not have it put back, the user is told once, and each list says that nobody knows who wrote it', async () => {
		const b = bench({ work: { T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), say('c.txt is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get(LIB), b.story('task')], ['done', NEW, ['task T1 by plan: Write a', 'task T2 by plan: Write c']], b.story().join('\n'));
		assert.deepStrictEqual(notes(b), [`${LIB} changed while a command ran that does not name it (has a.txt red). Nobody can tell who wrote that, so AI Agent left it as it is. Look whether you want that.`]);
		assert.deepStrictEqual(r.job.tasks.map(t => t.files), [[{ path: 'a.txt', change: 'changed' }, { path: LIB, change: 'changed', unsure: true }], [{ path: 'c.txt', change: 'created' }]]);
		const line = JSON.stringify(b.store.events.filter(e => e.e === 'result').map(jobEventLine)[0]);
		assert.ok(line.includes(`{"path":"${LIB}","how_changed":"changed","author":"not known"}`), line);
		// (the last check sees it apart from the changes of the work)
		const read = b.readBy('accept', 0), at = read.indexOf(HEAD);
		assert.ok(at > 0 && read.indexOf('start(a, b, delay)') > at && read.slice(at).includes('- while this ran: has a.txt red'), read);
	});

	test('the Judge reads the change by itself, and that it is no fault; the worker is not told to commit it', async () => {
		let open: readonly string[] = [LIB, 'a.txt'];
		const b = bench({
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }], { commits: true }),
			work: { T1: [act(write('a.txt', 'gray')), act(command('has a.txt gray')), say('It is red.'), act(write('a.txt', 'red')), say('Now it is red.'), () => { open = [LIB]; return say('It is committed.'); }] }
		}, { notCommitted: async () => open }, 'has a.txt gray');
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get(LIB), b.count('judge')], ['done', NEW, 1], b.story().join('\n'));
		const read = b.readBy('judge', 0), changed = read.slice(read.indexOf('=== WHAT REALLY CHANGED ==='), read.indexOf(`=== ${HEAD} ===`));
		assert.ok(changed.includes('a.txt') && !changed.includes(LIB), read);
		assert.match(read.slice(read.indexOf(HEAD)), /^[^]*that they changed is no fault of this work[^]*- while this ran: has a\.txt gray\n {2}\/p\/lib\/start\.mjs\n[^]*start\(a, b, delay\)/);
		assert.match(read, /CHANGED[^\n]*a\.txt|changed meanwhile, nobody knows by whom: \/p\/lib\/start\.mjs/);
		const told = b.asked.filter(a => a.by === 'T1').map(a => a.text).join('\n');
		assert.ok(/not committed|commit/i.test(told) && !new RegExp(`commit[^\\n]*${LIB}`, 'i').test(told), told.slice(-1500));
	});

	for (const [what, work] of [
		['a tool of the run wrote it too', [act(write('a.txt', 'red'), write(LIB, 'one\nstart(a, b, x)\ntwo')), act(command('has a.txt red')), say('a.txt is red.')]],
		['a command names it', [act(write('a.txt', 'red')), act(command(`has a.txt red && has ${LIB} start`)), say('a.txt is red.')]]
	] as const) {
		test(`${what}: it is the work of the run, and the last check has it put back`, async () => {
			const b = bench({ work: { T1: [...work], T2: [act(write('c.txt', 'red')), say('c.txt is red.')], T3: [act(write(LIB, OLD)), say('As before.')] } }, {}, `has a.txt red && has ${LIB} start`);
			const r = await b.run();
			assert.deepStrictEqual([r.stopReason, b.files.get(LIB), b.story('task').at(-1), notes(b)], ['done', OLD, 'task T3 by acceptance: Put back: start() takes one more value', []], b.story().join('\n'));
		});
	}

	test('the plan of the task says that it changes the file: it is the work, whoever wrote it', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt', 'lib/start.mjs'] }]), accept: () => ({ ...complains, changed: [] }),
			work: { T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('a.txt is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks[0].files.map(f => f.unsure), notes(b)], ['done', [undefined, undefined], []], b.story().join('\n'));
	});
});
