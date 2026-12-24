/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-195 (ANYAG-0940): the Run controls of AnyAgent Web, besides the ticket's Run (UI-113).
 * - runCard: runs ONE card of a ticket, the way its own Run button does on the computer (the AI Agent card's Run /
 *   Continue go through the same `runTicket({ onlyFieldId })`; for the other cards it is the same engine as
 *   anyagent_run_ticket only_card, CI-140). Only cards that have a Run button on the computer can be run.
 * - stopRun: stops a run the web may stop: an AI Agent card (like its Stop button), a workflow run (like the Workflow
 *   Editor's Stop) or a ticket run started from the web (no later card starts).
 * - resumeWorkflow: goes on with a paused workflow run (like the Workflow Editor's Resume).
 * The pure parts are here (tested); the work is in anyagentWebActions.ts. Settings and values stay read-only.
 */

/** The cards a web user can run, with the words of their Run button on the computer. */
export const WEB_RUNNABLE_CARD_BUTTONS: Readonly<Record<string, string>> = Object.freeze({
	prompt: 'Run with model',
	ai_agent: 'Run',
	python: 'Run script',
	shell: 'Run',
	http_request: 'Send',
	check: 'Run',
	git: 'Run',
	ssh: 'Run All'
});

/** A second start of the same ticket or card within this time is a double tap and is refused (a Stop clears it). */
export const WEB_RUN_REPEAT_MS = 2000;

/** The shortest card text the web gets while an AI Agent card runs (the end of the streaming answer). */
export const WEB_LIVE_TEXT_MAX = 2000;

export interface IWebRunnableCard {
	readonly id?: string;
	readonly label?: string;
	readonly type?: string;
	readonly disabled?: boolean;
}

/** The card `cardId` (its id, else its title, case-insensitive) of `fields`, the way findOnlyRunField finds it. */
export function findWebCard<T extends IWebRunnableCard>(fields: readonly T[], cardId: string): T | undefined {
	const want = (cardId || '').trim();
	const lower = want.toLowerCase();
	return fields.find(f => f.id === want) ?? fields.find(f => (f.label || '').trim().toLowerCase() === lower) ?? fields.find(f => (f.id || '').toLowerCase() === lower);
}

/** Why the card cannot be run from the web, or undefined. `continueRun`: the AI Agent card's Continue. */
export function webCardRunRefusal(card: IWebRunnableCard | undefined, cardId: string, ticketId: string, continueRun: boolean, canContinue: boolean): string | undefined {
	if (!card) {
		return `Ticket ${ticketId} has no card '${cardId}'. Refresh the page: the ticket may have changed.`;
	}
	const type = (card.type || '').toLowerCase();
	const name = card.label || card.id || cardId;
	if (!Object.prototype.hasOwnProperty.call(WEB_RUNNABLE_CARD_BUTTONS, type)) {
		return `The card '${name}' has no Run button, so it cannot be run. Run the whole ticket instead.`;
	}
	if (card.disabled) {
		return `The card '${name}' is turned off on this ticket, so it does not run.`;
	}
	if (continueRun && type !== 'ai_agent') {
		return `Only an AI Agent card can continue a stopped run; '${name}' is a ${type} card.`;
	}
	if (continueRun && !canContinue) {
		return `The AI Agent card '${name}' has no stopped run to continue. Use Run to start it again.`;
	}
	return undefined;
}

/** Whether a start comes too soon after the last start of the same ticket or card (a double tap). */
export function webRunTooSoon(lastStartedAt: number | undefined, now: number): boolean {
	return lastStartedAt !== undefined && now - lastStartedAt >= 0 && now - lastStartedAt < WEB_RUN_REPEAT_MS;
}

export type WebRunState = 'running' | 'succeeded' | 'failed' | 'waiting' | 'stopped';

/** How a run started from the web ended: a Stop from the web is "stopped", not a failure. */
export function webRunEndState(result: { readonly success?: boolean; readonly status?: string }, stopRequested: boolean): WebRunState {
	if (result.status === 'waiting') {
		return 'waiting';
	}
	if (result.status === 'stopped' || (stopRequested && !result.success)) {
		return 'stopped';
	}
	return result.success ? 'succeeded' : 'failed';
}

/** The words the web shows when a card run started from the web ended. */
export function webCardRunMessage(name: string, state: WebRunState, error: string | undefined): string {
	switch (state) {
		case 'succeeded': return `The card '${name}' ran.`;
		case 'stopped': return `The card '${name}' was stopped.`;
		case 'waiting': return `The card '${name}' waits for a person on your computer.`;
		case 'running': return `The card '${name}' is running.`;
		default: return `The card '${name}' failed: ${error || 'unknown error'}`;
	}
}

/** What the website gets about the live run of an AI Agent card (aiAgentLiveRuns). */
export interface IWebAgentLive {
	readonly startedAt: number;
	readonly maxSteps: number;
	readonly step: number;
	readonly toolCalls: number;
	readonly tokens: number;
	readonly text: string;
	readonly permissionRequest?: { readonly label?: string; readonly kind?: string; readonly folders?: readonly string[] };
	readonly result?: { readonly stopReason?: string; readonly error?: string; readonly progress?: unknown };
}

/** One card's run as the website shows it (getRunState `cards`). */
export interface IWebCardRunState {
	state: WebRunState;
	/** this run was started from the web (its end shows on the web) */
	from_web?: boolean;
	started_at?: string;
	ended_at?: string;
	message?: string;
	/** AI Agent card: step i of n (n 0: no limit), tool calls and tokens so far, the end of the answer as it streams */
	step?: number;
	max_steps?: number;
	tool_calls?: number;
	tokens?: number;
	text?: string;
	/** AI Agent card: the run waits for a permission on the computer (UI-194 answers it from the web later) */
	waiting_permission?: boolean;
	permission?: string;
	/** AI Agent card: the stopped run saved its progress, so Continue can go on from it */
	can_continue?: boolean;
	/** the web may stop this run now */
	can_stop?: boolean;
}

/** The website's view of an AI Agent card's live run (or its end, kept until the next run of the card). */
export function agentCardStateForWeb(live: IWebAgentLive, mask: (text: string) => string): IWebCardRunState {
	if (!live.result) {
		const text = live.text.length > WEB_LIVE_TEXT_MAX ? live.text.slice(live.text.length - WEB_LIVE_TEXT_MAX) : live.text;
		return {
			state: live.permissionRequest ? 'waiting' : 'running',
			started_at: new Date(live.startedAt).toISOString(),
			step: live.step,
			max_steps: live.maxSteps,
			tool_calls: live.toolCalls,
			tokens: live.tokens,
			...(text ? { text: mask(text) } : {}),
			...(live.permissionRequest ? { waiting_permission: true, permission: mask(live.permissionRequest.label || (live.permissionRequest.kind === 'folder' ? `to use ${live.permissionRequest.folders ? `${live.permissionRequest.folders.length} folders` : 'a folder'}` : 'a permission')) } : {}),
			can_stop: true
		};
	}
	const reason = live.result.stopReason;
	const state: WebRunState = reason === 'done' ? 'succeeded' : reason === 'cancelled' ? 'stopped' : 'failed';
	return {
		state,
		started_at: new Date(live.startedAt).toISOString(),
		...(state === 'failed' && live.result.error ? { message: mask(live.result.error) } : {}),
		can_continue: !!live.result.progress
	};
}

/** What the website gets about the workflow run its canvas shows (getRunState `workflow_run`). */
export interface IWebWorkflowRunState {
	status: string;
	can_stop: boolean;
	can_resume: boolean;
}

/** Stop and Resume of a workflow run, as the Workflow Editor's toolbar offers them. */
export function workflowRunForWeb(run: { readonly status?: string } | undefined): IWebWorkflowRunState | undefined {
	if (!run || !run.status) {
		return undefined;
	}
	const live = run.status === 'running' || run.status === 'paused' || run.status === 'waiting_human' || run.status === 'waiting';
	return { status: run.status, can_stop: live, can_resume: run.status === 'paused' };
}
