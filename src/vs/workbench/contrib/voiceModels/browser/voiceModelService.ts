/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IRequestService, asJson, asText } from '../../../../platform/request/common/request.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { ALIYUN_PROVIDER_ID, getDefaultBaseUrl, IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { describeVoiceModelError, getVoiceProviderOption, isRetiredGeminiModelId, RETIRED_GEMINI_REPLACEMENT_MODEL_ID, IResolvedTimedModel, ITimedTranscribeOptions, ITimedTranscribeResult, ITranscribeAudioOptions, IVoiceModel, IVoiceModelService, ITranscribeResult, VOICE_PROVIDER_CATALOG, VoiceModelProvider } from '../common/voiceModel.js';
import { needsSegmentedTranscription, planTranscriptionSegments, SURELY_SHORT_BYTES, transcribeSegments } from '../common/longAudioTranscription.js';
import { ASR_SAMPLE_RATE } from '../common/wavAudio.js';
import { decodeAudioTo16kMono } from './subtitleExtractor.js';
import { buildTimedTranscriptionPrompt, getTimedTranscriptionPlan, ISubtitleSegment, normalizeSegments, parseSubtitleJson } from '../common/subtitles.js';
import { CancellationError } from '../../../../base/common/errors.js';
import { accountStorageKey, hasCurrentAnyAgentAccount } from '../../customModules/common/anyagentAccountData.js';

/** Subset of the Gemini `generateContent` response that transcription reads. */
interface IGeminiGenerateContentResponse {
	candidates?: Array<{
		content?: {
			parts?: Array<{ text?: string }>;
		};
	}>;
}

/** Upload file name matching the blob type (OpenAI infers the format from the extension). */
function audioFileNameFor(blob: Blob): string {
	const type = (blob.type || '').toLowerCase();
	const ext = type.includes('wav') ? 'wav' : type.includes('mpeg') || type.includes('mp3') ? 'mp3' : type.includes('mp4') || type.includes('m4a') || type.includes('aac') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
	return `audio.${ext}`;
}

/** Subset of an OpenAI-compatible `verbose_json` / `diarized_json` transcription response. */
interface IOpenAITimedTranscriptionResponse {
	text?: string;
	language?: string;
	segments?: Array<{ start?: number; end?: number; text?: string }>;
}

const STORAGE_KEY_MODELS = 'workbench.voiceModels.models';
const STORAGE_KEY_ACTIVE_ID = 'workbench.voiceModels.activeId';
/** Ids of built-in models the user deleted; they are not re-added on load. */
const STORAGE_KEY_REMOVED_BUILTINS = 'workbench.voiceModels.removedBuiltIns';

/** UI-180: the built-in model that is active on first run (cheapest current Gemini). */
const DEFAULT_ACTIVE_ID = 'gemini-2.5-flash-lite-voice';

const DEFAULT_MODELS: IVoiceModel[] = [
	{
		id: DEFAULT_ACTIVE_ID,
		name: 'Google Gemini 2.5 Flash-Lite',
		provider: 'gemini',
		modelId: 'gemini-2.5-flash-lite',
		isBuiltIn: true,
		isDefault: true,
		createdAt: 1718000000000,
		connectionStatus: 'unverified'
	},
	{
		id: 'gemini-2.5-flash-voice',
		name: 'Google Gemini 2.5 Flash',
		provider: 'gemini',
		modelId: 'gemini-2.5-flash',
		isBuiltIn: true,
		isDefault: false,
		createdAt: 1718000000001,
		connectionStatus: 'unverified'
	},
	{
		id: 'aliyun-qwen3-asr-flash-us-voice',
		name: 'Alibaba Cloud Qwen3 ASR Flash (US region)',
		provider: 'aliyun',
		modelId: 'qwen3-asr-flash-us',
		isBuiltIn: true,
		isDefault: false,
		createdAt: 1718000000003,
		connectionStatus: 'unverified'
	},
	{
		id: 'openai-whisper-1-voice',
		name: 'OpenAI Whisper (whisper-1)',
		provider: 'openai',
		modelId: 'whisper-1',
		isBuiltIn: true,
		isDefault: false,
		createdAt: 1718000000002,
		connectionStatus: 'unverified'
	}
];

/** UI-180: retired built-ins (Google shut these Gemini models down) and the built-in that replaces each one. */
const RETIRED_BUILTIN_REPLACEMENTS: Readonly<Record<string, string>> = {
	'gemini-1.5-flash-voice': DEFAULT_ACTIVE_ID,
	'gemini-2.0-flash-voice': 'gemini-2.5-flash-voice'
};

/** UI-180: "Gemini 1.5 Flash", "gemini-2.0-flash-lite", ... in a model name become the replacement model's name. */
function migratedGeminiName(name: string): string {
	return name.replace(/gemini[\s-]*(1\.5|2\.0)([\s-]*(flash|pro)(-?(lite|8b|exp|\d+))*)?/ig, 'Gemini 2.5 Flash-Lite');
}

export interface IVoiceModelMigration {
	readonly models: IVoiceModel[];
	readonly removedBuiltIns: Set<string>;
	/** The active id after migration (unchanged unless it pointed to a retired built-in). */
	readonly activeId: string | undefined;
	readonly changed: boolean;
}

/**
 * UI-180: moves saved voice models off retired Gemini ids and merges in the current built-ins.
 * - A retired built-in is dropped; its replacement built-in is added like any built-in. If the user had deleted
 *   the retired built-in, its replacement counts as deleted too.
 * - A user-added model with a retired Gemini id keeps its id and settings; its model id becomes Gemini 2.5 Flash-Lite.
 * - A built-in is not added again when a model with the same provider and model id is already saved (no duplicates).
 * - An active retired built-in becomes the Gemini 2.5 Flash-Lite model. Running it again changes nothing.
 */
