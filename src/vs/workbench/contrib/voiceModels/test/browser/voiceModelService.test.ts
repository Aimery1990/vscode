/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IChannel } from '../../../../../base/parts/ipc/common/ipc.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { InMemoryStorageService, StorageScope } from '../../../../../platform/storage/common/storage.js';
import { IAgentCredentialService } from '../../../agentsManager/common/agentsManager.js';
import { VSBuffer } from '../../../../../base/common/buffer.js';
import { migrateVoiceModels, VoiceModelService } from '../../browser/voiceModelService.js';
import { describeVoiceModelError, isRetiredGeminiModelId, isVoiceModelUnavailableError, IVoiceModel, ITranscribeResult, VOICE_MODEL_UNAVAILABLE_MESSAGE } from '../../common/voiceModel.js';
import { resetCurrentAnyAgentAccountForTests, setCurrentAnyAgentAccount } from '../../../customModules/common/anyagentAccountData.js';

/**
 * CI-115: "Set as Active Default voice model" on Add Voice Model must make the new model the active one, also
 * when an active model was saved before (the service reloads itself on its own storage writes).
 */
suite('VoiceModelService — CI-115 active default on add', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const mainProcessService = { getChannel: () => ({} as IChannel) } as unknown as IMainProcessService;
	const credentials = {} as IAgentCredentialService;
	const create = (storage: InMemoryStorageService) => store.add(new VoiceModelService(storage, credentials, mainProcessService));

	test('a model added with isDefault becomes the active model and is stored as active', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		const before = await service.getActiveVoiceModel();
		assert.strictEqual(before?.id, 'gemini-2.5-flash-lite-voice');

		const added = await service.addVoiceModel({ name: 'Mock STT', provider: 'custom', modelId: 'mock', customUrl: 'http://127.0.0.1:1/stt', isDefault: true });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, added.id);
		assert.strictEqual(storage.get('workbench.voiceModels.activeId:acct:aaaaaaaaaaaaaaaa', StorageScope.PROFILE), added.id);
		assert.deepStrictEqual((await service.getVoiceModels()).filter(m => m.isDefault).map(m => m.id), [added.id]);

		// a fresh service on the same storage (restart) keeps it
		assert.strictEqual((await create(storage).getActiveVoiceModel())?.id, added.id);
	});

	test('a model added without isDefault leaves the active model alone', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		await service.addVoiceModel({ name: 'Other', provider: 'custom', modelId: 'other', isDefault: false });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'gemini-2.5-flash-lite-voice');
	});

	test('setActiveVoiceModel and updateVoiceModel(isDefault) switch the active model', async () => {
		const storage = store.add(new InMemoryStorageService());
		const service = create(storage);
		await service.setActiveVoiceModel('openai-whisper-1-voice');
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'openai-whisper-1-voice');
		const gemini25 = (await service.getVoiceModels()).find(m => m.id === 'gemini-2.5-flash-voice')!;
		await service.updateVoiceModel({ ...gemini25, isDefault: true });
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'gemini-2.5-flash-voice');
		assert.strictEqual(storage.get('workbench.voiceModels.activeId:acct:aaaaaaaaaaaaaaaa', StorageScope.PROFILE), 'gemini-2.5-flash-voice');
	});
});

