/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { notChecked } from '../../../common/orchestration/jobText.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { openAiChatBody } from '../fakeLlmTransport.js';
import { act, EngineBench, IScript, planOf, proof, read, say, tool, WorkTurn, write } from './engineBench.js';

/*
 * AI-37: "go on" is only said while something moves. (Seen in a real run: three tests of a step ran out of time at eleven
 * looks. Nothing had failed, so the program itself said "go on" at eight of them, and the step went round for hours.)
 */
suite('AI-37 going on only while something moves', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	/** (a look every 40 turns: what is told and decided at looks is the same however far they are apart) */
	const benchOf = (files: Record<string, string>, script: IScript, over: Partial<IJobHost> = {}, before?: readonly JobEvent[]) => new EngineBench(files, script, { lookAfterTurns: 40, ...over }, before);
	const DONE = 'a.txt says red', SEEN = 'the window shows it';
	const cases = () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'hangs a.txt red')] });
	const planner = () => ({ goal: 'g', requirements: [{ title: 'Red', done_when: [DONE, SEEN] }], tasks: [{ title: 'Make it red', done_when: [DONE, SEEN], changes: ['a.txt'], serves: [1] }] });
	/** So many looks: at each the file was changed a little. */
	const looks = (n: number, from = 0): WorkTurn[] => Array.from({ length: n * 40 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `red ${from + i / 40}`)));
	const judge = (decision: string, more: object = {}) => ({ causes: ['executor: the window never opens'], progress: 'none', decision, why: 'It never ends', evidence: ['C2'], next: 'Close the window at the end', wrong_cases: [], expected: [], keep: true, question: '', ...more });

	let b0: EngineBench;
	/** This command fails before the work, never ends on work that is red, and passes at last. */
	const slow = (hangs: string): Partial<IJobHost> => ({
		runCheck: async command => {
			const text = b0.files.get('a.txt')!;
			const timedOut = text.includes('red') && !text.includes('at last');
			return command === hangs ? { exitCode: timedOut ? 124 : text.includes('red') ? 0 : 1, output: 'waiting', timedOut, changed: [], ms: 1 } : { ...b0['runCheck'](command), ms: 1 };
		}
	});
	/** What a test gave at each check; `left`: it was not run again. */
	const got = (b: EngineBench, id: string) => b.store.events.flatMap(e => e.e === 'got' && e.id === `T1/S1/${id}` ? [e.why?.startsWith('Not run again') ? 'left' : e.got] : []);

	async function run(work: WorkTurn[], script: Partial<IScript>, over: Partial<IJobHost> = {}) {
		const b: EngineBench = b0 = disposables.add(benchOf({ 'a.txt': 'white' }, { planner, cases, work: { T1: work }, ...script }, over));
		const r = await b.run();
		return { b, r, story: b.story('judge') };
	}

	test('a test that never gives a result: the program says "go on" once, the Judge at most twice more, then its "go on" takes the step', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], {
			// (a Judge that would go on for ever)
			judge: user => { asked.push(user); return judge(/^- continue:/m.test(user) ? 'continue' : 'retry', { next: `Close the window, idea ${asked.length}` }); }
		});
		assert.deepStrictEqual(story, ['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: continue, stagnation'], b.story().join('\n'));
		const fact = (n: number) => /No result again: C2[^,]*, (\d+) times in a row \(It was stopped after \d+ seconds\)(, so it was not run at this look)?/.exec(asked[n])?.slice(1);
		assert.deepStrictEqual([fact(0), fact(1), fact(2)], [['2', undefined], ['2', ', so it was not run at this look'], ['3', undefined]]);
		const means = (n: number) => /^- continue: (.*)$/m.exec(asked[n])?.[1];
		assert.deepStrictEqual([means(0), means(1), means(2)], ['go on working in the same way', 'go on working in the same way', 'the step is taken now as it is, and the user reads what was not checked']);
		// at the first two looks, and at the last one, where the step is taken: never on what an earlier look said
		assert.deepStrictEqual(got(b, 'C2'), ['not_run', 'not_run', 'left', 'not_run'], b.story().join('\n'));
		const [task] = b.store.job.tasks;
		assert.deepStrictEqual([r.stopReason, task.state, task.steps.length, task.steps[0].state, /^Not checked: the window shows it .*It was stopped after 120 seconds/.test(task.steps[0].stateWhy ?? '')], ['done', 'completed', 1, 'unproven', true], task.steps[0].stateWhy);
		assert.ok(asked[1].includes('now: NOT RUN (Not run again at this look: it gave no result 2 times in a row (It was stopped after 120 seconds). It runs when the step is reported)'), asked[1]);
	});

	test('what was left out at looks runs when the step is reported, also when nothing was changed since', async () => {
		const { b, r } = await run([...looks(3), ...Array.from({ length: 3 }, () => act(read('a.txt'))), say('It is red.')], { judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') });
		assert.deepStrictEqual([r.stopReason, got(b, 'C2'), got(b, 'C1')], ['done', ['not_run', 'not_run', 'left', 'not_run'], ['pass', 'pass', 'pass', 'pass']], b.story().join('\n'));
		assert.strictEqual(b.commands.filter(c => c.startsWith('hangs')).length, 4, b.commands.join('\n'));
		assert.match(b.store.job.tasks[0].steps[0].stateWhy ?? '', /^Not checked: .*It was stopped after 120 seconds/);
	});

	test('a correction is seen at the first look after the work was sent back', async () => {
		let asks = 0;
		const { b, r } = await run([...looks(3), act(write('a.txt', 'red at last')), ...Array.from({ length: 39 }, () => act(read('a.txt'))), say('It is red.')], { judge: () => judge(asks++ ? 'retry' : 'continue') }, slow('hangs a.txt red'));
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].steps[0].state, got(b, 'C2')], ['done', 'accepted', ['not_run', 'not_run', 'left', 'pass', 'pass']], b.story().join('\n'));
	});

	test('a test that builds the program always runs, or the others would try the old one', async () => {
		const builds = 'npm run compile && has a.txt red';
		const { b } = await run([...looks(4), say('It is red.')], { cases: () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, builds)] }), judge: user => judge(/^- continue:/m.test(user) ? 'continue' : 'retry') }, slow(builds));
		assert.deepStrictEqual(got(b, 'C2').slice(0, 4), ['not_run', 'not_run', 'not_run', 'not_run'], b.story().join('\n'));
	});

	test('the test can be looked at in another way: it is written anew, and the step ends', async () => {
		const corrected = { covers: SEEN, what: 'The file shows it', kind: 'new', how: 'command', command: 'has a.txt red', replaces: 'C2' };
		const { b, r, story } = await run([...looks(3), say('It is red.')], {
			cases: user => user.includes('WRONG') || user.includes('wrong') && user.includes('It takes too long') ? { cases: [corrected] } : cases(),
			judge: user => user.includes('Everything passes, and at the look before it did too') ? judge('continue') : judge('revise', { causes: ['verifier: It takes too long'], wrong_cases: [{ id: 'C2', why: 'It takes too long', quote: '' }] })
		});
		assert.deepStrictEqual([r.stopReason, story, ends(b)], ['done', ['rule: continue, partial', 'judge: revise, none', 'rule: continue, progress', 'judge: continue, progress'], ['completed', 'T1/S1 accepted 4']], b.story().join('\n'));
	});

	test('nobody can test it here: it is told to finish, the step is taken, and the user reads what was not checked', async () => {
		const { b, r, story } = await run([...looks(2), say('It is red.')], { judge: () => judge('retry', { causes: ['environment: no window can open here'], next: 'Finish it and report' }) });
		const [step] = b.store.job.tasks[0].steps;
		assert.deepStrictEqual([r.stopReason, story, step.state, /^Not checked: .*It was stopped after/.test(step.stateWhy ?? '')], ['done', ['rule: continue, partial', 'judge: retry, none', 'rule: continue, stagnation'], 'unproven', true], b.story().join('\n'));
	});

	// ----- what an independent look at the first version of this rule found -----

	const reads = (n: number) => Array.from({ length: n }, () => act(read('a.txt')));
	const only = () => planOf([{ title: 'Make it red', done_when: [DONE], changes: ['a.txt'] }]);
	const ends = (b: EngineBench) => b.store.job.tasks.flatMap(t => [t.state, ...t.steps.map(s => `${s.id} ${s.state} ${s.attempts.length}`)]);

	test('a command changed something that is no file: nothing is taken on what the tests said before it', async () => {
		// (the Executor stops the server the test asks; no file of the project changes)
		const b: EngineBench = disposables.add(benchOf({ 'a.txt': 'white', server: 'none' }, {
			cases: () => ({ cases: [proof('a.txt says red', 'has a.txt red && has server up')] }), judge: () => judge('retry'),
			work: { T1: [act(write('server', 'up')), act(write('a.txt', 'red')), ...reads(38), act(write('server', 'down')), ...reads(39), act(write('server', 'up')), say('It is red.')] }
		}, {
			worker: () => ({
				invokeTool: async call => { const r = b.invoke(call); return call.args.path === 'server' ? { text: 'Done.' } : r; },
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			}),
			changes: call => call.name === 'write_file' ? call.args.path === 'server' ? 'other' : 'files' : undefined
		}));
		await b.run();
		assert.deepStrictEqual([b.story('judge'), got(b, 'C1'), ends(b)], [['rule: continue, progress', 'judge: retry, regression', 'rule: continue, progress'], ['pass', 'fail', 'pass'], ['completed', 'T1/S1 accepted 3']], b.story().join('\n'));
	});

	test('a look after a report was sent back: the text of the report is no open test, so nobody is asked', async () => {
		const { b, story } = await run([act(write('a.txt', 'blue')), say('It is red.'), ...looks(1), say('It is red at last.')], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('retry') });
		assert.deepStrictEqual([story, ends(b)], [['judge: retry, none', 'rule: continue, progress', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 3']], b.story().join('\n'));
	});

	test('what waited because another test had failed is no test "without a result again"', async () => {
		const asked: string[] = [];
		const { b } = await run([act(write('a.txt', 'blue')), say('It is red.'), act(write('a.txt', 'green')), say('It is red now.'), act(write('a.txt', 'red')), say('It is red at last.')], {
			cases: () => ({ cases: [proof(DONE, 'has a.txt red'), { covers: SEEN, what: 'It looks red', kind: 'new', how: 'look' }] }), judge: user => { asked.push(...user.includes('=== THE TEST REPORT') ? [user] : []); return judge('retry', { evidence: ['C1'], next: `Write red, not ${asked.length > 1 ? 'green' : 'blue'}` }); }
		});
		assert.deepStrictEqual([asked.length, asked.map(a => a.includes('Not looked at: a test that runs failed first')), asked.map(a => a.includes('No result again'))], [2, [true, true], [false, false]], b.story().join('\n'));
	});

	test('a test of an earlier step that gives no result does not hold up the step after it', async () => {
		const steps = [{ title: 'A', why: 'x', expected: [DONE, SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: ['b.txt says red'], files: ['b.txt'] }];
		const { b, story } = await run([
			act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'red')), act({ name: 'submit_step_result', args: { result: 'a is red' } }),
			...Array.from({ length: 80 }, (_, i) => act(i % 40 ? read('b.txt') : write('b.txt', `red ${i}`))), say('Both are red.')
		], {
			planner: () => planOf([{ title: 'Make both red', done_when: [DONE, SEEN, 'b.txt says red'], size: 'large' }]),
			cases: user => /=== THE STEP[^]*b\.txt says red/.test(user) && !/=== THE STEP[^=]*a\.txt says red/.test(user) ? { cases: [proof('b.txt says red', 'has b.txt red')] } : cases(),
			judge: user => judge(user.includes('Everything passes, and at the look before it did too') ? 'continue' : 'retry')
		});
		assert.deepStrictEqual([story, ends(b)[0], ends(b).slice(1).map(s => s.split(' ')[0])], [['rule: continue, partial', 'rule: continue, progress', 'judge: continue, progress'], 'completed', ['T1/S1', 'T1/S2']], b.story().join('\n'));
	});

	test('long work that is right, with a test nobody can run: it is taken in the end and never given up for that test', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], { judge: user => { asked.push(user); return judge(/^- retry:/m.test(user) ? 'retry' : 'continue', { causes: ['environment: no window can open here'], next: `Still missing: part ${'abcdefgh'[asked.length]}. Then report the step` }); } });
		assert.deepStrictEqual([r.stopReason, story, ends(b), got(b, 'C2')], ['done', ['rule: continue, partial', 'judge: retry, none', 'judge: retry, stagnation', 'judge: continue, stagnation'], ['completed', 'T1/S1 unproven 4'], ['not_run', 'not_run', 'not_run', 'not_run']], b.story().join('\n'));
		assert.match(b.store.job.tasks[0].stateWhy ?? '', /^Not checked: the window shows it .*It was stopped after 120 seconds/);
	});

	test('the work is not finished at that look: the Judge sends it back, and it is not taken', async () => {
		let asks = 0;
		const { b, story } = await run([...looks(4), act(write('a.txt', 'red at last')), say('It is red.')], { judge: () => judge(asks++ < 2 ? 'continue' : 'retry', { next: 'The part that closes the window is missing: write it' }) }, slow('hangs a.txt red'));
		assert.deepStrictEqual([story, ends(b)], [['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'judge: retry, stagnation', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 5']], b.story().join('\n'));
	});

	test('nothing at all can be tested: at the last look the Judge takes the step with "continue", and reads that this is what it does', async () => {
		const asked: string[] = [];
		const { b, r, story } = await run([...looks(4), say('It is red.')], {
			cases: () => ({ cases: [proof(SEEN, 'hangs a.txt red')] }), planner: () => planOf([{ title: 'Make it red', done_when: [SEEN], changes: ['a.txt'] }]),
			judge: user => { asked.push(user); return judge('continue', { why: 'Nobody can open a window here' }); }
		});
		const means = (n: number) => /^- continue: (.*)$/m.exec(asked[n])?.[1];
		assert.deepStrictEqual([r.stopReason, new Set(story), means(0), means(asked.length - 1), asked.at(-1)!.includes('no reason to block, but continue; the step is taken now as it is'), ends(b)[0], ends(b)[1].split(' ')[1]], [
			'done', new Set(['judge: continue, none', 'judge: continue, stagnation']), 'go on working in the same way', 'the step is taken now as it is, and the user reads what was not checked', true, 'completed', 'unproven'
		], b.story().join('\n'));
	});

	test('a correction that was made after "go on" is seen at the last look, and the step is taken as proven', async () => {
		const { b, story } = await run([...looks(2), ...Array.from({ length: 120 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `red at last ${i}`))), say('It is red.')], { judge: () => judge('continue') }, slow('hangs a.txt red'));
		assert.deepStrictEqual([story, got(b, 'C2'), ends(b)], [['rule: continue, partial', 'judge: continue, none', 'judge: continue, stagnation', 'rule: continue, progress', 'judge: continue, progress'], ['not_run', 'not_run', 'left', 'pass', 'pass'], ['completed', 'T1/S1 accepted 5']], b.story().join('\n'));
	});

	const easy = () => ({ cases: [proof(DONE, 'has a.txt red'), proof(SEEN, 'lacks a.txt white')] });

	test('the Executor falls silent after everything passed: the Judge takes the step, whether it changes something each time or not', async () => {
		for (const each of [false, true]) {
			const { b, story } = await run([act(write('a.txt', 'red')), ...Array.from({ length: 8 }, (_, i) => i % 3 === 2 && each ? act(write('a.txt', `red ${i}`)) : say('')), say('It is red.')], { cases: easy, judge: () => judge('continue') });
			assert.deepStrictEqual([story, ends(b), b.count('judge')], [['rule: continue, progress', 'judge: continue, progress'], ['completed', 'T1/S1 accepted 2'], 1], b.story().join('\n'));
		}
	});

	test('a conversation that ended without a word: the next one begins with what was decided, as one attempt and not two', async () => {
		const { b } = await run([act(write('a.txt', 'blue')), say(''), say(''), act(write('a.txt', 'red')), say('It is red.')], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('retry', { next: 'Write the word red' }) });
		assert.deepStrictEqual([b.story('attempt'), b.asked.filter(a => a.by === 'T1' && a.text.includes('Write the word red')).length > 0, ends(b)], [['attempt T1/S1#1 first', 'attempt T1/S1#2 retry'], true, ['completed', 'T1/S1 accepted 2']], b.story().join('\n'));
	});

	test('the Judge gives no usable reply: work of which nothing failed goes on, and is not sent another way', async () => {
		const { b, r } = await run([...looks(4), say('It is red.')], { judge: () => 'I cannot say.' });
		const said = b.store.events.flatMap(e => e.e === 'judge' ? [`${e.by} ${e.decision}${e.next ? `: ${e.next}` : ''}`] : []);
		// (at the last look "continue" would take the step: the program never does that by itself)
		assert.deepStrictEqual([r.stopReason, said, ends(b)], ['done', ['rule continue', 'program continue', 'program continue', 'program retry: Finish what is missing and report the step', 'rule continue'], ['completed', 'T1/S1 unproven 5']], b.story().join('\n'));
	});

	test('all tests passed, it was told to finish, and it only goes on reading: the Judge sees whether the work is finished', async () => {
		const asked: string[] = [];
		const { b, story } = await run([act(write('a.txt', 'red')), ...reads(79), say('It is red.')], { cases: easy, judge: user => { asked.push(user); return judge('continue'); } });
		assert.deepStrictEqual([story, ends(b)], [['rule: continue, progress', 'judge: continue, progress'], ['completed', 'T1/S1 accepted 2']], b.story().join('\n'));
		assert.ok(asked[0].includes('The work is finished: continue; the step is taken now. Something that was asked for is missing: retry, "next" names it.') && asked[0].includes('- continue: the step is taken now as it is'), asked[0]);
		// (there is more to do than the tests see)
		const more = await run([act(write('a.txt', 'red')), ...reads(79), act(write('a.txt', 'red, and the rest')), say('It is red.')], { cases: easy, judge: () => judge('retry', { next: 'The rest is missing' }) });
		assert.deepStrictEqual([more.story, ends(more.b), more.b.files.get('a.txt')], [['rule: continue, progress', 'judge: retry, progress', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 3'], 'red, and the rest'], more.b.story().join('\n'));
		// (no usable reply: the tests count, as at a report; it says "not finished" with a decision that is not open: never)
		const silent = await run([act(write('a.txt', 'red')), ...reads(200)], { cases: easy, judge: () => 'I cannot say.' });
		assert.deepStrictEqual([silent.story, ends(silent.b)], [['rule: continue, progress', 'program: continue, progress'], ['completed', 'T1/S1 accepted 2']], silent.b.story().join('\n'));
		const no = await run([act(write('a.txt', 'red')), ...reads(79), act(write('a.txt', 'red, and the rest')), say('It is red.')], { cases: easy, judge: () => judge('abort', { next: 'The rest is missing' }) });
		assert.deepStrictEqual([no.story.slice(0, 2).join('; ').includes('continue, progress; rule'), ends(no.b).includes('T1/S1 accepted 2')], [false, false], no.b.story().join('\n'));
	});

	// ----- what a second independent look found -----

	const KEPT = 'b.txt stays blue';
	/** One test passes from the beginning, the other one gives no result while the work is half done. */
	const half: Partial<IScript> = { planner: () => planOf([{ title: 'Make it red', done_when: [KEPT, SEEN], changes: ['a.txt'] }]), cases: () => ({ cases: [{ ...proof(KEPT, 'has b.txt blue'), kind: 'still' }, proof(SEEN, 'win a.txt')] }) };
	/** The window: slow while the work is half done, then good or broken. */
	const windowTest: Partial<IJobHost> = {
		runCheck: async command => {
			const text = b0.files.get('a.txt')!;
			return !command.startsWith('win a.txt') ? { ...b0['runCheck'](command), ms: 1 } : text.includes('half') ? { exitCode: 124, output: 'waiting for the window', timedOut: true, changed: [], ms: 1 } : { exitCode: text.includes('good') ? 0 : 1, output: text, changed: [], ms: 1 };
		}
	};
	const window = async (work: WorkTurn[], script: Partial<IScript>, over: Partial<IJobHost> = {}) => {
		const b = b0 = disposables.add(benchOf({ 'a.txt': 'white', 'b.txt': 'blue' }, { ...half, work: { T1: work }, ...script }, { ...windowTest, ...over }));
		const r = await b.run();
		return { b, r, story: b.story('judge') };
	};

	test('the looks are used up before anything was there to be tested: work that has only begun is not taken', async () => {
		const later = [act(write('a.txt', 'good')), say('It is red.')];
		// (silent before the first change; or a long time of reading)
		const silent = await window([act(read('a.txt')), say(''), say(''), act(write('a.txt', 'half')), say(''), say(''), ...later], { judge: () => judge('retry') });
		assert.deepStrictEqual([silent.story, ends(silent.b), silent.b.files.get('a.txt')], [['judge: retry, none', 'rule: continue, stagnation', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 3'], 'good'], silent.b.story().join('\n'));
		const reading = await window([...reads(199), act(write('a.txt', 'half')), ...later], { judge: () => judge('continue') });
		assert.deepStrictEqual([reading.story, ends(reading.b), reading.b.files.get('a.txt')], [[...Array(4).fill('judge: continue, none'), 'rule: continue, none', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 6'], 'good'], reading.b.story().join('\n'));
	});

	test('the Judge says that the work is not finished, with a decision that is not open: the step is never taken in its name', async () => {
		for (const decision of ['retry', 'abort']) {
			const { b, story } = await window([...Array.from({ length: 9 }, () => act(write('a.txt', 'half'))).flatMap(w => [w, say(''), say('')]), act(write('a.txt', 'good')), say('It is red.')], { judge: () => judge(decision, { why: 'Only one half is there', next: 'Write the other half' }), planner: half.planner }, { limits: { maxSteps: 14 } });
			assert.deepStrictEqual([story.slice(0, 3).join('; ').includes('replan'), ends(b).some(s => /unproven|accepted/.test(s))], [true, false], `${decision}\n${b.story().join('\n')}`);
		}
	});

	test('no usable reply of the Judge, and only a test of the step before passes: the step is not taken for that', async () => {
		const steps = [{ title: 'A', why: 'x', expected: [KEPT], files: ['b.txt'] }, { title: 'B', why: 'x', expected: [SEEN], files: ['a.txt'] }];
		const { b, story } = await window([act({ name: 'submit_plan', args: { steps } }), act(read('b.txt')), act({ name: 'submit_step_result', args: { result: 'b is blue' } }), ...Array.from({ length: 160 }, (_, i) => act(i % 40 ? read('a.txt') : write('a.txt', `half ${i}`))), act(write('a.txt', 'good')), say('It is red.'), say('Both are done.')], {
			planner: () => planOf([{ title: 'Both', done_when: [KEPT, SEEN], size: 'large' }]), judge: () => 'I cannot say.',
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? { ...proof(KEPT, 'has b.txt blue'), kind: 'still' } : proof(SEEN, 'win a.txt')] })
		});
		assert.deepStrictEqual([story, ends(b), b.files.get('a.txt')], [['rule: continue, progress', 'rule: continue, none', 'program: continue, stagnation', 'program: retry, stagnation', 'program: retry, stagnation', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 1', 'T1/S2 accepted 5'], 'good'], b.story().join('\n'));
	});

	test('a test of a step before that passed then and gives no result now is as open as one of the step itself: only a report takes the step, and that runs it', async () => {
		const RED = 'b.txt says red';
		const steps = [{ title: 'A', why: 'x', expected: [SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: [RED], files: ['b.txt'] }];
		const look = (...changes: ReturnType<typeof write>[]) => [...changes.map(c => act(c)), ...reads(40 - changes.length)];
		const { b, story } = await window([
			act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'good')), act({ name: 'submit_step_result', args: { result: 'a is there' } }),
			...look(write('a.txt', 'half 1')), ...look(write('a.txt', 'half 2')), ...look(write('b.txt', 'red')), ...look(write('a.txt', 'broken')), act(write('a.txt', 'good')), say('b is red.'), say('Both are done.')
		], {
			planner: () => planOf([{ title: 'Both', done_when: [SEEN, RED], size: 'large' }]), judge: user => judge(/^- continue: go on/m.test(user) ? 'continue' : 'retry', { next: 'Repair the window' }),
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? proof(RED, 'has b.txt red') : proof(SEEN, 'win a.txt')] })
		});
		assert.deepStrictEqual([ends(b)[0], b.files.get('a.txt'), story.at(-1)], ['completed', 'good', 'rule: continue, progress'], b.story().join('\n'));
		assert.deepStrictEqual(got(b, 'C1'), ['pass', 'not_run', 'not_run', 'not_run', 'left', 'left', 'pass'], b.story().join('\n'));
	});

	test('the first look at which everything passes says so, also after a report was sent back', async () => {
		const read1: string[] = [];
		const { b, story } = await run([act(write('a.txt', 'blue')), say('It is red.'), ...looks(1), last => { read1.push(last); return say('It is red at last.'); }], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('retry') });
		assert.deepStrictEqual([story, read1.map(t => t.includes('all tests of this step pass. Finish the step now'))], [['judge: retry, none', 'rule: continue, progress', 'rule: continue, progress'], [true]], `${read1[0]}\n${b.story().join('\n')}`);
	});

	test('what is corrected after a report "I cannot go on" is seen at the next look', async () => {
		let asks = 0;
		const blocked = act({ name: 'report_blocked', args: { kind: 'environment', why: 'The window never opens', needs: 'a window' } });
		const { b } = await window([act(write('a.txt', 'half')), ...reads(39), act(write('a.txt', 'half, more')), act(write('b.txt', 'blue, more')), ...reads(38), blocked, act(write('a.txt', 'good')), ...reads(39), say('It is red.')], {
			cases: () => ({ cases: [proof(KEPT, 'has b.txt more'), proof(SEEN, 'win a.txt')] }), judge: () => judge('retry', { next: `Close the window, idea ${++asks}` })
		});
		assert.deepStrictEqual([got(b, 'C2'), ends(b)], [['not_run', 'not_run', 'pass', 'pass'], ['completed', 'T1/S1 accepted 5']], b.story().join('\n'));
	});

	test('a run without looks reads what it always read: nothing about tests without a result again', async () => {
		const asked: string[] = [];
		const { b, r } = await run([act(write('a.txt', 'red')), say('It is red.'), act(write('a.txt', 'red, more')), say('It is red now.')], {
			planner: () => planOf([{ title: 'Make it red', done_when: [SEEN], changes: ['a.txt'] }]), cases: () => ({ cases: [proof(SEEN, 'hangs a.txt red')] }), judge: user => { asked.push(user); return judge(asked.length > 1 ? 'continue' : 'retry'); }
		});
		assert.deepStrictEqual([r.stopReason, asked.length, asked.some(a => a.includes('No result again')), ends(b)], ['done', 2, false, ['completed', 'T1/S1 unproven 2']], b.story().join('\n'));
	});

	test('a step whose text is what was asked for is never taken without one', async () => {
		let checks = 0;
		const work = [act(read('b.txt')), say('I think it is 80.'), ...Array.from({ length: 80 }, (_, i) => act(i % 40 === 1 ? write('notes.txt', `port 8080 ${i}`) : read('b.txt'))), say('The port is 8080, set in line 3.')];
		const { b } = await run(work, {
			planner: () => planOf([{ title: 'Find the port', done_when: ['the port is named'], output: 'answer', changes: [] }]),
			cases: () => ({ cases: [{ covers: 'the port is named', what: 'The notes have the port', kind: 'new', how: 'command', command: 'has notes.txt 8080', replaces: 'C1' }] }),
			check: user => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: checks++ ? 'pass' : 'fail', why: 'so', evidence: 'port 8080' })), false_claim: '', wrong_language: false }),
			judge: (user, n) => n ? judge(/^- continue: go on/m.test(user) ? 'continue' : 'retry', { next: `Write the notes, ${n}` }) : judge('revise', { causes: ['verifier: x'], wrong_cases: [{ id: 'C1', why: 'It does not look at the notes', quote: 'the port is named' }] })
		});
		assert.deepStrictEqual([b.store.job.tasks[0].state, b.store.job.tasks[0].result?.includes('The port is 8080, set in line 3.')], ['completed', true], b.story().join('\n'));
	});

	test('what was decided after a silent conversation is not said any more when the work is at another step', async () => {
		const names = ['a', 'b', 'c'];
		const report = (result: string) => act({ name: 'submit_step_result', args: { result } });
		const b = b0 = disposables.add(benchOf({ 'a.txt': 'white', 'b.txt': 'white', 'c.txt': 'white', 'big.txt': 'x'.repeat(4000) }, {
			planner: () => planOf([{ title: 'Make all red', done_when: names.map(n => `${n}.txt says red`), size: 'large' }]),
			cases: user => { const n = /=== THE STEP[^]*?([abc])\.txt says red/.exec(user)?.[1]; return { cases: [proof(`${n}.txt says red`, `has ${n}.txt red`)] }; },
			judge: () => judge('retry', { next: 'Write the word red into a.txt, blue is wrong' }),
			work: {
				T1: [act({ name: 'submit_plan', args: { steps: names.map(n => ({ title: `Make ${n} red`, why: 'x', expected: [`${n}.txt says red`], files: [`${n}.txt`] })) } }), act(write('a.txt', 'blue')), say(''), say(''), act(write('a.txt', 'red')), report('a is red'), act(write('b.txt', 'red')), report('b is red'),
				...Array.from({ length: 12 }, () => act(read('big.txt'))), act(write('c.txt', 'red')), report('c is red'), say('All are red.')]
			}
		}, { loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file'].map(name => ({ name, description: name, inputSchema: { type: 'object', properties: {} } })), longRun: { foldAtChars: 12_000 } } }));
		const begins: string[] = [];
		const ask = b.server.request;
		(b as { server: IJobHost['transport'] }).server = {
			request: async (o, token) => {
				const [system, first] = (JSON.parse(o.data!) as { messages: { content: string }[] }).messages;
				if (system.content.startsWith('THE WORKER')) {
					begins.push(first.content);
				} else if (/running notes|notes/i.test(system.content.slice(0, 300)) && !system.content.includes('JSON')) {
					return { res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString(openAiChatBody({ text: 'I made a and b red.' }))) };
				}
				return ask(o, token);
			}
		};
		await b.run();
		const folded = begins.filter(t => t.includes('I made a and b red.'));
		assert.deepStrictEqual([ends(b)[0], begins.some(t => t.includes('NOT DONE YET')), folded.length > 0, folded.filter(t => t.includes('NOT DONE YET') || !t.includes('Make c red'))], ['completed', true, true, []], b.story().join('\n'));
	});

	test('a change is one line in the history, not one at the change and one at the report', async () => {
		const { b } = await run([act(write('a.txt', 'red')), act(read('a.txt')), say('It is red.')], { planner: only, cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }) });
		assert.deepStrictEqual(b.store.events.flatMap(e => e.e === 'changed' ? [e.files.map(f => f.path)] : []), [['a.txt']]);
	});

	// ----- what a third independent look found -----

	const compile = act({ name: 'anyagent_run_command', args: { command: 'npm run compile' } });
	/** The program is built from src/a.ts, and the test tries what was built. */
	async function compiled(work: WorkTurn[], judged: IScript['judge']): Promise<EngineBench> {
		const b: EngineBench = b0 = disposables.add(benchOf({ 'src/a.ts': 'white', 'out/a.js': 'white' }, { planner: only, cases: () => ({ cases: [proof(DONE, 'has out/a.js red')] }), judge: judged, work: { T1: work } }, {
			loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file', 'anyagent_run_command'].map(tool) },
			changes: c => c.name === 'write_file' ? 'files' : c.name === 'anyagent_run_command' ? 'other' : undefined,
			worker: () => ({
				invokeTool: async c => {
					if (c.name !== 'anyagent_run_command') {
						return b.invoke(c);
					}
					b.files.set('out/a.js', b.files.get('src/a.ts')!);
					return { text: '{"exit_code":0}', changedFiles: ['out/a.js'] };
				},
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		}));
		await b.run();
		return b;
	}

	test('the code changed after the last build: everything that passed twice passed with the old program, so nothing is taken for that', async () => {
		for (const usable of [true, false]) {
			const asked: string[] = [], told: string[] = [];
			const work: WorkTurn[] = [act(write('src/a.ts', 'red')), compile, act(write('src/a.ts', 'red, and broken')), ...Array.from({ length: 37 }, () => act(read('src/a.ts'))),
			last => { told.push(last); return act(read('src/a.ts')); }, ...Array.from({ length: 39 }, () => act(read('src/a.ts'))), act(write('src/a.ts', 'red again')), compile, say('It is red.'), say('It is red.')];
			const b = await compiled(work, user => { asked.push(user); return usable ? judge(/The work is finished: continue/.test(user) ? 'continue' : 'retry') : 'I cannot say.'; });
			assert.deepStrictEqual([b.story('judge')[1], ends(b), b.files.get('out/a.js')], [usable ? 'judge: retry, progress' : 'program: retry, progress', ['completed', 'T1/S1 accepted 3'], 'red again'], b.story().join('\n'));
			assert.ok(told[0].includes('src/a.ts changed after the program was built the last time') && told[0].includes('Then finish the step'), told[0]);
			assert.ok(asked[0].includes('the program that was tested is older than the work') && !asked[0].includes('The work is finished: continue'), asked[0]);
		}
	});

	test('a test of a step before that passed then and hangs now: the Judge reads it, and no look takes the step without it', async () => {
		const RED = 'b.txt says red';
		const steps = [{ title: 'A', why: 'x', expected: [SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: [RED], files: ['b.txt'] }];
		for (const usable of [true, false]) {
			const asked: string[] = [];
			const { b } = await window([
				act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'good')), act({ name: 'submit_step_result', args: { result: 'a is there' } }),
				act(write('b.txt', 'red')), act(write('a.txt', 'half')), ...reads(78), act(write('a.txt', 'good')), say('b is red.'), say('Both are done.')
			], {
				planner: () => planOf([{ title: 'Both', done_when: [SEEN, RED], size: 'large' }]), judge: user => { asked.push(user); return usable ? judge('retry', { next: 'The window does not open any more' }) : 'I cannot say.'; },
				cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? proof(RED, 'has b.txt red') : proof(SEEN, 'win a.txt')] })
			});
			assert.deepStrictEqual([b.story('judge').slice(1, 3), ends(b), b.files.get('a.txt')], [['rule: continue, partial', usable ? 'judge: retry, none' : 'program: retry, none'], ['completed', 'T1/S1 accepted 1', 'T1/S2 accepted 3'], 'good'], b.story().join('\n'));
			assert.ok(/did not run again\. This is what they gave then\.\)\n[^]*\(a test of an earlier step, it passed then\)\n {2}now: NOT RUN \(It was stopped after 120 seconds\)/.test(asked[0]) && !asked[0].includes('Everything passes'), asked[0]);
		}
	});

	test('the Judge said what no test sees: at the next look it is asked whether that is there now, and the worker reads that first', async () => {
		const asked: string[] = [], told: string[] = [];
		const hear: WorkTurn = last => { told.push(last); return act(read('a.txt')); };
		const { b, story } = await run([act(write('a.txt', 'red')), ...reads(79), hear, act(write('a.txt', 'red, 4 of 10')), ...reads(38), hear, act(write('a.txt', 'red, 10 of 10')), say('All ten are there.')], {
			cases: easy, judge: user => { asked.push(user); return judge(asked.length > 1 ? 'continue' : 'retry', { next: 'Write all ten' }); }
		});
		assert.deepStrictEqual([story, b.files.get('a.txt')], [['rule: continue, progress', 'judge: retry, progress', 'judge: continue, progress', 'rule: continue, progress'], 'red, 10 of 10'], b.story().join('\n'));
		assert.deepStrictEqual(told.map(t => t.includes('Write all ten')), [true, true], told.join('\n---\n'));
		assert.ok(told[1].includes('all tests of this step pass') && told[1].includes('Then finish the step'), told[1]);
	});

	test('the Judge said "go on" and named what is missing, and none of its later replies can be used: the program takes the step, and the user reads that nobody looked at that', async function () {
		// (many rounds: on a busy computer they take longer than the usual limit)
		this.timeout(30_000);
		for (const next of ['Write docs.md, it was asked for', '']) {
			// (`early`: the step was reported once before, so its text has a check of its own, and that does not run at a look)
			for (const { silent, early } of [{ silent: false, early: false }, { silent: true, early: false }, { silent: false, early: true }]) {
				let asked = early ? -1 : 0;
				const last = [act(write('a.txt', 'red ok')), ...(silent ? [...reads(3), say(''), say('')] : reads(39))];
				const { b, story } = await run([...(early ? [act(write('a.txt', 'blue')), say('It is red.')] : []), act(write('a.txt', 'red')), ...reads(39), act(write('a.txt', 'half')), ...reads(39), ...last, act(write('docs.md', 'the docs')), ...(silent ? [say(''), say('')] : reads(39)), say('Both are there.')], {
					cases: easy, judge: () => ++asked === 0 ? judge('retry') : asked === 1 ? judge('continue', { next: '' }) : asked === 2 ? judge('continue', { next }) : 'I cannot say.'
				});
				assert.deepStrictEqual([story.at(-1), ends(b)], ['program: continue, progress', ['completed', `T1/S1 ${next ? 'unproven' : 'accepted'} ${early ? 5 : 4}`]], b.story().join('\n'));
				assert.strictEqual(b.store.events.flatMap(e => e.e === 'step_state' && e.state === 'unproven' ? [e.why] : [])[0], next ? `Not checked: What the Judge named last: ${next}` : undefined);
				const step = b.store.job.tasks[0].steps[0];
				assert.deepStrictEqual([step.cases.some(c => c.how === 'auto'), notChecked(step)], [early, next ? [`What the Judge named last: ${next}`] : []]);
			}
		}
	});

	test('the Judge says "not finished" and forgets to say why: that counts, and the program does not take the step in its place', async () => {
		for (const more of [{ causes: [{ cause: 'executor', why: 'Chapters 5 to 12 are missing' }], next: 'Write chapters 5 to 12' }, { causes: [], next: '' }]) {
			const { b, story } = await run([act(write('a.txt', 'red')), ...reads(79), act(write('a.txt', 'red, all of it')), say('It is red.')], { cases: easy, judge: () => judge('retry', { ...more, why: '' }) });
			assert.deepStrictEqual([story[1], ends(b), b.files.get('a.txt')], [more.next ? 'judge: retry, progress' : 'program: retry, progress', ['completed', 'T1/S1 accepted 3'], 'red, all of it'], b.story().join('\n'));
		}
	});

	test('a task that gives an answer, in its second round: "it cannot go on" of the Judge at a look ends it, and is no "go on" of the program', async () => {
		const b = disposables.add(benchOf({ 'a.txt': 'white' }, {
			planner: () => planOf([{ title: 'Find the port', done_when: ['the port is named'], output: 'answer', changes: [] }, { title: 'Make it red', done_when: [DONE], changes: ['a.txt'] }]),
			cases: () => ({ cases: [proof(DONE, 'has a.txt red')] }), judge: () => judge('block', { causes: ['environment: the server does not answer'], next: '' }),
			work: { T1: [act({ name: 'report_blocked', args: { kind: 'environment', why: 'The server does not answer', needs: 'the server' } }), ...reads(200)], T2: [act(write('a.txt', 'red')), say('It is red.')] }
		}));
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, b.count('T1') < 60, b.story('judge').filter(l => l.startsWith('rule')).length], ['no_progress', true, 1], b.story().join('\n'));
	});

	test('the limit of the user is reached while a test of a step before gives no result: the step stays open', async () => {
		const RED = 'b.txt says red';
		const steps = [{ title: 'A', why: 'x', expected: [SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: [RED], files: ['b.txt'] }];
		const limits = { maxSteps: Infinity, maxTotalTokens: 1e9 };
		const { b, r } = await window([
			act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'good')), act({ name: 'submit_step_result', args: { result: 'a is there' } }),
			act(write('b.txt', 'red')), act(write('a.txt', 'half')), act({ name: 'submit_step_result', args: { result: 'b is red' } })
		], {
			planner: () => planOf([{ title: 'Both', done_when: [SEEN, RED], size: 'large' }]), judge: () => judge('retry'),
			cases: user => ({ cases: [/=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? proof(RED, 'has b.txt red') : proof(SEEN, 'win a.txt')] })
		}, {
			limits, runCheck: async command => {
				if (b0.files.get('a.txt') === 'half') {
					limits.maxTotalTokens = 1;
				}
				return windowTest.runCheck!(command, undefined!, undefined!);
			}
		});
		assert.deepStrictEqual([r.stopReason, b.store.job.tasks[0].steps.map(s => s.state)], ['token_budget', ['accepted', 'checking']], b.story().join('\n'));
	});

	/** Step A was accepted with its test, and the work on step B makes that window hang until it is reported. */
	async function hangsLater(judged: (asked: string[]) => object | string, corrected: object[] = []) {
		const RED = 'b.txt says red';
		const steps = [{ title: 'A', why: 'x', expected: [SEEN], files: ['a.txt'] }, { title: 'B', why: 'x', expected: [RED], files: ['b.txt'] }];
		const asked: string[] = [], told: string[] = [];
		const turns = Array.from({ length: 240 }, (_, i): WorkTurn => last => { told.push(last); return act(i % 40 === 5 ? write('b.txt', `red ${i}`) : read('a.txt')); });
		const { b } = await window([
			act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'good')), act({ name: 'submit_step_result', args: { result: 'a is there' } }), act(write('b.txt', 'red')), act(write('a.txt', 'half')), ...turns
		], {
			planner: () => planOf([{ title: 'Both', done_when: [SEEN, RED], size: 'large' }]), judge: user => { asked.push(user); return judged(asked); },
			cases: user => ({ cases: /It is written wrongly/.test(user) ? corrected : [/=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? proof(RED, 'has b.txt red') : proof(SEEN, 'win a.txt')] })
		});
		return { b, asked, told: told.filter(t => t.includes('all tests of this step pass')), taken: ends(b).filter(e => /^T1\/S2 (?:accepted|unproven)/.test(e)) };
	}

	test('the test of a step before that hangs now is written anew and hangs again: it is as open as the old one, and no look takes the step', async () => {
		for (const usable of [true, false]) {
			const { b, asked, told, taken } = await hangsLater(all => all.length === 1 ? judge('revise', { wrong_cases: [{ id: 'S1/C1', why: 'It is written wrongly', quote: '' }] }) : usable ? judge(/The work is finished: continue/.test(all.at(-1)!) ? 'continue' : 'retry', { next: `Look why the window hangs, ${all.length}` }) : 'I cannot say.', [proof(SEEN, 'win a.txt again', { replaces: 'C1' })]);
			assert.deepStrictEqual([b.store.job.tasks[0].steps.flatMap(x => x.cases).some(c => c.replaces === 'T1/S1/C1'), taken, told, asked.some(a => a.includes('Everything passes'))], [true, [], [], false], b.story().join('\n'));
		}
	});

	test('the test of a step before was found wrong while that step was open, and the new one never gave a result: that step was taken with it, so it holds up nothing after it', async () => {
		const RED = 'b.txt says red', LONG = 'a.txt is long';
		const steps = [{ title: 'A', why: 'x', expected: [SEEN, LONG], files: ['a.txt'] }, { title: 'B', why: 'x', expected: [RED], files: ['b.txt'] }];
		const hand = act({ name: 'submit_step_result', args: { result: 'a is there' } });
		for (const silent of [true, false]) {
			let asked = 0;
			const { b } = await run([
				act({ name: 'submit_plan', args: { steps } }), act(write('a.txt', 'good')), hand, act(write('a.txt', 'fine long')), hand, hand, act(write('b.txt', 'red')), ...(silent ? Array(8).fill(say('')) : reads(200))
			], {
				planner: () => planOf([{ title: 'Both', done_when: [SEEN, LONG, RED], size: 'large', changes: ['a.txt', 'b.txt'] }]),
				cases: user => ({ cases: /It is written wrongly/.test(user) ? [proof(SEEN, 'hangs a.txt long', { replaces: 'C1' })] : /=== THE STEP ===[^=]*Expected:\n- b\.txt/.test(user) ? [proof(RED, 'has b.txt red')] : [proof(SEEN, 'has a.txt good'), proof(LONG, 'has a.txt long')] }),
				judge: user => ++asked === 1 ? judge('retry', { next: 'It has to be long' }) : asked === 2 ? judge('revise', { wrong_cases: [{ id: 'C1', why: 'It is written wrongly', quote: SEEN }] }) : judge(/^- continue:/m.test(user) ? 'continue' : 'retry', { next: '' })
			});
			assert.deepStrictEqual([ends(b).slice(0, 2), ends(b)[2]?.split(' ').slice(0, 2), b.store.events.some(e => e.e === 'got' && !!e.worked)], [['completed', 'T1/S1 unproven 3'], ['T1/S2', 'unproven'], false], b.story().join('\n'));
		}
	});

	test('the test of a step before that hangs is not run again at a look: nobody is told that everything passes', async () => {
		const { b, asked, told, taken } = await hangsLater(all => judge(/^- continue: go on/m.test(all.at(-1)!) ? 'continue' : 'retry', { next: `The window hangs since a.txt was changed, ${all.length}` }));
		assert.deepStrictEqual([got(b, 'C1').slice(0, 4), told, taken], [['pass', 'not_run', 'not_run', 'left'], [], []], b.story().join('\n'));
		assert.match(asked[1], /No result again: S1\/C1, 2 times in a row \(It was stopped after 120 seconds\), so it was not run at this look/);
	});

	test('it was told at a look that the program is older than the work, and reports without a build: the report asks for it once more, and nothing is taken on the old program', async () => {
		const told: string[] = [];
		const hear = (turn: WorkTurn): WorkTurn => (last, first) => { told.push(last); return typeof turn === 'function' ? turn(last, first) : turn; };
		const b = await compiled([act(write('src/a.ts', 'red')), compile, act(write('src/a.ts', 'broken')), ...Array.from({ length: 37 }, () => act(read('src/a.ts'))), hear(act(read('src/a.ts'))), act(read('src/a.ts')),
		say('It is red.'), hear(compile), say('It is red.'), hear(act(write('src/a.ts', 'red again'))), compile, say('It is red.')], () => judge('retry', { next: 'Write red' }));
		assert.deepStrictEqual([b.story('judge'), ends(b), b.files.get('out/a.js')], [['rule: continue, progress', 'judge: retry, regression', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 3'], 'red again'], b.story().join('\n'));
		assert.deepStrictEqual(told.map(t => t.includes('src/a.ts changed after the program was built the last time')), [true, true, false], told.join('\n---\n'));
	});

	test('a test failed in the middle of a change, and everything passes again when the Executor falls silent: it is told to finish, and nothing is sent back', async () => {
		const asked: string[] = [], told: string[] = [];
		const { b, story } = await run([act(write('a.txt', 'red')), ...reads(39), act(write('a.txt', 'half')), ...reads(39), act(write('a.txt', 'red, and better')), ...reads(3), say(''), say(''), last => { told.push(last); return say('It is red.'); }], {
			cases: easy, judge: user => { asked.push(user); return judge('continue', { next: '' }); }
		});
		assert.deepStrictEqual([story, ends(b), asked.map(a => /^- continue: go on/m.test(a))], [['rule: continue, progress', 'judge: continue, regression', 'judge: continue, progress', 'rule: continue, progress'], ['completed', 'T1/S1 accepted 4'], [true, true]], b.story().join('\n'));
		assert.ok(told[0].includes('all tests of this step pass') && !told[0].includes('NOT DONE YET'), told[0]);
	});
});
