/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { cardThinkingStates } from '../../../aiAgent/common/cardThinking.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { ICustomModulesService } from '../../common/customModules.js';
import { IWorkspaceItem, IWorkspacesExplorerService } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { STATUS_CATEGORIES } from '../../../workspacesExplorer/common/workspaceLifecycle.js';
import { isNetworkAddress, isServerDatabase, safeDatabaseTarget } from '../../../../../platform/databases/common/databaseAddress.js';
import { CustomFieldType, ICustomField, ICustomModule, IActionButton, IStatusDefinition, DEFAULT_STATUS_DEFINITIONS, normalizeFieldType } from '../../../entityPersistence/common/entityPersistence.js';
import { resolveDefaultModel } from '../../../agentsManager/common/agentsManager.js';
import { getTemplateNameClashError } from '../../common/templateNameClash.js';
import { keepExistingComponentNames } from '../../common/componentNames.js';
import { CARD_OUTPUT_RULES, IAiBasePrimitive, IComponentConfigProp, buildAiBasePrimitives, describeAiConfigProps, getAiConfigProps, getAiTemplateComponentTypes, getSecretPropNames } from '../../common/componentRegistry.js';
import { sortByComponentLabel } from '../../common/componentSort.js';
import { coerceComponentConfigValue, validateComponentConfig } from '../../common/componentConfigSchema.js';
import { canonicalTicketType, withBuiltInTicketTypes } from '../../common/ticketTypeChoice.js';
import { CREDENTIAL_MASK, isPlaintextSecretValue } from '../../common/credentialVault.js';
import { formatShellEnvRows, parseShellEnvRows, shouldHintCredential } from '../../common/shellComponent.js';
import { getBuiltInTemplateDeleteMessage, isBuiltInTemplate, isBuiltInTemplateId, isBuiltInCanvasTypeId } from '../../common/builtInTemplates.js';
import { ITEM_LINES_RULE, normalizeItemLinesValue } from '../../../workspacesExplorer/common/textItems.js';
import { compactBlobsForAi, ICompactReport } from '../../../aiAgent/common/toolResultFit.js';
import { AI_AGENT_LIMIT_KEYS, floorAiSetAgentLimits, goalWithCardReferences, IAiLimitAdjustment, NO_LIMITS_REASON, settleAiAgentMemoryTicks, takeOldContextCards } from '../../../aiAgent/common/aiAgentConfig.js';
import { ITemplateSource, setTemplateSource, templateSourceOf } from '../../common/templateVersions.js';
import { addDefaultTemplateCards, IDefaultCardsResult, missingDefaultCards, missingDefaultCardsSentence } from '../../common/templateDefaultCards.js';
import { ensureComponentsInstalled, installedComponentsSentence, marketInstalledState } from '../../../market/common/marketInstalled.js';
import { addVariablesToInputs, ambiguousVariablesSentence, findUndefinedCardVariables, inputCandidateNames, setInCodeSentences, usedByMap, variableKey } from '../../common/selfContainedInputs.js';
import { templateModelCards } from '../../../workflowsManager/common/workflowModelCards.js';
import { personTickByAi } from '../../../aiAgent/common/aiAgentNeeds.js';
import { provenUserSaid, userWordsOf } from '../../../aiAgent/common/userSaid.js';

export const ListCustomModulesToolId = 'anyagent_list_custom_modules';
export const GenerateCustomModuleToolId = 'anyagent_generate_custom_module';
export const ToggleCustomModuleStatusToolId = 'anyagent_toggle_custom_module_status';
export const DeleteCustomModuleToolId = 'anyagent_delete_custom_module';

function toolResult(data: unknown, message?: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: typeof data === 'string' ? data : JSON.stringify(data, undefined, 2)
		}],
		toolResultMessage: message
	};
}

function toolError(errorMessage: string): IToolResult {
	return {
		content: [{
			kind: 'text',
			value: JSON.stringify({ error: errorMessage }, undefined, 2)
		}],
		toolResultError: errorMessage,
		toolResultMessage: `Error: ${errorMessage}`
	};
}

/** Component types the AI may use in templates (generated from the component registry). */
const AI_FIELD_TYPES: ReadonlySet<string> = new Set<string>(getAiTemplateComponentTypes());

/** `base_primitives` of listCustomModules, generated from the component registry (prompt example uses the default model). */
function buildBasePrimitives(): IAiBasePrimitive[] {
	const defaultModel = resolveDefaultModel({ providerId: 'gemini', modelId: 'gemini-2.5-flash' });
	return buildAiBasePrimitives().map(p => p.type === 'prompt'
		? { ...p, example: { ...p.example, targetProvider: defaultModel.providerId, targetModel: defaultModel.modelId } }
		: p);
}

/**
 * Validates the `config` settings of a component against the registry schema (only `config`-role properties may be
 * written, secrets must be variable references) and copies them onto the field. Returns an error message or undefined.
 */
function applyComponentConfig(field: ICustomField, type: string, config: Record<string, unknown>): string | undefined {
	const errors = validateComponentConfig(type, config, { writableRoles: ['config'], checkRequired: false, aiWrite: true, label: field.label });
	if (errors.length > 0) {
		return errors.map(e => e.message).join(' ');
	}
	const props = new Map<string, IComponentConfigProp>(getAiConfigProps(type).map(prop => [prop.name, prop]));
	const target = field as unknown as Record<string, unknown>;
	for (const [key, raw] of Object.entries(config)) {
		const prop = props.get(key);
		if (prop && raw !== undefined && raw !== null) {
			target[key] = coerceComponentConfigValue(prop, raw);
		}
	}
	return undefined;
}

/** Field types the AI may use, generated from the registry so the tool schema can never drift from validation. */
function aiFieldTypes(): string[] {
	return Array.from(AI_FIELD_TYPES);
}

/** One-line list of the base primitives, generated from the registry so the tool description always matches what is returned. */
function describeBasePrimitives(): string {
	const types = aiFieldTypes();
	return `${types.length} base primitives: ${types.join(', ')}`;
}

/**
 * CI-34: the fields as AI tools may see them: a plain-text secret (older templates) is replaced with •••• so an AI
 * tool never reads a secret value; credential references and {variables} are kept (they are not values).
 */
export function hideSecretValuesForAi(fields: readonly ICustomField[]): ICustomField[] {
	const secretNames = getSecretPropNames();
	return fields.map(field => {
		const copy: ICustomField = { ...field };
		for (const name of secretNames) {
			if (isPlaintextSecretValue(Reflect.get(copy, name))) {
				Reflect.set(copy, name, CREDENTIAL_MASK);
			}
		}
		if (Array.isArray(copy.credentials)) {
			copy.credentials = copy.credentials.map(c => isPlaintextSecretValue(c.value) ? { ...c, value: CREDENTIAL_MASK } : c);
		}
		// CI-107: secret-looking headers / query parameters typed as plain text
		const secretName = /authorization|token|api[-_]?key|apikey|secret|password|passwd|cookie|session/i;
		if (Array.isArray(copy.httpHeaders)) {
			copy.httpHeaders = copy.httpHeaders.map(h => secretName.test(h.key || '') && isPlaintextSecretValue(h.value) ? { ...h, value: CREDENTIAL_MASK } : h);
		}
		if (Array.isArray(copy.httpParams)) {
			copy.httpParams = copy.httpParams.map(h => secretName.test(h.key || '') && isPlaintextSecretValue(h.value) ? { ...h, value: CREDENTIAL_MASK } : h);
		}
		// UI-75: a Shell environment value may be plain text; a secret-looking one is not shown to the AI
		if (typeof copy.shellEnv === 'string' && copy.shellEnv) {
			copy.shellEnv = formatShellEnvRows(parseShellEnvRows(copy.shellEnv).map(r => shouldHintCredential(r) ? { ...r, value: CREDENTIAL_MASK } : r), copy.shellEnv);
		}
		return copy;
	});
}

/** Secret settings that must be variable references, generated from the registry. */
function describeSecretProps(): string {
	return `${getSecretPropNames().join(', ')}, and every browser credentials value`;
}

/**
 * CI-124: the workspace a deleting tool acts on. 'current' (and its aliases) = the current workspace; otherwise an exact
 * code, root ticket ID or name (any case). An unknown value is an error listing the known workspaces (no fallback).
 * CI-136: the root ticket ID (`DEMO-0000`) names the workspace whose code is `DEMO`.
 */
async function resolveWorkspaceStrict(workspacesExplorerService: IWorkspacesExplorerService, workspaceId: string, onUnknown = 'Nothing was deleted. ', hint = ' Omit workspace_id to delete the global template.'): Promise<{ ok: true; uri: URI; label: string } | { ok: false; error: string }> {
	let workspaces: IWorkspaceItem[] = [];
	try {
		workspaces = await workspacesExplorerService.getWorkspaces() ?? [];
	} catch { }
	const wanted = workspaceId.trim().toLowerCase();
	const labelOf = (w: IWorkspaceItem) => w.code || w.name || w.id || w.uri.fsPath;
	if (['current', 'active', 'default', '/', '.'].includes(wanted)) {
		const current = workspaces.find(w => w.isCurrent) || workspaces[0];
		if (current) {
			return { ok: true, uri: current.uri, label: labelOf(current) };
		}
	}
	for (const w of workspaces) {
		if (!w.code) {
			try {
				w.code = await workspacesExplorerService.resolveEntityCode(w.uri);
			} catch { }
		}
		if ([w.code, w.id, w.name].some(v => typeof v === 'string' && v.toLowerCase() === wanted)) {
			return { ok: true, uri: w.uri, label: labelOf(w) };
		}
		const code = (w.code || '').trim().toLowerCase().replace(/-0000$/, '');
		if (code && wanted === `${code}-0000`) {
			return { ok: true, uri: w.uri, label: labelOf(w) };
		}
	}
	const known = workspaces.map(w => [w.code, w.name].filter(Boolean).join(' / ') || w.uri.fsPath);
	return { ok: false, error: `Unknown workspace_id '${workspaceId.trim()}'. ${onUnknown}Known workspaces: ${known.length ? known.join('; ') : '(none)'}.${hint}` };
}

/**
 * CI-125: the workspace of the template tools other than delete. Omitted (or empty): the current workspace, as before;
 * given: it must name a known workspace (else an error listing them, never a silent fallback).
 */
async function resolveTemplateToolWorkspace(workspacesExplorerService: IWorkspacesExplorerService, workspaceId: unknown, onUnknown: string): Promise<{ ok: true; uri: URI | undefined } | { ok: false; error: string }> {
	if (workspaceId === undefined || workspaceId === null || !String(workspaceId).trim()) {
		return { ok: true, uri: await resolveWorkspaceUri(workspacesExplorerService, undefined) };
	}
	const strict = await resolveWorkspaceStrict(workspacesExplorerService, String(workspaceId), onUnknown, ' Omit workspace_id to use the current workspace.');
	return strict.ok ? { ok: true, uri: strict.uri } : strict;
}

const TEMPLATE_TOOL_WORKSPACE_RULE = 'Omitted: the current workspace. Given: an exact workspace code (DEMO), root ticket ID (DEMO-0000) or name (any case; \'current\' = the current workspace); an unknown value is an error that lists the known workspaces (it never falls back to the current workspace).';

