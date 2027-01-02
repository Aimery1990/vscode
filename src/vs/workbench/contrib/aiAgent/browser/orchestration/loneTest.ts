/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { VSBuffer } from '../../../../../base/common/buffer.js';
import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { filesOfCommand } from '../../common/commandFiles.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { folderOf, isInLogs, otherThan, placesThatVary, shapeOf, UP_TO_THE_REQUEST } from '../../common/orchestration/testResults.js';
import { someNames } from '../../common/restorePoints.js';
import { TEXT_NOT_KNOWN } from '../../common/repoEvidence.js';
import { ICheckCommandResult, IJobHost, IJobPoints } from './jobHost.js';

/*
 * AI-07: a test must not touch the work, so what it changed goes back. But somebody else may have saved a file while it
 * ran (the user in another editor, another program), and nobody can see who wrote it. So the test runs once more, from
 * the same files as the first time:
 * - What is written again with the same text (but for times, numbers and ids), or what the command names as a file it
 *   works on, was the test. It goes back, and the test does not count.
 * - What is not written again was somebody else. It comes back as it was after the first run.
 * - What is written again with another text may be either, and so is a file that was not as before when the second run
 *   began (somebody saved it between the two). It stays as it is now, and the test does not count.
 * Everything of it is said.
 *
 * AI-34: its own log, and what the build in it made, are no work: it runs once and counts. The log goes back, or the next
 * run would read what this one left (`test -s run.log || node check.js > run.log`); what was built stays.
 *
 * AI-36: a file that only has what the program found (testResults.ts) goes back too, also with another text each time, and
 * the test counts. Once a command was seen to write such a file in both runs, the next test with that command runs once. A
 * file like that which was asked for has to be there without the test and to say the same, but for what was another one in
 * each of the two runs. Else the test shows nothing. It does not fail: the test may give the program an input of its own,
 * the program may add a line at every run, or the file had to stay as it was. When the request names the file, the Judge is
 * asked (UP_TO_THE_REQUEST).
 *
 * An editor may save the same text again when its file goes back, and then it looks like the test. So what goes back and
 * is not named by the command stays in a restore point, and the user is told which one (not of new files with another
 * number in their name each time: these are reports). While the test runs the second
 * time the files are as before it, also those somebody saved: the record says so, and when AnyAgent ends just then, its
 * next start brings them back (IJobPoints.tryOut).
 */

/** AI-49: what of these files the user was not told yet. Of files with another number in their name each time (what a build makes anew) once in a folder. */
export function newlyGone(gone: readonly string[] | undefined, told: Set<string>): readonly string[] {
	const kind = (path: string) => `${folderOf(path)}/${shapeOf(path.slice(folderOf(path).length))}`;
	const fresh = gone?.filter(p => !told.has(kind(p))) ?? [];
	fresh.forEach(p => told.add(kind(p)));
	return fresh;
}

/** AI-36: which of the files a test writes are no work, only what the program found. */
export interface ITestResults {
	/** Whether this file can be such a result. */
	readonly isResult: (path: string) => boolean;
	/** Whether the work may have to bring it. */
	readonly isAskedFor: (path: string) => boolean;
	/** Whether what is asked for names it. */
	readonly isNamed: (path: string) => boolean;
	/** Whether the work changed its code after it had written this one. Undefined: nobody can tell. */
	readonly isOld: (path: string) => boolean | undefined;
	/** What this command was seen to write in every run (whoever has the test keeps it). */
	readonly written: IWrittenResults;
}

export interface IWrittenResults {
	/** The files. */
	readonly paths: Set<string>;
	/** The forms of the names that had another number each time (shapeOf), and how many there were of each. */
	shapes: ReadonlyMap<string, number>;
	/** How the command ended then. */
	exitCode?: number | null;
	/** AI-64: of a file the work brought: what was in it then, and the places that were others in each of the two runs. */
	vary?: ReadonlyMap<string, { readonly brought: string; readonly places: ReadonlySet<number> | undefined }>;
}

/** What a test left in a file of results, before it went back. */
export interface ILeftFile { readonly path: string; readonly bytes: VSBuffer }

/** AI-64: a test that takes so long is not run a second time for what an earlier run showed. */
const SLOW_MS = 20_000;

/** So many files are told with what is wrong with them. */
const LACKS_TOLD = 3;

