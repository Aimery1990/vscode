/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { IPrimitiveExecutionStepResult, IWorkflowExecutionRun, WorkflowRunStatus } from './workflowExecutionModel.js';

/**
 * CI-80: a workflow ticket run as a ticket (Run button, tree "Run Ticket" / "Run Ticket and Its Children", the AI tool
 * anyagent_run_ticket, the CLI) executes its flowchart through the workflow engine, the way the workflow editor's Run
 * does, and the run is recorded like a ticket run. This module is the pure part: which tickets are workflows, the
 * outcome of a workflow run, and its node results (listed like a ticket run's steps).
 */

/** The ticket type of a workflow, compared the way CI-58 / CI-75 do (`Ticket Type` / `Type` in ticket.md, any case). */
export function isWorkflowTicketType(type: string | undefined): boolean {
	return (type || '').trim().replace(/^[`'"]+|[`'"]+$/g, '').trim().toLowerCase() === 'workflow';
}

/** How a ticket run of a workflow ended (or that it waits for a person). */
export type WorkflowTicketRunOutcome = 'success' | 'failed' | 'waiting' | 'stopped';

/**
 * The ticket-run outcome of a workflow run status: completed → success, failed → failed, waiting for a person (Button
 * Group / review) → waiting, stopped → stopped. A run still going on (running / paused / idle) has no outcome yet.
 */
export function ticketOutcomeOfWorkflowRun(status: WorkflowRunStatus | string | undefined): WorkflowTicketRunOutcome | undefined {
	switch (status) {
		case 'completed': return 'success';
		case 'failed': return 'failed';
		case 'waiting_human': return 'waiting';
		case 'stopped': return 'stopped';
		default: return undefined;
	}
}

/** The step type of a node result (see {@link workflowNodeStepResults}). */
export const WORKFLOW_NODE_STEP_TYPE = 'workflow_node';

/**
 * The nodes that ran in this run, in execution order, as step results (`fieldId` = node id, `fieldLabel` = node label,
 * `fieldType` = {@link WORKFLOW_NODE_STEP_TYPE}, the node's own type in `details.nodeType`). Nodes that did not run
 * (pending, or carried over from an earlier run) are left out; a node still running or waiting is left out too (the
 * run result names the node it waits at).
 */
export function workflowNodeStepResults(run: Pick<IWorkflowExecutionRun, 'nodeStates' | 'executionPath'>): IPrimitiveExecutionStepResult[] {
	const order = new Map<string, number>();
	(run.executionPath || []).forEach((p, i) => {
		if (!order.has(p.nodeId)) {
			order.set(p.nodeId, i);
		}
	});
	const states = Object.values(run.nodeStates || {})
		.filter(s => s && !s.carriedOverFromRunId && (s.status === 'success' || s.status === 'failed' || s.status === 'skipped'))
		.sort((a, b) => (order.get(a.nodeId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.nodeId) ?? Number.MAX_SAFE_INTEGER) || (a.startedAt ?? 0) - (b.startedAt ?? 0));
	return states.map(s => {
		const durationMs = typeof s.durationMs === 'number' ? s.durationMs : s.startedAt && s.completedAt ? s.completedAt - s.startedAt : 0;
		const error = s.error || s.failedStepError;
		const step: IPrimitiveExecutionStepResult = {
			fieldId: s.nodeId,
			fieldLabel: s.nodeLabel || s.nodeId,
			fieldType: WORKFLOW_NODE_STEP_TYPE,
			status: s.status === 'success' ? 'success' : s.status === 'skipped' ? 'skipped' : 'failed',
			durationMs,
			details: { nodeId: s.nodeId, ...(s.nodeType ? { nodeType: s.nodeType } : {}), ...(s.failedStepId ? { failedComponentId: s.failedStepId } : {}) }
		};
		if (s.output !== undefined) {
			step.output = s.output;
		}
		if (s.status === 'failed' && error) {
			step.error = error;
		}
		return step;
	});
}

/** The node a waiting run waits at (its label), if any. */
export function workflowWaitingNodeLabel(run: Pick<IWorkflowExecutionRun, 'nodeStates'>): string | undefined {
	const waiting = Object.values(run.nodeStates || {}).find(s => s && s.status === 'waiting_human');
	return waiting ? (waiting.nodeLabel || waiting.nodeId) : undefined;
}

/**
 * The first failing node of a failed run and the reason: the failed node's error, else the run's error. A run that
 * failed before any node (e.g. no start node) names no node.
 */
export function workflowRunFailure(run: Pick<IWorkflowExecutionRun, 'nodeStates' | 'executionPath' | 'error'>): { readonly node?: string; readonly error: string } {
	const failed = workflowNodeStepResults(run).find(s => s.status === 'failed');
	const error = failed?.error || run.error || (failed ? `Node '${failed.fieldLabel}' failed` : 'The workflow run failed');
	return failed ? { node: failed.fieldLabel, error } : { error };
}

/** A component (card) of a flowchart node, as far as the own-part test (CI-75) needs it. */
export interface IWorkflowFlowchartComponent {
	readonly type: string;
	readonly disabled?: boolean;
	readonly label?: string;
}

function isRecordValue(raw: unknown): raw is Record<string, unknown> {
	return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

/**
 * CI-80 / CI-75: what a workflow ticket runs when it runs as a ticket: the steps of its flowchart's nodes, as a card
 * list for the own-part test (`hasOwnPart`) and the "waits for a person" tag of "Run Ticket and Its Children". A step
 * with a component counts as that component (disabled when the step or the component is); a Run Ticket step as
 * `run_tickets`; any other step with code (an expression / function call) as `python`. `flowchart` is the parsed
 * `workflow_flowchart.json`; anything else gives no components.
 */
export function workflowFlowchartComponents(flowchart: unknown): IWorkflowFlowchartComponent[] {
	const nodes = isRecordValue(flowchart) && Array.isArray(flowchart.nodes) ? flowchart.nodes : [];
	const out: IWorkflowFlowchartComponent[] = [];
	for (const node of nodes) {
		const pipeline = isRecordValue(node) && Array.isArray(node.pipeline) ? node.pipeline : [];
		for (const step of pipeline) {
			if (!isRecordValue(step)) {
				continue;
			}
			const stepDisabled = step.disabled === true || step.disabled === 'true';
			const comp = step.component;
			if (isRecordValue(comp) && typeof comp.type === 'string' && comp.type) {
				const disabled = stepDisabled || comp.disabled === true || comp.disabled === 'true';
				out.push({ type: comp.type, ...(disabled ? { disabled: true } : {}), ...(typeof comp.label === 'string' ? { label: comp.label } : {}) });
				continue;
			}
			const stepType = typeof step.type === 'string' ? step.type.toLowerCase() : '';
			const runsTicket = stepType === 'run_ticket' || stepType === 'run_tickets' || stepType === 'runtickets';
			const hasCode = typeof step.expression === 'string' && step.expression.trim() !== '';
			if (runsTicket || hasCode) {
				out.push({ type: runsTicket ? 'run_tickets' : 'python', ...(stepDisabled ? { disabled: true } : {}) });
			}
		}
	}
	return out;
}
