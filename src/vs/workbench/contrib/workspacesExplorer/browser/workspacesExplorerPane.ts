/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, clearNode, EventType, getActiveDocument, getActiveElement, getWindow, isHTMLInputElement } from '../../../../base/browser/dom.js';
import { CancellationToken, CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { isCancellationError } from '../../../../base/common/errors.js';
import { ILocalGitService } from '../../../../platform/git/common/localGitService.js';
import { readRepository } from '../common/gitFolder.js';
import { checkGitRemote, GitReportError, IGitLog, IGitReport, publicGitUrl } from '../common/gitRemote.js';
import { GitRemoteSection } from './gitRemoteSection.js';
import { appendCheckBox, appendEmptyRepositorySection, GitSetUpForm } from './gitSetUpForm.js';
import { repositoryName } from '../common/gitIgnoreFile.js';
import { hasInnerRepositories, RepositoryTree } from '../common/repositoryTree.js';
import { INNER_REPOSITORIES_TITLE, RepositoryTreeView } from './repositoryTreeView.js';
import { IGitDialogQuestion, openGitDialog } from './workspaceGitDialog.js';
import { GitRunLogsAnswer, IGitChange, IGitRunLogsQuestion, IGitSetUpOptions, IWorkspaceGitService } from '../common/workspaceGit.js';
import { IWorkspaceGitChoice, WorkspaceGitStep } from './workspaceGitStep.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ViewPane, IViewPaneOptions } from '../../../browser/parts/views/viewPane.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IContextMenuService, IContextViewService, IOpenContextView } from '../../../../platform/contextview/browser/contextView.js';
import { DisposableStore, toDisposable } from '../../../../base/common/lifecycle.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IQuickInputService, IQuickPickItem } from '../../../../platform/quickinput/common/quickInput.js';
import { ITicketDeleteResult, TicketRelationOps, TicketRelationValidationError } from './ticketRelationOps.js';
import { formatTicketRelationReport } from '../common/ticketRelations.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IWorkspaceContextService } from '../../../../platform/workspace/common/workspace.js';
import { IFileDialogService, IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { IWorkspacesService } from '../../../../platform/workspaces/common/workspaces.js';
import { INotificationService, Severity } from '../../../../platform/notification/common/notification.js';
import { IProgressService, ProgressLocation } from '../../../../platform/progress/common/progress.js';
import { countNoun, formatBulkProgress, formatBulkResult, IBulkFailure, IBulkResultMessage } from '../common/bulkActionReport.js';
import { isServerDatabase } from '../../../../platform/databases/common/databaseAddress.js';
import { ByteSize, FileOperation, IFileService } from '../../../../platform/files/common/files.js';
import { INativeEnvironmentService } from '../../../../platform/environment/common/environment.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { localize } from '../../../../nls.js';
import { AnyAgentIdentityState, IAnyAgentIdentityService } from '../../accountManagement/common/anyagentIdentity.js';
import { shouldShowSignedInSuccess, SignedInSuccessHold } from '../../accountManagement/common/signedInSuccess.js';
import { fadeOutAndRemove } from '../../accountManagement/browser/anyagentEditorAccessGate.js';
import { renderAnyAgentIdentityPlaceholder } from '../../accountManagement/browser/anyagentIdentityPlaceholder.js';
import { describeTreeLoadError, describeTreeLoadProgress, workspacesViewPlaceholder, WorkspacesTreeLoadState } from '../common/workspacesTreeLoading.js';
import { mark } from '../../../../base/common/performance.js';
import { URI } from '../../../../base/common/uri.js';
import { basename, dirname, isEqual } from '../../../../base/common/resources.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { Action, IAction, Separator, SubmenuAction, toAction } from '../../../../base/common/actions.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ADD_EXISTING_WORKSPACE_COMMAND_ID, PROCESS_WORKSPACE_REQUESTS_COMMAND_ID, REFRESH_WORKSPACES_COMMAND_ID, IWorkspacesExplorerService, IWorkspaceItem, IWorkspaceChildItem, IWorkspaceChildrenPage, WORKSPACES_TICKET_DRAG_MIME } from '../common/workspacesExplorer.js';
import { attachQuickNoteDropTarget, isQuickNoteDrag } from './quickNoteDropTarget.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getGlobalDefaultModel, resolveDefaultModel, resolveDefaultModelId } from '../../agentsManager/common/agentsManager.js';
import { ttsModelLabel } from '../../customModules/common/ttsCardSettings.js';
import { EntityDetailEditorInput } from './entityDetailEditorInput.js';
import { ILearningPage, LearningStart } from './learningStart.js';
import { EntityDetailEditor } from './entityDetailEditor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { EditorsOrder } from '../../../common/editor.js';
import { WorkflowEditorInput } from '../../workflowsManager/browser/workflowEditorInput.js';
import { openSubWorkflowTicketCanvas } from '../../workflowsManager/browser/subWorkflowLiveView.js';
import { getSubWorkflowTicketVisual, isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { IWorkspaceEditingService } from '../../../services/workspaces/common/workspaceEditing.js';
import { IViewsService } from '../../../services/views/common/viewsService.js';
import { IUriIdentityService } from '../../../../platform/uriIdentity/common/uriIdentity.js';
import { VIEW_ID } from '../../files/common/files.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICustomModule, ICustomField, IParameterDefinition, IActionButton, resolveCustomModuleIcon, getDefaultCustomModuleColor, normalizeNumberFieldValue, numberFieldRulesFromAttributes, buildHttpTicketValue, buildSshTicketValue } from '../../entityPersistence/common/entityPersistence.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { isCommentKeybinding, togglePythonComment } from '../../customModules/browser/pythonSyntaxHighlighter.js';
import { stringifyYaml } from '../../customModules/browser/customModulesService.js';
import { findTemplateLocations, readTemplateFile, templateVersionOf } from '../../customModules/common/templateSnapshot.js';
import { DELETED_TEMPLATE_SELECTED_LINE, deletedTemplateStatus, findDeletedGlobalTemplate, GLOBAL_DELETED_TEMPLATE_TOOLTIP, globalDeletedTemplateNotice, IDeletedGlobalTemplate, readDeletedGlobalTemplates, RESTORE_TO_CUSTOM_MODULES_LABEL, restoreToCustomModulesConfirm } from '../../customModules/common/deletedTemplates.js';
import { restoreDeletedTemplate } from '../../customModules/common/templateLocations.js';
import { basedOnGlobalVersionOf, inconsistentNumbersWarning, pickerHint, pickerHintTooltip, templateContentHash } from '../../customModules/common/templateVersions.js';
import { runPickerTemplateUpgrade } from './templatePickerUpgrade.js';
import { showTemplateMergePanel } from './templateMergePanel.js';
import { parseYaml } from '../../customModules/common/templateYaml.js';
import { CustomModulesViewPaneId } from '../../customModules/browser/customModulesPane.js';
import { MASKED_SECRET, maskBrowserCredentials } from '../../customModules/common/browserCredentials.js';
import { FREESTYLE_TICKET_COLOR, FREESTYLE_TICKET_LABEL, FREESTYLE_TICKET_TYPE, FREESTYLE_TYPE_PROMPT, isFreestyleTicketType } from '../../customModules/common/freestyleTicket.js';
import { clashesWithBuiltInTicketType } from '../../customModules/common/templateNameClash.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { readTicketStatus, readTopLevelMetadata, STATUS_CATEGORY_COLORS } from '../common/workspaceLifecycle.js';
import { buildTicketStatusInfo, DEFAULT_TICKET_STATUS_INFO, describeStatusCategoryConflicts, ITemplateStatusUnion, ITicketStatusInfo, resolveTicketStatusChip, STATUS_FILTER_CATEGORY_ORDER } from '../common/templateStatuses.js';
import { buildPriorityOptions, DEFAULT_TICKET_PRIORITY, findStatusOption, findTemplateForType, groupStatusOptions } from '../common/ticketStatusPicker.js';
import { describeRestoreDecision } from '../common/ticketRestore.js';
import { decodeTicketDescription, readTicketReadmeDescription, ticketDescriptionOneLine } from '../common/ticketDescription.js';
import { describeHiddenTickets, describeStatusFilter, FINISHED_CATEGORIES, HIDDEN_STATUS_CATEGORIES_STORAGE_KEY, HIDDEN_STATUS_NAMES_STORAGE_KEY, isCategoryHidden, isHiddenByStatusFilter, LEGACY_HIDE_FINISHED_TICKETS_STORAGE_KEY, parseHiddenStatusNames, resolveHiddenCategories, serializeHiddenCategories, StatusFilter, toggleStatusFilterCategory, toggleStatusFilterName } from '../common/ticketVisibility.js';
import { getLabelColor } from '../common/ticketLabels.js';
import { applyStatusFilterWithPaths, describeFilterPathRow, IStatusFilterVerdict } from '../common/ticketFilterPath.js';
import { CHILD_COUNT_MODE_STORAGE_KEY, CHILD_COUNT_MODES, ChildCountMode, countSubtree, describeChildCountPill, ITicketSubtreeCounts, ITicketSubtreeNode, ITicketSubtreeSummary, parseChildCountMode } from '../common/ticketSubtreeCount.js';
import { collectFailingDescendants, countFailing, describeFailingFraction, describeProblemListHeading, describeProblemListItem, describeProblemOnlyBar, describeProblemsBelow, describeRevealedDespiteFilter, IProblemTicketItem, listProblemTickets, PROBLEM_HIDDEN_BY_FILTER_NOTE, PROBLEM_LIST_CAP, PROBLEM_LIST_HINT, describeTicketFailure, dismissTicketRunFailure, formatFailureTime, formatTicketLastRunRecord, IFailingCounts, IFailingSummary, isFailedRunRecord, ITicketLastRunRecord, parseTicketLastRunRecord, TICKET_LAST_RUN_FILE_NAME } from '../common/ticketFailure.js';
import { recordTicketChangeEntry, writeTicketFile } from './ticketChangeRecorder.js';
import { readIndependentFromParent, setIndependentFromParentLine } from '../common/ticketFollowChildren.js';
import { readTicketMdForFields } from '../common/ticketMdRead.js';
import { createCSSRule } from '../../../../base/browser/domStylesheets.js';
import { appendTicketLabelChips, appendTicketMarker, appendTicketNoStatusChip, appendTicketResultMarker, appendTicketRunningChip, appendTicketStatusChip, buildCustomModulesVisualMap, hexToRgba, resolveTicketTypeVisual, ticketResultMarkerSignature } from './ticketRowVisuals.js';
import { DRAGGING, KEEP_SIG, OWN_HANDLERS, reconcileChildren, REST_OPACITY, SYNC_KEY, VISUAL_SIG } from './treeRowPatch.js';
import { ITicketRunActivityService, liveRunChipInput } from '../../workflowsManager/common/ticketRunActivity.js';
import { describeRunFolder, isRunFolderName } from '../../workflowsManager/common/workflowRunFolder.js';
import { renderLabelDefinitionsEditor } from './workspaceLabelsEditor.js';
import { IWorkspacePin, isWorkspacePinned, orderByPins, parseWorkspacePins, pinWorkspace, serializeWorkspacePins, unpinWorkspace, WORKSPACE_PINS_STORAGE_KEY } from '../common/workspacePins.js';
import { readTicketFileResolved } from './ticketFieldFiles.js';
import { computeTicketRevealPath, describeRevealHiddenByFilter, WORKSPACES_AUTO_REVEAL_SETTING } from '../common/ticketReveal.js';
import { buildPrunedTicketTree, describeSearchResult, ITicketMatch, TicketMatchRank, findExactIdMatch, findMatchRange, GO_TO_TICKET_COMMAND_ID, IPrunedTicketTree, ITicketSearchEntry, ITicketSearchResult, normalizeTicketQuery, searchTickets, splitHighlight, TICKET_SEARCH_DEBOUNCE_MS, TICKET_SEARCH_MIN_QUERY_LENGTH } from '../common/ticketSearch.js';
import { WORKFLOW_ICON } from '../../workflowsManager/common/workflowIcon.js';
import { accountStorageKey } from '../../customModules/common/anyagentAccountData.js';
import { attachVoiceInput } from '../../voiceModels/browser/textAreaVoiceInput.js';
import { overlayHostOf } from '../../../browser/overlayHost.js';

function getTicketTypeBadge(type: string, customModulesMap?: Map<string, { color: string; icon: ThemeIcon }>): { color: string; bg: string } {
	const t = (type || 'task').toLowerCase();
	const subWorkflowVisual = getSubWorkflowTicketVisual(t);
	if (subWorkflowVisual) {
		return { color: subWorkflowVisual.color, bg: hexToRgba(subWorkflowVisual.color, 0.18) };
	}
	if (customModulesMap) {
		const customVisual = customModulesMap.get(t);
		if (customVisual && customVisual.color) {
			return { color: customVisual.color, bg: hexToRgba(customVisual.color, 0.18) };
		}
	}
	switch (t) {
		case 'job': return { color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.18)' };
		case 'task': return { color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.18)' };
		case 'project': return { color: '#60a5fa', bg: 'rgba(96, 165, 250, 0.18)' };
		case 'workflow': return { color: '#0d9488', bg: 'rgba(13, 148, 136, 0.18)' };
		case 'case': return { color: '#f472b6', bg: 'rgba(244, 114, 182, 0.18)' };
		case 'issue': return { color: '#ef4444', bg: 'rgba(239, 68, 68, 0.18)' };
		case 'analysis': return { color: '#34d399', bg: 'rgba(52, 211, 153, 0.18)' };
		case 'note': return { color: '#00b4d8', bg: 'rgba(0, 180, 216, 0.18)' };
		case 'workspace': return { color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.18)' };
		default: {
			const fallbackColor = getDefaultCustomModuleColor(t);
			return { color: fallbackColor, bg: hexToRgba(fallbackColor, 0.18) };
		}
	}
}

function getCustomIconForName(name: string | undefined): ThemeIcon {
	return resolveCustomModuleIcon(undefined, name);
}

function getColorForName(name: string | undefined): string {
	if (!name) { return '#38bdf8'; }
	const MODERN_PALETTE = [
		'#38bdf8', // Light Blue
		'#a78bfa', // Purple/Violet
		'#f472b6', // Pink
		'#34d399', // Emerald/Green
		'#fbbf24', // Amber/Yellow
		'#fb923c', // Orange
		'#2dd4bf', // Teal
		'#f87171', // Red
		'#818cf8', // Indigo
		'#c084fc', // Fuchsia
		'#22d3ee', // Cyan
		'#eab308'  // Yellow-gold
	];
	let hash = 0;
	const str = String(name).trim();
	for (let i = 0; i < str.length; i++) {
		hash = str.charCodeAt(i) + ((hash << 5) - hash);
	}
	const index = Math.abs(hash) % MODERN_PALETTE.length;
	return MODERN_PALETTE[index];
}

/** A row of the rendered tree, kept per row element so it survives DOM reconciliation. */
interface IRenderedRowEntry {
	canonicalId: string;
	child: IWorkspaceChildItem;
	parentWsId: string;
	parentFolderUri: URI;
	rowEl: HTMLElement;
	/** The category of its status in its own template. */
	statusCategory?: string;
}

/** UI-265: what an expanded folder holds, as it was read last; read again only when something in it has changed. */
interface IFolderContent {
	readonly limit: number | undefined;
	readonly showRemoved: boolean;
	readonly at: number;
	readonly page: IWorkspaceChildrenPage;
	readonly statusInfos: ReadonlyMap<IWorkspaceChildItem, ITicketStatusInfo>;
	readonly labels: Awaited<ReturnType<IWorkspacesExplorerService['getWorkspaceLabels']>>;
}

/** Editor panes that can reload their content (e.g. the entity detail editor). */
let createWorkspaceDialogFontRuleCreated = false;
/** UI-29: the New Workspace dialog's form controls inherit the workbench font (Chromium gives buttons Arial). */
function ensureCreateWorkspaceDialogFontRule(): void {
	if (createWorkspaceDialogFontRuleCreated) {
		return;
	}
	createWorkspaceDialogFontRuleCreated = true;
	createCSSRule('.create-workspace-modal-overlay button, .create-workspace-modal-overlay input, .create-workspace-modal-overlay textarea, .create-workspace-modal-overlay select', 'font-family: inherit;');
}

let createResourceDialogThemeRuleCreated = false;
/**
 * UI-206: the New / Create Workspace dialogs (.create-resource-modal) take their colours from the theme. Accent colours
 * (type, priority, status) are mixed with the theme text colour so they stay readable on light backgrounds too;
 * placeholders and the focused field use the theme's placeholder and focus border colours.
 */
function ensureCreateResourceDialogThemeRule(): void {
	if (createResourceDialogThemeRuleCreated) {
		return;
	}
	createResourceDialogThemeRuleCreated = true;
	createCSSRule('.create-resource-modal', '--anyag-dlg-hue: 60%; --anyag-dlg-strong: #ffffff; --anyag-dlg-sunken: rgba(0, 0, 0, 0.2);');
	createCSSRule('.monaco-workbench.vs .create-resource-modal, .monaco-workbench.hc-light .create-resource-modal', '--anyag-dlg-hue: 30%; --anyag-dlg-strong: var(--vscode-foreground); --anyag-dlg-sunken: rgba(0, 0, 0, 0.04);');
	createCSSRule('.create-resource-modal input::placeholder, .create-resource-modal textarea::placeholder', 'color: var(--vscode-input-placeholderForeground);');
	createCSSRule('.create-resource-modal input:focus, .create-resource-modal textarea:focus, .create-resource-modal select:focus', 'border-color: var(--vscode-focusBorder) !important; outline: 1px solid var(--vscode-focusBorder) !important; outline-offset: -1px;');
	createCSSRule('.create-resource-modal .ticket-action-transition-btn', 'color: color-mix(in srgb, var(--btn-accent-color, var(--vscode-textLink-foreground)) var(--anyag-dlg-hue), var(--vscode-foreground));');
	createCSSRule('.create-resource-modal .ticket-action-transition-btn:hover', 'color: var(--anyag-dlg-strong);');
}

/** UI-206: an accent colour as dialog text: mixed with the theme text colour (a little in dark themes, more in light ones). */
function dialogHueText(color: string): string {
	return `color-mix(in srgb, ${color} var(--anyag-dlg-hue, 60%), var(--vscode-foreground))`;
}

function isRefreshablePane(pane: unknown): pane is { refresh(): unknown } {
	return typeof (pane as { refresh?: unknown } | undefined)?.refresh === 'function';
}

/** `target` is a workspace item (has `uri` and `name`) rather than a bare URI. */
function isWorkspaceItemTarget(target: IWorkspaceItem | URI): target is IWorkspaceItem {
	return 'uri' in target && 'name' in target;
}

/** A dynamic-list entry card of the Create Entity dialog. */
interface IDynamicListCard {
	readonly cardEl: HTMLElement;
	readonly badgeEl: HTMLElement;
	readonly titleInput: HTMLInputElement;
	/** The entry's sub-field controls, in DOM order. */
	readonly subInputs: HTMLElement[];
}

/** Inner controls and value getters of a custom-field control in the Create Entity dialog. */
interface ICreateDialogFieldParts {
	checkboxes?: HTMLInputElement[];
	rangeStart?: HTMLInputElement;
	rangeEnd?: HTMLInputElement;
	listCards?: IDynamicListCard[];
	getAttachedFiles?: () => Array<{ name: string; size: number; dataUrl?: string }>;
	getSelectedAction?: () => string;
	getSelectedTargetStatus?: () => string;
	getBrowserData?: () => { url: string; credentials: Array<{ id: string; key: string; value: string }>; content: string; lastFetched: string };
	getPromptData?: () => object;
	getTtsData?: () => object;
	getPythonData?: () => { code: string };
	getParametersData?: () => Record<string, unknown>;
}

/** Extra keys that older template YAML may carry on a Python component. */
type ILegacyPythonField = ICustomField & { code?: string; pythonLocked?: boolean; pythonExternalScripts?: string[] };

/**
 * Whether the dialogs that create a workspace or a ticket show the "Ticket Type Prompt" and "Ticket Prompt" boxes. Hidden for
 * now (UI-269); only the boxes are hidden: the prompt of the type is still stored in instruction.md. Set to `true` to
 * bring them back. (The card on the ticket's page: SHOW_TICKET_INSTRUCTIONS in entityDetailEditor.ts.)
 */
const SHOW_PROMPTS_IN_CREATE_DIALOGS: boolean = false;

export class MainWorkspaceViewPane extends ViewPane {
	private static readonly INITIAL_CHILDREN_BATCH_SIZE = 50;
	private static readonly LOAD_MORE_BATCH_SIZE = 50;

	private containerEl?: HTMLElement;
	/** UI-40: centered placeholder while the signed-in account / its workspaces are not known yet, or when signed out. */
	private _identityPlaceholderEl?: HTMLElement;
	private _identityPlaceholderKey = '';
	/** UI-40 / UI-54: the first load of the current identity's tree ("Loading workspaces…" until it is on screen). */
	private readonly _treeLoad = new WorkspacesTreeLoadState();
	/** UI-54: ticket rows built by the newest render during the first load (progress). */
	private _loadTicketCount = 0;
	/** UI-54: the progress line of the "Loading workspaces…" placeholder. */
	private _loadingProgressEl?: HTMLElement;
	/** UI-54: renders running now; child-count refreshes wait for them instead of replacing them. */
	private _rendersInFlight = 0;
	private _childCountRenderPending = false;
	/** UI-42: identity state last seen, to detect resolving → signedIn while "Signing in…" is shown. */
	private _lastIdentityState: AnyAgentIdentityState | undefined;
	/** UI-42: keeps "Signed in as <email>" up for a moment (the workspaces are listed meanwhile). */
	private readonly _signedInSuccessHold = this._register(new SignedInSuccessHold());
	private renderVersion = 0;
	private expandedWorkspaces = new Set<string>();
	private nodeVisibleLimitMap = new Map<string, number>();
	private hasInitializedExpansion = false;
	private filterText = '';
	/** UI-21: deep ticket search (filter text of 2+ characters); undefined in the normal tree. */
	private _activeSearch?: { readonly result: ITicketSearchResult; readonly tree: IPrunedTicketTree; readonly note: string; readonly problems?: true };
	/** UI-170: "Show only these in the tree": the folder whose problem tickets (and their paths) the tree shows. */
	private _problemView?: { readonly scopeUri: URI; readonly scopeName: string };
	/** UI-170: tickets the status filter hides that are shown for now (picked from a problem list, plus their ancestors). */
	private readonly _revealedDespiteFilter = new Set<string>();
	private _revealedNoteEl?: HTMLElement;
	private _problemListMenu?: IOpenContextView;
	/** UI-170: the last rendered red number per folder key (the anchor of the list opened from a context menu). */
	private readonly _problemCountEls = new Map<string, HTMLElement>();
	/** UI-21: rows the user collapsed while in search results (the normal expansion state is left untouched). */
	private readonly _searchCollapsed = new Set<string>();
	/** UI-35: path-context rows of the status filter (auto-expanded) and the ones the user collapsed again. */
	private readonly _filterPathKeys = new Set<string>();
	private readonly _filterPathCollapsed = new Set<string>();
	private _searchTimer: ReturnType<typeof setTimeout> | undefined;
	private _filterInputEl?: HTMLInputElement;
	/** Scroll the selected row into view after the next completed render (reveal / Go to Ticket). */
	private _scrollToSelectionPending = false;
	private selectedWorkspaceId?: string;
	private selectedItemId?: string;
	private selectedItemIds = new Set<string>();
	private lastSelectedAnchorId?: string;
	private renderedOrder: IRenderedRowEntry[] = [];
	/** UI-265: the contents of the expanded folders, by {@link getCanonicalId}. */
	private readonly _folderContents = new Map<string, IFolderContent>();
	/** The folders that are being read right now: a change in one of them counts too (what is read can be the old list). */
	private readonly _foldersBeingRead = new Map<string, number>();
	private static readonly FOLDER_CONTENT_TTL = 300000;
	/** UI-265: the folders to read again with the next update; `_allChanged`: all of them. */
	private readonly _changedFolders = new Set<string>();
	private _allChanged = false;
	private _updateTimer: ReturnType<typeof setTimeout> | undefined;
	/** UI-265: the workspaces of the tree on screen. */
	private _shownWorkspaceKeys: readonly string[] = [];
	private _batchBarFor = '';
	private _treeScrollTop = 0;
	private readonly _innerScrollTops = new Map<string, number>();
	/** Render entry of each tree row element (rows are reused across renders by `_reconcileDomChildren`). */
	private readonly rowRenderEntries = new WeakMap<HTMLElement, IRenderedRowEntry>();
	/** UI-265: the rows on screen by their keys. */
	private readonly _liveRows = new Map<string, HTMLElement>();
	private createWorkspaceModalOverlay?: HTMLElement;
	private static createResourceModalOverlay?: HTMLElement;
	private batchActionBarEl?: HTMLElement;
	private treeBoxEl?: HTMLElement;

	private getCanonicalId(target: string | URI): string {
		const str = typeof target === 'string' ? target : target.toString();
		try {
			if (str.startsWith('file://')) {
				return URI.parse(str).fsPath.toLowerCase();
			}
			return str.toLowerCase();
		} catch {
			return str.toLowerCase();
		}
	}

	private readonly _storageService: IStorageService;
	private _showRemovedItems: boolean = false;
	/** Status categories hidden by the tree's status filter (UI-16). */
	private _hiddenStatusCategories: StatusFilter = StatusFilter.EMPTY;
	private _statusFilterMenu?: IOpenContextView;
	/** Child-count pill mode, one global choice for the tree (UI-17). */
	private _childCountMode: ChildCountMode;
	/** Counts per sub-tree summary for the current filter, so re-renders do not walk unchanged sub-trees again. */
	private readonly _childCountMemo = new WeakMap<ITicketSubtreeSummary, { key: string; counts: ITicketSubtreeCounts; failing: IFailingSummary; failingCounts: IFailingCounts }>();
	private _childCountRenderTimer: ReturnType<typeof setTimeout> | undefined;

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
		@IWorkspaceContextService private readonly workspaceContextService: IWorkspaceContextService,
		@IFileDialogService private readonly fileDialogService: IFileDialogService,
		@IDialogService private readonly dialogService: IDialogService,
		@ICommandService private readonly commandService: ICommandService,
		@IWorkspacesService private readonly workspacesService: IWorkspacesService,
		@INotificationService private readonly notificationService: INotificationService,
		@IFileService private readonly fileService: IFileService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@IEditorService private readonly editorService: IEditorService,
		@IStorageService storageService: IStorageService,
		@INativeEnvironmentService private readonly environmentService: INativeEnvironmentService,
		@IWorkspaceEditingService private readonly workspaceEditingService: IWorkspaceEditingService,
		@IViewsService private readonly viewsService: IViewsService,
		@IUriIdentityService private readonly uriIdentityService: IUriIdentityService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IContextViewService private readonly contextViewService: IContextViewService,
		@IAnyAgentIdentityService private readonly identityService: IAnyAgentIdentityService,
		@ITicketRunActivityService private readonly runActivityService: ITicketRunActivityService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._storageService = storageService;
		this._showRemovedItems = this._storageService.getBoolean('anyagent.workspacesExplorer.showRemovedItems', StorageScope.PROFILE, false);
		this._hiddenStatusCategories = this._loadHiddenStatusCategories();
		this._childCountMode = parseChildCountMode(this._storageService.get(CHILD_COUNT_MODE_STORAGE_KEY, StorageScope.PROFILE));
		this._register(toDisposable(() => this._statusFilterMenu?.close()));
		this._register(toDisposable(() => this._problemListMenu?.close()));
		this._register(toDisposable(() => {
			if (this._searchTimer) {
				clearTimeout(this._searchTimer);
				this._searchTimer = undefined;
			}
		}));
		this._register(toDisposable(() => {
			if (this._childCountRenderTimer) {
				clearTimeout(this._childCountRenderTimer);
				this._childCountRenderTimer = undefined;
			}
		}));
		this._restoreViewState();
		this._register(this._storageService.onWillSaveState(() => this._saveViewState()));

		this._register(toDisposable(() => {
			if (this._updateTimer) {
				clearTimeout(this._updateTimer);
				this._updateTimer = undefined;
			}
		}));
		const everything = () => this._scheduleUpdate(undefined);
		// UI-265: only the folders that hold a changed ticket are read again, and only the rows that changed are touched
		this._register(this.workspacesExplorerService.onDidChangeWorkspaces(e => this._scheduleUpdate(e?.tickets)));
		// UI-50: a running ticket shows "Running" instead of its status until its run ends (nothing is read again)
		this._register(this.runActivityService.onDidChangeRunState(() => this._scheduleUpdate([])));
		this._lastIdentityState = this.identityService.identityState;
		this._register(this.identityService.onDidChangeIdentity(e => {
			// UI-40: another (or no) account: its workspaces are listed again
			this._treeLoad.reset();
			// UI-42: "Signing in…" → "Signed in as <email>" for a moment, then "Loading workspaces…" / the tree
			const previous = this._lastIdentityState;
			this._lastIdentityState = e.state;
			if (shouldShowSignedInSuccess(previous, e.state, this._identityPlaceholderKey === 'resolving' && !!this._identityPlaceholderEl?.isConnected)) {
				this._signedInSuccessHold.start(() => this._syncIdentityPlaceholder());
			}
			this._syncIdentityPlaceholder();
			everything();
		}));
		this._register(this.customModulesService.onDidChangeModules(e => e?.templates?.length === 0 ? undefined : everything()));
		this._register(this.fileService.onDidFilesChange(e => {
			if (e.rawUpdated.some(u => u.path.includes('/entity_type/') || u.path.includes('/entity_types/'))) {
				everything();
			}
			this._onFilesOfTree([...e.rawAdded, ...e.rawDeleted], e.rawUpdated);
		}));
		this._register(this.fileService.onDidRunOperation(e => {
			if (e.isOperation(FileOperation.MOVE) && e.target) {
				this._followMove(e.resource, e.target.resource);
			}
			if (e.operation !== FileOperation.WRITE) {
				this._onFilesOfTree([e.resource, ...(e.target ? [e.target.resource] : [])], []);
			}
		}));
		this._register(this.workspaceContextService.onDidChangeWorkspaceFolders(everything));
		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible) {
				this._restoreScroll();
				this.renderContent();
			}
		}));
		this._registerAutoReveal();
	}

	/** UI-265: takes changes over soon (`tickets`: only these; not given: anything can have changed). They never push each other back. */
	private _scheduleUpdate(tickets: readonly URI[] | undefined): void {
		if (!this.isBodyVisible()) {
			return; // (it is brought up to date when it is shown)
		}
		const keys = tickets?.map(t => this.getCanonicalId(t).replace(/\/+$/, ''));
		if (!keys || !this._shownWorkspaceKeys.length || keys.some(k => this._shownWorkspaceKeys.includes(k))) {
			this._allChanged = true; // (the name, the labels of a workspace: they show on every row)
		} else {
			const shown = keys.filter(k => this._shownWorkspaceKeys.some(w => k.startsWith(`${w}/`)));
			if (keys.length && !shown.length) {
				return; // nothing of it is in the tree
			}
			for (const key of shown) {
				this._changedFolders.add(key.slice(0, key.lastIndexOf('/')));
			}
		}
		this._updateTimer ??= setTimeout(() => {
			this._updateTimer = undefined;
			if (this._rendersInFlight > 0) {
				this._childCountRenderPending = true; // once more after the one that is being built
			} else if (this.isBodyVisible()) {
				void this.renderContent(true);
			}
		}, 60);
	}

	/** UI-265: a file or folder came or went in an expanded folder, or the statuses of a Freestyle ticket in it changed. */
	private _onFilesOfTree(listed: readonly URI[], updated: readonly URI[]): void {
		const folders = [
			...listed.filter(u => !u.path.includes('/.agents')).map(u => this.getCanonicalId(dirname(u))),
			...updated.filter(u => u.path.endsWith('/.agents/freestyle_schema.json')).map(u => this.getCanonicalId(dirname(dirname(dirname(u)))))
		].filter(k => this._folderContents.has(k) || this._foldersBeingRead.has(k));
		if (folders.length) {
			folders.forEach(k => this._changedFolders.add(k));
			this._scheduleUpdate([]);
		}
	}

	/** UI-265: a ticket was moved: it stays expanded and selected in its new place, and so does what is below it. */
	private _followMove(from: URI, to: URI): void {
		const [old, now] = [from, to].map(u => this.getCanonicalId(u));
		const moved = (key: string) => key === old ? now : key.startsWith(`${old}/`) ? now + key.slice(old.length) : undefined;
		for (const set of [this.expandedWorkspaces, this.selectedItemIds]) {
			for (const key of [...set]) {
				const next = moved(key);
				if (next !== undefined) {
					set.delete(key);
					set.add(next);
				}
			}
		}
		this.selectedItemId = this.selectedItemId && moved(this.selectedItemId) || this.selectedItemId;
		this.lastSelectedAnchorId = this.lastSelectedAnchorId && moved(this.lastSelectedAnchorId) || this.lastSelectedAnchorId;
	}

	/** UI-265: a hidden view loses its scroll positions when it is taken out of the window. */
	private _restoreScroll(): void {
		if (this.treeBoxEl && !this.treeBoxEl.scrollTop && this._treeScrollTop) {
			this.treeBoxEl.scrollTop = this._treeScrollTop;
		}
		for (const [key, top] of this._innerScrollTops) {
			const el = Array.from(this.treeBoxEl?.children ?? []).flatMap(c => Array.from(c.children)).find(c => c.getAttribute(SYNC_KEY) === key);
			if (el && !el.scrollTop) {
				el.scrollTop = top;
			}
		}
	}

	async showInExplorer(resourceUri: URI): Promise<void> {
		try {
			const exists = await this.fileService.exists(resourceUri);
			if (!exists) {
				this.notificationService.warn(`Path does not exist: ${resourceUri.fsPath}`);
				return;
			}
			const stat = await this.fileService.resolve(resourceUri);
			const targetDir = stat.isDirectory ? resourceUri : dirname(resourceUri);

			const currentFolders = this.workspaceContextService.getWorkspace().folders;
			const isInside = currentFolders.some(f => this.uriIdentityService.extUri.isEqualOrParent(resourceUri, f.uri));

			if (!isInside) {
				await this.workspaceEditingService.addFolders([{ uri: targetDir }]);
			}

			await this.viewsService.openView(VIEW_ID, true);
			await this.commandService.executeCommand('revealInExplorer', resourceUri);
		} catch (err) {
			this.notificationService.error(`Failed to show in explorer: ${err}`);
		}
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		this.containerEl = append(container, $('.workspace-main-pane'));
		this.containerEl.style.padding = '10px 12px';
		this.containerEl.style.fontSize = '12px';
		this.containerEl.style.color = 'var(--vscode-sideBar-foreground, #cccccc)';
		this.containerEl.style.display = 'flex';
		this.containerEl.style.flexDirection = 'column';
		this.containerEl.style.gap = '10px';
		this.containerEl.style.height = '100%';
		this.containerEl.style.boxSizing = 'border-box';
		this.containerEl.style.position = 'relative';
		this.containerEl.style.overflow = 'hidden';

		// Inject VS Code native scrollbar styling
		const styleEl = append(this.containerEl, $('style'));
		styleEl.textContent = `
			.workspace-main-pane ::-webkit-scrollbar {
				width: 6px;
				height: 6px;
			}
			.workspace-main-pane ::-webkit-scrollbar-thumb {
				background: var(--vscode-scrollbarSlider-background, rgba(121, 121, 121, 0.3));
				border-radius: 3px;
			}
			.workspace-main-pane ::-webkit-scrollbar-thumb:hover {
				background: var(--vscode-scrollbarSlider-hoverBackground, rgba(100, 100, 100, 0.6));
			}
			.workspace-main-pane ::-webkit-scrollbar-thumb:active {
				background: var(--vscode-scrollbarSlider-activeBackground, rgba(140, 140, 140, 0.8));
			}
			.workspace-main-pane ::-webkit-scrollbar-track {
				background: transparent;
			}
		`;

		this.containerEl.tabIndex = 0;
		this.containerEl.style.outline = 'none';
		this.containerEl.onkeydown = async (e: KeyboardEvent) => {
			const activeTag = (getActiveDocument().activeElement as HTMLElement | null)?.tagName?.toUpperCase();
			if (activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT') {
				return;
			}
			if ((e.key === 'Delete' || e.key === 'Backspace') && this.selectedItemIds.size > 0) {
				e.preventDefault();
				e.stopPropagation();
				await this.deleteSelectedItems();
			} else if (e.key === 'Escape' && this.selectedItemIds.size > 1) {
				e.preventDefault();
				e.stopPropagation();
				this.selectedItemIds.clear();
				this.updateSelectionVisuals();
			}
		};

		this._syncIdentityPlaceholder();
		this.renderContent();
	}

	/**
	 * UI-40: while the account is being confirmed ("Signing in…"), then while its workspaces are listed the first time
	 * ("Loading workspaces…"), or when signed out ("Not signed in" + sign-in button), a centered placeholder covers the tree.
	 */
	private _syncIdentityPlaceholder(): void {
		const container = this.containerEl;
		if (!container) {
			return;
		}
		const state = this.identityService.identityState;
		if (state !== 'signedIn') {
			this._signedInSuccessHold.cancel();
		}
		const key = workspacesViewPlaceholder(state, this._signedInSuccessHold.isActive, this._treeLoad.phase);
		if (key === this._identityPlaceholderKey && (!key || this._identityPlaceholderEl?.isConnected)) {
			if (key === 'loading') {
				this._updateLoadingProgress();
			}
			return;
		}
		this._identityPlaceholderKey = key;
		const previousEl = this._identityPlaceholderEl;
		this._identityPlaceholderEl = undefined;
		if (!key) {
			// UI-54: the tree is already in place underneath: the placeholder fades out over it (never a blank frame)
			if (previousEl) {
				fadeOutAndRemove(previousEl);
			}
			return;
		}
		previousEl?.remove();
		// UI-182: the same placeholder as Agent Central (anyagentIdentityPlaceholder.ts)
		const el = this._identityPlaceholderEl = renderAnyAgentIdentityPlaceholder(container, key, {
			selector: 'div.anyagent-workspaces-identity-placeholder',
			style: 'position: absolute; inset: 0; z-index: 20; background: var(--vscode-sideBar-background);',
			email: this.identityService.identity?.email,
			loadingText: localize('anyagent.workspaces.loading', "Loading workspaces…"),
			signInSelector: 'button.anyagent-workspaces-signin',
			signInTooltip: localize('anyagent.workspaces.signInTooltip', "Sign in to see your workspaces"),
			onSignIn: () => {
				this.commandService.executeCommand('anyagent.signInOrLogIn').catch(err => console.error('[WorkspacesExplorer] Sign-in failed:', err));
			}
		});
		if (key === 'loading') {
			// UI-54: which workspace is loading and how many tickets so far (filled in while the tree is built)
			const progress = this._loadingProgressEl = append(el, $('div.anyagent-workspaces-loading-progress'));
			progress.style.cssText = 'font-size: 11px; opacity: 0.8; min-height: 30px; max-width: 100%; overflow-wrap: anywhere;';
			progress.setAttribute('aria-live', 'polite');
			this._updateLoadingProgress();
		}
	}

	/** UI-54: the progress line of "Loading workspaces…" (updated in place, no flicker). */
	private _updateLoadingProgress(): void {
		const el = this._loadingProgressEl;
		if (el?.isConnected) {
			const text = describeTreeLoadProgress(this._treeLoad.progress);
			if (el.textContent !== text) {
				el.textContent = text;
			}
		}
	}

	/** UI-54: progress of the first load, reported by the newest render only. */
	private _reportLoadProgress(token: number, workspaceName: string | undefined, index: number, total: number): void {
		if (this._treeLoad.report(token, { workspaceName, index, total, tickets: this._loadTicketCount })) {
			this._updateLoadingProgress();
		}
	}

	/** UI-54: the ticket count of the progress line, keeping the workspace part. */
	private _updateLoadTicketCount(): void {
		const p = this._treeLoad.progress;
		if (p && this._treeLoad.report(this._treeLoad.currentToken, { ...p, tickets: this._loadTicketCount })) {
			this._updateLoadingProgress();
		}
	}

	/** UI-54: "No workspaces yet" (with the add action) or the first-load error (with Retry), in the tree area. */
	private _appendTreeState(treeBox: HTMLElement, kind: 'empty' | 'error', message: string): void {
		const box = append(treeBox, $('div.anyagent-workspaces-tree-state'));
		box.setAttribute('data-sync-key', `tree-state:${kind}`);
		box.setAttribute('data-visual-sig', `${kind}:${message}`);
		box.setAttribute('role', kind === 'error' ? 'alert' : 'status');
		box.style.cssText = 'display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 10px; padding: 28px 12px; text-align: center; color: var(--vscode-descriptionForeground); font-size: 12px;';
		const icon = append(box, $('span'));
		icon.className = ThemeIcon.asClassName(kind === 'error' ? Codicon.error : Codicon.rootFolder);
		icon.style.fontSize = '20px';
		if (kind === 'error') {
			icon.style.color = 'var(--vscode-errorForeground)';
		}
		const text = append(box, $('div', undefined, message));
		text.style.maxWidth = '100%';
		text.style.overflowWrap = 'anywhere';
		const label = kind === 'error' ? localize('anyagent.workspaces.retry', "Retry") : localize('anyagent.workspaces.createWorkspace', "Create Workspace...");
		const button = append(box, $(kind === 'error' ? 'button.anyagent-workspaces-retry' : 'button.anyagent-workspaces-add'));
		button.textContent = label;
		button.title = kind === 'error' ? localize('anyagent.workspaces.retryTooltip', "Load the workspaces again") : label;
		button.style.cssText = 'padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px; cursor: pointer; background: var(--vscode-button-background); color: var(--vscode-button-foreground); font-size: 12px;';
		button.addEventListener('click', () => {
			if (kind === 'error') {
				this._treeLoad.reset();
				this._syncIdentityPlaceholder();
				this.renderContent();
			} else {
				this.showCreateWorkspaceModal();
			}
		});
		if (kind === 'empty') {
			// UI-85: register a workspace folder that already exists (no files are written)
			const addExisting = append(box, $('button.anyagent-workspaces-add-existing'));
			addExisting.textContent = localize('anyagent.workspaces.addExistingWorkspace', "Add Existing Workspace...");
			addExisting.title = localize('anyagent.workspaces.addExistingWorkspaceTooltip', "Add a workspace folder that already exists to the list (its files are not changed)");
			addExisting.style.cssText = 'padding: 4px 12px; border: 1px solid var(--vscode-button-border, transparent); border-radius: 4px; cursor: pointer; background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font-size: 12px;';
			addExisting.addEventListener('click', () => this.commandService.executeCommand(ADD_EXISTING_WORKSPACE_COMMAND_ID));
			// UI-285: one click to a page for studying
			const learn = append(box, $<HTMLButtonElement>('button.anyagent-workspaces-learn'));
			learn.textContent = localize('anyagent.workspaces.startLearning', "Start Learning");
			learn.title = localize('anyagent.workspaces.startLearningTooltip', "Make a workspace with a page to read, take quizzes and play audio or video");
			learn.style.cssText = addExisting.style.cssText;
			learn.addEventListener('click', async () => {
				learn.disabled = true;
				await this.openLearningPage(l => l.start(this.environmentService.userHome));
				learn.disabled = false;
			});
		}
	}

	/** One page at a time: a second click while it is being made does nothing. */
	private _openingLearningPage = false;

	/** UI-285: makes (or finds) a learning page and opens it; says what is missing on it or which step failed. */
	private async openLearningPage(make: (learning: LearningStart) => Promise<ILearningPage>): Promise<void> {
		if (this._openingLearningPage) {
			return;
		}
		this._openingLearningPage = true;
		try {
			const page = await make(this.instantiationService.createInstance(LearningStart));
			const workspaceKey = this.getCanonicalId(page.workspace);
			this.expandedWorkspaces.add(workspaceKey);
			await this.revealWorkspace(page.workspace);
			await this.editorService.openEditor(new EntityDetailEditorInput(page.ticket, basename(page.ticket)), { pinned: true });
			if (page.missing.length > 0) {
				this.notificationService.warn(localize('anyagent.workspaces.learningMissing', "The page opened without {0}, because it could not be installed. You can add it later from the Market.\nOriginal error: {1}", page.missing.map(m => m.name).join(', '), page.missing.map(m => m.error).join('\n')));
			}
		} catch (err) {
			this.notificationService.error(localize('anyagent.workspaces.learningFailed', "The learning page is not ready. {0}", err instanceof Error ? err.message : String(err)));
		} finally {
			this._openingLearningPage = false;
		}
	}

	/** UI-285: a new learning page in the selected workspace; without any workspace the same as Start Learning. */
	private async newLearningPage(): Promise<void> {
		const workspaces = await this.workspacesExplorerService.getWorkspaces();
		const target = workspaces.find(w => this.getCanonicalId(w.id) === this.selectedWorkspaceId) ?? workspaces.find(w => w.isCurrent) ?? workspaces.at(0);
		await this.openLearningPage(l => target ? l.newPage(target.uri) : l.start(this.environmentService.userHome));
	}

	/** The look {@link updateSelectionVisuals} gave an element last. */
	private readonly _looks = new WeakMap<HTMLElement, string>();

	private updateSelectionVisuals(): void {
		// (UI-265: a style is written only when it is another one, and the row under the pointer keeps its look)
		const look = (el: HTMLElement, background: string, border: string) => {
			const sig = `${background}|${border}`;
			if (this._looks.get(el) !== sig) {
				this._looks.set(el, sig);
				el.style.backgroundColor = background;
				el.style.border = border;
			}
		};
		if (this.treeBoxEl) {
			// Workspace cards are the direct children of the tree box
			const wsCards = Array.from(this.treeBoxEl.children).filter(el => el.classList.contains('workspace-item-card'));
			for (let i = 0; i < wsCards.length; i++) {
				const card = wsCards[i] as HTMLElement;
				const wsId = card.getAttribute('data-ws-id');
				if (wsId && wsId === this.selectedWorkspaceId) {
					look(card, 'rgba(56, 189, 248, 0.12)', '1px solid #38bdf8');
				} else {
					look(card, 'rgba(255, 255, 255, 0.03)', '1px solid rgba(255, 255, 255, 0.07)');
				}
			}
		}

		for (const entry of this.renderedOrder) {
			const isSelected = this.selectedItemIds.has(entry.canonicalId);
			if (isSelected) {
				look(entry.rowEl, 'rgba(56, 189, 248, 0.25)', '1px solid #38bdf8');
			} else {
				look(entry.rowEl, 'transparent', '1px solid transparent');
			}
		}

		if (!this.batchActionBarEl) {
			return;
		}
		const selectedNow = () => this.renderedOrder.filter(r => this.selectedItemIds.has(r.canonicalId));
		const selectedEntries = selectedNow();
		const barFor = selectedEntries.length > 1 ? selectedEntries.map(r => r.canonicalId).join('\n') : '';
		if (barFor === this._batchBarFor) {
			return; // the same selection: its buttons stay
		}
		this._batchBarFor = barFor;
		if (selectedEntries.length <= 1) {
			this.batchActionBarEl.style.display = 'none';
			clearNode(this.batchActionBarEl);
			return;
		}

		this.batchActionBarEl.style.display = 'flex';
		clearNode(this.batchActionBarEl);

		const leftInfo = append(this.batchActionBarEl, $('span', {
			style: 'font-size: 11px; font-weight: 600; color: #38bdf8; white-space: nowrap;'
		}, `${selectedEntries.length} Selected`));

		const actionsGroup = append(this.batchActionBarEl, $('div', {
			style: 'display: flex; align-items: center; gap: 4px; flex-wrap: wrap;'
		}));

		// Select All Siblings button
		const selectSiblingsBtn = append(actionsGroup, $('button', {
			style: 'padding: 2px 6px; font-size: 10px; border-radius: 3px; cursor: pointer; background: rgba(56, 189, 248, 0.14); border: 1px solid rgba(56, 189, 248, 0.35); color: #38bdf8; font-weight: 500;'
		}, 'All Siblings'));
		selectSiblingsBtn.title = 'Select all sibling tickets in the same folder';
		selectSiblingsBtn.onclick = (e) => {
			e.stopPropagation();
			const parentPaths = new Set(selectedNow().map(s => s.parentFolderUri.toString()));
			for (const entry of this.renderedOrder) {
				if (parentPaths.has(entry.parentFolderUri.toString()) && entry.child.type !== 'file') {
					this.selectedItemIds.add(entry.canonicalId);
				}
			}
			this.updateSelectionVisuals();
		};

		// Batch Delete button
		const delBtn = append(actionsGroup, $('button', {
			style: 'padding: 2px 7px; font-size: 10px; border-radius: 3px; cursor: pointer; background: rgba(239, 68, 68, 0.2); border: 1px solid rgba(239, 68, 68, 0.5); color: #f87171; font-weight: 600; display: flex; align-items: center; gap: 3px;'
		}));
		append(delBtn, $('span' + ThemeIcon.asCSSSelector(Codicon.trash), { style: 'font-size: 10px;' }));
		append(delBtn, $('span', {}, `Delete (${selectedEntries.length})`));
		delBtn.title = 'Delete all selected tickets/items (Move to Trash)';
		delBtn.onclick = async (e) => {
			e.stopPropagation();
			await this.deleteSelectedItems(selectedNow().map(s => s.child));
		};

		// Clear selection button
		const clearBtn = append(actionsGroup, $('button', {
			style: 'padding: 2px 5px; font-size: 10px; border-radius: 3px; cursor: pointer; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.15); color: inherit; opacity: 0.8;'
		}, '\u2715'));
		clearBtn.title = 'Clear selection (Esc)';
		clearBtn.onclick = (e) => {
			e.stopPropagation();
			this.selectedItemIds.clear();
			this.updateSelectionVisuals();
		};
		void leftInfo;
	}

	/** CI-118: the relation logic shared with the AI ticket tools (delete, move, check). */
	private _relationOpsInstance: TicketRelationOps | undefined;
	private get _relationOps(): TicketRelationOps {
		return this._relationOpsInstance ??= new TicketRelationOps(this.fileService, this.workspacesExplorerService);
	}

	/** Closes the open editors of `folders` and everything below them (before they are moved or deleted). */
	private async _closeEditorsUnder(folders: readonly URI[]): Promise<void> {
		const toClose = this.editorService.getEditors(EditorsOrder.SEQUENTIAL).filter(({ editor }) => {
			// UI-136: a ticket page (EntityDetailEditorInput) names its folder in `entityUri` (its resource is a page URI)
			const target = (editor as EditorInput & { workflowUri?: URI; entityUri?: URI }).workflowUri || (editor as EditorInput & { entityUri?: URI }).entityUri || editor.resource;
			return !!target && folders.some(f => this.uriIdentityService.extUri.isEqualOrParent(target, f));
		});
		if (toClose.length > 0) {
			try {
				await this.editorService.closeEditors(toClose);
			} catch {
				// an editor that refuses to close stays open; its file operation still runs
			}
		}
	}

	/**
	 * CI-118: "Move to...": picks a new parent (the workspace root or any ticket of the same workspace except the ticket
	 * itself and its descendants) and moves the ticket folder there with the shared logic (Ticket Paths rewritten, a
	 * move record on the ticket).
	 */
	private async _moveTicketTo(item: IWorkspaceChildItem, ticketId: string): Promise<void> {
		const ops = this._relationOps;
		const root = await ops.workspaceRootOf(item.uri);
		if (!root) {
			this.notificationService.error(`Could not move ${ticketId}: no workspace contains ${item.uri.fsPath}.`);
			return;
		}
		const all = await ops.scanWorkspaceTickets(root);
		const currentParent = dirname(item.uri);
		interface IMovePick extends IQuickPickItem { readonly target: URI; readonly current: boolean }
		const picks: IMovePick[] = all
			.filter(t => !t.removed && !this.uriIdentityService.extUri.isEqualOrParent(t.folderUri, item.uri))
			.map(t => {
				const current = this.uriIdentityService.extUri.isEqual(t.folderUri, currentParent);
				return {
					label: t.isWorkspaceRoot ? 'Workspace root' : t.id,
					description: `${t.isWorkspaceRoot ? basename(root) : t.title}${current ? ' (current parent)' : ''}`,
					detail: `Ticket Path: ${t.ticketPath}`,
					target: t.folderUri,
					current
				};
			});
		const quickInputService = this.instantiationService.invokeFunction(accessor => accessor.get(IQuickInputService));
		const pick = await quickInputService.pick(picks, {
			title: `Move ${ticketId} to...`,
			placeHolder: `New parent of ${ticketId} (its child tickets move with it)`,
			matchOnDescription: true,
			matchOnDetail: true
		});
		if (!pick) {
			return;
		}
		if (pick.current) {
			this.notificationService.info(`${ticketId} is already directly under ${pick.label}.`);
			return;
		}
		await this._closeEditorsUnder([item.uri]);
		try {
			const res = await ops.moveTicket(item.uri, pick.target, 'User', root);
			if (res.success) {
				this.notificationService.status(`Moved ${ticketId}: ${res.from} -> ${res.to}.`, { hideAfter: 3000 });
			} else {
				this.notificationService.warn(`Moved ${ticketId} to ${res.to}, but: ${res.failed.map(f => `${f.ticket_id}: ${f.error}`).join('; ')}`);
			}
		} catch (err) {
			this.notificationService.error(`Could not move ${ticketId}: ${err instanceof Error ? err.message : String(err)}`);
		}
		this.workspacesExplorerService.refreshCaches(root);
		this.selectedItemIds.clear();
		this.selectedItemId = undefined;
		await this.renderContent();
	}

	/**
	 * UI-92: "Move Selected (N Tickets) to...": one target for all selected tickets (the workspace root or any ticket of
	 * the same workspace except the selected tickets and their descendants). Plain files / folders in the selection
	 * refuse the move. Everything is validated before anything moves (shared `TicketRelationOps.moveTickets`); each
	 * ticket then moves with the single-move rules. A selected ticket inside another selected one travels with it.
	 */
	private async _moveSelectedTicketsTo(items: readonly IWorkspaceChildItem[]): Promise<void> {
		const labelOf = (it: IWorkspaceChildItem) => it.ticketId || this.workspacesExplorerService.getMetadataSnapshot(it.uri)?.ticketId || it.code || it.name;
		const nonTickets = items.filter(it => !this._isTicketItem(it));
		if (nonTickets.length > 0) {
			this.notificationService.error(`Nothing was moved: only tickets can be moved. Deselect these ${nonTickets.length} item(s) that are not tickets: ${nonTickets.map(it => it.name).join(', ')}`);
			return;
		}
		const ops = this._relationOps;
		const root = await ops.workspaceRootOf(items[0].uri);
		if (!root) {
			this.notificationService.error(`Nothing was moved: no workspace contains ${items[0].uri.fsPath}.`);
			return;
		}
		const extUri = this.uriIdentityService.extUri;
		const top = this._topLevelItems(items);
		const all = await ops.scanWorkspaceTickets(root);
		const parents = top.map(it => dirname(it.uri));
		const commonParent = parents.every(p => extUri.isEqual(p, parents[0])) ? parents[0] : undefined;
		interface IMovePick extends IQuickPickItem { readonly target: URI; readonly current: boolean }
		const picks: IMovePick[] = all
			.filter(t => !t.removed && !items.some(it => extUri.isEqualOrParent(t.folderUri, it.uri)))
			.map(t => {
				const current = !!commonParent && extUri.isEqual(t.folderUri, commonParent);
				return {
					label: t.isWorkspaceRoot ? 'Workspace root' : t.id,
					description: `${t.isWorkspaceRoot ? basename(root) : t.title}${current ? ' (current parent)' : ''}`,
					detail: `Ticket Path: ${t.ticketPath}`,
					target: t.folderUri,
					current
				};
			});
		const n = top.length;
		const quickInputService = this.instantiationService.invokeFunction(accessor => accessor.get(IQuickInputService));
		const pick = await quickInputService.pick(picks, {
			title: `Move ${n} selected ticket(s) to...`,
			placeHolder: `New parent of ${top.map(labelOf).slice(0, 6).join(', ')}${n > 6 ? ', ...' : ''} (their child tickets move with them)`,
			matchOnDescription: true,
			matchOnDetail: true
		});
		if (!pick) {
			return;
		}
		if (pick.current) {
			this.notificationService.info(`The selected tickets are already directly under ${pick.label}.`);
			return;
		}
		const targetName = pick.label === 'Workspace root' ? 'the workspace root' : pick.label;
		let plan;
		try {
			plan = await ops.planMoveTickets(items.map(it => it.uri), pick.target, root);
		} catch (err) {
			this.notificationService.error(`Nothing was moved: ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		if (plan.problems.length > 0) {
			this.notificationService.error(`Nothing was moved to ${targetName}. ${plan.problems.map(p => `${p.ticket}: ${p.problem}`).join(' | ')}`);
			return;
		}
		await this._closeEditorsUnder(plan.moves.map(m => m.folderUri));
		let res;
		try {
			// UI-136: a progress notification for many tickets ("Moving 5 of 12...")
			res = await this._withBulkProgress(plan.moves.length, report => ops.moveTickets(items.map(it => it.uri), pick.target, 'User', root, index => report(formatBulkProgress('Moving', index, plan.moves.length))));
		} catch (err) {
			this.notificationService.error(err instanceof TicketRelationValidationError
				? `Nothing was moved to ${targetName}. ${err.problems.map(p => `${p.ref}: ${p.problem}`).join(' | ')}`
				: `Nothing was moved: ${err instanceof Error ? err.message : String(err)}`);
			await this.renderContent();
			return;
		}
		const carried = res.carried.length > 0 ? ` (${res.carried.map(c => `${c.ticket_id} with ${c.with}`).join(', ')})` : '';
		if (res.success) {
			this.notificationService.status(`Moved ${res.moved.length} ticket(s) to ${targetName}${carried}.`, { hideAfter: 3000 });
		} else {
			// UI-136: a plain sentence (what moved, what did not), then the original error
			const moved = res.moved.map(m => m.ticket_id);
			const notMoved = res.not_moved.map(m => m.ticket_id);
			this.notificationService.error(`The move stopped: moved ${moved.length > 0 ? moved.join(', ') : 'none'} to ${targetName}; not moved: ${notMoved.length > 0 ? notMoved.join(', ') : 'none'}. Original error: ${res.error}`);
		}
		// keep the moved tickets selected and visible under the target
		this.workspacesExplorerService.refreshCaches(root);
		this.selectedItemIds.clear();
		const movedUris = plan.moves.slice(0, res.moved.length).map(m => URI.joinPath(pick.target, basename(m.folderUri)));
		for (const uri of movedUris) {
			this.selectedItemIds.add(this.getCanonicalId(uri));
		}
		this.selectedItemId = movedUris.length > 0 ? this.getCanonicalId(movedUris[movedUris.length - 1]) : undefined;
		this.lastSelectedAnchorId = this.selectedItemId;
		if (!extUri.isEqual(pick.target, root)) {
			this.expandedWorkspaces.add(this.getCanonicalId(pick.target));
		}
		await this.renderContent();
	}

	/**
	 * CI-118: "Check Ticket Relations" on a workspace card: the read-only check (dangling / Removed / one-sided links and
	 * dependencies, missing or wrong Ticket Paths; CI-135: tickets waiting for each other, two-way links) shown in a
	 * dialog; Fix runs only after a second confirmation.
	 */
	private async _checkTicketRelations(ws: IWorkspaceItem): Promise<void> {
		const root = ws.uri.path.endsWith('.code-workspace') ? dirname(ws.uri) : ws.uri;
		let report;
		try {
			report = await this._relationOps.checkRelations(root);
		} catch (err) {
			this.notificationService.error(`Could not check the ticket relations of '${ws.name}': ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		const fullText = formatTicketRelationReport(ws.name, report.tickets_checked, report.issues);
		const buttons: { label: string; run: () => 'fix' | 'copy' }[] = [];
		if (report.fixable_count > 0) {
			buttons.push({ label: `Fix ${report.fixable_count} Issue(s)...`, run: () => 'fix' });
		}
		if (report.issue_count > 0) {
			buttons.push({ label: 'Copy Report', run: () => 'copy' });
		}
		const { result } = await this.dialogService.prompt<'fix' | 'copy' | 'close'>({
			type: report.issue_count > 0 ? 'warning' : 'info',
			message: report.issue_count > 0 ? `Ticket relations of '${ws.name}': ${report.issue_count} issue(s)` : `Ticket relations of '${ws.name}': no issues`,
			detail: formatTicketRelationReport(ws.name, report.tickets_checked, report.issues, 30),
			buttons,
			cancelButton: { label: 'Close', run: () => 'close' }
		});
		if (result === 'copy') {
			await this.clipboardService.writeText(fullText);
			this.notificationService.status(`Copied the relation report of '${ws.name}'.`, { hideAfter: 3000 });
			return;
		}
		if (result !== 'fix') {
			return;
		}
		const confirm = await this.dialogService.confirm({
			type: 'warning',
			message: `Fix ${report.fixable_count} relation issue(s) in '${ws.name}'?`,
			detail: 'Links and dependencies to missing or Removed tickets are removed, a missing Linked By is added to the linked ticket, a Linked By without the matching Link To is removed, and Ticket Paths are written from the folders. Each change is recorded in the ticket\'s history. Duplicate Ticket IDs, tickets that wait for each other and two tickets linking to each other are not changed: you decide which entry to remove.',
			primaryButton: 'Fix',
			cancelButton: 'Cancel'
		});
		if (!confirm.confirmed) {
			return;
		}
		const fix = await this._relationOps.fixRelationIssues(root, 'User');
		if (fix.success) {
			this.notificationService.info(`Fixed the relations of ${fix.fixed.length} ticket(s) in '${ws.name}'.${fix.not_fixed.length > 0 ? ` ${fix.not_fixed.length} issue(s) need a manual fix.` : ''}`);
		} else {
			this.notificationService.error(`Fixed ${fix.fixed.length} ticket(s) in '${ws.name}'; could not fix: ${fix.failed.map(f => `${f.ticket_id} (${f.error})`).join('; ')}`);
		}
		await this.renderContent();
	}

	/** Drops items lying inside another item of the list (their ancestor's delete / removal covers them). */
	private _topLevelItems(items: readonly IWorkspaceChildItem[]): IWorkspaceChildItem[] {
		const unique = new Map<string, IWorkspaceChildItem>();
		for (const item of items) {
			unique.set(item.uri.toString(), item);
		}
		const all = [...unique.values()];
		return all.filter(item => !all.some(other => other !== item && this.uriIdentityService.extUri.isEqualOrParent(item.uri, other.uri)));
	}

	private _isTicketItem(item: IWorkspaceChildItem): boolean {
		return item.type !== 'file' && item.type !== 'folder';
	}

	/** One line per failed step of a shared delete / removal (CI-118). */
	private _deleteFailureLines(res: ITicketDeleteResult): string[] {
		return [
			...res.errors,
			...res.references_failed.map(f => `${f.field} ${f.id} in ${f.ticket_id} not marked Invalid (${f.error})`),
			...res.records_failed.map(f => `no record on ${f.ticket_id} (${f.error})`),
			...res.status_failed.map(f => `status of ${f.ticket_id} not set (${f.error})`)
		];
	}

	private async deleteSelectedItems(explicitItems?: IWorkspaceChildItem[]): Promise<void> {
		const rawItems = explicitItems && explicitItems.length > 0
			? explicitItems
			: this.renderedOrder.filter(r => this.selectedItemIds.has(r.canonicalId)).map(r => r.child);

		if (rawItems.length === 0) {
			return;
		}

		// Deduplicate and filter out descendants whose parent directory is also in the delete list
		const topLevelItems = this._topLevelItems(rawItems);

		const itemLabels = topLevelItems.slice(0, 8).map(it => {
			const snap = this.workspacesExplorerService.getMetadataSnapshot(it.uri);
			const tid = it.ticketId || snap?.ticketId || it.code || it.name;
			const title = it.title || snap?.title || '';
			return title && title !== tid ? `${tid}: ${title}` : tid;
		});
		if (topLevelItems.length > 8) {
			itemLabels.push(`...and ${topLevelItems.length - 8} more`);
		}

		const hasTickets = topLevelItems.some(it => this._isTicketItem(it));
		const confirmRes = await this.dialogService.confirm({
			type: 'warning',
			message: topLevelItems.length === 1
				? `Delete '${itemLabels[0]}'?`
				: `Delete ${topLevelItems.length} selected items?`,
			detail: `The following item(s) will be moved to Trash:\n\n${itemLabels.map(l => `• ${l}`).join('\n')}${hasTickets ? '\n\nTheir child tickets go with them. Their entries in Link To, Linked By and Depends On of the other tickets are first marked Invalid (kept, not removed).' : ''}`,
			primaryButton: topLevelItems.length === 1 ? 'Delete' : `Delete ${topLevelItems.length} Items`,
			cancelButton: 'Cancel'
		});

		if (!confirmRes.confirmed) {
			return;
		}

		// Close any open editor tabs belonging to the deleted items
		await this._closeEditorsUnder(topLevelItems.map(it => it.uri));

		// UI-136: the tickets go through one shared batch (each workspace scanned once), with a progress notification
		// ("Deleting 5 of 12...") and an end message that lists every item not deleted with its original error
		const total = topLevelItems.length;
		const tickets = topLevelItems.filter(it => this._isTicketItem(it));
		const plainItems = topLevelItems.filter(it => !this._isTicketItem(it));
		const failed: IBulkFailure[] = [];
		const incomplete: IBulkFailure[] = [];
		let invalidatedEntries = 0;
		await this._withBulkProgress(total, async report => {
			// CI-118: the shared logic of anyagent_delete_ticket (references marked Invalid and records written first)
			const outcomes = tickets.length === 0 ? [] : await this._relationOps.deleteTicketTrees(tickets.map(it => it.uri), { mode: 'trash', actor: 'User', source: 'Workspaces pane: Delete' },
				index => report(formatBulkProgress('Deleting', index, total)));
			outcomes.forEach((o, i) => {
				const label = this._bulkLabel(tickets[i]);
				if (!o.result) {
					failed.push({ label, error: o.error ?? 'unknown error' });
					return;
				}
				invalidatedEntries += o.result.references_invalidated.length;
				const lines = this._deleteFailureLines(o.result);
				if (!o.result.moved_to_os_trash) {
					failed.push({ label, error: lines.join('; ') || 'not moved to the Trash' });
				} else if (lines.length > 0) {
					incomplete.push({ label, error: lines.join('; ') });
				}
			});
			for (let j = 0; j < plainItems.length; j++) {
				const item = plainItems[j];
				const label = this._bulkLabel(item);
				report(formatBulkProgress('Deleting', tickets.length + j, total));
				if (item.type === 'folder') {
					// a plain folder may hold tickets: their entries in the other tickets' relations are marked Invalid first
					try {
						const root = await this._relationOps.workspaceRootOf(item.uri);
						if (root) {
							const all = await this._relationOps.scanWorkspaceTickets(root);
							const inside = all.filter(t => this.uriIdentityService.extUri.isEqualOrParent(t.folderUri, item.uri));
							if (inside.length > 0) {
								const refs = await this._relationOps.invalidateReferences(all, inside.map(t => t.id), inside, 'User');
								invalidatedEntries += refs.invalidated.length;
								if (refs.failed.length > 0) {
									incomplete.push({ label, error: refs.failed.map(f => `${f.field} ${f.id} in ${f.ticket_id} not marked Invalid (${f.error})`).join('; ') });
								}
							}
						}
					} catch (err) {
						incomplete.push({ label, error: err instanceof Error ? err.message : String(err) });
					}
				}
				try {
					await this.fileService.del(item.uri, { recursive: true, useTrash: true });
				} catch {
					try {
						await this.fileService.del(item.uri, { recursive: true, useTrash: false });
					} catch (err) {
						failed.push({ label, error: err instanceof Error ? err.message : String(err) });
					}
				}
			}
		});

		this.selectedItemIds.clear();
		this.selectedItemId = undefined;
		this.lastSelectedAnchorId = undefined;
		this._showBulkResult(formatBulkResult({
			total, doneVerb: 'Deleted', notDoneVerb: 'deleted', noun: plainItems.length === 0 ? 'ticket' : 'item', failed, incomplete,
			extra: invalidatedEntries > 0 ? `${invalidatedEntries} relation entr${invalidatedEntries === 1 ? 'y' : 'ies'} marked Invalid.` : undefined
		}));
		await this.renderContent();
	}

	/** UI-136: the ID (else the name) of a row, for progress and end messages. */
	private _bulkLabel(item: IWorkspaceChildItem): string {
		return item.ticketId || this.workspacesExplorerService.getMetadataSnapshot(item.uri)?.ticketId || item.code || item.name;
	}

	/**
	 * UI-136: runs a bulk action on `total` rows; from 2 rows on, a progress notification shows each step's line
	 * ("Deleting 5 of 12..."), so a long batch is never a silent wait.
	 */
	private async _withBulkProgress<T>(total: number, task: (report: (message: string) => void) => Promise<T>): Promise<T> {
		if (total <= 1) {
			return task(() => { });
		}
		const progressService = this.instantiationService.invokeFunction(accessor => accessor.get(IProgressService));
		return progressService.withProgress({ location: ProgressLocation.Notification, delay: 0 }, progress => task(message => progress.report({ message })));
	}

	/** UI-136: the end message of a bulk action: a notification (error / warning / info), never nothing. */
	private _showBulkResult(result: IBulkResultMessage): void {
		this.notificationService.notify({ severity: result.severity === 'error' ? Severity.Error : result.severity === 'warning' ? Severity.Warning : Severity.Info, message: result.message });
	}

	/** UI-91: moves a workspace folder to the OS trash after the user confirms, then takes it off the list. */
	private async _moveWorkspaceToTrash(ws: IWorkspaceItem): Promise<void> {
		const target = ws.uri.path.endsWith('.code-workspace') ? URI.joinPath(ws.uri, '..') : ws.uri;
		const res = await this.dialogService.confirm({
			type: 'warning',
			message: `Move workspace '${ws.name}' to the Trash?`,
			detail: `The whole folder goes to the Trash:\n${target.fsPath}\n\nYou can put it back from the Trash.`,
			primaryButton: 'Move to Trash',
			cancelButton: 'Cancel'
		});
		if (!res.confirmed) {
			return;
		}
		try {
			await this.fileService.del(target, { recursive: true, useTrash: true });
		} catch (err) {
			this.notificationService.error(`Could not move '${ws.name}' to the Trash: ${err}`);
			return;
		}
		await this.workspacesExplorerService.removeWorkspace(ws.uri);
		this.notificationService.status(`Moved '${ws.name}' to the Trash.`, { hideAfter: 3000 });
	}

	private async markSelectedItemsRemoved(explicitItems?: IWorkspaceChildItem[]): Promise<void> {
		const items = explicitItems && explicitItems.length > 0
			? explicitItems
			: this.renderedOrder.filter(r => this.selectedItemIds.has(r.canonicalId)).map(r => r.child);
		if (items.length === 0) {
			return;
		}
		// CI-118: the shared logic of anyagent_delete_ticket: each ticket and its children become Removed after their IDs
		// were marked Invalid in Link To / Linked By / Depends On of the other tickets (CI-130); each one gets a record.
		// UI-136: one shared batch (each workspace scanned once), progress for many, an end message that is never silent
		const tickets = this._topLevelItems(items).filter(it => this._isTicketItem(it));
		let cascaded = 0;
		let invalidatedEntries = 0;
		const failed: IBulkFailure[] = [];
		const incomplete: IBulkFailure[] = [];
		await this._withBulkProgress(tickets.length, async report => {
			const outcomes = await this._relationOps.deleteTicketTrees(tickets.map(it => it.uri), { mode: 'remove', actor: 'User', source: 'Workspaces pane: Remove from Workspace' },
				index => report(formatBulkProgress('Removing', index, tickets.length)));
			outcomes.forEach((o, i) => {
				const label = this._bulkLabel(tickets[i]);
				if (!o.result) {
					failed.push({ label, error: o.error ?? 'unknown error' });
					return;
				}
				cascaded += o.result.cascaded_child_tickets.length;
				invalidatedEntries += o.result.references_invalidated.length;
				const lines = this._deleteFailureLines(o.result);
				if (!o.result.status_set_to) {
					failed.push({ label, error: lines.join('; ') || 'status not set' });
				} else if (lines.length > 0) {
					incomplete.push({ label, error: lines.join('; ') });
				}
			});
		});
		this.selectedItemIds.clear();
		const extras = [
			cascaded > 0 ? `${countNoun(cascaded, 'child ticket')} removed with them.` : '',
			invalidatedEntries > 0 ? `${invalidatedEntries} relation entr${invalidatedEntries === 1 ? 'y' : 'ies'} marked Invalid.` : ''
		].filter(Boolean).join(' ');
		this._showBulkResult(formatBulkResult({ total: tickets.length, doneVerb: 'Removed', notDoneVerb: 'removed', noun: 'ticket', failed, incomplete, extra: extras || undefined }));
		await this.renderContent();
	}

	/**
	 * Restores removed tickets (UI-19): each one gets back the status it had before its removal (from its CI-50 change
	 * log, else the lifecycle's initial status), recorded with actor User.
	 */
	private async _restoreTickets(items: readonly IWorkspaceChildItem[]): Promise<void> {
		const messages: string[] = [];
		let failed = 0;
		for (const item of items) {
			try {
				const result = await this.workspacesExplorerService.restoreEntity(item.uri, 'User');
				const name = item.title || item.name;
				messages.push(result.changed ? `${describeRestoreDecision(result, name)}.` : `'${name}' is not removed (${result.status || 'no status'}); left unchanged.`);
			} catch (err) {
				failed++;
				this.notificationService.error(`Failed to restore '${item.name}': ${err}`);
			}
		}
		if (messages.length === 1) {
			this.notificationService.info(messages[0]);
		} else if (messages.length > 1) {
			this.notificationService.info(`${messages.length} ticket(s) processed${failed > 0 ? `, ${failed} failed` : ''}: ${messages.join(' ')}`);
		}
		this.selectedItemIds.clear();
		await this.renderContent();
	}

	/**
	 * Reads the status filter: the hidden categories (migrating the UI-15 boolean "Hide Done & Removed" key once, UI-16)
	 * and the hidden status names (CI-95).
	 */
	private _loadHiddenStatusCategories(): StatusFilter {
		const raw = this._storageService.get(HIDDEN_STATUS_CATEGORIES_STORAGE_KEY, StorageScope.PROFILE);
		const legacyRaw = this._storageService.get(LEGACY_HIDE_FINISHED_TICKETS_STORAGE_KEY, StorageScope.PROFILE);
		const hidden = resolveHiddenCategories(raw, legacyRaw === undefined ? undefined : legacyRaw === 'true');
		if (legacyRaw !== undefined) {
			if (raw === undefined) {
				this._storageService.store(HIDDEN_STATUS_CATEGORIES_STORAGE_KEY, serializeHiddenCategories(hidden), StorageScope.PROFILE, StorageTarget.USER);
			}
			this._storageService.remove(LEGACY_HIDE_FINISHED_TICKETS_STORAGE_KEY, StorageScope.PROFILE);
		}
		return new StatusFilter(hidden, parseHiddenStatusNames(this._storageService.get(HIDDEN_STATUS_NAMES_STORAGE_KEY, StorageScope.PROFILE)));
	}

	private _setHiddenStatusCategories(hidden: StatusFilter, filterIcon: HTMLElement): void {
		this._hiddenStatusCategories = hidden;
		// UI-170: tickets shown for now from a problem list follow the new filter
		this._revealedDespiteFilter.clear();
		this._updateRevealedNote(undefined);
		this._filterPathKeys.clear();
		this._filterPathCollapsed.clear();
		this._storageService.store(HIDDEN_STATUS_CATEGORIES_STORAGE_KEY, serializeHiddenCategories(hidden.categories), StorageScope.PROFILE, StorageTarget.USER);
		if (hidden.statuses.length > 0) {
			this._storageService.store(HIDDEN_STATUS_NAMES_STORAGE_KEY, JSON.stringify(hidden.statuses), StorageScope.PROFILE, StorageTarget.USER);
		} else {
			this._storageService.remove(HIDDEN_STATUS_NAMES_STORAGE_KEY, StorageScope.PROFILE);
		}
		this._updateStatusFilterIcon(filterIcon);
		this.renderContent();
	}

	private _updateStatusFilterIcon(icon: HTMLElement): void {
		const active = this._hiddenStatusCategories.size > 0;
		icon.className = ThemeIcon.asClassName(active ? Codicon.filterFilled : Codicon.filter);
		icon.style.opacity = active ? '1' : '0.7';
		icon.style.color = active ? '#38bdf8' : '';
		icon.title = describeStatusFilter(this._hiddenStatusCategories);
	}

	/** Ticket rows have a status / priority; files, folders and workspaces do not (UI-18). */
	private static _hasStatusSemantics(item: IWorkspaceChildItem): boolean {
		const type = (item.type || '').toLowerCase();
		return type !== 'file' && type !== 'folder' && type !== 'workspace';
	}

	private async _readTicketMd(entityUri: URI): Promise<string | undefined> {
		for (const uri of [URI.joinPath(entityUri, '.agents', 'ticket.md'), URI.joinPath(entityUri, 'ticket.md')]) {
			try {
				// UI-43: Status / Priority follow the data block, which may outgrow the head
				return (await readTicketMdForFields(this.fileService, uri, ['Status', 'Priority'], 16384)).text;
			} catch {
				// try the next location
			}
		}
		return undefined;
	}

	/**
	 * "Set Status" / "Set Priority" submenus of a ticket row (UI-18). They apply to every selected ticket (files,
	 * folders, agents skipped); statuses come from the right-clicked ticket's effective lifecycle and a ticket whose
	 * lifecycle lacks the picked status is left unchanged. Writes are recorded by CI-50 with actor User.
	 */
	private async _createSetStatusPriorityMenus(child: IWorkspaceChildItem, selectedChildren: readonly IWorkspaceChildItem[]): Promise<IAction[]> {
		if (!MainWorkspaceViewPane._hasStatusSemantics(child)) {
			return [];
		}
		const targets = (selectedChildren.length > 1 ? selectedChildren : [child]).filter(c => MainWorkspaceViewPane._hasStatusSemantics(c));
		if (targets.length === 0) {
			return [];
		}
		// CI-95: each ticket's statuses come from its template
		const lifecycleOf = (item: IWorkspaceChildItem) => this.workspacesExplorerService.getStatusInfoForTicket(item.uri, item.type);
		const current = await Promise.all(targets.map(async item => {
			const text = await this._readTicketMd(item.uri);
			return {
				item,
				status: (text !== undefined ? readTicketStatus(text) : undefined) ?? item.status,
				priority: (text !== undefined ? readTopLevelMetadata(text, 'Priority') : undefined) || DEFAULT_TICKET_PRIORITY
			};
		}));
		const allHave = (field: 'status' | 'priority', value: string) => current.every(c => (c[field] ?? '').trim().toLowerCase() === value.toLowerCase());
		const suffix = targets.length > 1 ? ` (${targets.length} Tickets)` : '';

		// UI-136: progress for many tickets, one end message for several (failures with their original errors)
		const runForAll = async (label: string, value: string, apply: (item: IWorkspaceChildItem) => Promise<boolean>) => {
			const failed: IBulkFailure[] = [];
			const skipped: string[] = [];
			await this._withBulkProgress(targets.length, async report => {
				for (let i = 0; i < targets.length; i++) {
					const item = targets[i];
					report(formatBulkProgress(`Setting ${label}`, i, targets.length));
					try {
						if (!await apply(item)) {
							skipped.push(this._bulkLabel(item));
						}
					} catch (err) {
						failed.push({ label: this._bulkLabel(item), error: err instanceof Error ? err.message : String(err) });
						console.error(`[WorkspacesExplorer] Failed to set ${label} of '${item.name}':`, err);
					}
				}
			});
			if (failed.length > 0 || skipped.length > 0 || targets.length > 1) {
				const res = formatBulkResult({
					total: targets.length - skipped.length, doneVerb: `Set ${label} to ${value} for`, notDoneVerb: 'changed', noun: 'ticket', failed,
					extra: skipped.length > 0 ? `${countNoun(skipped.length, 'ticket')} skipped (${value} is not in their lifecycle): ${skipped.join(', ')}.` : undefined
				});
				this._showBulkResult(res.severity === 'info' && skipped.length > 0 ? { severity: 'warning', message: res.message } : res);
			}
			await this.renderContent();
		};

		const ownLifecycle = await lifecycleOf(child);
		const ownCurrent = current.find(c => c.item === child)?.status;
		const groups = groupStatusOptions(ownLifecycle.options, targets.length === 1 ? ownCurrent : undefined);
		const statusActions: IAction[] = [];
		for (const group of groups) {
			if (statusActions.length > 0) {
				statusActions.push(new Separator());
			}
			for (const option of group.items) {
				statusActions.push(toAction({
					id: `set_status_${option.status}`,
					label: option.isOutsideLifecycle ? `${option.status} (not in lifecycle)` : option.status,
					tooltip: `${option.status} (${option.category})`,
					checked: allHave('status', option.status),
					enabled: !option.isOutsideLifecycle,
					run: () => runForAll('status', option.status, async item => {
						const match = findStatusOption((await lifecycleOf(item)).options, option.status);
						if (!match) {
							return false;
						}
						await this.workspacesExplorerService.setEntityStatus(item.uri, match.status, 'User');
						return true;
					})
				}));
			}
		}

		const priorityActions = buildPriorityOptions(targets.length === 1 ? current[0]?.priority : undefined).map(p => toAction({
			id: `set_priority_${p.level}`,
			label: p.isOutsideLevels ? `${p.level} (non-standard)` : p.level,
			checked: allHave('priority', p.level),
			enabled: !p.isOutsideLevels,
			run: () => runForAll('priority', p.level, async item => {
				await this.workspacesExplorerService.setEntityPriority(item.uri, p.level, 'User');
				return true;
			})
		}));

		return [
			new SubmenuAction('set_status', `Set Status${suffix}`, statusActions),
			new SubmenuAction('set_priority', `Set Priority${suffix}`, priorityActions)
		];
	}

	/** "Child Count" submenu of the row / workspace context menus (UI-17); the choice applies to the whole tree. */
	private _createChildCountMenu(): SubmenuAction {
		return new SubmenuAction('child_count_mode', 'Child Count', CHILD_COUNT_MODES.map(({ mode, label }) => toAction({
			id: `child_count_mode_${mode}`,
			label,
			checked: this._childCountMode === mode,
			run: () => {
				this._childCountMode = mode;
				this._storageService.store(CHILD_COUNT_MODE_STORAGE_KEY, mode, StorageScope.PROFILE, StorageTarget.USER);
				this.renderContent();
			}
		})));
	}

	/**
	 * Appends the child-count pill for the ticket / workspace folder `folderUri` (UI-17) and returns its part of the
	 * row's visual signature. Rendering never waits for the scan: a cached (possibly stale) summary is used right away,
	 * and the tree re-renders once a newer summary is ready.
	 */
	private _describeChildCountPill(folderUri: URI, scopeName: string): { readonly sig: string; append(container: HTMLElement): void } {
		const nothing = () => { };
		// the summary is loaded even when the count is off: failing (UI-20) / blocked (UI-34) descendants still show as a red dot
		const summary = this.workspacesExplorerService.peekTicketSubtreeSummary(folderUri);
		this.workspacesExplorerService.getTicketSubtreeSummary(folderUri).then(fresh => {
			if (fresh !== summary) {
				this._scheduleChildCountRender();
			}
		}, () => { /* unreadable folder: no pill */ });
		if (!summary) {
			return { sig: 'pending', append: nothing };
		}
		const filterKey = `${this._hiddenStatusCategories.signature}|${this._showRemovedItems ? '1' : '0'}`;
		let memo = this._childCountMemo.get(summary);
		if (!memo || memo.key !== filterKey) {
			memo = {
				key: filterKey,
				counts: countSubtree(summary, this._hiddenStatusCategories, this._showRemovedItems),
				failing: collectFailingDescendants(summary, this._hiddenStatusCategories, this._showRemovedItems),
				failingCounts: countFailing(summary, this._hiddenStatusCategories, this._showRemovedItems)
			};
			this._childCountMemo.set(summary, memo);
		}
		// UI-20 / UI-32 / UI-34: every ancestor of a problem ticket (failing, or with a Blocked-category status) shows
		// `problems/total` in its pill (only the problem count is red), or a red dot when the count is off. Blocked
		// tickets never add the red error marker on a row; that stays for failing tickets.
		const problemText = describeProblemsBelow(memo.failing);
		const pill = describeChildCountPill(memo.counts, this._childCountMode);
		if (!pill) {
			if (!problemText) {
				return { sig: 'none', append: nothing };
			}
			return {
				sig: `dot:${problemText}`, append: container => {
					const dot = append(container, $('span.ticket-failing-dot', {
						style: 'flex-shrink: 0; width: 7px; height: 7px; border-radius: 50%; background: var(--vscode-errorForeground); border: 1px solid var(--vscode-inputValidation-errorBorder, var(--vscode-errorForeground));'
					}));
					dot.title = `${problemText}\n\n${PROBLEM_LIST_HINT}`;
					this._makeProblemCountClickable(dot, folderUri, scopeName);
				}
			};
		}
		const fraction = problemText ? describeFailingFraction(memo.failingCounts, this._childCountMode, memo.counts) : undefined;
		const title = fraction
			? `${fraction.summary}\n\n${problemText}\n\n${PROBLEM_LIST_HINT}\n\n${pill.tooltip}`
			: problemText ? `${problemText}\n\n${pill.tooltip}` : pill.tooltip;
		const { allBlocked = 0, directBlocked = 0 } = memo.failingCounts;
		return {
			sig: `${this._childCountMode}:${fraction ? `${fraction.numerator}/${fraction.denominator}` : pill.text}:b${allBlocked}.${directBlocked}:${title}`,
			append: container => {
				const style = 'flex-shrink: 0; font-size: 8.5px; line-height: 12px; padding: 0 5px; border-radius: 6px; font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); background: rgba(128, 128, 128, 0.14); border: 1px solid rgba(128, 128, 128, 0.28);';
				const pillEl = append(container, $(fraction ? 'span.ticket-child-count.ticket-child-count-failing' : 'span.ticket-child-count', { style }));
				if (fraction) {
					append(pillEl, $('span.ticket-child-count-failing-num', { style: 'font-weight: 700; color: var(--vscode-errorForeground);' }, fraction.numerator));
					append(pillEl, $('span.ticket-child-count-total', undefined, `/${fraction.denominator}`));
				} else {
					pillEl.textContent = pill.text;
				}
				pillEl.title = title;
				if (fraction) {
					this._makeProblemCountClickable(pillEl, folderUri, scopeName);
				}
			}
		};
	}

	/**
	 * UI-170: the red problem count (or the red dot when the count is off) is a button: a click, Enter or Space opens
	 * the list of the problem tickets below. A pill without problems keeps no handler (a click selects the row as before).
	 */
	private _makeProblemCountClickable(el: HTMLElement, folderUri: URI, scopeName: string): void {
		el.classList.add('ticket-problem-count-button');
		el.setAttribute(OWN_HANDLERS, '1');
		this._problemCountEls.set(this.getCanonicalId(folderUri), el);
		el.style.cursor = 'pointer';
		el.tabIndex = 0;
		el.setAttribute('role', 'button');
		el.setAttribute('aria-haspopup', 'menu');
		el.setAttribute('aria-label', `Problem tickets below ${scopeName}. Press Enter to list them`);
		const open = (e: Event) => {
			e.preventDefault();
			e.stopPropagation();
			void this._showProblemList(el, folderUri, scopeName);
		};
		el.addEventListener('mousedown', e => e.stopPropagation());
		el.addEventListener('click', open);
		el.addEventListener('keydown', (e: KeyboardEvent) => {
			if (e.key === 'Enter' || e.key === ' ') {
				open(e);
			}
		});
	}

	/** UI-170: the live red number of a row / workspace (rows are re-rendered), else the row itself. */
	private _findProblemCountAnchor(folderUri: URI, fallback: HTMLElement): HTMLElement | undefined {
		const el = this._problemCountEls.get(this.getCanonicalId(folderUri));
		// (UI-265: a number that stayed on screen when its row changed is found in the row)
		// eslint-disable-next-line no-restricted-syntax
		return el?.isConnected ? el : fallback.isConnected ? fallback.querySelector<HTMLElement>('.ticket-problem-count-button') ?? fallback : undefined;
	}

	/** UI-170: the problem tickets below `folderUri` under the current filter, from the (cached) sub-tree scan. */
	private async _getProblemTickets(folderUri: URI): Promise<IProblemTicketItem[]> {
		const summary = this.workspacesExplorerService.peekTicketSubtreeSummary(folderUri)
			?? await this.workspacesExplorerService.getTicketSubtreeSummary(folderUri).catch(() => undefined);
		return summary ? listProblemTickets(summary, this._hiddenStatusCategories, this._showRemovedItems) : [];
	}

	/** UI-170: problem-list entries of a row / workspace context menu (only when something below has a problem). */
	private _problemMenuActions(folderUri: URI, scopeName: string, anchor: () => HTMLElement | undefined): IAction[] {
		const summary = this.workspacesExplorerService.peekTicketSubtreeSummary(folderUri);
		const count = summary ? listProblemTickets(summary, this._hiddenStatusCategories, this._showRemovedItems).length : 0;
		if (count === 0) {
			return [];
		}
		return [
			toAction({
				id: 'show_problem_tickets', label: `Show Problem Tickets Below (${count})...`, run: () => {
					const el = anchor();
					if (el) {
						void this._showProblemList(el, folderUri, scopeName);
					}
				}
			}),
			toAction({ id: 'show_only_problem_tickets', label: 'Show Only Problem Tickets in the Tree', run: () => this._showProblemOnly(folderUri, scopeName) })
		];
	}

	/**
	 * UI-170: a small list under the red number: every problem ticket below (ID, title, a plain reason, whether the
	 * status filter hides it). Choosing one reveals it in the tree, selects and opens it; "Show only these in the tree"
	 * switches the tree to the problem tickets and their paths. Arrow keys move, Enter / Space choose, Escape closes.
	 */
	private async _showProblemList(anchor: HTMLElement, folderUri: URI, scopeName: string): Promise<void> {
		this._problemListMenu?.close();
		const items = await this._getProblemTickets(folderUri);
		if (!anchor.isConnected) {
			return;
		}
		this._problemListMenu = this.contextViewService.showContextView({
			getAnchor: () => anchor,
			render: (container) => {
				const store = new DisposableStore();
				const menu = append(container, $('.anyagent-problem-list-menu', {
					style: 'min-width: 260px; max-width: 460px; max-height: 60vh; overflow-y: auto; padding: 4px 0; border-radius: 6px; font-size: 12px; background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); color: var(--vscode-menu-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35))); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);'
				}));
				menu.setAttribute('role', 'menu');
				menu.setAttribute('aria-label', describeProblemListHeading(items, scopeName));
				append(menu, $('div.anyagent-problem-list-heading', { style: 'padding: 3px 10px 5px; font-size: 11px; color: var(--vscode-descriptionForeground);' },
					items.length ? describeProblemListHeading(items, scopeName) : `No problem tickets below ${scopeName} any more`));
				const rows: HTMLElement[] = [];
				const addRow = (row: HTMLElement, onSelect: () => void) => {
					row.setAttribute('role', 'menuitem');
					row.tabIndex = -1;
					rows.push(row);
					const hover = (on: boolean) => {
						row.style.background = on ? 'var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground))' : '';
						row.style.color = on ? 'var(--vscode-menu-selectionForeground, inherit)' : '';
					};
					store.add(addDisposableListener(row, EventType.MOUSE_OVER, () => hover(true)));
					store.add(addDisposableListener(row, EventType.MOUSE_OUT, () => hover(getActiveElement() === row)));
					store.add(addDisposableListener(row, EventType.FOCUS, () => hover(true)));
					store.add(addDisposableListener(row, EventType.BLUR, () => hover(false)));
					const select = (e: Event) => {
						e.preventDefault();
						e.stopPropagation();
						this._problemListMenu?.close();
						onSelect();
					};
					store.add(addDisposableListener(row, EventType.CLICK, select));
					store.add(addDisposableListener(row, EventType.KEY_DOWN, (e: KeyboardEvent) => {
						if (e.key === 'Enter' || e.key === ' ') {
							select(e);
						}
					}));
				};
				const shown = items.slice(0, PROBLEM_LIST_CAP);
				for (const item of shown) {
					const row = append(menu, $('div.anyagent-problem-list-item', { style: 'display: flex; gap: 6px; padding: 4px 10px; cursor: pointer; align-items: flex-start;' }));
					row.setAttribute('data-ticket-id', item.ticketId);
					row.setAttribute('data-hidden-by-filter', item.hiddenByFilter ? '1' : '0');
					row.title = describeProblemListItem(item);
					row.setAttribute('aria-label', row.title);
					const icon = append(row, $('span' + ThemeIcon.asCSSSelector(item.kind === 'failing' ? Codicon.error : Codicon.circleSlash), {
						style: `flex-shrink: 0; margin-top: 1px; font-size: 13px; color: ${item.kind === 'failing' ? 'var(--vscode-errorForeground)' : 'var(--vscode-editorWarning-foreground, var(--vscode-errorForeground))'};`
					}));
					icon.setAttribute('aria-hidden', 'true');
					const text = append(row, $('div', { style: 'display: flex; flex-direction: column; min-width: 0; gap: 1px;' }));
					const line1 = append(text, $('div', { style: 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' }));
					append(line1, $('span.anyagent-problem-list-id', { style: 'font-weight: 600;' }, item.ticketId));
					if (item.title) {
						append(line1, $('span.anyagent-problem-list-title', undefined, ` ${item.title}`));
					}
					append(text, $('div.anyagent-problem-list-reason', { style: 'font-size: 11px; opacity: 0.85; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' }, item.reason));
					if (item.hiddenByFilter) {
						append(text, $('div.anyagent-problem-list-hidden', { style: 'font-size: 10.5px; font-style: italic; opacity: 0.8;' }, `${PROBLEM_HIDDEN_BY_FILTER_NOTE}: choosing it shows it for now`));
					}
					addRow(row, () => void this._openProblemTicket(item));
				}
				if (items.length > shown.length) {
					append(menu, $('div', { style: 'padding: 3px 10px; font-size: 11px; font-style: italic; color: var(--vscode-descriptionForeground);' }, `... and ${items.length - shown.length} more. Use "Show only these in the tree" to see all of them`));
				}
				if (items.length) {
					append(menu, $('div', { style: 'height: 1px; margin: 4px 0; background: var(--vscode-menu-separatorBackground, rgba(128, 128, 128, 0.35));' }));
					const only = append(menu, $('div.anyagent-problem-list-only', { style: 'display: flex; align-items: center; gap: 6px; padding: 4px 10px; cursor: pointer;' }));
					append(only, $('span' + ThemeIcon.asCSSSelector(Codicon.filter), { style: 'font-size: 13px;' })).setAttribute('aria-hidden', 'true');
					append(only, $('span', undefined, 'Show only these in the tree'));
					only.title = `The tree shows just the problem tickets below ${scopeName} and the path to each, also the ones your status filter hides. Your filter is not changed`;
					addRow(only, () => this._showProblemOnly(folderUri, scopeName));
				}

				// keyboard: arrows move between the entries, Escape closes and returns to the red number
				const win = getWindow(anchor);
				const outer = new DisposableStore();
				outer.add(store);
				outer.add(addDisposableListener(menu, EventType.KEY_DOWN, (e: KeyboardEvent) => {
					if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'Home' && e.key !== 'End') {
						return;
					}
					e.preventDefault();
					e.stopPropagation();
					const at = rows.indexOf(getActiveElement() as HTMLElement);
					const next = e.key === 'Home' ? 0 : e.key === 'End' ? rows.length - 1
						: e.key === 'ArrowDown' ? (at + 1) % rows.length : (at <= 0 ? rows.length - 1 : at - 1);
					rows[next]?.focus();
				}));
				outer.add(addDisposableListener(win, EventType.MOUSE_DOWN, (e: MouseEvent) => {
					const target = e.target as Node | null;
					if (target && !menu.contains(target) && !anchor.contains(target)) {
						this._problemListMenu?.close();
					}
				}, true));
				outer.add(addDisposableListener(win, EventType.KEY_DOWN, (e: KeyboardEvent) => {
					if (e.key === 'Escape') {
						e.stopPropagation();
						this._problemListMenu?.close();
						if (anchor.isConnected) {
							anchor.focus();
						}
					}
				}, true));
				setTimeout(() => rows[0]?.focus(), 0);
				outer.add(toDisposable(() => menu.remove()));
				return outer;
			},
			onHide: () => {
				this._problemListMenu = undefined;
			}
		});
	}

	/**
	 * UI-170: shows a problem ticket chosen from the list: expands the tree down to it, selects and opens it. A ticket
	 * the status filter hides (and its hidden ancestors) is shown for now with a short note; the filter is not changed.
	 * In "Show only these" mode the ticket is already in the tree: it is just selected and opened.
	 */
	private async _openProblemTicket(item: IProblemTicketItem): Promise<void> {
		if (!item.resource) {
			return;
		}
		const key = this.getCanonicalId(item.resource);
		const index = await this.workspacesExplorerService.getTicketSearchIndex();
		const entry = index.entries.find(e => e.key === key);
		if (!entry) {
			// not indexed (very large workspace): the plain reveal, which says so when the filter hides it
			await this.revealResource(item.resource);
			await this._openTicketEditor(item.resource, item.type);
			return;
		}
		if (this._activeSearch?.problems && this._activeSearch.tree.visible.has(entry.key)) {
			this._searchCollapsed.delete(entry.workspaceKey);
			for (const a of entry.ancestors) {
				this._searchCollapsed.delete(a.key);
			}
			this.selectedWorkspaceId = entry.workspaceKey;
			this.selectedItemId = entry.key;
			this.lastSelectedAnchorId = entry.key;
			this.selectedItemIds.clear();
			this.selectedItemIds.add(entry.key);
			this._scrollToSelectionPending = true;
			const rendered = this.renderContent();
			await this._openTicketEditor(entry.resource, entry.type);
			await rendered;
			return;
		}
		this._problemView = undefined; // a ticket outside "Show only these": back to the normal tree
		this._revealedDespiteFilter.clear();
		if (item.hiddenByFilter) {
			this._revealedDespiteFilter.add(entry.key);
			for (const a of entry.ancestors) {
				this._revealedDespiteFilter.add(a.key);
			}
		}
		await this.revealTicket(entry, true);
		this._updateRevealedNote(item.hiddenByFilter ? describeRevealedDespiteFilter(item.ticketId, item.status) : undefined);
	}

	/** UI-170: the note above the tree while tickets hidden by the filter are shown for now, with a "Hide Again" button. */
	private _updateRevealedNote(text: string | undefined): void {
		this._revealedNoteEl?.remove();
		this._revealedNoteEl = undefined;
		if (!text || !this.containerEl || !this.treeBoxEl) {
			return;
		}
		const note = $('div.workspaces-revealed-note', {
			style: 'flex-shrink: 0; display: flex; align-items: center; gap: 8px; font-size: 11px; padding: 3px 8px; border-radius: 4px; color: var(--vscode-foreground); background: var(--vscode-inputValidation-infoBackground, transparent); border: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-focusBorder));'
		});
		note.setAttribute('role', 'status');
		append(note, $('span', { style: 'flex: 1; min-width: 0;' }, text));
		const hide = append(note, $('button.workspaces-revealed-note-hide', {
			style: 'flex-shrink: 0; font-size: 11px; padding: 1px 8px; border-radius: 3px; cursor: pointer; color: var(--vscode-button-secondaryForeground); background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent);'
		}, 'Hide Again'));
		hide.title = 'Hide the ticket again, as your status filter says';
		hide.onclick = () => this._hideRevealedAgain();
		this.containerEl.insertBefore(note, this.treeBoxEl);
		this._revealedNoteEl = note;
	}

	private _hideRevealedAgain(): void {
		this._revealedDespiteFilter.clear();
		this._updateRevealedNote(undefined);
		this.renderContent();
	}

	/** UI-170: "Show only these in the tree": the problem tickets below `folderUri` and their paths, until "Show All". */
	private _showProblemOnly(folderUri: URI, scopeName: string): void {
		this._problemListMenu?.close();
		this._problemView = { scopeUri: folderUri, scopeName };
		this._revealedDespiteFilter.clear();
		this._updateRevealedNote(undefined);
		this._clearFilter();
		this._searchCollapsed.clear();
		this.renderContent();
	}

	private _exitProblemOnly(): void {
		if (!this._problemView) {
			return;
		}
		this._problemView = undefined;
		this._searchCollapsed.clear();
		this._scrollToSelectionPending = !!this.selectedItemId;
		this.renderContent();
	}

	/**
	 * CI-64: turns Independent from Parent on / off in the ticket's ticket.md (recorded as the User, CI-50).
	 */
	private async _setIndependentFromParent(ticketMdUri: URI, ticketUri: URI, ticketId: string, independent: boolean): Promise<void> {
		try {
			const text = (await this.fileService.readFile(ticketMdUri)).value.toString();
			const next = setIndependentFromParentLine(text, independent);
			if (next !== text) {
				await writeTicketFile(this.fileService, ticketMdUri, next, 'User');
			}
		} catch (err) {
			this.notificationService.error(`Could not change Independent from Parent of ${ticketId}: ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		this.workspacesExplorerService.refreshCaches(dirname(ticketUri));
		await this.renderContent();
	}

	/**
	 * UI-20 rework: "Clear Failure Mark" dismisses the last failed run of a ticket: `dismissedAt` / `dismissedBy` in
	 * `.agents/last_run.json` (the next run overwrites the record, so a new failure shows red again) and a change entry
	 * in the ticket's work log (CI-50).
	 */
	private async _clearRunFailureMark(ticketUri: URI, ticketId: string): Promise<void> {
		const configDir = URI.joinPath(ticketUri, '.agents');
		const file = URI.joinPath(configDir, TICKET_LAST_RUN_FILE_NAME);
		let record: ITicketLastRunRecord | undefined;
		try {
			record = parseTicketLastRunRecord((await this.fileService.readFile(file)).value.toString());
		} catch {
			// no record: a Status `Failed` from a run before UI-20
		}
		const now = new Date();
		const dismissed = dismissTicketRunFailure(record, now, 'User');
		try {
			await this.fileService.writeFile(file, VSBuffer.fromString(formatTicketLastRunRecord(dismissed)));
		} catch (err) {
			this.notificationService.error(`Could not clear the failure mark of ${ticketId}: ${err instanceof Error ? err.message : String(err)}`);
			return;
		}
		const when = isFailedRunRecord(record) ? formatFailureTime(record!.at) : '';
		const failed = `Last run failed${when ? ` (${when})` : ''}${record?.status === 'Failed' && record.failedStep ? ` — component '${record.failedStep}' failed` : ''}`;
		try {
			await recordTicketChangeEntry(this.fileService, configDir, [{
				field: 'run_failure_mark', label: 'Run Failure Mark', source: 'ticket.md', actor: 'User', at: now.toISOString(), kind: 'inline',
				old: failed, new: 'Cleared by User (Clear Failure Mark)'
			}], { kind: 'User' });
		} catch (err) {
			console.error('[WorkspacesExplorer] Failed to log Clear Failure Mark:', err);
		}
		this.workspacesExplorerService.refreshCaches(ticketUri);
	}

	/**
	 * UI-20: a red error icon after the title of a failing ticket, explaining why on hover.
	 * UI-23 / CI-72: a ticket with at least one Check card (its own or its template's) otherwise shows its last run
	 * result: a green check (the run succeeded: every Check passed) or a muted circle (never run / stopped / mark
	 * cleared). A field value never marks a ticket; no names are involved. Only failures propagate to the ancestors (see
	 * {@link _appendChildCountPill}).
	 */
	private _describeTicketFailureMarker(ticketUri: URI): { readonly sig: string; append(container: HTMLElement): void } {
		const failure = this.workspacesExplorerService.peekTicketFailure(ticketUri);
		const text = failure ? describeTicketFailure(failure) : undefined;
		const checkRun = failure ? undefined : this.workspacesExplorerService.peekTicketCheckRun(ticketUri);
		return { sig: ticketResultMarkerSignature(text, checkRun), append: container => { appendTicketResultMarker(container, text, checkRun); } };
	}

	/** CI-64: a small muted icon after the title of a ticket that does not count toward its parent. */
	private _showsIndependent(child: IWorkspaceChildItem): boolean {
		return String(child.type).toLowerCase() !== 'workspace' && this.workspacesExplorerService.peekTicketIndependentFromParent(child.uri);
	}

	private _appendIndependentMarker(container: HTMLElement): void {
		this._appendTicketMarker(container, 'span.ticket-independent-marker', Codicon.debugDisconnect, 'var(--vscode-descriptionForeground)', 'Independent from Parent: this ticket does not count toward its parent\'s completion');
	}

	private _appendTicketMarker(container: HTMLElement, selector: string, icon: ThemeIcon, color: string, text: string, fontSize = '11px'): void {
		appendTicketMarker(container, selector, icon, color, text, fontSize);
	}

	private _scheduleChildCountRender(): void {
		if (this._childCountRenderTimer) {
			return;
		}
		this._childCountRenderTimer = setTimeout(() => {
			this._childCountRenderTimer = undefined;
			if (this._rendersInFlight > 0) {
				// UI-54: a newer summary must not replace the render that is being built (each replaced render is thrown
				// away, so a stream of summaries kept the tree from ever showing): render once more after it
				this._childCountRenderPending = true;
				return;
			}
			if (this.isBodyVisible()) {
				void this.renderContent(true);
			}
		}, 100);
	}

	/**
	 * Whether a workspace / ticket row is expanded; in search results (UI-21) the path to every match is, and under the
	 * status filter (UI-35) every path-context row is until the user collapses it.
	 */
	private _isNodeExpanded(canonicalId: string): boolean {
		if (this._activeSearch) {
			return this._activeSearch.tree.expanded.has(canonicalId) && !this._searchCollapsed.has(canonicalId);
		}
		if (this._filterPathKeys.has(canonicalId)) {
			return !this._filterPathCollapsed.has(canonicalId);
		}
		return this.expandedWorkspaces.has(canonicalId);
	}

	/** Toggles a row; in search results only the search view's own collapsed set changes. Returns the new state. */
	private _toggleNodeExpanded(canonicalId: string): boolean {
		if (this._activeSearch) {
			if (this._searchCollapsed.has(canonicalId)) {
				this._searchCollapsed.delete(canonicalId);
			} else {
				this._searchCollapsed.add(canonicalId);
			}
			return this._isNodeExpanded(canonicalId);
		}
		if (this._filterPathKeys.has(canonicalId)) {
			if (this._filterPathCollapsed.has(canonicalId)) {
				this._filterPathCollapsed.delete(canonicalId);
			} else {
				this._filterPathCollapsed.add(canonicalId);
			}
			return this._isNodeExpanded(canonicalId);
		}
		if (this.expandedWorkspaces.has(canonicalId)) {
			this.expandedWorkspaces.delete(canonicalId);
			this.nodeVisibleLimitMap.delete(canonicalId);
			return false;
		}
		this.expandedWorkspaces.add(canonicalId);
		return true;
	}

	/** Fills `container` with `text`, the `range` part highlighted in the list highlight color (UI-21). */
	private _appendHighlightedText(container: HTMLElement, text: string, range: readonly [number, number] | undefined, underline: boolean): void {
		if (!range) {
			container.textContent = text;
			return;
		}
		for (const segment of splitHighlight(text, range)) {
			if (segment.highlight) {
				append(container, $('span.ticket-search-highlight', {
					style: `color: var(--vscode-list-highlightForeground); font-weight: 700;${underline ? ' text-decoration: underline;' : ''}`
				}, segment.text));
			} else {
				append(container, $('span', undefined, segment.text));
			}
		}
	}

	private _clearFilter(): void {
		if (this._searchTimer) {
			clearTimeout(this._searchTimer);
			this._searchTimer = undefined;
		}
		if (this._filterInputEl) {
			this._filterInputEl.value = '';
		}
		this.filterText = '';
		this._searchCollapsed.clear();
	}

	/** Enter in the filter box (UI-21): an exact ticket ID (or a single result) is opened and revealed in the tree. */
	private async _openTicketFromFilter(): Promise<void> {
		const raw = this._filterInputEl?.value ?? '';
		const query = normalizeTicketQuery(raw);
		if (!query) {
			return;
		}
		const index = await this.workspacesExplorerService.getTicketSearchIndex();
		if (normalizeTicketQuery(this._filterInputEl?.value ?? '') !== query) {
			return; // typed on meanwhile
		}
		let target = findExactIdMatch(index.entries, query, this._showRemovedItems);
		if (!target && query.length >= TICKET_SEARCH_MIN_QUERY_LENGTH) {
			const result = searchTickets(index.entries, query, { includeRemoved: this._showRemovedItems, limit: 2 });
			if (result.total === 1) {
				target = result.matches[0].entry;
			}
		}
		if (target) {
			await this.revealTicket(target, true);
		} else if (this._searchTimer) {
			// no exact ID: show the results right away instead of waiting for the debounce
			clearTimeout(this._searchTimer);
			this._searchTimer = undefined;
			this.renderContent();
		}
	}

	/**
	 * Shows `entry` in the normal tree (clears the search, expands the workspace and every ancestor, loads all
	 * children along the path, selects and scrolls to the row) and optionally opens it like a click does (UI-21).
	 */
	async revealTicket(entry: ITicketSearchEntry, open: boolean): Promise<void> {
		this._clearFilter();
		this._expandRevealPath([entry.workspaceKey, ...entry.ancestors.map(a => a.key), this.getCanonicalId(entry.workspaceResource)]);
		this.selectedWorkspaceId = entry.workspaceKey;
		this.selectedItemId = entry.key;
		this.lastSelectedAnchorId = entry.key;
		this.selectedItemIds.clear();
		this.selectedItemIds.add(entry.key);
		this._scrollToSelectionPending = true;
		const rendered = this.renderContent();
		if (open) {
			await this._openTicketEditor(entry.resource, entry.type);
		}
		await rendered;
	}

	/**
	 * UI-85: shows the workspace card of `workspaceUri` (clears the search, selects the card, scrolls it into view).
	 * Returns false when the workspace is not in the list.
	 */
	async revealWorkspace(workspaceUri: URI): Promise<boolean> {
		const key = this.getCanonicalId(workspaceUri);
		const ws = (await this.workspacesExplorerService.getWorkspaces()).find(w => this.getCanonicalId(w.uri) === key || this.getCanonicalId(w.id) === key);
		if (!ws || this._store.isDisposed) {
			return false;
		}
		this._clearFilter();
		const wsKey = this.getCanonicalId(ws.id);
		this.selectedWorkspaceId = wsKey;
		this.selectedItemId = undefined;
		this.selectedItemIds.clear();
		await this.renderContent();
		const card = this.treeBoxEl ? Array.from(this.treeBoxEl.children).find(el => el.getAttribute('data-ws-id') === wsKey) as HTMLElement | undefined : undefined;
		card?.scrollIntoView({ block: 'nearest' });
		return !!card;
	}

	// --- UI-36: follow the active editor (like the Explorer's `explorer.autoReveal`) ---

	/** Bumped by every reveal; an older reveal still waiting on the workspace list gives up. */
	private _autoRevealToken = 0;
	/** The active editor changed while the view was hidden: reveal once it is shown again. */
	private _autoRevealPendingOnShow = false;
	private _revealHintEl?: HTMLElement;
	private _revealHintTimer: ReturnType<typeof setTimeout> | undefined;

	private _registerAutoReveal(): void {
		const isOn = () => this.configurationService.getValue<boolean>(WORKSPACES_AUTO_REVEAL_SETTING) !== false;
		const onEditorChange = () => {
			if (!isOn()) {
				return;
			}
			if (!this.isBodyVisible()) {
				this._autoRevealPendingOnShow = true;
				return;
			}
			void this.revealActiveTicket(false);
		};
		this._register(this.editorService.onDidActiveEditorChange(onEditorChange));
		this._register(this.onDidChangeBodyVisibility(visible => {
			if (visible && this._autoRevealPendingOnShow) {
				this._autoRevealPendingOnShow = false;
				if (isOn()) {
					void this.revealActiveTicket(false);
				}
			}
		}));
		this._register(this.configurationService.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(WORKSPACES_AUTO_REVEAL_SETTING) && isOn()) {
				onEditorChange();
			}
		}));
		this._autoRevealPendingOnShow = isOn(); // the editor restored at start-up
		this._register(toDisposable(() => this._clearRevealHint()));
	}

	/** The ticket folder the active editor shows (ticket page, workflow canvas or sub-workflow canvas). */
	private _getActiveTicketUri(): URI | undefined {
		const input = this.editorService.activeEditor;
		if (input instanceof EntityDetailEditorInput) {
			return input.previewModule ? undefined : input.entityUri; // template / workflow-node previews are not tickets
		}
		if (input instanceof WorkflowEditorInput) {
			return input.workflowUri; // includes SubWorkflowCanvasEditorInput (its ticket folder)
		}
		return undefined;
	}

	/**
	 * Selects the active editor's ticket in the tree: expands its workspace and ancestors (loading every child along
	 * the path), highlights the row and scrolls it to the middle if it is off-screen. Never moves keyboard focus.
	 * Automatic reveals do nothing when the row is selected and on screen already and keep a typed filter; `manual` (the Reveal
	 * Active Ticket command) clears the filter first. A row hidden by the status filter stays hidden: the
	 * selection is kept and a short inline hint says so. Returns whether a ticket was found for the editor.
	 */
	async revealActiveTicket(manual: boolean): Promise<boolean> {
		const ticketUri = this._getActiveTicketUri();
		if (!ticketUri) {
			return false;
		}
		return this._revealTicketUri(ticketUri, manual);
	}

	/**
	 * UI-88: shows the ticket folder (or file) `uri` in the tree (expands its workspace and ancestors, selects and
	 * scrolls to its row), re-reading the cached children of its parent first so a just-created item is listed.
	 */
	async revealResource(uri: URI): Promise<boolean> {
		this.workspacesExplorerService.refreshCaches(dirname(uri));
		return this._revealTicketUri(uri, true);
	}

	private async _revealTicketUri(ticketUri: URI, manual: boolean): Promise<boolean> {
		const token = ++this._autoRevealToken;
		try {
			const workspaces = (await this.workspacesExplorerService.getWorkspaces()).filter(w => !w.isMissing);
			if (token !== this._autoRevealToken || this._store.isDisposed) {
				return false;
			}
			const path = computeTicketRevealPath(ticketUri, workspaces.map(w => w.uri));
			if (!path) {
				return false;
			}
			const ws = workspaces[path.workspaceIndex];
			const wsKey = this.getCanonicalId(ws.id);
			const ticketKey = this.getCanonicalId(path.ticket);
			if (!manual && this.selectedItemId === ticketKey && this.selectedItemIds.has(ticketKey) && this._isSelectedRowShown(ticketKey)) {
				return true; // already selected and on screen (e.g. the editor was opened by a click on this row): no re-render
			}
			if (manual) {
				this._clearFilter();
			}
			this._expandRevealPath([wsKey, this.getCanonicalId(ws.uri), ...path.ancestors.map(a => this.getCanonicalId(a))]);
			this.selectedWorkspaceId = wsKey;
			this.selectedItemId = ticketKey;
			this.lastSelectedAnchorId = ticketKey;
			this.selectedItemIds.clear();
			this.selectedItemIds.add(ticketKey);
			this._scrollToSelectionPending = true;
			this._clearRevealHint();
			const rendered = this.renderContent();
			const version = this.renderVersion;
			await rendered;
			if (version !== this.renderVersion || token !== this._autoRevealToken || this._store.isDisposed) {
				return true; // a newer render / reveal took over
			}
			if (!this.renderedOrder.some(r => r.canonicalId === ticketKey)) {
				this._scrollToSelectionPending = false; // do not jump later, when the row shows up for another reason
				if (!this.filterText && this._hiddenStatusCategories.size > 0) {
					const label = this.workspacesExplorerService.getMetadataSnapshot(path.ticket)?.ticketId || basename(path.ticket);
					this._showRevealHint(describeRevealHiddenByFilter(label));
				}
			}
			return true;
		} catch {
			return false; // never let a reveal break the view
		}
	}

	/**
	 * Expands every key of a reveal path (workspace card and ancestors) and lifts their first-page limit. UI-115: a
	 * dimmed status-filter path row the user collapsed is opened too (it has its own collapsed state).
	 */
	private _expandRevealPath(keys: readonly string[]): void {
		const REVEAL_LIMIT = 100000;
		for (const key of keys) {
			this.expandedWorkspaces.add(key);
			this._filterPathCollapsed.delete(key);
			if ((this.nodeVisibleLimitMap.get(key) ?? 0) < REVEAL_LIMIT) {
				this.nodeVisibleLimitMap.set(key, REVEAL_LIMIT); // the ticket may be past the first page of its level
			}
		}
	}

	/** UI-115: whether the row of `key` is in the live tree and fully in view (a collapsed ancestor removes it). */
	private _isSelectedRowShown(key: string): boolean {
		const row = this.renderedOrder.find(r => r.canonicalId === key)?.rowEl;
		return !!row && row.isConnected && this._isRowInView(row);
	}

	/** Whether the row is fully visible in every scrolling container between it and the tree box. */
	private _isRowInView(row: HTMLElement): boolean {
		const rowRect = row.getBoundingClientRect();
		for (let el = row.parentElement; el; el = el.parentElement) {
			if (el.scrollHeight > el.clientHeight) {
				const box = el.getBoundingClientRect();
				if (rowRect.top < box.top || rowRect.bottom > box.bottom) {
					return false;
				}
			}
			if (el === this.treeBoxEl) {
				break;
			}
		}
		return true;
	}

	private _showRevealHint(text: string): void {
		if (!this.containerEl || !this.treeBoxEl) {
			return;
		}
		this._clearRevealHint();
		const hint = $('div.workspaces-reveal-hint', {
			style: 'flex-shrink: 0; font-size: 11px; padding: 3px 8px; border-radius: 4px; color: var(--vscode-descriptionForeground); background: var(--vscode-inputValidation-infoBackground, transparent); border: 1px solid var(--vscode-inputValidation-infoBorder, var(--vscode-focusBorder));'
		}, text);
		hint.title = `${describeStatusFilter(this._hiddenStatusCategories)}. Use the filter icon in the panel header to show it`;
		hint.setAttribute('role', 'status');
		this.containerEl.insertBefore(hint, this.treeBoxEl);
		this._revealHintEl = hint;
		this._revealHintTimer = setTimeout(() => this._clearRevealHint(), 6000);
	}

	private _clearRevealHint(): void {
		if (this._revealHintTimer) {
			clearTimeout(this._revealHintTimer);
			this._revealHintTimer = undefined;
		}
		this._revealHintEl?.remove();
		this._revealHintEl = undefined;
	}

	/** Opens a ticket the way a click on its row does. */
	private async _openTicketEditor(uri: URI, type: string | undefined): Promise<void> {
		const name = basename(uri);
		try {
			if (type === 'workflow') {
				await this.editorService.openEditor(new WorkflowEditorInput(uri, name), { pinned: true });
			} else if (type && isSubWorkflowTicketType(type)) {
				await openSubWorkflowTicketCanvas(this.editorService, uri, name);
			} else {
				await this.editorService.openEditor(new EntityDetailEditorInput(uri, name), { pinned: true });
			}
		} catch (err) {
			this.notificationService.error(`Failed to open ticket '${name}': ${err}`);
		}
	}

	/**
	 * Multi-select status filter dropdown (UI-16). Stays open while toggling; closes on outside click / Escape.
	 * CI-95: lists the union of all templates' statuses grouped by category; a category row toggles all its statuses,
	 * a status row toggles that name (in every template). The presets work by category.
	 */
	private _showStatusFilterMenu(anchor: HTMLElement, union: ITemplateStatusUnion): void {
		this._statusFilterMenu = this.contextViewService.showContextView({
			getAnchor: () => anchor,
			render: (container) => {
				const store = new DisposableStore();
				const menu = append(container, $('.anyagent-status-filter-menu', {
					style: 'min-width: 190px; max-height: 70vh; overflow-y: auto; padding: 4px 0; border-radius: 6px; font-size: 12px; background: var(--vscode-menu-background, var(--vscode-editorWidget-background)); color: var(--vscode-menu-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-menu-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.35))); box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);'
				}));
				menu.setAttribute('role', 'menu');

				const addItem = (label: string, checked: boolean | undefined, dotColor: string | undefined, title: string, onSelect: () => void, indent = false, bold = false) => {
					const row = append(menu, $('div', {
						style: `display: flex; align-items: center; gap: 6px; padding: 3px 10px 3px ${indent ? 20 : 6}px; cursor: pointer; white-space: nowrap;${bold ? ' font-weight: 600;' : ''}`
					}));
					row.classList.add(indent ? 'anyagent-status-filter-status' : checked === undefined ? 'anyagent-status-filter-action' : 'anyagent-status-filter-category');
					row.setAttribute('role', checked === undefined ? 'menuitem' : 'menuitemcheckbox');
					if (checked !== undefined) {
						row.setAttribute('aria-checked', String(checked));
					}
					row.tabIndex = 0;
					row.title = title;
					const check = append(row, $('span' + ThemeIcon.asCSSSelector(Codicon.check)));
					check.style.visibility = checked ? 'visible' : 'hidden';
					check.style.fontSize = '12px';
					if (dotColor) {
						append(row, $('span', { style: `width: 7px; height: 7px; border-radius: 50%; flex-shrink: 0; background: ${dotColor};` }));
					}
					append(row, $('span', {}, label));
					store.add(addDisposableListener(row, EventType.MOUSE_OVER, () => {
						row.style.background = 'var(--vscode-menu-selectionBackground, var(--vscode-list-hoverBackground))';
						row.style.color = 'var(--vscode-menu-selectionForeground, inherit)';
					}));
					store.add(addDisposableListener(row, EventType.MOUSE_OUT, () => {
						row.style.background = '';
						row.style.color = '';
					}));
					const select = (e: Event) => {
						e.preventDefault();
						e.stopPropagation();
						onSelect();
						rerender();
					};
					store.add(addDisposableListener(row, EventType.CLICK, select));
					store.add(addDisposableListener(row, EventType.KEY_DOWN, (e: KeyboardEvent) => {
						if (e.key === 'Enter' || e.key === ' ') {
							select(e);
						}
					}));
				};

				const addSeparator = () => {
					append(menu, $('div', { style: 'height: 1px; margin: 4px 0; background: var(--vscode-menu-separatorBackground, rgba(128, 128, 128, 0.35));' }));
				};

				const rerender = () => {
					store.clear();
					clearNode(menu);
					renderItems();
				};

				const renderItems = () => {
					const hidden = this._hiddenStatusCategories;
					const options = union.options;
					for (const category of STATUS_FILTER_CATEGORY_ORDER) {
						const isVisible = !isCategoryHidden(hidden, category, options);
						addItem(category, isVisible, STATUS_CATEGORY_COLORS[category].text, isVisible ? `Hide every ${category} status` : `Show every ${category} status`, () => {
							this._setHiddenStatusCategories(toggleStatusFilterCategory(this._hiddenStatusCategories, category, options), anchor);
						}, false, true);
						for (const option of options.filter(o => o.category === category)) {
							const statusVisible = !hidden.has(category) && !hidden.hasStatus(option.status);
							const conflict = union.conflicts.find(c => c.status.toLowerCase() === option.status.toLowerCase());
							const title = conflict
								? `Templates put '${option.status}' into different categories: ${describeStatusCategoryConflicts([conflict])[0]}. Filtering goes by name.`
								: `${statusVisible ? 'Hide' : 'Show'} tickets in '${option.status}' (${category})`;
							addItem(conflict ? `${option.status} (!)` : option.status, statusVisible, STATUS_CATEGORY_COLORS[category].text, title, () => {
								this._setHiddenStatusCategories(toggleStatusFilterName(this._hiddenStatusCategories, option, options), anchor);
							}, true);
						}
					}
					addSeparator();
					addItem('Show All', undefined, undefined, 'Show tickets of every status', () => {
						this._setHiddenStatusCategories(StatusFilter.EMPTY, anchor);
					});
					addItem('Hide Done, Archived & Removed', undefined, undefined, 'Hide every status of the Done, Archived and Removed categories', () => {
						this._setHiddenStatusCategories(new StatusFilter(FINISHED_CATEGORIES, []), anchor);
					});
				};
				renderItems();

				// close on outside click / Escape (clicks on the funnel itself are handled by its toggle)
				const win = getWindow(anchor);
				const outer = new DisposableStore();
				outer.add(store);
				outer.add(addDisposableListener(win, EventType.MOUSE_DOWN, (e: MouseEvent) => {
					const target = e.target as Node | null;
					if (target && !menu.contains(target) && !anchor.contains(target)) {
						this._statusFilterMenu?.close();
					}
				}, true));
				outer.add(addDisposableListener(win, EventType.KEY_DOWN, (e: KeyboardEvent) => {
					if (e.key === 'Escape') {
						this._statusFilterMenu?.close();
					}
				}, true));
				return outer;
			},
			onHide: () => {
				this._statusFilterMenu = undefined;
			}
		});
	}

	private _ensureStaticChrome(): void {
		if (!this.containerEl || this.treeBoxEl) {
			return;
		}

		// --- 1. Header Row ---
		const headerRow = append(this.containerEl, $('.main-header-row'));
		headerRow.style.display = 'flex';
		headerRow.style.alignItems = 'center';
		headerRow.style.justifyContent = 'space-between';
		headerRow.style.marginBottom = '2px';
		headerRow.style.flexShrink = '0';

		const titleLeft = append(headerRow, $('.title-left'));
		titleLeft.style.display = 'flex';
		titleLeft.style.alignItems = 'center';
		titleLeft.style.gap = '6px';
		titleLeft.style.fontWeight = '600';
		titleLeft.style.color = '#38bdf8';
		titleLeft.style.fontSize = '12px';

		append(titleLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder)));
		append(titleLeft, $('span', {}, 'Managed Workspaces'));

		const headerIcons = append(headerRow, $('div', { style: 'display: flex; align-items: center; gap: 8px;' }));
		// UI-21: Go to Ticket (quick pick over every ticket of every workspace)
		const goToTicketIcon = append(headerIcons, $('span' + ThemeIcon.asCSSSelector(Codicon.search)));
		goToTicketIcon.style.cursor = 'pointer';
		goToTicketIcon.style.opacity = '0.85';
		const goToKeybinding = this.keybindingService.lookupKeybinding(GO_TO_TICKET_COMMAND_ID)?.getLabel();
		goToTicketIcon.title = goToKeybinding ? `Go to Ticket... (${goToKeybinding})` : 'Go to Ticket...';
		goToTicketIcon.setAttribute('role', 'button');
		goToTicketIcon.setAttribute('aria-label', 'Go to Ticket');
		goToTicketIcon.onclick = (e) => {
			e.stopPropagation();
			this.commandService.executeCommand(GO_TO_TICKET_COMMAND_ID);
		};
		const statusFilterIcon = append(headerIcons, $('span'));
		statusFilterIcon.style.cursor = 'pointer';
		this._updateStatusFilterIcon(statusFilterIcon);
		statusFilterIcon.onclick = (e) => {
			e.stopPropagation();
			if (this._statusFilterMenu) {
				this._statusFilterMenu.close();
				return;
			}
			// CI-95: the options are the statuses of all templates (read once, cached by the service)
			void this.workspacesExplorerService.getAllTemplateStatuses().then(union => {
				if (!this._statusFilterMenu) {
					this._showStatusFilterMenu(statusFilterIcon, union);
				}
			}, err => this.notificationService.error(`Failed to read the template statuses: ${err}`));
		};

		const addWsIcon = append(headerIcons, $('span.anyagent-workspaces-create' + ThemeIcon.asCSSSelector(Codicon.add)));
		addWsIcon.style.cursor = 'pointer';
		addWsIcon.style.opacity = '0.85';
		addWsIcon.title = localize('anyagent.workspaces.createWorkspace', "Create Workspace...");
		addWsIcon.setAttribute('role', 'button');
		addWsIcon.setAttribute('aria-label', addWsIcon.title);
		addWsIcon.onclick = () => {
			this.showCreateWorkspaceModal();
		};
		// UI-85: the workspace list actions as text entries (adding an existing folder is not obvious from an icon)
		const moreIcon = append(headerIcons, $('span.anyagent-workspaces-more' + ThemeIcon.asCSSSelector(Codicon.ellipsis)));
		moreIcon.style.cursor = 'pointer';
		moreIcon.style.opacity = '0.85';
		moreIcon.title = localize('anyagent.workspaces.moreActions', "More Workspace Actions...");
		moreIcon.setAttribute('role', 'button');
		moreIcon.setAttribute('aria-label', moreIcon.title);
		moreIcon.onclick = (e) => {
			e.stopPropagation();
			const r = moreIcon.getBoundingClientRect();
			this.contextMenuService.showContextMenu({
				getAnchor: () => ({ x: r.left, y: r.bottom }),
				getActions: () => [
					toAction({ id: 'anyagent.workspaces.create', label: localize('anyagent.workspaces.createWorkspace', "Create Workspace..."), run: () => this.showCreateWorkspaceModal() }),
					toAction({ id: ADD_EXISTING_WORKSPACE_COMMAND_ID, label: localize('anyagent.workspaces.addExistingWorkspace', "Add Existing Workspace..."), run: () => this.commandService.executeCommand(ADD_EXISTING_WORKSPACE_COMMAND_ID) }),
					toAction({ id: 'anyagent.workspaces.newLearningPage', label: localize('anyagent.workspaces.newLearningPage', "New Learning Page"), run: () => this.newLearningPage() }),
					new Separator(),
					// CI-113: reloads the list and adds the workspaces that scripts / AI agents asked for (request inbox)
					toAction({ id: REFRESH_WORKSPACES_COMMAND_ID, label: localize('anyagent.workspaces.refreshWorkspaces', "Refresh Workspaces"), run: () => this.commandService.executeCommand(REFRESH_WORKSPACES_COMMAND_ID) })
				]
			});
		};

		// --- 2. Filter input box ---
		const filterInput = append(this.containerEl, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 4px 8px; font-size: 11px; border-radius: 4px; border: 1px solid rgba(255,255,255,0.12); background: rgba(0,0,0,0.25); color: inherit; box-sizing: border-box; flex-shrink: 0;'
		})) as HTMLInputElement;
		filterInput.placeholder = 'Search tickets by ID or title, filter workspaces...';
		filterInput.title = 'Type 2+ characters to search every ticket of every workspace by ID (e.g. 0111) or title. Enter opens an exact ticket ID.';
		filterInput.value = this.filterText;
		this._filterInputEl = filterInput;
		filterInput.oninput = () => {
			const next = normalizeTicketQuery(filterInput.value);
			const wasSearching = this.filterText.length >= TICKET_SEARCH_MIN_QUERY_LENGTH;
			this.filterText = next;
			if (this._searchTimer) {
				clearTimeout(this._searchTimer);
				this._searchTimer = undefined;
			}
			if (next.length >= TICKET_SEARCH_MIN_QUERY_LENGTH) {
				// UI-21: deep search, debounced (the index itself is cached by the service)
				this._searchTimer = setTimeout(() => {
					this._searchTimer = undefined;
					this.renderContent();
				}, TICKET_SEARCH_DEBOUNCE_MS);
				return;
			}
			if (wasSearching) {
				this._searchCollapsed.clear();
			}
			this.renderContent();
		};
		filterInput.onkeydown = (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				void this._openTicketFromFilter();
			} else if (e.key === 'Escape' && filterInput.value) {
				e.preventDefault();
				e.stopPropagation();
				this._clearFilter();
				this.renderContent();
			}
		};

		// --- 2.5 Batch Selection Bar (visible when 2+ items are selected via Cmd/Ctrl+Click or Shift+Click) ---
		this.batchActionBarEl = append(this.containerEl, $('.batch-selection-bar', {
			style: 'display: none; align-items: center; justify-content: space-between; gap: 6px; padding: 5px 8px; border-radius: 5px; background: rgba(56, 189, 248, 0.1); border: 1px solid rgba(56, 189, 248, 0.35); flex-shrink: 0;'
		}));

		// --- 3. Workspace Multi-Tree List ---
		this.treeBoxEl = append(this.containerEl, $('.tree-box'));
		this.treeBoxEl.style.flex = '1';
		this.treeBoxEl.style.overflowY = 'auto';
		this.treeBoxEl.style.display = 'flex';
		this.treeBoxEl.style.flexDirection = 'column';
		this.treeBoxEl.style.gap = '6px';
		this.treeBoxEl.style.minHeight = '0';
		this.treeBoxEl.style.paddingRight = '2px';
		this._register(addDisposableListener(this.treeBoxEl, 'scroll', e => {
			const el = e.target as HTMLElement;
			if (!el.isConnected || !el.clientHeight) {
				return;
			}
			const key = el.getAttribute(SYNC_KEY);
			if (key) {
				this._innerScrollTops.set(key, el.scrollTop);
			} else {
				this._treeScrollTop = el.scrollTop;
			}
		}, true));
	}

	private _reconcileDomChildren(liveParent: HTMLElement, stagingParent: HTMLElement): void {
		reconcileChildren(liveParent, stagingParent, (live, wanted) => {
			const entry = this.rowRenderEntries.get(wanted);
			if (entry) {
				this.rowRenderEntries.set(live, { ...entry, rowEl: live });
			}
		});
	}

	/**
	 * Which workspace / item is selected and which nodes are expanded is kept per window, so the tree comes back
	 * the same way after the app is closed and reopened (together with the restored editor tabs).
	 */
	private static readonly VIEW_STATE_KEY = 'anyagent.workspacesExplorer.viewState';
	private _lastSavedViewState = '';

	/** Pinned workspaces (UI-11), keyed by canonical workspace id; kept per profile, not in workspace files. */
	private _getWorkspacePins(): IWorkspacePin[] {
		return parseWorkspacePins(this._storageService.get(accountStorageKey(WORKSPACE_PINS_STORAGE_KEY, this._storageService), StorageScope.PROFILE));
	}

	private _toggleWorkspacePin(canonicalWsId: string): void {
		const pins = this._getWorkspacePins();
		const next = isWorkspacePinned(pins, canonicalWsId) ? unpinWorkspace(pins, canonicalWsId) : pinWorkspace(pins, canonicalWsId, Date.now());
		if (next.length === 0) {
			this._storageService.remove(accountStorageKey(WORKSPACE_PINS_STORAGE_KEY, this._storageService), StorageScope.PROFILE);
		} else {
			this._storageService.store(accountStorageKey(WORKSPACE_PINS_STORAGE_KEY, this._storageService), serializeWorkspacePins(next), StorageScope.PROFILE, StorageTarget.USER);
		}
		this.renderContent();
	}

	private _restoreViewState(): void {
		try {
			const raw = this._storageService.get(MainWorkspaceViewPane.VIEW_STATE_KEY, StorageScope.WORKSPACE, '');
			if (!raw) {
				return;
			}
			const data = JSON.parse(raw) as { selectedWorkspaceId?: string; selectedItemId?: string; expanded?: string[] };
			this.selectedWorkspaceId = typeof data.selectedWorkspaceId === 'string' ? data.selectedWorkspaceId : undefined;
			this.selectedItemId = typeof data.selectedItemId === 'string' ? data.selectedItemId : undefined;
			if (Array.isArray(data.expanded)) {
				this.expandedWorkspaces = new Set(data.expanded.filter(id => typeof id === 'string'));
				this.hasInitializedExpansion = true;
			}
			this._lastSavedViewState = raw;
		} catch {
			// ignore a corrupt entry; the default view state is used
		}
	}

	private _saveViewState(): void {
		const raw = JSON.stringify({
			selectedWorkspaceId: this.selectedWorkspaceId,
			selectedItemId: this.selectedItemId,
			expanded: Array.from(this.expandedWorkspaces)
		});
		if (raw !== this._lastSavedViewState) {
			this._lastSavedViewState = raw;
			this._storageService.store(MainWorkspaceViewPane.VIEW_STATE_KEY, raw, StorageScope.WORKSPACE, StorageTarget.MACHINE);
		}
	}

	/** Brings the tree up to date. `onlyChanged`: only what is known to have changed is read again (UI-265). */
	private async renderContent(onlyChanged = false): Promise<void> {
		if (!this.containerEl) {
			return;
		}
		if (!onlyChanged || this._allChanged) {
			this._folderContents.clear();
		}
		this._changedFolders.forEach(key => this._folderContents.delete(key));
		this._changedFolders.clear();
		this._allChanged = false;

		this._ensureStaticChrome();
		const currentVersion = ++this.renderVersion;
		const firstLoad = !this._treeLoad.isLoaded;
		if (this._treeLoad.phase === 'idle') {
			mark('anyagent/workspacesTree/willLoad');
		}
		const loadToken = this._treeLoad.begin();
		if (firstLoad) {
			this._loadTicketCount = 0;
			this._syncIdentityPlaceholder();
		}
		const identityStateAtStart = this.identityService.identityState;
		this._rendersInFlight++;
		try {
			const committed = await this._renderContentInner(currentVersion, loadToken);
			// UI-40 / UI-54: the signed-in account's tree is on screen: it replaces "Loading workspaces…"
			if (committed && identityStateAtStart === 'signedIn' && this.identityService.identityState === 'signedIn' && this._treeLoad.commit(loadToken)) {
				mark('anyagent/workspacesTree/didLoad');
				this._syncIdentityPlaceholder();
			}
		} catch (err) {
			if (this.renderVersion === currentVersion && this._treeLoad.fail(loadToken, err) && this.treeBoxEl) {
				// UI-54: the first load failed: the error and a Retry button instead of an endless spinner
				const box = $('.tree-box-staging');
				this._appendTreeState(box, 'error', describeTreeLoadError(err));
				this._reconcileDomChildren(this.treeBoxEl, box);
				this._syncIdentityPlaceholder();
			}
			console.error('[WorkspacesExplorer] Rendering the workspaces tree failed:', err);
		} finally {
			this._rendersInFlight--;
			if (this._rendersInFlight === 0 && this._childCountRenderPending) {
				this._childCountRenderPending = false;
				this._scheduleChildCountRender();
			}
		}
	}

	/** Builds the tree off-screen and puts it on screen; returns whether it did (false: a newer render replaced it). */
	private async _renderContentInner(currentVersion: number, loadToken: number): Promise<boolean> {
		const workspacePins = this._getWorkspacePins();
		const workspaces = orderByPins(await this.workspacesExplorerService.getWorkspaces(), workspacePins, w => this.getCanonicalId(w.id));
		if (this.renderVersion !== currentVersion || !this.containerEl || !this.treeBoxEl) {
			return false;
		}
		if (this._treeLoad.phase === 'loading' && !this._treeLoad.progress) {
			mark('anyagent/workspacesTree/didListWorkspaces');
		}

		// Initial expansion setup: Default expand active workspace once
		if (!this.hasInitializedExpansion) {
			for (const ws of workspaces) {
				if (ws.isCurrent) {
					this.expandedWorkspaces.add(this.getCanonicalId(ws.id));
				}
			}
			this.hasInitializedExpansion = true;
		}

		// Build desired DOM structure offscreen so live DOM stays 100% untouched during async disk scans
		const treeBox = $('.tree-box-staging');

		// UI-21: 2+ characters search every ticket of every workspace; the tree then shows only the paths to the matches
		let search: typeof this._activeSearch;
		if (this.filterText.length >= TICKET_SEARCH_MIN_QUERY_LENGTH) {
			const query = this.filterText;
			const index = await this.workspacesExplorerService.getTicketSearchIndex();
			if (this.renderVersion !== currentVersion || !this.containerEl || !this.treeBoxEl) {
				return false;
			}
			const result = searchTickets(index.entries, query, { includeRemoved: this._showRemovedItems });
			search = { result, tree: buildPrunedTicketTree(result.matches), note: describeSearchResult(result, this._filterInputEl?.value ?? query, index.truncated) };
		} else if (this._problemView) {
			// UI-170: "Show only these in the tree": the problem tickets below the chosen folder and the path to each
			const view = this._problemView;
			const [summary, index] = await Promise.all([
				this.workspacesExplorerService.getTicketSubtreeSummary(view.scopeUri).catch(() => undefined),
				this.workspacesExplorerService.getTicketSearchIndex()
			]);
			if (this.renderVersion !== currentVersion || !this.containerEl || !this.treeBoxEl) {
				return false;
			}
			const order = new Map<string, number>();
			for (const item of summary ? listProblemTickets(summary, this._hiddenStatusCategories, this._showRemovedItems) : []) {
				if (item.resource) {
					order.set(this.getCanonicalId(item.resource), order.size);
				}
			}
			const matches: ITicketMatch[] = index.entries.filter(e => order.has(e.key))
				.sort((a, b) => order.get(a.key)! - order.get(b.key)!)
				.map(entry => ({ entry, rank: TicketMatchRank.ExactId }));
			search = { result: { query: '', matches, total: matches.length, capped: false }, tree: buildPrunedTicketTree(matches), note: describeProblemOnlyBar(matches.length, view.scopeName), problems: true };
		}
		this._activeSearch = search;

		const workspaceNameMatches = (w: IWorkspaceItem) => !this.filterText || w.name.toLowerCase().includes(this.filterText) || w.uri.fsPath.toLowerCase().includes(this.filterText);
		const filteredWorkspaces = search
			? workspaces.filter(w => search.tree.workspaceKeys.has(this.getCanonicalId(w.id)) || (!search.problems && workspaceNameMatches(w)))
			: workspaces.filter(workspaceNameMatches);

		if (filteredWorkspaces.length > 0 && (!this.selectedWorkspaceId || (!this.filterText && !filteredWorkspaces.some(w => this.getCanonicalId(w.id) === this.selectedWorkspaceId)))) {
			this.selectedWorkspaceId = this.getCanonicalId(filteredWorkspaces[0].id);
			this.selectedItemId = undefined;
		}
		this._saveViewState();

		if (search?.problems) {
			// UI-170: the "Showing problem tickets only" bar with its way back
			const bar = append(treeBox, $('div.ticket-problem-only-bar', {
				style: 'display: flex; align-items: center; gap: 8px; flex-shrink: 0; font-size: 11px; padding: 3px 8px; border-radius: 4px; color: var(--vscode-foreground); background: var(--vscode-inputValidation-warningBackground, transparent); border: 1px solid var(--vscode-inputValidation-warningBorder, var(--vscode-editorWarning-foreground));'
			}));
			append(bar, $('span' + ThemeIcon.asCSSSelector(Codicon.filter), { style: 'flex-shrink: 0;' })).setAttribute('aria-hidden', 'true');
			append(bar, $('span.ticket-problem-only-text', { style: 'flex: 1; min-width: 0;' }, search.result.total ? search.note : `No problem tickets left below ${this._problemView?.scopeName ?? 'it'}`));
			const showAll = append(bar, $('button.ticket-problem-only-show-all', {
				style: 'flex-shrink: 0; font-size: 11px; padding: 1px 8px; border-radius: 3px; cursor: pointer; color: var(--vscode-button-foreground); background: var(--vscode-button-background); border: 1px solid var(--vscode-button-border, transparent);'
			}, 'Show All'));
			showAll.title = 'Go back to the normal tree';
			showAll.onclick = () => this._exitProblemOnly();
			bar.setAttribute('role', 'status');
			bar.setAttribute('data-sync-key', 'ticket-problem-only-bar');
			bar.setAttribute('data-visual-sig', `problems:${search.note}:${search.result.total}`);
		} else if (search) {
			const noteEl = append(treeBox, $('div.ticket-search-note', {
				style: `font-size: 10.5px; padding: 0 2px; flex-shrink: 0; color: var(--vscode-descriptionForeground);${search.result.total === 0 ? ' text-align: center; padding: 10px 0;' : ''}`
			}, search.note));
			noteEl.setAttribute('data-sync-key', 'ticket-search-note');
			noteEl.setAttribute('data-visual-sig', `note:${search.note}`);
			noteEl.setAttribute('aria-live', 'polite');
		}

		if (filteredWorkspaces.length === 0) {
			if (!search && workspaces.length === 0) {
				// UI-54: an empty state with the add action (never a blank view)
				this._appendTreeState(treeBox, 'empty', localize('anyagent.workspaces.empty', "No workspaces yet"));
			} else if (!search) {
				const emptyEl = append(treeBox, $('div', { style: 'font-size: 11px; opacity: 0.5; padding: 10px 0; text-align: center;' }, 'No workspace matches the filter.'));
				emptyEl.setAttribute('data-sync-key', 'empty-workspaces');
				emptyEl.setAttribute('data-visual-sig', 'empty');
			}
		} else {
			// UI-54: the templates of every workspace are read at once (they used to be read one workspace after another)
			const customModulesByWs = new Map(filteredWorkspaces.map(ws => [ws.id, this._getCustomModules(ws.uri)]));
			if (!search && this._hiddenStatusCategories.size > 0) {
				// UI-54: the status filter needs each expanded workspace's sub-tree scan: start them all now, so the later
				// workspaces are scanned while the first one is built (the scans are cached and shared)
				for (const ws of filteredWorkspaces) {
					if (this._isNodeExpanded(this.getCanonicalId(ws.id))) {
						this.workspacesExplorerService.getTicketSubtreeSummary(ws.uri).catch(() => undefined);
					}
				}
			}
			let wsIndex = 0;
			for (const ws of filteredWorkspaces) {
				this._reportLoadProgress(loadToken, ws.name, ++wsIndex, filteredWorkspaces.length);
				const canonicalWsId = this.getCanonicalId(ws.id);
				const wsCard = append(treeBox, $('.workspace-item-card'));
				wsCard.setAttribute('data-sync-key', `ws:${canonicalWsId}`);
				wsCard.setAttribute('data-sync-container', '1');
				wsCard.setAttribute('data-ws-id', canonicalWsId);
				wsCard.style.borderRadius = '6px';
				wsCard.style.flexShrink = '0';

				const isWorkspaceSelected = this.selectedWorkspaceId === canonicalWsId;

				if (isWorkspaceSelected) {
					wsCard.style.backgroundColor = 'rgba(56, 189, 248, 0.12)';
					wsCard.style.border = '1px solid #38bdf8';
				} else {
					wsCard.style.backgroundColor = 'rgba(255, 255, 255, 0.03)';
					wsCard.style.border = '1px solid rgba(255, 255, 255, 0.07)';
				}
				wsCard.style.overflow = 'hidden';

				wsCard.draggable = true;

				wsCard.ondragstart = (e) => {
					e.stopPropagation();
					if (e.dataTransfer) {
						e.dataTransfer.setData('vscode-workspace-id', ws.id);
						e.dataTransfer.setData('text/plain', `any-agent-import:project:${ws.name}`);
						e.dataTransfer.effectAllowed = 'copyMove';
					}
					wsCard.style.opacity = '0.5';
				};

				wsCard.ondragend = () => {
					wsCard.style.opacity = '1';
					wsCard.style.borderTop = '';
					wsCard.style.borderBottom = '';
				};

				wsCard.ondragover = (e) => {
					if (isQuickNoteDrag(e)) {
						return; // UI-88: handled by the quick note drop target of the card
					}
					e.preventDefault();
					e.stopPropagation();
					if (e.dataTransfer) {
						e.dataTransfer.dropEffect = 'move';
					}
					const rect = wsCard.getBoundingClientRect();
					const offset = e.clientY - rect.top;
					if (offset < rect.height / 2) {
						wsCard.style.borderTop = '2px solid #38bdf8';
						wsCard.style.borderBottom = '';
					} else {
						wsCard.style.borderBottom = '2px solid #38bdf8';
						wsCard.style.borderTop = '';
					}
				};

				wsCard.ondragleave = () => {
					wsCard.style.borderTop = '';
					wsCard.style.borderBottom = '';
				};

				wsCard.ondrop = async (e) => {
					if (isQuickNoteDrag(e)) {
						return;
					}
					e.preventDefault();
					e.stopPropagation();
					wsCard.style.borderTop = '';
					wsCard.style.borderBottom = '';

					const sourceId = e.dataTransfer?.getData('vscode-workspace-id') || e.dataTransfer?.getData('text/plain');
					if (sourceId && sourceId !== ws.id && !sourceId.startsWith('any-agent-import:')) {
						await this.workspacesExplorerService.reorderWorkspaces(sourceId, ws.id);
						this.renderContent();
					}
				};

				// UI-88: a Quick Note dropped on the workspace card becomes a ticket / file at the workspace root
				attachQuickNoteDropTarget(wsCard, () => ({ uri: ws.uri.toString(), kind: 'workspace', label: ws.name }), this.commandService);

				const isExpanded = this._isNodeExpanded(canonicalWsId);
				const isPinned = isWorkspacePinned(workspacePins, canonicalWsId);

				// Card Header
				const cardHeader = append(wsCard, $('.card-header-row'));
				cardHeader.setAttribute('data-sync-key', `ws-header:${canonicalWsId}`);
				cardHeader.style.display = 'flex';
				cardHeader.style.alignItems = 'center';
				cardHeader.style.justifyContent = 'space-between';
				cardHeader.style.padding = '6px 8px';
				cardHeader.style.cursor = 'pointer';
				cardHeader.title = `${ws.name} - ${ws.uri.fsPath} (Right click for menu, drag to reorder, double click to open in window)`;


				// Native VS Code Context Menu on Right Click
				cardHeader.oncontextmenu = async (e) => {
					e.preventDefault();
					e.stopPropagation();
					const wsFolder = ws.uri.path.endsWith('.code-workspace') ? dirname(ws.uri) : ws.uri;
					const gitActions = await this.gitMenuActions(wsFolder, wsFolder, ws.name, true, `${ws.code ? `${ws.code}-0000 ` : ''}${ws.name}`);

					const actions = [
						new Action('toggle_pin_workspace', isPinned ? 'Unpin' : 'Pin to Top', ThemeIcon.asClassName(isPinned ? Codicon.pinned : Codicon.pin), true, async () => {
							this._toggleWorkspacePin(canonicalWsId);
						}),
						new Action('refresh_workspace', 'Refresh', ThemeIcon.asClassName(Codicon.refresh), true, async () => {
							// CI-113: Refresh also adds the workspaces waiting in the request inbox
							void this.commandService.executeCommand(PROCESS_WORKSPACE_REQUESTS_COMMAND_ID);
							this.workspacesExplorerService.refreshCaches(ws.uri);
							this.renderContent();
							const activeEditor = this.editorService.activeEditorPane;
							if (activeEditor && isRefreshablePane(activeEditor)) {
								await activeEditor.refresh();
							}
							this.notificationService.status(`Refreshed workspace '${ws.name}'.`, { hideAfter: 3000 });
						}),
						new Action('show_in_explorer', 'Show in Explorer', ThemeIcon.asClassName(Codicon.folderLibrary), true, async () => {
							await this.showInExplorer(ws.uri);
						}),
						new Action('reveal_in_os', isMacintosh ? 'Reveal in Finder' : 'Reveal in Explorer', ThemeIcon.asClassName(Codicon.folder), true, async () => {
							try {
								await this.commandService.executeCommand('revealFileInOS', ws.uri);
							} catch {
								this.notificationService.warn(`Path does not exist: ${ws.uri.fsPath}`);
							}
						}),
						new Action('toggle_removed_items', this._showRemovedItems ? 'Hide Removed Tickets' : 'Show Removed Tickets', ThemeIcon.asClassName(this._showRemovedItems ? Codicon.eyeClosed : Codicon.eye), true, async () => {
							this._showRemovedItems = !this._showRemovedItems;
							this._storageService.store('anyagent.workspacesExplorer.showRemovedItems', this._showRemovedItems, StorageScope.PROFILE, StorageTarget.USER);
							this.renderContent();
						}),
						// CI-118: read-only relation check (Fix only after a confirmation)
						new Action('check_ticket_relations', 'Check Ticket Relations', ThemeIcon.asClassName(Codicon.checklist), true, async () => {
							await this._checkTicketRelations(ws);
						}),
						// UI-91: removing and trashing are done by the user directly, not through Agent Central
						new Action('remove_entry', 'Remove Entry from Explorer', ThemeIcon.asClassName(Codicon.close), true, async () => {
							await this.workspacesExplorerService.removeWorkspace(ws.uri);
							this.notificationService.status(`Removed '${ws.name}' from the list. The folder is unchanged; add it again any time.`, { hideAfter: 3000 });
						}),
						new Action('move_to_trash', 'Move to Trash...', ThemeIcon.asClassName(Codicon.trash), true, async () => {
							await this._moveWorkspaceToTrash(ws);
						})
					];

					this.contextMenuService.showContextMenu({
						getAnchor: () => ({ x: e.clientX, y: e.clientY }),
						getActions: () => {
							// UI-170: the problem list of the red count, also from the keyboard (context menu key)
							const problems = this._problemMenuActions(ws.uri, ws.name, () => this._findProblemCountAnchor(ws.uri, cardHeader));
							return [...actions, ...(gitActions.length ? [new Separator(), ...gitActions] : []), ...(problems.length ? [new Separator(), ...problems] : []), new Separator(), this._createChildCountMenu()];
						}
					});
				};

				const headerLeft = append(cardHeader, $('.header-left'));
				headerLeft.style.display = 'flex';
				headerLeft.style.alignItems = 'center';
				headerLeft.style.gap = '6px';
				headerLeft.style.overflow = 'hidden';

				const chevronIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(isExpanded ? Codicon.chevronDown : Codicon.chevronRight)));
				chevronIcon.style.opacity = '0.6';
				chevronIcon.style.fontSize = '11px';
				chevronIcon.title = isExpanded ? 'Collapse' : 'Expand';
				chevronIcon.onclick = (e) => {
					e.stopPropagation();
					const expandedNow = this._toggleNodeExpanded(canonicalWsId);
					chevronIcon.className = ThemeIcon.asClassName(expandedNow ? Codicon.chevronDown : Codicon.chevronRight);
					chevronIcon.title = expandedNow ? 'Collapse' : 'Expand';
					this.renderContent();
				};

				const customModules = await (customModulesByWs.get(ws.id) ?? this._getCustomModules(ws.uri));
				const customModulesMap = buildCustomModulesVisualMap(customModules);

				let wsIcon: HTMLElement;
				let badgeText = '';
				let badgeBg = '';
				let badgeFg = '';

				if (ws.detectedType === 'job') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.rocket)));
					wsIcon.style.color = '#fbbf24';
					badgeText = 'JOB';
					badgeBg = 'rgba(251, 191, 36, 0.2)';
					badgeFg = '#fbbf24';
				} else if (ws.detectedType === 'project') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.project)));
					wsIcon.style.color = '#60a5fa';
					badgeText = 'PROJECT';
					badgeBg = 'rgba(96, 165, 250, 0.2)';
					badgeFg = '#60a5fa';
				} else if (ws.detectedType === 'task') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.checklist)));
					wsIcon.style.color = '#a78bfa';
					badgeText = 'TASK';
					badgeBg = 'rgba(167, 139, 250, 0.2)';
					badgeFg = '#a78bfa';
				} else if (ws.detectedType === 'workflow') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(WORKFLOW_ICON)));
					wsIcon.style.color = '#0d9488';
					badgeText = 'WORKFLOW';
					badgeBg = 'rgba(13, 148, 136, 0.2)';
					badgeFg = '#0d9488';
				} else if (ws.detectedType === 'analysis') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.graph)));
					wsIcon.style.color = '#34d399';
					badgeText = 'ANALYSIS';
					badgeBg = 'rgba(52, 211, 153, 0.2)';
					badgeFg = '#34d399';
				} else if (ws.detectedType === 'note') {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.book)));
					wsIcon.style.color = '#2dd4bf';
					badgeText = 'NOTE';
					badgeBg = 'rgba(45, 212, 191, 0.2)';
					badgeFg = '#2dd4bf';
				} else if (ws.detectedType && ws.detectedType !== 'workspace' && ws.detectedType !== 'folder') {
					const visual = getSubWorkflowTicketVisual(ws.detectedType) || customModulesMap.get(ws.detectedType.toLowerCase());
					const customIcon = visual?.icon || getCustomIconForName(ws.detectedType);
					const customColor = visual?.color || getColorForName(ws.detectedType);
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(customIcon)));
					wsIcon.style.color = customColor;
					badgeText = ws.detectedType.toUpperCase();
					badgeBg = hexToRgba(customColor, 0.2);
					badgeFg = customColor;
				} else {
					wsIcon = append(headerLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder)));
					wsIcon.style.color = 'inherit';
				}

				const wsSnapshot = this.workspacesExplorerService.getMetadataSnapshot(ws.uri);
				// UI-86: the code read from the workspace's own files (ws.code) comes first; the snapshot only as a fallback
				let wsPrefix = ws.code || wsSnapshot?.entityCode || '';
				if (!wsPrefix && wsSnapshot?.ticketId && wsSnapshot.ticketId.includes('-')) {
					wsPrefix = wsSnapshot.ticketId.split('-')[0];
				}
				if (!wsPrefix && wsSnapshot?.workspaceId && wsSnapshot.workspaceId.includes('-')) {
					wsPrefix = wsSnapshot.workspaceId.split('-')[0];
				}
				if (wsPrefix) {
					wsPrefix = wsPrefix.toUpperCase();
				}

				const wsTitle = wsSnapshot?.title || ws.name;
				const wsDisplayText = (wsPrefix && wsTitle && wsTitle !== wsPrefix) ? `${wsPrefix} ${wsTitle}` : (wsPrefix || wsTitle || ws.name);

				const wsTitleSpan = append(headerLeft, $('span', {
					style: 'font-weight: 600; font-size: 11.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;'
				}));
				wsTitleSpan.innerText = wsDisplayText;
				wsTitleSpan.title = `${wsDisplayText} (${ws.uri.fsPath})`;

				// UI-17: visible descendant tickets of the whole workspace
				let wsChildCountSig = 'missing';
				if (!ws.isMissing) {
					const pill = this._describeChildCountPill(ws.uri, wsDisplayText);
					wsChildCountSig = pill.sig;
					pill.append(headerLeft);
					if (headerLeft.lastElementChild !== wsTitleSpan) {
						wsTitleSpan.style.flex = '0 1 auto';
					}
				}

				// Header Right Container (Badges + Actions)
				const headerRight = append(cardHeader, $('.header-right'));
				headerRight.style.display = 'flex';
				headerRight.style.alignItems = 'center';
				headerRight.style.gap = '6px';
				headerRight.style.flexShrink = '0';

				if (badgeText) {
					const badge = append(headerRight, $('span', { style: `font-size: 8.5px; padding: 1px 5px; border-radius: 3px; background: ${badgeBg}; color: ${badgeFg}; font-weight: 600; text-transform: uppercase;` }, badgeText));
					badge.title = `Entity Type: ${badgeText}`;
				}

				cardHeader.setAttribute(
					'data-visual-sig',
					`${isExpanded ? '1' : '0'}|${isPinned ? 'P' : ''}|${ws.detectedType || ''}|${wsDisplayText}|${badgeText}|${badgeBg}|${badgeFg}|${wsIcon.className}|${wsIcon.style.color}|${wsChildCountSig}|${ws.name}`
				);

				cardHeader.setAttribute(KEEP_SIG, `${isPinned ? 'P' : ''}|${ws.detectedType || ''}|${ws.name}|${ws.uri.toString()}`);

				// Header Actions
				const headerActions = append(headerRight, $('.header-actions'));
				headerActions.style.display = 'flex';
				headerActions.style.alignItems = 'center';
				headerActions.style.gap = '6px';

				const createBtn = append(headerActions, $('span' + ThemeIcon.asCSSSelector(Codicon.plus)));
				createBtn.style.opacity = '0.8';
				createBtn.style.fontSize = '13px';
				createBtn.title = `New Entity in '${ws.name}'...`;
				createBtn.onclick = (e) => {
					e.stopPropagation();
					this.showCreateResourceModal(ws.uri, ws.name);
				};

				// Pin to Top / Unpin (UI-11): always visible when pinned, otherwise only while hovering the header
				const pinBtn = append(headerActions, $('span' + ThemeIcon.asCSSSelector(isPinned ? Codicon.pinned : Codicon.pin)));
				pinBtn.style.fontSize = '13px';
				pinBtn.style.opacity = '0.8';
				pinBtn.style.visibility = isPinned ? 'visible' : 'hidden';
				if (isPinned) {
					pinBtn.style.color = '#38bdf8';
				}
				pinBtn.title = isPinned ? 'Unpin' : 'Pin to Top';
				pinBtn.setAttribute('role', 'button');
				pinBtn.setAttribute('aria-label', pinBtn.title);
				pinBtn.onclick = (e) => {
					e.stopPropagation();
					this._toggleWorkspacePin(canonicalWsId);
				};
				cardHeader.onmouseenter = () => {
					cardHeader.style.backgroundColor = 'rgba(255, 255, 255, 0.04)';
					pinBtn.style.visibility = 'visible';
				};
				cardHeader.onmouseleave = () => {
					cardHeader.style.backgroundColor = 'transparent';
					pinBtn.style.visibility = isPinned ? 'visible' : 'hidden';
				};

				// Single Click: Select workspace card, open its Domain Form in main editor area, and toggle expansion in-place
				cardHeader.onclick = async () => {
					this.selectedWorkspaceId = canonicalWsId;
					this.selectedItemId = canonicalWsId;
					this.selectedItemIds.clear();
					this.lastSelectedAnchorId = undefined;

					this._toggleNodeExpanded(canonicalWsId);

					this.renderContent();

					try {
						if (ws.detectedType === 'workflow') {
							await this.editorService.openEditor(new WorkflowEditorInput(ws.uri, ws.name), { pinned: true });
						} else {
							await this.editorService.openEditor(new EntityDetailEditorInput(ws.uri, ws.name), { pinned: true });
						}
					} catch (err) {
						console.error('Failed to open Workspace domain editor', err);
					}
				};

				// Expanded Body: Inner Scrollable Children Container
				if (isExpanded) {
					const childrenContainer = append(wsCard, $('.children-container'));
					childrenContainer.setAttribute('data-sync-key', `ws-children:${canonicalWsId}`);
					childrenContainer.setAttribute('data-sync-container', '1');
					childrenContainer.style.padding = '4px 8px 8px 6px';
					childrenContainer.style.display = 'flex';
					childrenContainer.style.flexDirection = 'column';
					childrenContainer.style.gap = '3px';
					childrenContainer.style.borderTop = '1px solid rgba(255, 255, 255, 0.04)';
					childrenContainer.style.maxHeight = 'calc(88vh - 100px)';
					childrenContainer.style.overflowY = 'auto';

					await this.renderChildrenTree(childrenContainer, ws.uri, canonicalWsId, 1, currentVersion, customModulesMap);
				}
			}
		}

		if (this.renderVersion !== currentVersion || !this.treeBoxEl) {
			return false;
		}
		this._reconcileDomChildren(this.treeBoxEl, treeBox);
		this.renderedOrder = [];
		this._liveRows.clear();
		this._collectRenderedRows(this.treeBoxEl);
		this._shownWorkspaceKeys = workspaces.map(w => this.getCanonicalId(w.uri.path.endsWith('.code-workspace') ? dirname(w.uri) : w.uri).replace(/\/+$/, ''));
		for (const card of Array.from(this.treeBoxEl.children)) {
			const header = card.children[0] as HTMLElement | undefined;
			if (header?.matches(':hover')) {
				header.onmouseenter?.call(header, new MouseEvent('mouseenter')); // (its pin button shows while the pointer is on it)
			}
		}
		this.updateSelectionVisuals();
		if (this._scrollToSelectionPending) {
			const selectedRow = this.renderedOrder.find(r => r.canonicalId === this.selectedItemId)?.rowEl;
			if (selectedRow) {
				this._scrollToSelectionPending = false;
				if (!this._isRowInView(selectedRow)) {
					selectedRow.scrollIntoView({ block: 'center' });
				}
			}
		}
		return true;
	}

	/** Collects the live tree rows in document order (depth-first) into `renderedOrder`. */
	private _collectRenderedRows(parent: Element): void {
		for (const el of Array.from(parent.children)) {
			const entry = el.classList.contains('child-item-row') ? this.rowRenderEntries.get(el as HTMLElement) : undefined;
			if (entry) {
				entry.rowEl = el as HTMLElement;
				this.renderedOrder.push(entry);
				this._liveRows.set(`row:${entry.canonicalId}`, entry.rowEl);
			}
			this._collectRenderedRows(el);
		}
	}

	/** What an expanded folder holds: as it was read last, or read now. */
	private async _readFolder(folderUri: URI, key: string, limit: number | undefined): Promise<IFolderContent> {
		const known = this._folderContents.get(key);
		if (known && known.limit === limit && known.showRemoved === this._showRemovedItems && Date.now() - known.at < MainWorkspaceViewPane.FOLDER_CONTENT_TTL) {
			return known;
		}
		const [at, showRemoved, version] = [Date.now(), this._showRemovedItems, this.renderVersion];
		this._foldersBeingRead.set(key, (this._foldersBeingRead.get(key) ?? 0) + 1);
		try {
			const page = await this.workspacesExplorerService.scanWorkspaceChildrenPaginated(folderUri, showRemoved, limit);
			// CI-95: each ticket's status category and color come from its own template
			const statusInfos = new Map<IWorkspaceChildItem, ITicketStatusInfo>(await Promise.all(page.items.map(async c =>
				[c, c.type !== 'folder' && c.type !== 'file' ? await this.workspacesExplorerService.getStatusInfoForTicket(c.uri, c.type) : DEFAULT_TICKET_STATUS_INFO] as const)));
			const content: IFolderContent = { limit, showRemoved, at, page, statusInfos, labels: await this.workspacesExplorerService.getWorkspaceLabels(folderUri) };
			// (a change that came while it was read has marked it: it is read again with the next update)
			if (this.renderVersion === version) {
				this._folderContents.set(key, content);
			}
			return content;
		} finally {
			const left = this._foldersBeingRead.get(key)! - 1;
			if (left > 0) {
				this._foldersBeingRead.set(key, left);
			} else {
				this._foldersBeingRead.delete(key);
			}
		}
	}

	private async renderChildrenTree(
		parentContainer: HTMLElement,
		folderUri: URI,
		parentWsId: string,
		depth: number,
		currentVersion: number,
		customModulesMap?: Map<string, { color: string; icon: ThemeIcon }>
	): Promise<void> {
		if (!customModulesMap) {
			const mods = await this._getCustomModules(folderUri);
			customModulesMap = buildCustomModulesVisualMap(mods);
		}

		const parentCanonicalKey = this.getCanonicalId(folderUri);
		const visibleLimit = this.filterText || this._activeSearch
			? undefined
			: (this.nodeVisibleLimitMap.get(parentCanonicalKey) || MainWorkspaceViewPane.INITIAL_CHILDREN_BATCH_SIZE);

		const { page, statusInfos, labels: workspaceLabels } = await this._readFolder(folderUri, parentCanonicalKey, visibleLimit);
		const categoryOf = (c: IWorkspaceChildItem, status: string) => (statusInfos.get(c) ?? DEFAULT_TICKET_STATUS_INFO).getCategory(status);
		if (this.renderVersion !== currentVersion || !this.containerEl) {
			return;
		}
		// UI-15 / UI-16 / UI-35: show the tickets whose status category is selected, at any depth; a non-matching ticket
		// with matches below stays as dimmed path context, a branch without matches is hidden. The sub-tree summary
		// (UI-17 scan) tells whether a collapsed / unloaded branch has matches.
		const isTicketItem = (c: IWorkspaceChildItem) => c.type !== 'folder' && c.type !== 'file';
		// UI-21: in search results only the matches and their ancestors are shown, even when the status filter hides them
		const search = this._activeSearch;
		const filterSummary = !search && this._hiddenStatusCategories.size > 0
			? await this.workspacesExplorerService.getTicketSubtreeSummary(folderUri).catch(() => undefined)
			: undefined;
		if (this.renderVersion !== currentVersion || !this.containerEl) {
			return;
		}
		const summaryNodes = new Map<string, ITicketSubtreeNode>();
		for (const node of filterSummary?.children ?? []) {
			if (node.resource) {
				summaryNodes.set(this.getCanonicalId(node.resource), node);
			}
		}
		const { visible: children, hiddenCount, verdicts } = search
			? { visible: page.items.filter(c => search.tree.visible.has(this.getCanonicalId(c.id))), hiddenCount: 0, verdicts: new Map<IWorkspaceChildItem, IStatusFilterVerdict>() }
			: applyStatusFilterWithPaths(page.items, this._hiddenStatusCategories, this._showRemovedItems,
				c => isTicketItem(c) && c.status ? { status: c.status, category: categoryOf(c, c.status) } : undefined,
				c => summaryNodes.get(this.getCanonicalId(c.uri)),
				c => this._revealedDespiteFilter.has(this.getCanonicalId(c.id)));
		if (currentVersion === this.renderVersion && !this._treeLoad.isLoaded) {
			// UI-54: "N tickets so far" under "Loading workspaces…"
			this._loadTicketCount += children.filter(isTicketItem).length;
			this._updateLoadTicketCount();
		}
		for (const c of page.items) {
			const key = this.getCanonicalId(c.id);
			if (verdicts.get(c)?.role === 'path') {
				this._filterPathKeys.add(key);
			} else if (!search) {
				this._filterPathKeys.delete(key);
			}
		}
		const hiddenText = describeHiddenTickets(hiddenCount);
		const appendHiddenLine = () => {
			if (hiddenText) {
				const hiddenEl = append(parentContainer, $('div', { style: `font-size: 10px; opacity: 0.45; font-style: italic; padding: 2px 0 2px ${depth * 12 + 16}px;`, title: `${describeStatusFilter(this._hiddenStatusCategories)}. Counts every ticket in the hidden branches (no ticket in them matches); use the filter icon in the panel header to show them` }, hiddenText));
				hiddenEl.setAttribute('data-sync-key', `hidden:${parentCanonicalKey}`);
				hiddenEl.setAttribute('data-visual-sig', `hidden:${hiddenCount}:${depth}`);
			}
		};

		if (children.length === 0 && hiddenCount > 0) {
			appendHiddenLine();
			return;
		}

		if (children.length === 0) {
			if (search) {
				return;
			}
			const isPlainFolder = !await this.fileService.exists(URI.joinPath(folderUri, '.agents', 'ticket.md')) &&
				!await this.fileService.exists(URI.joinPath(folderUri, 'ticket.md'));
			if (isPlainFolder) {
				const emptyFolderEl = append(parentContainer, $('div', { style: `font-size: 11px; opacity: 0.4; padding: 4px 0 4px ${depth * 12}px;` }, '(Empty folder)'));
				emptyFolderEl.setAttribute('data-sync-key', `empty:${folderUri.toString()}`);
				emptyFolderEl.setAttribute('data-visual-sig', `empty:${depth}`);
			}
			return;
		}

		for (const child of children) {
			const canonicalChildId = this.getCanonicalId(child.id);
			const isDirectory = child.type !== 'file';
			const isExpanded = isDirectory && this._isNodeExpanded(canonicalChildId);
			const searchMatch = search?.tree.matchByKey.get(canonicalChildId);
			const filterVerdict = verdicts.get(child);
			const isFilterPath = filterVerdict?.role === 'path';
			const isChildSelected = this.selectedItemIds.has(canonicalChildId) || (this.selectedWorkspaceId === parentWsId && this.selectedItemId === canonicalChildId);
			if (isChildSelected && this.selectedItemIds.size === 0) {
				this.selectedItemIds.add(canonicalChildId);
			}

			const isRemoved = !!(child.status && (
				child.status.toLowerCase() === 'removed' ||
				child.status.toLowerCase() === 'canceled' ||
				child.status.toLowerCase() === 'cancelled'
			));

			// what the row shows (UI-265: a row that shows it already is not built again)
			let isDraggable = true;
			if (child.type === 'file' || child.type === 'folder' || isRemoved) {
				isDraggable = false;
			}
			const activeInput = this.editorService.activeEditor;
			if (activeInput instanceof WorkflowEditorInput) {
				const activeWorkflowUriStr = activeInput.workflowUri.toString().toLowerCase();
				if (child.uri.toString().toLowerCase() === activeWorkflowUriStr) {
					isDraggable = false;
				}
			}

			const childSnapshot = this.workspacesExplorerService.getMetadataSnapshot(child.uri);
			const childTicketId = child.ticketId || childSnapshot?.ticketId || child.code || child.name;
			const childTitle = child.title || childSnapshot?.title || '';
			const isTicketEntity = child.type !== 'folder' && child.type !== 'file';
			const childDisplayText = isTicketEntity
				? (childTitle || childTicketId || child.name)
				: ((childTitle && childTitle !== childTicketId) ? `${childTicketId} ${childTitle}` : (childTicketId || child.name));
			const typeVisual = isTicketEntity && child.type !== 'workspace' ? resolveTicketTypeVisual(child.type, customModulesMap) : undefined;
			const filterPathText = isFilterPath ? describeFilterPathRow(child.status, filterVerdict.matchingBelow) : undefined;
			const failureMarker = isTicketEntity && isDirectory ? this._describeTicketFailureMarker(child.uri) : undefined;
			const showsIndependent = isTicketEntity && isDirectory && this._showsIndependent(child);
			const countPill = isTicketEntity && isDirectory ? this._describeChildCountPill(child.uri, childTicketId && childTicketId !== childDisplayText ? `${childTicketId} ${childDisplayText}` : childDisplayText) : undefined;
			// UI-170: also a problem ticket (or its path) in "Show only these", and a ticket shown for now from a problem list
			const isRevealed = filterVerdict?.role === 'revealed';
			// UI-21: a search result whose status category is hidden by the funnel is still shown, with a hint
			const hiddenByFilterHint = !!(search || isRevealed) && isTicketEntity && !!child.status && isHiddenByStatusFilter(this._hiddenStatusCategories, child.status, categoryOf(child, child.status));
			const childLabels = isTicketEntity ? (child.labels || []) : [];
			// UI-15: the ticket's status as a compact chip colored by its category; UI-65: every ticket row has a chip
			// (no Status line: an explicit "No status")
			const statusChipModel = isTicketEntity ? resolveTicketStatusChip(child.status, { getCategory: s => categoryOf(child, s ?? '') }) : undefined;
			const statusCategory = statusChipModel?.category;
			// UI-50: while the ticket runs, the Running chip replaces the status chip (live, never written to ticket.md)
			const liveRun = isTicketEntity ? this.runActivityService.getLiveRun(child.uri) : undefined;
			const liveChip = liveRun ? liveRunChipInput(liveRun, true) : undefined;

			const rowKey = `row:${canonicalChildId}`;
			const keepSig = `${depth}|${child.type}|${isDirectory ? 'd' : ''}${isDraggable ? 'g' : ''}${isRemoved ? 'x' : ''}${isFilterPath ? 'p' : ''}${searchMatch ? 'm' : ''}|${child.name}`;
			const visualSig = JSON.stringify([
				keepSig, isDirectory && isExpanded, childDisplayText, childTicketId, typeVisual ? [typeVisual.icon.id, typeVisual.color, typeVisual.badgeText, typeVisual.badgeBg, typeVisual.badgeFg] : 0,
				childLabels.map(l => [l, getLabelColor(workspaceLabels, l)]), child.status || '', statusChipModel?.text, statusCategory, liveChip ? [liveChip.state, liveChip.text, liveChip.tooltip] : 0,
				failureMarker?.sig, showsIndependent, countPill?.sig, searchMatch ? search!.result.query : search ? 0 : '', hiddenByFilterHint ? [isRevealed, this._hiddenStatusCategories.signature] : 0, search?.problems ?? 0, filterPathText
			]);
			const liveRow = this._liveRows.get(rowKey);
			const entry: IRenderedRowEntry = { canonicalId: canonicalChildId, child, parentWsId, parentFolderUri: folderUri, rowEl: parentContainer, statusCategory: child.status && isTicketEntity ? categoryOf(child, child.status) : undefined };
			const renderBelow = async () => {
				// If directory is expanded, recursively render sub-tree container
				if (isExpanded) {
					const subContainer = append(parentContainer, $('.sub-children-container'));
					subContainer.setAttribute('data-sync-key', `sub:${canonicalChildId}`);
					subContainer.setAttribute('data-sync-container', '1');
					subContainer.style.display = 'flex';
					subContainer.style.flexDirection = 'column';
					subContainer.style.gap = '2px';
					await this.renderChildrenTree(subContainer, child.uri, parentWsId, depth + 1, currentVersion, customModulesMap);
				}
			};
			if (liveRow?.getAttribute(VISUAL_SIG) === visualSig) {
				const same = append(parentContainer, $('div'));
				same.setAttribute(SYNC_KEY, rowKey);
				same.setAttribute(VISUAL_SIG, visualSig);
				this.rowRenderEntries.set(same, entry);
				await renderBelow();
				continue;
			}

			const childRow = append(parentContainer, $('.child-item-row'));
			childRow.setAttribute(SYNC_KEY, rowKey);
			childRow.setAttribute(KEEP_SIG, keepSig);
			childRow.setAttribute(VISUAL_SIG, visualSig);
			childRow.style.display = 'flex';
			childRow.style.alignItems = 'center';
			childRow.style.justifyContent = 'space-between';
			childRow.style.padding = `4px 6px 4px ${depth * 12}px`;
			childRow.style.borderRadius = '4px';
			childRow.style.cursor = 'pointer';
			childRow.style.userSelect = 'none';
			if (isRemoved) {
				childRow.style.opacity = '0.55';
			} else if (search && !searchMatch) {
				childRow.style.opacity = '0.8'; // UI-21: ancestor on the path to a match
			} else if (isFilterPath) {
				childRow.style.opacity = '0.55'; // UI-35: status filter path context (does not match itself)
			}
			if (isFilterPath) {
				childRow.classList.add('ticket-filter-path');
			}
			if (searchMatch) {
				// UI-21: subtle row highlight; background-image survives the selection / hover background-color changes
				childRow.classList.add('ticket-search-match');
				const tint = 'color-mix(in srgb, var(--vscode-list-highlightForeground) 12%, transparent)';
				childRow.style.backgroundImage = `linear-gradient(${tint}, ${tint})`;
				childRow.style.boxShadow = 'inset 2px 0 0 var(--vscode-list-highlightForeground)';
			}

			childRow.setAttribute(REST_OPACITY, childRow.style.opacity);
			this.rowRenderEntries.set(childRow, { ...entry, rowEl: childRow });
			/** The ticket as the row shows it now (the row stays when its ticket changes). */
			const shownChild = () => this.rowRenderEntries.get(childRow)?.child ?? child;

			if (isDraggable) {
				childRow.draggable = true;
				childRow.ondragstart = (e) => {
					e.stopPropagation();
					if (e.dataTransfer) {
						e.dataTransfer.setData('text/plain', `any-agent-import:${child.type}:${child.name}`);
						// UI-88: the ticket itself (e.g. dropped on Quick Notes to make a note from it)
						e.dataTransfer.setData(WORKSPACES_TICKET_DRAG_MIME, JSON.stringify({ uri: child.uri.toString(), type: child.type, name: child.name }));
						e.dataTransfer.effectAllowed = 'copy';
					}
					childRow.style.opacity = '0.5';
					childRow.setAttribute(DRAGGING, '1');
				};
				childRow.ondragend = () => {
					childRow.removeAttribute(DRAGGING);
					childRow.style.opacity = childRow.getAttribute(REST_OPACITY) ?? '';
				};
			}

			// UI-88: a Quick Note dropped on a ticket becomes its child ticket; on a folder / file a file in that folder (a
			// ticket goes to the folder's nearest ticket); removed tickets take no drops
			if (!isRemoved) {
				const dropKind = child.type === 'file' ? 'file' : child.type === 'folder' ? 'folder' : 'ticket';
				attachQuickNoteDropTarget(childRow, () => {
					const child = shownChild();
					return {
						uri: child.uri.toString(),
						kind: dropKind,
						ticketType: dropKind === 'ticket' ? child.type : undefined,
						label: dropKind === 'ticket' ? (child.ticketId || child.code || child.name) : child.name
					};
				}, this.commandService);
			}

			if (isChildSelected) {
				childRow.style.backgroundColor = 'rgba(56, 189, 248, 0.25)';
				childRow.style.border = '1px solid #38bdf8';
			} else {
				childRow.style.backgroundColor = 'transparent';
				childRow.style.border = '1px solid transparent';
			}

			childRow.onmouseenter = () => {
				if (!this.selectedItemIds.has(canonicalChildId)) {
					childRow.style.backgroundColor = 'rgba(255, 255, 255, 0.06)';
				}
			};
			childRow.onmouseleave = () => {
				if (!this.selectedItemIds.has(canonicalChildId)) {
					childRow.style.backgroundColor = 'transparent';
				}
			};

			// Right click context menu
			childRow.oncontextmenu = async (e) => {
				e.preventDefault();
				e.stopPropagation();
				const child = shownChild();
				const categoryNow = (item: IWorkspaceChildItem) => this.renderedOrder.find(r => r.child === item)?.statusCategory;
				const isRemovedNow = categoryNow(child) === 'Removed';

				if (!this.selectedItemIds.has(canonicalChildId)) {
					this.selectedWorkspaceId = parentWsId;
					this.selectedItemId = canonicalChildId;
					this.lastSelectedAnchorId = canonicalChildId;
					this.selectedItemIds.clear();
					this.selectedItemIds.add(canonicalChildId);
					this.updateSelectionVisuals();
				}

				const selectedChildren = this.renderedOrder
					.filter(r => this.selectedItemIds.has(r.canonicalId))
					.map(r => r.child);

				const snapshot = this.workspacesExplorerService.getMetadataSnapshot(child.uri);
				const realTicketId = snapshot?.ticketId || child.code || child.name;

				const childActions: IAction[] = [];

				// UI-92: one item per batch action (Delete Selected, Move Selected, Remove Selected below, Clear Selection)
				if (selectedChildren.length > 1) {
					const moveSelected = new Action('batch_move_selected', `Move Selected (${selectedChildren.length} Tickets) to...`, ThemeIcon.asClassName(Codicon.move), true, async () => {
						await this._moveSelectedTicketsTo(selectedChildren);
					});
					moveSelected.tooltip = 'Move the selected tickets (with their child tickets) under another ticket of this workspace or to the workspace root';
					childActions.push(
						new Action('batch_delete_selected', `Delete Selected (${selectedChildren.length} Items)...`, ThemeIcon.asClassName(Codicon.trash), true, async () => {
							await this.deleteSelectedItems(selectedChildren);
						}),
						moveSelected,
						new Action('batch_clear_selection', `Clear Selection (${selectedChildren.length})`, ThemeIcon.asClassName(Codicon.clearAll), true, async () => {
							this.selectedItemIds.clear();
							this.updateSelectionVisuals();
						})
					);
				}

				childActions.push(
					new Action('refresh_child', 'Refresh', ThemeIcon.asClassName(Codicon.refresh), true, async () => {
						this.workspacesExplorerService.refreshCaches(child.uri);
						this.renderContent();
						const activeEditor = this.editorService.activeEditorPane;
						if (activeEditor && isRefreshablePane(activeEditor)) {
							await activeEditor.refresh();
						}
						this.notificationService.status(`Refreshed '${child.name}'.`, { hideAfter: 3000 });
					})
				);

				// CI-75: run a ticket (like its Run button) or a ticket and its children (deepest first), as the User
				const childTypeLower = String(child.type).toLowerCase();
				if (selectedChildren.length <= 1 && isDirectory && child.type !== 'file' && child.type !== 'folder' && childTypeLower !== 'workspace' && childTypeLower !== 'workflow' && !isSubWorkflowTicketType(child.type) && !isRemoved && !isRemovedNow) {
					const runOne = new Action('run_ticket', 'Run Ticket', ThemeIcon.asClassName(Codicon.play), true, async () => {
						await this.commandService.executeCommand('anyagent.workspacesExplorer.runTicket', child.uri, realTicketId);
					});
					runOne.tooltip = 'Run this ticket like the Run button on its page (recorded as run by User)';
					const runAll = new Action('run_ticket_with_children', 'Run Ticket and Its Children', ThemeIcon.asClassName(Codicon.runAll), true, async () => {
						await this.commandService.executeCommand('anyagent.workspacesExplorer.runTicketWithChildren', child.uri, realTicketId);
					});
					runAll.tooltip = 'Run every ticket below this one that has something to run, deepest first, then this ticket';
					childActions.push(runOne, runAll, new Separator());
				}

				// UI-20 rework: a run failure stays marked after a manual status change; clearing it is explicit
				if (selectedChildren.length <= 1 && this.workspacesExplorerService.peekTicketFailure(child.uri)?.runFailure) {
					const clearMark = new Action('clear_failure_mark', 'Clear Failure Mark', ThemeIcon.asClassName(Codicon.eraser), true, async () => {
						await this._clearRunFailureMark(child.uri, realTicketId);
					});
					clearMark.tooltip = 'Clear the red mark of the last failed run (recorded in last_run.json and the work log); a new failed run marks it again';
					childActions.push(clearMark);
				}

				// CI-64: Independent from Parent (not for workspace root tickets)
				if (selectedChildren.length <= 1 && isDirectory && child.type !== 'file' && child.type !== 'folder' && String(child.type).toLowerCase() !== 'workspace') {
					const ticketMdUri = URI.joinPath(child.uri, '.agents', 'ticket.md');
					let independent = this.workspacesExplorerService.peekTicketIndependentFromParent(child.uri);
					try {
						independent = readIndependentFromParent((await this.fileService.readFile(ticketMdUri)).value.toString());
					} catch {
						// no ticket.md under .agents: keep the cached state
					}
					// the menu draws an item's icon where the check mark goes: while on, the icon is the check itself
					const toggle = new Action('toggle_independent_from_parent', 'Independent from Parent', ThemeIcon.asClassName(independent ? Codicon.check : Codicon.debugDisconnect), true, async () => {
						await this._setIndependentFromParent(ticketMdUri, child.uri, realTicketId, !independent);
					});
					toggle.checked = independent;
					toggle.tooltip = `When on, this ticket does not count toward its parent's completion (currently ${independent ? 'on' : 'off'})`;
					childActions.push(toggle);
				}

				if (isDirectory && !isRemoved) {
					childActions.push(new Action('create_sub_entity', `Create Sub-Entity...`, ThemeIcon.asClassName(Codicon.sparkleFilled), true, () => {
						this.showCreateResourceModal(child.uri, child.name);
					}));
				}

				if (child.type !== 'file' && child.type !== 'folder') {
					const formattedType = child.type.charAt(0).toUpperCase() + child.type.slice(1);
					childActions.push(
						new Action('edit_entity', `Edit ${formattedType} Details...`, ThemeIcon.asClassName(Codicon.sparkleFilled), true, async () => {
							try {
								if (child.type === 'workflow') {
									await this.editorService.openEditor(new WorkflowEditorInput(child.uri, child.name), { pinned: true });
								} else if (isSubWorkflowTicketType(child.type)) {
									await openSubWorkflowTicketCanvas(this.editorService, child.uri, child.name);
								} else {
									await this.editorService.openEditor(new EntityDetailEditorInput(child.uri, child.name, false), { pinned: true });
								}
							} catch (err) {
								console.error('Failed to open Entity editor:', err);
							}
						}),
						new Action('copy_ticket_json', 'Copy Ticket Content (JSON)', ThemeIcon.asClassName(Codicon.copy), true, async () => {
							const activePane = this.editorService.activeEditorPane;
							const ticketPane = activePane as { _entityUri?: URI; copyTicketAsJson?: () => Promise<void> } | undefined;
							if (ticketPane && ticketPane._entityUri?.toString() === child.uri.toString() && typeof ticketPane.copyTicketAsJson === 'function') {
								await ticketPane.copyTicketAsJson();
							} else {
								await EntityDetailEditor.copyTicketAtUriToClipboard(child.uri, child.name, this.fileService, this.clipboardService, this.notificationService);
							}
						})
					);
				}

				childActions.push(
					new Action('show_in_explorer', 'Show in Explorer', ThemeIcon.asClassName(Codicon.folderLibrary), true, async () => {
						await this.showInExplorer(child.uri);
					})
				);

				childActions.push(
					new Action('reveal_in_os', isMacintosh ? 'Reveal in Finder' : 'Reveal in Explorer', ThemeIcon.asClassName(Codicon.folder), true, async () => {
						try {
							await this.commandService.executeCommand('revealFileInOS', child.uri);
						} catch {
							this.notificationService.warn(`Path does not exist: ${child.uri.fsPath}`);
						}
					})
				);

				if (child.type === 'file') {
					childActions.push(
						new Action('open_child', 'Open File', ThemeIcon.asClassName(Codicon.goToFile), true, async () => {
							if (child.uri.path.toLowerCase().endsWith('.md')) {
								await this.commandService.executeCommand('markdown.showPreview', child.uri);
							} else {
								await this.openerService.open(child.uri);
							}
						})
					);
				}

				const isRemovedTicket = (item: IWorkspaceChildItem) => item.type !== 'file' && item.type !== 'folder' && categoryNow(item) === 'Removed';
				if (isRemoved || isRemovedTicket(child)) {
					const restoreTargets = selectedChildren.length > 1 ? selectedChildren.filter(isRemovedTicket) : [child];
					const restoreLabel = restoreTargets.length > 1 ? `Restore Selected (${restoreTargets.length} Tickets)` : 'Restore Ticket (Reactivate to Active)';
					childActions.push(
						new Action('restore_child_to_ws', restoreLabel, ThemeIcon.asClassName(Codicon.history), true, async () => {
							await this._restoreTickets(restoreTargets.length > 0 ? restoreTargets : [child]);
						})
					);
				} else if (selectedChildren.length > 1 ? selectedChildren.some(c => this._isTicketItem(c) && !isRemovedTicket(c)) : (child.type !== 'file' && child.type !== 'folder')) {
					childActions.push(
						new Action('remove_child_from_ws', selectedChildren.length > 1 ? `Remove Selected (${selectedChildren.length} Tickets) from Workspace` : 'Remove from Workspace', ThemeIcon.asClassName(Codicon.close), true, async () => {
							// UI-91: marks the ticket(s) Removed directly, not through Agent Central
							await this.markSelectedItemsRemoved(selectedChildren.length > 1 ? selectedChildren : [child]);
						})
					);
				}

				// CI-118: a ticket's parent is the folder that contains it; "Move to..." gives it a new parent
				if (selectedChildren.length <= 1 && isDirectory && child.type !== 'file' && child.type !== 'folder' && childTypeLower !== 'workspace') {
					const moveTo = new Action('move_ticket_to', 'Move to...', ThemeIcon.asClassName(Codicon.move), true, async () => {
						await this._moveTicketTo(child, realTicketId);
					});
					moveTo.tooltip = 'Move this ticket (with its child tickets) under another ticket of this workspace or to the workspace root';
					childActions.push(moveTo);
				}

				// the multi-select menu has its one "Delete Selected" at the top (UI-92)
				if (selectedChildren.length <= 1) {
					childActions.push(
						new Action('direct_delete_child', `Delete '${child.title || realTicketId}'...`, ThemeIcon.asClassName(Codicon.trash), true, async () => {
							await this.deleteSelectedItems([child]);
						})
					);
				}

				const statusPriorityMenus = await this._createSetStatusPriorityMenus(child, selectedChildren);
				if (statusPriorityMenus.length > 0) {
					childActions.push(new Separator(), ...statusPriorityMenus);
				}
				if (selectedChildren.length <= 1) {
					const plain = child.type === 'file' || child.type === 'folder';
					const itemName = plain ? child.name : child.title && child.title !== realTicketId ? `${realTicketId} ${child.title}` : realTicketId;
					const gitActions = await this.gitMenuActions(child.uri, await this.workspacesExplorerService.findWorkspaceRootUri(child.uri), itemName, false, child.type === 'file' ? undefined : itemName);
					if (gitActions.length) {
						childActions.push(new Separator(), ...gitActions);
					}
				}
				const problemActions = this._problemMenuActions(child.uri, child.title && child.title !== realTicketId ? `${realTicketId} ${child.title}` : realTicketId,
					() => this._findProblemCountAnchor(child.uri, childRow));
				if (problemActions.length) {
					childActions.push(new Separator(), ...problemActions);
				}
				childActions.push(new Separator(), this._createChildCountMenu());

				this.contextMenuService.showContextMenu({
					getAnchor: () => ({ x: e.clientX, y: e.clientY }),
					getActions: () => childActions
				});
			};

			const childLeft = append(childRow, $('.child-left'));
			childLeft.style.display = 'flex';
			childLeft.style.alignItems = 'center';
			childLeft.style.gap = '6px';
			childLeft.style.overflow = 'hidden';
			childLeft.style.flex = '1';

			// Folder expansion chevron
			if (isDirectory) {
				const chevronIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(isExpanded ? Codicon.chevronDown : Codicon.chevronRight)));
				chevronIcon.style.opacity = '0.6';
				chevronIcon.style.fontSize = '11px';
				chevronIcon.title = isExpanded ? 'Collapse' : 'Expand';
				chevronIcon.onclick = (e) => {
					e.stopPropagation();
					const expandedNow = this._toggleNodeExpanded(canonicalChildId);
					chevronIcon.className = ThemeIcon.asClassName(expandedNow ? Codicon.chevronDown : Codicon.chevronRight);
					chevronIcon.title = expandedNow ? 'Collapse' : 'Expand';
					this.renderContent();
				};
			} else {
				const spacer = append(childLeft, $('span'));
				spacer.style.display = 'inline-block';
				spacer.style.width = '11px';
				spacer.style.flexShrink = '0';
			}

			let childIcon: HTMLElement;
			let badgeText = '';
			let badgeBg = '';
			let badgeFg = '';

			if (child.type === 'workspace') {
				childIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder)));
				childIcon.style.color = '#38bdf8';
				badgeText = 'WORKSPACE';
				badgeBg = 'rgba(56, 189, 248, 0.2)';
				badgeFg = '#38bdf8';
			} else if (child.type === 'folder' && isRunFolderName(child.name)) {
				// CI-155: a workflow's run folder (everything one run produced)
				childIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.folderLibrary)));
				childIcon.style.color = 'var(--vscode-charts-blue, #3b82f6)';
				childIcon.classList.add('anyagent-run-folder-icon');
				badgeText = 'RUN';
				badgeBg = 'rgba(59, 130, 246, 0.16)';
				badgeFg = 'var(--vscode-charts-blue, #3b82f6)';
				childRow.setAttribute('data-run-folder', child.name);
			} else if (child.type === 'folder') {
				childIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.folder)));
				childIcon.style.opacity = '0.8';
			} else if (child.type === 'file') {
				childIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(Codicon.file)));
				childIcon.style.opacity = '0.7';
			} else {
				// UI-48: the type visual is shared with the "Run Ticket and Its Children" tab
				const visual = typeVisual!;
				childIcon = append(childLeft, $('span' + ThemeIcon.asCSSSelector(visual.icon)));
				childIcon.style.color = visual.color;
				badgeText = visual.badgeText;
				badgeBg = visual.badgeBg;
				badgeFg = visual.badgeFg;
			}

			const childTitleSpan = append(childLeft, $('span', {
				style: 'font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; flex: 1; min-width: 0;'
			}));
			this._appendHighlightedText(childTitleSpan, childDisplayText, searchMatch ? findMatchRange(childDisplayText, search!.result.query) : undefined, false);
			const runFolderText = child.type === 'folder' ? describeRunFolder(child.name) : undefined;
			childTitleSpan.title = isTicketEntity
				? `${childDisplayText} [${childTicketId} · ${badgeText}] (${child.uri.fsPath})`
				: runFolderText
					? `Run folder: ${runFolderText}. The tickets and files this run of the workflow produced. (${child.uri.fsPath})`
					: `${childDisplayText} (${child.uri.fsPath})`;
			if (filterPathText) {
				childTitleSpan.title = `${filterPathText}\n${childTitleSpan.title}`;
				childRow.title = filterPathText;
			}

			// UI-17: visible descendant tickets of this ticket, as a muted pill right after the title
			failureMarker?.append(childLeft);
			if (showsIndependent) {
				this._appendIndependentMarker(childLeft);
			}
			countPill?.append(childLeft);
			if (childLeft.lastElementChild !== childTitleSpan) {
				childTitleSpan.style.flex = '0 1 auto';
			}

			if (hiddenByFilterHint) {
				// UI-170: the hint gives way first in a narrow tree (the title keeps its room); the full text is in the tooltip
				const hint = append(childLeft, $(isRevealed ? 'span.ticket-search-hidden-hint.ticket-revealed-hint' : 'span.ticket-search-hidden-hint', { style: 'flex: 0 1000 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 9.5px; font-style: italic; color: var(--vscode-descriptionForeground);' }, isRevealed ? '(shown for now)' : '(hidden by filter)'));
				hint.title = `${describeStatusFilter(this._hiddenStatusCategories)}. ${isRevealed
					? 'Shown for now because you chose it from a problem list (or a ticket below it). Your filter is not changed'
					: search?.problems ? 'Shown because it has a problem or is on the path to one' : 'Shown because it is on the path to a search result'}`;
				if (childLeft.lastElementChild !== childTitleSpan) {
					childTitleSpan.style.flex = '0 1 auto';
				}
			}

			// Ticket labels (UI-13): small colored chips after the title; the title keeps priority when space is short
			if (childLabels.length > 0) {
				childTitleSpan.style.flex = '0 1 auto';
				appendTicketLabelChips(childLeft, childLabels, workspaceLabels);
			}

			// Right-Aligned Badges & Actions Group
			const childRight = append(childRow, $('.child-right'));
			childRight.style.display = 'flex';
			childRight.style.alignItems = 'center';
			childRight.style.gap = '4px';
			childRight.style.flexShrink = '0';

			if (liveChip) {
				appendTicketRunningChip(childRight, liveChip);
			} else if (statusChipModel && statusCategory) {
				appendTicketStatusChip(childRight, statusChipModel.text, statusCategory);
			} else if (statusChipModel) {
				appendTicketNoStatusChip(childRight, statusChipModel.text, statusChipModel.tooltip);
			}

			if (badgeText) {
				const displayedBadgeText = isTicketEntity ? childTicketId : badgeText;
				const badge = append(childRight, $('span', { style: `font-size: 8px; padding: 1px 5px; border-radius: 3px; background: ${badgeBg}; color: ${badgeFg}; font-weight: 600; text-transform: uppercase;` }));
				this._appendHighlightedText(badge, displayedBadgeText, searchMatch && isTicketEntity ? findMatchRange(displayedBadgeText, search!.result.query) : undefined, true);
				badge.title = isTicketEntity
					? `Ticket ID: ${childTicketId} · Type: ${badgeText}`
					: runFolderText ? `Run folder: ${runFolderText}` : `Entity Type: ${badgeText}`;
			}

			if (isRemoved && !statusCategory) {
				const removedBadge = append(childRight, $('span', {
					style: 'font-size: 8px; padding: 1px 5px; border-radius: 3px; background: rgba(148, 163, 184, 0.16); color: #94a3b8; border: 1px solid rgba(148, 163, 184, 0.3); font-weight: 600; text-transform: uppercase;'
				}, 'REMOVED'));
				removedBadge.title = 'Status: Removed';
			}

			if (isDirectory) {
				const createSubBtn = append(childRight, $('span' + ThemeIcon.asCSSSelector(Codicon.plus)));
				createSubBtn.style.opacity = '0.75';
				createSubBtn.style.fontSize = '11.5px';
				createSubBtn.style.marginLeft = '4px';
				createSubBtn.title = `New Entity Folder in '${child.name}'...`;
				createSubBtn.onclick = (e) => {
					e.stopPropagation();
					this.showCreateResourceModal(child.uri, child.name);
				};
			}

			// Single Click / Cmd+Click (multi-select) / Shift+Click (range-select)
			childRow.onclick = async (e: MouseEvent) => {
				this.containerEl?.focus();

				if (e.shiftKey) {
					e.preventDefault();
					e.stopPropagation();
					const anchorId = this.lastSelectedAnchorId || this.selectedItemId;
					const anchorIdx = anchorId ? this.renderedOrder.findIndex(r => r.canonicalId === anchorId) : -1;
					const targetIdx = this.renderedOrder.findIndex(r => r.canonicalId === canonicalChildId);

					if (anchorIdx !== -1 && targetIdx !== -1) {
						if (!e.metaKey && !e.ctrlKey) {
							this.selectedItemIds.clear();
						}
						const start = Math.min(anchorIdx, targetIdx);
						const end = Math.max(anchorIdx, targetIdx);
						for (let i = start; i <= end; i++) {
							this.selectedItemIds.add(this.renderedOrder[i].canonicalId);
						}
					} else {
						this.selectedItemIds.add(canonicalChildId);
						this.lastSelectedAnchorId = canonicalChildId;
					}
					this.selectedWorkspaceId = parentWsId;
					this.selectedItemId = canonicalChildId;
					this.updateSelectionVisuals();
					return;
				}

				if (e.metaKey || e.ctrlKey) {
					e.preventDefault();
					e.stopPropagation();
					if (this.selectedItemIds.size === 0 && this.selectedItemId && this.selectedItemId !== canonicalChildId) {
						this.selectedItemIds.add(this.selectedItemId);
					}
					if (this.selectedItemIds.has(canonicalChildId)) {
						this.selectedItemIds.delete(canonicalChildId);
					} else {
						this.selectedItemIds.add(canonicalChildId);
					}
					this.lastSelectedAnchorId = canonicalChildId;
					this.selectedWorkspaceId = parentWsId;
					this.selectedItemId = canonicalChildId;
					this.updateSelectionVisuals();
					return;
				}

				this.selectedWorkspaceId = parentWsId;
				this.selectedItemId = canonicalChildId;
				this.lastSelectedAnchorId = canonicalChildId;
				this.selectedItemIds.clear();
				this.selectedItemIds.add(canonicalChildId);
				this.updateSelectionVisuals();

				if (child.type === 'workflow') {
					await this.editorService.openEditor(new WorkflowEditorInput(child.uri, child.name), { pinned: true });
				} else if (isSubWorkflowTicketType(child.type)) {
					// A Sub-Workflow ticket is an independent workflow: open its own canvas
					await openSubWorkflowTicketCanvas(this.editorService, child.uri, child.name);
				} else if (child.type === 'folder' || child.type === 'workspace' || child.type === 'project' || child.type === 'job') {
					this._toggleNodeExpanded(canonicalChildId);
					this.renderContent();
					// Also check if directory contains a primary md file like .agents folder or legacy files
					const configDir = URI.joinPath(child.uri, '.agents');
					const legacyConfigExists = await this.fileService.exists(URI.joinPath(child.uri, 'instruction.md')) || await this.fileService.exists(URI.joinPath(child.uri, 'README.md'));
					if (await this.fileService.exists(configDir) || legacyConfigExists) {
						await this.editorService.openEditor(new EntityDetailEditorInput(child.uri, child.name), { pinned: true });
					}
				} else if (child.type !== 'file' && child.type !== 'folder') {
					// Ticket entity (custom modules like xxx, task, case, issue, agent, note, etc.)
					await this.editorService.openEditor(new EntityDetailEditorInput(child.uri, child.name), { pinned: true });
				} else if (child.uri.path.toLowerCase().endsWith('.md')) {
					const fileName = child.uri.path.split('/').pop() || '';
					const parentUri = dirname(child.uri);
					const isAgentMd = parentUri.path.endsWith('.agents') || ['instruction.md', 'readme.md', 'work_log.md', 'worklog.md', 'ticket.md', 'tickets.md', 'workspace.md'].includes(fileName.toLowerCase());
					if (isAgentMd) {
						let entityUri = parentUri;
						if (parentUri.path.endsWith('.agents')) {
							entityUri = dirname(parentUri);
						}
						const entityName = entityUri.path.split('/').filter(Boolean).pop() || 'Entity';
						let isWorkflow = fileName.toLowerCase() === 'workflow.md' || entityUri.path.toLowerCase().includes('workflow');
						if (fileName.toLowerCase() === 'ticket.md') {
							const detectedType = await this.workspacesExplorerService.detectCustomEntityTypeFromDisk(entityUri);
							isWorkflow = detectedType === 'workflow';
						}
						if (isWorkflow) {
							await this.editorService.openEditor(new WorkflowEditorInput(entityUri, entityName), { pinned: true });
						} else {
							await this.editorService.openEditor(new EntityDetailEditorInput(entityUri, entityName), { pinned: true });
						}
					} else {
						await this.commandService.executeCommand('markdown.showPreview', child.uri);
					}
				} else {
					await this.openerService.open(child.uri);
				}
			};

			await renderBelow();
		}

		appendHiddenLine();

		if (page.hasMore && !search) {
			const remainingCount = Math.max(1, page.totalCount - page.items.length);
			const nextStep = Math.min(MainWorkspaceViewPane.LOAD_MORE_BATCH_SIZE, remainingCount);
			const loadMoreRow = append(parentContainer, $('.load-more-children-row'));
			loadMoreRow.setAttribute('data-sync-key', `load-more:${parentCanonicalKey}`);
			loadMoreRow.setAttribute('data-visual-sig', `load-more:${page.items.length}:${page.totalCount}:${depth}`);
			loadMoreRow.style.display = 'flex';
			loadMoreRow.style.alignItems = 'center';
			loadMoreRow.style.justifyContent = 'space-between';
			loadMoreRow.style.gap = '6px';
			loadMoreRow.style.padding = `5px 8px 5px ${depth * 12 + 16}px`;
			loadMoreRow.style.marginTop = '2px';
			loadMoreRow.style.borderRadius = '4px';
			loadMoreRow.style.background = 'rgba(56, 189, 248, 0.06)';
			loadMoreRow.style.border = '1px dashed rgba(56, 189, 248, 0.22)';
			loadMoreRow.style.fontSize = '10.5px';
			loadMoreRow.style.color = 'rgba(226, 232, 240, 0.8)';

			const infoSpan = append(loadMoreRow, $('span', {
				style: 'white-space: nowrap; overflow: hidden; text-overflow: ellipsis;'
			}, `Showing ${page.items.length} of ${page.totalCount}`));

			const actionsWrap = append(loadMoreRow, $('div', {
				style: 'display: flex; align-items: center; gap: 6px; flex-shrink: 0;'
			}));

			const loadNextBatch = () => {
				const currentLim = this.nodeVisibleLimitMap.get(parentCanonicalKey) || MainWorkspaceViewPane.INITIAL_CHILDREN_BATCH_SIZE;
				this.nodeVisibleLimitMap.set(parentCanonicalKey, currentLim + MainWorkspaceViewPane.LOAD_MORE_BATCH_SIZE);
				this.renderContent();
			};

			const loadMoreBtn = append(actionsWrap, $('button', {
				style: 'padding: 2px 7px; font-size: 10px; border-radius: 3px; cursor: pointer; background: rgba(56, 189, 248, 0.16); border: 1px solid rgba(56, 189, 248, 0.38); color: #38bdf8; font-weight: 600;'
			}, `Load More (+${nextStep})`));
			loadMoreBtn.title = `Load next ${nextStep} child items`;
			loadMoreBtn.onclick = (e) => {
				e.stopPropagation();
				loadMoreBtn.disabled = true;
				loadMoreBtn.textContent = 'Loading...';
				loadNextBatch();
			};

			if (remainingCount > MainWorkspaceViewPane.LOAD_MORE_BATCH_SIZE) {
				const loadAllBtn = append(actionsWrap, $('button', {
					style: 'padding: 2px 6px; font-size: 10px; border-radius: 3px; cursor: pointer; background: rgba(255, 255, 255, 0.06); border: 1px solid rgba(255, 255, 255, 0.16); color: rgba(226, 232, 240, 0.85); font-weight: 500;'
				}, 'Show All'));
				loadAllBtn.title = `Load all ${page.totalCount} child items`;
				loadAllBtn.onclick = (e) => {
					e.stopPropagation();
					loadAllBtn.disabled = true;
					loadAllBtn.textContent = 'Loading...';
					this.nodeVisibleLimitMap.set(parentCanonicalKey, page.totalCount + 1000);
					this.renderContent();
				};
			}

			void infoSpan;
		}
	}

	/**
	 * CI-324: Add, Commit, Push and (on the workspace) Pull; nothing when the item belongs to no Git repository. A ticket
	 * whose own folder is a repository belongs to that one. CI-326: `setUpName` (a folder): Set Up Git, when it has none.
	 */
	private async gitMenuActions(item: URI, workspace: URI, name: string, whole: boolean, setUpName: string | undefined): Promise<IAction[]> {
		const service = this.instantiationService.invokeFunction(accessor => accessor.get(IWorkspaceGitService));
		const repository = await service.findRepository(item, workspace).catch(() => undefined);
		const open = (title: string, icon: ThemeIcon, working: string, prepare: (token: CancellationToken) => Promise<IGitDialogQuestion | string>) => openGitDialog(this.containerEl!, {
			title, icon, working, prepare,
			done: text => this.notificationService.info(text),
			copy: text => this.clipboardService.writeText(text)
		});
		const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;
		const commits = (count: number) => `${count} ${count === 1 ? 'commit' : 'commits'}`;
		const setUp = setUpName === undefined || repository && isEqual(repository, item) || /\/\.agents(\/|$)/.test(item.path) ? [] : [this.gitSetUpAction(item, workspace, name, repositoryName(setUpName), open)];
		if (!repository) {
			return setUp;
		}
		const notIncluded = ({ otherRepositories, withoutCommit }: { readonly otherRepositories: readonly string[]; readonly withoutCommit: readonly string[] }) =>
			(otherRepositories.length ? `\nNot included, because they are Git repositories of their own: ${otherRepositories.join(', ')}.` : '')
			+ (withoutCommit.length ? `\nNot changed, because the Git repository there has no commit yet: ${withoutCommit.join(', ')}. Use Commit on it first.` : '');
		// CI-325: done at once; only a failure opens the dialog, with git's own text
		const addNow = async (runLogs?: GitRunLogsAnswer, token?: CancellationToken) => {
			const made = await service.add(repository, item, runLogs, token);
			const own = await service.getName(repository);
			return (made.files > 0 ? `Added ${files(made.files)}${own ? ` to ${own}` : ''}. Use Commit to save ${made.files === 1 ? 'it' : 'them'}.`
				: made.before > 0 ? `Nothing new to add: ${files(made.before)} ${made.before === 1 ? 'is' : 'are'} added already. Use Commit to save ${made.before === 1 ? 'it' : 'them'}.`
					: made.ignored ? 'Git leaves this out (.gitignore), so it cannot be added.' : 'No changes to add: everything here is committed already.') + notIncluded(made);
		};
		const add = new Action('git_add', 'Add', ThemeIcon.asClassName(Codicon.add), true, async () => {
			const working = this.notificationService.status(`Adding ${name}...`);
			try {
				const question = await service.getRunLogsQuestion(repository, item, 'add');
				if (question) {
					open(`Add ${name}`, Codicon.add, 'Reading the changes...', async () => this.askRunLogs(question, 'Adding...', addNow));
					return;
				}
				this.notificationService.info(await addNow());
			} catch (err) {
				open(`Add ${name}`, Codicon.add, 'Adding...', async () => { throw err; });
			} finally {
				working.close();
			}
		});
		add.tooltip = whole ? 'Choose all changes of this workspace for the next commit' : 'Choose the changes of this item for the next commit';
		const commit = new Action('git_commit', 'Commit...', ThemeIcon.asClassName(Codicon.gitCommit), true, async () => open(`Commit ${name}`, Codicon.gitCommit, 'Reading the changes...', async () => {
			const question = await service.getRunLogsQuestion(repository, item, 'commit');
			return question ? this.askRunLogs(question, 'Reading the changes...', askCommit) : askCommit();
		}));
		const label = (f: IGitChange) => f.repository ? `${f.path} (Git repository, commit ${f.repository.commit})` : f.path;
		/** Of a folder with its own repository only the commit is recorded: what that leaves out has to be said. */
		const subRepositories = (all: readonly IGitChange[]) => all.map(({ path, repository: sub }) => !sub ? '' : `\n${path} has its own Git repository: only its last commit (${sub.commit}) is recorded here, not its files.`
			+ (sub.filesTakenOff ? ` ${files(sub.filesTakenOff)} of it ${sub.filesTakenOff === 1 ? 'is' : 'are'} taken off the list here, and ${sub.filesTakenOff === 1 ? 'stays' : 'stay'} on the disk; earlier commits still have ${sub.filesTakenOff === 1 ? 'it' : 'them'}.` : '')
			+ (sub.uncommitted ? `\nATTENTION: ${files(sub.uncommitted)} in it ${sub.uncommitted === 1 ? 'is' : 'are'} not committed there yet. Use Commit on ${path} first to include ${sub.uncommitted === 1 ? 'it' : 'them'}.` : '')
			+ (!sub.address ? ' It has no address, so others who pull this repository do not get its files.' : sub.unpushed ? ` ${commits(sub.unpushed)} in it ${sub.unpushed === 1 ? 'is' : 'are'} not on its server yet: use Push on it too, or others cannot get ${sub.unpushed === 1 ? 'it' : 'them'}.` : '')).join('');
		const askCommit = async (runLogs?: GitRunLogsAnswer): Promise<IGitDialogQuestion> => {
			const changes = await service.getChanges(repository, item, runLogs);
			const own = await service.getName(repository);
			const others = notIncluded(changes)
				+ subRepositories(changes.files)
				+ (changes.files.some(f => f.path === '.gitmodules') ? '\n.gitmodules has the addresses of the Git repositories in this one: with them others can get their files too.' : '')
				+ (changes.logsTakenOff !== undefined ? `\nThe run logs of AI Agent cards are left out from now on: .gitignore is committed too.` : '')
				+ (changes.logsTakenOff ? ` ${files(changes.logsTakenOff)} with run logs ${changes.logsTakenOff === 1 ? 'is' : 'are'} taken off the list of the repository; ${changes.logsTakenOff === 1 ? 'it stays' : 'they stay'} on this computer, and the earlier commits still contain ${changes.logsTakenOff === 1 ? 'it' : 'them'}.` : '');
			if (changes.files.length === 0) {
				return { text: (changes.ignored ? 'Git leaves this out (.gitignore), so it cannot be committed.' : 'No changes: everything here is committed already.') + others };
			}
			const added = changes.files.filter(f => f.added), later = added.filter(f => f.changedAfterAdd).length, left = changes.files.length - added.length;
			const place = `${changes.branch ? `on the branch '${changes.branch}'` : 'on no branch'}${own ? ` of ${own}` : ''}`, explain = 'Commit saves them in the repository on this computer; Push sends them to the server.';
			const kinds = { new: 'New', changed: 'Changed', deleted: 'Deleted' };
			const question = {
				message: `Update ${name}`,
				button: 'Commit',
				run: async (message: string, token: CancellationToken) => {
					const made = await service.commit(repository, item, message, runLogs, token);
					return `Committed ${files(made.files)} (${made.id}). Not on the server yet: use Push.`;
				}
			};
			if (added.length > 0) {
				return {
					...question,
					text: `Only the ${files(added.length)} you added ${added.length === 1 ? 'is' : 'are'} committed, ${place}. ${explain}`
						+ (left ? `\nNot added, so not committed: ${files(left)} with changes. Use Add first to include ${left === 1 ? 'it' : 'them'}.` : '')
						+ (later ? `\nChanged again after Add: ${files(later)}. The later changes are not committed; use Add again to include them.` : '') + others,
					list: { title: 'Added files:', lines: added.map(f => ({ kind: kinds[f.added ?? f.kind], label: `${label(f)}${f.changedAfterAdd ? ' (changed after Add)' : ''}` })) }
				};
			}
			return {
				...question,
				text: `Only ${whole ? 'the files of this workspace' : `the files of ${name}`} are committed: ${files(changes.files.length)}, ${place}. ${explain}${others}`,
				list: { title: 'Files:', lines: changes.files.map(f => ({ kind: kinds[f.kind], label: label(f) })) }
			};
		};
		commit.tooltip = whole ? 'Commit all changes of this workspace' : 'Commit the changes of this item only';
		const push = new Action('git_push', 'Push...', ThemeIcon.asClassName(Codicon.repoPush), true, async () => open('Push', Codicon.repoPush, 'Reading the commits...', async () => {
			const [unpushed, own] = await Promise.all([service.getUnpushed(repository), service.getName(repository)]);
			const left = unpushed.uncommitted ? `\nThere are changes that are not committed; they are not pushed.` : '';
			const list = { title: `${commits(unpushed.count)}:`, lines: unpushed.subjects.map(label => ({ label })) };
			if (!unpushed.remote) {
				let section: GitRemoteSection | undefined;
				return {
					text: `${own ?? 'This repository'} has no remote address yet. Make an empty repository on the server${own ? `, for example with the name ${own}` : ''}, and fill in its address. Push tests the address, saves it, and then pushes the branch '${unpushed.branch}' with all its commits. The address is not saved when the test or the push does not work.${left}`,
					form: parent => section = appendEmptyRepositorySection(parent, this.localGit(), text => this.clipboardService.writeText(text), { fixed: true, remoteLabel: 'Git Remote URL of an empty repository:' }),
					list,
					button: 'Push',
					run: async (_message, token) => {
						const url = section?.url ?? '';
						await service.connectAndPush(repository, url, token);
						return `Pushed ${commits(unpushed.count)} of the branch '${unpushed.branch}' to ${publicGitUrl(url)}. The address is saved.`;
					}
				};
			}
			if (unpushed.count === 0 && !unpushed.newBranch) {
				return { text: `Nothing to push: the server has all commits of the branch '${unpushed.branch}'.${left}` };
			}
			return {
				text: `${own ? `${own}: push` : 'Push'} the branch '${unpushed.branch}' to ${unpushed.address ?? unpushed.remote}. All its commits that are not on the server yet are pushed, not only those of one ticket: Git cannot push a single folder.${unpushed.newBranch ? '\nThe server does not have this branch yet; it will be made there.' : ''}${left}`,
				list,
				button: 'Push',
				run: async (_message, token) => {
					await service.push(repository, token);
					return `Pushed ${commits(unpushed.count)} of the branch '${unpushed.branch}' to ${unpushed.address ?? unpushed.remote}.`;
				}
			};
		}));
		push.tooltip = 'Push all commits of the current branch (Git cannot push a single folder)';
		if (!whole) {
			return [add, commit, push, ...setUp];
		}
		const refresh = () => {
			this.workspacesExplorerService.refreshCaches(workspace);
			this.renderContent();
		};
		const pulled = (count: number) => count > 0 ? `Pulled ${commits(count)}.` : 'Nothing to pull: this workspace has everything the server has.';
		/** CI-329: gets the repositories inside too, in the same dialog. */
		const withInner = (text: string, main: (log: IGitLog, token: CancellationToken) => Promise<string>): IGitDialogQuestion => ({
			text,
			view: parent => {
				const tree = new RepositoryTree(this.fileService, this.localGit(), { name: basename(repository), folder: repository, fetch: main, check: () => service.checkNothingRuns(workspace) });
				const view = new RepositoryTreeView(parent, tree, content => this.clipboardService.writeText(content));
				void view.run();
				return toDisposable(() => {
					view.dispose();
					// (one that is being stopped can still change files until then)
					void view.ended.then(() => { tree.dispose(); refresh(); });
				});
			}
		});
		const pullOnly = async (token: CancellationToken): Promise<IGitDialogQuestion | string> => {
			const count = await service.pull(repository, workspace, token);
			if (count > 0) {
				refresh();
			}
			return pulled(count);
		};
		const hasInner = () => hasInnerRepositories(this.localGit(), repository);
		const pull = new Action('git_pull', 'Pull', ThemeIcon.asClassName(Codicon.repoPull), true, async () => open('Pull', Codicon.repoPull, 'Pulling from the server...', async token => {
			if (!await hasInner()) {
				const text = await pullOnly(token);
				// (the first ones can come with this very pull)
				return await hasInner() ? {
					text: `${text} There are Git repositories inside this workspace now, and their files are not here yet.`,
					button: 'Get Them',
					run: async () => withInner('The repositories inside, level by level:', async () => 'It was pulled before.')
				} : text;
			}
			let inner: HTMLInputElement | undefined;
			return {
				text: 'Pull takes the new commits of the server into this workspace.',
				form: parent => inner = appendCheckBox(parent, INNER_REPOSITORIES_TITLE, 'Also those inside them, level by level. Each one goes to the commit that the repository above it records. One with changes of yours is left as it is.', false).input,
				button: 'Pull',
				run: async (_message, inside) => inner?.checked ? withInner('This workspace first, then the repositories inside, level by level:', async (log, t) => pulled(await service.pull(repository, workspace, t, log))) : pullOnly(inside)
			};
		}));
		pull.tooltip = 'Take the new commits of the server';
		return [add, commit, push, pull];
	}

	/** CI-326: asked once in every repository. */
	private askRunLogs(question: IGitRunLogsQuestion, working: string, next: (answer: GitRunLogsAnswer, token: CancellationToken) => Promise<IGitDialogQuestion | string>): IGitDialogQuestion {
		const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;
		return {
			text: `Do the run logs of AI Agent cards belong in this Git repository? There ${question.files.length === 1 ? 'is' : 'are'} ${files(question.files.length)} here, ${ByteSize.formatSize(question.files.reduce((sum, f) => sum + f.size, 0))}. They can contain text of files the AI has read and the output of commands.`
				+ `\n\nInclude: they are committed like all other files, and Push sends them to the server.\nLeave Out: they stay on this computer only. A line is added to .gitignore, which goes with the same commit.`
				+ (question.committed ? `\n\n${files(question.committed)} with run logs ${question.committed === 1 ? 'was' : 'were'} committed earlier in this repository. Leave Out takes ${question.committed === 1 ? 'it' : 'them'} off the list of the repository. The files stay on this computer; other copies of the repository lose them with their next pull. The earlier commits still contain them.` : '')
				+ `\n\nYou are asked only once for this repository.`,
			list: { title: 'Run logs:', lines: question.files.map(f => ({ label: `${f.path} (${ByteSize.formatSize(f.size)})` })) },
			answers: [{ button: 'Include', working, next: token => next('include', token) }, { button: 'Leave Out', working, next: token => next('leaveOut', token) }]
		};
	}

	/** CI-326: a repository for this folder. It is only made after the user has seen what changes and has pressed the button. */
	private gitSetUpAction(folder: URI, workspace: URI, name: string, suggestedName: string, open: (title: string, icon: ThemeIcon, working: string, prepare: (token: CancellationToken) => Promise<IGitDialogQuestion | string>) => void): IAction {
		const service = this.instantiationService.invokeFunction(accessor => accessor.get(IWorkspaceGitService));
		const action = new Action('git_set_up', 'Set Up Git...', ThemeIcon.asClassName(Codicon.sourceControl), true, async () => open(`Set Up Git: ${name}`, Codicon.sourceControl, 'Reading the folder...', async () => {
			const facts = await service.getSetUpFacts(folder, workspace);
			const { upper } = facts, files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;
			const form = new GitSetUpForm(facts, suggestedName, this.localGit(), text => this.clipboardService.writeText(text));
			const run = async (options: IGitSetUpOptions, token: CancellationToken) => {
				const made = await service.setUp(folder, workspace, options, token);
				const text = `Git is set up for ${name}: ${options.name}. ${made.committed ? `${files(made.committed)} ${made.committed === 1 ? 'is' : 'are'} committed${made.pushedTo ? ` and pushed to ${made.pushedTo}` : ''}.` : 'Use Commit to save the files in it.'}`;
				if (made.notPushed) {
					open('Set Up Git', Codicon.sourceControl, '', async () => { throw new GitReportError({ kind: 'failed', text: `${text} The push did not work: ${made.notPushed?.text}`, raw: made.notPushed?.raw }); });
				}
				return text;
			};
			return {
				text: !upper ? `A Git repository is made in ${folder.fsPath}. It manages this folder and everything in it.`
					: `Now ${name} belongs to the Git repository ${upper.name ? `${upper.name} (${upper.root.fsPath})` : upper.root.fsPath}. It gets a repository of its own:\nAdd, Commit and Push on ${name} and on everything in it use the new repository.\n`
					+ (upper.inWorkspace ? `The upper repository then only records which commit the new one is on.${upper.listed ? ` With its next commit it takes ${files(upper.listed)} off its list. The files stay on the disk, and its earlier commits still have them.` : ''}\nWithout an address, others who pull the upper repository do not get the files of the new one.`
						: 'The upper repository is outside this workspace. AnyAgent does not change it.'),
				form: parent => form.render(parent),
				button: 'Set Up Git',
				run: async (_message, token) => {
					const options = form.options;
					return options.firstCommit && facts.runLogs ? this.askRunLogs(facts.runLogs, 'Setting up...', (runLogs, inner) => run({ ...options, runLogs }, inner)) : run(options, token);
				}
			};
		}));
		action.tooltip = 'Make a Git repository for this folder and everything in it';
		return action;
	}

	/** CI-326: the `.gitignore` of a new workspace. The workspace is there already, whatever happens here. */
	private async addIgnoreFile(repository: URI): Promise<void> {
		const service = this.instantiationService.invokeFunction(accessor => accessor.get(IWorkspaceGitService));
		const problem = (text: string, report?: IGitReport) => openGitDialog(this.containerEl!, {
			title: '.gitignore', icon: Codicon.gitCommit, working: '',
			prepare: async () => { throw new GitReportError({ kind: report?.kind ?? 'failed', text: report ? `${text} ${report.text}` : text, raw: report?.raw }); },
			done: () => { }, copy: text => this.clipboardService.writeText(text)
		});
		const working = this.notificationService.status('Adding .gitignore to the repository...');
		try {
			const { pushedTo, notPushed } = await service.addIgnoreFile(repository);
			if (notPushed) {
				problem('The workspace was created, and .gitignore was committed.', notPushed);
			} else {
				this.notificationService.info(pushedTo ? `.gitignore was committed and pushed to ${pushedTo}.` : '.gitignore was committed.');
			}
		} catch (err) {
			problem('The workspace was created, but .gitignore was not committed.', err instanceof GitReportError ? err.report : { kind: 'failed', text: '', raw: String((err as Error | undefined)?.message ?? err) });
		} finally {
			working.close();
		}
	}

	private localGit(): ILocalGitService {
		return this.instantiationService.invokeFunction(accessor => accessor.get(ILocalGitService));
	}

	/** UI-267: "Test & Verify Git" without an address: the repository the folder is in. */
	private async describeLocalGit(folder: URI): Promise<IGitReport> {
		const local = await readRepository(this.localGit(), folder);
		const root = local.kind === 'inside' ? local.root : folder;
		const facts = local.kind === 'inside' ? await readRepository(this.localGit(), root) : local;
		return {
			kind: 'info', text: facts.kind === 'root'
				? `No address is filled in. The folder is in the Git repository ${root.fsPath} (${facts.branch ? `branch '${facts.branch}'` : 'no branch'}, ${facts.remote ? `remote ${facts.remote}` : 'no remote address'}).`
				: 'No address is filled in, and the folder is not in a Git repository. The ticket will be created without Git.'
		};
	}

	/**
	 * Dedicated Modal for Creating a New Workspace
	 */
	private showCreateWorkspaceModal(): void {
		if (!this.containerEl) {
			return;
		}

		this.createWorkspaceModalOverlay?.remove();

		const overlay = append(this.containerEl, $('.create-workspace-modal-overlay'));
		this.createWorkspaceModalOverlay = overlay;
		// UI-29: buttons, inputs and text boxes use the workbench font (form controls do not inherit it by default)
		ensureCreateWorkspaceDialogFontRule();
		ensureCreateResourceDialogThemeRule();
		overlay.style.fontFamily = 'var(--vscode-font-family)';
		overlay.style.position = 'fixed';
		overlay.style.top = '0';
		overlay.style.left = '0';
		overlay.style.width = '100vw';
		overlay.style.height = '100vh';
		overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.65)';
		overlay.style.backdropFilter = 'blur(6px)';
		overlay.style.display = 'flex';
		overlay.style.alignItems = 'center';
		overlay.style.justifyContent = 'center';
		overlay.style.zIndex = '10000';
		overlay.style.padding = '20px';

		// Closing the dialog stops a download that is still running (what it has made is removed). A finished one stays.
		const closeDialog = () => {
			gitStep.stop();
			overlay.remove();
			if (gitStep.cloned) {
				this.notificationService.info(`No workspace was created. The downloaded repository is in ${gitStep.cloned.fsPath}.`);
			}
		};

		const modal = append(overlay, $('.create-resource-modal'));
		modal.style.width = '100%';
		modal.style.maxWidth = '680px';
		modal.style.maxHeight = '86vh';
		modal.style.backgroundColor = 'var(--vscode-editorWidget-background, #1e1e1e)';
		modal.style.border = '1px solid color-mix(in srgb, var(--vscode-foreground) 18%, transparent)';
		modal.style.borderRadius = '12px';
		modal.style.padding = '24px 28px';
		modal.style.boxShadow = '0 20px 50px rgba(0,0,0,0.75)';
		modal.style.display = 'flex';
		modal.style.flexDirection = 'column';
		modal.style.overflow = 'hidden';
		modal.style.gap = '14px';

		// Modal Header (Fixed at top)
		const modalHeader = append(modal, $('.modal-header'));
		modalHeader.style.display = 'flex';
		modalHeader.style.alignItems = 'center';
		modalHeader.style.justifyContent = 'space-between';
		modalHeader.style.flexShrink = '0';
		modalHeader.style.paddingBottom = '4px';

		const modalTitle = append(modalHeader, $('div', { style: 'font-weight: 600; font-size: 14.5px; color: var(--vscode-textLink-foreground); display: flex; align-items: center; gap: 8px;' }));
		append(modalTitle, $('span' + ThemeIcon.asCSSSelector(Codicon.rootFolder)));
		append(modalTitle, $('span', {}, 'Create New Workspace'));
		const stepLabel = append(modalTitle, $('span', { style: 'font-weight: 400; font-size: 11.5px; color: var(--vscode-descriptionForeground);' }));

		const closeIcon = append(modalHeader, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
		closeIcon.style.cursor = 'pointer';
		closeIcon.style.fontSize = '14px';
		closeIcon.style.opacity = '0.7';
		closeIcon.onclick = () => closeDialog();

		// Scrollable Body Containers: step 1 (Git) and step 2 (the workspace)
		const gitBody = append(modal, $('.modal-body', { style: 'flex: 1; min-height: 0; overflow-y: auto; padding-right: 8px;' }));
		const modalBody = append(modal, $('.modal-body'));
		modalBody.style.flex = '1';
		modalBody.style.minHeight = '0';
		modalBody.style.overflowY = 'auto';
		modalBody.style.display = 'none';
		modalBody.style.flexDirection = 'column';
		modalBody.style.gap = '16px';
		modalBody.style.paddingRight = '8px';

		// Row 1: Workspace Name & Workspace Title (2 Columns)
		const row1 = append(modalBody, $('.form-row'));
		row1.style.display = 'grid';
		row1.style.gridTemplateColumns = '1fr 1fr';
		row1.style.gap = '14px';

		const nameBox = append(row1, $('.form-group'));
		append(nameBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Workspace Name:'));
		const nameInput = append(nameBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;
		nameInput.placeholder = 'e.g., my_workspace';

		const titleBox = append(row1, $('.form-group'));
		append(titleBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Workspace Title:'));
		const titleInput = append(titleBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;
		titleInput.placeholder = 'e.g., My AI Workspace';

		// Row 2: Code Prefix & Workspace ID Preview (2 Columns)
		const row2 = append(modalBody, $('.form-row'));
		row2.style.display = 'grid';
		row2.style.gridTemplateColumns = '1fr 1fr';
		row2.style.gap = '14px';

		const codeBox = append(row2, $('.form-group'));
		append(codeBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Workspace Code Prefix:'));
		const codeInput = append(codeBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; text-transform: uppercase;'
		})) as HTMLInputElement;
		codeInput.placeholder = 'e.g., ABCD / FINO3';

		const wsIdBox = append(row2, $('.form-group'));
		append(wsIdBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Workspace ID (Ancestor Origin):'));
		const wsIdInput = append(wsIdBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); background: color-mix(in srgb, var(--vscode-foreground) 3%, transparent); color: var(--vscode-textLink-foreground); box-sizing: border-box; font-family: inherit; font-weight: 600;'
		})) as HTMLInputElement;
		wsIdInput.readOnly = true;
		wsIdInput.placeholder = 'e.g., ABCD-0000';

		const updateWsId = () => {
			const rawCode = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
			wsIdInput.value = rawCode ? `${rawCode}-0000` : '';
		};

		const nameChanged = () => {
			const cleanName = nameInput.value.toUpperCase().replace(/[^A-Z0-9]/g, '');
			if (cleanName.length >= 3 && !codeInput.dataset.userEdited) {
				codeInput.value = cleanName.slice(0, 5);
			}
			updateWsId();
		};
		nameInput.oninput = () => {
			nameInput.dataset.userEdited = 'true';
			nameChanged();
		};

		codeInput.oninput = () => {
			codeInput.dataset.userEdited = 'true';
			updateWsId();
		};

		// Location Path Picker (Full width)
		const pathBox = append(modalBody, $('.form-group'));
		append(pathBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Target Location Path:'));

		const pathRow = append(pathBox, $('.path-input-row'));
		pathRow.style.display = 'flex';
		pathRow.style.gap = '8px';

		let selectedPathUri: URI | undefined;

		const pathInput = append(pathRow, $('input.monaco-inputbox', {
			style: 'flex: 1; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;
		pathInput.placeholder = 'Select or enter folder path...';

		const browseBtn = append(pathRow, $('button.monaco-button', {
			style: 'padding: 7px 14px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground); white-space: nowrap;'
		}));
		browseBtn.innerText = 'Browse...';
		browseBtn.onclick = async () => {
			const res = await this.fileDialogService.showOpenDialog({
				canSelectFolders: true,
				canSelectFiles: false,
				canSelectMany: false,
				title: 'Select Location Path (Workspace folder will be created inside this path)'
			});
			if (res && res.length > 0) {
				selectedPathUri = res[0];
				pathInput.value = res[0].fsPath;

				if (!nameInput.value.trim()) {
					const defaultName = res[0].path.split('/').filter(Boolean).pop() || 'my_workspace';
					nameInput.value = defaultName;
					const cleanName = defaultName.toUpperCase().replace(/[^A-Z0-9]/g, '');
					if (cleanName.length >= 3 && !codeInput.dataset.userEdited) {
						codeInput.value = cleanName.slice(0, 5);
					}
					updateWsId();
				}
			}
		};

		// CI-324: with Git, the folder of the repository is the workspace: shown, not asked again
		const folderBox = append(modalBody, $('.form-group.workspace-folder-box', { style: 'display: none;' }));
		append(folderBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Workspace Folder (the Git repository):'));
		const folderText = append(folderBox, $('div', { style: 'font-size: 11.5px; overflow-wrap: anywhere; user-select: text;' }));

		// Description Input (Full width, multi-line textarea)
		const descBox = append(modalBody, $('.form-group'));
		append(descBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Description:'));
		const descInput = append(descBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: inherit;'
		})) as HTMLTextAreaElement;
		descInput.placeholder = 'Brief purpose or detailed description of this workspace...';
		attachVoiceInput(descInput); // CI-224

		// Ticket Labels (UI-13): the labels tickets of this workspace can carry
		const labelsCard = append(modalBody, $('.form-group', {
			style: 'background: color-mix(in srgb, var(--vscode-foreground) 2%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent); border-radius: 6px; padding: 8px 12px; display: flex; flex-direction: column; gap: 8px;'
		}));
		append(labelsCard, $('label', { style: 'font-size: 11.5px; opacity: 0.85; font-weight: 500; color: inherit;' }, 'Ticket Labels (optional):'));
		const labelsEditor = renderLabelDefinitionsEditor(labelsCard, []);

		// Priority Selection Box (5 Levels Flat Grid with Color Dots)
		const priorityBox = append(modalBody, $('.form-group'));
		append(priorityBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 6px; font-weight: 500;' }, 'Priority Level (5 Levels):'));

		let selectedPriority = 'Medium';
		const priorities = [
			{ level: 'Very High', label: 'Very High', color: '#f43f5e' },
			{ level: 'High', label: 'High', color: '#fb923c' },
			{ level: 'Medium', label: 'Medium', color: '#38bdf8' },
			{ level: 'Low', label: 'Low', color: '#34d399' },
			{ level: 'Very Low', label: 'Very Low', color: '#2dd4bf' }
		];

		const priorityGrid = append(priorityBox, $('.priority-grid'));
		priorityGrid.style.display = 'grid';
		priorityGrid.style.gridTemplateColumns = 'repeat(5, 1fr)';
		priorityGrid.style.gap = '8px';

		const priorityButtons: HTMLElement[] = [];
		const priorityDots: HTMLElement[] = [];
		for (const p of priorities) {
			const pBtn = append(priorityGrid, $('.priority-option-btn'));
			pBtn.style.padding = '7px 8px';
			pBtn.style.borderRadius = '6px';
			pBtn.style.cursor = 'pointer';
			pBtn.style.fontSize = '11.5px';
			pBtn.style.fontWeight = '600';
			pBtn.style.display = 'flex';
			pBtn.style.alignItems = 'center';
			pBtn.style.justifyContent = 'center';
			pBtn.style.gap = '6px';
			pBtn.style.border = p.level === selectedPriority ? `1px solid ${p.color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
			pBtn.style.backgroundColor = p.level === selectedPriority ? `${p.color}25` : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
			pBtn.style.color = p.level === selectedPriority ? dialogHueText(p.color) : 'inherit';
			pBtn.style.transition = 'all 0.15s ease';

			const dot = append(pBtn, $('span.priority-dot'));
			dot.style.display = 'inline-block';
			dot.style.width = '7px';
			dot.style.height = '7px';
			dot.style.borderRadius = '50%';
			dot.style.backgroundColor = p.color;
			dot.style.boxShadow = p.level === selectedPriority ? `0 0 6px ${p.color}` : 'none';
			dot.style.flexShrink = '0';

			const txt = append(pBtn, $('span'));
			txt.innerText = p.label;

			pBtn.onclick = () => {
				selectedPriority = p.level;
				for (let i = 0; i < priorityButtons.length; i++) {
					const isSel = priorities[i].level === selectedPriority;
					const btnEl = priorityButtons[i];
					const dotEl = priorityDots[i];
					btnEl.style.border = isSel ? `1px solid ${priorities[i].color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
					btnEl.style.backgroundColor = isSel ? `${priorities[i].color}25` : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
					btnEl.style.color = isSel ? dialogHueText(priorities[i].color) : 'inherit';
					if (dotEl) {
						dotEl.style.boxShadow = isSel ? `0 0 6px ${priorities[i].color}` : 'none';
					}
				}
			};

			priorityButtons.push(pBtn);
			priorityDots.push(dot);
		}

		// Link To Multi-Select Section
		const linkBox = append(modalBody, $('.form-group', { style: 'position: relative;' }));
		append(linkBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Link To:'));

		const selectedWsLinkTickets: string[] = [];
		const wsLinkChipsContainer = append(linkBox, $('.link-chips-container', {
			style: 'display: none; flex-wrap: wrap; gap: 6px; margin-bottom: 6px;'
		}));

		const wsLinkInputWrapper = append(linkBox, $('.link-input-wrapper', {
			style: 'position: relative; display: flex; align-items: center;'
		}));

		const wsLinkSearchInput = append(wsLinkInputWrapper, $('input.monaco-inputbox', {
			placeholder: 'Select or search tickets to link...',
			style: 'width: 100%; padding: 7px 28px 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; outline: none; cursor: pointer;'
		})) as HTMLInputElement;

		const wsLinkDropdownArrow = append(wsLinkInputWrapper, $('div', {
			style: 'color: var(--vscode-descriptionForeground); position: absolute; right: 10px; font-size: 9px; pointer-events: none; user-select: none;'
		}));
		wsLinkDropdownArrow.textContent = '▼';

		const wsLinkDropdownMenu = append(linkBox, $('.link-dropdown-menu', {
			style: 'position: absolute; top: 100%; left: 0; right: 0; max-height: 200px; overflow-y: auto; background: var(--vscode-editorWidget-background, #1e1e1e); border: 1px solid var(--vscode-widget-border, color-mix(in srgb, var(--vscode-foreground) 15%, transparent)); border-radius: 6px; box-shadow: 0 8px 24px rgba(0,0,0,0.6); z-index: 100005; display: none; margin-top: 4px; box-sizing: border-box; padding: 4px 0;'
		}));

		let wsAvailableTickets: Array<{ id: string; code: string; title: string; summary: string; type: string; workspaceId: string; workspaceName: string; uri: string }> = [];

		const renderWsLinkChips = () => {
			clearNode(wsLinkChipsContainer);
			if (selectedWsLinkTickets.length === 0) {
				wsLinkChipsContainer.style.display = 'none';
				return;
			}
			wsLinkChipsContainer.style.display = 'flex';
			for (let i = 0; i < selectedWsLinkTickets.length; i++) {
				const ticketId = selectedWsLinkTickets[i];
				const ticketObj = wsAvailableTickets.find(t => t.id === ticketId || t.code === ticketId);
				const badgeInfo = getTicketTypeBadge(ticketObj?.type || 'task');
				const chip = append(wsLinkChipsContainer, $('.link-chip', {
					style: `display: inline-flex; align-items: center; gap: 6px; background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); padding: 3px 8px; border-radius: 5px; font-size: 11px;`
				}));

				if (ticketObj) {
					const typeBadge = append(chip, $('span', {
						style: `font-size: 8.5px; font-weight: 700; color: ${dialogHueText(badgeInfo.color)}; background: ${badgeInfo.bg}; padding: 1px 4px; border-radius: 3px; text-transform: uppercase;`
					}));
					typeBadge.textContent = ticketObj.type;
				}

				const titleSpan = append(chip, $('span', { style: 'font-weight: 500;' }));
				titleSpan.textContent = ticketObj ? `${ticketObj.id} (${ticketObj.title})` : ticketId;

				const removeBtn = append(chip, $('span', {
					style: 'color: var(--vscode-descriptionForeground); cursor: pointer; margin-left: 2px; font-size: 11px;'
				}));
				removeBtn.textContent = '\u2715';
				removeBtn.onmouseenter = () => { removeBtn.style.color = 'var(--vscode-foreground)'; };
				removeBtn.onmouseleave = () => { removeBtn.style.color = 'var(--vscode-descriptionForeground)'; };
				removeBtn.onclick = (e) => {
					e.stopPropagation();
					selectedWsLinkTickets.splice(i, 1);
					renderWsLinkChips();
					renderWsLinkDropdown();
				};
			}
		};

		const renderWsLinkDropdown = () => {
			clearNode(wsLinkDropdownMenu);
			const query = wsLinkSearchInput.value.toLowerCase().trim();

			const filtered = wsAvailableTickets.filter(t => {
				if (!query) { return true; }
				const haystack = `${t.id} ${t.code} ${t.title} ${t.summary} ${t.type} ${t.workspaceName}`.toLowerCase();
				return haystack.includes(query);
			});

			if (filtered.length === 0) {
				const emptyItem = append(wsLinkDropdownMenu, $('.dropdown-empty', {
					style: 'color: var(--vscode-descriptionForeground); padding: 10px 14px; font-size: 11.5px; font-style: italic;'
				}));
				emptyItem.textContent = query ? `No tickets matching "${query}". Press Enter to link as custom ID.` : 'No available tickets found in workspace.';
			} else {
				filtered.forEach(ticket => {
					const isChecked = selectedWsLinkTickets.includes(ticket.id) || selectedWsLinkTickets.includes(ticket.code);
					const badgeInfo = getTicketTypeBadge(ticket.type);

					const item = append(wsLinkDropdownMenu, $('.ticket-dropdown-item', {
						style: `display: flex; align-items: center; justify-content: space-between; padding: 7px 12px; cursor: pointer; transition: background 0.1s ease; border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 3%, transparent); background: ${isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent)' : 'transparent'};`
					}));

					item.onmouseenter = () => {
						item.style.background = isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 15%, transparent)' : 'var(--vscode-list-hoverBackground, color-mix(in srgb, var(--vscode-foreground) 6%, transparent))';
					};
					item.onmouseleave = () => {
						item.style.background = isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent)' : 'transparent';
					};

					const leftInfo = append(item, $('div', { style: 'display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;' }));

					const checkbox = append(leftInfo, $('input', {
						type: 'checkbox',
						style: 'cursor: pointer; accent-color: var(--vscode-textLink-foreground);'
					})) as HTMLInputElement;
					checkbox.checked = isChecked;

					const typeBadge = append(leftInfo, $('span', {
						style: `font-size: 8.5px; font-weight: 700; color: ${dialogHueText(badgeInfo.color)}; background: ${badgeInfo.bg}; padding: 1px 5px; border-radius: 3px; text-transform: uppercase; flex-shrink: 0;`
					}));
					typeBadge.textContent = ticket.type;

					const textCol = append(leftInfo, $('div', { style: 'display: flex; flex-direction: column; min-width: 0;' }));
					const idTitleRow = append(textCol, $('div', { style: 'display: flex; align-items: center; gap: 6px;' }));
					append(idTitleRow, $('span', { style: 'font-weight: 600; font-size: 11.5px; color: var(--vscode-textLink-foreground);' }, ticket.id));
					if (ticket.title) {
						append(idTitleRow, $('span', { style: 'font-size: 11.5px; opacity: 0.9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' }, ` - ${ticket.title}`));
					}

					append(item, $('span', {
						style: 'color: var(--vscode-descriptionForeground); font-size: 10px; margin-left: 8px; flex-shrink: 0;'
					}, ticket.workspaceName));

					const toggleItem = (e: Event) => {
						e.stopPropagation();
						const idx = selectedWsLinkTickets.indexOf(ticket.id);
						if (idx !== -1) {
							selectedWsLinkTickets.splice(idx, 1);
						} else {
							selectedWsLinkTickets.push(ticket.id);
						}
						renderWsLinkChips();
						renderWsLinkDropdown();
					};

					item.onclick = toggleItem;
				});
			}
		};

		this._loadAllAvailableTickets().then(tickets => {
			wsAvailableTickets = tickets;
			renderWsLinkChips();
			renderWsLinkDropdown();
		});

		wsLinkSearchInput.onclick = (e) => {
			e.stopPropagation();
			wsLinkDropdownMenu.style.display = 'block';
			renderWsLinkDropdown();
		};

		wsLinkSearchInput.oninput = () => {
			wsLinkDropdownMenu.style.display = 'block';
			renderWsLinkDropdown();
		};

		wsLinkSearchInput.onkeydown = (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				const val = wsLinkSearchInput.value.trim();
				if (val && !selectedWsLinkTickets.includes(val)) {
					selectedWsLinkTickets.push(val);
					wsLinkSearchInput.value = '';
					renderWsLinkChips();
					renderWsLinkDropdown();
				}
			} else if (e.key === 'Escape') {
				wsLinkDropdownMenu.style.display = 'none';
			}
		};

		const wsLinkClickListener = (e: MouseEvent) => {
			if (e.target !== wsLinkSearchInput && !wsLinkDropdownMenu.contains(e.target as Node)) {
				wsLinkDropdownMenu.style.display = 'none';
			}
		};
		mainWindow.document.addEventListener('click', wsLinkClickListener);

		// Attachments Section (Full width)
		const attachBox = append(modalBody, $('.form-group'));
		append(attachBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Attachments:'));
		const attachRow = append(attachBox, $('div', { style: 'display: flex; flex-direction: column; gap: 8px;' }));
		const attachTagsContainer = append(attachRow, $('div', { style: 'display: flex; flex-wrap: wrap; gap: 6px;' }));

		const selectedAttachments: URI[] = [];
		const renderAttachmentTags = () => {
			clearNode(attachTagsContainer);
			if (selectedAttachments.length === 0) {
				append(attachTagsContainer, $('span', { style: 'color: var(--vscode-descriptionForeground); font-size: 11px; font-style: italic;' }, 'No attachments added.'));
			} else {
				for (let i = 0; i < selectedAttachments.length; i++) {
					const attUri = selectedAttachments[i];
					const fileName = attUri.path.split('/').filter(Boolean).pop() || 'file';
					const tag = append(attachTagsContainer, $('div', {
						style: 'display: flex; align-items: center; gap: 6px; background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); padding: 4px 10px; border-radius: 6px; font-size: 11.5px;'
					}));
					append(tag, $('span', {}, fileName));
					const delBtn = append(tag, $('span', { style: 'color: var(--vscode-descriptionForeground); cursor: pointer; margin-left: 4px;' }, '\u2715'));
					delBtn.onclick = () => {
						selectedAttachments.splice(i, 1);
						renderAttachmentTags();
					};
				}
			}
		};
		renderAttachmentTags();

		const addAttachBtn = append(attachRow, $('button.monaco-button', {
			style: 'align-self: flex-start; padding: 5px 12px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground);'
		}));
		addAttachBtn.innerText = '+ Add Attachment File...';
		addAttachBtn.onclick = async () => {
			const res = await this.fileDialogService.showOpenDialog({
				canSelectFolders: false,
				canSelectFiles: true,
				canSelectMany: true,
				title: 'Select Attachment Files to link with this workspace'
			});
			if (res && res.length > 0) {
				for (const u of res) {
					if (!selectedAttachments.some(existing => existing.toString() === u.toString())) {
						selectedAttachments.push(u);
					}
				}
				renderAttachmentTags();
			}
		};

		// Ticket Type Prompt (Pre-populated)
		const typePromptBox = SHOW_PROMPTS_IN_CREATE_DIALOGS ? append(modalBody, $('.form-group')) : $('.form-group');
		append(typePromptBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Ticket Type Prompt (Workspace Rules):'));
		const typePromptInput = append(typePromptBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: inherit;'
		})) as HTMLTextAreaElement;
		typePromptInput.value = 'A workspace is the root environment container. Manage sub-entities, repository structure, and lifecycle.';

		// Ticket Prompt (Instance specific prompt)
		const ticketPromptBox = SHOW_PROMPTS_IN_CREATE_DIALOGS ? append(modalBody, $('.form-group')) : $('.form-group');
		append(ticketPromptBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Ticket Prompt (Specific Instruction / Rule):'));
		const ticketPromptInput = append(ticketPromptBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: inherit;'
		})) as HTMLTextAreaElement;
		ticketPromptInput.placeholder = 'Optional custom instruction or rules for this specific workspace...';

		// Action Buttons Row (Fixed footer pinned at bottom)
		const actionsRow = append(modal, $('.modal-actions-row'));
		actionsRow.style.display = 'flex';
		actionsRow.style.justifyContent = 'flex-end';
		actionsRow.style.alignItems = 'center';
		actionsRow.style.gap = '10px';
		actionsRow.style.paddingTop = '12px';
		actionsRow.style.borderTop = '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
		actionsRow.style.flexShrink = '0';

		const cancelBtn = append(actionsRow, $('button.monaco-button', {
			style: 'padding: 6px 16px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground);'
		}));
		cancelBtn.innerText = 'Cancel';
		cancelBtn.onclick = () => closeDialog();

		const backBtn = append(actionsRow, $('button.monaco-button', {
			style: 'display: none; padding: 6px 16px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground);'
		}));
		backBtn.innerText = 'Back';
		const nextBtn = append(actionsRow, $<HTMLButtonElement>('button.monaco-button', {
			style: 'padding: 7px 18px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-background, #007acc); color: var(--vscode-button-foreground, #ffffff); border: none; font-weight: 600;'
		}));
		const submitBtn = append(actionsRow, $('button.monaco-button', {
			style: 'padding: 7px 18px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-background, #007acc); color: var(--vscode-button-foreground, #ffffff); border: none; font-weight: 600;'
		}));
		submitBtn.innerText = 'Create Workspace';

		let gitChoice: IWorkspaceGitChoice = {};
		const gitStep = new WorkspaceGitStep(gitBody, {
			fileService: this.fileService,
			git: this.localGit(),
			isWorkspaceFolder: folder => this.workspacesExplorerService.isWorkspaceFolder(folder),
			pickFolder: async title => (await this.fileDialogService.showOpenDialog({ canSelectFolders: true, canSelectFiles: false, canSelectMany: false, title }))?.[0],
			copy: text => this.clipboardService.writeText(text),
			onDidChangeNext: text => { nextBtn.textContent = text; }
		});
		const showStep = (step: 1 | 2) => {
			stepLabel.textContent = step === 1 ? 'Step 1 of 2: Git' : 'Step 2 of 2: Workspace';
			gitBody.style.display = nextBtn.style.display = step === 1 ? '' : 'none';
			modalBody.style.display = step === 2 ? 'flex' : 'none';
			backBtn.style.display = submitBtn.style.display = step === 2 ? '' : 'none';
		};
		showStep(1);
		backBtn.onclick = () => showStep(1);
		nextBtn.onclick = async () => {
			const text = nextBtn.textContent;
			nextBtn.disabled = true;
			nextBtn.style.opacity = '0.7';
			nextBtn.textContent = text === 'Clone and Continue' ? 'Cloning...' : text;
			const choice = await gitStep.next();
			nextBtn.disabled = false;
			nextBtn.style.opacity = '1';
			if (nextBtn.textContent === 'Cloning...') {
				nextBtn.textContent = text;
			}
			if (!choice || !overlay.isConnected) {
				return;
			}
			gitChoice = choice;
			pathBox.style.display = choice.folder ? 'none' : '';
			folderBox.style.display = choice.folder ? '' : 'none';
			folderText.textContent = choice.folder?.fsPath ?? '';
			if (choice.folder && !nameInput.dataset.userEdited) {
				nameInput.value = choice.name ?? basename(choice.folder);
				nameChanged();
			}
			if (choice.isWorkspace) {
				await create();
				return;
			}
			showStep(2);
			nameInput.focus();
		};

		const create = async () => {
			const name = nameInput.value.trim();
			if (!name) {
				this.notificationService.warn('Please enter a workspace name.');
				return;
			}

			const pathStr = pathInput.value.trim();
			const parentUri = selectedPathUri || (pathStr ? URI.file(pathStr) : undefined);

			if (!parentUri && !gitChoice.folder) {
				this.notificationService.warn('Please select or specify a valid location path.');
				return;
			}

			const btn = submitBtn as HTMLButtonElement;
			btn.disabled = true;
			btn.style.opacity = '0.7';

			try {
				const wsCode = codeInput.value.trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
				const res = await this.workspacesExplorerService.createWorkspace({
					name,
					title: titleInput.value.trim() || name,
					workspaceId: wsIdInput.value.trim() || (wsCode ? `${wsCode}-0000` : undefined),
					targetParentUri: parentUri,
					workspaceFolderUri: gitChoice.folder,
					description: descInput.value.trim(),
					code: wsCode,
					type: 'workspace',
					status: DEFAULT_TICKET_STATUS_INFO.initialStatus,
					labelDefinitions: labelsEditor.getLabels(),
					priority: selectedPriority,
					linkTo: selectedWsLinkTickets.length > 0 ? selectedWsLinkTickets.join(', ') : undefined,
					attachments: selectedAttachments.length > 0 ? selectedAttachments : undefined,
					typePrompt: typePromptInput.value.trim() || undefined,
					ticketPrompt: ticketPromptInput.value.trim() || undefined,
					gitRemoteUrl: gitChoice.remote,
					gitBranch: gitChoice.branch
				});

				mainWindow.document.removeEventListener('click', wsLinkClickListener);
				overlay.remove();

				if (res.registeredOnly) {
					// UI-85: an existing workspace is only added to the list; its files stay as they are
					this.notificationService.info(`'${res.uri.fsPath}' already is a workspace. It was added to the list; its files were not changed.`);
					await this.revealWorkspace(res.uri);
					return;
				}
				if (res.alreadyExists) {
					this.notificationService.warn(`Workspace already exists at '${res.uri.fsPath}'. Opening workspace...`);
				} else {
					this.notificationService.status(`Created new workspace '${name}'.`, { hideAfter: 3000 });
				}

				// UI-192: a new workspace keeps its files in .agents/ (ticket.md, README.md ...); there is no workspace.md to
				// preview any more (that tab said "workspace.md cannot be found"), so only reveal the new workspace in the list
				this.expandedWorkspaces.add(res.uri.toString());
				await this.revealWorkspace(res.uri);
				if (gitChoice.folder && gitChoice.addIgnoreFile) {
					await this.addIgnoreFile(gitChoice.folder);
				}
			} catch (err) {
				btn.disabled = false;
				btn.style.opacity = '1';
				this.notificationService.error(`Failed to create workspace: ${(err as Error | undefined)?.message || err}`);
			}
		};
		submitBtn.onclick = () => create();
	}

	/**
	 * Renders a spacious Create Resource Modal Overlay under the target Workspace or Folder.
	 * `requestedStatus` (the board's Todo columns, UI-25): the new item starts in that status when it is one of the
	 * chosen type's statuses (template statuses, else the ticket's lifecycle); otherwise in the default initial status.
	 */
	public showCreateResourceModal(target?: IWorkspaceItem | URI, parentName?: string, onSuccess?: (type: string, name: string) => void, initialType?: string, requestedStatus?: string): void {
		// No target location: use the current workspace (tickets always live inside a workspace); without one, refuse (CI-26)
		if (!target) {
			this.workspacesExplorerService.getWorkspaces().then(workspaces => {
				const current = workspaces.find(w => w.isCurrent) || workspaces[0];
				if (!current) {
					this.notificationService.warn('There is no workspace to create this in. Create or open a workspace first (choose its folder with the folder picker), then create the item inside it.');
					return;
				}
				this.showCreateResourceModal(current, parentName, onSuccess, initialType, requestedStatus);
			}, err => this.notificationService.error(`Failed to load workspaces: ${(err as Error | undefined)?.message || err}`));
			return;
		}

		let targetUri: URI;
		let targetName: string;

		if (typeof target === 'object' && isWorkspaceItemTarget(target)) {
			targetUri = (target as IWorkspaceItem).uri;
			targetName = (target as IWorkspaceItem).name;
		} else {
			targetUri = target as URI;
			targetName = parentName || targetUri.path.split('/').filter(Boolean).pop() || 'Workspace';
		}

		MainWorkspaceViewPane.createResourceModalOverlay?.remove();

		const overlay = append(overlayHostOf(mainWindow), $('.create-resource-modal-overlay'));
		MainWorkspaceViewPane.createResourceModalOverlay = overlay;
		overlay.style.position = 'fixed';
		overlay.style.top = '0';
		overlay.style.left = '0';
		overlay.style.width = '100vw';
		overlay.style.height = '100vh';
		overlay.style.backgroundColor = 'rgba(0, 0, 0, 0.65)';
		overlay.style.backdropFilter = 'blur(6px)';
		overlay.style.display = 'flex';
		overlay.style.alignItems = 'center';
		overlay.style.justifyContent = 'center';
		overlay.style.zIndex = '100000';
		overlay.style.padding = '20px';

		// Set once the document click listener (closing the dropdowns) is registered below
		const docClickListener: { current?: (e: MouseEvent) => void } = {};
		const cloning: { value?: CancellationTokenSource } = {}; // UI-267: closing stops a download that is still running
		const removeOverlay = () => {
			cloning.value?.dispose(true);
			gitSection.stop();
			if (docClickListener.current) {
				mainWindow.document.removeEventListener('click', docClickListener.current);
			}
			overlay.remove();
		};

		ensureCreateResourceDialogThemeRule();
		const modal = append(overlay, $('.create-resource-modal'));
		modal.style.width = '640px';
		modal.style.maxWidth = '92vw';
		modal.style.maxHeight = '88vh';
		modal.style.backgroundColor = 'var(--vscode-editorWidget-background, #1e1e1e)';
		modal.style.color = 'var(--vscode-foreground, #cccccc)';
		modal.style.fontFamily = 'var(--vscode-font-family, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif)';
		modal.style.fontSize = '12px';
		modal.style.border = '1px solid color-mix(in srgb, var(--vscode-foreground) 18%, transparent)';
		modal.style.borderRadius = '12px';
		modal.style.padding = '24px 28px';
		modal.style.boxShadow = '0 16px 40px rgba(0,0,0,0.7)';
		modal.style.display = 'flex';
		modal.style.flexDirection = 'column';
		modal.style.gap = '16px';
		modal.style.boxSizing = 'border-box';
		modal.style.transition = 'all 0.25s cubic-bezier(0.16, 1, 0.3, 1)';

		const isRootWorkspace = (target && typeof target === 'object' && isWorkspaceItemTarget(target)) || !parentName;
		const modalHeadingText = isRootWorkspace ? `Create Entity in ${targetName}` : `Create Sub-Entity in ${targetName}`;

		// Modal Header
		const modalHeader = append(modal, $('.modal-header'));
		modalHeader.style.display = 'flex';
		modalHeader.style.alignItems = 'center';
		modalHeader.style.justifyContent = 'space-between';

		const modalTitle = append(modalHeader, $('div', { style: 'font-weight: 600; font-size: 14px; color: var(--vscode-textLink-foreground); display: flex; align-items: center; gap: 8px;' }));
		append(modalTitle, $('span' + ThemeIcon.asCSSSelector(Codicon.folderActive)));
		const modalTitleText = append(modalTitle, $('span', {}, modalHeadingText));

		const headerRight = append(modalHeader, $('div', { style: 'display: flex; align-items: center; gap: 12px;' }));

		const closeIcon = append(headerRight, $('span' + ThemeIcon.asCSSSelector(Codicon.close)));
		closeIcon.style.cursor = 'pointer';
		closeIcon.style.fontSize = '14px';
		closeIcon.style.opacity = '0.7';
		closeIcon.onclick = () => removeOverlay();

		// Scrollable Body Container
		const modalBody = append(modal, $('.modal-body'));
		modalBody.style.flex = '1';
		modalBody.style.overflowY = 'auto';
		modalBody.style.display = 'flex';
		modalBody.style.flexDirection = 'column';
		modalBody.style.gap = '16px';
		modalBody.style.paddingRight = '6px';

		// Target Location / Workspace Selector Row
		const locationBox = append(modalBody, $('.form-group'));
		append(locationBox, $('label', { style: 'display: block; margin-bottom: 6px; font-size: 11.5px; opacity: 0.85; font-weight: 500;' }, 'Target Location / Workspace:'));
		const locationSelect = append(locationBox, $('select.monaco-select', {
			style: 'width: 100%; padding: 7px 12px; font-size: 12px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); cursor: pointer; outline: none;'
		})) as HTMLSelectElement;

		// Category / Type Selection Row
		const categoryBox = append(modalBody, $('.form-group'));
		const labelRow = append(categoryBox, $('div', { style: 'display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;' }));
		append(labelRow, $('label', { style: 'font-size: 11.5px; opacity: 0.85; font-weight: 500;' }, 'Select Sub-Entity Type:'));

		const manageBtn = append(labelRow, $('span', {
			style: 'font-size: 11px; color: var(--vscode-textLink-foreground); cursor: pointer; display: flex; align-items: center; gap: 4px;'
		}));
		manageBtn.textContent = 'Manage Custom Modules';
		manageBtn.onmouseenter = () => manageBtn.style.textDecoration = 'underline';
		manageBtn.onmouseleave = () => manageBtn.style.textDecoration = 'none';

		let selectedType: string = initialType || 'job';
		const categoryGrid = append(categoryBox, $('.category-grid'));
		// UI-204: under the grid, when the selected type's template was deleted from Custom Modules but this workspace still
		// has its saved version: one line + "Restore to Custom Modules"
		const deletedTypeFiles = new Map<string, URI>();
		const deletedLine = append(categoryBox, $('.type-deleted-template-line', {
			style: 'display: none; align-items: center; gap: 8px; flex-wrap: wrap; margin-top: 8px; font-size: 11.5px;'
		}));
		let onTemplateRestored: () => Promise<void> = async () => { };
		const updateDeletedLine = () => {
			clearNode(deletedLine);
			const file = deletedTypeFiles.get(selectedType);
			deletedLine.style.display = file ? 'flex' : 'none';
			if (!file) {
				return;
			}
			append(deletedLine, $('span' + ThemeIcon.asCSSSelector(Codicon.warning), { style: 'color: var(--vscode-errorForeground); font-size: 12px; flex-shrink: 0;' }));
			append(deletedLine, $('span.type-deleted-template-text', { style: 'opacity: 0.9;' }, DELETED_TEMPLATE_SELECTED_LINE));
			const restoreBtn = append(deletedLine, $<HTMLButtonElement>('button.type-deleted-template-restore-btn', {
				type: 'button',
				style: 'background: transparent; border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.35)); border-radius: 4px; padding: 2px 8px; cursor: pointer; color: var(--vscode-textLink-foreground, #3794ff); font-size: 11.5px;'
			}, RESTORE_TO_CUSTOM_MODULES_LABEL));
			// the confirm is part of the dialog (a modal dialog would open behind it): message, detail, Restore / Cancel
			restoreBtn.onclick = async e => {
				e.preventDefault();
				e.stopPropagation();
				const saved = await readTemplateFile(this.fileService, file);
				if (!saved) {
					this.notificationService.error(`Could not read the saved version of "${selectedType}". Original error: ${file.fsPath} is not a template file.`);
					return;
				}
				const text = restoreToCustomModulesConfirm(saved.name || saved.id, templateVersionOf(saved));
				clearNode(deletedLine);
				const box = append(deletedLine, $('.type-deleted-template-confirm', {
					role: 'alertdialog',
					style: 'display: flex; flex-direction: column; gap: 6px; width: 100%; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.35)); background: rgba(229, 72, 77, 0.06);'
				}));
				append(box, $('div.type-deleted-template-confirm-message', { style: 'font-weight: 600;' }, text.message));
				for (const l of text.detail.split('\n')) {
					append(box, $('div', { style: 'opacity: 0.85;' }, l));
				}
				const row = append(box, $('div', { style: 'display: flex; gap: 8px; justify-content: flex-end;' }));
				const cancel = append(row, $<HTMLButtonElement>('button.type-deleted-template-cancel-btn', {
					type: 'button',
					style: 'padding: 3px 10px; font-size: 11.5px; border-radius: 4px; cursor: pointer; background: transparent; color: var(--vscode-foreground); border: 1px solid var(--vscode-widget-border, rgba(128,128,128,0.35));'
				}, 'Cancel'));
				const ok = append(row, $<HTMLButtonElement>('button.type-deleted-template-confirm-btn', {
					type: 'button',
					style: 'padding: 3px 10px; font-size: 11.5px; border-radius: 4px; cursor: pointer; background: var(--vscode-button-background, #0e639c); color: var(--vscode-button-foreground, #ffffff); border: 1px solid transparent;'
				}, text.primaryButton));
				cancel.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); updateDeletedLine(); };
				ok.onclick = async ev => {
					ev.preventDefault();
					ev.stopPropagation();
					ok.disabled = true;
					if (await this._restoreDeletedTemplate(saved)) {
						await onTemplateRestored();
					} else {
						updateDeletedLine();
					}
				};
				ok.focus();
			};
		};

		const initLocationSelector = async () => {
			clearNode(locationSelect);
			const managedWorkspaces = await this.workspacesExplorerService.getWorkspaces();
			const wsList = [...managedWorkspaces];

			// If no target was passed, default to the first managed workspace if available
			if (!target && wsList.length > 0) {
				targetUri = wsList[0].uri;
				targetName = wsList[0].name;
				modalTitleText.textContent = `Create Entity in ${targetName}`;
			}

			let matchedTarget = false;
			for (const ws of wsList) {
				const opt = append(locationSelect, $('option', { value: ws.uri.toString(), 'data-name': ws.name }, `${ws.name} (${ws.uri.fsPath})`)) as HTMLOptionElement;
				if (ws.uri.toString() === targetUri.toString() || ws.uri.fsPath === targetUri.fsPath) {
					opt.selected = true;
					matchedTarget = true;
				}
			}

			if (!matchedTarget && targetUri) {
				const subOpt = $('option', { value: targetUri.toString(), 'data-name': targetName }, `${targetName} (${targetUri.fsPath})`) as HTMLOptionElement;
				subOpt.selected = true;
				locationSelect.insertBefore(subOpt, locationSelect.firstChild);
			}

			locationSelect.onchange = async () => {
				const val = locationSelect.value;
				const selOpt = locationSelect.options[locationSelect.selectedIndex];
				if (val) {
					targetUri = URI.parse(val);
					targetName = selOpt?.getAttribute('data-name') || targetUri.path.split('/').filter(Boolean).pop() || 'Workspace';
					modalTitleText.textContent = `Create Entity in ${targetName}`;
					await renderTypeGrid();
					await refreshNameAndBadge();
				}
			};
		};

		const typeButtons: HTMLElement[] = [];
		let typesList: { type: string; label: string; icon: ThemeIcon; color: string; bg: string }[] = [];

		// Instant full-name tooltip for the type buttons. Lives inside the overlay because the
		// workbench hover widget renders below this modal's z-index.
		const typeTooltip = append(overlay, $('.type-option-tooltip'));
		typeTooltip.style.cssText = 'position: fixed; display: none; z-index: 100001; pointer-events: none; max-width: 320px; padding: 4px 8px; border-radius: 4px; font-size: 12px; line-height: 1.4; white-space: normal; word-break: break-word; color: var(--vscode-editorHoverWidget-foreground, #ddd); background: var(--vscode-editorHoverWidget-background, #252526); border: 1px solid var(--vscode-editorHoverWidget-border, #454545); box-shadow: 0 2px 8px rgba(0,0,0,0.36);';
		const hideTypeTooltip = () => { typeTooltip.style.display = 'none'; };
		const showTypeTooltip = (anchor: HTMLElement, text: string) => {
			typeTooltip.textContent = text;
			typeTooltip.style.display = 'block';
			const r = anchor.getBoundingClientRect();
			const tip = typeTooltip.getBoundingClientRect();
			const viewW = mainWindow.innerWidth;
			const left = Math.max(4, Math.min(r.left + (r.width - tip.width) / 2, viewW - tip.width - 4));
			const below = r.bottom + 6;
			const top = below + tip.height > mainWindow.innerHeight - 4 ? r.top - tip.height - 6 : below;
			typeTooltip.style.left = `${left}px`;
			typeTooltip.style.top = `${top}px`;
		};

		const renderTypeGrid = async () => {
			hideTypeTooltip();
			clearNode(categoryGrid);
			categoryGrid.style.display = 'grid';
			categoryGrid.style.gridTemplateColumns = 'repeat(5, minmax(0, 1fr))';
			categoryGrid.style.gap = '8px';
			categoryGrid.style.width = '100%';
			categoryGrid.style.boxSizing = 'border-box';
			typeButtons.length = 0;

			// ARCHIVED / PRESERVED IN CODE: Initial hardcoded sub-entity types for rollback reference.
			/*
			const legacyBaseTypes = [
				{ type: 'job', label: 'Job', icon: Codicon.briefcase, color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.18)' },
				{ type: 'task', label: 'Task', icon: Codicon.tasklist, color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.18)' },
				{ type: 'project', label: 'Project', icon: Codicon.project, color: '#60a5fa', bg: 'rgba(96, 165, 250, 0.18)' },
				{ type: 'workflow', label: 'Workflow', icon: WORKFLOW_ICON, color: '#0d9488', bg: 'rgba(13, 148, 136, 0.18)' },
				{ type: 'case', label: 'Case', icon: Codicon.checklist, color: '#f472b6', bg: 'rgba(244, 114, 182, 0.18)' },
				{ type: 'issue', label: 'Issue', icon: Codicon.bug, color: '#ef4444', bg: 'rgba(239, 68, 68, 0.18)' },
				{ type: 'analysis', label: 'Analysis', icon: Codicon.graph, color: '#34d399', bg: 'rgba(52, 211, 153, 0.18)' },
				{ type: 'folder', label: 'Folder', icon: Codicon.folder, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.18)' },
				{ type: 'file', label: 'File', icon: Codicon.file, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.18)' }
			];
			*/

			// Map of system pre-configured entity types to their distinctive rich icons
			const systemPreconfiguredIcons: Record<string, ThemeIcon> = {
				'job': Codicon.briefcase,
				'task': Codicon.tasklist,
				'project': Codicon.project,
				'workflow': WORKFLOW_ICON,
				'case': Codicon.checklist,
				'issue': Codicon.bug,
				'analysis': Codicon.graph,
				'note': Codicon.book
			};

			const defaultSystemModules: ICustomModule[] = [
				{ id: 'job', name: 'Job', color: '#fbbf24' },
				{ id: 'task', name: 'Task', color: '#a78bfa' },
				{ id: 'project', name: 'Project', color: '#60a5fa' },
				{ id: 'workflow', name: 'Workflow', color: '#0d9488' },
				{ id: 'case', name: 'Case', color: '#f472b6' },
				{ id: 'issue', name: 'Issue', color: '#ef4444' },
				{ id: 'note', name: 'Note', color: '#2dd4bf' }
			];

			let customModules: ICustomModule[] = [];
			try {
				// UI-203: every workspace offers every global template that is not disabled (a disabled global template is
				// not offered, whatever version a workspace uses)
				const [all, globalView] = await Promise.all([
					this._getCustomModules(targetUri),
					this.customModulesService.getCustomModules(targetUri, { preferGlobal: true }).catch(() => [] as ICustomModule[])
				]);
				const disabled = new Set(globalView.filter(m => m.isDeprecated).map(m => m.id.toLowerCase()));
				customModules = all.filter(m => !disabled.has(m.id.toLowerCase()) && !(m.isDeprecated && !globalView.some(g => g.id.toLowerCase() === m.id.toLowerCase())));
			} catch (err) {
				console.error('Error fetching custom modules:', err);
			}

			// Ensure baseline system modules exist if not yet configured in filesystem
			const existingIds = new Set(customModules.map(m => m.id.toLowerCase()));
			for (const defMod of defaultSystemModules) {
				if (!existingIds.has(defMod.id.toLowerCase())) {
					customModules.push(defMod);
					existingIds.add(defMod.id.toLowerCase());
				}
			}

			// Sort types: standard pre-configured types first in canonical order, then custom modules alphabetically
			const canonicalOrder = ['job', 'task', 'project', 'workflow', 'case', 'issue', 'note'];
			customModules.sort((a, b) => {
				const idxA = canonicalOrder.indexOf(a.id.toLowerCase());
				const idxB = canonicalOrder.indexOf(b.id.toLowerCase());
				if (idxA !== -1 && idxB !== -1) {
					return idxA - idxB;
				}
				if (idxA !== -1) { return -1; }
				if (idxB !== -1) { return 1; }
				return a.name.localeCompare(b.name);
			});

			// "Freestyle" needs no template: the ticket designs its own components after creation
			const freestyleType = {
				type: FREESTYLE_TICKET_TYPE,
				label: FREESTYLE_TICKET_LABEL,
				icon: Codicon.edit,
				color: FREESTYLE_TICKET_COLOR,
				bg: hexToRgba(FREESTYLE_TICKET_COLOR, 0.18)
			};
			// A (legacy) template using the reserved "freestyle" name is never offered: "Freestyle" always means no template
			const customTypes = customModules.filter(m => !clashesWithBuiltInTicketType(m)).map(m => {
				const icon = m.icon
					? resolveCustomModuleIcon(m.icon, m.id)
					: (systemPreconfiguredIcons[m.id.toLowerCase()] || resolveCustomModuleIcon(undefined, m.id));
				const color = m.color || getDefaultCustomModuleColor(m.name || m.id);
				return {
					type: m.id,
					label: m.name,
					icon,
					color,
					bg: hexToRgba(color, 0.18)
				};
			});

			const filesystemTypes = [
				{ type: 'folder', label: 'Folder', icon: Codicon.folder, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.18)' },
				{ type: 'file', label: 'File', icon: Codicon.file, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.18)' }
			];

			typesList = [freestyleType, ...customTypes, ...filesystemTypes];

			if (!typesList.some(t => t.type === selectedType)) {
				selectedType = 'job';
			}

			const templateVersionHints = new Map<string, HTMLElement>();
			const deletedGlobalTemplates = await readDeletedGlobalTemplates(this.fileService, this._getGlobalEntityTypeDir());
			deletedTypeFiles.clear();
			updateDeletedLine();
			for (const t of typesList) {
				const btn = append(categoryGrid, $('.type-option-btn'));
				btn.style.padding = '8px 6px';
				btn.style.borderRadius = '6px';
				btn.style.cursor = 'pointer';
				btn.style.fontSize = '11.5px';
				btn.style.display = 'flex';
				btn.style.alignItems = 'center';
				btn.style.justifyContent = 'center';
				btn.style.gap = '6px';
				btn.style.border = t.type === selectedType ? `1px solid ${t.color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
				btn.style.backgroundColor = t.type === selectedType ? t.bg : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
				btn.style.transition = 'all 0.15s ease';
				btn.style.boxSizing = 'border-box';
				btn.style.width = '100%';
				btn.style.minWidth = '0';
				btn.style.minHeight = '34px';
				btn.setAttribute('aria-label', t.label);
				// UI-204: the tooltip is just the type name; a deleted template this workspace still has also says so
				btn.addEventListener('mouseenter', () => showTypeTooltip(btn, deletedTypeFiles.has(t.type) ? `${t.label}: ${GLOBAL_DELETED_TEMPLATE_TOOLTIP}` : t.label));
				btn.addEventListener('mouseleave', hideTypeTooltip);

				const iconSpan = append(btn, $('span' + ThemeIcon.asCSSSelector(t.icon)));
				iconSpan.style.color = t.color;
				iconSpan.style.fontSize = '14px';
				iconSpan.style.flexShrink = '0';

				append(btn, $('span', {
					style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px;'
				}, t.label));

				// CI-84: "New template version available (v4)": a small dot on the type (never blocks)
				if (!isFreestyleTicketType(t.type) && t.type !== 'folder' && t.type !== 'file') {
					void this._addTemplateVersionHint(btn, targetUri, t.type, templateVersionHints);
				}
				// UI-95 / UI-204: a deleted template whose saved version this workspace still has: a red dot (the update dot is blue)
				if (!isFreestyleTicketType(t.type) && t.type !== 'folder' && t.type !== 'file') {
					void this._addGlobalDeletedMarker(btn, targetUri, t.type, deletedGlobalTemplates).then(file => {
						if (file) {
							deletedTypeFiles.set(t.type, file);
							updateDeletedLine();
						}
					});
				}

				btn.onclick = async () => {
					selectedType = t.type;
					for (let i = 0; i < typeButtons.length; i++) {
						const isSelected = typesList[i].type === selectedType;
						typeButtons[i].style.border = isSelected ? `1px solid ${typesList[i].color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
						typeButtons[i].style.backgroundColor = isSelected ? typesList[i].bg : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
					}
					updateDeletedLine();
					// CI-84: a type with the hint opens the compare / merge panel before the ticket is created
					const hint = templateVersionHints.get(t.type);
					if (hint) {
						const outcome = await this._runTemplateVersionUpgrade(targetUri, t.type);
						if (outcome === 'merged' || outcome === 'skipped') {
							hint.remove();
							templateVersionHints.delete(t.type);
						}
					}
					await refreshNameAndBadge();
				};

				typeButtons.push(btn);
			}
		};

		onTemplateRestored = async () => {
			await renderTypeGrid();
			await refreshNameAndBadge();
		};

		// UI-205: close this dialog (nothing is created) and bring the Custom Modules view to the front
		manageBtn.onclick = () => {
			removeOverlay();
			this._showCustomModulesView();
		};

		// Entity Code Prefix Override Box
		const codeBox = append(modalBody, $('.form-group'));
		append(codeBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Entity Code Prefix (Optional Override):'));
		const codeInput = append(codeBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; text-transform: uppercase;'
		})) as HTMLInputElement;
		codeInput.placeholder = 'Inherited from parent (leave blank to inherit)';

		// Ticket ID Live Badge
		const badgeBox = append(modalBody, $('.form-group'));
		const previewBadge = append(badgeBox, $('div', {
			style: 'font-size: 11.5px; font-weight: 600; color: var(--vscode-textLink-foreground); background: color-mix(in srgb, var(--vscode-textLink-foreground) 12%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 35%, transparent); border-radius: 6px; padding: 8px 12px; text-align: center;'
		}));
		previewBadge.innerText = 'Generated Ticket ID: calculating...';


		// Resource Name Input
		const nameBox = append(modalBody, $('.form-group'));
		const nameLabel = append(nameBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Entity Folder Name / Ticket ID:'));
		const nameInput = append(nameBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;

		// Warning banner element for duplicate or invalid names
		const warningBanner = append(nameBox, $('div', {
			style: 'font-size: 11px; color: var(--vscode-errorForeground); margin-top: 4px; display: none; line-height: 1.3;'
		}));

		// Title Input
		const titleBox = append(modalBody, $('.form-group'));
		const titleLabel = append(titleBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Title:'));
		const titleInput = append(titleBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;
		titleInput.placeholder = 'e.g. Core Engine API, Fix Auth Bug, User Authentication';

		// Description Input (Multiline Textarea)
		const descBox = append(modalBody, $('.form-group'));
		const descLabel = append(descBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Description:'));
		const descInput = append(descBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: inherit;'
		})) as HTMLTextAreaElement;
		descInput.placeholder = 'Brief purpose of this entity...';
		attachVoiceInput(descInput); // CI-224

		// Type Definition Input
		const typeDefBox = append(modalBody, $('.form-group'));
		append(typeDefBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Type Definition:'));
		const typeDefInput = append(typeDefBox, $('input.monaco-inputbox', {
			style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
		})) as HTMLInputElement;
		typeDefInput.placeholder = '.agents/entity_type/job.yaml';

		// Status (Clean badge row)
		const statusBox = append(modalBody, $('.form-group'));
		append(statusBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Status:'));
		const statusBadgeWrapper = append(statusBox, $('div', { style: 'padding: 2px 0;' }));
		append(statusBadgeWrapper, $('span', {
			style: 'display: inline-block; padding: 4px 12px; border-radius: 4px; font-size: 11px; font-weight: 600; background: rgba(129, 140, 248, 0.18); color: color-mix(in srgb, #818cf8 var(--anyag-dlg-hue), var(--vscode-foreground)); border: 1px solid rgba(129, 140, 248, 0.4);'
		}, 'Todo'));

		// Git Configuration Section (collapsed at first; hidden unless the template has a git component)
		const gitSection = new GitRemoteSection(modalBody, {
			remoteLabel: 'Git Remote URL (Leave blank to inherit parent repository):',
			branchPlaceholder: 'e.g. main, master, feature/user-auth (leave blank for default)',
			check: (url, branch, token) => url ? checkGitRemote(this.localGit(), url, branch, token) : this.describeLocalGit(targetUri),
			describeTarget: async () => ({ text: 'Create will download the repository into the folder of the new ticket.', attention: false }),
			copy: text => this.clipboardService.writeText(text)
		});
		gitSection.element.style.display = 'none';

		// Custom Fields Box for Custom Modules
		const customFieldsBox = append(modalBody, $('.custom-fields-box', { style: 'display: flex; flex-direction: column; gap: 10px; margin-top: 8px;' }));
		// The custom-field controls in DOM order (rebuilt together with `customFieldsBox`) and their inner parts
		let customFieldControls: HTMLElement[] = [];
		const fieldParts = new WeakMap<HTMLElement, ICreateDialogFieldParts>();
		const registerFieldControl = (el: HTMLElement) => {
			customFieldControls.push(el);
		};

		// Priority Selection Box (5 Levels)
		const priorityBox = append(modalBody, $('.form-group'));
		append(priorityBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 6px; font-weight: 500;' }, 'Priority Level (5 Levels):'));

		let selectedPriority = 'Medium';
		const priorities = [
			{ level: 'Very High', label: 'Very High', color: '#f43f5e' },
			{ level: 'High', label: 'High', color: '#fb923c' },
			{ level: 'Medium', label: 'Medium', color: '#38bdf8' },
			{ level: 'Low', label: 'Low', color: '#34d399' },
			{ level: 'Very Low', label: 'Very Low', color: '#2dd4bf' }
		];

		const priorityGrid = append(priorityBox, $('.priority-grid'));
		priorityGrid.style.display = 'grid';
		priorityGrid.style.gridTemplateColumns = 'repeat(5, 1fr)';
		priorityGrid.style.gap = '8px';

		const priorityButtons: HTMLElement[] = [];
		const priorityDots: HTMLElement[] = [];
		for (const p of priorities) {
			const pBtn = append(priorityGrid, $('.priority-option-btn'));
			pBtn.style.padding = '7px 8px';
			pBtn.style.borderRadius = '6px';
			pBtn.style.cursor = 'pointer';
			pBtn.style.fontSize = '11.5px';
			pBtn.style.fontWeight = '600';
			pBtn.style.display = 'flex';
			pBtn.style.alignItems = 'center';
			pBtn.style.justifyContent = 'center';
			pBtn.style.gap = '6px';
			pBtn.style.border = p.level === selectedPriority ? `1px solid ${p.color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
			pBtn.style.backgroundColor = p.level === selectedPriority ? `${p.color}25` : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
			pBtn.style.color = p.level === selectedPriority ? dialogHueText(p.color) : 'inherit';
			pBtn.style.transition = 'all 0.15s ease';

			const dot = append(pBtn, $('span.priority-dot'));
			dot.style.display = 'inline-block';
			dot.style.width = '7px';
			dot.style.height = '7px';
			dot.style.borderRadius = '50%';
			dot.style.backgroundColor = p.color;
			dot.style.boxShadow = p.level === selectedPriority ? `0 0 6px ${p.color}` : 'none';
			dot.style.flexShrink = '0';

			const txt = append(pBtn, $('span'));
			txt.innerText = p.label;

			pBtn.onclick = () => {
				selectedPriority = p.level;
				for (let i = 0; i < priorityButtons.length; i++) {
					const isSel = priorities[i].level === selectedPriority;
					const btnEl = priorityButtons[i];
					const dotEl = priorityDots[i];
					btnEl.style.border = isSel ? `1px solid ${priorities[i].color}` : '1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent)';
					btnEl.style.backgroundColor = isSel ? `${priorities[i].color}25` : 'color-mix(in srgb, var(--vscode-foreground) 3%, transparent)';
					btnEl.style.color = isSel ? dialogHueText(priorities[i].color) : 'inherit';
					if (dotEl) {
						dotEl.style.boxShadow = isSel ? `0 0 6px ${priorities[i].color}` : 'none';
					}
				}
			};
			priorityButtons.push(pBtn);
			priorityDots.push(dot);
		}

		// Link To Multi-Select Section
		const linkBox = append(modalBody, $('.form-group', { style: 'position: relative;' }));
		append(linkBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 5px; font-weight: 500;' }, 'Link To:'));

		const selectedLinkTickets: string[] = [];
		const linkChipsContainer = append(linkBox, $('.link-chips-container', {
			style: 'display: none; flex-wrap: wrap; gap: 6px; margin-bottom: 6px;'
		}));

		const linkInputWrapper = append(linkBox, $('.link-input-wrapper', {
			style: 'position: relative; display: flex; align-items: center;'
		}));

		const linkSearchInput = append(linkInputWrapper, $('input.monaco-inputbox', {
			placeholder: 'Select or search tickets to link...',
			style: 'width: 100%; padding: 7px 28px 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; outline: none; cursor: pointer;'
		})) as HTMLInputElement;

		const linkDropdownArrow = append(linkInputWrapper, $('div', {
			style: 'color: var(--vscode-descriptionForeground); position: absolute; right: 10px; font-size: 9px; pointer-events: none; user-select: none;'
		}));
		linkDropdownArrow.textContent = '▼';

		const linkDropdownMenu = append(linkBox, $('.link-dropdown-menu', {
			style: 'position: absolute; top: 100%; left: 0; right: 0; max-height: 200px; overflow-y: auto; background: var(--vscode-editorWidget-background, #1e1e1e); border: 1px solid var(--vscode-widget-border, color-mix(in srgb, var(--vscode-foreground) 15%, transparent)); border-radius: 6px; box-shadow: 0 8px 24px rgba(0,0,0,0.6); z-index: 100005; display: none; margin-top: 4px; box-sizing: border-box; padding: 4px 0;'
		}));

		// A click outside the Link To box closes its dropdown (removed with the dialog)
		const clickListener = (e: MouseEvent) => {
			if (e.target !== linkSearchInput && !linkDropdownMenu.contains(e.target as Node)) {
				linkDropdownMenu.style.display = 'none';
			}
		};
		docClickListener.current = clickListener;
		mainWindow.document.addEventListener('click', clickListener);

		let availableTickets: Array<{ id: string; code: string; title: string; summary: string; type: string; workspaceId: string; workspaceName: string; uri: string }> = [];

		const renderLinkChips = () => {
			clearNode(linkChipsContainer);
			if (selectedLinkTickets.length === 0) {
				linkChipsContainer.style.display = 'none';
				return;
			}
			linkChipsContainer.style.display = 'flex';
			for (let i = 0; i < selectedLinkTickets.length; i++) {
				const ticketId = selectedLinkTickets[i];
				const ticketObj = availableTickets.find(t => t.id === ticketId || t.code === ticketId);
				const badgeInfo = getTicketTypeBadge(ticketObj?.type || 'task');
				const chip = append(linkChipsContainer, $('.link-chip', {
					style: `display: inline-flex; align-items: center; gap: 6px; background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); padding: 3px 8px; border-radius: 5px; font-size: 11px;`
				}));

				if (ticketObj) {
					const typeBadge = append(chip, $('span', {
						style: `font-size: 8.5px; font-weight: 700; color: ${dialogHueText(badgeInfo.color)}; background: ${badgeInfo.bg}; padding: 1px 4px; border-radius: 3px; text-transform: uppercase;`
					}));
					typeBadge.textContent = ticketObj.type;
				}

				const titleSpan = append(chip, $('span', { style: 'font-weight: 500;' }));
				titleSpan.textContent = ticketObj ? `${ticketObj.id} (${ticketObj.title})` : ticketId;

				const removeBtn = append(chip, $('span', {
					style: 'color: var(--vscode-descriptionForeground); cursor: pointer; margin-left: 2px; font-size: 11px;'
				}));
				removeBtn.textContent = '\u2715';
				removeBtn.onmouseenter = () => { removeBtn.style.color = 'var(--vscode-foreground)'; };
				removeBtn.onmouseleave = () => { removeBtn.style.color = 'var(--vscode-descriptionForeground)'; };
				removeBtn.onclick = (e) => {
					e.stopPropagation();
					selectedLinkTickets.splice(i, 1);
					renderLinkChips();
					renderLinkDropdown();
				};
			}
		};

		const renderLinkDropdown = () => {
			clearNode(linkDropdownMenu);
			const query = linkSearchInput.value.toLowerCase().trim();

			const filtered = availableTickets.filter(t => {
				if (!query) { return true; }
				const haystack = `${t.id} ${t.code} ${t.title} ${t.summary} ${t.type} ${t.workspaceName}`.toLowerCase();
				return haystack.includes(query);
			});

			if (filtered.length === 0) {
				const emptyItem = append(linkDropdownMenu, $('.dropdown-empty', {
					style: 'color: var(--vscode-descriptionForeground); padding: 10px 14px; font-size: 11.5px; font-style: italic;'
				}));
				emptyItem.textContent = query ? `No tickets matching "${query}". Press Enter to link as custom ID.` : 'No available tickets found in workspace.';
			} else {
				filtered.forEach(ticket => {
					const isChecked = selectedLinkTickets.includes(ticket.id) || selectedLinkTickets.includes(ticket.code);
					const badgeInfo = getTicketTypeBadge(ticket.type);

					const item = append(linkDropdownMenu, $('.ticket-dropdown-item', {
						style: `display: flex; align-items: center; justify-content: space-between; padding: 7px 12px; cursor: pointer; transition: background 0.1s ease; border-bottom: 1px solid color-mix(in srgb, var(--vscode-foreground) 3%, transparent); background: ${isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent)' : 'transparent'};`
					}));

					item.onmouseenter = () => {
						item.style.background = isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 15%, transparent)' : 'var(--vscode-list-hoverBackground, color-mix(in srgb, var(--vscode-foreground) 6%, transparent))';
					};
					item.onmouseleave = () => {
						item.style.background = isChecked ? 'color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent)' : 'transparent';
					};

					const leftInfo = append(item, $('div', { style: 'display: flex; align-items: center; gap: 8px; flex: 1; min-width: 0;' }));

					const checkbox = append(leftInfo, $('input', {
						type: 'checkbox',
						style: 'cursor: pointer; accent-color: var(--vscode-textLink-foreground);'
					})) as HTMLInputElement;
					checkbox.checked = isChecked;

					const typeBadge = append(leftInfo, $('span', {
						style: `font-size: 8.5px; font-weight: 700; color: ${dialogHueText(badgeInfo.color)}; background: ${badgeInfo.bg}; padding: 1px 5px; border-radius: 3px; text-transform: uppercase; flex-shrink: 0;`
					}));
					typeBadge.textContent = ticket.type;

					const textCol = append(leftInfo, $('div', { style: 'display: flex; flex-direction: column; min-width: 0;' }));
					const idTitleRow = append(textCol, $('div', { style: 'display: flex; align-items: center; gap: 6px;' }));
					append(idTitleRow, $('span', { style: 'font-weight: 600; font-size: 11.5px; color: var(--vscode-textLink-foreground);' }, ticket.id));
					if (ticket.title) {
						append(idTitleRow, $('span', { style: 'font-size: 11.5px; opacity: 0.9; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;' }, ` - ${ticket.title}`));
					}

					append(item, $('span', {
						style: 'color: var(--vscode-descriptionForeground); font-size: 10px; margin-left: 8px; flex-shrink: 0;'
					}, ticket.workspaceName));

					const toggleItem = (e: Event) => {
						e.stopPropagation();
						const idx = selectedLinkTickets.indexOf(ticket.id);
						if (idx !== -1) {
							selectedLinkTickets.splice(idx, 1);
						} else {
							selectedLinkTickets.push(ticket.id);
						}
						renderLinkChips();
						renderLinkDropdown();
					};

					item.onclick = toggleItem;
				});
			}
		};

		this._loadAllAvailableTickets().then(tickets => {
			availableTickets = tickets;
			renderLinkChips();
			renderLinkDropdown();
		});

		linkSearchInput.onclick = (e) => {
			e.stopPropagation();
			linkDropdownMenu.style.display = 'block';
			renderLinkDropdown();
		};

		linkSearchInput.oninput = () => {
			linkDropdownMenu.style.display = 'block';
			renderLinkDropdown();
		};

		linkSearchInput.onkeydown = (e: KeyboardEvent) => {
			if (e.key === 'Enter') {
				e.preventDefault();
				const val = linkSearchInput.value.trim();
				if (val && !selectedLinkTickets.includes(val)) {
					selectedLinkTickets.push(val);
					linkSearchInput.value = '';
					renderLinkChips();
					renderLinkDropdown();
				}
			} else if (e.key === 'Escape') {
				linkDropdownMenu.style.display = 'none';
			}
		};

		const builtInTypePrompts: Record<string, string> = {
			workspace: 'A workspace is the root environment container. Manage sub-entities, repository structure, and lifecycle.',
			job: 'A job represents a high-level goal-oriented operational workflow. Break down tasks and record progress.',
			project: 'A project coordinates architecture, modules, implementation code, and verification.',
			task: 'A task is an actionable unit of engineering work. Implement changes cleanly and verify.',
			workflow: 'A workflow executes automated nodes, transitions, and AI pipelines.',
			case: 'A case verifies business scenarios, validation runs, and test plans.',
			issue: 'An issue tracks defects, root causes, and remediation actions.',
			analysis: 'An analysis documents architectural telemetry, research, and diagnostic findings.',
			note: 'A note captures memos, references, and knowledge-base items.',
			folder: '',
			file: ''
		};

		// Ticket Type Prompt Input
		const typePromptBox = SHOW_PROMPTS_IN_CREATE_DIALOGS ? append(modalBody, $('.form-group')) : $('.form-group');
		append(typePromptBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Ticket Type Prompt (Type Rules):'));
		const typePromptInput = append(typePromptBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: var(--vscode-editor-font-family, monospace);'
		})) as HTMLTextAreaElement;
		typePromptInput.placeholder = 'Guidelines and prompt for this entity type...';

		// Agent Rule / Ticket Prompt Input
		const ruleBox = SHOW_PROMPTS_IN_CREATE_DIALOGS ? append(modalBody, $('.form-group')) : $('.form-group');
		append(ruleBox, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; margin-bottom: 4px; font-weight: 500;' }, 'Ticket Prompt (Specific Instruction / Rule):'));
		const ruleInput = append(ruleBox, $('textarea.monaco-inputbox', {
			style: 'width: 100%; height: 56px; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; font-family: inherit;'
		})) as HTMLTextAreaElement;
		ruleInput.placeholder = 'e.g. Follow strict code quality rules and execute unit tests for this ticket...';

		// Action Buttons Row
		const actionsRow = append(modal, $('.modal-actions-row'));
		actionsRow.style.display = 'flex';
		actionsRow.style.justifyContent = 'flex-end';
		actionsRow.style.gap = '10px';
		actionsRow.style.marginTop = '8px';

		const cancelBtn = append(actionsRow, $('button.monaco-button', {
			style: 'padding: 7px 16px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-secondaryBackground); border: 1px solid var(--vscode-button-border, transparent); color: var(--vscode-button-secondaryForeground);'
		}));
		cancelBtn.innerText = 'Cancel';
		cancelBtn.onclick = () => removeOverlay();

		const submitBtn = append(actionsRow, $('button.monaco-button', {
			style: 'padding: 7px 18px; font-size: 11.5px; border-radius: 6px; cursor: pointer; background: var(--vscode-button-background, #007acc); color: var(--vscode-button-foreground, #ffffff); border: none; font-weight: 600; display: inline-flex; align-items: center; justify-content: center; gap: 6px;'
		})) as HTMLButtonElement;
		// UI-205: text only, no icon
		submitBtn.textContent = 'Create';

		const updateValidation = async () => {
			const inputName = nameInput.value.trim();
			if (!inputName) {
				warningBanner.style.display = 'none';
				submitBtn.disabled = true;
				submitBtn.style.opacity = '0.5';
				submitBtn.style.pointerEvents = 'none';
				return;
			}

			const sanitizedName = inputName.replace(/[^a-zA-Z0-9_-]/g, '-');
			const targetCheckUri1 = URI.joinPath(targetUri, inputName);
			const targetCheckUri2 = URI.joinPath(targetUri, sanitizedName);
			const exists = await this.fileService.exists(targetCheckUri1) || await this.fileService.exists(targetCheckUri2);
			if (exists) {
				warningBanner.innerText = `Item '${inputName}' already exists in '${targetName}'. Please enter a unique name.`;
				warningBanner.style.display = 'block';
				submitBtn.disabled = true;
				submitBtn.style.opacity = '0.5';
				submitBtn.style.pointerEvents = 'none';
			} else {
				warningBanner.style.display = 'none';
				submitBtn.disabled = false;
				submitBtn.style.opacity = '1.0';
				submitBtn.style.pointerEvents = 'auto';
			}
		};

		const refreshNameAndBadge = async () => {
			const customModules = await this._getCustomModules(targetUri);
			// Freestyle never uses a template, even if one happens to be called "freestyle"
			const matchingModule = isFreestyleTicketType(selectedType) ? undefined : customModules.find((m: ICustomModule) => m.id === selectedType);

			if (selectedType === 'folder') {
				codeBox.style.display = 'none';
				badgeBox.style.display = 'none';
				titleBox.style.display = 'none';
				descBox.style.display = 'block';
				typeDefBox.style.display = 'none';
				statusBox.style.display = 'none';
				priorityBox.style.display = 'none';
				linkBox.style.display = 'none';
				typePromptBox.style.display = 'none';
				ruleBox.style.display = 'none';
				nameLabel.innerText = 'Folder Name:';
				nameInput.value = 'new_folder';
				nameInput.readOnly = false;
				nameInput.style.opacity = '1.0';
				nameInput.style.cursor = 'text';
				descLabel.innerText = 'Description:';
				descInput.placeholder = 'Brief purpose of this entity...';
			} else if (selectedType === 'file') {
				codeBox.style.display = 'none';
				badgeBox.style.display = 'none';
				titleBox.style.display = 'none';
				descBox.style.display = 'block';
				typeDefBox.style.display = 'none';
				statusBox.style.display = 'none';
				priorityBox.style.display = 'none';
				linkBox.style.display = 'none';
				typePromptBox.style.display = 'none';
				ruleBox.style.display = 'none';
				nameLabel.innerText = 'File Name:';
				nameInput.value = 'new_file.md';
				nameInput.readOnly = false;
				nameInput.style.opacity = '1.0';
				nameInput.style.cursor = 'text';
				descLabel.innerText = 'Description:';
				descInput.placeholder = 'Brief purpose of this entity...';
			} else {
				const isFreestyle = isFreestyleTicketType(selectedType);
				// A Freestyle ticket starts with Title + Description (no template)
				const hasDescField = isFreestyle || !!(matchingModule && Array.isArray(matchingModule.fields) && matchingModule.fields.some(f => f.id?.toLowerCase() === 'description' || f.label?.toLowerCase() === 'description'));
				const descFieldDef = matchingModule?.fields?.find(f => f.id?.toLowerCase() === 'description' || f.label?.toLowerCase() === 'description');
				const titleFieldDef = matchingModule?.fields?.find(f => f.id?.toLowerCase() === 'title' || f.label?.toLowerCase() === 'title');

				codeBox.style.display = 'block';
				badgeBox.style.display = 'block';
				titleBox.style.display = 'block';
				descBox.style.display = hasDescField ? 'block' : 'none';
				if (!hasDescField) {
					descInput.value = '';
				}
				typeDefBox.style.display = 'block';
				statusBox.style.display = 'block';
				priorityBox.style.display = 'block';
				linkBox.style.display = 'none';
				typePromptBox.style.display = 'none';
				ruleBox.style.display = 'none';
				nameLabel.innerText = 'Entity Folder Name / Ticket ID:';
				titleLabel.innerText = titleFieldDef?.label ? `${titleFieldDef.label}:` : 'Title:';
				descLabel.innerText = descFieldDef?.label ? `${descFieldDef.label}:` : 'Description:';
				descInput.placeholder = 'Brief purpose of this entity...';

				const customCode = codeInput.value.trim();
				const seq = await this.workspacesExplorerService.generateNextSequentialName(targetUri, selectedType, customCode);
				nameInput.value = seq.name;
				nameInput.readOnly = true;
				nameInput.style.opacity = '0.8';
				nameInput.style.cursor = 'not-allowed';
				previewBadge.innerText = `Generated Ticket ID: ${seq.name} (Prefix Code: ${seq.code})`;
				const currentTypeObj = typesList.find(t => t.type === selectedType);
				const badgeColor = currentTypeObj ? currentTypeObj.color : '#38bdf8';
				previewBadge.style.color = dialogHueText(badgeColor);
				previewBadge.style.borderColor = `${badgeColor}58`;

				const isBuiltIn = !matchingModule;
				if (isFreestyle) {
					typeDefInput.value = 'Freestyle (no template: add components in the ticket after creation)';
					typeDefInput.placeholder = typeDefInput.value;
				} else if (isBuiltIn) {
					typeDefInput.value = 'Built-in (System)';
					typeDefInput.placeholder = 'Built-in (System)';
				} else {
					const defFile = (matchingModule as (ICustomModule & { definitionFile?: string }) | undefined)?.definitionFile;
					const modDesc = typeof matchingModule?.description === 'string' ? matchingModule.description.trim() : '';
					typeDefInput.value = defFile || modDesc || `.agents/entity_type/${selectedType}.yaml`;
					typeDefInput.placeholder = `.agents/entity_type/${selectedType}.yaml`;
				}
				typeDefInput.readOnly = true;
				typeDefInput.style.opacity = '0.8';
				typeDefInput.style.cursor = 'not-allowed';
				const modPrompt = typeof matchingModule?.prompt === 'string' ? matchingModule.prompt.trim() : '';
				typePromptInput.value = isFreestyle ? FREESTYLE_TYPE_PROMPT : (modPrompt || builtInTypePrompts[selectedType] || '');
			}

			// Git Section Visibility: Only displayed when module schema contains a 'git' primitive field!
			const hasGitField = !!(matchingModule && matchingModule.fields && matchingModule.fields.some(f => f.type === 'git'));
			gitSection.element.style.display = hasGitField ? '' : 'none';
			if (hasGitField) {
				const gitField = matchingModule!.fields!.find(f => f.type === 'git');
				gitSection.setDefaults(gitField?.gitRemoteUrl, gitField?.gitBranch);
			} else {
				gitSection.clear();
			}

			if (matchingModule && matchingModule.fields && matchingModule.fields.length > 0) {
				clearNode(customFieldsBox);
				customFieldControls = [];
				customFieldsBox.style.display = 'flex';
				for (const field of matchingModule.fields) {
					if (field.id === 'title' || field.label?.toLowerCase() === 'title' || field.id === 'description' || field.label?.toLowerCase() === 'description') {
						continue;
					}
					const fieldGroup = append(customFieldsBox, $('.form-group', { style: 'display: flex; flex-direction: column; gap: 6px; margin-bottom: 4px;' }));
					append(fieldGroup, $('label', { style: 'display: block; font-size: 11.5px; opacity: 0.85; font-weight: 600;' }, `${field.label}:`));

					if (field.type === 'textarea') {
						const fieldTextarea = append(fieldGroup, $('textarea.monaco-inputbox.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 8px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; resize: vertical; min-height: 52px; font-family: inherit;'
						})) as HTMLTextAreaElement;
						registerFieldControl(fieldTextarea);
						attachVoiceInput(fieldTextarea); // CI-224
					} else if (field.type === 'select') {
						const select = append(fieldGroup, $('select.monaco-select.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); cursor: pointer;'
						})) as HTMLSelectElement;
						registerFieldControl(select);
						(field.options || []).forEach((opt: string) => {
							append(select, $('option', { value: opt }, opt));
						});
					} else if (field.type === 'multiselect') {
						const container = append(fieldGroup, $('.multiselect-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 4px; border: 1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent); border-radius: 6px; padding: 8px; background: var(--anyag-dlg-sunken);'
						}));
						registerFieldControl(container);
						const checkboxes: HTMLInputElement[] = [];
						fieldParts.set(container, { checkboxes });
						(field.options || []).forEach((opt: string) => {
							const row = append(container, $('label', { style: 'display: flex; align-items: center; gap: 6px; font-size: 11.5px; cursor: pointer;' }));
							checkboxes.push(append(row, $<HTMLInputElement>('input', { type: 'checkbox', value: opt, style: 'cursor: pointer;' })));
							append(row, $('span', {}, opt));
						});
					} else if (field.type === 'switch') {
						const row = append(fieldGroup, $('label', { style: 'display: flex; align-items: center; gap: 8px; font-size: 11.5px; cursor: pointer; padding: 4px 0;' }));
						registerFieldControl(append(row, $('input.custom-field-input', {
							type: 'checkbox',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'cursor: pointer;'
						})));
						append(row, $('span', {}, 'Enabled'));
					} else if (field.type === 'date') {
						registerFieldControl(append(fieldGroup, $('input.monaco-inputbox.custom-field-input', {
							type: 'date',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
						})));
					} else if (field.type === 'time') {
						registerFieldControl(append(fieldGroup, $('input.monaco-inputbox.custom-field-input', {
							type: 'time',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
						})));
					} else if (field.type === 'datetime') {
						registerFieldControl(append(fieldGroup, $('input.monaco-inputbox.custom-field-input', {
							type: 'datetime-local',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
						})));
					} else if (field.type === 'date_range' || field.type === 'time_range' || field.type === 'datetime_range') {
						const rangeContainer = append(fieldGroup, $('.range-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; align-items: center; gap: 8px;'
						}));
						registerFieldControl(rangeContainer);
						const inputType = field.type === 'date_range' ? 'date' : field.type === 'time_range' ? 'time' : 'datetime-local';
						const rangeStart = append(rangeContainer, $<HTMLInputElement>('input.monaco-inputbox.range-start', {
							type: inputType,
							placeholder: 'Start',
							style: 'flex: 1; padding: 7px 10px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
						}));
						append(rangeContainer, $('span', { style: 'color: var(--vscode-descriptionForeground); font-size: 12px;' }, '\u2794'));
						const rangeEnd = append(rangeContainer, $<HTMLInputElement>('input.monaco-inputbox.range-end', {
							type: inputType,
							placeholder: 'End',
							style: 'flex: 1; padding: 7px 10px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
						}));
						fieldParts.set(rangeContainer, { rangeStart, rangeEnd });
					} else if (field.type === 'dynamic_list') {
						const listContainer = append(fieldGroup, $('.dynamic-list-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 10px; border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 20%, transparent); background: color-mix(in srgb, var(--vscode-textLink-foreground) 3%, transparent); border-radius: 8px; padding: 12px;'
						}));
						registerFieldControl(listContainer);
						const listCards: IDynamicListCard[] = [];
						fieldParts.set(listContainer, { listCards });

						const itemsWrapper = append(listContainer, $('.dynamic-items-wrapper', { style: 'display: flex; flex-direction: column; gap: 10px;' }));

						const renderItemCard = (itemData?: { _title?: string }) => {
							const currentCount = listCards.length;
							const idx = currentCount + 1;
							const itemCard = append(itemsWrapper, $('.dynamic-item-card', {
								style: 'background: var(--anyag-dlg-sunken); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 8%, transparent); border-radius: 6px; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px;'
							}));

							const itemHeader = append(itemCard, $('.item-card-header', { style: 'display: flex; justify-content: space-between; align-items: center;' }));
							const headerLeft = append(itemHeader, $('div', { style: 'display: flex; align-items: center; gap: 8px; flex: 1;' }));
							const badgeEl = append(headerLeft, $('span', { style: 'font-size: 10px; font-weight: 700; background: color-mix(in srgb, var(--vscode-textLink-foreground) 10%, transparent); color: var(--vscode-textLink-foreground); padding: 2px 6px; border-radius: 4px;' }, `#${idx}`));
							const titleInput = append(headerLeft, $<HTMLInputElement>('input.monaco-inputbox.item-title-input', {
								placeholder: `Entry Title (e.g. Company, Project, Milestone)...`,
								value: itemData?._title || '',
								style: 'flex: 1; padding: 4px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
							}));
							const cardRefs: IDynamicListCard = { cardEl: itemCard, badgeEl, titleInput, subInputs: [] };
							listCards.push(cardRefs);

							const delItemBtn = append(itemHeader, $('span' + ThemeIcon.asCSSSelector(Codicon.trash), {
								style: 'color: var(--vscode-errorForeground); cursor: pointer; padding: 4px; font-size: 12px; opacity: 0.8;'
							}));
							delItemBtn.onclick = () => {
								itemCard.remove();
								const cardIdx = listCards.indexOf(cardRefs);
								if (cardIdx >= 0) {
									listCards.splice(cardIdx, 1);
								}
								// Re-index remaining
								listCards.forEach((card, rIdx) => {
									card.badgeEl.innerText = `#${rIdx + 1}`;
								});
							};

							const subFieldsList = field.itemFields || [];
							if (subFieldsList.length > 0) {
								const subGrid = append(itemCard, $('.subfields-grid', { style: 'display: flex; flex-direction: column; gap: 6px;' }));
								for (const subF of subFieldsList) {
									const subRow = append(subGrid, $('.subfield-row', { style: 'display: flex; flex-direction: column; gap: 3px;' }));
									append(subRow, $('label', { style: 'color: var(--vscode-descriptionForeground); font-size: 10.5px; font-weight: 500;' }, `${subF.label}:`));

									if (subF.type === 'textarea') {
										cardRefs.subInputs.push(append(subRow, $('textarea.monaco-inputbox.sub-field-input', {
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											rows: '3',
											style: 'width: 100%; padding: 6px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); resize: vertical; font-family: inherit;'
										})));
									} else if (subF.type === 'select') {
										const sSelect = append(subRow, $('select.monaco-select.sub-field-input', {
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											style: 'width: 100%; padding: 5px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										})) as HTMLSelectElement;
										cardRefs.subInputs.push(sSelect);
										(subF.options || []).forEach(o => append(sSelect, $('option', { value: o }, o)));
									} else if (subF.type === 'date_range' || subF.type === 'time_range' || subF.type === 'datetime_range') {
										const rBox = append(subRow, $('.range-container.sub-field-input', {
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											style: 'display: flex; align-items: center; gap: 6px;'
										}));
										cardRefs.subInputs.push(rBox);
										const iType = subF.type === 'date_range' ? 'date' : subF.type === 'time_range' ? 'time' : 'datetime-local';
										const subRangeStart = append(rBox, $<HTMLInputElement>('input.monaco-inputbox.range-start', {
											type: iType,
											style: 'flex: 1; padding: 4px 6px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										}));
										append(rBox, $('span', { style: 'color: var(--vscode-descriptionForeground); font-size: 11px; ' }, '\u2794'));
										const subRangeEnd = append(rBox, $<HTMLInputElement>('input.monaco-inputbox.range-end', {
											type: iType,
											style: 'flex: 1; padding: 4px 6px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										}));
										fieldParts.set(rBox, { rangeStart: subRangeStart, rangeEnd: subRangeEnd });
									} else if (subF.type === 'date' || subF.type === 'time' || subF.type === 'datetime') {
										const iType = subF.type === 'date' ? 'date' : subF.type === 'time' ? 'time' : 'datetime-local';
										cardRefs.subInputs.push(append(subRow, $('input.monaco-inputbox.sub-field-input', {
											type: iType,
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											style: 'width: 100%; padding: 5px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										})));
									} else if (subF.type === 'switch') {
										const sLabel = append(subRow, $('label', { style: 'display: flex; align-items: center; gap: 6px; font-size: 11px; cursor: pointer;' }));
										cardRefs.subInputs.push(append(sLabel, $('input.sub-field-input', {
											type: 'checkbox',
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type
										})));
										append(sLabel, $('span', {}, 'Enabled'));
									} else if (subF.type === 'number') {
										cardRefs.subInputs.push(append(subRow, $('input.monaco-inputbox.sub-field-input', {
											type: 'number',
											step: 'any',
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											placeholder: `Enter ${subF.label}...`,
											style: 'width: 100%; padding: 5px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										})));
									} else {
										cardRefs.subInputs.push(append(subRow, $('input.monaco-inputbox.sub-field-input', {
											type: 'text',
											'data-subfield-id': subF.id,
											'data-subfield-label': subF.label,
											'data-subfield-type': subF.type,
											placeholder: `Enter ${subF.label}...`,
											style: 'width: 100%; padding: 5px 8px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground);'
										})));
									}
								}
							}
						};

						// Render initial entry
						renderItemCard();

						const addEntryBtn = append(listContainer, $('button.monaco-button', {
							style: 'padding: 5px 12px; font-size: 11px; border-radius: 5px; background: color-mix(in srgb, var(--vscode-textLink-foreground) 12%, transparent); color: var(--vscode-textLink-foreground); border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 30%, transparent); cursor: pointer; align-self: flex-start; font-weight: 500;'
						}));
						addEntryBtn.innerText = `+ Add ${field.label} Entry`;
						addEntryBtn.onclick = (e) => {
							e.preventDefault();
							renderItemCard();
						};
					} else if (field.type === 'attachment') {
						const attachContainer = append(fieldGroup, $('.attachment-field-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 8px; border: 1.5px dashed rgba(16, 185, 129, 0.35); background: rgba(16, 185, 129, 0.03); border-radius: 8px; padding: 12px;'
						}));
						registerFieldControl(attachContainer);

						const fileListWrapper = append(attachContainer, $('.attachment-file-list', {
							style: 'display: flex; flex-wrap: wrap; gap: 8px;'
						}));

						const attachedFiles: Array<{ name: string; size: number; dataUrl?: string }> = [];

						const fileInput = append(attachContainer, $('input', {
							type: 'file',
							multiple: 'multiple',
							style: 'display: none;'
						})) as HTMLInputElement;

						const renderFileList = () => {
							clearNode(fileListWrapper);
							if (attachedFiles.length === 0) {
								append(fileListWrapper, $('div', {
									style: 'color: var(--vscode-descriptionForeground); font-size: 11px; font-style: italic;'
								}, 'No attachments uploaded yet. Click or drop files below.'));
							} else {
								attachedFiles.forEach((f, idx) => {
									const pill = append(fileListWrapper, $('.attachment-pill', {
										style: 'display: flex; align-items: center; gap: 6px; padding: 4px 10px; background: color-mix(in srgb, var(--vscode-foreground) 6%, transparent); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 12%, transparent); border-radius: 14px; font-size: 11px;'
									}));
									const isImg = /\.(png|jpe?g|gif|webp|svg)$/i.test(f.name);
									const isPdf = /\.pdf$/i.test(f.name);
									const iconClass = isImg ? Codicon.fileMedia : isPdf ? Codicon.filePdf : Codicon.file;
									append(pill, $('span' + ThemeIcon.asCSSSelector(iconClass), { style: 'font-size: 12px; color: color-mix(in srgb, #10b981 var(--anyag-dlg-hue), var(--vscode-foreground));' }));
									append(pill, $('span', { style: 'max-width: 140px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;' }, f.name));
									const sizeKb = (f.size / 1024).toFixed(0);
									append(pill, $('span', { style: 'color: var(--vscode-descriptionForeground); font-size: 9.5px;' }, `(${sizeKb} KB)`));
									const removeBtn = append(pill, $('span', { style: 'color: var(--vscode-descriptionForeground); cursor: pointer; font-size: 11px; margin-left: 2px;' }, '\u2715'));
									removeBtn.onclick = (ev) => {
										ev.stopPropagation();
										attachedFiles.splice(idx, 1);
										renderFileList();
									};
								});
							}
						};
						renderFileList();

						const dropZone = append(attachContainer, $('.attachment-drop-target', {
							style: 'display: flex; align-items: center; justify-content: center; gap: 8px; padding: 12px; border-radius: 6px; background: var(--anyag-dlg-sunken); cursor: pointer; transition: all 0.2s;'
						}));
						append(dropZone, $('span' + ThemeIcon.asCSSSelector(Codicon.cloudUpload), { style: 'font-size: 16px; color: color-mix(in srgb, #10b981 var(--anyag-dlg-hue), var(--vscode-foreground));' }));
						append(dropZone, $('span', { style: 'font-size: 11px; opacity: 0.8;' }, 'Click to browse or drop images, PDFs, files here'));

						const handleFiles = (files: FileList | null) => {
							if (!files) { return; }
							for (let i = 0; i < files.length; i++) {
								const file = files[i];
								const reader = new FileReader();
								reader.onload = () => {
									attachedFiles.push({
										name: file.name,
										size: file.size,
										dataUrl: reader.result as string
									});
									renderFileList();
								};
								reader.readAsDataURL(file);
							}
						};

						fileInput.onchange = () => {
							handleFiles(fileInput.files);
							fileInput.value = '';
						};

						dropZone.onclick = () => fileInput.click();

						dropZone.ondragover = (e) => {
							e.preventDefault();
							e.stopPropagation();
							dropZone.style.background = 'rgba(16, 185, 129, 0.15)';
						};
						dropZone.ondragleave = () => {
							dropZone.style.background = 'var(--anyag-dlg-sunken)';
						};
						dropZone.ondrop = (e) => {
							e.preventDefault();
							e.stopPropagation();
							dropZone.style.background = 'var(--anyag-dlg-sunken)';
							if (e.dataTransfer?.files) {
								handleFiles(e.dataTransfer.files);
							}
						};

						fieldParts.set(attachContainer, { getAttachedFiles: () => attachedFiles });
					} else if (field.type === 'button_group') {
						const buttonsList: IActionButton[] = (field.buttons && Array.isArray(field.buttons) && field.buttons.length > 0)
							? field.buttons
							: [
								{ id: 'btn_1', label: 'Approve', color: '#10b981', targetStatus: 'Done' },
								{ id: 'btn_2', label: 'Reject', color: '#ef4444', targetStatus: 'Blocked' }
							];

						const btnGroupContainer = append(fieldGroup, $('.action-buttons-group-row.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 4px 0;'
						}));
						registerFieldControl(btnGroupContainer);

						let selectedActionLabel = '';
						let selectedTargetStatus = '';
						fieldParts.set(btnGroupContainer, {
							getSelectedAction: () => selectedActionLabel,
							getSelectedTargetStatus: () => selectedTargetStatus
						});

						const renderButtons = () => {
							clearNode(btnGroupContainer);
							buttonsList.forEach(btn => {
								const btnColor = btn.color || '#3b82f6';
								const isSelected = selectedActionLabel === btn.label;
								const b = append(btnGroupContainer, $('button.ticket-action-transition-btn', {
									type: 'button',
									style: `--btn-accent-color: ${btnColor}; ${isSelected ? `background: color-mix(in srgb, ${btnColor} 26%, transparent); border-color: ${btnColor}; color: var(--anyag-dlg-strong); box-shadow: 0 0 0 1px ${btnColor};` : ''}`,
									title: btn.targetStatus ? `Action: '${btn.label}' (Transitions to '${btn.targetStatus}')` : `Action: '${btn.label}'`
								}));

								append(b, $('span.action-btn-text', {}, btn.label));

								b.onclick = (e) => {
									e.preventDefault();
									e.stopPropagation();
									if (selectedActionLabel === btn.label) {
										selectedActionLabel = '';
										selectedTargetStatus = '';
									} else {
										selectedActionLabel = btn.label;
										selectedTargetStatus = btn.targetStatus || '';
									}
									renderButtons();
								};
							});
						};
						renderButtons();
					} else if (field.type === 'number') {
						const numWrapper = append(fieldGroup, $('div', {
							style: 'display: flex; align-items: center; gap: 8px;'
						}));
						registerFieldControl(append(numWrapper, $('input.monaco-inputbox.custom-field-input', {
							type: 'number',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							...(typeof field.min === 'number' ? { min: String(field.min), 'data-min': String(field.min) } : {}),
							...(typeof field.max === 'number' ? { max: String(field.max), 'data-max': String(field.max) } : {}),
							...(typeof field.precision === 'number' ? { 'data-precision': String(field.precision) } : {}),
							step: (field.precision !== undefined && field.precision > 0) ? (1 / Math.pow(10, field.precision)).toString() : 'any',
							placeholder: field.precision !== undefined && field.precision > 0 ? (0).toFixed(field.precision) : '0',
							style: 'flex: 1; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
						})));
						if (field.unit) {
							append(numWrapper, $('span.number-unit-badge', {
								style: 'font-size: 11px; padding: 5px 8px; border-radius: 4px; background: rgba(234, 179, 8, 0.15); color: color-mix(in srgb, #facc15 var(--anyag-dlg-hue), var(--vscode-foreground)); border: 1px solid rgba(234, 179, 8, 0.3); font-weight: 600;'
							}, field.unit));
						}
					} else if (field.type === 'browser') {
						const browserBox = append(fieldGroup, $('.browser-field-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 8px; border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 25%, transparent); background: color-mix(in srgb, var(--vscode-textLink-foreground) 3%, transparent); border-radius: 8px; padding: 10px 12px;'
						}));
						registerFieldControl(browserBox);

						const urlRow = append(browserBox, $('div', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
						append(urlRow, $('label', { style: 'font-size: 10.5px; opacity: 0.8; font-weight: 500;' }, 'Target URL:'));

						const urlInputWrapper = append(urlRow, $('div', { style: 'position: relative; width: 100%;' }));
						const urlDisplayEl = append(urlInputWrapper, $('div.prompt-tokenized-display', {
							style: 'display: flex; align-items: center; min-height: 29px; padding: 5px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); cursor: text; white-space: pre; overflow-x: auto; box-sizing: border-box; font-family: var(--vscode-editor-font-family, monospace);'
						}));
						const urlInput = append(urlInputWrapper, $('input.monaco-inputbox.browser-url-input', {
							placeholder: 'https://example.com...',
							value: field.defaultUrl || '',
							style: 'display: none; width: 100%; min-height: 29px; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 65%, transparent); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; font-family: var(--vscode-editor-font-family, monospace); outline: none;'
						})) as HTMLInputElement;

						const renderUrlTokenized = () => {
							const text = urlInput.value || '';
							clearNode(urlDisplayEl);
							if (!text) {
								append(urlDisplayEl, $('span', { style: 'color: var(--vscode-descriptionForeground); font-style: italic;' }, urlInput.placeholder));
								return;
							}
							const tokenRegex = /(\{\{[^{}\n]+\}\}|\{[^{}\n]+\}|@[a-zA-Z0-9_\-\u4e00-\u9fa5]+)/g;
							let lastIdx = 0;
							let match: RegExpExecArray | null;
							while ((match = tokenRegex.exec(text)) !== null) {
								if (match.index > lastIdx) {
									append(urlDisplayEl, $('span', {}, text.slice(lastIdx, match.index)));
								}
								const fullMatch = match[0];
								const cleanTokenName = fullMatch.startsWith('{{') && fullMatch.endsWith('}}')
									? fullMatch.slice(2, -2).trim()
									: (fullMatch.startsWith('{') && fullMatch.endsWith('}') ? fullMatch.slice(1, -1).trim() : fullMatch.slice(1).trim());
								if (cleanTokenName) {
									const pill = append(urlDisplayEl, $('span.prompt-token-pill', {
										title: `Reference: ${cleanTokenName}`,
										style: 'display: inline-flex; align-items: center; gap: 4px; padding: 1px 7px; margin: 0 1px; border-radius: 4px; font-size: 11px; font-weight: 600; background: color-mix(in srgb, var(--vscode-textLink-foreground) 8%, transparent); color: var(--vscode-textLink-foreground); border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 40%, transparent); vertical-align: baseline; user-select: none;'
									}));
									append(pill, $('span' + ThemeIcon.asCSSSelector(Codicon.link), { style: 'font-size: 10px;' }));
									append(pill, $('span', {}, cleanTokenName));
								} else {
									append(urlDisplayEl, $('span', {}, fullMatch));
								}
								lastIdx = tokenRegex.lastIndex;
							}
							if (lastIdx < text.length) {
								append(urlDisplayEl, $('span', {}, text.slice(lastIdx)));
							}
						};

						urlDisplayEl.onclick = () => {
							urlDisplayEl.style.display = 'none';
							urlInput.style.display = 'block';
							urlInput.focus();
						};
						urlInput.onblur = () => {
							urlInput.style.display = 'none';
							urlDisplayEl.style.display = 'flex';
							renderUrlTokenized();
						};
						urlInput.onkeydown = (ev) => {
							if (ev.key === 'Enter') {
								ev.preventDefault();
								urlInput.blur();
							}
						};
						renderUrlTokenized();

						// Credentials are set in the template and used at run time; the new ticket stores none. Only the
						// names are shown, with values always masked.
						const credNames = maskBrowserCredentials(field.credentials).map(c => c.key);
						if (credNames.length > 0) {
							const credsNote = 'Credentials are set in the template';
							const credsSection = append(browserBox, $('div', {
								title: credsNote,
								style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 2px; padding-top: 6px; border-top: 1px solid color-mix(in srgb, var(--vscode-foreground) 6%, transparent);'
							}));
							append(credsSection, $('span', { style: 'font-size: 10.5px; font-weight: 600; color: color-mix(in srgb, #a78bfa var(--anyag-dlg-hue), var(--vscode-foreground));' }, 'Credentials:'));
							for (const name of credNames) {
								append(credsSection, $('span', {
									style: 'font-size: 10.5px; padding: 1px 6px; border-radius: 3px; background: var(--anyag-dlg-sunken); border: 1px solid color-mix(in srgb, var(--vscode-foreground) 10%, transparent); font-family: var(--vscode-editor-font-family, monospace);'
								}, `${name} = ${MASKED_SECRET}`));
							}
							append(credsSection, $('span', { style: 'color: var(--vscode-descriptionForeground); font-size: 10px; font-style: italic;' }, credsNote));
						}

						fieldParts.set(browserBox, {
							getBrowserData: () => ({
								url: urlInput.value.trim(),
								credentials: [],
								content: field.defaultContent || '',
								lastFetched: field.defaultContent ? 'Initialized from Schema' : ''
							})
						});
					} else if (field.type === 'prompt') {
						const promptBox = append(fieldGroup, $('.prompt-field-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(59, 130, 246, 0.25); background: rgba(59, 130, 246, 0.04); border-radius: 8px; padding: 10px 12px;'
						}));
						registerFieldControl(promptBox);

						const targetDesc = `Model: ${field.targetModel || resolveDefaultModelId(field.targetProvider, 'gemini-2.5-flash')}`;

						const topRow = append(promptBox, $('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px;' }));
						append(topRow, $('span', { style: 'font-size: 10.5px; font-weight: 600; color: color-mix(in srgb, #60a5fa var(--anyag-dlg-hue), var(--vscode-foreground));' }, `AI Instruction (${targetDesc})`));

						const preInjectedText = field.defaultContent || '';
						const isPreInjectedVisible = Boolean(field.promptPreInjectedVisible);

						if (isPreInjectedVisible) {
							const preInjectedContainer = append(promptBox, $('div', {
								style: 'display: flex; flex-direction: column; gap: 5px; padding: 8px 10px; border-radius: 6px; background: rgba(59, 130, 246, 0.05); border: 1px solid rgba(59, 130, 246, 0.22);'
							}));
							const preHeader = append(preInjectedContainer, $('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 6px;' }));
							append(preHeader, $('span', { style: 'font-size: 10.5px; font-weight: 600; color: color-mix(in srgb, #60a5fa var(--anyag-dlg-hue), var(--vscode-foreground));' }, 'Pre-Injected Prompt (Template Instruction):'));
							const preTextarea = append(preInjectedContainer, $('textarea.monaco-inputbox', {
								readonly: 'readonly',
								rows: 5,
								style: 'width: 100%; min-height: 118px; padding: 8px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; line-height: 1.45; resize: vertical; opacity: 0.9;'
							})) as HTMLTextAreaElement;
							preTextarea.value = preInjectedText;
						}

						const userInputContainer = append(promptBox, $('div', {
							style: 'display: flex; flex-direction: column; gap: 4px;'
						}));
						append(userInputContainer, $('span', { style: 'font-size: 10.5px; font-weight: 600; color: color-mix(in srgb, #60a5fa var(--anyag-dlg-hue), var(--vscode-foreground));' }, 'User Prompt / Instructions:'));

						const promptTextarea = append(userInputContainer, $('textarea.monaco-inputbox.prompt-text-input', {
							placeholder: 'Enter your prompt or custom instructions here...',
							rows: 5,
							style: 'width: 100%; min-height: 118px; padding: 8px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; line-height: 1.45; resize: vertical;'
						})) as HTMLTextAreaElement;
						promptTextarea.value = field.defaultUserPrompt || '';

						const getPromptData = () => {
							const userPromptVal = promptTextarea.value.trim();
							const preTrimmed = preInjectedText.trim();
							const combinedPrompt = (preTrimmed && userPromptVal)
								? `${preTrimmed}\n\n--- User Prompt / Instructions ---\n${userPromptVal}`
								: (preTrimmed || userPromptVal);
							return {
								userPrompt: userPromptVal,
								preInjectedPrompt: preInjectedText,
								prompt: combinedPrompt,
								targetProvider: field.targetProvider || (field.targetModel ? '' : (getGlobalDefaultModel()?.providerId || '')),
								targetModel: field.targetModel || resolveDefaultModelId(field.targetProvider, 'gemini-2.5-flash'),
								output: '',
								lastExecuted: ''
							};
						};
						fieldParts.set(promptBox, { getPromptData });
					} else if (field.type === 'tts') {
						const ttsBox = append(fieldGroup, $('.tts-field-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(236, 72, 153, 0.25); background: rgba(236, 72, 153, 0.04); border-radius: 8px; padding: 10px 12px;'
						}));
						registerFieldControl(ttsBox);

						const topRow = append(ttsBox, $('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px;' }));
						append(topRow, $('span', { style: 'font-size: 10.5px; font-weight: 600; color: color-mix(in srgb, #f472b6 var(--anyag-dlg-hue), var(--vscode-foreground));' }, `1. Speech Synthesis Text (Sent to AI Model Only · ${ttsModelLabel(field.targetModel)} · ${(field.ttsFormat || 'mp3').toUpperCase()})`));

						const ttsTextarea = append(ttsBox, $('textarea.monaco-inputbox.tts-text-input', {
							placeholder: 'Pure listening text sent to the AI model to synthesize into speech (hidden in ticket view)...',
							rows: 2,
							style: 'width: 100%; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid rgba(236, 72, 153, 0.3); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; line-height: 1.4; font-family: inherit;'
						})) as HTMLTextAreaElement;
						ttsTextarea.value = field.defaultContent || '';

						const displayRow = append(ttsBox, $('div', { style: 'display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-top: 2px;' }));
						append(displayRow, $('span', { style: 'font-size: 10.5px; opacity: 0.9; font-weight: 600; color: var(--vscode-textLink-foreground);' }, '2. Display Text (Shown to Human Reader in Ticket · With Vocabulary Notes)'));

						const ttsDisplayTextarea = append(ttsBox, $('textarea.monaco-inputbox.tts-display-text-input', {
							placeholder: 'Annotated text shown to the human reader in the ticket (e.g. vocabulary notes not sent to the AI model)...',
							rows: 3,
							style: 'width: 100%; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid color-mix(in srgb, var(--vscode-textLink-foreground) 30%, transparent); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; line-height: 1.4; font-family: inherit;'
						})) as HTMLTextAreaElement;
						ttsDisplayTextarea.value = field.ttsDisplayText || '';

						const getTtsData = () => ({
							text: ttsTextarea.value.trim(),
							displayText: ttsDisplayTextarea.value.trim(),
							targetCredentialId: field.targetCredentialId || '',
							targetProvider: field.targetProvider || 'gemini',
							targetModel: field.targetModel || '',
							ttsFormat: field.ttsFormat || 'mp3',
							ttsVoice: field.ttsVoice || (field.targetModel ? 'Kore' : ''),
							ttsLanguage: field.ttsLanguage || '',
							ttsAutoPlay: Boolean(field.ttsAutoPlay),
							audioFileName: '',
							audioRelativePath: '',
							lastGenerated: '',
							lastSynthesizedText: ''
						});
						fieldParts.set(ttsBox, { getTtsData });
					} else if (field.type === 'python') {
						const pyBox = append(fieldGroup, $('.python-field-container.custom-field-input', {
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(234, 179, 8, 0.25); background: rgba(234, 179, 8, 0.04); border-radius: 8px; padding: 10px 12px;'
						}));
						registerFieldControl(pyBox);
						const pyTextarea = append(pyBox, $('textarea.monaco-inputbox.python-code-input', {
							placeholder: '# Python source code...',
							rows: 4,
							style: 'width: 100%; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; font-family: var(--vscode-editor-font-family, monospace); line-height: 1.4;'
						})) as HTMLTextAreaElement;
						const pyField: ILegacyPythonField = field;
						const initialPyCode = pyField.pythonCode || pyField.code || field.defaultContent || '';
						pyTextarea.value = initialPyCode;
						pyTextarea.onkeydown = (e) => {
							if (isCommentKeybinding(e)) {
								e.preventDefault();
								e.stopPropagation();
								togglePythonComment(pyTextarea);
							}
						};
						const getPythonData = () => ({
							code: pyTextarea.value || initialPyCode,
							pythonPath: pyField.pythonPath || '',
							pythonEnvMode: pyField.pythonEnvMode || 'existing',
							pythonLocked: Boolean(pyField.pythonLocked),
							externalScripts: Array.isArray(field.externalScripts) ? field.externalScripts : (Array.isArray(pyField.pythonExternalScripts) ? pyField.pythonExternalScripts : []),
							output: '',
							logs: '',
							lastExecuted: ''
						});
						fieldParts.set(pyBox, { getPythonData });
					} else if (field.type === 'parameters') {
						const paramsList: Array<IParameterDefinition & { type?: string }> = Array.isArray(field.parameters) ? field.parameters : [];
						if (paramsList.length === 0) {
							fieldGroup.remove();
						} else {
							const paramBox = append(fieldGroup, $('.parameters-field-container.custom-field-input', {
								'data-field-id': field.id,
								'data-field-label': field.label,
								'data-field-type': field.type,
								style: 'display: flex; flex-direction: column; gap: 8px; border: 1px solid rgba(168, 85, 247, 0.25); background: rgba(168, 85, 247, 0.04); border-radius: 8px; padding: 10px 12px;'
							}));
							registerFieldControl(paramBox);
							const paramInputsMap: Record<string, HTMLInputElement | HTMLSelectElement> = {};
							for (const p of paramsList) {
								const pKey = (p.name || p.id || '').trim();
								if (!pKey) { continue; }
								const pRow = append(paramBox, $('div', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
								const pLabelRow = append(pRow, $('div', { style: 'display: flex; align-items: center; gap: 6px;' }));
								append(pLabelRow, $('label', { style: 'font-size: 11px; font-weight: 600; color: color-mix(in srgb, #c084fc var(--anyag-dlg-hue), var(--vscode-foreground)); font-family: var(--vscode-editor-font-family, monospace);' }, `${pKey}:`));
								append(pLabelRow, $('span', {
									style: 'font-size: 9.5px; font-family: var(--vscode-editor-font-family, monospace); font-weight: 600; color: color-mix(in srgb, #c084fc var(--anyag-dlg-hue), var(--vscode-foreground)); background: rgba(168, 85, 247, 0.14); border: 1px solid rgba(168, 85, 247, 0.3); border-radius: 3px; padding: 1px 5px;'
								}, `{{${pKey}}}`));

								const defaultValStr = p.defaultValue !== undefined && p.defaultValue !== null ? String(p.defaultValue) : '';
								if (Array.isArray(p.options) && p.options.length > 0) {
									const pSelect = append(pRow, $('select.monaco-select', {
										style: 'width: 100%; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; cursor: pointer;'
									})) as HTMLSelectElement;
									for (const opt of p.options) {
										const optEl = append(pSelect, $('option', { value: String(opt) }, String(opt))) as HTMLOptionElement;
										if (String(opt) === defaultValStr) {
											optEl.selected = true;
										}
									}
									paramInputsMap[pKey] = pSelect;
								} else {
									const pInput = append(pRow, $('input.monaco-inputbox', {
										type: p.type === 'number' ? 'number' : 'text',
										placeholder: defaultValStr ? `Default: ${defaultValStr}` : `Enter ${pKey}...`,
										value: defaultValStr,
										style: 'width: 100%; padding: 6px 10px; font-size: 11px; border-radius: 4px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box; font-family: var(--vscode-editor-font-family, monospace);'
									})) as HTMLInputElement;
									paramInputsMap[pKey] = pInput;
								}
							}
							const getParametersData = () => {
								const obj: Record<string, unknown> = {};
								for (const [k, inp] of Object.entries(paramInputsMap)) {
									const raw = inp.value;
									const defVal = paramsList.find(p => (p.name || p.id) === k)?.defaultValue;
									const isNonEmpty = raw !== undefined && raw !== null && String(raw).trim() !== '';
									obj[k] = isNonEmpty ? raw : (defVal !== undefined && defVal !== null && String(defVal).trim() !== '' ? defVal : raw);
								}
								return obj;
							};
							fieldParts.set(paramBox, { getParametersData });
						}
					} else if (field.type === 'git' || field.type === 'shell' || field.type === 'output' || field.type === 'table') {
						// Git primitive is managed via gitBox above; Shell is set up on the ticket card (CI-55); Output manifest & Data Table are hydrated from schema
						fieldGroup.remove();
					} else {
						registerFieldControl(append(fieldGroup, $('input.monaco-inputbox.custom-field-input', {
							type: 'text',
							'data-field-id': field.id,
							'data-field-label': field.label,
							'data-field-type': field.type,
							style: 'width: 100%; padding: 7px 12px; font-size: 11.5px; border-radius: 6px; border: 1px solid var(--vscode-input-border, var(--vscode-widget-border, rgba(128,128,128,0.35))); background: var(--vscode-input-background); color: var(--vscode-input-foreground); box-sizing: border-box;'
						})));
					}
				}
				if (customFieldsBox.children.length === 0) {
					customFieldsBox.style.display = 'none';
				}
			} else {
				clearNode(customFieldsBox);
				customFieldControls = [];
				customFieldsBox.style.display = 'none';
			}

			await updateValidation();
		};

		// Initial render and refresh
		initLocationSelector().then(() => renderTypeGrid()).then(() => {
			refreshNameAndBadge();
		});

		codeInput.oninput = () => {
			refreshNameAndBadge();
		};

		nameInput.oninput = () => {
			updateValidation();
		};

		titleInput.oninput = () => {
			updateValidation();
		};

		submitBtn.onclick = async () => {
			const name = nameInput.value.trim();
			if (!name) {
				this.notificationService.warn('Please enter a valid entity name.');
				return;
			}

			if (selectedType !== 'folder' && selectedType !== 'file') {
				const titleVal = titleInput.value.trim();
				if (!titleVal) {
					this.notificationService.warn('Please enter a Title for this entity.');
					titleInput.focus();
					return;
				}
			}

			const gitRepoUrl = gitSection.url;
			const gitCancellation = cloning.value = new CancellationTokenSource();
			const originalBtnText = submitBtn.textContent;
			const btn = submitBtn as HTMLButtonElement;
			if (gitRepoUrl) {
				btn.disabled = true;
				btn.style.opacity = '0.7';
				btn.textContent = 'Cloning Git Repository & Initializing...';
			}

			try {

				let initialStatusOverride = '';
				const customModules = await this._getCustomModules(targetUri);
				const matchingModule = isFreestyleTicketType(selectedType) ? undefined : customModules.find((m: ICustomModule) => m.id === selectedType || m.name?.toLowerCase() === selectedType.toLowerCase());

				const customMetadata: { [key: string]: string } = {};

				// 1. Pre-populate full template defaults for ALL schema components so no component configuration or code is ever lost
				if (matchingModule && Array.isArray(matchingModule.fields)) {
					for (const f of matchingModule.fields) {
						const fKey = f.label || f.id;
						if (!fKey || f.id === 'title' || f.label?.toLowerCase() === 'title' || f.id === 'description' || f.label?.toLowerCase() === 'description') {
							continue;
						}
						if (f.type === 'parameters' && Array.isArray(f.parameters)) {
							const paramObj: Record<string, unknown> = {};
							for (const p of f.parameters) {
								const pKey = p.name || p.id;
								if (pKey) { paramObj[pKey] = (p.defaultValue !== undefined && p.defaultValue !== null && String(p.defaultValue).trim() !== '') ? p.defaultValue : ''; }
							}
							customMetadata[fKey] = JSON.stringify(paramObj);
						} else if (f.type === 'python') {
							const pyF: ILegacyPythonField = f;
							const codeVal = pyF.pythonCode || pyF.code || f.defaultContent || '';
							customMetadata[fKey] = JSON.stringify({
								code: String(codeVal),
								pythonPath: pyF.pythonPath || '',
								pythonEnvMode: pyF.pythonEnvMode || 'existing',
								pythonLocked: Boolean(pyF.pythonLocked),
								externalScripts: Array.isArray(f.externalScripts) ? f.externalScripts : (Array.isArray(pyF.pythonExternalScripts) ? pyF.pythonExternalScripts : []),
								output: '',
								logs: '',
								lastExecuted: ''
							});
						} else if (f.type === 'http_request') {
							customMetadata[fKey] = JSON.stringify(buildHttpTicketValue(f));
						} else if (f.type === 'table') {
							customMetadata[fKey] = JSON.stringify({
								columns: Array.isArray(f.tableColumns) ? f.tableColumns : [],
								rows: Array.isArray(f.tableRows) ? f.tableRows : [],
								dbEngine: f.tableDbEngine || 'sqlite',
								dbPath: f.tableDbPath || '',
								tableName: f.tableDbTableName || (isServerDatabase(f.tableDbPath) ? '' : fKey.toLowerCase().replace(/[^a-z0-9_]/g, '_')),
								...(f.tableDbTables ? { dbTables: f.tableDbTables } : {}),
								autoSyncDb: Boolean(f.tableAutoSyncDb),
								sqlQuery: f.tableSqlQuery || '',
								sqlOutput: f.debugSqlOutput || ''
							});
						} else if (f.type === 'browser') {
							// The template's credentials are not copied: runs always use the template's
							customMetadata[fKey] = JSON.stringify({
								url: f.defaultUrl || '',
								credentials: [],
								content: f.defaultContent || '',
								lastFetched: ''
							});
						} else if (f.type === 'prompt') {
							customMetadata[fKey] = JSON.stringify({
								targetProvider: f.targetProvider || (f.targetModel ? 'gemini' : resolveDefaultModel({ providerId: 'gemini', modelId: 'gemini-2.5-flash' }).providerId),
								targetModel: f.targetModel || resolveDefaultModelId(f.targetProvider, 'gemini-2.5-flash'),
								targetCredentialId: f.targetCredentialId || '',
								preInjectedPrompt: f.defaultContent || '',
								promptPreInjectedVisible: !!f.promptPreInjectedVisible,
								userPrompt: f.defaultUserPrompt || '',
								userPrompts: Array.isArray(f.defaultUserPrompts) ? f.defaultUserPrompts : (f.defaultUserPrompt ? [f.defaultUserPrompt] : []),
								prompt: f.defaultUserPrompt || f.defaultContent || '',
								output: '',
								lastExecuted: ''
							});
						} else if (f.type === 'tts') {
							customMetadata[fKey] = JSON.stringify({
								text: f.defaultContent || '',
								displayText: f.ttsDisplayText || '',
								ttsShowSpeechTextInTicket: !!f.ttsShowSpeechTextInTicket,
								targetProvider: f.targetProvider || 'gemini',
								targetModel: f.targetModel || '',
								targetCredentialId: f.targetCredentialId || '',
								ttsFormat: f.ttsFormat || 'mp3',
								ttsVoice: f.ttsVoice || (f.targetModel ? 'Kore' : ''),
								ttsLanguage: f.ttsLanguage || '',
								ttsAutoPlay: !!f.ttsAutoPlay
							});
						} else if (f.type === 'media_player') {
							customMetadata[fKey] = JSON.stringify({
								mediaFilePath: f.mediaFilePath || '',
								mediaFileName: f.mediaFileName || '',
								mediaKind: f.mediaKind || 'audio',
								mediaMimeType: f.mediaMimeType || '',
								mediaPlaybackRate: typeof f.mediaPlaybackRate === 'number' ? f.mediaPlaybackRate : 1.0,
								mediaAutoPlay: !!f.mediaAutoPlay
							});
						} else if (f.type === 'voice_note') {
							const clips = Array.isArray(f.voiceClips) ? f.voiceClips : [];
							customMetadata[fKey] = JSON.stringify({
								voiceClips: clips,
								voiceTranscript: f.voiceTranscript || clips.map(c => (c?.transcript || '').trim()).filter(Boolean).join('\n\n'),
								voiceAutoTranscribe: f.voiceAutoTranscribe !== false,
								voicePlaybackRate: typeof f.voicePlaybackRate === 'number' ? f.voicePlaybackRate : 1.0
							});
						} else if (f.type === 'ssh') {
							customMetadata[fKey] = JSON.stringify(buildSshTicketValue(f));
						} else if (f.defaultContent !== undefined && f.defaultContent !== '') {
							customMetadata[fKey] = String(f.defaultContent);
						}
					}
				}

				// 2. Apply interactive overrides from dialog input controls
				const allPendingFieldAttachments: Array<{ name: string; size: number; dataUrl?: string }> = [];
				customFieldControls.forEach(inputEl => {
					const fieldLabel = inputEl.getAttribute('data-field-label');
					const parts = fieldParts.get(inputEl);
					if (fieldLabel) {
						if (isHTMLInputElement(inputEl) && inputEl.getAttribute('data-field-type') === 'number') {
							const numCheck = normalizeNumberFieldValue(numberFieldRulesFromAttributes(n => inputEl.getAttribute(n), fieldLabel), inputEl.value);
							if (!numCheck.ok) {
								throw new Error(numCheck.error);
							}
							customMetadata[fieldLabel] = numCheck.value;
							return;
						}
						if (isHTMLInputElement(inputEl) && inputEl.type === 'checkbox') {
							customMetadata[fieldLabel] = inputEl.checked ? 'true' : 'false';
						} else if (inputEl.classList.contains('multiselect-container')) {
							const checked = (parts?.checkboxes || []).filter(cb => cb.checked).map(cb => cb.value);
							customMetadata[fieldLabel] = checked.join(', ');
						} else if (inputEl.classList.contains('range-container')) {
							const startVal = parts?.rangeStart?.value || '';
							const endVal = parts?.rangeEnd?.value || '';
							if (startVal || endVal) {
								customMetadata[fieldLabel] = `${startVal} ~ ${endVal}`;
							}
						} else if (inputEl.classList.contains('dynamic-list-container')) {
							const itemCards = parts?.listCards || [];
							const items: Array<Record<string, string | number>> = [];
							itemCards.forEach((card, idx) => {
								const itemObj: Record<string, string | number> = { _index: idx + 1 };
								const titleInput = card.titleInput;
								if (titleInput && titleInput.value.trim()) {
									itemObj._title = titleInput.value.trim();
								}
								card.subInputs.forEach(subEl => {
									const subLabel = subEl.getAttribute('data-subfield-label');
									if (subLabel) {
										if (isHTMLInputElement(subEl) && subEl.type === 'checkbox') {
											itemObj[subLabel] = subEl.checked ? 'true' : 'false';
										} else if (subEl.classList.contains('range-container')) {
											const subParts = fieldParts.get(subEl);
											const startVal = subParts?.rangeStart?.value || '';
											const endVal = subParts?.rangeEnd?.value || '';
											itemObj[subLabel] = (startVal || endVal) ? `${startVal} ~ ${endVal}` : '';
										} else {
											itemObj[subLabel] = (subEl as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value || '';
										}
									}
								});
								items.push(itemObj);
							});
							if (items.length > 0) {
								customMetadata[fieldLabel] = JSON.stringify(items);
							}
						} else if (inputEl.classList.contains('attachment-field-container')) {
							const getFiles = parts?.getAttachedFiles;
							const filesList: Array<{ name: string; size: number; dataUrl?: string }> = getFiles ? getFiles() : [];
							if (filesList.length > 0) {
								customMetadata[fieldLabel] = JSON.stringify(filesList.map(f => ({ name: f.name, size: f.size })));
								filesList.forEach(f => {
									allPendingFieldAttachments.push(f);
								});
							}
						} else if (inputEl.classList.contains('action-buttons-group-row')) {
							const getAction = parts?.getSelectedAction;
							const chosenAction = getAction ? getAction() : '';
							if (chosenAction) {
								customMetadata[fieldLabel] = chosenAction;
							}
							const getTargetStatus = parts?.getSelectedTargetStatus;
							const targetSt = getTargetStatus ? getTargetStatus() : '';
							if (targetSt) {
								initialStatusOverride = targetSt;
							}
						} else if (inputEl.classList.contains('browser-field-container')) {
							const getBData = parts?.getBrowserData;
							const bData = getBData ? getBData() : undefined;
							if (bData && (bData.url || (bData.credentials && bData.credentials.length > 0))) {
								customMetadata[fieldLabel] = JSON.stringify(bData);
							}
						} else if (inputEl.classList.contains('prompt-field-container')) {
							const getPData = parts?.getPromptData;
							const pData = getPData ? getPData() : undefined;
							if (pData) {
								customMetadata[fieldLabel] = JSON.stringify(pData);
							}
						} else if (inputEl.classList.contains('tts-field-container')) {
							const getTData = parts?.getTtsData;
							const tData = getTData ? getTData() : undefined;
							if (tData) {
								customMetadata[fieldLabel] = JSON.stringify(tData);
							}
						} else if (inputEl.classList.contains('python-field-container')) {
							const getPyData = parts?.getPythonData;
							const pyData = getPyData ? getPyData() : undefined;
							if (pyData && pyData.code && pyData.code.trim()) {
								customMetadata[fieldLabel] = JSON.stringify(pyData);
							}
						} else if (inputEl.classList.contains('parameters-field-container')) {
							const getParamsData = parts?.getParametersData;
							const paramsData = getParamsData ? getParamsData() : undefined;
							if (paramsData && Object.keys(paramsData).length > 0) {
								customMetadata[fieldLabel] = JSON.stringify(paramsData);
							}
						} else {
							const rawVal = (inputEl as HTMLInputElement).value;
							if (rawVal !== undefined && String(rawVal).trim() !== '') {
								customMetadata[fieldLabel] = String(rawVal);
							}
						}
					}
				});

				if (matchingModule) {
					// 1. Resolve workspace root URI
					let wsRootUri = targetUri;
					while (wsRootUri.path !== '/' && wsRootUri.path !== '.') {
						if (await this.fileService.exists(URI.joinPath(wsRootUri, '.agents')) ||
							await this.fileService.exists(URI.joinPath(wsRootUri, 'workspace.md')) ||
							await this.fileService.exists(URI.joinPath(wsRootUri, 'ticket.md'))) {
							break;
						}
						const parent = dirname(wsRootUri);
						if (parent.path === wsRootUri.path) { break; }
						wsRootUri = parent;
					}

					// 2. Materialize the template in workspace .agents/entity_type/<type>.yaml. CI-84: only when the workspace
					// has no copy yet (an existing copy is the workspace's template: it changes only when the user agrees)
					const localYamlUri = URI.joinPath(wsRootUri, '.agents', 'entity_type', `${selectedType}.yaml`);
					const anyCopy = await this.fileService.exists(localYamlUri) || await this.fileService.exists(URI.joinPath(wsRootUri, '.agents', 'entity_types', `${selectedType}.yaml`));
					if (!anyCopy) {
						// CI-87: the global template's last saved version, never an unsaved draft of the designer
						const saved: ICustomModule = (await findTemplateLocations(this.fileService, this._getGlobalEntityTypeDir(), wsRootUri, selectedType)).global?.module ?? matchingModule;
						const version = templateVersionOf(saved);
						await this._writeYamlFile(localYamlUri, { ...saved, storageScope: 'workspace', version, basedOnGlobalVersion: saved.basedOnGlobalVersion ?? version, basedOnGlobalHash: saved.basedOnGlobalHash ?? templateContentHash(saved) });
					}
				}

				// CI-95: the new ticket's statuses are its template's (none: the system default)
				const effective = buildTicketStatusInfo(findTemplateForType(customModules, selectedType)?.statuses);
				let requestedInitialStatus = '';
				if (requestedStatus) {
					requestedInitialStatus = findStatusOption(effective.options, requestedStatus)?.status ?? '';
					if (!requestedInitialStatus) {
						this.notificationService.warn(`'${requestedStatus}' is not a status of ${selectedType}; the new item starts in its initial status.`);
					}
				}
				const initialStatus = initialStatusOverride || requestedInitialStatus || effective.initialStatus;

				const wsRootUri = await this.workspacesExplorerService.findWorkspaceRootUri(targetUri);
				const isSubEntity = wsRootUri.path !== targetUri.path;

				// UI-95: creating from a deleted template (the version this workspace still has) is allowed, with a notice
				const deletedStatus = (isFreestyleTicketType(selectedType) || selectedType === 'folder' || selectedType === 'file')
					? undefined
					: await deletedTemplateStatus(this.fileService, this._getGlobalEntityTypeDir(), targetUri, selectedType).catch(() => undefined);

				const createResult = await this.workspacesExplorerService.createResourceUnderWorkspace({
					workspaceUri: wsRootUri,
					targetParentUri: isSubEntity ? targetUri : undefined,
					type: selectedType,
					name,
					title: titleInput.value.trim() || undefined,
					code: codeInput.value.trim() || undefined,
					status: initialStatus,
					priority: selectedPriority,
					agentRulePrompt: ruleInput.value.trim() || undefined,
					ticketPrompt: ruleInput.value.trim() || undefined,
					description: descInput.value.trim() || undefined,
					typeDefinition: (!isFreestyleTicketType(selectedType) && typeDefInput.value.trim() && typeDefInput.value.trim() !== 'Built-in (System)' && typeDefInput.value.trim() !== 'None') ? typeDefInput.value.trim() : undefined,
					typePrompt: typePromptInput.value.trim() || undefined,
					linkTo: selectedLinkTickets.length > 0 ? selectedLinkTickets.join(', ') : undefined,
					attachments: undefined,
					gitRepoUrl: gitRepoUrl || undefined,
					gitBranch: gitSection.branch || undefined,
					gitCancellationToken: gitCancellation.token,
					customMetadata,
					// This dialog is the only place where Freestyle tickets may be created
					allowFreestyle: isFreestyleTicketType(selectedType)
				});

				const createdUri = createResult.uri;

				removeOverlay();
				if (createResult.alreadyExists) {
					this.notificationService.info(`'${name}' already exists in ${targetName}. Opened existing ${selectedType} files.`);
				} else {
					this.notificationService.status(`Created ${selectedType} '${name}' standard files in ${targetName}`, { hideAfter: 3000 });
					// UI-95: the template was deleted from Custom Modules; the version this workspace still has was used
					if (deletedStatus?.kind === 'globalDeleted') {
						this.notificationService.warn(globalDeletedTemplateNotice(matchingModule?.name || deletedStatus.entry.name || selectedType));
					}
				}

				const canonicalParentId = this.getCanonicalId(targetUri);
				const createdFolderUri = dirname(createdUri);
				const canonicalCreatedId = this.getCanonicalId(createdFolderUri);

				this.expandedWorkspaces.add(canonicalParentId);
				this.expandedWorkspaces.add(canonicalCreatedId);
				this.selectedItemId = canonicalCreatedId;

				if (allPendingFieldAttachments.length > 0) {
					try {
						const attachmentsDir = URI.joinPath(createdFolderUri, 'attachments');
						if (!(await this.fileService.exists(attachmentsDir))) {
							await this.fileService.createFolder(attachmentsDir);
						}
						for (const pFile of allPendingFieldAttachments) {
							if (pFile.dataUrl) {
								const base64Data = pFile.dataUrl.split(',')[1] || '';
								if (base64Data) {
									const binaryString = atob(base64Data);
									const bytes = new Uint8Array(binaryString.length);
									for (let i = 0; i < binaryString.length; i++) {
										bytes[i] = binaryString.charCodeAt(i);
									}
									const buf = VSBuffer.wrap(bytes);
									const targetFileUri = URI.joinPath(attachmentsDir, pFile.name);
									await this.fileService.writeFile(targetFileUri, buf);
								}
							}
						}
					} catch (attErr) {
						console.warn('Failed to save some field attachments:', attErr);
					}
				}

				const isCustomEntity = selectedType !== 'file' && selectedType !== 'folder';
				if (isCustomEntity) {
					if (selectedType === 'workflow') {
						await this.editorService.openEditor(new WorkflowEditorInput(createdUri, name), { pinned: true });
					} else {
						const detailInput = new EntityDetailEditorInput(createdUri, name);
						// A new Freestyle ticket has no components yet: open it with the component toolbox shown
						detailInput.openComponentToolbox = isFreestyleTicketType(selectedType) && !createResult.alreadyExists;
						await this.editorService.openEditor(detailInput, { pinned: true });
					}
				} else if (createdUri.path.toLowerCase().endsWith('.md')) {
					await this.commandService.executeCommand('markdown.showPreview', createdUri);
				} else {
					await this.openerService.open(createdUri);
				}
				await this.renderContent();

				if (onSuccess) {
					onSuccess(selectedType, name);
				}
			} catch (err) {
				btn.disabled = false;
				btn.style.opacity = '1';
				btn.textContent = originalBtnText; // (innerHTML is refused by the window: the button stayed as it was)
				if (err instanceof GitReportError) {
					gitSection.showReport(err.report);
					return;
				}
				if (isCancellationError(err)) {
					return;
				}
				this.notificationService.error(`Failed to create entity: ${(err as Error | undefined)?.message || err}`);
			}
		};
	}

	private async _readYamlFile(uri: URI): Promise<unknown> {
		try {
			if (await this.fileService.exists(uri)) {
				const content = await this.fileService.readFile(uri);
				return parseYaml(content.value.toString());
			}
		} catch (e) {
			console.error('Error reading YAML file:', e);
		}
		return null;
	}

	private async _ensureDirExists(dirUri: URI): Promise<void> {
		const parts: URI[] = [];
		let curr = dirUri;
		while (curr.path !== '/' && curr.path !== '\\' && curr.path !== '.') {
			parts.push(curr);
			const parent = dirname(curr);
			if (parent.path === curr.path) { break; }
			curr = parent;
		}
		parts.reverse();
		for (const p of parts) {
			try {
				if (!await this.fileService.exists(p)) {
					await this.fileService.createFolder(p);
				}
			} catch (e) {
				console.error(`Failed to create directory part: ${p.toString()}`, e);
			}
		}
	}

	private async _writeYamlFile(uri: URI, data: unknown): Promise<void> {
		try {
			const parentDir = dirname(uri);
			await this._ensureDirExists(parentDir);
			const yamlContent = stringifyYaml(data);
			await this.fileService.writeFile(uri, VSBuffer.fromString(yamlContent));
		} catch (e) {
			console.error('Error writing YAML file:', e);
			this.notificationService.error(`Failed to write custom module YAML file: ${e}`);
		}
	}

	/** CI-84: the new-ticket picker's hint on a type whose global template is newer than this workspace's copy. */
	private async _addTemplateVersionHint(btn: HTMLElement, targetUri: URI, typeId: string, hints: Map<string, HTMLElement>): Promise<void> {
		try {
			const root = await this.workspacesExplorerService.findWorkspaceRootUri(targetUri);
			const loc = await findTemplateLocations(this.fileService, this._getGlobalEntityTypeDir(), root, typeId);
			const hint = pickerHint(loc.global?.module, loc.workspaceCopy?.module);
			if (!hint || !btn.isConnected) {
				return;
			}
			if (hint.inconsistentNumbers && loc.workspaceCopy) {
				// CI-90: never hidden, but worth a trace (e.g. the global template's version was reset)
				console.warn(inconsistentNumbersWarning(typeId, hint, basedOnGlobalVersionOf(loc.workspaceCopy.module)));
			}
			btn.style.position = 'relative';
			const dot = append(btn, $('span.type-version-hint', {
				title: pickerHintTooltip(hint.globalVersion),
				'aria-label': pickerHintTooltip(hint.globalVersion),
				style: 'position: absolute; top: 3px; right: 4px; width: 7px; height: 7px; border-radius: 50%; background: #38bdf8;'
			}));
			hints.set(typeId, dot);
		} catch { /* no hint */ }
	}

	/** UI-95: the red dot of a deleted template whose saved version this workspace still has. Returns that saved file. */
	private async _addGlobalDeletedMarker(btn: HTMLElement, targetUri: URI, typeId: string, deleted: readonly IDeletedGlobalTemplate[]): Promise<URI | undefined> {
		try {
			if (!findDeletedGlobalTemplate(deleted, typeId)) {
				return undefined;
			}
			const status = await deletedTemplateStatus(this.fileService, this._getGlobalEntityTypeDir(), targetUri, typeId, deleted);
			if (status?.kind !== 'globalDeleted' || !status.workspaceCopy || !btn.isConnected) {
				return undefined;
			}
			btn.style.position = 'relative';
			btn.setAttribute('aria-label', `${btn.getAttribute('aria-label') || typeId}: ${GLOBAL_DELETED_TEMPLATE_TOOLTIP}`);
			append(btn, $('span.type-global-deleted-marker', {
				title: GLOBAL_DELETED_TEMPLATE_TOOLTIP,
				'aria-label': GLOBAL_DELETED_TEMPLATE_TOOLTIP,
				style: 'position: absolute; top: 3px; left: 4px; width: 7px; height: 7px; border-radius: 50%; background: #e5484d; box-shadow: 0 0 0 1px var(--vscode-editorWidget-background, transparent);'
			}));
			return status.workspaceCopy;
		} catch {
			return undefined;
		}
	}

	/** UI-204: "Restore to Custom Modules" (after the inline confirm): puts this workspace's saved version back. True when restored. */
	private async _restoreDeletedTemplate(saved: ICustomModule): Promise<boolean> {
		try {
			await restoreDeletedTemplate(this.fileService, this._getGlobalEntityTypeDir(), saved);
			this.notificationService.info(`"${saved.name || saved.id}" v${templateVersionOf(saved)} is back in Custom Modules.`);
			return true;
		} catch (err) {
			this.notificationService.error(`Could not restore "${saved.name || saved.id}". Original error: ${err instanceof Error ? err.message : String(err)}`);
			return false;
		}
	}

	/** CI-84: the compare / merge panel of the new-ticket picker (manual creation only). */
	private async _runTemplateVersionUpgrade(targetUri: URI, typeId: string): Promise<string> {
		try {
			const root = await this.workspacesExplorerService.findWorkspaceRootUri(targetUri);
			const allRoots = (await this.workspacesExplorerService.getWorkspaces()).map(w => w.uri);
			const result = await runPickerTemplateUpgrade({ fileService: this.fileService, notificationService: this.notificationService, globalTemplateDir: this._getGlobalEntityTypeDir(), allRoots }, root, typeId, input => showTemplateMergePanel(input, this.element));
			return result.outcome;
		} catch (err) {
			this.notificationService.error(`Could not update the template: ${err instanceof Error ? err.message : String(err)}`);
			return 'cancel';
		}
	}

	private _getGlobalEntityTypeDir(): URI {
		return getAnyAgentGlobalFolders(this._storageService, this.environmentService.userHome).entityType;
	}

	private async _getCustomModules(workspaceUri: URI): Promise<ICustomModule[]> {
		try {
			return await this.customModulesService.getCustomModules(workspaceUri);
		} catch (e) {
			console.error('Error in _getCustomModules via customModulesService:', e);
			return [];
		}
	}

	/** Shows the Custom Modules view in the side bar and focuses it (UI-205). */
	private async _showCustomModulesView(): Promise<void> {
		try {
			await this.viewsService.openView(CustomModulesViewPaneId, true);
		} catch (e) {
			this.notificationService.error(`Could not open Custom Modules. Original error: ${e instanceof Error ? e.message : String(e)}`);
		}
	}

	private async _resolveFileUri(baseUri: URI, name: string): Promise<URI> {
		const agentsDir = URI.joinPath(baseUri, '.agents');
		const pathInAgents = URI.joinPath(agentsDir, name);
		if (await this.fileService.exists(pathInAgents)) {
			return pathInAgents;
		}
		const pathInRoot = URI.joinPath(baseUri, name);
		if (await this.fileService.exists(pathInRoot)) {
			return pathInRoot;
		}
		return pathInAgents;
	}

	/** Reads a file; ticket files with their field references resolved (CI-51). */
	private async _safeReadFile(uri: URI | undefined): Promise<string> {
		if (uri && await this.fileService.exists(uri)) {
			try {
				return await readTicketFileResolved(this.fileService, uri);
			} catch { }
		}
		return '';
	}

	private _parseMetadata(content: string): { [key: string]: string } {
		const metadata: { [key: string]: string } = {};
		const lines = (content || '').split(/\r?\n/);
		for (const line of lines) {
			const match = line.match(/^\s*-\s*\*\*([^*]+)\*\*:\s*(.*)$/);
			if (match) {
				const key = match[1].trim();
				const val = match[2].trim().replace(/^[`'"]+|[`'"]+$/g, '');
				metadata[key] = val;
			}
		}
		return metadata;
	}

	private _extractEntityTitleAndSummary(meta: { [key: string]: string }, readmeContent: string, fallbackName: string): { title: string; summary: string } {
		let title = meta['Title'] || meta['Entity Name'] || '';
		// UI-46: the stored Description has `<br>` line breaks; a summary is one line
		let summary = meta['Description'] ? ticketDescriptionOneLine(decodeTicketDescription(meta['Description'])) : (meta['Summary'] || '');

		if (!summary && readmeContent) {
			const lines = readmeContent.split(/\r?\n/);
			const readmeDescription = (readTicketReadmeDescription(readmeContent) ?? '').trim();
			if (readmeDescription && readmeDescription !== 'None') {
				summary = ticketDescriptionOneLine(readmeDescription).replace(/^[`'"]+|[`'"]+$/g, '');
			}
			if (!summary) {
				for (const line of lines) {
					const trimmed = line.trim();
					if (trimmed && !trimmed.startsWith('#') && !trimmed.startsWith('-') && !trimmed.startsWith('*') && !trimmed.startsWith('`') && !trimmed.startsWith('---')) {
						summary = trimmed;
						break;
					}
				}
			}
		}

		if (!title || title === fallbackName || title === meta['Ticket ID']) {
			if (summary) {
				title = summary;
				summary = '';
			} else {
				title = fallbackName.replace(/[_-]+/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
			}
		}

		if (summary.length > 80) {
			summary = summary.substring(0, 77) + '...';
		}

		return { title, summary };
	}

	private async _loadAllAvailableTickets(): Promise<Array<{ id: string; code: string; title: string; summary: string; type: string; workspaceId: string; workspaceName: string; uri: string }>> {
		const result: Array<{ id: string; code: string; title: string; summary: string; type: string; workspaceId: string; workspaceName: string; uri: string }> = [];
		try {
			const workspaces = await this.workspacesExplorerService.getWorkspaces();

			for (const ws of workspaces) {
				const wsTargetBase = ws.uri.path.endsWith('.code-workspace') ? dirname(ws.uri) : ws.uri;
				const wsName = ws.name || wsTargetBase.path.split('/').filter(Boolean).pop() || 'Workspace';

				// 1. Check workspace root ticket
				const wsTicketUri = await this._resolveFileUri(wsTargetBase, 'ticket.md');
				const wsReadmeUri = await this._resolveFileUri(wsTargetBase, 'README.md');
				if (wsTicketUri && (await this.fileService.exists(wsTicketUri))) {
					const content = await this._safeReadFile(wsTicketUri);
					const readmeContent = await this._safeReadFile(wsReadmeUri);
					const meta = this._parseMetadata(content);
					const tId = meta['Ticket ID'] || meta['Entity ID'] || ws.name;
					const rawCode = meta['Ticket Code'] || meta['Entity Code'] || meta['Code'];
					const tCode = (rawCode && rawCode !== 'None') ? rawCode : tId;
					const { title: tTitle, summary: tSummary } = this._extractEntityTitleAndSummary(meta, readmeContent, ws.name);
					const tType = meta['Ticket Type'] || meta['Entity Type'] || 'workspace';
					if (tId && !result.some(r => r.id === tId)) {
						result.push({
							id: tId,
							code: tCode,
							title: tTitle,
							summary: tSummary,
							type: tType,
							workspaceId: meta['Workspace ID'] || ws.name,
							workspaceName: wsName,
							uri: wsTargetBase.toString()
						});
					}
				}

				// 2. Scan children of workspace
				const children = await this.workspacesExplorerService.scanWorkspaceChildren(ws.uri);
				for (const child of children) {
					if (child.type === 'file') { continue; }
					const childTicketUri = await this._resolveFileUri(child.uri, 'ticket.md');
					const childReadmeUri = await this._resolveFileUri(child.uri, 'README.md');
					if (childTicketUri && (await this.fileService.exists(childTicketUri))) {
						const content = await this._safeReadFile(childTicketUri);
						const readmeContent = await this._safeReadFile(childReadmeUri);
						const meta = this._parseMetadata(content);
						const tId = meta['Ticket ID'] || meta['Entity ID'] || child.name;
						const rawCode = meta['Ticket Code'] || meta['Entity Code'] || meta['Code'];
						const tCode = (rawCode && rawCode !== 'None') ? rawCode : tId;
						const { title: tTitle, summary: tSummary } = this._extractEntityTitleAndSummary(meta, readmeContent, child.name);
						const tType = meta['Ticket Type'] || meta['Entity Type'] || child.type || 'task';
						if (tId && !result.some(r => r.id === tId)) {
							result.push({
								id: tId,
								code: tCode,
								title: tTitle,
								summary: tSummary,
								type: tType,
								workspaceId: meta['Workspace ID'] || ws.name,
								workspaceName: wsName,
								uri: child.uri.toString()
							});
						}
					}
				}
			}
		} catch (err) {
			console.error('Failed to load available tickets for linking:', err);
		}
		return result;
	}
}

