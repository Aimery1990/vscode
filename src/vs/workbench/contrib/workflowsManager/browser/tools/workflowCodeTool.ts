/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { URI } from '../../../../../base/common/uri.js';
import { localize } from '../../../../../nls.js';
import { CountTokensCallback, IPreparedToolInvocation, IToolData, IToolImpl, IToolInvocation, IToolInvocationPreparationContext, IToolResult, ToolDataSource, ToolProgress } from '../../../chat/common/tools/languageModelToolsService.js';
import { readCanvasLock } from '../../common/workflowCanvasLock.js';
import { checkWorkflowGraph, IWorkflowEditResult } from '../../common/workflowAiCanvas.js';
import { compileWorkflowCode, IWorkflowCodeCompiled, parseWorkflowCode, problemText, WORKFLOW_CODE_GUIDE, WORKFLOW_CODE_TOOL_DESCRIPTION, workflowCodeCardList, workflowToCode } from '../../common/workflowCode.js';
import { EditWorkflowTool, IWorkflowCanvasToolDeps, readCanvas, resolveWorkflowTarget } from './workflowCanvasTools.js';

/*
 * CI-219 (ANYAG-0933): anyagent_workflow_code: a workflow as code (workflowCode.ts).
 * - read: the canvas as code, plus the format guide and the card types with their settings (from the registry);
 * - write: the code is checked (line-numbered errors), compiled into anyagent_edit_workflow operations on an empty canvas
 *   and saved by the same path as anyagent_edit_workflow (lock, permission requests, template Inputs, work log, market
 *   install, warnings), all or nothing.
 * There is no undo of canvas changes in AnyAgent (the work log records each change), so none is offered here.
 */

export const WorkflowCodeToolId = 'anyagent_workflow_code';

function textResult(data: unknown, message?: string): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify(data, undefined, 2) }], toolResultMessage: message };
}

function errorResult(error: string, data?: Record<string, unknown>): IToolResult {
	return { content: [{ kind: 'text', value: JSON.stringify({ success: false, error, ...(data ?? {}) }, undefined, 2) }], toolResultError: error, toolResultMessage: `Error: ${error}` };
}

/** anyagent_edit_workflow's save path with the operations compiled from the code. */
class CodeEditWorkflowTool extends EditWorkflowTool {
	compiled: IWorkflowCodeCompiled | undefined;

	constructor(deps: IWorkflowCanvasToolDeps, private readonly code: string) {
		super(deps);
	}

	protected override planEdits(canvasPart: unknown): { readonly ok: true; readonly base: unknown; readonly operations: unknown } | { readonly ok: false; readonly error: string } {
		const r = compileWorkflowCode(this.code, canvasPart);
		if (!r.compiled) {
			return { ok: false, error: `The code has ${r.errors.length} problem(s); nothing was changed. Fix these lines and write the whole code again:\n${r.errors.map(problemText).join('\n')}` };
		}
		this.compiled = r.compiled;
		const base = canvasPart && typeof canvasPart === 'object' && !Array.isArray(canvasPart) ? { ...canvasPart, nodes: [], links: [] } : { nodes: [], links: [] };
		return { ok: true, base, operations: r.compiled.operations };
	}

	protected override finishEdits(result: IWorkflowEditResult): IWorkflowEditResult {
		return this.compiled ? this.compiled.finish(result) : result;
	}

	protected override editErrorText(error: string): string {
		return this.compiled ? `${this.compiled.editErrorText(error)} Nothing was changed; fix that line and write the whole code again.` : error;
	}
}

export class WorkflowCodeTool implements IToolImpl {

	constructor(private readonly deps: IWorkflowCanvasToolDeps) { }

	getToolData(): IToolData {
		return {
			id: WorkflowCodeToolId,
			toolReferenceName: 'workflowCode',
			displayName: localize('workflow.tool.workflowCode.displayName', "Workflow as Code"),
			userDescription: localize('workflow.tool.workflowCode.userDescription', "Read a workflow as code, or build the whole workflow from code in one step"),
			// CI-218: the model gets the short line; this long text (with the code format guide) is the tool's full guide
			modelDescription: `${WORKFLOW_CODE_TOOL_DESCRIPTION}\n\n${WORKFLOW_CODE_GUIDE}`,
			source: ToolDataSource.Internal,
			canBeReferencedInPrompt: true,
			icon: Codicon.code,
			inputSchema: {
				type: 'object',
				properties: {
					action: { type: 'string', enum: ['read', 'write'], description: 'read: the flow as code; write: save the code as the whole flow.' },
					workspace_id: { type: 'string', description: 'The workspace (code, name or folder). Optional: found from the ticket ID.' },
					ticket_id: { type: 'string', description: 'The workflow (or Sub-Workflow) ticket: its ID or Ticket Path.' },
					code: { type: 'string', description: 'write: the whole flow as code.' },
					worklog_record: { type: 'object', description: 'Optional: {user_request, update_summary, update_details, update_conclusion} for the work log.' }
				},
				required: ['action', 'ticket_id']
			}
		};
	}