async function resolveWorkspaceUri(workspacesExplorerService: IWorkspacesExplorerService, workspaceId?: string): Promise<URI | undefined> {
	try {
		const workspaces = await workspacesExplorerService.getWorkspaces();
		if (!workspaces || workspaces.length === 0) { return undefined; }

		const trimmedId = (workspaceId || '').trim();
		if (!trimmedId || trimmedId === 'current' || trimmedId === 'active' || trimmedId === 'default' || trimmedId === '/' || trimmedId === '.') {
			const current = workspaces.find(w => w.isCurrent) || workspaces[0];
			return current?.uri;
		}

		// Match by code or id or name
		for (const w of workspaces) {
			if (!w.code) {
				try {
					w.code = await workspacesExplorerService.resolveEntityCode(w.uri);
				} catch { }
			}
			if ((w.code && w.code.toLowerCase() === trimmedId.toLowerCase()) ||
				(w.id && w.id.toLowerCase() === trimmedId.toLowerCase()) ||
				(w.name && w.name.toLowerCase() === trimmedId.toLowerCase())) {
				return w.uri;
			}
		}

		const current = workspaces.find(w => w.isCurrent) || workspaces[0];
		return current?.uri;
	} catch {
		return undefined;
	}
}

// -------------------------------------------------------------
// 1. anyagent_list_custom_modules
// -------------------------------------------------------------

/** CI-148: the Type Definition / Type Prompt / descriptions of the summary list are cut to this many characters. */
const LIST_TEXT_MAX = 240;

function shortText(text: string | undefined, max = LIST_TEXT_MAX): string {
	const t = String(text ?? '').replace(/\s+/g, ' ').trim();
	return t.length > max ? `${t.slice(0, max)}… (${t.length - max} more characters: read the template with module_id)` : t;
}

/** The first sentence (or the first LIST_TEXT_MAX characters) of a description. */
function firstSentence(text: string | undefined): string {
	const t = String(text ?? '').replace(/\s+/g, ' ').trim();
	const end = t.search(/[.!?](\s|$)/);
	const first = end > 0 && end < LIST_TEXT_MAX ? t.slice(0, end + 1) : t.slice(0, LIST_TEXT_MAX);
	return first.length < t.length ? `${first} …` : first;
}

/** CI-148: one card of the summary list: what it is called and what it is, not its settings or saved data. */
export function summarizeFieldForAi(field: ICustomField): Record<string, unknown> {
	return {
		id: field.id,
		label: field.label,
		type: field.type,
		...(field.outputVariableName ? { variable: field.outputVariableName } : {}),
		...(field.componentRef ? { class: field.componentRef } : {}),
		...(Array.isArray(field.itemFields) && field.itemFields.length ? { item_fields: field.itemFields.map(f => ({ id: f.id, label: f.label, type: f.type })) } : {})
	};
}

/** CI-165: the Type Definition of the short list is cut to this many characters. */
const LIST_TYPE_DEFINITION_MAX = 120;

/**
 * CI-148 / CI-165: one template of the short list. The list once carried every card with all its saved settings and
 * data (7.4 million characters for 24 templates, CI-148), then every card's id, label and type: still 54k characters for
 * 32 templates, which a model read only to look for the two templates a workflow uses (CI-165). Now one short line per
 * template; module_id gives one template in full.
 */
export function summarizeModuleForAi(m: ICustomModule): Record<string, unknown> {
	return {
		id: m.id,
		name: m.name,
		storageScope: m.storageScope || 'global',
		// CI-112: the template of a built-in ticket type (editable, never deletable)
		built_in: isBuiltInTemplate(m),
		...(m.isDeprecated ? { disabled: true } : {}),
		field_count: m.fields?.length || 0,
		type_definition: shortText(m.description, LIST_TYPE_DEFINITION_MAX)
	};
}

/**
 * CI-148: one template in full for the AI: every card with its settings (plain secrets shown as ••••, CI-34); binary
 * data (data: URLs, base64) and cached runtime data (last query rows, inline audio) are left out and named in
 * `omitted_for_ai`. Those are not settings: updating the template keeps them as they are.
 */
export function moduleDetailForAi(m: ICustomModule, fieldId?: string): Record<string, unknown> {
	const report: ICompactReport = { omitted: [] };
	const allFields = hideSecretValuesForAi(m.fields || []);
	const fields = fieldId ? allFields.filter(f => (f.id || '').toLowerCase() === fieldId.toLowerCase()) : allFields;
	const detail: Record<string, unknown> = {
		id: m.id,
		name: m.name,
		color: m.color,
		icon: m.icon,
		storageScope: m.storageScope || 'global',
		built_in: isBuiltInTemplate(m),
		disabled: !!m.isDeprecated,
		type_definition: m.description || '',
		type_prompt: m.prompt || '',
		field_count: m.fields?.length || 0,
		...(fieldId ? {} : { statuses: m.statuses ?? [] }),
		fields: compactBlobsForAi(fields, report, 'fields')
	};
	if (report.omitted.length) {
		detail.omitted_for_ai = `Left out (not settings; the template files keep them and an update does not change them): ${report.omitted.join('; ')}.`;
	}
	return detail;
}

export class ListCustomModulesTool implements IToolImpl {

	constructor(
		private readonly customModulesService: ICustomModulesService,
		private readonly workspacesExplorerService: IWorkspacesExplorerService
	) { }

	getToolData(): IToolData {
		return {
			id: ListCustomModulesToolId,
			toolReferenceName: 'listCustomModules',
			displayName: localize('customModules.tool.list.displayName', "List Custom Modules & Component Library"),
			userDescription: localize('customModules.tool.list.userDescription', "List existing custom modules, base primitives, and reusable classes"),
			modelDescription: `List all existing Custom Modules (ticket templates), the available Base Primitives (${describeBasePrimitives()}), and reusable composite component classes. base_primitives lists only the components INSTALLED on this computer (the user can Get or Delete each component in the Market); not_installed_components lists the others ({type, label}). You may still use a not-installed component: anyagent_generate_custom_module installs it automatically and says so in installed: [...]; tell the user. Use this to discover available field building blocks before synthesizing a custom module schema. Without module_id it returns a SHORT LIST: each template's id, name, storageScope, built_in, disabled, field_count and the start of its Type Definition (no cards, no Type Prompt, no statuses), each base primitive's type, label and first sentence, each reusable class's item fields. For the full definition of ONE template (every card with all its settings, its Type Prompt and statuses, needed before you change its cards) pass module_id (and field_id for one card only); for one base primitive in full (description, example, outputs, notes) pass primitive_type; for one reusable class pass class_id. Binary data (inline audio, images) and cached query rows are never returned.`,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.layout,
			inputSchema: {
				type: 'object',
				properties: {
					workspace_id: {
						type: 'string',
						description: `Optional workspace whose templates are listed (its own copies win over the global templates). ${TEMPLATE_TOOL_WORKSPACE_RULE}`
					},
					module_id: {
						type: 'string',
						description: 'Optional: the id of ONE template to return in full (every card with all its settings) instead of the summary list.'
					},
					field_id: {
						type: 'string',
						description: 'Optional, with module_id: return only this card of the template (a template with very long cards).'
					},
					primitive_type: {
						type: 'string',
						description: 'Optional: one base primitive type (e.g. \'python\') to return in full: description, example, outputs and notes.'
					},
					class_id: {
						type: 'string',
						description: 'Optional: the id of one reusable class to return in full (all item fields with their settings).'
					}
				}
			}
		};
	}

	async invoke(invocation: IToolInvocation, countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		try {
			const params = (invocation.parameters || {}) as { workspace_id?: string; module_id?: string; field_id?: string; primitive_type?: string; class_id?: string };
			// CI-125: an unknown workspace_id is an error
			const ws = await resolveTemplateToolWorkspace(this.workspacesExplorerService, params.workspace_id, '');
			if (!ws.ok) {
				return toolError(ws.error);
			}
			const workspaceUri = ws.uri;
			const want = (v: unknown) => typeof v === 'string' && v.trim() ? v.trim() : undefined;
			const moduleId = want(params.module_id);
			const fieldId = want(params.field_id);
			const primitiveType = want(params.primitive_type);
			const classId = want(params.class_id);

			// CI-148: one base primitive in full
			if (primitiveType) {
				const primitives = buildBasePrimitives();
				const p = primitives.find(x => x.type.toLowerCase() === primitiveType.toLowerCase());
				if (!p) {
					return toolError(`Unknown primitive_type '${primitiveType}'. Known types: ${primitives.map(x => x.type).join(', ')}.`);
				}
				return toolResult({ base_primitive: p }, `Base primitive ${p.type} (${p.label}).`);
			}

			const [modules, compositeComponents] = await Promise.all([
				this.customModulesService.getCustomModules(workspaceUri),
				this.customModulesService.getCompositeComponents(workspaceUri)
			]);

			// CI-148: one template in full (or one of its cards)
			if (moduleId) {
				const m = modules.find(x => (x.id || '').toLowerCase() === moduleId.toLowerCase());
				if (!m) {
					return toolError(`Custom module '${moduleId}' was not found. Known templates: ${modules.map(x => x.id).join(', ') || '(none)'}.`);
				}
				const detail = moduleDetailForAi(m, fieldId);
				if (fieldId && (detail.fields as unknown[]).length === 0) {
					return toolError(`Template '${m.id}' has no card with id '${fieldId}'. Its cards: ${(m.fields || []).map(f => `${f.id} (${f.label})`).join(', ') || '(none)'}.`);
				}
				return toolResult({ custom_module: detail }, fieldId ? `Card ${fieldId} of custom module ${m.id}.` : `Custom module ${m.id} with ${m.fields?.length || 0} card(s).`);
			}

			// CI-148: one reusable class in full
			if (classId) {
				const c = compositeComponents.find(x => (x.id || '').toLowerCase() === classId.toLowerCase());
				if (!c) {
					return toolError(`Reusable class '${classId}' was not found. Known classes: ${compositeComponents.map(x => x.id).join(', ') || '(none)'}.`);
				}
				const report: ICompactReport = { omitted: [] };
				return toolResult({ reusable_class: { id: c.id, name: c.name, description: c.description || '', itemFields: compactBlobsForAi(hideSecretValuesForAi(c.itemFields || []), report, 'itemFields') } }, `Reusable class ${c.id}.`);
			}

			// CI-228: Workflow is a canvas type, not a template: a leftover workflow.yaml is not listed as one
			const modulesSummary = modules.filter(m => !isBuiltInCanvasTypeId(m.id)).map(summarizeModuleForAi);
			const reusableClassesSummary = sortByComponentLabel(compositeComponents, c => c.name).map(c => ({
				id: c.id,
				name: c.name,
				description: shortText(c.description),
				item_fields: (c.itemFields || []).map(summarizeFieldForAi)
			}));

			const allPrimitives = buildBasePrimitives();
			// UI-153: the components the user deleted in the Market are listed apart (the AI may still use them: they are installed automatically)
			const basePrimitives = allPrimitives.filter(p => marketInstalledState.isComponentInstalled(p.type));
			const notInstalled = allPrimitives.filter(p => !marketInstalledState.isComponentInstalled(p.type));
			// CI-148: compact JSON (no indentation): 24 real templates are about 20k characters this way, 35k indented
			return toolResult(JSON.stringify({
				custom_modules: modulesSummary,
				base_primitives: basePrimitives.map(p => ({ type: p.type, label: p.label, summary: firstSentence(p.description) })),
				not_installed_components: notInstalled.map(p => ({ type: p.type, label: p.label })),
				...(notInstalled.length ? { not_installed_hint: 'These components are not installed on this computer (Market). Using one in a card installs it automatically; the result then says installed: [...] and you tell the user.' } : {}),
				reusable_classes: reusableClassesSummary,
				detail_hint: 'This is a short list (no cards). Call anyagent_list_custom_modules again with module_id for one template in full: its cards with all settings, Type Prompt and statuses (field_id for one card); primitive_type for one base primitive in full; class_id for one reusable class. To find the templates a workflow creates tickets from, read the workflow with anyagent_get_workflow (ticket_templates) instead of opening templates one by one.'
			}), `Found ${modules.length} custom module(s), ${basePrimitives.length} base primitive types${notInstalled.length ? ` installed (${notInstalled.length} more not installed)` : ''}, and ${reusableClassesSummary.length} reusable class(es).`);
		} catch (err) {
			return toolError(`Failed to list custom modules: ${(err as Error).message || err}`);
		}
	}

