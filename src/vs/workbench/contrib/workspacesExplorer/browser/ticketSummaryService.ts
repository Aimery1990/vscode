/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { Emitter } from '../../../../base/common/event.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { basename, dirname } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { env } from '../../../../base/common/process.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IStorageService, StorageScope } from '../../../../platform/storage/common/storage.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { IOldRunProtection } from '../../aiAgent/browser/oldRunProtection.js';
import { modelForDefaultModelTask } from '../../aiAgent/browser/agentModelRouting.js';
import {
	automaticSummaryAllowed, buildTicketSummaryForAi, buildTicketSummaryPrompt, canStartAutomaticSummary, TICKET_SUMMARY_AUTO_LIMIT_ENV, TICKET_SUMMARY_AUTO_PER_HOUR, TICKET_SUMMARY_AUTO_STORAGE_KEY, entriesAfter, formatSummaryTime, ITicketSummary, ITicketSummaryForAi, ITicketSummaryLogEntry,
	ITicketSummaryService, isClosingStatusCategory, normalizeSummaryBody, parseTicketSummary, serializeTicketSummary, summaryTrigger, TICKET_SUMMARY_AI_NEWER_ENTRIES_MAX,
	TICKET_SUMMARY_FILE, TICKET_SUMMARY_NO_LOGS_MESSAGE, TICKET_SUMMARY_NO_MODEL_MESSAGE, TicketSummaryReason, TicketSummaryRefreshResult
} from '../common/ticketSummary.js';
import { readTicketStatus } from '../common/workspaceLifecycle.js';
import { IWorkspacesExplorerService } from '../common/workspacesExplorer.js';
import { onDidRecordTicketStatusChange } from './ticketChangeRecorder.js';
import { IWorklogEntryMeta, onDidSaveTicketWorklog, TicketWorklogStorage } from './ticketWorklogStorage.js';

/*
 * CI-163 (ANYAG-0704): makes and reads the ticket summaries (`<ticket>/.agents/summary.md`, see common/ticketSummary.ts).
 * It listens to new work log entries and Status changes of every ticket written in this window: 10+ entries after
 * `covers_until`, or a status of the Done / Removed category, make a new summary in the background with the model the
 * user set for AI features (Settings > AI LLM Providers > Default Model). No model: nothing happens (a log line).
 * A failure of a background summary is a log line only; a request (Refresh summary, the AI) gets the result.
 */

const NO_ENTRIES_YET_MESSAGE = 'This ticket has no work log entries yet, so there is nothing to summarize.';

function ticketFolderOfConfigDir(configDir: URI): URI {
	return basename(configDir) === '.agents' ? dirname(configDir) : configDir;
}

export class TicketSummaryService extends Disposable implements ITicketSummaryService {
	declare readonly _serviceBrand: undefined;

	/** How long a burst of new entries is waited for before the rules are checked (tests set it shorter). */
	static debounceMs = 1500;
	/** At most this many automatic summaries per hour (env ANYAGENT_TICKET_SUMMARY_AUTO_LIMIT replaces it; tests). */
	static autoPerHour = TICKET_SUMMARY_AUTO_PER_HOUR;

	private readonly _onDidChangeSummary = this._register(new Emitter<URI>());
	readonly onDidChangeSummary = this._onDidChangeSummary.event;
	private readonly _onDidChangeRunning = this._register(new Emitter<URI>());
	readonly onDidChangeRunning = this._onDidChangeRunning.event;

