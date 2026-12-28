/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IJob, IJobRequirement, IJobStage, IJobTask, leafTasks } from './jobModel.js';

/*
 * UI-246: the requirements of a job in stages, for the page. One AI does all of the work and all of it is checked once, at the
 * end: until then nobody knows whether a stage is right, only whether the AI said that it works on it.
 */

/** Before the check: `not_begun`: the AI has not named it, `working`: it named it last, `worked_on`: it named it before, and nobody has checked it yet. After it: as its requirements are. */
export type StageState = 'not_begun' | 'working' | 'worked_on' | 'correcting' | 'met' | 'partly' | 'not_met' | 'not_checked';

export interface IStageNow {
	/** What the page calls it: "Stage 2". No task has such an id. */
	readonly id: string;
	/** Undefined: the requirements that belong to no stage (what every work is looked at for in the end). */
	readonly stage: IJobStage | undefined;
	readonly requirements: readonly IJobRequirement[];
	readonly state: StageState;
}

const WHOLE_WORK = 'The whole work';

/** The stages in their order, and behind them what belongs to none. Empty: the job has no stages. */
export function stagesOf(job: IJob): readonly IStageNow[] {
	const isKnown = (id: string | undefined) => job.stages.some(s => s.id === id);
	const rest = job.requirements.filter(r => !isKnown(r.stage));
	return !job.stages.length ? [] : [
		...job.stages.map((stage, i) => {
			const requirements = job.requirements.filter(r => r.stage === stage.id);
			return { id: `Stage ${i + 1}`, stage, requirements, state: stageState(job, requirements, stage) };
		}),
		...(rest.length ? [{ id: WHOLE_WORK, stage: undefined, requirements: rest, state: stageState(job, rest) }] : [])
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

const LABELS: Readonly<Record<StageState, string>> = {
	not_begun: 'Not begun', working: 'Working on it', worked_on: 'Worked on, not checked yet', correcting: 'Being corrected',
	met: 'Met', partly: 'Partly met', not_met: 'Not met', not_checked: 'Not checked'
};

/** `label`: not there while nobody can say how it stands (the AI named no stage so far). `live`: the job goes on now. */
export function stageWords(job: IJob, s: IStageNow, live: boolean): { readonly label?: string; readonly count: string } {
	const wanted = s.requirements.filter(r => r.state !== 'dropped');
	const all = `${wanted.length} requirement${wanted.length === 1 ? '' : 's'}`;
	const said = s.state !== 'not_begun' || !!s.stage && !!job.stagesBegun.length;
	return {
		...(said ? { label: LABELS[s.state === 'working' && !live ? 'worked_on' : s.state] } : {}),
		count: wanted.some(r => r.state !== 'open' || r.now) ? `${wanted.filter(r => r.state === 'met').length} of ${all}` : all
	};
}

/** What the graph has a box for: the stages, when one AI does the work as one task. Empty: the tasks. */
export const stagesInGraph = (job: IJob): readonly IStageNow[] => leafTasks(job).length > 1 ? [] : stagesOf(job).filter(s => s.stage);

/** The stages as the layout reads tasks: which one builds on which. */
export function stagesAsTasks(job: IJob): readonly Pick<IJobTask, 'id' | 'needs'>[] {
	const stages = stagesInGraph(job);
	return stages.map(({ id, stage }) => ({
		id, needs: stage!.needs.flatMap(n => {
			const on = stages.find(s => s.stage!.id === n)?.id;
			return on === undefined || on === id ? [] : [{ on, kind: 'data' as const, state: 'open' as const }];
		})
	}));
}
