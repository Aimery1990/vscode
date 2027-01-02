/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// DEMOW-0159 card 8b: the sample PDF of scripts/reader/reader_8b_pdf_website_check.ts, in a file of its own so a
// short probe can read it without starting the app. A fixture of a check, not product code.
//
// The PDF is a two-page book with an EMBEDDED TrueType font (Arial from the machine, written into the file as
// FontFile2), THREE justified paragraphs on page one (plus two on page two), an ellipsis (…) inside the text and a
// letter-spaced heading. Every word of a justified line is placed at its own x, so the words of a line run from the
// left margin to the right margin - a real justified paragraph, not one long line.
//
// Beside the PDF bytes the fixture returns the layout it wrote (per page: per line: per word the x, the baseline y,
// the font size, the character spacing and the advance width), so the check can compare what the text layer of the
// app built with what the page shows.
//
// The PDF string is latin1 (the font bytes are binary): write it with fs.writeFileSync(file, pdf, 'latin1').
import fs from 'node:fs';

const FONT_PATH = process.env.RDR8B_FONT || '/System/Library/Fonts/Supplemental/Arial.ttf';

const PAGE_W = 612, PAGE_H = 792, MARGIN = 60;
const TEXT_W = PAGE_W - 2 * MARGIN; // 492
const FS = 12, LH = 18, PARA_GAP = 12;
const HEAD_FS = 18, HEAD_TC = 3; // the letter-spaced heading: font size and character spacing

/** One word the fixture placed on a page. */
export interface PdfWord {
	/** The word itself. */
	word: string;
	/** The x of the word (PDF units, from the left edge of the page). */
	x: number;
	/** The baseline y of the word (PDF units, from the bottom edge of the page). */
	y: number;
	/** The font size of the word. */
	fontSize: number;
	/** The character spacing of the word (the `Tc` operator, 0 for normal text). */
	tc: number;
	/** The advance width of the whole word (PDF units at this font size, spacing included). */
	width: number;
}

/** One line of the fixture: its words and the text of the line (words joined with one space). */
export interface PdfLine {
	words: PdfWord[];
	text: string;
}

/** What one page of the fixture holds. */
export interface PdfPageLayout {
	lines: PdfLine[];
}

export interface PdfFixture {
	/** The PDF bytes as a latin1 string (write with the 'latin1' encoding). */
	pdf: string;
	/** The layout the fixture wrote, one entry per page. */
	pages: PdfPageLayout[];
}

/** One chunk of the page text as pdf.js splits it into text items: the text of the chunk and its width at font size 12
 *  in PDF units (the widths a check measured from the running app). The fixture places every chunk at exactly this width,
 *  so the words the canvas draws and the transparent boxes over them carry the same widths. */
export interface PdfChunkWidth {
	text: string;
	width: number;
}

/** The words of page one with the widths pdf.js gives them at font size 12 in PDF units (measured from the running
 *  app); the fixture places every word at exactly this width, so the words the canvas draws and the transparent boxes
 *  over them carry the same widths. */
export const CHUNK_WIDTHS_P1: PdfChunkWidth[] = [
	{ text: 'WIDE', width: 44.5 }, { text: 'LETTER', width: 62.3 }, { text: 'SPACING', width: 72.6 },
	{ text: 'The', width: 28.7 }, { text: 'quick', width: 42.1 }, { text: 'brown', width: 51.1 }, { text: 'fox', width: 31.8 }, { text: 'jumps', width: 50.2 }, { text: 'over', width: 45.1 }, { text: 'the', width: 33.4 },
	{ text: 'lazy', width: 40.3 }, { text: 'dog', width: 32.7 }, { text: 'while', width: 56.5 }, { text: 'reader', width: 74.4 }, { text: 'watches', width: 74.4 }, { text: 'page', width: 45.6 }, { text: 'turn,', width: 43.4 },
	{ text: 'and', width: 34.7 }, { text: 'ship', width: 35.6 }, { text: 'leaves', width: 74.4 }, { text: 'harbour', width: 69.7 }, { text: 'in', width: 20.0 }, { text: 'morning…', width: 89.5 },
	{ text: 'Justified', width: 94.3 }, { text: 'lines', width: 58.5 }, { text: 'stretch', width: 70.6 }, { text: 'every', width: 57.8 }, { text: 'line', width: 49.5 }, { text: 'to', width: 19.1 }, { text: 'same', width: 48.0 },
	{ text: 'width', width: 48.7 }, { text: 'so', width: 18.8 }, { text: 'block', width: 55.1 }, { text: 'sits', width: 34.6 }, { text: 'even', width: 52.8 }, { text: 'at', width: 18.8 }, { text: 'right', width: 46.0 },
	{ text: 'edge,', width: 59.0 }, { text: 'ellipsis', width: 87.1 }, { text: 'marks', width: 53.2 }, { text: 'end', width: 39.2 }, { text: 'of', width: 22.5 }, { text: 'a', width: 9.4 }, { text: 'thought…', width: 80.9 },
	{ text: 'Selection', width: 107.4 }, { text: 'follows', width: 79.0 }, { text: 'words', width: 50.2 }, { text: 'exactly,', width: 81.3 }, { text: 'any', width: 30.4 }, { text: 'size,', width: 49.6 }, { text: 'from', width: 43.9 },
	{ text: 'first', width: 47.7 }, { text: 'word', width: 40.7 }, { text: 'last', width: 40.5 }, { text: 'one', width: 39.4 }, { text: 'on', width: 22.5 }, { text: 'next', width: 45.3 }
];

