/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { CancellationToken } from '../../../../base/common/cancellation.js';
import { describeStopReason, IAgentLoopProvider, IAgentLoopTool, IAgentToolBudget, IAgentToolCall, IAgentToolOutcome, IAgentUsage, redactSecret } from '../common/agentLoop.js';
import { fileChangeItem, IAiAgentChange, setFileChange } from '../common/aiAgentChanges.js';
import { IAiAgentTraceEntry } from '../common/aiAgentConfig.js';
import { LIST_FILES_TOOL, READ_FILE_TOOL, RUN_COMMAND_TOOL, SEARCH_FILES_TOOL, unifiedDiff } from '../common/codingTools.js';
import { callWorked, coveringTests, coveringTestsSearch, DELIVERY_CHECK, DELIVERY_EXTRA_CALLS, DELIVERY_EXTRA_TOKENS, DELIVERY_GRACE_CALLS, DELIVERY_MAX_REVIEWS, DELIVERY_REVIEW_STEPS, DELIVERY_REVIEW_TOKENS, DELIVERY_SYSTEM_PROMPT, DELIVERY_TIMEOUT_MS, deliveryMessage, deliveryRequest, deliverySkippedNotice, deliveryStepText, documentsNamedIn, goesBack, IDeliveryDocument, IDeliveryStep, isNamedFile, needsDeliveryCheck, readDeliveryReply, withoutNewWork } from '../common/deliveryCheck.js';
import { IDeliveryVerdict } from '../common/deliveryState.js';
import { IIntentTimeline } from '../common/intentPlan.js';
import { isCheckedDocument } from '../common/referenceCheck.js';
import { runAgentLoop } from './agentLoopEngine.js';
import { ILlmTransport } from './llmProviders/llmHttp.js';
import { IRepoChanges, IRepoSnapshot } from './repoEvidence.js';

/*
 * CI-252: the review of an AI Agent card's finished work (common/deliveryCheck.ts), one object per run. It records the
 * run's tool calls, makes the review call when the agent gives its answer, and says whether the agent goes back to work.
 * It uses the run's own model: a wrong "done" costs the user more than one more request, and the review is small next to
 * the run. It never fails or holds a run: an error or a timeout is a notice, and the run ends as it would without it.
 */

export interface IDeliveryHost {
	readonly transport: ILlmTransport;
	readonly provider: IAgentLoopProvider;
	readonly goal: string;
	readonly rules: string;
	readonly allowedFolders: readonly string[];
	timeline(): IIntentTimeline | undefined;
	changes(): readonly IAiAgentChange[];
	/** The name a file has in the plan and the steps. */
	shown(path: string): string;
	/** The repositories before the first change, and what differs since (none: only the file tools' changes are known). */
	repoSnapshot?(): Promise<IRepoSnapshot | undefined>;
	repoChanges?(start: IRepoSnapshot, commits: readonly string[]): Promise<IRepoChanges>;
	/** The files the run created or changed itself, and the files it read. */
	ownFiles(): { readonly created: readonly string[]; readonly changed: readonly string[]; readonly read: readonly string[] };
	/** The read tools the card has (never one that asks the user: what is refused is not read). */
	readonly readTools: readonly IAgentLoopTool[];
	read(tool: string, args: Record<string, unknown>, token: CancellationToken): Promise<{ readonly text: string; readonly isError: boolean }>;
	/** Whether a command line can only read. */
	isReadCommand(command: string): boolean;
	isReadTool(tool: string): boolean;
	mask(text: string): string;
	/** The tokens of the run so far (toward its limit). */
	tokens(): number;
}

export interface IDeliveryReply {
	/** The message that sends the agent back to work; undefined: the answer is taken. */
	readonly retry?: string;
	readonly subUsage?: Readonly<Record<string, IAgentUsage>>;
	/** For the step list. */
	readonly entry?: Pick<IAiAgentTraceEntry, 'args' | 'text' | 'isError' | 'durationMs' | 'sub'>;
	readonly notice?: string;
}

/** At most this many documents of a request are read. */
const MAX_DOCUMENTS = 4;

export class DeliveryCheck {
	private readonly steps: IDeliveryStep[] = [];
	private verdict: IDeliveryVerdict | undefined;
	private reviews = 0;
	private sentBack = 0;
	private stepsAtAsk = 0;
	private stepsAtReview = -1;
	private tokensAtAsk = 0;
	private extraTokens = 0;
	private extraCalls = 0;
	private callsAfterLimit = 0;
	private start: Promise<IRepoSnapshot | undefined> | undefined;
	/** The files and commits of the steps, by step number. */
	private readonly made = new Map<number, { readonly files: readonly string[]; readonly commits: readonly string[] }>();

