/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0164: a Markdown / text file whose paragraphs have very different lengths is split into parts of unequal
// length; the window of "the part in view with the one before and after" must sit at the place being read (by text
// position), not at a part counted by number. This probe prints where the middle of the window starts in the text.
//   node scripts/reader/reader_material_window_probe.ts
// It is a check script, not product code: nothing here is imported by the Reader itself.
type IMaterialPosition = { readonly fileName?: string; readonly page?: number; readonly fraction?: number };
const { splitIntoParts, materialWindowOf } = await import('../../out/vs/workbench/contrib/reader/browser/readerMaterial.js') as {
	splitIntoParts: (text: string, size?: number) => string[];
	materialWindowOf: (total: number, kind: string, pos: IMaterialPosition, units?: readonly string[]) => number[];
};

// a file of paragraphs with very different lengths: no full stop inside a paragraph, so the parts end at the blank
// lines between paragraphs and the paragraph lengths decide the part lengths (they come out unequal)
const S = 'the file explains one idea of the material and then adds a second idea that follows from the first one, with a small example that shows the point';
const paragraphs = [6, 13, 5, 11, 4, 9, 15, 7, 12, 3, 8, 10].map(n => S.repeat(n) + '.');
const text = paragraphs.join('\n\n');
const units = splitIntoParts(text);
const joined = units.join('\n\n');
const startPct = (i: number): number => Math.round((units.slice(0, i).join('\n\n').length / joined.length) * 100);

console.log(`parts=${units.length} lengths=${units.map(u => u.length).join(',')}`);
// the old behaviour: the fraction read as a part index (Math.round(fraction*(total-1)))
const oldMiddle = Math.round(0.5 * (units.length - 1));
console.log(`old (fraction as part index): middle=${oldMiddle} starts at ${startPct(oldMiddle)}% of the text (asked for 50%)`);
// the fixed behaviour: the part that starts nearest to half of the text
const window = materialWindowOf(units.length, 'markdown', { fileName: 'a.md', fraction: 0.5 }, units);
const newMiddle = window[1] ?? window[window.length - 1];
console.log(`new (window by text position): middle=${newMiddle} starts at ${startPct(newMiddle)}% of the text (asked for 50%)`);
console.log(`window: parts ${window.map(i => i + 1).join(', ')}`);