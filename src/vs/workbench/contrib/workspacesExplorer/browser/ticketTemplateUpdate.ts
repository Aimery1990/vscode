/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import {
	appendRemovedValues, applyTemplateDecisions, describeTemplateStep, findArchivedValue, ITemplateDecisionResult, ITemplateSnapshot, normalizeTemplateFields,
	parseTicketValues, readRemovedValues, readTemplateSnapshot, replaceTicketValues, settingDisplayName, snapshotAfterUpdate, TemplateStepDecision, templateVersionOf, versionLabel,
	writeRemovedValues, writeTemplateSnapshot
} from '../../customModules/common/templateSnapshot.js';
import { ticketStatusOf } from '../../customModules/common/templateVersions.js';
import { TicketChangeActorKind } from '../common/ticketChangeLog.js';
import { touchTicketLastUpdated, writeTicketFile } from './ticketChangeRecorder.js';
import { TicketWorklogStorage } from './ticketWorklogStorage.js';

/*
 * CI-83: "Update to latest template" of one ticket (the ticket page's notice and the template designer's bulk update).
 * The ticket's values are mapped from its snapshot to the live template (see `planTemplateUpdate`), removed
 * components' values are archived in `.agents/removed_values.json`, a work-log entry describes the update, and the
 * snapshot is replaced by the live template's.
 */

export interface ITicketTemplateUpdateResult {
	readonly ticketFolder: URI;
	readonly ok: boolean;
	readonly error?: string;
	readonly result?: ITemplateDecisionResult;
	/** CI-85: components that came back with their archived value ("Restored archived value"). */
	readonly restored?: string[];
}

export interface IApplyTemplateOptions {
	/** CI-85: a component that comes back gets its archived value (from `.agents/removed_values.json`) again. */
	readonly restoreArchived?: boolean;
	/** CI-85: the template version the ticket was changed to (recorded in the snapshot). */
	readonly targetVersion?: number;
}

export function ticketMdUriOf(ticketFolder: URI): URI {
	return URI.joinPath(ticketFolder, '.agents', 'ticket.md');
}

/** The lines of the work-log entry and of the final summary. */
export function describeTemplateUpdate(result: ITemplateDecisionResult): string[] {
	const lines: string[] = [];
	for (const s of result.applied) {
		lines.push(`Applied: ${describeTemplateStep(s)}`);
	}
	for (const s of result.hidden) {
		lines.push(`Hidden (data archived): "${s.label}"`);
	}
	for (const s of result.legacy) {
		lines.push(`Kept as Legacy: "${s.label}"`);
	}
	for (const s of result.skipped) {
		lines.push(`Skipped (current version kept): ${describeTemplateStep(s)}`);
	}
	for (const s of result.updatedSettings) {
		lines.push(`Took the new template value: "${s.label}" ${settingDisplayName(s.setting)}`);
	}
	for (const s of result.keptSettings) {
		lines.push(`Kept your change: "${s.label}" ${settingDisplayName(s.setting)}`);
	}
	return lines;
}

/**
 * Applies the confirmed decisions to one snapshot ticket: writes ticket.md (values), the archive, the new snapshot and a
 * work-log entry. Never throws: failures come back as `ok: false`.
 */
