/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { findTemplateInDir, readTemplateFile, templateContentHash, templateVersionOf, versionLabel } from './templateSnapshot.js';
import { stringifyYaml } from './templateYaml.js';
import { basedOnGlobalVersionOf, globalNewerState } from './templateVersions.js';

/*
 * UI-203: which workspaces use a template. Templates are built and edited in one place only: the global template (the
 * account's `entity_type` folder), which every workspace can use. When a workspace uses a template, it takes a copy of
 * the version it uses (`<workspace>/.agents/entity_type/<id>.yaml`, CI-84); when the global template gets a newer
 * version, that workspace is offered the update. That copy is the only link between a workspace and a template, so the
 * UI speaks of "used in <workspace> (v3)", never of workspace templates.
 */

export interface ITemplateCopyInfo {
	/** The managed workspace's name ("Find-Jobs"). */
	readonly workspaceName: string;
	/** The folder that holds the copy's `.agents` (the workspace folder). */
	readonly root: URI;
	/** The copy's file. */
	readonly uri: URI;
	readonly version: number;
	readonly basedOnGlobalVersion: number;
	readonly module: ICustomModule;
}

export interface IManagedWorkspaceRef {
	readonly uri: URI;
	readonly name: string;
}

const COPY_DIRS = ['entity_type', 'entity_types'];

function copyInfo(ws: IManagedWorkspaceRef, uri: URI, mod: ICustomModule): ITemplateCopyInfo {
	return { workspaceName: ws.name, root: ws.uri, uri, version: templateVersionOf(mod), basedOnGlobalVersion: basedOnGlobalVersionOf(mod), module: mod };
}

/** The workspaces that use template `templateId`: its copy at the root of each managed workspace (`<ws>/.agents/entity_type(s)`), in workspace order. */
export async function listTemplateCopies(fileService: IFileService, workspaces: readonly IManagedWorkspaceRef[], templateId: string): Promise<ITemplateCopyInfo[]> {
	const result: ITemplateCopyInfo[] = [];
	for (const ws of workspaces) {
		for (const sub of COPY_DIRS) {
			const found = await findTemplateInDir(fileService, URI.joinPath(ws.uri, '.agents', sub), templateId);
			if (found) {
				result.push(copyInfo(ws, found.uri, found.module));
				break;
			}
		}
	}
	return result;
}

/** Which workspaces use which template: every template copy at the root of each managed workspace, by template id (lower case). */
export async function listAllTemplateCopies(fileService: IFileService, workspaces: readonly IManagedWorkspaceRef[]): Promise<Map<string, ITemplateCopyInfo[]>> {
	const byId = new Map<string, ITemplateCopyInfo[]>();
	for (const ws of workspaces) {
		const seen = new Set<string>();
		for (const sub of COPY_DIRS) {
			const dir = URI.joinPath(ws.uri, '.agents', sub);
			let children;
			try {
				if (!await fileService.exists(dir)) {
					continue;
				}
				children = (await fileService.resolve(dir)).children ?? [];
			} catch {
				continue;
			}
			for (const child of [...children].sort((a, b) => a.name.localeCompare(b.name))) {
				if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
					continue;
				}
				const mod = await readTemplateFile(fileService, child.resource);
				const id = mod?.id.toLowerCase();
				if (!mod || !id || seen.has(id)) {
					continue;
				}
				seen.add(id);
				const list = byId.get(id) ?? [];
				list.push(copyInfo(ws, child.resource, mod));
				byId.set(id, list);
			}
		}
	}
	return byId;
}

/**
 * The managed workspace that holds a copy whose `.agents` is in `root`: its name, or "<name> / <sub folder>" for a copy
 * in a folder inside the workspace; the folder's name when no managed workspace holds it.
 */
export function workspaceLabelOf(root: URI, workspaces: readonly IManagedWorkspaceRef[]): string {
	const ws = workspaces.find(w => isEqualOrParent(root, w.uri));
	if (!ws) {
		return root.path.replace(/\/+$/, '').split('/').pop() || root.fsPath;
	}
	const rel = root.path.slice(ws.uri.path.replace(/\/+$/, '').length).replace(/^\/+|\/+$/g, '');
	return rel ? `${ws.name} / ${rel}` : ws.name;
}

/** The ids (lower case) of the templates in one template folder (the global templates). */
export async function readTemplateIds(fileService: IFileService, dir: URI): Promise<Set<string>> {
	const ids = new Set<string>();
	try {
		if (!await fileService.exists(dir)) {
			return ids;
		}
		for (const child of (await fileService.resolve(dir)).children ?? []) {
			if (!child.isDirectory && /\.ya?ml$/i.test(child.name)) {
				const mod = await readTemplateFile(fileService, child.resource);
				if (mod?.id) {
					ids.add(mod.id.toLowerCase());
				}
			}
		}
	} catch { /* unreadable folder */ }
	return ids;
}

/** Whether a workspace using `copy` is offered the global template's newer content (CI-84 / CI-90 hint, by content). */
export function updateAvailable(global: ICustomModule | undefined, copy: ICustomModule | undefined): boolean {
	return !!globalNewerState(global, copy)?.newer;
}

