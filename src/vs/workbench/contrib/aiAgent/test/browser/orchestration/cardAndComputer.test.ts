/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { URI } from '../../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../../customModules/common/anyagentAccountData.js';
import { forgetPrograms } from '../../../browser/orchestration/cardJob.js';
import { savedJobOfRun } from '../../../browser/orchestration/savedJob.js';
import { IAiAgentProgress } from '../../../common/aiAgentProgress.js';
import { formatAiAgentStep } from '../../../common/aiAgentOutput.js';
import { limitsOfToolCalls } from '../../../common/aiRunLimit.js';
import { jsonReply, ScriptedReply } from '../fakeLlmTransport.js';
import { act, Card, cases, command, Computer, decide, edit, ICardWorld, IHeld, pictureOf, plan, read, rewrite, say, taskOf, write } from './cardOnComputer.js';

suite('AI-07 the card and the computer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => {
		forgetPrograms();
		resetCurrentAnyAgentAccountForTests();
	});

	const computer = async (files: Readonly<Record<string, string | VSBuffer>> = { 'a.txt': 'green', 'b.txt': 'green' }, git = true) => {
		const on = store.add(new Computer());
		if (!git) {
			on.commit = undefined;
		}
		await on.begin(files);
		return on;
	};
	/** Two tasks at the same time: T1 is about a.txt, T2 about b.txt. */
	const two = (a: string, b: string) => ({
		planner: () => plan({ title: 'Do the first thing', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Do the second thing', done_when: ['b.txt says blue'], changes: ['b.txt'] }),
		cases: (read: string) => read.includes('- a.txt says red') ? cases(['a.txt says red', a]) : cases(['b.txt says blue', b])
	});

	const READY = ['done', 'red', 'it', 'blue'];
	const stateOf = async (on: Computer, stopReason: string) => [stopReason, await on.text('a.txt'), await on.text('made.txt'), await on.text('b.txt')];

	for (const background of [false, true]) {
		test(`a test of one task ends while a command of another one ${background ? 'works in the background' : 'still runs'}: what the command wrote stays`, async () => {
			const on = await computer();
			const card = store.add(new Card(on));
			const wrote = new DeferredPromise<void>();
			const building = on.hold('building');
			const line = 'put a.txt red && put made.txt it && hold building';
			const r = await card.run({
				goal: 'Do two things.', roles: two('has a.txt red && has made.txt it', 'hold testing && has b.txt blue'),
				work: {
					T1: [async () => { await wrote.p; return act(command(line, { background })); }, ...(background ? [act(['anyagent_run_command', { background_id: 'bg1', wait_sec: 10 }])] : []), say('It is built.')],
					T2: [act(...rewrite('b.txt', 'blue')), async () => {
						// (its test begins before the command writes, and ends while it runs)
						const testing = on.hold('testing');
						void testing.there.p.then(async () => {
							void wrote.complete();
							await building.there.p;
							void testing.goOn.complete();
							await timeout(50);
							void building.goOn.complete();
						});
						return say('It is blue.');
					}]
				}
			});
			assert.deepStrictEqual([await stateOf(on, r.stopReason), card.results()], [READY, ['T2/S1 T2/S1/C1 pass', 'T1/S1 T1/S1/C1 pass']]);
			assert.deepStrictEqual(r.changes?.map(c => c.effect ?? c.title), ['b.txt', 'changed a.txt, made.txt']);
		});
	}

	test('two commands at the same time: taking back the work of one task leaves what the other one made', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const begun = new DeferredPromise<void>();
		const building = on.hold('building');
		const second = on.hold('second');
		void second.there.p.then(async () => {
			await building.there.p;
			void second.goOn.complete();
			await timeout(50);
			void building.goOn.complete();
		});
		const r = await card.run({
			goal: 'Do two things.', roles: { ...two('has a.txt red && has made.txt it', 'has b.txt blue'), judge: () => decide('retry', { keep: false }) },
			work: {
				T1: [act(...rewrite('a.txt', 'gray')), async () => { void begun.complete(); await second.there.p; return act(command('put a.txt red && put made.txt it && hold building')); }, say('It is built.')],
				T2: [act(write('c.txt', 'mine')), async () => { await begun.p; return act(command('hold second && put b.txt gray')); }, say('It is blue.'), act(read('b.txt')), act(...rewrite('b.txt', 'blue')), say('Now it is blue.')]
			}
		});
		assert.deepStrictEqual([await stateOf(on, r.stopReason), card.results()], [READY, ['T2/S1 T2/S1/C1 fail: Exit code 1', 'T1/S1 T1/S1/C1 pass', 'T2/S1 T2/S1/C1 pass']]);
	});

	test('a file a task writes while the test of another one runs is only its own: it can be taken back', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const wrote = new DeferredPromise<void>();
		const testing = new DeferredPromise<IHeld>();
		const back: (string | undefined)[] = [];
		const r = await card.run({
			goal: 'Do two things.', roles: { ...two('has a.txt red', 'hold testing && has b.txt blue'), judge: () => decide('retry', { keep: false }) },
			work: {
				T1: [act(write('c.txt', 'mine')), async () => { void wrote.complete(); await testing.p; return act(...rewrite('a.txt', 'gray')); }, async () => { void (await testing.p).goOn.complete(); return say('It is red.'); },
				async () => { back.push(await on.text('a.txt'), await on.text('c.txt')); return act(...rewrite('a.txt', 'red')); }, say('Now it is red.')],
				T2: [act(...rewrite('b.txt', 'blue')), async () => {
					await wrote.p;
					const held = on.hold('testing');
					void held.there.p.then(() => testing.complete(held));
					return say('It is blue.');
				}]
			}
		});
		assert.deepStrictEqual([await stateOf(on, r.stopReason), back, card.results()], [['done', 'red', undefined, 'blue'], ['green', undefined], ['T2/S1 T2/S1/C1 pass', 'T1/S1 T1/S1/C1 fail: Exit code 1', 'T1/S1 T1/S1/C1 pass']]);
	});

	for (const what of ['test', 'command']) {
		test(`the user saves files while a ${what} runs: they stay as he left them`, async () => {
			const on = await computer();
			const card = store.add(new Card(on));
			const busy = on.hold('busy');
			void busy.there.p.then(async () => {
				await on.put('b.txt', 'mine');
				await on.put('made.txt', 'mine too');
				void busy.goOn.complete();
			});
			const byTest = what === 'test';
			const r = await card.run({
				roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', `${byTest ? 'hold busy && ' : ''}has a.txt red`]), judge: () => decide('retry', { keep: false }) },
				work: { T1: [act(...byTest ? rewrite('a.txt', 'red') : [command('hold busy && put a.txt gray && put c.txt x')]), say('It is red.'), act(...rewrite('a.txt', 'red')), say('It is red.')] }
			});
			assert.deepStrictEqual([await stateOf(on, r.stopReason), await on.text('c.txt'), card.results()[0]], [['done', 'red', 'mine too', 'mine'], undefined, `T1/S1 T1/S1/C1 ${byTest ? 'pass' : 'fail: Exit code 1'}`]);
		});
	}

	for (const puts of ['back', 'nothing back']) {
		test(`a try-out of the work writes into real data: the worker hears of it before anything is tested, and puts ${puts}`, async () => {
			const on = await computer({ 'a.txt': 'green', 'books.json': '[1, 2, 3]' });
			const card = store.add(new Card(on));
			const trying = on.hold('trying');
			void trying.there.p.then(async () => {
				await on.put('books.json', '[1, 2, "borrowed"]', on.disk);
				void trying.goOn.complete();
			});
			const isBack = puts === 'back';
			const judged: string[] = [];
			const r = await card.run({
				roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']), judge: read => { judged.push(read); return decide('retry'); } },
				work: { T1: [act(...rewrite('a.txt', 'blue')), act(command('hold trying')), say('It is red.'), ...(isBack ? [act(...rewrite('books.json', '[1, 2, 3]')), say('It is red.')] : [say('I leave it.')]), act(...rewrite('a.txt', 'red')), say('It is red now.')] }
			});
			assert.match(card.readBy('T1', 3), /^Not taken yet\.[^]*\/p\/books\.json was there before, and you did not write it: it changed while this ran: hold trying\n[^]*Then give your report again\./);
			assert.deepStrictEqual([r.stopReason, await on.text('a.txt'), await on.text('books.json'), card.results().filter(x => x.includes('/C1 '))], ['done', 'red', isBack ? '[1, 2, 3]' : '[1, 2, "borrowed"]', ['T1/S1 T1/S1/C1 fail: Exit code 1', 'T1/S1 T1/S1/C1 pass']]);
			assert.deepStrictEqual([judged.length, /=== CHANGED MEANWHILE, NOBODY KNOWS BY WHOM ===[^]*- while this ran: hold trying\n {2}\/p\/books\.json\n/.test(judged[0])], [1, !isBack]);
			assert.deepStrictEqual(card.now().job!.job.notes.map(n => n.text).filter(n => n.includes('books.json')), isBack ? [] : ['/p/books.json changed while a command ran that does not name it (hold trying). That command may have written it, or somebody else did: AI Agent left it as it is. Look whether you want that.']);
		});
	}

	for (const named of [true, false]) {
		test(`a command of one task ends while one of another task still runs, and a file changed that ${named ? 'only the other one' : 'neither'} names: the worker is not sent after it, the user is told`, async () => {
			const on = await computer({ 'a.txt': 'green', 'b.txt': 'green', 'prices.csv': 'apple,1' });
			const card = store.add(new Card(on));
			const [trying, building] = [on.hold('trying'), on.hold('building')];
			void Promise.all([trying.there.p, building.there.p]).then(async () => {
				if (!named) {
					await on.put('prices.csv', 'apple,2', on.disk);
				}
				void trying.goOn.complete();
				await timeout(100);
				void building.goOn.complete();
			});
			const judged: string[] = [];
			const r = await card.run({
				goal: 'Do two things.', roles: { ...two('has a.txt red', `has b.txt blue${named ? ' && has prices.csv apple,2' : ''}`), judge: read => { judged.push(read); return decide('retry'); } },
				work: {
					T1: [act(...rewrite('a.txt', 'red')), act(command('hold trying')), say('It is red.')],
					T2: [act(...rewrite('b.txt', 'blue')), act(command(named ? 'put prices.csv apple,2 && hold building' : 'hold building')), say('It is blue.')]
				}
			});
			assert.deepStrictEqual([await stateOf(on, r.stopReason), await on.text('prices.csv'), judged], [['done', 'red', undefined, 'blue'], 'apple,2', []]);
			assert.deepStrictEqual(card.now().job!.job.notes.map(n => n.text).filter(n => n.includes('prices.csv')), ['/p/prices.csv changed while a command ran that does not name it (hold trying). That command may have written it, or somebody else did: AI Agent left it as it is. Look whether you want that.']);
		});
	}

	test('two cards in the same folder: what a command of one writes while a test of the other runs stays', async () => {
		const on = await computer();
		const cards = [store.add(new Card(on)), store.add(new Card(on))];
		const [testing, building] = [on.hold('testing'), on.hold('building')];
		const job = (file: string, word: string, test: string, first: ICardWorld['work'][string][number]): ICardWorld => ({
			roles: { planner: () => plan({ title: 'Do it', done_when: [`${file} says ${word}`], changes: [file] }), cases: () => cases([`${file} says ${word}`, `${test}has ${file} ${word}`]) }, work: { T1: [first, say('It is done.')] }
		});
		void building.there.p.then(() => testing.goOn.complete());
		const ended = await Promise.all([
			cards[0].run(job('a.txt', 'red', 'hold testing && ', act(...rewrite('a.txt', 'red')))).finally(() => building.goOn.complete()),
			cards[1].run(job('b.txt', 'blue', '', async () => { await testing.there.p; return act(command('put b.txt blue && put made.txt it && hold building')); }))
		]);
		assert.deepStrictEqual([ended[1].stopReason, await stateOf(on, ended[0].stopReason)], ['done', READY]);
	});

	// ----- what the programs of the run may change -----

	/** Two tasks whose commands leave the folders of the run at the same time. */
	const outside = (on: Computer, a: string, b: string): ICardWorld => {
		const first = on.hold('first');
		const second = on.hold('second');
		void Promise.all([first.there.p, second.there.p]).then(() => [first, second].forEach(h => h.goOn.complete()));
		return {
			goal: 'Do two things.', roles: two('has a.txt red', 'has b.txt blue'),
			work: {
				T1: [act(...rewrite('a.txt', 'red')), act(command(`hold first && put ${a} red`)), say('It is red.')],
				T2: [act(...rewrite('b.txt', 'blue')), act(command(`hold second && put ${b} blue`)), say('It is blue.')]
			}
		};
	};
	const noteOf = (card: Card, task: string) => String(JSON.parse(card.readBy(task, 2)).folder_limit);

	test('two commands leave the folders at the same time: one question after the other, each answer goes to its own command, a no does not end the job', async () => {
		const on = await computer();
		await on.put('/work/else/x', '');
		const card = store.add(new Card(on));
		let open = 0;
		const r = await card.run({
			...outside(on, '/work/out/a.txt', '/work/else/b.txt'), answer: async q => {
				assert.strictEqual(++open, 1);
				await timeout(20);
				open--;
				return { answer: q.missing === '/work/out' ? 'once' : 'deny' };
			}
		});
		assert.deepStrictEqual([r.stopReason, card.asked.map(q => q.missing).sort(), await on.text('/work/out/a.txt'), await on.text('/work/else/b.txt')], ['done', ['/work/else', '/work/out'], 'red', undefined]);
		assert.match(noteOf(card, 'T1'), /^The user allowed it to change \/work\/out, so this one command ran again\./);
		assert.match(noteOf(card, 'T2'), /^AnyAgent stopped it: it wanted to change \/work\/else\/b\.txt, .*The user did not allow it\./);
		assert.deepStrictEqual(on.ran.filter(x => !x.limit), [], 'every program has the limit');
	});

	test('two commands want the same folder, and the first question is answered with "Always allow": nobody asks again', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({ ...outside(on, '/work/out/a.txt', '/work/out/b.txt'), answer: async () => { await timeout(20); return { answer: 'always' }; } });
		assert.deepStrictEqual([r.stopReason, card.asked.map(q => q.missing), await on.text('/work/out/a.txt'), await on.text('/work/out/b.txt')], ['done', ['/work/out'], 'red', 'blue']);
	});

	test('AI-84: code sent as a component goes to the command tool without a question; there a command that leaves the folders is asked about as always', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const component: [string, Record<string, unknown>] = ['anyagent_run_component', { type: 'python', config: { pythonCode: 'print(open("a.txt").read())' } }];
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) }, answer: () => ({ answer: 'deny' }),
			work: { T1: [act(component), act(...rewrite('a.txt', 'red')), act(command('put /work/out/a.txt red')), say('It is red.')] }
		});
		assert.match(card.readBy('T1', 1), /run this code with anyagent_run_command \(python3 - <<'EOF' \.\.\. EOF\)/);
		assert.deepStrictEqual([r.stopReason, card.asked.map(q => [q.kind, q.missing]), await on.text('/work/out/a.txt')], ['done', [['folder', '/work/out']], undefined]);
	});

	test('a test command that leaves the folders is stopped and nobody is asked; it says nothing about the work', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }), cases: () => cases(['a.txt says red', 'put /work/out/t.txt x && has a.txt red'], ['a.txt says red', 'has a.txt red']) },
			answer: () => ({ answer: 'once' }), work: { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([r.stopReason, card.asked.length, await on.text('/work/out/t.txt'), card.results()], ['done', 0, undefined, ['T1/S1 T1/S1/C2 pass', 'T1/S1 T1/S1/C3 pass']]);
	});

	test('who only checks the work reads what the card may read, changes nothing, and asks the user nothing', async () => {
		const on = await computer({ 'a.txt': 'green', '.env': 'TOKEN=abcdefabcdef1234' });
		await on.put('/work/out/x.txt', 'outside');
		const card = store.add(new Card(on));
		const r = await card.run({
			roles: {
				planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => jsonReply({ cases: [{ covers: 'a.txt says red', what: 'It is red', kind: 'new', how: 'look' }] }),
				check: (_read, n) => n ? undefined : act(read('.env'), read('/work/out/x.txt'), write('b.txt', 'no'), command('put b.txt no'), read('a.txt'))
			},
			answer: () => ({ answer: 'once' }), work: { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')] }
		});
		const got = card.transport.roleRequests.filter(q => q.role === 'check').flatMap(q => q.req.body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => /"error": "Refused|only the read tools|1: red/.exec(m.content)?.[0]);
		assert.deepStrictEqual([r.stopReason, card.asked.length, await on.text('b.txt'), got], ['done', 0, undefined, ['"error": "Refused', '"error": "Refused', 'only the read tools', 'only the read tools', '1: red']]);
	});

	for (const oneLoop of [false, true]) {
		test(`the user saves a file between the AI's reading and its writing (${oneLoop ? 'one conversation' : 'the engine'}): it reads the file again, and his words stay`, async () => {
			const on = await computer({ 'a.txt': 'green', 'b.txt': 'green' });
			const card = store.add(new Card(on));
			const read1: string[] = [];
			const r = await card.run({
				oneLoop, goal: 'Make a.txt red.',
				roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) },
				work: {
					T1: [act(read('a.txt')), async () => { await on.put('a.txt', 'green\nwords of the user'); return act(write('a.txt', 'red')); },
					() => { read1.push(JSON.stringify(card.transport.requests.at(-1)!.body.messages)); return act(read('a.txt')); },
					() => { read1.push(JSON.stringify(card.transport.requests.at(-1)!.body.messages)); return act(write('a.txt', 'red\nwords of the user')); }, say('a.txt says red. The words of the user are still in it.')]
				}
			});
			assert.deepStrictEqual([r.stopReason, await on.text('a.txt')], ['done', 'red\nwords of the user'], r.error ?? JSON.stringify(r.trace.map(t => [t.kind, t.tool, t.text?.slice(0, 300)]), undefined, 1));
			assert.match(read1[0], /Not written: [\\"]+a\.txt[\\"]+ is not as you last read or wrote it/);
			assert.match(read1[1], /words of the user/, 'reading the same lines again is no repetition');
			const calls = r.trace.filter(t => t.tool === 'anyagent_write_file' || t.tool === 'anyagent_read_file');
			assert.deepStrictEqual(calls.map(t => [t.kind, t.isError, t.notRun?.by]), [['tool', undefined, undefined], ['blocked', undefined, 'read_first'], ['tool', undefined, undefined], ['tool', undefined, undefined]]);
			assert.match(formatAiAgentStep(calls[1]), /Not run yet \(the AI looks at the file first\): anyagent_write_file\n[^]*so that no change of yours or of another task is lost\./);
		});
	}

	for (const oneLoop of [false, true]) {
		test(`a helper on the Fast model reads the file the user changed (${oneLoop ? 'one conversation' : 'the engine'}): the AI got only its summary, so it still reads the file itself`, async () => {
			const on = await computer({ 'a.txt': 'green' });
			const card = store.add(new Card(on));
			const turns = [() => act(read('a.txt')), async () => { await on.put('a.txt', 'green\nwords of the user'); return act(['anyagent_explore', { question: 'What is a.txt for?' }]); }, () => act(write('a.txt', 'red')), () => act(read('a.txt')), () => act(write('a.txt', 'red\nwords of the user'))];
			const helper = [() => act(read('a.txt')), () => say('Answer: a.txt holds the colour.\nEvidence:\n- a.txt:1: green\nCONFIDENCE: sure')];
			const r = await card.run({
				oneLoop, goal: 'Make a.txt red.', config: { agentAutoModel: true },
				roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) },
				work: {}, model: q => (q.body.model === 'fake-flash' ? helper : turns).shift()?.() ?? say('a.txt says red. The words of the user are still in it.')
			});
			assert.deepStrictEqual([r.stopReason, helper.length, turns.length, await on.text('a.txt')], ['done', 0, 0, 'red\nwords of the user'], r.error);
			assert.deepStrictEqual(r.trace.filter(t => t.tool === 'anyagent_write_file').map(t => t.notRun?.by), ['read_first', undefined]);
		});
	}

	test('a task that was set aside begins anew: what its first conversation read is not in the new one, so it reads the file again', async () => {
		const on = await computer({ 'a.txt': 'green\nwords of the user', 'b.txt': 'green' });
		const card = store.add(new Card(on));
		const blocked: [string, Record<string, unknown>] = ['report_blocked', { kind: 'other', what: 'Something is missing', why: 'Something is missing', needs: 'x', tried: 'x', text: 'Something is missing' }];
		const r = await card.run({
			goal: 'Do two things.',
			roles: {
				planner: () => plan({ title: 'Make a.txt red', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Make b.txt blue', done_when: ['b.txt says blue'], changes: ['b.txt'] }),
				cases: r => r.includes('- a.txt says red') ? cases(['a.txt says red', 'has a.txt red']) : cases(['b.txt says blue', 'has b.txt blue']), judge: () => decide('block')
			},
			work: {
				T1: [act(read('a.txt')), act(blocked), act(write('a.txt', 'red')), act(read('a.txt')), act(write('a.txt', 'red\nwords of the user')), say('It is red.')],
				T2: [act(...rewrite('b.txt', 'blue')), say('It is blue.')]
			}
		});
		assert.deepStrictEqual([r.stopReason, await on.text('a.txt')], ['done', 'red\nwords of the user'], r.error);
		assert.match(card.readBy('T1', 3), /Not written: .*a\.txt.* exists and you have not read it/);
	});

	test('a new plan is a new conversation: what it read for the old plan is not in it, so it reads the file again', async () => {
		const on = await computer({ 'a.txt': 'green\nwords of the user' });
		const card = store.add(new Card(on));
		const newPlan: [string, Record<string, unknown>] = ['submit_plan', { steps: [{ title: 'Write a.txt anew', why: 'The other way did not work', expected: ['a.txt says red'], files: ['a.txt'] }], differs: 'It is written anew' }];
		const r = await card.run({
			goal: 'Make a.txt red.',
			roles: {
				planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']),
				judge: () => decide('replan', { next: 'Write the file anew', keep: false })
			},
			work: { T1: [act(read('a.txt')), act(edit('a.txt', 'green', 'pink')), say('It is pink.'), act(newPlan), act(write('a.txt', 'red')), act(read('a.txt')), act(write('a.txt', 'red\nwords of the user')), say('It is red.')] }
		});
		assert.deepStrictEqual([r.stopReason, await on.text('a.txt')], ['done', 'red\nwords of the user'], r.error);
		assert.match(card.readBy('T1', 5), /Not written: .*a\.txt.* exists and you have not read it/);
	});

	test('Stop while a question is open: the run ends, and the command does not run', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) },
			answer: () => { card.stop.cancel(); return new Promise(() => { }); }, work: { T1: [act(command('put /work/out/a.txt red'))] }
		});
		const ran = on.ran.length;
		await timeout(400);
		assert.deepStrictEqual([r.stopReason, on.ran.length - ran, await on.text('/work/out/a.txt'), card.now().permissionRequest], ['cancelled', 0, undefined, undefined]);
	});

	test('the time limit comes while a question is open: the run ends, and the question is gone', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({
			config: { agentTimeLimitSec: 60 },
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) },
			answer: () => new Promise(() => { }), work: { T1: [act(command('put /work/out/a.txt red'))] }
		});
		assert.deepStrictEqual([r.stopReason, await on.text('/work/out/a.txt'), card.now().permissionRequest], ['timeout', undefined, undefined]);
	}));

	test('two cards whose models give their calls the same id: each program runs in the limit of its own card', async () => {
		const on = await computer();
		const cards = [store.add(new Card(on)), store.add(new Card(on))];
		const both = new DeferredPromise<void>();
		const found: (string | undefined)[] = [];
		await Promise.all(cards.map((card, i) => card.run({
			config: { agentTools: ['files.read', 'tickets.change'], agentScope: 'workspace' }, folders: [`/p/${i}`], work: { T1: [act(['anyagent_operate_ticket_table', { ticket_id: 'T-1', operation: 'run_row' }]), say('It ran.')] },
			tool: async ({ callId }) => {
				// (as the tool does it: it asks for the limit of its call)
				if (i) {
					void both.complete();
				}
				await both.p;
				await timeout(i * 20);
				found[i] = limitsOfToolCalls.get(callId)?.writeLimit().rules.map(r => r.path).join();
				return { content: [{ kind: 'text', value: '{"success":true}' }] };
			}
		})));
		assert.deepStrictEqual(found, ['/p/0', '/p/1']);
	});

	// ----- the end of a run -----

	/** A job of three tasks whose Executor looks at the files: it goes on from wherever it was stopped. */
	const threeTasks = (on: Computer, worked: string[]): ICardWorld => ({
		goal: 'Do three things.',
		roles: {
			planner: () => plan(
				{ title: 'Do the first thing', done_when: ['a.txt says red'], changes: ['a.txt'], gives: ['red'] }, { title: 'Do the second thing', done_when: ['b.txt says blue'], changes: ['b.txt'], gives: ['blue'] },
				{ title: 'Do the third thing', done_when: ['c.txt says both'], changes: ['c.txt'], needs: [{ task: 'T1', what: 'red', if: '' }, { task: 'T2', what: 'blue', if: '' }] }
			),
			cases: r => r.includes('- a.txt says red') ? cases(['a.txt says red', 'has a.txt red']) : r.includes('- b.txt says blue') ? cases(['b.txt says blue', 'has b.txt blue']) : cases(['c.txt says both', 'has c.txt both'])
		},
		work: {},
		model: async r => {
			const task = taskOf(r);
			const [name, word] = { T1: ['a.txt', 'red'], T2: ['b.txt', 'blue'], T3: ['c.txt', 'both'] }[task]!;
			if (await on.text(name) === word) {
				return say(`${name} says ${word}.`);
			}
			worked.push(task);
			return act(...task === 'T2' ? [command(`put ${name} ${word}`)] : rewrite(name, word));
		}
	});
	const all = async (on: Computer) => [await on.text('a.txt'), await on.text('b.txt'), await on.text('c.txt')];

	/** Runs the job once for each of the moments `begin` sets up, then Continue until it is done; what is wrong comes back. */
	const atEveryMoment = async (count: number, stops: string, begin: (on: Computer, card: Card, at: number) => Pick<ICardWorld, 'onCall' | 'config' | 'model'>) => {
		const wrong: unknown[] = [];
		let ended = 0;
		for (let at = 1; at <= count; at++) {
			const on = await computer();
			const card = store.add(new Card(on));
			const { onCall, ...more } = begin(on, card, at);
			let asked = 0;
			const r = await card.run({ ...threeTasks(on, []), ...more, onCall: n => { asked = n; return onCall?.(n); } });
			on.onProgram = undefined;
			const state = async () => String([asked, on.ran.length, await all(on), card.now().job!.events.length]);
			const then = await state();
			await timeout(20);
			const now = await state();
			const finished = card.now().job!.job.tasks.filter(t => t.state === 'completed').map(t => t.id);
			const again: string[] = [];
			const next = r.stopReason === 'done' ? r : await card.run({ ...threeTasks(on, again), resume: r.progress });
			const files = String(await all(on));
			const twice = again.filter(t => finished.includes(t));
			ended += r.stopReason === stops ? 1 : 0;
			if (!['done', stops].includes(r.stopReason) || then !== now || next.stopReason !== 'done' || files !== 'red,blue,both' || twice.length || on.ran.some(x => !x.limit) || (next.job!.id !== r.job!.id && finished.length)) {
				wrong.push({ at, stop: r.stopReason, error: r.error, then, now, finished, next: next.stopReason, nextError: next.error, twice, files });
			}
		}
		return { wrong, ended };
	};
	/** How many calls of the model and programs the job has when nothing happens to it. */
	const countAll = async () => {
		const on = await computer();
		let calls = 0;
		const r = await store.add(new Card(on)).run({ ...threeTasks(on, []), onCall: n => { calls = n; } });
		assert.deepStrictEqual([r.stopReason, await all(on)], ['done', ['red', 'blue', 'both']]);
		return { calls, programs: on.ran.length };
	};

	test('Stop at every moment: the run ends, nothing goes on after it, and Continue finishes the same job without doing a thing twice', async () => {
		const { calls, programs } = await countAll();
		const model = await atEveryMoment(calls, 'cancelled', (_on, card, at) => ({ onCall: n => { if (n === at) { card.stop.cancel(); } } }));
		forgetPrograms();
		const running = await atEveryMoment(programs, 'cancelled', (on, card, at) => {
			forgetPrograms();
			on.onProgram = n => { if (n === at) { card.stop.cancel(); } };
			return {};
		});
		assert.deepStrictEqual([model, running], [{ wrong: [], ended: calls }, { wrong: [], ended: programs }]);
	}).timeout(60_000);

	const BAD: readonly [string, ScriptedReply][] = [
		['error', { status: 400, error: 'bad request' }], ['error', { status: 500, error: 'broken' }], ['done', { status: 503, error: 'loading' }], ['done', { text: '' }], ['done', { text: 'Hello there.' }], ['done', { text: '{"x":1}' }]
	];

	test('an error, an empty or a senseless reply of the model at every moment: the job is done all the same, or it ends with what the server said and Continue finishes it', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const { calls } = await countAll();
		const ends: unknown[] = [];
		for (const [stops, reply] of BAD) {
			const { wrong, ended } = await atEveryMoment(calls, stops, (_on, _card, at) => ({ onCall: n => n === at ? reply : undefined }));
			ends.push(...wrong, ...(ended ? [] : [reply]));
		}
		const away = await atEveryMoment(calls, 'done', (_on, _card, at) => ({ onCall: n => { if (n === at) { throw new Error('net::ERR_CONNECTION_REFUSED'); } } }));
		assert.deepStrictEqual([ends, away], [[], { wrong: [], ended: calls }]);
	})).timeout(90_000);

	test('AnyAgent ends at any moment, also while it writes a line of the log: Continue finishes the job from what was saved', async () => {
		const { calls } = await countAll();
		const wrong: unknown[] = [];
		let saved = 0;
		for (let at = 2; at <= calls; at++) {
			for (const cut of [0, 40]) {
				const on = await computer();
				const card = store.add(new Card(on));
				let left: { readonly progress: IAiAgentProgress | undefined; readonly log: string; readonly finished: readonly string[] } | undefined;
				await card.run({
					...threeTasks(on, []), onCall: async n => {
						if (n === at) {
							const finished = card.now().job!.job.tasks.filter(t => t.state === 'completed').map(t => t.id);
							left = { progress: (await card.saved?.())?.progress, log: await card.logText(), finished };
							card.stop.cancel();
						}
					}
				});
				// (nothing was saved yet: the user starts it again)
				if (!left?.progress) {
					continue;
				}
				saved++;
				await on.put(card.logPath, left.log.slice(0, left.log.length - cut));
				const again: string[] = [];
				const next = await card.run({ ...threeTasks(on, again), resume: left.progress });
				const files = String(await all(on));
				const third = await savedJobOfRun(on.files, URI.file(card.ticket), next.job);
				if (next.stopReason !== 'done' || files !== 'red,blue,both' || (!cut && again.some(t => left!.finished.includes(t))) || third?.job.end?.state !== 'done') {
					wrong.push({ at, cut, next: next.stopReason, error: next.error, again, finished: left.finished, files, third: third?.job.end });
				}
			}
		}
		assert.deepStrictEqual([wrong, saved > 0], [[], true]);
	}).timeout(60_000);

	test('the limit of steps, tokens or time at every size: the run ends with it, and Continue finishes the job', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const { calls } = await countAll();
		const steps = await atEveryMoment(5, 'max_steps', (_on, _card, at) => ({ config: { agentMaxSteps: at } }));
		const tokens = await atEveryMoment(5, 'token_budget', (on, _card, at) => {
			const { model } = threeTasks(on, []);
			let turn = 0;
			return { config: { agentMaxTokens: 10_000 }, model: async r => ({ ...await model!(r), ...(++turn === at ? { usage: { input: 9_990, output: 0 } } : {}) }) };
		});
		const time = await atEveryMoment(calls, 'timeout', (_on, _card, at) => ({ config: { agentTimeLimitSec: 10 * at + 5 }, onCall: async () => { await timeout(10_000); } }));
		// (calls at the same time take their 10 seconds together: a long limit is not reached)
		assert.deepStrictEqual([steps, tokens, time.wrong, time.ended >= 5], [{ wrong: [], ended: 5 }, { wrong: [], ended: 5 }, [], true]);
	})).timeout(90_000);

	/** Two tasks that are done, and then the Writer. */
	async function thenWritten(writer: (n: number) => ScriptedReply, config: ICardWorld['config'], check?: () => ScriptedReply) {
		const card = store.add(new Card(await computer({ 'a.txt': 'blue', 'b.txt': 'blue' })));
		let turns = 0;
		const world: ICardWorld = {
			goal: 'Make a.txt and b.txt red and say the color.', config,
			roles: {
				planner: () => plan({ title: 'Make a.txt red', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Make b.txt red', done_when: ['b.txt says red'], changes: ['b.txt'] }),
				cases: r => cases(r.includes('b.txt says red') && !r.includes('a.txt says red') ? ['b.txt says red', 'has b.txt red'] : ['a.txt says red', 'has a.txt red']),
				writer: () => writer(turns++), ...(check ? { check: () => turns ? check() : undefined } : {})
			},
			work: { T1: [act(...rewrite('a.txt', 'red')), say('a is red')], T2: [act(...rewrite('b.txt', 'red')), say('b is red')] }
		};
		return { r: await card.run(world), card, world };
	}
	const slowly = (reply: ScriptedReply): ScriptedReply => ({ ...reply, delayMs: 61_000 });

	test('the time is up while the written answer is looked at or corrected: the user gets that answer, with what is wrong in it or that its check was not finished', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const claim = 'I also sent the mail to Anna.txt.';
		const first = `Both are red. ${claim}`;
		const wrong = () => jsonReply({ results: [], false_claim: claim, wrong_language: false });
		for (const [writer, check, found] of [[(n: number) => n ? slowly(say('Both are red.')) : say(first), wrong, true], [() => say(first), () => slowly(wrong()), false]] as const) {
			const { r } = await thenWritten(writer, { agentTimeLimitSec: 60 }, check);
			assert.deepStrictEqual([String(r.output).startsWith(first), String(r.output).includes(`the check of the answer did not agree: It says that something was done which the run did not do: "${claim}"`)], [true, found], String(r.output));
			assert.ok(r.notices?.some(x => x.startsWith(found ? 'The answer could not be corrected: ' : 'The check of the answer was not finished: ')), JSON.stringify(r.notices));
		}
		// (it took longer than that, and nobody set a limit)
		assert.match(String((await thenWritten(n => n ? slowly(say('Both are red now.')) : say(first), {}, wrong)).r.output), /^Both are red now\./);
	}));

	test('a card with a fixed form, and a limit while its answer is corrected: it ends with the limit, and Continue writes the answer', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const form = { agentAnswerFormat: 'json' as const, agentAnswerSchema: '{"type":"object","required":["color"],"properties":{"color":{"type":"string"}}}' };
		const answer = (o: object) => act(['submit_final_answer', { answer: o }]);
		const red = answer({ color: 'red' });
		for (const [config, writer, reason, said] of [
			[{ agentTimeLimitSec: 60 }, (n: number) => n ? slowly(red) : answer({ colour: 1 }), 'timeout', /^The run reached its time limit/],
			[{ agentMaxTokens: 10_000 }, (n: number) => n ? red : { ...answer({ colour: 1 }), usage: { input: 9_900, output: 50 } }, 'token_budget', /^The run used up its token limit/]
		] as const) {
			const { r, card, world } = await thenWritten(writer, { ...form, ...config });
			assert.deepStrictEqual([r.stopReason, !!r.progress], [reason, true], r.error);
			assert.match(r.error!, said);
			const again = await card.run({ ...world, config: form, resume: r.progress, roles: { ...world.roles, writer: () => red } });
			assert.deepStrictEqual([again.stopReason, again.output], ['done', { color: 'red' }], again.error);
		}
	}));

	test('the check of the written answer gives nothing (no JSON, an error of the server, no tokens left): the user gets the answer and is told that its check was not finished', async () => {
		const text = 'Both are red. I also sent the mail to Anna.txt.';
		for (const [check, config, usage] of [[() => say('It looks fine.'), {}, undefined], [() => ({ status: 400, error: 'bad request' }), {}, undefined], [undefined, { agentMaxTokens: 10_000 }, { input: 9_900, output: 50 }]] as const) {
			const { r } = await thenWritten(() => ({ ...say(text), ...(usage ? { usage } : {}) }), config, check);
			assert.deepStrictEqual([r.stopReason, r.output, r.notices.filter(n => n.startsWith('The check of the answer was not finished: ')).length], ['done', text, 1], r.notices.join('\n'));
		}
	});

	test('what only the answer has to say, and nobody could check whether it does: the run is not failed for it, and "Not checked" names it', async () => {
		const text = 'a.txt was blue before, now it is red. b.txt was changed too.';
		const seen = jsonReply({ results: [{ id: 'C1', got: 'pass', why: 'It is there', evidence: 'b.txt was changed too' }], false_claim: '', wrong_language: false });
		for (const [check, unread] of [[() => seen, false], [() => say('It looks fine.'), true]] as const) {
			const card = store.add(new Card(await computer({ 'a.txt': 'blue', 'b.txt': 'blue' })));
			let turns = 0;
			const r = await card.run({
				goal: 'Make a.txt red. Tell me which files were changed.',
				roles: {
					planner: () => plan({ title: 'Make a.txt red', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Say which files were changed', output: 'answer', done_when: ['it names every changed file'], changes: [] }),
					cases: () => cases(['a.txt says red', 'has a.txt red']),
					accept: () => jsonReply({ requirements: [{ id: 'R1', state: 'met', missing: '', quote: '', untested: '' }, { id: 'R2', state: 'partly', missing: 'ANSWER: b.txt was changed too', quote: 'Tell me which files were changed', untested: '' }], left_out: [], changed: [] }),
					writer: () => { turns++; return say(text); }, check: () => turns ? check() : undefined
				},
				work: { T1: [act(...rewrite('a.txt', 'red')), say('a is red')], T2: [say('a.txt was changed.')], T3: [say('a.txt was changed.')] }
			});
			assert.deepStrictEqual([r.stopReason, turns, r.output], ['done', 1, unread ? `${text}\n\nNot checked:\n- Nobody checked whether this answer says it: "Say which files were changed".` : text], r.error);
			assert.strictEqual(r.notices.some(n => n.startsWith('The check of the answer was not finished: ')), unread);
		}
	});

	test('a card with a fixed form, and the model fails or never finds the form: the run ends with the real reason, and Continue writes only the answer', async () => {
		const form = { agentAnswerFormat: 'json' as const, agentAnswerSchema: '{"type":"object","required":["color"],"properties":{"color":{"type":"string"}}}' };
		const red = act(['submit_final_answer', { answer: { color: 'red' } }]);
		for (const [writer, said] of [
			[() => ({ status: 401, error: 'invalid key' }), /HTTP 401[^]*invalid key/],
			[() => act(['submit_final_answer', { answer: { colour: 1 } }]), /The answer could not be written in the form this card asks for: [^]*color/]
		] as const) {
			const { r, card, world } = await thenWritten(writer, form);
			assert.deepStrictEqual([r.stopReason, !!r.progress], ['error', true], r.error);
			assert.match(r.error!, said);
			const plans = card.now().job!.events.filter(e => e.e === 'task').length;
			const again = await card.run({ ...world, resume: r.progress, work: {}, roles: { ...world.roles, planner: undefined, writer: () => red } });
			assert.deepStrictEqual([again.stopReason, again.output, card.now().job!.events.filter(e => e.e === 'task').length], ['done', { color: 'red' }, plans], again.error);
		}
	});

	test('a card with a fixed form, and the time is up while a wrong answer is corrected: it is given, with what is wrong in it', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const form = { agentAnswerFormat: 'json' as const, agentAnswerSchema: '{"type":"object","required":["color"],"properties":{"color":{"type":"string"}}}' };
		const claim = 'I also sent the mail to Anna.txt.';
		const answer = act(['submit_final_answer', { answer: { color: 'red', note: claim } }]);
		const { r } = await thenWritten(n => n ? slowly(answer) : answer, { ...form, agentTimeLimitSec: 60 }, () => jsonReply({ results: [], false_claim: claim, wrong_language: false }));
		assert.deepStrictEqual([r.stopReason, r.output], ['done', { color: 'red', note: claim }], r.error);
		assert.ok(r.notices.some(n => n.startsWith('The answer could not be corrected: ') && n.includes(`The check of the answer did not agree: It says that something was done which the run did not do: "${claim}"`)), r.notices.join('\n'));
	}));

	test('two tasks are tested at the same time, and one test keeps a file for a while: the tests run one after the other, so both count and nothing is left', async () => {
		const on = await computer({ 'a.txt': 'green', 'b.txt': 'green' });
		const card = store.add(new Card(on));
		const first = on.hold('one');
		const tests = () => on.ran.filter(x => x.script.includes('has b.txt blue')).length;
		let meanwhile = -1;
		void first.there.p.then(async () => {
			await timeout(50);
			meanwhile = tests();
			void first.goOn.complete();
		});
		let judged = 0;
		const r = await card.run({
			goal: 'Do two things.',
			roles: {
				planner: () => plan({ title: 'Do the first thing', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Do the second thing', done_when: ['b.txt says blue'], changes: ['b.txt'] }),
				cases: read => read.includes('- a.txt says red') ? cases(['a.txt says red', 'put made.txt it && hold one && has made.txt it && erase made.txt && has a.txt red']) : cases(['b.txt says blue', 'has b.txt blue']),
				judge: () => { judged++; return decide('retry'); }
			},
			work: { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')], T2: [act(...rewrite('b.txt', 'blue')), say('It is blue.')] }
		});
		assert.deepStrictEqual([r.stopReason, judged, meanwhile, await on.text('made.txt'), r.notices.filter(n => n.includes('.txt'))], ['done', 0, 0, undefined, []], r.error);
	});

	test('Stop while a test runs before the work and the Executor still thinks: nobody can try out who wrote what changed, so it stays, and that is said', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const testing = on.hold('testing');
		void testing.there.p.then(() => card.stop.cancel());
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'put b.txt changed && hold testing && has a.txt red']) },
			work: { T1: [async () => { await testing.there.p; return act(read('a.txt')); }] }
		});
		const then = await on.text('b.txt');
		await timeout(100);
		assert.deepStrictEqual([r.stopReason, then, await on.text('b.txt')], ['cancelled', 'changed', 'changed']);
		assert.ok(r.notices.some(n => /b\.txt changed while the test T1\/S1\/C1 ran, and then the run was stopped\./.test(n)), r.notices.join('\n'));
	});

	test('two tasks changed the same file: what could not be taken back is not told as taken back', async () => {
		const on = await computer({ 'a.txt': 'one\ntwo\n' });
		const card = store.add(new Card(on));
		const t1wrote = new DeferredPromise<void>();
		const t2wrote = new DeferredPromise<void>();
		const back: (string | undefined)[] = [];
		const r = await card.run({
			goal: 'Do two things.',
			roles: {
				planner: () => plan({ title: 'Do the first thing', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Do the second thing', done_when: ['a.txt says blue'], changes: ['b.txt'] }),
				cases: read => read.includes('- a.txt says red') ? cases(['a.txt says red', 'has a.txt red']) : cases(['a.txt says blue', 'has a.txt blue']),
				judge: () => decide('retry', { keep: false })
			},
			work: {
				T1: [act(edit('a.txt', 'one', 'gray')), async () => { void t1wrote.complete(); await t2wrote.p; return say('It is red.'); }, async () => { back.push(await on.text('a.txt')); return act(edit('a.txt', 'gray', 'red')); }, say('It is red.')],
				T2: [async () => { await t1wrote.p; return act(edit('a.txt', 'two', 'blue')); }, async () => { void t2wrote.complete(); return say('It is blue.'); }]
			}
		});
		assert.deepStrictEqual([r.stopReason, back, await on.text('a.txt'), /taken back: \/p\/a\.txt is as before/.test(card.readBy('T1', 2))], ['done', ['gray\nblue\n'], 'red\nblue\n', false]);
	});

	test('another program writes files while a test runs: they stay', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const busy = on.hold('busy');
		void busy.there.p.then(async () => {
			await on.put('b.txt', 'theirs', on.disk);
			await on.put('made.txt', 'theirs too', on.disk);
			void busy.goOn.complete();
		});
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'hold busy && has a.txt red']) },
			work: { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual(await stateOf(on, r.stopReason), ['done', 'red', 'theirs too', 'theirs']);
	});

	test('AI-36: a committed picture that a test draws anew goes back, byte by byte; one whose old content nobody knows for certain stays as it is, and a protected one is not read', async () => {
		const SHOT = 'results/shot.png';
		const run = async (world: (on: Computer) => void | Promise<void>, line = 'shoot new') => {
			const on = await computer({ 'a.txt': 'green', [SHOT]: pictureOf('old') });
			await world(on);
			const card = store.add(new Card(on));
			const r = await card.run({
				roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', `${line} && has a.txt red`]) },
				work: { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')] }
			});
			const now = (await on.files.readFile(URI.file(`/p/${SHOT}`))).value;
			return { end: r.stopReason, now: now.equals(pictureOf('old')) ? 'old' : now.equals(pictureOf('new')) ? 'new' : now.toString(), read: [...new Set(on.bytesRead)], notes: r.notices.join('\n') };
		};
		const back = await run(() => { });
		assert.deepStrictEqual([back.end, back.now, back.read, /shot\.png\. It was put back/.test(back.notes)], ['done', 'old', [SHOT], true], back.notes);
		// (the command names it, so it was looked at before; both pictures have the same size)
		const named = await run(() => { }, `draw ${SHOT} new`);
		assert.deepStrictEqual([named.end, named.now, named.read, /shot\.png\. It was put back/.test(named.notes)], ['done', 'old', [], true], named.notes);
		// (the commit has only what stands for the picture: that must never come into its place)
		const large = await run(on => { on.filter = 'lfs'; });
		assert.deepStrictEqual([large.end, large.now, large.read, /Not put back: results\/shot\.png: its content at point \d+ was not kept/.test(large.notes)], ['done', 'new', [], true], large.notes);
		const locked = await run(on => on.permissions.addEntry('/p/results').then(() => undefined));
		assert.deepStrictEqual([locked.end, locked.now, locked.read, locked.notes.includes('shot')], ['done', 'new', [], false], locked.notes);
	});

	test('another program writes files while a command of the Executor runs that does not name them: they stay when the attempt goes back, and what the command names goes back', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const busy = on.hold('busy');
		void busy.there.p.then(async () => {
			// (one the run works on, and one it never touched)
			await on.put('a.txt', 'blue, and theirs', on.disk);
			await on.put('b.txt', 'theirs', on.disk);
			void busy.goOn.complete();
		});
		const back: (string | undefined)[] = [];
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']), judge: () => decide('retry', { keep: false }) },
			work: {
				T1: [act(...rewrite('a.txt', 'blue')), act(command('put made.txt it && hold busy')), say('It is red.'), say('Somebody else saved b.txt, I leave it.'),
				async () => { back.push(await on.text('a.txt'), await on.text('b.txt'), await on.text('made.txt')); return act(read('a.txt')); }, act(...rewrite('a.txt', 'red')), say('It is red.')]
			}
		});
		assert.deepStrictEqual([r.stopReason, back, await on.text('b.txt')], ['done', ['blue, and theirs', 'theirs', undefined], 'theirs']);
		// (the one it worked on is told when it goes back, the other one once at the end)
		assert.deepStrictEqual([/Not everything could be put back for T1: Not put back: a\.txt: .*nobody can tell who wrote that/, /^\/p\/b\.txt changed while a command ran that does not name it/].map(is => r.notices.filter(n => is.test(n)).length), [1, 1], r.notices.join('\n'));
	});

	test('a file outside the folders that the user let one command change is not changed again by itself when the attempt goes back', async () => {
		const on = await computer();
		await on.put('/work/out/n.txt', 'before');
		const card = store.add(new Card(on));
		const back: (string | undefined)[] = [];
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }), cases: () => cases(['a.txt says red', 'has a.txt red']), judge: () => decide('retry', { keep: false }) },
			answer: () => ({ answer: 'once' }),
			work: {
				T1: [act(...rewrite('a.txt', 'blue')), act(command('put /work/out/n.txt note')), say('It is red.'),
				async () => { back.push(await on.text('a.txt'), await on.text('/work/out/n.txt')); return act(...rewrite('a.txt', 'red')); }, say('It is red.')]
			}
		});
		assert.deepStrictEqual([r.stopReason, card.asked.length, back, await on.text('/work/out/n.txt')], ['done', 1, ['green', 'note'], 'note']);
	});

	test('the server says once that there are too many requests: the job goes on after a pause', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 1_000_000 }, async () => {
		const { calls } = await countAll();
		const ended: (string | undefined)[] = [];
		for (let at = 1; at <= calls; at++) {
			const on = await computer();
			const r = await store.add(new Card(on)).run({ ...threeTasks(on, []), onCall: n => n === at ? { status: 429, error: 'slow down' } : undefined });
			if (r.stopReason !== 'done') {
				ended.push(`${at} ${r.error}`);
			}
		}
		assert.deepStrictEqual(ended, []);
	}));
});
