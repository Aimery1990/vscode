/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { StringSHA1 } from '../../../../base/common/hash.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { dirname, joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { extractTicketFields, ITicketChangeRecord, ITicketFieldChange, parseTicketChangeRecords, summarizeTicketChangeRecords } from '../../workspacesExplorer/common/ticketChangeLog.js';
import { TICKET_FIELD_VERSIONS_SUFFIX } from '../../workspacesExplorer/common/ticketFieldStore.js';
import { readTicketFieldVersion } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { gunzip, readTicketFileResolvedIfExists } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import {
	changeRecordOf, entryWithRecords, hiddenTextMask, isChangeOfRun, mapRunRecords, mapRunTexts, mayHoldRunRecord, runRecordsIn, textsOf, withoutRunLines, withoutRunTexts
} from '../common/oldRunRecords.js';
import { IAgentPermissionsService } from './agentPermissionsService.js';
import { ICodingToolsService } from './codingToolsService.js';
import { RunLogProtection } from './runLogProtection.js';

type JsonObject = Record<string, unknown>;
/**
 * `protected`: the run touched a protected location, or its texts name one. `unknown`: not everything it did is in it
 * (an earlier round, a step list that was cut), so nobody can say where its texts come from.
 */
type Origin = 'clean' | 'protected' | 'unknown';
interface IJudged {
	readonly origin: Origin;
	/** What must not show elsewhere either. */
	readonly hidden: readonly string[];
	/** Without the names of protected locations (a clean one). */
	readonly plain?: JsonObject;
}

export const IOldRunProtection = createDecorator<IOldRunProtection>('anyagentOldRunProtection');

/**
 * CI-272 (ANYAG-1074): results of AI Agent runs from before CI-264 may hold what came from a protected location. They
 * stay in the user's files as they are; copies of them (the change log, its versions, AnyAgent Web, the AI's tools) do not.
 */
export interface IOldRunProtection {
	readonly _serviceBrand: undefined;
	/** The values of a change as they may be written into the change log and its versions. */
	changes(ticketFolder: URI, changes: readonly ITicketFieldChange[]): Promise<ITicketFieldChange[]>;
	/** One value of a ticket as it may be kept as a version. */
	value(ticketFolder: URI, text: string): Promise<string>;
	/** A text of a ticket's work log (one entry with or without its heading, a summary of it) as it may be shown. */
	workLog(ticketFolder: URI, text: string): Promise<string>;
	/** One change record of an entry, and the full values it names. */
	record(ticketFolder: URI, record: ITicketChangeRecord): Promise<ITicketChangeRecord>;
	/** The answer of a tool or of a web method: results that hold protected content, and work log texts read from files (`about`: the arguments, which may name such a file). */
	answer<T>(answer: T, about?: unknown, ticketFolder?: URI): Promise<T>;
}

