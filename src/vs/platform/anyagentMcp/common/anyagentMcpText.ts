/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../nls.js';
import { IMcpServerConfiguration, McpServerType } from '../../mcp/common/mcpPlatformTypes.js';
import { isObject, IMcpImportSource, toClaudeVariables } from './anyagentMcpFormats.js';
import { IMcpSecretsResult, maskSecrets, MASK } from './anyagentMcpSecrets.js';
import { AnyAgentMcpScope, AnyAgentMcpState, IAnyAgentMcpServerInfo, IMcpServerSpec } from './anyagentMcpTypes.js';

// ---- Saving -----------------------------------------------------------------------------------------------------

/** The entry for the user's MCP file. Give it a server whose secrets were taken out. */
export function toUserConfig(spec: IMcpServerSpec): IMcpServerConfiguration {
	return spec.transport === 'http' ? {
		type: McpServerType.REMOTE,
		url: spec.url ?? '',
		...(Object.keys(spec.headers ?? {}).length ? { headers: { ...spec.headers } } : {}),
		...(spec.clientId ? { oauth: { clientId: spec.clientId } } : {}),
	} : {
		type: McpServerType.LOCAL,
		command: spec.command ?? '',
		args: [...spec.args ?? []],
		...(Object.keys(spec.env ?? {}).length ? { env: { ...spec.env } } : {}),
		...(spec.cwd ? { cwd: spec.cwd } : {}),
	};
}

/** `.mcp.json` is shared with other people and other programs, so a value that belongs to one person cannot go in it. */
export function projectProblem(taken: IMcpSecretsResult): string | undefined {
	if (taken.secrets.length) {
		return localize('anyagentMcp.projectSecret', "\"{0}\" contains a key or password ({1}). The file .mcp.json is shared with everyone who has this folder, so it was not added. Add it only for you (scope \"user\"), or use ${NAME} for an environment variable.", taken.spec.name, taken.secrets.map(s => s.label.split(' ')[0]).join(', '));
	}
	if (taken.inputs.length || taken.spec.clientId) {
		return localize('anyagentMcp.projectInputs', "\"{0}\" uses settings that .mcp.json cannot hold. Add it only for you (scope \"user\").", taken.spec.name);
	}
	return undefined;
}

/** The contents of `.mcp.json` with a server added, replaced or (spec undefined) removed. Everything else in it is kept. */
export function changeProjectFile(contents: string | undefined, name: string, spec: IMcpServerSpec | undefined): string {
	let root: Record<string, unknown> = {};
	if (contents?.trim()) {
		let parsed: unknown;
		try {
			parsed = JSON.parse(contents);
		} catch {
			parsed = undefined;
		}
		if (!isObject(parsed) || (parsed.mcpServers !== undefined && !isObject(parsed.mcpServers))) {
			throw new Error(localize('anyagentMcp.projectDamaged', "The file .mcp.json in this folder is not correct JSON, so nothing was changed. Correct it first."));
		}
		root = parsed;
	}
	const servers = Object.entries(isObject(root.mcpServers) ? root.mcpServers : {}).filter(([key]) => key !== name);
	if (spec) {
		const record = (values: Readonly<Record<string, string>>) => Object.fromEntries(Object.entries(values).map(([k, v]) => [k, toClaudeVariables(v)]));
		servers.push([name, spec.transport === 'http' ? {
			type: 'http',
			url: toClaudeVariables(spec.url ?? ''),
			...(Object.keys(spec.headers ?? {}).length ? { headers: record(spec.headers!) } : {}),
		} : {
			type: 'stdio',
			command: toClaudeVariables(spec.command ?? ''),
			args: (spec.args ?? []).map(toClaudeVariables),
			env: record(spec.env ?? {}),
		}]);
	}
	return JSON.stringify({ ...root, mcpServers: Object.fromEntries(servers) }, undefined, 2) + '\n';
}

// ---- Texts ------------------------------------------------------------------------------------------------------

function hidePlaceholders(text: string): string {
	return maskSecrets(text.replace(/\$\{input:[^}]*\}/g, MASK));
}

/** The address or command line for people, with secrets hidden. */
export function describeTarget(spec: Pick<IMcpServerSpec, 'transport' | 'url' | 'command' | 'args'>): string {
	return hidePlaceholders(spec.transport === 'http'
		? spec.url ?? ''
		: [spec.command ?? '', ...spec.args ?? []].map(a => /\s/.test(a) ? `"${a}"` : a).join(' '));
}

