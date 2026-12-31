/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import type { ISubWorkflowCallChain } from '../../workflowsManager/common/subWorkflowCallGraph.js';
import type { IAiAgentRunRecord } from '../common/aiAgentConfig.js';
import type { IFoundIssue, IRepairsView } from '../common/issueRepairs.js';
import type { ISeriesProblem } from './otherProblemTickets.js';

/* CI-321: the program that repairs the issues AI Agent cards found (issueRepairRunner.ts), as a run and a card see it. A host without a window has none. */

/** The ticket a card is on, or the ticket of the workflow of its node. */
export interface IRepairPlace {
	readonly workspace: URI;
	readonly folder: URI;
	readonly ticket: string;
	readonly card: string;
}

export interface IIssueRepairs {
	/** Fires with the folder (fsPath) of the ticket whose list changed. */
	readonly onDidChange: Event<string>;
	/** The list of a card, as far as it is known; the first call reads it (then `onDidChange`). */
	viewOf(place: IRepairPlace): IRepairsView | undefined;
	stop(place: IRepairPlace): Promise<void>;
	/** "Continue". */
	goOn(place: IRepairPlace): Promise<void>;

	/** A run is about to start: a repair that is running makes room for it, unless the run is part of that repair. `run`: the options object of a ticket run. */
	makeRoom(chain: ISubWorkflowCallChain | undefined, run?: object): Promise<void>;
	/** What the card on `place` should know of its series. */
	seriesOf(place: IRepairPlace, chain: ISubWorkflowCallChain | undefined): Promise<readonly ISeriesProblem[]>;
	/** The run of a card is over, and its tickets are made. `isOn`: "Fix new issues automatically". */
	cardEnded(place: IRepairPlace, end: { readonly chain?: ISubWorkflowCallChain; readonly record: IAiAgentRunRecord; readonly isOn: boolean; readonly made: readonly IFoundIssue[]; readonly cameBack: readonly string[] }): Promise<void>;
}

let current: IIssueRepairs | undefined;

export function setIssueRepairs(repairs: IIssueRepairs): IDisposable {
	current = repairs;
	return toDisposable(() => { current = current === repairs ? undefined : current; });
}

export const issueRepairs = (): IIssueRepairs | undefined => current;
