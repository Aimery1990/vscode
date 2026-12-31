/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { DeferredPromise, raceCancellation, raceTimeout } from '../../../../../../base/common/async.js';
import { encodeBase64, VSBuffer } from '../../../../../../base/common/buffer.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../../base/common/event.js';
import { Disposable } from '../../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../../base/common/network.js';
import { URI } from '../../../../../../base/common/uri.js';
import { mock } from '../../../../../../base/test/common/mock.js';
import { IConfigurationService } from '../../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IGitExecResult, ILocalGitService, IShellExecRequest } from '../../../../../../platform/git/common/localGitService.js';
import { isInOrAt, mayWrite } from '../../../../../../platform/git/common/writeLimit.js';
import { TestInstantiationService } from '../../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../../accountManagement/common/anyagentIdentity.js';
import { IAgentCredential, IAgentCredentialService } from '../../../../agentsManager/common/agentsManager.js';
import { IToolInvocation, IToolResult, ToolDataSource } from '../../../../chat/common/tools/languageModelToolsService.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../../browser/agentPermissionsService.js';
import { runAiAgentCard } from '../../../browser/aiAgentCardRunner.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from '../../../browser/aiAgentLiveRuns.js';
import { AiAgentRunLogWriter } from '../../../browser/aiAgentRunLogWriter.js';
import { AiRunLimit, ILimitMemory } from '../../../browser/aiRunLimit.js';
import { CodingToolsService } from '../../../browser/codingToolsService.js';
import { savedJobOfRun } from '../../../browser/orchestration/savedJob.js';
import { RunLogProtection } from '../../../browser/runLogProtection.js';
import { effectiveAiAgentConfig, IAiAgentConfig, IAiAgentRunRecord } from '../../../common/aiAgentConfig.js';
import { IAiAgentProgress } from '../../../common/aiAgentProgress.js';
import { IAiAgentRunInProgress } from '../../../common/aiAgentRunInProgress.js';
import { IAiRunLimit } from '../../../common/aiRunLimit.js';
import { ICodingToolContext } from '../../../common/codingTools.js';
import { IPermissionAnswer, IPermissionRequest, requestFolders } from '../../../common/permissionRequest.js';
import { FakeLlmTransport, FakeRole, IRecordedRequest, jsonReply, ScriptedReply } from '../fakeLlmTransport.js';

/*
 * AI-07: AI Agent cards on one computer. The card, the file and command tools and the limit of the run are the real ones;
 * the model is scripted, the files are in memory (/p is a git repository unless a test says otherwise, /work is another
 * folder), and a command line is run by `Computer.shell`, which knows these programs, joined with " && ":
 *   has a.txt red     fails when the file does not say it, and prints what is in the file
 *   put a.txt red     writes the file; outside the limit the system stops it
 *   erase a.txt       deletes it
 *   hold x            waits here when the test asked for it (`Computer.hold`)
 *   draw x.png red    writes a picture (pictureOf), without a limit
 *   shoot red         the same for results/shot.png, which the command does not name
 */

export type Args = Record<string, unknown>;
export type Turn = ScriptedReply | (() => ScriptedReply | Promise<ScriptedReply>);

const USE = { input: 100, output: 10 };
export const say = (text: string): ScriptedReply => ({ text, usage: USE });
export const act = (...tools: readonly [string, Args][]): ScriptedReply => ({ tools: tools.map(([name, args], i) => ({ name, args, id: `call_${i}` })), usage: USE });
export const write = (path: string, content: string): [string, Args] => ['anyagent_write_file', { path, content }];
export const read = (path: string): [string, Args] => ['anyagent_read_file', { path }];
/** A file that is there is read before all of it is replaced. */
export const rewrite = (path: string, content: string): [string, Args][] => [read(path), write(path, content)];
export const edit = (path: string, old_text: string, new_text: string): [string, Args] => ['anyagent_edit_file', { path, old_text, new_text }];
export const command = (line: string, more: Args = {}): [string, Args] => ['anyagent_run_command', { command: line, ...more }];

