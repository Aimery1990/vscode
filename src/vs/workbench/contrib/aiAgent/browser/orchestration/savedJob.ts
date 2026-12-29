/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../../base/common/async.js';
import { streamToBuffer } from '../../../../../base/common/buffer.js';
import { URI } from '../../../../../base/common/uri.js';
import { IFileService } from '../../../../../platform/files/common/files.js';
import { IAiAgentRunRecord } from '../../common/aiAgentConfig.js';
import { IJobRecord, IJobRef } from '../../common/aiAgentProgress.js';
import { IRunLogLine, LONG_TEXT_LINE, parseRunLogLines, parseRunLogName, RUN_LOG_FOLDER, runLogFiles, withLongTexts } from '../../common/aiAgentRunLog.js';
import { DONE_CONDITIONALLY, runShortfall, withAsked } from '../../common/deliveryState.js';
import { askedCounts } from '../../common/orchestration/askedFor.js';
import { JOB_LINE, jobEventsOf } from '../../common/orchestration/jobLog.js';
import { IJob, jobCounts, JobEvent, jobOfEvents } from '../../common/orchestration/jobModel.js';
import { PROTECTED_NOT_RECORDED } from '../../common/protectedRecord.js';

/*
 * AI-07: the job of a run that is over. The record of a run (IAiAgentRunRecord) and the progress of a stopped one
 * (IAiAgentProgress) only name it; all of it is in the log of the run and is read from there when somebody opens the job
 * or Continue goes on with it.
 */

/** A job read from its log. Everyone who asks for it gets the same one: never change it. */
export interface ISavedJob {
	readonly job: IJob;
	/** What happened in it, the oldest first (IJobHost.earlier). */
	readonly events: readonly JobEvent[];
	/** The numbers of the calls that touched a protected place: the log does not have them. */
	readonly protectedCalls: ReadonlySet<number>;
	/** The arguments and the result of a tool call, by its number in the job, as the log has them. Undefined: it touched a protected place. */
	callText(no: number): Promise<string | undefined>;
}

// ----- what is saved outside the log -----

/** What the record of a run keeps of its job. `log`: the name of the log without its ending (AiAgentRunLogWriter.file). */
export function jobRecordOf(job: IJob, log: string | undefined): IJobRecord {
	const { tasks, completed } = jobCounts(job);
	return { id: job.id, tasks, done: completed, ...(log ? { log } : {}) };
}

/**
 * IAiAgentProgress.tasks: what each task that is not done was left in. `now`: what IJobHost.onProgress gave in this round;
 * a task nobody worked on in it keeps the text of the round before.
 */
export function tasksLeft(job: IJob, now: ReadonlyMap<string, () => string>, before: Readonly<Record<string, string>> = {}): Record<string, string> {
	const left = job.tasks.filter(t => t.state !== 'completed').map((t): [string, string] => [t.id, now.get(t.id)?.() ?? before[t.id] ?? '']);
	return Object.fromEntries(left.filter(([, text]) => text.trim()));
}

// ----- reading -----

const KEPT = 5;
/** The jobs read last. A log only grows, so one of the same size is the same. */
const cache = new Map<string, { readonly size: number; readonly saved: Promise<ISavedJob | undefined> }>();

/** The job a saved run names; `folder` holds `.agents` (the ticket's folder; a workflow's: runLogFolderOfWorkflow). Undefined: it has none, or its log is gone or damaged. */
export async function savedJobOfRun(fileService: IFileService, folder: URI, ref: IJobRef | undefined): Promise<ISavedJob | undefined> {
	const name = runLogFiles(ref?.log ?? '').log;
	// (the name comes from a ticket: it must not lead to a file somewhere else)
	return ref && parseRunLogName(name) ? savedJobOfFile(fileService, URI.joinPath(folder, ...RUN_LOG_FOLDER, name), ref.id) : undefined;
}

