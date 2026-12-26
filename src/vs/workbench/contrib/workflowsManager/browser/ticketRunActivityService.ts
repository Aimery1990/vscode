/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { RunOnceScheduler } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { FileOperation, FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { IPathService } from '../../../services/path/common/pathService.js';
import { IAiRunLimit, limitsOfTicketRuns } from '../../aiAgent/common/aiRunLimit.js';
import { getAnyAgentGlobalFolders } from '../../customModules/common/anyagentGlobalPaths.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { readTopLevelMetadata } from '../../workspacesExplorer/common/workspaceLifecycle.js';
import { noteCallersOfRun } from '../common/runWaits.js';
import type { ISubWorkflowCallChain } from '../common/subWorkflowCallGraph.js';
import { ILiveTicketRun, ITicketRunActivityService, ITicketRunBeginInfo, ITicketRunEndInfo, ITicketRunStateChange, ticketRunKey, workflowTicketFolder } from '../common/ticketRunActivity.js';
import { IRunHistoryIO, IRunNodeDetail, ITicketRunDetails, ITicketRunRecord, movedTicketPath, RUN_TICKET_LIST_FILE_NAME, runValueText, TICKET_RUN_HISTORY_FILE_NAME, TicketRunHistoryStore, truncateRunText } from '../common/ticketRunHistory.js';
import { IWorkflowExecutionRun } from '../common/workflowExecutionModel.js';

/** CI-199: `<ticket>/.agents/run_history.json` of a ticket folder (URI string). */
export function ticketRunHistoryFile(ticketPath: string): URI {
	return URI.joinPath(URI.parse(ticketPath), '.agents', TICKET_RUN_HISTORY_FILE_NAME);
}

/** The run history files through IFileService (CI-199: one file per ticket, and the account's list of those tickets). */
export class FileRunHistoryIO implements IRunHistoryIO {
	constructor(private readonly _fileService: IFileService, private readonly _folder: () => URI) { }

	private get _list(): URI { return URI.joinPath(this._folder(), RUN_TICKET_LIST_FILE_NAME); }

	private async _read(uri: URI): Promise<string | undefined> {
		try {
			return (await this._fileService.readFile(uri)).value.toString();
		} catch {
			return undefined;
		}
	}

	private async _write(uri: URI, text: string): Promise<void> {
		// atomic (temp file + rename) where the file system supports it: a reader never sees half a file
		const atomic = this._fileService.hasCapability(uri, FileSystemProviderCapabilities.FileAtomicWrite);
		await this._fileService.writeFile(uri, VSBuffer.fromString(text), atomic ? { atomic: { postfix: '.tmp' } } : undefined);
	}

	readTicket(ticketPath: string): Promise<string | undefined> {
		return this._read(ticketRunHistoryFile(ticketPath));
	}
	async writeTicket(ticketPath: string, text: string): Promise<boolean> {
		if (!(await this._fileService.exists(URI.parse(ticketPath)))) {
			return false; // the ticket is gone: its runs went with it
		}
		await this._write(ticketRunHistoryFile(ticketPath), text);
		return true;
	}
	readList(): Promise<string | undefined> {
		return this._read(this._list);
	}
	writeList(text: string): Promise<void> {
		return this._write(this._list, text);
	}
	ticketExists(ticketPath: string): Promise<boolean> {
		return this._fileService.exists(URI.parse(ticketPath));
	}
	/** CI-243: the ticket folder of `workspace` whose ticket.md has this Ticket ID and that has runs (searched once, when a listed ticket is missing). */
	async locateTicket(ticketId: string, workspace: string | undefined): Promise<string | undefined> {
		if (!workspace) {
			return undefined;
		}
		return findTicketFolderById(this._fileService, URI.parse(workspace), ticketId);
	}
}

/** How far {@link findTicketFolderById} looks: folder depth and folders read. */
const LOCATE_MAX_DEPTH = 12;
const LOCATE_MAX_FOLDERS = 5000;
const LOCATE_SKIP = new Set(['.agents', '.git', 'node_modules', 'attachments', 'fields', '__pycache__', '.venv', 'venv']);

/**
 * CI-243: the folder under `root` (breadth first) holding `.agents/ticket.md` with this Ticket ID and a
 * `.agents/run_history.json` (URI string, as ticketRunKey gives it); undefined when none. Hidden folders and
 * dependency folders are skipped. `requireRuns: false`: any ticket folder with this Ticket ID (a run in progress
 * looking for its moved ticket, whose first run record may not be written yet).
 */
export async function findTicketFolderById(fileService: IFileService, root: URI, ticketId: string, options?: { readonly requireRuns?: boolean }): Promise<string | undefined> {
	const requireRuns = options?.requireRuns !== false;
	const want = ticketId.trim().toUpperCase();
	if (!want) {
		return undefined;
	}
	let level: URI[] = [root];
	let read = 0;
	for (let depth = 0; depth <= LOCATE_MAX_DEPTH && level.length && read < LOCATE_MAX_FOLDERS; depth++) {
		const next: URI[] = [];
		for (const dir of level) {
			if (read++ >= LOCATE_MAX_FOLDERS) {
				break;
			}
			let children: { name: string; resource: URI; isDirectory: boolean }[] = [];
			try {
				children = (await fileService.resolve(dir)).children ?? [];
			} catch {
				continue;
			}
			if (children.some(c => c.isDirectory && c.name === '.agents')) {
				try {
					const md = (await fileService.readFile(URI.joinPath(dir, '.agents', 'ticket.md'), { length: 8192 })).value.toString();
					const id = (readTopLevelMetadata(md, 'Ticket ID') || '').trim().toUpperCase();
					if (id === want && (!requireRuns || await fileService.exists(ticketRunHistoryFile(dir.toString())))) {
						return ticketRunKey(dir);
					}
				} catch {
					// no ticket.md: not a ticket
				}
			}
			for (const c of children) {
				if (c.isDirectory && !c.name.startsWith('.') && !LOCATE_SKIP.has(c.name)) {
					next.push(c.resource);
				}
			}
		}
		level = next;
	}
	return undefined;
}

type IMutableLiveRun = { -readonly [K in keyof ILiveTicketRun]: ILiveTicketRun[K] };

/**
 * UI-50 / UI-51: live runs (in memory) and the run history (files in the AnyAgent global folder). Constructed by the
 * workbench, and by the CLI script / test harness through app_services (plain node, real file service).
 */
export class TicketRunActivityService extends Disposable implements ITicketRunActivityService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChangeRunState = this._register(new Emitter<ITicketRunStateChange>());
	readonly onDidChangeRunState = this._onDidChangeRunState.event;
	private readonly _onDidChangeHistory = this._register(new Emitter<void>({
		onWillAddFirstListener: () => this._startWatching(),
	}));
	readonly onDidChangeHistory = this._onDidChangeHistory.event;

	private readonly _live = new Map<string, IMutableLiveRun>();
	private readonly _history: TicketRunHistoryStore;
	private _pending: Promise<unknown> = Promise.resolve();
	private _folderOverride: URI | undefined;
	private _watching = false;
	private readonly _historyChanged = this._register(new RunOnceScheduler(() => this._onDidChangeHistory.fire(), 150));
	/** Where runs recorded by this instance happen. */
	source: 'app' | 'cli' = 'app';

	constructor(
		@IFileService private readonly _fileService: IFileService,
		@IPathService private readonly _pathService: IPathService,
		@IStorageService private readonly _storageService: IStorageService,
		@ILogService private readonly _logService: ILogService
	) {
		super();
		this._history = new TicketRunHistoryStore(new FileRunHistoryIO(_fileService, () => this.historyFolder));
		// CI-243: a ticket folder moved or renamed by the app (tree, AI tool, any file move): its runs follow it
		this._register(_fileService.onDidRunOperation(e => {
			if (e.isOperation(FileOperation.MOVE)) {
				this.ticketMoved(e.resource, e.target.resource);
			}
		}));
	}

	/**
	 * CI-243: the folder `from` (a ticket, or a folder holding tickets) is now `to`: the runs in progress and the list
	 * of tickets with runs follow it, so the Records view keeps its runs and a run in progress ends in the new place.
	 */
	ticketMoved(from: URI | string, to: URI | string): void {
		const f = ticketRunKey(from);
		const t = ticketRunKey(to);
		if (!f || f === t) {
			return;
		}
		for (const run of this._live.values()) {
			const moved = movedTicketPath(run.ticketUri, f, t);
			if (moved) {
				run.ticketUri = moved;
				this._fire(run);
			}
		}
		this._track(this._history.relocate(f, t), 'move the runs of a moved ticket');
	}

	/** CI-199: the account folder holding the list of tickets with runs (`tickets_with_runs.json`); the runs are in the tickets. */
	get historyFolder(): URI {
		if (this._folderOverride) {
			return this._folderOverride;
		}
		return getAnyAgentGlobalFolders(this._storageService, this._pathService.userHome({ preferLocal: true })).root;
	}

	/** CLI / tests: keep the list of tickets with runs in another folder. */
	setHistoryFolder(folder: URI | undefined): void {
		this._folderOverride = folder;
	}

	private _startWatching(): void {
		if (this._watching) {
			return;
		}
		this._watching = true;
		try {
			const folder = this.historyFolder;
			this._register(this._fileService.watch(folder));
			this._register(this._fileService.onDidFilesChange(e => {
				if (e.affects(URI.joinPath(folder, RUN_TICKET_LIST_FILE_NAME))) {
					this._historyChanged.schedule();
				}
			}));
		} catch (err) {
			this._logService.warn('[RunHistory] cannot watch the run history folder', err);
		}
	}

	private _track<T>(p: Promise<T>, what: string): void {
		const done = p.then(() => this._historyChanged.schedule(), err => this._logService.warn(`[RunHistory] could not ${what}`, err));
		this._pending = Promise.all([this._pending, done]);
	}

	/** CI-199: the history files changed outside the store (the move into the tickets): the views read them again. */
	historyChanged(): void {
		this._historyChanged.schedule();
	}

	whenIdle(): Promise<void> {
		return this._pending.then(() => undefined);
	}

	getLiveRun(ticketUri: URI | string): ILiveTicketRun | undefined {
		const key = ticketRunKey(ticketUri);
		let found: ILiveTicketRun | undefined;
		for (const r of this._live.values()) {
			if (r.ticketUri === key && (!found || r.startedAt >= found.startedAt)) {
				found = r;
			}
		}
		return found;
	}

	getLiveRuns(): readonly ILiveTicketRun[] {
		return [...this._live.values()];
	}

	isLive(runId: string): boolean {
		return this._live.has(runId);
	}

	beginRun(info: ITicketRunBeginInfo): string {
		const runId = `run_${Date.now().toString(36)}_${generateUuid().slice(0, 8)}`;
		const startedAt = info.startedAt ?? Date.now();
		const ticketUri = ticketRunKey(info.ticketUri);
		const workspace = info.workspace ? ticketRunKey(info.workspace) : undefined;
		const run: IMutableLiveRun = {
			runId, kind: info.kind ?? 'ticket', ticketUri, ticketId: info.ticketId, state: 'running', startedAt,
			...(workspace ? { workspace } : {}),
			...(info.title ? { title: info.title } : {}),
			...(info.type ? { type: info.type } : {}),
			...(info.runBy ? { runBy: info.runBy } : {}),
			...(info.runByName ? { runByName: info.runByName } : {}),
			...(info.previousStatus ? { previousStatus: info.previousStatus } : {}),
			...(info.batchId ? { batchId: info.batchId } : {}),
			...(info.parentRunId ? { parentRunId: info.parentRunId } : {}),
			...(info.totalSteps ? { step: { index: 0, total: info.totalSteps } } : {})
		};
		this._live.set(runId, run);
		const record: ITicketRunRecord = {
			id: runId, kind: run.kind, ticketPath: ticketUri, ticketId: info.ticketId, startedAt: new Date(startedAt).toISOString(), outcome: 'running', source: this.source,
			...(workspace ? { workspace } : {}),
			...(info.title ? { title: info.title } : {}),
			...(info.type ? { type: info.type } : {}),
			...(info.runBy ? { runBy: info.runBy } : {}),
			...(info.runByName ? { runByName: info.runByName } : {}),
			...(info.batchId ? { batchId: info.batchId } : {}),
			...(info.batchRootId ? { batchRootId: info.batchRootId } : {}),
			...(info.parentRunId ? { parentRunId: info.parentRunId } : {}),
			...(info.onlyCard ? { onlyCard: info.onlyCard } : {}),
			...(info.runFolder ? { runFolder: info.runFolder } : {})
		};
		this._track(this._history.append(record, { recordId: runId, ...(info.previousStatus ? { statusBefore: info.previousStatus } : {}) }), 'record a run start');
		this._fire(run);
		return runId;
	}

	stepRun(runId: string, step: { readonly index: number; readonly total: number; readonly label?: string }): void {
		const run = this._live.get(runId);
		if (!run) {
			return;
		}
		run.step = { index: step.index, total: step.total, ...(step.label ? { label: step.label } : {}) };
		if (run.state !== 'waiting') {
			this._fire(run);
		}
	}

	waitRun(runId: string, at: string): void {
		const run = this._live.get(runId);
		if (!run) {
			return;
		}
		run.state = 'waiting';
		run.waitingAt = at;
		this._track(this._history.update(runId, { outcome: 'waiting', waitingAt: at }), 'record a waiting run');
		this._fire(run);
	}

	resumeRun(runId: string): void {
		const run = this._live.get(runId);
		if (!run || run.state !== 'waiting') {
			return;
		}
		run.state = 'running';
		run.waitingAt = undefined;
		this._track(this._history.update(runId, { outcome: 'running', waitingAt: undefined }), 'record a resumed run');
		this._fire(run);
	}

	endRun(runId: string, info: ITicketRunEndInfo): void {
		const run = this._live.get(runId);
		this._live.delete(runId);
		const endedAt = new Date(info.endedAt ?? Date.now()).toISOString();
		const checks = info.checks && info.checks.total > 0 ? { checksPassed: info.checks.passed, checksTotal: info.checks.total, ...(info.checks.failed ? { checkFailed: info.checks.failed } : {}) } : {};
		const error = truncateRunText(info.error, 500).text;
		const details: ITicketRunDetails = {
			recordId: runId,
			...(run?.previousStatus ? { statusBefore: run.previousStatus } : {}),
			...(info.statusAfter ? { statusAfter: info.statusAfter } : {}),
			...(info.steps ? { steps: info.steps } : {}),
			...(info.nodes ? { nodes: info.nodes } : {})
		};
		this._track(this._history.update(runId, { outcome: info.outcome, endedAt, waitingAt: undefined, ...(info.failedStep ? { failedStep: info.failedStep } : {}), ...(error ? { error } : {}), ...(info.runFolder ? { runFolder: info.runFolder } : {}), ...(info.ticketOutcome ? { ticketOutcome: info.ticketOutcome, ticketFailedStep: info.ticketOutcome === 'failed' ? info.ticketFailedStep : undefined } : {}), ...checks }, details), 'record a run end');
		if (run) {
			this._onDidChangeRunState.fire({ ticketUri: run.ticketUri, workspace: run.workspace, state: 'ended', run: { ...run }, outcome: info.outcome });
		}
	}

	getHistory(): Promise<readonly ITicketRunRecord[]> {
		return this._history.list();
	}

	getTicketHistory(ticketUri: URI | string): Promise<readonly ITicketRunRecord[]> {
		return this._history.listTicket(ticketRunKey(ticketUri));
	}

	getRunDetails(recordId: string, ticketUri?: URI | string): Promise<ITicketRunDetails | undefined> {
		return this._history.details(recordId, ticketUri ? ticketRunKey(ticketUri) : undefined);
	}

	async clearHistory(): Promise<number> {
		const removed = await this._history.clear();
		this._historyChanged.schedule();
		return removed;
	}

	private _fire(run: IMutableLiveRun): void {
		this._onDidChangeRunState.fire({ ticketUri: run.ticketUri, workspace: run.workspace, state: run.state, run: { ...run } });
	}
}

