/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { pythonScriptNeedsHostRpc } from '../../workflowsManager/common/pythonScriptLimit.js';
import { AI_AGENT_CONFIG_KEYS, AI_AGENT_TOOLS_VERSION, aiAgentAllowedFolders, cardAiAgentConfig, effectiveAiAgentConfig, explainAiAgentError, IAiAgentConfig, IAiAgentRunRecord, IResolvedAiAgentConfig, modelProblemSentence, parseAiAgentTicketValue, pickAiAgentConfig } from './aiAgentConfig.js';
import { aiAgentRunStatus } from './aiAgentOutput.js';
import type { AnswerLanguage } from './answerLanguage.js';
import type { IMadeProblem, IOtherProblem, IOtherProblemsRecord, IProblemFinder } from './otherProblems.js';

/*
 * CI-321: "Fix new issues automatically": the issues an AI Agent card brought with its work (their tickets: otherProblems.ts;
 * AI-139: one that was there before only gets its ticket, and a person decides) are repaired
 * one after another when its run is over. The ticket whose card found the first ones keeps the list, so what waits is known
 * also after AnyAgent was closed. Only the rules are here; workflowsManager/browser/issueRepairRunner.ts does the work.
 */

export const REPAIRS_FILE = 'issue_repairs.json';

export type IssueRepairState = 'waiting' | 'repairing' | 'done' | 'not_done' | 'stopped' | 'came_back';
const STATES: readonly IssueRepairState[] = ['waiting', 'repairing', 'done', 'not_done', 'stopped', 'came_back'];

const STATE_WORDS: Readonly<Record<IssueRepairState, string>> = {
	waiting: 'Waiting', repairing: 'Repairing', done: 'Done', not_done: 'Not done', stopped: 'Stopped', came_back: 'Came back'
};

/** An issue that got a ticket. `card`: the card whose list this is in. */
export interface IIssueRepair extends IMadeProblem {
	/** Its Ticket Path. */
	readonly path: string;
	readonly state: IssueRepairState;
	/** The run of the card that began the series this belongs to. */
	readonly series: string;
	/** The words of a result that is not simply done, e.g. "Done conditionally". */
	readonly words?: string;
}

/** Why the rest waits although nobody stopped it: every other repair would end the same way. */
export interface IRepairPause {
	readonly sentence: string;
	readonly original?: string;
}

export interface IIssueRepairList {
	/** The ticket the list belongs to (a copy of the ticket has a copy of the file, which is not its own). */
	readonly of: string;
	/** Since when AnyAgent works on it. Not set: it does not, or it was finished. Still set after AnyAgent was closed in between. */
	readonly workingSince?: string;
	readonly pause?: IRepairPause;
	readonly repairs: readonly IIssueRepair[];
}

/** A new issue: its ticket exists. */
export type IFoundIssue = Pick<IIssueRepair, 'ticket' | 'path' | 'title' | 'key' | 'what'>;

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function readRepairList(text: string | undefined, of: string): IIssueRepairList {
	try {
		const read: unknown = JSON.parse(text ?? '');
		if (isRecord(read) && read.of === of && Array.isArray(read.repairs)) {
			const pause = isRecord(read.pause) && typeof read.pause.sentence === 'string' ? { sentence: read.pause.sentence, ...(typeof read.pause.original === 'string' ? { original: read.pause.original } : {}) } : undefined;
			const repairs = read.repairs.filter(isRecord)
				.filter(r => ['card', 'ticket', 'path', 'title', 'key', 'what', 'series'].every(k => typeof r[k] === 'string') && STATES.includes(r.state as IssueRepairState)) as unknown as IIssueRepair[];
			return { of, ...(typeof read.workingSince === 'string' ? { workingSince: read.workingSince } : {}), ...(pause ? { pause } : {}), repairs };
		}
	} catch {
		// none yet, or not readable: a new one
	}
	return { of, repairs: [] };
}

const change = (list: IIssueRepairList, to: (r: IIssueRepair) => IIssueRepair): IIssueRepairList => ({ ...list, repairs: list.repairs.map(to) });

export const nextRepair = (list: IIssueRepairList): IIssueRepair | undefined => list.repairs.find(r => r.state === 'waiting');

export const isUnfinished = (r: IIssueRepair): boolean => r.state === 'waiting' || r.state === 'repairing';

