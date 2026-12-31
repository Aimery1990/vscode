/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentStopReason, describeStopReason } from '../../aiAgent/common/agentLoop.js';
import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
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
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { EntityDetailEditorInput } from '../../workspacesExplorer/browser/entityDetailEditorInput.js';
import { ITicketRunActivityService } from '../common/ticketRunActivity.js';
import { describeRunRecordBy, describeRunRecordChecks, describeRunRecordOutcome, formatAbsoluteRunTime, formatRunDuration, IRunNodeDetail, IRunStepDetail, isRunInProgress, ITicketRunDetails, ITicketRunRecord, RUN_DETAIL_TEXT_LIMIT, RUN_DETAIL_TRUNCATION_TEXT, runRecordDurationMs, RunStepStatus } from '../common/ticketRunHistory.js';
import { WorkflowEditorInput } from './workflowEditorInput.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { REVEAL_TICKET_COMMAND_ID } from '../../workspacesExplorer/common/ticketReveal.js';
import { describeRunFolder, runFolderNameOf } from '../common/workflowRunFolder.js';

/**
 * UI-51: the read-only record of ONE run ("Run #3 of ANYAG-0202"), like a CI build page: when it ran, who started it,
 * the outcome, the failed step and error, the status before and after, the batch it belonged to (with a link to the
 * run of the ticket "Run … and its children" was started on), and per step its status, duration, output, log tail and
 * Check result (expected vs actual). Workflow runs list their node runs and Sub-Workflow runs.
 */

const runRecordEditorIcon = registerIcon('anyagent-run-record-editor-icon', Codicon.history, 'Icon of a run record tab.');

export class RunRecordEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.anyagentRunRecord';

	private readonly _resource: URI;

	constructor(readonly recordId: string, private readonly _label: string) {
		super();
		this._resource = URI.from({ scheme: 'vscode-anyagent-run-record', path: `/${encodeURIComponent(recordId)}` });
	}

	override get typeId(): string { return RunRecordEditorInput.ID; }
	override get resource(): URI { return this._resource; }
	override getName(): string { return this._label; }
	override getTitle(): string { return this._label; }
	override getIcon(): ThemeIcon { return runRecordEditorIcon; }

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return other instanceof RunRecordEditorInput ? other.recordId === this.recordId : super.matches(other);
	}
}

