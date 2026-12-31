/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter, Event } from '../../../../base/common/event.js';
import { ComponentType, getAllComponentSpecs, getComponentSpec } from '../../customModules/common/componentRegistry.js';

/*
 * UI-153 (ANYAG-0755): Market phase 1, "every Market item is an App" (design_market.md v0.2, sections 2 and 3).
 *
 * - An App is identified by its kind and its id. Phase 1 has one kind, `component`: the 37 components of the
 *   component registry (id = the component type, e.g. `browser`). Later kinds (e.g. ready-made cards built on a base
 *   component, "Send Slack message" = an HTTP card with preset settings) are added as new kinds; the store keeps
 *   entries of kinds it does not know, so nothing has to be redone.
 * - The installed Apps of this user are stored in `<AnyAgent global folder>/market/installed.json` (default
 *   `~/.anyagent/market/installed.json`); the env var ANYAGENT_MARKET_ROOT replaces the folder (tests).
 * - A new install gets DEFAULT_INSTALLED_COMPONENTS; a computer that already used AnyAgent gets every component
 *   (see decideFirstRunOrigin).
 * - "Not installed" only hides an App from the places that ADD new cards (toolboxes, pickers, the AI's list of addable
 *   components). Existing cards of a deleted component still open and run: the runtime never reads this state.
 */

/** The kinds of Market Apps. Phase 1: `component` (a component of the registry). */
export type MarketItemKind = 'component';
export const MARKET_ITEM_KINDS: readonly MarketItemKind[] = ['component'];

/** One Market App: kind + id (a component's id is its type, e.g. `browser`). */
export interface IMarketItemRef {
	readonly kind: MarketItemKind;
	readonly id: string;
}

/** Who put an entry into the installed list. */
export type MarketInstallSource = 'default' | 'existing-user' | 'user' | 'ai';

/** One entry of installed.json. `kind` is a string so entries of later kinds survive an older app. */
export interface IInstalledEntry {
	readonly kind: string;
	readonly id: string;
	readonly installedAt?: string;
	readonly by?: MarketInstallSource;
}

/** How the first installed list was made. */
export type MarketFirstRunOrigin = 'new-install' | 'existing-user';

/** Contents of installed.json. */
export interface IInstalledFile {
	readonly version: 1;
	readonly installed: readonly IInstalledEntry[];
	readonly updatedAt: string;
	readonly origin?: MarketFirstRunOrigin;
	/**
	 * CI-179: every component id the list has already been checked against (see {@link withNewDefaultComponents}). A
	 * component that is known but not installed was deleted by the user and is never added back by an update. Missing in
	 * lists written before CI-179: they know the components of UI-153 (every component except {@link COMPONENTS_ADDED_LATER}).
	 */
	readonly knownComponents?: readonly string[];
}

export const MARKET_INSTALLED_FILE_VERSION = 1;
/** Folder of the Market data, below the AnyAgent global folder. */
export const MARKET_SUBFOLDER = 'market';
export const MARKET_INSTALLED_FILE = 'installed.json';
/** Env var that replaces the Market folder (tests run on a temporary folder and never touch the real file). */
export const MARKET_ROOT_ENV = 'ANYAGENT_MARKET_ROOT';

/** The 28 components a new install starts with (design_market.md section 3; CI-179 adds Schedule, CI-220 Quiz, UI-178 Reader); the other 13 are in the Market for Get. */
export const DEFAULT_INSTALLED_COMPONENTS: readonly ComponentType[] = [
	'text', 'textarea', 'number', 'select', 'multiselect', 'switch', 'date', 'date_range', 'dynamic_list', 'attachment', 'reader',
	'parameters', 'output',
	'prompt', 'ai_agent',
	'python', 'shell', 'http_request',
	'table', 'display',
	'create_tickets', 'run_tickets', 'sub_workflow',
	'check', 'button_group', 'schedule', 'quiz'
];

/**
 * CI-179: components added to the registry after the Market list started (UI-153). An update adds them once to an
 * existing installed.json (when they are default components, or the list was made for an existing user, who had every
 * component), so nobody has to "Get" a new default component. Append new ones here.
 */
export const COMPONENTS_ADDED_LATER: readonly { readonly id: ComponentType; readonly since: string }[] = [
	{ id: 'schedule', since: 'CI-179' },
	{ id: 'quiz', since: 'CI-220' }
];

/** Every component type of the registry (all are Apps of kind `component`). */
export function allComponentIds(): string[] {
	return getAllComponentSpecs().map(spec => spec.type);
}

