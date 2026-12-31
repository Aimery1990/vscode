/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { timeout } from '../../../../../../base/common/async.js';
import { URI } from '../../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../../customModules/common/anyagentAccountData.js';
import { FINISHED_WITHOUT_NOTICE } from '../../../browser/aiAgentCardRunner.js';
import { forgetPrograms } from '../../../browser/orchestration/cardJob.js';
import { isOneAi } from '../../../common/orchestration/jobModel.js';
import { jsonReply, ScriptedReply } from '../fakeLlmTransport.js';
import { act, Args, Card, command, Computer, ICardWorld, pictureOf, read, rewrite, say, write } from './cardOnComputer.js';

/*
 * AI-66: a card with "One AI (Beta)" on a computer: the card, the file and command tools, the limit of the run, the
 * questions to the user and the copies of the files are the real ones, only the model is scripted.
 */
suite('AI-66 a card with One AI on the computer', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => {
		forgetPrograms();
		resetCurrentAnyAgentAccountForTests();
	});

	const begin = async (files: Parameters<Computer['begin']>[0] = { 'a.txt': 'green' }) => {
		const on = store.add(new Computer());
		await on.begin(files);
		return { on, card: store.add(new Card(on)) };
	};
	const ONE = { agentEffort: 'one' as const };
	const attempt = (line: string, more: Args = {}): [string, Args] => ['try_command', { command: line, ...more }];
	const right = jsonReply({ right: [{ case: '1.1', call: 1, quote: 'a.txt says: red' }] });
	const list: NonNullable<ICardWorld['roles']> = { list: () => act(['list_points', { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] }]) };
	/** The old files are tried only for what has to be as before. */
	const asOld: NonNullable<ICardWorld['roles']> = { list: () => act(['list_points', { points: [{ from: 'request', point: 'Make it red', as_before: ['a.txt says red'] }] }]) };
	/** The look says these things one after the other, then that all is right. */
	const looks = (...turns: ScriptedReply[]): NonNullable<ICardWorld['roles']> => ({ ...list, look: (_read, n) => turns[n] ?? right });
	const work: ICardWorld['work'] = { T1: [act(...rewrite('a.txt', 'red')), say('It is red.')] };
	/** What the look read, all tool results. */
	const lookRead = (card: Card) => card.transport.roleRequests.filter(q => q.role === 'look').flatMap(q => q.req.body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content);

	test('what the look tries leaves nothing behind: a file its command names, one it does not name, a new one, a deleted one', async () => {
		const SHOT = 'results/shot.png';
		const { on, card } = await begin({ 'a.txt': 'green', 'data.json': 'mine', 'old.txt': 'old', [SHOT]: pictureOf('old') });
		const r = await card.run({
			config: ONE, goal: 'Make it red.', work,
			roles: { ...looks(act(attempt('put data.json example && has a.txt red')), act(attempt('shoot new && has a.txt red')), act(attempt('put new.txt x && erase old.txt')), act(attempt('has a.txt red', { before: true }))), ...asOld }
		});
		assert.deepStrictEqual([r.stopReason, String(r.output).includes('It is red.'), await on.text('a.txt'), await on.text('data.json'), await on.text('new.txt'), await on.text('old.txt')], ['done', true, 'red', 'mine', undefined, 'old'], r.notices.join('\n'));
		assert.ok((await on.files.readFile(URI.file(`/p/${SHOT}`))).value.equals(pictureOf('old')), 'the picture is the old one, byte by byte');
		const seen = lookRead(card).join('\n');
		assert.match(seen, /It changed [^\n]*data\.json[^\n]*That is not kept/);
		assert.match(seen, /exit_code: 1\na\.txt says: green/, 'the files from before the work');
		assert.deepStrictEqual(r.changes?.map(c => c.effect ?? c.title), ['a.txt'], 'only the work itself is listed as changed');
	});

	test('AI-109: the look reads more than the context size of the card: its oldest results go, what they showed counts, and the log says it', async () => {
		const long = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`long${i}.txt`, Array.from({ length: 400 }, (_l, n) => `line ${n} of ${i} ${'x'.repeat(50)}`).join('\n')]));
		const { card } = await begin({ 'a.txt': 'green', ...long });
		const r = await card.run({ config: { ...ONE, agentContextTokens: 32000 }, goal: 'Make it red.', work, roles: looks(act(attempt('has a.txt red')), ...Object.keys(long).map(f => act(read(`/p/${f}`)))) });
		assert.deepStrictEqual([r.stopReason, String(r.output)], ['done', 'It is red.'], r.notices.join('\n'));
		assert.match(lookRead(card).join('\n'), /call 2:\n\[This was left out here to save room/);
		const log = await card.logText();
		assert.strictEqual(log.match(/"role":"verifier"[^\n]*its oldest tool results were shortened/g)?.length, 1);
	});

	test('Stop while the look tries the old files: the work is there again', async () => {
		const { on, card } = await begin();
		const held = on.hold('trying');
		void held.there.p.then(() => card.stop.cancel());
		const r = await card.run({ config: ONE, goal: 'Make it red.', work, roles: { ...looks(act(attempt('has a.txt green && hold trying', { before: true }))), ...asOld } });
		assert.deepStrictEqual([r.stopReason, await on.text('a.txt'), !!r.progress?.job], ['cancelled', 'red', true]);
	});

	test('a command that leaves the folders asks the user, yes and no; the look asks nobody', async () => {
		for (const answer of ['once', 'deny'] as const) {
			const { on, card } = await begin();
			const r = await card.run({
				config: ONE, goal: 'Make it red.', answer: () => ({ answer }), roles: looks(act(attempt('put /work/out/look.txt x'))),
				work: { T1: [act(command('put /work/out/x.txt red')), act(...rewrite('a.txt', 'red')), say('It is red.')] }
			});
			assert.deepStrictEqual([r.stopReason, card.asked.map(q => q.missing), await on.text('/work/out/x.txt'), await on.text('/work/out/look.txt'), await on.text('a.txt')], ['done', ['/work/out'], answer === 'once' ? 'red' : undefined, undefined, 'red']);
			assert.deepStrictEqual(on.ran.filter(x => !x.limit), [], 'every program has the limit');
		}
	});

	test('CI-300: nobody answers a request and the work is done without it: nothing to go on with; something is not done: Continue', async () => {
		for (const isDone of [true, false]) {
			const { card } = await begin();
			const wrong = jsonReply({ wrong: [{ case: '1.1', what: 'It is green', seen: 'a.txt says: green', proof: 'has a.txt red' }] });
			const r = await card.run({
				config: ONE, goal: 'Make it red.', answer: () => ({ answer: 'timeout', waitedSec: 10 }), roles: isDone ? looks(act(attempt('has a.txt red'))) : { ...list, look: () => wrong },
				work: { T1: [act(command('put /work/out/x.txt red')), ...(isDone ? [act(...rewrite('a.txt', 'red'))] : []), say('It is red.'), say('It is red.')] }
			});
			const said = r.notices.filter(n => /because nobody answered/.test(n));
			assert.deepStrictEqual([!!r.progress, said.includes(FINISHED_WITHOUT_NOTICE)], [!isDone, isDone], JSON.stringify([r.stopReason, r.notices]));
			assert.ok(r.notices.some(n => /^Decided without you/.test(n)), 'what was not allowed is still said');
		}
	});

	test('a file in a protected location: nobody reads it without asking, and its path is in nothing that is saved for others', async () => {
		const { on, card } = await begin({ 'a.txt': 'green', 'vault.txt': 'the secret words' });
		await on.permissions.addEntry('/p/vault.txt');
		const r = await card.run({
			config: ONE, goal: 'Make it red.', answer: () => ({ answer: 'deny' }), roles: looks(act(read('vault.txt'))),
			work: { T1: [act(read('vault.txt')), act(...rewrite('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([r.stopReason, card.asked.length > 0, await on.text('vault.txt')], ['done', true, 'the secret words']);
		assert.doesNotMatch(JSON.stringify([card.transport.requests.map(q => q.body), card.transport.roleRequests.map(q => q.req.body), await card.logText()]), /the secret words/);
	});

	test('without Run commands: nothing is run, the look reads, and the run says what it saw', async () => {
		const { on, card } = await begin();
		const programs = on.ran.length;
		const r = await card.run({ config: { ...ONE, agentTools: ['files.read', 'files.create', 'files.change'] }, goal: 'Make it red.', roles: looks(act(read('a.txt'))), work });
		assert.deepStrictEqual([r.stopReason, String(r.output), await on.text('a.txt')], ['done', 'It is red.', 'red']);
		const tools = card.transport.roleRequests.filter(q => q.role === 'look').flatMap(q => (q.req.body.tools as { function: { name: string } }[]).map(t => t.function.name));
		assert.ok(!tools.includes('try_command') && tools.includes('list_points'), String([...new Set(tools)]));
		assert.ok(on.ran.slice(programs).every(p => !/a\.txt/.test(p.script)), 'no program worked on the project');
	});

	test('a question changes no file, its answer is looked at once, and nothing stands behind it', async () => {
		const { on, card } = await begin();
		const green = jsonReply({ right: [{ case: '1.1', call: 1, quote: 'a.txt says: green' }] });
		const roles: ICardWorld['roles'] = { list: () => act(['list_points', { points: [{ from: 'request', point: 'Which color is in a.txt', cases: ['The answer names the color in a.txt'] }] }]), look: (_read, n) => n ? green : act(attempt('has a.txt green')) };
		const r = await card.run({ config: ONE, goal: 'Which color is in a.txt?', roles, work: { T1: [act(read('a.txt')), say('It is green.')] } });
		assert.deepStrictEqual([r.stopReason, String(r.output), await on.names(), r.changes ?? []], ['done', 'It is green.', ['a.txt'], []]);
		assert.ok(isOneAi(card.now().job!.events));
	});

	test('AI-82, AI-89: the same search again and again, with another limit each time: it is asked, and it is stopped only when another look says that it does not get further', async () => {
		const run = async (looks: readonly string[]) => {
			const { card } = await begin({ 'a.txt': 'green', 'long.txt': Array.from({ length: 300 }, (_, i) => `line ${i + 1} is ${(i + 1) * 7}`).join('\n') });
			let reads = 0;
			const looked: number[] = [];
			const r = await card.run({
				config: ONE, goal: 'Make it red.', work: {}, roles: { ...list, look: () => jsonReply({ wrong: [{ case: '1.1', what: 'It is green', seen: 'a.txt says: green', proof: 'has a.txt red' }] }) },
				model: async req => {
					const said = (req.body.messages as { content: unknown }[]).map(m => String(m.content));
					if (said[0].startsWith('An AI works on a task for a user, with tools.')) {
						assert.match(said[1], /ITS LAST CALLS, THE NEWEST AT THE END ===\n[^]*search_files \{"folder":"\/p","query":"line 2","max_results":1\d\d\}\n {3}-> /);
						looked.push(reads);
						return say(looks[Math.min(looked.length, looks.length) - 1]);
					}
					return req.body.tools ? act(['anyagent_search_files', { folder: '/p', query: 'line 2', max_results: 150 + ++reads }]) : say('I could not see it.');
				}
			});
			const said = (card.transport.requests.at(-1)!.body.messages as { content: unknown }[]).map(m => String(m.content));
			return { looked, r, now: [reads, r.stopReason, r.goalNotReached, said.filter(m => /You have done almost the same thing 1\d times/.test(m)).length, said.filter(m => m.startsWith('AnyAgent asks')).length, said.some(m => m.startsWith('CHANGE YOUR APPROACH'))] };
		};
		const NO = '{"new": "", "same": [], "further": false}';
		const first = await run([NO]);
		assert.deepStrictEqual([first.looked, first.now], [[26], [26, 'no_progress', true, 1, 4, false]], 'the answers are word for word the same too: it is asked at 6, 12, 18 and 20, and the fifth time is the end');
		assert.match(String(first.r.output), /^Failed\. What you asked for does not work\.\nAnyAgent stopped the AI: its last calls only repeated what was there before\. [^\n]+\n\nDoes not work:\n- [^]*\n\nWhat the AI said last \(the check did not confirm it\):\nI could not see it\.(?:\n|$)/);
		const later = await run(['{"new": "line 2 was found", "same": [], "further": true}', 'I cannot say.', 'I cannot say.', NO]);
		assert.deepStrictEqual([later.looked, later.now.slice(0, 2)], [[26, 32, 32, 38], [38, 'no_progress']], 'a yes, and a reply nobody can read (it is asked for the JSON once more): it goes on, and is looked at again at the next stall');
	});

	test('AI-89: calls that are never run, for their arguments are no JSON, count as repeats: whoever looks at the last calls sees them too', async () => {
		const { card } = await begin({ 'a.txt': 'green' });
		const looked: string[] = [];
		let calls = 0;
		const r = await card.run({
			config: ONE, goal: 'Make it red.', work: {}, roles: { ...list, look: () => jsonReply({ wrong: [{ case: '1.1', what: 'It is green', seen: 'a.txt says: green', proof: 'has a.txt red' }] }) },
			model: async req => {
				const said = (req.body.messages as { content: unknown }[]).map(m => String(m.content));
				if (said[0].startsWith('An AI works on a task for a user, with tools.')) {
					looked.push(said[1]);
					return say('{"new": "", "further": false}');
				}
				calls++;
				return req.body.tools ? { ...say('Now I write it.'), tools: [{ name: 'anyagent_write_file', args: {}, rawArgs: '{"path": "/p/a.txt", "content": red', id: `call_${calls}` }] } : say('I could not write it.');
			}
		});
		assert.deepStrictEqual([r.stopReason, looked.length], ['no_progress', 1]);
		const last = looked[0].slice(looked[0].indexOf('ITS LAST CALLS'));
		assert.ok((last.match(/\n\d+\. write_file \{"path": "\/p\/a\.txt", "content": red\n {3}-> /g)?.length ?? 0) > 20, last);
		assert.match(looked[0], /No file was changed so far\. Calls since then: \d\d\./);
	});

	// ----- Stop and Continue at every moment -----

	/** Two files, one with a tool and one with a command; it goes on from wherever it was stopped. */
	const both = (on: Computer): ICardWorld => ({
		config: ONE, goal: 'Make a.txt red and b.txt blue.', work: {},
		roles: { ...list, look: (_read, n) => n ? right : act(attempt('has a.txt red', { before: true }), attempt('put data.json x && has a.txt red')) },
		model: async () => await on.text('a.txt') !== 'red' ? act(...rewrite('a.txt', 'red')) : await on.text('b.txt') !== 'blue' ? act(command('put b.txt blue')) : say('a.txt is red and b.txt is blue.')
	});
	const files = async (on: Computer) => [await on.text('a.txt'), await on.text('b.txt'), await on.text('data.json')];

	const atEveryMoment = async (count: number, stops: readonly string[], world: (on: Computer, card: Card, at: number) => Partial<ICardWorld>) => {
		const wrong: unknown[] = [];
		for (let at = 1; at <= count; at++) {
			forgetPrograms();
			const { on, card } = await begin({ 'a.txt': 'green', 'b.txt': 'green', 'data.json': 'mine' });
			const r = await card.run({ ...both(on), ...world(on, card, at) });
			on.onProgram = undefined;
			const state = async () => JSON.stringify([on.ran.length, await files(on), card.now().job!.events.length]);
			const then = await state();
			await timeout(20);
			const now = await state();
			const next = r.stopReason === 'done' ? r : await card.run({ ...both(on), resume: r.progress });
			const end = await files(on);
			if (!['done', ...stops].includes(r.stopReason) || then !== now || JSON.parse(then)[1][2] !== 'mine' || next.stopReason !== 'done' || String(end) !== 'red,blue,mine' || on.ran.some(x => !x.limit)) {
				wrong.push({ at, stop: r.stopReason, error: r.error, then, now, next: next.stopReason, nextError: next.error, end });
			}
		}
		return wrong;
	};
	const countAll = async () => {
		const { on, card } = await begin({ 'a.txt': 'green', 'b.txt': 'green', 'data.json': 'mine' });
		let calls = 0;
		const r = await card.run({ ...both(on), onCall: n => { calls = n; } });
		assert.deepStrictEqual([r.stopReason, await files(on)], ['done', ['red', 'blue', 'mine']]);
		return { calls, programs: on.ran.length };
	};

	test('Stop at every moment: the run ends, nothing goes on after it, the files are right, and Continue finishes the job', async () => {
		const { calls, programs } = await countAll();
		assert.ok(calls >= 7 && programs >= 4, `${calls} calls, ${programs} programs`);
		assert.deepStrictEqual(await atEveryMoment(calls, ['cancelled'], (_on, card, at) => ({ onCall: n => { if (n === at) { card.stop.cancel(); } } })), []);
		assert.deepStrictEqual(await atEveryMoment(programs, ['cancelled'], (on, card, at) => { on.onProgram = n => { if (n === at) { card.stop.cancel(); } }; return {}; }), []);
	}).timeout(60_000);

	/** Its command changes a file of the user. `before`: it runs on the files from before the work as well. */
	const spoils = (before: boolean): ICardWorld => ({
		config: ONE, goal: 'Make it red.', work: { T1: [act(...rewrite('a.js', 'red')), say('It is red.')] },
		roles: { ...(before ? asOld : list), look: (_read, n) => n ? right : act(attempt('put data.json x && has a.js red && hold trying', before ? { before: true } : {})), faults: () => jsonReply({ faults: [] }) }
	});
	const now = async (on: Computer) => [await on.text('a.js'), await on.text('data.json')];

	test('AI-120: Stop while somebody reads the changes and a command that has changed a file of the user still runs, on the finished work and on the old files', async () => {
		for (const before of [false, true]) {
			const { on, card } = await begin({ 'a.js': 'green', 'data.json': 'mine' });
			const held = on.hold('trying');
			let reads = false;
			const world = spoils(before);
			const r = await card.run({ ...world, roles: { ...world.roles, faults: async () => { reads = true; await held.there.p; assert.strictEqual(await on.text('data.json'), 'x'); card.stop.cancel(); return jsonReply({ faults: [] }); } } });
			assert.deepStrictEqual([reads, r.stopReason, await now(on)], [true, 'cancelled', ['red', 'mine']], `before: ${before}`);
			const next = await card.run({ ...spoils(before), resume: r.progress });
			assert.deepStrictEqual([next.stopReason, await now(on)], ['done', ['red', 'mine']], `before: ${before}`);
		}
	});

	test('AI-120: Stop at every file that is written from the moment a command changes a file of the user: nothing of it stays, and Continue finishes the job', async () => {
		const wrong: unknown[] = [];
		for (const before of [false, true]) {
			let stopped = 0;
			for (let at = 1, isOver = false; !isOver; at++) {
				forgetPrograms();
				const { on, card } = await begin({ 'a.js': 'green', 'data.json': 'mine' });
				let writes = 0;
				const heard = [on.files, on.disk].map(f => f.onDidRunOperation(() => {
					if (on.ran.some(r => /put data\.json/.test(r.script)) && ++writes === at) {
						card.stop.cancel();
					}
				}));
				const r = await card.run(spoils(before));
				heard.forEach(d => d.dispose());
				isOver = writes < at;
				stopped += r.stopReason === 'cancelled' ? 1 : 0;
				const then = await now(on);
				const next = r.stopReason === 'done' ? r : await card.run({ ...spoils(before), resume: r.progress });
				if (String(then) !== 'red,mine' || next.stopReason !== 'done' || String(await now(on)) !== 'red,mine') {
					wrong.push({ before, at, stop: r.stopReason, then, next: next.stopReason, end: await now(on) });
				}
			}
			assert.ok(stopped > 10, `${stopped} stopped`);
		}
		assert.deepStrictEqual(wrong, []);
	}).timeout(60_000);

	test('an error or a senseless reply of the model at every moment: the job is done all the same, or it ends and Continue finishes it', async () => {
		const { calls } = await countAll();
		for (const reply of [{ status: 400, error: 'bad request' }, { text: '' }] as ScriptedReply[]) {
			assert.deepStrictEqual(await atEveryMoment(calls, ['error', 'no_progress'], (_on, _card, at) => ({ onCall: n => n === at ? reply : undefined })), [], JSON.stringify(reply));
		}
	}).timeout(90_000);

	test('the limit of steps at every size: the run ends with it, and Continue finishes the job', async () => {
		for (const agentMaxSteps of [1, 2, 3]) {
			const { on, card } = await begin({ 'a.txt': 'green', 'b.txt': 'green', 'data.json': 'mine' });
			const r = await card.run({ ...both(on), config: { ...ONE, agentMaxSteps } });
			const next = r.stopReason === 'done' ? r : await card.run({ ...both(on), resume: r.progress });
			assert.deepStrictEqual([next.stopReason, await files(on)], ['done', ['red', 'blue', 'mine']], `${agentMaxSteps}: ${r.stopReason}`);
		}
	});

	test('a file the AI made itself may be written anew by a command of the look: it is as the AI left it', async () => {
		const { on, card } = await begin();
		const r = await card.run({ config: ONE, goal: 'Make it red.', roles: looks(act(attempt('put made.txt other && has made.txt other'))), work: { T1: [act(...rewrite('a.txt', 'red'), write('made.txt', 'mine')), say('It is red.')] } });
		assert.deepStrictEqual([r.stopReason, await on.text('made.txt')], ['done', 'mine']);
	});
});