/** Files the work has to bring, and that the test wrote as well. */
export interface ILacks {
	/** Why the test does not show whether they are right. */
	readonly why: string;
	/** The request names one of them (`why` says UP_TO_THE_REQUEST). `missing`: one that is not there. */
	readonly asks?: 'missing' | 'other';
	/** Nothing else is in `changed`: how the command ended says something about the work. */
	readonly alone: boolean;
	/** What the final check has to know: those that are not there, or not as the test wrote them, one line each. */
	readonly differ: readonly string[];
}
interface ILack { readonly path: string; readonly isNamed: boolean; readonly isMissing?: true; readonly is: string; readonly differs?: string }

export interface ILoneResult extends ICheckCommandResult {
	readonly left?: readonly ILeftFile[];
	/** Why files of results are among `changed`. */
	readonly lacks?: ILacks;
	/** One of its two runs was stopped because it took too long, the other one ended: with more time it may give a result. */
	readonly stoppedOnce?: boolean;
}

export interface ILoneTest {
	readonly id: string;
	readonly command: string;
	readonly timeoutSec: number;
	readonly note: (text: string) => void;
	/** The files that were said to change beside a program in the background (a log of a server changes in every test). */
	readonly toldBeside: Set<string>;
	/** AI-49: the files git ignores that were said to be gone (newlyGone). */
	readonly toldGone: Set<string>;
	/** AI-34: whether a file is part of the work all the same, though it looks like the test's own, or like the output of a build. */
	readonly isWork?: (path: string, as: 'own' | 'built') => boolean;
	readonly results?: ITestResults;
	/**
	 * AI-66: nothing a try changed may stay with the user. What was written in both runs goes back also when it was another
	 * text each time, and so does what changed when the run was stopped in the middle. A copy of it stays, and is named.
	 */
	readonly allBack?: boolean;
	/** AI-104: new files in places of its own that are needed by what is tried next. They stay, and are added to `files`: whoever gives this clears them. */
	readonly stays?: { readonly files: Set<string>; readonly isPlace: (path: string) => boolean };
	/** AI-142: called after each run, before anything goes back: these files of the project are still as the run left them. */
	readonly wrote?: (files: readonly string[]) => Promise<void>;
}

export async function runTestAlone(host: Pick<IJobHost, 'points'>, runCheck: NonNullable<IJobHost['runCheck']>, test: ILoneTest, token: CancellationToken): Promise<ILoneResult> {
	/** They are needed until the test is over: with many points one of them would be the next to go. */
	const kept: string[] = [];
	const { points } = host;
	const keep = async (title: string) => {
		const point = await points?.keep(title, true);
		if (point !== undefined) {
			kept.push(point);
		}
		return point;
	};
	try {
		return await runAlone(points, keep, runCheck, test, token);
	} finally {
		for (const point of kept) {
			await points!.release(point);
		}
	}
}

