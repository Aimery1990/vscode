/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { webPageNowLine } from '../../aiAgent/common/webPages.js';
import type { AgentRequestEffort, IAgentIntentOptions } from '../../aiAgent/common/agentLoop.js';
import { withLineAfterFirst } from '../../aiAgent/common/answerAccuracy.js';

/*
 * UI-196 (ANYAG-0943): how hard Agent Central thinks about one answer, chosen by the user per chat ("Thinking" next to
 * the model picker). The level comes from the user's choice only (never from words in the message).
 *
 * - Quick: a plain chat. The earlier turns (and the chat's summary) plus the new message, a short system prompt (who
 *   answers, AnyAgent's assistant, the answer language, a line that Standard can look things up), no tools, no plan,
 *   no gate, no checks, the model's lowest thinking level. One model request.
 * - Standard (default): the plan call; the tools carry only Reason and Expected (required with 2+ items, a one-item
 *   plan has no gate); the answer checks (reference, accuracy, completion) stay on; the model's middle thinking level.
 * - Deep: everything as before UI-196 (plan, the 7-part gate, re-plans, [eval], every check), the model's highest thinking level.
 *
 * The thinking strength is the AI Agent card's own setting (CI-140 "Thinking", sent to each provider by agentEffort.ts);
 * this is not a second concept, only which value an Agent Central answer uses. CI-273: which level of the model that is
 * comes from thinkingMemory; for a model that is not known there no strength is sent, the rest of a level stays.
 */

export type AgentCentralThinking = 'quick' | 'standard' | 'deep';

export const AGENT_CENTRAL_THINKING_LEVELS: readonly AgentCentralThinking[] = ['quick', 'standard', 'deep'];

export const DEFAULT_AGENT_CENTRAL_THINKING: AgentCentralThinking = 'standard';

/** The control's label. */
export const THINKING_CONTROL_LABEL = 'Thinking';

/** The words of each level (the control, the answer's summary line, the website). */
export const THINKING_LABELS: Readonly<Record<AgentCentralThinking, string>> = {
	quick: 'Quick',
	standard: 'Standard',
	deep: 'Deep'
};

/** The tooltip of each level. */
export const THINKING_TOOLTIPS: Readonly<Record<AgentCentralThinking, string>> = {
	quick: 'Answer right away, without tools or a plan. Best for simple questions and chat.',
	standard: 'Use tools, with a short plan, and check the answer.',
	deep: 'Use tools, with a full plan: list what you asked, give a reason for every step, re-plan when stuck, and check the answer.'
};

/** Where the level chosen last is kept (a new chat starts with it); per account (accountStorageKey). */
export const AGENT_CENTRAL_THINKING_STORAGE_KEY = 'anyagent.centeredChat.thinking.v1';

/** What one level changes in an Agent Central answer. */
export interface IAgentCentralThinkingSettings {
	readonly level: AgentCentralThinking;
	/** The model's thinking: Quick its lowest level, Standard its middle one, Deep its highest (CI-273). */
	readonly effort: AgentRequestEffort;
	/** The tools are sent (Quick: none, a plain chat). */
	readonly tools: boolean;
	/** The full Agent Central system prompt (workspaces, rules, guides); else the short Quick prompt. */
	readonly fullSystemPrompt: boolean;
	/** UI-188 / UI-190: 'none' = no plan call; 'light' = plan call, Reason + Expected only; 'full' = the 7-part gate. */
	readonly plan: 'none' | 'light' | 'full';
	/** CI-205 reference check, CI-215 accuracy check, CI-196 / UI-186 completion check (with its correction line). */
	readonly answerChecks: boolean;
	/** UI-187: one rewrite call when the answer is in another language than the user's. */
	readonly languageRewrite: boolean;
}

const SETTINGS: Readonly<Record<AgentCentralThinking, IAgentCentralThinkingSettings>> = {
	quick: { level: 'quick', effort: 'low', tools: false, fullSystemPrompt: false, plan: 'none', answerChecks: false, languageRewrite: false },
	standard: { level: 'standard', effort: 'medium', tools: true, fullSystemPrompt: true, plan: 'light', answerChecks: true, languageRewrite: true },
	deep: { level: 'deep', effort: 'high', tools: true, fullSystemPrompt: true, plan: 'full', answerChecks: true, languageRewrite: true }
};

/** The settings of `level`. */
export function thinkingSettings(level: AgentCentralThinking): IAgentCentralThinkingSettings {
	return SETTINGS[level];
}

/** A saved / sent level, or undefined when it is not one (case and spaces do not matter). */
export function parseThinking(value: unknown): AgentCentralThinking | undefined {
	const v = typeof value === 'string' ? value.trim().toLowerCase() : '';
	return (AGENT_CENTRAL_THINKING_LEVELS as readonly string[]).includes(v) ? v as AgentCentralThinking : undefined;
}

