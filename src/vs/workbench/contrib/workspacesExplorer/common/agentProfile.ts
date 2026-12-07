/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-100: the profile fields of an agent's page (AI Model, Agent Role, System Prompt) as they are stored in the
 * agent's ticket files. One code path writes them, for the AI tool (anyagent_update_ticket) and for the hand editors
 * of the page:
 *
 *   ticket.md       - **AI Model**: gemini-2.5-flash
 *                   - **AI Provider**: gemini            (set together with the model: it follows from the model)
 *                   - **Agent Role**: Release reviewer
 *   instruction.md  - **System Prompt**: You review releases.
 *                     1. Read the change list
 *                     2. Report risks
 *
 * The System Prompt keeps one line per line of its value (one numbered item per line), like the Ticket Prompt.
 */

import { readTicketBlockValue, replaceTicketBlockValue, replaceTicketReadmeDescription } from './ticketDescription.js';
import { readTopLevelMetadata } from './workspaceLifecycle.js';

export const AGENT_MODEL_FIELD_KEY = 'AI Model';
export const AGENT_PROVIDER_FIELD_KEY = 'AI Provider';
export const AGENT_ROLE_FIELD_KEY = 'Agent Role';
export const AGENT_SYSTEM_PROMPT_KEY = 'System Prompt';

export type AgentProfileField = typeof AGENT_MODEL_FIELD_KEY | typeof AGENT_ROLE_FIELD_KEY | typeof AGENT_SYSTEM_PROMPT_KEY;

/** Longest Agent Role accepted (it is a one-line label of the agent; the long text is Role & Purpose). */
export const AGENT_ROLE_MAX_LENGTH = 200;

const PATHS: ReadonlyArray<[RegExp, AgentProfileField]> = [
	[/^\/?(attributes\/)?(ai[\s_-]*)?model([\s_-]*name)?$/i, AGENT_MODEL_FIELD_KEY],
	[/^\/?(attributes\/)?(agent[\s_-]*)?role$/i, AGENT_ROLE_FIELD_KEY],
	[/^\/?(instructions\/)?system[\s_-]*prompt$/i, AGENT_SYSTEM_PROMPT_KEY],
];

/** The agent profile field an update path names (`/Attributes/AI Model`, `/Agent Role`, `/Instructions/System Prompt` ...), or undefined. */
export function agentProfileFieldOfPath(rawPath: string): AgentProfileField | undefined {
	const p = (rawPath || '').trim().replace(/\/+$/, '');
	return PATHS.find(([re]) => re.test(p))?.[1];
}

/** A model the AI Model picker offers: a model of a configured credential (or the Default Model). */
export interface IAgentModelChoice {
	readonly modelId: string;
	readonly providerId: string;
	readonly credentialId?: string;
	/** Where the model comes from, shown next to it (e.g. `My Gemini key (gemini)`). */
	readonly source?: string;
}

/** The provider a model id belongs to by its name, or undefined when the name does not tell. */
export function inferProviderIdOfModel(modelId: string): string | undefined {
	const id = modelId.trim().toLowerCase();
	const slash = id.indexOf('/');
	if (slash > 0) {
		return id.slice(0, slash);
	}
	if (/^(gpt|o[1-9](-|$)|chatgpt)/.test(id)) {
		return 'openai';
	}
	if (id.startsWith('claude')) {
		return 'anthropic';
	}
	if (id.startsWith('gemini') || id.startsWith('gemma')) {
		return 'gemini';
	}
	if (id.startsWith('deepseek')) {
		return 'deepseek';
	}
	if (/^(qwen|qwq|kimi|glm|moonshot)/.test(id)) {
		return 'aliyun';
	}
	return undefined;
}

export interface IAgentModelPick {
	readonly modelId: string;
	readonly providerId: string;
	readonly credentialId?: string;
}

/**
 * Checks an AI Model value: one line, not empty, a chat model (a speech / image / embedding model cannot run an
 * agent). A model of `choices` takes its provider (and credential) from there; another model id (typed by hand or
 * written by the AI) gets the provider its name tells, else `currentProviderId`. Returns the pick, or an error text.
 */
