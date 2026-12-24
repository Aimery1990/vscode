/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/promptChat.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { shortenForDisplay } from '../common/fullCopyText.js';
import { IPromptCheckResult, IPromptTurn, promptCheckLine } from '../common/promptChat.js';
import { accButton, accIconButton } from './componentCardStyles.js';
import { IOutputFormatHost, OutputFormatView, plainOutput } from './outputFormatView.js';

/*
 * CI-221: the AI Prompt card's conversation on the ticket page: the message list (shown when there is more than one
 * turn), the check result line ("Check passed" / "Check failed: <reason>" with the check output folded below it and
 * "Ask AI to fix"), and the small reply box with Send (and "Start over" once there is a conversation).
 */

/** Long user prompts (the first turn holds the whole sent prompt) are shown shortened; Copy copies all. */
const USER_SHOWN_CHARS = 500;

export interface IPromptChatViewState {
	readonly turns: readonly IPromptTurn[];
	readonly check?: IPromptCheckResult;
	/** The card has an answer (a reply can be sent). */
	readonly hasAnswer: boolean;
	/** A message being sent now (shown as the last user bubble with "Waiting for the AI..."). */
	readonly pending?: string;
	/** A node's last run (component settings): no "Ask AI to fix", no reply box. */
	readonly readOnly?: boolean;
}

export interface IPromptChatViewActions {
	send(message: string): void;
	startOver(): void;
	fix(): void;
	copy(text: string, what: string): void;
}

export interface IPromptChatElements {
	readonly list: HTMLElement;
	readonly check: HTMLElement;
	readonly reply: HTMLElement;
}

interface IReplyParts {
	readonly input: HTMLTextAreaElement;
	readonly sendBtn: HTMLButtonElement;
	readonly startOverBtn: HTMLButtonElement;
	actions: IPromptChatViewActions;
}

const replyParts = new WeakMap<HTMLElement, IReplyParts>();

export function createPromptChatElements(): IPromptChatElements {
	return {
		list: $('div.prompt-chat-list', { role: 'log', 'aria-label': 'Conversation' }),
		check: $('div.prompt-check-result'),
		reply: $('div.prompt-chat-reply')
	};
}

/** UI-217: the answer of one round, for the user's choice (the output box shows round 0 until there is a second one). */
export function promptRoundPlace(card: string, round: number): string {
	return `${card}#${round}`;
}

function whoOf(t: IPromptTurn): string {
	return t.by === 'follow-up' ? 'Follow-up prompt' : t.by === 'fix' ? 'Fix request' : 'You';
}

function bubble(kind: 'user' | 'ai', who: string, text: string, shownChars: number | undefined, actions: IPromptChatViewActions, extra?: HTMLElement, format?: OutputFormatView): HTMLElement {
	const shown = shortenForDisplay(text, shownChars);
	const copy = accIconButton(Codicon.copy, kind === 'user' ? 'Copy this message' : 'Copy this answer', undefined, 'prompt-chat-copy-btn');
	copy.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		actions.copy(text, kind === 'user' ? 'message' : 'answer');
	};
	const textBox = $('div.prompt-chat-msg-text', undefined, shown.text);
	const hint = $(`div.prompt-chat-msg-hint${shown.shortened ? '' : '.acc-hidden'}`, undefined, 'Shown shortened. Copy gets the full text.');
	// UI-217: an answer with Markdown has its own button "Formatted" / "Plain text"
	format?.show(textBox, plainOutput(text, hint));
	return $(`div.prompt-chat-msg.prompt-chat-msg-${kind}`, undefined,
		$('div.prompt-chat-msg-header', undefined,
			$('span.prompt-chat-msg-who', undefined, who),
			...(extra ? [extra] : []),
			$('span.prompt-chat-msg-spacer'),
			...(format ? [format.button] : []),
			copy
		),
		textBox,
		...(shown.shortened || format ? [hint] : [])
	);
}

/**
 * Draws the conversation, the check result and the reply box from `state`. The reply box keeps its typed text. `format`
 * (UI-217): the page's formatted / plain text choices; each answer has its own.
 */
