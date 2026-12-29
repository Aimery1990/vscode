/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { AgentLoopEvent, IAgentImage, IAgentToolBudget, IAgentToolCall, IAgentToolExchange, IAgentToolOutcome, IMAGES_NOT_SUPPORTED_NOTICE, INoProgressHost } from '../../aiAgent/common/agentLoop.js';
import { ChangeEvidence } from '../../aiAgent/common/answerAccuracy.js';
import { withBlockClosed } from '../../aiAgent/common/codeBlock.js';
import { READ_FILE_TOOL } from '../../aiAgent/common/codingTools.js';
import { EXPLORE_TOOL } from '../../aiAgent/common/exploreTool.js';
import { FileProgress, recordChanges } from '../../aiAgent/common/fileProgress.js';
import { IIntentTimeline } from '../../aiAgent/common/intentPlan.js';
import { REPLY_BROKE_OFF } from '../../aiAgent/common/modelReach.js';
import { addUsage, mergeModelUsage } from '../../aiAgent/common/modelRouting.js';
import { INotRun } from '../../aiAgent/common/notRun.js';
import { SeenInToolResults } from '../../aiAgent/common/referenceCheck.js';
import { IShortenedResults } from '../../aiAgent/common/repeatFileReads.js';
import { IChangeCalls, ICommitMade } from '../../aiAgent/common/runEvidence.js';
import { IToolArgsProblem, toolArgsProblemSummary } from '../../aiAgent/common/toolArgs.js';
import { createCentralAccuracyCheck } from '../common/agentCentralAnswerAccuracy.js';
import { AgentCentralAnswerText, IAnswerPlace, IReplyPlace } from '../common/agentCentralAnswerText.js';
import { AgentCentralCallRecord, AgentCentralClaimGuard } from '../common/agentCentralClaimGuard.js';
import { wrapUpRowLabel } from '../common/agentCentralConclusion.js';
import { cutMiddleForChat, IChatFullText, shownText } from '../common/agentCentralFullText.js';
import { AgentCentralProgress } from '../common/agentCentralProgress.js';
import { createCentralReferenceCheck, ICentralReferenceCheckDeps } from '../common/agentCentralReferenceCheck.js';
import { AgentCentralRepeatedReads, isAgentCentralReadTool } from '../common/agentCentralRepeatReads.js';
import { DoneActions } from '../common/agentCentralTryAgain.js';
import { quotedLines } from '../common/agentCentralWebChat.js';
import { createCentralExplore, ICentralExploreHost } from './agentCentralExplore.js';

/*
 * AI-07: the conversations with the model that one Agent Central answer is made of. Until now an answer was one
 * conversation; the agent engine works on it with several (one per task, some at the same time, and the Verifier's). So
 * what belongs to one conversation is an object of its own ({@link ICentralWorker}, like ICardWorker of the AI Agent
 * card): the way to its tools (a repeated read is not run again, the reminders, the explore helper), its events, what its
 * calls showed and did, the checks of its text that need no model. What they share is in {@link AgentCentralAnswer}: the
 * Markdown the user reads, the calls of all of them together, the numbers of the turns, the tokens, the step limit. The
 * chat widget makes one per answer; it decides everything that holds for the whole answer and runs the calls
 * (_runChatToolCall).
 */

/**
 * CI-146: the parameters and the result of a tool call are shown in the chat bubble up to this length. An answer with
 * many tool calls stayed under the markdown renderer's limit (100,000 characters; text after it is dropped), so the
 * answer's last lines (e.g. the step limit line) stay visible. CI-148: what the model got is said truthfully
 * (describeToolResultForChat): all of the result, or only its beginning when it was cut.
 */
export const CHAT_TOOL_TEXT_MAX = 2500;

/**
 * CI-175: the chat block of a tool call that was not run because its arguments were not valid JSON: the plain reason,
 * the parser's own error and what the AI sent (its beginning and its end when it is long; `fullTexts` gets the whole).
 */
