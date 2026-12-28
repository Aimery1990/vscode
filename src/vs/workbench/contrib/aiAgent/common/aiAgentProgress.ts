/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { AgentStopReason, IAgentLoopProgress, redactSecret } from './agentLoop.js';
import { CACHED_INPUT_WEIGHT } from './agentLongRun.js';
import { IAiAgentChange } from './aiAgentChanges.js';
import { IIntentResume, IIntentTimeline, mapIntentResume, planOfCappedRun, readIntentResume } from './intentPlan.js';
import { PROTECTED_NOT_RECORDED, PROTECTED_ON_CONTINUE } from './protectedRecord.js';
import { COPY_LINES_TOOL, DELETE_FILE_TOOL, EDIT_FILE_TOOL, headTail, LIST_FILES_TOOL, LOOK_AT_IMAGE_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL, SEARCH_FILES_TOOL, WRITE_FILE_TOOL } from './codingTools.js';

/*
 * CI-191 (ANYAG-0842): an AI Agent card run that stopped before it finished (a limit, Stop or an error) keeps its
 * progress in the card value: the running notes and its last steps as text (secrets masked). "Continue" starts the
 * next round from it with a fresh budget; "Run" starts over. The card also shows "What was done", written from the
 * steps (files read, commands run, files written), so a stopped run never shows only "Token limit reached".
 */

/** Steps, tool calls, tokens and time of one round or of all rounds of a task. */
export interface IAiAgentRoundTotals {
	readonly steps: number;
	readonly toolCalls: number;
	readonly input: number;
	readonly output: number;
	readonly cached: number;
	readonly durationMs: number;
}

/** AI-07: the job of a run (orchestration/jobModel.ts) as a saved value names it. The job itself is in the run log (browser/orchestration/savedJob.ts reads it). */
export interface IJobRef {
	readonly id: string;
	/** The log that holds it: its name without the ending (runLogFiles). Undefined: the run had no log. */
	readonly log?: string;
}

/** The job as the record of a run names it: what is shown before its log is read. */
export interface IJobRecord extends IJobRef {
	/** The tasks that are worked on themselves (jobCounts), and how many of them are done. */
	readonly tasks: number;
	readonly done: number;
	/** UI-223: how many tool calls it made, also outside of the steps (missing: saved before that was counted). */
	readonly calls?: number;
}

/** What a stopped run saves so "Continue" can go on from it. */
export interface IAiAgentProgress {
	readonly version: 1;
	/** Rounds done so far (1 after the first run). */
	readonly rounds: number;
	/** The text the next round starts from: notes, last steps, partial answer and what was done (secrets masked). */
	readonly text: string;
	/** The running notes alone (the next round's first fold merges them). */
	readonly notes?: string;
	/** The totals of all rounds so far. */
	readonly totals: IAiAgentRoundTotals;
	readonly savedAt: string;
	/** CI-247: the plan, with the items set aside and the rounds each item had. */
	readonly plan?: IIntentResume;
	/** CI-259: where the restore points of the run are (browser/restorePointRun.ts). */
	readonly restorePoints?: string;
	/** AI-07: the job Continue goes on with (undefined: a run from before the agent engine). */
	readonly job?: IJobRef;
	/** AI-07: the conversation each task that is not done was left in (notes and last steps, secrets masked), by the id of the task. */
	readonly tasks?: Readonly<Record<string, string>>;
}

/** The progress text is at most this long (it is saved in the card value and sent to the model on Continue). */
export const AI_AGENT_PROGRESS_MAX_CHARS = 40000;
/** AI-07: the same for what one task of a job was left in, and for all of them together (then each gets less). */
export const JOB_TASK_LEFT_MAX_CHARS = 12000;
export const JOB_TASKS_LEFT_MAX_CHARS = 120000;

export const ZERO_TOTALS: IAiAgentRoundTotals = { steps: 0, toolCalls: 0, input: 0, output: 0, cached: 0, durationMs: 0 };

