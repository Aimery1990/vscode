/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { spawn } from 'child_process';
import { promises as fs } from 'fs';
import { connect } from 'net';
import { homedir } from 'os';
import { createStaticIPCHandle } from '../../base/parts/ipc/node/ipc.net.js';
import { toErrorMessage } from '../../base/common/errorMessage.js';
import { join } from '../../base/common/path.js';
import { isMacintosh, isWindows } from '../../base/common/platform.js';
import { cwd } from '../../base/common/process.js';
import { URI } from '../../base/common/uri.js';
import { localize } from '../../nls.js';
import { McpCommand, parseMcpCommand } from '../../platform/anyagentMcp/common/anyagentMcpCommand.js';
import { importPath, IMPORT_SOURCES, IMcpImportSource, readImportFile, readServersJson } from '../../platform/anyagentMcp/common/anyagentMcpFormats.js';
import { createMcpLink, McpLinkAction } from '../../platform/anyagentMcp/common/anyagentMcpLink.js';
import { maskSecrets, takeOutSecrets } from '../../platform/anyagentMcp/common/anyagentMcpSecrets.js';
import { changeProjectFile, describeImport, describeSaved, describeTarget, helpText, noServers, projectProblem, scopeSentence, toUserConfig } from '../../platform/anyagentMcp/common/anyagentMcpText.js';
import { AnyAgentMcpScope, IMcpServerSpec } from '../../platform/anyagentMcp/common/anyagentMcpTypes.js';
import { INativeEnvironmentService } from '../../platform/environment/common/environment.js';
import { IMcpManagementService } from '../../platform/mcp/common/mcpManagement.js';
import { IProductService } from '../../platform/product/common/productService.js';

/** Options before `mcp` that take a value of their own. */
const OPTIONS_WITH_VALUE = ['--user-data-dir', '--profile', '--extensions-dir', '--log', '--locale'];

/**
 * CI-310: finds `mcp` as the command in the arguments of the terminal program (without the program itself). The words
 * after it can hold keys, so they are kept apart from everything that is parsed and logged elsewhere.
 */
export function splitMcpArgs(args: readonly string[], word = 'mcp'): { readonly before: string[]; readonly words: string[] } | undefined {
	for (let i = 0; i < args.length; i++) {
		if (args[i] === word) {
			return { before: args.slice(0, i), words: args.slice(i + 1) };
		}
		if (OPTIONS_WITH_VALUE.includes(args[i])) {
			i++;
		} else if (!args[i].startsWith('-') || args[i] === '--') {
			return undefined;
		}
	}
	return undefined;
}

/** What needs no services: help and mistakes in the command. Returns the command when there is more to do. */
export function startMcpCommand(words: readonly string[], prefix: string): McpCommand | undefined {
	const command = parseMcpCommand(words);
	if (command.kind === 'help') {
		console.log(helpText(prefix));
		return undefined;
	}
	if (command.kind === 'error') {
		console.error(command.message);
		process.exitCode = 1;
		return undefined;
	}
	return command;
}

interface ISavedServer {
	readonly spec: IMcpServerSpec;
	readonly scope: AnyAgentMcpScope;
	readonly file: string;
}

/**
 * The terminal side of `anyagent mcp`. It changes the files the app reads. It never starts a server, never prints or
 * saves a key, and hands everything that needs the running app over to the app, where the user confirms it.
 */
export class AnyAgentMcpCli {

	private readonly _prefix = `${this._product.applicationName} mcp`;
	private readonly _projectFile = join(cwd(), '.mcp.json');

	constructor(
		private readonly _userFile: URI,
		@IMcpManagementService private readonly _management: IMcpManagementService,
		@INativeEnvironmentService private readonly _environment: INativeEnvironmentService,
		@IProductService private readonly _product: IProductService,
	) { }

