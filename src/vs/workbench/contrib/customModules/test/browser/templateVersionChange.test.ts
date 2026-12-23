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
import { ticketChangeCoalescer } from '../../../workspacesExplorer/common/ticketChangeLog.js';
import { flushTicketChangeRecorder } from '../../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { runTemplateUpdateFlow } from '../../../workspacesExplorer/browser/ticketTemplateUpdateFlow.js';
import { CustomModulesService } from '../../browser/customModulesService.js';
import {
	createTemplateSnapshot, hashTemplateFields, normalizeTemplateFields, parseTicketValues, readRemovedValues, readTemplateSnapshot, replaceTicketValues,
	writeTemplateSnapshot
} from '../../common/templateSnapshot.js';
import { describeAvailableVersion, globalTemplateHistoryDir, listAvailableTemplateVersions, listTemplateHistoryDir, versionChangeDirection } from '../../common/templateVersions.js';
import { stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

const V1: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Notes', type: 'textarea' },
	{ id: 'amount', label: 'Amount', type: 'number' }
];
const V2: ICustomField[] = [
	{ id: 'title', label: 'Title', type: 'text' },
	{ id: 'notes', label: 'Remarks', type: 'textarea' },
	{ id: 'owner', label: 'Owner', type: 'text' }
];

function tpl(fields: ICustomField[], version: number): ICustomModule {
	return { id: 'ci85-case', name: 'CI85 Case', color: '#06b6d4', icon: 'beaker', fields, version };
}

const TICKET_MD = '# WS-0001\n\n## Overview\n\n- **Ticket ID**: WS-0001\n- **Ticket Type**: ci85-case\n\n### Self Defined Data (If any)\n- **Self Defined Data Value**:\n  - **Notes**: my note\n  - **Amount**: 42\n\n- **Status**: Todo\n';

class ScriptedDialog {
	readonly messages: string[] = [];
	constructor(private readonly answer: (message: string, labels: string[]) => string) { }
	async prompt<T>(p: IPrompt<T>): Promise<IPromptResult<T>> {
		this.messages.push(p.message);
		const cancel = typeof p.cancelButton === 'object' ? p.cancelButton : undefined;
		const all = cancel ? [...(p.buttons ?? []), cancel] : [...(p.buttons ?? [])];
		const wanted = this.answer(p.message, all.map(b => b.label ?? ''));
		const b = all.find(x => x.label === wanted);
		return { result: b ? await b.run({ checkboxChecked: false }) : undefined };
	}
}