	async prepareToolInvocation?(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return undefined;
	}
}

// -------------------------------------------------------------
// 2. anyagent_generate_custom_module
// -------------------------------------------------------------
/** A table column as provided by the model; values are validated/coerced before use. */
interface IGenerateTableColumnParameter {
	id?: string;
	name?: unknown;
	dataType?: unknown;
	primaryKey?: unknown;
}

/** A `parameters` component entry as provided by the model; values are validated/coerced before use. */
interface IGenerateParameterDefinitionParameter {
	name?: unknown;
	label?: unknown;
	defaultValue?: unknown;
	options?: unknown;
	description?: unknown;
}

/** An `output` component spec as provided by the model; values are validated/coerced before use. */
interface IGenerateOutputSpecParameter {
	label?: unknown;
	sourceExpression?: unknown;
	fieldKey?: unknown;
	enabled?: unknown;
	defaultFormat?: unknown;
	varName?: unknown;
}

export interface IGenerateCustomModuleFieldParameter {
	id: string;
	label: string;
	type: CustomFieldType;
	options?: string[];
	itemFields?: ICustomField[];
	componentRef?: string;
	buttons?: IActionButton[];
	unit?: string;
	precision?: number;
	min?: number;
	max?: number;
	step?: number;
	tableDbPath?: unknown;
	tableDbTableName?: unknown;
	tableColumns?: Array<IGenerateTableColumnParameter>;
	tableRows?: unknown;
	parameters?: Array<IGenerateParameterDefinitionParameter | null | undefined>;
	outputSpecs?: Array<IGenerateOutputSpecParameter | null | undefined>;
	/** Component settings may be nested in `config` ... */
	config?: unknown;
	/** ... or given directly on the field (any key of the component's config catalog). */
	[configKey: string]: unknown;
}

/**
 * CI-176 (ANYAG-0781): the AI Agent limits an AI sets on a template card: only when the card's user_said quotes the user
 * (floorAiSetAgentLimits); recorded on the card (limitsSetBy) with limits_reason.
 */
function floorTemplateAgentLimits(field: ICustomField, merged: Record<string, unknown>, given: Record<string, unknown>, existing: ICustomField | undefined, adjustedOut: (IAiLimitAdjustment & { card: string })[]): void {
	const target = field as unknown as Record<string, unknown>;
	const before = (existing ?? {}) as unknown as Record<string, unknown>;
	const keys = AI_AGENT_LIMIT_KEYS.filter(k => merged[k] !== undefined && typeof target[k] === 'number' && target[k] !== before[k]);
	if (keys.length === 0) {
		return;
	}
	const text = (v: unknown) => v === undefined || v === null ? '' : String(v).replace(/\s+/g, ' ').trim();
	const userSaid = text(given.user_said);
	const reason = text(given.limits_reason);
	const floor = floorAiSetAgentLimits(target, keys, { userSaid, before, howToKeep: 'give "user_said" on this card quoting the user' });
	adjustedOut.push(...floor.adjusted.map(a => ({ card: String(field.label || field.id), ...a })));
	const set = keys.filter(k => !floor.leftOut.includes(k));
	if (set.length === 0) {
		return;
	}
	const values: Record<string, number> = {};
	for (const k of set) {
		values[k] = target[k] as number;
	}
	const adjusted = floor.adjusted.filter(a => set.some(k => k === a.field)).map(a => ({ field: a.field, asked: a.asked, now: a.now }));
	target.limitsSetBy = { by: 'AI', because: reason || (floor.userAsked.length ? `the user said "${userSaid}"` : NO_LIMITS_REASON), at: new Date().toISOString(), values, ...(adjusted.length ? { adjusted } : {}) };
}

/** ANYAG-0371: the field keys generateCustomModule reads for a type, besides the type's `config` settings. */
function handledFieldKeys(type: string): string[] {
	const keys = ['id', 'label', 'type', 'config'];
	switch (type) {
		case 'select': case 'multiselect': keys.push('options'); break;
		case 'dynamic_list': keys.push('itemFields', 'componentRef'); break;
		case 'button_group': keys.push('buttons'); break;
		case 'number': keys.push('unit', 'precision', 'min', 'max', 'step'); break;
		case 'table': keys.push('tableColumns', 'tableDbPath', 'tableDbTableName', 'tableRows'); break;
		case 'parameters': keys.push('parameters'); break;
		case 'output': keys.push('outputSpecs'); break;
		// CI-176: the user's words for a limit, and why the limits were set
		case 'ai_agent': keys.push('user_said', 'limits_reason'); break;
	}
	return keys;
}

/** ANYAG-0371: one line naming the keys of a field that generateCustomModule did not apply, or undefined. */
export function describeIgnoredFieldKeys(field: Record<string, unknown>, type: string, where: string): string | undefined {
	const configProps = getAiConfigProps(type).map(prop => prop.name);
	const handled = new Set<string>([...handledFieldKeys(type), ...configProps]);
	const ignored = Object.keys(field).filter(key => !handled.has(key) && field[key] !== undefined);
	if (ignored.length === 0) {
		return undefined;
	}
	return `${where}: ignored ${ignored.map(k => `'${k}'`).join(', ')} (not used for type ${type}; the keys it uses: ${[...handledFieldKeys(type), ...configProps.filter(p => !handledFieldKeys(type).includes(p))].join(', ')}).`;
}

/** ANYAG-0371: `label (id, type)` of a card, for the change report. */
function describeCard(field: ICustomField): string {
	return `${field.label || field.id} (${field.id}, ${field.type})`;
}

/** ANYAG-0371: what a generateCustomModule call changed in the card list, compared by card id. */
export interface ICardChanges {
	readonly added: string[];
	readonly changed: string[];
	readonly removed: string[];
	readonly unchanged: string[];
}

/**
 * UI-153: the component types of the cards (and Container sub-fields) that are new in `after` or have another type
 * than before: these are the components a template change "uses" and installs when they are not installed.
 */
export function newCardComponentTypes(before: readonly ICustomField[], after: readonly ICustomField[]): string[] {
	const old = new Map(before.map(f => [(f.id || '').toLowerCase(), f]));
	const types = new Set<string>();
	for (const f of after) {
		const prev = old.get((f.id || '').toLowerCase());
		if (!prev || prev.type !== f.type) {
			types.add(f.type);
		}
		const prevSubs = new Map((prev?.itemFields ?? []).map(sf => [(sf.id || '').toLowerCase(), sf]));
		for (const sub of f.itemFields ?? []) {
			const prevSub = prevSubs.get((sub.id || '').toLowerCase());
			if (!prevSub || prevSub.type !== sub.type) {
				types.add(sub.type);
			}
		}
	}
	return [...types];
}

export function diffTemplateCards(before: readonly ICustomField[], after: readonly ICustomField[]): ICardChanges {
	const byId = (fields: readonly ICustomField[]) => new Map(fields.map(f => [(f.id || '').toLowerCase(), f]));
	const old = byId(before);
	const next = byId(after);
	const changes: ICardChanges = { added: [], changed: [], removed: [], unchanged: [] };
	for (const [id, field] of next) {
		const prev = old.get(id);
		if (!prev) {
			changes.added.push(describeCard(field));
		} else if (JSON.stringify(prev) !== JSON.stringify(field)) {
			changes.changed.push(describeCard(field));
		} else {
			changes.unchanged.push(describeCard(field));
		}
	}
	for (const [id, field] of old) {
		if (!next.has(id)) {
			changes.removed.push(describeCard(field));
		}
	}
	return changes;
}

/**
 * CI-121: the card settings that are prose the user reads in a box (one list item per line); code, URLs and other
 * settings are never normalized.
 */
const PROSE_CARD_SETTINGS: Readonly<Record<string, readonly string[]>> = {
	text: ['defaultContent'],
	textarea: ['defaultContent'],
	prompt: ['defaultContent', 'defaultUserPrompt', 'defaultUserPrompts'],
	tts: ['defaultContent']
};

/** CI-121: normalizes the prose settings of a card that this call sets (`given`); changed ones are pushed to `changed`. */
export function normalizeCardProseSettings(field: ICustomField, given: Record<string, unknown>, where: string, changed: string[]): void {
	const target = field as unknown as Record<string, unknown>;
	for (const key of PROSE_CARD_SETTINGS[field.type] ?? []) {
		if (given[key] === undefined) {
			continue;
		}
		const value = target[key];
		target[key] = Array.isArray(value)
			? value.map((item, i) => normalizeItemLinesValue(item, `${where}.${key}[${i}]`, changed))
			: normalizeItemLinesValue(value, `${where}.${key}`, changed);
	}
}

export interface IGenerateCustomModuleParameters {
	module_id: string;
	module_name?: string;
	color?: string;
	type_definition?: string;
	type_prompt?: string;
	storage_scope?: 'global' | 'workspace';
	fields?: IGenerateCustomModuleFieldParameter[];
	statuses?: IStatusDefinition[];
	workspace_id?: string;
	auto_open?: boolean;
	/** CI-159: default values of the Inputs added automatically (by name). */
	input_defaults?: Record<string, unknown>;
	/** CI-166: a new template without an Inputs card: why it needs none. */
	no_inputs_reason?: string;
	/** CI-166: a new template without an Output card: why it needs none. */
	no_output_reason?: string;
}

export class GenerateCustomModuleTool implements IToolImpl {

	constructor(
		private readonly customModulesService: ICustomModulesService,
		private readonly workspacesExplorerService: IWorkspacesExplorerService,
		/** Fills / validates Call Sub-Workflow cards and rejects call cycles before saving (CI-38); returns an error. */
		private readonly prepareTemplate?: (module: ICustomModule, workspaceUri: URI | undefined) => Promise<string | undefined>
	) { }

