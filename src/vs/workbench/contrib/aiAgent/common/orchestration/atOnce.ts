/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../../../base/common/hash.js';
import { classifyCommand } from '../commandKind.js';

/*
 * AI-121: the check of the finished work starts a slow program for several cases. (Seen in a comparison: told in words to start
 * them at the same time, the model still started them one after the other, in 18 of 20 checks.) So the tool takes several
 * commands, and AnyAgent makes one of them: for everything else (the time limit, what it changes, the files from before the
 * work, the run after the corrections) it is one command like any other.
 */

/** So much is given back of what all of them printed: the end of a longer output is all a check sees of one command, too. */
const PRINTED_CHARS = 5600;

/** AI-120: so many of them run at the same time, the others wait: each may start a whole program with a window, and the computer is the user's. */
export const AT_THE_SAME_TIME = 3;

const HEAD = 'commands at the same time';

/** `isShell`: a POSIX shell runs it. Elsewhere, and when they only read files, they run one after the other. */
export function atOnce(commands: readonly string[], isShell: boolean): string {
	if (commands.length < 2 || !isShell || commands.every(c => classifyCommand(c, !isShell).kind === 'read')) {
		return commands.join(isShell ? '\n' : ' & ');
	}
	const most = Math.floor(PRINTED_CHARS / commands.length);
	// (names of its own: with the same ones in two of them, the first one would have to run again before the second)
	const name = `out-${(hash(commands.join('\n')) >>> 0).toString(36)}`;
	const file = (i: number) => `"$OUT/${name}-${i + 1}"`;
	const waits = commands.length > AT_THE_SAME_TIME;
	const queue = `"$OUT/${name}-queue"`;
	return [
		`# ${commands.length} ${HEAD}${waits ? `, ${AT_THE_SAME_TIME} of them at once` : ''}`,
		'OUT=$(mktemp -d)',
		// (one line in the queue for each place: whoever starts takes one, whoever ends puts it back)
		...waits ? [`mkfifo ${queue}`, `exec 9<>${queue}`, `printf '${'\\n'.repeat(AT_THE_SAME_TIME)}' >&9`] : [],
		...commands.map((c, i) => waits ? `read -r X <&9\n(\n(\n${c}\n) 9>&-\nX=$?; echo >&9; exit $X\n) > ${file(i)} 2>&1 & P${i + 1}=$!` : `(\n${c}\n) > ${file(i)} 2>&1 & P${i + 1}=$!`),
		'E=0',
		...commands.map((_, i) => `wait $P${i + 1}; X=$?; [ $X = 0 ] || E=$X; echo "=== command ${i + 1}: exit code $X"; [ $(wc -c < ${file(i)}) -le ${most} ] || echo "(Only its end. All of it: $OUT/${name}-${i + 1})"; tail -c ${most} ${file(i)}; echo`),
		'exit $E'
	].join('\n');
}

/** How many places a command takes: one that is made of several takes as many as run in it. */
export const placesOf = (command: string) => Math.min(AT_THE_SAME_TIME, Number(new RegExp(`^# (\\d+) ${HEAD}`).exec(command)?.[1] ?? 1));

/** The limit is for all of them together, and was thought of for commands that do not wait for each other. */
export const secondsFor = (seconds: number, commands: readonly string[]) => seconds * Math.max(1, Math.ceil(commands.length / AT_THE_SAME_TIME));

/** Runs each as soon as there is room for it, the first ones first. No more than `AT_THE_SAME_TIME` places are taken. */
export async function inPlaces(works: readonly { readonly places: number; readonly run: () => Promise<void> }[]): Promise<void> {
	const running = new Set<Promise<void>>();
	let taken = 0;
	for (const { places, run } of works) {
		while (taken && taken + places > AT_THE_SAME_TIME) {
			await Promise.race(running);
		}
		taken += places;
		const one: Promise<void> = run().finally(() => {
			taken -= places;
			running.delete(one);
		});
		running.add(one);
	}
	await Promise.all(running);
}

/** What the tool was called with: one command, or several. */
export function commandsOf(args: Readonly<Record<string, unknown>>): readonly string[] {
	let several = args.commands;
	if (typeof several === 'string') {
		// (seen from models: the list as a text)
		try {
			several = JSON.parse(several);
		} catch {
			several = [several];
		}
	}
	const all = [args.command, ...Array.isArray(several) ? several : []].map(c => typeof c === 'string' ? c.trim() : '').filter(c => c);
	return all.filter((c, i) => all.indexOf(c) === i);
}