/** The line a card of a deleted component shows (template designer, ticket page, workflow node). */
export const DELETED_COMPONENT_NOTICE = 'This component is deleted. It still works here; get it again in the Market to add new ones.';
export const OPEN_IN_MARKET_LABEL = 'Open in Market';
/** Command that opens the Market at one App: args (id: string, kind?: MarketItemKind). */
export const OPEN_MARKET_ITEM_COMMAND_ID = 'anyagent.market.openItem';

// ---------------------------------------------------------------------------------------------
// installed.json
// ---------------------------------------------------------------------------------------------

function entryKey(kind: string, id: string): string {
	return `${kind}:${id}`;
}

/**
 * Reads installed.json text. Tolerant: a plain string entry is a component id; entries without an id are dropped;
 * duplicates are merged; entries of unknown kinds are kept. Returns undefined when the text is not a usable file.
 */
export function parseInstalledFile(text: string | undefined): IInstalledFile | undefined {
	if (!text || !text.trim()) {
		return undefined;
	}
	let raw: unknown;
	try {
		raw = JSON.parse(text);
	} catch {
		return undefined;
	}
	if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { installed?: unknown }).installed)) {
		return undefined;
	}
	const obj = raw as { installed: unknown[]; updatedAt?: unknown; origin?: unknown };
	const seen = new Set<string>();
	const installed: IInstalledEntry[] = [];
	for (const item of obj.installed) {
		let entry: IInstalledEntry | undefined;
		if (typeof item === 'string') {
			entry = { kind: 'component', id: item.trim() };
		} else if (item && typeof item === 'object' && typeof (item as { id?: unknown }).id === 'string') {
			const i = item as { id: string; kind?: unknown; installedAt?: unknown; by?: unknown };
			entry = {
				kind: typeof i.kind === 'string' && i.kind.trim() ? i.kind.trim() : 'component',
				id: i.id.trim(),
				...(typeof i.installedAt === 'string' ? { installedAt: i.installedAt } : {}),
				...(typeof i.by === 'string' ? { by: i.by as MarketInstallSource } : {})
			};
		}
		if (entry && entry.id && !seen.has(entryKey(entry.kind, entry.id))) {
			seen.add(entryKey(entry.kind, entry.id));
			installed.push(entry);
		}
	}
	const known = (raw as { knownComponents?: unknown }).knownComponents;
	return {
		version: MARKET_INSTALLED_FILE_VERSION,
		installed,
		updatedAt: typeof obj.updatedAt === 'string' ? obj.updatedAt : '',
		...(obj.origin === 'new-install' || obj.origin === 'existing-user' ? { origin: obj.origin } : {}),
		...(Array.isArray(known) ? { knownComponents: known.filter((k): k is string => typeof k === 'string') } : {})
	};
}

export function serializeInstalledFile(file: IInstalledFile): string {
	return JSON.stringify(file, undefined, 2) + '\n';
}

/** What the app can see on this computer when it has no installed.json yet. */
export interface IFirstRunSignals {
	/** Workspaces in the Workspaces pane (saved or open); undefined when they could not be read. */
	readonly workspaces: number | undefined;
	/** Templates in the global templates folder that are not built-in templates. */
	readonly userTemplates: number;
	/** Entries in the global workflows folder. */
	readonly globalWorkflows: number;
	/** Saved Agent Central chats. */
	readonly hasChats: boolean;
}

/**
 * New install or existing user (UI-153). There is no installed.json yet (checked by the caller). The computer counts as
 * an EXISTING user when anything shows AnyAgent was used before: a workspace in the Workspaces pane, a template of the
 * user's own in the global templates folder, something in the global workflows folder, or a saved chat. When the
 * workspaces could not be read the answer is "existing user" too: when in doubt nothing may disappear.
 */
export function decideFirstRunOrigin(signals: IFirstRunSignals): MarketFirstRunOrigin {
	if (signals.workspaces === undefined || signals.workspaces > 0 || signals.userTemplates > 0 || signals.globalWorkflows > 0 || signals.hasChats) {
		return 'existing-user';
	}
	return 'new-install';
}

/** The first installed.json: the default components for a new install, every component for an existing user. */
export function initialInstalledFile(origin: MarketFirstRunOrigin, now: Date = new Date()): IInstalledFile {
	const at = now.toISOString();
	const ids = origin === 'new-install' ? [...DEFAULT_INSTALLED_COMPONENTS] : allComponentIds();
	const by: MarketInstallSource = origin === 'new-install' ? 'default' : 'existing-user';
	return { version: MARKET_INSTALLED_FILE_VERSION, installed: ids.map(id => ({ kind: 'component', id, installedAt: at, by })), updatedAt: at, origin, knownComponents: allComponentIds() };
}

