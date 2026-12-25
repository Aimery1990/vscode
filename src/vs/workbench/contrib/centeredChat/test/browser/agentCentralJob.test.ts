/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { basename, dirname } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ICodingToolRun } from '../../../aiAgent/browser/codingToolsService.js';
import { IJobPlace } from '../../../aiAgent/browser/orchestration/jobHost.js';
import { SharedFiles } from '../../../aiAgent/browser/orchestration/sharedFiles.js';
import { RunLogProtection } from '../../../aiAgent/browser/runLogProtection.js';
import { IAgentLoopTool, IAgentToolCall } from '../../../aiAgent/common/agentLoop.js';
import { ICodingToolContext } from '../../../aiAgent/common/codingTools.js';
import { JobStore } from '../../../aiAgent/common/orchestration/jobModel.js';
import { FakeLlmTransport, FakeRole, IRecordedRequest, jsonReply, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AgentCentralAnswer } from '../../browser/agentCentralConversation.js';
import { CentralAnswerJob, centralJobHost, centralPlaceOf, ICentralJobDeps, runCentralJob } from '../../browser/agentCentralJob.js';
import { AgentCentralAnswerText } from '../../common/agentCentralAnswerText.js';
import { AgentCentralClaimGuard } from '../../common/agentCentralClaimGuard.js';
import { FolderSign, JobFolders } from '../../../aiAgent/browser/orchestration/jobFolders.js';
import { AgentCentralProgress } from '../../common/agentCentralProgress.js';

type Args = Record<string, unknown>;
type Roles = Partial<Record<FakeRole, (read: string, n: number) => ScriptedReply | undefined>>;

const READ = 'anyagent_read_file';
const WRITE = 'anyagent_write_file';
const LIST = 'anyagent_list_files';
const COMMAND = 'anyagent_run_command';
const TICKET = 'anyagent_update_ticket';
const tool = (name: string): IAgentLoopTool => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });
const use = (name: string, args: Args): ScriptedReply => ({ tools: [{ name, args }], usage: { input: 100, output: 10 } });
const say = (text: string): ScriptedReply => ({ text, usage: { input: 100, output: 10 } });

/** The plan of an answer; `tasks`: what is not usual. */
const planOf = (...tasks: Args[]) => jsonReply({
	goal: 'The request is done', constraints: [], commits: false, unclear: [],
	requirements: tasks.map((t, i) => ({ id: `R${i + 1}`, title: t.title, quote: '', done_when: t.done_when })),
	tasks: tasks.map((t, i) => ({ id: `T${i + 1}`, why: 'It was asked for', for: [`R${i + 1}`], output: 'change', gives: [], needs: [], changes: ['unknown'], size: 'small', ...t }))
});

/*
 * AI-07: an answer of Agent Central as a job of the engine. The engine, the answer (its conversations, its text, its
 * steps) and the job between them are the real ones; the model answers by a script and the tools work on files in memory.
 */
