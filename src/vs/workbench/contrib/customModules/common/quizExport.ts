/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * Quiz download (CI-225): the printable exam paper of a question set as ONE self-contained HTML page (the HTML file the
 * user saves, and the page printed to PDF). Pure functions only (no DOM, no services).
 *
 * - Always light (its own colors, color-scheme light), whatever the app theme.
 * - No external requests: media are embedded as data: URLs and a Content-Security-Policy allows nothing else.
 * - Answers (right options, accepted blanks, the right order, the reference answer / key points, explanations, sources,
 *   audio transcripts) are only written in the "Answer key" section at the end, and only when includeAnswers is on.
 */

import { contentMedia, IQuizQuestion, QUIZ_TYPE_LABELS, QuizContent, QuizContentPart, formatSeconds, questionPoints, matchRightItems, shuffledFor } from './quizComponent.js';

export type QuizExportFormat = 'pdf' | 'html';

/** Audio / video larger than this are not put into the HTML file (a note names them instead). */
export const QUIZ_EXPORT_MAX_EMBED_BYTES = 10 * 1024 * 1024;

/** A media file of the questions, read for the paper. */
export interface IQuizExportMedia {
	/** data: URL of the file (absent: missing or too large). */
	readonly dataUrl?: string;
	readonly bytes?: number;
	readonly missing?: boolean;
	readonly tooLarge?: boolean;
}

export interface IQuizPaperOptions {
	readonly title: string;
	/** Shown as "Date: ..." (already formatted). */
	readonly date: string;
	readonly includeAnswers: boolean;
	/** pdf: audio / video become a short note (a PDF cannot play them). */
	readonly format: QuizExportFormat;
	/** Media by file name (relative to the ticket's attachments). */
	readonly media?: ReadonlyMap<string, IQuizExportMedia>;
}

type MediaPart = Exclude<QuizContentPart, { type: 'text' }>;

const BLANK_RE = /_{3,}/;

