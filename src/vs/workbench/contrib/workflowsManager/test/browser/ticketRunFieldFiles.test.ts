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
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ICustomField, ICustomModule, IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved, sha256Hex } from '../../../workspacesExplorer/browser/ticketFieldFiles.js';
import { parseTicketFieldReference } from '../../../workspacesExplorer/common/ticketFieldStore.js';
import { readTicketMdForFields, TICKET_MD_TREE_FIELDS } from '../../../workspacesExplorer/common/ticketMdRead.js';
import { readTicketStatus } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-106: a ticket run keeps a textarea value that lives in `.agents/fields/<key>.txt` (multi-line Markdown with
 * `##` / `###` headings) externalized. Before, the run wrote the value inline (raw lines in ticket.md: the Status was
 * lost for the tree), removed the field file and filled a new `Output` value with the textarea's text.
 */

const ROOT = URI.file('/ws');
const TICKET = URI.joinPath(ROOT, 'T-1');
const AGENTS = URI.joinPath(TICKET, '.agents');
const TICKET_MD = URI.joinPath(AGENTS, 'ticket.md');
const LABEL = 'Technical Context & Implementation Notes';
const FIELD_FILE = URI.joinPath(AGENTS, 'fields', 'technical_notes.txt');

/** Multi-line Markdown like the CI-48 notes: headings, a `- **Key**:` line, a rule and CJK text. */
function notes(sections: number): string {
	const parts = ['## CI-48 组件变量在 ticket 与工作流节点中统一（只增不改）', '', '1. 不一致：同一个组件在 ticket 里和在工作流节点里给出的变量不同。', '2. 改动：只补缺的那一侧。'];
	for (let i = 0; i < sections; i++) {
		parts.push('', `### 组件 ${i}`, '', `**Inputs（parameters ${i}）**`, '`{输入名}` any：每个输入一个变量', '- **Status**: Blocked', '---', '`TICKET_CONTEXT["标题"]` object：本组件的 {输入名: 值}');
	}
	return parts.join('\n');
}

async function ticketMdWith(value: string): Promise<string> {
	const ref = `@file(.agents/fields/technical_notes.txt) sha256:${await sha256Hex(value)} chars:${value.length}`;
	return [
		'# T-1', '', '## Overview', '', '- **Workspace ID**: WS-0000', '- **Ticket ID**: T-1', '- **Ticket Type**: task', '',
		'### Profile Data', '- **Created By**: User', '- **Created At**: 2026-11-27 13:14', '',
		'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:',
		`  - **${LABEL}**: ${ref}`, '',
		'- **Current AI Agent**: None', '- **Status**: In Progress', '- **Priority**: High', '- **Labels**: Dev', '',
		'### Link', '- **Link To**: None', '- **Linked By**: None', ''
	].join('\n');
}

suite('CI-106 a ticket run keeps @file field values externalized', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let module: ICustomModule;

	setup(async () => {
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		module = {
			id: 'task', name: 'Task', color: '#a78bfa',
			statuses: [{ id: 'in_progress', label: 'In Progress', category: 'In Progress' }, { id: 'done', label: 'Done', category: 'Done' }],
			fields: [{ id: 'technical_notes', label: LABEL, type: 'textarea' } as ICustomField]
		} as ICustomModule;
		const accessor: ServicesAccessor = { get: () => { throw new Error('service not available in the test'); } };
		const instantiation = { invokeFunction: <R>(fn: (a: ServicesAccessor) => R): R => fn(accessor) } as unknown as IInstantiationService;
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined, saveSnapshot: async () => { } } as unknown as IEntityPersistenceService;
		const customModules = {
			getCustomModules: async () => [module],
			getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type')
		} as unknown as ICustomModulesService;
		const explorer = {
			findWorkspaceRootUri: async () => ROOT,
			getWorkspaces: async () => [],
			getStatusInfoForTicket: async () => undefined
		} as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
	});
	teardown(() => {
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	const raw = async (uri: URI) => (await fileService.readFile(uri)).value.toString();

	async function runWith(value: string): Promise<string> {
		await fileService.writeFile(FIELD_FILE, VSBuffer.fromString(value));
		await fileService.writeFile(TICKET_MD, VSBuffer.fromString(await ticketMdWith(value)));
		const res = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'AI Agent' });
		await flushTicketChangeRecorder();
		assert.strictEqual(res.success, true, res.error);
		return raw(TICKET_MD);
	}

	async function assertKeptExternalized(value: string, after: string): Promise<void> {
		// the reference stays, the field file is unchanged
		const line = after.split('\n').find(l => l.startsWith(`  - **${LABEL}**:`));
		assert.ok(line, after);
		const ref = parseTicketFieldReference(line!.slice(line!.indexOf(':') + 1));
		assert.ok(ref, `still a reference: ${line}`);
		assert.strictEqual(ref!.path, '.agents/fields/technical_notes.txt');
		assert.strictEqual(ref!.sha256, await sha256Hex(value));
		assert.strictEqual(await raw(FIELD_FILE), value);
		// no line of the value in ticket.md; the structure is intact
		assert.ok(!after.includes('### 组件'), 'no raw value lines in ticket.md');
		assert.ok(!after.includes('1. 不一致'), 'no raw value lines in ticket.md');
		assert.strictEqual(readTicketStatus(after), 'Done');
		// what the Workspaces tree reads for the status chip
		const read = await readTicketMdForFields(fileService, TICKET_MD, TICKET_MD_TREE_FIELDS);
		assert.strictEqual(readTicketStatus(read.text), 'Done');
		// the template has no Output component: no Output value
		assert.ok(!/\*\*Output\*\*/.test(after), `no Output value: ${after}`);
		// a resolved read keeps the structure too (the value on one line)
		assert.strictEqual(readTicketStatus(await readTicketFileResolved(fileService, TICKET_MD)), 'Done');
	}

	test('a long multi-line Markdown value (headings, key lines, rules) stays in its field file', async () => {
		const value = notes(30);
		assert.ok(new TextEncoder().encode(value).length > 4000);
		const after = await runWith(value);
		await assertKeptExternalized(value, after);
	});

	test('a short multi-line value stays in its field file as well (never raw lines in ticket.md)', async () => {
		const value = notes(1);
		assert.ok(new TextEncoder().encode(value).length < 3072);
		const after = await runWith(value);
		await assertKeptExternalized(value, after);
	});

	test('the run sees the full value of the textarea', async () => {
		const value = notes(3);
		await fileService.writeFile(FIELD_FILE, VSBuffer.fromString(value));
		await fileService.writeFile(TICKET_MD, VSBuffer.fromString(await ticketMdWith(value)));
		const t = await runtime.getTicket(ROOT, TICKET.fsPath);
		assert.strictEqual(t.success, true);
		assert.strictEqual(t.customMetadata?.[LABEL], value);
	});

	test('a template with an Output component still gets its Output value', async () => {
		module = { ...module, fields: [...(module.fields ?? []), { id: 'output', label: 'Output', type: 'output', outputSpecs: [{ label: 'summary', fieldKey: 'summary', sourceExpression: 'all done', enabled: true }] } as ICustomField] };
		const value = notes(2);
		const after = await runWith(value);
		assert.ok(/^ {2}- \*\*Output\*\*: /m.test(after), after);
		assert.ok(!after.includes('### 组件'), 'no raw value lines in ticket.md');
		assert.strictEqual(await raw(FIELD_FILE), value);
		assert.strictEqual(readTicketStatus(after), 'Done');
	});
});
