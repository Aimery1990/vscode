/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { dirname } from '../../../../base/common/resources.js';
import { findTemplateLocations, readTemplateFile } from './templateSnapshot.js';
import { isRetiredTemplateId } from './builtInTemplates.js';

/*
 * CI-124 (UI-95 / CI-124-T): a template deleted from the global templates is remembered in a small record in the global
 * template folder (`.deleted_templates.json`, written by deleteCustomModule). A template that never had a global file
 * (created for one workspace only) is never in it, so it is never shown as "deleted from global".
 * - UI-204: a deleted template is gone from the Custom Modules list. A workspace that still has its saved version offers
 *   it in the new-ticket dialog with a red dot; selected, a line says so with "Restore to Custom Modules"; creating
 *   uses that version, with a notice. The record also stops the app from adding the template back by itself.
 * - deleted and no saved version: not offered; the AI tool refuses to create the ticket
 */

export const DELETED_GLOBAL_TEMPLATES_FILE = '.deleted_templates.json';

export interface IDeletedGlobalTemplate {
	readonly id: string;
	readonly name?: string;
	/** "2026-12-05T15:47:32.000Z" */
	readonly deletedAt: string;
}

/** UI-95 / UI-204: the red dot of a deleted template this workspace still has (the CI-84 update dot is blue). */
export const GLOBAL_DELETED_TEMPLATE_TOOLTIP = 'Deleted from Custom Modules. This workspace still has its saved version, so you can still use it.';
/** UI-204: the line under the new-ticket dialog's type grid when such a type is selected. */
export const DELETED_TEMPLATE_SELECTED_LINE = 'This template was deleted from Custom Modules. This workspace still has its saved version.';
export const RESTORE_TO_CUSTOM_MODULES_LABEL = 'Restore to Custom Modules';

export function globalDeletedTemplateNotice(label: string): string {
	return `Template '${label}' was deleted from Custom Modules; this ticket was created from the version this workspace still has.`;
}

/** UI-204: the confirmation of "Restore to Custom Modules". */
export function restoreToCustomModulesConfirm(templateName: string, version: number): { message: string; detail: string; primaryButton: string } {
	const v = `v${version}`;
	return {
		message: `Restore "${templateName}" ${v} to Custom Modules?`,
		detail: [
			`This workspace's saved version (${v}) goes back into Custom Modules, and every workspace can use it again.`,
			'Existing tickets are not changed.'
		].join('\n'),
		primaryButton: 'Restore'
	};
}

export async function readDeletedGlobalTemplates(fileService: IFileService, globalDir: URI): Promise<IDeletedGlobalTemplate[]> {
	try {
		const file = URI.joinPath(globalDir, DELETED_GLOBAL_TEMPLATES_FILE);
		if (!await fileService.exists(file)) {
			return [];
		}
		const parsed = JSON.parse((await fileService.readFile(file)).value.toString());
		const list: unknown[] = Array.isArray(parsed?.deleted) ? parsed.deleted : [];
		return list.filter((e): e is IDeletedGlobalTemplate => !!e && typeof (e as IDeletedGlobalTemplate).id === 'string' && !!(e as IDeletedGlobalTemplate).id.trim());
	} catch {
		return [];
	}
}

/** Adds (or refreshes) the record of templates just deleted from the global folder. */
export async function recordDeletedGlobalTemplates(fileService: IFileService, globalDir: URI, entries: readonly { id: string; name?: string }[], now = new Date()): Promise<void> {
	if (entries.length === 0) {
		return;
	}
	const ids = new Set(entries.map(e => e.id.toLowerCase()));
	const kept = (await readDeletedGlobalTemplates(fileService, globalDir)).filter(e => !ids.has(e.id.toLowerCase()));
	const added = entries.map(e => ({ id: e.id, ...(e.name ? { name: e.name } : {}), deletedAt: now.toISOString() }));
	await fileService.writeFile(URI.joinPath(globalDir, DELETED_GLOBAL_TEMPLATES_FILE), VSBuffer.fromString(JSON.stringify({ deleted: [...kept, ...added] }, null, 2) + '\n'));
}

