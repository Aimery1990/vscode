/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { jobEventLine } from '../../../common/orchestration/jobLog.js';
import { timelineOfJob } from '../../../common/orchestration/jobTimeline.js';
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
			planner: () => TWO, cases: user => ({ cases: [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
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
		assert.deepStrictEqual(notes(b), [`${LIB} changed while a command ran that does not name it (has a.txt red). That command may have written it, or somebody else did: AI Agent left it as it is. Look whether you want that.`]);
		assert.deepStrictEqual(r.job.tasks.map(t => t.files), [[{ path: 'a.txt', change: 'changed' }, { path: LIB, change: 'changed', unsure: true }], [{ path: 'c.txt', change: 'created' }]]);
		const line = JSON.stringify(b.store.events.filter(e => e.e === 'result').map(jobEventLine)[0]);
		assert.ok(line.includes(`{"path":"${LIB}","how_changed":"changed","author":"not known"}`), line);
		assert.strictEqual(JSON.stringify(timelineOfJob(r.job).items).includes('start.mjs'), false, 'it is not what the task did');
		// (the last check sees it apart from the changes of the work)
		const read = b.readBy('accept', 0), at = read.indexOf(HEAD);
		assert.ok(at > 0 && read.indexOf('start(a, b, delay)') > at && read.slice(at).includes('- while this ran: has a.txt red'), read);
	});

	test('the file is gone: that is what the user reads. So of one that git ignores, which nobody can put back', async () => {
		const b = bench({ work: { T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('a.txt is red.')], T2: [act(write('c.txt', 'red')), act(command('has c.txt red')), act(command('has c.txt red')), say('c.txt is red.')] } });
		b.meanwhile = (line, n) => {
			if (line === 'has a.txt red' && n < 4 && b.files.get('a.txt') !== 'blue') {
				b.files.delete(LIB);
			} else if (line === 'has c.txt red') {
				b.ignoredGone.splice(0, 9, `/p/shots/run-${n}.png`);
			}
		};
		await b.run();
		assert.deepStrictEqual(notes(b), [`${LIB} is gone since a command ran that does not name it (has a.txt red). That command may have deleted it, or somebody else did: AI Agent did not bring it back. Look whether you want that.`], b.story().join('\n'));
		const gone = b.store.job.notes.map(n => n.text).filter(t => t.includes('/p/shots'));
		assert.strictEqual(gone.length, 1, 'once, although it has another number each time');
		assert.match(gone[0], /^Deleted while a command ran \(has c\.txt red\): \/p\/shots\/run-\d+\.png\. Git ignores that, so there is no copy to bring back\.$/);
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
		test(`${what}: it is the work of the run, and the user is told that nobody asked for it`, async () => {
			const b = bench({ work: { T1: [...work], T2: [act(write('c.txt', 'red')), say('c.txt is red.')] } }, {}, `has a.txt red && has ${LIB} start`);
			const r = await b.run();
			assert.deepStrictEqual([r.stopReason, b.files.get(LIB) !== OLD, b.story('task').length, b.story('note').filter(n => n.startsWith('note: Changed')), notes(b)], ['done', true, 2, ['note: Changed though nobody asked for it, and left as it is: start() takes one more value (before the work: start(a, b))'], []], b.story().join('\n'));
		});
	}

	/** `does`: what changes while a command runs, by its line; a list: at the first time, at the second one ... */
	const benchOf = (files: Record<string, string>, script: Partial<IScript> & Pick<IScript, 'work'>, does: Record<string, Record<string, string> | Record<string, string>[]>, over: object = {}, earlier: ConstructorParameters<typeof EngineBench>[3] = []): EngineBench => {
		const b = disposables.add(new EngineBench(files, { planner: () => TWO, cases: user => ({ cases: [proof('It says red', user.includes('c.txt says red') && !user.includes('Correct the result') ? 'has c.txt red' : 'has a.txt red')] }), ...script }, {
			folders: () => ['/p'], changes: call => call.name === 'write_file' || call.name === RUN_COMMAND_TOOL ? 'files' : undefined,
			loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file', RUN_COMMAND_TOOL].map(tool) }, ...over
		}, earlier));
		b.meanwhile = line => {
			const what = does[line], now = Array.isArray(what) ? what.shift() : what;
			Object.entries(now ?? {}).forEach(([p, text]) => b.save(p, text));
		};
		return b;
	};
	const readBy = (b: EngineBench, who: string) => b.asked.filter(a => a.by === who).map(a => a.text).join('\n');
	const ONE = planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }]);

	for (const line of ['pnpm --filter web add zod', 'pnpm run format']) {
		test(`a job that commits: what a command changed is not left out (${line})`, async () => {
			let open: readonly string[] = ['a.txt', '/p/web/package.json'];
			const b = benchOf({ 'a.txt': 'blue', '/p/web/package.json': '{}' }, {
				planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }], { commits: true }),
				work: { T1: [act(write('a.txt', 'red')), act(command(line)), say('It is red.'), () => { open = []; return say('It is committed.'); }] }
			}, { [line]: { '/p/web/package.json': '{ "zod": 1 }' } }, { notCommitted: async () => open });
			const r = await b.run();
			const read = readBy(b, 'T1');
			assert.ok(read.includes(`this is not committed yet: a.txt. Commit now`) && read.includes(`
This file changed while a command of yours ran that does not name it, and it is not committed either:
- /p/web/package.json, while this ran: ${line}
When your command wrote it, it belongs to your work: commit it too. When somebody else did, leave it.
`), read.slice(-1500));
			// (it is committed: there is nothing to tell the user)
			assert.deepStrictEqual([r.stopReason, b.store.job.notes.map(n => n.text).filter(t => t.includes('package.json'))], ['done', []]);
		});
	}

	test('a job that commits: nobody is asked to commit what the tool of another task wrote last that still works on it', async () => {
		const more = (t: string | undefined) => `${t}, formatted`, wait = Array.from({ length: 14 }, () => act({ name: 'read_file', args: { path: 'c.txt' } }));
		const b = benchOf({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt', 'b.txt'] }], { commits: true }),
			cases: user => ({ cases: [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			work: {
				T1: [...wait.slice(0, 3), act(write('a.txt', 'red'), write('b.txt', 'its own')), act(command('pnpm prettier --write .')), say('It is red.'), say('Committed.')],
				T2: [act(write('c.txt', 'half of it'), write('d.txt', 'half of it')), ...wait, act(write('c.txt', 'red')), say('It is red.'), say('Committed.')]
			}
		}, {}, { notCommitted: async () => ['a.txt', 'b.txt', 'c.txt', 'd.txt'], options: { maxWorkers: 2, verifyAnswersByReading: false } });
		b.meanwhile = l => { if (l === 'pnpm prettier --write .') { ['a.txt', 'c.txt', 'd.txt'].forEach(p => b.files.set(p, more(b.files.get(p)))); } };
		const r = await b.run();
		const asked = (by: string) => /not committed yet: ([^\n]*)\. Commit now/.exec(readBy(b, by))?.[1];
		assert.deepStrictEqual([r.stopReason, asked('T1'), readBy(b, 'T1').includes('while a command of yours ran'), asked('T2')], ['done', 'a.txt, b.txt', false, 'c.txt, d.txt'], b.story().join('\n'));
	});

	test('a job that commits: a task commits what its own tool wrote, also when another one wrote it later and still works', async () => {
		const wait = Array.from({ length: 14 }, () => act({ name: 'read_file', args: { path: 'c.txt' } }));
		const b = benchOf({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'] }], { commits: true }),
			cases: user => ({ cases: [proof('It says red', user.includes('- a.txt says red') ? 'has a.txt red' : 'has c.txt red')] }),
			work: {
				T1: [act(write('s.txt', 'of T1')), ...wait.slice(0, 4), act(write('a.txt', 'red')), say('It is red.'), say('Committed.')],
				T2: [wait[0], wait[1], act({ name: 'read_file', args: { path: 's.txt' } }), act(write('s.txt', 'of T1 and T2')), ...wait, act(write('c.txt', 'red')), say('It is red.'), say('Committed.')]
			}
		}, {}, { notCommitted: async () => ['a.txt', 's.txt', 'c.txt'], options: { maxWorkers: 2, verifyAnswersByReading: false } });
		await b.run();
		assert.deepStrictEqual([b.files.get('s.txt') ?? b.files.get('/p/s.txt'), /not committed yet: ([^\n]*)\. Commit now/.exec(readBy(b, 'T1'))?.[1]], ['of T1 and T2', 'a.txt, s.txt'], b.story().join('\n'));
	});

	test('a command changes what the tool of an earlier task wrote: the user is told of that too', async () => {
		const b = benchOf({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'], needs: ['T1'] }]),
			work: { T1: [act(write('a.txt', 'red'), write('/p/b.txt', 'of T1')), say('It is red.')], T2: [act(write('c.txt', 'red')), act(command('npx prettier --write .')), say('It is red.')] }
		}, { 'npx prettier --write .': { '/p/b.txt': 'of T1, formatted' } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.store.job.notes.map(n => n.text).filter(t => t.includes('b.txt')).map(t => t.split(':')[0])], ['done', ['/p/b.txt changed while a command ran that does not name it (npx prettier --write .). That command may have written it, or somebody else did']], b.story().join('\n'));
	});

	test('a job that commits: what is still open at the end is told, also a new file', async () => {
		const b = benchOf({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }], { commits: true }), work: { T1: [act(write('a.txt', 'red')), act(command('pnpm run gen')), say('It is red.'), say('It is somebody else\'s.')] }
		}, { 'pnpm run gen': { '/p/src/client.ts': 'client' } }, { notCommitted: async () => ['src/client.ts'] });
		await b.run();
		assert.deepStrictEqual(b.store.job.notes.map(n => n.text).filter(t => t.includes('client.ts')), ['/p/src/client.ts changed while a command ran that does not name it (pnpm run gen). That command may have written it, or somebody else did: AI Agent left it as it is and did not commit it. Look whether you want that.']);
	});

	test('the task that corrects a result gets only the files of the work, and what somebody saves again stays', async () => {
		const MORE = `${NEW}\nand more`;
		const b = benchOf({ 'a.txt': 'blue', [LIB]: OLD }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt'], needs: ['T1'] }]),
			judge: () => ({ progress: 'blocked', causes: [{ cause: 'dependency', why: 'a.txt of T1 lacks the list' }], decision: 'block', why: 'T1 must write the list into a.txt', evidence: ['T2/S1/C1'], keep: true, next: 'T1 must write the list into a.txt' }),
			accept: user => ({ ...complains, changed: user.slice(user.indexOf('=== THE CHANGES ==='), user.indexOf(`=== ${HEAD}`)).includes('start(a, b, delay)') ? complains.changed : [] }),
			work: {
				T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('a.txt is red.')], T2: [act(write('c.txt', 'gray')), say('T1 has no list.'), act(write('c.txt', 'red')), say('c.txt is red.'), say('c.txt is red.')],
				T3: [act(write('a.txt', 'red with the list')), act(command('has a.txt red')), say('The list is there.')]
			}
		}, { 'has a.txt red': [{}, { [LIB]: NEW }, {}, { [LIB]: MORE }] });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.files.get(LIB), r.job.tasks.map(t => t.changes)], ['done', MORE, [['a.txt'], ['c.txt'], ['a.txt']]], b.story().join('\n'));
	});

	test('a file only a command had made, then the worker wrote it: it is the work, and a repair knows its file', async () => {
		const SEAT = '/p/src/Seat.tsx';
		const b = benchOf({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Make the component', done_when: ['the component shows seats'], changes: ['unknown'] }, { title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'], needs: ['T1'] }]),
			cases: user => ({ cases: [proof('It is right', user.includes('- a.txt says red') ? 'has a.txt red' : `has ${SEAT} seats`)] }),
			work: { T1: [act(command('pnpm run gen')), say('It is there.'), act(write(SEAT, 'seats')), say('It shows seats.')], T2: [act(write('a.txt', 'red')), () => { b.save(SEAT, 'broken'); return say('It is red.'); }], T3: [act(write(SEAT, 'seats again')), say('It shows seats again.')] }
		}, { 'pnpm run gen': { [SEAT]: 'empty' } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks[0].files, r.job.tasks[2]?.changes], ['done', [{ path: SEAT, change: 'created' }], [SEAT]], b.story().join('\n'));
		assert.ok(readBy(b, 'T2').includes(`Files: ${SEAT} (created)`), readBy(b, 'T2'));
	});

	test('the user is not told of what another task plans, and hears of it also when the way was given up or the task failed', async () => {
		const run = async (script: Partial<IScript> & Pick<IScript, 'work'>, over: object = {}) => {
			const b = benchOf({ 'a.txt': 'blue', [LIB]: OLD }, script, { 'has a.txt gray': { [LIB]: NEW }, 'has a.txt red': [{}, { [LIB]: NEW }] }, over);
			await b.run();
			return notes(b).length;
		};
		const gray = [act(write('a.txt', 'gray')), act(command('has a.txt gray')), say('It is red.')];
		const judge = (decision: string) => ({ progress: 'none', causes: [], decision, why: 'It cannot be done this way', evidence: ['T1/S1/C1'], keep: true, next: 'Take another way: write it with one call' });
		assert.deepStrictEqual([
			await run({ planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write c', done_when: ['c.txt says red'], changes: ['c.txt', 'lib/start.mjs'] }]), work: { T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('It is red.')], T2: [act(write('c.txt', 'red')), say('It is red.')] } }),
			await run({ planner: () => ONE, judge: () => judge('replan'), work: { T1: [...gray, act(write('a.txt', 'red')), say('It is red.'), say('It is red.')] } }),
			await run({ planner: () => ONE, judge: () => judge('abort'), work: { T1: gray } })
		], [0, 1, 1]);
	});

	test('after Continue: the marks of an attempt say nothing of a later one, and nobody is told twice', async () => {
		const LIST = '/p/src/list.ts', EDIT = `sed -i s/v1/v2/ ${LIST}`;
		const does = () => ({ 'has a.txt gray': { [LIST]: 'v1', [LIB]: NEW }, [EDIT]: { [LIST]: 'v2' } });
		const judge = () => ({ progress: 'none', causes: [], decision: 'retry', why: 'not red', evidence: ['T1/S1/C1'], keep: true, next: 'Make it red' });
		const b = benchOf({ 'a.txt': 'blue', [LIST]: 'v0', [LIB]: OLD }, {
			judge, work: { T1: [act(write('a.txt', 'gray')), act(command('has a.txt gray')), say('It is red.'), act(write('a.txt', 'red')), act(command(EDIT)), say('It is red now.')], T2: [() => { b.stop.cancel(); return act(write('c.txt', 'red')); }] }
		}, does());
		await b.run();
		assert.deepStrictEqual([b.store.job.tasks[0].files.map(f => [f.path, f.unsure]), notes(b).length], [[['a.txt', undefined], [LIST, undefined], [LIB, true]], 1], b.story().join('\n'));
		const c = benchOf(Object.fromEntries(b.files), { judge, work: { T2: [act(write('c.txt', 'red')), say('c.txt is red.')] } }, {}, {}, b.store.events);
		c.kept.push(...b.kept);
		const r = await c.run();
		const read = c.readBy('accept', 0), at = read.indexOf(HEAD);
		assert.deepStrictEqual([r.stopReason, read.slice(0, at).includes('+v2'), read.slice(at).includes(NEW.split('\n')[1]), read.slice(at).includes(LIST), notes(c).length], ['done', true, true, false, 1], read);
	});

	test('the plan of the task says that it changes the file: it is the work, whoever wrote it', async () => {
		const b = bench({
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt', 'lib/start.mjs'] }]), accept: () => ({ ...complains, changed: [] }),
			work: { T1: [act(write('a.txt', 'red')), act(command('has a.txt red')), say('a.txt is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks[0].files.map(f => f.unsure), notes(b)], ['done', [undefined, undefined], []], b.story().join('\n'));
	});
});
