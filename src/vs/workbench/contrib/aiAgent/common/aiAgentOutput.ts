/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IIntentTimeline, stepCallTexts } from './intentPlan.js';
import { AgentStopReason } from './agentLoop.js';
import { explainAiAgentError, formatAiAgentAnswer, formatRunStatusLine, runStartAndEnd, IAiAgentRunRecord, IAiAgentTraceEntry, pickAiAgentRunRecord } from './aiAgentConfig.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { AI_AGENT_CHANGE_GROUPS, IAiAgentChange } from './aiAgentChanges.js';
import { formatUsageByModel } from './modelRouting.js';
import { COMPLETION_CHECK } from './completionCheck.js';
import { DELIVERY_CHECK } from './deliveryCheck.js';
import { DONE_CONDITIONALLY, NOT_CHECKED, shownShortfall } from './deliveryState.js';
import { REFERENCE_CHECK } from './referenceCheck.js';
import { ANSWER_CHECK } from './answerAccuracy.js';
import { notRunHead, notRunOf, notRunReason } from './notRun.js';
import { durationText } from '../../workspacesExplorer/common/durationText.js';

/*
 * CI-168: what the AI Agent card's Output area shows, the same on the ticket page, in a workflow node's component
 * settings and in the template designer:
 * - the status in plain words (Succeeded / Failed / Goal not reached / Stopped at limit / Stopped);
 * - the tools the run used;
 * - the full step log (Copy log copies all of it);
 * - the run record of a workflow node (kept on the node component as `lastAiAgentRun`, trace entries shortened), or one
 *   rebuilt from the node's lastExecution* values of runs from before CI-168.
 */

/** The node component key that keeps the last AI Agent run record of a workflow node (run state, never a setting). */
export const AI_AGENT_NODE_RUN_KEY = 'lastAiAgentRun';

/** Where an Output area is shown; decides the sentence of a card that never ran. */
export type OutputPlace = 'ticket' | 'node' | 'template';

/** One sentence on how to get a result, by place. */
export const OUTPUT_EMPTY_HINTS: Readonly<Record<OutputPlace, string>> = {
	ticket: 'Not run yet. Run this card (Run) or the whole ticket to see its result here.',
	node: 'Not run yet. Run this node or the whole workflow to see its result here.',
	template: 'No run in the template designer. Run the card on a ticket, or the node in a workflow, to see its result there.'
};

export type AiAgentRunState = 'succeeded' | 'failed' | 'goal_not_reached' | 'limit' | 'stopped';

/** The run's status in plain words. */
export function aiAgentRunStatus(rec: Pick<IAiAgentRunRecord, 'stopReason' | 'goalNotReached' | 'error' | 'intent' | 'job'>): { readonly state: AiAgentRunState; readonly label: string; readonly partial?: boolean; readonly conditional?: boolean; readonly notChecked?: boolean } {
	const reason: AgentStopReason = rec.stopReason;
	if (reason === 'done' && !rec.goalNotReached) {
		// CI-252: it ended by itself, but something is not checked or not done (no failure: a workflow goes on)
		const open = shownShortfall(rec);
		return open ? { state: 'succeeded', label: open, partial: true, ...(open === DONE_CONDITIONALLY ? { conditional: true } : open === NOT_CHECKED ? { notChecked: true } : {}) } : { state: 'succeeded', label: 'Succeeded' };
	}
	if (rec.goalNotReached || (reason === 'error' && /(did not|could not) reach (its|the) goal|goal (was )?not reached/i.test(rec.error || ''))) {
		return { state: 'goal_not_reached', label: 'Goal not reached' };
	}
	if (reason === 'max_steps' || reason === 'timeout' || reason === 'token_budget') {
		return { state: 'limit', label: 'Stopped at limit' };
	}
	if (reason === 'no_progress') {
		// CI-247: every change of approach was used and something is not done
		return { state: 'goal_not_reached', label: 'Goal not reached' };
	}
	if (reason === 'cancelled') {
		return { state: 'stopped', label: 'Stopped' };
	}
	return { state: 'failed', label: 'Failed' };
}

/** UI-216: a run that ended by itself but is not simply "Succeeded": the words of its card; else undefined. */
export function aiAgentOpenWork(rec: Pick<IAiAgentRunRecord, 'stopReason' | 'goalNotReached' | 'error' | 'intent' | 'job'>): string | undefined {
	const status = aiAgentRunStatus(rec);
	return rec.stopReason === 'done' && (status.partial || status.state !== 'succeeded') ? status.label : undefined;
}

