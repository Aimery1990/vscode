/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { IDisposable } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService } from '../../../../../platform/storage/common/storage.js';
import type { INotificationService } from '../../../../../platform/notification/common/notification.js';
import type { IEntityPersistenceService, ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import type { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { getComponentSpec } from '../../../customModules/common/componentRegistry.js';
import { validateComponentConfig } from '../../../customModules/common/componentConfigSchema.js';
import type { ITerminalService } from '../../../terminal/browser/terminal.js';
import type { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import type { IPathService } from '../../../../services/path/common/pathService.js';
import { IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import {
	AI_BUTTON_PRESS_RULE, AI_CALLER_PARAM, AI_PRESS_SETTING_LABEL, aiPressRefusal, aiPressWorklogRecord, IHumanDecision, IHumanDecisionRequest, IHumanDecisionService,
	normalizeDecisionButtons, PendingHumanDecisions, ticketFolderPathOf
} from '../../common/humanDecision.js';
import type { ITicketRunActivityService } from '../../common/ticketRunActivity.js';
import type { IWorkflowExecutionRun, IWorkflowNodeExecutionState } from '../../common/workflowExecutionModel.js';
import type { ITicketWorkflowRuntimeService } from '../../browser/ticketWorkflowRuntime.js';
import { WorkflowExecutionService } from '../../browser/workflowExecutionService.js';
import { ResumeWorkflowStepTool } from '../../browser/tools/workflowTools.js';
import { buildAiAgentSystemPrompt } from '../../../aiAgent/browser/aiAgentCardRunner.js';
import { effectiveAiAgentConfig, pickAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';

/** The engine's node shape (private in workflowExecutionService.ts). */
interface IFlowchartNode { id: string; type: string; label: string; x: number; y: number; width: number; height: number }

const BUTTONS = normalizeDecisionButtons([{ id: 'btn_ok', label: 'Approve' }, { id: 'btn_no', label: 'Reject' }]);

function run(runId: string, status: IWorkflowExecutionRun['status']): IWorkflowExecutionRun {
	return {
		runId, workflowUri: 'file:///ws/WF-0001/.agents/flowchart.json', workflowName: runId, status, mode: 'standard', visitedNodeIds: [], startedAt: 1000, updatedAt: 1000,
		contextVariables: {}, logs: [], fullSpeed: true,
		nodeStates: { gate: { nodeId: 'gate', nodeLabel: 'Release gate', status: 'waiting_human', startedAt: 1000, executedTickets: [] } },
		executionPath: [], currentNodeId: 'gate'
	} as IWorkflowExecutionRun;
}

suite('CI-145 a run waits for a person only at Action Buttons; the AI presses only when the card allows it', () => {

	const store = ensureNoDisposablesAreLeakedInTestSuite();

	function setup() {
		const fileService = store.add(new FileService(new NullLogService()));
		store.add(fileService.registerProvider(Schemas.file, store.add(new InMemoryFileSystemProvider())));
		const stub = <T>(): T => new Proxy({}, { get: (_t, p) => p === 'then' ? undefined : () => undefined }) as T;
		const pending = new PendingHumanDecisions();
		const notified: string[] = [];
		const withFallback = <T>(own: Record<string, unknown>): T => new Proxy(own, { get: (t, p) => typeof p === 'string' && Object.prototype.hasOwnProperty.call(t, p) ? t[p] : (p === 'then' ? undefined : () => undefined) }) as unknown as T;
		const decisions = withFallback<IHumanDecisionService>({
			getPending: () => pending.list(),
			findForWorkflowRun: (id: string) => pending.findForWorkflowRun(id),
			resolve: (id: string, input: unknown, by?: string) => pending.resolve(id, input, by),
			request: (req: IHumanDecisionRequest) => pending.add(req).promise,
			cancelForWorkflowRun: () => undefined
		});
		const ticketRuntime = withFallback<ITicketWorkflowRuntimeService>({ cancelAllActiveOperations: async () => 0 });
		const notifications = withFallback<INotificationService>({ info: (m: string) => { notified.push(m); } });
		const svc = new WorkflowExecutionService(
			stub<IEntityPersistenceService>(), fileService, new NullLogService(), notifications, ticketRuntime,
			stub<ITerminalService>(), store.add(new InMemoryStorageService()), stub<IWorkspacesExplorerService>(), stub<IPathService>(), stub<ICustomModulesService>(),
			decisions, undefined as unknown as ITicketRunActivityService
		);
		store.add((svc as unknown as { _runRecording: IDisposable })._runRecording);
		const engine = svc as unknown as {
			_runs: Map<string, IWorkflowExecutionRun>; _shutdownPythonKernel(): Promise<void>; persistRunsForWorkflow(): Promise<void>;
			_executeNode(run: IWorkflowExecutionRun, node: IFlowchartNode, state: IWorkflowNodeExecutionState): Promise<void>;
		};
		engine._shutdownPythonKernel = async () => { };
		engine.persistRunsForWorkflow = async () => { };
		return { fileService, pending, svc, engine, notified };
	}

	function gate(pending: PendingHumanDecisions, allowAiPress: boolean | undefined, ticket = true) {
		return pending.add({
			fieldId: 'f1', fieldLabel: 'Release gate', buttons: BUTTONS, workflowRunId: 'w', workflowNodeId: 'gate', workflowNodeLabel: 'Manager review',
			...(ticket ? { ticketUri: 'file:///ws/WF-0001/REL-0002', ticketId: 'REL-0002', ticketTitle: 'Release' } : {}),
			...(allowAiPress === undefined ? {} : { allowAiPress })
		});
	}

	async function worklogText(fileService: FileService, folder: string): Promise<string> {
		const dir = URI.parse(`${folder}/.agents/Worklogs`);
		if (!await fileService.exists(dir)) {
			return '';
		}
		const texts: string[] = [];
		const walk = async (u: URI): Promise<void> => {
			const st = await fileService.resolve(u);
			for (const c of st.children ?? []) {
				if (c.isDirectory) {
					await walk(c.resource);
				} else {
					texts.push((await fileService.readFile(c.resource)).value.toString());
				}
			}
		};
		await walk(dir);
		return texts.join('\n');
	}

	test('a node whose title says "review" / "approval" / "human" / "manual" no longer stops the run', async () => {
		const { engine, notified } = setup();
		for (const label of ['Manager review', 'Approval', 'Human check', 'Manual step']) {
			const r = run('t', 'running');
			const state: IWorkflowNodeExecutionState = { nodeId: 'n', nodeLabel: label, status: 'running', startedAt: 1, executedTickets: [] };
			await engine._executeNode(r, { id: 'n', type: 'round-rect', label, x: 0, y: 0, width: 100, height: 60 } as IFlowchartNode, state);
			assert.strictEqual(r.status, 'running', label);
			assert.strictEqual(state.status, 'running', label);
			assert.strictEqual(state.waitingHumanPrompt, undefined, label);
			assert.deepStrictEqual(state.output, { message: `Node '${label}' successfully executed` });
		}
		assert.deepStrictEqual(notified, [], 'no "requires human interaction" notification');
	});

	test('an Action Buttons card is the gate: the request waits until a button is pressed and carries the card setting', async () => {
		const { pending } = setup();
		const { entry, promise } = gate(pending, true);
		let done: IHumanDecision | undefined;
		void promise.then(d => { done = d; });
		await Promise.resolve();
		assert.strictEqual(done, undefined, 'still waiting');
		assert.strictEqual(entry.allowAiPress, true);
		pending.resolve(entry.id, { label: 'Approve' }, 'User');
		assert.strictEqual((await promise)?.label, 'Approve');
		// the setting: visible name, default off, a person-only (designer) setting the AI cannot write
		const prop = getComponentSpec('button_group')!.props.find(p => p.name === 'allowAiPress')!;
		assert.deepStrictEqual([prop.default, prop.role, prop.kind], [false, 'editor', 'boolean']);
		assert.match(prop.description, new RegExp(AI_PRESS_SETTING_LABEL));
		const errs = validateComponentConfig('button_group', { allowAiPress: true } as Partial<ICustomField>, { writableRoles: ['config'], aiWrite: true });
		assert.ok(errs.some(e => e.code === 'notWritable'), JSON.stringify(errs));
		assert.ok(getComponentSpec('button_group')!.help!.designerConfig!.some(c => c.name === AI_PRESS_SETTING_LABEL));
	});

	test('the AI is refused when "Let the AI press these buttons" is off (default): the run keeps waiting, nothing is logged', async () => {
		const { pending, svc, engine, fileService } = setup();
		const r = run('w', 'waiting_human');
		engine._runs.set('w', r);
		const { promise } = gate(pending, undefined);
		let done = false;
		void promise.then(() => { done = true; });
		const out = await svc.resumeWorkflow('w', { label: 'Approve' }, { ai: { who: 'AI (Agent Central)', reason: 'tests passed' } });
		assert.strictEqual(out.resumed, false);
		assert.match(out.resumed ? '' : out.error, /Not pressed: 'Release gate' on ticket REL-0002 waits for a person\. Its setting "Let the AI press these buttons" is off, so only a person can press 'Approve' \/ 'Reject'\. Ask the user to click the button/);
		await Promise.resolve();
		assert.strictEqual(done, false);
		assert.strictEqual(r.status, 'waiting_human');
		assert.strictEqual(pending.list().length, 1);
		assert.strictEqual(await worklogText(fileService, 'file:///ws/WF-0001/REL-0002'), '');
		assert.ok(r.logs.some(l => /tried to press a button of 'Release gate'; refused/.test(l.message)));
		// explicit false is the same; a person (no `ai`) still presses
		assert.ok(aiPressRefusal({ fieldLabel: 'X', buttons: BUTTONS, allowAiPress: false }));
		assert.deepStrictEqual(await svc.resumeWorkflow('w', { label: 'Reject' }), { resumed: true });
		assert.strictEqual((await promise)?.by, 'User');
	});

	test('allowed: the AI press works and is written to the ticket\'s Work Log (who, which button, why)', async () => {
		const { pending, svc, engine, fileService } = setup();
		engine._runs.set('w', run('w', 'waiting_human'));
		const { promise } = gate(pending, true);
		assert.deepStrictEqual(await svc.resumeWorkflow('w', { label: 'Approve' }, { ai: { who: 'AI Agent "Release Bot"', reason: 'All checks are green' } }), { resumed: true });
		const decision = await promise;
		assert.deepStrictEqual([decision?.label, decision?.by], ['Approve', 'AI Agent "Release Bot"']);
		const log = await worklogText(fileService, 'file:///ws/WF-0001/REL-0002');
		assert.match(log, /AI Agent "Release Bot" pressed 'Approve' on 'Release gate'/);
		assert.match(log, /- Why: All checks are green/);
		assert.match(log, /- Button: 'Approve' \(buttonId 'btn_ok'\)/);
		assert.match(log, /Manager review/);
	});

	test('a card directly in a workflow node logs to the workflow ticket; the tool presses as the AI and names an AI Agent card', async () => {
		const { pending, svc, engine, fileService } = setup();
		engine._runs.set('w', run('w', 'waiting_human'));
		const first = gate(pending, true, false);
		const tool = new ResumeWorkflowStepTool(svc);
		const res = await tool.invoke({ parameters: { run_id: 'w', user_input: { label: 'Reject' }, reason: 'The user said reject' } } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		assert.strictEqual(res.toolResultError, undefined);
		assert.strictEqual((await first.promise)?.by, 'AI (Agent Central)');
		assert.match(await worklogText(fileService, 'file:///ws/WF-0001'), /AI \(Agent Central\) pressed 'Reject' on 'Release gate'[\s\S]*- Why: The user said reject/);

		const second = gate(pending, false, false);
		const refused = await tool.invoke({ parameters: { run_id: 'w', user_input: { label: 'Approve' }, [AI_CALLER_PARAM]: 'AI Agent "Bot"' } } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		assert.ok(refused.toolResultError);
		assert.match((refused.content[0] as { value: string }).value, /in workflow step 'Manager review' waits for a person/);
		pending.cancel(second.entry.id);

		const third = gate(pending, true, false);
		await tool.invoke({ parameters: { run_id: 'w', user_input: { label: 'Approve' }, [AI_CALLER_PARAM]: 'AI Agent "Bot"' } } as unknown as IToolInvocation, undefined as never, undefined as never, CancellationToken.None);
		assert.strictEqual((await third.promise)?.by, 'AI Agent "Bot"');
		// the tool description and the system prompt rule say it
		const desc = tool.getToolData().modelDescription;
		assert.match(desc, /"Let the AI press these buttons" is on/);
		assert.match(desc, /ask the user to click the button/);
		assert.match(AI_BUTTON_PRESS_RULE, /off by default, and you cannot turn it on/);
	});

	test('the AI Agent card\'s system prompt has the button rule when it may resume runs', () => {
		const config = effectiveAiAgentConfig(pickAiAgentConfig({}), pickAiAgentConfig({}));
		const input = { config, cardLabel: 'Bot', instructions: '' };
		assert.ok(buildAiAgentSystemPrompt(input, ['anyagent_resume_workflow_step']).includes(AI_BUTTON_PRESS_RULE));
		assert.ok(!buildAiAgentSystemPrompt(input, ['anyagent_get_ticket']).includes(AI_BUTTON_PRESS_RULE));
	});

	test('opening the canvas keeps the live waiting run (its saved copy does not replace it)', async () => {
		const { engine, fileService, svc } = setup();
		(svc as unknown as { _getAnyAgentGlobalFolders(): unknown })._getAnyAgentGlobalFolders = () => ({ workflowHistory: URI.parse('file:///global/workflow_history') });
		const live = run('w', 'waiting_human');
		live.workflowUri = 'file:///ws/WF-0001';
		engine._runs.set('w', live);
		const saved = { ...JSON.parse(JSON.stringify(live)), nodeStates: {} };
		await fileService.writeFile(URI.parse('file:///ws/WF-0001/.agents/workflow_runs.json'), VSBuffer.fromString(JSON.stringify([saved])));
		await (svc as unknown as { loadRunsForWorkflow(u: string): Promise<unknown> }).loadRunsForWorkflow('file:///ws/WF-0001');
		assert.strictEqual(engine._runs.get('w'), live, 'the live object stays');
		live.status = 'completed';
		await (svc as unknown as { loadRunsForWorkflow(u: string): Promise<unknown> }).loadRunsForWorkflow('file:///ws/WF-0001');
		assert.notStrictEqual(engine._runs.get('w'), live, 'an ended run may be replaced by its saved copy (as before)');
	});

	test('work log record and ticket folder helpers', () => {
		assert.strictEqual(ticketFolderPathOf('file:///ws/A/.agents/flowchart.json'), 'file:///ws/A');
		assert.strictEqual(ticketFolderPathOf('file:///ws/A/.agents/ticket.md'), 'file:///ws/A');
		assert.strictEqual(ticketFolderPathOf('file:///ws/A/ticket.md'), 'file:///ws/A');
		assert.strictEqual(ticketFolderPathOf('file:///ws/A/'), 'file:///ws/A');
		const rec = aiPressWorklogRecord({ fieldLabel: 'Gate' }, { buttonId: 'b', label: 'Go', at: '2026-12-13T00:00:00.000Z', by: 'AI' }, { who: 'AI' });
		assert.strictEqual(rec.entry_kind, 'ai_button_press');
		assert.match(rec.update_details, /- Why: \(no reason given\)/);
	});
});
