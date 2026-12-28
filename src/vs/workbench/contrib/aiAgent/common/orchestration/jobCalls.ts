/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { FINISHED_STEPS, IJob, IJobAction, JobEvent, taskOfId } from './jobModel.js';
import { placeName } from './jobText.js';

/** A tool call with the step it was made in ("T1/S2"), or the task when it belongs to none of its steps. */
export interface IPlacedCall {
	readonly on: string;
	readonly call: IJobAction;
	/** Outside of the steps: it was made while the steps were being planned, or after the last one. */
	readonly planning: boolean;
}

/** UI-223: every tool call of a job, also those outside of its steps (the job itself has only those of the steps): "All steps" of the desktop and of the phone. */
export class JobCalls {
	private readonly byNo = new Map<number, IPlacedCall>();
	/** The tasks whose newest step was accepted. */
	private readonly accepted = new Set<string>();

	clear(): void {
		this.byNo.clear();
		this.accepted.clear();
	}

	add(ev: JobEvent): void {
		if (ev.e === 'action') {
			const had = this.byNo.get(ev.no);
			if (had?.on === ev.on) {
				Object.assign(had.call, { state: ev.state, ms: ev.ms, changed: ev.changed, notRun: ev.notRun });
			} else {
				this.byNo.set(ev.no, { on: ev.on, planning: !this.accepted.has(ev.on), call: { no: ev.no, tool: ev.tool, on: ev.target, why: ev.why, ...(ev.said ? { said: ev.said } : {}), state: ev.state, ms: ev.ms, changed: ev.changed, notRun: ev.notRun } });
			}
		} else if (ev.e === 'step_state') {
			const task = taskOfId(ev.id);
			if (FINISHED_STEPS.includes(ev.state)) {
				this.accepted.add(task);
			} else {
				this.accepted.delete(task);
			}
		}
	}

	/** In the order of their numbers. */
	all(): readonly IPlacedCall[] {
		return [...this.byNo.values()].sort((a, b) => a.call.no - b.call.no);
	}

	get(no: number): IPlacedCall | undefined {
		return this.byNo.get(no);
	}

	get count(): number {
		return this.byNo.size;
	}
}

/** Where a call was made: "T3, step 2 of plan 1", "Planning T3", "T3, after the last step" (a job with one task: without its number). */
export function callPlaceWords(job: IJob, { on, planning }: IPlacedCall): string {
	const name = placeName(job, on);
	if (on.includes('/')) {
		return name ?? '';
	}
	const task = job.tasks.length > 1 ? name : undefined;
	return planning ? ['Planning', task].filter(x => x).join(' ') : task ? `${task}, after the last step` : 'After the last step';
}
