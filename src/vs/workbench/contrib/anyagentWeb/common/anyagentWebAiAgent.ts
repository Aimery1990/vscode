/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-244 (ANYAG-1004, audit CI-237 C5): the settings an AI Agent card really has, worked out here with the same rule as
 * the card's panel and its run (cardAiAgentConfig + effectiveAiAgentConfig: a Freestyle card's structure wins, a template
 * ticket's own value wins over the template, else the defaults). AnyAgent Web only shows these words; it keeps no
 * copy of the rule or of the default permissions.
 */

import { AI_AGENT_SCOPE_LABELS, cardAiAgentConfig, effectiveAiAgentConfig, parseAiAgentTicketValue, pickAiAgentConfig } from '../../aiAgent/common/aiAgentConfig.js';
import { summarizePermissions } from '../../aiAgent/common/aiAgentToolGroups.js';
import { runInProgressPath } from '../../aiAgent/common/aiAgentRunInProgress.js';
import { parseRunLogName, runLogBase } from '../../aiAgent/common/aiAgentRunLog.js';
import { isFreestyleTicketType } from '../../customModules/common/freestyleTicket.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';

/** One AI Agent card's settings as the website shows them (rows of its read-only Settings section). */
export interface IAnyAgentWebAiAgentSettings {
	readonly goal: string;
	/** The ticked permission IDs, in the grid's order. */
	readonly tools: readonly string[];
	/** The line of the collapsed "Tools the agent may use" (summarizePermissions). */
	readonly tools_summary: string;
	readonly scope: string;
	readonly scope_label: string;
	/** null: No limit. */
	readonly max_steps: number | null;
}

/** The settings of one card: `field` is its structure / template field, `value` its ticket value (JSON text or object). */
export function aiAgentSettingsForWeb(field: unknown, value: unknown, freestyle: boolean): IAnyAgentWebAiAgentSettings {
	const c = effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(field), pickAiAgentConfig(parseAiAgentTicketValue(value)), freestyle), {});
	return {
		goal: maskSecretsInTextForWeb(c.agentGoal),
		tools: [...c.agentTools],
		tools_summary: summarizePermissions(c.agentTools),
		scope: c.agentScope,
		scope_label: AI_AGENT_SCOPE_LABELS[c.agentScope] ?? String(c.agentScope),
		max_steps: c.agentMaxSteps ?? null
	};
}

/** What a run saves for the computer only: the website reads the steps with agent.steps (UI-208); of `intent` it gets {@link openOf}. */
const RUN_DETAILS: readonly string[] = ['trace', 'intent', 'changes'];

/**
 * UI-208: a ticket for the website without the step data of its AI Agent runs (a run of some hundred steps is several
 * hundred KB; the page shows the answer and the numbers of the run). Other values stay as they are.
 */
export function withoutRunDetailsForWeb(ticket: Record<string, unknown>): Record<string, unknown> {
	const data = isRecord(ticket.self_defined_data) ? ticket.self_defined_data : {};
	const out: Record<string, unknown> = {};
	for (const [name, value] of Object.entries(data)) {
		const run = parseAiAgentTicketValue(value);
		if (!isRecord(run) || typeof run.stopReason !== 'string') {
			out[name] = value;
			continue;
		}
		const short = Object.fromEntries(Object.entries(run).filter(([k]) => !RUN_DETAILS.includes(k)));
		// the page only asks whether Continue has something to go on from, and what the run left open (its badge says so)
		const slim = { ...short, ...(run.progress ? { progress: { saved: true } } : {}), ...(isRecord(run.intent) && Array.isArray(run.intent.items) ? { intent: openOf(run.intent) } : {}) };
		out[name] = typeof value === 'string' ? JSON.stringify(slim) : slim;
	}
	return { ...ticket, self_defined_data: out };
}

/** UI-257: a card value of a run that is shown as "Not checked": the page gets what comes out of the rule, not a copy of the rule. */
export function markedNotCheckedForWeb(value: unknown): unknown {
	const run = parseAiAgentTicketValue(value);
	if (!isRecord(run) || !isRecord(run.intent)) {
		return value;
	}
	const marked = { ...run, intent: { ...run.intent, notChecked: true } };
	return typeof value === 'string' ? JSON.stringify(marked) : marked;
}

