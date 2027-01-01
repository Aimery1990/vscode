/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { COPY_VALUE_WORDS } from '../../../aiAgent/common/copyValue.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { EDIT_COMPONENTS_TOOL } from '../../../aiAgent/common/componentTools.js';
import { applyComponentEdits, findCardOf, IComponentEditOp, IComponentEditResult, isComponentEditError, parseComponentEditOps } from '../../../customModules/common/componentEdits.js';
import { ICustomField } from '../../../entityPersistence/common/entityPersistence.js';
import { cardThinkingStates } from '../../../aiAgent/common/cardThinking.js';
import { parseThinkingStrength } from '../../../aiAgent/common/thinkingLevels.js';
import { AI_AGENT_SETTING_NAMES, aiAgentSettingsFromAi } from '../../../aiAgent/common/aiAgentCardSettings.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_NO_LIMIT, aiAgentTicks, cardAiAgentConfig, floorAiSetAgentLimits, goalWithCardReferences, IAiAgentConfig, IAiLimitAdjustment, migrateAiAgentContextCards, parseAiAgentTicketValue, pickAiAgentConfig, shownAiAgentConfig, ticketContextCardsMarker } from '../../../aiAgent/common/aiAgentConfig.js';
import { URI } from '../../../../../base/common/uri.js';
import { grantAiAgentPermissions, IAiAgentGrantResult, personTickByAi } from '../../../aiAgent/common/aiAgentNeeds.js';
import { AiAgentPermissionId, DEFAULT_AI_AGENT_PERMISSIONS } from '../../../aiAgent/common/aiAgentToolGroups.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { applyFieldPatch, winningValueCopies } from '../../../customModules/common/freestyleCardSettings.js';
import { createDefaultFreestyleSchema, isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { TicketDataEngine } from './ticketDataEngine.js';
import { canAskUser, takeToolApproval, ToolApprovalAnswer, toolApprovalNeededResult } from '../../../aiAgent/common/toolApproval.js';
import { provenUserSaid, userWordsOf } from '../../../aiAgent/common/userSaid.js';

/*
 * CI-31 (ANYAG-0882): anyagent_edit_components: add, change or remove ONE card (component) of a template or of a
 * Freestyle ticket without sending the whole card list. A template goes through anyagent_generate_custom_module (the same
 * checks, the self-contained Inputs rule, the change report); a Freestyle ticket's own structure (freestyle_schema.json)
 * is written here. A ticket of a template has its template's cards: the error says to change the template.
 */

const TEMPLATE_TOOL = 'anyagent_generate_custom_module';

function result(data: Record<string, unknown>, message: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: true, ...data }, undefined, 2) }], toolResultMessage: message };
}

function failure(error: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

/** CI-203: whether the host can ask the user, and the user's answer this call carries. */
interface IApproval {
	readonly canAsk: boolean;
	readonly answer?: ToolApprovalAnswer;
}

function configRecord(c: object): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	Object.assign(out, c);
	return out;
}

function errText(err: unknown): string {
	const m = (err as { message?: unknown } | undefined)?.message;
	return m ? String(m) : String(err);
}

export class EditComponentsTool implements IToolImpl {

	constructor(
		private readonly engine: TicketDataEngine,
		private readonly fileService: IFileService,
		private readonly customModulesService: ICustomModulesService,
		private readonly toolsService: ILanguageModelToolsService,
		/** The provider (and credential) of a model named without one: a key that lists the model, else the Default Model's. */
		private readonly providerOf?: (model: string, provider?: string) => Promise<{ providerId: string; credentialId?: string } | undefined>
	) { }