function toolArgsProblemForChat(toolId: string, problem: IToolArgsProblem, fullTexts?: IChatFullText[]): string {
	// shortened for display; the full text is kept with the answer (Copy copies all of it)
	const raw = shownText(problem.raw, t => cutMiddleForChat(t, CHAT_TOOL_TEXT_MAX), fullTexts);
	const quoted = raw.split('\n').join('\n> ');
	return `\n\n> **AI Invoking Tool:** \`${toolId}\`\n>\n> **Not run:** ${toolArgsProblemSummary(problem)}.\n>\n> Original error: ${quotedLines(problem.parserError)}\n>\n> **What the AI sent (${problem.length.toLocaleString('en-US')} characters):**\n> \`\`\`\`text\n> ${quoted}\n> \`\`\`\`\n\n`;
}

/** What a tool call of the chat tells besides its text. */
export interface IChatToolOutcome {
	failed?: boolean;
	/** CI-216: the AI's reason for the call (its step_why). */
	why?: string;
	/** CI-216: a short note for the call's step row. */
	note?: string;
	/** CI-217: the result left protected items out (the key of the call, for the step's "Allow access..."). */
	leftOutKey?: string;
	/** CI-246: the call was not run: who or what stopped it (for its step row). */
	notRun?: INotRun;
	/** CI-264: it touched something protected (undefined: not looked at). */
	protected?: boolean;
	/** CI-251: the files and commits the call made. */
	made?: { readonly changedFiles?: readonly string[]; readonly overwritten?: readonly string[]; readonly overwrittenBeside?: readonly string[]; readonly commits?: readonly ICommitMade[]; readonly commandFailed?: true };
	/** AI-35: the pictures the call opened, for the model. */
	images?: readonly IAgentImage[];
	/** CI-217: gives the conversation of the call its new result when the user runs it again. False: the conversation is over. */
	readonly ranAgain?: (exchange: IAgentToolExchange) => boolean;
}

/** What the widget gives the conversations of one answer. All of it belongs to the answer or to its chat. */
export interface ICentralAnswerHost {
	/** The answer's Markdown. */
	readonly shown: AgentCentralAnswerText;
	/** CI-172: the fake-claim guard of the answer; it gets the calls of every conversation. */
	readonly claimGuard: AgentCentralClaimGuard;
	/** UI-154: gets every loop event (the live status line and step rows). */
	readonly progress?: AgentCentralProgress;
	/** UI-154: called after the progress changed. */
	readonly onProgress?: () => void;
	/** What the answer collects besides its text. */
	readonly extras?: {
		/** UI-212: the calls that ran, with their results, and the actions that are not done twice (Try again). */
		readonly done: IAgentToolExchange[];
		readonly doneBefore?: DoneActions;
		/** UI-188: the plan of this answer and its timeline. */
		intent?: IIntentTimeline;
		readonly onIntent?: () => void;
	};
	/** The step limit of an answer that does not build (Infinity: none). */
	readonly maxSteps: number;
	/** CI-188: which older tool results the loop shortens. */
	readonly shortened?: IShortenedResults;
	/** UI-187: every message AnyAgent adds names the answer language. */
	readonly languageRule: string;
	/** CI-193: the explore helper; undefined: no automatic model choice, or no tools. */
	readonly explore?: Omit<ICentralExploreHost, 'block'>;
	/** CI-205: how the reference check looks names up; undefined: no answer checks (UI-196: Quick). */
	readonly references?: Pick<ICentralReferenceCheckDeps, 'lookUp' | 'folders' | 'ignore'>;
	/** Runs a tool call of the conversation `worker` with every check of Agent Central and writes its block at `block`; `call.id` is unique in the answer. */
	runTool(call: IAgentToolCall, token: CancellationToken, block: IAnswerPlace, outcome: IChatToolOutcome, worker: string, conversation: string): Promise<string>;
	/** CI-217: calls of earlier answers of the chat the user ran again, and what "Try again" goes on with (UI-212): who asks first gets them. */
	takeToolExchanges(): readonly IAgentToolExchange[];
	/** CI-217: a conversation ended before it took these: they go to the next answer of the chat. */
	keepToolExchanges(exchanges: readonly IAgentToolExchange[]): void;
	/** UI-145: called when the model refused the images (the message was sent without them). */
	readonly onImagesRefused?: () => void;
}

