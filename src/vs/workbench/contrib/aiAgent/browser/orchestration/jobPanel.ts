/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../../base/browser/dom.js';
import { Disposable } from '../../../../../base/common/lifecycle.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IJobRef } from '../../common/aiAgentProgress.js';
import { parseRunLogName, RUN_LOG_FOLDER, runLogFiles } from '../../common/aiAgentRunLog.js';
import { IAiAgentChange } from '../../common/aiAgentChanges.js';
import { IAskedCounts } from '../../common/deliveryState.js';
import { IStartNow } from '../../common/orchestration/jobGraph.js';
import { IJobQuestion, JobStore } from '../../common/orchestration/jobModel.js';
import { runLogWriterOf } from '../aiAgentRunLogWriter.js';
import { IJobViewSource, JobView } from './jobView.js';
import { ISavedJob, savedJobOfFile, savedJobOfRun } from './savedJob.js';

/*
 * AI-07: the job of one run on the screen: read from the run while it goes on and as long as the window has it, from the
 * log of the run afterwards. It is the same view all the time, so nothing jumps or closes when the run ends. The AI Agent
 * card (ticket page, node settings) and the tab "Open full view" show it.
 */

/** Where the job is, as far as the page knows it now. */
export interface IJobPlaceNow {
	/** The run goes on. */
	readonly running: boolean;
	/** The job of the run that goes on, or that ended in this window. */
	readonly store?: JobStore;
	/** The job as the record of a run that is over names it. */
	readonly ref?: IJobRef;
	/** The folder that holds the run logs (`.agents`). */
	readonly folder?: URI;
	/** The first part of the names of the card's logs (runLogBase). */
	readonly logs?: string;
	/** When the run ended: the next round of the same job ends later, so its log is read again. */
	readonly at?: string;
	/** UI-249: the error of the run stands above it, with the reason why it is open. */
	readonly isWhySaid?: boolean;
}

export interface IJobPanelHost {
	readonly place: 'card' | 'node' | 'tab';
	/** Undefined: there is no window service here (then only a job in memory is shown). */
	readonly files: IFileService | undefined;
	copy(text: string): void;
	/** IJobViewHost.runText */
	runText?(): string;
	/** The log was read, or is not there: draw again. */
	read(): void;
	openFile?(path: string): void;
	shownPath?(path: string): string;
	/** Opens the job in a tab of its own (undefined: that is not possible now). */
	openTab?(): (() => void) | undefined;
	/** Undefined: a question cannot be answered now. */
	reply?(): ((question: IJobQuestion, text: string) => Promise<void>) | undefined;
	/** Undefined: no run goes on in which a task could be started now. */
	startNow?(): ((task: string) => IStartNow) | undefined;
}

/** shown: the job is drawn; reading: its log is being read; gone: there is no log of it (any more). */
export type JobPanelState = 'shown' | 'reading' | 'gone';

/** The jobs that were read last: a page that is drawn anew shows them at once. A run that is over does not change. */
const readJobs = new Map<string, ISavedJob>();
const KEPT = 5;
const LOG_GONE = 'The run log is not there any more, and the text of this call was only in it.';

export class JobPanel extends Disposable {
	readonly element = $('div.ai-agent-job');
	/** UI-223: "All steps" of the card, which stands at its bottom; the tab has it under the tasks. */
	readonly steps = $('div.ai-agent-all-steps');
	private readonly view: JobView;
	private now: IJobPlaceNow = { running: false };
	/** The job in memory; kept when the run ends. */
	private store: JobStore | undefined;
	private saved: ISavedJob | undefined;
	/** The log that is or was read, and whether that is over. */
	private log: { readonly key: string; over: boolean } | undefined;

	constructor(private readonly host: IJobPanelHost) {
		super();
		this.view = this._register(new JobView(this.element, {
			place: host.place,
			...(host.place === 'tab' ? {} : { stepsIn: this.steps }),
			callText: no => this.callText(no),
			runText: () => host.runText?.() ?? '',
			copy: text => host.copy(text),
			...(host.openFile ? { openFile: path => host.openFile!(path) } : {}),
			...(host.shownPath ? { shownPath: path => host.shownPath!(path) } : {}),
			get openTab() { return host.openTab?.(); },
			get reply() { return host.reply?.(); },
			get startNow() { return host.startNow?.(); }
		}));
	}

