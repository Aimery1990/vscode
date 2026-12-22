/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * Quiz material readers (CI-220): the text of PDF and Word (.docx) files, without new dependencies. The app had no
 * PDF text extraction (only the pdf.js viewer of media-preview), so this is a small reader:
 * - PDF: objects (also inside object streams), pages in the order of the page tree, FlateDecode content streams, text
 *   of Tj / TJ / ' / " (single-byte fonts; a page whose font maps characters with a CID table may come out empty or
 *   garbled - the caller says so), and the JPEG images (DCTDecode) of each page.
 * - DOCX: word/document.xml from the zip, paragraphs as lines.
 * Decompression is passed in (`inflate`: zlib data, `inflateRaw`: raw deflate), so this file has no DOM.
 */

export type Inflate = (data: Uint8Array) => Promise<Uint8Array>;

export interface IPdfPage {
	readonly page: number;
	readonly text: string;
	readonly images: readonly { readonly bytes: Uint8Array; readonly ext: 'jpg' }[];
}

function latin1(bytes: Uint8Array): string {
	let s = '';
	const step = 8192;
	for (let i = 0; i < bytes.length; i += step) {
		s += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + step)));
	}
	return s;
}

interface IPdfObject {
	readonly dict: string;
	readonly stream?: Uint8Array;
}

function refOf(dict: string, key: string): number | undefined {
	const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(dict);
	return m ? Number(m[1]) : undefined;
}

function refsOf(dict: string, key: string): number[] {
	const arr = new RegExp(`/${key}\\s*\\[([^\\]]*)\\]`).exec(dict);
	if (arr) {
		return [...arr[1].matchAll(/(\d+)\s+\d+\s+R/g)].map(m => Number(m[1]));
	}
	const one = refOf(dict, key);
	return one !== undefined ? [one] : [];
}

/** The text of a `<<...>>` dictionary value (`/Key << ... >>`), balanced. */
function subDict(dict: string, key: string): string | undefined {
	const at = dict.search(new RegExp(`/${key}\\s*<<`));
	if (at < 0) {
		return undefined;
	}
	let i = dict.indexOf('<<', at);
	const start = i;
	let depth = 0;
	for (; i < dict.length - 1; i++) {
		if (dict[i] === '<' && dict[i + 1] === '<') { depth++; i++; } else if (dict[i] === '>' && dict[i + 1] === '>') {
			depth--;
			i++;
			if (depth === 0) {
				return dict.slice(start, i + 1);
			}
		}
	}
	return undefined;
}

async function decodeStream(obj: IPdfObject, inflate: Inflate): Promise<Uint8Array | undefined> {
	if (!obj.stream) {
		return undefined;
	}
	if (/\/Filter\s*(\[\s*)?\/FlateDecode/.test(obj.dict)) {
		try {
			return await inflate(obj.stream);
		} catch {
			return undefined;
		}
	}
	return /\/Filter/.test(obj.dict) ? undefined : obj.stream;
}

async function readObjects(bytes: Uint8Array, inflate: Inflate): Promise<{ objects: Map<number, IPdfObject>; text: string }> {
	const text = latin1(bytes);
	const objects = new Map<number, IPdfObject>();
	const re = /(\d+)\s+(\d+)\s+obj\b/g;
	let m: RegExpExecArray | null;
	while ((m = re.exec(text))) {
		const bodyStart = m.index + m[0].length;
		const end = text.indexOf('endobj', bodyStart);
		if (end < 0) {
			break;
		}
		const body = text.slice(bodyStart, end);
		const sIdx = body.indexOf('stream');
		let dict = body;
		let stream: Uint8Array | undefined;
		if (sIdx >= 0 && body.slice(0, sIdx).includes('<<')) {
			dict = body.slice(0, sIdx);
			let dataStart = bodyStart + sIdx + 6;
			if (text[dataStart] === '\r') { dataStart++; }
			if (text[dataStart] === '\n') { dataStart++; }
			let dataEnd = text.indexOf('endstream', dataStart);
			if (dataEnd < 0) {
				dataEnd = end;
			}
			const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
			if (len && dataStart + Number(len[1]) <= dataEnd) {
				dataEnd = dataStart + Number(len[1]);
			} else {
				while (dataEnd > dataStart && (text[dataEnd - 1] === '\n' || text[dataEnd - 1] === '\r')) { dataEnd--; }
			}
			stream = bytes.subarray(dataStart, dataEnd);
		}
		objects.set(Number(m[1]), { dict, stream });
		re.lastIndex = end + 6;
	}
	// objects inside object streams (/Type /ObjStm)
	for (const obj of [...objects.values()]) {
		if (!/\/Type\s*\/ObjStm/.test(obj.dict)) {
			continue;
		}
		const data = await decodeStream(obj, inflate);
		const first = /\/First\s+(\d+)/.exec(obj.dict);
		if (!data || !first) {
			continue;
		}
		const s = latin1(data);
		const head = s.slice(0, Number(first[1])).trim().split(/\s+/).map(Number);
		for (let i = 0; i + 1 < head.length; i += 2) {
			const from = Number(first[1]) + head[i + 1];
			const to = i + 3 < head.length ? Number(first[1]) + head[i + 3] : s.length;
			if (!objects.has(head[i])) {
				objects.set(head[i], { dict: s.slice(from, to) });
			}
		}
	}
	return { objects, text };
}

function pageOrder(objects: Map<number, IPdfObject>, fileText: string): number[] {
	const isPage = (n: number) => /\/Type\s*\/Page(?![a-zA-Z])/.test(objects.get(n)?.dict ?? '');
	let root = refOf(fileText.slice(fileText.lastIndexOf('trailer') >= 0 ? fileText.lastIndexOf('trailer') : 0), 'Root');
	if (root === undefined) {
		for (const o of objects.values()) {
			if (/\/Type\s*\/XRef/.test(o.dict)) {
				root = refOf(o.dict, 'Root');
			}
		}
	}
	const pagesRoot = root !== undefined ? refOf(objects.get(root)?.dict ?? '', 'Pages') : undefined;
	const out: number[] = [];
	const seen = new Set<number>();
	const walk = (n: number) => {
		if (seen.has(n)) {
			return;
		}
		seen.add(n);
		if (isPage(n)) {
			out.push(n);
			return;
		}
		for (const kid of refsOf(objects.get(n)?.dict ?? '', 'Kids')) {
			walk(kid);
		}
	};
	if (pagesRoot !== undefined) {
		walk(pagesRoot);
	}
	if (!out.length) {
		return [...objects.keys()].filter(isPage).sort((a, b) => a - b);
	}
	return out;
}

function decodePdfString(raw: string): string {
	let out = '';
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch !== '\\') {
			out += ch;
			continue;
		}
		const n = raw[++i];
		if (n === undefined) {
			break;
		}
		if (n === 'n') { out += '\n'; } else if (n === 'r') { out += '\r'; } else if (n === 't') { out += '\t'; } else if (n === 'b' || n === 'f') { /* skip */ } else if (/[0-7]/.test(n)) {
			let oct = n;
			while (oct.length < 3 && /[0-7]/.test(raw[i + 1] ?? '')) { oct += raw[++i]; }
			out += String.fromCharCode(parseInt(oct, 8));
		} else if (n === '\r' || n === '\n') { /* line continuation */ } else { out += n; }
	}
	return out;
}