export function migrateVoiceModels(saved: readonly IVoiceModel[], removedBuiltInsIn: ReadonlySet<string>, savedActive: string | undefined): IVoiceModelMigration {
	let changed = false;
	const removedBuiltIns = new Set(removedBuiltInsIn);
	for (const [oldId, newId] of Object.entries(RETIRED_BUILTIN_REPLACEMENTS)) {
		if (removedBuiltIns.has(oldId) && !removedBuiltIns.has(newId)) {
			removedBuiltIns.add(newId);
			changed = true;
		}
	}

	let activeWasRetired = false;
	const models: IVoiceModel[] = [];
	for (const m of saved) {
		if (Object.prototype.hasOwnProperty.call(RETIRED_BUILTIN_REPLACEMENTS, m.id)) {
			changed = true;
			activeWasRetired ||= m.id === savedActive;
			continue;
		}
		if (m.provider === 'gemini' && isRetiredGeminiModelId(m.modelId)) {
			changed = true;
			models.push({
				...m,
				name: migratedGeminiName(m.name),
				modelId: RETIRED_GEMINI_REPLACEMENT_MODEL_ID,
				connectionStatus: 'unverified',
				connectionMessage: undefined,
				lastVerifiedAt: undefined
			});
			continue;
		}
		models.push(m);
	}
	if (savedActive && Object.prototype.hasOwnProperty.call(RETIRED_BUILTIN_REPLACEMENTS, savedActive)) {
		activeWasRetired = true;
	}

	for (const def of DEFAULT_MODELS) {
		if (removedBuiltIns.has(def.id) || models.some(m => m.id === def.id || (m.provider === def.provider && m.modelId === def.modelId))) {
			continue;
		}
		models.push({ ...def, isDefault: false });
		// a new built-in added to an existing list is a change only when the list already existed
		changed ||= saved.length > 0;
	}

	let activeId = savedActive;
	if (activeWasRetired) {
		const target = models.find(m => m.id === DEFAULT_ACTIVE_ID)
			?? models.find(m => m.provider === 'gemini' && m.modelId === RETIRED_GEMINI_REPLACEMENT_MODEL_ID)
			?? models.find(m => m.isDefault)
			?? models[0];
		activeId = target?.id;
		changed = true;
	}
	if (changed && activeId) {
		for (let i = 0; i < models.length; i++) {
			if (!!models[i].isDefault !== (models[i].id === activeId)) {
				models[i] = { ...models[i], isDefault: models[i].id === activeId };
			}
		}
	}
	return { models, removedBuiltIns, activeId, changed };
}

