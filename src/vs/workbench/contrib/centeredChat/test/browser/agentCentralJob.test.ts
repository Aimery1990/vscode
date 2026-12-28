/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { basename, dirname } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IAgentPermissionsService } from '../../../aiAgent/browser/agentPermissionsService.js';
import { ICodingToolRun } from '../../../aiAgent/browser/codingToolsService.js';
import { IJobPlace } from '../../../aiAgent/browser/orchestration/jobHost.js';
import { SharedFiles } from '../../../aiAgent/browser/orchestration/sharedFiles.js';
import { permissionRequests } from '../../../aiAgent/browser/permissionRequests.js';
import { IAgentLoopTool, IAgentToolCall, IAgentToolExchange } from '../../../aiAgent/common/agentLoop.js';
import { pathFlavor } from '../../../aiAgent/common/agentProtection.js';
import { ANYAGENT_TERMS } from '../../../aiAgent/common/componentTools.js';
import { ICodingToolContext } from '../../../aiAgent/common/codingTools.js';
import { JobStore } from '../../../aiAgent/common/orchestration/jobModel.js';
import { buildPermissionRequest, buildProtectedRequest, IPermissionRequest } from '../../../aiAgent/common/permissionRequest.js';
import { webStepsOfJob } from '../../../aiAgent/common/orchestration/jobWebSteps.js';
import { webStepsOf } from '../../../aiAgent/common/webSteps.js';
import { FakeLlmTransport, FakeRole, IRecordedRequest, jsonReply, ScriptedReply } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { AgentCentralAnswer, IChatToolOutcome } from '../../browser/agentCentralConversation.js';
import { CentralAnswerJob, centralJobHost, centralPlaceOf, ICentralJobDeps, runCentralJob } from '../../browser/agentCentralJob.js';
import { AnswerProtection } from '../../browser/agentCentralProtection.js';
import { CenteredChatWidget } from '../../browser/centeredChatWidget.js';
import { AgentCentralAnswerText } from '../../common/agentCentralAnswerText.js';
import { AgentCentralClaimGuard } from '../../common/agentCentralClaimGuard.js';
import { PROTECTED_CALL_LINE, PROTECTED_TEXT_LINE, progressRowCopyTexts, webChatText, webWithoutProtected } from '../../common/agentCentralWebChat.js';
import { IWebPermissionState } from '../../common/agentCentralWebPermission.js';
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

const PRIVATE = '/home/u/Private';
const TAXES = `${PRIVATE}/taxes.txt`;
const INCOME = 'Total income 184220 euros';