/** The plan of a job, everything usual filled in. */
export const plan = (...tasks: readonly Args[]): ScriptedReply => {
	const all = tasks.map((t, i): Args => ({ id: `T${i + 1}`, for: [`R${i + 1}`], why: 'It was asked for', output: 'change', changes: [`${i}.txt`], gives: [], needs: [], size: 'small', ...t }));
	return jsonReply({ goal: 'The goal', constraints: [], commits: false, unclear: [], tasks: all, requirements: all.map((t, i) => ({ id: `R${i + 1}`, title: t.title, quote: '', done_when: t.done_when })) });
};
export const cases = (...commands: readonly [covers: string, command: string][]): ScriptedReply => jsonReply({ cases: commands.map(([covers, line]) => ({ covers, what: `${covers} (${line})`, kind: 'new', how: 'command', command: line })) });
export const decide = (decision: string, more: Args = {}): ScriptedReply => jsonReply({ causes: ['executor: it says something else'], progress: 'none', decision, why: `Because of the test (${decision})`, evidence: ['C1'], next: `Do it right (${decision})`, wrong_cases: [], expected: [], keep: true, question: '', ...more });

/** Whose turn it is: the first message of a conversation names the task when there are several. */
export const taskOf = (r: IRecordedRequest) => /YOUR TASK \((T[\d.]+)[,:)]/.exec(JSON.stringify(r.body.messages))?.[1] ?? 'T1';

const API_KEY = 'key-of-the-user-1234567890';
const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-max', 'fake-flash'] }];
const credentials = new class extends mock<IAgentCredentialService>() {
	override getCredentials = async () => creds;
	override getDefaultModel = () => ({ providerId: 'custom-openai', modelId: 'fake-max', credentialId: 'c-fake' });
	override getApiKey = async () => API_KEY;
};

/** The bytes of a picture, which no text can hold. */
export const pictureOf = (what: string) => VSBuffer.concat([VSBuffer.wrap(new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0, 0xFF, 0xFE])), VSBuffer.fromString(what)]);

export interface IHeld {
	readonly there: DeferredPromise<void>;
	readonly goOn: DeferredPromise<void>;
}

/** The computer the cards work on: files, git and programs. */
export class Computer extends Disposable {
	/** What the window writes: the user, the file tools. */
	readonly files = this._register(new FileService(new NullLogService()));
	/** The same files as the programs write them: the window hears nothing of it. */
	readonly disk = this._register(new FileService(new NullLogService()));
	readonly inst = this._register(new TestInstantiationService());
	readonly coding: CodingToolsService;
	readonly permissions: AgentPermissionsService;
	/** Every program that was started, with what the system let it change. */
	readonly ran: IShellExecRequest[] = [];
	/** The files of the last commit; undefined: /p is no git repository. */
	commit: Map<string, string> | undefined = new Map();
	/** The bytes of the pictures in it, and the filter git has for them. */
	readonly pictures = new Map<string, VSBuffer>();
	filter = 'unspecified';
	/** The files whose bytes were asked for in the commit. */
	readonly bytesRead: string[] = [];
	/** A program starts: the how many-th. */
	onProgram: ((n: number) => void) | undefined;
	private readonly held = new Map<string, IHeld>();
	private readonly running = new Map<string, CancellationTokenSource>();