const STYLE = `
.anyag-runrec { height: 100%; overflow: auto; box-sizing: border-box; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-size: 12px; }
.anyag-runrec-content { max-width: 920px; margin: 0 auto; padding: 18px 20px 28px; box-sizing: border-box; display: flex; flex-direction: column; gap: 14px; }
.anyag-runrec-header { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.anyag-runrec-header > .codicon { font-size: 18px; color: var(--vscode-descriptionForeground); }
.anyag-runrec-title { font-size: 15px; font-weight: 600; margin: 0; }
.anyag-runrec-readonly { font-size: 10.5px; padding: 0 6px; border-radius: 8px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.4)); color: var(--vscode-descriptionForeground); }
.anyag-runrec-grid { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; padding: 10px 12px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); background: var(--vscode-editorWidget-background, rgba(128, 128, 128, 0.05)); }
.anyag-runrec-grid dt { color: var(--vscode-descriptionForeground); }
.anyag-runrec-grid dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
.anyag-runrec-link { padding: 0; border: none; background: none; color: var(--vscode-textLink-foreground); font: inherit; cursor: pointer; text-align: left; }
.anyag-runrec-link:hover { text-decoration: underline; color: var(--vscode-textLink-activeForeground); }
.anyag-runrec-section-title { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); }
.anyag-runrec-note { color: var(--vscode-descriptionForeground); font-size: 11px; }
.anyag-runrec-steps { display: flex; flex-direction: column; gap: 6px; }
.anyag-runrec-step { border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); border-radius: 6px; padding: 7px 10px; display: flex; flex-direction: column; gap: 5px; }
.anyag-runrec-step-head { display: flex; align-items: center; gap: 8px; min-width: 0; }
.anyag-runrec-step-label { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.anyag-runrec-step-type { color: var(--vscode-descriptionForeground); font-size: 11px; }
.anyag-runrec-grow { flex: 1 1 auto; }
.anyag-runrec-status { display: inline-flex; align-items: center; gap: 3px; font-size: 11px; white-space: nowrap; }
.anyag-runrec-status .codicon { font-size: 12px; color: inherit; }
.anyag-runrec-status.success, .anyag-runrec-status.succeeded, .anyag-runrec-status.completed { color: var(--vscode-foreground); }
.anyag-runrec-status.failed { color: var(--vscode-testing-iconFailed, var(--vscode-errorForeground, #f14c4c)); }
.anyag-runrec-status.ignored, .anyag-runrec-status.waiting { color: var(--vscode-editorWarning-foreground, #d97706); }
.anyag-runrec-status.skipped, .anyag-runrec-status.stopped { color: var(--vscode-descriptionForeground); }
.anyag-runrec-status.running { color: var(--vscode-progressBar-background, #0e70c0); }
.anyag-runrec-field-label { font-size: 10.5px; color: var(--vscode-descriptionForeground); display: flex; align-items: center; gap: 6px; }
.anyag-runrec-pre { margin: 0; padding: 6px 8px; border-radius: 4px; background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.1)); font-family: var(--vscode-editor-font-family, monospace); font-size: 11px; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 7.6em; overflow: hidden; }
.anyag-runrec-pre.expanded { max-height: none; }
.anyag-runrec-pre.error { color: var(--vscode-errorForeground, #f14c4c); }
.anyag-runrec-more { padding: 0; border: none; background: none; color: var(--vscode-textLink-foreground); font: inherit; font-size: 10.5px; cursor: pointer; }
.anyag-runrec-check { display: grid; grid-template-columns: max-content 1fr; gap: 2px 10px; font-size: 11px; }
.anyag-runrec-check dt { color: var(--vscode-descriptionForeground); }
.anyag-runrec-check dd { margin: 0; overflow-wrap: anywhere; }
.anyag-runrec-empty { color: var(--vscode-descriptionForeground); }
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

const STEP_STATUS: { readonly [s in RunStepStatus]: { readonly icon: ThemeIcon; readonly text: string } } = {
	success: { icon: Codicon.check, text: 'Success' },
	failed: { icon: Codicon.error, text: 'Failed' },
	ignored: { icon: Codicon.warning, text: 'Failed, error ignored' },
	skipped: { icon: Codicon.circleSlash, text: 'Skipped' }
};

const NODE_STATUS_ICONS: { readonly [s: string]: ThemeIcon } = {
	success: Codicon.check, completed: Codicon.check, failed: Codicon.error, skipped: Codicon.circleSlash, stopped: Codicon.debugStop, running: ThemeIcon.modify(Codicon.loading, 'spin'), waiting_human: Codicon.person
};

export class RunRecordEditor extends EditorPane {
	static readonly ID = 'workbench.editor.anyagentRunRecord';

	private _root!: HTMLElement;
	private _content!: HTMLElement;
	private _recordId: string | undefined;
	private _seq = 0;
	/** What the page shows (UI-265), and where each record was scrolled to. */
	private _look: string | undefined;
	private readonly _places = new Map<string, number>();
	private readonly _inputDisposables = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IEditorService private readonly _editorService: IEditorService,
		@ITicketRunActivityService private readonly _activity: ITicketRunActivityService,
		@ICommandService private readonly _commandService: ICommandService
	) {
		super(RunRecordEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected override createEditor(parent: HTMLElement): void {
		ensureStyle();
		this._root = append(parent, $('div.anyag-runrec'));
		this._content = append(this._root, $('div.anyag-runrec-content'));
	}

	override async setInput(input: RunRecordEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		this._leave();
		this._recordId = input.recordId;
		// a run still in progress: its record fills in when it ends
		this._inputDisposables.add(this._activity.onDidChangeHistory(() => { void this._load(); }));
		await this._load();
		if (this._recordId === input.recordId) {
			this._root.scrollTop = this._places.get(input.recordId) ?? 0;
		}
	}

	override clearInput(): void {
		this._leave();
		super.clearInput();
	}

	private _leave(): void {
		this._inputDisposables.clear();
		if (this._recordId) {
			this._places.set(this._recordId, this._root.scrollTop);
		}
		this._recordId = this._look = undefined;
		clearNode(this._content);
	}

	override layout(dimension: Dimension): void {
		this._root.style.width = `${dimension.width}px`;
		this._root.style.height = `${dimension.height}px`;
	}

	private async _load(): Promise<void> {
		const id = this._recordId;
		if (!id) {
			return;
		}
		const seq = ++this._seq;
		const all = await this._activity.getHistory();
		const record = all.find(r => r.id === id);
		const details = record ? await this._activity.getRunDetails(id) : undefined;
		if (seq !== this._seq) {
			return;
		}
		this._render(record, details, all);
	}

	private _render(r: ITicketRunRecord | undefined, d: ITicketRunDetails | undefined, all: readonly ITicketRunRecord[]): void {
		// UI-265: another run that begins or ends does not touch this page
		const look = JSON.stringify([this._recordId, r, d, r && all.filter(x => x.parentRunId === r.id || x.id === r.parentRunId || r.batchId && x.batchId === r.batchId && x.ticketId === r.batchRootId)]);
		if (look === this._look) {
			return;
		}
		this._look = look;
		drawKeeping(this._content, next => this._draw(next, r, d, all));
	}

	private _draw(c: HTMLElement, r: ITicketRunRecord | undefined, d: ITicketRunDetails | undefined, all: readonly ITicketRunRecord[]): void {
		if (!r) {
			append(c, $('div.anyag-runrec-empty', undefined, 'This run is no longer in the history (it was cleared or is older than what is kept).'));
			return;
		}
		const now = Date.now();
		const header = append(c, $('div.anyag-runrec-header'));
		append(header, $('span' + ThemeIcon.asCSSSelector(Codicon.history), { 'aria-hidden': 'true' }));
		append(header, $('h2.anyag-runrec-title', undefined, `Run #${r.runNumber ?? '?'} of ${r.ticketId}`));
		append(header, $('span.anyag-runrec-readonly', { title: 'A record of what happened; nothing here can be changed or run' }, 'Read-only'));

		const grid = append(c, $('dl.anyag-runrec-grid'));
		const row = (label: string, value: string | HTMLElement | undefined) => {
			if (value === undefined || value === '') {
				return;
			}
			append(grid, $('dt', undefined, label));
			const dd = append(grid, $('dd'));
			if (typeof value === 'string') {
				dd.textContent = value;
			} else {
				append(dd, value);
			}
		};
		const ticketLink = $<HTMLButtonElement>('button.anyag-runrec-link', { type: 'button', title: `Open ${r.ticketId}` }, `${r.ticketId}${r.title ? ` ${r.title}` : ''}`);
		ticketLink.onclick = () => { void this._openTicket(r); };
		row('Ticket', ticketLink);
		row('Type', r.kind === 'workflow' ? 'Workflow run' : r.kind === 'card' ? `Only one card ran: ${r.onlyCard || 'a card'}` : r.type || 'Ticket');
		const outcome = $(`span.anyag-runrec-status.${r.outcome}`);
		append(outcome, $('span' + ThemeIcon.asCSSSelector(r.outcome === 'failed' ? Codicon.error : r.outcome === 'succeeded' ? Codicon.check : r.outcome === 'waiting' ? Codicon.person : r.outcome === 'stopped' ? Codicon.debugStop : ThemeIcon.modify(Codicon.loading, 'spin')), { 'aria-hidden': 'true' }));
		append(outcome, $('span.anyag-runrec-outcome-text', undefined, describeRunRecordOutcome(r)));
		row('Outcome', outcome);
		row('Failed step', r.failedStep);
		row('Error', r.error);
		row('Checks', describeRunRecordChecks(r));
		row('Started', formatAbsoluteRunTime(r.startedAt));
		row('Ended', r.endedAt ? formatAbsoluteRunTime(r.endedAt) : isRunInProgress(r) ? 'Still running' : undefined);
		row('Duration', formatRunDuration(runRecordDurationMs(r, now)));
		row('Run by', describeRunRecordBy(r) || undefined);
		if (r.runFolder) {
			// CI-155: the folder holding what this run produced
			const name = runFolderNameOf(r.runFolder);
			const folderLink = $<HTMLButtonElement>('button.anyag-runrec-link', { type: 'button', 'data-run-folder': name, title: `Show ${name} in the Workspaces view (${describeRunFolder(name) ?? 'this run'}: the tickets and files this run produced)\n${URI.parse(r.runFolder).fsPath}` }, name);
			folderLink.onclick = () => { void this._commandService.executeCommand(REVEAL_TICKET_COMMAND_ID, URI.parse(r.runFolder!), name); };
			row('Run folder', folderLink);
		}
		if (d?.statusBefore || d?.statusAfter) {
			row('Status', `${d.statusBefore ?? '?'} → ${d.statusAfter ?? (isRunInProgress(r) ? '(running)' : '?')}`);
		}
		row('Recorded by', r.source === 'cli' ? 'Command line (anyag_run_ticket.mjs)' : undefined);
		if (r.batchId) {
			const batchRoot = r.batchRootId ? all.find(x => x.batchId === r.batchId && x.ticketId === r.batchRootId && x.id !== r.id) : undefined;
			const batch = $('span', undefined, `${r.batchRootId ? `Part of "Run ${r.batchRootId} and its children"` : 'Part of a "Run … and its children" batch'} (batch ${r.batchId})`);
			row('Batch', batch);
			if (batchRoot) {
				row('Parent run', this._recordLink(batchRoot));
			}
		}
		if (r.parentRunId) {
			const parent = all.find(x => x.id === r.parentRunId);
			row('Called by', parent ? this._recordLink(parent) : `run ${r.parentRunId} (no longer kept)`);
		}

		append(c, $('div.anyag-runrec-note', undefined, `${RUN_DETAIL_TRUNCATION_TEXT} Logs show their last ${RUN_DETAIL_TEXT_LIMIT / 1024} KB.`));

		if (r.kind === 'workflow') {
			append(c, $('div.anyag-runrec-section-title', undefined, 'Node runs'));
			this._renderNodes(c, d?.nodes, r);
			const children = all.filter(x => x.parentRunId === r.id);
			if (children.length > 0) {
				append(c, $('div.anyag-runrec-section-title', undefined, 'Sub-Workflow runs'));
				const list = append(c, $('div.anyag-runrec-steps'));
				for (const ch of children) {
					const line = append(list, $('div.anyag-runrec-step'));
					const head = append(line, $('div.anyag-runrec-step-head'));
					append(head, this._recordLink(ch));
					append(head, $('span.anyag-runrec-grow'));
					append(head, $(`span.anyag-runrec-status.${ch.outcome}`, undefined, describeRunRecordOutcome(ch)));
					append(head, $('span.anyag-runrec-step-type', undefined, formatRunDuration(runRecordDurationMs(ch, now))));
				}
			}
		} else {
			append(c, $('div.anyag-runrec-section-title', undefined, 'Steps'));
			this._renderSteps(c, d?.steps, r);
		}
	}

	private _recordLink(r: ITicketRunRecord): HTMLElement {
		const label = `Run #${r.runNumber ?? '?'} of ${r.ticketId}`;
		const link = $<HTMLButtonElement>('button.anyag-runrec-link', { type: 'button', title: `Open the record of ${label}` }, label);
		link.onclick = () => { void this._editorService.openEditor(new RunRecordEditorInput(r.id, label), { pinned: true }); };
		return link;
	}

	private _renderSteps(c: HTMLElement, steps: readonly IRunStepDetail[] | undefined, r: ITicketRunRecord): void {
		if (!steps || steps.length === 0) {
			append(c, $('div.anyag-runrec-empty', undefined, isRunInProgress(r) ? 'The steps are recorded when the run ends.' : 'No step details were recorded for this run.'));
			return;
		}
		const list = append(c, $('div.anyag-runrec-steps'));
		steps.forEach((s, i) => {
			const card = append(list, $('div.anyag-runrec-step', { 'data-step': s.label, 'data-status': s.status }));
			const head = append(card, $('div.anyag-runrec-step-head'));
			append(head, $('span.anyag-runrec-step-type', undefined, `${i + 1}.`));
			append(head, $('span.anyag-runrec-step-label', undefined, s.label));
			if (s.type) {
				append(head, $('span.anyag-runrec-step-type', undefined, s.type));
			}
			append(head, $('span.anyag-runrec-grow'));
			const v = STEP_STATUS[s.status];
			const st = append(head, $(`span.anyag-runrec-status.${s.status}`));
			append(st, $('span' + ThemeIcon.asCSSSelector(v.icon), { 'aria-hidden': 'true' }));
			append(st, $('span', undefined, v.text));
			if (s.durationMs !== undefined) {
				append(head, $('span.anyag-runrec-step-type', { title: 'Duration' }, formatRunDuration(s.durationMs)));
			}
			if (s.check) {
				const dl = append(card, $('dl.anyag-runrec-check'));
				append(dl, $('dt', undefined, 'Check'));
				append(dl, $('dd', undefined, s.check.passed ? 'Passed' : 'Did not pass'));
				if (s.check.expected) {
					append(dl, $('dt', undefined, 'Expected'));
					append(dl, $('dd', undefined, s.check.expected));
				}
				if (s.check.actual !== undefined) {
					append(dl, $('dt', undefined, 'Actual'));
					append(dl, $('dd', undefined, s.check.actual || '(empty)'));
				}
			}
			if (s.agent) {
				// CI-141: an AI Agent step: how it worked
				const dl = append(card, $('dl.anyag-runrec-check.anyag-runrec-agent'));
				append(dl, $('dt', undefined, 'Steps'));
				append(dl, $('dd', undefined, String(s.agent.steps)));
				append(dl, $('dt', undefined, 'Tools used'));
				append(dl, $('dd', undefined, s.agent.tools.length ? s.agent.tools.join(', ') : 'None'));
				append(dl, $('dt', undefined, 'Stop reason'));
				append(dl, $('dd', undefined, describeStopReason(s.agent.stopReason as AgentStopReason)));
				append(dl, $('dt', undefined, 'Changed'));
				append(dl, $('dd', undefined, s.agent.changes === 0 ? 'Nothing' : `${s.agent.changes} item${s.agent.changes === 1 ? '' : 's'} (listed on the card)`));
			}
			this._appendText(card, 'Output', s.output, s.outputTruncated ? 'shortened to 4 KB' : undefined, false);
			this._appendText(card, 'Error', s.error, undefined, true);
			this._appendText(card, 'Console log (tail)', s.log, s.logTruncated ? 'last 4 KB' : undefined, false);
		});
	}

	private _renderNodes(c: HTMLElement, nodes: readonly IRunNodeDetail[] | undefined, r: ITicketRunRecord): void {
		if (!nodes || nodes.length === 0) {
			append(c, $('div.anyag-runrec-empty', undefined, isRunInProgress(r) ? 'The node runs are recorded when the run ends.' : 'No node ran in this run.'));
			return;
		}
		const list = append(c, $('div.anyag-runrec-steps'));
		nodes.forEach((n, i) => {
			const card = append(list, $('div.anyag-runrec-step', { 'data-node': n.label, 'data-status': n.status }));
			const head = append(card, $('div.anyag-runrec-step-head'));
			append(head, $('span.anyag-runrec-step-type', undefined, `${i + 1}.`));
			append(head, $('span.anyag-runrec-step-label', undefined, n.label));
			if (n.type) {
				append(head, $('span.anyag-runrec-step-type', undefined, n.type));
			}
			append(head, $('span.anyag-runrec-grow'));
			const st = append(head, $(`span.anyag-runrec-status.${n.status}`));
			append(st, $('span' + ThemeIcon.asCSSSelector(NODE_STATUS_ICONS[n.status] ?? Codicon.circleLargeOutline), { 'aria-hidden': 'true' }));
			append(st, $('span', undefined, n.status === 'success' || n.status === 'completed' ? 'Success' : n.status === 'waiting_human' ? 'Waiting for a person' : n.status.charAt(0).toUpperCase() + n.status.slice(1)));
			if (n.durationMs !== undefined) {
				append(head, $('span.anyag-runrec-step-type', { title: 'Duration' }, formatRunDuration(n.durationMs)));
			}
			this._appendText(card, 'Output', n.output, n.outputTruncated ? 'shortened to 4 KB' : undefined, false);
			this._appendText(card, 'Error', n.error, undefined, true);
		});
	}

	/** A labelled text block, cut to a few lines with "Show all" / "Show less". */
	private _appendText(card: HTMLElement, label: string, text: string | undefined, note: string | undefined, error: boolean): void {
		if (text === undefined || text === '') {
			return;
		}
		const labelEl = append(card, $('div.anyag-runrec-field-label', undefined, label));
		if (note) {
			append(labelEl, $('span', undefined, `(${note})`));
		}
		const pre = append(card, $(`pre.anyag-runrec-pre${error ? '.error' : ''}`, { 'data-field': label }, text));
		if (text.split('\n').length > 6 || text.length > 500) {
			const more = append(card, $<HTMLButtonElement>('button.anyag-runrec-more', { type: 'button', 'aria-expanded': 'false' }, 'Show all'));
			more.onclick = () => {
				const expanded = pre.classList.toggle('expanded');
				more.textContent = expanded ? 'Show less' : 'Show all';
				more.setAttribute('aria-expanded', String(expanded));
			};
		}
	}

	private async _openTicket(r: ITicketRunRecord): Promise<void> {
		const uri = URI.parse(r.ticketPath);
		const name = uri.path.split('/').filter(Boolean).pop() || r.ticketId;
		if (r.kind === 'workflow' || (r.type || '').toLowerCase() === 'workflow') {
			await this._editorService.openEditor(new WorkflowEditorInput(uri, name), { pinned: true });
		} else {
			await this._editorService.openEditor(new EntityDetailEditorInput(uri, name), { pinned: true });
		}
	}
}
