/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

// TTS options per credential (CI-29): which models, voices and audio formats the selected credential's provider can
// really produce, and how a stored card / node selection is corrected when it does not fit (e.g. Alibaba Cloud with a
// Gemini model and the Kore voice). Used by the ticket card, the template designer and the workflow node editor.

import { ALIYUN_PROVIDER_ID, IAgentModelReference, ISpeechModelReference } from './agentsManager.js';
import { QWEN_TTS_MODELS, QWEN_TTS_VOICES, qwenTtsCredentialError } from './qwenTts.js';

export interface ITtsModelOption {
	readonly id: string;
	readonly badge: string;
}

export interface ITtsFormatOption {
	readonly value: string;
	readonly label: string;
}

/** The credential fields that decide the TTS options. */
export interface ITtsCredentialLike {
	readonly id: string;
	readonly providerId: string;
	readonly cachedModels?: readonly string[];
	readonly customUrl?: string;
	readonly isEnabled?: boolean;
}

const GEMINI_MODELS: readonly ITtsModelOption[] = [
	{ id: 'gemini-2.5-flash-preview-tts', badge: 'TTS Voice' },
	{ id: 'gemini-2.5-pro-preview-tts', badge: 'TTS HD' }
];
const OPENAI_MODELS: readonly ITtsModelOption[] = [
	{ id: 'tts-1', badge: 'TTS Standard' },
	{ id: 'tts-1-hd', badge: 'TTS HD' },
	{ id: 'gpt-4o-mini-tts', badge: 'GPT-4o TTS' }
];
const CUSTOM_OPENAI_MODELS: readonly ITtsModelOption[] = [
	{ id: 'tts-1', badge: 'TTS' },
	{ id: 'gpt-4o-mini-tts', badge: 'TTS' }
];

const GEMINI_VOICES: readonly string[] = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Zephyr', 'Leda', 'Orus'];
const OPENAI_VOICES: readonly string[] = ['alloy', 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'coral', 'sage', 'ash', 'ballad', 'verse'];
const CUSTOM_OPENAI_VOICES: readonly string[] = ['alloy', 'nova', 'shimmer', 'echo', 'onyx', 'fable', 'Kore', 'Puck'];

const WAV_ONLY: readonly ITtsFormatOption[] = [{ value: 'wav', label: 'WAV (only format returned)' }];
const OPENAI_FORMATS: readonly ITtsFormatOption[] = [
	{ value: 'mp3', label: 'MP3 (Default)' },
	{ value: 'wav', label: 'WAV' },
	{ value: 'opus', label: 'OPUS' },
	{ value: 'aac', label: 'AAC' }
];

/** Which cached model ids of a provider are TTS models this app can call. */
const CACHED_TTS_MODEL: Record<string, RegExp> = {
	// qwen3-tts-flash and its dated snapshots; the -realtime models need a WebSocket API and are left out
	[ALIYUN_PROVIDER_ID]: /^qwen3-tts-flash(-\d{4}-\d{2}-\d{2})?$/i,
	gemini: /^gemini[\w.-]*-tts$/i,
	openai: /^(tts-1(-hd)?(-\d+)?|gpt-4o-mini-tts[\w.-]*)$/i,
	'custom-openai': /tts/i
};

function providerKey(providerId: string | undefined): string {
	return providerId === ALIYUN_PROVIDER_ID || providerId === 'openai' || providerId === 'custom-openai' ? providerId : 'gemini';
}

/**
 * The TTS models offered for a provider / credential: the documented ones plus the TTS models among the credential's
 * cached models. An Alibaba Cloud credential of a region without TTS (US (Virginia)) has none.
 */