export function addTotals(a: IAiAgentRoundTotals, b: IAiAgentRoundTotals): IAiAgentRoundTotals {
	return { steps: a.steps + b.steps, toolCalls: a.toolCalls + b.toolCalls, input: a.input + b.input, output: a.output + b.output, cached: a.cached + b.cached, durationMs: a.durationMs + b.durationMs };
}

function num(v: unknown): number {
	return typeof v === 'number' && isFinite(v) && v >= 0 ? v : 0;
}

export function pickTotals(v: unknown): IAiAgentRoundTotals | undefined {
	if (!v || typeof v !== 'object' || Array.isArray(v)) {
		return undefined;
	}
	const o = v as Record<string, unknown>;
	return { steps: num(o.steps), toolCalls: num(o.toolCalls), input: num(o.input), output: num(o.output), cached: num(o.cached), durationMs: num(o.durationMs) };
}

const fieldsOf = (v: unknown): Record<string, unknown> => v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {};

function pickJobRef(v: unknown): IJobRef | undefined {
	const { id, log } = fieldsOf(v);
	return typeof id === 'string' && id ? { id, ...(typeof log === 'string' && log ? { log } : {}) } : undefined;
}

/** AI-07: the job a saved run names (undefined: a run without one, or not usable). */
export function pickJobRecord(v: unknown): IJobRecord | undefined {
	const ref = pickJobRef(v);
	const { tasks, done, calls } = fieldsOf(v);
	return ref && { ...ref, tasks: Math.floor(num(tasks)), done: Math.floor(num(done)), ...(num(calls) >= 1 ? { calls: Math.floor(num(calls)) } : {}) };
}

/** The saved progress of a card value (undefined: none, or not usable). */
export function pickAiAgentProgress(v: unknown): IAiAgentProgress | undefined {
	if (!v || typeof v !== 'object' || Array.isArray(v)) {
		return undefined;
	}
	const o = v as Record<string, unknown>;
	if (o.version !== 1 || typeof o.text !== 'string' || !o.text.trim()) {
		return undefined;
	}
	const job = pickJobRef(o.job);
	const tasks = Object.entries(fieldsOf(o.tasks)).filter((e): e is [string, string] => typeof e[1] === 'string' && !!e[1].trim());
	return {
		version: 1,
		rounds: Math.max(1, Math.floor(num(o.rounds)) || 1),
		text: o.text,
		...(typeof o.notes === 'string' && o.notes.trim() ? { notes: o.notes } : {}),
		totals: pickTotals(o.totals) ?? ZERO_TOTALS,
		savedAt: typeof o.savedAt === 'string' ? o.savedAt : '',
		...(readIntentResume(o.plan) ? { plan: readIntentResume(o.plan) } : {}),
		...(typeof o.restorePoints === 'string' && o.restorePoints ? { restorePoints: o.restorePoints } : {}),
		...(job ? { job } : {}),
		...(tasks.length ? { tasks: Object.fromEntries(tasks) } : {})
	};
}

/** One line of the trace the summary reads (IAiAgentTraceEntry). */
interface ITraceLike {
	readonly kind: string;
	readonly tool?: string;
	readonly args?: string;
	readonly isError?: boolean;
}

function argOf(args: string | undefined, key: string): string | undefined {
	if (!args) {
		return undefined;
	}
	try {
		const v = (JSON.parse(args) as Record<string, unknown>)[key];
		return typeof v === 'string' && v.trim() ? v.trim() : undefined;
	} catch {
		const m = new RegExp(`"${key}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`).exec(args);
		return m?.[1];
	}
}

function listOf(items: readonly string[], shown: number, quote = false): string {
	const unique = [...new Set(items)];
	const words = unique.slice(0, shown).map(i => quote ? `"${i.length > 80 ? `${i.slice(0, 77)}...` : i}"` : (i.length > 120 ? `${i.slice(0, 117)}...` : i));
	return `${words.join(quote ? ', ' : '; ')}${unique.length > shown ? ` and ${unique.length - shown} more` : ''}`;
}

