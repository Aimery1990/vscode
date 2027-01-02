/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { raceCancellationError, raceTimeout } from '../../../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../../../base/common/cancellation.js';
import { bufferToStream, VSBuffer } from '../../../../../../base/common/buffer.js';
import { runJob } from '../../../browser/orchestration/jobRunner.js';
import { IJobHost, IJobPlace, IJobResult, RunJob } from '../../../browser/orchestration/jobHost.js';
import { AgentLoopEvent, IAgentLoopTool, IAgentToolCall, IAgentToolOutcome } from '../../../common/agentLoop.js';
import { RUN_COMMAND_TOOL } from '../../../common/codingTools.js';
import { JobEvent, JobStore } from '../../../common/orchestration/jobModel.js';
import { LEFT_PROMPT } from '../../../common/orchestration/leftFaults.js';
import { OLDER_PROMPT } from '../../../common/orchestration/olderFaults.js';
import { AGAIN_PROMPT, COMPARE_PROMPT, LIST_POINTS_TOOL, LIST_PROMPT, LOOK_HEAD, ONE_AI_SUMMARY, READ_PROMPT, SECOND_LOOK, STILL_WRONG_PROMPT, TRY_COMMAND_TOOL } from '../../../common/orchestration/oneAiText.js';
import { OWN_RESULTS_PROMPT } from '../../../common/orchestration/ownResults.js';
import { CHOOSE_PROMPT, RECOUNT_PROMPT } from '../../../common/orchestration/recount.js';
import { ACCEPT_PROMPT, CASES_AGAIN_PROMPT, CASES_PROMPT, CHECK_PROMPT, CONDITION_PROMPT, INTAKE_PROMPT, JUDGE_PROMPT, POINTS_CHECK_PROMPT, POINTS_PROMPT, WRITER_PROMPT } from '../../../common/orchestration/rolePrompts.js';
import { openAiChatBody, ScriptedReply } from '../fakeLlmTransport.js';

/*
 * AI-07: a small world for the tests of the engine. The files are in memory, every role of the model answers by a script,
 * and the commands of the test cases really look at the files:
 *   has a.txt red     the file is there and has the word (else it fails and prints what is in the file)
 *   lacks a.txt red   the file does not have the word
 *   none a.txt        there is no such file
 *   spoil a.txt       a bad test: it writes the same text into the file every time
 *   found r/x.json    a test that starts the program: it writes what it found, another text each time
 *   shows r/x a.txt   the same: it writes what the file says
 *   drop a.txt        a bad test: it deletes the file
 *   nonsense ...      a program that is not there
 * Joined with " && ".
 */

type Args = Record<string, unknown>;
interface IPart { readonly text?: string; readonly image_url?: { readonly url: string } }
/** One turn of an Executor: a text, tool calls, or both. */
export interface IWorkTurn { readonly text?: string; readonly tools?: readonly { readonly name: string; readonly args: Args }[] }
/** `read` is the newest message of the conversation, `first` its beginning. */
export type WorkTurn = IWorkTurn | ((read: string, first: string) => IWorkTurn);
/** What a role answers: JSON, a text as it is, tool calls (act), or an error of the server. `n`: the how many-th call of this role. */
type RoleReply = (user: string, n: number) => object | string | Promise<object | string>;

export interface IScript {
	readonly planner?: RoleReply;
	readonly cases?: RoleReply;
	/** The second look at the test cases. */
	readonly again?: RoleReply;
	readonly check?: RoleReply;
	readonly judge?: RoleReply;
	readonly condition?: RoleReply;
	readonly accept?: RoleReply;
	/** Which numbered points of a document were asked for, and the finished work read against some of them. */
	readonly scope?: RoleReply;
	readonly points?: RoleReply;
	readonly writer?: RoleReply;
	/** AI-66: who writes down what was asked for, who looks at the finished work, who compares the two, and who says whether it is still wrong after the repair. */
	readonly list?: RoleReply;
	readonly compare?: RoleReply;
	/** ... and who reads the changes for faults. */
	readonly faults?: RoleReply;
	readonly still?: RoleReply;
	/** AI-114: which faults were there before the work. */
	readonly older?: RoleReply;
	/** CI-320: whether what is still wrong concerns what was asked for. */
	readonly left?: RoleReply;
	/** The notes that take the place of older steps. */
	readonly summary?: RoleReply;
	readonly look?: RoleReply;
	/** AI-85: what the same commands show after the corrections, when another line comes out. */
	readonly seenAgain?: RoleReply;
	/** AI-74: who tries once more what that does not show to be right. */
	readonly lookAgain?: RoleReply;
	/** The verdicts of the look go out as they are written here. Else a try before them gives each a line that shows it. */
	readonly bare?: true;
	/** AI-83: what the last results of the one who did the work show not to be as asked. */
	readonly own?: RoleReply;
	/** AI-125: a case worked out anew from the request, and which of two results it is. */
	readonly recount?: RoleReply;
	readonly choose?: RoleReply;
	/** The turns of the Executor of each task, over all its conversations. */
	readonly work: Readonly<Record<string, readonly WorkTurn[]>>;
}

