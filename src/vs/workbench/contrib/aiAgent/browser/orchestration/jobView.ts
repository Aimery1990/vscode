/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, EventType, getWindow, isHTMLElement, scheduleAtNextAnimationFrame, WindowIntervalTimer } from '../../../../../base/browser/dom.js';
import { disposableTimeout } from '../../../../../base/common/async.js';
import { Codicon } from '../../../../../base/common/codicons.js';
import { Disposable, DisposableStore, MutableDisposable, toDisposable } from '../../../../../base/common/lifecycle.js';
import { accButton, accFilterPill, accLink, accPill, AccPillVariant, accShowMenu } from '../../../customModules/browser/componentCardStyles.js';
import { formatAbsoluteRunTime, formatClockTime, formatRunDuration } from '../../../workflowsManager/common/ticketRunHistory.js';
import { formatTokens } from '../../common/aiAgentConfig.js';
import { barRuns } from '../../common/intentPlan.js';
import { callPlaceWords, IPlacedCall, JobCalls } from '../../common/orchestration/jobCalls.js';
import { IAtWork, beginningNow, isFinalCheck, isListing, jobNow, oneAiNow, stepNow, testNow } from '../../common/orchestration/atWork.js';
import { endBoxNow, endBoxOf, IEndBox } from '../../common/orchestration/finalCheck.js';
import { canStartNow, IStartNow } from '../../common/orchestration/jobGraph.js';
import { childrenOf, countedCases, currentAttempt, currentPlan, currentStep, FINISHED_STEPS, IJob, IJobCase, IJobPlan, IJobQuestion, IJobRequirement, IJobStep, IJobTask, isEnded, ITokenUse, JOB_ROLES, JobEnd, JobEvent, JobRole, leafTasks, newJob, openNeeds, openQuestions, outcomeOf, planSteps, stepOf, stepOfId, taskOf, taskOfId, totalUse } from '../../common/orchestration/jobModel.js';
import { IAskedCounts } from '../../common/deliveryState.js';
import { askedCounts, isNotChecked } from '../../common/orchestration/askedFor.js';
import { actionWords, historyLine, IHistoryLine, isDoneConditionally, isNotNeeded, ITaskNow, jobPlainText, jobStateWords, jobSummaryLine, needStateWords, needWords, notPassed, planWords, requirementWords, ROLE_LABELS, TASK_GROUP_LABELS, TaskGroup, taskNow, taskOrigin } from '../../common/orchestration/jobText.js';
import { isOneAi } from '../../common/orchestration/oneAiStages.js';
import { casesFor, countPoints, IPointAtEnd, IStageNow, lastPoint, lookNow, oneStep, POINT_ORDER, pointParts, pointsAtEnd, PointState, pointsFor, pointsOfJob, requirementStands, ITryOf, Stands, STANDS_LABELS, standsCounts, standsLine, stagesInGraph, stagesOf, stageWords, triedIn, triesFor, triesOf, worstOf } from '../../common/orchestration/jobStages.js';
import { isCut, wholeTexts } from '../../common/orchestration/wholeTexts.js';
import { IWorkStep, stepsFor, stepsOfWork, workStepName } from '../../common/orchestration/oneAiSteps.js';
import { stageLines } from '../../common/orchestration/oneAiRunStages.js';
import { repliesOf } from '../../common/orchestration/repliesNow.js';
import { DrawBudget, drawKeyed, IKeyedPart, isDrawable, objectSig } from '../liveDraw.js';
import { JobGraphView } from './jobGraphView.js';
import { CONDITIONAL, endBoxVisual, IJobVisual, jobIcon, JobTone, LEVEL_VISUALS, requirementVisual, standsVisual, taskVisual, toneClass, WAITS_FOR_USER } from './jobIcons.js';
import { CALL_NOT_SAVED, callKey, callRow, callsNow, caseRow, callStateWords, checkStands, copyButton, copyText, drawLive, fact, filesPart, fold, group, idWords, IJobScreen, IJobStepHost, linked, linkedPart, livePlace, listPart, longText, plural, pointRows, pointsPart, pointWords, resultRow, rowWords, setAttrs, sigOf, stepKey, stepRow, textFact, textPart, Toned, toldTimes, triesNow, tryNowRow, tryRow, wayToCall, wayToCase, wayToPoint, wayToWork, wholeLine, workNow, workStepKey, workStepRow, workSteps } from './jobStepView.js';

/*
 * AI-07: the view of a job: its goal, the questions for the user, how far it is, its tasks (as a tree, a graph or a list)
 * with all their steps, the models it used and what happened. The AI Agent card, the node settings, an answer of Agent
 * Central and a tab of its own show the same view.
 *
 * - Everything comes from the job and its events: what did not happen is not shown.
 * - A drawing makes only what is new (liveDraw.ts), a long list in several frames, and waits while the mouse is pressed.
 * - What the user opened, typed or chose belongs to the job, not to the elements: it is still there when the run has
 *   ended and when the page is opened again.
 */

/** What the view reads at every drawing. */
export interface IJobViewSource {
	readonly job: IJob;
	readonly events: readonly JobEvent[];
	/** Grows with every event. */
	readonly version: number;
	/** The run goes on now. */
	readonly running: boolean;
	/** UI-249: the error of the run stands above the job and says why it is open: it is not said again. */
	readonly isWhySaid?: boolean;
}

export interface IJobViewHost extends IJobStepHost {
	readonly place: 'card' | 'node' | 'chat' | 'tab' | 'web';
	/** UI-236: only this is drawn, for the phone (jobForWeb.ts): how far it is, or with `task` the inside of one task. `turned`: what is open there. `safe`: the job is a safe view already, the events are not: what is said of them goes through this. */
	readonly only?: { readonly task?: string; readonly turned: readonly string[]; safe<T extends object>(of: T): T };
	/** UI-242: the user wants the problems the final check found to be fixed. Not there: no button for it. */
	fixProblems?(requirements: readonly string[]): void;
	/** UI-223: where "All steps" stands instead of under the tasks: the card has it at its bottom, beside its other records. */
	readonly stepsIn?: HTMLElement;
	openTab?(): void;
	/** The run around the job, for a copy of everything: its state, the tokens per model, the whole diffs. */
	runText?(): string;
	/** The answer of the user goes to the job (and Continue starts when it had ended). */
	reply?(question: IJobQuestion, text: string): Promise<void>;
	/** UI-227: a task begins now, beside the others (only while the run goes on). */
	startNow?(task: string): IStartNow;
}

// ----- what the user did with a view -----

interface IAnswer {
	/** What is typed and not sent yet. */
	text: string;
	sending?: boolean;
	/** What became of it. */
	said?: string;
}

interface IJobViewState {
	/** The rows that are not as they were at the start. */
	readonly turned: Set<string>;
	/** UI-252: the stages that opened themselves while the run goes on. They do not close themselves: the page would jump with every step. */
	readonly begun: Set<string>;
	/** By question. */
	readonly answers: Map<string, IAnswer>;
	/** Only tasks in this state. */
	filter?: TaskGroup;
	/** The task picked in the graph. */
	selected?: string;
	/** UI-255: which of the checks that failed, or were not checked, was shown last (by all of them). */
	readonly shown: Map<string, number>;
	/** Why a task the user wanted to start did not start. */
	notStarted?: { readonly task: string; readonly why: string };
}

/** What the page of an element is scrolled by. */
function scrolledBy(el: HTMLElement): HTMLElement | undefined {
	for (let p = el.parentElement; p; p = p.parentElement) {
		if (p.scrollHeight > p.clientHeight + 1 && /auto|scroll/.test(getWindow(p).getComputedStyle(p).overflowY)) {
			return p;
		}
	}
	return undefined;
}

const newState = (turned: readonly string[] = []): IJobViewState => ({ turned: new Set(turned), begun: new Set(), answers: new Map(), shown: new Map() });
const states = new Map<string, IJobViewState>();
const MAX_STATES = 50;

function stateOf(place: string, job: string): IJobViewState {
	const key = `${place} ${job}`;
	const state = states.get(key) ?? newState();
	// the one used last stands at the end; the one at the front goes when there are too many
	states.delete(key);
	states.set(key, state);
	if (states.size > MAX_STATES) {
		states.delete([...states.keys()][0]);
	}
	return state;
}

type Mode = 'tree' | 'graph' | 'list';
const MODES: readonly (readonly [Mode, string])[] = [['tree', 'Tree'], ['graph', 'Graph'], ['list', 'List']];
/** How the tasks are shown: one choice for all jobs of the window. */
let chosen: Mode = 'tree';

// ----- what only the events say -----

/** The tool calls, which model worked where, how long a task was really worked on, and how many lines the history has. Reads each event once. */
class EventFacts {
	private first: JobEvent | undefined;
	private read = 0;
	/** The time of the last event. */
	private last = 0;
	/** By "<role> <step or task>", the newest. */
	private readonly models = new Map<string, string>();
	private readonly roleModels = new Map<JobRole, Set<string>>();
	/** Since when a task is at work. */
	private readonly active = new Map<string, number>();
	/** How long it was at work before. */
	private readonly worked = new Map<string, number>();
	readonly calls = new JobCalls();
	/** Since when a call runs. */
	private readonly begun = new Map<number, number>();
	lines = 0;

	/** `history`: its lines are counted. */
	update(job: IJob, events: readonly JobEvent[], history: boolean): void {
		if (events[0] !== this.first || events.length < this.read) {
			this.first = events[0];
			this.read = this.last = this.lines = 0;
			[this.models, this.roleModels, this.active, this.worked, this.calls, this.begun].forEach(m => m.clear());
		}
		for (; this.read < events.length; this.read++) {
			const ev = events[this.read];
			this.lines += history && historyLine(job, ev) ? 1 : 0;
			this.add(ev);
			this.calls.add(ev);
		}
	}

	private add(ev: JobEvent): void {
		if (ev.e === 'start') {
			// (a run that was cut off has no end: it was at work until its last event)
			this.rest([...this.active.keys()]);
		}
		this.last = Date.parse(ev.at) || this.last;
		if (ev.e === 'end') {
			this.rest([...this.active.keys()]);
		} else if (ev.e === 'task_state') {
			if (ev.state !== 'running' && ev.state !== 'analyzing') {
				this.rest([ev.task]);
			} else if (!this.active.has(ev.task)) {
				this.active.set(ev.task, this.last);
			}
		} else if (ev.e === 'action') {
			if (ev.state === 'running') {
				this.begun.set(ev.no, this.last);
			} else {
				this.begun.delete(ev.no);
			}
		} else if (ev.e === 'use' && ev.model) {
			for (const place of [ev.on, ev.task]) {
				if (place !== undefined) {
					this.models.set(`${ev.role} ${place}`, ev.model);
				}
			}
			this.roleModels.set(ev.role, (this.roleModels.get(ev.role) ?? new Set()).add(ev.model));
		}
	}

	private rest(tasks: readonly string[]): void {
		for (const task of tasks) {
			this.worked.set(task, this.time(task, false).ms);
			this.active.delete(task);
		}
	}

	callSince(no: number): number | undefined {
		return this.begun.get(no);
	}

	/** The model that worked as this role on a step or a task. */
	model(role: JobRole, place: string): string | undefined {
		return this.models.get(`${role} ${place}`);
	}

	/** All models of a role. */
	modelsOf(role: JobRole): readonly string[] {
		return [...this.roleModels.get(role) ?? []];
	}

	/** The calls of a task that belong to none of its steps. */
	ownCalls(task: string): readonly IPlacedCall[] {
		return this.calls.all().filter(c => c.on === task);
	}

	/** Without the pauses between two rounds. `since`: it is at work now, and this is when it would have begun without a pause. */
	time(task: string, live: boolean): { readonly ms: number; readonly since?: number } {
		const worked = this.worked.get(task) ?? 0;
		const since = this.active.get(task);
		return since === undefined ? { ms: worked } : { ms: worked + this.last - since, ...(live ? { since: since - worked } : {}) };
	}
}

// ----- the view -----

/** The rows a drawing makes; the others follow in the next frames. */
const ROWS_PER_DRAW = 60;
const NEWEST_LINES = 200;
const TARGET_MS = 2000;

