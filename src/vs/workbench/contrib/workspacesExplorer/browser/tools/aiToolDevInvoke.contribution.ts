/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { localize, localize2 } from '../../../../../nls.js';
import { Action2, registerAction2 } from '../../../../../platform/actions/common/actions.js';
import { ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../../platform/log/common/log.js';
import { INotificationService, Severity } from '../../../../../platform/notification/common/notification.js';
import { IProductService } from '../../../../../platform/product/common/productService.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../../common/contributions.js';
import { IWorkbenchEnvironmentService } from '../../../../services/environment/common/environmentService.js';
import { isAnyAgentSourceBuild } from '../../../accountManagement/common/anyagentIdentity.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';

/** CI-113: the dev-build command that runs one AnyAgent AI tool exactly as the in-app AI calls it (no model involved). */
export const DEV_INVOKE_AI_TOOL_COMMAND_ID = 'workbench.action.anyagent.dev.invokeAiTool';

/** UI-120: the dev-build command that shows a notification, so automated tests can check how toasts behave. */
export const DEV_SHOW_TEST_NOTIFICATION_COMMAND_ID = 'workbench.action.anyagent.dev.showTestNotification';

interface IDevTestNotification {
	readonly severity?: 'info' | 'warning' | 'error' | 'status';
	readonly message?: string;
	readonly buttons?: readonly string[];
}

/**
 * CI-113: "AnyAgent (Dev): Invoke AI Tool..." - development builds only. Asks for `{"tool": "<tool id>", "parameters":
 * {...}}`, runs the tool through the language model tools service (the same call the in-app AI makes), shows the
 * tool's result message and writes the full result to the window log (`[AnyAgentDevTool]`). Used by automated tests to
 * check AI tools in a running app without a model; release builds do not have it.
 */
class AiToolDevInvokeContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentAiToolDevInvoke';

	constructor(@IWorkbenchEnvironmentService environmentService: IWorkbenchEnvironmentService, @IProductService productService: IProductService) {
		super();
		if (!isAnyAgentSourceBuild(environmentService, productService)) { // CI-183: never in an installed app
			return;
		}
		this._register(registerAction2(class DevInvokeAiToolAction extends Action2 {
			constructor() {
				super({
					id: DEV_INVOKE_AI_TOOL_COMMAND_ID,
					title: localize2('devInvokeAiTool', "Invoke AI Tool..."),
					category: localize2('anyAgentDevCategory', "AnyAgent (Dev)"),
					f1: true
				});
			}

			async run(accessor: ServicesAccessor, call?: { tool?: string; parameters?: Record<string, unknown> }): Promise<unknown> {
				const quickInputService = accessor.get(IQuickInputService);
				const toolsService = accessor.get(ILanguageModelToolsService);
				const notificationService = accessor.get(INotificationService);
				const logService = accessor.get(ILogService);
				let request = call;
				if (!request) {
					const text = await quickInputService.input({
						title: localize('devInvokeAiToolTitle', "Invoke AI Tool"),
						placeHolder: '{"tool": "anyagent_list_workspaces", "parameters": {}}',
						prompt: localize('devInvokeAiToolPrompt', "The tool id and its parameters as JSON")
					});
					if (!text) {
						return undefined;
					}
					try {
						request = JSON.parse(text);
					} catch {
						notificationService.error(localize('devInvokeAiToolBadJson', "The text is not valid JSON."));
						return undefined;
					}
				}
				const toolId = request?.tool;
				if (!toolId || !toolsService.getTool(toolId)) {
					notificationService.error(localize('devInvokeAiToolUnknown', "Unknown AI tool: {0}", String(toolId)));
					return undefined;
				}
				const result = await toolsService.invokeTool({ callId: generateUuid(), toolId, parameters: request?.parameters ?? {}, context: undefined }, async t => Math.ceil(t.length / 4), CancellationToken.None);
				const text = result.content?.map(c => c.kind === 'text' ? c.value : '').join('\n') ?? '';
				logService.info(`[AnyAgentDevTool] ${toolId} result: ${JSON.stringify({ error: result.toolResultError ?? null, content: text })}`);
				const message = typeof result.toolResultMessage === 'string' ? result.toolResultMessage : result.toolResultMessage?.value;
				if (result.toolResultError) {
					notificationService.warn(localize('devInvokeAiToolFailed', "AI tool {0} failed: {1}", toolId, String(result.toolResultError)));
				} else {
					notificationService.info(localize('devInvokeAiToolDone', "AI tool {0}: {1}", toolId, message ?? 'done'));
				}
				return { error: result.toolResultError ?? null, content: text };
			}
		}));
		this._register(registerAction2(class DevShowTestNotificationAction extends Action2 {
			constructor() {
				super({
					id: DEV_SHOW_TEST_NOTIFICATION_COMMAND_ID,
					title: localize2('devShowTestNotification', "Show Test Notification..."),
					category: localize2('anyAgentDevCategory', "AnyAgent (Dev)"),
					f1: true
				});
			}

			async run(accessor: ServicesAccessor, call?: IDevTestNotification): Promise<void> {
				const quickInputService = accessor.get(IQuickInputService);
				const notificationService = accessor.get(INotificationService);
				let request = call;
				if (!request) {
					const text = await quickInputService.input({
						title: localize('devShowTestNotificationTitle', "Show Test Notification"),
						placeHolder: '{"severity": "info", "message": "Hello", "buttons": ["OK"]}',
						prompt: localize('devShowTestNotificationPrompt', "Severity (info, warning, error or status), message and optional buttons as JSON")
					});
					if (!text) {
						return;
					}
					try {
						request = JSON.parse(text);
					} catch {
						notificationService.error(localize('devInvokeAiToolBadJson', "The text is not valid JSON."));
						return;
					}
				}
				if (request?.severity === 'status') {
					// the short status bar confirmation that small confirmations use instead of a toast
					notificationService.status(String(request.message ?? 'Test status message'), { hideAfter: 3000 });
					return;
				}
				const severity = request?.severity === 'error' ? Severity.Error : request?.severity === 'warning' ? Severity.Warning : Severity.Info;
				const message = String(request?.message ?? 'Test notification');
				const buttons = (request?.buttons ?? []).map(label => ({ label: String(label), run: () => { } }));
				if (buttons.length > 0) {
					notificationService.prompt(severity, message, buttons);
				} else {
					notificationService.notify({ severity, message });
				}
			}
		}));
	}
}

registerWorkbenchContribution2(AiToolDevInvokeContribution.ID, AiToolDevInvokeContribution, WorkbenchPhase.Eventually);
