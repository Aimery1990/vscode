/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IAgentLoopTool } from './agentLoop.js';
import { agentToolEntry, IAgentToolEntry } from './agentToolRegistry.js';

/*
 * CI-218 (ANYAG-0932): what is sent to the model with every request is kept small. "Give it what it needs, not
 * everything at once":
 * 1. Short descriptions: each tool's description is its short line (the registry's `short`, else `use`: what it does
 *    and when to use it) and its parameter descriptions are cut to their first sentence. Names, types, enums,
 *    `required` and the other schema keys stay as they are, so a call is still made correctly.
 * 2. The full guide on request: the tool's own long description (modelDescription, kept in code next to the tool as
 *    the single source) and every parameter's full text are its guide; anyagent_tool_help returns it. A short line
 *    ends with "Full guide: anyagent_tool_help." only when the guide has more than the short line.
 * 3. Only the needed groups: every tool has a group (agentToolRegistry.ts). 'core' is always sent; the others by what
 *    the request is about (Agent Central: the focus and its settings; an AI Agent card: its ticks) and the groups the
 *    model asked for (or used) earlier in the conversation. The groups not sent are named in one line of
 *    anyagent_tool_help's description; asking for one sends it from the next request on. Nothing is decided from words
 *    in the user's text (no keyword triggers).
 */

export type AgentToolGroup = 'core' | 'tickets' | 'workflow' | 'templates' | 'workspaces' | 'files' | 'components'
	// CI-310: one group per MCP server (mcpTools.ts mcpGroupOf)
	| `mcp_${string}`;

/** The groups in the order they are named, with the plain words anyagent_tool_help shows for each. */
export const AGENT_TOOL_GROUPS: readonly { readonly id: AgentToolGroup; readonly what: string }[] = [
	{ id: 'core', what: 'read tickets and workspaces, run a ticket, run logs, memory' },
	{ id: 'tickets', what: 'create, change, move, delete and link tickets; tables, attachments, Freestyle cards' },
	{ id: 'workflow', what: 'read, build, run and watch workflow canvases' },
	{ id: 'templates', what: 'list, create, change and delete ticket templates; credential names' },
	{ id: 'workspaces', what: 'create a workspace or add an existing folder' },
	{ id: 'files', what: 'read, search, write and edit files, run commands, the project map' },
	{ id: 'components', what: 'run any component (Shell, Python, HTTP, SSH, ...) directly' }
];

export const TOOL_HELP_TOOL = 'anyagent_tool_help';

/** A parameter description longer than this is cut (at a word) after its first sentence. */
export const PARAM_DESCRIPTION_MAX = 140;
/** A tool without a registry line gets its own description cut to this. */
const UNLISTED_DESCRIPTION_MAX = 300;
/** The guide has more than the short line when it is at least this much longer. */
const GUIDE_MORE_CHARS = 60;
const GUIDE_POINTER = ' Full guide: anyagent_tool_help.';

/** The first sentence of a text ("e.g." / "i.e." / "etc." / "vs." are no sentence end), at most `max` characters. */
export function firstSentence(text: string, max = PARAM_DESCRIPTION_MAX): string {
	return cutAt(text.replace(/\s+/g, ' ').trim(), max);
}

/** A parameter's short text: its first sentence without examples ("(e.g. ...)"), at most `max` characters. */
export function shortParamText(text: string, max = PARAM_DESCRIPTION_MAX): string {
	const t = text.replace(/\s+/g, ' ').trim();
	const noExamples = t.replace(/\s*\((?:e\.g\.|for example|example:)[^()]*(?:\([^()]*\)[^()]*)*\)/gi, '').trim();
	return cutAt(noExamples || t, max);
}

