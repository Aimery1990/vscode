/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isReportableVariableName, templateVariableTokenRe } from '../../customModules/common/selfContainedInputs.js';
import { maskJsonTextForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/*
 * CI-209 (ANYAG-0894): the values an AI Agent card's goal and rules get through {variables}, e.g. {card title}: the one
 * way to give the agent a card's value (the "Cards the agent can read" ticks were removed). Used by the run
 * (ticketWorkflowRuntime.ts _runAiAgentField); other cards fill in {variables} unchanged.
 */

/** CI-209: a card value filled into an AI Agent card's goal / rules is cut after this many characters. */
export const AI_AGENT_VALUE_LIMIT = 8000;

/**
 * CI-209: a value filled into an AI Agent card's goal / rules ({card title} or another {variable}): secrets masked (the
 * same masking the old "Cards the agent can read" used), and cut after AI_AGENT_VALUE_LIMIT characters with a note.
 */
export function aiAgentValueForGoal(value: string): string {
	const masked = maskSecretsInTextForWeb(String(maskJsonTextForAi(value)));
	return masked.length > AI_AGENT_VALUE_LIMIT ? `${masked.slice(0, AI_AGENT_VALUE_LIMIT)}\n… [cut: ${masked.length - AI_AGENT_VALUE_LIMIT} more characters not shown]` : masked;
}

/**
 * CI-209: the {card title} references (titles with spaces or other languages, which findUnresolvedTemplateVariables
 * does not report) that are still in the filled-in text: those cards have no value yet. Case and white space ignored.
 */
export function unresolvedCardTitles(templates: readonly string[], rendered: readonly string[], cardTitles: readonly string[]): string[] {
	const key = (k: string) => k.trim().replace(/\s+/g, ' ').toLowerCase();
	const titles = new Map(cardTitles.filter(t => t.trim()).map(t => [key(t), t.trim()]));
	const out = new Set<string>();
	templates.forEach((template, i) => {
		const re = templateVariableTokenRe();
		let m: RegExpExecArray | null;
		while ((m = re.exec(template || '')) !== null) {
			const name = m[1].trim();
			const title = titles.get(key(name));
			if (title && !isReportableVariableName(name) && (rendered[i] ?? '').includes(m[0])) {
				out.add(title);
			}
		}
	});
	return [...out];
}