/** The minimum of a TrueType font the fixture needs: the em size, the glyph of a code and its advance width. */
interface TtfMetrics {
	unitsPerEm: number;
	glyphOf(code: number): number;
	advanceOf(glyph: number): number;
	fontBytes: string; // the whole font file as a latin1 string
}

/** Reads the few tables of a TrueType font the fixture needs (head, maxp, hhea, hmtx, cmap format 4). */
function readTtf(path: string): TtfMetrics {
	const buf = fs.readFileSync(path);
	const numTables = buf.readUInt16BE(4);
	const tables = new Map<string, { off: number; len: number }>();
	for (let i = 0; i < numTables; i++) {
		const at = 12 + 16 * i;
		tables.set(buf.toString('latin1', at, at + 4), { off: buf.readUInt32BE(at + 8), len: buf.readUInt32BE(at + 12) });
	}
	const need = (tag: string): { off: number; len: number } => {
		const t = tables.get(tag);
		if (!t) { throw new Error(`The font ${path} has no ${tag} table`); }
		return t;
	};
	const head = need('head'), maxp = need('maxp'), hhea = need('hhea'), hmtx = need('hmtx'), cmap = need('cmap');
	const unitsPerEm = buf.readUInt16BE(head.off + 18);
	const numGlyphs = buf.readUInt16BE(maxp.off + 4);
	const numHMetrics = buf.readUInt16BE(hhea.off + 34);
	// cmap: the first format 4 subtable of a Windows (platform 3) or Unicode (platform 0) encoding
	const cmapCount = buf.readUInt16BE(cmap.off + 2);
	let sub = -1;
	for (let i = 0; i < cmapCount; i++) {
		const at = cmap.off + 4 + 8 * i;
		const platform = buf.readUInt16BE(at), encoding = buf.readUInt16BE(at + 2);
		const format = buf.readUInt16BE(at + 8);
		if (format === 4 && (platform === 3 || platform === 0) && (platform !== 3 || encoding === 1)) { sub = at + 8; break; }
	}
	if (sub < 0) { throw new Error(`The font ${path} has no format 4 cmap subtable`); }
	const segCountX2 = buf.readUInt16BE(sub + 6);
	const endAt = sub + 14, startAt = endAt + 2 * segCountX2, deltaAt = startAt + 2 * segCountX2, rangeAt = deltaAt + 2 * segCountX2;
	const glyphOf = (code: number): number => {
		for (let i = 0; i < segCountX2; i++) {
			const start = buf.readUInt16BE(startAt + 2 * i);
			const end = buf.readUInt16BE(endAt + 2 * i);
			if (code >= start && code <= end) {
				const rangeOffset = buf.readUInt16BE(rangeAt + 2 * i);
				if (rangeOffset === 0) {
					return (code + buf.readUInt16BE(deltaAt + 2 * i)) & 0xFFFF;
				}
				const at = rangeAt + 2 * i + rangeOffset + 2 * (code - start);
				return at + 2 <= buf.length ? buf.readUInt16BE(at) : 0;
			}
		}
		return 0; // .notdef
	};
	const advanceOf = (glyph: number): number => buf.readUInt16BE(hmtx.off + 4 * Math.min(glyph, numHMetrics - 1, numGlyphs - 1));
	return { unitsPerEm, glyphOf, advanceOf, fontBytes: buf.toString('latin1') };
}

