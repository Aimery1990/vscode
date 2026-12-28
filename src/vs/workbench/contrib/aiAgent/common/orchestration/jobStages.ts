/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IJob, IJobRequirement, IJobStage } from './jobModel.js';

/*
 * UI-246: the requirements of a job in stages, for the page. One AI does all of the work and all of it is checked once, at the
 * end: until then nobody knows whether a stage is right, only whether the AI said that it works on it.
 */

/** Before the check: `not_begun`: the AI has not named it, `working`: it named it last, `worked_on`: it named it before, and nobody has checked it yet. After it: as its requirements are. */
export type StageState = 'not_begun' | 'working' | 'worked_on' | 'correcting' | 'met' | 'partly' | 'not_met' | 'not_checked';

export interface IStageNow {
	/** Undefined: the requirements that belong to no stage (what every work is looked at for in the end). */
	readonly stage: IJobStage | undefined;
	readonly requirements: readonly IJobRequirement[];
	readonly state: StageState;
}

/** The stages in their order, and behind them what belongs to none. Empty: the job has no stages. */
export function stagesOf(job: IJob): readonly IStageNow[] {
	const isKnown = (id: string | undefined) => job.stages.some(s => s.id === id);
	const rest = job.requirements.filter(r => !isKnown(r.stage));
	return !job.stages.length ? [] : [
		...job.stages.map(stage => {
			const requirements = job.requirements.filter(r => r.stage === stage.id);
			return { stage, requirements, state: stageState(job, requirements, stage) };
		}),
		...(rest.length ? [{ stage: undefined, requirements: rest, state: stageState(job, rest) }] : [])
	];
}

function stageState(job: IJob, all: readonly IJobRequirement[], stage?: IJobStage): StageState {
	const wanted = all.filter(r => r.state !== 'dropped');
	const has = (is: (r: IJobRequirement) => boolean) => wanted.some(is);
	if (has(r => r.now === 'correcting')) {
		return 'correcting';
	}
	if (has(r => r.state !== 'open' || r.now !== undefined)) {
		return has(r => r.state === 'partly' || r.state === 'not_met') ? wanted.every(r => r.state === 'not_met') ? 'not_met' : 'partly'
			: has(r => r.state === 'open') ? 'not_checked' : 'met';
	}
	return !stage || !job.stagesBegun.includes(stage.id) ? 'not_begun' : job.stageNow === stage.id && !job.end ? 'working' : 'worked_on';
}