export function findDeletedGlobalTemplate(list: readonly IDeletedGlobalTemplate[], typeId: string): IDeletedGlobalTemplate | undefined {
	const target = (typeId || '').trim().toLowerCase();
	return target ? list.find(e => e.id.toLowerCase() === target || (e.name || '').trim().toLowerCase() === target) : undefined;
}

export interface IDeletedTemplateStatus {
	/** `globalDeleted`: deleted from global, the workspace copy is used; `deleted`: no global file and no workspace copy. */
	readonly kind: 'globalDeleted' | 'deleted';
	readonly entry: IDeletedGlobalTemplate;
	readonly workspaceCopy?: URI;
}

/**
 * Whether `typeId` is a template deleted from the global templates (and not created again), seen from `startFolder`
 * (its workspace copy is searched there and in every folder above). Undefined: not a deleted template.
 */
export async function deletedTemplateStatus(fileService: IFileService, globalDir: URI, startFolder: URI | undefined, typeId: string, list?: readonly IDeletedGlobalTemplate[]): Promise<IDeletedTemplateStatus | undefined> {
	const entry = findDeletedGlobalTemplate(list ?? await readDeletedGlobalTemplates(fileService, globalDir), typeId);
	if (!entry) {
		return undefined;
	}
	const loc = await findTemplateLocations(fileService, globalDir, startFolder, entry.id);
	if (loc.global) {
		return undefined;
	}
	return loc.workspaceCopy ? { kind: 'globalDeleted', entry, workspaceCopy: loc.workspaceCopy.uri } : { kind: 'deleted', entry };
}

/**
 * CI-154: the templates a ticket under `startFolder` can use: the global ones and the workspace copies in
 * `.agents/entity_type(s)` of `startFolder` and every folder above, as {id, name} (one per id, the global one first).
 */
export async function listAvailableTemplates(fileService: IFileService, globalDir: URI, startFolder: URI | undefined): Promise<{ id: string; name?: string }[]> {
	const dirs: URI[] = [globalDir];
	let curr = startFolder;
	while (curr && curr.path !== '/' && curr.path !== '.' && curr.path !== '') {
		dirs.push(URI.joinPath(curr, '.agents', 'entity_type'), URI.joinPath(curr, '.agents', 'entity_types'));
		const parent = dirname(curr);
		if (parent.path === curr.path) {
			break;
		}
		curr = parent;
	}
	const found = new Map<string, { id: string; name?: string }>();
	for (const dir of dirs) {
		try {
			if (!await fileService.exists(dir)) {
				continue;
			}
			for (const child of (await fileService.resolve(dir)).children ?? []) {
				if (child.isDirectory || !/\.ya?ml$/i.test(child.name)) {
					continue;
				}
				const mod = await readTemplateFile(fileService, child.resource);
				if (mod?.id && !isRetiredTemplateId(mod.id) && !found.has(mod.id.toLowerCase())) {
					found.set(mod.id.toLowerCase(), { id: mod.id, ...(mod.name ? { name: mod.name } : {}) });
				}
			}
		} catch { /* unreadable folder */ }
	}
	return [...found.values()];
}

/**
 * The templates a ticket under `startFolder` can use: the global ones and the workspace copies in `.agents/entity_type(s)`
 * of `startFolder` and every folder above, as "Name (id)", sorted.
 */
export async function listAvailableTemplateLabels(fileService: IFileService, globalDir: URI, startFolder: URI | undefined): Promise<string[]> {
	return (await listAvailableTemplates(fileService, globalDir, startFolder))
		.map(t => t.name && t.name !== t.id ? `${t.name} (${t.id})` : t.id)
		.sort((a, b) => a.localeCompare(b));
}
