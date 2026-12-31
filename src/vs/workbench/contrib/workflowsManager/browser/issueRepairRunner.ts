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
import { ICardThatStarts, IIssueRepairs, IRepairPlace, setIssueRepairs } from '../../aiAgent/browser/issueRepairs.js';
import type { ISeriesProblem } from '../../aiAgent/browser/otherProblemTickets.js';
import { IAiAgentRunRecord, parseAiAgentTicketValue, pickAiAgentRunRecord } from '../../aiAgent/common/aiAgentConfig.js';
import { changeSameFolders, foldersRunChanges, IIssueRepair, IIssueRepairList, IRepairPause, IRepairsView, nextRepair, pauseOf, readRepairList, repairResult, REPAIRS_FILE, repairsView, withCameBack, withFound, withoutOld, withRest, withState, withStop } from '../../aiAgent/common/issueRepairs.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { isFreestyleTicketType } from '../../customModules/common/freestyleTicket.js';
import { getSubWorkflowDefinitionUri } from '../common/subWorkflowTicket.js';
import type { ISubWorkflowCallChain } from '../common/subWorkflowCallGraph.js';
import { hasPlannedBatch, ILiveTicketRun, ITicketRunActivityService, ticketRunKey, workflowTicketFolder } from '../common/ticketRunActivity.js';
import { isCalledBy } from '../common/runWaits.js';
import { ITicketGetResult, ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';

/** Locks all windows of the program see; a closed window loses them. The name of a run's lock says what it is (IRunSeen). */
const RUN_LOCK = 'anyagent.run:', TURN_LOCK = 'anyagent.issueRepair', LIST_LOCK = 'anyagent.issueRepairs:';

/** A run going on, or a card that is about to start, in any window. */
interface IRunSeen {
	readonly id: string;
	readonly window: string;
	/** Its ticket. */
	readonly by: string;
	/** Where it may change files; undefined: not known. */
	readonly folders?: readonly string[];
	/** It is the repair of this ticket, or part of it. */
	readonly repair?: string;
}

interface ISeries {
	place: Omit<IRepairPlace, 'card'>;
	list: IIssueRepairList;
	/** The runs around the card that found the first issues: stopped by a person, they take the repairs with them. */
	around: Set<string>;
	unlock?: () => void;
	/** The next repair, as far as it is looked up, and since when nothing is in its way. */
	next?: { readonly ticket: string; readonly folders: readonly string[] | undefined; freeSince?: number };
	/** Whose run is in its way. */
	waitsFor?: string;
}

/** The repair that runs now. */
interface IRunningRepair {
	readonly series: ISeries;
	readonly repair: IIssueRepair;
	readonly folder: string;
	readonly folders: readonly string[] | undefined;
	readonly over: Promise<void>;
	isStopped?: boolean;
	record?: IAiAgentRunRecord;
}

/** Holds a lock until `release` is called. `held`: the other windows see it now. */
function hold(name: string): { readonly release: () => void; readonly held: Promise<void> } {
	let release = () => { };
	const until = new Promise<void>(resolve => { release = resolve; });
	const held = new Promise<void>(resolve => {
		const { locks } = mainWindow.navigator;
		if (locks) {
			locks.request(name, () => { resolve(); return until; }).catch(() => resolve());
		} else {
			resolve();
		}
	});
	return { release, held };
}

/** One repair at a time, in all windows. Undefined: another window has its turn. */
function takeTurn(): Promise<(() => void) | undefined> {
	return new Promise(resolve => {
		const { locks } = mainWindow.navigator;
		if (!locks) {
			resolve(() => { });
			return;
		}
		locks.request(TURN_LOCK, { ifAvailable: true }, lock => lock ? new Promise<void>(release => resolve(release)) : resolve(undefined)).catch(() => resolve(() => { }));
	});
}

async function heldLocks(): Promise<readonly string[]> {
	try {
		return (await mainWindow.navigator?.locks?.query())?.held?.flatMap(l => l.name ? [l.name] : []) ?? [];
	} catch {
		return [];
	}
}

/**
 * CI-321: repairs the issues AI Agent cards found, one after another, each as a normal run of its ticket. A repair and a run
 * whose AI Agent cards may change files in the same folders are never at work at the same time: the next repair starts when
 * no such run is left, and a card that starts while a repair is at work waits for the end of this one repair (it is never
 * stopped halfway: that would leave half a change). Every other run goes on beside a repair. Nothing starts by itself after
 * AnyAgent was closed.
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
	private readonly writes = new Sequencer();
	private readonly window = generateUuid();
	/** The runs and cards of this window. */
	private readonly seen = new Map<string, { run: IRunSeen; release: () => void }>();
	/** `quiet`: so long nothing is in the way of a repair before it starts: what follows a run (the next ticket of a batch, "Run After ...") goes first. */
	protected readonly ms: { readonly quiet: number; readonly look: number } = { quiet: 1500, look: 500 };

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
		this._register(toDisposable(() => { this.seen.forEach(s => s.release()); this.active.forEach(s => s.unlock?.()); }));
		activity.getLiveRuns().forEach(run => this.runStarted(run));
		this._register(activity.onDidChangeRunState(e => {
			if (e.state === 'ended' && e.outcome === 'stopped') {
				for (const s of this.active.values()) {
					if (s.around.has(e.run.ticketId.toUpperCase()) || s.around.has(ticketRunKey(e.ticketUri))) {
						void this.end(s);
					}
				}
			}
			if (e.state === 'ended') {
				this.forget(e.run.runId);
			} else {
				this.runStarted(e.run);
			}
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
			return repairsView(series.list, place.card, true, this.now && this.now.series !== series ? this.now.repair.ticket : series.waitsFor);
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

	async enterCard({ chain, by, folders: asWritten, isCancelled, onWait }: ICardThatStarts): Promise<() => void> {
		const id = generateUuid(), own = this.repairOf(chain), folders = await this.real(asWritten) ?? [];
		await this.see({ id, window: this.window, by, folders, ...(own ? { repair: own.repair.ticket } : {}) });
		let waits: string | undefined;
		while (!own && folders.length && !isCancelled()) {
			const { now } = this;
			const repair = now && changeSameFolders(now.folders, folders) ? now.repair.ticket : (await this.elsewhere()).find(r => r.repair && changeSameFolders(r.folders, folders))?.repair;
			if (!repair) {
				break;
			}
			if (repair !== waits) {
				waits = repair;
				this.log.info(`[IssueRepairs] A card of ${by} waits for the repair of ${repair}.`);
				onWait(`Waits for the repair of ${repair}`);
			}
			await Promise.race([timeout(this.ms.look), ...(now ? [now.over] : [])]);
		}
		if (waits) {
			onWait(undefined);
		}
		return () => this.forget(id);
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
			if (end.isOn && !isStopped) {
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
			const series: ISeries = { place, list: now, around, unlock: hold(LIST_LOCK + key).release };
			this.active.set(key, series);
			await this.update(series, now);
		}
		this.worker ??= this.work().catch(err => this.log.error('[IssueRepairs] The repairs ended with an error:', err)).finally(() => { this.worker = undefined; });
	}

	private async work(): Promise<void> {
		while (this.active.size && !this._store.isDisposed) {
			if (!await this.workOnce()) {
				await timeout(this.ms.look);
			}
		}
	}

	/** Ends a list that is done, or runs the first repair nothing is in the way of. False: all have to wait. */
	private async workOnce(): Promise<boolean> {
		for (const series of [...this.active.values()]) {
			const repair = nextRepair(series.list);
			if (!repair) {
				await this.finish(series);
				return true;
			}
			if (series.next?.ticket !== repair.ticket) {
				series.next = { ticket: repair.ticket, folders: (await this.look(series, repair)).folders };
			}
			const { next } = series, inTheWay = await this.inTheWay(series, next.folders);
			if (inTheWay !== series.waitsFor) {
				series.waitsFor = inTheWay;
				this._onDidChange.fire(series.place.folder.fsPath);
			}
			if (inTheWay) {
				next.freeSince = undefined;
				continue;
			}
			next.freeSince ??= Date.now();
			if (Date.now() - next.freeSince >= this.ms.quiet && this.active.get(series.place.folder.fsPath) === series) {
				// (the others wait anew: what follows this repair goes first)
				this.active.forEach(s => { s.next = undefined; });
				await this.repair(series, repair);
				return true;
			}
		}
		return false;
	}

	/** Whose run has to be over before a repair that changes these folders. */
	private async inTheWay(series: ISeries, folders: readonly string[] | undefined): Promise<string | undefined> {
		if (hasPlannedBatch()) {
			return 'the tickets started before';
		}
		// (the run that found the issues, whatever it may change)
		const finder = this.activity.getLiveRuns().find(r => series.around.has(r.ticketId.toUpperCase()) || series.around.has(ticketRunKey(r.ticketUri)));
		if (finder) {
			return finder.ticketId;
		}
		const elsewhere = await this.elsewhere();
		return [...[...this.seen.values()].map(s => s.run), ...elsewhere].find(r => r.repair ? r.window !== this.window && !this.now : changeSameFolders(r.folders, folders))?.by;
	}

	/** The ticket of an issue as it is now, and where its card may change files. */
	private async look({ place: { workspace } }: ISeries, repair: IIssueRepair): Promise<{ readonly ticket?: ITicketGetResult; readonly folder?: URI; readonly folders: readonly string[] | undefined }> {
		const ticket = await this.runtime.getTicket(workspace, repair.path).then(t => t.success ? t : this.runtime.getTicket(workspace, repair.ticket));
		if (!ticket.success || !ticket.entityUri) {
			return { folders: undefined };
		}
		const uri = URI.parse(ticket.entityUri), folder = uri.path.endsWith('.md') ? URI.joinPath(uri, '..', '..') : uri;
		return { ticket, folder, folders: await this.real(foldersRunChanges(ticket.schema?.fields, ticket.customMetadata, isFreestyleTicketType(ticket.ticketType), workspace.fsPath)) };
	}

	private async repair(series: ISeries, repair: IIssueRepair): Promise<void> {
		const { workspace } = series.place, { ticket, folder, folders } = await this.look(series, repair);
		if (!ticket || !folder) {
			await this.update(series, withState(series.list, repair.ticket, 'not_done', 'Its ticket was not found'));
			return;
		}
		if (await this.isClosed(folder, ticket.ticketType, ticket.status)) {
			await this.update(series, withState(series.list, repair.ticket, 'done', ticket.status));
			return;
		}
		const canContinue = await this.hasProgress(folder, ticket.schema?.fields, ticket.customMetadata);
		if (this.active.get(series.place.folder.fsPath) !== series) {
			return; // (Stop was pressed meanwhile)
		}
		let over = () => { };
		const now: IRunningRepair = { series, repair, folder: folder.fsPath, folders, over: new Promise<void>(resolve => { over = resolve; }) };
		const id = generateUuid();
		this.now = now;
		let freeTurn: (() => void) | undefined, isRun = false, error: string | undefined;
		try {
			// (a card that starts now sees the repair, or the repair sees the card and lets it go first)
			await this.see({ id, window: this.window, by: repair.ticket, folders, repair: repair.ticket });
			if (await this.inTheWay(series, folders) || now.isStopped) {
				return;
			}
			freeTurn = await takeTurn();
			if (!freeTurn) {
				return;
			}
			series.around.clear();
			// (written before it starts: known also when the program ends in between)
			await this.update(series, withState(series.list, repair.ticket, 'repairing'));
			this.log.info(`[IssueRepairs] ${repair.ticket}: the repair ${canContinue ? 'goes on' : 'starts'} (found by ${series.place.ticket}).`);
			isRun = true;
			error = (await this.runtime.runTicket({
				workspaceUri: workspace, ticketIdOrPath: folder.toString(), runBy: 'Workflow', runByName: `repair of an issue found by ${series.place.ticket}`,
				isCancelled: () => !!now.isStopped, ...(canContinue ? { aiAgentContinue: true } : {})
			})).error;
		} catch (err) {
			error = err instanceof Error ? err.message : String(err);
		} finally {
			freeTurn?.();
			this.forget(id);
			this.now = undefined;
			over();
		}
		if (isRun) {
			await this.after(now, error);
		}
	}

	private async after({ series, repair, record, isStopped }: IRunningRepair, error: string | undefined): Promise<void> {
		if (isStopped || this.active.get(series.place.folder.fsPath) !== series) {
			return; // (the list says so already)
		}
		if (record?.stopReason === 'cancelled') {
			await this.end(series); // (Stop on the ticket of the repair)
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
			this.now.isStopped = true;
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

	// ----- the runs of all windows -----

	private see(run: IRunSeen): Promise<void> {
		this.forget(run.id);
		const { release, held } = hold(RUN_LOCK + JSON.stringify(run));
		this.seen.set(run.id, { run, release });
		return held;
	}

	private forget(id: string): void {
		this.seen.get(id)?.release();
		this.seen.delete(id);
	}

	private async elsewhere(): Promise<readonly IRunSeen[]> {
		return (await heldLocks()).filter(l => l.startsWith(RUN_LOCK)).map((l): IRunSeen => JSON.parse(l.slice(RUN_LOCK.length))).filter(r => r.window !== this.window);
	}

	/** A run counts as one that may change everything until its cards are read. */
	private runStarted(live: ILiveTicketRun): void {
		if (this.seen.has(live.runId)) {
			return;
		}
		const run: IRunSeen = { id: live.runId, window: this.window, by: live.ticketId };
		void this.see(run);
		// (who called it is noted right after this event)
		queueMicrotask(async () => {
			const repair = this.now && this.isPartOfRepair(live) ? this.now.repair.ticket : undefined;
			if (repair) {
				if (this.seen.has(run.id)) {
					void this.see({ ...run, repair });
				}
				return;
			}
			const folders = await this.foldersOf(live).catch(() => undefined);
			if (folders && this.seen.has(run.id)) {
				void this.see({ ...run, folders });
			}
		});
	}

	private async foldersOf(live: ILiveTicketRun): Promise<readonly string[] | undefined> {
		if (!live.workspace) {
			return undefined;
		}
		const workspace = URI.parse(live.workspace), folder = URI.parse(ticketRunKey(live.ticketUri));
		const ticket = await this.runtime.getTicket(workspace, folder.toString());
		const charts = await Promise.all([URI.joinPath(folder, '.agents', 'workflow_flowchart.json'), getSubWorkflowDefinitionUri(folder)]
			.map(f => this.files.readFile(f).then((r): unknown => JSON.parse(r.value.toString()), () => undefined)));
		const isWorkflow = live.kind === 'workflow' || /workflow/i.test(ticket.ticketType ?? '');
		if (!ticket.success || isWorkflow && !charts.some(c => c)) {
			return undefined;
		}
		return this.real(foldersRunChanges([ticket.schema?.fields, charts], ticket.customMetadata, isFreestyleTicketType(ticket.ticketType), workspace.fsPath));
	}

	/** Where links on the way to the folders lead. */
	private async real(folders: readonly string[] | undefined): Promise<readonly string[] | undefined> {
		return folders && Promise.all(folders.map(async f => (await this.files.realpath(URI.file(f)).catch(() => undefined))?.fsPath ?? f));
	}
}

registerWorkbenchContribution2(IssueRepairRunner.ID, IssueRepairRunner, WorkbenchPhase.Eventually);
