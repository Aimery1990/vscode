/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DeferredPromise, raceTimeout, timeout } from '../../../../../../base/common/async.js';
import { VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Event } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../../base/test/common/utils.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../../platform/log/common/log.js';
import { TestSecretStorageService } from '../../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityService } from '../../../../accountManagement/common/anyagentIdentity.js';
import { IAgentCredential, IAgentCredentialService } from '../../../../agentsManager/common/agentsManager.js';
import { IToolData, ToolDataSource } from '../../../../chat/common/tools/languageModelToolsService.js';
import { AgentPermissionsService } from '../../../browser/agentPermissionsService.js';
import { runAiAgentCard, WRAPPED_UP_NOTICE } from '../../../browser/aiAgentCardRunner.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from '../../../browser/aiAgentLiveRuns.js';
import { AiAgentRunLogWriter } from '../../../browser/aiAgentRunLogWriter.js';
import { ICodingToolRun } from '../../../browser/codingToolsService.js';
import { liveGraphForWeb, liveStepsForWeb } from '../../../browser/liveStepsForWeb.js';
import { forgetPrograms } from '../../../browser/orchestration/cardJob.js';
import { savedJobOfRun } from '../../../browser/orchestration/savedJob.js';
import { RestorePointRun } from '../../../browser/restorePointRun.js';
import { RunLogProtection } from '../../../browser/runLogProtection.js';
import { refusalResultFor } from '../../../common/aiAgentAccessRefusal.js';
import { effectiveAiAgentConfig, IAiAgentConfig, IAiAgentRunRecord } from '../../../common/aiAgentConfig.js';
import { IAiAgentProgress } from '../../../common/aiAgentProgress.js';
import { IAiAgentRunInProgress } from '../../../common/aiAgentRunInProgress.js';
import { wrapUpNotice } from '../../../common/agentLongRun.js';
import { ICodingToolContext } from '../../../common/codingTools.js';
import { filesOfCommand } from '../../../common/commandFiles.js';
import { ANYAGENT_TERMS } from '../../../common/componentTools.js';
import { JobEvent } from '../../../common/orchestration/jobModel.js';
import { IPermissionAnswer, IPermissionRequest } from '../../../common/permissionRequest.js';
import { PROTECTED_IN_TEXT, PROTECTED_NOT_RECORDED, PROTECTED_ON_CONTINUE } from '../../../common/protectedRecord.js';
import { IWebGraphRequest, WebPart } from '../../../common/webGraph.js';
import { IWebStepsRequest } from '../../../common/webSteps.js';
import { FakeLlmTransport, FakeRole, IFakeLlmOptions, IRecordedRequest, jsonReply, ScriptedReply } from '../fakeLlmTransport.js';

/*
 * AI-07: an AI Agent card with the agent engine, from its start to the record that is saved. The model is scripted (the
 * roles beside the Executor say the usual, fakeLlmTransport.ts), the files are in memory below /p, and the command tool
 * knows these programs, joined with " && ":
 *   has a.txt red     the file has the word (else it fails and prints what is in the file)
 *   put a.txt red     writes the file
 */

type Args = Record<string, unknown>;
type Turn = ScriptedReply | (() => ScriptedReply | Promise<ScriptedReply>);

const USE = { input: 100, output: 10 };
const say = (text: string): ScriptedReply => ({ text, usage: USE });
const act = (...tools: readonly [string, Args][]): ScriptedReply => ({ tools: tools.map(([name, args], i) => ({ name, args, id: `call_${i}` })), usage: USE });
const write = (path: string, content: string): [string, Args] => ['anyagent_write_file', { path, content }];
const read = (path: string): [string, Args] => ['anyagent_read_file', { path }];
const edit = (path: string, old_text: string, new_text: string): [string, Args] => ['anyagent_edit_file', { path, old_text, new_text }];

/** The plan of a job, everything usual filled in. */
const plan = (...tasks: readonly Args[]): ScriptedReply => {
	const all = tasks.map((t, i): Args => ({ id: `T${i + 1}`, for: [`R${i + 1}`], why: 'It was asked for', output: 'change', changes: ['unknown'], gives: [], needs: [], size: 'small', ...t }));
	return jsonReply({ goal: 'The goal', constraints: [], commits: false, unclear: [], tasks: all, requirements: all.map((t, i) => ({ id: `R${i + 1}`, title: t.title, quote: '', done_when: t.done_when })) });
};
const cases = (...commands: readonly [covers: string, command: string][]): ScriptedReply => jsonReply({ cases: commands.map(([covers, command]) => ({ covers, what: `${covers} (${command})`, kind: 'new', how: 'command', command })) });
const decide = (decision: string, more: Args = {}): ScriptedReply => jsonReply({ causes: ['executor: a.txt says something else'], progress: 'none', decision, why: `Because of the test (${decision})`, evidence: ['C1'], next: `Write the right word (${decision})`, wrong_cases: [], expected: [], keep: true, question: '', ...more });
/** One task that makes a.txt red, with a test that looks. */
const RED: IFakeLlmOptions['roles'] = { planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }), cases: () => cases(['a.txt says red', 'has a.txt red']) };

const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-max'] }];
const API_KEY = 'key-of-the-user-1234567890';
const credentials = {
	getCredentials: async () => creds,
	getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-max', credentialId: 'c-fake' }),
	getApiKey: async () => API_KEY
} as unknown as IAgentCredentialService;
const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, workspace_id: {} } } });

interface IWorld {
	readonly goal?: string;
	/** The Rules of the card. */
	readonly instructions?: string;
	readonly instructionFiles?: string;
	readonly config?: IAiAgentConfig;
	readonly files?: Readonly<Record<string, string>>;
	/** The folders of the card ('/p'): a relative path begins in the first one. */
	readonly folders?: readonly string[];
	/** Whether the card may run commands now ("Always allow" can come in the middle). */
	readonly mayRunCommands?: () => boolean;
	/** What the Executor of each task says, turn by turn. */
	readonly work: Readonly<Record<string, readonly Turn[]>>;
	readonly roles?: Partial<Record<FakeRole, (read: string, n: number) => ScriptedReply | undefined | Promise<ScriptedReply>>>;
	/** The user's answer to a question; undefined: nobody can be asked. */
	readonly answer?: (r: IPermissionRequest) => IPermissionAnswer | Promise<IPermissionAnswer>;
	readonly protection?: RunLogProtection;
	readonly resume?: IAiAgentProgress;
	/** Another window works with the restore points of the run until then. */
	readonly otherWindow?: Promise<void>;
}

/** The events of a job without what the log writes in its own way: when a call began and how long it took; it names a changed file once. */
const comparable = (events: readonly JobEvent[]) => events.filter(ev => ev.e !== 'action' || ev.state !== 'running').map((ev): unknown => JSON.parse(JSON.stringify(ev, (k, v) =>
	k === 'ms' || k === 'at' ? undefined : k === 'changed' && ev.e === 'action' ? [...new Set((v as string[]).map(f => f.split('/').at(-1)))] : v)));

/** Whose turn it is: the first message of a conversation names the task when there are several. */
const taskOf = (r: IRecordedRequest) => /YOUR TASK \((T[\d.]+)[,:)]/.exec(JSON.stringify(r.body.messages))?.[1] ?? 'T1';

/** Lets nobody through before `count` are there: they are at work at the same time. */
class Barrier {
	private here = 0;
	private readonly open = new DeferredPromise<void>();

	arrive(count: number): Promise<void> {
		if (++this.here === count) {
			void this.open.complete();
		}
		return this.open.p;
	}
}

/** The card in its world: files, commands, log and saved progress stay for the next round. */
class CardBench extends Disposable {
	private static count = 0;
	readonly files = this._register(new FileService(new NullLogService()));
	/** Of the newest run. */
	stop!: CancellationTokenSource;
	readonly commands: string[] = [];
	readonly asked: IPermissionRequest[] = [];
	/** While a tool of the Executor runs (a permission is waited for, a command works). */
	during: ((tool: string, args: Args) => Promise<void>) | undefined;
	/** The progress as it would be saved after the newest turn. */
	saved: (() => Promise<IAiAgentRunInProgress>) | undefined;
	transport!: FakeLlmTransport;
	private log: AiAgentRunLogWriter | undefined;

	constructor() {
		super();
		this._register(this.files.registerProvider(Schemas.file, this._register(new InMemoryFileSystemProvider())));
	}

	async text(path: string): Promise<string | undefined> {
		const file = URI.file(path.startsWith('/') ? path : `/p/${path}`);
		return await this.files.exists(file) ? (await this.files.readFile(file)).value.toString() : undefined;
	}

	put(path: string, text: string): Promise<unknown> {
		return this.files.writeFile(URI.file(path.startsWith('/') ? path : `/p/${path}`), VSBuffer.fromString(text));
	}

	/** The run as its card shows it now. */
	now(): IAiAgentLiveRun {
		return aiAgentLiveRuns.get(this.key)!;
	}

	/** The events of the job in the log that the record names, and those of the run itself: they must be the same. */
	async eventsOf(r: IAiAgentRunRecord): Promise<{ readonly saved: unknown; readonly live: unknown }> {
		return { saved: comparable((await savedJobOfRun(this.files, URI.file(this.ticket), r.job))?.events ?? []), live: comparable(this.now().job!.events) };
	}

