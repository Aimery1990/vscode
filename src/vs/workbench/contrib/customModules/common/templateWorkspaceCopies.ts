/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { findTemplateInDir, globalTemplateHistoryDir, normalizeTemplateFields, SAVED_BASE_FILE_NAME, templateContentHash, templateHistoryDir, templateVersionOf } from './templateSnapshot.js';
import { backupTemplateToDir, basedOnGlobalVersionOf, listTemplateHistoryDir, templateFromChoices, writeWorkspaceTemplateCopy } from './templateVersions.js';
import { parseTemplateYaml } from './templateYaml.js';

/*
 * CI-93: after "Save Module Schema" makes a new global version, the designer lists the workspaces that have their own
 * copy of the template (every managed workspace, and copies in folders inside it, e.g. a ticket folder's
 * `.agents/entity_type`). Each copy is "Unchanged" (its content is still the global version it was taken from, by
 * content hash) or "Changed locally". An unchanged copy can simply take the new version (Version History keeps the
 * old one); a changed one goes through the merge panel.
 */

export interface IWorkspaceTemplateCopy {
	/** The managed workspace's name, plus the folder inside it for a nested copy ("neoWorkspace / NEOWO-0004/Demo-XXX"). */
	readonly label: string;
	/** The folder that holds the copy's `.agents`. */
	readonly root: URI;
	readonly uri: URI;
	readonly module: ICustomModule;
	readonly version: number;
	readonly basedOnGlobalVersion: number;
	/** The copy's content is still the global content it was taken from. */
	readonly unchanged: boolean;
}

const SKIPPED = new Set(['.agents', '.git', 'node_modules', 'attachments', '.vscode']);

/**
 * The global content a copy was taken from: its `basedOnGlobalHash`, else (copies made before CI-90) the content hash of
 * the global version it names, from the global template's history (or the given current global template).
 */
async function basedOnContentHash(fileService: IFileService, globalTemplateDir: URI, copy: ICustomModule, currentGlobal: ICustomModule | undefined): Promise<string | undefined> {
	if (typeof copy.basedOnGlobalHash === 'string' && copy.basedOnGlobalHash) {
		return copy.basedOnGlobalHash;
	}
	const v = basedOnGlobalVersionOf(copy);
	if (currentGlobal && templateVersionOf(currentGlobal) === v) {
		return templateContentHash(currentGlobal);
	}
	const entry = (await listTemplateHistoryDir(fileService, globalTemplateHistoryDir(globalTemplateDir, copy.id), copy.id)).find(e => e.version === v);
	if (!entry) {
		return undefined;
	}
	try {
		return templateContentHash(parseTemplateYaml((await fileService.readFile(entry.uri)).value.toString()) as ICustomModule);
	} catch {
		return undefined;
	}
}

/**
 * Every copy of template `templateId` in the given workspaces (their root and the folders inside, up to `maxDepth`),
 * except copies already on `global`'s content. Copies whose basis is unknown count as changed locally.
 */
export async function findWorkspaceTemplateCopies(fileService: IFileService, globalTemplateDir: URI, workspaces: readonly { readonly uri: URI; readonly name: string }[], templateId: string, global: ICustomModule, maxDepth = 6): Promise<IWorkspaceTemplateCopy[]> {
	const globalHash = templateContentHash(global);
	const result: IWorkspaceTemplateCopy[] = [];
	const seen = new Set<string>();
	for (const ws of workspaces) {
		const walk = async (folder: URI, depth: number, rel: string): Promise<void> => {
			if (depth > maxDepth || seen.has(folder.toString())) {
				return;
			}
			seen.add(folder.toString());
			let children;
			try {
				children = (await fileService.resolve(folder)).children ?? [];
			} catch {
				return;
			}
			if (children.some(c => c.isDirectory && c.name === '.agents')) {
				for (const sub of ['entity_type', 'entity_types']) {
					const found = await findTemplateInDir(fileService, URI.joinPath(folder, '.agents', sub), templateId);
					if (found) {
						const based = await basedOnContentHash(fileService, globalTemplateDir, found.module, undefined);
						// a copy already taken from (or equal to) this global content is not listed
						if (found.module.basedOnGlobalHash !== globalHash && templateContentHash(found.module) !== globalHash) {
							result.push({
								label: rel ? `${ws.name} / ${rel}` : ws.name, root: folder, uri: found.uri, module: found.module,
								version: templateVersionOf(found.module), basedOnGlobalVersion: basedOnGlobalVersionOf(found.module),
								unchanged: based !== undefined && based === templateContentHash(found.module)
							});
						}
						break;
					}
				}
			}
			for (const c of children) {
				if (c.isDirectory && !SKIPPED.has(c.name) && !c.name.startsWith('.')) {
					await walk(c.resource, depth + 1, rel ? `${rel}/${c.name}` : c.name);
				}
			}
		};
		await walk(ws.uri, 0, '');
	}
	return result;
}

/**
 * An unchanged copy takes the new global version as it is: the old copy goes to Version History first, then the copy is
 * the global content with its version, `basedOnGlobalVersion` and `basedOnGlobalHash`.
 */
export async function updateCopyToGlobal(fileService: IFileService, copy: Pick<IWorkspaceTemplateCopy, 'root' | 'uri'>, global: ICustomModule, now: Date = new Date()): Promise<ICustomModule> {
	const template = templateFromChoices(global, normalizeTemplateFields(global), new Map());
	// UI-203: the copy's last saved version kept aside during auto-saves (CI-87) goes to the history too (nothing lost),
	// and no longer stands for the new content
	const base = URI.joinPath(templateHistoryDir(copy.root, template.id), SAVED_BASE_FILE_NAME);
	if (await fileService.exists(base)) {
		await backupTemplateToDir(fileService, templateHistoryDir(copy.root, template.id), base, now);
		await fileService.del(base);
	}
	await writeWorkspaceTemplateCopy(fileService, copy.root, copy.uri, template, now);
	return template;
}