function cutAt(t: string, max: number): string {
	const re = /[.!?](?=\s+["'(\[A-Z0-9]|$)/g;
	let end = t.length;
	let m: RegExpExecArray | null;
	while ((m = re.exec(t))) {
		const before = t.slice(Math.max(0, m.index - 5), m.index + 1).toLowerCase();
		if (/(?:e\.g\.|i\.e\.|etc\.|vs\.|\be\.g|\bi\.e)$/.test(before)) {
			continue;
		}
		end = m.index + 1;
		break;
	}
	let out = t.slice(0, end);
	if (out.length > max) {
		const cut = out.lastIndexOf(' ', max - 1);
		out = `${out.slice(0, cut > max / 2 ? cut : max - 1).replace(/[\s,;:(]+$/, '')}…`;
	}
	return out;
}

interface ISchemaNote {
	readonly path: string;
	readonly full: string;
}

/**
 * The schema with every `description` cut to its first sentence (recursively: properties, items, anyOf / oneOf /
 * allOf, additionalProperties) and `examples` left out. `notes`: every parameter's full description (for the guide);
 * `cut`: whether any text was shortened.
 */
export function slimSchema(schema: object | undefined): { schema: object; notes: ISchemaNote[]; cut: boolean } {
	const notes: ISchemaNote[] = [];
	let cut = false;
	const walk = (node: unknown, path: string): unknown => {
		if (Array.isArray(node)) {
			return node.map((n, i) => walk(n, `${path}[${i}]`));
		}
		if (!node || typeof node !== 'object') {
			return node;
		}
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
			if (k === 'description' && typeof v === 'string') {
				const short = shortParamText(v);
				if (path) {
					notes.push({ path, full: v });
				}
				if (short !== v.replace(/\s+/g, ' ').trim()) {
					cut = true;
				}
				out[k] = short;
			} else if (k === 'examples') {
				cut = true;
			} else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
				out[k] = Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([name, def]) => [name, walk(def, path ? `${path}.${name}` : name)]));
			} else if (k === 'items') {
				out[k] = walk(v, `${path}[]`);
			} else if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
				out[k] = v.map(n => walk(n, path));
			} else if (k === 'additionalProperties' && v && typeof v === 'object') {
				out[k] = walk(v, `${path}.*`);
			} else {
				out[k] = v;
			}
		}
		return out;
	};
	return { schema: walk(schema ?? { type: 'object', properties: {} }, '') as object, notes, cut };
}

/** The short line of a tool: its registry line (`short`, else `use`), else the start of its own description. */
export function shortLineOf(id: string, description: string, entry: IAgentToolEntry | undefined = agentToolEntry(id)): string {
	if (entry) {
		return entry.short ?? entry.use;
	}
	const t = description.replace(/\s+/g, ' ').trim();
	if (t.length <= UNLISTED_DESCRIPTION_MAX) {
		return t;
	}
	const two = firstSentence(t, UNLISTED_DESCRIPTION_MAX);
	const rest = firstSentence(t.slice(two.replace(/…$/, '').length).trim(), UNLISTED_DESCRIPTION_MAX - two.length - 1);
	return two.endsWith('…') || !rest ? two : `${two} ${rest}`.slice(0, UNLISTED_DESCRIPTION_MAX);
}

/** A tool's full guide: what it is for, its own long description and every parameter's full text. */
export function buildToolGuide(id: string, description: string, notes: readonly ISchemaNote[], entry: IAgentToolEntry | undefined = agentToolEntry(id)): string {
	const lines = [`# ${id}`];
	const desc = description.trim();
	if (entry?.use && !desc.includes(entry.use.slice(0, 60))) {
		lines.push(entry.use);
	}
	if (desc) {
		lines.push(desc);
	}
	if (notes.length) {
		lines.push('Parameters:', ...notes.map(n => `- ${n.path}: ${n.full.replace(/\s+/g, ' ').trim()}`));
	}
	return lines.join('\n');
}

export interface ISlimToolSource {
	readonly id: string;
	readonly modelDescription?: string;
	readonly userDescription?: string;
	readonly displayName?: string;
	readonly inputSchema?: object;
}

/**
 * CI-218: the tool as the model gets it: the short line (with "Full guide: anyagent_tool_help." when the guide has
 * more), the slim schema, its group and its full guide (kept on the tool, never sent unless asked for).
 */
export function slimAgentTool(tool: ISlimToolSource): IAgentLoopTool {
	const entry = agentToolEntry(tool.id);
	const full = tool.modelDescription || tool.userDescription || tool.displayName || tool.id;
	const slim = slimSchema(tool.inputSchema);
	const short = shortLineOf(tool.id, full, entry);
	const guide = buildToolGuide(tool.id, full, slim.notes, entry);
	const more = slim.cut || full.replace(/\s+/g, ' ').trim().length > short.length + GUIDE_MORE_CHARS;
	return {
		name: tool.id,
		description: more ? `${short}${GUIDE_POINTER}` : short,
		inputSchema: slim.schema,
		...(entry ? { group: entry.group } : {}),
		...(more ? { guide } : {})
	};
}