export function stateLabel(state: AnyAgentMcpState): string {
	switch (state) {
		case AnyAgentMcpState.Connected: return localize('anyagentMcp.connected', "Connected");
		case AnyAgentMcpState.Starting: return localize('anyagentMcp.starting', "Starting");
		case AnyAgentMcpState.NeedsSignIn: return localize('anyagentMcp.needsSignIn', "Needs sign-in");
		case AnyAgentMcpState.NeedsValue: return localize('anyagentMcp.needsValue', "Needs a key");
		case AnyAgentMcpState.NeedsTrust: return localize('anyagentMcp.needsTrust', "Needs your OK");
		case AnyAgentMcpState.Off: return localize('anyagentMcp.off', "Off");
		case AnyAgentMcpState.Failed: return localize('anyagentMcp.failed', "Failed");
		case AnyAgentMcpState.NotStarted: return localize('anyagentMcp.notStarted', "Not started");
	}
}

/** Services that do not say who signed in get the name "MCP" from the sign-in code: that is no account name. */
export function describeAccount(account: string): string {
	return account === 'MCP' ? localize('anyagentMcp.signedInOnly', "Signed in") : localize('anyagentMcp.signedInAs', "Signed in as {0}", account);
}

export function toolCount(count: number): string {
	return count === 1 ? localize('anyagentMcp.oneTool', "1 tool") : localize('anyagentMcp.tools', "{0} tools", count);
}

/** One sentence for a raw error of a server that could not be reached or started. */
export function explainError(raw: string, transport: 'stdio' | 'http'): string {
	if (/ENOENT|not found: |command not found|spawn .* (EACCES|ENOTDIR)/i.test(raw) && transport === 'stdio') {
		return localize('anyagentMcp.noProgram', "The program this server needs was not found on this computer. Install it, or correct the command.");
	}
	if (transport === 'stdio') {
		return localize('anyagentMcp.localFailed', "The local command stopped or did not answer as an MCP server.");
	}
	if (/\b(401|403)\b/.test(raw)) {
		return localize('anyagentMcp.refused', "The server refused the sign-in or the key.");
	}
	if (/\b404\b/.test(raw)) {
		return localize('anyagentMcp.notThere', "There is no MCP server at this web address.");
	}
	if (/\b5\d\d\b/.test(raw)) {
		return localize('anyagentMcp.serverProblem', "The server has a problem of its own. Try again later.");
	}
	return localize('anyagentMcp.unreachable', "The server could not be reached. Check the web address and your connection.");
}

/** One sentence for a server that did not register this app, which it has to do before anyone can sign in. */
export function explainRegistrationError(raw: string): string {
	const status = Number(/ failed: (\d{3})\b/.exec(raw)?.[1]);
	if (status >= 400 && status < 500) {
		return localize('anyagentMcp.registrationRefused', "The server refused Any Agent, so you cannot sign in to it.");
	}
	return / failed: /.test(raw) && !status
		? localize('anyagentMcp.registrationUnreachable', "The sign-in service of this server could not be reached. Check your connection, or try again later.")
		: localize('anyagentMcp.registrationProblem', "The sign-in service of this server has a problem of its own. Try again later.");
}

export function describeServer(server: IAnyAgentMcpServerInfo): string {
	const lines = [
		server.name,
		`  ${localize('anyagentMcp.state', "State")}: ${stateLabel(server.state)}`,
	];
	if (server.problem) {
		lines.push(`  ${server.problem}`);
	}
	if (server.originalError) {
		lines.push(`  ${localize('anyagentMcp.originalError', "Original error: {0}", server.originalError)}`);
	}
	lines.push(...describeSaved(server));
	if (server.account) {
		lines.push(`  ${describeAccount(server.account)}`);
	}
	if (server.tools.length) {
		lines.push(`  ${toolCount(server.tools.length)}: ${server.tools.map(t => t.name).join(', ')}`);
	}
	return lines.join('\n');
}

/** The part of a server that comes from its file: the same words in the app and in the terminal. */
export function describeSaved(server: Pick<IAnyAgentMcpServerInfo, 'source' | 'transport' | 'target' | 'headerNames' | 'envNames'>): string[] {
	const lines = [
		`  ${localize('anyagentMcp.savedIn', "Saved in")}: ${server.source}`,
		`  ${server.transport === 'http' ? localize('anyagentMcp.address', "Web address") : localize('anyagentMcp.command', "Local command")}: ${server.target}`,
	];
	if (server.headerNames.length) {
		lines.push(`  ${localize('anyagentMcp.headers', "Headers")}: ${server.headerNames.join(', ')}`);
	}
	if (server.envNames.length) {
		lines.push(`  ${localize('anyagentMcp.env', "Environment variables")}: ${server.envNames.join(', ')}`);
	}
	return lines;
}