async function runAlone(points: IJobPoints | undefined, keep: (title: string) => Promise<string | undefined>, runCheck: NonNullable<IJobHost['runCheck']>, { id, command, timeoutSec, note, toldBeside, toldGone, isWork = () => false, results, allBack, stays, wrote }: ILoneTest, token: CancellationToken): Promise<ILoneResult> {
	const before = await keep(`before the test ${id}`);
	/** What the last run left in places of its own. */
	let stayed: readonly string[] = [];
	const run = async () => {
		const done = await runCheck(command, timeoutSec, token);
		const own = (done.own ?? []).filter(p => !isWork(p, 'own'));
		const r = { ...done, changed: [...done.changed, ...(done.own ?? []).filter(p => !own.includes(p)), ...(done.built ?? []).filter(p => isWork(p, 'built'))] };
		if (before !== undefined && own.length) {
			// (one that it does not name may be somebody else's. One that is gone holds nobody's work)
			const since = await points!.since(before, own);
			const gone = since.filter(f => f.after === undefined).map(f => f.path);
			const isNew = (p: string) => since.some(f => f.path === p && f.before === undefined);
			stayed = stays ? own.filter(p => stays.files.has(p) || isNew(p) && stays.isPlace(p)) : [];
			stayed.forEach(p => stays!.files.add(p));
			await points!.putBack(before, own.filter(p => !stayed.includes(p) && (gone.includes(p) || filesOfCommand(command)(p))), true);
		}
		if (r.changed.length && !token.isCancellationRequested) {
			await wrote?.(r.changed);
		}
		const beside = (r.beside ?? []).filter(p => !toldBeside.has(p));
		if (beside.length) {
			beside.forEach(p => toldBeside.add(p));
			const gone = before === undefined ? [] : (await points!.since(before, beside)).filter(f => f.after === undefined).map(f => f.path);
			const other = beside.filter(p => !gone.includes(p));
			if (gone.length) {
				note(`${someNames(gone)} is gone since the test ${id} and a program in the background ran. Nobody can tell which of them deleted that, so it was not brought back.`);
			}
			if (other.length) {
				note(`${someNames(other)} changed while the test ${id} and a program in the background ran. Nobody can tell which of them wrote that, so it stays as it is.`);
			}
		}
		const gone = newlyGone(done.gone, toldGone);
		if (gone.length) {
			note(`Deleted while the test ${id} ran: ${someNames(gone)}. Git ignores that, so there is no copy to bring back.`);
		}
		return r;
	};
	const one = await run();
	if (!one.changed.length) {
		return one;
	}
	const after = before === undefined ? undefined : await keep(`after the first run of the test ${id}`);
	if (!points || before === undefined || after === undefined) {
		// (no copies: a second run would only change them once more)
		note(`${someNames(one.changed)} changed while the test ${id} ran. There is no copy to go back to, so it stays as it is now.`);
		return one;
	}
	const first = byPath(await points.since(before, one.changed));
	if (results && areWritten(results, one.changed.map(p => first.get(p) ?? { path: p }), one.ms >= SLOW_MS)) {
		// (who writes there was tried out: they go back at once)
		const problem = await points.putBack(before, one.changed, true);
		// (a new one too when the command ended otherwise than then: it may have written less, and somebody else this one)
		const maybe = one.changed.filter(p => !filesOfCommand(command)(p) && (first.get(p)?.before !== undefined || one.exitCode !== results.written.exitCode));
		const copies = await named(points, id, [[after, 'after it ran', maybe]]);
		if (problem || copies) {
			note(`The test ${id} itself changed ${someNames(one.changed)}. ${problem ?? BACK}${copies}`);
		}
		return { ...one, ...await withoutResults(points, results, { before, after, there: first, files: one.changed, vary: p => results.written.vary?.get(p)?.places }) };
	}
	if ((token.isCancellationRequested || one.isStopped) && allBack) {
		const problem = await points.putBack(before, one.changed, true);
		const copies = await named(points, id, [[after, 'after it ran', one.changed.filter(p => !filesOfCommand(command)(p))]]);
		if (problem || copies) {
			note(`${someNames(one.changed)} changed while the test ${id} ran, and then ${one.isStopped ? 'it' : 'the run'} was stopped. ${problem ?? BACK}${copies}`);
		}
		return one;
	}
	if (token.isCancellationRequested) {
		// (a file that is gone holds nobody's work: it comes back)
		const gone = one.changed.filter(p => first.has(p) && first.get(p)!.after === undefined);
		const problem = gone.length ? await points.putBack(before, gone, true) : undefined;
		const changed = one.changed.filter(p => !gone.includes(p));
		if (changed.length) {
			note(`${someNames(changed)} changed while the test ${id} ran, and then the run was stopped. Nobody could try out whether the test wrote that, so it stays as it is now.`);
		}
		if (problem) {
			note(`${someNames(gone)} was deleted while the test ${id} ran. ${problem}`);
		}
		return one;
	}

	// (a file that was deleted comes back anyway)
	const there = one.changed.filter(p => first.get(p)?.after !== undefined);
	/** What a restart brings back or tells of, as long as this is not over. */
	const over: (() => Promise<void>)[] = [];
	const tryOut = async (point: string, paths: readonly string[], isWritten?: boolean) => {
		// (what a try wrote may not come back: a restart takes it away)
		over.push(allBack && isWritten ? await points.tryOut(point, before, paths, undefined, true) : await points.tryOut(before, point, paths));
	};
	try {
		await tryOut(after, allBack ? one.changed : there, true);
		if (stayed.length) {
			// (the second run begins from the same files as the first one)
			await points.putBack(before, stayed, true);
		}
		return await onceMore(points, { keep, tryOut, run }, { id, command, note, results, allBack, before, after, one, first }, token);
	} catch (err) {
		if (allBack) {
			const problem = await points.putBack(before, one.changed, true);
			const copies = await named(points, id, [[after, 'after the first run', one.changed.filter(p => !filesOfCommand(command)(p))]]);
			note(`${someNames(one.changed)} changed while the test ${id} ran, and then AnyAgent could not go on with it. ${problem ?? BACK}${copies}`);
		} else {
			await points.putBack(after, there, true);
		}
		throw err;
	} finally {
		for (const end of over) {
			await end();
		}
	}
}