	constructor() {
		super();
		const provider = this._register(new InMemoryFileSystemProvider());
		[this.files, this.disk].forEach(f => this._register(f.registerProvider(Schemas.file, provider)));
		const { inst, files } = this;
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, this._register(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, new TestConfigurationService());
		const home = URI.file('/home/u');
		function userHome(options: { preferLocal: true }): URI;
		function userHome(options?: { preferLocal: boolean }): Promise<URI>;
		function userHome(options?: { preferLocal: boolean }): URI | Promise<URI> {
			return options?.preferLocal ? home : Promise.resolve(home);
		}
		inst.stub(IPathService, { userHome });
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: this._register(new Emitter<IAnyAgentIdentityChange>()).event });
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ id: 'w', folders: [] }) });
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') });
		inst.stub(ILocalGitService, {
			execShell: (id, req) => this.shell(id, req),
			exec: async (_id, args) => ({ stderr: '', durationMs: 1, timedOut: false, ...await this.git(args) }),
			createCommandOutputFolder: async () => { await files.createFolder(URI.file('/tmp/anyagent-output-1')); return '/tmp/anyagent-output-1'; },
			cancel: async id => { this.running.get(id)?.cancel(); },
			commandOutput: async () => undefined,
			runningPrograms: async () => []
		});
		this.permissions = this._register(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, this.permissions);
		this.coding = inst.createInstance(CodingToolsService);
	}

	/** The files at the start; in a git repository they are committed. */
	async begin(files: Readonly<Record<string, string | VSBuffer>>): Promise<void> {
		await this.files.createFolder(URI.file('/work/out'));
		await this.files.createFolder(URI.file('/p'));
		if (this.commit) {
			await this.put('/p/.git/HEAD', 'ref: refs/heads/main\n');
		}
		for (const [name, text] of Object.entries(files)) {
			await this.files.writeFile(this.uri(name), typeof text === 'string' ? VSBuffer.fromString(text) : text);
			this.commit?.set(name, text.toString());
			if (typeof text !== 'string') {
				this.pictures.set(name, text);
			}
		}
	}

	private uri(path: string): URI {
		return URI.file(path.startsWith('/') ? path : `/p/${path}`);
	}

	async text(path: string): Promise<string | undefined> {
		return await this.files.exists(this.uri(path)) ? (await this.files.readFile(this.uri(path))).value.toString() : undefined;
	}

	put(path: string, text: string, on = this.files): Promise<unknown> {
		return on.writeFile(this.uri(path), VSBuffer.fromString(text));
	}

	/** The names of the files in /p now. */
	async names(): Promise<string[]> {
		const root = await this.files.resolve(this.uri('/p'), { resolveMetadata: false });
		return (root.children ?? []).filter(c => !c.isDirectory).map(c => c.name).sort();
	}

	/** The next command that comes to "hold <name>" waits there: when it is there, and how it goes on. */
	hold(name: string): IHeld {
		const held: IHeld = { there: new DeferredPromise<void>(), goOn: new DeferredPromise<void>() };
		this.held.set(name, held);
		return held;
	}

	private async git(args: readonly string[]): Promise<Pick<IGitExecResult, 'exitCode' | 'stdout'>> {
		const commit = this.commit;
		if (!commit) {
			return { exitCode: 128, stdout: '' };
		}
		const h = '1'.repeat(40);
		if (args.includes('status')) {
			const lines = [`# branch.oid ${h}`];
			const names = await this.names();
			for (const name of new Set([...commit.keys(), ...names])) {
				const now = await this.text(name);
				if (now !== commit.get(name)) {
					lines.push(commit.has(name) ? `1 .${now === undefined ? 'D' : 'M'} N... 100644 100644 100644 ${h} ${h} ${name}` : `? ${name}`);
				}
			}
			return { exitCode: 0, stdout: [...lines, ''].join('\0') };
		}
		if (args[0] === 'check-attr') {
			const [names, files] = [args.slice(2, args.indexOf('--')), args.slice(args.indexOf('--') + 1)];
			return { exitCode: 0, stdout: [...files.flatMap(f => names.flatMap(n => [f, n, n === 'filter' ? this.filter : 'unspecified'])), ''].join('\0') };
		}
		if (args.includes('ls-tree')) {
			return { exitCode: 0, stdout: args.slice(args.indexOf('--') + 1).filter(f => commit.has(f)).map(f => `100644 blob ${'b'.repeat(40)}\t${f}\0`).join('') };
		}
		if (args.includes('ls-files') || args.includes('diff')) {
			return { exitCode: 0, stdout: '' };
		}
		if (args.includes('config')) {
			return { exitCode: 1, stdout: '' };
		}
		const shown = args[0] === 'cat-file' ? commit.get(args.at(-1)!.split(':').at(-1)!) : '';
		return shown === undefined ? { exitCode: 128, stdout: '' } : { exitCode: 0, stdout: shown };
	}

	private async shell(id: string, req: IShellExecRequest): Promise<IGitExecResult> {
		const [, wanted] = /git cat-file blob '[0-9a-f]+:([^']+)'/.exec(req.script) ?? [];
		if (wanted) {
			this.bytesRead.push(wanted);
			return { exitCode: 0, stdout: encodeBase64(VSBuffer.concat([this.pictures.get(wanted)!, VSBuffer.fromString(':whole')])), stderr: '', durationMs: 1, timedOut: false };
		}
		this.ran.push(req);
		this.onProgram?.(this.ran.length);
		const stop = new CancellationTokenSource();
		this.running.set(id, stop);
		const end = (exitCode: number, more: Partial<IGitExecResult> = {}): IGitExecResult => ({ exitCode, stdout: '', stderr: '', durationMs: 5, timedOut: false, ...more });
		const says: string[] = [];
		try {
			// (without the line that lets bash say where a test failed)
			for (const part of req.script.replace(/^trap .* DEBUG\n/, '').split(' && ')) {
				const [verb, name, ...rest] = part.trim().split(' ');
				const word = rest.join(' ');
				if (verb === 'hold') {
					const held = this.held.get(name);
					if (!held) {
						continue;
					}
					this.held.delete(name);
					void held.there.complete();
					const open = await raceCancellation(raceTimeout(held.goOn.p.then(() => true), req.timeoutMs ?? 1e9), stop.token);
					if (!open) {
						return stop.token.isCancellationRequested ? end(130, { cancelled: true }) : end(124, { timedOut: true, durationMs: req.timeoutMs });
					}
				} else if (verb === 'put' || verb === 'erase') {
					const path = this.uri(name).path;
					const { limit } = req;
					if (limit && !mayWrite(limit.rules, path) && !(limit.places ?? []).some(p => isInOrAt(path, p))) {
						return end(1, { stderr: `${verb}: ${path}: Operation not permitted`, blocked: [{ kind: 'write', path, program: verb }] });
					}
					await (verb === 'put' ? this.put(name, word, this.disk) : this.disk.del(this.uri(name)));
				} else if (verb === 'draw' || verb === 'shoot') {
					await this.disk.writeFile(this.uri(verb === 'draw' ? name : 'results/shot.png'), pictureOf(verb === 'draw' ? word : name));
				} else if (verb === 'has') {
					const text = await this.text(name);
					if (!text?.includes(word)) {
						return end(1, { stdout: text === undefined ? `there is no ${name}` : `${name} says: ${text}` });
					}
					says.push(`${name} says: ${text}`);
				}
			}
			return end(0, { stdout: [...says, 'ok'].join('\n') });
		} finally {
			this.running.delete(id);
			stop.dispose();
		}
	}
}

