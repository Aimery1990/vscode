/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { getAiConfigProps, getAllComponentSpecs, getComponentSpec } from '../../customModules/common/componentRegistry.js';
import { validateComponentConfig } from '../../customModules/common/componentConfigSchema.js';
import { IAiRunLimit } from '../common/aiRunLimit.js';
import { ICodingToolContext, IPathRefusal, IResolvedPath } from '../common/codingTools.js';
import { oneFolderRefusal, permissionRefusal, refusalResultFor } from '../common/aiAgentAccessRefusal.js';
import { permissionById } from '../common/aiAgentToolGroups.js';
import { componentRunMissingPermission, componentRunNeeds, componentRunPolicy, componentRunProblem, GET_COMPONENT_SPEC_TOOL, LIST_COMPONENTS_TOOL, RUN_COMPONENT_TOOL, VALIDATE_COMPONENT_CONFIG_TOOL } from '../common/componentTools.js';

/*
 * CI-189 (ANYAG-0837): the work of anyagent_list_components / get_component_spec / run_component. A component runs
 * through the ticket runtime's workflow-node path (the same code as a card in a workflow node; no ticket is made); the
 * runtime registers itself as the host (workflowTools.contribution.ts). Permissions and folders are checked here first.
 */

export interface IComponentRunRequest {
	readonly type: string;
	/** The component's settings (resolved folders already inside the allowed folders). */
	readonly config: Record<string, unknown>;
	readonly inputs: Record<string, unknown>;
	readonly label: string;
	/** The workspace it runs for (Create Tickets / Get Tickets ...), if known. */
	readonly workspaceFolder?: string;
	/** The folder the component runs in (scripts start there). */
	readonly workDir: string;
	readonly token: CancellationToken;
	/** CI-276: what the programs of the component may change. */
	readonly limit?: IAiRunLimit;
}

export interface IComponentRunResult {
	readonly status: 'success' | 'failed' | 'skipped';
	readonly output?: unknown;
	readonly error?: string;
	readonly log?: string;
	readonly durationMs: number;
	readonly details?: Record<string, unknown>;
}

export interface IComponentRunHost {
	runComponent(request: IComponentRunRequest): Promise<IComponentRunResult>;
}

let currentHost: IComponentRunHost | undefined;

export function setComponentRunHost(host: IComponentRunHost): IDisposable {
	currentHost = host;
	return toDisposable(() => { if (currentHost === host) { currentHost = undefined; } });
}

export interface IComponentToolOutcome {
	readonly text: string;
	readonly isError: boolean;
	/** A component that ran: its type and status (the card lists it). */
	readonly ran?: { readonly type: string; readonly label: string; readonly status: string; readonly durationMs: number };
}

const ok = (data: Record<string, unknown>): IComponentToolOutcome => ({ text: JSON.stringify({ success: true, ...data }, undefined, 2), isError: false });
const fail = (error: string, extra?: Record<string, unknown>): IComponentToolOutcome => ({ text: JSON.stringify({ success: false, error, ...(extra ?? {}) }, undefined, 2), isError: true });

function cut(value: unknown, max: number): unknown {
	const text = typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value);
	if (text.length <= max) {
		return value;
	}
	return `${text.slice(0, max)}\n… [${text.length - max} more characters]`;
}

/** list_components: every exposed type with its use and whether it runs directly (for these permissions). */
export function listComponents(permissions: readonly string[]): IComponentToolOutcome {
	const components = getAllComponentSpecs().filter(s => s.ai === 'exposed').map(s => {
		const p = componentRunPolicy(s.type);
		const needs = componentRunNeeds(p);
		return {
			type: s.type,
			name: s.displayName,
			use: s.purpose,
			run_directly: p.runnable ? (needs.every(n => permissions.includes(n)) ? 'yes' : `needs ${needs.join(' + ')}`) : `no: ${p.why}`
		};
	});
	return ok({ components, note: 'Read a type\'s settings with anyagent_get_component_spec. Cards of a Freestyle ticket: anyagent_create_ticket with ticket_type "freestyle" and cards.' });
}

