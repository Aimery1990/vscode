/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, isHTMLElement } from '../../../../../base/browser/dom.js';
import { hash } from '../../../../../base/common/hash.js';
import { ACC_HIDDEN_CLASS } from '../../../customModules/browser/componentCardStyles.js';
import { IWebJob } from '../../common/orchestration/jobWebSteps.js';
import { endBoxOf } from '../../common/orchestration/finalCheck.js';
import { oneAfterTheOther } from '../../common/orchestration/jobGraph.js';
import { boxesAcross, layoutJobGraph, linkLook, slowestLinks } from '../../common/orchestration/jobGraphLayout.js';
import { currentStep, IJob, IJobAttempt, IJobTask, JobEvent, planSteps, taskOf } from '../../common/orchestration/jobModel.js';
import { oneStep, stagesInGraph } from '../../common/orchestration/jobStages.js';
import { isOneAi } from '../../common/orchestration/oneAiStages.js';
import { repliesOf, shareReplies } from '../../common/orchestration/repliesNow.js';
import { lazyRecordTexts, PROTECTED_NOT_RECORDED } from '../../common/protectedRecord.js';
import { IWebGraph, IWebGraphPicture, IWebGraphRequest, WebPart } from '../../common/webGraph.js';
import { boxWords, lineHeight, WIDE } from './jobGraphView.js';
import { stepKey } from './jobStepView.js';
import { callOfRow, JobView, kindKey } from './jobView.js';

/*
 * UI-236 (ANYAG-1184): the graph of the tasks and the inside of a task for the phone. Both are what this computer shows:
 * the places come from jobGraphLayout.ts, the inside of a task is drawn by JobView, never seen here, and goes to the page
 * as a small tree of words and class names (no HTML).
 *
 * The mask goes over each text of the job, whole, when the drawing reads it (a drawing shortens and cuts texts, and a cut
 * path or key is not recognized any more), and once more over what was drawn.
 */

type Safe = (text: string) => string;

/** The room a graph from left to right has for its rows. */
const HIGH = 420;
const PHONE = 360;

export async function webGraphOfJob(w: IWebJob, request: IWebGraphRequest, mask: Safe): Promise<IWebGraph> {
	const running = w.running && !w.job.end;
	const replies = repliesOf(w.job);
	const asked = JSON.stringify([w.job.id, request.task, request.open, request.width]);
	// (each of these grows with every change, so nothing has to be drawn to know that nothing changed)
	const v = `${w.events.length}.${replies.version}.${w.protectedCalls.size}.${w.noReason?.size ?? 0}.${Number(running)}.${hash(asked)}`;
	const base = { at: Date.now(), v, running };
	if (request.known === v) {
		return { ...base, same: true };
	}
	if (request.task === undefined) {
		const run = safeRun(w, mask);
		return {
			...base, head: partsOf(run, w.running, { turned: [] }),
			...(w.job.tasks.length || isOneAi(w.job) ? { graph: pictureOf(run, request.width ?? PHONE, running, w.job) } : { none: running ? 'The graph appears here as soon as the work is planned.' : 'This run ended before its work was planned.' })
		};
	}
	const t = taskOf(w.job, request.task);
	const stage = stagesInGraph(w.job).find(s => s.id === request.task);
	if (!t && !stage && endBoxOf(w.job, request.task) === undefined) {
		return { ...base, none: 'This task is not there any more.' };
	}
	const open = request.open ?? (t ? openAtFirst(w.job, t) : []);
	const calls = new Map<number, string | undefined>();
	for (const key of open) {
		const no = callOfRow(key);
		if (no >= 0 && !w.protectedCalls.has(no)) {
			calls.set(no, await w.callText(no));
		}
	}
	const run = safeRun(w, mask);
	return { ...base, task: { id: request.task, open, parts: partsOf(run, w.running, { task: request.task, turned: open }, no => { const text = calls.get(no); return text && run.safe(text); }) } };
}

/** The step a task is at (when it is over: the last one) is what the user comes for. */
function openAtFirst(job: IJob, t: IJobTask): readonly string[] {
	const step = currentStep(t) ?? planSteps(t).at(-1);
	const isOneAi = !!step && oneStep(job)?.id === step.id;
	// (of one AI the steps of its work are rows of their own: this one is about the check)
	return !step ? [] : !isOneAi ? [stepKey(step.id)] : !job.end && step.attempts.at(-1)?.checking ? [kindKey('checks'), stepKey(step.id)] : [];
}

// ----- nothing protected leaves -----

/** What is read of a run for one answer: only what is drawn costs something (a long run has 20 000 texts). */
interface ISafeRun {
	readonly job: IJob;
	/** Nothing of a protected call is in them; their texts are not masked. */
	readonly events: readonly JobEvent[];
	readonly safe: Safe;
}

