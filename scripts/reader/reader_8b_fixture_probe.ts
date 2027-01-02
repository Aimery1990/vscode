/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 8b: a short structural probe of the sample PDF fixture, WITHOUT starting the app. It reads the
// bytes the fixture makes and checks the parts every PDF reader looks at - the header, the xref offsets, the two
// pages, the embedded font with its WinAnsi encoding, the declared length of every stream - and the layout the
// fixture says it wrote (two pages, a letter-spaced heading, at least three paragraphs apart, justified lines that
// reach the right margin, an ellipsis in the text). pdf.js is NOT loaded here: Node has no DOM Worker wiring for it,
// and the real program reads the same fixture in scripts/reader/reader_8b_pdf_website_check.ts. Run:
//
//   cd /Users/aimery/repos/any_agent_wt/one/reader && node scripts/reader/reader_8b_fixture_probe.ts
//
// Exit code 1 when a check failed, 0 when every check held.
import fs from 'node:fs';
import { justifiedBookPdf } from './reader_8b_pdf_fixtures.ts';

const fixture = justifiedBookPdf();
const pdf = fixture.pdf;
let bad = 0;
const check = (name: string, ok: boolean, detail = ''): void => {
	if (!ok) { bad++; }
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ` - ${detail}` : ''}`);
};

// the file goes out as latin1: every character of the string has to be one byte
let widest = 0;
for (let i = 0; i < pdf.length; i++) { widest = Math.max(widest, pdf.charCodeAt(i)); }
check('every character fits in one byte (latin1)', widest < 256, `widest code ${widest}`);
check('PDF header and EOF', pdf.startsWith('%PDF-1.4') && pdf.trimEnd().endsWith('%%EOF'));

// the cross reference table: every offset points at the object it names
const startAt = Number(/startxref\s+(\d+)/.exec(pdf)?.[1] ?? -1);
check('startxref points at the xref table', startAt >= 0 && pdf.slice(startAt, startAt + 4) === 'xref', `offset ${startAt}`);
const tableAt = /xref\n0 (\d+)\n/.exec(pdf.slice(startAt));
const count = Number(tableAt?.[1] ?? 0);
const entries = pdf.slice(startAt + tableAt[0].length, startAt + tableAt[0].length + 20 * count);
const offsets = [...entries.matchAll(/^(\d{10}) (\d{5}) ([nf]) $/gm)].map(m => Number(m[1]));
check('the xref table holds every object of the file', offsets.length === count, `${offsets.length} of ${count}`);
let pointsAt = 0;
for (let i = 1; i < offsets.length; i++) {
	if (pdf.slice(offsets[i], offsets[i] + `${i} 0 obj`.length) === `${i} 0 obj`) { pointsAt++; }
}
check('every xref offset points at its own object', pointsAt === offsets.length - 1, `${pointsAt} of ${offsets.length - 1}`);

// the pages, the embedded font and its encoding
check('two pages in the catalog', /\/Type \/Pages \/Count 2/.test(pdf));
check('both pages carry a MediaBox and the font', (pdf.match(/\/MediaBox \[0 0 612 792\]/g) ?? []).length === 2 && (pdf.match(/\/Font << \/F1 3 0 R >>/g) ?? []).length === 2);
check('the font is embedded with a WinAnsi encoding', /\/Subtype \/TrueType/.test(pdf) && /\/Encoding \/WinAnsiEncoding/.test(pdf) && /\/FontFile2 5 0 R/.test(pdf));
const widths = (/\/Widths \[([^\]]+)\]/.exec(pdf)?.[1] ?? '').trim().split(/\s+/);
check('the font carries 224 widths (codes 32..255)', widths.length === 224 && widths.every(w => /^\d+$/.test(w)), `${widths.length} widths`);

// every stream of the file says its own length; the biggest one is the font
const streams = [...pdf.matchAll(/<< \/Length (\d+) >>\nstream\n/g)];
let lengthsOk = 0;
for (const m of streams) {
	const at = m.index + m[0].length;
	if (pdf.indexOf('\nendstream', at) - at === Number(m[1])) { lengthsOk++; }
}
const biggest = Math.max(...streams.map(m => Number(m[1])));
check('every stream declares its own length', lengthsOk === streams.length && streams.length === 3, `${lengthsOk} of ${streams.length} streams`);
check('the font file is in the PDF (one big stream)', biggest > 100000, `biggest stream ${biggest} bytes`);

// the layout the fixture wrote: what the check of the real program compares the text layer with
check('two pages of layout', fixture.pages.length === 2, `${fixture.pages.length} pages`);
for (let i = 0; i < fixture.pages.length; i++) {
	const lines = fixture.pages[i].lines;
	const heading = lines[0]?.words[0];
	check(`page ${i + 1} starts with a letter-spaced heading`, !!heading && heading.tc > 0 && heading.fontSize === 18, `${lines.length} lines, heading tc ${heading?.tc}`);
	const breaks = lines.slice(1).filter((l, k) => lines[k].words[0].y - l.words[0].y > 19).length;
	// every gap between two lines that is wider than one line height starts a new paragraph: page one holds three
	// paragraphs under its heading, page two two
	const want = i === 0 ? 3 : 2;
	check(`page ${i + 1} holds at least ${want} paragraphs apart`, lines.length >= 4 && breaks >= want, `${lines.length} lines, ${breaks} paragraphs under the heading`);
	check(`page ${i + 1} has an ellipsis in its text`, lines.some(l => l.text.includes('\u2026')));
	const right = lines.filter(l => l.words.length > 1).map(l => l.words[l.words.length - 1].x + l.words[l.words.length - 1].width);
	const full = right.filter(r => Math.abs(r - 552) <= 1).length;
	const far = Math.max(...right);
	check(`page ${i + 1} justifies its lines to the right margin`, right.length > 0 && full >= Math.ceil(right.length / 2) && far <= 553, `${full} of ${right.length} lines end at 552, widest ${Math.round(far * 10) / 10}`);
}

console.log(bad === 0 ? 'all fixture checks held' : `${bad} fixture check(s) failed`);
process.exitCode = bad === 0 ? 0 : 1;