const WORKS: IJobVisual = { icon: Codicon.loading, tone: 'run', spin: true };
const UNDERSTOOD: IJobVisual = { icon: Codicon.circleSmallFilled, tone: 'muted' };
const INTERRUPTED: IJobVisual = { icon: Codicon.warning, tone: 'warn' };
const ENDS: Readonly<Record<JobEnd, readonly [IJobVisual, AccPillVariant]>> = {
	done: [{ icon: Codicon.passFilled, tone: 'ok' }, 'success'],
	not_done: [{ icon: Codicon.warning, tone: 'warn' }, 'warning'],
	stopped: [{ icon: Codicon.stopCircle, tone: 'muted' }, 'neutral'],
	error: [{ icon: Codicon.error, tone: 'bad' }, 'error']
};
/** The order of the groups of the list, and of the blocks of a bar with many tasks. */
const POOL: readonly TaskGroup[] = ['running', 'analyzing', 'ready', 'queued', 'blocked', 'retry', 'draft', 'failed', 'partly', 'not_checked', 'not_done', 'conditional', 'completed', 'cancelled'];
const NOT_LIVE = 'Interrupted';
const HISTORY_VISUALS: Readonly<Record<IHistoryLine['kind'], IJobVisual>> = {
	plan: { icon: Codicon.listTree, tone: 'muted' },
	state: { icon: Codicon.circleSmallFilled, tone: 'muted' },
	test: { icon: Codicon.beaker, tone: 'verifier' },
	decision: { icon: Codicon.law, tone: 'judge' },
	work: { icon: Codicon.tools, tone: 'executor' },
	note: { icon: Codicon.info, tone: 'muted' }
};

const works = (t: IJobTask) => t.state === 'running' || t.state === 'analyzing';
const cachedWords = (u: ITokenUse) => u.cached ? ` (${formatTokens(u.cached)} cached)` : '';
const tokenWords = (u: ITokenUse) => `${plural(u.calls, 'call')}, ${formatTokens(u.input + u.output)} tokens${cachedWords(u)}`;
const taskKey = (id: string) => `t:${id}`;
const requirementKey = (id: string) => `r:${id}`;
/** UI-246: a stage, and how a requirement was checked: open while there is something to see in it (`isOpenAtFirst`); what the user opened or closed stays so. */
const stageKey = (id: string) => `g:${id}`;
const checksKey = (requirement: string) => `q:${requirement}`;
const OPENS_ITSELF = /^[gn]:/;
const OPEN_STAGES: readonly Stands[] = ['working', 'correcting', 'partly', 'not_met', 'failed'];
/**
 * UI-248: a kind of what a run left behind (its requirements, checks, steps, tasks): one line that says how many and
 * whether something is wrong. Closed until the user opens it; in a tab of its own, where there is room, it is open.
 */
export const kindKey = (kind: 'requirements' | 'checks' | 'steps' | 'tasks') => `n:${kind}`;
/** While the run goes on these two stand there without such a row: when the user opened something in them, it is not taken away at the end. */
const OPENED_IN: Readonly<Record<string, RegExp>> = { [kindKey('requirements')]: /^(?:g:.* open|[fqw]:.*)$/, [kindKey('tasks')]: /^t:/ };
/** The row of a requirement with what the AI did for it. In it are the steps (`f:R2:s5`) and their calls (`f:R2:<number>`). */
const actionsKey = (requirement: string) => `f:${requirement}`;
/** UI-272: no requirement has this id: what the AI did without a word what for. */
const NO_REQUIREMENT = 'none';

/** The call a row shows, in the steps or under a requirement. */
export const callOfRow = (key: string) => Number(/^(?:c|f:[^:]+):(\d+)$/.exec(key)?.[1] ?? NaN);
/** The rows of all checks of a run that is over, in "Checks". */
const ALL_POINTS = 'p:end';
const planKey = (task: string, v: number) => `v:${task}/${v}`;
const plansKey = (task: string) => `v:${task}`;
const ownCallsKey = (task: string, planning: boolean) => `l:${task}:${planning ? 'planning' : 'after'}`;
const ALL_CALLS = 'calls';
const detailKey = (task: string) => `d:${task}`;
/** The rows to open for a place, from outside to inside, and the row it is (undefined: the view itself). */
interface IWay {
	readonly open: readonly string[];
	readonly at?: string;
}

/** A command of the check is shown as running for at least this long. */
const SHOWN_RUNNING_MS = 1000;

/** So many requirements stand there while the run goes on; of more only those it is at. */
const FEW_REQUIREMENTS = 5;

/** More steps for a requirement are counted, not named. */
const FEW_STEPS = 4;

/** A reason of a requirement that is longer is one line until it is opened. */
const SHORT_WHY = 160;

export class JobView extends Disposable {
	private readonly root: HTMLElement;
	private readonly stepsRoot: HTMLElement | undefined;
	private readonly screen: IJobScreen;
	private readonly seen = new EventFacts();
	private readonly graph = this._register(new MutableDisposable<JobGraphView>());
	private readonly tryEnds = this._register(new MutableDisposable());
	private readonly nextFrame = this._register(new MutableDisposable());
	private readonly target = this._register(new MutableDisposable());
	private readonly press = this._register(new MutableDisposable<DisposableStore>());
	private readonly ticker: WindowIntervalTimer;
	/** The running times on the screen, and since when they run. */
	private readonly clocks = new Map<HTMLElement, number>();
	private ticks = false;

	private source: IJobViewSource | undefined;
	private state = newState();
	/** UI-255: how everything stands when the work is over, the worst first; and the same by its id. */
	private atEnd: readonly IPointAtEnd[] = [];
	private endOf: ReadonlyMap<string, PointState> = new Map();
	/** UI-254 */
	private wholeOf: (text: string) => string = text => text;
	/** What was drawn last. */
	private drawn = '';

	constructor(parent: HTMLElement, private readonly host: IJobViewHost) {
		super();
		this.root = append(parent, $('div.job-view', { 'data-place': host.place }));
		this._register(toDisposable(() => this.root.remove()));
		this.ticker = this._register(new WindowIntervalTimer(parent));
		this.stepsRoot = host.stepsIn && append(host.stepsIn, $('div.job-view', { 'data-place': host.place }));
		this._register(toDisposable(() => this.stepsRoot?.remove()));
		for (const root of [this.root, this.stepsRoot]) {
			if (root) {
				this._register(addDisposableListener(root, EventType.POINTER_DOWN, () => this.hold(), true));
			}
		}
		this._register(addDisposableListener(this.root, EventType.CONTEXT_MENU, (e: MouseEvent) => this.taskMenu(e)));
		this.screen = {
			job: newJob('', '', ''), live: false, budget: new DrawBudget(), host,
			isOpen: key => OPENS_ITSELF.test(key) && !host.only ? this.isOpenAtFirst(key) : this.state.turned.has(key) !== key.startsWith('r:'),
			setOpen: (key, open) => {
				this.turn(key, open);
				this.paint();
			},
			reveal: id => { this.reveal(id); },
			whole: text => this.wholeOf(text),
			atEnd: id => this.endOf.get(id),
			showNext: ids => this.showNext(ids),
			get replies() { return repliesOf(this.job); },
			short: host.place === 'web',
			clock: since => this.clock(since), callSince: no => this.seen.callSince(no),
			modelOf: (role, step) => this.seen.model(role, step) ?? this.seen.model(role, taskOfId(step)) ?? (role === 'executor' ? this.screen.job.model : undefined)
		};
	}

	/** Cheap to call often: draws only what changed. */
	draw(source: IJobViewSource): void {
		this.source = source;
		if (!this.press.value && this.drawn !== drawingOf(source)) {
			this.inPlace(() => this.paint());
		}
	}

	/**
	 * UI-252: when something above the list of what goes on must get higher (a stage begins for the first time), the page is
	 * scrolled by as much: what the user looks at stays where it is. Not after a click of the user: then the clicked row stays.
	 */
	private inPlace(paint: () => void): void {
		const list = () => this.screen.live && this.screen.listNow?.isConnected ? this.screen.listNow : undefined;
		const before = list()?.getBoundingClientRect();
		paint();
		const after = before?.height ? list()?.getBoundingClientRect() : undefined;
		const moved = before && after?.height ? after.top - before.top : 0;
		if (Math.abs(moved) >= 1) {
			const page = scrolledBy(this.root);
			const seen = page?.getBoundingClientRect();
			if (page && seen && before!.bottom > seen.top && before!.top < seen.bottom) {
				page.scrollTop += moved;
			}
		}
	}

	/** Opens a requirement, task, step or test case with everything above it, and scrolls to it. */
	reveal(id: string): boolean {
		const job = this.source?.job;
		const work = job && stepsOfWork(job, this.screen.live).find(w => workStepKey(w.no) === id);
		if (work) {
			return this.goTo({ open: [kindKey('steps'), ...wayToWork(this.screen, work.actions[0].no).filter(k => k !== callKey(work.actions[0].no))], at: id });
		}
		const t = job && taskOf(job, taskOfId(id));
		if (!t) {
			return !!job?.requirements.some(r => r.id === id) && this.goTo(this.wayToRequirement(id));
		}
		if (id === t.id) {
			return this.goTo(this.wayToTask(t));
		}
		const plan = t.plans.find(p => id === `${t.id}/p${p.v}`);
		if (plan) {
			return this.goTo(this.wayToPlan(t, plan));
		}
		const step = stepOf(job, stepOfId(id));
		if (step && !this.screen.live && pointsOfJob(job) && countedCases(step).some(c => c.id === id)) {
			return this.goTo(inside({ open: [kindKey('checks')] }, wayToPoint(step, ALL_POINTS, id)));
		}
		return !!step && (id === step.id || step.cases.some(c => c.id === id)) && this.goTo(this.wayToStep(t, step, id === step.id ? [] : wayToCase(step, id)));
	}

	/** UI-255: the first of them, at the next click the one after it. */
	private showNext(ids: readonly string[]): void {
		const { shown } = this.state;
		const key = ids.join(' ');
		const at = ((shown.get(key) ?? -1) + 1) % ids.length;
		shown.set(key, at);
		this.reveal(ids[at]);
	}

	/** Whether what could not be judged stands in a line of its own ("Checks"), which `revealChecks` opens. Of several tasks it is with each of them. */
	get hasChecks(): boolean {
		const job = this.source?.job;
		const leaves = job ? leafTasks(job) : [];
		return leaves.length === 1 && (!!taskNow(job!, leaves[0]).open || !!job!.end && !!pointsOfJob(job!));
	}

	revealChecks(): boolean {
		return this.hasChecks && this.goTo({ open: [kindKey('checks')], at: kindKey('checks') });
	}

	/** How many calls "All steps" has. */
	get callCount(): number {
		return this.seen.calls.count;
	}

	/** Whether the job has this tool call. */
	hasCall(no: number): boolean {
		return !!this.placeOfCall(no);
	}

	private placeOfCall(no: number): { readonly t: IJobTask; readonly place: IPlacedCall } | undefined {
		const source = this.source;
		if (source) {
			this.seen.update(source.job, source.events, !this.host.only);
		}
		const place = this.seen.calls.get(no);
		const t = source && place && taskOf(source.job, taskOfId(place.on));
		return t && { t, place };
	}

	/** Opens the step of a tool call and the call in it. */
	revealCall(no: number): boolean {
		const found = this.placeOfCall(no);
		if (!found) {
			return false;
		}
		const { t, place } = found;
		const step = t.steps.find(x => x.id === place.on);
		if (step && oneStep(this.screen.job)?.id === step.id) {
			return this.goTo({ open: [kindKey('steps'), ...wayToWork(this.screen, no)], at: callKey(no) });
		}
		return this.goTo(step ? this.wayToStep(t, step, wayToCall(step, no)) : inside(this.wayInto(t), [ownCallsKey(t.id, place.planning), callKey(no)]));
	}

	// ----- drawing -----

	private paint(budget = new DrawBudget(this.root.isConnected ? ROWS_PER_DRAW : undefined)): void {
		const source = this.source;
		if (!source) {
			return;
		}
		const { job, running } = source;
		this.drawn = drawingOf(source);
		const { only } = this.host;
		this.state = only ? newState(only.turned) : stateOf(this.host.place, job.id);
		this.screen.job = job;
		this.wholeOf = wholeTexts(job);
		this.atEnd = running || !job.end ? [] : pointsAtEnd(job);
		this.endOf = new Map(this.atEnd.map(p => [p.id, p.state]));
		this.screen.live = running && !job.end;
		this.screen.budget = budget;
		if (this.screen.live) {
			stagesOf(job, true).filter(s => this.isStageAtWork(s)).forEach(s => this.state.begun.add(stageKey(s.id)));
		} else {
			this.state.begun.clear();
		}
		this.seen.update(job, source.events, !this.host.only);
		setAttrs(this.root, { 'data-job': job.id, 'data-phase': job.phase, 'data-end': job.end?.state ?? '' });
		// (named by the job: nothing of one job, such as a half typed answer, stays in the view of another one)
		drawKeyed(this.root, [group(`job ${job.id}`, 'job-parts', this.parts())]);
		if (this.stepsRoot) {
			drawKeyed(this.stepsRoot, [group(`job ${job.id}`, 'job-parts', this.allSteps())]);
		}
		if (this.clocks.size && !this.ticks) {
			this.ticks = true;
			this.ticker.cancelAndSet(() => this.tick(), 1000);
		}
		this.nextFrame.value = budget.more ? scheduleAtNextAnimationFrame(getWindow(this.root), () => this.inPlace(() => this.paint())) : undefined;
	}