/** AI-07: where an event of a conversation belongs in the job of the answer. */
export interface ICentralPlace {
	/** Its text is the answer the user reads. */
	readonly answers?: boolean;
	/** The task and step it works on ("Login page, step 2 of 4"). */
	readonly where?: string;
	/** It works beside the task (the plan, the tests, a check, a decision): what it does now ("Checking the answer"). */
	readonly beside?: string;
}

/**
 * One conversation with the model, with everything that belongs to it alone. Several can go on at the same time in one
 * answer, and their models give the same call ids and turn numbers.
 */
export interface ICentralWorker {
	readonly name: string;
	readonly role: string;
	/** Runs a tool call with every check of Agent Central. */
	invokeTool(call: IAgentToolCall, token: CancellationToken, budget?: IAgentToolBudget): Promise<IAgentToolOutcome>;
	/** Everything the loop reports. Without a place (an answer that is no job) its text is the answer the user reads. */
	onEvent(event: AgentLoopEvent, place?: ICentralPlace): void;
	/** Writes a line of AnyAgent into the answer, under what this conversation wrote (what a check found, a note). */
	write(text: string): void;
	takeToolExchanges(): readonly IAgentToolExchange[];
	/** UI-187 / CI-247: when its calls only repeat what the model already has. */
	readonly noProgress: Required<Pick<INoProgressHost, 'repeated' | 'restart' | 'bind'>>;
	/** The checks of a text that need no model call: references that do not exist (CI-205), files called done without a change and sums (CI-215). Returns what the model is told when something is wrong. */
	checkText(text: string, token: CancellationToken, budget?: IAgentToolBudget): Promise<string | undefined>;
	/** UI-190: its last text goes back to the model: the next one takes its place in the answer. */
	onAnswerSentBack(): void;
	/** What its calls really did, for the check of its text. The answer the user reads speaks for all conversations: there it is what all of them did. */
	did(): { readonly list: string; readonly calls: IChangeCalls };
	/** The files it read, the newest first. */
	filesRead(): readonly string[];
	/** Its loop is over. */
	end(): void;
}

type IUsageEvent = AgentLoopEvent & { readonly kind: 'usage' };

/** What tool calls showed and did: what a text is held against. */
export interface ICallFacts {
	readonly calls: AgentCentralCallRecord;
	/** CI-214: names and paths the tool results showed are real (never sent back) */
	readonly seenInResults: SeenInToolResults;
	/** CI-215: files claimed as done need a commit / diff / file change of the tool results; an estimate must add up */
	readonly changeEvidence: ChangeEvidence;
}

/** One answer of Agent Central: what its conversations share, and `makeWorker` for each of them. */
export class AgentCentralAnswer {
	/** What the calls of all conversations showed and did. */
	readonly all: ICallFacts;
	/** The repeated reads of each conversation. */
	private readonly repeats: AgentCentralRepeatedReads[] = [];
	/** Each loop counts its turns from 1; in the answer (the step rows, the status line) every turn has its own number. */
	private turns = 0;
	/** The newest usage event of each loop: its total is only its part of the answer's. */
	private readonly used = new Map<object, IUsageEvent>();
	/** AI-07: the text that is the answer now. The next one that is an answer takes its place, whoever writes it. */
	private standing = '';
	private refusedImages = false;
	private conversations = 0;
	/** AI-07: what the calls gave the tickets and templates: the same value again is no change. */
	private readonly records = new FileProgress();

	constructor(readonly host: ICentralAnswerHost) {
		this.all = { calls: host.claimGuard, seenInResults: new SeenInToolResults(), changeEvidence: new ChangeEvidence() };
	}

