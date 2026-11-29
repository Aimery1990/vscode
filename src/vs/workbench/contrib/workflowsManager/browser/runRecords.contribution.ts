/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { EditorExtensions } from '../../../common/editor.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { ITicketRunActivityService } from '../common/ticketRunActivity.js';
import { RECORDS_VIEW_ID, RunRecordsView } from './runRecordsView.js';
import { RunRecordEditor, RunRecordEditorInput } from './runRecordEditor.js';
import { TicketRunActivityService } from './ticketRunActivityService.js';

/**
 * UI-50 / UI-51: the live run service, the "Records" view container (activity bar, a clock icon: it looks back at what
 * ran, nothing runs from it) and the read-only run record tab. Workflow runs are recorded by the workflow engine itself
 * (WorkflowExecutionService creates a WorkflowRunRecorder).
 */

export const RECORDS_VIEWLET_ID = 'workbench.view.anyagentRecords';

registerSingleton(ITicketRunActivityService, TicketRunActivityService, InstantiationType.Delayed);

const recordsIcon = registerIcon('anyagent-records-view-icon', Codicon.history, localize('anyagentRecordsIcon', "View icon of the Records view."));

// order -0.5: second in the Activity Bar, right after Workspaces (-1) and before Explorer (0)
const recordsContainer: ViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: RECORDS_VIEWLET_ID,
	title: localize2('anyagentRecords', "Records"),
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [RECORDS_VIEWLET_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: 'workbench.anyagentRecords.views.state',
	icon: recordsIcon,
	hideIfEmpty: false,
	order: -0.5,
	openCommandActionDescriptor: {
		id: RECORDS_VIEWLET_ID,
		title: localize2('anyagentRecords', "Records"),
		mnemonicTitle: localize({ key: 'miViewAnyagentRecords', comment: ['&& denotes a mnemonic'] }, "&&Records"),
		order: -0.5
	}
}, ViewContainerLocation.Sidebar, { isDefault: true });

Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
	id: RECORDS_VIEW_ID,
	name: localize2('anyagentRecordsView', "Records"),
	ctorDescriptor: new SyncDescriptor(RunRecordsView),
	order: 1,
	canToggleVisibility: false,
	canMoveView: true,
	containerIcon: recordsIcon
}], recordsContainer);

Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(RunRecordEditor, RunRecordEditor.ID, localize('anyagentRunRecordEditor', "Run Record")),
	[new SyncDescriptor(RunRecordEditorInput)]
);