	/** The id of the job that is drawn. */
	get job(): string | undefined {
		return this.source()?.job.id;
	}

	draw(now: IJobPlaceNow): JobPanelState {
		this.now = now;
		if (now.store) {
			this.store = now.store;
		} else if (now.ref?.id !== this.store?.job.id) {
			this.store = undefined;
		}
		const state = this.store ? 'shown' : this.read();
		const source = this.source();
		if (source) {
			this.view.draw(source);
		}
		return state;
	}

	get callCount(): number {
		return this.view.callCount;
	}

	hasCall(no: number): boolean {
		return this.view.hasCall(no);
	}

	/** The user answered a question of a job that had ended: it stays on the screen while its next round starts. */
	goesOn = false;

	/** Draws what was drawn before. */
	drawAgain(): JobPanelState {
		return this.draw(this.now);
	}

	/** UI-254: the text with everything whole that was cut in it. */
	whole(text: string): string {
		return this.view.wholeOfText(text);
	}

	/** UI-255: something failed, and nothing put it right. */
	get hasFailed(): boolean {
		return this.view.hasFailed;
	}

	/** UI-257 */
	get asked(): IAskedCounts | undefined {
		return this.view.askedNow;
	}

	get hasChecks(): boolean {
		return this.view.hasChecks;
	}

	revealChecks(): boolean {
		return this.view.revealChecks();
	}

	revealCall(no: number): boolean {
		return this.view.revealCall(no);
	}

	private source(): IJobViewSource | undefined {
		if (this.store) {
			const { job, events, version } = this.store;
			return { job, events, version, running: this.now.running, isWhySaid: this.now.isWhySaid };
		}
		return this.saved && { job: this.saved.job, events: this.saved.events, version: this.saved.events.length, running: false, isWhySaid: this.now.isWhySaid };
	}

	/** Begins to read the log the record names, once. */
	private read(): JobPanelState {
		const { ref, folder } = this.now;
		const { files } = this.host;
		if (!ref?.log || !folder || !files) {
			this.saved = this.log = undefined;
			return 'gone';
		}
		const { at } = this.now;
		const log = { key: [folder.toString(), ref.log, ref.id, at].join(' '), over: false };
		if (this.log?.key === log.key) {
			return this.saved ? 'shown' : this.log.over ? 'gone' : 'reading';
		}
		this.log = log;
		this.saved = readJobs.get(log.key);
		if (this.saved) {
			return 'shown';
		}
		void savedJobOfRun(files, folder, ref).then(saved => {
			if (saved && at) {
				readJobs.set(log.key, saved);
				if (readJobs.size > KEPT) {
					readJobs.delete([...readJobs.keys()][0]);
				}
			}
			if (this.log === log && !this._store.isDisposed) {
				log.over = true;
				this.saved = saved;
				this.host.read();
			}
		});
		return 'reading';
	}

	/** The call as the log has it, also while the run goes on. */
	private async callText(no: number): Promise<string | undefined> {
		if (!this.store && this.saved) {
			return this.saved.callText(no);
		}
		const { files } = this.host;
		const { folder } = this.now;
		const id = this.store?.job.id;
		const name = await this.logName();
		const saved = files && folder && name ? await savedJobOfFile(files, URI.joinPath(folder, ...RUN_LOG_FOLDER, runLogFiles(name).log), id) : undefined;
		return saved ? saved.callText(no) : LOG_GONE;
	}

	/** The log of the job without its ending; of a run that goes on with everything up to now in it. */
	async logName(): Promise<string | undefined> {
		const { folder, ref, running } = this.now;
		if (!running && ref?.log) {
			return ref.log;
		}
		const logs = this.now.logs ?? parseRunLogName(runLogFiles(ref?.log ?? '').log)?.base;
		const writer = folder && logs !== undefined ? await runLogWriterOf(folder, logs) : undefined;
		await writer?.flush();
		return writer?.file ?? ref?.log;
	}
}

/** The names of changed files as the user knows them, from "What the agent changed": without the folder the agent works in. */
export function shownPathOf(path: string, changes: readonly IAiAgentChange[]): string {
	for (const c of changes) {
		if (c.open === 'file' && c.title && c.target.endsWith(c.title)) {
			const folder = c.target.slice(0, -c.title.length);
			if (path.startsWith(folder) && path.length > folder.length) {
				return path.slice(folder.length);
			}
		}
	}
	return path;
}
