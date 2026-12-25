/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { isEqual } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { FileSystemProviderCapabilities, IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { IRunLogLine, newestRunLog, parseRunLogLines, readableEveryMs, RUN_LOG_CAPS, RUN_LOG_FOLDER, RUN_LOG_READABLE_MS, RUN_LOG_SMALL_AFTER, RUN_LOG_SMALL_CAPS, runLogFiles, runLogLineText, runLogStem, runLogsToRemove, RunLogState, RunLogView } from '../common/aiAgentRunLog.js';
import { IRunLogRaw, RUN_LOG_STEP_FIELDS } from '../common/aiAgentRunRecorder.js';
import { RunLogRounds } from '../common/aiAgentRunRounds.js';
import { JOB_LINE, ownJobWords } from '../common/orchestration/jobLog.js';
import { PROTECTED_NOT_RECORDED } from '../common/protectedRecord.js';
import { RunLogProtection } from './runLogProtection.js';

/** Lines wait this long for others, so a step is in the file about a second after it ended. */
export const RUN_LOG_WRITE_MS = 1000;
/** A log of this size is not continued: Continue starts a new one that names it. */
const CONTINUE_MAX_BYTES = 30 * 1024 * 1024;
/** The short record of earlier rounds is written in lines of so many characters. */
const KEPT_LINE_CHARS = 5000;
/** Lines that could not be written yet are kept up to this many (then the oldest go, which the log says). */
const WAITING_MAX = 2000;

const lockName = (file: URI) => `anyagent-ai-agent-log:${file.fsPath}`;

/** The logs written by this window now. */
const writing = new Set<AiAgentRunLogWriter>();

const message = (err: unknown) => err instanceof Error ? err.message : String(err);

async function readView(fileService: IFileService, file: URI): Promise<{ view: RunLogView; size: number; last?: IRunLogLine }> {
	const buffer = (await fileService.readFile(file)).value;
	const text = buffer.toString();
	const view = new RunLogView();
	let last: IRunLogLine | undefined;
	// in parts, so a long log does not hold the window
	for (let at = 0; at < text.length;) {
		const cut = text.indexOf('\n', at + 512 * 1024);
		const end = cut < 0 ? text.length : cut + 1;
		for (const l of parseRunLogLines(text.slice(at, end))) {
			view.add(l);
			last = l;
		}
		at = end;
		if (at < text.length) {
			await timeout(0);
		}
	}
	return { view, size: buffer.byteLength, ...(last ? { last } : {}) };
}

/** The newest lines, at most WAITING_MAX. AI-07: the lines of a job all stay: Continue makes the job from them (they are in the memory of the run anyway). */
function newestWaiting(raws: IRunLogRaw[]): IRunLogRaw[] {
	let over = raws.length > WAITING_MAX ? raws.filter(r => r.line.t !== JOB_LINE).length - WAITING_MAX : 0;
	return over > 0 ? raws.filter(r => r.line.t === JOB_LINE || over-- <= 0) : raws;
}

/** AI-07: the masks may take the ids of a job ("T1/S2") for a path; and what a call was made on is hidden with the call. */
function withJobWords(masked: IRunLogLine, raw: IRunLogLine): IRunLogLine {
	const own = ownJobWords(raw);
	return Object.keys(own).length ? { ...masked, ...own, ...(masked.target !== undefined && masked.call === PROTECTED_NOT_RECORDED ? { target: PROTECTED_NOT_RECORDED } : {}) } : masked;
}

async function writeReadable(fileService: IFileService, file: URI, text: string): Promise<void> {
	const atomic = fileService.hasCapability(file, FileSystemProviderCapabilities.FileAtomicWrite);
	await fileService.writeFile(file, VSBuffer.fromString(text), atomic ? { atomic: { postfix: '.tmp' } } : undefined);
}

/**
 * CI-254: writes the log of one run while it goes on: lines are collected for a second, checked (runLogProtection.ts)
 * and added to the end of the file (the file is never read or written whole while a run goes on), one write after the
 * other. A problem is a warning in AnyAgent's own log; the run never waits for the log and never fails because of it.
 */
export class AiAgentRunLogWriter {
	private waiting: IRunLogRaw[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	private readableTimer: ReturnType<typeof setTimeout> | undefined;
	private chain: Promise<void> = Promise.resolve();
	private stem: string | undefined;
	private view = new RunLogView();
	private bytes = 0;
	/** The steps of the earlier rounds in this log. */
	private offset = 0;
	private round: number | undefined;
	/** The first lines of this round that are not in the file yet. */
	private before: IRunLogLine[] = [];
	/** The last write failed: the file may end within a line. */
	private torn = false;
	private lost = 0;
	private shown = -1;
	/** The size of the readable version made last (a long one is made less often). */
	private readableBytes = 0;
	/** UI-211: this log does not have the earlier rounds of the run: it keeps their short record. */
	private keepsEarlier = false;
	private ended = false;
	private unlock: (() => void) | undefined;
	private warned = 0;
	/** How long the writes took (said in AnyAgent's own log when the run ends). */
	private readonly times: number[] = [];

	constructor(
		private readonly base: string,
		/** The folder that holds `.agents` (undefined: it is gone). */
		private readonly folder: () => Promise<URI | undefined>,
		/** Continue: goes on in the card's newest log. */
		private readonly goesOn: boolean,
		private readonly fileService: IFileService,
		private readonly logService: ILogService,
		readonly protection: RunLogProtection = new RunLogProtection(),
		private readonly delays: { readonly write: number; readonly readable: number } = { write: RUN_LOG_WRITE_MS, readable: RUN_LOG_READABLE_MS }
	) {
		writing.add(this);
	}

	/** Never throws, never waits. */
	add(raw: IRunLogRaw): void {
		if (this.ended) {
			return;
		}
		if (raw.call && raw.call.result !== undefined && this.protection.granted()) {
			raw.call.granted = true;
		}
		this.waiting.push(raw);
		const kept = newestWaiting(this.waiting);
		this.lost += this.waiting.length - kept.length;
		this.waiting = kept;
		this.timer ??= setTimeout(() => { this.timer = undefined; void this.flush(); }, this.delays.write);
	}

	/** Writes what waits now. */
	flush(): Promise<void> {
		clearTimeout(this.timer);
		this.timer = undefined;
		this.chain = this.chain.then(() => this.write()).catch(err => this.warn('could not be written', err));
		return this.chain;
	}

	private warn(what: string, err: unknown): void {
		if (Date.now() - this.warned > 60_000) {
			this.warned = Date.now();
			this.logService.warn(`[AiAgentRunLog] The log of a running AI Agent card ${what}: ${message(err)}`);
		}
	}

	private async write(): Promise<void> {
		if (!this.waiting.length) {
			return;
		}
		const raws = this.waiting;
		this.waiting = [];
		const started = performance.now();
		let lines: IRunLogLine[];
		try {
			lines = (await this.protection.clean(raws)).map((l, i) => withJobWords(l, raws[i].line));
		} catch (err) {
			// (not written without the check; what the job needs is checked again with the next lines)
			const job = raws.filter(r => r.line.t === JOB_LINE);
			this.lost += raws.length - job.length;
			this.waiting = [...job, ...this.waiting];
			throw err;
		}
		try {
			const folder = await this.folder();
			if (!folder) {
				throw new Error('the ticket is gone');
			}
			const dir = URI.joinPath(folder, ...RUN_LOG_FOLDER);
			if (!this.stem) {
				this.before = await this.open(dir, lines[0]);
			}
			const shifted = [...this.before, ...(this.lost ? [{ t: 'notice', at: new Date().toISOString(), text: `${this.lost} lines of this log could not be written.` }] : []), ...lines.flatMap(l => this.earlierLines(l)).map(l => this.shift(l))];
			this.addRounds(shifted);
			const caps = this.bytes > RUN_LOG_SMALL_AFTER ? RUN_LOG_SMALL_CAPS : RUN_LOG_CAPS;
			const data = VSBuffer.fromString(`${this.torn ? '\n' : ''}${shifted.map(l => runLogLineText(l, caps)).join('\n')}\n`);
			this.torn = true;
			await this.append(URI.joinPath(dir, runLogFiles(this.stem!).log), data);
			this.torn = false;
			this.lost = 0;
			this.before = [];
			this.bytes += data.byteLength;
			shifted.forEach(l => this.view.add(l));
			if (this.times.length < 5000) {
				this.times.push(performance.now() - started);
			}
			this.readableTimer ??= setTimeout(() => { this.readableTimer = undefined; void this.makeReadable(); }, this.shown < 0 ? 0 : readableEveryMs(this.readableBytes, this.delays.readable));
		} catch (err) {
			// tried again with the next lines
			this.waiting = newestWaiting([...raws, ...this.waiting]);
			if (!this.ended) {
				this.timer ??= setTimeout(() => { this.timer = undefined; void this.flush(); }, 10_000);
			}
			throw err;
		}
	}

	/** UI-211: the short record of the earlier rounds, only in a log that does not have them. */
	private earlierLines(l: IRunLogLine): IRunLogLine[] {
		if (l.t !== 'earlier_rounds') {
			return [l];
		}
		const text = this.keepsEarlier && typeof l.text === 'string' ? l.text : '';
		return Array.from({ length: Math.ceil(text.length / KEPT_LINE_CHARS) }, (_, i) => ({ ...l, text: text.slice(i * KEPT_LINE_CHARS, (i + 1) * KEPT_LINE_CHARS) }));
	}

	/** UI-211: the `run_end` line has the list of the rounds, so listing the runs reads only the end of a log. */
	private addRounds(lines: IRunLogLine[]): void {
		const at = lines.findIndex(l => l.t === 'run_end');
		if (at >= 0) {
			const track = this.view.track.clone();
			lines.slice(0, at + 1).forEach(l => track.add(l));
			lines[at] = { ...lines[at], ...track.summary() };
		}
	}

	private async append(file: URI, data: VSBuffer): Promise<void> {
		if (this.fileService.hasCapability(file, FileSystemProviderCapabilities.FileAppend)) {
			await this.fileService.writeFile(file, data, { append: true });
			return;
		}
		// (no local disk)
		const had = await this.fileService.exists(file) ? (await this.fileService.readFile(file)).value : VSBuffer.alloc(0);
		await this.fileService.writeFile(file, VSBuffer.concat([had, data]));
	}

	private shift(l: IRunLogLine): IRunLogLine {
		// (a line of a job has no step, and its `round` is the round of the job)
		if (!this.offset || l.t === JOB_LINE) {
			return l;
		}
		const moved: Record<string, unknown> = {};
		for (const k of RUN_LOG_STEP_FIELDS) {
			const v = l[k];
			moved[k] = typeof v === 'number' ? v + this.offset : Array.isArray(v) ? v.map(x => typeof x === 'number' ? x + this.offset : x) : v;
		}
		return { ...l, ...moved, round: this.round };
	}

	/** Chooses the file: the card's newest log for Continue, else a new one; old ones go. Returns the lines to write first. */
	private async open(dir: URI, first: IRunLogLine): Promise<IRunLogLine[]> {
		let files: { name: string; size: number }[] = [];
		try {
			files = ((await this.fileService.resolve(dir, { resolveMetadata: true })).children ?? []).filter(c => !c.isDirectory).map(c => ({ name: c.name, size: c.size ?? 0 }));
		} catch { /* the folder is made with the first line */ }
		const at = first.at;
		const before: IRunLogLine[] = [];
		const newest = newestRunLog(files.map(f => f.name), this.base);
		let stem: string | undefined;
		this.round = typeof first.round === 'number' ? first.round : undefined;
		if (this.goesOn && newest && (files.find(f => f.name === newest)?.size ?? 0) <= CONTINUE_MAX_BYTES) {
			try {
				const { view, size, last } = await readView(this.fileService, URI.joinPath(dir, newest));
				if (view.count) {
					stem = newest.replace(/\.log\.jsonl$/, '');
					this.view = view;
					this.bytes = size;
					this.offset = view.lastStep;
					// the last line may have been cut by the crash
					this.torn = true;
					if (!view.ended) {
						before.push({ t: 'interrupted', at, last_line_at: last?.at, after_step: view.lastStep });
					}
				}
			} catch (err) {
				this.warn('of the earlier round could not be read', err);
			}
		}
		if (!stem) {
			const names = new Set(files.map(f => f.name));
			const time = new Date(Date.parse(at) || Date.now());
			for (let n = 1; !stem || names.has(runLogFiles(stem).log); n++) {
				stem = runLogStem(this.base, time, n);
			}
			this.keepsEarlier = this.goesOn;
			if (this.goesOn) {
				before.push({ ...first, t: 'run_start', continued_from: newest, note: newest ? 'The log of the earlier rounds is a file of its own.' : 'There is no log of the earlier rounds.' });
			}
		}
		this.stem = stem;
		const file = URI.joinPath(dir, runLogFiles(stem).log);
		const held = new Promise<void>(resolve => { this.unlock = resolve; });
		mainWindow.navigator?.locks?.request(lockName(file), () => held).catch(() => { /* no locks here */ });
		void this.removeOld(dir, files, stem);
		return before;
	}

	private async removeOld(dir: URI, files: { name: string; size: number }[], stem: string): Promise<void> {
		try {
			const held = await runLogsHeld();
			for (const name of runLogsToRemove(files, this.base, stem)) {
				const log = URI.joinPath(dir, name.replace(/\.log\.md$/, '.log.jsonl'));
				if (!held(log)) {
					await this.fileService.del(URI.joinPath(dir, name));
				}
			}
		} catch (err) {
			this.warn('is written, but an old one could not be removed', err);
		}
	}

	private makeReadable(): Promise<void> {
		this.chain = this.chain.then(async () => {
			const folder = this.stem && this.view.count !== this.shown ? await this.folder() : undefined;
			if (folder && this.stem) {
				const names = runLogFiles(this.stem);
				const count = this.view.count;
				const text = this.view.render(this.view.ended ? 'ended' : 'running', names.log, Date.now(), readableEveryMs(this.readableBytes, this.delays.readable));
				await writeReadable(this.fileService, URI.joinPath(folder, ...RUN_LOG_FOLDER, names.readable), text);
				this.readableBytes = text.length;
				this.shown = count;
			}
		}).catch(err => this.warn('could not be made readable', err));
		return this.chain;
	}

	/** The log file this writer writes, when it is `name` in `dir`. */
	async writes(dir: URI, name: string | undefined): Promise<boolean> {
		const folder = await this.folder();
		return !!folder && isEqual(URI.joinPath(folder, ...RUN_LOG_FOLDER), dir) && (!this.stem || !name || runLogFiles(this.stem).log === name);
	}

	/** The readable version with everything up to now. */
	async readable(): Promise<URI | undefined> {
		await this.flush();
		this.shown = -1;
		await this.makeReadable();
		const folder = await this.folder();
		return folder && this.stem ? URI.joinPath(folder, ...RUN_LOG_FOLDER, runLogFiles(this.stem).readable) : undefined;
	}

	get isFor(): string {
		return this.base;
	}

	/** UI-211: the file of this run (undefined until its first line), its rounds so far, and its readable text now. */
	get file(): string | undefined {
		return this.stem;
	}

	get rounds(): RunLogRounds {
		return this.view.track;
	}

	async text(): Promise<string> {
		await this.flush();
		return this.view.render(this.view.ended ? 'ended' : 'running', runLogFiles(this.stem!).log, Date.now(), readableEveryMs(this.readableBytes, this.delays.readable));
	}

	/** The run ended: the rest is written, the log stays. */
	async end(): Promise<void> {
		if (this.ended) {
			return;
		}
		this.ended = true;
		await this.flush();
		clearTimeout(this.readableTimer);
		await this.makeReadable();
		clearTimeout(this.timer);
		this.unlock?.();
		writing.delete(this);
		const n = this.times.length;
		if (n) {
			const mean = (t: readonly number[]) => (t.reduce((x, y) => x + y, 0) / t.length).toFixed(1);
			this.logService.info(`[AiAgentRunLog] ${this.stem}: ${this.view.lastStep} steps, ${this.bytes} bytes, ${n} writes of ${mean(this.times)} ms (first 50: ${mean(this.times.slice(0, 50))} ms, last 50: ${mean(this.times.slice(-50))} ms, longest ${Math.max(...this.times).toFixed(1)} ms).`);
		}
	}
}

/** The folder that holds the `.agents` of a workflow (its file is in a folder, or in `.agents` itself). */
export function runLogFolderOfWorkflow(workflowUri: URI): URI {
	const folder = /\.(json|workflow)$/i.test(workflowUri.path) ? URI.joinPath(workflowUri, '..') : workflowUri;
	return folder.path.endsWith('/.agents') ? URI.joinPath(folder, '..') : folder;
}

/** Whether a card has a log (`folder` holds `.agents`; `base`: runLogBase). */
export async function hasRunLog(fileService: IFileService, folder: URI, base: string): Promise<boolean> {
	if (await runLogWriterOf(folder, base)) {
		return true;
	}
	try {
		return !!newestRunLog(((await fileService.resolve(URI.joinPath(folder, ...RUN_LOG_FOLDER))).children ?? []).map(c => c.name), base);
	} catch {
		return false;
	}
}

/** UI-211: the run this window writes to a log of a card now. */
export async function runLogWriterOf(folder: URI, base: string): Promise<AiAgentRunLogWriter | undefined> {
	for (const w of writing) {
		if (w.isFor === base && await w.writes(URI.joinPath(folder, ...RUN_LOG_FOLDER), undefined)) {
			return w;
		}
	}
	return undefined;
}

/** The logs a window writes to now. */
export async function runLogsHeld(): Promise<(file: URI) => boolean> {
	const held = new Set(((await mainWindow.navigator?.locks?.query())?.held ?? []).map(l => l.name));
	return file => held.has(lockName(file));
}

/** UI-211: the readable text of one log (made from the whole log, nothing is written). */
export async function runLogText(fileService: IFileService, folder: URI, base: string, stem: string): Promise<{ readonly text: string; readonly running: boolean }> {
	const w = await runLogWriterOf(folder, base);
	if (w?.file === stem) {
		return { text: await w.text(), running: !w.rounds.rounds.at(-1)?.state };
	}
	const name = runLogFiles(stem).log;
	const file = URI.joinPath(folder, ...RUN_LOG_FOLDER, name);
	const running = (await runLogsHeld())(file);
	const { view } = await readView(fileService, file);
	const state: RunLogState = view.ended ? 'ended' : running ? 'running' : 'interrupted';
	return { text: view.render(state, name, Date.now()), running: state === 'running' };
}

/** The readable log of a card's newest run (UI-211: or of the run `stem`), made up to now; undefined when the card has no log. Also for a run that goes on. */
export async function readableLogOfCard(fileService: IFileService, folder: URI, base: string, stem?: string): Promise<URI | undefined> {
	const dir = URI.joinPath(folder, ...RUN_LOG_FOLDER);
	let newest: string | undefined;
	try {
		newest = stem ? runLogFiles(stem).log : newestRunLog(((await fileService.resolve(dir)).children ?? []).map(c => c.name), base);
	} catch {
		newest = undefined;
	}
	for (const w of writing) {
		if (w.isFor === base && (!stem || w.file === stem) && await w.writes(dir, newest)) {
			const file = await w.readable();
			if (file && await fileService.exists(file)) {
				return file;
			}
		}
	}
	if (!newest) {
		return undefined;
	}
	const log = URI.joinPath(dir, newest);
	const file = URI.joinPath(dir, newest.replace(/\.jsonl$/, '.md'));
	const held = (await runLogsHeld())(log);
	const { view } = await readView(fileService, log);
	const state: RunLogState = view.ended ? 'ended' : held ? 'running' : 'interrupted';
	if (state !== 'running' || !(await fileService.exists(file))) {
		// (a run of another window makes its own)
		await writeReadable(fileService, file, view.render(state, newest, Date.now()));
	}
	return file;
}