// ---- workflow runs ---------------------------------------------------------------------------------------------------

const WORKFLOW_RUN_ACTIVE = new Set(['running', 'paused', 'waiting_human']);
const WORKFLOW_RUN_ENDED = new Set(['completed', 'failed', 'stopped']);

/** The node runs of a workflow run, for its details (outputs shortened). */
export function workflowNodeDetails(run: Pick<IWorkflowExecutionRun, 'nodeStates' | 'executionPath'>): IRunNodeDetail[] {
	const states = Object.values(run.nodeStates || {}).filter(s => s && s.status !== 'pending' && !s.carriedOverFromRunId);
	const order = new Map<string, number>();
	(run.executionPath || []).forEach((p, i) => { if (!order.has(p.nodeId)) { order.set(p.nodeId, i); } });
	states.sort((a, b) => (order.get(a.nodeId) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.nodeId) ?? Number.MAX_SAFE_INTEGER) || (a.startedAt ?? 0) - (b.startedAt ?? 0));
	return states.map(s => {
		const out = truncateRunText(runValueText(s.output));
		const err = truncateRunText(s.error || s.failedStepError);
		return {
			label: s.nodeLabel || s.nodeId,
			...(s.nodeType ? { type: s.nodeType } : {}),
			status: s.status,
			...(typeof s.durationMs === 'number' ? { durationMs: s.durationMs } : s.startedAt && s.completedAt ? { durationMs: s.completedAt - s.startedAt } : {}),
			...(out.text !== undefined ? { output: out.text } : {}),
			...(out.truncated ? { outputTruncated: true } : {}),
			...(err.text !== undefined ? { error: err.text } : {})
		};
	});
}