	getToolData(): IToolData {
		return {
			id: GenerateCustomModuleToolId,
			toolReferenceName: 'generateCustomModule',
			displayName: localize('customModules.tool.generate.displayName', "Generate Custom Module"),
			userDescription: localize('customModules.tool.generate.userDescription', "Create or synthesize a custom module schema with Type Definition, Type Prompt, and fields"),
			modelDescription: 'Create a new Custom Module (ticket template) or update an existing one (same module_id, case-insensitive). Writes the template YAML; a new template opens in the Schema Designer (auto_open). '
				+ 'Every component type may be used, also one that is not installed on this computer (the user can delete components in the Market; anyagent_list_custom_modules lists them in not_installed_components): a new card (or a card given another type) of a not-installed component installs it automatically, and the result says installed: ["browser"] and tell_the_user; tell the user it was installed. Nothing is ever uninstalled. '
				+ 'UPDATE RULES: only the parameters you send change; omitted ones keep their saved value. `fields` REPLACES THE WHOLE CARD LIST: every existing card you do not list is REMOVED from the template, so to add or change one card send ALL cards you want to keep (read them with listCustomModules and module_id first; a card you send with only its id, label and type keeps its saved settings). Omit `fields` (or send []) to keep every card. '
				+ 'A listed card with the id of an existing card (or, when no id matches, its label) modifies that card: it keeps its saved settings and its saved label (labels of existing cards never change; renaming is not possible), and only the settings you send change. A card with a new id is added with the label you give. The Title card is always first and cannot be changed (a Title card you send is ignored). '
				+ 'ERRORS (nothing is saved): a card without id, label or type; an unknown type; two cards with the same id; an unknown or invalid `config` setting; a plain-text secret; an unknown status category; an invalid storage_scope. '
				+ 'SELF-CONTAINED RULE: a ticket of the template must be able to run on its own, so every {variable} a runnable card uses (AI Agent goal / rules, AI Prompt text, Python, Shell, HTTP, SSH, Browser URL, Git, Check, Data Table SQL, Create / Run Tickets, ...) must be an Input of the template (the Inputs card, type parameters) or the title / Variable Name of one of its cards ({title}, {description}, {ticketId}, {ticketName} and {status} always exist). After your change, every variable that is used but not defined is ADDED to the Inputs card (created after Title / Description when the template has none), with a plain description and a default value only when you give one in input_defaults; changes.inputs_added lists them. A reference to a part of an undefined value ({x.y}, {x["k"]}) is an error (nothing is saved): add the card that produces x, or use a plain {name}. A {name} that another card of the template sets only INSIDE its Python / Shell code is also an error (nothing is saved; a card passes on only its result, OUTPUT in Python): set that card\'s Variable Name (outputVariableName) to the name and make its result that value, or reference the card\'s own variable. Prefer declaring the Inputs yourself (with a description and default) in an Inputs card. A workflow that creates the ticket fills these Inputs from its Create Tickets params and from its own variables of the same names. '
				+ 'NEW TEMPLATE = A FUNCTION: a new template has an Inputs card (type parameters, "Inputs (Runtime Variables)": its parameters, the values a ticket of it needs) and an Output card (type output: its result, like a return value; outputSpecs with the main product, e.g. {"label": "spec", "fieldKey": "<id of the main card>"} or {"label": "summary", "sourceExpression": "{summary}"}, plus a status item {"label": "success", "sourceExpression": "True"}). Declare both yourself, with real Inputs. Leave one out only when it is truly not needed, and then give the reason in no_inputs_reason / no_output_reason. A new template sent without them and without a reason gets them ADDED: an empty Inputs card after Title / Description and an Output card last (the value of the main card, the last runnable card, plus success: True); default_cards and tell_the_user say what was added or left out (tell the user). Updating an existing template never adds or removes them; missing_default_cards lists the ones it lacks. '
				+ 'The result reports exactly what happened: changes.settings_changed (template settings), changes.cards {added, changed, removed, unchanged} (each "Label (id, type)"), changes.inputs_added ({name, default?, used_by} of each Input added by the rule above) and changes.ignored (inputs that were NOT applied: keys a card type does not use, a Title card, a kept label, an invalid color, an unused input_defaults entry). '
				+ 'Example (add a Shell card to an existing template whose only card besides Title is Notes): {"module_id": "expense", "fields": [{"id": "notes", "label": "Notes", "type": "textarea"}, {"id": "list_files", "label": "List Files", "type": "shell", "config": {"shellScript": "ls -la", "shellTimeoutSec": 60, "outputVariableName": "files"}}]}.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.extensions,
			inputSchema: {
				type: 'object',
				properties: {
					module_id: {
						type: 'string',
						description: 'Unique kebab-case or snake-case identifier for the module (e.g. \'expense_reimbursement\', \'reimbursement_approval\', \'contract_review\'). \'freestyle\' (in any spelling, e.g. \'free-style\') is reserved and cannot be used as a module id or name.'
					},
					module_name: {
						type: 'string',
						description: 'Human-readable display name for the module (e.g. \'Expense Reimbursement\', \'Leave Request\', \'Purchase Order\').'
					},
					color: {
						type: 'string',
						description: 'Theme hex color code for this module badge (e.g. \'#10b981\' emerald/finance, \'#3b82f6\' blue/process, \'#8b5cf6\' purple/workflow, \'#f59e0b\' amber, \'#ef4444\' red). Defaults to \'#10b981\'.'
					},
					type_definition: {
						type: 'string',
						description: `Business purpose and semantic definition of this entity type extracted from user description. Explains what this entity is, why it is used, and its role in business operations. ${ITEM_LINES_RULE}`
					},
					type_prompt: {
						type: 'string',
						description: `AI system instruction / prompt specifically guiding AI agents on how to process, audit, validate, calculate, and route tickets of this module type. ${ITEM_LINES_RULE}`
					},
					storage_scope: {
						type: 'string',
						enum: ['global', 'workspace'],
						description: 'Storage scope: \'global\' applies across all workspaces, \'workspace\' stores within current workspace. Default: the saved value, \'global\' for a new template. Any other value is an error. Changing an existing template: without it the global template is changed when there is one; \'workspace\' (with workspace_id) changes that workspace\'s OWN copy when it has one (the copy its new tickets and Create Tickets use; anyagent_get_workflow ticket_templates shows storage: workspace for such a copy).'
					},
					fields: {
						type: 'array',
						description: 'The COMPLETE card list of the template (the Title card is added automatically). It REPLACES the saved list: an existing card that is not listed is removed. Omit it to keep all cards. Each card: {id, label, type} plus the settings of its type, in `config` or directly on the card; keys the type does not use are reported in changes.ignored.',
						items: {
							type: 'object',
							properties: {
								id: {
									type: 'string',
									description: 'Required. Card identifier (e.g. \'total_amount\'); characters other than letters, digits, _ and - become _. The id of an existing card modifies that card; a new id adds a card. A card without id, label or type is an error.'
								},
								label: {
									type: 'string',
									description: 'Display label for the field (e.g. \'Total Amount\', \'Expense Category\', \'Line Items\', \'Receipts\'). The label is the key of the field\'s value in every ticket: a field that already exists in the template (same id) keeps its saved label and Variable Name, whatever is sent here. Only new fields (new ids) take the label given; a label that could not be applied is listed in changes.ignored.'
								},
								type: {
									type: 'string',
									enum: aiFieldTypes(),
									description: 'Component type from Base Primitives catalog.'
								},
								tableColumns: {
									type: 'array',
									description: 'Column definitions if type is \'table\' (each with name, dataType such as TEXT/INTEGER/REAL/NUMERIC/BOOLEAN/DATE/DATETIME/JSON/BLOB, and optional primaryKey).',
									items: {
										type: 'object',
										properties: {
											id: { type: 'string' },
											name: { type: 'string', description: 'Column header / SQL column name' },
											dataType: { type: 'string', description: 'SQLite / SQL column data type (e.g. TEXT, INTEGER, REAL, NUMERIC, BOOLEAN, DATE, DATETIME, JSON, VARCHAR(255), BLOB)' },
											primaryKey: { type: 'boolean' }
										},
										required: ['name', 'dataType']
									}
								},
								tableDbPath: {
									type: 'string',
									description: 'Optional SQLite database file path (.db / .sqlite) if type is \'table\'. Never the address of a database server: the user connects the card to PostgreSQL, MySQL, MariaDB or Oracle in its connection settings. The table\'s tableAutoWriteDb ("Write changes to the database automatically", in config) defaults to false: a new Data Table card is saved unchecked, so every change asks the user before writing; set true only when the user asks for automatic writes.'
								},
								tableDbTableName: {
									type: 'string',
									description: 'Optional target table name (SQLite, or the connected server) if type is \'table\'.'
								},
								tableRows: {
									type: 'array',
									description: 'Optional starting rows if type is \'table\': one object per row, keyed by column name, e.g. [{"id": 1, "amount": 42}]. Omitted: an existing card keeps its rows, a new card starts empty.',
									items: { type: 'object' }
								},
								options: {
									type: 'array',
									items: { type: 'string' },
									description: 'Options array for \'select\' or \'multiselect\' fields.'
								},
								itemFields: {
									type: 'array',
									description: 'Sub-fields array if type is \'dynamic_list\' (nested sub-table / repeating items).'
								},
								componentRef: {
									type: 'string',
									description: 'Optional ID of a reusable class if referencing a composite component.'
								},
								unit: {
									type: 'string',
									description: 'Optional unit or currency/measurement symbol for numeric fields (e.g. \'$\', \'kg\', \'%\', \'hours\', \'pts\').'
								},
								precision: {
									type: 'number',
									description: 'Decimal places precision for numeric fields. Defaults to 2 (e.g. 0.00).'
								},
								min: { type: 'number', description: 'Minimum allowed value for numeric fields.' },
								max: { type: 'number', description: 'Maximum allowed value for numeric fields.' },
								step: { type: 'number', description: 'Stepping increment for numeric fields.' },
								buttons: {
									type: 'array',
									description: 'Array of action transition buttons if type is \'button_group\'.',
									items: {
										type: 'object',
										properties: {
											id: { type: 'string', description: 'Button identifier' },
											label: { type: 'string', description: 'Button display label' },
											color: { type: 'string', description: 'Hex color for button' },
											targetStatus: { type: 'string', description: 'Target status stage to transition ticket to upon click' }
										},
										required: ['id', 'label']
									}
								},
								parameters: {
									type: 'array',
									description: 'Input definitions if type is \'parameters\' (the Inputs component). Each input becomes a variable that later components can reference as {name}; callers fill them via CREATE_TICKETS / RUN_TICKETS params; a workflow\'s Create Tickets card also fills them from its own variables of the same names.',
									items: {
										type: 'object',
										properties: {
											name: { type: 'string', description: 'Variable name (letters, digits, underscore).' },
											label: { type: 'string', description: 'Optional display label. Default: name.' },
											defaultValue: { type: 'string', description: 'Optional default value; may reference another variable as {var}. Default: empty.' },
											options: { type: 'array', items: { type: 'string' }, description: 'Optional allowed values (renders a dropdown).' },
											description: { type: 'string', description: 'Optional help text.' }
										},
										required: ['name']
									}
								},
								config: {
									type: 'object',
									description: `Component settings, by type (all optional; omitted settings use the defaults): ${describeAiConfigProps()}. Card texts the user reads (defaultContent of text / textarea / prompt / tts, defaultUserPrompt, defaultUserPrompts): ${ITEM_LINES_RULE} Every type also accepts outputVariableName, disabled and required; runnable cards (git, shell, python, http_request, prompt, tts, browser, table, ssh, create_tickets, run_tickets, sub_workflow, check ...) also accept ignoreError (true: a REPORTED error result of the card - non-zero exit code, HTTP 4xx / 5xx, a failed Check - does not stop the run or count against the ticket; the card shows 'Failed (ignored)' and its Variable Name holds the error output; crashes, exceptions, programs that cannot start, invalid settings and timeouts still fail the run). To test an expected failure, set ignoreError: true on that card and add a 'check' card after it (checkValue: '{its_variable}', checkCriteria: {conditions: [{op: 'contains', value: '<expected error text>', ignoreCase: true}]}). How later cards use a card's output: ${CARD_OUTPUT_RULES} Secrets (${describeSecretProps()}) MUST be a credential reference like {{credential:Title/item}} (list the titles / items with anyagent_list_credentials; you can never read the values) or a variable reference like {API_TOKEN}, never the plain value. Browser credentials are [{key, value}] pairs referenced in defaultUrl as {key}. Inputs use 'parameters', Output uses 'outputSpecs', table columns use 'tableColumns'.`,
									additionalProperties: true
								},
								outputSpecs: {
									type: 'array',
									description: 'Output items if type is \'output\'. The Output component defines the RESULT of the ticket: a dictionary {label: value} returned by RUN_TICKETS(...).output and GET_OUTPUTS(ticket). Always include at least one item; a status flag such as {label: \'success\', sourceExpression: \'True\'} is recommended.',
									items: {
										type: 'object',
										properties: {
											label: { type: 'string', description: 'Key of this item in the result dictionary.' },
											sourceExpression: { type: 'string', description: 'Where the value comes from: a variable reference such as {summary} or summary, a literal (True / 42), or a template string with {var} placeholders. Omit it and set fieldKey to export another component\'s value instead.' },
											fieldKey: { type: 'string', description: 'Alternative to sourceExpression: id or label of another component in this module whose value is exported.' },
											varName: { type: 'string', description: 'Optional Python variable name for this item. Default: derived from label.' },
											defaultFormat: { type: 'string', enum: ['text', 'markdown', 'json', 'table'], description: 'Display format, used only with fieldKey. Default: table.' },
											enabled: { type: 'boolean', description: 'Default: true.' }
										},
										required: ['label']
									}
								}
							},
							required: ['id', 'label', 'type']
						}
					},
					statuses: {
						type: 'array',
						description: 'Custom operational lifecycle statuses for tickets of this module type. If omitted, defaults to the 7 default stages (Todo, In Progress, Done, Blocked, Error, Removed, Archived). Categories: Todo, In Progress, Done, Blocked, Error (a failure that needs attention: counts as failed for a parent, stays visible), Archived (finished and kept for the record: counts as done, stays visible), Removed (cancelled: hidden).',
						items: {
							type: 'object',
							properties: {
								id: { type: 'string', description: 'Unique status stage identifier' },
								label: { type: 'string', description: 'Status stage display name' },
								color: { type: 'string', description: 'Hex color code for status stage badge' },
								category: {
									type: 'string',
									enum: [...STATUS_CATEGORIES],
									description: 'Canonical lifecycle bucket to map this custom status into (any case). Any other value is an error and nothing is saved.'
								},
								description: { type: 'string', description: 'Optional description of what this stage represents' }
							},
							required: ['id', 'label', 'color', 'category']
						}
					},
					workspace_id: {
						type: 'string',
						description: `Optional workspace (used for storage_scope 'workspace' and to find an existing template). ${TEMPLATE_TOOL_WORKSPACE_RULE}`
					},
					auto_open: {
						type: 'boolean',
						description: 'Whether to automatically open the visual Schema Designer editor in Workbench upon creation. Defaults to true.'
					},
					input_defaults: {
						type: 'object',
						description: 'Optional default values, by variable name, for the Inputs this call adds automatically (variables your cards use that no Input or card defines), e.g. {"project_name": "Demo Shop"}. Without one, an added Input has no default. Entries for other names are reported in changes.ignored.',
						additionalProperties: { type: 'string' }
					},
					no_inputs_reason: {
						type: 'string',
						description: 'New templates only: the reason this template needs NO Inputs card (e.g. "A plain note: nothing is filled in when a ticket is created"). Without it a new template always gets an Inputs card (an empty one when you send none). Shown to the user in default_cards.'
					},
					no_output_reason: {
						type: 'string',
						description: 'New templates only: the reason this template needs NO Output card (e.g. "A checklist a person fills in; nothing reads its result"). Without it a new template always gets an Output card (the main card\'s value and success: True when you send none). Shown to the user in default_cards.'
					}
				},
				required: ['module_id']
			}
		};
	}

