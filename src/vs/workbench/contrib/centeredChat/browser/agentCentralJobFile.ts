/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../base/common/buffer.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { AgentLoopEvent } from '../../aiAgent/common/agentLoop.js';
import { IRunLogLine, RUN_LOG_CAPS, RUN_LOG_SMALL_AFTER, RUN_LOG_SMALL_CAPS, runLogLineText } from '../../aiAgent/common/aiAgentRunLog.js';
import { AiAgentRunRecorder, IRunLogRaw } from '../../aiAgent/common/aiAgentRunRecorder.js';
import { ownJobWords } from '../../aiAgent/common/orchestration/jobLog.js';
import { JobEvent } from '../../aiAgent/common/orchestration/jobModel.js';
import { PROTECTED_NOT_RECORDED } from '../../aiAgent/common/protectedRecord.js';
import { IJobPlace } from '../../aiAgent/browser/orchestration/jobHost.js';
import { savedJobOfFile } from '../../aiAgent/browser/orchestration/savedJob.js';
import { RunLogProtection } from '../../aiAgent/browser/runLogProtection.js';
import { chatImagesFolder } from '../common/agentCentralChatImages.js';

/*
 * AI-07: the job of one answer of Agent Central on the disk, in the folder of its chat (it goes with the chat). The lines
 * are those of the run log of an AI Agent card: what happened in the job, and its tool calls with what they gave, so both
 * are read by the same code (savedJob.ts). Nothing protected and no secret gets into it (RunLogProtection.clean).
 *
 * The file is written while the answer runs, about a second behind it. The answer never waits for it and never fails
 * because of it.
 */

const WRITE_MS = 1000;
/** After a write that failed. */
const AGAIN_MS = 10_000;

/** The file of an answer; undefined: the ids are not ones of ours. */
export function centralJobFile(root: URI, sessionId: string, answerId: string): URI | undefined {
	const folder = chatImagesFolder(root, sessionId);
	return folder && /^[A-Za-z0-9_-]{1,80}$/.test(answerId) ? URI.joinPath(folder, `${answerId}.job.jsonl`) : undefined;
}

export class CentralJobFile {
	private readonly recorder = new AiAgentRunRecorder(raw => this.add(raw));
	private waiting: IRunLogRaw[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private chain: Promise<void> = Promise.resolve();
	private bytes = 0;
	/** The last write failed: the file may end within a line. */
	private torn = false;
	private ended = false;

	/** `kept`: the chat is still there. */
	constructor(
		private readonly uri: URI,
		private readonly fileService: IFileService,
		private readonly protection: RunLogProtection,
		private readonly kept: () => boolean,
		private readonly warn: (text: string) => void,
		private readonly writeMs = WRITE_MS
	) { }

	/** Something happened in the job. */
	job(ev: JobEvent): void {
		this.recorder.job(ev);
	}

	/** An event of one of its conversations. */
	event(e: AgentLoopEvent, place: IJobPlace): void {
		this.recorder.event(e, undefined, place);
	}

	private add(raw: IRunLogRaw): void {
		if (this.ended) {
			return;
		}
		if (raw.call && raw.call.result !== undefined && this.protection.granted()) {
			raw.call.granted = true;
		}
		this.waiting.push(raw);
		this.later(this.writeMs);
	}

	private later(ms: number): void {
		this.timer ??= setTimeout(() => { void this.flush(); }, ms);
	}

	/** Writes what waits now. Never throws. */
	flush(): Promise<void> {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.chain = this.chain.then(() => this.write()).catch(err => {
			this.warn(`The job of an Agent Central answer could not be written: ${err instanceof Error ? err.message : String(err)}`);
			if (!this.ended) {
				this.later(AGAIN_MS);
			}
		});
		return this.chain;
	}

	/** The answer is over: the rest is written, nothing comes after it. */
	end(): Promise<void> {
		this.ended = true;
		return this.flush();
	}

	/** The arguments and the result of a tool call of the job, while it runs too. */
	async callText(no: number): Promise<string | undefined> {
		await this.flush();
		return (await savedJobOfFile(this.fileService, this.uri))?.callText(no);
	}

	private async write(): Promise<void> {
		const raws = this.waiting;
		if (!raws.length) {
			return;
		}
		this.waiting = [];
		try {
			const lines = (await this.protection.clean(raws)).map((line, i) => withJobWords(line, raws[i].line));
			if (this.kept()) {
				const caps = this.bytes > RUN_LOG_SMALL_AFTER ? RUN_LOG_SMALL_CAPS : RUN_LOG_CAPS;
				const data = VSBuffer.fromString(`${this.torn ? '\n' : ''}${lines.map(l => runLogLineText(l, caps)).join('\n')}\n`);
				this.torn = this.bytes > 0;
				await this.append(data);
				this.torn = false;
				this.bytes += data.byteLength;
			}
		} catch (err) {
			this.waiting = [...raws, ...this.waiting];
			throw err;
		}
		if (!this.kept()) {
			// (the user deleted the chat meanwhile, and its folder with it)
			this.ended = true;
			this.waiting = [];
			await this.fileService.del(this.uri).catch(() => { /* it is gone already */ });
		}
	}

	/** The first write takes the place of what an earlier try of the same answer left. */
	private async append(data: VSBuffer): Promise<void> {
		if (!this.bytes) {
			await this.fileService.writeFile(this.uri, data);
		} else if (this.fileService.hasCapability(this.uri, FileSystemProviderCapabilities.FileAppend)) {
			await this.fileService.writeFile(this.uri, data, { append: true });
		} else {
			// (no local disk)
			await this.fileService.writeFile(this.uri, VSBuffer.concat([(await this.fileService.readFile(this.uri)).value, data]));
		}
	}
}

/** The masks may take the ids of a job ("T1/S2") for a path; and what a call was made on is hidden with the call. */
function withJobWords(masked: IRunLogLine, raw: IRunLogLine): IRunLogLine {
	return { ...masked, ...ownJobWords(raw), ...(masked.target !== undefined && masked.call === PROTECTED_NOT_RECORDED ? { target: PROTECTED_NOT_RECORDED } : {}) };
}
