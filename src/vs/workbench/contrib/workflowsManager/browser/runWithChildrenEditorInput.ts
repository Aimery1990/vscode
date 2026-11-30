/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { CustomModulesVisualMap } from '../../workspacesExplorer/browser/ticketRowVisuals.js';
import { ITicketStatusInfo } from '../../workspacesExplorer/common/templateStatuses.js';
import { ITicketLabelDefinition } from '../../workspacesExplorer/common/ticketLabels.js';
import { describeRunProgress, describeRunWithChildrenSummary, IRunPlan, IRunWithChildrenItem, IRunWithChildrenSummary, RunSummaryTone, runSummaryTone, RunWithChildrenSelection } from '../common/ticketRunWithChildren.js';
import { IPreparedRunWithChildren } from './runTicketWithChildren.js';

/**
 * UI-48: "Run Ticket and Its Children" as an editor tab (it was a modal, CI-75). The session holds the confirmation
 * (selection, collapsed rows) and the run (live state per planned entry, progress, summary); the tab only draws it.
 * One session per ticket folder: invoking the command again for the same ticket focuses the same tab. A session that
 * is running outlives its tab (closing the tab does not stop the run; reopening shows it again).
 */

/** The live state of one planned run (UI-49: a run succeeds or fails; `stopped` = it was running when Stop was clicked, `cancelled` = it never started). */
export type RunEntryState = 'queued' | 'running' | 'succeeded' | 'failed' | 'waiting' | 'stopped' | 'cancelled';

/** A status category by its name when the workspace's statuses are not known. */
function fallbackCategory(status: string): string | undefined {
	return /^done$/i.test(status) ? 'Done' : /^blocked$/i.test(status) ? 'Blocked' : /^error$/i.test(status) ? 'Error' : undefined;
}

export type RunSessionPhase = 'confirm' | 'running' | 'done';

/** Runs the plan; reports each entry's start and end. Resolves the summary. */
export type RunWithChildrenRunner = (plan: IRunPlan, callbacks: {
	readonly onStart: (index: number) => void;
	readonly onItem: (index: number, item: IRunWithChildrenItem) => void;
	readonly isCancelled: () => boolean;
}) => Promise<IRunWithChildrenSummary>;

export interface IRunWithChildrenSessionData {
	readonly folder: URI;
	readonly prepared: IPreparedRunWithChildren;
	/** CI-95: each ticket's lifecycle (its template's statuses), by folder URI string (the tree and the externals). */
	readonly statusInfos?: ReadonlyMap<string, ITicketStatusInfo>;
	/** The workspace's label definitions (label chip colors). */
	readonly labels?: readonly ITicketLabelDefinition[];
	readonly customModulesMap?: CustomModulesVisualMap;
}

export class RunWithChildrenSession extends Disposable {
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange: Event<void> = this._onDidChange.event;

	private _data: IRunWithChildrenSessionData;
	private _selection: RunWithChildrenSelection;
	private _phase: RunSessionPhase = 'confirm';
	private _plan: IRunPlan | undefined;
	private _states: RunEntryState[] = [];
	private _items: (IRunWithChildrenItem | undefined)[] = [];
	private _current = -1;
	private _stopRequested = false;
	private _summary: IRunWithChildrenSummary | undefined;
	private _error: string | undefined;
	/** Tree rows the user collapsed (folders). */
	readonly collapsed = new Set<string>();

	constructor(data: IRunWithChildrenSessionData, private readonly _runner: RunWithChildrenRunner) {
		super();
		this._data = data;
		this._selection = new RunWithChildrenSelection(data.prepared.tree, data.prepared.infoById);
	}

	get data(): IRunWithChildrenSessionData { return this._data; }
	get rootId(): string { return this._data.prepared.tree.id; }
	get selection(): RunWithChildrenSelection { return this._selection; }
	get phase(): RunSessionPhase { return this._phase; }
	/** The plan that runs / ran (undefined while confirming). */
	get runningPlan(): IRunPlan | undefined { return this._plan; }
	get summary(): IRunWithChildrenSummary | undefined { return this._summary; }
	get error(): string | undefined { return this._error; }
	get stopRequested(): boolean { return this._stopRequested; }

	entryState(index: number): RunEntryState { return this._states[index] ?? 'queued'; }
	entryItem(index: number): IRunWithChildrenItem | undefined { return this._items[index]; }

	/** A ticket's state for the tree rows: the running entry, else its last ended one, else queued; undefined when not planned. */
	ticketState(folder: string): RunEntryState | undefined {
		if (!this._plan) {
			return undefined;
		}
		let planned = false;
		let running = false;
		let lastEnded: RunEntryState | undefined;
		this._plan.order.forEach((e, i) => {
			if (e.folder !== folder) {
				return;
			}
			planned = true;
			const s = this.entryState(i);
			if (s === 'running') {
				running = true;
			} else if (s !== 'queued') {
				lastEnded = s;
			}
		});
		return running ? 'running' : lastEnded ?? (planned ? 'queued' : undefined);
	}