/** New issues go to the end; one that is in the list already is never put there twice. */
export function withFound(list: IIssueRepairList, card: string, series: string, found: readonly IFoundIssue[]): IIssueRepairList {
	const fresh = found.filter((f, i) => !list.repairs.some(r => r.ticket === f.ticket) && found.findIndex(x => x.ticket === f.ticket) === i);
	return { ...list, repairs: [...list.repairs, ...fresh.map(({ ticket, path, title, key, what }): IIssueRepair => ({ card, series, ticket, path, title, key, what, state: 'waiting' }))] };
}

export function withState(list: IIssueRepairList, ticket: string, state: IssueRepairState, words?: string): IIssueRepairList {
	return change(list, r => {
		if (r.ticket !== ticket) {
			return r;
		}
		const { words: _words, ...rest } = r;
		return { ...rest, state, ...(words ? { words } : {}) };
	});
}

/** A repair of the same series was done, and the issue was seen again: a person decides, it is not repaired a second time. */
export function withCameBack(list: IIssueRepairList, tickets: readonly string[]): IIssueRepairList {
	return change(list, r => r.state === 'done' && tickets.includes(r.ticket) ? { ...r, state: 'came_back' } : r);
}

/** A person pressed Stop: the running one and all that wait. */
export function withStop(list: IIssueRepairList): IIssueRepairList {
	const { workingSince: _since, pause: _pause, ...rest } = list;
	return change(rest, r => isUnfinished(r) ? { ...r, state: 'stopped' } : r);
}

/** "Continue": all that was not repaired waits again. */
export function withRest(list: IIssueRepairList): IIssueRepairList {
	const { pause: _pause, ...rest } = list;
	return change(rest, r => r.state === 'repairing' || r.state === 'stopped' ? { ...r, state: 'waiting' } : r);
}

/** The card ran again: what its earlier runs found and is over is not shown any more. Kept as long as its ticket is open (`isOpen`): it gets no second ticket. */
export async function withoutOld(list: IIssueRepairList, series: string, isOpen: (ticket: string) => Promise<boolean>): Promise<IIssueRepairList> {
	const keep = await Promise.all(list.repairs.map(async r => r.series === series || isUnfinished(r) || await isOpen(r.ticket)));
	return { ...list, repairs: list.repairs.filter((_, i) => keep[i]) };
}

/** How a repair ended, for the list. */
export function repairResult(record: Pick<IAiAgentRunRecord, 'stopReason' | 'goalNotReached' | 'error' | 'intent' | 'job'>): { readonly state: IssueRepairState; readonly words?: string } {
	const status = aiAgentRunStatus(record);
	if (status.state !== 'succeeded' || status.partial && !status.conditional) {
		return { state: 'not_done', ...(status.label !== 'Failed' ? { words: status.label } : {}) };
	}
	return { state: 'done', ...(status.partial ? { words: status.label } : {}) };
}

/**
 * The next repair would end the same way: the model cannot be reached, the key or the limit of the provider, a full disk, or
 * the card could not even start. Undefined: the end belongs to this one issue.
 */
export function pauseOf(record: Pick<IAiAgentRunRecord, 'stopReason' | 'goalNotReached' | 'error' | 'steps'>): IRepairPause | undefined {
	const error = record.error?.trim() ?? '';
	if (record.stopReason !== 'error' || record.goalNotReached || /^Not finished: /.test(error)) {
		return undefined;
	}
	if (/\bENOSPC\b|no space left on device|\bdisk (?:is )?full\b/i.test(error)) {
		return { sentence: 'The disk is full. Make room on it.', original: error };
	}
	if (!modelProblemSentence(error) && record.steps) {
		return undefined;
	}
	return explainAiAgentError('error', error);
}

/** What the card shows. */
export interface IRepairsView {
	readonly rows: readonly { readonly ticket: string; readonly path: string; readonly title: string; readonly state: IssueRepairState; readonly words: string }[];
	/** One line; undefined: all is over. */
	readonly now?: string;
	readonly pause?: IRepairPause;
	readonly canStop: boolean;
	/** "Continue" has something to do. */
	readonly canGoOn: boolean;
}