/** The file is there, and what is in it is known. */
const isText = (text: string | undefined): text is string => text !== undefined && !TEXT_NOT_KNOWN.some(t => text.startsWith(t));
const byPath = (files: readonly IFileBeforeAfter[]) => new Map(files.map(f => [f.path, f]));

/** How many names there are of each form. */
const shapesOf = (paths: readonly string[]) => new Map(paths.map(shapeOf).map((s, _, all) => [s, all.filter(x => x === s).length]));

const BACK = 'It was put back to what it was before the test.';
/** It was there before, and the test only wrote more at its end: a log, and somebody else's program may write there too. */
const isLonger = (before: string | undefined, after: string | undefined) => before !== undefined && !!after?.startsWith(before);

/**
 * Whether nothing has to be tried out: these are results the command was seen to write in every run, or new ones with
 * another number in the name, where the numbers were others each time, and not more of them than it wrote then. And one
 * that was asked for says the same as the one the work brought: what may differ in it only a second run shows (the code
 * can be another one since the last time). AI-64: a slow one shows it once, as long as the work brought no other file since.
 * (Seen in a real run: after the last planned task such tests took 262 minutes, and 147 of them were second runs.)
 */
function areWritten({ isResult, isAskedFor, written }: ITestResults, files: readonly IFileBeforeAfter[], isSlow: boolean): boolean {
	const now = shapesOf(files.filter(f => !written.paths.has(f.path)).map(f => f.path));
	return files.every(({ path, before, after }) => isResult(path) && !isLonger(before, after)
		&& (written.paths.has(path) || (before === undefined && now.get(shapeOf(path))! <= (written.shapes.get(shapeOf(path)) ?? 0)))
		&& !(isAskedFor(path) && isText(before) && isText(after) && before !== after && !(isSlow && written.vary?.get(path)?.brought === before)));
}

interface ITestWrote {
	readonly before: string;
	/** Where what the test wrote is kept, and what is there. */
	readonly after: string;
	readonly there: ReadonlyMap<string, IFileBeforeAfter>;
	readonly files: readonly string[];
	/** The places in a file that were others when the command ran twice from the same files. */
	readonly vary: (path: string) => ReadonlySet<number> | undefined;
}

/** The test wrote these files, and they went back. Which of them say that it does not count: every one that is no result, one the work did not bring, and one that could not go back. */
async function withoutResults(points: IJobPoints, results: ITestResults, { before, after, there, files, vary }: ITestWrote): Promise<Pick<ILoneResult, 'changed' | 'left' | 'lacks'>> {
	const still = new Set((await points.since(before, files)).map(f => f.path));
	const back = files.filter(p => results.isResult(p) && !still.has(p));
	const left: ILeftFile[] = [];
	const lacks: ILack[] = [];
	const nothing = new Set<string>();
	for (const path of back) {
		const isAskedFor = results.isAskedFor(path);
		const lack = isAskedFor && there.has(path) ? lackOf(results, there.get(path)!, vary(path)) : undefined;
		const bytes = isAskedFor ? undefined : await points.contentOf(after, path);
		if (bytes) {
			left.push({ path, bytes });
		}
		if (lack) {
			lacks.push(lack);
		} else {
			nothing.add(path);
		}
	}
	const changed = files.filter(p => !nothing.has(p));
	return { changed, ...(left.length ? { left } : {}), ...(lacks.length ? { lacks: allOf(lacks, changed.length === lacks.length) } : {}) };
}

// (measured with the Judge: when it only read "when the work has to bring the file", it took a file the request asks for as there, since the program makes it when it runs)
const MISSING = 'It is one when the request wants the file itself: whoever looks for it now finds nothing. It is none when the request only says what the program does whenever somebody starts it, or when only the test needs the file';
const OTHER = 'It is one when the file has to show what the finished work gives, and none when it has to stay as it was, when the test gave the program something else to work on, or when every run writes something else';