	constructor(private readonly host: IDeliveryHost) { }

	/** The last review of the run (undefined: none ran). */
	get result(): IDeliveryVerdict | undefined {
		return this.verdict;
	}

	/** Whether the agent was sent back to work by the review. */
	get wentBack(): boolean {
		return this.sentBack > 0;
	}

	/** Before a call that may change something for the first time: how the repositories are now. */
	async beforeCall(call: IAgentToolCall): Promise<void> {
		if (this.start || !this.host.repoSnapshot || (call.name === RUN_COMMAND_TOOL ? this.host.isReadCommand(String(call.args.command ?? '')) : this.host.isReadTool(call.name))) {
			return;
		}
		this.start = this.host.repoSnapshot().catch(() => undefined);
		await this.start;
	}

	/**
	 * What commands changed goes into the steps and the changes: the text before the run against the text now, for each
	 * file a step of this run changed or committed. What else differs (somebody else, a pull) is only named.
	 */
	private async withCommandChanges(): Promise<{ changes: readonly IAiAgentChange[]; created: string[]; changed: string[]; others: string[] }> {
		const { host, steps, made } = this;
		const own = host.ownFiles();
		const none = { changes: host.changes(), created: [...own.created], changed: [...own.changed], others: [] };
		const start = await this.start;
		const commits = [...made.values()].flatMap(m => m.commits);
		if (!start || !host.repoChanges) {
			return none;
		}
		let found: IRepoChanges;
		try {
			found = await host.repoChanges(start, commits);
		} catch {
			return none;
		}
		const dirty = new Set(start.repos.flatMap(r => [...r.texts.keys()].map(rel => `${r.root.replace(/[/\\]+$/, '')}/${rel}`)));
		const mine = new Set(own.changed);
		steps.forEach((s, i) => {
			const m = made.get(s.no);
			m?.files.forEach(f => mine.add(f));
			// "edit and commit" in one command: a committed file no step is known to have changed was changed by it
			const fresh = (m?.commits ?? []).flatMap(id => found.commits.get(id) ?? []).filter(f => !mine.has(f) && !dirty.has(f.replace(/\\/g, '/')) && found.files.some(x => x.path === f));
			if (fresh.length) {
				fresh.forEach(f => mine.add(f));
				steps[i] = { ...s, changed: [...new Set([...s.changed, ...fresh.map(f => host.shown(f))])] };
			}
		});
		let changes = host.changes();
		const others: string[] = [];
		for (const f of found.files) {
			const shown = host.shown(f.path);
			if (mine.has(f.path)) {
				changes = setFileChange(changes, f.path, fileChangeItem(f.path, f.before, f.after, RUN_COMMAND_TOOL, unifiedDiff(shown, f.before, f.after), shown));
			} else {
				others.push(shown);
			}
		}
		if (found.more) {
			others.push(`and ${found.more} more`);
		}
		const real = found.files.filter(f => mine.has(f.path));
		return {
			changes, others,
			created: [...new Set([...own.created, ...real.filter(f => f.before === undefined).map(f => f.path)])],
			changed: [...new Set([...own.changed, ...real.map(f => f.path)])]
		};
	}

	/** Records a tool call of the agent that ran. */
	note(call: IAgentToolCall, outcome: IAgentToolOutcome): void {
		const last = this.host.timeline()?.entries.filter(e => e.k === 'step').at(-1);
		if (last?.k !== 'step' || last.no === undefined || outcome.blocked || outcome.notRun) {
			return;
		}
		const command = call.name === RUN_COMMAND_TOOL && typeof call.args.command === 'string' ? call.args.command : undefined;
		if (outcome.changedFiles?.length || outcome.commits?.length) {
			this.made.set(last.no, { files: command !== undefined ? outcome.changedFiles ?? [] : [], commits: (outcome.commits ?? []).map(c => c.id) });
		}
		this.steps.push({
			no: last.no, tool: call.name,
			call: this.host.mask((command ?? JSON.stringify(call.args)).slice(0, 4000)),
			text: outcome.text.length > 6000 ? `${outcome.text.slice(0, 2000)}\n...\n${outcome.text.slice(-4000)}` : outcome.text,
			ok: callWorked(outcome.text, !!outcome.isError),
			readOnly: command !== undefined ? this.host.isReadCommand(command) : this.host.isReadTool(call.name),
			changed: outcome.realChange ? outcome.made?.length ? outcome.made : [call.name] : []
		});
	}

