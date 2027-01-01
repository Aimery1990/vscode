/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// The two sample PDFs of scripts/reader/reader_chat_material_check.ts, in a file of their own so a short probe can read
// them without starting the app (scripts/reader/reader_chat_material_fixtures_probe.ts). They are fixtures of a check,
// not product code: `book.pdf` is a 40-page book whose every page has its own text and only page 30 holds the word
// "insurance"; `scan.pdf` is a document whose pages are pictures only, so it has no text for the AI to read.
// A PDF here is plain text (ASCII): `pdfOf` keeps the xref offsets in bytes and every stream the byte count it declares.

/** One text line of one PDF page, so a check can tell which page the model got. */
export const pageLine = (n: number): string => `MARK-BOOK-PAGE-${n} The chapter of page ${n} talks about topic ${n}.`;

/** A small PDF of the objects given, in the right order (catalog, pages, font, then a page and its content stream for
 *  each page). */
export const pdfOf = (objects: readonly string[]): string => {
	const head = '%PDF-1.4\n';
	const body = objects.map((o, i) => `${i + 1} 0 obj\n${o}\nendobj\n`).join('');
	let offsets = '';
	let at = head.length;
	for (let i = 0; i < objects.length; i++) { offsets += `${String(at).padStart(10, '0')} 00000 n \n`; at += `${i + 1} 0 obj\n${objects[i]}\nendobj\n`.length; }
	const xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets}`;
	return `${head}${body}${xref}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${head.length + body.length}\n%%EOF\n`;
};

/** One content stream: the lines of a page, each one line lower than the last (the text in its own parentheses, the
 *  "move down" operator between them). */
export const textStream = (lines: readonly string[]): string => {
	const show = lines.map(l => `(${l}) Tj 0 -22 Td`).join(' ');
	const whole = `BT /F1 12 Tf 60 720 Td ${show} ET`;
	return `<< /Length ${whole.length} >>\nstream\n${whole}\nendstream`;
};

/** A book of `pages` pages: every page its own text, only page 30 holds the word "insurance". */
export const bookPdf = (pages: number): string => {
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${4 + i * 2} 0 R`).join(' ')}] >>`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
	for (let i = 1; i <= pages; i++) {
		const lines = [pageLine(i), `Line 2 of page ${i}: the ship leaves the harbour in the morning.`];
		if (i === 30) { lines.push('Insurance covers the voyage and the cargo of this book.'); }
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${3 + i * 2} 0 R >>`, textStream(lines));
	}
	return pdfOf(objs);
};

/** A scanned document: every page one grey picture drawn over the whole page, no font and no text at all. */
export const scannedPdf = (pages: number): string => {
	const pixels = 16;
	const data = Buffer.alloc(pixels * pixels);
	for (let i = 0; i < pixels * pixels; i++) { data[i] = 60 + (i % 60); } // grey values that stay ASCII: the file is written as text
	const objs = ['<< /Type /Catalog /Pages 2 0 R >>', `<< /Type /Pages /Count ${pages} /Kids [${Array.from({ length: pages }, (_, i) => `${6 + i * 2} 0 R`).join(' ')}] >>`,
		`<< /Type /XObject /Subtype /Image /Width ${pixels} /Height ${pixels} /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${data.length} >>\nstream\n${data.toString('latin1')}\nendstream`];
	for (let i = 1; i <= pages; i++) {
		const show = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
		objs.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 3 0 R >> >> /Contents ${4 + i * 2} 0 R >>`,
			`<< /Length ${show.length} >>\nstream\n${show}\nendstream`);
	}
	return pdfOf(objs);
};