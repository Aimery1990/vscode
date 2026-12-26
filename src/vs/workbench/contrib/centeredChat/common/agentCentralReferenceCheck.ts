/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IReferenceAnswer, IReferenceQuery } from '../../../../platform/projectMap/common/projectReferences.js';
import { IAgentAnswerReply, IAgentToolBudget } from '../../aiAgent/common/agentLoop.js';
import { extractReferences, IRefFinding, SeenInToolResults, IReferenceCheckResult, judgeReferences, mergeReferenceAnswers, REFERENCE_CHECK_BY, REFERENCE_RECHECKS, referenceCheckMessage, referenceStepArgs, referenceStepSummary, referenceStepText, referenceQuery } from '../../aiAgent/common/referenceCheck.js';
import { CENTRAL_CHECK_LINE_START } from './agentCentralCompletionCheck.js';

/*
 * CI-205 (ANYAG-0881): Agent Central runs the same reference check as the AI Agent card (CI-201,
 * aiAgent/common/referenceCheck.ts): the file paths and code names of its final answer are looked up in the project map
 * of the folders it may use (no model call). Only when the answer names something that points into those folders: an
 * answer with no code references, or only references outside the folders, gets no check and no step row. A reference that
 * does not exist sends the AI back (where it is, the closest real match), at most REFERENCE_RECHECKS times; then the answer
 * keeps a line saying what is still not verified. Each check is a step row "Reference check n (no model): ...".
 */

/** The name of the checked text in the messages. */
export const CENTRAL_REFERENCE_SOURCE = 'your answer';

export interface ICentralReferenceCheckDeps {
	/** The look-up in the project maps of the folders (undefined: no map, e.g. no Read files permission). */
	lookUp(query: IReferenceQuery): Promise<IReferenceAnswer[] | undefined>;
	/** The folders that were checked (shown in the step's text). */
	folders(): readonly string[];
	/** Names never checked: tool names, code words of the user's messages. */
	readonly ignore: Iterable<string>;
	/** CI-214: what this run's tool results showed (a name or path there is real, never sent back). */
	readonly seen?: SeenInToolResults;
	/** A finished check: the row label, its whole text (what its Copy copies), and how long it took. */
	onRow(label: string, fullText: string, ms: number): void;
	/** Text added to the answer the user sees. */
	onToken(text: string): void;
	now?(): number;
}

/**
 * The step row of check n, short so it fits the side bar: "Reference check 1: 1 not found, sent back". The row's
 * Copy (its whole text) starts with the full summary ("(no model): 3 checked, ...").
 */
export function centralReferenceRowLabel(n: number, result: IReferenceCheckResult, sentBack: boolean): string {
	const m = result.missing.length;
	return `Reference check ${n}: ${m ? `${m} not found${sentBack ? ', sent back' : ''}` : 'all found'}`;
}

/** The first line of the row's whole text: "Reference check 1 (no model): 3 checked, 1 not found (sent back)". */
export function centralReferenceFullHead(n: number, result: IReferenceCheckResult, sentBack: boolean): string {
	return `Reference check ${n} (${REFERENCE_CHECK_BY}): ${referenceStepSummary(result, sentBack)}`;
}

function refList(missing: readonly IRefFinding[]): string {
	const names = missing.map(f => `\`${f.ref.text}\`${f.suggestion ? ` (did you mean ${f.suggestion}?)` : ''}`);
	const shown = names.slice(0, 5).join(', ');
	return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

/** The line in the answer where the AI was sent back to fix its references. */
export function centralReferenceGoesOnLine(result: IReferenceCheckResult): string {
	return `${CENTRAL_CHECK_LINE_START} ${result.missing.length === 1 ? 'this code reference was' : `${result.missing.length} code references were`} not found in the project: ${refList(result.missing)}. The AI corrects them.)*`;
}

/** The line under an answer whose references are still not found after REFERENCE_RECHECKS rounds. */
export function centralReferenceUnverifiedLine(result: IReferenceCheckResult): string {
	return `${CENTRAL_CHECK_LINE_START} not verified: ${result.missing.length === 1 ? 'this code reference was' : 'these code references were'} still not found in the project: ${refList(result.missing)})*`;
}

/** The check of Agent Central's final answers (one per answer: it counts the rounds). */
export function createCentralReferenceCheck(deps: ICentralReferenceCheckDeps): (text: string, budget: IAgentToolBudget | undefined, token: CancellationToken) => Promise<IAgentAnswerReply | undefined> {
	const now = deps.now ?? Date.now;
	const ignore = new Set(deps.ignore);
	let checks = 0;
	let sentBack = 0;
	return async (text, budget, token) => {
		if (!text.trim() || token.isCancellationRequested) {
			return undefined;
		}
		const sources = [{ name: CENTRAL_REFERENCE_SOURCE, text }];
		const refs = extractReferences(sources, { names: ignore, ...(deps.seen ? { seen: deps.seen } : {}) });
		if (refs.length === 0) {
			return undefined;
		}
		const started = now();
		let answers: IReferenceAnswer[] | undefined;
		try {
			answers = await deps.lookUp(referenceQuery(refs));
		} catch {
			answers = undefined;
		}
		if (!answers || token.isCancellationRequested) {
			return undefined;
		}
		const result = judgeReferences(refs, mergeReferenceAnswers(deps.seen ? [...answers, deps.seen.written] : answers), sources.map(s => s.name));
		if (result.checked === 0) {
			// nothing points into the folders the AI may use: no check
			return undefined;
		}
		const n = ++checks;
		const goesOn = result.missing.length > 0 && sentBack < REFERENCE_RECHECKS && (budget?.stepsLeft === undefined || budget.stepsLeft >= 1) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0);
		const label = centralReferenceRowLabel(n, result, goesOn);
		deps.onRow(label, [centralReferenceFullHead(n, result, goesOn), '', 'Checked:', referenceStepArgs(result, deps.folders()), '', 'Result:', referenceStepText(result, goesOn)].join('\n'), Math.max(0, now() - started));
		if (result.missing.length === 0) {
			return undefined;
		}
		if (goesOn) {
			sentBack++;
			deps.onToken(`\n\n${centralReferenceGoesOnLine(result)}\n\n`);
			return { retry: referenceCheckMessage(result), backToTools: true };
		}
		deps.onToken(`\n\n${centralReferenceUnverifiedLine(result)}`);
		return undefined;
	};
}
