/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IntervalTimer, RunOnceScheduler } from '../../../../base/common/async.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { FREESTYLE_SCHEMA_FILE_NAME, isFreestyleTicketType } from '../../customModules/common/freestyleTicket.js';
import {
	decideScheduleCheck, effectiveScheduleConfig, formatScheduleTime, IScheduleComponentConfig, IScheduleStateFile, normalizeScheduleTicketValue, parseScheduleStateFile,
	pickScheduleConfig, SCHEDULE_COMPONENT_TYPE, SCHEDULE_RUN_BY, SCHEDULE_STATE_FILE_NAME, scheduleCardsOfCanvas, scheduleStateKey, updateScheduleState
} from '../../customModules/common/scheduleComponent.js';
import { ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import { IWorkspacesExplorerService } from '../../workspacesExplorer/common/workspacesExplorer.js';
import { ITicketRunActivityService, ticketRunKey } from '../common/ticketRunActivity.js';
import { isWorkflowTicketType } from '../common/workflowTicketRun.js';
import { ITicketWorkflowRuntimeService } from './ticketWorkflowRuntime.js';

/**
 * CI-179: starts the runs of Schedule cards. While AnyAgent is open, it knows every enabled Schedule card of the managed
 * workspaces (ticket cards of template / Freestyle tickets, cards in the nodes of workflow tickets) and checks them every
 * {@link SCHEDULE_CHECK_INTERVAL_MS}: a set time that just came starts the ticket's run (like Run, recorded as
 * `Schedule`); a time that passed while the app was closed or asleep is noted as missed; a time that comes while the
 * ticket still runs is noted as skipped. The notes go to `<ticket>/.agents/schedule_state.json`, which the card shows.
 *
 * Only one window does this (`isOwner`, see the electron-browser contribution: the window with the lowest id), and the
 * run time a run was started for is written before the run starts, so a time never starts twice.
 */

export const SCHEDULE_CHECK_INTERVAL_MS = 15000;
/** The cards are found again at most this often without a file change (a safety net). */
const SCHEDULE_RESCAN_MS = 5 * 60 * 1000;
/** When the last check ran (epoch ms, application storage): times after it that passed unnoticed are "missed". */
export const SCHEDULE_LAST_CHECK_STORAGE_KEY = 'anyagent.schedule.lastCheckAt';

/** One Schedule card the scheduler watches. */
export interface IScheduledCard {
	readonly stateKey: string;
	readonly ticketFolder: URI;
	readonly workspaceRoot: URI;
	readonly ticketId: string;
	readonly cardLabel: string;
	readonly config: IScheduleComponentConfig;
}

const WATCHED_FILE_RE = /\/\.agents\/(ticket\.md|freestyle_schema\.json|workflow_flowchart\.json|template_snapshot\.json)$/i;

function isOff(v: unknown): boolean {
	return v === true || v === 'true';
}

export class TicketScheduler extends Disposable {

	private _cards: readonly IScheduledCard[] = [];
	private _lastCheckAt: number | undefined;
	private _wasOwner = false;
	private _checking = false;
	/** Ticket keys whose scheduled run was asked for and has not returned yet. */
	private readonly _starting = new Set<string>();
	/** Ticket keys that reported a run state since their scheduled start was asked for. */
	private readonly _sawRun = new Set<string>();
	private readonly _rescan: RunOnceScheduler;
	private readonly _timer = this._register(new IntervalTimer());
	private _lastScanAt = 0;

	constructor(
		private readonly _isOwner: () => Promise<boolean>,
		private readonly _now: () => number,
		@IFileService private readonly _fileService: IFileService,
		@IWorkspacesExplorerService private readonly _explorer: IWorkspacesExplorerService,
		@ICustomModulesService private readonly _modules: ICustomModulesService,
		@ITicketWorkflowRuntimeService private readonly _runtime: ITicketWorkflowRuntimeService,
		@ITicketRunActivityService private readonly _activity: ITicketRunActivityService,
		@IStorageService private readonly _storage: IStorageService,
		@ILogService private readonly _log: ILogService
	) {
		super();
		this._rescan = this._register(new RunOnceScheduler(() => { void this._isOwner().then(owner => owner ? this._scan() : undefined); }, 3000));
		this._register(_fileService.onDidFilesChange(e => {
			if ([...e.rawAdded, ...e.rawUpdated, ...e.rawDeleted].some(u => WATCHED_FILE_RE.test(u.path))) {
				this._rescan.schedule();
			}
		}));
		this._register(_modules.onDidChangeModules(() => this._rescan.schedule()));
		this._register(_explorer.onDidChangeWorkspaces(() => this._rescan.schedule()));
		this._register(_activity.onDidChangeRunState(e => {
			if (this._starting.has(ticketRunKey(e.ticketUri))) {
				this._sawRun.add(ticketRunKey(e.ticketUri));
			}
		}));
	}

	/** Starts watching: finds the cards now, then checks every {@link SCHEDULE_CHECK_INTERVAL_MS}. */
	start(): void {
		this._rescan.schedule(0);
		this._timer.cancelAndSet(() => { void this.check(); }, SCHEDULE_CHECK_INTERVAL_MS);
	}

	/** The cards found by the last scan (tests, logs). */
	get cards(): readonly IScheduledCard[] {
		return this._cards;
	}

	private async _scan(): Promise<void> {
		this._lastScanAt = this._now();
		try {
			this._cards = await this._findCards();
			this._log.info(`[Schedule] watching ${this._cards.length} Schedule card(s)${this._cards.length ? `: ${this._cards.map(c => `${c.ticketId} '${c.cardLabel}'`).join(', ')}` : ''}`);
		} catch (err) {
			this._log.warn('[Schedule] could not find the Schedule cards:', err);
		}
	}

	private async _findCards(): Promise<IScheduledCard[]> {
		const index = await this._explorer.getTicketSearchIndex();
		const cards: IScheduledCard[] = [];
		const modulesByRoot = new Map<string, Promise<Set<string>>>();
		/** Lower-case names / ids of the templates (of a workspace) that hold a Schedule card. */
		const scheduleTemplates = (root: URI) => {
			const key = root.toString();
			let p = modulesByRoot.get(key);
			if (!p) {
				p = this._modules.getCustomModules(root).then(mods => {
					const names = new Set<string>();
					for (const m of mods) {
						if ((m.fields ?? []).some(f => f?.type === SCHEDULE_COMPONENT_TYPE)) {
							for (const n of [m.id, m.name]) {
								if (n) {
									names.add(n.trim().toLowerCase().replace(/[-_\s]+/g, '_'));
								}
							}
						}
					}
					return names;
				}, () => new Set<string>());
				modulesByRoot.set(key, p);
			}
			return p;
		};
		for (const entry of index.entries) {
			if (entry.removed || entry.removedInPath || entry.category === 'Archived' || entry.category === 'Removed') {
				continue;
			}
			const folder = entry.resource.path.endsWith('.md') ? URI.joinPath(entry.resource, '..', '..') : entry.resource;
			const type = (entry.type || '').trim();
			try {
				if (isWorkflowTicketType(type)) {
					const text = await this._readText(URI.joinPath(folder, '.agents', 'workflow_flowchart.json'));
					if (!text || !text.includes(`"${SCHEDULE_COMPONENT_TYPE}"`)) {
						continue;
					}
					for (const { nodeId, card } of scheduleCardsOfCanvas(JSON.parse(text))) {
						const cardId = String(card.id || card.label || 'schedule');
						cards.push({
							stateKey: scheduleStateKey(cardId, nodeId), ticketFolder: folder, workspaceRoot: entry.workspaceResource, ticketId: entry.ticketId,
							cardLabel: String(card.label || cardId), config: pickScheduleConfig(card)
						});
					}
					continue;
				}
				if (isFreestyleTicketType(type)) {
					const text = await this._readText(URI.joinPath(folder, '.agents', FREESTYLE_SCHEMA_FILE_NAME));
					if (!text || !text.includes(`"${SCHEDULE_COMPONENT_TYPE}"`)) {
						continue;
					}
				} else if (!(await scheduleTemplates(entry.workspaceResource)).has(type.toLowerCase().replace(/[-_\s]+/g, '_'))) {
					continue;
				}
				// the ticket's own structure (snapshot / Freestyle) and its own settings, exactly as a run reads them
				const ticket = await this._runtime.getTicket(entry.workspaceResource, folder.toString());
				if (!ticket.success) {
					continue;
				}
				for (const field of (ticket.schema?.fields ?? []) as ICustomField[]) {
					if (field?.type !== SCHEDULE_COMPONENT_TYPE || isOff(field.disabled)) {
						continue;
					}
					const label = field.label || field.id;
					const own = normalizeScheduleTicketValue(ticket.customMetadata?.[label] ?? ticket.customMetadata?.[field.id]);
					cards.push({
						stateKey: scheduleStateKey(field.id || label), ticketFolder: folder, workspaceRoot: entry.workspaceResource, ticketId: ticket.ticketId || entry.ticketId,
						cardLabel: label, config: effectiveScheduleConfig(pickScheduleConfig(field), own)
					});
				}
			} catch (err) {
				this._log.warn(`[Schedule] could not read the Schedule cards of ${entry.ticketId}:`, err);
			}
		}
		return cards;
	}

	private async _readText(uri: URI): Promise<string | undefined> {
		try {
			return (await this._fileService.readFile(uri)).value.toString();
		} catch {
			return undefined;
		}
	}

	private async _readState(folder: URI): Promise<IScheduleStateFile> {
		return parseScheduleStateFile(await this._readText(URI.joinPath(folder, '.agents', SCHEDULE_STATE_FILE_NAME)));
	}

	private async _patchState(card: IScheduledCard, patch: Parameters<typeof updateScheduleState>[2]): Promise<void> {
		const uri = URI.joinPath(card.ticketFolder, '.agents', SCHEDULE_STATE_FILE_NAME);
		const next = updateScheduleState(await this._readState(card.ticketFolder), card.stateKey, patch);
		await this._fileService.writeFile(uri, VSBuffer.fromString(JSON.stringify(next, null, '\t') + '\n'));
	}

	/** One check of every card (also called by tests). */
	async check(): Promise<void> {
		if (this._checking) {
			return;
		}
		this._checking = true;
		try {
			const now = this._now();
			if (!(await this._isOwner())) {
				// another window starts the runs
				this._wasOwner = false;
				return;
			}
			if (!this._wasOwner || now - this._lastScanAt > SCHEDULE_RESCAN_MS) {
				await this._scan();
			}
			// times up to the last check (of this window, or of the window that did it before / before the app closed) are done
			const stored = this._storage.getNumber(SCHEDULE_LAST_CHECK_STORAGE_KEY, StorageScope.APPLICATION);
			const from = this._wasOwner && this._lastCheckAt !== undefined ? this._lastCheckAt : (stored !== undefined && stored <= now ? stored : now);
			this._wasOwner = true;
			for (const card of this._cards) {
				await this._checkCard(card, from, now);
			}
			this._lastCheckAt = now;
			this._storage.store(SCHEDULE_LAST_CHECK_STORAGE_KEY, now, StorageScope.APPLICATION, StorageTarget.MACHINE);
		} catch (err) {
			this._log.warn('[Schedule] check failed:', err);
		} finally {
			this._checking = false;
		}
	}

	private async _checkCard(card: IScheduledCard, from: number, now: number): Promise<void> {
		const key = ticketRunKey(card.ticketFolder);
		const state = (await this._readState(card.ticketFolder)).cards[card.stateKey];
		const lastRunFor = state?.lastRunFor ? Date.parse(state.lastRunFor) : undefined;
		const running = this._starting.has(key) || !!this._activity.getLiveRun(card.ticketFolder);
		const decision = decideScheduleCheck({ config: card.config, lastCheckAt: from, now, running, lastRunFor: Number.isFinite(lastRunFor) ? lastRunFor : undefined });
		if (decision.missed !== undefined) {
			this._log.info(`[Schedule] ${card.ticketId} '${card.cardLabel}': missed ${formatScheduleTime(decision.missed, now)} (not made up)`);
			await this._patchState(card, { lastMissed: new Date(decision.missed).toISOString() });
		}
		if (decision.skipped !== undefined) {
			this._log.info(`[Schedule] ${card.ticketId} '${card.cardLabel}': skipped ${formatScheduleTime(decision.skipped, now)} (still running)`);
			await this._patchState(card, { lastSkipped: new Date(decision.skipped).toISOString() });
		}
		if (decision.startFor !== undefined) {
			const due = decision.startFor;
			const at = formatScheduleTime(due, now);
			// written before the run starts: this time never starts twice (another window, a restart)
			await this._patchState(card, { lastRunFor: new Date(due).toISOString(), lastRunAt: new Date(now).toISOString(), lastError: undefined, lastErrorAt: undefined });
			this._log.info(`[Schedule] ${card.ticketId} '${card.cardLabel}': starting the run for ${at}`);
			this._starting.add(key);
			this._sawRun.delete(key);
			const fail = (message: string) => this._patchState(card, { lastError: message, lastErrorAt: new Date(this._now()).toISOString() }).catch(() => { });
			this._runtime.runTicket({ workspaceUri: card.workspaceRoot, ticketIdOrPath: card.ticketFolder.toString(), runBy: SCHEDULE_RUN_BY, runByName: `${card.cardLabel}, ${at.split(' ').pop()}` })
				.then(res => {
					this._log.info(`[Schedule] ${card.ticketId}: the run for ${at} ended: ${res.status}${res.error ? ` (${res.error.split('\n')[0]})` : ''}`);
					if (!res.success && !this._sawRun.has(key) && !res.stepResults?.length) {
						// the run never began (ticket gone, not readable, ...)
						void fail(`The run could not start. Original error: ${res.error || 'unknown'}`);
					}
				}, err => {
					this._log.warn(`[Schedule] ${card.ticketId}: the run for ${at} could not start:`, err);
					void fail(`The run could not start. Original error: ${err instanceof Error ? err.message : String(err)}`);
				})
				.finally(() => {
					this._starting.delete(key);
					this._sawRun.delete(key);
				});
		}
	}
}
