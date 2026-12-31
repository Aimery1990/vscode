/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

/**
 * Seen in a real run: the page was repaired, and the work brought a new, small fault that the corrections did not put right.
 * The card was "Failed", and nobody made a ticket of it.
 */
suite('CI-320 the work is done when what was asked for is right', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const SHOP = 'node page.js';
	const STAYS = 'What was right before stays right';
	const attempt = () => act({ name: TRY_COMMAND_TOOL, args: { command: SHOP } });
	const JUMP = { what: 'The page jumps while a clip is made', call: 1, quote: 'clip: jumps' };
	const scroll = { case: '1.1', call: 1, quote: 'scroll: stays' };
	/** The case AnyAgent adds: what the request does not speak of is as before. */
	const ever = { ...scroll, case: '2.1' };
	const small = { n: 1, is: 'small', why: 'The user scrolls back.', title: 'The page jumps while a clip is made', how: 'Type while a clip is made' };

	/** The work repairs the scroll and breaks the clip, and its correction does not help. `cases`: of the list. */
	async function run(script: Omit<IScript, 'work' | 'list'>, cases: string[] = ['The page stays where it is'], fault: object = { case: 'none', ...JUMP }) {
		const asked: string[] = [];
		const left = script.left as ((user: string) => object) | undefined;
		const b: EngineBench = disposables.add(new EngineBench({ 'page.js': 'jumps' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'The page stays where it is', cases }] } }),
			look: (_user, n) => n ? { right: [scroll, ever], wrong: [fault] } : attempt(),
			seenAgain: () => ({ wrong: [{ n: 1, what: JUMP.what, quote: JUMP.quote }] }),
			lookAgain: (user, n) => n ? { right: [], wrong: [{ case: /^ {3}(\d+\.\d+) /m.exec(user)?.[1], what: JUMP.what, call: 1, quote: JUMP.quote }] } : attempt(),
			...script, left: (user: string) => { asked.push(user); return left?.(user) ?? { things: [] }; },
			work: { T1: [act(write('page.js', 'stays')), say('The page stays.'), act(write('page.js', 'stays, again')), say('The page stays where it is.')] }
		}, {
			request: `The page stays where it is. ${STAYS}.`,
			runCheck: async () => ({ exitCode: 0, output: `scroll: ${/stays/.test(b.files.get('page.js')!) ? 'stays' : 'jumps'}\nclip: ${/stays/.test(b.files.get('page.js')!) ? 'jumps' : 'stays'}`, ms: 10, changed: [] })
		}));
		return { b, r: await b.run(runOneAi), asked };
	}

	test('a small new fault is left: done, and it goes to the user as one of this run', async () => {
		const { b, r, asked } = await run({ left: () => ({ things: [small] }) });
		assert.strictEqual(asked.length, 1, 'asked once, after the corrections');
		assert.match(asked[0], /THE THINGS\n1\. What is wrong: The page jumps while a clip is made[^]*The line that shows it now: clip: jumps\n/);
		assert.strictEqual(b.store.job.tasks[0].steps[0].state, 'accepted', 'without a condition');
		assert.deepStrictEqual([b.story('end'), r.stopReason, r.otherProblems?.map(({ title, howToSee, seen, byThisRun }) => ({ title, howToSee, seen, byThisRun }))],
			[['end done'], 'done', [{ title: small.title, howToSee: small.how, seen: 'clip: jumps', byThisRun: true }]]);
		assert.strictEqual(r.finalText, 'The page stays where it is.\n\nNew problem found (it came with this work, and what you asked for is right without it):\n- The page jumps while a clip is made\n\nWhat your request does not name was not run again. The changes were read for faults.');
	});

	test('it falls under a sentence that is said of everything: done as well', async () => {
		const { b, r, asked } = await run({ left: () => ({ things: [small] }) }, ['The page stays where it is', STAYS], { case: '1.2', ...JUMP });
		assert.match(asked[0], new RegExp(`It was tried for this case: ${STAYS}`));
		assert.deepStrictEqual([b.story('end'), r.otherProblems?.length], [['end done'], 1]);
	});

	test('it was found for the case AnyAgent adds itself: done as well', async () => {
		const { b, r } = await run({ look: (_user, n) => n ? { right: [scroll], wrong: [{ case: '2.1', ...JUMP }] } : attempt(), left: () => ({ things: [small] }) });
		assert.deepStrictEqual([b.story('end'), b.store.job.tasks[0].steps[0].state, r.otherProblems?.length], [['end done'], 'accepted', 1]);
	});

	test('a serious one: not done, and it goes to the user too', async () => {
		const { b, r } = await run({ left: () => ({ things: [{ ...small, is: 'serious' }] }) });
		assert.deepStrictEqual([b.story('end'), r.stopReason, r.otherProblems?.map(p => p.byThisRun)], [['end not_done'], 'no_progress', [true]]);
	});

	test('asked for, or nobody can tell: not done, as before', async () => {
		for (const left of [() => ({ things: [{ n: 1, is: 'asked', words: 'The page stays where it is' }] }), () => ({ things: [] }), () => ({ other: 1 })]) {
			const { b, r } = await run({ left });
			assert.deepStrictEqual([b.story('end'), r.otherProblems], [['end not_done'], undefined]);
		}
	});

	test('something that was asked for was not checked: the end is as before, and the small fault goes to the user', async () => {
		const unchecked = { right: [scroll, ever], wrong: [{ case: 'none', ...JUMP }], not_tried: [{ case: '1.2', why: 'no second window' }] };
		const { b, r } = await run({ look: (_user, n) => n ? unchecked : attempt(), left: () => ({ things: [small] }) }, ['The page stays where it is', 'In a second window too']);
		assert.deepStrictEqual([b.store.job.requirements[0].state, b.store.job.tasks[0].steps[0].state, /Not checked:\n- In a second window too/.test(r.finalText), r.otherProblems?.length], ['open', 'unproven', true, 1]);
	});
});
