/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, Dimension, getActiveElement, isHTMLElement } from '../../../../base/browser/dom.js';
import { drawKeeping } from '../../workspacesExplorer/browser/keepBoard.js';
import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { appendTicketIdChip, appendTicketLabelChips, appendTicketResultMarker, appendTicketRunningChip, appendTicketStatusChip, appendTicketTypeIcon, resolveTicketTypeVisual } from '../../workspacesExplorer/browser/ticketRowVisuals.js';
import { ITicketRunActivityService, liveRunChipInput, ticketRunKey } from '../common/ticketRunActivity.js';
import { describeTicketFailure } from '../../workspacesExplorer/common/ticketFailure.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { describeRunCheckResult, describeRunCount, describeRunOutcome, IExternalTicket, IRunCheckResult, IRunPlanEntry, IRunTreeNode, IRunWithChildrenItem, RunSummaryTone } from '../common/ticketRunWithChildren.js';
import { RunEntryState, RunWithChildrenEditorInput, RunWithChildrenSession } from './runWithChildrenEditorInput.js';

/**
 * UI-48: the "Run Ticket and Its Children" tab. Rows look like the Workspaces tree (type icon in its colour, title,
 * label chips, test-result marker, status chip, ID chip, indentation, collapsible), each with a tri-state checkbox in
 * front (unchecking a ticket unchecks its sub-tree). Then "Also needed (dependencies outside this tree)", the numbered
 * planned order, "N tickets will run" and Run / Cancel. While running, every row shows its live state and the top
 * shows the progress ("Running 3 of 7: …") with Stop; at the end, the summary. Clicking a row's title or ID opens the
 * ticket. UI-49: after a run the Status chip is the main signal; next to it the run outcome in neutral words ("Run
 * succeeded", "Run failed at "<card>"", "Waiting for a person", "Stopped", "Not run") and, only for a ticket with Check
 * cards, the Check result ("Checks passed (2/2)" / "Check failed: <name>"). Nothing says "passed" for a ticket without
 * Checks. Keyboard: Tab through the controls, Up / Down between rows, Left / Right collapse / expand, Space checks.
 */

