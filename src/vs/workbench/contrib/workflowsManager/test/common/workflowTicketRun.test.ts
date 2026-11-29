/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { hasOwnPart } from '../../../workspacesExplorer/common/ticketCompletionRule.js';
import type { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { isWorkflowTicketType, ticketOutcomeOfWorkflowRun, workflowFlowchartComponents, workflowNodeStepResults, workflowRunFailure, workflowWaitingNodeLabel } from '../../common/workflowTicketRun.js';

suite('CI-80 workflow ticket run (pure part)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a workflow ticket is recognised by its type like CI-58 / CI-75 (any case, quotes); a Sub-Workflow is not one', () => {
		assert.strictEqual(isWorkflowTicketType('workflow'), true);
		assert.strictEqual(isWorkflowTicketType(' Workflow '), true);
		assert.strictEqual(isWorkflowTicketType('`workflow`'), true);
		assert.strictEqual(isWorkflowTicketType('sub_workflow'), false);
		assert.strictEqual(isWorkflowTicketType('task'), false);
		assert.strictEqual(isWorkflowTicketType(undefined), false);
	});

	test('outcome of a workflow run: completed → success, failed → failed, waiting_human → waiting, stopped → stopped, running → none yet', () => {
		assert.deepStrictEqual(['completed', 'failed', 'waiting_human', 'stopped', 'running', 'paused', 'idle'].map(s => ticketOutcomeOfWorkflowRun(s)), ['success', 'failed', 'waiting', 'stopped', undefined, undefined, undefined]);
	});

	const run: Pick<IWorkflowExecutionRun, 'nodeStates' | 'executionPath' | 'error'> = {
		nodeStates: {
			end: { nodeId: 'end', nodeLabel: 'End', status: 'pending', executedTickets: [] },
			chk: { nodeId: 'chk', nodeLabel: 'Check Node', nodeType: 'round-rect', status: 'failed', error: 'Expected x equals "1", got "2"', startedAt: 30, completedAt: 35, executedTickets: [] },
			start: { nodeId: 'start', nodeLabel: 'Start', nodeType: 'circle', status: 'success', startedAt: 10, completedAt: 10, executedTickets: [] },
			old: { nodeId: 'old', nodeLabel: 'Earlier', status: 'success', carriedOverFromRunId: 'run_0', executedTickets: [] },
			sh: { nodeId: 'sh', nodeLabel: 'Shell', status: 'success', output: 'node-ok', durationMs: 7, startedAt: 20, executedTickets: [] }
		},
		executionPath: [
			{ stepIndex: 0, nodeId: 'start', nodeLabel: 'Start', nodeType: 'circle', startedAt: 10, status: 'success', operations: [] },
			{ stepIndex: 1, nodeId: 'sh', nodeLabel: 'Shell', nodeType: 'round-rect', startedAt: 20, status: 'success', operations: [] },
			{ stepIndex: 2, nodeId: 'chk', nodeLabel: 'Check Node', nodeType: 'round-rect', startedAt: 30, status: 'failed', operations: [] }
		],
		error: 'Node \'Check Node\' failed'
	};

	test('node results: the nodes that ran, in execution order, listed like steps (not pending, not carried over)', () => {
		const steps = workflowNodeStepResults(run);
		assert.deepStrictEqual(steps.map(s => `${s.fieldId}:${s.fieldLabel}:${s.fieldType}:${s.status}:${s.durationMs}`), [
			'start:Start:workflow_node:success:0',
			'sh:Shell:workflow_node:success:7',
			'chk:Check Node:workflow_node:failed:5'
		]);
		assert.strictEqual(steps[1].output, 'node-ok');
		assert.strictEqual(steps[2].error, 'Expected x equals "1", got "2"');
		assert.strictEqual(steps[0].details?.nodeType, 'circle');
	});

	test('the failing node and its reason; a run that failed before any node names no node', () => {
		assert.deepStrictEqual(workflowRunFailure(run), { node: 'Check Node', error: 'Expected x equals "1", got "2"' });
		assert.deepStrictEqual(workflowRunFailure({ nodeStates: {}, executionPath: [], error: 'No valid start node found in workflow.' }), { error: 'No valid start node found in workflow.' });
	});

	test('the node a run waits at', () => {
		assert.strictEqual(workflowWaitingNodeLabel({ nodeStates: { a: { nodeId: 'a', nodeLabel: 'Approve', status: 'waiting_human', executedTickets: [] } } }), 'Approve');
		assert.strictEqual(workflowWaitingNodeLabel(run), undefined);
	});

	test('own part of a workflow ticket (CI-75 planner) = the steps of its flowchart nodes', () => {
		const flowchart = {
			nodes: [
				{ id: 'start', label: 'Start' },
				{ id: 'a', label: 'Shell', pipeline: [{ type: 'component', component: { type: 'shell', label: 'Node Shell' } }, { type: 'component', component: { type: 'text', label: 'Note' } }] },
				{ id: 'b', label: 'Gate', pipeline: [{ type: 'component', disabled: true, component: { type: 'button_group', label: 'Approve' } }] },
				{ id: 'c', label: 'Code', pipeline: [{ type: 'set_variable', expression: 'x = 1' }, { type: 'run_ticket', ticketName: 'ANYAG-1' }, { type: 'call_function', expression: '' }] }
			]
		};
		assert.deepStrictEqual(workflowFlowchartComponents(flowchart), [
			{ type: 'shell', label: 'Node Shell' },
			{ type: 'text', label: 'Note' },
			{ type: 'button_group', disabled: true, label: 'Approve' },
			{ type: 'python' },
			{ type: 'run_tickets' }
		]);
		assert.strictEqual(hasOwnPart(workflowFlowchartComponents(flowchart)), true);
		assert.strictEqual(hasOwnPart(workflowFlowchartComponents({ nodes: [{ id: 'start' }, { id: 'n', pipeline: [{ type: 'component', component: { type: 'text' } }] }] })), false, 'only data cards: nothing of its own to run');
		assert.deepStrictEqual(workflowFlowchartComponents(undefined), []);
		assert.deepStrictEqual(workflowFlowchartComponents({ nodes: 'x' }), []);
	});
});