export async function applyTemplateDecisionsToTicket(fileService: IFileService, ticketFolder: URI, live: ICustomModule, decisions: ReadonlyMap<string, TemplateStepDecision>, actor: TicketChangeActorKind = 'User', now: Date = new Date(), options: IApplyTemplateOptions = {}): Promise<ITicketTemplateUpdateResult> {
	try {
		const snapshot = await readTemplateSnapshot(fileService, ticketFolder);
		if (!snapshot) {
			return { ticketFolder, ok: false, error: 'This ticket has no template snapshot.' };
		}
		const liveFields = normalizeTemplateFields(live);
		const ticketMd = ticketMdUriOf(ticketFolder);
		const content = (await fileService.readFile(ticketMd)).value.toString();
		const result = applyTemplateDecisions(parseTicketValues(content), snapshot.fields, liveFields, decisions);
		let values = result.values;
		// CI-85: a component that comes back (e.g. a downgrade) gets its archived value again
		const restored: string[] = [];
		if (options.restoreArchived) {
			const archive = await readRemovedValues(fileService, ticketFolder);
			for (const step of result.applied) {
				const field = step.newField;
				const label = field && (field.label || field.id);
				if (step.kind !== 'added' || !field || !label || values[label] !== undefined) {
					continue;
				}
				const idx = findArchivedValue(archive, field);
				if (idx >= 0) {
					values = { ...values, [label]: archive[idx].value };
					archive.splice(idx, 1);
					restored.push(label);
				}
			}
			if (restored.length) {
				await writeRemovedValues(fileService, ticketFolder, archive);
			}
		}
		// Archived first (CI-92): a removed Voice Note value keeps its recording files, which the ticket.md write below
		// would otherwise see as no longer referenced
		await appendRemovedValues(fileService, ticketFolder, result.removed.map(r => ({ ...r, removedAt: now.toISOString() })));
		const newContent = replaceTicketValues(content, values);
		if (newContent !== content) {
			await writeTicketFile(fileService, ticketMd, newContent, actor);
		} else {
			// UI-68: the template changed while every value stayed: still a change of the ticket (Last Updated At / By)
			await touchTicketLastUpdated(fileService, ticketMd, actor, now);
		}
		const nextSnapshot = snapshotAfterUpdate(snapshot, live, result.fields, now);
		await writeTemplateSnapshot(fileService, ticketFolder, options.targetVersion !== undefined ? { ...nextSnapshot, templateVersion: options.targetVersion } : nextSnapshot);
		const lines = [...restored.map(l => `Restored archived value: "${l}"`), ...describeTemplateUpdate(result)];
		try {
			await new TicketWorklogStorage(fileService).saveWorklog(ticketFolder, {
				update_summary: options.targetVersion !== undefined
					? `Changed to template "${live.name || live.id}" ${versionLabel(options.targetVersion)}${result.skipped.length ? ` (${result.skipped.length} component(s) kept as they were)` : ''}`
					: `Updated to the latest template "${live.name || live.id}"${result.skipped.length ? ` (${result.skipped.length} component(s) skipped)` : ''}`,
				update_details: lines.length ? lines.map(l => `- ${l}`).join('\n') : '- Component order updated.',
				update_by: actor
			}, { customDate: new Date(now.getTime()) });
		} catch (err) {
			console.error('Failed to write the template update work-log entry:', err);
		}
		return { ticketFolder, ok: true, result, restored };
	} catch (err) {
		return { ticketFolder, ok: false, error: err instanceof Error ? err.message : String(err) };
	}
}

/**
 * UI-66: the ticket's components already are `target`'s (nothing to update): records the ticket as on that version
 * (its snapshot takes the target's version, order and hash; Legacy cards stay; a dismissed hint is cleared) so no hint or
 * prompt remains. Values and the work log are not touched: nothing changed in the ticket.
 */
export async function recordTicketTemplateVersion(fileService: IFileService, ticketFolder: URI, target: ICustomModule, now: Date = new Date()): Promise<void> {
	const snapshot = await readTemplateSnapshot(fileService, ticketFolder);
	if (!snapshot) {
		return;
	}
	const { fields } = applyTemplateDecisions({}, snapshot.fields, normalizeTemplateFields(target), new Map());
	await writeTemplateSnapshot(fileService, ticketFolder, { ...snapshotAfterUpdate(snapshot, target, fields, now), templateVersion: templateVersionOf(target) });
}

/**
 * CI-99: "Dismiss: keep using v1": hides the ticket's "vN available" hint for this workspace version (stored in the
 * ticket's `.agents/template_snapshot.json`); it comes back when the workspace's template becomes another version.
 */
