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

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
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
