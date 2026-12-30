/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hasKey } from '../../../../../base/common/types.js';
import { disposableTimeout, IntervalTimer, raceCancellation, raceTimeout } from '../../../../../base/common/async.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { IWorkflowExecutionService } from '../../common/workflowExecutionService.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { AI_CALLER_PARAM, IPendingHumanDecision } from '../../common/humanDecision.js';
import { describeRunWait, endedOrWaiting, IHumanWaits, IRunWait, runWaitMessage, waitsOfAiCall, waitsOfWorkflowRun } from '../../common/runWaits.js';
import { createSubWorkflowCallChain, withAiCall } from '../../common/subWorkflowCallGraph.js';
import { ITicketGetResult, ITicketWorkflowRuntimeService } from '../ticketWorkflowRuntime.js';
import { describeRunWithChildrenSummary, IRunWithChildrenSummary } from '../../common/ticketRunWithChildren.js';
import { WORKFLOW_NODE_STEP_TYPE } from '../../common/workflowTicketRun.js';
import { countStepOutcomes, describeStepCounts, stepSkipReason } from '../../common/stepOutcome.js';
import { removedParentPathError } from '../../../workspacesExplorer/common/ticketRelations.js';
import { GET_TICKET_TOP_LEVEL_FIELDS, GET_TICKETS_NO_FILTER_ERROR, pickTicketField, ticketFieldItem, unknownTicketFieldError } from '../../common/ticketFieldPick.js';

export const ExecuteWorkflowToolId = 'anyagent_execute_workflow';
export const GetWorkflowStateToolId = 'anyagent_get_workflow_state';
export const ResumeWorkflowStepToolId = 'anyagent_resume_workflow_step';
export const StopWorkflowToolId = 'anyagent_stop_workflow';

// Tool ids match the Python built-in function names used inside workflows (except Run Ticket, see RunTicketToolId).
// Each tool has exactly one id; the human-readable name lives in `displayName` (no aliases).
export const CreateTicketsToolId = 'CREATE_TICKETS';
export const GetTicketToolId = 'GET_TICKET';
export const GetTicketsToolId = 'GET_TICKETS';
export const GetOutputsToolId = 'GET_OUTPUTS';
/** CI-74: the in-app AI's "Run Ticket" (anyagent_* like the other AI tools); RUN_TICKETS is its reference name. */
export const RunTicketToolId = 'anyagent_run_ticket';
export const RunTicketToolReferenceName = 'RUN_TICKETS';
export const GetPrimitivesCatalogToolId = 'GET_PRIMITIVES_CATALOG';


function toolResult(data: unknown, message?: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: typeof data === 'string' ? data : JSON.stringify(data, undefined, 2)
		}],
		toolResultMessage: message
	};
}

function toolError(errorMessage: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: JSON.stringify({ error: errorMessage }, undefined, 2)
		}],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

/** ANYAG-0373: the execution modes of anyagent_execute_workflow. */
export const WORKFLOW_RUN_MODES = ['standard', 'daemon', 'step'] as const;

const WORKFLOW_URI_FORMS = 'a file:// URI (e.g. \'file:///Users/me/Demo-Workspace/DEMO-0005\') or an absolute path (e.g. \'/Users/me/Demo-Workspace/DEMO-0005\') of the workflow ticket folder, or of its .agents/workflow_flowchart.json, or of a .json / .workflow flowchart file';

/**
 * ANYAG-0373: the run key of a workflow_uri: a file:// URI or absolute path becomes the folder's file URI (the key the
 * workflow editor uses, so runs started here and in the editor are the same runs); `<folder>/.agents/workflow_flowchart.json`
 * becomes `<folder>`; another scheme (e.g. vscode-userdata:) is kept. A name or a relative path is an error.
 */
export function normalizeWorkflowUri(raw: unknown): { readonly ok: true; readonly uri: string } | { readonly ok: false; readonly error: string } {
	const text = typeof raw === 'string' ? raw.trim() : '';
	if (!text) {
		return { ok: false, error: `'workflow_uri' is required: ${WORKFLOW_URI_FORMS}.` };
	}
	let uri: URI;
	if (text.startsWith('/') || /^[a-zA-Z]:[\\/]/.test(text)) {
		uri = URI.file(text);
	} else if (/^[a-zA-Z][a-zA-Z0-9+.-]+:/.test(text)) {
		try {
			uri = URI.parse(text, true);
		} catch (err) {
			return { ok: false, error: `Invalid workflow_uri '${text}': ${err instanceof Error ? err.message : String(err)}. Use ${WORKFLOW_URI_FORMS}.` };
		}
	} else {
		return { ok: false, error: `Unsupported workflow_uri '${text}': workflow names and workspace-relative paths are not accepted. Use ${WORKFLOW_URI_FORMS}.` };
	}
	let path = uri.path.replace(/\/+$/, '') || '/';
	path = path.replace(/\/\.agents\/workflow_flowchart\.json$/, '');
	return { ok: true, uri: uri.with({ path }).toString() };
}

// -------------------------------------------------------------
// 1. anyagent_execute_workflow
// -------------------------------------------------------------
export class ExecuteWorkflowTool implements IToolImpl {
	constructor(
		// CI-141: only these two (an AI Agent card passes a wrapper that adds its call chain)
		private readonly executionService: Pick<IWorkflowExecutionService, 'executeWorkflow' | 'getActiveRun'>,
		private readonly waits?: IHumanWaits
	) { }

