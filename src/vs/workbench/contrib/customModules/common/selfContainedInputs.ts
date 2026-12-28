/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, IParameterDefinition } from '../../entityPersistence/common/entityPersistence.js';
import { cardAiAgentConfig, effectiveAiAgentConfig, parseAiAgentTicketValue, pickAiAgentConfig } from '../../aiAgent/common/aiAgentConfig.js';
import { freestyleValueForRun } from './freestyleCardSettings.js';
import { promptCardSettings, promptValueObject } from './promptCardSettings.js';
import { pythonValueObject, pythonValueWithOneCodeKey } from './pythonCardValue.js';
import { outputVariableNameOf, resolveOutputVariableNames } from './outputVariable.js';
import { isTitleComponent, isDescriptionComponent } from './componentSchemaEdits.js';

/*
 * CI-159: a ticket (or template) that can be run must be able to run on its own. Every `{variable}` a runnable card
 * uses must come from the ticket's own Inputs (the `parameters` card) or from an output of one of its own cards (or a
 * value the run always provides, see TICKET_BUILT_IN_VARIABLES). This file finds the variables that do not, and adds
 * them to the Inputs card (AI template tool, "Add to Inputs" button). Variable names are matched the way the run's
 * interpolation matches them (case and punctuation ignored, see variableKey).
 */

/**
 * The `{name}` / `{{name}}` / `@{name}` placeholder syntax of the run's interpolation (ticketWorkflowRuntime); a new
 * RegExp every call (global flag: lastIndex is per caller).
 */
export function templateVariableTokenRe(): RegExp {
	return /@?\{\{?([^{}]+)\}?\}/g;
}

/** Placeholder names the run reports as missing: an identifier, optionally with `.field` / `["key"]` access. */
const REPORTABLE_VARIABLE_RE = /^\s*[A-Za-z_]\w*(?:\s*(?:\[[^\]\n{}]*\]|\.[A-Za-z_]\w*))*\s*$/;

export function isReportableVariableName(name: string): boolean {
	return REPORTABLE_VARIABLE_RE.test(name);
}

/**
 * Values every ticket run provides before the first card runs (`runTicket` in ticketWorkflowRuntime.ts pre-populates
 * them from the ticket itself): `{title}`, `{description}`, `{ticketId}`, `{ticketName}`, `{status}`.
 */
export const TICKET_BUILT_IN_VARIABLES: readonly string[] = ['title', 'description', 'ticketId', 'ticketName', 'status'];

/** The key a name is matched by (same as the run's `_cleanKey`: case and characters other than letters / digits / _ ignored). */
export function variableKey(name: string): string {
	return (name || '').trim().replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
}

export interface IVariableReference {
	/** The text between the braces, trimmed (e.g. `project_name`, `api.data["id"]`). */
	readonly text: string;
	/** The variable the reference reads (e.g. `api` for `api.data["id"]`; `x` for `Inputs.x`). */
	readonly root: string;
	/** True when the reference reads a part of a value (`.field` / `["key"]`). */
	readonly hasPath: boolean;
}

/** Python strings with f-prefix: their `{name}` are Python expressions, not variable references (CI-159 detection). */
const PYTHON_F_STRING_RE = /\b[rRbB]?[fF][rRbB]?("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')/g;

/** Names a Python script binds itself (assignments, loops, function parameters, imports, `as`). */
export function pythonLocalNames(code: string): Set<string> {
	const names = new Set<string>();
	const add = (list: string) => list.split(/[\s,()*]+/).map(s => s.split('=')[0].split(':')[0].trim()).filter(s => /^[A-Za-z_]\w*$/.test(s)).forEach(s => names.add(variableKey(s)));
	const patterns: RegExp[] = [
		/^[ \t]*([A-Za-z_][\w \t,()]*?)\s*(?:[+\-*/%|&^]|\/\/|\*\*)?=(?!=)/gm,
		/\bfor\s+([\w\s,()]+?)\s+in\b/g,
		/\bdef\s+([A-Za-z_]\w*)\s*\(([^)]*)\)/g,
		/\blambda\s+([^:]*):/g,
		/\bimport\s+([\w\s,.]+)/g,
		/\bas\s+([A-Za-z_]\w*)/g,
		/\bclass\s+([A-Za-z_]\w*)/g,
		/\bglobal\s+([\w\s,]+)/g
	];
	for (const re of patterns) {
		let m: RegExpExecArray | null;
		while ((m = re.exec(code)) !== null) {
			for (let i = 1; i < m.length; i++) {
				if (m[i]) {
					add(m[i]);
				}
			}
		}
	}
	return names;
}

