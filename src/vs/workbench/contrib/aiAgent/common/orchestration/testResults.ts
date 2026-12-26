/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../../base/common/strings.js';
import { isTestFile } from '../deliveryCheck.js';
import { inFolder } from './builtProgram.js';

/*
 * AI-36: a test that starts the program often leaves what the program found: a file with facts, screenshots, a report. That
 * changes nothing the work consists of. (Seen in a real run: three tests that start the program wrote their facts and their
 * screenshots into the project. In seventeen checks none of them ever counted, and each ran twice every time: once more to
 * see who wrote the files.) So such a file goes back like everything a test changes, but the test counts, and once it was
 * seen that a command writes there it runs once.
 *
 * A file the work itself has to bring must be there without the test, and say the same as the one the test made: a test
 * looks at what it made itself. In doubt a file is part of the work: then everything is as with any other file.
 */

/** A folder that is called after what programs leave in it: results, test-results, playwright-report, screenshots. */
const RESULT_FOLDER = /(?:^|[._-])(?:results?|reports?|screen-?shots?|shots|captures?|artifacts?|traces?|logs?|coverage)$/i;
/** Folders with what the program itself uses, wherever they stand. */
const PROGRAM_FOLDER = /^(?:src|source|app|lib|libs|public|static|assets|resources|content|locales?|i18n|docs?|pages|views|components|migrations|config)$/i;
/** A folder or a file with what a test compares with. */
const COMPARED_WITH = /(?:^|[._-])(?:snapshots?|snaps?|golden|goldens|baselines?|expect(?:ed|ations?)?|fixtures?|test-?data|references?|refs?|samples?|examples?|templates?|mocks?)(?=[._-]|$)/i;
/** Data, texts without a form, pictures and recordings. (Code, pages, documents and configurations are work.) */
const RESULT_FILE = /\.(?:json|jsonl|ndjson|xml|csv|tsv|txt|log|tap|lcov|png|jpe?g|gif|webp|webm|mp4)$/i;
const CONFIGURATION = /^(?:package|package-lock|[tj]sconfig[\w.-]*|composer|manifest|settings|config[\w.-]*)\.json$/i;

/** Whether a file can be such a result by where it lies. `folders`: those the run works in; what stands above them says nothing. */
export function maybeResult(path: string, folders: readonly string[]): boolean {
	const rest = inFolder(path, folders)?.rest;
	const parts = rest?.split('/') ?? [];
	const name = parts.pop() ?? '';
	return !!rest && parts.some(p => RESULT_FOLDER.test(p)) && !parts.some(p => PROGRAM_FOLDER.test(p)) && ![...parts, name].some(p => COMPARED_WITH.test(p))
		&& RESULT_FILE.test(name) && !CONFIGURATION.test(name) && !isTestFile(rest);
}

/** The folder of a file. */
export const folderOf = (path: string) => path.replace(/[\\/][^\\/]*$/, '');

/** Whether it lies in a folder of logs. */
export const isInLogs = (path: string) => /(?:^|[._-])logs?$/i.test(folderOf(path).replace(/^.*[\\/]/, ''));

/** What a folder of results holds, in the words of whoever asks for it. (A picture or a result alone is no file: "the page shows the results with a picture".) */
const KINDS: readonly [folder: RegExp, words: RegExp][] = [
	// allow-any-unicode-next-line
	[/reports?$/i, /\breports?\b(?!\s+(?:an?|the|that|when|if)\b)|报告|报表/i],
	// allow-any-unicode-next-line
	[/shots?$|captures?$/i, /\bscreen-?\s?shots?\b|\b(?:sav|stor|tak|writ|deliver|captur|add)\w*\b[^.\n]{0,40}\b(?:pictures?|images?|photos?)\b|\b(?:pictures?|images?|photos?)\b[^.\n]{0,40}\b(?:saved|stored|taken|written|delivered|captured)\b|截图|截屏|(?:保存|存|附|交|拍)[^。\n]{0,8}(?:图片|图像|照片)|(?:图片|图像|照片)[^。\n]{0,8}(?:保存|存|附|交)/i],
	// allow-any-unicode-next-line
	[/logs?$/i, /\blogs?\b(?!\s+(?:in|on|out|into|(?:the|a|an|every|each)\s+(?:user|visitor|customer|person|member))\b)|日志/i],
	// allow-any-unicode-next-line
	[/coverage$/i, /\bcoverage\b|覆盖率/i],
	// allow-any-unicode-next-line
	[/(?:results?|artifacts?|traces?)$/i, /\b(?:result|output|artifact|trace)s?[ -]files?\b|\b(?:sav|stor|writ)\w*\b[^.\n]{0,20}\bresults?\b|\bresults?\b[^.\n]{0,40}\b(?:saved|stored|written)\b|结果[^。\n]{0,6}(?:保存|写|存|文件)|(?:保存|写|存)[^。\n]{0,6}结果/i]
];

