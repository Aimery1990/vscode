/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { streamToBuffer, decodeBase64 } from '../../../../base/common/buffer.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { ALIYUN_PROVIDER_ID, getDefaultBaseUrl, IAgentCredential, IAgentCredentialService, IAgentModelReference, IPromptHistoryMessage, IPromptResult, ISpeechModelReference, setGlobalDefaultModel, setGlobalSpeechModelReader } from '../common/agentsManager.js';
import { IRequestService, asJson, asText } from '../../../../platform/request/common/request.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { disposableTimeout } from '../../../../base/common/async.js';
import { createLlmAdapter } from '../../aiAgent/browser/llmProviders/createLlmAdapter.js';
import { LlmHttpError, RefusedError } from '../../aiAgent/browser/llmProviders/llmHttp.js';
import { cutMiddle } from '../../aiAgent/common/orchestration/textParts.js';
import { noAnswerMessage, refusedByError, ReplyEnd } from '../../aiAgent/common/replyEnd.js';
import { setCardThinkingKeys } from '../../aiAgent/common/cardThinking.js';
import { isThinkingKnown } from '../../aiAgent/common/agentEffort.js';
import type { AgentEffort, IAgentLoopProvider } from '../../aiAgent/common/agentLoop.js';
import { levelsFromModelList } from '../../aiAgent/common/thinkingLevels.js';
import { thinkingEndpointKey, thinkingMemory } from '../../aiAgent/common/thinkingMemory.js';
import { aliyunCredentialBaseUrl, QwenTtsHttp, qwenTtsCredentialError, speechServiceError, synthesizeQwenSpeech, wrapPcmInWav } from '../common/qwenTts.js';
import { standardSpeechModel, ttsAccountOf, ttsVoicesFor, unknownTtsVoiceMessage } from '../common/ttsProviderOptions.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { accountSecretKey, accountStorageKey } from '../../customModules/common/anyagentAccountData.js';

/**
 * Loose shapes of the provider REST payloads this service reads and writes.
 * Every response field is optional because providers differ; these are
 * compile-time descriptions only.
 */
interface IProviderModelListResponse {
	models?: Array<{ name: string; model: string; id: string }>;
	data?: Array<{ id: string }>;
}

interface IProviderContentPart {
	type?: string;
	text?: string;
	content?: string;
	thought?: boolean;
	inlineData?: { data?: string; mimeType?: string };
}

interface IProviderGenerateResponse {
	model?: string;
	status?: string;
	choices?: Array<{
		text?: string;
		finish_reason?: string;
		message?: { content?: string | Array<string | IProviderContentPart> };
	}>;
	usage?: { completion_tokens?: number; completion_tokens_details?: { reasoning_tokens?: number } };
	output_text?: string;
	output?: Array<{ type?: string; text?: string; content?: IProviderContentPart[] }>;
	incomplete_details?: { reason?: string };
	candidates?: Array<{ content?: { parts?: IProviderContentPart[] } }>;
	content?: IProviderContentPart[];
}

interface IChatMessagePayload {
	role: string;
	content: string;
}

interface IChatCompletionPayload {
	model: string;
	messages: IChatMessagePayload[];
	max_tokens?: number;
	max_completion_tokens?: number;
	reasoning_effort?: string;
}

/** CI-273: the longest one prompt with a thinking strength may take. */
const THINKING_PROMPT_LIMIT_MS = 30 * 60_000;

function redactKey(text: string, key: string): string {
	return key ? text.split(key).join('[key]') : text;
}

/** The model a request goes to: named in its body, or in its address (Gemini). */
function modelOfRequest(url: string, body: string): string {
	return String((JSON.parse(body) as { model?: unknown }).model ?? /\/models\/([^:?]+)/.exec(url)?.[1] ?? '');
}

