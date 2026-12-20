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
import { IVoiceModel, ITranscribeResult } from '../../common/voiceModel.js';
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
		assert.strictEqual(before?.id, 'gemini-1.5-flash-voice');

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
		assert.strictEqual(storage.get('workbench.voiceModels.activeId:acct:aaaaaaaaaaaaaaaa', StorageScope.PROFILE), 'gemini-2.0-flash-voice');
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
