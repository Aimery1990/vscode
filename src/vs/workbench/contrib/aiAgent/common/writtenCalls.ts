/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * AI-76: a tool call that arrived as plain text. The server of a model takes the calls out of what the model writes. When their
 * markup is a little wrong (its first tag is missing), it finds none, and all of it comes as the text of the reply. A run took
 * that for the final answer: no tool had run, and the work counted as done.
 *
 * Such a reply is no answer. Nothing that is read out of it is run: what the model meant is a guess, and it can make the call
 * again. A text that shows such markup in code, or speaks of a tag in a sentence, is an answer like any other.
 */

import { stripThinking } from './intentPlan.js';

/** What some models write in front of the name of a tag: <minimax:tool_call>, and DeepSeek between two wide bars. */
const MAKER = /(<\/?)(?:\w+:|\uFF5CDSML\uFF5C)(?=(?:tool_calls?|function_calls|invoke|parameter)\b)/g;

/** The start of a call as the known models write it, wherever it stands: a tag, and right behind it what only a call has. */
const CALLS = [
	/<tool_calls?>\s*(?:(?:\[\s*)?\{\s*"|<(?:tool_call>|function=|invoke )|[A-Za-z_][\w.:-]*\s*<arg_key>)/,
	/<tool_call>[A-Za-z_][\w.:-]*\s*(?:<\/tool_call>|$)/,
	/<function=[\w.:-]+>\s*(?:<parameter=|\{\s*"|<\/function>)/,
	/<invoke name="[^"\n]+">\s*<(?:parameter name=|\/invoke>)/,
	// Kimi, DeepSeek, Gemma, Phi, Command R, Llama
	/<[|\uFF5C](?:tool|START_ACTION|python_)[\w\u2581]*[|\uFF5C]?>\s*(?:[<[{]|[\w.:-]+[({<])/,
	// Mistral, gpt-oss
	/\[TOOL_CALLS\]\s*(?:(?:\[\s*)?\{\s*"|[\w.:-]+\s*(?:\[(?:ARGS|CALL_ID)\]|\{))|\w\[ARGS\]\s*\{/,
	/<\|channel\|>\s*commentary\s+to=|\b(?:commentary|assistant)\s+to=functions\.\w/,
	// a tag that has a line for itself (a sentence that names it goes on in that line), or a reply of tags only
	/^[ \t]*(?:<(?:function=[\w.:-]+|tool_calls?|function_calls)>|<[|\uFF5C](?:tool|START_ACTION|python_)[\w\u2581]*[|\uFF5C]?>|\[TOOL_CALLS\])[ \t]*$/m,
	/^(?:\s*<\/?(?:tool_calls?|function_calls|function|parameter)>)+\s*$/
];

const FENCE = /^[ \t]*(?:(?:[-*+]|\d{1,3}[.)])[ \t]+)*(`{3,}|~{3,})([^`]*)$/;

/** What stands in a block (also one without an end, or one in another), in a quotation or in words of code is shown. A mark keeps its place, so that two halves around it do not become a call. */
function withoutShown(text: string): string {
	let fence = '';
	let blocks = 0;
	return text.split('\n').map(line => {
		const [, mark, name] = FENCE.exec(line) ?? [];
		if (blocks) {
			const words = line.trim();
			if (mark?.startsWith(fence) && /^\s*\w/.test(name)) {
				blocks++;
			} else if (words.startsWith(fence) || words.endsWith(fence)) {
				blocks--;
			}
			// (what follows the last mark in its line is text again)
			return blocks || !words.startsWith(fence) ? '`code`' : `\`code\`${words.slice(fence.length)}`;
		}
		fence = mark ?? '';
		blocks = fence ? 1 : 0;
		return fence || /^[ \t]*>/.test(line) ? '`code`' : line.replace(/`[^`]+`/g, '`code`');
	}).join('\n');
}

/** A call whose first tags are missing: its last one, and before it what only a call has. (Last tags alone can stand behind a good answer: it counts.) */
function restOfCall(text: string): string | undefined {
	const end = /<\/(?:tool_calls?|function_calls)>/.exec(text);
	const had = end && /<(?:parameter=|parameter name=|arg_key>)|"(?:arguments|parameters)"\s*:/.exec(text.slice(0, end.index));
	return had ? `${had[0]} ... ${end[0]}` : undefined;
}

/** The value of an answer that is JSON as a whole. */
function jsonOf(text: string): object | undefined {
	try {
		return /^\s*[{[]/.test(text) ? JSON.parse(text) : undefined;
	} catch {
		return undefined;
	}
}

/** The place in the text of a reply where it has the markup of a tool call. Undefined: there is none. `tools`: the names of those the model has; a reply that is nothing but the JSON of a call to one of them is a call too. */
export function writtenCallIn(reply: string, tools: readonly string[] = []): string | undefined {
	const text = stripThinking(reply) || reply;
	const json = jsonOf(text);
	if (json) {
		// (any other JSON answer has such markup only as a text in it)
		const calls = (Array.isArray(json) ? json : [json]) as readonly ({ readonly name?: string; readonly arguments?: unknown; readonly parameters?: unknown } | null)[];
		return calls.length && calls.every(c => c?.name && tools.includes(c.name) && (c.arguments ?? c.parameters)) ? `{"name": "${calls[0]!.name}", ...}` : undefined;
	}
	const plain = withoutShown(text).replace(MAKER, '$1');
	const found = CALLS.flatMap(c => { const m = c.exec(plain); return m ? [m] : []; }).sort((a, b) => a.index - b.index)[0];
	return (found?.[0] ?? restOfCall(plain))?.replace(/\s+/g, ' ').trim();
}

/**
 * AI-97: the same in the thoughts of a reply that says nothing and calls nothing. A model that thinks begins its call sometimes before
 * its thoughts have ended, and all of it counts as thoughts. (Code with a mark of a block in it may stand before the call: then its end tells.)
 */
export const writtenCallInThoughts = (thoughts: string): string | undefined => writtenCallIn(thoughts) ?? writtenCallIn(thoughts.trimEnd().split('\n').pop()!);

/** So often in a row the model is asked for the call again. */
export const WRITTEN_CALLS_ASKED = 2;

/** `hasTools`: the model can call one now; `isThought`: it stood in its thoughts, and the reply said nothing. */
export const writtenCallMessage = (markup: string, hasTools: boolean, isThought = false): string =>
	`Your last reply was not used. It had the markup of a tool call in its ${isThought ? 'thoughts' : 'text'} (${markup}), so no call arrived, nothing was run, and you have no result. ${hasTools ? `${isThought ? 'End your thoughts, then make' : 'Make'} the call again as a real tool call, or give your final answer.` : 'There are no tools now: give your answer in words, in the form that was asked for, with what you know.'}${isThought ? '' : ' When an answer has to show such markup, put it into a code block.'}`;

/** For the user. */
export const WRITTEN_CALL_NOTICE = 'The AI wrote a tool call as text instead of making it. Nothing was run, and it was asked again.';
export const WRITTEN_CALL_LAST = 'The AI wrote a tool call as text once more. Nothing was run.';

const SENTENCE = `The AI wrote its tool calls as text ${WRITTEN_CALLS_ASKED + 1} times in a row instead of making them. None of them was run.`;

/** The end of the run: the plain sentence, then what the AI wrote (in a block: a chat draws it, and its model reads it again). */
export function writtenCallsError(reply: string): string {
	const fence = '`'.repeat(Math.max(3, ...[...reply.matchAll(/`+/g)].map(m => m[0].length + 1)));
	return `${SENTENCE}\n\nOriginal error: the last reply of the AI was\n${fence}\n${reply.trim()}\n${fence}`;
}

/** Where the error stands as plain text (the card, a copy of it): what the AI wrote without the marks of the block. */
export const withoutBlock = (error: string): string => error.replace(/\n(`{3,})\n([^]*)\n\1$/, '\n$2');

export const isWrittenCallsError = (error: string | undefined): boolean => !!error?.startsWith(SENTENCE);

/** The error of somebody who only helped, as a reason in the text of others: what he wrote is no part of their answer. */
export const errorAsReason = <T extends string | undefined>(error: T): T | string => isWrittenCallsError(error) ? SENTENCE : error;
