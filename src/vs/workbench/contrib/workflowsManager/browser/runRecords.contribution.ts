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
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { whenAnyAgentWriteAllowed } from '../../accountManagement/common/anyagentIdentity.js';
import { hasCurrentAnyAgentAccount, whenAnyAgentAccountFolderReady } from '../../customModules/common/anyagentAccountData.js';
import { getAnyAgentBaseFolder, getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { moveRunHistoryIntoTickets } from '../common/runHistoryMove.js';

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

/**
 * CI-199 (ANYAG-0865): once, after the signed-in account and its folder are settled, the account's run history and
 * workflow history move into the tickets they belong to (common/runHistoryMove.ts; a backup is made first).
 */
class RunHistoryMoveContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentRunHistoryMove';

	constructor(
		@IFileService fileService: IFileService,
		@IStorageService storageService: IStorageService,
		@IPathService pathService: IPathService,
		@ITicketRunActivityService activity: ITicketRunActivityService,
		@ILogService logService: ILogService
	) {
		super();
		void (async () => {
			await whenAnyAgentWriteAllowed();
			await whenAnyAgentAccountFolderReady();
			if (!hasCurrentAnyAgentAccount(storageService)) {
				return;
			}
			const home = pathService.userHome({ preferLocal: true });
			const accountDir = getAnyAgentGlobalFolders(storageService, home).root;
			const r = await moveRunHistoryIntoTickets(fileService, getAnyAgentBaseFolder(storageService, home), accountDir);
			if (r.nothing) {
				return;
			}
			logService.info(`[RunHistory] CI-199: moved ${r.moved} run(s) into ${r.tickets} ticket(s) (${r.already} were there already, ${r.droppedGone} of tickets that no longer exist were left in the backup), added ${r.workflowRunsAdded} workflow run(s) to the tickets' workflow_runs.json (${r.workflowFilesDropped} old copies of tickets that no longer exist left in the backup); backup: ${r.backup?.fsPath}; removed: ${r.removed.join(', ') || 'nothing'}${r.problem ? `; kept the old folders because ${r.problem}` : ''}`);
			if (activity instanceof TicketRunActivityService) {
				activity.historyChanged();
			}
		})().catch(err => logService.warn('[RunHistory] CI-199: moving the run history into the tickets failed (the old folders stay; the next start tries again)', err));
	}
}

registerWorkbenchContribution2(RunHistoryMoveContribution.ID, RunHistoryMoveContribution, WorkbenchPhase.Eventually);
