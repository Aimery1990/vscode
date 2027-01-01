/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, say, write } from './engineBench.js';

suite('AI-133 a command of the check that was stopped', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	async function run(command: string): Promise<{ got: string[]; compared: string; back: string }> {
		const b: EngineBench = disposables.add(new EngineBench({ 'weight.js': '1' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'The weight is in kilos', cases: ['2000g gives 2', '500g gives 0.5'] }] } }),
			work: { T1: [act(write('weight.js', '2')), say('The weight is in kilos.')] },
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'case 1.1: 2000g -> 2' }, { case: '1.2', call: 1, quote: 'case 1.2: 500g -> 0.5' }] } : act({ name: TRY_COMMAND_TOOL, args: { command } })
		}, {
			request: 'Give the weight in kilos',
			runCheck: async () => ({ exitCode: 1, timedOut: true, output: 'case 1.1: 2000g -> 2\ncase 1.2: 500g -> 0.5', ms: 120_000, changed: [] })
		}));
		await b.run(runOneAi);
		return { got: b.story('got'), compared: b.count('compare') ? b.readBy('compare') : '', back: b.count('look') > 2 ? b.readBy('look', 2) : '' };
	}

	test('what it had printed for a case counts, the line it was stopped in does not, and whoever compares knows that it did not end', async () => {
		const { got, compared, back } = await run('node /tmp/p.mjs; node src/cli.js');
		assert.deepStrictEqual(got.map(g => g.split(' ').slice(-2).join(' ')), ['T1/S1/C1 pass', 'T1/S1/C2 not_run']);
		assert.match(compared, /case 1\.1: 2000g -> 2\n {3}\(That command did not come to its end: it was stopped after \d+ seconds\. Only what it had printed until then is true\./);
		assert.match(back, /- 1\.2: this line of call 1 does not show it: [^]*do not run it a third time/);
	});

	test('a test of the project that was stopped shows that nothing is right', async () => {
		const { got, compared } = await run('npm test');
		assert.deepStrictEqual([got.map(g => g.split(' ').at(-1)), compared], [['not_run', 'not_run'], '']);
	});
});