/** What is told of several files: all that the request names (they can be put right at once), those that are missing first; else the first one. */
function allOf(lacks: readonly ILack[], alone: boolean): ILacks {
	const [missing, other] = [true, false].map(m => lacks.filter(l => l.isNamed && !!l.isMissing === m));
	const named = [...missing, ...other];
	const more = (isMissing: boolean) => named.slice(LACKS_TOLD).filter(l => !!l.isMissing === isMissing).map(l => l.path);
	const [gone, wrong] = [more(true), more(false)];
	const facts = [
		...named.slice(0, LACKS_TOLD).map(l => l.is), ...(gone.length ? [`${someNames(gone)} ${gone.length > 1 ? 'are' : 'is'} not there either`] : []),
		...(wrong.length ? [`${someNames(wrong)} ${wrong.length > 1 ? 'are' : 'is'} not as the test made ${wrong.length > 1 ? 'them' : 'it'}`] : [])
	].join('; ');
	return {
		why: named.length ? [facts, UP_TO_THE_REQUEST, ...(missing.length ? [MISSING] : []), ...(other.length ? [OTHER] : [])].join('. ') : `${lacks[0].is}, so the test does not show whether it is right`,
		...(named.length ? { asks: missing.length ? 'missing' as const : 'other' as const } : {}), alone, differ: lacks.flatMap(l => l.differs ?? [])
	};
}

/** What is wrong with a file of results that was asked for. A test that makes it itself cannot show that it is there, or that it is right. */
function lackOf(results: ITestResults, { path, before, after }: IFileBeforeAfter, vary: ReadonlySet<number> | undefined): ILack | undefined {
	const isNamed = results.isNamed(path);
	if (before === undefined) {
		return { path, isNamed, isMissing: true, is: `${path} is not there: only the test made one, and that was taken away again`, differs: `${path}: it is not there, and the test made it` };
	}
	if (after === undefined) {
		return { path, isNamed: false, is: `the test itself takes ${path} away` };
	}
	const other = isText(before) && isText(after) ? otherThan(before, after, vary) : undefined;
	const old = results.isOld(path);
	if (!other && (isText(before) || old === false)) {
		return undefined;
	}
	if (!other && !old) {
		return { path, isNamed: false, is: `nobody can tell when ${path} was made` };
	}
	// (or the same: who makes it anew with the same in it changes nothing, and nobody sees it. Measured: when it is only said
	// that the file has not changed since, the Judge sends right work back in 8 of 12 cases, with these words in 2)
	const isOld = 'was made before the last change of the code (or is the same as then)';
	// (a picture. Measured: the Judge took it for right, since the style it had read was the same as before)
	const unread = other ? '' : ', and nobody can tell from here whether it shows the same as one made now (that it does is only a guess)';
	return {
		path, isNamed, is: `${path} ${[old ? isOld : '', other ? `${old ? 'it ' : ''}says something else than the one the test made ("${other.brought}", and the test made "${other.made}")` : ''].filter(x => x).join(', and ')}${unread}`,
		differs: `${path}: ${other ? `it says "${other.brought}", and the test wrote "${other.made}"` : `it ${isOld}`}`
	};
}

interface IOnceMore extends Pick<ILoneTest, 'id' | 'command' | 'note' | 'results' | 'allBack'> {
	/** The points before the test and after its first run. */
	readonly before: string;
	readonly after: string;
	readonly one: ICheckCommandResult;
	/** What the first run left. */
	readonly first: ReadonlyMap<string, IFileBeforeAfter>;
}

interface IOnceMoreSteps {
	readonly keep: (title: string) => Promise<string | undefined>;
	/** A restart brings these files to what they are at `point`, or names it. */
	readonly tryOut: (point: string, paths: readonly string[], /** By the test, as far as anybody can tell. */ isWritten?: boolean) => Promise<void>;
	readonly run: () => Promise<ICheckCommandResult>;
}

