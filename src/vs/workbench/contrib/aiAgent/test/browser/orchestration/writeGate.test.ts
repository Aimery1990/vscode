/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceCancellation, timeout } from '../../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { setTimeout0 } from '../../../../../../base/common/platform.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { WriteGate } from '../../../browser/orchestration/writeGate.js';

const None = CancellationToken.None;

/** Everything that can go on has gone on. */
const settled = () => new Promise<void>(resolve => setTimeout0(resolve));

/** Calls that go on until the test ends them, and what began and ended in which order. */
class Calls {
	readonly log: string[] = [];
	private readonly open = new Map<string, DeferredPromise<string>>();

	run(name: string): () => Promise<string> {
		return () => {
			this.log.push(`${name} begins`);
			const d = new DeferredPromise<string>();
			this.open.set(name, d);
			return d.p.finally(() => this.log.push(`${name} ends`));
		};
	}

	async end(name: string): Promise<void> {
		void this.open.get(name)!.complete(`${name} done`);
		await settled();
	}

	async fail(name: string): Promise<void> {
		void this.open.get(name)!.error(new Error(`${name} broke`));
		await settled();
	}

	take(): string[] {
		return this.log.splice(0);
	}
}

suite('AI-07 write gate', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	let gate: WriteGate;
	let calls: Calls;
	setup(() => {
		gate = new WriteGate();
		calls = new Calls();
	});

	test('changes of several tasks go on at the same time', async () => {
		const all = [gate.write('T1', calls.run('a'), None), gate.write('T2', calls.run('b'), None), gate.write('T1', calls.run('c'), None)];
		await settled();
		assert.deepStrictEqual(calls.take(), ['a begins', 'b begins', 'c begins']);
		await calls.end('b');
		await calls.end('a');
		await calls.end('c');
		assert.deepStrictEqual(await Promise.all(all), ['a done', 'b done', 'c done']);
	});

	test('a test waits for the changes that run, and changes that come later wait for the test', async () => {
		const a = gate.write('T2', calls.run('a'), None);
		const b = gate.write('T3', calls.run('b'), None);
		const t = gate.quiet('T1', calls.run('test'), None);
		const c = gate.write('T2', calls.run('c'), None);
		await settled();
		// (T2 is changing something already: its second call is no new one to wait for)
		assert.deepStrictEqual(calls.take(), ['a begins', 'b begins', 'c begins']);
		const d = gate.write('T4', calls.run('d'), None);
		await calls.end('a');
		await calls.end('b');
		assert.deepStrictEqual(calls.take(), ['a ends', 'b ends']);
		await calls.end('c');
		assert.deepStrictEqual(calls.take(), ['c ends', 'test begins']);
		const e = gate.write('T2', calls.run('e'), None);
		await settled();
		assert.deepStrictEqual(calls.take(), []);
		await calls.end('test');
		assert.deepStrictEqual(calls.take(), ['test ends', 'd begins', 'e begins']);
		await calls.end('d');
		await calls.end('e');
		assert.deepStrictEqual(await Promise.all([a, b, c, d, e, t]), ['a done', 'b done', 'c done', 'd done', 'e done', 'test done']);
	});

	test('with nothing else going on a test runs at once', async () => {
		assert.strictEqual(await gate.quiet('T1', async () => 'ok', None), 'ok');
		// its own change is none to wait for either
		const a = gate.write('T1', calls.run('a'), None);
		assert.strictEqual(await gate.quiet('T1', async () => 'ok', None), 'ok');
		await calls.end('a');
		await a;
	});

	test('changes that wait begin in the order they came, a test between them has its place too', async () => {
		const first = gate.quiet('T1', calls.run('first'), None);
		await settled();
		const all = [
			gate.write('T2', calls.run('a'), None), gate.write('T3', calls.run('b'), None),
			gate.quiet('T4', calls.run('second'), None),
			gate.write('T5', calls.run('c'), None), gate.write('T6', calls.run('d'), None), gate.write('T7', calls.run('e'), None)
		];
		await settled();
		assert.deepStrictEqual(calls.take(), ['first begins']);
		await calls.end('first');
		await first;
		assert.deepStrictEqual(calls.take(), ['first ends', 'a begins', 'b begins']);
		await calls.end('b');
		await calls.end('a');
		assert.deepStrictEqual(calls.take(), ['b ends', 'a ends', 'second begins']);
		await calls.end('second');
		assert.deepStrictEqual(calls.take(), ['second ends', 'c begins', 'd begins', 'e begins']);
		for (const name of ['c', 'd', 'e']) {
			await calls.end(name);
		}
		await Promise.all(all);
	});

	test('tests that want to be alone run one after the other', async () => {
		const all = ['T1', 'T2', 'T3', 'T4'].map(t => gate.quiet(t, calls.run(t), None));
		await settled();
		for (const t of ['T1', 'T2', 'T3', 'T4']) {
			assert.deepStrictEqual(calls.take(), [`${t} begins`]);
			await settled();
			await calls.end(t);
			assert.strictEqual(calls.log.shift(), `${t} ends`);
		}
		assert.deepStrictEqual(await Promise.all(all), ['T1 done', 'T2 done', 'T3 done', 'T4 done']);
	});

	suite('a change that never ends', () => {
		test('the test gives up, and the others go on', async () => {
			const long = gate.write('T2', calls.run('server'), None);
			const t = gate.quiet('T1', calls.run('test'), None, 20);
			const waits = gate.write('T3', calls.run('a'), None);
			await settled();
			assert.deepStrictEqual(calls.take(), ['server begins']);
			assert.strictEqual(await t, undefined);
			await settled();
			assert.deepStrictEqual(calls.take(), ['a begins']);
			await calls.end('a');
			await calls.end('server');
			assert.deepStrictEqual(await Promise.all([long, waits]), ['server done', 'a done']);
		});

		test('is waited for once only, and nobody is held up for it again', async () => {
			const long = gate.write('T2', calls.run('server'), None);
			assert.strictEqual(await gate.quiet('T1', calls.run('test'), None, 10), undefined);
			// (these would wait for a minute)
			assert.strictEqual(await gate.quiet('T1', calls.run('test'), None), undefined);
			assert.strictEqual(await gate.quiet('T3', calls.run('test'), None), undefined);
			assert.strictEqual(gate.disturbed('T1', Date.now() + 1000), true);
			// a test of its own task is not disturbed by it
			assert.strictEqual(await gate.quiet('T2', async () => 'ok', None), 'ok');
			await calls.end('server');
			await long;
			assert.strictEqual(await gate.quiet('T1', async () => 'ok', None), 'ok');
			assert.deepStrictEqual(calls.take(), ['server begins', 'server ends']);
		});

		test('does not count for a change that ends in time', async () => {
			const a = gate.write('T2', calls.run('a'), None);
			const t = gate.quiet('T1', async () => 'ok', None, 5000);
			await timeout(10);
			await calls.end('a');
			assert.strictEqual(await t, 'ok');
			await a;
		});
	});

	suite('errors', () => {
		test('of a change go to its caller, and the test that waits begins', async () => {
			const a = gate.write('T2', calls.run('a'), None);
			const t = gate.quiet('T1', async () => 'ok', None);
			await settled();
			await Promise.all([assert.rejects(a, /a broke/), calls.fail('a')]);
			assert.strictEqual(await t, 'ok');
			assert.strictEqual(gate.disturbed('T1', Date.now() + 1000), false);
		});

		test('of a test go to its caller, and the changes that wait begin', async () => {
			const t = gate.quiet('T1', calls.run('test'), None);
			const a = gate.write('T2', async () => 'a', None);
			const t2 = gate.quiet('T3', async () => 't2', None);
			await settled();
			await Promise.all([assert.rejects(t, /test broke/), calls.fail('test')]);
			assert.deepStrictEqual(await Promise.all([a, t2]), ['a', 't2']);
		});

		test('thrown before there is a promise', async () => {
			const broken = () => { throw new Error('at once'); };
			await assert.rejects(gate.write('T1', broken, None), /at once/);
			await assert.rejects(gate.quiet('T1', broken, None), /at once/);
			assert.strictEqual(await gate.quiet('T2', async () => 'ok', None), 'ok');
			assert.strictEqual(await gate.write('T2', async () => 'ok', None), 'ok');
		});
	});

	suite('inside each other by mistake', () => {
		test('a test inside a change of its own task', async () => {
			assert.strictEqual(await gate.write('T1', () => gate.quiet('T1', async () => 'ok', None), None), 'ok');
		});

		test('a test inside a change, while a test of another task waits for that change', async () => {
			const go = new DeferredPromise<void>();
			const outer = gate.write('T1', async () => {
				await go.p;
				return gate.quiet('T1', calls.run('inner'), None);
			}, None);
			const other = gate.quiet('T2', calls.run('other'), None);
			await settled();
			void go.complete();
			await settled();
			assert.deepStrictEqual(calls.take(), ['inner begins']);
			// the gate stays shut for the others
			const a = gate.write('T3', calls.run('a'), None);
			await calls.end('inner');
			assert.strictEqual(await outer, 'inner done');
			await settled();
			assert.deepStrictEqual(calls.take(), ['inner ends', 'other begins']);
			await calls.end('other');
			assert.deepStrictEqual(calls.take(), ['other ends', 'a begins']);
			await calls.end('a');
			await Promise.all([other, a]);
		});

		test('a test inside a change goes on alone when the test that waited for that change gave up', async () => {
			const go = new DeferredPromise<void>();
			const outer = gate.write('T1', async () => {
				await go.p;
				return gate.quiet('T1', calls.run('inner'), None);
			}, None);
			const other = gate.quiet('T2', calls.run('other'), None, 10);
			await settled();
			void go.complete();
			await settled();
			// the task whose test waits goes on with its work, now and when it gave up: not before the test that runs is over
			const a = gate.write('T2', calls.run('a'), None);
			assert.strictEqual(await other, undefined);
			const b = gate.write('T2', calls.run('b'), None);
			await settled();
			assert.deepStrictEqual(calls.take(), ['inner begins']);
			await calls.end('inner');
			await outer;
			await settled();
			assert.deepStrictEqual(calls.take(), ['inner ends', 'a begins', 'b begins']);
			await calls.end('a');
			await calls.end('b');
			await Promise.all([a, b]);
		});

		test('a change, and a test, inside a test of its own task', async () => {
			let a: Promise<unknown> | undefined;
			const result = await gate.quiet('T1', async () => {
				a = gate.write('T2', calls.run('a'), None);
				const inner = [await gate.write('T1', async () => 'change', None), await gate.quiet('T1', async () => 'test', None)];
				await settled();
				// the inner test was not the one that opens the gate
				assert.deepStrictEqual(calls.take(), []);
				return inner;
			}, None);
			assert.deepStrictEqual(result, ['change', 'test']);
			await settled();
			assert.deepStrictEqual(calls.take(), ['a begins']);
			await calls.end('a');
			await a;
		});

		test('a change inside a change, while a test waits', async () => {
			const go = new DeferredPromise<void>();
			const outer = gate.write('T1', async () => {
				await go.p;
				return gate.write('T1', async () => 'inner', None);
			}, None);
			const t = gate.quiet('T2', async () => 'test', None);
			await settled();
			void go.complete();
			assert.deepStrictEqual(await Promise.all([outer, t]), ['inner', 'test']);
		});

		test('two tasks that both test inside their own change end after the longest wait', async () => {
			const both = ['T1', 'T2'].map(t => gate.write(t, async () => {
				await settled();
				return gate.quiet(t, async () => 'ok', None, 20);
			}, None));
			const results = await Promise.all(both);
			// (one of them may be alone when the other has given up)
			assert.ok(results.includes(undefined), JSON.stringify(results));
			assert.strictEqual(await gate.quiet('T3', async () => 'ok', None), 'ok');
		});
	});

	suite('Stop', () => {
		let cts: CancellationTokenSource;
		setup(() => cts = new CancellationTokenSource());
		teardown(() => cts.dispose());

		test('a change that waits is not run any more', async () => {
			const t = gate.quiet('T1', calls.run('test'), None);
			const a = gate.write('T2', calls.run('a'), cts.token);
			const b = gate.write('T3', calls.run('b'), None);
			await settled();
			cts.cancel();
			// (at once: the test still runs)
			assert.strictEqual(await a, undefined);
			assert.deepStrictEqual(calls.take(), ['test begins']);
			await calls.end('test');
			assert.deepStrictEqual(calls.take(), ['test ends', 'b begins']);
			await calls.end('b');
			await Promise.all([t, b]);
			// it never began, so it disturbed nobody
			assert.strictEqual(gate.disturbed('T3', 0), false);
		});

		test('a test that waits for a change is not run any more, and opens the gate', async () => {
			const a = gate.write('T2', calls.run('a'), None);
			const t = gate.quiet('T1', calls.run('test'), cts.token);
			const b = gate.write('T3', calls.run('b'), None);
			await settled();
			cts.cancel();
			assert.strictEqual(await t, undefined);
			await settled();
			assert.deepStrictEqual(calls.take(), ['a begins', 'b begins']);
			// the change was not found endless: the next test waits for it
			const next = gate.quiet('T1', async () => 'ok', None);
			await calls.end('a');
			await calls.end('b');
			assert.strictEqual(await next, 'ok');
			await Promise.all([a, b]);
		});

		test('a test is not run when the change it waits for ends because of the Stop', async () => {
			const a = gate.write('T1', () => raceCancellation(new Promise<void>(() => { }), cts.token), None);
			const t = gate.quiet('T2', calls.run('t'), cts.token);
			await settled();
			cts.cancel();
			assert.deepStrictEqual([await a, await t, calls.take()], [undefined, undefined, []]);
		});

		test('a test that waits for another one is not run any more', async () => {
			const first = gate.quiet('T1', calls.run('first'), None);
			const second = gate.quiet('T2', calls.run('second'), cts.token);
			await settled();
			cts.cancel();
			assert.strictEqual(await second, undefined);
			await calls.end('first');
			assert.strictEqual(await first, 'first done');
			assert.deepStrictEqual(calls.take(), ['first begins', 'first ends']);
		});

		test('nothing begins after it', async () => {
			for (const token of [CancellationToken.Cancelled, (cts.cancel(), cts.token)]) {
				assert.strictEqual(await gate.write('T1', calls.run('a'), token), undefined);
				assert.strictEqual(await gate.quiet('T1', calls.run('test'), token), undefined);
			}
			assert.deepStrictEqual(calls.take(), []);
			assert.strictEqual(await gate.write('T2', async () => 'ok', None), 'ok');
		});
	});

	suite('disturbed', () => {
		test('by a change of another task that runs or ended since then', async () => {
			assert.strictEqual(gate.disturbed('T1', 0), false);
			const a = gate.write('T2', calls.run('a'), None);
			assert.strictEqual(gate.disturbed('T1', Date.now() + 1000), true);
			assert.strictEqual(gate.disturbed('T2', 0), false);
			const during = Date.now();
			await calls.end('a');
			await a;
			assert.strictEqual(gate.disturbed('T1', during), true);
			assert.strictEqual(gate.disturbed('T2', 0), false);
			await timeout(5);
			assert.strictEqual(gate.disturbed('T1', Date.now()), false);
		});

		test('the end of one change does not hide another one of the same task', async () => {
			const both = [gate.write('T2', calls.run('a'), None), gate.write('T2', calls.run('b'), None)];
			await calls.end('a');
			assert.strictEqual(gate.disturbed('T1', Date.now() + 1000), true);
			await calls.end('b');
			assert.strictEqual(gate.disturbed('T1', Date.now() + 1000), false);
			await Promise.all(both);
		});

		test('by a change that failed: nobody knows how far it came', async () => {
			const since = Date.now();
			await assert.rejects(gate.write('T2', async () => { throw new Error('broke'); }, None));
			assert.strictEqual(gate.disturbed('T1', since), true);
		});
	});
});