export async function dismissTemplateVersionHint(fileService: IFileService, ticketFolder: URI, workspaceVersion: number | undefined, workspaceHash: string): Promise<void> {
	const snapshot = await readTemplateSnapshot(fileService, ticketFolder);
	if (snapshot) {
		await writeTemplateSnapshot(fileService, ticketFolder, {
			...snapshot,
			...(workspaceVersion !== undefined ? { dismissedTemplateVersion: workspaceVersion } : {}),
			dismissedTemplateHash: workspaceHash
		});
	}
}

/** "Ignore": hides the notice until the live template changes again. */
export async function ignoreTemplateChange(fileService: IFileService, ticketFolder: URI, liveHash: string): Promise<void> {
	const snapshot = await readTemplateSnapshot(fileService, ticketFolder);
	if (snapshot) {
		await writeTemplateSnapshot(fileService, ticketFolder, { ...snapshot, ignoredHash: liveHash });
	}
}

export interface ITicketUsingTemplate {
	readonly folder: URI;
	readonly ticketId: string;
	readonly title: string;
	readonly snapshot: ITemplateSnapshot;
	/** CI-84: the ticket's status (sealed tickets, e.g. Done / Removed, are never updated). */
	readonly status?: string;
}

const SKIPPED_DIRS = new Set(['.agents', '.git', 'node_modules', 'attachments', '.vscode']);

/**
 * Tickets under `roots` whose snapshot is of template `templateId` (by id, case-insensitive). Walks ticket folders
 * (folders with `.agents/ticket.md`); hidden folders, attachments and node_modules are skipped.
 */
export async function findTicketsUsingTemplate(fileService: IFileService, roots: readonly URI[], templateId: string, maxFolders = 20000): Promise<ITicketUsingTemplate[]> {
	const wanted = templateId.trim().toLowerCase();
	const result: ITicketUsingTemplate[] = [];
	const seen = new Set<string>();
	let visited = 0;
	const walk = async (folder: URI, depth: number): Promise<void> => {
		if (depth > 12 || visited > maxFolders || seen.has(folder.toString())) {
			return;
		}
		seen.add(folder.toString());
		visited++;
		let children;
		try {
			children = (await fileService.resolve(folder)).children ?? [];
		} catch {
			return;
		}
		const agents = children.find(c => c.isDirectory && c.name === '.agents');
		if (agents) {
			const snapshot = await readTemplateSnapshot(fileService, folder);
			if (snapshot && snapshot.templateId.trim().toLowerCase() === wanted) {
				let ticketId = folder.path.split('/').filter(Boolean).pop() || '';
				let title = '';
				let status: string | undefined;
				try {
					const md = (await fileService.readFile(ticketMdUriOf(folder), { length: 8192 })).value.toString();
					ticketId = md.match(/^-\s*\*\*Ticket ID\*\*:\s*(.+)$/m)?.[1].trim() || ticketId;
					status = ticketStatusOf(md);
					const readme = URI.joinPath(folder, '.agents', 'README.md');
					if (await fileService.exists(readme)) {
						const text = (await fileService.readFile(readme, { length: 4096 })).value.toString();
						title = text.match(/^-\s*\*\*Title\*\*:\s*(.+)$/m)?.[1].trim() || text.match(/^#\s+(.+)$/m)?.[1].trim() || '';
					}
				} catch { /* listed with its folder name */ }
				result.push({ folder, ticketId, title, snapshot, ...(status ? { status } : {}) });
			}
		}
		for (const c of children) {
			if (c.isDirectory && !SKIPPED_DIRS.has(c.name) && !c.name.startsWith('.')) {
				await walk(c.resource, depth + 1);
			}
		}
	};
	for (const root of roots) {
		await walk(root, 0);
	}
	return result;
}
