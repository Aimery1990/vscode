/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ILanguageModelToolsService, IToolInvocation } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { EditComponentsTool } from '../../../workspacesExplorer/browser/tools/componentEditTool.js';
import { TicketDataEngine } from '../../../workspacesExplorer/browser/tools/ticketDataEngine.js';

/*
 * CI-209 (ANYAG-0894): anyagent_edit_components no longer offers context_cards; an AI that still sends it gets the cards
 * as {card title} references in the goal (and is told so); an old list saved on the card is moved into the goal too.
 */
suite('CI-209 anyagent_edit_components: context_cards become {card title} in the goal', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const folder = URI.file('/ws/TST-0001');
	function setup(s: DisposableStore, ticketType: string, values: Record<string, unknown>, template?: ICustomModule) {
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const updates: Record<string, unknown>[] = [];
		const engine = {
			findWorkspaceUri: async () => URI.file('/ws'),
			resolveTicketPaths: async () => ({ folderUri: folder, ticketId: 'TST-0001', workspaceId: 'TST', ticketType }),
			getTicketData: async (_w: string, _t: string, path: string) => values[path.replace('/Custom/', '')],
			updateTicket: async (o: { updates: Record<string, unknown> }) => { updates.push(o.updates); }
		} as unknown as TicketDataEngine;
		const modules = { getCustomModules: async () => template ? [template] : [] } as unknown as ICustomModulesService;
		const tool = new EditComponentsTool(engine, files, modules, {} as ILanguageModelToolsService);
		return { files, tool, updates };
	}
	const call = (tool: EditComponentsTool, operations: unknown[]) => tool.invoke({ parameters: { ticket_id: 'TST-0001', operations } } as unknown as IToolInvocation, async () => 0, { report: () => { } }, CancellationToken.None);
	const json = (r: { content: { kind: string; value?: unknown }[] }) => JSON.parse(String(r.content[0].value));

	test('Freestyle: context_cards sent by an AI are written into the goal, the old list moves into the goal and is dropped', async () => {
		const s = store.add(new DisposableStore());
		const { files, tool } = setup(s, 'freestyle', {});
		const fields: ICustomField[] = [
			{ id: 'title', label: 'Title', type: 'text' },
			{ id: 'build_log', label: 'Build log', type: 'shell' },
			{ id: 'reader', label: 'AI Agent 开发阅读器组件', type: 'textarea' },
			{ id: 'agent', label: 'Agent', type: 'ai_agent', agentGoal: 'Review.', agentContextCards: ['Build log'] }
		];
		await writeFreestyleSchema(files, folder, { id: 'freestyle', name: 'Freestyle', fields } as ICustomModule);
		const r = await call(tool, [{ action: 'update', card: 'Agent', settings: { context_cards: ['AI Agent 开发阅读器组件'] } }]);
		const out = json(r);
		assert.strictEqual(out.success, true, JSON.stringify(out));
		assert.match(out.notes[0], /'context_cards' is not a setting any more; the cards were written into the goal as \{AI Agent 开发阅读器组件\}/);
		const agent = (await readFreestyleSchema(files, folder))!.fields!.find(f => f.id === 'agent')!;
		assert.strictEqual(agent.agentGoal, 'Review.\n\n{Build log}\n\n{AI Agent 开发阅读器组件}');
		assert.ok(!(Object.keys(agent).includes('agentContextCards')));
		assert.strictEqual(out.ai_agent_settings.Agent.agentGoal, agent.agentGoal);
	});

	test('a ticket of a template: the ticket\'s old list goes into its goal, the list is dropped (the template\'s kept out by [])', async () => {
		const s = store.add(new DisposableStore());
		const template = { id: 'tpl', name: 'Tpl', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'log', label: 'Log', type: 'shell' }, { id: 'agent', label: 'Agent', type: 'ai_agent', agentGoal: 'T', agentContextCards: ['Log'] }] } as ICustomModule;
		const { tool, updates } = setup(s, 'tpl', { Agent: JSON.stringify({ agentGoal: 'Mine', agentContextCards: ['Log', 'Notes'] }) }, template);
		const r = await call(tool, [{ action: 'update', card: 'Agent', settings: { thinking: 'low' } }]);
		assert.strictEqual(json(r).success, true, JSON.stringify(json(r)));
		const value = updates[0]['/Custom/Agent'] as Record<string, unknown>;
		assert.strictEqual(value.agentGoal, 'Mine\n\n{Log}\n{Notes}');
		assert.deepStrictEqual(value.agentContextCards, []);
		assert.strictEqual(value.agentEffort, 'low');
	});

	test('CI-273: both cards take quick / standard / deep as well as low / medium / high; low / medium / high is stored', async () => {
		const s = store.add(new DisposableStore());
		const { files, tool } = setup(s, 'freestyle', {});
		await writeFreestyleSchema(files, folder, { id: 'freestyle', name: 'Freestyle', fields: [{ id: 'title', label: 'Title', type: 'text' }, { id: 'agent', label: 'Agent', type: 'ai_agent', agentGoal: 'G' }, { id: 'ask', label: 'Ask', type: 'prompt' }] } as ICustomModule);
		for (const [sent, stored] of [['quick', 'low'], ['Standard', 'medium'], ['deep', 'high'], ['low', 'low'], ['medium', 'medium'], ['high', 'high'], ['default', 'default']]) {
			for (const name of ['thinking', 'thinking_strength']) {
				const out = json(await call(tool, [{ action: 'update', card: 'Agent', settings: { [name]: sent } }, { action: 'update', card: 'Ask', settings: { [name]: sent } }]));
				assert.strictEqual(out.success, true, `${name} ${sent}: ${JSON.stringify(out)}`);
				const fields = (await readFreestyleSchema(files, folder))!.fields!;
				assert.deepStrictEqual([fields.find(f => f.id === 'agent')!.agentEffort, fields.find(f => f.id === 'ask')!.promptThinking], [stored, stored], `${name} ${sent}`);
			}
		}
		const bad = json(await call(tool, [{ action: 'update', card: 'Ask', settings: { thinking: 'ultra' } }]));
		assert.notStrictEqual(bad.success, true);
	});
});