/** UI-257: a saved run from before its count was saved with it: with the count from its log. Only read when the state it shows depends on it. */
export async function withAskedOfLog<T extends Pick<IAiAgentRunRecord, 'stopReason' | 'intent' | 'job'>>(fileService: IFileService, folder: URI, run: T): Promise<T> {
	if (!run.job || run.stopReason !== 'done' || run.intent?.asked || runShortfall(run.intent) !== DONE_CONDITIONALLY) {
		return run;
	}
	const saved = await savedJobOfRun(fileService, folder, run.job).catch(() => undefined);
	return saved?.job.end ? withAsked(run, askedCounts(saved.job)) : run;
}

/** The job `id` in a log (undefined: the newest one). */
export async function savedJobOfFile(fileService: IFileService, file: URI, id?: string): Promise<ISavedJob | undefined> {
	let size: number;
	try {
		size = (await fileService.stat(file)).size;
	} catch {
		return undefined;
	}
	const key = `${file.toString()} ${id ?? ''}`;
	const had = cache.get(key);
	const entry = had?.size === size ? had : { size, saved: readJob(fileService, file, id).catch(() => undefined) };
	cache.delete(key);
	cache.set(key, entry);
	if (cache.size > KEPT) {
		cache.delete(cache.keys().next().value!);
	}
	const saved = await entry.saved;
	if (!saved && cache.get(key) === entry) {
		cache.delete(key);
	}
	return saved;
}

/** So many bytes of a log at once: a long one does not hold the window. */
const PART = 512 * 1024;

interface IPlace {
	readonly file: URI;
	readonly position: number;
	/** With the parts of its long texts, which come right after it. */
	length: number;
}

interface IPlacedLine {
	readonly line: IRunLogLine;
	readonly place: IPlace;
}

async function linesOf(fileService: IFileService, file: URI): Promise<IPlacedLine[]> {
	const { value } = await fileService.readFile(file);
	const lines: IPlacedLine[] = [];
	for (let position = 0, pause = PART; position < value.byteLength;) {
		const end = value.buffer.indexOf(10, position);
		const length = (end < 0 ? value.byteLength : end) - position;
		const line = parseRunLogLines(value.slice(position, position + length).toString())[0];
		const before = lines.at(-1)?.place;
		if (line?.t === LONG_TEXT_LINE) {
			if (before && before.position + before.length + 1 === position) {
				before.length += length + 1;
			}
		} else if (line) {
			lines.push({ line, place: { file, position, length } });
		}
		position += length + 1;
		if (position > pause) {
			pause = position + PART;
			await timeout(0);
		}
	}
	return lines;
}

const isStart = ({ line }: IPlacedLine) => line.t === JOB_LINE && line.e === 'start';

/**
 * The lines of one job. A log that was too long goes on in a new file, which names the one before it. Without the line it
 * begins with there are none: half of a job looks like all of it, and Continue would lose the rest.
 */
async function linesOfJob(fileService: IFileService, newest: URI, wanted: string | undefined): Promise<IPlacedLine[]> {
	let id: unknown = wanted;
	let lines: IPlacedLine[] = [];
	const seen = new Set<string>();
	for (let file: URI | undefined = newest; file && !seen.has(file.path);) {
		seen.add(file.path);
		const here = await linesOf(fileService, file);
		id ??= here.findLast(isStart)?.line.id;
		const first = here.findLastIndex(l => isStart(l) && l.line.id === id && l.line.round === 1);
		lines = [...here.slice(Math.max(0, first)), ...lines];
		if (first >= 0) {
			const next = lines.findIndex(l => isStart(l) && l.line.id !== id);
			return next < 0 ? lines : lines.slice(0, next);
		}
		const before: unknown = here.find(l => l.line.t === 'run_start')?.line.continued_from;
		// (only another log of this folder)
		file = typeof before === 'string' && parseRunLogName(before) ? URI.joinPath(file, '..', before) : undefined;
	}
	return [];
}