export function renderPromptChat(els: IPromptChatElements, state: IPromptChatViewState, actions: IPromptChatViewActions, format?: { readonly host: IOutputFormatHost; readonly card: string }): void {
	// the conversation (only with more than one turn: one question, one answer looks as before)
	clearNode(els.list);
	const showList = state.turns.length > 1 || (!!state.pending && state.turns.length > 0);
	els.list.classList.toggle('acc-hidden', !showList);
	if (showList) {
		state.turns.forEach((t, i) => {
			append(els.list, bubble('user', whoOf(t), t.user, USER_SHOWN_CHARS, actions));
			const isFinal = i === state.turns.length - 1 && !state.pending;
			append(els.list, bubble('ai', 'AI', t.answer, undefined, actions, isFinal ? $('span.acc-pill.prompt-chat-final-pill', { title: 'The card\'s value: later cards get this answer' }, 'Final answer') : undefined, new OutputFormatView(format?.host, promptRoundPlace(format?.card ?? '', i))));
		});
		if (state.pending) {
			append(els.list, bubble('user', 'You', state.pending, USER_SHOWN_CHARS, actions));
			append(els.list, $('div.prompt-chat-msg.prompt-chat-msg-ai.prompt-chat-msg-waiting', undefined,
				$(`span${ThemeIcon.asCSSSelector(ThemeIcon.modify(Codicon.loading, 'spin'))}`, { 'aria-hidden': 'true' }),
				$('span', undefined, 'Waiting for the AI...')
			));
		}
	}

	// the check result
	clearNode(els.check);
	const check = state.check;
	els.check.classList.toggle('acc-hidden', !check);
	if (check) {
		els.check.setAttribute('data-passed', String(check.passed));
		const line = $('div.prompt-check-line', undefined,
			$(`span${ThemeIcon.asCSSSelector(check.passed ? Codicon.passFilled : Codicon.error)}`, { 'aria-hidden': 'true' }),
			$('span.prompt-check-text', undefined, promptCheckLine(check))
		);
		if (!check.passed && !state.readOnly) {
			const fixBtn = accButton('Ask AI to fix', 'secondary', { small: true, className: 'prompt-check-fix-btn', attrs: { title: 'Send the reason to the AI and ask for a corrected answer (a new turn)' } });
			fixBtn.disabled = !!state.pending;
			fixBtn.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				actions.fix();
			};
			append(line, fixBtn);
		}
		append(els.check, line);
		if (check.note) {
			append(els.check, $('div.prompt-check-note', undefined, check.note));
		}
		if (check.raw) {
			const copy = accIconButton(Codicon.copy, 'Copy the check output', undefined, 'prompt-check-copy-btn');
			copy.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				actions.copy(check.raw, 'check output');
			};
			append(els.check, $('details.prompt-check-raw', undefined,
				$('summary', undefined, 'Check output'),
				$('div.prompt-check-raw-body', undefined, $('pre.prompt-check-raw-text', undefined, shortenForDisplay(check.raw).text), copy)
			));
		}
	}

	// the reply box (built once per card, so typed text stays across redraws)
	els.reply.classList.toggle('acc-hidden', !state.hasAnswer || !!state.readOnly);
	if (state.readOnly) {
		return;
	}
	let reply = replyParts.get(els.reply);
	if (!reply) {
		const input = $<HTMLTextAreaElement>('textarea.prompt-chat-reply-input', { rows: '1', placeholder: 'Reply to the AI (it gets the whole conversation)', 'aria-label': 'Reply to the AI' });
		const sendBtn = accButton('Send', 'secondary', { icon: Codicon.send, small: true, className: 'prompt-chat-send-btn', attrs: { title: 'Send this message with the conversation so far (Ctrl+Enter / Cmd+Enter)' } });
		const startOverBtn = accButton('Start over', 'secondary', { small: true, className: 'prompt-chat-start-over-btn', attrs: { title: 'Clear the conversation and the answer, so the next run starts fresh' } });
		const created: IReplyParts = { input, sendBtn, startOverBtn, actions };
		const doSend = () => {
			const text = input.value.trim();
			if (text) {
				input.value = '';
				created.actions.send(text);
			}
		};
		input.onkeydown = e => {
			if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
				e.preventDefault();
				e.stopPropagation();
				doSend();
			}
		};
		input.onmousedown = e => e.stopPropagation();
		sendBtn.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			doSend();
		};
		startOverBtn.onclick = e => {
			e.preventDefault();
			e.stopPropagation();
			created.actions.startOver();
		};
		clearNode(els.reply);
		append(els.reply, input, $('div.prompt-chat-reply-actions', undefined, startOverBtn, sendBtn));
		replyParts.set(els.reply, created);
		reply = created;
	}
	reply.actions = actions;
	reply.startOverBtn.classList.toggle('acc-hidden', state.turns.length <= 1);
	reply.sendBtn.disabled = !!state.pending;
	reply.input.disabled = !!state.pending;
}
