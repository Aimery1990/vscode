/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * "Ignore error" of a runnable component card (CI-71).
 *
 * Every card that can fail when it runs (git, shell, python, HTTP, AI prompt, TTS, browser, data table, create / run
 * tickets, Check, ...) has an "Ignore error" switch, off by default, stored on the component as `ignoreError: true`
 * (template YAML / `.agents/freestyle_schema.json`, like `disabled`).
 *
 * PO rule: it only covers an ERROR RESULT the component ran normally and reported (git / shell / ssh finished with a
 * non-zero exit code, an HTTP request completed with a 4xx / 5xx status, a Python script that exited with a non-zero
 * code without an uncaught exception, a Check whose condition was not met). EXCEPTIONS still fail the card and the run
 * whatever the switch says: an uncaught Python exception, the component throwing inside the app, a program / command
 * that could not start or was not found (exit code -1, 126, 127), invalid configuration, timeouts and cancellation.
 * {@link classifyStepFailure} decides, in this one place. A refused card shows "Not ignored: this is an exception, not
 * an error result".
 *
 * When it is on and the card reports an error result during a ticket run (also inside a workflow) or a node run:
 * - the card still shows its failure (error, exit code, stderr) with a "Failed (ignored)" badge;
 * - the run goes on with the next card;
 * - the failure does not make the run failed / unsuccessful (no `failedStep`, no failure marker);
 * - the card's output variable is still published: what the component publishes on failure (git / shell: stderr, or
 *   stdout / the error text when stderr is empty), or the error text when the component publishes nothing on failure.
 *
 * Pure module: no I/O, no UI.
 */

/** The property of a component that turns the switch on. */
export const IGNORE_ERROR_FIELD_KEY = 'ignoreError';

/** Text of the switch and of its tooltip (the card, the designer and the AI tools say the same). */
export const IGNORE_ERROR_LABEL = 'Ignore error';
export const IGNORE_ERROR_TOOLTIP = 'If this card fails, keep running and don\'t count it against the ticket\'s result. Ignores a reported error result (non-zero exit code, HTTP error status, a failed Check). Crashes, exceptions and timeouts still fail the run.';

/**
 * Tooltip of the "Ignore error" toggle button (UI-44): the current state first, then what it ignores and what it never
 * ignores in plain words, then how to change it (`readOnlyHint` when it cannot be changed here).
 */
export function describeIgnoreErrorToggle(on: boolean, readOnlyHint?: string): string {
	return [
		`${IGNORE_ERROR_LABEL}: ${on ? 'on' : 'off'}`,
		'If this card fails, keep running and don\'t count it against the ticket\'s result.',
		'Ignores: an error result the card reported, such as a non-zero exit code, an HTTP 4xx / 5xx status or a failed Check.',
		'Never ignores: exceptions (e.g. a Python raise), crashes, timeouts, connection failures or a program that cannot start. These still fail the run.',
		readOnlyHint ?? `Click to turn it ${on ? 'off' : 'on'}.`
	].join('\n');
}

/** Note on a card whose failure was NOT ignored although the switch is on. */
export const NOT_IGNORED_NOTE = 'Not ignored: this is an exception, not an error result';
/** Badge of a card whose failure was ignored. */
export const FAILED_IGNORED_BADGE = 'Failed (ignored)';

/** Component types that run something and can fail; only these show the switch. */
const RUNNABLE_COMPONENT_TYPES: ReadonlySet<string> = new Set([
	'prompt', 'tts', 'media_player', 'browser', 'git', 'shell', 'python', 'http_request', 'table', 'ssh',
	'create_tickets', 'run_tickets', 'get_outputs', 'get_ticket', 'get_tickets', 'sub_workflow', 'check',
	// CI-167: an AI Agent that did not reach its goal reports an error result
	'ai_agent',
	// UI-178 Reader: a display card, like media_player. It runs nothing itself (its Import button only copies a file
	// into the ticket), so it is almost always successful; it keeps the switch anyway, so every card of the ticket has
	// the same "Ignore error" semantics (a reported error result does not stop the run).
	'reader'
]);

/** Whether a component type can fail when run (and so offers "Ignore error"). */
export function canIgnoreError(type: string | undefined): boolean {
	return RUNNABLE_COMPONENT_TYPES.has((type || '').toLowerCase());
}

/** Whether "Ignore error" is on for a component (only for runnable types; `true` or "true"). */
export function isIgnoreErrorOn(field: { readonly type?: string; readonly ignoreError?: unknown } | undefined): boolean {
	if (!field || !canIgnoreError(field.type)) {
		return false;
	}
	const raw = field.ignoreError;
	return raw === true || (typeof raw === 'string' && raw.trim().toLowerCase() === 'true');
}

/** Sets or clears the switch on a component (cleared: the key is removed, so files stay as before). */
export function setIgnoreError(field: { ignoreError?: boolean }, on: boolean): void {
	if (on) {
		field.ignoreError = true;
	} else {
		delete field.ignoreError;
	}
}

/** What kind of failure a card had: a reported error result (ignorable) or an exception (never ignored). */
export type StepFailureKind = 'errorResult' | 'exception';

/** The run details of a failed card as far as classification needs them (the runtime's `stepDetails`). */
export interface IStepFailureDetails {
	readonly exitCode?: unknown;
	readonly timedOut?: unknown;
	readonly cancelled?: unknown;
	readonly needsConfirmation?: unknown;
	readonly status?: unknown;
	readonly passed?: unknown;
	readonly expected?: unknown;
	readonly commandLogs?: unknown;
	readonly output?: unknown;
	readonly [key: string]: unknown;
}