/**
 * UI-51: records the workflow engine's runs (workflow tickets, Sub-Workflow runs, runs from the workflow editor) into the
 * same run history, from its run events. A Sub-Workflow run is recorded under the run that called it.
 */
export class WorkflowRunRecorder implements IDisposable {
	/** Workflow engine run id → run history record id. */
	private readonly _records = new Map<string, string>();
	/** Per engine run: the chain of handling (begin waits for the workspace lookup). */
	private readonly _chains = new Map<string, Promise<void>>();
	private readonly _disposables: IDisposable[] = [];

	constructor(
		events: { readonly onDidChangeRunState: Event<IWorkflowExecutionRun>; readonly onDidChangeSubWorkflowRun: Event<IWorkflowExecutionRun> },
		private readonly _activity: ITicketRunActivityService,
		private readonly _explorer: Pick<IWorkspacesExplorerService, 'findWorkspaceRootUri' | 'getMetadataSnapshot'> | undefined,
		/** CI-276: what the programs of this run may change, when an AI started it. */
		private readonly _limitOf?: (run: IWorkflowExecutionRun) => IAiRunLimit | undefined,
		private readonly _chainOf?: (run: IWorkflowExecutionRun) => ISubWorkflowCallChain | undefined
	) {
		this._disposables.push(events.onDidChangeRunState(r => this._observe(r)));
		this._disposables.push(events.onDidChangeSubWorkflowRun(r => this._observe(r)));
		this._disposables.push(toDisposable(() => this._records.clear()));
	}