/** UI-121: the service splits a long recording for every provider; decoding and the requests are faked (no network). */
suite('VoiceModelService — UI-121 long recordings', () => {
	// CI-186: AnyAgent global data lives in the signed-in account's folder (accounts/<key>)
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const mainProcessService = { getChannel: () => ({} as IChannel) } as unknown as IMainProcessService;
	const credentials = { getCredentials: async () => [], getApiKey: async () => undefined } as unknown as IAgentCredentialService;

	class FakeService extends VoiceModelService {
		pcm: Float32Array | undefined;
		decoded = 0;
		readonly sent: { type: string; size: number }[] = [];
		/** 1-based request numbers that fail. */
		readonly failRequests = new Set<number>();
		protected override async decodeAudio(): Promise<Float32Array | undefined> {
			this.decoded++;
			return this.pcm;
		}
		protected override async transcribeClip(blob: Blob, model: IVoiceModel): Promise<ITranscribeResult> {
			this.sent.push({ type: blob.type, size: blob.size });
			const n = this.sent.length;
			return this.failRequests.has(n) ? { text: '', error: 'HTTP 500', modelUsed: model.name } : { text: `第${n}段。`, modelUsed: model.name };
		}
	}

	const create = async () => {
		const service = store.add(new FakeService(store.add(new InMemoryStorageService()), credentials, mainProcessService));
		await service.addVoiceModel({ name: 'Fake STT', provider: 'custom', modelId: 'fake', customUrl: 'http://127.0.0.1:1/stt', isDefault: true });
		return service;
	};
	const tone = (seconds: number) => new Float32Array(seconds * 16000).map((_, i) => 0.3 * Math.sin(i / 7));

	test('a 4.5 minute recording is sent as 60 s WAV parts with progress and the texts are joined in order', async () => {
		const service = await create();
		service.pcm = tone(270);
		const progress: [number, number][] = [];
		const res = await service.transcribeAudio(new Blob([new Uint8Array(400_000)], { type: 'audio/webm' }), { onProgress: (d, t) => progress.push([d, t]) });
		assert.strictEqual(service.sent.length, 5);
		assert.ok(service.sent.every(s => s.type === 'audio/wav' && s.size <= 44 + 60 * 16000 * 2));
		assert.strictEqual(res.text, '第1段。第2段。第3段。第4段。第5段。');
		assert.strictEqual(res.error, undefined);
		assert.strictEqual(res.segmentCount, 5);
		assert.deepStrictEqual(progress, [[0, 5], [1, 5], [2, 5], [3, 5], [4, 5], [5, 5]]);
	});

	test('a failed part: the other texts come back with an error naming the part; a passing error is retried', async () => {
		const service = await create();
		service.pcm = tone(150);
		// requests: 1 = part 1, 2 + 3 = part 2 and its retry, 4 = part 3
		service.failRequests.add(2).add(3);
		const res = await service.transcribeAudio(new Blob([new Uint8Array(400_000)]));
		assert.strictEqual(res.text, '第1段。第4段。');
		assert.deepStrictEqual(res.failedSegments, [2]);
		assert.strictEqual(res.error, 'Part 2 of 3 (1:00-2:00) could not be transcribed: HTTP 500. The rest was transcribed.');

		const again = await create();
		again.pcm = tone(150);
		again.failRequests.add(2); // part 2 fails once, its retry works
		const ok = await again.transcribeAudio(new Blob([new Uint8Array(400_000)]));
		assert.strictEqual(ok.error, undefined);
		assert.strictEqual(ok.text, '第1段。第3段。第4段。');
	});

	test('a short recording keeps the single request with the recording as it is', async () => {
		const service = await create();
		service.pcm = tone(40);
		const blob = new Blob([new Uint8Array(400_000)], { type: 'audio/webm' });
		const res = await service.transcribeAudio(blob, { onProgress: () => assert.fail('no progress for one request') });
		assert.deepStrictEqual(service.sent, [{ type: 'audio/webm', size: 400_000 }]);
		assert.strictEqual(res.text, '第1段。');
		// a small recording is not even decoded
		await service.transcribeAudio(new Blob([new Uint8Array(1000)], { type: 'audio/webm' }));
		assert.strictEqual(service.decoded, 1);
		assert.strictEqual(service.sent.length, 2);
	});

	test('a recording that cannot be decoded is sent in one request (as before)', async () => {
		const service = await create();
		service.pcm = undefined;
		await service.transcribeAudio(new Blob([new Uint8Array(400_000)], { type: 'audio/webm' }));
		assert.deepStrictEqual(service.sent.map(s => s.type), ['audio/webm']);
	});
});