export class VoiceModelService extends Disposable implements IVoiceModelService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeVoiceModels = this._register(new Emitter<void>());
	readonly onDidChangeVoiceModels: Event<void> = this._onDidChangeVoiceModels.event;

	private readonly _onDidChangeActiveVoiceModel = this._register(new Emitter<IVoiceModel | undefined>());
	readonly onDidChangeActiveVoiceModel: Event<IVoiceModel | undefined> = this._onDidChangeActiveVoiceModel.event;

	private _models: IVoiceModel[] = [];
	private _activeModelId: string = '';
	private readonly requestService: IRequestService;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@IAgentCredentialService private readonly agentCredentialService: IAgentCredentialService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService
	) {
		super();

		this.requestService = new RequestChannelClient(this.mainProcessService.getChannel('request'));

		this._loadModels();

		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			// CI-115: only changes from elsewhere (another window). Our own writes fire this synchronously, and reloading
			// between the models write and the active-id write put the previous active model back.
			if (!e.external) {
				return;
			}
			if (e.key === accountStorageKey(STORAGE_KEY_MODELS, this.storageService) || e.key === accountStorageKey(STORAGE_KEY_ACTIVE_ID, this.storageService) || e.key === accountStorageKey(STORAGE_KEY_REMOVED_BUILTINS, this.storageService)) {
				this._loadModels();
				this._onDidChangeVoiceModels.fire();
			}
		}));
	}

	private _loadModels(): void {
		const raw = this.storageService.get(accountStorageKey(STORAGE_KEY_MODELS, this.storageService), StorageScope.PROFILE);
		let savedModels: IVoiceModel[] = [];
		if (raw) {
			try {
				savedModels = JSON.parse(raw);
			} catch (e) {
				console.error('[VoiceModelService] Failed to parse stored voice models', e);
			}
		}

		const removedBuiltIns = this._getRemovedBuiltIns();

		if (savedModels.length === 0 && removedBuiltIns.size === 0) {
			this._models = DEFAULT_MODELS.map(def => ({ ...def }));
			this._activeModelId = DEFAULT_ACTIVE_ID;
			// CI-187: the defaults are only written for a signed-in account (nothing is stored for "signed out")
			if (hasCurrentAnyAgentAccount(this.storageService)) {
				this._saveModels();
			}
			return;
		}

		// UI-180: retired Gemini models move to Gemini 2.5; built-ins are added unless the user deleted them
		const savedActive = this.storageService.get(accountStorageKey(STORAGE_KEY_ACTIVE_ID, this.storageService), StorageScope.PROFILE);
		const migration = migrateVoiceModels(savedModels, removedBuiltIns, savedActive);
		this._models = migration.models;
		if (migration.activeId && this._models.some(m => m.id === migration.activeId)) {
			this._activeModelId = migration.activeId;
		} else {
			const defActive = this._models.find(m => m.isDefault) || this._models[0];
			this._activeModelId = defActive?.id || '';
		}
		if (migration.changed && hasCurrentAnyAgentAccount(this.storageService)) {
			if (migration.removedBuiltIns.size !== removedBuiltIns.size) {
				this.storageService.store(accountStorageKey(STORAGE_KEY_REMOVED_BUILTINS, this.storageService), JSON.stringify([...migration.removedBuiltIns]), StorageScope.PROFILE, StorageTarget.USER);
			}
			this._saveModels();
		}
	}

	private _getRemovedBuiltIns(): Set<string> {
		try {
			const ids = JSON.parse(this.storageService.get(accountStorageKey(STORAGE_KEY_REMOVED_BUILTINS, this.storageService), StorageScope.PROFILE) || '[]');
			return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
		} catch {
			return new Set();
		}
	}

	private _saveModels(): void {
		// CI-115: the active id first, so a reader triggered by the models write already sees the new active model
		this.storageService.store(
			accountStorageKey(STORAGE_KEY_ACTIVE_ID, this.storageService),
			this._activeModelId,
			StorageScope.PROFILE,
			StorageTarget.USER
		);
		this.storageService.store(
			accountStorageKey(STORAGE_KEY_MODELS, this.storageService),
			JSON.stringify(this._models),
			StorageScope.PROFILE,
			StorageTarget.USER
		);
	}

	async getVoiceModels(): Promise<IVoiceModel[]> {
		return [...this._models];
	}

	async getActiveVoiceModel(): Promise<IVoiceModel | undefined> {
		let model = this._models.find(m => m.id === this._activeModelId);
		if (!model && this._models.length > 0) {
			model = this._models[0];
			this._activeModelId = model.id;
			this._saveModels();
		}
		return model;
	}

	async setActiveVoiceModel(id: string): Promise<void> {
		const model = this._models.find(m => m.id === id);
		if (!model) {
			throw new Error(`Voice model with id ${id} not found.`);
		}

		this._activeModelId = id;
		this._models = this._models.map(m => ({
			...m,
			isDefault: m.id === id
		}));

		this._saveModels();
		this._onDidChangeActiveVoiceModel.fire(model);
		this._onDidChangeVoiceModels.fire();
	}

	async addVoiceModel(modelData: Omit<IVoiceModel, 'id' | 'createdAt'>): Promise<IVoiceModel> {
		const newModel: IVoiceModel = {
			...modelData,
			id: generateUuid(),
			createdAt: Date.now(),
			connectionStatus: 'unverified'
		};

		if (newModel.isDefault) {
			this._models = this._models.map(m => ({ ...m, isDefault: false }));
			this._activeModelId = newModel.id;
		}

		this._models.push(newModel);
		this._saveModels();
		this._onDidChangeVoiceModels.fire();
		return newModel;
	}

	async updateVoiceModel(model: IVoiceModel): Promise<void> {
		const index = this._models.findIndex(m => m.id === model.id);
		if (index === -1) {
			throw new Error(`Voice model with id ${model.id} not found.`);
		}

		if (model.isDefault) {
			this._models = this._models.map(m => ({
				...m,
				isDefault: m.id === model.id
			}));
			this._activeModelId = model.id;
		}

		this._models[index] = { ...model };
		this._saveModels();
		this._onDidChangeVoiceModels.fire();
	}

	async removeVoiceModel(id: string): Promise<void> {
		const index = this._models.findIndex(m => m.id === id);
		if (index === -1) {
			return;
		}

		const [removed] = this._models.splice(index, 1);
		if (removed.isBuiltIn || DEFAULT_MODELS.some(def => def.id === id)) {
			const removedBuiltIns = this._getRemovedBuiltIns();
			removedBuiltIns.add(id);
			this.storageService.store(accountStorageKey(STORAGE_KEY_REMOVED_BUILTINS, this.storageService), JSON.stringify([...removedBuiltIns]), StorageScope.PROFILE, StorageTarget.USER);
		}
		if (this._activeModelId === id) {
			const nextActive = this._models.find(m => m.isDefault) || this._models[0];
			this._activeModelId = nextActive ? nextActive.id : '';
		}

		this._saveModels();
		this._onDidChangeVoiceModels.fire();
	}

	/** OpenAI-compatible base URL for an Alibaba Cloud model: own endpoint, else the linked / first Aliyun credential's region endpoint. */
	private async _resolveAliyunBaseUrl(model: IVoiceModel): Promise<string> {
		if (model.customUrl?.trim()) {
			return model.customUrl.trim().replace(/\/+$/, '');
		}
		const creds = await this.agentCredentialService.getCredentials();
		const cred = (model.credentialId ? creds.find(c => c.id === model.credentialId) : undefined)
			?? creds.find(c => c.providerId === ALIYUN_PROVIDER_ID && c.isEnabled !== false);
		return (cred?.customUrl?.trim() || getDefaultBaseUrl(ALIYUN_PROVIDER_ID)).replace(/\/+$/, '');
	}

	private async resolveApiKey(model: IVoiceModel): Promise<string | undefined> {
		// 1. Direct API key on the voice model
		if (model.apiKey && model.apiKey.trim()) {
			return model.apiKey.trim();
		}

		// 2. Linked credential from AgentCredentialService
		if (model.credentialId) {
			const credKey = await this.agentCredentialService.getApiKey(model.credentialId);
			if (credKey && credKey.trim()) {
				return credKey.trim();
			}
		}

		// 3. Fallback: match by provider in AgentCredentialService
		const allCreds = await this.agentCredentialService.getCredentials();
		const matchingCred = allCreds.find(c => (c.providerId === model.provider || (model.provider === 'gemini' && c.providerId === 'google')) && c.isEnabled !== false);
		if (matchingCred) {
			const credKey = await this.agentCredentialService.getApiKey(matchingCred.id);
			if (credKey && credKey.trim()) {
				return credKey.trim();
			}
		}

		// 4. Special fallback for Gemini / Google provider
		if (model.provider === 'gemini') {
			const geminiCred = allCreds.find(c => c.providerId === 'gemini' || c.providerId === 'google');
			if (geminiCred) {
				const credKey = await this.agentCredentialService.getApiKey(geminiCred.id);
				if (credKey && credKey.trim()) {
					return credKey.trim();
				}
			}
		}

		// 5. Special fallback for OpenAI provider
		if (model.provider === 'openai') {
			const openaiCred = allCreds.find(c => c.providerId === 'openai');
			if (openaiCred) {
				const credKey = await this.agentCredentialService.getApiKey(openaiCred.id);
				if (credKey && credKey.trim()) {
					return credKey.trim();
				}
			}
		}

		// 6. Check environment variables
		if (typeof process !== 'undefined' && process.env) {
			if (model.provider === 'gemini') {
				const envKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
				if (envKey && envKey.trim()) {
					return envKey.trim();
				}
			} else if (model.provider === 'openai') {
				const envKey = process.env.OPENAI_API_KEY;
				if (envKey && envKey.trim()) {
					return envKey.trim();
				}
			}
		}

		return undefined;
	}

	async hasKey(model: IVoiceModel): Promise<boolean> {
		return model.provider === 'custom' || !!await this.resolveApiKey(model);
	}

	async testVoiceModel(model: IVoiceModel): Promise<{ success: boolean; message: string }> {
		const res = await this._testVoiceModel(model);
		if (res.success || res.message === describeVoiceModelError(res.message)) {
			return res;
		}
		// UI-180: the same plain sentence + original error as a failed transcription
		const message = describeVoiceModelError(res.message);
		await this._updateModelStatus(model.id, 'error', message);
		return { success: false, message };
	}

	private async _testVoiceModel(model: IVoiceModel): Promise<{ success: boolean; message: string }> {
		const apiKey = await this.resolveApiKey(model);
		if (!apiKey && model.provider !== 'custom') {
			const res = {
				success: false,
				message: `No API key configured for ${model.name}. Click the red error status to enter an API key, or add a key under AI LLM Providers.`
			};
			await this._updateModelStatus(model.id, 'error', res.message);
			return res;
		}

		try {
			if (model.provider === 'gemini') {
				const cleanModel = model.modelId || RETIRED_GEMINI_REPLACEMENT_MODEL_ID;
				const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;
				const body = JSON.stringify({
					contents: [{
						parts: [{ text: 'Respond with "Voice Model Ready" if you can hear this audio service test.' }]
					}]
				});

				const response = await this.requestService.request({
					type: 'POST',
					url: endpoint,
					headers: { 'Content-Type': 'application/json' },
					data: body,
					timeout: 10000,
					callSite: 'voiceModelService.testVoiceModel'
				}, CancellationToken.None);

				if (response.res.statusCode === 200) {
					const msg = `Successfully connected to Google Gemini (${cleanModel}). Voice transcription is ready.`;
					await this._updateModelStatus(model.id, 'connected', msg);
					return { success: true, message: msg };
				} else {
					const errorText = await asText(response) || '';
					let detail = errorText;
					try {
						const parsed = JSON.parse(errorText);
						detail = parsed.error?.message || detail;
					} catch { }
					const msg = `Google Gemini Error (${response.res.statusCode}): ${detail}`;
					await this._updateModelStatus(model.id, 'error', msg);
					return { success: false, message: msg };
				}
			} else if (model.provider === 'openai') {
				const endpoint = (model.customUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/models';
				const response = await this.requestService.request({
					type: 'GET',
					url: endpoint,
					headers: {
						'Authorization': `Bearer ${apiKey}`
					},
					timeout: 10000,
					callSite: 'voiceModelService.testVoiceModel'
				}, CancellationToken.None);

				if (response.res.statusCode === 200) {
					const msg = `Successfully connected to OpenAI Whisper endpoint.`;
					await this._updateModelStatus(model.id, 'connected', msg);
					return { success: true, message: msg };
				} else {
					const errorText = await asText(response) || '';
					const msg = `OpenAI Error (${response.res.statusCode}): ${errorText.slice(0, 200)}`;
					await this._updateModelStatus(model.id, 'error', msg);
					return { success: false, message: msg };
				}
			} else if (model.provider === 'aliyun') {
				const baseUrl = await this._resolveAliyunBaseUrl(model);
				const response = await this.requestService.request({
					type: 'GET',
					url: `${baseUrl}/models`,
					headers: { 'Authorization': `Bearer ${apiKey}` },
					timeout: 10000,
					callSite: 'voiceModelService.testVoiceModel'
				}, CancellationToken.None);

				if (response.res.statusCode === 200) {
					const data = await asJson<{ data?: { id: string }[] }>(response);
					const ids = (data?.data ?? []).map(m => m.id);
					if (ids.length > 0 && !ids.includes(model.modelId)) {
						const available = ids.filter(id => id.includes('asr')).join(', ') || 'none';
						const msg = `Model '${model.modelId}' is not available for this key's region (${baseUrl}). Speech models available: ${available}.`;
						await this._updateModelStatus(model.id, 'error', msg);
						return { success: false, message: msg };
					}
					const msg = `Successfully connected to Alibaba Cloud Model Studio (${model.modelId}).`;
					await this._updateModelStatus(model.id, 'connected', msg);
					return { success: true, message: msg };
				} else {
					const errorText = await asText(response) || '';
					const msg = `Alibaba Cloud Error (${response.res.statusCode}): ${errorText.slice(0, 200)}`;
					await this._updateModelStatus(model.id, 'error', msg);
					return { success: false, message: msg };
				}
			} else {
				// Custom STT endpoint test
				const endpoint = model.customUrl || 'http://localhost:8000';
				const response = await this.requestService.request({
					type: 'GET',
					url: endpoint,
					headers: apiKey ? { 'Authorization': `Bearer ${apiKey}` } : {},
					timeout: 5000,
					callSite: 'voiceModelService.testVoiceModel'
				}, CancellationToken.None);

				if (response.res.statusCode && response.res.statusCode < 400) {
					const msg = `Custom STT service responded with HTTP ${response.res.statusCode}.`;
					await this._updateModelStatus(model.id, 'connected', msg);
					return { success: true, message: msg };
				} else {
					const msg = `Custom STT endpoint returned HTTP ${response.res.statusCode}.`;
					await this._updateModelStatus(model.id, 'error', msg);
					return { success: false, message: msg };
				}
			}
		} catch (err) {
			const msg = `Connection failed: ${(err as Error).message || String(err)}`;
			await this._updateModelStatus(model.id, 'error', msg);
			return { success: false, message: msg };
		}
	}

	private async _updateModelStatus(id: string, status: 'connected' | 'error', message: string): Promise<void> {
		const index = this._models.findIndex(m => m.id === id);
		if (index !== -1) {
			this._models[index] = {
				...this._models[index],
				connectionStatus: status,
				connectionMessage: message,
				lastVerifiedAt: Date.now()
			};
			this._saveModels();
			this._onDidChangeVoiceModels.fire();
		}
	}

	async transcribeAudio(audioBlob: Blob, options: ITranscribeAudioOptions = {}): Promise<ITranscribeResult> {
		const result = await this._transcribeAudio(audioBlob, options);
		// UI-180: "model not found / retired" gets a plain sentence first; the original error stays below it
		return result.error ? { ...result, error: describeVoiceModelError(result.error) } : result;
	}

	private async _transcribeAudio(audioBlob: Blob, options: ITranscribeAudioOptions): Promise<ITranscribeResult> {
		const activeModel = await this.getActiveVoiceModel();
		if (!activeModel) {
			return { text: '', error: 'No voice model configured. Please configure a Voice Model in Settings.' };
		}

		const apiKey = await this.resolveApiKey(activeModel);
		if (!apiKey && activeModel.provider !== 'custom') {
			return {
				text: '',
				error: `Missing API Key for voice model "${activeModel.name}". Please link an API credential or configure a key in Settings -> Voice & Audio Models.`
			};
		}

		const token = options.token ?? CancellationToken.None;
		// UI-121: a long recording is split into parts of at most a minute (the APIs take ~3 minutes per request at most)
		const pcm = audioBlob.size > SURELY_SHORT_BYTES ? await this.decodeAudio(audioBlob) : undefined;
		if (pcm && needsSegmentedTranscription(pcm.length / ASR_SAMPLE_RATE, audioBlob.size)) {
			const ranges = planTranscriptionSegments(pcm, ASR_SAMPLE_RATE);
			const result = await transcribeSegments(pcm, ASR_SAMPLE_RATE, ranges, clip => this.transcribeClip(clip, activeModel, apiKey, token), { onProgress: options.onProgress, token });
			return { ...result, modelUsed: result.modelUsed ?? activeModel.name };
		}
		return this.transcribeClip(audioBlob, activeModel, apiKey, token);
	}

	/** 16 kHz mono samples of a recording, or undefined when it cannot be decoded (it is then sent as recorded). */
	protected async decodeAudio(audioBlob: Blob): Promise<Float32Array | undefined> {
		try {
			return await decodeAudioTo16kMono(await audioBlob.arrayBuffer());
		} catch (err) {
			console.warn('[VoiceModelService] Could not decode the recording; sending it in one request.', err);
			return undefined;
		}
	}

	/** One transcription request with `model`; errors come back as `error`, never thrown. */
	protected async transcribeClip(audioBlob: Blob, model: IVoiceModel, apiKey: string | undefined, token: CancellationToken): Promise<ITranscribeResult> {
		try {
			if (model.provider === 'gemini') {
				return await this._transcribeWithGemini(audioBlob, model, apiKey || '', token);
			} else if (model.provider === 'openai') {
				return await this._transcribeWithWhisper(audioBlob, model, apiKey || '', token);
			} else if (model.provider === 'aliyun') {
				return await this._transcribeWithAliyun(audioBlob, model, apiKey || '', token);
			} else {
				return await this._transcribeWithCustom(audioBlob, model, apiKey, token);
			}
		} catch (err) {
			if (token.isCancellationRequested) {
				throw new CancellationError();
			}
			console.error('[VoiceModelService] Transcription error:', err);
			return {
				text: '',
				error: (err as Error).message || String(err),
				modelUsed: model.name
			};
		}
	}

	private async _transcribeWithGemini(audioBlob: Blob, model: IVoiceModel, apiKey: string, token: CancellationToken = CancellationToken.None): Promise<ITranscribeResult> {
		const arrayBuffer = await audioBlob.arrayBuffer();
		const base64Audio = this._arrayBufferToBase64(arrayBuffer);
		const mimeType = audioBlob.type || 'audio/webm';
		const cleanModel = model.modelId || RETIRED_GEMINI_REPLACEMENT_MODEL_ID;

		const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;

		const payload = {
			contents: [
				{
					role: 'user',
					parts: [
						{
							inline_data: {
								mime_type: mimeType,
								data: base64Audio
							}
						},
						{
							text: 'Transcribe this spoken audio verbatim in its original spoken language (e.g. Chinese, English, etc.). Output ONLY the transcribed plain text without any markdown bold/italic, punctuation explanations, timestamps, commentary, or quotes.'
						}
					]
				}
			],
			generationConfig: {
				temperature: 0.0,
				candidateCount: 1
			}
		};

		const response = await this.requestService.request({
			type: 'POST',
			url: endpoint,
			headers: { 'Content-Type': 'application/json' },
			data: JSON.stringify(payload),
			timeout: 60000,
			callSite: 'voiceModelService.transcribeWithGemini'
		}, token);

		if (response.res.statusCode !== 200) {
			const errorText = await asText(response) || '';
			let errorMsg = `HTTP ${response.res.statusCode}`;
			try {
				const json = JSON.parse(errorText);
				errorMsg = json.error?.message || errorMsg;
			} catch { }
			return {
				text: '',
				error: `Gemini audio transcription failed: ${errorMsg}`,
				modelUsed: model.name
			};
		}

		const data = await asJson<IGeminiGenerateContentResponse>(response);
		const candidate = data?.candidates?.[0];
		let transcribed = '';
		if (candidate?.content?.parts) {
			for (const part of candidate.content.parts) {
				if (part.text) {
					transcribed += part.text;
				}
			}
		}

		return {
			text: transcribed.trim(),
			modelUsed: model.name
		};
	}

	private async _transcribeWithWhisper(audioBlob: Blob, model: IVoiceModel, apiKey: string, token: CancellationToken = CancellationToken.None): Promise<ITranscribeResult> {
		const endpoint = (model.customUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/audio/transcriptions';

		const formData = new FormData();
		formData.append('file', audioBlob, audioFileNameFor(audioBlob));
		formData.append('model', model.modelId || 'whisper-1');
		if (model.language && model.language !== 'auto') {
			formData.append('language', model.language);
		}
		formData.append('response_format', 'json');
		formData.append('temperature', '0');

		const fetchRes = await this._fetchWithToken(endpoint, {
			method: 'POST',
			headers: {
				'Authorization': `Bearer ${apiKey}`
			},
			body: formData
		}, token);

		if (!fetchRes.ok) {
			const errText = await fetchRes.text();
			let msg = `HTTP ${fetchRes.status}`;
			try {
				const j = JSON.parse(errText);
				msg = j.error?.message || msg;
			} catch { }
			return {
				text: '',
				error: `Whisper transcription failed: ${msg}`,
				modelUsed: model.name
			};
		}

		const resultJson = await fetchRes.json();
		return {
			text: (resultJson.text || '').trim(),
			modelUsed: model.name
		};
	}

	/** Qwen ASR via Model Studio's OpenAI-compatible chat completions (audio passed as a data URI). */
	private async _transcribeWithAliyun(audioBlob: Blob, model: IVoiceModel, apiKey: string, token: CancellationToken = CancellationToken.None): Promise<ITranscribeResult> {
		const baseUrl = await this._resolveAliyunBaseUrl(model);
		const mimeType = audioBlob.type || 'audio/webm';
		const base64Audio = this._arrayBufferToBase64(await audioBlob.arrayBuffer());

		const payload: Record<string, unknown> = {
			model: model.modelId || 'qwen3-asr-flash-us',
			messages: [{
				role: 'user',
				content: [{ type: 'input_audio', input_audio: { data: `data:${mimeType};base64,${base64Audio}` } }]
			}],
			stream: false
		};
		if (model.language && model.language !== 'auto') {
			payload.asr_options = { language: model.language };
		}

		const response = await this.requestService.request({
			type: 'POST',
			url: `${baseUrl}/chat/completions`,
			headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
			data: JSON.stringify(payload),
			timeout: 60000,
			callSite: 'voiceModelService.transcribeWithAliyun'
		}, token);

		if (response.res.statusCode !== 200) {
			const errorText = await asText(response) || '';
			let errorMsg = `HTTP ${response.res.statusCode}`;
			try {
				errorMsg = JSON.parse(errorText).error?.message || errorMsg;
			} catch { }
			return { text: '', error: `Alibaba Cloud transcription failed: ${errorMsg}`, modelUsed: model.name };
		}

		const data = await asJson<{ choices?: { message?: { content?: string } }[] }>(response);
		return { text: (data?.choices?.[0]?.message?.content || '').trim(), modelUsed: model.name };
	}

	private async _transcribeWithCustom(audioBlob: Blob, model: IVoiceModel, apiKey: string | undefined, token: CancellationToken = CancellationToken.None): Promise<ITranscribeResult> {
		const endpoint = model.customUrl || 'http://localhost:8000/v1/audio/transcriptions';

		const formData = new FormData();
		formData.append('file', audioBlob, audioFileNameFor(audioBlob));
		formData.append('model', model.modelId || 'whisper-1');

		const headers: Record<string, string> = {};
		if (apiKey) {
			headers['Authorization'] = `Bearer ${apiKey}`;
		}

		const fetchRes = await this._fetchWithToken(endpoint, {
			method: 'POST',
			headers,
			body: formData
		}, token);

		if (!fetchRes.ok) {
			const errText = await fetchRes.text();
			let detail = errText.slice(0, 200);
			try {
				const j = JSON.parse(errText);
				detail = (typeof j.error === 'string' ? j.error : j.error?.message) || j.message || j.detail || detail;
			} catch { }
			return {
				text: '',
				error: `Custom STT service error (${fetchRes.status}): ${detail}`,
				modelUsed: model.name
			};
		}

		const resultJson = await fetchRes.json();
		return {
			text: (resultJson.text || resultJson.transcription || '').trim(),
			modelUsed: model.name
		};
	}

	async resolveTimedTranscriptionModel(options: ITimedTranscribeOptions): Promise<IResolvedTimedModel | undefined> {
		const model = await this._resolveTimedModel(options);
		return model ? { provider: model.provider, modelId: model.modelId, name: model.name } : undefined;
	}

	/**
	 * The voice model used for subtitles: the active voice model when no provider is given; else a registered model with
	 * the same provider + model id; else an ad-hoc model reusing the credential / endpoint of a registered model of that provider.
	 */
	private async _resolveTimedModel(options: ITimedTranscribeOptions): Promise<IVoiceModel | undefined> {
		const provider = (options.provider || '').trim();
		const modelId = (options.modelId || '').trim();
		const language = options.language?.trim() || undefined;
		if (!provider) {
			const active = await this.getActiveVoiceModel();
			return active ? { ...active, language: language ?? active.language } : undefined;
		}
		if (!VOICE_PROVIDER_CATALOG.some(p => p.id === provider)) {
			return undefined;
		}
		const sameProvider = this._models.filter(m => m.provider === provider);
		const exact = sameProvider.find(m => m.modelId === modelId);
		if (exact) {
			return { ...exact, language: language ?? exact.language };
		}
		const donor = sameProvider.find(m => m.isDefault) ?? sameProvider.find(m => !!(m.apiKey || m.credentialId || m.customUrl)) ?? sameProvider[0];
		const fallbackModelId = modelId || donor?.modelId || getVoiceProviderOption(provider)?.models[0]?.id || '';
		return {
			id: `subtitles:${provider}:${fallbackModelId}`,
			name: `${getVoiceProviderOption(provider)?.label ?? provider} ${fallbackModelId}`,
			provider: provider as VoiceModelProvider,
			modelId: fallbackModelId,
			apiKey: donor?.apiKey,
			credentialId: donor?.credentialId,
			customUrl: donor?.customUrl,
			language: language ?? donor?.language,
			createdAt: 0
		};
	}

	async transcribeTimed(audio: Blob, clipSeconds: number, options: ITimedTranscribeOptions, token: CancellationToken): Promise<ITimedTranscribeResult> {
		const model = await this._resolveTimedModel(options);
		if (!model) {
			return { segments: [], text: '', error: options.provider ? `Unknown subtitle provider "${options.provider}".` : 'No voice model configured. Add one under Settings -> Voice & Audio Models, or choose a provider in the component settings.' };
		}
		const apiKey = await this.resolveApiKey(model);
		if (!apiKey && model.provider !== 'custom') {
			return { segments: [], text: '', error: `Missing API key for ${model.name}. Add a ${getVoiceProviderOption(model.provider)?.label ?? model.provider} key under AI LLM Providers or link one in Voice & Audio Models.`, modelUsed: model.name };
		}
		if (token.isCancellationRequested) {
			throw new CancellationError();
		}
		const plan = getTimedTranscriptionPlan(model.provider, model.modelId);
		try {
			if (plan.strategy === 'utterances') {
				let res: ITranscribeResult;
				if (model.provider === 'aliyun') {
					res = await this._transcribeWithAliyun(audio, model, apiKey || '', token);
				} else if (model.provider === 'gemini') {
					res = await this._transcribeWithGemini(audio, model, apiKey || '', token);
				} else {
					res = await this._transcribeWithWhisper(audio, model, apiKey || '', token);
				}
				const text = (res.text || '').trim();
				return { segments: text ? [{ start: 0, end: clipSeconds, text }] : [], text, error: res.error, modelUsed: model.name };
			}
			if (plan.strategy === 'native') {
				return await this._transcribeTimedOpenAICompatible(audio, clipSeconds, model, apiKey, token, options.prompt);
			}
			if (model.provider === 'gemini') {
				return await this._transcribeTimedGemini(audio, clipSeconds, model, apiKey || '', token);
			}
			return await this._transcribeTimedAliyunLlm(audio, clipSeconds, model, apiKey || '', token);
		} catch (err) {
			if (err instanceof CancellationError || token.isCancellationRequested) {
				throw new CancellationError();
			}
			return { segments: [], text: '', error: (err as Error).message || String(err), modelUsed: model.name };
		}
	}

	/** OpenAI `whisper-1` (verbose_json + segment granularity), `*-diarize` (diarized_json) or any OpenAI-compatible endpoint. */
	private async _transcribeTimedOpenAICompatible(audio: Blob, clipSeconds: number, model: IVoiceModel, apiKey: string | undefined, token: CancellationToken, prompt?: string): Promise<ITimedTranscribeResult> {
		const endpoint = model.provider === 'custom'
			? (model.customUrl || 'http://localhost:8000/v1/audio/transcriptions')
			: (model.customUrl || 'https://api.openai.com/v1').replace(/\/$/, '') + '/audio/transcriptions';
		const diarize = model.modelId.toLowerCase().includes('diarize');
		const formData = new FormData();
		formData.append('file', audio, audioFileNameFor(audio));
		formData.append('model', model.modelId || 'whisper-1');
		if (model.language && model.language !== 'auto') {
			formData.append('language', model.language);
		}
		if (diarize) {
			formData.append('response_format', 'diarized_json');
			formData.append('chunking_strategy', 'auto');
		} else {
			formData.append('response_format', 'verbose_json');
			formData.append('timestamp_granularities[]', 'segment');
			formData.append('temperature', '0');
			if (prompt) {
				formData.append('prompt', prompt);
			}
		}
		const headers: Record<string, string> = {};
		if (apiKey) {
			headers['Authorization'] = `Bearer ${apiKey}`;
		}
		const abort = new AbortController();
		const listener = token.onCancellationRequested(() => abort.abort());
		try {
			const res = await fetch(endpoint, { method: 'POST', headers, body: formData, signal: abort.signal });
			if (!res.ok) {
				const errText = await res.text();
				let msg = `HTTP ${res.status}`;
				try {
					msg = JSON.parse(errText).error?.message || msg;
				} catch { }
				return { segments: [], text: '', error: `Transcription failed: ${msg}`, modelUsed: model.name };
			}
			const json = await res.json() as IOpenAITimedTranscriptionResponse;
			const text = (json.text || '').trim();
			let segments: ISubtitleSegment[] = normalizeSegments(json.segments ?? [], clipSeconds);
			if (segments.length === 0 && text) {
				segments = [{ start: 0, end: clipSeconds, text }];
			}
			return { segments, text, language: typeof json.language === 'string' ? json.language : undefined, modelUsed: model.name };
		} finally {
			listener.dispose();
		}
	}

	/** Gemini: audio + JSON-mode prompt with a response schema of `[{start, end, text}]`. */
	private async _transcribeTimedGemini(audio: Blob, clipSeconds: number, model: IVoiceModel, apiKey: string, token: CancellationToken): Promise<ITimedTranscribeResult> {
		const base64Audio = this._arrayBufferToBase64(await audio.arrayBuffer());
		const cleanModel = model.modelId || 'gemini-2.5-flash';
		const payload = {
			contents: [{
				role: 'user',
				parts: [
					{ inline_data: { mime_type: audio.type || 'audio/wav', data: base64Audio } },
					{ text: buildTimedTranscriptionPrompt(model.language) }
				]
			}],
			generationConfig: {
				temperature: 0,
				responseMimeType: 'application/json',
				responseSchema: {
					type: 'ARRAY',
					items: {
						type: 'OBJECT',
						properties: { start: { type: 'NUMBER' }, end: { type: 'NUMBER' }, text: { type: 'STRING' } },
						required: ['start', 'end', 'text']
					}
				}
			}
		};
		const response = await this.requestService.request({
			type: 'POST',
			url: `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`,
			headers: { 'Content-Type': 'application/json' },
			data: JSON.stringify(payload),
			timeout: 180000,
			callSite: 'voiceModelService.transcribeTimedGemini'
		}, token);
		if (response.res.statusCode !== 200) {
			const errorText = await asText(response) || '';
			let errorMsg = `HTTP ${response.res.statusCode}`;
			try {
				errorMsg = JSON.parse(errorText).error?.message || errorMsg;
			} catch { }
			return { segments: [], text: '', error: `Gemini subtitle transcription failed: ${errorMsg}`, modelUsed: model.name };
		}
		const data = await asJson<IGeminiGenerateContentResponse>(response);
		const raw = (data?.candidates?.[0]?.content?.parts ?? []).map(p => p.text || '').join('');
		return this._timedResultFromLlmText(raw, clipSeconds, model);
	}

	/** Alibaba audio LLMs (e.g. qwen3.8-omni-flash) through the OpenAI-compatible chat API, asked for JSON timestamps. */
	private async _transcribeTimedAliyunLlm(audio: Blob, clipSeconds: number, model: IVoiceModel, apiKey: string, token: CancellationToken): Promise<ITimedTranscribeResult> {
		const baseUrl = await this._resolveAliyunBaseUrl(model);
		const base64Audio = this._arrayBufferToBase64(await audio.arrayBuffer());
		const payload = {
			model: model.modelId,
			messages: [{
				role: 'user',
				content: [
					{ type: 'input_audio', input_audio: { data: `data:${audio.type || 'audio/wav'};base64,${base64Audio}`, format: 'wav' } },
					{ type: 'text', text: buildTimedTranscriptionPrompt(model.language) }
				]
			}],
			stream: false
		};
		const response = await this.requestService.request({
			type: 'POST',
			url: `${baseUrl}/chat/completions`,
			headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${apiKey}` },
			data: JSON.stringify(payload),
			timeout: 180000,
			callSite: 'voiceModelService.transcribeTimedAliyunLlm'
		}, token);
		if (response.res.statusCode !== 200) {
			const errorText = await asText(response) || '';
			let errorMsg = `HTTP ${response.res.statusCode}`;
			try {
				errorMsg = JSON.parse(errorText).error?.message || errorMsg;
			} catch { }
			return { segments: [], text: '', error: `Alibaba Cloud subtitle transcription failed: ${errorMsg}`, modelUsed: model.name };
		}
		const data = await asJson<{ choices?: { message?: { content?: string } }[] }>(response);
		return this._timedResultFromLlmText(data?.choices?.[0]?.message?.content || '', clipSeconds, model);
	}

	private _timedResultFromLlmText(raw: string, clipSeconds: number, model: IVoiceModel): ITimedTranscribeResult {
		const segments = parseSubtitleJson(raw, clipSeconds);
		if (!segments) {
			return raw.trim()
				? { segments: [], text: raw.trim(), error: `${model.name} did not return valid subtitle JSON: ${raw.trim().slice(0, 160)}`, modelUsed: model.name }
				: { segments: [], text: '', modelUsed: model.name };
		}
		return { segments, text: segments.map(s => s.text).join(' '), modelUsed: model.name };
	}

	/** `fetch` that is aborted when `token` is cancelled. */
	private async _fetchWithToken(url: string, init: RequestInit, token: CancellationToken): Promise<Response> {
		if (token === CancellationToken.None) {
			return fetch(url, init);
		}
		const abort = new AbortController();
		const listener = token.onCancellationRequested(() => abort.abort());
		try {
			return await fetch(url, { ...init, signal: abort.signal });
		} finally {
			listener.dispose();
		}
	}

	private _arrayBufferToBase64(buffer: ArrayBuffer): string {
		let binary = '';
		const bytes = new Uint8Array(buffer);
		const len = bytes.byteLength;
		const chunkSize = 0x8000;
		for (let i = 0; i < len; i += chunkSize) {
			const chunk = bytes.subarray(i, Math.min(i + chunkSize, len));
			binary += String.fromCharCode.apply(null, chunk as unknown as number[]);
		}
		return btoa(binary);
	}
}