suite('AI-07 an answer of Agent Central as a job', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();

	interface IBench {
		readonly files?: Record<string, string>;
		readonly roles?: Roles;
		/** The turns of the AI that does the work, one after the other. */
		readonly work: readonly ScriptedReply[] | ((req: IRecordedRequest, n: number) => ScriptedReply);
		readonly request?: string;
		readonly over?: Partial<ICentralJobDeps>;
		/** Whether a call touches something protected, as the chat found out. */
		readonly touches?: (call: IAgentToolCall) => boolean;
		readonly mayRun?: boolean;
		readonly maxSteps?: number;
	}

	function open(o: IBench) {
		const files = new Map(Object.entries(o.files ?? {}));
		const doings: string[] = [];
		const whys: (string | undefined)[] = [];
		const progress = new AgentCentralProgress(20, () => 0);
		const claimGuard = new AgentCentralClaimGuard();
		const shown = new AgentCentralAnswerText(() => { }, []);
		const transport = new FakeLlmTransport(typeof o.work === 'function' ? o.work : [...o.work], { roles: o.roles });
		const run = (call: Pick<IAgentToolCall, 'name' | 'args'>): { readonly text: string; readonly failed?: boolean } => {
			const path = String(call.args.path);
			switch (call.name) {
				case READ: return files.has(path) ? { text: JSON.stringify({ success: true, path, lines: '1-1 of 1', content: `1: ${files.get(path)}`, ...(call.args.whole_text ? { text: files.get(path) } : {}) }) } : { text: JSON.stringify({ success: false, error: `There is no file ${path}` }), failed: true };
				case WRITE: files.set(path, String(call.args.content)); return { text: '{"success":true}' };
				case LIST: return { text: JSON.stringify({ success: true, entries: [...files.keys()].filter(f => dirname(f) === call.args.folder).map(f => basename(f)) }) };
				default: return { text: JSON.stringify({ success: true, ticket_id: 'U1-0002' }) };
			}
		};
		const answer = new AgentCentralAnswer({
			shown, claimGuard, progress, extras: { done: [] }, maxSteps: o.maxSteps ?? 20, languageRule: '',
			onProgress: () => { const now = progress.activityText(); if (doings.at(-1) !== now) { doings.push(now); } },
			runTool: async (call, _token, block, outcome) => {
				const r = run(call);
				whys.push(outcome.why);
				outcome.failed = r.failed;
				outcome.protected = o.touches?.(call);
				outcome.made = call.name === WRITE && !r.failed ? { changedFiles: [String(call.args.path)] } : undefined;
				block.write(`\n\n> **AI Invoking Tool:** \`${call.name}\`\n>\n> ${r.text}\n\n`);
				return r.text;
			},
			takeToolExchanges: () => [], keepToolExchanges: () => { }
		});
		const ctx: ICodingToolContext = { allowedFolders: ['/p'], permissions: [], who: 'Agent Central', whereToAdd: '' };
		const request = o.request ?? 'What is the capital of France?';
		const deps: ICentralJobDeps = {
			transport, provider: { providerId: 'custom-openai', model: 'fast', apiKey: 'sk-very-secret-key', baseUrl: 'http://127.0.0.1:9/v1' }, answer,
			loop: { systemPrompt: 'You are Agent Central.', tools: [READ, WRITE, COMMAND, TICKET].map(tool), effort: 'default' },
			maxSteps: o.maxSteps ?? 20, maxWorkers: 1, verifyAnswersByReading: false,
			request, userMessage: `${request}\n\n<focus>`, alongside: '<focus>',
			coding: {
				run: async (name, args): Promise<ICodingToolRun> => { const r = run({ name, args }); return { text: r.text, isError: !!r.failed }; },
				projectOverview: async () => '', checkReferences: async () => []
			},
			access: async () => ctx, mayRunCommands: () => !!o.mayRun,
			read: async call => { const r = run(call); return { text: r.text, isError: r.failed }; },
			shared: new SharedFiles(() => '/p'), protection: new RunLogProtection(),
			...o.over
		};
		const store = disposables.add(new JobStore('job1', request));
		const job = new CentralAnswerJob(store, async () => undefined, deps.protection);
		const stop = disposables.add(new CancellationTokenSource());
		return {
			files, progress, claimGuard, shown, transport, answer, deps, store, job, doings, whys, stop,
			run: () => runCentralJob({ onProtected: no => { job.protectedCalls.add(no); }, ...deps }, store, stop.token),
			/** What the user reads at the end, without the tool blocks. */
			reads: () => claimGuard.finishAnswer(shown.text).split('\n').filter(l => !l.startsWith('>')).join('\n').replace(/\n{3,}/g, '\n\n').trim(),
			rows: () => progress.rows.map(r => r.label ?? `${r.kind} ${r.step}${r.tool ? ` ${r.tool}` : ''}`),
			calls: () => transport.requests.length + transport.roleRequests.length
		};
	}

	/** The check of changed files: the Verifier reads the file itself (Agent Central keeps no copies to compare). */
	const looksItUp = (read: string) => {
		const [, id, path] = /^(C\d+): (\S+)/m.exec(read) ?? [];
		return /"content"/.test(read) ? jsonReply({ results: [{ id, got: 'pass', why: 'It says so', evidence: /1: \w+/.exec(read)![0] }], false_claim: '', wrong_language: false }) : path ? use(READ, { path }) : undefined;
	};
	const redAndBlue = () => planOf({ title: 'Make a.txt red', done_when: ['a.txt says red'] }, { title: 'Make b.txt blue', done_when: ['b.txt says blue'] });

	test('a tool record that was only typed is a failed test each time, not only the first', async () => {
		const typed = 'Done. [I used these tools: anyagent_write_file]';
		const b = open({ work: [say(typed), say(typed), say('I changed nothing.')], roles: { judge: () => jsonReply({ causes: ['executor: no tool was called'], progress: 'none', decision: 'retry', why: 'It only says so', evidence: ['C1'], next: 'Use the tool', wrong_cases: [], expected: [], keep: true, question: '' }) } });
		await b.run();
		const step = b.store.job.tasks[0].steps[0];
		const auto = step.cases.find(c => c.how === 'auto')!.id;
		assert.deepStrictEqual([step.attempts.map(a => a.check.find(r => r.id === auto)?.got), b.reads()], [['fail', 'fail'], 'I changed nothing.'], 'it is asked once more, and that text is right');
	});

	test('a question: the plan, the answer, its check; the text the model writes is the answer', async () => {
		const b = open({ work: [say('Paris.')] });
		const { result } = await b.run();
		assert.deepStrictEqual([b.shown.text, result.stopReason, result.finalText, b.calls(), b.transport.roleRequests.map(r => r.role)], ['Paris.', 'done', 'Paris.', 3, ['planner', 'check']]);
		assert.deepStrictEqual(b.doings, ['Waiting for the model…', 'Understanding the request…', 'Waiting for the model…', 'Writing the answer…', 'Waiting for the model…', 'Checking the answer…', 'Waiting for the model…']);
		assert.deepStrictEqual([b.rows(), b.progress.steps, b.progress.tokens], [['Understood the request: 1 task', 'model 1', 'Checked the answer: 2 of 2 points right'], 1, 330]);
		// the Planner reads the user's words as the request, and what went with them apart from it
		const plan = b.transport.roleRequests[0].read;
		assert.match(plan, /=== THE REQUEST[^\n]*\nWhat is the capital of France\?\n/);
		assert.match(plan, /What goes with the message[^\n]*\n<focus>/);
		assert.deepStrictEqual([b.job.record, b.job.timeline.items.map(i => [i.title, i.state])], [{ id: 'job1', tasks: 1, done: 1 }, [['What is the capital of France?', 'answered']]]);
	});

	test('an answer that is wrong goes back with the reason; the user reads only the corrected one', async () => {
		const b = open({
			files: { 'a.txt': 'Paris' },
			work: [use(READ, { path: 'a.txt' }), say('It is Rome.'), say('It is Paris.')],
			roles: { check: (_read, n) => n ? undefined : jsonReply({ results: [{ id: 'C1', got: 'fail', why: 'a.txt says Paris', evidence: 'It is Rome.' }], false_claim: '', wrong_language: false }) }
		});
		const { result } = await b.run();
		assert.deepStrictEqual([b.reads(), result.finalText, b.transport.roleRequests.map(r => r.role)], ['It is Paris.', 'It is Paris.', ['planner', 'check', 'judge', 'check']]);
		assert.deepStrictEqual(b.rows(), ['Understood the request: 1 task', 'model 1', `tool 1 ${READ}`, 'model 2', 'Checked the answer: 1 of 2 points right. Now: try again', 'model 3', 'Checked the answer: 2 of 2 points right']);
		assert.ok(b.shown.text.includes('AI Invoking Tool'), 'the call is in the answer');
	});

	test('several tasks: what each writes is not the answer, the final one is; the calls of all are in it', async () => {
		const b = open({
			request: 'Make a.txt red and b.txt blue',
			roles: { planner: redAndBlue, check: looksItUp, writer: () => say('a.txt is red and b.txt is blue.') },
			work: [use(WRITE, { path: 'a.txt', content: 'red' }), say('The first is done.'), use(WRITE, { path: 'b.txt', content: 'blue' }), say('The second is done.')]
		});
		const { result } = await b.run();
		assert.deepStrictEqual([b.reads(), result.finalText, [...b.files], b.job.record], ['a.txt is red and b.txt is blue.', 'a.txt is red and b.txt is blue.', [['a.txt', 'red'], ['b.txt', 'blue']], { id: 'job1', tasks: 2, done: 2 }]);
		assert.strictEqual(b.shown.text.split('AI Invoking Tool').length - 1, 2, 'what a role read is not in the answer');
		assert.deepStrictEqual(b.whys, ['Make a.txt red', 'Make b.txt blue'], 'the reason in a request for a permission');
		assert.deepStrictEqual(b.rows(), [
			'Understood the request: 2 tasks', 'model 1', `tool 1 ${WRITE}`, 'model 2', 'Checked "Make a.txt red": 1 of 1 point right',
			'model 3', `tool 3 ${WRITE}`, 'model 4', 'Checked "Make b.txt blue": 1 of 1 point right', 'Checked the whole result: 2 of 2 things you asked for are done', 'model 5'
		]);
		assert.deepStrictEqual(b.doings.filter((d, i, all) => !d.includes('Waiting') && d !== all.slice(0, i).findLast(x => !x.includes('Waiting'))), [
			'Understanding the request…', 'T1 Make a.txt red · Running: Writing a file…', 'T1 Make a.txt red: preparing the tests…', 'T1 Make a.txt red · Running: Writing a file…', 'T1 Make a.txt red · Writing…', 'T1 Make a.txt red: checking the work…',
			'T2 Make b.txt blue · Running: Writing a file…', 'T2 Make b.txt blue: preparing the tests…', 'T2 Make b.txt blue · Running: Writing a file…', 'T2 Make b.txt blue · Writing…', 'T2 Make b.txt blue: checking the work…', 'Checking the whole result…', 'Writing the answer…', 'Checking the whole result…'
		]);
	});

	test('a limit: one task leaves its last steps for the conclusion and nothing is written; of several the answer says what is done', async () => {
		const one = open({ maxSteps: 2, files: { 'a.txt': 'red' }, work: () => ({ ...use(READ, { path: 'a.txt' }), text: 'I look it up.' }) });
		const end = await one.run();
		assert.deepStrictEqual([one.reads().includes('Paris'), end.result.stopReason, end.unwritten?.open, /1: red/.test(end.unwritten?.steps?.recent ?? '')], [false, 'max_steps', '', true]);
		const two = open({
			maxSteps: 3, request: 'Make a.txt red and b.txt blue', roles: { planner: redAndBlue, check: looksItUp },
			work: (_req, n) => [use(WRITE, { path: 'a.txt', content: 'red' }), say('The first is done.')][n] ?? use(READ, { path: 'a.txt' })
		});
		const { result } = await two.run();
		assert.deepStrictEqual([result.stopReason, two.reads()], ['max_steps', '1 of 2 tasks are done.\n\nDone:\n- Make a.txt red: The first is done.\n\nNot finished:\n- "Make b.txt blue" is not finished: Stopped at step limit.']);
	});

	test('it only goes round in circles: the answer comes from its last steps, with what is not done; a question to the user stands as it is', async () => {
		const b = open({ maxSteps: 200, files: { 'a.txt': 'red' }, work: () => use(READ, { path: 'a.txt' }) });
		const { result, unwritten } = await b.run();
		assert.deepStrictEqual([b.reads(), result.stopReason, unwritten?.open.startsWith('Not finished:\n- '), /1: red/.test(unwritten?.steps?.recent ?? '')], ['', 'no_progress', true, true]);
		const block = jsonReply({ causes: ['dependency: there are two reds'], progress: 'blocked', decision: 'block', why: 'There are two reds', evidence: [], next: 'Ask', wrong_cases: [], expected: [], keep: true, question: 'Light red or dark red?' });
		const asks = open({ roles: { judge: () => block }, work: [use('report_blocked', { kind: 'user', why: 'There are two reds.', needs: 'Which red?' })] });
		const end = await asks.run();
		assert.deepStrictEqual([end.unwritten, end.result.stopReason, asks.reads() === end.result.finalText, asks.reads().includes('Light red or dark red?')], [undefined, 'no_progress', true, true]);
	});

	test('the time is over while the answer is checked: the answer stands, the chat says the rest', async () => {
		const b = open({ work: [say('Paris.'), { ...say('Too late.'), delayMs: 5000 }], over: { timeLimitMs: 700 }, roles: { check: () => ({ ...say('{}'), delayMs: 5000 }) } });
		const end = await b.run();
		assert.deepStrictEqual([end.result.stopReason, end.unwritten, b.reads()], ['timeout', undefined, 'Paris.']);
	});

	test('a final answer that was found wrong, and whose correction failed, gives way to one put together from the results', async () => {
		const wrong = jsonReply({ results: [], false_claim: 'I wrote c.txt', wrong_language: false });
		const b = open({
			request: 'Make a.txt red and b.txt blue',
			roles: { planner: redAndBlue, check: read => read.includes('I wrote c.txt') ? wrong : looksItUp(read), writer: (_read, n) => n ? { status: 400, error: 'bad request' } : say('Both are done. I wrote c.txt.') },
			work: [use(WRITE, { path: 'a.txt', content: 'red' }), say('The first is done.'), use(WRITE, { path: 'b.txt', content: 'blue' }), say('The second is done.')]
		});
		await b.run();
		assert.strictEqual(b.reads(), '2 of 2 tasks are done.\n\nDone:\n- Make a.txt red: The first is done.\n- Make b.txt blue: The second is done.');
	});

	test('an answer that was found wrong is gone, also when the next one comes with a tool', async () => {
		const wrong = jsonReply({ results: [{ id: 'C1', got: 'fail', why: 'It is dark red', evidence: 'It is light red.' }], false_claim: '', wrong_language: false });
		const again = jsonReply({ causes: ['plan: a look is missing'], progress: 'none', decision: 'replan', why: 'Nobody looked', evidence: [], next: 'Look first', wrong_cases: [], expected: [], keep: true, question: '' });
		const plan = { steps: [{ title: 'Look and say it', why: 'It is needed', fulfils: [1], expected: [], files: [] }], differs: 'It looks first' };
		const b = open({ roles: { check: (_read, n) => n ? undefined : wrong, judge: () => again }, work: [say('It is light red.'), use('submit_plan', plan), use('submit_step_result', { result: 'It is dark red.', self_test: [], problems: [] })] });
		await b.run();
		assert.strictEqual(b.reads(), 'It is dark red.');
	});

	test('Stop writes nothing, an error of the only task neither; what several tasks did before an error is said', async () => {
		const stopped = open({ work: () => { stopped.stop.cancel(); return say('Half an'); } });
		assert.deepStrictEqual([(await stopped.run()).result.stopReason, stopped.shown.text], ['cancelled', '']);
		const failed = open({ work: [{ status: 400, error: 'bad request' }] });
		const end = await failed.run();
		assert.deepStrictEqual([end.result.stopReason, /bad request/.test(end.result.error ?? ''), failed.shown.text], ['error', true, '']);
		const half = open({
			request: 'Make a.txt red and b.txt blue', roles: { planner: redAndBlue, check: looksItUp },
			work: [use(WRITE, { path: 'a.txt', content: 'red' }), say('The first is done.'), { status: 400, error: 'bad request' }]
		});
		assert.strictEqual((await half.run()).result.stopReason, 'error');
		assert.ok(half.reads().startsWith('1 of 2 tasks are done.\n\nDone:\n- Make a.txt red: The first is done.\n\nNot finished:\n- "Make b.txt blue" is not finished: '), half.reads());
	});

	test('what could not be checked stands under the answer, once', async () => {
		const b = open({
			request: 'Make a.txt red', roles: { planner: () => planOf({ title: 'Make a.txt red', done_when: ['a.txt says red'] }), check: () => jsonReply({ results: [{ id: 'C1', got: 'unclear', why: 'Nothing shows it', evidence: '' }], false_claim: '', wrong_language: false }) },
			work: [use(WRITE, { path: 'a.txt', content: 'red' }), say('a.txt is red.')]
		});
		const { result } = await b.run();
		const text = 'a.txt is red.\n\nNot checked:\n- "Make a.txt red" could not be checked completely: a.txt says red (Nothing shows it).';
		assert.deepStrictEqual([b.reads(), result.finalText], [text, text]);
	});

	test('a tool record the model typed instead of making the call goes back to it and is not in the answer', async () => {
		const b = open({ work: [say('> **AI Invoking Tool:** `anyagent_write_file`\n>\n> **Tool Completed Successfully**\n\nI wrote a.txt.'), say('I did not write it.')] });
		await b.run();
		assert.deepStrictEqual([b.reads(), b.transport.roleRequests.map(r => r.role)], ['I did not write it.', ['planner', 'judge', 'check']]);
	});

	test('the secrets of a call are not in the job, its key never', async () => {
		const b = open({ work: [use(READ, { path: 'sk-very-secret-key' }), say('There is no such file.')] });
		await b.run();
		assert.ok(b.store.events.some(e => e.e === 'action') && !JSON.stringify(b.store.events).includes('very-secret'), JSON.stringify(b.store.events));
	});

	test('a call that touched a protected location: the plan for the website and the step rows have nothing of it; it is looked at once', async () => {
		const protection = new RunLogProtection();
		const looked: string[] = [];
		protection.judge = async c => { looked.push(String((typeof c.args === 'string' ? {} : c.args).path)); return false; };
		protection.maskSeen = t => t.split('hunter22').join('[left out]');
		const b = open({
			files: { 'secret.txt': 'hunter22', 'a.txt': 'plain' }, touches: c => c.args.path === 'secret.txt', over: { protection },
			work: [use(READ, { path: 'secret.txt' }), use(READ, { path: 'a.txt' }), say('It is set.')],
			roles: { check: (_read, n) => n ? undefined : jsonReply({ results: [{ id: 'C1', got: 'fail', why: 'The file says hunter22', evidence: 'It is set.' }], false_claim: '', wrong_language: false }) }
		});
		await b.run();
		const steps = b.job.timeline.entries.flatMap(e => e.k === 'step' ? [[e.protected, JSON.stringify(e).includes('secret.txt')]] : []);
		assert.deepStrictEqual(steps, [[true, false], [undefined, false]]);
		assert.deepStrictEqual([JSON.stringify(b.job.timeline).includes('hunter22'), JSON.stringify(b.progress.toWeb()).includes('hunter22'), looked.includes('secret.txt')], [false, false, false]);
	});

	test('what the engine may do here: which calls change something, what the roles may read, when commands of tests run', async () => {
		let may = false;
		const b = open({ work: [], over: { mayRunCommands: () => may } });
		const explore = 'anyagent_explore';
		const host = await centralJobHost({ ...b.deps, loop: { ...b.deps.loop, tools: [...b.deps.loop.tools, ...[explore, 'anyagent_run_component', LIST].map(tool)] } }, b.store);
		const call = (name: string, args: Args = {}) => host.changes({ id: '1', name, args });
		assert.deepStrictEqual([call(READ), call(explore), call(WRITE, { path: 'a' }), call(COMMAND, { command: 'ls' }), call(COMMAND, { command: 'touch a' }), call(TICKET)], [undefined, undefined, 'files', undefined, 'files', 'other']);
		assert.deepStrictEqual([host.readTools.map(t => t.name), host.points, host.runCheck], [[READ, LIST], undefined, undefined]);
		// (what the program reads for the plan and the tests is known as protected too, before anything is saved)
		const looked: string[] = [];
		b.deps.protection.judge = async c => { looked.push(c.tool); return false; };
		await host.readFile('a.txt', CancellationToken.None);
		assert.deepStrictEqual(looked, [READ]);
		may = true;
		assert.strictEqual(typeof host.runCheck, 'function', 'the user allowed commands while the answer runs');
		assert.strictEqual((await centralJobHost({ ...b.deps, coding: undefined, mayRunCommands: () => true }, b.store)).runCheck, undefined);
	});

	test('the project the user talks about is not the workspace he looks at: names of the plan are found there, its tests run there', async () => {
		const ran: unknown[] = [];
		const asked: string[][] = [];
		const ctx: ICodingToolContext = { allowedFolders: ['/ws', '/shop', '/other'], permissions: [], who: 'Agent Central', whereToAdd: '' };
		const b = open({
			work: [], files: { '/shop/src/price.js': 'return sum;', '/other/README.md': 'Other' },
			over: { access: async () => ctx, mayRunCommands: c => { asked.push([...c.allowedFolders]); return c.allowedFolders[0] === '/shop'; }, read: async call => { ran.push(call.args.path ?? call.args.folder); return { text: '' }; } }
		});
		const { coding } = b.deps;
		const host = await centralJobHost({ ...b.deps, coding: { ...coding!, run: async (tool, args, c, t) => { ran.push([tool, args.path ?? args.command, c.allowedFolders[0]]); return coding!.run(tool, args, c, t); } } }, b.store);
		const none = CancellationToken.None;
		assert.strictEqual(typeof host.runCheck, 'function', 'the user allowed commands in one of the folders: each one is checked for the folder it runs in');
		assert.strictEqual(await host.readFile('src/price.js', none), 'return sum;');
		assert.strictEqual(await host.readFile('README.md', none), 'Other');
		ran.length = 0;
		await host.runCheck!('cd /shop && npm test', 5, none);
		await host.read({ id: '1', name: READ, args: { path: 'src/price.js' } }, none);
		await host.read({ id: '2', name: READ, args: { path: 'new.js' } }, none);
		for (const folder of ['src', '/ws/x', undefined]) {
			await host.read({ id: '3', name: LIST, args: folder ? { folder } : {} }, none);
		}
		assert.deepStrictEqual([asked.at(-1), ran.filter(r => !JSON.stringify([r]).includes(READ))], [['/shop', '/ws', '/other'], [[COMMAND, 'cd /shop && npm test', '/shop'], '/shop/src/price.js', 'new.js', '/shop/src', '/ws/x', undefined]]);
	});

	test('the tests of the files of a step are looked for where the files are, and run there', async () => {
		const npm = JSON.stringify({ scripts: { test: 'node --test' } });
		const ctx: ICodingToolContext = { allowedFolders: ['/ws', '/shop', '/other'], permissions: [], who: 'Agent Central', whereToAdd: '' };
		const b = open({ work: [], files: { '/shop/src/price.js': 'return sum;', '/shop/package.json': npm, '/other/lib/tax.js': 'return 1;', '/other/package.json': npm }, over: { access: async () => ctx } });
		const host = await centralJobHost(b.deps, b.store);
		const none = CancellationToken.None;
		const of = async (...paths: string[]) => { const { commands, folder } = await host.testsOf(paths, none); return [commands, folder]; };
		assert.deepStrictEqual([await of('src/price.js'), await of('lib/tax.js'), await of('src/price.js', 'new.js'), await of('src/price.js', 'lib/tax.js'), await of()], [
			[['npm run test'], '/shop'], [['npm run test'], '/other'], [['npm run test'], '/shop'], [['npm run test', 'cd /other && npm run test'], '/shop'], [['npm run test'], '/other']
		]);
		assert.strictEqual(host.commandsRunIn, undefined, 'the user can change the folders while the answer runs: every test says where it runs');
	});

	test('before a plan names a file, the work is where the AI reads, and rather where it changes something', async () => {
		const ctx: ICodingToolContext = { allowedFolders: ['/ws', '/shop', '/other'], permissions: [], who: 'Agent Central', whereToAdd: '' };
		const folderAfter = async (...calls: [string, string][]) => {
			const b = open({ work: [], files: { '/shop/a.js': 'a', '/other/b.js': 'b' }, over: { access: async () => ctx } });
			const host = await centralJobHost(b.deps, b.store);
			const worker = host.worker('T1', 'executor');
			for (const [name, path] of calls) {
				await worker.invokeTool({ id: path, name, args: { path, content: 'x' } }, CancellationToken.None);
			}
			worker.dispose();
			return (await host.testsOf([], CancellationToken.None)).folder;
		};
		assert.deepStrictEqual([await folderAfter(), await folderAfter([READ, '/shop/a.js']), await folderAfter([READ, '/shop/none.js']), await folderAfter([WRITE, '/other/c.js'], [READ, '/shop/a.js'])], ['/ws', '/shop', '/ws', '/other']);
	});

	test('the folder of the work: a file the plan names says more than one that was changed, and that more than one that was read', () => {
		let all = ['/ws', '/shop', '/other'];
		const first = (...saw: [string, FolderSign][]) => { const f = new JobFolders(() => all); saw.forEach(x => f.saw(...x)); return f; };
		const Read = FolderSign.Read, Changed = FolderSign.Changed, Named = FolderSign.Named;
		assert.deepStrictEqual([
			first(), first(['/shop/a', Read]), first(['/shop/a', Changed], ['/other/b', Read]), first(['/shop/a', Named], ['/other/b', Changed]), first(['/shop/a', Read], ['/other/b', Read]), first(['b', Named], ['/shopping/b', Named])
		].map(f => f.inOrder[0]), ['/ws', '/shop', '/shop', '/shop', '/other', '/ws']);
		const told = first(['/shop/a', Read]);
		assert.deepStrictEqual([told.inOrder, told.places('x/y.js'), told.places('/z.js')], [['/shop', '/ws', '/other'], ['/shop/x/y.js', '/ws/x/y.js', '/other/x/y.js'], ['/z.js']]);
		assert.deepStrictEqual([told.of([]), told.of(['new.js']), told.of(['/other/a', '/ws/b', '/other/c']), told.of(['/ws/a', '/other/b'])], ['/shop', '/shop', '/other', '/ws'], 'where most of these files are');
		told.saw('/other/b', Named);
		all = ['/ws', '/other'];
		assert.deepStrictEqual(told.inOrder, ['/other', '/ws'], 'the user took the folder away');
		all = ['/ws', '/ws/tools'];
		assert.deepStrictEqual([first(['/ws/tools/a', Read]).inOrder, first().places('~/a')], [['/ws/tools', '/ws'], ['~/a']], 'a coding folder inside the workspace; a path that is whole already');
	});

	test('a ticket that got a new value was changed; the same value again is no change', async () => {
		const b = open({ work: [] });
		const worker = b.answer.makeWorker('T1', 'executor');
		const update = async (id: string, status: string) => (await worker.invokeTool({ id, name: TICKET, args: { ticket_id: 'U1-0002', updates: { '/Status': status } } }, CancellationToken.None)).made;
		assert.deepStrictEqual([await update('1', 'Done'), await update('2', 'Done'), await update('3', 'Todo')], [['ticket U1-0002'], undefined, ['ticket U1-0002']]);
	});

	test('an answer whose AI only repeats its reads ends after it was told once; the chat then writes it from what was read', async () => {
		const b = open({ maxSteps: 200, files: { 'a.txt': 'red' }, work: () => use(READ, { path: 'a.txt' }) });
		const { result, unwritten } = await b.run();
		assert.deepStrictEqual(
			{ turns: result.steps, calls: b.calls(), judge: b.transport.roleRequests.filter(r => r.role === 'judge').length, questions: result.job.questions.length, plans: result.job.tasks[0].plans.length, stop: result.stopReason, steps: !!unwritten?.steps },
			{ turns: 13, calls: 15, judge: 1, questions: 0, plans: 1, stop: 'no_progress', steps: true });
	});

	test('where the work is, in the words of the status line', () => {
		const store = disposables.add(new JobStore('job1', 'x'));
		const task = (id: string, title: string, output: 'answer' | 'change') => store.add({ e: 'task', id, title, serves: [], output, doneWhen: ['x'], size: 'small', by: 'plan' });
		const at = (o: Partial<IJobPlace> & Pick<IJobPlace, 'role'>) => centralPlaceOf(store.job, o);
		assert.deepStrictEqual(at({ role: 'planner' }), { beside: 'Understanding the request' });
		task('T1', 'Login page', 'answer');
		assert.deepStrictEqual([at({ role: 'executor', task: 'T1', answers: true }), at({ role: 'planner', task: 'T1' }), at({ role: 'judge', task: 'T1' })], [{ answers: true, where: '' }, { where: 'Planning' }, { beside: 'Deciding what to do next' }]);
		store.add({ e: 'plan', task: 'T1', v: 1, by: 'planner' });
		for (const n of [1, 2]) {
			store.add({ e: 'step', id: `T1/S${n}`, title: `Step ${n}`, expected: ['x'] });
		}
		assert.deepStrictEqual(at({ role: 'executor', task: 'T1', step: 'T1/S2' }), { where: 'Step 2 of 2' });
		task('T2', 'A very long title of a task that does not fit into the status line at all', 'change');
		assert.deepStrictEqual([at({ role: 'executor', task: 'T1', step: 'T1/S2' }), at({ role: 'verifier', task: 'T1', step: 'T1/S2' }), at({ role: 'verifier' }), at({ role: 'writer', answers: true })], [
			{ where: 'T1 Login page, step 2 of 2' }, { beside: 'T1 Login page: preparing the tests' }, { beside: 'Checking the whole result' }, { answers: true }
		]);
		store.add({ e: 'attempt', on: 'T1/S2', n: 1, start: 'first' });
		store.add({ e: 'report', on: 'T1/S2', n: 1, by: 'text', text: 'done' });
		assert.deepStrictEqual([at({ role: 'verifier', task: 'T1', step: 'T1/S2' }), at({ role: 'executor', task: 'T2' })], [{ beside: 'T1 Login page: checking the answer' }, { where: 'T2 A very long title of a task that does not fit into the st...' }]);
	});
});
