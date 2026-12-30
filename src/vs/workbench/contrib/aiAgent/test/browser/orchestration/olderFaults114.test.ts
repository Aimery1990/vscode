/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost, IJobResult } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { cameOutBefore } from '../../../common/orchestration/olderFaults.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

/**
 * The shop: its list and its sum. The list was wrong for an empty name before the work already, and the work has broken the
 * sum. "node shop.js": what each prints, by the files as they are.
 */
const OLD = { 'list.js': 'list', 'sum.js': 'sum' };
const NEW = act(write('list.js', 'list, red'), write('sum.js', 'sum, broken'));
const attempt = (command: string, seconds?: number) => ({ name: TRY_COMMAND_TOOL, args: { command, ...(seconds ? { seconds } : {}) } });
const SHOP = 'node shop.js';
const LIST = { points: [{ from: 'request', point: 'The list is red', cases: ['The list is red'] }] };
const RIGHT = ['1.1', '2.1', '2.2'].map(c => ({ case: c, call: 1, quote: 'red: true' }));
const EMPTY = { case: 'none', what: 'An empty name stops the list', call: 1, quote: 'empty name: TypeError' };
const SUM = { case: 'none', what: 'The sum of 2 and 2 is 5', call: 1, quote: 'sum: 5' };

suite('AI-114 only what was asked for, and what the work broke, is put right', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const print = (b: EngineBench) => `red: ${/red/.test(b.files.get('list.js')!)}\n${/fixed/.test(b.files.get('list.js')!) ? 'empty name: -' : 'empty name: TypeError'}\nsum: ${/broken/.test(b.files.get('sum.js')!) ? 5 : 4}`;
	async function run(script: Omit<IScript, 'work'> & { work?: IScript['work'][string] }, over: Partial<IJobHost> = {}, ms = 10): Promise<{ b: EngineBench; r: IJobResult; ran: string[]; asked: string[] }> {
		const [ran, asked]: [string[], string[]] = [[], []];
		const older = script.older as ((user: string, n: number) => unknown) | undefined;
		const b: EngineBench = disposables.add(new EngineBench({ ...OLD }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: LIST }), ...script,
			older: (user: string, n: number) => { asked.push(user); return (older?.(user, n) ?? { things: [] }) as object; },
			work: { T1: script.work ?? [NEW, say('The list is red.'), act(write('sum.js', 'sum, again')), say('The list is red, and the sum is right.')] }
		}, {
			request: 'Make the list red',
			runCheck: async command => {
				ran.push(`${command}${/red/.test(b.files.get('list.js')!) ? '' : ' (old files)'}`);
				return { exitCode: 0, output: print(b), ms, changed: [] };
			}, ...over
		}));
		return { b, r: await b.run(runOneAi), ran, asked };
	}
	const OLDER = { n: 1, is: 'older', line: 'empty name: TypeError', title: 'An empty name stops the list', how: 'Run node shop.js with an empty name' };

	test('a fault that was there before goes to the user and not into the corrections, what the work broke is put right', async () => {
		const { b, r, ran, asked } = await run({
			look: (_user, n) => n ? { right: RIGHT, wrong: [EMPTY, SUM] } : act(attempt(SHOP)),
			older: () => ({ things: [OLDER, { n: 2, is: 'broken' }] }),
			seenAgain: () => ({ right: [{ n: 1, quote: 'sum: 4' }] })
		}, { knownProblems: async () => [{ ticket: 'SHOP-7', key: 'k7', title: 'An empty name', what: 'It stops.' }] });
		assert.deepStrictEqual(ran.slice(0, 2), [SHOP, `${SHOP} (old files)`]);
		// (what came out before the work stands there for each)
		assert.match(asked[0], /1\. What is wrong: An empty name stops the list\n[^]*from before the work:\nexit_code: 0\nred: false\nempty name: TypeError\nsum: 4\n[^]*2\. What is wrong: The sum of 2 and 2 is 5\n[^]*KNOWN PROBLEMS[^\n]*\n- SHOP-7: An empty name\. It stops\./);
		const back = b.readBy('T1', 2);
		assert.deepStrictEqual([/The sum of 2 and 2 is 5/.test(back), /empty name/i.test(back)], [true, false]);
		assert.strictEqual(r.finalText, 'The list is red, and the sum is right.\n\nAlso found, not repaired (it was wrong before this work too, and the request does not name it):\n- An empty name stops the list');
		assert.deepStrictEqual(r.otherProblems?.map(({ key, ...p }) => [!!key, p]), [[true, { title: 'An empty name stops the list', what: 'An empty name stops the list', howToSee: 'Run node shop.js with an empty name', seen: 'empty name: TypeError' }]]);
		assert.deepStrictEqual(b.story('end'), ['end done']);
	});

	test('what the look came across and calls older itself goes to the user, once the old files show it', async () => {
		const { case: _none, ...seen } = EMPTY;
		const { b, r, ran } = await run({
			work: [act(write('list.js', 'list, red')), say('The list is red.')],
			look: (_user, n) => n ? { right: RIGHT, wrong: [], older: [seen] } : act(attempt(SHOP)),
			older: () => ({ things: [OLDER] })
		});
		assert.deepStrictEqual([b.count('T1'), b.story('end'), ran, r.otherProblems?.map(p => p.title)], [2, ['end done'], [SHOP, `${SHOP} (old files)`], ['An empty name stops the list']]);
		// (his word alone does not do: without that line in what came out before it is put right)
		const not = await run({ look: (_user, n) => n ? { right: RIGHT, older: [{ what: SUM.what, call: 1, quote: SUM.quote }] } : act(attempt(SHOP)), older: () => ({ things: [{ ...OLDER, line: 'sum: 5' }] }), seenAgain: () => ({ right: [{ n: 1, quote: 'sum: 4' }] }) });
		assert.deepStrictEqual([/The sum of 2 and 2 is 5/.test(not.b.readBy('T1', 2)), not.r.otherProblems], [true, undefined]);
	});

	test('all of them were there before: nothing goes back, and it is done', async () => {
		const { b, r } = await run({
			work: [act(write('list.js', 'list, red')), say('The list is red.')],
			look: (_user, n) => n ? { right: RIGHT, wrong: [EMPTY] } : act(attempt(SHOP)),
			older: () => ({ things: [{ ...OLDER, same: 'SHOP-7' }] })
		}, { knownProblems: async () => [{ ticket: 'SHOP-7', key: 'k7', title: 'An empty name', what: 'It stops.' }] });
		assert.deepStrictEqual([b.count('T1'), b.story('end'), r.otherProblems?.map(p => [p.key, p.sameAs])], [2, ['end done'], [['k7', 'SHOP-7']]]);
	});

	test('nothing shows that it was there before: it counts as broken by the work', async () => {
		// (the line does not stand in what was printed before; asked for; no reply that can be read)
		for (const older of [() => ({ things: [{ ...OLDER, line: 'empty name: Error' }] }), () => ({ things: [{ ...OLDER, is: 'asked', words: 'Make the list red' }] }), () => ({ things: [] })]) {
			const { b, r } = await run({ look: (_user, n) => n ? { right: RIGHT, wrong: [EMPTY] } : act(attempt(SHOP)), older });
			assert.deepStrictEqual([/An empty name stops the list/.test(b.readBy('T1', 2)), r.otherProblems, /Also found, not repaired/.test(r.finalText)], [true, undefined, false]);
		}
	});

	test('AnyAgent cannot run it on the old files by itself: the one who tried it is asked once, and may leave it out', async () => {
		// (it takes longer than AnyAgent runs a second time by itself)
		const both = 'node both.js';
		const say2 = (before?: object) => (_user: string, n: number) => n === 0 ? act(attempt(SHOP)) : n === 1 ? { right: RIGHT, wrong: [EMPTY] } : n === 2 && before ? act({ name: TRY_COMMAND_TOOL, args: { command: both, before: true } }) : { wrong: [{ ...EMPTY, case: '3.1', ...(before ? { before } : {}) }] };
		const older = () => ({ things: [OLDER] });
		const shown = await run({ look: say2({ call: 2, quote: 'empty name: TypeError' }), older }, {}, 90_000);
		assert.match(shown.b.readBy('look', 2), /^No case of your list is about these faults:\n- 3\.1 \("An empty name stops the list"\)\nWhat was wrong before the work already/);
		assert.deepStrictEqual([shown.b.count('look'), shown.r.otherProblems?.length, shown.b.count('T1')], [4, 1, 2]);
		const not = await run({ look: say2(), older }, {}, 90_000);
		assert.deepStrictEqual([not.b.count('look'), not.r.otherProblems, not.asked.length], [3, undefined, 0]);
	});

	// ----- a case of the list -----

	const TESTS = 'Every test that passed before the work still passes';
	const list = () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'The list is red', cases: ['The list is red', TESTS] }] } });
	const FAILS = { case: '1.2', what: 'The test of the empty name fails', call: 1, quote: 'empty name: TypeError' };
	const onlyList = [act(write('list.js', 'list, red')), say('The list is red.')];

	test('a case of the list is wrong in what was wrong before the work already: the same', async () => {
		const look = (_user: string, n: number) => n ? { right: RIGHT, wrong: [FAILS] } : act(attempt(SHOP));
		const { b, r, asked } = await run({ list, work: onlyList, look, older: () => ({ things: [OLDER] }) });
		assert.match(asked[0], /1\. What is wrong: The test of the empty name fails\n {3}It was tried for this case: Every test that passed before the work still passes\n/);
		assert.deepStrictEqual([b.count('T1'), b.story('end'), r.otherProblems?.map(p => p.title)], [2, ['end done'], ['An empty name stops the list']]);
		assert.match(r.finalText, /^The list is red\.\n\nAlso found, not repaired [^\n]*\n- An empty name stops the list$/);
		// (the request asks for it: it is put right. The old files print something else: nobody is asked)
		const isAsked = await run({ list, look, older: () => ({ things: [{ ...OLDER, is: 'asked', words: 'Make the list red' }] }) });
		const isNew = await run({ list, look: (_user, n) => n ? { right: RIGHT, wrong: [{ ...FAILS, what: 'The test of the sum fails', quote: 'sum: 5' }] } : act(attempt(SHOP)), older: () => ({ things: [OLDER] }) });
		assert.deepStrictEqual([isAsked, isNew].map(x => [/The test of the (?:empty name|sum) fails/.test(x.b.readBy('T1', 2)), x.asked.length, x.r.otherProblems]), [[true, 1, undefined], [true, 0, undefined]]);
	});

	test('after the corrections a case is wrong in what was wrong before the work: it is no fault of the corrections, and it is told once', async () => {
		const known: string[] = [];
		const { b, r } = await run({
			list, look: (_user, n) => n ? { right: [...RIGHT, { case: '1.2', call: 1, quote: 'sum: 5' }], wrong: [EMPTY, SUM] } : act(attempt(SHOP)),
			older: (user, n) => { known.push(/KNOWN PROBLEMS[^]*/.exec(user)?.[0] ?? ''); return { things: n ? [{ ...OLDER, title: 'It stops for an empty name', same: 'found 1' }] : [OLDER, { n: 2, is: 'broken' }] }; },
			lookAgain: (user, n) => n ? {
				right: [...user.matchAll(/^ {3}(\d+\.\d+) /gm)].map(m => m[1]).filter(id => id !== '1.2').map(id => ({ case: id, call: 1, quote: id.startsWith('1') ? 'red: true' : 'sum: 4' })), wrong: [FAILS]
			} : act(attempt(SHOP))
		});
		assert.deepStrictEqual([b.story('end'), r.otherProblems?.map(p => p.title), known.length > 1 && /- found 1: An empty name stops the list/.test(known[1])], [['end done'], ['An empty name stops the list'], true]);
		assert.strictEqual(r.finalText.match(/empty name/g)?.length, 1);
	});

	test('the very line that shows it came out before the work too', () => {
		const old = 'exit_code: 1\n✖ the 14th of March (1.291792ms)\n✔ the total (0.3ms)\nℹ fail 1';
		// allow-any-unicode-next-line
		assert.deepStrictEqual([['✖ the 14th of March (4.1ms)', false], ['the 14th of March', false], ['✖ the 14th of March (2ms)\n✔ two items (1ms)', true], ['✖ the total (0.3ms)', false], ['✔ two items (1ms)\n✖ the sum', true], ['exit_code: 1\n-', true], ['', true]].map(([quote, isProof]) => cameOutBefore(quote as string, old, isProof as boolean)), [true, true, true, false, false, false, false]);
		// (a command that has to end with 0 did so before the work: the work broke it)
		assert.deepStrictEqual([true, false].map(p => cameOutBefore('total: 5', 'exit_code: 0\ntotal: 5', p)), [false, true]);
	});
});