/**
 * "What was done", written from the steps of a run (not by the model): files read, commands run, searches, files
 * written, other tools. Numbered, one item per line.
 */
export function whatWasDone(trace: readonly ITraceLike[], changes: readonly IAiAgentChange[], folder?: string): string {
	// paths inside the agent's first folder are shown relative to it (shorter)
	const base = folder?.replace(/[/\\]+$/, '');
	const short = (p: string) => base && (p.startsWith(`${base}/`) || p.startsWith(`${base}\\`)) ? p.slice(base.length + 1) : p;
	const read: string[] = [];
	const commands: string[] = [];
	const searches: string[] = [];
	const listed: string[] = [];
	const other = new Map<string, number>();
	let failed = 0;
	// (a call that touched a protected location: that it was made, not what)
	const what = (t: ITraceLike, key: string) => t.args === PROTECTED_NOT_RECORDED ? PROTECTED_NOT_RECORDED.replace(/\.$/, '') : argOf(t.args, key);
	for (const t of trace) {
		if (t.kind !== 'tool' || !t.tool) {
			continue;
		}
		if (t.isError) {
			failed++;
		}
		switch (t.tool) {
			case READ_FILE_TOOL: case LOOK_AT_IMAGE_TOOL: read.push(short(what(t, 'path') ?? '(a file)')); break;
			case RUN_COMMAND_TOOL: if (!argOf(t.args, 'background_id')) { commands.push(what(t, 'command') ?? '(a command)'); } break;
			case SEARCH_FILES_TOOL: searches.push(what(t, 'query') ?? ''); break;
			case LIST_FILES_TOOL: listed.push(short(what(t, 'folder') ?? '.')); break;
			// the files written are listed from the changes
			case WRITE_FILE_TOOL: case EDIT_FILE_TOOL: case COPY_LINES_TOOL: case DELETE_FILE_TOOL: break;
			default: other.set(t.tool, (other.get(t.tool) ?? 0) + 1);
		}
	}
	const files = changes.filter(c => c.kind === 'file_created' || c.kind === 'file_changed' || c.kind === 'file_deleted');
	const items: string[] = [];
	if (read.length) {
		items.push(`Read ${read.length} file${read.length === 1 ? '' : 's'}: ${listOf(read, 12)}.`);
	}
	if (commands.length) {
		items.push(`Ran ${commands.length} command${commands.length === 1 ? '' : 's'}, for example: ${listOf(commands.slice(-8), 8)}.`);
	}
	if (searches.length) {
		items.push(`Searched ${searches.length} time${searches.length === 1 ? '' : 's'} for: ${listOf(searches.filter(Boolean), 8, true)}.`);
	}
	if (listed.length) {
		items.push(`Listed the files of ${listOf(listed, 6)}.`);
	}
	if (files.length) {
		items.push(`Wrote or changed ${files.length} file${files.length === 1 ? '' : 's'}: ${files.map(f => `${f.title || f.id} (${f.kind === 'file_created' ? 'created' : f.kind === 'file_deleted' ? 'deleted' : 'changed'})`).join(', ')}.`);
	} else if (read.length || commands.length) {
		items.push('Wrote no files.');
	}
	const others = changes.filter(c => !files.includes(c) && c.kind !== 'command' && c.kind !== 'component');
	if (others.length) {
		items.push(`Changed ${others.length} other thing${others.length === 1 ? '' : 's'}: ${others.slice(0, 6).map(c => `${c.id}${c.what ? ` (${c.what})` : ''}`).join(', ')}${others.length > 6 ? ` and ${others.length - 6} more` : ''}.`);
	}
	if (other.size) {
		items.push(`Other tools: ${[...other.entries()].map(([id, n]) => n > 1 ? `${id} x${n}` : id).join(', ')}.`);
	}
	if (failed) {
		items.push(`${failed} tool call${failed === 1 ? '' : 's'} failed.`);
	}
	return items.length ? items.map((it, i) => `${i + 1}. ${it}`).join('\n') : '1. No tool was used.';
}