	get logPath(): string {
		return `${this.ticket}/.agents/ai_agent_runs/${this.log!.file}.log.jsonl`;
	}

	/** What is in the log of the run up to now. */
	async logText(): Promise<string> {
		await this.log?.flush();
		return await this.text(this.logPath) ?? '';
	}

	readonly ticket = `/ws/T-${++CardBench.count}`;
	private key = '';

	async run(w: IWorld): Promise<IAiAgentRunRecord> {
		const ticket = this.ticket;
		const key = this.key = `${ticket}#agent`;
		for (const [path, text] of Object.entries(w.files ?? {})) {
			await this.put(path, text);
		}
		this.stop = this._register(new CancellationTokenSource());
		const turns = new Map<string, number>();
		const transport = this.transport = new FakeLlmTransport(r => {
			const task = taskOf(r);
			const n = turns.get(task) ?? 0;
			turns.set(task, n + 1);
			const turn = w.work[task]?.[n];
			if (!turn) {
				throw new Error(`The script of ${task} has no turn ${n + 1}. It read: ${JSON.stringify(r.body.messages).slice(-800)}`);
			}
			return typeof turn === 'function' ? turn() : turn;
		}, { roles: w.roles, words: () => say('I want to see it.'), stepFields: 'as-is' });
		const context: ICodingToolContext = { allowedFolders: w.folders ?? ['/p'], permissions: ['files.read', 'files.create', 'files.change', 'commands.run'], who: 'This AI Agent', whereToAdd: 'the card' };
		const protection = w.protection ?? new RunLogProtection();
		const log = this.log = new AiAgentRunLogWriter('agent', async () => URI.file(ticket), !!w.resume, this.files, new NullLogService(), protection, { write: 0, readable: 1e9 });
		try {
			return await runAiAgentCard({
				credentials, transport,
				tools: { getTool: toolData, invokeTool: async () => ({ content: [{ kind: 'text', value: '{"status":"success","templates":[]}' }] }) },
				resolveTicketFolder: async () => undefined,
				coding: {
					context, ...(w.mayRunCommands ? { mayRunCommands: w.mayRunCommands } : {}),
					restorePoints: async (k, id) => {
						await w.otherWindow;
						return RestorePointRun.open({ files: this.files, root: URI.file('/points'), isProtected: async () => false, shown: p => p.replace('/p/', ''), notCommitted: async () => [], mayChange: async () => true, makeProgram: async () => true }, k, id);
					},
					run: async (tool, args, _token, ctx) => { await this.during?.(tool, args); return this.tool(tool, args, ctx ?? context); }
				},
				...(w.answer ? { askPermission: async r => { this.asked.push(r); return w.answer!(r); } } : {})
			}, {
				config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-max', agentTools: ['files.read', 'files.create', 'files.change', 'commands.run'], agentMaxSteps: 0, agentTimeLimitSec: 0, ...w.config }),
				cardLabel: 'Builder', cardKey: key,
				ticket: { id: 'T-1', title: 'T', path: '/T-1', folder: ticket }, workspace: { folder: '/ws', code: 'T' },
				goal: w.goal ?? 'Make it red.', instructions: w.instructions ?? '', ...(w.instructionFiles ? { instructionFiles: w.instructionFiles } : {}), contextCards: [], chainTicketIds: [], agentFramesOnChain: [],
				token: this.stop.token,
				...(w.protection ? { protection } : {}),
				runLog: { add: raw => log.add(raw), setSecret: k => { protection.secret = k; }, name: () => log.file, flush: () => log.flush() },
				onLogProblem: err => { throw err; },
				onStepDone: make => { this.saved = make; },
				jobOf: async ref => (await savedJobOfRun(this.files, URI.file(ticket), ref))?.events,
				...(w.resume ? { resume: w.resume } : {})
			});
		} finally {
			await log.end();
		}
	}

	// ----- the file and command tools -----

	private async tool(tool: string, args: Args, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		const failed = (error: string) => ({ text: JSON.stringify({ success: false, error }), isError: true });
		if (tool === 'anyagent_run_command') {
			return this.command(String(args.command), ctx);
		}
		const path = String(args.path);
		const file = path.startsWith('/') ? path : `${ctx.allowedFolders[0]}/${path}`;
		if (!ctx.allowedFolders.some(f => file.startsWith(`${f}/`))) {
			return { text: refusalResultFor({ whereToAdd: 'the card' }, { kind: 'folder', missing: '/out', whereToAdd: 'the card', error: `Refused: ${path} is not in the allowed folders.` }), isError: true };
		}
		const before = ctx.given?.toString() ?? await this.text(file);
		if (tool === 'anyagent_read_file') {
			return before === undefined ? failed(`${path} does not exist`) : { text: JSON.stringify(args.whole_text ? { success: true, text: before } : { success: true, path, content: before.split('\n').map((l, i) => `${i + 1}: ${l}`).join('\n') }), isError: false };
		}
		if (tool !== 'anyagent_write_file' && !before?.includes(String(args.old_text))) {
			return failed(`old_text is not in ${path}`);
		}
		const after = tool === 'anyagent_write_file' ? String(args.content) : before!.replace(String(args.old_text), String(args.new_text));
		ctx.restore?.hold(file, before === undefined ? undefined : VSBuffer.fromString(before).buffer);
		await ctx.restore?.aboutToChange(file);
		await this.put(file, after);
		return { text: JSON.stringify({ success: true, path }), isError: false, file: { path: file, ...(before !== undefined ? { before } : {}), after } };
	}

	private async command(line: string, ctx: ICodingToolContext): Promise<ICodingToolRun> {
		this.commands.push(line);
		ctx.restore?.names(filesOfCommand(line));
		const changed: { path: string; before?: string; after: string }[] = [];
		let stdout = '';
		let exitCode = 0;
		let cwd = ctx.allowedFolders[0];
		for (const part of line.split(' && ')) {
			const [verb, name, ...rest] = part.split(' ');
			if (verb === 'cd') {
				cwd = name;
				continue;
			}
			const path = `${cwd}/${name}`;
			const text = await this.text(path);
			if (verb === 'put') {
				ctx.restore?.hold(path, text === undefined ? undefined : VSBuffer.fromString(text).buffer);
				await this.put(path, rest.join(' '));
				changed.push({ path, ...(text !== undefined ? { before: text } : {}), after: rest.join(' ') });
			} else if (verb === 'has' && !text?.includes(rest.join(' '))) {
				stdout = text === undefined ? `there is no ${name}` : `${name} says: ${text}`;
				exitCode = 1;
				break;
			}
		}
		return { text: JSON.stringify({ success: true, exit_code: exitCode, stdout, stderr: '' }), isError: false, command: { command: line, cwd: ctx.allowedFolders[0], exitCode, status: exitCode ? 'failed' : 'succeeded' }, commandFiles: changed };
	}
}