/** A name of a folder that is also a common word means the folder only where a file or a folder can stand: "in results", "results/", "the folder results". */
const COMMON_WORD = /^(?:results?|reports?|logs?|traces?|shots|coverage)$/i;
// allow-any-unicode-next-line
const AS_FOLDER = (name: string) => new RegExp(`(?<![A-Za-z0-9_.-])(?:${name}/|["'\`\u201c\u2018]${name}["'\`\u201d\u2019]|(?:folder|directory|dir)\\s+${name}(?![A-Za-z0-9_-])|(?:in|into|to|under)\\s+${name}(?![A-Za-z0-9_-]|\\s+[a-z])|${name}\\s*(?:folder|directory|dir\\b|文件夹|目录))`, 'i');

/** A name in a text, also right beside words in another script than Latin. */
const isNamedIn = (text: string, name: string) => new RegExp(`(?<![A-Za-z0-9_.-])${escapeRegExpCharacters(name)}(?![A-Za-z0-9_-]|\\.[A-Za-z])`, 'i').test(text);

/**
 * Whether the work may have to bring this file. `words`: the request and all steps, `lines`: what is expected of the task
 * the test belongs to. The words name it, or a folder from the one of the results on; the lines say what kind of file it is.
 */
export function isAskedFor(path: string, words: string, lines: string): boolean {
	const parts = path.replaceAll('\\', '/').split('/');
	const own = parts.slice(Math.max(0, parts.findIndex(p => RESULT_FOLDER.test(p))));
	const text = words.replaceAll('\\', '/');
	return own.some(p => COMMON_WORD.test(p) ? AS_FOLDER(escapeRegExpCharacters(p)).test(text) : isNamedIn(text, p)) || isNamedIn(lines, own[own.length - 1].replace(/^.*\./, ''))
		|| KINDS.some(([folder, said]) => own.some(p => folder.test(p)) && said.test(lines));
}