	getToolData(): IToolData {
		return {
			id: EDIT_COMPONENTS_TOOL,
			displayName: 'Edit Components',
			userDescription: 'Add, change or remove cards of a template or a Freestyle ticket',
			modelDescription: 'Add, change or remove cards (components) of ONE template (template_id) or ONE Freestyle ticket (ticket_id), without sending the whole card list; all operations or none. NOT for the cards of a workflow node: those are changed with anyagent_edit_workflow (its cards are {type, title, settings}). '
				+ 'operations: [{"action": "add", "type": "ai_agent", "title": "Reader Agent", "after": "<id or title of a card>", "settings": {...}}, {"action": "update", "card": "<id or title>", "settings": {...}}, {"action": "remove", "card": "<id or title>"}]. '
				+ 'settings are the component\'s settings (anyagent_get_component_spec); an update changes only the settings it sends; a new card goes after / before a named card, at index (after Title), or last; the Title card cannot be changed; to give a card another title, add a new card and remove the old one. '
				+ `An AI Agent card takes: ${AI_AGENT_SETTING_NAMES}. When the user's message names the permissions or limits, ALWAYS pass "user_said" with that sentence copied exactly: AnyAgent looks it up in what the user typed. A high-risk permission it allows by its name is set at once, any other is asked for in the chat (Allow / Don't allow) before saving; a limit it does not name is left out. `
				+ `${COPY_VALUE_WORDS} `
				+ 'A template is saved through anyagent_generate_custom_module (same checks; a {variable} its cards use but no card defines is added to its Inputs card) and changes every new ticket of it. On a ticket made from a template only the settings of its AI Agent cards can be changed here (its other cards are the template\'s: the error names the template). '
				+ 'When the user means "this card" / "the selected card", use the card_field_id of the Focus context as card.',
			source: ToolDataSource.Internal,
			icon: Codicon.symbolClass,
			inputSchema: {
				type: 'object',
				properties: {
					template_id: { type: 'string', description: 'The template (module id) whose cards change. Give this or ticket_id.' },
					ticket_id: { type: 'string', description: 'A Freestyle ticket (ID or Ticket Path) whose own cards change. Give this or template_id.' },
					workspace_id: { type: 'string', description: 'Optional: the workspace (code, name or root ticket ID); default: from the ticket ID, else the current workspace.' },
					user_said: { type: 'string', description: 'Required when the user\'s message names the AI Agent permissions (tools) or limits: quote those words of the user exactly (e.g. "Tools: read files, write files, run commands; no limits"). Applies to every operation of this call.' },
					storage_scope: { type: 'string', enum: ['global', 'workspace'], description: 'Template only, optional: \'workspace\' changes the workspace\'s own copy of the template (as in anyagent_generate_custom_module).' },
					operations: {
						type: 'array',
						description: 'The changes, applied in order: {action: add | update | remove, card (update / remove: id or title), type + title (add), settings, variable_name, after / before / index (add), user_said}. A long text value (an AI Agent goal or rules from a document): {"copy": {"file": "<path>", "from_heading": "## Goal"}}, never retyped.',
						items: { type: 'object' }
					}
				},
				required: ['operations']
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		// CI-283: a user_said the user did not type is taken out
		const p = provenUserSaid((invocation.parameters || {}) as Record<string, unknown>, userWordsOf(invocation.parameters));
		const templateId = typeof p.template_id === 'string' ? p.template_id.trim() : '';
		const ticketId = typeof p.ticket_id === 'string' ? p.ticket_id.trim() : '';
		if (!!templateId === !!ticketId) {
			return failure('Give exactly one of template_id (a template) or ticket_id (a Freestyle ticket). Nothing was changed.');
		}
		const parsed = parseComponentEditOps(p.operations);
		if (isComponentEditError(parsed)) {
			return failure(`${parsed.error} Nothing was changed.`);
		}
		// user_said given once for the whole call applies to every operation that has none of its own
		const callSaid = typeof p.user_said === 'string' && p.user_said.trim() ? p.user_said : undefined;
		const ops = callSaid ? parsed.map(o => o.user_said ? o : { ...o, user_said: callSaid }) : parsed;
		const workspaceId = typeof p.workspace_id === 'string' ? p.workspace_id : undefined;
		try {
			// CI-203: high-risk AI Agent permissions or lower limits without the user's words are asked for in the chat (the
			// host shows Allow these permissions / Don't allow and runs this same call again with the answer)
			const approval: IApproval = { canAsk: canAskUser(p), answer: takeToolApproval(p, 'card_permissions') };
			return templateId ? await this.editTemplate(templateId, workspaceId, p.storage_scope, ops, token, approval) : await this.editTicket(ticketId, workspaceId, ops, approval);
		} catch (err) {
			return failure(`${errText(err)} Nothing was changed.`);
		}
	}

	/**
	 * The AI Agent settings of the operations in stored names (plain names are mapped; unknown ones are an error), on
	 * the ops of AI Agent cards (an added one by its type, a changed one by the card it names, also one added before).
	 */
	private async mapAgentOps(fields: readonly ICustomField[], ops: readonly IComponentEditOp[], goalOf: (card: ICustomField) => Promise<string>, notes: string[]): Promise<IComponentEditOp[] | { error: string }> {
		const added: { title: string; type: string }[] = [];
		const out: IComponentEditOp[] = [];
		for (const [i, op] of ops.entries()) {
			let type = op.action === 'add' ? op.type : undefined;
			if (op.action === 'update' && op.card) {
				const hit = findCardOf(fields, op.card);
				type = typeof hit === 'string' ? added.find(a => a.title.toLowerCase() === op.card!.trim().toLowerCase())?.type : hit.type;
			}
			if (op.action === 'add') {
				added.push({ title: op.title?.trim() || '', type: op.type ?? '' });
			}
			if (type === 'prompt') {
				// CI-273: quick / standard / deep are stored as low / medium / high; a new card has Standard
				const { thinking, thinking_strength, ...settings } = op.settings ?? {};
				const given = settings.promptThinking ?? thinking ?? thinking_strength;
				const strength = parseThinkingStrength(given) ?? given ?? (op.action === 'add' ? 'medium' : undefined);
				out.push(strength === undefined ? op : { ...op, settings: { ...settings, promptThinking: strength } });
				continue;
			}
			if (type !== 'ai_agent' || !op.settings) {
				out.push(op);
				continue;
			}
			const m = aiAgentSettingsFromAi(op.settings);
			if (isComponentEditError(m)) {
				return { error: `operation ${i + 1} (${op.action}): ${m.error}.` };
			}
			// CI-209: the old context_cards is not a setting any more: the cards become {card title} references in the goal
			const cards = m.settings.agentContextCards as string[] | undefined;
			delete m.settings.agentContextCards;
			if (cards?.length) {
				const hit = op.action === 'update' && op.card ? findCardOf(fields, op.card) : undefined;
				const base = typeof m.settings.agentGoal === 'string' ? m.settings.agentGoal : hit && typeof hit !== 'string' ? await goalOf(hit) : '';
				m.settings.agentGoal = goalWithCardReferences(base, cards);
				notes.push(`operation ${i + 1}: 'context_cards' is not a setting any more; the cards were written into the goal as ${cards.map(t => `{${t}}`).join(', ')} (the agent gets each card's current value from them, secrets hidden). Next time write {card title} in the goal.`);
			}
			out.push({ ...op, settings: m.settings });
		}
		return out;
	}

	/** A model named without its provider gets the provider (and key) that has it, so the card shows and uses it. */
	private async withProvider(ops: readonly IComponentEditOp[]): Promise<IComponentEditOp[]> {
		const out: IComponentEditOp[] = [];
		for (const op of ops) {
			const s = op.settings as Record<string, unknown> | undefined;
			if (s && typeof s.targetModel === 'string' && s.targetModel && s.targetCredentialId === undefined && this.providerOf) {
				// also a provider the AI guessed that has no key here ("openai" for a qwen model)
				const p = await this.providerOf(s.targetModel, typeof s.targetProvider === 'string' ? s.targetProvider : undefined).catch(() => undefined);
				out.push(p ? { ...op, settings: { ...s, targetProvider: p.providerId, ...(p.credentialId ? { targetCredentialId: p.credentialId } : {}) } } : op);
			} else {
				out.push(op);
			}
		}
		return out;
	}

	/**
	 * The rules for what an AI may set on an AI Agent card (the same as anyagent_edit_workflow): high-risk permissions
	 * only with the user's words or the user's Allow in the permission request (CI-203), else not ticked; limits the
	 * same, else left out. `settings` is changed in place.
	 */
	private agentRules(settings: Record<string, unknown>, before: { config: Record<string, unknown>; ticks: readonly AiAgentPermissionId[] }, userSaid: string | undefined, card: string, approved: boolean): { grant?: IAiAgentGrantResult; limits: IAiLimitAdjustment[] } {
		let grant: IAiAgentGrantResult | undefined;
		if (settings.agentTools !== undefined) {
			const mcpTick = personTickByAi(settings, { agentTools: before.ticks });
			if (mcpTick) {
				throw new Error(`Card '${card}': ${mcpTick}`);
			}
			const probe: Record<string, unknown> = { ...before.config, ...settings };
			grant = grantAiAgentPermissions(probe, { inWorkflowNode: false, before: before.ticks, userSaid, approvedByUser: approved, by: 'AI (anyagent_edit_components)' });
			settings.agentTools = probe.agentTools;
			if (probe.agentToolsGrantedBy !== undefined) {
				settings.agentToolsGrantedBy = probe.agentToolsGrantedBy;
			}
			grant = { ...grant, notGranted: grant.notGranted.map(g => ({ ...g, card })) };
		}
		// CI-283: a limit the user did not ask for is left out without a question, so the user's click never covers one
		const limits = floorAiSetAgentLimits(settings, Object.keys(settings), { userSaid, before: before.config, howToKeep: 'give user_said on the operation, quoting the user' }).adjusted;
		return { grant, limits };
	}

	/**
	 * CI-203: the permission request (nothing is saved yet) when this call would leave out high-risk permissions or limits
	 * the user has not allowed in their own words, and the host can ask; undefined: go on. AI-18: a number of seconds is
	 * left out without a question: nobody wants to be asked about a limit he did not think of (the result says it).
	 */
	private askFirst(approval: IApproval, grants: readonly IAiAgentGrantResult[], leftOut: readonly IAiLimitAdjustment[], where: string): IToolResult | undefined {
		const limits = leftOut.filter(l => l.field !== 'agentTimeLimitSec' || l.asked === AI_AGENT_NO_LIMIT);
		const notGranted = grants.flatMap(g => g.notGranted);
		if (!approval.canAsk || approval.answer !== undefined || !notGranted.length) {
			return undefined;
		}
		const cards = [...new Set(notGranted.map(g => (g as { card?: string }).card).filter(Boolean))];
		const items = [
			...notGranted.map(g => `"${g.label}"${(g as { card?: string }).card ? ` on card '${(g as { card?: string }).card}'` : ''}`),
			...limits.map(l => `${l.field} ${l.asked === 0 ? 'No limit' : l.asked}`)
		];
		const need = {
			kind: 'card_permissions' as const,
			action: `Let AI Agent card${cards.length > 1 ? 's' : ''} ${cards.map(c => `'${c}'`).join(', ') || ''} of ${where} ${[...notGranted.map(g => (g.label || g.permission).toLowerCase()), ...limits.map(l => `${l.field} ${l.asked === 0 ? 'no limit' : l.asked}`)].join(', ')}`.replace(/\s+/g, ' ').trim(),
			why: `These settings are high-risk, so the AI may set them only with your OK: ${items.join('; ')}.`,
			needs: `your OK for ${items.join(', ')}`,
			allowLabel: 'Allow these permissions'
		};
		const body = toolApprovalNeededResult(need, { permissions_needed: notGranted, ...(limits.length ? { limits_needed: limits } : {}) });
		return { content: [{ kind: 'text', value: JSON.stringify(body, undefined, 2) }], toolResultError: String(body.error), toolResultMessage: `Error: ${String(body.error)}` };
	}

	private async editTicket(ticketId: string, workspaceId: string | undefined, rawOps: readonly IComponentEditOp[], approval: IApproval = { canAsk: false }): Promise<IToolResult> {
		const wsUri = await this.engine.findWorkspaceUri(workspaceId, ticketId);
		if (!wsUri) {
			return failure(`Workspace '${workspaceId ?? ''}' not found. Nothing was changed.`);
		}
		const paths = await this.engine.resolveTicketPaths(wsUri, ticketId);
		if (!paths) {
			return failure(`Ticket '${ticketId}' not found. Nothing was changed.`);
		}
		const freestyle = isFreestyleTicketType(paths.ticketType);
		let schema = freestyle ? await readFreestyleSchema(this.fileService, paths.folderUri) ?? createDefaultFreestyleSchema() : undefined;
		if (!freestyle) {
			// a ticket of a template: only the settings of its AI Agent cards (they are the ticket's own values)
			const mod = (await this.customModulesService.getCustomModules(wsUri)).find(m => (m.id || '').toLowerCase() === paths.ticketType.toLowerCase());
			const onlyAgentSettings = !!mod && rawOps.every(op => op.action === 'update' && !!op.card && (h => typeof h !== 'string' && h.type === 'ai_agent')(findCardOf(mod.fields || [], op.card)));
			if (!onlyAgentSettings) {
				return failure(`Ticket ${paths.ticketId} is made from the template '${paths.ticketType}', so its cards are the template's: change them with template_id '${paths.ticketType}' (this changes every new ticket of that template). Only the settings of its AI Agent cards can be changed on the ticket itself. Nothing was changed.`);
			}
			schema = mod;
		}
		let fieldsBefore = schema!.fields || [];
		const values: { label: string; value: Record<string, unknown> }[] = [];
		const movedSchedules: { id: string; value: Record<string, unknown> }[] = [];
		if (freestyle && fieldsBefore.some(f => f.type === 'schedule')) {
			// CI-330: settings a Schedule card's value still has are what really runs: they go into the structure with this change
			const data = await this.engine.readStoredCardValues(paths.ticketMdUri);
			fieldsBefore = fieldsBefore.map(f => {
				const key = [f.label, f.id].find(k => !!k && data[k] !== undefined);
				const copies = key ? winningValueCopies(f.type, data[key]) : undefined;
				if (!copies) {
					return f;
				}
				movedSchedules.push({ id: f.id, value: copies.value });
				const moved = { ...f };
				applyFieldPatch(moved, copies.structurePatch);
				return moved;
			});
		}
		const notes: string[] = [];
		const mapped = await this.mapAgentOps(fieldsBefore, rawOps, async card => {
			let value: Record<string, unknown> = {};
			try { value = parseAiAgentTicketValue(await this.engine.getTicketData(paths.workspaceId, paths.ticketId, `/Custom/${card.label}`)) ?? {}; } catch { value = {}; }
			return cardAiAgentConfig(pickAiAgentConfig(card), pickAiAgentConfig(value), freestyle).agentGoal ?? '';
		}, notes);
		if (isComponentEditError(mapped)) {
			return failure(`${mapped.error} Nothing was changed.`);
		}
		const r = applyComponentEdits(fieldsBefore, await this.withProvider(mapped));
		if (isComponentEditError(r)) {
			return failure(`${r.error} Nothing was changed.`);
		}
		// CI-206: a Freestyle ticket keeps an AI Agent card's settings in its structure (freestyle_schema.json), like a card set
		// up by hand, so the ticket page's settings panel and the run read the same thing; config keys in the card's ticket
		// value would win over them, so they are taken out of the value (its run record stays). A ticket of a template: the
		// settings are the ticket's own values (the template's card is the template's).
		for (const m of movedSchedules) {
			const now = r.fields.find(x => x.id === m.id);
			if (now) {
				values.push({ label: now.label, value: m.value });
			}
		}
		const grants: IAiAgentGrantResult[] = [];
		const limits: IAiLimitAdjustment[] = [];
		const keys = new Set<string>(AI_AGENT_CONFIG_KEYS);
		const fields = r.fields.map(f => ({ ...f }));
		const agentLabels: string[] = [];
		for (const f of fields) {
			const sent = r.updates.get(f.id);
			if (f.type !== 'ai_agent' || !sent) {
				continue;
			}
			const agentSettings: Record<string, unknown> = {};
			for (const k of Object.keys(sent)) {
				if (keys.has(k)) {
					agentSettings[k] = sent[k];
				}
			}
			if (!Object.keys(agentSettings).length) {
				continue;
			}
			agentLabels.push(f.label);
			let stored: Record<string, unknown> = {};
			if (!r.addedIds.has(f.id)) {
				try { stored = parseAiAgentTicketValue(await this.engine.getTicketData(paths.workspaceId, paths.ticketId, `/Custom/${f.label}`)) ?? {}; } catch { stored = {}; }
			}
			const original = fieldsBefore.find(x => x.id === f.id) as unknown as Record<string, unknown> | undefined;
			// CI-209: an old "Cards the agent can read" list is {card title} references in the goal (as the panel shows it)
			const migrated = migrateAiAgentContextCards(original ? pickAiAgentConfig(original) : {}, pickAiAgentConfig(stored));
			// CI-236: a Freestyle card's settings are its structure's (a copy left in the value never wins over them)
			const beforeConfig: Record<string, unknown> = freestyle ? { ...cardAiAgentConfig(original ? pickAiAgentConfig(original) : {}, pickAiAgentConfig(stored), true) } : { ...migrated.template, ...migrated.ticket };
			// a goal the AI sends now keeps the old list's references too (they are dropped as a list below)
			const oldCards = pickAiAgentConfig(stored).agentContextCards ?? (original ? pickAiAgentConfig(original).agentContextCards : undefined) ?? [];
			if (typeof agentSettings.agentGoal === 'string' && agentSettings.agentGoal.trim() && oldCards.length) {
				agentSettings.agentGoal = goalWithCardReferences(agentSettings.agentGoal, oldCards);
			}
			const beforeTicks = r.addedIds.has(f.id) ? [...DEFAULT_AI_AGENT_PERMISSIONS] : freestyle ? aiAgentTicks(beforeConfig as IAiAgentConfig, {}) : aiAgentTicks(pickAiAgentConfig(original ?? {}), pickAiAgentConfig(stored));
			const userSaid = rawOps.find(o => o.user_said && ((o.card && typeof findCardOf(r.fields, o.card) !== 'string' && (findCardOf(r.fields, o.card) as ICustomField).id === f.id) || (o.action === 'add' && (o.title?.trim() || '') === f.label)))?.user_said;
			const rules = this.agentRules(agentSettings, { config: beforeConfig, ticks: beforeTicks }, userSaid, f.label, approval.answer === 'allow');
			if (rules.grant) { grants.push(rules.grant); }
			limits.push(...rules.limits);
			if (freestyle) {
				// the effective settings before (structure + value) with this change on top, all in the structure
				const field = f as unknown as Record<string, unknown>;
				for (const [k, v] of Object.entries({ ...beforeConfig, ...agentSettings })) {
					if (v === undefined || v === null || v === '') {
						delete field[k];
					} else {
						field[k] = v;
					}
				}
				delete field.agentContextCards;
				const leftovers = Object.keys(stored).filter(k => keys.has(k) || k === 'agentToolsGrantedBy' || k === 'limitsSetBy' || k === 'agentToolsVersion' || k === 'agentContextCards');
				if (leftovers.length) {
					values.push({ label: f.label, value: Object.fromEntries(Object.entries(stored).filter(([k]) => !leftovers.includes(k))) });
				}
			} else {
				// CI-209: the old card list goes into the ticket's goal (when it has one of its own) and is dropped
				const value: Record<string, unknown> = { ...stored, ...(migrated.ticket.agentGoal !== undefined ? { agentGoal: migrated.ticket.agentGoal } : {}), ...agentSettings };
				delete value.agentContextCards;
				const marker = ticketContextCardsMarker(original ? pickAiAgentConfig(original) : {}, value.agentGoal);
				if (marker) {
					value.agentContextCards = marker;
				}
				values.push({ label: f.label, value });
			}
		}
		const asked = this.askFirst(approval, grants, [], `ticket ${paths.ticketId}`);
		if (asked) {
			return asked;
		}
		if (freestyle) {
			await writeFreestyleSchema(this.fileService, paths.folderUri, { ...schema!, fields });
		}
		for (const v of values) {
			await this.engine.updateTicket({
				workspace_id: paths.workspaceId, ticket_id: paths.ticketId, updates: { [`/Custom/${v.label}`]: v.value },
				worklog_record: freestyle
					? (r.fields.find(f => f.label === v.label)?.type === 'schedule'
						? { user_request: 'Change cards', update_summary: `Settings of the card "${v.label}" moved to the card itself`, update_details: 'Its schedule stays the same', update_conclusion: 'Schedule settings saved on the card' }
						: { user_request: 'Set up an AI Agent card', update_summary: `Settings of the card "${v.label}" moved to the card itself`, update_details: 'Settings stored in the ticket value were taken out (the card keeps them)', update_conclusion: 'AI Agent card settings saved on the card' })
					: { user_request: 'Set up an AI Agent card', update_summary: `Settings of the card "${v.label}" set by anyagent_edit_components`, update_details: Object.keys(v.value).filter(k => keys.has(k)).map(k => `${k} set`).join('\n'), update_conclusion: 'AI Agent card settings saved' }
			}, { normalizeAiText: false, updateBy: 'AI Agent', settingsAreInStructure: freestyle });
		}
		// CI-206: the report is read back from where the settings panel reads them (the card, then the ticket value)
		const after = agentLabels.length ? await this.cardSettings(paths, agentLabels, freestyle ? undefined : schema!.fields || []) : undefined;
		// CI-273: what the thinking strength of the changed cards really uses
		const thinking = cardThinkingStates(fields.filter(f => r.updates.has(f.id) || r.addedIds.has(f.id)).map(f => ({ ...f, ...(after?.[f.label] as object | undefined) })));
		// an AI Agent card added here without a goal does nothing when run: say so, so the AI sets it now
		const noGoal = fields.filter(f => f.type === 'ai_agent' && r.addedIds.has(f.id) && !String((after?.[f.label] as { agentGoal?: unknown } | undefined)?.agentGoal ?? '').trim()).map(f => f.label);
		return result({
			ticket_id: paths.ticketId, ...this.report(r),
			cards: fields.map(f => `${f.label} (${f.id}, ${f.type})`),
			...(after ? { ai_agent_settings: after } : {}),
			...(thinking.length ? { thinking_strength: thinking } : {}),
			...(notes.length ? { notes } : {}),
			...(noGoal.length ? { missing_goal: `The AI Agent card(s) ${noGoal.map(l => `"${l}"`).join(', ')} have no goal yet: set it now (update with settings.goal; a goal from a document: {"copy": {"file": ..., "from_heading": ...}}).` } : {}),
			...this.rulesReport(grants, limits, approval)
		}, `Changed the cards of ${freestyle ? 'Freestyle ' : ''}ticket ${paths.ticketId}.`);
	}

	/**
	 * CI-206: what the AI Agent cards now hold, read back from disk the way the settings panel and the run read them (the
	 * card's own settings, a non-empty ticket value setting winning over it); long texts shortened.
	 */
	private async cardSettings(paths: { readonly workspaceId: string; readonly ticketId: string; readonly folderUri: URI }, labels: readonly string[], templateFields: readonly ICustomField[] | undefined): Promise<Record<string, unknown>> {
		const out: Record<string, unknown> = {};
		// a Freestyle ticket's structure is read again from its file; a template ticket's card is its template's
		const schemaFields = templateFields ?? ((await readFreestyleSchema(this.fileService, paths.folderUri))?.fields ?? []);
		for (const label of labels) {
			const field = schemaFields.find(f => f.label === label);
			let value: Record<string, unknown> = {};
			try { value = parseAiAgentTicketValue(await this.engine.getTicketData(paths.workspaceId, paths.ticketId, `/Custom/${label}`)) ?? {}; } catch { value = {}; }
			const shown = cardAiAgentConfig(pickAiAgentConfig(field ?? {}), pickAiAgentConfig(value), !templateFields);
			out[label] = Object.fromEntries(Object.entries(shown).map(([k, x]) => [k, typeof x === 'string' && x.length > 160 ? `${x.slice(0, 160)}... (${x.length} characters)` : x]));
		}
		return out;
	}

	private rulesReport(grants: readonly IAiAgentGrantResult[], limits: readonly IAiLimitAdjustment[], approval: IApproval): Record<string, unknown> {
		const granted = grants.flatMap(g => g.granted);
		const notGranted = grants.flatMap(g => g.notGranted);
		if (approval.answer === 'deny' && notGranted.length) {
			// CI-203: the user pressed Don't allow: saved without them
			return {
				...(granted.length ? { permissions_granted: granted } : {}),
				permissions_denied_by_user: notGranted.map(g => ({ permission: g.permission, label: g.label, card: (g as { card?: string }).card })),
				...(limits.length ? { limits_adjusted: limits } : {}),
				user_answer: `The user did not allow ${notGranted.map(g => `"${g.label}"`).join(', ')}: the card was saved without them. Do not set them again unless the user asks.`
			};
		}
		return {
			...(granted.length ? { permissions_granted: granted } : {}),
			...(notGranted.length ? {
				permissions_not_granted: notGranted,
				// only when no permission request can be shown (a host that cannot ask the user)
				stop_and_ask_the_user: `These high-risk permissions were NOT ticked because the user has not allowed them in their own words: ${notGranted.map(g => `"${g.label}"${(g as { card?: string }).card ? ` on "${(g as { card?: string }).card}"` : ''}`).join(', ')}. If the user already asked for them in this chat, call again right away with the same settings and "user_said" with that sentence copied exactly (AnyAgent looks it up in what the user typed in AnyAgent); otherwise ask the user to tick them on the card.`
			} : {}),
			...(limits.length ? { limits_adjusted: limits } : {})
		};
	}

	private async editTemplate(templateId: string, workspaceId: string | undefined, storageScope: unknown, rawOps: readonly IComponentEditOp[], token: CancellationToken, approval: IApproval = { canAsk: false }): Promise<IToolResult> {
		const wsUri = workspaceId ? await this.engine.findWorkspaceUri(workspaceId) : undefined;
		if (workspaceId && !wsUri) {
			return failure(`Workspace '${workspaceId}' not found. Nothing was changed.`);
		}
		const scope = storageScope === 'workspace' ? 'workspace' : storageScope === 'global' ? 'global' : undefined;
		const modules = await this.customModulesService.getCustomModules(wsUri, scope === 'workspace' ? undefined : { preferGlobal: true });
		const mod = modules.find(m => (m.id || '').toLowerCase() === templateId.toLowerCase());
		if (!mod) {
			return failure(`Template '${templateId}' was not found. Known templates: ${modules.map(m => m.id).join(', ') || '(none)'}. Nothing was changed.`);
		}
		const notes: string[] = [];
		const mapped = await this.mapAgentOps(mod.fields || [], rawOps, async card => shownAiAgentConfig(pickAiAgentConfig(card), {}).agentGoal ?? '', notes);
		if (isComponentEditError(mapped)) {
			return failure(`${mapped.error} Nothing was changed.`);
		}
		const r = applyComponentEdits(mod.fields || [], await this.withProvider(mapped));
		if (isComponentEditError(r)) {
			return failure(`${r.error} Nothing was changed.`);
		}
		const grants: IAiAgentGrantResult[] = [];
		const limits: IAiLimitAdjustment[] = [];
		for (const f of r.fields) {
			const sent = r.updates.get(f.id) as Record<string, unknown> | undefined;
			if (f.type !== 'ai_agent' || !sent) {
				continue;
			}
			const original = (mod.fields || []).find(x => x.id === f.id) as unknown as Record<string, unknown> | undefined;
			const userSaid = rawOps.find(o => o.user_said && (o.card ? (h => typeof h !== 'string' && h.id === f.id)(findCardOf(r.fields, o.card)) : (o.title?.trim() || '') === f.label))?.user_said;
			const rules = this.agentRules(sent, { config: original ? configRecord(pickAiAgentConfig(original)) : {}, ticks: r.addedIds.has(f.id) ? [...DEFAULT_AI_AGENT_PERMISSIONS] : aiAgentTicks(pickAiAgentConfig(original ?? {}), {}) }, userSaid, f.label, approval.answer === 'allow');
			if (rules.grant) { grants.push(rules.grant); }
			limits.push(...rules.limits);
		}
		const asked = this.askFirst(approval, grants, [], `template ${mod.id}`);
		if (asked) {
			return asked;
		}
		// the template tool keeps a listed card's saved settings and changes only what is sent; cards not listed are removed
		const fields = r.fields.filter(f => (f.id || '').toLowerCase() !== 'title').map(f => {
			const sent = r.updates.get(f.id);
			return { id: f.id, label: f.label, type: f.type, ...(sent && Object.keys(sent).length ? { config: sent } : {}) };
		});
		const out = await this.toolsService.invokeTool({
			callId: generateUuid(), toolId: TEMPLATE_TOOL, context: undefined,
			parameters: { module_id: mod.id, fields, auto_open: false, ...(workspaceId ? { workspace_id: workspaceId } : {}), ...(scope ? { storage_scope: scope } : {}) }
		}, async text => Math.ceil(text.length / 4), token);
		const text = out.content.map(c => c.kind === 'text' ? c.value : '').join('');
		let saved: unknown = text;
		try { saved = JSON.parse(text); } catch { /* plain text */ }
		if (out.toolResultError) {
			return failure(`The template was not saved: ${out.toolResultError}`);
		}
		return result({ template_id: mod.id, ...this.report(r), ...(notes.length ? { notes } : {}), template_result: saved, ...this.rulesReport(grants, limits, approval) }, `Changed the cards of template ${mod.id}.`);
	}

	private report(r: IComponentEditResult): Record<string, unknown> {
		return { added: r.added, changed: r.changed, removed: r.removed };
	}
}