	async run(command: McpCommand): Promise<void> {
		try {
			switch (command.kind) {
				case 'list': return await this._list();
				case 'add':
					for (const spec of command.servers) {
						await this._add(spec, command.scope);
					}
					command.notes.forEach(note => this._say(note));
					return;
				case 'get': return await this._get(command.name, command.scope);
				case 'remove': return await this._remove(command.name, command.scope);
				case 'import': return await this._import(command);
				case 'login':
				case 'logout':
				case 'enable':
				case 'disable': return await this._handOver(command.kind, command.name, command.scope);
				case 'start':
				case 'stop':
					return this._fail(localize('mcpCli.inApp', "Servers are started and stopped in AnyAgent: open Settings > MCP Servers."));
			}
		} catch (error) {
			this._fail(localize('mcpCli.failed', "The command did not work. Original error: {0}", maskSecrets(toErrorMessage(error))));
		}
	}

	private _say(text: string): void {
		console.log(text);
	}

	private _fail(text: string): void {
		console.error(text);
		process.exitCode = 1;
	}

	private async _readText(file: string): Promise<string | undefined> {
		try {
			return await fs.readFile(file, 'utf8');
		} catch (error) {
			if (error.code === 'ENOENT') {
				return undefined;
			}
			throw error;
		}
	}

	private async _saved(): Promise<ISavedServer[]> {
		const user = (await this._management.getInstalled(this._userFile)).map((server): ISavedServer => {
			const config = server.config;
			return {
				scope: 'user', file: this._userPath, spec: config.type === 'http'
					? { name: server.name, transport: 'http', url: config.url, headers: config.headers }
					: { name: server.name, transport: 'stdio', command: config.command, args: config.args, env: config.env && Object.fromEntries(Object.keys(config.env).map(k => [k, ''])) }
			};
		});
		const text = await this._readText(this._projectFile);
		const project = text === undefined ? undefined : readServersJson(text);
		project?.problems.forEach(problem => console.error(`${this._projectFile}: ${problem}`));
		return [...user, ...(project?.servers ?? []).map((spec): ISavedServer => ({ spec, scope: 'project', file: this._projectFile }))];
	}

	private get _userPath(): string {
		return this._userFile.with({ scheme: 'file' }).fsPath;
	}

	/** Finds a saved server, or says that there is none. */
	private async _find(name: string, scope: AnyAgentMcpScope | undefined): Promise<ISavedServer | undefined> {
		const found = (await this._saved()).filter(s => s.spec.name === name && (!scope || s.scope === scope));
		if (found.length > 1) {
			this._fail(localize('mcpCli.both', "There are two servers named \"{0}\": one only for you and one of this folder. Add --scope user or --scope project.", name));
			return undefined;
		}
		if (!found.length) {
			this._fail(localize('mcpCli.unknown', "There is no server named \"{0}\". \"{1} list\" shows the names.", name.slice(0, 100), this._prefix));
		}
		return found[0];
	}

	private async _list(): Promise<void> {
		const saved = await this._saved();
		if (!saved.length) {
			return this._say(noServers());
		}
		for (const { spec, scope } of saved) {
			this._say(`${spec.name}: ${describeTarget(spec)}${scope === 'project' ? ` (${localize('mcpCli.thisFolder', "this folder")})` : ''}`);
		}
		this._say('');
		this._say(localize('mcpCli.state', "AnyAgent shows whether each one is connected: Settings > MCP Servers."));
	}

	private async _get(name: string, scope: AnyAgentMcpScope | undefined): Promise<void> {
		const server = await this._find(name, scope);
		if (server) {
			this._say([name, ...describeSaved({
				source: server.file,
				transport: server.spec.transport,
				target: describeTarget(server.spec),
				headerNames: Object.keys(server.spec.headers ?? {}),
				envNames: Object.keys(server.spec.env ?? {}),
			})].join('\n'));
		}
	}