/** The groups `tools` can have: AGENT_TOOL_GROUPS, then those the tools bring with them (CI-310: one per MCP server). */
function knownGroups(tools: readonly IAgentLoopTool[]): readonly { readonly id: AgentToolGroup; readonly what: string }[] {
	const own = new Map(tools.filter(t => t.group && t.groupWhat).map(t => [t.group as AgentToolGroup, t.groupWhat!]));
	return own.size ? [...AGENT_TOOL_GROUPS, ...[...own].map(([id, what]) => ({ id, what }))] : AGENT_TOOL_GROUPS;
}

/** The groups of `tools` that are not in `sent` (in AGENT_TOOL_GROUPS order). */
export function groupsNotSent(tools: readonly IAgentLoopTool[], sent: ReadonlySet<string>): AgentToolGroup[] {
	const have = new Set(tools.map(t => t.group).filter((g): g is string => !!g));
	return knownGroups(tools).filter(g => have.has(g.id) && !sent.has(g.id)).map(g => g.id);
}

/** CI-218: the help tool; `notSent`: the groups it names as "more tools you can ask for"; `pool`: every tool (what is in a group of its own). */
export function toolHelpTool(notSent: readonly AgentToolGroup[], pool: readonly IAgentLoopTool[] = []): IAgentLoopTool {
	const groups = knownGroups(pool);
	const more = notSent.length
		? ` More tools, not sent now (ask with groups; they are then sent for the rest of this chat): ${notSent.map(id => `${id} (${groups.find(g => g.id === id)?.what ?? 'more tools'})`).join('; ')}.`
		: '';
	return {
		name: TOOL_HELP_TOOL,
		description: `Get the full guide of tools whose description ends with "Full guide" (names), before a call you are not sure how to make or after an error.${more}`,
		inputSchema: {
			type: 'object',
			properties: {
				names: { type: 'array', items: { type: 'string' }, description: 'Tool names whose full guide you want.' },
				...(notSent.length ? { groups: { type: 'array', items: { type: 'string', enum: [...notSent] }, description: 'Tool groups to add from the next step on.' } } : {})
			}
		}
	};
}

/**
 * CI-218: what anyagent_tool_help returns (JSON text) and the groups it adds: the guide of every named tool (a tool of
 * a group not sent yet also adds that group, so it can be called next), and the asked-for groups with their tools.
 */
export function runToolHelp(args: Record<string, unknown>, pool: readonly IAgentLoopTool[], sent: ReadonlySet<string>): { text: string; isError: boolean; add: AgentToolGroup[] } {
	const list = (v: unknown): string[] => Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : typeof v === 'string' && v.trim() ? v.split(/[,\s]+/).filter(Boolean) : [];
	const names = list(args.names);
	const asked = list(args.groups);
	if (!names.length && !asked.length) {
		return { text: JSON.stringify({ success: false, error: 'Give names (tool names) or groups (tool groups) to look up.', groups_not_sent: groupsNotSent(pool, sent) }), isError: true, add: [] };
	}
	const add = new Set<AgentToolGroup>();
	const guides: { name: string; guide: string }[] = [];
	const unknown: string[] = [];
	for (const n of names) {
		const t = pool.find(x => x.name === n) ?? pool.find(x => x.name.toLowerCase() === n.toLowerCase());
		if (!t) {
			unknown.push(n);
			continue;
		}
		guides.push({ name: t.name, guide: t.guide ?? `# ${t.name}\n${t.description}\n(No longer guide: the description and the parameters say everything.)` });
		if (t.group && !sent.has(t.group)) {
			add.add(t.group as AgentToolGroup);
		}
	}
	const unknownGroups: string[] = [];
	const already: string[] = [];
	for (const g of asked) {
		const id = knownGroups(pool).find(x => x.id === g.toLowerCase())?.id;
		if (!id || !pool.some(t => t.group === id)) {
			unknownGroups.push(g);
		} else if (sent.has(id)) {
			already.push(id);
		} else {
			add.add(id);
		}
	}
	const added = [...add];
	const result = {
		success: (unknown.length === 0 && unknownGroups.length === 0) || guides.length > 0 || added.length > 0,
		...(guides.length ? { guides } : {}),
		...(added.length ? { groups_added: added, tools_added: pool.filter(t => t.group && add.has(t.group as AgentToolGroup)).map(t => t.name), note: 'These tools are sent from your next step on, for the rest of this chat.' } : {}),
		...(already.length ? { already_sent: already } : {}),
		...(unknown.length ? { unknown_tools: unknown, known_tools: pool.map(t => t.name) } : {}),
		...(unknownGroups.length ? { unknown_groups: unknownGroups, groups_you_can_ask_for: groupsNotSent(pool, sent) } : {})
	};
	return { text: JSON.stringify(result, null, 1), isError: !result.success, add: added };
}

