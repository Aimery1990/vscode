/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { raceTimeout, timeout } from '../../../../../base/common/async.js';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Emitter } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { changesFromToolResult } from '../../../aiAgent/common/aiAgentChanges.js';
import { createAiAgentRunToolInvoker } from '../../browser/aiAgentRunTools.js';
import { executeRunPlan } from '../../browser/runTicketWithChildren.js';
import { ITicketRunOptions, ITicketRunResult, ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { GetWorkflowStateTool, GetWorkflowStateToolId, IRunTicketTargetResolver, RunTicketTool, RunTicketToolId, workflowStateWaitSeconds } from '../../browser/tools/workflowTools.js';
import { IHumanDecisionRequest, normalizeDecisionButtons, PendingHumanDecisions } from '../../common/humanDecision.js';
import { IHumanWaits, runIdsOfToolResult } from '../../common/runWaits.js';
import { aiOnlyCallChain, createSubWorkflowCallChain, extendSubWorkflowCallChain, gateOwnersOf, ISubWorkflowCallChain, withAiCall, withSubWorkflowCallParentRun } from '../../common/subWorkflowCallGraph.js';
import { IRunPlan } from '../../common/ticketRunWithChildren.js';
import { IWorkflowExecutionRun } from '../../common/workflowExecutionModel.js';
import { IWorkflowExecutionService } from '../../common/workflowExecutionService.js';

/*
 * CI-278: the AI's run tools return when their run waits for a person (the run stays open), and
 * anyagent_get_workflow_state waits by itself instead of being asked again and again.
 */

const BUTTONS = normalizeDecisionButtons([{ id: 'ok', label: 'Approve' }, { id: 'no', label: 'Reject' }]);
const FOLDER = URI.file('/ws/DEMO-0001');
const LATE = Symbol('late');

/** The value, or LATE when it takes longer than `ms` (the old tools never returned). */
async function within<T extends object>(p: Promise<T>, ms = 1500): Promise<T | typeof LATE> {
	return await raceTimeout(p, ms) ?? LATE;
}

function json(result: IToolResult | typeof LATE | undefined) {
	assert.ok(result && result !== LATE, 'the tool returned in time');
	const part = result.content[0];
	return JSON.parse(part.kind === 'text' ? part.value : '{}');
}

suite('CI-278 a run that waits for a person, and waiting for a run', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function gates() {
		const changed = store.add(new Emitter<void>());
		const pending = new PendingHumanDecisions(() => changed.fire());
		const waits: IHumanWaits = { onDidChange: changed.event, getPending: () => pending.list() };
		const ask = (chain: ISubWorkflowCallChain | undefined, extra: Partial<IHumanDecisionRequest> = {}) => pending.add({ fieldId: 'f', fieldLabel: 'Review', buttons: BUTTONS, waitingPrompt: 'Release it?', ...gateOwnersOf(chain), ...extra }).promise;
		return { pending, waits, ask };
	}

	const resolver: IRunTicketTargetResolver = {
		findWorkspaceUri: async () => URI.file('/ws'),
		resolveTicketPaths: async () => ({ folderUri: FOLDER, ticketId: 'DEMO-0001' })
	};

	function result(success = true): ITicketRunResult {
		return { success, ticketId: 'DEMO-0001', ticketName: 'DEMO-0001', title: 'Demo', ticketType: 'task', entityUri: FOLDER.toString(), status: success ? 'success' : 'failed', output: 'done', stepResults: [], contextVariables: {}, durationMs: 1 };
	}

	function runtimeOf(run: (options: ITicketRunOptions) => Promise<ITicketRunResult>): Pick<ITicketWorkflowRuntimeService, 'runTicket' | 'getTicket'> {
		return { runTicket: run, getTicket: async () => ({ success: true, status: 'Done' }) } as unknown as ITicketWorkflowRuntimeService;
	}

	test('CI-287: a run that was left waiting for a person stays open when the AI is stopped later', async () => {
		const { pending, waits, ask } = gates();
		let isCancelled: (() => boolean) | undefined;
		let label: string | undefined;
		const runtime = runtimeOf(async options => {
			isCancelled = options.isCancelled;
			label = (await ask(options.callChain))?.label;
			return result();
		});
		const stop = store.add(new CancellationTokenSource());
		const invoke = createAiAgentRunToolInvoker({ runtime, resolver, waits }, createSubWorkflowCallChain({ kind: 'ai_agent', key: 'k', label: 'AI' }, 'run_of_the_ai'));
		const out = json(await within(invoke(RunTicketToolId, { ticket_id: 'DEMO-0001' }, stop.token)!));
		stop.cancel();
		assert.deepStrictEqual([out.outcome, isCancelled!(), pending.list().length], ['waiting', false, 1]);
		pending.resolve(pending.list()[0].id, 'Approve');
		await timeout(5);
		assert.strictEqual(label, 'Approve');
	});

	test('run_ticket of an AI returns when a gate deep inside its run waits; the run is not stopped and goes on', async () => {
		const { pending, waits, ask } = gates();
		let ended: string | undefined;
		let cancelled = false;
		const runtime = runtimeOf(async options => {
			options.onStepProgress?.({ fieldId: 'a', fieldLabel: 'Prepare', fieldType: 'workflow_node', status: 'success', durationMs: 3 }, 1, 3);
			// a workflow ticket whose Sub-Workflow holds the buttons
			const top = extendSubWorkflowCallChain(options.callChain!, { kind: 'workflow', key: 'wf', label: 'wf' }, 'run_top');
			const sub = extendSubWorkflowCallChain(top, { kind: 'sub_workflow', key: 'sub', label: 'sub' }, 'subrun_1');
			const decision = await ask(sub, { workflowRunId: 'subrun_1', workflowNodeId: 'n2', workflowNodeLabel: 'Gate', allowAiPress: true });
			cancelled = !decision;
			ended = decision?.label;
			return result();
		});
		const invoke = createAiAgentRunToolInvoker({ runtime, resolver, waits }, createSubWorkflowCallChain({ kind: 'ai_agent', key: 'k', label: 'AI' }, 'run_of_the_ai'));
		const out = json(await within(invoke(RunTicketToolId, { ticket_id: 'DEMO-0001' }, CancellationToken.None)!));
		assert.deepStrictEqual(
			[out.success, out.finished, out.outcome, out.runId, out.ticketId, out.waitingAt, out.kind, out.nodes.length, out.statusAfterRun],
			[true, false, 'waiting', 'run_top', 'DEMO-0001', 'Gate', 'workflow', 1, undefined]);
		const [w] = out.waitingFor;
		assert.deepStrictEqual([w.node, w.nodeId, w.card, w.question, w.buttons, w.runId, w.aiMayPress], ['Gate', 'n2', 'Review', 'Release it?', ['Approve', 'Reject'], 'subrun_1', true]);
		assert.match(out.message, /^NOT FINISHED: .*run_top.* waits for a person/);
		assert.match(out.message, /stays open and goes on by itself/);
		assert.match(out.message, /Do not start it again/);
		assert.match(out.message, /press it with anyagent_resume_workflow_step \(run_id 'subrun_1'/);
		assert.deepStrictEqual(runIdsOfToolResult(JSON.stringify(out)), ['run_top', 'subrun_1'], 'the agent may press in, and stop, its own runs');
		assert.deepStrictEqual(changesFromToolResult(RunTicketToolId, { ticket_id: 'DEMO-0001' }, JSON.stringify(out)).map(c => c.what), ['waiting for a person']);
		assert.strictEqual(pending.list().length, 1, 'still waiting');
		assert.deepStrictEqual(pending.list()[0].workflowRunIds, ['run_top', 'subrun_1'], 'the run the AI itself is in does not wait');
		pending.resolve(pending.list()[0].id, 'Approve');
		await timeout(0);
		assert.deepStrictEqual([cancelled, ended], [false, 'Approve']);
	});

	test('the setting off: no pressing tool is named; a gate of another run is not this run\'s', async () => {
		const { pending, waits, ask } = gates();
		void ask(withAiCall(createSubWorkflowCallChain(), 'another call'), { fieldLabel: 'Not mine' });
		const tool = new RunTicketTool(runtimeOf(async options => { await timeout(5); await ask(options.callChain, { ticketId: 'DEMO-0001', runRecordId: 'rec_1' }); return result(); }), resolver, undefined, waits);
		const out = json(await within(tool.invoke({ callId: 'call_1', toolId: RunTicketToolId, parameters: { ticket_id: 'DEMO-0001' }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None)));
		assert.deepStrictEqual(out.waitingFor.map((w: { card: string; recordId: string; aiMayPress: boolean }) => [w.card, w.recordId, w.aiMayPress]), [['Review', 'rec_1', false]]);
		assert.ok(!/anyagent_resume_workflow_step/.test(out.message));
		pending.list().forEach(p => pending.cancel(p.id));
	});

	test('a run that needs nobody gives the same result as before', async () => {
		const { waits } = gates();
		const invoke = createAiAgentRunToolInvoker({ runtime: runtimeOf(async () => result()), resolver, waits }, createSubWorkflowCallChain());
		const out = json(await within(invoke(RunTicketToolId, { ticket_id: 'DEMO-0001' }, CancellationToken.None)!));
		assert.deepStrictEqual([out.success, out.finished, out.waitingFor, out.statusAfterRun], [true, undefined, undefined, 'Done']);
	});

	test('with its children: a waiting ticket is left waiting, the others run, each wait belongs to its own ticket', async () => {
		const { pending, waits, ask } = gates();
		const ran: string[] = [];
		const runtime = runtimeOf(async options => {
			const id = options.ticketIdOrPath.split('/').pop()!;
			ran.push(id);
			if (id === 'A') {
				await ask(options.callChain, { ticketId: 'A', fieldLabel: 'Write to the database' });
			}
			return result();
		});
		const plan = { order: ['A', 'B'].map(id => ({ id, folder: `file:///ws/${id}`, isRoot: id === 'B' })), skipped: [] } as unknown as IRunPlan;
		const deps = { fileService: { readFile: async () => { throw new Error('no file'); } } } as unknown as Parameters<typeof executeRunPlan>[1];
		const summary = await within(executeRunPlan(runtime, deps, 'B', plan, { workspaceUri: URI.file('/ws'), folder: URI.file('/ws/B'), runBy: 'AI Agent', ai: { callId: 'c', waits } }));
		assert.ok(summary !== LATE);
		assert.deepStrictEqual([ran, summary.waiting, summary.succeeded], [['A', 'B'], ['A'], ['B']]);
		assert.strictEqual(summary.items[0].waitingFor?.[0].card, 'Write to the database');

		const tool = new RunTicketTool(runtime, resolver, async args => { assert.strictEqual(args.aiCallId, 'call_2'); return summary; }, waits);
		const out = json(await tool.invoke({ callId: 'call_2', toolId: RunTicketToolId, parameters: { ticket_id: 'B', include_children: true }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None));
		assert.deepStrictEqual([out.success, out.finished, out.waitingFor.length, out.succeeded], [true, false, 1, ['B']]);
		pending.list().forEach(p => pending.cancel(p.id));
	});

	test('the call and the runs stay on every chain made from the first one', () => {
		const chain = extendSubWorkflowCallChain(withAiCall(createSubWorkflowCallChain(undefined, 'outer'), 'call'), { kind: 'workflow', key: 'w', label: 'w' }, 'r1');
		assert.deepStrictEqual(gateOwnersOf(chain), { aiCallId: 'call', workflowRunIds: ['r1'] });
		assert.deepStrictEqual(gateOwnersOf(withSubWorkflowCallParentRun(chain, 'x')), { aiCallId: 'call', workflowRunIds: ['r1'] });
		assert.deepStrictEqual(gateOwnersOf(aiOnlyCallChain(chain)), { aiCallId: 'call', workflowRunIds: ['r1'] });
		assert.strictEqual(aiOnlyCallChain(createSubWorkflowCallChain(undefined, 'r')), undefined, 'a run no AI started: as before');
	});

	function states(status: IWorkflowExecutionRun['status'] = 'running') {
		const { pending, waits, ask } = gates();
		const changed = store.add(new Emitter<IWorkflowExecutionRun>());
		const run = {
			runId: 'r1', workflowUri: 'file:///ws/W', workflowName: 'W', status, mode: 'standard', currentNodeId: 'n2', visitedNodeIds: [], startedAt: 1, updatedAt: 1,
			contextVariables: { big: 'x'.repeat(5000) }, executionPath: [], logs: [{ timestamp: 1, level: 'info', message: 'one' }],
			nodeStates: { n1: { nodeId: 'n1', nodeLabel: 'One', status: 'success' }, n2: { nodeId: 'n2', nodeLabel: 'Two', status: 'running' } }
		} as unknown as IWorkflowExecutionRun;
		const service = { getRun: (id: string) => id === 'r1' ? run : undefined, onDidChangeRunState: changed.event, whenRunEnded: async () => run } as unknown as IWorkflowExecutionService;
		const tool = new GetWorkflowStateTool(service, waits);
		return {
			run, pending, ask, tool,
			set: (s: IWorkflowExecutionRun['status']) => { run.status = s; changed.fire(run); },
			state: (parameters: Record<string, unknown>, token: CancellationToken = CancellationToken.None) => tool.invoke({ callId: 'c', toolId: GetWorkflowStateToolId, parameters: { run_id: 'r1', ...parameters }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, token)
		};
	}

	test('get_workflow_state waits by itself until the run ends, fails, is stopped or paused', async () => {
		for (const end of ['completed', 'failed', 'stopped', 'paused'] as const) {
			const s = states();
			let back = false;
			const call = s.state({}).then(r => { back = true; return r; });
			await timeout(20);
			assert.strictEqual(back, false, 'waits by default');
			s.set(end);
			const out = json(await within(call));
			assert.deepStrictEqual([out.status, out.contextVariables.big.length], [end, 5000]);
		}
	});

	test('get_workflow_state: a gate of the run, also in a Sub-Workflow, ends the wait', async () => {
		const s = states();
		const call = s.state({});
		await timeout(5);
		void s.ask(undefined, { workflowRunId: 'other', workflowRunIds: ['other'] });
		void s.ask(undefined, { workflowRunId: 'sub', workflowRunIds: ['r1', 'sub'], workflowNodeLabel: 'Gate' });
		const out = json(await within(call));
		assert.deepStrictEqual([out.finished, out.waitingFor.length, out.waitingFor[0].runId], [false, 1, 'sub']);
		assert.match(out.message, /do not ask for its state again and again/);
		s.pending.list().forEach(p => s.pending.cancel(p.id));
	});

	test('get_workflow_state: the time is up (progress only), 0 = now (everything), Stop, a wrong number', async () => {
		const s = states();
		const late = json(await within(s.state({ wait_seconds: 0.05 })));
		assert.deepStrictEqual([late.status, late.currentNode, late.nodesDone, late.contextVariables, late.nodeStates], ['running', 'Two', '1 of 2', undefined, undefined]);
		assert.match(late.note, /Still running after/);
		const now = json(await within(s.state({ wait_seconds: 0 })));
		assert.deepStrictEqual([now.status, now.note, !!now.nodeStates, !!now.contextVariables], ['running', undefined, true, true]);
		const cts = store.add(new CancellationTokenSource());
		const call = s.state({ wait_seconds: 600 }, cts.token);
		await timeout(5);
		cts.cancel();
		const stopped = await within(call);
		assert.match(String(stopped !== LATE && stopped.toolResultError), /Stopped waiting for run r1 .*the run itself was not stopped/);
		assert.strictEqual(s.run.status, 'running');
		assert.match(String((await s.state({ wait_seconds: 'soon' })).toolResultError), /'wait_seconds' must be a number/);
		assert.deepStrictEqual([undefined, 9999, '30', 0, -1].map(workflowStateWaitSeconds), [120, 600, 30, 0, undefined]);
		const text = s.tool.getToolData().modelDescription;
		assert.match(text, /waits by itself/);
		assert.match(text, /default 120, at most 600/);
	});
});