	async invoke(invocation: IToolInvocation, countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		try {
			// CI-283: a user_said the user did not type is taken out
			const params = provenUserSaid(invocation.parameters, userWordsOf(invocation.parameters)) as IGenerateCustomModuleParameters;
			if (!params || !params.module_id) {
				return toolError('Missing required parameter: \'module_id\' must be provided.');
			}

			const rawId = params.module_id.trim();
			const cleanId = rawId.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
			if (!cleanId) {
				return toolError(`Invalid module_id '${params.module_id}'. Must contain valid letters or numbers.`);
			}

			// CI-125: an unknown workspace_id is an error (nothing is written)
			const ws = await resolveTemplateToolWorkspace(this.workspacesExplorerService, params.workspace_id, 'Nothing was created or changed. ');
			if (!ws.ok) {
				return toolError(ws.error);
			}
			const workspaceUri = ws.uri;

			// CRITICAL: getCustomModules first so we can preserve existing module properties & fields when updating
			let existingModules = await this.customModulesService.getCustomModules(workspaceUri, { preferGlobal: true });
			let existingMod = existingModules.find(m => m.id.toLowerCase() === cleanId.toLowerCase());
			// CI-165: storage_scope 'workspace' on a template the workspace has its own copy of changes THAT copy (the one
			// its new tickets and Create Tickets use), based on the copy's own content, not on the global template
			let workspaceCopySource: ITemplateSource | undefined;
			if (params.storage_scope === 'workspace' && workspaceUri) {
				const own = (await this.customModulesService.getCustomModules(workspaceUri)).find(m => m.id.toLowerCase() === cleanId.toLowerCase());
				const source = own ? templateSourceOf(own) : undefined;
				if (own && source?.kind === 'workspace') {
					workspaceCopySource = source;
					existingModules = existingModules.map(m => m === existingMod ? own : m);
					existingMod = own;
				}
			}

			if (!existingMod && !params.module_name) {
				return toolError('Missing required parameter: \'module_name\' must be provided when creating a new module.');
			}

			// "freestyle" is reserved for Freestyle tickets (no template): never create or rename a template to it
			const reservedNameError = getTemplateNameClashError(
				{ id: cleanId, name: (params.module_name || existingMod?.name || cleanId).trim() },
				existingMod ? { id: existingMod.id, name: existingMod.name } : undefined
			);
			if (reservedNameError) {
				return toolError(reservedNameError);
			}

			// ANYAG-0371: an invalid storage_scope / fields value is an error (nothing saved), not a silent default
			if (params.storage_scope !== undefined && params.storage_scope !== 'global' && params.storage_scope !== 'workspace') {
				return toolError(`Invalid storage_scope '${String(params.storage_scope)}': use 'global' or 'workspace'. Nothing was saved.`);
			}
			if (params.fields !== undefined && params.fields !== null && !Array.isArray(params.fields)) {
				return toolError('\'fields\' must be an array of cards ([{id, label, type, ...}]). Nothing was saved.');
			}

			// Clean and validate fields if provided
			const rawFields = Array.isArray(params.fields) ? params.fields : [];
			let finalFields: ICustomField[];
			const nameNotes: string[] = [];
			// ANYAG-0371: every input that was not applied, reported in the result
			const ignored: string[] = [];
			// CI-176: AI Agent limits asked below the defaults without the user's words (raised to the defaults)
			const limitsAdjusted: (IAiLimitAdjustment & { card: string })[] = [];
			// CI-121: AI prose (type_definition, type_prompt, card texts) normalized to one list item per line
			const textNormalized: string[] = [];
			const fieldsKept = rawFields.length === 0 && !!existingMod && Array.isArray(existingMod.fields) && existingMod.fields.length > 0;

			if (fieldsKept) {
				// Preserve existing fields verbatim (including Python scripts, Prompt configs, SQLite tables, etc.)
				finalFields = JSON.parse(JSON.stringify(existingMod!.fields));
				if (Array.isArray(params.fields)) {
					ignored.push('fields: an empty list keeps every existing card (it never removes all cards).');
				}
			} else {
				let cleanedFields: ICustomField[] = [];

				for (let idx = 0; idx < rawFields.length; idx++) {
					const f = rawFields[idx];
					// ANYAG-0371: a card without id, label or type is an error (it used to be skipped silently)
					const missing = !f || typeof f !== 'object' ? ['id', 'label', 'type'] : (['id', 'label', 'type'] as const).filter(k => typeof f[k] !== 'string' || !String(f[k]).trim());
					if (missing.length > 0) {
						return toolError(`fields[${idx}]${f && typeof f === 'object' && (f.label || f.id) ? ` ('${f.label || f.id}')` : ''} is missing ${missing.map(k => `'${k}'`).join(', ')}: every card needs id, label and type (e.g. {"id": "amount", "label": "Amount", "type": "number"}). Nothing was saved.`);
					}
					const fieldType = normalizeFieldType(f.type.toLowerCase()) as CustomFieldType;
					if (!AI_FIELD_TYPES.has(fieldType)) {
						return toolError(`Field '${f.id}' has invalid type '${f.type}'. Allowed types: ${aiFieldTypes().join(', ')}`);
					}
					const where = `fields[${idx}] '${f.label.trim()}'`;
					// CI-209: the old context_cards / agentContextCards of an AI Agent card are taken out here (they become
					// {card title} references in its goal below)
					const sentContextCards = fieldType === 'ai_agent' ? takeOldContextCards(f as unknown as Record<string, unknown>) : undefined;
					if (f.id.trim().toLowerCase() === 'title' || f.label.trim().toLowerCase() === 'title') {
						ignored.push(`${where}: ignored; the Title card is always the first card and cannot be changed.`);
						continue;
					}
					const ignoredKeys = describeIgnoredFieldKeys(f, fieldType, where);
					if (ignoredKeys) {
						ignored.push(ignoredKeys);
					}
					if (f.config !== undefined && f.config !== null && (typeof f.config !== 'object' || Array.isArray(f.config))) {
						return toolError(`${where}: 'config' must be an object of settings, e.g. {"shellScript": "ls"}. Nothing was saved.`);
					}

					const fieldId = f.id.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
					// Same id first; else the same label (that component keeps its name, CI-82)
					const existingFieldMatch = existingMod?.fields?.find(ef => (ef.id || '').toLowerCase() === fieldId.toLowerCase())
						?? existingMod?.fields?.find(ef => !!ef.label && ef.label.toLowerCase() === f.label.trim().toLowerCase());

					const cleanField: ICustomField = {
						...(existingFieldMatch ? JSON.parse(JSON.stringify(existingFieldMatch)) : {}),
						id: existingFieldMatch?.id || fieldId,
						label: f.label.trim(),
						type: fieldType
					};

					if (fieldType === 'select' || fieldType === 'multiselect') {
						if (Array.isArray(f.options) && f.options.length > 0) {
							cleanField.options = f.options.map(opt => String(opt).trim()).filter(Boolean);
						} else if (!cleanField.options || cleanField.options.length === 0) {
							cleanField.options = ['Option 1', 'Option 2', 'Option 3'];
						}
					}

					if (fieldType === 'dynamic_list') {
						if (Array.isArray(f.itemFields) && f.itemFields.length > 0) {
							cleanField.itemFields = f.itemFields.map((sub: ICustomField, sIdx: number) => {
								const subType = normalizeFieldType(sub.type ? sub.type.toLowerCase() : 'text') as CustomFieldType;
								if (!AI_FIELD_TYPES.has(subType)) {
									ignored.push(`${where}.itemFields[${sIdx}]: type '${sub.type}' is not a component type; saved as 'text'.`);
								}
								const subClean: ICustomField = {
									id: (sub.id || `sub_${sIdx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_'),
									label: (sub.label || `Item ${sIdx + 1}`).trim(),
									type: AI_FIELD_TYPES.has(subType) ? subType : 'text'
								};
								if ((subType === 'select' || subType === 'multiselect') && Array.isArray(sub.options)) {
									subClean.options = sub.options.map((o: unknown) => String(o).trim()).filter(Boolean);
								}
								return subClean;
							});
						} else if (f.componentRef) {
							cleanField.componentRef = f.componentRef.trim();
						} else if (!cleanField.itemFields || cleanField.itemFields.length === 0) {
							cleanField.itemFields = [
								{ id: 'item_name', label: 'Item Name', type: 'text' },
								{ id: 'description', label: 'Description', type: 'textarea' }
							];
						}
					}

					if (fieldType === 'button_group') {
						if (Array.isArray(f.buttons) && f.buttons.length > 0) {
							cleanField.buttons = f.buttons.map((b: IActionButton, bIdx: number) => {
								const validColor = !!b.color && /^#[0-9a-fA-F]{3,8}$/.test(b.color.trim());
								if (b.color && !validColor) {
									ignored.push(`${where}.buttons[${bIdx}]: color '${b.color}' is not a hex color like #3b82f6; saved as #3b82f6.`);
								}
								return {
									id: (b.id || `btn_${bIdx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_'),
									label: (b.label || `Action ${bIdx + 1}`).trim(),
									color: validColor ? b.color!.trim() : '#3b82f6',
									targetStatus: b.targetStatus ? String(b.targetStatus).trim() : undefined
								};
							});
						} else if (!cleanField.buttons || cleanField.buttons.length === 0) {
							cleanField.buttons = [
								{ id: 'btn_approve', label: 'Approve', color: '#10b981', targetStatus: 'Done' },
								{ id: 'btn_reject', label: 'Reject', color: '#ef4444', targetStatus: 'Blocked' }
							];
						}
					}

					if (fieldType === 'number') {
						if (f.unit !== undefined) { cleanField.unit = f.unit ? String(f.unit).trim() : undefined; }
						if (typeof f.precision === 'number') { cleanField.precision = f.precision; }
						else if (cleanField.precision === undefined) { cleanField.precision = 2; }
						if (typeof f.min === 'number') { cleanField.min = f.min; }
						if (typeof f.max === 'number') { cleanField.max = f.max; }
						if (typeof f.step === 'number') { cleanField.step = f.step; }
					}

					if (fieldType === 'table') {
						// CI-150: the author's "In-Ticket JSON Only" (engine 'none') is a setting of the template: kept
						cleanField.tableDbEngine = cleanField.tableDbEngine || 'sqlite';
						if (f.tableDbPath !== undefined && safeDatabaseTarget(String(f.tableDbPath).trim()) !== cleanField.tableDbPath) {
							// CI-316: only the user connects a card to a database server (or changes that)
							if (isNetworkAddress(String(f.tableDbPath)) || isServerDatabase(cleanField.tableDbPath)) {
								return toolError(`${where}: 'tableDbPath' can only be a SQLite file here. A Data Table is connected to a database server (PostgreSQL, MySQL, MariaDB, Oracle) by the user, in the connection settings of the card. Leave tableDbPath out and tell the user. Nothing was saved.`);
							}
							cleanField.tableDbPath = String(f.tableDbPath).trim();
						} else if (!cleanField.tableDbPath) {
							cleanField.tableDbPath = '';
						}
						if (f.tableDbTableName !== undefined) {
							cleanField.tableDbTableName = String(f.tableDbTableName).trim();
						} else if (!cleanField.tableDbTableName && !isServerDatabase(cleanField.tableDbPath)) {
							cleanField.tableDbTableName = fieldId.toLowerCase().replace(/[^a-z0-9_]/g, '_');
						}
						if (Array.isArray(f.tableColumns) && f.tableColumns.length > 0) {
							cleanField.tableColumns = f.tableColumns.map((col: IGenerateTableColumnParameter, cIdx: number) => ({
								id: (col.id || `col_${cIdx + 1}`).trim(),
								name: String(col.name || `column_${cIdx + 1}`).trim(),
								dataType: isServerDatabase(cleanField.tableDbPath) ? String(col.dataType || 'TEXT').trim() : String(col.dataType || 'TEXT').toUpperCase().trim(),
								primaryKey: Boolean(col.primaryKey)
							}));
						} else if (!cleanField.tableColumns || cleanField.tableColumns.length === 0) {
							cleanField.tableColumns = [
								{ id: 'col_1', name: 'id', dataType: 'INTEGER', primaryKey: true },
								{ id: 'col_2', name: 'name', dataType: 'TEXT' },
								{ id: 'col_3', name: 'status', dataType: 'TEXT' },
								{ id: 'col_4', name: 'created_at', dataType: 'DATETIME' }
							];
						}
						if (f.tableRows !== undefined && f.tableRows !== null && (!Array.isArray(f.tableRows) || f.tableRows.some((r: unknown) => !r || typeof r !== 'object' || Array.isArray(r)))) {
							return toolError(`${where}: 'tableRows' must be an array of row objects keyed by column name, like [{"id": 1, "name": "A"}]. Nothing was saved.`);
						}
						if (Array.isArray(f.tableRows)) {
							cleanField.tableRows = f.tableRows as Array<Record<string, unknown>>;
						} else if (!cleanField.tableRows) {
							cleanField.tableRows = [];
						}
					}

					{
						// Settings may be given inside `config` or (as in the catalog examples) directly on the field
						const allowedKeys = getAiConfigProps(fieldType).map(prop => prop.name);
						const merged: Record<string, unknown> = {};
						for (const key of allowedKeys) {
							if (f[key] !== undefined) { merged[key] = f[key]; }
						}
						if (f.config && typeof f.config === 'object') {
							Object.assign(merged, f.config);
						}
						const configError = applyComponentConfig(cleanField, fieldType, merged);
						if (configError) {
							return toolError(configError);
						}
						// CI-154: a card's Ticket Type is stored as the template id (the form the card settings read)
						if (typeof merged.wfTicketType === 'string' && cleanField.wfTicketType) {
							cleanField.wfTicketType = canonicalTicketType(withBuiltInTicketTypes(existingModules), cleanField.wfTicketType);
						}
						normalizeCardProseSettings(cleanField, merged, `fields[${idx}]`, textNormalized);
						// CI-176: AI Agent limits below the defaults are raised to them unless user_said quotes the user
						if (fieldType === 'ai_agent') {
							const mcpTick = personTickByAi(cleanField, existingFieldMatch);
							if (mcpTick) {
								return toolError(`fields[${idx}]: ${mcpTick}`);
							}
							floorTemplateAgentLimits(cleanField, merged, f, existingFieldMatch, limitsAdjusted);
							// CI-197: an old useWorkspaceMemory becomes the Read memory tick; a list given here is saved as it is
							settleAiAgentMemoryTicks(cleanField as unknown as Record<string, unknown>, merged);
							// CI-209: an old "Cards the agent can read" list (sent now or saved before) is written into the goal
							// as {card title} references, which give the agent the same card values; the list is not kept
							const oldCards = sentContextCards ?? cleanField.agentContextCards ?? [];
							if (oldCards.length) {
								cleanField.agentGoal = goalWithCardReferences(cleanField.agentGoal ?? '', oldCards);
							}
							delete cleanField.agentContextCards;
							if (sentContextCards?.length) {
								ignored.push(`${where}: 'context_cards' is not a setting any more; the cards were written into agentGoal as ${sentContextCards.map(t => `{${t}}`).join(', ')} (the agent gets each card's current value from them). Write {card title} in the goal instead.`);
							}
						}
					}

					// CI-273: a new AI Prompt card has Standard, like one added in the designer
					if (fieldType === 'prompt' && cleanField.promptThinking === undefined && existingFieldMatch?.type !== 'prompt') {
						cleanField.promptThinking = 'medium';
					}

					// CI-123b: a new Data Table card is saved with "Write changes to the database automatically" unchecked (visible state)
					if (fieldType === 'table' && typeof cleanField.tableAutoWriteDb !== 'boolean' && (!existingFieldMatch || existingFieldMatch.type !== 'table')) {
						cleanField.tableAutoWriteDb = false;
					}

					if (fieldType === 'parameters' && Array.isArray(f.parameters)) {
						cleanField.parameters = f.parameters
							.filter((pd): pd is IGenerateParameterDefinitionParameter => !!(pd && String(pd.name || '').trim()))
							.map((pd: IGenerateParameterDefinitionParameter, pIdx: number) => ({
								id: `param_${pIdx + 1}`,
								name: String(pd.name).trim().replace(/[^a-zA-Z0-9_]/g, '_'),
								label: pd.label ? String(pd.label).trim() : undefined,
								defaultValue: pd.defaultValue !== undefined ? String(pd.defaultValue) : '',
								options: Array.isArray(pd.options) ? pd.options.map((o: unknown) => String(o)) : undefined,
								description: pd.description ? String(pd.description) : ''
							}));
					}

					if (fieldType === 'output' && Array.isArray(f.outputSpecs)) {
						cleanField.outputSpecs = f.outputSpecs
							.filter((os): os is IGenerateOutputSpecParameter => !!(os && String(os.label || '').trim()))
							.map((os: IGenerateOutputSpecParameter) => {
								const label = String(os.label).trim();
								const sourceExpression = os.sourceExpression !== undefined ? String(os.sourceExpression).trim() : '';
								const fieldKey = os.fieldKey ? String(os.fieldKey).trim() : '';
								const isCustom = !!sourceExpression || !fieldKey;
								return {
									fieldKey: fieldKey || label,
									label,
									enabled: os.enabled !== false,
									defaultFormat: typeof os.defaultFormat === 'string' && ['text', 'markdown', 'json', 'table'].includes(os.defaultFormat) ? os.defaultFormat : (isCustom ? 'text' : 'table'),
									isCustom,
									varName: os.varName ? String(os.varName).trim() : undefined,
									varNameManual: !!os.varName,
									sourceExpression: isCustom ? (sourceExpression || `{${label}}`) : undefined
								};
							});
					}

					const duplicate = cleanedFields.find(c => c.id.toLowerCase() === cleanField.id.toLowerCase());
					if (duplicate) {
						return toolError(`${where} has the same id '${cleanField.id}' as card '${duplicate.label}': each card needs its own id. Nothing was saved.`);
					}
					cleanedFields.push(cleanField);
				}

				// CI-82: the AI never renames an existing component (compared with the template saved on disk)
				if (existingMod && Array.isArray(existingMod.fields) && existingMod.fields.length > 0) {
					const kept = keepExistingComponentNames(existingMod.fields, cleanedFields);
					cleanedFields = kept.fields;
					nameNotes.push(...kept.notes);
				}

				// Enforce only Title as mandatory root field at index 0 (Description is optional)
				const titleField: ICustomField = {
					id: 'title',
					label: 'Title',
					type: 'text',
					required: true
				};
				finalFields = [
					titleField,
					...cleanedFields.filter(f =>
						f.id.toLowerCase() !== 'title' &&
						f.label.toLowerCase() !== 'title'
					)
				];
			}

			// CI-159: a template that can be run must run on its own: every {variable} a runnable card uses comes from the
			// template's Inputs or from one of its cards. Missing ones are added to the Inputs card (created when absent);
			// a reference to a part of an undefined value ({x.y}) is refused (an Input cannot be guessed for it)
			const undefinedCards = findUndefinedCardVariables(finalFields);
			const missingNames = inputCandidateNames(undefinedCards);
			const ambiguousCards = undefinedCards.filter(card => card.ambiguous.length > 0);
			// CI-165: a name another card sets only inside its code is never made an Input: that card must publish it
			const inCode = setInCodeSentences(undefinedCards);
			if (ambiguousCards.length > 0 || inCode.length > 0) {
				return toolError(`Nothing was saved. ${[...ambiguousCards.map(card => ambiguousVariablesSentence(card.fieldLabel, card.ambiguous)), ...inCode].join(' ')}${missingNames.length ? ` Also used but not defined: ${missingNames.map(n => `{${n}}`).join(', ')} (these would be added to the Inputs card).` : ''}`);
			}
			const inputDefaults = params.input_defaults && typeof params.input_defaults === 'object' && !Array.isArray(params.input_defaults) ? params.input_defaults : {};
			let inputsAdded: { name: string; default?: string; used_by: string[] }[] = [];
			if (missingNames.length > 0) {
				const usedBy = usedByMap(undefinedCards);
				const addition = addVariablesToInputs(finalFields, missingNames, { defaults: inputDefaults, usedBy });
				finalFields = addition.fields;
				inputsAdded = addition.added.map(p => ({ name: p.name, ...(p.defaultValue ? { default: p.defaultValue } : {}), used_by: usedBy.get(p.name) ?? [] }));
			}
			// CI-166: a NEW template gets an Inputs card and an Output card (like a function's parameters and return value)
			// unless the AI says why it needs none; an update never adds them, it reports the missing ones
			let defaultCards: IDefaultCardsResult | undefined;
			if (!existingMod) {
				defaultCards = addDefaultTemplateCards(finalFields, { noInputsReason: params.no_inputs_reason, noOutputReason: params.no_output_reason });
				finalFields = defaultCards.fields;
				ignored.push(...defaultCards.reasonsNotUsed);
			} else {
				for (const key of ['no_inputs_reason', 'no_output_reason'] as const) {
					if (typeof params[key] === 'string' && params[key]!.trim()) {
						ignored.push(`${key}: used only when a template is created; an update never adds or removes the Inputs / Output card.`);
					}
				}
			}
			const missingCards = existingMod ? missingDefaultCards(finalFields) : [];
			for (const key of Object.keys(inputDefaults)) {
				if (!inputsAdded.some(a => variableKey(a.name) === variableKey(key))) {
					ignored.push(`input_defaults.${key}: not used; it applies only to Inputs added automatically (set the default of an existing Input in its Inputs card's parameters).`);
				}
			}

			const colorValid = !!params.color && /^#[0-9a-fA-F]{3,8}$/.test(String(params.color).trim());
			const color = colorValid
				? params.color!.trim()
				: (existingMod?.color || '#10b981');
			if (params.color !== undefined && !colorValid) {
				ignored.push(`color '${String(params.color)}' is not a hex color like #10b981; kept ${color}.`);
			}

			let cleanedStatuses: IStatusDefinition[] | undefined;
			if (Array.isArray(params.statuses) && params.statuses.length > 0) {
				cleanedStatuses = [];
				for (let sIdx = 0; sIdx < params.statuses.length; sIdx++) {
					const st: Partial<IStatusDefinition> = params.statuses[sIdx] || {};
					// ANYAG-0371: an unknown category is an error (it used to become Todo silently); any case is accepted
					const cat = STATUS_CATEGORIES.find(c => c.toLowerCase() === String(st.category ?? '').trim().toLowerCase());
					if (!cat) {
						return toolError(`statuses[${sIdx}] '${st.label || st.id || ''}': category '${st.category ?? ''}' is not valid. Use one of: ${STATUS_CATEGORIES.join(', ')}. Nothing was saved.`);
					}
					const statusColorValid = !!st.color && /^#[0-9a-fA-F]{3,8}$/.test(String(st.color).trim());
					if (st.color && !statusColorValid) {
						ignored.push(`statuses[${sIdx}] '${st.label || st.id}': color '${st.color}' is not a hex color; saved as #818cf8.`);
					}
					cleanedStatuses.push({
						id: (st.id || `status_${sIdx + 1}`).trim().replace(/[^a-zA-Z0-9_-]/g, '_'),
						label: (st.label || st.id || `Status ${sIdx + 1}`).trim(),
						color: statusColorValid ? st.color!.trim() : '#818cf8',
						category: cat,
						description: st.description ? String(st.description).trim() : undefined
					});
				}
			} else if (existingMod && Array.isArray(existingMod.statuses) && existingMod.statuses.length > 0) {
				cleanedStatuses = JSON.parse(JSON.stringify(existingMod.statuses));
			} else {
				cleanedStatuses = DEFAULT_STATUS_DEFINITIONS.map(d => ({ ...d }));
			}

			const newModule: ICustomModule = {
				...(existingMod ? JSON.parse(JSON.stringify(existingMod)) : {}),
				id: cleanId,
				name: (params.module_name || existingMod?.name || cleanId).trim(),
				color: color,
				storageScope: params.storage_scope ? (params.storage_scope === 'workspace' ? 'workspace' : 'global') : (existingMod?.storageScope || 'global'),
				description: params.type_definition !== undefined ? normalizeItemLinesValue(String(params.type_definition).trim(), 'type_definition', textNormalized) : (existingMod?.description || ''),
				prompt: params.type_prompt !== undefined ? normalizeItemLinesValue(String(params.type_prompt).trim(), 'type_prompt', textNormalized) : (existingMod?.prompt || ''),
				updatedAt: Date.now(),
				fields: finalFields,
				statuses: cleanedStatuses
			};

			if (workspaceCopySource) {
				setTemplateSource(newModule, workspaceCopySource); // saved back to the workspace's own copy
			}

			const updatedModules: ICustomModule[] = [];
			let replaced = false;

			for (const mod of existingModules) {
				if (mod.id.toLowerCase() === cleanId.toLowerCase()) {
					updatedModules.push(newModule);
					replaced = true;
				} else {
					updatedModules.push(mod);
				}
			}
			if (!replaced) {
				updatedModules.push(newModule);
			}

			const prepareError = this.prepareTemplate ? await this.prepareTemplate(newModule, workspaceUri) : undefined;
			if (prepareError) {
				return toolError(prepareError);
			}

			await this.customModulesService.saveCustomModules(updatedModules, workspaceUri, { throwOnError: true });

			// Open Schema Designer editor if auto_open is explicitly true or when creating a new module (not needed if already open & updating)
			let designerOpened = false;
			if (params.auto_open !== false && !replaced) {
				try {
					await this.customModulesService.openSchemaDesigner({
						targetModuleId: cleanId,
						workspaceUri: workspaceUri
					});
					designerOpened = true;
				} catch (openErr) {
					console.warn('Failed to open Schema Designer automatically:', openErr);
				}
			}

			// UI-153: a card added (or given another type) with a component that is not installed installs it (the AI tells the user)
			const marketInstall = await ensureComponentsInstalled(newCardComponentTypes(existingMod?.fields ?? [], newModule.fields ?? []));
			const installedNote = installedComponentsSentence(marketInstall.installed);

			// ANYAG-0371: exactly what changed: template settings, cards added / changed / removed, inputs not applied
			const cards = diffTemplateCards(existingMod?.fields ?? [], newModule.fields ?? []);
			const modelCards = templateModelCards(newModule.id, existingMod?.fields, newModule.fields ?? []);
			// CI-273: what the thinking strength of these cards really uses
			const thinking = cardThinkingStates((newModule.fields ?? []).filter(f => modelCards?.cards.some(c => c.id === f.id)));
			const settingsChanged: string[] = [];
			if (existingMod) {
				const pairs: [string, unknown, unknown][] = [
					['module_name', existingMod.name, newModule.name],
					['color', existingMod.color, newModule.color],
					['storage_scope', existingMod.storageScope || 'global', newModule.storageScope],
					['type_definition', existingMod.description || '', newModule.description],
					['type_prompt', existingMod.prompt || '', newModule.prompt],
					['statuses', existingMod.statuses ?? DEFAULT_STATUS_DEFINITIONS, newModule.statuses]
				];
				for (const [name, before, after] of pairs) {
					if (JSON.stringify(before) !== JSON.stringify(after)) {
						settingsChanged.push(name);
					}
				}
			}
			const allIgnored = [...ignored, ...nameNotes];
			const changes = {
				settings_changed: settingsChanged,
				cards: fieldsKept && inputsAdded.length === 0
					? 'unchanged (fields not sent: every card kept as it was)'
					: { added: cards.added, changed: cards.changed, removed: cards.removed, unchanged: cards.unchanged },
				ignored: allIgnored,
				// CI-159: Inputs added because runnable cards use them and nothing else in the template defines them
				inputs_added: inputsAdded
			};
			const cardSummary = typeof changes.cards === 'string'
				? 'cards unchanged'
				: `cards: ${cards.added.length} added, ${cards.changed.length} changed, ${cards.removed.length} removed`;

			return toolResult({
				status: 'success',
				action: replaced ? 'updated' : 'created',
				changes,
				module: {
					id: newModule.id,
					name: newModule.name,
					color: newModule.color,
					storageScope: newModule.storageScope,
					type_definition: newModule.description,
					type_prompt: newModule.prompt,
					fields_count: newModule.fields?.length || 0,
					fields: newModule.fields
				},
				designer_opened: designerOpened,
				total_custom_modules: updatedModules.length,
				...(textNormalized.length > 0 ? { text_normalized: textNormalized } : {}),
				...(limitsAdjusted.length > 0 ? { limits_adjusted: limitsAdjusted } : {}),
				...(nameNotes.length > 0 ? { notes: nameNotes } : {}),
				// CI-166: the Inputs / Output cards a new template got or was left without (with the reason), or the ones an existing template lacks
				...(defaultCards ? {
					default_cards: {
						added: defaultCards.added,
						left_out: defaultCards.leftOut,
						has_inputs: newModule.fields?.some(f => f.type === 'parameters') ?? false,
						has_output: newModule.fields?.some(f => f.type === 'output') ?? false
					}
				} : {}),
				...(missingCards.length ? { missing_default_cards: missingCards } : {}),
				// CI-177: the AI cards this call added / changed / removed (Agent Central names them for the user)
				...(modelCards ? { model_cards: modelCards } : {}),
				...(thinking.length ? { thinking_strength: thinking } : {}),
				// UI-153: components installed from the Market because the new cards use them
				...(marketInstall.installed.length ? { installed: marketInstall.installed } : {}),
				...(marketInstall.error ? { install_error: marketInstall.error } : {}),
				...(defaultCards?.message || missingCards.length || installedNote ? { tell_the_user: [defaultCards?.message || (missingCards.length ? missingDefaultCardsSentence(missingCards) : ''), installedNote].filter(x => !!x).join(' ') } : {})
			}, `Custom Module '${newModule.name}' (${newModule.id}) successfully ${replaced ? 'updated' : 'created'} with ${newModule.fields?.length || 0} field(s) (${cardSummary}${settingsChanged.length > 0 ? `; settings changed: ${settingsChanged.join(', ')}` : ''}).${installedNote ? ` ${installedNote}` : ''}${inputsAdded.length > 0 ? ` Added to the Inputs card (the cards use them and nothing in the template defined them): ${inputsAdded.map(a => `{${a.name}}`).join(', ')}.` : ''}${defaultCards?.message ? ` ${defaultCards.message}` : ''}${missingCards.length ? ` ${missingDefaultCardsSentence(missingCards)}` : ''}${allIgnored.length > 0 ? ` Not applied: ${allIgnored.join(' ')}` : ''}`);
		} catch (err) {
			return toolError(`Failed to generate custom module: ${(err as Error).message || err}`);
		}
	}

	async prepareToolInvocation?(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return undefined;
	}
}

// -------------------------------------------------------------
// 3. anyagent_toggle_custom_module_status
// -------------------------------------------------------------
export class ToggleCustomModuleStatusTool implements IToolImpl {

	constructor(
		private readonly customModulesService: ICustomModulesService,
		private readonly workspacesExplorerService: IWorkspacesExplorerService
	) { }

	getToolData(): IToolData {
		return {
			id: ToggleCustomModuleStatusToolId,
			toolReferenceName: 'toggleCustomModuleStatus',
			displayName: localize('customModules.tool.toggle.displayName', "Disable/Enable Custom Module"),
			userDescription: localize('customModules.tool.toggle.userDescription', "Disable (deactivate) or re-enable a custom module"),
			modelDescription: 'Disable (deactivate) or re-enable a Custom Module in AnyAgent. When disabled, the module will be hidden from the new ticket type options. Existing tickets remain preserved. It changes the same copy that generateCustomModule changes: the global template when there is one, otherwise the workspace\'s own copy.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.circleSlash,
			inputSchema: {
				type: 'object',
				properties: {
					module_id: {
						type: 'string',
						description: 'The identifier of the custom module (e.g. \'expense_reimbursement\').'
					},
					action: {
						type: 'string',
						enum: ['disable', 'enable'],
						description: 'Action to perform: \'disable\' (deactivate) or \'enable\' (activate), case-insensitive. Any other value is an error and changes nothing.'
					},
					workspace_id: {
						type: 'string',
						description: `Optional workspace whose template is enabled / disabled. ${TEMPLATE_TOOL_WORKSPACE_RULE}`
					}
				},
				required: ['module_id', 'action']
			}
		};
	}

	async invoke(invocation: IToolInvocation, countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		try {
			const params = (invocation.parameters || {}) as { module_id: string; action: unknown; workspace_id?: string };
			if (!params.module_id || !params.action) {
				return toolError('Missing required parameters: \'module_id\' and \'action\' (\'disable\' | \'enable\') must be provided.');
			}
			// ANYAG-0353: only 'enable' or 'disable' (any case); anything else changes nothing
			const action = typeof params.action === 'string' ? params.action.trim().toLowerCase() : '';
			if (action !== 'enable' && action !== 'disable') {
				return toolError(`Invalid action '${String(params.action)}': use 'enable' or 'disable'. Nothing was changed.`);
			}

			const cleanId = params.module_id.trim().toLowerCase();
			// CI-125: an unknown workspace_id is an error
			const ws = await resolveTemplateToolWorkspace(this.workspacesExplorerService, params.workspace_id, 'Nothing was changed. ');
			if (!ws.ok) {
				return toolError(ws.error);
			}
			const workspaceUri = ws.uri;
			// CI-136: the same copy as generateCustomModule edits: the global template when there is one, else the
			// workspace's own copy
			const modules = await this.customModulesService.getCustomModules(workspaceUri, { preferGlobal: true });

			const targetMod = modules.find(m => m.id.toLowerCase() === cleanId);
			if (!targetMod) {
				return toolError(`Custom Module '${params.module_id}' was not found in workspace.`);
			}

			targetMod.isDeprecated = (action === 'disable');
			targetMod.updatedAt = Date.now();
			await this.customModulesService.saveCustomModules(modules, workspaceUri, { throwOnError: true });

			return toolResult({
				status: 'success',
				module_id: targetMod.id,
				module_name: targetMod.name,
				is_deprecated: targetMod.isDeprecated,
				message: `Module '${targetMod.name}' is now ${targetMod.isDeprecated ? 'Disabled' : 'Active'}.`
			}, `Custom Module '${targetMod.name}' successfully ${targetMod.isDeprecated ? 'disabled' : 'enabled'}.`);
		} catch (err) {
			return toolError(`Failed to toggle custom module status: ${(err as Error).message || err}`);
		}
	}

	async prepareToolInvocation?(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return undefined;
	}
}

// -------------------------------------------------------------
// 4. anyagent_delete_custom_module
// -------------------------------------------------------------
export class DeleteCustomModuleTool implements IToolImpl {

	constructor(
		private readonly customModulesService: ICustomModulesService,
		private readonly workspacesExplorerService: IWorkspacesExplorerService
	) { }

	getToolData(): IToolData {
		return {
			id: DeleteCustomModuleToolId,
			toolReferenceName: 'deleteCustomModule',
			displayName: localize('customModules.tool.delete.displayName', "Delete Custom Module"),
			userDescription: localize('customModules.tool.delete.userDescription', "Delete a custom module schema YAML file"),
			modelDescription: 'Permanently delete a Custom Module (ticket template) file from ONE scope. Without workspace_id it deletes only the global template: the file <module_id>.yaml or .yml (case-insensitive file name) in the global templates folder. With workspace_id it deletes only that workspace\'s own copy: <module_id>.yaml / .yml in that workspace\'s .agents/entity_type and .agents/entity_types folders. It never deletes the copies of other workspaces (each workspace\'s copy is the backup its tickets use) and never touches ticket folders or the template snapshots in them: existing tickets keep their data. Returns the deleted files, e.g. {"status": "success", "scope": "global", "deleted_module_id": "expense", "deleted_files": ["/Users/me/.anyagent/entity_type/expense.yaml"], "kept_copies": ["/Users/me/Demo-Workspace/.agents/entity_type/expense.yaml"], "message": "Custom module \'expense\' has been deleted from the global templates (1 file). Also exists in: /Users/me/Demo-Workspace/.agents/entity_type/expense.yaml (not deleted)."}. It is an error (nothing deleted) when no such file is in that scope (the error says where it looked and where other copies exist), or when workspace_id names no known workspace (the error lists the known workspaces). The templates of the built-in ticket types (built_in: true in listCustomModules: Job, Task, Project, Case, Issue, Note) cannot be deleted; edit or disable them instead.',
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.trash,
			inputSchema: {
				type: 'object',
				properties: {
					module_id: {
						type: 'string',
						description: 'The identifier of the custom module to delete (e.g. \'expense_reimbursement\').'
					},
					workspace_id: {
						type: 'string',
						description: 'Optional workspace code (DEMO), root ticket ID (DEMO-0000) or name (exact, any case; \'current\' = the current workspace). Omitted: only the global template is deleted. Given: only this workspace\'s own copy (.agents/entity_type and .agents/entity_types of this workspace) is deleted; the global template and other workspaces\' copies are kept. An unknown value is an error that lists the known workspaces (it never falls back to the current workspace).'
					}
				},
				required: ['module_id']
			}
		};
	}

	async invoke(invocation: IToolInvocation, countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		try {
			const params = (invocation.parameters || {}) as { module_id: string; workspace_id?: string };
			if (!params.module_id) {
				return toolError('Missing required parameter: \'module_id\' must be provided.');
			}

			const cleanId = params.module_id.trim();
			// CI-112: a built-in ticket type's template is never deleted
			if (isBuiltInTemplateId(cleanId)) {
				return toolError(`Refused: ${getBuiltInTemplateDeleteMessage(cleanId)}`);
			}
			// CI-124: no workspace_id = the global template only; a workspace_id = only that workspace's copy (an unknown one is an error)
			let workspaceUri: URI | undefined;
			let scopeLabel = 'the global templates';
			if (params.workspace_id !== undefined && params.workspace_id !== null && String(params.workspace_id).trim()) {
				const resolved = await resolveWorkspaceStrict(this.workspacesExplorerService, String(params.workspace_id));
				if (!resolved.ok) {
					return toolError(resolved.error);
				}
				workspaceUri = resolved.uri;
				scopeLabel = `workspace '${resolved.label}'`;
			}

			const deleted = await this.customModulesService.deleteCustomModule(cleanId, workspaceUri);
			const deletedKeys = new Set(deleted.map(u => u.toString()));
			const kept = (await this.customModulesService.findCustomModuleFiles(cleanId)).filter(u => !deletedKeys.has(u.toString())).map(u => u.fsPath);
			const keptNote = kept.length ? ` Also exists in: ${kept.join(', ')} (not deleted).` : '';
			// ANYAG-0354: a template that does not exist is an error, not a success
			if (!deleted || deleted.length === 0) {
				const lookedIn = this.customModulesService.templateDeleteDirs(workspaceUri).map(u => u.fsPath).join(', ');
				return toolError(`Custom module '${cleanId}' was not found in ${scopeLabel}: no template file named '${cleanId}.yaml' exists in ${lookedIn}. Nothing was deleted.${keptNote} Use listCustomModules to see the existing templates.`);
			}

			return toolResult({
				status: 'success',
				scope: workspaceUri ? 'workspace' : 'global',
				deleted_module_id: cleanId,
				deleted_files: deleted.map(u => u.fsPath),
				kept_copies: kept,
				message: `Custom module '${cleanId}' has been deleted from ${scopeLabel} (${deleted.length} file${deleted.length === 1 ? '' : 's'}).${keptNote}`
			}, `Custom Module '${cleanId}' was successfully deleted.`);
		} catch (err) {
			return toolError(`Failed to delete custom module: ${(err as Error).message || err}`);
		}
	}

	async prepareToolInvocation?(context: IToolInvocationPreparationContext, token: CancellationToken): Promise<IPreparedToolInvocation | undefined> {
		return undefined;
	}
}