/** A program that shows a line for each verdict of the look. */
export const PRINTS = 'shown-by-the-program';
/** AI-85: the reply of a look with a line for each verdict that names none. Undefined: there is nothing to add. */
function withLines(said: object | string): { readonly verdict: object; readonly lines: readonly string[] } | undefined {
	type Said = { readonly case?: string; readonly quote?: string; readonly proof?: string };
	const { right, wrong } = said as { right?: Said[]; wrong?: Said[] };
	const lines: string[] = [];
	const add = (all: Said[] | undefined) => all?.map(v => {
		// (a command that shows it is enough)
		if (typeof v !== 'object' || v.quote !== undefined || v.proof !== undefined) {
			return v;
		}
		const quote = `shown for ${v.case}`;
		lines.push(quote);
		return { ...v, quote };
	});
	const verdict = Array.isArray(right) || Array.isArray(wrong) ? { ...said as object, ...(right ? { right: add(right) } : {}), ...(wrong ? { wrong: add(wrong) } : {}) } : undefined;
	return verdict && lines.length ? { verdict, lines } : undefined;
}

export const write = (path: string, content: string) => ({ name: 'write_file', args: { path, content } });
export const read = (path: string) => ({ name: 'read_file', args: { path } });
export const act = (...tools: { readonly name: string; readonly args: Args }[]): IWorkTurn => ({ tools });
export const say = (text: string): IWorkTurn => ({ text });
/** A test case as the Verifier writes it. */
export const proof = (covers: string, command: string, more: Args = {}) => ({ covers, what: `${covers} (${command})`, kind: 'new', how: 'command', command, ...more });

/** The plan of a job: `tasks` in the form of the Planner's reply, with everything that is usual filled in. */
export function planOf(tasks: readonly Args[], more: Args = {}): object {
	const all = tasks.map((t, i) => ({ id: `T${i + 1}`, for: ['R1'], why: 'It is needed', output: 'change', changes: ['unknown'], gives: [], needs: [], size: 'small', ...t }));
	return {
		goal: 'The goal', constraints: [], commits: false, unclear: [], tasks: all,
		requirements: [{ id: 'R1', title: 'What the user wants', quote: '', done_when: all.flatMap(t => (t as Args).done_when as string[]) }], ...more
	};
}

const nameOf = (t: string) => t.includes(SECOND_LOOK) ? 'lookAgain' as const : t.includes(LOOK_HEAD) ? 'look' as const : ({ [LIST_PROMPT]: 'list', [COMPARE_PROMPT]: 'compare', [READ_PROMPT]: 'faults', [STILL_WRONG_PROMPT]: 'still', [OLDER_PROMPT]: 'older', [LEFT_PROMPT]: 'left', [OWN_RESULTS_PROMPT]: 'own', [RECOUNT_PROMPT]: 'recount', [CHOOSE_PROMPT]: 'choose', [AGAIN_PROMPT]: 'seenAgain', [ONE_AI_SUMMARY.prompt]: 'summary', [INTAKE_PROMPT]: 'planner', [CASES_PROMPT]: 'cases', [CASES_AGAIN_PROMPT]: 'again', [CHECK_PROMPT]: 'check', [JUDGE_PROMPT]: 'judge', [CONDITION_PROMPT]: 'condition', [ACCEPT_PROMPT]: 'accept', [WRITER_PROMPT]: 'writer', [POINTS_PROMPT]: 'scope', [POINTS_CHECK_PROMPT]: 'points' }[t] as Exclude<keyof IScript, 'work' | 'bare'> | undefined);
export const tool = (name: string): IAgentLoopTool => ({ name, description: name, inputSchema: { type: 'object', properties: {} } });