/**
 * CI-179: the list with the components it does not know yet (added to the app after the list was written) installed
 * once: a new default component always, any new component for a list made for an existing user. Afterwards every
 * component is known, so one the user deletes later stays deleted. Returns `file` itself when nothing changes.
 */
export function withNewDefaultComponents(file: IInstalledFile, now: Date = new Date()): IInstalledFile {
	const all = allComponentIds();
	const known = new Set(file.knownComponents ?? all.filter(id => !COMPONENTS_ADDED_LATER.some(c => c.id === id)));
	const fresh = all.filter(id => !known.has(id));
	if (!fresh.length && file.knownComponents) {
		return file;
	}
	const add = fresh.filter(id => file.origin === 'existing-user' || (DEFAULT_INSTALLED_COMPONENTS as readonly string[]).includes(id));
	const next = withInstalled(file, add.map(id => ({ kind: 'component' as const, id })), 'default', now);
	return { ...next, knownComponents: Array.from(new Set([...known, ...all])) };
}

/** The file with `refs` added (already installed ones are left as they are). */
export function withInstalled(file: IInstalledFile, refs: readonly IMarketItemRef[], by: MarketInstallSource, now: Date = new Date()): IInstalledFile {
	const at = now.toISOString();
	const have = new Set(file.installed.map(e => entryKey(e.kind, e.id)));
	const added: IMarketItemRef[] = [];
	for (const r of refs) {
		if (!have.has(entryKey(r.kind, r.id))) {
			have.add(entryKey(r.kind, r.id));
			added.push(r);
		}
	}
	if (!added.length) {
		return file;
	}
	return { ...file, installed: [...file.installed, ...added.map(r => ({ kind: r.kind, id: r.id, installedAt: at, by }))], updatedAt: at };
}

/** The file without `ref`. */
export function withoutInstalled(file: IInstalledFile, ref: IMarketItemRef, now: Date = new Date()): IInstalledFile {
	const installed = file.installed.filter(e => !(e.kind === ref.kind && e.id === ref.id));
	return installed.length === file.installed.length ? file : { ...file, installed, updatedAt: now.toISOString() };
}

// ---------------------------------------------------------------------------------------------
// The installed state of this window (read synchronously by palettes, pickers and AI tools)
// ---------------------------------------------------------------------------------------------

/**
 * The installed Apps as this window knows them. Until the Market service has read installed.json (and in unit tests
 * that never load it) every App counts as installed, so nothing is hidden by mistake.
 */
export class MarketInstalledState {
	private readonly _onDidChange = new Emitter<void>();
	readonly onDidChange: Event<void> = this._onDidChange.event;
	private _installed: Set<string> | undefined;

	/** True once an installed list was set. */
	get loaded(): boolean {
		return !!this._installed;
	}

	isInstalled(kind: MarketItemKind | string, id: string): boolean {
		return !this._installed || this._installed.has(entryKey(kind, id));
	}

	isComponentInstalled(type: string | undefined): boolean {
		const spec = getComponentSpec(type);
		return !spec || this.isInstalled('component', spec.type);
	}

	/** The installed component types (every registry type while nothing is loaded), in registry order. */
	installedComponents(): string[] {
		return allComponentIds().filter(id => this.isInstalled('component', id));
	}

	/** Component types of the registry that are not installed, in registry order. */
	notInstalledComponents(): string[] {
		return allComponentIds().filter(id => !this.isInstalled('component', id));
	}

	set(file: IInstalledFile | undefined): void {
		const next = file ? new Set(file.installed.map(e => entryKey(e.kind, e.id))) : undefined;
		const same = (!next && !this._installed) || (!!next && !!this._installed && next.size === this._installed.size && [...next].every(k => this._installed!.has(k)));
		this._installed = next;
		if (!same) {
			this._onDidChange.fire();
		}
	}
}

/** The one installed state of this window (set by the Market service, MarketInstallService). */
export const marketInstalledState = new MarketInstalledState();

/** Items of a list whose component type is installed (e.g. a toolbox). */
export function filterInstalledComponents<T>(items: readonly T[], typeOf: (item: T) => string, state: MarketInstalledState = marketInstalledState): T[] {
	return items.filter(item => state.isComponentInstalled(typeOf(item)));
}

/** Installs Apps for an AI tool. Set by the Market service; absent in unit tests that do not need it. */
export interface IMarketInstaller {
	install(refs: readonly IMarketItemRef[], by: MarketInstallSource): Promise<IMarketItemRef[]>;
}

let marketInstaller: IMarketInstaller | undefined;

export function setMarketInstaller(installer: IMarketInstaller | undefined): void {
	marketInstaller = installer;
}

