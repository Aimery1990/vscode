/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../../base/common/hash.js';
import { toolLabel } from './agentLongRun.js';
import { RUN_COMMAND_TOOL } from './codingTools.js';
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
 */

/**
 * How many times. (15 real runs, 14 000 calls: apart from the two real loops nothing came more than SEEN times before
 * something new or a real change.)
 */
export const SAME_AGAIN = 10;
/** After the order: so many more are the next stall. */
const AFTER_ORDER = 3;
/**
 * What counts only once in so many times: another number may be another piece of work when the call does something, or when
 * its answer is short (`passed`); and whoever waits for something asks for it often.
 */
const SELDOM = 5;
/** A read shows a place, and does not give an answer, from this many lines on ... */
const PLACE_LINES = 5;
/** ... and one with fewer new lines than this share of it brings hardly anything new. */
const NEW_SHARE = 0.05;

const NUMBER = /\d+(?:\.\d+)?/g;
/** Numbers that stand for themselves (`12`, `240,295p`, `50x40+7+9`, `-n20`), not those in a name (`shot-12.png`, `T-142`). */
const OWN_NUMBERS = /(?:(?<![\w/.-])-?|(?<=\s-[a-zA-Z]))\d+(?:\.\d+)?(?:[x+:-]-?\d+(?:\.\d+)?)*(?=[a-z%]?(?:[\s'"`,;:=()<>{}[\]|&]|$))/g;
/** In the place of a number. */
const PLACE = '\u0001';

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
		return typeof value === 'number' ? without(String(value)) : without(JSON.stringify(value ?? null));
	};
	return { call: write(args), numbers };
}

/** The lines of a result; of a command only what it printed and how it ended. */
function linesOf(toolId: string, result: string): string[] {
	let text = result;
	if (toolId === RUN_COMMAND_TOOL) {
		try {
			const r: { stdout?: unknown; stderr?: unknown; exit_code?: unknown; error?: unknown } = JSON.parse(result);
			text = typeof r.stdout === 'string' ? [r.stdout, r.stderr, r.error, `exit code ${r.exit_code}`].filter(x => !!x).join('\n') : result;
		} catch {
			// (cut: it is compared as it is)
		}
	}
	// (the content of a file is one JSON text: its line breaks count too, and its first and last line stand beside its name and its quotes)
	return text.split(/\r?\n|\\n/).map(l => l.trim().replace(/^"\w+"\s*:\s*"|",?$/g, '')).filter(l => /[\p{L}\p{N}]/u.test(l));
}

interface IThing {
	/** The lines that came so far, each also without the numbers its call named. */
	readonly lines: Set<string>;
	/** The calls, to the letter, and their results. */
	readonly asked: Set<string>;
	readonly results: Set<string>;
	/** The numbers of the first call, and which of them were others later. */
	readonly numbers: readonly string[];
	readonly differs: boolean[];
	/** The newest result. */
	last: string;
	/** The calls since it last brought something new, that one included. */
	times: number;
	/** The same, each with its weight. */
	weight: number;
	orders: number;
}

/** What to tell the AI: advice, or (`order`) the line about these calls in the change of approach (approachChange.ts). */
export interface ISameAgain {
	readonly order: boolean;
	readonly text: string;
}

/** The calls of one answer or run that are almost the same (see the header). */
export class SameAgain {
	private readonly things = new Map<string, IThing>();
	private holds: ((resultText: string) => boolean) | undefined;

	constructor(private readonly most = SAME_AGAIN) { }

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
		const all = linesOf(toolId, result);
		const lines = all.map(l => [l, l.replace(NUMBER, n => named.has(n) ? '#' : n)]);
		const cameAs = keyOf(all.join('\n'));
		const t = this.things.get(key);
		const wasAsked = !!t?.asked.has(exactly);
		// (the very same call with another result: the thing itself has changed; and what the AI does not have any more it may read again)
		if (!t || wasAsked && !t.results.has(cameAs) || this.holds && !this.holds(t.last)) {
			this.things.set(key, { lines: new Set(lines.flat()), asked: new Set([exactly]), results: new Set([cameAs]), numbers, differs: numbers.map(() => false), last: result, times: 1, weight: 0, orders: 0 });
			return undefined;
		}
		const command = toolId === RUN_COMMAND_TOOL ? args as { readonly command?: unknown; readonly background_id?: unknown } : undefined;
		const isRead = onlyReads || typeof command?.command === 'string' && classifyCommand(command.command).kind === 'read';
		const fresh = lines.filter(l => !l.some(x => t.lines.has(x))).length;
		lines.flat().forEach(l => t.lines.add(l));
		t.asked.add(exactly);
		t.results.add(cameAs);
		t.last = result;
		numbers.forEach((n, i) => t.differs[i] ||= n !== t.numbers[i]);
		if (fresh && (!isRead || fresh >= lines.length * NEW_SHARE)) {
			[t.times, t.weight, t.orders] = [1, 0, 0];
			return undefined;
		}
		const waits = !!command && (command.background_id !== undefined || leadingSleep(String(command.command ?? '')) !== undefined);
		const before = t.weight;
		t.weight += !waits && (wasAsked || isRead && lines.length >= PLACE_LINES) ? SELDOM : 1;
		t.times++;
		// (the first call is one of them)
		const reached = (times: number) => before < (times - 1) * SELDOM && t.weight >= (times - 1) * SELDOM;
		const order = reached(2 * this.most + t.orders * AFTER_ORDER);
		if (!order && !reached(this.most)) {
			return undefined;
		}
		t.orders += order ? 1 : 0;
		let i = 0;
		const shown = toolLabel(toolId, call.replaceAll(PLACE, () => t.differs[i] ? (i++, '...') : t.numbers[i++]));
		const almost = t.differs.includes(true);
		const what = `${shown}${almost ? ' (only the numbers shown as "..." differed)' : ''}`;
		const same = almost ? 'almost the same thing' : 'the same thing';
		return {
			order, text: order
				? `${what}: ${same} ${t.times} times. Not once more${almost ? ', also not with other numbers' : ''}: if it did not show what you need, write that down and go on with the next step.`
				: `(AnyAgent note: You have done ${same} ${t.times} times: ${what}. The results brought nothing new. We strongly recommend another way: write down what you saw, or that it could not be seen, and go on with the next step. If the repeats are needed for this work, go on.)`
		};
	}
}