export class AgentCredentialService extends Disposable implements IAgentCredentialService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeCredentials = this._register(new Emitter<void>());
	readonly onDidChangeCredentials: Event<void> = this._onDidChangeCredentials.event;

	private readonly _onDidChangeDefaultModel = this._register(new Emitter<void>());
	readonly onDidChangeDefaultModel: Event<void> = this._onDidChangeDefaultModel.event;

	private _credentials: IAgentCredential[] = [];
	private _defaultModel: IAgentModelReference | undefined;
	private activeUserEmail: string = '';
	private _userResolved = false;
	private readonly initializationPromise: Promise<void>;
	private readonly requestService: IRequestService;

	constructor(
		@IStorageService private readonly storageService: IStorageService,
		@ISecretStorageService private readonly secretStorageService: ISecretStorageService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@IMainProcessService private readonly mainProcessService: IMainProcessService
	) {
		super();

		this.requestService = new RequestChannelClient(this.mainProcessService.getChannel('request'));

		this._register(this.storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			if (e.key === this.credentialsStorageKey) {
				this._loadCredentials();
				this._loadDefaultModel();
				this._onDidChangeCredentials.fire();
			} else if (e.key === this.defaultModelStorageKey) {
				this._loadDefaultModel();
			}
		}));

		// CI-244 (ANYAG-1004, audit C15): who is signed in comes from the one identity service (no own scan of the
		// sign-in providers); the stored data itself is keyed by the window's account (accountStorageKey)
		this._register(this.identityService.onDidChangeIdentity(() => this.updateActiveUser()));
		this.updateActiveUser();
		this.initializationPromise = Promise.resolve();
		setGlobalSpeechModelReader(() => this.getSpeechModel());
		setCardThinkingKeys(() => this._credentials);
		this._register(thinkingMemory.onDidPickModel(credentialId => { void this.readThinkingLevels(credentialId); }));
	}

	private updateActiveUser(): void {
		const newUserIdentifier = this.identityService.identity?.email ?? '';
		// The first time always loads: signed out, '' equals the initial value and the stored credentials were never read
		if (newUserIdentifier !== this.activeUserEmail || !this._userResolved) {
			this._userResolved = true;
			this.activeUserEmail = newUserIdentifier;
			this._loadCredentials();
			this._loadDefaultModel();
			this._onDidChangeCredentials.fire();
		}
	}

	private get defaultModelStorageKey(): string {
		return accountStorageKey('workbench.agentsManager.defaultModel', this.storageService); // CI-186
	}

	private _loadDefaultModel(): void {
		let ref: IAgentModelReference | undefined;
		try {
			const parsed = JSON.parse(this.storageService.get(this.defaultModelStorageKey, StorageScope.PROFILE) || 'null');
			if (parsed && typeof parsed.providerId === 'string' && typeof parsed.modelId === 'string') {
				ref = { providerId: parsed.providerId, modelId: parsed.modelId, credentialId: typeof parsed.credentialId === 'string' ? parsed.credentialId : undefined };
			}
		} catch {
			ref = undefined;
		}
		this._applyDefaultModel(ref);
	}

	/** Publishes the stored Default Model, ignoring it while its credential is missing or disabled. */
	private _applyDefaultModel(stored: IAgentModelReference | undefined): void {
		const usable = stored && this._credentials.some(c => c.isEnabled !== false && (stored.credentialId ? c.id === stored.credentialId : c.providerId === stored.providerId))
			? stored : undefined;
		const changed = JSON.stringify(usable) !== JSON.stringify(this._defaultModel);
		this._defaultModel = usable;
		setGlobalDefaultModel(usable);
		if (changed) {
			this._onDidChangeDefaultModel.fire();
		}
	}

	getDefaultModel(): IAgentModelReference | undefined {
		return this._defaultModel;
	}

	setDefaultModel(ref: IAgentModelReference | undefined): void {
		if (ref) {
			this.storageService.store(this.defaultModelStorageKey, JSON.stringify(ref), StorageScope.PROFILE, StorageTarget.USER);
		} else {
			this.storageService.remove(this.defaultModelStorageKey, StorageScope.PROFILE);
		}
		this._applyDefaultModel(ref);
	}

	private get speechModelStorageKey(): string {
		return accountStorageKey('workbench.agentsManager.speechModel', this.storageService);
	}

	/** Read from the storage every time: the last pick counts at once, in every window. */
	getSpeechModel(): ISpeechModelReference | undefined {
		const stored = this.storageService.get(this.speechModelStorageKey, StorageScope.PROFILE);
		if (stored === undefined) {
			return standardSpeechModel(this._credentials);
		}
		try {
			const p = JSON.parse(stored || 'null');
			const text = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
			const providerId = text(p?.providerId), modelId = text(p?.modelId), credentialId = text(p?.credentialId), voice = text(p?.voice);
			return providerId && modelId ? { providerId, modelId, ...(credentialId ? { credentialId } : {}), ...(voice ? { voice } : {}) } : undefined;
		} catch {
			return undefined;
		}
	}

	setDefaultSpeechModel(ref: ISpeechModelReference | undefined): void {
		// "Not set" is stored as null, so that neither the standard one nor an old pick on a key (moveOldSpeechModel) comes back
		this.storageService.store(this.speechModelStorageKey, JSON.stringify(ref ?? null), StorageScope.PROFILE, StorageTarget.USER);
	}

	/** CI-298: an older version kept the pick as a field of a key. It is moved to the setting once and removed from the keys. */
	private moveOldSpeechModel(): void {
		const old = this._credentials.map(c => (c as IAgentCredential & { speechModel?: unknown }).speechModel);
		if (old.every(m => m === undefined)) {
			return;
		}
		const has = (i: number) => typeof old[i] === 'string' && !!(old[i] as string).trim();
		const enabled = this._credentials.findIndex((c, i) => has(i) && c.isEnabled !== false);
		const from = enabled >= 0 ? enabled : this._credentials.findIndex((_c, i) => has(i));
		if (from >= 0 && this.storageService.get(this.speechModelStorageKey, StorageScope.PROFILE) === undefined) {
			const cred = this._credentials[from];
			this.setDefaultSpeechModel({ providerId: cred.providerId, modelId: (old[from] as string).trim(), credentialId: cred.id });
		}
		this._credentials = this._credentials.map(c => {
			const rest: IAgentCredential & { speechModel?: unknown } = { ...c };
			delete rest.speechModel;
			return rest;
		});
		this.storageService.store(this.credentialsStorageKey, JSON.stringify(this._credentials), StorageScope.PROFILE, StorageTarget.USER);
	}

	private get credentialsStorageKey(): string {
		return accountStorageKey('workbench.agentsManager.credentials', this.storageService); // CI-186
	}

	/** CI-186: the secret of an AI key, kept per signed-in account. */
	private _secretKey(id: string): string {
		return `${accountSecretKey('credential', this.storageService)}:${id}`;
	}

	private _loadCredentials(): void {
		// CI-186: the lists the old app kept per e-mail are copied to the account key at sign-in (anyagentAccountMigration.ts)
		const raw = this.storageService.get(this.credentialsStorageKey, StorageScope.PROFILE);
		if (raw) {
			try {
				this._credentials = JSON.parse(raw) as IAgentCredential[];
				this.moveOldSpeechModel();
				return;
			} catch (e) {
				console.error('Failed to parse stored credentials', e);
			}
		}
		this._credentials = [];
	}

	private _saveCredentials(): void {
		this.storageService.store(
			this.credentialsStorageKey,
			JSON.stringify(this._credentials),
			StorageScope.PROFILE,
			StorageTarget.USER
		);
		this._loadDefaultModel();
	}

	async getCredentials(): Promise<IAgentCredential[]> {
		await this.initializationPromise;
		return [...this._credentials];
	}

	async addCredential(name: string, providerId: string, apiKey: string, customUrl?: string): Promise<IAgentCredential> {
		await this.initializationPromise;
		const id = generateUuid();
		const credential: IAgentCredential = {
			id,
			name,
			providerId,
			customUrl,
			isEnabled: true,
			connectionStatus: 'unverified',
			createdAt: Date.now()
		};

		this._credentials.push(credential);
		this._saveCredentials();

		// Save the secret API Key securely in SecretStorage
		await this.secretStorageService.set(this._secretKey(id), apiKey);

		// Immediately trigger background refresh to test connection & cache models
		this.refreshCredential(id).catch(err => {
			console.error(`Failed to auto-refresh new credential:`, err);
		});

		this._onDidChangeCredentials.fire();
		return credential;
	}

	async updateCredential(credential: IAgentCredential): Promise<void> {
		await this.initializationPromise;
		const index = this._credentials.findIndex(c => c.id === credential.id);
		if (index !== -1) {
			this._credentials[index] = credential;
			this._saveCredentials();
			this._onDidChangeCredentials.fire();
		}
	}

	async removeCredential(id: string): Promise<void> {
		await this.initializationPromise;
		const index = this._credentials.findIndex(c => c.id === id);
		if (index !== -1) {
			this._credentials.splice(index, 1);
			this._saveCredentials();

			// Delete the secret securely
			await this.secretStorageService.delete(this._secretKey(id));

			this._onDidChangeCredentials.fire();
		}
	}

	async getCredential(id: string): Promise<IAgentCredential | undefined> {
		await this.initializationPromise;
		return this._credentials.find(c => c.id === id);
	}

	async getApiKey(id: string): Promise<string | undefined> {
		await this.initializationPromise;
		return this.secretStorageService.get(this._secretKey(id));
	}

	async fetchModels(providerId: string, apiKey: string, customUrl?: string): Promise<string[]> {
		if (!apiKey) {
			return [];
		}

		let actualProvider = providerId;
		let customUrlVal = customUrl || '';
		if (providerId.startsWith('custom-openai:')) {
			actualProvider = 'custom-openai';
			customUrlVal = providerId.substring('custom-openai:'.length).trim();
		}
		if (actualProvider === ALIYUN_PROVIDER_ID) {
			// Alibaba Cloud Model Studio is OpenAI-compatible; only the default (region) endpoint differs
			actualProvider = 'custom-openai';
			customUrlVal = customUrlVal || getDefaultBaseUrl(ALIYUN_PROVIDER_ID);
		}

		try {
			if (actualProvider === 'gemini') {
				const response = await this.requestService.request({
					type: 'GET',
					url: `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`,
					timeout: 12000,
					callSite: 'agentCredentialService.fetchModels'
				}, CancellationToken.None);

				if (response.res.statusCode !== 200) {
					throw new Error(`HTTP Error ${response.res.statusCode}`);
				}

				const data = await asJson<IProviderModelListResponse>(response);
				if (data && Array.isArray(data.models)) {
					return data.models
						.filter(m => m.name && m.name.startsWith('models/'))
						.map(m => m.name.replace(/^models\//, ''));
				}
			} else if (actualProvider === 'openai') {
				const response = await this.requestService.request({
					type: 'GET',
					url: 'https://api.openai.com/v1/models',
					headers: { 'Authorization': `Bearer ${apiKey}` },
					timeout: 12000,
					callSite: 'agentCredentialService.fetchModels'
				}, CancellationToken.None);

				if (response.res.statusCode !== 200) {
					throw new Error(`HTTP Error ${response.res.statusCode}`);
				}

				const data = await asJson<IProviderModelListResponse>(response);
				if (data && Array.isArray(data.data)) {
					return data.data.map(m => m.id);
				}
			} else if (actualProvider === 'custom-openai') {
				const baseEndpoint = customUrlVal || 'http://localhost:11434/v1';
				const cleanBase = baseEndpoint.replace(/\/chat\/completions\/?$/, '');
				const response = await this.requestService.request({
					type: 'GET',
					url: `${cleanBase}/models`,
					headers: { 'Authorization': `Bearer ${apiKey}` },
					timeout: 12000,
					callSite: 'agentCredentialService.fetchModels'
				}, CancellationToken.None);

				if (response.res.statusCode !== 200) {
					throw new Error(`HTTP Error ${response.res.statusCode}`);
				}

				const data = await asJson<IProviderModelListResponse>(response);
				thinkingMemory.setListed(thinkingEndpointKey(providerId, customUrlVal), levelsFromModelList(data)); // CI-273
				if (data && Array.isArray(data.data)) {
					return data.data.map(m => m.id);
				} else if (data && Array.isArray(data.models)) {
					return data.models.map(m => m.name || m.model || m.id);
				}
			} else if (actualProvider === 'anthropic') {
				const response = await this.requestService.request({
					type: 'GET',
					url: 'https://api.anthropic.com/v1/models',
					headers: {
						'x-api-key': apiKey,
						'anthropic-version': '2023-06-01'
					},
					timeout: 12000,
					callSite: 'agentCredentialService.fetchModels'
				}, CancellationToken.None);

				if (response.res.statusCode !== 200) {
					throw new Error(`HTTP Error ${response.res.statusCode}`);
				}

				const data = await asJson<IProviderModelListResponse>(response);
				thinkingMemory.setListed('anthropic', levelsFromModelList(data)); // CI-273
				if (data && Array.isArray(data.data)) {
					return data.data.map(m => m.id);
				}
			}
		} catch (e) {
			console.error(`Failed to fetch models for provider ${providerId}:`, e);
			throw e;
		}
		return [];
	}

	async refreshCredential(id: string): Promise<void> {
		await this.initializationPromise;
		const cred = this._credentials.find(c => c.id === id);
		if (!cred) {
			return;
		}

		const apiKey = await this.getApiKey(id);
		if (!apiKey) {
			const index = this._credentials.findIndex(c => c.id === id);
			if (index !== -1) {
				this._credentials[index] = {
					...cred,
					connectionStatus: 'error',
					connectionMessage: 'Missing API Key in system keychain.',
					lastVerifiedAt: Date.now()
				};
				this._saveCredentials();
				this._onDidChangeCredentials.fire();
			}
			return;
		}

		let testModel = '';
		if (cred.providerId === 'gemini') {
			testModel = 'gemini-2.5-flash-lite';
		} else if (cred.providerId === 'openai') {
			testModel = 'gpt-4o-mini';
		} else if (cred.providerId === 'anthropic') {
			testModel = 'claude-3-5-haiku-20241022';
		} else if (cred.providerId === ALIYUN_PROVIDER_ID) {
			testModel = 'qwen-flash';
		} else {
			testModel = 'default-model';
		}

		let models: string[] = [];
		let fetchSuccess = false;
		let fetchErrorMsg = '';
		try {
			models = await this.fetchModels(cred.providerId, apiKey, cred.customUrl);
			fetchSuccess = models.length > 0;
		} catch (err) {
			fetchErrorMsg = err.message || String(err);
		}

		let connectionStatus: 'connected' | 'error' = 'error';
		let connectionMessage = '';

		if (fetchSuccess) {
			connectionStatus = 'connected';
			connectionMessage = 'Connected successfully (retrieved model list).';
		} else {
			// Fallback to testConnection
			const testRes = await this.testConnection(cred.providerId, apiKey, testModel, cred.customUrl);
			if (testRes.success) {
				connectionStatus = 'connected';
				connectionMessage = testRes.message;
			} else {
				connectionStatus = 'error';
				connectionMessage = `Model list fetch failed (${fetchErrorMsg || 'No models returned'}). Connection test failed: ${testRes.message}`;
			}
		}

		const updatedCred: IAgentCredential = {
			...cred,
			lastVerifiedAt: Date.now(),
			connectionStatus,
			connectionMessage,
			cachedModels: models.length > 0 ? models : (cred.cachedModels || [])
		};

		const index = this._credentials.findIndex(c => c.id === id);
		if (index !== -1) {
			this._credentials[index] = updatedCred;
			this._saveCredentials();
			this._onDidChangeCredentials.fire();
		}
	}

	async testConnection(providerId: string, apiKey: string, modelId: string, customUrl?: string): Promise<{ success: boolean; message: string }> {
		if (!apiKey) {
			return { success: false, message: 'API key is empty.' };
		}

		let actualProvider = providerId;
		let customUrlVal = customUrl || '';
		if (providerId.startsWith('custom-openai:')) {
			actualProvider = 'custom-openai';
			customUrlVal = providerId.substring('custom-openai:'.length).trim();
		}
		if (actualProvider === ALIYUN_PROVIDER_ID) {
			// Alibaba Cloud Model Studio is OpenAI-compatible; only the default (region) endpoint differs
			actualProvider = 'custom-openai';
			customUrlVal = customUrlVal || getDefaultBaseUrl(ALIYUN_PROVIDER_ID);
		}

		const sanitizedModel = (modelId || '').replace(/[\u2013\u2014\u2015\u2212\uFF0D]/g, '-').trim();

		if (actualProvider === 'gemini') {
			const cleanModel = sanitizedModel || 'gemini-2.5-flash';
			const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${cleanModel}:generateContent?key=${apiKey}`;
			const body = JSON.stringify({
				contents: [{
					parts: [{ text: 'Hello! Respond with "Gemini Connection Test Successful" if you receive this.' }]
				}]
			});
			const headers = { 'Content-Type': 'application/json' };
			return this._executeRequest(endpoint, headers, body);
		} else if (actualProvider === 'anthropic') {
			const cleanModel = sanitizedModel || 'claude-3-5-sonnet-20241022';
			const endpoint = 'https://api.anthropic.com/v1/messages';
			const headers = {
				'Content-Type': 'application/json',
				'x-api-key': apiKey,
				'anthropic-version': '2023-06-01',
				'dangerously-allow-html-and-other-things': 'true'
			};
			const body = JSON.stringify({
				model: cleanModel,
				max_tokens: 30,
				messages: [{ role: 'user', content: 'Hello! Respond with "Anthropic Connection Test Successful" if you receive this.' }]
			});
			return this._executeRequest(endpoint, headers, body);
		} else if (actualProvider === 'openai' || actualProvider === 'custom-openai') {
			const cleanModel = sanitizedModel || 'gpt-4o-mini';
			const baseEndpoint = actualProvider === 'openai' ? 'https://api.openai.com/v1' : (customUrlVal || 'http://localhost:11434/v1');
			const cleanBase = baseEndpoint.replace(/\/chat\/completions\/?$/, '').replace(/\/completions\/?$/, '').replace(/\/responses\/?$/, '').replace(/\/$/, '');

			const headers = {
				'Content-Type': 'application/json',
				'Authorization': `Bearer ${apiKey}`
			};

			// Attempt 1: Chat completions
			const lowerModel = cleanModel.toLowerCase();
			const isReasoningOrNewerModel = /gpt-[5-9]/.test(lowerModel) || /^o[1-9]/.test(lowerModel) || lowerModel.startsWith('codex') || lowerModel.includes('-sol') || lowerModel.includes('-luna');
			let attemptUrl = `${cleanBase}/chat/completions`;
			const attemptData: IChatCompletionPayload = {
				model: cleanModel,
				messages: [{ role: 'user', content: 'Hello! Respond with "Connection Test Successful" if you receive this.' }],
				...(isReasoningOrNewerModel ? { max_completion_tokens: 512 } : { max_tokens: 30 })
			};

			let res = await this._executeRequest(attemptUrl, headers, JSON.stringify(attemptData));
			if (res.success) {
				return res;
			}

			// Analyse the error to do smart fallback
			let errText = res.message || '';
			if (errText.includes('max_tokens') || errText.includes('max_completion_tokens')) {
				// Fallback 1a: Swap between max_tokens and max_completion_tokens
				if (attemptData.max_tokens !== undefined) {
					delete attemptData.max_tokens;
					attemptData.max_completion_tokens = 512;
				} else {
					delete attemptData.max_completion_tokens;
					attemptData.max_tokens = 64;
				}
				res = await this._executeRequest(attemptUrl, headers, JSON.stringify(attemptData));
				if (res.success) { return res; }
				errText = res.message || '';
			}
			if (errText.includes('REASONING_TOKEN_LIMIT_EXCEEDED')) {
				delete attemptData.max_completion_tokens;
				delete attemptData.max_tokens;
				res = await this._executeRequest(attemptUrl, headers, JSON.stringify(attemptData));
				if (res.success) { return res; }
				errText = res.message || '';
			}
			if (errText.includes('reasoning_effort')) {
				attemptData.reasoning_effort = 'none';
				res = await this._executeRequest(attemptUrl, headers, JSON.stringify(attemptData));
				if (res.success) { return res; }
				errText = res.message || '';
			}
			if (errText.includes('v1/responses') || errText.includes('responses endpoint') || isReasoningOrNewerModel) {
				// Fallback 2: Model requires v1/responses endpoint
				attemptUrl = `${cleanBase}/responses`;
				const responseData = {
					model: cleanModel,
					input: 'Hello! Respond with "Connection Test Successful" if you receive this.'
				};
				const respRes = await this._executeRequest(attemptUrl, headers, JSON.stringify(responseData));
				if (respRes.success) { return respRes; }
				if (errText.includes('v1/responses') || errText.includes('responses endpoint')) {
					res = respRes;
				}
			}
			if (!res.success && (errText.includes('v1/completions') || errText.includes('not a chat model') || errText.includes('v1/chat/completions endpoint'))) {
				// Fallback 3: Model requires completions endpoint
				attemptUrl = `${cleanBase}/completions`;
				const completionData = {
					model: cleanModel,
					prompt: 'Hello! Respond with "Connection Test Successful" if you receive this.',
					max_tokens: 30
				};
				res = await this._executeRequest(attemptUrl, headers, JSON.stringify(completionData));
				if (res.success) { return res; }
			}

			return res;
		}

		return { success: false, message: `Unsupported provider: ${providerId}` };
	}

	private async _executeRequest(url: string, headers: Record<string, string>, body: string, timeoutMs: number = 300000): Promise<{ success: boolean; message: string; noAnswer?: true }> {
		const model = modelOfRequest(url, body);
		try {
			const response = await this.requestService.request({
				type: 'POST',
				url,
				headers,
				data: body,
				timeout: timeoutMs,
				callSite: 'agentCredentialService.executePrompt'
			}, CancellationToken.None);

			if (response.res.statusCode !== 200) {
				const errorText = await asText(response) || '';
				const refused = refusedByError(model, errorText);
				if (refused) {
					return { success: false, noAnswer: true, message: refused };
				}
				let parsedError = errorText;
				try {
					const json = JSON.parse(errorText);
					parsedError = json.error?.message || json.message || errorText;
				} catch {
					// ignore
				}

				// Gemini-specific listModels diagnostics fallback
				if (url.includes('generativelanguage.googleapis.com') && (response.res.statusCode === 404 || response.res.statusCode === 400)) {
					const apiKeyMatch = url.match(/key=([^&]+)/);
					const apiKey = apiKeyMatch ? apiKeyMatch[1] : '';
					if (apiKey) {
						try {
							const listRes = await this.requestService.request({
								type: 'GET',
								url: `https://generativelanguage.googleapis.com/v1beta/models?key=${apiKey}`,
								timeout: 12000,
								callSite: 'agentCredentialService.testConnection'
							}, CancellationToken.None);
							if (listRes.res.statusCode === 200) {
								const listData = await asJson<IProviderModelListResponse>(listRes);
								if (listData && Array.isArray(listData.models)) {
									const names = listData.models
										.filter(m => m.name && m.name.startsWith('models/'))
										.map(m => m.name.replace(/^models\//, ''));
									return {
										success: false,
										message: `HTTP Error ${response.res.statusCode}: ${parsedError || ''}\n\nAvailable models for this key: ${names.join(', ')}`
									};
								}
							}
						} catch (listErr) {
							console.error('Failed to list models in connection test fallback:', listErr);
						}
					}
				}

				return {
					success: false,
					message: `HTTP Error ${response.res.statusCode}: ${parsedError || ''}`
				};
			}

			// Non-null assertion keeps the original behavior: a null body throws below and is reported as a network error.
			const data = (await asJson<IProviderGenerateResponse>(response))!;
			let responseMessage = '';
			const end = new ReplyEnd();
			end.read(data);

			if (url.includes('/chat/completions')) {
				const firstChoice = data.choices?.[0];
				const msgContent = firstChoice?.message?.content;
				if (typeof msgContent === 'string' && msgContent.trim().length > 0) {
					responseMessage = msgContent;
				} else if (Array.isArray(msgContent)) {
					const parts = msgContent
						.map(p => (typeof p === 'string' ? p : (p?.text || p?.content || '')))
						.filter((s: string) => Boolean(s));
					responseMessage = parts.join('\n');
				}

				if (!responseMessage.trim()) {
					if (end.refused(model, false)) {
						return { success: false, noAnswer: true, message: end.refused(model, false)! };
					}
					const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens || 0;
					if (firstChoice?.finish_reason === 'length' || reasoningTokens > 0) {
						return {
							success: false,
							message: `REASONING_TOKEN_LIMIT_EXCEEDED: Model '${data.model || 'reasoning-model'}' exhausted all ${data.usage?.completion_tokens || reasoningTokens} completion tokens on internal thinking (reasoning_tokens: ${reasoningTokens}) before generating visible text output.`
						};
					}
				}
			} else if (url.includes('/completions')) {
				responseMessage = data.choices?.[0]?.text || '';
			} else if (url.includes('/responses')) {
				if (typeof data.output_text === 'string' && data.output_text.trim()) {
					responseMessage = data.output_text;
				} else if (Array.isArray(data.output)) {
					const texts: string[] = [];
					for (const o of data.output) {
						if (o.type === 'message' && Array.isArray(o.content)) {
							for (const c of o.content) {
								if (typeof c.text === 'string' && c.text) {
									texts.push(c.text);
								}
							}
						} else if (typeof o.text === 'string' && o.text) {
							texts.push(o.text);
						}
					}
					responseMessage = texts.length > 0 ? texts.join('\n') : '';
				}
				if (!responseMessage.trim()) {
					if (data.status === 'incomplete' && data.incomplete_details?.reason === 'max_output_tokens') {
						return {
							success: false,
							message: `REASONING_TOKEN_LIMIT_EXCEEDED: Model '${data.model || 'reasoning-model'}' reached max_output_tokens during internal reasoning before generating visible output.`
						};
					}
				}
			} else if (url.includes('generativelanguage.googleapis.com')) {
				const parts = data.candidates?.[0]?.content?.parts;
				if (Array.isArray(parts)) {
					const textParts = parts
						.filter(p => typeof p?.text === 'string' && !p?.thought)
						.map(p => p.text);
					responseMessage = textParts.join('');
				}
			} else if (url.includes('api.anthropic.com')) {
				if (Array.isArray(data.content)) {
					const textBlocks = data.content
						.filter(b => b?.type === 'text' && typeof b?.text === 'string')
						.map(b => b.text);
					responseMessage = textBlocks.join('\n');
				}
			}

			// CI-306: the one rule for every model (replyEnd.ts)
			const refused = end.refused(model, !!responseMessage.trim());
			if (refused || !responseMessage.trim()) {
				return { success: false, noAnswer: true, message: refused ?? noAnswerMessage(model, cutMiddle(JSON.stringify(data), 4000)) };
			}

			return {
				success: true,
				message: responseMessage.trim()
			};
		} catch (err) {
			return {
				success: false,
				message: `Network Error: ${err.message || err}`
			};
		}
	}

	async executePrompt(modelId: string, prompt: string, systemPrompt?: string, targetProviderId?: string, credentialId?: string, history?: readonly IPromptHistoryMessage[], thinking?: AgentEffort): Promise<IPromptResult> {
		await this.initializationPromise;
		// CI-221: the earlier turns of an AI Prompt card's conversation, sent before `prompt`
		const earlier: IChatMessagePayload[] = (history ?? []).map(m => ({ role: m.role === 'assistant' ? 'assistant' : 'user', content: m.content }));
		const flatPrompt = earlier.length ? `${earlier.map(m => `${m.role === 'assistant' ? 'AI' : 'User'}:\n${m.content}`).join('\n\n')}\n\nUser:\n${prompt}` : prompt;
		// CI-141: the card's own credential first (it used to be ignored: the first credential of the provider was taken)
		const ownCred = credentialId ? this._credentials.find(c => c.id === credentialId && c.isEnabled !== false && (!targetProviderId || c.providerId === targetProviderId)) : undefined;
		if (ownCred) {
			targetProviderId = ownCred.providerId;
		}
		if (!modelId?.trim() && this._defaultModel && (!targetProviderId || targetProviderId === this._defaultModel.providerId)) {
			// Nothing chosen: use the user's Default Model (and its provider unless the caller pinned one)
			modelId = this._defaultModel.modelId;
			targetProviderId = targetProviderId || this._defaultModel.providerId;
		}
		const sanitizedModel = (modelId || 'gemini-2.5-flash').replace(/[\u2013\u2014\u2015\u2212\uFF0D]/g, '-').trim();

		let providerId = targetProviderId || 'gemini';
		if (!targetProviderId) {
			const lowerM = sanitizedModel.toLowerCase();
			if (lowerM.startsWith('gpt') || /^o[1-9]/.test(lowerM) || lowerM.startsWith('chatgpt') || lowerM.startsWith('codex') || lowerM.startsWith('omni-') || lowerM.startsWith('text-embedding') || lowerM.startsWith('computer-use')) {
				providerId = 'openai';
			} else if (lowerM.startsWith('claude')) {
				providerId = 'anthropic';
			} else if (lowerM.startsWith('deepseek') || lowerM.startsWith('qwen') || lowerM.startsWith('llama')) {
				providerId = 'custom-openai';
			}
		}

		const enabledCreds = this._credentials.filter(c => c.isEnabled !== false);
		let cred: IAgentCredential | undefined = ownCred;
		if (!cred && !targetProviderId) {
			// Provider not given: prefer a key that actually lists this model, then the Default Model's key for its own model
			const lowerModel = sanitizedModel.toLowerCase();
			cred = enabledCreds.find(c => c.cachedModels?.some(m => m.toLowerCase() === lowerModel));
			if (!cred && this._defaultModel && this._defaultModel.modelId.toLowerCase() === lowerModel) {
				cred = enabledCreds.find(c => this._defaultModel!.credentialId ? c.id === this._defaultModel!.credentialId : c.providerId === this._defaultModel!.providerId);
			}
			if (cred) {
				providerId = cred.providerId;
			}
		}
		if (!cred && targetProviderId && this._defaultModel?.credentialId && this._defaultModel.providerId === targetProviderId) {
			cred = enabledCreds.find(c => c.id === this._defaultModel!.credentialId);
		}
		cred ??= enabledCreds.find(c => c.providerId === providerId);
		if (!cred && targetProviderId) {
			cred = this._credentials.find(c => c.id === targetProviderId || c.name.toLowerCase() === targetProviderId.toLowerCase());
		}
		if (!cred) {
			// Last resort: the Default Model's key (not simply the first key in the list)
			cred = (this._defaultModel && enabledCreds.find(c => this._defaultModel!.credentialId ? c.id === this._defaultModel!.credentialId : c.providerId === this._defaultModel!.providerId))
				?? enabledCreds[0];
		}

		if (!cred) {
			return {
				success: false,
				error: `No configured AI credential found for provider '${providerId}'. Please add an API Key in AI Agent Settings / Credentials.`
			};
		}

		const apiKey = await this.getApiKey(cred.id);
		if (!apiKey) {
			return {
				success: false,
				error: `API key not found for credential '${cred.name}'. Please re-enter the API key in Settings.`
			};
		}

		if (thinking && thinking !== 'default') {
			// CI-273: with a thinking strength (only when the model's levels are known; else the request below, without one)
			const provider: IAgentLoopProvider = { providerId: cred.providerId, model: sanitizedModel, apiKey, ...(cred.customUrl || cred.providerId === 'openai' ? { baseUrl: cred.customUrl } : { baseUrl: getDefaultBaseUrl(cred.providerId) }) };
			if (isThinkingKnown(provider)) {
				const answer = await this.executeWithThinking(provider, prompt, systemPrompt, history, thinking);
				if (answer) {
					return answer;
				}
			}
		}

		try {
			if (cred.providerId === 'gemini') {
				const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${sanitizedModel}:generateContent?key=${apiKey}`;
				const contents: Array<{ role?: string; parts: Array<{ text: string }> }> = earlier.length
					? [...earlier.map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] })), { role: 'user', parts: [{ text: prompt }] }]
					: [{ parts: [{ text: prompt }] }];
				const payload: { contents: typeof contents; system_instruction?: { parts: Array<{ text: string }> } } = { contents };
				if (systemPrompt) {
					payload.system_instruction = { parts: [{ text: systemPrompt }] };
				}
				const headers = { 'Content-Type': 'application/json' };
				const res = await this._executeRequest(endpoint, headers, JSON.stringify(payload));
				return res.success ? { success: true, text: res.message } : { success: false, error: res.message, ...(res.noAnswer ? { noAnswer: true } : {}) };
			} else if (cred.providerId === 'anthropic') {
				const endpoint = 'https://api.anthropic.com/v1/messages';
				const payload: { model: string; max_tokens: number; messages: IChatMessagePayload[]; system?: string } = {
					model: sanitizedModel,
					max_tokens: 8192,
					messages: [...earlier, { role: 'user', content: prompt }]
				};
				if (systemPrompt) {
					payload.system = systemPrompt;
				}
				const headers = {
					'Content-Type': 'application/json',
					'x-api-key': apiKey,
					'anthropic-version': '2023-06-01',
					'dangerously-allow-html-and-other-things': 'true'
				};
				let res = await this._executeRequest(endpoint, headers, JSON.stringify(payload));
				if (!res.success && !res.noAnswer && (res.message || '').includes('max_tokens')) {
					payload.max_tokens = 4096;
					res = await this._executeRequest(endpoint, headers, JSON.stringify(payload));
				}
				return res.success ? { success: true, text: res.message } : { success: false, error: res.message, ...(res.noAnswer ? { noAnswer: true } : {}) };
			} else {
				const baseEndpoint = cred.providerId === 'openai' ? 'https://api.openai.com/v1' : (cred.customUrl || getDefaultBaseUrl(cred.providerId));
				const cleanBase = baseEndpoint.replace(/\/chat\/completions\/?$/, '').replace(/\/completions\/?$/, '').replace(/\/responses\/?$/, '').replace(/\/$/, '');
				const headers = {
					'Content-Type': 'application/json',
					'Authorization': `Bearer ${apiKey}`
				};

				const runOpenAiPrompt = async (activeModel: string): Promise<{ success: boolean; message: string; noAnswer?: true }> => {
					const lowerModel = activeModel.toLowerCase();
					const isReasoningOrNewer = /gpt-[5-9]/.test(lowerModel) || /^o[1-9]/.test(lowerModel) || lowerModel.startsWith('codex') || lowerModel.includes('-sol') || lowerModel.includes('-luna');
					const messages: IChatMessagePayload[] = [];
					if (systemPrompt) {
						messages.push({ role: isReasoningOrNewer ? 'developer' : 'system', content: systemPrompt });
					}
					messages.push(...earlier, { role: 'user', content: prompt });

					// Do not artificially cap max_completion_tokens at 4096, because reasoning models (e.g. gpt-6.1-sol, gpt-5.x, o1/o3/o4)
					// count internal reasoning_tokens against max_completion_tokens and would exhaust 4096 tokens before writing visible output.
					const payload: IChatCompletionPayload = {
						model: activeModel,
						messages
					};

					let res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
					if (res.success || res.noAnswer) {
						return res;
					}

					let errText = res.message || '';

					// 0. If reasoning model exhausted default server completion token cap on internal reasoning, retry with high max_completion_tokens + low/none reasoning_effort
					if (errText.includes('REASONING_TOKEN_LIMIT_EXCEEDED')) {
						payload.max_completion_tokens = 32768;
						payload.reasoning_effort = 'low';
						res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
						if (res.success || res.noAnswer) { return res; }
						errText = res.message || '';
						if (errText.includes('reasoning_effort') || errText.includes('REASONING_TOKEN_LIMIT_EXCEEDED')) {
							payload.reasoning_effort = 'none';
							res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
							if (res.success || res.noAnswer) { return res; }
							errText = res.message || '';
						}
						if (errText.includes('max_completion_tokens') || errText.includes('max_tokens')) {
							payload.max_completion_tokens = 16384;
							res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
							if (res.success || res.noAnswer) { return res; }
							errText = res.message || '';
						}
					}

					// 1. Handle explicit max_tokens / max_completion_tokens requirement from custom OpenAI-compatible servers
					if (errText.includes('max_tokens') || errText.includes('max_completion_tokens')) {
						if (errText.includes('max_completion_tokens') && !errText.includes('Unsupported parameter: \'max_completion_tokens\'')) {
							delete payload.max_tokens;
							payload.max_completion_tokens = 16384;
						} else {
							delete payload.max_completion_tokens;
							payload.max_tokens = 4096;
						}
						res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
						if (res.success || res.noAnswer) { return res; }
						errText = res.message || '';
					}

					// 2. Handle system/developer role restriction (e.g. o1-mini / o1-preview)
					if (systemPrompt && (errText.includes('\'system\'') || errText.includes('\'developer\'') || errText.includes('role') || errText.includes('messages[0]'))) {
						payload.messages = [...earlier, { role: 'user', content: `${systemPrompt}\n\n${prompt}` }];
						res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
						if (res.success || res.noAnswer) { return res; }
						errText = res.message || '';
					}

					// 3. Handle reasoning_effort restriction
					if (errText.includes('reasoning_effort')) {
						payload.reasoning_effort = 'none';
						res = await this._executeRequest(`${cleanBase}/chat/completions`, headers, JSON.stringify(payload));
						if (res.success || res.noAnswer) { return res; }
						errText = res.message || '';
					}

					// 4. Fallback to /v1/responses endpoint for newer OpenAI models (e.g. gpt-6.x, gpt-5-pro, o1-pro, codex, search-api)
					if (errText.includes('v1/responses') || errText.includes('responses endpoint') || errText.includes('REASONING_TOKEN_LIMIT_EXCEEDED') || isReasoningOrNewer) {
						const responsesPayload: { model: string; input: string; instructions?: string } = {
							model: activeModel,
							input: flatPrompt
						};
						if (systemPrompt) {
							responsesPayload.instructions = systemPrompt;
						}
						const respRes = await this._executeRequest(`${cleanBase}/responses`, headers, JSON.stringify(responsesPayload));
						if (respRes.success || respRes.noAnswer) { return respRes; }
						if (errText.includes('v1/responses') || errText.includes('responses endpoint')) {
							res = respRes;
							errText = res.message || '';
						}
					}

					// 5. Fallback to /v1/completions for legacy completion models
					if (!res.success && (errText.includes('v1/completions') || errText.includes('not a chat model') || errText.includes('v1/chat/completions endpoint'))) {
						const completionPayload = {
							model: activeModel,
							prompt: systemPrompt ? `${systemPrompt}\n\n${flatPrompt}` : flatPrompt,
							max_tokens: 4096
						};
						const compRes = await this._executeRequest(`${cleanBase}/completions`, headers, JSON.stringify(completionPayload));
						if (compRes.success || compRes.noAnswer) { return compRes; }
					}

					return res;
				};

				let res = await runOpenAiPrompt(sanitizedModel);
				// Automatic migration fallback if an old ticket still references retired 'o1-mini' or 'o1-preview'
				if (!res.success && (sanitizedModel === 'o1-mini' || sanitizedModel === 'o1-preview') && (res.message || '').includes('404')) {
					const fallbackModel = (Array.isArray(cred.cachedModels) && cred.cachedModels.includes('gpt-4o'))
						? 'gpt-4o'
						: 'gpt-4o-mini';
					res = await runOpenAiPrompt(fallbackModel);
				}

				return res.success ? { success: true, text: res.message } : { success: false, error: res.message, ...(res.noAnswer ? { noAnswer: true } : {}) };
			}
		} catch (err) {
			return { success: false, error: `Prompt execution failed: ${err.message || String(err)}` };
		}
	}

	/**
	 * CI-273: one prompt with a thinking strength. Streamed, so a long thinking phase does not run into the time limit of
	 * a silent connection. Undefined: this way of asking does not work here (the caller asks without a strength).
	 */
	private async executeWithThinking(provider: IAgentLoopProvider, prompt: string, systemPrompt: string | undefined, history: readonly IPromptHistoryMessage[] | undefined, effort: AgentEffort): Promise<IPromptResult | undefined> {
		const cts = new CancellationTokenSource();
		const limit = disposableTimeout(() => cts.cancel(), THINKING_PROMPT_LIMIT_MS);
		try {
			const adapter = createLlmAdapter({
				transport: this.requestService, provider, systemPrompt: systemPrompt ?? '', userMessage: prompt,
				history: (history ?? []).map(m => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, text: m.content })), tools: [], effort
			});
			const turn = await adapter.runTurn({ token: cts.token, onText: () => { }, onThinking: () => { }, onNotice: () => { } });
			if (cts.token.isCancellationRequested) {
				return { success: false, error: `The model did not finish within ${THINKING_PROMPT_LIMIT_MS / 60_000} minutes.` };
			}
			if (turn.text.trim()) {
				return { success: true, text: turn.text.trim() };
			}
			return turn.cutOff ? { success: false, error: 'The model used its whole output limit for thinking and wrote no answer. Choose a lower thinking strength or a shorter prompt.' } : undefined;
		} catch (err) {
			if (err instanceof LlmHttpError && err.status !== undefined && [400, 404, 405, 422].includes(err.status)) {
				return undefined;
			}
			return { success: false, error: redactKey(err instanceof Error ? err.message : String(err), provider.apiKey), ...(err instanceof RefusedError ? { noAnswer: true } : {}) };
		} finally {
			limit.dispose();
			cts.dispose();
		}
	}

	/** CI-273: the endpoints whose model list was read for its thinking levels in this window. */
	private readonly listsRead = new Set<string>();

	/** CI-273: a model of this key was picked: its provider's list may name the levels (once per window, without waiting). */
	private async readThinkingLevels(credentialId: string | undefined): Promise<void> {
		const cred = credentialId ? this._credentials.find(c => c.id === credentialId) : undefined;
		if (!cred || !['anthropic', 'custom-openai'].includes(cred.providerId) || this.listsRead.has(cred.id)) {
			return;
		}
		this.listsRead.add(cred.id);
		try {
			await this.fetchModels(cred.providerId, await this.getApiKey(cred.id) ?? '', cred.customUrl);
		} catch { /* no list: the table of our server, or an unknown model */ }
	}

	async synthesizeSpeech(options: {
		text: string;
		modelId?: string;
		credentialId?: string;
		providerId?: string;
		format?: string;
		voice?: string;
		/** language_type for Alibaba Cloud Qwen TTS (Auto, Chinese, English, ...). */
		language?: string;
	}): Promise<{
		success: boolean;
		audioBuffer?: Uint8Array;
		mimeType?: string;
		format?: string;
		error?: string;
	}> {
		await this.initializationPromise;
		const inputText = (options.text || '').trim();
		if (!inputText) {
			return { success: false, error: 'Text input is empty. Please enter text to convert to speech.' };
		}

		// CI-298: exactly the picked model and account. When they do not work the caller gets the error; nothing else is tried.
		const sanitizedModel = (options.modelId || '').replace(/[\u2013\u2014\u2015\u2212\uFF0D]/g, '-').trim();
		if (!sanitizedModel) {
			return { success: false, error: 'No speech model is picked. Pick a speech model in the settings of the card or page that makes this audio.' };
		}
		const requestedFormat = (options.format || 'mp3').toLowerCase() as 'mp3' | 'wav' | 'opus' | 'aac';
		const voice = (options.voice || '').trim();

		// 1. Resolve credential
		let cred: IAgentCredential | undefined;
		if (options.credentialId) {
			cred = this._credentials.find(c => c.id === options.credentialId);
			if (!cred) {
				return { success: false, error: `The account picked for speech (id '${options.credentialId}') was not found. Add it under Settings > AI LLM Providers, or pick another speech model.` };
			}
			if (cred.isEnabled === false) {
				return { success: false, error: `The account ${cred.name} is switched off. Switch it on under Settings > AI LLM Providers, or pick another speech model.` };
			}
		} else {
			// Neither account nor provider: the provider the model's own name tells
			const name = sanitizedModel.toLowerCase();
			const provider = options.providerId || (name.includes('gemini') ? 'gemini' : /^qwen.*tts/.test(name) ? ALIYUN_PROVIDER_ID : name.startsWith('tts-') || name.includes('gpt') ? 'openai' : undefined);
			const choice = provider ? ttsAccountOf(this._credentials, provider, this._defaultModel) : undefined;
			if (choice && !choice.account && choice.enabled.length > 1) {
				return { success: false, error: `Several accounts of the provider '${provider}' are switched on: ${choice.enabled.map(c => c.name).join(', ')}. Pick one of them on the card at 'AI Model'.` };
			}
			cred = choice?.account;
			if (!cred && options.providerId) {
				return { success: false, error: `There is no enabled account for the picked provider '${options.providerId}'. Add one or switch it on under Settings > AI LLM Providers, or pick another speech model.` };
			}
			if (!cred) {
				return { success: false, error: `No account is picked for the speech model '${sanitizedModel}', and no enabled account fits it. Pick an account, or add one under Settings > AI LLM Providers.` };
			}
		}

		// Alibaba Cloud: the region decides whether TTS exists at all (none in US (Virginia)), before any key is needed
		const regionError = qwenTtsCredentialError(cred);
		if (regionError) {
			return { success: false, error: regionError };
		}

		// CI-298: no voice: the provider's first one; a voice the provider does not have is an error (a custom endpoint has its own)
		const voices = ttsVoicesFor(cred.providerId);
		const knownVoice = voice ? voices.find(v => v.toLowerCase() === voice.toLowerCase()) : voices[0];
		if (!knownVoice && ['openai', 'gemini', ALIYUN_PROVIDER_ID].includes(cred.providerId)) {
			return { success: false, error: unknownTtsVoiceMessage(voice, sanitizedModel, voices) };
		}
		const selectedVoice = knownVoice ?? voice;

		const apiKey = await this.getApiKey(cred.id);
		if (!apiKey) {
			return {
				success: false,
				error: `API key not found for credential '${cred.name}'. Please re-enter the API key in Settings.`
			};
		}

		const fail = (error: string) => ({ success: false, error: redactKey(redactKey(error, apiKey), encodeURIComponent(apiKey)) });

		const mimeMap: Record<string, string> = {
			mp3: 'audio/mpeg',
			wav: 'audio/wav',
			opus: 'audio/opus',
			aac: 'audio/aac'
		};

		try {
			if (cred.providerId === ALIYUN_PROVIDER_ID) {
				const http: QwenTtsHttp = async req => {
					const response = await this.requestService.request({
						type: req.method,
						url: req.url,
						headers: req.headers,
						data: req.body,
						timeout: 60000,
						callSite: 'agentCredentialService.synthesizeSpeech.aliyun'
					}, CancellationToken.None);
					return {
						status: response.res.statusCode ?? 0,
						text: async () => (await asText(response)) || '',
						bytes: async () => (await streamToBuffer(response.stream)).buffer
					};
				};
				const qwen = await synthesizeQwenSpeech({
					text: inputText,
					apiKey,
					regionUrl: aliyunCredentialBaseUrl(cred),
					model: sanitizedModel,
					voice: selectedVoice,
					language: options.language,
					http
				});
				if (!qwen.success) {
					return fail(qwen.error);
				}
				return { success: true, audioBuffer: qwen.audio, mimeType: qwen.mimeType, format: qwen.format };
			} else if (cred.providerId === 'gemini') {

				const model = sanitizedModel.replace(/^models\//, '');
				const isDedicatedTtsModel = model.toLowerCase().includes('-tts');
				const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
				const promptText = isDedicatedTtsModel
					? inputText
					: `Please read the following text aloud verbatim without adding any extra commentary:\n\n${inputText}`;

				const payload = {
					contents: [{ parts: [{ text: promptText }] }],
					generationConfig: {
						responseModalities: ['AUDIO'],
						speechConfig: {
							voiceConfig: {
								prebuiltVoiceConfig: {
									voiceName: selectedVoice
								}
							}
						}
					}
				};

				const response = await this.requestService.request({
					type: 'POST',
					url: endpoint,
					headers: { 'Content-Type': 'application/json' },
					data: JSON.stringify(payload),
					timeout: 60000,
					callSite: 'agentCredentialService.synthesizeSpeech.gemini'
				}, CancellationToken.None);

				const status = response.res.statusCode ?? 0;
				const body = (await streamToBuffer(response.stream)).toString();
				if (status !== 200) {
					return fail(speechServiceError(`Google Gemini could not make speech with the model '${model}'.`, status, body));
				}
				let data: IProviderGenerateResponse | undefined;
				try {
					data = JSON.parse(body);
				} catch { /* not JSON: no audio, the answer is shown below */ }
				const audio = data?.candidates?.[0]?.content?.parts?.find(p => p.inlineData && p.inlineData.data)?.inlineData;
				if (!audio?.data) {
					return fail(speechServiceError(`Google Gemini answered without audio for the model '${model}'.`, status, body));
				}
				const rawMime: string = audio.mimeType || 'audio/pcm';
				const rawBytes = decodeBase64(audio.data).buffer;
				// If Gemini returns raw L16 PCM bytes, wrap with a 44-byte WAV header so <audio> plays natively
				if (rawMime.toLowerCase().includes('l16') || rawMime.toLowerCase().includes('pcm')) {
					const rateMatch = rawMime.match(/rate=(\d+)/i);
					const sampleRate = rateMatch ? parseInt(rateMatch[1], 10) : 24000;
					const wavBytes = this._wrapPcmInWavHeader(rawBytes, sampleRate, 1, 16);
					return { success: true, audioBuffer: wavBytes, mimeType: 'audio/wav', format: 'wav' };
				}
				return { success: true, audioBuffer: rawBytes, mimeType: rawMime, format: requestedFormat };
			} else if (cred.providerId === 'openai' || cred.providerId === 'custom-openai') {
				const baseEndpoint = cred.providerId === 'openai' ? 'https://api.openai.com/v1' : (cred.customUrl || getDefaultBaseUrl(cred.providerId));
				const cleanBase = baseEndpoint.replace(/\/chat\/completions\/?$/, '').replace(/\/completions\/?$/, '').replace(/\/audio\/speech\/?$/, '').replace(/\/$/, '');
				const speechUrl = `${cleanBase}/audio/speech`;

				const payload = {
					model: sanitizedModel,
					input: inputText,
					voice: selectedVoice,
					response_format: requestedFormat
				};

				const response = await this.requestService.request({
					type: 'POST',
					url: speechUrl,
					headers: {
						'Content-Type': 'application/json',
						'Authorization': `Bearer ${apiKey}`
					},
					data: JSON.stringify(payload),
					timeout: 60000,
					callSite: 'agentCredentialService.synthesizeSpeech.openai'
				}, CancellationToken.None);

				const status = response.res.statusCode ?? 0;
				const body = await streamToBuffer(response.stream);
				if (status !== 200) {
					return fail(speechServiceError(`The account '${cred.name}' could not make speech with the model '${sanitizedModel}'.`, status, body.toString()));
				}
				if (body.byteLength === 0) {
					return fail(speechServiceError(`The account '${cred.name}' answered without audio for the model '${sanitizedModel}'.`, status, ''));
				}
				return {
					success: true,
					audioBuffer: body.buffer,
					mimeType: mimeMap[requestedFormat] || 'audio/mpeg',
					format: requestedFormat
				};
			} else {
				return {
					success: false,
					error: `Provider '${cred.providerId}' does not natively support TTS audio synthesis. Please select an OpenAI, Google Gemini, Alibaba Cloud Model Studio, or Custom OpenAI credential.`
				};
			}
		} catch (err) {
			// no answer of the service, so no HTTP status
			return fail(`The speech request to the account '${cred.name}' failed.\nOriginal error: ${err.message || String(err)}`);
		}
	}

	private _wrapPcmInWavHeader(pcmBytes: Uint8Array, sampleRate = 24000, numChannels = 1, bitsPerSample = 16): Uint8Array {
		return wrapPcmInWav(pcmBytes, sampleRate, numChannels, bitsPerSample);
	}
}
