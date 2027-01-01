/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost, IJobResult } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { evidenceFor } from '../../../common/orchestration/evidence.js';
import { cameOutBefore, printsItself, usesNewFile } from '../../../common/orchestration/olderFaults.js';
import { LIST_POINTS_TOOL, REST_WAS_READ, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

/**
 * The shop: its list and its sum. The list was wrong for an empty name before the work already, and the work has broken the
 * sum. "node shop.js": what each prints, by the files as they are.
 */
const OLD = { 'list.js': 'list', 'sum.js': 'sum' };
const NEW = act(write('list.js', 'list, red'), write('sum.js', 'sum, broken'));
const attempt = (command: string, seconds?: number) => ({ name: TRY_COMMAND_TOOL, args: { command, ...(seconds ? { seconds } : {}) } });
const SHOP = 'node shop.js';
const LIST = { points: [{ from: 'request', point: 'The list is red', cases: ['The list is red'] }, { from: 'request', point: 'The rest stays', cases: ['The list shows its names', 'The sum shows its number'] }] };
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
		assert.strictEqual(r.finalText, 'The list is red, and the sum is right.\n\nAlso found, not repaired (it was wrong before this work too, and the request does not name it):\n- An empty name stops the list\n\n' + REST_WAS_READ);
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
		assert.match(r.finalText, /^The list is red\.\n\nAlso found, not repaired [^\n]*\n- An empty name stops the list\n\nWhat your request does not name was not run again\./);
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

	// ----- a run that has changed nothing, or only made new files -----

	test('the work was done already and nothing was changed: what is wrong was there before it, unless what it ran has broken it', async () => {
		const done = { ...OLD, 'list.js': 'list, red' };
		const look = (_user: string, n: number) => n ? { right: RIGHT, wrong: [EMPTY] } : act(attempt(SHOP));
		const of = async (older: IScript['older'], work = [say('The list is red already.')]) => {
			const [ran, asked]: [string[], string[]] = [[], []];
			const b: EngineBench = disposables.add(new EngineBench({ ...done }, {
				bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: LIST }), look, older: (user: string, n: number) => { asked.push(user); return (older as (u: string, n: number) => object)(user, n); }, work: { T1: [...work, say('The list is red.')] }
			}, { request: 'Make the list red', runCheck: async command => { ran.push(command); return { exitCode: 0, output: print(b), ms: 10, changed: [] }; } }));
			return { b, r: await b.run(runOneAi), ran, asked };
		};
		const { b, r, ran, asked } = await of(() => ({ things: [OLDER] }));
		// (there are no other files it could run on)
		assert.deepStrictEqual([ran, b.count('T1'), b.story('end'), r.otherProblems?.map(p => p.title)], [[SHOP], 1, ['end done'], ['An empty name stops the list']]);
		assert.match(asked[0], /THE WORK HAS CHANGED NO FILE[^\n]*What the work ran and did, beside reading:\n\(nothing\)\n[^]*What it prints, on files the work has not changed:\nexit_code: 0\nred: true\nempty name: TypeError/);
		const broken = await of(() => ({ things: [{ n: 1, is: 'broken' }] }));
		assert.deepStrictEqual([/An empty name stops the list/.test(broken.b.readBy('T1', 1)), broken.r.otherProblems], [true, undefined]);
	});

	test('the work has only made new files: what shows a fault runs without them too', async () => {
		const { b, r, ran } = await run({ work: [act(write('red.css', 'red')), say('The list is red.')], look: (_user, n) => n ? { right: RIGHT, wrong: [EMPTY] } : act(attempt(SHOP)), older: () => ({ things: [OLDER] }) }, {});
		assert.deepStrictEqual([ran.length, b.count('T1'), r.otherProblems?.map(p => p.title)], [2, 2, ['An empty name stops the list']]);
	});

	test('the line of the old files is given for a fault that is still there: the same line of the finished work counts', () => {
		const call = { no: 3, what: 'node --test', isCommand: true, runs: true, at: 0, ms: 1, old: 'exit_code: 1\n\u2716 the 14th of March (1.19ms)\nsum: 4\ntook 12 ms', text: 'exit_code: 1\n\u2716 the 14th of March (2.47ms)\nsum: 5\ntook 900 ms' };
		const by = (quote: string, isRight = false) => { const e = evidenceFor({ call: 3, quote }, [call], { isFact: false, isRight }); return typeof e === 'string' ? e : e.quote; };
		assert.deepStrictEqual([by('\u2716 the 14th of March (1.19ms)'), by('sum: 5')], ['\u2716 the 14th of March (2.47ms)', 'sum: 5']);
		// (another value is another line, also a time the program itself has measured)
		assert.deepStrictEqual([by('sum: 4', true), by('took 12 ms', true)].map(w => /^the line came out of the old files/.test(w)), [true, true]);
		assert.match(by('sum: 9'), /stands in nothing/);
	});

	test('after the corrections the very line that showed a fault is there again, and is called right: that is asked once', async () => {
		for (const [then, end] of [[{ wrong: [{ n: 1, what: 'The sum is 5 still', quote: 'sum: 5' }] }, 'fail'], [{ right: [{ n: 1, quote: 'sum: 5' }] }, 'pass']] as const) {
			const { b } = await run({
				work: [NEW, say('The list is red.'), act(write('list.js', 'list, red, too')), say('The list is red, and the sum was right.')],
				look: (_user, n) => n ? { right: RIGHT, wrong: [SUM] } : act(attempt(SHOP)), older: () => ({ things: [{ n: 1, is: 'broken' }] }),
				seenAgain: (_user, n) => n ? then : { right: [{ n: 1, quote: 'sum: 5' }] }, lookAgain: () => ({})
			});
			assert.match(b.readBy('seenAgain'), /1\. \(output 1\)\n {3}Must be gone, whoever has caused it: The sum of 2 and 2 is 5\n/);
			assert.match(b.readBy('seenAgain', 1), /^Nothing shows these verdicts:\n- 1: before the corrections this very line showed what goes wrong\./);
			assert.strictEqual(b.story('got').filter(g => / T1\/S1\/C4 /.test(g)).at(-1), `got T1/S1/C4 ${end}`);
		}
	});

	// ----- AI-134: what the old files cannot tell -----

	test('a line that the command prints itself does not show that a fault was there before: it is put right', async () => {
		const own = `for p in "! grep -q 'namesOnce' list.js && printf 'case 3.1: every name comes twice\\n'"; do eval "$p"; done; ${SHOP}`;
		const line = 'case 3.1: every name comes twice';
		const twice = { case: 'none', what: 'Every name comes twice', call: 1, quote: line };
		const { b, r, asked } = await run({
			look: (_user, n) => n ? { right: RIGHT, wrong: [twice] } : act(attempt(own)), older: () => ({ things: [{ ...OLDER, line }] })
		}, { runCheck: async () => ({ exitCode: 0, output: `${line}\nred: true`, ms: 10, changed: [] }) });
		assert.deepStrictEqual([asked.length > 0, /Every name comes twice/.test(b.readBy('T1', 2)), r.otherProblems], [true, true, undefined]);
	});

	test('a fault shown with a file that the work has made is a fault of the work: nobody is asked', async () => {
		const shop = 'node out/red.js';
		const of = (file: string) => run({
			work: [act(write('list.js', 'list, red'), write(file, 'red')), say('The list is red.'), act(write(file, 'red, again')), say('The list is red.')],
			look: (_user, n) => n ? { right: RIGHT, wrong: [EMPTY] } : act(attempt(shop)), older: () => ({ things: [OLDER] }), seenAgain: () => ({ right: [{ n: 1, quote: 'red: true' }] })
		});
		const [made, other] = [await of('out/red.ts'), await of('out/blue.ts')];
		assert.deepStrictEqual([made, other].map(x => [x.asked.length, /An empty name stops the list/.test(x.b.readBy('T1', 2)), x.r.otherProblems?.length]), [[0, true, undefined], [1, false, 1]]);
	});

	test('which lines a command prints itself, and which new files it uses', () => {
		const line = 'case 1.1: the sum is 5';
		const own = [`! grep -q sum a.js && printf '${line}\\n'`, `echo "${line}"`, `for p in "! grep -q sum a.js && printf '${line}\\n'"; do eval "$p"; done`, `python3 -c "print('${line}')"`, `node -e "console.log('${line}')"`];
		const seen = [SHOP, `node shop.js | grep '${line}'`, `node shop.js | grep -o "${line}"`, `node -e "console.log('case 1.1: the sum is ' + sum(2, 2))"`];
		assert.deepStrictEqual([own, seen].map(all => all.map(c => printsItself(c, line))), [own.map(() => true), seen.map(() => false)]);
		const made = ['/w/src/reader/browser/material.ts', 'check/facts.json'];
		const uses = ['node out/reader/browser/material.js', 'grep -c x src/reader/browser/material.ts', 'cd browser && node ./material.js', 'cat check/facts.json'];
		const not = ['node out/chat/common/material.js', 'node browser/material_old.js', 'node browser/rawmaterial.js', 'cat results/facts.json', SHOP];
		assert.deepStrictEqual([uses, not].map(all => all.map(c => usesNewFile(c, made))), [uses.map(() => true), not.map(() => false)]);
	});

	test('the very line that shows it came out before the work too', () => {
		const old = 'exit_code: 1\n✖ the 14th of March (1.291792ms)\n✔ the total (0.3ms)\nℹ fail 1';
		// allow-any-unicode-next-line
		assert.deepStrictEqual([['✖ the 14th of March (4.1ms)', false], ['the 14th of March', false], ['✖ the 14th of March (2ms)\n✔ two items (1ms)', true], ['✖ the total (0.3ms)', false], ['✔ two items (1ms)\n✖ the sum', true], ['exit_code: 1\n-', true], ['', true]].map(([quote, isProof]) => cameOutBefore(quote as string, old, isProof as boolean)), [true, true, true, false, false, false, false]);
		// (a command that has to end with 0 did so before the work: the work broke it)
		assert.deepStrictEqual([true, false].map(p => cameOutBefore('total: 5', 'exit_code: 0\ntotal: 5', p)), [false, true]);
	});
});
