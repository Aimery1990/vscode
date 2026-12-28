/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../../base/common/async.js';
import { IJobTask, leafTasks } from '../../common/orchestration/jobModel.js';
import { IClaim, IMaterial, IPointReply, partOfRequest, pointsAgainRequest, pointsCheckRequest, pointsRequest, readPointCheck, readPoints } from '../../common/orchestration/jobPrompts.js';
import { POINTS_CHECK_PROMPT, POINTS_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { numberedPoints, oneLine } from '../../common/orchestration/textParts.js';
import { commandIn } from './checkCommand.js';
import type { IJobEngine } from './taskWorker.js';

/*
 * AI-07: the finished work against the numbered points of a long document (a specification, a list of wishes), a few at a
 * time. The points are the ground for the lines of the tasks, and one that got into no line is tested by nobody: a program
 * with 35 rules was "done" with four of them wrong, and one look at everything had not seen it.
 *
 * Measured: a call that reads five points against the files, with little thinking, found 9 of 10 faults put into one
 * program and 3 of 4 real ones in another, and named none in the right versions of both. (A test written for each point
 * was wrong for two points in three where the points depend on each other.) Only what a command shows counts.
 */

/** A document with so many numbered points is gone through point by point (fewer are lines of the tasks themselves). */
const LEAST_POINTS = 8;
const POINTS_PER_CALL = 5;
/** Everything once, then what was put right, once (AI-64): what is still wrong then stays open. (Continue begins the count anew.) */
const MOST_READINGS = 2;
/** The number of the first of these calls beside each other. */
const FIRST_BESIDE = 1;
const THE_REQUEST = 'the request';

export interface IPointFault {
	readonly point: string;
	readonly why: string;
	readonly example?: string;
	/** Ends with an error on the work as it is now. */
	readonly command: string;
}

export class PointCheck {
	/** One command at a time: nobody could tell whose files are whose. */
	private readonly runs = new Sequencer();
	private calls = 0;
	/** How often each document was read in this run of the job. */
	private readonly readings = new Map<string, number>();

	constructor(private readonly e: IJobEngine) { }

	/** What the finished work does not do as a document says and what somebody shall put right now, by document. Every document that was read is an event. */
	async faults(files: readonly string[]): Promise<{ readonly document: string; readonly faults: readonly IPointFault[] }[]> {
		const { store: { job }, host, known, token } = this.e;
		if (!host.runCheck || !files.length || this.e.ends() || !leafTasks(job).every(t => t.state === 'completed' || t.state === 'cancelled')) {
			return [];
		}
		const documents = [{ name: THE_REQUEST, text: job.request }, ...partOfRequest(known)]
			.map(({ name, text }) => ({ name, points: numberedPoints(text) })).filter(d => d.points.length >= LEAST_POINTS);
		const todo = (await Promise.all(documents.map(async d => ({ ...d, asked: await this.asked(d.name, d.points) })))).filter(d => d.asked.length);
		if (!todo.length || token.isCancellationRequested) {
			return [];
		}
		this.e.store.add({ e: 'phase', phase: 'accepting' });
		const material = await this.e.checks.finished(files, token);
		this.calls = 0;
		return Promise.all(todo.map(async d => ({ document: d.name, faults: await this.read(d.name, d.points, d.asked, material) }))).then(all => all.filter(d => this.goesOn(d.document)));
	}

	/** The points that are still wrong and are not worked on any more. `all`: none is. (One whose task is done, and that nobody read again: its own test passed.) */
	open(all: boolean): { readonly point: string; readonly why: string }[] {
		const last = new Map(this.e.store.job.readings.map(r => [r.of, r]));
		return [...last.values()].filter(r => all || !this.goesOn(r.of)).flatMap(r => r.wrong.map((point, i) => ({ point, why: r.why[i] })).filter(p => !this.wasRight(p.point) && !(this.goesOn(r.of) && this.taskFor(p.point)?.state === 'completed')));
	}

	/** The Judge showed with the words of the document that what had named the point wrong was wrong itself. */
	private wasRight(point: string): boolean {
		const task = this.taskFor(point);
		const command = task?.proofs![task.doneWhen.indexOf(point)];
		return !!task?.steps.some(s => s.cases.some(c => c.command === command && c.out));
	}

	private taskFor(point: string): IJobTask | undefined {
		return this.e.store.job.tasks.findLast(t => t.proofs && t.doneWhen.includes(point));
	}

	private goesOn(name: string): boolean {
		return (this.readings.get(name) ?? 0) < MOST_READINGS;
	}

	/** The points to read now, by index: all that were asked for; then those that were wrong (each has had its task). */
	private async asked(name: string, points: readonly string[]): Promise<readonly number[]> {
		const { store, host, roles, token } = this.e;
		const { job } = store;
		const last = job.readings.findLast(r => r.of === name);
		if (last) {
			return this.goesOn(name) ? points.flatMap((p, i) => last.wrong.includes(p) && !this.wasRight(p) ? [i] : []) : [];
		}
		if (name === THE_REQUEST) {
			return points.map((_, i) => i);
		}
		const reply = await roles.ask<readonly number[]>({
			role: 'verifier', what: 'see which points of a document were asked for', effort: 'low', beside: FIRST_BESIDE + this.calls++, system: POINTS_PROMPT,
			user: pointsRequest(job, name, points, host.language), read: json => readPoints(json, points.length)
		}, token);
		if (reply.value && !reply.value.length) {
			store.add({ e: 'reading', of: name, points: 0, wrong: [], why: [] });
		} else if (!reply.value && !token.isCancellationRequested) {
			store.add({ e: 'note', text: `The finished work could not be read against the ${points.length} points of ${name}. ${reply.error ?? ''}`.trim() });
		}
		return reply.value ?? [];
	}

	private async read(name: string, points: readonly string[], asked: readonly number[], material: IMaterial): Promise<IPointFault[]> {
		const { store, token } = this.e;
		const groups = Array.from({ length: Math.ceil(asked.length / POINTS_PER_CALL) }, (_, i) => asked.slice(i * POINTS_PER_CALL, (i + 1) * POINTS_PER_CALL));
		const each = await Promise.all(groups.map(g => this.readGroup(name, points, g, material)));
		if (token.isCancellationRequested) {
			// (Continue reads it again)
			return [];
		}
		const unread = groups.filter((_, i) => !each[i]).flat().length;
		const faults = each.flatMap(r => r?.faults ?? []);
		if (unread < asked.length) {
			store.add({ e: 'reading', of: name, points: asked.length - unread, wrong: faults.map(f => f.point), why: faults.map(f => f.why) });
			this.readings.set(name, (this.readings.get(name) ?? 0) + 1);
		}
		if (unread) {
			store.add({ e: 'note', text: `${unread} of the ${asked.length} points of ${name} could not be read against the finished work` });
		}
		each.flatMap(r => r?.doubts ?? []).forEach(d => store.add({ e: 'note', text: `The Verifier thinks that this point of ${name} is not done as it says, but no command showed it: ${oneLine(points[d.at], 80)} (${oneLine(d.why)})` }));
		return faults;
	}

	/** One call for a few points; what it names and does not show, it shows in a second one or takes back. Undefined: no answer. */
	private async readGroup(name: string, points: readonly string[], group: readonly number[], material: IMaterial): Promise<{ readonly faults: readonly IPointFault[]; readonly doubts: readonly IPointReply[] } | undefined> {
		const { store: { job }, host, roles, token } = this.e;
		const beside = FIRST_BESIDE + this.calls++;
		const ask = (which: readonly number[], user: string) => {
			const o = { role: 'verifier' as const, what: 'read the finished work against the points of a document', effort: 'low' as const, beside, system: POINTS_CHECK_PROMPT, user, read: (json: Record<string, unknown>) => readPointCheck(json, which) };
			// (files that did not fit are looked up; with all there, tools would only cost time)
			return material.missing.length ? roles.look<readonly IPointReply[]>({ ...o, maxTurns: 8 }, token) : roles.ask<readonly IPointReply[]>(o, token);
		};
		const text = group.map(i => `[${i + 1}] ${points[i]}`);
		const first = await ask(group, pointsCheckRequest(job, name, text, material, host.language));
		if (!first.value) {
			return undefined;
		}
		const faults: IPointFault[] = [];
		const shown = async (claims: readonly IPointReply[]): Promise<IClaim[]> => {
			const left: IClaim[] = [];
			for (const c of claims.filter(c => c.state === 'wrong')) {
				const command = c.command && commandIn(material.goTo, c.command);
				const came = command && !token.isCancellationRequested ? await this.runs.queue(() => this.e.checks.tryCommand(command, token)) : undefined;
				if (came?.shows) {
					faults.push({ point: points[c.at], why: c.why, ...(c.example ? { example: c.example } : {}), command: command! });
				} else {
					left.push({ ...c, ...(came ? { came: came.text } : {}) });
				}
			}
			return left;
		};
		const open = await shown(first.value);
		if (!open.length || token.isCancellationRequested) {
			return { faults, doubts: [] };
		}
		const second = await ask(open.map(c => c.at), pointsAgainRequest(job, name, text, material, open, host.language));
		return { faults, doubts: second.value ? await shown(second.value) : open };
	}
}
