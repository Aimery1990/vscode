/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { generateUuid } from '../../../../../base/common/uuid.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { CountTokensCallback, ILanguageModelToolsService, IToolData, IToolImpl, IToolInvocation, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { EDIT_COMPONENTS_TOOL } from '../../../aiAgent/common/componentTools.js';
import { applyComponentEdits, IComponentEditOp, IComponentEditResult, isComponentEditError, parseComponentEditOps } from '../../../customModules/common/componentEdits.js';
import { ICustomModulesService } from '../../../customModules/common/customModules.js';
import { createDefaultFreestyleSchema, isFreestyleTicketType, readFreestyleSchema, writeFreestyleSchema } from '../../../customModules/common/freestyleTicket.js';
import { TicketDataEngine } from './ticketDataEngine.js';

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

function errText(err: unknown): string {
	const m = (err as { message?: unknown } | undefined)?.message;
	return m ? String(m) : String(err);
}

export class EditComponentsTool implements IToolImpl {

	constructor(
		private readonly engine: TicketDataEngine,
		private readonly fileService: IFileService,
		private readonly customModulesService: ICustomModulesService,
		private readonly toolsService: ILanguageModelToolsService
	) { }

	getToolData(): IToolData {
		return {
			id: EDIT_COMPONENTS_TOOL,
			displayName: 'Edit Components',
			userDescription: 'Add, change or remove cards of a template or a Freestyle ticket',
			modelDescription: 'Add, change or remove cards (components) of ONE template (template_id) or ONE Freestyle ticket (ticket_id), without sending the whole card list; all operations or none. NOT for the cards of a workflow node: those are changed with anyagent_edit_workflow (its cards are {type, title, settings}). '
				+ 'operations: [{"action": "add", "type": "shell", "title": "Count", "settings": {"shellScript": "wc -l a.txt"}, "variable_name": "count", "index": 0}, {"action": "update", "card": "<id or title>", "settings": {...}}, {"action": "remove", "card": "<id or title>"}]. '
				+ 'settings are the component\'s settings (anyagent_get_component_spec); an update changes only the settings it sends; index is the position after the Title card (default: last); the Title card cannot be changed. '
				+ 'A template is saved through anyagent_generate_custom_module (same checks; a {variable} its cards use but no card defines is added to its Inputs card) and the result has its change report; it changes every new ticket of the template. '
				+ 'A ticket made from a template has its template\'s cards: change the template instead (the error names it).',
			source: ToolDataSource.Internal,
			icon: Codicon.symbolClass,
			inputSchema: {
				type: 'object',
				properties: {
					template_id: { type: 'string', description: 'The template (module id) whose cards change. Give this or ticket_id.' },
					ticket_id: { type: 'string', description: 'A Freestyle ticket (ID or Ticket Path) whose own cards change. Give this or template_id.' },
					workspace_id: { type: 'string', description: 'Optional: the workspace (code, name or root ticket ID); default: from the ticket ID, else the current workspace.' },
					storage_scope: { type: 'string', enum: ['global', 'workspace'], description: 'Template only, optional: \'workspace\' changes the workspace\'s own copy of the template (as in anyagent_generate_custom_module).' },
					operations: {
						type: 'array',
						description: 'The changes, applied in order: {action: add | update | remove, card (update / remove: id or title), type + title (add), settings, variable_name, index (add)}.',
						items: { type: 'object' }
					}
				},
				required: ['operations']
			}
		};
	}

	async invoke(invocation: IToolInvocation, _countTokens: CountTokensCallback, _progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const p = (invocation.parameters || {}) as Record<string, unknown>;
		const templateId = typeof p.template_id === 'string' ? p.template_id.trim() : '';
		const ticketId = typeof p.ticket_id === 'string' ? p.ticket_id.trim() : '';
		if (!!templateId === !!ticketId) {
			return failure('Give exactly one of template_id (a template) or ticket_id (a Freestyle ticket). Nothing was changed.');
		}
		const ops = parseComponentEditOps(p.operations);
		if (isComponentEditError(ops)) {
			return failure(`${ops.error} Nothing was changed.`);
		}
		const workspaceId = typeof p.workspace_id === 'string' ? p.workspace_id : undefined;
		try {
			return templateId ? await this.editTemplate(templateId, workspaceId, p.storage_scope, ops, token) : await this.editTicket(ticketId, workspaceId, ops);
		} catch (err) {
			return failure(`${errText(err)} Nothing was changed.`);
		}
	}

	private async editTicket(ticketId: string, workspaceId: string | undefined, ops: readonly IComponentEditOp[]): Promise<IToolResult> {
		const wsUri = await this.engine.findWorkspaceUri(workspaceId, ticketId);
		if (!wsUri) {
			return failure(`Workspace '${workspaceId ?? ''}' not found. Nothing was changed.`);
		}
		const paths = await this.engine.resolveTicketPaths(wsUri, ticketId);
		if (!paths) {
			return failure(`Ticket '${ticketId}' not found. Nothing was changed.`);
		}
		if (!isFreestyleTicketType(paths.ticketType)) {
			return failure(`Ticket ${paths.ticketId} is made from the template '${paths.ticketType}', so its cards are the template's: change them with template_id '${paths.ticketType}' (this changes every new ticket of that template). Nothing was changed.`);
		}
		const schema = await readFreestyleSchema(this.fileService, paths.folderUri) ?? createDefaultFreestyleSchema();
		const r = applyComponentEdits(schema.fields || [], ops);
		if (isComponentEditError(r)) {
			return failure(`${r.error} Nothing was changed.`);
		}
		await writeFreestyleSchema(this.fileService, paths.folderUri, { ...schema, fields: r.fields });
		return result({
			ticket_id: paths.ticketId, ...this.report(r),
			cards: r.fields.map(f => `${f.label} (${f.id}, ${f.type})`)
		}, `Changed the cards of Freestyle ticket ${paths.ticketId}.`);
	}

	private async editTemplate(templateId: string, workspaceId: string | undefined, storageScope: unknown, ops: readonly IComponentEditOp[], token: CancellationToken): Promise<IToolResult> {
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
		const r = applyComponentEdits(mod.fields || [], ops);
		if (isComponentEditError(r)) {
			return failure(`${r.error} Nothing was changed.`);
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
		return result({ template_id: mod.id, ...this.report(r), template_result: saved }, `Changed the cards of template ${mod.id}.`);
	}

	private report(r: IComponentEditResult): Record<string, unknown> {
		return { added: r.added, changed: r.changed, removed: r.removed };
	}
}
