/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomField, generateSmartPythonVarName, sanitizePythonVarName } from '../../entityPersistence/common/entityPersistence.js';
import { getComponentSpec } from './componentRegistry.js';
import { isTitleComponent } from './componentSchemaEdits.js';

/**
 * The output variable of a component (UI-27): the name later steps use to read its result, `{name}` in prompts,
 * commands, URLs and conditions, `TICKET_CONTEXT["name"]` (or the global `name`) in Python. Shared by every place
 * that arranges components (Freestyle ticket, template designer, workflow node editor), so they show, validate and
 * rename it the same way as the component settings ("Output Var").
 */

/** Types that never publish an output variable, whatever the registry says (same rule as the settings dialog). */
const NO_OUTPUT_VARIABLE_TYPES = new Set(['parameters', 'output', 'display']);

export interface IOutputVariableInfo {
	/** Effective name: `outputVariableName`, or the name generated from the label. */
	readonly name: string;
	/** True when the name follows the label (not typed by hand). */
	readonly isAuto: boolean;
}

/** True when the component publishes an output variable (`{var}` in its registry outputs). The Title never does. */
export function hasOutputVariable(field: Pick<ICustomField, 'id' | 'label' | 'type'>): boolean {
	const type = (field.type || '').toLowerCase();
	if (!type || NO_OUTPUT_VARIABLE_TYPES.has(type) || isTitleComponent(field)) {
		return false;
	}
	const spec = getComponentSpec(type);
	// Unknown / unregistered types (e.g. containers): the settings dialog still gives them a name
	return spec ? spec.outputs.some(o => o.name === '{var}') : true;
}

/** Name the component gets when none was typed (what the runtime falls back to). */
export function defaultOutputVariableName(field: Pick<ICustomField, 'id' | 'label' | 'type'>): string {
	return generateSmartPythonVarName(field.label || field.id, field.type);
}

/**
 * The output variable of a component, or undefined when it has none. With `fields` (the components of the same ticket /
 * template, `field` among them or about to be added) the name is unique among them (CI-72, see
 * {@link resolveOutputVariableNames}); without, it is the stored or generated name.
 */
export function getOutputVariableInfo(field: ICustomField, fields?: readonly ICustomField[]): IOutputVariableInfo | undefined {
	if (!hasOutputVariable(field)) {
		return undefined;
	}
	const typed = (field.outputVariableName || '').trim();
	if (fields) {
		const resolved = resolveOutputVariableNames(fields.includes(field) ? fields : [...fields, field]).get(field);
		if (resolved) {
			return { name: resolved, isAuto: !isExplicitOutputVariableName(field) };
		}
	}
	return { name: typed || defaultOutputVariableName(field), isAuto: !field.outputVariableManual };
}

/**
 * Whether the stored variable of a component was chosen by someone (CI-72): marked manual, or different from the name
 * its title generates. Such a name is never renamed automatically. A missing name, or the generated one, is automatic.
 */
export function isExplicitOutputVariableName(field: IOutputVariableFieldLike): boolean {
	const typed = (field.outputVariableName || '').trim();
	return !!typed && (!!field.outputVariableManual || typed.toLowerCase() !== defaultOutputVariableName(field).toLowerCase());
}

function isUsableVariableName(name: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && sanitizePythonVarName(name) === name;
}

/** The first of the candidates for `field` that is not in `taken` (lowercase): `base`, its full title key, `base_2`, `base_3` ... */
function firstFreeVariableName(field: Pick<ICustomField, 'id' | 'label'>, base: string, taken: ReadonlySet<string>): string {
	const candidates = [base];
	const titleKey = outputLabelKey((field.label || field.id || '').trim()).replace(/_+/g, '_').replace(/^_|_$/g, '');
	if (titleKey && titleKey !== base && isUsableVariableName(titleKey)) {
		candidates.push(titleKey); // "Check Checkout Nope" -> check_checkout_nope
	}
	for (const c of candidates) {
		if (!taken.has(c.toLowerCase())) {
			return c;
		}
	}
	for (let n = 2; ; n++) {
		if (!taken.has(`${base}_${n}`.toLowerCase())) {
			return `${base}_${n}`;
		}
	}
}

/**
 * The output variable of every component of one ticket / template (CI-72), unique among them (case-insensitive):
 * explicit names (see {@link isExplicitOutputVariableName}) are kept as they are (a duplicate explicit name stays a
 * duplicate and is reported by {@link findOutputVariableClash}); an automatic name already used by an explicit one or by
 * an earlier card becomes the full title key (e.g. "Check Checkout Nope" -> check_checkout_nope, where the generated
 * name drops the leading verb and would be checkout_nope), else gets a `_2`, `_3` ... suffix.
 */
