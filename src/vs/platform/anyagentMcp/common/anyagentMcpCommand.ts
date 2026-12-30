/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { checkUrl, IMPORT_SOURCES, isUsableName, McpImportSourceId, readServersJson, toClientVariables } from './anyagentMcpFormats.js';
import { AnyAgentMcpScope, IMcpServerSpec } from './anyagentMcpTypes.js';

/** Commands about one server that is already saved. */
export type McpNameCommand = 'get' | 'remove' | 'login' | 'logout' | 'enable' | 'disable' | 'start' | 'stop';

export type McpCommand =
	| { readonly kind: 'add'; readonly servers: readonly IMcpServerSpec[]; readonly scope: AnyAgentMcpScope; readonly notes: readonly string[] }
	| { readonly kind: 'list' }
	| { readonly kind: McpNameCommand; readonly name: string; readonly scope?: AnyAgentMcpScope }
	| { readonly kind: 'import'; readonly source?: McpImportSourceId; readonly names: readonly string[]; readonly all: boolean; readonly scope: AnyAgentMcpScope }
	| { readonly kind: 'help' }
	| { readonly kind: 'error'; readonly message: string };

/** Other spellings of the same command. */
const COMMAND_NAMES: Readonly<Record<string, 'add' | 'add-json' | 'list' | 'import' | 'help' | McpNameCommand>> = {
	'add': 'add', 'add-json': 'add-json',
	'list': 'list', 'ls': 'list',
	'get': 'get', 'show': 'get',
	'remove': 'remove', 'rm': 'remove', 'delete': 'remove',
	'login': 'login', 'signin': 'login', 'auth': 'login',
	'logout': 'logout', 'signout': 'logout',
	'enable': 'enable', 'disable': 'disable',
	'start': 'start', 'stop': 'stop',
	'import': 'import', 'add-from-claude-desktop': 'import',
	'help': 'help', '--help': 'help', '-h': 'help',
};

function error(message: string): McpCommand {
	return { kind: 'error', message };
}

/**
 * Splits a pasted line the way a shell does: quotes, backslashes and line continuations. Nothing is ever run:
 * `$NAME` becomes the reference `${NAME}`, and a text with `$(...)` or several commands is refused.
 */
export function splitCommandLine(text: string): string[] | { readonly message: string } {
	const words: string[] = [];
	let word: string | undefined;
	let quote = '';
	for (let i = 0; i < text.length; i++) {
		const c = text[i];
		if (quote === '\'') {
			if (c === '\'') { quote = ''; } else { word += c; }
			continue;
		}
		if (c === '`' || (c === '$' && text[i + 1] === '(')) {
			return { message: localize('anyagentMcp.noSubshell', "The text contains a command inside a command. Replace it with its value, or with ${NAME} for an environment variable.") };
		}
		if (c === '$' && /[A-Za-z_]/.test(text[i + 1] ?? '')) {
			const name = /^[A-Za-z0-9_]+/.exec(text.slice(i + 1))![0];
			word = `${word ?? ''}\${${name}}`;
			i += name.length;
		} else if (c === '\\') {
			const next = text[i + 1];
			if (next === '\n' || (next === '\r' && text[i + 2] === '\n')) {
				i += next === '\r' ? 2 : 1;
			} else if (next === undefined) {
				break;
			} else if (quote && !'"\\$`'.includes(next)) {
				word += c;
			} else {
				word = (word ?? '') + next;
				i++;
			}
		} else if (quote) {
			if (c === quote) { quote = ''; } else { word += c; }
		} else if (c === '"' || c === '\'') {
			quote = c;
			word ??= '';
		} else if (/\s/.test(c)) {
			if (c === '\n' && words.length + (word === undefined ? 0 : 1) > 0 && text.slice(i).trim()) {
				return { message: localize('anyagentMcp.oneCommand', "Paste one command at a time.") };
			}
			if (word !== undefined) { words.push(word); word = undefined; }
		} else if (';|&<>'.includes(c)) {
			return { message: localize('anyagentMcp.oneCommandOnly', "Paste only the command that adds the server, without \"{0}\". Put a value that contains it in quotation marks.", c) };
		} else {
			word = (word ?? '') + c;
		}
	}
	if (quote) {
		return { message: localize('anyagentMcp.openQuote', "A quotation mark is not closed.") };
	}
	if (word !== undefined) {
		words.push(word);
	}
	return words;
}