/** What an answer knows of protected locations, by the real rules: the user protected `folder`. */
function protecting(folder = PRIVATE): AnswerProtection {
	const permissions = { flavor: () => pathFlavor('linux', '/home/u'), grants: () => [], entries: () => [folder], lookup: async () => ({ entryCount: 1, isProtected: (p: string) => p === folder || p.startsWith(`${folder}/`) ? { path: folder } : undefined, insideAll: () => [{ path: folder }] }) } as unknown as IAgentPermissionsService;
	const fileService = { exists: async () => false, realpath: async () => undefined } as unknown as IFileService;
	return new AnswerProtection({ permissions, fileService, context: () => ({ allowedFolders: ['/p'], permissions: [], who: '', whereToAdd: '' }), mayShowProtected: async () => true });
}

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
		readonly touches?: (call: IAgentToolCall) => boolean | undefined;
		/** Calls the user ran again before this answer. */
		readonly ranAgain?: readonly IAgentToolExchange[];
		readonly mayRun?: boolean;
		readonly maxSteps?: number;
	}

	function open(o: IBench) {
		const files = new Map(Object.entries(o.files ?? {}));
		const doings: string[] = [];
		const waiting = [...o.ranAgain ?? []];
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
				case LIST: return { text: JSON.stringify({ success: true, folder: call.args.folder, entries: [...files.keys()].filter(f => dirname(f) === call.args.folder).map(f => basename(f)) }) };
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
			takeToolExchanges: () => waiting.splice(0), keepToolExchanges: () => { }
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
			shared: new SharedFiles(() => '/p'), protection: new AnswerProtection(), waiting: () => waiting,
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

	test('AI-13: a chat that can make tickets tells the Planner what a flow is, one that cannot does not', async () => {
		const planned = async (tools: readonly string[]) => {
			const b = open({ work: [say('Paris.')], over: { loop: { systemPrompt: 'You are Agent Central.', tools: tools.map(tool), effort: 'default' } } });
			await b.run();
			return b.transport.roleRequests[0].read.includes(`=== WHAT THINGS ARE CALLED HERE (it asks for nothing) ===\n${ANYAGENT_TERMS}`);
		};
		assert.deepStrictEqual([await planned([READ, 'anyagent_create_ticket']), await planned([READ, WRITE, COMMAND, TICKET])], [true, false]);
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
		assert.deepStrictEqual([b.reads(), result.finalText, [...b.files], b.job.record], ['a.txt is red and b.txt is blue.', 'a.txt is red and b.txt is blue.', [['a.txt', 'red'], ['b.txt', 'blue']], { id: 'job1', tasks: 2, done: 2, calls: 2 }]);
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

	test('a final answer that was found wrong, and whose correction failed, is given with what is wrong in it', async () => {
		const wrong = jsonReply({ results: [], false_claim: 'I wrote c.txt', wrong_language: false });
		const b = open({
			request: 'Make a.txt red and b.txt blue',
			roles: { planner: redAndBlue, check: read => read.includes('I wrote c.txt') ? wrong : looksItUp(read), writer: (_read, n) => n ? { status: 400, error: 'bad request' } : say('Both are done. I wrote c.txt.') },
			work: [use(WRITE, { path: 'a.txt', content: 'red' }), say('The first is done.'), use(WRITE, { path: 'b.txt', content: 'blue' }), say('The second is done.')]
		});
		await b.run();
		assert.strictEqual(b.reads(), 'Both are done. I wrote c.txt.\n\nPlease look at this yourself, the check of the answer did not agree: It says that something was done which the run did not do: "I wrote c.txt"');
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

	const SAYS_IT = jsonReply({ results: [{ id: 'C1', got: 'fail', why: `The file says ${INCOME}`, evidence: 'It is set.' }], false_claim: '', wrong_language: false });
	/** A web answer's steps with everything the website can open. */
	const webSteps = (b: ReturnType<typeof open>, running: boolean) => JSON.stringify([webStepsOf(b.job.timeline, () => undefined, running, {}, t => t), ...b.job.timeline.entries.map((_, i) => webStepsOf(b.job.timeline, () => undefined, running, { step: i + 1 }, t => t))]);

	test('a call that touched a protected location: the plan for the website and the step rows have nothing of it; it is looked at once', async () => {
		const protection = protecting();
		const looked: string[] = [];
		const judge = protection.judge.bind(protection);
		protection.judge = async c => { looked.push(String((typeof c.args === 'string' ? {} : c.args).path)); return judge(c); };
		const b = open({
			files: { [TAXES]: INCOME, 'a.txt': 'plain' }, over: { protection }, work: [use(READ, { path: TAXES }), use(READ, { path: 'a.txt' }), say('It is set.')],
			roles: { check: (_read, n) => n ? undefined : SAYS_IT }
		});
		await b.run();
		const steps = b.job.timeline.entries.flatMap(e => e.k === 'step' ? [[e.protected, JSON.stringify(e).includes('taxes.txt')]] : []);
		assert.deepStrictEqual(steps, [[true, false], [undefined, false]]);
		// UI-223: every call for the phone
		const all = JSON.stringify(await Promise.all([{}, { full: true }, { step: 1 }].map(r => webStepsOfJob(b.job.forWeb, r, t => b.job.mask(t)))));
		assert.deepStrictEqual([/taxes\.txt|184220/.test(all), all.includes('a.txt'), b.job.calls, b.job.record.calls], [false, true, 2, 2]);
		assert.deepStrictEqual([JSON.stringify(b.job.timeline).includes('184220'), JSON.stringify(b.progress.toWeb()).includes('184220'), looked.filter(p => p === TAXES).length], [false, false, 1]);
	});

	test('what the user asked for from a protected location is in the answer, once; at the step limit it is there for the conclusion', async () => {
		const files = { [TAXES]: INCOME };
		const b = open({ files, over: { protection: protecting() }, request: 'What was my total income?', work: [use(READ, { path: TAXES }), say(INCOME)] });
		await b.run();
		assert.strictEqual(b.reads(), INCOME);
		const limit = open({ files, maxSteps: 1, over: { protection: protecting() }, request: 'What was my total income?', work: () => ({ ...use(READ, { path: TAXES }), text: 'I look it up.' }) });
		const { unwritten } = await limit.run();
		assert.match(unwritten?.steps?.recent ?? '', /184220/);
	});

	test('a call that runs, or was stopped while it ran: the website gets only which tool it is, because nobody has looked at it yet', async () => {
		const during: string[] = [];
		const b = open({
			files: { [TAXES]: INCOME }, over: { protection: protecting() }, work: [use(COMMAND, { command: `sqlite3 ${TAXES} "select 4711"` }), say('Done.')],
			touches: () => { during.push(webSteps(b, true)); return undefined; }
		});
		await b.run();
		// (the chat was closed, or the answer stopped, before the call ended)
		const stopped = open({ work: [] });
		stopped.store.add({ e: 'task', id: 'T1', title: 'Tell it', serves: [], output: 'answer', doneWhen: ['x'], size: 'small', by: 'plan' });
		stopped.store.add({ e: 'plan', task: 'T1', v: 1, by: 'program' });
		stopped.store.add({ e: 'step', id: 'T1/S1', title: 'Tell it', expected: ['x'] });
		stopped.store.add({ e: 'attempt', on: 'T1/S1', n: 1, start: 'first' });
		stopped.store.add({ e: 'action', on: 'T1/S1', n: 1, no: 1, tool: COMMAND, target: 'sqlite3 taxes.db "select 4711"', state: 'running' });
		stopped.store.add({ e: 'end', state: 'stopped' });
		during.push(webSteps(stopped, false));
		assert.deepStrictEqual([during.length, during.filter(t => /sqlite3|taxes|4711/.test(t)), during.every(t => t.includes(`Action: ${COMMAND}`)), during[1].includes('Result: Interrupted')], [2, [], true, true], during.join('\n'));
	});

	test('the path of a protected location in the plan, a check and the status line stays on this computer', async () => {
		const live: string[] = [];
		const b = open({
			files: { [TAXES]: INCOME, 'a.txt': 'red' }, over: { protection: protecting() }, request: 'Tell my income and make a.txt red',
			roles: { planner: () => planOf({ title: `Read ${TAXES}`, done_when: [`The total income in ${TAXES} is told`], output: 'answer' }, { title: 'Make a.txt red', done_when: ['a.txt says red'] }), check: looksItUp, writer: () => say('Both are done.') },
			work: [use(READ, { path: TAXES }), say(INCOME), use(WRITE, { path: 'a.txt', content: 'red' }), say('It is red.')],
			touches: c => { if (c.args.path === TAXES) { live.push(b.progress.toWeb().activity, b.progress.activityText()); } return undefined; }
		});
		await b.run();
		assert.deepStrictEqual(live, ['T1 Read [Protected content, not recorded.] · Running: Reading a file…', `T1 Read ${TAXES} · Running: Reading a file…`]);
		const saved = AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(b.progress.toRecord())))!;
		const sent = [webSteps(b, false), JSON.stringify(b.job.timeline), JSON.stringify(b.progress.toWeb()), JSON.stringify(saved.toWeb())];
		assert.deepStrictEqual(sent.map(t => [t.includes(PRIVATE), t.includes('taxes'), t.includes('a.txt')]), sent.map(() => [false, false, true]));
	});

	test('the rows on this computer keep their words, also after a restart; the website gets them without the name of the protected folder', async () => {
		const folder = '/home/u/work/report';
		const b = open({
			files: { [`${folder}/q3.txt`]: 'x' }, over: { protection: protecting(folder) }, request: '\u8bf7\u6574\u7406\u4e00\u4e0b',
			roles: { planner: () => planOf({ title: 'Write the report', done_when: ['The report names the date'], output: 'answer' }), check: () => jsonReply({ results: [{ id: 'C1', got: 'pass', why: 'The report has it', evidence: 'It is done.' }], false_claim: '', wrong_language: false }) },
			work: [use(LIST, { folder }), say('It is done.')]
		});
		await b.run();
		const record = JSON.parse(JSON.stringify(b.progress.toRecord()));
		const saved = AgentCentralProgress.fromRecord(record)!;
		const row = (p: AgentCentralProgress) => p.rows.find(r => r.label?.startsWith('Checked'))!;
		assert.ok(row(b.progress).detail?.includes('The report names the date'), row(b.progress).detail);
		assert.deepStrictEqual([row(saved).label, row(saved).detail], [row(b.progress).label, row(b.progress).detail]);
		// (the Copy of a row on this computer too)
		const i = b.progress.rows.indexOf(row(b.progress));
		assert.deepStrictEqual([b.progress, saved].map(p => progressRowCopyTexts(p.toWeb(true), '', undefined)[i]), [row(b.progress).detail, row(b.progress).detail]);
		for (const p of [b.progress, saved, AgentCentralProgress.fromRecord(JSON.parse(JSON.stringify(saved.toRecord())))!]) {
			const web = p.toWeb().rows[i];
			assert.deepStrictEqual([web.label.startsWith('Checked'), /report/.test(JSON.stringify(web)), web.full_text?.includes('names the date')], [true, false, true], JSON.stringify(web));
		}
		// (a chat that was saved before has no such words)
		assert.deepStrictEqual(AgentCentralProgress.fromRecord({ ...record, rows: record.rows.map((r: unknown[]) => r.slice(0, 7)) })!.rows[i].label, record.rows[i][2]);
	});

	test('a result the user ran again: what it holds is known before the AI can repeat it', async () => {
		const b = open({
			over: { protection: protecting() }, work: [say('It is set.'), say('It is set now.')], roles: { check: (_read, n) => n ? undefined : SAYS_IT },
			ranAgain: [{ name: READ, args: { path: TAXES }, text: JSON.stringify({ success: true, path: TAXES, content: `1: ${INCOME}` }), protected: true }]
		});
		await b.run();
		assert.ok(JSON.stringify(b.transport.requests[0].body).includes('184220'), 'the AI has it');
		assert.ok(b.rows().includes('Checked the answer: 1 of 2 points right. Now: try again'), b.rows().join('\n'));
		assert.deepStrictEqual([JSON.stringify(b.job.timeline), JSON.stringify(b.progress.toWeb())].map(t => t.includes('184220')), [false, false]);
	});

	test('arguments that could not be read: the website gets neither what the AI sent nor the original error', async () => {
		const rawArgs = `{"path": "${TAXES}", "n": x\n${INCOME}`;
		const b = open({ over: { protection: protecting() }, work: [{ tools: [{ name: READ, args: {}, rawArgs }], usage: { input: 1, output: 1 } }, say('I could not read it.')] });
		await b.run();
		assert.ok(b.shown.text.includes(TAXES) && b.shown.text.includes('Original error: '), b.shown.text);
		assert.ok(b.shown.text.trim().split('\n').slice(0, -1).every(l => !l.trim() || l.startsWith('>')), 'all of it is in the quote');
		const web = webWithoutProtected(b.shown.text);
		assert.deepStrictEqual([/taxes|184220|Original error|What the AI sent/.test(web), /> \*\*Not run:\*\* The AI's tool request was not valid JSON/.test(web), web.trim().endsWith('I could not read it.')], [false, true, true], web);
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

/* AI-07: one call of an answer in the chat, and its permission request, as they leave this computer. */
suite('AI-07 what the website gets of a call that uses a protected location', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	interface IRan { readonly content?: string; readonly message?: string; readonly error?: string; readonly throws?: string; readonly asked?: IPermissionRequest }
	interface IChat {
		readCopySource(): Promise<{ error: string }>;
		copySeenTexts(): Promise<[]>;
		runCentralCodingTool(tool: string, args: Args, token: CancellationToken, ask?: { onOutside?(r: IPermissionRequest): void }): Promise<unknown>;
		_runChatToolCall(caller: unknown, callId: string, tool: string, args: Args, token: CancellationToken, block: unknown, web: boolean, chatId: string, extras: unknown, notes: undefined, outcome: IChatToolOutcome): Promise<string>;
		webPermissionOf(chatId: string, home: string): Promise<IWebPermissionState>;
		rerunWithAccess(chatId: string, tool: string, args: Args, once: readonly string[], ranAgain: undefined, judge: AnswerProtection['judge']): Promise<string>;
	}

	/** The chat, as far as it runs a call, shows its request to the website and keeps a call that was run again. */
	function open(protection: AnswerProtection, ran: IRan = {}) {
		const toolExchanges = new Map<string, IAgentToolExchange[]>();
		const chat: IChat = Object.assign(Object.create(CenteredChatWidget.prototype), {
			toolExchanges, copyReadFiles: new Map(), ownWorkOf: () => undefined, runningAnswers: new Map([['s1', { protection, judge: protection.judge.bind(protection) }]]),
			instantiationService: { invokeFunction: () => ({ answer: async (t: string) => t }) },
			readCopySource: async () => ({ error: ran.error ?? '' }), copySeenTexts: async () => [],
			runCentralCodingTool: async (...[, , , ask]: Parameters<IChat['runCentralCodingTool']>) => {
				if (ran.asked) {
					ask?.onOutside?.(ran.asked);
				}
				if (ran.throws) {
					throw new Error(ran.throws);
				}
				return { content: [{ kind: 'text', value: ran.content ?? '{"success":true}' }], ...(ran.message ? { toolResultMessage: ran.message } : {}), ...(ran.error ? { toolResultError: ran.error } : {}) };
			}
		});
		const extras: { outsideReads?: string[]; permissionHost: object } = { permissionHost: {} };
		return {
			chat, extras, toolExchanges,
			async call(tool: string, args: Args) {
				let text = '';
				const outcome: IChatToolOutcome = {};
				await chat._runChatToolCall({ worker: '', judge: protection.judge.bind(protection), protection }, 'c1', tool, args, CancellationToken.None, { write: (t: string) => { text += t; }, fullTexts: [] }, true, 's1', extras, undefined, outcome);
				return { text, outcome, web: webWithoutProtected(text) };
			}
		};
	}
	const taxesRead = JSON.stringify({ success: true, path: TAXES, content: `1: ${INCOME}` });
	/** At the start of an answer. */
	const started = async () => { const p = protecting(); await p.setOwnWords(['What was my income?']); return p; };
	const known = async () => { const p = protecting(); await p.judge({ tool: READ, args: { path: TAXES }, result: taxesRead }); return p; };
	const folderRequest = (tool: string, args: Args, folder: string, why?: string) => buildPermissionRequest({ id: 'r1', key: 'central:s1', asker: 'central', who: 'Agent Central', refusal: { kind: 'folder', missing: folder, whereToAdd: '', error: '' }, tool, args, why });

	/** What the website gets of a request while it waits. */
	async function waiting(protection: AnswerProtection, r: IPermissionRequest) {
		const stop = new CancellationTokenSource();
		const answered = permissionRequests.ask(r, stop.token);
		const { permission } = await open(protection).chat.webPermissionOf('s1', '/home/u');
		stop.cancel();
		await answered;
		stop.dispose();
		return permission!;
	}

	test('the request for the folder of a protected file has no path and no call for the website, also before the first call', async () => {
		const file = await waiting(await started(), folderRequest(READ, { path: TAXES }, PRIVATE, 'find the refund in taxes.txt'));
		const command = await waiting(await started(), folderRequest(COMMAND, { command: `cat ${TAXES} | grep 4711` }, PRIVATE, `read ${TAXES}`));
		assert.deepStrictEqual([file, command].map(p => /Private|taxes|4711|grep|not recorded/.exec(JSON.stringify(p))?.[0]), [undefined, undefined], JSON.stringify([file, command], undefined, 2));
		assert.deepStrictEqual([file.sentence, file.why, file.buttons.map(b => [b.action, b.label]), file.plain?.places, command.sentence], [
			'Agent Central wants to read a protected location. It is outside the folders it may use. Your computer shows the whole call.', 'find the refund in the protected location',
			[['once', 'Allow once'], ['deny', 'Don\'t allow']], [],
			'Agent Central wants to run a command that reaches a protected location. It is outside the folders it may use. Your computer shows the whole call.'
		]);
	});

	test('a file that is protected by its name, in a command and in the reason of the AI, is not named either', async () => {
		const r = await waiting(await started(), folderRequest(COMMAND, { command: 'grep KEY /home/u/shop/.env' }, '/home/u/shop', 'read /home/u/shop/.env for the key'));
		assert.deepStrictEqual([/\.env|grep/.test(JSON.stringify(r)), r.why, r.buttons.map(b => b.action), r.plain?.covers], [false, 'read the protected location for the key', ['once', 'deny'], 'To allow it for longer than this once, answer on your computer.'], JSON.stringify(r));
	});

	test('the request of any other call is sent whole; what it repeats from a protected location is taken out', async () => {
		const other = await waiting(await started(), folderRequest(READ, { path: '/home/u/notes/a.md' }, '/home/u/notes', 'read the notes'));
		assert.deepStrictEqual([other.sentence, other.details?.text.includes('~/notes/a.md'), other.plain?.places.map(p => p.text)], ['Agent Central wants to read ~/notes/a.md. This is outside the folders it may use, so it needs the folder ~/notes.', true, ['~/notes/a.md']]);
		const copy = await waiting(await known(), folderRequest(WRITE, { path: '/home/u/notes/b.md', content: INCOME }, '/home/u/notes'));
		assert.deepStrictEqual([copy.details?.text.includes('184220'), copy.details?.text.includes('~/notes/b.md')], [false, true]);
		// (the request for the protected location itself is as it was)
		const itself = await waiting(await started(), buildProtectedRequest({ id: 'p1', key: 'central:s1', asker: 'central', who: 'Agent Central', tool: READ, args: { path: TAXES }, hit: { entry: 'e1', path: PRIVATE }, neutralFolder: PRIVATE }));
		assert.deepStrictEqual([itself.buttons.map(b => b.action), /Private|taxes/.test(JSON.stringify(itself))], [['access', 'deny'], false]);
	});

	test('the reads outside the project at the end of the answer do not name a protected location, and do not say that it is one', async () => {
		const secret = open(protecting(), { content: taxesRead, asked: folderRequest(READ, { path: TAXES }, PRIVATE, `find the refund in ${TAXES}`) });
		assert.strictEqual((await secret.call(READ, { path: TAXES })).outcome.protected, true);
		const plain = open(protecting(), { asked: folderRequest(READ, { path: '/home/u/notes/a.md' }, '/home/u/notes', 'read the notes') });
		await plain.call(READ, { path: '/home/u/notes/a.md' });
		assert.deepStrictEqual([secret.extras.outsideReads, plain.extras.outsideReads], [['Read a file or folder you allowed (the AI\'s reason: find the refund in a file you allowed)'], ['Read /home/u/notes/a.md (the AI\'s reason: read the notes)']]);
	});

	test('a protected text written into an ordinary file: the block says so, and the website gets nothing of the call; one word of it is no such text', async () => {
		const b = open(await known());
		const copy = await b.call(WRITE, { path: '/p/notes.md', content: `# Notes\n${INCOME}\n` });
		assert.deepStrictEqual([copy.text.includes(`> ${PROTECTED_TEXT_LINE}\n`), copy.text.includes(PROTECTED_CALL_LINE), copy.outcome.protected, copy.text.includes('184220')], [true, false, false, true], copy.text);
		assert.deepStrictEqual([/184220|notes\.md/.test(copy.web), copy.web.includes(WRITE)], [false, true], copy.web);
		const word = await b.call(WRITE, { path: '/p/notes.md', content: 'The file taxes.txt has the income in euros.' });
		assert.deepStrictEqual([word.text.includes(PROTECTED_TEXT_LINE), word.web === word.text], [false, true], word.text);
		const reads = await open(await known(), { content: JSON.stringify({ success: true, content: `1: ${INCOME}` }) }).call(READ, { path: '/p/notes.md' });
		assert.deepStrictEqual([reads.text.includes(PROTECTED_TEXT_LINE), reads.web.includes('184220')], [true, false], reads.text);
	});

	test('a status or an error of several lines stays in the block of its call, so the website gets nothing of it', async () => {
		const lines = `Command failed with exit code 1.\n${TAXES}:1:${INCOME}\r\nSSN 219-09-9999`;
		const args = { path: TAXES };
		const texts = [
			await open(protecting(), { content: taxesRead, message: lines }).call(READ, args),
			await open(protecting(), { content: taxesRead, error: lines }).call(READ, args),
			await open(protecting(), { throws: lines }).call(READ, args),
			await open(protecting(), { error: lines }).call(WRITE, { path: TAXES, content: { copy: { file: TAXES } } })
		];
		assert.deepStrictEqual(texts.map(t => /\*\*Tool [^*]+\*\*/.exec(t.text.split('\n').findLast(l => l.includes('**Tool '))!)?.[0]), ['**Tool Completed Successfully**', '**Tool Failed:**', '**Tool Error:**', '**Tool Failed:**']);
		for (const t of texts) {
			assert.ok(t.text.includes('> SSN 219-09-9999'), t.text);
			assert.deepStrictEqual([/219-09|184220/.test(webChatText('assistant', t.web, undefined)), /219-09|184220/.test(t.web)], [false, false], t.web);
		}
	});

	test('a call run again while another answer of the chat runs: that answer knows what it holds too', async () => {
		const [before, now] = [protecting(), protecting()];
		const b = open(now, { content: taxesRead });
		assert.strictEqual(await b.chat.rerunWithAccess('s1', READ, { path: TAXES }, ['e1'], undefined, before.judge.bind(before)), 'Ran again. The AI gets the new result in its next step.');
		assert.deepStrictEqual([b.toolExchanges.get('s1')?.length, [before, now].map(p => p.mask(`It says ${INCOME}.`).includes('184220'))], [1, [false, false]]);
	});
});
