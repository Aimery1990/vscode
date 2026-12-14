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
import { IEntityPersistenceService } from '../../../entityPersistence/common/entityPersistence.js';
import { ITerminalService } from '../../../terminal/browser/terminal.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { TicketWorkflowRuntime } from '../../browser/ticketWorkflowRuntime.js';

/*
 * CI-154 (ANYAG-0662): creating a ticket of a type no template has is refused with a plain sentence and creates
 * nothing (it used to create a ticket of that unknown type, without cards).
 */
suite('CI-154 CREATE_TICKETS with a type no template has', () => {
	const disposables = new DisposableStore();
	const WS = URI.file('/tmp/ws-ct');
	let fileService: FileService;
	let runtime: TicketWorkflowRuntime;
	let sequences: number;

	setup(() => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		sequences = 0;
		const entity = { getAllSnapshots: () => [], getSnapshot: () => undefined } as unknown as IEntityPersistenceService;
		const customModules = { getCustomModules: async () => [{ id: 'vmodel-spec', name: 'V-Model Spec Document', fields: [] }] } as unknown as ICustomModulesService;
		const explorer = {
			findWorkspaceRootUri: async () => WS,
			generateNextSequentialName: async () => { sequences++; return { name: 'CT-0002', code: 'CT' }; },
			updateWorkspaceSequence: async () => { sequences++; }
		} as unknown as IWorkspacesExplorerService;
		runtime = new TicketWorkflowRuntime(entity, customModules, fileService, {} as IInstantiationService, new NullLogService(), explorer, {} as ITerminalService);
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the card / tool result fails with a plain sentence; no ticket number is taken and no folder is made', async () => {
		const res = await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'ghost-type', title: 'Spec' });
		assert.strictEqual(res.success, false);
		assert.strictEqual(res.error, 'Ticket type "ghost-type" was not found: no template in this workspace or in the global templates has this id or name, so no ticket was created. Choose an existing Ticket Type (vmodel-spec, job, task, project, case, issue, analysis, note, workflow) or create a template with this id first.');
		assert.strictEqual(sequences, 0);
		assert.strictEqual(await fileService.exists(URI.joinPath(WS, 'CT-0002')), false);
	});

	test('a built-in type without its template file is still accepted (stored as its id)', async () => {
		const res = await runtime.createTicket({ workspaceUri: WS, targetPath: '.', ticketType: 'Workflow', title: 'Flow' });
		assert.doesNotMatch(String(res.error ?? ''), /was not found/);
		assert.strictEqual(sequences > 0, true, 'the ticket number was taken: the type was accepted');
	});

	test('Python CREATE_TICKETS raises the same sentence', async () => {
		await assert.rejects(runtime.createTicketForPython({ workspaceUri: WS, ticketType: 'ghost-type', title: 'Spec' }), /^Error: Ticket type "ghost-type" was not found/);
	});
});
