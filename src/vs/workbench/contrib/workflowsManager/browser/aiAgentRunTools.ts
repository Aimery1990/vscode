/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IToolResult } from '../../chat/common/tools/languageModelToolsService.js';
import { runNoting } from '../../aiAgent/common/aiRunLimit.js';
import { IPermissionAnswer, IShellConfirmAsk } from '../../aiAgent/common/permissionRequest.js';
import { ISubWorkflowCallChain, withAiCall, withAiRunLimit, withShellConfirmAsker } from '../common/subWorkflowCallGraph.js';
import { IHumanWaits } from '../common/runWaits.js';
import { IWorkflowExecutionService } from '../common/workflowExecutionService.js';
import { ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';
import { ExecuteWorkflowTool, ExecuteWorkflowToolId, IRunTicketTargetResolver, RunTicketTool, RunTicketToolId, RunTicketWithChildrenRunner } from './tools/workflowTools.js';

/*
 * CI-141: the "Run tickets and workflows" tools of an AI Agent card. They are the same tools Agent Central uses
 * (anyagent_run_ticket, anyagent_execute_workflow: same parameters, same results), but every run they start carries the
 * agent's call chain (the tickets / workflows / AI Agent cards that led to it). So a ticket the agent runs that holds
 * another AI Agent knows it is nested (at most 2 AI Agents inside each other), and a ticket or workflow already on the
 * chain is not started again. The other tools of the group (resume / stop a workflow run) need no chain.
 */

/** What the app provides (set by workflowTools.contribution.ts; absent in unit tests: the plain tools are used). */
export interface IAiAgentRunToolHost {
	readonly executionService: Pick<IWorkflowExecutionService, 'executeWorkflow' | 'getActiveRun'>;
	readonly resolver: IRunTicketTargetResolver;
	readonly runWithChildren: (chainedRuntime: Pick<ITicketWorkflowRuntimeService, 'runTicket'>) => RunTicketWithChildrenRunner;
	/** CI-278: the buttons that wait for a person. */
	readonly waits?: IHumanWaits;
}

let currentHost: IAiAgentRunToolHost | undefined;

export function setAiAgentRunToolHost(host: IAiAgentRunToolHost): IDisposable {
	currentHost = host;
	return toDisposable(() => {
		if (currentHost === host) {
			currentHost = undefined;
		}
	});
}

export function getAiAgentRunToolHost(): IAiAgentRunToolHost | undefined {
	return currentHost;
}

export interface IAiAgentRunToolDeps {
	readonly runtime: Pick<ITicketWorkflowRuntimeService, 'runTicket' | 'getTicket'>;
	readonly executionService?: Pick<IWorkflowExecutionService, 'executeWorkflow' | 'getActiveRun'>;
	readonly resolver: IRunTicketTargetResolver;
	/** "Run ticket and its children" with the chain (runs each ticket through `runtime.runTicket`). */
	readonly runWithChildren?: (chainedRuntime: Pick<ITicketWorkflowRuntimeService, 'runTicket'>) => RunTicketWithChildrenRunner;
	/** CI-278: the buttons that wait for a person: a run tool returns when its run stops at one. */
	readonly waits?: IHumanWaits;
}

/**
 * The invoker the AI Agent card runner uses for the two run tools (undefined for any other tool). CI-203 (B5):
 * `askShellConfirm` (per call): an AI-written Shell script of a ticket it runs asks a person's Confirm instead of failing.
 */
export function createAiAgentRunToolInvoker(deps: IAiAgentRunToolDeps, callChain: ISubWorkflowCallChain, aiApprovedShell = false): (toolId: string, parameters: Record<string, unknown>, token: CancellationToken, askShellConfirm?: (shell: IShellConfirmAsk) => Promise<IPermissionAnswer>) => Promise<IToolResult> | undefined {
	const executionService = deps.executionService;
	const noProgress = { report: () => { } };
	const countTokens = async (text: string) => Math.ceil(text.length / 4);
	const invoke = (callChain: ISubWorkflowCallChain, toolId: string, parameters: Record<string, unknown>, token: CancellationToken, askShellConfirm?: (shell: IShellConfirmAsk) => Promise<IPermissionAnswer>): Promise<IToolResult> | undefined => {
		const invocation = { callId: generateUuid(), toolId, parameters, context: undefined };
		// CI-203 (B5): the runs this call starts (workflow nodes, tickets of the run) ask a person's Confirm of an unconfirmed
		// Shell script through this AI's request (unless the AI may run commands: then they run as before)
		const chain = aiApprovedShell || askShellConfirm ? withShellConfirmAsker(callChain, aiApprovedShell ? undefined : askShellConfirm, aiApprovedShell) : callChain;
		if (toolId === RunTicketToolId) {
			// CI-189: an AI that may run commands runs the Shell cards of the tickets it runs without a person's Confirm
			const runtime: Pick<ITicketWorkflowRuntimeService, 'runTicket' | 'getTicket'> = {
				// CI-278: the tool names its call (one per ticket for "and its children"), to see when that run waits for a person
				runTicket: options => deps.runtime.runTicket({ ...options, callChain: options.callChain?.aiCallId ? withAiCall(chain, options.callChain.aiCallId) : chain, ...(aiApprovedShell ? { aiApprovedShell: true } : askShellConfirm ? { askShellConfirm } : {}) }),
				getTicket: (workspaceUri, ticketIdOrPath) => deps.runtime.getTicket(workspaceUri, ticketIdOrPath)
			};
			return new RunTicketTool(runtime, deps.resolver, deps.runWithChildren?.(runtime), deps.waits).invoke(invocation, countTokens, noProgress, token);
		}
		if (toolId === ExecuteWorkflowToolId && executionService) {
			return new ExecuteWorkflowTool({
				getActiveRun: uri => executionService.getActiveRun(uri),
				executeWorkflow: (uri, options) => executionService.executeWorkflow(uri, { ...options, callChain: withAiCall(chain, invocation.callId) })
			}, deps.waits).invoke(invocation, countTokens, noProgress, token);
		}
		return undefined;
	};
	// CI-276: the AI reads what its folders held back in the run, also when the ticket went well without it
	return (toolId, parameters, token, askShellConfirm) => toolId === RunTicketToolId || (toolId === ExecuteWorkflowToolId && executionService)
		? runNoting(callChain.aiLimit, limit => invoke(withAiRunLimit(callChain, limit), toolId, parameters, token, askShellConfirm)!) : undefined;
}
