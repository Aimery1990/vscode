/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { formatClockTime, formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { applyJobEvent, currentAttempt, IJob, JobEvent, newJob } from './jobModel.js';
import { isCorrecting, oneStep } from './jobStages.js';
import { ONE_AI_STAGES, OneAiStage, oneAiStageNow } from './oneAiStages.js';
import { caseOf, jobStateWords } from './jobText.js';

/*
 * UI-260: what a run of one AI went through, for whoever reads its record and did not see it: every stage of ONE_AI_STAGES
 * with who did it, from when to when, and what came of it. Read from the events, so the records of before have it too.
 */

/** What the engine calls the writing of the list (oneAi.ts). */
const WRITES_LIST = 'write down what was asked for';
const SECOND_AI = 'a second AI (the Verifier), in a conversation of its own';
const WORKER = 'the AI that does the work (the Executor)';

/** A function: what is only known a moment later (the list is noted after the one who wrote it has ended). */
type Said = string | (() => string);
const said = (text: Said) => typeof text === 'string' ? text : text();

export interface IStageRow {
	readonly stage: OneAiStage;
	/** Of the run: Continue begins the next one. */
	readonly round: number;
	who: string;
	/** Undefined: it never began. */
	readonly at?: string;
	end?: string;
	/** Empty: it goes on, or the record ends in it. */
	outcome: Said;
}

/** A stage began or ended with an event. */
export interface IStageMoment {
	readonly at: string;
	readonly text: Said;
}

const NAMES = ONE_AI_STAGES;
const ORDER = Object.keys(NAMES) as readonly OneAiStage[];
const ENDED: Readonly<Record<Extract<JobEvent, { readonly e: 'end' }>['state'], string>> = { done: 'Not finished', not_done: 'Not finished', stopped: 'Stopped here', error: 'Failed here' };
const saidOnce = (label: string, detail: string) => detail.toLowerCase().startsWith(label.toLowerCase()) ? detail : `${label}: ${detail}`;

export class OneAiRunStages {
	private readonly rows: IStageRow[] = [];
	private round = 1;
	/** Somebody was asked something in the check that goes on. */
	private isAsked = false;

	/** `job`: as it is after the event. */
	add(job: IJob, ev: JobEvent): readonly IStageMoment[] {
		if (ev.e === 'start') {
			// (what a run that was cut off had not finished stays without an end)
			this.rows.filter(r => r.at && !r.end && !r.outcome).forEach(r => { r.outcome = 'Interrupted'; });
			this.round = ev.round;
		}
		if (!job.oneAi) {
			return [];
		}
		switch (ev.e) {
			case 'asks':
				if (ev.role === 'verifier' && ev.what === WRITES_LIST) {
					return this.begin('list', ev.at, SECOND_AI);
				}
				this.isAsked ||= ev.role === 'verifier' && !!this.open('look', 'again');
				if (this.isAsked) {
					this.open('look', 'again')!.who = this.open('again') ? 'the program ran the same commands again, the second AI (the Verifier) read what came out' : SECOND_AI;
				}
				return [];
			case 'use':
				return ev.role === 'verifier' && ev.what === WRITES_LIST ? this.close(ev.at, () => listOutcome(job, ev.error), 'list') : [];
			case 'attempt':
				return this.begin(isCorrecting(job) ? 'corrections' : 'work', ev.at, WORKER);
			case 'checking':
				this.isAsked = false;
				return [
					...this.close(ev.at, this.open('corrections') ? 'Handed in again' : 'Handed in', 'work', 'corrections'),
					...this.begin(isCorrecting(job) ? 'again' : 'look', ev.at, isCorrecting(job) ? 'the program' : '-')
				];
			case 'judge':
				return [...this.close(ev.at, 'Handed in', 'work', 'corrections'), ...this.close(ev.at, ev.by === 'program' ? `${this.isAsked ? 'Not finished' : 'Not done'}: ${ev.why}` : checkOutcome(job), 'look', 'again')];
			case 'end': {
				return [
					...this.close(ev.at, ev.state === 'stopped' && ev.why || `${ENDED[ev.state]}${ev.why ? `: ${ev.why}` : ''}`, 'list', 'work', 'corrections', 'look', 'again'),
					...this.begin('result', ev.at, 'the program'),
					...this.close(ev.at, resultOutcome(job), 'result')
				];
			}
		}
		return [];
	}

	/** The stage a call of the second AI belongs to. */
	nameNow(): string {
		return NAMES[this.open('look', 'again')?.stage ?? 'list'];
	}

	/** All stages of the newest round, also those that did not begin, after the ones of the rounds before. `live`: the run goes on. */
	all(job: IJob, live: boolean): readonly IStageRow[] {
		if (!job.oneAi) {
			return [];
		}
		const mine = this.rows.filter(r => r.round === this.round);
		const before = this.rows.filter(r => r.round !== this.round).sort((a, b) => a.round - b.round || ORDER.indexOf(a.stage) - ORDER.indexOf(b.stage));
		return [...before, ...ORDER.flatMap((stage): readonly IStageRow[] => {
			const had = mine.filter(r => r.stage === stage);
			if (had.length) {
				return had.map(r => r.outcome ? r : { ...r, outcome: live ? 'Goes on now' : 'Interrupted: the record ends here' });
			}
			const { state, label, detail } = oneAiStageNow(job, stage, live);
			return [{ stage, round: this.round, who: '-', outcome: saidOnce(stage === 'look' && state === 'not_run' ? 'Not done' : label, detail) }];
		})];
	}

	private open(...of: readonly OneAiStage[]): IStageRow | undefined {
		return this.rows.findLast(r => r.round === this.round && !r.end && of.includes(r.stage));
	}

	private begin(stage: OneAiStage, at: string, who: string): readonly IStageMoment[] {
		this.rows.push({ stage, round: this.round, who, at, outcome: '' });
		return stage === 'result' ? [] : [{ at, text: `Stage begins: ${NAMES[stage]}${stage === 'look' ? `, by ${SECOND_AI}` : ''}` }];
	}

	private close(at: string, outcome: Said, ...of: readonly OneAiStage[]): readonly IStageMoment[] {
		return this.rows.filter(r => r.round === this.round && !r.end && of.includes(r.stage)).map(r => {
			Object.assign(r, { end: at, outcome });
			return { at, text: () => r.stage === 'result' ? `${NAMES.result}: ${said(outcome)}` : `Stage ends: ${NAMES[r.stage]}. ${said(outcome)}` };
		});
	}
}

function resultOutcome(job: IJob): string {
	const { state, label, second, detail } = oneAiStageNow(job, 'result', false);
	if (state === 'not_run') {
		const { label: ended, why } = jobStateWords(job);
		return why ? saidOnce(ended, why) : ended;
	}
	return `${label}${job.requirements.length && second ? `: ${second}` : ''}${job.end?.state === 'done' ? '' : `. ${detail.trim().replace(/\.$/, '')}`}`;
}

function listOutcome(job: IJob, error: string | undefined): string {
	const { length } = job.requirements.filter(r => r.state !== 'dropped');
	return length ? `${length} requirement${length === 1 ? '' : 's'}` : `No list was written${error ? `: ${error}` : ''}`;
}

/** What the check says of its cases, the wrong ones by name. */
function checkOutcome(job: IJob): string {
	const all = (currentAttempt(oneStep(job))?.check ?? []).filter(c => !caseOf(job, c.id)?.out);
	const wrong = all.filter(c => c.got === 'fail');
	const right = all.filter(c => c.got === 'pass').length;
	const open = all.length - right - wrong.length;
	return [
		`${all.length} case${all.length === 1 ? '' : 's'}: ${[`${right} right`, ...(wrong.length ? [`${wrong.length} wrong`] : []), ...(open ? [`${open} not checked`] : [])].join(', ')}`,
		...(wrong.length ? [`Wrong: ${wrong.map(c => (caseOf(job, c.id)?.what ?? c.why ?? c.id).replace(/^Also found: /, '')).join('; ')}`] : [])
	].join('. ');
}

/** The heads of the columns, and the lines as cells. */
export const STAGE_COLUMNS = ['Stage', 'Who did it', 'Begin', 'End', 'Time', 'What came of it'] as const;

export function stageCells(rows: readonly IStageRow[]): readonly (readonly string[])[] {
	const several = rows.some(r => r.round !== rows[0].round);
	const time = (iso: string | undefined) => iso && isFinite(Date.parse(iso)) ? formatClockTime(Date.parse(iso)) : '-';
	return rows.map(r => [
		`${several ? `Round ${r.round}: ` : ''}${NAMES[r.stage]}`, r.who, time(r.at), time(r.end),
		r.at && r.end && r.stage !== 'result' ? formatRunDuration(Date.parse(r.end) - Date.parse(r.at)) || '-' : '-', said(r.outcome)
	]);
}

/** The same as plain lines (Copy). */
export function stageLines(events: readonly JobEvent[], live: boolean): readonly string[] {
	if (!events.length) {
		return [];
	}
	const job = newJob('', events[0].at, '');
	const stages = new OneAiRunStages();
	for (const ev of events) {
		applyJobEvent(job, ev);
		stages.add(job, ev);
	}
	const rows = stageCells(stages.all(job, live));
	return rows.length ? [STAGE_COLUMNS, ...rows].map(c => c.join(' | ')) : [];
}