/** UI-180: Google retired gemini-1.5-* / gemini-2.0-*; saved voice models move to Gemini 2.5 and the error is explained. */
suite('VoiceModelService — UI-180 retired Gemini voice models', () => {
	setup(() => setCurrentAnyAgentAccount('aaaaaaaaaaaaaaaa'));
	teardown(() => resetCurrentAnyAgentAccountForTests());
	const store = ensureNoDisposablesAreLeakedInTestSuite();
	const KEY_MODELS = 'workbench.voiceModels.models:acct:aaaaaaaaaaaaaaaa';
	const KEY_ACTIVE = 'workbench.voiceModels.activeId:acct:aaaaaaaaaaaaaaaa';
	const KEY_REMOVED = 'workbench.voiceModels.removedBuiltIns:acct:aaaaaaaaaaaaaaaa';
	const mainProcessService = { getChannel: () => ({} as IChannel) } as unknown as IMainProcessService;
	const credentials = { getCredentials: async () => [], getApiKey: async () => undefined } as unknown as IAgentCredentialService;

	/** What 0.x stored: the old built-ins, the 1.5 one active. */
	const OLD_BUILTINS: IVoiceModel[] = [
		{ id: 'gemini-1.5-flash-voice', name: 'Google Gemini 1.5 Flash (Audio STT)', provider: 'gemini', modelId: 'gemini-1.5-flash', isBuiltIn: true, isDefault: true, createdAt: 1718000000000, connectionStatus: 'error', connectionMessage: 'old error' },
		{ id: 'gemini-2.0-flash-voice', name: 'Google Gemini 2.0 Flash (Audio STT)', provider: 'gemini', modelId: 'gemini-2.0-flash', isBuiltIn: true, isDefault: false, createdAt: 1718000000001, connectionStatus: 'unverified' },
		{ id: 'openai-whisper-1-voice', name: 'OpenAI Whisper (whisper-1)', provider: 'openai', modelId: 'whisper-1', isBuiltIn: true, isDefault: false, createdAt: 1718000000002, connectionStatus: 'unverified' }
	];
	const seeded = (models: IVoiceModel[], active: string, removed?: string[]) => {
		const storage = store.add(new InMemoryStorageService());
		storage.store(KEY_MODELS, JSON.stringify(models), StorageScope.PROFILE, 0);
		storage.store(KEY_ACTIVE, active, StorageScope.PROFILE, 0);
		if (removed) {
			storage.store(KEY_REMOVED, JSON.stringify(removed), StorageScope.PROFILE, 0);
		}
		return storage;
	};
	const create = (storage: InMemoryStorageService) => store.add(new VoiceModelService(storage, credentials, mainProcessService));

	test('first run: Gemini 2.5 Flash-Lite is the active built-in; 2.5 Flash, Qwen ASR and Whisper are offered; nothing retired', async () => {
		const service = create(store.add(new InMemoryStorageService()));
		const models = await service.getVoiceModels();
		assert.deepStrictEqual(models.map(m => `${m.provider}:${m.modelId}`), ['gemini:gemini-2.5-flash-lite', 'gemini:gemini-2.5-flash', 'aliyun:qwen3-asr-flash-us', 'openai:whisper-1']);
		const active = await service.getActiveVoiceModel();
		assert.strictEqual(active?.modelId, 'gemini-2.5-flash-lite');
		assert.strictEqual(active?.name, 'Google Gemini 2.5 Flash-Lite');
		assert.ok(models.every(m => !isRetiredGeminiModelId(m.modelId)));
	});

	test('UI-284: a model is ready only when a transcription finds a key for it; an own server needs none', async () => {
		const withKey = (creds: object[], key?: string) => store.add(new VoiceModelService(store.add(new InMemoryStorageService()), { getCredentials: async () => creds, getApiKey: async () => key } as unknown as IAgentCredentialService, mainProcessService));
		const model = (provider: IVoiceModel['provider'], more: Partial<IVoiceModel> = {}): IVoiceModel => ({ id: 'm', name: 'M', provider, modelId: 'x', createdAt: 1, ...more });
		const google = [{ id: 'c', providerId: 'google', isEnabled: true }];
		assert.deepStrictEqual({
			none: await withKey([]).hasKey(model('gemini')),
			own: await withKey([]).hasKey(model('gemini', { apiKey: 'made-up' })),
			linked: await withKey([], 'made-up').hasKey(model('openai', { credentialId: 'c' })),
			sameProvider: await withKey(google, 'made-up').hasKey(model('gemini')),
			emptyAccount: await withKey(google).hasKey(model('gemini')),
			otherProvider: await withKey(google, 'made-up').hasKey(model('openai')),
			server: await withKey([]).hasKey(model('custom'))
		}, { none: false, own: true, linked: true, sameProvider: true, emptyAccount: false, otherProvider: false, server: true });
	});

	test('the old 1.5 built-in that was active becomes the active Gemini 2.5 Flash-Lite; a user-added 1.5 model is migrated', async () => {
		const mine: IVoiceModel = { id: 'my-gemini', name: 'My Gemini 1.5 Flash', provider: 'gemini', modelId: 'gemini-1.5-flash', credentialId: 'cred-1', language: 'zh', createdAt: 5, connectionStatus: 'connected', connectionMessage: 'ok' };
		const custom: IVoiceModel = { id: 'my-custom', name: 'Local Whisper', provider: 'custom', modelId: 'gemini-1.5-flash', customUrl: 'http://127.0.0.1:1', createdAt: 6 };
		const storage = seeded([...OLD_BUILTINS, mine, custom], 'gemini-1.5-flash-voice');
		const service = create(storage);
		const models = await service.getVoiceModels();
		const active = await service.getActiveVoiceModel();
		// the migrated user model already is Gemini 2.5 Flash-Lite, so the new built-in is not added twice and it becomes active
		assert.strictEqual(active?.id, 'my-gemini');
		assert.strictEqual(active?.modelId, 'gemini-2.5-flash-lite');
		assert.strictEqual(models.filter(m => m.provider === 'gemini' && m.modelId === 'gemini-2.5-flash-lite').length, 1);
		assert.ok(models.some(m => m.id === 'gemini-2.5-flash-voice'));
		assert.ok(!models.some(m => m.id === 'gemini-1.5-flash-voice' || m.id === 'gemini-2.0-flash-voice'));
		const migrated = models.find(m => m.id === 'my-gemini')!;
		assert.strictEqual(migrated.modelId, 'gemini-2.5-flash-lite');
		assert.strictEqual(migrated.name, 'My Gemini 2.5 Flash-Lite');
		assert.strictEqual(migrated.credentialId, 'cred-1');
		assert.strictEqual(migrated.language, 'zh');
		assert.strictEqual(migrated.connectionStatus, 'unverified');
		// only Gemini models are migrated; the custom endpoint keeps whatever id it uses
		assert.strictEqual(models.find(m => m.id === 'my-custom')!.modelId, 'gemini-1.5-flash');
		assert.deepStrictEqual(models.filter(m => m.isDefault).map(m => m.id), [active!.id]);
		// written back
		assert.strictEqual(storage.get(KEY_ACTIVE, StorageScope.PROFILE), active!.id);
		assert.ok(!(storage.get(KEY_MODELS, StorageScope.PROFILE) || '').includes('gemini-1.5-flash-voice'));
	});

	test('only the old built-ins saved and the 1.5 one active: the Gemini 2.5 Flash-Lite built-in becomes active', async () => {
		const service = create(seeded(OLD_BUILTINS, 'gemini-1.5-flash-voice'));
		const active = await service.getActiveVoiceModel();
		assert.strictEqual(active?.id, 'gemini-2.5-flash-lite-voice');
		assert.strictEqual(active?.name, 'Google Gemini 2.5 Flash-Lite');
		assert.deepStrictEqual((await service.getVoiceModels()).map(m => m.id).sort(), ['aliyun-qwen3-asr-flash-us-voice', 'gemini-2.5-flash-lite-voice', 'gemini-2.5-flash-voice', 'openai-whisper-1-voice']);
	});

	test('a user-added 1.5 model that was active stays active (same id) on Gemini 2.5 Flash-Lite; Whisper stays active when chosen', async () => {
		const mine: IVoiceModel = { id: 'mine', name: 'gemini-2.0-flash', provider: 'gemini', modelId: 'models/gemini-2.0-flash', createdAt: 5, isDefault: true };
		const service = create(seeded([...OLD_BUILTINS.map(m => ({ ...m, isDefault: false })), mine], 'mine'));
		const active = await service.getActiveVoiceModel();
		assert.strictEqual(active?.id, 'mine');
		assert.strictEqual(active?.modelId, 'gemini-2.5-flash-lite');
		assert.strictEqual(active?.name, 'Gemini 2.5 Flash-Lite');

		const whisper = create(seeded(OLD_BUILTINS, 'openai-whisper-1-voice'));
		assert.strictEqual((await whisper.getActiveVoiceModel())?.id, 'openai-whisper-1-voice');
	});

	test('migration is idempotent: loading again changes nothing and adds no duplicates', async () => {
		const mine: IVoiceModel = { id: 'my-gemini', name: 'My Gemini 1.5 Flash', provider: 'gemini', modelId: 'gemini-1.5-flash', createdAt: 5 };
		const storage = seeded([...OLD_BUILTINS, mine], 'gemini-2.0-flash-voice');
		create(storage);
		const first = storage.get(KEY_MODELS, StorageScope.PROFILE);
		const firstActive = storage.get(KEY_ACTIVE, StorageScope.PROFILE);
		assert.strictEqual(firstActive, 'my-gemini'); // the user's model is now Gemini 2.5 Flash-Lite
		const again = create(storage);
		assert.strictEqual(storage.get(KEY_MODELS, StorageScope.PROFILE), first);
		assert.strictEqual(storage.get(KEY_ACTIVE, StorageScope.PROFILE), firstActive);
		const ids = (await again.getVoiceModels()).map(m => m.id);
		assert.strictEqual(new Set(ids).size, ids.length);
		const keys = (await again.getVoiceModels()).map(m => `${m.provider}:${m.modelId}`);
		assert.strictEqual(new Set(keys).size, keys.length);

		const pure = migrateVoiceModels(JSON.parse(first!), new Set(), firstActive);
		assert.strictEqual(pure.changed, false);
	});

	test('a user who deleted the old 1.5 built-in does not get its 2.5 replacement back', async () => {
		const storage = seeded(OLD_BUILTINS.filter(m => m.id !== 'gemini-1.5-flash-voice'), 'openai-whisper-1-voice', ['gemini-1.5-flash-voice']);
		const service = create(storage);
		const ids = (await service.getVoiceModels()).map(m => m.id);
		assert.ok(!ids.includes('gemini-2.5-flash-lite-voice'));
		assert.ok(ids.includes('gemini-2.5-flash-voice'));
		assert.strictEqual((await service.getActiveVoiceModel())?.id, 'openai-whisper-1-voice');
		assert.ok(JSON.parse(storage.get(KEY_REMOVED, StorageScope.PROFILE)!).includes('gemini-2.5-flash-lite-voice'));
	});

	test('the "model not found" error gets a plain sentence first and keeps the original error unchanged', () => {
		const raw = 'Gemini audio transcription failed: models/gemini-1.5-flash is not found for API version v1beta, or is not supported for generateContent. Call ListModels to see the list of available models and their supported methods.';
		assert.ok(isVoiceModelUnavailableError(raw));
		const shown = describeVoiceModelError(raw);
		assert.strictEqual(shown, `${VOICE_MODEL_UNAVAILABLE_MESSAGE}\nOriginal error: ${raw}`);
		assert.strictEqual(describeVoiceModelError(shown), shown);
		assert.ok(isVoiceModelUnavailableError('OpenAI Error (404): {"error":{"code":"model_not_found"}}'));
		assert.strictEqual(describeVoiceModelError('HTTP 500'), 'HTTP 500');
		assert.strictEqual(describeVoiceModelError('Whisper transcription failed: Incorrect API key provided'), 'Whisper transcription failed: Incorrect API key provided');
	});

	test('a Gemini 404 during dictation comes back as the plain sentence + the raw Gemini error (fake HTTP)', async () => {
		const body = JSON.stringify({ error: { code: 404, message: 'models/gemini-2.5-flash-lite is not found for API version v1beta, or is not supported for generateContent.', status: 'NOT_FOUND' } });
		const urls: string[] = [];
		const channel = {
			call: async (_cmd: string, args: [{ url: string }]) => {
				urls.push(args[0].url);
				return [{ statusCode: 404, headers: {} }, VSBuffer.fromString(body)];
			}
		} as unknown as IChannel;
		const mps = { getChannel: () => channel } as unknown as IMainProcessService;
		const service = store.add(new VoiceModelService(store.add(new InMemoryStorageService()), credentials, mps));
		const active = await service.getActiveVoiceModel();
		await service.updateVoiceModel({ ...active!, apiKey: 'fake-key-for-test' });
		const res = await service.transcribeAudio(new Blob([new Uint8Array(100)], { type: 'audio/webm' }));
		assert.ok(urls[0].includes('/models/gemini-2.5-flash-lite:generateContent'));
		assert.strictEqual(res.error, `${VOICE_MODEL_UNAVAILABLE_MESSAGE}\nOriginal error: Gemini audio transcription failed: models/gemini-2.5-flash-lite is not found for API version v1beta, or is not supported for generateContent.`);

		const tested = await service.testVoiceModel((await service.getActiveVoiceModel())!);
		assert.strictEqual(tested.success, false);
		assert.ok(tested.message.startsWith(VOICE_MODEL_UNAVAILABLE_MESSAGE + '\nOriginal error: Google Gemini Error (404): models/gemini-2.5-flash-lite is not found'));
	});
});
