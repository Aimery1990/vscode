/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../base/common/types.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import type { ISubWorkflowCallChain } from './subWorkflowCallGraph.js';
import { workflowTicketFolder } from './ticketRunActivity.js';
import { AI_PRESS_SETTING_LABEL, IHumanDecisionService, IPendingHumanDecision } from './humanDecision.js';

/*
 * CI-278: a run an AI started stops at a button only a person presses (Action Buttons, the database confirmation of a
 * Data Table). The AI's tool returns then, with who has to press what; the run itself stays open and goes on when the
 * button is pressed. Every gate goes through IHumanDecisionService, and says which AI call (aiCallId) and which workflow
 * runs (workflowRunIds) it belongs to, so a gate deep inside (a child ticket, a Sub-Workflow) is found too.
 */

/** What the tools read of the decision service. */
export type IHumanWaits = Pick<IHumanDecisionService, 'onDidChange' | 'getPending'>;

/** One button group a run waits at, as the AI reads it. */
export interface IRunWait {
	/** The workflow node, for a gate inside a workflow. */
	readonly node?: string;
	readonly nodeId?: string;
	readonly card: string;
	readonly ticketId?: string;
	readonly ticketTitle?: string;
	readonly question: string;
	/** What the buttons decide about (the SQL of a database confirmation). */
	readonly details?: readonly string[];
	readonly buttons: readonly string[];
	readonly waitingSince: string;
	/** The workflow run the buttons belong to (the run_id for pressing them); the inner run for a Sub-Workflow. */
	readonly runId?: string;
	/** A ticket run outside a workflow: its run in the ticket's Records. */
	readonly recordId?: string;
	/** The card's "Let the AI press these buttons" is on and a tool can press them. */
	readonly aiMayPress: boolean;
}

const MAX_DETAIL_LINES = 10;
const MAX_DETAIL_CHARS = 400;

export function describeRunWait(p: IPendingHumanDecision): IRunWait {
	const details = p.detailLines?.slice(0, MAX_DETAIL_LINES).map(l => l.length > MAX_DETAIL_CHARS ? `${l.slice(0, MAX_DETAIL_CHARS)}…` : l);
	if (details && p.detailLines!.length > MAX_DETAIL_LINES) {
		details.push(`… and ${p.detailLines!.length - MAX_DETAIL_LINES} more`);
	}
	return {
		...(p.workflowNodeLabel || p.workflowNodeId ? { node: p.workflowNodeLabel || p.workflowNodeId } : {}),
		...(p.workflowNodeId ? { nodeId: p.workflowNodeId } : {}),
		card: p.fieldLabel,
		...(p.ticketId ? { ticketId: p.ticketId } : {}),
		...(p.ticketTitle ? { ticketTitle: p.ticketTitle } : {}),
		question: p.waitingText,
		...(details?.length ? { details } : {}),
		buttons: p.buttons.map(b => b.label),
		waitingSince: new Date(p.createdAt).toISOString(),
		...(p.workflowRunId ? { runId: p.workflowRunId } : p.runRecordId ? { recordId: p.runRecordId } : {}),
		aiMayPress: p.allowAiPress === true && !!p.workflowRunId
	};
}

/** The gates the runs of one AI tool call wait at. */
export function waitsOfAiCall(waits: IHumanWaits, aiCallId: string): readonly IPendingHumanDecision[] {
	return waits.getPending().filter(p => p.aiCallId === aiCallId);
}

/** The gates a workflow run waits at, also those of the tickets and Sub-Workflows it started. */
export function waitsOfWorkflowRun(waits: IHumanWaits, runId: string): readonly IPendingHumanDecision[] {
	return waits.getPending().filter(p => p.workflowRunId === runId || !!p.workflowRunIds?.includes(runId));
}

