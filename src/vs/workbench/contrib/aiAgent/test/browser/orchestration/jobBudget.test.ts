/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import * as sinon from 'sinon';
import { timeout } from '../../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IAgentLoopProvider, IAgentLoopResult } from '../../../common/agentLoop.js';
import { runAgentLoop } from '../../../browser/agentLoopEngine.js';
import { JobBudget } from '../../../browser/orchestration/jobBudget.js';
import { IJobLimits } from '../../../browser/orchestration/jobHost.js';
import { FakeLlmTransport, ScriptedReply } from '../fakeLlmTransport.js';

suite('AI-07 JobBudget', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const turns = (b: JobBudget, worker: string, n: number) => {
		for (let i = 0; i < n; i++) {
			b.addTurn(worker);
		}
	};

	suite('no limit', () => {
		test('Infinity and undefined end nothing, however much is used', () => {
			for (const limits of [{ maxSteps: Infinity }, { maxSteps: Infinity, timeLimitMs: Infinity, maxTotalTokens: Infinity, stepLimit: () => undefined }] satisfies IJobLimits[]) {
				const b = new JobBudget(limits);
				turns(b, 'T1', 5000);
				b.addTokens({ input: 1e12, output: 1e9 }, 'T1');
				assert.deepStrictEqual([b.stepLimitFor('T1'), b.stepLimitFor('T2'), b.tokenLimitFor('T1'), b.timeLeftMs(), b.reached()], [Infinity, Infinity, undefined, undefined, undefined]);
			}
		});

		test('a time limit of 0 is none, as in the loop', () => {
			const b = new JobBudget({ maxSteps: Infinity, timeLimitMs: 0 });
			assert.deepStrictEqual([b.timeLeftMs(), b.reached()], [undefined, undefined]);
		});
	});

	suite('model turns', () => {
		test('a loop that begins later gets what is left, and its own turns are not taken off twice', () => {
			const b = new JobBudget({ maxSteps: 10 });
			assert.strictEqual(b.stepLimitFor('T1'), 10);
			turns(b, 'T1', 6);
			assert.strictEqual(b.stepLimitFor('T1'), 10, 'alone: the whole limit');
			// T2 counts from 0: 4 of its own turns are left
			assert.strictEqual(b.stepLimitFor('T2'), 4);
			turns(b, 'T2', 3);
			assert.strictEqual(b.stepLimitFor('T2'), 4, 'it made 3 of its 4');
			assert.strictEqual(b.stepLimitFor('T1'), 7, 'it made 6, one is left for both');
			assert.strictEqual(b.reached(), undefined);
			b.addTurn('T1');
			assert.deepStrictEqual([b.stepLimitFor('T1'), b.stepLimitFor('T2'), b.stepLimitFor('T3'), b.reached()], [0, 0, 0, 'max_steps']);
		});

		test('the turns a tool call made itself count', () => {
			const b = new JobBudget({ maxSteps: 10 });
			b.addTurn('T1');
			b.addTurn('T1', 5);
			assert.deepStrictEqual([b.stepLimitFor('T1'), b.stepLimitFor('T2')], [10, 4]);
		});

		test('the limit is asked anew (Agent Central raises it while it builds)', () => {
			let now: number | undefined = 5;
			const b = new JobBudget({ maxSteps: 3, stepLimit: () => now });
			turns(b, 'T1', 5);
			assert.deepStrictEqual([b.stepLimitFor('T1'), b.reached()], [0, 'max_steps']);
			now = 20;
			assert.deepStrictEqual([b.stepLimitFor('T1'), b.stepLimitFor('T2'), b.reached()], [20, 15, undefined]);
			now = undefined;
			assert.deepStrictEqual([b.stepLimitFor('T2'), b.reached()], [0, 'max_steps'], 'undefined: maxSteps');
		});

		test('a limit of 0 lets nothing begin', () => {
			const b = new JobBudget({ maxSteps: 0 });
			assert.deepStrictEqual([b.stepLimitFor('T1'), b.reached()], [0, 'max_steps']);
		});
	});

	suite('tokens', () => {
		test('a loop that begins later gets what is left, and its own tokens are not taken off twice', () => {
			const b = new JobBudget({ maxSteps: Infinity, maxTotalTokens: 10000 });
			assert.strictEqual(b.tokenLimitFor('T1'), 10000);
			b.addTokens({ input: 5000, output: 1000 }, 'T1');
			assert.deepStrictEqual([b.tokenLimitFor('T1'), b.tokenLimitFor('T2')], [10000, 4000]);
			b.addTokens({ input: 2900, output: 100 }, 'T2');
			assert.deepStrictEqual([b.tokenLimitFor('T1'), b.tokenLimitFor('T2'), b.reached()], [7000, 4000, undefined]);
			b.addTokens({ input: 1000, output: 0 }, 'T1');
			assert.deepStrictEqual([b.tokenLimitFor('T1'), b.tokenLimitFor('T2'), b.tokenLimitFor('T3'), b.reached()], [0, 0, 0, 'token_budget']);
		});

		test('cached input counts less, exactly as the loop counts it', () => {
			const b = new JobBudget({ maxSteps: Infinity, maxTotalTokens: 10000 });
			b.addTokens({ input: 5000, output: 0, cached: 4000 }, 'T1');
			// 1000 + 20% of 4000
			assert.strictEqual(b.tokenLimitFor('T2'), 8200);
			assert.strictEqual(b.tokenLimitFor('T1'), 10000);
		});

		test('tokens without a name count for the job: no loop ends before the limit, none goes on after it', () => {
			const b = new JobBudget({ maxSteps: Infinity, maxTotalTokens: 10000 });
			b.addTokens({ input: 6000, output: 0 });
			// they may be its own: with 4000 as the limit a loop that used these 6000 would end now
			assert.deepStrictEqual([b.tokenLimitFor('T1'), b.reached()], [10000, undefined]);
			b.addTokens({ input: 4000, output: 0 });
			assert.deepStrictEqual([b.tokenLimitFor('T1'), b.reached()], [0, 'token_budget']);
		});
	});

	test('what the job used in all, and with which model', () => {
		const b = new JobBudget({ maxSteps: 10 });
		assert.deepStrictEqual(b.total(), { turns: 0, usage: { input: 0, output: 0 }, byModel: {} });
		turns(b, 'T1', 2);
		b.addTurn('T2', 3);
		b.addTokens({ input: 100, output: 10, cached: 60 }, 'T1', 'big');
		b.addTokens({ input: 40, output: 4 }, 'T2', 'small');
		b.addTokens({ input: 5, output: 1 }, 'T2', 'big');
		// a call whose model nobody named still counts for the job
		b.addTokens({ input: 1, output: 1 });
		assert.deepStrictEqual(b.total(), {
			turns: 5, usage: { input: 146, output: 16, cached: 60 },
			byModel: { big: { input: 105, output: 11, cached: 60 }, small: { input: 40, output: 4 } }
		});
	});

	suite('time', () => {
		let clock: sinon.SinonFakeTimers;
		setup(() => { clock = sinon.useFakeTimers({ now: 1_000_000, toFake: ['Date'] }); });
		teardown(() => clock.restore());

		test('a loop gets what is left when it starts; never 0, which the loop would read as no limit', () => {
			const b = new JobBudget({ maxSteps: Infinity, timeLimitMs: 60000 });
			assert.deepStrictEqual([b.timeLeftMs(), b.reached()], [60000, undefined]);
			clock.tick(59999);
			assert.deepStrictEqual([b.timeLeftMs(), b.reached()], [1, undefined]);
			clock.tick(1);
			assert.deepStrictEqual([b.timeLeftMs(), b.reached()], [1, 'timeout']);
			clock.tick(100000);
			assert.deepStrictEqual([b.timeLeftMs(), b.reached()], [1, 'timeout']);
		});

		test('which limit is reached: turns come last, because finished work may still be checked then', () => {
			const b = new JobBudget({ maxSteps: 1, timeLimitMs: 100, maxTotalTokens: 1000 });
			b.addTurn('T1');
			assert.strictEqual(b.reached(), 'max_steps');
			clock.tick(100);
			assert.strictEqual(b.reached(), 'timeout');
			b.addTokens({ input: 1000, output: 0 }, 'T1');
			assert.strictEqual(b.reached(), 'token_budget');
		});
	});

	// the budget with the loop it is made for: every turn costs 1000 tokens
	suite('real loops', () => {
		const provider: IAgentLoopProvider = { providerId: 'custom-openai', model: 'gpt-5.5', apiKey: 'sk-test-1234567890', baseUrl: 'http://127.0.0.1:1/v1' };
		const tools = [{ name: 'look', description: 'read', inputSchema: { type: 'object', properties: {} } }];
		const works: ScriptedReply = { tools: [{ name: 'look', args: {} }], usage: { input: 900, output: 100 }, delayMs: 1 };
		const loop = (b: JobBudget, worker: string, turnsOfWork: number): Promise<IAgentLoopResult> => runAgentLoop(new FakeLlmTransport((_req, n) => n < turnsOfWork ? works : { text: 'The result.', usage: { input: 900, output: 100 }, delayMs: 1 }), { provider, systemPrompt: 'SYS', userMessage: worker, tools, effort: 'default', maxSteps: Infinity, timeLimitMs: b.timeLeftMs() }, {
			invokeTool: async () => ({ text: 'RESULT' }),
			stepLimit: () => b.stepLimitFor(worker),
			tokenLimit: () => b.tokenLimitFor(worker),
			onEvent: e => {
				if (e.kind === 'step_start') {
					b.addTurn(worker);
				} else if (e.kind === 'usage') {
					b.addTokens(e.usage, worker);
				}
			}
		}, CancellationToken.None);

		test('at the same time: together they make exactly the turns of the limit', async () => {
			const b = new JobBudget({ maxSteps: 7 });
			const r = await Promise.all([loop(b, 'T1', 100), loop(b, 'T2', 100), loop(b, 'T3', 100)]);
			assert.deepStrictEqual(r.map(x => x.stopReason), ['max_steps', 'max_steps', 'max_steps']);
			assert.strictEqual(r.reduce((n, x) => n + x.steps, 0), 7);
			assert.ok(r.every(x => x.steps >= 2), JSON.stringify(r.map(x => x.steps)));
		});

		test('one after the other: the later one gets the rest and can use all of it', async () => {
			const b = new JobBudget({ maxSteps: 7 });
			const first = await loop(b, 'T1', 3);
			assert.deepStrictEqual([first.stopReason, first.steps], ['done', 4]);
			const second = await loop(b, 'T2', 2);
			assert.deepStrictEqual([second.stopReason, second.steps], ['done', 3]);
			assert.deepStrictEqual([b.reached(), (await loop(b, 'T3', 1)).steps], ['max_steps', 0]);
		});

		test('tokens: each goes on until the job used its limit', async () => {
			const b = new JobBudget({ maxSteps: Infinity, maxTotalTokens: 6000 });
			const r = await Promise.all([loop(b, 'T1', 100), loop(b, 'T2', 100)]);
			assert.deepStrictEqual(r.map(x => x.stopReason), ['token_budget', 'token_budget']);
			const steps = r.reduce((n, x) => n + x.steps, 0);
			// the last turn of the other one was running when the limit was used up
			assert.ok(steps >= 6 && steps <= 7, String(steps));
		});

		test('a second conversation under the same name never goes past the limit', async () => {
			const b = new JobBudget({ maxSteps: 7, maxTotalTokens: 1e9 });
			assert.strictEqual((await loop(b, 'T1', 3)).steps, 4);
			assert.strictEqual((await loop(b, 'T1', 100)).steps, 3);
		});

		test('the time that is left ends a loop that starts late', async () => {
			const b = new JobBudget({ maxSteps: Infinity, timeLimitMs: 60 });
			assert.strictEqual((await loop(b, 'T1', 1e6)).stopReason, 'timeout');
			// a timer may be a millisecond early
			await timeout(5);
			assert.strictEqual(b.reached(), 'timeout');
			assert.strictEqual((await loop(b, 'T2', 1e6)).stopReason, 'timeout');
		});
	});
});
