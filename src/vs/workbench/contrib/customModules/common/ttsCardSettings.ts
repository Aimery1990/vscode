/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { getGlobalSpeechModel, ISpeechModelReference, SPEECH_MODEL_SETTING_PLACE } from '../../agentsManager/common/agentsManager.js';
import { defaultTtsVoiceFor } from '../../agentsManager/common/qwenTts.js';
import { ttsVoicesFor } from '../../agentsManager/common/ttsProviderOptions.js';

/*
 * CI-238 (ANYAG-0998): the settings of an Audio / TTS card (key, provider, model, voice, format, language, auto play,
 * speed, "show the speech text") have ONE rule, used by the ticket page (what the card shows and its own Generate) and
 * by a ticket run:
 *
 * - the card's settings (the template's card, or a Freestyle ticket's structure) are the default;
 * - a template ticket keeps its own settings only where the user changed them on the card: saved in the ticket value
 *   with `ttsCustomized: true` (key, provider, model and voice always together);
 * - a Freestyle ticket has no template: its structure is the one set of settings (edits on the page are saved there);
 * - a run never writes settings into the value (it writes only the audio file it made). Older runs copied all settings
 *   into the value every time; such a value (no `ttsCustomized`, never saved by the page, which always wrote
 *   `ttsPlaybackRate`) keeps no settings of its own.
 */

/** The settings of a TTS card that a ticket value may hold. */
export const TTS_SETTING_KEYS = ['targetCredentialId', 'targetProvider', 'targetModel', 'ttsVoice', 'ttsFormat', 'ttsLanguage', 'ttsAutoPlay', 'ttsPlaybackRate', 'ttsShowSpeechTextInTicket'] as const;
export type TtsSettingKey = typeof TTS_SETTING_KEYS[number];

/** Settings that belong together: the voice and model depend on the provider, the key decides the provider. */
const TTS_TARGET_GROUP: readonly TtsSettingKey[] = ['targetCredentialId', 'targetProvider', 'targetModel', 'ttsVoice'];

/** What a run writes into the card's value (the audio it made). */
export const TTS_RUN_VALUE_KEYS = ['audioFileName', 'audioRelativePath', 'lastGenerated', 'lastSynthesizedText'] as const;

export interface ITtsCardSettings {
	readonly targetCredentialId: string;
	readonly targetProvider: string;
	/** CI-298: '' = the card has no model of its own (it speaks with the Speech Model, see ttsTargetOf). */
	readonly targetModel: string;
	readonly ttsVoice: string;
	readonly ttsFormat: string;
	readonly ttsLanguage: string;
	readonly ttsAutoPlay: boolean;
	readonly ttsPlaybackRate: number;
	readonly ttsShowSpeechTextInTicket: boolean;
}

