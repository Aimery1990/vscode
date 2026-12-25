/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, AgentStopReason } from '../../common/agentLoop.js';
import { answerByCode, answerOfTask, withDoubt, withOpenPoints } from '../../common/orchestration/answerText.js';
import { answerLacksMessage } from '../../common/orchestration/checkText.js';
import { IJobRequirement } from '../../common/orchestration/jobModel.js';
import { writerRequest } from '../../common/orchestration/jobPrompts.js';
import { WRITER_PROMPT } from '../../common/orchestration/rolePrompts.js';
import { inOneLine } from '../../common/orchestration/textParts.js';
import { runAgentLoop } from '../agentLoopEngine.js';
import { IJobEngine } from './taskWorker.js';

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

	/** Reads the text for what it owes, and says so of each requirement. What it does not say is returned. */
	private async isSaid(text: string): Promise<readonly string[]> {
		const { checks, store, token } = this.e;
		const lines = (r: IJobRequirement) => r.doneWhen.length ? r.doneWhen : [r.title];
		const lacks = await checks.notSaid(this.owed.flatMap(lines), text, token);
		for (const r of token.isCancellationRequested ? [] : this.owed) {
			const open = lines(r).filter(l => lacks.includes(l));
			const state = open.length ? 'partly' : 'met';
			if (r.state !== state || r.missing !== (inOneLine(open) || undefined)) {
				store.add({ e: 'req_state', id: r.id, state, ...(open.length ? { missing: inOneLine(open) } : {}) });
			}
		}
		return lacks;
	}

	private async write(): Promise<string> {
		const { host, store, budget, transport, token, checks } = this.e;
		const { answerTool } = host.options;
		const worker = host.worker(WRITER, 'writer');
		let corrected = false;
		let doubt: string | undefined;
		/** What is wrong with the text, once. What is still wrong after that is told to the user. */
		const wrong = async (text: string) => {
			if (corrected) {
				[doubt] = await Promise.all([checks.checkAnswer(undefined, text, worker, token), this.isSaid(text)]);
				return undefined;
			}
			corrected = true;
			const [problem, lacks] = await Promise.all([checks.sendBack(undefined, text, worker, token), this.isSaid(text)]);
			return [problem, lacks.length ? answerLacksMessage(lacks) : ''].filter(x => x).join('\n\n') || undefined;
		};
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
					const problem = formed.final ? await wrong(JSON.stringify(call.args.answer ?? call.args, null, 2)) : undefined;
					if (formed.final && !problem) {
						this.e.setAnswer(call.args.answer);
					}
					return problem ? { text: problem, isError: true } : formed;
				},
				// (a card with a fixed form: a text is no answer)
				onAnswer: async text => answerTool ? `Give the answer with ${answerTool}.` : text.trim() ? wrong(text) : undefined,
				onEvent: (ev: AgentLoopEvent) => {
					if (ev.kind === 'step_start') {
						started = Date.now();
					} else if (ev.kind === 'usage') {
						budget.addTokens(ev.usage, WRITER, ev.model);
						store.add({ e: 'use', role: 'writer', what: 'write the answer', model: ev.model, calls: 1, input: ev.usage.input, output: ev.usage.output, ms: Date.now() - started });
					}
					worker.onEvent(ev, { role: 'writer', answers: true });
				}
			}, token);
			if (result.stopReason !== 'done') {
				store.add({ e: 'note', text: `The answer could not be written: ${result.error ?? result.stopReason}. It is put together from the results.` });
				return '';
			}
			if (doubt && answerTool) {
				store.add({ e: 'note', text: `The check of the answer did not agree: ${doubt}` });
			}
			return answerTool ? result.finalText : withDoubt(result.finalText, doubt);
		} finally {
			worker.dispose();
		}
	}
}
