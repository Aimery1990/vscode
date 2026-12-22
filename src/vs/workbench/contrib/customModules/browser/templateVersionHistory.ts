/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { findTemplateLocations, templateVersionOf, versionLabel } from '../common/templateSnapshot.js';
import { basedOnGlobalVersionOf, describeHistoryEntry, globalTemplateHistoryDir, ITemplateHistoryEntry, listTemplateHistory, listTemplateHistoryDir, restoreTemplateVersion, workspaceCopyFileOf } from '../common/templateVersions.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { parseTemplateYaml } from '../common/templateYaml.js';

/*
 * CI-84: "Version History" of a workspace's copy of a template: the versions kept before each overwrite (version, date,
 * the global version it was based on). "Use This Version" makes the chosen one the workspace copy again; the copy in
 * use is kept in the history first, so going back is always possible. Tickets are not changed (only new tickets and
 * comparisons use the workspace copy).
 */

export interface ITemplateVersionHistoryDeps {
	readonly fileService: IFileService;
	readonly quickInputService: IQuickInputService;
	readonly dialogService: IDialogService;
	readonly notificationService: INotificationService;
	readonly globalTemplateDir: URI;
}

interface IHistoryPick extends IQuickPickItem {
	readonly entry?: ITemplateHistoryEntry;
}

/** Restores `entry` as the workspace copy after confirmation. Returns true when restored. */
export async function confirmAndRestoreTemplateVersion(deps: ITemplateVersionHistoryDeps, workspaceRoot: URI, templateId: string, templateName: string, entry: ITemplateHistoryEntry): Promise<boolean> {
	const { result } = await deps.dialogService.prompt<boolean>({
		type: 'question',
		message: `Use ${versionLabel(entry.version)} of "${templateName}" in this workspace?`,
		detail: `New ${templateName} tickets in this workspace will use ${versionLabel(entry.version)} (saved ${entry.savedAt}). Existing tickets are not changed. The version in use now is kept in Version History.`,
		buttons: [{ label: 'Use This Version', run: () => true }],
		cancelButton: { label: 'Cancel', run: () => false }
	});
	if (!result) {
		return false;
	}
	const copyFile = await workspaceCopyFileOf(deps.fileService, deps.globalTemplateDir, workspaceRoot, templateId);
	await restoreTemplateVersion(deps.fileService, workspaceRoot, templateId, entry, copyFile);
	deps.notificationService.info(`This workspace now uses ${versionLabel(entry.version)} of "${templateName}". The previous version is kept in Version History.`);
	return true;
}

/** Lists the kept versions; picking one offers "Use This Version". Returns true when a version was restored. */
export async function showTemplateVersionHistory(deps: ITemplateVersionHistoryDeps, workspaceRoot: URI, templateId: string, templateName: string): Promise<boolean> {
	const entries = await listTemplateHistory(deps.fileService, workspaceRoot, templateId);
	const locations = await findTemplateLocations(deps.fileService, deps.globalTemplateDir, workspaceRoot, templateId);
	const copy = locations.workspaceCopy && locations.workspaceCopy.root.toString() === workspaceRoot.toString() ? locations.workspaceCopy.module : undefined;
	const current: IHistoryPick = copy
		? { label: `In use: ${versionLabel(templateVersionOf(copy))}`, description: `used in this workspace · based on global ${versionLabel(basedOnGlobalVersionOf(copy))}` }
		: { label: `In use: global ${versionLabel(templateVersionOf(locations.global?.module))}`, description: 'the global template' };
	if (entries.length === 0) {
		deps.notificationService.info(`No earlier versions of "${templateName}" are kept for this workspace yet. A version is kept each time this workspace moves to another version.`);
		return false;
	}
	const picked = await deps.quickInputService.pick<IHistoryPick>([
		current,
		{ type: 'separator', label: 'Kept versions (newest first)' },
		...entries.map(entry => ({ label: describeHistoryEntry(entry), description: entry.fileName, entry }))
	], {
		title: `Version History: "${templateName}" in this workspace`,
		placeHolder: 'Pick a version to use it again for new tickets in this workspace'
	});
	if (!picked?.entry) {
		return false;
	}
	return confirmAndRestoreTemplateVersion(deps, workspaceRoot, templateId, templateName, picked.entry);
}

/**
 * UI-203: "Version History" of the GLOBAL template (the designer only edits the global template): the versions kept in
 * the global history. "Use This Version" makes the chosen content the next global version through `saveAsNewVersion`
 * (an explicit save: the version in use goes to the history first, nothing is lost); workspaces then get the usual
 * "newer version" offer. Per-workspace versions are reached through "Used in" / Change Tickets to a Version.
 */
export async function showGlobalTemplateVersionHistory(deps: ITemplateVersionHistoryDeps, templateId: string, templateName: string, saveAsNewVersion: (content: ICustomModule) => Promise<void>): Promise<boolean> {
	const entries = await listTemplateHistoryDir(deps.fileService, globalTemplateHistoryDir(deps.globalTemplateDir, templateId), templateId);
	const global = (await findTemplateLocations(deps.fileService, deps.globalTemplateDir, undefined, templateId)).global?.module;
	if (entries.length === 0) {
		deps.notificationService.info(`No earlier versions of the global template "${templateName}" are kept yet. A version is kept each time "Save Module Schema" makes a new one.`);
		return false;
	}
	const picked = await deps.quickInputService.pick<IHistoryPick>([
		{ label: `In use: global ${versionLabel(templateVersionOf(global))}`, description: 'the global template' },
		{ type: 'separator', label: 'Kept versions (newest first)' },
		...entries.map(entry => ({ label: describeHistoryEntry(entry), description: entry.fileName, entry }))
	], {
		title: `Version History: global template "${templateName}"`,
		placeHolder: 'Pick a version to make it the global template again (as a new version)'
	});
	const entry = picked?.entry;
	if (!entry) {
		return false;
	}
	const next = templateVersionOf(global) + 1;
	const { result } = await deps.dialogService.prompt<boolean>({
		type: 'question',
		message: `Use ${versionLabel(entry.version)} of the global template "${templateName}" again?`,
		detail: `Its content (saved ${entry.savedAt}) becomes the global template as ${versionLabel(next)}. The version in use now (${versionLabel(templateVersionOf(global))}) is kept in Version History. Workspaces that use the template are offered the new version; existing tickets are not changed.`,
		buttons: [{ label: 'Use This Version', run: () => true }],
		cancelButton: { label: 'Cancel', run: () => false }
	});
	if (!result) {
		return false;
	}
	const content = parseTemplateYaml((await deps.fileService.readFile(entry.uri)).value.toString()) as ICustomModule;
	await saveAsNewVersion(content);
	deps.notificationService.info(`The global template "${templateName}" now has the content of ${versionLabel(entry.version)}. The previous version is kept in Version History.`);
	return true;
}
