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
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { InMemoryStorageService, IStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { Event } from '../../../../../base/common/event.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { IAuthenticationService } from '../../../../services/authentication/common/authentication.js';
import { AgentsManagerService } from '../../../agentsManager/browser/agentsManagerService.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { IAgentCredentialService, IAgentItem, IAgentProfilePatch, IAgentsManagerService, isNonChatModelId } from '../../../agentsManager/common/agentsManager.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { agentProfileFieldOfPath, AgentProfileValidationError, agentRegistryEditOf, applyAgentProfileUpdate, applyAgentRegistryEdit, checkAgentModel, checkAgentRole, IAgentModelChoice, readAgentProfileFiles, setAgentSystemPrompt } from '../../common/agentProfile.js';
import { extractTicketFields } from '../../common/ticketChangeLog.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';
import { agentModelChoices, writeAgentProfileField } from '../../browser/agentProfileOps.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';

const TICKET_MD = [
	'# AGT-0001', '', '## Overview', '', '- **Workspace ID**: AGT-0000', '- **Ticket ID**: AGT-0001', '- **Ticket Path**: AGT-0001', '- **Ticket Type**: agent', '',
	'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
	'- **Current AI Agent**: None', '- **Status**: idle', '- **Priority**: Medium', '', '### Link', '- **Link To**: None', '- **Linked By**: None', ''
].join('\n');
const INSTRUCTION_MD = '# Instruction - AGT-0001\n\n## Overview\n\n- **Ticket ID**: AGT-0001\n- **Ticket Type Prompt**: Agent rules\n- **Ticket Prompt**: None\n- **Ego MDs Paths**:\n  - [instruction.md](instruction.md)\n';
const CHOICES: IAgentModelChoice[] = [
	{ modelId: 'gemini-2.5-flash', providerId: 'gemini', credentialId: 'c-g', source: 'G (gemini)' },
	{ modelId: 'qwen-max', providerId: 'aliyun', credentialId: 'c-a', source: 'A (aliyun)' }
];

/** UI-101: an agent ticket.md with every line a dialog save must keep. */
const FULL_AGENT_TICKET_MD = [
	'# AGT-0001', '', '## Overview', '', '- **Workspace ID**: AGT-0000', '- **Ticket ID**: AGT-0001', '- **Ticket Path**: AGT-0001', '- **Ticket Type**: agent', '- **Type Definition**: Agent', '',
	'### Profile Data', '- **Created By**: User', '- **Created At**: 2026-12-01 09:00', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
	'### Self Defined Data (If any)', '- **Self Defined Data Structure**: .agents/entity_type/agent.yaml', '- **Self Defined Data Value**:', '  - **Notes**: keep me', '',
	'- **Current AI Agent**: None', '- **AI Model**: gemini-2.5-flash', '- **AI Provider**: gemini', '- **Agent Role**: Reviewer', '- **Status**: busy', '- **Priority**: High', '- **Labels**: core', '- **Depends On**: AGT-0002', '- **Independent from Parent**: Yes', '',
	'### Link', '- **Link To**: AGT-0002', '- **Linked By**: AGT-0003', ''
].join('\n');
/** The lines of FULL_AGENT_TICKET_MD that no dialog save may change (the dialog does not edit them). */
const KEPT_AGENT_LINES = ['- **Ticket Path**: AGT-0001', '- **Type Definition**: Agent', '  - **Notes**: keep me', '- **Status**: busy', '- **Priority**: High', '- **Labels**: core', '- **Depends On**: AGT-0002', '- **Independent from Parent**: Yes', '- **Link To**: AGT-0002', '- **Linked By**: AGT-0003', '- **Created At**: 2026-12-01 09:00'];

suite('Agent profile fields: AI Model, Agent Role, System Prompt (UI-100, ANYAG-0415)', () => {

	test('update paths name the agent fields; others do not', () => {
		assert.strictEqual(agentProfileFieldOfPath('/Attributes/AI Model'), 'AI Model');
		assert.strictEqual(agentProfileFieldOfPath('/ai model'), 'AI Model');
		assert.strictEqual(agentProfileFieldOfPath('/Attributes/Agent Role'), 'Agent Role');
		assert.strictEqual(agentProfileFieldOfPath('/Instructions/System Prompt'), 'System Prompt');
		assert.strictEqual(agentProfileFieldOfPath('/System Prompt'), 'System Prompt');
		assert.strictEqual(agentProfileFieldOfPath('/Custom/AI Model'), undefined);
		assert.strictEqual(agentProfileFieldOfPath('/Instructions/Ticket Prompt'), undefined);
	});

	test('AI Model: a listed model takes its provider and credential; a typed one its provider by name; bad values are errors', () => {
		assert.deepStrictEqual(checkAgentModel('qwen-max', CHOICES, 'gemini', isNonChatModelId), { modelId: 'qwen-max', providerId: 'aliyun', credentialId: 'c-a' });
		assert.deepStrictEqual(checkAgentModel(' claude-sonnet-4 ', CHOICES, 'gemini', isNonChatModelId), { modelId: 'claude-sonnet-4', providerId: 'anthropic' });
		assert.deepStrictEqual(checkAgentModel('my-local-model', CHOICES, 'custom-openai', isNonChatModelId), { modelId: 'my-local-model', providerId: 'custom-openai' });
		assert.match(String(checkAgentModel('', CHOICES, 'gemini', isNonChatModelId)), /cannot be empty/);
		assert.match(String(checkAgentModel('tts-1', CHOICES, 'gemini', isNonChatModelId)), /not a chat model/);
		assert.match(String(checkAgentModel('my-local-model', [], undefined, isNonChatModelId)), /provider .* is unknown/);
	});

	test('Agent Role: one line, not empty, not too long', () => {
		assert.deepStrictEqual(checkAgentRole('  Release\nreviewer '), { role: 'Release reviewer' });
		assert.match(String(checkAgentRole('  ')), /cannot be empty/);
		assert.match(String(checkAgentRole('x'.repeat(201))), /too long/);
	});

	test('writes AI Model + AI Provider and Agent Role into ticket.md, the System Prompt (one line per item) into instruction.md', () => {
		let r = applyAgentProfileUpdate({ ticketMd: TICKET_MD, instructionMd: INSTRUCTION_MD, field: 'AI Model', value: 'qwen-max', choices: CHOICES, isNonChatModelId });
		assert.match(r.ticketMd, /- \*\*Current AI Agent\*\*: None\n- \*\*AI Model\*\*: qwen-max\n- \*\*AI Provider\*\*: aliyun\n- \*\*Status\*\*: idle/);
		r = applyAgentProfileUpdate({ ticketMd: r.ticketMd, instructionMd: r.instructionMd, field: 'Agent Role', value: 'Release reviewer', choices: CHOICES, isNonChatModelId });
		r = applyAgentProfileUpdate({ ticketMd: r.ticketMd, instructionMd: r.instructionMd, field: 'AI Model', value: 'gemini-2.5-flash', choices: CHOICES, isNonChatModelId });
		r = applyAgentProfileUpdate({ ticketMd: r.ticketMd, instructionMd: r.instructionMd, field: 'System Prompt', value: 'You review releases.\r\n1. Read the change list\n2. Report risks  \n', choices: CHOICES, isNonChatModelId });
		assert.deepStrictEqual(readAgentProfileFiles(r.ticketMd, r.instructionMd), { model: 'gemini-2.5-flash', providerId: 'gemini', role: 'Release reviewer', systemPrompt: 'You review releases.\n1. Read the change list\n2. Report risks' });
		assert.strictEqual((r.ticketMd.match(/AI Model/g) || []).length, 1, 'the line is replaced, not added twice');
		assert.match(r.instructionMd, /- \*\*Ticket Prompt\*\*: None\n- \*\*System Prompt\*\*: You review releases.\n1. Read the change list\n2. Report risks\n- \*\*Ego MDs Paths\*\*:/);
		assert.deepStrictEqual(r.registry, { systemPrompt: 'You review releases.\n1. Read the change list\n2. Report risks' });
		// replacing a multi-line prompt drops its old lines
		const shorter = setAgentSystemPrompt(r.instructionMd, 'Only this');
		assert.strictEqual(readAgentProfileFiles('', shorter).systemPrompt, 'Only this');
		assert.ok(!/Report risks/.test(shorter));
		assert.throws(() => applyAgentProfileUpdate({ ticketMd: TICKET_MD, instructionMd: INSTRUCTION_MD, field: 'AI Model', value: 'whisper-1', choices: CHOICES, isNonChatModelId }), AgentProfileValidationError);
	});

	test('the history tracks the agent fields', () => {
		const r = applyAgentProfileUpdate({ ticketMd: TICKET_MD, instructionMd: INSTRUCTION_MD, field: 'AI Model', value: 'qwen-max', choices: CHOICES, isNonChatModelId });
		const t = extractTicketFields('ticket.md', r.ticketMd);
		assert.strictEqual(t.get('ai_model')?.value, 'qwen-max');
		assert.strictEqual(t.get('ai_provider')?.value, 'aliyun');
		const i = extractTicketFields('instruction.md', setAgentSystemPrompt(INSTRUCTION_MD, 'a\nb'));
		assert.strictEqual(i.get('system_prompt')?.value, 'a\nb');
	});

	test('model choices: the Default Model, then the chat models of enabled credentials', async () => {
		const creds = {
			getDefaultModel: () => ({ providerId: 'gemini', modelId: 'gemini-2.5-flash' }),
			getCredentials: async () => [
				{ id: 'c1', name: 'G', providerId: 'gemini', cachedModels: ['gemini-2.5-flash', 'gemini-2.5-pro', 'imagen-3'], createdAt: 0 },
				{ id: 'c2', name: 'Off', providerId: 'openai', isEnabled: false, cachedModels: ['gpt-5'], createdAt: 0 }
			]
		} as unknown as IAgentCredentialService;
		assert.deepStrictEqual((await agentModelChoices(creds)).map(c => `${c.modelId}|${c.providerId}`), ['gemini-2.5-flash|gemini', 'gemini-2.5-pro|gemini']);
		assert.deepStrictEqual(await agentModelChoices(undefined), []);
	});

	test('UI-101: an edit of the registered agent changes only the edited lines', () => {
		const files = { ticketMd: FULL_AGENT_TICKET_MD, instructionMd: INSTRUCTION_MD + '- **System Prompt**: Old\n', readmeMd: '# AGT-0001\n\n- **Ticket Type**: agent\n- **Title**: Agent\n- **Description**: An agent\n' };
		assert.deepStrictEqual(applyAgentRegistryEdit(files, {}), files);
		const next = applyAgentRegistryEdit(files, { title: 'Renamed', systemPrompt: 'New\n1. a', model: { modelId: 'qwen-max', providerId: 'aliyun' } });
		assert.strictEqual(next.readmeMd, files.readmeMd.replace('Title**: Agent', 'Title**: Renamed'));
		assert.strictEqual(next.ticketMd, FULL_AGENT_TICKET_MD.replace('AI Model**: gemini-2.5-flash', 'AI Model**: qwen-max').replace('AI Provider**: gemini', 'AI Provider**: aliyun'));
		assert.strictEqual(readAgentProfileFiles(next.ticketMd, next.instructionMd).systemPrompt, 'New\n1. a');
		// the dialog's Role & Description: README Description, and the Agent Role line (it exists)
		const roled = applyAgentRegistryEdit(files, { role: 'Release reviewer' });
		assert.ok(roled.readmeMd.includes('- **Description**: Release reviewer'));
		assert.strictEqual(roled.ticketMd, FULL_AGENT_TICKET_MD.replace('Agent Role**: Reviewer', 'Agent Role**: Release reviewer'));
		// only what changed between the two registry versions (a status-only update is no edit)
		const base = { name: 'Agent', title: 'Agent', role: 'r', systemPrompt: 'p', model: { modelId: 'm', providerId: 'g' } };
		assert.deepStrictEqual(agentRegistryEditOf(base, { ...base }), {});
		assert.deepStrictEqual(agentRegistryEditOf(base, { ...base, title: 'T2', systemPrompt: 'p2' }), { title: 'T2', systemPrompt: 'p2' });
		assert.deepStrictEqual(agentRegistryEditOf(base, { ...base, model: { modelId: 'm2', providerId: 'g' } }), { model: { modelId: 'm2', providerId: 'g' } });
	});

	suite('writers (the AI tool and the page share one code path)', () => {
		const disposables = new DisposableStore();
		let fileService: FileService;
		let engine: TicketDataEngine;
		let patches: { folder: string; patch: IAgentProfilePatch }[];
		const ws = URI.file('/ws');
		const agentDir = URI.joinPath(ws, 'AGT-0001');
		const file = (name: string) => URI.joinPath(agentDir, '.agents', name);
		const write = (uri: URI, text: string) => fileService.writeFile(uri, VSBuffer.fromString(text));
		const read = async (name: string) => (await fileService.readFile(file(name))).value.toString();
		const worklog = { user_request: 'r', update_summary: 's', update_details: 'd', update_conclusion: 'c' };
		const agentsService = () => ({ getAgents: async () => [], updateAgentProfile: async (folder: string, patch: IAgentProfilePatch) => { patches.push({ folder, patch }); return true; } } as unknown as IAgentsManagerService);

		setup(async () => {
			patches = [];
			fileService = disposables.add(new FileService(new NullLogService()));
			disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
			await write(URI.joinPath(ws, '.agents', 'ticket.md'), '# WS\n\n## Overview\n\n- **Workspace ID**: AGT-0000\n- **Ticket ID**: AGT-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
			await write(file('ticket.md'), TICKET_MD);
			await write(file('instruction.md'), INSTRUCTION_MD);
			await write(file('README.md'), '# AGT-0001\n\n- **Ticket ID**: AGT-0001\n- **Title**: Agent\n- **Description**: An agent\n');
			await write(file('worklog.md'), '# Worklog\n');
			await write(URI.joinPath(ws, 'AGT-0002', '.agents', 'ticket.md'), TICKET_MD.replace(/AGT-0001/g, 'AGT-0002').replace('Ticket Type**: agent', 'Ticket Type**: task'));
			const wsService = {
				getWorkspaces: async () => [{ name: 'Agents', code: 'AGT', uri: ws, isCurrent: true }],
				resolveEntityCode: async () => 'AGT',
				scanWorkspaceChildren: async () => [],
				getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
				getWorkspaceLabels: async () => [],
				refreshCaches: () => { },
			} as unknown as IWorkspacesExplorerService;
			engine = new TicketDataEngine(
				fileService, wsService, agentsService(), {} as IInstantiationService,
				{ userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService
			);
		});
		teardown(async () => {
			await flushTicketChangeRecorder();
			disposables.clear();
		});

		test('the AI tool (updateTicket) writes AI Model / Agent Role / System Prompt, records AI Agent, updates the registry', async () => {
			const res = await engine.updateTicket({ workspace_id: 'AGT-0000', ticket_id: 'AGT-0001', updates: { '/Attributes/AI Model': 'claude-sonnet-4', '/Attributes/Agent Role': 'Reviewer', '/Instructions/System Prompt': 'Rules: 1. Be short 2. Be exact' }, worklog_record: worklog }, { normalizeAiText: true }) as { agent_profile?: unknown; text_normalized?: string[] };
			const files = readAgentProfileFiles(await read('ticket.md'), await read('instruction.md'));
			assert.deepStrictEqual(files, { model: 'claude-sonnet-4', providerId: 'anthropic', role: 'Reviewer', systemPrompt: 'Rules:\n1. Be short\n2. Be exact' });
			assert.deepStrictEqual(res.agent_profile, { ai_model: 'claude-sonnet-4', ai_provider: 'anthropic', agent_role: 'Reviewer', system_prompt: 'Rules:\n1. Be short\n2. Be exact' });
			assert.deepStrictEqual(patches, [{ folder: agentDir.fsPath, patch: { model: { modelId: 'claude-sonnet-4', providerId: 'anthropic' }, role: 'Reviewer', systemPrompt: 'Rules:\n1. Be short\n2. Be exact' } }]);
			await flushTicketChangeRecorder();
			const changes = (await engine.getTicketHistory({ workspace_id: 'AGT-0000', ticket_id: 'AGT-0001' })).changes as { field: string; actor?: unknown }[];
			for (const f of ['ai_model', 'ai_provider', 'agent_role', 'system_prompt']) {
				const ch = changes.find(c => c.field === f);
				assert.ok(ch && /AI Agent/.test(JSON.stringify(ch)), `${f} recorded by the AI Agent: ${JSON.stringify(changes.map(c => c.field))}`);
			}
		});

		test('the AI tool: an invalid value or a non-agent ticket changes nothing', async () => {
			await assert.rejects(engine.updateTicket({ workspace_id: 'AGT-0000', ticket_id: 'AGT-0001', updates: { '/Attributes/AI Model': 'tts-1', '/Status': 'busy' }, worklog_record: worklog }), /Nothing was changed .*not a chat model/);
			assert.strictEqual(await read('ticket.md'), TICKET_MD);
			await assert.rejects(engine.updateTicket({ workspace_id: 'AGT-0000', ticket_id: 'AGT-0002', updates: { '/Attributes/Agent Role': 'x' }, worklog_record: worklog }), /is not an agent/);
			assert.deepStrictEqual(patches, []);
		});

		test('the page writer (writeAgentProfileField) records the User; errors write nothing', async () => {
			await writeAgentProfileField({ fileService, agents: agentsService(), credentials: undefined, folder: agentDir, ticketMdUri: file('ticket.md'), instructionMdUri: file('instruction.md'), field: 'AI Model', value: 'gemini-2.5-pro', actor: 'User' });
			await writeAgentProfileField({ fileService, agents: agentsService(), credentials: undefined, folder: agentDir, ticketMdUri: file('ticket.md'), instructionMdUri: file('instruction.md'), field: 'System Prompt', value: 'Line 1\n1. a\n2. b', actor: 'User' });
			assert.deepStrictEqual(readAgentProfileFiles(await read('ticket.md'), await read('instruction.md')), { model: 'gemini-2.5-pro', providerId: 'gemini', role: undefined, systemPrompt: 'Line 1\n1. a\n2. b' });
			await flushTicketChangeRecorder();
			const changes = (await engine.getTicketHistory({ workspace_id: 'AGT-0000', ticket_id: 'AGT-0001' })).changes as { field: string }[];
			const ch = changes.find(c => c.field === 'ai_model');
			assert.ok(ch && /User/.test(JSON.stringify(ch)), JSON.stringify(changes));
			const before = await read('ticket.md');
			await assert.rejects(writeAgentProfileField({ fileService, agents: agentsService(), credentials: undefined, folder: agentDir, ticketMdUri: file('ticket.md'), instructionMdUri: file('instruction.md'), field: 'Agent Role', value: '  ', actor: 'User' }), AgentProfileValidationError);
			assert.strictEqual(await read('ticket.md'), before);
		});

		test('UI-101: saving the agent edit dialog (AgentsManagerService.updateAgent) keeps every other line of the agent files', async () => {
			await write(file('ticket.md'), FULL_AGENT_TICKET_MD);
			await write(file('instruction.md'), INSTRUCTION_MD + '- **System Prompt**: Old prompt\n');
			const regenerated: unknown[] = [];
			const storage = disposables.add(new InMemoryStorageService());
			const service = disposables.add(new AgentsManagerService(
				storage,
				fileService,
				{ getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService,
				{ onDidChangeSnapshots: Event.None, getSnapshot: () => undefined, writeEntity4MDFiles: async (...args: unknown[]) => { regenerated.push(args); return agentDir; } } as unknown as IEntityPersistenceService,
				{ onDidChangeSessions: Event.None, onDidRegisterAuthenticationProvider: Event.None, onDidChangeDeclaredProviders: Event.None, declaredProviders: [], getSessions: async () => [] } as unknown as IAuthenticationService
			));
			const registered: IAgentItem = { id: 'a1', name: 'Agent', title: 'Agent', role: 'An agent', systemPrompt: 'Old prompt', model: { providerId: 'gemini', modelId: 'gemini-2.5-flash' }, folderPath: agentDir.fsPath, scopeType: 'workspace', scopeName: 'Agents', status: 'idle', createdAt: 0, updatedAt: 0 } as unknown as IAgentItem;
			storage.store('workbench.agentsManager.agents:unauthenticated', JSON.stringify([registered]), StorageScope.PROFILE, StorageTarget.USER);
			const [agent] = await service.getAgents();
			assert.strictEqual(agent?.id, 'a1');

			// what agentEditorDialog does on "Save Changes": new title, prompt and model; role unchanged
			await service.updateAgent({ ...agent, name: 'Agent Renamed', title: 'Agent Renamed', role: agent.role, systemPrompt: 'New prompt\n1. Read\n2. Report', model: { providerId: 'aliyun', modelId: 'qwen-max', credentialId: 'c-a' }, updatedAt: Date.now() });
			const ticketMd = await read('ticket.md');
			for (const line of KEPT_AGENT_LINES) {
				assert.ok(ticketMd.includes(line), `kept: ${line}\n${ticketMd}`);
			}
			assert.deepStrictEqual(readAgentProfileFiles(ticketMd, await read('instruction.md')), { model: 'qwen-max', providerId: 'aliyun', role: 'Reviewer', systemPrompt: 'New prompt\n1. Read\n2. Report' });
			const readme = await read('README.md');
			assert.ok(readme.includes('- **Title**: Agent Renamed') && readme.includes('- **Description**: An agent') && readme.includes('- **Ticket ID**: AGT-0001'), readme);
			assert.ok((await read('instruction.md')).includes('- **Ticket Type Prompt**: Agent rules'));
			assert.deepStrictEqual(regenerated, [], 'the files are not regenerated');

			// a status-only update (assignTaskToAgent / the pane) writes nothing
			const before = await read('ticket.md');
			const [again] = await service.getAgents();
			await service.updateAgent({ ...again, status: 'busy' });
			assert.strictEqual(await read('ticket.md'), before);
		});
	});

	ensureNoDisposablesAreLeakedInTestSuite();
});
