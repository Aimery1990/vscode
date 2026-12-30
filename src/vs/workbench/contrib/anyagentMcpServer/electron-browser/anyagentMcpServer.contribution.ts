/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { addDisposableListener } from '../../../../base/browser/dom.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { localize } from '../../../../nls.js';
import { ANYAGENT_MCP_SERVER_CHANNEL, IAnyAgentMcpServerService, IMcpServerRequest } from '../../../../platform/anyagentMcpServer/common/anyagentMcpServer.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { ConfigurationScope, Extensions as ConfigurationExtensions, IConfigurationRegistry } from '../../../../platform/configuration/common/configurationRegistry.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { whenAnyAgentAccountFolderReady } from '../../customModules/common/anyagentAccountData.js';
import { McpServerToolRunner } from '../browser/mcpServerToolRunner.js';
import { MCP_SERVER_ACCESS, MCP_SERVER_ACCESS_SETTING, readAccess } from '../common/mcpServerTools.js';

registerMainProcessRemoteService(IAnyAgentMcpServerService, ANYAGENT_MCP_SERVER_CHANNEL);

Registry.as<IConfigurationRegistry>(ConfigurationExtensions.Configuration).registerConfiguration({
	id: 'anyagentOtherAiApps',
	title: localize('otherAiApps.title', "Other AI apps"),
	type: 'object',
	properties: {
		[MCP_SERVER_ACCESS_SETTING]: {
			type: 'string',
			enum: [...MCP_SERVER_ACCESS],
			default: 'off',
			// (a folder that is opened can never turn it on)
			scope: ConfigurationScope.APPLICATION,
			description: localize('otherAiApps.access', "What AI apps outside AnyAgent (Claude Code, Codex and others) may do in AnyAgent. Change it in Settings > MCP Servers.")
		}
	}
});

/** CI-312: answers the calls of the user's AI apps in this window while the user allows them. */
class AnyAgentMcpServerContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentMcpServer';

	private readonly _running = new Map<string, CancellationTokenSource>();
	private _runner: McpServerToolRunner | undefined;

	constructor(
		@IAnyAgentMcpServerService private readonly _server: IAnyAgentMcpServerService,
		@INativeHostService private readonly _host: INativeHostService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IInstantiationService private readonly _instantiation: IInstantiationService,
		@ILogService private readonly _log: ILogService,
	) {
		super();
		this._register(this._server.onRequest(request => {
			if (request.windowId === this._host.windowId) {
				this._answer(request);
			}
		}));
		this._register(this._server.onCancel(id => this._running.get(id)?.cancel()));
		this._register(this._configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MCP_SERVER_ACCESS_SETTING)) {
				this._apply(false).then(() => this._server.toolsChanged()).catch(error => this._failed(error));
			}
		}));
		this._register(addDisposableListener(mainWindow, 'focus', () => {
			if (this._access !== 'off') {
				this._apply(false).catch(error => this._failed(error));
			}
		}));
		if (this._access !== 'off') {
			this._apply(true).catch(error => this._failed(error));
		}
	}

	private get _access() {
		return readAccess(this._configuration.getValue(MCP_SERVER_ACCESS_SETTING));
	}

	private _apply(isNew: boolean): Promise<void> {
		return this._access === 'off' ? this._server.stop() : this._server.attach(this._host.windowId, isNew);
	}

	private _failed(error: unknown): void {
		this._log.error(`[AnyAgentMcpServer] ${toErrorMessage(error)}`);
	}

	private async _answer(request: IMcpServerRequest): Promise<void> {
		await whenAnyAgentAccountFolderReady();
		const runner = this._runner ??= this._register(this._instantiation.createInstance(McpServerToolRunner));
		if (!request.tool) {
			return this._server.respond(request.id, { tools: runner.list(this._access) });
		}
		const source = new CancellationTokenSource();
		this._running.set(request.id, source);
		try {
			const result = await runner.run(this._access, request.tool, request.args ?? {}, request.app, source.token);
			// (never the arguments or the result)
			this._log.info(`[AnyAgentMcpServer] ${request.app}: ${request.tool} ${result.isError ? 'failed or was refused' : 'done'}`);
			await this._server.respond(request.id, { result });
		} catch (error) {
			await this._server.respond(request.id, { result: { text: `The tool failed. Original error: ${toErrorMessage(error)}`, isError: true } });
		} finally {
			this._running.delete(request.id);
			source.dispose();
		}
	}
}

registerWorkbenchContribution2(AnyAgentMcpServerContribution.ID, AnyAgentMcpServerContribution, WorkbenchPhase.AfterRestored);