async function readJob(fileService: IFileService, file: URI, id: string | undefined): Promise<ISavedJob | undefined> {
	const lines = await linesOfJob(fileService, file, id);
	const events = jobEventsOf(lines.map(l => l.line));
	const job = jobOfEvents(events);
	if (!job) {
		return undefined;
	}
	// (only where the calls are: their texts are most of a log)
	const calls = new Map<unknown, IPlace>();
	/** By the number of the call: what its helper looked at, and the answers of the user to its questions. */
	const more = new Map<unknown, IPlace[]>();
	/** (these lines name the step of the log, and each log counts its own) */
	const noOf = new Map<string, unknown>();
	const protectedCalls = new Set<number>();
	for (const { line, place } of lines) {
		if ((line.t === 'step_started' || line.t === 'step') && line.no !== undefined) {
			calls.set(line.no, place);
			if (typeof line.no === 'number' && line.call === PROTECTED_NOT_RECORDED) {
				protectedCalls.add(line.no);
			}
			noOf.set(`${place.file} ${line.step}`, line.no);
		}
		if (line.t === 'sub_step' || line.t === 'permission_wait' && line.phase === 'end') {
			const no = noOf.get(`${place.file} ${line.t === 'sub_step' ? line.of_step : line.during_step}`);
			more.set(no, [...more.get(no) ?? [], place]);
		}
	}
	return { job, events, protectedCalls, callText: no => callTextAt(fileService, calls.get(no), more.get(no) ?? [], no) };
}

async function lineAt(fileService: IFileService, { file, position, length }: IPlace): Promise<IRunLogLine | undefined> {
	const [line, ...parts] = parseRunLogLines((await streamToBuffer((await fileService.readFileStream(file, { position, length })).value)).toString());
	return line && withLongTexts(line, parts);
}

async function callTextAt(fileService: IFileService, place: IPlace | undefined, more: readonly IPlace[], no: number): Promise<string | undefined> {
	try {
		const line = place && await lineAt(fileService, place);
		if (line?.no === no) {
			const text = callTextOf(line);
			const rest = (await Promise.all(more.map(p => lineAt(fileService, p)))).filter(l => l !== undefined).map(moreTextOf);
			return text === undefined ? undefined : [text, ...rest].join('\n');
		}
	} catch { /* removed since then: only the newest logs of a card stay */ }
	return CALL_NOT_THERE;
}

/** In the text of a call whose end is not in the log. */
export const CALL_NOT_ENDED = 'No result was saved: the call had not ended.';
const CALL_NOT_THERE = 'This call is not in the log of the run any more.';

/** Whether the text of a call will not change any more. */
export const isWholeCall = (text: string): boolean => !text.includes(CALL_NOT_ENDED) && text !== CALL_NOT_THERE;

/** The same words as in a copied step of a card (formatAiAgentStep). */
function callTextOf(l: IRunLogLine): string | undefined {
	if (l.call === PROTECTED_NOT_RECORDED) {
		return typeof l.not_run === 'string' ? `Why the call was not run:\n${l.not_run}` : undefined;
	}
	const answer = l.t === 'step_started' ? [CALL_NOT_ENDED]
		: l.status === 'blocked' ? ['Why the call was not run:', l.not_run, l.result]
			: [l.status === 'failed' ? 'Error:' : 'Result:', l.result];
	return [`Arguments: ${l.call ?? ''}`, ...answer].filter(x => typeof x === 'string').join('\n');
}

/** A step of the helper this call started, or how the user answered a question it asked. */
function moreTextOf(l: IRunLogLine): string {
	if (l.t === 'permission_wait') {
		return `You were asked (${l.asks}): ${l.answer}`;
	}
	return [`\nHelper (${l.model}), step ${l.sub_step}${l.tool ? `: ${l.tool}` : ''}`, l.tool ? `Arguments: ${l.call ?? ''}` : '', l.status === 'failed' ? 'Error:' : l.tool ? 'Result:' : '', l.result].filter(x => typeof x === 'string' && x).join('\n');
}
