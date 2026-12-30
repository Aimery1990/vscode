/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../../base/common/event.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { runWithFakedTimers } from '../../../../../base/test/common/timeTravelScheduler.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { CustomModulesService } from '../../../customModules/browser/customModulesService.js';
import { ICustomModulesChange, ICustomModulesService } from '../../../customModules/common/customModules.js';
import { ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesChange, IWorkspacesExplorerService } from '../../common/workspacesExplorer.js';
import { WorkspacesExplorerService } from '../../browser/workspacesExplorerService.js';

suite('UI-265 a change says what has changed', () => {
	const disposables = ensureNoDisposablesAreLeakedInTestSuite();
	const ws = URI.file('/ws');

	function files(): FileService {
		const service = disposables.add(new FileService(new NullLogService()));
		disposables.add(service.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		return service;
	}

	/** A service that is asked for nothing here: every event of it never fires. */
	const quiet = <T>(own: Partial<Record<string, unknown>> = {}) => new Proxy(own, { get: (o, key) => typeof key === 'string' && Object.hasOwn(o, key) ? o[key] : typeof key === 'string' && key.startsWith('onDid') ? Event.None : async () => [] }) as unknown as T;

	function explorer(fileService: FileService, modules = disposables.add(new Emitter<ICustomModulesChange | void>())) {
		const instantiation = quiet<IInstantiationService>({ invokeFunction: () => ({ onDidChangeModules: modules.event, getCustomModules: async () => [] } as unknown as ICustomModulesService) });
		const none = quiet<never>({ getWorkspace: () => ({ folders: [] }), onDidChangeValue: () => Event.None, get: () => undefined, declaredProviders: [], whenInstalledExtensionsRegistered: async () => undefined, getSnapshot: () => undefined, identityState: 'signedIn' });
		const service = disposables.add(new WorkspacesExplorerService(none, none, none, fileService, none, none, none, none, none, none, instantiation, none, none));
		const seen: (string[] | 'anything')[] = [];
		disposables.add((service as IWorkspacesExplorerService).onDidChangeWorkspaces((e: IWorkspacesChange | void) => seen.push(e?.tickets ? e.tickets.map(t => t.path).sort() : 'anything')));
		return { service, seen };
	}
	const ticket = (id: string) => URI.joinPath(ws, id, '.agents', 'ticket.md');
	const text = (status: string) => VSBuffer.fromString(`# T\n\n- **Ticket ID**: X\n- **Ticket Type**: task\n- **Status**: ${status}\n`);

	test('tickets: the folders of the changed ones, once, and not later than half a second in a dense stream', () => runWithFakedTimers({ useFakeTimers: true }, async () => {
		const fileService = files();
		const { seen } = explorer(fileService);
		await fileService.writeFile(ticket('A'), text('Todo'));
		await fileService.writeFile(ticket('B'), text('Todo'));
		await new Promise(r => setTimeout(r, 1000));
		assert.deepStrictEqual([seen.includes('anything'), [...new Set(seen.flat())].filter(p => /^\/ws\/[AB]$/.test(p)).sort()], [false, ['/ws/A', '/ws/B']]);
		seen.length = 0;
		// (one change every 100 ms: each came before the 150 ms of the last one were over)
		for (let i = 0; i < 12; i++) {
			await fileService.writeFile(ticket(i % 2 ? 'A' : 'B'), text(`S${i}`));
			await new Promise(r => setTimeout(r, 100));
		}
		assert.ok(seen.length >= 2, `told ${seen.length} times in 1.2 s`);
		assert.deepStrictEqual(seen[0], ['/ws/A', '/ws/B']);
		await new Promise(r => setTimeout(r, 1000));
		seen.length = 0;
		await fileService.del(URI.joinPath(ws, 'A'), { recursive: true });
		assert.deepStrictEqual(seen, [['/ws/A']]);
	}));

	test('templates: nothing for one that was saved as it was; the counts of the tickets stay known', async () => {
		const fileService = files();
		const modules = disposables.add(new Emitter<ICustomModulesChange | void>());
		const { service, seen } = explorer(fileService, modules);
		await fileService.writeFile(ticket('A'), text('Todo'));
		const summary = await service.getTicketSubtreeSummary(ws);
		assert.strictEqual(summary.children.length, 1);
		seen.length = 0;
		modules.fire({ templates: [] });
		assert.deepStrictEqual(seen, []);
		modules.fire({ templates: ['case'] });
		assert.deepStrictEqual([seen, service.peekTicketSubtreeSummary(ws) === summary], [['anything'], true]);
		modules.fire();
		assert.strictEqual(seen.length, 2);
	});

	test('a saved template: its id when its content is another one, no id when it is the same', async () => {
		const fileService = files();
		const none = quiet<never>();
		const svc = disposables.add(new CustomModulesService(fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			none as INotificationService, { getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService, none as IInstantiationService, none as IEditorService, none as IQuickInputService));
		const all = await svc.getCustomModules(ws, { preferGlobal: true });
		const mine: ICustomModule = { ...JSON.parse(JSON.stringify(all[0])), id: 'UI265-Case', name: 'UI265', storageScope: 'global', fields: [{ id: 'notes', label: 'Notes', type: 'text' }] };
		await svc.saveCustomModules([...all, mine], ws);
		const seen: (readonly string[] | undefined)[] = [];
		disposables.add(svc.onDidChangeModules(e => seen.push(e?.templates)));
		const again = await svc.getCustomModules(ws, { preferGlobal: true });
		await svc.saveCustomModules(again, ws);
		await svc.saveCustomModules(again.map(m => m.id === mine.id ? { ...m, name: 'Other name' } : m), ws);
		assert.deepStrictEqual(seen, [[], ['ui265-case']]);
	});
});
