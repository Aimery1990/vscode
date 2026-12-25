/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, timeout } from '../../../../../../base/common/async.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../../customModules/common/anyagentAccountData.js';
import { forgetPrograms } from '../../../browser/orchestration/cardJob.js';
import { act, Card, cases, command, Computer, decide, ICardWorld, IHeld, plan, read, say, write } from './cardOnComputer.js';

suite('AI-07 the card and the computer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => {
		forgetPrograms();
		resetCurrentAnyAgentAccountForTests();
	});

	const computer = async (files: Readonly<Record<string, string>> = { 'a.txt': 'green', 'b.txt': 'green' }, git = true) => {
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
					T2: [act(write('b.txt', 'blue')), async () => {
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
				T1: [act(write('a.txt', 'gray')), async () => { void begun.complete(); await second.there.p; return act(command('put a.txt red && put made.txt it && hold building')); }, say('It is built.')],
				T2: [act(write('c.txt', 'mine')), async () => { await begun.p; return act(command('hold second && put b.txt gray')); }, say('It is blue.'), act(read('b.txt')), act(write('b.txt', 'blue')), say('Now it is blue.')]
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
				T1: [act(write('c.txt', 'mine')), async () => { void wrote.complete(); await testing.p; return act(write('a.txt', 'gray')); }, async () => { void (await testing.p).goOn.complete(); return say('It is red.'); },
				async () => { back.push(await on.text('a.txt'), await on.text('c.txt')); return act(write('a.txt', 'red')); }, say('Now it is red.')],
				T2: [act(write('b.txt', 'blue')), async () => {
					await wrote.p;
					const held = on.hold('testing');
					void held.there.p.then(() => testing.complete(held));
					return say('It is blue.');
				}]
			}
		});
		assert.deepStrictEqual([await stateOf(on, r.stopReason), back, card.results()], [['done', 'red', undefined, 'blue'], ['green', undefined], ['T2/S1 T2/S1/C1 pass', 'T1/S1 T1/S1/C1 fail: Exit code 1', 'T1/S1 T1/S1/C1 pass']]);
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
				T1: [act(write('a.txt', 'red')), act(command(`hold first && put ${a} red`)), say('It is red.')],
				T2: [act(write('b.txt', 'blue')), act(command(`hold second && put ${b} blue`)), say('It is blue.')]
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
		assert.match(noteOf(card, 'T1'), /^The user allowed it to change \/work\/out, so it ran again from the start\./);
		assert.match(noteOf(card, 'T2'), /^AnyAgent stopped it: it wanted to change \/work\/else\/b\.txt, .*The user did not allow it\./);
		assert.deepStrictEqual(on.ran.filter(x => !x.limit), [], 'every program has the limit');
	});

	test('two commands want the same folder, and the first question is answered with "Always allow": nobody asks again', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({ ...outside(on, '/work/out/a.txt', '/work/out/b.txt'), answer: async () => { await timeout(20); return { answer: 'always' }; } });
		assert.deepStrictEqual([r.stopReason, card.asked.map(q => q.missing), await on.text('/work/out/a.txt'), await on.text('/work/out/b.txt')], ['done', ['/work/out'], 'red', 'blue']);
	});

	test('a test command that leaves the folders is stopped and nobody is asked; it says nothing about the work', async () => {
		const on = await computer();
		const card = store.add(new Card(on));
		const r = await card.run({
			roles: { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }), cases: () => cases(['a.txt says red', 'put /work/out/t.txt x && has a.txt red'], ['a.txt says red', 'has a.txt red']) },
			answer: () => ({ answer: 'once' }), work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([r.stopReason, card.asked.length, await on.text('/work/out/t.txt'), card.results()], ['done', 0, undefined, ['T1/S1 T1/S1/C2 pass', 'T1/S1 T1/S1/C3 pass']]);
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
});
