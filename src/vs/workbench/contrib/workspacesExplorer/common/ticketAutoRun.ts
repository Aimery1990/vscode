/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { readTopLevelMetadata } from './workspaceLifecycle.js';
import { readDependsOn, setTicketLinkSectionLine } from './ticketDependencies.js';
import { FOLLOW_CHILDREN_FIELD_KEY, readFollowChildren } from './ticketFollowChildren.js';
import { OwnRunState } from './ticketCompletionRule.js';

/**
 * CI-132 / UI-104: Depends On and Follow Children decide whether THIS ticket runs, never its status.
 *
 * Two switches, stored in ticket.md as visible lines:
 * - `- **Run After Dependencies**: On / Off` (under Depends On): "Run this ticket after the tickets above finish";
 * - `- **Run After Children**: On / Off` (under Follow Children): "Run this ticket after its children finish".
 * A missing line counts as On when the relation exists (valid Depends On entries / Follow Children on); a person turns
 * it off (stored as Off).
 *
 * When a ticket's run passes, the tickets waiting on it are checked (see {@link decideAutoRun}): a ticket runs (a
 * normal run, as if Run was clicked) when every ticket it waits for has a latest run that passed and at least one of
 * those runs is newer than its own last run. The run's own result sets its status ("After a run").
 *
 * This module is the pure part: the lines, the effective values and the decision.
 */

export const RUN_AFTER_DEPENDENCIES_FIELD_KEY = 'Run After Dependencies';
export const RUN_AFTER_CHILDREN_FIELD_KEY = 'Run After Children';

/** The ticket page's label of the Depends On switch. */
export const RUN_AFTER_DEPENDENCIES_LABEL = 'Run this ticket after the tickets above finish';
/** The ticket page's label of the Follow Children switch. */
export const RUN_AFTER_CHILDREN_LABEL = 'Run this ticket after its children finish';
/** The hint under both switches. */
export const AUTO_RUN_STATUS_HINT = 'It doesn\'t change this ticket\'s status.';

/** How many tickets one finished run may start in a row (A starts B starts C ...). */
export const AUTO_RUN_MAX_CHAIN = 8;

/** Whether a stored switch value means On (missing → On; off / false / no / 0 → Off). */
export function isRunAfterOn(value: string | undefined): boolean {
	return !['off', 'false', 'no', '0'].includes((value || '').trim().toLowerCase());
}

/** The Depends On switch as stored (missing → On). */
export function readRunAfterDependenciesSwitch(ticketMd: string): boolean {
	return isRunAfterOn(readTopLevelMetadata(ticketMd, RUN_AFTER_DEPENDENCIES_FIELD_KEY));
}

/** The Follow Children switch as stored (missing → On). */
export function readRunAfterChildrenSwitch(ticketMd: string): boolean {
	return isRunAfterOn(readTopLevelMetadata(ticketMd, RUN_AFTER_CHILDREN_FIELD_KEY));
}

/** Effective: the ticket has valid Depends On entries and its switch is on. */
export function readRunAfterDependencies(ticketMd: string): boolean {
	return readDependsOn(ticketMd).length > 0 && readRunAfterDependenciesSwitch(ticketMd);
}

/** Effective: Follow Children is on and the switch is on. */
export function readRunAfterChildren(ticketMd: string): boolean {
	return readFollowChildren(ticketMd) && readRunAfterChildrenSwitch(ticketMd);
}

/** Writes the Depends On switch (`On` / `Off`) after the Depends On line (else Linked By, Link To, the end). */
export function setRunAfterDependenciesLine(ticketMd: string, on: boolean): string {
	return setTicketLinkSectionLine(ticketMd, RUN_AFTER_DEPENDENCIES_FIELD_KEY, on ? 'On' : 'Off', ['Depends On', 'Linked By', 'Link To']);
}

/** Writes the Follow Children switch (`On` / `Off`) after the Follow Children line (else Depends On, Linked By, Link To). */
export function setRunAfterChildrenLine(ticketMd: string, on: boolean): string {
	return setTicketLinkSectionLine(ticketMd, RUN_AFTER_CHILDREN_FIELD_KEY, on ? 'On' : 'Off', [FOLLOW_CHILDREN_FIELD_KEY, RUN_AFTER_DEPENDENCIES_FIELD_KEY, 'Depends On', 'Linked By', 'Link To']);
}

