/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService, ServicesAccessor } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { ILanguageModelToolsService } from '../../../chat/common/tools/languageModelToolsService.js';
import { FakeLlmTransport } from '../../../aiAgent/test/browser/fakeLlmTransport.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { readFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-236 (ANYAG-0995), the DEMOW-0116 shape as a synthetic Freestyle ticket: the card's structure (set in its Component
 * settings dialog) says the own-server model gpu-llm, while an old copy in the card's ticket value says the paid
 * qwen3.8-max with a 7200 s limit. Run and Continue use the structure's model; the stale copy is taken out of the value
 * when the run saves it (the run's output, steps and progress stay).
 */

const ROOT = URI.file('/ws');
const TICKET = URI.joinPath(ROOT, 'T-1');
const AGENTS = URI.joinPath(TICKET, '.agents');
const LABEL = 'Reader phase 2';

const STRUCTURE = {
	id: 'reader', name: 'Freestyle', color: '#2dd4bf', fields: [
		{ id: 'title', label: 'Title', type: 'text' },
		{
			id: 'ai_agent_2', label: LABEL, type: 'ai_agent', agentGoal: 'Say hello.', agentTimeLimitSec: 0, agentMaxSteps: 0, agentMaxTokens: 0,
			targetProvider: 'custom-openai', targetModel: 'gpu-llm', targetCredentialId: 'cred-gpu', agentEffort: 'high', agentAutoModel: false, agentTools: ['tickets.read']
		}
	]
};

function staleValue(withProgress: boolean): Record<string, unknown> {
	return {
		agentGoal: 'Say hello.', targetProvider: 'aliyun', targetModel: 'qwen3.8-max', targetCredentialId: 'cred-aliyun', agentEffort: 'medium', agentTimeLimitSec: 7200,
		limitsSetBy: { by: 'AI', because: 'no reason given', at: '2026-12-20T05:36:57.322Z', values: { agentTimeLimitSec: 7200 } }, agentTools: ['tickets.read'], agentToolsVersion: 2,
		output: 'earlier partial answer', trace: [], usage: { input: 1, output: 1, total: 2 }, stopReason: 'timeout', notices: [], lastExecuted: '2026-12-23T11:34:23.159Z',
		steps: 27, toolCalls: 47, durationMs: 7203865, model: 'qwen3.8-max', provider: 'aliyun', round: 2,
		...(withProgress ? { progress: { version: 1, rounds: 2, text: 'Notes of the earlier rounds.', totals: { steps: 27, toolCalls: 47, input: 1, output: 1, cached: 0, durationMs: 7203865 }, savedAt: '2026-12-23T11:34:23.159Z' } } : {})
	};
}

function ticketMd(value: string): string {
	return [
		'# T-1', '', '## Overview', '', '- **Workspace ID**: WS-0000', '- **Ticket ID**: T-1', '- **Ticket Type**: freestyle', '',
		'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:',
		`  - **${LABEL}**: ${value}`, '',
		'- **Status**: Todo', '- **Priority**: Medium', ''
	].join('\n');
}

suite('CI-236 a Freestyle AI Agent card runs with its one set of settings', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let transport: FakeLlmTransport;

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		await fileService.writeFile(URI.joinPath(AGENTS, 'freestyle_schema.json'), VSBuffer.fromString(JSON.stringify(STRUCTURE, null, 2)));
		const services = new Map<unknown, unknown>([
			[IAgentCredentialService, {
				getCredentials: async () => [
					{ id: 'cred-gpu', name: 'GPU server', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['gpu-llm'] },
					{ id: 'cred-aliyun', name: 'Aliyun', providerId: 'aliyun', createdAt: 0, cachedModels: ['qwen3.8-max'] }
				],
				getDefaultModel: () => undefined,
				getApiKey: async () => 'k'
			}],
			[ILanguageModelToolsService, { getTool: () => undefined, invokeTool: async () => ({ content: [] }) }]
		]);
		const accessor: ServicesAccessor = {
			get: <T>(id: unknown): T => {
				if (!services.has(id)) {
					throw new Error('service not available in the test');
				}
				return services.get(id) as T;
			}
		};
		const instantiation = { invokeFunction: <R>(fn: (a: ServicesAccessor) => R): R => fn(accessor) } as unknown as IInstantiationService;
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined, saveSnapshot: async () => { } } as unknown as IEntityPersistenceService;
		const customModules = { getCustomModules: async () => [], getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type') } as unknown as ICustomModulesService;
		const explorer = { findWorkspaceRootUri: async () => ROOT, getWorkspaces: async () => [], getStatusInfoForTicket: async () => undefined } as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
		transport = new FakeLlmTransport(() => ({ text: 'Hello.' }));
		runtime.aiAgentTransportForTests = transport;
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	async function storedValue(): Promise<Record<string, unknown>> {
		const res = await runtime.getTicket(ROOT, TICKET.fsPath);
		const v = res.customMetadata?.[LABEL];
		return typeof v === 'string' ? JSON.parse(v) : v as Record<string, unknown>;
	}

	for (const continueRun of [false, true]) {
		test(`${continueRun ? 'Continue' : 'Run'}: the structure's model is used, the stale copy leaves the value, the run's record stays`, async () => {
			await fileService.writeFile(URI.joinPath(AGENTS, 'ticket.md'), VSBuffer.fromString(ticketMd(JSON.stringify(staleValue(continueRun)))));
			const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User', onlyFieldId: 'ai_agent_2', ...(continueRun ? { aiAgentContinue: true } : {}) });
			await flushTicketChangeRecorder();
			assert.strictEqual(res.success, true, res.error);
			assert.ok(transport.requests.length > 0);
			for (const r of transport.requests) {
				assert.strictEqual(r.body.model, 'gpu-llm', 'every model call goes to the structure\'s model');
				assert.ok(r.url.startsWith('http://127.0.0.1:9/v1'), r.url);
			}
			const value = await storedValue();
			assert.strictEqual(value.model, 'gpu-llm');
			assert.strictEqual(value.provider, 'custom-openai');
			for (const k of ['targetModel', 'targetProvider', 'targetCredentialId', 'agentEffort', 'agentTimeLimitSec', 'limitsSetBy', 'agentGoal', 'agentTools']) {
				assert.strictEqual(Object.prototype.hasOwnProperty.call(value, k), false, `${k} is no longer copied into the value`);
			}
			assert.strictEqual(value.output, 'Hello.');
			if (continueRun) {
				assert.strictEqual(value.round, 3, 'Continue goes on from the saved progress');
			}
			// the structure is unchanged: it is the card's one set of settings
			const field = (await readFreestyleSchema(fileService, TICKET))?.fields?.find(f => f.id === 'ai_agent_2') as unknown as Record<string, unknown>;
			assert.deepStrictEqual([field.targetModel, field.agentEffort, field.agentTimeLimitSec], ['gpu-llm', 'high', 0]);
		});
	}

	test('the safety net: Run from a panel that showed other settings does not start; the error names both; the progress stays', async () => {
		await fileService.writeFile(URI.joinPath(AGENTS, 'ticket.md'), VSBuffer.fromString(ticketMd(JSON.stringify(staleValue(true)))));
		const shown = { provider: 'aliyun', model: 'qwen3.8-max', credentialId: 'cred-aliyun', effort: 'medium', maxSteps: undefined, timeLimitSec: 7200, maxTokens: undefined };
		const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User', onlyFieldId: 'ai_agent_2', aiAgentShown: shown });
		await flushTicketChangeRecorder();
		assert.strictEqual(res.success, false);
		assert.strictEqual(transport.requests.length, 0, 'no model was called');
		const value = await storedValue();
		assert.strictEqual(value.error, `AI Agent '${LABEL}' was not started: it would run with custom-openai / gpu-llm, thinking Deep, no step limit, no time limit, no token limit, but its settings show aliyun / qwen3.8-max, thinking Standard, no step limit, 7200 s, no token limit. Open the card's settings, check them and save, then run it again.`);
		assert.strictEqual((value.progress as { rounds: number }).rounds, 2, 'Continue still works afterwards');
	});

	test('the run shows what it really uses: provider / model, key, thinking and limits', async () => {
		await fileService.writeFile(URI.joinPath(AGENTS, 'ticket.md'), VSBuffer.fromString(ticketMd(JSON.stringify(staleValue(false)))));
		const shown = { provider: 'custom-openai', model: 'gpu-llm', credentialId: 'cred-gpu', effort: 'high', maxSteps: undefined, timeLimitSec: undefined, maxTokens: undefined };
		const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User', onlyFieldId: 'ai_agent_2', aiAgentShown: shown });
		await flushTicketChangeRecorder();
		assert.strictEqual(res.success, true, res.error);
		const value = await storedValue();
		assert.strictEqual(value.usedSettings, 'This run uses custom-openai / gpu-llm (key GPU server), thinking Deep, limits: no step limit, no time limit, no token limit.');
	});
});