// ---------------------------------------------------------------------------------------------------------------------
// Texts
// ---------------------------------------------------------------------------------------------------------------------

export const GLOBAL_TEMPLATE_HEADING = 'Global template';
export const GLOBAL_TEMPLATE_NOTE = 'The one template every workspace uses. Edit it here; a workspace that uses an older version is offered the update.';

/** The label in front of the workspaces that use a template. */
export const USED_IN_LABEL = 'Used in:';
export const NOT_USED_TEXT = 'No workspace uses it yet.';

/** One workspace using the template: "Find-Jobs (v3, update available)" / "aimeryWorkspace (v4)". */
export function usedInChipText(copy: Pick<ITemplateCopyInfo, 'workspaceName' | 'version'>, update: boolean): string {
	return `${copy.workspaceName} (${versionLabel(copy.version)}${update ? ', update available' : ''})`;
}

/** The tooltip of a workspace in the "Used in" list. */
export function usedInChipTooltip(copy: Pick<ITemplateCopyInfo, 'workspaceName' | 'version' | 'uri'>): string {
	return `${copy.workspaceName} uses ${versionLabel(copy.version)} (${copy.uri.fsPath}). Click to change its tickets to a version.`;
}

/**
 * The template list's location line: "Used in Find-Jobs, aimeryWorkspace" / "Not used in any workspace yet"; with no
 * global template: "Only in workspace Find-Jobs (global template deleted)" (UI-95) or "Only in workspace Find-Jobs".
 */
export function templateLocationSummary(hasGlobal: boolean, copies: readonly Pick<ITemplateCopyInfo, 'workspaceName'>[], globalDeleted = false): string {
	const names = [...new Set(copies.map(c => c.workspaceName))];
	if (hasGlobal) {
		return names.length ? `Used in ${names.join(', ')}` : 'Not used in any workspace yet';
	}
	if (!names.length) {
		return '';
	}
	return `Only in workspace${names.length === 1 ? '' : 's'} ${names.join(', ')}${globalDeleted ? ' (global template deleted)' : ''}`;
}

/** The new-ticket dialog's tooltip of a type: "Job: template v4 (this workspace uses v3)" when the versions differ. */
export function typeTemplateTooltip(label: string, globalVersion: number | undefined, workspaceVersion: number | undefined): string {
	return globalVersion !== undefined && workspaceVersion !== undefined && globalVersion !== workspaceVersion
		? `${label}: template ${versionLabel(globalVersion)} (this workspace uses ${versionLabel(workspaceVersion)})`
		: label;
}

export interface IConfirmText {
	readonly message: string;
	readonly detail: string;
	readonly primaryButton: string;
}

/** The button of a template that only a workspace still has (UI-95: its global template was deleted). */
export function restoreGlobalButtonLabel(globalDeleted: boolean): string {
	return globalDeleted ? 'Restore as global template' : 'Add as global template';
}

/** The confirmation of "Restore as global template". */
export function restoreGlobalConfirm(templateName: string, workspaceName: string, version: number, globalDeleted: boolean): IConfirmText {
	return {
		message: `${globalDeleted ? 'Restore' : 'Add'} "${templateName}" as a global template?`,
		detail: [
			`The version used in workspace ${workspaceName} (${versionLabel(version)}) is copied to the global templates and keeps ${versionLabel(version)}.`,
			'Every workspace can then use it, and you edit it in the template designer.',
			'The workspace and its existing tickets are not changed.'
		].join('\n'),
		primaryButton: globalDeleted ? 'Restore as Global Template' : 'Add as Global Template'
	};
}

/** The global template that "Restore as global template" writes: the workspace's version, without its bookkeeping. */
export function globalFromCopy(copy: ICustomModule): ICustomModule {
	const result: ICustomModule = JSON.parse(JSON.stringify(copy));
	delete result.basedOnGlobalVersion;
	delete result.basedOnGlobalHash;
	delete result.skippedGlobalVersion;
	delete result.skippedGlobalHash;
	delete result.skippedGlobalChanges;
	delete result.localVariant;
	delete result.versionHash;
	result.storageScope = 'global';
	result.version = templateVersionOf(copy);
	return result;
}

/**
 * "Restore as global template": writes the workspace's version to the global templates (version kept). Refuses when a
 * global template of that id exists (nothing is overwritten). Returns the global file.
 */
export async function restoreAsGlobalTemplate(fileService: IFileService, globalDir: URI, copy: Pick<ITemplateCopyInfo, 'module'>): Promise<URI> {
	const id = copy.module.id;
	if (await findTemplateInDir(fileService, globalDir, id)) {
		throw new Error(`A global template "${id}" already exists; nothing was changed.`);
	}
	const global = globalFromCopy(copy.module);
	global.versionHash = templateContentHash(global);
	const file = URI.joinPath(globalDir, `${id}.yaml`);
	await fileService.writeFile(file, VSBuffer.fromString(stringifyYaml(global) + '\n'));
	return file;
}
