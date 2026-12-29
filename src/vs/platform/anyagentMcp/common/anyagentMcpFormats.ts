/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { parse as parseJsonc } from '../../../base/common/jsonc.js';
import { localize } from '../../../nls.js';
import { IMcpServerVariable, McpServerVariableType } from '../../mcp/common/mcpPlatformTypes.js';
import { destinationId } from './anyagentMcpSecrets.js';
import { IMcpServerSpec } from './anyagentMcpTypes.js';

type JsonObject = Record<string, unknown>;

export interface IMcpReadResult {
	readonly servers: readonly IMcpServerSpec[];
	/** Plain sentences about entries that cannot be used. */
	readonly problems: readonly string[];
}

export function isObject(value: unknown): value is JsonObject {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function own(value: JsonObject, key: string): unknown {
	return Object.prototype.hasOwnProperty.call(value, key) ? value[key] : undefined;
}

/** A name becomes a key in a settings file, so names with a special meaning there are refused. */
export function isUsableName(name: string): boolean {
	return !!name.trim() && name.length <= 100 && !/[\x00-\x1f\x7f]/.test(name) && !['__proto__', 'constructor', 'prototype'].includes(name);
}

/** Claude writes `${NAME}`; the bundled client writes `${env:NAME}`. Everything else stays as it is. */
export function toClientVariables(text: string): string {
	return text.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (all, name: string) => KNOWN_VARIABLES.has(name) ? all : `\${env:${name}}`);
}

const KNOWN_VARIABLES = new Set(['workspaceFolder', 'userHome', 'workspaceFolderBasename', 'pathSeparator', 'cwd']);

/** The way back, for `.mcp.json`, which other programs read as well. */
export function toClaudeVariables(text: string): string {
	return text.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, '${$1}');
}

/** References the user did not ask for: they would run a command of the app, or read values it cannot know. */
function findUnusableVariable(texts: readonly string[], inputs: ReadonlySet<string>): string | undefined {
	for (const text of texts) {
		for (const [all, body] of text.matchAll(/\$\{([^}]*)\}/g)) {
			const input = /^input:(.+)$/.exec(body);
			if (input ? !inputs.has(input[1]) : !(/^env:[A-Za-z_][A-Za-z0-9_]*$/.test(body) || KNOWN_VARIABLES.has(body))) {
				return all;
			}
		}
	}
	return undefined;
}

