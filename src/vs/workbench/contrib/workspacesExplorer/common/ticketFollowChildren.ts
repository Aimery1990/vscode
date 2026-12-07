/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CanonicalStatusCategory } from './workspacesExplorer.js';
import { readTopLevelMetadata } from './workspaceLifecycle.js';
import { removeTicketLinkSectionLine, setTicketLinkSectionLine } from './ticketDependencies.js';

/**
 * Follow Children (CI-62) and Independent from Parent (CI-64): the stored per-ticket switches and how a child counts.
 * CI-131: they no longer change any status (a ticket's status comes only from its own run); the switches and lines stay
 * as they are. CI-132: with Run After Children on, a parent runs once its counted children passed (ticketAutoRun.ts).
 *
 * A child's outcome follows its status category (Done → success; Blocked or the UI-20 failing marker → failure;
 * Todo / In Progress → unfinished). Removed children are ignored. No field value is judged (CI-72).
 *
 * Independent from Parent (CI-64): a child with `- **Independent from Parent**: Yes` (e.g. a test fixture under a test
 * case) is not counted for its parent.
 *
 * This module is the pure part.
 */

/** Per-ticket switch, `On` (default when missing) / `Off`, stored next to Depends On. */
export const FOLLOW_CHILDREN_FIELD_KEY = 'Follow Children';

/** Ticket types that never change automatically (workspace root tickets). */
export const NEVER_FOLLOWING_TICKET_TYPES: readonly string[] = ['workspace'];

/** Whether the ticket follows its children (missing / anything but off / false / no / 0 → true). */
export function readFollowChildren(ticketMd: string): boolean {
	return isFollowOn(readTopLevelMetadata(ticketMd, FOLLOW_CHILDREN_FIELD_KEY));
}

/** Whether a stored switch value means On (missing → On). */
export function isFollowOn(value: string | undefined): boolean {
	return !['off', 'false', 'no', '0'].includes((value || '').trim().toLowerCase());
}

/** Writes the switch, after Depends On (else Linked By, Link To). */
export function setFollowChildrenLine(ticketMd: string, follow: boolean): string {
	return setTicketLinkSectionLine(ticketMd, FOLLOW_CHILDREN_FIELD_KEY, follow ? 'On' : 'Off', ['Depends On', 'Linked By', 'Link To']);
}

/** Per-ticket flag (CI-64), `Yes` / absent (or `No`, default): the ticket does not count toward its parent. */
export const INDEPENDENT_FROM_PARENT_FIELD_KEY = 'Independent from Parent';

/** Whether a stored flag value means Yes (missing → No). */
export function isIndependentValue(value: string | undefined): boolean {
	return ['yes', 'on', 'true', '1'].includes((value || '').trim().toLowerCase());
}

/** Whether the ticket is independent from its parent (CI-64). */
export function readIndependentFromParent(ticketMd: string): boolean {
	return isIndependentValue(readTopLevelMetadata(ticketMd, INDEPENDENT_FROM_PARENT_FIELD_KEY));
}

/**
 * Writes the flag: `Yes` after the Follow Children / Depends On block (else Linked By, Link To, the end); turning it
 * off removes the line (absent = No), so the ticket.md is back to what it was.
 */
export function setIndependentFromParentLine(ticketMd: string, independent: boolean): string {
	return independent
		? setTicketLinkSectionLine(ticketMd, INDEPENDENT_FROM_PARENT_FIELD_KEY, 'Yes', [FOLLOW_CHILDREN_FIELD_KEY, 'Depends On', 'Linked By', 'Link To'])
		: removeTicketLinkSectionLine(ticketMd, INDEPENDENT_FROM_PARENT_FIELD_KEY);
}

export type FollowedOutcome = 'success' | 'failed' | 'unfinished';

export interface IChildOutcomeInput {
	/** Category of the child's status. */
	readonly statusCategory?: CanonicalStatusCategory;
	/** The UI-20 failing marker (a failed last run, not cleared). */
	readonly failing?: boolean;
	/** Independent from Parent (CI-64): the child does not count toward its parent. */
	readonly independent?: boolean;
}

/**
 * A child's outcome for its parent; 'ignored' for a Removed child or one independent from its parent (CI-64).
 * CI-88: an Archived child is finished work and counts like Done (success), even with an old failed run.
 * CI-104: an Error child counts as failed, like Blocked.
 */
export function childOutcome(input: IChildOutcomeInput): FollowedOutcome | 'ignored' {
	if (input.statusCategory === 'Removed' || input.independent) {
		return 'ignored';
	}
	if (input.statusCategory === 'Archived') {
		return 'success';
	}
	if (input.failing || input.statusCategory === 'Blocked' || input.statusCategory === 'Error') {
		return 'failed';
	}
	return input.statusCategory === 'Done' ? 'success' : 'unfinished';
}

/** Whether a ticket takes part in the completion check at all: not a workspace root ticket, not Removed, not Archived (CI-88). */
export function canFollow(ticketType: string | undefined, statusCategory: CanonicalStatusCategory | undefined): boolean {
	return !NEVER_FOLLOWING_TICKET_TYPES.includes((ticketType || '').trim().toLowerCase()) && statusCategory !== 'Removed' && statusCategory !== 'Archived';
}