/** A command as text: `add ...`, `/mcp add ...`, `claude mcp add ...`, `codex mcp add ...` or `anyagent mcp add ...`. */
export function parseMcpCommandText(text: string): McpCommand {
	const words = splitCommandLine(text.trim().replace(/^[$%>]\s+/, ''));
	if (!Array.isArray(words)) {
		return error(words.message);
	}
	if (/^(claude|codex|anyagent)$/i.test(words[0] ?? '')) {
		words.shift();
		if (words[0] !== 'mcp') {
			return error(localize('anyagentMcp.onlyMcp', "Only the \"mcp\" commands of Claude Code and Codex work here, for example: claude mcp add my-server https://example.com/mcp"));
		}
	}
	if (words[0] === 'mcp' || words[0] === '/mcp') {
		words.shift();
	}
	return parseMcpCommand(words);
}

/** What the user pasted in Settings: JSON, a command, or only a web address. */
export function parsePasted(text: string): McpCommand {
	const trimmed = text.trim();
	if (!trimmed) {
		return error(localize('anyagentMcp.nothingPasted', "Paste a command or JSON first."));
	}
	if (/^[{"]/.test(trimmed)) {
		const read = readServersJson(trimmed);
		return read.problems.length || !read.servers.length ? error(read.problems.join(' ')) : { kind: 'add', servers: read.servers, scope: 'user', notes: [] };
	}
	if (/^https?:\/\/\S+$/i.test(trimmed)) {
		const problem = checkUrl(trimmed);
		return problem ? error(problem) : parseMcpCommand(['add', nameFromUrl(trimmed), '--url', trimmed]);
	}
	const command = parseMcpCommandText(trimmed);
	if (command.kind === 'add' || command.kind === 'error') {
		return command;
	}
	return error(localize('anyagentMcp.pasteAddOnly', "This command does not add a server. Paste a command that starts with \"claude mcp add\" or \"codex mcp add\", or JSON."));
}

function nameFromUrl(url: string): string {
	const parts = new URL(url).hostname.split('.').filter(p => !['www', 'mcp', 'api'].includes(p));
	return (parts.length > 1 ? parts[parts.length - 2] : parts[0]) || 'server';
}

/** The words after `mcp`. */
export function parseMcpCommand(words: readonly string[]): McpCommand {
	const [first, ...rest] = words;
	if (first === undefined) {
		return { kind: 'list' };
	}
	const name = Object.prototype.hasOwnProperty.call(COMMAND_NAMES, first) ? COMMAND_NAMES[first] : undefined;
	const beforeCommand = rest.includes('--') ? rest.slice(0, rest.indexOf('--')) : rest;
	if (name && beforeCommand.some(w => w === '--help' || w === '-h')) {
		return { kind: 'help' };
	}
	switch (name) {
		case undefined: return error(unknownCommand(first));
		case 'help': return { kind: 'help' };
		case 'list': return rest.length ? error(localize('anyagentMcp.listNoOptions', "\"mcp list\" takes no options here.")) : { kind: 'list' };
		case 'add': return parseAdd(rest);
		case 'add-json': return parseAddJson(rest);
		case 'import': return parseImport(first === 'import' ? rest : ['claude-desktop', ...rest]);
		default: return parseNameCommand(name, rest);
	}
}

function unknownCommand(word: string): string {
	switch (word) {
		case 'serve':
		case 'mcp-server':
			return localize('anyagentMcp.noServe', "\"mcp {0}\" is not supported here. To let another AI app use AnyAgent, open Settings > MCP Servers and copy its setup there.", word);
		case 'reset-project-choices':
			return localize('anyagentMcp.noReset', "\"mcp reset-project-choices\" is not supported. Turn a server of a folder on or off with \"mcp enable <name>\" and \"mcp disable <name>\".");
		default:
			return localize('anyagentMcp.unknownCommand', "\"mcp {0}\" is not known. Type \"mcp help\" to see the commands.", word.slice(0, 40));
	}
}

function parseScope(value: string, notes: string[]): AnyAgentMcpScope | undefined {
	switch (value) {
		case 'user': return 'user';
		case 'project': return 'project';
		case 'local':
			notes.push(localize('anyagentMcp.localScope', "Scope \"local\" does not exist here: it is saved for you, in every folder (scope \"user\")."));
			return 'user';
		default: return undefined;
	}
}

const badScope = () => localize('anyagentMcp.badScope', "--scope must be \"user\" (only for you) or \"project\" (for everyone who opens this folder).");
const missingValue = (option: string) => localize('anyagentMcp.missingValue', "{0} needs a value.", option);

const OPTION_ALIASES: Readonly<Record<string, string>> = { '-t': '--transport', '-s': '--scope', '-e': '--env', '-H': '--header', '--oauth-client-id': '--client-id' };
const ADD_OPTIONS = ['--transport', '--scope', '--env', '--header', '--url', '--bearer-token-env-var', '--client-id'];

function unsupportedOption(option: string): string {
	switch (option) {
		case '--client-secret':
			return localize('anyagentMcp.noClientSecret', "--client-secret is not supported. Leave out --client-id and --client-secret: when a server needs them, AnyAgent asks for them while you sign in and keeps the secret in secure storage.");
		case '--callback-port':
			return localize('anyagentMcp.noCallbackPort', "--callback-port is not supported. AnyAgent chooses the port for signing in by itself.");
		default:
			return localize('anyagentMcp.unknownOption', "The option {0} is not supported. Type \"mcp help\" to see the options.", option.slice(0, 40));
	}
}

function parseAdd(words: readonly string[]): McpCommand {
	const notes: string[] = [];
	const positional: string[] = [];
	let afterDashes: string[] | undefined;
	let scope: AnyAgentMcpScope = 'user';
	let transport: 'http' | 'stdio' | undefined;
	let url: string | undefined;
	let clientId: string | undefined;
	const env: Record<string, string> = Object.create(null);
	const headers: Record<string, string> = Object.create(null);

	/** `KEY=value`; false when it is not one. */
	const addEnv = (text: string) => {
		const match = /^([A-Za-z_][A-Za-z0-9_.-]*)=(.*)$/s.exec(text);
		if (match) { env[match[1]] = toClientVariables(match[2]); }
		return !!match;
	};
	/** `Name: value`; false when it is not one. */
	const addHeader = (text: string) => {
		const match = /^([A-Za-z0-9!#$%&'*+.^_`|~-]+):\s*(.+)$/s.exec(text);
		if (match && !/[\r\n]/.test(text)) { headers[match[1]] = toClientVariables(match[2]); return true; }
		return false;
	};

	for (let i = 0; i < words.length; i++) {
		const word = words[i];
		if (word === '--') {
			afterDashes = words.slice(i + 1);
			break;
		}
		const inline = /^(--[a-z-]+)=(.*)$/s.exec(word);
		const option = OPTION_ALIASES[inline?.[1] ?? word] ?? inline?.[1] ?? word;
		const isCommandStarted = positional.length >= 2 && !/^https?:\/\//i.test(positional[1]);
		if (!word.startsWith('-') || (isCommandStarted && !ADD_OPTIONS.includes(option))) {
			positional.push(word);
			continue;
		}
		if (!ADD_OPTIONS.includes(option)) {
			return error(unsupportedOption(option));
		}
		const value = inline ? inline[2] : words[++i];
		if (value === undefined || value === '' || value === '--') {
			return error(missingValue(option));
		}
		switch (option) {
			case '--transport':
				if (value === 'http' || value === 'streamable-http') {
					transport = 'http';
				} else if (value === 'sse') {
					transport = 'http';
					notes.push(localize('anyagentMcp.sse', "SSE is an older way to connect. AnyAgent tries the current one first and uses SSE when the server only knows that."));
				} else if (value === 'stdio') {
					transport = 'stdio';
				} else {
					return error(localize('anyagentMcp.badTransport', "--transport must be http, sse or stdio. \"{0}\" is not supported.", value.slice(0, 40)));
				}
				break;
			case '--scope': {
				const parsed = parseScope(value, notes);
				if (!parsed) { return error(badScope()); }
				scope = parsed;
				break;
			}
			case '--url': url = value; break;
			case '--client-id': clientId = value; break;
			case '--bearer-token-env-var':
				if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
					return error(localize('anyagentMcp.badEnvVar', "--bearer-token-env-var needs the name of an environment variable, not the key itself."));
				}
				headers['Authorization'] = `Bearer \${env:${value}}`;
				break;
			case '--env':
				if (!addEnv(value)) { return error(localize('anyagentMcp.badEnv', "--env needs NAME=value.")); }
				while (/^[A-Za-z_][A-Za-z0-9_.-]*=/.test(words[i + 1] ?? '')) { addEnv(words[++i]); }
				break;
			case '--header':
				if (!addHeader(value)) { return error(localize('anyagentMcp.badHeader', "--header needs \"Name: value\", in quotation marks.")); }
				while (/^[A-Za-z0-9-]+:\s/.test(words[i + 1] ?? '')) { addHeader(words[++i]); }
				break;
		}
	}

	const [name, ...target] = positional;
	if (!name) {
		return error(localize('anyagentMcp.addNoName', "Give the server a name, for example: mcp add my-server https://example.com/mcp"));
	}
	if (!isUsableName(name) || !/^[A-Za-z0-9][\w.-]*$/.test(name)) {
		return error(localize('anyagentMcp.addBadName', "The server name \"{0}\" cannot be used. Use letters, numbers, - and _ only.", name.slice(0, 100)));
	}
	if (afterDashes && target.length) {
		return error(localize('anyagentMcp.extraWords', "\"{0}\" is not expected before \"--\".", target[0].slice(0, 40)));
	}

	const command = afterDashes ?? target;
	if (url === undefined && transport !== 'stdio' && command.length && (transport === 'http' || /^(https?|wss?):\/\//i.test(command[0]))) {
		url = command[0];
		if (command.length > 1) {
			return error(localize('anyagentMcp.afterUrl', "\"{0}\" is not expected after the web address.", command[1].slice(0, 40)));
		}
	} else if (url !== undefined && command.length) {
		return error(localize('anyagentMcp.urlAndCommand', "Give either a web address or a local command, not both."));
	}

	if (url !== undefined) {
		if (transport === 'stdio') {
			return error(localize('anyagentMcp.stdioUrl', "--transport stdio needs a local command, not a web address."));
		}
		const problem = checkUrl(url);
		if (problem) {
			return error(problem);
		}
		if (Object.keys(env).length) {
			return error(localize('anyagentMcp.envForUrl', "--env only works for a local command. Use --header for a web address."));
		}
		return { kind: 'add', scope, notes, servers: [{ name, transport: 'http', url: toClientVariables(url), headers: { ...headers }, ...(clientId ? { clientId } : {}) }] };
	}
	if (!command.length) {
		return error(transport === 'http'
			? localize('anyagentMcp.addNoUrl', "Give the web address of the server, for example: mcp add {0} https://example.com/mcp", name)
			: localize('anyagentMcp.addNoTarget', "Give a web address or a command, for example: mcp add {0} https://example.com/mcp or mcp add {0} -- npx -y some-server", name));
	}
	if (Object.keys(headers).length || clientId) {
		return error(localize('anyagentMcp.headerForCommand', "--header, --bearer-token-env-var and --client-id only work for a web address. Use --env for a local command."));
	}
	return { kind: 'add', scope, notes, servers: [{ name, transport: 'stdio', command: toClientVariables(command[0]), args: command.slice(1).map(toClientVariables), env: { ...env } }] };
}

function parseAddJson(words: readonly string[]): McpCommand {
	const notes: string[] = [];
	const positional: string[] = [];
	let scope: AnyAgentMcpScope = 'user';
	for (let i = 0; i < words.length; i++) {
		const inline = /^(--[a-z-]+)=(.*)$/s.exec(words[i]);
		const option = OPTION_ALIASES[inline?.[1] ?? words[i]] ?? inline?.[1] ?? words[i];
		if (option === '--scope') {
			const parsed = parseScope(inline ? inline[2] : words[++i] ?? '', notes);
			if (!parsed) { return error(badScope()); }
			scope = parsed;
		} else if (words[i].startsWith('-')) {
			return error(unsupportedOption(option));
		} else {
			positional.push(words[i]);
		}
	}
	const [name, json, extra] = positional;
	if (!name || !json || extra !== undefined) {
		return error(localize('anyagentMcp.addJsonUsage', "Use: mcp add-json <name> '<json>'. Put the JSON in single quotation marks."));
	}
	const read = readServersJson(json, name);
	if (read.problems.length || read.servers.length !== 1) {
		return error(read.problems[0] ?? localize('anyagentMcp.addJsonOne', "\"mcp add-json\" adds one server at a time."));
	}
	return { kind: 'add', scope, notes, servers: [{ ...read.servers[0], name }] };
}

function parseNameCommand(kind: McpNameCommand, words: readonly string[]): McpCommand {
	const positional: string[] = [];
	let scope: AnyAgentMcpScope | undefined;
	for (let i = 0; i < words.length; i++) {
		const inline = /^--scope=(.*)$/.exec(words[i]);
		if (inline || words[i] === '--scope' || words[i] === '-s') {
			scope = parseScope(inline ? inline[1] : words[++i] ?? '', []);
			if (!scope) { return error(badScope()); }
		} else if (words[i].startsWith('-')) {
			return error(unsupportedOption(words[i]));
		} else {
			positional.push(words[i]);
		}
	}
	if (positional.length !== 1) {
		return error(localize('anyagentMcp.oneName', "Use: mcp {0} <name>. Type \"mcp list\" to see the names.", kind));
	}
	return { kind, name: positional[0], scope };
}

function parseImport(words: readonly string[]): McpCommand {
	const names: string[] = [];
	let source: McpImportSourceId | undefined;
	let all = false;
	let scope: AnyAgentMcpScope = 'user';
	for (let i = 0; i < words.length; i++) {
		if (words[i] === '--all') {
			all = true;
		} else if (words[i] === '--scope' || words[i] === '-s') {
			const parsed = parseScope(words[++i] ?? '', []);
			if (!parsed) { return error(badScope()); }
			scope = parsed;
		} else if (words[i].startsWith('-')) {
			return error(unsupportedOption(words[i]));
		} else if (!source) {
			source = IMPORT_SOURCES.find(s => s.id === words[i])?.id;
			if (!source) {
				return error(localize('anyagentMcp.importUsage', "Use: mcp import <claude-desktop|claude-code|codex> <name...>. \"mcp import\" alone shows what was found."));
			}
		} else {
			names.push(words[i]);
		}
	}
	return { kind: 'import', source, names, all, scope };
}