function stringRecord(value: unknown): Record<string, string> | undefined {
	if (!isObject(value)) {
		return undefined;
	}
	return Object.fromEntries(Object.entries(value)
		.filter(([key, v]) => key !== '__proto__' && (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'))
		.map(([key, v]) => [key, toClientVariables(String(v))]));
}

function mapRecord(value: Readonly<Record<string, string>> | undefined, map: (text: string) => string): Record<string, string> | undefined {
	return value && Object.fromEntries(Object.entries(value).map(([k, v]) => [k, map(v)]));
}

/** Reads one server entry in the format of Claude, Codex, Cursor or VS Code. Returns a plain sentence when it cannot. */
export function readServerEntry(name: string, entry: unknown, inputs: readonly IMcpServerVariable[] = []): IMcpServerSpec | string {
	if (!isUsableName(name)) {
		return localize('anyagentMcp.badName', "\"{0}\" cannot be used as a server name.", name.slice(0, 100));
	}
	if (!isObject(entry)) {
		return localize('anyagentMcp.notAnEntry', "The entry \"{0}\" is not a server definition.", name);
	}
	const type = own(entry, 'type') ?? own(entry, 'transport');
	const url = own(entry, 'url') ?? own(entry, 'serverUrl') ?? own(entry, 'httpUrl');
	const command = own(entry, 'command');
	const cwd = own(entry, 'cwd');
	const oauth = own(entry, 'oauth');
	const clientId = isObject(oauth) ? own(oauth, 'clientId') : undefined;
	const isRemote = typeof url === 'string' && !!url && typeof command !== 'string';

	if (type === 'ws' || type === 'websocket') {
		return localize('anyagentMcp.noWebSocket', "\"{0}\" uses WebSocket, which is not supported. Use a server with an http or https address, or a local command.", name);
	}

	let spec: IMcpServerSpec;
	if (isRemote) {
		const problem = checkUrl(url);
		if (problem) {
			return problem;
		}
		const headers = {
			...stringRecord(own(entry, 'headers') ?? own(entry, 'http_headers')),
			...mapRecord(stringRecord(own(entry, 'env_http_headers')), variable => `\${env:${variable}}`),
		};
		const bearer = own(entry, 'bearer_token_env_var');
		if (typeof bearer === 'string' && bearer) {
			headers['Authorization'] = `Bearer \${env:${bearer}}`;
		}
		spec = { name, transport: 'http', url: toClientVariables(url), headers, ...(typeof clientId === 'string' && clientId ? { clientId } : {}) };
	} else if (typeof command === 'string' && command.trim()) {
		const args = own(entry, 'args');
		spec = {
			name,
			transport: 'stdio',
			command: toClientVariables(command),
			args: Array.isArray(args) ? args.map(a => toClientVariables(String(a))) : [],
			env: stringRecord(own(entry, 'env')) ?? {},
			...(typeof cwd === 'string' && cwd ? { cwd: toClientVariables(cwd) } : {}),
		};
	} else {
		return localize('anyagentMcp.noCommandOrUrl', "\"{0}\" has neither a web address (url) nor a command, so it cannot be added.", name);
	}
	return withOwnInputs(spec, inputs);
}

/** Inputs of a pasted text get names of their own, so one server can never read a value that was saved for another. */
function withOwnInputs(spec: IMcpServerSpec, inputs: readonly IMcpServerVariable[]): IMcpServerSpec | string {
	const texts = [spec.command, spec.url, spec.cwd, ...spec.args ?? [], ...Object.values(spec.env ?? {}), ...Object.values(spec.headers ?? {})].filter((t): t is string => !!t);
	const unusable = findUnusableVariable(texts, new Set(inputs.map(i => i.id)));
	if (unusable) {
		return localize('anyagentMcp.badVariable', "\"{0}\" uses {1}, which is not supported. Use a plain value or ${env:NAME} for an environment variable.", spec.name, unusable);
	}
	const usedInputs = inputs.filter(i => texts.some(t => t.includes(`\${input:${i.id}}`)));
	if (!usedInputs.length) {
		return spec;
	}
	const newId = (id: string) => `mcp-${spec.name}-ask-${id}-${destinationId(spec)}`.toLowerCase().replace(/[^a-z0-9]+/g, '-');
	const map = (text: string) => usedInputs.reduce((t, i) => t.split(`\${input:${i.id}}`).join(`\${input:${newId(i.id)}}`), text);
	return {
		...spec,
		command: spec.command && map(spec.command),
		url: spec.url && map(spec.url),
		cwd: spec.cwd && map(spec.cwd),
		args: spec.args?.map(map),
		env: mapRecord(spec.env, map),
		headers: mapRecord(spec.headers, map),
		inputs: usedInputs.map(i => ({ ...i, id: newId(i.id) })),
	};
}

export function checkUrl(url: string): string | undefined {
	let parsed: URL;
	try {
		parsed = new URL(url.replace(/\$\{[^}]*\}/g, 'x'));
	} catch {
		return localize('anyagentMcp.badUrl', "The web address is not complete. It must start with https:// (or http://).");
	}
	if (parsed.protocol === 'ws:' || parsed.protocol === 'wss:') {
		return localize('anyagentMcp.noWebSocketUrl', "WebSocket addresses are not supported. Use a server with an http or https address.");
	}
	if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
		return localize('anyagentMcp.badProtocol', "The web address must start with https:// (or http://).");
	}
	if (parsed.username || parsed.password) {
		return localize('anyagentMcp.urlPassword', "The web address contains a user name or password. Send it as a header instead, so it can be kept in secure storage.");
	}
	return undefined;
}

