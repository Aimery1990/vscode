/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, getWindow } from '../../../../base/browser/dom.js';
import { drawKeeping } from '../../workspacesExplorer/browser/keepBoard.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { IntervalTimer } from '../../../../base/common/async.js';
import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { Action } from '../../../../base/common/actions.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { appendTicketIdChip, appendTicketRunningChip, appendTicketStatusChip, appendTicketTypeIcon, buildCustomModulesVisualMap, CustomModulesVisualMap, resolveTicketTypeVisual } from '../../workspacesExplorer/browser/ticketRowVisuals.js';
import { readTicketStatus } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { CanonicalStatusCategory, IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { canonicalTreeKey } from '../../workspacesExplorer/common/ticketSearch.js';
import { REVEAL_TICKET_COMMAND_ID } from '../../workspacesExplorer/common/ticketReveal.js';
import { buildRecentTickets, describeRecentTime, describeRecentTimeTooltip, groupRecentTickets, IRecentTicket, IRecentTicketsResult, isLastRunFileRecord, RECENT_TICKETS_MAX_AGE_DAYS, RECENT_TICKETS_PAGE, recentTicketRunRecord } from '../common/recentTickets.js';
import { ILiveTicketRun, ITicketRunActivityService, liveRunChipInput } from '../common/ticketRunActivity.js';
import { describeRunRecordBy, describeRunRecordChecks, describeRunRecordOutcome, describeRunRecordTicketResult, formatAbsoluteRunTime, formatRelativeRunTime, formatRunDuration, groupRunHistory, IRunHistoryTicketGroup, IRunHistoryWorkspaceGroup, isRunInProgress, isRunInterrupted, ITicketRunRecord, RUN_DETAIL_TRUNCATION_TEXT, RUN_HISTORY_RETENTION_TEXT, RunHistoryFilter, runRecordDurationMs, TicketRunOutcome } from '../common/ticketRunHistory.js';
import { RUN_TICKET_COMMAND_ID, RUN_TICKET_WITH_CHILDREN_COMMAND_ID } from './runTicketCommands.js';
import { RunRecordEditorInput } from './runRecordEditor.js';
import { openSubWorkflowTicketCanvas } from './subWorkflowLiveView.js';
import { WorkflowEditorInput } from './workflowEditorInput.js';
import { describeRunFolder, runFolderNameOf } from '../common/workflowRunFolder.js';

/**
 * UI-51: the "Records" view (activity bar, clock icon): looking back at what ran. Nothing runs from here except the
 * right-click "Run Ticket" items. Two sections, "Running now" (live, with the Running chip of UI-50) and "Recent
 * runs" (newest first), grouped by workspace with collapsible headers like the Workspaces tree. A ticket row is the
 * ticket's latest run (tree visuals: type icon, title, status chip, ID chip; then the outcome, Check result for tickets
 * with Checks, who ran it, when and how long); its expander lists every kept run #n, newest first, each opening its
 * own read-only record. Workflow runs are listed the same way, with their Sub-Workflow runs under them.
 */

export const RECORDS_VIEW_ID = 'workbench.view.anyagentRecords.list';

const STYLE = `
.anyag-rec { display: flex; flex-direction: column; gap: 8px; padding: 6px 10px 12px; box-sizing: border-box; height: 100%; overflow: auto; font-size: 11px; color: var(--vscode-foreground); }
.anyag-rec-toolbar { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.anyag-rec-filters { display: inline-flex; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); border-radius: 4px; overflow: hidden; }
.anyag-rec-filter { border: none; background: transparent; color: var(--vscode-foreground); font: inherit; font-size: 11px; padding: 2px 9px; cursor: pointer; }
.anyag-rec-filter + .anyag-rec-filter { border-left: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); }
.anyag-rec-filter:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-rec-filter[aria-pressed="true"] { background: var(--vscode-inputOption-activeBackground, var(--vscode-button-background)); color: var(--vscode-inputOption-activeForeground, var(--vscode-button-foreground)); }
.anyag-rec-grow { flex: 1 1 auto; }
.anyag-rec-clear { display: inline-flex; align-items: center; gap: 4px; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font: inherit; font-size: 11px; padding: 2px 8px; border-radius: 4px; cursor: pointer; }
.anyag-rec-clear:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-rec-clear:disabled { opacity: 0.5; cursor: default; }
.anyag-rec-section { display: flex; flex-direction: column; gap: 5px; }
.anyag-rec-section-title { display: flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); margin-top: 4px; }
.anyag-rec-count { font-weight: 400; text-transform: none; letter-spacing: 0; padding: 0 5px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 9.5px; line-height: 14px; }
.anyag-rec-ws { border-radius: 6px; background: rgba(128, 128, 128, 0.05); border: 1px solid rgba(128, 128, 128, 0.16); overflow: hidden; }
.anyag-rec-ws-header { display: flex; align-items: center; gap: 6px; padding: 6px 8px; cursor: pointer; min-width: 0; }
.anyag-rec-ws-header:hover { background: var(--vscode-list-hoverBackground); }
.anyag-rec-ws-name { font-weight: 600; font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; min-width: 0; }
.anyag-rec-ws-body { display: flex; flex-direction: column; padding: 0 4px 4px; }
.anyag-rec-ticket { display: flex; flex-direction: column; border-radius: 4px; padding: 3px 4px; cursor: pointer; min-width: 0; }
.anyag-rec-ticket:hover { background: var(--vscode-list-hoverBackground); }
.anyag-rec-ticket:focus-visible, .anyag-rec-run:focus-visible, .anyag-rec-filter:focus-visible, .anyag-rec-clear:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-rec-line { display: flex; align-items: center; gap: 5px; min-width: 0; }
.anyag-rec-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.anyag-rec-sub { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding-left: 33px; color: var(--vscode-descriptionForeground); font-size: 10.5px; line-height: 15px; min-width: 0; }
.anyag-rec-chev { display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border: none; padding: 0; background: none; color: inherit; opacity: 0.65; cursor: pointer; font-size: 11px; flex-shrink: 0; border-radius: 3px; }
.anyag-rec-chev:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
.anyag-rec-outcome { display: inline-flex; align-items: center; gap: 3px; white-space: nowrap; }
.anyag-rec-outcome .codicon { font-size: 11px; color: inherit; }
.anyag-rec-outcome.succeeded { color: var(--vscode-foreground); }
.anyag-rec-outcome.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-rec-outcome.waiting, .anyag-rec-outcome.interrupted { color: var(--vscode-editorWarning-foreground, #d97706); }
.anyag-rec-outcome.stopped { color: var(--vscode-descriptionForeground); }
.anyag-rec-outcome.running { color: var(--vscode-progressBar-background, #0e70c0); }
.anyag-rec-ticket-result { white-space: nowrap; }
.anyag-rec-ticket-result.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-rec-checks { white-space: nowrap; padding: 0 5px; border-radius: 6px; border: 1px solid currentColor; line-height: 13px; font-size: 10px; }
.anyag-rec-checks.passed { color: var(--vscode-testing-iconPassed, #22c55e); }
.anyag-rec-checks.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-rec-checks.partial { color: var(--vscode-descriptionForeground); }
.anyag-rec-by::before, .anyag-rec-when::before, .anyag-rec-duration::before { content: '·'; margin-right: 6px; opacity: 0.6; }
.anyag-rec-sub, .anyag-rec-run { column-gap: 6px; row-gap: 0; }
.anyag-rec-num { font-variant-numeric: tabular-nums; font-weight: 600; color: var(--vscode-foreground); }
.anyag-rec-runs { display: flex; flex-direction: column; gap: 1px; margin: 2px 0 2px 33px; border-left: 1px solid var(--vscode-tree-indentGuidesStroke, rgba(128, 128, 128, 0.35)); padding-left: 6px; }
.anyag-rec-run { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 2px 4px; border-radius: 3px; cursor: pointer; color: var(--vscode-descriptionForeground); font-size: 10.5px; }
.anyag-rec-run:hover { background: var(--vscode-list-hoverBackground); color: var(--vscode-foreground); }
.anyag-rec-run.child { margin-left: 14px; }
.anyag-rec-chev-space { display: inline-block; width: 14px; flex-shrink: 0; }
.anyag-rec-actor::before { content: '·'; margin-right: 6px; opacity: 0.6; }
.anyag-rec-lastrun { display: flex; flex-basis: 100%; align-items: center; flex-wrap: wrap; column-gap: 6px; min-width: 0; }
.anyag-rec-changed { white-space: nowrap; }
.anyag-rec-more { align-self: flex-start; }
.anyag-rec-empty, .anyag-rec-help { color: var(--vscode-descriptionForeground); line-height: 1.5; font-size: 10.5px; }
.anyag-rec-empty { padding: 4px 2px; }
.anyag-rec-folder { display: inline-flex; align-items: center; gap: 3px; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font: inherit; font-size: 10px; line-height: 14px; padding: 0 6px; border-radius: 4px; cursor: pointer; white-space: nowrap; }
.anyag-rec-folder:hover { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-rec-folder:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-rec-folder .codicon { font-size: 11px; }
.anyag-rec-help { margin-top: auto; padding-top: 6px; border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2)); }
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

const OUTCOME_ICONS: { readonly [o in TicketRunOutcome | 'interrupted']: ThemeIcon } = {
	running: ThemeIcon.modify(Codicon.loading, 'spin'),
	waiting: Codicon.person,
	succeeded: Codicon.check,
	failed: Codicon.error,
	stopped: Codicon.debugStop,
	interrupted: Codicon.warning
};

/** UI-67: the run filters, and "Recent" (recently created or updated tickets, not runs). */
type RecordsTab = RunHistoryFilter | 'recent';

const FILTERS: readonly { readonly id: RecordsTab; readonly label: string; readonly tooltip: string }[] = [
	{ id: 'all', label: 'All', tooltip: 'Show running and recent runs' },
	{ id: 'running', label: 'Running', tooltip: 'Show only the runs in progress' },
	{ id: 'failed', label: 'Failed', tooltip: 'Show only tickets whose latest run failed' },
	{ id: 'recent', label: 'Recent', tooltip: 'Recently created or updated tickets' }
];

/** The Workspaces tree's "Show Removed Tickets" switch (profile storage). */
const SHOW_REMOVED_STORAGE_KEY = 'anyagent.workspacesExplorer.showRemovedItems';

interface ITicketStatusInfo {
	readonly status?: string;
	readonly category?: CanonicalStatusCategory;
}

export class RunRecordsView extends ViewPane {
	private _root: HTMLElement | undefined;
	private _filter: RecordsTab = 'all';
	/** UI-67: the Recent tab's tickets (undefined until first filled), its size and fill time. */
	private _recent: IRecentTicketsResult | undefined;
	private _recentLimit = RECENT_TICKETS_PAGE;
	private _recentSeq = 0;
	private _recentStale = true;
	private _recentFillMs: number | undefined;
	private _records: readonly ITicketRunRecord[] = [];
	private _loaded = false;
	private _loadSeq = 0;
	private readonly _collapsedWorkspaces = new Set<string>();
	private readonly _expandedTickets = new Set<string>();
	private readonly _statusByTicket = new Map<string, ITicketStatusInfo>();
	private readonly _statusOutdated = new Set<string>();
	private readonly _visualsByWorkspace = new Map<string, CustomModulesVisualMap>();
	private readonly _tick = this._register(new IntervalTimer());
	private _ticking = false;
	/** Durations of runs in progress, updated every second without re-rendering. */
	private _liveDurations: { readonly el: HTMLElement; readonly record: ITicketRunRecord }[] = [];
	private _renderTimer: ReturnType<typeof setTimeout> | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ITicketRunActivityService private readonly _activity: ITicketRunActivityService,
		@IWorkspacesExplorerService private readonly _explorer: IWorkspacesExplorerService,
		@ICustomModulesService private readonly _customModules: ICustomModulesService,
		@IFileService private readonly _fileService: IFileService,
		@IEditorService private readonly _editorService: IEditorService,
		@ICommandService private readonly _commandService: ICommandService,
		@IDialogService private readonly _dialogService: IDialogService,
		@IStorageService private readonly _storageService: IStorageService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(this._activity.onDidChangeHistory(() => this._load()));
		this._register(this._activity.onDidChangeRunState(e => {
			if (e.state === 'ended') {
				this._statusOutdated.add(e.ticketUri);
			}
			this._scheduleRender();
		}));
		this._register(this._explorer.onDidChangeWorkspaces(e => {
			// UI-265: only the tickets that changed are read again; their chips stay until then
			const changed = e?.tickets && new Set(e.tickets.map(t => canonicalTreeKey(t)));
			for (const path of this._statusByTicket.keys()) {
				if (!changed || changed.has(canonicalTreeKey(path))) {
					this._statusOutdated.add(path);
				}
			}
			// UI-67: ticket.md / last_run.json changes (watcher) refresh the Recent tab from the re-assembled summaries
			this._recentStale = true;
			if (this.isBodyVisible()) {
				this._load();
			}
		}));
		this._register(this._storageService.onDidChangeValue(StorageScope.PROFILE, SHOW_REMOVED_STORAGE_KEY, this._store)(() => {
			this._recentStale = true;
			if (this._filter === 'recent') {
				void this._loadRecent();
			}
		}));
		this._register(this.onDidChangeBodyVisibility(visible => { if (visible) { this._load(); } }));
		this._register({ dispose: () => { if (this._renderTimer) { clearTimeout(this._renderTimer); } } });
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		ensureStyle();
		this._root = append(container, $('div.anyag-rec', { role: 'region', 'aria-label': 'Records' }));
		this._render();
		this._load();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		if (this._root) {
			this._root.style.height = `${height}px`;
		}
	}

	private _scheduleRender(): void {
		if (this._renderTimer) {
			return;
		}
		this._renderTimer = setTimeout(() => {
			this._renderTimer = undefined;
			this._render();
		}, 80);
	}

	private async _load(): Promise<void> {
		const seq = ++this._loadSeq;
		let records: readonly ITicketRunRecord[] = [];
		try {
			records = await this._activity.getHistory();
		} catch {
			records = [];
		}
		// statuses and type visuals of the tickets shown (read once per ticket / workspace)
		await Promise.all([...new Set(records.map(r => r.ticketPath))].filter(p => !this._statusByTicket.has(p) || this._statusOutdated.has(p)).map(p => this._loadStatus(p)));
		await Promise.all([...new Set(records.map(r => r.workspace || ''))].filter(w => w && !this._visualsByWorkspace.has(w)).map(async w => {
			try {
				this._visualsByWorkspace.set(w, buildCustomModulesVisualMap(await this._customModules.getCustomModules(URI.parse(w))));
			} catch {
				this._visualsByWorkspace.set(w, buildCustomModulesVisualMap([]));
			}
		}));
		if (seq !== this._loadSeq) {
			return;
		}
		this._records = records;
		this._loaded = true;
		this._render();
		if (this._filter === 'recent' && this._recentStale && this.isBodyVisible()) {
			void this._loadRecent();
		}
	}

	/**
	 * UI-67: fills the Recent tab from the ticket search index (the Workspaces tree's cached sub-tree summaries: only
	 * the levels the watcher invalidated are read again). Only while the tab is shown.
	 */
	private async _loadRecent(): Promise<void> {
		const seq = ++this._recentSeq;
		this._recentStale = false;
		const t0 = Date.now();
		let entries;
		try {
			entries = (await this._explorer.getTicketSearchIndex()).entries;
		} catch {
			entries = [];
		}
		const includeRemoved = this._storageService.getBoolean(SHOW_REMOVED_STORAGE_KEY, StorageScope.PROFILE, false);
		const recent = buildRecentTickets(entries, { now: Date.now(), includeRemoved, limit: this._recentLimit });
		await Promise.all([...new Set(recent.tickets.map(t => t.entry.workspaceResource.toString()))].filter(w => !this._visualsByWorkspace.has(w)).map(async w => {
			try {
				this._visualsByWorkspace.set(w, buildCustomModulesVisualMap(await this._customModules.getCustomModules(URI.parse(w))));
			} catch {
				this._visualsByWorkspace.set(w, buildCustomModulesVisualMap([]));
			}
		}));
		if (seq !== this._recentSeq) {
			return;
		}
		this._recent = recent;
		if (this._recentFillMs === undefined) {
			this._recentFillMs = Date.now() - t0;
		}
		this._render();
	}

	private async _loadStatus(ticketPath: string): Promise<void> {
		this._statusOutdated.delete(ticketPath);
		try {
			const uri = URI.parse(ticketPath);
			const text = (await this._fileService.readFile(URI.joinPath(uri, '.agents', 'ticket.md'), { length: 16384 })).value.toString();
			const status = readTicketStatus(text);
			let category: CanonicalStatusCategory | undefined;
			if (status) {
				try {
					category = (await this._explorer.getStatusInfoForTicket(uri)).getCategory(status);
				} catch {
					category = undefined;
				}
			}
			this._statusByTicket.set(ticketPath, { status, category });
		} catch {
			this._statusByTicket.set(ticketPath, {});
		}
	}

	/** The history plus live runs whose start record is not written yet. */
	private _allRecords(): ITicketRunRecord[] {
		const known = new Set(this._records.map(r => r.id));
		const pending: ITicketRunRecord[] = this._activity.getLiveRuns().filter(l => !known.has(l.runId)).map(l => ({
			id: l.runId, kind: l.kind, ticketPath: l.ticketUri, workspace: l.workspace, ticketId: l.ticketId, title: l.title, type: l.type,
			startedAt: new Date(l.startedAt).toISOString(), outcome: l.state, runBy: l.runBy, runByName: l.runByName, batchId: l.batchId, parentRunId: l.parentRunId
		}));
		return [...this._records, ...pending];
	}

	/** UI-265: what did not change stays the very element it is. */
	private _render(): void {
		if (this._root) {
			this._liveDurations = [];
			const onScreen = drawKeeping(this._root, next => this._draw(next));
			this._liveDurations = this._liveDurations.map(({ el, record }) => ({ el: onScreen(el), record }));
		}
	}

	private _draw(root: HTMLElement): void {
		const now = Date.now();
		const all = this._allRecords();
		const isLive = (r: ITicketRunRecord) => this._activity.isLive(r.id);
		const sections = groupRunHistory(all, { filter: this._filter === 'recent' ? 'all' : this._filter, isLive, now });

		// toolbar: filter (text labels) and Clear history
		const toolbar = append(root, $('div.anyag-rec-toolbar'));
		const filters = append(toolbar, $('div.anyag-rec-filters', { role: 'group', 'aria-label': 'Filter runs' }));
		for (const f of FILTERS) {
			const b = append(filters, $<HTMLButtonElement>('button.anyag-rec-filter', { type: 'button', title: f.tooltip, 'aria-pressed': String(this._filter === f.id), 'data-filter': f.id }, f.label));
			b.onclick = () => {
				this._filter = f.id;
				this._render();
				if (f.id === 'recent' && (this._recentStale || !this._recent)) {
					void this._loadRecent();
				}
			};
		}
		append(toolbar, $('span.anyag-rec-grow'));
		const finished = all.filter(r => !isRunInProgress(r) || isRunInterrupted(r, isLive, now)).length;
		const clear = append(toolbar, $<HTMLButtonElement>('button.anyag-rec-clear', { type: 'button', title: 'Delete the recorded runs (runs in progress are kept)' }));
		append(clear, $('span' + ThemeIcon.asCSSSelector(Codicon.clearAll), { 'aria-hidden': 'true' }));
		append(clear, $('span', undefined, 'Clear history'));
		clear.disabled = finished === 0;
		// UI-67: the Recent tab lists tickets, not runs
		clear.style.display = this._filter === 'recent' ? 'none' : '';
		clear.onclick = () => { void this._clearHistory(finished); };

		if (this._filter === 'recent') {
			this._renderRecent(root, all, now, isLive);
		} else if (!this._loaded) {
			append(root, $('div.anyag-rec-empty', undefined, 'Loading runs…'));
		} else if (all.length === 0) {
			append(root, $('div.anyag-rec-empty.anyag-rec-empty-state', undefined, 'No runs recorded yet. Every ticket and workflow run appears here, from the Run button, the tree menu, a workflow, the AI or the command line.'));
		} else {
			if (this._filter !== 'failed') {
				this._renderSection(root, 'running', 'Running now', sections.running, sections.childrenOf, now, isLive, 'Nothing is running.');
			}
			if (this._filter !== 'running') {
				this._renderSection(root, 'recent', 'Recent runs', sections.recent, sections.childrenOf, now, isLive, this._filter === 'failed' ? 'No ticket\'s latest run failed.' : 'No finished runs yet.');
			}
		}
		append(root, $('div.anyag-rec-help', undefined, this._filter === 'recent'
			? `Tickets created or updated in the last ${RECENT_TICKETS_MAX_AGE_DAYS} days (Created At / Last Updated At of the ticket), newest first. The run part shows the ticket's last run. Click a ticket to open it.`
			: `${RUN_HISTORY_RETENTION_TEXT} ${RUN_DETAIL_TRUNCATION_TEXT} Click a ticket to open it, or a run #n to see what happened in that run.`));
		if (sections.running.length > 0) {
			this._startTick();
		} else {
			this._stopTick();
		}
	}

	/**
	 * UI-67: the Recent tab: tickets created or updated in the last 30 days, newest first, grouped by workspace like the
	 * run sections. A row looks like a run row (type icon, title, status chip, ID chip); its second line says when it
	 * was created / updated and by whom, then its last run (as the run rows show it) when it ran.
	 */
	private _renderRecent(root: HTMLElement, all: readonly ITicketRunRecord[], now: number, isLive: (r: ITicketRunRecord) => boolean): void {
		const recent = this._recent;
		const section = append(root, $('div.anyag-rec-section.anyag-rec-recent-tickets', { 'data-section': 'recent-tickets', ...(this._recentFillMs !== undefined ? { 'data-fill-ms': String(this._recentFillMs) } : {}) }));
		const head = append(section, $('div.anyag-rec-section-title', { role: 'heading', 'aria-level': '3' }));
		append(head, $('span', undefined, 'Recently created or updated'));
		if (!recent) {
			append(section, $('div.anyag-rec-empty', undefined, 'Loading tickets…'));
			return;
		}
		const count = recent.tickets.length;
		append(head, $('span.anyag-rec-count', { title: `${count} ticket${count === 1 ? '' : 's'}` }, String(count)));
		if (count === 0) {
			append(section, $('div.anyag-rec-empty.anyag-rec-empty-state', undefined, `No ticket was created or updated in the last ${RECENT_TICKETS_MAX_AGE_DAYS} days.`));
			return;
		}
		// the latest history record of each ticket (the same run facts as the run rows)
		const latestRun = new Map<string, ITicketRunRecord>();
		for (const r of all) {
			if (r.parentRunId) {
				continue;
			}
			const k = canonicalTreeKey(r.ticketPath);
			const prev = latestRun.get(k);
			if (!prev || (Date.parse(r.startedAt) || 0) > (Date.parse(prev.startedAt) || 0)) {
				latestRun.set(k, r);
			}
		}
		for (const g of groupRecentTickets(recent.tickets)) {
			const wsKey = `recent-tickets:${g.workspaceKey}`;
			const collapsed = this._collapsedWorkspaces.has(wsKey);
			const card = append(section, $('div.anyag-rec-ws', { 'data-workspace': g.name }));
			const header = append(card, $('div.anyag-rec-ws-header', { role: 'button', tabindex: '0', 'aria-expanded': String(!collapsed), title: `${g.name} - ${URI.parse(g.workspace).fsPath}` }));
			append(header, $('span' + ThemeIcon.asCSSSelector(collapsed ? Codicon.chevronRight : Codicon.chevronDown), { style: 'opacity: 0.6; font-size: 11px;', 'aria-hidden': 'true' }));
			append(header, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder), { style: 'color: #38bdf8; flex-shrink: 0;', 'aria-hidden': 'true' }));
			append(header, $('span.anyag-rec-ws-name', undefined, g.name));
			append(header, $('span.anyag-rec-count', undefined, String(g.tickets.length)));
			const toggle = () => {
				if (!this._collapsedWorkspaces.delete(wsKey)) {
					this._collapsedWorkspaces.add(wsKey);
				}
				this._render();
			};
			header.onclick = toggle;
			header.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
			if (collapsed) {
				continue;
			}
			const body = append(card, $('div.anyag-rec-ws-body'));
			for (const t of g.tickets) {
				this._renderRecentTicket(body, t, latestRun.get(t.entry.key), now, isLive, this._visualsByWorkspace.get(g.workspace));
			}
		}
		if (recent.more > 0) {
			const more = append(section, $<HTMLButtonElement>('button.anyag-rec-clear.anyag-rec-more', { type: 'button', title: `Show ${Math.min(recent.more, RECENT_TICKETS_PAGE)} more of the ${recent.more} older tickets of the last ${RECENT_TICKETS_MAX_AGE_DAYS} days` }));
			append(more, $('span' + ThemeIcon.asCSSSelector(Codicon.unfold), { 'aria-hidden': 'true' }));
			append(more, $('span', undefined, `Show more (${recent.more})`));
			more.onclick = () => {
				this._recentLimit += RECENT_TICKETS_PAGE;
				void this._loadRecent();
			};
		}
	}

	private _renderRecentTicket(body: HTMLElement, t: IRecentTicket, historyRecord: ITicketRunRecord | undefined, now: number, isLive: (r: ITicketRunRecord) => boolean, visuals: CustomModulesVisualMap | undefined): void {
		const e = t.entry;
		const ticketPath = e.resource.toString();
		const row = append(body, $('div.anyag-rec-ticket', { role: 'treeitem', tabindex: '0', 'data-ticket-id': e.ticketId, 'data-recent-kind': t.kind, 'data-at': String(t.at), title: `Open ${e.ticketId}${e.title ? ` ${e.title}` : ''}` }));
		const line = append(row, $('div.anyag-rec-line'));
		append(line, $('span.anyag-rec-chev-space', { 'aria-hidden': 'true' }));
		const visual = resolveTicketTypeVisual(e.type, visuals);
		appendTicketTypeIcon(line, visual).title = visual.badgeText;
		append(line, $('span.anyag-rec-title', undefined, e.title || e.ticketId));
		const live = this._activity.getLiveRun(ticketPath);
		if (live) {
			appendTicketRunningChip(line, liveRunChipInput(live));
		} else if (e.status) {
			appendTicketStatusChip(line, e.status, e.category ?? 'Todo');
		}
		appendTicketIdChip(line, visual, e.ticketId);

		const sub = append(row, $('div.anyag-rec-sub'));
		append(sub, $('span.anyag-rec-changed', { title: describeRecentTimeTooltip(t), 'data-kind': t.kind }, describeRecentTime(t, now)));
		if (t.actor) {
			append(sub, $('span.anyag-rec-actor', { title: `${t.kind === 'created' ? 'Created' : 'Last updated'} by ${t.actor}` }, t.actor));
		}
		const run = recentTicketRunRecord(e, historyRecord);
		if (run) {
			const part = append(sub, $('span.anyag-rec-lastrun', { title: 'Last run' }));
			this._appendRunFacts(part, run, now, isLive, live, true);
		}

		const open = () => this._openTicket(ticketPath, e.ticketId, e.type, run?.kind);
		row.onclick = () => { void open(); };
		row.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); void open(); } };
		row.oncontextmenu = ev => {
			ev.preventDefault();
			ev.stopPropagation();
			const uri = e.resource;
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: ev.clientX, y: ev.clientY }),
				getActions: () => this._ticketRowActions(uri, e.ticketId)
			});
		};
	}

	/** The right-click menu of a ticket row (Recent and run history rows alike). */
	private _ticketRowActions(uri: URI, ticketId: string): Action[] {
		return [
			new Action('records.runTicket', 'Run Ticket', ThemeIcon.asClassName(Codicon.play), true, () => this._commandService.executeCommand(RUN_TICKET_COMMAND_ID, uri, ticketId)),
			new Action('records.runTicketWithChildren', 'Run Ticket and Its Children', ThemeIcon.asClassName(Codicon.runAll), true, () => this._commandService.executeCommand(RUN_TICKET_WITH_CHILDREN_COMMAND_ID, uri, ticketId)),
			// UI-93: by the ticket folder of the record (IDs can repeat across workspaces)
			new Action('records.showInWorkspace', 'Show in Workspace', ThemeIcon.asClassName(Codicon.target), true, () => this._commandService.executeCommand(REVEAL_TICKET_COMMAND_ID, uri, ticketId))
		];
	}

	private _startTick(): void {
		if (!this._ticking) {
			this._ticking = true;
			this._tick.cancelAndSet(() => {
				const now = Date.now();
				for (const d of this._liveDurations) {
					d.el.textContent = formatRunDuration(runRecordDurationMs(d.record, now));
				}
			}, 1000, this._root ? getWindow(this._root) : mainWindow);
		}
	}

	private _stopTick(): void {
		if (this._ticking) {
			this._ticking = false;
			this._tick.cancel();
		}
	}

	private _renderSection(root: HTMLElement, id: 'running' | 'recent', title: string, groups: readonly IRunHistoryWorkspaceGroup[], childrenOf: ReadonlyMap<string, readonly ITicketRunRecord[]>, now: number, isLive: (r: ITicketRunRecord) => boolean, emptyText: string): void {
		const section = append(root, $(`div.anyag-rec-section.anyag-rec-${id}`, { 'data-section': id }));
		const count = groups.reduce((n, g) => n + g.tickets.length, 0);
		const head = append(section, $('div.anyag-rec-section-title', { role: 'heading', 'aria-level': '3' }));
		append(head, $('span', undefined, title));
		append(head, $('span.anyag-rec-count', { title: `${count} ticket${count === 1 ? '' : 's'}` }, String(count)));
		if (groups.length === 0) {
			append(section, $('div.anyag-rec-empty', undefined, emptyText));
			return;
		}
		for (const g of groups) {
			const wsKey = `${id}:${g.workspace}`;
			const collapsed = this._collapsedWorkspaces.has(wsKey);
			const card = append(section, $('div.anyag-rec-ws', { 'data-workspace': g.name }));
			const header = append(card, $('div.anyag-rec-ws-header', { role: 'button', tabindex: '0', 'aria-expanded': String(!collapsed), title: g.workspace ? `${g.name} - ${URI.parse(g.workspace).fsPath}` : g.name }));
			append(header, $('span' + ThemeIcon.asCSSSelector(collapsed ? Codicon.chevronRight : Codicon.chevronDown), { style: 'opacity: 0.6; font-size: 11px;', 'aria-hidden': 'true' }));
			append(header, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder), { style: 'color: #38bdf8; flex-shrink: 0;', 'aria-hidden': 'true' }));
			append(header, $('span.anyag-rec-ws-name', undefined, g.name));
			append(header, $('span.anyag-rec-count', undefined, String(g.tickets.length)));
			const toggle = () => {
				if (!this._collapsedWorkspaces.delete(wsKey)) {
					this._collapsedWorkspaces.add(wsKey);
				}
				this._render();
			};
			header.onclick = toggle;
			header.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } };
			if (collapsed) {
				continue;
			}
			const body = append(card, $('div.anyag-rec-ws-body'));
			for (const t of g.tickets) {
				this._renderTicket(body, id, t, childrenOf, now, isLive, this._visualsByWorkspace.get(g.workspace));
			}
		}
	}

	private _renderTicket(body: HTMLElement, section: 'running' | 'recent', t: IRunHistoryTicketGroup, childrenOf: ReadonlyMap<string, readonly ITicketRunRecord[]>, now: number, isLive: (r: ITicketRunRecord) => boolean, visuals: CustomModulesVisualMap | undefined): void {
		const latest = t.latest;
		const key = `${section}:${t.ticketPath}`;
		const expanded = this._expandedTickets.has(key);
		const row = append(body, $('div.anyag-rec-ticket', { role: 'treeitem', tabindex: '0', 'aria-expanded': String(expanded), 'data-ticket-id': latest.ticketId, 'data-kind': latest.kind, title: `Open ${latest.ticketId}${latest.title ? ` ${latest.title}` : ''}` }));
		const line = append(row, $('div.anyag-rec-line'));
		const chev = append(line, $<HTMLButtonElement>('button.anyag-rec-chev' + ThemeIcon.asCSSSelector(expanded ? Codicon.chevronDown : Codicon.chevronRight), { type: 'button', title: expanded ? 'Hide its runs' : 'Show its runs', 'aria-label': `${expanded ? 'Hide' : 'Show'} the runs of ${latest.ticketId}` }));
		chev.onclick = e => {
			e.stopPropagation();
			if (!this._expandedTickets.delete(key)) {
				this._expandedTickets.add(key);
			}
			this._render();
		};
		const visual = resolveTicketTypeVisual(latest.type, visuals);
		appendTicketTypeIcon(line, visual).title = visual.badgeText;
		append(line, $('span.anyag-rec-title', undefined, latest.title || latest.ticketId));
		const live = this._activity.getLiveRun(t.ticketPath);
		if (section === 'running') {
			if (live) {
				appendTicketRunningChip(line, liveRunChipInput(live));
			} else {
				appendTicketRunningChip(line, { state: latest.outcome === 'waiting' ? 'waiting' : 'running', text: latest.outcome === 'waiting' ? 'Waiting for a person' : 'Running', tooltip: `${latest.outcome === 'waiting' ? 'Waiting for a person' : 'Running'} in another window or the command line, since ${formatAbsoluteRunTime(latest.startedAt)}` });
			}
		} else if (live) {
			appendTicketRunningChip(line, liveRunChipInput(live));
		} else {
			const st = this._statusByTicket.get(t.ticketPath);
			if (st?.status) {
				appendTicketStatusChip(line, st.status, st.category ?? 'Todo');
			}
		}
		appendTicketIdChip(line, visual, latest.ticketId);

		const sub = append(row, $('div.anyag-rec-sub'));
		this._appendRunFacts(sub, latest, now, isLive, live, true);

		row.onclick = () => { void this._openTicket(latest.ticketPath, latest.ticketId, latest.type, latest.kind); };
		row.onkeydown = e => {
			if (e.key === 'Enter') { e.preventDefault(); void this._openTicket(latest.ticketPath, latest.ticketId, latest.type, latest.kind); }
			if (e.key === 'ArrowRight' && !expanded) { e.preventDefault(); this._expandedTickets.add(key); this._render(); }
			if (e.key === 'ArrowLeft' && expanded) { e.preventDefault(); this._expandedTickets.delete(key); this._render(); }
		};
		row.oncontextmenu = e => {
			e.preventDefault();
			e.stopPropagation();
			const uri = URI.parse(t.ticketPath);
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: e.clientX, y: e.clientY }),
				getActions: () => this._ticketRowActions(uri, latest.ticketId)
			});
		};

		if (expanded) {
			const list = append(body, $('div.anyag-rec-runs', { 'data-keep': key, role: 'group', 'aria-label': `Runs of ${latest.ticketId}` }));
			for (const r of t.runs) {
				this._renderRunRow(list, r, now, isLive, false);
				for (const child of childrenOf.get(r.id) ?? []) {
					this._renderRunRow(list, child, now, isLive, true);
				}
			}
		}
	}

	private _renderRunRow(list: HTMLElement, r: ITicketRunRecord, now: number, isLive: (r: ITicketRunRecord) => boolean, child: boolean): void {
		const label = child ? `${r.title || r.ticketId} #${r.runNumber ?? '?'}` : `Run #${r.runNumber ?? '?'}`;
		const row = append(list, $(`div.anyag-rec-run${child ? '.child' : ''}`, { role: 'button', tabindex: '0', 'data-run-number': String(r.runNumber ?? ''), 'data-record-id': r.id, title: `Open the record of ${label} of ${r.ticketId}` }));
		if (child) {
			append(row, $('span' + ThemeIcon.asCSSSelector(Codicon.typeHierarchySub), { 'aria-hidden': 'true', style: 'font-size: 11px;' }));
			append(row, $('span.anyag-rec-num', undefined, label));
		} else {
			append(row, $('span.anyag-rec-num', undefined, `#${r.runNumber ?? '?'}`));
		}
		this._appendRunFacts(row, r, now, isLive, this._activity.isLive(r.id) ? this._activity.getLiveRuns().find(l => l.runId === r.id) : undefined, false);
		if (r.runFolder) {
			// CI-155: the folder holding what this run produced
			const folderUri = URI.parse(r.runFolder);
			const name = runFolderNameOf(r.runFolder);
			const btn = append(row, $<HTMLButtonElement>('button.anyag-rec-folder', { type: 'button', 'data-run-folder': name, title: `Show the run folder ${name} in the Workspaces view (${describeRunFolder(name) ?? 'this run'}: the tickets and files this run produced)`, 'aria-label': `Show the run folder ${name}` }));
			append(btn, $('span' + ThemeIcon.asCSSSelector(Codicon.folderOpened), { 'aria-hidden': 'true' }));
			append(btn, $('span', undefined, 'Run folder'));
			btn.onclick = e => { e.stopPropagation(); void this._commandService.executeCommand(REVEAL_TICKET_COMMAND_ID, folderUri, name); };
			btn.onkeydown = e => e.stopPropagation();
		}
		const open = () => this._editorService.openEditor(new RunRecordEditorInput(r.id, `Run #${r.runNumber ?? '?'} of ${r.ticketId}`), { pinned: true });
		row.onclick = e => { e.stopPropagation(); void open(); };
		row.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); void open(); } };
		if (child) {
			// UI-93: a Sub-Workflow run row stands for another ticket: it can be shown in the Workspaces view too
			row.oncontextmenu = e => {
				e.preventDefault();
				e.stopPropagation();
				const uri = URI.parse(r.ticketPath);
				this.contextMenuService.showContextMenu({
					getAnchor: () => ({ x: e.clientX, y: e.clientY }),
					getActions: () => [new Action('records.showInWorkspace', 'Show in Workspace', ThemeIcon.asClassName(Codicon.target), true, () => this._commandService.executeCommand(REVEAL_TICKET_COMMAND_ID, uri, r.ticketId))]
				});
			};
		}
	}

	/** Outcome · Check result (tickets with Checks) · who · when (relative, absolute tooltip) · duration. */
	private _appendRunFacts(container: HTMLElement, r: ITicketRunRecord, now: number, isLive: (r: ITicketRunRecord) => boolean, live: ILiveTicketRun | undefined, withNumber: boolean): void {
		const interrupted = isRunInterrupted(r, isLive, now);
		const kind = interrupted ? 'interrupted' : r.outcome;
		const text = live ? (live.state === 'waiting' ? 'Waiting for a person' : 'Running') : describeRunRecordOutcome(r, interrupted);
		const tooltip = interrupted ? 'Interrupted: the run never reported its end (the app was closed during the run)' : r.outcome === 'failed' && r.error ? `${text}: ${r.error}` : r.outcome === 'waiting' && r.waitingAt ? `${text} at "${r.waitingAt}"` : text;
		if (withNumber && r.runNumber) {
			append(container, $('span.anyag-rec-num', { title: `Run #${r.runNumber} of ${r.ticketId}` }, `#${r.runNumber}`));
		}
		const outcome = append(container, $(`span.anyag-rec-outcome.${live ? live.state : kind}`, { title: tooltip, 'data-outcome': kind }));
		append(outcome, $('span' + ThemeIcon.asCSSSelector(OUTCOME_ICONS[live ? live.state : kind]), { 'aria-hidden': 'true' }));
		append(outcome, $('span.anyag-rec-outcome-text', undefined, text));
		// CI-243: the ticket's last result, when this run's own outcome does not say it (the tree dot shows the same)
		const ticketResult = live ? undefined : describeRunRecordTicketResult(r);
		if (ticketResult) {
			append(container, $(`span.anyag-rec-ticket-result.${r.ticketOutcome}`, { title: `The ticket's last result: ${ticketResult}`, 'data-ticket-outcome': r.ticketOutcome ?? '' }, ticketResult));
		}
		const checks = describeRunRecordChecks(r);
		if (checks) {
			const cls = r.checkFailed ? 'failed' : (r.checksPassed ?? 0) >= (r.checksTotal ?? 0) ? 'passed' : 'partial';
			append(container, $(`span.anyag-rec-checks.${cls}`, { title: `Check cards of this run: ${checks}` }, checks));
		}
		const by = describeRunRecordBy(r);
		if (by) {
			append(container, $('span.anyag-rec-by', { title: `Started by ${by}` }, by));
		}
		append(container, $('span.anyag-rec-when', { title: isLastRunFileRecord(r) ? `Ended ${formatAbsoluteRunTime(r.startedAt)}` : `Started ${formatAbsoluteRunTime(r.startedAt)}${r.endedAt ? `, ended ${formatAbsoluteRunTime(r.endedAt)}` : ''}` }, formatRelativeRunTime(r.startedAt, now)));
		const duration = isLastRunFileRecord(r) ? '' : formatRunDuration(runRecordDurationMs(r, now));
		if (duration && !interrupted) {
			const el = append(container, $('span.anyag-rec-duration', { title: isRunInProgress(r) ? 'Running for' : 'Duration' }, duration));
			if (isRunInProgress(r)) {
				this._liveDurations.push({ el, record: r });
			}
		}
	}

	private async _openTicket(ticketPath: string, ticketId: string, type: string | undefined, kind: ITicketRunRecord['kind'] | undefined): Promise<void> {
		const uri = URI.parse(ticketPath);
		const name = uri.path.split('/').filter(Boolean).pop() || ticketId;
		if ((type || '').toLowerCase() === 'workflow' || kind === 'workflow' && !isSubWorkflowTicketType(type)) {
			await this._editorService.openEditor(new WorkflowEditorInput(uri, name), { pinned: true });
		} else if (isSubWorkflowTicketType(type)) {
			await openSubWorkflowTicketCanvas(this._editorService, uri, name);
		} else {
			await this._editorService.openEditor(new EntityDetailEditorInput(uri, name), { pinned: true });
		}
	}

	private async _clearHistory(count: number): Promise<void> {
		const { confirmed } = await this._dialogService.confirm({
			type: 'warning',
			message: 'Clear the run history?',
			detail: `This deletes ${count} recorded run${count === 1 ? '' : 's'} and their details. Runs in progress are kept. This cannot be undone.`,
			primaryButton: 'Clear history',
			cancelButton: 'Cancel'
		});
		if (!confirmed) {
			return;
		}
		await this._activity.clearHistory();
		await this._load();
	}
}
