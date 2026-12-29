/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../../base/common/hash.js';
import { toolLabel } from './agentLongRun.js';
import { LOOK_AT_IMAGE_TOOL, RUN_COMMAND_TOOL } from './codingTools.js';
import { classifyCommand } from './commandKind.js';
import { leadingSleep } from './slowCommands.js';

/*
 * AI-82: an AI that does almost the same thing again and again is told, and then has to stop it.
 *
 * Real case (2026-12-28): 578 looks at one unchanged picture, each at another part of it, at the end one pixel further each
 * time. Every result named another part, so for the check of repeated results (repeatFileReads.ts) every one was new.
 *
 * Almost the same: the same tool and the same arguments but for numbers that stand for themselves, and a result with hardly a
 * line that those calls did not bring before. The next lines of a long file, another picture, the same picture taken again,
 * a log that has grown and everything after a real change are new.
 * - After SAME_AGAIN such calls: advice, since some work needs many repeats (the user's decision).
 * - After as many again: an order. The run has to change its approach like at every other stall, and so it ends some time.
 * - AI-89: One AI gets no order. It is asked after 20, 40 and 80 of them, and it decides (approachChange.ts). A real endless
 *   loop still ends: at 100 its tools go off.
 *
 * What may well be work counts only a tenth: another number may be another item (`import.mjs --page 7`, card 7 of a list), and
 * whoever waits asks often. What does something ("next slide") is no repeat at all when something new was seen since the last time.
 */

/**
 * How many times. (15 real runs, 14 000 calls: apart from the two real loops nothing came more than 8 times before something
 * new or a real change.)
 */
export const SAME_AGAIN = 10;
/** After the order: so many more are the next stall. */
const AFTER_ORDER = 3;
/** AI-89: so often the AI is asked, each time after twice as many (20, 40, 80). As many again after the last question are the end. */
const ASKED = 3;
/** What a call counts, and one that may well be work. */
const FULL = 10;
const MAY_BE_WORK = 1;
/** An answer with fewer lines may be about another item ("passed"), and is not a part of something that was read before. */
export const PART_LINES = 5;
/** What was read is something new from this share of new lines on; with fewer it is the same but for a little. */
const NEW_SHARE = 0.05;

