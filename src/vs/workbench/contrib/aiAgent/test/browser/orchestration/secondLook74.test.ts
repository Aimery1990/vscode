/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { act, EngineBench, IScript, say, write } from './engineBench.js';

/*
 * AI-74: the first look called a function inside the code. The corrections put the work into another function: the command
 * prints the old value, and work that is right was called wrong. Somebody tries these cases once more the way they are used.
 */
suite('AI-74 what the old commands do not show to be right after the corrections is tried again', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	const [INSIDE, BOARD, HOURS, REST] = ['node inside.js', 'node board.js', 'node hours.js', 'node rest.js'];
	const attempt = (command: string) => ({ name: TRY_COMMAND_TOOL, args: { command } });
	const POINTS = { points: [{ from: 'request', point: 'The board shows the time of a clock', cases: ['A bus at 24:40 is shown as 00:40'] }, { from: 'request', point: 'The hours stay', cases: ['A trip of 25 hours is shown as 25:00'] }, { from: 'request', point: 'The rest stays', cases: ['The rest is as ever'] }] };
	const right = (n: string, call: number, quote: string) => ({ case: n, call, quote });
	/** What the clock function gives, and what the board and the hours show, by the state of the file. */
	const PRINTS: Record<string, Record<string, string>> = {
		first: { [INSIDE]: 'case 1.1: 00:40', [BOARD]: 'case 1.1: 00:40', [HOURS]: 'case 2.1: 01:00' },
		moved: { [INSIDE]: 'case 1.1: 24:40', [BOARD]: 'case 1.1: 00:40', [HOURS]: 'case 2.1: 25:00' },
		spoilt: { [INSIDE]: 'case 1.1: 24:40', [BOARD]: 'case 1.1: 24:40', [HOURS]: 'case 2.1: 25:00' }
	};
	const seenAgain = () => ({ right: [{ n: 1, quote: 'case 2.1: 25:00' }], wrong: [{ n: 2, what: 'A bus at 24:40 is still 24:40', quote: 'case 1.1: 24:40' }] });

	let files: () => ReadonlyMap<string, string>;
	async function run(after: string, more: Partial<IScript> = {}, over: Partial<IJobHost> = {}) {
		const ran: string[] = [];
		const b: EngineBench = disposables.add(new EngineBench({ 'clock.js': 'old' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: POINTS }), seenAgain,
			look: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40'), right('3.1', 3, 'case 3.1: as ever')], wrong: [{ case: '2.1', what: 'A trip of 25 hours is shown as 01:00', call: 2, quote: 'case 2.1: 01:00' }] } : act(attempt(INSIDE), attempt(HOURS), attempt(REST)),
			...more, work: { T1: [act(write('clock.js', 'first')), say('It is done.'), ...(after === 'first' ? [] : [act(write('clock.js', after))]), say('Now the hours are right too.')] }
		}, {
			request: 'Show the time of a clock',
			runCheck: async command => { if (!b.onOldFiles) { ran.push(command); } return { exitCode: 0, output: command === REST ? 'case 3.1: as ever' : PRINTS[b.files.get('clock.js')!]?.[command] ?? 'none', ms: 1000, changed: [] }; }, ...over
		}));
		files = () => b.files;
		const r = await b.run(runOneAi);
		return { b, r, ran, got: b.story('got').slice(-3) };
	}

	test('the work is right, only the function inside gives something else now: tried on the board, it is right, and the run is done', async () => {
		const { b, r, ran, got } = await run('moved', { lookAgain: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40')] } : act(attempt(BOARD)) });
		assert.deepStrictEqual([r.finalText, b.story('end'), got[0], ran], ['Now the hours are right too.', ['end done'], 'got T1/S1/C1 pass', [INSIDE, HOURS, REST, INSIDE, HOURS, REST, INSIDE, BOARD]]);
		// (AI-121: the three ran at the same time, and the one that says something else then once more by itself)
		assert.match(b.store.events.flatMap(e => e.e === 'got' && e.got === 'pass' ? [e.evidence] : []).find(e => e?.includes(BOARD))!, /^case 1\.1: 00:40\n\(The check ran this at [^)]*\)\n\$ node board\.js$/);
		// (only what is not right goes to it, with what was changed, the old command, what that prints now, and what somebody read in it)
		const asked = b.readBy('lookAgain');
		assert.match(asked, /WHAT WAS CHANGED AFTER THE FIRST LOOK ===[^]*-first[^]*\+moved[^]*THESE CASES IN THE FIRST LOOK, AND NOW ===\n1\.1 It was right\.\n {3}Its command:\nnode inside\.js\nIt prints now:\n[^]*case 1\.1: 24:40[^]*\n {3}Somebody who only read this says: A bus at 24:40 is still 24:40[^]*THE LIST ===\n1\. \(request\) The board shows the time of a clock\n {3}1\.1 /);
		assert.doesNotMatch(asked.slice(asked.indexOf('THE LIST')), /2\.1/);
	});

	test('the corrections spoilt it: his own try shows that, and the user reads what is wrong', async () => {
		const { b, r, got } = await run('spoilt', { lookAgain: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'The board shows 24:40', call: 1, quote: 'case 1.1: 24:40' }] } : act(attempt(BOARD)) });
		assert.deepStrictEqual([b.story('end'), got[0]], [['end not_done'], 'got T1/S1/C1 fail']);
		assert.match(r.finalText, /The board shows 24:40/);
	});

	test('called right without a run that shows it: what the old command showed stays', async () => {
		for (const lookAgain of [() => ({ right: [{ case: '1.1' }] }), () => ({ right: [right('1.1', 1, 'case 1.1: 00:40')] }), () => ({ not_tried: [{ case: '1.1', why: 'no way' }] })]) {
			const { b, got } = await run('spoilt', { lookAgain });
			assert.deepStrictEqual([b.story('end'), got[0]], [['end not_done'], 'got T1/S1/C1 fail']);
		}
	});

	test('somebody else who compares does not agree that it is right: not checked', async () => {
		const { b, got } = await run('spoilt', {
			lookAgain: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 24:40')] } : act(attempt(BOARD)),
			compare: user => /Printed: case 1\.1: 24:40/.test(user) ? { other: [{ case: '1.1', why: '24:40 is no time of a clock' }] } : { other: [] }
		});
		assert.deepStrictEqual([got[0], b.story('end')], ['got T1/S1/C1 not_run', ['end done']]);
	});

	test('what has to be as before the work is right again only when a run shows the very same on both', async () => {
		const WHOLE = 'node whole.js';
		// (the corrections changed words nobody had asked for. Called right all the same)
		const words = (state: string) => `case 3.1: the ${state === 'moved' ? 'town' : 'city'} is missing`;
		for (const [command, before, is] of [[REST, true, 'fail'], [REST, false, 'fail'], [WHOLE, false, 'fail'], [WHOLE, true, 'pass']] as const) {
			const { b, got } = await run('moved', {
				list: () => act({ name: LIST_POINTS_TOOL, args: { points: [...POINTS.points.slice(0, 2), { from: 'request', point: 'The rest stays', as_before: ['The rest is as ever'] }] } }),
				look: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40'), right('3.1', 3, words('first'))], wrong: [{ case: '2.1', what: 'A trip of 25 hours is shown as 01:00', call: 2, quote: 'case 2.1: 01:00' }] } : act(attempt(INSIDE), attempt(HOURS), { name: TRY_COMMAND_TOOL, args: { command: REST, before: true } }),
				seenAgain: () => ({ right: [{ n: 1, quote: 'case 2.1: 25:00' }], wrong: [{ n: 2, what: 'It is still 24:40', quote: 'case 1.1: 24:40' }, { n: 3, what: 'The words are others now', quote: words('moved') }] }),
				lookAgain: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40'), right('3.1', 2, command === REST ? words('moved') : 'case 3.1: 7 lines')] } : act(attempt(BOARD), { name: TRY_COMMAND_TOOL, args: { command, before } })
			}, { runCheck: async c => { const state = files().get('clock.js')!; return { exitCode: 0, output: c === REST ? words(state) : c === WHOLE ? 'case 3.1: 7 lines' : PRINTS[state]?.[c] ?? 'none', ms: 1000, changed: [] }; } });
			assert.deepStrictEqual([got, b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 pass', `got T1/S1/C3 ${is}`], [is === 'pass' ? 'end done' : 'end not_done']], `${command}, before: ${before}`);
		}
	});

	// AI-132
	const unchecked = (over: Partial<IScript>) => run('moved', {
		look: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40')], wrong: [{ case: '2.1', what: 'A trip of 25 hours is shown as 01:00', call: 2, quote: 'case 2.1: 01:00' }], not_tried: [{ case: '3.1', why: 'the page did not open' }] } : act(attempt(INSIDE), attempt(HOURS)),
		seenAgain: () => ({ right: [{ n: 1, quote: 'case 2.1: 25:00' }, { n: 2, quote: 'case 1.1: 24:40' }] }), ...over
	});

	test('what the first look could not check is tried once more after the corrections, also when nothing else is open', async () => {
		const { b, r, ran, got } = await unchecked({ lookAgain: (_user, n) => n ? { right: [right('3.1', 1, 'case 3.1: as ever')] } : act(attempt(REST)) });
		assert.deepStrictEqual([got, b.count('lookAgain'), ran.filter(c => c === REST).length, b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 pass'], 2, 1, ['end done']]);
		assert.match(b.readBy('lookAgain'), /AND NOW ===\n3\.1 It was not checked\. Why: [^\n]*the page did not open\n/);
		assert.doesNotMatch(r.finalText, /Not checked/);
	});

	test('it shows that one of them is wrong: the run is not done, and the user reads it', async () => {
		const { b, r, got } = await unchecked({ lookAgain: (_user, n) => n ? { wrong: [{ case: '3.1', what: 'The rest is gone', call: 1, quote: 'case 3.1: as ever' }] } : act(attempt(REST)) });
		assert.deepStrictEqual([got[2], b.story('end')], ['got T1/S1/C3 fail', ['end not_done']]);
		assert.match(r.finalText, /The first check could not try this\. After the corrections: The rest is gone/);
		assert.ok(b.store.events.some(e => e.e === 'judge' && /1 case that could not be checked before is wrong$/.test(e.why)));
	});

	test('it does not show that one either: not checked as before, with the same reason, and nobody tries a third time', async () => {
		for (const last of [{ not_tried: [{ case: '3.1', why: 'no way' }] }, { right: [{ case: '3.1' }] }]) {
			const { b, r, got } = await unchecked({ lookAgain: (_user, n) => n ? last : act(attempt(BOARD)) });
			assert.deepStrictEqual([got[2], b.story('end')], ['got T1/S1/C3 not_run', ['end done']]);
			assert.match(r.finalText, /Not checked:[^]*the page did not open/);
			assert.strictEqual(b.store.events.filter(e => e.e === 'asks' && /^try again/.test(e.what)).length, 1);
		}
	});

	test('a verdict that does not count stands in the run log with its line and the reason, each once', async () => {
		const notes = async (more: Partial<IScript>) => (await unchecked(more)).b.events.flatMap(({ event }) => event.kind === 'notice' && /do not count/.test(event.text) ? [event.text] : []);
		const look = (line: string): Partial<IScript> => ({ look: (_user, n) => n ? { right: [right('1.1', 1, line)], wrong: [{ case: '2.1', what: 'It is 01:00', call: 2, quote: 'case 2.1: 01:00' }], not_tried: [{ case: '3.1', why: 'no way' }] } : act(attempt(INSIDE), attempt(HOURS)), lookAgain: () => ({}) });
		assert.deepStrictEqual(await notes({ ...look('clock: 00:41'), compare: () => ({ other: [] }) }), ['These verdicts of the check do not count:\n1.1 right, call 1, "clock: 00:41": the line stands in nothing that came out of your calls']);
		assert.deepStrictEqual(await notes({ ...look('case 1.1: 00:40'), compare: () => ({ other: [{ case: '1.1', why: 'it is a day too late' }] }) }), ['These verdicts of the check do not count:\n1.1 right, call 1, "case 1.1: 00:40": whoever compared reads something else in it: it is a day too late']);
		assert.deepStrictEqual(await notes({ ...look('case 1.1: 00:40'), compare: () => ({ other: [] }) }), []);
	});

	test('nobody tries again when all is right after the corrections, when nothing was changed, and without commands', async () => {
		const all = { seenAgain: () => ({ right: [{ n: 1, quote: 'case 2.1: 25:00' }, { n: 2, quote: 'case 1.1: 24:40' }] }) };
		assert.deepStrictEqual([(await run('moved', all)).b.count('lookAgain'), (await run('first')).b.count('lookAgain'), (await run('moved', { look: () => ({ wrong: [{ case: '2.1', what: 'It is 01:00' }] }) }, { runCheck: undefined })).b.count('lookAgain')], [0, 0, 0]);
	});

	// AI-147
	const allRight = (notTried: object[] = [{ case: '3.1', why: 'the page did not open' }]): Partial<IScript> => ({
		look: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40'), right('2.1', 2, 'case 2.1: 25:00')], not_tried: notTried } : act(attempt(INSIDE), attempt(HOURS))
	});
	const prints = (rest: (state: string) => string): Partial<IJobHost> => ({ runCheck: async c => ({ exitCode: 0, output: c === REST ? rest(files().get('clock.js')!) : c === HOURS ? 'case 2.1: 25:00' : 'case 1.1: 00:40', ms: 1000, changed: [] }) });

	test('nothing is wrong: what could not be checked is tried once more right away, also what the check said nothing of', async () => {
		for (const notTried of [undefined, []]) {
			const { b, r, got } = await run('first', { ...allRight(notTried), lookAgain: (_user, n) => n ? { right: [right('3.1', 1, 'case 3.1: as ever')] } : act(attempt(REST)) }, prints(() => 'case 3.1: as ever'));
			assert.deepStrictEqual([got, b.count('lookAgain'), b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 pass'], 2, ['end done']]);
			assert.doesNotMatch(r.finalText, /Not checked/);
		}
	});

	test('the second one shows a fault: it goes back to the one who did the work, and the corrected work is tried', async () => {
		const rest = (state: string) => state === 'moved' ? 'case 3.1: as ever' : 'case 3.1: it is gone';
		const replies = (is: 'right' | 'wrong') => (_user: string, n: number) => n % 2 === 0 ? act(attempt(REST)) : n === 1 || is === 'wrong' ? { wrong: [{ case: '3.1', what: 'The rest is gone', call: 1, quote: 'case 3.1: it is gone' }] } : { right: [right('3.1', 1, 'case 3.1: as ever')] };
		const good = await run('moved', { ...allRight(), lookAgain: replies('right') }, prints(rest));
		assert.match(good.b.readBy('T1'), /The rest is gone/);
		assert.deepStrictEqual([good.got, good.b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 pass', 'got T1/S1/C3 pass'], ['end done']]);
		// (nothing was changed: it is wrong still)
		const bad = await run('first', { ...allRight(), lookAgain: replies('wrong') }, prints(rest));
		assert.deepStrictEqual([bad.got[2], bad.b.story('end')], ['got T1/S1/C3 fail', ['end not_done']]);
	});

	test('it does not show it either: not checked with the first reason, and nobody tries a third time', async () => {
		const { b, r, got } = await run('first', allRight());
		assert.deepStrictEqual([got[2], b.store.events.filter(e => e.e === 'asks' && /^try again/.test(e.what)).length], ['got T1/S1/C3 not_run', 1]);
		assert.match(r.finalText, /Not checked:[^]*the page did not open/);
	});

	test('something is wrong and nothing was changed for it: what could not be checked is tried once more all the same', async () => {
		const { got, b } = await run('first', {
			look: (_user, n) => n ? { right: [right('1.1', 1, 'case 1.1: 00:40')], wrong: [{ case: '2.1', what: 'It is 01:00', call: 2, quote: 'case 2.1: 01:00' }], not_tried: [{ case: '3.1', why: 'the page did not open' }] } : act(attempt(INSIDE), attempt(HOURS)),
			lookAgain: (_user, n) => n ? { right: [right('3.1', 1, 'case 3.1: as ever')] } : act(attempt(REST))
		});
		assert.deepStrictEqual([got, b.count('lookAgain')], [['got T1/S1/C1 pass', 'got T1/S1/C2 fail', 'got T1/S1/C3 pass'], 2]);
	});
});
