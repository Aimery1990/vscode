/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../../base/common/cancellation.js';
import { filesOfCommand } from '../../common/commandFiles.js';
import { IFileBeforeAfter } from '../../common/fileProgress.js';
import { someNames } from '../../common/restorePoints.js';
import { TEXT_NOT_KNOWN } from '../repoEvidence.js';
import { ICheckCommandResult, IJobHost, IJobPoints } from './jobHost.js';

/*
 * AI-07: a test must not touch the work, so what it changed goes back. But somebody else may have saved a file while it
 * ran (the user in another editor, another program), and nobody can see who wrote it. So the test runs once more, from
 * the same files as the first time:
 * - What is written again with the same text (but for times, numbers and ids), or what the command names as a file it
 *   works on, was the test. It goes back, and the test does not count.
 * - What is not written again was somebody else. It comes back as it was after the first run.
 * - What somebody saved between the two runs comes back as it was then, also when the second run wrote over it.
 * - What is written again with another text may be either. It stays as it is now, and the test does not count.
 * Everything of it is said.
 *
 * An editor may save the same text again when its file goes back, and then it looks like the test. So what goes back and
 * is not named by the command stays in a restore point, and the user is told which one (not of new files with another
 * number in their name each time: these are reports). While the test runs the second
 * time the files are as before it, also those somebody saved: the record says so, and when AnyAgent ends just then, its
 * next start brings them back (IJobPoints.tryOut).
 */