function hexString(raw: string): string {
	const h = raw.replace(/\s/g, '');
	let out = '';
	for (let i = 0; i < h.length; i += 2) {
		out += String.fromCharCode(parseInt((h[i] + (h[i + 1] ?? '0')), 16));
	}
	return out;
}

/** The text of one content stream. */
export function textOfContentStream(s: string): string {
	let out = '';
	const operands: (string | number | (string | number)[])[] = [];
	let i = 0;
	const readString = (): string => {
		let depth = 1;
		let buf = '';
		i++;
		for (; i < s.length; i++) {
			const ch = s[i];
			if (ch === '\\') { buf += ch + (s[i + 1] ?? ''); i++; continue; }
			if (ch === '(') { depth++; } else if (ch === ')' && --depth === 0) { i++; break; }
			buf += ch;
		}
		return decodePdfString(buf);
	};
	const newline = () => { if (out && !out.endsWith('\n')) { out += '\n'; } };
	while (i < s.length) {
		const ch = s[i];
		if (/\s/.test(ch)) { i++; continue; }
		if (ch === '%') { while (i < s.length && s[i] !== '\n') { i++; } continue; }
		if (ch === '(') { operands.push(readString()); continue; }
		if (ch === '<' && s[i + 1] !== '<') {
			const end = s.indexOf('>', i);
			operands.push(hexString(s.slice(i + 1, end < 0 ? s.length : end)));
			i = end < 0 ? s.length : end + 1;
			continue;
		}
		if (ch === '[') {
			const arr: (string | number)[] = [];
			i++;
			while (i < s.length && s[i] !== ']') {
				if (s[i] === '(') { arr.push(readString()); continue; }
				if (s[i] === '<') {
					const end = s.indexOf('>', i);
					arr.push(hexString(s.slice(i + 1, end)));
					i = end + 1;
					continue;
				}
				const nm = /^-?\d*\.?\d+/.exec(s.slice(i, i + 32));
				if (nm) { arr.push(Number(nm[0])); i += nm[0].length; continue; }
				i++;
			}
			i++;
			operands.push(arr);
			continue;
		}
		const tok = /^[^\s()<>[\]{}/%]+|^\/[^\s()<>[\]{}/%]*|^<<|^>>|^[{}]/.exec(s.slice(i, i + 64));
		const word = tok ? tok[0] : s[i];
		i += word.length || 1;
		if (/^-?\d*\.?\d+$/.test(word)) {
			operands.push(Number(word));
			continue;
		}
		if (word.startsWith('/') || word === '<<' || word === '>>') {
			operands.push(word);
			continue;
		}
		switch (word) {
			case 'Tj': out += String(operands[operands.length - 1] ?? ''); break;
			case '\'': newline(); out += String(operands[operands.length - 1] ?? ''); break;
			case '"': newline(); out += String(operands[operands.length - 1] ?? ''); break;
			case 'TJ': {
				const arr = operands[operands.length - 1];
				if (Array.isArray(arr)) {
					for (const p of arr) {
						if (typeof p === 'string') { out += p; } else if (p < -200 && !out.endsWith(' ')) { out += ' '; }
					}
				}
				break;
			}
			case 'T*': newline(); break;
			case 'Td': case 'TD': {
				const ty = operands[operands.length - 1];
				if (typeof ty === 'number' && ty !== 0) { newline(); } else if (out && !/\s$/.test(out)) { out += ' '; }
				break;
			}
			case 'ET': newline(); break;
		}
		operands.length = 0;
	}
	return out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Pages (text and JPEG images) of a PDF. Throws when the file is not a PDF. */
export async function readPdf(bytes: Uint8Array, inflate: Inflate): Promise<IPdfPage[]> {
	if (latin1(bytes.subarray(0, 5)) !== '%PDF-') {
		throw new Error('This file is not a PDF.');
	}
	const { objects, text } = await readObjects(bytes, inflate);
	const pages: IPdfPage[] = [];
	let n = 0;
	for (const pageNum of pageOrder(objects, text)) {
		n++;
		const dict = objects.get(pageNum)?.dict ?? '';
		let pageText = '';
		for (const c of refsOf(dict, 'Contents')) {
			const obj = objects.get(c);
			const data = obj ? await decodeStream(obj, inflate) : undefined;
			if (data) {
				pageText += `${textOfContentStream(latin1(data))}\n`;
			}
		}
		// images: /Resources (inline or a reference) -> /XObject (inline or a reference) -> image objects
		const resRef = refOf(dict, 'Resources');
		const res = resRef !== undefined ? objects.get(resRef)?.dict ?? '' : subDict(dict, 'Resources') ?? '';
		const xoRef = refOf(res, 'XObject');
		const xo = xoRef !== undefined ? objects.get(xoRef)?.dict ?? '' : subDict(res, 'XObject') ?? '';
		const images: { bytes: Uint8Array; ext: 'jpg' }[] = [];
		for (const m of xo.matchAll(/\/[^\s/<>[\]]+\s+(\d+)\s+\d+\s+R/g)) {
			const img = objects.get(Number(m[1]));
			if (img?.stream && /\/Subtype\s*\/Image/.test(img.dict) && /\/Filter\s*(\[\s*)?\/DCTDecode/.test(img.dict)) {
				images.push({ bytes: img.stream, ext: 'jpg' });
			}
		}
		pages.push({ page: n, text: pageText.trim(), images });
	}
	return pages;
}

function u16(b: Uint8Array, o: number): number { return b[o] | (b[o + 1] << 8); }
function u32(b: Uint8Array, o: number): number { return (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0; }

/** One file of a zip archive (stored or deflated), found through the central directory. */
export async function readZipEntry(zip: Uint8Array, name: string, inflateRaw: Inflate): Promise<Uint8Array | undefined> {
	let eocd = -1;
	for (let i = zip.length - 22; i >= Math.max(0, zip.length - 65557); i--) {
		if (u32(zip, i) === 0x06054b50) { eocd = i; break; }
	}
	if (eocd < 0) {
		throw new Error('This file is not a zip archive.');
	}
	let p = u32(zip, eocd + 16);
	const count = u16(zip, eocd + 10);
	for (let k = 0; k < count && u32(zip, p) === 0x02014b50; k++) {
		const method = u16(zip, p + 10);
		const compSize = u32(zip, p + 20);
		const nameLen = u16(zip, p + 28);
		const extraLen = u16(zip, p + 30);
		const commentLen = u16(zip, p + 32);
		const local = u32(zip, p + 42);
		const entryName = latin1(zip.subarray(p + 46, p + 46 + nameLen));
		if (entryName === name) {
			const dataStart = local + 30 + u16(zip, local + 26) + u16(zip, local + 28);
			const data = zip.subarray(dataStart, dataStart + compSize);
			return method === 0 ? data : await inflateRaw(data);
		}
		p += 46 + nameLen + extraLen + commentLen;
	}
	return undefined;
}

function decodeXmlEntities(s: string): string {
	return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&amp;/g, '&');
}

/** The text of a Word .docx file: one line per paragraph. */
export async function readDocxText(bytes: Uint8Array, inflateRaw: Inflate): Promise<string> {
	const xmlBytes = await readZipEntry(bytes, 'word/document.xml', inflateRaw);
	if (!xmlBytes) {
		throw new Error('This .docx file has no word/document.xml.');
	}
	const xml = new TextDecoder('utf-8').decode(xmlBytes);
	return xml.split(/<\/w:p>/).map(p => decodeXmlEntities(p.replace(/<w:tab\/>/g, '\t').replace(/<w:br\/>/g, '\n').replace(/<[^>]+>/g, ''))).map(l => l.trimEnd()).filter((l, i, all) => l || (i > 0 && all[i - 1])).join('\n').trim();
}