	/** A conversation of this answer. `name`: its own ('' for the only one). */
	makeWorker(name: string, role: string): ICentralWorker {
		// CI-167: a repeated read is not run again. UI-187: also file ranges inside one
		// already read (one re-read when the earlier result was shortened), and calls that bring nothing new end the reading
		const repeats = new AgentCentralRepeatedReads(this.host.shortened, this.host.languageRule);
		this.repeats.push(repeats);
		return createWorker(this, repeats, name, role);
	}

	/** CI-167: a conversation builds a workflow or template. */
	get isBuilding(): boolean {
		return this.repeats.some(r => r.isBuilding);
	}

	/** The number of a conversation that begins now: what one read is not in another one, also of the same task (ICodingToolContext.reader). */
	nextConversation(): number {
		return ++this.conversations;
	}

	/** The number of a turn that begins now. */
	nextTurn(): number {
		return ++this.turns;
	}

	/** The answer the user reads now, as the last conversation wrote it ('': there is none yet). */
	get text(): string {
		return this.standing;
	}

	/** A conversation writes (more of) an answer. `text`: what it wrote in this turn; `begins`: this is the first of it. */
	answers(text: string, begins: boolean): void {
		if (begins && this.standing.trim()) {
			// CI-214: the user reads one answer, not every try of it
			this.host.claimGuard.replaceSentBack(this.standing);
		}
		this.standing = text;
	}

	/** The tickets and templates a call that worked changed ("ticket U1-0002"). */
	recordsChanged(toolId: string, args: Readonly<Record<string, unknown>>, result: string): string[] {
		const parts = this.records.fresh(recordChanges(toolId, args, result));
		return [...new Set(parts.map(p => p.replace(/^((?:ticket|template) \S+) \/.*$/, '$1')))];
	}

	/** The model refused the images. True: nobody has said so in this answer. */
	imagesRefused(): boolean {
		const first = !this.refusedImages;
		this.refusedImages = true;
		return first;
	}

	/** The event of a loop with the tokens of all loops of the answer. */
	withAllTokens(e: IUsageEvent, of: object): IUsageEvent {
		this.used.set(of, e);
		const others = [...this.used].filter(([c]) => c !== of).map(([, u]) => u);
		return others.reduce((sum, u) => ({ ...sum, total: addUsage(sum.total, u.total), byModel: mergeModelUsage(sum.byModel, u.byModel) }), e);
	}

	/** After a call that may have changed something, the other conversations may read everything again. */
	ran(toolId: string, by: AgentCentralRepeatedReads): void {
		if (!isAgentCentralReadTool(toolId)) {
			this.repeats.filter(r => r !== by).forEach(r => r.changedElsewhere());
		}
	}
}

