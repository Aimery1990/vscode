/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { VoiceModelService } from '../../browser/voiceModelService.js';

/**
 * CI-115: "Set as Active Default voice model" on Add Voice Model must make the new model the active one, also
 * when an active model was saved before (the service reloads itself on its own storage writes).
 */
suite('VoiceModelService — CI-115 active default on add', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const mainProcessService = { getChannel: () => ({} as IChannel) } as unknown as IMainProcessService;
	const credentials = {} as IAgentCredentialService;
	const create = (storage: InMemoryStorageService) => store.add(new VoiceModelService(storage, credentials, mainProcessService));

	test('a model added with isDefault becomes the active model and is stored as active', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		const before = await service.getActiveVoiceModel();
		assert.strictEqual(before?.id, 'gemini-1.5-flash-voice');

		const added = await service.addVoiceModel({ name: 'Mock STT', provider: 'custom', modelId: 'mock', customUrl: 'http://127.0.0.1:1/stt', isDefault: true });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, added.id);
		assert.strictEqual(storage.get('workbench.voiceModels.activeId', StorageScope.PROFILE), added.id);
		assert.deepStrictEqual((await service.getVoiceModels()).filter(m => m.isDefault).map(m => m.id), [added.id]);

		// a fresh service on the same storage (restart) keeps it
		assert.strictEqual((await create(storage).getActiveVoiceModel())?.id, added.id);
	});

	test('a model added without isDefault leaves the active model alone', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		await service.addVoiceModel({ name: 'Other', provider: 'custom', modelId: 'other', isDefault: false });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'gemini-1.5-flash-voice');
	});

	test('setActiveVoiceModel and updateVoiceModel(isDefault) switch the active model', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		await service.setActiveVoiceModel('openai-whisper-1-voice');
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'openai-whisper-1-voice');
		const gemini2 = (await service.getVoiceModels()).find(m => m.id === 'gemini-2.0-flash-voice')!;
		await service.updateVoiceModel({ ...gemini2, isDefault: true });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'gemini-2.0-flash-voice');
		assert.strictEqual(storage.get('workbench.voiceModels.activeId', StorageScope.PROFILE), 'gemini-2.0-flash-voice');
	});
});
