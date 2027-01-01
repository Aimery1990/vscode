/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { CHECK_CONFIG_KEYS } from './checkComponent.js';
import { GIT_CONFIG_KEYS } from './gitComponent.js';
import { QUIZ_CONFIG_KEYS } from './quizComponent.js';
import { SCHEDULE_CONFIG_KEYS } from './scheduleComponent.js';
import { SHELL_CONFIG_KEYS } from './shellComponent.js';

/*
 * CI-238 (ANYAG-0998), the CI-236 rule for the other card types: a Freestyle ticket has no template, so a card's
 * settings have ONE place: the ticket's structure (`.agents/freestyle_schema.json`, set in "Component settings..." and
 * on the card on the ticket). The card's ticket value keeps only what is not a setting: the user's content, the run's
 * result and state (last result, Confirm mark, attempts ...).
 *
 * - Reading (the card on the page, a run, the dialog): the structure's settings; a setting copy in the value (written
 *   there by an older version) is used only where the structure has none. Except Schedule (CI-330): its value copy wins,
 *   because that is the time the ticket really starts at (the scheduler always read it so); the next save of the card
 *   moves it into the structure.
 * - Writing (the card on the page, the dialog): settings into the structure, the rest into the value.
 *
 * Template tickets are not affected: there the value keeps the ticket's own settings over the template's (shown on the
 * card as such).
 */

/** A setting of a card type: its key in the ticket value and in the structure field. */
export interface IFreestyleSettingKey {
	readonly value: string;
	readonly structure: string;
}

const same = (keys: readonly string[]): readonly IFreestyleSettingKey[] => keys.map(k => ({ value: k, structure: k }));

const FREESTYLE_SETTING_KEYS: Readonly<Record<string, readonly IFreestyleSettingKey[]>> = {
	shell: same(SHELL_CONFIG_KEYS),
	check: same(CHECK_CONFIG_KEYS),
	schedule: same(SCHEDULE_CONFIG_KEYS),
	git: same(GIT_CONFIG_KEYS),
	quiz: same(QUIZ_CONFIG_KEYS),
	// the card's "Write to database automatically" box
	table: [{ value: 'autoWriteDb', structure: 'tableAutoWriteDb' }]
};

/** The settings of a card type that live in a Freestyle structure (undefined: the type has none of this kind). */
export function freestyleSettingKeys(type: string | undefined): readonly IFreestyleSettingKey[] | undefined {
	return FREESTYLE_SETTING_KEYS[(type || '').toLowerCase()];
}

/** CI-330: a setting copy left in the value of these cards wins over the structure's: it is what really runs. */
function valueCopyWins(type: string | undefined): boolean {
	return (type || '').toLowerCase() === 'schedule';
}

/**
 * CI-330: the setting copies a Freestyle card's value still has that win over the structure's (structure key names), and
 * the value without them: to be put into the structure by whatever saves the card next, so a save of one setting never
 * changes the others. Undefined: there are none.
 */
export function winningValueCopies(type: string | undefined, value: unknown): { structurePatch: Record<string, unknown>; value: Record<string, unknown> } | undefined {
	const obj = valueCopyWins(type) ? cardValueObject(value) : undefined;
	if (!obj) {
		return undefined;
	}
	const structurePatch: Record<string, unknown> = {};
	for (const k of freestyleSettingKeys(type) ?? []) {
		if (isSet(obj[k.value])) {
			structurePatch[k.structure] = obj[k.value];
		}
	}
	return Object.keys(structurePatch).length ? { structurePatch, value: splitFreestyleCardValue(type, obj).value } : undefined;
}

function isSet(v: unknown): boolean {
	return v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
}

