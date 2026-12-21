/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IAgentAnswerReply, IAgentToolBudget } from '../../aiAgent/common/agentLoop.js';
import { accuracyCheckMessage, accuracyStepText, accuracySummary, ANSWER_ACCURACY_ROUNDS, ChangeEvidence, checkAnswerAccuracy, IAnswerAccuracyResult } from '../../aiAgent/common/answerAccuracy.js';
import { CENTRAL_CHECK_LINE_START } from './agentCentralCompletionCheck.js';

/*
 * CI-215 (ANYAG-0926): Agent Central's answer check (after the CI-205 reference check, no model call): files claimed as
 * done / committed without a commit, diff or file change of this answer's tool results, and estimates whose total does
 * not match steps x time per step. Sent back at most ANSWER_ACCURACY_ROUNDS times; then a line under the answer says
 * what is still not verified. Each check with a finding is a step row "Answer check n: ...".
 */

export interface ICentralAccuracyCheckDeps {
	readonly evidence: ChangeEvidence;
	/** A finished check: the row label, its whole text (what its Copy copies), and how long it took. */
	onRow(label: string, fullText: string, ms: number): void;
	/** Text added to the answer the user sees. */
	onToken(text: string): void;
	/** UI-187: the answer language rule added to the message. */
	readonly languageRule?: string;
}

/** The step row: "Answer check 1: 1 done claim without evidence, sent back". */
export function centralAccuracyRowLabel(n: number, result: IAnswerAccuracyResult, sentBack: boolean): string {
	return `Answer check ${n}: ${accuracySummary(result)}${sentBack ? ', sent back' : ''}`;
}

/** The line in the answer where the AI was sent back. */
export function centralAccuracyGoesOnLine(result: IAnswerAccuracyResult): string {
	return `${CENTRAL_CHECK_LINE_START} ${accuracySummary(result)}. The AI checks and corrects it.)*`;
}

/** The line under an answer whose problems are still there after the round. */
export function centralAccuracyUnverifiedLine(result: IAnswerAccuracyResult): string {
	const what = [...result.claims.map(c => `\`${c.file}\` marked done without evidence`), ...result.estimates.map(e => `an estimate that does not add up ("${e.quote.length > 80 ? `${e.quote.slice(0, 80)}...` : e.quote}")`)];
	return `${CENTRAL_CHECK_LINE_START} not verified: ${what.slice(0, 5).join('; ')}${what.length > 5 ? ` and ${what.length - 5} more` : ''})*`;
}

/** The check of Agent Central's final answers (one per answer: it counts the rounds). */
export function createCentralAccuracyCheck(deps: ICentralAccuracyCheckDeps): (text: string, budget: IAgentToolBudget | undefined) => IAgentAnswerReply | undefined {
	let checks = 0;
	let sentBack = 0;
	return (text, budget) => {
		if (!text.trim()) {
			return undefined;
		}
		const started = Date.now();
		const result = checkAnswerAccuracy(text, deps.evidence);
		if (!result) {
			return undefined;
		}
		const n = ++checks;
		const goesOn = sentBack < ANSWER_ACCURACY_ROUNDS && (budget?.stepsLeft === undefined || budget.stepsLeft >= 1) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0);
		deps.onRow(centralAccuracyRowLabel(n, result, goesOn), `Answer check ${n} (no model): ${accuracyStepText(result, deps.evidence, goesOn)}`, Date.now() - started);
		if (goesOn) {
			sentBack++;
			deps.onToken(`\n\n${centralAccuracyGoesOnLine(result)}\n\n`);
			const msg = accuracyCheckMessage(result, deps.evidence);
			return { retry: deps.languageRule ? `${msg}\n${deps.languageRule}` : msg, backToTools: true };
		}
		deps.onToken(`\n\n${centralAccuracyUnverifiedLine(result)}`);
		return undefined;
	};
}