/** get_component_spec: the settings the AI may write, outputs, example, notes. */
export function componentSpec(type: unknown): IComponentToolOutcome {
	const spec = getComponentSpec(typeof type === 'string' ? type : '');
	if (!spec || spec.ai !== 'exposed') {
		return fail(`Unknown component type '${String(type ?? '')}'. anyagent_list_components lists them.`);
	}
	const p = componentRunPolicy(spec.type);
	return ok({
		type: spec.type,
		name: spec.displayName,
		use: spec.purpose,
		settings: getAiConfigProps(spec.type).filter(x => !['id', 'label', 'type'].includes(x.name)).map(x => ({
			name: x.name, kind: x.kind, ...(x.required ? { required: true } : {}), ...((x as { default?: unknown }).default !== undefined ? { default: (x as { default?: unknown }).default } : {}),
			...((x as { enum?: unknown }).enum ? { enum: (x as { enum?: unknown }).enum } : {}), description: x.description
		})),
		outputs: spec.outputs.map(o => ({ name: o.name, type: o.type, description: o.description })),
		example: spec.example,
		notes: spec.notes,
		run_directly: p.runnable ? `yes (anyagent_run_component; needs ${componentRunNeeds(p).join(' + ') || 'no permission'})` : `no: ${p.why}`
	});
}

/** CI-31: validate_component_config: the settings checked like a card the AI writes (nothing runs or is saved). */
export function validateComponent(args: Record<string, unknown>): IComponentToolOutcome {
	const type = typeof args.type === 'string' ? args.type.trim().toLowerCase() : '';
	const spec = getComponentSpec(type);
	if (!spec || spec.ai !== 'exposed') {
		return fail(`Unknown component type '${String(args.type ?? '')}'. anyagent_list_components lists them.`);
	}
	if (!args.config || typeof args.config !== 'object' || Array.isArray(args.config)) {
		return fail('\'config\' must be an object of the component\'s settings, e.g. {"shellScript": "ls"}.');
	}
	const errors = validateComponentConfig(type, args.config as Record<string, unknown>, { writableRoles: ['config'], checkRequired: args.check_required !== false, aiWrite: true });
	return ok({
		type, valid: errors.length === 0,
		...(errors.length ? { problems: errors.map(e => e.message), hint: 'anyagent_get_component_spec lists the settings of this type.' } : {})
	});
}

/**
 * run_component: checks the type, the permissions, the settings and the folders, then runs it through the host.
 * `guard` resolves a folder inside the allowed folders (codingToolsService).
 */
