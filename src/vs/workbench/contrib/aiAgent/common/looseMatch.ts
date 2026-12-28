/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { LcsDiff } from '../../../../base/common/diff/diff.js';

/*
 * CI-297: finds the text an edit means when it is not in the file exactly as the AI wrote it. Taken from findAndReplaceOne of
 * VS Code's own AI (extensions/copilot/src/extension/tools/node/editFileToolUtils.tsx: calculateSimilarity,
 * tryWhitespaceFlexibleMatch, trySimilarityMatch) and changed by Urbay Inc. in these points, so that no edit goes wrong unseen:
 * 1. Only one place may fit. (There the best of several is taken.)
 * 2. When only the indent is different, the new lines are moved by the same indent. (There they are not.)
 * 3. A line that is not alike stays as the file has it. When the edit changes that very line, nothing is changed: the AI
 *    does not know what stands there ("retry(1)" would replace "retry(10)").
 * 4. How alike two places are is also counted by characters, and empty lines do not count: many short lines prove little.
 */

/** Longer texts and files are not searched for something alike. */
const MAX_CHARS = 1000;
const MAX_LINES = 20;
const MAX_FILE_LINES = 1000;
const THRESHOLD = 0.95;

export interface ILooseEdit {
	readonly content: string;
	/** `spaces`: only spaces at the start or end of lines, or the line breaks, are different. */
	readonly how: 'spaces' | 'alike';
	/** The new lines were moved by the indent of the file. */
	readonly moved: boolean;
	/** The first line of the place, from 1, and the lines that were looked for there. */
	readonly line: number;
	readonly old: readonly string[];
}

/** How many characters have to be changed to make one text of the other (Levenshtein); more than `most`: any number above it. */
function distanceOf(str1: string, str2: string, most: number): number {
	if (str1 === str2) {
		return 0;
	}
	let before = Array.from({ length: str2.length + 1 }, (_, j) => j);
	for (let i = 1; i <= str1.length; i++) {
		const now = [i];
		for (let j = 1; j <= str2.length; j++) {
			const cost = str1[i - 1] === str2[j - 1] ? 0 : 1;
			now[j] = Math.min(
				before[j] + 1, // deletion
				now[j - 1] + 1, // insertion
				before[j - 1] + cost // substitution
			);
		}
		if (Math.min(...now) > most) {
			return most + 1;
		}
		before = now;
	}
	return before[str2.length];
}

/** Whether the lines of the file from `at` are alike enough. */
function isAlike(file: readonly string[], at: number, old: readonly string[]): boolean {
	const pairs = old.map((line, i) => ({ line, has: file[at + i] })).filter(p => p.line.trim() || p.has.trim()).map(p => ({ ...p, longest: Math.max(p.line.length, p.has.length) }));
	const chars = pairs.reduce((n, p) => n + p.longest, 0);
	const enough = (distances: readonly number[]) => pairs.reduce((n, p, i) => n + 1 - distances[i] / p.longest, 0) / pairs.length >= THRESHOLD
		&& 1 - distances.reduce((a, b) => a + b, 0) / chars >= THRESHOLD;
	// (no two texts are nearer than their lengths: a file with very long lines costs nothing)
	const distances = pairs.map(p => Math.abs(p.line.length - p.has.length));
	for (let i = 0; i < pairs.length; i++) {
		if (!enough(distances)) {
			return false;
		}
		distances[i] = distanceOf(pairs[i].line, pairs[i].has, Math.ceil(chars * (1 - THRESHOLD)));
	}
	return enough(distances);
}

/** The places (from 0) where all lines fit. */
function placesOf(file: readonly string[], old: readonly string[], fits: (at: number) => boolean): number[] {
	const out: number[] = [];
	for (let i = 0; i <= file.length - old.length && out.length < 2; i++) {
		if (fits(i)) {
			out.push(i);
		}
	}
	return out;
}

const indentOf = (line: string) => /^[ \t]*/.exec(line)![0];

