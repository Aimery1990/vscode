/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hash } from '../../../../base/common/hash.js';
import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { maskJsonTextForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { redactSecret } from '../common/agentLoop.js';
import { builtInProtectedOf, IPathFlavor, locationsFrom, normalizeLocation } from '../common/agentProtection.js';
import { IAiAgentRunRecord } from '../common/aiAgentConfig.js';
import { IRunLogLine } from '../common/aiAgentRunLog.js';
import { whatWasDoneOnly } from '../common/aiAgentRunList.js';
import { IRunLogCall, IRunLogRaw } from '../common/aiAgentRunRecorder.js';
import { classifyCommand } from '../common/commandKind.js';
import { ICodingToolContext, isCodingTool, READ_FILE_TOOL, RUN_COMMAND_TOOL } from '../common/codingTools.js';
import { IPermissionRequest } from '../common/permissionRequest.js';
import { mapAnswer, mapRecordTexts, PROTECTED_IN_TEXT, PROTECTED_NOT_RECORDED } from '../common/protectedRecord.js';
import { IAgentPermissionsService, IProtectedLookup } from './agentPermissionsService.js';

interface Batch {
	readonly sure: boolean;
	readonly flavor?: IPathFlavor;
	readonly look?: IProtectedLookup;
	readonly bases: readonly string[];
	mask(text: string, card?: boolean): string;
	hit(token: string, base?: string, card?: boolean): boolean;
}

/** The secrets of a tool's arguments or result are masked (the card's steps, the progress file and the run log alike). */
export function maskToolText(text: string): string {
	return maskSecretsInTextForWeb(String(maskJsonTextForAi(text)));
}

/** Arguments that hold a path (its value is checked also when it is a bare name). */
const PATH_ARG = /path|folder|^cwd$|file|attachment|^dir/i;
/** Fields AnyAgent writes itself. */
const OWN_WORDS: ReadonlySet<string> = new Set(['t', 'at', 'started_at', 'last_line_at', 'tool', 'status', 'change', 'phase', 'reason']);
/** Text values a protected result brought, kept in memory only, so that a later text that repeats them is masked. */
const MAX_KNOWN_TEXTS = 3000;
/** So much of a protected text is known also when the rest of it was cut off. */
const KNOWN_PART = 24;
/** ... and so much of it right before the "..." of a text that was cut there. */
const KNOWN_PART_AT_CUT = 10;
const CUT_MARK = /^(?:\s|\\n)*(?:\.\.\.|\u2026)/;
/** What is read to learn what a call showed: at most so many files, so many characters of one, so many folder entries looked at. */
const MAX_SOURCES = 300;
const MAX_SOURCE_CHARS = 1024 * 1024;
const MAX_WALK = 4000;
/** Words and lines of ordinary results kept to know what is not telling. */
const MAX_ORDINARY = 300_000;
/** The arguments that are the content of a file. */
const CONTENT_ARG = /content|text/i;
/** Commands whose output does not have the lines of the file any more. */
const CHANGES_TEXT = /\b(?:base64|base32|xxd|od|hexdump|openssl|gzip|bzip2|zstd|rev|tr|sed|awk|perl|python3?|node|ruby)\b/;
/** Single words that tell nothing, also when nothing else of the run has them. */
const COMMON: ReadonlySet<string> = new Set(('true false null none undefined enabled disabled default production development staging testing localhost string number boolean object function class interface '
	+ 'monday tuesday wednesday thursday friday saturday sunday january february march april june july august september october november december '
	+ 'this that these those there then they when where what which while with without from into have will your here also only each every some should must note please '
	+ 'user users home system settings workspace project ticket tickets file files folder name title date time error warning info status result version test tests page step steps item items list table image document reader menu guide context').split(' '));
/** (a list of names ends its sentence itself) */
const MARKER_WORDS = PROTECTED_NOT_RECORDED.replace(/\.$/, '');
/** Markers next to each other become one. */
const MARKERS = new RegExp(`(${escapeRegExpCharacters(PROTECTED_IN_TEXT)})(?:(?:\\s|\\\\n|[,;|])*${escapeRegExpCharacters(PROTECTED_IN_TEXT)})+`, 'g');

export interface IRunLogProtectionSources {
	readonly permissions: IAgentPermissionsService;
	readonly fileService: IFileService;
	/** The run's folders and grants now. Undefined: it has not looked at them yet (an answer without tools never does). */
	readonly context: () => ICodingToolContext | undefined;
	readonly mayShowProtected: (tool: string, args: Record<string, unknown>, ctx: ICodingToolContext) => Promise<boolean>;
}

type KnownKind = 'line' | 'value' | 'word';
interface ITouch {
	readonly touched: boolean;
	/** The protected places the call names, as written. */
	readonly found: readonly string[];
	readonly cwd?: string;
	/** All of the result comes from them. */
	readonly whole?: boolean;
}

function stringsOf(v: unknown, key: string, out: { key: string; text: string }[], depth = 0): void {
	if (typeof v === 'string') {
		out.push({ key, text: v });
	} else if (Array.isArray(v) && depth < 6) {
		v.forEach(x => stringsOf(x, key, out, depth + 1));
	} else if (v && typeof v === 'object' && depth < 6) {
		Object.entries(v).forEach(([k, x]) => stringsOf(x, k, out, depth + 1));
	}
}

/**
 * CI-254, CI-264: what a run writes to disk: its log, and the steps, answer and progress saved for the card. Secrets are
 * masked. Protected locations never get into it, whatever the user allowed for the run (the rule of the project map,
 * CI-234): the call and the result of a step that touches one are left out, and their paths, and texts that came from
 * them, are masked in everything else (reasons, thinking, the plan, the answer). A marker stands in each of these places.
 * The running model gets everything.
 */
export class RunLogProtection {
	/** The run's API key (masked wherever it shows). */
	secret: string | undefined;
	private readonly known = new Map<string, KnownKind>();
	/** `known` by the first four characters, and the long ones by their last four. */
	private readonly starts = new Map<string, string[]>();
	private readonly ends = new Map<string, string[]>();
	/** Commands in the background that touched something protected: a later look at one shows its output. */
	private readonly jobs = new Map<string, ITouch>();
	private touched = false;
	/** Names of protected items this run really used (masked also without their folder). */
	private readonly names = new Set<string>();
	private namesRe: RegExp | undefined;
	/** CI-270: words (lower case) and lines of the user's task and of results that show nothing protected: a single word that is there is not telling. */
	private readonly words = new Set<string>();
	private readonly lines = new Set<number>();
	/** Words the agent wrote after it saw something protected: a result that has them may only repeat it. */
	private readonly said = new Set<string>();

	constructor(private readonly src?: IRunLogProtectionSources) { }

	/** The user has allowed some protected location now: a result may show one. */
	granted(): boolean {
		return !!this.src?.permissions.grants().some(g => g.type === 'protected');
	}

	/** The run used something protected (a review or a summary of it may quote anything). */
	get used(): boolean {
		return this.touched;
	}

	/** CI-264: words of the user's task: a protected text that has them too does not take them out. */
	async setOwnWords(texts: readonly unknown[]): Promise<void> {
		this.addOwnWords(texts, await this.batch());
	}

	private addOwnWords(texts: readonly unknown[], batch: Batch): void {
		// (what the plan says after something protected was read may come from it)
		if (batch.sure && !this.touched) {
			this.ordinary(batch.mask(JSON.stringify(texts)));
		}
	}

	/** CI-264: whether a call that ended touches something protected; what came back is then known, so later texts that repeat it are masked. */
	async judge(c: IRunLogCall): Promise<boolean> {
		if (!this.src) {
			return false;
		}
		const call = { ...c, granted: c.granted || this.granted() };
		const batch = await this.batch();
		// (the list could not be read: everything counts as protected)
		const touch = batch.sure ? await this.touches(call, batch) : { touched: true, found: [], whole: true };
		await this.remember(call, touch, batch);
		return touch.touched;
	}

	/** CI-272: which of these ended calls touch something protected (nothing is remembered). */
	async touchedCalls(calls: readonly IRunLogCall[]): Promise<boolean[]> {
		const batch = await this.batch();
		return Promise.all(calls.map(async c => !batch.sure || (await this.touches(c, batch)).touched));
	}

	/** AI-07: whether the call a request is about names a protected location, allowed or not (true: not known). */
	async isNamedIn(r: Pick<IPermissionRequest, 'tool' | 'args'>): Promise<boolean> {
		if (!this.src) {
			return false;
		}
		let args: IRunLogCall['args'] = r.args;
		try {
			const parsed: unknown = JSON.parse(r.args);
			if (parsed && typeof parsed === 'object') {
				args = parsed as Record<string, unknown>;
			}
		} catch { /* a script, as it is */ }
		return this.touchedCalls([{ tool: r.tool, args }]).then(([is]) => is, () => true);
	}

	/** Whether a file is in a protected location (also an allowed one, or when that is not known). */
	async holds(path: string): Promise<boolean> {
		return !!this.src && (await this.batch()).hit(path);
	}

	/** CI-264: the mask for the texts of the card's record: what came from protected locations, and their paths (a name like ".env" only when the run used that file). */
	async masker(): Promise<(text: string) => string> {
		const s = this.src;
		if (!s || (!this.touched && !s.permissions.entries().length)) {
			return t => t;
		}
		const batch = await this.batch();
		return t => this.maskKnown(batch.sure ? this.aside(t, x => batch.mask(x, true)) : t);
	}

	/** The part of the mask that needs no list: texts this run got from protected locations. */
	maskSeen(text: string): string {
		return this.touched ? this.maskKnown(text) : text;
	}

	/** AI-07: whether a text has whole lines or values from a protected location (one word or a file name is not enough). */
	repeats(text: string): boolean {
		return this.touched && this.maskKnown(text, true) !== text.replace(MARKERS, '$1');
	}

	/** CI-264: a run's record as it is saved in the ticket or the workflow. */
	async record(r: IAiAgentRunRecord): Promise<IAiAgentRunRecord> {
		const mask = await this.masker();
		return { ...mapRecordTexts({ ...r, output: undefined }, mask), output: mapAnswer(r.output, mask), ...(this.src ? { protectedLeftOut: true } : {}) };
	}

	/** UI-211: the short record of a run that has no log, as it may be shown. */
	async shortRecord(text: string): Promise<string> {
		return this.shortOf(text, await this.batch());
	}

	/** UI-211: the paths of protected locations in a text left out. */
	async maskPaths(text: string): Promise<string> {
		return (await this.pathMasker())(text);
	}

	/** UI-218: the same for many texts: the list is read once, and a path that comes again is looked up once. */
	async pathMasker(): Promise<(text: string) => string> {
		const batch = await this.batch();
		return text => this.aside(text, t => batch.mask(t));
	}

	/**
	 * A record that names a protected location openly was saved before such texts were masked: what else it holds may come
	 * from there, so only the list of what was done stays.
	 */
	private shortOf(text: string, batch: Batch): string {
		if (!batch.sure) {
			return PROTECTED_NOT_RECORDED;
		}
		const plain = maskSecretsInTextForWeb(redactSecret(text, this.secret));
		const masked = this.maskKnown(batch.mask(plain));
		return masked === plain ? plain : whatWasDoneOnly(masked);
	}

	async clean(raws: readonly IRunLogRaw[]): Promise<IRunLogLine[]> {
		const batch = await this.batch();
		const out: { line: Record<string, unknown> & { t: string; at: string }; call?: string; result?: string }[] = [];
		for (const raw of raws) {
			const line: Record<string, unknown> & { t: string; at: string } = { ...raw.line };
			if (raw.line.t === 'run_start' || raw.line.t === 'continue' || raw.line.t === 'plan') {
				this.addOwnWords([line.goal, line.rules, line.items], batch);
			}
			const c = raw.call;
			let call: string | undefined;
			let result: string | undefined;
			if (c) {
				const args = typeof c.args === 'string' ? c.args : JSON.stringify(c.args);
				const touch = !batch.sure || c.judged !== undefined ? undefined : await this.touches(c, batch);
				if (touch) {
					await this.remember(c, touch, batch);
				}
				if (!batch.sure || (c.judged ?? touch?.touched)) {
					call = PROTECTED_NOT_RECORDED;
					delete line.changed;
					if (c.result !== undefined) {
						result = call;
					}
				} else {
					call = batch.mask(maskToolText(redactSecret(args, this.secret)));
					if (c.result !== undefined) {
						result = batch.mask(maskToolText(redactSecret(c.result, this.secret)));
					}
				}
			}
			out.push({ line, call, result });
		}
		// the texts last: a step of this batch may have brought something its own reason or a later text repeats
		const text = (v: unknown): unknown => typeof v === 'string' ? (batch.sure ? this.maskKnown(batch.mask(maskSecretsInTextForWeb(redactSecret(v, this.secret)))) : PROTECTED_NOT_RECORDED)
			: Array.isArray(v) ? v.map(text) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, y]) => [k, text(y)])) : v;
		return out.map(({ line, call, result }): IRunLogLine => ({
			...Object.fromEntries(Object.entries(line).map(([k, v]) => [k, OWN_WORDS.has(k) ? v : line.t === 'earlier_rounds' ? this.shortOf(String(v), batch) : text(v)])),
			t: line.t, at: line.at,
			...(call !== undefined ? { call: this.maskKnown(call) } : {}), ...(result !== undefined ? { result: this.maskKnown(result) } : {})
		}));
	}

	// ----- one batch: the plain list of protected locations lives only as long as this object -----

	private async batch(): Promise<Batch> {
		const s = this.src;
		if (!s) {
			return { sure: true, bases: [], mask: t => t, hit: () => false };
		}
		const flavor = s.permissions.flavor();
		const ctx = s.context();
		const bases = ctx ? [...new Set([...ctx.allowedFolders, ...ctx.readFolders ?? [], ...(ctx.workspaceFolder ? [ctx.workspaceFolder] : [])])] : [];
		let look: IProtectedLookup;
		try {
			const root = flavor.windows ? flavor.home.slice(0, 3) : '/';
			look = await s.permissions.lookup(root, bases, undefined, undefined, true);
			if (look.entryCount < s.permissions.entries().length && !flavor.windows) {
				return { sure: false, flavor, bases, mask: () => PROTECTED_NOT_RECORDED, hit: () => true };
			}
		} catch {
			return { sure: false, flavor, bases, mask: () => PROTECTED_NOT_RECORDED, hit: () => true };
		}
		const seen = new Map<string, boolean>();
		const from = (bases.length ? bases : ['/']).map(b => normalizeLocation(b, flavor)).filter((b): b is string => !!b);
		// `card`: in the card's record a file that is protected by its name only (".env") counts when the run used it
		const hit = (token: string, base?: string, card?: boolean): boolean => {
			const key = `${card ? 1 : 0}${base ?? ''}|${token}`;
			let r = seen.get(key);
			if (r === undefined) {
				const own = base ? normalizeLocation(base, flavor) : undefined;
				r = locationsFrom(token, flavor, base ? [...(own ? [own] : []), ...(bases.length ? from : [])] : from).some(p => {
					if (card) {
						const found = look.isProtected(p);
						return (!!found && !found.builtIn) || ((!!found || !!builtInProtectedOf(p, flavor)) && [...this.names].some(n => n.toLowerCase() === p.split(/[\\/]/).pop()?.toLowerCase()));
					}
					return !!look.isProtected(p) || !!builtInProtectedOf(p, flavor);
				});
				seen.set(key, r);
			}
			return r;
		};
		// the user's locations as they may be written: whole, from the home folder, from a folder of the run
		const flags = flavor.caseInsensitive ? 'gi' : 'g';
		const written = new Set<string>();
		const slash = (t: string) => t.replace(/\\/g, '/');
		for (const x of look.insideAll(flavor.windows ? flavor.home.slice(0, 3) : '/')) {
			const path = x.path.replace(/[\\/]+$/, '');
			written.add(path);
			const n = slash(path);
			for (const [base, as] of [[flavor.home, '~/'], ...bases.map(b => [b, ''])]) {
				const b = `${slash(base).replace(/\/+$/, '')}/`;
				if (b.length > 1 && n.toLowerCase().startsWith(b.toLowerCase())) {
					const rel = `${as}${n.slice(b.length)}`;
					// (one plain word is a path only with something behind it)
					written.add(rel.includes('/') ? rel : `${rel}/`);
				}
			}
		}
		const rest = `(?:[\\\\/](?:[^\\n"'\`<>|,;]*?\\.[A-Za-z0-9]{1,8}\\b|[^\\s"'\`<>|,;)]*))?`;
		const whole = [...written].filter(w => w.length > 1).sort((a, b) => b.length - a.length).map(w => w.endsWith('/') ? `(?<![\\w.-])${escapeRegExpCharacters(w.slice(0, -1))}${rest.slice(0, -1)}` : `(?<![\\w])${escapeRegExpCharacters(w).replace(/\\\\/g, '[\\\\/]+')}(?![\\w-])${rest}`);
		const re = whole.length ? new RegExp(whole.join('|'), flags) : undefined;
		const mask = (text: string, card?: boolean): string => {
			const t = re ? text.replace(re, PROTECTED_IN_TEXT) : text;
			return t.replace(/[^\s"'`<>|(){}[\],;=*?]+/g, raw => {
				if (!/[\\/]/.test(raw) && !raw.startsWith('.') && !/^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|p12|pfx|jks|keystore|ppk)$/i.test(raw)) {
					return raw;
				}
				const token = raw.replace(/[.:!)]+$/, '');
				return token.length > 1 && token.length <= 1000 && this.parts(token).some(p => hit(p, undefined, card)) ? `${PROTECTED_IN_TEXT}${raw.slice(token.length)}` : raw;
			});
		};
		return { sure: true, flavor, look, bases, mask, hit };
	}

	/** The ways a token may hold a path: itself, after `HEAD:`, without git's a/ or b/, before `:12`. */
	private parts(token: string): string[] {
		const out = [token];
		const colon = token.indexOf(':');
		if (colon > 1 && !/^[a-z]+:\/\//i.test(token)) {
			out.push(token.slice(0, colon), token.slice(colon + 1));
		}
		if (/^[ab]\//.test(token)) {
			out.push(token.slice(2));
		}
		return out.filter(Boolean);
	}

	private async touches(c: IRunLogCall, batch: Batch): Promise<ITouch> {
		const s = this.src;
		if (!s || !batch.flavor) {
			return { touched: false, found: [] };
		}
		const args = typeof c.args === 'string' ? {} : c.args as Record<string, unknown>;
		const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd : undefined;
		const found: string[] = [];
		let others = 0;
		const strings: { key: string; text: string }[] = [];
		if (typeof c.args === 'string') {
			strings.push({ key: 'raw', text: c.args });
		} else {
			stringsOf(args, '', strings);
		}
		for (const { key, text } of strings) {
			const command = (c.tool === RUN_COMMAND_TOOL && key === 'command') || key === 'raw' || /script|command/i.test(key);
			if (command) {
				for (const raw of text.match(/[^\s"'`<>|(){}[\],;&=]+/g) ?? []) {
					const token = raw.replace(/[.:!]+$/, '');
					const path = /[\\/]/.test(token) || token.startsWith('.') || /^[^:]{2,}:./.test(token);
					if (token && token.length <= 1000 && this.parts(token).some(p => batch.hit(p, cwd)) && (path || await this.exists(token, cwd ?? batch.bases[0], batch.flavor))) {
						found.push(token);
					} else if (path) {
						others++;
					}
				}
			} else if (text && text.length <= 1000 && !text.includes('\n') && (PATH_ARG.test(key) || /^(?:~|\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(text) || /^\S+[\\/]\S*$/.test(text)) && (batch.hit(text, cwd) || await this.linkHits(text, batch, isCodingTool(c.tool)))) {
				found.push(text);
			}
		}
		const job = typeof args.background_id === 'string' ? this.jobs.get(args.background_id.trim()) : undefined;
		if (job) {
			return { ...job, touched: true };
		}
		let touched = found.length > 0 || !!c.protected;
		if (!touched && c.granted && !c.notRun && c.result !== undefined) {
			// something protected is allowed: a result with lines of such a file, or a command that prints one. (A text that
			// only mentions such a name shows nothing: the name is masked where it stands.)
			touched = c.tool !== READ_FILE_TOOL && this.showsLinesOf(c.result, batch);
			if (!touched && isCodingTool(c.tool) && typeof c.args !== 'string') {
				try {
					const ctx = s.context();
					touched = !ctx || await s.mayShowProtected(c.tool, args, ctx);
				} catch {
					touched = true;
				}
			}
		}
		if (touched && c.result !== undefined && !c.notRun) {
			for (const f of found) {
				const name = f.replace(/[\\/]+$/, '').split(/[\\/:]/).pop() ?? '';
				if (name.length >= 3 && !/[*?]/.test(name)) {
					this.names.add(name);
				}
			}
			this.namesRe = this.names.size ? new RegExp(`(?<![\\w./\\\\-])(?:${[...this.names].map(escapeRegExpCharacters).join('|')})(?![\\w-])`, 'gi') : undefined;
		}
		const command = c.tool === RUN_COMMAND_TOOL ? String(args.command ?? '') : undefined;
		const whole = found.length > 0 && (command === undefined ? isCodingTool(c.tool) : others === 0 && classifyCommand(command, batch.flavor.windows).segments.filter(x => x.name !== 'cd').length === 1);
		return { touched, found, ...(cwd ? { cwd } : {}), whole };
	}

	/** Lines that begin with the name of a protected file, as grep, git, head and wc print them; or an entry of a tool's list with such a path. */
	private showsLinesOf(result: string, batch: Batch): boolean {
		return resultStrings(result).some(({ key, text }) => PATH_ARG.test(key) && !text.includes('\n') ? batch.hit(text)
			: text.split(/\r?\n/).some(line => {
				const name = /^(?:diff --git |(?:\+\+\+|---|==>) )?"?([^:|\t]{2,1000}?)"?(?:\s*[:|\t]|-\d+-| <==$| b\/|$)/.exec(line.trim());
				return !!name && name[0].length < line.trim().length + (/^(?:diff|\+\+\+|---|==>) /.test(line.trim()) ? 1 : 0) && this.parts(name[1]).some(p => batch.hit(p));
			}));
	}

	private async exists(token: string, base: string | undefined, flavor: IPathFlavor): Promise<boolean> {
		const p = normalizeLocation(token, flavor, base);
		try {
			return !!p && await this.src!.fileService.exists(URI.file(p));
		} catch {
			return true;
		}
	}

	/** A link that leads into a protected location. */
	private async linkHits(text: string, batch: Batch, files: boolean): Promise<boolean> {
		if (!files || !batch.flavor) {
			return false;
		}
		const p = normalizeLocation(text, { ...batch.flavor, caseInsensitive: false }, batch.bases[0]);
		try {
			const real = p ? await this.src!.fileService.realpath(URI.file(p)) : undefined;
			return !!real && batch.hit(real.fsPath);
		} catch {
			return false;
		}
	}

	// ----- texts that came from a protected location -----

	/**
	 * CI-270: what a call that ended brought. Nothing protected: its words are ordinary. Else what it showed of the
	 * protected files is known from now on: read from the files themselves, so that nothing else of a mixed output counts.
	 */
	private async remember(c: IRunLogCall, touch: ITouch, batch: Batch): Promise<void> {
		if (c.result === undefined || c.notRun) {
			return;
		}
		const args: { key: string; text: string }[] = [];
		stringsOf(typeof c.args === 'string' ? {} : c.args, '', args);
		if (this.touched) {
			args.filter(x => !PATH_ARG.test(x.key)).forEach(x => wordsOf(x.text).forEach(w => this.said.size < MAX_ORDINARY && this.said.add(w)));
		}
		if (!touch.touched) {
			if (!this.touched) {
				args.filter(x => PATH_ARG.test(x.key) || x.key === 'command').forEach(x => this.ordinary(batch.mask(x.text)));
			}
			this.ordinary(c.result);
			return;
		}
		this.touched = true;
		const job = /"background_id"\s*:\s*"([^"]+)"/.exec(c.result)?.[1];
		if (job && c.tool === RUN_COMMAND_TOOL) {
			this.jobs.set(job, touch);
		}
		const shown = resultStrings(c.result).filter(x => !NOT_CONTENT.test(x.key)).map(x => x.text).join('\n');
		if (touch.whole) {
			this.learn(shown);
			if (c.tool !== RUN_COMMAND_TOOL) {
				args.filter(x => CONTENT_ARG.test(x.key)).forEach(x => this.learn(x.text));
			}
			return;
		}
		const { texts, all } = await this.sources(touch, shown, batch);
		let proven = false;
		texts.forEach(t => { proven = this.learn(t, shown) || proven; });
		const command = typeof c.args === 'string' ? '' : String(c.args.command ?? '');
		const other = CHANGES_TEXT.test(command) || /\bgit\b/.test(command);
		if (touch.found.length && (!proven || !all || other)) {
			// it names a protected place, but its lines are not (all) in the files: they may be changed or old ones
			this.learn(shown, undefined, true);
		} else if (/\bgit\b/.test(command)) {
			// older versions: the parts of a diff that are of a protected file (all of it when a pipe took the names away)
			const files = shown.split(/^(?=diff --git )/m);
			files.filter(f => files.length === 1 ? !f.startsWith('diff --git ') || this.showsLinesOf(f, batch) : f.startsWith('diff --git ') && this.showsLinesOf(f.split('\n', 1)[0], batch))
				.forEach(f => this.learn(f.replace(/^(?:diff --git|index|\+\+\+|---|@@) .*$/gm, '').replace(/^[+-]/gm, ''), undefined, true));
		} else if (all && !other && !c.protected) {
			this.ordinary(c.result);
		}
	}

	/** The texts of the protected files a call may have shown (in memory only). `all`: nothing was too much, or could not be read. */
	private async sources(touch: ITouch, shown: string, batch: Batch): Promise<{ texts: string[]; all: boolean }> {
		const files = this.src!.fileService;
		const texts: string[] = [];
		const done = new Set<string>();
		const flavor = { ...batch.flavor!, caseInsensitive: false };
		let all = true;
		let seen = 0;
		const isHit = (p: string) => !!batch.look?.isProtected(p) || !!builtInProtectedOf(p, batch.flavor!);
		const read = async (uri: URI, size: number | undefined): Promise<void> => {
			if (done.has(uri.path)) {
				return;
			}
			done.add(uri.path);
			if (done.size > MAX_SOURCES || (size ?? 0) > MAX_SOURCE_CHARS) {
				all = false;
				return;
			}
			try {
				const text = (await files.readFile(uri)).value.toString();
				if (text.includes('\0')) {
					all = false;
				} else {
					texts.push(text);
				}
			} catch {
				all = false;
			}
		};
		const walk = async (path: string, inside: boolean, depth: number): Promise<void> => {
			try {
				const stat = await files.resolve(URI.file(path), { resolveMetadata: true });
				if (!stat.isDirectory) {
					return read(stat.resource, stat.size);
				}
				for (const c of stat.children ?? []) {
					if (++seen > MAX_WALK || depth > 8) {
						all = false;
						return;
					}
					const hit = inside || isHit(c.resource.fsPath);
					if (c.isDirectory) {
						if (hit || (c.name !== 'node_modules' && c.name !== '.git')) {
							await walk(c.resource.fsPath, hit, depth + 1);
						}
					} else if (hit) {
						await read(c.resource, c.size);
					}
				}
			} catch {
				all = false;
			}
		};
		const full = (t: string, base?: string) => normalizeLocation(t, flavor, base ?? batch.bases[0]);
		const roots = new Set<string>();
		if (touch.found.length) {
			for (const t of touch.found) {
				for (const p of this.parts(t).filter(x => batch.hit(x, touch.cwd))) {
					const at = full(/[*?[{]/.test(p) ? p.replace(/[^\\/]*[*?[{].*$/, '') || '.' : p, touch.cwd);
					if (at) {
						roots.add(at);
					}
				}
			}
			for (const at of roots) {
				await walk(at, isHit(at), 0);
			}
		} else {
			// it names none: those inside the folders of the run, and those the output names
			for (const base of batch.bases) {
				for (const x of batch.look?.insideAll(base) ?? []) {
					await walk(x.path, true, 0);
				}
			}
			for (const line of shown.split(/\r?\n/).slice(0, 5000)) {
				const name = /^(?:(?:\+\+\+|---|==>) )?"?([^:|\t]{2,1000}?)"?(?:\s*[:|\t]|-\d+-| <==$|$)/.exec(line.trim())?.[1];
				const p = name && this.parts(name).find(x => batch.hit(x, touch.cwd));
				const at = p && full(p, touch.cwd);
				if (at) {
					roots.add(at);
				}
			}
			for (const at of roots) {
				await walk(at, true, 0);
			}
			const cwd = touch.cwd ? full(touch.cwd) : batch.bases[0];
			if (cwd) {
				await walk(cwd, false, 0);
			}
		}
		return { texts, all };
	}

	/** The words and lines of a text that shows nothing protected. */
	private ordinary(text: string): void {
		for (const { text: t } of resultStrings(text)) {
			for (const line of t.split(/\r?\n/)) {
				const x = lineOf(line);
				if (this.touched && x.length >= 6 && this.maskKnown(x, true) !== x) {
					continue; // a copy of something protected
				}
				if (x.length >= 8 && this.lines.size < MAX_ORDINARY) {
					this.lines.add(hash(x));
				}
				for (const w of wordsOf(x)) {
					if (this.words.size < MAX_ORDINARY && !this.said.has(w)) {
						this.words.add(w);
					}
				}
			}
		}
	}

	private isOrdinary(word: string): boolean {
		const w = word.toLowerCase();
		return this.words.has(w) || COMMON.has(w);
	}

	/**
	 * Remembers the telling parts of a protected text: its lines, the values of `name = value`, names and long numbers.
	 * `shown`: only what of it is there. `linesOnly`: no single words (not all of the text may come from the file).
	 * True: something of it was there.
	 */
	private learn(text: string, shown?: string, linesOnly = false): boolean {
		let any = false;
		const know = (x: string, kind: KnownKind) => {
			if (this.known.size < MAX_KNOWN_TEXTS && !this.known.has(x)) {
				this.known.set(x, kind);
				push(this.starts, x.slice(0, 4), x);
				if (x.length >= KNOWN_PART) {
					push(this.ends, x.slice(-4), x);
				}
			}
		};
		const add = (t: string, min: number, kind: KnownKind) => {
			const x = t.trim();
			if (x.length >= min && !x.includes(MARKER_WORDS) && !(kind === 'line' && this.lines.has(hash(x)))) {
				// one word is a word, also as a whole line or value (a mix of letters and digits is telling)
				const as = /^[\p{L}_-]+$/u.test(x) ? 'word' : kind;
				if (as === 'word' && this.isOrdinary(x)) {
					return;
				}
				// as it is, inside JSON, and on one line
				new Set([x, JSON.stringify(x).slice(1, -1), x.replace(/\s+/g, ' ')]).forEach(y => know(y, as));
			}
		};
		const has = (x: string) => {
			for (let i = shown!.indexOf(x); i >= 0; i = shown!.indexOf(x, i + 1)) {
				if (isWhole(shown!, i, i + x.length)) {
					return true;
				}
			}
			return false;
		};
		for (const line of text.split(/\r?\n/)) {
			const t = lineOf(line);
			const value = /^\s*[\w."'-]+\s*[=:]\s*["']?(.+?)["']?,?\s*$/.exec(t)?.[1];
			if (shown !== undefined) {
				if (t.length < 6 || !(has(t) || (t.length > KNOWN_PART && (shown.includes(t.slice(0, KNOWN_PART)) || shown.includes(t.slice(-KNOWN_PART)))))) {
					if (value && value.length >= 6 && has(value)) {
						any = true;
						add(value, 6, 'value');
					}
					continue;
				}
				any = true;
			}
			add(t, 8, 'line');
			if (value) {
				add(value, 6, 'value');
			}
			if (linesOnly) {
				continue;
			}
			// names and numbers in it
			for (const m of t.matchAll(/(?<=\S\s+)\p{Lu}[\p{L}\p{N}_-]{3,}|\b\d{5,}\b/gu)) {
				add(m[0], 4, 'word');
			}
			for (const w of t.match(/[A-Za-z0-9_\-/+.]{12,}/g) ?? []) {
				if (/\d/.test(w)) {
					add(w, 12, this.isOrdinary(w) ? 'word' : 'value');
				}
			}
		}
		return any;
	}

	/** `sure`: only lines and values, no single words. */
	private maskKnown(text: string, sure = false): string {
		if (!this.known.size && !this.namesRe) {
			return text;
		}
		const re = this.namesRe;
		return this.aside(re ? this.aside(text, t => t.replace(re, n => sure || this.isOrdinary(n) ? n : PROTECTED_IN_TEXT)) : text, named => {
			// what to take out: whole known texts, and long parts of them (a text may have been cut)
			const cuts: [number, number][] = [];
			for (let i = 0; i + 4 <= named.length; i++) {
				let end = 0;
				for (const k of this.starts.get(named.slice(i, i + 4)) ?? []) {
					let n = 4;
					while (n < k.length && k.charCodeAt(n) === named.charCodeAt(i + n)) {
						n++;
					}
					if (n === k.length ? isWhole(named, i, i + n) && !(this.known.get(k) === 'word' && (sure || this.isOrdinary(k))) : (n >= KNOWN_PART || (n >= KNOWN_PART_AT_CUT && CUT_MARK.test(named.slice(i + n, i + n + 12)))) && this.tells(n < KNOWN_PART ? k.slice(0, n) : /^[\p{L}\p{N}]/u.test(k.slice(n)) ? k.slice(0, n).replace(/[\p{L}\p{N}_-]+$/u, '') : k.slice(0, n))) {
						end = Math.max(end, i + n);
					}
				}
				if (end) {
					cuts.push([i, end]);
				}
				for (const k of this.ends.get(named.slice(i, i + 4)) ?? []) {
					let n = 4;
					while (n < k.length && i + 4 - n > 0 && k.charCodeAt(k.length - 1 - n) === named.charCodeAt(i + 3 - n)) {
						n++;
					}
					if (n >= KNOWN_PART && (n === k.length || this.tells(/[\p{L}\p{N}]$/u.test(k.slice(0, -n)) ? k.slice(-n).replace(/^[\p{L}\p{N}_-]+/u, '') : k.slice(-n)))) {
						cuts.push([i + 4 - n, i + 4]);
					}
				}
			}
			let out = '';
			let at = 0;
			for (const [from, to] of cuts.sort((a, b) => a[0] - b[0])) {
				if (to > at) {
					out += from >= at ? `${named.slice(at, from)}${PROTECTED_IN_TEXT}` : '';
					at = to;
				}
			}
			return out + named.slice(at);
		}).replace(MARKERS, '$1');
	}

	/** A part of a protected line may be how many lines begin: it tells something when one of its words is nowhere else. */
	private tells(part: string): boolean {
		const words = wordsOf(part);
		return words.length === 0 || words.some(w => !this.isOrdinary(w));
	}

	/** `mask` applied around the markers that are there already. */
	private aside(text: string, mask: (t: string) => string): string {
		return text.split(MARKER_WORDS).map(t => t ? mask(t) : t).join(MARKER_WORDS);
	}
}

/** Fields of a result that are not what a file holds. */
const NOT_CONTENT = /^(?:cwd|command|status|note|path|folder|background_id|output_file)$/;

/** The texts of a result: the values of a JSON answer, or the text itself (JSON that was cut has its line ends written out). */
function resultStrings(result: string): { key: string; text: string }[] {
	try {
		const out: { key: string; text: string }[] = [];
		const value: unknown = JSON.parse(result);
		if (value && typeof value === 'object') {
			stringsOf(value, '', out);
			return out;
		}
	} catch { /* a plain text */ }
	return [{ key: '', text: result.replace(/\\n/g, '\n').replace(/\\"/g, '"') }];
}

/** A line without the line number a tool put before it. */
function lineOf(line: string): string {
	return line.replace(/^\s*\d+\s*[|:\t]\s?/, '').trim();
}

/** The words of a text in lower case, also the parts of `camelCase` and `with-dash.names`. */
function wordsOf(text: string): string[] {
	const out: string[] = [];
	for (const w of text.match(/[\p{L}\p{N}_.-]{4,200}/gu) ?? []) {
		out.push(w.replace(/^[.-]+|[.-]+$/g, '').toLowerCase());
		for (const part of w.split(/[_.-]|(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)) {
			if (part.length >= 4) {
				out.push(part.toLowerCase());
			}
		}
	}
	return out.filter(w => w.length >= 4);
}

function push(map: Map<string, string[]>, key: string, text: string): void {
	const list = map.get(key);
	if (list) {
		list.push(text);
	} else {
		map.set(key, [text]);
	}
}

/** A known word is not masked inside a longer one ("active" in "interactive"); after \n, \t or \r in JSON a word starts. */
function isWhole(text: string, from: number, to: number): boolean {
	const word = (at: number) => /[A-Za-z0-9_]/.test(text.charAt(at));
	return !(word(from) && word(from - 1) && !/\\[nrt]$/.test(text.slice(Math.max(0, from - 2), from))) && !(word(to - 1) && word(to));
}
