/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { COPY_LINES_TOOL, filesChangedBy } from './codingTools.js';
import { SeenInToolResults } from './referenceCheck.js';

/*
 * CI-215 (ANYAG-0926): an answer of the user's own-server model (DEMOW-0116) scored 6/10:
 * 1. it named another model as itself: the system prompt now says who it is and which model answers ({@link modelIdentityLine});
 * 2. it listed a file as "done" in a table of committed files, but the commit did not have it: a claim that a file is
 *    done / committed needs a tool result of this run that lists commits, diffs or file changes with that file
 *    ({@link ChangeEvidence}, {@link findUnprovenDoneClaims});
 * 3. its estimate did not add up (320-490 steps x 5-15 s = "2.5-5 hours", really 0.4-2 h): a line with a step count, a
 *    time per step and a total time is computed and a total off by more than 2x is flagged ({@link findEstimateMismatches}).
 * Both checks need no model call; with the CI-205 / CI-214 reference check they make the answer check of Agent Central
 * and of the AI Agent card, which sends an answer back at most ANSWER_ACCURACY_ROUNDS times.
 */

/** The trace label of the card's answer check step (a sub-step with no model). */
export const ANSWER_CHECK = 'answer_check';

/** How many times an answer is sent back for unproven claims or estimates that do not add up. */
export const ANSWER_ACCURACY_ROUNDS = 1;

/** The answer rule on claims (Agent Central's answer rules, the AI Agent card's prompt). */
// allow-any-unicode-next-line
export const EVIDENCE_RULE = 'Say something is done, committed, passing or exists only with evidence from this run\'s tool results; else write "未核实 / not verified".';

/** The answer rule on estimates. */
export const ESTIMATE_RULE = 'Base estimates on this ticket\'s real run numbers when you read them, and show the arithmetic.';

export interface IModelIdentity {
	/** The model that answers (with automatic choice: the main model). */
	readonly model: string;
	/** The key's title as the user named it. */
	readonly keyName?: string;
	readonly providerId?: string;
	/** The key runs on the user's own server (no per-token cost). */
	readonly ownServer?: boolean;
	/** The model is chosen automatically (this is the main model). */
	readonly auto?: boolean;
}

/**
 * CI-215: the model must not claim to be another model. CI-271: it is AnyAgent's assistant to the user, who may be a
 * customer: the model name only when asked, the key, server and cost only when the question is about them.
 */
export function modelIdentityLine(id: IModelIdentity): string {
	const setup = [
		id.auto ? 'the model was chosen automatically' : '',
		id.keyName?.trim() ? `key "${id.keyName.trim()}"` : (id.providerId ? `provider ${id.providerId}` : ''),
		id.ownServer ? 'it runs on the user\'s own server, no per-token cost' : ''
	].filter(Boolean).join('; ');
	return `Who you are: asked who you are, or greeted, say in one short natural sentence that you are AnyAgent's AI assistant and offer help; do not name a model. Only when asked which model you are: the model name set here is "${id.model}"; never claim another version.${setup ? ` Setup (${setup}): never bring it up yourself, use it only when the user asks about the key, the server or the cost.` : ''}`;
}

/** Puts `line` after the first line of `prompt` (the prompt's own first line keeps its place). */
export function withLineAfterFirst(prompt: string, line: string): string {
	const i = prompt.indexOf('\n');
	return i < 0 ? `${prompt}\n${line}` : `${prompt.slice(0, i)}\n${line}${prompt.slice(i)}`;
}

// ---- 2. claims of done files -----------------------------------------------------------------------------------------