/** The numbers of the points a call is for. */
export const pointsOf = (user: string) => [...(/^=== YOUR POINTS.*?$([^]*?)^(?:===|Check them)/m.exec(user)?.[1] ?? '').matchAll(/^\[(\d+)\]/gm)].map(m => Number(m[1]));

const PASS = { results: [], false_claim: '', wrong_language: false };

export class EngineBench {
	readonly files = new Map<string, string>();
	/** What each role (and each task's Executor) read, in the order of the calls. */
	readonly asked: { readonly by: string; readonly text: string }[] = [];
	readonly commands: string[] = [];
	/** AI-114: those that ran on the files from before the work. */
	readonly commandsOnOld: string[] = [];
	/** Every request as a whole. */
	readonly sent: string[] = [];
	/** What somebody else does while a command runs (`n`: the how many-th one). */
	meanwhile: ((command: string, n: number) => void) | undefined;
	/** No command of the Executor is allowed: this is what it reads. */
	refuse: string | undefined;
	readonly store: JobStore;
	/** A command runs on the files from before the work now. */
	onOldFiles = false;
	readonly stop = new CancellationTokenSource();
	readonly events: { readonly event: AgentLoopEvent; readonly place: IJobPlace }[] = [];
	/** The tokens the model reads in every turn. */
	input = 100;
	/** Of it read from the cache of the provider (0: it says nothing of a cache). */
	cached = 0;
	private readonly counts = new Map<string, number>();
	private shownNext: string | undefined;
	/** The files at each restore point. */
	readonly kept: Map<string, string>[] = [];
	/** The calls that run now, and the most that ever ran at once, per kind of thing. */
	readonly most = { requests: 0 };
	private now = 0;

	constructor(files: Readonly<Record<string, string>>, private readonly script: IScript, private readonly over: Partial<IJobHost> = {}, earlier: readonly JobEvent[] = []) {
		Object.entries(files).forEach(([p, t]) => this.files.set(p, t));
		this.store = new JobStore('job1', over.request ?? 'Make it red', earlier);
	}

	dispose(): void {
		this.store.dispose();
		this.stop.dispose();
	}

	/** Writes a file (undefined: deletes it), as the user or a command does. */
	save(path: string, text: string | undefined): void {
		if (text === undefined) {
			this.files.delete(path);
		} else {
			this.files.set(path, text);
		}
	}

	run(flow: RunJob = runJob): Promise<IJobResult> {
		return flow(this.host(), this.store, this.stop.token);
	}

	/** What a role read, all calls together or the n-th. */
	readBy(by: string, n?: number): string {
		const all = this.asked.filter(a => a.by === by).map(a => a.text);
		return n === undefined ? all.join('\n#####\n') : all[n] ?? '(no such call)';
	}

	count(by: string): number {
		return this.counts.get(by) ?? 0;
	}

	/** What happened, one short line per event that matters, in order. */
	story(...kinds: string[]): string[] {
		const on = (id: string) => id;
		return this.store.events.flatMap(e => {
			const line = ((): string | undefined => {
				switch (e.e) {
					case 'task': return `task ${e.id} by ${e.by}: ${e.title}`;
					case 'task_state': return `${e.task} ${e.state}${e.why ? `: ${e.why}` : ''}`;
					case 'plan': return `plan ${e.v} of ${e.task} by ${e.by}`;
					case 'step': return `step ${e.id}${e.revised !== undefined ? ' corrected' : ''}: ${e.expected.join(' / ')}`;
					case 'step_state': return `${e.id} ${e.state}`;
					case 'case': return `case ${on(e.id)} ${e.kind} ${e.how} by ${e.by}${e.late ? ' late' : ''}`;
					case 'case_before': return `before ${e.id} ${e.got}`;
					case 'case_out': return `out ${e.id}`;
					case 'attempt': return `attempt ${e.on}#${e.n} ${e.start}`;
					case 'before': return `kept for ${e.on}#${e.n}`;
					case 'action': return e.state === 'running' ? undefined : `${e.tool} ${e.state}`;
					case 'report': return `report ${e.by}`;
					case 'got': return `got ${e.id} ${e.got}`;
					case 'judge': return `${e.by}: ${e.decision}, ${e.progress}`;
					case 'req_state': return `${e.id} ${e.state}${e.missing ? `: ${e.missing}` : ''}`;
					case 'need': return `need ${e.task} of ${e.on} ${e.state}`;
					case 'question': return `question ${e.id}: ${e.question}`;
					case 'reading': return `${e.points} points of ${e.of} read: ${e.wrong.map((w, i) => `${w} (${e.why[i]})`).join('; ') || 'all right'}`;
					case 'note': return `note: ${e.text}`;
					case 'end': return `end ${e.state}`;
				}
				return undefined;
			})();
			return line === undefined || (kinds.length && !kinds.includes(e.e)) ? [] : [line];
		});
	}