export function checkAgentModel(value: unknown, choices: readonly IAgentModelChoice[], currentProviderId: string | undefined, isNonChatModelId: (id: string) => boolean): IAgentModelPick | string {
	const modelId = String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
	if (!modelId || /^none$/i.test(modelId)) {
		return 'AI Model cannot be empty: pick a model.';
	}
	if (isNonChatModelId(modelId)) {
		return `'${modelId}' is not a chat model (speech, image and embedding models cannot run an agent).`;
	}
	const choice = choices.find(c => c.modelId === modelId) ?? choices.find(c => c.modelId.toLowerCase() === modelId.toLowerCase());
	if (choice) {
		return { modelId: choice.modelId, providerId: choice.providerId, credentialId: choice.credentialId };
	}
	const providerId = inferProviderIdOfModel(modelId) || currentProviderId;
	if (!providerId) {
		return `The provider of '${modelId}' is unknown: pick a model of a configured provider.`;
	}
	return { modelId, providerId };
}

/** Checks an Agent Role value (one line, not empty, at most {@link AGENT_ROLE_MAX_LENGTH} characters): the role or an error text. */
export function checkAgentRole(value: unknown): { role: string } | string {
	const role = String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
	if (!role) {
		return 'Agent Role cannot be empty.';
	}
	if (role.length > AGENT_ROLE_MAX_LENGTH) {
		return `Agent Role is too long (${role.length} characters, at most ${AGENT_ROLE_MAX_LENGTH}). Put longer text into Role & Purpose.`;
	}
	return { role };
}

/** The System Prompt text with real line breaks (`\r\n` and trailing spaces removed). */
export function normalizeSystemPrompt(value: unknown): string {
	return String(value ?? '').replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/\s+$/, '')).join('\n').trim();
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Writes a top-level `- **key**: value` line of an agent's ticket.md: replaces the line, or adds it after the line of
 * the first `anchors` key found (else after `- **Priority**:` / `- **Status**:`, else at the end).
 */
export function setAgentProfileLine(ticketMd: string, key: string, value: string, anchors: readonly string[] = []): string {
	const eol = ticketMd.includes('\r\n') ? '\r\n' : '\n';
	const lines = ticketMd.split(/\r?\n/);
	const newLine = `- **${key}**: ${value.replace(/[\r\n]+/g, ' ').trim()}`;
	const re = (k: string) => new RegExp(`^-\\s*\\*\\*${escapeRegExp(k)}\\*\\*:`, 'i');
	const existing = lines.findIndex(l => re(key).test(l));
	if (existing !== -1) {
		lines[existing] = newLine;
		return lines.join(eol);
	}
	for (const anchorKey of [...anchors, 'Priority', 'Status']) {
		const anchor = lines.findIndex(l => re(anchorKey).test(l));
		if (anchor !== -1) {
			lines.splice(anchor + 1, 0, newLine);
			return lines.join(eol);
		}
	}
	while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
		lines.pop();
	}
	lines.push(newLine, '');
	return lines.join(eol);
}

/**
 * Writes the System Prompt of an agent's instruction.md (one file line per line of the value): replaces the block, or
 * adds it after the Ticket Prompt block (else before `- **Ego MDs Paths**:` / `---`, else at the end of the file).
 */
export function setAgentSystemPrompt(instructionMd: string, value: string): string {
	const text = normalizeSystemPrompt(value);
	const replaced = replaceTicketBlockValue(instructionMd, AGENT_SYSTEM_PROMPT_KEY, text);
	if (replaced.found) {
		return replaced.content;
	}
	const eol = instructionMd.includes('\r\n') ? '\r\n' : '\n';
	const lines = instructionMd.split(/\r?\n/);
	const block = [`- **${AGENT_SYSTEM_PROMPT_KEY}**: ${text.split('\n')[0]}`, ...text.split('\n').slice(1)];
	const isKeyLine = (l: string) => /^\s*-\s*\*\*[^*]+\*\*:/.test(l);
	const isBreak = (l: string) => /^#{1,6}\s/.test(l) || l.startsWith('---');
	let at = lines.findIndex(l => /^\s*-\s*\*\*Ticket Prompt\*\*:/i.test(l));
	if (at !== -1) {
		at++;
		while (at < lines.length && !isKeyLine(lines[at]) && !isBreak(lines[at]) && lines[at].trim() !== '') {
			at++;
		}
	} else {
		at = lines.findIndex(l => /^\s*-\s*\*\*Ego MDs Paths\*\*:/i.test(l) || l.startsWith('---'));
	}
	if (at === -1) {
		while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
			lines.pop();
		}
		lines.push(...block, '');
	} else {
		lines.splice(at, 0, ...block);
	}
	return lines.join(eol);
}

