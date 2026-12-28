/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer } from '../../../../base/common/async.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { ITicketRunOrigin, ticketLastRunRecordFromSteps, writeTicketLastRunRecord } from '../../workspacesExplorer/common/ticketFailure.js';
import { readTicketStatus } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { openWorkOfRun, openWorkStatusNote } from '../common/runCompletionStatus.js';
import { ITicketRunActivityService } from '../common/ticketRunActivity.js';
import { IWorkflowExecutionRun } from '../common/workflowExecutionModel.js';
import { IWorkflowExecutionService } from '../common/workflowExecutionService.js';
import { ticketOutcomeOfWorkflowRun, workflowNodeStepResults, workflowRunFailure, workflowWaitingNodeLabel, WorkflowTicketRunOutcome } from '../common/workflowTicketRun.js';
import { workflowNodeDetails } from './ticketRunActivityService.js';
import { TicketRunLocation } from './ticketRunLocation.js';
import type { IPrimitiveExecutionStepResult, ITicketRunOptions, ITicketRunResult } from './ticketWorkflowRuntime.js';

/**
 * CI-80: runs a workflow ticket "as a ticket" (TicketWorkflowRuntime.runTicket: the Run button, the Workspaces tree's
 * "Run Ticket" / "Run Ticket and Its Children", anyagent_run_ticket, the CLI). Its flowchart runs through the workflow
 * engine exactly like the workflow editor's Run (standard mode, from Start), and the run is recorded like a ticket run:
 * - the run history (Records, UI-51) gets ONE record, begun here with who ran it, the batch and the previous status;
 *   the engine reports progress and waits into it, and this runner ends it with the outcome, the failing node, the
 *   node results and the status after the run;
 * - `last_run.json` (UI-20 / CI-74) is written when the run ends (with runBy), before the engine writes the status;
 * - the status after the run is the engine's (CI-58: the workflow's "On successful / failed run" setting), as for any
 *   workflow run; a stopped run changes nothing.
 * Outcomes: completed → success; failed → failed (the failing node is `failedStep`); waiting for a person (Button Group
 * / review) → waiting (a top-level run returns then; its record is finished when the run ends); stopped → stopped.
 */

export interface IWorkflowTicketRunnerDeps {
	readonly engine: Pick<IWorkflowExecutionService, 'executeWorkflow' | 'getActiveRun' | 'stopWorkflow' | 'whenRunEnded' | 'onDidChangeRunState'>;
	readonly fileService: IFileService;
	readonly logService: ILogService;
	readonly activity?: ITicketRunActivityService;
	/** UI-40: resolves once results may be written (signed in). */
	readonly whenWriteAllowed?: () => Promise<void>;
}

export interface IWorkflowTicketRunRequest {
	readonly options: ITicketRunOptions;
	readonly ticket: { readonly ticketId: string; readonly ticketName: string; readonly title?: string; readonly ticketType: string; readonly entityUri: string; readonly status?: string };
	readonly ticketFolder: URI;
	readonly workspace: URI;
	readonly origin?: ITicketRunOrigin;
	readonly isCancelled: () => boolean;
	/** Epoch ms the ticket run started. */
	readonly startTime: number;
}

/** How often a Stop request (isCancelled) is checked while the flowchart runs. */
const CANCEL_POLL_MS = 250;