function readInputs(value: unknown): IMcpServerVariable[] {
	return (Array.isArray(value) ? value : []).filter(isObject).flatMap(i => {
		const id = own(i, 'id');
		const description = own(i, 'description');
		// Always hidden while typing and always kept in secure storage: the text may not say that it is a key.
		return typeof id === 'string' && id ? [{ id, type: McpServerVariableType.PROMPT, description: typeof description === 'string' ? description : id, password: true }] : [];
	});
}

function readServerMap(map: JsonObject, inputs: readonly IMcpServerVariable[] = []): IMcpReadResult {
	const servers: IMcpServerSpec[] = [];
	const problems: string[] = [];
	for (const [name, entry] of Object.entries(map)) {
		const spec = readServerEntry(name, entry, inputs);
		if (typeof spec === 'string') {
			problems.push(spec);
		} else {
			servers.push(spec);
		}
	}
	return { servers, problems };
}

function isEntry(value: unknown): boolean {
	return isObject(value) && ['command', 'url', 'serverUrl', 'httpUrl'].some(k => typeof own(value, k) === 'string');
}

/**
 * Reads pasted JSON: a whole file (`mcpServers`, `servers`, `mcp.servers`), a list of named servers, or one server.
 * `name`: the name to use when the JSON is one server without a name.
 */
export function readServersJson(text: string, name?: string): IMcpReadResult {
	const trimmed = text.trim().replace(/,\s*$/, '');
	const candidates = trimmed.startsWith('{') ? [trimmed] : [`{${trimmed}}`];
	let value: unknown;
	for (const candidate of candidates) {
		try {
			value = parseJsonc<unknown>(candidate);
		} catch {
			// The message of the parser quotes the text, which may hold a key: say it in our own words.
			value = undefined;
		}
	}
	if (!isObject(value)) {
		return { servers: [], problems: [localize('anyagentMcp.badJson', "This is not complete JSON. Check that every bracket and quotation mark is closed.")] };
	}
	const mcp = own(value, 'mcp');
	const map = own(value, 'mcpServers') ?? own(value, 'servers') ?? (isObject(mcp) ? own(mcp, 'servers') : undefined);
	if (isObject(map)) {
		return readServerMap(map, readInputs(own(value, 'inputs') ?? (isObject(mcp) ? own(mcp, 'inputs') : undefined)));
	}
	if (isEntry(value)) {
		const ownName = own(value, 'name');
		const useName = name ?? (typeof ownName === 'string' ? ownName : undefined);
		if (!useName) {
			return { servers: [], problems: [localize('anyagentMcp.jsonNoName', "This server has no name. Add \"name\": \"my-server\" to the JSON.")] };
		}
		return readServerMap({ [useName]: value }, readInputs(own(value, 'inputs')));
	}
	const named = Object.entries(value).filter(([, v]) => isEntry(v));
	if (named.length) {
		return readServerMap(Object.fromEntries(named));
	}
	return { servers: [], problems: [localize('anyagentMcp.jsonNoServers', "No MCP server was found in this JSON.")] };
}

// ---- Import from other programs ---------------------------------------------------------------------------------

export type McpImportSourceId = 'claude-desktop' | 'claude-code' | 'codex';

export interface IMcpImportItem {
	readonly spec: IMcpServerSpec;
	/** Extra words when the same file has more than one list, e.g. the folder a Claude Code server belongs to. */
	readonly detail?: string;
}

export interface IMcpImportSource {
	readonly id: McpImportSourceId;
	readonly label: string;
	readonly path: string;
	readonly items: readonly IMcpImportItem[];
	readonly problems: readonly string[];
}

