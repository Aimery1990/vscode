/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { historyLine } from '../../../common/orchestration/jobText.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { readPointCheck, readPoints } from '../../../common/orchestration/jobPrompts.js';
import { numberedPoints } from '../../../common/orchestration/textParts.js';
import { act, EngineBench, IScript, planOf, pointsOf, proof, read, say, write } from './engineBench.js';

/* AI-07: the finished work is read against every numbered point of a long document, and only what a command shows counts. */

const WORDS = ['red', 'big', 'round', 'soft', 'warm', 'light', 'cheap', 'new', 'dry', 'loud'];
/** Ten rules; the plan asks only for the first one. */
const RULES = `# Rules\n\n${WORDS.map((w, i) => `${i + 1}. a.txt says ${w}.`).join('\n')}\n`;
const ALL = WORDS.join(' ');
const wrong = (n: number, more: object = {}) => ({ n, state: 'wrong', why: `The word ${WORDS[n - 1]} is not there`, example: 'none', command: `has a.txt ${WORDS[n - 1]}`, ...more });
/** Says of each point what is so: wrong when its word is not in the file as it was shown. */
const honest = (user: string) => ({ points: pointsOf(user).map(n => new RegExp(`=== FILE a\\.txt[^]*?\\b${WORDS[n - 1]}\\b[^]*?===`).test(user) ? { n, state: 'right', why: 'It is there' } : wrong(n)) });

