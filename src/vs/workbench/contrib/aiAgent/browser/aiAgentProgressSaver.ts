/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { runWhenGlobalIdle } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { IDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IAiAgentRunInProgress, interruptedRunOf, runInProgressPath } from '../common/aiAgentRunInProgress.js';

/** Shortest time between two saves of one run. */
export const PROGRESS_SAVE_GAP_MS = 5000;

const lockName = (cardKey: string) => `anyagent-ai-agent-run:${cardKey}`;

/**
 * CI-248: saves the progress of a running AI Agent card after its steps: the first step at once, then at most every 5 s,
 * when the window is idle, one write after the other, the file replaced in one go. While the run goes on it holds a lock
 * all windows see, which a closed or crashed window loses: so a file without the lock is an interrupted run.
 */
export class AiAgentProgressSaver {
	private make: (() => IAiAgentRunInProgress | Promise<IAiAgentRunInProgress>) | undefined;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private idle: IDisposable | undefined;
	private writing: Promise<void> = Promise.resolve();
	private last = 0;
	private ended = false;
	private unlock: (() => void) | undefined;

	constructor(
		cardKey: string,
		private readonly cardId: string,
		/** The ticket folder now (undefined: the ticket is gone). */
		private readonly folder: () => Promise<URI | undefined>,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
		private readonly gap = PROGRESS_SAVE_GAP_MS
	) {
		const held = new Promise<void>(resolve => { this.unlock = resolve; });
		mainWindow.navigator?.locks?.request(lockName(cardKey), () => held).catch(() => { /* no locks here */ });
	}

	/** A step ended. `make` is called when the progress is written, so it holds the newest state. */
	stepDone(make: () => IAiAgentRunInProgress | Promise<IAiAgentRunInProgress>): void {
		this.make = make;
		if (this.ended || this.timer !== undefined || this.idle) {
			return;
		}
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.idle = runWhenGlobalIdle(() => { this.idle = undefined; this.write(); }, 1000);
		}, Math.max(0, this.last + this.gap - Date.now()));
	}

	private write(): void {
		const make = this.make;
		if (!make || this.ended) {
			return;
		}
		this.make = undefined;
		this.last = Date.now();
		this.writing = this.writing.then(async () => {
			try {
				const text = JSON.stringify(await make());
				const folder = await this.folder();
				if (!folder || this.ended) {
					return;
				}
				const file = URI.joinPath(folder, ...runInProgressPath(this.cardId));
				const atomic = this.fileService.hasCapability(file, FileSystemProviderCapabilities.FileAtomicWrite);
				await this.fileService.writeFile(file, VSBuffer.fromString(text), atomic ? { atomic: { postfix: '.tmp' } } : undefined);
			} catch (err) {
				this.logService.warn(`[AiAgentProgressSaver] The progress of a running AI Agent card could not be saved: ${err instanceof Error ? err.message : String(err)}`);
			}
		});
	}

	/** The run ended: nothing more is written. */
	async end(): Promise<void> {
		this.ended = true;
		clearTimeout(this.timer);
		this.idle?.dispose();
		await this.writing;
	}

	/** The run's result is in the ticket value: the file goes. */
	async remove(): Promise<void> {
		await this.end();
		try {
			const folder = await this.folder();
			const file = folder && URI.joinPath(folder, ...runInProgressPath(this.cardId));
			if (file && await this.fileService.exists(file)) {
				await this.fileService.del(file);
			}
		} catch (err) {
			// (a value saved later wins over the file, so a file that stays changes nothing)
			this.logService.warn(`[AiAgentProgressSaver] The progress file of an ended run could not be removed: ${err instanceof Error ? err.message : String(err)}`);
		}
	}

	/** Other windows may show the card as not running. */
	release(): void {
		void this.end();
		this.unlock?.();
		this.unlock = undefined;
	}
}

/** The interrupted run of a card (undefined: none, or the card runs now in a window). `lastExecuted`: of the run its ticket value holds. */
export async function readInterruptedRun(fileService: IFileService, cardKey: string, ticketFolder: URI, cardId: string, lastExecuted: string | undefined): Promise<IAiAgentRunInProgress | undefined> {
	const file = URI.joinPath(ticketFolder, ...runInProgressPath(cardId));
	try {
		if (!(await fileService.exists(file))) {
			return undefined;
		}
		const run = interruptedRunOf((await fileService.readFile(file)).value.toString(), lastExecuted);
		if (!run) {
			return undefined;
		}
		const locks = await mainWindow.navigator?.locks?.query();
		return locks?.held?.some(l => l.name === lockName(cardKey)) ? undefined : run;
	} catch {
		return undefined;
	}
}