/** `working`: AnyAgent works on the list now, in this window or another. `waitsFor`: whose run is not over. */
export function repairsView(list: IIssueRepairList, card: string, working: boolean, waitsFor?: string): IRepairsView | undefined {
	const mine = list.repairs.filter(r => r.card === card), last = mine.reduce((a, r) => r.series > a ? r.series : a, '');
	const shown = mine.filter(r => r.series === last || isUnfinished(r));
	if (!shown.length) {
		return undefined;
	}
	const left = shown.filter(isUnfinished).length, stopped = shown.filter(r => r.state === 'stopped').length;
	const running = list.repairs.find(r => r.state === 'repairing');
	const isClosed = !!left && !working && !list.pause;
	return {
		rows: shown.map(({ ticket, path, title, state, words }) => {
			const now = state === 'repairing' && !working ? 'waiting' : state;
			return { ticket, path, title, state: now, words: words ?? STATE_WORDS[now] };
		}),
		...(!left ? {} : {
			now: list.pause ? 'Paused' : isClosed ? 'Not repaired: Any Agent was closed' : running ? `Repairing ${running.ticket}` : waitsFor ? `Starts when the run of ${waitsFor} is over` : 'Starts in a moment'
		}),
		...(list.pause ? { pause: list.pause } : {}),
		canStop: working && !!left,
		canGoOn: !working && left + stopped > 0
	};
}

/** The words of an issue ticket's card. */
const GOAL: Readonly<Record<AnswerLanguage, { readonly what: string; readonly how: string; readonly seen: string; readonly repair: (title: string) => string; readonly end: string; readonly by: (card: string, ticket: string) => string; readonly background: string }>> = {
	English: {
		repair: title => `Repair this one issue, and nothing else: ${title}`, what: 'What is wrong', how: 'How to see it', seen: 'What was seen',
		end: 'It is repaired when these steps do not show it any more, and all else works as before.', by: (card, ticket) => `The card "${card}" of ${ticket} found it while it worked on its own task.`,
		background: 'Background only: the task of the card that found the issue first. It is not part of this repair: do not do it again and do not check it. Only its limits hold for this repair too (what may not be changed, not merged, not pushed). When the repair needs a change such a limit forbids, do not make it: say in the answer in plain words which place would have to change, so that the user can decide. Its words, unchanged:'
	},
	// allow-any-unicode-next-line
	Chinese: { repair: title => `只修复这一个问题，其他都不要改：${title}`, what: '问题', how: '怎样看到', seen: '当时看到的', end: '按上面的步骤不再看到它，并且其他一切照旧，就算修好了。', by: (card, ticket) => `它由 ${ticket} 的卡片「${card}」在做自己的任务时发现。`, background: '仅供参考的背景：最先发现问题的那张卡片的任务。它不属于这次修复：不要重做，也不要检查它。只有其中的限制对这次修复同样有效（哪些不能改、不能合并、不能推送）。如果修复需要做这些限制禁止的改动，就不要改：在回答里用平常话说明需要改哪个地方，由用户决定。原文如下：' }
};

/** The background a repair's goal ends with. */
function backgroundOf(goal: string): string {
	const found = Object.values(GOAL).map(w => ({ w, at: goal.indexOf(`\n\n${w.background}\n`) })).filter(x => x.at >= 0).sort((a, b) => a.at - b.at)[0];
	return found ? goal.slice(found.at + found.w.background.length + 3) : '';
}

/** `finder`: the goal of the card that found it, as its run had it. The goal of a repair hands on the background it has itself, so the chain does not grow. */
export function repairGoal(p: Pick<IOtherProblem, 'title' | 'what' | 'howToSee' | 'seen'>, f: IProblemFinder, finder: { readonly goal: string; readonly isRepair: boolean }): string {
	const w = GOAL[f.language ?? 'English'], background = (finder.isRepair ? backgroundOf(finder.goal) : finder.goal).trim();
	const parts = ([[w.what, p.what], [w.how, p.howToSee], [w.seen, p.seen]] as const).filter(([, text]) => text?.trim());
	return [w.repair(p.title.replace(/\s+/g, ' ').trim()), ...parts.map(([name, text]) => `${name}:\n${text.trim()}`), w.end, w.by(f.card, f.ticket), ...(background ? [`${w.background}\n${background}`] : [])].join('\n\n');
}