function isRecord(v: unknown): v is Record<string, unknown> {
	return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** A card's value as an object (a JSON text or an object); undefined: none or not JSON. */
export function cardValueObject(value: unknown): Record<string, unknown> | undefined {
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

/**
 * CI-238: what a run (and the panel) reads of a Freestyle card's value: the value without the setting copies the
 * structure has (they never win); a setting the structure lacks stays (it still fills in). Same form as given (text in,
 * text out); unchanged when the type has no such settings or the value is not JSON.
 */
export function freestyleValueForRun<T>(type: string | undefined, structure: Readonly<object> | undefined, value: T): T {
	const keys = valueCopyWins(type) ? undefined : freestyleSettingKeys(type);
	const obj = keys ? cardValueObject(value) : undefined;
	if (!keys || !obj) {
		return value;
	}
	const out = { ...obj };
	let changed = false;
	for (const k of keys) {
		if (Object.prototype.hasOwnProperty.call(out, k.value) && isSet(Reflect.get(structure ?? {}, k.structure))) {
			delete out[k.value];
			changed = true;
		}
	}
	if (!changed) {
		return value;
	}
	return (typeof value === 'string' ? JSON.stringify(out) : out) as T;
}

/**
 * CI-238: a Freestyle card's one set of settings, under the VALUE's key names (what a card's panel works with): the
 * structure's, with a setting only the value still has.
 */
export function freestyleCardSettings(type: string | undefined, structure: Readonly<object> | undefined, value: unknown): Record<string, unknown> {
	const keys = freestyleSettingKeys(type) ?? [];
	const obj = cardValueObject(value) ?? {};
	const out: Record<string, unknown> = {};
	for (const k of keys) {
		const s = Reflect.get(structure ?? {}, k.structure);
		if (isSet(s) && !(valueCopyWins(type) && isSet(obj[k.value]))) {
			out[k.value] = s;
		} else if (obj[k.value] !== undefined) {
			out[k.value] = obj[k.value];
		}
	}
	return out;
}

/**
 * CI-238: splits a value a Freestyle card's panel wants to save: `structure` gets every setting (under the structure's
 * key names; `undefined`: remove it, the default applies), `value` keeps the rest (content, result, state).
 */
export function splitFreestyleCardValue(type: string | undefined, value: Readonly<Record<string, unknown>>): { structure: Record<string, unknown>; value: Record<string, unknown> } {
	const keys = freestyleSettingKeys(type) ?? [];
	const structure: Record<string, unknown> = {};
	const rest: Record<string, unknown> = { ...value };
	for (const k of keys) {
		structure[k.structure] = isSet(value[k.value]) ? value[k.value] : undefined;
		delete rest[k.value];
	}
	return { structure, value: rest };
}

/** CI-238: a Freestyle card's value without any setting (they are saved in the structure). */
export function freestyleValueWithoutSettings(type: string | undefined, value: Readonly<Record<string, unknown>>): Record<string, unknown> {
	return splitFreestyleCardValue(type, value).value;
}

/** Writes `patch` onto a structure field (in place): a value sets the key, `undefined` removes it. */
export function applyFieldPatch(field: object, patch: Readonly<Record<string, unknown>>): void {
	for (const [k, v] of Object.entries(patch)) {
		if (v === undefined) {
			Reflect.deleteProperty(field, k);
		} else {
			Reflect.set(field, k, v);
		}
	}
}

const sameJson = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

/**
 * CI-238 (F6): the structure a "Component settings..." dialog saves. The dialog edited a copy (`original` when it was
 * opened, `edited` now); the structure may have changed meanwhile (`current`: an AI tool, the card on the page, Always
 * allow during a run). Only what the dialog changed is applied to `current`, key by key per card (by id); every other
 * change in `current` stays. A card the dialog added is appended, one it removed is removed.
 */
export function mergeStructureEdit(original: ICustomModule, edited: ICustomModule, current: ICustomModule): ICustomModule {
	const out: ICustomModule = JSON.parse(JSON.stringify(current));
	const top = new Set([...Object.keys(original), ...Object.keys(edited)]);
	top.delete('fields');
	for (const k of top) {
		const o = Reflect.get(original, k), e = Reflect.get(edited, k);
		if (!sameJson(o, e)) {
			if (e === undefined) {
				Reflect.deleteProperty(out, k);
			} else {
				Reflect.set(out, k, JSON.parse(JSON.stringify(e)));
			}
		}
	}
	const idOf = (f: ICustomField) => (f.id || '').toLowerCase();
	const before = new Map((original.fields ?? []).map(f => [idOf(f), f]));
	const after = new Map((edited.fields ?? []).map(f => [idOf(f), f]));
	let fields = [...(out.fields ?? [])];
	for (const [id, e] of after) {
		const o = before.get(id);
		const target = fields.find(f => idOf(f) === id);
		if (!o) {
			if (!target) {
				fields.push(JSON.parse(JSON.stringify(e)));
			}
			continue;
		}
		if (!target) {
			continue; // removed meanwhile: it stays removed
		}
		for (const k of new Set([...Object.keys(o), ...Object.keys(e)])) {
			const ov = Reflect.get(o, k), ev = Reflect.get(e, k);
			if (!sameJson(ov, ev)) {
				if (ev === undefined) {
					Reflect.deleteProperty(target, k);
				} else {
					Reflect.set(target, k, JSON.parse(JSON.stringify(ev)));
				}
			}
		}
	}
	for (const id of before.keys()) {
		if (!after.has(id)) {
			fields = fields.filter(f => idOf(f) !== id);
		}
	}
	out.fields = fields;
	return out;
}

/**
 * CI-238: card content a ticket keeps in its value, which wins over the card's default in its settings (the F21 rule of
 * media files): a Voice Note's recordings, a Browser card's URL. The page, a run and the "Component settings..." dialog
 * all show / use the ticket's copy when it has one; the dialog saves a change of it into the value (the card keeps its
 * default). Value key and structure key.
 */
const VALUE_FIRST_CONTENT: Readonly<Record<string, readonly IFreestyleSettingKey[]>> = {
	voice_note: [{ value: 'voiceClips', structure: 'voiceClips' }, { value: 'voiceTranscript', structure: 'voiceTranscript' }],
	browser: [{ value: 'url', structure: 'defaultUrl' }]
};

export function valueFirstContentKeys(type: string | undefined): readonly IFreestyleSettingKey[] | undefined {
	return VALUE_FIRST_CONTENT[(type || '').toLowerCase()];
}

/** CI-238: a Voice Note's recordings and transcript: the ticket value's when it has them, else the card's. */
export function voiceNoteContent<C>(field: { readonly voiceClips?: readonly C[]; readonly voiceTranscript?: string }, value: unknown): { clips: C[]; transcript: string } {
	const obj = cardValueObject(value);
	const clips = obj && Array.isArray(obj.voiceClips) ? obj.voiceClips as C[] : Array.isArray(field.voiceClips) ? [...field.voiceClips] : [];
	const transcript = obj && typeof obj.voiceTranscript === 'string' ? obj.voiceTranscript : (field.voiceTranscript || '');
	return { clips, transcript };
}

/**
 * CI-238: a card value an AI writes (anyagent_update_ticket '/Custom/<card>'), made to follow the one rule of the card:
 * - a Freestyle ticket: the settings in it go into the card's structure (`structurePatch`, structure key names), the
 *   value keeps the rest (Shell, Check, Schedule, Git, Quiz, Table; AI Prompt provider / model / key / Pre-injected
 *   prompt; TTS settings);
 * - a template ticket: an AI Prompt value naming a provider / model / key is this ticket's own choice
 *   (`userCustomizedTarget: true`), one with a Pre-injected prompt its own text (`preInjectedCustomized: true`); a TTS
 *   value with settings keeps them as its own (`ttsCustomized: true`); otherwise they would not be used.
 * Unchanged when nothing applies.
 */
export function aiWrittenCardValue(type: string | undefined, written: Readonly<Record<string, unknown>>, freestyle: boolean): { value: Record<string, unknown>; structurePatch?: Record<string, unknown> } {
	const t = (type || '').toLowerCase();
	const value: Record<string, unknown> = { ...written };
	const has = (k: string) => written[k] !== undefined;
	if (t === 'prompt') {
		const target = ['targetProvider', 'targetModel', 'targetCredentialId'].filter(has);
		if (freestyle) {
			const patch: Record<string, unknown> = {};
			if (target.length && written.userCustomizedTarget !== false) {
				for (const k of ['targetProvider', 'targetModel', 'targetCredentialId']) {
					patch[k] = isSet(written[k]) ? written[k] : undefined;
				}
			}
			if (has('preInjectedPrompt') && written.preInjectedCustomized !== false) {
				patch.defaultContent = written.preInjectedPrompt;
			}
			if (has('promptThinking')) {
				patch.promptThinking = isSet(written.promptThinking) ? written.promptThinking : undefined; // CI-273
			}
			['promptThinking', 'targetProvider', 'targetModel', 'targetCredentialId', 'userCustomizedTarget', 'preInjectedPrompt', 'preInjectedCustomized'].forEach(k => delete value[k]);
			return Object.keys(patch).length ? { value, structurePatch: patch } : { value };
		}
		if (target.length && written.userCustomizedTarget === undefined) {
			value.userCustomizedTarget = true;
		}
		if (has('preInjectedPrompt') && written.preInjectedCustomized === undefined) {
			value.preInjectedCustomized = true;
		}
		return { value };
	}
	if (t === 'tts') {
		const keys = ['targetCredentialId', 'targetProvider', 'targetModel', 'ttsVoice', 'ttsFormat', 'ttsLanguage', 'ttsAutoPlay', 'ttsPlaybackRate', 'ttsShowSpeechTextInTicket'];
		const given = keys.filter(has);
		if (freestyle) {
			const patch: Record<string, unknown> = {};
			given.forEach(k => patch[k] = written[k]);
			keys.forEach(k => delete value[k]);
			delete value.ttsCustomized;
			return given.length ? { value, structurePatch: patch } : { value };
		}
		if (given.length && written.ttsCustomized === undefined) {
			value.ttsCustomized = true;
		}
		return { value };
	}
	if (freestyle && freestyleSettingKeys(t)) {
		const split = splitFreestyleCardValue(t, written);
		const patch = Object.fromEntries(Object.entries(split.structure).filter(([k]) => (freestyleSettingKeys(t) ?? []).some(s => s.structure === k && has(s.value))));
		return Object.keys(patch).length ? { value: split.value, structurePatch: patch } : { value };
	}
	return { value };
}