/** Runs the flowchart of a workflow ticket; never rejects. */
export async function runWorkflowTicket(deps: IWorkflowTicketRunnerDeps, req: IWorkflowTicketRunRequest): Promise<ITicketRunResult> {
	const { options, ticket, ticketFolder } = req;
	const workflowUri = ticketFolder.toString();
	const base = { ticketId: ticket.ticketId, ticketName: ticket.ticketName, title: ticket.title, ticketType: ticket.ticketType, entityUri: ticket.entityUri, kind: 'workflow' as const };
	const failedResult = (error: string, extra: Partial<ITicketRunResult> = {}): ITicketRunResult => ({
		...base, success: false, status: 'failed', output: undefined, stepResults: [], contextVariables: {}, durationMs: Date.now() - req.startTime, error, ...extra
	});

	if (req.isCancelled()) {
		return failedResult('Ticket execution cancelled by Stop request');
	}
	const active = deps.engine.getActiveRun(workflowUri);
	if (active && (active.status === 'running' || active.status === 'waiting_human')) {
		return failedResult(`The workflow '${ticket.title || ticket.ticketId}' is already running (run #${active.runNumber ?? '?'}): wait for it to end or stop it, then run it again.`);
	}

	// UI-51: one run history record, begun here (who ran it, batch, previous status)
	let recordId: string | undefined;
	try {
		recordId = deps.activity?.beginRun({
			kind: 'workflow',
			ticketUri: ticketFolder,
			workspace: req.workspace,
			ticketId: ticket.ticketId,
			title: ticket.title,
			type: ticket.ticketType || 'workflow',
			runBy: req.origin?.by,
			runByName: req.origin?.name,
			previousStatus: ticket.status,
			batchId: options.runBatchId,
			batchRootId: options.runBatchRootId
		});
	} catch (err) {
		deps.logService.warn('[WorkflowTicketRunner] could not report the run start', err);
	}

	let run: IWorkflowExecutionRun;
	try {
		run = await deps.engine.executeWorkflow(workflowUri, {
			mode: 'standard',
			fullSpeed: false,
			...(options.inputParams ? { initialInputs: { ...options.inputParams } } : {}),
			...(options.callChain ? { callChain: options.callChain } : {}),
			...(recordId ? { historyRecordId: recordId } : {})
		});
	} catch (err) {
		const error = err?.message || String(err);
		if (recordId) {
			deps.activity?.endRun(recordId, { outcome: 'failed', error });
		}
		return failedResult(`The workflow could not start: ${error}`);
	}
	if (recordId && run.historyRecordId !== recordId) {
		// another run of this workflow started in the meantime: the engine handed that one back
		deps.activity?.endRun(recordId, { outcome: 'failed', error: 'The workflow was already running' });
		return failedResult(`The workflow '${ticket.title || ticket.ticketId}' is already running (run #${run.runNumber ?? '?'}): wait for it to end or stop it, then run it again.`);
	}
	deps.logService.info(`[WorkflowTicketRunner] Running workflow ticket '${ticket.ticketId}' as run #${run.runNumber ?? '?'} (${run.runId})`);

	// progress: node start / end, the wait for a person, the last_run record as soon as the run ends
	const disposables: IDisposable[] = [];
	// CI-243: the ticket may be moved or renamed while its flowchart runs: last_run.json goes where it is then
	const location = new TicketRunLocation(deps.fileService, ticketFolder, ticket.ticketId, req.workspace);
	disposables.push(location);
	const reported = new Set<string>();
	const totalNodes = Object.keys(run.nodeStates || {}).length;
	let startedNode: string | undefined;
	let waitingAt: string | undefined;
	let onWaiting: (() => void) | undefined;
	const waiting = new Promise<void>(resolve => { onWaiting = resolve; });
	let lastRunWrite: Promise<void> | undefined;
	const writeLastRun = (ended: IWorkflowExecutionRun) => {
		if (!lastRunWrite) {
			const outcome = ticketOutcomeOfWorkflowRun(ended.status) ?? 'failed';
			const failure = outcome === 'failed' ? workflowRunFailure(ended) : undefined;
			const steps = failure ? [{ status: 'failed', fieldLabel: failure.node, error: failure.error }] : [];
			lastRunWrite = (async () => {
				await deps.whenWriteAllowed?.();
				const folderNow = await location.resolve();
				if (!folderNow) {
					deps.logService.warn(`[WorkflowTicketRunner] '${ticket.ticketId}' is no longer at ${location.folder.toString()} and was not found in its workspace: last_run.json is not written`);
					return;
				}
				await writeTicketLastRunRecord(deps.fileService, folderNow, ticketLastRunRecordFromSteps(steps, new Date(ended.completedAt ?? Date.now()), outcome === 'stopped', req.origin));
			})().catch(err => deps.logService.warn('[WorkflowTicketRunner] could not write last_run.json', err));
		}
		return lastRunWrite;
	};
	const observe = (r: IWorkflowExecutionRun) => {
		if (r.runId !== run.runId) {
			return;
		}
		if (r.currentNodeId && r.currentNodeId !== startedNode && r.nodeStates?.[r.currentNodeId]?.status === 'running') {
			startedNode = r.currentNodeId;
			const st = r.nodeStates[r.currentNodeId];
			try { options.onStepStart?.({ fieldId: st.nodeId, fieldLabel: st.nodeLabel || st.nodeId, fieldType: 'workflow_node', stepIndex: reported.size + 1, totalSteps: totalNodes }); } catch { }
		}
		for (const step of workflowNodeStepResults(r)) {
			if (!reported.has(step.fieldId)) {
				reported.add(step.fieldId);
				try { options.onStepProgress?.(step as IPrimitiveExecutionStepResult, reported.size, totalNodes); } catch { }
			}
		}
		if (r.status === 'waiting_human' && waitingAt === undefined) {
			waitingAt = workflowWaitingNodeLabel(r) ?? 'a decision';
			// the same signal a ticket's Button Group gives ("Run … and its children" leaves the ticket waiting)
			try { options.onStepMessage?.({ fieldId: r.currentNodeId ?? '', fieldLabel: waitingAt, fieldType: 'button_group', message: 'Waiting for your decision' }); } catch { }
			onWaiting?.();
		} else if (r.status === 'running' && waitingAt !== undefined) {
			waitingAt = undefined;
		}
		if (r.status === 'completed' || r.status === 'failed' || r.status === 'stopped') {
			void writeLastRun(r);
		}
	};
	disposables.push(deps.engine.onDidChangeRunState(observe));
	let stopRequested = false;
	const poll = new IntervalTimer();
	poll.cancelAndSet(() => {
		if (!stopRequested && req.isCancelled()) {
			stopRequested = true;
			deps.engine.stopWorkflow(run.runId).catch(err => deps.logService.warn('[WorkflowTicketRunner] could not stop the workflow run', err));
		}
	}, CANCEL_POLL_MS);
	disposables.push(poll);
	observe(run);

	const finished = (async (): Promise<ITicketRunResult> => {
		try {
			const ended = (await deps.engine.whenRunEnded(run.runId)) ?? run;
			const outcome: WorkflowTicketRunOutcome = ticketOutcomeOfWorkflowRun(ended.status) ?? 'failed';
			await writeLastRun(ended);
			const stepResults = workflowNodeStepResults(ended);
			const failure = outcome === 'failed' ? workflowRunFailure(ended) : undefined;
			let statusAfter: string | undefined;
			try {
				statusAfter = readTicketStatus((await deps.fileService.readFile(URI.joinPath(location.folder, '.agents', 'ticket.md'))).value.toString());
			} catch {
				statusAfter = undefined;
			}
			if (recordId) {
				deps.activity?.endRun(recordId, {
					outcome: outcome === 'success' ? 'succeeded' : outcome === 'stopped' ? 'stopped' : 'failed',
					...(failure?.node ? { failedStep: failure.node } : {}),
					...(failure ? { error: failure.error } : {}),
					...(statusAfter ? { statusAfter } : {}),
					nodes: workflowNodeDetails(ended),
					...(ended.completedAt ? { endedAt: ended.completedAt } : {}),
					...(ended.runFolderUri ? { runFolder: ended.runFolderUri } : {})
				});
			}
			const openWork = outcome === 'success' ? openWorkOfRun(ended) : undefined;
			const lastOutput = [...stepResults].reverse().find(s => s.status === 'success' && s.output !== undefined)?.output;
			const output = ended.workflowOutputs && Object.keys(ended.workflowOutputs).length > 0 ? ended.workflowOutputs : lastOutput;
			deps.logService.info(`[WorkflowTicketRunner] Workflow ticket '${ticket.ticketId}' run #${ended.runNumber ?? '?'} ended: ${outcome}${failure?.node ? ` at '${failure.node}'` : ''}; status after run: ${statusAfter ?? '?'}`);
			return {
				...base,
				success: outcome === 'success',
				status: outcome,
				output,
				stepResults,
				contextVariables: ended.contextVariables || {},
				durationMs: Date.now() - req.startTime,
				workflowRunId: ended.runId,
				...(openWork ? { openWork, ...(statusAfter === ticket.status ? { statusNote: openWorkStatusNote(openWork) } : {}) } : {}),
				...(ended.runNumber !== undefined ? { workflowRunNumber: ended.runNumber } : {}),
				...(failure ? { error: failure.error, ...(failure.node ? { failedStep: failure.node } : {}) } : {}),
				...(outcome === 'stopped' ? { error: 'The workflow run was stopped' } : {})
			};
		} catch (err) {
			const error = err?.message || String(err);
			if (recordId) {
				deps.activity?.endRun(recordId, { outcome: 'failed', error });
			}
			return failedResult(error, { workflowRunId: run.runId });
		} finally {
			disposables.forEach(d => d.dispose());
		}
	})();

	if (options.callChain) {
		// inside another run (a workflow's Run Ticket / RUN_TICKETS): the caller waits for the end, like for a ticket
		return finished;
	}
	const first = await Promise.race([finished, waiting.then(() => undefined)]);
	if (first) {
		return first;
	}
	// waiting for a person: the run goes on; its record and last_run.json are written when it ends
	deps.logService.info(`[WorkflowTicketRunner] Workflow ticket '${ticket.ticketId}' is waiting for a person at '${waitingAt}'`);
	return {
		...base,
		success: false,
		status: 'waiting',
		output: undefined,
		stepResults: workflowNodeStepResults(run),
		contextVariables: run.contextVariables || {},
		durationMs: Date.now() - req.startTime,
		waitingAt,
		workflowRunId: run.runId,
		...(run.runNumber !== undefined ? { workflowRunNumber: run.runNumber } : {})
	};
}
