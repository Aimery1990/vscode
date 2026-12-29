/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { VSBuffer } from '../../../../base/common/buffer.js';
import { hasKey } from '../../../../base/common/types.js';
import { URI } from '../../../../base/common/uri.js';
import { getCodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { Range } from '../../../../editor/common/core/range.js';
import { ScrollType } from '../../../../editor/common/editorCommon.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { IAiAgentRunRecord } from '../common/aiAgentConfig.js';
import { IAiAgentRunInProgress } from '../common/aiAgentRunInProgress.js';
import { buildRunList, IRunList, IRunLogFacts, ISavedRun, savedRunOfProgress, savedRunOfRecord, shortRecordPage } from '../common/aiAgentRunList.js';
import { parseRunLogLines, parseRunLogName, RUN_LOG_FOLDER, runLogLineOf, shortRecordFile } from '../common/aiAgentRunLog.js';
import { RunLogRounds, scanRunLog } from '../common/aiAgentRunRounds.js';
import { DONE_CONDITIONALLY, NOT_CHECKED } from '../common/deliveryState.js';
import { isNotChecked } from '../common/orchestration/askedFor.js';
import { jobOfEvents } from '../common/orchestration/jobModel.js';
import { savedJobOfFile } from './orchestration/savedJob.js';
import { IAgentPermissionsService } from './agentPermissionsService.js';
import { hasRunLog, readableLogOfCard, runLogsHeld, runLogText, runLogWriterOf } from './aiAgentRunLogWriter.js';
import { RunLogProtection } from './runLogProtection.js';

/** The last line of a log (at most 15,500 characters) is in so many bytes at its end. */
const END_BYTES = 64 * 1024;
const PART_BYTES = 1024 * 1024;
const CACHE_MAX = 300;

/** What was read of a log: a log only grows, so later only its new part is read. */
interface IReadLog {
	readonly rounds: RunLogRounds;
	/** Bytes read (whole lines). */
	readonly read: number;
	readonly size: number;
	readonly mtime: number;
}
const cache = new Map<string, IReadLog>();

/** UI-257: what `shownRounds` read, by file, size and time. */
const shown = new Map<string, readonly boolean[]>();

/** A round that was done conditionally, as the user reads it: the log has its saved words, and its job says how much was not checked. */
async function shownRounds(fileService: IFileService, file: URI, size: number, mtime: number, log: RunLogRounds): Promise<RunLogRounds> {
	if (!log.rounds.some(r => r.open === DONE_CONDITIONALLY)) {
		return log;
	}
	const key = `${file.toString()} ${size} ${mtime}`;
	let isUnchecked = shown.get(key);
	if (!isUnchecked) {
		const events = (await savedJobOfFile(fileService, file).catch(() => undefined))?.events ?? [];
		isUnchecked = log.rounds.map(r => {
			const job = r.open === DONE_CONDITIONALLY ? jobOfEvents(events.filter(ev => Date.parse(ev.at) <= Date.parse(r.last))) : undefined;
			return !!job && isNotChecked(job);
		});
		shown.set(key, isUnchecked);
		if (shown.size > CACHE_MAX) {
			shown.delete(shown.keys().next().value!);
		}
	}
	const out = log.clone();
	out.rounds = out.rounds.map((r, i) => isUnchecked[i] ? { ...r, open: NOT_CHECKED } : r);
	return out;
}

const message = (err: unknown) => err instanceof Error ? err.message : String(err);

/** The rounds of a log file, from its last line when the run has ended, else from a quick look through its lines. */
export async function readRunLogRounds(fileService: IFileService, file: URI, size: number, mtime: number): Promise<RunLogRounds> {
	const key = file.toString();
	const had = cache.get(key);
	if (had && had.size === size && had.mtime === mtime) {
		return had.rounds;
	}
	const part = async (position: number, length: number) => (await fileService.readFile(file, { position, length })).value;
	const keep = (rounds: RunLogRounds, read: number) => {
		cache.delete(key);
		cache.set(key, { rounds, read, size, mtime });
		if (cache.size > CACHE_MAX) {
			cache.delete(cache.keys().next().value!);
		}
		return rounds;
	};
	const end = (await part(Math.max(0, size - END_BYTES), END_BYTES)).toString().trimEnd();
	const ended = RunLogRounds.ofEnd(parseRunLogLines(end.slice(end.lastIndexOf('\n') + 1))[0]);
	if (ended) {
		return keep(ended, 0);
	}
	const goesOn = had && had.read > 0 && had.read <= size ? had : undefined;
	const rounds = goesOn ? goesOn.rounds.clone() : new RunLogRounds();
	let at = goesOn?.read ?? 0;
	for (let length = PART_BYTES; at < size;) {
		const bytes = await part(at, Math.min(length, size - at));
		const whole = bytes.buffer.lastIndexOf(10) + 1;
		if (whole > 0) {
			scanRunLog(bytes.slice(0, whole).toString(), rounds);
			at += whole;
			await timeout(0); // (a long log does not hold the window)
		} else if (at + bytes.byteLength >= size || !bytes.byteLength) {
			break; // a line that is not written to its end yet
		} else {
			length *= 2;
		}
	}
	return keep(rounds, at);
}

export interface IRunHistoryPlace {
	/** The folder that holds `.agents`. */
	readonly folder: URI;
	/** The first part of the names of the card's logs (runLogBase). */
	readonly base: string;
	readonly card: string;
	readonly ticket?: string;
	/** What is saved of the card's runs beside the logs. */
	readonly saved: () => { readonly record?: IAiAgentRunRecord; readonly interrupted?: IAiAgentRunInProgress };
}

/** UI-211 (ANYAG-1057): the runs of one AI Agent card: the list, and opening one of them. */
export class AiAgentRunHistory {
	readonly key: string;
	private readonly protection: RunLogProtection;

	constructor(
		readonly place: IRunHistoryPlace,
		@IFileService private readonly fileService: IFileService,
		@IEditorService private readonly editorService: IEditorService,
		@INotificationService private readonly notificationService: INotificationService,
		@IAgentPermissionsService permissions: IAgentPermissionsService
	) {
		this.key = `${place.folder.toString()} ${place.base}`;
		this.protection = new RunLogProtection({
			permissions, fileService, mayShowProtected: async () => true,
			context: () => ({ allowedFolders: [place.folder.fsPath], permissions: [], who: '', whereToAdd: '' })
		});
	}

	private savedRuns(): (ISavedRun | undefined)[] {
		const { record, interrupted } = this.place.saved();
		return [savedRunOfProgress(interrupted), savedRunOfRecord(record)];
	}

	/** Whether there is a run to open. */
	async any(): Promise<boolean> {
		return this.savedRuns().some(s => !!s) || await hasRunLog(this.fileService, this.place.folder, this.place.base);
	}

	async list(): Promise<IRunList> {
		const dir = URI.joinPath(this.place.folder, ...RUN_LOG_FOLDER);
		const [held, writer] = await Promise.all([runLogsHeld(), runLogWriterOf(this.place.folder, this.place.base)]);
		let files: { name: string; resource: URI; size: number; mtime: number }[] = [];
		try {
			files = ((await this.fileService.resolve(dir, { resolveMetadata: true })).children ?? []).filter(c => !c.isDirectory).map(c => ({ name: c.name, resource: c.resource, size: c.size, mtime: c.mtime }));
		} catch { /* no run yet */ }
		const logs = await Promise.all(files.map(async (f): Promise<IRunLogFacts | undefined> => {
			const p = parseRunLogName(f.name);
			if (p?.base !== this.place.base || p.kind !== 'jsonl') {
				return undefined;
			}
			const mine = writer?.file === p.stem;
			try {
				return { stem: p.stem, order: p.order, running: mine || held(f.resource), rounds: mine ? writer.rounds : await shownRounds(this.fileService, f.resource, f.size, f.mtime, await readRunLogRounds(this.fileService, f.resource, f.size, f.mtime)) };
			} catch {
				return undefined; // (it was removed just now)
			}
		}));
		return buildRunList(logs.filter(l => !!l), this.savedRuns(), Date.now());
	}

	/** The text of an entry of the list, and the line where it begins. */
	async text(id: string): Promise<{ readonly text: string; readonly line: number; readonly running: boolean }> {
		const place = (await this.list()).places.get(id);
		if (!place) {
			throw new Error('This run is not in the list any more. Open the list again.');
		}
		if (hasKey(place, { saved: true })) {
			return { text: await this.shortPage(place.saved), line: 1, running: false };
		}
		const { text, running } = await runLogText(this.fileService, this.place.folder, this.place.base, place.stem);
		return { text, line: place.round ? runLogLineOf(text, place.round) : 1, running };
	}

	private async shortPage(index: number): Promise<string> {
		const s = this.savedRuns()[index];
		if (!s) {
			throw new Error('This run is not in the list any more. Open the list again.');
		}
		return shortRecordPage(this.place.card, this.place.ticket, s, await this.protection.shortRecord(s.text));
	}

	/** A text that leaves this computer: what is protected now is left out, also when it was not yet as the run wrote it. */
	async safe(text: string): Promise<string> {
		return this.protection.maskPaths(text);
	}

	/** Opens an entry of the list in an editor (without `id`: the newest run). */
	async open(id?: string): Promise<void> {
		try {
			// (a run of the first second is not in the list yet)
			let file = id === undefined && await runLogWriterOf(this.place.folder, this.place.base) ? await readableLogOfCard(this.fileService, this.place.folder, this.place.base) : undefined;
			let round: { readonly index: number; readonly of: number } | 'earlier' | undefined;
			if (!file) {
				const list = await this.list();
				const place = list.places.get(id ?? list.runs[0]?.id ?? '');
				if (!place) {
					this.notificationService.info(id === undefined ? 'This run has no log yet. Try again in a few seconds.' : 'This run is not in the list any more. Open the list again.');
					return;
				}
				if (hasKey(place, { saved: true })) {
					file = URI.joinPath(this.place.folder, ...RUN_LOG_FOLDER, shortRecordFile(this.place.base));
					await this.fileService.writeFile(file, VSBuffer.fromString(await this.shortPage(place.saved)));
				} else {
					file = await readableLogOfCard(this.fileService, this.place.folder, this.place.base, place.stem);
					round = place.round;
				}
			}
			if (!file) {
				throw new Error('The log file is gone.');
			}
			const pane = await this.editorService.openEditor({ resource: file, options: { pinned: true } });
			const editor = id === undefined ? undefined : getCodeEditor(pane?.getControl());
			if (!editor) {
				return;
			}
			// an editor that was open already takes a moment to show the file as it is now
			const text = (await this.fileService.readFile(file)).value.toString();
			for (let i = 0; i < 30 && editor.getModel()?.getValue() !== text; i++) {
				await timeout(100);
			}
			const model = editor.getModel();
			if (model) {
				const lineNumber = round ? runLogLineOf(model.getValue(), round) : 1;
				editor.setPosition({ lineNumber, column: 1 });
				editor.revealRangeAtTop(new Range(lineNumber, 1, lineNumber, 1), ScrollType.Immediate);
			}
		} catch (err) {
			this.notificationService.error(`The run log could not be opened.\nOriginal error: ${message(err)}`);
		}
	}
}