	/** A drawing between the press and the click of the mouse could take the pressed element away. */
	private hold(): void {
		const win = getWindow(this.root);
		const store = this.press.value = new DisposableStore();
		const release = () => {
			store.clear();
			// after the click of this press
			store.add(disposableTimeout(() => {
				this.press.clear();
				if (this.source) {
					this.draw(this.source);
				}
			}, 0));
		};
		store.add(addDisposableListener(win, EventType.POINTER_UP, release, true));
		store.add(addDisposableListener(win, 'pointercancel', release, true));
		// (a press that ends outside of the window)
		store.add(disposableTimeout(release, 3000));
	}

	private isOpenAtFirst(key: string): boolean {
		const { turned } = this.state;
		const { job, live } = this.screen;
		if (key.startsWith('n:')) {
			return turned.has(`${key} open`) || !turned.has(`${key} closed`) && (this.host.place === 'tab' || !!OPENED_IN[key] && [...turned].some(k => OPENED_IN[key].test(k)));
		}
		return turned.has(`${key} open`) || !turned.has(`${key} closed`)
			&& (live ? this.state.begun.has(key) : stagesOf(job, live).some(s => stageKey(s.id) === key && this.isStageAtWork(s)));
	}

	private isStageAtWork(s: IStageNow): boolean {
		// (without a word which ones are tried now, all of them are)
		return OPEN_STAGES.includes(s.state) || s.state === 'checking' && this.screen.job.reqsNow.checking.length > 0;
	}

	private turn(key: string, open: boolean): void {
		if (OPENS_ITSELF.test(key)) {
			this.state.turned.delete(`${key} ${open ? 'closed' : 'open'}`);
			this.state.turned.add(`${key} ${open ? 'open' : 'closed'}`);
		} else if (open !== this.screen.isOpen(key) && !this.state.turned.delete(key)) {
			this.state.turned.add(key);
		}
	}

	/** A time that runs: "1:12". */
	private clock(since: number): HTMLElement {
		const el = $('span.job-clock', { 'data-since': String(since) }, clockWords(Date.now() - since));
		this.clocks.set(el, since);
		return el;
	}

	private tick(): void {
		const seen = isDrawable(this.root);
		if (!this.root.isConnected) {
			// (a page that was closed; the next drawing starts it again)
			this.ticker.cancel();
			this.ticks = false;
			return;
		}
		for (const [el, since] of this.clocks) {
			if (!this.root.contains(el)) {
				this.clocks.delete(el);
			} else if (seen) {
				el.textContent = clockWords(Date.now() - since);
			}
		}
		if (!this.clocks.size) {
			this.ticker.cancel();
			this.ticks = false;
		}
	}

	private parts(): IKeyedPart[] {
		const { job } = this.screen;
		const leaves = leafTasks(job);
		const several = leaves.length > 1;
		if (this.host.only) {
			const task = this.host.only.task;
			const t = task === undefined ? undefined : taskOf(job, task);
			const check = endBoxOf(job, task);
			const stage = stagesInGraph(job, this.screen.live).find(s => s.id === task);
			return stage ? [this.stageDetail(stage)] : t && oneStep(job) ? [this.requirements(), this.allWork(t)] : t ? [group(`d ${t.id}`, 'job-detail', [this.detailHead(t), ...this.taskBody(t)])] : task !== undefined && check !== undefined ? [this.checkDetail(task, check)] : task === undefined ? [...this.whole(), ...this.verdict(), ...(several ? [this.progress(leaves)] : []), ...(oneStep(job) && job.requirements.length ? [this.requirementsHead()] : [])] : [];
		}
		const one = !!oneStep(job);
		const staged = one && stagesInGraph(job).length > 0;
		if (!isOneAi(job) && !(several && chosen === 'graph')) {
			this.graph.clear();
		}
		const tasks = () => [this.progress(leaves), this.tools(leaves), ...this.notStarted(), chosen === 'graph' ? this.graphArea() : chosen === 'list' ? this.pool(leaves) : this.tree(leaves)];
		return [
			...this.head(leaves),
			...openQuestions(job, true).map(q => this.question(q)),
			// (UI-259: from the first moment on, and it stays when the run is over)
			...(isOneAi(job) ? [this.graphArea()] : []),
			...(one ? [this.requirements(staged), this.allWork(leaves[0])]
				: !several ? leaves.length || !isOneAi(job) ? [this.tree(leaves)] : [] : this.screen.live ? tasks() : [this.kind('tasks', 'Tasks', this.tasksStand(leaves), tasks)]),
			...(this.stepsRoot ? [] : this.allSteps()),
			...this.use(),
			...this.history()
		];
	}

	// ----- the head -----

	private head(leaves: readonly IJobTask[]): IKeyedPart[] {
		const { job, live } = this.screen;
		const { label, why } = jobStateWords(job);
		const worst = job.end && job.end.state !== 'error' ? worstOf(countPoints(this.atEnd.map(p => p.state))) : undefined;
		const [visual, variant]: readonly [IJobVisual, AccPillVariant] = worst === 'failed' ? [LEVEL_VISUALS.failed, 'error']
			: worst === 'not_checked' && job.end!.state !== 'done' || isDoneConditionally(job) && isNotChecked(job) ? [LEVEL_VISUALS.not_checked, 'warning'] : isDoneConditionally(job) ? [CONDITIONAL, 'success'] : job.end ? ENDS[job.end.state] : live ? [WORKS, 'accent'] : [INTERRUPTED, 'warning'];
		const state = job.end || live ? label : NOT_LIVE;
		const goal = job.goal || job.request;
		const { openTab } = this.host;
		// (the box of the question says it)
		const asksOnly = !!why && /waits for your answer/.test(why) && openQuestions(job, true).length > 0;
		return [
			{
				key: 'head', sig: sigOf(goal, state, variant),
				create: () => $('div.job-head', undefined, jobIcon(visual), $(job.goal ? 'div.job-goal' : 'div.job-goal.job-goal-request', undefined, `Goal: ${goal}`),
					named('job-state', accPill(state, variant)), copyButton(this.screen, 'job', 'Copy everything about this work', () => this.wholeText()))
			},
			...(why && job.end?.state !== 'done' && !asksOnly && !this.source?.isWhySaid ? [linkedPart(this.screen, 'end', 'job-end-why', why)] : []),
			...this.verdict(),
			...(oneStep(job) ? this.whole() : []),
			...(openTab && this.host.place !== 'tab' ? [{ key: 'tab', sig: '', create: () => $('div.job-open-tab', undefined, accLink('Open full view', () => this.host.openTab?.(), 'Open this in a tab of its own')) }] : []),
			fold(this.screen, { key: 'wrote', cls: 'job-wrote', sig: sigOf(!!job.ownRules), row: () => [rowWords([job.ownRules ? 'What you wrote: Goal and Rules' : 'What you wrote'])], body: () => this.wrote() }),
			...(job.goal || job.tasks.length ? [fold(this.screen, { key: 'asked', cls: 'job-asked', sig: '', row: () => [rowWords(['How the AI understood it'])], body: () => this.asked(leaves) })] : []),
			...(oneStep(job) ? [] : this.whole())
		];
	}

	wholeOfText(text: string): string {
		return this.wholeOf(text);
	}

	/** UI-257: how much of what the user asked for could not be checked, when the work is over. */
	get askedNow(): IAskedCounts | undefined {
		const job = this.source?.job;
		return job?.end && askedCounts(job);
	}

	get hasFailed(): boolean {
		return this.atEnd.some(p => p.state === 'failed');
	}

	/** UI-255: how all checks came out, when the work is over; what is wrong and what was not checked is one click away. */
	private verdict(): IKeyedPart[] {
		const points = this.atEnd;
		const parts = pointParts(countPoints(points.map(p => p.state)));
		if (!parts.some(p => p.state !== 'passed')) {
			return [];
		}
		const shown = parts.map(({ state, words }) => {
			const ids = points.filter(p => p.state === state).map(p => p.id);
			const at = this.state.shown.get(ids.join(' '));
			return { state, words, ids, place: at === undefined ? '' : `${at + 1} of ${ids.length}` };
		});
		// (on the phone a place cannot be opened from outside of its task)
		const isPlain = !!this.screen.short;
		return [{
			key: 'verdict', sig: sigOf(shown), create: () => $('div.job-verdict', undefined, $('span.job-id', undefined, 'Checks:'), ...shown.map(({ state, words, ids, place }) =>
				$(`span.job-toned.${toneClass(state === 'passed' ? 'muted' : LEVEL_VISUALS[state].tone)}`, undefined,
					...(state === 'passed' || isPlain ? [words] : [accLink(`Show ${words}`, () => this.screen.showNext(ids), 'Opens the place and goes there. Click again for the next one'), ...(place ? [` (${place})`] : [])]))))
		}];
	}

	/** What goes on for the job as a whole: the first model call says nothing until it is ready; the look at everything at the end takes long too. */
	private whole(): IKeyedPart[] {
		const { job, live } = this.screen;
		const events = this.source?.events ?? [];
		const one = live ? oneAiNow(job, events, this.screen.replies) : undefined;
		if (one) {
			return [group('one', 'job-now', [group('line', 'job-now-line', [
				{ key: 'icon', sig: '', create: () => jobIcon(WORKS) },
				{ key: 'text', sig: sigOf(one), create: () => this.nowText(one) }
			])])];
		}
		const whole = !live ? undefined : beginningNow(job, events) ?? jobNow(job, events);
		return whole ? [{ key: 'whole', sig: sigOf(whole), create: () => $('div.job-now', undefined, $('div.job-now-line', undefined, jobIcon(WORKS), $('span.job-now-text', undefined, whole.words), ...(whole.since === undefined ? [] : [this.clock(whole.since)]))) }]
			// (its place stays when there is nothing to say for a moment)
			: live && job.oneAi ? [{ key: 'whole', sig: '', create: () => $('div.job-now', undefined, $('div.job-now-line', undefined, jobIcon(WORKS), $('span.job-now-text', undefined, 'Now: working'))) }] : [];
	}

	/** UI-252: one line, however long the words are, with the time always in it; all of it when the mouse is on it. */
	private nowText({ step, words, since, place }: IAtWork & { readonly step?: string; readonly place?: string }): HTMLElement {
		const dot = ' \u00b7 ';
		const at = step ? `${step}${dot}` : '';
		const where = place ? `${dot}${place}` : '';
		return $('span.job-now-text.job-now-one', { title: `Now: ${at}${words}${where}` },
			$('span.job-id', undefined, 'Now: '), ...(step ? [$('span.job-now-step', undefined, step), $('span', undefined, dot)] : []), $('span.job-now-words', undefined, words),
			...(since === undefined ? [] : [$('span.job-now-time', undefined, ' for ', this.clock(since))]), ...(where ? [$('span.job-now-place', undefined, where)] : []));
	}

	/** The user's own words, nothing of the AI between them. */
	private wrote(): IKeyedPart[] {
		const { request, ownRules } = this.screen.job;
		const text = (words: string) => textPart('text', 'job-text.job-request', words);
		return ownRules ? [...fact('request', 'Goal', [text(request)]), ...fact('own_rules', 'Rules', [text(ownRules)])] : [text(request)];
	}

	private asked(leaves: readonly IJobTask[]): IKeyedPart[] {
		const s = this.screen;
		const { job } = s;
		const only = leaves.length === 1 ? leaves[0] : undefined;
		const said = new Set(job.requirements.flatMap(r => r.doneWhen));
		const waiting = openQuestions(job, true);
		const open = openQuestions(job).filter(q => !waiting.includes(q));
		const answered = job.questions.filter(q => q.answer !== undefined);
		return [
			...job.requirements.map(r => group(`r ${r.id}`, 'job-asked-one', [
				this.requirementHead(r, true),
				...textFact(s, 'quote', 'Your words', r.quote && `"${r.quote}"`),
				...fact('done', 'Done when', listPart(s, 'lines', r.doneWhen))
			])),
			...(only ? [group('only', 'job-asked-one', [
				...textFact(s, 'why', 'Why', only.why),
				...fact('done', 'Done when', listPart(s, 'lines', only.doneWhen.filter(l => !said.has(l))))
			])] : []),
			...fact('rules', 'For all the work', listPart(s, 'lines', [...job.constraints, ...(job.commits ? ['The changes are committed to git'] : [])])),
			...fact('assumed', 'Taken for granted, because it was not said', listPart(s, 'lines', open.filter(q => q.assume).map(q => `${q.question} ${q.assume}`))),
			...fact('open', 'Not said, and not answered yet', listPart(s, 'lines', open.filter(q => !q.assume).map(q => q.question))),
			...fact('answered', 'Your answers', listPart(s, 'lines', answered.map(q => `${q.question} ${q.answer}`)))
		];
	}

