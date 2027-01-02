/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { equals } from '../../../../../base/common/arrays.js';
import { DeferredPromise, disposableTimeout } from '../../../../../base/common/async.js';
import { stringHash } from '../../../../../base/common/hash.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { isEqualOrParent } from '../../../../../base/common/extpath.js';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { relative } from '../../../../../base/common/path.js';
import { isLinux, isWindows } from '../../../../../base/common/platform.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { withLanguageRule } from '../../common/answerLanguage.js';
import { TOOLS_OFF_NOTICE, wrapUpNotice } from '../../common/agentLongRun.js';
import { STOPPED_REPEATING } from '../../common/approachChange.js';
import { AgentLoopEvent, AgentStopReason, describeStopReason, IAgentAnswerReply, IAgentLoopCallbacks, IAgentLoopRequest, IAgentLoopResult, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome } from '../../common/agentLoop.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { parseJsonAnswer } from '../../common/aiAgentConfig.js';
import { THEY_WAITED } from '../../common/commandUseText.js';
import { backgroundIdOf, isLikelySecretPath, LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { notRunHead } from '../../common/notRun.js';
import { IKnownProblem, IOtherProblem } from '../../common/otherProblems.js';
import { someNames } from '../../common/restorePoints.js';
import { errorAsReason } from '../../common/writtenCalls.js';
import { buildsProgram, inFolder, isTemporaryFolder } from '../../common/orchestration/builtProgram.js';
import { looksBroken, unreadableCommand } from '../../common/orchestration/checkText.js';
import { AS_EVER } from '../../common/orchestration/askedFor.js';
import { bothOf, evidenceFor, evidenceText, IEvidence, ILookCall, IShown, keptIn, leftOutOfLook, lookedAt, nothingNow, PRINTED_CHARS, PRINTED_NOTHING, saysTheSame, textsNamed } from '../../common/orchestration/evidence.js';
import { callWords, diffsText } from '../../common/orchestration/jobFacts.js';
import { fallbackIntake } from '../../common/orchestration/jobGraph.js';
import { AttemptStart, CaseResult, countedCases, currentAttempt, ICaseOutcome, IJobAttempt, IJobFile, IJobRequirement, IJobStep, IJobTask, isEnded, JobEnd, JobStore, ONE_AI, outcomeOf, SILENT, stepId, stepOf, taskOf, tokensOf } from '../../common/orchestration/jobModel.js';
import { IJobSource } from '../../common/orchestration/jobPrompts.js';
import { hasUnsaid, triedIn } from '../../common/orchestration/jobStages.js';
import { openPoints } from '../../common/orchestration/jobText.js';
import { atOnce, commandsOf, inPlaces, placesOf, secondsFor } from '../../common/orchestration/atOnce.js';
import { DISAGREE, faultIn, MAYBE_WRONG, NOT_SHOWN, SAYS_NOTHING, WAS_WRONG } from '../../common/orchestration/caseWords.js';
import { COULD_NOT, isCaseOf, NO_COMMANDS, ONLY_READ, runOutcome } from '../../common/orchestration/failureText.js';
import { Circles, ICircle } from '../../common/orchestration/circles.js';
import { GETS_FURTHER_PROMPT, LastCalls, readGetsFurther } from '../../common/orchestration/getsFurther.js';
import { checksIn, ICheckCall, IWorkNow, LongChecks, onlyLooks, runsSomething, triesTheWork } from '../../common/orchestration/longChecks.js';
import { CHOOSE_PROMPT, chooseText, IRecountCase, IRecounted, readChosen, readRecount, RECOUNT_PROMPT, recountedWhy, recountText } from '../../common/orchestration/recount.js';
import { INotAsAsked, notAsAskedMessage, OWN_RESULTS_PROMPT, OwnResults, ownResultsRequest, readNotAsAsked, shownBefore, staysWhy } from '../../common/orchestration/ownResults.js';
import { ILeftFault, LEFT_PROMPT, leftWhy, readLeft } from '../../common/orchestration/leftFaults.js';
import { beforeToo, cameOutBefore, IMaybeOlder, OLD_RUN_MS, OLDER_PROMPT, olderWhy, readOlder, standsIn, tellsOfOld, usesNewFile } from '../../common/orchestration/olderFaults.js';
import { OwnTemporary, openCommand, openIn } from '../../common/orchestration/ownTemporary.js';
import { SaidNow } from '../../common/orchestration/saidNow.js';
import { aloneCommand, areLeft, areWrittenSince, copyCommand, doneAgain, filesRead, getsReady, hasToPass, inWrongFolder, IReadFile, isInPlaces, logErrorsCommand, missesFile, neededBefore, neverEnded, printedFolder, readingParts, readLogErrors, textsRead, timesCommand, writesTo, writtenBy } from '../../common/orchestration/lookCalls.js';
import { askPoints, casesNamed, pointsSaid, pointsToName, withPoints } from '../../common/orchestration/saidPoints.js';
import { AGAIN_PROMPT, againRequest, againText, bothOutputs, caseWords, COMPARE_PROMPT, compareRequests, copiesText, COPY_BOTH, findingsMessage, GO_ON_WITHOUT, goesOnOf, goOnText, ICommandRead, IDoubt, IFinding, IOpenAgain, IOutput, IPrinted, IRan, isCode, ISeenAgain, isSameInBoth, IStillOpen, ISuspect, IVerdict, IWrong, laterVerdict, leftRequest, LIST_FIRST, LIST_POINTS_TOOL, LIST_PROMPT, listRequest, logErrorsText, LookList, lookPrompt, lookReply, partAgain, unreadWhy, lookRequest, lookTools, mayHangText, mayRunAgain, NO_NEED_OF_OLD, NOBODY_LOOKED, NOT_LOOKED_AT, NOTHING_RUNS, notCounted, notSeen, olderRequest, ONE_AI_RULES, ONE_AI_SUMMARY, oneAiAnswer, ownWordsText, placeOf, pointsOfChanges, printedOf, quoteAgain, READ_PROMPT, readAgain, readCompared, readRequest, readStillWrong, readSuspects, readVerdict, REST_NOT_READ, REST_WAS_READ, SAME_LINE, saysToo, STILL_RUNS, STILL_WRONG_PROMPT, stillWrongRequest, STOPPED_ON_OLD, suspectOut, suspectsNote, suspectsText, triesMessage, TRY_COMMAND_TOOL, TRY_SECONDS, verdictAgain, withoutVerdict } from '../../common/orchestration/oneAiText.js';
import { cutMiddle, inOneLine, oneLine } from '../../common/orchestration/textParts.js';
import { Unsaid } from '../../common/orchestration/unsaid.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { JobBudget } from './jobBudget.js';
import { ICheckCommandResult, IJobHost, IJobPlace, IJobResult, IJobWorkerHost, RunJob, WhenSilent } from './jobHost.js';
import { newlyGone, runTestAlone } from './loneTest.js';
import { SilentOr, SilentTry } from './silentTry.js';

/*
 * AI-66: one AI does the whole job in one conversation: it reads, changes everything, tests the whole, repairs and answers.
 * Then another AI looks at the finished work once: it writes down what was asked for with every case that names, and tries
 * each. What is wrong goes back once into the same conversation. Then the run ends, and what is still open is said.
 *
 * For the card, the website, the log and Continue it is a job like any other: one task with one step. The points of the
 * look are its requirements, their cases its test cases.
 */

const TASK = 'T1';
const STEP = stepId(TASK, 1);
const LOOK = `${TASK}-check`;
const LIST = `${TASK}-list`;
const COMPARE = `${TASK}-compare`;
const READ = `${TASK}-read`;
const OLDER = `${TASK}-older`;
const LEFT = `${TASK}-left`;
const STILL = `${TASK}-still-wrong`;
const OWN = `${TASK}-own-results`;
const FURTHER = `${TASK}-gets-further`;
const RECOUNT = `${TASK}-recount`;
/** AI-125: so many turns for reading what the words lean on. */
const RECOUNT_TURNS = 8;
const AGAIN = `${TASK}-seen-again`;
const SECOND = `${TASK}-check-again`;
/** The model turns of the list: it may have to read what the request names. */
const LIST_TURNS = 20;
/** ... and the time he has to go through the sentences that are not in it. The work never waits longer for that. */
const UNSAID_MS = 120_000;
/** The model turns of the one who reads the changes. */
const READ_TURNS = 10;
/** So many texts are read once more for one case. */
const MOST_TEXTS = 2;
/** The model turns of the look. Close to them it is told to give its verdict. */
const LOOK_TURNS = 80;
/** ... and so many more when its reply cannot be used, or leaves cases out. */
const LOOK_TURNS_AGAIN = 15;
const LOOK_ANSWERS = 3;
/** AI-123: about how many cases it is asked at a time when its reply could not be read; half of them when that cannot be read either. */
const LOOK_PART = 8;
/** How much of a reply nobody could read stands in the run log. */
const UNREAD_CHARS = 20_000;
/** AI-74: the turns of the second look, which has only a few cases. */
const SECOND_LOOK_TURNS = 40;
const DIFF_CHARS = 60_000;
/** AI-115: of what its tries have left in the files. */
const TRIES_CHARS = 4_000;
const NOTE_CHANGES_MS = 120_000;
/** A command that took so long is not run a second time on the same files: what came out the first time counts. */
const SLOW_MS = 10_000;
const NO_OLD = 'The check did not compare this with the version from before the work';
const NOT_SEEN = 'The check only read about this, it did not see it happen';
/** AI-85 */
const CHANGED_SINCE = 'The check thought this was wrong, but it did not see it happen, and it was changed after that';
const OLD_PICTURE = 'The check saw this only in a picture from before the corrections';
const STOPPED = 'The run stopped before this was checked';
/** AI-86 */
const CUT_OFF = 'The AI stopped in the middle of its corrections';
const wasWrong = (r: IJobRequirement) => r.now === 'not_checked' && !!r.why?.startsWith(WAS_WRONG);
/** What is said of a result from before the last changes. */
const outdated = (isWrong: boolean, why: string | undefined) => `${isWrong ? WAS_WRONG : 'It was right before the last changes'}${why ? ` (${why})` : ''}, and it was not checked again`;
/** A commit, a tag: no file of the project shows it. */
const writesGit = (command: string) => classifyCommand(command).segments.some(s => s.name === 'git' && classifyCommand(command.slice(s.words[0].s, s.end)).kind !== 'read');
const hasChanged = (a: IJobAttempt) => a.files.length > 0 || a.actions.some(x => !!x.changed?.length || x.tool === RUN_COMMAND_TOOL && (x.state === 'ok' || x.state === 'failed') && writesGit(x.on));
/** What was compared of a case: when it is the same again, nobody compares it again. */
const seenOf = (...seen: readonly unknown[]) => JSON.stringify(seen);
/** Python would keep what it made of an old file, and take it for the new one that comes back in the same second with the same length. */
const NO_PYC = 'export PYTHONDONTWRITEBYTECODE=1\n';
const NO_COPY = 'There is no copy of the files as they were before the work.';
const ONLY_NOW = '(There are no old files to try it on: this is the finished work only.)\n';
const BUILD_BEFORE = 'Not run: what a build makes would stay in the project, made from the old files. Copy the project to a temporary folder in the same command (mktemp -d), and build and run it there.';
/** What was built stays when the old files come back. */
const BUILT = 'what was built from the finished work was still there: when the command starts that, it is the new one both times';
const BUILD_ASIDE = 'To see the old one, copy the project to a temporary folder in the same command (mktemp -d), and build and run it there.';

export const runOneAi: RunJob = (host, store, token) => new OneAi(host, store, token).run();

interface ILook {
	readonly list: LookList;
	readonly verdict: IVerdict;
	readonly findings: readonly IFinding[];
	/** AI-85: what shows that a case is right. Each finding has its own. */
	readonly evidence: ReadonlyMap<string, IEvidence>;
	/** What it thinks is wrong and never saw. */
	readonly thought: readonly IFinding[];
	readonly calls: readonly ILookCall[];
	/** AI-114: wrong before the work too, and not asked for. */
	readonly older: ReadonlyMap<string, IOtherProblem>;
	/** How often something was changed before (`changing`). */
	readonly changing: number;
	/** The final answer it was about. */
	readonly text: string;
}

/** `plain`: what came out, without what AnyAgent has to say about it. */
interface ITried { readonly text: string; readonly plain: string; readonly isError?: boolean; /** Why nothing it printed counts. */ readonly failed?: string; readonly code?: number; readonly ms?: number; /** What it built. */ readonly built: readonly string[]; /** It changed files of the project, or built some. */ readonly changes?: boolean }
interface ITriedOut extends ITried { readonly result: ICheckCommandResult }
/** AI-85: what the same command shows of a case after the corrections. */
interface ISeenNow { readonly is: 'right' | 'wrong' | 'open'; readonly evidence?: IEvidence; readonly why?: string }
/** A command that has to end with 0 when a case is right. */
interface IProofRun { readonly result: ICheckCommandResult; readonly call: ILookCall }
/** A command that ran on the files as they were before the work. */
interface ITriedBefore { readonly text: string; readonly plain: string; readonly but?: string; /** What it built from the old files. */ readonly built: readonly string[] }

/** What came out of the slow commands on the files as they are now. */
class SlowCommands {
	private readonly all = new Map<string, IRan>();
	/** Also what ran before the last change: whoever tries the work reads how it is run. */
	private readonly past = new Map<string, IRan>();
	private readonly told = new Set<string>();

	/** `isOlder`: files are different after it, so it does not count for them. */
	add(command: string, output: string, ms: number, isOlder = false): void {
		if (ms >= SLOW_MS) {
			const ran = { command: command.trim(), output, ms };
			this.past.set(ran.command, ran);
			if (!isOlder) {
				this.all.set(ran.command, ran);
			}
		}
	}

	/** A file is another one now. */
	clear(): void {
		this.all.clear();
		this.told.clear();
	}

	/** Said once: whoever asks again has a reason (a server that was not ready, a test that fails now and then). */
	again(command: string): string | undefined {
		const had = this.all.get(command.trim());
		if (!had || this.told.has(had.command)) {
			return undefined;
		}
		this.told.add(had.command);
		return `Not run again: this command ran before (${Math.round(had.ms / 1000)} s), and no file was changed since. What came out then counts. When you want to see it once more all the same, send the same command again: then it runs.\n${had.output}`;
	}

	/** What came out, when it ran on these files. */
	outputOf(command: string): string | undefined {
		return this.all.get(command.trim())?.output;
	}

	/** Somebody else reads on: he was told nothing yet. */
	forNext(): void {
		this.told.clear();
	}

	/** What counts, and of the others the longest that try the work. */
	get list(): readonly IRan[] {
		const older = [...this.past.values()].filter(r => !this.all.has(r.command) && triesTheWork(r.command)).sort((a, b) => b.ms - a.ms).slice(0, 3);
		return [...this.all.values(), ...older.map(r => ({ ...r, isOlder: true }))];
	}
}

/** The longest try of the work that the other one ran, when nothing of it ran in these calls. */
function checkOf(ran: readonly IRan[], calls: readonly ILookCall[]): IRan | undefined {
	const [check] = ran.filter(r => triesTheWork(r.command) && r.ms < TRY_SECONDS.most * 1000).sort((a, b) => b.ms - a.ms);
	const names = check ? checksIn(check.command) : [];
	return !check || calls.some(c => c.isCommand && !c.failed && (c.what === check.command || checksIn(c.what).some(n => names.includes(n)))) ? undefined : check;
}

class OneAi {
	private readonly budget: JobBudget;
	private readonly worker: IJobWorkerHost;
	private known: readonly IJobSource[] = [];
	private calls: number;
	private readonly callsBefore: number;
	private readonly notesBefore: number;
	private readonly loopNotices = new Set<string>();
	private readonly numbers = new WeakMap<IAgentToolCall, { readonly id: string; readonly no: number; readonly said?: string }>();
	private readonly saying = new SaidNow();
	private readonly listed = new Set<number>();
	private readonly usedIds = new Set<string>();
	private readonly toldGone = new Set<string>();
	private changedNow = new Set<string>();
	/** AI-115: files that were there before and that only commands of its own have changed, each with the last of these commands. */
	private readonly byTries = new Map<string, string>();
	private readonly onPurpose = new Set<string>();
	/** How often something ran that can have changed something: a commit and a ticket are no file of the project. */
	private changing = 0;
	private noted = { files: 0, at: 0 };
	/** What was done beside files: tickets, workflows ... */
	private readonly did: string[] = [];
	private didBefore = 0;
	private turnStart = 0;
	/** What the finished work is tried against. */
	private readonly list = new LookList();
	private readonly caseIds = new Map<string, string>();
	/** The stage of a point, by its number. */
	private readonly stages = new Map<number, string>();
	private listing: Promise<void> = Promise.resolve();
	private isListed = false;
	/** What the one who works was told of the numbers of the points. */
	private named: string | undefined;
	/** UI-272: the parts it was asked for the points of: each once. */
	private readonly askedParts = new Set<string>();
	private look: ILook | undefined;
	private looked = false;
	/** Why nobody looked, or the look came to nothing. */
	private notLooked: string | undefined;
	private answer: { readonly value: unknown } | undefined;
	private notReached: string | undefined;
	private unformed = 0;
	/** The newest final answer. */
	private text = '';
	private slow = new SlowCommands();
	private readonly longChecks = new LongChecks();
	/** AI-96: whether the work goes round, also when nothing fails. */
	private readonly circles = new Circles();
	/** ... the command it was asked about instead: sent again it runs, without a question of another kind. */
	private askedOf: string | undefined;
	private readonly lastCalls = new LastCalls();
	/** AI-83: what its calls gave. */
	private readonly ownResults = new OwnResults();
	/** AI-125: cases with another result than the list had first. */
	private readonly recounted = new Set<string>();
	/** What they showed not to be as asked for, and how many there were then. */
	private shown: { readonly found: readonly INotAsAsked[]; readonly at: number; readonly why?: string } | undefined;
	/** The answer that went back because of them. */
	private inHand: { readonly text: string; readonly answer: { readonly value: unknown } | undefined } | undefined;
	private readonly beganAt = Date.now();
	/** What the one who works is told after this turn. */
	private readonly toTell: { readonly text: string; readonly why: string }[] = [];
	/** The files are the finished work only between two tries. */
	private files: Promise<unknown> = Promise.resolve();
	/** The notes of a try that were said already: a command of the look may change the same file ten times. */
	private readonly toldTries = new Set<string>();
	private readonly toldBeside = new Set<string>();
	private toldNoCommands = false;
	/** There are cases that only show when something is run, and nothing could be run. */
	private onlyRead = false;
	/** The requirements that are being corrected, with the verdict from before: it counts again when nobody looks any more. */
	private readonly corrected = new Map<string, Pick<IJobRequirement, 'state' | 'missing' | 'now' | 'why'>>();
	/** A command of the look built the program from the finished work. */
	private built = false;
	private readonly temporary: OwnTemporary;
	/** AI-142: where copies of what the runs of the check wrote lie. */
	private readonly copies = `/tmp/anyagent-check-${generateUuid().slice(0, 8)}`;
	/** Nobody needs the list any more when the conversation ends without a finished work. */
	private readonly listStop: CancellationTokenSource;

	constructor(private readonly host: IJobHost, private readonly store: JobStore, private readonly token: CancellationToken) {
		this.budget = new JobBudget(host.limits);
		this.worker = host.worker(TASK, 'executor');
		this.temporary = new OwnTemporary(host.places, p => this.isInWork(p));
		this.callsBefore = this.calls = Math.max(0, ...store.job.tasks.flatMap(t => t.steps.flatMap(s => s.attempts.flatMap(a => a.actions.map(x => x.no)))));
		this.notesBefore = store.job.notes.length;
		this.listStop = new CancellationTokenSource(token);
	}

	private get step(): IJobStep {
		return stepOf(this.store.job, STEP)!;
	}

	private get task(): IJobTask {
		return taskOf(this.store.job, TASK)!;
	}

	private get attempt(): IJobAttempt {
		return currentAttempt(this.step)!;
	}

	async run(): Promise<IJobResult> {
		const { host, store } = this;
		const { job } = store;
		const goesOn = job.tasks.length > 0;
		const openBefore = goesOn ? [...openPoints(job), ...job.requirements.filter(wasWrong).map(r => `"${r.title}": ${r.why}`)] : [];
		store.add({ e: 'start', id: job.id, round: goesOn ? job.round + 1 : 1, request: host.request, model: host.provider.model, ...(host.asked ? { asked: host.asked } : {}), flow: ONE_AI });
		if (host.ownRules) {
			store.add({ e: 'own_rules', text: host.ownRules });
		}
		if (host.notGoingOn) {
			store.add({ e: 'note', text: host.notGoingOn });
		}
		let result: IAgentLoopResult | undefined;
		try {
			this.known = await host.gather(this.token).catch(() => []);
			this.longChecks.goesOn(store.events.filter(e => e.e === 'action'));
			this.lastCalls.isContinued = goesOn;
			this.begin(goesOn);
			this.listing = this.writeList().then(() => { this.isListed = true; });
			result = await this.converse(goesOn ? goOnText(host.leftAt?.(TASK), openBefore) : host.context ? `What was before:\n${host.context}` : undefined);
			result.notices.forEach(n => this.loopNotices.add(n));
			if (result.notices.includes(STOPPED_REPEATING)) {
				store.add({ e: 'note', text: STOPPED_REPEATING });
			}
			if (this.inHand && !this.looked && this.notReached === undefined && !this.token.isCancellationRequested) {
				// (AI-83: no second answer came, for it had no turns left: the first one counts, and somebody looks at the work as ever)
				this.answer ??= this.inHand.answer;
				await this.finished(this.inHand.text, this.token);
			}
		} catch (err) {
			// a defect of the engine: the run ends, and what is done stays
			const error = err instanceof Error ? err.message : String(err);
			store.add({ e: 'note', text: `The run stopped because of an error in AnyAgent: ${err instanceof Error ? err.stack ?? err.message : error}` });
			result = { finalText: this.text, stopReason: 'error', steps: 0, toolCalls: 0, usage: { input: 0, output: 0 }, notices: [], error };
		} finally {
			this.listStop.cancel();
			await this.listing;
			this.listStop.dispose();
			await this.noteChanges().catch(() => undefined);
			await this.clearTemporary().catch(() => undefined);
			await this.clearItsFiles().catch(() => undefined);
			this.worker.dispose();
		}
		return this.end(result);
	}

	/** One task with one step; Continue goes on with them. */
	private begin(goesOn: boolean): void {
		const { store, host } = this;
		if (!goesOn) {
			const { goal, tasks: [t] } = fallbackIntake(host.request);
			store.add({ e: 'goal', goal, constraints: [] });
			store.add({ e: 'task', id: TASK, title: t.title, why: t.why, serves: [], output: 'change', doneWhen: t.doneWhen, size: 'small', by: 'plan' });
			store.add({ e: 'plan', task: TASK, v: 1, by: 'program' });
			store.add({ e: 'step', id: STEP, title: t.title, why: t.why, expected: t.doneWhen });
		}
		store.add({ e: 'phase', phase: 'working' });
		store.add({ e: 'task_state', task: TASK, state: 'running' });
		this.beginAttempt(goesOn ? 'resume' : 'first');
		this.beginCorrections();
	}

	private beginAttempt(start: AttemptStart): void {
		this.store.add({ e: 'step_state', id: STEP, state: 'running' });
		this.store.add({ e: 'attempt', on: STEP, n: (currentAttempt(this.step)?.n ?? 0) + 1, start });
		this.changedNow = new Set();
		this.didBefore = this.did.length;
		this.noted = { files: 0, at: 0 };
	}

	// ----- the conversation -----

	private converse(before: string | undefined): Promise<IAgentLoopResult> {
		const { host, budget, worker } = this;
		const { loop } = host;
		const time = budget.timeLeftMs();
		const userMessage = before ? `${host.userMessage}\n\n${before}` : host.userMessage;
		const named = () => this.named;
		return runAgentLoop(host.transport, {
			...loop,
			tools: withPoints(loop.tools),
			provider: host.provider,
			systemPrompt: `${loop.systemPrompt}\n\n${ONE_AI_RULES}`,
			userMessage,
			keepsThoughts: true,
			maxSteps: budget.stepLimitFor(TASK),
			...(time !== undefined ? { timeLimitMs: time } : {}),
			longRun: { ...loop.longRun, get baseUserMessage() { return named() ? `${userMessage}\n\n${named()}` : userMessage; }, notes: ONE_AI_SUMMARY }
		}, {
			invokeTool: (call, t, b) => this.invoke(call, t, b),
			onAnswer: (text, { stepsLeft }, t) => this.answered(text, t, stepsLeft !== 0),
			onTurnEnd: async () => {
				if (this.changedNow.size > this.noted.files && Date.now() - this.noted.at > NOTE_CHANGES_MS) {
					await this.noteChanges();
				}
				// (UI-250: noted when it is really told: what it does next is what it made of it)
				const tell = this.toTell.splice(0);
				tell.forEach(t => this.noteTold(`AnyAgent told the AI: ${t.text.replace(/\n/g, ' ')}`, t.why));
				return { say: [...tell.map(t => t.text), this.namePoints()].filter(t => t).join('\n\n') || undefined };
			},
			stepLimit: () => budget.stepLimitFor(TASK),
			tokenLimit: () => budget.tokenLimitFor(TASK),
			takeToolExchanges: worker.takeToolExchanges,
			maskSaved: worker.maskSaved,
			noProgress: { asks: true, isSpent: () => !!worker.isSpent?.(), getsFurther: () => this.getsFurther(), repeated: () => worker.repeated(), restart: () => worker.approachChanged(), bind: holds => worker.bind(holds) },
			onStepDone: host.onProgress ? state => host.onProgress!(TASK, () => {
				const p = state().progress;
				return [p.notes, p.recentSaved ?? p.recent].filter(x => !!x).join('\n\n');
			}) : undefined,
			onEvent: ev => this.onEvent(ev),
			onWriting: reply => worker.onWriting?.(reply, this.place())
		}, this.token);
	}

	private noteTold(text: string, why: string): void {
		const { mask } = this.host;
		this.store.add({ e: 'note', text: mask(text), progress: true, told: mask(why), on: STEP, n: this.attempt.n });
	}

	private place(no?: number): IJobPlace {
		return { role: 'executor', task: TASK, step: STEP, attempt: this.attempt.n, ...(no !== undefined ? { no } : {}), answers: true };
	}

	private numbered(call: IAgentToolCall): { readonly id: string; readonly no: number; readonly said?: string } {
		let n = this.numbers.get(call);
		if (!n) {
			this.numbers.set(call, n = { id: this.newId(TASK, call.id), no: ++this.calls, ...this.saying.take(t => this.host.mask(t)) });
		}
		return n;
	}

	/** The ids of a provider are only unique in one answer of one conversation. */
	private newId(who: string, id: string): string {
		let own = `${who}/${id}`;
		for (let i = 2; this.usedIds.has(own); i++) {
			own = `${who}/${id}#${i}`;
		}
		this.usedIds.add(own);
		return own;
	}

	private onEvent(ev: AgentLoopEvent): void {
		const { store, host, worker } = this;
		this.saying.event(ev);
		switch (ev.kind) {
			case 'step_start':
				this.turnStart = Date.now();
				this.budget.addTurn(TASK);
				break;
			case 'usage':
				this.budget.addTokens(ev.usage, TASK, ev.model);
				store.add({ e: 'use', role: 'executor', what: 'work', task: TASK, on: STEP, model: ev.model, calls: ev.calls ?? 1, ...tokensOf(ev.usage), ms: Date.now() - this.turnStart });
				break;
			case 'notice':
				if (ev.told) {
					this.noteTold(ev.text, ev.told);
				}
				break;
			case 'tool_call': case 'tool_result': case 'sent_back': {
				const { id, no, said } = this.numbered(ev.call);
				const target = host.mask(callWords(ev.call));
				this.temporary.called(Object.values(ev.call.args).filter(v => typeof v === 'string').join('\n'));
				if (ev.kind === 'tool_result') {
					// (here, for it sees every call that is counted as a repeat: also one that was never run, and an answer that was refused)
					const { changedFiles = [], made = [], text } = ev.outcome;
					this.lastCalls.add(no, ev.call.name, ev.call.argsProblem?.raw ?? pointsSaid(ev.call).call.args, text, [...new Set([...changedFiles, ...made])], said);
				}
				if (ev.kind === 'tool_result' && !this.listed.has(no)) {
					// (one that was never run: the list of all calls has it too)
					this.listed.add(no);
					const { outcome } = ev;
					const notRun = ev.call.argsProblem ? 'Not run: its arguments were not valid JSON' : outcome.notRun && notRunHead(outcome.notRun);
					store.add({ e: 'action', on: STEP, n: this.attempt.n, no, tool: ev.call.name, target, ...(said ? { said } : {}), state: notRun ? 'blocked' : outcome.isError ? 'failed' : 'ok', ms: ev.durationMs, ...(notRun ? { notRun } : {}) });
				}
				worker.onEvent({ ...ev, call: { ...pointsSaid(ev.call).call, id } }, { ...this.place(no), ...(ev.kind === 'tool_call' ? { target } : {}) });
				return;
			}
		}
		worker.onEvent(ev, this.place());
	}

	// ----- the tools -----

	private async invoke(sent: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome> {
		const { host, store, worker } = this;
		const { options } = host;
		const { id, no, said: words } = this.numbered(sent);
		const said = pointsSaid(sent);
		const call = { ...said.call, id };
		if (options.cannotTool && call.name === options.cannotTool) {
			this.notReached = host.mask(String(call.args.reason ?? '').trim()) || 'No reason was given.';
			return { text: 'The run ends now.', final: true };
		}
		if (options.answerTool && call.name === options.answerTool) {
			// (the host checks the form of the answer; then it is an answer like any other)
			const formed = await worker.invokeTool(call, token, budget);
			if (!formed.final) {
				return formed;
			}
			const say = await this.finished(JSON.stringify(call.args.answer ?? call.args, null, 2), token, { value: call.args.answer });
			if (say !== undefined) {
				return { text: withLanguageRule(say, host.loop.languageRule), isError: true };
			}
			this.answer = { value: call.args.answer };
			return formed;
		}
		const { attempt } = this;
		const changes = host.changes(call);
		if (changes === 'files' && !attempt.before) {
			const ref = await host.points?.keep(this.looked ? 'before the corrections' : 'before the work');
			if (ref !== undefined) {
				store.add({ e: 'before', on: STEP, n: attempt.n, ref });
			}
		}
		const target = host.mask(callWords(call));
		const at = { e: 'action' as const, on: STEP, n: attempt.n, no, tool: call.name, target, ...(call.why ? { why: host.mask(call.why) } : {}), ...(words ? { said: words } : {}) };
		const command = this.commandOf(call);
		const had = command === undefined ? undefined : this.slow.again(command);
		if (had !== undefined) {
			return { text: had, notRun: { by: 'skipped' } };
		}
		const runs = call.name === RUN_COMMAND_TOOL && typeof call.args.command === 'string' ? call.args.command : undefined;
		const check = runs === undefined ? undefined : this.longChecks.callIn(runs, call.args.cwd);
		const triedBefore = check && await this.sameOnceMore(check, token);
		if (triedBefore) {
			this.askedOf = check.check;
			this.noteTold(`AnyAgent asked the AI: ${triedBefore.text.replace(/\n/g, ' ')}`, triedBefore.why);
			return { text: triedBefore.text, notRun: { by: 'asked_first' } };
		}
		// (AI-83: also what is to run in the background)
		const partFirst = runs === undefined || check && check.check === this.askedOf ? undefined : this.longChecks.before(runs, call.args.cwd);
		if (partFirst !== undefined) {
			return { text: partFirst, notRun: { by: 'part_first' } };
		}
		this.askedOf = check?.check === this.askedOf ? undefined : this.askedOf;
		this.listed.add(no);
		const ask = this.beginPart(said.part, said.points);
		if (this.isListed) {
			this.worksOn(said.points, true);
		}
		store.add({ ...at, state: 'running' });
		const started = Date.now();
		const outcome = await worker.invokeTool(call, token, budget);
		if (outcome.subSteps) {
			this.budget.addTurn(TASK, outcome.subSteps);
		}
		const files = outcome.changedFiles ?? [];
		const changed = [...new Set([...files, ...(outcome.made ?? [])])];
		store.add({ ...at, state: outcome.blocked || outcome.notRun ? 'blocked' : outcome.isError || outcome.commandFailed ? 'failed' : 'ok', ms: Date.now() - started, ...(changed.length ? { changed } : {}), ...(outcome.notRun ? { notRun: notRunHead(outcome.notRun) } : {}) });
		files.forEach(f => this.changedNow.add(f));
		this.noteTries(command, files, outcome.overwritten);
		if (!outcome.blocked && !outcome.notRun) {
			this.ownResults.add(call, outcome.text, changed, host.readTools.some(t => t.name === call.name));
		}
		const again = outcome.blocked || outcome.notRun ? undefined : this.longChecks.result(no, call.name, call.args, outcome.text, Date.now() - started, changed, () => this.workNow());
		if (again?.why !== undefined) {
			this.toTell.push({ text: again.text, why: again.why });
		}
		if (!outcome.blocked && !outcome.notRun) {
			this.compareRounds(call, outcome.text, files, changes, words, again?.why !== undefined);
		}
		const isOther = changed.length > 0 || !!changes && command === undefined;
		if (isOther) {
			this.slow.clear();
		}
		if (command !== undefined && !outcome.isError && !outcome.blocked && !outcome.notRun && backgroundIdOf(call.args, outcome.text) === undefined) {
			// (one that goes on in the background has no result yet)
			this.slow.add(command, outcome.text, Date.now() - started, isOther);
		}
		// (a tool that writes files says which)
		this.changing += changes && (command !== undefined || changes === 'other') && !outcome.blocked && !outcome.notRun ? 1 : 0;
		if (changes === 'other' && !outcome.isError && !outcome.blocked && !outcome.notRun) {
			this.did.push(oneLine(`${call.name.replace(/^anyagent_/, '')} ${target}`, 300));
		}
		if (command !== undefined && !host.runCheck && (outcome.blocked || outcome.notRun)) {
			if (!this.toldNoCommands) {
				this.toldNoCommands = true;
				store.add({ e: 'note', text: NO_COMMANDS });
			}
			return { ...outcome, text: [outcome.text, GO_ON_WITHOUT, ask].filter(t => t).join('\n\n') };
		}
		const gone = newlyGone(outcome.gone, this.toldGone);
		if (gone.length) {
			store.add({ e: 'note', text: host.mask(`Deleted while a command ran (${inOneLine([String(call.args.command ?? '')])}): ${someNames(gone)}. Git ignores that, so there is no copy to bring back.`) });
		}
		// (AI-83: only a word beside the result, nothing to stop for)
		const beside = [...(outcome.blocked || outcome.notRun ? [] : [again?.why === undefined ? again?.text : undefined, this.longChecks.soFar]), ask].filter(t => t);
		return beside.length ? { ...outcome, told: [outcome.told, ...beside].filter(t => t).join('\n') } : outcome;
	}

	/** AI-115: a file it wrote with a tool, or that its command says it writes, is changed on purpose. */
	private noteTries(command: string | undefined, files: readonly string[], overwritten: readonly string[] = []): void {
		for (const f of files) {
			if (command === undefined || writesTo(command, f)) {
				this.byTries.delete(f);
				this.onPurpose.add(f);
			} else if (overwritten.includes(f) && !this.onPurpose.has(f)) {
				this.byTries.set(f, command);
			}
		}
	}

	/**
	 * AI-115: before it hands over: what its tries have left in files that were there before. The program only asks, once for
	 * each file: whether the change belongs to the request is for the AI to say.
	 */
	private async leftByTries(token: CancellationToken, canGoOn: boolean): Promise<string | undefined> {
		const { points } = this.host;
		const { before } = this.attempt;
		const tries = new Map(this.byTries);
		if (!tries.size || !points || !before || !canGoOn || token.isCancellationRequested || this.budget.isShort) {
			return undefined;
		}
		const left = (await points.since(before, [...tries.keys()])).filter(f => f.before !== undefined && f.before !== f.after);
		// (it is asked once: what it leaves as it is then belongs to the work)
		tries.forEach((_, f) => { this.byTries.delete(f); this.onPurpose.add(f); });
		if (!left.length) {
			return undefined;
		}
		const message = triesMessage(left.map(f => ({ path: f.path, command: tries.get(f.path) })), diffsText(left, TRIES_CHARS));
		this.noteTold(`AnyAgent asked the AI: ${oneLine(message)}`, `Only its commands changed this: ${someNames(left.map(f => f.path))}`);
		return message;
	}

	/** AI-96: what is asked instead when a check would try the very same code once more. */
	private async sameOnceMore(run: ICheckCall, token: CancellationToken): Promise<ICircle | undefined> {
		// (it only reads; of a file outside the folders of the run nobody can say anything, but of the others)
		const files = [...new Set([...this.circles.filesOf(run), ...this.longChecks.placesOf(run)])].filter(f => !this.host.folders || this.isInFolders(f.replace(/^\/private(?=\/)/, ''), true));
		const sums = files.length ? await this.host.contents?.of(files, token).catch(() => undefined) : undefined;
		this.longChecks.know(run, sums);
		return this.circles.before(run, sums);
	}

	/** AI-96: after a call: what it was, for the next question whether the same is tried once more. */
	private compareRounds(call: IAgentToolCall, text: string, files: readonly string[], changes: ReturnType<IJobHost['changes']>, words: string | undefined, isAsked: boolean): void {
		const last = this.longChecks.lastCall;
		if (!last) {
			return;
		}
		const isLine = call.name === RUN_COMMAND_TOOL && !last.goesOn && !!last.command;
		const looks = isLine && (changes === undefined || onlyLooks(last.command));
		// (to wait for a command in the background, or to see how far it is, does nothing)
		const waits = last.goesOn && typeof call.args.background_id === 'string';
		// (what was made has a name to be shown too, a second one for the same file: nobody can read a file by that)
		this.circles.result({ ...last, work: last.work.filter(f => files.includes(f)), isLook: looks || isLine && !!last.check, isOther: call.name === RUN_COMMAND_TOOL ? !looks && !last.check && !waits : changes === 'other', text, ...(words ? { words } : {}) });
		if (isAsked) {
			this.circles.askedOther();
		}
	}

	/** What nobody has begun is known only when the calls say which points they are for. */
	private workNow(): IWorkNow {
		const { job, job: { reqsNow: { working, worked } } } = this.store;
		const begun = new Set(hasUnsaid(job) ? [] : [...working, ...worked]);
		return { ms: Date.now() - this.beganAt, ...(begun.size ? { open: this.list.asked.filter(p => !begun.has(`R${p.n}`)).map(p => `${p.n} ${cutMiddle(inOneLine([p.point]), 60)}`) } : {}) };
	}

	/** The command of a call that waits for its end; the folder is said when it is another one than the project's. */
	private commandOf(call: IAgentToolCall): string | undefined {
		const { command, cwd, background } = call.args;
		if (call.name !== RUN_COMMAND_TOOL || typeof command !== 'string' || background) {
			return undefined;
		}
		const at = this.host.commandsRunIn;
		const plain = at && command.trim().startsWith(`cd ${at} && `) ? command.trim().slice(`cd ${at} && `.length) : command;
		return typeof cwd === 'string' && cwd && cwd !== at && cwd !== '.' ? `cd ${cwd} && ${plain}` : plain;
	}

	/** Once, when the list is there: from then on the one who works can say with a call which points it is for. */
	private namePoints(): string | undefined {
		const { asked } = this.list;
		if (this.named !== undefined || !this.isListed || !asked.length) {
			return undefined;
		}
		if (asked.length === 1) {
			this.worksOn([asked[0].n]);
		}
		this.named = asked.length > 1 ? pointsToName(asked) : '';
		return this.named || undefined;
	}

	/**
	 * Its own word, and no verdict. A call that names no point is for the same ones as the call before it in its part; one that names
	 * all of them says nothing of any. `ofPart`: the AI says it with a call, and not the program.
	 */
	private worksOn(said: readonly number[], ofPart = false): void {
		const { store, list: { points, asked } } = this;
		const on = points.filter(p => said.includes(p.n));
		if (!on.length) {
			return;
		}
		const working = asked.length > 1 && asked.every(p => on.includes(p)) ? [] : on.map(p => `R${p.n}`);
		const { partUnsaid, reqsNow } = store.job;
		if (partUnsaid || !equals(working, reqsNow.working)) {
			store.add({ e: 'req_now', working, ...(partUnsaid && ofPart ? { part: true } : {}) });
		}
		const stage = working.length ? this.stages.get(on[0].n) : undefined;
		if (stage && stage !== store.job.stageNow) {
			store.add({ e: 'stage_now', id: stage });
		}
	}

	/**
	 * The part of the work that begins with this call, by its own word. The same name again is the same part. UI-272: one that
	 * names no points is not for those of the part before it. What is told beside the result of the call: the question for them.
	 */
	private beginPart(said: string | undefined, on: readonly number[]): string | undefined {
		const { store, store: { job: { parts, partNow } }, list: { points } } = this;
		const title = said && this.host.mask(said);
		if (!title || partNow !== undefined && parts[partNow].title === title) {
			return undefined;
		}
		// (it can name them only when it has read their numbers)
		const unsaid = !!this.named && !points.some(p => on.includes(p.n));
		const isAsked = unsaid && !this.askedParts.has(title);
		store.add({ e: 'part', id: `P${parts.length + 1}`, title, ...(unsaid ? { unsaid } : {}) });
		if (!isAsked) {
			return undefined;
		}
		this.askedParts.add(title);
		return askPoints(title);
	}

	/** The look tries these cases now. */
	private checks(cases: readonly string[]): void {
		const { store, list } = this;
		const checking = [...new Set(cases.map(c => `R${list.caseOf(c)!.point.n}`))];
		if (!equals(checking, store.job.reqsNow.checking)) {
			store.add({ e: 'req_now', checking });
		}
	}

	/** A command of the look begins: the page has it with the cases it is for. What it gives back says that it is over. */
	private tries(command: string, cases: readonly string[], isProof = false): (printed?: readonly string[], notRun?: string) => void {
		const { store, attempt, host } = this;
		this.noteList(isProof ? cases.map(id => ({ id, proof: command })) : []);
		if (cases.length) {
			this.checks(cases);
		}
		const at = { e: 'look_try' as const, on: STEP, n: attempt.n, no: (attempt.tries?.length ?? 0) + 1, command: host.mask(command) };
		const started = Date.now();
		const ids = (of: readonly string[]) => [...new Set(of)].map(c => this.caseId(c));
		store.add({ ...at, cases: ids(cases) });
		return (printed = [], notRun) => { store.add({ ...at, cases: ids([...cases, ...printed]), ms: Date.now() - started, ...(notRun ? { notRun: host.mask(notRun) } : {}) }); };
	}

	/** What the attempt changed so far. */
	private async noteChanges(): Promise<void> {
		const { attempt, host } = this;
		const paths = [...this.changedNow];
		this.noted = { files: paths.length, at: Date.now() };
		if (!paths.length) {
			return;
		}
		const files: IJobFile[] = attempt.before && host.points
			? (await host.points.since(attempt.before, paths)).map(f => ({ path: f.path, change: f.before === undefined ? 'created' : f.after === undefined ? 'deleted' : 'changed' }))
			: paths.map(path => ({ path, change: 'changed' }));
		if (JSON.stringify(files) !== JSON.stringify(attempt.files)) {
			this.store.add({ e: 'changed', on: STEP, n: attempt.n, files });
		}
	}

	// ----- the answer -----

	/** A reply without a tool call: the final answer, or what the model reads then. */
	private async answered(text: string, token: CancellationToken, canGoOn: boolean): Promise<string | undefined | IAgentAnswerReply> {
		if (!text.trim()) {
			return undefined;
		}
		const { answerTool } = this.host.options;
		let given = text;
		let value: { readonly value: unknown } | undefined;
		if (answerTool) {
			const parsed = parseJsonAnswer(text);
			const got = parsed.error === undefined ? await this.worker.invokeTool({ id: `${TASK}/form/${this.unformed}`, name: answerTool, args: { answer: parsed.value } }, token) : undefined;
			if (got?.final) {
				value = { value: parsed.value };
				given = JSON.stringify(parsed.value, null, 2);
			} else if (++this.unformed <= 2) {
				return this.say(`${got?.text ?? `Your answer was not accepted: ${parsed.error}.`} Give it by calling ${answerTool}.`);
			}
		}
		const say = await this.finished(given, token, value, canGoOn);
		this.answer = say === undefined ? value ?? this.answer : this.answer;
		return say === undefined ? undefined : this.say(say);
	}

	private say(text: string): IAgentAnswerReply {
		return { retry: withLanguageRule(text, this.host.loop.languageRule), backToTools: true };
	}

	/** The AI says that it is finished. A text: what goes back to it, once. */
	private async finished(text: string, token: CancellationToken, answer?: { readonly value: unknown }, canGoOn = true): Promise<string | undefined> {
		const { store } = this;
		// (what it was asked about its own results changes nothing: the answer it gave before stands, and its reasons are told to the look)
		const why = this.shown && !this.look && this.text ? staysWhy(text) : undefined;
		if (why !== undefined && this.shown) {
			this.shown = { ...this.shown, why };
			text = this.text;
		}
		this.text = text;
		await this.noteChanges();
		const shown = await this.leftByTries(token, canGoOn) ?? await this.byOwnResults(text, token, canGoOn);
		this.inHand = shown === undefined ? undefined : { text, answer };
		if (shown !== undefined) {
			return shown;
		}
		store.add({ e: 'report', on: STEP, n: this.attempt.n, by: 'text', text: this.host.mask(text) });
		store.add({ e: 'step_state', id: STEP, state: 'checking' });
		store.add({ e: 'checking', on: STEP, n: this.attempt.n });
		if (this.look) {
			// (what it reads after the corrections was written after them)
			await this.keepItsFiles();
			await this.lookAgain(this.look, token);
			return undefined;
		}
		if (this.looked) {
			return undefined;
		}
		this.looked = true;
		await this.keepItsFiles();
		const first = await this.lookOnce(text, token);
		if (!first) {
			return undefined;
		}
		const look = this.look = first.findings.length ? first : await this.withUnchecked(first, text, token);
		this.noteLook(look, token.isCancellationRequested);
		if (token.isCancellationRequested) {
			return undefined;
		}
		if (!look.findings.length) {
			this.judge('continue', 'progress', look.verdict.right.size ? `All ${look.verdict.right.size} cases that could be tried are right` : 'The check says of no case that it is right or wrong');
			return undefined;
		}
		const message = findingsMessage(look.findings, look.list, !!this.host.runCheck);
		this.judge('retry', 'partial', `Not as it was asked for: ${inOneLine(look.findings.map(f => f.what || f.seen))}`, message);
		this.beginAttempt('retry');
		this.beginCorrections();
		this.worksOn(look.findings.map(f => look.list.caseOf(f.id)!.point.n));
		return message;
	}

	/** What the look says neither of: right or wrong. By its number, and why. */
	private unchecked({ list, verdict, findings, older }: ILook): Map<string, string> {
		return new Map(list.ids().filter(id => !this.isOut.has(id) && !older.has(id) && !verdict.right.has(id) && !findings.some(f => f.id === id)).map(id => [id, verdict.notTried.find(x => x.id === id)?.why || SAYS_NOTHING]));
	}

	/**
	 * AI-147: nothing is wrong, so there are no corrections after which the cases nobody could check are tried once more (AI-132):
	 * that happens right away. (Seen in a real run: of 17 cases the first look could not check, 15 were shown by the second one.)
	 * What is wrong goes back to the one who did the work. The others are tried after his corrections, then on the work as it is.
	 */
	private async withUnchecked(look: ILook, text: string, token: CancellationToken): Promise<ILook> {
		const second = await this.lookOnceMore([...this.unchecked(look)].map(([id, says]) => ({ id, says, isUnchecked: true })), text, token);
		const now = [...second ?? []];
		const findings = now.flatMap(([id, { is, why = '', evidence }]): IFinding[] => is === 'wrong' ? [{ id, what: why, seen: evidence?.quote ?? '' }] : []);
		if (findings.length) {
			return { ...look, findings };
		}
		const shown = new Map(now.flatMap(([id, { is, evidence }]) => is === 'right' && evidence ? [[id, evidence] as const] : []));
		return {
			...look, evidence: new Map([...look.evidence, ...shown]), thought: look.thought.filter(f => !shown.has(f.id)),
			verdict: { ...look.verdict, right: new Map([...look.verdict.right, ...[...shown].map(([id, e]) => [id, e.quote] as const)]), notTried: look.verdict.notTried.filter(x => !shown.has(x.id)) }
		};
	}

	/** AI-83: before anybody tries the work, once: what its own last results show not to be as asked goes back to it. The look is told of it too. */
	private async byOwnResults(answer: string, token: CancellationToken, canGoOn: boolean): Promise<string | undefined> {
		const { host, list, ownResults: results } = this;
		if (!results.any || this.shown || this.looked || !host.runCheck || !(this.changedNow.size || this.did.length) || this.budget.isShort) {
			return undefined;
		}
		await this.listing;
		let found: readonly INotAsAsked[] | undefined;
		if (list.isWritten && !token.isCancellationRequested) {
			await this.aside(OWN, 'read what its own last results show', { systemPrompt: OWN_RESULTS_PROMPT, userMessage: ownResultsRequest({ message: host.userMessage, points: list.asked, results, answer, language: host.language }), tools: [], maxSteps: 2 }, {
				invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
				onAnswer: reply => (found = readNotAsAsked(reply, list.asked, results, answer)) ? undefined : 'Reply with the JSON only.'
			}, () => found ? undefined : 'Its reply could not be read', token);
		}
		this.shown = { found: found ?? [], at: results.count };
		if (!found?.length || !canGoOn || token.isCancellationRequested) {
			return undefined;
		}
		const message = notAsAskedMessage(found, host.options.answerTool);
		const points = [...new Set(found.map(f => f.n))];
		this.noteTold(`AnyAgent told the AI: ${oneLine(message)}`, `Its own last results show something else: ${points.map(n => `R${n}`).join(', ')}`);
		this.worksOn(points);
		return message;
	}

	/** AI-89: where a run that repeats itself would end. Only a clear "no" ends it; it is asked again at the next stall. */
	private async getsFurther(): Promise<boolean> {
		const { host } = this;
		let is: ReturnType<typeof readGetsFurther>;
		await this.aside(FURTHER, 'see whether the work still gets further', { systemPrompt: GETS_FURTHER_PROMPT, userMessage: this.lastCalls.request(host.userMessage), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (is = readGetsFurther(reply)) ? undefined : 'Reply with the JSON only.'
		}, () => is ? undefined : 'Its reply could not be read', this.token);
		return is?.further !== false;
	}

	private judge(decision: 'continue' | 'retry', progress: 'progress' | 'partial', why: string, next?: string): void {
		this.store.add({ e: 'judge', on: STEP, n: this.attempt.n, by: 'rule', progress, decision, why: this.host.mask(why), ...(next ? { next: this.host.mask(next) } : {}) });
	}

	// ----- the look at the finished work -----

	/** Undefined: it came to nothing (`notLooked` says why). */
	private async lookOnce(text: string, token: CancellationToken, open?: readonly IOpenAgain[]): Promise<ILook | undefined> {
		const { host, store, budget, documents } = this;
		const limit = budget.reached();
		if (limit === 'token_budget' || limit === 'timeout') {
			this.notLooked = open ? this.notLooked : describeStopReason(limit);
			return undefined;
		}
		await this.listing;
		const list = open ? this.list.only(open.map(o => o.id)) : this.list;
		const commands = !!host.runCheck;
		const unsaid = open || list.isWritten ? undefined : new Unsaid(host.request, list);
		/** Something was written into the list in this turn. */
		let wrote = false;
		const tools = [...host.readTools, ...lookTools({ commands, told: !!unsaid, shell: host.shell, programs: host.programs })].filter(t => !open || t.name !== LIST_POINTS_TOOL);
		const what = open ? open.every(o => o.isUnchecked) ? 'try again what could not be checked' : 'try again what is not shown to be right after the corrections' : 'try the finished work';
		const [who, turns] = open ? [SECOND, SECOND_LOOK_TURNS] : [LOOK, LOOK_TURNS];
		const place: IJobPlace = { role: 'verifier', task: TASK, step: STEP, attempt: this.attempt.n };
		const screen = host.worker(who, 'verifier');
		const ids = new Map<IAgentToolCall, IAgentToolCall>();
		const own = (call: IAgentToolCall) => {
			let c = ids.get(call);
			if (!c) {
				ids.set(call, c = { ...call, id: this.newId(who, call.id) });
			}
			return c;
		};
		let verdict: IVerdict | undefined;
		let findings: IFinding[] = [];
		let answers = 0;
		let problem = '';
		/** What its commands printed. */
		const outputs: IOutput[] = [];
		/** AI-85: every call of its own, with what came out. */
		const calls: ILookCall[] = [];
		const proofs = new Map<string, IProofRun | undefined>();
		const toldBare = new Set<string>();
		const givenAgain = new Set<string>();
		const askedProof = new Set<string>();
		let isOldAsked = false;
		let isOld = false;
		let isBrokenAsked = false;
		/** What somebody who did not try them says of the cases that were called right; `of`: what he read. */
		const compared = new Map<string, { readonly of: string; readonly doubt?: IDoubt; /** Both results, when a command of his own ran the old files too. */ readonly both?: string; /** What he says of the case now. */ readonly isLast?: boolean }>();
		/** The cases called right that are not, or that nobody saw. It is told of each once, and may show that it is right all the same. */
		let doubts: readonly IDoubt[] = [];
		const told = new Set<string>();
		let isProgram = false;
		const printedBy = new Map<ILookCall, ReturnType<typeof printedOf>>();
		const isFact = (id: string) => !isProgram || !!list.caseOf(id)!.case.inFiles;
		/** AI-85: what shows a verdict, or why nothing does. */
		const shownFor = (id: string, shown: IShown | undefined, isRight: boolean): IEvidence | string => evidenceFor(shown, calls, {
			isFact: isFact(id), isRight, of: id, texts: textsNamed(list.caseOf(id)!.case.text),
			printed: c => {
				const all = printedBy.get(c) ?? printedOf([{ text: c.text, old: c.old, ...(c.isCommand ? { command: c.what } : {}) }], list);
				printedBy.set(c, all);
				return all.get(id)?.at(-1)?.now;
			}
		});
		const evidence = new Map<string, IEvidence>();
		const logged = new Set<string>();
		/** AI-107: the command it tries now, for one that may hang. */
		const silent = new SilentTry<IAgentToolOutcome>();
		const orSilent = (r: SilentOr<IAgentToolOutcome>): IAgentToolOutcome => r.silent ? { text: mayHangText(r.silent) } : r.result;
		let isCheckAsked = !!open;
		/** AI-142: it was told to stop because of its limit, and can still run something. */
		let isToldToStop = false;
		/** What the one who reads the changes found, until the look was told. */
		let suspects: readonly ISuspect[] = [];
		let mostAnswers = LOOK_ANSWERS;
		const tellSuspects = () => {
			const now = suspects.map(s => ({ ...s, id: list.suspect(s).id }));
			suspects = [];
			mostAnswers += now.length ? 1 : 0;
			return now.length ? suspectsText(now, !verdict) : undefined;
		};
		/** AI-123: a reply could not be read, or only parts of it: the others are asked for in small parts. `failed`: so many in a row brought nothing. */
		const parts = { is: false, size: LOOK_PART, failed: 0, asked: 0 };
		const nextPart = (missing: readonly string[], reply: string | undefined, broken: readonly string[] = []): string | undefined => {
			if (parts.failed) {
				parts.size = Math.max(1, Math.ceil(LOOK_PART / 2 ** (parts.failed - 1)));
			}
			if (!missing.length || parts.failed >= LOOK_ANSWERS || parts.asked >= LOOK_ANSWERS + 2 * Math.ceil(list.ids().length / LOOK_PART)) {
				return undefined;
			}
			parts.asked++;
			mostAnswers++;
			return partAgain({ ids: missing.slice(0, parts.size), isLast: !open && missing.length <= parts.size, broken, printed: printedOf(outputs, list), reply });
		};
		/** AI-121: the old program runs beside the new one only when there is something it can show. */
		const needsOld = () => !!open || findings.length > 0 || list.points.some(p => p.cases.some(c => c.asBefore || c.suspect || c.fault));
		const readStop = new CancellationTokenSource(token);
		let reading: Promise<void> = Promise.resolve();
		const startedAt = Date.now();
		// (what the other one ran is told, but shows nothing here: the look has to see it itself)
		const ranBefore = this.slow.list;
		this.slow = new SlowCommands();
		store.add({ e: 'asks', role: 'verifier', what, task: TASK, on: STEP });
		const { loop } = host;
		let r: IAgentLoopResult | undefined;
		try {
			const changes = await this.allChanges();
			isOld = changes.some(c => c.before !== undefined);
			let hasOld = commands && isOld;
			const diff = diffsText(changes, DIFF_CHARS);
			const inProject = changes.map(c => ({ ...c, path: this.inProject(c.path) }));
			// (there is no last line of a decision in a text, and nobody calls it)
			isProgram = (inProject.length ? inProject : this.changedSoFar().paths.map(path => ({ path: this.inProject(path) }))).some(isCode);
			const more = open ? undefined : pointsOfChanges(inProject, isProgram);
			if (more) {
				list.add(more, []);
			}
			if (isProgram && !open) {
				reading = this.readChanges(diff, readStop.token).then(found => {
					suspects = found ?? [];
					if (found) {
						store.add({ e: 'note', progress: true, text: host.mask(suspectsNote(found)) });
					}
					if (commands && inProject.some(c => c.before !== undefined && isCode(c))) {
						store.add({ e: 'note', text: found ? REST_WAS_READ : REST_NOT_READ });
					}
				});
			}
			const time = budget.timeLeftMs();
			r = await runAgentLoop(host.transport, {
				provider: host.provider, effort: loop.effort, reach: loop.reach, userImages: loop.userImages, maxInputChars: loop.maxInputChars, toolResultLimit: loop.toolResultLimit,
				systemPrompt: `${loop.systemPrompt}\n\n${lookPrompt(commands, !!open)}`,
				userMessage: lookRequest({ message: host.userMessage, rules: host.rules, known: this.known, diff, did: this.did, ...(commands ? { ran: ranBefore } : { answer: text }), list: open || list.isWritten ? list.text() : undefined, ...(open ? { again: againText(open, await this.corrections()) } : this.shown?.found.length ? { shown: shownBefore(this.shown.found, this.shown.at === this.ownResults.count, this.shown.why) } : {}), language: host.language }),
				tools, keepsThoughts: true, maxSteps: turns, ...(time !== undefined ? { timeLimitMs: time } : {}),
				compactOlderToolResults: { keepRecent: Infinity, maxChars: Infinity, leftOut: leftOutOfLook },
				longRun: { contextTokens: loop.longRun?.contextTokens, wrapUp: { fraction: 0.85, reserveSteps: 3, toolsOffAtStepsLeft: 1 } },
				languageRule: 'Reply with the JSON only, as described at the start.'
			}, {
				stepLimit: back => turns + answers * LOOK_TURNS_AGAIN + silent.asked + back,
				tokenLimit: () => budget.tokenLimitFor(who),
				invokeTool: async (sent, t) => {
					const call = own(sent);
					if (call.name === LIST_POINTS_TOOL && !open) {
						const got = list.add(call.args, documents, list.isWritten);
						if (!got.isError) {
							unsaid?.read(call.args);
							wrote = true;
						}
						return got;
					}
					if (call.name === TRY_COMMAND_TOOL && host.runCheck) {
						if (!open && !list.isWritten) {
							return { text: LIST_FIRST, isError: true };
						}
						const several = commandsOf(call.args);
						const command = atOnce(several, !isWindows);
						if (!command) {
							return { text: 'There is no "command".', isError: true };
						}
						const goesOn = goesOnOf(command);
						if (silent.isRunning) {
							return goesOn === undefined ? { text: STILL_RUNS, isError: true } : orSilent(await silent.goOn(goesOn));
						}
						if (goesOn !== undefined) {
							return { text: NOTHING_RUNS, isError: true };
						}
						const seconds = Math.min(TRY_SECONDS.most, secondsFor(Math.max(1, Number(call.args.seconds) || TRY_SECONDS.usual), several));
						const before = call.args.before === true || call.args.before === 'true';
						const earlier = before ? undefined : calls.find(c => c.isCommand && c.what === command);
						const had = earlier && this.slow.again(command);
						if (had !== undefined) {
							return { text: `call ${earlier!.no} gave this:\n${had}` };
						}
						return orSilent(await silent.begin(async () => {
							const at = Date.now();
							let isNew = false;
							const [old, ran] = await this.alone(async () => {
								isNew = !needsOld();
								const over = this.tries(command, casesNamed(command).filter(c => list.caseOf(c) && !list.caseOf(c)!.case.suspect));
								const old = before && hasOld && !isNew ? await this.tryBefore(command, text, seconds, t, silent) : undefined;
								if (typeof old === 'string') {
									over([], old.startsWith(STOPPED_ON_OLD) ? STOPPED_ON_OLD : old);
									return [old, undefined] as const;
								}
								if (old) {
									await this.temporary.makeRoom(command);
								}
								// (a slow one that ran on the finished work before does not run there again, but for what it builds)
								const known = old && !old.built.length ? this.slow.outputOf(command) : undefined;
								const ran: ITried | undefined = t.isCancellationRequested ? undefined : known !== undefined ? { ...calls.findLast(c => c.isCommand && c.what === command), text: known, plain: known, built: [] } : await this.tryOut(command, text, seconds, t, false, silent);
								over(ran && !ran.isError ? [...printedOf([{ text: ran.plain, old: old?.plain, command }], list).keys()] : [], ran?.isError ? ran.plain : undefined);
								const left = (old?.built ?? []).filter(f => !ran?.built.includes(f));
								if (left.length) {
									store.add({ e: 'note', text: host.mask(`A try on the files from before the work built ${someNames(left)} from them. Build the program again before you use it.`) });
								}
								return [old, ran && left.length ? { ...ran, text: `${ran.text}\n(${someNames(left)} ${left.length === 1 ? 'is' : 'are'} built from the old files now. Build the finished work again before you try anything else.)` } : ran] as const;
							});
							if (typeof old === 'string' || !ran) {
								hasOld &&= old !== NO_COPY;
								return { text: typeof old === 'string' ? old : '', isError: true };
							}
							if (ran.isError) {
								return { text: `${before && !old ? isNew ? NO_NEED_OF_OLD : ONLY_NOW : ''}${ran.text}`, isError: true };
							}
							const until = Date.now();
							const files = filesRead(command);
							const isRun = runsSomething(command);
							const there = isRun ? await this.wasThere(command, at, text, t) : undefined;
							const of = !isRun && areLeft(files) ? await this.writtenBy(files, calls, t) : {};
							const no = calls.length + 1;
							calls.push({ no, what: command, isCommand: true, runs: isRun || !!of.from, text: ran.plain, at, ms: ran.ms ?? until - at, until, seconds, ...(old ? { old: old.plain } : {}), ...(ran.code !== undefined ? { code: ran.code } : {}), ...(ran.failed ? { failed: ran.failed } : {}), ...(ran.failed ? { isPart: hasToPass(command, host.userMessage) ? 'numbered' as const : 'any' as const } : {}), ...(ran.changes ? { changes: true } : {}), ...(there ? { had: there } : {}), ...of });
							outputs.push({ text: ran.plain, command, no, ...(ran.failed ? { stopped: ran.failed } : {}), ...(old ? { old: old.plain, but: old.but } : {}) });
							return { text: `call ${no}:\n${old ? bothOutputs(old, ran, list, command) : `${before ? isNew ? NO_NEED_OF_OLD : ONLY_NOW : ''}${ran.text}`}${ownWordsText({ text: ran.plain, command, ...(old ? { old: old.plain } : {}) }, list)}` };
						}));
					}
					if (!host.readTools.some(x => x.name === call.name)) {
						return { text: `There is no tool ${call.name} here.`, isError: true };
					}
					if (silent.isRunning) {
						return { text: STILL_RUNS, isError: true };
					}
					const at = Date.now();
					const read = await host.read(call, t);
					if (!commands || read.isError || read.blocked) {
						return read;
					}
					const files = typeof call.args.path === 'string' ? [{ folders: [], path: call.args.path }] : [];
					const picture = call.name === LOOK_AT_IMAGE_TOOL ? String(call.args.path ?? '') : undefined;
					const of = picture !== undefined || areLeft(files) ? await this.writtenBy(files, calls, t) : {};
					const failed = picture === undefined || of.from ? undefined : 'no command of yours made this picture';
					const no = calls.length + 1;
					calls.push({ no, what: `${call.name.replace(/^anyagent_/, '')} ${Object.values(call.args).map(String).join(' ')}`, isCommand: false, runs: !!of.from, text: lookedAt(read.text), at, ms: Date.now() - at, tool: call.name, args: call.args, ...(picture !== undefined ? { picture } : {}), ...(failed ? { failed } : {}), ...of });
					return { ...read, text: `call ${no}${failed ? ` (it shows only what stands in the file, nothing of what the work does: ${failed})` : ''}:\n${read.text}` };
				},
				onEvent: ev => {
					if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, who, ev.model);
					}
					if (ev.kind === 'notice' && [wrapUpNotice('steps'), TOOLS_OFF_NOTICE].includes(ev.text)) {
						isToldToStop = ev.text !== TOOLS_OFF_NOTICE;
					}
					screen.onEvent(ev.kind === 'tool_call' || ev.kind === 'tool_result' || ev.kind === 'sent_back' ? { ...ev, call: own(ev.call) } : ev, place);
				},
				onWriting: reply => screen.onWriting?.(reply, place),
				onTurnEnd: async () => {
					const { size } = list;
					const ask = wrote ? unsaid?.ask() : undefined;
					wrote = false;
					// (what nobody accounted for went in with the words of the user: it has to try that too)
					return { say: [ask ?? (list.size > size ? `Your list now:\n${list.text()}` : undefined), tellSuspects()].filter(t => !!t).join('\n\n') || undefined };
				},
				onAnswer: async (reply, { stepsLeft }, t) => {
					answers++;
					const withSteps = (ask: string) => commands && isToldToStop && stepsLeft !== undefined ? `${ask}\n\n${mayRunAgain(stepsLeft + LOOK_TURNS_AGAIN - 1)}` : ask;
					await silent.end();
					if (!open && !list.isWritten) {
						problem = 'it wrote no list of what was asked for';
						return answers < mostAnswers ? LIST_FIRST : undefined;
					}
					const now = readVerdict(reply, list);
					if (typeof now === 'string' || now.isPartly || now.broken.length) {
						// AI-123: as it came, for whoever has to find out why (the run log only)
						screen.onEvent({ kind: 'notice', text: host.mask(`This reply of the check could not be read${typeof now === 'string' ? '' : ' as a whole'}:\n${reply.trim() ? cutMiddle(reply, UNREAD_CHARS) : '(it was empty)'}`) }, place);
					}
					const without = () => verdict ? withoutVerdict(verdict, list) : list.ids();
					if (typeof now === 'string') {
						problem = now;
						const missing = without();
						if (!missing.length) {
							return answers < mostAnswers ? `${now} ${lookReply(commands)}` : undefined;
						}
						parts.is = true;
						parts.failed++;
						return nextPart(missing, lookReply(commands));
					}
					const before = without().length;
					const suspected = withoutVerdict(verdict ?? now, list).filter(id => list.caseOf(id)!.case.suspect);
					const asked = [...findings.filter(f => !f.evidence).map(f => f.id), ...suspected].filter(id => !now.says.has(id));
					// (the second one was asked for nothing else)
					for (const { what, ...w } of open ? [] : now.beside) {
						now.wrong.push({ ...w, what, id: list.also(what, asked) });
					}
					for (const [i, w] of now.wrong.entries()) {
						const of = list.caseOf(w.id)!.case;
						if (of.suspect) {
							const what = placeOf(of, w.what);
							now.wrong[i] = { ...w, what };
							list.isFault(w.id, what || w.seen);
						}
					}
					const read = verdict = laterVerdict(verdict, now);
					// (a proof that only reads says nothing of what the work does, now or after the corrections)
					findings = (await this.proven(read.wrong, text, proofs, calls, t)).map(f => f.evidence && !f.evidence.call.runs && !isFact(f.id) ? { ...f, proof: undefined, output: undefined, evidence: undefined, noProof: 'it only reads, and this is about what the work does' } : f).map(f => {
						const by = !commands || f.evidence ? undefined : shownFor(f.id, f.shown, false);
						return typeof by === 'object' ? { ...f, evidence: by } : f;
					});
					const shownBy = new Map(commands ? [...read.right.keys()].map(id => [id, shownFor(id, read.shown?.get(id), true)] as const) : []);
					// (a proof is put right once. After that the finding goes back without one, and whether it is right then is not checked)
					const noProof = findings.filter(f => f.noProof && !f.evidence && !askedProof.has(f.id));
					// AI-94: asked once for the entries that are no JSON, with one more answer: it takes none from what is asked of the others
					const broken = isBrokenAsked ? [] : now.broken;
					isBrokenAsked ||= broken.length > 0;
					mostAnswers += broken.length ? 1 : 0;
					const missing = withoutVerdict(read, list);
					parts.is ||= !!now.isPartly || now.broken.length > 0 && missing.length > LOOK_PART;
					parts.failed = !parts.is || !missing.length || missing.length < before ? 0 : parts.failed + 1;
					// (everything else is asked when nothing is missing any more)
					const part = parts.is && !t.isCancellationRequested ? nextPart(missing, now.isPartly || now.broken.length ? lookReply(commands) : undefined, broken) : undefined;
					if (part === undefined) {
						noProof.forEach(f => askedProof.add(f.id));
					}
					const printed = printedOf(outputs, list);
					const of = (id: string) => {
						const by = shownBy.get(id);
						return seenOf(read.right.get(id), printed.get(id), typeof by === 'object' ? by.quote : undefined);
					};
					// (AI-112: whoever compared saw nothing in this line, and he gives it again: that is read once more, and does not have to run again)
					const again = new Set([...now.right.keys()].filter(id => { const c = compared.get(id); return !!c?.doubt && c.doubt.other === undefined && c.of === of(id) && !givenAgain.has(id); }));
					again.forEach(id => givenAgain.add(id));
					// (what nothing shows yet counts for nothing: it is asked for first)
					const fresh = new Map([...read.right].filter(([id]) => (compared.get(id)?.of !== of(id) || again.has(id)) && (!commands || typeof shownBy.get(id) === 'object')));
					const commandOf = (no: number) => {
						const call = calls.find(c => c.no === no && c.isCommand);
						return call && { what: call.what, before: neededBefore(call, calls).map(c => c.what), printed: call.text };
					};
					const lines = new Map([...shownBy].flatMap(([id, by]) => typeof by === 'object' && by.call.picture === undefined ? [[id, { ...bothOf(by), ...(by.call.isCommand ? { no: by.call.no, ...(by.call.failed ? { stopped: by.call.failed } : {}) } : {}) }] as const] : []));
					const [says] = await Promise.all([this.compare(fresh, list, printed, { changed: this.changedSoFar().paths, hasOld: isOld, shown: lines, commandOf }, t), reading, commands && !open ? this.onOldFiles(findings, list, calls, text, t) : undefined]);
					const say = part === undefined ? tellSuspects() : undefined;
					says.forEach((said, id) => compared.set(id, { of: of(id), ...said }));
					compared.forEach((c, id) => compared.set(id, { ...c, isLast: c.of === of(id) }));
					// (without commands nothing can come out: that is said once, of the whole work)
					const all = [...read.right.keys()].flatMap(id => compared.get(id)?.doubt ?? []);
					doubts = all.filter(d => commands || d.other !== undefined);
					// AI-132: a verdict that does not count, and why, for whoever has to find out later (the run log only)
					const refused = !commands ? [] : [
						...findings.filter(f => !f.evidence).map(f => ({ id: f.id, is: 'wrong', shown: f.shown, why: f.noProof ?? shownFor(f.id, f.shown, false) })),
						...[...shownBy].map(([id, why]) => ({ id, is: 'right', shown: read.shown?.get(id), why })),
						...doubts.map(d => ({ id: d.id, is: 'right', shown: read.shown?.get(d.id), why: d.other === undefined ? 'whoever compared did not see the case in this line' : `whoever compared reads something else in it: ${d.other}` }))
					].flatMap(({ why, ...v }) => typeof why === 'string' ? [notCounted({ ...v, why })] : []).filter(l => !logged.has(l));
					if (refused.length) {
						refused.forEach(l => logged.add(l));
						screen.onEvent({ kind: 'notice', text: host.mask(`These verdicts of the check do not count:\n${refused.join('\n')}`) }, place);
					}
					this.onlyRead = open ? this.onlyRead : !commands && (doubts.length < all.length || read.notTried.length > 0);
					if (part !== undefined && !t.isCancellationRequested) {
						return withSteps(part);
					}
					if (answers >= mostAnswers || t.isCancellationRequested) {
						return undefined;
					}
					const kind = (d: IDoubt) => `${d.id} ${d.other === undefined ? 'unseen' : 'other'}`;
					const ask = doubts.filter(d => !told.has(kind(d)));
					ask.forEach(d => told.add(kind(d)));
					// (each once: what still has nothing that shows it then is not checked)
					const bare = !commands ? [] : [
						...findings.filter(f => !f.evidence && !noProof.includes(f)).map(f => ({ id: f.id, why: shownFor(f.id, f.shown, false) })), ...[...shownBy].map(([id, why]) => ({ id, why }))
					].flatMap(({ id, why }) => typeof why === 'string' && !toldBare.has(id) ? [{ id, why, fault: list.caseOf(id)!.case.fault }] : []);
					[...bare, ...noProof].forEach(b => toldBare.add(b.id));
					const seenAsk = ask.filter(d => d.other !== undefined || !bare.some(b => b.id === d.id));
					// (what the work does was not seen: then its own check has to run here, once)
					const unseen = [...missing, ...read.notTried.map(x => x.id), ...findings.filter(f => !f.evidence).map(f => f.id), ...[...shownBy].flatMap(([id, why]) => typeof why === 'string' ? [id] : [])];
					const check = commands && !isCheckAsked && unseen.some(id => !isFact(id)) ? checkOf(ranBefore, calls) : undefined;
					isCheckAsked ||= !!check;
					mostAnswers += check ? 1 : 0;
					const older = !commands || !isOld || open || isOldAsked ? '' : beforeToo(findings.flatMap(f => list.caseOf(f.id)!.case.fault && f.evidence && !f.before && this.olds.get(f.evidence.call.what) === undefined ? [{ id: f.id, what: f.what }] : []));
					isOldAsked ||= !!older;
					mostAnswers += older ? 1 : 0;
					return older || say || broken.length || missing.length || noProof.length || seenAsk.length || bare.length || check ? withSteps(verdictAgain({ missing, broken, noProof, doubts: seenAsk, suspects: say, bare, check, printed, older })) : undefined;
				}
			}, token);
		} finally {
			readStop.cancel();
			// (whoever reads waits for the end of what is tried)
			await silent.end();
			await reading;
			readStop.dispose();
			screen.dispose();
			this.checks([]);
			// (it may also end in the middle of what it was asked once more)
			const error = token.isCancellationRequested || verdict && r?.stopReason === 'done' ? undefined : host.mask(errorAsReason(r?.error) || (verdict ? '' : problem) || (r ? describeStopReason(r.stopReason) : 'It could not begin'));
			store.add({ e: 'use', role: 'verifier', what, task: TASK, on: STEP, model: host.provider.model, calls: r?.steps ?? 0, ...tokensOf(r?.usage), ms: Date.now() - startedAt, ...(error ? { error } : {}) });
			if (!verdict && parts.is && !open && !token.isCancellationRequested) {
				// AI-123: it did try the work: the user reads of each case that it is not checked, and what came out
				verdict = { right: new Map(), wrong: [], notTried: [] };
			}
			this.notLooked = open ? this.notLooked : verdict ? undefined : error;
			if (verdict && commands) {
				// (its own words why: the user may have to put that right)
				verdict = { ...verdict, notTried: verdict.notTried.map(x => ({ id: x.id, why: x.why && `${COULD_NOT}${x.why.replace(/^(?:it )?could not be tried(?:,? because\b|[:,])?\s*/i, '')}` })) };
			}
			if (verdict && parts.is && !token.isCancellationRequested) {
				const [printed, ended] = [printedOf(outputs, list), r?.stopReason === 'done' ? undefined : error];
				verdict = { ...verdict, notTried: [...verdict.notTried, ...withoutVerdict(verdict, list).map(id => ({ id, why: host.mask(unreadWhy(id, printed, ended)) }))] };
			} else if (verdict && error) {
				verdict = { ...verdict, notTried: [...verdict.notTried, ...withoutVerdict(verdict, list).map(id => ({ id, why: `The check ended before it came to this: ${error}` }))] };
			}
			this.settleSuspects(list, verdict, id => {
				const by = shownFor(id, verdict?.shown?.get(id), true);
				return typeof by === 'object' ? by.quote : undefined;
			});
			if (verdict) {
				const isIn = (id: string) => !!list.caseOf(id);
				verdict = { ...verdict, right: new Map([...verdict.right].filter(([id]) => isIn(id))), notTried: verdict.notTried.filter(x => isIn(x.id)) };
				doubts = doubts.filter(d => isIn(d.id));
				findings = findings.filter(f => isIn(f.id));
			}
		}
		if (unsaid) {
			this.noteLeft(unsaid);
		}
		if (!verdict) {
			return undefined;
		}
		let thought: readonly IFinding[] = [];
		if (commands) {
			// AI-85: only what somebody saw counts, for both. What he thinks is wrong is told to the user all the same
			const { right } = verdict;
			const bare = new Map([...right.keys()].flatMap(id => {
				const by = shownFor(id, verdict!.shown?.get(id), true);
				if (typeof by === 'object') {
					const both = compared.get(id)?.both;
					evidence.set(id, both ? { ...by, quote: both } : by);
					return [];
				}
				const was = this.shown?.found.filter(f => f.n === list.caseOf(id)!.point.n).map(f => f.line) ?? [];
				return [[id, token.isCancellationRequested ? STOPPED : `${NOT_SHOWN}${was.length ? `. The results of the work showed: ${oneLine(was.join('; '), 300)}` : ''}`] as const];
			}));
			const maybe = findings.filter(f => !f.evidence);
			findings = findings.filter(f => f.evidence);
			thought = maybe.filter((f, i) => !findings.some(x => x.id === f.id) && maybe.findIndex(x => x.id === f.id) === i);
			verdict = { ...notSeen(verdict, bare), wrong: verdict.wrong.filter(w => findings.some(f => f.id === w.id)) };
			verdict = { ...verdict, notTried: [...verdict.notTried, ...thought.map(f => ({ id: f.id, why: this.maybe(f) }))] };
		}
		if (token.isCancellationRequested) {
			// (in the middle: what a command showed counts, and what was compared without a doubt)
			const unsure = [...verdict.right.keys()].filter(id => !compared.get(id)?.isLast || compared.get(id)!.doubt);
			return { list, verdict: notSeen(verdict, new Map(unsure.map(id => [id, STOPPED]))), findings: findings.filter(f => f.evidence), evidence, thought, calls, text, older: new Map(), changing: this.changing };
		}
		// something else came out, and it calls that right all the same: the one who did the work judges by the words of the request
		let other = doubts.flatMap((d): IFinding[] => d.other === undefined || !verdict!.right.has(d.id) ? [] : [{ id: d.id, what: d.other, seen: verdict!.right.get(d.id) ?? '', isDoubt: true, evidence: evidence.get(d.id) }]);
		if (commands && !open) {
			// (first of all: a slip of the list is no problem from before the work either. Mostly the one who tried the work calls it
			// right, and only whoever compares it with the list sees another result)
			const now = await this.recount([...findings, ...other], list, verdict, token);
			[findings, other, verdict] = [now.findings.filter(f => !f.isDoubt), now.findings.filter(f => f.isDoubt), now.verdict];
			now.evidence.forEach((e, id) => evidence.set(id, e));
		}
		const older = commands && !open ? await this.wasOlder(findings, list, calls, token) : new Map<string, IOtherProblem>();
		findings = findings.filter(f => !older.has(f.id));
		const unseen = new Map(doubts.filter(d => d.other === undefined).map(({ id }) => [id, list.caseOf(id)!.case.asBefore ? NO_OLD : NOT_SEEN]));
		return { list, verdict: notSeen(verdict, unseen), findings: [...findings, ...other], evidence, thought, calls, text, older, changing: this.changing };
	}

	/** AI-121: what was suspected and is not wrong goes out of the list. The records keep what became of it. The user is told of one that nobody tried. */
	private settleSuspects(list: LookList, verdict: IVerdict | undefined, shownBy: (id: string) => string | undefined): void {
		const { store, host } = this;
		const lines = new Map(list.ids().filter(id => list.caseOf(id)!.case.suspect && verdict?.right.has(id)).map(id => [id, shownBy(id)]));
		for (const c of list.withoutSuspects(new Set(verdict?.wrong.map(w => w.id)))) {
			const why = verdict?.notTried.find(x => x.id === c.id)?.why;
			const line = lines.get(c.id);
			store.add({ e: 'note', ...(line || why ? { progress: true } : {}), text: host.mask(line ? suspectOut(c, `seen: ${oneLine(line, 300)}`) : why ? suspectOut(c, oneLine(why, 300)) : NOT_LOOKED_AT(c)) });
		}
	}

	/** The documents and tickets that belong to the request. */
	private get documents(): readonly IJobSource[] {
		return this.known.filter(k => k.kind === 'file' || k.kind === 'ticket');
	}

	/**
	 * Writes down what was asked for, with its cases, while the work goes on: from the words of the user alone, so nothing
	 * in it is bent to what the work does. It costs no time, and the user sees from the beginning what is looked at in the
	 * end. Never throws: without a list the look writes it.
	 */
	private async writeList(): Promise<void> {
		const { host, store, list } = this;
		const { requirements } = store.job;
		if (requirements.length) {
			// (Continue: the list of the run before is tried again as a whole)
			const { cases } = this.step;
			const counted = new Set(countedCases(this.step).map(c => c.what));
			const [still, facts, out] = [cases.filter(c => c.kind === 'still'), cases.filter(c => c.inFiles), cases.filter(c => c.out && !counted.has(c.what))].map(all => new Set(all.map(c => c.what)));
			list.goesOn(requirements.filter(r => r.state !== 'dropped').map(r => ({
				point: r.quote ?? r.title,
				cases: r.doneWhen.filter(c => !out.has(c)).map(text => ({ text, ...(still.has(text) ? { asBefore: true } : facts.has(text) ? { inFiles: true } : {}) }))
			})));
			return;
		}
		let more = 1;
		let again = 2;
		let written: { readonly complete?: boolean } | undefined;
		const unsaid = new Unsaid(host.request, list);
		const stop = new CancellationTokenSource(this.listStop.token);
		let time: IDisposable | undefined;
		const askUnsaid = () => {
			const question = unsaid.ask();
			time ??= question ? disposableTimeout(() => stop.cancel(), UNSAID_MS) : undefined;
			return question;
		};
		await this.aside(LIST, 'write down what was asked for', {
			systemPrompt: LIST_PROMPT, userMessage: listRequest({ message: host.userMessage, rules: host.rules, known: this.known, language: host.language }), tools: [...host.readTools, ...lookTools({ commands: false, stages: true, told: true })], maxSteps: LIST_TURNS
		}, {
			invokeTool: async (call, t) => {
				if (call.name !== LIST_POINTS_TOOL) {
					return host.readTools.some(x => x.name === call.name) ? host.read({ ...call, id: `${LIST}/${call.id}` }, t) : { text: `There is no tool ${call.name} here.`, isError: true };
				}
				const got = list.add(call.args, this.documents);
				if (got.isError) {
					return { text: got.text, isError: true };
				}
				unsaid.read(call.args);
				written = got;
				return { text: got.text };
			},
			// (he may write it with several calls: he is asked when all of them are in)
			onTurnEnd: async () => {
				const now = written;
				written = undefined;
				const say = now && askUnsaid();
				return say ? { say } : { stop: !!now && (now.complete || !more--) };
			},
			onAnswer: () => list.isWritten ? askUnsaid() : again-- ? LIST_FIRST : undefined
		}, () => list.isWritten ? undefined : 'It wrote no list', stop.token);
		time?.dispose();
		stop.dispose();
		this.noteLeft(unsaid);
		if (!store.job.end) {
			this.noteStages();
			this.noteList();
		}
	}

	/** AI-92: the record says what of the request is not in the list without anybody having said that it asks for nothing. */
	private noteLeft({ left }: Unsaid): void {
		if (left.length) {
			const some = left.slice(0, 5).map(s => `"${oneLine(this.host.mask(s), 120)}"`);
			this.store.add({ e: 'note', text: `The list was not compared with every sentence of the request. Nobody said whether these are in it or ask for nothing (${left.length}): ${some.join(', ')}${left.length > some.length ? ', ...' : ''}` });
		}
	}

	/** Settled while no files from before the work are in the project. */
	private old: Promise<unknown> = Promise.resolve();
	private readonly reads = new Set<Promise<unknown>>();

	/**
	 * Whoever reads the changes finds the finished work, and does not wait for a try on it. (AI-121, seen in a real run: he waited
	 * 12 minutes for two long tests, and what he suspected came that much later.)
	 */
	private async onFinished<T>(read: () => Promise<T>): Promise<T> {
		for (let old: Promise<unknown> | undefined; old !== this.old;) {
			old = this.old;
			await old;
		}
		const now = read();
		this.reads.add(now);
		try {
			return await now;
		} finally {
			this.reads.delete(now);
		}
	}

	/** One after the other: whoever tries something has the files for himself. */
	private alone<T>(work: () => Promise<T>): Promise<T> {
		const now = this.files.then(work);
		this.files = now.catch(() => undefined);
		return now;
	}

	/** Somebody reads the changes for faults that trying easily misses, while the look tries. Nothing when that comes to nothing. */
	private async readChanges(diff: string, token: CancellationToken): Promise<readonly ISuspect[] | undefined> {
		const { host } = this;
		let found: ReturnType<typeof readSuspects>;
		let again = 1;
		await this.aside(READ, 'read the changes for faults', {
			systemPrompt: READ_PROMPT, userMessage: readRequest({ message: host.userMessage, rules: host.rules, known: this.known, diff, language: host.language }), tools: host.readTools, maxSteps: READ_TURNS,
			longRun: { wrapUp: { fraction: 0.8, reserveSteps: 2, toolsOffAtStepsLeft: 1 } }, languageRule: 'Reply with the JSON only, as described at the start.'
		}, {
			invokeTool: (call, t) => this.onFinished(() => host.read({ ...call, id: this.newId(READ, call.id) }, t)),
			onAnswer: reply => (found = readSuspects(reply)) || !again-- ? undefined : 'Reply with the JSON only.'
		}, () => found ? undefined : 'Its reply could not be read', token);
		return found;
	}

	/** Compares what came out with what must come out, by somebody who did not try it: every case he read, with his doubt when he has one. */
	private async compare(right: IVerdict['right'], list: LookList, printed: ReturnType<typeof printedOf>, files: { readonly changed: readonly string[]; readonly hasOld: boolean; readonly shown: ReadonlyMap<string, IPrinted>; readonly commandOf: (no: number) => ICommandRead | undefined }, token: CancellationToken): Promise<ReadonlyMap<string, { readonly doubt?: IDoubt; readonly both?: string }>> {
		const all = new Map<string, { readonly doubt?: IDoubt; readonly both?: string }>();
		const { userMessage: message, rules, language } = this.host;
		await Promise.all(compareRequests(right, list, printed, { message, rules, known: this.known, ...files, language }).map(({ ids, text, own }, i) => {
			let now: ReturnType<typeof readCompared>;
			let isAsked = false;
			return this.aside(`${COMPARE}${i + 1}`, 'compare what was seen with what was asked for', { systemPrompt: COMPARE_PROMPT, userMessage: text, tools: [], maxSteps: 2 }, {
				invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
				onAnswer: reply => {
					const said = readCompared(reply, right, own);
					if (!said) {
						return now ? undefined : 'Reply with the JSON only.';
					}
					now = said;
					for (const id of ids) {
						const [doubt, copied] = [said.doubts.find(d => d.id === id), said.both.get(id)];
						all.set(id, { ...(doubt ? { doubt } : {}), ...(copied ? { both: copied } : {}) });
					}
					const ask = isAsked || !said.bare.length ? undefined : COPY_BOTH(said.bare);
					isAsked = true;
					return ask;
				}
			}, () => now ? undefined : 'Its reply could not be read', token);
		}));
		return all;
	}

	/**
	 * AI-125: before something goes back to work, the cases it is about are worked out once more from the request alone, by one
	 * who does not know what the work gives, and what is another result then by a second one. Only when both come to the same the
	 * case is put right, and what came out is compared with that.
	 */
	private async recount(findings: readonly IFinding[], list: LookList, verdict: IVerdict, token: CancellationToken): Promise<{ readonly findings: IFinding[]; readonly verdict: IVerdict; readonly evidence: ReadonlyMap<string, IEvidence> }> {
		const { host, store } = this;
		const evidence = new Map<string, IEvidence>();
		const cases = [...new Set(findings.filter(f => f.evidence).map(f => f.id))].flatMap((id): IRecountCase[] => {
			const { point, case: c } = list.caseOf(id)!;
			return c.fault || c.asBefore || c.inFiles || point.from === 'AnyAgent' ? [] : [{ id, point: point.point, text: c.text }];
		});
		if (!cases.length || token.isCancellationRequested || this.budget.isShort) {
			return { findings: [...findings], verdict, evidence };
		}
		const changed = new Set(this.changedSoFar().paths);
		const texts = [host.userMessage, host.rules ?? '', ...this.known.filter(k => k.kind !== 'project').map(k => k.text)];
		const ask = async <T>(what: string, systemPrompt: string, text: string, read: (reply: string) => readonly T[] | undefined): Promise<readonly T[]> => {
			let said: readonly T[] | undefined;
			await this.aside(RECOUNT, what, { systemPrompt, userMessage: [listRequest({ message: host.userMessage, rules: host.rules, known: this.known }), text].join('\n\n'), tools: host.readTools.filter(t => t.name === READ_FILE_TOOL), maxSteps: RECOUNT_TURNS }, {
				invokeTool: async (call, t) => {
					const path = String(call.args.path ?? '');
					// (what the work has written would tell what it gives)
					if (call.name !== READ_FILE_TOOL || [...changed].some(c => c === path || this.inProject(c) === this.inProject(path))) {
						return { text: 'This file was changed since. It decides nothing here.', isError: true };
					}
					const got = await host.read({ ...call, id: `${RECOUNT}/${call.id}` }, t);
					if (!got.isError) {
						texts.push(got.text);
					}
					return got;
				},
				onAnswer: reply => (said = read(reply)) ? undefined : 'Reply with the JSON only.'
			}, () => said ? undefined : 'Its reply could not be read', token);
			return said ?? [];
		};
		const first = await ask<IRecounted>('work out once more what the list says must come out', RECOUNT_PROMPT, recountText(cases), reply => readRecount(reply, cases, texts));
		const now = first.length && !token.isCancellationRequested ? await ask<IRecounted>('see which of two results follows from the request', CHOOSE_PROMPT, chooseText(cases, first), reply => readChosen(reply, cases, first)) : [];
		if (!now.length || token.isCancellationRequested) {
			return { findings: [...findings], verdict, evidence };
		}
		const ids = new Map<string, string>();
		for (const n of now) {
			store.add({ e: 'case_out', id: this.caseId(n.id), why: host.mask(recountedWhy(n)) });
			ids.set(n.id, list.correct(n.id, n.text)!);
			this.recounted.add(ids.get(n.id)!);
		}
		const renamed = findings.map(f => ({ ...f, id: ids.get(f.id) ?? f.id }));
		const own = new Map([...ids.values()].map(id => [id, renamed.find(f => f.id === id && f.evidence)!.evidence!] as const));
		const said = await this.compare(new Map([...own].map(([id, e]) => [id, e.quote] as const)), list, new Map(), {
			changed: [...changed], hasOld: false, shown: new Map([...own].map(([id, e]) => [id, { now: e.quote }] as const)), commandOf: () => undefined
		}, token);
		const isRight = (id: string) => said.has(id) && !said.get(id)!.doubt;
		const right = [...own.keys()].filter(isRight);
		own.forEach((e, id) => evidence.set(id, e));
		return {
			// (it is wrong by the new words too: then it goes back with them)
			findings: renamed.filter(f => !right.includes(f.id)).map(f => own.has(f.id) ? { ...f, what: `${said.get(f.id)?.doubt?.other ?? 'Something else came out'}. It must be: ${list.caseOf(f.id)!.case.text}`, proof: undefined } : f),
			verdict: { ...verdict, right: new Map([...[...verdict.right].map(([id, by]) => [ids.get(id) ?? id, by] as const), ...right.map(id => [id, own.get(id)!.quote] as const)]), wrong: verdict.wrong.map(w => ({ ...w, id: ids.get(w.id) ?? w.id })).filter(w => !right.includes(w.id)) },
			evidence
		};
	}

	/** What each command printed on the files from before the work. They stay as they are, so it runs there once. Undefined: not known. */
	private readonly olds = new Map<string, string | undefined>();

	/** AI-114: runs what shows a fault on the files from before the work, each command once. For a case of the list only when that is quick: most of them are about something new. */
	private async onOldFiles(findings: readonly IFinding[], list: LookList, calls: readonly ILookCall[], answer: string, token: CancellationToken): Promise<void> {
		let left = OLD_RUN_MS.all;
		if (!this.changedSoFar().paths.length) {
			// (there are no other files)
			return;
		}
		for (const { id, evidence } of findings) {
			const call = evidence?.call;
			if (!call || this.olds.has(call.what) || token.isCancellationRequested) {
				continue;
			}
			if (call.old !== undefined || !tellsOfOld(call, calls) || call.ms > (list.caseOf(id)!.case.fault ? left : Math.min(left, OLD_RUN_MS.listed))) {
				this.olds.set(call.what, call.old);
				continue;
			}
			const at = Date.now();
			const old = await this.alone(() => {
				const over = this.tries(`${call.what}  # on the files from before the work`, [id]);
				return this.tryBefore(call.what, answer, OLD_RUN_MS.one / 1000, token).finally(() => over([]));
			});
			left -= Date.now() - at;
			this.olds.set(call.what, typeof old === 'string' || old.but ? undefined : old.plain);
			if (typeof old !== 'string' && old.built.length) {
				this.store.add({ e: 'note', text: this.host.mask(`A try on the files from before the work built ${someNames(old.built)} from them. Build the program again before you use it.`) });
			}
		}
	}

	/** What the work ran and did, beside reading: the only thing that can have broken something when it has changed no file. */
	private ranAndDid(): readonly string[] {
		const ran = this.step.attempts.flatMap(a => a.actions).flatMap(({ tool, on, state }) => tool === RUN_COMMAND_TOOL && state !== 'blocked' && classifyCommand(on).kind !== 'read' ? [on] : []);
		return [...new Set([...ran, ...this.did])];
	}

	/**
	 * AI-114: the faults that were there before the work and that the request does not name. A run that has changed no file finds
	 * the files from before the work. (Seen in a real run: the work was done already, and an older fault counted as broken by it.) Without anything that shows it a fault counts as broken by the work, and a case of the list stands. */
	private async wasOlder(findings: readonly IFinding[], list: LookList, calls: readonly ILookCall[], token: CancellationToken): Promise<ReadonlyMap<string, IOtherProblem>> {
		const { host } = this;
		const made = findings.length ? (await this.allChanges()).filter(c => c.before === undefined).map(c => c.path) : [];
		const things = findings.flatMap((f): IMaybeOlder[] => {
			if (!f.evidence || findings.some(x => x !== f && x.id === f.id)) {
				return [];
			}
			const { text, fault } = list.caseOf(f.id)!.case;
			const { call, quote } = f.evidence;
			const by = f.before && calls.find(x => x.no === f.before!.call);
			const said = by && [by.old ?? by.text].filter(t => standsIn(t, f.before!.quote)).at(0);
			const isSame = said === undefined && !this.changedSoFar().paths.length && call.isCommand && call.runs && !call.failed;
			const old = said !== undefined ? said : isSame ? call.text : this.olds.get(call.what);
			// (whoever tried the work may have put a new file of it, a test, beside the old ones)
			const isNew = said === undefined && !isSame && usesNewFile(call.what, made);
			return old === undefined || isNew || !fault && !cameOutBefore(quote, old, !!f.proof) ? [] : [{ id: f.id, ...(fault ? {} : { of: text }), what: f.what || f.seen, seen: quote, command: said !== undefined ? by!.what : call.what, now: call.text, old: said !== undefined ? `${f.before!.quote}\n...\n${said}` : old, isSaid: said !== undefined && by!.old === undefined, isSame }];
		}).sort((a, b) => Number(!!a.of) - Number(!!b.of));
		if (!things.length || token.isCancellationRequested) {
			return new Map();
		}
		const known = await this.knownByNow();
		let older: ReturnType<typeof readOlder>;
		await this.aside(OLDER, 'see what was wrong before the work too', { systemPrompt: OLDER_PROMPT, userMessage: olderRequest(things, known, { message: host.userMessage, rules: host.rules, known: this.known, language: host.language, ran: this.ranAndDid().map(r => host.mask(r)) }), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (older = readOlder(reply, things, known)) ? undefined : 'Reply with the JSON only.'
		}, () => older ? undefined : 'Its reply could not be read', token);
		return this.handOver(things, older, known);
	}

	/** The problems with a ticket, and what the look before this one found. */
	private async knownByNow(): Promise<readonly IKnownProblem[]> {
		return [...await this.host.knownProblems?.().catch(() => []) ?? [], ...this.otherProblems.map((p, i) => ({ ticket: `found ${i + 1}`, key: p.key, title: p.title, what: p.what }))];
	}

	/** They go to the user with the result, each once. */
	private handOver(things: readonly { readonly id: string; readonly what: string; readonly seen: string }[], verdicts: ReadonlyMap<string, Pick<IOtherProblem, 'title' | 'howToSee' | 'sameAs'> & { readonly like?: string }> | undefined, known: readonly IKnownProblem[], byThisRun?: true): ReadonlyMap<string, IOtherProblem> {
		const { host } = this;
		const all = new Map<string, IOtherProblem>();
		for (const { id, what, seen } of things) {
			const o = verdicts?.get(id);
			if (!o) {
				continue;
			}
			const same = this.otherProblems[Number(/^found (\d+)$/.exec(o.sameAs ?? '')?.[1]) - 1] ?? (o.like !== undefined ? all.get(o.like) : undefined);
			if (same) {
				all.set(id, same);
				continue;
			}
			const [title, words, howToSee] = [o.title, what, o.howToSee].map(t => host.mask(t));
			const key = known.find(k => k.ticket === o.sameAs)?.key ?? stringHash(words, 0).toString(36);
			all.set(id, { key, title, what: words, howToSee, seen: host.mask(seen), ...(o.sameAs ? { sameAs: o.sameAs } : {}), ...(byThisRun ? { byThisRun } : {}) });
		}
		this.otherProblems.push(...new Set([...all.values()].filter(p => !this.otherProblems.includes(p))));
		return all;
	}

	/**
	 * CI-320: what is still wrong after the corrections, was not there before the work and is about nothing that was asked for. All
	 * of it goes to the user; what is not serious does not count against the work. The rest stays wrong, also when nobody can tell.
	 */
	private async whatIsLeft(faults: readonly IFinding[], list: LookList, token: CancellationToken): Promise<ReadonlyMap<string, IOtherProblem>> {
		const { host } = this;
		const things = faults.flatMap((f): ILeftFault[] => {
			const { text, fault } = list.caseOf(f.id)!.case;
			return f.evidence && !faults.some(x => x !== f && x.id === f.id) ? [{ id: f.id, ...(fault ? {} : { of: text }), what: f.what || f.seen, seen: f.evidence.quote, command: f.evidence.call.what, now: f.evidence.call.text }] : [];
		});
		if (!things.length || token.isCancellationRequested) {
			return new Map();
		}
		const known = await this.knownByNow();
		let said: ReturnType<typeof readLeft>;
		await this.aside(LEFT, 'see whether what is left concerns what was asked for', { systemPrompt: LEFT_PROMPT, userMessage: leftRequest(things, known, { message: host.userMessage, rules: host.rules, known: this.known, language: host.language }), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (said = readLeft(reply, things, known)) ? undefined : 'Reply with the JSON only.'
		}, () => said ? undefined : 'Its reply could not be read', token);
		const all = this.handOver(things, said, known, true);
		return new Map([...all].filter(([id]) => !said!.get(id)!.isSerious));
	}

	/** CI-313: they are handed over with the result, also when the run stops early. */
	private readonly otherProblems: IOtherProblem[] = [];

	/** What was changed since the first look. */
	private async corrections(): Promise<string> {
		const { points } = this.host;
		const { before } = this.attempt;
		return before && points ? diffsText(await points.since(before, [...this.changedNow]), DIFF_CHARS) : '';
	}

	/** What nobody could show to be right after the corrections: whether it is still wrong, was dealt with, or its command cannot tell. */
	private async stillWrong(open: readonly IStillOpen[], list: LookList, token: CancellationToken): Promise<ReturnType<typeof readStillWrong>> {
		const corrected = await this.corrections();
		let said: ReturnType<typeof readStillWrong>;
		await this.aside(STILL, 'see whether what was wrong is still wrong', { systemPrompt: STILL_WRONG_PROMPT, userMessage: stillWrongRequest(open, list, corrected, this.text, { message: this.host.userMessage, rules: this.host.rules, known: this.known }), tools: [], maxSteps: 2 }, {
			invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
			onAnswer: reply => (said = readStillWrong(reply)) ? undefined : 'Reply with the JSON only.'
		}, () => said ? undefined : 'Its reply could not be read', token);
		return said;
	}

	/** A short question to the model beside the conversation. Never throws: `problem` says what it came to, and the run goes on without it. */
	private async aside(who: string, what: string, request: Pick<IAgentLoopRequest, 'systemPrompt' | 'userMessage' | 'tools' | 'maxSteps' | 'longRun' | 'languageRule'>, callbacks: Pick<IAgentLoopCallbacks, 'invokeTool' | 'onAnswer' | 'onTurnEnd'>, problem: () => string | undefined, token: CancellationToken): Promise<void> {
		const { host, store, budget } = this;
		const { loop } = host;
		const startedAt = Date.now();
		store.add({ e: 'asks', role: 'verifier', what, task: TASK });
		const screen = host.worker(who, 'verifier');
		let r: IAgentLoopResult | undefined;
		let error: string | undefined;
		try {
			const time = budget.timeLeftMs();
			r = await runAgentLoop(host.transport, {
				provider: host.provider, effort: loop.effort, reach: loop.reach, userImages: loop.userImages, maxInputChars: loop.maxInputChars, ...request, ...(time !== undefined ? { timeLimitMs: time } : {})
			}, {
				...callbacks,
				tokenLimit: () => budget.tokenLimitFor(who),
				onEvent: ev => {
					if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, who, ev.model);
					}
					screen.onEvent(ev.kind === 'tool_call' || ev.kind === 'tool_result' || ev.kind === 'sent_back' ? { ...ev, call: { ...ev.call, id: `${who}/${ev.call.id}` } } : ev, { role: 'verifier', task: TASK });
				}
			}, token);
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			screen.dispose();
			error = token.isCancellationRequested ? undefined : (error ?? errorAsReason(r?.error)) || problem();
			store.add({ e: 'use', role: 'verifier', what, task: TASK, model: host.provider.model, calls: r?.steps ?? 0, ...tokensOf(r?.usage), ms: Date.now() - startedAt, ...(error ? { error: host.mask(error) } : {}) });
		}
	}

	/** UI-246: the stages the points of the list belong to, said once. */
	private noteStages(): void {
		const { store, host, list } = this;
		list.stages().forEach(({ title, points, needs }, i) => {
			const id = `S${i + 1}`;
			store.add({ e: 'stage', id, title: host.mask(title), needs: needs.map(n => `S${n + 1}`) });
			points.forEach(n => this.stages.set(n, id));
		});
	}

	/** The points are the requirements of the job, their cases the test cases of its step. */
	private noteList(findings: readonly Pick<IFinding, 'id' | 'proof'>[] = []): void {
		const { store, host, task, step } = this;
		const mask = (t: string) => host.mask(t);
		// (AI-121: what is only suspected is no requirement)
		const points = this.list.points.map(p => ({ ...p, cases: p.cases.filter(c => !c.suspect || c.fault) })).filter((p, i) => p.cases.length || !this.list.points[i].cases.length);
		for (const p of points) {
			const id = `R${p.n}`;
			const doneWhen = p.cases.map(c => mask(caseWords(c)));
			const had = store.job.requirements.find(r => r.id === id)?.doneWhen;
			if (had?.length !== doneWhen.length || p.cases.some((c, i) => this.recounted.has(c.id) && had[i] !== doneWhen[i])) {
				const stage = this.stages.get(p.n);
				store.add({ e: 'req', id, title: mask(oneLine(p.point, 160)), quote: mask(p.point), doneWhen, ...(stage ? { stage } : {}) });
			}
			for (const c of p.cases) {
				const f = findings.find(x => x.id === c.id);
				const id = this.caseId(c.id);
				if (!step.cases.some(x => x.id === id)) {
					const [covers, what] = this.wordsOf(c.id);
					store.add({ e: 'case', id, covers, what, how: f?.proof ? 'command' : 'look', kind: c.asBefore ? 'still' : 'new', by: 'verifier', ...(c.inFiles ? { inFiles: true } : {}), ...(f?.proof ? { command: mask(f.proof) } : {}) });
				}
			}
		}
		const serves = points.map(p => `R${p.n}`);
		if (serves.length !== task.serves.length) {
			store.add({ e: 'task', id: TASK, title: task.title, serves, output: task.output, doneWhen: task.doneWhen, size: task.size, by: task.by });
		}
	}

	private changedSoFar(): { readonly from: string | undefined; readonly paths: readonly string[] } {
		const { attempts } = this.step;
		return { from: attempts.find(a => a.before)?.before, paths: [...new Set(attempts.flatMap(a => a.files.map(f => f.path)))] };
	}

	/** Every file the job changed, as it was before and as it is now. */
	/** The path without the folder of the project: what stands above it says nothing about the file. */
	private inProject(path: string): string {
		const folders = this.host.folders?.() ?? [];
		const folder = folders.find(f => isEqualOrParent(path, f, !isLinux));
		return folder ? relative(folder, path) : inFolder(path, folders)?.rest ?? path;
	}

	private async allChanges(): Promise<readonly IFileBeforeAfter[]> {
		const { from, paths } = this.changedSoFar();
		return from && this.host.points && paths.length ? this.host.points.since(from, paths) : [];
	}

	/**
	 * `answer`: the final answer of the AI, which the command can read. What the command changes in the project goes back
	 * right after it (loneTest.ts): every try begins with the finished work, and nothing of a try stays with the user.
	 */
	private async tryOut(command: string, answer: string, seconds: number, token: CancellationToken, isOld = false, silent?: SilentTry<unknown>): Promise<ITriedOut> {
		const { host, store } = this;
		let errors: ReturnType<typeof readLogErrors> = [];
		const runIt = async (c: string, s: number, t: CancellationToken) => {
			const from = new Date();
			const start = (whenSilent?: WhenSilent) => host.runCheck!(`${isOld && /\bOLD\b/.test(c) ? 'export OLD=1\n' : ''}${isOld && /\bpy(?:thon|test)/.test(c) ? NO_PYC : ''}${/\bANSWER\b/.test(c) ? `export ANSWER='${answer.replaceAll(`'`, `'\\''`)}'\n` : ''}${c}`, s, t, whenSilent);
			const r = await (silent ? silent.run(start, isOld) : start());
			// (what the old files say when they break says nothing of the finished work)
			const look = isOld || isWindows || r.notRun !== undefined || t.isCancellationRequested ? undefined : logErrorsCommand(c, [...r.changed, ...(r.own ?? [])], from);
			errors = look ? readLogErrors((await host.runCheck!(look, 20, t).catch(() => undefined))?.output ?? '') : [];
			return r;
		};
		let kept: readonly { readonly path: string; readonly copy: string }[] = [];
		const result = await this.temporary.around(command, () => runTestAlone(host, runIt, {
			id: 'of the finished work', command, timeoutSec: seconds, allBack: true, toldBeside: this.toldBeside, toldGone: this.toldGone,
			// (what it made on the old files says nothing of the finished work)
			...(this.itsFiles && !isOld ? { stays: { files: this.itsFiles.files, isPlace: (path: string) => !this.isInWork(path) && isInPlaces(path, this.temporary.made) } } : {}),
			...(isOld || isWindows ? {} : { wrote: async (files: readonly string[]) => { kept = await this.copyOf(command, files, token); } }),
			note: text => {
				const kind = text.replace(/restore point \d+/g, 'a restore point');
				if (!this.toldTries.has(kind)) {
					this.toldTries.add(kind);
					store.add({ e: 'note', text: host.mask(text) });
				}
			}
		}, token));
		const head = result.notRun !== undefined ? `Not run: ${result.notRun}` : result.timedOut ? `Stopped after ${result.stoppedAfter ?? seconds} seconds.` : `exit_code: ${result.exitCode}`;
		const text = `${head}\n${result.output.trim() || PRINTED_NOTHING}`;
		const ended = result.timedOut ? neverEnded(command, result.isStopped ? `${result.output}\n${THEY_WAITED}` : result.output) : undefined;
		const built = result.built ?? [];
		this.built ||= !isOld && built.length > 0;
		if (!result.changed.length && result.notRun === undefined && !result.timedOut) {
			this.slow.add(command, text, result.ms);
		}
		return { result, built, plain: text, ms: result.ms, ...(result.timedOut ? { failed: `it was stopped after ${result.stoppedAfter ?? seconds} seconds` } : { code: result.exitCode }), text: `${text}${ended ? `\n${ended}` : ''}${result.changed.length ? `\n(It changed ${someNames(result.changed)} in the project. That is not kept: the next command begins with the finished work again.${kept.length ? ` ${host.mask(copiesText(kept))}` : ''})` : ''}${errors.length ? `\n(${host.mask(logErrorsText(errors))})` : ''}`, ...(result.changed.length || built.length ? { changes: true } : {}), ...(result.notRun !== undefined ? { isError: true } : {}) };
	}

	/**
	 * AI-142: what a run of the check wrote into the project, before it is put back. The same command has its copies at the same
	 * place each time: what reads them after the corrections finds the new ones. (Seen in a real run: the check of the project ran
	 * for 11 minutes, its results went back, and 12 cases counted as not checked, since the file that was read was the old one.)
	 */
	private async copyOf(command: string, files: readonly string[], token: CancellationToken): Promise<readonly { readonly path: string; readonly copy: string }[]> {
		const folder = `${this.copies}/${(stringHash(command, 0) >>> 0).toString(36)}`;
		const all = files.filter(f => this.isInWork(f) && !isLikelySecretPath(f)).map(path => ({ path, as: this.inProject(path).replace(/^\/+/, '') })).filter(f => !f.as.split('/').includes('..'));
		const copy = all.length ? copyCommand(folder, all) : '';
		const r = copy ? await this.temporary.around(copy, () => this.host.runCheck!(copy, 30, token)).catch(() => undefined) : undefined;
		const done = new Set(r?.output.split('\n').map(l => l.trim()).filter(l => /^\d+$/.test(l)).map(Number));
		return all.flatMap(({ path, as }, i) => done.has(i) ? [{ path, copy: `${folder}/${as}` }] : []);
	}

	/** AI-104: the new files the tries of the look left in temporary places, and what was there before them. */
	private itsFiles: { readonly before: string; readonly files: Set<string> } | undefined;

	/**
	 * AI-104: a script it wrote, and what that has written, is there for its next try and for whoever puts right what it found.
	 * (Seen in a real run: the same script was written 6 times, and a check of 3 minutes ran again only because its results were gone.)
	 */
	private async keepItsFiles(): Promise<void> {
		await this.clearItsFiles();
		const before = await this.host.points?.keep('before the check of the finished work', true);
		this.itsFiles = before === undefined ? undefined : { before, files: new Set() };
	}

	private async clearItsFiles(): Promise<void> {
		const { itsFiles, host: { points } } = this;
		this.itsFiles = undefined;
		if (itsFiles && points) {
			if (itsFiles.files.size) {
				await points.putBack(itsFiles.before, [...itsFiles.files], true);
			}
			await points.release(itsFiles.before);
		}
	}

	/** The work itself can lie in such a place. */
	private isInWork(path: string): boolean {
		return this.isInFolders(path, false);
	}

	/** `withTemporary`: a card can open the whole temporary folder as well. What lies there is no work (AI-104). */
	private isInFolders(path: string, withTemporary: boolean): boolean {
		return (this.host.folders?.() ?? []).some(f => (withTemporary || !isTemporaryFolder(f)) && isEqualOrParent(path, f.replace(/^\/private(?=\/)/, ''), !isLinux));
	}

	/** AI-104: a check leaves nothing behind in the temporary folders of the computer. (Also when the user has stopped the run.) */
	private async clearTemporary(): Promise<void> {
		const { host, store } = this;
		const { gone, left } = await this.temporary.clear({
			request: `${host.request}\n${host.userMessage}`, answer: this.text, folders: host.folders?.() ?? [],
			open: async paths => openIn((await host.runCheck?.(openCommand(paths), 10, CancellationToken.None))?.output ?? '')
		});
		if (gone.length) {
			store.add({ e: 'note', text: host.mask(`The check had put this into a temporary folder. It is deleted now: ${someNames(gone)}`) });
		}
		if (left.length) {
			store.add({ e: 'note', text: host.mask(`The check has left this in a temporary folder, because it is not certain that nobody else needs it: ${someNames(left.map(l => `${l.path} (${l.why})`))}`) });
		}
	}

	/** The program was built for this work, in this run or in one before. */
	private get isBuilt(): boolean {
		return this.built || this.step.attempts.some(a => a.actions.some(x => x.tool === RUN_COMMAND_TOOL && x.state !== 'blocked' && buildsProgram(x.on)));
	}

	/** A command on the files as they were before the work: only so it is seen whether something is as before. The work comes back right after it. A text: why it did not run. */
	private async tryBefore(command: string, answer: string, seconds: number, token: CancellationToken, silent?: SilentTry<unknown>): Promise<ITriedBefore | string> {
		const { points } = this.host;
		const { from, paths } = this.changedSoFar();
		const builds = buildsProgram(command);
		if (builds && !/\bmktemp\b|\/tmp\/|\bTMPDIR\b/.test(command)) {
			return BUILD_BEFORE;
		}
		const work = from && await points?.keep('the finished work', true);
		if (!points || !from || !work) {
			return NO_COPY;
		}
		// (what no copy is kept of cannot come back: it stays where it is all the time)
		const stays = (await points.since(work, paths)).map(f => f.path);
		const moves = paths.filter(p => !stays.includes(p));
		const back = new DeferredPromise<void>();
		this.old = back.p;
		await Promise.allSettled([...this.reads]);
		const over = await points.tryOut(from, work, moves, this.task.title).catch(err => {
			back.complete();
			throw err;
		});
		let ran: ITriedOut | undefined;
		let isThere = false;
		try {
			const left = await points.putBack(from, moves, true);
			isThere = (await points.since(work, moves)).length > 0;
			ran = isThere ? await this.slowAside(() => this.tryOut(command, answer, seconds, token, true, silent)) : undefined;
			if (!ran || ran.isError) {
				return ran?.text ?? NO_COPY;
			}
			if (ran.result.isStopped) {
				return `${STOPPED_ON_OLD}\n${ran.text}`;
			}
			const not = [stays.length ? `No copy: ${someNames(stays)}.` : '', left ?? ''].filter(x => x).join(' ');
			const { plain, built } = ran;
			// (one that builds by itself starts what it built)
			const isNew = this.isBuilt && !builds && !built.length;
			const but = [not ? `not all files were as before: ${not}` : '', isNew ? `${BUILT}. The command: ${oneLine(command, 300)}` : ''].filter(x => x).join('; ');
			return { plain, built, text: `${not ? `(Not all files are as before. ${not})\n` : ''}${ran.text}${isNew ? `\n(${BUILT[0].toUpperCase()}${BUILT.slice(1)}. ${BUILD_ASIDE})` : ''}`, ...(but ? { but } : {}) };
		} finally {
			const lost = isThere ? await points.putBack(work, moves, true).finally(() => back.complete()) : undefined;
			back.complete();
			if (lost) {
				this.store.add({ e: 'note', text: this.host.mask(`After a try on the files from before the work, not all of the work could be brought back. ${lost}`) });
			}
			await over();
			await (lost ? points.release(work, 'the finished work', moves) : points.release(work));
		}
	}

	/** What is seen on the old files says nothing about the finished work. */
	private async slowAside<T>(work: () => Promise<T>): Promise<T> {
		const had = this.slow;
		this.slow = new SlowCommands();
		try {
			return await work();
		} finally {
			this.slow = had;
		}
	}

	/** Runs the proofs, each once: a finding keeps only a proof that fails now. */
	private async proven(wrong: readonly IWrong[], answer: string, ran: Map<string, IProofRun | undefined>, calls: readonly ILookCall[], token: CancellationToken): Promise<IFinding[]> {
		const out: IFinding[] = [];
		for (const w of wrong) {
			if (w.proof && !ran.has(w.proof) && !token.isCancellationRequested) {
				ran.set(w.proof, await this.alone(() => this.prove(wrong.filter(x => x.proof === w.proof).map(x => x.id), w.proof!, answer, token)));
			}
			const { result: r, call } = (w.proof ? ran.get(w.proof) : undefined) ?? {};
			const lost = call && inWrongFolder(call, calls);
			const isBroken = !!r && (looksBroken(r.output, r.exitCode) || unreadableCommand(r.output) !== undefined);
			const noProof = !r ? undefined : r.notRun !== undefined ? `it did not run (${r.notRun})` : r.timedOut ? 'it did not come to an end' : r.exitCode === 0 ? 'it ends with 0 now' : lost ? `it did not find ${lost.file}, which other commands of yours found in ${lost.folder}. Every command begins in the project folder, so begin this one with "cd ${lost.folder}" as well` : isBroken ? `the command itself cannot run: ${cutMiddle(r.output.trim(), 400)}` : undefined;
			out.push(r && !noProof ? { ...w, output: r.output.trim(), evidence: { call: call!, quote: cutMiddle(r.output.trim(), PRINTED_CHARS) || PRINTED_NOTHING } } : { ...w, proof: undefined, ...(noProof ? { noProof } : {}) });
		}
		return out;
	}

	/** `cases`: those it shows to be wrong. */
	private async prove(cases: readonly string[], proof: string, answer: string, token: CancellationToken, seconds = TRY_SECONDS.usual): Promise<IProofRun | undefined> {
		if (!this.host.runCheck) {
			return undefined;
		}
		const over = this.tries(proof, cases, true);
		const at = Date.now();
		const { result, plain, code, failed } = await this.tryOut(proof, answer, seconds, token);
		over([], result.notRun);
		return { result, call: { no: 0, what: proof, isCommand: true, runs: runsSomething(proof), text: plain, at, ms: result.ms, until: Date.now(), seconds, ...(code !== undefined ? { code } : {}), ...(failed ? { failed, isPart: hasToPass(proof, this.host.userMessage) ? 'numbered' as const : 'any' as const } : {}) } };
	}

	/** What the look saw goes into the job. */
	private noteLook({ list, verdict, findings, evidence, older }: ILook, isStopped: boolean): void {
		this.noteList(findings);
		for (const id of list.ids()) {
			const other = older.get(id);
			if (other) {
				this.isOut.add(id);
				this.store.add({ e: 'case_out', id: this.caseId(id), why: olderWhy(other.title) });
				continue;
			}
			const wrong = findings.filter(x => x.id === id);
			if (wrong.length) {
				this.got(id, 'fail', wrong.map(f => f.what || f.seen).join('; '), wrong.flatMap(f => f.evidence ? [evidenceText(f.evidence)] : [f.seen, f.output ?? '']).filter(x => x).join('\n'));
			} else if (verdict.right.has(id)) {
				const by = evidence.get(id);
				this.got(id, 'pass', undefined, by ? evidenceText(by) : verdict.right.get(id));
			} else {
				const not = verdict.notTried.find(x => x.id === id)?.why;
				const [last, r] = this.lastOf(this.caseId(id));
				const isChanged = !!last && this.isChangedSince(last);
				if (r && !isChanged && (r.got === 'fail' || r.got === 'pass' && !not)) {
					// (what was seen on these very files stands)
					this.got(id, r.got, r.why, r.evidence);
				} else {
					this.got(id, 'not_run', r?.got === 'fail' ? outdated(true, list.caseOf(id)!.case.fault ? undefined : r.why) : not || (isStopped ? STOPPED : SAYS_NOTHING));
				}
			}
		}
		this.noteRequirements(list, isStopped);
	}

	/** The last result of a case, from an attempt before this one. */
	private lastOf(id: string): readonly [last?: IJobAttempt, r?: ICaseOutcome] {
		const last = triedIn(this.step, id);
		return last && last !== this.attempt ? [last, outcomeOf(last, id)] : [];
	}

	/** Whether the work can be another one since the check of this attempt. */
	private isChangedSince(last: IJobAttempt): boolean {
		return this.changedNow.size > 0 || this.did.length > this.didBefore || this.step.attempts.some(a => a.n > last.n && hasChanged(a));
	}

	/** The test case of the job ("T1/S1/C7") for a number of the list ("2.3"). In a run that goes on it has one already. */
	private caseId(n: string): string {
		let id = this.caseIds.get(n);
		if (!id) {
			const { cases } = this.step;
			const [covers, what] = this.wordsOf(n);
			// (a run from before had only the beginning of a long point)
			const fault = faultIn(what);
			id = cases.find(c => !c.out && (c.covers === covers || c.covers === oneLine(covers, 300)) && (c.what === what || fault !== undefined && faultIn(c.what) === fault))?.id ?? `${STEP}/C${1 + Math.max(0, ...cases.map(c => Number(/\d+$/.exec(c.id)?.[0] ?? 0)))}`;
			this.caseIds.set(n, id);
		}
		return id;
	}

	/** Nobody saw it, so it is never called wrong. A case that is about nothing else says itself what it is. */
	private maybe({ id, what, seen }: IFinding): string {
		return this.list.caseOf(id)?.case.fault ? MAYBE_WRONG : `${MAYBE_WRONG}: ${what || seen}`;
	}

	private wordsOf(n: string): readonly [covers: string, what: string] {
		const { point, case: c } = this.list.caseOf(n)!;
		return [this.host.mask(oneLine(point.point)), this.host.mask(caseWords(c))];
	}

	private got(id: string, got: CaseResult, why?: string, evidence?: string): void {
		const { mask } = this.host;
		this.store.add({ e: 'got', on: STEP, n: this.attempt.n, id: this.caseId(id), got, ...(why ? { why: mask(why) } : {}), ...(evidence ? { evidence: mask(evidence) } : {}) });
	}

	private noteRequirements(list: LookList, isStopped: boolean): void {
		const { check } = this.attempt;
		for (const p of list.points) {
			const of = (is: (got: CaseResult) => boolean) => p.cases.filter(c => !this.isOut.has(c.id)).flatMap(c => check.filter(r => r.id === this.caseId(c.id) && is(r.got)).map(r => this.host.mask(!r.why || saysToo(c.text, r.why) ? caseWords(c) : `${caseWords(c)}: ${r.why}`)));
			const [failed, unseen] = [of(got => got === 'fail'), of(got => got !== 'fail' && got !== 'pass')];
			const state = failed.length ? failed.length < p.cases.length ? 'partly' : 'not_met' : unseen.length ? 'open' : 'met';
			if (isStopped && state === 'open') {
				// (nobody came to an end with it: what was known of it before stays)
				continue;
			}
			this.corrected.delete(`R${p.n}`);
			this.store.add({ e: 'req_state', id: `R${p.n}`, state, ...(failed.length ? { missing: inOneLine(failed) } : unseen.length ? { now: 'not_checked' as const, why: inOneLine(unseen) } : {}) });
		}
	}

	/** The cases that were taken out again. */
	private readonly isOut = new Set<string>();

	/** What is not right is worked on now: it is no verdict any more. */
	private beginCorrections(): void {
		for (const r of this.store.job.requirements) {
			const { id, state, missing, why, now } = r;
			if (state === 'partly' || state === 'not_met' || wasWrong(r)) {
				this.corrected.set(id, { state, missing, now, why });
				this.store.add({ e: 'req_state', id, state: 'open', now: 'correcting', ...(missing || why ? { why: missing || why } : {}) });
			}
		}
	}

	/** The run ends before somebody looked again. */
	private endCorrections(): void {
		this.corrected.forEach(({ state, missing, now, why }, id) => this.store.add({ e: 'req_state', id, state, ...(missing ? { missing } : {}), ...(now ? { now, why } : {}) }));
		this.corrected.clear();
	}

	/**
	 * AI-86: the work is another one since somebody looked, and nobody looked again: what was wrong then says nothing of it now.
	 * `isOver`: the run came to its end, and nothing goes on from here: then what was right says nothing either.
	 */
	private noteOutdated(isOver: boolean): void {
		const { store, step, attempt } = this;
		const cases = countedCases(step);
		const old = new Set<string>();
		for (const c of cases) {
			const [last, r] = this.lastOf(c.id);
			// (what nobody could check before is not checked now either)
			if (last && r && (r.got === 'not_run' ? isOver : (isOver || r.got === 'fail') && this.isChangedSince(last))) {
				old.add(c.id);
				store.add({ e: 'got', on: STEP, n: attempt.n, id: c.id, got: 'not_run', why: r.got === 'not_run' ? r.why ?? SAYS_NOTHING : outdated(r.got === 'fail', faultIn(c.what) === undefined ? r.why : undefined) });
			}
		}
		for (const r of store.job.requirements) {
			const was = this.corrected.get(r.id);
			const mine = cases.filter(c => isCaseOf(c, r));
			if ((was || isOver && r.state === 'met') && (mine.length ? mine.some(c => old.has(c.id)) : hasChanged(attempt))) {
				store.add({ e: 'req_state', id: r.id, state: 'open', now: 'not_checked', why: was?.now ? was.why : outdated(!!was, was?.missing) });
				this.corrected.delete(r.id);
			}
		}
	}

	/** After the corrections: what showed each case runs once more. What that does not show to be right is looked at again (AI-74). */
	private async lookAgain(look: ILook, token: CancellationToken): Promise<void> {
		const { list, verdict, findings, evidence, thought, calls, text: before, changing } = look;
		const { text } = this;
		const isChanged = this.changedNow.size > 0 || this.changing > changing;
		/** `output`: what its command prints now; `shown`: that, as it is kept with the case. */
		const tried: { finding: IFinding; is: 'right' | 'wrong' | 'open'; output?: string; shown?: string; why?: string; isSure?: boolean; isThought?: boolean; /** What came out after the corrections. */ now?: IEvidence }[] = [];
		const ran = new Map<string, IProofRun>();
		// (what showed it before the last change shows nothing now. A finding with a command that has to end with 0 has that one)
		const isOld = (e: IEvidence) => isChanged || text !== before && /\bANSWER\b/.test(e.call.what);
		const ask = findings.flatMap(f => !f.proof && f.evidence && isOld(f.evidence) ? [{ id: f.id, evidence: f.evidence, finding: f }] : []);
		// (what somebody doubted is not checked, and a line that comes out once more does not change that)
		const stay = [...evidence].filter(([id, e]) => isOld(e) && verdict.right.has(id) && !findings.some(f => f.id === id)).map(([id, e]) => ({ id, evidence: e, finding: undefined }));
		await this.atTheSameTime([...ask, ...stay], isChanged ? findings.flatMap(f => f.proof ? [{ id: f.id, proof: f.proof }] : []) : [], calls, ran, token);
		const now = await this.seenAgain([...ask, ...stay], calls, ran, list, token);
		const again = new Map(stay.map((s, i) => [s.id, now[ask.length + i]]));
		for (const finding of findings) {
			const { proof } = finding;
			const seen = now[ask.findIndex(a => a.finding === finding)];
			if (seen) {
				tried.push({ finding, is: seen.is, shown: seen.evidence && evidenceText(seen.evidence), why: seen.is === 'open' && finding.isDoubt ? DISAGREE : seen.why, isSure: true, now: seen.evidence });
			} else if (!proof && finding.evidence && !finding.isDoubt && !isOld(finding.evidence)) {
				// (nothing is different since a run showed it)
				tried.push({ finding, is: 'wrong', isSure: true });
			} else if (!proof || token.isCancellationRequested) {
				tried.push({ finding, is: 'open' });
			} else if (!isChanged && !/\bANSWER\b/.test(proof)) {
				// (the same command on the same files says the same)
				tried.push({ finding, is: 'wrong', output: finding.output });
			} else {
				const own = { no: calls.length + 1, what: proof };
				const once = await this.prepare(own, calls, ran, token) ?? await this.withItsFiles(own, proof, finding.output ?? '', [finding.id], TRY_SECONDS.usual, calls, ran, token);
				if (typeof once === 'string') {
					tried.push({ finding, is: 'open', why: once });
					continue;
				}
				const { result: r, call } = once;
				const why = r.notRun !== undefined ? `its command did not run (${oneLine(r.notRun)})` : r.timedOut ? 'its command did not come to an end' : undefined;
				tried.push({ finding, now: why ? undefined : { call, quote: r.output.trim() }, is: why ? 'open' : r.exitCode === 0 ? 'right' : 'wrong', output: r.output.trim(), shown: why ? undefined : evidenceText({ call, quote: r.output.trim() || (r.exitCode === 0 ? nothingNow(finding.evidence) : PRINTED_NOTHING) }), why });
			}
		}
		this.checks([]);
		// AI-132: what the first look could not check is tried once more with them, each once, and what that does not show either stays as it was
		const unchecked = this.unchecked(look);
		// (when nothing was changed, what was wrong is wrong still: only what nobody could check)
		const second = await this.lookOnceMore([...isChanged ? [
			...tried.filter(t => t.is !== 'right').map(({ finding: { id, what, seen, proof, evidence }, output, shown, why }) => ({ id, was: what || seen, command: proof ?? evidence?.call.what, prints: output ?? shown, says: why })),
			...[...again].filter(([, now]) => now.is !== 'right').map(([id, now]) => ({ id, command: evidence.get(id)!.call.what, prints: now.evidence?.call.text, says: now.why }))
		] : [], ...[...unchecked].map(([id, says]) => ({ id, says, isUnchecked: true }))], text, token);
		for (const t of tried.filter(t => t.is !== 'right')) {
			const now = second?.get(t.finding.id);
			if (now) {
				Object.assign(t, { is: now.is, now: now.evidence, shown: now.evidence && evidenceText(now.evidence), output: undefined, why: now.why, isSure: true });
			}
		}
		for (const id of again.keys()) {
			again.set(id, second?.get(id) ?? again.get(id)!);
		}
		for (const id of unchecked.keys()) {
			const now = second?.get(id);
			if (now && now.is !== 'open') {
				again.set(id, now);
			}
		}
		if (isChanged && !token.isCancellationRequested) {
			tried.push(...thought.filter(f => !again.has(f.id)).map(finding => ({ finding, is: 'open' as const, isThought: true })));
		}
		const unsure = tried.filter(t => t.is !== 'right' && !t.isSure);
		const said = unsure.length && (isChanged || text !== before) ? await this.stillWrong(unsure, list, token) : undefined;
		unsure.forEach((t, i) => {
			const now = said?.get(i + 1);
			if (t.isThought) {
				// (nobody saw it, so it is never called wrong. When it is about something that is not there any more, it says nothing at all)
				t.why = now === undefined || now.is === 'wrong' ? this.maybe(t.finding) : CHANGED_SINCE;
			} else if (t.is === 'wrong') {
				t.is = now?.is === 'command' ? 'open' : 'wrong';
				t.why = now?.is === 'command' ? `the command that showed the fault does not test this${now.why ? `: ${now.why}` : ''}` : undefined;
			} else if (t.finding.isDoubt) {
				t.is = now?.is === 'corrected' || now?.is === 'right' ? 'right' : 'open';
				t.why = t.is === 'right' ? now?.why : DISAGREE;
				t.shown = t.is === 'right' && t.finding.evidence ? [now?.why, evidenceText(t.finding.evidence)].filter(x => x).join('\n') : t.shown;
			} else if (now?.is === 'wrong' || (!now && !isChanged)) {
				t.is = 'wrong';
				t.why = now?.why;
			}
		});
		// AI-114: "what passed before still passes", and a test that had failed before the work fails still
		const stillThere = [
			...tried.flatMap(t => t.is === 'wrong' && !t.isThought && t.now ? [{ ...t.finding, what: t.isSure && t.why || t.finding.what, evidence: t.now }] : []),
			...[...again].flatMap(([id, a]): IFinding[] => a.is === 'wrong' && a.evidence ? [{ id, what: a.why ?? '', seen: a.evidence.quote, evidence: a.evidence }] : [])
		];
		if (this.host.runCheck) {
			await this.onOldFiles(stillThere, list, calls, text, token);
		}
		const older = await this.wasOlder(stillThere, list, calls, token);
		// (what somebody could not try, or what no run shows, is not known well enough to leave it)
		const isUnclear = (id: string) => tried.some(t => t.finding.id === id && (t.is === 'open' || t.is === 'wrong' && !t.now));
		const left = await this.whatIsLeft(stillThere.filter(f => !older.has(f.id) && !isUnclear(f.id)), list, token);
		let broken = 0;
		/** What is wrong of what the first look could not check. */
		let found = 0;
		for (const id of list.ids().filter(id => !this.isOut.has(id))) {
			const [other, small] = [older.get(id), left.get(id)];
			if (other || small) {
				this.isOut.add(id);
				this.store.add({ e: 'case_out', id: this.caseId(id), why: other ? olderWhy(other.title) : leftWhy(small!.title) });
				continue;
			}
			const mine = tried.filter(t => t.finding.id === id);
			const thought = mine.find(t => t.isThought);
			if (thought) {
				if (thought.why === CHANGED_SINCE && list.caseOf(id)!.case.fault) {
					this.isOut.add(id);
					this.store.add({ e: 'case_out', id: this.caseId(id), why: CHANGED_SINCE });
				} else {
					this.got(id, 'not_run', thought.why);
				}
				continue;
			}
			const shown = (all: typeof mine) => all.map(t => t.shown || (t.finding.evidence && t.is === 'wrong' ? evidenceText(t.finding.evidence) : t.output || t.why || t.finding.seen)).join('\n');
			// (what comes out now, when somebody read that)
			const isFault = !!list.caseOf(id)!.case.fault;
			const what = (all: typeof mine) => all.map(({ is, isSure, why, finding: { what, seen } }) => {
				const first = what || seen;
				const now = is === 'wrong' && isSure ? why : undefined;
				// (a fault has no other words of its own)
				return !now ? first : isFault && !saysToo(first, now) && !saysToo(now, first) ? `${first}: ${now}` : now;
			}).join('; ');
			const [wrong, open] = [mine.filter(t => t.is === 'wrong'), mine.filter(t => t.is === 'open')];
			const seen = verdict.right.get(id);
			const [now, by] = [again.get(id), evidence.get(id)];
			if (now) {
				const isNew = unchecked.has(id);
				found += now.is === 'wrong' && isNew ? 1 : 0;
				broken += now.is === 'wrong' && !isNew ? 1 : 0;
				this.got(id, now.is === 'right' ? 'pass' : now.is === 'wrong' ? 'fail' : 'not_run', now.is === 'wrong' ? `${isNew ? 'The first check could not try this' : 'The first check passed this'}. ${isChanged ? 'After the corrections' : 'The second one'}: ${now.why}` : now.why, now.evidence && evidenceText(now.evidence));
			} else if (wrong.length) {
				this.got(id, 'fail', what(wrong), shown(wrong));
			} else if (open.length) {
				this.got(id, 'not_run', open.every(t => t.why === DISAGREE) ? `${DISAGREE}: ${what(open)}` : `It was wrong${isFault ? '' : ` (${what(open)})`}. ${isChanged ? 'Something was changed after that, but the' : 'The'} check could not see whether it is right now${open[0].why ? `: ${open[0].why}` : ''}`);
			} else if (mine.length) {
				this.got(id, 'pass', undefined, shown(mine));
			} else if (seen !== undefined) {
				this.got(id, 'pass', undefined, by ? evidenceText(by) : `Before the corrections: ${seen}`);
			} else {
				this.got(id, 'not_run', verdict.notTried.find(x => x.id === id)?.why || SAYS_NOTHING);
			}
		}
		this.noteRequirements(list, token.isCancellationRequested);
		if (token.isCancellationRequested) {
			return;
		}
		const [wrong, open] = ['wrong', 'open'].map(is => tried.filter(t => t.is === is && !older.has(t.finding.id) && !left.has(t.finding.id)).length);
		const all = `The ${findings.length === 1 ? 'thing that was wrong' : `${findings.length} things that were wrong`}`;
		const lost = broken ? `. ${broken} ${broken === 1 ? 'case that was right before the corrections is' : 'cases that were right before the corrections are'} wrong now` : '';
		const more = found ? `. ${found} ${found === 1 ? 'case' : 'cases'} that could not be checked before ${found === 1 ? 'is' : 'are'} wrong` : '';
		this.judge('continue', wrong || broken || found ? 'partial' : 'progress', (wrong ? `${wrong} of the ${findings.length} things that were wrong ${wrong === 1 ? 'is' : 'are'} still open. The user is told` : open ? `${all}: nobody could try ${open === findings.length ? 'whether it is right now' : `${open} of them again`}. The user is told` : `${all} ${findings.length === 1 ? 'is' : 'are'} put right`) + lost + more);
	}

	/**
	 * AI-74: a command that called a part inside the code shows nothing any more when the corrections put the work into another
	 * part. (Seen in 16 of 85 trials: the work was right in the end, and a case of it was still called wrong.) So somebody tries
	 * these cases once more himself, with everything that keeps the first look from calling something right or wrong too soon.
	 * What he does not show either stays as it was. So does what has to be as before the work, until a run shows the very same on
	 * both: the old command printed something else than before, and that is what this case is about.
	 */
	private async lookOnceMore(all: readonly IOpenAgain[], text: string, token: CancellationToken): Promise<ReadonlyMap<string, ISeenNow> | undefined> {
		const open = all.filter((o, i) => all.findIndex(x => x.id === o.id) === i);
		const look = open.length && this.host.runCheck && !token.isCancellationRequested ? await this.lookOnce(text, token, open) : undefined;
		return look && new Map(open.flatMap(({ id }): [string, ISeenNow][] => {
			const [found, evidence] = [look.findings.find(f => f.id === id), look.evidence.get(id)];
			const { point, case: { asBefore } } = this.list.caseOf(id)!;
			const isShown = evidence && (!asBefore && point.point !== AS_EVER || isSameInBoth(bothOf(evidence)));
			return found ? [[id, found.isDoubt ? { is: 'open', why: DISAGREE } : { is: 'wrong', why: found.what || found.seen, evidence: found.evidence }]]
				: look.verdict.right.has(id) && isShown ? [[id, { is: 'right', evidence }]] : [];
		}));
	}

	/** AI-104: a text the case is about, as it stands there now. */
	private async textNow(path: string, no: number, token: CancellationToken): Promise<ILookCall | undefined> {
		const { host } = this;
		if (token.isCancellationRequested || !host.readTools.some(t => t.name === READ_FILE_TOOL)) {
			return undefined;
		}
		const [at, args] = [Date.now(), { path }];
		const read = await host.read({ id: this.newId(AGAIN, `text${no}`), name: READ_FILE_TOOL, args }, token);
		return read.isError || read.blocked ? undefined : { no, what: `read_file ${path}`, isCommand: false, runs: false, text: lookedAt(read.text), at, ms: Date.now() - at, tool: READ_FILE_TOOL, args };
	}

	/**
	 * AI-85: the commands that showed the cases run once more on the corrected work, each once. Where the same line comes out, that
	 * shows it. Where another one does, somebody reads what came out for these cases only. `finding`: what was wrong with it.
	 */
	private async seenAgain(cases: readonly { readonly id: string; readonly evidence: IEvidence; readonly finding: IFinding | undefined }[], before: readonly ILookCall[], ran: Map<string, IProofRun>, list: LookList, token: CancellationToken): Promise<readonly ISeenNow[]> {
		const { host } = this;
		const all: ISeenNow[] = [];
		const ask: (ISeenAgain & { readonly at: number })[] = [];
		const calls = new Map<number, ILookCall | string>();
		const texts = new Map<string, ILookCall | undefined>();
		// (in the order they had: "list", "done 1", and the very same "list" again)
		for (const { evidence: { call } } of [...cases].sort((a, b) => a.evidence.call.no - b.evidence.call.no)) {
			if (!calls.has(call.no)) {
				const of = cases.filter(c => c.evidence.call.no === call.no);
				calls.set(call.no, token.isCancellationRequested ? STOPPED : await this.callAgain(call, before, [...new Set(of.map(c => c.id))], Math.max(...of.map(c => c.evidence.call.seconds ?? TRY_SECONDS.usual)), ran, token));
			}
		}
		for (const [at, { id, evidence, finding }] of cases.entries()) {
			const now = calls.get(evidence.call.no)!;
			if (typeof now === 'string') {
				all[at] = { is: 'open', why: now };
			} else if (now === evidence.call) {
				// (what it looked at is the very same)
				all[at] = { is: finding ? 'wrong' : 'right', evidence };
			} else if (now.failed) {
				// (that it does not come to an end was what is wrong)
				all[at] = { is: 'wrong', evidence: { call: now, quote: saysTheSame(evidence, now) ? evidence.quote : now.text.split('\n')[0] } };
			} else if (!finding && saysTheSame(evidence, now)) {
				all[at] = { is: 'right', evidence: { call: now, quote: evidence.quote } };
			} else {
				const { text, inFiles } = list.caseOf(id)!.case;
				const named = inFiles ? [...new Set([...textsRead(evidence.call.what), ...textsNamed(text)])].slice(0, MOST_TEXTS) : [];
				for (const path of named) {
					texts.set(path, texts.has(path) ? texts.get(path) : await this.textNow(path, before.length + texts.size + 1, token));
				}
				ask.push({ id, at, now, texts: named.flatMap(p => texts.get(p) ?? []), quote: evidence.quote, wrong: finding && (finding.what || finding.seen) });
			}
		}
		let said: ReturnType<typeof readAgain>;
		let again = 1;
		/** What shows the verdict on one of them. A text: why nothing does. Undefined: he gives none. */
		const shownBy = (i: number): IEvidence | string | undefined => {
			const [v, { at, now, texts }] = [said?.get(i + 1), ask[i]];
			const by = !v || v.is === 'not_shown' ? undefined : evidenceFor({ call: now.no, quote: v.quote }, [now, ...texts ?? []], { isFact: true, isRight: v.is === 'right', of: cases[at].id });
			// (a fault beside the list, and the very line that showed it is there again: he is asked once)
			return again > 0 && v?.is === 'right' && typeof by === 'object' && list.caseOf(cases[at].id)!.case.fault && by.quote === ask[i].quote ? SAME_LINE : by;
		};
		if (ask.length && !token.isCancellationRequested) {
			await this.aside(AGAIN, 'read what comes out after the corrections', { systemPrompt: AGAIN_PROMPT, userMessage: againRequest(ask, list, { message: host.userMessage, rules: host.rules, known: this.known, language: host.language }), tools: [], maxSteps: 3 }, {
				invokeTool: async () => ({ text: 'There are no tools.', isError: true }),
				onAnswer: reply => {
					const now = readAgain(reply);
					said = now && new Map([...said ?? [], ...now]) || said;
					const bare = ask.flatMap((_, i) => { const why = shownBy(i); return typeof why === 'string' ? [{ n: i + 1, why }] : []; });
					return !said ? 'Reply with the JSON only.' : bare.length && again-- > 0 ? quoteAgain(bare) : undefined;
				}
			}, () => said ? undefined : 'Its reply could not be read', token);
		}
		ask.forEach(({ at }, i) => {
			const [v, by] = [said?.get(i + 1), shownBy(i)];
			all[at] = v && v.is !== 'not_shown' && typeof by === 'object' ? { is: v.is, evidence: by, ...(v.is === 'wrong' ? { why: v.what || by.quote } : {}) }
				: { is: 'open', why: token.isCancellationRequested ? STOPPED : 'The corrections changed what the check saw here, and the new result does not show whether this is right' + (v?.is === 'not_shown' && v.what ? `: ${v.what}` : '') };
		});
		return all;
	}

	/**
	 * AI-121: after the corrections every command that showed a case runs once more, and nearly all of them stand alone: these run
	 * at the same time. (Seen in a comparison: 5 to 15 of them one after the other, the longest part of what the user waited for.)
	 * What says the same as before counts, and what ends well where something was wrong. Anything else can come from what ran
	 * beside it: that one runs again by itself, in its place in the order.
	 */
	private async atTheSameTime(cases: readonly { readonly id: string; readonly evidence: IEvidence; readonly finding: IFinding | undefined }[], proofs: readonly { readonly id: string; readonly proof: string }[], before: readonly ILookCall[], ran: Map<string, IProofRun>, token: CancellationToken): Promise<void> {
		const isAlone = (c: Pick<ILookCall, 'no' | 'what'>) => !neededBefore(c, before).length && printedFolder(c, before, p => this.isInWork(p)) === undefined;
		const calls = new Map(cases.map(c => [c.evidence.call.what, c.evidence.call]));
		const all = [
			...[...calls.values()].sort((a, b) => a.no - b.no).filter(c => c.isCommand && c.runs && c.picture === undefined && !c.from && !c.failed && !c.changes && isAlone(c)).map(({ what, seconds }) => {
				const of = cases.filter(c => c.evidence.call.what === what);
				return { what, seconds, ids: of.map(c => c.id), isSure: ({ result, call }: IProofRun) => of.every(c => saysTheSame(c.evidence, call) || !!c.finding && result.exitCode === 0) };
			}),
			...proofs.filter((p, i) => !calls.has(p.proof) && proofs.findIndex(x => x.proof === p.proof) === i && isAlone({ no: before.length + 1, what: p.proof })).map(({ proof, id }) => {
				return { what: proof, seconds: undefined, ids: [id], isSure: ({ result }: IProofRun) => result.exitCode === 0 };
			})
		];
		if (all.length < 2) {
			return;
		}
		// (one that is made of several takes the places of all that run in it)
		await inPlaces(all.map(({ what, seconds, ids, isSure }) => ({
			places: placesOf(what),
			run: async () => {
				if (token.isCancellationRequested) {
					return;
				}
				await this.temporary.makeRoom(what);
				const now = await this.prove(ids, what, this.text, token, seconds);
				if (now && now.result.notRun === undefined && !now.result.timedOut && !now.result.changed.length && isSure(now)) {
					ran.set(what, now);
				}
			}
		})));
	}

	/** Each command once: `ran` has what ran after the corrections. */
	private async onceMore(command: string, cases: readonly string[], seconds: number, ran: Map<string, IProofRun>, token: CancellationToken): Promise<IProofRun> {
		const had = ran.get(command);
		if (had) {
			return had;
		}
		await this.temporary.makeRoom(command);
		const now = (await this.prove(cases, command, this.text, token, seconds))!;
		ran.set(command, now);
		return now;
	}

	/** What has to run once more before this one shows anything of the work as it is now. A text: why that comes to nothing. */
	private async prepare(call: Pick<ILookCall, 'no' | 'what' | 'from' | 'fromToo'>, calls: readonly ILookCall[], ran: Map<string, IProofRun>, token: CancellationToken, all?: boolean): Promise<string | undefined> {
		const needed = neededBefore(call, calls, all);
		// (when a file is missing, all of them run)
		const spared = all ? [] : doneAgain(needed, call);
		for (const { what, code, failed, seconds = TRY_SECONDS.usual } of needed.filter(c => !spared.includes(c))) {
			if (token.isCancellationRequested) {
				return STOPPED;
			}
			if (!ran.has(what)) {
				// (what ran before this one shows how it was then)
				ran.delete(call.what);
			}
			const { result: r } = await this.onceMore(what, [], seconds, ran, token);
			const why = r.notRun !== undefined ? `did not run: ${oneLine(r.notRun)}` : r.timedOut && !failed ? 'did not come to an end' : getsReady(what) && code === 0 && r.exitCode !== 0 ? `ends with ${r.exitCode}: ${oneLine(cutMiddle(r.output.trim(), 300))}` : undefined;
			if (why) {
				return `After the corrections nothing shows it: "${oneLine(what, 200)}", which has to run before, ${why}`;
			}
		}
		return undefined;
	}

	/**
	 * AI-104: a file it needs is not there, and it was the first time: that says nothing of the work. Whatever made something
	 * before it runs once more, and then this one. (A program that lacks a file after that lacks it because of the work.)
	 */
	private async withItsFiles(call: Pick<ILookCall, 'no' | 'what' | 'from' | 'fromToo'>, command: string, first: string, cases: readonly string[], seconds: number, calls: readonly ILookCall[], ran: Map<string, IProofRun>, token: CancellationToken): Promise<IProofRun | string> {
		const now = await this.onceMore(command, cases, seconds, ran, token);
		const before = neededBefore(call, calls, true);
		if (!missesFile(now.result.output, first, before) || before.every(c => ran.has(c.what))) {
			return now;
		}
		const not = await this.prepare(call, calls, ran, token, true);
		ran.delete(command);
		return not ?? this.onceMore(command, cases, seconds, ran, token);
	}

	/** A picture shows nothing new, unless the same one is there again. */
	private async isSamePicture(call: ILookCall, calls: readonly ILookCall[], ran: Map<string, IProofRun>, token: CancellationToken): Promise<boolean> {
		const file = `'${call.picture!.replaceAll(`'`, `'\\''`)}'`;
		const read = async () => (await this.host.runCheck!(`cksum < ${file} && { stat -c %Y ${file} 2>/dev/null || stat -f %m ${file}; }`, 10, token).catch(() => undefined))?.output.trim().split('\n') ?? [];
		const [sum, time] = await read();
		if (!call.from) {
			// (one of the files of the work)
			return Number(time) <= call.at / 1000;
		}
		return !!sum && neededBefore(call, calls).length > 0 && await this.prepare(call, calls, ran, token) === undefined && (await read())[0] === sum;
	}

	/** The very same call: what it looked at is as it was. A text: why it shows nothing now. */
	private async callAgain(call: ILookCall, calls: readonly ILookCall[], cases: readonly string[], seconds: number, ran: Map<string, IProofRun>, token: CancellationToken): Promise<ILookCall | string> {
		if (call.picture !== undefined) {
			return await this.isSamePicture(call, calls, ran, token) ? call : OLD_PICTURE;
		}
		if (!call.from && printedFolder(call, calls, p => this.isInWork(p)) !== undefined) {
			return 'The check saw this in a temporary copy from before the corrections';
		}
		const not = await this.prepare(call, calls, ran, token);
		if (not !== undefined) {
			return not;
		}
		// (what it reads is what an earlier run has written: that ran again just now)
		const maker = call.from && ran.get(call.from.what)?.call;
		const [old, kept] = [call.from, maker].map(c => c && keptIn(c.text));
		const here = (t: string) => old && kept ? t.replaceAll(old, kept) : t;
		if (maker) {
			const files = (call.isCommand ? filesRead(call.what) : [{ folders: [], path: String(call.args?.path) }]).map(f => ({ ...f, path: here(f.path) }));
			if (old && !kept && files.some(f => f.path === old)) {
				// (short enough now to stand there itself)
				return { ...maker, no: call.no };
			}
			const times = await this.host.runCheck!(timesCommand(files), 10, token).catch(() => undefined);
			const since = Math.min(maker.at, ...(call.fromToo ?? []).map(c => ran.get(c.what)?.call?.at ?? maker.at));
			if (!areWrittenSince(times?.output ?? '', files, since)) {
				return 'After the corrections the file that showed it was not written again';
			}
		}
		if (!call.isCommand) {
			const at = Date.now();
			const read = await this.host.read({ id: this.newId(AGAIN, `${call.no}`), name: call.tool!, args: Object.fromEntries(Object.entries(call.args ?? {}).map(([k, v]) => [k, typeof v === 'string' ? here(v) : v])) }, token);
			return read.isError || read.blocked ? `This could not be read again after the corrections: ${oneLine(read.text, 200)}` : { ...call, text: lookedAt(read.text), at, ms: Date.now() - at };
		}
		const once = await this.withItsFiles(call, here(call.what), call.text, cases, seconds, calls, ran, token);
		if (typeof once === 'string') {
			return once;
		}
		const { result, call: now } = once;
		const isBroken = (output: string, code: number) => looksBroken(output, code) || unreadableCommand(output) !== undefined;
		// (that it ends with another number than before is no reason: what stands in it says which case is another one now)
		const why = result.notRun !== undefined ? `did not run: ${oneLine(result.notRun)}` : result.timedOut && !call.failed ? `did not come to an end: it was stopped after ${result.stoppedAfter ?? seconds} seconds`
			: !result.timedOut && isBroken(result.output, result.exitCode) && !isBroken(call.text, call.code ?? 0) ? `cannot run: ${oneLine(cutMiddle(result.output.trim(), 300))}` : undefined;
		// (what came out on the files from before the work is the same as ever)
		return why ? `After the corrections the command that showed it ${why}` : { ...now, no: call.no, runs: call.runs, ...(call.old !== undefined ? { old: call.old } : {}), ...(call.from ? { from: maker ?? call.from } : {}), ...(call.fromToo ? { fromToo: call.fromToo.map(c => ran.get(c.what)?.call ?? c) } : {}) };
	}

	/** AI-85: the runs of the look in which these files were written. */
	private async writtenBy(files: readonly IReadFile[], calls: readonly ILookCall[], token: CancellationToken): Promise<Pick<ILookCall, 'from' | 'fromToo'>> {
		const r = files.length && calls.some(c => c.runs) ? await this.host.runCheck!(timesCommand(files), 10, token).catch(() => undefined) : undefined;
		const by = writtenBy(r?.output ?? '', files, calls);
		return by ? { from: by.at(-1), ...(by.length > 1 ? { fromToo: by.slice(0, -1) } : {}) } : {};
	}

	/** AI-85: what a command that runs something only read beside it, from files that nothing in it has made, and the final answer. */
	private async wasThere(command: string, at: number, answer: string, token: CancellationToken): Promise<ILookCall['had']> {
		const parts = readingParts(command);
		const r = parts.length ? await this.host.runCheck!(aloneCommand(parts, at), 20, token).catch(() => undefined) : undefined;
		const read = r?.timedOut ? '' : r?.output.trim() ?? '';
		const isAnswer = /\bANSWER\b/.test(command);
		return read || isAnswer ? { from: [...read ? parts.map(p => `"${oneLine(p.line, 80)}"`) : [], isAnswer ? 'the final answer' : ''].filter(x => x).join(' and '), text: [read, isAnswer ? answer : ''].join('\n') } : undefined;
	}

	// ----- the end -----

	/** Why the finished work counts as not checked. */
	private get notThrough(): string {
		return this.look ? 'The check of the finished work was stopped before its end' : `${NOBODY_LOOKED}: ${this.notLooked ?? 'the check came to nothing'}`;
	}

	private end(result: IAgentLoopResult): IJobResult {
		const { store, budget, host, step, task } = this;
		const { job } = store;
		const { check, judgment, report } = this.attempt;
		const cancelled = this.token.isCancellationRequested;
		// (the turn that brought the accepted answer may have been the last one the user allows)
		const accepted = !!judgment && judgment.decision === 'continue';
		const reason: AgentStopReason | undefined = cancelled ? 'cancelled' : result.stopReason === 'done' || result.stopReason === 'no_progress' && (this.text || this.notReached) || accepted ? undefined : result.stopReason;
		const silent = !reason && !this.text && this.notReached === undefined;
		// (its answer is from before that)
		const isCut = !reason && !silent && !accepted && !!this.look && !report && this.notReached === undefined;
		if (!accepted) {
			this.noteOutdated(!reason);
		}
		this.endCorrections();
		if (!reason && !accepted && !silent && !isCut && this.notReached === undefined) {
			store.add({ e: 'judge', on: STEP, n: this.attempt.n, by: 'program', progress: 'progress', decision: 'continue', why: this.notThrough });
		}
		if (reason || silent || isCut || this.notReached !== undefined) {
			const why = this.notReached ?? (silent ? SILENT : isCut ? CUT_OFF : describeStopReason(reason!, result.error && host.mask(errorAsReason(result.error))));
			if (!report && !reason) {
				store.add({ e: 'report', on: STEP, n: this.attempt.n, by: this.notReached !== undefined ? 'blocked' : 'text', ...(this.notReached !== undefined ? { kind: 'impossible' as const } : {}), text: host.mask(why) });
			}
			store.add({ e: 'step_state', id: STEP, state: reason ? 'waiting' : 'failed', why });
			if (!isEnded(task)) {
				store.add({ e: 'task_state', task: TASK, state: reason ? 'cancelled' : 'failed', why });
			}
		} else {
			const open = check.filter(r => r.got !== 'pass').length;
			const why = !accepted ? this.notThrough : this.onlyRead ? ONLY_READ : undefined;
			store.add({ e: 'step_state', id: STEP, state: accepted && !open && !why ? 'accepted' : 'unproven', ...(why ? { why } : {}) });
			const files = [...new Map(step.attempts.flatMap(a => a.files).map(f => [f.path, f])).values()];
			store.add({ e: 'result', task: TASK, text: host.mask(this.text), files });
			store.add({ e: 'task_state', task: TASK, state: 'completed' });
		}
		const open = openPoints(job);
		const state: JobEnd = reason === 'error' ? 'error' : reason ? 'stopped' : open.length ? 'not_done' : 'done';
		store.add({ e: 'end', state, ...(reason ? { why: describeStopReason(reason, result.error && host.mask(errorAsReason(result.error))) } : open.length ? { why: runOutcome(job)?.head || open[0] } : {}) });
		const use = budget.total();
		return {
			finalText: oneAiAnswer(host.mask(this.text || result.finalText), job, step),
			stopReason: reason ?? (state === 'not_done' ? 'no_progress' : 'done'),
			steps: use.turns, toolCalls: this.calls - this.callsBefore, usage: use.usage, usageByModel: use.byModel,
			notices: [...new Set([...this.loopNotices, ...job.notes.slice(this.notesBefore).map(n => n.text)])],
			...(result.wrappedUp ? { wrappedUp: result.wrappedUp } : {}),
			...(reason && result.error ? { error: host.mask(result.error) } : {}),
			...(result.unreachable ? { unreachable: true } : {}),
			...(state !== 'done' ? { progress: { recent: host.mask(job.goal) } } : {}),
			job, open,
			...(this.otherProblems.length ? { otherProblems: this.otherProblems } : {}),
			...(silent ? { emptyAnswer: true } : {}),
			...(this.notReached !== undefined ? { notReached: this.notReached } : {}),
			...(this.answer ? { answer: this.answer.value } : {})
		};
	}
}