export function ttsModelsFor(providerId: string | undefined, cred?: ITtsCredentialLike): ITtsModelOption[] {
	const key = providerKey(providerId);
	if (key === ALIYUN_PROVIDER_ID && qwenTtsCredentialError(cred) !== undefined) {
		return [];
	}
	const base = key === ALIYUN_PROVIDER_ID ? QWEN_TTS_MODELS : key === 'openai' ? OPENAI_MODELS : key === 'custom-openai' ? CUSTOM_OPENAI_MODELS : GEMINI_MODELS;
	const out: ITtsModelOption[] = [...base];
	const re = CACHED_TTS_MODEL[key];
	for (const raw of cred?.cachedModels || []) {
		const id = String(raw).replace(/^models\//, '').trim();
		if (id && re.test(id) && !out.some(m => m.id === id)) {
			out.push({ id, badge: 'TTS' });
		}
	}
	return out;
}

/** CI-298: the TTS models of all accounts, for a card without an account: picking one picks its account too. */
export function ttsModelsOfAccounts<T extends ITtsCredentialLike & { readonly name: string }>(accounts: readonly T[]): (ITtsModelOption & { readonly account: T })[] {
	return accounts.filter(a => Object.keys(CACHED_TTS_MODEL).includes(a.providerId)).flatMap(a => ttsModelsFor(a.providerId, a).map(m => ({ id: m.id, badge: a.name, account: a })));
}

export function ttsVoicesFor(providerId: string | undefined): readonly string[] {
	const key = providerKey(providerId);
	return key === ALIYUN_PROVIDER_ID ? QWEN_TTS_VOICES : key === 'openai' ? OPENAI_VOICES : key === 'custom-openai' ? CUSTOM_OPENAI_VOICES : GEMINI_VOICES;
}

/** Formats the provider returns: Qwen and Gemini give WAV only (no conversion), OpenAI(-compatible) MP3/WAV/OPUS/AAC. */
export function ttsFormatsFor(providerId: string | undefined): readonly ITtsFormatOption[] {
	const key = providerKey(providerId);
	return key === 'openai' || key === 'custom-openai' ? OPENAI_FORMATS : WAV_ONLY;
}

/** A custom OpenAI endpoint may serve any model id; other providers take only their listed models. */
export function ttsAllowsCustomModelId(providerId: string | undefined): boolean {
	return providerId === 'custom-openai';
}

export interface ITtsSelection {
	readonly model?: string;
	readonly voice?: string;
	readonly format?: string;
}

export interface IReconciledTtsSelection {
	readonly model: string;
	readonly voice: string;
	readonly format: string;
	/** What had to be reset: voice and format to the provider's first valid option, the model to '' (the user picks one). */
	readonly changed: ReadonlyArray<'model' | 'voice' | 'format'>;
	/** Set when the credential cannot do TTS at all (e.g. the Alibaba Cloud US (Virginia) region). */
	readonly unavailable?: string;
}

/**
 * CI-298: the account for a provider when no account is picked: the one of the user's Default Model when it is of this
 * provider, else the only one that is switched on. With several (`enabled`) none is taken: the user picks one.
 */
export function ttsAccountOf<T extends { readonly id: string; readonly providerId: string; readonly name: string; readonly isEnabled?: boolean }>(credentials: readonly T[], providerId: string, defaultModel: IAgentModelReference | undefined): { readonly account: T | undefined; readonly enabled: readonly T[] } {
	const enabled = credentials.filter(c => c.isEnabled !== false && (c.id === providerId || c.providerId === providerId || c.name.toLowerCase() === providerId.toLowerCase()));
	return { account: enabled.find(c => c.id === defaultModel?.credentialId) ?? (enabled.length === 1 ? enabled[0] : undefined), enabled };
}

export function unknownTtsVoiceMessage(voice: string, model: string, voices: readonly string[]): string {
	return `The voice '${voice}' does not exist for the speech model '${model}'. Pick one of its voices: ${voices.join(', ')}.`;
}

/**
 * CI-298: the Speech Model as long as the user has not touched the setting: qwen3-tts-flash with the voice Cherry, on the
 * Alibaba Cloud account whose region can speak (also when it is switched off: speaking then names it). Without such an
 * account, or with several to choose from: undefined, the user picks.
 */
export function standardSpeechModel(credentials: readonly ITtsCredentialLike[]): ISpeechModelReference | undefined {
	const able = credentials.filter(c => c.providerId === ALIYUN_PROVIDER_ID && qwenTtsCredentialError(c) === undefined);
	const enabled = able.filter(c => c.isEnabled !== false);
	const from = enabled.length ? enabled : able;
	return from.length === 1 ? { providerId: ALIYUN_PROVIDER_ID, modelId: 'qwen3-tts-flash', credentialId: from[0].id, voice: 'Cherry' } : undefined;
}

export interface ISpeechModelGroup {
	readonly label: string;
	readonly models: ReadonlyArray<{ readonly label: string; readonly ref: ISpeechModelReference; readonly selected: boolean }>;
}

/**
 * CI-298: the list of the Speech Model setting: every model of the enabled accounts (whether a model can speak is not
 * judged here) and the documented TTS models of its provider, which some providers leave out of their model list. The
 * current pick is always in it, also when its account is gone or switched off or no longer lists the model.
 */
export function speechModelGroups(credentials: ReadonlyArray<ITtsCredentialLike & { readonly name: string }>, current: ISpeechModelReference | undefined): ISpeechModelGroup[] {
	const out: ISpeechModelGroup[] = [];
	let found = false;
	for (const cred of credentials.filter(c => c.isEnabled !== false)) {
		// a custom endpoint has no documented models: only what its own list says
		const documented = cred.providerId === ALIYUN_PROVIDER_ID || cred.providerId === 'openai' || cred.providerId === 'gemini' ? ttsModelsFor(cred.providerId, cred).map(m => m.id) : [];
		const listed = (cred.cachedModels || []).map(m => String(m).replace(/^models\//, '').trim()).filter(m => !!m);
		const ids = [...new Set([...listed, ...documented])].sort((a, b) => a.localeCompare(b));
		if (ids.length) {
			out.push({
				label: `${cred.name} (${cred.providerId})`,
				models: ids.map(id => {
					const selected = !found && !!current && current.modelId === id && (current.credentialId ? current.credentialId === cred.id : current.providerId === cred.providerId);
					found = found || selected;
					return { label: id, ref: selected ? current : { providerId: cred.providerId, modelId: id, credentialId: cred.id }, selected };
				})
			});
		}
	}
	if (current && !found) {
		const cred = credentials.find(c => c.id === current.credentialId);
		const why = !cred ? 'its account was not found' : cred.isEnabled === false ? `its account ${cred.name} is switched off` : `not in the list of ${cred.name}`;
		out.unshift({ label: 'Picked now', models: [{ label: `${current.modelId} (${why})`, ref: current, selected: true }] });
	}
	return out;
}

/**
 * Keeps what fits the provider / credential; an empty voice and a format it does not have become the first valid option.
 * CI-298: a stored model or voice is never replaced by another one (making audio then says what is wrong); when the user changes the account (`accountChanged`) and the model does not belong to
 * the new one, the card has no model of its own any more, and an unknown voice becomes the first one.
 */
export function reconcileTtsSelection(providerId: string | undefined, cred: ITtsCredentialLike | undefined, sel: ITtsSelection, accountChanged = false): IReconciledTtsSelection {
	const changed: Array<'model' | 'voice' | 'format'> = [];
	const unavailable = providerKey(providerId) === ALIYUN_PROVIDER_ID ? qwenTtsCredentialError(cred) : undefined;

	const models = ttsModelsFor(providerId, cred);
	let model = (sel.model || '').trim();
	const modelOk = models.some(m => m.id === model) || (ttsAllowsCustomModelId(providerId) && !!model);
	if (model && !modelOk && accountChanged) {
		model = '';
		changed.push('model');
	}

	const voices = ttsVoicesFor(providerId);
	let voice = (sel.voice || '').trim();
	const matchedVoice = voices.find(v => v.toLowerCase() === voice.toLowerCase());
	if (matchedVoice) {
		voice = matchedVoice;
	} else if (!voice || accountChanged) {
		voice = voices[0];
		changed.push('voice');
	}

	const formats = ttsFormatsFor(providerId);
	let format = (sel.format || '').trim().toLowerCase();
	if (!formats.some(f => f.value === format)) {
		format = formats[0].value;
		changed.push('format');
	}

	return { model, voice, format, changed, unavailable };
}
