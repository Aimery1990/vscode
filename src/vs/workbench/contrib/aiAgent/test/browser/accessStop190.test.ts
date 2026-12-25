/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { posix } from '../../../../../base/common/path.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAgentCredential, IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { IToolData, IToolResult, ToolDataSource } from '../../../chat/common/tools/languageModelToolsService.js';
import { effectiveAiAgentConfig, explainAiAgentError, IAiAgentConfig } from '../../common/aiAgentConfig.js';
import { CARD_FOLDERS_WHERE, CARD_PERMISSIONS_WHERE, CARD_REFUSAL_ADVICE, refusalResultFor } from '../../common/aiAgentAccessRefusal.js';
import { ICodingToolContext, IPathRefusal, IResolvedPath, resolveAllowedPath } from '../../common/codingTools.js';
import { GOAL_NOT_REACHED_TOOL, runAiAgentCard } from '../../browser/aiAgentCardRunner.js';
import { FakeLlmTransport, ScriptedReply } from './fakeLlmTransport.js';

/*
 * CI-190 (ANYAG-0841): an AI Agent card whose file calls are refused for access stops instead of wandering: the 3rd
 * refusal (or going on after being told to stop) ends the run as "goal not reached"; the first sentence says what is
 * missing and where to add it, the raw refusals are kept below. Secret-file refusals are not counted.
 */