/**
 * UI-153: an AI tool added cards of these component types. The ones that are not installed are installed now (the AI
 * may use any component; it never deletes one). Returns the component ids that were installed by this call, sorted, for
 * the tool result `installed: [...]`. Unknown types are ignored. Never throws: a failed install is returned as `error`.
 */
export async function ensureComponentsInstalled(types: readonly (string | undefined)[]): Promise<{ installed: string[]; error?: string }> {
	const missing = [...new Set(types.map(t => getComponentSpec(t)?.type).filter((t): t is NonNullable<typeof t> => !!t))]
		.filter(t => !marketInstalledState.isInstalled('component', t));
	if (!missing.length || !marketInstaller) {
		return { installed: [] };
	}
	try {
		const done = await marketInstaller.install(missing.map(id => ({ kind: 'component', id })), 'ai');
		return { installed: done.map(r => r.id).sort() };
	} catch (err) {
		return { installed: [], error: `Could not install ${missing.join(', ')} from the Market. Original error: ${err instanceof Error ? err.message : String(err)}` };
	}
}

/** The sentence an AI tool result carries when it installed components (the AI tells the user). */
export function installedComponentsSentence(ids: readonly string[]): string {
	if (!ids.length) {
		return '';
	}
	const names = ids.map(id => getComponentSpec(id)?.displayName ?? id);
	return `Installed from the Market because the new cards use ${ids.length === 1 ? 'it' : 'them'}: ${names.join(', ')}.`;
}

// ---------------------------------------------------------------------------------------------
// Where a component is used (detail page, Delete confirmation)
// ---------------------------------------------------------------------------------------------

interface IFieldLike {
	readonly type?: unknown;
	readonly itemFields?: readonly IFieldLike[];
}

/** True when a template's cards (or a Container's sub-fields) have the component type. */
export function fieldsUseComponent(fields: readonly IFieldLike[] | undefined, type: string): boolean {
	return (fields ?? []).some(f => !!f && (String(f.type ?? '').toLowerCase() === type || fieldsUseComponent(f.itemFields, type)));
}

/** True when a workflow canvas (workflow_flowchart.json, or a sub-workflow definition) has a card of the component type. */
export function canvasUsesComponent(canvas: unknown, type: string): boolean {
	const nodes = canvas && typeof canvas === 'object' ? (canvas as { nodes?: unknown }).nodes : undefined;
	if (!Array.isArray(nodes)) {
		return false;
	}
	return nodes.some(n => {
		const pipeline = n && typeof n === 'object' ? (n as { pipeline?: unknown }).pipeline : undefined;
		return Array.isArray(pipeline) && pipeline.some(step => {
			const component = step && typeof step === 'object' ? (step as { component?: unknown }).component : undefined;
			return !!component && typeof component === 'object' && String((component as { type?: unknown }).type ?? '').toLowerCase() === type;
		});
	});
}

/** "3 templates and 1 workflow" / "" when unused. */
export function usageCountText(templates: number, workflows: number): string {
	const parts: string[] = [];
	if (templates) {
		parts.push(`${templates} template${templates === 1 ? '' : 's'}`);
	}
	if (workflows) {
		parts.push(`${workflows} workflow${workflows === 1 ? '' : 's'}`);
	}
	return parts.join(' and ');
}

/** The Delete confirmation text, e.g. "3 templates use it. They keep working." (undefined when nothing uses it). */
export function deleteConfirmDetail(templates: number, workflows: number): string | undefined {
	const what = usageCountText(templates, workflows);
	if (!what) {
		return undefined;
	}
	const one = templates + workflows === 1;
	return `${what} use${one ? 's' : ''} it. ${one ? 'It keeps' : 'They keep'} working: existing cards still open and run. It is only removed from the lists for adding new cards.`;
}

/**
 * UI-153: the component types of the cards an anyagent_edit_workflow call adds: `add_card` / `update_card` (its `type`)
 * and the `cards` of `add_node`. Copied or moved cards are not new components.
 */
export function addedCardTypesOfWorkflowOps(operations: unknown): string[] {
	const types = new Set<string>();
	for (const op of Array.isArray(operations) ? operations : []) {
		if (!op || typeof op !== 'object') {
			continue;
		}
		const o = op as { op?: unknown; type?: unknown; cards?: unknown };
		if ((o.op === 'add_card' || o.op === 'update_card') && typeof o.type === 'string' && o.type) {
			types.add(o.type);
		}
		if (o.op === 'add_node' && Array.isArray(o.cards)) {
			for (const card of o.cards) {
				const t = card && typeof card === 'object' ? (card as { type?: unknown }).type : undefined;
				if (typeof t === 'string' && t) {
					types.add(t);
				}
			}
		}
	}
	return [...types];
}