	/** A ticket's Status after its latest run in this session (the root's final one at the end), if any. */
	statusAfter(folder: string): string | undefined {
		if (this._summary?.rootStatus && folder === this._data.prepared.tree.folder) {
			return this._summary.rootStatus;
		}
		let status: string | undefined;
		this._plan?.order.forEach((e, i) => {
			if (e.folder === folder && this._items[i]?.statusAfter) {
				status = this._items[i]!.statusAfter;
			}
		});
		return status;
	}

	/** "Running 3 of 7: ANYAG-0123…" while running. */
	get progressText(): string | undefined {
		if (this._phase !== 'running' || !this._plan) {
			return undefined;
		}
		if (this._stopRequested) {
			return 'Stopping…';
		}
		const entry = this._plan.order[this._current];
		return entry ? describeRunProgress(this._current + 1, this._plan.order.length, entry.id) : 'Starting…';
	}

	get summaryText(): string | undefined {
		return this._summary ? describeRunWithChildrenSummary(this._summary) : undefined;
	}

	/** The banner's look (UI-49): never all-green while the root is not Done. */
	get summaryTone(): RunSummaryTone | undefined {
		if (this._error) {
			return 'error';
		}
		// the root ticket's own lifecycle decides whether its status is Done
		const lifecycle = this._data.statusInfos?.get(this._data.folder.toString());
		return this._summary ? runSummaryTone(this._summary, status => {
			try {
				return lifecycle ? lifecycle.getCategory(status) : fallbackCategory(status);
			} catch {
				return fallbackCategory(status);
			}
		}) : undefined;
	}

	/** A ticket's last ended planned entry in this session (the one its tree row describes). */
	lastItem(folder: string): IRunWithChildrenItem | undefined {
		let found: IRunWithChildrenItem | undefined;
		this._plan?.order.forEach((e, i) => {
			if (e.folder === folder && this._items[i]) {
				found = this._items[i];
			}
		});
		return found;
	}

	get doneCount(): number {
		return this._states.filter(s => s !== 'queued' && s !== 'running').length;
	}

	/** New data (re-invoked while not running): back to the confirmation with a fresh selection. */
	reset(data: IRunWithChildrenSessionData): void {
		if (this._phase === 'running') {
			return;
		}
		this._data = data;
		this._selection = new RunWithChildrenSelection(data.prepared.tree, data.prepared.infoById);
		this._phase = 'confirm';
		this._plan = undefined;
		this._states = [];
		this._items = [];
		this._current = -1;
		this._stopRequested = false;
		this._summary = undefined;
		this._error = undefined;
		this._onDidChange.fire();
	}

	toggle(key: string): void {
		if (this._phase !== 'confirm') {
			return;
		}
		this._selection.toggle(key);
		this._onDidChange.fire();
	}

	toggleCollapsed(folder: string): void {
		if (this.collapsed.has(folder)) {
			this.collapsed.delete(folder);
		} else {
			this.collapsed.add(folder);
		}
		this._onDidChange.fire();
	}

	stop(): void {
		if (this._phase === 'running' && !this._stopRequested) {
			this._stopRequested = true;
			this._onDidChange.fire();
		}
	}

	/** Runs the current selection's plan (nothing when it is empty or a run is on). */
	async run(): Promise<void> {
		if (this._phase === 'running') {
			return;
		}
		const plan = this._selection.plan();
		if (plan.order.length === 0) {
			return;
		}
		this._phase = 'running';
		this._plan = plan;
		this._states = plan.order.map(() => 'queued');
		this._items = [];
		this._current = -1;
		this._stopRequested = false;
		this._summary = undefined;
		this._error = undefined;
		this._onDidChange.fire();
		try {
			this._summary = await this._runner(plan, {
				onStart: index => {
					this._current = index;
					this._states[index] = 'running';
					this._onDidChange.fire();
				},
				onItem: (index, item) => {
					this._items[index] = item;
					this._states[index] = item.outcome === 'cancelled' && item.stopped ? 'stopped' : item.outcome;
					this._onDidChange.fire();
				},
				isCancelled: () => this._stopRequested
			});
		} catch (err) {
			this._error = (err as Error | undefined)?.message || String(err);
		}
		this._states = this._states.map(s => s === 'running' ? 'stopped' : s === 'queued' ? 'cancelled' : s);
		this._phase = 'done';
		this._onDidChange.fire();
	}
}

const runWithChildrenEditorIcon = registerIcon('anyagent-run-with-children-editor-label-icon', Codicon.runAll, 'Icon of the "Run Ticket and Its Children" editor tab.');

export class RunWithChildrenEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.anyagentRunWithChildren';

	private readonly _resource: URI;

	constructor(readonly folder: URI, readonly session: RunWithChildrenSession) {
		super();
		this._resource = URI.from({ scheme: 'vscode-anyagent-run-children', path: `/${encodeURIComponent(folder.toString())}` });
	}

	override get typeId(): string {
		return RunWithChildrenEditorInput.ID;
	}

	override get resource(): URI {
		return this._resource;
	}

	override getName(): string {
		return `Run ${this.session.rootId} and its children`;
	}

	override getTitle(): string {
		return this.getName();
	}

	override getIcon(): ThemeIcon {
		return runWithChildrenEditorIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		return other instanceof RunWithChildrenEditorInput ? other.folder.toString() === this.folder.toString() : super.matches(other);
	}
}