/** A switch input of a tool: a boolean, or an On / Off / true / false / yes / no string. */
export function coerceRunAfterInput(value: unknown): boolean {
	return typeof value === 'boolean' ? value : isRunAfterOn(value === null || value === undefined ? 'on' : String(value));
}

// ---------------------------------------------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------------------------------------------

/** The latest run of a ticket the candidate waits for. */
export interface IAutoRunMember {
	readonly id: string;
	readonly state: OwnRunState;
	/** ISO time the run finished. */
	readonly at?: string;
}

/** The tickets a candidate waits for: its valid dependencies, or its counted children. */
export interface IAutoRunGroup {
	readonly kind: 'dependencies' | 'children';
	readonly members: readonly IAutoRunMember[];
}

export interface IAutoRunInput {
	/** The ticket that might run. */
	readonly id: string;
	/** False for a workspace root, a Removed or an Archived ticket. */
	readonly canRun: boolean;
	/** The ticket is running (or waiting for a person) right now. */
	readonly running: boolean;
	/** Why the ticket cannot be started (e.g. its canvas is locked). */
	readonly locked?: string;
	/** ISO time its own last run finished (undefined: never ran). */
	readonly ownLastRunAt?: string;
	/** The groups whose switch is on (a group without members is left out by the caller). */
	readonly groups: readonly IAutoRunGroup[];
	/** The ticket whose finished run started this check. */
	readonly triggerId: string;
	/** The tickets this round already started (and the first one), in order: a ticket in it is not started again. */
	readonly chain: readonly string[];
	readonly maxChain?: number;
}

export interface IAutoRunDecision {
	readonly run: boolean;
	/** One plain sentence: why it runs ("Started because DEMO-0001 finished") or why not. */
	readonly reason: string;
}

function time(iso: string | undefined): number {
	const t = iso ? Date.parse(iso) : NaN;
	return Number.isFinite(t) ? t : NaN;
}

/** The run origin name of an automatic run: "after DEMO-0001 finished" (shown as "Workflow (after DEMO-0001 finished)"). */
export function autoRunByName(triggerId: string): string {
	return `after ${triggerId} finished`;
}

/**
 * Whether the ticket runs now. It runs when every ticket of every group has a latest run that passed and at least one
 * of those runs finished after its own last run (so it runs once per new round). Never when it cannot run (root,
 * Removed, Archived), is running, is already in this round's chain (a cycle), the chain is too long, or it is locked.
 */
export function decideAutoRun(input: IAutoRunInput): IAutoRunDecision {
	const id = input.id;
	if (!input.canRun) {
		return { run: false, reason: `${id} is not run automatically (a workspace root, Removed or Archived ticket).` };
	}
	const members = input.groups.flatMap(g => g.members);
	if (members.length === 0) {
		return { run: false, reason: `${id} waits for no ticket.` };
	}
	if (input.chain.some(c => c.toUpperCase() === id.toUpperCase())) {
		return { run: false, reason: `${id} was not started again: it already ran in this round (${[...input.chain, id].join(' -> ')}).` };
	}
	const max = input.maxChain ?? AUTO_RUN_MAX_CHAIN;
	if (input.chain.length > max) {
		return { run: false, reason: `${id} was not started: ${max} tickets already started one after another.` };
	}
	if (input.running) {
		return { run: false, reason: `${id} is already running.` };
	}
	const notPassed = members.filter(m => m.state !== 'passed');
	if (notPassed.length > 0) {
		const what = notPassed.map(m => `${m.id} ${m.state === 'failed' ? 'failed' : m.state === 'stopped' ? 'was stopped' : 'has not run'}`);
		return { run: false, reason: `${id} waits: ${what.join(', ')}.` };
	}
	const own = time(input.ownLastRunAt);
	if (!Number.isNaN(own) && !members.some(m => time(m.at) > own)) {
		return { run: false, reason: `${id} already ran after the latest runs of the tickets it waits for.` };
	}
	if (input.locked) {
		return { run: false, reason: `${id} was not started: ${input.locked}.` };
	}
	return { run: true, reason: `Started because ${input.triggerId} finished` };
}
