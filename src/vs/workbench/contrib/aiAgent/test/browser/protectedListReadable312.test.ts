/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { Emitter } from '../../../../../base/common/event.js';
import { DisposableStore } from '../../../../../base/common/lifecycle.js';
import { Schemas } from '../../../../../base/common/network.js';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IConfigurationService } from '../../../../../platform/configuration/common/configuration.js';
import { TestConfigurationService } from '../../../../../platform/configuration/test/common/testConfigurationService.js';
import { IEnvironmentService } from '../../../../../platform/environment/common/environment.js';
import { FileService } from '../../../../../platform/files/common/fileService.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { InMemoryFileSystemProvider } from '../../../../../platform/files/common/inMemoryFilesystemProvider.js';
import { TestInstantiationService } from '../../../../../platform/instantiation/test/common/instantiationServiceMock.js';
import { ILogService, NullLogService } from '../../../../../platform/log/common/log.js';
import { ISecretStorageService } from '../../../../../platform/secrets/common/secrets.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { IStorageService } from '../../../../../platform/storage/common/storage.js';
import { IWorkspaceContextService } from '../../../../../platform/workspace/common/workspace.js';
import { IPathService } from '../../../../services/path/common/pathService.js';
import { TestStorageService } from '../../../../test/common/workbenchTestServices.js';
import { IAnyAgentIdentityChange, IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';
import { AgentPermissionsService } from '../../browser/agentPermissionsService.js';

suite('CI-312: can the list of protected locations be read', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	teardown(() => resetCurrentAnyAgentAccountForTests());

	/** `start` makes the service again over the same storage, like a restart. */
	async function setup(s: Pick<DisposableStore, 'add'>) {
		setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa');
		const files = s.add(new FileService(new NullLogService()));
		s.add(files.registerProvider(Schemas.file, s.add(new InMemoryFileSystemProvider())));
		await files.writeFile(URI.file('/p/Vault/plan.txt'), VSBuffer.fromString('x'));
		await files.writeFile(URI.file('/p/Other/plan.txt'), VSBuffer.fromString('x'));
		const storage = s.add(new TestStorageService());
		const start = (secrets: ISecretStorageService) => {
			const inst = s.add(new TestInstantiationService());
			inst.stub(IFileService, files);
			inst.stub(ILogService, new NullLogService());
			inst.stub(IStorageService, storage);
			inst.stub(ISecretStorageService, secrets);
			inst.stub(IConfigurationService, new TestConfigurationService());
			inst.stub(IPathService, { userHome: (o?: { preferLocal: boolean }) => o?.preferLocal ? URI.file('/home/u') : Promise.resolve(URI.file('/home/u')) } as unknown as IPathService);
			inst.stub(IAnyAgentIdentityService, { identityState: 'resolving', identity: undefined, onDidChangeIdentity: s.add(new Emitter<IAnyAgentIdentityChange>()).event } as unknown as IAnyAgentIdentityService);
			inst.stub(IWorkspaceContextService, { getWorkspace: () => ({ folders: [] }) } as unknown as IWorkspaceContextService);
			inst.stub(IEnvironmentService, { userRoamingDataHome: URI.file('/home/u/appdata/User') } as unknown as IEnvironmentService);
			return s.add(inst.createInstance(AgentPermissionsService));
		};
		const secrets = new TestSecretStorageService();
		const first = start(secrets);
		const protect = async () => {
			assert.strictEqual(await first.addEntry('/p/Vault'), '');
			assert.strictEqual(await first.addEntry('/p/Other'), '');
		};
		/** The same secrets, with one changed: `change` gets the key of a secret and its value. */
		const changed = (change: (key: string, value: string | undefined) => string | undefined) => {
			const copy = new TestSecretStorageService();
			const get = async (key: string) => change(key, await secrets.get(key) ?? await copy.get(key));
			return new Proxy(copy, { get: (t, name) => name === 'get' ? get : typeof Reflect.get(t, name) === 'function' ? Reflect.get(t, name).bind(t) : Reflect.get(t, name) }) as ISecretStorageService;
		};
		return { start, secrets, first, protect, changed };
	}
	const HEX = /^[0-9a-f]{64}$/;

	test('no entries: readable, whatever the secret storage does', async () => {
		const { start, first } = await setup(store);
		assert.strictEqual(await first.protectedListReadable(), true);
		const broken = new Proxy(new TestSecretStorageService(), { get: (t, name) => name === 'get' ? async () => { throw new Error('locked'); } : Reflect.get(t, name) }) as ISecretStorageService;
		assert.strictEqual(await start(broken).protectedListReadable(), true);
	});

	test('the normal state, also after a restart', async () => {
		const { start, secrets, first, protect } = await setup(store);
		await protect();
		assert.strictEqual(await first.protectedListReadable(), true);
		assert.strictEqual(await start(secrets).protectedListReadable(), true);
	});

	test('everything secret is lost', async () => {
		const { start, protect } = await setup(store);
		await protect();
		assert.strictEqual(await start(new TestSecretStorageService()).protectedListReadable(), false);
	});

	test('only the key is lost: a new one is made, and that is noticed', async () => {
		const { start, protect, changed } = await setup(store);
		await protect();
		let replaced = 0;
		const service = start(changed((_key, value) => value && HEX.test(value) ? (replaced++, 'ab'.repeat(32)) : value));
		assert.strictEqual(await service.protectedListReadable(), false);
		assert.ok(replaced);
	});

	test('the key cannot be read', async () => {
		const { start, protect, changed } = await setup(store);
		await protect();
		assert.strictEqual(await start(changed((_key, value) => { if (value && HEX.test(value)) { throw new Error('locked'); } return value; })).protectedListReadable(), false);
	});

	test('one entry without its path', async () => {
		const { start, protect, changed } = await setup(store);
		await protect();
		let cut = 0;
		const service = start(changed((_key, value) => {
			if (!value?.startsWith('{')) { return value; }
			cut++;
			return JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(value)).slice(1)));
		}));
		assert.strictEqual(await service.protectedListReadable(), false);
		assert.ok(cut);
	});
});
