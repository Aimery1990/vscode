/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken, CancellationTokenSource } from '../../../../../base/common/cancellation.js';
import { Event } from '../../../../../base/common/event.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IToolInvocation, IToolResult } from '../../../chat/common/tools/languageModelToolsService.js';
import { ITicketRunOptions, ITicketRunResult, ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { ticketRunOriginOf } from '../../common/ticketRunContext.js';
import { describeTicketRunForTool, IRunTicketTargetResolver, IRunTicketToolSummary, RUN_TICKET_TOOL_TEXT_LIMIT, RunTicketTool, RunTicketToolId, RunTicketToolReferenceName, RunTicketWithChildrenRunner, summarizeTicketRunForTool } from '../../browser/tools/workflowTools.js';
import { IRunWithChildrenSummary, summarizeRunWithChildren } from '../../common/ticketRunWithChildren.js';

function step(fieldLabel: string, fieldType: string, status: 'success' | 'failed' | 'skipped', extra: { output?: unknown; error?: string; failureIgnored?: boolean; skipReason?: string } = {}) {
	return { fieldId: fieldLabel, fieldLabel, fieldType, status, durationMs: 5, ...extra };
}

function runResult(success: boolean, stepResults: ITicketRunResult['stepResults'], error?: string): ITicketRunResult {
	return { success, ticketId: 'ANYAG-0202', ticketName: 'ANYAG-0202', title: 'Git fixture', ticketType: 'freestyle', entityUri: 'file:///ws/ANYAG-0202', status: success ? 'success' : 'failed', output: 'done', stepResults, contextVariables: {}, durationMs: 42, error };
}

function textOf(result: IToolResult): string {
	const part = result.content[0];
	return part.kind === 'text' ? part.value : '';
}

suite('CI-74 anyagent_run_ticket', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the summary: success, Checks, ignored failures, each step with truncated output', () => {
		const long = 'x'.repeat(RUN_TICKET_TOOL_TEXT_LIMIT + 50);
		const summary = summarizeTicketRunForTool(runResult(true, [
			step('Push Rejected', 'git', 'success', { output: long, error: 'exit 1: [rejected]', failureIgnored: true }),
			step('Check Push Rejected', 'check', 'success', { output: true }),
			step('Data', 'python', 'success', { output: { a: 1 } })
		]), 'AI Agent', 'Done');
		assert.strictEqual(summary.success, true);
		assert.strictEqual(summary.failedStep, null);
		assert.strictEqual(summary.runBy, 'AI Agent');
		assert.strictEqual(summary.statusAfterRun, 'Done');
		assert.deepStrictEqual(summary.checks, [{ label: 'Check Push Rejected', passed: true }]);
		assert.deepStrictEqual(summary.ignoredFailures, [{ label: 'Push Rejected', type: 'git', error: 'exit 1: [rejected]' }]);
		assert.strictEqual(summary.steps![0].status, 'failed (ignored)');
		assert.ok(summary.steps![0].output!.startsWith('x'.repeat(RUN_TICKET_TOOL_TEXT_LIMIT) + '… [50 more characters]'));
		assert.strictEqual(summary.steps![1].output, 'true');
		assert.strictEqual(summary.steps![2].output, '{"a":1}');
		assert.strictEqual(describeTicketRunForTool(summary), 'Ticket \'ANYAG-0202\' ran successfully in 42ms (3 steps: 2 succeeded, 1 failed (ignored), 1/1 Checks passed)');
	});

	test('CI-78: disabled cards are skipped (reason "disabled"), never success; the run still succeeds', () => {
		const summary = summarizeTicketRunForTool(runResult(true, [
			step('Init Repo', 'git', 'success', { output: 'ok' }),
			step('Commit Step', 'git', 'skipped', { skipReason: 'disabled' }),
			step('Checkout Step', 'git', 'skipped', { skipReason: 'disabled' }),
			step('Check Off', 'check', 'skipped', { skipReason: 'disabled' }),
			step('Check On', 'check', 'success', { output: true })
		]), 'AI Agent');
		assert.strictEqual(summary.success, true);
		assert.strictEqual(summary.failedStep, null);
		assert.deepStrictEqual(summary.steps!.filter(s => s.label.endsWith('Step')).map(s => ({ label: s.label, status: s.status, reason: s.reason, output: s.output })), [
			{ label: 'Commit Step', status: 'skipped', reason: 'disabled', output: undefined },
			{ label: 'Checkout Step', status: 'skipped', reason: 'disabled', output: undefined }
		]);
		assert.strictEqual(summary.steps![0].reason, undefined, 'a card that ran has no skip reason');
		assert.deepStrictEqual(summary.checks, [{ label: 'Check On', passed: true }], 'a disabled Check did not run: not listed as passed');
		assert.strictEqual(summary.stepCounts, '5 steps: 2 succeeded, 3 skipped (disabled)');
		assert.strictEqual(describeTicketRunForTool(summary), 'Ticket \'ANYAG-0202\' ran successfully in 42ms (5 steps: 2 succeeded, 3 skipped (disabled), 1/1 Checks passed)');
		const legacy = summarizeTicketRunForTool(runResult(true, [{ ...step('Old', 'git', 'skipped'), details: { skipped: true, disabled: true } }]), 'AI Agent');
		assert.strictEqual(legacy.steps![0].reason, 'disabled');
		assert.match(new RunTicketTool({} as ITicketWorkflowRuntimeService, {} as IRunTicketTargetResolver).getToolData().modelDescription, /"skipped" \(reason "disabled": the card is disabled\) did NOT run/);
	});

	test('the summary of a failed run names the failed step and its reason', () => {
		const summary = summarizeTicketRunForTool(runResult(false, [
			step('Result', 'select', 'success', { output: 'Error' }),
			step('Result Is Pass', 'check', 'failed', { error: 'Expected result is "Pass", got "Error"' })
		], 'Expected result is "Pass", got "Error"'), 'AI Agent (Claude)');
		assert.strictEqual(summary.success, false);
		assert.deepStrictEqual(summary.failedStep, { label: 'Result Is Pass', type: 'check', reason: 'Expected result is "Pass", got "Error"' });
		assert.deepStrictEqual(summary.checks, [{ label: 'Result Is Pass', passed: false, reason: 'Expected result is "Pass", got "Error"' }]);
		assert.strictEqual(summary.error, undefined, 'the reason is in failedStep');
		assert.strictEqual(describeTicketRunForTool(summary), 'Ticket \'ANYAG-0202\' failed at \'Result Is Pass\': Expected result is "Pass", got "Error"');
		const notRun = summarizeTicketRunForTool(runResult(false, [], 'Unable to locate ticket'), 'AI Agent');
		assert.strictEqual(notRun.error, 'Unable to locate ticket');
		assert.strictEqual(describeTicketRunForTool(notRun), 'Ticket \'ANYAG-0202\' did not run: Unable to locate ticket');
	});

	test('who started a run: explicit runBy wins, a workflow call chain means Workflow, else nothing', () => {
		assert.deepStrictEqual(ticketRunOriginOf({ runBy: 'User' }), { by: 'User' });
		assert.deepStrictEqual(ticketRunOriginOf({ runBy: 'AI Agent', runByName: 'Claude' }), { by: 'AI Agent', name: 'Claude' });
		assert.deepStrictEqual(ticketRunOriginOf({ callChain: { frames: [{ kind: 'workflow', key: 'wf', label: 'Nightly' }, { kind: 'ticket', key: 'T-1', label: 'Ticket T-1' }], abort: {} } }), { by: 'Workflow', name: 'Nightly' });
		assert.strictEqual(ticketRunOriginOf({ callChain: { frames: [{ kind: 'ticket', key: 'T-1', label: 'Ticket T-1' }], abort: {} } }), undefined);
		assert.strictEqual(ticketRunOriginOf({}), undefined);
	});

	test('the tool resolves workspace_id / ticket_id (ID or Ticket Path), runs the resolved folder as AI Agent, no confirmation; parent_path is an error (CI-126)', async () => {
		const folder = URI.file('/ws/ANYAG-0201/ANYAG-0202');
		const calls: ITicketRunOptions[] = [];
		const resolverCalls: unknown[] = [];
		const runtime = {
			runTicket: async (options: ITicketRunOptions) => { calls.push(options); return runResult(true, [step('Check', 'check', 'success', { output: true })]); },
			getTicket: async () => ({ success: true, status: 'Done' })
		} as unknown as ITicketWorkflowRuntimeService;
		const resolver: IRunTicketTargetResolver = {
			// like TicketDataEngine.findWorkspaceUri: no workspace_id -> the ticket ID's prefix; an unknown name throws
			findWorkspaceUri: async (ws, ticket) => {
				resolverCalls.push(['ws', ws, ticket]);
				if (ws === 'ANYAG' || (ws === undefined && /^ANYAG-/.test(ticket || ''))) { return URI.file('/ws'); }
				throw new Error(`Workspace '${ws}' was not found. Currently available workspaces in AnyAgent are: ["Any Agent" (Code: ANYAG) [Active]]. Please specify one of these valid workspace names, or ask the user to clarify if unsure.`);
			},
			resolveTicketPaths: async (_ws, ticket) => { resolverCalls.push(['ticket', ticket]); return ticket === 'ANYAG-0201/ANYAG-0202' ? { folderUri: folder, ticketId: 'ANYAG-0202' } : undefined; }
		};
		const tool = new RunTicketTool(runtime, resolver);
		const data = tool.getToolData();
		assert.strictEqual(data.id, RunTicketToolId);
		assert.strictEqual(RunTicketToolId, 'anyagent_run_ticket');
		assert.strictEqual(data.toolReferenceName, RunTicketToolReferenceName);
		assert.deepStrictEqual((data.inputSchema as { required: string[] }).required, ['ticket_id'], 'CI-136: workspace_id is optional like the other ticket tools');
		assert.match(data.modelDescription, /exactly like the Run button/);
		const prepared = await tool.prepareToolInvocation({ parameters: { ticket_id: 'ANYAG-0202' } } as never, CancellationToken.None);
		assert.strictEqual(prepared?.confirmationMessages, undefined, 'like the other anyagent_* tools: no confirmation');

		const invoke = (parameters: Record<string, unknown>) => tool.invoke({ callId: 'c', toolId: RunTicketToolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		const oldParam = await invoke({ workspace_id: 'ANYAG', ticket_id: 'ANYAG-0202', parent_path: '/ANYAG-0201' });
		assert.strictEqual(oldParam.toolResultError, 'parent_path was removed: pass the Ticket Path as ticket_id, e.g. \'DEMO-0001/DEMO-0003\' (a ticket\'s parent is the folder that contains it).');
		assert.deepStrictEqual([resolverCalls, calls.length], [[], 0], 'nothing resolved or run');
		assert.strictEqual((data.inputSchema as { properties: Record<string, unknown> }).properties.parent_path, undefined);
		const ok = await invoke({ workspace_id: 'ANYAG', ticket_id: 'ANYAG-0201/ANYAG-0202', agent_name: 'Claude', input_params: { x: 1 } });
		assert.strictEqual(ok.toolResultError, undefined);
		assert.deepStrictEqual(resolverCalls, [['ws', 'ANYAG', 'ANYAG-0201/ANYAG-0202'], ['ticket', 'ANYAG-0201/ANYAG-0202']]);
		assert.strictEqual(calls.length, 1);
		assert.strictEqual(calls[0].ticketIdOrPath, folder.toString());
		assert.strictEqual(calls[0].runBy, 'AI Agent');
		assert.strictEqual(calls[0].runByName, 'Claude');
		assert.deepStrictEqual(calls[0].inputParams, { x: 1 });
		const summary = JSON.parse(textOf(ok)) as IRunTicketToolSummary;
		assert.strictEqual(summary.success, true);
		assert.strictEqual(summary.runBy, 'AI Agent (Claude)');
		assert.strictEqual(summary.statusAfterRun, 'Done');

		const noTicket = await invoke({ workspace_id: 'ANYAG', ticket_id: 'ANYAG-9999' });
		assert.match(noTicket.toolResultError as string, /Ticket 'ANYAG-9999' not found/);
		const noWs = await invoke({ workspace_id: 'NOPE', ticket_id: 'ANYAG-0202' });
		assert.strictEqual(noWs.toolResultError, 'Workspace \'NOPE\' was not found. Currently available workspaces in AnyAgent are: ["Any Agent" (Code: ANYAG) [Active]]. Please specify one of these valid workspace names, or ask the user to clarify if unsure.');
		const missing = await invoke({ workspace_id: 'ANYAG' });
		assert.strictEqual(missing.toolResultError, '\'ticket_id\' is required.');
		assert.strictEqual(calls.length, 1, 'nothing ran for the errors');
		// CI-136: workspace_id left out (or empty): found from the ticket ID, like the other ticket tools
		resolverCalls.length = 0;
		for (const params of [{ ticket_id: 'ANYAG-0201/ANYAG-0202' }, { workspace_id: ' ', ticket_id: 'ANYAG-0201/ANYAG-0202' }]) {
			const inferred = await invoke(params);
			assert.strictEqual(inferred.toolResultError, undefined, JSON.stringify(params));
		}
		assert.deepStrictEqual(resolverCalls.filter(c => (c as unknown[])[0] === 'ws'), [['ws', undefined, 'ANYAG-0201/ANYAG-0202'], ['ws', undefined, 'ANYAG-0201/ANYAG-0202']]);
		assert.strictEqual(calls.length, 3);
		assert.strictEqual(calls[2].ticketIdOrPath, folder.toString());
	});

	test('CI-119: include_children is optional; omitted / false runs only the ticket, true runs it with its children', async () => {
		const folder = URI.file('/ws/ANYAG-0202');
		const single: string[] = [];
		const withChildren: { folder: string; runByName?: string }[] = [];
		const runtime = {
			runTicket: async (options: ITicketRunOptions) => { single.push(options.ticketIdOrPath); return runResult(true, []); },
			getTicket: async () => ({ success: true, status: 'Done' })
		} as unknown as ITicketWorkflowRuntimeService;
		const resolver: IRunTicketTargetResolver = {
			findWorkspaceUri: async () => URI.file('/ws'),
			resolveTicketPaths: async () => ({ folderUri: folder, ticketId: 'ANYAG-0202' })
		};
		const runner: RunTicketWithChildrenRunner = async args => {
			withChildren.push({ folder: args.folder.toString(), runByName: args.runByName });
			return summarizeRunWithChildren('ANYAG-0202', 'AI Agent', [], [{ id: 'ANYAG-0203', outcome: 'succeeded', isRoot: false }, { id: 'ANYAG-0202', outcome: 'succeeded', isRoot: true }], [], 'Done');
		};
		const tool = new RunTicketTool(runtime, resolver, runner);
		const schema = tool.getToolData().inputSchema as { required: string[]; properties: Record<string, { type: string }> };
		assert.strictEqual(schema.properties.include_children.type, 'boolean');
		assert.ok(!schema.required.includes('include_children'), 'include_children is optional');
		const invoke = (parameters: Record<string, unknown>) => tool.invoke({ callId: 'c', toolId: RunTicketToolId, parameters, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);

		for (const include_children of [undefined, false, 'false']) {
			const res = await invoke({ workspace_id: 'ANYAG', ticket_id: 'ANYAG-0202', include_children });
			assert.strictEqual(res.toolResultError, undefined);
			assert.strictEqual((JSON.parse(textOf(res)) as IRunTicketToolSummary).ticketId, 'ANYAG-0202');
		}
		assert.deepStrictEqual(single, [folder.toString(), folder.toString(), folder.toString()], 'default / false: only the ticket itself ran');
		assert.deepStrictEqual(withChildren, [], 'default / false: the children runner is never used');

		const res = await invoke({ workspace_id: 'ANYAG', ticket_id: 'ANYAG-0202', include_children: true, agent_name: 'Claude' });
		assert.strictEqual(res.toolResultError, undefined);
		assert.deepStrictEqual(withChildren, [{ folder: folder.toString(), runByName: 'Claude' }], 'true: runs the ticket with its children');
		assert.strictEqual(single.length, 3, 'true: no extra single run of the ticket');
		assert.strictEqual((JSON.parse(textOf(res)) as IRunWithChildrenSummary).rootId, 'ANYAG-0202');
	});

	test('ANYAG-0349: include_children passes input_params to the runner (for the named ticket); the description says every descendant runs', async () => {
		const folder = URI.file('/ws/ANYAG-0201');
		const runnerCalls: unknown[] = [];
		const resolver: IRunTicketTargetResolver = {
			findWorkspaceUri: async () => URI.file('/ws'),
			resolveTicketPaths: async () => ({ folderUri: folder, ticketId: 'ANYAG-0201' })
		};
		const runtime = { runTicket: async () => { throw new Error('the single run must not be used'); } } as unknown as ITicketWorkflowRuntimeService;
		const tool = new RunTicketTool(runtime, resolver, async args => {
			const { isCancelled, ...rest } = args;
			assert.strictEqual(isCancelled!(), false);
			runnerCalls.push(rest);
			return { rootId: 'ANYAG-0201', runBy: 'AI Agent', plan: [], items: [], skipped: [], succeeded: [], failed: [], waiting: [], cancelled: [] };
		});
		const description = tool.getToolData().modelDescription;
		assert.doesNotMatch(description, /with runnable cards runs/);
		assert.match(description, /every descendant ticket runs/);
		assert.match(description, /input_params apply only to the named ticket/);
		const res = await tool.invoke({ callId: 'c', toolId: RunTicketToolId, parameters: { workspace_id: 'ANYAG', ticket_id: 'ANYAG-0201', include_children: true, input_params: { x: 1 }, agent_name: 'Claude' }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
		assert.strictEqual(res.toolResultError, undefined);
		assert.deepStrictEqual(runnerCalls, [{ workspaceUri: URI.file('/ws'), folder, runByName: 'Claude', inputParams: { x: 1 } }]);
	});

	test('CI-287: Stop ends the wait at once, and the run (or the runs of the children) is told to stop', async () => {
		const resolver: IRunTicketTargetResolver = {
			findWorkspaceUri: async () => URI.file('/ws'),
			resolveTicketPaths: async () => ({ folderUri: URI.file('/ws/ANYAG-0201'), ticketId: 'ANYAG-0201' })
		};
		const pending = { onDidChange: Event.None, getPending: () => [] };
		const told: (() => boolean)[] = [];
		const never = <T>() => new Promise<T>(() => { });
		const runtime = { runTicket: (o: ITicketRunOptions) => { told.push(o.isCancelled!); return never<ITicketRunResult>(); } } as unknown as ITicketWorkflowRuntimeService;
		const children: RunTicketWithChildrenRunner = args => { told.push(args.isCancelled!); return never<IRunWithChildrenSummary>(); };
		for (const { include_children, waits } of [{ include_children: false, waits: undefined }, { include_children: false, waits: pending }, { include_children: true, waits: pending }]) {
			const stop = new CancellationTokenSource();
			const answer = new RunTicketTool(runtime, resolver, children, waits).invoke({ callId: 'c', toolId: RunTicketToolId, parameters: { ticket_id: 'ANYAG-0201', include_children }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, stop.token);
			await new Promise(r => setTimeout(r, 5));
			assert.strictEqual(told.at(-1)!(), false);
			stop.cancel();
			const said = JSON.parse(textOf(await answer));
			assert.deepStrictEqual({ success: said.success, finished: said.finished, outcome: said.outcome, ticketId: said.ticketId, told: told.at(-1)!() }, { success: false, finished: false, outcome: 'stopped', ticketId: 'ANYAG-0201', told: true });
			stop.dispose();
		}
		assert.strictEqual(told.length, 3);
	});

	test('CI-287: once the tool has answered, a later Stop of the AI does not reach the run', async () => {
		const resolver: IRunTicketTargetResolver = {
			findWorkspaceUri: async () => URI.file('/ws'),
			resolveTicketPaths: async () => ({ folderUri: URI.file('/ws/ANYAG-0201'), ticketId: 'ANYAG-0201' })
		};
		let isCancelled: (() => boolean) | undefined;
		const runtime = { runTicket: async (o: ITicketRunOptions) => { isCancelled = o.isCancelled; return runResult(true, []); }, getTicket: async () => ({ success: false }) } as unknown as ITicketWorkflowRuntimeService;
		const stop = new CancellationTokenSource();
		await new RunTicketTool(runtime, resolver).invoke({ callId: 'c', toolId: RunTicketToolId, parameters: { ticket_id: 'ANYAG-0201' }, context: undefined } as IToolInvocation, async () => 0, { report: () => { } }, stop.token);
		stop.cancel();
		assert.strictEqual(isCancelled!(), false);
		stop.dispose();
	});
});