/**
 * The variable references of one text, in order (duplicates kept). `${NAME}` (shell / JavaScript expansions) and
 * credential references (`{{credential:Title/item}}`) are not references. With `python`, f-strings are skipped.
 */
export function extractVariableReferences(text: string, options: { python?: boolean } = {}): IVariableReference[] {
	if (!text || typeof text !== 'string') {
		return [];
	}
	const source = options.python ? text.replace(PYTHON_F_STRING_RE, '""') : text;
	const refs: IVariableReference[] = [];
	const re = templateVariableTokenRe();
	let m: RegExpExecArray | null;
	while ((m = re.exec(source)) !== null) {
		if (m.index > 0 && source[m.index - 1] === '$') {
			continue;
		}
		const inner = m[1].trim();
		if (!isReportableVariableName(inner)) {
			continue;
		}
		const rootMatch = inner.match(/^[A-Za-z_]\w*/);
		if (!rootMatch) {
			continue;
		}
		let root = rootMatch[0];
		let rest = inner.slice(root.length).trim();
		// `{Inputs.x}` / `{Parameters["x"]}`: the Inputs card's value `x`
		const lowerRoot = root.toLowerCase();
		if (lowerRoot === 'inputs' || lowerRoot === 'parameters') {
			const sub = rest.match(/^(?:\.\s*([A-Za-z_]\w*)|\[\s*["']?([A-Za-z_]\w*)["']?\s*\])/);
			if (sub) {
				root = sub[1] ?? sub[2];
				rest = rest.slice(sub[0].length).trim();
			}
		}
		refs.push({ text: inner, root, hasPath: rest.length > 0 });
	}
	return refs;
}

/**
 * The settings of each runnable card type whose text the run fills `{variables}` into (see the card runners in
 * ticketWorkflowRuntime.ts). Strings anywhere inside these settings (lists, objects) are read.
 */
const VARIABLE_TEXT_KEYS: Readonly<Record<string, readonly string[]>> = {
	ai_agent: ['agentGoal', 'agentInstructions'],
	prompt: ['defaultContent', 'defaultUserPrompt', 'defaultUserPrompts'],
	python: ['pythonCode', 'defaultContent'],
	shell: ['shellScript', 'shellCwd', 'shellEnv'],
	http_request: ['httpUrl', 'httpParams', 'httpHeaders', 'httpBodyContent', 'httpAuthToken', 'httpApiKeyName', 'httpApiKeyValue', 'httpAuthUsername', 'httpAuthPassword'],
	ssh: ['sshHost', 'sshUser', 'sshPassword', 'sshCwd', 'sshCommand', 'sshCommands'],
	browser: ['defaultUrl'],
	git: ['gitRemoteUrl', 'gitBranch', 'gitRepoPath', 'gitCloneDir', 'gitRemote', 'gitPaths', 'gitMessage', 'gitDiffTarget', 'gitCustomArgs'],
	check: ['checkValue', 'checkCriteria'],
	table: ['tableDbPath', 'tableDbTableName', 'tableSqlQuery'],
	tts: ['defaultContent'],
	media_player: ['mediaFilePath'],
	// UI-178 Reader: a card value holds the path of the imported document (readerFilePath, or filePath in the ticket's
	// stored JSON value), like the media player holds mediaFilePath. The Reader is a display card (it runs nothing), so
	// only its file paths are read here: the name, the kind, the page, the zoom and the audio clips are state, not text.
	reader: ['readerFilePath', 'readerFileName', 'filePath'],
	button_group: ['waitingPrompt'],
	create_tickets: ['wfTicketType', 'wfTicketTitle', 'wfTicketPath', 'wfTicketParams'],
	run_tickets: ['wfTicketTarget', 'wfTicketId', 'wfTicketVariable', 'wfTicketParams'],
	get_outputs: ['wfTicketTarget', 'wfTicketId', 'wfTicketVariable'],
	get_ticket: ['wfTicketTarget', 'wfTicketId', 'wfTicketVariable', 'wfTicketField'],
	get_tickets: ['wfTicketTarget', 'wfTicketId', 'wfTicketVariable', 'wfTicketField'],
	sub_workflow: ['subWorkflowInputs']
};

/** Keys a ticket stores a card's own setting under, when they differ from the template setting (ticket value JSON). */
const TICKET_VALUE_ALIASES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
	python: { code: 'pythonCode' },
	prompt: { preInjectedPrompt: 'defaultContent', userPrompts: 'defaultUserPrompts', userPrompt: 'defaultUserPrompt' },
	tts: { text: 'defaultContent' },
	browser: { url: 'defaultUrl' },
	// UI-178 Reader: the ticket's stored value uses these names for the same settings the template has
	reader: { filePath: 'readerFilePath', fileName: 'readerFileName', kind: 'readerKind' }
};

/** Whether a card type runs something whose settings can use `{variables}` (the Output card's sources included). */
export function usesVariablesWhenRun(type: string | undefined): boolean {
	const t = (type || '').toLowerCase();
	return t === 'output' || Object.prototype.hasOwnProperty.call(VARIABLE_TEXT_KEYS, t);
}

function collectStrings(value: unknown, out: string[], depth = 0): void {
	if (depth > 6 || value === undefined || value === null) {
		return;
	}
	if (typeof value === 'string') {
		out.push(value);
	} else if (Array.isArray(value)) {
		value.forEach(v => collectStrings(v, out, depth + 1));
	} else if (typeof value === 'object') {
		Object.values(value as Record<string, unknown>).forEach(v => collectStrings(v, out, depth + 1));
	}
}

function parseStoredObject(stored: unknown): Record<string, unknown> | undefined {
	if (stored && typeof stored === 'object' && !Array.isArray(stored)) {
		return stored as Record<string, unknown>;
	}
	if (typeof stored === 'string' && stored.trim().startsWith('{')) {
		try {
			const parsed = JSON.parse(stored);
			return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/**
 * The texts of a runnable card that the run fills `{variables}` into. With `storedValue` (the ticket's value of the
 * card) the card's settings follow the same rule as a run (CI-238): on a template ticket the ticket's own non-empty
 * settings win over the template's; on a Freestyle ticket (`freestyle`) the structure's settings win and a value
 * setting only fills one the structure lacks; an AI Prompt card's model / Pre-injected prompt follow promptCardSettings.
 */
export function runnableCardTexts(field: ICustomField, storedValue?: unknown, freestyle = false): string[] {
	const type = (field.type || '').toLowerCase();
	const out: string[] = [];
	if (type === 'output') {
		for (const spec of field.outputSpecs ?? []) {
			if (spec && spec.enabled !== false && typeof spec.sourceExpression === 'string') {
				out.push(spec.sourceExpression);
			}
		}
		return out;
	}
	const keys = VARIABLE_TEXT_KEYS[type];
	if (!keys) {
		return out;
	}
	if (type === 'ai_agent') {
		// CI-238: the one rule of the card's panel and its run (CI-236: a Freestyle structure wins over a value copy)
		const config = effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(field), pickAiAgentConfig(parseAiAgentTicketValue(storedValue)), freestyle), {});
		return [config.agentGoal, config.agentInstructions].filter(t => !!t);
	}
	let own = storedValue === undefined ? undefined : parseStoredObject(freestyle ? freestyleValueForRun(type, field, storedValue) : storedValue);
	if (type === 'prompt' && storedValue !== undefined) {
		// CI-238: the Pre-injected prompt a run sends (a copy an older run left in the value does not count)
		const promptOwn = { ...(promptValueObject(storedValue) ?? {}) };
		promptOwn.preInjectedPrompt = promptCardSettings(field, storedValue, freestyle).preInjectedPrompt;
		own = promptOwn;
	} else if (type === 'python' && storedValue !== undefined) {
		// CI-238: one code key (`code`; the older `pythonCode` only without it)
		const py = pythonValueObject(storedValue);
		own = py ? pythonValueWithOneCodeKey(py) : own;
	}
	const settings: Record<string, unknown> = {};
	for (const key of keys) {
		settings[key] = Reflect.get(field, key);
	}
	if (own) {
		const aliases = TICKET_VALUE_ALIASES[type] ?? {};
		for (const [k, v] of Object.entries(own)) {
			const key = aliases[k] ?? k;
			const nonEmpty = typeof v === 'string' ? v.trim() !== '' : (v !== undefined && v !== null);
			if (keys.includes(key) && nonEmpty) {
				settings[key] = v;
			}
		}
	}
	for (const key of keys) {
		collectStrings(settings[key], out);
	}
	return out;
}

export interface IUndefinedVariablesOptions {
	/** The ticket's stored values by card title (a ticket's own settings win; stored keys without a card are values too). */
	readonly storedValues?: Readonly<Record<string, unknown>>;
	/** CI-238: a Freestyle ticket: its structure's settings win over setting copies in the values (as in a run). */
	readonly freestyle?: boolean;
}

export interface ICardUndefinedVariables {
	readonly fieldId: string;
	readonly fieldLabel: string;
	readonly type: string;
	/** Undefined variables (name as written, first use first). */
	readonly variables: string[];
	/** References whose variable is undefined and that read a part of it (`{x.y}`): adding Input `x` would not be enough. */
	readonly ambiguous: string[];
	/**
	 * CI-165: undefined variables (also in `variables`) that another card of the template assigns only INSIDE its code
	 * (a Python / Shell card): a card passes on only its result, so these are never Inputs; that card must publish the
	 * value (its Variable Name) or the reference must change. With the card (title) and its published variable.
	 */
	readonly setInCode?: { readonly name: string; readonly card: string; readonly cardVariable: string }[];
}

/** CI-165: the names a Python / Shell card assigns inside its code (`x = ...`, `NAME=...`, `export NAME=...`), by key. */
function codeAssignedNames(field: ICustomField): Set<string> {
	const type = (field.type || '').toLowerCase();
	if (type === 'python') {
		const code = String(Reflect.get(field, 'pythonCode') ?? '');
		const names = pythonLocalNames(code);
		names.delete(variableKey('OUTPUT'));
		return names;
	}
	if (type === 'shell') {
		const names = new Set<string>();
		const re = /^[ \t]*(?:export[ \t]+|local[ \t]+|readonly[ \t]+)?([A-Za-z_]\w*)=/gm;
		let m: RegExpExecArray | null;
		const code = String(Reflect.get(field, 'shellScript') ?? '');
		while ((m = re.exec(code)) !== null) {
			names.add(variableKey(m[1]));
		}
		return names;
	}
	return new Set<string>();
}

function isLegacyCard(field: ICustomField): boolean {
	return Reflect.get(field, 'templateLegacy') === true;
}

/** The keys (see {@link variableKey}) of every name a run of these cards can read, except a card's own local names. */
export function definedVariableKeys(fields: readonly ICustomField[], options: IUndefinedVariablesOptions = {}): Set<string> {
	const keys = new Set<string>(TICKET_BUILT_IN_VARIABLES.map(variableKey));
	const add = (name: unknown) => {
		if (typeof name === 'string' && name.trim()) {
			keys.add(variableKey(name));
		}
	};
	const live = fields.filter(f => f && typeof f === 'object' && !isLegacyCard(f));
	const resolved = resolveOutputVariableNames(live);
	for (const f of live) {
		const label = f.label || f.id;
		add(label);
		add(f.id);
		add(outputVariableNameOf(f, label, resolved));
		const previous = Reflect.get(f, 'previousLabels');
		if (Array.isArray(previous)) {
			previous.forEach(add);
		}
		const type = (f.type || '').toLowerCase();
		if (type === 'parameters') {
			add('Inputs');
			add('Parameters');
			for (const p of f.parameters ?? []) {
				add(p?.name);
				add(p?.label);
			}
		} else if (type === 'output') {
			add('output');
		}
	}
	for (const k of Object.keys(options.storedValues ?? {})) {
		add(k);
	}
	return keys;
}

/**
 * CI-159: the runnable cards (enabled, not Legacy) that use `{variables}` no Input, card or built-in value defines, with
 * those variables. Matching follows the run (case and punctuation ignored; `{x.y}` needs `x`; `{Inputs.x}` needs Input `x`).
 */
export function findUndefinedCardVariables(fields: readonly ICustomField[], options: IUndefinedVariablesOptions = {}): ICardUndefinedVariables[] {
	const defined = definedVariableKeys(fields, options);
	const result: ICardUndefinedVariables[] = [];
	// CI-165: the names each enabled Python / Shell card assigns inside its code
	const resolvedNames = resolveOutputVariableNames(fields.filter(f => f && typeof f === 'object' && !isLegacyCard(f)));
	const codeCards = fields
		.filter(f => f && typeof f === 'object' && !f.disabled && !isLegacyCard(f))
		.map(f => ({ field: f, label: f.label || f.id, variable: outputVariableNameOf(f, f.label || f.id, resolvedNames), names: codeAssignedNames(f) }))
		.filter(c => c.names.size > 0);
	for (const field of fields) {
		if (!field || typeof field !== 'object' || field.disabled || isLegacyCard(field) || !usesVariablesWhenRun(field.type)) {
			continue;
		}
		const label = field.label || field.id;
		const stored = options.storedValues ? (options.storedValues[label] ?? options.storedValues[field.id]) : undefined;
		const type = (field.type || '').toLowerCase();
		const isPython = type === 'python';
		const local = new Set<string>();
		if (type === 'browser') {
			for (const c of field.credentials ?? []) {
				if (c && typeof c.key === 'string') {
					local.add(variableKey(c.key));
				}
			}
		}
		const variables: string[] = [];
		const ambiguous: string[] = [];
		const seen = new Set<string>();
		for (const text of runnableCardTexts(field, stored, !!options.freestyle)) {
			const pyLocal = isPython ? pythonLocalNames(text) : undefined;
			for (const ref of extractVariableReferences(text, { python: isPython })) {
				const key = variableKey(ref.root);
				if (defined.has(key) || local.has(key) || pyLocal?.has(key)) {
					continue;
				}
				if (ref.hasPath) {
					if (!ambiguous.includes(ref.text)) {
						ambiguous.push(ref.text);
					}
				} else if (!seen.has(key)) {
					seen.add(key);
					variables.push(ref.root);
				}
			}
		}
		if (variables.length || ambiguous.length) {
			const setInCode: { name: string; card: string; cardVariable: string }[] = [];
			for (const v of variables) {
				const owner = codeCards.find(c => c.field !== field && c.names.has(variableKey(v)));
				if (owner) {
					setInCode.push({ name: v, card: owner.label, cardVariable: owner.variable });
				}
			}
			result.push({ fieldId: field.id, fieldLabel: label, type: field.type, variables, ambiguous, ...(setInCode.length ? { setInCode } : {}) });
		}
	}
	return result;
}

/**
 * CI-165: the undefined variables that may become Inputs: those of {@link undefinedVariableNames} without the names a
 * Python / Shell card of the template assigns inside its code (see `setInCode`).
 */
export function inputCandidateNames(cards: readonly ICardUndefinedVariables[]): string[] {
	const inCode = new Set(cards.flatMap(c => (c.setInCode ?? []).map(x => variableKey(x.name))));
	return undefinedVariableNames(cards).filter(n => !inCode.has(variableKey(n)));
}

/**
 * CI-165: the plain sentences for names set only inside another card's code: publish the value from that card (its
 * Variable Name), or change the reference to the card's published variable. Empty when there are none.
 */
export function setInCodeSentences(cards: readonly ICardUndefinedVariables[]): string[] {
	const out: string[] = [];
	for (const c of cards) {
		for (const x of c.setInCode ?? []) {
			out.push(`Card "${c.fieldLabel}" uses {${x.name}}, but {${x.name}} is only set inside the code of card "${x.card}", and a card passes on only its result (OUTPUT in Python, the printed output in Shell), so it is not an Input either. Publish it from that card: set the card's Variable Name (outputVariableName) to "${x.name}" and make its result that value, or change the reference to the card's variable {${x.cardVariable}}.`);
		}
	}
	return out;
}

/** All undefined variables of {@link findUndefinedCardVariables} (one per key, first use first). */
export function undefinedVariableNames(cards: readonly ICardUndefinedVariables[]): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	for (const card of cards) {
		for (const v of card.variables) {
			const key = variableKey(v);
			if (!seen.has(key)) {
				seen.add(key);
				out.push(v);
			}
		}
	}
	return out;
}

function joinNames(names: readonly string[]): string {
	const list = names.map(n => `{${n}}`);
	return list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
}

/** The plain warning a card with undefined variables shows (ticket page: `ticket`, template designer: `template`). */
export function undefinedVariablesWarning(variables: readonly string[], where: 'ticket' | 'template' = 'ticket'): string {
	const one = variables.length === 1;
	const owner = where === 'ticket' ? 'this ticket' : 'this template';
	return `This card uses ${joinNames(variables)}, but ${owner} has no Input or card with ${one ? 'that name' : 'those names'}, so ${one ? 'it gets an empty value' : 'they get empty values'} when run.`;
}

/** The sentence for references that "Add to Inputs" cannot fix (`{x.y}`: a part of a value nothing defines). */
export function ambiguousVariablesSentence(cardLabel: string, refs: readonly string[]): string {
	return `Card "${cardLabel}" uses ${refs.map(r => `{${r}}`).join(', ')}, but nothing on this ticket defines ${refs.length === 1 ? 'it' : 'them'}, and an Input cannot hold a part of a value. Add the card that produces ${refs.length === 1 ? 'it' : 'them'}, or change the reference to a plain {name}.`;
}

export interface IInputsAddition {
	/** The new card list (the Inputs card replaced by an updated copy, or a new one added after Title / Description). */
	readonly fields: ICustomField[];
	/** The Inputs added, in order. */
	readonly added: IParameterDefinition[];
	/** The id of the Inputs card that got them. */
	readonly inputsCardId: string;
	/** True when the Inputs card was created. */
	readonly createdCard: boolean;
}

function uniqueFieldId(base: string, fields: readonly ICustomField[]): string {
	const taken = new Set(fields.map(f => (f?.id || '').toLowerCase()));
	if (!taken.has(base)) {
		return base;
	}
	for (let n = 2; ; n++) {
		if (!taken.has(`${base}_${n}`)) {
			return `${base}_${n}`;
		}
	}
}

/** The plain description of an Input added for the cards that use it. */
export function addedInputDescription(name: string, usedBy: readonly string[]): string {
	const cards = usedBy.map(l => `"${l}"`);
	const where = cards.length ? ` in ${cards.length <= 1 ? cards[0] : `${cards.slice(0, -1).join(', ')} and ${cards[cards.length - 1]}`}` : '';
	return `Used by {${name}}${where}. Fill it in on the ticket, or pass it when a workflow creates the ticket.`;
}

/**
 * Adds `names` to the template's Inputs card (the first `parameters` card; created after Title / Description when
 * there is none). Names an Input already has are skipped. `defaults` (by name) gives a default value; `usedBy` (by
 * name) the titles of the cards that use it, for the description. Does not mutate `fields`.
 */
export function addVariablesToInputs(fields: readonly ICustomField[], names: readonly string[], options: { defaults?: Readonly<Record<string, unknown>>; usedBy?: ReadonlyMap<string, readonly string[]> } = {}): IInputsAddition {
	const list = [...fields];
	const index = list.findIndex(f => f && (f.type || '').toLowerCase() === 'parameters');
	let createdCard = false;
	let card: ICustomField;
	if (index >= 0) {
		card = { ...list[index], parameters: [...(list[index].parameters ?? [])] };
		list[index] = card;
	} else {
		card = { id: uniqueFieldId('inputs', list), label: 'Inputs', type: 'parameters', parameters: [] };
		let at = 0;
		while (at < list.length && list[at] && (isTitleComponent(list[at]) || isDescriptionComponent(list[at]))) {
			at++;
		}
		list.splice(at, 0, card);
		createdCard = true;
	}
	const params = card.parameters!;
	const have = new Set(params.map(p => variableKey(p?.name || '')));
	const ids = new Set(params.map(p => p?.id));
	const added: IParameterDefinition[] = [];
	const defaultOf = (name: string): string | undefined => {
		const defaults = options.defaults ?? {};
		const hit = Object.keys(defaults).find(k => variableKey(k) === variableKey(name));
		const v = hit === undefined ? undefined : defaults[hit];
		return v === undefined || v === null ? undefined : (typeof v === 'string' ? v : JSON.stringify(v));
	};
	for (const raw of names) {
		const name = (raw || '').trim().replace(/[^a-zA-Z0-9_]/g, '_');
		if (!name || have.has(variableKey(name))) {
			continue;
		}
		have.add(variableKey(name));
		let n = params.length + 1;
		while (ids.has(`param_${n}`)) {
			n++;
		}
		ids.add(`param_${n}`);
		const usedBy = options.usedBy?.get(raw) ?? options.usedBy?.get(name) ?? [];
		const param: IParameterDefinition = { id: `param_${n}`, name, defaultValue: defaultOf(name) ?? '', description: addedInputDescription(name, usedBy) };
		params.push(param);
		added.push(param);
	}
	if (!added.length) {
		return { fields: [...fields], added, inputsCardId: createdCard ? '' : card.id, createdCard: false };
	}
	return { fields: list, added, inputsCardId: card.id, createdCard };
}

/** The titles of the cards that use each undefined variable (key: the name as listed in `cards`). */
export function usedByMap(cards: readonly ICardUndefinedVariables[]): Map<string, string[]> {
	const map = new Map<string, string[]>();
	for (const card of cards) {
		for (const v of card.variables) {
			const hit = [...map.keys()].find(k => variableKey(k) === variableKey(v)) ?? v;
			const list = map.get(hit) ?? [];
			if (!list.includes(card.fieldLabel)) {
				list.push(card.fieldLabel);
			}
			map.set(hit, list);
		}
	}
	return map;
}

/**
 * The Input names of a template's cards (every `parameters` card). With `withoutDefault`, only Inputs whose
 * `defaultValue` is empty: a template default is an intended value (CI-159: a run's variable never replaces it).
 */
export function inputNamesOf(fields: readonly ICustomField[] | undefined, options: { withoutDefault?: boolean } = {}): string[] {
	const out: string[] = [];
	for (const f of fields ?? []) {
		if (f && (f.type || '').toLowerCase() === 'parameters') {
			for (const p of f.parameters ?? []) {
				const name = (p?.name || p?.id || '').trim();
				const hasDefault = p?.defaultValue !== undefined && p?.defaultValue !== null && String(p.defaultValue).trim() !== '';
				if (options.withoutDefault && hasDefault) {
					continue;
				}
				if (name && !out.includes(name)) {
					out.push(name);
				}
			}
		}
	}
	return out;
}

function hasUsableValue(v: unknown): boolean {
	if (v === undefined || v === null) {
		return false;
	}
	if (typeof v === 'string') {
		return v.trim() !== '';
	}
	// a large-variable reference that was never loaded back is not a value (see the run's interpolation)
	if (typeof v === 'object' && !Array.isArray(v) && Reflect.get(v as object, '__anyagentVarRef__') === true) {
		return false;
	}
	return true;
}

/**
 * CI-159 (Create Tickets): the run's own variables that fill the new ticket's Inputs. Only names the new ticket's
 * template declares as Inputs WITHOUT a default (callers pass `inputNamesOf(fields, { withoutDefault: true })`), only when the card's params do not already give them (in any spelling), never the
 * values every run has for its own ticket (`{title}`, `{description}`, ...: they describe the creating ticket, not the
 * new one), and only values that are set. Matching follows the run (case and punctuation ignored).
 */
export function inputsFromRunContext(inputNames: readonly string[], given: Readonly<Record<string, unknown>>, context: Readonly<Record<string, unknown>>): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	const givenKeys = new Set(Object.keys(given).map(variableKey));
	const builtIn = new Set(TICKET_BUILT_IN_VARIABLES.map(variableKey));
	const contextKeys = Object.keys(context);
	for (const name of inputNames) {
		const key = variableKey(name);
		if (!key || givenKeys.has(key) || builtIn.has(key)) {
			continue;
		}
		const hit = Object.prototype.hasOwnProperty.call(context, name) && hasUsableValue(context[name])
			? name
			: contextKeys.find(k => variableKey(k) === key && hasUsableValue(context[k]));
		if (hit !== undefined) {
			out[name] = context[hit];
		}
	}
	return out;
}