	private async _add(spec: IMcpServerSpec, scope: AnyAgentMcpScope): Promise<void> {
		const taken = takeOutSecrets(spec);
		if ((await this._saved()).some(s => s.scope === scope && s.spec.name === spec.name)) {
			return this._fail(localize('mcpCli.exists', "There is already a server named \"{0}\". Remove it first, or use another name.", spec.name));
		}
		if (scope === 'project') {
			const problem = projectProblem(taken);
			if (problem) {
				return this._fail(problem);
			}
			await fs.writeFile(this._projectFile, changeProjectFile(await this._readText(this._projectFile), spec.name, taken.spec));
			this._say(scopeSentence(spec.name, scope, this._projectFile));
			return this._say(localize('mcpCli.projectTrust', "AnyAgent asks each person before it starts this server the first time."));
		}
		await this._management.install({ name: spec.name, config: toUserConfig(taken.spec), inputs: [...taken.inputs] }, { mcpResource: this._userFile });
		this._say(scopeSentence(spec.name, scope, this._userPath));
		if (taken.secrets.length) {
			this._say(localize('mcpCli.keyNotSaved', "The key you typed was not saved, because a terminal cannot reach the secure storage of AnyAgent. AnyAgent asks for it when you start the server in Settings > MCP Servers, and keeps it there."));
		}
	}

	private async _remove(name: string, scope: AnyAgentMcpScope | undefined): Promise<void> {
		const server = await this._find(name, scope);
		if (!server) {
			return;
		}
		if (server.scope === 'project') {
			await fs.writeFile(this._projectFile, changeProjectFile(await this._readText(this._projectFile), name, undefined));
		} else {
			const installed = (await this._management.getInstalled(this._userFile)).find(s => s.name === name);
			await this._management.uninstall(installed!, { mcpResource: this._userFile });
		}
		this._say(localize('mcpCli.removed', "Removed \"{0}\" from {1}.", name, server.file));
	}

	private async _import(command: Extract<McpCommand, { kind: 'import' }>): Promise<void> {
		const platform = isMacintosh ? 'mac' : isWindows ? 'windows' : 'linux';
		const sources: IMcpImportSource[] = [];
		for (const { id, label } of IMPORT_SOURCES.filter(s => !command.source || s.id === command.source)) {
			const file = join(homedir(), ...importPath(id, platform));
			const text = await this._readText(file);
			sources.push(text === undefined ? { id, label, path: file, items: [], problems: [] } : readImportFile(id, file, text));
		}
		if (!command.source || (!command.all && !command.names.length)) {
			return this._say(describeImport(sources, this._prefix));
		}
		const items = sources.flatMap(s => s.items);
		for (const name of command.names.filter(n => !items.some(i => i.spec.name === n))) {
			this._fail(localize('mcpCli.importMissing', "\"{0}\" was not found there.", name));
		}
		for (const { spec } of items.filter(i => command.all || command.names.includes(i.spec.name))) {
			await this._add(spec, command.scope);
		}
	}

	// ---- What only the running app can do -----------------------------------------------------------------------

	private async _handOver(action: McpLinkAction, name: string, scope: AnyAgentMcpScope | undefined): Promise<void> {
		if (!await this._find(name, scope)) {
			return;
		}
		if (!await this._isAppRunning()) {
			return this._fail(localize('mcpCli.notRunning', "AnyAgent is not running. Open AnyAgent and run this command again, or do it there: Settings > MCP Servers."));
		}
		// The app that is already running takes the link over, and this second process ends by itself.
		const env = { ...process.env };
		delete env['ELECTRON_RUN_AS_NODE'];
		const args = [...(process.env['VSCODE_DEV'] ? [this._environment.appRoot] : []), '--user-data-dir', this._environment.userDataPath, '--open-url', '--', createMcpLink(this._product.urlProtocol, action, name)];
		await new Promise<void>((resolve, reject) => {
			const child = spawn(process.execPath, args, { env, stdio: 'ignore' });
			child.on('error', reject);
			child.on('exit', () => resolve());
		});
		this._say(localize('mcpCli.confirm', "AnyAgent asks you to confirm. Go to the AnyAgent window to continue."));
	}

	private _isAppRunning(): Promise<boolean> {
		return new Promise(resolve => {
			const socket = connect(createStaticIPCHandle(this._environment.userDataPath, 'main', this._product.version));
			const end = (isRunning: boolean) => { socket.destroy(); resolve(isRunning); };
			socket.setTimeout(3000, () => end(false));
			socket.on('connect', () => end(true));
			socket.on('error', () => end(false));
		});
	}
}