/** Not taken from the card that found the issue: what it was asked, and the shape of its answer. */
const OWN_KEYS = new Set<string>(['agentGoal', 'agentInstructions', 'agentGoalBy', 'agentAnswerFormat', 'agentAnswerSchema', 'agentFixNewIssues', 'agentTools', 'useWorkspaceMemory', 'targetProvider', 'targetModel', 'targetCredentialId']);

/**
 * The settings of the card that repairs an issue: those of the card that found it (`template` and `ticket`, with what was
 * always allowed), and its rules as the run had them (`instructions`). The goal is not the user's words (`agentGoalBy`).
 */
export function repairCardSettings(template: IAiAgentConfig, ticket: IAiAgentConfig, instructions: string, goal: string): IAiAgentConfig {
	const used = effectiveAiAgentConfig(template, ticket);
	const out: IAiAgentConfig = { agentGoal: goal, agentGoalBy: 'program', agentTools: [...used.agentTools], agentToolsVersion: AI_AGENT_TOOLS_VERSION };
	if (instructions.trim()) {
		out.agentInstructions = instructions;
	}
	for (const k of ['targetProvider', 'targetModel', 'targetCredentialId'] as const) {
		if (used[k]) {
			out[k] = used[k];
		}
	}
	for (const k of AI_AGENT_CONFIG_KEYS) {
		const value = OWN_KEYS.has(k) ? undefined : ticket[k] ?? template[k];
		if (value !== undefined && value !== '') {
			Reflect.set(out, k, value);
		}
	}
	return out;
}

/** The issues of a run's result that are not in the list (found again, or never queued). */
export const issuesOutside = (found: IOtherProblemsRecord | undefined, view: IRepairsView) => (found?.tickets ?? []).filter(t => !view.rows.some(r => r.ticket === t.id));

// ----- which runs a repair must not run beside -----

/** What the programs of a card can change files with. */
const CHANGES_FILES = new Set<string>(['files.create', 'files.change', 'files.delete', 'commands.run', 'components.run']);

/** The folders a card may change files in. */
export function foldersCardChanges(config: Pick<IResolvedAiAgentConfig, 'agentTools' | 'agentFolders' | 'agentReadOnlyFolders' | 'agentUseWorkspaceFolder'>, workspaceFolder: string | undefined): string[] {
	return config.agentTools.some(t => CHANGES_FILES.has(t)) ? aiAgentAllowedFolders(config, workspaceFolder).filter(f => !config.agentReadOnlyFolders.includes(f)) : [];
}

/** Cards that run other tickets or workflows: what those change is not known. */
const RUNS_OTHERS = new Set<unknown>(['run_tickets', 'create_tickets', 'sub_workflow']);

/**
 * The folders the AI Agent cards of a ticket or a workflow may change files in. `parts`: the cards of the ticket, or its
 * flowchart; `values`: what the ticket stores, by the title of the card. Undefined: it cannot be told.
 */
export function foldersRunChanges(parts: unknown, values: Readonly<Record<string, unknown>> | undefined, isFreestyle: boolean, workspaceFolder: string | undefined): string[] | undefined {
	const out: string[] = [];
	const look = (v: unknown): boolean => {
		if (Array.isArray(v)) {
			return v.every(look);
		}
		if (!isRecord(v)) {
			return true;
		}
		if (RUNS_OTHERS.has(v.type) || v.type === 'python' && pythonScriptNeedsHostRpc(JSON.stringify([v, values?.[String(v.label)]]))) {
			return false;
		}
		if (v.type !== 'ai_agent') {
			return Object.values(v).every(look);
		}
		const config = effectiveAiAgentConfig(cardAiAgentConfig(pickAiAgentConfig(v), pickAiAgentConfig(parseAiAgentTicketValue(values?.[String(v.label || v.id || '')])), isFreestyle), {});
		out.push(...foldersCardChanges(config, workspaceFolder));
		return true;
	};
	return look(parts) ? [...new Set(out)] : undefined;
}

/** Whether two runs can change the same files: a folder of one is the same as, inside or around one of the other. Undefined: not known, so it counts as the same. */
export function changeSameFolders(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
	const key = (f: string) => `${f.replace(/[/\\]+$/, '').replace(/\\/g, '/').toLowerCase()}/`;
	return !a || !b || a.some(x => b.some(y => key(x).startsWith(key(y)) || key(y).startsWith(key(x))));
}