/** The tools the run called, in first-use order, e.g. ["anyagent_list_workspaces", "anyagent_get_ticket_data ×2"]. */
export function toolsUsedOfTrace(trace: readonly IAiAgentTraceEntry[]): string[] {
	const counts = new Map<string, number>();
	for (const t of trace) {
		// CI-193: a helper's own steps are not calls of the agent itself
		if ((t.kind === 'tool' || t.kind === 'blocked') && t.tool && !t.sub) {
			counts.set(t.tool, (counts.get(t.tool) ?? 0) + 1);
		}
	}
	return [...counts].map(([tool, n]) => n > 1 ? `${tool} ×${n}` : tool);
}

/** The tool call (its place in the trace; -1: not kept) of each step entry of a card's timeline. */
export function callOfSteps(intent: IIntentTimeline, trace: readonly IAiAgentTraceEntry[]): Map<number, number> {
	const calls = trace.map((t, i) => ({ t, i })).filter(({ t }) => (t.kind === 'tool' || t.kind === 'blocked') && !t.sub).map(({ t, i }) => ({ tool: t.tool ?? '', text: String(i) }));
	// a workflow node keeps only the last steps (UI-173): they line up from the end; the first steps have no text
	const steps = intent.entries.filter(x => x.k === 'step');
	const missing = steps.slice(0, Math.max(0, steps.length - calls.length)).map(x => ({ tool: x.k === 'step' ? x.tool : '', text: '-1' }));
	return new Map([...stepCallTexts(intent, [...missing, ...calls], false)].map(([step, i]) => [step, Number(i)]));
}

/** UI-186: the agent's own calls that failed or were not run: "anyagent_edit_components: <first words of the error>". */
export function failedCallsOfTrace(trace: readonly IAiAgentTraceEntry[]): string[] {
	return trace.filter(t => t.tool && !t.sub && (t.kind === 'blocked' || (t.kind === 'tool' && t.isError)))
		.map(t => `${t.tool}: ${(t.text || (t.kind === 'blocked' ? 'not run' : 'failed')).replace(/\s+/g, ' ').trim().slice(0, 200)}`);
}

/** CI-193: "Explore helper (qwen3.7-flash) step 2": the label of a helper's step. */
export function subStepLabel(sub: NonNullable<IAiAgentTraceEntry['sub']>): string {
	if (sub.tool === COMPLETION_CHECK) {
		// CI-196: the completion check of a final answer, with the model that made it
		return `Completion check ${sub.step} (${sub.model})`;
	}
	if (sub.tool === DELIVERY_CHECK) {
		// CI-252: the review of the finished work, with the model that made it
		return `Work review ${sub.step} (${sub.model})`;
	}
	if (sub.tool === REFERENCE_CHECK) {
		// CI-201: the reference check of a final answer (done by AnyAgent, no model call)
		return `Reference check ${sub.step} (no model call)`;
	}
	if (sub.tool === ANSWER_CHECK) {
		// CI-215: done claims without evidence and estimates that do not add up (no model call)
		return `Answer check ${sub.step} (no model call)`;
	}
	return `${sub.tool === 'anyagent_explore' ? 'Explore helper' : sub.tool} (${sub.model}) step ${sub.step}`;
}

function traceLine(t: IAiAgentTraceEntry): string {
	if (t.sub) {
		// CI-193: nested under the calling step, labelled with the model that made it
		const head = `Step ${t.step} · ${subStepLabel(t.sub)} · `;
		if (t.sub.tool === COMPLETION_CHECK || t.sub.tool === DELIVERY_CHECK || t.sub.tool === REFERENCE_CHECK || t.sub.tool === ANSWER_CHECK) {
			return `Step ${t.step} · ${subStepLabel(t.sub)}${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}`;
		}
		return t.kind === 'tool' ? `${head}Used tool: ${t.tool}${t.isError ? ' (failed)' : ''}${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}` : t.kind === 'notice' ? `${head}Note:` : `${head}Said:`;
	}
	switch (t.kind) {
		case 'tool': return `Step ${t.step} · Used tool: ${t.tool}${t.isError ? ' (failed)' : ''}${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}`;
		case 'blocked': return `Step ${t.step} · ${notRunHead(notRunOf(t))}: ${t.tool}`;
		case 'thinking': return `Step ${t.step} · Thinking:`;
		case 'notice': return 'Note:';
		case 'text': return `Step ${t.step} · Said:`;
	}
}

