/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-197 (ANYAG-0949): a run that waits at an Action Buttons (human decision) step can be answered from AnyAgent Web.
 * getRunState lists the decisions this ticket (or this workflow's run) waits on, with the same words and buttons the
 * computer shows; `answerDecision` answers one of them through the same code as the computer's buttons
 * (HumanDecisionService / resumeWorkflow), recorded as `User (AnyAgent Web)`. The first answer wins: a decision answered
 * elsewhere is reported as "Answered on <device> by <who>". The pure parts are here (tested).
 */

import { IEndedHumanDecision, IPendingHumanDecision, ticketKeyOf } from '../../workflowsManager/common/humanDecision.js';

/** How long getRunState still reports a decision that ended (so the other device can say who answered it). */
export const WEB_DECISION_END_KEPT_MS = 10 * 60 * 1000;

/** Who answered from the web (the decision's `by`). */
export const WEB_DECISION_BY = 'User (AnyAgent Web)';

/** One waiting decision as the website shows it. */
export interface IWebDecision {
	readonly id: string;
	readonly card_id: string;
	readonly card_label: string;
	/** The Waiting Prompt ("Waiting for your decision" by default). */
	readonly waiting_text: string;
	/** Where it waits: "Ticket X - Review" / "Workflow node 'Review'". */
	readonly where: string;
	readonly node_label?: string;
	readonly ticket_id?: string;
	/** A Data Table write: the SQL statements it would run. */
	readonly detail_lines?: readonly string[];
	readonly buttons: readonly { readonly id: string; readonly label: string; readonly color?: string }[];
	/** The card's "Let the AI press these buttons" (the computer shows it with the buttons). */
	readonly ai_may_press: boolean;
	readonly waiting_since: string;
}

/** Where a waiting decision of this ticket comes from: its folder / ID, or the workflow run its canvas shows. */
export interface IDecisionOwner {
	readonly ticketUri: string;
	readonly ticketId: string;
	/** The active / latest workflow run of a workflow ticket. */
	readonly workflowRunId?: string;
}

/** Whether a waiting decision belongs to this ticket (its own Action Buttons card) or to its workflow's run. */
export function decisionBelongsTo(p: Pick<IPendingHumanDecision, 'ticketUri' | 'ticketId' | 'workflowRunId'>, owner: IDecisionOwner): boolean {
	if (owner.workflowRunId && p.workflowRunId === owner.workflowRunId) {
		return true;
	}
	const key = ticketKeyOf(owner.ticketUri);
	if (key && p.ticketUri && ticketKeyOf(p.ticketUri) === key) {
		return true;
	}
	return !!p.ticketId && !!owner.ticketId && p.ticketId.toLowerCase() === owner.ticketId.toLowerCase() && !p.workflowRunId;
}

/** The website's view of one waiting decision (text masked). */
export function decisionForWeb(p: IPendingHumanDecision, mask: (text: string) => string): IWebDecision {
	const where = p.ticketId ? `Ticket ${p.ticketId} - ${p.fieldLabel}` : p.workflowNodeLabel ? `Workflow node '${p.workflowNodeLabel}' - ${p.fieldLabel}` : p.fieldLabel;
	return {
		id: p.id,
		card_id: p.fieldId,
		card_label: mask(p.fieldLabel),
		waiting_text: mask(p.waitingText),
		where: mask(where),
		...(p.workflowNodeLabel ? { node_label: mask(p.workflowNodeLabel) } : {}),
		...(p.ticketId ? { ticket_id: p.ticketId } : {}),
		...(p.detailLines?.length ? { detail_lines: p.detailLines.map(mask) } : {}),
		buttons: p.buttons.map(b => ({ id: b.id, label: mask(b.label), ...(b.color ? { color: b.color } : {}) })),
		ai_may_press: p.allowAiPress === true,
		waiting_since: new Date(p.createdAt).toISOString()
	};
}

/** How an ended decision is told on another device. */
export interface IWebDecisionEnd {
	readonly id: string;
	readonly card_label: string;
	/** answered: a button was chosen; stopped: "Stop this run"; cancelled: the run ended without an answer. */
	readonly outcome: 'answered' | 'stopped' | 'cancelled';
	readonly label?: string;
	readonly by?: string;
	/** "AnyAgent Web" or "your computer". */
	readonly device?: string;
	readonly at: string;
	/** "Answered on your computer by User: 'Approve'." */
	readonly sentence: string;
}

/** The website's words for a decision that stopped waiting. */
export function decisionEndForWeb(ended: IEndedHumanDecision, mask: (text: string) => string): IWebDecisionEnd {
	const card = mask(ended.entry.fieldLabel);
	const at = new Date(ended.endedAt).toISOString();
	if (ended.decision) {
		const fromWeb = /\(AnyAgent Web\)\s*$/.test(ended.decision.by);
		const device = fromWeb ? 'AnyAgent Web' : 'your computer';
		const who = fromWeb ? ended.decision.by.replace(/\s*\(AnyAgent Web\)\s*$/, '') || 'User' : ended.decision.by || 'User';
		const label = mask(ended.decision.label);
		return { id: ended.entry.id, card_label: card, outcome: 'answered', label, by: mask(who), device, at, sentence: `Answered on ${device} by ${mask(who)}: '${label}'.` };
	}
	if (ended.stopped) {
		return { id: ended.entry.id, card_label: card, outcome: 'stopped', at, sentence: `'${card}' was not answered: the run was stopped ("Stop this run").` };
	}
	return { id: ended.entry.id, card_label: card, outcome: 'cancelled', at, sentence: `'${card}' no longer waits: the run ended or was stopped before anyone answered.` };
}

/** Why the web may not answer with this button, or undefined. Only the options the decision offers can be chosen. */
export function decisionAnswerRefusal(p: Pick<IPendingHumanDecision, 'fieldLabel' | 'buttons'>, buttonId: string): string | undefined {
	if (p.buttons.some(b => b.id === buttonId)) {
		return undefined;
	}
	return `'${buttonId}' is not one of the options of '${p.fieldLabel}' (${p.buttons.map(b => `'${b.label}'`).join(', ')}). Nothing was answered; it still waits.`;
}