	/** Before a call while the agent works on what the review found: 'finish': tell it to finish; 'stop': the call is not run any more. */
	extraWork(): 'finish' | 'stop' | undefined {
		if (!this.sentBack) {
			return undefined;
		}
		if (++this.extraCalls <= DELIVERY_EXTRA_CALLS && this.extraTokens + this.host.tokens() - this.tokensAtAsk <= DELIVERY_EXTRA_TOKENS) {
			return undefined;
		}
		return ++this.callsAfterLimit > DELIVERY_GRACE_CALLS ? 'stop' : this.callsAfterLimit === 1 ? 'finish' : undefined;
	}

	/** The agent gave its answer: the review (when the run has something to review), and what follows from it. */
	async onAnswer(budget: IAgentToolBudget | undefined, token: CancellationToken): Promise<IDeliveryReply> {
		const t = this.host.timeline();
		if (!needsDeliveryCheck(t, this.steps) || token.isCancellationRequested) {
			return {};
		}
		let out: IDeliveryReply = {};
		// an answer without new work since the last review is not reviewed again: what that one found still holds
		const work = this.steps.slice(Math.max(0, this.stepsAtReview)).some(s => !s.readOnly);
		if (this.stepsAtReview < 0 || (work && this.reviews < DELIVERY_MAX_REVIEWS)) {
			out = await this.review(t, budget, token);
			if (token.isCancellationRequested) {
				return out;
			}
		}
		const v = this.verdict;
		const canGoOn = (budget?.stepsLeft === undefined || budget.stepsLeft >= 2) && (budget?.tokensLeft === undefined || budget.tokensLeft > 0) && !this.callsAfterLimit;
		const back = !!v && !out.notice && canGoOn && goesBack(v, { sentBack: this.sentBack, stepsAtAsk: this.stepsAtAsk, before: this.asked }, this.steps);
		if (out.entry && !out.notice) {
			out = { ...out, entry: { ...out.entry, text: deliveryStepText(v, back) } };
		}
		if (!back) {
			return out;
		}
		const message = deliveryMessage(v, this.sentBack > 0);
		this.extraTokens += this.sentBack ? this.host.tokens() - this.tokensAtAsk : 0;
		this.tokensAtAsk = this.host.tokens();
		this.sentBack++;
		this.stepsAtAsk = this.steps.length;
		this.asked = v;
		return { ...out, retry: message };
	}
	private asked: IDeliveryVerdict | undefined;