function createWorker(answer: AgentCentralAnswer, repeats: AgentCentralRepeatedReads, name: string, role: string): ICentralWorker {
	const { host } = answer;
	const own: ICallFacts = { calls: new AgentCentralCallRecord(), seenInResults: new SeenInToolResults(), changeEvidence: new ChangeEvidence() };
	// a call counts for its conversation and for the whole answer
	const both = [own, answer.all];
	let answers = true;
	const facts = () => answers ? answer.all : own;
	const filesRead = new Set<string>();
	/** CI-217: its calls the user ran again after opening access. */
	const exchanges: IAgentToolExchange[] = [];
	let ended = false;
	/** The turn that runs now: its number in this conversation (the one the model knows) and in the answer. */
	let step = 0;
	let turn = 0;
	let conversation = answer.nextConversation();
	/** A conversation can be several loops one after the other (a new plan): each counts its turns and tokens anew. */
	let loop = {};
	/** The id of a call where all conversations meet (their models give the same ids; the ids of a job are its own already). */
	const idInAnswer = (id: string) => name && !id.startsWith(`${name}/`) ? `${name}/${id}` : id;
	const inAnswer = (e: AgentLoopEvent): AgentLoopEvent => {
		switch (e.kind) {
			case 'notice':
			case 'intent':
				return e;
			case 'tool_call':
			case 'tool_result':
			case 'sent_back':
				return { ...e, step: turn, call: { ...e.call, id: idInAnswer(e.call.id) } };
			case 'usage':
				return { ...answer.withAllTokens(e, loop), step: turn };
			default:
				return { ...e, step: turn };
		}
	};
	// CI-214: the text of the current step (an answer sent back is replaced by the next one)
	let stepText = '';
	// Where it writes in the answer now: the block of its last call, or its words. A call may write there after it ended:
	// a request about a program it left in the background is answered while a later call looks at that program.
	let place: IReplyPlace | undefined;
	/** AI-07: it belongs to a job: the engine decides what goes back to the model, and its view says why. */
	let inJob = false;
	const write = (t: string) => {
		stepText += t;
		place ??= host.shown.place();
		place.write(t);
	};
	/** Its words and the lines of its checks: in the answer only when it is the answer. */
	const onToken = (t: string) => {
		if (answers) {
			write(t);
		}
	};
	const onCheckLine = (t: string) => {
		if (!inJob) {
			onToken(t);
		}
	};
	/** The words of its model. */
	const says = (t: string) => {
		if (inJob && answers && t) {
			const begins = !stepText;
			onToken(t);
			answer.answers(stepText, begins);
		} else {
			onToken(t);
		}
	};
	const onAnswerSentBack = () => {
		if (answers) {
			host.claimGuard.replaceSentBack(stepText);
		}
	};
	const explore = host.explore && createCentralExplore({
		...host.explore,
		// (several of them run at the same time: each has a place of its own)
		block: () => { place = undefined; return host.shown.place(); }
	});
	const checkReferences = host.references && createCentralReferenceCheck({
		...host.references,
		onRow: (label, full, ms) => { host.progress?.addReferenceRow(label, full, ms); host.onProgress?.(); },
		onToken: onCheckLine,
		get seen() { return facts().seenInResults; }
	});
	const checkAccuracy = createCentralAccuracyCheck({
		get evidence() { return facts().changeEvidence; },
		// a row only when something was flagged: the warning row
		onRow: (label, full, ms) => { host.progress?.addReferenceRow(label, full, ms, 'warning'); host.onProgress?.(); },
		onToken: onCheckLine,
		languageRule: host.languageRule
	});

	/** UI-145: one plain sentence in the answer; the images stay in the input. */
	const saysImagesRefused = () => {
		if (answer.imagesRefused()) {
			host.shown.place().write(`${host.shown.text.trim() ? '\n\n' : ''}*${IMAGES_NOT_SUPPORTED_NOTICE}*\n\n`);
			host.onImagesRefused?.();
		}
	};

	/**
	 * UI-187: after each tool call of an Agent Central answer: several calls in a row that brought nothing new get a
	 * note (returned, for the model, with a row in the steps); `already`: another reminder was given
	 * for this call. CI-247: when the model still goes on, the loop changes the approach once, then turns the tools off.
	 */
	const noProgressReminder = (toolId: string, text: string, blocked: boolean, already: boolean, args: unknown): string | undefined => {
		const action = repeats.afterCall(toolId, text, blocked, args);
		if (action !== 'remind' || already) {
			return undefined;
		}
		const reminder = repeats.noProgressReminder;
		host.progress?.addReferenceRow(repeats.noProgressRow, reminder, 0);
		host.onProgress?.();
		return reminder;
	};

	return {
		name, role,
		invokeTool: async (call, token, budget) => {
			// UI-212: an action of the answer being tried again is not done twice
			const already = host.extras?.doneBefore?.take(call);
			if (already) {
				return { text: already };
			}
			if (call.name === EXPLORE_TOOL && explore) {
				// CI-193: the helper on the Fast model, with Agent Central's own read tools and folders
				const o = await explore.invoke(call, token, budget);
				for (const f of both) {
					f.calls.recordCall(call.name, o.text, !!o.isError);
					f.seenInResults.add(o.text, !!o.isError, call.args);
					f.changeEvidence.add(call.name, call.args, o.text, !!o.isError);
				}
				return o;
			}
			const repeated = repeats.checkCall(call.name, call.args, step);
			if (repeated?.kind === 'block') {
				both.forEach(f => f.calls.recordCall(call.name, repeated.text, true));
				// UI-187: calls in a row that bring nothing new: a note, then the loop changes the approach (CI-247)
				const reminder = noProgressReminder(call.name, repeated.text, true, false, call.args);
				return { text: reminder ? `${repeated.text}\n\n${reminder}` : repeated.text, blocked: repeated.text, notRun: { by: 'skipped' } };
			}
			const outcome: IChatToolOutcome = {
				why: call.why,
				ranAgain: exchange => {
					if (!ended) {
						exchanges.push(exchange);
					}
					return !ended;
				}
			};
			place = host.shown.place();
			const text = await host.runTool({ ...call, id: idInAnswer(call.id) }, token, { write, fullTexts: place.fullTexts }, outcome, name, `${name}/${conversation}`);
			repeats.ran(call.name, call.args, text, step, !!outcome.failed);
			answer.ran(call.name, repeats);
			if (call.name === READ_FILE_TOOL && !outcome.failed && typeof call.args.path === 'string') {
				filesRead.delete(call.args.path);
				filesRead.add(call.args.path);
			}
			for (const f of both) {
				f.seenInResults.add(text, !!outcome.failed, call.args);
				outcome.made?.changedFiles?.forEach(p => f.seenInResults.changed.add(p));
				f.changeEvidence.add(call.name, call.args, text, !!outcome.failed);
				// a failed call is not a successful change (counted like a call that did not run)
				f.calls.recordCall(call.name, text, !!outcome.failed, { args: call.args, files: outcome.made?.changedFiles, commits: outcome.made?.commits });
			}
			const made = outcome.failed ? [] : answer.recordsChanged(call.name, call.args, text);
			if (made.length || !outcome.failed && outcome.made?.changedFiles?.length) {
				repeats.madeChange();
			}
			// UI-185: a read loop (one small piece at a time) gets a reminder to answer now, after the result the model reads
			const reminder = repeats.readLoopReminder(call.name, call.args);
			if (reminder) {
				host.progress?.addReferenceRow('Reminder to the AI: it has enough to answer, answer now', reminder, 0);
				host.onProgress?.();
			}
			// CI-247: a re-read of content the model no longer has is no repeat
			const noProgress = repeated && !repeated.counts ? undefined : noProgressReminder(call.name, text, !!repeated?.counts, !!reminder, call.args);
			// UI-187: a re-read of a shortened result says so
			const notes = [repeated?.kind === 'reread' ? repeated.text : undefined, reminder, noProgress].filter((n): n is string => !!n);
			const forModel = notes.length ? `${text}\n\n${notes.join('\n\n')}` : text;
			return { text: forModel, ...(outcome.failed ? { isError: true } : {}), ...(outcome.images ? { images: outcome.images } : {}), ...(outcome.note ? { note: outcome.note } : {}), ...(outcome.leftOutKey ? { leftOutKey: outcome.leftOutKey } : {}), ...(outcome.failed && outcome.notRun ? { notRun: outcome.notRun } : {}), ...(outcome.protected !== undefined ? { protected: outcome.protected } : {}), ...(outcome.failed ? {} : outcome.made), ...(made.length ? { made } : {}) };
		},
		onEvent: (e, at) => {
			inJob = !!at;
			answers = !at || !!at.answers;
			if (e.kind === 'step_start') {
				if (e.step === 1) {
					loop = {};
				}
				if (at?.beside === undefined) {
					turn = answer.nextTurn();
				}
				step = e.step;
				stepText = '';
				place = undefined;
			}
			if (at?.beside !== undefined) {
				host.progress?.handleBeside(e.kind === 'usage' ? answer.withAllTokens(e, loop) : e, at.beside);
				host.onProgress?.();
				if (e.kind === 'notice' && e.text === IMAGES_NOT_SUPPORTED_NOTICE) {
					saysImagesRefused();
				}
				return;
			}
			if (host.progress) {
				host.progress.stepLimit = host.maxSteps;
				host.progress.handle(inAnswer(e), at?.where);
				host.onProgress?.();
			}
			if (e.kind === 'intent' && host.extras) {
				// UI-188: the plan and its timeline (drawn above the answer, saved with it)
				host.extras.intent = e.timeline;
				host.extras.onIntent?.();
			}
			if (e.kind === 'tool_result' && !e.outcome.blocked && !e.outcome.notRun && !e.call.argsProblem) {
				host.extras?.done.push({ name: e.call.name, args: e.call.args, text: e.outcome.text, ...(e.outcome.isError ? { isError: true } : {}), ...(e.outcome.protected ? { protected: true } : {}) });
			}
			if (e.kind === 'tool_call' && inJob && answers && stepText && answer.text === stepText) {
				// (words before a call are no answer)
				answer.answers('', false);
			}
			if (e.kind === 'text_delta') {
				says(e.text);
			} else if (e.kind === 'reply_dropped') {
				if (inJob && answers) {
					answer.answers('', false);
				}
				if (e.because) {
					// (a loop is nothing to read, and the next question would send it to the model again)
					place?.takeBack(stepText.length);
					stepText = '';
					says(e.kept ?? '');
					onCheckLine(`${withBlockClosed(stepText).slice(stepText.length)}\n\n*${e.because}*\n\n`);
				} else if (stepText.trim()) {
					// (the user may have read it: it stays until the whole answer is there)
					write(`${withBlockClosed(stepText).slice(stepText.length)}\n\n*${REPLY_BROKE_OFF}*\n\n`);
				}
				if (!e.kept) {
					onAnswerSentBack();
					stepText = '';
					place = undefined;
				}
			} else if (e.kind === 'tool_result' && e.call.argsProblem) {
				// CI-175: the call was not run (its arguments were not valid JSON): the reason, the parser's error and what was sent
				both.forEach(f => f.calls.recordCall(e.call.name, e.outcome.text, true));
				place = host.shown.place();
				write(toolArgsProblemForChat(e.call.name, e.call.argsProblem, place.fullTexts));
			} else if (e.kind === 'notice' && wrapUpRowLabel(e.text)) {
				// UI-185: the wrap-up message was sent / the tools were turned off for the last steps (a row in the steps)
				host.progress?.addReferenceRow(wrapUpRowLabel(e.text)!, e.text, 0);
				host.onProgress?.();
			} else if (e.kind === 'notice' && e.text === IMAGES_NOT_SUPPORTED_NOTICE) {
				saysImagesRefused();
			}
		},
		write,
		takeToolExchanges: () => [...host.takeToolExchanges(), ...exchanges.splice(0)],
		noProgress: {
			repeated: () => repeats.repeated,
			restart: () => repeats.approachChanged(),
			bind: holds => { repeats.bind(holds); conversation = answer.nextConversation(); }
		},
		did: () => ({ list: facts().calls.didList(), calls: facts().calls.changeCalls() }),
		checkText: async (text, token, budget) => {
			// CI-205: first the references (free); an answer sent back for them is not judged by the model this time
			const refs = await checkReferences?.(text, budget, token);
			// CI-215: then done claims without evidence and estimates that do not add up (free, one round)
			const wrong = refs?.retry || checkAccuracy(text, budget)?.retry;
			if (wrong && !inJob) {
				// CI-214: the corrected answer takes the place of this one and its "sent back" line (not a second summary)
				onAnswerSentBack();
			}
			return wrong;
		},
		onAnswerSentBack,
		filesRead: () => [...filesRead].reverse(),
		end: () => {
			ended = true;
			if (exchanges.length) {
				host.keepToolExchanges(exchanges.splice(0));
			}
		}
	};
}
