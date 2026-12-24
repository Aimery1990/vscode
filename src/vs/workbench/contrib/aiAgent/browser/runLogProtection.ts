/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { escapeRegExpCharacters } from '../../../../base/common/strings.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { maskJsonTextForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { redactSecret } from '../common/agentLoop.js';
import { builtInProtectedOf, IPathFlavor, normalizeLocation } from '../common/agentProtection.js';
import { IAiAgentRunRecord } from '../common/aiAgentConfig.js';
import { IRunLogLine } from '../common/aiAgentRunLog.js';
import { IRunLogCall, IRunLogRaw } from '../common/aiAgentRunRecorder.js';
import { ICodingToolContext, isCodingTool, RUN_COMMAND_TOOL } from '../common/codingTools.js';
import { mapAnswer, mapRecordTexts, PROTECTED_IN_TEXT, PROTECTED_NOT_RECORDED } from '../common/protectedRecord.js';
import { IAgentPermissionsService, IProtectedLookup } from './agentPermissionsService.js';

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
/** (a list of names ends its sentence itself) */
const MARKER_WORDS = PROTECTED_NOT_RECORDED.replace(/\.$/, '');
/** Markers next to each other become one. */
const MARKERS = new RegExp(`(${escapeRegExpCharacters(PROTECTED_IN_TEXT)})(?:(?:\\s|\\\\n|[,;|])*${escapeRegExpCharacters(PROTECTED_IN_TEXT)})+`, 'g');

export interface IRunLogProtectionSources {
	readonly permissions: IAgentPermissionsService;
	readonly fileService: IFileService;
	/** The run's folders and grants now. */
	readonly context: () => ICodingToolContext;
	readonly mayShowProtected: (tool: string, args: Record<string, unknown>, ctx: ICodingToolContext) => Promise<boolean>;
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
	private readonly known = new Set<string>();
	/** `known` by the first four characters, and the long ones by their last four. */
	private readonly starts = new Map<string, string[]>();
	private readonly ends = new Map<string, string[]>();
	/** Commands in the background that touched something protected: a later look at one shows its output. */
	private readonly jobs = new Set<string>();
	private touched = false;
	/** Names of protected items this run really used (masked also without their folder). */
	private readonly names = new Set<string>();
	private namesRe: RegExp | undefined;
	/** Words of the goal and the plan: a protected text that has them too does not take them out of the log. */
	private readonly own = new Set<string>();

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