/** The profile values an agent's files hold (undefined: not stored there). */
export interface IAgentProfileFileValues {
	readonly model?: string;
	readonly providerId?: string;
	readonly role?: string;
	readonly systemPrompt?: string;
}

const usable = (v: string | undefined) => v && !/^none$/i.test(v.trim()) ? v.trim() : undefined;

export function readAgentProfileFiles(ticketMd: string, instructionMd: string): IAgentProfileFileValues {
	return {
		model: usable(readTopLevelMetadata(ticketMd, AGENT_MODEL_FIELD_KEY)),
		providerId: usable(readTopLevelMetadata(ticketMd, AGENT_PROVIDER_FIELD_KEY)),
		role: usable(readTopLevelMetadata(ticketMd, AGENT_ROLE_FIELD_KEY)),
		systemPrompt: usable(readTicketBlockValue(instructionMd, AGENT_SYSTEM_PROMPT_KEY)),
	};
}

export interface IAgentProfileUpdateInput {
	readonly ticketMd: string;
	readonly instructionMd: string;
	readonly field: AgentProfileField;
	readonly value: unknown;
	readonly choices: readonly IAgentModelChoice[];
	readonly isNonChatModelId: (id: string) => boolean;
}

export interface IAgentProfileUpdateResult {
	readonly ticketMd: string;
	readonly instructionMd: string;
	/** What the agent registry (Agents view) gets, so a run uses the same values. */
	readonly registry: { model?: IAgentModelPick; role?: string; systemPrompt?: string };
}

/** Thrown when a value is not valid: nothing is written. */
export class AgentProfileValidationError extends Error { }

/**
 * Applies one agent profile field to the agent's ticket files (the same for the AI tool and the hand editors).
 * Throws {@link AgentProfileValidationError} for an invalid value.
 */
export function applyAgentProfileUpdate(i: IAgentProfileUpdateInput): IAgentProfileUpdateResult {
	if (i.field === AGENT_MODEL_FIELD_KEY) {
		const pick = checkAgentModel(i.value, i.choices, usable(readTopLevelMetadata(i.ticketMd, AGENT_PROVIDER_FIELD_KEY)), i.isNonChatModelId);
		if (typeof pick === 'string') {
			throw new AgentProfileValidationError(pick);
		}
		let ticketMd = setAgentProfileLine(i.ticketMd, AGENT_MODEL_FIELD_KEY, pick.modelId, ['Current AI Agent']);
		ticketMd = setAgentProfileLine(ticketMd, AGENT_PROVIDER_FIELD_KEY, pick.providerId, [AGENT_MODEL_FIELD_KEY]);
		return { ticketMd, instructionMd: i.instructionMd, registry: { model: pick } };
	}
	if (i.field === AGENT_ROLE_FIELD_KEY) {
		const r = checkAgentRole(i.value);
		if (typeof r === 'string') {
			throw new AgentProfileValidationError(r);
		}
		return { ticketMd: setAgentProfileLine(i.ticketMd, AGENT_ROLE_FIELD_KEY, r.role, [AGENT_PROVIDER_FIELD_KEY, AGENT_MODEL_FIELD_KEY, 'Current AI Agent']), instructionMd: i.instructionMd, registry: { role: r.role } };
	}
	const prompt = normalizeSystemPrompt(i.value);
	return { ticketMd: i.ticketMd, instructionMd: setAgentSystemPrompt(i.instructionMd, prompt), registry: { systemPrompt: prompt } };
}

/**
 * UI-101: what an edit of the registered agent (the Agents view's edit dialog, `IAgentsManagerService.updateAgent`)
 * changes in the agent's files. Only the given fields are written; every other line (Status, Priority, relations,
 * Ticket Path, custom values, ...) is kept.
 */
