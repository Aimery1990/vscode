/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ICustomField, IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketCreateOptions, ITicketCreateResult, TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-159: a workflow's Create Tickets card fills the new ticket's Inputs from the card's params (as before) and, for the
 * Inputs the new ticket's template declares that the params do not give, from the run's own variables of the same names.
 */
suite('CI-159 Create Tickets fills the new ticket\'s Inputs from the run', () => {
	const disposables = new DisposableStore();
	const WS = URI.file('/tmp/ws-ci159');
	let runtime: TicketWorkflowRuntime;
	let created: ITicketCreateOptions[];

	setup(() => {
		const fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined } as unknown as IEntityPersistenceService;
		const spec = {
			id: 'vmodel-spec', name: 'V-Model Spec Document', fields: [
				{ id: 'title', label: 'Title', type: 'text' },
				{ id: 'inputs', label: 'Inputs', type: 'parameters', parameters: [{ id: 'p1', name: 'project_name' }, { id: 'p2', name: 'technology_stack' }, { id: 'p3', name: 'spec_type' }, { id: 'p4', name: 'title' }, { id: 'p5', name: 'search_city', defaultValue: 'Boston' }] },
				{ id: 'description', label: 'Specification Content', type: 'textarea' }
			]
		};
		const customModules = { getCustomModules: async () => [spec] } as unknown as ICustomModulesService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, {} as IInstantiationService, new NullLogService(), {} as IWorkspacesExplorerService, {} as ITerminalService);
		created = [];
		runtime.createTicket = async (options: ITicketCreateOptions): Promise<ITicketCreateResult> => {
			created.push(options);
			return { success: true, ticketId: 'CT-0001', ticketName: 'CT-0001', ticketType: options.ticketType, entityUri: '', targetFolder: '', fields: {} };
		};
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	const card = (params: Record<string, string>): ICustomField => ({ id: 'mk', label: 'Create SRS Ticket', type: 'create_tickets', wfTicketType: 'vmodel-spec', wfTicketTitle: 'SRS for {project_name}', wfTicketPath: '.', wfTicketParams: params });

	test('declared Inputs without a default that the params do not give come from the run\'s variables; params win; a template default is kept; built-ins and unknown names are not passed', async () => {
		const context: Record<string, unknown> = { project_name: 'Demo Shop', technology_stack: 'TypeScript', spec_type: 'from the run', title: 'The workflow ticket', unrelated: 'x', srs_text: 'Body', search_city: 'Paris' };
		const res = await runtime.executeNodeComponent(WS, WS, card({ spec_type: 'Requirements Analysis', description: '{srs_text}' }), context);
		assert.strictEqual(res.status, 'success', res.error);
		assert.strictEqual(created.length, 1);
		assert.strictEqual(created[0].title, 'SRS for Demo Shop');
		assert.deepStrictEqual(created[0].parameters, { spec_type: 'Requirements Analysis', description: 'Body', project_name: 'Demo Shop', technology_stack: 'TypeScript' });
		assert.deepStrictEqual((res.details as { inputsFromRun?: string[] }).inputsFromRun, ['project_name', 'technology_stack']);
	});

	test('an explicit param still fills an Input that has a template default', async () => {
		const res = await runtime.executeNodeComponent(WS, WS, card({ search_city: 'Berlin' }), { search_city: 'Paris' });
		assert.strictEqual(res.status, 'success', res.error);
		assert.deepStrictEqual(created[0].parameters, { search_city: 'Berlin' });
	});

	test('nothing in the run with that name (or an empty value): the Input is left to its default', async () => {
		const res = await runtime.executeNodeComponent(WS, WS, card({}), { project_name: '' });
		assert.strictEqual(res.status, 'success', res.error);
		assert.deepStrictEqual(created[0].parameters, {});
	});
});