export type IOutputVariableFieldLike = Pick<ICustomField, 'id' | 'label' | 'type' | 'outputVariableName' | 'outputVariableManual'>;

export function resolveOutputVariableNames<T extends IOutputVariableFieldLike>(fields: readonly T[]): Map<T, string> {
	const out = new Map<T, string>();
	const taken = new Set<string>();
	const withVar = fields.filter(f => !!f && hasOutputVariable(f));
	for (const f of withVar) {
		if (isExplicitOutputVariableName(f)) {
			const name = (f.outputVariableName || '').trim();
			out.set(f, name);
			taken.add(name.toLowerCase());
		}
	}
	for (const f of withVar) {
		if (out.has(f)) {
			continue;
		}
		const base = (f.outputVariableName || '').trim() || defaultOutputVariableName(f);
		const name = firstFreeVariableName(f, base, taken);
		out.set(f, name);
		taken.add(name.toLowerCase());
	}
	return out;
}

/**
 * The automatic variable a component gets from its CURRENT title among `fields` (when it is added, copied or renamed):
 * the generated name, made unique against the variables of the OTHER components (CI-72).
 */
export function generateUniqueOutputVariableName(field: Pick<ICustomField, 'id' | 'label' | 'type'>, fields: readonly ICustomField[]): string {
	const others = resolveOutputVariableNames(fields.filter(f => f && f !== field && (!field.id || f.id !== field.id)));
	return firstFreeVariableName(field, defaultOutputVariableName(field), new Set([...others.values()].map(n => n.toLowerCase())));
}

/** The other component whose variable is the same as `field`'s (an explicit duplicate), or undefined (CI-72). */
export function findOutputVariableClash(field: ICustomField, fields: readonly ICustomField[]): ICustomField | undefined {
	const names = resolveOutputVariableNames(fields.includes(field) ? fields : [...fields, field]);
	const mine = names.get(field)?.toLowerCase();
	if (!mine) {
		return undefined;
	}
	return fields.find(f => f && f !== field && names.get(f)?.toLowerCase() === mine);
}

/** Reference text other components use for the variable: `{name}`. */
export function formatOutputVariableReference(name: string): string {
	return `{${name}}`;
}

/** Cleaned label key the runtime also publishes values under (lowercase, other characters -> `_`). */
export function outputLabelKey(label: string): string {
	return label.replace(/[^a-zA-Z0-9_]/g, '_').toLowerCase();
}

export interface IOutputVariableHoverEntry {
	/** Exactly what the user writes: `{log_step}`, `TICKET_CONTEXT["Log Step"]` or `log_step`. */
	readonly reference: string;
	readonly type: string;
	readonly description: string;
}

/**
 * Python keywords, builtins and the names the Python runner defines itself: a card variable with one of these names is
 * not exposed as a plain Python variable (the runner skips it), only `{var}` and `TICKET_CONTEXT["<Title>"]` work.
 */
const PYTHON_UNAVAILABLE_NAMES = new Set([
	'False', 'None', 'True', 'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'class', 'continue', 'def', 'del', 'elif', 'else',
	'except', 'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or', 'pass', 'raise',
	'return', 'try', 'while', 'with', 'yield', '_',
	'abs', 'aiter', 'all', 'anext', 'any', 'ascii', 'bin', 'bool', 'breakpoint', 'bytearray', 'bytes', 'callable', 'chr', 'classmethod',
	'compile', 'complex', 'copyright', 'credits', 'delattr', 'dict', 'dir', 'divmod', 'enumerate', 'eval', 'exec', 'exit', 'filter',
	'float', 'format', 'frozenset', 'getattr', 'globals', 'hasattr', 'hash', 'help', 'hex', 'id', 'input', 'int', 'isinstance',
	'issubclass', 'iter', 'len', 'license', 'list', 'locals', 'map', 'max', 'memoryview', 'min', 'next', 'object', 'oct', 'open', 'ord',
	'pow', 'print', 'property', 'quit', 'range', 'repr', 'reversed', 'round', 'set', 'setattr', 'slice', 'sorted', 'staticmethod', 'str',
	'sum', 'super', 'tuple', 'type', 'vars', 'zip', 'Ellipsis', 'NotImplemented',
	// defined by the Python runner itself
	'os', 'sys', 'json', 're', 'atexit', 'TICKET_CONTEXT', 'ticket_context', 'context', 'CONTEXT', 'ANY_AGENT_CONTEXT', 'OUTPUT', 'RESULT',
	'CREATE_TICKETS', 'create_tickets', 'RUN_TICKETS', 'run_tickets', 'GET_OUTPUTS', 'get_outputs', 'GET_TICKETS', 'get_tickets',
	'GET_TICKET', 'get_ticket', 'DISPLAY', 'display', 'set_output', 'return_output'
]);