/** The card's settings (a template's card or a Freestyle structure's). */
export type ITtsCardSource = { readonly [K in TtsSettingKey]?: unknown };

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** The value of a TTS card as an object; undefined: none / plain text. */
export function ttsValueObject(value: unknown): Record<string, unknown> | undefined {
	if (isRecord(value)) {
		return value;
	}
	if (typeof value === 'string' && value.trim().startsWith('{')) {
		try {
			const parsed: unknown = JSON.parse(value.trim());
			return isRecord(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** Whether the settings in a TTS card's ticket value count (see the file comment). */
export function ttsValueHasOwnSettings(value: Record<string, unknown> | undefined): boolean {
	if (!value) {
		return false;
	}
	if (typeof value.ttsCustomized === 'boolean') {
		return value.ttsCustomized;
	}
	// older values: the page always wrote ttsPlaybackRate, a run never did
	return value.ttsPlaybackRate !== undefined;
}

function set(v: unknown): boolean {
	return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
}

function resolve(src: Readonly<Record<string, unknown>>): ITtsCardSettings {
	const provider = set(src.targetProvider) ? String(src.targetProvider) : 'gemini';
	const rate = Number(src.ttsPlaybackRate);
	return {
		targetCredentialId: set(src.targetCredentialId) ? String(src.targetCredentialId) : '',
		targetProvider: provider,
		targetModel: set(src.targetModel) ? String(src.targetModel) : '',
		ttsVoice: set(src.ttsVoice) ? String(src.ttsVoice) : set(src.targetModel) ? defaultTtsVoiceFor(provider) : '',
		ttsFormat: (set(src.ttsFormat) ? String(src.ttsFormat) : 'mp3').toLowerCase(),
		ttsLanguage: set(src.ttsLanguage) ? String(src.ttsLanguage) : '',
		ttsAutoPlay: Boolean(src.ttsAutoPlay),
		ttsPlaybackRate: Number.isFinite(rate) && rate >= 0.25 && rate <= 2.5 ? rate : 1.0,
		ttsShowSpeechTextInTicket: Boolean(src.ttsShowSpeechTextInTicket)
	};
}

/** Who speaks: the account, provider, model and voice of one synthesis. */
export type ITtsTarget = Pick<ITtsCardSettings, 'targetCredentialId' | 'targetProvider' | 'targetModel' | 'ttsVoice'>;

/**
 * CI-298: who speaks for a card or step: its own model exactly as stored, else the user's Speech Model (its provider,
 * account and model together; the card's voice only when that provider has it). Undefined: neither is picked, so nothing
 * can be spoken; no other model is ever used.
 */
export function ttsTargetOf(own: Partial<ITtsTarget>, speech: ISpeechModelReference | undefined): ITtsTarget | undefined {
	if (set(own.targetModel)) {
		return { targetCredentialId: own.targetCredentialId ?? '', targetProvider: own.targetProvider ?? '', targetModel: own.targetModel!, ttsVoice: own.ttsVoice ?? '' };
	}
	if (!speech) {
		return undefined;
	}
	const voices = ttsVoicesFor(speech.providerId);
	const ownVoice = (own.ttsVoice ?? '').trim().toLowerCase();
	return {
		targetCredentialId: speech.credentialId ?? '', targetProvider: speech.providerId, targetModel: speech.modelId,
		ttsVoice: voices.find(v => v.toLowerCase() === ownVoice) ?? speech.voice ?? voices[0]
	};
}

/** CI-298: the model as a card shows it: its own, else the Speech Model by name, else the request to pick one. */
export function ttsModelLabel(model: string | undefined, speech: ISpeechModelReference | undefined = getGlobalSpeechModel()): string {
	return set(model) ? model! : speech ? `Speech Model (${speech.modelId})` : 'Pick a model';
}

/** CI-298: the entry of a card's account list for its own account when that is switched off, gone, or still to be picked. */
export const MISSING_TTS_ACCOUNT = 'missing-tts-account';

export function ttsMissingAccountLabel(credentials: ReadonlyArray<{ readonly id: string; readonly name: string; readonly providerId: string; readonly isEnabled?: boolean }>, credentialId: string | undefined, providerId: string | undefined): string {
	const cred = credentials.find(c => c.id === credentialId);
	const provider = (providerId || '').toUpperCase();
	return cred ? `${cred.name} (switched off)` : credentialId ? 'Account not found'
		: credentials.some(c => c.isEnabled !== false && c.providerId === providerId) ? `Pick an account (${provider})` : `No enabled account (${provider})`;
}

/** CI-298: why a card or step cannot speak: no model on it and no Speech Model. */
export function noTtsModelMessage(cardLabel: string): string {
	return `No speech model is picked for the card '${cardLabel}'. Pick one in ${SPEECH_MODEL_SETTING_PLACE}, or on the card at 'AI Model'.`;
}

/**
 * CI-238: the settings of a TTS card: what the card shows and what every run of it uses. `value`: the card's ticket
 * value. `freestyle`: a Freestyle ticket (field = its structure; a value setting fills only what the structure lacks).
 */
export function ttsCardSettings(field: ITtsCardSource, value: unknown, freestyle: boolean): ITtsCardSettings {
	const own = ttsValueObject(value);
	const merged: Record<string, unknown> = {};
	for (const k of TTS_SETTING_KEYS) {
		merged[k] = field[k];
	}
	if (own && (freestyle || ttsValueHasOwnSettings(own))) {
		const takes = (k: TtsSettingKey) => own[k] !== undefined && (!freestyle || !set(field[k]));
		// a Freestyle structure that sets any of the group decides the whole group
		const groupFromValue = TTS_TARGET_GROUP.some(k => own[k] !== undefined) && (!freestyle || !TTS_TARGET_GROUP.some(k => set(field[k])));
		if (groupFromValue) {
			// key, provider, model and voice together (never this ticket's model with the card's key)
			TTS_TARGET_GROUP.forEach(k => merged[k] = own[k]);
		}
		for (const k of TTS_SETTING_KEYS) {
			if (!TTS_TARGET_GROUP.includes(k) && takes(k)) {
				merged[k] = own[k];
			}
		}
	}
	return resolve(merged);
}

/**
 * CI-238: the settings a template ticket's page saves into the card's value: only those that differ from the card's
 * (template) settings (the key, provider, model and voice together); `undefined`: none differs (the template's apply).
 */
export function ttsOwnSettings(field: ITtsCardSource, shown: ITtsCardSettings): Partial<ITtsCardSettings> | undefined {
	const base = resolve(field as Record<string, unknown>);
	const out: Record<string, unknown> = {};
	if (TTS_TARGET_GROUP.some(k => base[k] !== shown[k])) {
		TTS_TARGET_GROUP.forEach(k => out[k] = shown[k]);
	}
	for (const k of TTS_SETTING_KEYS) {
		if (!TTS_TARGET_GROUP.includes(k) && base[k] !== shown[k]) {
			out[k] = shown[k];
		}
	}
	return Object.keys(out).length ? out as Partial<ITtsCardSettings> : undefined;
}

/**
 * CI-238: the value a run of a TTS card writes: the card's value as it is (its text, display text and own settings
 * untouched; setting copies that do not count dropped) with the audio the run made (`result`). A run never writes
 * settings and never copies the template's text into the value.
 */
export function ttsValueAfterRun(field: ITtsCardSource, current: unknown, result: Readonly<Record<string, unknown>>, freestyle: boolean): Record<string, unknown> {
	const now = ttsValueObject(current) ?? (typeof current === 'string' && current.trim() ? { displayText: current.trim() } : {});
	const out: Record<string, unknown> = { ...now };
	if (freestyle) {
		// a Freestyle card: the structure's settings; a value setting stays only where the structure has none
		const groupInStructure = TTS_TARGET_GROUP.some(k => set(field[k]));
		TTS_SETTING_KEYS.forEach(k => (set(field[k]) || (groupInStructure && TTS_TARGET_GROUP.includes(k))) && delete out[k]);
		delete out.ttsCustomized;
	} else if (!ttsValueHasOwnSettings(now)) {
		TTS_SETTING_KEYS.forEach(k => delete out[k]);
		delete out.ttsCustomized;
	}
	for (const [k, v] of Object.entries(result)) {
		if (v !== undefined) {
			out[k] = v;
		}
	}
	return out;
}
