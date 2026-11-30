/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { findTemplateLocations, normalizeTemplateFields, templateVersionOf, versionLabel } from '../../customModules/common/templateSnapshot.js';
import { applyNewTicketsChoice, INewTicketsChoiceResult, pickerHint, skipGlobalVersion, templateContentHash, writeWorkspaceTemplateCopy } from '../../customModules/common/templateVersions.js';
import { applyTemplateUpdate, DeletedItemChoice, ITemplateMergeRow, templateMergeRows } from '../../customModules/common/templateMergeRows.js';

/*
 * CI-84 (main entry point): in the "+" new-ticket type picker, a type whose global template is newer than this
 * workspace's copy shows a small hint ("New template version available (v4)"). Clicking that type opens the compare /
 * merge panel (templateMergePanel.ts) BEFORE the ticket is created. UI-61: the panel is a read-only, aligned comparison
 * of this workspace's template and the new version; the only choice is, for each component / status the new version
 * deleted, Hide (default) / Keep visible. "Update to vN" makes the workspace template the new version plus those
 * deleted items (nothing is removed; the old copy goes to Version History first, "Use This Version" rolls back);
 * "Not Now" creates the ticket with the workspace template as it is; "Don't Remind Me for v4" skips that version (CI-90:
 * and content). The scope (this workspace / all workspaces with a copy) is chosen on the panel. The old copy is kept in
 * Version History first, the result is saved (based on the global version and content, the left-out rows recorded)
 * and the ticket creation goes on with it.
 * This file has no DOM: the panel is passed in (tests drive it directly).
 */

export type WorkspaceUpdateScope = 'thisWorkspace' | 'allWorkspaces';

export type MergePanelResult =
	/** UI-61 "Update to vN": Hide / Keep visible for each deleted item (by row key; left out: Hide). */
	| { readonly kind: 'merge'; readonly deleted: ReadonlyMap<string, DeletedItemChoice>; readonly scope: WorkspaceUpdateScope }
	| { readonly kind: 'notNow' }
	| { readonly kind: 'skipVersion' }
	| { readonly kind: 'cancel' };

export interface IMergePanelInput {
	readonly name: string;
	readonly workspaceVersion: number;
	readonly globalVersion: number;
	/** This workspace's template and the new global version (both columns, with their statuses). */
	readonly workspaceTemplate: ICustomModule;
	readonly globalTemplate: ICustomModule;
	readonly workspaceFields: readonly ICustomField[];
	readonly globalFields: readonly ICustomField[];
	/** UI-57 / UI-61: every difference, one row each (shown aligned, read-only). */
	readonly rows: readonly ITemplateMergeRow[];
	/** CI-93: the workspace the merge is for (shown in the title); its scope is that workspace only. */
	readonly workspaceLabel?: string;
}

export type MergePanel = (input: IMergePanelInput) => Promise<MergePanelResult>;

export interface IPickerUpgradeDeps {
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	readonly globalTemplateDir: URI;
	/** Every workspace the app knows ("Update All Workspaces": the ones with a copy of the template). */
	readonly allRoots: readonly URI[];
}

export interface IPickerUpgradeResult {
	readonly outcome: 'none' | 'merged' | 'notNow' | 'skipped' | 'cancel';
	readonly written?: INewTicketsChoiceResult;
	readonly template?: ICustomModule;
}

/**
 * The type picker's upgrade: shows the panel when the hint applies, then saves what the person chose. Only the manual
 * new-ticket dialog calls this; automated creation never does.
 */
/**
 * CI-93: the merge panel for one workspace's copy (after "Save Module Schema" made a new global version), labelled with
 * the workspace; the result is written to that copy only (Version History keeps the old one).
 */
export async function runWorkspaceCopyMerge(deps: IPickerUpgradeDeps, copy: { readonly root: URI; readonly uri: URI; readonly module: ICustomModule }, global: ICustomModule, label: string, panel: MergePanel): Promise<IPickerUpgradeResult> {
	const rows = templateMergeRows(copy.module, global);
	const result = await panel({
		name: global.name || global.id, workspaceVersion: templateVersionOf(copy.module), globalVersion: templateVersionOf(global),
		workspaceTemplate: copy.module, globalTemplate: global,
		workspaceFields: normalizeTemplateFields(copy.module), globalFields: normalizeTemplateFields(global), rows, workspaceLabel: label
	});
	switch (result.kind) {
		case 'notNow':
		case 'cancel':
			return { outcome: result.kind };
		case 'skipVersion':
			await skipGlobalVersion(deps.fileService, copy.uri, templateVersionOf(global), templateContentHash(global));
			return { outcome: 'skipped' };
	}
	const merged = applyTemplateUpdate(copy.module, global, rows, result.deleted);
	await writeWorkspaceTemplateCopy(deps.fileService, copy.root, copy.uri, merged);
	return { outcome: 'merged', written: { written: [copy.uri], kept: [] }, template: merged };
}

export async function runPickerTemplateUpgrade(deps: IPickerUpgradeDeps, workspaceRoot: URI, typeId: string, panel: MergePanel): Promise<IPickerUpgradeResult> {
	const loc = await findTemplateLocations(deps.fileService, deps.globalTemplateDir, workspaceRoot, typeId);
	const global = loc.global?.module;
	const copy = loc.workspaceCopy;
	const hint = pickerHint(global, copy?.module);
	if (!global || !copy || !hint) {
		return { outcome: 'none' };
	}
	const rows = templateMergeRows(copy.module, global);
	const result = await panel({
		name: global.name || global.id, workspaceVersion: hint.workspaceVersion, globalVersion: hint.globalVersion,
		workspaceTemplate: copy.module, globalTemplate: global,
		workspaceFields: normalizeTemplateFields(copy.module), globalFields: normalizeTemplateFields(global), rows
	});
	switch (result.kind) {
		case 'notNow':
		case 'cancel':
			return { outcome: result.kind };
		case 'skipVersion':
			await skipGlobalVersion(deps.fileService, copy.uri, hint.globalVersion, hint.globalHash);
			return { outcome: 'skipped' };
	}
	const merged = applyTemplateUpdate(copy.module, global, rows, result.deleted);
	const written = await applyNewTicketsChoice(deps.fileService, result.scope, merged, deps.globalTemplateDir, copy.root, deps.allRoots);
	deps.notificationService.info(`"${global.name || global.id}" ${versionLabel(templateVersionOf(merged))} is now the template of ${written.written.length === 1 ? 'this workspace' : `${written.written.length} workspaces`}. The previous version is kept in Version History; existing tickets were not changed.`);
	return { outcome: 'merged', written, template: merged };
}