const STYLE = `
.anyag-rwc { height: 100%; overflow: auto; box-sizing: border-box; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-size: 12px; }
.anyag-rwc-content { max-width: 920px; margin: 0 auto; padding: 18px 20px 0; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; min-height: 100%; container-type: inline-size; }
.anyag-rwc-header { display: flex; align-items: center; gap: 8px; min-width: 0; }
.anyag-rwc-header .codicon { font-size: 18px; color: var(--vscode-testing-runAction, var(--vscode-charts-green, #22c55e)); flex-shrink: 0; }
.anyag-rwc-title { font-size: 15px; font-weight: 600; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.anyag-rwc-desc { color: var(--vscode-descriptionForeground); line-height: 1.5; margin-top: -6px; }
.anyag-rwc-banner { display: flex; align-items: center; gap: 8px; padding: 8px 10px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.3)); background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.06)); min-width: 0; }
.anyag-rwc-banner.ok { border-color: color-mix(in srgb, var(--vscode-testing-iconPassed, #22c55e) 55%, transparent); }
.anyag-rwc-banner.neutral { border-color: var(--vscode-widget-border, rgba(128, 128, 128, 0.45)); }
.anyag-rwc-banner.warn { border-color: color-mix(in srgb, var(--vscode-editorWarning-foreground, #f59e0b) 60%, transparent); }
.anyag-rwc-banner.err { border-color: color-mix(in srgb, var(--vscode-errorForeground, #f87171) 60%, transparent); }
.anyag-rwc-banner-text { flex: 1 1 auto; min-width: 0; line-height: 1.45; overflow-wrap: anywhere; }
.anyag-rwc-bar { height: 3px; border-radius: 2px; background: rgba(128, 128, 128, 0.2); overflow: hidden; margin-top: 5px; }
.anyag-rwc-bar > div { height: 100%; background: var(--vscode-progressBar-background, #0e70c0); transition: width 0.2s; }
.anyag-rwc-section { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.anyag-rwc-section-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); display: flex; align-items: center; gap: 6px; }
.anyag-rwc-list { display: flex; flex-direction: column; gap: 1px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.22)); border-radius: 6px; padding: 4px; min-width: 0; }
.anyag-rwc-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 3px 6px; border-radius: 4px; min-width: 0; min-height: 22px; }
.anyag-rwc-row:hover { background: var(--vscode-list-hoverBackground); }
.anyag-rwc-row:focus-within { background: var(--vscode-list-inactiveSelectionBackground, var(--vscode-list-hoverBackground)); }
.anyag-rwc-row.greyed .anyag-rwc-left > :not(.anyag-rwc-chevron):not(.anyag-rwc-check) { opacity: 0.6; }
.anyag-rwc-row.state-running { background: color-mix(in srgb, var(--vscode-progressBar-background, #0e70c0) 12%, transparent); }
.anyag-rwc-left { display: flex; align-items: center; gap: 6px; flex: 1 1 auto; min-width: 0; overflow: hidden; }
.anyag-rwc-right { display: flex; align-items: center; gap: 5px; flex-shrink: 0; }
.anyag-rwc-chevron { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; margin: 0; border: none; background: none; color: inherit; opacity: 0.65; cursor: pointer; border-radius: 3px; flex-shrink: 0; font-size: 11px; }
.anyag-rwc-chevron:hover { opacity: 1; background: var(--vscode-toolbar-hoverBackground); }
.anyag-rwc-spacer { display: inline-block; width: 16px; flex-shrink: 0; }
.anyag-rwc-check { margin: 0; flex-shrink: 0; width: 13px; height: 13px; accent-color: var(--vscode-button-background); cursor: pointer; }
.anyag-rwc-check:disabled { cursor: default; }
.anyag-rwc-link { padding: 0; margin: 0; border: none; background: none; color: inherit; font: inherit; font-size: 12px; cursor: pointer; text-align: left; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 0 1 auto; border-radius: 3px; }
.anyag-rwc-link:hover { text-decoration: underline; color: var(--vscode-textLink-activeForeground, var(--vscode-textLink-foreground)); }
button.ticket-id-chip { border: none; cursor: pointer; font-family: inherit; }
button.ticket-id-chip:hover { filter: brightness(1.15); text-decoration: underline; }
.anyag-rwc-link:focus-visible, .anyag-rwc-chevron:focus-visible, button.ticket-id-chip:focus-visible, .anyag-rwc-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.anyag-rwc-tag { flex-shrink: 0; font-size: 9.5px; line-height: 13px; padding: 0 5px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.4)); color: var(--vscode-descriptionForeground); white-space: nowrap; }
.anyag-rwc-tag.wait { color: var(--vscode-editorWarning-foreground, #d97706); border-color: color-mix(in srgb, var(--vscode-editorWarning-foreground, #d97706) 45%, transparent); }
.anyag-rwc-state { display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; white-space: nowrap; flex-shrink: 0; }
.anyag-rwc-state .codicon { font-size: 12px; }
.anyag-rwc-state.queued, .anyag-rwc-state.cancelled { color: var(--vscode-descriptionForeground); }
.anyag-rwc-state.running { color: var(--vscode-progressBar-background, #0e70c0); }
.anyag-rwc-state.succeeded { color: var(--vscode-foreground); }
.anyag-rwc-state.stopped { color: var(--vscode-descriptionForeground); }
.anyag-rwc-checks { display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; white-space: nowrap; flex-shrink: 0; padding: 0 5px; border-radius: 6px; border: 1px solid currentColor; line-height: 14px; }
.anyag-rwc-checks .codicon { font-size: 11px; }
.anyag-rwc-checks.passed { color: var(--vscode-testing-iconPassed, #22c55e); }
.anyag-rwc-checks.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-rwc-checks.partial { color: var(--vscode-descriptionForeground); }
.anyag-rwc-state.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-rwc-state.waiting { color: var(--vscode-editorWarning-foreground, #d97706); }
.anyag-rwc-num { flex-shrink: 0; min-width: 18px; text-align: right; font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); }
.anyag-rwc-note { font-size: 11px; color: var(--vscode-descriptionForeground); padding: 0 6px 3px 52px; overflow-wrap: anywhere; }
.anyag-rwc-empty { color: var(--vscode-descriptionForeground); padding: 4px 6px; }
.anyag-rwc-footer { position: sticky; bottom: 0; margin-top: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 10px 0 14px; border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); background: var(--vscode-editor-background); }
.anyag-rwc-total { font-weight: 600; flex: 1 1 auto; min-width: 0; }
.anyag-rwc-btn { display: inline-flex; align-items: center; gap: 5px; padding: 4px 14px; border-radius: 4px; cursor: pointer; font-size: 12px; font-family: inherit; line-height: 18px; border: 1px solid var(--vscode-button-border, transparent); }
.anyag-rwc-btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.anyag-rwc-btn.primary:hover:not(:disabled) { background: var(--vscode-button-hoverBackground); }
.anyag-rwc-btn.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.anyag-rwc-btn.secondary:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-rwc-btn:disabled { opacity: 0.5; cursor: default; }
@container (max-width: 560px) {
	.anyag-rwc-row .ticket-label-chips, .anyag-rwc-state-text { display: none !important; }
}
@container (max-width: 400px) {
	.anyag-rwc-row .ticket-status-chip, .anyag-rwc-row .ticket-running-chip, .anyag-rwc-tag { display: none !important; }
}
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

/** UI-49: neutral words for how a run went (a ticket that is not a test does not "pass"). */
const STATE_VISUALS: { readonly [s in RunEntryState]: { readonly icon: ThemeIcon; readonly text: string } } = {
	queued: { icon: Codicon.history, text: 'Queued' },
	running: { icon: ThemeIcon.modify(Codicon.loading, 'spin'), text: 'Running' },
	succeeded: { icon: Codicon.check, text: 'Run succeeded' },
	failed: { icon: Codicon.error, text: 'Run failed' },
	waiting: { icon: Codicon.person, text: 'Waiting for a person' },
	stopped: { icon: Codicon.debugStop, text: 'Stopped' },
	cancelled: { icon: Codicon.circleSlash, text: 'Not run' }
};

const TONE_VISUALS: { readonly [t in RunSummaryTone]: { readonly cls: string; readonly icon: ThemeIcon; readonly color: string } } = {
	success: { cls: 'ok', icon: Codicon.passFilled, color: 'var(--vscode-testing-iconPassed, #22c55e)' },
	neutral: { cls: 'neutral', icon: Codicon.info, color: 'var(--vscode-descriptionForeground)' },
	warning: { cls: 'warn', icon: Codicon.warning, color: 'var(--vscode-editorWarning-foreground, #d97706)' },
	error: { cls: 'err', icon: Codicon.error, color: 'var(--vscode-errorForeground, #f14c4c)' }
};

/** What a row draws (a tree node, an external dependency or a planned entry). */
interface IRowTicket {
	readonly id: string;
	readonly folder: string;
	readonly title?: string;
	readonly status?: string;
	readonly type?: string;
	readonly labels?: readonly string[];
	readonly removed?: boolean;
	readonly waitsForPerson?: boolean;
}

export class RunWithChildrenEditor extends EditorPane {
	static readonly ID = 'workbench.editor.anyagentRunWithChildren';

	private _root!: HTMLElement;
	private _content!: HTMLElement;
	private _session: RunWithChildrenSession | undefined;
	private readonly _inputDisposables = this._register(new DisposableStore());
	/** Info of every ticket the rows show, by folder (planned entries carry only the ID and folder). */
	private _infoByFolder = new Map<string, IRowTicket>();

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IEditorService private readonly _editorService: IEditorService,
		@IWorkspacesExplorerService private readonly _workspacesExplorerService: IWorkspacesExplorerService,
		@ITicketRunActivityService private readonly _runActivityService: ITicketRunActivityService
	) {
		super(RunWithChildrenEditor.ID, group, telemetryService, themeService, storageService);
		// UI-50: a ticket of this tab that runs (from here or anywhere else) shows the Running chip instead of its status
		this._register(this._runActivityService.onDidChangeRunState(e => {
			if (this._session && [...this._infoByFolder.keys()].some(f => ticketRunKey(f) === e.ticketUri)) {
				this._render();
			}
		}));
	}

	protected override createEditor(parent: HTMLElement): void {
		ensureStyle();
		this._root = append(parent, $('div.anyag-rwc'));
		this._content = append(this._root, $('div.anyag-rwc-content'));
	}

	override async setInput(input: RunWithChildrenEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this._inputDisposables.clear();
		this._session = input.session;
		this._inputDisposables.add(input.session.onDidChange(() => this._render()));
		this._render();
	}

	override clearInput(): void {
		this._inputDisposables.clear();
		this._session = undefined;
		clearNode(this._content);
		super.clearInput();
	}

	override focus(): void {
		super.focus();
		const focusables = [...collectFocusables(this._content).values()].filter(el => !(el as HTMLButtonElement).disabled);
		const target = focusables.find(el => el.classList.contains('anyag-rwc-btn') && el.classList.contains('primary')) ?? focusables.find(el => el.classList.contains('anyag-rwc-check'));
		target?.focus();
	}

	override layout(dimension: Dimension): void {
		this._root.style.width = `${dimension.width}px`;
		this._root.style.height = `${dimension.height}px`;
	}

	// ---------------------------------------------------------------------------------------------------------------

	private _render(): void {
		const session = this._session;
		if (!session) {
			return;
		}
		// keep the focus across re-renders (UI-265: what did not change stays the very element it is)
		const active = getActiveElement();
		const focusKey = isHTMLElement(active) && this._content.contains(active) ? active.getAttribute('data-focus-key') : null;

		const { prepared } = session.data;
		this._infoByFolder = new Map();
		const remember = (t: IRowTicket) => this._infoByFolder.set(t.folder, t);
		const visitInfo = (n: IRunTreeNode) => { remember(n); n.children.forEach(visitInfo); };
		visitInfo(prepared.tree);
		prepared.infoById.forEach(remember);

		drawKeeping(this._content, next => this._draw(next, session));
		if (focusKey && getActiveElement() !== active) {
			const el = collectFocusables(this._content).get(focusKey);
			if (el && !(el as HTMLButtonElement).disabled) {
				el.focus();
			}
		}
	}

	private _draw(c: HTMLElement, session: RunWithChildrenSession): void {
		const { prepared } = session.data;
		const header = append(c, $('div.anyag-rwc-header'));
		append(header, $('span' + ThemeIcon.asCSSSelector(Codicon.runAll), { 'aria-hidden': 'true' }));
		append(header, $('h2.anyag-rwc-title', { title: `Run ${session.rootId} and its children` }, `Run ${session.rootId} and its children`));
		append(c, $('div.anyag-rwc-desc', undefined, session.phase === 'confirm'
			? 'Choose the tickets to run. Children run before their parent and a dependency before the ticket that depends on it. A failing ticket does not stop the others; a ticket that waits for a person is left waiting.'
			: 'Children run before their parent and a dependency before the ticket that depends on it. Click a ticket to open it.'));

		this._renderBanner(c, session);

		const confirming = session.phase === 'confirm';
		// Tickets
		const treeSection = append(c, $('div.anyag-rwc-section'));
		append(treeSection, $('div.anyag-rwc-section-title', { id: 'anyag-rwc-tickets-title' }, 'Tickets'));
		const treeList = append(treeSection, $('div.anyag-rwc-list.anyag-rwc-tree', { role: 'tree', 'aria-labelledby': 'anyag-rwc-tickets-title' }));
		const visit = (n: IRunTreeNode, depth: number) => {
			const children = [...n.children].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true }));
			const expanded = !session.collapsed.has(n.folder);
			this._renderRow(treeList, session, n, depth, { hasChildren: children.length > 0, expanded, confirming });
			if (expanded) {
				children.forEach(ch => visit(ch, depth + 1));
			}
		};
		visit(prepared.tree, 0);

		// Also needed
		const externals: readonly IExternalTicket[] = session.selection.externals;
		if (externals.length > 0) {
			const extSection = append(c, $('div.anyag-rwc-section'));
			append(extSection, $('div.anyag-rwc-section-title', { id: 'anyag-rwc-ext-title' }, 'Also needed (dependencies outside this tree)'));
			const extList = append(extSection, $('div.anyag-rwc-list.anyag-rwc-externals', { role: 'group', 'aria-labelledby': 'anyag-rwc-ext-title' }));
			externals.forEach(e => this._renderRow(extList, session, e, 0, { hasChildren: false, expanded: false, confirming }));
		}

		// Planned order
		const plan = session.runningPlan ?? session.selection.plan();
		const orderSection = append(c, $('div.anyag-rwc-section'));
		append(orderSection, $('div.anyag-rwc-section-title', { id: 'anyag-rwc-order-title' }, 'Planned order'));
		const orderList = append(orderSection, $('ol.anyag-rwc-list.anyag-rwc-order', { 'aria-labelledby': 'anyag-rwc-order-title', style: 'margin: 0; list-style: none;' }));
		if (plan.order.length === 0) {
			append(orderList, $('li.anyag-rwc-empty', undefined, 'Nothing selected has runnable cards.'));
		}
		plan.order.forEach((e, i) => this._renderOrderRow(orderList, session, e, i));

		// Footer
		const footer = append(c, $('div.anyag-rwc-footer'));
		const doneRuns = session.phase === 'done' ? plan.order.filter((_, i) => session.entryState(i) !== 'cancelled').length : 0;
		const totalText = session.phase === 'confirm' ? describeRunCount(plan)
			: session.phase === 'running' ? `${session.doneCount} of ${plan.order.length} run${plan.order.length === 1 ? '' : 's'} finished`
				: `${doneRuns} of ${plan.order.length} run${plan.order.length === 1 ? '' : 's'} done`;
		append(footer, $('span.anyag-rwc-total', { 'aria-live': 'polite' }, totalText));
		const button = (label: string, primary: boolean, icon: ThemeIcon | undefined, tooltip: string, onClick: () => void, disabled = false) => {
			const b = append(footer, $<HTMLButtonElement>(`button.anyag-rwc-btn.${primary ? 'primary' : 'secondary'}`, { type: 'button', title: tooltip, 'data-focus-key': `btn:${label}` }));
			if (icon) {
				append(b, $('span' + ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true' }));
			}
			append(b, $('span', undefined, label));
			b.disabled = disabled;
			b.onclick = onClick;
			return b;
		};
		if (session.phase === 'confirm') {
			button('Cancel', false, undefined, 'Close this tab without running anything', () => this._close());
			button('Run', true, Codicon.play, 'Run the selected tickets in the planned order (recorded as run by User)', () => { void session.run(); }, plan.order.length === 0);
		} else if (session.phase === 'running') {
			button('Stop', false, Codicon.debugStop, 'Stop the current ticket; the tickets after it do not run', () => session.stop(), session.stopRequested);
		} else {
			button('Close', false, undefined, 'Close this tab', () => this._close());
			button('Run Again', true, Codicon.debugRerun, 'Back to the selection to run again', () => session.reset(session.data));
		}
	}

	private _renderBanner(c: HTMLElement, session: RunWithChildrenSession): void {
		if (session.phase === 'confirm') {
			return;
		}
		const plan = session.runningPlan;
		if (session.phase === 'running') {
			const banner = append(c, $('div.anyag-rwc-banner.anyag-rwc-progress', { role: 'status', 'aria-live': 'polite' }));
			append(banner, $('span' + ThemeIcon.asCSSSelector(ThemeIcon.modify(Codicon.loading, 'spin')), { style: 'color: var(--vscode-progressBar-background, #0e70c0); flex-shrink: 0;', 'aria-hidden': 'true' }));
			const text = append(banner, $('div.anyag-rwc-banner-text'));
			append(text, $('div.anyag-rwc-progress-text', undefined, session.progressText || ''));
			const total = plan?.order.length || 1;
			const bar = append(text, $('div.anyag-rwc-bar', { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(total), 'aria-valuenow': String(session.doneCount) }));
			append(bar, $('div', { style: `width: ${Math.round(100 * session.doneCount / total)}%;` }));
			return;
		}
		const tone = session.summaryTone ?? 'neutral';
		const v = TONE_VISUALS[tone];
		const banner = append(c, $(`div.anyag-rwc-banner.anyag-rwc-summary.${v.cls}`, { role: 'status', 'aria-live': 'polite', 'data-tone': tone }));
		append(banner, $('span' + ThemeIcon.asCSSSelector(v.icon), { style: `color: ${v.color}; flex-shrink: 0; align-self: flex-start; margin-top: 1px;`, 'aria-hidden': 'true' }));
		append(banner, $('div.anyag-rwc-banner-text.anyag-rwc-summary-text', undefined, session.error ? `Run Ticket and Its Children failed: ${session.error}` : session.summaryText || ''));
	}

	private _renderRow(list: HTMLElement, session: RunWithChildrenSession, t: IRowTicket, depth: number, opts: { hasChildren: boolean; expanded: boolean; confirming: boolean }): void {
		const model = session.selection;
		const key = t.folder;
		const selectable = model.isSelectable(key) && !t.removed;
		const state = model.state(key);
		const greyed = !!t.removed;
		const runState = session.ticketState(key);
		const inTree = list.classList.contains('anyag-rwc-tree');
		const row = append(list, $(`div.anyag-rwc-row${greyed ? '.greyed' : ''}${runState ? `.state-${runState}` : ''}`, {
			'data-ticket-id': t.id,
			'data-key': key,
			...(inTree ? { role: 'treeitem', 'aria-level': String(depth + 1), ...(opts.hasChildren ? { 'aria-expanded': String(opts.expanded) } : {}) } : {}),
			style: `padding-left: ${6 + depth * 14}px;`
		}));
		const left = append(row, $('div.anyag-rwc-left'));
		if (opts.hasChildren) {
			const chev = append(left, $<HTMLButtonElement>('button.anyag-rwc-chevron' + ThemeIcon.asCSSSelector(opts.expanded ? Codicon.chevronDown : Codicon.chevronRight), {
				type: 'button', title: opts.expanded ? 'Collapse' : 'Expand', 'aria-label': `${opts.expanded ? 'Collapse' : 'Expand'} ${t.id}`, tabindex: '-1', 'data-focus-key': `chev:${key}`
			}));
			chev.onclick = () => session.toggleCollapsed(key);
		} else if (inTree) {
			append(left, $('span.anyag-rwc-spacer'));
		}
		const box = append(left, $<HTMLInputElement>('input.anyag-rwc-check', { type: 'checkbox', 'aria-label': `Select ${t.id}${t.title ? ` ${t.title}` : ''}`, 'data-key': key, 'data-focus-key': `check:${key}` }));
		box.checked = state !== 'unchecked';
		box.indeterminate = state === 'mixed';
		box.disabled = !selectable || !opts.confirming;
		box.title = !selectable ? 'Removed tickets never run' : !opts.confirming ? 'The selection is fixed while running' : state === 'mixed' ? 'Part of this ticket\'s sub-tree is not selected' : 'Unchecking a ticket unchecks everything below it';
		box.onchange = () => session.toggle(key);
		box.onkeydown = e => this._onRowKey(e, session, key, opts);

		const visual = resolveTicketTypeVisual(t.type, session.data.customModulesMap);
		appendTicketTypeIcon(left, visual).title = visual.badgeText;
		const link = append(left, $<HTMLButtonElement>('button.anyag-rwc-link', { type: 'button', title: `Open ${t.id}${t.title ? ` ${t.title}` : ''}`, 'data-focus-key': `link:${key}` }, t.title || t.id));
		link.onclick = () => this._openTicket(t);
		const uri = URI.parse(t.folder);
		const failure = this._workspacesExplorerService.peekTicketFailure(uri);
		appendTicketResultMarker(left, failure ? describeTicketFailure(failure) : undefined, failure ? undefined : this._workspacesExplorerService.peekTicketCheckRun(uri));
		appendTicketLabelChips(left, t.labels ?? [], session.data.labels);

		const right = append(row, $('div.anyag-rwc-right'));
		if (t.waitsForPerson) {
			append(right, $('span.anyag-rwc-tag.wait', { title: 'Its run stops at a Button Group until someone clicks; the others go on' }, 'waits for a person'));
		}
		if (t.removed) {
			append(right, $('span.anyag-rwc-tag', { title: 'Removed tickets never run' }, 'Removed'));
		}
		// UI-49: the Status first (the main signal), then how the run went, then the Check result (tickets with Checks)
		const live = this._runActivityService.getLiveRun(key);
		if (live) {
			appendTicketRunningChip(right, liveRunChipInput(live));
		} else {
			this._appendStatusChip(right, session.statusAfter(key) ?? t.status, t.folder);
		}
		if (runState && !(live && runState === 'running')) {
			const item = session.lastItem(key);
			this._appendState(right, runState, runState === 'running' || runState === 'queued' ? undefined : item, this._stateTooltip(session, key));
			this._appendChecks(right, runState === 'running' || runState === 'queued' ? undefined : item?.checks);
		}
		this._appendIdChip(right, t, visual);
	}

	private _renderOrderRow(list: HTMLElement, session: RunWithChildrenSession, e: IRunPlanEntry, index: number): void {
		const t = this._infoByFolder.get(e.folder) ?? { id: e.id, folder: e.folder };
		const running = session.phase !== 'confirm';
		const state = running ? session.entryState(index) : undefined;
		const li = append(list, $(`li.anyag-rwc-order-item`, { 'data-keep': `${e.folder}#${e.pass}`, 'data-ticket-id': e.id, 'data-pass': String(e.pass), 'data-index': String(index + 1) }));
		const row = append(li, $(`div.anyag-rwc-row${state ? `.state-${state}` : ''}`));
		const left = append(row, $('div.anyag-rwc-left'));
		append(left, $('span.anyag-rwc-num', { 'aria-hidden': 'true' }, `${index + 1}.`));
		const visual = resolveTicketTypeVisual(t.type, session.data.customModulesMap);
		appendTicketTypeIcon(left, visual).title = visual.badgeText;
		this._appendIdChip(left, t, visual);
		const link = append(left, $<HTMLButtonElement>('button.anyag-rwc-link', { type: 'button', title: `Open ${t.id}${t.title ? ` ${t.title}` : ''}`, 'data-focus-key': `order:${index}` }, t.title || t.id));
		link.onclick = () => this._openTicket(t);
		const right = append(row, $('div.anyag-rwc-right'));
		if (e.external) {
			append(right, $('span.anyag-rwc-tag', { title: 'A dependency outside this tree' }, 'outside this tree'));
		}
		if (e.pass === 2) {
			append(right, $('span.anyag-rwc-tag', { title: 'This ticket runs twice (a cycle); this is its second run' }, 'second run'));
		}
		if (e.waitsForPerson) {
			append(right, $('span.anyag-rwc-tag.wait', { title: 'Its run stops at a Button Group until someone clicks; the others go on' }, 'waits for a person'));
		}
		if (state) {
			const item = session.entryItem(index);
			this._appendStatusChip(right, item?.statusAfter, e.folder);
			this._appendState(right, state, item, this._itemTooltip(session, index));
			this._appendChecks(right, item?.checks);
		}
		if (e.note) {
			append(li, $('div.anyag-rwc-note', undefined, e.note));
		}
	}

	private _appendState(container: HTMLElement, state: RunEntryState, item: IRunWithChildrenItem | undefined, tooltip: string | undefined): void {
		const v = STATE_VISUALS[state];
		const text = item && state !== 'queued' && state !== 'running' ? describeRunOutcome(item) : v.text;
		const el = append(container, $(`span.anyag-rwc-state.${state}`, { title: tooltip || text, 'data-state': state }));
		// inline: some codicons (pass-filled, error…) carry their own colour rules
		append(el, $('span' + ThemeIcon.asCSSSelector(v.icon), { 'aria-hidden': 'true', style: 'color: inherit;' }));
		append(el, $('span.anyag-rwc-state-text', undefined, text));
	}

	/** UI-49: "Checks passed (2/2)" / "Check failed: <name>", only for a ticket with Check cards. */
	private _appendChecks(container: HTMLElement, checks: IRunCheckResult | undefined): void {
		if (!checks) {
			return;
		}
		const kind = checks.failed !== undefined ? 'failed' : checks.total > 0 && checks.passed >= checks.total ? 'passed' : 'partial';
		const text = describeRunCheckResult(checks);
		const el = append(container, $(`span.anyag-rwc-checks.${kind}`, { title: `Check cards of this ticket: ${text}`, 'data-checks': kind }));
		const icon = kind === 'passed' ? Codicon.passFilled : kind === 'failed' ? Codicon.error : Codicon.circleLargeOutline;
		append(el, $('span' + ThemeIcon.asCSSSelector(icon), { 'aria-hidden': 'true', style: 'color: inherit;' }));
		append(el, $('span.anyag-rwc-state-text', undefined, text));
	}

	/** Colored by the status category (UI-60); CI-95: the category comes from the ticket's own template. */
	private _appendStatusChip(container: HTMLElement, status: string | undefined, folder: string): void {
		if (!status) {
			return;
		}
		const info = this._session?.data.statusInfos?.get(folder);
		appendTicketStatusChip(container, status, info?.getCategory(status) ?? 'Todo');
	}

	private _appendIdChip(container: HTMLElement, t: IRowTicket, visual: ReturnType<typeof resolveTicketTypeVisual>): void {
		const chip = appendTicketIdChip(container, visual, t.id);
		// a real button (keyboard): the same chip, clickable like the tree row
		const btn = $<HTMLButtonElement>('button.ticket-id-chip', { type: 'button', style: chip.getAttribute('style') || '', title: `Open ${t.id} · Type: ${visual.badgeText}`, 'data-focus-key': `id:${t.folder}:${container.className}` }, t.id);
		btn.onclick = () => this._openTicket(t);
		chip.replaceWith(btn);
	}

	private _stateTooltip(session: RunWithChildrenSession, folder: string): string | undefined {
		const plan = session.runningPlan;
		if (!plan) {
			return undefined;
		}
		const lines: string[] = [];
		plan.order.forEach((e, i) => {
			if (e.folder === folder) {
				lines.push(`${i + 1}. ${this._itemTooltip(session, i)}`);
			}
		});
		return lines.join('\n');
	}

	private _itemTooltip(session: RunWithChildrenSession, index: number): string {
		const state = session.entryState(index);
		const item = session.entryItem(index);
		let text = item && state !== 'queued' && state !== 'running' ? describeRunOutcome(item) : STATE_VISUALS[state].text;
		if (item?.outcome === 'failed' && item.error) {
			text += `: ${item.error}`;
		} else if (item?.outcome === 'waiting' && item.waitingAt) {
			text += ` at "${item.waitingAt}"`;
		}
		if (item?.checks) {
			text += `. ${describeRunCheckResult(item.checks)}`;
		}
		if (item?.statusAfter) {
			text += ` (now ${item.statusAfter})`;
		}
		return text;
	}

	/** Up / Down: previous / next row; Left / Right: collapse / expand (Left on a leaf goes to its parent). */
	private _onRowKey(e: KeyboardEvent, session: RunWithChildrenSession, key: string, opts: { hasChildren: boolean; expanded: boolean }): void {
		const boxes = [...collectFocusables(this._content).values()].filter(el => el.classList.contains('anyag-rwc-check'));
		const at = boxes.findIndex(b => b.getAttribute('data-key') === key);
		const focusAt = (i: number) => {
			const b = boxes[Math.max(0, Math.min(boxes.length - 1, i))];
			b?.focus();
		};
		if (e.key === 'ArrowDown') {
			e.preventDefault();
			focusAt(at + 1);
		} else if (e.key === 'ArrowUp') {
			e.preventDefault();
			focusAt(at - 1);
		} else if (e.key === 'ArrowRight' && opts.hasChildren && !opts.expanded) {
			e.preventDefault();
			session.toggleCollapsed(key);
		} else if (e.key === 'ArrowLeft' && opts.hasChildren && opts.expanded) {
			e.preventDefault();
			session.toggleCollapsed(key);
		} else if (e.key === 'Enter') {
			e.preventDefault();
			const t = this._infoByFolder.get(key);
			if (t) {
				this._openTicket(t);
			}
		}
	}

	private _openTicket(t: IRowTicket): void {
		const uri = URI.parse(t.folder);
		const name = uri.path.split('/').filter(Boolean).pop() || t.id;
		void this._editorService.openEditor(new EntityDetailEditorInput(uri, name), { pinned: true });
	}

	private _close(): void {
		if (this.input) {
			void this.group.closeEditor(this.input);
		}
	}
}

/** The elements with a `data-focus-key` under `root`, by key, in document order. */
function collectFocusables(root: HTMLElement): Map<string, HTMLElement> {
	const found = new Map<string, HTMLElement>();
	const walk = (el: Element) => {
		if (isHTMLElement(el)) {
			const k = el.getAttribute('data-focus-key');
			if (k) {
				found.set(k, el);
			}
		}
		for (const child of Array.from(el.children)) {
			walk(child);
		}
	};
	walk(root);
	return found;
}