/**
 * UI-173 (ANYAG-0840): the complete text of one step (a step row's Copy): its heading, the arguments and the result /
 * error / reason it was not run, or the thinking / said text, as the trace keeps it (never the shortened row title).
 */
export function formatAiAgentStep(t: IAiAgentTraceEntry): string {
	const lines = [traceLine(t)];
	if (t.args) {
		lines.push(`Arguments: ${t.args}`);
	}
	if (t.sub?.tool === COMPLETION_CHECK || t.sub?.tool === DELIVERY_CHECK) {
		// CI-196: what was sent to the check, then its verdict
		return [lines[0], ...(t.args ? ['Sent to the check:', t.args] : []), ...(t.text ? ['Verdict:', t.text] : [])].join('\n');
	}
	if (t.sub?.tool === REFERENCE_CHECK || t.sub?.tool === ANSWER_CHECK) {
		// CI-201: what was checked, then each reference by what it came to (CI-215: each claim / estimate)
		return [lines[0], ...(t.args ? ['Checked:', t.args] : []), ...(t.text ? ['Result:', t.text] : [])].join('\n');
	}
	if (t.text) {
		if (t.kind === 'tool') {
			lines.push(t.isError ? 'Error:' : 'Result:');
		} else if (t.kind === 'blocked') {
			// CI-246: who or what stopped it, then the text the model got
			const reason = notRunReason(notRunOf(t));
			lines.push('Why the call was not run:', ...(reason ? [reason] : []));
		}
		lines.push(t.text);
	}
	return lines.join('\n');
}

/** UI-173: the second line of Copy all steps: model, stop reason and token usage. */
/** CI-191: "1,234,567" */
function fullNumber(n: number): string {
	return Math.round(n).toLocaleString('en-US');
}

/**
 * CI-191: the usage lines of a run (the card and Copy all steps show the same): tokens with the cached part and what
 * counted toward the limit; the round and the totals of all rounds; whether its progress was saved for Continue.
 */
export function aiAgentUsageLines(rec: IAiAgentRunRecord): { readonly tokens?: string; readonly models?: string; readonly rounds?: string; readonly progress?: string } {
	const u = rec.usage;
	const tokens = u && u.total > 0
		? `Tokens: input ${fullNumber(u.input)}${u.cached ? ` (of which cached ${fullNumber(u.cached)})` : ''}, output ${fullNumber(u.output)}.${u.towardLimit !== undefined && u.cached ? ` Toward the token limit: ${fullNumber(u.towardLimit)} (cached input counts as one fifth).` : ''}${u.estimated ? ' Estimated: the provider did not report the counts.' : ''}`
		: undefined;
	const a = rec.allRounds;
	const rounds = rec.round && rec.round > 1 && a ? `Round ${rec.round}. All rounds: ${a.steps} steps, ${a.toolCalls} tool calls, ${fullNumber(a.input + a.output)} tokens${a.cached ? ` (of which cached ${fullNumber(a.cached)})` : ''}, ${durationText(Math.round(a.durationMs / 1000) * 1000)}.` : undefined;
	const progress = rec.progress ? `Progress saved after ${rec.progress.rounds === 1 ? 'this run' : `round ${rec.progress.rounds}`}. Continue goes on from where it stopped with a new budget; Run starts over.` : undefined;
	// CI-193: the tokens of each model (the selected model; the Fast model of look-ups and notes)
	const byModel = formatUsageByModel(u?.byModel);
	const models = byModel ? `By model: ${byModel}` : undefined;
	return { ...(tokens ? { tokens } : {}), ...(models ? { models } : {}), ...(rounds ? { rounds } : {}), ...(progress ? { progress } : {}) };
}

function runDetailsLine(rec: IAiAgentRunRecord): string {
	const u = rec.usage;
	const parts = [
		...(rec.model ? [`Model: ${rec.model}${rec.provider ? ` (${rec.provider})` : ''}`] : []),
		`Stop reason: ${rec.stopReason}`,
		...(u ? [`Tokens: ${u.input} input, ${u.output} output, ${u.total} total${u.estimated ? ' (estimated)' : ''}`] : [])
	];
	return parts.join(' · ');
}

/**
 * The whole run as text (UI-174: "Copy all steps", at the top of the card and on the Steps header; UI-173 / CI-168:
 * Copy log): a summary line with the card label, a line with the model, stop reason and tokens, the usage lines, the
 * answer, the error (plain sentence, then the original error, secrets masked), the notes, what it changed, then every
 * step with its arguments and result. `stepLog` stands in for the steps of an older node run that kept only its log
 * text. Nothing is shortened here beyond what the record keeps.
 */
