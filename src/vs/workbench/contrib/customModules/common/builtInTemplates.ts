/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { DEFAULT_STATUS_DEFINITIONS, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { FREESTYLE_TYPE_DEFINITION, FREESTYLE_TYPE_PROMPT } from './freestyleTicket.js';
import { SUB_WORKFLOW_TYPE_DEFINITION, SUB_WORKFLOW_TYPE_PROMPT } from './subWorkflowType.js';
import { templateContentHash } from './templateSnapshot.js';
import { parseTemplateYaml, stringifyYaml } from './templateYaml.js';

/*
 * CI-112: the built-in ticket types have a template in Custom Modules like any other type, so they can be edited
 * (components, fields, statuses, prompts, versions). They are listed in their own category ("Built-in") and can never be
 * deleted. Which templates are built-in is decided by this registry (the template id), never by a flag in the file, so
 * the category and the no-delete rule survive every edit of the template.
 *
 * Not in the list (decided for CI-112):
 * - Freestyle: has no template by design (each ticket stores its own structure).
 * - Workflow, Sub-Workflow: canvas tickets (their definition is the flowchart / sub_workflow.json, not a template).
 * - Folder, File: plain filesystem items (a directory / a file), no ticket.md and no schema.
 * - Workspace: the root container, never created from the picker.
 * - Test Case, Workflow Agent, ...: user-created templates (they exist only as YAML files, nothing in the code).
 *
 * The template a built-in type gets when it has none ({@link createBuiltInTemplate}) reproduces how the type behaved
 * without a template: Title and Description only, the default statuses (incl. Error and Archived), the type definition
 * and prompt texts below, and the icon / colour the Workspaces tree used for the type.
 */

/** The built-in ticket types that have a template (canonical order, as in the new-ticket picker). */
export const BUILT_IN_TEMPLATE_IDS: readonly string[] = ['job', 'task', 'project', 'case', 'issue', 'note'];

/**
 * CI-228: built-in ticket types WITHOUT a template: listed in the "Built-in" category of Custom Modules (never deleted),
 * but there is no template to edit. Workflow tickets are defined by their canvas (flowchart), not by a template, so a
 * leftover `workflow.yaml` never shows as a template of its own.
 */
export const BUILT_IN_CANVAS_TYPE_IDS: readonly string[] = ['workflow'];

/** CI-228: what the Built-in "Workflow" entry says (Custom Modules card and the message when it is opened). */
export const WORKFLOW_BUILT_IN_DESCRIPTION = 'Workflow tickets are drawn on a canvas: their steps are the boxes and lines of the flowchart, not a template. Open a workflow ticket to edit its canvas.';

/** True for a built-in canvas type (`workflow`), any case. */
export function isBuiltInCanvasTypeId(id: string | undefined | null): boolean {
	const lower = (id || '').trim().toLowerCase();
	return !!lower && BUILT_IN_CANVAS_TYPE_IDS.includes(lower);
}

/**
 * CI-151: ticket types that were removed from the app. "AI Agent" (`agent`) was a built-in template with the same name
 * as the AI Agent component, so it was retired together with the Agents view. CI-228: "Analysis" (`analysis`) is
 * retired the same way. A template file of a retired type left on disk is not listed (template library, new-ticket
 * picker, AI tools), not regenerated and never deleted by the app; existing tickets of the type still open as normal
 * tickets.
 */
export const RETIRED_TEMPLATE_IDS: readonly string[] = ['agent', 'analysis'];

/** The error for an attempt to create a ticket of the retired "AI Agent" type (UI and AI tools). */
export const RETIRED_TICKET_TYPE_CREATE_ERROR = 'Nothing was created: the "AI Agent" ticket type (agent) was removed. To run an AI model inside a ticket, add the AI Agent component to a ticket of another type.';

/** CI-228: the error for an attempt to create a ticket of the retired "Analysis" type. */
export const RETIRED_ANALYSIS_TYPE_CREATE_ERROR = 'Nothing was created: the "Analysis" ticket type (analysis) was removed. Use a Note or a Task ticket instead; existing Analysis tickets still open as before.';

/** The error for an attempt to create a ticket of retired type `id` (UI and AI tools). */
export function retiredTicketTypeCreateError(id: string | undefined | null): string {
	return (id || '').trim().toLowerCase() === 'analysis' ? RETIRED_ANALYSIS_TYPE_CREATE_ERROR : RETIRED_TICKET_TYPE_CREATE_ERROR;
}

/** True when `id` is the id of a retired ticket type (any case). */
export function isRetiredTemplateId(id: string | undefined | null): boolean {
	const lower = (id || '').trim().toLowerCase();
	return !!lower && RETIRED_TEMPLATE_IDS.includes(lower);
}

/** The Custom Modules category that lists the built-in templates (reserved: no user category may use this name). */
export const BUILT_IN_TEMPLATE_CATEGORY = 'Built-in';

/** The type definition written into a ticket of a type without a template (also the built-in templates' description). */
export const BUILT_IN_TYPE_DEFINITIONS: Readonly<Record<string, string>> = {
	workspace: 'A Workspace is the top-level root environment and repository container.',
	job: 'A Job is a high-level goal-oriented operational workflow or container.',
	project: 'A Project represents a structured software project or sub-system.',
	task: 'A Task represents a specific, actionable unit of engineering work.',
	workflow: 'A Workflow coordinates automated execution nodes and AI pipelines.',
	case: 'A Case encapsulates specific test scenarios, verification runs, or business cases.',
	issue: 'An Issue tracks defects, bugs, and incident remediation items.',
	analysis: 'An Analysis stores diagnostic findings, telemetry, and architectural studies.',
	note: 'A Note stores unstructured research, memos, and knowledge-base items.',
	freestyle: FREESTYLE_TYPE_DEFINITION,
	sub_workflow: SUB_WORKFLOW_TYPE_DEFINITION,
	folder: 'A standard directory container for grouping items.',
	file: 'A standalone document or data asset.'
};

/** The type prompt written into a ticket of a type without a template (also the built-in templates' prompt). */
export const BUILT_IN_TYPE_PROMPTS: Readonly<Record<string, string>> = {
	workspace: 'A workspace is the root environment container. Manage sub-entities, repository structure, and lifecycle.',
	job: 'A job represents a high-level goal-oriented operational workflow. Break down tasks and record progress.',
	project: 'A project coordinates architecture, modules, implementation code, and verification.',
	task: 'A task is an actionable unit of engineering work. Implement changes cleanly and verify.',
	workflow: 'A workflow executes automated nodes, transitions, and AI pipelines.',
	case: 'A case verifies business scenarios, validation runs, and test plans.',
	issue: 'An issue tracks defects, root causes, and remediation actions.',
	analysis: 'An analysis documents architectural telemetry, research, and diagnostic findings.',
	note: 'A note captures memos, references, and knowledge-base items.',
	freestyle: FREESTYLE_TYPE_PROMPT,
	sub_workflow: SUB_WORKFLOW_TYPE_PROMPT,
	folder: 'A standard directory container for grouping items.',
	file: 'A standalone document or data asset.'
};

/** Name, icon and colour of each built-in type (the Workspaces tree's look of the type; names as in the picker). */
const BUILT_IN_TEMPLATE_LOOK: Readonly<Record<string, { readonly name: string; readonly icon: string; readonly color: string }>> = {
	job: { name: 'Job', icon: 'rocket', color: '#fbbf24' },
	task: { name: 'Task', icon: 'checklist', color: '#a78bfa' },
	project: { name: 'Project', icon: 'project', color: '#60a5fa' },
	case: { name: 'Case', icon: 'beaker', color: '#f472b6' },
	issue: { name: 'Issue', icon: 'bug', color: '#ef4444' },
	note: { name: 'Note', icon: 'book', color: '#2dd4bf' }
};

/** True when `id` is the id of a built-in template (any case). */
export function isBuiltInTemplateId(id: string | undefined | null): boolean {
	const lower = (id || '').trim().toLowerCase();
	return !!lower && BUILT_IN_TEMPLATE_IDS.includes(lower);
}

/** True for the template of a built-in ticket type. */
export function isBuiltInTemplate(template: { id?: string } | undefined | null): boolean {
	return !!template && isBuiltInTemplateId(template.id);
}

/** True when `name` is the reserved "Built-in" category (any case). */
export function isBuiltInTemplateCategory(name: string | undefined | null): boolean {
	return (name || '').trim().toLowerCase() === BUILT_IN_TEMPLATE_CATEGORY.toLowerCase();
}

/** The error for an attempt to delete a built-in template (UI, service and AI tools). */
export function getBuiltInTemplateDeleteMessage(nameOrId: string): string {
	const look = BUILT_IN_TEMPLATE_LOOK[(nameOrId || '').trim().toLowerCase()];
	const name = look?.name ?? nameOrId;
	return `"${name}" is a built-in ticket type: its template cannot be deleted. You can edit it, or disable it to hide it from new tickets.`;
}

/** The error for a user category named like the reserved "Built-in" category. */
export function getBuiltInCategoryMessage(): string {
	return `"${BUILT_IN_TEMPLATE_CATEGORY}" is reserved for the built-in ticket types. Choose another category name.`;
}

/**
 * The template a built-in type gets when it has none: exactly how the type behaved without a template (Title and
 * Description, the default statuses, the type definition and prompt texts, the tree's icon and colour). Version 1.
 */
export function createBuiltInTemplate(id: string): ICustomModule {
	const lower = (id || '').trim().toLowerCase();
	const look = BUILT_IN_TEMPLATE_LOOK[lower];
	if (!look) {
		throw new Error(`'${id}' is not a built-in ticket type.`);
	}
	const template: ICustomModule = {
		id: lower,
		name: look.name,
		icon: look.icon,
		color: look.color,
		description: BUILT_IN_TYPE_DEFINITIONS[lower],
		prompt: BUILT_IN_TYPE_PROMPTS[lower],
		isDeprecated: false,
		fields: [
			{ id: 'title', label: 'Title', type: 'text', required: true },
			{ id: 'description', label: 'Description', type: 'textarea' }
		],
		statuses: DEFAULT_STATUS_DEFINITIONS.map(s => ({ ...s })),
		version: 1
	};
	template.versionHash = templateContentHash(template);
	return template;
}

/** The template file of `id` in `dir`: `<id>.yaml` / `<id>.yml`, or any YAML file there whose `id` is `id`. */
async function hasTemplateWithId(fileService: IFileService, dir: URI, id: string): Promise<boolean> {
	for (const name of [`${id}.yaml`, `${id}.yml`]) {
		if (await fileService.exists(URI.joinPath(dir, name))) {
			return true;
		}
	}
	let children;
	try {
		children = (await fileService.resolve(dir)).children ?? [];
	} catch {
		return false;
	}
	for (const child of children) {
		if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
			continue;
		}
		if (child.name.replace(/\.ya?ml$/i, '').toLowerCase() === id) {
			return true;
		}
		try {
			const mod = parseTemplateYaml((await fileService.readFile(child.resource)).value.toString()) as { id?: unknown } | undefined;
			if (mod && typeof mod.id === 'string' && mod.id.trim().toLowerCase() === id) {
				return true;
			}
		} catch { /* unreadable file: not this template */ }
	}
	return false;
}

export interface IBuiltInMaterializeResult {
	/** The template files written (built-in types that had no template). */
	readonly created: URI[];
	/** Types whose file could not be written (retried on the next call). */
	readonly failed: string[];
}

/**
 * Writes the template of every built-in type that has none into the global template folder `globalDir` (created when
 * missing). An existing template file is never overwritten or changed: a type with any template (whatever its content)
 * is skipped, and the file is created with `overwrite: false`. Existing tickets are not touched.
 */
export async function materializeBuiltInTemplates(fileService: IFileService, globalDir: URI): Promise<IBuiltInMaterializeResult> {
	const created: URI[] = [];
	const failed: string[] = [];
	for (const id of BUILT_IN_TEMPLATE_IDS) {
		try {
			if (await hasTemplateWithId(fileService, globalDir, id)) {
				continue;
			}
			const uri = URI.joinPath(globalDir, `${id}.yaml`);
			const content = stringifyYaml({ ...createBuiltInTemplate(id), storageScope: 'global' });
			await fileService.createFile(uri, VSBuffer.fromString(content), { overwrite: false });
			created.push(uri);
		} catch {
			failed.push(id);
		}
	}
	return { created, failed };
}
