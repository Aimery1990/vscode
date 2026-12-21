/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IRunLogLine } from './runLogRead.js';

/*
 * CI-215 (ANYAG-0926): anyagent_read_run_log starts a "read" result with a short stats header (at most about 400
 * characters): steps, tool calls, duration, tokens in / out, the cost when recorded, and the calls the run repeated
 * (the same tool with the same arguments, e.g. the same file range read 14 times), so the AI can talk about the time,
 * the tokens and the repetition of a run with real numbers. The numbers come from the AI Agent run records of the run
 * (the card's record on the ticket, a workflow node's full record) and else from the log lines.
 */

export const RUN_LOG_STATS_MAX_CHARS = 400;

/** One call of an AI Agent run (its tool and its arguments as the record keeps them). */
export interface IRunStatsCall {
	readonly tool: string;
	/** undefined: the arguments are not known (only the log line "Used tool: x"). */
	readonly args?: string;
}

/** The numbers of one AI Agent run. */
export interface IRunAgentStats {
	readonly steps?: number;
	readonly toolCalls?: number;
	readonly durationMs?: number;
	readonly tokensIn?: number;
	readonly tokensOut?: number;
	readonly cost?: number;
	readonly calls: readonly IRunStatsCall[];
}

interface IRecordLike {
	readonly steps?: unknown;
	readonly toolCalls?: unknown;
	readonly durationMs?: unknown;
	readonly usage?: unknown;
	readonly trace?: unknown;
	readonly cost?: unknown;
}

function n(v: unknown): number | undefined {
	return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** The numbers of an AI Agent run record (IAiAgentRunRecord shape; a helper's own steps are not the agent's calls). */
export function agentStatsOfRecord(rec: IRecordLike): IRunAgentStats {
	const usage = rec.usage && typeof rec.usage === 'object' ? rec.usage as Record<string, unknown> : {};
	const trace = Array.isArray(rec.trace) ? rec.trace as Record<string, unknown>[] : [];
	const calls = trace.filter(t => t && t.kind === 'tool' && typeof t.tool === 'string' && !t.sub).map(t => ({ tool: String(t.tool), args: typeof t.args === 'string' ? t.args : t.args !== undefined ? JSON.stringify(t.args) : '' }));
	const cost = n(rec.cost) ?? n(usage.cost) ?? n(usage.costUsd);
	return {
		...(n(rec.steps) !== undefined ? { steps: n(rec.steps) } : {}),
		...(n(rec.toolCalls) !== undefined ? { toolCalls: n(rec.toolCalls) } : {}),
		...(n(rec.durationMs) !== undefined ? { durationMs: n(rec.durationMs) } : {}),
		...(n(usage.input) !== undefined ? { tokensIn: n(usage.input) } : {}),
		...(n(usage.output) !== undefined ? { tokensOut: n(usage.output) } : {}),
		...(cost !== undefined ? { cost } : {}),
		calls
	};
}

const SUMMARY_LINE = /AI Agent "[^"]*": (\d+) steps?, (\d+) tool calls?\b(?:[^\n]*?, (\d+) tokens)?/;
const STEP_TOOL_LINE = /^Step \d+ · Used tool: ([\w.-]+)/;

/** The numbers the log lines give (the ">>> AI Agent" summary line of a node, its "Step n · Used tool: x" lines). */
export function agentStatsOfLines(lines: readonly IRunLogLine[]): IRunAgentStats | undefined {
	let steps = 0;
	let toolCalls = 0;
	let tokens = 0;
	let found = false;
	const calls: IRunStatsCall[] = [];
	for (const l of lines) {
		for (const row of l.message.split('\n')) {
			const m = SUMMARY_LINE.exec(row);
			if (m) {
				found = true;
				steps += Number(m[1]);
				toolCalls += Number(m[2]);
				tokens += Number(m[3] ?? 0);
				continue;
			}
			const t = STEP_TOOL_LINE.exec(row.trim());
			if (t) {
				calls.push({ tool: t[1] });
			}
		}
	}
	if (!found && !calls.length) {
		return undefined;
	}
	return { ...(found ? { steps, toolCalls } : { toolCalls: calls.length }), ...(tokens ? { tokensIn: tokens } : {}), calls };
}

/** A short form of a call's arguments: the JSON without quotes and step fields, cut. */
function shortArgs(args: string, max = 90): string {
	let text = args;
	try {
		const o = JSON.parse(args);
		if (o && typeof o === 'object' && !Array.isArray(o)) {
			// UI-188's step fields differ from call to call: they are not part of what was asked
			const keep = Object.entries(o as Record<string, unknown>).filter(([k]) => !/^(?:step_why|step_expect|last_result|last_progress|last_decision|plan_item)$/.test(k));
			// a long path keeps its end (the file), so the count and the other arguments still fit
			const val = (v: unknown) => typeof v !== 'string' ? JSON.stringify(v) : v.length > 40 && /[/\\]/.test(v) ? `...${v.slice(v.replace(/\\/g, '/').split('/').slice(0, -2).join('/').length)}` : v;
			text = keep.map(([k, v]) => `${k}: ${val(v)}`).join(', ');
		}
	} catch {
		// not JSON: as it is
	}
	text = text.replace(/\s+/g, ' ').trim();
	return text.length > max ? `${text.slice(0, max)}...` : text;
}