export function formatAiAgentLog(rec: IAiAgentRunRecord, title?: string, note?: string, stepLog?: string): string {
	const status = aiAgentRunStatus(rec);
	const done = rec.stopReason === 'done';
	const lines: string[] = [];
	lines.push(`AI Agent${title ? ` "${title}"` : ''}: ${status.label} · ${rec.steps} step${rec.steps === 1 ? '' : 's'} · ${rec.toolCalls} tool call${rec.toolCalls === 1 ? '' : 's'} · ${durationText(Math.round(rec.durationMs / 1000) * 1000)}${rec.model ? ` · ${rec.model}` : ''}${rec.lastExecuted ? ` · Ran: ${rec.lastExecuted}` : ''}`);
	lines.push(runDetailsLine(rec));
	if (note) {
		// UI-173: a node run whose full steps are gone says that its long texts were trimmed
		lines.push(note);
	}
	// CI-191: the tokens with the cached part, the rounds and the saved progress (as on the card)
	const usage = aiAgentUsageLines(rec);
	lines.push(...[runStartAndEnd(rec), usage.tokens, usage.models, usage.rounds, usage.progress].filter((l): l is string => !!l));
	// UI-174: the answer as the card shows it
	const answer = formatAiAgentAnswer(rec.output).text;
	lines.push('', !done && answer ? 'Partial answer:' : 'Answer:', answer || '(no answer)');
	if (!done) {
		// UI-174: the error as the card shows it: the plain sentence, then the original error
		const { sentence, original } = explainAiAgentError(rec.stopReason, rec.error);
		lines.push('', `Error: ${sentence}`);
		if (original) {
			lines.push(`Original error: ${maskSecretsInTextForWeb(original)}`);
		}
	}
	if (rec.notices.length) {
		lines.push('');
		for (const n of rec.notices) {
			lines.push(`Note: ${n}`);
		}
	}
	lines.push(...changeLines(rec.changes ?? [], 'What it changed:'));
	if (rec.trace.length) {
		lines.push('', `Steps (${rec.trace.length}):`, ...stepLines(rec.trace));
	} else if (stepLog) {
		lines.push('', 'Run log:', stepLog);
	}
	return lines.join('\n');
}

/** UI-175: the "What it changed" lines of a copy (every change, whole diffs), preceded by an empty line and `heading`. */
function changeLines(changes: readonly IAiAgentChange[], heading: string): string[] {
	if (!changes.length) {
		return [];
	}
	const lines = ['', heading];
	for (const g of AI_AGENT_CHANGE_GROUPS) {
		for (const ch of changes.filter(c => c.kind === g.kind)) {
			if (ch.kind === 'command') {
				// CI-188: the command line and its result
				lines.push(`  ${g.label}: $ ${ch.title ?? ''} (in ${ch.target}; exit ${ch.exitCode ?? '?'}${ch.what ? `, ${ch.what}` : ''})`);
				continue;
			}
			lines.push(`  ${g.label}: ${ch.id}${ch.title && ch.title !== ch.id && ch.open !== 'file' ? ` "${ch.title}"` : ''}${ch.what ? ` (${ch.what})` : ''}`);
			if (ch.diff) {
				// CI-188: the whole diff of a file the agent created / changed / deleted
				lines.push(...ch.diff.split('\n').map(l => `    ${l}`));
			}
		}
	}
	return lines;
}

/** UI-175: every step in full (formatAiAgentStep), a helper's steps indented under the step that called it. */
function stepLines(trace: readonly IAiAgentTraceEntry[]): string[] {
	const lines: string[] = [];
	for (const t of trace) {
		const [head, ...body] = formatAiAgentStep(t).split('\n');
		// CI-193: a helper's steps are indented under the step that called it
		const pad = t.sub ? '    ' : '';
		lines.push(`${pad}${head}`, ...body.map(l => `${pad}  ${l}`));
	}
	return lines;
}

/** UI-175: what a run that is still going has so far (the Copy all steps of a running card). */
export interface IAiAgentLiveRunText {
	readonly step: number;
	readonly maxSteps?: number;
	readonly toolCalls: number;
	readonly tokens: number;
	readonly durationMs: number;
	readonly trace: readonly IAiAgentTraceEntry[];
	readonly notices: readonly string[];
	/** The answer text the model is writing now. */
	readonly text?: string;
	readonly changes?: readonly IAiAgentChange[];
}