export interface ICardWorld {
	readonly goal?: string;
	readonly instructions?: string;
	readonly config?: IAiAgentConfig;
	/** What the Executor of each task says, turn by turn. */
	readonly work: Readonly<Record<string, readonly Turn[]>>;
	readonly roles?: Partial<Record<FakeRole, (read: string, n: number) => ScriptedReply | undefined | Promise<ScriptedReply>>>;
	/** The user's answer to a question; undefined: nobody can be asked. */
	readonly answer?: (r: IPermissionRequest, card: Card) => IPermissionAnswer | Promise<IPermissionAnswer>;
	readonly resume?: IAiAgentProgress;
	/** Without the agent engine: one conversation does everything. */
	readonly oneLoop?: boolean;
	/** The folders it may change (default: /p). */
	readonly folders?: readonly string[];
	/** The tools that are not files or commands. */
	readonly tool?: (invocation: IToolInvocation) => Promise<IToolResult>;
	/** The limit of the AI that started this card. */
	readonly outer?: IAiRunLimit;
	/** The model instead of the scripted Executor. */
	readonly model?: (r: IRecordedRequest) => ScriptedReply | Promise<ScriptedReply>;
	/** Before each call of the model (also of the roles), the first is 1. A reply given here comes instead of the scripted one. */
	readonly onCall?: (n: number) => ScriptedReply | void | Promise<ScriptedReply | void>;
}

/** One card on the computer; its log and saved progress stay for the next round. */
export class Card extends Disposable {
	private static count = 0;
	/** Of the newest run. */
	stop!: CancellationTokenSource;
	readonly asked: IPermissionRequest[] = [];
	readonly answered: string[] = [];
	readonly memory: ILimitMemory = { always: [], denied: [] };
	limit!: AiRunLimit;
	saved: (() => Promise<IAiAgentRunInProgress>) | undefined;
	transport!: FakeLlmTransport;
	private log: AiAgentRunLogWriter | undefined;
	readonly ticket = `/ws/T-${++Card.count}`;
	readonly key = `${this.ticket}#agent`;

	constructor(readonly on: Computer) {
		super();
	}

	now(): IAiAgentLiveRun {
		return aiAgentLiveRuns.get(this.key)!;
	}

	get logPath(): string {
		return `${this.ticket}/.agents/ai_agent_runs/${this.log!.file}.log.jsonl`;
	}

	async logText(): Promise<string> {
		await this.log?.flush();
		return await this.on.text(this.logPath) ?? '';
	}

	/** What the Executor of a task read last in its turn `n`. */
	readBy(task: string, n: number): string {
		const mine = this.transport.requests.filter(r => taskOf(r) === task)[n];
		return String((mine.body.messages as { content: string }[]).at(-1)!.content);
	}

	/** The results of the test cases as the job has them: "C1 pass", "T2.S1/C1 not_run: why". */
	results(): string[] {
		return this.now().job!.events.flatMap(ev => ev.e === 'got' ? [`${ev.on} ${ev.id} ${ev.got}${ev.why ? `: ${ev.why}` : ''}`] : []);
	}