suite('CI-190 AI Agent stops when access is refused', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const creds: IAgentCredential[] = [{ id: 'c-fake', name: 'Scripted', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1', createdAt: 0, cachedModels: ['fake-model'] }];
	const credentials = {
		getCredentials: async () => creds,
		getDefaultModel: () => ({ providerId: 'custom-openai', modelId: 'fake-model', credentialId: 'c-fake' }),
		getApiKey: async (id: string) => `key-of-${id}`
	} as unknown as IAgentCredentialService;
	const toolData = (id: string): IToolData => ({ id, displayName: id, modelDescription: `desc ${id}`, source: ToolDataSource.Internal, inputSchema: { type: 'object', properties: { path: {}, workspace_id: {} } } });
	const files = new Set(['/ws', '/ws/a.txt', '/ws/.env', '/elsewhere', '/elsewhere/data.csv']);
	const context: ICodingToolContext = { allowedFolders: ['/ws'], permissions: ['tickets.read', 'files.read'], who: 'this AI Agent', whereToAdd: CARD_FOLDERS_WHERE, whereToAddPermission: () => CARD_PERMISSIONS_WHERE, refusalAdvice: CARD_REFUSAL_ADVICE };

	async function run(replies: ScriptedReply[], config: IAiAgentConfig = {}, ticket?: { id: string; folder: string }) {
		const transport = new FakeLlmTransport(replies);
		const ran: string[] = [];
		const record = await runAiAgentCard({
			oneLoop: true,
			credentials,
			transport,
			tools: {
				getTool: id => toolData(id),
				invokeTool: async (inv): Promise<IToolResult> => { ran.push(inv.toolId); return { content: [{ kind: 'text', value: '{"success": true, "items": []}' }] }; }
			},
			coding: {
				context,
				run: async (toolId, args) => {
					ran.push(toolId);
					const g = await resolveAllowedPath(posix, context, args.path, async p => files.has(p) ? p : undefined);
					const refused = g as IPathRefusal;
					if (typeof refused.error === 'string') {
						return { text: refused.refusal ? refusalResultFor(context, refused.refusal, { allowed_folders: context.allowedFolders }) : JSON.stringify({ success: false, error: refused.error }), isError: true };
					}
					return { text: JSON.stringify({ success: true, path: (g as IResolvedPath).real, content: '1: hello' }), isError: false };
				}
			},
			resolveTicketFolder: async () => undefined
		}, {
			config: effectiveAiAgentConfig({}, { targetCredentialId: 'c-fake', targetModel: 'fake-model', agentTools: ['tickets.read', 'files.read'], agentFolders: [], ...config }),
			cardLabel: 'Reader',
			cardKey: `workflow:run#n#agent-${Math.random()}`,
			workspace: { folder: '/ws', code: 'SYN' },
			goal: 'Read /elsewhere/data.csv and summarize it.',
			instructions: '',
			contextCards: [],
			chainTicketIds: [],
			agentFramesOnChain: [],
			token: CancellationToken.None,
			...(ticket ? { ticket } : {})
		});
		return { record, transport, ran };
	}
	const read = (path: string) => ({ tools: [{ name: 'anyagent_read_file', args: { path } }] });
	const toolResults = (transport: FakeLlmTransport) => (transport.requests[transport.requests.length - 1].body.messages as { role: string; content: string }[]).filter(m => m.role === 'tool').map(m => m.content);

	test('CI-191: with no limits at all the refusals still end the run; a ticket card offers no Continue (fix the folder, then Run)', async () => {
		const replies: ScriptedReply[] = [read('/elsewhere/data.csv'), read('/elsewhere/data.csv'), read('/elsewhere/z.txt'), read('/elsewhere/x'), { text: 'never reached' }];
		const { record, transport } = await run(replies, { agentMaxSteps: 0, agentTimeLimitSec: 0, agentMaxTokens: 0 }, { id: 'SYN-0001', folder: '/ws/SYN-0001' });
		assert.strictEqual(transport.requests.length, 3);
		assert.strictEqual(record.goalNotReached, true);
		assert.strictEqual(record.progress, undefined);
	});

	test('the 3rd refused read ends the run: goal not reached, the sentence names the folder and where to add it', async () => {
		const replies: ScriptedReply[] = [read('/elsewhere/data.csv'), read('/elsewhere/data.csv'), read('/elsewhere/z.txt'), read('/elsewhere/x'), read('/elsewhere/y'), { text: 'never reached' }];
		const { record, transport } = await run(replies);
		assert.strictEqual(transport.requests.length, 3, 'stopped after the 3rd refusal, no 4th model call');
		assert.strictEqual(record.stopReason, 'error');
		assert.strictEqual(record.goalNotReached, true);
		const shown = explainAiAgentError(record.stopReason, record.error);
		assert.strictEqual(shown.sentence, 'The AI Agent may not use the folder "/elsewhere": add it under "Folders the agent may use" in the AI Agent settings, then run the card again.');
		assert.match(shown.original!, /Refused: "\/elsewhere\/data\.csv" is outside the folders this AI Agent may use \("\/ws"\)/);
		assert.ok(record.trace.some(t => t.kind === 'notice' && /Stopped: the agent was refused access in 3 steps/.test(t.text || '')));
		// the model was told what is missing, where to add it and to stop
		const first = JSON.parse(toolResults(transport)[0]);
		assert.strictEqual(first.refused, 'access');
		assert.strictEqual(first.missing_folder, '/elsewhere');
		assert.strictEqual(first.where_to_add, CARD_FOLDERS_WHERE);
		assert.match(first.what_to_do, /report_goal_not_reached/);
	});

	test('the agent obeys (reports after one refusal): the access sentence first, its reason kept below', async () => {
		const { record, transport } = await run([read('/elsewhere/data.csv'), { tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'I may not read /elsewhere.' } }] }]);
		assert.strictEqual(transport.requests.length, 2);
		assert.strictEqual(record.goalNotReached, true);
		const shown = explainAiAgentError(record.stopReason, record.error);
		assert.match(shown.sentence, /^The AI Agent may not use the folder "\/elsewhere": add it under "Folders the agent may use"/);
		assert.match(shown.original!, /^The agent said: I may not read \/elsewhere\.\nRefused: /);
	});

	test('working around it after being told to stop (other tools) ends the run too', async () => {
		const other = { tools: [{ name: 'anyagent_query_workspace_tree', args: {} }] };
		const { record, transport, ran } = await run([read('/elsewhere/data.csv'), other, other, other, other, { text: 'never' }]);
		assert.strictEqual(transport.requests.length, 4, '1 refusal + 3 calls after it');
		assert.strictEqual(ran.filter(r => r === 'anyagent_query_workspace_tree').length, 3);
		assert.strictEqual(record.goalNotReached, true);
		assert.match(record.error!, /^The AI Agent may not use the folder "\/elsewhere"/);
		assert.ok(record.trace.some(t => t.kind === 'notice' && /made 3 more tool calls after it was told to stop/.test(t.text || '')));
	});

	test('several refused calls in ONE step count once (the model had not read the refusal yet)', async () => {
		const three = { tools: [1, 2, 3].map(n => ({ name: 'anyagent_read_file', args: { path: `/elsewhere/${n}.txt` }, id: `c${n}` })) };
		const { record, transport } = await run([three, { tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'Outside my folders.' } }] }]);
		assert.strictEqual(transport.requests.length, 2, 'the model got to read the refusals and report');
		assert.match(record.error!, /^The AI Agent may not use the folder "\/elsewhere"/);
		assert.ok(!record.trace.some(t => t.kind === 'notice' && /^Stopped:/.test(t.text || '')));
	});

	test('a tool whose permission is not ticked: structured refusal naming the permission and the Tools grid', async () => {
		const { record, transport } = await run([{ tools: [{ name: 'anyagent_create_ticket', args: { title: 'x' } }] }, { tools: [{ name: GOAL_NOT_REACHED_TOOL, args: { reason: 'No create permission.' } }] }]);
		const r = JSON.parse(toolResults(transport)[0]);
		assert.strictEqual(r.missing_permission, 'tickets.create');
		assert.strictEqual(r.missing_permission_label, 'Create tickets');
		assert.strictEqual(r.where_to_add, CARD_PERMISSIONS_WHERE);
		assert.match(explainAiAgentError(record.stopReason, record.error).sentence, /^The AI Agent does not have the permission "Create tickets" \(tickets\.create\): tick it under "Tools the agent may use"/);
		// the step list still shows the plain reason
		assert.match(record.trace.find(t => t.kind === 'blocked')?.text || '', /^Not run: anyagent_create_ticket is not allowed/);
	});

	test('secret-file refusals are not counted (unchanged behaviour)', async () => {
		const { record, transport } = await run([read('/ws/.env'), read('/ws/.env'), read('/ws/.env'), read('/ws/a.txt'), { text: 'The file says hello.' }]);
		assert.strictEqual(transport.requests.length, 5);
		assert.strictEqual(record.stopReason, 'done', record.error);
		assert.match(toolResults(transport)[0], /holds secrets/);
		assert.doesNotMatch(toolResults(transport)[0], /"refused"/);
	});

	test('the agent never gets a tool to add folders or permissions', async () => {
		const { transport } = await run([{ text: 'ok' }]);
		const names = (transport.requests[0].body.tools as { function: { name: string } }[]).map(t => t.function.name);
		assert.ok(!names.some(n => /folder|permission|setting/i.test(n) && n !== 'anyagent_list_files'), names.join(', '));
	});
});
