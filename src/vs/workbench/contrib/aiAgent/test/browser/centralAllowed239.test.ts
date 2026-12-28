/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IFileDialogService } from '../../../../../platform/dialogs/common/dialogs.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { ILocalGitService } from '../../../../../platform/git/common/localGitService.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../../platform/notification/common/notification.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { renderAgentPermissionsSettings } from '../../../accountManagement/browser/agentPermissionsSettings.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService, IAgentPermissionsService } from '../../browser/agentPermissionsService.js';
import { CodingToolsService } from '../../browser/codingToolsService.js';
import { CENTRAL_ALSO_ALLOWED_SETTING, CENTRAL_CODING_SETTING, centralAlsoAllowedOf, centralCodingPermissionsOf } from '../../common/agentCentralSettings.js';
import { Emitter } from '../../../../../base/common/event.js';

/*
 * CI-239 (ANYAG-0999): Settings > Workspace Permissions shows exactly what Agent Central may do: "Allow all", or each
 * single action always allowed (with Remove). Turn off clears both, so Agent Central asks before every change again.
 */

/** A configuration service whose updateValue really writes (undefined removes the value), like the user settings. */
class WritableConfig extends TestConfigurationService {
	override updateValue(key: string, value: unknown): Promise<void> {
		if (value === undefined) {
			delete (this.getValue() as Record<string, unknown>)[key];
			return Promise.resolve();
		}
		return this.setUserConfiguration(key, value);
	}
}

const CODING = ['files.read', 'files.create', 'files.change', 'files.delete', 'commands.run'];