export function escapeHtml(s: string): string {
	return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** "A", "B", ... "Z", "AA", ... */
export function optionLetter(i: number): string {
	let n = i;
	let s = '';
	do {
		s = String.fromCharCode(65 + (n % 26)) + s;
		n = Math.floor(n / 26) - 1;
	} while (n >= 0);
	return s;
}

/** A file name for the save dialog: "<title>.pdf" without characters that file systems refuse. */
export function quizExportFileName(title: string, format: QuizExportFormat): string {
	const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').slice(0, 120).trim() || 'Quiz';
	return `${base}.${format}`;
}

/** The media parts the paper shows (answers only when they are included). */
function paperContents(q: IQuizQuestion, includeAnswers: boolean): QuizContent[] {
	const out: QuizContent[] = [q.stem, ...(q.options ?? []).map(o => o.content), ...(q.items ?? []).map(i => i.content), ...(q.pairs ?? []).flatMap(p => [p.left, p.right]), ...(q.extras ?? []).map(x => x.content)];
	if (includeAnswers) {
		out.push(q.reference ?? [], q.explanation ?? []);
	}
	return out;
}

/**
 * The media files the paper needs read (each once): images always; audio / video only for HTML (a PDF only names them).
 */
export function quizPaperMediaFiles(questions: readonly IQuizQuestion[], format: QuizExportFormat, includeAnswers: boolean): { file: string; kind: MediaPart['type'] }[] {
	const seen = new Map<string, MediaPart['type']>();
	for (const q of questions) {
		for (const c of paperContents(q, includeAnswers)) {
			for (const m of contentMedia(c)) {
				if ((m.type === 'image' || format === 'html') && !seen.has(m.file)) {
					seen.set(m.file, m.type);
				}
			}
		}
	}
	return [...seen].map(([file, kind]) => ({ file, kind }));
}

function sizeText(bytes: number | undefined): string {
	if (!bytes) {
		return '';
	}
	return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function rangeText(p: { start?: number; end?: number }): string {
	return p.start !== undefined || p.end !== undefined ? ` (${formatSeconds(p.start ?? 0)}-${p.end !== undefined ? formatSeconds(p.end) : 'end'})` : '';
}

function renderMedia(p: MediaPart, o: IQuizPaperOptions): string {
	const m = o.media?.get(p.file);
	const name = escapeHtml(p.file);
	if (p.type === 'image') {
		if (m?.dataUrl) {
			return `<figure class="media media-image"><img src="${escapeHtml(m.dataUrl)}" alt="${escapeHtml(p.alt || p.file)}"></figure>`;
		}
		return `<div class="media-note">Image ${name} is missing from the ticket's attachments.</div>`;
	}
	const label = p.type === 'audio' ? 'Audio' : 'Video';
	const range = rangeText(p);
	if (o.format === 'pdf') {
		return `<div class="media-note">${label}: ${name}${range}. Play it in AnyAgent or in the HTML download.</div>`;
	}
	if (m?.dataUrl) {
		const tag = p.type === 'audio' ? 'audio' : 'video';
		const frag = p.start !== undefined || p.end !== undefined ? `#t=${p.start ?? 0}${p.end !== undefined ? `,${p.end}` : ''}` : '';
		return `<figure class="media media-${tag}"><${tag} controls preload="metadata" src="${escapeHtml(m.dataUrl + frag)}"></${tag}><figcaption>${label}: ${name}${range}</figcaption></figure>`;
	}
	if (m?.tooLarge) {
		return `<div class="media-note">${label}: ${name}${range}. The file (${sizeText(m.bytes)}) is too large to put in this page; it is in the ticket's attachments.</div>`;
	}
	return `<div class="media-note">${label}: ${name}${range}. The file is missing from the ticket's attachments.</div>`;
}

/** A content list; `blanks` turns each "___" into a numbered answer line. */
function renderContent(content: QuizContent | undefined, o: IQuizPaperOptions, blanks?: { n: number }): string {
	const out: string[] = [];
	for (const part of content ?? []) {
		if (part.type === 'text') {
			let html: string;
			if (blanks) {
				html = part.text.split(new RegExp(BLANK_RE.source, 'g')).map(escapeHtml).reduce((acc, piece, i) => i === 0 ? piece : `${acc}<span class="blank"><span class="blank-n">(${++blanks.n})</span></span>${piece}`, '');
			} else {
				html = escapeHtml(part.text);
			}
			out.push(`<div class="text">${html}</div>`);
		} else {
			out.push(renderMedia(part, o));
		}
	}
	return out.join('');
}

function inlineText(content: QuizContent | undefined, o: IQuizPaperOptions): string {
	return renderContent(content, o);
}

function questionHtml(q: IQuizQuestion, index: number, o: IQuizPaperOptions): string {
	const pts = questionPoints(q);
	const head = `<div class="q-head"><span class="q-num">${index + 1}.</span><span class="q-type">${escapeHtml(QUIZ_TYPE_LABELS[q.type])}</span><span class="q-points">${pts} point${pts === 1 ? '' : 's'}</span></div>`;
	const parts: string[] = [head];
	if (q.type === 'fill') {
		const counter = { n: 0 };
		parts.push(`<div class="stem">${renderContent(q.stem, o, counter)}</div>`);
		const missing = (q.blanks?.length ?? 0) - counter.n;
		if (missing > 0) {
			parts.push(`<div class="blank-lines">${Array.from({ length: missing }, () => `<div class="blank-line"><span class="blank-n">(${++counter.n})</span><span class="line"></span></div>`).join('')}</div>`);
		}
	} else {
		parts.push(`<div class="stem">${renderContent(q.stem, o)}</div>`);
	}
	if (q.type === 'single' || q.type === 'multiple') {
		parts.push(`<div class="hint">${q.type === 'multiple' ? 'Pick all that are right.' : 'Pick one answer.'}</div>`);
		const opts = shuffledFor(q.id, q.options ?? []);
		parts.push(`<ol class="options">${opts.map((op, i) => `<li class="option"><span class="${q.type === 'multiple' ? 'box' : 'circle'}"></span><span class="letter">${optionLetter(i)}.</span><div class="option-body">${inlineText(op.content, o)}</div></li>`).join('')}</ol>`);
	} else if (q.type === 'order') {
		parts.push('<div class="hint">Write the letters of the needed items in the right order. Some items do not belong: leave them out.</div>');
		const items = shuffledFor(q.id, q.items ?? []);
		parts.push(`<ol class="options">${items.map((it, i) => `<li class="option"><span class="letter">${optionLetter(i)}.</span><div class="option-body">${inlineText(it.content, o)}</div></li>`).join('')}</ol>`);
		parts.push('<div class="answer-line"><span>Your order:</span><span class="line"></span></div>');
	} else if (q.type === 'match') {
		parts.push(`<div class="hint">Write next to each item on the left the letter of what belongs to it.${q.extras?.length ? ' Some letters belong to nothing.' : ''}</div>`);
		const left = (q.pairs ?? []).map((p, i) => `<li class="option"><span class="match-blank"></span><span class="letter">${i + 1}.</span><div class="option-body">${inlineText(p.left, o)}</div></li>`);
		const right = matchRightItems(q).map((x, i) => `<li class="option"><span class="letter">${optionLetter(i)}.</span><div class="option-body">${inlineText(x.content, o)}</div></li>`);
		parts.push(`<div class="match"><ol class="options">${left.join('')}</ol><ol class="options">${right.join('')}</ol></div>`);
	} else if (q.type === 'open') {
		parts.push(`<div class="answer-space">${Array.from({ length: 6 }, () => '<div class="rule"></div>').join('')}</div>`);
	}
	return `<section class="q" id="q${index + 1}">${parts.join('')}</section>`;
}

function transcripts(q: IQuizQuestion): string[] {
	const out: string[] = [];
	for (const c of [q.stem, ...(q.options ?? []).map(x => x.content), ...(q.items ?? []).map(x => x.content), ...(q.pairs ?? []).flatMap(p => [p.left, p.right]), ...(q.extras ?? []).map(x => x.content)]) {
		for (const m of contentMedia(c)) {
			if (m.type === 'audio' && m.transcript) {
				out.push(`${m.file}: ${m.transcript}`);
			}
		}
	}
	return out;
}

function answerHtml(q: IQuizQuestion, index: number, o: IQuizPaperOptions): string {
	const rows: string[] = [];
	const row = (label: string, html: string) => rows.push(`<div class="key-row"><span class="key-label">${label}</span><div class="key-value">${html}</div></div>`);
	if (q.type === 'single' || q.type === 'multiple') {
		const opts = shuffledFor(q.id, q.options ?? []);
		const right = opts.map((op, i) => ({ op, i })).filter(x => x.op.correct);
		row('Answer', right.length ? right.map(x => `<div class="key-option"><b>${optionLetter(x.i)}.</b> ${inlineText(x.op.content, o)}</div>`).join('') : 'No right option is marked.');
	} else if (q.type === 'fill') {
		row('Answer', (q.blanks ?? []).map((b, i) => `<div>(${i + 1}) ${escapeHtml(b.accepted[0] ?? '')}${b.accepted.length > 1 ? ` <span class="also">(also accepted: ${escapeHtml(b.accepted.slice(1).join(', '))})</span>` : ''}</div>`).join('') || 'No answers are set.');
	} else if (q.type === 'order') {
		const shown = shuffledFor(q.id, q.items ?? []);
		const letterOf = (id: string) => optionLetter(shown.findIndex(x => x.id === id));
		const needed = (q.items ?? []).filter(i => !i.exclude);
		const out = (q.items ?? []).filter(i => i.exclude);
		row('Answer', `<div><b>${needed.map(i => letterOf(i.id)).join(', ')}</b></div>${needed.map((i, n) => `<div class="key-option">${n + 1}) ${letterOf(i.id)}. ${inlineText(i.content, o)}</div>`).join('')}${out.length ? `<div class="also">Leave out: ${out.map(i => letterOf(i.id)).join(', ')}</div>` : ''}`);
	} else if (q.type === 'match') {
		const shown = matchRightItems(q);
		const letterOf = (id: string) => optionLetter(shown.findIndex(x => x.id === id));
		row('Answer', `${(q.pairs ?? []).map((p, i) => `<div class="key-option"><b>${i + 1} - ${letterOf(p.id)}</b> ${inlineText(p.right, o)}</div>`).join('')}${q.extras?.length ? `<div class="also">Belongs to nothing: ${q.extras.map(x => letterOf(x.id)).join(', ')}</div>` : ''}`);
	} else if (q.type === 'open') {
		if (q.reference?.length) {
			row('Model answer', inlineText(q.reference, o));
		}
		if (q.keyPoints?.length) {
			row('Key points', `<ul>${q.keyPoints.map(k => `<li>${escapeHtml(k)}</li>`).join('')}</ul>`);
		}
		if (!q.reference?.length && !q.keyPoints?.length) {
			row('Answer', 'No model answer is set.');
		}
	}
	const tr = transcripts(q);
	if (tr.length) {
		row('Transcript', tr.map(t => `<div>${escapeHtml(t)}</div>`).join(''));
	}
	if (q.explanation?.length) {
		row('Explanation', inlineText(q.explanation, o));
	}
	if (q.source?.material) {
		const s = q.source;
		row('Source', `${escapeHtml(s.material)}${s.location ? `, ${escapeHtml(s.location)}` : ''}${s.quote ? `<div class="quote">"${escapeHtml(s.quote)}"</div>` : ''}`);
	}
	return `<section class="key" id="a${index + 1}"><div class="key-head">${index + 1}. <span class="q-type">${escapeHtml(QUIZ_TYPE_LABELS[q.type])}</span></div>${rows.join('')}</section>`;
}

const CSS = `
:root { color-scheme: light; }
* { box-sizing: border-box; }
html, body { background: #ffffff; color: #1a1a1a; }
body { margin: 0; font: 14px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "PingFang SC", "Microsoft YaHei", sans-serif; }
main { max-width: 780px; margin: 0 auto; padding: 32px 28px 48px; }
h1 { font-size: 22px; margin: 0 0 6px; }
h2 { font-size: 18px; margin: 0 0 12px; padding-bottom: 6px; border-bottom: 2px solid #1a1a1a; }
.meta { color: #444; font-size: 13px; display: flex; flex-wrap: wrap; gap: 4px 18px; }
.student { display: flex; gap: 24px; margin: 14px 0 20px; font-size: 13px; }
.student span.line { display: inline-block; width: 200px; border-bottom: 1px solid #555; margin-left: 6px; }
header { border-bottom: 1px solid #bbb; margin-bottom: 18px; }
.q, .key { break-inside: avoid; page-break-inside: avoid; margin: 0 0 18px; padding: 0 0 14px; border-bottom: 1px solid #e2e2e2; }
.q-head, .key-head { display: flex; gap: 10px; align-items: baseline; margin-bottom: 6px; font-weight: 600; }
.q-num { font-size: 15px; }
.q-type { font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; color: #555; border: 1px solid #bbb; border-radius: 3px; padding: 0 5px; }
.q-points { margin-left: auto; font-weight: 400; font-size: 12px; color: #555; }
.text { white-space: pre-wrap; margin: 2px 0; }
.hint { font-size: 12px; color: #555; font-style: italic; margin: 4px 0; }
.options { list-style: none; margin: 6px 0 0; padding: 0; }
.option { display: flex; gap: 8px; align-items: flex-start; margin: 4px 0; }
.option .letter { font-weight: 600; min-width: 22px; }
.option-body { flex: 1; min-width: 0; }
.option-body .text { margin: 0; }
.match { display: grid; grid-template-columns: 1fr 1fr; gap: 0 28px; }
.match .options { min-width: 0; }
.match-blank { flex: none; width: 34px; height: 1.3em; border-bottom: 1px solid #333; }
.box, .circle { flex: none; display: inline-block; width: 13px; height: 13px; border: 1.5px solid #333; margin-top: 3px; }
.circle { border-radius: 50%; }
.blank { display: inline-block; min-width: 120px; border-bottom: 1px solid #333; margin: 0 4px; position: relative; height: 1.2em; vertical-align: baseline; }
.blank-n { font-size: 10px; color: #666; }
.blank-lines .blank-line { display: flex; gap: 8px; align-items: flex-end; margin: 10px 0; }
.line { display: inline-block; flex: 1; min-width: 160px; border-bottom: 1px solid #333; height: 1.2em; }
.answer-line { display: flex; gap: 8px; align-items: flex-end; margin-top: 10px; }
.answer-space { margin-top: 8px; }
.answer-space .rule { height: 28px; border-bottom: 1px solid #999; }
.media { margin: 6px 0; }
.media img { max-width: 100%; max-height: 320px; border: 1px solid #ddd; }
.media audio { width: 100%; max-width: 420px; }
.media video { max-width: 100%; max-height: 320px; }
figure { margin: 6px 0; }
figcaption { font-size: 12px; color: #555; }
.media-note { font-size: 12px; color: #333; background: #f3f3f3; border-left: 3px solid #999; padding: 3px 8px; margin: 4px 0; }
.answer-key { break-before: page; page-break-before: always; margin-top: 32px; }
.key-row { display: flex; gap: 10px; margin: 3px 0; }
.key-label { flex: none; width: 110px; color: #555; font-size: 12px; font-weight: 600; padding-top: 2px; }
.key-value { flex: 1; min-width: 0; }
.key-value ul { margin: 0; padding-left: 18px; }
.key-option .text { display: inline; }
.also { color: #555; font-size: 12px; }
.quote { color: #444; font-style: italic; }
footer { margin-top: 28px; font-size: 11px; color: #777; }
@media print { main { padding: 0; max-width: none; } }
`;

/** The exam paper: one self-contained light HTML page. */
export function buildQuizPaperHtml(questions: readonly IQuizQuestion[], o: IQuizPaperOptions): string {
	const total = questions.reduce((s, q) => s + questionPoints(q), 0);
	const n = questions.length;
	const title = escapeHtml(o.title || 'Quiz');
	const csp = `default-src 'none'; img-src data:; media-src data:; style-src 'unsafe-inline'; font-src data:`;
	const body = [
		`<header><h1>${title}</h1><div class="meta"><span>Date: ${escapeHtml(o.date)}</span><span>${n} question${n === 1 ? '' : 's'}</span><span>${total} point${total === 1 ? '' : 's'}</span></div>`,
		'<div class="student"><span>Name:<span class="line"></span></span><span>Score:<span class="line" style="width:80px"></span></span></div></header>',
		`<div class="questions">${questions.map((q, i) => questionHtml(q, i, o)).join('')}</div>`
	];
	if (o.includeAnswers) {
		body.push(`<div class="answer-key"><h2>Answer key</h2>${questions.map((q, i) => answerHtml(q, i, o)).join('')}</div>`);
	}
	return [
		'<!DOCTYPE html>',
		'<html lang="en"><head><meta charset="utf-8">',
		`<meta http-equiv="Content-Security-Policy" content="${csp}">`,
		'<meta name="viewport" content="width=device-width, initial-scale=1">',
		'<meta name="color-scheme" content="light">',
		`<title>${title}</title>`,
		`<style>${CSS}</style>`,
		'</head><body><main>',
		...body,
		'</main></body></html>'
	].join('\n');
}