/** The extensions of a file name that is checked (code, documents, config). */
const FILE_EXT = 'ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|java|kt|swift|c|h|cc|cpp|hpp|cs|rb|php|css|scss|less|html|vue|svelte|sh|json|sql|md|yaml|yml|toml|txt|xml|ini|cfg';
const FILE_RE = new RegExp(`(?<![\\w@.~/\\\\-])((?:[\\w@~.-]+/)*[\\w@~-][\\w@~.-]*\\.(?:${FILE_EXT}))(?![\\w/\\\\-])`, 'g');
const URL_RE = /\b[a-z][\w+.-]*:\/\/[^\s)`'"<>|]+/gi;
// allow-any-unicode-next-line
const NOT_DONE = /未完成|没完成|未提交|没提交|未核实|未验证|未实现|not verified|not (?:yet )?(?:done|committed|completed|merged)|unverified|❌|⏳|进行中|待提交|待完成/gi;
// allow-any-unicode-next-line
const DONE_MARK = /✅|☑|✔|已完成|完成|已提交|已合并|已实现|\bdone\b|\bcommitted\b|\bcompleted\b|\bmerged\b/i;
const LIST_OR_ROW = /^\s*(?:\||[-*+]\s|\d+[.)]\s)/;

/** Run commands whose output lists commits, diffs or files. */
const LISTING_COMMAND = /\bgit\s+(?:show|log|diff|status|commit|whatchanged|ls-files|ls-tree|diff-tree|cherry-pick|merge)\b|(?:^|[\s;&|])(?:ls|find|tree)\b/;
/** A tool result that looks like a commit / diff / change list, whichever tool gave it. */
const LISTING_TEXT = /diff --git |^\s*\S+\s+\|\s+\d+\s*[+-]*\s*$|\b\d+ files? changed\b|\bcreate mode \d+|^commit [0-9a-f]{7,40}\b/m;
const FILE_CHANGE_TOOLS = new Set(['anyagent_write_file', 'anyagent_edit_file', COPY_LINES_TOOL, 'anyagent_delete_file']);
const FILE_LIST_TOOLS = new Set(['anyagent_list_files']);

/** One tool result that lists changes: what was called, and the file names it showed. */
export interface IChangeListing {
	readonly label: string;
	readonly files: readonly string[];
}

function argsObject(args: unknown): Record<string, unknown> {
	if (typeof args === 'string') {
		try {
			const o = JSON.parse(args);
			return o && typeof o === 'object' ? o as Record<string, unknown> : {};
		} catch {
			return {};
		}
	}
	return args && typeof args === 'object' ? args as Record<string, unknown> : {};
}

function fileNamesOf(text: string): string[] {
	const out = new Set<string>();
	const t = text.replace(/\\\\/g, '/').replace(/\\(?:u[0-9a-fA-F]{4}|[nrtbf"'])/g, ' ').replace(URL_RE, ' ');
	for (const m of t.matchAll(FILE_RE)) {
		const name = m[1].replace(/^\.\//, '');
		// an e-mail address, a product name ("Node.js", "Vue.js") is not a file
		if (/[^/]@/.test(name) || /^[A-Z][a-z]+\.(?:js|ts)$/.test(name)) {
			continue;
		}
		out.add(name);
	}
	return [...out];
}

function baseName(p: string): string {
	return p.slice(p.replace(/\\/g, '/').lastIndexOf('/') + 1);
}

/**
 * What this run's tool results showed about changes: commits, diffs, file changes (edit / write / delete results),
 * file listings. Only these count as evidence that a file is done or committed (CI-214's SeenInToolResults keeps
 * the names).
 */
export class ChangeEvidence {
	private readonly seen = new SeenInToolResults();
	private readonly listings: IChangeListing[] = [];

	/** After every tool call (`failed`: an error result, not taken). */
	add(tool: string, args: unknown, text: string, failed = false): void {
		if (failed || !text) {
			return;
		}
		const a = argsObject(args);
		const command = typeof a.command === 'string' ? a.command : typeof a.cmd === 'string' ? a.cmd : '';
		let label: string | undefined;
		const files: string[] = [];
		if (FILE_CHANGE_TOOLS.has(tool)) {
			files.push(...filesChangedBy(tool, a) ?? (typeof a.file_path === 'string' ? [a.file_path] : []));
			label = `${tool} ${files.join(' ')}`.trim();
		} else if (FILE_LIST_TOOLS.has(tool)) {
			label = `${tool}${typeof a.path === 'string' ? ` ${a.path}` : ''}`;
		} else if (command && LISTING_COMMAND.test(command)) {
			label = command.length > 80 ? `${command.slice(0, 80)}...` : command;
		} else if (LISTING_TEXT.test(text)) {
			label = tool;
		}
		if (!label) {
			return;
		}
		files.push(...fileNamesOf(text));
		const unique = [...new Set(files)];
		for (const f of unique) {
			this.seen.add(f);
		}
		this.seen.add(text);
		this.listings.push({ label, files: unique });
	}

	/** True when a change-listing result of this run named the file (the same path, or one ending with it). */
	has(file: string): boolean {
		return this.seen.hasPath(file) || (!file.includes('/') && this.listings.some(l => l.files.some(f => baseName(f) === file)));
	}

	get all(): readonly IChangeListing[] {
		return this.listings;
	}
}

export interface IDoneClaim {
	/** The line of the answer, as written (trimmed). */
	readonly quote: string;
	readonly file: string;
	/** The line in the answer (1-based). */
	readonly line: number;
}

/**
 * The files the answer marks as done / committed / completed (in a table row or a list item, next to a done marker)
 * that no change-listing tool result of this run named. Code blocks and lines that say "not verified" are skipped.
 */
export function findUnprovenDoneClaims(answer: string, evidence: ChangeEvidence): IDoneClaim[] {
	const out: IDoneClaim[] = [];
	const seen = new Set<string>();
	let fence = false;
	answer.split(/\r?\n/).forEach((raw, i) => {
		if (/^\s*(```|~~~)/.test(raw)) {
			fence = !fence;
			return;
		}
		if (fence || !LIST_OR_ROW.test(raw)) {
			return;
		}
		// a table separator row, a line that already says it is not verified / not done
		if (/^\s*\|[\s|:-]+\|\s*$/.test(raw)) {
			return;
		}
		// allow-any-unicode-next-line
		if (/未核实|not verified/i.test(raw) || !DONE_MARK.test(raw.replace(NOT_DONE, ' '))) {
			return;
		}
		for (const file of fileNamesOf(raw.replace(URL_RE, ' '))) {
			if (!evidence.has(file) && !seen.has(file)) {
				seen.add(file);
				out.push({ quote: raw.trim(), file, line: i + 1 });
			}
		}
	});
	return out;
}