suite('change a ticket to any template version (CI-85)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const ws = URI.file('/ws');
	const ticket = URI.joinPath(ws, 'WS-0001');
	const md = URI.joinPath(ticket, '.agents', 'ticket.md');
	const notes: string[] = [];
	const notification = { info: (m: string) => notes.push(m), warn: (m: string) => notes.push(m), error: (m: string) => notes.push(m) } as unknown as INotificationService;
	const values = async () => parseTicketValues((await fileService.readFile(md)).value.toString());
	/** Answers: the safe changes are applied, changed components replaced, removed ones hidden (archived). */
	const flow = (target: ICustomModule) => async () => {
		const dialog = new ScriptedDialog((message, labels) => labels.find(l => /^(Apply All Safe Changes|Replace with|Hide|Update)/.test(l)) ?? labels[0]);
		const snapshot = (await readTemplateSnapshot(fileService, ticket))!;
		const result = await runTemplateUpdateFlow({ fileService, dialogService: dialog as unknown as IDialogService, notificationService: notification }, [{ folder: ticket, ticketId: 'WS-0001', snapshot }], target);
		return { result, dialog };
	};

	setup(async () => {
		notes.length = 0;
		ticketChangeCoalescer.clear();
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		await fileService.writeFile(md, VSBuffer.fromString(TICKET_MD));
		await writeTemplateSnapshot(fileService, ticket, createTemplateSnapshot(tpl(V1, 1), 'created'));
	});
	teardown(async () => {
		await flushTicketChangeRecorder();
		ticketChangeCoalescer.clear();
		disposables.clear();
	});
	ensureNoDisposablesAreLeakedInTestSuite();

	test('upgrade v1 -> v2: new component added without a question, changed replaced, removed archived', async () => {
		const { result, dialog } = await flow(tpl(V2, 2))();
		assert.strictEqual(result.cancelled, false);
		assert.deepStrictEqual(dialog.messages, [
			'Upgrade WS-0001 from v1 to "CI85 Case" v2',
			'Step 1 of 2: Modified "Remarks" (renamed from "Notes")',
			'Step 2 of 2: Deleted component "Amount"',
			'Update WS-0001 to template "CI85 Case" v2?'
		]);
		assert.deepStrictEqual(await values(), { Remarks: 'my note' });
		assert.deepStrictEqual((await readRemovedValues(fileService, ticket)).map(r => [r.label, r.value]), [['Amount', '42']]);
		const snap = await readTemplateSnapshot(fileService, ticket);
		assert.deepStrictEqual([snap?.templateVersion, snap?.hash], [2, hashTemplateFields(normalizeTemplateFields(tpl(V2, 2)))]);
	});

	test('downgrade restores the archived value; up then down returns to the original data', async () => {
		await flow(tpl(V2, 2))();
		// the person fills the new component on v2
		const content = (await fileService.readFile(md)).value.toString();
		await fileService.writeFile(md, VSBuffer.fromString(replaceTicketValues(content, { ...parseTicketValues(content), Owner: 'bob' })));

		const { result, dialog } = await flow(tpl(V1, 1))();
		assert.strictEqual(result.cancelled, false);
		assert.strictEqual(dialog.messages[0], 'Downgrade WS-0001 from v2 to "CI85 Case" v1');
		// Amount came back with its archived value; Owner (not in v1) is archived, never deleted
		assert.deepStrictEqual(await values(), { Notes: 'my note', Amount: '42' }, 'the original data');
		assert.deepStrictEqual((await readRemovedValues(fileService, ticket)).map(r => [r.label, r.value]), [['Owner', 'bob']]);
		const snap = await readTemplateSnapshot(fileService, ticket);
		assert.deepStrictEqual([snap?.templateVersion, snap?.hash], [1, hashTemplateFields(normalizeTemplateFields(tpl(V1, 1)))], 'the original structure');
		assert.ok(notes.some(n => /Restored archived value: "Amount"/.test(n)), notes.join(' | '));
		const logs = await fileService.resolve(URI.joinPath(ticket, '.agents', 'Worklogs'));
		const texts = await Promise.all((logs.children ?? []).map(async c => (await fileService.readFile(c.resource)).value.toString()));
		assert.ok(texts.some(t => /Restored archived value: "Amount"/.test(t) && /Changed to template "CI85 Case" v1/.test(t)));
		// and up again: Owner's value comes back too
		await flow(tpl(V2, 2))();
		assert.deepStrictEqual(await values(), { Remarks: 'my note', Owner: 'bob' });
	});

	test('"Keep current" on a downgrade keeps that component; the snapshot records the target version', async () => {
		await flow(tpl(V2, 2))();
		const dialog = new ScriptedDialog((message, labels) => labels.find(l => /^(Apply All Safe Changes|Keep current|Keep as Legacy|Update)/.test(l)) ?? labels[0]);
		const snapshot = (await readTemplateSnapshot(fileService, ticket))!;
		await runTemplateUpdateFlow({ fileService, dialogService: dialog as unknown as IDialogService, notificationService: notification }, [{ folder: ticket, ticketId: 'WS-0001', snapshot }], tpl(V1, 1));
		const snap = await readTemplateSnapshot(fileService, ticket);
		assert.strictEqual(snap?.templateVersion, 1);
		assert.deepStrictEqual(snap?.fields.map(f => f.label), ['Title', 'Remarks', 'Owner', 'Amount']);
		assert.deepStrictEqual(await values(), { Remarks: 'my note', Amount: '42' });
		assert.strictEqual(versionChangeDirection(2, 1), 'downgrade');
		assert.strictEqual(versionChangeDirection(1, 2), 'upgrade');
		assert.strictEqual(versionChangeDirection(undefined, 2), 'change');
	});

	test('every version is available: global saves keep the previous version; workspace copy and histories listed', async () => {
		const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
		const globalFile = URI.joinPath(globalDir, 'ci85-case.yaml');
		await fileService.writeFile(globalFile, VSBuffer.fromString(stringifyYaml(tpl(V1, 1)) + '\n'));
		const svc = disposables.add(new CustomModulesService(
			fileService, { get: () => undefined } as unknown as IStorageService, { userHome: URI.file('/home/u') } as unknown as INativeEnvironmentService,
			notification, { getWorkspaces: async () => [{ uri: ws }] } as unknown as IWorkspacesExplorerService,
			{} as IInstantiationService, {} as IEditorService, {} as IQuickInputService
		));
		const save = async (fields: ICustomField[]) => {
			const mods = await svc.getCustomModules(ws, { preferGlobal: true });
			const m: ICustomModule = JSON.parse(JSON.stringify(mods.find(x => x.id === 'ci85-case')));
			m.fields = fields;
			await svc.saveCustomModules(mods.map(x => x.id === 'ci85-case' ? m : x), ws);
		};
		await save(V2);
		await save(V2); // no-op: nothing kept
		await save([...V2, { id: 'due', label: 'Due', type: 'date' }]);
		const history = await listTemplateHistoryDir(fileService, globalTemplateHistoryDir(globalDir, 'ci85-case'), 'ci85-case');
		assert.strictEqual(globalTemplateHistoryDir(globalDir, 'ci85-case').path, '/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type_history/ci85-case');
		assert.deepStrictEqual(history.map(h => h.version), [2, 1]);
		// no workspace copy: the global template and its history
		const fromGlobal = await listAvailableTemplateVersions(fileService, globalDir, ticket, 'ci85-case');
		assert.deepStrictEqual(fromGlobal.map(v => [v.version, v.sources.join('+'), v.latest]), [[3, 'global', true], [2, 'globalHistory', false], [1, 'globalHistory', false]]);
		// CI-99: a workspace copy on v2: only the workspace's versions (global v3 not taken, not listed)
		await fileService.writeFile(URI.joinPath(ws, '.agents', 'entity_type', 'ci85-case.yaml'), VSBuffer.fromString(stringifyYaml(tpl(V2, 2)) + '\n'));
		const available = await listAvailableTemplateVersions(fileService, globalDir, ticket, 'ci85-case');
		assert.deepStrictEqual(available.map(v => [v.version, v.sources.join('+'), v.latest]), [[2, 'workspace', true]]);
		assert.match(describeAvailableVersion(available[0]), /^v2 · .*in use in this workspace$/);
	});
});