export interface IAgentRegistryEdit {
	/** README.md `- **Title**:`. */
	readonly title?: string;
	/** The dialog's "Role & Description": README.md `- **Description**:`, and ticket.md `- **Agent Role**:` when that line exists (and the value is one valid role line). */
	readonly role?: string;
	/** instruction.md System Prompt block. */
	readonly systemPrompt?: string;
	/** ticket.md `- **AI Model**:` + `- **AI Provider**:`. */
	readonly model?: { readonly modelId: string; readonly providerId: string };
}

export interface IAgentTicketFiles {
	readonly ticketMd: string;
	readonly instructionMd: string;
	readonly readmeMd: string;
}

/** UI-101: applies an {@link IAgentRegistryEdit} to an agent's files with the line setters (nothing else changes). */
export function applyAgentRegistryEdit(files: IAgentTicketFiles, edit: IAgentRegistryEdit): IAgentTicketFiles {
	let { ticketMd, instructionMd, readmeMd } = files;
	const title = edit.title?.replace(/[\r\n]+/g, ' ').trim();
	if (title) {
		readmeMd = setAgentProfileLine(readmeMd, 'Title', title, ['Ticket Type']);
	}
	if (edit.role !== undefined) {
		const described = replaceTicketReadmeDescription(readmeMd, edit.role);
		readmeMd = described.found ? described.content : setAgentProfileLine(readmeMd, 'Description', edit.role, ['Title', 'Ticket Type']);
		if (readTopLevelMetadata(ticketMd, AGENT_ROLE_FIELD_KEY) !== undefined) {
			const r = checkAgentRole(edit.role);
			if (typeof r !== 'string') {
				ticketMd = setAgentProfileLine(ticketMd, AGENT_ROLE_FIELD_KEY, r.role);
			}
		}
	}
	if (edit.systemPrompt !== undefined) {
		instructionMd = setAgentSystemPrompt(instructionMd, edit.systemPrompt);
	}
	if (edit.model?.modelId) {
		ticketMd = setAgentProfileLine(ticketMd, AGENT_MODEL_FIELD_KEY, edit.model.modelId, ['Current AI Agent']);
		if (edit.model.providerId) {
			ticketMd = setAgentProfileLine(ticketMd, AGENT_PROVIDER_FIELD_KEY, edit.model.providerId, [AGENT_MODEL_FIELD_KEY]);
		}
	}
	return { ticketMd, instructionMd, readmeMd };
}

/**
 * UI-101: the {@link IAgentRegistryEdit} between two versions of a registered agent: only the fields that changed
 * (a status-only update writes nothing).
 */
export function agentRegistryEditOf(before: IAgentRegistryFields, after: IAgentRegistryFields): IAgentRegistryEdit {
	const titleOf = (a: IAgentRegistryFields) => (a.title || a.name || '').trim();
	const same = (x: string | undefined, y: string | undefined) => (x ?? '').trim() === (y ?? '').trim();
	const modelChanged = !!after.model?.modelId && (after.model.modelId !== before.model?.modelId || after.model.providerId !== before.model?.providerId);
	return {
		...(titleOf(after) && titleOf(after) !== titleOf(before) ? { title: titleOf(after) } : {}),
		...(after.role !== undefined && !same(after.role, before.role) ? { role: after.role } : {}),
		...(after.systemPrompt !== undefined && !same(after.systemPrompt, before.systemPrompt) ? { systemPrompt: after.systemPrompt } : {}),
		...(modelChanged && after.model ? { model: { modelId: after.model.modelId, providerId: after.model.providerId } } : {}),
	};
}

/** The fields of a registered agent (`IAgentItem`) that {@link agentRegistryEditOf} compares. */
export interface IAgentRegistryFields {
	readonly name?: string;
	readonly title?: string;
	readonly role?: string;
	readonly systemPrompt?: string;
	readonly model?: { readonly modelId: string; readonly providerId: string };
}

export function isEmptyAgentRegistryEdit(edit: IAgentRegistryEdit): boolean {
	return edit.title === undefined && edit.role === undefined && edit.systemPrompt === undefined && edit.model === undefined;
}
