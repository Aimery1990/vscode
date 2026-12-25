/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isTestFile } from '../deliveryCheck.js';
import { barePath, IIntakeTask, plain, UNKNOWN } from './jobGraph.js';
import { childrenOf, FINISHED_STEPS, IJob, IJobStep, IJobTask, taskOf } from './jobModel.js';
import { bullets, listed, said, section } from './textParts.js';

/*
 * AI-07: how new functions, classes and commands are called. The tests are written before the work, and whoever does the
 * work never sees them: so the plan of a step fixes the calls first (`called_like`, IJobStep.calledLike), and everybody who
 * tests, judges, uses or corrects the work reads the same lines here. (Seen in a real run, a program written from nothing:
 * without them the tests guessed names and shapes, and most of the work that was sent back was right.)
 */

/** All of it together, in characters: a job that makes hundreds of functions names them in their files. */
const MOST = 8_000;

/** The lines of `called_like` as a model sent them: one that came as an object is read as it stands. */
export function calledLines(value: unknown): string[] {
	return listed(value).map(v => v && typeof v === 'object' ? JSON.stringify(v) : said(v)).filter(l => l);
}

/** For whoever tests or judges a step. */
export function callsOf(step: IJobStep): string {
	return step.calledLike?.length ? `Called like this (the plan fixed it: the work and the tests keep to it; where Expected says something else, Expected counts):\n${bullets(step.calledLike)}` : '';
}

/** What a task and its parts made, as far as it is accepted. */
function callsMade(job: IJob, t: IJobTask): string[] {
	const own = t.steps.filter(s => FINISHED_STEPS.includes(s.state)).flatMap(s => s.calledLike ?? []);
	return [...childrenOf(job, t.id).flatMap(c => callsMade(job, c)), ...own];
}

/** The tasks whose results a task builds on: what it waits for, directly or not, and what it corrects. */
function buildsOn(job: IJob, t: IJobTask): IJobTask[] {
	const found = new Set<IJobTask>();
	const add = (id: string | undefined) => {
		const of = id === undefined ? undefined : taskOf(job, id);
		if (of && of !== t && !found.has(of)) {
			found.add(of);
			of.needs.forEach(n => add(n.on));
			add(of.repairs);
		}
	};
	// (a part has what the whole waited for; what the final check added may touch everything)
	for (let of: IJobTask | undefined = t; of; of = of.parent === undefined ? undefined : taskOf(job, of.parent)) {
		of.needs.filter(n => n.state === 'met').forEach(n => add(n.on));
		add(of.repairs);
	}
	if (t.by === 'acceptance') {
		job.tasks.filter(x => x.parent === undefined && x.state === 'completed').forEach(x => add(x.id));
	}
	return job.tasks.filter(x => found.has(x));
}

/** How everything is called that is there when a task, or its next step, begins (empty: nothing new was made). */
export function callsBefore(job: IJob, t: IJobTask): string {
	const had = new Set<string>();
	let room = MOST;
	const told = [...buildsOn(job, t), t].flatMap(x => {
		const lines = callsMade(job, x).filter(l => !had.has(plain(l)) && had.add(plain(l)) && (room -= l.length) >= 0);
		const later = job.tasks.filter(r => r !== t && r.repairs === x.id && r.state === 'completed').map(r => r.id);
		const note = t.repairs === x.id ? ' (keep to it, unless this is what has to be corrected)' : later.length ? ` (${later.join(', ')} corrected it since: where that says something else, it counts)` : '';
		return lines.length ? [`${x === t ? 'Made before in this task' : `${x.id} ${x.title}`}${note}:\n${bullets(lines)}`] : [];
	});
	return section('HOW WHAT IS THERE ALREADY IS CALLED (the work, the tests and the other tasks keep to it)', told.join('\n'));
}

// ----- who has to say it -----

/** A file that others call something of (no page, no style, no text, no test). */
const isCodeFile = (path: string) => /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|swift|c|cc|cpp|h|hpp|cs|rb|php)$/i.test(path);
/** "unknown", a folder, or code (a test calls things too). */
const mayHoldCode = (path: string) => path === UNKNOWN || isCodeFile(path) || !/[^/\\]\.\w+$/.test(path);

/** The code files among these that are not there yet. `read`: undefined when there is no such file. */
export async function newCodeFiles(files: readonly string[], read: (path: string) => Promise<string | undefined>): Promise<string[]> {
	const code = files.map(barePath).filter(f => isCodeFile(f) && !isTestFile(f));
	const now = await Promise.all(code.map(f => read(f).catch(() => undefined)));
	return code.filter((_, i) => now[i] === undefined);
}

/**
 * A small task has no plan of its own, so nobody says how what it makes is called. One that makes a new code file for the
 * code of another task gets a plan (its worker plans first).
 */
export async function withPlans(tasks: readonly IIntakeTask[], read: (path: string) => Promise<string | undefined>): Promise<readonly IIntakeTask[]> {
	const forCode = (t: IIntakeTask) => tasks.some(o => o.output === 'change' && o.needs.some(n => n.on === t.id && (n.kind === 'data' || n.kind === 'completion')) && o.changes.map(barePath).some(mayHoldCode));
	return Promise.all(tasks.map(async t => t.size === 'small' && t.output === 'change' && forCode(t) && (await newCodeFiles(t.changes, read)).length ? { ...t, size: 'large' as const } : t));
}
