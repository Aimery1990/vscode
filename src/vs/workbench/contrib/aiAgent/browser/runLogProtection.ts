/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { maskJsonTextForAi, maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { redactSecret } from '../common/agentLoop.js';
import { builtInProtectedOf, IPathFlavor, normalizeLocation } from '../common/agentProtection.js';
import { IRunLogLine, LEFT_OUT_OF_LOG } from '../common/aiAgentRunLog.js';
import { IRunLogRaw } from '../common/aiAgentRunRecorder.js';
import { ICodingToolContext, isCodingTool, RUN_COMMAND_TOOL } from '../common/codingTools.js';
import { IAgentPermissionsService, IProtectedLookup } from './agentPermissionsService.js';

/** The secrets of a tool's arguments or result are masked (the card's steps, the progress file and the run log alike). */
export function maskToolText(text: string): string {
	return maskSecretsInTextForWeb(String(maskJsonTextForAi(text)));
}

/** How a protected path is written in the log. */
export const PROTECTED_PLACE = '[protected location]';

const LEFT_OUT = `${LEFT_OUT_OF_LOG} It touches a protected location.`;
const NOT_CHECKED = `${LEFT_OUT_OF_LOG} The list of protected locations could not be read.`;

/** Arguments that hold a path (its value is checked also when it is a bare name). */
const PATH_ARG = /path|folder|^cwd$|file|attachment|^dir/i;
/** Fields AnyAgent writes itself. */
const OWN_WORDS: ReadonlySet<string> = new Set(['t', 'at', 'started_at', 'last_line_at', 'tool', 'status', 'change', 'phase', 'reason']);
/** Text values a protected result brought, kept in memory only, so that a later text that repeats them is masked. */
const MAX_KNOWN_TEXTS = 3000;

export interface IRunLogProtectionSources {
	readonly permissions: IAgentPermissionsService;
	readonly fileService: IFileService;
	/** The run's folders and grants now. */
	readonly context: () => ICodingToolContext;
	readonly mayShowProtected: (tool: string, args: Record<string, unknown>, ctx: ICodingToolContext) => Promise<boolean>;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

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
 * CI-254: what goes into the log of a run. Secrets are masked like in the card's steps. Protected locations never get
 * into the log, whatever the user allowed for the run (the rule of the project map, CI-234): the call and the result of
 * a step that touches one are left out, and their paths, and texts that came from them, are masked in everything else
 * (reasons, thinking, the plan, the answer).
 */
export class RunLogProtection {
	/** The run's API key (masked wherever it shows). */
	secret: string | undefined;
	private readonly known = new Set<string>();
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

	async clean(raws: readonly IRunLogRaw[]): Promise<IRunLogLine[]> {
		const batch = await this.batch();
		const out: { line: Record<string, unknown> & { t: string; at: string }; call?: string; result?: string }[] = [];
		for (const raw of raws) {
			const line: Record<string, unknown> & { t: string; at: string } = { ...raw.line };
			if (batch.sure && (raw.line.t === 'run_start' || raw.line.t === 'continue' || raw.line.t === 'plan')) {
				for (const w of batch.mask(JSON.stringify([line.goal, line.rules, line.items])).match(/[\p{L}\p{N}_-]+/gu) ?? []) {
					this.own.add(w);
				}
			}
			const c = raw.call;
			let call: string | undefined;
			let result: string | undefined;
			if (c) {
				const args = typeof c.args === 'string' ? c.args : JSON.stringify(c.args);
				if (!batch.sure || await this.touches(c, batch)) {
					call = batch.sure ? LEFT_OUT : NOT_CHECKED;
					delete line.changed;
					if (c.result !== undefined) {
						result = call;
						if (!c.notRun && batch.sure) {
							this.learn(c.result);
							this.learnArgs(c.args);
						}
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
		const text = (v: unknown): unknown => typeof v === 'string' ? (batch.sure ? this.maskKnown(batch.mask(maskSecretsInTextForWeb(redactSecret(v, this.secret)))) : NOT_CHECKED)
			: Array.isArray(v) ? v.map(text) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, y]) => [k, text(y)])) : v;
		return out.map(({ line, call, result }): IRunLogLine => ({
			...Object.fromEntries(Object.entries(line).map(([k, v]) => [k, OWN_WORDS.has(k) ? v : text(v)])),
			t: line.t, at: line.at,
			...(call !== undefined ? { call: this.maskKnown(call) } : {}), ...(result !== undefined ? { result: this.maskKnown(result) } : {})
		}));
	}

	// ----- one batch: the plain list of protected locations lives only as long as this object -----

	private async batch(): Promise<{ readonly sure: boolean; readonly flavor?: IPathFlavor; readonly look?: IProtectedLookup; readonly bases: readonly string[]; mask(text: string): string; hit(token: string, base?: string): boolean }> {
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
				return { sure: false, flavor, bases, mask: () => NOT_CHECKED, hit: () => true };
			}
		} catch {
			return { sure: false, flavor, bases, mask: () => NOT_CHECKED, hit: () => true };
		}
		const seen = new Map<string, boolean>();
		const hit = (token: string, base?: string): boolean => {
			const key = `${base ?? ''}|${token}`;
			let r = seen.get(key);
			if (r === undefined) {
				r = (base ? [base, ...bases] : bases.length ? bases : ['/']).some(b => {
					const p = normalizeLocation(token, flavor, b);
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
		const whole = [...written].filter(w => w.length > 1).sort((a, b) => b.length - a.length).map(w => w.endsWith('/') ? `(?<![\\w.-])${escapeRe(w.slice(0, -1))}${rest.slice(0, -1)}` : `(?<![\\w])${escapeRe(w).replace(/\\\\/g, '[\\\\/]+')}(?![\\w-])${rest}`);
		const re = whole.length ? new RegExp(whole.join('|'), flags) : undefined;
		const mask = (text: string): string => {
			const t = re ? text.replace(re, PROTECTED_PLACE) : text;
			return t.replace(/[^\s"'`<>|(){}[\],;=*?]+/g, raw => {
				if (!/[\\/]/.test(raw) && !raw.startsWith('.') && !/^id_(?:rsa|dsa|ecdsa|ed25519)|\.(?:pem|p12|pfx|jks|keystore|ppk)$/i.test(raw)) {
					return raw;
				}
				const token = raw.replace(/[.:!)]+$/, '');
				return token.length > 1 && token.length <= 1000 && this.parts(token).some(p => hit(p)) ? `${PROTECTED_PLACE}${raw.slice(token.length)}` : raw;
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

	private async touches(c: NonNullable<IRunLogRaw['call']>, batch: Awaited<ReturnType<RunLogProtection['batch']>>): Promise<boolean> {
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
		let touched = found.length > 0 || !!c.protected;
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
			this.namesRe = this.names.size ? new RegExp(`(?<![\\w./\\\\-])(?:${[...this.names].map(escapeRe).join('|')})(?![\\w-])`, 'gi') : undefined;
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
		const add = (t: string, min: number) => {
			const x = t.trim();
			if (x.length >= min && this.known.size < MAX_KNOWN_TEXTS) {
				this.known.add(x);
				const escaped = JSON.stringify(x).slice(1, -1);
				if (escaped !== x) {
					this.known.add(escaped);
				}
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
		let out = this.namesRe ? text.replace(this.namesRe, PROTECTED_PLACE) : text;
		for (const k of this.known) {
			if (out.includes(k)) {
				out = out.split(k).join('[from a protected location]');
			}
		}
		return out;
	}
}