suite('CI-239 Agent Central: the settings page shows what applies', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	teardown(() => resetCurrentAnyAgentAccountForTests());

	async function setup(s: Pick<DisposableStore, 'add'>, user: Record<string, unknown>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		const config = new WritableConfig();
		for (const [k, v] of Object.entries(user)) {
			await config.setUserConfiguration(k, v);
		}
		const identity = s.add(new Emitter<never>());
		const inst = s.add(new TestInstantiationService());
		inst.stub(IFileService, files);
		inst.stub(ILogService, new NullLogService());
		inst.stub(IStorageService, s.add(new TestStorageService()));
		inst.stub(ISecretStorageService, new TestSecretStorageService());
		inst.stub(IConfigurationService, config);
		inst.stub(IPathService, { userHome: () => URI.file('/home/u') } as unknown as IPathService);
		inst.stub(IAnyAgentIdentityService, { identityState: 'signedIn', identity: undefined, onDidChangeIdentity: identity.event } as unknown as IAnyAgentIdentityService);
		inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
		inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
		inst.stub(ILocalGitService, { execShell: async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 1, timedOut: false }), cancel: async () => { } } as unknown as ILocalGitService);
		const permissions = s.add(inst.createInstance(AgentPermissionsService));
		inst.stub(IAgentPermissionsService, permissions);
		const coding = inst.createInstance(CodingToolsService);
		const page = mainWindow.document.createElement('div');
		const draw = async () => {
			page.textContent = '';
			await renderAgentPermissionsSettings(page, {
				permissions, configuration: config, fileDialog: {} as IFileDialogService,
				notifications: { status: () => ({ dispose() { } }) } as unknown as INotificationService,
				redraw: () => { void draw(); }
			});
		};
		await draw();
		const settle = () => new Promise(r => setTimeout(r, 10));
		const centralCoding = () => coding.centralPermissions().filter(p => CODING.includes(p));
		return { config, page, draw, settle, coding, centralCoding, permissions };
	}

	const allRowOf = (page: HTMLElement) => page.querySelector<HTMLElement>('.aas-allow-all-row')!;
	const alsoRows = (page: HTMLElement) => [...page.querySelectorAll<HTMLElement>('.aas-also-allowed-row')];

	test('the rule: mode plus single actions (known ids only, once); full covers all', () => {
		assert.deepStrictEqual(centralAlsoAllowedOf(['commands.run', 'files.create', 'files.create', 'files.read', 'x', 3]), ['files.create', 'commands.run']);
		assert.deepStrictEqual(centralAlsoAllowedOf(undefined), []);
		assert.deepStrictEqual(centralCodingPermissionsOf('read', ['commands.run']), ['files.read', 'commands.run']);
		assert.deepStrictEqual(centralCodingPermissionsOf('off', ['files.change']), ['files.change']);
		assert.deepStrictEqual(centralCodingPermissionsOf('full', []), CODING);
	});

	test('per-item allowances are listed in plain words and the pill is not "Off"; each Remove takes exactly that one away', async () => {
		const t = await setup(store, { [CENTRAL_ALSO_ALLOWED_SETTING]: ['files.create', 'commands.run'] });
		assert.deepStrictEqual(t.centralCoding(), ['files.read', 'files.create', 'commands.run']);
		const all = allRowOf(t.page);
		assert.strictEqual(all.dataset.applies, 'files.create commands.run', 'the row says what applies');
		assert.match(all.textContent ?? '', /Partly on/);
		assert.doesNotMatch(all.querySelector('.aas-desc')!.textContent ?? '', /^Off/);
		assert.match(all.textContent ?? '', /create files, run commands \(listed below\)/);
		assert.deepStrictEqual(alsoRows(t.page).map(r => [r.dataset.permission, r.querySelector('.aas-name')!.textContent]), [['files.create', 'Create files without asking'], ['commands.run', 'Run commands without asking']]);
		assert.ok(all.querySelector('.aas-allow-all-off'), 'Turn off is offered while something is allowed');
		alsoRows(t.page)[0].querySelector<HTMLButtonElement>('.aas-also-allowed-remove')!.click();
		await t.settle();
		assert.deepStrictEqual(t.config.getValue(CENTRAL_ALSO_ALLOWED_SETTING), ['commands.run']);
		assert.deepStrictEqual(alsoRows(t.page).map(r => r.dataset.permission), ['commands.run']);
		assert.deepStrictEqual(t.centralCoding(), ['files.read', 'commands.run']);
	});

	test('Turn off clears the single actions too: the page says Off and Agent Central has reading only (it asks for every change)', async () => {
		const t = await setup(store, { [CENTRAL_ALSO_ALLOWED_SETTING]: ['files.create', 'files.change', 'files.delete', 'commands.run'] });
		allRowOf(t.page).querySelector<HTMLButtonElement>('.aas-allow-all-off')!.click();
		await t.settle();
		assert.strictEqual(t.config.getValue(CENTRAL_ALSO_ALLOWED_SETTING), undefined);
		assert.deepStrictEqual(t.centralCoding(), ['files.read']);
		assert.strictEqual(alsoRows(t.page).length, 0);
		assert.match(allRowOf(t.page).querySelector('.aas-pill, .acc-pill')?.textContent ?? allRowOf(t.page).textContent ?? '', /Off/);
		assert.strictEqual(allRowOf(t.page).dataset.applies, '');
		assert.ok(!allRowOf(t.page).querySelector('.aas-allow-all-off'), 'nothing left to turn off');
	});

	test('Allow all then Turn off: the single actions do not come back; reading "off" stays off', async () => {
		const t = await setup(store, { [CENTRAL_ALSO_ALLOWED_SETTING]: ['files.change'] });
		allRowOf(t.page).querySelector<HTMLButtonElement>('.aas-allow-all-btn')!.click();
		await t.settle();
		assert.strictEqual(t.config.getValue(CENTRAL_CODING_SETTING), 'full');
		assert.strictEqual(t.config.getValue(CENTRAL_ALSO_ALLOWED_SETTING), undefined, 'Allow all keeps one record of what applies');
		assert.strictEqual(allRowOf(t.page).dataset.applies, 'all');
		assert.deepStrictEqual(t.centralCoding(), CODING);
		allRowOf(t.page).querySelector<HTMLButtonElement>('.aas-allow-all-off')!.click();
		await t.settle();
		assert.strictEqual(t.config.getValue(CENTRAL_CODING_SETTING), undefined);
		assert.deepStrictEqual(t.centralCoding(), ['files.read']);

		const off = await setup(store, { [CENTRAL_CODING_SETTING]: 'off', [CENTRAL_ALSO_ALLOWED_SETTING]: ['files.create'] });
		assert.match(allRowOf(off.page).textContent ?? '', /Reading files is off/);
		allRowOf(off.page).querySelector<HTMLButtonElement>('.aas-allow-all-off')!.click();
		await off.settle();
		assert.strictEqual(off.config.getValue(CENTRAL_CODING_SETTING), 'off');
		assert.deepStrictEqual(off.centralCoding(), []);
	});

	test('project grants count too: "Partly on" names them and says cards ask again; Turn off revokes them', async () => {
		const t = await setup(store, {});
		await t.permissions.addProjectGrant('/p', 'change');
		await t.permissions.addProjectGrant('/p', 'risk:push');
		await t.draw();
		const all = allRowOf(t.page);
		const desc = all.querySelector('.aas-desc')!.textContent ?? '';
		assert.match(all.textContent ?? '', /Partly on/);
		assert.match(desc, /In one project it works without asking because of the project grants under "Project grants": changing files and running commands in \/p; git push in \/p\./);
		assert.match(desc, /Turn off also revokes the project grants, so AI Agent cards that use those projects ask again too\./);
		assert.strictEqual(all.dataset.applies, 'project:change project:risk:push');
		all.querySelector<HTMLButtonElement>('.aas-allow-all-off')!.click();
		await t.settle();
		assert.deepStrictEqual(t.permissions.grants().filter(g => g.type === 'project'), []);
		assert.strictEqual(t.permissions.hasProjectGrant('/p', 'change'), false);
		assert.match(allRowOf(t.page).textContent ?? '', /Off/);
		assert.strictEqual(allRowOf(t.page).dataset.applies, '');
		assert.strictEqual(t.page.querySelectorAll('.aas-project-grant-row').length, 0);
	});

	test('the request answer "Allow all" also clears the single actions', async () => {
		const t = await setup(store, { [CENTRAL_ALSO_ALLOWED_SETTING]: ['files.create'] });
		await t.coding.applyCentralAnswer({ kind: 'permission', missing: 'files.change' } as never, { answer: 'all' });
		assert.strictEqual(t.config.getValue(CENTRAL_CODING_SETTING), 'full');
		assert.strictEqual(t.config.getValue(CENTRAL_ALSO_ALLOWED_SETTING), undefined);
	});
});
