/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../../platform/quickinput/common/quickInput.js';
import { ICustomField, ICustomModule } from '../../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { changeTicketsToVersion } from '../../browser/templateTicketsUpdate.js';
import { dismissTemplateVersionHint } from '../../../workspacesExplorer/browser/ticketTemplateUpdate.js';
import { computeTemplateChangeState, createTemplateSnapshot, hashTemplateFields, normalizeTemplateFields, readTemplateSnapshot, writeTemplateSnapshot } from '../../common/templateSnapshot.js';
import {
	backupTemplateToDir, dismissHintTooltip, globalTemplateHistoryDir, isTemplateHintDismissed, listAvailableTemplateVersions, ticketVersionHintState, ticketVersionPicks, workspaceCopyUri, writeWorkspaceTemplateCopy
} from '../../common/templateVersions.js';
import { stringifyYaml } from '../../common/templateYaml.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../common/anyagentAccountData.js';

const ID = 'ci99-case';
const F = (n: number): ICustomField[] => Array.from({ length: n + 1 }, (_, i) => ({ id: `f${i}`, label: `Field ${i}`, type: 'text' as const }));
const tpl = (version: number): ICustomModule => ({ id: ID, name: 'CI99 Case', color: '#22c55e', fields: F(version), version });
const hashOf = (version: number) => hashTemplateFields(normalizeTemplateFields(tpl(version)));

