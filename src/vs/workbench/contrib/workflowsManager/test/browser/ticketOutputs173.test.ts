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
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ICustomField, ICustomModule, IEntityPersistenceService, IOutputSpec } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-173: GET_OUTPUTS gave null for an output item with a name of its own ("document" of the card "Report") when the card
 * itself had no value in the ticket, although the run had saved the item. In a real run the last check of an AI Agent
 * believed it, and made a task to repair what was not broken.
 */

const ROOT = URI.file('/ws');
const TICKET = URI.joinPath(ROOT, 'T-1');

suite('CI-173 GET_OUTPUTS: an output item with a name of its own', () => {
	const disposables = new DisposableStore();
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let module: ICustomModule;

	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(URI.joinPath(ROOT, '.agents', 'ticket.md'), VSBuffer.fromString('# WS\n\n- **Ticket Type**: Workspace\n- **Status**: Todo\n'));
		module = { id: 'doc', name: 'Doc', color: '#06b6d4', fields: [] };
		const instantiation = { invokeFunction: () => { throw new Error('service not available in the test'); } } as unknown as IInstantiationService;
		const customModules = { getCustomModules: async () => [module], getGlobalEntityTypeDir: () => URI.file('/home/.anyagent/entity_type') } as unknown as ICustomModulesService;
		const explorer = { findWorkspaceRootUri: async () => ROOT, getWorkspaces: async () => [], getStatusInfoForTicket: async () => undefined } as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime({ getAllSnapshots: () => [], getSnapshot: () => undefined, saveSnapshot: async () => { } } as unknown as IEntityPersistenceService, customModules, fileService, instantiation, new NullLogService(), explorer, {} as ITerminalService);
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const text = (id: string, label: string, more: Partial<ICustomField> = {}): ICustomField => ({ id, label, type: 'textarea', ...more });
	const item = (label: string, fieldKey: string, sourceExpression?: string): IOutputSpec => ({ label, fieldKey, enabled: true, defaultFormat: 'text', ...(sourceExpression ? { isCustom: true, sourceExpression } : {}) });
	const SUCCESS = item('success', 'success', 'True');

	/** A ticket with these cards, output items and stored values. */
	async function ticket(cards: ICustomField[], items: IOutputSpec[], values: Record<string, string | object>): Promise<void> {
		module.fields = [{ id: 'title', label: 'Title', type: 'text' }, ...cards, { id: 'output', label: 'Output', type: 'output', outputSpecs: items }];
		const lines = Object.entries(values).map(([k, v]) => `  - **${k}**: ${typeof v === 'string' ? v : JSON.stringify(v)}`);
		await fileService.writeFile(URI.joinPath(TICKET, '.agents', 'ticket.md'), VSBuffer.fromString(['# T-1', '', '## Overview', '', '- **Ticket ID**: T-1', '- **Ticket Type**: doc', '- **Status**: Todo', '- **Priority**: Medium', '',
			'### Self Defined Data (If any)', '- **Self Defined Data Structure**: None', '- **Self Defined Data Value**:', ...lines, ''].join('\n')));
	}
	const outputs = async () => await runtime.getOutputs(ROOT, TICKET.toString()) as Record<string, unknown>;
	const output = (field: string) => runtime.getOutputs(ROOT, TICKET.toString(), field);

	/** The template of the real run: the text comes from an Inputs parameter, so the card itself has no value in the ticket. */
	const REPORT = [
		{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'content', defaultValue: '' }] } as ICustomField,
		text('report', 'Integration Test Report', { defaultContent: '{content}' })
	];

	test('after a real run: the whole ticket, one item and Python all have the text', async () => {
		await ticket(REPORT, [item('document', 'report'), SUCCESS], { Inputs: { content: 'All 21 interfaces passed.' } });
		const run = await runtime.runTicket({ workspaceUri: ROOT, ticketIdOrPath: TICKET.fsPath, runBy: 'User' });
		assert.ok(run.success, run.error);
		const stored = (await fileService.readFile(URI.joinPath(TICKET, '.agents', 'ticket.md'))).value.toString();
		assert.match(stored, /\*\*Output\*\*: .*"document":"All 21 interfaces passed\."/);
		assert.doesNotMatch(stored, /\*\*Integration Test Report\*\*: \S/, 'the card has no value of its own');
		const all = { document: 'All 21 interfaces passed.', 'Integration Test Report': 'All 21 interfaces passed.', report: 'All 21 interfaces passed.', success: true };
		assert.deepStrictEqual(await outputs(), all);
		assert.strictEqual(Object.keys(await outputs())[0], 'document', 'its own name comes first');
		assert.deepStrictEqual(await runtime.getOutputsForPython(ROOT, TICKET.fsPath), all);
		for (const name of ['document', 'Document', 'report', 'Integration Test Report', 'integration_test_report']) {
			assert.strictEqual(await output(name), all.document, name);
			assert.strictEqual(await runtime.getOutputsForPython(ROOT, TICKET.fsPath, name), all.document, name);
		}
		const read = await runtime.getTicket(ROOT, TICKET.fsPath);
		assert.strictEqual((read.outputs as Record<string, unknown>).document, all.document, 'GET_TICKET');
	});

	test('a value the card has in the ticket is newer than the saved one', async () => {
		await ticket(REPORT, [item('document', 'report'), SUCCESS], { 'Integration Test Report': 'changed by hand', Output: { document: 'of the run', success: true } });
		assert.deepStrictEqual(await outputs(), { document: 'changed by hand', 'Integration Test Report': 'changed by hand', report: 'changed by hand', success: true });
	});

	test('nothing there stays nothing: no value of another card or another item takes its place', async () => {
		const cards = [text('document_notes', 'Document'), text('report', 'Report'), text('notes', 'Notes')];
		const none = { document: null, Report: null, report: null };
		await ticket(cards, [item('document', 'report')], { Document: 'other card', Notes: 'other card' });
		assert.deepStrictEqual(await outputs(), none, 'never run');
		assert.strictEqual(await output('document'), null);
		assert.strictEqual(await runtime.getOutputsForPython(ROOT, TICKET.fsPath, 'document'), null);
		await ticket(cards, [item('document', 'report')], { Document: 'other card', Notes: 'other card', Output: { document: '' } });
		assert.deepStrictEqual(await outputs(), none, 'run with an empty card');
		await ticket(cards, [item('document', 'report'), item('Report', 'notes')], { Output: { document: '', Report: 'the notes' } });
		assert.deepStrictEqual(await outputs(), { document: null, Report: 'the notes', report: null, Notes: 'the notes', notes: 'the notes' }, 'another item is called like the card');
		await ticket(cards, [item('document', 'report'), item('Report', 'notes')], { Output: { Report: 'the notes' } });
		assert.strictEqual((await outputs()).document, null, 'the item is newer than the run');
	});

	test('several items, also two of one card', async () => {
		await ticket([text('report', 'Report'), text('notes', 'Notes')], [item('document', 'report'), item('summary', 'notes'), item('copy', 'report')],
			{ Output: { document: 'the text', summary: 'the notes', copy: 'the text' } });
		assert.deepStrictEqual(await outputs(), { document: 'the text', summary: 'the notes', copy: 'the text', Report: 'the text', report: 'the text', Notes: 'the notes', notes: 'the notes' });
	});

	test('an item that is called like another card has the value of its own card', async () => {
		for (const cards of [[text('report', 'Report'), text('notes', 'Notes')], [text('notes', 'Notes'), text('report', 'Report')]]) {
			await ticket(cards, [item('Notes', 'report')], { Report: 'the text', Notes: 'other card' });
			assert.deepStrictEqual(await outputs(), { Notes: 'the text', Report: 'the text', report: 'the text' });
			assert.strictEqual(await output('Notes'), 'the text');
			await ticket(cards, [item('Notes', 'report')], { Notes: 'other card' });
			assert.deepStrictEqual(await outputs(), { Notes: null, Report: null, report: null });
			// each called like the other
			await ticket(cards, [item('Notes', 'report'), item('Report', 'notes')], { Report: 'the text', Notes: 'the notes' });
			assert.deepStrictEqual(await outputs(), { Notes: 'the text', Report: 'the notes', report: 'the text', notes: 'the notes' });
		}
	});

	test('an item with an expression has what the run saved; the value of a card only when the expression is that card', async () => {
		const cards = [text('notes', 'Notes'), text('report', 'Report')];
		await ticket(cards, [item('Notes', 'Notes', '{report}')], { Notes: 'other card', Output: { Notes: 'the text' } });
		assert.strictEqual((await outputs()).Notes, 'the text');
		await ticket(cards, [item('Notes', 'Notes', '{report}')], { Notes: 'other card' });
		assert.strictEqual((await outputs()).Notes, null, 'never run');
		await ticket(cards, [item('Notes', 'Notes', 'By {report}')], { Notes: 'other card', Output: { Notes: 'By the text' } });
		assert.strictEqual((await outputs()).Notes, 'By the text');
		for (const own of ['{notes}', '{{Notes}}', '@notes', 'notes']) {
			await ticket(cards, [item('Notes', 'Notes', own)], { Notes: 'changed by hand', Output: { Notes: 'of the run' } });
			assert.strictEqual((await outputs()).Notes, 'changed by hand', own);
		}
		await ticket([text('success_text', 'Success')], [SUCCESS], { Success: 'other card', Output: { success: true } });
		assert.strictEqual((await outputs()).success, true);
	});

	test('an item that got its name after the run, and a card that was renamed', async () => {
		await ticket([text('report', 'Report')], [item('document', 'report')], { Output: { Report: 'saved under the old name' } });
		assert.strictEqual((await outputs()).document, 'saved under the old name');
		const renamed: ICustomField & { previousLabels: string[] } = { ...text('report', 'Report'), previousLabels: ['Notes'] };
		await ticket([renamed, text('notes_2', 'Notes')], [item('document', 'report')], { Notes: 'other card' });
		assert.strictEqual((await outputs()).document, null, 'a new card has the old title now');
		await ticket([renamed], [item('document', 'report')], { Notes: 'stored under the old title' });
		assert.strictEqual((await outputs()).document, 'stored under the old title');
		await ticket([renamed], [item('document', 'Notes')], { Report: 'the text' });
		assert.deepStrictEqual(await outputs(), { document: 'the text', Report: 'the text', Notes: 'the text' }, 'the item names the card by its old title');
	});
});
