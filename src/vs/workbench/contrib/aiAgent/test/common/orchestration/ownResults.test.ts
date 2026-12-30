/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { notAsAskedMessage, OwnResults, ownResultsRequest, readNotAsAsked, shownBefore, staysWhy } from '../../../common/orchestration/ownResults.js';

const POINTS = [{ n: 1, point: 'It plays by itself, and the time goes on' }, { n: 2, point: 'The button stops it where it is' }];
const command = (command: string) => ({ name: 'anyagent_run_command', args: { command } });
const read = (path: string) => ({ name: 'anyagent_read_file', args: { path } });
const printed = (stdout: string, exit_code = 0) => JSON.stringify({ success: true, command: 'x', exit_code, status: 'completed', stdout, stderr: '' });
/** As a real check printed it: the values say no, and it ended with 0. */
const RUN = printed('AUTOPLAY moves: False first3sTime: None rowRecord: {\'time\': \'0\', \'paused\': \'true\'}\nPAUSE: {\'after2s\': {\'currentTime\': 2.24}, \'pausedHeld\': False}');

suite('AI-83 what the last results of the one who works show', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const resultsOf = (...all: [{ name: string; args: Record<string, unknown> }, string, string[]?, boolean?][]) => {
		const r = new OwnResults();
		all.forEach(([call, text, changed, reads]) => r.add(call, text, changed ?? [], !!reads));
		return r;
	};

	test('commands with what they printed, files a program wrote, and where something was changed; code that was read is no result', () => {
		const r = resultsOf(
			[command('npm test'), printed('ok 1', 1)],
			[{ name: 'anyagent_edit_file', args: { path: 'src/a.js' } }, 'Changed src/a.js (1 place). Around the change: 3: x', ['src/a.js']],
			[read('src/a.js'), '1: const a = 1;', [], true],
			[{ name: 'anyagent_search_files', args: { query: 'a' } }, 'src/a.js:1', [], true],
			[read('results/facts.json'), '1: {"moves": false}', [], true],
			[{ name: 'anyagent_run_component', args: { type: 'http' } }, 'Status 500'],
			[command('true'), printed('')]
		);
		assert.strictEqual(r.text(), ['[command: npm test] (ended with 1)\nok 1', '[changed src/a.js]', '[read_file results/facts.json]\n1: {"moves": false}', '[run_component]\nStatus 500', '[command: true] (ended with 0)\n(nothing was printed)'].join('\n\n'));
		assert.deepStrictEqual([r.any, resultsOf([read('a.json'), '{}', [], true]).any, resultsOf([{ name: 'write_file', args: { path: 'a' } }, 'Written', ['a']]).any], [true, false, false]);
	});

	test('a command gives a result also when it changes files or goes on in the background; what a run left behind counts too', () => {
		const inBackground = (args: Record<string, unknown>) => ({ name: 'anyagent_run_command', args });
		const r = resultsOf(
			[inBackground({ command: 'node check.mjs', background: true }), JSON.stringify({ background_id: 'bg1', command: 'node check.mjs', status: 'running in the background', stdout: '' })],
			[{ name: 'anyagent_edit_file', args: { path: 'a.js' } }, 'Changed a.js', ['a.js']],
			[inBackground({ background_id: 'bg1' }), JSON.stringify({ background_id: 'bg1', command: 'node check.mjs', exit_code: 0, status: 'succeeded', stdout: 'moves: false', changed_meanwhile: 'While it ran you changed a.js: it may have used the older version.' }), ['shots/1.png', 'shots/2.png']],
			[{ name: 'anyagent_get_workflow_state', args: {} }, '{"status":"failed"}', [], true],
			[{ name: 'GET_OUTPUTS', args: {} }, '{"sound":"silent"}', [], true],
			[{ name: 'GET_TICKET', args: {} }, '{"title":"x"}', [], true]
		);
		assert.strictEqual(r.text(), [
			'[command: node check.mjs] (running in the background)\n(nothing was printed)',
			'[changed a.js]',
			'[command: node check.mjs] (ended with 0) (While it ran you changed a.js: it may have used the older version.) (changed shots/1.png, shots/2.png)\nmoves: false',
			'[get_workflow_state]\n{"status":"failed"}',
			'[GET_OUTPUTS]\n{"sound":"silent"}'
		].join('\n\n'));
	});

	test('a value stands there with its name and as a whole number; what is made up does not count', () => {
		const r = resultsOf([command('node check.mjs http://localhost:3000/'), printed('title: Player\npaused: false\nscrollTop: 5, items: 12\ntime "0:00", offset: -3.5\n\u64ad\u653e\uff1a\u5426')]);
		assert.deepStrictEqual(['paused: false', 'PAUSED=False; items: 12', 'time 0:00', 'offset: -3.5', 'title: Player ... scrollTop: 5 | something: else', '\u64ad\u653e: \u5426'].map(l => r.has(l)), [true, true, true, true, true, true]);
		assert.deepStrictEqual(['false', 'autoplay moves: no, paused: false', 'http://localhost:3000/ | status 500', 'sound: silent; check.mjs', 'errors = 7, false', 'scrollTop: -5', 'items: 1', 'offset: 3', ''].map(l => r.has(l)), [false, false, false, false, false, false, false, false, false]);
	});

	test('the newest results stay, and a long one keeps its beginning and its end', () => {
		const r = resultsOf(...Array.from({ length: 9 }, (_, i): [{ name: string; args: Record<string, unknown> }, string] => [command(`check ${i}`), printed(`begin: ${i} ${'x'.repeat(20_000)} end: ${i}`)]));
		assert.deepStrictEqual([r.text().length < 41_000, r.has('begin: 8'), r.has('end: 8'), r.has('begin: 0')], [true, true, true, false]);
	});

	test('what is not as asked is read with its value; a value that stands nowhere, and a point that is none, are left out', () => {
		const r = resultsOf([command('node check.mjs'), RUN]);
		const found = (...not_as_asked: object[]) => readNotAsAsked(JSON.stringify({ not_as_asked }), POINTS, r, '')?.map(f => f.n);
		assert.deepStrictEqual(found({ n: 1, line: 'AUTOPLAY moves: False', why: 'It has to play' }, { n: '2.', line: 'pausedHeld: False ... currentTime 2.24' }), [1, 2]);
		assert.deepStrictEqual(found({ n: 1, line: 'the sound was silent' }, { n: 7, line: 'AUTOPLAY moves: False' }, { n: 2, line: '' }), []);
		assert.deepStrictEqual([found(), readNotAsAsked('All is right.', POINTS, r, ''), readNotAsAsked('{"points":[]}', POINTS, r, '')], [[], undefined, undefined]);
	});

	test('a value he puts aside in his answer with a reason is named by itself, with his words', () => {
		const r = resultsOf([command('node check.mjs'), RUN]);
		const answer = 'All is done. Not counted: pausedHeld is false only because of the way the check measures it.';
		const put_aside = [{ n: 2, line: 'pausedHeld is false only because of the way the check measures it', why: 'It has to stop' }, { n: 1, line: 'run 1 came too late' }];
		const found = readNotAsAsked(JSON.stringify({ put_aside, not_as_asked: [{ n: 2, line: 'pausedHeld: False' }] }), POINTS, r, answer)!;
		assert.deepStrictEqual(found.map(f => [f.n, !!f.isAside]), [[2, false], [2, true]]);
		assert.match(notAsAskedMessage(found), /- 2\. The button stops it where it is\n {2}What came out: pausedHeld: False\n {2}You put aside with a reason: pausedHeld is false only because [^\n]*\n {2}It has to stop\nIs one of them /);
		assert.deepStrictEqual([true, false].map(isOpen => /^- Point 2: pausedHeld: False\n[^]*\n(.*?): see first whether it comes out right now\./.exec(shownBefore(found, isOpen))?.[1]), ['Nothing was changed after that', 'He worked on after that']);
	});

	test('what somebody reads, and what goes back to work', () => {
		const r = resultsOf([command('node check.mjs'), printed('moves: False')]);
		assert.strictEqual(ownResultsRequest({ message: 'Make it play', points: POINTS, results: r, answer: 'It plays.', language: 'Chinese' }), [
			'=== THE REQUEST ===\nMake it play',
			'=== ITS POINTS ===\n1. It plays by itself, and the time goes on\n2. The button stops it where it is',
			'=== WHAT HIS LAST COMMANDS GAVE, THE NEWEST AT THE END ===\n[command: node check.mjs] (ended with 0)\nmoves: False',
			'=== HIS FINAL ANSWER ===\nIt plays.',
			'Write "why" in Chinese: the user reads it.'
		].join('\n\n'));
		assert.strictEqual(notAsAskedMessage([{ ...POINTS[0], line: 'moves: False', why: 'The time has to go on.' }]), [
			'Before somebody else tries the work: your own last results do not show what was asked for.',
			'- 1. It plays by itself, and the time goes on',
			'  What came out: moves: False',
			'  The time has to go on.',
			'Is one of them an old value, right by the words of the request, a fault from before your work that the request does not ask to put right (a test that failed then already), or something that cannot be tried here at all? Then change nothing and run nothing for it. When that is so for all of them, reply only with the word STAYS alone on the first line, and under it one sentence for each: your answer stays as it is.',
			'For the others find out what is wrong, the work or the check, repair it, and see it once with the part that shows it. A reason shows nothing: when it is the check that measures wrongly, put the check right and see the value come out. Then give your whole final answer again, in words. What is still open stands first in it, as not done, never as done.'
		].join('\n'));
	});

	test('its answer stays, however it says so; a whole answer is a new one', () => {
		assert.deepStrictEqual([
			'STAYS\n1. An old value.\n2. Right by the words.', 'STAYS. An old value.', '**STAYS** - an old value', '1. STAYS: that was the run before.\n2. STAYS: right by the words.', '- Point 1: STAYS, an old value.', 'Points 1 and 2: STAYS', 'My answer STAYS as it is: an old run.', 'Stays.'
		].map(staysWhy), [
			'1. An old value.\n2. Right by the words.', 'An old value.', 'an old value', '1. STAYS: that was the run before.\n2. STAYS: right by the words.', '- Point 1: STAYS, an old value.', 'Points 1 and 2: STAYS', 'My answer STAYS as it is: an old run.', ''
		]);
		assert.deepStrictEqual(['It plays now. The button stays where it is.', '1. The player plays.\n2. The time stays.', `Stays on top now. ${'It does more. '.repeat(200)}`, ''].map(staysWhy), [undefined, undefined, undefined, undefined]);
	});
});