/** What the AI reads about the gates: where, which buttons, and what to do now. */
export function runWaitMessage(what: string, list: readonly IRunWait[]): string {
	const lines = list.map(w => {
		const where = [w.node ? `node '${w.node}'` : '', `card '${w.card}'`, w.ticketId ? `ticket ${w.ticketId}` : ''].filter(Boolean).join(', ');
		return `- ${where}: "${w.question}" Buttons: ${w.buttons.map(b => `'${b}'`).join(' / ')}.`;
	});
	const press = list.filter(w => w.aiMayPress).map(w => `The setting "${AI_PRESS_SETTING_LABEL}" of '${w.card}' is on: if the user asked you to decide or told you which button, press it with anyagent_resume_workflow_step (run_id '${w.runId}', user_input {"label": "<button>"}, and a reason).`);
	return [
		`NOT FINISHED: ${what} waits for a person.`,
		...lines,
		'It stays open and goes on by itself when a person presses the button in the app.',
		'Tell the user which button waits and where. Do not start it again, do not stop it, and do not ask for its state again and again.',
		...press
	].join('\n');
}

/**
 * Waits for `run` to end or for a person to be needed (`find` gives the gates it waits at), whichever is first. The run
 * is never stopped by this: after a wait it goes on by itself.
 */
export async function endedOrWaiting<T>(run: Promise<T>, waits: IHumanWaits, find: () => readonly IPendingHumanDecision[]): Promise<{ readonly ended: T } | { readonly waiting: readonly IPendingHumanDecision[] }> {
	const store = new DisposableStore();
	try {
		const waiting = new Promise<{ readonly waiting: readonly IPendingHumanDecision[] }>(resolve => {
			const look = () => {
				const found = find();
				if (found.length) {
					resolve({ waiting: found });
				}
			};
			store.add(waits.onDidChange(look));
			look();
		});
		const result = await Promise.race([run.then(ended => ({ ended })), waiting]);
		if (hasKey(result, { waiting: true })) {
			run.catch(() => undefined); // it goes on; its result is in the ticket's Records
		}
		return result;
	} finally {
		store.dispose();
	}
}

/**
 * The tickets whose AI started a run (by the id of its record): ticket ids and, for a workflow, its folder key. The AI
 * ends while the run waits for a person, so the run can end after them: it must not start them again by "Run After
 * Children" / "Run After Dependencies" (their AI would start the same run once more). See ticketAutoRunner.ts.
 */
const callersOfRuns = new Map<string, readonly string[]>();
const MAX_CALLERS_KEPT = 500;

export function noteCallersOfRun(recordId: string, chain: Pick<ISubWorkflowCallChain, 'frames' | 'aiCallId'> | undefined): void {
	callersOfRuns.delete(recordId);
	const callers = chain?.aiCallId ? chain.frames.flatMap(f => f.kind === 'ticket' ? [f.key.toUpperCase()] : f.kind === 'workflow' ? [workflowTicketFolder(f.key)] : []) : [];
	if (callers.length) {
		callersOfRuns.set(recordId, callers);
		if (callersOfRuns.size > MAX_CALLERS_KEPT) {
			callersOfRuns.delete(callersOfRuns.keys().next().value!);
		}
	}
}

/** CI-321: whether the AI of a ticket started this run. */
export const isCalledBy = (recordId: string, ticketId: string): boolean => !!callersOfRuns.get(recordId)?.includes(ticketId.toUpperCase());

/** The tickets behind a run that ended; nothing is kept of it. */
export function takeCallersOfRun(recordId: string): readonly string[] {
	const callers = callersOfRuns.get(recordId) ?? [];
	callersOfRuns.delete(recordId);
	return callers;
}

/** The workflow runs a tool result names as its own: `runId` and the runs of the gates it waits at (Sub-Workflows). */
export function runIdsOfToolResult(text: string): string[] {
	let data: unknown;
	try {
		data = JSON.parse(text);
	} catch {
		return [];
	}
	const ids: string[] = [];
	const add = (o: unknown) => {
		const id = o && typeof o === 'object' ? (o as { runId?: unknown }).runId : undefined;
		if (typeof id === 'string' && id && !ids.includes(id)) {
			ids.push(id);
		}
	};
	add(data);
	const waitingFor = data && typeof data === 'object' ? (data as { waitingFor?: unknown }).waitingFor : undefined;
	(Array.isArray(waitingFor) ? waitingFor : []).forEach(add);
	return ids;
}
