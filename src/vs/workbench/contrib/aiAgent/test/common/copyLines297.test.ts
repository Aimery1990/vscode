/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { actionText, changeTarget, isChangeTool } from '../../common/intentPlan.js';
import { copyLines, ICopiedLines, ICopyLines, LinePlace } from '../../common/copyLines.js';
import { changesWholeFile, codingToolsFor, COPY_LINES_TOOL, filesChangedBy, numberedLines } from '../../common/codingTools.js';
import { permissionActionText } from '../../common/permissionRequest.js';

/** CI-297: whole lines copied and moved by their numbers (common/copyLines.ts). */
suite('CI-297 copy lines: the texts', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const isError = (r: ICopiedLines | { readonly error: string }): r is { readonly error: string } => typeof (r as { error?: unknown }).error === 'string';
	const run = (o: Partial<ICopyLines> & Pick<ICopyLines, 'source' | 'from' | 'to' | 'place'>) => copyLines({ target: o.source, same: o.target === undefined, move: false, mask: t => t, ...o });
	const text = (o: Parameters<typeof run>[0]) => { const r = run(o); return isError(r) ? r.error : [r.target, ...(r.source !== undefined ? [r.source] : [])]; };

	test('every place in a file, and between two, gives what the same change of a list of lines gives', () => {
		// (a list of lines, the simplest thing that can be right)
		const list = (t: string) => t === '' ? [] : t.replace(/\n$/, '').split('\n');
		const back = (lines: readonly string[], like: string) => lines.length ? lines.join('\n') + (like === '' || like.endsWith('\n') ? '\n' : '') : '';
		let tried = 0;
		for (const source of ['a\nb\nc\nd\n', 'a\nb\nc\nd', '\n\nb\n\n', 'a\n', 'a']) {
			for (const other of [undefined, 'x\ny\n', 'x\n\ny', '', 'x']) {
				const target = other ?? source;
				const [s, t] = [list(source), list(target)];
				const places: LinePlace[] = [...Array.from({ length: t.length + 1 }, (_, after) => ({ after })), ...t.flatMap((_, i) => t.slice(i).map((_, j) => ({ from: i + 1, to: i + 1 + j })))];
				for (const place of places) {
					for (let from = 1; from <= s.length; from++) {
						for (let to = from; to <= s.length; to++) {
							for (const move of [false, true]) {
								const r = run({ source, from, to, place, move, ...(other !== undefined ? { target: other, same: false } : {}) });
								const lines = s.slice(from - 1, to);
								const isMoved = (i: number) => move && other === undefined && i >= from - 1 && i < to;
								const [start, end] = place.from !== undefined ? [place.from - 1, place.to] : [place.after, place.after];
								const now = back([...t.slice(0, start).filter((_, i) => !isMoved(i)), ...lines, ...t.slice(end).filter((_, i) => !isMoved(i + end))], target);
								// (an empty last line in a file without a line break at its end needs one)
								const needs = end === t.length && target !== '' && !target.endsWith('\n') && lines.at(-1) === '' ? '\n' : '';
								const inside = move && other === undefined && (place.from !== undefined ? place.from <= to && place.to >= from : place.after > from - 2 && place.after <= to);
								const what = JSON.stringify({ source, other, from, to, place, move });
								if (isError(r)) {
									assert.ok(inside || now + needs === target, `${what}: ${r.error}`);
								} else {
									assert.deepStrictEqual([r.target, r.source, inside], [now + needs, move && other !== undefined ? back(s.filter((_, i) => i < from - 1 || i >= to), source) : undefined, false], what);
									assert.deepStrictEqual(list(r.target).slice(r.at - 1, r.at + to - from), lines, `the numbers it tells: ${what}`);
								}
								tried++;
							}
						}
					}
				}
			}
		}
		assert.ok(tried > 1000, `${tried}`);
	});

	test('line breaks: those of the new file; nothing else is changed, also where they are mixed', () => {
		assert.deepStrictEqual(text({ source: 'a\nb\n', from: 1, to: 2, target: 'x\r\ny\r\n', place: { after: 1 } }), ['x\r\na\r\nb\r\ny\r\n']);
		assert.deepStrictEqual(text({ source: 'a\r\nb\r\nc', from: 1, to: 2, target: 'x\ny', place: { from: 2, to: 2 }, move: true }), ['x\na\nb', 'c']);
		assert.deepStrictEqual(text({ source: 'a\r\nb\r\n', from: 1, to: 2, target: '', place: { after: 0 } }), ['a\r\nb\r\n'], 'a new file: as in the source');
		assert.deepStrictEqual(text({ source: 'a\r\nb\nc\r\nd\n', from: 1, to: 1, place: { after: 3 }, move: true }), ['b\nc\r\na\nd\n']);
		const mixed = ['a\r\n', '\n', 'c\n', '\r\n', 'e\r\n', 'f\n'];
		for (let from = 1; from <= mixed.length; from++) {
			for (let after = 0; after <= mixed.length; after++) {
				if (after === from || after === from - 1) {
					continue;
				}
				const [now] = text({ source: mixed.join(''), from, to: from, place: { after }, move: true });
				const rest = (now.match(/[^\n]*\n/g) ?? []).filter((_, i) => i !== (after > from ? after - 1 : after));
				assert.deepStrictEqual(rest, mixed.filter((_, i) => i !== from - 1), `${from} after ${after}`);
			}
		}
		assert.deepStrictEqual(text({ source: '\uFEFFa\nb\n', from: 1, to: 1, target: '\uFEFFx\n', place: { after: 0 }, move: true }), ['\uFEFFa\nx\n', '\uFEFFb\n'], 'the mark at the start of a file stays there');
		assert.match(String(text({ source: 'a\rb\nc\n', from: 2, to: 2, place: { after: 0 } })), /unusual line breaks/);
	});

	test('what is refused: numbers that are not there, a place inside the moved lines, a secret that would leave its file', () => {
		const source = 'a\nb\nc\nd\n';
		const said = (o: Partial<ICopyLines>) => String(text({ source, from: 2, to: 3, place: { after: 0 }, ...o }));
		assert.match(said({ to: 5 }), /from_line to to_line is 2 to 5, and the file has the lines 1 to 4/);
		assert.match(said({ from: 3, to: 2 }), /3 to 2/);
		assert.match(said({ place: { after: 5 } }), /after_line is 5, and the file has 4 lines/);
		assert.match(said({ place: { from: 0, to: 1 } }), /replace_from to replace_to is 0 to 1/);
		assert.match(said({ move: true, place: { after: 2 } }), /inside the lines that are moved/);
		assert.match(said({ move: true, place: { from: 3, to: 4 } }), /inside the lines that are moved/);
		assert.deepStrictEqual([1, 3].map(after => said({ move: true, place: { after } })), Array(2).fill('the lines are at that place already.'));
		const mask = (t: string) => t.replace('b', '*');
		assert.deepStrictEqual([text({ source, from: 2, to: 2, place: { after: 0 }, mask }), text({ source, from: 2, to: 2, place: { after: 0 }, mask, move: true })], [['*\na\nb\nc\nd\n'], ['b\na\nc\nd\n']]);
		assert.match(said({ mask, move: true, target: 'x\n' }), /looks like a secret/);
	});

	test('the numbers are those anyagent_read_file shows', () => {
		for (const t of ['', '\n', 'a', 'a\n', 'a\n\n', 'a\r\n\r\nb', 'a\u2028b\nc']) {
			const { total } = numberedLines(t);
			assert.strictEqual(isError(run({ source: `x\n`, from: 1, to: 1, target: t, place: { after: total } })), false, JSON.stringify(t));
			assert.strictEqual(isError(run({ source: `x\n`, from: 1, to: 1, target: t, place: { after: total + 1 } })), true, JSON.stringify(t));
		}
	});

	test('the rest of AnyAgent knows the tool', () => {
		const args = { from_path: '/p/a.ts', from_line: 2, to_line: 4, to_path: '/p/b.ts', after_line: 1 };
		assert.deepStrictEqual([filesChangedBy(COPY_LINES_TOOL, args), filesChangedBy(COPY_LINES_TOOL, { ...args, move: 'true' }), filesChangedBy('anyagent_edit_file', { path: 'a' }), filesChangedBy('anyagent_read_file', { path: 'a' })], [['/p/b.ts'], ['/p/b.ts', '/p/a.ts'], ['a'], undefined]);
		assert.deepStrictEqual([changesWholeFile(COPY_LINES_TOOL), isChangeTool(COPY_LINES_TOOL), changeTarget(COPY_LINES_TOOL, args)], [false, true, 'file:/p/b.ts']);
		assert.deepStrictEqual([['files.create'], ['files.change'], ['files.read']].map(p => codingToolsFor(p).includes(COPY_LINES_TOOL)), [true, true, false]);
		assert.deepStrictEqual([actionText(COPY_LINES_TOOL, args), actionText(COPY_LINES_TOOL, { ...args, move: true, to_path: '/p/a.ts' })], ['Copied lines 2-4 of a.ts to b.ts', 'Moved lines 2-4 of a.ts']);
		assert.strictEqual(permissionActionText(COPY_LINES_TOOL, { ...args, move: true }), 'Move lines 2 to 4 of the file /p/a.ts into the file /p/b.ts');
	});
});