/** True when `name` is also a plain variable in Python (a valid identifier that is not a keyword, builtin or runner name). */
export function isPlainPythonVariable(name: string): boolean {
	return /^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !name.startsWith('_') && !PYTHON_UNAVAILABLE_NAMES.has(name) && !/(?:Error|Warning|Exception|Exit|Interrupt)$/.test(name);
}

/** How Python reads a card by its title: `TICKET_CONTEXT["Log Step"]`. */
export function pythonTitleReference(title: string): string {
	return `TICKET_CONTEXT[${JSON.stringify(title)}]`;
}

/** What the card's output is (the `{var}` description of its registry entry), e.g. "main text: stdout, ...". */
export function outputValueDescription(type: string): string {
	return getComponentSpec(type)?.outputs.find(o => o.name === '{var}')?.description ?? 'the card\'s output';
}

/**
 * The ways to use a card's output (CI-69), nothing else: `{var}` in this ticket or a workflow,
 * `TICKET_CONTEXT["<Title>"]` in Python, and the plain variable `var` in Python (left out when the name cannot be a
 * Python variable). Sub-fields and suffixed names still work for older tickets but are never listed.
 */
export function getOutputVariableHoverEntries(field: ICustomField, varName: string): IOutputVariableHoverEntry[] {
	const spec = getComponentSpec(field.type);
	const type = spec?.outputs.find(o => o.name === '{var}')?.type ?? 'any';
	const value = outputValueDescription(field.type);
	const title = (field.label || field.id || '').trim();
	const entries: IOutputVariableHoverEntry[] = [
		{ reference: formatOutputVariableReference(varName), type, description: `${value} — in this ticket or a workflow` }
	];
	if (title) {
		entries.push({ reference: pythonTitleReference(title), type, description: 'the same output in Python, by the card\'s title' });
	}
	if (isPlainPythonVariable(varName)) {
		entries.push({ reference: varName, type, description: 'the same output in Python, as a plain variable' });
	}
	return entries;
}

export interface IPythonInsertContextEntry {
	/** Text inserted at the cursor. */
	readonly insert: string;
	/** Tooltip. */
	readonly title: string;
	/** Title of the card it reads. */
	readonly card: string;
}

/**
 * The Python card's "Insert Context" list (CI-69): for every OTHER card, `TICKET_CONTEXT["<Title>"]` and its plain
 * variable (when the name can be a Python variable); an Inputs card also lists `TICKET_CONTEXT["<Title>"]["<input>"]`
 * per input. No sub-fields. Output / Display / Title cards are left out.
 */
export function buildPythonInsertContext(fields: readonly ICustomField[], selfId: string | undefined, options: { skipTitle?: boolean } = {}): IPythonInsertContextEntry[] {
	const entries: IPythonInsertContextEntry[] = [];
	const seen = new Set<string>();
	const add = (insert: string, title: string, card: string) => {
		if (!seen.has(insert)) {
			seen.add(insert);
			entries.push({ insert, title, card });
		}
	};
	const self = (selfId || '').toLowerCase();
	for (const f of fields) {
		if (!f || (self && (f.id || '').toLowerCase() === self)) {
			continue;
		}
		const type = (f.type || '').toLowerCase();
		const title = (f.label || f.id || '').trim();
		if (!title || type === 'output' || type === 'display' || title.toLowerCase() === 'output' || title.toLowerCase() === 'result' || (options.skipTitle && isTitleComponent(f))) {
			continue;
		}
		if (type === 'parameters') {
			for (const p of f.parameters ?? []) {
				const name = (p.name || '').trim();
				if (name) {
					add(`${pythonTitleReference(title)}[${JSON.stringify(name)}]`, `Insert input "${name}" of card "${title}"`, title);
				}
			}
			continue;
		}
		add(pythonTitleReference(title), `Insert the output of card "${title}" (by its title)`, title);
		const info = getOutputVariableInfo(f, fields);
		if (info && isPlainPythonVariable(info.name)) {
			add(info.name, `Insert the output of card "${title}" (its variable ${info.name}, same as ${formatOutputVariableReference(info.name)} outside Python)`, title);
		}
	}
	return entries;
}