	// ----- questions -----

	private question(q: IJobQuestion): IKeyedPart {
		const { job, live } = this.screen;
		const t = job.tasks.length > 1 ? taskOf(job, q.task ?? '') : undefined;
		const answer = this.state.answers.get(q.id) ?? { text: '' };
		this.state.answers.set(q.id, answer);
		const field: IKeyedPart = {
			key: 'field', sig: '',
			create: () => {
				const el = $<HTMLTextAreaElement>('textarea.job-answer', { rows: '2', placeholder: 'Your answer', 'aria-label': `Your answer to: ${q.question}` });
				el.value = answer.text;
				el.oninput = () => answer.text = el.value;
				el.onkeydown = e => {
					if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
						e.preventDefault();
						e.stopPropagation();
						this.send(q, answer);
					}
				};
				return el;
			},
			update: el => {
				const area = el as HTMLTextAreaElement;
				area.disabled = !!answer.sending;
				if (area.value !== answer.text) {
					area.value = answer.text;
				}
			}
		};
		return group(`question ${q.id}`, 'job-question.job-tone-user', [
			{
				key: 'text', sig: sigOf(t?.title, q.question),
				create: () => $('div.job-question-head', undefined, jobIcon(WAITS_FOR_USER), $('div.job-question-words', undefined,
					$('div.job-question-who', undefined, ...(t ? [...linked(this.screen, t.id), ` ${t.title} waits for your answer`] : ['The work waits for your answer'])),
					$('div.job-text', undefined, q.question)))
			},
			...(this.host.reply ? [
				field,
				...(answer.said ? [{ key: 'said', sig: answer.said, create: () => $('div.job-small.job-answer-said', { role: 'status' }, answer.said!) }] : []),
				{
					key: 'send', sig: sigOf(live, answer.sending),
					create: () => {
						const el = accButton(live ? 'Send answer' : 'Answer and continue', 'primary', { small: true, attrs: { title: 'Cmd+Enter or Ctrl+Enter' } });
						el.disabled = !!answer.sending;
						el.onclick = () => this.send(q, answer);
						return el;
					}
				}
			] : [])
		], { 'data-question': q.id });
	}

	private async send(q: IJobQuestion, answer: IAnswer): Promise<void> {
		if (answer.sending || !answer.text.trim()) {
			return;
		}
		answer.sending = true;
		answer.said = 'Sending...';
		this.paint();
		try {
			await this.host.reply!(q, answer.text.trim());
			answer.text = '';
			answer.said = 'Your answer was sent.';
		} catch (e) {
			// (what is typed stays)
			answer.said = `The answer could not be sent. ${e instanceof Error ? e.message : e}`;
		}
		answer.sending = false;
		if (!this._store.isDisposed) {
			this.paint();
		}
	}

	// ----- the kinds of what a run left behind (UI-248) -----

	private kind(kind: Parameters<typeof kindKey>[0], label: string, words: readonly (string | Toned)[], body: () => readonly IKeyedPart[]): IKeyedPart {
		return fold(this.screen, { key: kindKey(kind), cls: 'job-kind', attrs: { 'data-kind': kind }, sig: sigOf(label, words), row: () => [rowWords([label], words)], body });
	}

	/** How many requirements stand how, in colour what the user should see. */
	private requirementsStand(): (string | Toned)[] {
		const { job, live } = this.screen;
		return standsCounts(job, live).map(({ stands, words }) => tonedWords(words, standsVisual(stands, live).tone));
	}

	private requirementsKind(rows: () => readonly IKeyedPart[]): IKeyedPart {
		return this.kind('requirements', 'Requirements', this.requirementsStand(), rows);
	}

	/** UI-255: what failed or was not checked in these tasks and their parts, when the work is over: a row says what is in it. */
	private openIn(...tasks: readonly IJobTask[]): (string | Toned)[] {
		const inside = (t: IJobTask): PointState[] => [...planSteps(t).flatMap(x => x.cases), t].flatMap(x => this.endOf.get(x.id) ?? []).concat(childrenOf(this.screen.job, t.id).flatMap(inside));
		return pointWords({ ...countPoints(tasks.flatMap(inside)), passed: 0 });
	}

	/** The colour is that of what is worst. A requirement that is not met is told too: its tasks may all be done. */
	private tasksStand(leaves: readonly IJobTask[]): (string | Toned)[] {
		const { job, live } = this.screen;
		const tones = leaves.map(t => taskVisual(job, t, live).tone);
		const line = jobSummaryLine(job).replace(/ (running|analyzing)\b/g, ' interrupted');
		return [tonedWords(line, TONES_TO_SEE.find(x => tones.includes(x)) ?? 'muted'), ...this.openIn(...leaves), ...this.requirementsStand().flatMap(x => typeof x === 'string' ? [] : [[x[0].replace(/^(\d+)/, n => plural(Number(n), 'requirement')), x[1]] as const])];
	}

	/** What was checked, with what could not be judged or did not pass. Of several steps the results are with each of them. */
	private checksKind(t: IJobTask): IKeyedPart[] {
		const s = this.screen;
		const step = oneStep(s.job);
		const { open } = this.taskWords(t);
		if (step && s.live) {
			return [this.kind('checks', 'Checks', checkStands(s, t, step), () => [...triesNow(s, step), resultRow(s, t, step)])];
		}
		const points = step && pointsOfJob(s.job);
		if (step && points) {
			return [this.kind('checks', 'Checks', pointWords(points), () => [group('points', 'job-cases', pointRows(s, t, step, ALL_POINTS)), resultRow(s, t, step)])];
		}
		if (!step && !open) {
			return [];
		}
		const all = planSteps(t).flatMap(x => {
			const checked = x.attempts.filter(a => a.check.length).at(-1);
			return countedCases(x).map(c => checked ? outcomeOf(checked, c.id)?.got : undefined);
		});
		const count = (got: string) => all.filter(x => x === got).length;
		const [passed, failed] = [count('pass'), count('fail')];
		const rest = open ? Math.max(0, open.length - failed) : all.length - passed - failed;
		const words: (string | Toned)[] = [
			...(failed ? [[`${failed} failed`, 'bad'] as const] : []), ...(rest ? [[`${rest} not checked`, 'warn'] as const] : []), ...(passed ? [`${passed} passed`] : [])
		];
		return [this.kind('checks', 'Checks', words, () => [...(open ? [group('judged', 'job-judged', this.points(t, open))] : []), ...(step ? [resultRow(s, t, step)] : [])])];
	}

	private stepsWords(t: IJobTask): (string | Toned)[] {
		const { job, live } = this.screen;
		if (oneStep(job)) {
			const steps = stepsOfWork(job, live);
			const actions = steps.flatMap(w => w.actions);
			const told = oneStep(job)!.attempts.reduce((n, a) => n + (a.told?.length ?? 0), 0);
			const failed = actions.filter(a => a.state === 'failed').length;
			const notRun = actions.filter(a => a.state === 'blocked' && !/^skipped/i.test(a.notRun ?? '')).length;
			const ms = steps.reduce((n, w) => n + (w.ms ?? 0), 0);
			return [
				plural(steps.length, 'step'), plural(actions.length, 'action'), ...(!live && ms ? [formatRunDuration(ms)] : []),
				...(failed ? [`${plural(failed, 'action')} failed${live ? '' : ' on the way'}`] : []), ...(notRun ? [live ? [`${plural(notRun, 'action')} not run`, 'warn'] as const : `${plural(notRun, 'action')} not run`] : []),
				...(told ? [[toldTimes(told), 'judge'] as const] : []),
				...(steps.at(-1)?.state === 'stopped' ? [live ? ['the last one was stopped', 'warn'] as const : 'the last one was stopped'] : [])
			];
		}
		const steps = planSteps(t);
		const done = steps.filter(x => FINISHED_STEPS.includes(x.state)).length;
		const failed = steps.filter(x => x.state === 'failed').length;
		const { ms } = this.seen.time(t.id, false);
		return [
			done < steps.length ? `${done} of ${plural(steps.length, 'step')} done` : plural(steps.length, 'step'), ...(!live && ms ? [formatRunDuration(ms)] : []),
			...(failed ? [[`${failed} failed`, 'bad'] as const] : [])
		];
	}

	/** While the steps are closed, what goes on is seen all the same. */
	private stepsNow(t: IJobTask): IKeyedPart[] {
		const s = this.screen;
		if (!s.live || s.isOpen(kindKey('steps'))) {
			return [];
		}
		const own = this.ownCallsNow(t);
		const step = oneStep(s.job) ? undefined : currentStep(t);
		const steps = planSteps(t);
		return [
			...(own ? callsNow(s, own) : []), ...(oneStep(s.job) ? workNow(s) : step ? [stepRow(s, t, step, `Step ${steps.indexOf(step) + 1}`)] : []),
			...(steps.length || own ? [] : [this.noSteps(t)])
		];
	}

	// ----- how far it is -----

	private progress(leaves: readonly IJobTask[]): IKeyedPart {
		const { job, live } = this.screen;
		const line = live ? jobSummaryLine(job) : jobSummaryLine(job).replace(/ (running|analyzing)\b/g, ' interrupted');
		// (one block per task; more than there is room for: one block per state)
		const tones = (of: readonly IJobTask[]) => barRuns(of.map(t => taskVisual(job, t, live).tone));
		const { dense, runs } = tones(leaves).dense ? tones(POOL.flatMap(state => leaves.filter(t => taskNow(job, t).group === state))) : tones(leaves);
		const now = live ? job.tasks.filter(t => works(t) && (!childrenOf(job, t.id).length || planSteps(t).length) || t.steps.some(x => testNow(job, x))) : [];
		return group('progress', 'job-progress-part', [
			group('line', 'job-progress-line', [
				{
					key: 'bar', sig: sigOf(runs, line),
					create: () => $(`div.job-bar${dense ? '.job-bar-dense' : ''}`, { role: 'img', 'aria-label': line },
						...runs.map(r => $(`span.job-seg.${toneClass(r.cls as JobTone)}`, { style: `flex-grow: ${r.n}` })))
				},
				// (one element whose words change: a screen reader says the new ones)
				{ key: 'words', sig: '', create: () => $('div.job-progress-text', { role: 'status', 'aria-live': 'polite' }), update: el => { if (el.textContent !== line) { el.textContent = line; } } }
			]),
			group('now', 'job-now', now.map(t => this.nowLine(t)))
		]);
	}

	private nowLine(t: IJobTask): IKeyedPart {
		const { job, replies } = this.screen;
		// (at the end a test of a finished step runs again)
		const step = t.steps.find(x => testNow(job, x)) ?? currentStep(t);
		const steps = planSteps(t);
		const place = step ? `: step ${steps.indexOf(step) + 1} of ${steps.length}${steps.length > 1 ? `, ${step.title}` : ''}` : '';
		// (for a moment after its last step a task has no current one: it is not planned again)
		const doing = step && t.state !== 'analyzing' ? stepNow(job, step, replies) : { words: steps.length && t.state !== 'analyzing' ? 'finishing' : 'planning' };
		// (the time of a finished task says nothing about the test that runs again)
		const { since } = isFinalCheck(job) ? { since: undefined } : this.seen.time(t.id, true);
		return {
			key: t.id, sig: '',
			create: () => {
				const el = $<HTMLButtonElement>('button.job-now-line', { type: 'button', 'data-task': t.id });
				el.onclick = () => {
					const now = taskOf(this.screen.job, t.id);
					this.reveal(now?.steps.find(x => testNow(this.screen.job, x))?.id ?? (now && currentStep(now)?.id) ?? t.id);
				};
				return el;
			},
			// (what goes on changes often: the button stays, with the keyboard focus)
			update: el => {
				drawKeyed(el, [
					{ key: 'icon', sig: '', create: () => jobIcon(WORKS) },
					{ key: 'text', sig: sigOf(t.title, place), create: () => $('span.job-now-text', undefined, idWords(t.id), ` ${t.title}${place} `, livePlace()) },
					...(since !== undefined ? [{ key: 'time', sig: String(since), create: () => this.clock(since) }] : [])
				]);
				drawLive(this.screen, el, [doing]);
			}
		};
	}

	private tools(leaves: readonly IJobTask[]): IKeyedPart {
		const count = (state: TaskGroup) => leaves.filter(t => taskNow(this.screen.job, t).group === state).length;
		const pill = (state: TaskGroup | undefined, words: string): IKeyedPart => ({
			key: state ?? 'all', sig: '',
			create: () => {
				const el = named('job-filter', accFilterPill('', false, { 'data-state': state ?? '' }));
				el.onclick = () => {
					this.state.filter = this.state.filter === state ? undefined : state;
					this.paint();
				};
				return el;
			},
			update: el => {
				el.textContent = words;
				el.setAttribute('aria-pressed', String(this.state.filter === state));
			}
		});
		return group('tools', 'job-tools', [
			this.modes(),
			group('filter', 'acc-filter-row', [
				pill(undefined, `All ${leaves.length}`),
				...POOL.filter(state => count(state) || this.state.filter === state).map(state => pill(state, `${this.stateLabel(state)} ${count(state)}`))
			], { role: 'group', 'aria-label': 'Only tasks that are' })
		]);
	}

	private modes(): IKeyedPart {
		return group('mode', 'acc-segment.job-mode', MODES.map(([name, words]): IKeyedPart => ({
			key: name, sig: '',
			create: () => {
				const el = $<HTMLButtonElement>('button', { type: 'button', 'data-mode': name }, words);
				el.onclick = () => {
					chosen = name;
					this.paint();
				};
				return el;
			},
			update: el => el.setAttribute('aria-pressed', String(chosen === name))
		})), { role: 'group', 'aria-label': 'How the tasks are shown' });
	}

	private stateLabel(state: TaskGroup): string {
		const { job, live } = this.screen;
		return !live && (state === 'running' || state === 'analyzing') ? NOT_LIVE
			: state === 'cancelled' && leafTasks(job).every(t => t.state !== state || isNotNeeded(t)) ? 'Not needed' : TASK_GROUP_LABELS[state];
	}

	private taskWords(t: IJobTask): ITaskNow {
		return taskNow(this.screen.job, t, this.screen.live);
	}

	/** Said when the chosen state has no task any more: the choice of the user stays. */
	private nothingInFilter(leaves: readonly IJobTask[]): IKeyedPart[] {
		const { filter } = this.state;
		return filter && !leaves.some(t => taskNow(this.screen.job, t).group === filter) ? [textPart('nothing', 'job-none', `No task is in the state "${this.stateLabel(filter)}" now.`)] : [];
	}

	// ----- the tree -----

	private tree(leaves: readonly IJobTask[]): IKeyedPart {
		const { job } = this.screen;
		const wanted = job.requirements.length > 1 ? job.requirements : [];
		if (leaves.length < 2) {
			const only = leaves[0];
			const now = only && this.taskWords(only);
			const why = now && !now.open && (now.detail ?? now.why);
			const asked = () => wanted.map(r => this.requirement(r));
			return group('tree', 'job-tree', [
				...(wanted.length && !this.screen.live ? [this.requirementsKind(asked)] : asked()),
				...(why ? [linkedPart(this.screen, 'why', 'job-small', why)] : []),
				...(only ? this.workKinds(only) : [])
			]);
		}
		const { filter } = this.state;
		const shown = (t: IJobTask): boolean => !filter || (childrenOf(job, t.id).length ? childrenOf(job, t.id).some(shown) : taskNow(job, t).group === filter);
		const top = job.tasks.filter(t => t.parent === undefined && shown(t));
		const first = (t: IJobTask) => wanted.find(r => t.serves.includes(r.id));
		return group('tree', 'job-tree', [
			...this.nothingInFilter(leaves),
			...wanted.flatMap(r => {
				const rows = top.filter(t => t.serves.includes(r.id)).map(t => first(t) === r ? this.taskRow(t) : this.taskLink(t, `see ${first(t)!.id}`));
				return rows.length || !filter ? [this.requirementRow(r, rows)] : [];
			}),
			...top.filter(t => !first(t)).map(t => this.taskRow(t))
		]);
	}

	private requirement(r: IJobRequirement): IKeyedPart {
		return group(`r ${r.id}`, 'job-req', [this.requirementHead(r), ...this.wholeRequirement(r), ...this.requirementWhy(r)], { 'data-req': r.id, 'data-state': r.state });
	}

	// ----- the work of one AI (UI-246) -----

	private requirementsHead(): IKeyedPart {
		const { job, live } = this.screen;
		const words = live ? [standsLine(job, live)] : this.requirementsStand();
		return { key: 'head', sig: sigOf(words), create: () => $('div.job-part-head', undefined, rowWords(['Requirements'], words)) };
	}

	/** What was asked for, in its stages, each with what was done for it and how it was checked. `staged`: when the run is over, their graph is with them. */
	private requirements(staged = false): IKeyedPart {
		const { job, live } = this.screen;
		const stages = stagesOf(job, live);
		const rows = this.requirementRows();
		if (!live && job.requirements.length) {
			return this.requirementsKind(() => [...(staged ? [this.graphArea()] : []), ...(stages.length ? stages.map(s => this.stageRow(s, rows)) : job.requirements.map(rows)), ...this.notAssigned()]);
		}
		if (!stages.length && job.requirements.length > FEW_REQUIREMENTS) {
			// (when it is all of them, the line says so)
			// (which one it works on changes with every step: the line "Now" says it. What is wrong stays)
			const now = job.requirements.filter(r => r.now === 'correcting' || ['partly', 'not_met'].includes(requirementStands(job, r, live)));
			return group('requirements', 'job-tree.job-part.job-goes-on', [
				this.requirementsKind(() => [...job.requirements.map(rows), ...this.notAssigned()]), ...(!this.screen.isOpen(kindKey('requirements')) && now.length <= FEW_REQUIREMENTS ? now.map(rows) : [])
			]);
		}
		return group('requirements', `job-tree.job-part${live ? '.job-goes-on' : ''}`, job.requirements.length ? [this.requirementsHead(), ...(stages.length ? stages.map(s => this.stageRow(s, rows)) : job.requirements.map(rows)), ...this.notAssigned()]
			: live && isListing(job) ? [textPart('none', 'job-none', 'The list of what you asked for is being written.')] : []);
	}

	private requirementRows(): (r: IJobRequirement) => IKeyedPart {
		const s = this.screen;
		const steps = stepsFor(stepsOfWork(s.job, s.live));
		const cases = casesFor(s.job);
		const tries = triesFor(s.job, s.live);
		return r => group(`r ${r.id}`, 'job-req', [
			this.requirementHead(r), ...this.wholeRequirement(r), ...this.requirementWhy(r), ...this.doneFor(r, steps.get(r.id) ?? []), ...this.checksOf(r, cases.get(r.id) ?? [], tries)
		], { 'data-req': r.id, 'data-state': requirementStands(s.job, r, s.live), 'data-row': requirementKey(r.id) });
	}

	/** A step for several requirements stands under each of them. The call that runs now is in the list of what goes on, not here too (UI-252). */
	private doneFor(r: IJobRequirement, steps: readonly IWorkStep[]): IKeyedPart[] {
		const s = this.screen;
		const key = actionsKey(r.id);
		const words = [steps.length > FEW_STEPS ? plural(steps.length, 'step') : steps.map(workStepName).join(', '), plural(steps.reduce((n, w) => n + w.actions.length, 0), 'action')];
		return steps.length ? [
			fold(s, { key, cls: 'job-done-for', sig: sigOf(words), row: () => [rowWords(['What the AI did for it'], words)], body: () => steps.map(w => workStepRow(s, w, key)) })
		] : [];
	}

	/** UI-272: the steps of which the AI has not said for which requirement they are. While the run goes on the row is always there: nothing below it moves. */
	private notAssigned(): IKeyedPart[] {
		const s = this.screen;
		const steps = stepsOfWork(s.job, s.live).filter(w => w.unsaid);
		if (s.job.requirements.length < 2 || !oneStep(s.job) || !s.live && !steps.length) {
			return [];
		}
		const key = actionsKey(NO_REQUIREMENT);
		const words = steps.length ? [plural(steps.length, 'step'), plural(steps.reduce((n, w) => n + w.actions.length, 0), 'action')] : ['none'];
		return [fold(s, {
			key, cls: 'job-not-assigned', sig: sigOf(words), row: () => [rowWords(['Not assigned: the AI has not said for which requirement'], words)],
			body: () => steps.length ? steps.map(w => workStepRow(s, w, key)) : [textPart('none', 'job-none', 'Nothing so far.')]
		})];
	}

	/** As soon as something of it was tried, or the check goes on; before that its cases are among what the AI understood. */
	private checksOf(r: IJobRequirement, cases: readonly IJobCase[], tries: ReadonlyMap<string, readonly ITryOf[]>): IKeyedPart[] {
		const s = this.screen;
		const step = oneStep(s.job);
		const stands = requirementStands(s.job, r, s.live);
		// (what came out before says nothing while it is tried again)
		const isTried = stands === 'checking' || stands === 'tried';
		const all = step ? cases.map(c => ({ c, a: isTried ? undefined : triedIn(step, c.id) })) : [];
		if (step && !s.live && pointsOfJob(s.job) && all.length) {
			const order = (c: IJobCase) => POINT_ORDER.indexOf(lastPoint(step, c.id));
			const stand = pointWords(pointsFor(s.job, r));
			const of = taskOf(s.job, taskOfId(step.id))!;
			return [fold(s, {
				key: checksKey(r.id), cls: 'job-checks', sig: sigOf(stand), row: () => [rowWords(['How it was checked'], stand)],
				body: () => [...all].sort((x, y) => order(x.c) - order(y.c)).flatMap(({ c, a }) => {
					const under = `k:${r.id}:${c.id}`;
					const mine = tries.get(c.id) ?? [];
					return [caseRow(s, of, step, a ?? currentAttempt(step), c, { key: under, tries: mine }), ...(mine.length ? [group(`tries ${c.id}`, 'job-tries-of', mine.map(x => tryRow(s, step, x, under)))] : [])];
				})
			})];
		}
		if (!step || !all.length || !isTried && !all.some(x => x.a || tries.has(x.c.id))) {
			return [];
		}
		const count = (got: string) => all.filter(({ c, a }) => outcomeOf(a, c.id)?.got === got).length;
		const [passed, failed] = [count('pass'), count('fail')];
		// (the run ended before the look said what came out)
		const open = all.filter(({ c, a }) => !a && tries.has(c.id)).length;
		const words: (string | Toned)[] = [plural(all.length, 'check'), ...(isTried ? [stands === 'tried' ? 'no result yet' : 'checking'] : [
			...(passed ? [passed === all.length ? 'all passed' : `${passed} passed`] : []), ...(failed ? [[`${failed} failed`, 'bad'] as const] : []), ...(open ? [`${open} without a result`] : []), ...(passed + failed + open < all.length ? [`${all.length - passed - failed - open} not tried`] : [])
		])];
		const task = taskOf(s.job, taskOfId(step.id))!;
		const key = checksKey(r.id);
		return [fold(s, {
			key, cls: 'job-checks', sig: sigOf(words), row: () => [rowWords(['How it was checked'], words)],
			body: () => all.flatMap(({ c, a }) => {
				const got = outcomeOf(a, c.id)?.got;
				const under = `k:${r.id}:${c.id}`;
				const mine = tries.get(c.id) ?? [];
				const waits = stands === 'checking' ? 'checking' : isTried ? 'no result yet' : mine.length ? 'no result' : 'not tried';
				return [
					caseRow(s, task, step, a ?? currentAttempt(step), c, { key: under, stands: got === 'fail' ? ['failed', 'bad'] : got === 'pass' ? 'passed' : got ? 'not tried' : waits }),
					...(mine.length ? [group(`tries ${c.id}`, 'job-tries-of', mine.map(x => tryRow(s, step, x, under)))] : [])
				];
			})
		})];
	}

	/** Everything in the order it was done, with all that belongs to no requirement: a part of its own, not of the last requirement. */
	private allWork(t: IJobTask): IKeyedPart {
		const now = this.taskWords(t);
		const why = !now.open && (now.detail ?? now.why);
		return group('all work', 'job-tree.job-part', [...(why ? [linkedPart(this.screen, 'why', 'job-small', why)] : []), ...this.workKinds(t)], { 'data-live': String(this.screen.live) });
	}

	/** The work of the only task: its checks, its steps, and what goes on now. */
	private workKinds(t: IJobTask): IKeyedPart[] {
		return [...this.checksKind(t), ...this.tryNow(), this.kind('steps', 'Steps', this.stepsWords(t), () => this.work(t)), ...this.stepsNow(t), ...this.result(t)];
	}

	/** UI-252: the command of the check that runs now: once, in a place that is there as long as the check goes on. UI-253: it always says something. */
	private tryNow(): IKeyedPart[] {
		const s = this.screen;
		const step = oneStep(s.job);
		const a = currentAttempt(step);
		if (!step || !a || !lookNow(s.job, s.live) || s.isOpen(kindKey('checks'))) {
			return [];
		}
		const last = triesOf(s.job, a, true).at(-1);
		// (a command of 0.2 s would only flash; the phone gets a picture now and then, not this)
		const left = last && !last.runs && last.t.notRun === undefined && this.host.place !== 'web' ? Date.parse(last.t.at) + SHOWN_RUNNING_MS - Date.now() : 0;
		this.tryEnds.value = left > 0 ? disposableTimeout(() => this.inPlace(() => this.paint()), left) : undefined;
		return [group('try now', 'job-try-now', [tryNowRow(s, last && { t: last.t, runs: last.runs || left > 0 })])];
	}

	private stageRow(s: IStageNow, rows: (r: IJobRequirement) => IKeyedPart): IKeyedPart {
		return fold(this.screen, {
			key: stageKey(s.id), cls: 'job-stage', attrs: { 'data-stage': s.id, 'data-state': s.state }, ...this.stageHead(s),
			body: () => s.requirements.map(rows)
		});
	}

	private stageHead(s: IStageNow): { readonly sig: string; row(): HTMLElement[] } {
		const visual = standsVisual(s.state, this.screen.live);
		const { label, count } = stageWords(s);
		const words = s.points && worstOf(s.points) ? pointWords(s.points) : label ? [this.screen.live ? label : tonedWords(label, visual.tone), count] : [count];
		return { sig: sigOf(s.stage?.title, visual, words), row: () => [jobIcon(visual), rowWords([idWords(s.id), ...(s.stage ? [` ${s.stage.title}`] : [])], words)] };
	}

	private stageDetail(s: IStageNow): IKeyedPart {
		const { sig, row } = this.stageHead(s);
		return group(`d ${s.id}`, `job-detail${this.screen.live ? '.job-goes-on' : ''}`, [{ key: 'head', sig, create: () => $('div.job-detail-head', undefined, ...row()) }, ...s.requirements.map(this.requirementRows())]);
	}

	private requirementRow(r: IJobRequirement, rows: readonly IKeyedPart[]): IKeyedPart {
		const { job } = this.screen;
		const visual = requirementVisual(r, this.screen.live);
		const mine = leafTasks(job).filter(t => t.serves.includes(r.id));
		const stands = r.state !== 'open' || r.now || !mine.length ? this.requirementLabel(r) : `${mine.filter(t => t.state === 'completed').length} of ${plural(mine.length, 'task')}`;
		const inside = this.openIn(...job.tasks.filter(t => t.parent === undefined && t.serves.includes(r.id)));
		return fold(this.screen, {
			key: requirementKey(r.id), cls: 'job-req', attrs: { 'data-req': r.id, 'data-state': r.state }, sig: sigOf(r.title, visual, stands, inside),
			row: () => [jobIcon(visual), rowWords([idWords(r.id), ` ${r.title}`], [this.screen.live ? stands : tonedWords(stands, visual.tone), ...inside])],
			body: () => [...this.wholeRequirement(r), ...this.requirementWhy(r), ...rows]
		});
	}

	/** When the work is over: with the words of every level. */
	private requirementLabel(r: IJobRequirement): string {
		return !this.screen.live && (r.state === 'partly' || r.state === 'not_met') ? STANDS_LABELS.failed : requirementWords(r).label;
	}

	/** `isNeutral`: what was understood, not how it stands. */
	private requirementHead(r: IJobRequirement, isNeutral = false): IKeyedPart {
		const { job, live } = this.screen;
		const stands = oneStep(job) ? requirementStands(job, r, live) : undefined;
		const label = stands ? STANDS_LABELS[stands] : this.requirementLabel(r);
		const visual = isNeutral ? UNDERSTOOD : stands ? standsVisual(stands, live) : requirementVisual(r, live);
		const points = live || stands === 'met' ? undefined : pointsFor(job, r);
		const words = isNeutral ? [] : points && worstOf(points) ? pointWords(points) : [live ? label : tonedWords(label, visual.tone)];
		const name = this.screen.job.requirements.length > 1 ? [idWords(r.id), ` ${r.title}`] : [r.title];
		return { key: 'head', sig: sigOf(name.length, r.title, visual, words), create: () => $('div.job-asked-head', undefined, jobIcon(visual), rowWords(name, words)) };
	}

	/** UI-254: its title ends in "...": all of it, one click away. */
	private wholeRequirement(r: IJobRequirement): IKeyedPart[] {
		const s = this.screen;
		if (!isCut(r.title)) {
			return [];
		}
		const whole = s.whole(r.title);
		const key = `e:${r.id}`;
		const lines = [whole, ...(isCut(whole) ? [r.quote ? `Your words: "${r.quote}"` : 'The end of it was not saved in this run.'] : [])];
		const copies = [`${r.id} ${lines.join('\n')}`, ...(r.why ? [s.whole(r.why)] : []), ...(r.missing ? [`Missing: ${s.whole(r.missing)}`] : [])].join('\n');
		return [fold(s, {
			key, cls: 'job-whole-req', sig: sigOf(copies), row: () => [rowWords(['The whole requirement'], [copyText(s, key, 'Copy the whole requirement and how it stands', copies)])],
			body: () => lines.map((l, i) => textPart(`line ${i}`, 'job-text', l))
		})];
	}

	private requirementWhy(r: IJobRequirement): IKeyedPart[] {
		return [
			...(r.why ? [this.inShort(r, 'why', 'job-small', r.why)] : []),
			...(r.missing ? [this.inShort(r, 'missing', `job-small.job-missing${this.screen.live ? '' : '.job-tone-bad'}`, `Missing: ${r.missing}`)] : [])
		];
	}

	/** UI-245: a long text (one part for each thing that was looked at) would fill the page: its first part, all of it when opened. */
	private inShort(r: IJobRequirement, name: string, cls: string, cut: string): IKeyedPart {
		const text = this.screen.whole(cut);
		return text.length <= SHORT_WHY ? linkedPart(this.screen, name, cls, text)
			: wholeLine(this.screen, `w:${r.id}:${name}`, text, () => [$(`span.${cls}`, undefined, ...linked(this.screen, text))], () => text);
	}

	private taskLink(t: IJobTask, where: string): IKeyedPart {
		const visual = taskVisual(this.screen.job, t, this.screen.live);
		return {
			key: `see ${t.id}`, sig: sigOf(t.title, visual, where), row: true,
			create: () => $('div.job-task-link', undefined, jobIcon(visual), $('span.job-title', { title: t.title }, idWords(t.id), ` ${t.title}`), accLink(where, () => this.reveal(t.id)))
		};
	}

	/** The word of its state; in colour when the user should look at it. */
	private taskStands(t: IJobTask): Toned | string {
		const { tone } = taskVisual(this.screen.job, t, this.screen.live);
		const { label } = this.taskWords(t);
		return tone === 'warn' || tone === 'user' || tone === 'bad' ? [label, tone] : label;
	}

	private taskRow(t: IJobTask): IKeyedPart {
		const visual = taskVisual(this.screen.job, t, this.screen.live);
		const { why, second } = this.taskWords(t);
		const steps = planSteps(t);
		const step = currentStep(t);
		const parts = childrenOf(this.screen.job, t.id);
		const at = !works(t) ? '' : step && steps.length > 1 ? `step ${steps.indexOf(step) + 1} of ${steps.length}`
			: parts.length ? `${parts.filter(p => p.state === 'completed').length} of ${parts.length} parts done` : '';
		const stands = this.taskStands(t);
		const inside = this.openIn(t);
		return fold(this.screen, {
			key: taskKey(t.id), cls: 'job-task', attrs: { 'data-task': t.id, 'data-state': t.state }, sig: sigOf(t.title, visual, stands, second ?? why, at, inside),
			row: () => [jobIcon(visual), rowWords([idWords(t.id), ` ${t.title}`], [stands, ...(at ? [at] : []), ...inside], linked(this.screen, second ?? why ?? ''))],
			body: () => this.taskBody(t)
		});
	}

	// ----- a task, opened -----

	private taskBody(t: IJobTask): IKeyedPart[] {
		return [...this.judged(t), ...this.startButton(t), group('facts', 'job-facts', this.taskFacts(t)), ...this.work(t), ...this.result(t)];
	}

	/** What could not be judged and why, one line each. */
	private points(t: IJobTask, open: readonly string[]): IKeyedPart[] {
		return pointsPart(this.screen, `j:${t.id}`, open);
	}

	/** UI-229: the first thing in the details of a task that is done conditionally: how many checks passed, and what could not be judged and why. */
	private judged(t: IJobTask): IKeyedPart[] {
		const { open, detail } = this.taskWords(t);
		return open ? [group('judged', 'job-judged', [linkedPart(this.screen, 'words', 'job-text', detail!), ...this.points(t, open)])] : [];
	}

	// ----- a task begins now (UI-227) -----

	/** What the user can do so that a task begins now. Undefined: nothing, because it is at work, is over, or is only the sum of its parts. */
	private startOf(t: IJobTask): { readonly label: string; readonly note: string; readonly can: boolean } | undefined {
		const { job, live } = this.screen;
		const { group } = this.taskWords(t);
		if (!live || !this.host.startNow || t.startNow || works(t) || ['ready', 'completed', 'conditional', 'not_checked', 'partly', 'failed', 'not_done', 'cancelled'].includes(group) || childrenOf(job, t.id).length) {
			return undefined;
		}
		const { why, again } = canStartNow(job, t.id);
		return { label: again ? 'Retry now' : 'Run now', note: why ?? (again ? 'Tries it again in another way.' : 'Starts it as an extra task. Uses more tokens at the same time.'), can: why === undefined };
	}

	private start(t: IJobTask): void {
		const why = this.host.startNow?.(t.id).why;
		this.state.notStarted = why === undefined ? undefined : { task: t.id, why };
		this.paint();
	}

	private taskMenu(e: MouseEvent): void {
		const row = isHTMLElement(e.target) ? e.target.closest<HTMLElement>('.job-node, .job-task > summary') : null;
		const t = row && taskOf(this.screen.job, (row.dataset.task ?? row.parentElement?.dataset.task)!);
		const start = t && this.startOf(t);
		if (row && t && start) {
			e.preventDefault();
			e.stopPropagation();
			// (by the keyboard there is no point: under the row then)
			accShowMenu(row, [{ id: 'start-now', label: start.label, icon: Codicon.play, note: start.note, disabled: !start.can, run: () => this.start(t) }], e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : undefined);
		}
	}

	private startButton(t: IJobTask): IKeyedPart[] {
		const start = this.startOf(t);
		return start ? [{
			key: 'start', sig: sigOf(start),
			create: () => {
				const el = accButton(start.label, 'secondary', { small: true });
				el.disabled = !start.can;
				el.onclick = () => this.start(t);
				return $('div.job-start', undefined, el, $('span.job-small', undefined, ...linked(this.screen, start.note)));
			}
		}] : [];
	}

	private notStarted(): IKeyedPart[] {
		const { notStarted } = this.state;
		const t = notStarted && taskOf(this.screen.job, notStarted.task);
		// (it is said until the task begins by itself, or something is started)
		return t && this.screen.live && this.startOf(t) ? [{
			key: 'not started', sig: sigOf(notStarted),
			create: () => $('div.job-small.job-not-started', { role: 'status' }, ...linked(this.screen, `${t.id} was not started. ${notStarted.why}`))
		}] : [];
	}

	private taskFacts(t: IJobTask): IKeyedPart[] {
		const s = this.screen;
		const waiting = s.job.tasks.filter(x => x.needs.some(n => n.on === t.id && n.state === 'open')).map(x => x.id);
		const time = this.time(t);
		const origin = taskOrigin(t);
		// (its text is the result of the step it comes from)
		const given = (name: string) => {
			const from = t.artifacts.find(a => a.name === name)?.from;
			return !from ? 'not yet' : planSteps(t).length > 1 ? `done, the result of ${from}` : 'done';
		};
		const { detail, open } = this.taskWords(t);
		return [
			// (its row says it in a few words)
			...textFact(s, 'now', 'Now', open ? undefined : detail),
			...textFact(s, 'why', 'Why', t.why),
			...textFact(s, 'from', 'Origin', origin && origin.charAt(0).toUpperCase() + origin.slice(1)),
			...fact('done', 'Done when', listPart(s, 'lines', t.doneWhen)),
			...textFact(s, 'join', 'At the end', t.join && `The parts are put together: ${t.join}`),
			// (what it really changed, as soon as that is known)
			...fact('files', 'Files', t.files.length ? filesPart(s, `p:${t.id}:files`, t.files) : listPart(s, 'lines', t.changes.map(c => c === 'unknown' ? 'Not known yet' : c))),
			...(['retry', 'failed'].includes(taskNow(s.job, t).group) && t.steps.some(x => x.attempts.length) ? fact('failed', 'Did not pass', listPart(s, 'lines', notPassed(s.job, t))) : []),
			...fact('needs', 'Needs', listPart(s, 'lines', t.needs.map(n => `${needWords(n)} (${needStateWords(n)})`))),
			...fact('gives', 'Gives', listPart(s, 'lines', t.gives.map(g => `${g}: ${given(g)}`))),
			...textFact(s, 'priority', 'Priority', waiting.length ? `${waiting.length === 1 ? '1 task waits' : `${waiting.length} tasks wait`} for this one: ${waiting.join(', ')}` : undefined),
			...fact('time', 'Time', time ? [{ key: 'time', ...time }] : []),
			...textFact(s, 'use', 'Model use', t.use.calls ? tokenWords(t.use) : undefined)
		];
	}

	private time(t: IJobTask): { readonly sig: string; create(): HTMLElement } | undefined {
		const { ms, since } = this.seen.time(t.id, this.screen.live);
		return since !== undefined ? { sig: `since ${since}`, create: () => this.clock(since) } : ms ? { sig: String(ms), create: () => $('span', undefined, formatRunDuration(ms)) } : undefined;
	}

	/** The calls of a task that belong to none of its steps. */
	private ownCalls(t: IJobTask): readonly IPlacedCall[] {
		const outside = this.seen.ownCalls(t.id);
		return this.host.only?.safe(outside) ?? outside;
	}

	/** Those of them that go on now. */
	private ownCallsNow(t: IJobTask) {
		const own = this.ownCalls(t);
		const last = works(t) && !currentAttempt(currentStep(t)) ? own.at(-1) : undefined;
		return last && own.filter(c => c.planning === last.planning).map(c => c.call);
	}

	private noSteps(t: IJobTask): IKeyedPart {
		return textPart('no plan', 'job-none', this.screen.live && t.state === 'analyzing' ? 'The steps are being planned' : 'No steps yet');
	}

	/** (the result of a single step is its report, which stands there already) */
	private result(t: IJobTask): IKeyedPart[] {
		const s = this.screen;
		const { result } = t;
		return result?.trim() && !(planSteps(t).length === 1 && planSteps(t)[0].attempts.at(-1)?.report?.text.trim() === result.trim()) ? [fold(s, {
			key: `o:${t.id}`, cls: 'job-result', sig: '',
			row: () => [rowWords(['Result'], [copyButton(s, `result ${t.id}`, 'Copy the whole result', () => t.result)])],
			body: () => [textPart('text', 'job-text.job-result-text', result)]
		})] : [];
	}

	/** What was done for a task: its steps, what was tried before and its parts. */
	private work(t: IJobTask): IKeyedPart[] {
		const s = this.screen;
		const { job } = s;
		const plan = currentPlan(t);
		// (the newest first, as the attempts of a step)
		const earlier = t.plans.filter(p => p !== plan).reverse();
		const differs = plan ? planWords(t, plan).differs : '';
		const parts = childrenOf(job, t.id);
		const partRows = parts.map(p => this.taskRow(p));
		// (a task that was split works itself when its parts are done: it puts them together)
		const partsFirst = !!plan && parts.length > 0 && Date.parse(parts[0].at) <= Date.parse(plan.at);
		const own = this.ownCalls(t);
		const callsOf = (planning: boolean) => own.filter(c => c.planning === planning).map(c => c.call);
		const calls = (planning: boolean, title: string) => {
			const of = callsOf(planning);
			return of.length ? [fold(s, {
				key: ownCallsKey(t.id, planning), cls: 'job-own-calls', sig: String(of.length), row: () => [rowWords([`${title} (${of.length})`])], body: () => of.map(a => callRow(s, a))
			})] : [];
		};
		const last = works(t) && !currentAttempt(currentStep(t)) ? own.at(-1) : undefined;
		return [
			...calls(true, 'Looked at before planning'),
			...(last?.planning ? callsNow(s, callsOf(true)) : []),
			...(partsFirst ? partRows : []),
			...(plan ? [group(`plan ${plan.v}`, 'job-plan', [
				...(earlier.length ? [{ key: 'head', sig: sigOf(plan.v, differs), create: () => $('div.job-plan-head', undefined, idWords(`Plan ${plan.v}`), ...linked(s, differs && `: ${differs}`)) }] : []),
				...planSteps(t, plan).flatMap((x, i) => oneStep(job) ? workSteps(s, t, x) : [stepRow(s, t, x, `Step ${i + 1}`)])
			], { 'data-v': String(plan.v), 'data-row': planKey(t.id, plan.v) })] : parts.length ? [] : [this.noSteps(t)]),
			...calls(false, 'After the last step'),
			...(last && !last.planning ? callsNow(s, callsOf(false)) : []),
			...(earlier.length ? [fold(s, {
				key: plansKey(t.id), cls: 'job-plans', sig: String(earlier.length), row: () => [rowWords([`Earlier plans (${earlier.length})`])],
				body: () => earlier.map(p => this.earlierPlan(t, p))
			})] : []),
			...(partsFirst ? [] : partRows)
		];
	}

	private earlierPlan(t: IJobTask, p: IJobPlan): IKeyedPart {
		const s = this.screen;
		const next = t.plans.find(x => x.v > p.v);
		// (why it was given up is told by the plan that came after it)
		const { why, basis } = next ? planWords(t, next) : { why: '', basis: '' };
		const steps = planSteps(t, p);
		return fold(s, {
			key: planKey(t.id, p.v), cls: 'job-plan', attrs: { 'data-v': String(p.v) }, sig: sigOf(steps.length, why),
			row: () => [rowWords([idWords(`Plan ${p.v}`)], [plural(steps.length, 'step'), formatClockTime(Date.parse(p.at))], why ? linked(s, `Given up: ${why}`) : [])],
			body: () => [
				...textFact(s, 'differs', 'Different', planWords(t, p).differs),
				...textFact(s, 'basis', 'Rests on', basis),
				...steps.map((x, i) => {
					// a finished step that a later plan kept is shown there, with everything in it
					const later = t.plans.some(q => q.v > p.v && q.steps.includes(x.id));
					return later ? {
						key: x.id, sig: x.title,
						create: () => $('div.job-task-link', undefined, rowWords([idWords(`Step ${i + 1}`), ` ${x.title}`], [accLink('kept in the next plan', () => this.reveal(x.id))]))
					} : stepRow(s, t, x, `Step ${i + 1}`);
				})
			]
		});
	}

	// ----- the list -----

	private pool(leaves: readonly IJobTask[]): IKeyedPart {
		const { filter } = this.state;
		return group('list', 'job-pool', [
			{ key: 'columns', sig: '', create: () => $('div.job-pool-columns', { 'aria-hidden': 'true' }, $('div.job-words', undefined, ...['Task', 'Waiting', 'Steps', 'Time', 'Tokens', 'Results'].map(c => $('span', undefined, c)))) },
			...this.nothingInFilter(leaves),
			...POOL.filter(state => !filter || filter === state).flatMap(state => {
				const tasks = leaves.filter(t => taskNow(this.screen.job, t).group === state);
				return tasks.length ? [group(state, 'job-pool-group', [
					textPart('head', 'job-pool-head', `${this.stateLabel(state)} (${tasks.length})`),
					...tasks.map(t => this.poolRow(t))
				], { 'data-state': state })] : [];
			})
		]);
	}

	private poolRow(t: IJobTask): IKeyedPart {
		const { job, live } = this.screen;
		const visual = taskVisual(job, t, live);
		const steps = planSteps(t);
		const needs = isEnded(t) ? [] : openNeeds(t).map(n => n.on);
		const waiting = job.tasks.filter(x => x.needs.some(n => n.on === t.id && n.state === 'open')).length;
		const { label, group, second, why } = this.taskWords(t);
		const time = this.time(t);
		const waits = group === 'retry' ? second ?? label : group === 'failed' || group === 'not_done' ? label : t.state === 'blocked' || t.state === 'queued' ? label : needs.length ? `waits for ${needs.join(', ')}` : waiting ? waiting === 1 ? '1 task waits for it' : `${waiting} tasks wait for it` : '';
		const done = steps.length ? `${steps.filter(x => FINISHED_STEPS.includes(x.state)).length} of ${steps.length}` : '';
		const tokens = t.use.calls ? formatTokens(t.use.input + t.use.output) : '';
		const results = t.artifacts.length ? String(t.artifacts.length) : '';
		const inside = this.openIn(t).filter((x): x is Toned => typeof x !== 'string');
		// (the words around a number are only needed where no column says them)
		const cell = (name: string, value: string | HTMLElement, unit = '') => $(`span.job-cell`, { 'data-cell': name }, value, ...(unit && value ? [$('span.job-unit', undefined, unit)] : []));
		return fold(this.screen, {
			key: taskKey(t.id), cls: 'job-task', attrs: { 'data-task': t.id, 'data-state': t.state }, sig: sigOf(t.title, visual, waits, inside, done, time?.sig, tokens, results),
			row: () => [jobIcon(visual), $('div.job-words', undefined,
				$('span.job-title', undefined, idWords(t.id), ` ${t.title}`),
				cell('waits', inside.length ? $('span', undefined, ...inside.flatMap(([words, tone], i) => [...(i ? [', '] : []), $(`span.job-toned.${toneClass(tone)}`, undefined, words)])) : waits), cell('steps', done, steps.length === 1 ? ' step done' : ' steps done'), cell('time', time?.create() ?? ''), cell('tokens', tokens, ' tokens'), cell('results', results, results === '1' ? ' result' : ' results'))],
			body: () => [...(why ? [linkedPart(this.screen, 'why', 'job-small', why)] : []), ...this.taskBody(t)]
		});
	}

	// ----- the graph -----

	private graphArea(): IKeyedPart {
		const { job, live } = this.screen;
		const { selected } = this.state;
		const picked = selected !== undefined ? taskOf(job, selected) : undefined;
		const check = endBoxOf(job, selected);
		return group('graph', 'job-graph-area', [
			{
				key: 'graph', sig: '',
				create: () => {
					const el = $('div.job-graph-host');
					this.graph.value = new JobGraphView(el, {
						compact: this.host.place !== 'tab',
						onSelect: id => {
							if (stagesInGraph(this.screen.job).some(s => s.id === id)) {
								this.goTo({ open: [stageKey(id!)], at: stageKey(id!) });
								return;
							}
							this.state.selected = id;
							this.paint();
						}
					});
					return el;
				},
				update: () => this.graph.value?.draw(job, { selected: picked?.id ?? (check !== undefined ? selected : undefined), filter: oneStep(job) ? undefined : this.state.filter, running: live })
			},
			...(picked ? [group(`d ${picked.id}`, 'job-detail', [this.detailHead(picked), ...this.taskBody(picked)], { 'data-row': detailKey(picked.id) })] : []),
			...(selected !== undefined && check !== undefined ? [this.checkDetail(selected, check)] : [])
		]);
	}

	/** UI-242: which tests ran again; what a final check found: each requirement that is not met, what was asked for and what is there. */
	private checkDetail(name: string, box: IEndBox): IKeyedPart {
		const { job, live } = this.screen;
		const { state, label, detail, unmet = [], tests = [] } = endBoxNow(job, box, live);
		const { fixProblems } = this.host;
		const visual = endBoxVisual(box, state);
		return group(`d ${name}`, 'job-detail', [
			{ key: 'head', sig: sigOf(visual, label), create: () => $('div.job-detail-head', undefined, jobIcon(visual), rowWords([idWords(name)], [label])) },
			linkedPart(this.screen, 'detail', 'job-small', detail),
			// (UI-255: the phone has only the boxes of the graph, and what belongs to no stage is in none of them)
			...(this.screen.short && !live && box.kind === 'look' && pointsOfJob(job) ? this.checksKind(taskOf(job, taskOfId(oneStep(job)!.id))!) : []),
			...tests.flatMap(t => fact(`tests ${t.task}`, `${t.task} ${taskOf(job, t.task)?.title ?? ''}`, listPart(this.screen, 'lines', t.lines))),
			...unmet.map(r => group(`r ${r.id}`, 'job-asked-one', [
				this.requirementHead(r), ...this.wholeRequirement(r),
				...fact('done', 'Asked for', listPart(this.screen, 'lines', r.doneWhen)),
				...fact('found', 'Found', r.missing || r.why ? longText(this.screen, `u:${r.id}`, this.screen.whole(r.missing || r.why!)) : [])
			], { 'data-req': r.id })),
			...(fixProblems && unmet.length && !live && box.kind === 'check' ? [{
				key: 'fix', sig: '', create: () => {
					const b = accButton('Fix these problems', 'primary', { small: true });
					b.onclick = () => fixProblems.call(this.host, unmet.map(r => r.id));
					return b;
				}
			}] : [])
		], { 'data-row': detailKey(name) });
	}

	private detailHead(t: IJobTask): IKeyedPart {
		const visual = taskVisual(this.screen.job, t, this.screen.live);
		const { why, second } = this.taskWords(t);
		const stands = this.taskStands(t);
		return { key: 'head', sig: sigOf(t.title, visual, stands, second ?? why), create: () => $('div.job-detail-head', undefined, jobIcon(visual), rowWords([idWords(t.id), ` ${t.title}`], [stands], linked(this.screen, second ?? why ?? ''))) };
	}

	// ----- all steps, model use, history -----

	/** Every call of the job in one list, also those outside of the steps: "step 12" in a text is number 12 here. */
	private allSteps(): IKeyedPart[] {
		const s = this.screen;
		const { count } = this.seen.calls;
		// (a step of one AI is several of them)
		const all = oneStep(s.job) ? 'All actions' : 'All steps';
		return count ? [fold(s, {
			key: ALL_CALLS, cls: 'job-all-calls', sig: String(count),
			row: () => [rowWords([`${all} (${count})`], [copyButton(s, ALL_CALLS, `Copy ${all.toLowerCase()} with their results`, () => this.callsText())])],
			body: () => this.seen.calls.all().map(c => callRow(s, c.call, { key: `all:${c.call.no}`, place: c.on, words: callPlaceWords(s.job, c) }))
		})] : [];
	}

	/** All calls with their arguments and results as the run log has them. */
	private async callsText(): Promise<string> {
		const s = this.screen;
		const out: string[] = [];
		for (const placed of this.seen.calls.all()) {
			const { call } = placed;
			const state = [callStateWords(s, call) || 'done', formatRunDuration(call.ms)].filter(x => x).join(', ');
			out.push([`${call.no}. ${actionWords(call)} (${[callPlaceWords(s.job, placed), state].filter(x => x).join(', ')})${call.why ? `: ${call.why}` : ''}`, await s.host.callText(call.no) ?? CALL_NOT_SAVED].join('\n'));
		}
		return out.join('\n\n');
	}

	private async wholeText(): Promise<string> {
		const calls = this.seen.calls.count ? await this.callsText() : '';
		const run = this.host.runText?.();
		return [jobPlainText(this.screen.job, stageLines(this.source?.events ?? [], this.screen.live)), ...(run ? ['', 'The run', run] : []), ...(calls ? ['', 'All steps', calls] : [])].join('\n');
	}

	/** The newest ones of a long list, and a button for the ones before. */
	private newest(key: string, rows: readonly (() => IKeyedPart)[]): IKeyedPart[] {
		const from = this.screen.isOpen(`${key}:all`) ? 0 : Math.max(0, rows.length - NEWEST_LINES);
		return [
			...(from ? [{ key: 'earlier', sig: String(from), create: () => accLink(`Show the ${from} earlier ones`, () => this.screen.setOpen(`${key}:all`, true)) }] : []),
			...rows.slice(from).map(row => row())
		];
	}

	private use(): IKeyedPart[] {
		const { job } = this.screen;
		const all = totalUse(job);
		if (!all.calls) {
			return [];
		}
		const rows = JOB_ROLES.filter(r => job.use[r].calls).map((r): readonly [string, string, ITokenUse] => [ROLE_LABELS[r], this.seen.modelsOf(r).join(', ') || (job.model ?? ''), job.use[r]]);
		const lines = [...rows, ...(rows.length > 1 ? [['Together', '', all] as const] : [])];
		return [fold(this.screen, {
			key: 'use', cls: 'job-use', sig: sigOf(all), row: () => [rowWords(['Model use'], [tokenWords(all)])],
			body: () => [{
				key: 'table', sig: sigOf(lines),
				create: () => $('table.job-use-table', undefined,
					$('thead', undefined, $('tr', undefined, ...['Role', 'Model', 'Calls', 'Tokens in', 'Tokens out', 'Time'].map(h => $('th', { scope: 'col' }, h)))),
					$('tbody', undefined, ...lines.map(([role, model, u]) => $('tr', undefined, $('th', { scope: 'row' }, role), $('td', undefined, model),
						...[String(u.calls), `${formatTokens(u.input)}${cachedWords(u)}`, formatTokens(u.output), formatRunDuration(u.ms)].map(v => $('td.job-number', undefined, v))))))
			}]
		})];
	}

	private history(): IKeyedPart[] {
		const { lines } = this.seen;
		return lines ? [fold(this.screen, {
			key: 'history', cls: 'job-history', sig: String(lines), row: () => [rowWords(['History'], [`${lines} ${lines === 1 ? 'entry' : 'entries'}`])], body: () => this.historyLines()
		})] : [];
	}

	private historyLines(): IKeyedPart[] {
		const { job } = this.screen;
		return this.newest('history', this.source!.events.flatMap((ev, i) => {
			const line = historyLine(job, ev);
			return line?.whole ? [() => this.longHistoryLine(ev, line, line.whole!, i)] : line ? [(): IKeyedPart => ({ key: String(i), sig: sigOf(line), row: true, create: () => this.historyLine(ev, line) })] : [];
		}));
	}

	/** UI-254: opened, all of it stands there. */
	private longHistoryLine(ev: JobEvent, line: IHistoryLine, text: string, i: number): IKeyedPart {
		const s = this.screen;
		const key = `h:${i}`;
		const place = placeOf(ev);
		return wholeLine(s, key, sigOf(line), () => [s.isOpen(key) ? s.whole(text) : line.text], () => s.whole(text), () => this.historyMarks(ev, line), place ? [accLink('Show the place', () => this.reveal(place))] : []);
	}

	private historyMarks(ev: JobEvent, line: IHistoryLine): HTMLElement[] {
		return [$('span.job-history-time', { title: formatAbsoluteRunTime(ev.at) }, formatClockTime(Date.parse(ev.at))), jobIcon(HISTORY_VISUALS[line.kind])];
	}

	private historyLine(ev: JobEvent, line: IHistoryLine): HTMLElement {
		const place = placeOf(ev);
		const words = [...this.historyMarks(ev, line), $('span.job-history-text', undefined, line.text)];
		if (!place) {
			return $('div.job-history-line', { 'data-kind': line.kind }, ...words);
		}
		const el = $<HTMLButtonElement>('button.job-history-line', { type: 'button', 'data-kind': line.kind }, ...words);
		el.onclick = () => this.reveal(place);
		return el;
	}

	// ----- going to a place -----

	private goTo({ open, at }: IWay): boolean {
		open.forEach(key => this.turn(key, true));
		this.paint(new DrawBudget());
		if (at === undefined) {
			this.root.scrollIntoView({ block: 'nearest' });
			return true;
		}
		const el = findRow(this.root, at);
		if (!el) {
			return false;
		}
		// (its row, not its middle: an open one can be higher than the window)
		(isHTMLElement(el.firstElementChild) ? el.firstElementChild : el).scrollIntoView({ block: 'center' });
		const store = this.target.value = new DisposableStore();
		el.classList.add('job-target');
		store.add(toDisposable(() => el.classList.remove('job-target')));
		store.add(disposableTimeout(() => this.target.clear(), TARGET_MS));
		return true;
	}

	private wayToRequirement(id: string): IWay {
		const { job } = this.source!;
		const r = oneStep(job) && job.requirements.find(x => x.id === id);
		if (r) {
			return { open: [kindKey('requirements'), ...stagesOf(job).filter(s => s.requirements.includes(r)).map(s => stageKey(s.id))], at: requirementKey(id) };
		}
		if (job.requirements.length < 2 || leafTasks(job).length < 2) {
			return { open: ['asked'], at: 'asked' };
		}
		chosen = 'tree';
		this.state.filter = undefined;
		return { open: [...this.toTasks(), requirementKey(id)], at: requirementKey(id) };
	}

	/** The row all tasks are in when the run is over. */
	private toTasks(): string[] {
		return this.source!.running && !this.source!.job.end ? [] : [kindKey('tasks')];
	}

	/** The way to what is inside of a task. */
	private wayInto(t: IJobTask): IWay {
		return leafTasks(this.source!.job).length < 2 ? { open: [kindKey('steps')] } : this.wayToTask(t);
	}

	/** Makes the task seen in the way the tasks are shown now; the tree has all of them. */
	private wayToTask(t: IJobTask): IWay {
		const { job } = this.source!;
		if (leafTasks(job).length < 2) {
			return { open: [] };
		}
		const leaf = !childrenOf(job, t.id).length;
		if (!leaf || taskNow(this.screen.job, t).group !== this.state.filter) {
			this.state.filter = undefined;
		}
		if (chosen === 'graph' && (leaf || t.join)) {
			this.state.selected = t.id;
			return { open: this.toTasks(), at: detailKey(t.id) };
		}
		if (chosen === 'list' && leaf) {
			return { open: [...this.toTasks(), taskKey(t.id)], at: taskKey(t.id) };
		}
		chosen = 'tree';
		const line = [t];
		for (let up = taskOf(job, t.parent ?? ''); up; up = taskOf(job, up.parent ?? '')) {
			line.unshift(up);
		}
		const wanted = job.requirements.find(r => line[0].serves.includes(r.id));
		return { open: [...this.toTasks(), ...(wanted ? [requirementKey(wanted.id)] : []), ...line.map(x => taskKey(x.id))], at: taskKey(t.id) };
	}

	private wayToPlan(t: IJobTask, plan: IJobPlan): IWay {
		const key = planKey(t.id, plan.v);
		return inside(this.wayInto(t), plan === currentPlan(t) ? [] : [plansKey(t.id), key], key);
	}

	/** `more`: the rows inside of the step. */
	private wayToStep(t: IJobTask, step: IJobStep, more: readonly string[]): IWay {
		if (oneStep(this.source!.job)?.id === step.id) {
			return inside({ open: [kindKey('checks')] }, [stepKey(step.id), ...more]);
		}
		const plan = t.plans.filter(p => p.steps.includes(step.id)).at(-1);
		return inside(plan ? this.wayToPlan(t, plan) : this.wayInto(t), [stepKey(step.id), ...more]);
	}
}

