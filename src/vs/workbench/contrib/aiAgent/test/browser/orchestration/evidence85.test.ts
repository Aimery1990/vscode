/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { IJobHost } from '../../../browser/orchestration/jobHost.js';
import { runOneAi } from '../../../browser/orchestration/oneAi.js';
import { LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { leftOutOfLook } from '../../../common/orchestration/evidence.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { logErrorsCommand, readLogErrors } from '../../../common/orchestration/lookCalls.js';
import { LIST_POINTS_TOOL, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { EARLIER_TOOL_RESULT_NOTE, shrinkToFit } from '../../../common/toolResultFit.js';
import { act, EngineBench, IScript, read, say, tool, write } from './engineBench.js';

/** What the check of the player prints, by the file of the program: "node check.js". */
const PLAYER: Readonly<Record<string, string>> = { none: 'nothing: 1', off: 'plays: false\nstops: true', on: 'plays: true\nstops: true', half: 'plays: true\nstops: false', slow: 'plays: yes, after 8 s\nstops: true' };
const attempt = (command: string) => ({ name: TRY_COMMAND_TOOL, args: { command } });
const CHECK = 'node check.js';
const POINTS = { points: [{ from: 'request', point: 'It plays by itself', cases: ['The player plays by itself'] }, { from: 'request', point: 'It can be stopped', cases: ['The button stops it'], in_files: ['The help says how to stop it'] }, { from: 'request', point: 'The stop button stays', cases: ['The stop button is there'] }] };
const WORK = act(write('player.js', 'off'), write('help.md', 'Press stop.'));
/** The case of the last point. */
const REST = { case: '3.1', call: 1, quote: 'stops: true' };

suite('AI-85 only what the check saw itself counts', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	function bench(script: Omit<IScript, 'work'> & { work?: IScript['work'][string] }, over: Partial<IJobHost> = {}, earlier: readonly JobEvent[] = []): { b: EngineBench; ran: string[] } {
		const ran: string[] = [];
		const b: EngineBench = disposables.add(new EngineBench({ 'player.js': 'none', 'help.md': '', 'facts.json': 'plays: true\nstops: true' }, {
			bare: true, list: () => act({ name: LIST_POINTS_TOOL, args: POINTS }), ...script, work: { T1: script.work ?? [WORK, say('It plays now.')] }
		}, {
			request: 'Make it play by itself',
			runCheck: async command => {
				if (!b.onOldFiles) {
					ran.push(command);
				}
				return { exitCode: 0, output: command === CHECK ? PLAYER[b.files.get('player.js')!] ?? 'nothing: 1' : /help/.test(command) ? b.files.get('help.md')! : 'other: 1', ms: 1000, changed: [] };
			}, ...over
		}, earlier));
		return { b, ran };
	}
	const NOT_SEEN = 'The check has nothing that shows this';

	test('called right from the files the work left behind: asked for once more, then not checked, and never done', async () => {
		const facts = (call: number) => ({ right: [{ case: '1.1', call, quote: 'plays: true' }, { case: '2.1', call, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, { ...REST, call }] });
		const { b, ran } = bench({ look: (_user, n) => n ? facts(1) : act(read('facts.json'), read('help.md')) });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('look', 2), /^Nothing shows these verdicts:\n- 1\.1: call 1 only reads, and this is about what the work does[^\n]*\n- 2\.1: call 1 only reads[^\n]*\n- 3\.1: [^\n]*\nGive for each the "call" and the "quote"/);
		assert.deepStrictEqual([b.count('look'), b.story('got', 'end'), ran], [3, ['got T1/S1/C1 not_run', 'got T1/S1/C2 not_run', 'got T1/S1/C3 pass', 'got T1/S1/C4 not_run', 'end done'], []]);
		assert.match(r.finalText, /Not checked:\n- The player plays by itself\n/);
		assert.strictEqual(b.store.events.flatMap(e => e.e === 'got' ? [e.why] : [])[0], NOT_SEEN);
	});

	test('one run of its own shows many cases; with each stands the line, the command, when it ran and how it ended', async () => {
		const { b, ran } = bench({
			work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act(attempt(CHECK), read('help.md'))
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, b.count('look'), b.story('end'), ran], ['It plays now.', 2, ['end done'], [CHECK]]);
		const evidence = b.store.events.flatMap(e => e.e === 'got' ? [e.evidence] : []);
		assert.match(evidence[0]!, /^plays: true\n\(The check ran this at \d\d:\d\d:\d\d, 1\.0 s, exit code 0\)\n\$ node check\.js$/);
		assert.match(evidence[2]!, /^Press stop\.\n\(The check ran this at [^)]*\)\nread_file help\.md$/);
	});

	test('AI-112: a quote that only points at the place: the lines meant are taken from there', async () => {
		const run = async (quote: string, output: string, command = 'node cases.js') => {
			const texts: string[] = [];
			const { b } = bench({
				work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
				look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act(attempt(command), read('help.md')),
				compare: user => { texts.push(user); return { other: [] }; }
			}, { runCheck: async () => ({ exitCode: 0, output: `${output}\nstops: true`, ms: 10, changed: [] }) });
			await b.run(runOneAi);
			return { looks: b.count('look'), got: b.store.events.flatMap(e => e.e === 'got' && e.id === 'T1/S1/C1' ? [e.evidence?.split('\n(')[0]] : [])[0], asked: b.count('look') > 2 ? b.readBy('look', 2) : '' };
		};
		// (the command names the case, and what ran for it stands below)
		const heads = 'echo "case 1.1:"; node a.js; echo "case 1.1b (late):"; node a.js late; echo "case 2.1:"; node b.js';
		assert.deepStrictEqual(await run('case 1.1:', 'case 1.1:\nAnn | Bo\ncase 1.1b (late):\nBo\ncase 2.1:', heads), { looks: 2, got: 'case 1.1:\nAnn | Bo\ncase 1.1b (late):\nBo', asked: '' });
		assert.deepStrictEqual((await run('case 1.1b (late):', 'case 1.1:\nAnn | Bo\ncase 1.1b (late):\nBo\ncase 2.1:', heads)).looks, 2);
		assert.deepStrictEqual(await run('OK', 'test_play ... ok\n----\nRan 2 tests in 0.001s\n\nOK'), { looks: 2, got: 'Ran 2 tests in 0.001s\nOK', asked: '' });
		// (nothing stands there, or it says that it went wrong)
		for (const [quote, output, why, command] of [['case 1.1:', 'case 1.1:\ncase 2.1:', /- 1\.1: /, heads], ['case 1.1:', 'case 1.1:\nFAILED: no player\ncase 2.1:', /- 1\.1: /, heads], ['OK', 'Ran 0 tests in 0.000s\n\nOK', /- 1\.1: "OK" stands in nearly every output/], ['OK', 'OK', /- 1\.1: "OK" stands in nearly every output/]] as const) {
			assert.match((await run(quote, output, command)).asked, why);
		}
	});

	test('AI-112: whoever compares saw nothing in a line, and the check gives the same line again: it is read once more, and nothing runs again', async () => {
		const run = async (...unseen: string[][]) => {
			const texts: string[] = [];
			const { b, ran } = bench({
				work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
				look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act(attempt(CHECK), read('help.md')),
				compare: user => { texts.push(user); return { other: [], nothing_seen: unseen[texts.length - 1] ?? [] }; }
			});
			const { finalText } = await b.run(runOneAi);
			return { finalText, ran, looks: b.count('look'), cases: texts.map(t => [...t.matchAll(/^\d+\.\d+$/gm)].map(m => m[0])) };
		};
		assert.deepStrictEqual(await run(['2.1']), { finalText: 'It plays now.', ran: [CHECK], looks: 3, cases: [['1.1', '2.1', '2.2', '3.1'], ['2.1']] });
		const never = await run(['2.1'], ['2.1'], ['2.1']);
		assert.deepStrictEqual([never.looks, never.cases.length, /Not checked:\n- The button stops it/.test(never.finalText)], [3, 2, true], 'once');
	});

	test('AI-104: as before, seen in a run of its own on a copy of the old files: both results are copied from what that command printed, and stand with the case', async () => {
		const [copy, both] = ['git archive HEAD | tar -x -C /tmp/was104', '(cd /tmp/was104 && node quiz.js old); node quiz.js new'];
		const run = async (...says: object[]) => {
			const texts: string[] = [];
			const { b } = bench({
				work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
				list: () => act({ name: LIST_POINTS_TOOL, args: { points: [...POINTS.points.slice(0, 2), { from: 'request', point: 'The quiz stays as it is', as_before: ['The quiz asks the same questions'] }, POINTS.points[2]] } }),
				look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, { case: '3.1', call: 4, quote: 'new quiz: 3 questions' }, { ...REST, case: '4.1' }] } : act(attempt(CHECK), read('help.md'), attempt(copy), attempt(both)),
				compare: user => { texts.push(user); return { other: [], nothing_seen: [], ...says[Math.min(texts.length, says.length) - 1] }; }
			}, { runCheck: async command => ({ exitCode: 0, output: command === CHECK ? PLAYER.on : command === both ? 'old quiz: 3 questions\nnew quiz: 3 questions\nIDENTICAL' : '', ms: 1000, changed: [] }) });
			const r = await b.run(runOneAi);
			return { texts, answer: r.finalText, got: b.store.events.flatMap(e => e.e === 'got' && e.id === 'T1/S1/C4' ? [e.evidence] : [])[0] };
		};
		const BOTH = { both: [{ case: '3.1', before: 'old quiz: 3 questions', now: 'new quiz: 3 questions' }] };
		const seen = await run(BOTH);
		assert.deepStrictEqual([seen.answer, seen.texts.length], ['It plays now.', 1]);
		assert.match(seen.texts[0], /=== THE COMMANDS ===\nBefore that: \$ git archive HEAD \| tar -x -C \/tmp\/was104\n4\. \$ \(cd \/tmp\/was104 && node quiz\.js old\); node quiz\.js new\nAll that command 4 printed:\n(?:exit_code: 0\n)?old quiz: 3 questions\nnew quiz: 3 questions\nIDENTICAL\n\n=== THE CASES[^]*Printed by command 4: new quiz: 3 questions\n   Then again\. AnyAgent did not run it on the files as they were before the work\./);
		assert.match(seen.got!, /^old quiz: 3 questions\nnew quiz: 3 questions\n\(The check ran this at [^\n]*\n\$ \(cd \/tmp\/was104/);
		// (asked once more for the two lines)
		const later = await run({}, BOTH);
		assert.deepStrictEqual([later.answer, later.got], ['It plays now.', seen.got!.replace(/at [\d:]+/, /at [\d:]+/.exec(later.got!)![0])]);
		// (that they are the same is only said: not checked, whoever calls it right)
		const said = await run({ both: [{ case: '3.1', before: 'IDENTICAL', now: 'IDENTICAL' }] });
		assert.match(said.answer, /Not checked:\n- The quiz asks the same questions: /);
	});

	test('work that is no program: looking at it is enough', async () => {
		const { b } = bench({
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Write the help', cases: ['It says how to stop it'] }] } }),
			work: [act(write('help.md', 'Press stop.')), say('It is written.')], look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'Press stop.' }] } : act(read('help.md'))
		});
		assert.deepStrictEqual([(await b.run(runOneAi)).finalText, b.count('look'), b.story('end')], ['It is written.', 2, ['end done']]);
	});

	test('called wrong and nothing shows it: it does not go back to work, and the user reads what the check thinks', async () => {
		const { b } = bench({ look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It may not play' }], right: [{ case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act(attempt(CHECK), read('help.md')) });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('T1'), b.count('look')], [2, 3]);
		assert.match(r.finalText, /Not checked:\n- The player plays by itself: the check did not see this happen, it only suspects: It may not play/);
		assert.doesNotMatch(r.finalText, /Not finished/);
	});

	const LOOK: IScript['look'] = (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act(attempt(CHECK), read('help.md'));
	const corrected = (player: string, more: Partial<IScript> = {}, over?: Partial<IJobHost>) => bench({ look: LOOK, ...more, work: [WORK, say('It plays now.'), act(write('player.js', player)), say('Now it really plays.')] }, over);

	test('after the corrections the same commands run once more: the same line shows it again, for another one somebody reads what came out', async () => {
		const { b, ran } = corrected('on', { seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }) });
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 2), /Wrong: The player plays by itself\. It does not play\n {3}Seen: plays: false\n {3}It came out of this command:\n {6}node check\.js/);
		assert.match(b.readBy('seenAgain'), /OUTPUT 1 ===\n\$ node check\.js\nexit_code: 0\nplays: true\nstops: true[^]*\n1\. \(output 1\)\n {3}Must come out: The player plays by itself\n {3}Before the corrections: wrong, It does not play, shown by: plays: false(?![^]*\n2\. )/);
		assert.deepStrictEqual([r.finalText, b.count('look'), b.count('still'), b.story('end'), ran], ['Now it really plays.', 2, 0, ['end done'], [CHECK, CHECK]]);
	});

	test('AI-121: after the corrections the commands run at the same time, and what says something else then runs once more by itself', async () => {
		const [A, B] = ['node a.js', 'node b.js'];
		const ran: [string, number][] = [];
		let now = 0;
		const { b } = corrected('on', {
			look: looks([CHECK, A, B], { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 2, quote: 'a stops: true' }, { case: '2.2', call: 4, quote: 'Press stop.' }, { ...REST, call: 3, quote: 'b rest: 1' }] }),
			seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
		}, {
			runCheck: async command => {
				const beside = now++;
				if (!b.onOldFiles) {
					ran.push([command, beside]);
				}
				await timeout(5);
				now--;
				return { exitCode: 0, output: command === CHECK ? PLAYER[b.files.get('player.js')!] : command === A ? 'a stops: true' : beside ? 'b rest: the port is in use' : 'b rest: 1', ms: 1, changed: [] };
			}
		});
		await b.run(runOneAi);
		assert.deepStrictEqual([ran, b.story('end'), b.count('seenAgain')], [[[CHECK, 0], [A, 0], [B, 0], [CHECK, 0], [A, 1], [B, 2], [B, 0]], ['end done'], 1]);
	});

	test('AI-121: several commands in one call are one try for AnyAgent', async () => {
		const ran: string[] = [];
		const { b } = bench({
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST] } : act({ name: TRY_COMMAND_TOOL, args: { commands: [CHECK, 'node other.js'] } }, read('help.md'))
		}, { runCheck: async command => { ran.push(command); return { exitCode: 0, output: PLAYER.on, ms: 1, changed: [] }; } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, ran.length, ran[0].startsWith('# 2 commands at the same time\n'), ran[0].includes(`(\n${CHECK}\n)`), ran[0].includes('(\nnode other.js\n)')], ['It plays now.', 1, true, true, true]);
	});

	test('AI-104: a case about a text: when its command prints something else after the corrections, the text itself is read as it is now', async () => {
		const run = async (seenAgain: object, files = [tool(READ_FILE_TOOL)]) => {
			const reads: string[] = [];
			const [grep, look] = ['cd docs && grep -n Before report.md', { case: '2.2', call: 2, quote: '41:Before: 571' }];
			const { b } = corrected('on', {
				list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'It plays by itself', cases: ['The player plays by itself'] }, { from: 'request', point: 'It can be stopped', cases: ['The button stops it'], in_files: ['The report has the measures from before'] }] } }),
				look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 1, quote: 'stops: true' }, look, REST] } : act(attempt(CHECK), attempt(grep)),
				seenAgain: () => seenAgain
			}, {
				readTools: files, read: async call => { reads.push(`${call.name} ${call.args.path}`); return { text: 'What I measured\nBefore: 571, and the button at 120\n' }; },
				runCheck: async command => ({ exitCode: 0, output: command === CHECK ? PLAYER[b.files.get('player.js')!] : b.count('T1') < 3 ? '41:Before: 571' : '44:Before: 571', ms: 1, changed: [] })
			});
			const r = await b.run(runOneAi);
			return { reads, answer: r.finalText, asked: b.readBy('seenAgain'), got: b.store.events.flatMap(e => e.e === 'got' && e.id === 'T1/S1/C3' ? [e] : []).at(-1)! };
		};
		const plays = { n: 1, quote: 'plays: true' };
		const seen = await run({ right: [plays, { n: 2, quote: 'Before: 571, and the button at 120' }] });
		assert.deepStrictEqual([seen.reads, seen.answer, seen.got.got], [[`${READ_FILE_TOOL} docs/report.md`], 'Now it really plays.', 'pass']);
		assert.match(seen.asked, /OUTPUT 3 ===\n\$ read_file docs\/report\.md\nWhat I measured\nBefore: 571[^]*\n2\. \(output 2; the text itself: output 3\)\n/);
		assert.match(seen.got.evidence!, /^Before: 571, and the button at 120\n\(The check ran this at [^\n]*\nread_file docs\/report\.md$/);
		// (why it does not show it is said; without the tool it is as before)
		const not = await run({ right: [plays], not_shown: [{ n: 2, why: 'the heights are missing' }] });
		assert.match(not.answer, /Not checked:\n- The report has the measures from before: [^\n]*: the heights are missing/);
		assert.deepStrictEqual((await run({ right: [plays] }, [tool('read_file')])).reads, []);
	});

	test('a case that was right and is not any more is wrong now', async () => {
		const { b } = corrected('half', { seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }], wrong: [{ n: 2, what: 'It cannot be stopped', quote: 'stops: false' }, { n: 3, what: 'It cannot be stopped', quote: 'stops: false' }] }) });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('got').slice(4), b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 fail', 'got T1/S1/C3 pass', 'got T1/S1/C4 fail'], ['end not_done']]);
		assert.match(r.finalText, /The first check passed this\. After the corrections: It cannot be stopped/);
		assert.match(b.story('judge').at(-1)!, /partial/);
	});

	test('a verdict on another line that no output shows, and a command that does not end any more: not checked', async () => {
		const said = corrected('slow', { seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }) });
		assert.match((await said.b.run(runOneAi)).finalText, /Not checked:\n- The player plays by itself: It was wrong \(It does not play\)[^\n]*the new result does not show whether this is right/);

		let n = 0;
		const hangs = corrected('on', {}, { runCheck: async () => ({ exitCode: n ? 124 : 0, output: PLAYER.off, ms: 1, changed: [], ...(n++ ? { timedOut: true } : {}) }) });
		const r = await hangs.b.run(runOneAi);
		assert.match(r.finalText, /Not checked:\n- The player plays by itself: [^\n]*did not come to an end[^\n]*\n- The button stops it: After the corrections the command that showed it did not come to an end/);
		assert.deepStrictEqual([hangs.b.count('seenAgain'), hangs.b.story('end')], [0, ['end done']]);
	});

	test('a picture counts when a command of the check made it', async () => {
		const looks = async (madeAt: () => number) => {
			const { b } = bench({
				look: (_user, n) => n ? { right: [{ case: '1.1', call: 2, quote: 'The time goes on' }, { case: '2.1', call: 1, quote: 'other: 1' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, quote: 'other: 1' }] } : act(attempt('node shot.js'), { name: LOOK_AT_IMAGE_TOOL, args: { path: `/tmp/it's.png` } }, read('help.md'))
			}, {
				readTools: [tool('read_file'), tool(LOOK_AT_IMAGE_TOOL)], read: async call => ({ text: call.name === LOOK_AT_IMAGE_TOOL ? '(the picture)' : 'Press stop.' }),
				runCheck: async command => ({ exitCode: 0, output: command.includes('stat -c') ? `${madeAt()}\n` : 'other: 1', ms: 1000, changed: [] })
			});
			return { b, r: await b.run(runOneAi) };
		};
		const now = await looks(() => Math.floor(Date.now() / 1000));
		assert.deepStrictEqual([now.r.finalText, now.b.count('look')], ['It plays now.', 2]);
		const old = await looks(() => Math.floor(Date.now() / 1000) - 3600);
		assert.match(old.b.sent.join('\n'), /call 2 \(it shows only what stands in the file, nothing of what the work does: no command of yours made this picture\)/);
		assert.match(old.r.finalText, /Not checked:\n- The player plays by itself\n\n"Not checked"/);
	});

	test('AI-142: what a run wrote into the project goes back; its copy is read instead, and shows what the work does', async () => {
		const run = async (isCopied: boolean) => {
			let copy = '';
			const { b } = bench({
				work: [act(write('/w/player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
				look: (_user, n) => n === 0 ? act(attempt(CHECK)) : n === 1 ? act(attempt(`cat ${copy || '/w/facts.json'}`), read('help.md'))
					: { right: [{ case: '1.1', call: 2, quote: 'plays: true' }, { case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2 }] }
			}, {
				folders: () => ['/w'],
				runCheck: async command => {
					const to = /^\[ -f '\/w\/facts\.json' \].* && cp -f '\/w\/facts\.json' '([^']+)' && echo 0$/.exec(command)?.[1];
					copy = to && isCopied ? to : copy;
					if (command === CHECK) {
						b.save('/w/facts.json', 'plays: true\nstops: true');
					}
					return { exitCode: 0, output: to ? isCopied ? '0' : '' : command.includes('stat -c') ? `${Math.floor(Date.now() / 1000)}` : command === CHECK ? 'ALL STEPS DONE' : 'plays: true\nstops: true', ms: 1, changed: command === CHECK ? ['/w/facts.json'] : [] };
				}
			});
			const r = await b.run(runOneAi);
			return { copy, r, told: b.readBy('look', 1) };
		};
		const kept = await run(true);
		assert.match(kept.copy, /^\/tmp\/anyagent-check-\w{8}\/\w+\/facts\.json$/);
		assert.ok(kept.told.includes(`/w/facts.json -> ${kept.copy}`), kept.told);
		assert.strictEqual(kept.r.finalText, 'It plays now.');
		// (what stands at its old place is what was there before the run)
		const old = await run(false);
		assert.doesNotMatch(old.told, /is kept here/);
		assert.match(old.r.finalText, /Not checked:\n- The player plays by itself\n/);
	});

	test('AI-143: errors of a program in a log the run wrote stand below its output, and decide nothing', async () => {
		const run = async (log: string) => {
			const asked: string[] = [];
			const { b } = bench({
				work: [act(write('/w/player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
				look: (_user, n) => n === 0 ? act(read('help.md'), attempt(CHECK))
					: { right: [{ case: '1.1', call: 2, quote: 'plays: true' }, { case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 1, quote: 'Press stop.' }, { ...REST, call: 2 }] }
			}, {
				folders: () => ['/w'],
				runCheck: async command => {
					if (command.startsWith('find ')) {
						asked.push(command);
						return { exitCode: 0, output: log, ms: 1, changed: [] };
					}
					return { exitCode: 0, output: 'plays: true\nstops: true', ms: 1, changed: command === CHECK ? ['/w/results/facts.json'] : [] };
				}
			});
			const { finalText } = await b.run(runOneAi);
			return { finalText, asked, told: b.readBy('look', 1) };
		};
		const broke = await run('/w/results/console.log:7:10:41:03 WARN not shown: passage is not defined\n/w/results/console.log:9:10:41:08 WARN not shown: passage is not defined');
		assert.match(broke.asked[0], /^find '\/w\/results' -maxdepth 2 -type f -name '\*\.log' .* -newermt '\d{4}-\d\d-\d\d \d\d:\d\d:\d\d' /);
		assert.ok(broke.told.includes('There are errors of a program in the logs this run wrote:\n/w/results/console.log: 10:41:03 WARN not shown: passage is not defined (2 times)'), broke.told);
		const whole = await run('');
		assert.doesNotMatch(whole.told, /errors of a program/);
		assert.deepStrictEqual([broke.finalText, whole.finalText], ['It plays now.', 'It plays now.']);
	});

	test('AI-143: it looks beside what the run wrote and where its command names a temporary place, never where secrets are', () => {
		const places = (command: string, wrote: readonly string[] = []) => /^find (.*?) -maxdepth/.exec(logErrorsCommand(command, wrote, new Date()) ?? '')?.[1];
		assert.deepStrictEqual([
			places('node a.mjs'), places('OUT=/tmp/r1 node a.mjs > /tmp/r1.log 2>&1'), places('ls /tmp'), places('node a.mjs', ['/w/out/facts.json', '/w/out/b.png']),
			places('node a.mjs', ['/w/.ssh/known']), places(`rm '/tmp/a*'`)
		], [undefined, `'/tmp/r1' '/tmp/r1.log'`, undefined, `'/w/out'`, undefined, undefined]);
		assert.match(logErrorsCommand('x', ['/w/a'], new Date(2027, 0, 2, 7, 0, 0, 300))!, / -newermt '2027-01-02 06:59:59' /);
		assert.deepStrictEqual(readLogErrors('/w/.env.log:1:TypeError: x\n/w/a.log:3:TypeError: b\nnothing'), [{ path: '/w/a.log', line: 'TypeError: b', times: 1 }]);
	});

	test('AI-142: told to stop because of its steps and then asked for more, it reads how many it has', async () => {
		const asked = async (turns: number) => {
			const { b } = bench({ look: (_user, n) => n < turns ? act(read('help.md')) : { right: [] } });
			await b.run(runOneAi);
			return b.readBy('look', turns + 1);
		};
		assert.match(await asked(70), /You were told to stop investigating\. For these cases that does not hold: you have 2\d more steps now/);
		assert.doesNotMatch(await asked(2), /told to stop/);
	});

	test('Continue: a case that is seen by looking stays one', async () => {
		const first = bench({ look: LOOK, work: [WORK, say('It plays now.'), say('Nothing more.')] });
		await first.b.run(runOneAi);
		assert.deepStrictEqual(first.b.store.events.flatMap(e => e.e === 'case' ? [!!e.inFiles] : []), [false, false, true, false]);
		const { b } = bench({ look: () => ({}), work: [say('It plays now.')] }, {}, first.b.store.events);
		await b.run(runOneAi);
		assert.match(b.readBy('look', 0), /2\.1 The button stops it\n {3}2\.2 \[in files\] The help says how to stop it/);
	});

	const shows = act({ name: RUN_COMMAND_TOOL, args: { command: 'shown-by-the-program plays: false' } });

	test('AI-83: asked about its own values it says that its answer stays: one short reply, and the check is told what it said', async () => {
		const { b } = bench({ own: () => ({ not_as_asked: [{ n: 1, line: 'plays: false', why: 'It has to play' }] }), look: () => ({ right: [{ case: '1.1', seen: 'The check of the other one measures it wrongly' }] }), work: [WORK, shows, say('It plays now.'), say('STAYS. 1: that was the run before the last change.')] });
		const r = await b.run(runOneAi);
		assert.match(r.finalText, /^3 of the 3 things you asked for could not be checked\. The end of this answer names what\.\n\nIt plays now\.\n/);
		assert.match(b.readBy('look', 0), /- Point 1: plays: false \(It has to play\)\nAsked about it, he says: 1: that was the run before the last change\.\nNothing was changed after that: see first whether it comes out right now/);
		// (a value that says no is named when nobody saw it come out right)
		assert.match(r.finalText, /The player plays by itself: [^\n]*The results of the work showed: plays: false/);
	});

	// ----- what two readers found in the first version -----

	const DONE_RIGHT = [{ case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, REST];

	test('a proof that only reads the code neither shows that it is wrong nor, after the corrections, that it is right', async () => {
		const proof = 'grep -q autoplay player.js';
		const { b, ran } = corrected('slow', { look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false', proof }], right: DONE_RIGHT } : act(attempt(CHECK), read('help.md')), seenAgain: () => ({ wrong: [{ n: 1, what: 'It plays much too late', quote: 'plays: yes, after 8 s' }] }) }, {
			runCheck: async command => {
				if (!b.onOldFiles) {
					ran.push(command);
				}
				return { exitCode: command === proof && b.count('T1') < 3 ? 1 : 0, output: command === CHECK ? PLAYER[b.files.get('player.js')!] : '', ms: 1, changed: [] };
			}
		});
		const r = await b.run(runOneAi);
		assert.doesNotMatch(b.readBy('T1', 2), /grep|has to end with 0/);
		assert.deepStrictEqual([ran, b.story('got').slice(4, 5), b.story('end')], [[CHECK, proof, CHECK], ['got T1/S1/C1 fail'], ['end not_done']]);
		assert.match(r.finalText, /The player plays by itself: It plays much too late\n/);
	});

	test('two things wrong with one case: each is shown by its own line, goes back with it, and is seen again', async () => {
		const out: Record<string, string> = { 'node dark.js': 'dark plays: false', 'node light.js': 'light plays: false' };
		const { b, ran } = corrected('on', {
			look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'Not in dark', call: 1, quote: 'dark plays: false' }, { case: '1.1', what: 'Not in light', call: 2, quote: 'light plays: false' }], right: DONE_RIGHT.map(r => ({ ...r, call: 3 + Number(r.case === '2.2') })) } : act(attempt('node dark.js'), attempt('node light.js'), attempt(CHECK), read('help.md')),
			seenAgain: () => ({ right: [{ n: 2, quote: 'light plays: true' }], wrong: [{ n: 1, what: 'Not in dark', quote: 'dark plays: false' }] })
		}, {
			runCheck: async command => {
				if (!b.onOldFiles) {
					ran.push(command);
				}
				return { exitCode: 0, output: command === CHECK ? PLAYER.on : b.count('T1') < 3 ? out[command] : out[command].replace(/(?<=light.*)false/, 'true'), ms: 1, changed: [] };
			}
		});
		const r = await b.run(runOneAi);
		assert.match(b.readBy('T1', 2), /Not in dark\n[^]*?node dark\.js\n[^]*Not in light\n[^]*?node light\.js\n/);
		assert.deepStrictEqual([ran, b.story('got')[4], b.story('end')], [['node dark.js', 'node light.js', CHECK, 'node dark.js', 'node light.js', CHECK], 'got T1/S1/C1 fail', ['end not_done']]);
		assert.match(r.finalText, /^Failed\. 1 of the 3 things you asked for does not work\.\n\nDoes not work:\n- It plays by itself\n {2}- The player plays by itself: Not in dark\n/);
	});

	test('the look cannot say that a case is seen by looking', async () => {
		const facts = { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, { ...REST, call: 1 }] };
		const { b, ran } = bench({ look: (_user, n) => n === 0 ? act(read('facts.json'), read('help.md')) : n === 2 ? act({ name: LIST_POINTS_TOOL, args: { points: [{ point: 'It plays by itself', in_files: ['The player plays by itself', '2.1 The button stops it'] }] } }) : facts });
		await b.run(runOneAi);
		assert.deepStrictEqual([ran, b.story('got'), b.story('step_state').at(-1)], [[], ['got T1/S1/C1 not_run', 'got T1/S1/C2 not_run', 'got T1/S1/C3 pass', 'got T1/S1/C4 not_run'], 'T1/S1 unproven']);
	});

	test('something wrong that has no case keeps its line, and goes back to work', async () => {
		const { b } = bench({ look: (_user, n) => n ? { wrong: [{ case: 'none', what: 'It cannot be paused', call: 1, quote: 'plays: false' }], right: [{ case: '1.1', call: 1, quote: 'stops: true' }, ...DONE_RIGHT] } : act(attempt(CHECK), read('help.md')), work: [WORK, say('It plays now.'), say('It is so.')] });
		await b.run(runOneAi);
		assert.strictEqual(b.count('look'), 2);
		assert.match(b.readBy('T1', 2), /It cannot be paused\n[^]*It came out of this command:\n {6}node check\.js/);
	});

	test('after the corrections: one word that was all of the output is the same line, and how the command ended shows nothing', async () => {
		const looks: IScript['look'] = (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 2, quote: '3' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2, quote: '3' }] } : act(attempt(CHECK), attempt('node sum.js'), read('help.md'));
		const { b } = corrected('slow', { look: looks, seenAgain: () => ({ right: [{ n: 1, quote: 'exit_code: 0' }] }) }, { runCheck: async command => ({ exitCode: 0, output: command === CHECK ? PLAYER[b.files.get('player.js')!] : '3', ms: 1, changed: [] }) });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual(b.story('got').slice(4), ['got T1/S1/C1 not_run', 'got T1/S1/C2 pass', 'got T1/S1/C3 pass', 'got T1/S1/C4 pass']);
		assert.match(r.finalText, /Not checked:\n- The player plays by itself: It was wrong/);
	});

	test('corrections that change no file (a commit, a ticket): it is looked at again all the same', async () => {
		let title = 'Old';
		const { b } = bench({
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Name the ticket New', in_files: ['The ticket is named New'] }] } }),
			look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It is named Old', call: 1, quote: 'title: Old' }] } : act(read('ticket')), seenAgain: () => ({ right: [{ n: 1, quote: 'title: New' }] }),
			work: [act({ name: 'set_title', args: { title: 'Old' } }), say('It is named.'), act({ name: 'set_title', args: { title: 'New' } }), say('It is named New.')]
		}, {
			changes: call => call.name === 'set_title' ? 'other' : undefined, read: async () => ({ text: `title: ${title}` }), worker: () => ({
				invokeTool: async call => {
					title = String(call.args.title);
					return { text: 'Done.' };
				},
				onEvent: () => { }, repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			})
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, b.count('seenAgain'), b.story('got')], ['It is named New.', 1, ['got T1/S1/C1 fail', 'got T1/S1/C1 pass']]);
	});

	test('a picture made late in a long try counts; one that lies there is enough for what is seen by looking', async () => {
		const logo = bench({
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Draw a logo', cases: ['The logo is blue'] }] } }), work: [act(write('logo.png', 'x')), say('It is drawn.')],
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: 'A blue logo' }] } : act({ name: LOOK_AT_IMAGE_TOOL, args: { path: 'logo.png' } })
		}, { readTools: [tool(LOOK_AT_IMAGE_TOOL)], read: async () => ({ text: '(the picture)' }), runCheck: async () => ({ exitCode: 0, output: '1000000000\n', ms: 1, changed: [] }) });
		assert.deepStrictEqual([(await logo.b.run(runOneAi)).finalText, logo.b.story('got'), logo.b.count('look')], ['It is drawn.', ['got T1/S1/C1 pass'], 2]);
	});

	test('a small job on a file that nobody runs is done when it was looked at', async () => {
		const { b } = bench({
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Leave out the logs', in_files: ['.gitignore has *.log'] }] } }), work: [act(write('style.css', 'a {}'), write('.gitignore', '*.log')), say('They are left out.')],
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 1, quote: '+*.log' }, { case: '2.1', call: 1, quote: '1 file changed, 1 insertion(+)' }] } : act(attempt('git diff --stat -p'))
		}, { runCheck: async () => ({ exitCode: 0, output: '+*.log\n 1 file changed, 1 insertion(+)', ms: 1, changed: [] }) });
		b.files.set('.gitignore', 'out');
		assert.deepStrictEqual([(await b.run(runOneAi)).finalText, b.count('look'), b.story('end')], ['They are left out.', 2, ['end done']]);
	});

	test('the same command runs once after the corrections, for all cases and proofs that it shows', async () => {
		const { b, ran } = corrected('on', {
			look: (_user, n) => n === 0 ? act(attempt(CHECK), read('help.md')) : n === 1 ? act(attempt(CHECK)) : { wrong: [{ case: '1.1', what: 'It does not play', proof: 'node all.js' }, { case: '1.1', what: 'It never plays', proof: 'node all.js' }], right: DONE_RIGHT.map(r => r.case === '3.1' ? { ...r, call: 1 } : r) }
		}, {
			runCheck: async command => {
				if (!b.onOldFiles) {
					ran.push(command);
				}
				return { exitCode: command === 'node all.js' && b.count('T1') < 3 ? 1 : 0, output: command === CHECK ? 'stops: true' : 'all: 1', ms: 1, changed: [] };
			}
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, ran.slice(-2).sort(), ran.filter(c => c === 'node all.js').length, b.story('end')], ['Now it really plays.', ['node all.js', CHECK], 2, ['end done']]);
	});

	test('stopped right after the verdict: a fault that a line shows is kept with it', async () => {
		const { b } = bench({
			look: LOOK, compare: () => {
				b.stop.cancel();
				return { other: [] };
			}
		});
		await b.run(runOneAi);
		const [first] = b.store.events.flatMap(e => e.e === 'got' ? [e] : []);
		assert.deepStrictEqual([first.got, /^plays: false\n/.test(first.evidence ?? '')], ['fail', true]);
	});

	// ----- after the corrections, and what two more readers found -----

	/** The files a command leaves in the temporary folder, by when they were made: `stat` prints that. */
	const NOW = () => Math.floor(Date.now() / 1000);
	const looks = (attempts: readonly string[], verdict: Record<string, unknown>): IScript['look'] => (_user, n) => n ? verdict : act(...attempts.map(attempt), read('help.md'));

	test('a command that starts what an earlier one has built runs after that one again', async () => {
		let built = '';
		const run = (fails: boolean) => {
			built = '';
			const { b, ran } = corrected('on', {
				look: looks(['npm run build -- --outDir /tmp/x1/out', 'node /tmp/x1/out/check.js'], { wrong: [{ case: '1.1', what: 'It does not play', call: 2, quote: 'plays: false' }], right: [{ case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2 }] }),
				seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
			}, {
				runCheck: async command => {
					if (/^(?:\[|find) /.test(command)) {
						// (what AnyAgent itself looks at: whether a folder is there, and the logs of a run)
						return { exitCode: 0, output: '', ms: 1, changed: [] };
					}
					if (!b.onOldFiles) {
						ran.push(command);
					}
					const isBuild = command.startsWith('npm');
					if (isBuild && !(fails && built)) {
						built = b.files.get('player.js')!;
					}
					return { exitCode: isBuild && fails && b.count('T1') > 2 ? 2 : 0, output: isBuild ? 'built: 1' : PLAYER[built], ms: 1, changed: [] };
				}
			});
			return b.run(runOneAi).then(r => ({ r, b, ran }));
		};
		const good = await run(false);
		assert.deepStrictEqual([good.r.finalText, good.ran.map(c => c.split(' ')[0]), good.b.story('end')], ['Now it really plays.', ['npm', 'node', 'npm', 'node'], ['end done']]);
		const bad = await run(true);
		assert.match(bad.r.finalText, /Not checked:\n- The player plays by itself: [^\n]*which has to run before, ends with 2: built: 1/);
		assert.strictEqual(bad.ran.length, 3);
	});

	test('AI-145: a slow run that the one that shows the case does all over again is left out after the corrections; when a file is missing, all of them run', async () => {
		const start = (log: string) => `node /tmp/x5/try.mjs > /tmp/x5-${log}.log; cat /tmp/x5-${log}.log`;
		const steps = [`mkdir -p /tmp/x5 && printf 'a' > /tmp/x5/try.mjs`, start('one'), `printf 'b' >> /tmp/x5/try.mjs`, start('two')];
		const run = async (lacks: boolean) => {
			let last = 0;
			const { b, ran } = corrected('on', {
				look: looks(steps, { wrong: [{ case: '1.1', what: 'It does not play', call: 4, quote: 'plays: false' }], right: [{ case: '2.1', call: 4, quote: 'stops: true' }, { case: '2.2', call: 5, quote: 'Press stop.' }, { ...REST, call: 4 }] }),
				seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
			}, {
				runCheck: async command => {
					if (!steps.includes(command)) {
						return { exitCode: 0, output: '', ms: 1, changed: [] };
					}
					if (!b.onOldFiles) {
						ran.push(`${steps.indexOf(command) + 1}`);
					}
					const isSlow = command.startsWith('node');
					const isMissing = lacks && command === steps[3] && ++last === 2;
					return { exitCode: 0, output: isMissing ? `Error: ENOENT: no such file or directory, open '/tmp/x5/try.mjs'` : isSlow ? PLAYER[b.files.get('player.js')!] : 'ok', ms: isSlow ? 200_000 : 5, changed: [] };
				}
			});
			const r = await b.run(runOneAi);
			return [ran.join(' '), r.finalText, ...b.story('end')];
		};
		assert.deepStrictEqual([await run(false), await run(true)], [['1 2 3 4 1 3 4', 'Now it really plays.', 'end done'], ['1 2 3 4 1 3 4 2 4', 'Now it really plays.', 'end done']]);
	});

	test('a command that ends with another number now is read all the same: the lines that are the same show it', async () => {
		const { b } = corrected('half', {
			look: looks([CHECK], { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, { ...REST, quote: 'size: 3' }] }),
			seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }], wrong: [{ n: 2, what: 'It cannot be stopped', quote: 'stops: false' }] })
		}, {
			runCheck: async command => {
				const output = command === CHECK ? `${PLAYER[b.files.get('player.js')!]}\nsize: 3` : 'other: 1';
				return { exitCode: /stops: false/.test(output) ? 1 : 0, output, ms: 1, changed: [] };
			}
		});
		await b.run(runOneAi);
		assert.deepStrictEqual([b.story('got').slice(4), b.story('end')], [['got T1/S1/C1 pass', 'got T1/S1/C2 fail', 'got T1/S1/C3 pass', 'got T1/S1/C4 pass'], ['end not_done']]);
	});

	test('work that does not come to an end is wrong, and still is when it does not after the corrections', async () => {
		const { b } = corrected('on', {
			look: looks(['node hangs.js', CHECK], { wrong: [{ case: '1.1', what: 'It never ends', call: 1, quote: 'Stopped after 600 seconds.' }], right: DONE_RIGHT.map(r => ({ ...r, call: r.call + 1 })) })
		}, { runCheck: async command => command === 'node hangs.js' ? { exitCode: 124, output: 'start: 1', ms: 600_000, changed: [], timedOut: true } : { exitCode: 0, output: 'stops: true', ms: 1, changed: [] } });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('got').slice(4, 5), b.count('seenAgain'), b.story('end')], [['got T1/S1/C1 fail'], 0, ['end not_done']]);
		assert.match(r.finalText, /It never ends/);
		assert.match(b.store.events.flatMap(e => e.e === 'got' ? [e.evidence] : [])[4]!, /^Stopped after 600 seconds\.\n\(The check ran this at/);
	});

	test('what somebody doubts stays not checked when the same line comes out after the corrections', async () => {
		const { b } = corrected('on', { compare: () => ({ other: [], nothing_seen: ['2.1'] }), seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }) });
		await b.run(runOneAi);
		assert.deepStrictEqual(b.story('got').filter(g => / T1\/S1\/C2 /.test(g)), ['got T1/S1/C2 not_run', 'got T1/S1/C2 not_run']);
	});

	test('wrong after the corrections: the command and what it printed stand with it, also when it prints nothing', async () => {
		const { b } = corrected('slow', { look: looks([CHECK], { wrong: [{ case: '1.1', what: 'It does not play', proof: 'node silent.js' }], right: DONE_RIGHT }), still: () => ({ things: [{ n: 1, is: 'wrong', why: 'It is as it was' }] }) }, {
			runCheck: async command => ({ exitCode: command === CHECK ? 0 : 1, output: command === CHECK ? 'stops: true' : '', ms: 1, changed: [] })
		});
		await b.run(runOneAi);
		const got = b.store.events.flatMap(e => e.e === 'got' && e.id === 'T1/S1/C1' ? [e] : []);
		assert.deepStrictEqual(got.map(g => [g.got, /^\(it printed nothing\)\n\(The check ran this at [^\n]*exit code 1\)\n\$ node silent\.js$/.test(g.evidence ?? '')]), [['fail', true], ['fail', true]]);
	});

	test('right after the corrections, and its command prints nothing now: what it said before stands with it', async () => {
		const { b } = corrected('on', { look: looks([CHECK], { wrong: [{ case: '1.1', what: 'It does not play', proof: 'node proof.js' }], right: DONE_RIGHT }) }, {
			runCheck: async command => ({ exitCode: command === CHECK || b.count('T1') > 2 ? 0 : 1, output: command === CHECK ? 'stops: true' : b.count('T1') > 2 ? '' : 'plays: false\n', ms: 1, changed: [] })
		});
		await b.run(runOneAi);
		const got = b.store.events.flatMap(e => e.e === 'got' && e.id === 'T1/S1/C1' ? [e] : []);
		assert.deepStrictEqual(got.map(g => [g.got, g.evidence?.replace(/\d\d:\d\d:\d\d/, 'then')]), [
			['fail', 'plays: false\n(The check ran this at then, 0.0 s, exit code 1)\n$ node proof.js'],
			['pass', '(It printed nothing now. Before the corrections the same command ended with exit code 1 and printed: plays: false)\n(The check ran this at then, 0.0 s, exit code 0)\n$ node proof.js']
		]);
	});

	test('a doubt about a verdict that nothing showed is gone when he gives the line', async () => {
		let asked = 0;
		const { b } = bench({
			work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
			look: (_user, n) => n === 0 ? act(attempt(CHECK), read('help.md')) : { right: [{ case: '1.1', call: 1, quote: n === 1 ? 'it plays well' : 'plays: true' }, ...DONE_RIGHT] },
			compare: user => /1\.1\n/.test(user) && !asked++ && !/plays: true/.test(user) ? { other: [], nothing_seen: ['1.1'] } : { other: [], nothing_seen: [] }
		});
		assert.deepStrictEqual([(await b.run(runOneAi)).finalText, b.count('look')], ['It plays now.', 3]);
	});

	test('a picture that is the very same after the corrections still shows it, another one does not', async () => {
		const after = async (isSame: boolean) => {
			const { b } = corrected('on', {
				look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: [{ case: '2.1', call: 3, quote: 'A red button' }, { case: '2.2', call: 4, quote: 'Press stop.' }, REST] } : act(attempt(CHECK), attempt('node shot.js && cp shot.png /tmp/x2/shot.png'), { name: LOOK_AT_IMAGE_TOOL, args: { path: '/tmp/x2/shot.png' } }, read('help.md')),
				seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
			}, {
				readTools: [tool('read_file'), tool(LOOK_AT_IMAGE_TOOL)], read: async call => ({ text: call.name === LOOK_AT_IMAGE_TOOL ? '(the picture)' : b.files.get('help.md')! }),
				runCheck: async command => ({ exitCode: 0, output: command.startsWith('cksum') ? `${isSame || b.count('T1') < 3 ? 1 : shots} 20\n${NOW()}` : command.includes('stat -c') ? `${NOW()}` : command === CHECK ? PLAYER[b.files.get('player.js')!] : `shot: ${++shots}`, ms: 1, changed: [] })
			});
			let shots = 1;
			await b.run(runOneAi);
			return b.story('got').at(-3);
		};
		assert.deepStrictEqual([await after(true), await after(false)], ['got T1/S1/C2 pass', 'got T1/S1/C2 not_run']);
	});

	test('what it only thought to be wrong, and nobody asked for, is taken out when the corrections changed that place', async () => {
		const run = async (is: string) => {
			const { b } = corrected('on', {
				look: looks([CHECK], { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }, { case: 'none', what: 'The old timer is never stopped' }], right: DONE_RIGHT }),
				seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }), still: () => ({ things: [{ n: 1, is, why: 'The timer is gone' }] })
			});
			const r = await b.run(runOneAi);
			assert.doesNotMatch(b.readBy('T1', 2), /old timer/);
			assert.match(b.readBy('still'), /1\. \(A doubt: the one who tried it thinks so, but he never saw it happen/);
			return [r.finalText, b.story('case_out').length];
		};
		assert.deepStrictEqual(await run('corrected'), ['Now it really plays.', 1]);
		const [text, out] = await run('wrong');
		assert.strictEqual(out, 0);
		assert.match(String(text), /Not checked:\n- The old timer is never stopped: the check only suspects this, it did not see it happen\n/);
	});

	test('nothing ran for what the work does: its own check has to run here, once, also when files were changed after it', async () => {
		const whole = 'has player.js on';
		let clock = 0;
		const { b, ran } = bench({
			look: (user, n) => n === 0 ? act(read('facts.json'), read('help.md')) : /its own check did not run here/.test(user) ? act(attempt(CHECK)) : n > 2 ? { right: [{ case: '1.1', call: 3, quote: 'plays: true' }, { case: '2.1', call: 3, quote: 'stops: true' }, { ...REST, call: 3 }] } : { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'stops: true' }, { case: '2.2', call: 2, quote: 'Press stop.' }, { ...REST, call: 1 }] },
			work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), act({ name: RUN_COMMAND_TOOL, args: { command: whole } }), act(write('report.md', 'It plays.')), say('It plays now.')]
		});
		const now = Date.now;
		// (the check of the one who did the work takes 40 seconds)
		b.meanwhile = () => { clock += 40_000; };
		Date.now = () => now() + clock;
		try {
			const r = await b.run(runOneAi);
			assert.match(b.readBy('look', 0), /\$ has player\.js on\n\(40 s, before his last changes\)/);
			assert.match(b.readBy('look', 2), /its own check did not run here\. The one who did the work ran it like this, and it took 40 s:\nhas player\.js on\nRun it now, once, whole, with "seconds": 600\./);
			assert.deepStrictEqual([r.finalText, ran, b.story('end')], ['It plays now.', [CHECK], ['end done']]);
		} finally {
			Date.now = now;
		}
	});

	// ----- what the last two readers found -----

	test('a long output that AnyAgent keeps in a file: after the corrections the new file is read, and never the old one', async () => {
		const run = async (isKept: boolean) => {
			let runs = 0;
			const { b, ran } = corrected('on', {
				look: (_user, n) => n ? { wrong: [{ case: '1.1', what: 'It does not play', call: 2, quote: 'plays: false' }], right: [{ case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2 }] } : act(attempt('node long.js'), read('/tmp/anyagent-output-1/1.log'), read('help.md')),
				seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
			}, {
				read: async call => ({ text: call.args.path === 'help.md' ? 'Press stop.' : call.args.path === '/tmp/anyagent-output-1/1.log' ? PLAYER.off : PLAYER.on }),
				runCheck: async command => {
					if (command.includes('stat -c')) {
						return { exitCode: 0, output: `${NOW() - (isKept || runs < 2 ? 0 : 3600)}`, ms: 1, changed: [] };
					}
					if (!b.onOldFiles) {
						ran.push(command);
					}
					return { exitCode: 0, output: `the end\n(All of the output: /tmp/anyagent-output-1/${++runs}.log)`, ms: 1, changed: [] };
				}
			});
			return { r: await b.run(runOneAi), b, ran };
		};
		const now = await run(true);
		assert.deepStrictEqual([now.r.finalText, now.ran, now.b.story('end')], ['Now it really plays.', ['node long.js', 'node long.js'], ['end done']]);
		const old = await run(false);
		assert.match(old.r.finalText, /Not checked:\n- The player plays by itself: [^\n]*the file that showed it was not written again\n- The button stops it: [^\n]*not written again/);
	});

	test('AI-104: a file that a command before it had made is gone after the corrections: that one runs again, and it is no fault', async () => {
		// (no words of "node read.js" say that it needs the file)
		const makes = `node -e "require('fs').writeFileSync(require('path').join(dir, 'facts.json'), all)"`;
		const run = async (isWork: boolean) => {
			let isThere = false;
			const { b, ran } = corrected('on', {
				look: looks([makes, 'node read.js'], { wrong: [{ case: '1.1', what: 'It does not play', call: 2, quote: 'plays: false' }], right: [{ case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2 }] }),
				seenAgain: () => isWork ? { wrong: [{ n: 1, what: 'It ends with an error', quote: 'ENOENT: no such file or directory' }] } : { right: [{ n: 1, quote: 'plays: true' }] }
			}, {
				runCheck: async command => {
					if (!b.onOldFiles) {
						ran.push(command);
					}
					if (command === makes) {
						isThere = true;
					}
					// (the files of the check are gone when the corrections begin)
					const isGone = b.count('T1') > 2 && ran.filter(c => c === makes).length < 2;
					return { exitCode: 0, output: command !== 'node read.js' ? '' : isWork && b.count('T1') > 2 ? `Error: ENOENT: no such file or directory, open 'player.css'` : isThere && !isGone ? PLAYER[b.files.get('player.js')!] : `Error: ENOENT: no such file or directory, open '/tmp/x/facts.json'`, ms: 1, changed: [] };
				}
			});
			return { r: await b.run(runOneAi), b, ran: ran.filter(c => /^node/.test(c)) };
		};
		const gone = await run(false);
		assert.deepStrictEqual([gone.ran, gone.b.story('end'), gone.r.finalText], [[makes, 'node read.js', 'node read.js', makes, 'node read.js'], ['end done'], 'Now it really plays.']);
		// (what the work itself lacks is no reason to run everything again)
		const lacks = await run(true);
		assert.deepStrictEqual([lacks.ran, lacks.b.story('end')], [[makes, 'node read.js', 'node read.js'], ['end not_done']]);
	});

	test('a copy of the work in a folder of its own is put aside before the command runs again, on the corrected files and after the old ones; in the end both go', async () => {
		const command = 'cp -R . /tmp/t85 && node /tmp/t85/check.js';
		/** The folders in the temporary one, with the player that was copied there. */
		const there = new Map<string, string>([['/tmp/of-the-user', 'on']]);
		let clock = 0;
		const born = new Map<string, number>();
		const run = async (isSeen: boolean) => {
			const { b } = corrected('on', {
				look: looks([command], { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }], right: DONE_RIGHT }), seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
			}, {
				places: {
					at: async path => there.has(path) ? { isLink: false, isFolder: true, born: born.get(path) ?? 0, changed: 0 } : undefined,
					namesIn: async () => [],
					move: async (from, to) => {
						there.set(to, there.get(from)!);
						born.set(to, born.get(from)!);
						there.delete(from);
					},
					remove: async path => { there.delete(path); }
				},
				runCheck: async c => {
					if (c === command && !there.has('/tmp/t85')) {
						there.set('/tmp/t85', b.files.get('player.js')!);
						born.set('/tmp/t85', ++clock);
					}
					return { exitCode: 0, output: c === command ? PLAYER[there.get('/tmp/t85')!] : /lsof/.test(c) && isSeen ? 'looked' : '', ms: 1, changed: [] };
				}
			});
			assert.strictEqual((await b.run(runOneAi)).finalText, 'Now it really plays.');
			return b.store.events.flatMap(e => e.e === 'note' && e.text.startsWith('The check') ? [e.text.replace(/before-[\w-]+/g, 'before-')] : []);
		};
		assert.deepStrictEqual([await run(true), [...there.keys()]], [['The check had put this into a temporary folder. It is deleted now: /tmp/t85.before-, /tmp/t85'], ['/tmp/of-the-user']]);
		assert.deepStrictEqual([await run(false), there.size], [[
			'The check has left this in a temporary folder, because it is not certain that nobody else needs it: /tmp/t85.before- (nobody could see whether a program has it open), /tmp/t85 (nobody could see whether a program has it open)'
		], 3]);
	});

	test('two different faults in one reply stay two; the same one in other words, when he is asked for the line, stays one', async () => {
		const faults = (...all: readonly (readonly [what: string, quote?: string])[]) => ({ wrong: all.map(([what, quote]) => ({ case: 'none', what, ...(quote ? { call: 1, quote } : {}) })), right: [{ case: '1.1', call: 1, quote: 'stops: true' }, ...DONE_RIGHT] });
		const run = async (first: object, second: object) => {
			const { b } = bench({ look: (_user, n) => n === 0 ? act(attempt(CHECK), read('help.md')) : n === 1 ? first : second, work: [WORK, say('It plays now.'), say('It is so.')] });
			await b.run(runOneAi);
			return b.store.job.tasks[0].steps[0].cases.slice(4).map(c => c.what);
		};
		assert.deepStrictEqual(await run(faults(['add.py ends with 1 for a negative number'], ['sub.py ends with 1 for a negative number']), {}), ['Also found: add.py ends with 1 for a negative number', 'Also found: sub.py ends with 1 for a negative number']);
		assert.deepStrictEqual(await run(faults(['The save button does nothing when the list is empty'], ['The delete button does nothing when the list is empty']), {}), ['Also found: The save button does nothing when the list is empty', 'Also found: The delete button does nothing when the list is empty']);
		assert.deepStrictEqual(await run(faults(['The save button does nothing when the list is empty']), faults(['The save button still does nothing while the list is empty', 'plays: false'])), ['Also found: The save button does nothing when the list is empty']);
	});

	test('Continue: a suspected fault that was taken out is not asked for again; when it is found, it is a new case and is named', async () => {
		const first = corrected('on', {
			look: looks([CHECK], { wrong: [{ case: '1.1', what: 'It does not play', call: 1, quote: 'plays: false' }, { case: 'none', what: 'The old timer is never stopped' }], right: DONE_RIGHT }),
			seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] }), still: () => ({ things: [{ n: 1, is: 'corrected', why: 'The timer is gone' }] })
		}).b;
		await first.run(runOneAi);
		assert.strictEqual(first.story('case_out').length, 1);
		const right = [{ case: '1.1', call: 1, quote: 'plays: true' }, ...DONE_RIGHT];
		const again = async (look: object) => {
			const { b } = bench({ look: (_user, n) => n ? look : act(attempt(CHECK), read('help.md')), work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.'), say('It is so.')] }, {}, first.store.events);
			const r = await b.run(runOneAi);
			assert.doesNotMatch(b.readBy('look', 0), /old timer/);
			return [r.finalText, b.story('end').at(-1)];
		};
		assert.deepStrictEqual(await again({ right }), ['It plays now.', 'end done']);
		const [text, end] = await again({ right, wrong: [{ case: 'none', what: 'The old timer is never stopped', call: 1, quote: 'stops: true' }] });
		assert.deepStrictEqual([end, String(text).split('\n\n').slice(0, 2)], ['end not_done', ['Everything you asked for works, but 1 other thing is wrong now.', 'Also wrong now:\n- The old timer is never stopped']]);
	});

	test('wrong, corrected with Continue, and then nobody could look: that is not checked, and not called wrong', async () => {
		const first = bench({ look: LOOK, work: [WORK, say('It plays now.'), say('Nothing more.')] }).b;
		await first.run(runOneAi);
		const { b } = bench({ look: () => { throw new Error('HTTP 400'); }, work: [act(write('player.js', 'on')), say('It plays now.')] }, {}, first.store.events);
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('got').slice(-4), b.story('end').at(-1)], [['got T1/S1/C1 not_run', 'got T1/S1/C2 not_run', 'got T1/S1/C3 not_run', 'got T1/S1/C4 not_run'], 'end done']);
		assert.match(r.finalText, /Not checked:\n- Nobody else looked at the finished work: [^\n]*\n- The player plays by itself: It was wrong before the last changes \(It does not play\), and it was not checked again\n- The button stops it: It was right before the last changes, and it was not checked again/);
	});

	test('after the corrections he calls it right with a word that shows nothing: he is asked for the line once more', async () => {
		const says = (...quotes: string[]) => (_user: string, n: number) => ({ right: [{ n: 1, quote: quotes[n] }] });
		const good = corrected('on', { seenAgain: says('true', 'plays: true') });
		await good.b.run(runOneAi);
		assert.match(good.b.readBy('seenAgain', 1), /^Nothing shows these verdicts:\n- 1: "true" stands in nearly every output[^]*put the case into "not_shown"\.$/);
		assert.deepStrictEqual([good.b.count('seenAgain'), good.b.story('end')], [2, ['end done']]);
		// (only once. Then nobody has seen it)
		const never = corrected('on', { seenAgain: says('true', 'true', 'plays: true') });
		const r = await never.b.run(runOneAi);
		assert.strictEqual(never.b.count('seenAgain'), 2);
		assert.match(r.finalText, /Not checked:\n- The player plays by itself/);
	});

	test('nothing was changed after a fault that a run showed: it is wrong as before, and nobody is asked', async () => {
		const { b } = bench({ look: LOOK, work: [WORK, say('It plays now.'), say('It is right so: it plays when it is wanted.')] });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.count('still'), b.story('end')], [0, ['end not_done']]);
		assert.doesNotMatch(r.finalText, /Something was changed/);
	});

	/** Run after run on what the one before has left: what the look sees, what the AI does. */
	async function goesOn(from: EngineBench, look: IScript['look'], work: IScript['work'][string], over: Partial<IJobHost> = {}) {
		const { b } = bench({ look, work }, over, from.store.events);
		return { b, text: (await b.run(runOneAi)).finalText, got: b.story('got').slice(-4).map(g => g.split(' ').at(-1)), end: b.story('end').at(-1) };
	}
	const failed = async () => {
		const { b } = bench({ look: LOOK, work: [WORK, say('It plays now.'), say('Nothing more.')] });
		await b.run(runOneAi);
		return b;
	};
	const noLook = () => { throw new Error('HTTP 400'); };

	test('what was seen on these very files stands when the next check does not come to it', async () => {
		const kept = { got: ['fail', 'pass', 'pass', 'pass'], end: 'end not_done' };
		const of = async (look: IScript['look']) => {
			const { got, end, text } = await goesOn(await failed(), look, [say('It is right so.'), say('It is right so.')]);
			assert.match(text, /The player plays by itself: It does not play/);
			return { got, end };
		};
		assert.deepStrictEqual([
			await of((_user, n) => n ? { right: [{ case: '1.1' }] } : act(read('help.md'))), await of((_user, n) => n ? noLook() : act(read('help.md'))), await of(noLook)
		], [kept, kept, kept]);
	});

	test('changed by a commit, or in a run before that was stopped: nobody has seen it as it is now', async () => {
		const changes: IJobHost['changes'] = call => call.name === 'write_file' || call.name === RUN_COMMAND_TOOL ? 'files' : undefined;
		const commit = await goesOn(await failed(), noLook, [act({ name: RUN_COMMAND_TOOL, args: { command: 'git commit --amend -m "It plays"' } }), say('It plays now.')], { changes });
		assert.deepStrictEqual([commit.got, commit.end], [['not_run', 'not_run', 'not_run', 'not_run'], 'end done']);
		const tested = await goesOn(await failed(), noLook, [act({ name: RUN_COMMAND_TOOL, args: { command: 'npm test' } }), say('It is right so.'), say('It is right so.')], { changes });
		assert.deepStrictEqual([tested.got[0], tested.end], ['fail', 'end not_done'], 'a test changes nothing');

		const stopped: { b: EngineBench } = bench({
			look: noLook, work: [act(write('player.js', 'slow')), () => {
				stopped.b.stop.cancel();
				return say('...');
			}]
		}, {}, (await failed()).store.events);
		await stopped.b.run(runOneAi);
		assert.strictEqual(stopped.b.story('end').at(-1), 'end stopped');
		const last = await goesOn(stopped.b, noLook, [say('It is right so.')]);
		assert.deepStrictEqual([last.got, last.end], [['not_run', 'not_run', 'not_run', 'not_run'], 'end done']);
		const { text } = await goesOn(last.b, noLook, [say('It is right so.')]);
		assert.match(text, /\n- The player plays by itself: It was wrong before the last changes \(It does not play\), and it was not checked again\n- The button stops it: It was right before/);
	});

	test('the AI breaks off in the middle of its corrections: that is not finished, and Continue goes on', async () => {
		const { b } = bench({ look: LOOK, work: [WORK, say('It plays now.'), act(write('player.js', 'slow')), say(''), say(''), say(''), say('')] });
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([b.story('end'), !!r.progress], [['end not_done'], true]);
		assert.match(b.store.events.flatMap(e => e.e === 'end' ? [e.why ?? ''] : [])[0], /^The work is not finished: The AI stopped in the middle of its corrections\./);
	});

	test('after the corrections everything runs in the order it had, and a line that was run at two moments runs twice', async () => {
		const items: string[] = [];
		let isMade = false;
		const [LIST_ALL, ADD, DONE] = ['cat /tmp/l85/items.txt | node show.js', 'mkdir -p /tmp/l85 && node add.js > /tmp/l85/items.txt', 'node done.js > /tmp/l85/items.txt'];
		const ran: string[] = [];
		const { b } = bench({
			list: () => act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'A list', cases: ['A new item is open', 'Done marks it', 'The player plays by itself'] }] } }),
			work: [WORK, say('It works now.'), act(write('player.js', 'on')), say('Now it really works.')],
			look: (_user, n) => n ? { right: [{ case: '1.1', call: 2, quote: 'item milk: open' }, { case: '1.2', call: 4, quote: 'item milk: done' }, { case: '2.1', call: 5, quote: 'stops: true' }], wrong: [{ case: '1.3', what: 'It does not play', call: 5, quote: 'plays: false' }] } : act(...[ADD, LIST_ALL, DONE, LIST_ALL, CHECK].map(attempt)),
			seenAgain: () => ({ right: [{ n: 1, quote: 'plays: true' }] })
		}, {
			runCheck: async command => {
				if ([LIST_ALL, ADD, DONE, CHECK].includes(command)) {
					if (!b.onOldFiles) {
						ran.push(command);
					}
				}
				if (command === ADD || command === DONE) {
					isMade = true;
					items.splice(0, 1, command === ADD ? 'open' : 'done');
				} else if (command.includes('&& mv ')) {
					isMade = false;
				}
				const output = command === LIST_ALL ? `item milk: ${items[0]}` : command === CHECK ? PLAYER[b.files.get('player.js')!] : command.includes(' || echo ') && !isMade ? '0\n1' : '';
				return { exitCode: 0, output, ms: 1, changed: [] };
			}
		});
		const r = await b.run(runOneAi);
		assert.deepStrictEqual([r.finalText, ran.slice(5)], ['Now it really works.', [ADD, LIST_ALL, DONE, LIST_ALL, CHECK]]);
	});

	test('stopped while he is asked for a line: what was seen and compared before counts', async () => {
		const { b } = bench({
			work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
			look: (_user, n) => {
				if (n > 1) {
					b.stop.cancel();
				}
				return n ? { right: [{ case: '1.1', call: 1, quote: 'plays: true' }, { case: '2.1', call: 1, quote: 'nowhere: 1' }] } : act(attempt(CHECK), read('help.md'));
			}
		});
		await b.run(runOneAi);
		assert.deepStrictEqual(b.story('got').slice(0, 2), ['got T1/S1/C1 pass', 'got T1/S1/C2 not_run']);
	});

	// (the second one: the card opens the whole temporary folder as well, as the cards of the user do)
	for (const folders of [undefined, ['/proj', '/tmp']]) {
		test(`AI-104: a script it wrote is there for its next try and for the corrections, is written anew after them, and is gone at the end${folders ? ', also when the card may write in /tmp' : ''}`, async () => {
			const PROBE = '/tmp/v/probe.mjs';
			const [WRITES, RUNS] = [`mkdir -p /tmp/v && cat > ${PROBE} <<'EOF'\nmeasure()\nEOF`, `node ${PROBE}`];
			const ran: string[] = [];
			const { b } = bench({
				look: (_user, n) => n === 0 ? act(attempt(WRITES)) : n === 1 ? act(attempt(RUNS), read('help.md'))
					: { wrong: [{ case: '1.1', what: 'It does not play', call: 2, quote: 'plays: false', proof: `${RUNS} | grep "plays: true"` }], right: [{ case: '2.1', call: 2, quote: 'stops: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2 }] },
				work: [WORK, say('It plays now.'), () => { ran.push(`corrected, script: ${b.files.get(PROBE)}`); return act(write('player.js', 'on')); }, say('Now it really plays.')]
			}, {
				...(folders ? { folders: () => folders } : {}),
				places: { at: async () => b.files.has(PROBE) ? { isLink: false, isFolder: false, born: 1, changed: 0 } : undefined, namesIn: async () => [], move: async () => { }, remove: async () => { } },
				runCheck: async command => {
					const isScript = command.includes(RUNS);
					if (!b.onOldFiles && (command === WRITES || isScript)) {
						ran.push(`${isScript ? 'runs' : 'writes'}, script: ${b.files.get(PROBE)}`);
					}
					if (command === WRITES) {
						b.files.set(PROBE, 'measure()');
					}
					const says = PLAYER[b.files.get('player.js')!];
					return { exitCode: command.includes('grep') && !says.includes('plays: true') ? 1 : 0, output: isScript ? says : '', ms: 1, changed: [], ...(command === WRITES ? { own: [PROBE] } : {}) };
				}
			});
			const r = await b.run(runOneAi);
			const [made, none] = ['script: measure()', 'script: undefined'];
			assert.deepStrictEqual([ran, r.finalText, b.count('look'), b.files.has(PROBE)], [[`writes, ${none}`, `runs, ${made}`, `runs, ${made}`, `corrected, ${made}`, `writes, ${none}`, `runs, ${made}`, `runs, ${made}`], 'Now it really plays.', 3, false]);
		});
	}

	test('AI-104: what has to go for room keeps its number and the lines of its cases, says that it still counts, and is not cut twice', () => {
		const long = `call 12 (it ran in /tmp/v):\nexit_code: 0\nstarted\n${'x'.repeat(5000)}\ncase 1.1: plays: true\ncase 2.1: stops: true`;
		const kept = leftOutOfLook(long)!;
		assert.match(kept, /^call 12 \(it ran in \/tmp\/v\):\n\[This was left out here to save room\. AnyAgent still has all of it: a line of it counts with the number of this call, and nothing has to run again for that\.[^\n]* Its lines for the cases:\]\ncase 1\.1: plays: true\ncase 2\.1: stops: true$/);
		assert.strictEqual(leftOutOfLook(kept), kept);
		// (of two outputs nobody could tell which one a line is from; the result of the list is no call)
		assert.doesNotMatch(leftOutOfLook('call 3:\nON THE OLD FILES:\ncase 1.1: plays: false\n\nON THE FINISHED WORK:\ncase 1.1: plays: true')!, /plays/);
		assert.strictEqual(leftOutOfLook('1.1 It plays by itself'), undefined);
		const part = (text: string, latest = false) => ({ kind: 'tool_result' as const, latest, get: () => text, set: (t: string) => { text = t; } });
		const parts = [part(long), part('y'.repeat(4000)), part('the newest', true)];
		const report = shrinkToFit(parts, 0, 1000, { keepRecent: Infinity, maxChars: Infinity, leftOut: leftOutOfLook });
		assert.deepStrictEqual([report.toolResultsShortened, report.fits, parts.map(p => p.get())], [2, true, [kept, EARLIER_TOOL_RESULT_NOTE, 'the newest']]);
	});

	test('what a run of its own has written to a temporary file may be read in the next call', async () => {
		const { b } = bench({
			work: [act(write('player.js', 'on'), write('help.md', 'Press stop.')), say('It plays now.')],
			look: looks([`${CHECK} > /tmp/x3/out.txt`, 'grep plays /tmp/x3/out.txt'], { right: [{ case: '1.1', call: 2, quote: 'plays: true' }, { case: '2.1', call: 2, quote: 'plays: true' }, { case: '2.2', call: 3, quote: 'Press stop.' }, { ...REST, call: 2, quote: 'plays: true' }] })
		}, { runCheck: async command => ({ exitCode: 0, output: command.includes('stat -c') ? `${NOW()}` : command.startsWith('grep') ? 'plays: true' : '', ms: 1, changed: [] }) });
		assert.deepStrictEqual([(await b.run(runOneAi)).finalText, b.count('look')], ['It plays now.', 2]);
		assert.match(b.store.events.flatMap(e => e.e === 'got' ? [e.evidence] : [])[0]!, /\$ grep plays \/tmp\/x3\/out\.txt\n\(It reads what this has written at \d\d:\d\d:\d\d, [^)]*exit code 0\)\n\$ node check\.js > \/tmp\/x3\/out\.txt$/);
	});
});