export function describeList(servers: readonly IAnyAgentMcpServerInfo[]): string {
	if (!servers.length) {
		return noServers();
	}
	return servers.map(s => {
		const tools = s.state === AnyAgentMcpState.Connected ? `, ${toolCount(s.tools.length)}` : '';
		return `${s.name}: ${s.target} - ${stateLabel(s.state)}${tools}`;
	}).join('\n');
}

export function noServers(): string {
	return localize('anyagentMcp.none', "No MCP servers yet. Add one, for example: mcp add my-server https://example.com/mcp");
}

export function describeImport(sources: readonly IMcpImportSource[], commandPrefix: string): string {
	const found = sources.filter(s => s.items.length || s.problems.length);
	if (!found.length) {
		return localize('anyagentMcp.importNone', "No MCP servers of Claude Desktop, Claude Code or Codex were found on this computer.");
	}
	const lines: string[] = [];
	for (const source of found) {
		lines.push(`${source.label} (${source.path})`);
		lines.push(...source.items.map(i => `  ${i.spec.name}: ${describeTarget(i.spec)}${i.detail ? ` (${i.detail})` : ''}`));
		lines.push(...source.problems.map(p => `  ${maskSecrets(p)}`));
	}
	const first = found.find(s => s.items.length);
	if (first) {
		lines.push('', localize('anyagentMcp.importHow', "Nothing was added yet. Choose what to add, for example: {0} import {1} {2}", commandPrefix, first.id, first.items[0].spec.name));
	}
	return lines.join('\n');
}

export function scopeSentence(name: string, scope: AnyAgentMcpScope, file: string): string {
	return scope === 'project'
		? localize('anyagentMcp.addedProject', "Added \"{0}\" for everyone who opens this folder ({1}).", name, file)
		: localize('anyagentMcp.addedUser', "Added \"{0}\" for you ({1}).", name, file);
}

export function helpText(prefix: string): string {
	return [
		localize('anyagentMcp.helpTitle', "Use tools of other programs and services through MCP servers."),
		'',
		`${prefix} add <name> <https://address>            ${localize('anyagentMcp.helpAddUrl', "Add a server on the web")}`,
		`${prefix} add <name> -- <command> [args]          ${localize('anyagentMcp.helpAddCommand', "Add a server that runs on this computer")}`,
		`${prefix} add-json <name> '<json>'                ${localize('anyagentMcp.helpAddJson', "Add a server from its JSON")}`,
		`${prefix} list                                    ${localize('anyagentMcp.helpList', "Show all servers")}`,
		`${prefix} get <name>                              ${localize('anyagentMcp.helpGet', "Show one server")}`,
		`${prefix} remove <name>                           ${localize('anyagentMcp.helpRemove', "Remove a server")}`,
		`${prefix} login <name>                            ${localize('anyagentMcp.helpLogin', "Sign in to a server")}`,
		`${prefix} logout <name>                           ${localize('anyagentMcp.helpLogout', "Sign out of a server")}`,
		`${prefix} enable <name>                           ${localize('anyagentMcp.helpEnable', "Turn a server on")}`,
		`${prefix} disable <name>                          ${localize('anyagentMcp.helpDisable', "Turn a server off")}`,
		`${prefix} import                                  ${localize('anyagentMcp.helpImport', "Show the servers of Claude Desktop, Claude Code and Codex on this computer")}`,
		`${prefix} import <program> <name...>              ${localize('anyagentMcp.helpImportNames', "Add the ones you name (program: claude-desktop, claude-code or codex; --all for every one)")}`,
		`${prefix} serve                                   ${localize('anyagentMcp.helpServe', "For other AI apps: they start this to use AnyAgent. Copy the setup in Settings > MCP Servers")}`,
		'',
		localize('anyagentMcp.helpOptions', "Options of \"add\":"),
		`  -t, --transport http|sse|stdio     ${localize('anyagentMcp.helpTransport', "How to connect. Not needed when you give an address or a command")}`,
		`      --url <address>                ${localize('anyagentMcp.helpUrl', "The web address, as in Codex")}`,
		`  -s, --scope user|project           ${localize('anyagentMcp.helpScope', "Only for you (user, the default) or for everyone who opens this folder (project)")}`,
		`  -e, --env NAME=value               ${localize('anyagentMcp.helpEnv', "Environment variable for a local command")}`,
		`  -H, --header "Name: value"         ${localize('anyagentMcp.helpHeader', "Header for a web address")}`,
		`      --bearer-token-env-var NAME    ${localize('anyagentMcp.helpBearer', "Send the key that is in this environment variable")}`,
		`      --client-id <id>               ${localize('anyagentMcp.helpClientId', "Client id, for services that gave you one")}`,
		'',
		localize('anyagentMcp.helpSecrets', "Keys and passwords are never written to a file: they are kept in the secure storage of this computer."),
	].join('\n');
}