suite('AI-07 an AI Agent card with the agent engine', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const bench = () => store.add(new CardBench());
	teardown(() => forgetPrograms());

	/** What a run ended with, without what is different every time. */
	const endOf = (r: IAiAgentRunRecord) => ({
		stopReason: r.stopReason, ...(r.goalNotReached ? { goalNotReached: true } : {}), ...(r.error ? { error: r.error } : {}),
		...(r.notices.length ? { notices: r.notices } : {}), done: `${r.job!.done} of ${r.job!.tasks}`, continues: !!r.progress
	});
	/** The tokens of the second look at the tests: it runs beside the work, and nobody waits for it. */
	const secondLooks = (b: CardBench) => 110 * b.transport.roleRequests.filter(r => r.role === 'again').length;
	const rolesOf = (b: CardBench) => b.transport.roleRequests.map(r => r.role).filter(r => r !== 'again').join(' ');
	/** What the Executor of a task read last in its turn `n`. */
	const readBy = (b: CardBench, task: string, n = 0) => {
		const mine = b.transport.requests.filter(r => taskOf(r) === task)[n];
		return String((mine.body.messages as { content: string }[]).at(-1)!.content);
	};
	const names = (r: IAiAgentRunRecord) => (r.changes ?? []).map(c => `${c.kind} ${c.title} ${c.diff?.split('\n').filter(l => /^[-+][^-+]/.test(l)).join(' ') ?? ''}`);

	test('a question: one task, its answer is checked, every call is counted once', async () => {
		const b = bench();
		const r = await b.run({ goal: 'What does a.txt say?', files: { 'a.txt': 'green' }, work: { T1: [act(read('a.txt')), say('It says green.')] } });
		assert.deepStrictEqual([r.output, endOf(r), rolesOf(b)], ['It says green.', { stopReason: 'done', done: '1 of 1', continues: false }, 'planner check']);
		// (two turns of the Executor and two calls of the roles, 100 + 10 tokens each; only the turns are steps)
		assert.deepStrictEqual([r.steps, r.toolCalls, r.usage.input, r.usage.output, r.usage.total, b.now().tokens], [2, 1, 400, 40, 440, 440]);
		assert.deepStrictEqual(r.intent!.items.map(x => [x.title, x.state, x.evidence]), [['What does a.txt say?', 'answered', 'It says green.']]);
		const { saved, live } = await b.eventsOf(r);
		assert.deepStrictEqual(saved, live, 'every event is in the log');
	});

	test('AI-13: a card that may make tickets tells the Planner what a flow is, one with files and commands only does not', async () => {
		const planned = async (config: IAiAgentConfig) => {
			const b = bench();
			await b.run({ goal: 'What does a.txt say?', files: { 'a.txt': 'green' }, work: { T1: [act(read('a.txt')), say('It says green.')] }, config });
			return b.transport.roleRequests[0].read.includes(`=== WHAT THINGS ARE CALLED HERE (it asks for nothing) ===\n${ANYAGENT_TERMS}`);
		};
		assert.deepStrictEqual([await planned({}), await planned({ agentTools: ['files.read', 'files.create', 'files.change', 'commands.run', 'tickets.create'] })], [false, true]);
	});

	test('a change: tested before and after the work; a failed test goes back with what came out', async () => {
		const b = bench();
		const live: unknown[] = [];
		const look = (turn: ScriptedReply) => () => { live.push([b.now().step, b.now().toolCalls, b.now().tokens - secondLooks(b), b.now().text]); return turn; };
		const r = await b.run({
			files: { 'a.txt': 'green' }, roles: { ...RED, judge: () => decide('retry') }, config: { agentTools: ['files.read', 'files.create', 'files.change', 'commands.run', 'components.run', 'tickets.read'] },
			work: { T1: [look(act(write('a.txt', 'blue'))), look(say('It is red now.')), look(act(write('a.txt', 'red'))), look(say('It is red.'))] }
		});
		assert.deepStrictEqual([r.output, endOf(r), rolesOf(b), await b.text('a.txt')], ['It is red.', { stopReason: 'done', done: '1 of 1', continues: false }, 'planner cases judge check', 'red']);
		assert.deepStrictEqual(b.commands.slice(1).filter(c => !c.startsWith('git rev-parse ')), Array(3).fill('has a.txt red'), 'before the work, and after each try');
		assert.match(b.transport.roleRequests[1].read, /Commands run in \/p with /, 'where the commands of the Verifier run');
		const toolsOf = (x: { body: { tools?: { function: { name: string } }[] } }) => (x.body.tools ?? []).map(t => t.function.name);
		assert.ok(toolsOf(b.transport.requests[0] as never).includes('anyagent_run_component'), JSON.stringify(b.transport.requests[0].body));
		assert.deepStrictEqual(b.transport.roleRequests.map(x => toolsOf(x.req as never)).filter(t => t.some(name => /run_|write_|edit_|delete_/.test(name))), [], 'whoever only checks has no tool that runs or changes something');
		assert.match(b.transport.roleRequests.find(x => x.role === 'judge')!.read, /What came out|a\.txt says: blue/);
		assert.match(readBy(b, 'T1', 2), /NOT DONE YET[^]*a\.txt says: blue[^]*Write the right word \(retry\)/);
		assert.deepStrictEqual(names(r), ['file_changed a.txt -green +red']);
		assert.deepStrictEqual(r.intent!.items.map(x => [x.state, x.made?.changes, x.made?.checks]), [['done', ['a.txt'], ['has a.txt red']]]);
		// while it runs: the turn, the calls and tokens of all conversations so far (an answer that was sent back is no answer any more)
		assert.deepStrictEqual(live, [[1, 0, 110, ''], [2, 1, 330, ''], [3, 1, 550, ''], [4, 2, 660, '']]);
		assert.deepStrictEqual([b.now().tokens, r.usage.total].map(n => n - secondLooks(b)), [880, 880]);
		const events = await b.eventsOf(r);
		assert.deepStrictEqual(events.saved, events.live);
	});

	test('AI-36: what a test wrote in a file of results goes back at once; whoever checks the work still reads it with the tool', async () => {
		const FACTS = '/p/results/facts.json', LINE = 'a.txt says red';
		const b = bench();
		const there: (string | undefined)[] = [];
		b.during = async (tool, args) => { if (tool === 'anyagent_read_file' && !args.whole_text && args.path === FACTS) { there.push(await b.text(FACTS)); } };
		const r = await b.run({
			files: { 'a.txt': 'green' },
			roles: {
				...RED,
				cases: () => jsonReply({ cases: [{ covers: LINE, what: 'It runs', kind: 'new', how: 'command', command: 'put results/facts.json {"seen":"crimson"} && has a.txt red' }, { covers: LINE, what: 'What the program showed', kind: 'new', how: 'look' }] }),
				check: text => there.length ? jsonReply({ results: [...text.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It was seen', evidence: 'crimson' })), false_claim: '', wrong_language: false }) : act(read('results/facts.json'))
			},
			work: { T1: [act(write('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([endOf(r), there, await b.text(FACTS)], [{
			stopReason: 'done', done: '1 of 1', continues: false, notices: [`The test T1/S1/C1 itself changed ${FACTS}. It was put back to what it was before the test.`]
		}, [undefined], undefined], JSON.stringify(b.transport.roleRequests.map(x => [x.role, x.read.slice(-600)])));
		assert.deepStrictEqual(names(r), ['file_changed a.txt -green +red']);
	});

	/** Two tasks that both change a.txt, which their plan does not say (else they would not be done at the same time), and a third one that needs both. */
	const THREE: IFakeLlmOptions['roles'] = {
		planner: () => plan(
			{ title: 'Make one red', done_when: ['a.txt says red'], gives: ['red'], changes: ['one.txt'] }, { title: 'Make two blue', done_when: ['a.txt says blue'], gives: ['blue'], changes: ['two.txt'] },
			{ title: 'Say which colors there are', done_when: ['both colors are named'], output: 'answer', needs: [{ task: 'T1', what: 'red', if: '' }, { task: 'T2', what: 'blue', if: '' }] }
		),
		cases: r => r.includes('- a.txt says red') ? cases(['a.txt says red', 'has a.txt red']) : cases(['a.txt says blue', 'has a.txt blue'])
	};
	const three = (more: Partial<IWorld> = {}): IWorld => ({
		goal: 'Make one red and two blue, then say which colors there are.', files: { 'a.txt': 'one two' }, roles: THREE,
		work: {
			T1: [act(edit('a.txt', 'one', 'red')), say('One is red.')],
			T2: [act(edit('a.txt', 'two', 'blue')), say('Two is blue.')],
			T3: [say('Red and blue.')]
		}, ...more
	});

	test('two tasks at the same time: questions one by one, no edit is lost; the third waits for both', async () => {
		const b = bench();
		const both = new Barrier();
		const meet = (turn: ScriptedReply) => async () => { await both.arrive(2); return turn; };
		let open = 0;
		const r = await b.run(three({
			answer: async () => {
				assert.strictEqual(++open, 1, 'one question at a time');
				await timeout(3);
				open--;
				return { answer: 'once' };
			},
			work: {
				T1: [meet(act(['anyagent_list_custom_modules', {}])), act(edit('a.txt', 'one', 'red')), say('One is red.')],
				T2: [meet(act(['anyagent_get_ticket_data', { ticket_id: 'T-2' }])), act(edit('a.txt', 'two', 'blue')), say('Two is blue.')],
				T3: [say('Red and blue.')]
			}
		}));
		assert.deepStrictEqual([r.output, endOf(r), await b.text('a.txt')], ['Everything is done.', { stopReason: 'done', done: '3 of 3', continues: false }, 'red blue']);
		assert.deepStrictEqual(b.asked.map(a => a.missing), ['templates.read', 'tickets.read']);
		assert.deepStrictEqual(names(r), ['file_changed a.txt -one two +red blue']);
		// (seven turns, the calls of the roles, and the sentence of each question)
		assert.deepStrictEqual([r.steps, r.toolCalls, r.usage.total], [7, 4, 110 * (7 + b.transport.roleRequests.length + 2)]);
		assert.strictEqual(b.transport.requests.map(taskOf).indexOf('T3'), 6);
		assert.match(readBy(b, 'T3'), /One is red\.[^]*Two is blue\./);
		const events = await b.eventsOf(r);
		assert.deepStrictEqual(events.saved, events.live);
	});

	test('"One after the other": the second task begins when the first one is done', async () => {
		const b = bench();
		const r = await b.run(three({ config: { agentConcurrentTasks: 1 } }));
		assert.deepStrictEqual([endOf(r).done, b.transport.requests.map(taskOf)], ['3 of 3', ['T1', 'T1', 'T2', 'T2', 'T3']]);
	});

	const SAVED = 'The progress of this run was saved: press Continue to go on from where it stopped, or Run to start over.';
	const BELOW = 'Its partial answer and what was done are below, and its progress was saved: press Continue to go on from there with a new budget, or Run to start over.';
	const green = { 'a.txt': 'green' };

	test('how a job that is not done ends: what the user reads, and that Continue can go on', async () => {
		const ends: Record<string, unknown> = {};
		const run = async (name: string, w: (b: CardBench) => IWorld) => {
			const b = bench();
			const r = await b.run({ files: green, roles: RED, ...w(b) });
			ends[name] = endOf(r);
			assert.strictEqual(r.progress!.job!.id, b.now().job!.job.id);
		};
		const blocked = (kind: string, why: string) => act(['report_blocked', { kind, why, need: 'it' }]);
		await run('impossible', () => ({ roles: { ...RED, judge: () => decide('abort') }, work: { T1: [act(['report_goal_not_reached', { reason: 'There is no paint.' }])] } }));
		await run('question', () => ({ roles: { ...RED, judge: () => decide('block', { question: 'Which red?' }) }, work: { T1: [blocked('user', 'There are two reds.')] } }));
		await run('given up', () => ({ roles: { ...RED, judge: (_r, n) => n ? decide('abort') : decide('replan', { next: 'Paint with a brush instead' }) }, work: { T1: [act(write('a.txt', 'blue')), say('Blue.'), act(write('a.txt', 'gray')), say('Gray.')] } }));
		await run('stopped', b => ({ work: { T1: [act(read('a.txt')), () => { b.stop.cancel(); return say(''); }] } }));
		await run('steps', () => ({ config: { agentMaxSteps: 1 }, work: { T1: [act(read('a.txt'))] } }));
		await run('tokens', () => ({ config: { agentMaxTokens: 10_000 }, work: { T1: [{ tools: [{ name: 'anyagent_read_file', args: { path: 'a.txt' } }], usage: { input: 9_990, output: 0 } }] } }));
		await run('model', () => ({ work: { T1: [act(read('a.txt')), { status: 401, error: `no such key ${API_KEY}` }] } }));
		assert.deepStrictEqual(ends, {
			impossible: { stopReason: 'error', goalNotReached: true, error: 'The AI Agent could not reach its goal: There is no paint.\n\nOriginal error: Not finished:\n- "Make it red" is not finished: Because of the test (abort).\n\nWhat the AI said last:\nThere is no paint.', notices: [SAVED], done: '0 of 1', continues: true },
			question: { stopReason: 'no_progress', goalNotReached: true, error: 'The AI Agent needs your answer before it can go on: Which red? Write your answer under the question and press "Answer and continue": the work goes on from its saved progress.\n\nOriginal error: Not finished: "Make it red" waits for your answer: Which red?', done: '0 of 1', continues: true },
			'given up': { stopReason: 'no_progress', goalNotReached: true, error: 'The AI Agent could not finish everything. Its answer and what was done are below, and its progress was saved: press Continue to go on from there with a new budget, or Run to start over.\n\nOriginal error: Not finished: "Make it red" is not finished: Because of the test (abort).', done: '0 of 1', continues: true },
			stopped: { stopReason: 'cancelled', error: `The run was stopped before it finished. ${BELOW}\n\nOriginal error: Stopped by you`, done: '0 of 1', continues: true },
			steps: { stopReason: 'max_steps', error: `The agent used all its steps before it finished. ${BELOW}\n\nOriginal error: Stopped at step limit`, done: '0 of 1', continues: true },
			tokens: { stopReason: 'token_budget', error: `The run used up its token limit before it finished. ${BELOW}\n\nOriginal error: Token limit reached: 10,100 of 10,000 tokens counted.`, done: '0 of 1', continues: true },
			model: { stopReason: 'error', error: 'HTTP 401 Error from OPENAI API: no such key ••••', notices: [SAVED], done: '0 of 1', continues: true }
		});
	});

	test('stopped in the middle: what the only worker had written is kept; of several workers nobody wrote the answer', async () => {
		const steps = { config: { agentMaxSteps: 1, agentConcurrentTasks: 1 }, work: { T1: [{ ...act(read('a.txt')), text: 'Half of the answer.' }] } };
		const one = await bench().run({ files: green, ...steps });
		const several = await bench().run(three(steps));
		assert.match(String(one.output), /^Not finished:\n- "Make it red\." is not finished: Stopped at step limit\.\n\nWhat the AI said last:\nHalf of the answer\.\n\n---\n\nWhat was done/);
		assert.doesNotMatch(String(several.output), /Half of the answer/);
	});

	test('the time limit, and a model that cannot be reached', () => runWithFakedTimers({ useFakeTimers: true, maxTaskCount: 10_000 }, async () => {
		const late = bench();
		const r = await late.run({ files: green, roles: RED, config: { agentTimeLimitSec: 60 }, work: { T1: [async () => { await timeout(61_000); return act(read('a.txt')); }] } });
		assert.deepStrictEqual(endOf(r), { stopReason: 'timeout', error: `The run reached its time limit before it finished. ${BELOW}\n\nOriginal error: Time limit reached`, done: '0 of 1', continues: true });
		const gone = bench();
		const g = await gone.run({ files: green, roles: RED, work: { T1: [act(read('a.txt')), ...Array(60).fill({ status: 503, error: 'loading' })] } });
		assert.deepStrictEqual(endOf(g), { stopReason: 'error', error: 'No answer from the model "fake-max" (http://127.0.0.1:9/v1): its service may be off, busy or restarting.\n\nOriginal error: HTTP 503 Error from OPENAI API: loading', notices: [SAVED], done: '0 of 1', continues: true });
	}));

	test('refused access without a window: the error names the folder, also when another task was done', async () => {
		const b = bench();
		const one = await b.run({ goal: 'What does /out/x.txt say?', work: { T1: [act(read('/out/x.txt')), act(['report_goal_not_reached', { reason: 'I may not read it.' }])] } });
		assert.deepStrictEqual(endOf(one), { stopReason: 'error', goalNotReached: true, error: 'The AI Agent may not use the folder "/out": add it under the card, then run the card again.\n\nOriginal error: The agent said: I may not read it.\nRefused: /out/x.txt is not in the allowed folders.', notices: [SAVED], done: '0 of 1', continues: true });
		const two = bench();
		const r = await two.run({
			goal: 'Make it red. What does /out/x.txt say?', files: green,
			roles: { ...RED, planner: () => plan({ title: 'Make it red', done_when: ['a.txt says red'] }, { title: 'Read /out/x.txt', done_when: ['its text is known'], output: 'answer' }), judge: () => decide('abort') },
			work: { T1: [act(write('a.txt', 'red')), say('Red.')], T2: [act(read('/out/x.txt')), act(['report_blocked', { kind: 'impossible', why: 'I may not read it.', need: 'the folder' }])] }
		});
		assert.deepStrictEqual([endOf(r), await two.text('a.txt')], [{ stopReason: 'error', goalNotReached: true, error: 'The AI Agent may not use the folder "/out": add it under the card, then run the card again.\n\nOriginal error: The agent said: "Read /out/x.txt" is not finished: Because of the test (abort).\nRefused: /out/x.txt is not in the allowed folders.', notices: [SAVED], done: '1 of 2', continues: true }, 'red']);
	});

	test('an answer given early because the step limit was near says so, and Continue goes on', async () => {
		const early = bench();
		const e = await early.run({ goal: 'Which colors are there?', config: { agentMaxSteps: 2 }, files: green, work: { T1: [act(read('a.txt')), say('PARTIAL: a.txt says green. The other files were not read.')] } });
		assert.deepStrictEqual([e.wrappedUp, endOf(e)], ['steps', { stopReason: 'done', notices: [wrapUpNotice('steps'), WRAPPED_UP_NOTICE], done: '1 of 1', continues: true }]);
		assert.strictEqual(e.progress?.job, undefined);
	});

	test('a JSON answer: one that does not match its schema goes back; the answer of several tasks is given in the same form', async () => {
		const config: IAiAgentConfig = { agentAnswerFormat: 'json', agentAnswerSchema: '{"type":"object","required":["color"],"properties":{"color":{"type":"string"}}}' };
		const answer = (o: Args) => act(['submit_final_answer', { answer: o }]);
		const goal = 'Which color is in a.txt?';
		const fixed = bench();
		const f = await fixed.run({ goal, config, files: green, work: { T1: [act(read('a.txt')), answer({ colour: 'green' }), answer({ color: 'green' })] } });
		assert.deepStrictEqual([f.output, endOf(f)], [{ color: 'green' }, { stopReason: 'done', done: '1 of 1', continues: false }]);
		assert.match(readBy(fixed, 'T1', 2), /color/);

		const never = bench();
		const n = await never.run({ goal, config: { ...config, agentMaxSteps: 2 }, files: green, work: { T1: [answer({ colour: 'green' }), answer({ colour: 'green' })] } });
		assert.deepStrictEqual(endOf(n), { stopReason: 'max_steps', error: `The agent used all its steps before it finished. ${BELOW}\n\nOriginal error: Stopped at step limit: the answer is still not valid (answer must have "color").`, notices: [wrapUpNotice('steps')], done: '0 of 1', continues: true });

		const several = bench();
		const s = await several.run(three({ config, roles: { ...THREE, writer: (_r, n) => n ? answer({ color: 'red and blue' }) : say('Red and blue.') } }));
		assert.deepStrictEqual([s.output, endOf(s), several.transport.roleRequests.filter(r => r.role === 'writer').length], [{ color: 'red and blue' }, { stopReason: 'done', done: '3 of 3', continues: false }, 2]);
	});

	test('secrets: no role reads them, in a file, in what is changed or in what a test prints', async () => {
		const TOKEN = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX';
		const b = bench();
		const r = await b.run({
			files: { 'a.txt': `green "x?token=${TOKEN}"` }, roles: { ...RED, judge: () => decide('retry') },
			work: { T1: [act(read('a.txt')), act(write('a.txt', `blue ${TOKEN}`)), say('It is red.'), act(write('a.txt', 'red')), say('It is red.')] }
		});
		const sent = [...b.transport.requests, ...b.transport.roleRequests.map(x => x.req)].map(x => JSON.stringify(x.body.messages)).filter(x => x.includes(TOKEN));
		// (the Executor wrote it itself in its second turn: only its own conversation still has it)
		assert.deepStrictEqual([endOf(r).done, sent.length, b.transport.roleRequests.filter(x => x.read.includes(TOKEN)).map(x => x.role)], ['1 of 1', 3, []]);
		assert.match(b.transport.roleRequests.find(x => x.role === 'cases')!.read, /green "x\?token=••••"/, 'the rest of the file is there');
		assert.match(b.transport.roleRequests.find(x => x.role === 'judge')!.read, /-green[^]*\+blue ••••/);
		assert.deepStrictEqual([await b.logText(), JSON.stringify(b.now().job!.events)].map(x => x.includes(TOKEN)), [false, false]);
	});

	/** The user's protected locations, as a program that has just started knows them, and what keeps them out of the records. */
	const protectedOf = (b: CardBench, storage = store.add(new TestStorageService())) => {
		const permissions = store.add(new AgentPermissionsService(
			storage, new TestSecretStorageService(), b.files, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService,
			new TestConfigurationService(), { identityState: 'resolving', identity: undefined, onDidChangeIdentity: Event.None } as unknown as IAnyAgentIdentityService, new NullLogService()
		));
		return { permissions, records: new RunLogProtection({ permissions, fileService: b.files, context: () => ({ allowedFolders: ['/p'], permissions: ['files.read'], who: '', whereToAdd: '' }), mayShowProtected: async () => false }) };
	};

	test('protected locations: what the Planner read there is not in the record, the log or what is saved for Continue', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		let saved = '';
		const why = 'The company is Zebrafish.';
		const r = await b.run({
			goal: 'Do what Vault/plan.txt says.', protection, files: { ...green, 'Vault/plan.txt': 'We buy the company Zebrafish in May' },
			roles: { planner: () => plan({ title: 'Buy Zebrafish as Vault/plan.txt says', done_when: ['Zebrafish is bought'] }), cases: () => cases(['Zebrafish is bought', 'has a.txt Zebrafish']), judge: () => decide('abort', { why }) },
			work: { T1: [act(read('a.txt')), async () => { saved = JSON.stringify(await b.saved!()); return act(['report_blocked', { kind: 'impossible', why, need: 'money for Zebrafish' }]); }] }
		});
		assert.match(b.transport.roleRequests[0].read, /We buy the company Zebrafish/, 'the plan is made with it');
		const kept = { record: JSON.stringify(r), saved, log: await b.logText() };
		assert.deepStrictEqual([Object.entries(kept).filter(([, text]) => /Zebrafish|plan\.txt/.test(text)).map(([where]) => where), saved.length > 0, r.job!.tasks], [[], true, 1]);
	});

	/** Everything the website can ask about the calls of a run that goes on. */
	const askedByWeb = async (live: IAiAgentLiveRun) => {
		const ask = (r: IWebStepsRequest) => liveStepsForWeb(live, r, async () => undefined, t => t);
		const { total } = await ask({});
		return Promise.all([...[{}, { full: true }, ...Array.from({ length: total }, (_, i) => ({ step: i + 1 }))].map(r => ask(r)), graphOfWeb(live)]);
	};

	/** UI-236: the graph, and every task with everything open that can be opened. */
	const graphOfWeb = async (live: IAiAgentLiveRun) => {
		const ask = (r: IWebGraphRequest) => liveGraphForWeb(live, r, async () => undefined, t => t);
		const names = (p: WebPart): string[] => typeof p === 'string' ? [] : [...(p.k !== undefined ? [p.k] : []), ...(p.n ?? []).flatMap(names)];
		const all = [await ask({})];
		for (const { id } of all[0].graph?.boxes ?? []) {
			for (let open: string[] = [], more = true; more;) {
				const got = await ask({ task: id, open });
				all.push(got);
				const now = [...new Set([...open, ...got.task?.parts.flatMap(names) ?? []])];
				more = now.length > open.length;
				open = now;
			}
		}
		return all;
	};

	test('UI-235: the website is told that a run gets ready, before there is a job', async () => {
		const live: Partial<IAiAgentLiveRun> = { startedAt: Date.now() - 20_000, trace: [] };
		const ask = (r: IWebStepsRequest) => liveStepsForWeb(live as IAiAgentLiveRun, r, async () => undefined, t => t);
		const [now, rows, full] = [await ask({ now: true }), await ask({}), await ask({ full: true })];
		assert.deepStrictEqual([now.now?.map(n => n.text), Math.floor(now.now![0].ms! / 1000), rows.now?.length, full.now], [['Getting ready'], 20, 1, undefined]);
	});

	test('UI-225: a protected file on the website while its call waits, right after it ended, and later: never its path; other calls are said as they are', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		const seen: { when: string; text: string }[] = [];
		const look = async (when: string) => { seen.push({ when, text: JSON.stringify(await askedByWeb(b.now())) }); };
		b.during = async (_tool, args) => look(`during ${args.path ?? args.command}`);
		const listen = async () => {
			store.add(b.now().job!.onDidAdd(ev => {
				if (ev.e === 'action' && ev.state !== 'running') {
					// (in the same moment: before anybody else hears that it ended)
					const live = b.now();
					const snapshot = askedByWeb(live).then(all => { seen.push({ when: `ended ${ev.no}`, text: JSON.stringify(all) }); });
					pending.push(snapshot);
				}
			}));
		};
		const pending: Promise<void>[] = [];
		await b.run({
			goal: 'Look around.', protection, files: { '.env': 'A=1', 'Vault/plan.txt': 'We buy the company Zebrafish in May', 'Vault/salary.txt': '4711', 'a.txt': 'green' },
			work: {
				T1: [async () => { await listen(); return act(['anyagent_read_file', { path: '/p/a.txt' }]); },
				// (the name of the file alone says nothing about the folder)
				() => act(['anyagent_run_command', { command: 'has salary.txt 4711', cwd: '/p/Vault' }]),
				() => act(['anyagent_read_file', { path: '/p/.env' }]),
				() => act(['anyagent_read_file', { path: 'Vault/plan.txt' }]),
				() => act(['anyagent_run_command', { command: 'cd /p/Vault && has plan.txt May', cwd: '/p/Vault' }]),
				async () => { await look('later'); return say('I looked around.'); }]
			}
		});
		await Promise.all(pending);
		assert.ok(seen.length >= 11, seen.map(x => x.when).join(', '));
		assert.deepStrictEqual(seen.filter(x => /\.env|Vault|plan\.txt|salary|Zebrafish/.test(x.text)).map(x => x.when), []);
		const later = seen.filter(x => x.text.includes('"no":2'));
		assert.deepStrictEqual([later.length, later.filter(x => !x.text.includes('Read file /p/a.txt')).map(x => x.when)], [9, []]);
		// (that something runs, and which tool, is said)
		assert.ok(seen.find(x => x.when === 'during /p/.env')!.text.includes('"state":"running"'));
	});

	test('UI-225: the same for a run without a job: its open calls are looked at, all paths are masked', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		const step = (no: number, state: 'running' | 'ok', tool: string, target: string) => ({ k: 'step', item: 1, tool, state, step: no, no, why: `I need ${target}`, act: `${tool} ${target}`, target });
		const live = {
			key: 'x', trace: [], notices: [], protection, openCalls: new Map([['1', { tool: 'anyagent_run_command', args: { command: 'cat salary.txt', cwd: '/p/Vault' } }]]),
			intent: { v: 1, items: [{ n: 1, text: 'Look', state: 'doing' }], order: [1], entries: [step(1, 'ok', 'anyagent_read_file', '/p/a.txt'), step(2, 'ok', 'anyagent_read_file', '/p/.env'), step(3, 'running', 'anyagent_run_command', 'cat salary.txt')] }
		} as unknown as IAiAgentLiveRun;
		const text = JSON.stringify(await askedByWeb(live));
		assert.deepStrictEqual([/\.env|salary/.exec(text)?.[0], text.includes('/p/a.txt'), text.includes('"state":"running"')], [undefined, true, true]);
	});

	test('protected locations: the later tasks, the tests and the Writer of the same run read the whole result; every record has it masked', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		let saved = '';
		const secret = 'We buy the company Zebrafish in May for a very high price';
		const r = await b.run({
			goal: 'What is planned? Write it to b.txt too.', protection, files: { 'Vault/plan.txt': secret },
			roles: {
				planner: () => plan({ title: 'Read the plan', done_when: ['it says what is planned'], output: 'answer', gives: ['what is planned'] }, { title: 'Write b.txt', done_when: ['b.txt says it'], changes: ['b.txt'], needs: [{ task: 'T1', what: 'what is planned', if: '' }] }),
				cases: () => cases(['b.txt says it', 'has b.txt company']), writer: () => say(`${secret}.`)
			},
			work: { T1: [act(read('Vault/plan.txt')), say(`${secret}.`)], T2: [act(write('b.txt', secret)), async () => { saved = JSON.stringify(await b.saved!()); return say('b.txt says it.'); }] }
		});
		assert.deepStrictEqual([endOf(r).done, r.output, await b.text('b.txt')], ['2 of 2', `[${PROTECTED_NOT_RECORDED}].`, secret]);
		assert.ok(readBy(b, 'T2').includes(secret), readBy(b, 'T2'));
		assert.ok(b.transport.roleRequests.find(x => x.role === 'writer')!.read.includes(secret));
		const kept = { record: JSON.stringify({ ...r, output: undefined }), saved, log: await b.logText() };
		assert.deepStrictEqual([Object.entries(kept).filter(([, text]) => /Zebrafish|plan\.txt/.test(text)).map(([where]) => where), saved.length > 0], [[], true]);
	});

	test('protected locations: what a test prints is whole for the Executor and the Judge of the same run, so another failure is another one; every record has it masked', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		const secret = 'We buy the company Zebrafish in May for a very high price';
		const other = 'and the company Quokka in June for a very low price too';
		const judged: string[] = [];
		const r = await b.run({
			goal: 'Write to b.txt that the plan is ready.', protection, files: { 'Vault/plan.txt': `${secret}\n${other}` },
			roles: {
				planner: () => plan({ title: 'Write b.txt', done_when: ['b.txt says ready'], changes: ['b.txt'] }), cases: () => cases(['b.txt says ready', 'has b.txt ready']),
				judge: user => judged.push(user) === 1 ? decide('retry', { next: 'Write the right word' }) : decide('replan', { next: 'Leave the plan alone, only one word is needed' })
			},
			work: { T1: [act(read('Vault/plan.txt')), act(write('b.txt', secret)), say('It is there.'), act(write('b.txt', other)), say('It is there now.'), act(write('b.txt', 'ready')), say('It is ready.')] }
		});
		assert.deepStrictEqual([r.stopReason, judged.length, judged[0].includes(secret), judged[1].includes(other), judged.some(j => j.includes('Exactly the same failure'))], ['done', 2, true, true, false], r.error);
		assert.match(readBy(b, 'T1', 3), /b\.txt says: We buy the company Zebrafish in May/, 'what the test printed goes back to the Executor');
		const kept = { record: JSON.stringify(r), log: await b.logText() };
		assert.deepStrictEqual(Object.entries(kept).filter(([, text]) => /Zebrafish|Quokka/.test(text)).map(([where]) => where), []);
	});

	test('protected locations: a reply that could not be used is kept in the log, without what came from there', async () => {
		const b = bench();
		const { permissions, records: protection } = protectedOf(b);
		await permissions.addEntry('/p/Vault');
		const secret = 'We buy the company Zebrafish in May for a very high price';
		const other = 'and the company Quokka in June for a very low price too';
		const quoted = `${secret}\n${other}\n`.repeat(150);
		let judged = 0;
		const r = await b.run({
			goal: 'Write to b.txt that the plan is ready.', protection, files: { 'Vault/plan.txt': `${secret}\n${other}` },
			roles: {
				planner: () => plan({ title: 'Write b.txt', done_when: ['b.txt says ready'], changes: ['b.txt'] }), cases: () => cases(['b.txt says ready', 'has b.txt ready']),
				// (so long that it is cut, wherever that is in the middle of what it quotes)
				judge: () => {
					judged++;
					return decide('perhaps', { why: `The file says:\n${quoted}and that was not asked for.` });
				}
			},
			work: { T1: [act(read('Vault/plan.txt')), act(write('b.txt', secret)), say('It is there.'), act(write('b.txt', 'ready')), say('It is ready.')] }
		});
		const said = b.now().job!.events.flatMap(e => e.e === 'use' && e.role === 'judge' && e.said ? [e.said] : []);
		assert.deepStrictEqual([r.stopReason, judged, said.length], ['done', 3, 1], r.error);
		assert.ok(said[0].length > 100 && said[0].includes('The file says:') && said[0].includes('and that was not asked for.'), said[0]);
		assert.ok((await b.logText()).includes('and that was not asked for.'), 'the log has the reply');
		const kept = { event: said[0], record: JSON.stringify(r), log: await b.logText() };
		assert.deepStrictEqual(Object.entries(kept).filter(([, text]) => /We buy|Zebra|very high|Quok|low price/.test(text)).map(([where]) => where), []);
		assert.ok(said[0].includes(PROTECTED_NOT_RECORDED.replace(/\.$/, '')) || said[0].includes(PROTECTED_IN_TEXT), said[0]);
	});

	test('protected locations: after Continue what another task had read is not there: the next task is told that it can read it again, and the user that the answer was written without it', async () => {
		const b = bench();
		const storage = store.add(new TestStorageService());
		const first = protectedOf(b, storage);
		await first.permissions.addEntry('/p/Vault');
		const secret = 'We buy the company Zebrafish in May for a very high price';
		let saved: IAiAgentProgress | undefined;
		const goal = 'What is planned? Write it to b.txt too.';
		const roles: IWorld['roles'] = {
			planner: () => plan({ title: 'Read the plan', done_when: ['it says what is planned'], output: 'answer', gives: ['what is planned'] }, { title: 'Write b.txt', done_when: ['b.txt says it'], changes: ['b.txt'], needs: [{ task: 'T1', what: 'what is planned', if: '' }] }),
			cases: () => cases(['b.txt says it', 'has b.txt company']), writer: () => say('It is in b.txt.')
		};
		await b.run({ goal, protection: first.records, files: { 'Vault/plan.txt': secret }, roles, work: { T1: [act(read('Vault/plan.txt')), say(`${secret}.`)], T2: [async () => { saved = (await b.saved!()).progress; b.stop.cancel(); return say(''); }] } });
		const r = await b.run({ goal, protection: protectedOf(b, storage).records, resume: saved, roles, work: { T2: [act(read('Vault/plan.txt')), act(write('b.txt', secret)), say('b.txt says it.')] } });
		assert.strictEqual(r.stopReason, 'done', r.error);
		assert.ok(readBy(b, 'T2').includes(PROTECTED_ON_CONTINUE), readBy(b, 'T2'));
		const written = b.transport.roleRequests.find(x => x.role === 'writer')!.read;
		assert.deepStrictEqual([written.includes(secret), written.includes('Do not guess it')], [false, true], written);
		assert.ok(r.notices.includes('The answer was written without what "Read the plan" read in protected locations: it is not saved for Continue. A new run reads it again.'), r.notices.join('\n'));
	});

	test('protected locations: after Continue the Executor may read again what was not saved, and no record names it', async () => {
		const b = bench();
		const storage = store.add(new TestStorageService());
		const first = protectedOf(b, storage);
		await first.permissions.addEntry('/p/Vault');
		let saved: IAiAgentProgress | undefined;
		await b.run({
			goal: 'What is planned?', protection: first.records, files: { 'Vault/plan.txt': 'We buy the company Zebrafish in May' },
			work: { T1: [act(read('Vault/plan.txt')), async () => { saved = (await b.saved!()).progress; b.stop.cancel(); return say(''); }] }
		});
		// (the locations themselves are kept elsewhere, and cannot be read after the restart)
		const r = await b.run({ goal: 'What is planned?', protection: protectedOf(b, storage).records, resume: saved, work: { T1: [act(read('Vault/plan.txt')), say('It is planned for May.')] } });
		assert.ok(readBy(b, 'T1').includes(PROTECTED_ON_CONTINUE), readBy(b, 'T1'));
		const steps = r.intent!.entries.flatMap(e => e.k === 'step' ? [[e.no, e.tool, e.act, e.got]] : []);
		assert.deepStrictEqual([steps.at(-1), /plan\.txt|Zebrafish/.test(JSON.stringify([r, saved]) + await b.logText())], [[2, 'anyagent_read_file', PROTECTED_NOT_RECORDED, PROTECTED_NOT_RECORDED], false]);
	});

	test('the project is not in the first folder of the card: the tests run where its files are, and say so themselves', async () => {
		const b = bench();
		const r = await b.run({
			folders: ['/ws', '/p'], files: { 'src/a.txt': 'green', '/ws/notes.txt': 'mine' },
			roles: {
				planner: () => plan({ title: 'Make it red', done_when: ['src/a.txt says red', 'README names it'], changes: ['src/a.txt'] }),
				cases: () => jsonReply({
					cases: [{ covers: 'src/a.txt says red', what: 'red', kind: 'new', how: 'command', command: 'has src/a.txt red' }, { covers: 'README names it', what: 'red', kind: 'new', how: 'file', file: 'README.md', contains: 'red' }]
				})
			},
			work: { T1: [act(read('/p/src/a.txt')), act(write('/p/src/a.txt', 'red')), act(write('/p/README.md', 'It is red.')), say('It is red.')] }
		});
		assert.deepStrictEqual([endOf(r).stopReason, b.commands.filter(c => c.includes('has '))], ['done', Array(2).fill('cd /p && has src/a.txt red')]);
		const asked = b.transport.roleRequests.find(x => x.role === 'cases')!.read;
		assert.match(asked, /Commands run in \/p with /);
		assert.match(asked, /=== FILE src\/a\.txt \(as it is now\) ===\s+green/, 'its files, named from that folder');
		assert.strictEqual(asked.split('=== FILE').length, 2, asked);
	});

	test('an attempt that is put back, and what a test command changed, are gone from the files and from the list of changes', async () => {
		const b = bench();
		const r = await b.run({
			files: { ...green, 'c.txt': 'as it was' },
			roles: { ...RED, cases: () => cases(['a.txt says red', 'has a.txt red'], ['a.txt says red', 'put c.txt changed']), judge: () => decide('retry', { keep: false }) },
			work: { T1: [act(write('a.txt', 'blue'), write('b.txt', 'new'), ['anyagent_run_command', { command: 'put d.txt made' }]), say('It is red.'), act(write('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([endOf(r).done, await b.text('a.txt'), await b.text('b.txt'), await b.text('c.txt'), await b.text('d.txt')], ['1 of 1', 'red', undefined, 'as it was', undefined]);
		assert.deepStrictEqual(names(r), ['command put d.txt made ', 'file_changed a.txt -green +red']);
	});

	/** The first round of a job of two tasks, as a crash while the second one is worked on leaves it. */
	const crashed = async (b: CardBench) => {
		let left: { readonly progress: IAiAgentProgress; readonly log: string } | undefined;
		const first = await b.run(three({
			config: { agentConcurrentTasks: 1 }, work: {
				T1: [act(edit('a.txt', 'one', 'red')), say('One is red.')],
				T2: [act(read('a.txt')), async () => { left = { progress: (await b.saved!()).progress, log: await b.logText() }; b.stop.cancel(); return say(''); }]
			}
		}));
		await b.put(b.logPath, left!.log);
		return { first, progress: left!.progress };
	};

	test('Continue after a crash: the same job goes on, a finished task is not done again', async () => {
		const b = bench();
		const { first, progress } = await crashed(b);
		assert.deepStrictEqual([first.stopReason, progress.job, Object.keys(progress.tasks!)], ['cancelled', { id: first.job!.id, log: first.job!.log }, ['T2']]);
		const r = await b.run(three({ resume: progress, files: {}, work: { T2: [act(edit('a.txt', 'two', 'blue')), say('Two is blue.')], T3: [say('Red and blue.')] } }));
		assert.deepStrictEqual([endOf(r), r.job!.id, await b.text('a.txt'), rolesOf(b).includes('planner'), r.round], [{ stopReason: 'done', done: '3 of 3', continues: false }, first.job!.id, 'red blue', false, 2]);
		assert.match(JSON.stringify(b.transport.requests[0].body.messages), /anyagent_read_file/, 'what T2 had done before');
		// (the first round as it was saved, and this one)
		assert.deepStrictEqual([r.allRounds!.steps, r.allRounds!.input], [progress.totals.steps + r.steps, progress.totals.input + r.usage.input]);
		assert.deepStrictEqual([progress.totals.steps, r.steps], [4, 3]);
	});

	test('the answer to a question reaches the task that waits for it, and the work goes on in the same job', async () => {
		const b = bench();
		const asked = await b.run({ files: green, roles: { ...RED, judge: () => decide('block', { question: 'Which red?' }) }, work: { T1: [act(['report_blocked', { kind: 'user', why: 'There are two reds.', need: 'which one' }])] } });
		assert.strictEqual(asked.whatWasDone, '1. No tool was used.', 'to ask is nothing it did');
		// as the view of the job does it: when Continue has read the job back
		const listener = store.add(aiAgentLiveRuns.onDidChange(() => {
			const job = b.now().result ? undefined : b.now().job;
			if (job) {
				listener.dispose();
				job.add({ e: 'reply', id: job.job.questions[0].id, reply: 'The dark one' });
			}
		}));
		const r = await b.run({ resume: asked.progress, roles: RED, work: { T1: [act(write('a.txt', 'dark red')), say('It is dark red.')] } });
		assert.deepStrictEqual([endOf(r), r.job!.id === asked.job!.id, rolesOf(b), b.now().job!.job.questions.map(q => q.answer)], [{ stopReason: 'done', done: '1 of 1', continues: false }, true, 'cases check', ['The dark one']]);
		assert.match(JSON.stringify(b.transport.requests[0].body.messages), /The dark one/);
	});

	test('Stop while another window works with the restore points ends the run at once; the next Continue has the points and the job (AI-11)', async () => {
		const b = bench();
		const half = await b.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const other = new DeferredPromise<void>();
		const waiting = b.run({ resume: half.progress, otherWindow: other.p, roles: RED, work: {} });
		await timeout(5);
		b.stop.cancel();
		const stopped = await raceTimeout(waiting, 2_000);
		await other.complete();
		assert.ok(stopped, 'Stop did nothing');
		assert.deepStrictEqual([endOf(stopped).stopReason, b.transport.requests.length, stopped.job!.id === half.job!.id], ['cancelled', 0, true]);
		assert.ok(half.progress!.restorePoints);
		assert.strictEqual(stopped.progress!.restorePoints, half.progress!.restorePoints);

		const goOn = await b.run({ resume: stopped.progress, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([endOf(goOn).done, goOn.job!.id === half.job!.id, goOn.progress?.restorePoints ?? half.progress!.restorePoints], ['1 of 1', true, half.progress!.restorePoints]);
	});

	test('Continue after a limit goes on in the task; with another goal, other rules, or without the job, a new one begins that knows what was done', async () => {
		const b = bench();
		const stopped = await b.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const goOn = await b.run({ resume: stopped.progress, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([endOf(goOn).done, goOn.job!.id === stopped.job!.id, names(goOn)], ['1 of 1', true, ['file_changed a.txt -green +red']]);

		const other = bench();
		const half = await other.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const blue = await other.run({ goal: 'Make it blue.', resume: half.progress, work: { T1: [act(write('a.txt', 'blue')), say('It is blue.')] } });
		const ruled = bench();
		const first = await ruled.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, instructions: 'Change one file only.', work: { T1: [act(write('b.txt', 'a note'))] } });
		const sameRules = await ruled.run({ resume: first.progress, roles: RED, config: { agentMaxSteps: 1 }, instructions: 'Change one file only.', work: { T1: [act(write('b.txt', 'a longer note'))] } });
		const newRules = await ruled.run({ resume: sameRules.progress, roles: RED, instructions: 'Say what you did.', work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([sameRules, newRules].map(x => x.job!.id === first.job!.id), [true, false]);
		// why a new plan was made is said; that it goes on is not
		const NEW = /are not the same as in the run before, so Continue made a new plan/;
		assert.deepStrictEqual([goOn, sameRules, newRules, blue].map(x => x.notices.filter(n => NEW.test(n)).length), [0, 0, 1, 1]);
		const old = bench();
		const before = await old.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const { job: _job, tasks: _tasks, ...older } = before.progress!;
		const again = await old.run({ resume: older, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([[blue, half], [again, before]].map(([now, was]) => [endOf(now).done, now.job!.id === was.job!.id]), [['1 of 1', false], ['1 of 1', false]]);
		for (const x of [other, old]) {
			assert.match(x.transport.roleRequests[0].read, /b\.txt/, 'the Planner knows it');
			assert.match(JSON.stringify(x.transport.requests[0].body.messages), /b\.txt/, 'and the Executor');
		}
	});

	test('the Rules of the card are in the log of the run as the user wrote them: masked, without the instruction files, and none when there are none', async () => {
		const key = `ghp_${'a1B2'.repeat(9)}`;
		const rulesOf = async (instructions: string) => {
			const b = bench();
			const r = await b.run({ instructions, instructionFiles: 'AGENTS.md: be short', files: green, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
			return { saved: (await savedJobOfRun(b.files, URI.file(b.ticket), r.job))!.job.ownRules ?? '', log: await b.logText() };
		};
		const long = 'No new packages. '.repeat(300);
		const some = await rulesOf(`One.\n\n   Two.\n${long}\nThe key is ${key}`);
		assert.ok(some.saved.startsWith(`One.\n\n   Two.\n${long}\nThe key is `), some.saved);
		assert.ok(!some.log.includes(key) && !some.saved.includes(key) && !some.saved.includes('AGENTS.md'), some.saved);
		assert.strictEqual((await rulesOf('  ')).saved, '');
	});

	test('Continue goes on in the same job when the log has the goal cut and masked, and when an instruction file changed meanwhile; without the log it says that a new plan is made', async () => {
		const goal = `Make it red. ${'The colour matters. '.repeat(3000)} The key is ghp_${'a1B2'.repeat(9)}`;
		const b = bench();
		const stopped = await b.run({ goal, files: green, roles: RED, instructionFiles: 'AGENTS.md: be short', config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const goOn = await b.run({ goal, resume: stopped.progress, roles: RED, instructionFiles: 'AGENTS.md: be short, and write the changelog', work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([endOf(goOn).done, goOn.job!.id === stopped.job!.id, goOn.notices.filter(n => /new plan/.test(n))], ['1 of 1', true, []]);
		const gone = bench();
		const half = await gone.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const again = await gone.run({ resume: { ...half.progress!, job: { ...half.progress!.job!, log: 'gone' } }, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([endOf(again).done, again.notices.filter(n => /^The log of the run before could not be read, so Continue made a new plan/.test(n)).length], ['1 of 1', 1]);
	});

	// ----- AI-66: One AI (Beta) -----

	const ONE: IAiAgentConfig = { agentEffort: 'one' };
	const listRed: IFakeLlmOptions['roles'] = { list: () => act(['list_points', { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] }]) };
	const tried = (o: Args): ScriptedReply => jsonReply(o);
	/** AI-85: it tries it itself, and names what came out. */
	const seesRed: NonNullable<IFakeLlmOptions['roles']>['look'] = (_read, n) => n ? tried({ right: [{ case: '1.1', seen: 'a.txt says: red', call: 1, quote: 'exit_code: 0' }] }) : act(['try_command', { command: 'has a.txt red' }]);
	const isWrong = (proof: string) => tried({ wrong: [{ case: '1.1', what: 'It is blue', seen: 'a.txt says: blue', proof }] });

	test('AI-66: one AI does all of it in one conversation, somebody else tries it once, and what is wrong goes back once', async () => {
		const b = bench();
		const r = await b.run({
			files: { 'a.txt': 'green' }, config: ONE, roles: { ...listRed, look: () => isWrong('has a.txt red') },
			work: { T1: [act(write('a.txt', 'blue')), say('It is red now.'), act(write('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([r.output, endOf(r), rolesOf(b), await b.text('a.txt')], ['It is red.', { stopReason: 'done', done: '1 of 1', continues: false }, 'list look recount', 'red']);
		assert.match(readBy(b, 'T1', 2), /Somebody else tried your work[^]*It is blue[^]*has a\.txt red/);
		assert.deepStrictEqual(b.commands.slice(1).filter(c => !c.startsWith('git rev-parse ')), ['has a.txt red', 'has a.txt red', 'has a.txt red'], 'the proof, before the repair, on the files from before the work, and after the repair');
		assert.deepStrictEqual(names(r), ['file_changed a.txt -green +red']);
		assert.deepStrictEqual(r.intent!.items.map(x => [x.state, x.made?.changes]), [['done', ['a.txt']]]);
		// (each of the three roles reports 110 tokens, as every turn of the AI)
		assert.strictEqual(r.usage.total, 770);
		const events = await b.eventsOf(r);
		assert.deepStrictEqual(events.saved, events.live);
		const tools = b.transport.roleRequests.flatMap(x => ((x.req.body.tools ?? []) as { function: { name: string } }[]).map(t => t.function.name));
		assert.deepStrictEqual(tools.filter(t => /write_|edit_|delete_|anyagent_run_/.test(t)), [], 'whoever only looks has no tool that changes something');
		assert.doesNotMatch(r.whatWasDone ?? '', /list_points|try_command/);
	});

	test('AI-66: still wrong after the repair is not done, and Continue goes on the same way, also in another mode', async () => {
		const b = bench();
		const first = await b.run({
			files: { 'a.txt': 'green' }, config: ONE, roles: { ...listRed, look: () => isWrong('has a.txt red') },
			work: { T1: [act(write('a.txt', 'blue')), say('It is red now.'), act(write('a.txt', 'dark blue')), say('It is red.')] }
		});
		assert.deepStrictEqual([first.stopReason, !!first.progress?.job], ['no_progress', true]);
		assert.match(String(first.output), /^Failed\. What you asked for does not work\.\n\nDoes not work:\n- Make it red\n {2}- a\.txt says red: It is blue\n\nWhat the AI said last \(the check did not confirm it\):\nIt is red\./);
		// (the plain part first, and the original error as it was)
		assert.match(String(first.error), /^Failed\. What you asked for does not work\.\n\nDoes not work:\n[^]*\n\nWhat to do next: press Continue, and the AI goes on with what is listed here\.[^\n]*\n\nOriginal error: Not finished: "Make it red" is not met: a\.txt says red/);
		const again = await b.run({ resume: first.progress, config: { agentEffort: 'thorough' }, roles: { ...listRed, look: seesRed }, work: { T1: [act(write('a.txt', 'red')), say('Now it is red.')] } });
		assert.deepStrictEqual([again.output, endOf(again), again.job!.id === first.job!.id, rolesOf(b)], ['Now it is red.', { stopReason: 'done', done: '1 of 1', continues: false }, true, 'look look compare']);
		assert.match(JSON.stringify(b.transport.requests[0].body.messages), /You began this work in an earlier run[^]*is not met/);
	});

	test('AI-66: "Always allow" in the middle of the run: the look at the end tries the work; without it, it only reads', async () => {
		const ends = async (pressed: boolean) => {
			let may = false;
			const b = bench();
			await b.run({
				files: { 'a.txt': 'green' }, config: ONE, mayRunCommands: () => may,
				roles: { ...listRed, look: seesRed },
				work: { T1: [() => { may = pressed; return act(write('a.txt', 'red')); }, say('It is red now.')] }
			});
			const tools = b.transport.roleRequests.filter(x => x.role === 'look').map(x => ((x.req.body.tools ?? []) as { function: { name: string } }[]).some(t => t.function.name === 'try_command'));
			return [tools, b.commands.filter(c => c === 'has a.txt red').length];
		};
		assert.deepStrictEqual([await ends(true), await ends(false)], [[[true, true], 1], [[false, false], 0]]);
	});

	test('"Always allow" in the middle of a run in tasks: the tests of the next task run', async () => {
		let may = false;
		const b = bench();
		const r = await b.run({
			files: { 'a.txt': 'green', 'b.txt': 'green' }, mayRunCommands: () => may,
			roles: {
				planner: () => plan({ title: 'Make a red', done_when: ['a.txt says red'] }, { title: 'Make b red', done_when: ['b.txt says red'], needs: ['T1'] }),
				cases: read => may ? cases(['b.txt says red', 'has b.txt red']) : jsonReply({ cases: [{ covers: 'a.txt says red', what: 'a.txt says red', kind: 'new', how: 'read' }] })
			},
			work: { T1: [act(write('a.txt', 'red')), () => { may = true; return say('a.txt is red.'); }], T2: [act(write('b.txt', 'red')), say('b.txt is red.')] }
		});
		assert.deepStrictEqual([r.stopReason, b.commands.includes('has a.txt red'), b.commands.filter(c => c === 'has b.txt red').length > 0], ['done', false, true]);
	});

	test('AI-66: a job that began in tasks goes on in tasks', async () => {
		const b = bench();
		const stopped = await b.run({ files: green, roles: RED, config: { agentMaxSteps: 1 }, work: { T1: [act(write('b.txt', 'a note'))] } });
		const r = await b.run({ resume: stopped.progress, config: ONE, roles: RED, work: { T1: [act(write('a.txt', 'red')), say('It is red.')] } });
		assert.deepStrictEqual([endOf(r).done, r.job!.id === stopped.job!.id, rolesOf(b).includes('look')], ['1 of 1', true, false]);
	});

	test('AI-66: a question, a JSON answer, the step limit and a goal that cannot be reached', async () => {
		const readsGreen: NonNullable<IFakeLlmOptions['roles']>['look'] = (_read, n) => n ? tried({ right: [{ case: '1.1', seen: 'It is there', call: 1, quote: 'green' }] }) : act(read('a.txt'));
		const asks = bench();
		const q = await asks.run({ goal: 'Which color is in a.txt?', config: ONE, files: green, roles: { look: readsGreen }, work: { T1: [act(read('a.txt')), say('It is green.')] } });
		assert.deepStrictEqual([q.output, endOf(q), rolesOf(asks)], ['It is green.', { stopReason: 'done', done: '1 of 1', continues: false }, 'list look look compare']);

		const json: IAiAgentConfig = { ...ONE, agentAnswerFormat: 'json', agentAnswerSchema: '{"type":"object","required":["color"],"properties":{"color":{"type":"string"}}}' };
		const formed = bench();
		const f = await formed.run({ goal: 'Which color is in a.txt?', config: json, files: green, roles: { look: readsGreen }, work: { T1: [act(['submit_final_answer', { answer: { colour: 'green' } }]), act(['submit_final_answer', { answer: { color: 'green' } }])] } });
		assert.deepStrictEqual([f.output, endOf(f)], [{ color: 'green' }, { stopReason: 'done', done: '1 of 1', continues: false }]);

		const limited = bench();
		const l = await limited.run({ files: green, config: { ...ONE, agentMaxSteps: 1 }, work: { T1: [act(write('a.txt', 'red'))] } });
		assert.deepStrictEqual([l.stopReason, endOf(l).done, !!l.progress?.job, await limited.text('a.txt')], ['max_steps', '0 of 1', true, 'red']);

		const cannot = bench();
		const c = await cannot.run({ files: green, config: ONE, work: { T1: [act(['report_goal_not_reached', { reason: 'There is no red here.' }])] } });
		assert.deepStrictEqual([c.goalNotReached, rolesOf(cannot)], [true, 'list']);
	});

	test('AI-66: secrets are in nothing that whoever looks reads, and in no record', async () => {
		const TOKEN = 'sk-proj-ABCDEFGHIJKLMNOPQRSTUVWX';
		const b = bench();
		await b.run({
			files: { 'a.txt': `green "x?token=${TOKEN}"` }, config: ONE, roles: { ...listRed, look: () => isWrong('has a.txt red') },
			work: { T1: [act(write('a.txt', `blue ${TOKEN}`)), say(`It is red. ${TOKEN}`), act(write('a.txt', 'red')), say('It is red.')] }
		});
		assert.deepStrictEqual([b.transport.roleRequests.filter(x => x.read.includes(TOKEN)).map(x => x.role), (await b.logText()).includes(TOKEN), JSON.stringify(b.now().job!.events).includes(TOKEN)], [[], false, false]);
	});
});