/** A text without what is another one every time a program runs. The order of the lines does not count either. */
export function shapeOf(text: string): string {
	return text.split(/\r?\n/).map(line => line.replace(/\w+/g, word => /\d/.test(word) ? '#' : word).replace(/#(?:[-:.,+/ ]*#)+/g, '#')).sort().join('\n');
}

export interface ILoneTest {
	readonly id: string;
	readonly command: string;
	readonly timeoutSec: number;
	readonly note: (text: string) => void;
	/** The files that were said to change beside a program in the background (a log of a server changes in every test). */
	readonly toldBeside: Set<string>;
}

export async function runTestAlone(host: Pick<IJobHost, 'points'>, runCheck: NonNullable<IJobHost['runCheck']>, test: ILoneTest, token: CancellationToken): Promise<ICheckCommandResult> {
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

async function runAlone(points: IJobPoints | undefined, keep: (title: string) => Promise<string | undefined>, runCheck: NonNullable<IJobHost['runCheck']>, { id, command, timeoutSec, note, toldBeside }: ILoneTest, token: CancellationToken): Promise<ICheckCommandResult> {
	const run = async () => {
		const r = await runCheck(command, timeoutSec, token);
		const beside = (r.beside ?? []).filter(p => !toldBeside.has(p));
		if (beside.length) {
			beside.forEach(p => toldBeside.add(p));
			note(`${someNames(beside)} changed while the test ${id} and a program in the background ran. Nobody can tell which of them wrote that, so it stays as it is.`);
		}
		return r;
	};
	const before = await keep(`before the test ${id}`);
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
	const tryOut = async (point: string, paths: readonly string[]) => { over.push(await points.tryOut(before, point, paths)); };
	try {
		await tryOut(after, there);
		return await onceMore(points, { keep, tryOut, run }, { id, command, note, before, after, one, first }, token);
	} catch (err) {
		await points.putBack(after, there, true);
		throw err;
	} finally {
		for (const end of over) {
			await end();
		}
	}
}

/** It is there, and what is in it is known. */
const hasText = (f: IFileBeforeAfter | undefined) => f?.after !== undefined && !TEXT_NOT_KNOWN.some(t => f.after!.startsWith(t));
const byPath = (files: readonly IFileBeforeAfter[]) => new Map(files.map(f => [f.path, f]));

interface IOnceMore extends Pick<ILoneTest, 'id' | 'command' | 'note'> {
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
	readonly tryOut: (point: string, paths: readonly string[]) => Promise<void>;
	readonly run: () => Promise<ICheckCommandResult>;
}

async function onceMore(points: IJobPoints, { keep, tryOut, run }: IOnceMoreSteps, { id, command, note, before, after, one, first }: IOnceMore, token: CancellationToken): Promise<ICheckCommandResult> {
	const notBack = await points.putBack(before, one.changed, true);
	const stayed = byPath(await points.since(before, one.changed));
	// (somebody saved it since the first run, and the second one may write over it)
	const between = stayed.size ? await keep(`between the two runs of the test ${id}`) : undefined;
	if (between !== undefined) {
		await tryOut(between, [...stayed.keys()]);
	}
	const two = await run();
	const last = await keep(`after the second run of the test ${id}`);
	const again = byPath(await points.since(before, [...one.changed, ...two.changed]));
	const other = byPath(await points.since(after, one.changed));
	const named = filesOfCommand(command);
	const sameKind = (a: string | undefined, b: string | undefined) => a === b || (a !== undefined && b !== undefined && shapeOf(a) === shapeOf(b));

	const ofTest: string[] = [];
	const unclear: string[] = [];
	const deleted: string[] = [];
	const others: string[] = [];
	const left: string[] = [];
	const twins = new Set<string>();
	const onlyThen = two.changed.filter(p => !one.changed.includes(p));
	for (const p of one.changed) {
		const then = first.get(p);
		const now = again.get(p);
		if (stayed.has(p)) {
			(two.changed.includes(p) || named(p) ? ofTest : left).push(p);
		} else if (now) {
			(!other.has(p) || named(p) || sameKind(then?.after, now.after) ? ofTest : unclear).push(p);
		} else if (!then || then.after === undefined) {
			deleted.push(p);
		} else {
			// (a new file with another name every time: report-17.txt, then report-18.txt)
			const twin = then.before !== undefined ? undefined : onlyThen.find(o => !ofTest.includes(o) && shapeOf(o) === shapeOf(p) && again.get(o)?.before === undefined && sameKind(again.get(o)?.after, then.after));
			if (twin) {
				ofTest.push(p, twin);
				twins.add(p).add(twin);
			} else {
				others.push(p);
			}
		}
	}

	const lost = others.length ? await points.putBack(after, others, true) : undefined;
	if (ofTest.length) {
		const maybe = ofTest.filter(p => !named(p) && !twins.has(p));
		const textInTwo = maybe.filter(p => hasText(again.get(p)) && other.has(p));
		// (AnyAgent ends before the user was told of it: the text of the second run is named too)
		if (last !== undefined) {
			await tryOut(last, textInTwo);
		}
		const own = ofTest.filter(p => !stayed.has(p));
		const problems = own.length ? [await points.putBack(before, own, true)] : [];
		/** Somebody saved it between the two runs, so it does not go back to what it was before them. */
		const saved: string[] = [];
		for (const p of ofTest.filter(p => stayed.has(p))) {
			const problem = await points.putBack(before, [p], true);
			if (problem && between !== undefined && !await points.putBack(between, [p], true)) {
				saved.push(p);
			} else {
				problems.push(problem);
			}
		}
		const problem = problems.filter(x => x).join(' ');
		const back = ofTest.filter(p => !saved.includes(p));
		const still = problem ? byPath(await points.since(before, back)) : undefined;
		const copies: { readonly point: string | undefined; readonly when: string; readonly files: readonly string[] }[] = [
			{ point: after, when: 'after the first run', files: maybe.filter(p => !still?.has(p) && !saved.includes(p) && hasText(first.get(p))) },
			{ point: between, when: 'between the two runs', files: back.filter(p => hasText(stayed.get(p))) },
			{ point: last, when: 'after the second run', files: textInTwo.filter(p => !still?.has(p) && !saved.includes(p)) }
		];
		const said: string[] = [];
		for (const { point, when, files } of copies) {
			const n = files.length && point !== undefined ? await points.release(point, `${when} of the test ${id}, which changed ${files.length === 1 ? 'a file' : 'files'} somebody else may have saved`, files) : undefined;
			if (n !== undefined) {
				said.push(`what ${someNames(files)} ${files.length === 1 ? 'was' : 'were'} ${when} is in restore point ${n}`);
			}
		}
		if (back.length) {
			note([
				`The test ${id} itself changed ${someNames(back)}. ${problem || 'It was put back to what it was before the test.'}`,
				...said.length ? [`Should somebody else have saved it just then: ${said.join('; ')}.`] : []
			].join(' '));
		}
		if (saved.length) {
			note(`The test ${id} itself changed ${someNames(saved)}, and somebody else saved it between its two runs. So it is again what it was then.`);
		}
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
	if (late.length) {
		note(`${someNames(late)} changed only when the test ${id} ran once more. Nobody can tell who wrote that, so it stays as it is now.`);
	}
	const changed = [...ofTest, ...unclear];
	if (!changed.length && one.exitCode !== two.exitCode) {
		return { ...two, changed, notRun: two.notRun ?? `It ended with exit code ${one.exitCode} and then with ${two.exitCode}, and files changed while it ran` };
	}
	return { ...two, changed };
}