export const IMPORT_SOURCES: readonly { readonly id: McpImportSourceId; readonly label: string }[] = [
	{ id: 'claude-desktop', label: 'Claude Desktop' },
	{ id: 'claude-code', label: 'Claude Code' },
	{ id: 'codex', label: 'Codex' },
];

/** The settings file of each program, relative to the home folder. */
export function importPath(id: McpImportSourceId, platform: 'mac' | 'windows' | 'linux'): readonly string[] {
	switch (id) {
		case 'claude-code': return ['.claude.json'];
		case 'codex': return ['.codex', 'config.toml'];
		case 'claude-desktop': switch (platform) {
			case 'mac': return ['Library', 'Application Support', 'Claude', 'claude_desktop_config.json'];
			case 'windows': return ['AppData', 'Roaming', 'Claude', 'claude_desktop_config.json'];
			case 'linux': return ['.config', 'Claude', 'claude_desktop_config.json'];
		}
	}
}

export function readImportFile(id: McpImportSourceId, path: string, contents: string): IMcpImportSource {
	const label = IMPORT_SOURCES.find(s => s.id === id)!.label;
	const items: IMcpImportItem[] = [];
	const problems: string[] = [];
	const take = (map: unknown, detail?: string) => {
		if (isObject(map)) {
			const read = readServerMap(map);
			items.push(...read.servers.map(spec => ({ spec, detail })));
			problems.push(...read.problems);
		}
	};
	try {
		if (id === 'codex') {
			const toml = readToml(contents);
			const servers = own(toml, 'mcp_servers');
			take(servers);
		} else {
			const value = parseJsonc<unknown>(contents);
			if (isObject(value)) {
				take(own(value, 'mcpServers'));
				const projects = own(value, 'projects');
				if (id === 'claude-code' && isObject(projects)) {
					for (const [folder, project] of Object.entries(projects)) {
						take(isObject(project) ? own(project, 'mcpServers') : undefined, localize('anyagentMcp.usedInFolder', "used in {0}", folder));
					}
				}
			}
		}
	} catch {
		// No raw text of the parser: it can quote a line of the file, and that line can be a key.
		problems.push(localize('anyagentMcp.unreadable', "The file {0} could not be read. Its format is damaged or not known.", path));
	}
	return { id, label, path, items, problems };
}

// ---- The part of TOML that the Codex file uses ------------------------------------------------------------------

const TOML_ESCAPES: ReadonlyMap<string, string> = new Map([['b', '\b'], ['t', '\t'], ['n', '\n'], ['f', '\f'], ['r', '\r'], ['"', '"'], ['\\', '\\']]);

/**
 * Reads TOML tables, strings, numbers, booleans, arrays and inline tables. Dates are kept as text. There is no TOML
 * library in this product, and only the server entries are used from the result. Throws on anything it cannot read.
 */