function callKey(c: IRunStatsCall): string {
	return `${c.tool}\n${c.args === undefined ? '' : shortArgs(c.args, 2000)}`;
}

/** The calls made more than once (same tool and same arguments), most repeated first. */
export function repeatedCalls(calls: readonly IRunStatsCall[], top = 3): { readonly tool: string; readonly args?: string; readonly count: number }[] {
	const counts = new Map<string, { call: IRunStatsCall; count: number }>();
	for (const c of calls) {
		const k = callKey(c);
		const e = counts.get(k);
		if (e) {
			e.count++;
		} else {
			counts.set(k, { call: c, count: 1 });
		}
	}
	return [...counts.values()].filter(e => e.count > 1).sort((a, b) => b.count - a.count).slice(0, top)
		.map(e => ({ tool: e.call.tool, ...(e.call.args !== undefined ? { args: shortArgs(e.call.args) } : {}), count: e.count }));
}

function compact(v: number): string {
	return v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : v >= 1e4 ? `${Math.round(v / 1e3)}K` : String(v);
}

/** "2 h 3 min", "4 min 10 s", "12 s". */
export function formatRunDuration(ms: number): string {
	const s = Math.round(ms / 1000);
	if (s < 60) {
		return `${s} s`;
	}
	if (s < 3600) {
		return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ''}`;
	}
	const m = Math.round(s / 60);
	return `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
}

/**
 * The stats header: "Stats: 239 steps, 231 tool calls, 2 h 0 min, tokens 4.8M in / 52K out, cost not recorded.
 * Repeated calls: anyagent_read_file (path: a.ts, offset: 1) x14; ...". Undefined when nothing is known.
 */
export function formatRunLogStats(input: { readonly durationMs?: number; readonly agents: readonly IRunAgentStats[] }, maxChars = RUN_LOG_STATS_MAX_CHARS): string | undefined {
	const a = input.agents;
	const sum = (f: (x: IRunAgentStats) => number | undefined) => a.some(x => f(x) !== undefined) ? a.reduce((t, x) => t + (f(x) ?? 0), 0) : undefined;
	const steps = sum(x => x.steps);
	const toolCalls = sum(x => x.toolCalls) ?? (a.length ? a.reduce((t, x) => t + x.calls.length, 0) : undefined);
	const tokIn = sum(x => x.tokensIn);
	const tokOut = sum(x => x.tokensOut);
	const cost = sum(x => x.cost);
	const duration = input.durationMs ?? sum(x => x.durationMs);
	const parts: string[] = [];
	if (steps !== undefined) {
		parts.push(`${steps} step${steps === 1 ? '' : 's'}`);
	}
	if (toolCalls !== undefined) {
		parts.push(`${toolCalls} tool call${toolCalls === 1 ? '' : 's'}`);
	}
	if (duration !== undefined) {
		parts.push(formatRunDuration(duration));
	}
	if (tokIn !== undefined || tokOut !== undefined) {
		parts.push(`tokens ${tokIn !== undefined ? compact(tokIn) : '?'} in / ${tokOut !== undefined ? compact(tokOut) : '?'} out`);
	}
	if (!parts.length) {
		return undefined;
	}
	if (a.length) {
		parts.push(cost !== undefined ? `cost ${cost.toFixed(2)}` : 'cost not recorded');
	}
	let text = `Stats: ${parts.join(', ')}.`;
	const reps = repeatedCalls(a.flatMap(x => x.calls));
	if (reps.length) {
		// the repeated calls get what is left of the room, each call shortened evenly (its count is always kept)
		const room = maxChars - text.length - ' Repeated calls: '.length - 2 * reps.length;
		const each = Math.max(30, Math.floor(room / reps.length));
		const items = reps.map(r => {
			const head = `${r.tool}${r.args !== undefined ? (r.args ? ` (${r.args})` : '') : ' (arguments not in the log)'}`;
			const tail = ` x${r.count}`;
			return head.length + tail.length > each ? `${head.slice(0, Math.max(10, each - tail.length - 3))}...${tail}` : head + tail;
		});
		text += ` Repeated calls: ${items.join('; ')}.`;
	} else if (a.some(x => x.calls.length)) {
		text += ' No call was repeated with the same arguments.';
	}
	return text.length > maxChars ? `${text.slice(0, maxChars - 3)}...` : text;
}
