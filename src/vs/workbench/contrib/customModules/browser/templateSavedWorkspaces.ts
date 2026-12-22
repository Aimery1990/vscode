/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { MergePanel, runWorkspaceCopyMerge } from '../../workspacesExplorer/browser/templatePickerUpgrade.js';
import { findWorkspaceTemplateCopies, IWorkspaceTemplateCopy, updateCopyToGlobal } from '../common/templateWorkspaceCopies.js';
import { versionLabel, templateVersionOf } from '../common/templateSnapshot.js';

/*
 * CI-93: after "Save Module Schema" made a new global version (CI-87: only an explicit save with a real change), the
 * designer shows "<name> v3 saved. Workspaces using this template:" with every workspace that has its own copy, none
 * checked. "Update Selected (n)": an unchanged copy takes the new version directly (the old one is kept in Version
 * History); a copy changed locally opens the merge panel for that workspace, one at a time. Unchecked workspaces stay as
 * they are (the "+" picker hint shows there later). No copy anywhere: a short message only. Auto-saves and the AI
 * template tools never show this (the hint handles those workspaces).
 */

export interface ISavedWorkspacesDeps {
	readonly fileService: IFileService;
	readonly notificationService: INotificationService;
	readonly globalTemplateDir: URI;
	readonly workspaces: readonly { readonly uri: URI; readonly name: string }[];
}

export type SavedWorkspacesPanel = (input: { readonly template: ICustomModule; readonly copies: readonly IWorkspaceTemplateCopy[] }) => Promise<readonly IWorkspaceTemplateCopy[] | undefined>;

export interface ISavedWorkspacesResult {
	readonly shown: boolean;
	readonly updated: string[];
	readonly merged: string[];
	readonly notMerged: string[];
}

/** "Saved as v3. No workspace uses an older version; new tickets use the new version." */
export function noCopiesMessage(global: ICustomModule): string {
	return `Saved as ${versionLabel(templateVersionOf(global))}. No workspace uses an older version; new tickets use the new version.`;
}

/** Updates the chosen copies: unchanged ones directly, changed ones through the merge panel (one at a time). */
export async function updateChosenCopies(deps: Pick<ISavedWorkspacesDeps, 'fileService' | 'notificationService' | 'globalTemplateDir'>, global: ICustomModule, chosen: readonly IWorkspaceTemplateCopy[], mergePanel: MergePanel): Promise<Omit<ISavedWorkspacesResult, 'shown'>> {
	const updated: string[] = [], merged: string[] = [], notMerged: string[] = [];
	for (const copy of chosen.filter(c => c.unchanged)) {
		await updateCopyToGlobal(deps.fileService, copy, global);
		updated.push(copy.label);
	}
	for (const copy of chosen.filter(c => !c.unchanged)) {
		const r = await runWorkspaceCopyMerge({ ...deps, allRoots: [] }, copy, global, copy.label, mergePanel);
		(r.outcome === 'merged' ? merged : notMerged).push(copy.label);
	}
	return { updated, merged, notMerged };
}

/** After an explicit save made `global` a new version: the list of workspaces with a copy, then the chosen updates. */
export async function offerWorkspaceUpdates(deps: ISavedWorkspacesDeps, global: ICustomModule, panel: SavedWorkspacesPanel, mergePanel: MergePanel): Promise<ISavedWorkspacesResult> {
	const copies = await findWorkspaceTemplateCopies(deps.fileService, deps.globalTemplateDir, deps.workspaces, global.id, global);
	if (copies.length === 0) {
		deps.notificationService.info(noCopiesMessage(global));
		return { shown: false, updated: [], merged: [], notMerged: [] };
	}
	const chosen = await panel({ template: global, copies });
	if (!chosen || chosen.length === 0) {
		return { shown: true, updated: [], merged: [], notMerged: [] };
	}
	const result = await updateChosenCopies(deps, global, chosen, mergePanel);
	const v = versionLabel(templateVersionOf(global));
	const parts = [
		...(result.updated.length ? [`Updated to ${v}: ${result.updated.join(', ')}.`] : []),
		...(result.merged.length ? [`Merged: ${result.merged.join(', ')}.`] : []),
		...(result.notMerged.length ? [`Not updated: ${result.notMerged.join(', ')} (the "+" picker will offer ${v} there).`] : [])
	];
	if (parts.length) {
		deps.notificationService.info(`"${global.name || global.id}" ${parts.join(' ')} Earlier versions are kept in Version History.`);
	}
	return { shown: true, ...result };
}