/** The heading of the "What was done" part of a stopped run's answer. */
export const WHAT_WAS_DONE_TITLE = 'What was done (written by AnyAgent from the steps, because the run stopped before it finished):';

/** A stopped run's answer: the partial answer (if any), then "What was done". */
export function partialAnswerWithSummary(partial: string, summary: string): string {
	const p = partial.trim();
	return `${p ? `${p}\n\n---\n\n` : ''}${WHAT_WAS_DONE_TITLE}\n${summary}`;
}

/** Masks secrets (and the API key) in a text that is saved or sent again. */
function clean(text: string, apiKey: string | undefined): string {
	return maskSecretsInTextForWeb(redactSecret(text, apiKey));
}

/** The progress a stopped run saves. */
export function buildAiAgentProgress(input: {
	readonly loop?: IAgentLoopProgress;
	readonly partialAnswer: string;
	readonly whatWasDone: string;
	readonly rounds: number;
	readonly totals: IAiAgentRoundTotals;
	readonly apiKey?: string;
	readonly earlier?: IAiAgentProgress;
	/** AI-07: the job of the run, and what its tasks that are not done were left in (browser/orchestration/savedJob.ts, tasksLeft). */
	readonly job?: IJobRef;
	readonly tasks?: Readonly<Record<string, string>>;
}): IAiAgentProgress {
	const parts: string[] = [];
	const notes = input.loop?.notes ?? input.earlier?.notes;
	if (notes) {
		parts.push(`=== NOTES ===\n${notes.trim()}`);
	} else if (input.earlier && !input.loop?.notes) {
		// no fold in this round: the earlier rounds' progress stays (shortened), then this round's steps
		parts.push(`=== EARLIER ROUNDS ===\n${input.earlier.text.slice(0, Math.floor(AI_AGENT_PROGRESS_MAX_CHARS / 3))}`);
	}
	parts.push(`=== WHAT WAS DONE IN ROUND ${input.rounds} ===\n${input.whatWasDone}`);
	const recent = (input.loop?.recentSaved ?? input.loop?.recent)?.trim();
	if (recent) {
		parts.push(`=== LAST STEPS OF ROUND ${input.rounds} (older tool output shortened) ===\n${recent}`);
	}
	if (input.partialAnswer.trim()) {
		parts.push(`=== YOUR LAST ANSWER (unfinished) ===\n${input.partialAnswer.trim().slice(0, 6000)}`);
	}
	let text = clean(parts.join('\n\n'), input.apiKey);
	if (text.length > AI_AGENT_PROGRESS_MAX_CHARS) {
		text = `${text.slice(0, AI_AGENT_PROGRESS_MAX_CHARS)}\n[... progress cut here ...]`;
	}
	const plan = input.loop ? input.loop.plan : input.earlier?.plan;
	const job = pickJobRef(input.job);
	const left = Object.entries(input.tasks ?? {});
	const each = Math.min(JOB_TASK_LEFT_MAX_CHARS, Math.floor(JOB_TASKS_LEFT_MAX_CHARS / left.length));
	return {
		version: 1, rounds: input.rounds, text, ...(plan ? { plan: mapIntentResume(plan, t => clean(t, input.apiKey)) } : {}), ...(notes ? { notes: clean(notes, input.apiKey) } : {}), totals: input.totals, savedAt: new Date().toISOString(),
		...(job ? { job } : {}),
		// (the notes are at the start of a task's text, its last steps at the end: the middle goes)
		...(left.length ? { tasks: Object.fromEntries(left.map(([id, t]) => [id, headTail(clean(t, input.apiKey), each).text])) } : {})
	};
}