/** The extra codes of the fixture text beyond ASCII (WinAnsi): 133 is the ellipsis. */
const WINANSI_UNICODE: Record<number, number> = { 133: 0x2026 };

// The text of the fixture is written with the ellipsis character (U+2026); in the file it goes out as its WinAnsi
// code 133, so a latin1 write keeps one byte per character and the font (with /Encoding /WinAnsiEncoding) draws the
// same ellipsis the text holds.
const PDF_CHAR_OF: Record<number, string> = { 0x2026: '\u0085' };
const pdfChar = (ch: string): string => PDF_CHAR_OF[ch.charCodeAt(0)] ?? ch;

const esc = (s: string): string => [...s].map(pdfChar).join('').replace(/[\\()]/g, c => `\\${c}`);

/**
 * The two-page sample PDF and the layout it wrote. Page one holds a letter-spaced heading and three justified
 * paragraphs (the ellipsis is inside their text); page two holds two more justified paragraphs.
 */
export function justifiedBookPdf(chunks: PdfChunkWidth[] = []): PdfFixture {
	const ttf = readTtf(FONT_PATH);
	const widthOfChar = (ch: string, fontSize: number): number => {
		const code = ch.charCodeAt(0);
		const unicode = code < 128 ? code : (WINANSI_UNICODE[code] ?? code);
		const advance = ttf.advanceOf(ttf.glyphOf(unicode));
		return Math.round((advance * 1000 / ttf.unitsPerEm) * fontSize) / 1000;
	};
	const wordWidth = (word: string, fontSize: number): number =>
		Math.round([...word].reduce((sum, ch) => sum + widthOfChar(ch, fontSize), 0) * 100) / 100;
	const spaceWidth = (fontSize: number): number => widthOfChar(' ', fontSize);

	// the widths of the chunks when a check gave them: the chunk is drawn at exactly the width the table says (its text
	// stretched or shrunk to it), so the canvas and the transparent boxes over it carry the same widths
	const chunkWidth = (text: string, fontSize: number): number => {
		const given = chunks.find(c => c.text === text);
		return given ? Math.round(given.width * fontSize / 12 * 100) / 100 : wordWidth(text, fontSize);
	};
	const chunkGap = (fontSize: number): number => {
		const given = chunks.find(c => c.text === ' ');
		return given ? Math.round(given.width * fontSize / 12 * 100) / 100 : spaceWidth(fontSize);
	};

	// the /Widths array of the embedded font: codes 32..255, the real advance of Arial at 1000 units per em
	const widths: number[] = [];
	for (let code = 32; code <= 255; code++) {
		const unicode = code < 128 ? code : (WINANSI_UNICODE[code] ?? 0xFFFD);
		const advance = ttf.advanceOf(ttf.glyphOf(unicode));
		widths.push(Math.round(advance * 1000 / ttf.unitsPerEm) || 550);
	}

		const paragraphs1 = [
			'The quick brown fox jumps over the lazy dog while the reader watches the page turn, and the ship leaves the harbour in the morning…',
			'Justified lines stretch every line to the same width so the block sits even at the right edge, and the ellipsis marks the end of a thought…',
			'The selection follows the words exactly, at any size, from the first word of a line to the last one on the next line…'
		];
		const paragraphs2 = [
			'A second page keeps the same font and the same margins, so a check can scroll and still find the text where it expects it to be…',
			'The transparent layer sits over the page and carries the selection only, while the canvas below draws the words you read…'
		];

/** The chunks of one paragraph: its words and the spaces between them, each at the width the chunk table says. */
		const chunksOf = (paragraph: string): string[] => {
			const words = paragraph.split(/\s+/);
			const out: string[] = [];
			for (let i = 0; i < words.length; i++) {
				if (i > 0) { out.push(' '); }
				out.push(words[i]);
			}
			return out;
		};

		/** The content stream of one page: the heading (letter spaced) and the justified paragraphs below it. */
		const pageStream = (heading: string, paragraphs: string[]): { stream: string; layout: PdfPageLayout } => {
			const ops: string[] = [];
			const lines: PdfLine[] = [];
			let y = 720;
			// the letter-spaced heading: one Tj chunk per letter spaced out, so pdf.js gives each letter its own width
			const headWidth = Math.round((chunkWidth(heading, HEAD_FS) + HEAD_TC * Math.max(0, heading.length - 1)) * 100) / 100;
			const spaced = [...heading].join(' ');
			ops.push(`BT /F1 ${HEAD_FS} Tf ${HEAD_TC} Tc ${MARGIN} ${y} Td (${esc(spaced)}) Tj ET`);
			lines.push({ words: [{ word: heading, x: MARGIN, y, fontSize: HEAD_FS, tc: HEAD_TC, width: headWidth }], text: heading });
			y -= HEAD_FS + PARA_GAP;
			for (const paragraph of paragraphs) {
				// wrap the paragraph into lines of at most TEXT_W (the chunks at their widths, one space between them)
				const wrapped: string[][] = [[]];
				let used = 0;
				for (const chunk of chunksOf(paragraph)) {
					const last = wrapped[wrapped.length - 1];
					const add = last.length === 0 ? chunkWidth(chunk, FS) : used + chunkGap(FS) + chunkWidth(chunk, FS);
					if (add > TEXT_W && last.length > 0) {
						wrapped.push([chunk]);
						used = chunkWidth(chunk, FS);
					} else {
						last.push(chunk);
						used = add;
					}
				}
				for (let li = 0; li < wrapped.length; li++) {
					const line = wrapped[li];
					const lastLine = li === wrapped.length - 1;
					const sum = line.reduce((s, w) => s + chunkWidth(w, FS), 0);
					// a justified line stretches its chunk gaps so the chunks fill the text width exactly; the last line of
					// a paragraph keeps the normal space (a book does the same). The gap is never negative.
					const gaps = line.length > 1 ? Math.max(0, lastLine ? chunkGap(FS) : (TEXT_W - sum) / (line.length - 1)) : 0;
					const words: PdfWord[] = [];
					let x = MARGIN;
					for (let ci = 0; ci < line.length; ci++) {
						const chunk = line[ci];
						const width = chunkWidth(chunk, FS);
						ops.push(`BT /F1 ${FS} Tf ${Math.round(x * 100) / 100} ${y} Td (${esc(chunk)}) Tj ET`);
						words.push({ word: chunk, x: Math.round(x * 100) / 100, y, fontSize: FS, tc: 0, width });
						x += width + gaps;
					}
					lines.push({ words, text: line.map(c => c.trim()).join(' ') });
					y -= LH;
				}
				y -= PARA_GAP;
			}
			const whole = ops.join('\n');
			return { stream: `<< /Length ${whole.length} >>\nstream\n${whole}\nendstream`, layout: { lines } };
		};

	const p1 = pageStream('WIDE LETTER SPACING', paragraphs1);
	const p2 = pageStream('PAGE TWO OF THE BOOK', paragraphs2);

	// the objects in their order: catalog, pages, font, font descriptor, font file, then a page and its stream each
	const objs = [
		'<< /Type /Catalog /Pages 2 0 R >>',
		`<< /Type /Pages /Count 2 /Kids [6 0 R 8 0 R] >>`,
		`<< /Type /Font /Subtype /TrueType /BaseFont /ArialEmbed /FirstChar 32 /LastChar 255 /Encoding /WinAnsiEncoding /Widths [${widths.join(' ')}] /FontDescriptor 4 0 R >>`,
		'<< /Type /FontDescriptor /FontName /ArialEmbed /Flags 32 /FontBBox [-80 -220 1100 920] /ItalicAngle 0 /Ascent 905 /Descent -210 /CapHeight 716 /StemV 80 /FontFile2 5 0 R >>',
		`<< /Length ${ttf.fontBytes.length} >>\nstream\n${ttf.fontBytes}\nendstream`,
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 7 0 R >>',
		p1.stream,
		'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents 9 0 R >>',
		p2.stream
	];
	const head = '%PDF-1.4\n';
	const body = objs.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('');
	// the xref offsets: the byte position of every object (the file is written as latin1, so characters are bytes)
	let offsets = '';
	let at = head.length;
	for (let i = 0; i < objs.length; i++) {
		offsets += `${String(at).padStart(10, '0')} 00000 n \n`;
		at += `${i + 1} 0 obj\n${objs[i]}\nendobj\n`.length;
	}
	const xref = `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets}`;
	const pdf = `${head}${body}${xref}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${head.length + body.length}\n%%EOF\n`;
	return { pdf, pages: [p1.layout, p2.layout] };
}