// ---- 3. estimates ---------------------------------------------------------------------------------------------------

const NUM = '\\d+(?:[.,]\\d+)?';
// allow-any-unicode-next-line
const RANGE = `(${NUM})(?:\\s*(?:-|–|—|~|～|〜|to|至|到)\\s*(${NUM}))?`;
// allow-any-unicode-next-line
const SEC = '(?:seconds?|secs?|s|秒钟?)';
// allow-any-unicode-next-line
const MIN = '(?:minutes?|mins?|分钟)';
// allow-any-unicode-next-line
const HOUR = '(?:hours?|hrs?|h|个?小时)';
// allow-any-unicode-next-line
const PER_STEP = '(?:\\s*(?:/|per|每|a|an|each)\\s*(?:step|步)(?![\\w]))';
const END = '(?![A-Za-z])';
// allow-any-unicode-next-line
const STEPS_RE = new RegExp(`(?<![\\d.,])${RANGE}\\s*(?:个)?\\s*(?:steps?${END}|步(?!骤?\\s*(?:每|/))|步骤|轮)`, 'gi');
// allow-any-unicode-next-line
const PER_STEP_RE = new RegExp(`(?<![\\d.,])${RANGE}\\s*(${SEC}|${MIN})${END}${PER_STEP}|(?:每步|每一步|per step|each step)[^\\d\\n]{0,8}${RANGE}\\s*(${SEC}|${MIN})${END}`, 'gi');
const TOTAL_RE = new RegExp(`(?<![\\d.,])${RANGE}\\s*(${HOUR}|${MIN})${END}(?:\\s*(${NUM})\\s*${MIN}${END})?`, 'gi');

/** A range [low, high] (a single number: both the same). */
export type NumRange = readonly [number, number];

export interface IEstimateParts {
	readonly steps: NumRange;
	/** Seconds per step. */
	readonly perStepSec: NumRange;
	/** The total the text states, in seconds. */
	readonly statedSec: NumRange;
}

export interface IEstimateMismatch extends IEstimateParts {
	readonly quote: string;
	/** steps x time per step, in seconds. */
	readonly computedSec: NumRange;
	/** How far off the stated total is (the bigger of the two ends, >= 1). */
	readonly factor: number;
}

function num(s: string): number {
	return Number(s.replace(',', '.'));
}

function range(lo: string, hi: string | undefined): NumRange {
	const a = num(lo);
	const b = hi !== undefined ? num(hi) : a;
	return a <= b ? [a, b] : [b, a];
}

function unitSec(unit: string): number {
	const u = unit.toLowerCase();
	// allow-any-unicode-next-line
	if (/^(?:hours?|hrs?|h|个?小时)$/.test(u)) {
		return 3600;
	}
	// allow-any-unicode-next-line
	if (/^(?:minutes?|mins?|分钟)$/.test(u)) {
		return 60;
	}
	return 1;
}

/**
 * The step count, time per step and total time of one text (a line or a paragraph), or undefined when it does not
 * have each once. A total is a time in hours or minutes that is not the time per step.
 */