async function onceMore(points: IJobPoints, { keep, tryOut, run }: IOnceMoreSteps, { id, command, note, results, allBack, before, after, one, first }: IOnceMore, token: CancellationToken): Promise<ILoneResult> {
	const notBack = await points.putBack(before, one.changed, true);
	const stayed = byPath(await points.since(before, one.changed));
	// (somebody saved it since the first run, and the second one may write over it)
	const between = stayed.size ? await keep(`between the two runs of the test ${id}`) : undefined;
	// (asked of the points: the texts here may have a password masked, and two of them look the same then)
	const sinceFirst = byPath(await points.since(after, [...stayed.keys()]));
	if (between !== undefined) {
		await tryOut(between, [...stayed.keys()]);
	}
	const two = await run();
	/** It did not come to its end, or not even to its start: that it did not write a file again says nothing. */
	const isCut = !!allBack && (token.isCancellationRequested || !!two.isStopped || !!two.timedOut || two.notRun !== undefined);
	const last = await keep(`after the second run of the test ${id}`);
	const again = byPath(await points.since(before, [...one.changed, ...two.changed]));
	const other = byPath(await points.since(after, one.changed));
	const isNamed = filesOfCommand(command);
	// (what is no text has no form that could be the same: another picture is another picture)
	const sameKind = (a: string | undefined, b: string | undefined) => a === undefined || b === undefined ? a === b : isText(a) && isText(b) && shapeOf(a) === shapeOf(b);
	const isTwin = (a: string, b: string) => sameKind(first.get(a)?.after, again.get(b)?.after) || (!!results?.isResult(a) && results.isResult(b) && !isText(first.get(a)?.after) && !isText(again.get(b)?.after));

	const ofTest: string[] = [];
	const unclear: string[] = [];
	const mixed: string[] = [];
	const deleted: string[] = [];
	const others: string[] = [];
	const left: string[] = [];
	const twins = new Set<string>();
	const onlyThen = two.changed.filter(p => !one.changed.includes(p));
	for (const p of one.changed) {
		const then = first.get(p);
		const now = again.get(p);
		if (stayed.has(p)) {
			(isNamed(p) ? ofTest : two.changed.includes(p) ? mixed : left).push(p);
		} else if (now) {
			(!other.has(p) || isNamed(p) || sameKind(then?.after, now.after) ? ofTest : unclear).push(p);
		} else if (!then || then.after === undefined) {
			deleted.push(p);
		} else {
			// (a new file with another name every time: report-17.txt, then report-18.txt)
			const twin = then.before !== undefined ? undefined : onlyThen.find(o => !ofTest.includes(o) && shapeOf(o) === shapeOf(p) && again.get(o)?.before === undefined && again.get(o)?.after !== undefined && isTwin(p, o));
			if (twin) {
				ofTest.push(p, twin);
				twins.add(p).add(twin);
			} else {
				(isCut ? ofTest : others).push(p);
			}
		}
	}

	// AI-36: a result may have another text each time. But a log that only grows is somebody else's as well, and in a folder of
	// logs so is a file that was there before (a server writes its state there), unless the test surely writes in this folder.
	const isLog = (p: string) => isLonger(first.get(p)?.before, first.get(p)?.after) || isLonger(again.get(p)?.before, again.get(p)?.after);
	const inFolder = new Set([...ofTest, ...unclear.filter(p => first.get(p)?.before === undefined || !isInLogs(p))].filter(p => results?.isResult(p) && !isLog(p)).map(folderOf));
	unclear.splice(0).forEach(p => (allBack || results?.isResult(p) && !isLog(p) && inFolder.has(folderOf(p)) ? ofTest : unclear).push(p));

	const copies = (...of: readonly [point: string | undefined, when: string, files: readonly string[]][]) => named(points, id, of);
	const lost = others.length ? await points.putBack(after, others, true) : undefined;
	if (ofTest.length) {
		// (a file the command names is the test's own, unless its text was another one the second time; a report it makes anew
		// each time differs in its times and numbers only)
		const report = (p: string) => first.get(p)?.before === undefined && sameKind(first.get(p)?.after, again.get(p)?.after);
		const maybe = ofTest.filter(p => !twins.has(p) && (!isNamed(p) || other.has(p) && !report(p)));
		const another = maybe.filter(p => other.has(p));
		// (AnyAgent ends before the user was told of it: the text of the second run is named too)
		if (last !== undefined) {
			await tryOut(last, another.filter(p => isText(again.get(p)?.after)), true);
		}
		const problem = await points.putBack(before, ofTest, true);
		note(`The test ${id} itself changed ${someNames(ofTest)}. ${problem ?? BACK}${await copies(
			[after, 'after the first run', maybe], [between, 'between the two runs', ofTest.filter(p => stayed.has(p))], [last, 'after the second run', another])}`);
	}
	if (mixed.length) {
		note(`${someNames(mixed)} changed each time the test ${id} ran. Nobody can tell whether only the test wrote that, so it stays as it is now.${notBack ? ` ${notBack}` : ''}${await copies(
			[after, 'after the first run', mixed], [between, 'between the two runs', mixed.filter(p => sinceFirst.has(p))])}`);
	}
	const once = token.isCancellationRequested ? 'and then the run was stopped' : 'and not when it ran once more';
	if (deleted.length) {
		note(`${someNames(deleted)} was deleted while the test ${id} ran, ${once}. Nobody can tell who did that, so it is there again.`);
	}
	if (others.length) {
		const n = lost ? await points.release(after, `after the first run of the test ${id}`, others) : undefined;
		note(`${someNames(others)} changed while the test ${id} ran, ${once}. Nobody can tell who wrote that, so ${lost ? `it should stay, but it could not be brought back. ${lost} What it was after the first run is in restore point ${n}.` : 'it was left as it is.'}`);
	}
	if (left.length) {
		note(`${someNames(left)} changed while the test ${id} ran, and it stays as it is now. ${notBack ?? ''}`.trim());
	}
	if (unclear.length) {
		const n = await points.release(after, `after the first run of the test ${id}`, unclear);
		note(`${someNames(unclear)} changed each time the test ${id} ran, with another text. Nobody can tell whether the test wrote that, so it stays as it is now. What it was after the first run is in restore point ${n}.`);
	}
	const late = onlyThen.filter(p => !ofTest.includes(p));
	if (isCut && late.length) {
		const problem = await points.putBack(before, late, true);
		note(`${someNames(late)} changed while the test ${id} ran once more, and then it was stopped. ${problem ?? BACK}${await copies([last, 'after the second run', late.filter(p => !isNamed(p))])}`);
	} else if (late.length) {
		note(`${someNames(late)} changed only when the test ${id} ran once more. Nobody can tell who wrote that, so it stays as it is now.`);
	}
	if (results) {
		const seen = ofTest.filter(p => one.changed.includes(p) && results.isResult(p));
		seen.filter(p => !twins.has(p)).forEach(p => results.written.paths.add(p));
		Object.assign(results.written, { shapes: shapesOf(seen.filter(p => twins.has(p))), exitCode: two.exitCode });
	}
	const vary = (p: string) => placesThatVary(first.get(p)?.after ?? '', again.get(p)?.after ?? '');
	if (results) {
		const brought = ofTest.map(p => [p, first.get(p)?.before] as const).filter((x): x is readonly [string, string] => isText(x[1]) && !stayed.has(x[0]));
		results.written.vary = new Map([...results.written.vary ?? [], ...brought.map(([p, text]) => [p, { brought: text, places: vary(p) }] as const)]);
	}
	const counting = results && last !== undefined ? await withoutResults(points, results, { before, after: last, there: new Map([...first, ...again]), files: ofTest, vary }) : { changed: ofTest };
	const changed = [...counting.changed, ...mixed, ...unclear];
	if ((!changed.length || (counting.lacks?.alone && changed.length === counting.changed.length)) && one.exitCode !== two.exitCode) {
		return { ...two, ...counting, changed, notRun: two.notRun ?? `It ended with exit code ${one.exitCode} and then with ${two.exitCode}, and files changed while it ran`, ...(one.timedOut || two.timedOut ? { stoppedOnce: true } : {}) };
	}
	return { ...two, ...counting, changed, ...(counting.lacks ? { lacks: { ...counting.lacks, alone: counting.lacks.alone && !mixed.length && !unclear.length } } : {}) };
}

/** What a file was at these points may be somebody's work. Where it is not that any more, the point stays and is named. */
async function named(points: IJobPoints, id: string, of: readonly (readonly [point: string | undefined, when: string, files: readonly string[]])[]): Promise<string> {
	const said: string[] = [];
	for (const [point, when, files] of of) {
		const gone: string[] = [];
		for (const f of point === undefined || !files.length ? [] : await points.since(point, files)) {
			// (a picture has no text, but there is a copy of it)
			if (isText(f.before) || (f.before !== undefined && await points.contentOf(point!, f.path))) {
				gone.push(f.path);
			}
		}
		const n = gone.length ? await points.release(point!, `${when === 'after it ran' ? 'after' : `${when} of`} the test ${id}, which changed ${gone.length === 1 ? 'a file' : 'files'} somebody else may have saved`, gone) : undefined;
		if (n !== undefined) {
			said.push(`what ${someNames(gone)} ${gone.length === 1 ? 'was' : 'were'} ${when} is in restore point ${n}`);
		}
	}
	return said.length ? ` Should somebody else have saved it just then: ${said.join('; ')}.` : '';
}
