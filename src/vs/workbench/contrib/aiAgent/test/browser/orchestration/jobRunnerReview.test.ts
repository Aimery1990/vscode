/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost, IJobResult } from '../../../browser/orchestration/jobHost.js';
import { claimState } from '../../../common/orchestration/checkText.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { act, EngineBench, IScript, planOf, proof, read, say, WorkTurn, write } from './engineBench.js';

/*
 * AI-07: what an adversarial reading of the engine found. Each test is a way in which finished work was called wrong, wrong
 * work was called finished, a decision had no effect, or the job never came to an end.
 */

const judged = (decision: string, more: object = {}) => ({ causes: ['executor: the file does not say it'], progress: 'none', decision, why: `Because of ${decision}`, evidence: ['C1'], next: 'Write red into a.txt', wrong_cases: [], expected: [], keep: true, question: '', ...more });
const step = (title: string, fulfils: readonly number[]) => ({ title, why: 'It is needed', fulfils, expected: [], files: ['a.txt'], gives: [] });
const plan = (...steps: object[]) => act({ name: 'submit_plan', args: { steps, differs: 'It goes another way' } });
const blocked = (kind: string, needs = 'x') => act({ name: 'report_blocked', args: { kind, why: `It lacks: ${needs}`, needs } });
/** The test cases of what a step expects: "a.txt says red" is tried with `has a.txt red`. */
const byLine = (user: string) => ({ cases: [...(/Expected:\n((?:- .*\n?)+)/.exec(user)?.[1] ?? '').matchAll(/- ((\w\.\w+) says (\w+))/g)].map(m => proof(m[1], `has ${m[2]} ${m[3]}`)) });
const oneLine = (done: string, more: object = {}) => () => planOf([{ title: 'Make it red', done_when: [done], changes: ['a.txt'], ...more }]);
/** Two tasks for one requirement each: "Page a" and "Page b". */
const pages = () => planOf([
	{ title: 'Write a', for: ['R1'], done_when: ['a.txt says one'], changes: ['a.txt'] }, { title: 'Write b', for: ['R2'], done_when: ['b.txt says two'], changes: ['b.txt'] }
], { requirements: [{ id: 'R1', title: 'Page a', quote: '', done_when: ['a.txt says one'] }, { id: 'R2', title: 'Page b', quote: '', done_when: ['b.txt says two'] }] });
const pagesWork = { T1: [act(write('a.txt', 'one')), say('a')], T2: [act(write('b.txt', 'two')), say('b')] };
const both = (state: string, missing = '', quote = 'Make it red') => ({ requirements: ['R1', 'R2'].map(id => ({ id, state: id === 'R1' ? state : 'met', missing: id === 'R1' ? missing : '', quote: id === 'R1' && missing ? quote : '' })), left_out: [] });
const allGood = (user: string) => ({ results: [...user.matchAll(/^((?:\S+\/)?C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is so', evidence: 'write_file a.txt' })), false_claim: '', wrong_language: false });

/** How the job ended; an error with its text, for whoever reads the failure. */
const end = (r: IJobResult) => r.stopReason === 'error' ? r.error : r.stopReason;

suite('AI-07 the closed loop: what the review found', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (files: Record<string, string>, script: IScript, over?: Partial<IJobHost>, earlier?: readonly JobEvent[]) => disposables.add(new EngineBench(files, script, over, earlier));
	const again = (b: EngineBench, script: IScript, over?: Partial<IJobHost>) => bench(Object.fromEntries(b.files), script, over, b.store.events);

	// ----- the final check -----

	test('a verdict in other letters counts, one that is missing is asked for, and "met" without a verdict is not called checked', async () => {
		const spelled = bench({}, {
			planner: pages, cases: byLine, check: allGood, accept: (_u, n) => n ? both('MET') : both('not met', 'the legend under the picture'),
			work: { ...pagesWork, T3: [act(write('a.txt', 'one, with a legend')), say('The legend is there.')] }
		});
		const r1 = await spelled.run();
		assert.deepStrictEqual([end(r1), spelled.story('task')[2], r1.job.requirements.map(r => r.state)], ['done', 'task T3 by acceptance: Put right: Make it red', ['met', 'met']]);

		const silent = bench({}, { planner: pages, cases: byLine, accept: () => ({ requirements: [], left_out: [] }), work: pagesWork });
		const r2 = await silent.run();
		assert.deepStrictEqual([silent.count('accept'), r2.job.requirements.map(r => r.state)], [2, ['met', 'met']]);
		assert.ok(r2.finalText.includes('nobody checked it against the whole request'), r2.finalText);
	});

	test('the final check reads that the program ran the tests of the project, so nobody says that they were not tried', async () => {
		const scripts = () => planOf(['a', 'b'].map(n => ({ title: `Write ${n}`, done_when: [`${n}.js says red`], changes: [`${n}.js`] })));
		const run = async (commands: string[]) => {
			const b = bench({ 't.js': 'ok' }, {
				planner: scripts, cases: byLine, check: allGood, accept: () => ({ requirements: [{ id: 'R1', state: 'met', missing: '' }], left_out: [] }),
				work: { T1: [act(write('a.js', 'red')), say('a')], T2: [act(write('b.js', 'red')), say('b')] }
			}, { testsOf: async () => ({ files: ['t.js'], commands }) });
			await b.run();
			return /^- t\.js: .*$/m.exec(b.readBy('accept'))?.[0];
		};
		assert.deepStrictEqual([await run(['has t.js ok']), await run([])], ['- t.js: ran after the last change (has t.js ok), passed', '- t.js: not run']);
	});

	test('a repair is tested by the tests that failed, and what broke in one round is one task; the tests of the project count once', async () => {
		const commands: string[] = [];
		const b: EngineBench = bench({ 'a.js': '', 't.js': 'ok' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.js says red', 'a.js says big'], changes: ['a.js'] }, { title: 'Write b', done_when: ['b.js says red'], changes: ['b.js'] }]),
			cases: byLine, check: allGood, accept: () => ({ requirements: [{ id: 'R1', state: 'met', missing: '' }], left_out: [] }), judge: () => judged('retry'),
			work: {
				T1: [act(write('a.js', 'red big')), say('a')], T2: [act(write('b.js', 'red'), write('a.js', 'small'), write('t.js', 'bad')), say('b'), act(write('t.js', 'ok')), say('b')],
				T3: [act(read('b.js')), say('I looked, all is well.'), act(write('a.js', 'red big')), say('Both words are there again.')]
			}
		}, {
			testsOf: async () => ({ files: [], commands: ['has t.js ok'] }),
			runCheck: async c => {
				commands.push(c);
				const [, file, word] = c.split(' ');
				return { exitCode: b.files.get(file)?.includes(word) ? 0 : 1, output: `${file} says ${b.files.get(file)}`, changed: [], ms: 1 };
			}
		});
		const r = await b.run();
		const repair = r.job.tasks[2];
		assert.deepStrictEqual([end(r), r.job.tasks.length, repair.title, repair.doneWhen, repair.broke, b.files.get('a.js')],
			['done', 3, 'Repair: a.js says red (has a.js red); a.js says big (has a.js big)', ['a.js says red', 'a.js says big'], ['T1/S1/C1', 'T1/S1/C2'], 'red big']);
		assert.deepStrictEqual([b.count('cases'), repair.steps[0].cases.filter(c => c.how === 'command').map(c => c.command)], [2, ['has a.js red', 'has a.js big', 'has t.js ok']], 'nobody writes a test for it');
		assert.deepStrictEqual(repair.steps[0].attempts.map(a => a.judgment!.decision), ['retry', 'continue'], 'it is not done while they fail');
		// the last round: every test of the three tasks once
		assert.deepStrictEqual(commands.slice(-4).sort(), ['has a.js big', 'has a.js red', 'has b.js red', 'has t.js ok']);
	});

	test('a test of an earlier task that a later one made out of date is corrected; only what the request still wants is repaired', async () => {
		const request = 'Write the names into a.txt. Sort them.';
		const run = async (look: (user: string) => object) => {
			const b = bench({}, {
				planner: () => planOf([{ title: 'Write the names', done_when: ['a.txt says ba'], changes: ['a.txt'] }, { title: 'Sort them', done_when: ['a.txt says ab'], changes: ['a.txt'] }]),
				cases: byLine, check: allGood, again: user => user.includes('DONE SINCE THEN') ? look(user) : { cases: [] }, accept: () => ({ requirements: [{ id: 'R1', state: 'met', missing: '' }], left_out: [] }),
				work: { T1: [act(write('a.txt', 'ba')), say('b and a')], T2: [act(write('a.txt', 'ab')), say('Sorted.')], T3: [act(write('a.txt', 'ab ba')), say('Both are there.')] }
			}, { request });
			const r = await b.run();
			return { b, r, looks: b.asked.filter(x => x.by === 'again' && x.text.includes('DONE SINCE THEN')), first: r.job.tasks[0].steps[0] };
		};
		const wrong = (command: string) => ({ cases: [{ id: 'C1', right: false, why: 'The names are sorted now', what: 'Both names are in a.txt', command }] });

		const outdated = await run(() => wrong('has a.txt a'));
		assert.deepStrictEqual([end(outdated.r), outdated.r.job.tasks.length, outdated.b.files.get('a.txt'), outdated.looks.length], ['done', 2, 'ab', 1]);
		assert.ok(/=== DONE SINCE THEN ===[^]*Sort them\n- a\.txt says ab/.test(outdated.looks[0].text), outdated.looks[0].text);
		assert.ok(!/It failed|What came out/.test(outdated.looks[0].text), 'it does not hear what came out');
		assert.deepStrictEqual(outdated.first.cases.filter(c => c.how === 'command').map(c => [c.command, c.out?.why, c.replaces]),
			[['has a.txt ba', 'It does not fit any more what was asked for: The names are sorted now', undefined], ['has a.txt a', undefined, 'T1/S1/C1']]);
		assert.deepStrictEqual(outdated.first.attempts[0].check.map(c => [c.id, c.got]).at(-1), ['T1/S1/C2', 'pass'], 'the corrected one has its result');

		const right = await run(() => ({ cases: [{ id: 'C1', right: true }] }));
		assert.deepStrictEqual([end(right.r), right.r.job.tasks[2]?.title, right.r.job.tasks[2]?.broke, right.b.files.get('a.txt')], ['done', 'Repair: a.txt says ba (has a.txt ba)', ['T1/S1/C1'], 'ab ba']);

		const both = await run(() => wrong('has a.txt ba!'));
		assert.deepStrictEqual([both.r.job.tasks[2]?.broke, both.looks.length], [['T1/S1/C2'], 1], 'its corrected form fails too: this one is to be repaired');
	});

	test('what the user only wants to be told is answered again once, after all the work, and then the final answer is read for it', async () => {
		const request = 'Make it red. Say which files you changed.';
		const told = () => planOf([
			{ title: 'Write a', for: ['R1'], done_when: ['a.txt says one'], changes: ['a.txt'] }, { title: 'Name the files', for: ['R2'], output: 'answer', done_when: ['the answer names every changed file'], changes: [] }
		], { requirements: [{ id: 'R1', title: 'It is red', quote: '', done_when: ['a.txt says one'] }, { id: 'R2', title: 'The changed files', quote: '', done_when: ['the answer names every changed file'] }] });
		const run = async (writer: readonly string[], missing = 'ANSWER: b.txt was changed too') => {
			const b = bench({}, {
				planner: told, cases: byLine, writer: (_u, n) => writer[Math.min(n, writer.length - 1)],
				check: user => {
					const text = /=== THE ANSWER ===([^]*)/.exec(user)?.[1];
					const good = allGood(user);
					return { ...good, results: good.results.map(x => text?.includes('Nothing special') ? { ...x, got: 'fail', why: 'No name is there' } : { ...x, evidence: text ? 'a.txt' : x.evidence }) };
				},
				accept: (_u, n) => ({ requirements: [{ id: 'R1', state: n ? 'met' : 'partly', missing: n ? '' : 'the second page', quote: n ? '' : 'Make it red' }, { id: 'R2', state: n ? 'not_met' : 'partly', missing, quote: 'Say which files you changed' }], left_out: [{ what: 'The final answer with the files', quote: 'Say which files you changed.' }] }),
				work: { T1: [act(write('a.txt', 'one')), say('a.txt is written.')], T2: [say('I changed a.txt.')], T3: [act(write('a.txt', 'one two')), say('Both are written.')], T4: [say('I changed a.txt and b.txt.')] }
			}, { request });
			return { b, r: await b.run() };
		};

		const { b, r } = await run(['a.txt and b.txt were changed.']);
		assert.deepStrictEqual([end(r), b.store.job.tasks.slice(2).map(t => [t.title, t.output, t.serves])],
			['done', [['Put right: Make it red', 'change', ['R1']], ['Answer again: The changed files', 'answer', ['R2']]]], b.story().slice(-12).join('\n'));
		assert.ok(/=== THE FINAL ANSWER ===\nNobody wrote it yet[^]* missing of R2 is/.test(b.readBy('accept')), b.readBy('accept'));
		assert.ok(b.readBy('accept', b.count('accept') - 1).includes('answered again by T4: only that counts'), 'the earlier answer does not contradict the newer one');
		const read = b.readBy('writer');
		assert.ok(/=== YOUR ANSWER ITSELF HAS TO SAY THIS ===\n- the answer names every changed file/.test(read) && !read.includes('=== NOT DONE ===') && !read.includes('I changed a.txt.'), read);
		assert.deepStrictEqual([r.job.requirements.map(q => q.state), r.finalText.includes('Not finished')], [['met', 'met'], false]);

		const second = await run(['Nothing special.', 'a.txt and b.txt were changed.']);
		assert.deepStrictEqual([end(second.r), second.b.count('writer'), second.r.finalText], ['done', 2, 'a.txt and b.txt were changed.'], 'it is sent back once');

		const never = await run(['Nothing special.']);
		assert.deepStrictEqual([end(never.r), never.b.count('writer'), never.r.job.requirements[1].state], ['no_progress', 2, 'partly']);
		assert.ok(/Not finished:[^]*the answer names every changed file/.test(never.r.finalText), never.r.finalText);

		// something in the files is missing: that is work, whatever kind of task the plan had for it
		const work = await run(['a.txt and b.txt were changed.'], 'the list of the files in a.txt');
		assert.deepStrictEqual(work.b.store.job.tasks.slice(2).map(t => t.output), ['change']);
	});

	test('a test that was changed is not put back: the request decides what the tests have to say', async () => {
		const b = bench({ 'a.test.js': 'old line', 'c.txt': 'old line' }, {
			planner: pages, cases: byLine, check: allGood, accept: (_u, n) => ({ ...both('met'), changed: n ? [] : [{ what: 'the test wants another word', was: '-old line' }] }),
			work: { ...pagesWork, T1: [act(write('a.txt', 'one'), write('a.test.js', 'new line')), say('a')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), r.job.tasks.length], ['done', 2]);
	});

	test('a fault that is put right is not put back as well', async () => {
		const what = 'the names stand in the order of the numbers';
		const look = (undo: string) => async () => {
			const b = bench({ 'a.txt': 'old line' }, {
				planner: pages, cases: byLine, check: allGood, accept: (_u, n) => n ? both('met') : { ...both('partly', what), changed: [{ what: undo, was: '-old line' }] },
				work: { ...pagesWork, T3: [act(write('a.txt', 'one x')), say('In the right order.')], T4: [act(write('a.txt', 'one old line')), say('It is there again.')] }
			});
			const r = await b.run();
			return [end(r), r.job.tasks.slice(2).map(t => t.title)];
		};
		assert.deepStrictEqual([await look('the names stand in the order of the numbers now')(), await look('nobody can print the page any more')()],
			[['done', ['Put right: Make it red']], ['done', ['Put right: Make it red', 'Put back: nobody can print the page any more']]]);
	});

	test('that nothing was run is only told where no command tried the work', async () => {
		const b = bench({}, {
			planner: pages, cases: user => /Expected:\n- b/.test(user) ? { cases: [{ covers: 'b.txt says two', what: 'Open b.txt', kind: 'new', how: 'look' }] } : byLine(user), check: () => ({ results: [{ id: 'C1', got: 'pass', why: 'It is so', evidence: 'write_file b.txt' }], false_claim: '', wrong_language: false }),
			accept: () => ({ requirements: ['R1', 'R2'].map(id => ({ id, state: 'met', missing: '', untested: `how ${id} looks` })), left_out: [] }), work: pagesWork
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), r.job.requirements.map(q => q.why)], ['done', [undefined, 'Not tried by running it: how R2 looks']]);
	});

	test('without restore points nobody knows what was changed: who reads the work gets the files as they are now', async () => {
		const run = async (over?: Partial<IJobHost>) => {
			const b = bench({ 'README.md': 'old' }, {
				planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Describe it', done_when: ['README.md says how to start it'], changes: ['README.md'] }]),
				cases: user => user.includes('README') && /Expected:\n- README/.test(user) ? { cases: [{ covers: 'README.md says how to start it', what: 'Open README.md', kind: 'new', how: 'look' }] } : byLine(user),
				check: user => ({ results: [{ id: 'C1', got: 'pass', why: 'It says it', evidence: user.includes('npm start') ? 'npm start' : 'I trust it' }], false_claim: '', wrong_language: false }), accept: () => ({ requirements: [{ id: 'R1', state: 'met', missing: '' }], left_out: [] }),
				work: { T1: [act(write('a.txt', 'red')), say('a')], T2: [act(write('notes.txt', 'n'), write('README.md', 'Start it: npm start')), say('It is described.')] }
			}, over);
			const r = await b.run();
			const looked = b.asked.find(x => x.by === 'check' && x.text.includes('Open README.md'))!.text;
			return { r, looked, accept: b.readBy('accept'), got: r.job.tasks[1].steps[0].attempts[0].check.find(c => c.id === 'T2/S1/C1')?.got };
		};
		const agentCentral = await run({ points: undefined });
		assert.deepStrictEqual([end(agentCentral.r), agentCentral.got], ['done', 'pass']);
		assert.ok(/=== FILE README\.md \(as it is now\) ===\nStart it: npm start[^]*=== FILE notes\.txt/.test(agentCentral.looked), agentCentral.looked);
		assert.ok(/What stood in these files before the work is not known[^]*=== FILE a\.txt \(as it is now\) ===\nred/.test(agentCentral.accept) && !agentCentral.accept.includes('no file was changed'), agentCentral.accept);
		const card = await run();
		assert.ok(!card.looked.includes('=== FILE') && card.looked.includes('=== WHAT IS CHANGED ==='), card.looked);
		assert.ok(!card.accept.includes('=== FILE'), card.accept);
	});

	test('several open points of one look are one task with a line for each, also the same one in other words', async () => {
		const request = 'Write both pages. Put a legend under the picture and a number on each page.';
		const legend = { what: 'the legend under the picture', quote: 'Put a legend under the picture' };
		const number = { what: 'each page lacks its number', quote: 'a number on each page' };
		const b = bench({}, {
			planner: pages, cases: byLine, check: allGood, accept: (_u, n) => n ? both('met') : { ...both('partly', 'no explanation stands below the image', 'Write both pages'), left_out: [legend, number] },
			work: { ...pagesWork, T3: [act(write('a.txt', 'one x')), say('All of it is there.')] }
		}, { request });
		const r = await b.run();
		assert.deepStrictEqual([end(r), r.job.tasks.length, r.job.tasks[2].doneWhen, r.job.tasks[2].serves[0]], ['done', 3, ['Write both pages', legend.quote, number.quote], 'R1']);
		assert.ok(r.job.tasks[2].why.endsWith(`The faults now (what is wrong, not what is wanted):\n- no explanation stands below the image\n- ${legend.what}\n- ${number.what}`), r.job.tasks[2].why);
	});

	test('a fault never stands where the wanted result is said; without the words that ask for it, it is asked for once more', async () => {
		const fault = 'the line also counts what was saved by buying ten';
		const b = bench({}, {
			planner: pages, cases: byLine, check: allGood, accept: (_u, n) => n < 2 ? both('partly', fault, n ? 'words nobody said' : '') : both('met'),
			work: { ...pagesWork, T3: [act(write('a.txt', 'one x')), say('It counts only the other ones.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.count('accept')], ['done', 3]);
		assert.ok(b.readBy('accept', 1).includes('R1 needs "quote"'), b.readBy('accept', 1));
		// (words that are not in the request are no words of the user)
		assert.deepStrictEqual([r.job.tasks[2].title, r.job.tasks[2].doneWhen], [`Put right: a.txt says one. All of it is there, also what was found wrong or missing: ${fault}`, [`a.txt says one. All of it is there, also what was found wrong or missing: ${fault}`]]);
	});

	test('a point that is still missing after its task stays open and is told, also one that belongs to no requirement', async () => {
		const request = 'Write both pages. Put a legend under the picture.';
		const left = { what: 'a legend under the picture', quote: 'Put a legend under the picture' };
		const b = bench({}, { planner: pages, cases: byLine, check: allGood, accept: () => ({ ...both('met'), left_out: [left] }), work: { ...pagesWork, T3: [act(write('a.txt', 'one x')), say('I looked: it is there.')] } }, { request });
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.store.job.tasks.length, r.job.requirements.some(q => q.state === 'partly')], ['no_progress', 3, true]);
		assert.ok(/Not finished:[^]*a legend under the picture/.test(r.finalText), r.finalText);
	});

	test('a round that finishes nothing changes no verdict to "met", and Stop during the final check leaves it open', async () => {
		const b = bench({}, {
			planner: pages, cases: byLine, check: allGood, judge: () => judged('abort', { causes: ['environment: no'], next: '' }),
			accept: (_u, n) => n ? { requirements: [{ id: 'R1', state: 'partly', missing: 'the legend under the picture', quote: 'Make it red' }, { id: 'R2', state: 'partly', missing: 'sorting of the numbers', quote: 'Make it red' }], left_out: [] } : both('partly', 'the legend under the picture'),
			work: { ...pagesWork, T3: [act(write('a.txt', 'one x')), say('There is a legend.')], T4: [blocked('impossible')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), r.job.requirements.map(q => q.state)], ['no_progress', ['partly', 'partly']]);

		const stopped: EngineBench = bench({}, { planner: pages, cases: byLine, accept: () => { stopped.stop.cancel(); return both('not_met', 'c.txt'); }, work: pagesWork });
		const s = await stopped.run();
		assert.deepStrictEqual([end(s), s.job.requirements.map(q => q.state)], ['cancelled', ['open', 'open']]);
	});

	test('what waits for the answer of the user is not done by somebody else meanwhile', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Choose the red', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Make b red', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
			cases: byLine, judge: () => judged('block', { causes: ['dependency: two reds'], question: 'Light red or dark red?' }),
			accept: () => ({ requirements: [{ id: 'R1', state: 'partly', missing: 'The first file with its colour does not exist yet', quote: 'Make it red' }], left_out: [] }),
			work: { T1: [blocked('user', 'Which red?')], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([b.store.job.tasks.map(t => t.state), b.files.has('a.txt'), r.open], [['blocked', 'completed'], false, ['"Choose the red" waits for your answer: Light red or dark red?']]);
	});

	for (const when of ['accept', 'writer'] as const) {
		test(`an answer of the user that comes while the ${when === 'accept' ? 'final check' : 'final text'} is made is used at once`, async () => {
			const answer = (at: string) => at === when && b.store.job.questions[0].answer === undefined && b.store.add({ e: 'reply', id: 'Q1', reply: 'Dark red' });
			const b: EngineBench = bench({}, {
				planner: () => planOf([{ title: 'Choose the red', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Make b red', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
				cases: byLine, judge: () => judged('block', { causes: ['dependency: two reds'], question: 'Light red or dark red?' }),
				accept: () => { answer('accept'); return { requirements: [{ id: 'R1', state: 'met', missing: '' }], left_out: [] }; }, writer: () => { answer('writer'); return 'Both are red.'; },
				work: { T1: [blocked('user', 'Which red?'), act(write('a.txt', 'dark red')), say('a.txt is dark red.')], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }
			});
			const r = await b.run();
			assert.deepStrictEqual([end(r), b.files.get('a.txt'), r.open], ['done', 'dark red', []]);
		});
	}

	test('Stop while a task waits for the user: after Continue without an answer it waits again, and its question is open', async () => {
		const script = (b: () => EngineBench): IScript => ({
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Write b', done_when: ['b.txt says red'], changes: ['b.txt'] }]),
			cases: byLine, judge: () => judged('block', { causes: ['dependency: which red'], question: 'Which red?' }),
			work: { T1: [blocked('user', 'Which red?')], T2: [() => { b().stop.cancel(); return say('b'); }] }
		});
		const first: EngineBench = bench({}, script(() => first));
		await first.run();
		const second: EngineBench = again(first, { ...script(() => second), work: { T2: [act(write('b.txt', 'red')), say('b.txt is red.')] } });
		const r = await second.run();
		assert.deepStrictEqual([first.store.job.tasks.map(t => t.state), r.job.tasks.map(t => t.state), r.job.questions.map(q => q.answer)], [['cancelled', 'cancelled'], ['blocked', 'completed'], [undefined]]);
	});

	test('a change that was put back does not come in again for a failure it has nothing to do with, and a repair that failed is not ordered again', async () => {
		const b = bench({ 'c.txt': 'port 80' }, {
			planner: pages, cases: user => /port/.test(/Expected:[^=]*/.exec(user)?.[0] ?? '') ? { cases: [proof('This is again as it was', 'has c.txt 80')] } : byLine(user),
			accept: (_u, n) => ({ ...both('met'), changed: n ? [] : [{ what: 'the port in c.txt is another one', was: 'port 80', file: 'c.txt' }] }),
			judge: () => judged('abort', { causes: ['environment: no'], next: '' }), check: allGood,
			work: {
				T1: [act(write('a.txt', 'one')), say('a')], T2: [act(write('b.txt', 'two'), write('c.txt', 'port 90'), write('a.txt', '')), say('b')],
				T3: [blocked('impossible')], T4: [act(write('c.txt', 'port 80')), say('The port is 80 again.')]
			}
		});
		const r = await b.run();
		assert.deepStrictEqual([b.files.get('c.txt'), b.store.job.tasks.map(t => `${t.title}: ${t.state}`).slice(2), r.job.requirements.map(q => q.state)],
			['port 80', ['Repair: a.txt says one (has a.txt one): failed', 'Put back: the port in c.txt is another one: completed'], ['partly', 'met']]);
	});

	// ----- tests and proof -----

	test('nothing is changed after everything was accepted: a changing call is refused then', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }]), cases: byLine,
			work: { T1: [plan(step('Red', [1]), step('Big', [2])), act(write('a.txt', 'red')), say('red'), act(write('a.txt', 'red big')), say('big'), act(write('a.txt', 'tidied up')), said => { assert.ok(said.includes('Not run'), said); return say('a.txt is red and big.'); }] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.files.get('a.txt'), r.finalText], ['done', 'red big', 'a.txt is red and big.']);
	});

	test('the Judge corrects one line of Expected: the lines it did not write again stay, with their failed tests', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Paint it', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'] }]),
			cases: (user, n) => n ? { cases: [proof('a.txt names the colour crimson', 'has a.txt crimson')] } : byLine(user),
			judge: () => judged('revise', { wrong_cases: [{ id: 'C1', why: 'It is crimson', quote: 'crimson' }], expected: ['a.txt names the colour crimson'] }),
			work: { T1: [act(write('a.txt', 'crimson')), say('It is crimson.'), said => { assert.ok(said.includes('a.txt says big'), said); return act(write('a.txt', 'crimson, big')); }, say('It is crimson and big.')] }
		}, { request: 'Paint a.txt crimson and make it big' });
		const r = await b.run();
		const s = b.store.job.tasks[0].steps[0];
		assert.deepStrictEqual([end(r), s.expected, s.cases.filter(c => c.out).map(c => c.covers)], ['done', ['a.txt names the colour crimson', 'a.txt says big'], ['a.txt says red']]);
	});

	test('a test of an earlier step that the last step breaks: its corrected form is really looked at', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }]),
			cases: (user, n) => n > 1 ? { cases: [{ covers: 'a.txt says red', what: 'a.txt says red', kind: 'new', how: 'look', replaces: 'C1' }] } : byLine(user),
			check: user => ({ ...allGood(user), results: [...user.matchAll(/^(\S+): a\.txt says red/gm)].map(m => ({ id: m[1], got: 'fail', why: 'It says only big', evidence: 'big' })) }),
			judge: (_u, n) => n ? judged('retry', { next: 'Write both words' }) : judged('revise', { wrong_cases: [{ id: 'S1/C1', why: 'It is not to be read like that', quote: 'Make it red' }] }),
			work: { T1: [plan(step('Red', [1]), step('Big', [2])), act(write('a.txt', 'red')), say('red'), act(write('a.txt', 'big')), say('big'), say('It is right.'), say('It is right.'), say('It is right.'), say('It is right.')] }
		});
		await b.run().catch(() => undefined);
		assert.ok(b.story('got').some(l => /^got T1\/S1\/C\d+ fail$/.test(l)), b.story('got').join('\n'));
		assert.ok(b.count('judge') > 1, 'the Judge hears of it');
	});

	test('work that breaks: neither a command it builds wrongly nor its own syntax error makes the test a broken one', async () => {
		const shell = '/bin/sh: -c: line 0: syntax error near unexpected token `(\'';
		for (const output of [shell, 'a.txt:1\nreturn a + b }\nSyntaxError: Unexpected token \'}\'']) {
			const b: EngineBench = bench({ 'a.txt': 'old' }, {
				cases: () => ({ cases: [proof('a.txt says red', 'node a.txt')] }), judge: () => judged('revise', { causes: ['verifier: it cannot run'], wrong_cases: [{ id: 'C1', why: 'It cannot run', quote: '' }] }),
				work: { T1: [act(write('a.txt', 'broken')), say('It is done.'), said => { assert.ok(said.includes(output.split('\n')[0]), said); return act(write('a.txt', 'red')); }, say('It is red.')] }
			}, { runCheck: async () => b.files.get('a.txt') === 'red' ? { exitCode: 0, output: 'ok', changed: [], ms: 1 } : { exitCode: 1, output: b.files.get('a.txt') === 'old' ? 'not red' : output, changed: [], ms: 1 } });
			const r = await b.run();
			assert.deepStrictEqual([end(r), b.story('case_out'), b.files.get('a.txt')], ['done', [], 'red']);
		}
	});

	test('work that makes its only test hang is not accepted because nothing else speaks against it', async () => {
		const b: EngineBench = bench({ 'a.txt': 'blue' }, {
			judge: () => judged('retry', { next: 'It never ends: leave the loop' }), work: { T1: [act(write('a.txt', 'loop')), say('It is red now.'), act(write('a.txt', 'red')), say('It is red now.')] }
		}, { runCheck: async () => b.files.get('a.txt') === 'loop' ? { exitCode: -1, output: '', timedOut: true, changed: [], ms: 120_000 } : { exitCode: b.files.get('a.txt') === 'red' ? 0 : 1, output: 'x', changed: [], ms: 1 } });
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.story('judge')], ['done', ['judge: retry, none', 'rule: continue, progress']]);
	});

	test('two tasks at once: a test that is tried while the other one is just writing is tried once more', async () => {
		const b: EngineBench = bench({ 'b.txt': 'whole old', 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Write a', done_when: ['a.txt says red'], changes: ['sub'] }, { title: 'Write b', done_when: ['b.txt says new'], changes: ['b.txt'] }]),
			cases: user => user.includes('- a.txt says red') ? { cases: [proof('a.txt says red', 'has a.txt red'), proof('', 'has b.txt whole', { kind: 'still' })] } : byLine(user),
			work: { T1: [act(read('a.txt')), act(read('a.txt')), act(read('a.txt')), act(write('a.txt', 'red')), say('a')], T2: [act(write('b.txt', 'whole new')), say('b')] }
		}, {
			options: { maxWorkers: 2, verifyAnswersByReading: false },
			worker: () => ({
				invokeTool: async call => {
					if (call.name === 'write_file' && call.args.path === 'b.txt') {
						b.files.set('b.txt', 'half');
						await new Promise(done => setTimeout(done, 80));
					}
					return b.invoke(call);
				},
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.store.job.tasks[0].steps[0].cases.map(c => [c.command, c.before?.got, !!c.out])], ['done', [['has a.txt red', 'fail', false], ['has b.txt whole', 'pass', false]]]);
	});

	test('the limit is reached before the check: nothing is accepted unchecked, Continue checks it', async () => {
		const script = (work: readonly WorkTurn[]): IScript => ({
			cases: () => ({ cases: 'none' }), judge: () => judged('retry'), check: user => ({ results: [{ id: 'C1', got: user.includes('+red') ? 'pass' : 'fail', why: 'I read it', evidence: user.includes('+red') ? 'red' : 'green' }], false_claim: '', wrong_language: false }), work: { T1: work }
		});
		const a = bench({ 'a.txt': 'blue' }, script([act(write('a.txt', 'green')), say('It is red now.')]), { limits: { maxSteps: Infinity, maxTotalTokens: 540 } });
		const r1 = await a.run();
		assert.deepStrictEqual([end(r1), a.count('check'), a.story('judge'), a.store.job.tasks[0].state], ['token_budget', 0, [], 'cancelled']);
		const c = again(a, script([say('It is red now.'), act(write('a.txt', 'red')), say('It is red now.')]));
		const r2 = await c.run();
		assert.deepStrictEqual([end(r2), c.count('check') > 0, c.files.get('a.txt')], ['done', true, 'red']);
	});

	// ----- what the answer may say -----

	test('the answer never carries on what was refuted: it is marked, also when only a file in the sentence was changed', async () => {
		const claim = 'I also sent the mail to Anna.txt.';
		const b = bench({}, { planner: pages, cases: byLine, writer: () => `Both pages are written. ${claim}`, check: () => ({ results: [], false_claim: claim, wrong_language: false }), work: pagesWork });
		const r = await b.run();
		assert.deepStrictEqual([b.count('writer'), b.count('check')], [2, 2]);
		assert.ok(/the check of the answer did not agree: .*I also sent the mail/.test(r.finalText), r.finalText);

		const facts = { succeeded: 1, ran: 0, failed: 0, changedNames: ['a.txt'], failedNames: [] };
		const state = (text: string) => claimState(text, text, facts);
		assert.deepStrictEqual([state('I ran the tests of a.txt and all of them pass.'), state('I changed a.txt.')], ['unsure', undefined]);
	});

	test('a task that did not pass: what it said of itself stands below, as what was said, never as the answer', async () => {
		const b = bench({ 'a.txt': 'blue' }, { judge: (_u, n) => n ? judged('block', { causes: ['environment: x'], why: 'It cannot be reached', next: '' }) : judged('retry'), work: { T1: Array.from({ length: 8 }, (_x, i) => i % 2 ? say('Done: a.txt is red, and I tested it.') : act(write('a.txt', `green ${i}`))) } });
		const r = await b.run();
		assert.strictEqual(end(r), 'no_progress');
		assert.ok(/^Not finished:\n[^]*What the AI said last \(the checks did not confirm it\):\nDone: a\.txt is red/.test(r.finalText), r.finalText);
	});

	test('files that were put back are not told as changed', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			judge: () => judged('replan', { next: 'Write the word itself', keep: false }),
			work: { T1: [act(write('helper.txt', 'x'), write('a.txt', 'green')), say('Done.'), act(write('a.txt', 'red')), say('It is red now.')] }
		});
		await b.run();
		assert.deepStrictEqual([b.files.has('helper.txt'), b.store.job.tasks[0].files], [false, [{ path: 'a.txt', change: 'changed' }]]);
	});

	// ----- the decisions of the Judge -----

	test('the Judge finds a complaint of the free check wrong: it does not come back with the same words', async () => {
		const complaint = 'z.txt is named, but there is no such file';
		const b = bench({ 'a.txt': 'blue' }, {
			judge: () => judged('revise', { causes: ['verifier: it is only an example'], wrong_cases: [{ id: 'C2', why: 'It is only an example', quote: 'Make it red' }] }), work: { T1: [act(write('a.txt', 'red')), say('It is red as in z.txt.')] }
		}, { worker: () => ({ invokeTool: async call => b.invoke(call), checkText: async () => complaint, onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { } }) });
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.count('judge'), r.finalText], ['done', 1, 'It is red as in z.txt.']);
	});

	test('the check that nothing false is named says what it looked at; when it found something, only that', async () => {
		let n = 0;
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { judge: () => judged('retry'), work: { T1: [act(write('a.txt', 'red')), say('It is red as in z.txt.'), say('It is red.')] } }, { worker: () => ({ invokeTool: async call => b.invoke(call), checkText: async text => { n++; return text.includes('z.txt') ? 'z.txt is not there' : undefined; }, textChecked: () => `${n}. look: 3 names`, onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { } }) });
		const step = (await b.run()).job.tasks[0].steps[0];
		const auto = step.cases.find(c => c.how === 'auto')!.id;
		assert.deepStrictEqual(step.attempts.map(a => a.check.filter(r => r.id === auto).map(r => [r.got, r.evidence])), [[['fail', undefined]], [['pass', '2. look: 3 names']]]);
	});

	test('the output of a failed test is kept without the lines of Node\'s own code, so all that failed is seen', async () => {
		const frames = Array.from({ length: 30 }, (_, i) => `    at Test.run (node:internal/test_runner/test:${900 + i}:25)\n    at async startSubtest (node:internal/test_runner/harness:${i}:3)`).join('\n');
		const output = `not ok 1 - the total\n    at total (/w/shop/total.js:7:3)\n${frames}\nnot ok 2 - the mail\n    at mail (/w/shop/mail.js:3:9)\n${frames}\n`;
		const b: EngineBench = bench({ 'a.txt': 'blue' }, { judge: () => judged('retry'), work: { T1: [act(write('a.txt', 'green')), say('It is red.'), act(write('a.txt', 'red')), say('It is red now.')] } }, {
			runCheck: async () => b.files.get('a.txt') === 'red' ? { exitCode: 0, output: 'ok', changed: [], ms: 1 } : { exitCode: 1, output, changed: [], ms: 1 }
		});
		await b.run();
		const evidence = b.store.job.tasks[0].steps[0].attempts[0].check[0].evidence!;
		assert.strictEqual(evidence, 'not ok 1 - the total\n    at total (/w/shop/total.js:7:3)\nnot ok 2 - the mail\n    at mail (/w/shop/mail.js:3:9)');
	});

	test('the second round of a task that was set aside reads why, also when later steps of its plan never began', async () => {
		const b = bench({ 'a.txt': 'blue' }, {
			planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }]), cases: byLine,
			judge: () => judged('block', { causes: ['environment: closed'], why: 'The paint shop is closed', next: 'Mix the paint yourself' }),
			work: { T1: [plan(step('Red', [1]), step('Big', [2])), blocked('environment', 'paint'), (_said, first) => { assert.ok(first.includes('The paint shop is closed') && first.includes('Mix the paint yourself'), first); return plan(step('Mix the paint, then red and big', [1, 2])); }, act(write('a.txt', 'red big')), say('It is red and big.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.files.get('a.txt')], ['done', 'red big']);
	});

	test('an answer only a doubt speaks against is given with the doubt, also when the Judge sets it aside', async () => {
		const b = bench({}, {
			planner: () => planOf([{ title: 'Say why', done_when: ['The reason is named'], output: 'answer', changes: [] }]),
			check: () => ({ results: [{ id: 'C1', got: 'fail', why: 'I am not sure', evidence: '' }], false_claim: '', wrong_language: false }),
			judge: () => judged('block', { causes: ['environment: x'], why: 'It cannot be proven', next: '' }), work: { T1: [say('Because of the wind.'), say('Because of the wind.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.store.job.tasks[0].state], ['done', 'completed']);
		assert.ok(/^Because of the wind\.\n\nPlease look at this yourself[^]*I am not sure/.test(r.finalText), r.finalText);
	});

	// ----- an end for everything -----

	test('nothing goes on for ever: empty replies, and a worker that never reports although all its tests pass', async () => {
		let turns = 0;
		const empty: EngineBench = bench({ 'a.txt': 'blue' }, { judge: () => judged('retry'), work: { T1: Array.from({ length: 400 }, () => () => { turns++; return say(''); }) } });
		assert.deepStrictEqual([end(await empty.run()), turns < 30], ['no_progress', true]);

		turns = 0;
		const busy = bench({ 'a.txt': 'blue' }, { work: { T1: Array.from({ length: 400 }, () => () => act(write('a.txt', `red ${++turns}`))) } });
		const r = await busy.run();
		assert.deepStrictEqual([end(r), turns < 120, r.finalText], ['done', true, 'It is done and all its tests passed. The AI gave no report of its own. Files: a.txt']);
	});

	test('a result is corrected once, however often the Judge names the newest correction', async () => {
		let n = 0;
		const b: EngineBench = bench({}, {
			planner: () => planOf([{ title: 'Write the names', done_when: ['a.txt says red'], gives: ['the names'], changes: ['a.txt'] }, { title: 'Write the tickets', done_when: ['b.txt says red'], changes: ['b.txt'], needs: [{ task: 'T1', what: 'the names' }] }]),
			cases: byLine, check: allGood, judge: () => { n++; return judged('block', { causes: ['dependency: no seats'], next: `${b.store.job.tasks.filter(t => t.id !== 'T2').at(-1)!.id} must write the seats` }); },
			work: { T1: [act(write('a.txt', 'red')), say('a.txt is red.')], T2: Array.from({ length: 40 }, () => blocked('dependency', 'the seats')), T3: [act(write('a.txt', 'red, seats')), say('a.txt has seats.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([end(r), b.store.job.tasks.length, n < 5], ['no_progress', 3, true]);
	});

	test('the last allowed turn finishes everything: that is "done", not "stopped at the limit"', async () => {
		const b = bench({ 'a.txt': 'blue' }, { work: { T1: [act(read('a.txt')), act(write('a.txt', 'red')), say('It is red now.')] } }, { limits: { maxSteps: 3 } });
		assert.deepStrictEqual([end(await b.run()), b.store.job.end?.state], ['done', 'done']);
	});

	// ----- Stop, Continue, a server that is away -----

	test('Continue knows that a way was given up', async () => {
		const script = (work: readonly WorkTurn[]): IScript => ({ planner: oneLine('a.txt says red', { size: 'large' }), judge: () => judged('replan', { next: 'Write the file anew', why: 'Painting over does not work', keep: false }), work: { T1: work } });
		const a: EngineBench = bench({ 'a.txt': 'white' }, script([plan(step('Paint over', [1])), act(write('a.txt', 'green')), say('It is painted.'), () => { a.stop.cancel(); return act(read('a.txt')); }]));
		await a.run();
		const c = again(a, script([(_said, first) => { assert.ok(/Do not go the same way again[^]*Painting over does not work[^]*The new way: Write the file anew/.test(first), first); return plan(step('Write it anew', [1])); }, act(write('a.txt', 'red')), say('It is red.')]));
		const r = await c.run();
		assert.deepStrictEqual([end(r), c.store.job.tasks[0].plans.length, c.files.get('a.txt')], ['done', 2, 'red']);
	});

	test('Continue after everything was accepted: only the end is missing, nothing is planned or done again', async () => {
		const script = (work: readonly WorkTurn[]): IScript => ({ planner: () => planOf([{ title: 'Paint', done_when: ['a.txt says red', 'a.txt says big'], changes: ['a.txt'], size: 'large' }]), cases: byLine, work: { T1: work } });
		const a: EngineBench = bench({ 'a.txt': 'blue' }, script([plan(step('Red', [1]), step('Big', [2])), act(write('a.txt', 'red')), say('red'), act(write('a.txt', 'red big')), say('big'), () => { a.stop.cancel(); return say('It is red and big.'); }]));
		await a.run();
		const c = again(a, script([(_said, first) => { assert.ok(first.includes('EVERYTHING IS ACCEPTED'), first); return say('It is red and big.'); }]));
		const r = await c.run();
		assert.deepStrictEqual([end(r), r.finalText, c.store.job.tasks[0].plans.length, c.count('T1')], ['done', 'It is red and big.', 1, 1]);
	});

	test('Stop while the tests are tried before the work: Continue tries them first, so an old failure is not blamed on the work', async () => {
		const over: Partial<IJobHost> = { testsOf: async () => ({ files: [], commands: ['has t.js ok'] }) };
		const a: EngineBench = bench({ 'a.js': 'blue', 't.js': 'bad' }, { planner: oneLine('a.js says red', { changes: ['a.js'] }), cases: byLine, work: { T1: [act(write('a.js', 'red'))] } }, { ...over, runCheck: async () => { a.stop.cancel(); return { exitCode: 1, output: '', changed: [], ms: 1 }; } });
		await a.run();
		const c = again(a, { cases: byLine, work: { T1: [act(write('a.js', 'red')), say('It is red.')] } }, over);
		const r = await c.run();
		assert.deepStrictEqual([end(r), c.count('judge'), c.story('case_before'), c.story('case_out')], ['done', 0, ['before T1/S1/C1 fail', 'before T1/S1/C2 fail'], ['out T1/S1/C2']]);
	});

	test('a server that does not answer is no answer: no plan and no condition is made up, Continue asks again', async () => {
		const script = (): IScript => ({
			planner: () => planOf([{ title: 'Look whether a is empty', output: 'answer', changes: [], done_when: ['It says whether a.txt is empty'], gives: ['whether it is empty'] }, { title: 'Overwrite a', done_when: ['a.txt says red'], changes: ['a.txt'], needs: [{ task: 'T1', what: 'whether it is empty', if: 'a.txt is empty' }] }]),
			cases: byLine, condition: () => ({ holds: false, why: 'It is not empty' }), work: { T1: [act(read('a.txt')), say('a.txt is not empty.')] }
		});
		for (const away of ['every request', 'the condition']) {
			const b = bench({ 'a.txt': 'precious' }, script(), { transport: { request: async o => { if (away === 'every request' || String(o.data).includes('holds')) { throw new Error('connect ECONNREFUSED 127.0.0.1:18765'); } return b.server.request(o, CancellationToken.None); } } });
			const r1 = await b.run();
			assert.deepStrictEqual([r1.stopReason, r1.error?.includes('ECONNREFUSED'), b.store.job.tasks.length, b.files.get('a.txt')], ['error', true, away === 'every request' ? 0 : 2, 'precious']);
			const c = again(b, { ...script(), work: away === 'every request' ? script().work : {} });
			const r2 = await c.run();
			assert.deepStrictEqual([end(r2), c.store.job.tasks.map(t => t.state), c.files.get('a.txt')], ['done', ['completed', 'cancelled'], 'precious']);
		}
	});
});