suite('AI-07 the finished work against the points of a document', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = (script: IScript, over: Partial<IJobHost> = {}, files: Record<string, string> = {}, earlier?: readonly JobEvent[]) => disposables.add(new EngineBench({ 'rules.md': RULES, ...files }, script, {
		request: 'Do what rules.md says', gather: async () => [{ kind: 'file', name: 'rules.md', text: RULES }], ...over
	}, earlier));

	test('rules no line of the plan asks for are found, corrected, and read once more; what the commands showed are the tests', async () => {
		const b = bench({
			points: honest,
			work: { T1: [act(write('a.txt', 'red round soft warm light cheap new dry')), say('It is red.')], T2: [act(write('a.txt', ALL)), say('Both words are there.')] }
		});
		const r = await b.run();
		const t = r.job.tasks[1];
		assert.deepStrictEqual([r.stopReason, b.files.get('a.txt'), r.job.tasks.length, t.title, t.doneWhen, t.serves], ['done', ALL, 2, 'Put right: 2. a.txt says big.; 10. a.txt says loud.', ['2. a.txt says big.', '10. a.txt says loud.'], ['R1']]);
		assert.deepStrictEqual(b.story('reading'), [
			'10 points of rules.md read: 2. a.txt says big. (The word big is not there); 10. a.txt says loud. (The word loud is not there)', '2 points of rules.md read: all right'
		]);
		assert.deepStrictEqual([b.count('scope'), b.count('points'), b.count('cases')], [1, 3, 1], 'two calls for ten points, one for the two; nobody writes a test for what a command showed');
		assert.deepStrictEqual(t.steps[0].cases.filter(c => c.how === 'command').map(c => [c.covers, c.command, c.before?.got]), [['2. a.txt says big.', 'has a.txt big', 'fail'], ['10. a.txt says loud.', 'has a.txt loud', 'fail']]);
		assert.ok(b.readBy('T2', 0).includes('The word loud is not there') && b.readBy('T2', 0).includes('the words of the document decide'), b.readBy('T2', 0));
	});

	test('a point named wrong that its command does not show is asked for once more, and only what is shown is worked on', async () => {
		const b = bench({
			points: (user, n) => user.includes('=== NOT SHOWN YET') ? { points: pointsOf(user).filter(p => user.includes(`[${p}] You said`)).map(p => p === 7 ? wrong(7) : p === 8 ? { n: 8, state: 'right', why: 'I was wrong' } : wrong(p, { command: 'has a.txt red' })) }
				: pointsOf(user).length === 1 ? honest(user) : { points: pointsOf(user).map(p => p === 3 ? wrong(3, { command: undefined }) : p === 7 || p === 8 ? wrong(p, { command: 'has a.txt red' }) : { n: p, state: n > 2 ? 'right' : 'unsure', why: 'Not seen' }) },
			work: { T1: [act(write('a.txt', ALL.replace('cheap', ''))), say('It is red.')], T2: [act(write('a.txt', ALL)), say('It is cheap now.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks[1].doneWhen], ['done', ['7. a.txt says cheap.']]);
		const again = b.asked.filter(a => a.by === 'points' && a.text.includes('NOT SHOWN YET')).map(a => a.text.slice(a.text.indexOf('=== NOT SHOWN YET')));
		assert.ok(again.some(t => t.includes('[3] You said it is wrong: The word round is not there') && t.includes('You gave no command')), again.join('\n'));
		assert.ok(again.some(t => t.includes('Your command: has a.txt red\nIt did not show it. It ended with exit code 0. It printed:\nok')), again.join('\n'));
		assert.deepStrictEqual(b.story('note').filter(n => n.includes('Verifier thinks')), ['note: The Verifier thinks that this point of rules.md is not done as it says, but no command showed it: 3. a.txt says round. (The word round is not there)']);
	});

	test('only the points that were asked for are read, and none of a document that is only named', async () => {
		const some = bench({ scope: () => ({ points: [1, '[2]', 99], why: 'Only the first two' }), work: { T1: [act(write('a.txt', 'red big')), say('Done.')] } });
		await some.run();
		assert.deepStrictEqual(some.story('reading'), ['2 points of rules.md read: all right']);

		const none = bench({ scope: () => ({ points: [], why: 'It is only named' }), work: { T1: [act(write('a.txt', 'red')), say('Done.')] } });
		const r = await none.run();
		assert.deepStrictEqual([r.stopReason, none.count('points'), r.job.readings.map(x => x.points)], ['done', 0, [0]]);
	});

	test('the points of the request itself are read without asking which; a short list and an answer without changes are not gone through', async () => {
		const own = bench({ points: honest, work: { T1: [act(write('a.txt', ALL)), say('Done.')] } }, { request: `Write a.txt:\n${WORDS.map((w, i) => `${i + 1}) a.txt says ${w}`).join('\n')}`, gather: async () => [] });
		await own.run();
		assert.deepStrictEqual([own.count('scope'), own.story('reading')], [0, ['10 points of the request read: all right']]);

		const short = bench({ work: { T1: [act(write('a.txt', 'red')), say('Done.')] } }, { gather: async () => [{ kind: 'file', name: 'rules.md', text: RULES.split('\n').slice(0, 9).join('\n') }] });
		await short.run();
		const answer = bench({ check: user => ({ results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It names them', evidence: 'ten words' })), false_claim: '', wrong_language: false }), planner: () => planOf([{ title: 'Say what rules.md asks for', output: 'answer', done_when: ['it names the words'], changes: [] }]), work: { T1: [act(read('rules.md')), say('They ask for ten words.')] } });
		const r = await answer.run();
		assert.deepStrictEqual([short.count('scope') + short.count('points'), r.error ?? r.stopReason, answer.count('scope') + answer.count('points')], [0, 'done', 0]);
	});

	test('a point that is still wrong after two tasks stays open and is told; Continue reads only it again', async () => {
		// (each reading finds another case of the same point)
		const louder = (n: number) => 'loud' + '!'.repeat(n);
		const b: EngineBench = bench({
			points: user => ({ points: pointsOf(user).map(p => p === 10 ? wrong(10, { command: `has a.txt ${louder(b.store.job.tasks.length)}` }) : { n: p, state: 'right', why: 'It is there' }) }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act(write('a.txt', `red ${louder(1)}`)), say('It is loud.')], T3: [act(write('a.txt', `red ${louder(2)}`)), say('It is louder.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks.length, r.job.readings.map(x => x.points), r.job.requirements.map(q => [q.state, q.missing])], ['no_progress', 3, [10, 1, 1], [['partly', '10. a.txt says loud. (The word loud is not there)']]]);
		assert.ok(/Not finished:[^]*10\. a\.txt says loud/.test(r.finalText), r.finalText);
		const on = bench({ work: {} }, {}, Object.fromEntries(b.files), b.store.events);
		const done = await on.run();
		assert.deepStrictEqual([done.stopReason, on.count('scope'), on.count('points'), done.job.readings.at(-1)!.points], ['done', 0, 1, 1]);
	});

	test('the Judge shows with the words of the document that the point was right: nobody asks for it again', async () => {
		const b = bench({
			points: user => ({ points: pointsOf(user).map(p => p === 2 ? wrong(2, { command: 'has a.txt BIG' }) : { n: p, state: 'right', why: 'It is there' }) }),
			judge: () => ({ causes: ['test: other letters'], progress: 'none', decision: 'revise', why: 'The test wants capital letters', evidence: ['C1'], next: '', wrong_cases: [{ id: 'C1', quote: '2. a.txt says big.' }], expected: [], keep: true, question: '' }),
			cases: (_u, n) => ({ cases: n ? [proof('2. a.txt says big.', 'has a.txt big', { replaces: 'C1' })] : [proof('a.txt says red', 'has a.txt red')] }),
			work: { T1: [act(write('a.txt', ALL)), say('Done.')], T2: [act(read('a.txt')), say('It says big already.')] }
		});
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.tasks.length, r.job.readings.length, b.files.get('a.txt')], ['done', 2, 1, ALL]);
	});

	test('nothing is read while a task is open, and what nobody could read is told', async () => {
		const open = bench({
			planner: () => planOf([{ title: 'Make it red', why: 'rules.md says it', done_when: ['a.txt says red'], changes: ['a.txt'] }, { title: 'Make b blue', done_when: ['b.txt says blue'], changes: ['b.txt'] }]),
			cases: user => ({ cases: [user.includes('- b.txt says blue') ? proof('b.txt says blue', 'has b.txt blue') : proof('a.txt says red', 'has a.txt red')] }),
			judge: () => ({ causes: ['environment: no'], progress: 'none', decision: 'abort', why: 'It cannot be done', evidence: ['C1'], next: '', wrong_cases: [], expected: [], keep: true, question: '' }),
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')], T2: [act({ name: 'report_blocked', args: { kind: 'impossible', why: 'There is no blue', needs: 'blue' } })] }
		});
		await open.run();
		assert.strictEqual(open.count('scope') + open.count('points'), 0, open.story().join('\n'));

		const silent = bench({ points: user => pointsOf(user).includes(1) ? 'no JSON' : honest(user), work: { T1: [act(write('a.txt', ALL)), say('It is red.')] } });
		const r = await silent.run();
		assert.deepStrictEqual([r.stopReason, silent.story('reading'), silent.story('note').filter(n => n.includes('could not be read'))],
			['done', ['5 points of rules.md read: all right'], ['note: 5 of the 10 points of rules.md could not be read against the finished work']]);
	});

	test('Stop while it reads: nothing is told as read, so Continue reads it', async () => {
		const b: EngineBench = bench({ points: user => { b.stop.cancel(); return honest(user); }, work: { T1: [act(write('a.txt', ALL)), say('It is red.')] } });
		const r = await b.run();
		assert.deepStrictEqual([r.stopReason, r.job.readings], ['cancelled', []]);
	});

	test('the history says what was read', () => {
		const b = bench({ work: {} });
		const at = '2026-12-25T10:00:00.000Z';
		const words = (points: number, wrongOnes: string[]) => historyLine(b.store.job, { e: 'reading', at, of: 'rules.md', points, wrong: wrongOnes, why: wrongOnes.map(() => 'it is small') })?.text;
		assert.deepStrictEqual([words(10, []), words(10, ['2. big']), words(0, [])], [
			'The finished work was read against 10 points of rules.md, one by one: it does what they say', 'The finished work was read against 10 points of rules.md, one by one: 1 not done as said: 2. big (it is small)', undefined
		]);
	});

	test('the replies are read as they come', () => {
		assert.deepStrictEqual([readPoints({ points: 'All' }, 3), readPoints({ points: ['[3]', 1, 3, 9] }, 3), readPoints({ points: [] }, 3), readPoints({}, 3)], [[0, 1, 2], [0, 2], [], 'it has no "points".']);
		assert.deepStrictEqual(readPointCheck({ points: [{ n: '[2]', state: 'Wrong', why: 'w', example: 'e', command: 'c' }, { n: 1, state: 'right', why: 'r', command: 'x' }, { n: 7, state: 'wrong' }] }, [0, 1]),
			[{ at: 1, state: 'wrong', why: 'w', example: 'e', command: 'c' }, { at: 0, state: 'right', why: 'r' }]);
		assert.strictEqual(readPointCheck({ points: [{ n: 1, state: 'right' }] }, [0, 1, 2]), '"points" says nothing about [2], [3].');
	});

	test('the numbered points of a text', () => {
		const of = (text: string) => numberedPoints(text).map(p => p.replace(/\n/g, ' / '));
		assert.deepStrictEqual(of('# Rules\n1. One\n   more of it\n   1. inner\n2) Two\n\n   its example\n## Next part\nnot of it\n3. Three\n```\n4. code\n```\n'), ['1. One /    more of it /    1. inner', '2) Two /  /    its example', '3. Three / ``` / 4. code / ```']);
		assert.deepStrictEqual(of('F1: a\nF2: b\n- R7 no\n- R1 c\n**R2** d'), ['F1: a', 'F2: b / - R7 no', '- R1 c', '**R2** d']);
		assert.deepStrictEqual(of('3.1 a\n3.2 b\n4.1 c'), ['3.1 a', '3.2 b', '4.1 c']);
		assert.deepStrictEqual([of('In 2026 it was\n12 pieces'), of('')], [[], []]);
	});
});