	private readonly running = new Map<string, Promise<TicketSummaryRefreshResult>>();
	/** A background check was asked while a job ran: check again when it ends. */
	private readonly recheck = new Set<string>();
	private readonly timers = new Map<string, { handle: ReturnType<typeof setTimeout>; closed: boolean }>();
	private readonly storage: TicketWorklogStorage;
	/** Start times of the automatic summaries of the last hour (the hourly limit). */
	private autoStarted: number[] = [];

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IAgentCredentialService private readonly credentials: IAgentCredentialService,
		@IWorkspacesExplorerService private readonly workspacesExplorerService: IWorkspacesExplorerService,
		@ILogService private readonly logService: ILogService,
		@IStorageService private readonly storageService: IStorageService,
		@IOldRunProtection private readonly oldRuns: IOldRunProtection,
	) {
		super();
		this.storage = new TicketWorklogStorage(fileService);
		// only changes by the user or the AI start automatic summaries (never workflow runs: they change hundreds of tickets)
		this._register(onDidSaveTicketWorklog(e => {
			if (canStartAutomaticSummary(e.updateBy)) {
				this.schedule(ticketFolderOfConfigDir(e.configDir), false);
			}
		}));
		this._register(onDidRecordTicketStatusChange(e => {
			if (!canStartAutomaticSummary(e.actorKind)) {
				return;
			}
			void this.isClosingStatus(ticketFolderOfConfigDir(e.configDir), e.newStatus).then(closed => {
				if (closed) {
					this.schedule(ticketFolderOfConfigDir(e.configDir), true);
				}
			});
		}));
		this._register(toDisposable(() => {
			for (const t of this.timers.values()) {
				clearTimeout(t.handle);
			}
			this.timers.clear();
		}));
	}

	private summaryUri(ticketFolder: URI): URI {
		return URI.joinPath(ticketFolder, '.agents', TICKET_SUMMARY_FILE);
	}

	private async readText(uri: URI): Promise<string | undefined> {
		try {
			return (await this.fileService.readFile(uri)).value.toString();
		} catch {
			return undefined;
		}
	}

	async read(ticketFolder: URI): Promise<ITicketSummary | undefined> {
		return parseTicketSummary(await this.readText(this.summaryUri(ticketFolder)));
	}

	isRunning(ticketFolder: URI): boolean {
		return this.running.has(ticketFolder.toString());
	}

	private async isClosingStatus(ticketFolder: URI, status: string): Promise<boolean> {
		try {
			const md = await this.readText(URI.joinPath(ticketFolder, '.agents', 'ticket.md')) ?? '';
			const type = md.match(/^-\s*\*\*(?:Ticket Type|Entity Type)\*\*:\s*(.+)$/m)?.[1]?.trim();
			const info = await this.workspacesExplorerService.getStatusInfoForTicket(ticketFolder, type);
			return isClosingStatusCategory(info.getCategory(status));
		} catch {
			return /^(done|removed)$/i.test(status.trim());
		}
	}

	/** A new entry or a closing status: check the rules a moment later (one check for a burst of entries). */
	private schedule(ticketFolder: URI, closed: boolean): void {
		const key = ticketFolder.toString();
		const prev = this.timers.get(key);
		if (prev) {
			clearTimeout(prev.handle);
		}
		const isClosed = closed || !!prev?.closed;
		const handle = setTimeout(() => {
			this.timers.delete(key);
			void this.check(ticketFolder, isClosed);
		}, TicketSummaryService.debounceMs);
		this.timers.set(key, { handle, closed: isClosed });
	}

	private async check(ticketFolder: URI, closedNow: boolean): Promise<void> {
		const key = ticketFolder.toString();
		if (this.running.has(key)) {
			this.recheck.add(key);
			return;
		}
		try {
			const summary = await this.read(ticketFolder);
			const metas = await this.storage.listWorklogMetas(ticketFolder);
			const newCount = entriesAfter(metas.map(m => ({ file: m.partFiles[0] })), summary?.coversUntil).length;
			const reason = summaryTrigger({ closedNow, newEntries: newCount });
			if (!reason) {
				return;
			}
			if (!this.storageService.getBoolean(TICKET_SUMMARY_AUTO_STORAGE_KEY, StorageScope.APPLICATION, true)) {
				this.logService.info(`[TicketSummary] ${key}: no automatic summary (${reason}): "Make ticket summaries automatically" is off.`);
				return;
			}
			const perHour = this.autoPerHour();
			const quota = automaticSummaryAllowed(this.autoStarted, Date.now(), perHour);
			this.autoStarted = quota.recent;
			if (!quota.allowed) {
				this.logService.info(`[TicketSummary] ${key}: no automatic summary (${reason}): the limit of ${perHour} automatic summaries per hour was reached. It is made on the next "Refresh summary" or AI request.`);
				return;
			}
			this.autoStarted.push(Date.now());
			const result = await this.refresh(ticketFolder, reason);
			if (result.status === 'made') {
				this.logService.info(`[TicketSummary] ${key}: summary made (${reason}, ${result.newEntries} new entries).`);
			} else if (result.status === 'no-model') {
				this.logService.info(`[TicketSummary] ${key}: no summary made (${reason}): no AI model is set up (Default Model).`);
			} else if (result.status === 'failed') {
				this.logService.warn(`[TicketSummary] ${key}: the summary could not be made (${reason}). Original error: ${result.error}`);
			}
		} catch (err) {
			this.logService.warn(`[TicketSummary] ${key}: checking the summary rules failed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	private autoPerHour(): number {
		const n = Number((env[TICKET_SUMMARY_AUTO_LIMIT_ENV] || '').trim());
		return Number.isInteger(n) && n >= 0 && (env[TICKET_SUMMARY_AUTO_LIMIT_ENV] || '').trim() !== '' ? n : TicketSummaryService.autoPerHour;
	}

	refresh(ticketFolder: URI, reason: TicketSummaryReason): Promise<TicketSummaryRefreshResult> {
		const key = ticketFolder.toString();
		const current = this.running.get(key);
		if (current) {
			return current;
		}
		const job = this.make(ticketFolder, reason).catch((err): TicketSummaryRefreshResult => {
			const error = err instanceof Error ? err.message : String(err);
			return { status: 'failed', message: `The summary could not be made: ${error}`, error };
		}).finally(() => {
			this.running.delete(key);
			this._onDidChangeRunning.fire(ticketFolder);
			if (this.recheck.delete(key)) {
				this.schedule(ticketFolder, false);
			}
		});
		this.running.set(key, job);
		this._onDidChangeRunning.fire(ticketFolder);
		return job;
	}

	private async readEntries(ticketFolder: URI, metas: readonly IWorklogEntryMeta[]): Promise<ITicketSummaryLogEntry[]> {
		const out: ITicketSummaryLogEntry[] = [];
		for (const meta of metas) {
			try {
				const entry = await this.storage.readWorklogEntry(ticketFolder, meta);
				// CI-272: before it goes to a model or a reader, and before it is cut
				out.push({ file: meta.partFiles[0], header: entry.headerText, text: await this.oldRuns.workLog(ticketFolder, entry.bodyText) });
			} catch {
				// an entry that cannot be read is left out
			}
		}
		return out;
	}

	private async make(ticketFolder: URI, reason: TicketSummaryReason): Promise<TicketSummaryRefreshResult> {
		const model = this.credentials.getDefaultModel();
		if (!model) {
			return { status: 'no-model', message: TICKET_SUMMARY_NO_MODEL_MESSAGE };
		}
		const old = await this.read(ticketFolder);
		const metas = await this.storage.listWorklogMetas(ticketFolder);
		const byFile = new Map(metas.map(m => [m.partFiles[0], m]));
		const newer = entriesAfter(metas.map(m => ({ file: m.partFiles[0] })), old?.coversUntil).map(e => byFile.get(e.file)!).filter(Boolean);
		if (newer.length === 0) {
			return { status: 'no-new-entries', message: old ? TICKET_SUMMARY_NO_LOGS_MESSAGE : NO_ENTRIES_YET_MESSAGE, summary: old };
		}
		const env = await this.storage.resolveAndEnsureTicketEnvironment(ticketFolder);
		const ticketMd = await this.readText(env.ticketMdUri) ?? '';
		const readme = await this.readText(env.readmeMdUri) ?? '';
		const title = readme.match(/^-\s*\*\*Title\*\*:\s*(.+)$/m)?.[1]?.trim();
		const entries = await this.readEntries(ticketFolder, newer);
		const prompt = buildTicketSummaryPrompt({ ticketId: env.ticketId, title, status: readTicketStatus(ticketMd), oldSummary: old && { ...old, body: await this.oldRuns.workLog(ticketFolder, old.body) }, newEntries: entries });
		// CI-193: a summary is light work: the Fast model of the Default Model's key when the model is chosen automatically
		const modelId = (await modelForDefaultModelTask('ticket.summary', this.credentials, this.storageService, model)).model;
		this.logService.info(`[TicketSummary] ${ticketFolder.toString()}: making the summary (${reason}, ${entries.length} new entries, model ${modelId}).`);
		const res = await this.credentials.executePrompt(modelId, prompt.user, prompt.system, model.providerId, model.credentialId);
		if (!res.success || !res.text?.trim()) {
			const error = res.error || 'The model returned no text.';
			return { status: 'failed', message: `The summary could not be made. Original error: ${error}`, error };
		}
		if (!await this.fileService.exists(env.ticketMdUri)) {
			// CI-294: deleted while the model worked; writing the summary would bring its folder back
			const error = 'The ticket no longer exists.';
			return { status: 'failed', message: error, error };
		}
		const summaryText = serializeTicketSummary({
			ticket: env.ticketId,
			coversUntil: newer[newer.length - 1].partFiles[0],
			updated: formatSummaryTime(new Date()),
			body: normalizeSummaryBody(res.text)
		});
		await this.fileService.writeFile(this.summaryUri(ticketFolder), VSBuffer.fromString(summaryText));
		const summary = parseTicketSummary(summaryText)!;
		this._onDidChangeSummary.fire(ticketFolder);
		return { status: 'made', message: `The summary was made from ${newer.length} new work log ${newer.length === 1 ? 'entry' : 'entries'}.`, summary, newEntries: newer.length };
	}

	async readForAi(ticketFolder: URI): Promise<ITicketSummaryForAi> {
		const summary = await this.read(ticketFolder);
		const metas = await this.storage.listWorklogMetas(ticketFolder);
		const byFile = new Map(metas.map(m => [m.partFiles[0], m]));
		const newer = entriesAfter(metas.map(m => ({ file: m.partFiles[0] })), summary?.coversUntil);
		// only the shown (newest) entries are read; the count covers all of them
		const shown = await this.readEntries(ticketFolder, newer.slice(-TICKET_SUMMARY_AI_NEWER_ENTRIES_MAX).map(e => byFile.get(e.file)!).filter(Boolean));
		return buildTicketSummaryForAi(summary && { ...summary, body: await this.oldRuns.workLog(ticketFolder, summary.body) }, shown, newer.length);
	}
}
