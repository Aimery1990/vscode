/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, AgentStopReason, describeStopReason } from '../../common/agentLoop.js';
import { PROTECTED_NOT_RECORDED } from '../../common/protectedRecord.js';
import { errorAsReason } from '../../common/writtenCalls.js';
import { answerByCode, answerOfTask, NOT_READ, withDoubt, withOpenPoints } from '../../common/orchestration/answerText.js';
import { answerLacksMessage, answerWrongMessage } from '../../common/orchestration/checkText.js';
import { IJobRequirement, leafTasks, tokensOf } from '../../common/orchestration/jobModel.js';
import { writerRequest } from '../../common/orchestration/jobPrompts.js';
import { WRITER_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { inOneLine, listed } from '../../common/orchestration/textParts.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { IJobEngine } from './taskWorker.js';
import type { ITextCheck } from './verification.js';

/*
 * AI-07: what the user reads at the end. A job of one task: the text of the one who did it (it was checked with the
 * work). Several tasks: the Writer puts the results together; it sees what was done, how it was tested and what is open,
 * and its text is checked like any other. A stopped job: the program says what is there, without a model call.
 */

/** Turns of the Writer: its text, one correction, and an answer in a fixed form that needs a second try. */
const WRITER_TURNS = 6;
const WRITER = 'answer';

export class FinalAnswer {
	/** `owed`: what the user only wants to be told and no result says in full: this answer has to, and it is read for it. */
	constructor(private readonly e: IJobEngine, private readonly owed: readonly IJobRequirement[] = []) { }

	async give(stopped: AgentStopReason | undefined): Promise<string> {
		const { store } = this.e;
		if (this.e.single()) {
			return answerOfTask(store.job.tasks[0], store.job);
		}
		if (stopped) {
			return answerByCode(store.job);
		}
		store.add({ e: 'phase', phase: 'writing' });
		const text = await this.write();
		return text.trim() ? withOpenPoints(text, store.job) : answerByCode(store.job);
	}

	/** Reads the text for what it owes, and says so of each requirement. What it does not say is returned, or why nobody could look. */
	private async isSaid(text: string): Promise<Pick<ITextCheck, 'unfinished'> & { readonly lacks: readonly string[] }> {
		const { checks, store, token } = this.e;
		const lines = (r: IJobRequirement) => r.doneWhen.length ? r.doneWhen : [r.title];
		const said = await checks.notSaid(this.owed.flatMap(lines), text, token);
		for (const r of token.isCancellationRequested ? [] : this.owed) {
			const open = lines(r).filter(l => said.lacks.includes(l));
			const state = open.length ? 'partly' : 'met';
			// (nobody looked: that does not say that the answer lacks it)
			const why = said.unfinished === undefined ? undefined : NOT_READ;
			if (r.state !== state || r.missing !== (inOneLine(open) || undefined) || (r.why === NOT_READ) !== (why === NOT_READ)) {
				store.add({ e: 'req_state', id: r.id, state, ...(open.length ? { missing: inOneLine(open) } : {}), ...(why ? { why } : {}) });
			}
		}
		return said;
	}

	private async write(): Promise<string> {
		const { host, store, budget, transport, token, checks } = this.e;
		const { answerTool } = host.options;
		const worker = host.worker(WRITER, 'writer');
		let corrected = false;
		/** What the check has against the newest text, and why it was not finished. */
		let doubt: string | undefined;
		let unfinished: string | undefined;
		/** The newest text of a card without a fixed form, and the newest answer of one with it. */
		let written = '';
		let given: { readonly value: unknown } | undefined;
		/** Why the last try is no answer in that form. */
		let unformed = '';
		const look = async (text: string) => {
			doubt = unfinished = undefined;
			const [check, said] = await Promise.all([checks.checkAnswer(undefined, text, worker, token), this.isSaid(text)]);
			doubt = check.wrong;
			unfinished = check.unfinished ?? said.unfinished;
			return [doubt ? answerWrongMessage(doubt) : '', said.lacks.length ? answerLacksMessage(said.lacks) : ''].filter(x => x).join('\n\n') || undefined;
		};
		let looking: Promise<string | undefined> | undefined;
		/** What is wrong with the text, once. What is still wrong after that is told to the user. */
		const wrong = async (text: string) => {
			const first = !corrected;
			corrected = true;
			if (!first && doubt) {
				store.add({ e: 'note', text: `The answer was written again. ${doubt}` });
			}
			looking = look(text);
			const problem = await looking;
			return first ? problem : undefined;
		};
		const lost = store.job.round > 1 ? leafTasks(store.job).filter(t => t.resultInFull === undefined && t.result?.includes(PROTECTED_NOT_RECORDED)) : [];
		if (lost.length) {
			store.add({ e: 'note', text: `The answer was written without what ${listed(lost.map(t => `"${t.title}"`))} read in protected locations: it is not saved for Continue. A new run reads it again.` });
		}
		let started = 0;
		const time = budget.timeLeftMs();
		try {
			const result = await runAgentLoop(transport, {
				provider: host.provider, systemPrompt: WRITER_PROMPT, effort: host.loop.effort, reach: host.loop.reach, languageRule: host.loop.languageRule,
				userMessage: writerRequest(store.job, { rules: host.rules, language: host.language, answerTool, owed: this.owed }),
				tools: host.loop.tools.filter(t => t.name === answerTool), maxSteps: WRITER_TURNS, ...(time !== undefined ? { timeLimitMs: time } : {})
			}, {
				tokenLimit: () => budget.tokenLimitFor(WRITER),
				invokeTool: async (call, t, b) => {
					const formed = await worker.invokeTool({ ...call, id: `${WRITER}/${call.id}` }, t, b);
					if (!formed.final) {
						unformed = formed.text;
						return formed;
					}
					given = { value: call.args.answer };
					const problem = await wrong(JSON.stringify(call.args.answer ?? call.args, null, 2));
					return problem ? { text: problem, isError: true } : formed;
				},
				// (a card with a fixed form: a text is no answer)
				onAnswer: async text => {
					if (answerTool) {
						unformed ||= `it was not given with ${answerTool}`;
						return `Give the answer with ${answerTool}.`;
					}
					written = text.trim() ? text : written;
					return text.trim() ? wrong(text) : undefined;
				},
				onEvent: (ev: AgentLoopEvent) => {
					if (ev.kind === 'step_start') {
						started = Date.now();
						if (!store.job.asking.some(a => a.role === 'writer')) {
							store.add({ e: 'asks', role: 'writer', what: 'write the answer' });
						}
					} else if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, WRITER, ev.model);
						store.add({ e: 'use', role: 'writer', what: 'write the answer', model: ev.model, calls: 1, ...tokensOf(ev.usage), ms: Date.now() - started });
					}
					worker.onEvent(ev, { role: 'writer', answers: true });
				}
			}, token);
			// (a limit ends the conversation, not the look at its text)
			await looking;
			const { stopReason, error, unreachable } = result;
			if (answerTool && !given) {
				// (without the form there is no answer at all: the run ends here, and Continue writes it)
				if (stopReason === 'done' || stopReason === 'max_steps' || stopReason === 'no_progress') {
					this.e.stop('error', `The answer could not be written in the form this card asks for: ${unformed || 'none was given'}`);
				} else {
					this.e.stop(stopReason, error, unreachable);
				}
				return '';
			}
			if (given && stopReason !== 'cancelled') {
				this.e.setAnswer(given.value);
			}
			// (an answer that is there is better than one put together: what the check has against it is said below it)
			const why = stopReason === 'done' ? undefined : describeStopReason(stopReason, errorAsReason(error));
			const note = why && !written && !given ? `The answer could not be written: ${why}. It is put together from the results.`
				// (what it does not say yet stays open, and the reason for that is here)
				: doubt || error && (written || given) ? [why ? `The answer could not be corrected: ${why}.` : '', doubt && answerTool ? `The check of the answer did not agree: ${doubt}` : ''].filter(x => x).join(' ') : '';
			if (note) {
				store.add({ e: 'note', text: note });
			}
			if (stopReason !== 'cancelled') {
				checks.noteUnfinished({ unfinished });
			}
			return answerTool ? result.finalText : withDoubt(why ? written : result.finalText, doubt);
		} finally {
			if (store.job.asking.some(a => a.role === 'writer')) {
				// (a request that failed counts no tokens, and that would have ended it)
				store.add({ e: 'use', role: 'writer', what: 'write the answer', calls: 0, input: 0, output: 0, ms: Date.now() - started });
			}
			worker.dispose();
		}
	}
}
