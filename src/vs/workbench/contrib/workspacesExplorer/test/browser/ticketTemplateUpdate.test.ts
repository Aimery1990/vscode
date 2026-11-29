/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import {
	createTemplateSnapshot, findLiveTemplate, hashTemplateFields, normalizeTemplateFields, parseTicketValues, readRemovedValues, readTemplateSnapshot,
	TemplateStepDecision, writeTemplateSnapshot
} from '../../../customModules/common/templateSnapshot.js';
import { ticketChangeCoalescer } from '../../common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../browser/ticketChangeRecorder.js';
import { applyTemplateDecisionsToTicket, findTicketsUsingTemplate, ignoreTemplateChange } from '../../browser/ticketTemplateUpdate.js';

const OLD: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' },
	{ id: 'code', label: 'Check Code', type: 'python', pythonCode: 'OUTPUT = 1\n' }
];
const NEW: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea' },
	{ id: 'code', label: 'Check Code', type: 'python', pythonCode: 'OUTPUT = 2\n' }
];

function tpl(fields: ICustomField[]): ICustomModule {
	return { id: 'ci83-case', name: 'CI83 Case', color: '#06b6d4', fields };
}

const TICKET_MD = '# WS-0001\n\n## Overview\n\n- **Workspace ID**: WS-0000\n- **Ticket ID**: WS-0001\n- **Ticket Type**: ci83-case\n\n### Self Defined Data (If any)\n- **Self Defined Data Structure**: .agents/entity_type/ci83-case.yaml\n- **Self Defined Data Value**:\n  - **Notes**: my note\n  - **Amount**: 42\n  - **Check Code**: {"code":"OUTPUT = 1\\n","output":"1"}\n\n- **Status**: Todo\n- **Priority**: Medium\n';

suite('ticketTemplateUpdate (CI-83)', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ws = URI.from({ scheme: Schemas.inMemory, path: '/ws' });
	const ticket = URI.joinPath(ws, 'WS-0001');

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.inMemory, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'ticket.md'), VSBuffer.fromString(TICKET_MD));
		await writeTemplateSnapshot(fileService, ticket, createTemplateSnapshot(tpl(OLD), 'created'));
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('applying the decisions writes values, archive, snapshot and a work-log entry', async () => {
		const decisions = new Map<string, TemplateStepDecision>([['modified:notes', 'apply'], ['modified:code', 'apply'], ['deleted:amount', 'hide']]);
		const r = await applyTemplateDecisionsToTicket(fileService, ticket, tpl(NEW), decisions, 'User', new Date('2026-11-29T12:00:00Z'));
		assert.ok(r.ok, r.error);
		await flushTicketChangeRecorder();
		const md = (await fileService.readFile(URI.joinPath(ticket, '.agents', 'ticket.md'))).value.toString();
		const values = parseTicketValues(md);
		assert.deepStrictEqual(Object.keys(values), ['Remarks', 'Check Code']);
		assert.strictEqual(values['Remarks'], 'my note');
		assert.strictEqual(JSON.parse(values['Check Code']).code, 'OUTPUT = 2\n');
		assert.ok(md.includes('- **Status**: Todo'));
		const removed = await readRemovedValues(fileService, ticket);
		assert.deepStrictEqual(removed.map(e => [e.label, e.value, e.removedAt]), [['Amount', '42', '2026-11-29T12:00:00.000Z']]);
		const snap = await readTemplateSnapshot(fileService, ticket);
		assert.strictEqual(snap?.source, 'updated');
		assert.strictEqual(snap?.hash, hashTemplateFields(normalizeTemplateFields(tpl(NEW))));
		const logs = ((await fileService.resolve(URI.joinPath(ticket, '.agents', 'Worklogs'))).children || []).map(c => c.name);
		const texts = await Promise.all(logs.map(async n => (await fileService.readFile(URI.joinPath(ticket, '.agents', 'Worklogs', n))).value.toString()));
		assert.ok(texts.some(t => t.includes('Updated to the latest template "CI83 Case"') && t.includes('Hidden (data archived): "Amount"')), texts.join('\n----\n'));
	});

	test('ignore stores the live hash; tickets using the template are found', async () => {
		await ignoreTemplateChange(fileService, ticket, 'abc');
		assert.strictEqual((await readTemplateSnapshot(fileService, ticket))?.ignoredHash, 'abc');
		await fileService.createFolder(URI.joinPath(ws, 'Other', '.agents'));
		const found = await findTicketsUsingTemplate(fileService, [ws], 'CI83-CASE');
		assert.deepStrictEqual(found.map(t => t.ticketId), ['WS-0001']);
	});

	test('live template (CI-84): the workspace copy first, the global folder only without a copy', async () => {
		const globalDir = URI.from({ scheme: Schemas.inMemory, path: '/global/entity_type' });
		await fileService.writeFile(URI.joinPath(globalDir, 'ci83-case.yaml'), VSBuffer.fromString('id: ci83-case\nname: Global\nfields: []\n'));
		assert.strictEqual((await findLiveTemplate(fileService, globalDir, ticket, 'ci83-case'))?.name, 'Global');
		await fileService.writeFile(URI.joinPath(ws, '.agents', 'entity_type', 'ci83-case.yaml'), VSBuffer.fromString('id: ci83-case\nname: Local\nfields:\n  - id: a\n    label: A\n    type: text\n'));
		assert.strictEqual((await findLiveTemplate(fileService, globalDir, ticket, 'ci83-case'))?.name, 'Local');
		assert.strictEqual(await findLiveTemplate(fileService, globalDir, ticket, 'missing'), undefined);
	});
});