function safeRun({ job, events, protectedCalls, noReason }: IWebJob, mask: Safe): ISafeRun {
	// (a text that came out of the mask whole is not masked again when it was drawn whole)
	const known = new Map<string, string>();
	const safe = (t: string) => {
		let r = known.get(t);
		if (r === undefined) {
			known.set(t, r = mask(t));
			known.set(r, r);
		}
		return r;
	};
	const why = (no: number, text: string | undefined) => noReason?.has(no) ? undefined : text;
	// (that it said something stays known: a step begins there, and its number must be the same everywhere)
	const hidden = (said: string | undefined) => said === undefined ? undefined : '';
	const attempt = (a: IJobAttempt): IJobAttempt => a.actions.some(c => protectedCalls.has(c.no))
		? { ...a, actions: a.actions.map(c => protectedCalls.has(c.no) ? { ...c, on: PROTECTED_NOT_RECORDED, changed: undefined, said: hidden(c.said), why: why(c.no, c.why) } : c) } : a;
	const copy = lazyRecordTexts<IJob>(protectedCalls.size ? { ...job, tasks: job.tasks.map(t => ({ ...t, steps: t.steps.map(s => ({ ...s, attempts: s.attempts.map(attempt) })) })) } : { ...job }, safe);
	shareReplies(copy, job);
	return { job: copy, safe, events: protectedCalls.size ? events.map(e => e.e === 'action' && protectedCalls.has(e.no) ? { ...e, target: PROTECTED_NOT_RECORDED, changed: undefined, said: hidden(e.said), why: why(e.no, e.why) } : e) : events };
}

// ----- the graph -----

/** `whole`: the job with all of its paths: two that were masked look the same. Only the ids of tasks are taken from it. */
function pictureOf({ job, safe }: ISafeRun, width: number, running: boolean, whole: IJob): IWebGraphPicture {
	const direction = width >= WIDE ? 'right' : 'down';
	const layout = layoutJobGraph(job, { direction, across: boxesAcross(direction, (direction === 'right' ? HIGH : width) / 0.9) }, oneAfterTheOther(whole));
	const slowest = slowestLinks(job, layout);
	return {
		direction, width: layout.width, height: layout.height,
		boxes: layout.boxes.map(b => {
			const { state, title, visual, words, second, more, lines } = boxWords(job, b, running);
			return {
				id: b.id, x: b.x, y: b.y, w: b.width, h: b.height, title: safe(title), icon: visual.icon.id, tone: visual.tone, ...(visual.spin ? { spin: true } : {}), ...(b.isFrame ? { frame: true } : b.end ? { check: true } : b.isLow ? { low: true } : {}), ...(b.end && state === 'waiting' ? { toCome: true } : {}),
				lines: lines.map(safe), label: safe([title ? `${b.id} ${title}` : b.id, words, second, more].filter(x => x).join('. '))
			};
		}),
		lines: layout.edges.map(e => ({ d: e.path, ...linkLook(job, e), slow: slowest.has(e) })).sort((a, b) => lineHeight(a) - lineHeight(b))
			.map(({ d, kind, state, slow }) => ({ d, kind, state, ...(slow ? { slow } : {}) })),
		conditions: layout.conditions.map(c => ({ x: c.x, y: c.y, w: c.width, h: c.height, text: safe(`if ${c.text}`) }))
	};
}

// ----- what JobView draws, as parts -----

function partsOf({ job, events, safe }: ISafeRun, running: boolean, only: { readonly task?: string; readonly turned: readonly string[] }, callText: (no: number) => string | undefined = () => undefined): WebPart[] {
	const host = $('div');
	const view = new JobView(host, { place: 'web', only: { ...only, safe: of => lazyRecordTexts(of, safe) }, callText, copy: () => { } });
	try {
		view.draw({ job, events, version: events.length, running });
		// (JobView draws a root with one element for the job, and in it its parts)
		return [...host.firstElementChild?.firstElementChild?.children ?? []].flatMap(el => isHTMLElement(el) ? partOf(el, safe) : []);
	} finally {
		view.dispose();
	}
}

const TAGS = ['span', 'ul', 'li', 'pre', 'button', 'details', 'summary'] as const;

/** Only what is listed here goes to the page; a button that does something on this computer only is left out. */
function partOf(el: HTMLElement, safe: Safe): WebPart[] {
	if (el.classList.contains(ACC_HIDDEN_CLASS) || el.classList.contains('acc-shortened-hint')) {
		// (the hint speaks of the copy button of this computer)
		return [];
	}
	const { since, turns, task, row, copies } = el.dataset;
	const tag = el.localName;
	if (tag === 'button' && copies !== undefined) {
		return [{ t: 'button', c: 'job-copy', copies: safe(copies), say: el.title }];
	}
	if (tag === 'button' && turns === undefined && !el.classList.contains('job-now-line')) {
		// (a link to another place of the view is a word here; an icon to copy is nothing)
		return el.classList.contains('acc-link') && el.textContent ? [{ t: 'span', n: [safe(el.textContent)] }] : [];
	}
	const n = [...el.childNodes].flatMap((c): WebPart[] => isHTMLElement(c) ? partOf(c, safe) : c.textContent ? [safe(c.textContent)] : []);
	const c = [...el.classList].filter(x => /^(job|codicon|acc-pill)/.test(x)).join(' ');
	const t = TAGS.find(x => x === tag);
	return [{
		...(t ? { t } : tag === 'div' ? {} : { t: 'span' }), ...(c ? { c } : {}),
		...(tag === 'details' && row !== undefined ? { k: row, ...((el as HTMLDetailsElement).open ? { o: true } : {}) } : turns !== undefined ? { k: turns } : {}),
		...(tag === 'button' && task !== undefined ? { task } : {}),
		...(since !== undefined ? { since: Number(since) } : {}),
		...(el.classList.contains('job-seg') ? { grow: Number(el.style.flexGrow) || 1 } : {}),
		...(n.length ? { n } : {})
	}];
}