// allow-any-unicode-next-line
const NOT_THERE = /\b(?:no|not|never|without|nothing|none|cannot|ignor\w*|delet\w*|remov\w*|clean\w*)\b|n['\u2019]t\b|不|没|无|勿|别|删|清/i;
/** Right before a name: somebody reads this file, so nobody has to bring it. */
// allow-any-unicode-next-line
const IS_READ = /(?:\b(?:reads?|reading|loads?|opens?|imports?|uses?|using|parses?|from)\b|读|读取|打开|导入|根据|从)\s*(?:the\s+)?(?:files?\s+)?["'`\u201c\u300c]?$/i;

/**
 * Whether one of these lines surely asks for this very file: by its name, and not in a sentence that says "not" or that only
 * reads it. (isAskedFor says yes in doubt, and that is right as long as it only means that a test proves nothing. A test
 * that FAILS because the file is not there needs more: "do not put anything into results/" names the folder as well.)
 */
export function isNamedFor(path: string, lines: string): boolean {
	const at = path.replaceAll('\\', '/');
	const name = at.slice(at.lastIndexOf('/') + 1);
	const named = new RegExp(`(?<![A-Za-z0-9_-])((?:[\\w.@~-]*/)*)${escapeRegExpCharacters(name)}(?![A-Za-z0-9_-]|\\.[A-Za-z])`, 'gi');
	// (a whole path may have spaces in it)
	return lines.replaceAll('\\', '/').replaceAll(at, name).split(/\r?\n|(?<=[.;!?])\s+|(?<=[\u3002\uff1b\uff01\uff1f])/).some(line => !NOT_THERE.test(line.replaceAll(name, '')) && [...line.matchAll(named)].some(m => {
		const folder = m[1].replace(/^(?:\.{0,2}\/|~\/)+/, '');
		return `/${at}`.endsWith(`/${folder}${name}`) && !IS_READ.test(line.slice(0, m.index));
	}));
}

/** So begins why a test failed only because of a file: the command itself found no fault. */
export const HAS_TO_BRING = 'The work has to bring this file';

/** A text without what is another one every time a program runs. The order of the lines does not count either. */
export function shapeOf(text: string): string {
	return text.split(/\r?\n/).map(line => line.replace(/\w+/g, word => /\d/.test(word) ? '#' : word).replace(/#(?:[-:.,+/ ]*#)+/g, '#')).sort().join('\n');
}

/** An id in base64 or as nanoid makes it: long, with small and capital letters and digits, and perhaps marks in it. */
const AN_ID = '(?=[A-Za-z+/_-]{0,60}\\d)(?=[a-z\\d+/_-]{0,60}[A-Z])(?=[A-Z\\d+/_-]{0,60}[a-z])[\\w+/-]{16,}={0,2}';
const A_WORD = new RegExp(`\\d{4}-\\d\\d-\\d\\d[T ]\\d\\d:\\d\\d(?::\\d\\d)?(?:\\.\\d+)?(?:Z|[+-]\\d\\d:?\\d\\d)?|\\d{1,2}:\\d\\d(?::\\d\\d)?(?:\\.\\d+)?|${AN_ID}|[\\w.]*\\w|[^\\w\\s]`, 'g');

/**
 * A time is one word, and so is a number or an id: only then two texts of the same program have the same number of words.
 * The lines in a fixed order: a program can write them as they are ready.
 */
const wordsOf = (text: string): readonly string[] => inOrder(text).match(A_WORD) ?? [];

const inOrder = (text: string) => text.split(/\r?\n/).map((line): readonly [string, string] => [shapeOf(line), line]).sort((a, b) => a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]) ? -1 : 1).map(([, line]) => line).join('\n');

/** The places of the words that were others when the same program ran twice from the same files. Undefined: nobody can tell, the two texts are not built alike. */
export function placesThatVary(one: string, two: string): ReadonlySet<number> | undefined {
	const [a, b] = [wordsOf(one), wordsOf(two)];
	return a.length === b.length ? new Set(a.flatMap((w, i) => w === b[i] ? [] : [i])) : undefined;
}

const A_TIME = /^(?:\d{4}-\d\d-\d\d[T ])?(\d{1,2}):(\d\d)/;

/** Whether the test wrote what the clock said (here or in UTC, of 12 or 24 hours), and the work a time as well: that is another one at every run, also when two runs fall in the same minute. */
function isClock(brought: string | undefined, made: string | undefined, now: number): boolean {
	const time = made?.match(A_TIME);
	const d = new Date(now);
	return !!time && A_TIME.test(brought ?? '') && [d.getHours() * 60 + d.getMinutes(), d.getUTCHours() * 60 + d.getUTCMinutes()].some(clock => {
		const off = Math.abs(clock - Number(time[1]) * 60 - Number(time[2])) % 720;
		return Math.min(off, 720 - off) <= 5;
	});
}

/** Where the file the work brought says something else than the one a test made anew (just before `now`), but for the places that vary. Undefined: nowhere. */
export function otherThan(brought: string, made: string, vary: ReadonlySet<number> | undefined, now = Date.now()): { readonly brought: string; readonly made: string } | undefined {
	const [a, b] = [wordsOf(brought), wordsOf(made)];
	const alike = a.length === b.length;
	const at = a.findIndex((w, i) => w !== b[i] && !(alike && (vary?.has(i) || isClock(w, b[i], now))));
	if (alike && at < 0) {
		return undefined;
	}
	// One of them has more words: what is there too much, or missing, says more than a time that is another one as well.
	let end = 0;
	while (!alike && end < Math.min(a.length, b.length) && a[a.length - 1 - end] === b[b.length - 1 - end]) {
		end++;
	}
	const from = alike ? at : Math.max(0, Math.min(a.length, b.length) - end);
	const near = (words: readonly string[]) => words.slice(Math.max(0, from - 5), from + (alike ? 3 : 8)).join(' ').replace(/[()"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 100);
	return { brought: near(a), made: near(b) };
}