suite('a ticket only sees its workspace\'s template versions (CI-99)', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const disposables = new DisposableStore();
	let fileService: FileService;
	const globalDir = URI.file('/home/u/.anyagent/accounts/aaaaaaaaaaaaaaaa/entity_type');
	const ws = URI.file('/ws');
	const ticket = URI.joinPath(ws, 'WS-0001');
	const write = (uri: URI, mod: ICustomModule) => fileService.writeFile(uri, VSBuffer.fromString(stringifyYaml(mod) + '\n'));

	/** Global v4 (v1..v3 in the global history); the workspace copy on v2 with v1 in its history; the ticket on v1. */
	setup(async () => {
		fileService = disposables.add(new FileService(new NullLogService()));
		disposables.add(fileService.registerProvider(Schemas.file, disposables.add(new InMemoryFileSystemProvider())));
		const globalFile = URI.joinPath(globalDir, `${ID}.yaml`);
		for (let v = 1; v <= 3; v++) {
			await write(globalFile, tpl(v));
			await backupTemplateToDir(fileService, globalTemplateHistoryDir(globalDir, ID), globalFile, new Date(2026, 10, v, 10, 0, 0));
		}
		await write(globalFile, tpl(4));
		const copy = workspaceCopyUri(ws, ID);
		await write(copy, tpl(1));
		await writeWorkspaceTemplateCopy(fileService, ws, copy, tpl(2), new Date(2026, 10, 20, 10, 0, 0));
		await writeTemplateSnapshot(fileService, ticket, createTemplateSnapshot(tpl(1), 'created'));
		await fileService.writeFile(URI.joinPath(ticket, '.agents', 'ticket.md'), VSBuffer.fromString(`# WS-0001\n\n- **Ticket ID**: WS-0001\n- **Ticket Type**: ${ID}\n- **Status**: Todo\n`));
	});
	teardown(() => disposables.clear());
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the list is the workspace copy and its history, newest first; global-only versions are not listed', async () => {
		const versions = await listAvailableTemplateVersions(fileService, globalDir, ticket, ID);
		assert.deepStrictEqual(versions.map(v => [v.version, v.sources.join('+'), v.latest]), [[2, 'workspace', true], [1, 'workspaceHistory', false]]);
		const picks = ticketVersionPicks(versions, hashOf(1), 1);
		assert.deepStrictEqual(picks.map(p => [p.version.version, p.description, p.current]), [[2, 'upgrade', false], [1, 'Current', true]]);
		// UI-204: versions and dates only
		assert.match(picks[0].label, /^v2 · .*in use in this workspace$/);
		assert.doesNotMatch(picks.map(p => p.label).join('\n'), /global|used in|workspace copy/i);
	});

	test('no workspace copy: the global template (Latest) and the global history', async () => {
		await fileService.del(workspaceCopyUri(ws, ID));
		const versions = await listAvailableTemplateVersions(fileService, globalDir, ticket, ID);
		assert.deepStrictEqual(versions.map(v => [v.version, v.sources.join('+'), v.latest]), [[4, 'global', true], [3, 'globalHistory', false], [2, 'globalHistory', false], [1, 'globalHistory', false]]);
		assert.deepStrictEqual(ticketVersionPicks(versions, hashOf(1), 1).map(p => p.description), ['upgrade', 'upgrade', 'upgrade', 'Current']);
		assert.match(ticketVersionPicks(versions, hashOf(1), 1)[0].label, /^v4 · .*latest$/);
	});

	test('after the workspace accepts v4: v4 is Latest; the earlier workspace versions stay listed', async () => {
		await writeWorkspaceTemplateCopy(fileService, ws, workspaceCopyUri(ws, ID), tpl(4), new Date(2026, 10, 25, 10, 0, 0));
		const versions = await listAvailableTemplateVersions(fileService, globalDir, ticket, ID);
		assert.deepStrictEqual(versions.map(v => [v.version, v.latest]), [[4, true], [2, false], [1, false]]);
		const hint = ticketVersionHintState(true, 4, 1);
		assert.deepStrictEqual([hint?.kind, hint?.label], ['older', 'v4 available']);
	});

	test('the hint compares with the workspace\'s template, never with an untaken global version', async () => {
		const live = (await listAvailableTemplateVersions(fileService, globalDir, ticket, ID))[0].template;
		const state = computeTemplateChangeState(createTemplateSnapshot(tpl(1), 'created'), live);
		const hint = ticketVersionHintState(state.changed, state.liveVersion, state.ticketVersion);
		assert.deepStrictEqual(hint, { kind: 'older', label: 'v2 available', tooltip: 'A newer template version is available (v2). This ticket uses v1.' });
		// same content as the workspace: no hint
		assert.strictEqual(ticketVersionHintState(false, 2, 2), undefined);
		// a legacy snapshot without a version: "v?"
		assert.strictEqual(ticketVersionHintState(true, 2, undefined)?.tooltip, 'A newer template version is available (v2). This ticket uses v?.');
		// the ticket is on a newer version than the workspace (rollback): offered the workspace's version, not "newer"
		const back = ticketVersionHintState(true, 2, 3);
		assert.deepStrictEqual([back?.kind, back?.label], ['workspaceOlder', 'Workspace uses v2']);
		assert.ok(!/newer template version/.test(back!.tooltip));
	});

	test('"×" dismisses the hint for this workspace version only; a newer workspace version brings it back', async () => {
		const hintOf = async () => {
			const live = (await listAvailableTemplateVersions(fileService, globalDir, ticket, ID))[0].template;
			const snapshot = (await readTemplateSnapshot(fileService, ticket))!;
			const state = computeTemplateChangeState(snapshot, live);
			return ticketVersionHintState(state.changed, state.liveVersion, state.ticketVersion, isTemplateHintDismissed(snapshot, state.liveHash))?.label;
		};
		assert.strictEqual(await hintOf(), 'v2 available');
		assert.strictEqual(dismissHintTooltip(1), 'Dismiss: keep using v1');
		await dismissTemplateVersionHint(fileService, ticket, 2, hashOf(2));
		const snap = await readTemplateSnapshot(fileService, ticket);
		assert.deepStrictEqual([snap?.dismissedTemplateVersion, snap?.dismissedTemplateHash, snap?.templateVersion, snap?.hash], [2, hashOf(2), 1, hashOf(1)], 'stored in the ticket snapshot; the ticket itself unchanged');
		assert.strictEqual(await hintOf(), undefined, 'dismissed for v2');
		// the version list stays available
		assert.strictEqual((await listAvailableTemplateVersions(fileService, globalDir, ticket, ID)).length, 2);
		await writeWorkspaceTemplateCopy(fileService, ws, workspaceCopyUri(ws, ID), tpl(4), new Date(2026, 10, 25, 10, 0, 0));
		assert.strictEqual(await hintOf(), 'v4 available', 'back for the newer workspace version');
	});

	test('a rolled-back workspace: the ticket on v3 sees v3 (Current) above v2 (Latest)', async () => {
		const copy = workspaceCopyUri(ws, ID);
		await writeWorkspaceTemplateCopy(fileService, ws, copy, tpl(3), new Date(2026, 10, 21, 10, 0, 0));
		await writeWorkspaceTemplateCopy(fileService, ws, copy, tpl(2), new Date(2026, 10, 22, 10, 0, 0));
		const versions = await listAvailableTemplateVersions(fileService, globalDir, ticket, ID);
		assert.deepStrictEqual(ticketVersionPicks(versions, hashOf(3), 3).map(p => [p.version.version, p.description]), [[3, 'Current'], [2, 'downgrade'], [1, 'downgrade']]);
	});

	test('"Change Tickets to a Version" on the global template only reaches workspaces that have the picked version', async () => {
		const wsB = URI.file('/wsB');
		const ticketB = URI.joinPath(wsB, 'WSB-0001');
		await writeTemplateSnapshot(fileService, ticketB, createTemplateSnapshot(tpl(1), 'created'));
		await fileService.writeFile(URI.joinPath(ticketB, '.agents', 'ticket.md'), VSBuffer.fromString(`# WSB-0001\n\n- **Ticket ID**: WSB-0001\n- **Ticket Type**: ${ID}\n- **Status**: Todo\n`));
		const shown: string[][] = [];
		const quickInputService = {
			pick: async (items: (IQuickPickItem & { version?: { version: number } })[]) => {
				if (items.some(i => i.version)) {
					shown.push(items.map(i => i.label.replace(/ · \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/, '')));
					return items.find(i => i.version?.version === 4);
				}
				shown.push(items.filter(i => i.label && (i as { type?: string }).type !== 'separator').map(i => i.label));
				return [];
			}
		} as unknown as IQuickInputService;
		const notes: string[] = [];
		const deps = {
			fileService, quickInputService, globalTemplateDir: globalDir,
			notificationService: { info: (m: string) => notes.push(m), warn: (m: string) => notes.push(m) } as unknown as INotificationService,
			dialogService: {} as IDialogService,
			workspacesExplorerService: { getWorkspaces: async () => [{ uri: ws }, { uri: wsB }] } as unknown as IWorkspacesExplorerService
		};
		await changeTicketsToVersion(deps, ID, 'CI99 Case', undefined);
		assert.deepStrictEqual(shown, [['v4 · latest', 'v3', 'v2', 'v1'], ['WSB-0001']], 'global v4: only the workspace without a copy');
		// opened for a workspace: its versions and its tickets
		shown.length = 0;
		await changeTicketsToVersion(deps, ID, 'CI99 Case', ws);
		assert.deepStrictEqual(shown, [['v2 · in use in this workspace', 'v1']]);
	});
});
