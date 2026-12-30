/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/otherAiApps.css';
import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { isWindows } from '../../../../base/common/platform.js';
import { localize } from '../../../../nls.js';
import { IAnyAgentMcpServerService, IMcpServerLaunch } from '../../../../platform/anyagentMcpServer/common/anyagentMcpServer.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { accButton, accSelectWrap } from '../../customModules/browser/componentCardStyles.js';
import { claudeCommand, codexToml, MCP_SERVER_ACCESS_SETTING, McpServerAccess, mcpJson, readAccess } from '../common/mcpServerTools.js';

/** CI-312: Settings > MCP Servers: what AI apps outside AnyAgent may do, and what to paste into them. */
export class OtherAiAppsSection extends Disposable {

	private readonly _notice = $('div.mcp-notice', { role: 'status' });
	private readonly _buttons: HTMLButtonElement[] = [];

	constructor(
		@IAnyAgentMcpServerService private readonly _server: IAnyAgentMcpServerService,
		@IConfigurationService private readonly _configuration: IConfigurationService,
		@IClipboardService private readonly _clipboard: IClipboardService,
	) {
		super();
	}

	render(parent: HTMLElement): void {
		const options: [McpServerAccess, string][] = [
			['off', localize('otherAi.off', "Off")],
			['read', localize('otherAi.read', "Read only")],
			['create', localize('otherAi.create', "Read and create tickets")],
		];
		const select = $<HTMLSelectElement>('select', { 'aria-label': localize('otherAi.may', "They may") }, ...options.map(([value, text]) => $('option', { value }, text)));
		const show = () => {
			select.value = this._access;
			this._buttons.forEach(b => b.disabled = this._access === 'off');
		};
		select.onchange = async () => {
			try {
				await this._configuration.updateValue(MCP_SERVER_ACCESS_SETTING, select.value, ConfigurationTarget.USER);
				this._say('', true);
			} catch (error) {
				this._say(localize('otherAi.notSaved', "This was not saved. Original error: {0}", toErrorMessage(error)), false);
			}
			show();
		};

		append(parent, $('div.other-ai', undefined,
			$('div.other-ai-title', undefined, localize('otherAi.title', "Let other AI apps use Any Agent")),
			$('div.other-ai-text', undefined, localize('otherAi.text', "Claude Code, Codex, Gemini and other AI apps on this computer can then work with your workspaces, tickets, templates and workflows. They use your own account there.")),
			$('label.other-ai-row', undefined, $('span', undefined, localize('otherAi.may', "They may")), accSelectWrap(select)),
			this._row(localize('otherAi.claude', "Claude Code"), localize('otherAi.claudeHow', "Paste it into a terminal and press Enter."), l => claudeCommand(l, isWindows)),
			this._row(localize('otherAi.codex', "Codex"), localize('otherAi.codexHow', "Paste it at the end of the file ~/.codex/config.toml."), codexToml),
			this._row(localize('otherAi.other', "Other AI apps"), localize('otherAi.otherHow', "Paste it into the MCP settings of the app."), mcpJson),
			this._notice));
		show();
		this._register(this._configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(MCP_SERVER_ACCESS_SETTING)) {
				show();
			}
		}));
	}

	private get _access(): McpServerAccess {
		return readAccess(this._configuration.getValue(MCP_SERVER_ACCESS_SETTING));
	}

	private _row(name: string, how: string, text: (launch: IMcpServerLaunch) => string): HTMLElement {
		const copy = accButton(localize('otherAi.copy', "Copy setup"), 'secondary', { small: true, icon: Codicon.copy, attrs: { 'aria-label': localize('otherAi.copyFor', "Copy setup: {0}", name) } });
		copy.onclick = async () => {
			await this._clipboard.writeText(text(await this._server.getLaunch()));
			this._say(localize('otherAi.copied', "Copied the setup for {0}. {1}", name, how), true);
		};
		this._buttons.push(copy);
		return $('div.other-ai-row', undefined, $('span.other-ai-name', undefined, name), $('span.other-ai-how', { title: how }, how), copy);
	}

	private _say(text: string, ok: boolean): void {
		this._notice.textContent = text;
		this._notice.title = text;
		this._notice.dataset.ok = String(ok);
	}
}