	async prepareToolInvocation(context: IToolInvocationPreparationContext, _token: CancellationToken): Promise<IPreparedToolInvocation> {
		const tid = String(context.parameters?.ticket_id ?? '');
		const write = context.parameters?.action === 'write';
		return {
			invocationMessage: write ? localize('workflow.tool.workflowCode.writing', "Building workflow {0} from code...", tid) : localize('workflow.tool.workflowCode.reading', "Reading workflow {0} as code...", tid),
			pastTenseMessage: write ? localize('workflow.tool.workflowCode.wrote', "Built workflow {0} from code", tid) : localize('workflow.tool.workflowCode.read', "Read workflow {0} as code", tid)
		};
	}

	async invoke(invocation: IToolInvocation, countTokens: CountTokensCallback, progress: ToolProgress, token: CancellationToken): Promise<IToolResult> {
		const params = (invocation.parameters ?? {}) as Record<string, unknown>;
		try {
			const action = typeof params.action === 'string' ? params.action.trim().toLowerCase() : '';
			if (action === 'read') {
				return await this.read(params);
			}
			if (action !== 'write') {
				return errorResult('"action" must be "read" (the flow as code) or "write" (save code as the flow).');
			}
			const code = typeof params.code === 'string' ? params.code : '';
			if (!code.trim()) {
				return errorResult('"code" is empty: give the whole flow as code (read it first with action "read" to see the format).');
			}
			// the code is checked before anything is read (the same check runs again with the canvas)
			const parsed = parseWorkflowCode(code);
			if (!parsed.program) {
				return errorResult(`The code has ${parsed.errors.length} problem(s); nothing was changed. Fix these lines and write the whole code again:\n${parsed.errors.map(problemText).join('\n')}`, { problems: parsed.errors.map(problemText) });
			}
			const inner = new CodeEditWorkflowTool(this.deps, code);
			const { code: _code, action: _action, ...rest } = params;
			const result = await inner.invoke({ ...invocation, parameters: { ...rest, operations: [] } }, countTokens, progress, token);
			return this.writeResult(result, inner.compiled);
		} catch (err) {
			return errorResult(`${err instanceof Error ? err.message : String(err)} Nothing was changed.`);
		}
	}

	private async read(params: Record<string, unknown>): Promise<IToolResult> {
		const target = await resolveWorkflowTarget(this.deps.resolver, params);
		if (typeof target === 'string') {
			return errorResult(target);
		}
		const file = await readCanvas(this.deps.fileService, target.fileUri);
		if (file.unreadable) {
			return errorResult(`The canvas file of ${target.ticketId} is not valid JSON. Open the workflow on the canvas to repair it.`);
		}
		const canvas = target.kind === 'sub_workflow' ? { nodes: (file.raw as { nodes?: unknown })?.nodes ?? [], links: (file.raw as { links?: unknown })?.links ?? [] } : (file.raw ?? { nodes: [], links: [] });
		const title = await this.ticketTitle(target.folder);
		const lock = readCanvasLock(file.raw);
		const warnings = checkWorkflowGraph(canvas);
		return textResult({
			success: true,
			ticket_id: target.ticketId,
			kind: target.kind,
			locked: lock.locked,
			code: workflowToCode(canvas, title ?? target.ticketId),
			...(warnings.length ? { warnings: warnings.map(w => w.message) } : {}),
			format_guide: WORKFLOW_CODE_GUIDE,
			card_types_and_settings: workflowCodeCardList()
		}, `Read workflow ${target.ticketId} as code`);
	}

	private async ticketTitle(folder: URI): Promise<string | undefined> {
		try {
			const text = (await this.deps.fileService.readFile(URI.joinPath(folder, '.agents', 'README.md'))).value.toString();
			return /^- \*\*Title\*\*: (.+)$/m.exec(text)?.[1]?.trim() || undefined;
		} catch {
			return undefined;
		}
	}

	/** The result of the save, short: what was built and what to look at (warnings, permissions, templates). */
	private writeResult(result: IToolResult, compiled: IWorkflowCodeCompiled | undefined): IToolResult {
		const part = result.content.find(c => c.kind === 'text');
		const text = part && part.kind === 'text' ? part.value : '';
		let data: Record<string, unknown> | undefined;
		try {
			data = JSON.parse(text);
		} catch {
			data = undefined;
		}
		if (!data || result.toolResultError || data.success !== true || !compiled) {
			return result; // errors and permission requests as the save path gave them (the host may call again with the answer)
		}
		const { done: _done, created: _created, placed_automatically: _placed, moved_down_to_avoid_overlap: _moved, nodes: _nodes, links: _links, ...keep } = data;
		const c = compiled.counts;
		const summary = `Built workflow ${String(data.ticket_id)} from code: ${c.states} state(s), ${c.cards} card(s), ${c.transitions} transition(s).`;
		return textResult({
			success: true,
			summary,
			...keep,
			states: c.states,
			cards: c.cards,
			transitions: c.transitions,
			...(compiled.warnings.length ? { code_warnings: compiled.warnings.map(problemText) } : {})
		}, summary);
	}
}
