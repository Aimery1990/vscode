/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, AgentStopReason } from '../../common/agentLoop.js';
import { answerByCode, answerOfTask, withDoubt, withOpenPoints } from '../../common/orchestration/answerText.js';
import { writerRequest } from '../../common/orchestration/jobPrompts.js';
import { WRITER_PROMPT } from '../../common/orchestration/rolePrompts.js';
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
	constructor(private readonly e: IJobEngine) { }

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

	private async write(): Promise<string> {
		const { host, store, budget, transport, token, checks } = this.e;
		const { answerTool } = host.options;
		const worker = host.worker(WRITER, 'writer');
		let corrected = false;
		let doubt: string | undefined;
		/** What is wrong with the text, once. What is still wrong after that is told to the user. */
		const wrong = async (text: string) => {
			if (corrected) {
				doubt = await checks.checkAnswer(undefined, text, worker, token);
				return undefined;
			}
			corrected = true;
			return checks.sendBack(undefined, text, worker, token);
		};
		let started = 0;
		try {
			const result = await runAgentLoop(transport, {
				provider: host.provider, systemPrompt: WRITER_PROMPT, effort: host.loop.effort, reach: host.loop.reach, languageRule: host.loop.languageRule,
				userMessage: writerRequest(store.job, { rules: host.rules, language: host.language, answerTool }),
				tools: host.loop.tools.filter(t => t.name === answerTool), maxSteps: WRITER_TURNS
			}, {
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