	private addOwnWords(texts: readonly unknown[], batch: Awaited<ReturnType<RunLogProtection['batch']>>): void {
		if (batch.sure) {
			for (const w of batch.mask(JSON.stringify(texts)).match(/[\p{L}\p{N}_-]+/gu) ?? []) {
				this.own.add(w);
			}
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
		const touched = !batch.sure || await this.touches(call, batch);
		if (touched) {
			this.remember(call);
		}
		return touched;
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

	/** CI-264: a run's record as it is saved in the ticket or the workflow. */
	async record(r: IAiAgentRunRecord): Promise<IAiAgentRunRecord> {
		const mask = await this.masker();
		return { ...mapRecordTexts({ ...r, output: undefined }, mask), output: mapAnswer(r.output, mask) };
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
				if (!batch.sure || (c.judged ?? await this.touches(c, batch))) {
					call = PROTECTED_NOT_RECORDED;
					delete line.changed;
					if (c.result !== undefined) {
						result = call;
					}
					if (batch.sure && c.judged === undefined) {
						this.remember(c);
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
			...Object.fromEntries(Object.entries(line).map(([k, v]) => [k, OWN_WORDS.has(k) ? v : text(v)])),
			t: line.t, at: line.at,
			...(call !== undefined ? { call: this.maskKnown(call) } : {}), ...(result !== undefined ? { result: this.maskKnown(result) } : {})
		}));
	}

	// ----- one batch: the plain list of protected locations lives only as long as this object -----

	private async batch(): Promise<{ readonly sure: boolean; readonly flavor?: IPathFlavor; readonly look?: IProtectedLookup; readonly bases: readonly string[]; mask(text: string, card?: boolean): string; hit(token: string, base?: string, card?: boolean): boolean }> {
		const s = this.src;
		if (!s) {
			return { sure: true, bases: [], mask: t => t, hit: () => false };
		}
		const flavor = s.permissions.flavor();
		const ctx = s.context();
		const bases = [...new Set([...ctx.allowedFolders, ...ctx.readFolders ?? [], ...(ctx.workspaceFolder ? [ctx.workspaceFolder] : [])])];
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
		// `card`: in the card's record a file that is protected by its name only (".env") counts when the run used it
		const hit = (token: string, base?: string, card?: boolean): boolean => {
			const key = `${card ? 1 : 0}${base ?? ''}|${token}`;
			let r = seen.get(key);
			if (r === undefined) {
				r = (base ? [base, ...bases] : bases.length ? bases : ['/']).some(b => {
					const p = normalizeLocation(token, flavor, b);
					if (card && p) {
						const found = look.isProtected(p);
						return (!!found && !found.builtIn) || ((!!found || !!builtInProtectedOf(p, flavor)) && [...this.names].some(n => n.toLowerCase() === p.split(/[\\/]/).pop()?.toLowerCase()));
					}
					return !!p && (!!look.isProtected(p) || !!builtInProtectedOf(p, flavor));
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

	private async touches(c: IRunLogCall, batch: Awaited<ReturnType<RunLogProtection['batch']>>): Promise<boolean> {
		const s = this.src;
		if (!s || !batch.flavor) {
			return false;
		}
		const args = typeof c.args === 'string' ? {} : c.args as Record<string, unknown>;
		const cwd = typeof args.cwd === 'string' && args.cwd.trim() ? args.cwd : undefined;
		const found: string[] = [];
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
					const path = /[\\/]/.test(token) || token.startsWith('.');
					if (token && token.length <= 1000 && this.parts(token).some(p => batch.hit(p, cwd)) && (path || await this.exists(token, cwd ?? batch.bases[0], batch.flavor))) {
						found.push(token);
					}
				}
			} else if (text && text.length <= 1000 && !text.includes('\n') && (PATH_ARG.test(key) || /^(?:~|\.{0,2}[\\/]|[A-Za-z]:[\\/])/.test(text) || /^\S+[\\/]\S*$/.test(text)) && (batch.hit(text, cwd) || await this.linkHits(text, batch, isCodingTool(c.tool)))) {
				found.push(text);
			}
		}
		let touched = found.length > 0 || !!c.protected || (typeof args.background_id === 'string' && this.jobs.has(args.background_id.trim()));
		if (!touched && c.granted && !c.notRun && c.result !== undefined) {
			// something protected is allowed: a result that names it, or a command that may print it
			touched = batch.mask(c.result) !== c.result;
			if (!touched && isCodingTool(c.tool) && typeof c.args !== 'string') {
				try {
					touched = await s.mayShowProtected(c.tool, args, s.context());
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
		return touched;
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
	private async linkHits(text: string, batch: Awaited<ReturnType<RunLogProtection['batch']>>, files: boolean): Promise<boolean> {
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

	private remember(c: IRunLogCall): void {
		if (c.result === undefined || c.notRun) {
			return;
		}
		this.touched = true;
		const job = /"background_id"\s*:\s*"([^"]+)"/.exec(c.result)?.[1];
		if (job && c.tool === RUN_COMMAND_TOOL) {
			this.jobs.add(job);
		}
		this.learn(c.result);
		this.learnArgs(c.args);
	}

	private learnArgs(args: Readonly<Record<string, unknown>> | string): void {
		if (typeof args !== 'string') {
			const strings: { key: string; text: string }[] = [];
			stringsOf(args, '', strings);
			strings.filter(x => !PATH_ARG.test(x.key) && !/command|script/i.test(x.key)).forEach(x => this.learn(x.text));
		}
	}

	/** Remembers the telling parts of a protected text: its lines, the values of `name = value`, long words with digits. */
	private learn(text: string): void {
		let parts = [text];
		try {
			const o: unknown = JSON.parse(text);
			const strings: { key: string; text: string }[] = [];
			stringsOf(o, '', strings);
			parts = strings.filter(x => !/^(?:cwd|command|status|note|path|folder)$/.test(x.key)).map(x => x.text);
		} catch {
			// a plain text, or JSON that was cut
			parts = [text.replace(/\\n/g, '\n')];
		}
		const know = (x: string) => {
			if (this.known.size < MAX_KNOWN_TEXTS && !this.known.has(x)) {
				this.known.add(x);
				push(this.starts, x.slice(0, 4), x);
				if (x.length >= KNOWN_PART) {
					push(this.ends, x.slice(-4), x);
				}
			}
		};
		const add = (t: string, min: number) => {
			const x = t.trim();
			if (x.length >= min && !x.includes(MARKER_WORDS)) {
				// as it is, inside JSON, and on one line
				new Set([x, JSON.stringify(x).slice(1, -1), x.replace(/\s+/g, ' ')]).forEach(know);
			}
		};
		for (const line of parts.flatMap(p => p.split(/\r?\n/))) {
			const t = line.replace(/^\s*\d+\s*[|:\t]\s?/, '');
			add(t, 8);
			const value = /^\s*[\w."'-]+\s*[=:]\s*["']?(.+?)["']?,?\s*$/.exec(t)?.[1];
			if (value) {
				add(value, 6);
			}
			// names and numbers in it
			for (const m of t.matchAll(/(?<=\S\s+)\p{Lu}[\p{L}\p{N}_-]{3,}|\b\d{5,}\b/gu)) {
				if (!this.own.has(m[0])) {
					add(m[0], 4);
				}
			}
			for (const w of t.match(/[A-Za-z0-9_\-/+.]{12,}/g) ?? []) {
				if (/\d/.test(w)) {
					add(w, 12);
				}
			}
		}
	}

	private maskKnown(text: string): string {
		if (!this.known.size && !this.namesRe) {
			return text;
		}
		const re = this.namesRe;
		return this.aside(re ? this.aside(text, t => t.replace(re, PROTECTED_IN_TEXT)) : text, named => {
			// what to take out: whole known texts, and long parts of them (a text may have been cut)
			const cuts: [number, number][] = [];
			for (let i = 0; i + 4 <= named.length; i++) {
				let end = 0;
				for (const k of this.starts.get(named.slice(i, i + 4)) ?? []) {
					let n = 4;
					while (n < k.length && k.charCodeAt(n) === named.charCodeAt(i + n)) {
						n++;
					}
					if ((n === k.length && isWhole(named, i, i + n)) || n >= KNOWN_PART) {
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
					if (n >= KNOWN_PART) {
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

	/** `mask` applied around the markers that are there already. */
	private aside(text: string, mask: (t: string) => string): string {
		return text.split(MARKER_WORDS).map(t => t ? mask(t) : t).join(MARKER_WORDS);
	}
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
