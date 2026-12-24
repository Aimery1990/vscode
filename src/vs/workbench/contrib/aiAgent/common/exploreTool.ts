/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-193 (ANYAG-0849): anyagent_explore, the sub-task tool of model routing. The main (strong) model asks a question;
 * a separate short loop on the key's FAST model looks it up with read-only tools in its own context and returns only a
 * short answer with file:line evidence (browser/exploreRunner.ts runs it; the AI Agent card and Agent Central use the
 * same code). This file holds the pure parts: the tool definition, which tools the helper may use (a read-only subset of
 * the caller's own tools, never more), its prompts, how its reply is read and the "never ask twice" guard.
 */

export const EXPLORE_TOOL = 'anyagent_explore';

export const EXPLORE_DEFAULT_STEPS = 8;
export const EXPLORE_MAX_STEPS = 20;
/** Explore calls of one step that run at the same time. */
export const EXPLORE_MAX_PARALLEL = 3;
/** Characters of the answer given back to the main model. */
export const EXPLORE_ANSWER_MAX_CHARS = 6000;

/** The read-only file tools the helper uses. */
export const EXPLORE_READ_TOOLS: readonly string[] = ['anyagent_list_files', 'anyagent_read_file', 'anyagent_search_files'];

/**
 * CI-192 project-map tools (read only): used when the app has them and the caller may use them. They are looked up by
 * name when a run starts; nothing here depends on them.
 */
export const EXPLORE_OPTIONAL_TOOLS: readonly string[] = ['anyagent_project_map', 'anyagent_find_symbol', 'anyagent_file_outline'];

export const EXPLORE_TOOL_DEF = {
	id: EXPLORE_TOOL,
	displayName: 'Explore Files',
	permissions: ['files.read'] as const,
	description: `Looks something up in the files for you. A separate helper on the key's Fast model lists, reads and searches files (read only, in the folders you may read) and returns a short answer with file:line evidence. It does not see this conversation: write a complete question. Several calls in one step run at the same time (at most ${EXPLORE_MAX_PARALLEL}). The result says confident: false when the helper was not sure; then look it up yourself and do not ask the same question again.`,
	use: 'Ask a helper on the Fast model to look something up in the files (read only); returns a short answer with file:line evidence.',
	inputSchema: {
		type: 'object',
		properties: {
			question: { type: 'string', description: 'What to find out, as a complete question, e.g. "Where is the retry delay of the upload client set, and which files use it?"' },
			folders: { type: 'array', items: { type: 'string' }, description: 'Folders to look in (inside the folders you may read). Default: all of them.' },
			paths: { type: 'array', items: { type: 'string' }, description: 'Files worth reading first, when you already know some.' },
			max_steps: { type: 'number', description: `The most model calls the helper may make. Default ${EXPLORE_DEFAULT_STEPS}, at most ${EXPLORE_MAX_STEPS}.` }
		},
		required: ['question']
	}
} as const;

/** What the main model is told when it has the tool (kept short: it is sent with every request). */
export const EXPLORE_GUIDANCE = `LOOKING THINGS UP: for "where is X", "how does Y work" or "which files do Z", call ${EXPLORE_TOOL}: a helper on a cheaper model reads the files and returns a short answer with file:line evidence (ask several questions in one step: they run at the same time). Keep your own context for decisions, design and edits. Read a file yourself when you already know which one, and always before you edit it. If the helper fails or is not sure, look it up yourself; never ask it the same question again.`;

/** The helper's system prompt. */
export function exploreSystemPrompt(allowedFolders: readonly string[], toolIds: readonly string[]): string {
	return [
		'You look things up in files for another AI that is working on a task. You can only read: list, search and read files. You cannot change anything.',
		`You may only use these folders (paths outside them are refused):\n${allowedFolders.length ? allowedFolders.map((f, i) => `${i + 1}. ${f}`).join('\n') : '(none)'}`,
		`Your tools: ${toolIds.join(', ')}.`,
		// CI-192: with the project map tools, symbols and outlines come before text search
		toolIds.some(id => EXPLORE_OPTIONAL_TOOLS.includes(id))
			? 'How to work:\n1. Start from the project map: anyagent_find_symbol (where something is defined), anyagent_file_outline (what a file holds), anyagent_project_map (what a folder holds); search text for what they cannot answer.\n2. Read only what you need: a whole function with anyagent_read_file and symbol, or start_line / end_line.\n3. Stop as soon as you can answer. Do not read files that do not matter for the question.\n4. Never guess: say what you did not find.'
			: 'How to work:\n1. Search first, then read only the lines you need (use start_line / end_line).\n2. Stop as soon as you can answer. Do not read files that do not matter for the question.\n3. Never guess: say what you did not find.',
		'Your reply is the only thing the other AI gets. Reply in this form, short:\nAnswer: <the answer in a few sentences>\nEvidence:\n- <path>:<line>: <what is there>\nCONFIDENCE: sure   (or "CONFIDENCE: not sure" when you could not find it or the evidence is weak)'
	].join('\n\n');
}

export interface IExploreArgs {
	readonly question: string;
	readonly folders: readonly string[];
	readonly paths: readonly string[];
	readonly maxSteps: number;
}

function strings(value: unknown): string[] {
	const list = Array.isArray(value) ? value : (typeof value === 'string' && value.trim() ? [value] : []);
	return list.map(v => String(v ?? '').trim()).filter(Boolean);
}

/** The call's arguments, or (a text) the error to give back. */
export function parseExploreArgs(args: Record<string, unknown>): IExploreArgs | string {
	const question = typeof args.question === 'string' ? args.question.trim() : '';
	if (!question) {
		return `${EXPLORE_TOOL} needs a question (text).`;
	}
	const n = Number(args.max_steps);
	const maxSteps = Number.isFinite(n) && n >= 1 ? Math.min(EXPLORE_MAX_STEPS, Math.floor(n)) : EXPLORE_DEFAULT_STEPS;
	return { question, folders: strings(args.folders), paths: strings(args.paths), maxSteps };
}

/** The helper's first message. */
export function exploreUserMessage(a: IExploreArgs): string {
	const parts = [`Question:\n${a.question}`];
	if (a.folders.length) {
		parts.push(`Look in:\n${a.folders.map(f => `- ${f}`).join('\n')}`);
	}
	if (a.paths.length) {
		parts.push(`Files worth reading first:\n${a.paths.map(f => `- ${f}`).join('\n')}`);
	}
	return parts.join('\n\n');
}

/**
 * The tools the helper gets: the read-only tools the CALLER has itself (so the helper can never do more than its
 * caller), and no others. Empty: the caller cannot read files, so there is no explore tool.
 */
export function exploreToolSubset(callerToolIds: readonly string[]): string[] {
	const has = new Set(callerToolIds);
	return [...EXPLORE_READ_TOOLS, ...EXPLORE_OPTIONAL_TOOLS].filter(id => has.has(id));
}

/** Whether a caller with these tools can be given anyagent_explore (it needs at least one read-only file tool). */
export function canExplore(callerToolIds: readonly string[]): boolean {
	return callerToolIds.includes(EXPLORE_TOOL) && EXPLORE_READ_TOOLS.some(id => callerToolIds.includes(id));
}

/** The helper's reply: the answer without the confidence line, and whether it was sure. */
export function readExploreReply(reply: string): { readonly answer: string; readonly confident: boolean } {
	const text = String(reply ?? '').trim();
	const m = /^\s*CONFIDENCE:\s*(not sure|unsure|sure)\b.*$/im.exec(text);
	const answer = (m ? text.replace(m[0], '') : text).trim();
	const confident = !!answer && !!m && m[1].toLowerCase() === 'sure' && !/^answer:\s*(i (do not|don't) know|not sure|unknown)\b/i.test(answer);
	return { answer: answer.length > EXPLORE_ANSWER_MAX_CHARS ? `${answer.slice(0, EXPLORE_ANSWER_MAX_CHARS)}\n[cut: the helper's answer was longer]` : answer, confident };
}

export const EXPLORE_NOT_SURE_ADVICE = `The helper was not sure. Check it yourself with your own read tools; do not call ${EXPLORE_TOOL} again for this question.`;
export const EXPLORE_FAILED_ADVICE = `Look it up yourself with your own read tools; do not call ${EXPLORE_TOOL} again for this question.`;

/** The tool result the main model reads. */
export function exploreResultText(r: { readonly answer?: string; readonly confident?: boolean; readonly error?: string; readonly model: string; readonly steps: number; readonly toolCalls: number }): string {
	if (r.error !== undefined) {
		return JSON.stringify({ success: false, error: r.error, advice: EXPLORE_FAILED_ADVICE, model: r.model, steps: r.steps });
	}
	return JSON.stringify({ success: true, answer: r.answer ?? '', confident: !!r.confident, ...(r.confident ? {} : { note: EXPLORE_NOT_SURE_ADVICE }), model: r.model, steps: r.steps, tool_calls: r.toolCalls });
}

/**
 * The escalation rule "never loop": a question whose helper failed or was not sure is not given to the helper again in
 * the same run (the main model looks it up itself).
 */
export class ExploreRepeatGuard {
	private readonly failed = new Set<string>();

	private key(question: string): string {
		// letters and digits of any script (a question in Chinese is told apart too)
		return question.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
	}

	/** The refusal text when this question already failed, else undefined. */
	check(question: string): string | undefined {
		return this.failed.has(this.key(question)) ? JSON.stringify({ success: false, error: `Not run again: the helper already failed or was not sure about this question in this run. ${EXPLORE_FAILED_ADVICE}` }) : undefined;
	}

	record(question: string, ok: boolean): void {
		if (!ok) {
			this.failed.add(this.key(question));
		}
	}
}

/** One step of a helper's run, as the caller's step list shows it (nested under the calling step). */
export interface IExploreStep {
	/** The helper's own step number. */
	readonly step: number;
	readonly kind: 'tool' | 'text' | 'notice';
	readonly tool?: string;
	readonly args?: string;
	readonly text?: string;
	readonly isError?: boolean;
	/** CI-264: it touches a protected location. */
	readonly protected?: boolean;
	readonly durationMs?: number;
	/** The model that made this step. */
	readonly model: string;
}
