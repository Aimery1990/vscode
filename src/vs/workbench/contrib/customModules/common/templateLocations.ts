/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { isEqualOrParent } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { readTemplateFile, templateContentHash, templateVersionOf } from './templateSnapshot.js';
import { stringifyYaml } from './templateYaml.js';
import { basedOnGlobalVersionOf } from './templateVersions.js';

/*
 * UI-203 / UI-204: templates are built and edited in one place (the account's `entity_type` folder) and every workspace
 * can use every template. A workspace that uses a template saves the version it uses
 * (`<workspace>/.agents/entity_type/<id>.yaml`, CI-84) and is offered newer versions. The UI never lists where a
 * template is used; a deleted template is gone from the list (a workspace that still has it can restore it from the
 * new-ticket dialog). These helpers find the versions workspaces saved, restore one, and name the workspace in a
 * picker for one workspace.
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

/** The ids (lower case) of the templates in one template folder. */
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

/** The template file Version History's "Use This Version" and "Restore to Custom Modules" write: the saved version without its workspace bookkeeping. */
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
 * UI-204 "Restore to Custom Modules": writes a workspace's saved version back to the template folder (version kept).
 * Refuses when a template with that id or name exists there (nothing is overwritten). Returns the template file.
 */
export async function restoreDeletedTemplate(fileService: IFileService, templateDir: URI, saved: ICustomModule): Promise<URI> {
	const id = saved.id;
	const name = (saved.name || '').trim().toLowerCase();
	if (await fileService.exists(templateDir)) {
		for (const child of (await fileService.resolve(templateDir)).children ?? []) {
			if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
				continue;
			}
			const mod = await readTemplateFile(fileService, child.resource);
			if (mod && (mod.id?.toLowerCase() === id.toLowerCase() || (!!name && (mod.name || '').trim().toLowerCase() === name))) {
				throw new Error(`A template "${mod.name || mod.id}" already exists in Custom Modules; nothing was changed.`);
			}
		}
	}
	const restored = globalFromCopy(saved);
	restored.versionHash = templateContentHash(restored);
	const file = URI.joinPath(templateDir, `${id}.yaml`);
	await fileService.writeFile(file, VSBuffer.fromString(stringifyYaml(restored) + '\n'));
	return file;
}