	// ----- the model -----

	private async reply(system: string, messages: readonly { readonly role: string; readonly content: string }[]): Promise<ScriptedReply> {
		const first = messages.find(m => m.role === 'user')!.content;
		const last = messages[messages.length - 1].content;
		const role = nameOf(system);
		const by = role ?? /YOUR TASK \((T[\d.]+)[,:]/.exec(first)?.[1] ?? 'T1';
		const usage = { input: this.input, output: 10, ...(this.cached ? { cached: this.cached } : {}) };
		if (role === 'look' && this.shownNext) {
			// (its try is not a call of the script: it does not count)
			const text = this.shownNext;
			this.shownNext = undefined;
			return { text, usage };
		}
		this.asked.push({ by, text: last });
		const n = this.counts.get(by) ?? 0;
		this.counts.set(by, n + 1);
		if (!role) {
			const turn = this.script.work[by]?.[n];
			const now = typeof turn === 'function' ? turn(last, first) : turn;
			if (!now) {
				throw new Error(`The script of ${by} has no turn ${n + 1}. It read: ${last.slice(0, 600)}`);
			}
			if (typeof (now as { status?: number }).status === 'number') {
				return now as unknown as ScriptedReply;
			}
			return { text: now.text, tools: now.tools?.map((t, i) => ({ ...t, id: `c${n}_${i}` })), usage };
		}
		const said = await this.script[role]?.(last, n) ?? this.usual(role, last);
		if (typeof (said as { status?: number }).status === 'number') {
			return said as ScriptedReply;
		}
		const calls = (said as IWorkTurn).tools;
		const shown = role === 'look' && !calls && !this.script.bare ? withLines(said) : undefined;
		if (shown) {
			this.shownNext = JSON.stringify(shown.verdict);
			return { tools: [{ id: `e${n}`, name: TRY_COMMAND_TOOL, args: { command: `${PRINTS} ${shown.lines.join(' / ')}` } }], usage };
		}
		return calls ? { tools: calls.map((t, i) => ({ ...t, id: `r${n}_${i}` })), usage } : { text: typeof said === 'string' ? said : JSON.stringify(said), usage };
	}

	/** What a role says when the test does not care. */
	private usual(role: string, user: string): object | string {
		switch (role) {
			case 'planner': return planOf([{ title: 'Make it red', done_when: ['a.txt says red'], changes: ['a.txt'] }]);
			case 'cases': return { cases: [proof('a.txt says red', 'has a.txt red')] };
			case 'again': return { cases: [] };
			case 'check': return { ...PASS, results: [...user.matchAll(/^(C\d+): /gm)].map(m => ({ id: m[1], got: 'pass', why: 'It is so', evidence: 'It is there' })) };
			case 'accept': return { requirements: [{ id: 'R1', state: 'met', why: 'All is there', missing: '', untested: '' }], left_out: [] };
			case 'scope': return { points: 'all', why: 'All of it was asked for' };
			case 'points': return { points: pointsOf(user).map(n => ({ n, state: 'right', why: 'It does it' })) };
			case 'writer': return 'Everything is done.';
			case 'still': return { things: [] };
			case 'older': case 'left': return { things: [] };
			case 'compare': return { other: [] };
			case 'own': return { not_as_asked: [] };
			case 'recount': case 'choose': return { cases: [] };
			case 'seenAgain': return { not_shown: [] };
			case 'lookAgain': return { right: [], not_tried: [...user.matchAll(/^ {3}(\d+\.\d+) /gm)].map(m => ({ case: m[1], why: 'nobody says how' })) };
			case 'faults': return { faults: [] };
			case 'list': return act({ name: LIST_POINTS_TOOL, args: { points: [{ from: 'request', point: 'Make it red', cases: ['a.txt says red'] }] } });
			case 'look': return { right: [...user.matchAll(/^ {3}(\d+\.\d+) /gm)].map(m => ({ case: m[1], seen: 'I saw it' })) };
			case 'condition': return { holds: true, why: 'It says so' };
		}
		throw new Error(`Nobody expected a call of the ${role}: ${user.slice(-1500)}`);
	}

	/** The server of the model as the script has it. */
	readonly server: IJobHost['transport'] = {
		request: async (options, token) => {
			this.most.requests = Math.max(this.most.requests, ++this.now);
			// (the others get their turn, as with a real server)
			await new Promise<void>(done => setTimeout(done, 1));
			this.now--;
			const body = JSON.parse(options.data as string) as { messages: { role: string; content: string | IPart[] }[] };
			const [system, ...messages] = body.messages;
			this.sent.push(options.data as string);
			const textOf = (content: string | IPart[] | null) => Array.isArray(content) ? content.map(p => p.text ?? `[picture ${p.image_url?.url}]`).join('\n') : content ?? '';
			const by = nameOf(textOf(system.content));
			const reply = this.reply(by ? textOf(system.content) : '', messages.map(m => ({ role: m.role, content: textOf(m.content) })));
			// (a reply that is on its way when the run is stopped still comes, but nobody waits for one that never does)
			const said = await raceCancellationError(reply, token).catch(async e => await raceTimeout(reply, 1000) ?? Promise.reject(e));
			if (typeof (said as { status?: number }).status === 'number') {
				const { status, error } = said as { status: number; error: string };
				return { res: { statusCode: status, headers: {} }, stream: bufferToStream(VSBuffer.fromString(error)) };
			}
			return { res: { statusCode: 200, headers: {} }, stream: bufferToStream(VSBuffer.fromString(openAiChatBody(said as Exclude<ScriptedReply, { status: number }>))) };
		}
	};

	// ----- the files and the commands -----

	/** Files no copy is kept of (too large, a database ...). */
	readonly noCopy = new Set<string>();
	/** Files that changed while a command ran that does not name them: nobody knows who wrote that. */
	private readonly unsure = new Set<string>();
	/** How many times a `found` ran. */
	starts = 0;

	/** AI-49: files git ignores that the next command deletes. */
	readonly ignoredGone: string[] = [];

	private runCheck(line: string): { exitCode: number; output: string; timedOut?: boolean; changed: string[] } {
		if (line.startsWith(PRINTS)) {
			return { exitCode: 0, output: line.slice(PRINTS.length + 1).replaceAll(' / ', '\n'), changed: [] };
		}
		(this.onOldFiles ? this.commandsOnOld : this.commands).push(line);
		const before = new Map(this.files);
		const r = this.runCommand(line);
		this.meanwhile?.(line, this.commands.length + this.commandsOnOld.length);
		const changed = [...new Set([...before.keys(), ...this.files.keys()])].filter(p => before.get(p) !== this.files.get(p));
		changed.filter(p => !line.includes(p)).forEach(p => this.unsure.add(p));
		return { ...r, changed };
	}

	private runCommand(line: string): { exitCode: number; output: string; timedOut?: boolean } {
		for (const part of line.replace(/^(?:export [^\n]*\n)+/, '').split(' && ')) {
			const [verb, file, ...rest] = part.trim().split(/\s+/);
			const word = rest.join(' ');
			const text = this.files.get(file);
			if (verb === 'spoil' || verb === 'drop') {
				this.save(file, verb === 'spoil' ? 'SPOILED' : undefined);
				return { exitCode: 0, output: '' };
			}
			if (verb === 'found') {
				this.save(file, `{ "run": "${['', 'one', 'two', 'three', 'four', 'five', 'six', 'seven'][Math.min(++this.starts, 7)]}" }`);
				continue;
			}
			if (verb === 'shows') {
				this.save(file, this.files.get(word));
				continue;
			}
			if (verb === 'garbled') {
				return { exitCode: 2, output: '/bin/bash: -c: line 0: unexpected EOF while looking for matching `"\'\n/bin/bash: -c: line 1: syntax error: unexpected end of file' };
			}
			if (verb === 'hangs') {
				// (it never ends when the word is there: its time runs out)
				return text?.includes(word) ? { exitCode: 124, output: 'waiting for the window', timedOut: true } : { exitCode: 1, output: `${file} says: ${text}` };
			}
			if (['sed', 'pnpm', 'git'].includes(verb)) {
				// (what they change is said by `meanwhile`)
				continue;
			}
			if (!['has', 'lacks', 'none'].includes(verb)) {
				return { exitCode: 127, output: `bash: ${verb}: command not found` };
			}
			const ok = verb === 'none' ? text === undefined : text !== undefined && text.includes(word) === (verb === 'has');
			if (!ok) {
				return { exitCode: 1, output: text === undefined ? `there is no file ${file}` : `${file} says: ${text}` };
			}
		}
		return { exitCode: 0, output: 'ok' };
	}

	invoke(call: IAgentToolCall): IAgentToolOutcome {
		const { path, content } = call.args as { path: string; content: string };
		switch (call.name) {
			case 'read_file': return this.files.has(path) ? { text: this.files.get(path)! } : { text: `Error: ${path} does not exist`, isError: true };
			case 'write_file': {
				const same = this.files.get(path) === content;
				this.files.set(path, content);
				return { text: 'Written.', ...(same ? {} : { changedFiles: [path], made: [path], realChange: true }) };
			}
			case RUN_COMMAND_TOOL: {
				if (this.refuse) {
					return { text: this.refuse, isError: true, notRun: { by: 'no_answer', sec: 10 } };
				}
				// (as the card tells it: what differs after a command, and which of it was there before)
				const before = new Set(this.files.keys());
				const { exitCode, output, changed } = this.runCheck(String(call.args.command));
				const overwritten = changed.filter(p => before.has(p));
				return { text: JSON.stringify({ success: true, exit_code: exitCode, stdout: output }), ...(changed.length ? { changedFiles: changed, made: changed } : {}), ...(overwritten.length ? { overwritten } : {}), ...(exitCode ? { commandFailed: true as const } : {}), ...(this.ignoredGone.length ? { gone: this.ignoredGone.splice(0) } : {}) };
			}
			case 'answer': return typeof call.args.answer === 'object' ? { text: 'Taken.', final: true } : { text: 'The answer must be an object.', isError: true };
		}
		return { text: `Error: there is no tool ${call.name}`, isError: true };
	}

	private host(): IJobHost {
		const { files, kept } = this;
		return {
			transport: this.server,
			provider: { providerId: 'custom-openai', model: 'fake', apiKey: 'none', baseUrl: 'http://127.0.0.1:1/v1' },
			loop: { systemPrompt: 'THE WORKER', effort: 'default', tools: ['read_file', 'write_file', ...(this.over.options?.answerTool ? ['answer'] : [])].map(tool) },
			limits: { maxSteps: Infinity }, options: { maxWorkers: 1, verifyAnswersByReading: false },
			request: 'Make it red', userMessage: this.over.request ?? 'Make it red',
			gather: async () => [],
			worker: () => ({
				invokeTool: async call => this.invoke(call),
				onEvent: (event, place) => { this.events.push({ event, place }); },
				repeated: () => undefined, approachChanged: () => { }, bind: () => { }, readLast: () => [], dispose: () => { }
			}),
			changes: call => call.name === 'write_file' ? 'files' : undefined,
			readFile: async path => files.get(path),
			testsOf: async () => ({ files: [], commands: [] }),
			shell: 'bash',
			runCheck: async command => {
				const started = Date.now();
				return { ...this.runCheck(command), ms: Date.now() - started };
			},
			readTools: [tool('read_file')],
			read: async (call, _token, given) => given ? { text: given.toString() } : this.invoke(call),
			points: {
				keep: async () => String(kept.push(new Map(files))),
				// (a point of a round before is not known here, as when the oldest ones were deleted)
				contentOf: async (point, path) => { const text = kept[Number(point) - 1]?.get(path); return text === undefined ? undefined : VSBuffer.fromString(text); },
				since: async (point, paths) => paths.map(path => ({ path, before: this.noCopy.has(path) ? 'no copy of it was kept' : kept[Number(point) - 1] ? kept[Number(point) - 1].get(path) : 'not known any more', after: files.get(path) })).filter(f => f.before !== f.after),
				putBack: async (point, paths, proven) => {
					const left = paths.filter(p => this.noCopy.has(p) || !kept[Number(point) - 1] || !proven && this.unsure.has(p) && files.has(p));
					for (const p of paths.filter(p => !left.includes(p))) {
						const was = kept[Number(point) - 1]?.get(p);
						if (was === undefined) {
							files.delete(p);
						} else {
							files.set(p, was);
						}
					}
					return left.length ? `Not put back: ${left.join(', ')}.` : undefined;
				},
				release: async point => Number(point),
				tryOut: async () => {
					this.onOldFiles = true;
					return async () => { this.onOldFiles = false; };
				}
			},
			mask: text => text, maskSecrets: text => text,
			...this.over
		};
	}
}