	private async review(t: IIntentTimeline, budget: IAgentToolBudget | undefined, token: CancellationToken): Promise<IDeliveryReply> {
		const started = Date.now();
		const { host, steps } = this;
		const model = host.provider.model;
		const n = ++this.reviews;
		let usage: IAgentUsage | undefined;
		let shown = '';
		const failed = (why: string): IDeliveryReply => {
			const error = redactSecret(why, host.provider.apiKey);
			this.verdict = this.verdict && withoutNewWork(this.verdict, t, steps, this.stepsAtAsk);
			this.stepsAtReview = steps.length;
			return { notice: deliverySkippedNotice(error), ...(usage ? { subUsage: { [model]: usage } } : {}), entry: { args: shown, text: deliveryStepText(undefined, false, error), isError: true, durationMs: Date.now() - started, sub: { tool: DELIVERY_CHECK, model, step: n } } };
		};
		try {
			const own = await this.withCommandChanges();
			const [documents, tests] = await Promise.all([this.documents(own.changed, token), this.existingTests(own, token)]);
			const input = { goal: host.goal, rules: host.rules, documents, timeline: t, steps, changes: own.changes, otherChanges: own.others, tests };
			const request = deliveryRequest(input);
			shown = host.mask(request.shown);
			const text = host.mask(request.text);
			// CJK text has about one token per character, code about one per four
			if (budget?.tokensLeft !== undefined && budget.tokensLeft < text.length / 2) {
				return failed('Not enough tokens are left in the token limit of this run.');
			}
			const tools = request.lookUp ? host.readTools.filter(x => x.name === READ_FILE_TOOL || x.name === SEARCH_FILES_TOOL || x.name === LIST_FILES_TOOL) : [];
			const r = await runAgentLoop(host.transport, {
				provider: host.provider, systemPrompt: DELIVERY_SYSTEM_PROMPT, userMessage: text, tools, effort: 'default',
				maxSteps: tools.length ? DELIVERY_REVIEW_STEPS : 1, timeLimitMs: DELIVERY_TIMEOUT_MS,
				maxTotalTokens: Math.min(DELIVERY_REVIEW_TOKENS, budget?.tokensLeft ?? DELIVERY_REVIEW_TOKENS),
				...(tools.length ? { longRun: { wrapUp: { fraction: 0.85, reserveSteps: 1, toolsOffAtStepsLeft: 1 } } } : {})
			}, {
				invokeTool: async (call, tk) => tools.some(x => x.name === call.name) ? host.read(call.name, call.args, tk) : { text: 'Not run: only the read tools can be used here.', isError: true }
			}, token);
			if (r.steps > 0) {
				usage = r.usage;
			}
			if (r.stopReason !== 'done' && r.stopReason !== 'token_budget') {
				return failed(r.error || describeStopReason(r.stopReason));
			}
			const verdict = readDeliveryReply(r.finalText, input);
			if (typeof verdict === 'string') {
				return failed(`${verdict}. Reply: ${r.finalText.slice(0, 300)}`);
			}
			this.verdict = verdict;
			this.stepsAtReview = steps.length;
			return { ...(usage ? { subUsage: { [model]: usage } } : {}), entry: { args: shown, text: '', durationMs: Date.now() - started, sub: { tool: DELIVERY_CHECK, model, step: n } } };
		} catch (err) {
			return failed(err instanceof Error ? err.message : String(err));
		}
	}

	/** The documents the request names, whole; not those the run itself wrote. One that may not be read is left out. */
	private async documents(changed: readonly string[], token: CancellationToken): Promise<IDeliveryDocument[]> {
		const { host } = this;
		if (!host.readTools.some(x => x.name === READ_FILE_TOOL)) {
			return [];
		}
		const own = host.ownFiles();
		const names = documentsNamedIn(`${host.goal}\n${host.rules}`).filter(d => !changed.some(p => isNamedFile(p, d)));
		const out: IDeliveryDocument[] = [];
		for (const d of names) {
			// the file the agent read under this name, else the name as it is, else in the card's folders
			const read = own.read.find(p => isCheckedDocument(p) && isNamedFile(p, d));
			for (const path of read ? [read] : /^(?:[/~\\]|[A-Za-z]:)/.test(d) ? [d] : host.allowedFolders.map(f => `${f.replace(/[/\\]+$/, '')}/${d.replace(/^\.\//, '')}`)) {
				const text = out.length < MAX_DOCUMENTS && !out.some(x => x.name === path) ? await this.readJson(READ_FILE_TOOL, { path, whole_text: true }, token) : undefined;
				if (typeof text?.text === 'string' && text.text.trim()) {
					out.push({ name: path, text: text.text });
					break;
				}
			}
		}
		return out;
	}

	/** Existing test files that name a file this run changed (looked up in the project; no model call). */
	private async existingTests(own: { readonly created: readonly string[]; readonly changed: readonly string[] }, token: CancellationToken): Promise<string[]> {
		const { host } = this;
		const search = coveringTestsSearch(own.changed.filter(p => !own.created.includes(p)));
		if (!search || !host.readTools.some(x => x.name === SEARCH_FILES_TOOL)) {
			return [];
		}
		const folders = host.allowedFolders.filter(f => own.changed.some(p => p.startsWith(f.replace(/[/\\]+$/, '')))).slice(0, 2);
		const found: string[] = [];
		for (const folder of folders) {
			const r = await this.readJson(SEARCH_FILES_TOOL, { ...search, is_regex: true, case_sensitive: true, folder }, token);
			found.push(...(Array.isArray(r?.matches) ? r.matches.filter((m): m is string => typeof m === 'string') : []));
		}
		return coveringTests(found, own.created);
	}

	private async readJson(tool: string, args: Record<string, unknown>, token: CancellationToken): Promise<Record<string, unknown> | undefined> {
		try {
			const r = await this.host.read(tool, args, token);
			const o: unknown = r.isError ? undefined : JSON.parse(r.text);
			return o && typeof o === 'object' ? o as Record<string, unknown> : undefined;
		} catch {
			return undefined;
		}
	}
}