/** The parts of a saved run record {@link progressOfRecord} reads. */
interface ISavedRun {
	readonly progress?: IAiAgentProgress;
	readonly intent?: IIntentTimeline;
	readonly job?: IJobRef;
	readonly output: unknown;
	readonly trace: readonly ITraceLike[];
	readonly changes?: readonly IAiAgentChange[];
	readonly whatWasDone?: string;
	readonly round?: number;
	readonly allRounds?: IAiAgentRoundTotals;
	readonly steps: number;
	readonly toolCalls: number;
	readonly durationMs: number;
	readonly usage: { readonly input: number; readonly output: number; readonly cached?: number };
}

/**
 * CI-247: what Continue goes on from: the saved progress. A run from before that gave up an item gets its plan from its
 * timeline (the item is set aside, not finished), and its progress from its steps when it had saved none.
 */
export function progressOfRecord(r: ISavedRun): IAiAgentProgress | undefined {
	// (AI-07: the timeline of a job is only made for the readers of before: Continue goes on with the job)
	const plan = r.progress?.plan || r.job ? undefined : planOfCappedRun(r.intent);
	if (!plan) {
		return r.progress;
	}
	if (r.progress) {
		return { ...r.progress, plan };
	}
	const totals = r.allRounds ?? { steps: r.steps, toolCalls: r.toolCalls, input: num(r.usage.input), output: num(r.usage.output), cached: num(r.usage.cached), durationMs: r.durationMs };
	return buildAiAgentProgress({ loop: { recent: '', plan }, partialAnswer: typeof r.output === 'string' ? r.output : JSON.stringify(r.output ?? ''), whatWasDone: r.whatWasDone ?? whatWasDone(r.trace, r.changes ?? []), rounds: r.round ?? 1, totals });
}

/** The first user message of a Continue round: the task, then the saved progress. */
export function buildContinueMessage(userMessage: string, progress: IAiAgentProgress): string {
	return [
		userMessage.trim(),
		'',
		`=== YOUR PROGRESS FROM ${progress.rounds === 1 ? 'THE EARLIER RUN' : `THE EARLIER ${progress.rounds} ROUNDS`} (it stopped before it finished) ===`,
		'You already worked on this task; the run stopped at a limit, was stopped or could not get further. Continue from where you stopped: do not redo the work listed below, and re-run a tool only if you need its exact output again. When you are done, give your final answer for the whole task (not only for this round).',
		...(progress.text.includes(PROTECTED_NOT_RECORDED) ? [PROTECTED_ON_CONTINUE] : []),
		'',
		progress.text
	].join('\n');
}

const LIMIT_SENTENCES: Readonly<Record<Exclude<AgentStopReason, 'done'>, string>> = {
	max_steps: 'The agent used all its steps before it finished.',
	timeout: 'The run reached its time limit before it finished.',
	token_budget: 'The run used up its token limit before it finished.',
	cancelled: 'The run was stopped before it finished.',
	error: 'The run failed before it finished.',
	no_progress: 'The agent changed its approach several times and could not finish everything.'
};

/**
 * The error of a stopped run with saved progress: the plain sentence (which limit, what was saved, what to do), then
 * "Original error:" with the raw reason.
 */
export function stoppedRunError(stopReason: Exclude<AgentStopReason, 'done'>, original: string, saved: boolean): string {
	const what = saved
		? ' Its partial answer and what was done are below, and its progress was saved: press Continue to go on from there with a new budget, or Run to start over.'
		: ' Its partial answer and what was done are below.';
	return `${LIMIT_SENTENCES[stopReason]}${what}\n\nOriginal error: ${original}`;
}

/** "Token limit reached: 20,005,403 of 20,000,000 tokens counted (cached input counts as one fifth)." */
export function tokenLimitDetail(counted: number, limit: number, cached: number): string {
	return `Token limit reached: ${counted.toLocaleString('en-US')} of ${limit.toLocaleString('en-US')} tokens counted${cached ? ` (cached input counts as ${CACHED_INPUT_WEIGHT === 0.2 ? 'one fifth' : String(CACHED_INPUT_WEIGHT)})` : ''}.`;
}