export function parseEstimate(text: string): IEstimateParts | undefined {
	const t = text.replace(URL_RE, ' ');
	const per: { at: number; end: number; r: NumRange }[] = [];
	for (const m of t.matchAll(PER_STEP_RE)) {
		const lo = m[1] ?? m[4];
		const hi = m[1] !== undefined ? m[2] : m[5];
		const unit = m[3] ?? m[6];
		const f = unitSec(unit);
		const r = range(lo, hi);
		per.push({ at: m.index ?? 0, end: (m.index ?? 0) + m[0].length, r: [r[0] * f, r[1] * f] });
	}
	const steps = [...t.matchAll(STEPS_RE)].filter(m => !per.some(p => (m.index ?? 0) >= p.at && (m.index ?? 0) < p.end));
	const totals: NumRange[] = [];
	for (const m of t.matchAll(TOTAL_RE)) {
		const at = m.index ?? 0;
		if (per.some(p => at < p.end && at + m[0].length > p.at)) {
			continue;
		}
		const f = unitSec(m[3]);
		const r = range(m[1], m[2]);
		const extra = m[4] !== undefined && m[2] === undefined ? num(m[4]) * 60 : 0;
		totals.push([r[0] * f + extra, r[1] * f + extra]);
	}
	if (per.length !== 1 || steps.length !== 1 || totals.length < 1) {
		return undefined;
	}
	const s = steps[0];
	// the total: the last time on the line (after "=", "about", "total")
	return { steps: range(s[1], s[2]), perStepSec: per[0].r, statedSec: totals[totals.length - 1] };
}

/** steps x time per step against the stated total: the mismatch when it is off by more than `maxFactor`. */
export function judgeEstimate(p: IEstimateParts, maxFactor = 2): { computedSec: NumRange; factor: number; off: boolean } {
	const computedSec: NumRange = [p.steps[0] * p.perStepSec[0], p.steps[1] * p.perStepSec[1]];
	const ratio = (a: number, b: number) => (a <= 0 || b <= 0) ? (a === b ? 1 : Infinity) : Math.max(a / b, b / a);
	let factor: number;
	if (p.statedSec[0] === p.statedSec[1]) {
		// one stated time: off when outside the computed range by more than the factor
		const v = p.statedSec[0];
		factor = v < computedSec[0] ? ratio(v, computedSec[0]) : v > computedSec[1] ? ratio(v, computedSec[1]) : 1;
	} else {
		factor = Math.max(ratio(p.statedSec[0], computedSec[0]), ratio(p.statedSec[1], computedSec[1]));
	}
	return { computedSec, factor, off: factor > maxFactor };
}

/** The estimates of an answer whose total does not match steps x time per step (per line, then per paragraph). */
export function findEstimateMismatches(answer: string, maxFactor = 2): IEstimateMismatch[] {
	const out: IEstimateMismatch[] = [];
	const lines = answer.split(/\r?\n/);
	const usedLines = new Set<number>();
	lines.forEach((line, i) => {
		const p = parseEstimate(line);
		if (!p) {
			return;
		}
		usedLines.add(i);
		const j = judgeEstimate(p, maxFactor);
		if (j.off) {
			out.push({ ...p, quote: line.trim(), computedSec: j.computedSec, factor: j.factor });
		}
	});
	// an estimate spread over the lines of one paragraph
	let start = 0;
	for (let i = 0; i <= lines.length; i++) {
		if (i === lines.length || !lines[i].trim()) {
			const idx = [...Array(i - start).keys()].map(k => start + k);
			if (idx.length > 1 && !idx.some(k => usedLines.has(k))) {
				const para = idx.map(k => lines[k]).join('\n');
				const p = parseEstimate(para);
				const j = p && judgeEstimate(p, maxFactor);
				if (p && j?.off) {
					out.push({ ...p, quote: idx.map(k => lines[k].trim()).filter(Boolean).join(' / '), computedSec: j.computedSec, factor: j.factor });
				}
			}
			start = i + 1;
		}
	}
	return out;
}

/** A duration in words: "40 s", "27 min", "2.0 h". */
export function formatSeconds(sec: number): string {
	if (sec < 120) {
		return `${Math.round(sec)} s`;
	}
	if (sec < 5400) {
		return `${Math.round(sec / 60)} min`;
	}
	return `${(sec / 3600).toFixed(1)} h`;
}

function rangeText(r: NumRange, f: (n: number) => string): string {
	return r[0] === r[1] ? f(r[0]) : `${f(r[0])}-${f(r[1])}`;
}

function plain(n: number): string {
	return String(Math.round(n * 100) / 100);
}

/** "320-490 steps x 5-15 s per step = 1600-7350 s, about 27 min-2.0 h; the answer says 2.5-5.0 h". */
export function estimateArithmetic(m: IEstimateMismatch): string {
	return `${rangeText(m.steps, plain)} steps x ${rangeText(m.perStepSec, plain)} s per step = ${rangeText(m.computedSec, plain)} s, about ${rangeText(m.computedSec, formatSeconds)}; the answer says ${rangeText(m.statedSec, formatSeconds)}`;
}