	async run(w: ICardWorld): Promise<IAiAgentRunRecord> {
		const { files, coding } = this.on;
		const { ticket, key } = this;
		this.stop = this._register(new CancellationTokenSource());
		const turns = new Map<string, number>();
		const transport = this.transport = new FakeLlmTransport(r => {
			if (w.model) {
				return w.model(r);
			}
			const task = taskOf(r);
			const n = turns.get(task) ?? 0;
			turns.set(task, n + 1);
			const turn = w.work[task]?.[n];
			if (!turn) {
				throw new Error(`The script of ${task} has no turn ${n + 1}. It read: ${JSON.stringify(r.body.messages).slice(-800)}`);
			}
			return typeof turn === 'function' ? turn() : turn;
		}, { roles: w.roles, words: () => say('I want to see it.'), stepFields: w.oneLoop ? 'fill' : 'as-is' });
		let askLimit: ((request: IPermissionRequest, stopped?: () => boolean) => Promise<IPermissionAnswer>) | undefined;
		const limit = this.limit = new AiRunLimit({
			asker: 'card', key, who: 'AI Agent "Builder"', folders: () => ({ allowed: context.allowedFolders }), memory: this.memory, ...(w.outer ? { outer: w.outer } : {}),
			ask: async (request, stopped) => askLimit ? askLimit(request, stopped) : { answer: 'timeout', waitedSec: 0 },
			persist: async request => { context = { ...context, allowedFolders: [...context.allowedFolders, ...requestFolders(request)] }; }
		}, { home: '/home/u', ignoreCase: true, enforced: true, never: ['/home/u/.anyagent'], realpath: async p => p, suggestFolder: async f => f, protectedHit: async () => undefined, confirm: async () => true });
		let context: ICodingToolContext = {
			allowedFolders: w.folders ?? ['/p'], permissions: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], commandsConsent: true, commandRunId: `run-${key}-${Date.now()}`,
			limit, who: 'this AI Agent', whereToAdd: 'the card'
		};
		const protection = new RunLogProtection();
		const log = this.log = new AiAgentRunLogWriter('agent', async () => URI.file(ticket), !!w.resume, files, new NullLogService(), protection, { write: 0, readable: 0 });
		let calls = 0;
		try {
			return await runAiAgentCard({
				credentials, oneLoop: w.oneLoop,
				transport: {
					request: async (options, token) => {
						const wrong = options.type === 'GET' ? undefined : await w.onCall?.(++calls);
						return wrong ? new FakeLlmTransport([wrong], { plan: 'script' }).request({ ...options, data: '{}' }, token) : transport.request(options, token);
					}
				},
				tools: {
					getTool: id => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, workspace_id: {} } } }),
					invokeTool: async invocation => w.tool ? w.tool(invocation) : { content: [{ kind: 'text', value: '{"status":"success","templates":[]}' }] }
				},
				resolveTicketFolder: async () => undefined,
				coding: {
					get context() { return context; },
					endCommands: () => coding.endCommandRun(context.commandRunId!),
					setLimitAsker: ask => { askLimit = ask; },
					restorePoints: (k, id) => coding.restorePoints(k, id, () => context),
					run: (tool, args, token, ctx) => coding.run(tool, args, ctx ?? context, token)
				},
				...(w.answer ? {
					askPermission: async (r, token) => {
						this.asked.push(r);
						// (as the window does it: the wait ends with the run)
						return await raceCancellation(Promise.resolve(w.answer!(r, this)), token) ?? { answer: 'cancelled' };
					}
				} : {})
			}, {
				config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-max', agentTools: ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'], agentMaxSteps: 0, agentTimeLimitSec: 0, ...w.config }),
				cardLabel: 'Builder', cardKey: key,
				ticket: { id: 'T-1', title: 'T', path: '/T-1', folder: ticket }, workspace: { folder: '/ws', code: 'T' },
				goal: w.goal ?? 'Do it.', instructions: w.instructions ?? '', contextCards: [], chainTicketIds: [], agentFramesOnChain: [],
				token: this.stop.token,
				runLog: { add: raw => log.add(raw), setSecret: k => { protection.secret = k; }, name: () => log.file, flush: () => log.flush() },
				onLogProblem: err => { throw err; },
				onStepDone: make => { this.saved = make; },
				jobOf: async ref => (await savedJobOfRun(files, URI.file(ticket), ref))?.events,
				...(w.resume ? { resume: w.resume } : {})
			});
		} finally {
			await log.end();
		}
	}
}