/**
 * UI-175 (ANYAG-0853): "Copy all steps" while the run is still going: a summary line (Running, step, tool calls, time,
 * tokens), a line saying the run is not finished, the answer written so far, the notes, what it changed so far, then
 * every step produced so far in full (the same text as formatAiAgentLog). Nothing is shortened.
 */
export function formatAiAgentLiveLog(run: IAiAgentLiveRunText, title?: string): string {
	const lines: string[] = [];
	lines.push(`AI Agent${title ? ` "${title}"` : ''}: Running · ${formatRunStatusLine(run)}`);
	lines.push(`The run is not finished: these are the ${run.trace.length} step${run.trace.length === 1 ? '' : 's'} so far.`);
	const text = (run.text ?? '').trim();
	lines.push('', 'Answer so far:', text || '(not written yet)');
	if (run.notices.length) {
		lines.push('');
		for (const n of run.notices) {
			lines.push(`Note: ${n}`);
		}
	}
	lines.push(...changeLines(run.changes ?? [], 'What it changed so far:'));
	if (run.trace.length) {
		lines.push('', `Steps so far (${run.trace.length}):`, ...stepLines(run.trace));
	}
	return lines.join('\n');
}

const NODE_TRACE_TEXT_LIMIT = 1000;
const NODE_TRACE_MAX = 200;

/**
 * The record a workflow node keeps (`lastAiAgentRun`): the same record, trace texts shortened so the canvas file stays
 * small. UI-173: `fullRun` names the file that keeps the full record of this run (Copy reads it); `trimmed` says
 * something was shortened.
 */
export function compactAiAgentRecordForNode(rec: IAiAgentRunRecord, fullRun?: { readonly file: string; readonly id: string }): IAiAgentRunRecord {
	let trimmed = rec.trace.length > NODE_TRACE_MAX;
	const cut = (s: string | undefined) => {
		if (s !== undefined && s.length > NODE_TRACE_TEXT_LIMIT) {
			trimmed = true;
			return `${s.slice(0, NODE_TRACE_TEXT_LIMIT)}${NODE_CUT_MARK}`;
		}
		return s;
	};
	const trace = rec.trace.slice(-NODE_TRACE_MAX).map(t => ({ ...t, ...(t.args !== undefined ? { args: cut(t.args) } : {}), ...(t.text !== undefined ? { text: cut(t.text) } : {}) }));
	const { fullRun: _f, trimmed: _t, ...rest } = rec;
	return { ...rest, trace, ...(fullRun ? { fullRun } : {}), ...(trimmed ? { trimmed: true } : {}) };
}

const NODE_CUT_MARK = '… [cut]';

/** UI-173: the folder (inside the workflow ticket's `.agents`) that keeps the full record of each AI Agent node's last run. */
export const AI_AGENT_NODE_RUNS_DIR = 'ai_agent_runs';

/** UI-173: the file name of a node card's full run record (one per node and card: the last run only). */
export function nodeFullRunFileName(nodeId: string, cardId: string): string {
	const safe = (v: string) => v.replace(/[^A-Za-z0-9_-]+/g, '_').slice(0, 80) || 'x';
	return `${safe(nodeId)}-${safe(cardId)}.json`;
}

/** UI-173: whether a path may be a node's full run file (only those are read, never another file the canvas names). */
export function isNodeFullRunFile(file: string): boolean {
	return /[/\\]\.agents[/\\]ai_agent_runs[/\\][A-Za-z0-9_-]+\.json$/.test(file);
}

/** UI-173: what the copies say when only the shortened node record is left. */
export const NODE_TRIMMED_NOTE = 'Note: the full steps of this run are no longer stored, so step texts longer than 1000 characters were trimmed (they end with "… [cut]").';

/**
 * UI-173: the record a node's Copy / Copy all steps use: the full record of the same run from its file (`fileText`,
 * matched by run id), else the node record with a note when it was trimmed.
 */
export function fullAiAgentRunForNode(nodeRec: IAiAgentRunRecord, fileText: string | undefined): { readonly record: IAiAgentRunRecord; readonly note?: string } {
	if (nodeRec.fullRun && fileText) {
		try {
			const obj = JSON.parse(fileText);
			const full = pickAiAgentRunRecord(obj);
			if (full && obj.runId === nodeRec.fullRun.id) {
				return { record: full };
			}
		} catch {
			// the file is broken: the node record
		}
	}
	return { record: nodeRec, ...(nodeRec.trimmed ? { note: NODE_TRIMMED_NOTE } : {}) };
}