	private _observe(run: IWorkflowExecutionRun): void {
		const status = run.status;
		const known = this._records.has(run.runId) || this._chains.has(run.runId);
		if (!known && !WORKFLOW_RUN_ACTIVE.has(status)) {
			return; // an idle / old run (loaded from disk) or one that ended before we saw it
		}
		const snapshot = { status, waiting: status === 'waiting_human', nodes: WORKFLOW_RUN_ENDED.has(status) ? workflowNodeDetails(run) : undefined, error: run.error, completedAt: run.completedAt, progress: this._progress(run) };
		const prev = this._chains.get(run.runId) ?? Promise.resolve();
		const next = prev.then(async () => {
			let recordId = this._records.get(run.runId);
			if (!recordId) {
				// CI-80: a run whose caller began the record (a workflow ticket run as a ticket) reports into that record
				recordId = run.historyRecordId || await this._begin(run);
				this._records.set(run.runId, recordId);
				// CI-276: tickets that run after this one keep its limit (ticketAutoRunner.ts)
				limitsOfTicketRuns.set(recordId, this._limitOf?.(run));
				noteCallersOfRun(recordId, this._chainOf?.(run)); // CI-278
			}
			if (snapshot.waiting) {
				const gate = Object.values(run.nodeStates || {}).find(s => s.status === 'waiting_human');
				this._activity.waitRun(recordId, gate?.nodeLabel || 'a decision');
			} else if (WORKFLOW_RUN_ACTIVE.has(status)) {
				this._activity.resumeRun(recordId);
				if (snapshot.progress) {
					this._activity.stepRun(recordId, snapshot.progress);
				}
			} else if (WORKFLOW_RUN_ENDED.has(status) && run.historyRecordId) {
				// CI-80: the caller ends its own record (with the status after the run)
				this._records.delete(run.runId);
				this._chains.delete(run.runId);
			} else if (WORKFLOW_RUN_ENDED.has(status)) {
				const failedNode = (snapshot.nodes || []).find(n => n.status === 'failed');
				this._activity.endRun(recordId, {
					outcome: status === 'completed' ? 'succeeded' : status === 'failed' ? 'failed' : 'stopped',
					...(status === 'failed' && failedNode ? { failedStep: failedNode.label } : {}),
					...(status === 'failed' && (snapshot.error || failedNode?.error) ? { error: snapshot.error || failedNode?.error } : {}),
					...(snapshot.nodes ? { nodes: snapshot.nodes } : {}),
					...(snapshot.completedAt ? { endedAt: snapshot.completedAt } : {}),
					...(run.runFolderUri ? { runFolder: run.runFolderUri } : {})
				});
				this._records.delete(run.runId);
				this._chains.delete(run.runId);
			}
		}).catch(() => undefined);
		this._chains.set(run.runId, next);
	}