export function readToml(text: string): JsonObject {
	const root: JsonObject = Object.create(null);
	let table = root;
	let at = 0;

	const fail = (): never => { throw new Error('Unreadable TOML'); };
	const skipBlank = (lines: boolean) => {
		for (; at < text.length; at++) {
			const c = text[at];
			if (c === '#') {
				while (at + 1 < text.length && text[at + 1] !== '\n') { at++; }
			} else if (c === ' ' || c === '\t' || c === '\r' || (lines && c === '\n')) {
				continue;
			} else {
				return;
			}
		}
	};
	const enter = (parent: JsonObject, key: string): JsonObject => {
		const existing = parent[key];
		const child = Array.isArray(existing) ? existing[existing.length - 1] : existing;
		if (isObject(child)) {
			return child;
		}
		if (child !== undefined) {
			fail();
		}
		const created: JsonObject = Object.create(null);
		parent[key] = created;
		return created;
	};
	const readBasicString = (): string => {
		const quote = text[at];
		const long = text.startsWith(quote.repeat(3), at);
		const end = long ? quote.repeat(3) : quote;
		at += end.length;
		if (long && text[at] === '\r') { at++; }
		if (long && text[at] === '\n') { at++; }
		let result = '';
		while (!text.startsWith(end, at)) {
			if (at >= text.length || (!long && text[at] === '\n')) {
				fail();
			}
			if (quote === '"' && text[at] === '\\') {
				const c = text[at + 1];
				const size = c === 'u' ? 4 : c === 'U' ? 8 : 0;
				if (size) {
					const hex = text.slice(at + 2, at + 2 + size);
					if (!/^[0-9a-fA-F]+$/.test(hex) || hex.length !== size || parseInt(hex, 16) > 0x10ffff) { fail(); }
					result += String.fromCodePoint(parseInt(hex, 16));
					at += 2 + size;
				} else if (long && /\s/.test(c)) {
					at++;
					while (/\s/.test(text[at] ?? '')) { at++; }
				} else {
					const escaped = TOML_ESCAPES.get(c);
					if (escaped === undefined) { fail(); }
					result += escaped;
					at += 2;
				}
			} else {
				result += text[at++];
			}
		}
		at += end.length;
		return result;
	};
	const readKey = (): string[] => {
		const parts: string[] = [];
		while (true) {
			skipBlank(false);
			if (text[at] === '"' || text[at] === '\'') {
				parts.push(readBasicString());
			} else {
				const bare = /^[A-Za-z0-9_-]+/.exec(text.slice(at, at + 200))?.[0];
				if (!bare) { return fail(); }
				parts.push(bare);
				at += bare.length;
			}
			skipBlank(false);
			if (text[at] !== '.') {
				return parts;
			}
			at++;
		}
	};
	const readValue = (): unknown => {
		const c = text[at];
		if (c === '"' || c === '\'') {
			return readBasicString();
		}
		if (c === '[') {
			at++;
			const list: unknown[] = [];
			for (skipBlank(true); text[at] !== ']'; skipBlank(true)) {
				list.push(readValue());
				skipBlank(true);
				if (text[at] === ',') { at++; } else if (text[at] !== ']') { fail(); }
			}
			at++;
			return list;
		}
		if (c === '{') {
			at++;
			const inline: JsonObject = Object.create(null);
			for (skipBlank(true); text[at] !== '}'; skipBlank(true)) {
				readPair(inline);
				skipBlank(true);
				if (text[at] === ',') { at++; } else if (text[at] !== '}') { fail(); }
			}
			at++;
			return inline;
		}
		const raw = /^[^\s,\]}#]+/.exec(text.slice(at, at + 200))?.[0];
		if (!raw) { return fail(); }
		at += raw.length;
		const number = Number(raw.replace(/_/g, ''));
		return raw === 'true' ? true : raw === 'false' ? false : Number.isNaN(number) ? raw : number;
	};
	const readPair = (target: JsonObject) => {
		const key = readKey();
		if (text[at] !== '=') { fail(); }
		at++;
		skipBlank(false);
		const parent = key.slice(0, -1).reduce(enter, target);
		parent[key[key.length - 1]] = readValue();
	};

	for (skipBlank(true); at < text.length; skipBlank(true)) {
		if (text[at] === '[') {
			const isList = text[at + 1] === '[';
			at += isList ? 2 : 1;
			const key = readKey();
			if (!text.startsWith(isList ? ']]' : ']', at)) { fail(); }
			at += isList ? 2 : 1;
			if (isList) {
				const parent = key.slice(0, -1).reduce(enter, root);
				const last = key[key.length - 1];
				const list = parent[last] ?? (parent[last] = []);
				if (!Array.isArray(list)) { return fail(); }
				table = Object.create(null);
				list.push(table);
			} else {
				table = key.reduce(enter, root);
			}
		} else {
			readPair(table);
		}
		skipBlank(false);
		if (at < text.length && text[at] !== '\n') { fail(); }
	}
	return root;
}