const NOTHING: IJudged = { origin: 'clean', hidden: [] };
/** So many judged values are remembered (the versions of a value never change). */
const KEPT = 500;
const WORK_LOG_PATH = /(?:^|[\s"'`(=:])((?:\/|[A-Za-z]:[\\/])[^"'`]*?)[\\/]\.agents[\\/](?:Worklogs|work_?log\.md|summary\.md|fields[\\/][^\\/]+\.versions)\b/g;

export class OldRunProtection extends Disposable implements IOldRunProtection {
	declare readonly _serviceBrand: undefined;

	private readonly judged = new Map<string, Promise<IJudged>>();
	private readonly files = new Map<string, Promise<readonly string[]>>();
	private rules = 0;

	constructor(
		@IFileService private readonly fileService: IFileService,
		@IAgentPermissionsService private readonly permissions: IAgentPermissionsService,
		@ICodingToolsService private readonly codingTools: ICodingToolsService
	) {
		super();
		this._register(permissions.onDidChange(() => { this.rules++; this.judged.clear(); this.files.clear(); }));
	}

	private protectionOf(ticketFolder: URI, used: readonly string[]): RunLogProtection {
		// (relative paths of a card start in its workspace: the folders above the ticket)
		const bases = [ticketFolder];
		for (let i = 0; i < 4 && dirname(bases[i]).path.split('/').length > 3; i++) {
			bases.push(dirname(bases[i]));
		}
		const realFolders = new Map<string, Promise<string | undefined>>();
		return new RunLogProtection({
			permissions: this.permissions, fileService: this.fileService, mayShowProtected: (tool, args, ctx) => this.codingTools.mayShowProtected(tool, args, ctx),
			context: () => ({ allowedFolders: [...bases.map(b => b.fsPath), ...used], permissions: [], who: '', whereToAdd: '', realFolders })
		});
	}

	private judge(ticketFolder: URI, record: JsonObject): Promise<IJudged> {
		if (record.protectedLeftOut === true) {
			return Promise.resolve(NOTHING);
		}
		const sha = new StringSHA1();
		sha.update(JSON.stringify(record));
		const key = `${ticketFolder.toString()} ${sha.digest()}`;
		let j = this.judged.get(key);
		if (!j) {
			j = this.judgeNow(ticketFolder, record);
			this.judged.set(key, j);
			if (this.judged.size > KEPT) {
				this.judged.delete(this.judged.keys().next().value!);
			}
		}
		return j;
	}

	private async judgeNow(ticketFolder: URI, record: JsonObject): Promise<IJudged> {
		const trace = (Array.isArray(record.trace) ? record.trace : []).filter((t): t is JsonObject => !!t && typeof t === 'object' && (t.kind === 'tool' || t.kind === 'blocked') && typeof t.tool === 'string');
		const calls = trace.map(t => {
			let args: Record<string, unknown> | string = String(t.args ?? '');
			try {
				const parsed: unknown = JSON.parse(args || '{}');
				args = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, unknown> : args;
			} catch { /* cut off, or as the model sent it */ }
			return { tool: String(t.tool), args, result: String(t.text ?? ''), notRun: t.kind === 'blocked', granted: true };
		});
		// (the folders the run worked in were allowed for it)
		const used = new Set(calls.flatMap(c => typeof c.args === 'string' ? [] : [c.args.cwd, c.args.path, c.args.folder, c.args.from_path, c.args.to_path]).filter((p): p is string => typeof p === 'string' && /^(?:[\\/]|[A-Za-z]:[\\/])/.test(p)));
		const protection = this.protectionOf(ticketFolder, [...used].slice(0, 200));
		const touched = await protection.touchedCalls(calls);
		const progress = record.progress && typeof record.progress === 'object' ? record.progress as JsonObject : undefined;
		const output = textsOf(record.output);
		if (touched.some(Boolean)) {
			return { origin: 'protected', hidden: [...output, ...textsOf(progress?.text), ...calls.filter((c, i) => touched[i] && !c.notRun).flatMap(c => textsOf(c.result))] };
		}
		const plain = await this.withoutNames(protection, record);
		const complete = Number(record.toolCalls ?? 0) <= trace.filter(t => !t.sub).length && !(Number(record.round) > 1) && !(Number(progress?.rounds) > 1) && calls.every(c => typeof c.args !== 'string');
		if (complete) {
			return { origin: 'clean', hidden: [], ...(plain !== record ? { plain } : {}) };
		}
		return plain !== record ? { origin: 'protected', hidden: [...output, ...textsOf(progress?.text)] } : { origin: 'unknown', hidden: output };
	}

	private async withoutNames(protection: RunLogProtection, record: JsonObject): Promise<JsonObject> {
		const texts = new Set<string>();
		mapRunTexts(record, t => { texts.add(t); return t; });
		const mask = await protection.pathMasker();
		const masked = new Map([...texts].map(t => [t, mask(t)]));
		return mapRunTexts(record, t => masked.get(t) ?? t);
	}

	/** `unknown`: also results nobody can judge are taken out. `hidden` collects what was taken out. */
	private async clean<T>(ticketFolder: URI, value: T, unknown: boolean, hidden: string[] = []): Promise<T> {
		const records = runRecordsIn(value);
		if (!records.length) {
			return value;
		}
		const judged = new Map(await Promise.all(records.map(async (r): Promise<[JsonObject, IJudged]> => [r, await this.judge(ticketFolder, r)])));
		const byText = new Map([...judged].map(([r, j]) => [JSON.stringify(r), j]));
		return mapRunRecords(value, r => {
			const j = judged.get(r) ?? byText.get(JSON.stringify(r)) ?? NOTHING;
			if (j.origin === 'clean' || (j.origin === 'unknown' && !unknown)) {
				return j.plain ?? r;
			}
			hidden.push(...j.hidden);
			return withoutRunTexts(r);
		}) as T;
	}

	async value(ticketFolder: URI, text: string): Promise<string> {
		return mayHoldRunRecord(text) ? this.clean(ticketFolder, text, true) : text;
	}

	async changes(ticketFolder: URI, changes: readonly ITicketFieldChange[]): Promise<ITicketFieldChange[]> {
		if (!changes.some(c => mayHoldRunRecord(c.oldValue) || mayHoldRunRecord(c.newValue))) {
			return [...changes];
		}
		const hidden: string[] = [];
		const out: ITicketFieldChange[] = [];
		for (const c of changes) {
			out.push({ ...c, oldValue: await this.clean(ticketFolder, c.oldValue, true, hidden), newValue: await this.clean(ticketFolder, c.newValue, true, hidden) });
		}
		// (another card of the ticket may show the same answer)
		const mask = hiddenTextMask(hidden);
		return hidden.length ? out.map(c => mayHoldRunRecord(c.oldValue) || mayHoldRunRecord(c.newValue) ? c : { ...c, oldValue: mask(c.oldValue), newValue: mask(c.newValue) }).filter(c => c.oldValue !== c.newValue) : out;
	}

	async record(ticketFolder: URI, r: ITicketChangeRecord): Promise<ITicketChangeRecord> {
		if (!isChangeOfRun(r)) {
			return r;
		}
		const full = async (path: string | undefined, short: string | undefined) => path ? readTicketFieldVersion(this.fileService, ticketFolder, path) : r.kind === 'inline' || r.kind === 'list' || !short ? short ?? '' : undefined;
		const [oldValue, newValue] = await Promise.all([full(r.oldPath, r.old), full(r.newPath, r.new)]);
		if (oldValue === undefined || newValue === undefined) {
			return changeRecordOf(r, undefined, undefined);
		}
		const [o, n] = await Promise.all([this.value(ticketFolder, oldValue), this.value(ticketFolder, newValue)]);
		return o === oldValue && n === newValue ? r : changeRecordOf(r, o, n);
	}

	private async entry(ticketFolder: URI, text: string): Promise<string> {
		const records = parseTicketChangeRecords(text);
		if (!records.length) {
			return this.summaryLine(ticketFolder, text);
		}
		const next = await Promise.all(records.map(r => this.record(ticketFolder, r)));
		return next.some((r, i) => r !== records[i]) ? entryWithRecords(text, next) : text;
	}

	/** The short entry in worklog.md: its summary is made again from the log file it names. */
	private async summaryLine(ticketFolder: URI, text: string): Promise<string> {
		const file = /^- \*\*Log File\*\*: \[([^\]\\/]+\.log)\]/m.exec(text)?.[1];
		if (file && /^- \*\*Summary\*\*: .*\{\s*"/m.test(text)) {
			try {
				const records = parseTicketChangeRecords((await this.fileService.readFile(joinPath(ticketFolder, '.agents', 'Worklogs', file))).value.toString());
				const next = await Promise.all(records.map(r => this.record(ticketFolder, r)));
				if (records.length) {
					const words = summarizeTicketChangeRecords(next);
					return next.some((r, i) => r !== records[i]) ? text.replace(/^(- \*\*Summary\*\*: ).*$/m, (_, head: string) => head + (words.length > 200 ? `${words.slice(0, 197)}...` : words)) : text;
				}
			} catch { /* the log file is gone */ }
		}
		return withoutRunLines(text);
	}

	async workLog(ticketFolder: URI, text: string): Promise<string> {
		return (await this.maskOf(ticketFolder))(await this.entry(ticketFolder, text));
	}

	/** The mask for what was taken out of the results this ticket has or had. */
	private async maskOf(ticketFolder: URI): Promise<(text: string) => string> {
		const agents = joinPath(ticketFolder, '.agents');
		const hidden: string[] = [];
		const read = async (file: URI, mtime: number, texts: () => Promise<readonly string[]>) => {
			const key = `${file.toString()} ${mtime} ${this.rules}`;
			let f = this.files.get(key);
			if (!f) {
				f = (async () => {
					const found: string[] = [];
					for (const t of await texts()) {
						if (mayHoldRunRecord(t)) {
							await this.clean(ticketFolder, t, true, found);
						}
					}
					return found;
				})().catch(() => []);
				this.files.set(key, f);
				if (this.files.size > 5000) {
					this.files.delete(this.files.keys().next().value!);
				}
			}
			hidden.push(...await f);
		};
		const filesIn = async (dir: URI) => {
			try {
				return ((await this.fileService.resolve(dir, { resolveMetadata: true })).children ?? []);
			} catch {
				return [];
			}
		};
		const text = async (file: URI) => (await this.fileService.readFile(file)).value.toString();
		await Promise.all((await filesIn(joinPath(agents, 'fields'))).filter(d => d.isDirectory && d.name.endsWith(TICKET_FIELD_VERSIONS_SUFFIX)).map(async d => {
			for (const f of await filesIn(d.resource)) {
				await read(f.resource, f.mtime, async () => [f.name.endsWith('.gz') ? await gunzip((await this.fileService.readFile(f.resource)).value.buffer) : await text(f.resource)]);
			}
		}));
		await Promise.all((await filesIn(joinPath(agents, 'Worklogs'))).filter(x => x.name.endsWith('.log')).map(f => read(f.resource, f.mtime, async () => {
			const t = await text(f.resource);
			return mayHoldRunRecord(t) ? parseTicketChangeRecords(t).flatMap(r => [r.old ?? '', r.new ?? '']) : [];
		})));
		const now = await readTicketFileResolvedIfExists(this.fileService, joinPath(agents, 'ticket.md'));
		if (now && mayHoldRunRecord(now)) {
			for (const f of extractTicketFields('ticket.md', now).values()) {
				await this.clean(ticketFolder, f.value, true, hidden);
			}
		}
		return hiddenTextMask([...new Set(hidden)]);
	}

	async answer<T>(answer: T, about?: unknown, ticketFolder: URI = URI.file('/')): Promise<T> {
		const json = JSON.stringify([about ?? null, answer ?? null]);
		let out: unknown = answer;
		if (mayHoldRunRecord(json)) {
			const hidden: string[] = [];
			out = await this.clean(ticketFolder, out, false, hidden);
			if (hidden.length) {
				const mask = hiddenTextMask(hidden);
				out = mapTexts(out, mask);
			}
		}
		if (/[\\/]\.agents[\\/]/.test(json)) {
			const folders = new Map<string, URI>();
			mapTexts([about, answer], t => {
				for (const line of t.split('\n')) {
					for (const [, at] of line.includes('.agents') ? line.matchAll(WORK_LOG_PATH) : []) {
						if (folders.size < 20) {
							folders.set(at, URI.file(at));
						}
					}
				}
				return t;
			});
			for (const folder of folders.values()) {
				const mask = await this.maskOf(folder);
				out = mapTexts(out, t => mask(withoutRunLines(t)));
			}
		}
		return out as T;
	}
}

/** (keys stay; a JSON text is changed inside, so that it stays one) */
function mapTexts(value: unknown, change: (t: string) => string): unknown {
	if (typeof value === 'string') {
		if (/^\s*[{[]/.test(value)) {
			try {
				const parsed: unknown = JSON.parse(value);
				const next = mapTexts(parsed, change);
				return JSON.stringify(next) === JSON.stringify(parsed) ? value : JSON.stringify(next, null, /^\s*[{[]\r?\n( +|\t)/.exec(value)?.[1]);
			} catch { /* a plain text */ }
		}
		return change(value);
	}
	return Array.isArray(value) ? value.map(v => mapTexts(v, change)) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([k, v]) => [k, mapTexts(v, change)])) : value;
}

registerSingleton(IOldRunProtection, OldRunProtection, InstantiationType.Delayed);
