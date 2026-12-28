/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { StringSHA1 } from '../../../../base/common/hash.js';
import { BUILT_IN_MODEL_LEVELS } from './builtInModelLevels.js';
import { IModelLevels, IModelLevelTable, lookupModelLevels, modelNameForms, parseModelLevelTable, sortLevels, ThinkingApi } from './thinkingLevels.js';

/*
 * CI-273: what is known about the thinking levels of each model, in the order it counts: the table of our server (or
 * its saved copy, or the copy built into the app), then the provider's own model list. Anything else is unknown. What a
 * refusal of a known level taught wins until the table changes. Stored: a hash of the address, model names and level
 * names; never a key, a prompt or an answer.
 */

/** Where the lists and the learned part are kept (per account, on this computer). */
export interface IThinkingMemoryStorage {
	load(): string | undefined;
	save(text: string): void;
}

/** What a refusal taught: the levels the server named, or (undefined) nothing: the model counts as unknown. */
interface ILearnedNote {
	readonly levels?: readonly string[];
	/** The table version it was learned with; it counts until the table changes. */
	readonly table: string;
}

export interface IThinkingTarget {
	readonly providerId: string;
	readonly baseUrl?: string;
	readonly model: string;
}

const MAX_NOTES = 300;
const MAX_LISTS = 20;
const TABLE_PROVIDERS = ['openai', 'anthropic', 'gemini', 'aliyun'];

/** The provider name in the table: every own endpoint is `custom`. */
export function tableProvider(providerId: string): string {
	return TABLE_PROVIDERS.includes(providerId) ? providerId : 'custom';
}