/** CI-218: a tool result that reports a failure (an error, or JSON with success: false near its start). */
export function failedResult(outcome: { readonly text: string; readonly isError?: boolean }): boolean {
	return !!outcome.isError || /^\s*\{[\s\S]{0,200}?"success"\s*:\s*false/.test(outcome.text);
}

/** CI-218: the full guide added (once per tool and run) after the first failed call of that tool. */
export function guideAfterFailure(guide: string): string {
	return `The call failed, so here is this tool's full guide (once):\n${guide}`;
}

/**
 * CI-218: the failed result with the guide added. A JSON object result stays valid JSON (the guide goes into its
 * `tool_guide` field, so code and tests that parse tool results keep working); any other text gets it appended.
 */
export function withGuideAfterFailure(text: string, guide: string): string {
	const trimmed = text.trim();
	if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
		try {
			const parsed = JSON.parse(trimmed);
			if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
				return JSON.stringify({ ...parsed, tool_guide: guideAfterFailure(guide) }, null, 2);
			}
		} catch { /* not JSON: append below */ }
	}
	return `${text}\n\n${guideAfterFailure(guide)}`;
}

/** CI-218: the state Agent Central decides its groups from (explicit state only: focus, settings, earlier tool use). */
export interface ICentralToolFocus {
	/** The view of the ticket open in the current tab (undefined: no ticket tab, e.g. the workspace root). */
	readonly view?: 'workflow' | 'details' | 'board';
	/** A ticket is the conversation's focus (a tab or the ticket context of the chat). */
	readonly ticket: boolean;
	/** Agent Central's settings let it read files (Files and Commands is not Off). */
	readonly files: boolean;
	/** Groups asked for or used earlier in this conversation. */
	readonly earlier?: readonly string[];
}

/**
 * CI-218: the groups Agent Central sends: core and tickets always; workflow and templates when a workflow canvas is
 * open or no ticket is the focus (the whole workspace); files when its settings allow reading files; and the groups
 * asked for or used earlier in the conversation.
 */
export function centralToolGroups(f: ICentralToolFocus): AgentToolGroup[] {
	const out = new Set<AgentToolGroup>(['core', 'tickets']);
	if (f.view === 'workflow' || !f.ticket) {
		out.add('workflow');
		out.add('templates');
	}
	if (f.files) {
		out.add('files');
	}
	for (const g of f.earlier ?? []) {
		const id = AGENT_TOOL_GROUPS.find(x => x.id === g)?.id;
		if (id) {
			out.add(id);
		}
	}
	return AGENT_TOOL_GROUPS.filter(g => out.has(g.id)).map(g => g.id);
}

/** CI-218: an AI Agent card sends the groups of its ticked tools (and core); the others can be asked for. */
export function cardToolGroups(ticked: readonly IAgentLoopTool[], tickedNames: ReadonlySet<string>): AgentToolGroup[] {
	const out = new Set<AgentToolGroup>(['core']);
	for (const t of ticked) {
		if (t.group && tickedNames.has(t.name)) {
			out.add(t.group as AgentToolGroup);
		}
	}
	return AGENT_TOOL_GROUPS.filter(g => out.has(g.id)).map(g => g.id);
}

/** CI-218: the groups of the tools a conversation used (they are sent again in its next answers). */
export function groupsOfTools(names: readonly string[]): AgentToolGroup[] {
	const out = new Set<AgentToolGroup>();
	for (const n of names) {
		const g = agentToolEntry(n)?.group;
		if (g && g !== 'core') {
			out.add(g);
		}
	}
	return AGENT_TOOL_GROUPS.filter(g => out.has(g.id)).map(g => g.id);
}
