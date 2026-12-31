/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { Sequencer, timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { aiAgentLiveRuns } from '../../aiAgent/browser/aiAgentLiveRuns.js';
import { readInterruptedRun } from '../../aiAgent/browser/aiAgentProgressSaver.js';
import { IIssueRepairs, IRepairPlace, setIssueRepairs } from '../../aiAgent/browser/issueRepairs.js';
import type { ISeriesProblem } from '../../aiAgent/browser/otherProblemTickets.js';
import { IAiAgentRunRecord, parseAiAgentTicketValue, pickAiAgentRunRecord } from '../../aiAgent/common/aiAgentConfig.js';
import { IIssueRepair, IIssueRepairList, IRepairPause, IRepairsView, nextRepair, pauseOf, readRepairList, repairResult, REPAIRS_FILE, repairsView, withCameBack, withFound, withoutOld, withRest, withState, withStop } from '../../aiAgent/common/issueRepairs.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import type { ISubWorkflowCallChain } from '../common/subWorkflowCallGraph.js';
import { hasPlannedBatch, ILiveTicketRun, ITicketRunActivityService, ticketRunKey, workflowTicketFolder } from '../common/ticketRunActivity.js';
import { isCalledBy } from '../common/runWaits.js';
import { ITicketRunOptions, ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';

/** So long nothing else ran before a repair starts: what follows the run (the next ticket of a batch, "Run After ...") goes first. */
const QUIET_MS = 1500;
const LOOK_MS = 500;
/** Locks all windows of the program see; a closed window loses them. */
const RUNS_LOCK = 'anyagent.runs:', TURN_LOCK = 'anyagent.issueRepair', LIST_LOCK = 'anyagent.issueRepairs:';

interface ISeries {
	place: Omit<IRepairPlace, 'card'>;
	list: IIssueRepairList;
	/** The runs around the card that found the first issues: stopped by a person, they take the repairs with them. */
	around: Set<string>;
	unlock?: () => void;
}

/** The repair that runs now. */
interface IRunningRepair {
	readonly series: ISeries;
	readonly repair: IIssueRepair;
	readonly folder: string;
	readonly run: ITicketRunOptions;
	readonly over: Promise<void>;
	cancel?: 'stop' | 'room';
	record?: IAiAgentRunRecord;
}

/** Holds a lock until the returned function is called. */
function hold(name: string): () => void {
	let release = () => { };
	const held = new Promise<void>(resolve => { release = resolve; });
	mainWindow.navigator?.locks?.request(name, () => held).catch(() => { /* no locks here */ });
	return release;
}

async function heldLocks(): Promise<readonly string[]> {
	try {
		return (await mainWindow.navigator?.locks?.query())?.held?.flatMap(l => l.name ? [l.name] : []) ?? [];
	} catch {
		return [];
	}
}

/**
 * CI-321: repairs the issues AI Agent cards found, one after another, each as a normal run of its ticket. The user's own runs
 * go first: a repair starts only when nothing else runs, and one that is running stops for a run that starts (its progress is
 * kept) and goes on afterwards. Nothing starts by itself after AnyAgent was closed.
 */
export class IssueRepairRunner extends Disposable implements IWorkbenchContribution, IIssueRepairs {
	static readonly ID = 'workbench.contrib.issueRepairRunner';

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange: Event<string> = this._onDidChange.event;

	/** By ticket folder. The ones this window works on, in the order they came. */
	private readonly active = new Map<string, ISeries>();
	/** The lists read for the cards that show them. `isElsewhere`: another window works on it. */
	private readonly shown = new Map<string, { readonly list: IIssueRepairList; readonly isElsewhere: boolean } | undefined>();
	private now: IRunningRepair | undefined;
	private worker: Promise<void> | undefined;
	private waitsFor: string | undefined;
	private readonly writes = new Sequencer();
	private readonly windowLock = `${RUNS_LOCK}${generateUuid()}`;
	private releaseRuns: (() => void) | undefined;

	constructor(
		@ITicketRunActivityService private readonly activity: ITicketRunActivityService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@IFileService private readonly files: IFileService,
		@IWorkspacesExplorerService private readonly explorer: IWorkspacesExplorerService,
		@INotificationService private readonly notifications: INotificationService,
		@ILogService private readonly log: ILogService
	) {
		super();
		this._register(setIssueRepairs(this));
		this._register(toDisposable(() => { this.releaseRuns?.(); this.active.forEach(s => s.unlock?.()); }));
		this._register(activity.onDidChangeRunState(e => {
			if (e.state === 'ended' && e.outcome === 'stopped') {
				for (const s of this.active.values()) {
					if (s.around.has(e.run.ticketId.toUpperCase()) || s.around.has(ticketRunKey(e.ticketUri))) {
						void this.end(s);
					}
				}
			} else if (e.state === 'running' && e.run.kind === 'workflow') {
				// (who called it is noted right after this event)
				queueMicrotask(() => { if (this.now && !this.isPartOfRepair(e.run)) { this.now.cancel ??= 'room'; } });
			}
			this.tellWindows();
		}));
		this._register(files.onDidFilesChange(e => {
			for (const folder of this.shown.keys()) {
				if (!this.active.has(folder) && e.contains(this.fileOf(URI.file(folder)))) {
					this.load(folder);
				}
			}
		}));
	}

	// ----- what a card shows and its buttons -----

	viewOf(place: IRepairPlace): IRepairsView | undefined {
		const key = place.folder.fsPath, series = this.active.get(key);
		if (series) {
			return repairsView(series.list, place.card, true, this.now ? this.now.series !== series ? this.now.repair.ticket : undefined : this.waitsFor);
		}
		if (!this.shown.has(key)) {
			this.shown.set(key, undefined);
			this.load(key);
		}
		const read = this.shown.get(key);
		const view = read && repairsView(read.list, place.card, read.isElsewhere);
		// (the window that works on it has the button)
		return view && { ...view, canStop: false };
	}

	/** Reads the list; the cards show the one before until then. */
	private load(folder: string): void {
		const place = URI.file(folder);
		void Promise.all([this.read({ folder: place, ticket: basename(place) }), heldLocks()]).then(([list, locks]) => {
			const isElsewhere = locks.includes(LIST_LOCK + folder), before = this.shown.get(folder);
			if (JSON.stringify([before?.list ?? { of: list.of, repairs: [] }, !!before?.isElsewhere]) !== JSON.stringify([list, isElsewhere])) {
				this.shown.set(folder, { list, isElsewhere });
				this._onDidChange.fire(folder);
			}
		});
	}

	async stop(place: IRepairPlace): Promise<void> {
		const series = this.active.get(place.folder.fsPath);
		if (series) {
			await this.end(series);
		}
	}

	async goOn(place: IRepairPlace): Promise<void> {
		if (this.active.has(place.folder.fsPath) || (await heldLocks()).includes(LIST_LOCK + place.folder.fsPath)) {
			return;
		}
		await this.workOn(place, withRest(await this.read(place)), new Set());
	}

	// ----- what a run tells -----

	/** The repair a run belongs to. */
	private repairOf(chain: ISubWorkflowCallChain | undefined, folder?: string): IRunningRepair | undefined {
		const { now } = this;
		return now && (folder === now.folder || chain?.frames.some(f => f.kind === 'ticket' && f.key.toUpperCase() === now.repair.ticket.toUpperCase())) ? now : undefined;
	}

	private isPartOfRepair(run: ILiveTicketRun): boolean {
		return !!this.now && (run.ticketUri === ticketRunKey(URI.file(this.now.folder)) || isCalledBy(run.runId, this.now.repair.ticket));
	}

	async makeRoom(chain: ISubWorkflowCallChain | undefined, run?: object): Promise<void> {
		const { now } = this;
		if (now && now.run !== run && !this.repairOf(chain)) {
			this.log.info(`[IssueRepairs] The repair of ${now.repair.ticket} makes room for another run.`);
			now.cancel ??= 'room';
			await now.over;
		}
	}

	async seriesOf(place: IRepairPlace, chain: ISubWorkflowCallChain | undefined): Promise<readonly ISeriesProblem[]> {
		const now = this.repairOf(chain, place.folder.fsPath);
		const list = now?.series.list ?? this.active.get(place.folder.fsPath)?.list ?? await this.read(place);
		return list.repairs.filter(r => now || r.card === place.card)
			.map(({ card, ticket, key, title, what, state, series }): ISeriesProblem => ({ card, ticket, key, title, what, ...(now && series === now.repair.series ? { isRepaired: state === 'done' || state === 'came_back', isOwn: ticket === now.repair.ticket } : {}) }));
	}

	async cardEnded(place: IRepairPlace, end: Parameters<IIssueRepairs['cardEnded']>[1]): Promise<void> {
		const now = this.repairOf(end.chain, place.folder.fsPath);
		const isStopped = end.record.stopReason === 'cancelled';
		if (now) {
			if (place.folder.fsPath === now.folder) {
				now.record = end.record;
			}
			let list = withCameBack(now.series.list, end.cameBack);
			if (end.isOn && !(isStopped && now.cancel !== 'room')) {
				list = withFound(list, now.repair.card, now.repair.series, end.made);
			}
			if (list !== now.series.list && this.active.get(now.series.place.folder.fsPath) === now.series) {
				await this.update(now.series, list);
			}
			return;
		}
		const key = place.folder.fsPath, series = new Date().toISOString();
		const before = this.active.get(key)?.list ?? await this.read(place);
		const isWanted = end.isOn && !isStopped && end.made.length > 0;
		if (!isWanted && !before.repairs.length) {
			return;
		}
		const kept = await withoutOld(before, series, async ticket => {
			const found = await this.runtime.getTicket(place.workspace, ticket);
			return found.success && !!found.entityUri && !await this.isClosed(URI.parse(found.entityUri), found.ticketType, found.status);
		});
		if (isWanted) {
			const frames = end.chain?.frames ?? [];
			const around = new Set([place.ticket.toUpperCase(), ticketRunKey(place.folder), ...frames.map(f => f.kind === 'workflow' ? workflowTicketFolder(f.key) : f.key.toUpperCase())]);
			await this.workOn(place, withFound(kept, place.card, series, end.made), around);
		} else if (kept.repairs.length !== before.repairs.length) {
			const live = this.active.get(key);
			await (live ? this.update(live, kept) : this.save(place, kept));
		}
	}

	// ----- the work -----

	private async workOn(place: IRepairPlace, list: IIssueRepairList, around: Set<string>): Promise<void> {
		const key = place.folder.fsPath, { pause: _pause, ...rest } = list;
		const now: IIssueRepairList = { ...rest, workingSince: new Date().toISOString() };
		if (!nextRepair(now)) {
			return;
		}
		const live = this.active.get(key);
		if (live) {
			around.forEach(a => live.around.add(a));
			await this.update(live, now);
		} else {
			const series: ISeries = { place, list: now, around, unlock: hold(LIST_LOCK + key) };
			this.active.set(key, series);
			await this.update(series, now);
		}
		this.worker ??= this.work().catch(err => this.log.error('[IssueRepairs] The repairs ended with an error:', err)).finally(() => { this.worker = undefined; });
	}

	private async work(): Promise<void> {
		while (this.active.size && !this._store.isDisposed) {
			if (!await this.isQuiet()) {
				await timeout(LOOK_MS);
				continue;
			}
			const series = this.active.values().next().value!;
			const repair = nextRepair(series.list);
			if (repair) {
				await this.repair(series, repair);
			} else {
				await this.finish(series);
			}
		}
		this.waitsFor = undefined;
	}

	/** Nothing ran for a moment, in any window. */
	private async isQuiet(): Promise<boolean> {
		for (let waited = 0; ; waited += LOOK_MS) {
			const live = this.activity.getLiveRuns()[0];
			const card = [...aiAgentLiveRuns.running()][0];
			const isElsewhere = (await heldLocks()).some(l => l === TURN_LOCK || l.startsWith(RUNS_LOCK) && l !== this.windowLock);
			const busy = live?.ticketId ?? (card ? 'an AI Agent card' : hasPlannedBatch() ? 'the tickets started before' : isElsewhere ? 'another window' : undefined);
			if (busy !== this.waitsFor) {
				this.waitsFor = busy;
				this.active.forEach((_, folder) => this._onDidChange.fire(folder));
			}
			if (busy) {
				return false;
			}
			if (waited >= QUIET_MS) {
				return true;
			}
			await timeout(LOOK_MS);
		}
	}

	private async repair(series: ISeries, repair: IIssueRepair): Promise<void> {
		const { workspace } = series.place;
		const ticket = await this.runtime.getTicket(workspace, repair.path).then(t => t.success ? t : this.runtime.getTicket(workspace, repair.ticket));
		if (!ticket.success || !ticket.entityUri) {
			await this.update(series, withState(series.list, repair.ticket, 'not_done', 'Its ticket was not found'));
			return;
		}
		const uri = URI.parse(ticket.entityUri), folder = uri.path.endsWith('.md') ? URI.joinPath(uri, '..', '..') : uri;
		if (await this.isClosed(folder, ticket.ticketType, ticket.status)) {
			await this.update(series, withState(series.list, repair.ticket, 'done', ticket.status));
			return;
		}
		const canContinue = await this.hasProgress(folder, ticket.schema?.fields, ticket.customMetadata);
		let over = () => { };
		const run: ITicketRunOptions = {
			workspaceUri: workspace, ticketIdOrPath: folder.toString(), runBy: 'Workflow', runByName: `repair of an issue found by ${series.place.ticket}`,
			isCancelled: () => !!now.cancel, ...(canContinue ? { aiAgentContinue: true } : {})
		};
		const now: IRunningRepair = { series, repair, folder: folder.fsPath, run, over: new Promise<void>(resolve => { over = resolve; }) };
		const freeTurn = hold(TURN_LOCK);
		const look = mainWindow.setInterval(async () => {
			if ((await heldLocks()).some(l => l.startsWith(RUNS_LOCK) && l !== this.windowLock)) {
				now.cancel ??= 'room';
			}
		}, 2000);
		this.now = now;
		series.around.clear();
		let error: string | undefined;
		try {
			// (written before it starts: known also when the program ends in between)
			await this.update(series, withState(series.list, repair.ticket, 'repairing'));
			this.log.info(`[IssueRepairs] ${repair.ticket}: the repair ${canContinue ? 'goes on' : 'starts'} (found by ${series.place.ticket}).`);
			error = (await this.runtime.runTicket(run)).error;
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			mainWindow.clearInterval(look);
			freeTurn();
			this.now = undefined;
			over();
		}
		await this.after(now, error);
	}

	private async after({ series, repair, record, cancel }: IRunningRepair, error: string | undefined): Promise<void> {
		if (cancel === 'stop' || this.active.get(series.place.folder.fsPath) !== series) {
			return; // (the list says so already)
		}
		if (record?.stopReason === 'cancelled' || !record && cancel) {
			if (cancel === 'room') {
				await this.update(series, withState(series.list, repair.ticket, 'waiting'));
			} else {
				await this.end(series);
			}
			return;
		}
		const pause = record ? pauseOf(record) : { sentence: 'The ticket could not be run.', ...(error ? { original: error } : {}) };
		if (pause) {
			await this.pause(series, withState(series.list, repair.ticket, 'waiting'), pause);
			return;
		}
		const { state, words } = repairResult(record!);
		this.log.info(`[IssueRepairs] ${repair.ticket}: ${words ?? state}.`);
		await this.update(series, withState(series.list, repair.ticket, state, words));
	}

	private async pause(series: ISeries, list: IIssueRepairList, pause: IRepairPause): Promise<void> {
		this.log.warn(`[IssueRepairs] The repairs of ${series.place.ticket} are paused: ${pause.original ?? pause.sentence}`);
		await this.finish(series, { ...list, pause });
		this.notifications.warn(`The repairs of the issues ${series.place.ticket} found are paused. ${pause.sentence}`);
	}

	/** A person stopped it. */
	private async end(series: ISeries): Promise<void> {
		if (this.now?.series === series) {
			this.now.cancel = 'stop';
		}
		await this.finish(series, withStop(series.list));
	}

	private async finish(series: ISeries, list = series.list): Promise<void> {
		const key = series.place.folder.fsPath, { workingSince: _since, ...rest } = list;
		this.active.delete(key);
		this.shown.set(key, { list: rest, isElsewhere: false });
		this._onDidChange.fire(key);
		await this.save(series.place, rest);
		series.unlock?.();
	}

	private async update(series: ISeries, list: IIssueRepairList): Promise<void> {
		series.list = list;
		this._onDidChange.fire(series.place.folder.fsPath);
		await this.save(series.place, list);
	}

	// ----- tickets and files -----

	private async isClosed(entity: URI, type: string | undefined, status: string | undefined): Promise<boolean> {
		const folder = entity.path.endsWith('.md') ? URI.joinPath(entity, '..', '..') : entity;
		const category = (await this.explorer.getStatusInfoForTicket(folder, type ?? 'freestyle')).getCategory(status ?? '');
		return category === 'Done' || category === 'Archived' || category === 'Removed';
	}

	/** Its card was stopped before it was ready, and its progress is saved. */
	private async hasProgress(folder: URI, fields: readonly { readonly id?: string; readonly label?: string; readonly type?: string }[] | undefined, values: Readonly<Record<string, unknown>> | undefined): Promise<boolean> {
		for (const f of fields?.filter(x => x.type === 'ai_agent') ?? []) {
			const id = f.id || f.label || '', saved = pickAiAgentRunRecord(parseAiAgentTicketValue(values?.[f.label || id]));
			if (saved?.progress && saved.stopReason !== 'done' || await readInterruptedRun(this.files, aiAgentLiveRuns.cardKey(folder.fsPath, id), folder, id, saved?.lastExecuted)) {
				return true;
			}
		}
		return false;
	}

	private fileOf(folder: URI): URI {
		return URI.joinPath(folder, '.agents', REPAIRS_FILE);
	}

	private async read(place: Pick<IRepairPlace, 'folder' | 'ticket'>): Promise<IIssueRepairList> {
		const text = await this.files.readFile(this.fileOf(place.folder)).then(f => f.value.toString(), () => undefined);
		return readRepairList(text, place.ticket);
	}

	private save(place: Omit<IRepairPlace, 'card'>, list: IIssueRepairList): Promise<void> {
		return this.writes.queue(async () => {
			try {
				// (the folder is not made again when the ticket was moved or deleted)
				if (await this.files.exists(place.folder)) {
					await this.files.writeFile(this.fileOf(place.folder), VSBuffer.fromString(JSON.stringify(list, undefined, 2)));
				}
			} catch (err) {
				this.log.warn(`[IssueRepairs] The list of ${place.ticket} was not saved:`, err);
			}
		});
	}

	/** The other windows wait while something other than a repair runs here. */
	private tellWindows(): void {
		const isBusy = this.activity.getLiveRuns().some(r => !this.isPartOfRepair(r));
		if (isBusy && !this.releaseRuns) {
			this.releaseRuns = hold(this.windowLock);
		} else if (!isBusy) {
			this.releaseRuns?.();
			this.releaseRuns = undefined;
		}
	}
}

registerWorkbenchContribution2(IssueRepairRunner.ID, IssueRepairRunner, WorkbenchPhase.Eventually);