const PYTHON_TRACEBACK = /Traceback \(most recent call last\)/;

function intOf(value: unknown): number | undefined {
	const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
	return Number.isInteger(n) ? n : undefined;
}

/**
 * Whether a failed card reported an error result (it ran normally and said "failed") or had an exception (crash,
 * could not start, not found, invalid configuration, timeout, cancelled). Unknown cases are exceptions.
 * - git: exit code > 0 (not -1 = could not start, not a timeout);
 * - shell: exit code > 0 except 124 (timeout), 126 (cannot execute), 127 (command not found); not cancelled / unconfirmed;
 * - ssh: the commands ran and one exited with a code > 0 (a connection failure has no exit code);
 * - http_request: the server answered with a 4xx / 5xx status (no answer: status 0);
 * - python: exit code > 0 without an uncaught exception (no "Traceback" in the output), e.g. sys.exit(2);
 * - check: the condition was not met (an incomplete Check is invalid configuration);
 * - ai_agent (CI-167): the run ended but did not reach its goal (goalNotReached); a provider error or a limit is an exception;
 * - display cards that run nothing themselves (media_player, UI-178 reader): an exception, like AI prompt and TTS;
 * - everything else (AI prompt, TTS, browser, data table, tickets, Sub-Workflow): exception.
 */
export function classifyStepFailure(type: string | undefined, details: IStepFailureDetails | undefined): StepFailureKind {
	const d = details ?? {};
	if (d.timedOut === true || d.cancelled === true || d.needsConfirmation === true) {
		return 'exception';
	}
	const exitCode = intOf(d.exitCode);
	switch ((type || '').toLowerCase()) {
		case 'git':
			return exitCode !== undefined && exitCode > 0 ? 'errorResult' : 'exception';
		case 'shell':
			return exitCode !== undefined && exitCode > 0 && exitCode !== 124 && exitCode !== 126 && exitCode !== 127 ? 'errorResult' : 'exception';
		case 'ssh':
			return exitCode !== undefined && exitCode > 0 ? 'errorResult' : 'exception';
		case 'http_request': {
			const status = intOf(d.status);
			return status !== undefined && status >= 400 && status <= 599 ? 'errorResult' : 'exception';
		}
		case 'python': {
			const logs = `${typeof d.commandLogs === 'string' ? d.commandLogs : ''}\n${typeof d.output === 'string' ? d.output : ''}`;
			return exitCode !== undefined && exitCode > 0 && !PYTHON_TRACEBACK.test(logs) ? 'errorResult' : 'exception';
		}
		case 'check':
			return d.passed === false && typeof d.expected === 'string' && d.expected.trim() !== '' ? 'errorResult' : 'exception';
		case 'ai_agent':
			return d.goalNotReached === true ? 'errorResult' : 'exception';
		default:
			return 'exception';
	}
}

/** What a run does after a card failed. */
export interface IStepFailureOutcome {
	/** `failed`: the run stops and fails here. `success` + `failureIgnored`: the run goes on, the failure is not counted. */
	readonly status: 'failed' | 'success';
	readonly failureIgnored: boolean;
	/** The switch is on but the failure is an exception: not ignored (the card shows {@link NOT_IGNORED_NOTE}). */
	readonly ignoreRefused?: boolean;
	/** Whether the next cards run. */
	readonly continueRun: boolean;
	/**
	 * The value published as the card's output when the failure is ignored: what the component published itself
	 * (`partialOutput`, e.g. git's stderr), else the error text. Undefined when the run stops.
	 */
	readonly output?: unknown;
}

/**
 * The outcome of a failed card: with "Ignore error" on and a reported error result ({@link classifyStepFailure}), the
 * run continues and the failure is not counted; otherwise the run stops and fails here (an exception is never
 * ignored: `ignoreRefused`). `partialOutput` is what the component published before it failed (if anything).
 */
export function stepFailureOutcome(field: { readonly type?: string; readonly ignoreError?: unknown } | undefined, error: string, partialOutput?: unknown, kind: StepFailureKind = 'errorResult'): IStepFailureOutcome {
	if (!isIgnoreErrorOn(field)) {
		return { status: 'failed', failureIgnored: false, continueRun: false };
	}
	if (kind !== 'errorResult') {
		return { status: 'failed', failureIgnored: false, continueRun: false, ignoreRefused: true };
	}
	const hasOutput = partialOutput !== undefined && partialOutput !== null && !(typeof partialOutput === 'string' && partialOutput.trim() === '');
	return { status: 'success', failureIgnored: true, continueRun: true, output: hasOutput ? partialOutput : error };
}

/** Shown under a card whose failure was ignored: "Failed (ignored); the run went on. {checkout_nope} = "error: …"". */
export function describeIgnoredFailure(varName: string | undefined, output: unknown, maxLength = 300): string {
	const text = typeof output === 'string' ? output : output === undefined || output === null ? '' : JSON.stringify(output);
	const shown = text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
	const holds = varName ? ` {${varName}} = ${JSON.stringify(shown)}` : '';
	return `${FAILED_IGNORED_BADGE}: the run went on and this failure does not count against the ticket's result.${holds}`;
}
