/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { ISubtitleSegment } from './subtitles.js';

export type VoiceModelProvider = 'gemini' | 'openai' | 'aliyun' | 'custom';

export interface IVoiceModelOption {
	readonly id: string;
	readonly label: string;
	readonly description: string;
	readonly recommended?: boolean;
}

export interface IVoiceProviderOption {
	readonly id: VoiceModelProvider;
	readonly label: string;
	/** `IAgentCredential.providerId`s whose keys work for this provider. Empty = any credential. */
	readonly credentialProviderIds: readonly string[];
	/** Speech-to-text capable models, recommended first. Empty = the user types a model id. */
	readonly models: readonly IVoiceModelOption[];
}

/** Providers and speech-to-text models offered when registering a voice model. */
export const VOICE_PROVIDER_CATALOG: readonly IVoiceProviderOption[] = [
	{
		id: 'openai',
		label: 'OpenAI',
		credentialProviderIds: ['openai'],
		models: [
			{ id: 'gpt-4o-mini-transcribe', label: 'GPT-4o mini Transcribe', description: 'Fast and low cost. Good for everyday dictation.', recommended: true },
			{ id: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe', description: 'Most accurate OpenAI speech-to-text, higher cost.' },
			{ id: 'whisper-1', label: 'Whisper', description: 'Classic Whisper model.' }
		]
	},
	{
		id: 'aliyun',
		label: 'Alibaba Cloud Model Studio (Qwen)',
		credentialProviderIds: ['aliyun'],
		models: [
			{ id: 'qwen3-asr-flash-us', label: 'Qwen3 ASR Flash (US region)', description: 'For API keys created in the US (Virginia) region. Strong Chinese + English, low cost.', recommended: true },
			{ id: 'qwen3-asr-flash', label: 'Qwen3 ASR Flash (Singapore / Beijing)', description: 'For API keys created in the International or China region.' }
		]
	},
	{
		id: 'gemini',
		label: 'Google Gemini',
		credentialProviderIds: ['gemini', 'google'],
		models: [
			{ id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', description: 'Cheapest Gemini option. Good for everyday dictation.', recommended: true },
			{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', description: 'Fast multimodal model that understands audio.' },
			{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Most capable Gemini, slower and more expensive.' }
		]
	},
	{
		id: 'custom',
		label: 'Custom endpoint (local Whisper / self-hosted)',
		credentialProviderIds: [],
		models: []
	}
];

/**
 * UI-180: Gemini model ids Google retired (gemini-1.5-*, gemini-2.0-*). Saved voice models using one are moved to
 * {@link RETIRED_GEMINI_REPLACEMENT_MODEL_ID} on load.
 */
export function isRetiredGeminiModelId(modelId: string | undefined): boolean {
	return !!modelId && /^(models\/)?gemini-(1\.5|2\.0)(-|$)/i.test(modelId.trim());
}

/** UI-180: the model that replaces a retired Gemini voice model (cheapest current Gemini, same Google key). */
export const RETIRED_GEMINI_REPLACEMENT_MODEL_ID = 'gemini-2.5-flash-lite';

/** UI-180: the plain sentence shown first when the provider says the voice model does not exist any more. */
export const VOICE_MODEL_UNAVAILABLE_MESSAGE = 'This voice model is no longer available. Choose another one in Voice models.';

/** UI-180: true when a provider error says the model is unknown, retired or not supported (Gemini 404, OpenAI model_not_found, ...). */
export function isVoiceModelUnavailableError(raw: string | undefined): boolean {
	if (!raw) {
		return false;
	}
	return /is not found for API version|not supported for generateContent|model_not_found|ModelNotFound|model[^.\n]{0,80}\b(not found|does not exist|is not supported|has been (deprecated|retired|discontinued)|is no longer available)/i.test(raw);
}

/**
 * UI-180: an error for the user. When the model is no longer available the plain sentence comes first and the
 * original error is kept below it, unchanged; any other error is returned as it is. Calling it twice changes nothing.
 */
export function describeVoiceModelError(raw: string): string {
	if (raw.startsWith(VOICE_MODEL_UNAVAILABLE_MESSAGE) || !isVoiceModelUnavailableError(raw)) {
		return raw;
	}
	return `${VOICE_MODEL_UNAVAILABLE_MESSAGE}\nOriginal error: ${raw}`;
}

export function getVoiceProviderOption(provider: string | undefined): IVoiceProviderOption | undefined {
	return VOICE_PROVIDER_CATALOG.find(p => p.id === provider);
}

export interface ISubtitleModelOption extends IVoiceModelOption {
	/** How timestamps are produced, shown to the user when picking a subtitle model. */
	readonly timing: string;
}

/**
 * Models offered for subtitle extraction (CI-45), per provider. Any other model id can be typed in.
 * Timing: "native" = the API returns segment times; "pauses" = local pause detection + text-only ASR
 * (accurate times, needs punctuation for sentence splits); "LLM" = the model writes times itself (approximate).
 */
export const SUBTITLE_MODEL_CATALOG: Readonly<Record<string, readonly ISubtitleModelOption[]>> = {
	openai: [
		{ id: 'whisper-1', label: 'Whisper', description: 'Segment timestamps from the API (verbose_json).', timing: 'native', recommended: true },
		{ id: 'gpt-4o-transcribe-diarize', label: 'GPT-4o Transcribe Diarize', description: 'Segment timestamps with speakers (diarized_json).', timing: 'native' },
		{ id: 'gpt-4o-mini-transcribe', label: 'GPT-4o mini Transcribe', description: 'Text only; timing from local pause detection.', timing: 'pauses' },
		{ id: 'gpt-4o-transcribe', label: 'GPT-4o Transcribe', description: 'Text only; timing from local pause detection.', timing: 'pauses' }
	],
	aliyun: [
		{ id: 'qwen3-asr-flash-us', label: 'Qwen3 ASR Flash (US region)', description: 'Text only; timing from local pause detection. Works with US (Virginia) keys.', timing: 'pauses', recommended: true },
		{ id: 'qwen3-asr-flash', label: 'Qwen3 ASR Flash (Singapore / Beijing)', description: 'Text only; timing from local pause detection.', timing: 'pauses' },
		{ id: 'qwen3.8-omni-flash', label: 'Qwen3.8 Omni Flash', description: 'Audio LLM asked for JSON timestamps (approximate), snapped to pauses.', timing: 'LLM' }
	],
	gemini: [
		{ id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash', description: 'Audio LLM asked for JSON timestamps (approximate), snapped to pauses.', timing: 'LLM', recommended: true },
		{ id: 'gemini-2.5-flash-lite', label: 'Gemini 2.5 Flash-Lite', description: 'Cheapest Gemini, JSON timestamps.', timing: 'LLM' },
		{ id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro', description: 'Most capable Gemini, JSON timestamps.', timing: 'LLM' }
	],
	custom: []
};

/** Options of a timed (subtitle) transcription request. Empty provider = the active voice model. */
export interface ITimedTranscribeOptions {
	readonly provider?: string;
	readonly modelId?: string;
	/** Language hint such as 'en', 'fr' or 'auto'. */
	readonly language?: string;
	/** Text for the style of the transcript; only for OpenAI-compatible endpoints (CI-337). */
	readonly prompt?: string;
}

/** The voice model a timed transcription will use. */
export interface IResolvedTimedModel {
	readonly provider: VoiceModelProvider;
	readonly modelId: string;
	readonly name: string;
}

export interface ITimedTranscribeResult {
	/**
	 * Segments relative to the start of the sent clip. For text-only models (strategy 'utterances')
	 * this is one segment spanning the whole clip.
	 */
	readonly segments: ISubtitleSegment[];
	readonly text: string;
	/** The language the model heard, when it says so. */
	readonly language?: string;
	readonly error?: string;
	readonly modelUsed?: string;
}

export interface IVoiceModel {
	readonly id: string;
	readonly name: string;
	readonly provider: VoiceModelProvider;
	readonly modelId: string;
	readonly apiKey?: string;
	readonly credentialId?: string; // Links to IAgentCredential in agentCredentialService
	readonly customUrl?: string; // Custom endpoint for whisper or local STT
	readonly language?: string; // Optional language code (e.g. 'auto', 'zh', 'en')
	readonly isBuiltIn?: boolean;
	readonly isDefault?: boolean;
	readonly createdAt: number;
	readonly lastVerifiedAt?: number;
	readonly connectionStatus?: 'connected' | 'error' | 'unverified';
	readonly connectionMessage?: string;
}

export interface ITranscribeResult {
	readonly text: string;
	readonly error?: string;
	readonly durationSeconds?: number;
	readonly modelUsed?: string;
	/** UI-121: number of parts a long recording was split into (absent / 1 = one request). */
	readonly segmentCount?: number;
	/** UI-121: 1-based numbers of the parts that could not be transcribed; `text` holds the others. */
	readonly failedSegments?: readonly number[];
}

/** Options of {@link IVoiceModelService.transcribeAudio} (UI-121). */
export interface ITranscribeAudioOptions {
	/** Progress of a long recording sent in parts: called before each part (`done` of `total` finished) and at the end. */
	readonly onProgress?: (done: number, total: number) => void;
	readonly token?: CancellationToken;
}

export const IVoiceModelService = createDecorator<IVoiceModelService>('voiceModelService');

export interface IVoiceModelService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeVoiceModels: Event<void>;
	readonly onDidChangeActiveVoiceModel: Event<IVoiceModel | undefined>;

	getVoiceModels(): Promise<IVoiceModel[]>;
	getActiveVoiceModel(): Promise<IVoiceModel | undefined>;
	setActiveVoiceModel(id: string): Promise<void>;
	addVoiceModel(model: Omit<IVoiceModel, 'id' | 'createdAt'>): Promise<IVoiceModel>;
	updateVoiceModel(model: IVoiceModel): Promise<void>;
	removeVoiceModel(id: string): Promise<void>;
	testVoiceModel(model: IVoiceModel): Promise<{ success: boolean; message: string }>;
	/** UI-284: whether a transcription finds a key for this model (an own server may need none). */
	hasKey(model: IVoiceModel): Promise<boolean>;
	/**
	 * Transcribes a recording with the active voice model. A long recording (over ~90 s or 7 MB) is split into parts of
	 * at most a minute, sent one by one and joined in order; when some parts fail the text of the others is returned with
	 * an error naming the failed parts (UI-121).
	 */
	transcribeAudio(audioBlob: Blob, options?: ITranscribeAudioOptions): Promise<ITranscribeResult>;
	/** Which model {@link transcribeTimed} would use for these options, or undefined when none is configured. */
	resolveTimedTranscriptionModel(options: ITimedTranscribeOptions): Promise<IResolvedTimedModel | undefined>;
	/** Transcribes one audio clip (16 kHz mono WAV) into timed segments, see {@link ITimedTranscribeResult}. */
	transcribeTimed(audio: Blob, clipSeconds: number, options: ITimedTranscribeOptions, token: CancellationToken): Promise<ITimedTranscribeResult>;
}