const NUMBER = /\d+(?:\.\d+)?/g;
/** Numbers that stand for themselves (`12`, `240,295p`, `50x40+7+9`, `-n20`), not those in a name (`shot-12.png`, `T-142`). */
const OWN_NUMBERS = /(?:(?<![\w/.-])-?|(?<=\s-[a-zA-Z]))\d+(?:\.\d+)?(?:[x+:-]-?\d+(?:\.\d+)?)*(?=[a-z%]?(?:[\s'"`,;:=()<>{}[\]|&]|$))/g;
/** In the place of a number: a character that no text has. */
const PLACE = '\uE000';

const keyOf = (text: string) => `${text.length} ${hash(text)}`;

/** The arguments, always in the same order, with their own numbers taken out. */
function withoutNumbers(args: unknown): { readonly call: string; readonly numbers: readonly string[] } {
	const numbers: string[] = [];
	const without = (text: string) => text.replace(OWN_NUMBERS, n => (numbers.push(n), PLACE));
	const write = (value: unknown): string => {
		if (Array.isArray(value)) {
			return `[${value.map(write).join(',')}]`;
		}
		if (value && typeof value === 'object') {
			return `{${Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => `${JSON.stringify(k)}:${write(v)}`).join(',')}}`;
		}
		return typeof value === 'string' ? JSON.stringify(without(value)) : typeof value === 'number' ? without(String(value)) : JSON.stringify(value ?? null);
	};
	return { call: write(args), numbers };
}

/** The lines of a result; of a command only what it printed and how it ended. */
export function linesOf(toolId: string, result: string): string[] {
	let text = result;
	try {
		const r: unknown = JSON.parse(result);
		if (toolId === RUN_COMMAND_TOOL && r && typeof (r as { stdout?: unknown }).stdout === 'string') {
			const { stdout, stderr, error, exit_code } = r as { stdout: string; stderr?: unknown; error?: unknown; exit_code?: unknown };
			text = [`exit code ${exit_code}`, error, stderr, stdout].filter(x => !!x).join('\n');
		} else if (r && typeof r === 'object') {
			text = JSON.stringify(r, undefined, 1);
		}
	} catch {
		// (no JSON, or cut: it is compared as it is)
	}
	// (the content of a file is one JSON text: its line breaks count too, and its first and last line stand beside its name and its quotes)
	return text.split(/\r?\n|\\n/).map(l => l.trim().replace(/^"\w+"\s*:\s*"|",?$/g, '')).filter(l => /[\p{L}\p{N}]/u.test(l));
}

interface IThing {
	/** The lines that came so far, and (`alike`) the same without the numbers its call named. */
	readonly lines: Set<string>;
	readonly alike: Set<string>;
	/** The calls, to the letter, and their results. */
	readonly asked: Set<string>;
	readonly results: Set<string>;
	/** The newest result, which call it was and how much new had come till then. */
	last: string;
	at: number;
	news: number;
	/** Since it last brought something new, that call included: how often, what that counts, the orders given; its numbers, and which of them were others later. */
	since: { times: number; weight: number; orders: number; readonly numbers: readonly string[]; readonly differs: boolean[] };
}

/** What to tell the AI: advice, or (`order`) the line about these calls in the change of approach (approachChange.ts). `isLast`: it was asked often enough. */
export interface ISameAgain {
	readonly order: boolean;
	readonly text: string;
	readonly isLast?: boolean;
}

/** The calls of one answer or run that are almost the same (see the header). */
export class SameAgain {
	private readonly things = new Map<string, IThing>();
	private holds: ((resultText: string) => boolean) | undefined;
	private calls = 0;
	/** How often something new came, from whatever call. */
	private news = 0;

	/** `asks`: the AI is asked and decides, it gets no order. */
	constructor(private readonly asks = false, private readonly most = SAME_AGAIN) { }

	/** A new conversation: nothing was done in it yet. `holds` says whether a tool result is still whole in it. */
	bind(holds: (resultText: string) => boolean): void {
		this.holds = holds;
		this.things.clear();
	}

	/** Something was really changed: what came before may be different now. */
	changed(): void {
		this.things.clear();
	}

	/** After a call that ran. `onlyReads`: the tool changes nothing. */
	onResult(toolId: string, args: unknown, result: string, onlyReads: boolean): ISameAgain | undefined {
		const { call, numbers } = withoutNumbers(args);
		const key = keyOf(`${toolId} ${call}`);
		const exactly = keyOf(numbers.join(' '));
		const named = new Set(numbers.flatMap(n => n.match(NUMBER) ?? []));
		const lines = linesOf(toolId, result);
		const alike = lines.map(l => l.replace(NUMBER, n => named.has(n) ? '#' : n));
		const cameAs = keyOf(lines.join('\n'));
		const had = this.things.get(key);
		const wasAsked = !!had?.asked.has(exactly);
		// (the very same call with another result: the thing itself has changed; and what the AI does not have any more it may read again)
		const t: IThing = had && (!wasAsked || had.results.has(cameAs)) && (!this.holds || this.holds(had.last)) ? had : { lines: new Set(), alike: new Set(), asked: new Set(), results: new Set(), last: '', at: 0, news: 0, since: { times: 0, weight: 0, orders: 0, numbers, differs: [] } };
		const isFirst = !t.asked.size;
		const command = toolId === RUN_COMMAND_TOOL ? args as { readonly command?: unknown; readonly background_id?: unknown } : undefined;
		const isRead = onlyReads || typeof command?.command === 'string' && classifyCommand(command.command).kind === 'read';
		const waits = !!command && (command.background_id !== undefined || leadingSleep(String(command.command ?? '')) !== undefined);
		const same = lines.map(l => t.lines.has(l));
		const fresh = alike.filter((l, i) => !same[i] && !t.alike.has(l)).length;
		const isAlone = t.at === this.calls;
		const isNew = isFirst || (isRead ? fresh >= Math.max(1, lines.length * NEW_SHARE) : fresh > 0);
		this.news += isNew ? 1 : 0;
		const beginsAnew = isNew || !isRead && !waits && t.news !== this.news;
		// (the same again, a part of what was read before, another look at the same picture)
		const isRepeat = isRead ? wasAsked || toolId === LOOK_AT_IMAGE_TOOL || same.length >= PART_LINES && !same.includes(false) : wasAsked && isAlone;
		lines.forEach(l => t.lines.add(l));
		alike.forEach(l => t.alike.add(l));
		t.asked.add(exactly);
		t.results.add(cameAs);
		[t.last, t.at, t.news] = [result, ++this.calls, this.news];
		this.things.set(key, t);
		if (beginsAnew) {
			t.since = { times: 1, weight: 0, orders: 0, numbers, differs: numbers.map(() => false) };
			return undefined;
		}
		const s = t.since;
		numbers.forEach((n, i) => s.differs[i] ||= n !== s.numbers[i]);
		const before = s.weight;
		s.weight += isRepeat && !waits ? FULL : MAY_BE_WORK;
		s.times++;
		// (the first call is one of them)
		const reached = (times: number) => before < (times - 1) * FULL && s.weight >= (times - 1) * FULL;
		const order = reached(this.asks ? 2 * this.most * (s.orders < ASKED ? 2 ** s.orders : 2 ** (ASKED - 1) + s.orders - ASKED + 1) : 2 * this.most + s.orders * AFTER_ORDER);
		if (!order && !reached(this.most)) {
			return undefined;
		}
		s.orders += order ? 1 : 0;
		let i = 0;
		const shown = toolLabel(toolId, call.replaceAll(PLACE, () => s.differs[i] ? (i++, '...') : s.numbers[i++]));
		const almost = s.differs.includes(true);
		const what = `${shown}${almost ? ' (only the numbers shown as "..." differed)' : ''}`;
		const thing = almost ? 'almost the same thing' : 'the same thing';
		if (order && this.asks) {
			return { order, text: `${what}: ${thing} ${s.times} times`, ...(s.orders > ASKED ? { isLast: true } : {}) };
		}
		return {
			order, text: order
				? `${what}: ${thing} ${s.times} times. Not once more${almost ? ', also not with other numbers' : ''}: if it did not show what you need, write that down and go on with the next step${isRead ? '' : '. If it is work on many items, do all the others in one call'}.`
				: `(AnyAgent note: You have done ${thing} ${s.times} times: ${what}. The results brought nothing new. We strongly recommend another way: write down what you saw, or that it could not be seen, and go on with the next step. If the repeats are needed for this work, go on.)`
		};
	}
}
