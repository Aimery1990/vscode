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
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ICustomField, ICustomModule, IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/* CI-298: who speaks in a TTS card (ticket run) and a TTS step (workflow node): the real runtime, a recorded voice service. */
suite('CI-298 TTS card and step: own model, else the Speech Model, else stop', () => {
	const disposables = new DisposableStore();
	const ROOT = URI.file('/ws');
	const TICKET = URI.joinPath(ROOT, 'T-1');
	const SPEECH = { providerId: 'aliyun', modelId: 'qwen-s', credentialId: 'cred-s', voice: 'Serena' };
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let module: ICustomModule;
	let speech: object | undefined;
	let spoken: object[];
	let failure: string | undefined;

	setup(async () => {
		speech = undefined;
		spoken = [];
		failure = undefined;
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		module = { id: 'speak', name: 'Speak', color: '#06b6d4', fields: [] };
		const credentials = {
			getSpeechModel: () => speech,
			synthesizeSpeech: async (o: object) => { spoken.push(o); return failure ? { success: false, error: failure } : { success: true, audioBuffer: new Uint8Array([1, 2, 3]), format: 'wav' }; }
		};
		const accessor: ServicesAccessor = {
			get: <T>(id: unknown): T => {
				if (id !== IAgentCredentialService) {
					throw new Error('service not available in the test');
				}
				return credentials as T;
			}
		};
		runtime = new TicketWorkflowRuntime(
			{ getAllSnapshots: () => [] } as unknown as IEntityPersistenceService,
			{ getCustomModules: async () => [module], getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type') } as unknown as ICustomModulesService,
			fileService, { invokeFunction: <R>(fn: (a: ServicesAccessor) => R): R => fn(accessor) } as unknown as IInstantiationService, new NullLogService(),
			{ findWorkspaceRootUri: async () => ROOT, getWorkspaces: async () => [], getStatusInfoForTicket: async () => undefined } as unknown as IWorkspacesExplorerService, {} as ITerminalService);
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const card = (extra: object) => ({ id: 'say', label: 'Say', type: 'tts', defaultContent: 'Hello.', ...extra }) as ICustomField;

	async function inTicket(field: ICustomField) {
		module.fields = [{ id: 'title', label: 'Title', type: 'text' } as ICustomField, field, { id: 'next', label: 'Next', type: 'tts', targetModel: 'm', targetProvider: 'openai', defaultContent: '' } as ICustomField];
		await fileService.writeFile(URI.joinPath(TICKET, '.agents', 'ticket.md'), VSBuffer.fromString('# T-1\n\n## Overview\n\n- **Ticket ID**: T-1\n- **Ticket Type**: speak\n- **Status**: Todo\n- **Priority**: Medium\n'));
		return runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User' });
	}
	const inNode = (field: ICustomField) => runtime.executeNodeComponent(ROOT, URI.joinPath(ROOT, 'WF-1'), field, {}, { workflowRunId: 'run-1', workflowNodeId: 'n1', workflowNodeLabel: 'Node 1' });

	test('a stored model: the same call and the same cache key as before CI-298, whatever the Speech Model is', async () => {
		const cases: [object, object, string][] = [
			[{ targetProvider: 'aliyun', targetModel: 'qwen3-tts-flash', targetCredentialId: 'cred-a', ttsVoice: 'Ethan', ttsFormat: 'wav', ttsLanguage: 'English' },
			{ text: 'Hello.', modelId: 'qwen3-tts-flash', credentialId: 'cred-a', providerId: 'aliyun', format: 'wav', voice: 'Ethan', language: 'English' }, '["Hello.","aliyun","qwen3-tts-flash","Ethan","wav","English"]'],
			[{ targetProvider: 'openai', targetModel: 'tts-1-hd' },
			{ text: 'Hello.', modelId: 'tts-1-hd', credentialId: undefined, providerId: 'openai', format: 'mp3', voice: 'alloy', language: undefined }, '["Hello.","openai","tts-1-hd","alloy","mp3"]'],
			[{ targetModel: 'gemini-x-tts' },
			{ text: 'Hello.', modelId: 'gemini-x-tts', credentialId: undefined, providerId: 'gemini', format: 'mp3', voice: 'Kore', language: undefined }, '["Hello.","gemini","gemini-x-tts","Kore","mp3"]']
		];
		for (const [settings, call, cacheKey] of cases) {
			for (const s of [undefined, SPEECH]) {
				speech = s;
				spoken = [];
				assert.ok((await inTicket(card(settings))).success);
				const field = card(settings);
				assert.strictEqual((await inNode(field)).status, 'success');
				assert.deepStrictEqual(spoken, [call, call]);
				assert.strictEqual(Reflect.get(field, 'ttsLastCacheKey'), cacheKey);
				await inNode(field);
				assert.strictEqual(spoken.length, 2, 'the saved audio is used again');
			}
		}
	});

	test('no model of its own: the Speech Model with its account and voice', async () => {
		speech = SPEECH;
		// what is left on the card of another provider does not count
		for (const settings of [{}, { targetModel: '', targetProvider: 'gemini', targetCredentialId: 'cred-g', ttsVoice: 'Kore' }]) {
			spoken = [];
			assert.ok((await inTicket(card(settings))).success);
			assert.strictEqual((await inNode(card(settings))).status, 'success');
			const call = { text: 'Hello.', modelId: 'qwen-s', credentialId: 'cred-s', providerId: 'aliyun', format: 'mp3', voice: 'Serena', language: undefined };
			assert.deepStrictEqual(spoken, [call, call]);
		}
	});

	test('no model of its own and no Speech Model: the run stops, nothing is sent, the message says where to pick', async () => {
		const ticket = await inTicket(card({}));
		assert.strictEqual(ticket.success, false);
		const node = await inNode(card({}));
		assert.strictEqual(node.status, 'failed');
		for (const error of [ticket.error, node.error]) {
			assert.match(error ?? '', /No speech model is picked for the card 'Say'\. Pick one in Settings > AI LLM Providers > Speech Model, or on the card at 'AI Model'\./);
		}
		assert.strictEqual(spoken.length, 0);
	});

	test('a failed request fails the card like any other: the whole error, no output for later cards; "Ignore error" as for an AI Prompt', async () => {
		failure = 'The account X could not make speech with the model \'m\'.\nOriginal error: HTTP 500 {"error":"boom"}';
		const own = { targetProvider: 'openai', targetModel: 'm' };
		const stopped = await inTicket(card(own));
		assert.strictEqual(stopped.success, false);
		const step = stopped.stepResults.find(r => r.fieldLabel === 'Say')!;
		assert.deepStrictEqual([step.status, step.error, step.output], ['failed', `Text to Speech 'Say' failed: ${failure}`, undefined]);
		assert.ok(!stopped.stepResults.some(r => r.fieldLabel === 'Next'), 'the run stopped there');
		assert.ok(!JSON.stringify(stopped.contextVariables).includes('TTS Error'));
		// the rule of ignoreError.ts: a failed AI Prompt or TTS request is an exception, never an ignorable error result
		const refused = await inTicket(card({ ...own, ignoreError: true }));
		assert.strictEqual(refused.success, false);
		assert.strictEqual(refused.stepResults.find(r => r.fieldLabel === 'Say')?.ignoreRefused, 'Not ignored: this is an exception, not an error result');
		assert.ok(!refused.stepResults.some(r => r.fieldLabel === 'Next'));
	});
});