/** How a line of the edit gets the indent of the file; undefined: the lines are not all moved by the same indent. */
function moveOf(file: readonly string[], at: number, old: readonly string[]): { readonly moved: boolean; readonly line: (line: string) => string | undefined } | undefined {
	const indents = old.map((line, i) => ({ mine: indentOf(line), has: indentOf(file[at + i]), empty: !line.trim() || !file[at + i].trim() })).filter(x => !x.empty);
	const { mine, has } = indents[0];
	if (indents.every(x => x.mine === x.has)) {
		return { moved: false, line: line => line };
	}
	if (has.endsWith(mine)) {
		const more = has.slice(0, has.length - mine.length);
		return more && indents.every(x => x.has === more + x.mine) ? { moved: true, line: line => line.trim() ? more + line : line } : undefined;
	}
	const less = mine.endsWith(has) ? mine.slice(0, mine.length - has.length) : '';
	return less && indents.every(x => x.mine === less + x.has) ? { moved: true, line: line => !line.trim() ? line : line.startsWith(less) ? line.slice(less.length) : undefined } : undefined;
}

/** The edit at the only place that fits; undefined: there is none, there are several, or it is not certain what the lines become. */
export function editLoosely(content: string, oldText: string, newText: string): ILooseEdit | undefined {
	let oldPart = oldText.replace(/\r\n/g, '\n');
	let newPart = newText.replace(/\r\n/g, '\n');
	while (oldPart.startsWith('\n') && newPart.startsWith('\n')) {
		oldPart = oldPart.slice(1);
		newPart = newPart.slice(1);
	}
	while (oldPart.endsWith('\n') && newPart.endsWith('\n')) {
		oldPart = oldPart.slice(0, -1);
		newPart = newPart.slice(0, -1);
	}
	const old = oldPart.split('\n');
	// (whole lines are taken out with their line break; any other text would be glued to the line below)
	const takesOut = newPart === '' && old.length > 1 && old[old.length - 1] === '';
	if (takesOut) {
		old.pop();
	}
	if (oldPart === newPart || !old[0].trim() || !old[old.length - 1].trim()) {
		return undefined;
	}
	const whole = content.match(/[^\n]*\n|[^\n]+$/g) ?? [];
	const file = whole.map(l => l.replace(/\r?\n$/, ''));
	const trimmed = file.map(l => l.trim());
	const needle = old.map(l => l.trim());
	let how: ILooseEdit['how'] = 'spaces';
	let places = placesOf(file, old, at => needle.every((l, i) => l === trimmed[at + i]));
	if (!places.length && old.length <= MAX_LINES && oldPart.length <= MAX_CHARS && file.length <= MAX_FILE_LINES) {
		how = 'alike';
		places = placesOf(file, old, at => isAlike(file, at, old));
	}
	if (places.length !== 1) {
		return undefined;
	}
	const [at] = places;
	const move = moveOf(file, at, old);
	if (!move) {
		return undefined;
	}
	const lineBreak = whole.find(l => l.endsWith('\n'))?.endsWith('\r\n') ? '\r\n' : '\n';
	const now = takesOut ? [] : newPart.split('\n');
	const out: string[] = [];
	let next = 0;
	let moved = false;
	for (const c of new LcsDiff({ getElements: () => old }, { getElements: () => now }).ComputeDiff(false).changes) {
		out.push(...file.slice(at + next, at + c.originalStart));
		next = c.originalStart + c.originalLength;
		for (let i = c.originalStart; i < next; i++) {
			if (needle[i] !== trimmed[at + i]) {
				return undefined;
			}
		}
		for (const line of now.slice(c.modifiedStart, c.modifiedStart + c.modifiedLength)) {
			const put = move.line(line);
			if (put === undefined) {
				return undefined;
			}
			moved ||= put !== line;
			out.push(put);
		}
	}
	out.push(...file.slice(at + next, at + old.length));
	const last = /\r?\n$/.exec(whole[at + old.length - 1])?.[0] ?? '';
	const place = out.length ? out.join(lineBreak) + last : '';
	const result = whole.slice(0, at).join('') + place + whole.slice(at + old.length).join('');
	return result === content ? undefined : { content: result, how, moved, line: at + 1, old };
}