/** UI-173: the text of a node's full run file. */
export function nodeFullRunFileText(rec: IAiAgentRunRecord, runId: string): string {
	return JSON.stringify({ runId, ...rec }, undefined, 1);
}

/** UI-173: whether a step of a node record was shortened there. */
export function isTrimmedStep(t: IAiAgentTraceEntry): boolean {
	return !!(t.text?.endsWith(NODE_CUT_MARK) || t.args?.endsWith(NODE_CUT_MARK));
}

/** Run-state values of a workflow node component (the ones the runtime writes). */
export interface INodeRunValues {
	readonly lastExecutionStatus?: string;
	readonly lastExecutionOutput?: unknown;
	readonly lastExecutionLog?: unknown;
	readonly lastExecutionDurationMs?: unknown;
	/** CI-357: ISO times of the start and the end. */
	readonly lastStartedAt?: unknown;
	readonly lastExecutedAt?: unknown;
	readonly lastAiAgentRun?: unknown;
}

/** "[Execution Error]: msg" / "[Failed (ignored)]: msg" of a node log: the error message, else undefined. */
export function nodeLogError(log: unknown): string | undefined {
	const s = typeof log === 'string' ? log : '';
	const m = s.match(/^\[(?:Execution Error|Failed \(ignored\)|Run Error)\]:\s*([\s\S]*)$/);
	if (!m) {
		return undefined;
	}
	// CI-168: an AI Agent failure keeps its step log after the error (">>> AI Agent ..." line)
	const cutAt = m[1].search(/\n>>> AI Agent /);
	return (cutAt >= 0 ? m[1].slice(0, cutAt) : m[1]).trim();
}

/**
 * The AI Agent run of a workflow node component: its stored record (`lastAiAgentRun`), else one rebuilt from the
 * lastExecution* values (runs from before CI-168: status, answer, duration, time, the summary line of the log).
 * `log` is the node's step log text (lastExecutionLog) when there is one. Undefined when the node never ran.
 */
export function aiAgentRunOfNode(comp: INodeRunValues): { readonly record: IAiAgentRunRecord; readonly log?: string; readonly toolsUsed: string[] } | undefined {
	const log = typeof comp.lastExecutionLog === 'string' && comp.lastExecutionLog.trim() ? comp.lastExecutionLog : undefined;
	const stored = pickAiAgentRunRecord(comp.lastAiAgentRun);
	const status = comp.lastExecutionStatus;
	if (stored) {
		// an "Ignore error" run, a failure after the record or a Stop: the node status wins when it says failed
		const err = nodeLogError(log);
		if (status === 'failed' && stored.stopReason === 'done' && err) {
			return { record: { ...stored, stopReason: 'error', error: err }, log, toolsUsed: toolsUsedOfTrace(stored.trace) };
		}
		return { record: stored, log, toolsUsed: toolsUsedOfTrace(stored.trace) };
	}
	if (status !== 'success' && status !== 'failed') {
		return undefined;
	}
	const head = (log ?? '').match(/>>> AI Agent "[^"]*": (\d+) steps?, (\d+) tool calls?(?: \(([^)]*)\))?/);
	const durationMs = Number(comp.lastExecutionDurationMs);
	const error = status === 'failed' ? (nodeLogError(log) ?? 'The node failed; no error message was kept.') : undefined;
	// the summary line names the tools as "a, b x2"
	const toolsUsed = (head?.[3] ?? '').split(',').map(s => s.trim()).filter(Boolean).map(t => t.replace(/ x(\d+)$/, ' ×$1'));
	return {
		record: {
			output: status === 'success' ? comp.lastExecutionOutput : '',
			trace: [],
			usage: { input: 0, output: 0, total: Number((log ?? '').match(/, (\d+) tokens/)?.[1] ?? 0) },
			stopReason: status === 'success' ? 'done' : 'error',
			notices: [],
			lastExecuted: typeof comp.lastExecutedAt === 'string' ? comp.lastExecutedAt : '',
			steps: Number(head?.[1] ?? 0),
			toolCalls: Number(head?.[2] ?? 0),
			durationMs: Number.isFinite(durationMs) ? durationMs : 0,
			error,
			changes: []
		},
		log,
		toolsUsed
	};
}
