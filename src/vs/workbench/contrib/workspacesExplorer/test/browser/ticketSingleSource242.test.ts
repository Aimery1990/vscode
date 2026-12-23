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
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { DEFAULT_TICKET_STATUS_INFO } from '../../common/templateStatuses.js';
import { parseTicketChangeRecords, ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { parseTicketMdValues } from '../../common/ticketCustomValues.js';
import { LONG_TEXT_MIN_BYTES } from '../../common/ticketFieldStore.js';
import { readRelationIds } from '../../common/ticketRelations.js';
import { flushTicketChangeRecorder, readTicketFieldVersion, writeTicketFile } from '../../browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../browser/ticketFieldFiles.js';
import { repairTicketCardValueKeys } from '../../browser/ticketCardValueKeys.js';
import { TicketDataEngine } from '../../browser/tools/ticketDataEngine.js';

function freestyleTicketMd(values: string[]): string {
	return [
		'# WS-0001', '', '## Overview', '', '- **Workspace ID**: WS-0000', '- **Ticket ID**: WS-0001', '- **Ticket Path**: WS-0001', '- **Ticket Type**: freestyle', '',
		'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
		'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', ...values, '',
		'- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '',
		'### Link', '- **Link To**: None', '- **Linked By**: None', ''
	].join('\n');
}

function schema(cards: { id: string; label: string; previousLabels?: string[] }[]): ICustomModule {
	return {
		id: 'freestyle', name: 'Freestyle', icon: 'x', color: '#000', description: '', prompt: '',
		fields: [{ id: 'title', label: 'Title', type: 'text', required: true }, ...cards.map(c => ({ ...c, type: 'ai_agent' }))]
	} as unknown as ICustomModule;
}

suite('CI-242 one source per value (ticket files)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ticket = URI.file('/ws/WS-0001');
	const agents = URI.joinPath(ticket, '.agents');
	const ticketUri = URI.joinPath(agents, 'ticket.md');
	const raw = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
	const names = async (dir: URI) => await fileService.exists(dir) ? ((await fileService.resolve(dir)).children || []).map(c => c.name).sort() : [];

	setup(() => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	// ---- item 1

	test('1: renaming a Freestyle card moves its value (setting and long result) to the new title and remembers the old one', async () => {
		const LONG = '{"agentGoal":"' + 'g'.repeat(LONG_TEXT_MIN_BYTES + 50) + '"}';
		await writeFreestyleSchema(fileService, ticket, schema([{ id: 'ai_agent', label: 'Agent Old' }, { id: 'ai_agent_2', label: 'Reader Old' }]));
		await writeTicketFile(fileService, ticketUri, freestyleTicketMd([`  - **Agent Old**: ${LONG}`, '  - **Reader Old**: {"agentUseWorkspaceFolder":false}']), 'User');
		const fileBefore = await names(URI.joinPath(agents, 'fields'));
		await writeFreestyleSchema(fileService, ticket, schema([{ id: 'ai_agent', label: 'Agent New' }, { id: 'ai_agent_2', label: 'AI Agent 实现阅读器组件（第二阶段）' }]));
		await flushTicketChangeRecorder();
		const values = parseTicketMdValues(await readTicketFileResolved(fileService, ticketUri, { form: 'exact' })).custom;
		assert.deepStrictEqual(Object.keys(values), ['Agent New', 'AI Agent 实现阅读器组件（第二阶段）']);
		assert.strictEqual(values['Agent New'], LONG);
		assert.strictEqual(values['AI Agent 实现阅读器组件（第二阶段）'], '{"agentUseWorkspaceFolder":false}', 'the setting changed before the rename is not left behind');
		assert.deepStrictEqual(await names(URI.joinPath(agents, 'fields')), fileBefore, 'the long value keeps its field file');
		const stored = await readFreestyleSchema(fileService, ticket);
		assert.deepStrictEqual((stored!.fields ?? []).map(f => (f as { previousLabels?: string[] }).previousLabels), [undefined, ['Agent Old'], ['Reader Old']]);
	});

	test('1: a ticket renamed elsewhere is repaired on read (the page): merged with a value under the new title, recorded', async () => {
		await writeTicketFile(fileService, ticketUri, freestyleTicketMd(['  - **Reader Old**: {"agentUseWorkspaceFolder":false}', '  - **Reader New**: {"agentGoal":"g"}', '  - **Notes**: n']), 'User');
		const cards = [{ id: 'ai_agent_2', label: 'Reader New', previousLabels: ['Reader Old'] }, { id: 'notes', label: 'Notes' }];
		const moves = await repairTicketCardValueKeys(fileService, ticketUri, cards, 'System');
		assert.deepStrictEqual(moves, [{ from: 'Reader Old', to: 'Reader New', cardId: 'ai_agent_2' }]);
		const values = parseTicketMdValues(await raw(ticketUri)).custom;
		assert.deepStrictEqual(Object.keys(values), ['Reader New', 'Notes']);
		assert.deepStrictEqual(JSON.parse(values['Reader New']), { agentUseWorkspaceFolder: false, agentGoal: 'g' });
		assert.deepStrictEqual(await repairTicketCardValueKeys(fileService, ticketUri, cards, 'System'), [], 'nothing left to move: not written again');
	});

	// ---- item 2

	test('2: two cards whose titles give the same key: each one\'s versions are in the folder of its own value file', async () => {
		const A1 = 'a'.repeat(LONG_TEXT_MIN_BYTES + 10), B1 = 'b'.repeat(LONG_TEXT_MIN_BYTES + 10), B2 = 'c'.repeat(LONG_TEXT_MIN_BYTES + 10);
		// both CJK titles are `ai_agent` once the CJK characters are removed: the second card's file is `ai_agent_2`
		await writeTicketFile(fileService, ticketUri, freestyleTicketMd([`  - **AI Agent 开发阅读器组件**: ${A1}`]), 'User');
		await writeTicketFile(fileService, ticketUri, freestyleTicketMd([`  - **AI Agent 开发阅读器组件**: ${A1}`, `  - **AI Agent 实现阅读器组件（第二阶段）**: ${B1}`]), 'AI Agent');
		ticketChangeCoalescer.clear();
		await writeTicketFile(fileService, ticketUri, (await readTicketFileResolved(fileService, ticketUri)).replace(B1, B2), 'Workflow');
		await flushTicketChangeRecorder();
		const text = await raw(ticketUri);
		assert.ok(text.includes('**AI Agent 实现阅读器组件（第二阶段）**: @file(.agents/fields/ai_agent_2.txt)'));
		const records = [];
		for (const n of await names(URI.joinPath(agents, 'Worklogs'))) {
			records.push(...parseTicketChangeRecords(await raw(URI.joinPath(agents, 'Worklogs', n))));
		}
		const second = records.filter(r => r.field === 'custom:AI Agent 实现阅读器组件（第二阶段）');
		assert.ok(second.length >= 2);
		for (const r of second) {
			for (const p of [r.oldPath, r.newPath].filter((x): x is string => !!x)) {
				assert.ok(p.startsWith('.agents/fields/ai_agent_2.versions/'), `${p} is in the folder of the card's value file`);
			}
		}
		assert.strictEqual(await readTicketFieldVersion(fileService, ticket, second[second.length - 1].newPath!), B2);
		const firstCard = records.filter(r => r.field === 'custom:AI Agent 开发阅读器组件');
		assert.ok(firstCard.every(r => !r.newPath || r.newPath.startsWith('.agents/fields/ai_agent.versions/')));
		// the first card's history holds only its own text
		for (const n of await names(URI.joinPath(agents, 'fields', 'ai_agent.versions'))) {
			assert.strictEqual(await readTicketFieldVersion(fileService, ticket, `.agents/fields/ai_agent.versions/${n}`), A1);
		}
	});
});

function relTicketMd(id: string, rel: { linkTo?: string; linkedBy?: string } = {}): string {
	return [
		`# ${id}`, '', '## Overview', '', '- **Workspace ID**: REL-0000', `- **Ticket ID**: ${id}`, '- **Ticket Type**: task', '',
		'### Profile Data', '- **Created By**: User', '- **Last Updated At**: 2026-12-01 09:00', '- **Last Updated By**: User', '',
		'- **Current AI Agent**: None', '- **Status**: Todo', '- **Priority**: Medium', '',
		'### Link', `- **Link To**: ${rel.linkTo ?? 'None'}`, `- **Linked By**: ${rel.linkedBy ?? 'None'}`, ''
	].join('\n');
}

suite('CI-242 Link To / Linked By: one source, both sides together', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let engine: TicketDataEngine;
	const ws = URI.file('/ws');
	const at = (id: string) => URI.joinPath(ws, id);
	const md = (folder: URI) => URI.joinPath(folder, '.agents', 'ticket.md');
	const read = async (id: string) => (await fileService.readFile(md(at(id)))).value.toString();
	const write = (folder: URI, text: string) => fileService.writeFile(md(folder), VSBuffer.fromString(text));

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await write(ws, '# WS\n\n## Overview\n\n- **Workspace ID**: REL-0000\n- **Ticket ID**: REL-0000\n- **Ticket Type**: workspace\n- **Status**: Todo\n');
		// REL-0001 links to REL-0002, whose Linked By misses it (edited outside the app); REL-0003 lists REL-0004 in its
		// Linked By although REL-0004 links nowhere (stale)
		await write(at('REL-0001'), relTicketMd('REL-0001', { linkTo: 'REL-0002' }));
		await write(at('REL-0002'), relTicketMd('REL-0002'));
		await write(at('REL-0003'), relTicketMd('REL-0003', { linkedBy: 'REL-0004' }));
		await write(at('REL-0004'), relTicketMd('REL-0004'));
		const wsService = {
			getWorkspaces: async () => [{ name: 'Rel', code: 'REL', uri: ws, isCurrent: true }],
			resolveEntityCode: async () => 'REL',
			scanWorkspaceChildren: async () => [],
			getStatusInfoForTicket: async () => DEFAULT_TICKET_STATUS_INFO,
			getWorkspaceLabels: async () => [],
			refreshCaches: () => { }
		} as unknown as IWorkspacesExplorerService;
		engine = new TicketDataEngine(fileService, wsService, {} as IInstantiationService, { userHome: () => URI.file('/home/u') } as unknown as IPathService, { get: () => undefined } as unknown as IStorageService);
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('5: a writer other than the relation logic cannot change Link To / Linked By (a stale page save keeps the file\'s)', async () => {
		await writeTicketFile(fileService, md(at('REL-0002')), relTicketMd('REL-0002', { linkedBy: 'REL-0001' }), 'User', { relations: true });
		// a page holding the old text saves another change: Linked By stays REL-0001, the other change is written
		const stale = relTicketMd('REL-0002', { linkTo: 'REL-0004', linkedBy: 'None' }).replace('- **Priority**: Medium', '- **Priority**: High');
		await writeTicketFile(fileService, md(at('REL-0002')), stale, 'User');
		await flushTicketChangeRecorder();
		const text = await read('REL-0002');
		assert.deepStrictEqual(readRelationIds(text, 'Linked By'), ['REL-0001']);
		assert.deepStrictEqual(readRelationIds(text, 'Link To'), []);
		assert.ok(text.includes('- **Priority**: High'));
		// a new ticket.md is written as given (creation)
		await writeTicketFile(fileService, md(at('REL-0009')), relTicketMd('REL-0009', { linkTo: 'REL-0001' }), 'User');
		assert.deepStrictEqual(readRelationIds(await read('REL-0009'), 'Link To'), ['REL-0001']);
	});

	test('5: reading a ticket repairs both sides (Link To is the source): missing back link added, stale Linked By removed', async () => {
		const fixes1 = await engine.relationOps.repairLinkPairs(at('REL-0001'));
		assert.deepStrictEqual(fixes1, [{ ticket_id: 'REL-0002', field: 'Linked By', added: ['REL-0001'], removed: [] }]);
		assert.deepStrictEqual(readRelationIds(await read('REL-0002'), 'Linked By'), ['REL-0001']);
		const fixes3 = await engine.relationOps.repairLinkPairs(at('REL-0003'));
		assert.deepStrictEqual(fixes3, [{ ticket_id: 'REL-0003', field: 'Linked By', added: [], removed: ['REL-0004'] }]);
		assert.deepStrictEqual(readRelationIds(await read('REL-0003'), 'Linked By'), []);
		assert.deepStrictEqual(await engine.relationOps.repairLinkPairs(at('REL-0001')), [], 'consistent: nothing written');
		assert.deepStrictEqual(await engine.relationOps.repairLinkPairs(at('REL-0002')), []);
	});

	test('5: the AI ticket read repairs first and reports the repaired Linked By', async () => {
		const got = await engine.getTicketData('REL-0000', 'REL-0002') as { links?: { linked_by?: string } };
		// reading REL-0002 itself does not know REL-0001 links to it (no scan): it is repaired when REL-0001 is read
		assert.strictEqual(got.links?.linked_by, 'None');
		await engine.getTicketData('REL-0000', 'REL-0001');
		const again = await engine.getTicketData('REL-0000', 'REL-0002') as { links?: { linked_by?: string } };
		assert.strictEqual(again.links?.linked_by, 'REL-0001');
	});
});