/** The way to a place inside of another one. */
function inside(way: IWay, open: readonly string[], at = open[open.length - 1]): IWay {
	return { open: [...way.open, ...open], at };
}

const drawingOf = (s: IJobViewSource) => `${objectSig(s.job)} ${s.version} ${s.running} ${chosen}${s.running ? ` ${repliesOf(s.job).version}` : ''}`;

/** Of the colours of states, those the user should see, the worst first. */
const TONES_TO_SEE: readonly JobTone[] = ['bad', 'user', 'warn'];
const tonedWords = (words: string, tone: JobTone): string | Toned => TONES_TO_SEE.includes(tone) ? [words, tone] : words;

function named<T extends HTMLElement>(cls: string, el: T): T {
	el.classList.add(cls);
	return el;
}

/** "0:08", "12:40", "1:02:03" */
function clockWords(ms: number): string {
	const s = Math.max(0, Math.floor(ms / 1000));
	const two = (n: number) => String(n).padStart(2, '0');
	return s < 3600 ? `${Math.floor(s / 60)}:${two(s % 60)}` : `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
}

/** The task, step or requirement an event is about. */
function placeOf(ev: JobEvent): string | undefined {
	switch (ev.e) {
		case 'req': case 'req_state': case 'task': case 'step': case 'step_state': return ev.id;
		case 'task_state': case 'split': case 'need': case 'blocker': case 'unblocked': case 'start_now': case 'plan': case 'artifact': case 'result': case 'question': return ev.task;
		case 'case': case 'case_before': case 'case_out': return stepOfId(ev.id);
		case 'attempt': case 'report': case 'changed': case 'checking': case 'look_try': case 'trying': case 'got': case 'judge': case 'known': return ev.on;
		case 'use': case 'asks': return ev.on ?? ev.task;
		default: return undefined;
	}
}

/** The row with this name, as it is on the screen now. */
function findRow(in_: Element, key: string): HTMLElement | undefined {
	for (const el of in_.children) {
		const found = isHTMLElement(el) && el.dataset.row === key ? el : findRow(el, key);
		if (found) {
			return found;
		}
	}
	return undefined;
}
