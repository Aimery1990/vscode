/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService, IPrompt, IPromptResult } from '../../../../../platform/dialogs/common/dialogs.js';
import { INativeEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { IInstantiationService } from '../../../../../platform/instantiation/common/instantiation.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService } from '../../../../../platform/quickinput/common/quickInput.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IEditorService } from '../../../../services/editor/common/editorService.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketUsingTemplate } from '../../../workspacesExplorer/browser/ticketTemplateUpdate.js';
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import { runGroupedTemplateUpdate, showTicketsUsingTemplate } from '../../browser/templateTicketsUpdate.js';
import { MergePanel, runPickerTemplateUpgrade } from '../../../workspacesExplorer/browser/templatePickerUpgrade.js';
import { createTemplateSnapshot, readTemplateSnapshot, writeTemplateSnapshot } from '../../common/templateSnapshot.js';
import { groupByTemplateVersion, listTemplateHistory } from '../../common/templateVersions.js';
import { parseTemplateYaml, stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

const F1: ICustomField[] = [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Notes', type: 'textarea' }];
const F2: ICustomField[] = [{ id: 'title', label: 'Title', type: 'text' }, { id: 'notes', label: 'Remarks', type: 'textarea' }];
const F3: ICustomField[] = [...F2, { id: 'owner', label: 'Owner', type: 'text' }];

function tpl(fields: ICustomField[], extra: Partial<ICustomModule> = {}): ICustomModule {
	return { id: 'ci84-case', name: 'CI84 Case', color: '#06b6d4', icon: 'beaker', fields, ...extra };
}

/** A dialog that answers each prompt by its button label, and records the messages. */
class ScriptedDialog {
	readonly messages: string[] = [];
	constructor(private readonly answer: (message: string, labels: string[]) => string) { }
	async prompt<T>(p: IPrompt<T>): Promise<IPromptResult<T>> {
		this.messages.push(p.message);
		const buttons = [...(p.buttons ?? [])];
		const cancel = typeof p.cancelButton === 'object' ? p.cancelButton : undefined;
		const all = cancel ? [...buttons, cancel] : buttons;
		const wanted = this.answer(p.message, all.map(b => b.label ?? ''));
		const b = all.find(x => x.label === wanted);
		return { result: b ? await b.run({ checkboxChecked: false }) : undefined };
	}
}

suite('template versions: service, precedence, grouped update (CI-84)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const home = URI.file('/home/u');
	const globalFile = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type/ci84-case.yaml');
	const ws = URI.file('/ws');
	const ws2 = URI.file('/ws2');
	const copy = URI.joinPath(ws, '.agents', 'entity_type', 'ci84-case.yaml');
	const copy2 = URI.joinPath(ws2, '.agents', 'entity_type', 'ci84-case.yaml');
	const write = (uri: URI, mod: object) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));
	const read = async (uri: URI) => parseTemplateYaml((await fileService.readFile(uri)).value.toString()) as ICustomModule;
	const text = async (uri: URI) => (await fileService.readFile(uri)).value.toString();
	const notes: string[] = [];
	const notification = { info: (m: string) => notes.push(m), warn: (m: string) => notes.push(m), error: (m: string) => notes.push(m) } as unknown as INotificationService;

	function service(): CustomModulesService {
		return new CustomModulesService(
			fileService,
			{ get: () => undefined } as unknown as IStorageService,
			{ userHome: home } as unknown as INativeEnvironmentService,
			notification,
			{ getWorkspaces: async () => [{ uri: ws, isCurrent: true }, { uri: ws2 }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService,
			{} as IEditorService,
			{} as IQuickInputService
		);
	}

	setup(() => {
		notes.length = 0;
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

	test('the workspace copy wins in the template list; preferGlobal (designer) gets the global one', async () => {
		await write(globalFile, tpl(F2, { name: 'Global', version: 2 }));
		await write(copy, tpl(F1, { name: 'Local', version: 1, basedOnGlobalVersion: 1 }));
		const svc = disposables.add(service());
		assert.strictEqual((await svc.getCustomModules(ws)).find(m => m.id === 'ci84-case')?.name, 'Local');
		assert.strictEqual((await svc.getCustomModules(ws, { preferGlobal: true })).find(m => m.id === 'ci84-case')?.name, 'Global');
		// a workspace without a copy uses the global template
		assert.strictEqual((await svc.getCustomModules(ws2)).find(m => m.id === 'ci84-case')?.name, 'Global');
	});

	test('saving the global template: version +1 only on a real change, workspace copies untouched', async () => {
		await write(globalFile, tpl(F1, { version: 1 }));
		await write(copy, tpl(F1, { version: 1, basedOnGlobalVersion: 1, storageScope: 'workspace' }));
		await write(copy2, tpl(F1, { version: 1, basedOnGlobalVersion: 1, storageScope: 'workspace' }));
		const copyBefore = await text(copy);
		const copy2Before = await text(copy2);
		const svc = disposables.add(service());

		// no-op save (and the designer writing out defaults): still v1
		let mods = await svc.getCustomModules(ws, { preferGlobal: true });
		mods.find(m => m.id === 'ci84-case')!.fields = F1.map(f => ({ ...f, required: false }));
		await svc.saveCustomModules(mods, ws);
		assert.strictEqual((await read(globalFile)).version, 1);

		// a real change: v2
		mods = await svc.getCustomModules(ws, { preferGlobal: true });
		const edited: ICustomModule = JSON.parse(JSON.stringify(mods.find(m => m.id === 'ci84-case')));
		edited.fields = F2;
		mods = mods.map(m => m.id === 'ci84-case' ? edited : m);
		await svc.saveCustomModules(mods, ws);
		assert.strictEqual((await read(globalFile)).version, 2);
		assert.strictEqual(edited.version, 2, 'the caller sees the new version');
		// another real change: v3
		const again: ICustomModule = { ...JSON.parse(JSON.stringify(edited)), fields: F3 };
		await svc.saveCustomModules((await svc.getCustomModules(ws, { preferGlobal: true })).map(m => m.id === 'ci84-case' ? again : m), ws);
		assert.strictEqual((await read(globalFile)).version, 3);

		// no propagation: both workspace copies are byte-for-byte unchanged, and still win in their workspace
		assert.strictEqual(await text(copy), copyBefore);
		assert.strictEqual(await text(copy2), copy2Before);
		assert.strictEqual((await svc.getCustomModules(ws)).find(m => m.id === 'ci84-case')?.fields?.length, 2);
		assert.deepStrictEqual(await listTemplateHistory(fileService, ws, 'ci84-case'), []);
	});

	test('saving a module loaded from a workspace copy writes that copy and keeps the previous version', async () => {
		await write(globalFile, tpl(F1, { version: 1 }));
		await write(copy, tpl(F1, { version: 1, basedOnGlobalVersion: 1, storageScope: 'workspace' }));
		const globalBefore = await text(globalFile);
		const svc = disposables.add(service());
		const mods = await svc.getCustomModules(ws);
		mods.find(m => m.id === 'ci84-case')!.fields = F2;
		await svc.saveCustomModules(mods, ws);
		const saved = await read(copy);
		assert.deepStrictEqual([saved.version, saved.basedOnGlobalVersion, saved.fields?.[1].label], [2, 1, 'Remarks']);
		assert.strictEqual(await text(globalFile), globalBefore);
		const history = await listTemplateHistory(fileService, ws, 'ci84-case');
		assert.deepStrictEqual(history.map(h => h.version), [1]);
	});

	test('grouped update: newest old version first, older group waits, then the three-option question', async () => {
		await write(globalFile, tpl(F3, { version: 3 }));
		await write(copy, tpl(F2, { version: 2, basedOnGlobalVersion: 2 }));
		const mk = async (id: string, fields: ICustomField[], version: number) => {
			const folder = URI.joinPath(ws, id);
			await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n- **Ticket Type**: ci84-case\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Notes**: n-${id}\n`));
			const snapshot = createTemplateSnapshot(tpl(fields, { version }), 'created');
			await writeTemplateSnapshot(fileService, folder, snapshot);
			return { folder, ticketId: id, title: '', snapshot } satisfies ITicketUsingTemplate;
		};
		const tickets = [await mk('T1', F1, 1), await mk('T2', F2, 2), await mk('T3', F1, 1)];
		const groups = groupByTemplateVersion(tickets, t => t.snapshot);
		assert.deepStrictEqual(groups.map(g => [g.label, g.items.map(t => t.ticketId).join()]), [['v2', 'T2'], ['v1', 'T1,T3']]);

		const dialog = new ScriptedDialog((message, labels) => {
			if (/^Step /.test(message)) {
				return labels[0];
			}
			if (/still needs? review/.test(message)) {
				return labels.find(l => l.startsWith('Review'))!;
			}
			if (/^Use these choices for new CI84 Case tickets from now on\?/.test(message)) {
				// first group: This workspace; the older group: the pre-selected answer (listed first)
				return dialog.messages.filter(m => m.startsWith('Use these choices')).length === 1 ? 'This workspace' : labels[0];
			}
			return labels.includes('Update') ? 'Update' : labels[0];
		});
		const result = await runGroupedTemplateUpdate({
			fileService, dialogService: dialog as unknown as IDialogService, notificationService: notification,
			globalTemplateDir: URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type'), currentRoot: ws, allRoots: [ws, ws2]
		}, groups, tpl(F3, { version: 3 }), true);
		assert.strictEqual(result.updated, 3);
		assert.deepStrictEqual(result.reviewed, ['v:2', 'v:1']);
		const order = dialog.messages.map(m => m.replace(/^Step \d+ of \d+: .*/, 'Step').replace(/^Update .*/, 'Update?').replace(/^(Upgrade|Change|Downgrade) .*/, 'Safe'));
		const compact = order.filter((m, i) => m !== order[i - 1]);
		assert.deepStrictEqual(compact, [
			'Safe', 'Update?', 'Use these choices for new CI84 Case tickets from now on?',
			'2 tickets on v1 still need review.',
			'Safe', 'Step', 'Update?'
		]);
		// first group wrote this workspace's copy (v3, the v2 copy kept in the history); for the older group the
		// result equals the copy already in use, so nothing more was asked or written
		const c = await read(copy);
		assert.deepStrictEqual([c.version, c.basedOnGlobalVersion], [3, 3]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, ws, 'ci84-case')).map(h => h.version), [2]);
		assert.strictEqual(await fileService.exists(copy2), false);
		for (const t of tickets) {
			assert.strictEqual((await readTemplateSnapshot(fileService, t.folder))?.templateVersion, 3);
		}
	});

	test('grouped update: "Later" leaves the older group listed; "Not now" keeps the workspace template', async () => {
		await write(globalFile, tpl(F3, { version: 3 }));
		await write(copy, tpl(F2, { version: 2, basedOnGlobalVersion: 2 }));
		const copyBefore = await text(copy);
		const mk = async (id: string, fields: ICustomField[], version: number) => {
			const folder = URI.joinPath(ws, id);
			await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Notes**: x\n`));
			const snapshot = createTemplateSnapshot(tpl(fields, { version }), 'created');
			await writeTemplateSnapshot(fileService, folder, snapshot);
			return { folder, ticketId: id, title: '', snapshot };
		};
		const groups = groupByTemplateVersion([await mk('A', F2, 2), await mk('B', F1, 1)], t => t.snapshot);
		const dialog = new ScriptedDialog((message, labels) => {
			if (/^Step /.test(message)) {
				return labels[0];
			}
			if (/still needs? review/.test(message)) {
				return 'Later';
			}
			if (/^Use these choices/.test(message)) {
				return 'Not now';
			}
			return labels.includes('Update') ? 'Update' : labels[0];
		});
		const result = await runGroupedTemplateUpdate({
			fileService, dialogService: dialog as unknown as IDialogService, notificationService: notification,
			globalTemplateDir: URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type'), currentRoot: ws, allRoots: [ws]
		}, groups, tpl(F3, { version: 3 }), true);
		assert.deepStrictEqual([result.updated, result.reviewed, result.remaining.map(g => g.label)], [1, ['v:2'], ['v1']]);
		assert.ok(notes.includes('1 ticket on v1 still needs review.'), notes.join(' | '));
		assert.strictEqual(await text(copy), copyBefore, 'Not now: the workspace template is unchanged');
		assert.strictEqual((await readTemplateSnapshot(fileService, URI.joinPath(ws, 'B')))?.templateVersion, 1);
	});

	test('type picker upgrade: Merge All -> Update This Workspace (backup first); tickets untouched; creation goes on with it', async () => {
		const F4: ICustomField[] = [F2[0], { id: 'notes', label: 'Remarks', type: 'textarea', defaultContent: 'new default' }, { id: 'owner', label: 'Owner', type: 'text' }];
		await write(globalFile, tpl(F4, { version: 4 }));
		await write(copy, tpl([...F1, { id: 'amount', label: 'Amount', type: 'number' }], { version: 3, basedOnGlobalVersion: 3, storageScope: 'workspace' }));
		await write(copy2, tpl(F1, { version: 3, basedOnGlobalVersion: 3, storageScope: 'workspace' }));
		const copy2Before = await text(copy2);
		const ticket = URI.joinPath(ws, 'T1');
		await writeTemplateSnapshot(fileService, ticket, createTemplateSnapshot(tpl(F1, { version: 3 }), 'created'));
		const snapBefore = await text(URI.joinPath(ticket, '.agents', 'template_snapshot.json'));
		const shown: string[] = [];
		// the panel as the person uses it: Update to v4 with the default (the deleted "Amount" kept, hidden)
		const panel: MergePanel = async input => {
			shown.push(`${input.name} v${input.workspaceVersion} -> v${input.globalVersion}: ${input.rows.map(r => r.key).join(', ')}`);
			return { kind: 'merge', deleted: new Map(), scope: 'thisWorkspace' };
		};
		const deps = { fileService, notificationService: notification, globalTemplateDir: URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type'), allRoots: [ws, ws2] };
		const result = await runPickerTemplateUpgrade(deps, ws, 'ci84-case', panel);
		assert.deepStrictEqual(shown, ['CI84 Case v3 -> v4: component:modified:notes, component:added:owner, component:deleted:amount']);
		assert.strictEqual(result.outcome, 'merged');
		const merged = await read(copy);
		assert.deepStrictEqual(merged.fields?.map(f => `${f.label}${f.disabled ? ' (hidden)' : ''}`), ['Title', 'Remarks', 'Amount (hidden)', 'Owner']);
		assert.deepStrictEqual([merged.version, merged.basedOnGlobalVersion], [4, 4]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, ws, 'ci84-case')).map(h => h.version), [3], 'the old copy is backed up first');
		assert.strictEqual(await text(URI.joinPath(ticket, '.agents', 'template_snapshot.json')), snapBefore, 'existing tickets are not changed');
		assert.strictEqual(await text(copy2), copy2Before, 'This Workspace only');
		// the ticket being created now uses the merged workspace template
		const svc = disposables.add(service());
		assert.deepStrictEqual((await svc.getCustomModules(ws)).find(m => m.id === 'ci84-case')?.version, 4);
		// no hint any more: the panel is not shown again
		assert.strictEqual((await runPickerTemplateUpgrade(deps, ws, 'ci84-case', async () => { throw new Error('must not show'); })).outcome, 'none');
	});

	test('type picker upgrade: Update All Workspaces backs up and writes every copy; Not Now / Don\'t Remind Me', async () => {
		await write(globalFile, tpl(F3, { version: 4 }));
		await write(copy, tpl(F1, { version: 3, basedOnGlobalVersion: 3 }));
		await write(copy2, tpl(F2, { version: 2, basedOnGlobalVersion: 2 }));
		const deps = { fileService, notificationService: notification, globalTemplateDir: URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type'), allRoots: [ws, ws2] };
		// Not Now: nothing written
		const before = await text(copy);
		assert.strictEqual((await runPickerTemplateUpgrade(deps, ws, 'ci84-case', async () => ({ kind: 'notNow' }))).outcome, 'notNow');
		assert.strictEqual(await text(copy), before);
		// Don't Remind Me for v4 (in ws2): hidden there until v5
		assert.strictEqual((await runPickerTemplateUpgrade(deps, ws2, 'ci84-case', async () => ({ kind: 'skipVersion' }))).outcome, 'skipped');
		assert.strictEqual((await read(copy2)).skippedGlobalVersion, 4);
		assert.strictEqual((await runPickerTemplateUpgrade(deps, ws2, 'ci84-case', async () => { throw new Error('must not show'); })).outcome, 'none');
		// Update All Workspaces from ws: both copies v4, both backed up
		const r = await runPickerTemplateUpgrade(deps, ws, 'ci84-case', async input => ({ kind: 'merge', deleted: new Map(), scope: 'allWorkspaces' }));
		assert.deepStrictEqual(r.written?.written.map(u => u.path).sort(), ['/ws/.agents/entity_type/ci84-case.yaml', '/ws2/.agents/entity_type/ci84-case.yaml']);
		assert.deepStrictEqual([(await read(copy)).version, (await read(copy2)).version, (await read(copy2)).skippedGlobalVersion], [4, 4, undefined]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, ws, 'ci84-case')).map(h => h.version), [3]);
		assert.deepStrictEqual((await listTemplateHistory(fileService, ws2, 'ci84-case')).map(h => h.version), [2]);
	});

	test('bulk list: sealed tickets (Done, Removed) are left out of the list and of every count', async () => {
		await write(globalFile, tpl(F3, { version: 3 }));
		const mk = async (id: string, status: string) => {
			const folder = URI.joinPath(ws, id);
			await fileService.writeFile(URI.joinPath(folder, '.agents', 'ticket.md'), VSBuffer.fromString(`# ${id}\n\n- **Ticket ID**: ${id}\n- **Status**: ${status}\n`));
			await writeTemplateSnapshot(fileService, folder, createTemplateSnapshot(tpl(F1, { version: 1 }), 'created'));
		};
		await mk('OPEN-1', 'Todo');
		await mk('OPEN-2', 'In Progress');
		await mk('DONE-1', 'Done');
		await mk('GONE-1', 'Removed');
		let seen: { items: unknown[]; title?: string } | undefined;
		const quickInputService = { pick: async (items: unknown[], options: { title?: string }) => { seen = { items, title: options.title }; return []; } } as unknown as IQuickInputService;
		await showTicketsUsingTemplate({
			fileService, quickInputService, notificationService: notification, dialogService: new ScriptedDialog(() => '') as unknown as IDialogService,
			workspacesExplorerService: { getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService,
			globalTemplateDir: URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type')
		}, 'ci84-case', 'CI84 Case', ws);
		const labels = (seen?.items ?? []).map(i => (i as { label: string }).label);
		assert.deepStrictEqual(labels, ['v1 · 2 tickets', 'OPEN-1', 'OPEN-2']);
		assert.strictEqual(seen?.title, 'Tickets using template "CI84 Case" v3 (2 of 2 on an older version)');
	});
});