/**
 * Suffixes of the outputs a component publishes next to its main value, from its registry outputs: `.ok`, `.stdout`
 * (dotted sub-fields) and `_result`, `_status` (suffixed names). Names like `{var}_rows / _output` list several.
 */
export function getOutputSuffixes(type: string): string[] {
	const spec = getComponentSpec(type);
	const suffixes: string[] = [];
	for (const o of spec?.outputs ?? []) {
		for (const part of o.name.split('/').map(p => p.trim())) {
			const m = /^\{(?:var|Label|label_key)(?:\}([._][A-Za-z0-9_]+)|([._][A-Za-z0-9_]+)\})$/.exec(part) ?? /^()(_[A-Za-z0-9_]+)$/.exec(part);
			const suffix = m ? (m[1] || m[2]) : undefined;
			if (suffix && !suffixes.includes(suffix)) {
				suffixes.push(suffix);
			}
		}
	}
	return suffixes;
}

/**
 * Output variable a run publishes a component under: `outputVariableName`, or the name generated from `label`. With
 * `resolved` (from {@link resolveOutputVariableNames} over the run's components) the unique name (CI-72).
 */
export function outputVariableNameOf<T extends Pick<ICustomField, 'outputVariableName' | 'type'>>(field: T, label: string, resolved?: ReadonlyMap<T, string>): string {
	const unique = resolved?.get(field);
	return unique || (field.outputVariableName || '').trim() || generateSmartPythonVarName(label, field.type);
}

/**
 * Publishes the sub-fields and suffixed outputs of a component (published by its runner under the label and its
 * cleaned key, e.g. `Git 1.stdout`, `git_1_result`) under its output variable too: `repo_status.stdout`,
 * `repo_status_result` (UI-27). The label-based names stay. Mutates `context`.
 */
export function publishOutputVariableAliases(context: Record<string, unknown>, type: string, label: string, varName: string): void {
	const name = (varName || '').trim();
	if (!name) {
		return;
	}
	const sources = [label, outputLabelKey(label)].filter(n => n && n !== name);
	for (const suffix of getOutputSuffixes(type)) {
		for (const source of sources) {
			const value = context[`${source}${suffix}`];
			if (value !== undefined) {
				context[`${name}${suffix}`] = value;
				break;
			}
		}
	}
}

/**
 * Why `name` cannot be the output variable of component `selfId` among `fields` (undefined when it can): it must be a
 * Python identifier that the settings dialog keeps as typed (letters, digits, `_`, no leading digit, no keyword), and
 * no other component may use the same variable (case-insensitive).
 */
export function validateOutputVariableName(name: string, fields: readonly ICustomField[], selfId: string): string | undefined {
	const value = name.trim();
	if (!value) {
		return 'The variable name cannot be empty.';
	}
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value)) {
		return 'Use letters, digits and _ only, not starting with a digit.';
	}
	if (sanitizePythonVarName(value) !== value) {
		return `"${value}" is a reserved word. Please choose a different name.`;
	}
	const self = selfId.toLowerCase();
	const names = resolveOutputVariableNames(fields);
	const clash = fields.find(f => f && (f.id || '').toLowerCase() !== self && names.get(f)?.toLowerCase() === value.toLowerCase());
	if (clash) {
		return `"${clash.label || clash.id}" already uses the variable "${value}".`;
	}
	return undefined;
}

/**
 * Sets the output variable of `field` as the settings dialog does when a name is typed: the name is stored and marked
 * manual unless it equals the generated one (then it follows the label again). Mutates `field`.
 */
export function applyOutputVariableName(field: ICustomField, name: string): void {
	const value = name.trim();
	const auto = defaultOutputVariableName(field);
	field.outputVariableName = value || auto;
	field.outputVariableManual = !!value && value !== auto;
}

export interface IOutputVariableReference {
	readonly fieldId: string;
	readonly fieldLabel: string;
	/** Property path inside the component, e.g. `pythonCode` or `gitSteps.0.args`. */
	readonly path: string;
	readonly count: number;
}

/** Properties that are never references: identity, the variable itself, and results / logs of past runs. */
const SKIPPED_KEYS = new Set([
	'id', 'type', 'label', 'outputVariableName', 'outputVariableManual', 'previousLabels', 'componentRef',
	'pythonOutput', 'pythonResult', 'pythonStructuredData', 'structuredData',
	'sshOutput', 'sshLastOutput', 'sshLastRawOutput', 'sshLastRawEntries'
]);