	private _progress(run: IWorkflowExecutionRun): { index: number; total: number; label?: string } | undefined {
		const states = Object.values(run.nodeStates || {});
		const total = states.length;
		if (!total) {
			return undefined;
		}
		const done = states.filter(s => s.status !== 'pending' && s.status !== 'running' && s.status !== 'waiting_human').length;
		const current = run.currentNodeId ? run.nodeStates[run.currentNodeId] : undefined;
		return { index: Math.min(total, done + 1), total, ...(current?.nodeLabel ? { label: current.nodeLabel } : {}) };
	}

	private async _begin(run: IWorkflowExecutionRun): Promise<string> {
		const folder = workflowTicketFolder(run.workflowUri);
		let workspace: string | undefined;
		try {
			workspace = this._explorer ? (await this._explorer.findWorkspaceRootUri(URI.parse(folder))).toString() : undefined;
		} catch {
			workspace = undefined;
		}
		const snap = this._explorer?.getMetadataSnapshot(folder);
		const parentRecord = run.parentRunId ? this._records.get(run.parentRunId) : undefined;
		return this._activity.beginRun({
			kind: 'workflow',
			ticketUri: folder,
			workspace,
			ticketId: snap?.ticketId || folder.split('/').filter(Boolean).pop() || run.workflowName,
			title: snap?.title || run.workflowName,
			type: 'workflow',
			startedAt: run.startedAt,
			// CI-155: a Sub-Workflow run's results are in the caller's run folder (shown on the caller's record)
			...(run.runFolderUri && !run.isSubWorkflowRun ? { runFolder: run.runFolderUri } : {}),
			...(run.isSubWorkflowRun ? { runBy: 'Workflow', ...(parentRecord ? { parentRunId: parentRecord } : {}) } : {})
		});
	}

	dispose(): void {
		this._disposables.forEach(d => d.dispose());
		this._disposables.length = 0;
	}
}
