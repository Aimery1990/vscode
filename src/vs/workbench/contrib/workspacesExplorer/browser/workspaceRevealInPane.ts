/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { WORKSPACE_PANE_VIEW_ID } from '../common/workspacesExplorer.js';
import { MainWorkspaceViewPane } from './workspacesExplorerPane.js';

/**
 * CI-113: shows the workspace card of `workspaceUri` in the Workspaces pane (selected, scrolled into view).
 * `open`: true opens the Workspaces view first (without focus); false only reveals when the pane already exists, so a
 * background registration never switches the side bar away from what the user is looking at.
 * Returns true when the card was revealed.
 */
export async function revealWorkspaceInPane(viewsService: IViewsService, workspaceUri: URI, open: boolean): Promise<boolean> {
	const pane = open
		? await viewsService.openView(WORKSPACE_PANE_VIEW_ID, false)
		: viewsService.getViewWithId(WORKSPACE_PANE_VIEW_ID);
	if (pane instanceof MainWorkspaceViewPane) {
		return pane.revealWorkspace(workspaceUri);
	}
	return false;
}

/**
 * UI-88: opens the Workspaces view (without focus) and shows the ticket folder or file `uri` in the tree, selected and
 * scrolled into view. Returns true when it was revealed.
 */
export async function revealResourceInPane(viewsService: IViewsService, uri: URI): Promise<boolean> {
	const pane = await viewsService.openView(WORKSPACE_PANE_VIEW_ID, false);
	if (pane instanceof MainWorkspaceViewPane) {
		return pane.revealResource(uri);
	}
	return false;
}