// ---- the check ------------------------------------------------------------------------------------------------------

export interface IAnswerAccuracyResult {
	readonly claims: readonly IDoneClaim[];
	readonly estimates: readonly IEstimateMismatch[];
}

/** The problems of an answer (undefined: none). */
export function checkAnswerAccuracy(answer: string, evidence: ChangeEvidence): IAnswerAccuracyResult | undefined {
	const claims = findUnprovenDoneClaims(answer, evidence);
	const estimates = findEstimateMismatches(answer);
	return claims.length || estimates.length ? { claims, estimates } : undefined;
}

function cut(s: string, n = 200): string {
	return s.length > n ? `${s.slice(0, n)}...` : s;
}

/** What the change-listing results of the run showed (one line). */
export function evidenceSummary(evidence: ChangeEvidence): string {
	const all = evidence.all;
	if (!all.length) {
		return 'No tool result of this run listed commits, diffs or file changes.';
	}
	const parts = all.slice(-4).map(l => `\`${cut(l.label, 80)}\` (${l.files.length} file${l.files.length === 1 ? '' : 's'}${l.files.length ? `: ${l.files.slice(0, 8).map(baseName).join(', ')}${l.files.length > 8 ? ', ...' : ''}` : ''})`);
	return `The commits, diffs and file changes this run's tools showed: ${parts.join('; ')}${all.length > 4 ? ` and ${all.length - 4} earlier` : ''}.`;
}

/** The numbered problems (for the message and the step text). */
export function accuracyFindingLines(result: IAnswerAccuracyResult, evidence: ChangeEvidence): string[] {
	const lines: string[] = [];
	let n = 0;
	for (const c of result.claims) {
		lines.push(`${++n}. "${cut(c.quote)}" says ${c.file} is done, but no commit, diff or file change of this run shows ${c.file}.`);
	}
	if (result.claims.length) {
		lines.push(`   ${evidenceSummary(evidence)}`);
	}
	for (const e of result.estimates) {
		lines.push(`${++n}. "${cut(e.quote)}" does not add up: ${estimateArithmetic(e)} (${e.factor >= 10 ? Math.round(e.factor) : e.factor.toFixed(1)}x off).`);
	}
	return lines;
}

/** The message that sends the answer back once. */
export function accuracyCheckMessage(result: IAnswerAccuracyResult, evidence: ChangeEvidence): string {
	const todo: string[] = [];
	if (result.claims.length) {
		// allow-any-unicode-next-line
		todo.push('For each file claimed as done: check it with your tools (e.g. git show --stat, git log, the file itself) and keep the claim only when a tool result shows it; otherwise write "未核实 / not verified" next to it, or remove the claim.');
	}
	if (result.estimates.length) {
		todo.push('For each estimate: correct the total so it matches the arithmetic, base it on this ticket\'s real run numbers when you read them, and show the arithmetic.');
	}
	return [
		'A check of your answer (no model call) found statements that this run\'s tool results do not back up:',
		...accuracyFindingLines(result, evidence),
		...todo,
		'Then give your whole final answer again: it replaces the earlier one, so do not write about this check or add a second corrected summary.'
	].join('\n');
}

/** The first line of the step: "1 claim without evidence, 1 estimate that does not add up". */
export function accuracySummary(result: IAnswerAccuracyResult): string {
	const parts: string[] = [];
	if (result.claims.length) {
		parts.push(`${result.claims.length} done claim${result.claims.length === 1 ? '' : 's'} without evidence`);
	}
	if (result.estimates.length) {
		parts.push(`${result.estimates.length} estimate${result.estimates.length === 1 ? '' : 's'} that ${result.estimates.length === 1 ? 'does' : 'do'} not add up`);
	}
	return parts.join(', ');
}

/** The whole text of the step (what its Copy copies). */
export function accuracyStepText(result: IAnswerAccuracyResult, evidence: ChangeEvidence, sentBack: boolean): string {
	return [`${accuracySummary(result)} ${sentBack ? '(sent back)' : '(not fixed)'}`, '', ...accuracyFindingLines(result, evidence)].join('\n');
}

/** The note of an answer whose problems were not fixed after the round. */
export function accuracyUnverifiedNotice(result: IAnswerAccuracyResult, evidence: ChangeEvidence): string {
	return ['Not verified: the answer check still found:', ...accuracyFindingLines(result, evidence)].join('\n');
}