function isSkippedKey(key: string): boolean {
	return SKIPPED_KEYS.has(key) || key.startsWith('last') || key.startsWith('debug');
}

function escapeRegExp(s: string): string {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces the references to variable `oldName` in one text: `{old}`, `{{old}}`, `@{old}`, `{old.stdout}`,
 * `["old"]` / `['old']`, `.get("old"` and, in Python code, the global `old`. Returns the new text and the count.
 */
export function replaceOutputVariableInText(text: string, oldName: string, newName: string, isPythonCode: boolean): { text: string; count: number } {
	const old = escapeRegExp(oldName);
	let count = 0;
	const patterns: RegExp[] = [
		new RegExp(`(\\{\\{?\\s*)${old}((?:[.\\[][^{}\\s]*)?\\s*\\}\\}?)`, 'g'),
		new RegExp(`(\\[\\s*["'])${old}(["']\\s*\\])`, 'g'),
		new RegExp(`(\\.get\\(\\s*["'])${old}(["'])`, 'g')
	];
	if (isPythonCode) {
		patterns.push(new RegExp(`(^|[^\\w.'"{@])${old}(?![\\w'"]|\\s*\\})`, 'gm'));
	}
	let result = text;
	for (const re of patterns) {
		result = result.replace(re, (_m, before: string, after: string | undefined) => {
			count++;
			return `${before}${newName}${typeof after === 'string' ? after : ''}`;
		});
	}
	return { text: result, count };
}

/** Walks the string properties of a component (skipping identity and run results), replacing in place when asked. */
function walkComponentText(field: ICustomField, visit: (text: string, path: string, isPythonCode: boolean) => string | undefined): void {
	const isPython = (field.type || '').toLowerCase() === 'python';
	const walk = (value: unknown, path: string, key: string, depth: number): unknown => {
		if (depth > 8) {
			return value;
		}
		if (typeof value === 'string') {
			const next = visit(value, path, key === 'pythonCode' || (isPython && key === 'defaultContent'));
			return next === undefined ? value : next;
		}
		if (Array.isArray(value)) {
			for (let i = 0; i < value.length; i++) {
				value[i] = walk(value[i], `${path}.${i}`, key, depth + 1);
			}
			return value;
		}
		if (value && typeof value === 'object') {
			const obj = value as Record<string, unknown>;
			for (const k of Object.keys(obj)) {
				if (!isSkippedKey(k)) {
					obj[k] = walk(obj[k], path ? `${path}.${k}` : k, k, depth + 1);
				}
			}
		}
		return value;
	};
	walk(field, '', '', 0);
}

/** Where the other components of `fields` use variable `name` (component `selfId` itself is skipped). */
export function findOutputVariableReferences(fields: readonly ICustomField[], selfId: string, name: string): IOutputVariableReference[] {
	const refs: IOutputVariableReference[] = [];
	if (!name) {
		return refs;
	}
	const self = selfId.toLowerCase();
	for (const field of fields) {
		if (!field || (field.id || '').toLowerCase() === self) {
			continue;
		}
		// Read-only walk on a copy: the visitor returns undefined, so nothing changes
		const copy = JSON.parse(JSON.stringify(field)) as ICustomField;
		walkComponentText(copy, (text, path, isPythonCode) => {
			const { count } = replaceOutputVariableInText(text, name, name, isPythonCode);
			if (count > 0) {
				refs.push({ fieldId: field.id, fieldLabel: field.label || field.id, path, count });
			}
			return undefined;
		});
	}
	return refs;
}

/** Replaces the references to `oldName` with `newName` in the other components of `fields` (mutates them). Returns the count. */
export function replaceOutputVariableReferences(fields: readonly ICustomField[], selfId: string, oldName: string, newName: string): number {
	if (!oldName || !newName || oldName === newName) {
		return 0;
	}
	const self = selfId.toLowerCase();
	let total = 0;
	for (const field of fields) {
		if (!field || (field.id || '').toLowerCase() === self) {
			continue;
		}
		walkComponentText(field, (text, _path, isPythonCode) => {
			const { text: next, count } = replaceOutputVariableInText(text, oldName, newName, isPythonCode);
			total += count;
			return count > 0 ? next : undefined;
		});
	}
	return total;
}

/** Total number of references in a list (what "Also update N references?" counts). */
export function countOutputVariableReferences(refs: readonly IOutputVariableReference[]): number {
	return refs.reduce((n, r) => n + r.count, 0);
}
