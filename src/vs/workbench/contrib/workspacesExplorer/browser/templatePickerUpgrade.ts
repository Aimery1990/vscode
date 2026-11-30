/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ICustomField, ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { findTemplateLocations, ITemplateUpdateStep, normalizeTemplateFields, TemplateStepDecision, templateUpdateSteps, templateVersionOf, versionLabel } from '../../customModules/common/templateSnapshot.js';
import { applyNewTicketsChoice, INewTicketsChoiceResult, otherTemplateChanges, pickerHint, skipGlobalVersion, templateFromChoices } from '../../customModules/common/templateVersions.js';

/*
 * CI-84 (main entry point): in the "+" new-ticket type picker, a type whose global template is newer than this
 * workspace's copy shows a small hint ("New template version available (v4)"). Clicking that type opens the compare / merge panel
 * (templateMergePanel.ts) BEFORE the ticket is created:
 * - left: this workspace's template (v3), right: the new global version (v4), New / Modified / Deleted badges;
 * - "Merge All": new components merge in, modified ones take the new version, and for each deleted component the
 *   person chooses Keep or Remove (data is never deleted: existing tickets are not changed);
 * - per-change Apply / Skip (Keep / Remove) with "Apply Selected";
 * - "Not Now": create the ticket with the workspace template as it is;
 * - "Don't Remind Me for v4": `skippedGlobalVersion: 4` on the workspace copy (the hint comes back with v5).
 * After merging: "Update This Workspace" / "Update All Workspaces" / Cancel. The old copy is kept in Version History
 * first, the merged template is saved (basedOnGlobalVersion = 4) and the ticket creation goes on with it.
 * This file has no DOM: the panel is passed in (tests drive it directly).
 */

export type WorkspaceUpdateScope = 'thisWorkspace' | 'allWorkspaces';

export type MergePanelResult =
	| { readonly kind: 'merge'; readonly decisions: ReadonlyMap<string, TemplateStepDecision>; readonly scope: WorkspaceUpdateScope }
	| { readonly kind: 'notNow' }
	| { readonly kind: 'skipVersion' }
	| { readonly kind: 'cancel' };

export interface IMergePanelInput {
	readonly name: string;
	readonly workspaceVersion: number;
	readonly globalVersion: number;
	readonly workspaceFields: readonly ICustomField[];
	readonly globalFields: readonly ICustomField[];
	readonly steps: readonly ITemplateUpdateStep[];
	/** CI-90: other settings that differ (e.g. "statuses"); the merge takes them from the global version. */
	readonly otherChanges?: readonly string[];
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
export async function runPickerTemplateUpgrade(deps: IPickerUpgradeDeps, workspaceRoot: URI, typeId: string, panel: MergePanel): Promise<IPickerUpgradeResult> {
	const loc = await findTemplateLocations(deps.fileService, deps.globalTemplateDir, workspaceRoot, typeId);
	const global = loc.global?.module;
	const copy = loc.workspaceCopy;
	const hint = pickerHint(global, copy?.module);
	if (!global || !copy || !hint) {
		return { outcome: 'none' };
	}
	const workspaceFields = normalizeTemplateFields(copy.module);
	const globalFields = normalizeTemplateFields(global);
	const result = await panel({
		name: global.name || global.id, workspaceVersion: hint.workspaceVersion, globalVersion: hint.globalVersion,
		workspaceFields, globalFields, steps: templateUpdateSteps(workspaceFields, globalFields), otherChanges: otherTemplateChanges(copy.module, global)
	});
	switch (result.kind) {
		case 'notNow':
		case 'cancel':
			return { outcome: result.kind };
		case 'skipVersion':
			await skipGlobalVersion(deps.fileService, copy.uri, hint.globalVersion, hint.globalHash);
			return { outcome: 'skipped' };
	}
	const merged = templateFromChoices(global, workspaceFields, result.decisions);
	const written = await applyNewTicketsChoice(deps.fileService, result.scope, merged, deps.globalTemplateDir, copy.root, deps.allRoots);
	deps.notificationService.info(`"${global.name || global.id}" ${versionLabel(templateVersionOf(merged))} is now the template of ${written.written.length === 1 ? 'this workspace' : `${written.written.length} workspaces`}. The previous version is kept in Version History; existing tickets were not changed.`);
	return { outcome: 'merged', written, template: merged };
}