/** A name for an endpoint that holds no key, user name or query: the provider, or a hash of host and path. */
export function thinkingEndpointKey(providerId: string, baseUrl?: string): string {
	const provider = tableProvider(providerId);
	if (provider !== 'custom') {
		return provider;
	}
	const m = (baseUrl || '').trim().match(/^[a-z][a-z0-9+.-]*:\/\/(?:[^/?#]*@)?([^/?#]*)([^?#]*)/i);
	const place = m ? `${m[1].toLowerCase()}${m[2].replace(/\/+$/, '').replace(/\/(?:chat\/completions|completions|responses|models)$/, '')}` : '';
	const sha = new StringSHA1();
	sha.update(place);
	return `custom#${sha.digest().slice(0, 12)}`;
}

type StoredLevels = [levels: string[], defaultLevel?: string];

interface IStored {
	readonly learned: Record<string, ILearnedNote>;
	readonly lists: Record<string, Record<string, StoredLevels>>;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const levelsOf = (v: unknown): string[] => Array.isArray(v) ? sortLevels(v.filter((l): l is string => typeof l === 'string')) : [];

/** Reads the stored text (parts that are not valid are left out). */
function parseStored(text: string | undefined): IStored {
	const out: IStored = { learned: {}, lists: {} };
	let json: unknown;
	try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
	if (!isObject(json)) {
		return out;
	}
	for (const [key, note] of Object.entries(isObject(json.learned) ? json.learned : {})) {
		if (isObject(note) && typeof note.table === 'string') {
			const levels = levelsOf(note.levels);
			out.learned[key] = { table: note.table, ...(levels.length ? { levels } : {}) };
		}
	}
	for (const [endpoint, list] of Object.entries(isObject(json.lists) ? json.lists : {})) {
		const models: Record<string, StoredLevels> = {};
		for (const [id, entry] of Object.entries(isObject(list) ? list : {})) {
			const levels = Array.isArray(entry) ? levelsOf(entry[0]) : [];
			if (levels.length) {
				const def = (entry as unknown[])[1];
				models[id] = typeof def === 'string' ? [levels, def] : [levels];
			}
		}
		out.lists[endpoint] = models;
	}
	return out;
}

export class ThinkingMemory {
	private readonly _onDidChange = new Emitter<void>();
	/** The table, a list or something learned changed: controls show the levels again. */
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private readonly _onDidPickModel = new Emitter<string | undefined>();
	/** The user picked a model somewhere (its credential, when known): the table and list are asked for again. */
	readonly onDidPickModel: Event<string | undefined> = this._onDidPickModel.event;

	private table: IModelLevelTable | undefined;
	private storage: IThinkingMemoryStorage | undefined;
	private stored: IStored | undefined;

	constructor(builtIn: unknown = BUILT_IN_MODEL_LEVELS) {
		this.table = parseModelLevelTable(builtIn);
	}

	get tableVersion(): string {
		return this.table?.version ?? '';
	}

	/** Uses a checked table from now on. */
	setTable(table: IModelLevelTable): void {
		if (table.version !== this.table?.version) {
			this.table = table;
			this._onDidChange.fire();
		}
	}

	/** Called wherever the user picks a model. Returns at once: nothing waits for the table. */
	modelPicked(credentialId?: string): void {
		this._onDidPickModel.fire(credentialId);
	}

	attach(storage: IThinkingMemoryStorage | undefined): void {
		this.storage = storage;
		this.reload();
	}

	/** Reads the stored part again (another window changed it). */
	reload(): void {
		this.stored = undefined;
		this._onDidChange.fire();
	}

	private data(): IStored {
		if (!this.stored) {
			let text: string | undefined;
			try { text = this.storage?.load(); } catch { text = undefined; }
			this.stored = parseStored(text);
		}
		return this.stored;
	}

	private change(update: (data: IStored) => void): void {
		if (this.storage) {
			// another window may have saved something since
			this.stored = undefined;
		}
		const data = this.data();
		update(data);
		try { this.storage?.save(JSON.stringify(data)); } catch { /* kept in memory only */ }
		this._onDidChange.fire();
	}

	private noteKey(target: IThinkingTarget, api: ThinkingApi): string {
		return `${thinkingEndpointKey(target.providerId, target.baseUrl)} ${api} ${target.model.trim().toLowerCase()}`;
	}

	/** The model's levels on one API; undefined: unknown (no strength can be chosen or sent). */
	known(target: IThinkingTarget, api: ThinkingApi): IModelLevels | undefined {
		if (!target.model.trim()) {
			return undefined;
		}
		const data = this.data();
		let base = lookupModelLevels(this.table, tableProvider(target.providerId), target.model, api);
		if (!base) {
			const list = data.lists[thinkingEndpointKey(target.providerId, target.baseUrl)];
			const form = list && modelNameForms(target.model).find(f => Object.hasOwn(list, f));
			base = form ? { levels: list[form][0], ...(list[form][1] ? { defaultLevel: list[form][1] } : {}) } : undefined;
		}
		const key = this.noteKey(target, api);
		const note = Object.hasOwn(data.learned, key) ? data.learned[key] : undefined;
		if (base && note?.table === this.tableVersion) {
			return note.levels ? { levels: note.levels, ...(base.defaultLevel ? { defaultLevel: base.defaultLevel } : {}) } : undefined;
		}
		return base;
	}

	/** Remembers what a refusal taught (`levels` undefined: it named none, the model counts as unknown). */
	learn(target: IThinkingTarget, api: ThinkingApi, levels: readonly string[] | undefined): void {
		this.change(data => {
			const key = this.noteKey(target, api);
			for (const [k, note] of Object.entries(data.learned)) {
				if (k === key || note.table !== this.tableVersion) {
					delete data.learned[k];
				}
			}
			data.learned[key] = { table: this.tableVersion, ...(levels?.length ? { levels } : {}) };
			for (const k of Object.keys(data.learned).slice(0, -MAX_NOTES)) {
				delete data.learned[k];
			}
		});
	}

	hasListed(endpoint: string): boolean {
		return Object.hasOwn(this.data().lists, endpoint);
	}

	/** The levels in the model list of an endpoint (see levelsFromModelList). */
	setListed(endpoint: string, models: Readonly<Record<string, IModelLevels>>): void {
		const list: Record<string, StoredLevels> = {};
		for (const [id, m] of Object.entries(models)) {
			list[id] = m.defaultLevel ? [[...m.levels], m.defaultLevel] : [[...m.levels]];
		}
		if (JSON.stringify(this.data().lists[endpoint] ?? {}) === JSON.stringify(list)) {
			return;
		}
		this.change(data => {
			delete data.lists[endpoint];
			data.lists[endpoint] = list;
			for (const k of Object.keys(data.lists).slice(0, -MAX_LISTS)) {
				delete data.lists[k];
			}
		});
	}
}

/** The one memory of this window. */
export const thinkingMemory = new ThinkingMemory();
