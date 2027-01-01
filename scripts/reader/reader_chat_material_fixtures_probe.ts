/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/
// A short probe of the two PDF fixtures of scripts/reader/reader_chat_material_check.ts: it writes them and reads them
// back with the Reader's own pdfjs bundle, so a broken fixture is found here instead of in a four-minute app run.
//   node scripts/reader/reader_chat_material_fixtures_probe.ts
// It is a check script, not product code: nothing here is imported by the Reader itself.
import fs from 'node:fs';
import { createRequire } from 'node:module';

const { bookPdf, scannedPdf } = await import('./reader_chat_material_fixtures.ts');

for (const [name, text, pages] of [['book.pdf', bookPdf(40), 40], ['scan.pdf', scannedPdf(3), 3]] as const) {
	fs.writeFileSync(`/tmp/reader-material-${name}`, text, 'utf8');
	const bytes = Buffer.byteLength(text, 'utf8');
	console.log(`${name}: ${bytes} bytes, ${pages} pages expected`);
}

// the offsets of the xref table must point at the objects they name
const check = (name: string, text: string): void => {
	const at = Number(/startxref\n(\d+)\n%%EOF/.exec(text)?.[1]);
	const tail = text.slice(at, at + 4000); // the whole xref table and the trailer: /Size sits behind the entries
	console.log(`${name}: startxref ${at} -> "${tail.slice(0, 12).replace(/\n/g, ' ')}"`);
	const size = Number(/\/Size (\d+)/.exec(tail)?.[1]);
	const entries = [...text.matchAll(/^(\d{10}) 00000 n $/gm)].map(m => Number(m[1]));
	console.log(`${name}: ${entries.length} objects in the table, /Size ${size}, all offsets inside the file: ${entries.every(o => o > 0 && o < text.length)}`);
	for (const i of [1, 10].filter(n => n <= entries.length)) {
		const off = entries[i - 1];
		if (!off) { console.log(`${name}: object ${i} has no offset`); continue; }
		console.log(`${name}: object ${i} starts with "${text.slice(off, off + 40).replace(/\n/g, ' ')}"`);
	}
};
check('book.pdf', bookPdf(40));
check('scan.pdf', scannedPdf(3));

// the material code reads a PDF the same way the document view does: page texts, and no text for a page with none
interface IMaterialPage { readonly units: readonly (string | undefined)[]; readonly noText: boolean }
interface IMaterialContext { readonly label: string; readonly promptText: string; readonly notice?: string }
type IMaterialFileOf = (name: string, bytes: Uint8Array, kind: string, load: (b: Uint8Array) => Promise<unknown>) => Promise<IMaterialPage>;
type IMaterialContextOf = (file: IMaterialPage, name: string, kind: string, pos: Record<string, unknown>) => IMaterialContext;
const { materialFileOf, materialContextOf } = await import('../../out/vs/workbench/contrib/reader/browser/readerMaterial.js') as {
	materialFileOf: IMaterialFileOf; materialContextOf: IMaterialContextOf;
};

/** Opens the bytes a PDF with the Reader's own pdfjs bundle (the bundle the document view loads in the window). Node has
 *  no window, so the bundle is required straight from `out/` instead of going through `pdfjsLoader.ts` (which needs a
 *  window to build its script URL); the page texts come out of the same parser the Reader shows. The bundle puts the
 *  library on `globalThis.pdfjsLib` (that is also what the page reads it from). */
const require = createRequire(import.meta.url);
require('../../out/vs/workbench/contrib/reader/browser/media/pdf.worker.min.js'); // the worker bundle sets globalThis.pdfjsWorker
require('../../out/vs/workbench/contrib/reader/browser/media/pdf.min.js');
interface IGlobalWithPdfJs extends globalThis.constructor { pdfjsLib?: { getDocument(p: { data: Uint8Array; isEvalSupported?: boolean }): { promise: Promise<unknown> }; GlobalWorkerOptions?: { workerSrc?: string } } }
const pdfjs = (globalThis as IGlobalWithPdfJs).pdfjsLib!;
if (pdfjs.GlobalWorkerOptions) { pdfjs.GlobalWorkerOptions.workerSrc = require.resolve('../../out/vs/workbench/contrib/reader/browser/media/pdf.worker.min.js'); }
const load = async (bytes: Uint8Array): Promise<unknown> => pdfjs.getDocument({ data: new Uint8Array(bytes), isEvalSupported: false }).promise;

const book = (await materialFileOf('book.pdf', fs.readFileSync('/tmp/reader-material-book.pdf'), 'pdf', load)) as IMaterialPage;
console.log(`book.pdf: ${book.units.length} pages, noText=${book.noText}`);
console.log(`  page 5 text: "${(book.units[4] ?? '').slice(0, 70)}"`);
console.log(`  page 30 has "insurance": ${/insurance/i.test(book.units[29] ?? '')}, page 4 has it: ${/insurance/i.test(book.units[3] ?? '')}`);
console.log(`  material of page 5: ${materialContextOf(book, 'book.pdf', 'pdf', { fileName: 'book.pdf', page: 5 }).promptText.split('\n').slice(0, 3).join(' | ')}`);

const scan = (await materialFileOf('scan.pdf', fs.readFileSync('/tmp/reader-material-scan.pdf'), 'pdf', load)) as IMaterialPage;
console.log(`scan.pdf: ${scan.units.length} pages, noText=${scan.noText} (a scanned document must be true)`);
console.log(`  notice: ${materialContextOf(scan, 'scan.pdf', 'pdf', { page: 3 }).notice}`);
console.log(`  label: ${materialContextOf(scan, 'scan.pdf', 'pdf', { page: 3 }).label}`);