/** AI-07: of the overview of a run only the states of its items: without them the page shows "Done" for a run that left tasks open. */
function openOf(intent: Record<string, unknown>): Record<string, unknown> {
	const { ended, items, testsNotRun, notChecked } = intent;
	return {
		v: intent.v, ended: !!ended, ...(notChecked ? { notChecked: true } : {}), items: (items as unknown[]).filter(isRecord).map(({ n, state, leftOut }) => ({ n, state, ...(leftOut ? { leftOut: true } : {}) })),
		...(Array.isArray(testsNotRun) && testsNotRun.length ? { testsNotRun: testsNotRun.slice(0, 1) } : {})
	};
}

/**
 * CI-290: the card values of the ticket JSON the copy button gets, without the step data of AI Agent runs (six long runs were
 * 15 MB, and the page got no ticket at all). A pasted card must not offer to continue a run that is not in it: no progress.
 */
export function copyFieldsWithoutRunDetails(fields: Record<string, unknown>): Record<string, unknown> {
	return Object.fromEntries(Object.entries(fields).map(([name, value]) => {
		const run = parseAiAgentTicketValue(value);
		if (!isRecord(run) || typeof run.stopReason !== 'string') {
			return [name, value];
		}
		const short = Object.fromEntries(Object.entries(run).filter(([k]) => k !== 'progress' && !RUN_DETAILS.includes(k)));
		return [name, typeof value === 'string' ? JSON.stringify(short) : short];
	}));
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * UI-211: the AI Agent cards of a getTicket answer that have a run to show: a log, a saved run or an interrupted one.
 * `files`: the names in the ticket's folder of run files.
 */
export function aiAgentCardsWithRuns(result: Record<string, unknown>, files: readonly string[]): string[] {
	const schema = result.schema_definition;
	const data = isRecord(result.self_defined_data) ? result.self_defined_data : {};
	const bases = new Set(files.map(f => parseRunLogName(f)?.base));
	return (isRecord(schema) && Array.isArray(schema.fields) ? schema.fields : []).filter(isRecord).filter(f => String(f.type ?? '').toLowerCase() === 'ai_agent').flatMap(f => {
		const id = String(f.id || f.label || '');
		const run = parseAiAgentTicketValue(valueOf(data, f));
		return id && (bases.has(runLogBase(id)) || files.includes(runInProgressPath(id).pop()!) || (isRecord(run) && typeof run.stopReason === 'string' && (Number(run.steps) > 0 || Number(run.toolCalls) > 0))) ? [id] : [];
	});
}

/** The key the card's value is stored under: its title (label), else its id (the same order the page reads them). */
function valueOf(data: Record<string, unknown>, field: Record<string, unknown>): unknown {
	for (const k of [field.label, field.id]) {
		if (typeof k === 'string' && Object.prototype.hasOwnProperty.call(data, k)) {
			return data[k];
		}
	}
	return undefined;
}

/**
 * Adds `ai_agent_settings` to a getTicket answer: { <card id>: settings } for every AI Agent card of the ticket's
 * structure or template (`schema_definition.fields`).
 */
export function addAiAgentSettingsForWeb(result: Record<string, unknown>): void {
	const schema = result.schema_definition;
	const fields = isRecord(schema) && Array.isArray(schema.fields) ? schema.fields : [];
	const data = isRecord(result.self_defined_data) ? result.self_defined_data : {};
	const freestyle = isFreestyleTicketType(typeof result.ticket_type === 'string' ? result.ticket_type : undefined);
	const out: Record<string, IAnyAgentWebAiAgentSettings> = {};
	for (const f of fields) {
		if (!isRecord(f) || String(f.type ?? '').toLowerCase() !== 'ai_agent') {
			continue;
		}
		const key = typeof f.id === 'string' && f.id ? f.id : typeof f.label === 'string' ? f.label : '';
		if (key) {
			out[key] = aiAgentSettingsForWeb(f, valueOf(data, f), freestyle);
		}
	}
	result.ai_agent_settings = out;
}