export async function runComponent(args: Record<string, unknown>, ctx: ICodingToolContext, guard: (raw: unknown, what: string) => Promise<IResolvedPath | IPathRefusal>, token: CancellationToken): Promise<IComponentToolOutcome> {
	const type = typeof args.type === 'string' ? args.type.trim().toLowerCase() : '';
	const spec = getComponentSpec(type);
	if (!spec || spec.ai !== 'exposed') {
		return fail(`Unknown component type '${String(args.type ?? '')}'. anyagent_list_components lists them.`);
	}
	const config: Record<string, unknown> = args.config && typeof args.config === 'object' && !Array.isArray(args.config) ? { ...args.config as Record<string, unknown> } : {};
	const problem = componentRunProblem(type, config, ctx.permissions, ctx.who);
	if (problem) {
		// CI-190: a permission that is not ticked: what is missing, where to add it and to stop
		// CI-202: a Shell / Python run that only reads files is missing "Read files", not "Run commands"
		const missing = componentRunMissingPermission(type, config, ctx.permissions);
		return missing ? { text: refusalResultFor(ctx, permissionRefusal(ctx, missing, permissionById(missing)?.label, problem)), isError: true } : fail(problem);
	}
	const errors = validateComponentConfig(type, config, { writableRoles: ['config'], checkRequired: true, aiWrite: true });
	if (errors.length) {
		return fail(`Not run: the settings are not valid: ${errors.map(e => e.message).join('; ')}. See anyagent_get_component_spec.`);
	}
	const policy = componentRunPolicy(type, config);
	// the folder it runs in, and every setting that names a folder: inside the allowed folders
	const needsFolder = !!(policy.runnable && (policy.folderKeys?.length || type === 'python'));
	let workDir = ctx.allowedFolders[0];
	if (needsFolder || ctx.allowedFolders.length) {
		const base = await guard(ctx.allowedFolders[0], 'folder');
		if (isGuardError(base)) {
			if (needsFolder) {
				return refusedPath(ctx, base);
			}
		} else {
			workDir = base.real;
		}
	}
	const outside: IPathRefusal[] = [];
	for (const key of (policy.runnable ? policy.folderKeys : undefined) ?? []) {
		const raw = config[key];
		if (key === 'shellCwd' || (typeof raw === 'string' && raw.trim())) {
			const r = await guard(typeof raw === 'string' && raw.trim() ? raw : workDir, key);
			if (isGuardError(r)) {
				if (r.protectedHit || !r.refusal) {
					return refusedPath(ctx, r);
				}
				outside.push(r);
				continue;
			}
			config[key] = r.real;
		}
	}
	if (outside.length) {
		// CI-253: one request for every folder the call needs
		const refusal = oneFolderRefusal(outside.flatMap(r => r.refusal ?? []));
		return refusedPath(ctx, { error: refusal.error, refusal });
	}
	if (!currentHost) {
		return fail('Components can only run in the AnyAgent desktop app (the runtime is not available here).');
	}
	const inputs = args.inputs && typeof args.inputs === 'object' && !Array.isArray(args.inputs) ? args.inputs as Record<string, unknown> : {};
	const label = typeof args.label === 'string' && args.label.trim() ? args.label.trim() : spec.displayName.replace(/\s*\(.*\)$/, '');
	const r = await currentHost.runComponent({ type, config, inputs, label, workspaceFolder: ctx.workspaceFolder, workDir: workDir ?? '', token, ...(ctx.limit ? { limit: ctx.limit.plus(ctx.changeOnce) } : {}) });
	const data = {
		type, label, status: r.status, duration_ms: r.durationMs,
		output: cut(r.output, 12000),
		...(r.log ? { log: cut(r.log, 6000) } : {}),
		...(r.error ? { error: r.error } : {})
	};
	const ran = { type, label, status: r.status, durationMs: r.durationMs };
	return r.status === 'success'
		? { ...ok(data), ran }
		: { text: JSON.stringify({ success: false, ...data, error: r.error || `The ${type} component failed.` }, undefined, 2), isError: false, ran };
}

/** CI-190: a refused folder: an access refusal (what is missing, where to add it, stop) or the plain error. */
function refusedPath(ctx: ICodingToolContext, r: IPathRefusal): IComponentToolOutcome {
	return r.refusal ? { text: refusalResultFor(ctx, r.refusal, { allowed_folders: ctx.allowedFolders }), isError: true } : fail(r.error);
}

export function isGuardError(r: IResolvedPath | IPathRefusal): r is IPathRefusal {
	return typeof (r as { error?: unknown }).error === 'string';
}

export function runComponentToolById(toolId: string, args: Record<string, unknown>, ctx: ICodingToolContext, guard: (raw: unknown, what: string) => Promise<IResolvedPath | IPathRefusal>, token: CancellationToken): Promise<IComponentToolOutcome> | IComponentToolOutcome {
	switch (toolId) {
		case LIST_COMPONENTS_TOOL: return listComponents(ctx.permissions);
		case GET_COMPONENT_SPEC_TOOL: return componentSpec(args.type);
		case VALIDATE_COMPONENT_CONFIG_TOOL: return validateComponent(args);
		case RUN_COMPONENT_TOOL: return runComponent(args, ctx, guard, token);
		default: return fail(`${toolId} is not a component tool.`);
	}
}
