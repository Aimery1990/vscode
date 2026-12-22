/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IQuizQuestion, formatLocalTime } from '../common/quizComponent.js';
import { buildQuizPaperHtml, IQuizExportMedia, QUIZ_EXPORT_MAX_EMBED_BYTES, QuizExportFormat, quizExportFileName, quizPaperMediaFiles } from '../common/quizExport.js';
import { IQuizEnv, mimeOf, readQuizMedia } from './quizEngine.js';

/*
 * Quiz download (CI-225): reads the media of the questions, builds the exam paper (common/quizExport.ts), asks where to
 * save it (native Save dialog) and writes the HTML file, or the PDF printed from the same HTML by the desktop app.
 */

export type QuizPdfPrinter = (html: string, pageSize: 'A4' | 'Letter') => Promise<Uint8Array>;
let pdfPrinter: QuizPdfPrinter | undefined;

/** The desktop app registers how a page is printed to PDF (electron-browser/quizPdf.contribution.ts). */
export function registerQuizPdfPrinter(printer: QuizPdfPrinter | undefined): void {
	pdfPrinter = printer;
}

export function canDownloadQuizPdf(): boolean {
	return !!pdfPrinter;
}

/** Letter in the US and Canada, A4 elsewhere. */
function pageSizeForLocale(): 'A4' | 'Letter' {
	const lang = typeof navigator !== 'undefined' ? navigator.language || '' : '';
	return /^(en|es|fr)-(US|CA|MX)$/i.test(lang) ? 'Letter' : 'A4';
}

export interface IQuizDownloadRequest {
	readonly title: string;
	readonly format: QuizExportFormat;
	readonly includeAnswers: boolean;
	readonly questions: readonly IQuizQuestion[];
}

/** Error with a plain sentence and the original error ("<sentence> Original error: <raw>"). */
function fail(sentence: string, e: unknown): Error {
	return new Error(`${sentence} Original error: ${(e as Error)?.message ?? String(e)}`);
}

/** Builds the paper (HTML text). Exported for the tests of the view. */
export async function buildQuizPaper(env: IQuizEnv, req: IQuizDownloadRequest, now = Date.now()): Promise<string> {
	const media = new Map<string, IQuizExportMedia>();
	for (const { file, kind } of quizPaperMediaFiles(req.questions, req.format, req.includeAnswers)) {
		const bytes = await readQuizMedia(env, file).catch(() => undefined);
		if (!bytes) {
			media.set(file, { missing: true });
		} else if (kind !== 'image' && bytes.byteLength > QUIZ_EXPORT_MAX_EMBED_BYTES) {
			media.set(file, { tooLarge: true, bytes: bytes.byteLength });
		} else {
			media.set(file, { bytes: bytes.byteLength, dataUrl: `data:${mimeOf(file)};base64,${encodeBase64(VSBuffer.wrap(bytes))}` });
		}
	}
	return buildQuizPaperHtml(req.questions, {
		title: req.title,
		date: formatLocalTime(new Date(now).toISOString()).slice(0, 10),
		includeAnswers: req.includeAnswers,
		format: req.format,
		media
	});
}

/**
 * Asks where to save, builds and writes the file. Returns the saved file, or undefined when the user cancelled the
 * Save dialog. Throws an Error whose message is "<plain sentence> Original error: <raw>".
 */
export async function downloadQuiz(env: IQuizEnv, req: IQuizDownloadRequest): Promise<URI | undefined> {
	const dialogs = env.fileDialogService;
	if (!dialogs) {
		throw new Error('Saving files is not available here.');
	}
	if (req.format === 'pdf' && !pdfPrinter) {
		throw new Error('PDF is only available in the desktop app. Choose HTML instead.');
	}
	const name = quizExportFileName(req.title, req.format);
	let defaultUri: URI | undefined;
	try {
		const folder = await dialogs.defaultFilePath();
		defaultUri = folder ? joinPath(folder, name) : undefined;
	} catch {
		defaultUri = undefined;
	}
	const target = await dialogs.showSaveDialog({
		title: `Download quiz as ${req.format.toUpperCase()}`,
		defaultUri: defaultUri ?? URI.file(name),
		filters: [req.format === 'pdf' ? { name: 'PDF', extensions: ['pdf'] } : { name: 'Web page (HTML)', extensions: ['html', 'htm'] }]
	});
	if (!target) {
		return undefined;
	}
	let html: string;
	try {
		html = await buildQuizPaper(env, req);
	} catch (e) {
		throw fail('Could not read the questions and their media.', e);
	}
	let data: VSBuffer;
	if (req.format === 'pdf') {
		try {
			data = VSBuffer.wrap(await pdfPrinter!(html, pageSizeForLocale()));
		} catch (e) {
			throw fail('Could not make the PDF.', e);
		}
	} else {
		data = VSBuffer.fromString(html);
	}
	try {
		await env.fileService.writeFile(target, data);
	} catch (e) {
		throw fail(`Could not save the file ${target.fsPath}.`, e);
	}
	return target;
}
