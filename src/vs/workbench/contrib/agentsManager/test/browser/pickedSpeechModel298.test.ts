/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { encodeBase64, VSBuffer } from '../../../../../base/common/buffer.js';
import { Event } from '../../../../../base/common/event.js';
import { IRequestOptions } from '../../../../../base/parts/request/common/request.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IMainProcessService } from '../../../../../platform/ipc/common/mainProcessService.js';
import { TestSecretStorageService } from '../../../../../platform/secrets/test/common/testSecretStorageService.js';
import { InMemoryStorageService, StorageScope, StorageTarget } from '../../../../../platform/storage/common/storage.js';
import { IAnyAgentIdentityService } from '../../../accountManagement/common/anyagentIdentity.js';
import { accountSecretKey, accountStorageKey } from '../../../customModules/common/anyagentAccountData.js';
import { AgentCredentialService } from '../../browser/agentCredentialService.js';
import { getGlobalSpeechModel } from '../../common/agentsManager.js';
import { wrapPcmInWav } from '../../common/qwenTts.js';
import { speechModelGroups, standardSpeechModel, ttsAccountOf } from '../../common/ttsProviderOptions.js';

/* CI-298: speech uses exactly the picked model and account; when that does not work, it stops and says so. */
suite('CI-298 speech: the picked model and account only', () => {
	const store = ensureNoDisposablesAreLeakedInTestSuite();

	const KEY = 'sk-test/KEY+1';
	const CREDS = [
		{ id: 'oai', name: 'My OpenAI', providerId: 'openai', isEnabled: true },
		{ id: 'own', name: 'Own', providerId: 'custom-openai', customUrl: 'http://127.0.0.1:9/v1/chat/completions', isEnabled: true },
		{ id: 'gem', name: 'My Gemini', providerId: 'gemini', isEnabled: true },
		{ id: 'us', name: 'Ali US', providerId: 'aliyun', customUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1', isEnabled: true },
		{ id: 'sg', name: 'Ali SG', providerId: 'aliyun', customUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', isEnabled: true },
		{ id: 'off', name: 'Old OpenAI', providerId: 'openai', isEnabled: false }
	];
	const WAV = wrapPcmInWav(new Uint8Array([1, 2, 3, 4]));
	type Reply = { status: number; body: string | Uint8Array };

	const newStorage = (creds: object[]) => {
		const storage = store.add(new InMemoryStorageService());
		storage.store(accountStorageKey('workbench.agentsManager.credentials', storage), JSON.stringify(creds), StorageScope.PROFILE, StorageTarget.USER);
		return storage;
	};
	async function service(reply: (r: IRequestOptions) => Reply, creds: object[] = CREDS, storage = newStorage(creds)) {
		const secrets = new TestSecretStorageService();
		for (const c of CREDS) {
			await secrets.set(`${accountSecretKey('credential', storage)}:${c.id}`, KEY);
		}
		const sent: IRequestOptions[] = [];
		const channel = {
			call: async (_command: string, args: [IRequestOptions]) => {
				sent.push(args[0]);
				const r = reply(args[0]);
				return [{ statusCode: r.status, headers: {} }, typeof r.body === 'string' ? VSBuffer.fromString(r.body) : VSBuffer.wrap(r.body)];
			}
		};
		const s = store.add(new AgentCredentialService(storage, secrets,
			{ onDidChangeIdentity: Event.None, identity: undefined } as unknown as IAnyAgentIdentityService,
			{ getChannel: () => channel } as unknown as IMainProcessService));
		return { s, sent };
	}

	const works = (r: IRequestOptions): Reply => r.url!.includes('google')
		? { status: 200, body: JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'audio/L16;rate=24000', data: encodeBase64(VSBuffer.wrap(new Uint8Array([1, 2, 3, 4]))) } }] } }] }) }
		: r.url!.includes('aigc') ? { status: 200, body: JSON.stringify({ output: { audio: { url: 'https://oss.example/a.wav' } } }) }
			: { status: 200, body: WAV };

	test('a working picked model sends the request from before CI-298, once', async () => {
		// the requests as the code before CI-298 sent them, written out
		const json = { 'Content-Type': 'application/json' };
		const auth = { ...json, 'Authorization': `Bearer ${KEY}` };
		const post = (url: string, headers: object, body: object, service: string) => ({ type: 'POST', url, headers, data: JSON.stringify(body), timeout: 60000, callSite: `agentCredentialService.synthesizeSpeech.${service}` });
		const speechConfig = { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Puck' } } };

		const openai = await service(works);
		const o = await openai.s.synthesizeSpeech({ text: ' Hi ', modelId: 'tts-1-hd', credentialId: 'oai', providerId: 'openai', format: 'opus', voice: 'Nova' });
		assert.deepStrictEqual([o.success, o.mimeType, o.format, o.audioBuffer && [...o.audioBuffer]], [true, 'audio/opus', 'opus', [...WAV]]);
		assert.strictEqual(JSON.stringify(openai.sent), JSON.stringify([post('https://api.openai.com/v1/audio/speech', auth, { model: 'tts-1-hd', input: 'Hi', voice: 'nova', response_format: 'opus' }, 'openai')]));

		const own = await service(works);
		assert.ok((await own.s.synthesizeSpeech({ text: 'Hi', modelId: 'kokoro', credentialId: 'own', providerId: 'custom-openai', voice: 'af_sky' })).success);
		assert.strictEqual(JSON.stringify(own.sent), JSON.stringify([post('http://127.0.0.1:9/v1/audio/speech', auth, { model: 'kokoro', input: 'Hi', voice: 'af_sky', response_format: 'mp3' }, 'openai')]));

		const gemini = await service(works);
		const g = await gemini.s.synthesizeSpeech({ text: 'Hi', modelId: 'models/gemini-2.5-pro-preview-tts', credentialId: 'gem', providerId: 'gemini', voice: 'puck' });
		assert.deepStrictEqual([g.success, g.mimeType, g.format, g.audioBuffer && [...g.audioBuffer]], [true, 'audio/wav', 'wav', [...WAV]]);
		assert.strictEqual(JSON.stringify(gemini.sent), JSON.stringify([post(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro-preview-tts:generateContent?key=${KEY}`, json, { contents: [{ parts: [{ text: 'Hi' }] }], generationConfig: { responseModalities: ['AUDIO'], speechConfig } }, 'gemini')]));

		// only the provider is named: its only account
		const qwen = await service(works, CREDS.filter(c => c.id !== 'us'));
		const q = await qwen.s.synthesizeSpeech({ text: 'Hi', modelId: 'qwen3-tts-flash', providerId: 'aliyun', voice: 'cherry', language: 'english' });
		assert.deepStrictEqual([q.success, q.format, q.audioBuffer && [...q.audioBuffer]], [true, 'wav', [...WAV]]);
		assert.strictEqual(JSON.stringify(qwen.sent), JSON.stringify([
			post('https://dashscope-intl.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation', auth, { model: 'qwen3-tts-flash', input: { text: 'Hi', voice: 'Cherry', language_type: 'English' } }, 'aliyun'),
			{ type: 'GET', url: 'https://oss.example/a.wav', timeout: 60000, callSite: 'agentCredentialService.synthesizeSpeech.aliyun' }
		]));
	});

	test('a picked model that fails: one request, no other model, the complete answer of the service without the key', async () => {
		const raw = JSON.stringify({ error: { message: `no such model ${KEY} ${encodeURIComponent(KEY)} ${'x'.repeat(5000)}END` } });
		const shown = raw.split(KEY).join('[key]').split(encodeURIComponent(KEY)).join('[key]');
		for (const [credentialId, modelId] of [['oai', 'gpt-4o'], ['own', 'gemini-2.5-flash-preview-tts'], ['gem', 'gemini-2.0-flash'], ['gem', 'tts-1'], ['sg', 'qwen3-tts-flash'], ['sg', 'tts-1']]) {
			const { s, sent } = await service(() => ({ status: 404, body: raw }));
			const r = await s.synthesizeSpeech({ text: 'Hi', modelId, credentialId });
			assert.strictEqual(r.success, false);
			assert.strictEqual(sent.length, 1, `${credentialId} ${modelId}`);
			assert.ok(`${sent[0].url} ${sent[0].data}`.includes(modelId), 'the picked model was asked');
			const [sentence, ...rest] = r.error!.split('\n');
			assert.ok(sentence.includes(modelId), sentence);
			assert.strictEqual(rest.join('\n'), `Original error: HTTP 404 ${shown}`);
		}
	});

	test('an answer without audio and a broken connection stop as well', async () => {
		for (const [credentialId, modelId, body] of [['oai', 'tts-1', ''], ['gem', 'gemini-2.5-flash-preview-tts', '{"candidates":[]}'], ['gem', 'gemini-2.5-flash-preview-tts', 'not json']]) {
			const { s, sent } = await service(() => ({ status: 200, body }));
			const r = await s.synthesizeSpeech({ text: 'Hi', modelId, credentialId });
			assert.deepStrictEqual([r.success, sent.length, r.error!.split('\n')[1]], [false, 1, `Original error: HTTP 200 ${body || '(empty answer)'}`]);
		}
		const { s, sent } = await service(r => { throw new Error(`connect ECONNREFUSED ${r.url}`); });
		const r = await s.synthesizeSpeech({ text: 'Hi', modelId: 'gemini-2.5-flash-preview-tts', credentialId: 'gem' });
		assert.strictEqual(sent.length, 1);
		assert.ok(!r.success && /^The speech request to the account 'My Gemini' failed\.\nOriginal error: connect ECONNREFUSED /.test(r.error!) && !r.error!.includes(KEY), r.error);
	});

	test('a missing or disabled account, no account that fits, or no model: an error that says so and no request', async () => {
		const { s, sent } = await service(works);
		const error = async (o: { modelId?: string; credentialId?: string; providerId?: string }) => (await s.synthesizeSpeech({ text: 'Hi', ...o })).error;
		assert.match((await error({ modelId: 'tts-1', credentialId: 'gone', providerId: 'openai' }))!, /'gone'\) was not found/);
		assert.match((await error({ modelId: 'tts-1', credentialId: 'off', providerId: 'openai' }))!, /^The account Old OpenAI is switched off\. Switch it on under Settings > AI LLM Providers, or pick another speech model\.$/);
		assert.match((await error({ modelId: 'tts-1', providerId: 'nobody' }))!, /no enabled account for the picked provider 'nobody'/);
		assert.match((await error({ modelId: 'kokoro' }))!, /No account is picked for the speech model 'kokoro'/);
		assert.match((await error({ modelId: 'qwen3-tts-flash', credentialId: 'us' }))!, /US \(Virginia\) region/);
		for (const modelId of [undefined, '', '  ']) {
			assert.match((await error({ modelId, credentialId: 'oai', providerId: 'openai' }))!, /^No speech model is picked\. Pick a speech model/);
		}
		assert.strictEqual(sent.length, 0);

		const onlyOther = await service(works, [CREDS[1]]);
		assert.ok(!(await onlyOther.s.synthesizeSpeech({ text: 'Hi', modelId: 'tts-1' })).success);
		assert.strictEqual(onlyOther.sent.length, 0, 'not just any enabled account');
	});

	test('no account on the card: the Default Model\'s one of that provider, else the only enabled one, else a message; never a switched-off one', async () => {
		const ask = async (creds: object[], providerId: string, modelId: string, def?: string) => {
			const { s, sent } = await service(works, creds);
			if (def) {
				s.setDefaultModel({ providerId: def === 'gem' ? 'gemini' : 'openai', modelId: 'chat', credentialId: def });
			}
			const r = await s.synthesizeSpeech({ text: 'Hi', modelId, providerId });
			return { r, key: (sent[0]?.headers?.['Authorization'] as string | undefined), sent: sent.length };
		};
		const second = { id: 'oai2', name: 'Work OpenAI', providerId: 'openai', isEnabled: true };
		assert.ok((await ask(CREDS, 'openai', 'tts-1')).r.success, 'the switched-off one does not count');
		const several = await ask([...CREDS, second], 'openai', 'tts-1');
		assert.deepStrictEqual([several.r.error, several.sent], ['Several accounts of the provider \'openai\' are switched on: My OpenAI, Work OpenAI. Pick one of them on the card at \'AI Model\'.', 0]);
		assert.strictEqual((await ask([...CREDS, second], 'openai', 'tts-1', 'gem')).r.success, false, 'a Default Model of another provider does not help');
		assert.ok((await ask([...CREDS, second], 'openai', 'tts-1', 'oai')).r.success);
		assert.match((await ask(CREDS, 'aliyun', 'qwen3-tts-flash')).r.error!, /Ali US, Ali SG/);
		assert.match((await ask(CREDS.filter(c => c.id === 'off'), 'openai', 'tts-1')).r.error!, /no enabled account/);
		const creds = [...CREDS, second];
		assert.strictEqual(ttsAccountOf(creds, 'openai', { providerId: 'openai', modelId: 'chat', credentialId: 'oai2' }).account, second);
		assert.strictEqual(ttsAccountOf(creds, 'openai', { providerId: 'openai', modelId: 'chat', credentialId: 'off' }).account, undefined);
	});

	test('a stored voice the provider does not have: a message with its voices and no request; no voice: the first one', async () => {
		for (const [credentialId, modelId, first] of [['oai', 'tts-1', 'alloy'], ['gem', 'gemini-x-tts', 'Kore'], ['sg', 'qwen3-tts-flash', 'Cherry']]) {
			const { s, sent } = await service(works);
			const bad = await s.synthesizeSpeech({ text: 'Hi', modelId, credentialId, voice: 'Nobody' });
			assert.ok(bad.error!.startsWith(`The voice 'Nobody' does not exist for the speech model '${modelId}'. Pick one of its voices: ${first}, `), bad.error);
			assert.strictEqual(sent.length, 0);
			assert.ok((await s.synthesizeSpeech({ text: 'Hi', modelId, credentialId })).success);
			assert.ok(String(sent[0].data).includes(`"${first}"`));
		}
	});

	const STANDARD = { providerId: 'aliyun', modelId: 'qwen3-tts-flash', credentialId: 'sg', voice: 'Cherry' };
	const PICK = { providerId: 'aliyun', modelId: 'qwen3-tts-flash', credentialId: 'sg', voice: 'Serena' };

	test('Speech Model setting: the last pick counts at once, survives a restart, and "Not set" stays not set', async () => {
		const storage = newStorage(CREDS);
		const key = accountStorageKey('workbench.agentsManager.speechModel', storage);
		const { s } = await service(works, CREDS, storage);
		assert.deepStrictEqual([s.getSpeechModel(), getGlobalSpeechModel()], [STANDARD, STANDARD], 'never touched: the standard one');
		s.setDefaultModel({ providerId: 'openai', modelId: 'gpt-x', credentialId: 'oai' });
		s.setDefaultSpeechModel({ providerId: 'openai', modelId: 'tts-1', credentialId: 'oai' });
		s.setDefaultSpeechModel(PICK);
		assert.deepStrictEqual([s.getSpeechModel(), getGlobalSpeechModel()], [PICK, PICK]);
		assert.strictEqual(storage.get(key, StorageScope.PROFILE), '{"providerId":"aliyun","modelId":"qwen3-tts-flash","credentialId":"sg","voice":"Serena"}');
		assert.strictEqual(s.getDefaultModel()?.modelId, 'gpt-x', 'the Default Model is another setting');
		assert.deepStrictEqual((await service(works, CREDS, storage)).s.getSpeechModel(), PICK, 'after a restart');
		s.setDefaultSpeechModel(undefined);
		assert.strictEqual(s.getSpeechModel(), undefined);
		assert.strictEqual((await service(works, CREDS, storage)).s.getSpeechModel(), undefined, 'after a restart');
		assert.strictEqual(s.getDefaultModel()?.modelId, 'gpt-x');
	});

	test('Speech Model setting: the standard one needs exactly one Alibaba Cloud account that can speak', () => {
		const [us, sg] = [CREDS[3], CREDS[4]];
		const id = (creds: typeof CREDS) => standardSpeechModel(creds)?.credentialId;
		assert.deepStrictEqual([id(CREDS), id([us]), id([]), id([us, { ...sg, isEnabled: false }]), id([sg, { ...sg, id: 'sg2' }]), id([{ ...sg, isEnabled: false }, { ...sg, id: 'sg2' }])],
			['sg', undefined, undefined, 'sg', undefined, 'sg2']);
	});

	test('Speech Model setting: a switched-off standard account is named, and nothing is sent', async () => {
		const creds = CREDS.map(c => c.id === 'sg' ? { ...c, isEnabled: false } : c);
		const { s, sent } = await service(works, creds);
		const speech = s.getSpeechModel()!;
		const r = await s.synthesizeSpeech({ text: 'hi', modelId: speech.modelId, providerId: speech.providerId, credentialId: speech.credentialId, voice: speech.voice });
		assert.deepStrictEqual([r.success, r.error?.startsWith('The account Ali SG is switched off.'), sent.length], [false, true, 0]);
	});

	test('Speech Model setting: an old pick on a key is moved once and removed there; "Not set" does not bring it back', async () => {
		const old = CREDS.map(c => c.id === 'gem' ? { ...c, speechModel: 'gemini-x-tts' } : c.id === 'off' ? { ...c, speechModel: 'tts-1' } : c);
		const storage = newStorage(old);
		const credentials = () => storage.get(accountStorageKey('workbench.agentsManager.credentials', storage), StorageScope.PROFILE)!;
		const { s } = await service(works, old, storage);
		assert.deepStrictEqual(s.getSpeechModel(), { providerId: 'gemini', modelId: 'gemini-x-tts', credentialId: 'gem' });
		assert.deepStrictEqual(JSON.parse(credentials()), CREDS);
		s.setDefaultSpeechModel(undefined);
		// an older version of the program writes the field again
		storage.store(accountStorageKey('workbench.agentsManager.credentials', storage), JSON.stringify(old), StorageScope.PROFILE, StorageTarget.USER);
		assert.strictEqual((await service(works, old, storage)).s.getSpeechModel(), undefined);
		assert.ok(!credentials().includes('speechModel'));
	});

	test('Speech Model setting: the list has all models of the enabled accounts, and always the pick', () => {
		const creds = [{ id: 'a', name: 'A', providerId: 'custom-openai', cachedModels: ['voice-x', 'gpu-llm'] }, { id: 'b', name: 'B', providerId: 'openai', isEnabled: false, cachedModels: ['tts-1'] }];
		const list = (current?: { providerId: string; modelId: string; credentialId?: string }) => speechModelGroups(creds, current).map(g => [g.label, g.models.map(m => (m.selected ? '*' : '') + m.label)]);
		assert.deepStrictEqual(list(), [['A (custom-openai)', ['gpu-llm', 'voice-x']]]);
		assert.deepStrictEqual(list({ providerId: 'custom-openai', modelId: 'voice-x', credentialId: 'a' }), [['A (custom-openai)', ['gpu-llm', '*voice-x']]]);
		assert.deepStrictEqual(list({ providerId: 'openai', modelId: 'tts-1', credentialId: 'b' })[0], ['Picked now', ['*tts-1 (its account B is switched off)']]);
	});
});