/** The level of a chat: its own, else the level chosen last, else Standard. */
export function chatThinking(own: unknown, last: unknown): AgentCentralThinking {
	return parseThinking(own) ?? parseThinking(last) ?? DEFAULT_AGENT_CENTRAL_THINKING;
}

/** The line Quick gives the model for questions that need tools (it never switches the level itself). */
export const QUICK_NEEDS_TOOLS_LINE = 'If the question needs your tools, say that Standard can look it up.';

/**
 * The whole system prompt of a Quick answer: `identity` (CI-215, which model answers) and `languageRule` (UI-187) are
 * the same lines the other levels use.
 */
export function quickSystemPrompt(identity: string, languageRule: string): string {
	return [
		'You are AnyAgent\'s assistant in Agent Central, the chat of the AnyAgent desktop app.',
		identity,
		'This is Quick mode: answer right away, short and in plain words. You have no tools here and cannot read tickets, files or workflows.',
		`${QUICK_NEEDS_TOOLS_LINE} (Standard is a Thinking level the user picks next to the model.)`,
		'Never write out API keys, passwords or tokens.',
		languageRule
	].filter(l => !!l.trim()).join('\n');
}

/**
 * CI-341: the whole system prompt while the user talks and a web page is open: he sees the page and says the next click
 * himself, so nothing is analysed, explained or planned. `web` has the rules for web pages, `page` is the page of this
 * chat now (CI-342: it can be a small window that opened since the last answer).
 */
export function talkOnPagePrompt(identity: string, languageRule: string, web: string, page?: string, openPages = ''): string {
	return [
		'You are AnyAgent\'s assistant in Agent Central, the chat of the AnyAgent desktop app. The user talks to you and watches the web page you work on.',
		identity,
		'Do at once what he says, with as few steps as possible: when the element is in the newest page text, make the step right away. Do not write anything before or between the steps, no plan and no reasons.',
		'Do only what he said, not what could come next. When it is done, say so in one short sentence. When it did not work, say in one sentence what is in the way.',
		'What he says comes from speech recognition: a word that sounds like something on the page means that. Ask one short question only when two elements fit equally well.',
		'A sentence can come in several pieces, because he pauses while he thinks: read his newest messages together as one request. When it is only a beginning and you cannot tell what to do, do nothing and say only that you are listening.',
		'To find, look up or watch something (a video, a product, news), do it like a person: type a few words into the search field of the page that is open and press Enter. Only when another site is meant, open that site first. Never make such a thing yourself.',
		'For tickets, notes and workflows ask anyagent_tool_help for the tools. Files and commands are not available while he talks about a web page: for these he types the request.',
		'Never write out API keys, passwords or tokens.',
		web,
		languageRule,
		page ? webPageNowLine(page) : '',
		openPages
	].filter(l => !!l.trim()).join('\n');
}

/** "Quick" etc. for the answer's summary line (undefined: no level, an answer from before UI-196). */
export function thinkingSummaryLabel(level: AgentCentralThinking | undefined): string | undefined {
	return level ? THINKING_LABELS[level] : undefined;
}

/** The parts of an Agent Central model request that the level decides. */
export interface ICentralRequestParts<T> {
	readonly systemPrompt: string;
	readonly tools: readonly T[];
	readonly effort: AgentRequestEffort;
	/** UI-188 / UI-190: the plan call and the step fields (undefined: no plan). */
	readonly intent?: IAgentIntentOptions;
	/** The answer checks run (reference, accuracy, completion). */
	readonly answerChecks: boolean;
}

/**
 * The request parts of an answer at `level`: `fullSystemPrompt` is Agent Central's whole prompt (the identity line goes
 * after its first line; Quick uses the short prompt instead), `tools` its tools.
 */
export function centralRequestParts<T>(level: AgentCentralThinking, i: { readonly fullSystemPrompt: string; readonly identity: string; readonly languageRule: string; readonly tools: readonly T[]; readonly request: string; readonly context?: string }): ICentralRequestParts<T> {
	const s = thinkingSettings(level);
	return {
		systemPrompt: s.fullSystemPrompt ? withLineAfterFirst(i.fullSystemPrompt, i.identity) : quickSystemPrompt(i.identity, i.languageRule),
		tools: s.tools ? i.tools : [],
		effort: s.effort,
		...(s.plan !== 'none' ? { intent: { request: i.request, ...(i.context ? { context: i.context } : {}), ...(s.plan === 'light' ? { light: true } : {}) } } : {}),
		answerChecks: s.answerChecks
	};
}