	getToolData(): IToolData {
		return {
			id: ExecuteWorkflowToolId,
			toolReferenceName: 'executeWorkflow',
			displayName: localize('workflow.tool.execute.displayName', "Execute Workflow"),
			userDescription: localize('workflow.tool.execute.userDescription', "Start running an AnyAgent flowchart workflow"),
			modelDescription: 'Start a run of a visual flowchart workflow (from its Start / entry node, like the Run button of the workflow editor). '
				+ `workflow_uri: ${WORKFLOW_URI_FORMS}; a workflow name or a workspace-relative path is an error (find the folder with GET_TICKETS ticket_type "workflow" and use its entityUri). `
				+ 'It RETURNS AS SOON AS THE RUN HAS STARTED, in every mode; it never waits for the end. The returned status is normally "running"; call anyagent_get_workflow_state with the returned runId: that tool waits by itself until the run ends or needs a person. A run that waits for a person stays open: tell the user which button to press, do not start it again. '
				+ 'Modes: standard = run once from start to end; daemon = run the whole flow again every 10 seconds until anyagent_stop_workflow; step = pause (status "paused") before each node, continue with anyagent_resume_workflow_step. Any other mode is an error. '
				+ 'If the workflow already has a run that is running or waiting for a person, NO new run starts: that run is returned with startedNewRun: false (mode and initial_inputs are not applied).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.play,
			inputSchema: {
				type: 'object',
				properties: {
					workflow_uri: {
						type: 'string',
						description: `The workflow to run: ${WORKFLOW_URI_FORMS}. Not a name, not a relative path.`
					},
					mode: {
						type: 'string',
						enum: [...WORKFLOW_RUN_MODES],
						description: 'Execution mode (default standard): \'standard\' runs once from start to finish; \'daemon\' repeats the whole flow every 10 s until stopped; \'step\' pauses before each node (resume with anyagent_resume_workflow_step). Any other value is an error.'
					},
					initial_inputs: {
						type: 'object',
						description: 'Optional key-value variables set before the first node runs (e.g. the workflow\'s Inputs).'
					}
				},
				required: ['workflow_uri']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const wf = context.parameters?.workflow_uri || '';
		return {
			invocationMessage: localize('workflow.tool.execute.invoking', "Executing workflow {0}...", wf),
			pastTenseMessage: localize('workflow.tool.execute.done', "Executed workflow {0}", wf)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workflow_uri, mode, initial_inputs } = invocation.parameters || {};
			const target = normalizeWorkflowUri(workflow_uri);
			if (!target.ok) {
				return toolError(target.error);
			}
			// ANYAG-0373: an unknown mode is an error (it used to be passed on unchecked)
			const runMode = mode === undefined || mode === null || mode === '' ? 'standard' : String(mode).trim().toLowerCase();
			if (!(WORKFLOW_RUN_MODES as readonly string[]).includes(runMode)) {
				return toolError(`Unknown mode '${String(mode)}': use one of ${WORKFLOW_RUN_MODES.join(', ')}. Nothing was started.`);
			}
			if (initial_inputs !== undefined && initial_inputs !== null && (typeof initial_inputs !== 'object' || Array.isArray(initial_inputs))) {
				return toolError('\'initial_inputs\' must be an object of variables, e.g. {"city": "Boston"}. Nothing was started.');
			}
			const before = this.executionService.getActiveRun(target.uri);
			const run = await this.executionService.executeWorkflow(target.uri, {
				mode: runMode as typeof WORKFLOW_RUN_MODES[number],
				initialInputs: initial_inputs ?? undefined
			});
			const startedNewRun = !(before && before.runId === run.runId);
			// CI-278: a run in progress that waits for a person: who has to press what
			const waitingFor = this.waits ? waitsOfWorkflowRun(this.waits, run.runId).map(describeRunWait) : [];

			return toolResult({
				runId: run.runId,
				workflowUri: target.uri,
				workflowName: run.workflowName,
				status: run.status,
				mode: run.mode,
				startedNewRun,
				startedAt: run.startedAt,
				// CI-155: where this run puts its results (workflow setting run_folders)
				...(run.runFolderUri ? { runFolder: URI.parse(run.runFolderUri).fsPath } : {}),
				visitedNodeIds: run.visitedNodeIds,
				contextVariables: run.contextVariables,
				...(waitingFor.length ? { waitingFor, message: runWaitMessage(`the workflow run ${run.runId}`, waitingFor) } : {}),
				note: startedNewRun
					? 'The run has started and goes on in the background; call anyagent_get_workflow_state with this runId: it waits by itself until the run ends or needs a person.'
					: `The workflow already had a run in progress (status ${run.status}); no new run was started, and mode / initial_inputs were not applied. Stop it with anyagent_stop_workflow first to start a new one.`
			}, startedNewRun
				? `Workflow '${run.workflowName}' started with Run ID: ${run.runId} (Status: ${run.status})`
				: `Workflow '${run.workflowName}' is already running (Run ID: ${run.runId}, Status: ${run.status}); no new run was started`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 2. anyagent_get_workflow_state
// -------------------------------------------------------------

/** CI-278: how long anyagent_get_workflow_state waits for a run that is still going (seconds). */
export const WORKFLOW_STATE_WAIT_DEFAULT_SECONDS = 120;
export const WORKFLOW_STATE_WAIT_MAX_SECONDS = 600;
/** A run that was reset or removed fires no event for its ID: it is looked at again this often. */
const WORKFLOW_STATE_LOOK_AGAIN_MS = 2000;
/** The end of a run (its Status change, its saved state) follows its last status at once; never waited for longer. */
const WORKFLOW_STATE_END_MS = 5000;

/** CI-278: the wait_seconds of a call: the default when it is left out, at most the maximum; undefined = not a number. */
export function workflowStateWaitSeconds(raw: unknown): number | undefined {
	if (raw === undefined || raw === null || raw === '') {
		return WORKFLOW_STATE_WAIT_DEFAULT_SECONDS;
	}
	const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? Number(raw) : NaN;
	return Number.isFinite(n) && n >= 0 ? Math.min(n, WORKFLOW_STATE_WAIT_MAX_SECONDS) : undefined;
}

export class GetWorkflowStateTool implements IToolImpl {
	constructor(
		private readonly executionService: IWorkflowExecutionService,
		private readonly waits?: IHumanWaits
	) { }

	private waitsOf(run: IWorkflowExecutionRun): readonly IPendingHumanDecision[] {
		return this.waits ? waitsOfWorkflowRun(this.waits, run.runId) : [];
	}

	/** Waits while the run goes on by itself: until it ends, stops, is paused, needs a person, `seconds` passed or Stop. */
	private async waitWhileRunning(run: IWorkflowExecutionRun, seconds: number, token: CancellationToken): Promise<IWorkflowExecutionRun> {
		const now = () => this.executionService.getRun(run.runId);
		const goesOn = () => now()?.status === 'running' && !this.waitsOf(run).length;
		if (seconds > 0 && goesOn() && !token.isCancellationRequested) {
			const store = new DisposableStore();
			try {
				await new Promise<void>(resolve => {
					const look = () => {
						if (!goesOn()) {
							resolve();
						}
					};
					store.add(this.executionService.onDidChangeRunState(look));
					if (this.waits) {
						store.add(this.waits.onDidChange(look));
					}
					store.add(token.onCancellationRequested(() => resolve()));
					store.add(disposableTimeout(() => resolve(), seconds * 1000));
					const again = store.add(new IntervalTimer());
					again.cancelAndSet(look, WORKFLOW_STATE_LOOK_AGAIN_MS);
				});
			} finally {
				store.dispose();
			}
			const status = now()?.status;
			if (status === 'completed' || status === 'failed' || status === 'stopped') {
				await raceCancellation(raceTimeout(this.executionService.whenRunEnded(run.runId), WORKFLOW_STATE_END_MS), token);
			}
		}
		return now() ?? run;
	}

	getToolData(): IToolData {
		return {
			id: GetWorkflowStateToolId,
			toolReferenceName: 'getWorkflowState',
			displayName: localize('workflow.tool.state.displayName', "Get Workflow State"),
			userDescription: localize('workflow.tool.state.userDescription', "Get execution state, current node, logs, and human approval prompts of a workflow"),
			modelDescription: `While the run is going, this tool waits by itself: it returns as soon as the run ends, fails, is stopped or paused, or waits for a person, and after wait_seconds at the latest (default ${WORKFLOW_STATE_WAIT_DEFAULT_SECONDS}, at most ${WORKFLOW_STATE_WAIT_MAX_SECONDS}; 0 = the state right now). To wait for a long run, call it with a large wait_seconds instead of asking again and again. `
				+ 'When the run waits for a person, the result has waitingFor (node, card, buttons) and message: tell the user, and do not keep asking; the run goes on when the button is pressed. '
				+ 'When it is still running after the wait, you get its progress only (no node states or variables; wait_seconds 0 gives everything). '
				+ 'Retrieve the status, current node, node states, visited nodes, the last 15 log lines and the variables of ONE workflow run. Give run_id (from anyagent_execute_workflow) or workflow_uri, or both. '
				+ 'run_id given: exactly that run; an unknown run_id is an error (it never falls back to another run). Both given: the run must belong to that workflow, otherwise it is an error. '
				+ 'Only workflow_uri: the workflow\'s latest run (the one its editor shows: the most recently started run, also after an app restart), whatever its status (running, paused, waiting_human, completed, failed or stopped); no run at all is an error. '
				+ `workflow_uri accepts ${WORKFLOW_URI_FORMS}, like anyagent_execute_workflow.`,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.info,
			inputSchema: {
				type: 'object',
				properties: {
					run_id: {
						type: 'string',
						description: 'The run ID returned by anyagent_execute_workflow (e.g. \'run_1764950000000_ab12c\'). Takes precedence: exactly this run is returned.'
					},
					workflow_uri: {
						type: 'string',
						description: 'The workflow (file:// URI or absolute path). Alone: its latest run. With run_id: a check that the run belongs to this workflow (a mismatch is an error).'
					},
					wait_seconds: {
						type: 'number',
						description: `How long to wait at most while the run is going, in seconds. Default ${WORKFLOW_STATE_WAIT_DEFAULT_SECONDS}, at most ${WORKFLOW_STATE_WAIT_MAX_SECONDS} (a larger number counts as ${WORKFLOW_STATE_WAIT_MAX_SECONDS}). 0: do not wait, return the state now (use it when the user only asks how the run is going).`
					}
				}
			}
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('workflow.tool.state.invoking', "Checking workflow state..."),
			pastTenseMessage: localize('workflow.tool.state.done', "Checked workflow state")
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		try {
			const { run_id, workflow_uri, wait_seconds } = invocation.parameters || {};
			const waitSeconds = workflowStateWaitSeconds(wait_seconds);
			if (waitSeconds === undefined) {
				return toolError(`'wait_seconds' must be a number of seconds from 0 to ${WORKFLOW_STATE_WAIT_MAX_SECONDS}, not '${String(wait_seconds)}'.`);
			}
			const runId = typeof run_id === 'string' ? run_id.trim() : '';
			const hasUri = typeof workflow_uri === 'string' && workflow_uri.trim() !== '';
			if (!runId && !hasUri) {
				return toolError('Give \'run_id\' (from anyagent_execute_workflow) or \'workflow_uri\'.');
			}
			let workflowKey: string | undefined;
			if (hasUri) {
				const target = normalizeWorkflowUri(workflow_uri);
				if (!target.ok) {
					return toolError(target.error);
				}
				workflowKey = target.uri;
				// runs of an earlier app session are on disk until the workflow is opened or run
				if (this.executionService.getRunsForWorkflow(workflowKey).length === 0) {
					try {
						await this.executionService.loadRunsForWorkflow(workflowKey);
					} catch {
						// no saved runs
					}
				}
			}

			let run: IWorkflowExecutionRun | undefined;
			if (runId) {
				// ANYAG-0374: run_id wins; an unknown run_id never falls back to another run
				run = this.executionService.getRun(runId);
				if (!run) {
					return toolError(`No workflow run with run_id '${runId}'.${workflowKey ? '' : ' Pass workflow_uri as well to load the saved runs of that workflow, or pass only workflow_uri for its latest run.'}`);
				}
				if (workflowKey && run.workflowUri !== workflowKey) {
					return toolError(`run_id '${runId}' belongs to workflow '${run.workflowUri}', not to '${workflowKey}'. Pass only run_id, or the matching workflow_uri.`);
				}
			} else {
				run = this.executionService.getActiveRun(workflowKey!) ?? this.executionService.getRunsForWorkflow(workflowKey!)[0];
				if (!run || !run.runId) {
					return toolError(`Workflow '${workflowKey}' has no run yet. Start one with anyagent_execute_workflow.`);
				}
			}

			const waitedFrom = Date.now();
			run = await this.waitWhileRunning(run, waitSeconds, token);
			const waitedSeconds = Math.round((Date.now() - waitedFrom) / 1000);
			if (token.isCancellationRequested) {
				return toolError(`Stopped waiting for run ${run.runId} (status ${run.status}); the run itself was not stopped.`);
			}
			const waitingFor = this.waitsOf(run).map(describeRunWait);
			// CI-278: still going after a wait: its progress only (the variables and node outputs of a run can be very long)
			const stillRunning = run.status === 'running' && !waitingFor.length && waitSeconds > 0;
			const states = Object.values(run.nodeStates || {}).filter(st => !!st);

			return toolResult({
				runId: run.runId,
				workflowUri: run.workflowUri,
				workflowName: run.workflowName,
				status: run.status,
				...(waitingFor.length ? { finished: false, message: runWaitMessage(`the workflow run ${run.runId}`, waitingFor), waitingFor } : {}),
				...(stillRunning ? { note: `Still running after ${waitedSeconds} s of waiting. Call this tool again to go on waiting (wait_seconds up to ${WORKFLOW_STATE_WAIT_MAX_SECONDS}). This is its progress only; wait_seconds 0 also gives the node states and the variables.` } : {}),
				mode: run.mode,
				startedAt: run.startedAt,
				...(run.completedAt ? { completedAt: run.completedAt } : {}),
				...(run.error ? { error: run.error } : {}),
				...(run.runFolderUri ? { runFolder: URI.parse(run.runFolderUri).fsPath } : {}),
				currentNodeId: run.currentNodeId,
				...(stillRunning ? {
					currentNode: run.currentNodeId ? run.nodeStates?.[run.currentNodeId]?.nodeLabel : undefined,
					nodesDone: `${states.filter(st => st.status === 'success' || st.status === 'failed' || st.status === 'skipped').length} of ${states.length}`,
					recentLogs: run.logs.slice(-15).map(l => ({ timestamp: l.timestamp, level: l.level, nodeId: l.nodeId, message: truncateForTool(l.message) }))
				} : {
					visitedNodeIds: run.visitedNodeIds,
					nodeStates: run.nodeStates,
					recentLogs: run.logs.slice(-15),
					contextVariables: run.contextVariables
				})
			}, waitingFor.length ? `Run ${run.runId} waits for a person` : `Retrieved state for run ${run.runId} (${run.status})`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 3. anyagent_resume_workflow_step
// -------------------------------------------------------------
export class ResumeWorkflowStepTool implements IToolImpl {
	constructor(
		private readonly executionService: IWorkflowExecutionService
	) { }

	getToolData(): IToolData {
		return {
			id: ResumeWorkflowStepToolId,
			toolReferenceName: 'resumeWorkflowStep',
			displayName: localize('workflow.tool.resume.displayName', "Resume Workflow Step"),
			userDescription: localize('workflow.tool.resume.userDescription', "Resume a paused or human-waiting workflow with optional input"),
			modelDescription: 'Continue a workflow run that is paused (step mode), or press a button of an Action Buttons card the run waits at (the node prompt lists its buttons): pass user_input { label: "<button label>" } (or { buttonId }) and a short reason. A run waits for a person ONLY at an Action Buttons card (never because of a node title). Pressing a button for the user is allowed only when that card\'s setting "Let the AI press these buttons" is on (the user\'s choice; default off); then the press is written to the ticket\'s Work Log as yours (who, which button, your reason). When it is off the call is refused: do not retry, ask the user to click the button in the app. Even when it is on, press only when the user asked you to decide or told you which button. Errors (the run is left as it is): no run with that ID in this app session; the run is not paused or waiting; the setting is off; the input names none of the buttons (the error lists them).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.debugContinue,
			inputSchema: {
				type: 'object',
				properties: {
					run_id: {
						type: 'string',
						description: 'The workflow run ID to resume.'
					},
					user_input: {
						type: 'object',
						description: 'The button to press at an Action Buttons card: { label: \'Approve\' } or { buttonId: \'btn_ok\' }. Leave it out to continue a paused (step mode) run.'
					},
					reason: {
						type: 'string',
						description: 'Why you press this button (one sentence; written to the ticket\'s Work Log with the press).'
					}
				},
				required: ['run_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const runId = context.parameters?.run_id || '';
		return {
			invocationMessage: localize('workflow.tool.resume.invoking', "Resuming workflow run {0}...", runId),
			pastTenseMessage: localize('workflow.tool.resume.done', "Resumed workflow run {0}", runId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { run_id, user_input, reason } = invocation.parameters;
			if (!run_id) {
				return toolError('\'run_id\' is required.');
			}
			// CI-145: this tool is the AI: a button is pressed only when the card's "Let the AI press these buttons" is on,
			// and the press goes to the Work Log as the AI's (an AI Agent card names itself in AI_CALLER_PARAM)
			const caller = invocation.parameters?.[AI_CALLER_PARAM];
			const who = typeof caller === 'string' && caller.trim() ? caller.trim() : 'AI (Agent Central)';
			// CI-136: an unknown run, a run that is not paused / waiting, or a button that is not on the gate is an error
			// (the run is left as it is), never a "resumed" that did nothing
			const outcome = await this.executionService.resumeWorkflow(run_id, user_input, { ai: { who, reason: typeof reason === 'string' ? reason : undefined } });
			if (!outcome.resumed) {
				return toolError(outcome.error);
			}
			return toolResult({ runId: run_id, status: 'resumed' }, `Resumed workflow run ${run_id}`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 4. anyagent_stop_workflow
// -------------------------------------------------------------
export class StopWorkflowTool implements IToolImpl {
	constructor(
		private readonly executionService: IWorkflowExecutionService
	) { }

	getToolData(): IToolData {
		return {
			id: StopWorkflowToolId,
			toolReferenceName: 'stopWorkflow',
			displayName: localize('workflow.tool.stop.displayName', "Stop Workflow"),
			userDescription: localize('workflow.tool.stop.userDescription', "Cancel or terminate a running or daemon workflow"),
			modelDescription: 'Stop a running, paused, waiting or daemon workflow run immediately. Errors: no run with that ID in this app session; the run already ended (it is left as it is: its status and end time are kept, the error says its status).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.debugStop,
			inputSchema: {
				type: 'object',
				properties: {
					run_id: {
						type: 'string',
						description: 'The workflow run ID to terminate.'
					}
				},
				required: ['run_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const runId = context.parameters?.run_id || '';
		return {
			invocationMessage: localize('workflow.tool.stop.invoking', "Stopping workflow run {0}...", runId),
			pastTenseMessage: localize('workflow.tool.stop.done', "Stopped workflow run {0}", runId)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { run_id } = invocation.parameters;
			if (!run_id) {
				return toolError('\'run_id\' is required.');
			}
			// CI-136: an unknown run is an error; a run that already ended is left as it is (status and end time kept)
			const outcome = await this.executionService.stopWorkflow(run_id);
			if (!outcome.stopped) {
				return toolError(outcome.error);
			}
			return toolResult({ runId: run_id, status: 'stopped' }, `Workflow run ${run_id} was stopped.`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 5. anyagent_create_ticket
// -------------------------------------------------------------
export class CreateTicketTool implements IToolImpl {
	constructor(
		private readonly ticketRuntimeService: ITicketWorkflowRuntimeService
	) { }

	getToolData(): IToolData {
		return {
			id: CreateTicketsToolId,
			toolReferenceName: 'CREATE_TICKETS',
			displayName: localize('workflow.tool.createTickets.displayName', "Create Tickets"),
			userDescription: localize('workflow.tool.createTicket.userDescription', "Create a new ticket from a schema template in the workspace"),
			modelDescription: 'Create a new ticket entity in the workspace based on a schema (custom module or built-in type). Initializes fields, parameters, and 4 markdown files (instruction.md, README.md, work_log.md, metadata.json).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.add,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_uri: {
						type: 'string',
						description: 'The root workspace URI or folder path where tickets are managed.'
					},
					target_path: {
						type: 'string',
						description: 'Optional relative subfolder path within the workspace (e.g. \'jobs\', \'jobs/fino3\', \'tasks\').'
					},
					ticket_type: {
						type: 'string',
						description: 'The schema type ID or name (e.g. \'task\', \'job\', \'note\', or custom module ID). Freestyle tickets cannot be created by tools (only manually in the UI).'
					},
					title: {
						type: 'string',
						description: 'The title of the ticket.'
					},
					description: {
						type: 'string',
						description: 'Optional description or summary of the ticket.'
					},
					parameters: {
						type: 'object',
						description: 'Optional dictionary of initial parameter and variable values.'
					},
					field_values: {
						type: 'object',
						description: 'Optional initial values for specific schema fields.'
					}
				},
				required: ['workspace_uri', 'ticket_type', 'title']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const title = context.parameters?.title || 'New Ticket';
		return {
			invocationMessage: localize('workflow.tool.createTicket.invoking', "Creating ticket '{0}'...", title),
			pastTenseMessage: localize('workflow.tool.createTicket.done', "Created ticket '{0}'", title)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_uri, target_path, ticket_type, title, description, parameters, field_values } = invocation.parameters;
			if (!workspace_uri || !ticket_type || !title) {
				return toolError('\'workspace_uri\', \'ticket_type\', and \'title\' are required.');
			}
			const res = await this.ticketRuntimeService.createTicket({
				workspaceUri: workspace_uri,
				targetPath: target_path,
				ticketType: ticket_type,
				title: title,
				description: description,
				parameters: parameters,
				fieldValues: field_values,
				createdBy: 'AI Agent'
			});
			if (!res.success) {
				return toolError(res.error || 'Failed to create ticket.');
			}
			return toolResult(res, `Successfully created ticket '${res.ticketId}' (${res.ticketName}) at ${res.targetFolder}`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// ANYAG-0375 / ANYAG-0376: the field picking lives in common/ticketFieldPick.ts (shared with the Python built-ins)
export { GET_TICKET_TOP_LEVEL_FIELDS, pickTicketField } from '../../common/ticketFieldPick.js';

// -------------------------------------------------------------
// 6. anyagent_get_ticket
// -------------------------------------------------------------
export class GetTicketTool implements IToolImpl {
	constructor(
		private readonly ticketRuntimeService: ITicketWorkflowRuntimeService
	) { }

	getToolData(): IToolData {
		return {
			id: GetTicketToolId,
			toolReferenceName: 'GET_TICKET',
			displayName: localize('workflow.tool.getTicket.displayName', "Get Ticket"),
			userDescription: localize('workflow.tool.getTicket.userDescription', "Retrieve ticket details, fields, custom metadata, and output"),
			modelDescription: 'Fetch ONE ticket: {success, ticketId, ticketName, ticketType, entityUri, title, description, status, priority, customMetadata (each card value by its label), outputs, subWorkflow (Sub-Workflow tickets only)}. To search for several tickets by type / status / title / folder, use GET_TICKETS. '
				+ 'ticket_id_or_path is matched in this order: (1) the ticket ID (e.g. "DEMO-0003", any case) among the tickets of the open workspaces; when several tickets have that ID, the one inside workspace_uri, otherwise an "Ambiguous ticket" error listing their folders; (2) the folder name, title, file:// URI or end of the folder path (e.g. "DEMO-0001/DEMO-0003"), matched in every open workspace, not only workspace_uri; several matches are an "Ambiguous ticket" error unless one of them has exactly that ID / folder name (then the first such one); (3) an existing absolute folder path or file:// URI (use it to pick one of several same-named tickets); (4) <folder>/<ticket_id_or_path> for folder = workspace_uri, then its workspace root, up to 3 parent folders, then every open workspace; (5) a folder name, ID or title among the sub-folders of those folders. Not found is an error. '
				+ `field (optional) returns only one value instead of the whole ticket: a top-level field (${GET_TICKET_TOP_LEVEL_FIELDS.join(', ')}), else an Output item by its label, else a card value by its label (exact name first, then any case); the result is {ticketId, entityUri, field, value}. A field the ticket does not have is an error that lists the fields it has.`,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.info,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_uri: {
						type: 'string',
						description: 'The workspace folder (absolute path or file:// URI). A ticket inside it wins over other tickets with the same ID; a relative path that matches no known ticket is joined to it first.'
					},
					ticket_id_or_path: {
						type: 'string',
						description: 'Ticket ID (e.g. \'DEMO-0003\'), folder name, title, folder path ending (e.g. \'DEMO-0001/DEMO-0003\'), path relative to workspace_uri, or absolute folder path / file:// URI (use this to choose between same-named tickets).'
					},
					field: {
						type: 'string',
						description: `Optional: return only this field, e.g. 'status', 'title' or a card label such as 'Amount'. Top-level fields: ${GET_TICKET_TOP_LEVEL_FIELDS.join(', ')}; otherwise an Output item or a card label. Unknown: an error listing the fields.`
					}
				},
				required: ['workspace_uri', 'ticket_id_or_path']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = context.parameters?.ticket_id_or_path || '';
		return {
			invocationMessage: localize('workflow.tool.getTicket.invoking', "Fetching ticket '{0}'...", tid),
			pastTenseMessage: localize('workflow.tool.getTicket.done', "Fetched ticket '{0}'", tid)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_uri, ticket_id_or_path, field } = invocation.parameters || {};
			if (!workspace_uri || !ticket_id_or_path) {
				return toolError('\'workspace_uri\' and \'ticket_id_or_path\' are required.');
			}
			const res = await this.ticketRuntimeService.getTicket(workspace_uri, ticket_id_or_path);
			if (!res.success) {
				return toolError(res.error || `Ticket '${ticket_id_or_path}' not found.`);
			}
			if (typeof field === 'string' && field.trim()) {
				// ANYAG-0375: one field; an unknown field is an error, never a silent null
				const picked = pickTicketField(res as unknown as Record<string, unknown>, field);
				if (!picked.found) {
					return toolError(unknownTicketFieldError(res.ticketId, field, picked.available));
				}
				return toolResult({ ticketId: res.ticketId, entityUri: res.entityUri, field: picked.key, value: picked.value ?? null }, `Retrieved field '${picked.key}' of ticket '${res.ticketId}'`);
			}
			return toolResult(res, `Retrieved ticket '${res.ticketId}' (Type: ${res.ticketType}, Status: ${res.status})`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 6b. GET_TICKETS (batch query)
// -------------------------------------------------------------
export class GetTicketsTool implements IToolImpl {
	constructor(
		private readonly ticketRuntimeService: ITicketWorkflowRuntimeService
	) { }

	getToolData(): IToolData {
		return {
			id: GetTicketsToolId,
			toolReferenceName: 'GET_TICKETS',
			displayName: localize('workflow.tool.getTickets.displayName', "Get Tickets"),
			userDescription: localize('workflow.tool.getTickets.userDescription', "Search tickets by type, status, title, or folder"),
			modelDescription: 'Search for SEVERAL tickets at once. Filters (ticket_type, status, title, path) are combined with AND; at least one filter is required, otherwise it is an error (limit and field are not filters). '
				+ 'The search covers every ticket known in the open workspaces: workspace_uri does NOT limit it (it is only the base of a relative path); to stay in one workspace pass path = that workspace folder (or a folder inside it). '
				+ 'Returns a list of {ticketId, ticketName, ticketType, title, status, priority, entityUri, customMetadata} (subWorkflow too for a Sub-Workflow ticket). '
				+ 'With field: a list of {ticketId, entityUri, field, value, found}, one per ticket in the same order, so each value maps back to its ticket; field is a top-level name (ticketId, ticketName, ticketType, title, status, priority, entityUri, customMetadata) or a card label in customMetadata (exact name first, then any case); a ticket without that field has value null and found false. Use GET_TICKET to read one known ticket in full.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.search,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_uri: { type: 'string', description: 'The workspace folder (absolute path or file:// URI). Relative `path` filters are resolved against it. It does not limit the search to that workspace (use path for that).' },
					ticket_type: { type: 'string', description: 'Ticket template (type) id, exact match, case-insensitive.' },
					status: { type: 'string', description: 'Ticket status, exact match, case-insensitive (e.g. "Todo", "Done").' },
					title: { type: 'string', description: 'Substring of the ticket title or folder name, case-insensitive.' },
					path: { type: 'string', description: 'Only tickets inside this folder (absolute, or relative to workspace_uri), the folder\'s own ticket included.' },
					field: { type: 'string', description: 'Return only this field for each ticket, as {ticketId, entityUri, field, value, found}: e.g. \'status\' or a card label such as \'Amount\'. Missing on a ticket: value null, found false.' },
					limit: { type: 'number', description: 'Maximum number of tickets to return. Default: no limit.' }
				},
				required: ['workspace_uri']
			}
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('workflow.tool.getTickets.invoking', "Searching tickets..."),
			pastTenseMessage: localize('workflow.tool.getTickets.done', "Searched tickets")
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_uri, ticket_type, status, title, path, field, limit } = invocation.parameters || {};
			if (!workspace_uri) {
				return toolError('\'workspace_uri\' is required.');
			}
			const query: Record<string, unknown> = {};
			if (ticket_type) { query.ticket_type = ticket_type; }
			if (status) { query.status = status; }
			if (title) { query.title = title; }
			if (path) { query.path = path; }
			// ANYAG-0362: limit and field shape the result, they are not filters
			if (Object.keys(query).length === 0) {
				return toolError(GET_TICKETS_NO_FILTER_ERROR);
			}
			if (limit) { query.limit = limit; }
			const res = await this.ticketRuntimeService.getTickets(workspace_uri, query);
			const list = (Array.isArray(res) ? res : []) as Record<string, unknown>[];
			const fieldName = typeof field === 'string' ? field.trim() : '';
			if (fieldName) {
				// ANYAG-0376: each value keeps its ticket's identity; a missing field is null + found: false
				const values = list.map(ticket => ticketFieldItem(ticket, fieldName));
				const missing = values.filter(v => !v.found).length;
				return toolResult(values, `Found ${values.length} ticket(s)${missing > 0 ? `; ${missing} of them have no field '${fieldName}' (value null)` : ''}`);
			}
			return toolResult(list, `Found ${list.length} ticket(s)`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 7. anyagent_run_ticket (reference name RUN_TICKETS, CI-74)
// -------------------------------------------------------------

/** Finds the workspace and the ticket folder the same way as the other anyagent_* tools (TicketDataEngine). */
export interface IRunTicketTargetResolver {
	findWorkspaceUri(workspaceId?: string, ticketId?: string): Promise<URI | undefined>;
	resolveTicketPaths(workspaceUri: URI, ticketIdOrPath: string): Promise<{ readonly folderUri: URI; readonly ticketId: string } | undefined>;
}

/** Longest text kept for a step's output / error in the tool result. */
export const RUN_TICKET_TOOL_TEXT_LIMIT = 400;

function truncateForTool(value: unknown, max = RUN_TICKET_TOOL_TEXT_LIMIT): string | undefined {
	if (value === undefined) {
		return undefined;
	}
	let text: string;
	if (typeof value === 'string') {
		text = value;
	} else {
		try {
			text = JSON.stringify(value) ?? String(value);
		} catch {
			text = String(value);
		}
	}
	return text.length > max ? `${text.slice(0, max)}… [${text.length - max} more characters]` : text;
}

/** One step of {@link IRunTicketToolSummary}. */
export interface IRunTicketToolStep {
	readonly label: string;
	readonly type: string;
	/**
	 * `failed (ignored)`: the card failed but its "Ignore error" switch let the run go on (CI-71). `skipped`: the card did
	 * NOT run (see `reason`, e.g. `disabled`); it is neither a success nor a failure (CI-78).
	 */
	readonly status: 'success' | 'skipped' | 'failed' | 'failed (ignored)';
	/** CI-78: why a skipped card did not run, e.g. `disabled`. */
	readonly reason?: string;
	readonly durationMs: number;
	readonly output?: string;
	readonly error?: string;
}

/** What anyagent_run_ticket returns to the AI: the outcome first, then the details. */
export interface IRunTicketToolSummary {
	readonly success: boolean;
	readonly ticketId: string;
	readonly title?: string;
	readonly runBy: string;
	readonly durationMs: number;
	/** The first failed step and why it failed (a component error or a Check that did not pass); null on success. */
	readonly failedStep: { readonly label: string; readonly type: string; readonly reason: string } | null;
	/** Set when the run could not start or stopped before any step failed (e.g. ticket not found, Stop). */
	readonly error?: string;
	/** CI-78: the step counts, e.g. "7 steps: 5 succeeded, 2 skipped (disabled)". */
	readonly stepCounts: string;
	/** Every Check card that ran (a skipped Check did not run and is not listed): passed = the Check output true. */
	readonly checks: readonly { readonly label: string; readonly passed: boolean; readonly reason?: string }[];
	/** Cards that failed with "Ignore error" on: they did not fail the run. */
	readonly ignoredFailures: readonly { readonly label: string; readonly type: string; readonly error?: string }[];
	/** Each card of a ticket run (not set for a workflow ticket: see `nodes`). */
	readonly steps?: readonly IRunTicketToolStep[];
	/** CI-80: `workflow` when the ticket is a workflow: its flowchart ran and `nodes` lists the nodes that ran. */
	readonly kind?: 'workflow';
	/** CI-80: a workflow ticket's nodes that ran, in order, listed like `steps` (type `workflow_node`). */
	readonly nodes?: readonly IRunTicketToolStep[];
	/** CI-80: a workflow ticket that waits for a person (Button Group / review): the node it waits at. */
	readonly waitingAt?: string;
	/** CI-80: a workflow ticket's run outcome: success, failed, waiting (for a person) or stopped. */
	readonly outcome?: 'success' | 'failed' | 'waiting' | 'stopped';
	/** CI-144: a workflow ticket's run ID (for anyagent_get_workflow_state / anyagent_stop_workflow). */
	readonly runId?: string;
	readonly output?: string;
	/** The ticket's Status after the run (the "After a run" setting may have changed it), when it could be read. */
	readonly statusAfterRun?: string;
	/** CI-252: why the "After a run" setting was not applied: not all of the work is done or checked. */
	readonly statusNote?: string;
}

/** The part of a ticket run result the summary reads (ITicketRunResult). */
export interface IRunTicketResultLike {
	readonly success: boolean;
	readonly ticketId: string;
	/** CI-80: set for a workflow ticket (its flowchart ran; `stepResults` are its nodes). */
	readonly kind?: 'ticket' | 'workflow';
	readonly status?: 'success' | 'failed' | 'waiting' | 'stopped';
	/** CI-80: the failing node of a failed workflow run. */
	readonly failedStep?: string;
	/** CI-80: the node a waiting workflow run waits at. */
	readonly waitingAt?: string;
	/** CI-144: the workflow run's ID (a workflow ticket only). */
	readonly workflowRunId?: string;
	readonly statusNote?: string;
	readonly title?: string;
	readonly durationMs: number;
	readonly output?: unknown;
	readonly error?: string;
	readonly stepResults?: readonly {
		readonly fieldLabel: string;
		readonly fieldType: string;
		readonly status: 'success' | 'skipped' | 'failed';
		readonly skipReason?: string;
		readonly durationMs: number;
		readonly output?: unknown;
		readonly error?: string;
		readonly failureIgnored?: boolean;
		readonly details?: { readonly [key: string]: unknown };
	}[];
}

/** The tool result of a ticket run (CI-74): success, failed step and reason, Checks, ignored failures, each step. */
export function summarizeTicketRunForTool(result: IRunTicketResultLike, runBy: string, statusAfterRun?: string): IRunTicketToolSummary {
	const stepResults = result.stepResults ?? [];
	const failed = stepResults.find(s => s.status === 'failed');
	const steps: IRunTicketToolStep[] = stepResults.map(s => {
		const step: { -readonly [K in keyof IRunTicketToolStep]: IRunTicketToolStep[K] } = {
			label: s.fieldLabel,
			type: s.fieldType,
			status: s.failureIgnored ? 'failed (ignored)' : s.status,
			durationMs: s.durationMs
		};
		const reason = stepSkipReason(s);
		if (reason) {
			step.reason = reason;
		}
		const output = truncateForTool(s.output);
		const error = truncateForTool(s.error);
		if (output !== undefined) {
			step.output = output;
		}
		if (error !== undefined) {
			step.error = error;
		}
		return step;
	});
	const isWorkflow = result.kind === 'workflow';
	const counts = describeStepCounts(countStepOutcomes(stepResults));
	const summary: { -readonly [K in keyof IRunTicketToolSummary]: IRunTicketToolSummary[K] } = {
		success: result.success,
		ticketId: result.ticketId,
		title: result.title,
		runBy,
		durationMs: result.durationMs,
		failedStep: failed ? { label: failed.fieldLabel, type: failed.fieldType, reason: truncateForTool(failed.error || `Step '${failed.fieldLabel}' failed`, 1000) ?? '' } : null,
		// CI-80: a workflow ticket counts its nodes ("3 nodes: 3 succeeded")
		stepCounts: isWorkflow ? counts.replace(/^(\d+) steps?:/, (_m, n) => `${n} node${n === '1' ? '' : 's'}:`) : counts,
		checks: stepResults.filter(s => s.fieldType === 'check' && s.status !== 'skipped').map(s => s.status === 'success'
			? { label: s.fieldLabel, passed: true }
			: { label: s.fieldLabel, passed: false, reason: truncateForTool(s.error) }),
		ignoredFailures: stepResults.filter(s => s.failureIgnored).map(s => ({ label: s.fieldLabel, type: s.fieldType, error: truncateForTool(s.error) })),
		...(isWorkflow ? { kind: 'workflow' as const, nodes: steps } : { steps }),
		output: truncateForTool(result.output)
	};
	if (isWorkflow && result.status) {
		summary.outcome = result.status;
	}
	if (isWorkflow && result.workflowRunId) {
		summary.runId = result.workflowRunId;
	}
	if (result.waitingAt) {
		summary.waitingAt = result.waitingAt;
	}
	if (!result.success && !failed && result.error) {
		summary.error = truncateForTool(result.error, 1000);
	}
	if (statusAfterRun) {
		summary.statusAfterRun = statusAfterRun;
	}
	if (result.statusNote) {
		summary.statusNote = result.statusNote;
	}
	return summary;
}

/** CI-278: what anyagent_run_ticket returns when the run waits for a person: the call went well, the run is not finished. */
export interface IWaitingTicketRunSummary extends Omit<IRunTicketToolSummary, 'failedStep'> {
	readonly finished: false;
	readonly message: string;
	readonly waitingFor: readonly IRunWait[];
	readonly only_card?: string;
}

export function summarizeWaitingTicketRun(waiting: readonly IPendingHumanDecision[], run: { readonly ticketId: string; readonly runBy: string; readonly durationMs: number; readonly stepResults: IRunTicketResultLike['stepResults']; readonly onlyCard?: string }): IWaitingTicketRunSummary {
	const waitingFor = waiting.map(describeRunWait);
	// the outermost run: the one to look at, to stop, and that goes on
	const runId = waiting[0].workflowRunIds?.[0] ?? waiting[0].workflowRunId;
	const steps = run.stepResults ?? [];
	const isWorkflow = steps.some(s => s.fieldType === WORKFLOW_NODE_STEP_TYPE);
	const { failedStep: _failed, success: _success, ticketId, ...rest } = summarizeTicketRunForTool({ success: true, ticketId: run.ticketId, durationMs: run.durationMs, stepResults: steps, status: 'waiting', ...(isWorkflow ? { kind: 'workflow' as const } : {}) }, run.runBy);
	return {
		success: true,
		finished: false,
		outcome: 'waiting',
		message: runWaitMessage(`the run of ticket ${ticketId}${runId ? ` (run ${runId})` : ''}`, waitingFor),
		ticketId,
		...(runId ? { runId } : {}),
		waitingAt: waitingFor[0].node ?? waitingFor[0].card,
		waitingFor,
		...(run.onlyCard ? { only_card: run.onlyCard } : {}),
		...rest
	};
}

/** One line for the chat: "Ticket X passed …" / "Ticket X failed at 'Y': reason". */
export function describeTicketRunForTool(summary: IRunTicketToolSummary): string {
	if (summary.kind === 'workflow') {
		// CI-80: a workflow ticket ran its flowchart
		const what = `Workflow ticket '${summary.ticketId}'`;
		switch (summary.outcome) {
			case 'waiting': return `${what} is waiting for a person at '${summary.waitingAt ?? 'a decision'}' (${summary.stepCounts} so far); the run goes on when someone decides`;
			case 'stopped': return `${what} was stopped (${summary.stepCounts})`;
		}
		if (summary.success) {
			return `${what} ran successfully in ${summary.durationMs}ms (${summary.stepCounts})`;
		}
		if (summary.failedStep) {
			return `${what} failed at node '${summary.failedStep.label}': ${summary.failedStep.reason}`;
		}
		return `${what} failed: ${summary.error || 'unknown error'}`;
	}
	const checks = summary.checks.length ? `, ${summary.checks.filter(c => c.passed).length}/${summary.checks.length} Checks passed` : '';
	if (summary.success) {
		// CI-78: the step counts name the skipped (did not run) and ignored-failure cards; never "all steps succeeded"
		return `Ticket '${summary.ticketId}' ran successfully in ${summary.durationMs}ms (${summary.stepCounts}${checks})`;
	}
	if (summary.failedStep) {
		return `Ticket '${summary.ticketId}' failed at '${summary.failedStep.label}': ${summary.failedStep.reason}`;
	}
	return `Ticket '${summary.ticketId}' did not run: ${summary.error || 'unknown error'}`;
}

/**
 * CI-287: Stop on the AI ends the wait for a run it started, and the run is told to stop. Once the tool has answered the run
 * is on its own: one that waits for a person stays open, also when the AI is stopped later.
 */
function stopWithCall(token: CancellationToken) {
	let isOver = false;
	return {
		isCancelled: () => !isOver && token.isCancellationRequested,
		/** Undefined: stopped before it ended. */
		orEnd: async <T>(run: Promise<T>): Promise<T | undefined> => {
			const result = await raceCancellation(run, token);
			isOver ||= result !== undefined;
			return result;
		},
		/** The run goes on without the AI. */
		letGo: () => { isOver = true; }
	};
}

function stoppedRunResult(ticketId: string, withChildren: boolean): IToolResult {
	const message = `Stopped: the run of ticket '${ticketId}'${withChildren ? ' and its children' : ''} was told to stop. A card that was at work may still finish; no further card${withChildren ? ' or ticket' : ''} starts. The result of the run is not known here.`;
	return toolResult({ success: false, finished: false, outcome: 'stopped', ticketId, message }, message);
}

/** CI-75: runs a ticket and its children (post-order) as the AI Agent; see runTicketWithChildren.ts. */
export type RunTicketWithChildrenRunner = (args: { readonly workspaceUri: URI; readonly folder: URI; readonly runByName?: string; readonly inputParams?: Record<string, unknown>; readonly aiCallId?: string; readonly isCancelled?: () => boolean }) => Promise<IRunWithChildrenSummary>;

export class RunTicketTool implements IToolImpl {
	constructor(
		// CI-141: only these two (an AI Agent card passes a wrapper that adds its call chain)
		private readonly ticketRuntimeService: Pick<ITicketWorkflowRuntimeService, 'runTicket' | 'getTicket'>,
		private readonly resolver: IRunTicketTargetResolver,
		private readonly runWithChildren?: RunTicketWithChildrenRunner,
		private readonly waits?: IHumanWaits
	) { }

	getToolData(): IToolData {
		return {
			id: RunTicketToolId,
			toolReferenceName: RunTicketToolReferenceName,
			displayName: localize('workflow.tool.runTicket.displayName', "Run Ticket"),
			userDescription: localize('workflow.tool.runTicket.userDescription', "Run a ticket exactly like its Run button"),
			modelDescription: 'Run ONE ticket exactly like the Run button on its ticket page (or, with only_card, only one of its cards): its components run from top to bottom, the run is recorded in the ticket\'s last run record (last_run.json, with runBy "AI Agent"), Check cards are judged the same way (a Check that does not pass fails the run), and the "After a run" status setting changes the ticket\'s Status the same way. A run may have real effects (shell, git, HTTP, AI prompts): only run a ticket when the user asked for it. Returns: success, failedStep (the first failed card and the reason), checks (each Check and whether it passed), ignoredFailures (cards that failed with "Ignore error" on, which do not fail the run), steps (each card\'s status and its output, truncated), stepCounts (e.g. "7 steps: 5 succeeded, 2 skipped (disabled)"), and statusAfterRun. A step with status "skipped" (reason "disabled": the card is disabled) did NOT run: it produced no output and had no effect, it is neither a success nor a failure, and it does not fail the run; never tell the user a skipped card ran or executed normally. A workflow ticket (type workflow) runs its flowchart exactly like the Run button of the workflow editor: the result then has kind "workflow", nodes (each node that ran, in order, listed like steps) instead of steps, failedStep (the node that failed and why: a failing component or a Check in that node), outcome (success, failed or stopped) and runId (the workflow run, for anyagent_get_workflow_state and anyagent_stop_workflow). When the run comes to a button only a person presses (an Action Buttons card, the database confirmation of a Data Table; also inside a child ticket or a Sub-Workflow), this tool returns at once with finished: false, outcome "waiting", waitingFor (node, card, buttons) and message: the run is not finished, it stays open and goes on when the button is pressed. Tell the user which button to press; do not run the ticket again. With include_children: true it runs the ticket\'s descendant tickets first, deepest first, then the ticket itself (like "Run Ticket and Its Children" in the Workspaces tree): every descendant ticket runs (a ticket without runnable cards runs too, with nothing to do), plus the tickets they depend on outside the tree (transitively), children before parents and dependencies before the tickets that depend on them (a ticket in a cycle may run twice); Removed ones are skipped, a failing ticket does not stop the others, a ticket waiting for a person is left waiting and the others go on; it returns the plan (the numbered run order with notes) and each run\'s outcome (succeeded / failed / waiting; for a ticket with Check cards also its Check result) and the ticket\'s Status at the end. input_params apply only to the named ticket\'s run, never to its descendants or dependencies.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.playCircle,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: 'The workspace: its root ticket ID (e.g. \'ANYAG-0000\'), code (\'ANYAG\'), name or absolute folder path. Optional: left out (or \'current\' / \'/\'), the workspace is found from the ticket ID\'s prefix, else the current workspace is used. A name that matches no workspace is an error listing the workspaces.'
					},
					ticket_id: {
						type: 'string',
						description: 'The ticket to run: its ID (e.g. \'ANYAG-0202\') or its Ticket Path (e.g. \'ANYAG-0201/ANYAG-0202\'; use it when the same ID exists in more than one folder).'
					},
					input_params: {
						type: 'object',
						description: 'Optional values for the ticket\'s variables for this run only (like a workflow passing parameters). With include_children they apply to the named ticket only, not to its descendants or dependencies.'
					},
					agent_name: {
						type: 'string',
						description: 'Optional: your agent name, recorded with the run (runBy "AI Agent (<name>)").'
					},
					include_children: {
						type: 'boolean',
						description: 'Optional: true runs the ticket\'s descendant tickets first (deepest first), then the ticket itself, and returns a summary of every run.'
					},
					only_card: {
						type: 'string',
						description: 'Optional: run ONLY this card of the ticket (its title or id), e.g. an AI Agent card. The other cards do not run (their saved values are used), Check cards are not judged, the ticket\'s Status and last run record do not change. The card\'s value is saved as in a whole run. Returns the card\'s output, and for an AI Agent card also stopReason, steps, toolCalls, the tools it used and changes (what its successful tool calls changed: tickets created / changed / removed, templates changed, tickets and workflows run, workspaces added). Not together with include_children.'
					}
				},
				required: ['ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = context.parameters?.ticket_id || '';
		return {
			invocationMessage: localize('workflow.tool.runTicket.invoking', "Running ticket '{0}'...", tid),
			pastTenseMessage: localize('workflow.tool.runTicket.done', "Ran ticket '{0}'", tid)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const stopped = stopWithCall(token);
		try {
			const { workspace_id, ticket_id, input_params, agent_name, include_children, only_card } = invocation.parameters || {};
			// CI-126: no parent_path: a ticket is named by its ID or Ticket Path
			const parentPathError = removedParentPathError(invocation.parameters);
			if (parentPathError) {
				return toolError(parentPathError);
			}
			if (!ticket_id) {
				return toolError('\'ticket_id\' is required.');
			}
			// CI-136: workspace_id is optional, found like the other ticket tools find it (the ticket ID's prefix, else the
			// current workspace); a name that matches no workspace is the ticket tools' error listing the workspaces
			const workspaceId = typeof workspace_id === 'string' && workspace_id.trim() ? workspace_id.trim() : undefined;
			const wsUri = await this.resolver.findWorkspaceUri(workspaceId, String(ticket_id));
			if (!wsUri) {
				return toolError(`Workspace '${workspaceId ?? ''}' was not found. No workspace is open in AnyAgent.`);
			}
			const paths = await this.resolver.resolveTicketPaths(wsUri, String(ticket_id));
			if (!paths) {
				return toolError(`Ticket '${ticket_id}' not found in workspace '${workspaceId ?? wsUri.fsPath}'.`);
			}
			const agentName = typeof agent_name === 'string' && agent_name.trim() ? agent_name.trim() : undefined;
			const hasInputParams = !!input_params && typeof input_params === 'object' && !Array.isArray(input_params);
			const inputParams: Record<string, unknown> | undefined = hasInputParams ? input_params : undefined;
			const onlyCard = typeof only_card === 'string' && only_card.trim() ? only_card.trim() : undefined;
			if (onlyCard && (include_children === true || include_children === 'true')) {
				return toolError('only_card and include_children cannot be used together.');
			}
			if (include_children === true || include_children === 'true') {
				if (!this.runWithChildren) {
					return toolError('Running a ticket with its children is not available here.');
				}
				// ANYAG-0349: input_params go to the named ticket's run only (not to its descendants or dependencies)
				const summary = await stopped.orEnd(this.runWithChildren({ workspaceUri: wsUri, folder: paths.folderUri, runByName: agentName, inputParams, isCancelled: stopped.isCancelled, ...(this.waits ? { aiCallId: invocation.callId } : {}) }));
				if (!summary) {
					return stoppedRunResult(paths.ticketId, true);
				}
				const waitingFor = summary.items.flatMap(i => i.waitingFor ?? []);
				if (waitingFor.length) {
					return toolResult({ success: true, finished: false, message: runWaitMessage(`the run of ${summary.rootId} and its children`, waitingFor), waitingFor, ...summary }, describeRunWithChildrenSummary(summary));
				}
				return toolResult(summary, describeRunWithChildrenSummary(summary));
			}
			const waits = this.waits;
			const stepsSoFar: NonNullable<IRunTicketResultLike['stepResults']>[number][] = [];
			const startedAt = Date.now();
			const running = this.ticketRuntimeService.runTicket({
				workspaceUri: wsUri,
				// the resolved folder: the runtime runs exactly this ticket
				ticketIdOrPath: paths.folderUri.toString(),
				inputParams,
				runBy: 'AI Agent',
				runByName: agentName,
				onlyFieldId: onlyCard,
				isCancelled: stopped.isCancelled,
				...(waits ? { callChain: withAiCall(createSubWorkflowCallChain(), invocation.callId), onStepProgress: step => { stepsSoFar.push(step); } } : {})
			});
			// CI-278: a button only a person presses: the AI gets its answer now, the run stays open
			const ended = stopped.orEnd(running);
			const first = waits ? await endedOrWaiting(ended, waits, () => waitsOfAiCall(waits, invocation.callId)) : { ended: await ended };
			if (hasKey(first, { waiting: true })) {
				stopped.letGo();
				const waiting = summarizeWaitingTicketRun(first.waiting, { ticketId: paths.ticketId, runBy: agentName ? `AI Agent (${agentName})` : 'AI Agent', durationMs: Date.now() - startedAt, stepResults: [...stepsSoFar], onlyCard });
				return toolResult(waiting, waiting.message);
			}
			const res = first.ended;
			if (!res) {
				return stoppedRunResult(paths.ticketId, false);
			}
			let statusAfterRun: string | undefined;
			try {
				const after = await this.ticketRuntimeService.getTicket(wsUri, paths.folderUri.toString());
				statusAfterRun = after.success ? after.status : undefined;
			} catch {
				// the summary goes without it
			}
			const summary = summarizeTicketRunForTool({ ...res, ticketId: res.ticketId || paths.ticketId }, agentName ? `AI Agent (${agentName})` : 'AI Agent', statusAfterRun);
			if (onlyCard) {
				// CI-140: the one card's result (an AI Agent card: its stop reason, steps and the tools it used)
				const step = res.stepResults.find(r => r.status !== 'skipped') ?? res.stepResults[0];
				const details = (step?.details ?? {}) as Record<string, unknown>;
				const card = {
					only_card: onlyCard,
					card: step ? {
						title: step.fieldLabel,
						type: step.fieldType,
						status: step.status,
						output: step.output,
						...(step.error ? { error: step.error } : {}),
						...(step.fieldType === 'ai_agent' ? { stopReason: details.stopReason, steps: details.steps, toolCalls: details.toolCalls, summary: details.summary, notices: details.notices, changes: details.changes } : {})
					} : undefined
				};
				const merged = { ...summary, ...card };
				return toolResult(merged, `${describeTicketRunForTool(summary)} (only card '${onlyCard}')`);
			}
			return toolResult(summary, describeTicketRunForTool(summary));
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 8. GET_PRIMITIVES_CATALOG
// -------------------------------------------------------------
/** CI-148: the first sentence of a catalog description (at most 240 characters). */
function catalogFirstSentence(text: string | undefined): string {
	const t = String(text ?? '').replace(/\s+/g, ' ').trim();
	const end = t.search(/[.!?](\s|$)/);
	const first = end > 0 && end < 240 ? t.slice(0, end + 1) : t.slice(0, 240);
	return first.length < t.length ? `${first} …` : first;
}

export class GetPrimitivesCatalogTool implements IToolImpl {
	constructor(
		private readonly ticketRuntimeService: ITicketWorkflowRuntimeService
	) { }

	getToolData(): IToolData {
		return {
			id: GetPrimitivesCatalogToolId,
			toolReferenceName: 'GET_PRIMITIVES_CATALOG',
			displayName: localize('workflow.tool.catalog.displayName', "Get Primitives Catalog"),
			userDescription: localize('workflow.tool.catalog.userDescription', "Get all Base Primitives and Reusable Classes with their runtime execution specifications"),
			modelDescription: 'Retrieve the live catalog of every Base Primitive (component type) and Reusable Class. Without type: a summary of each (type, label, category, where it can be used, its first sentence). With type (e.g. \'python\' or \'class_<id>\'): that one in full, with data category, supported inputs, outputs, execution behavior and notes. The list is generated at call time, so its length reflects the current system.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.library,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_uri: {
						type: 'string',
						description: 'Optional workspace URI to include workspace-specific Reusable Classes.'
					},
					type: {
						type: 'string',
						description: 'Optional: one component type (e.g. \'python\') or reusable class (\'class_<id>\') to return in full. Without it the catalog is a summary (the full catalog is longer than a model reads at once).'
					}
				}
			}
		};
	}

	async prepareToolInvocation(_context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		return {
			invocationMessage: localize('workflow.tool.catalog.invoking', "Retrieving primitives catalog..."),
			pastTenseMessage: localize('workflow.tool.catalog.done', "Retrieved primitives catalog")
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_uri, type } = invocation.parameters;
			const catalog = await this.ticketRuntimeService.getPrimitivesCatalog(workspace_uri);
			const wanted = typeof type === 'string' ? type.trim().toLowerCase() : '';
			if (wanted) {
				const item = catalog.find(p => p.type.toLowerCase() === wanted);
				if (!item) {
					return toolError(`Unknown type '${type}'. Known types: ${catalog.map(p => p.type).join(', ')}.`);
				}
				return toolResult({ total: 1, primitives: [item] }, `Retrieved ${item.type} (${item.label}) from the catalog.`);
			}
			// CI-148: the full catalog is about 80k characters; the summary names each entry, `type` gives one in full
			const summary = catalog.map(p => ({ type: p.type, label: p.label, category: p.category, ...(p.usableIn ? { usableIn: p.usableIn } : {}), summary: catalogFirstSentence(p.description) }));
			return toolResult({ total: catalog.length, primitives: summary, detail_hint: 'A summary: call GET_PRIMITIVES_CATALOG with type for one entry in full (inputs, outputs, execution behavior, notes).' }, `Retrieved catalog with ${catalog.length} primitives and classes.`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}

// -------------------------------------------------------------
// 9. GET_OUTPUTS
// -------------------------------------------------------------

/** ANYAG-0377: the identity of a ticket argument (string or ticket handle), for comparing ticket_id / ticket / ticket_id_or_path. */
function ticketArgumentIdentity(value: unknown): string {
	if (value && typeof value === 'object') {
		const v = value as Record<string, unknown>;
		return String(v.ticketId || v.ticket_id || v.id || v.ticketName || v.ticket_name || v.entityUri || '').trim().toLowerCase();
	}
	return String(value ?? '').trim().toLowerCase();
}

export class GetOutputsTool implements IToolImpl {
	constructor(
		private readonly ticketRuntimeService: ITicketWorkflowRuntimeService
	) { }

	getToolData(): IToolData {
		return {
			id: GetOutputsToolId,
			toolReferenceName: 'GET_OUTPUTS',
			displayName: localize('workflow.tool.getOutputs.displayName', "Get Outputs"),
			userDescription: localize('workflow.tool.getOutputs.userDescription', "Retrieve only the structured Output component fields of a ticket"),
			modelDescription: 'Retrieve the OUTPUT component dictionary {label: value} of ONE ticket. Returns null if the ticket template has no OUTPUT component; an output item without a value is null. A ticket that cannot be found is an error (never null). '
				+ 'Name the ticket with ticket_id (a string) or ticket (a ticket object returned by another tool, e.g. GET_TICKETS / CREATE_TICKETS, or a string); ticket_id_or_path is accepted as a third spelling. Give one of them. '
				+ 'When several are given they must name the same ticket: each is first compared as text (a string as a whole, trimmed, any case: an ID, a path and a title are not told apart; a ticket object by its ticketId, else ticket_id / id / ticketName / ticket_name / entityUri). Equal texts: the same ticket. Different texts: each is found like GET_TICKET and they must find the same folder (e.g. ticket_id "DEMO-0003" and ticket "/ws/DEMO-0001/DEMO-0003" agree); different folders, or one not found, is an error listing what each found ("The ticket arguments name different tickets: ticket_id \'demo-0003\' -> file:///.../DEMO-0003, ticket \'demo-0004\' -> file:///.../DEMO-0004. ..."), and nothing is read. When they agree, the ticket object is used (its entityUri); without one, the first of ticket_id, ticket, ticket_id_or_path. '
				+ 'The ticket is found like GET_TICKET finds it. workspace_uri (recommended) is searched first and wins over same-ID tickets elsewhere; without it every open workspace is searched, and an ID held by tickets in several workspaces is an "Ambiguous ticket" error (pass workspace_uri, or the absolute folder path).',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.output,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_uri: {
						type: 'string',
						description: 'Recommended: the workspace folder (absolute path or file:// URI). Omitted: every open workspace is searched (an ID found in several of them is an error).'
					},
					ticket_id: {
						type: 'string',
						description: 'Ticket ID, folder name, relative path or absolute folder path (e.g. \'DEMO-0003\'). Give this or ticket.'
					},
					ticket: {
						description: 'A ticket object returned by another tool (its ticketId / entityUri are used) or a string (ticket ID, folder name, relative or absolute path, matched like ticket_id). Give this or ticket_id; when both are given they must find the same ticket folder.'
					},
					ticket_id_or_path: {
						type: 'string',
						description: 'Same as ticket_id (the name GET_TICKET uses). When given with ticket_id or ticket, they must find the same ticket folder.'
					}
				}
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = context.parameters?.ticket_id || context.parameters?.ticket || '';
		const label = typeof tid === 'object' ? (tid.ticketId || tid.ticketName || 'ticket') : String(tid);
		return {
			invocationMessage: localize('workflow.tool.getOutputs.invoking', "Fetching outputs for ticket '{0}'...", label),
			pastTenseMessage: localize('workflow.tool.getOutputs.done', "Fetched outputs for ticket '{0}'", label)
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, _token: CancellationToken): Promise<IToolResult> {
		try {
			const { workspace_uri, ticket_id, ticket, ticket_id_or_path } = invocation.parameters || {};
			const given = ([['ticket_id', ticket_id], ['ticket', ticket], ['ticket_id_or_path', ticket_id_or_path]] as [string, unknown][])
				.filter(([, v]) => v !== undefined && v !== null && v !== '');
			if (given.length === 0) {
				return toolError('Either \'ticket_id\' or \'ticket\' is required.');
			}
			// ANYAG-0377 / ANYAG-0385: several ticket arguments must name the same ticket. Same text (trimmed, any case): fine.
			// Different texts (e.g. an ID and a path, or an ID and a ticket object): each is resolved like GET_TICKET and
			// they must find the same folder.
			const ws = workspace_uri || '';
			let target = (given.find(([, v]) => typeof v === 'object') ?? given[0])[1];
			let ticketRes: ITicketGetResult | undefined;
			if (new Set(given.map(([, v]) => ticketArgumentIdentity(v))).size > 1) {
				const resolved = await Promise.all(given.map(async ([k, v]) => ({ k, v, res: await this.ticketRuntimeService.getTicket(ws, v) })));
				const folders = new Set(resolved.map(r => r.res.success ? r.res.entityUri : `?${r.k}`));
				if (folders.size > 1) {
					const where = resolved.map(r => `${r.k} '${ticketArgumentIdentity(r.v)}' -> ${r.res.success ? r.res.entityUri : `not found (${r.res.error || 'no such ticket'})`}`).join(', ');
					return toolError(`The ticket arguments name different tickets: ${where}. Give only one of ticket_id / ticket.`);
				}
				const chosen = resolved.find(r => r.v === target) ?? resolved[0];
				target = chosen.v;
				ticketRes = chosen.res;
			}
			// a ticket object carries its folder (entityUri): it is used when given
			ticketRes ??= await this.ticketRuntimeService.getTicket(ws, target);
			let outputs: Record<string, unknown> | null;
			if (ticketRes.success) {
				// exactly the ticket found above
				outputs = await this.ticketRuntimeService.getOutputs(ws, ticketRes.entityUri);
			} else if (target && typeof target === 'object' && ((target as Record<string, unknown>).customMetadata || (target as Record<string, unknown>).fields)) {
				// an in-memory ticket object (not saved as a folder): its own values
				outputs = await this.ticketRuntimeService.getOutputs(ws, target);
			} else {
				// ANYAG-0377: a ticket that is not found is an error (it used to return null like "no OUTPUT component")
				return toolError(ticketRes.error || `Ticket '${ticketArgumentIdentity(target)}' not found.`);
			}
			return toolResult(outputs, outputs === null ? `Ticket template has no OUTPUT component (returned None).` : `Retrieved ${Object.keys(outputs).length} output field(s).`);
		} catch (err) {
			return toolError(err.message || String(err));
		}
	}
}
