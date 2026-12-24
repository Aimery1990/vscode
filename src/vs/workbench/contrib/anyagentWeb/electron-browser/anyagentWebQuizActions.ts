/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-214 (ANYAG-1069): taking a ticket's Quiz card in AnyAgent Web (see anyagentWebQuiz.ts for what is sent and checked).
 * The attempts, plays and result are written to ticket.md like the desktop card writes them (through the change
 * recorder, as `User (AnyAgent Web)`); the changes of one ticket run one after another, so a submit sent twice counts
 * once. An open ticket page of this window takes the new state over at once.
 */

import { SequencerByKey } from '../../../../base/common/async.js';
import { encodeBase64 } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { noteQuizSavedElsewhere } from '../../customModules/browser/quizComponentView.js';
import { mimeOf, scoreOpenAnswerWithAi } from '../../customModules/browser/quizEngine.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { applyOpenScore, IQuizTicketValue, isSafeMediaFile, QUIZ_TEMPLATE_MEDIA_SUFFIX, scoreQuiz } from '../../customModules/common/quizComponent.js';
import { isSubWorkflowTicketType } from '../../customModules/common/subWorkflowType.js';
import { ITicketWorkflowRuntimeService } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { ticketRunKey } from '../../workflowsManager/common/ticketRunActivity.js';
import { isWorkflowTicketType } from '../../workflowsManager/common/workflowTicketRun.js';
import { writeTicketFile } from '../../workspacesExplorer/browser/ticketChangeRecorder.js';
import { readTicketFileResolved } from '../../workspacesExplorer/browser/ticketFieldFiles.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { isFreestyleTicketType } from '../../customModules/common/freestyleTicket.js';
import { parseTicketMdValues } from '../../workspacesExplorer/common/ticketCustomValues.js';
import { findQuizField, findWebQuizMedia, looksLikeQuizMedia, quizAttempts, quizForWeb, quizOfTicket, quizValueWithState, readWebQuizAnswers, sameQuizAnswers, WEB_QUIZ_MEDIA_CHUNK_BYTES, WEB_QUIZ_MEDIA_MAX, WebQuizRequest, webQuizRefusal } from '../common/anyagentWebQuiz.js';
import { ANYAGENT_WEB_RUN_BY_NAME } from '../common/anyagentWebRequests.js';
import { scheduleValueKey, setTicketMdCustomValue } from '../common/anyagentWebSchedule.js';
import { AnyAgentWebActions, IFoundTicket } from './anyagentWebActions.js';

/** Play ids remembered, so a play sent again after a lost answer counts once. */
const PLAY_IDS_KEPT = 300;

type RequestOf<A extends WebQuizRequest['action']> = Extract<WebQuizRequest, { action: A }>;
/** The AI scoring a written answer: going on, or why it failed (kept until the next try). */
interface IQuizScoring { readonly state: 'running' | 'failed'; readonly error?: string }

export class AnyAgentWebQuiz {
	private readonly changes = new SequencerByKey<string>();
	private readonly playIds = new Set<string>();
	/** key: ticket + '#' + card + '#' + question */
	private readonly scoring = new Map<string, IQuizScoring>();

	constructor(
		private readonly actions: AnyAgentWebActions,
		@IFileService private readonly fileService: IFileService,
		@ITicketWorkflowRuntimeService private readonly runtime: ITicketWorkflowRuntimeService,
		@ICustomModulesService private readonly customModulesService: ICustomModulesService,
		@IAgentCredentialService private readonly credentialService: IAgentCredentialService,
		@INotificationService private readonly notificationService: INotificationService,
		@ILogService private readonly logService: ILogService
	) { }

	async handle(r: WebQuizRequest): Promise<unknown> {
		const t = await this.actions.find(r.workspaceId, r.ticketId);
		const refused = webQuizRefusal({ removed: t.node?.removed, category: t.node?.category, isWorkspace: t.isWorkspace, isWorkflow: isWorkflowTicketType(t.node?.type) || isSubWorkflowTicketType(t.node?.type) });
		if (r.action === 'get') {
			// a removed ticket's quiz can still be looked at
			if (refused && !t.node?.removed && t.node?.category !== 'Removed') {
				throw new Error(refused);
			}
			return this.view(t, await this.load(t, r.cardId), r.answering, refused);
		}
		if (r.action === 'media') {
			return this.media(t, r);
		}
		if (refused) {
			throw new Error(refused);
		}
		const inTurn = <T>(task: () => Promise<T>) => this.changes.queue(ticketRunKey(t.folder), task);
		switch (r.action) {
			case 'submit': return inTurn(() => this.submit(t, r));
			case 'play': return inTurn(() => this.play(t, r));
			case 'again': return inTurn(() => this.again(t, r));
			case 'score': return this.score(t, r);
		}
	}

	private async load(t: IFoundTicket, cardId: string) {
		const ticket = await this.runtime.getTicket(t.workspaceUri, t.folder.toString());
		if (!ticket.success) {
			throw new Error(`Ticket ${t.ticketId} could not be read on the computer. Original error: ${ticket.error || 'unknown'}`);
		}
		const field = findQuizField(ticket.schema?.fields as unknown[] | undefined, cardId);
		if (!field) {
			throw new Error(`Ticket ${t.ticketId} does not have this Quiz card any more. Refresh the page.`);
		}
		const ticketMd = joinPath(t.folder, '.agents', 'ticket.md');
		const content = await readTicketFileResolved(this.fileService, ticketMd, { form: 'exact' });
		const values = parseTicketMdValues(content).custom;
		const key = scheduleValueKey(field, values);
		const id = String(field.id || field.label || cardId);
		return { id, label: String(field.label || field.id || 'Quiz'), templateId: ticket.schema?.id, ticketMd, content, key, stored: values[key] as string | undefined, ...quizOfTicket(field, values[key], isFreestyleTicketType(t.node?.type)) };
	}

	private view(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>, answering: boolean, refused?: string): Record<string, unknown> {
		const prefix = this.scoringKey(t, q.id, '');
		return {
			ticket_id: t.ticketId,
			...quizForWeb(q.id, q.config, q.state, answering, maskSecretsInTextForWeb),
			can_take: !refused,
			...(refused ? { cannot_take_reason: refused } : {}),
			scoring: Object.fromEntries([...this.scoring].filter(([k]) => k.startsWith(prefix)).map(([k, v]) => [k.slice(prefix.length), v]))
		};
	}

	/** Writes the learner's state; every setting stays as it is. */
	private async save(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>, state: Pick<IQuizTicketValue, 'quizLastResult' | 'quizAttempts' | 'quizPlays'>) {
		const stored = quizValueWithState(q.stored, state);
		await writeTicketFile(this.fileService, q.ticketMd, setTicketMdCustomValue(q.content, q.key, stored), { kind: 'User', name: ANYAGENT_WEB_RUN_BY_NAME });
		noteQuizSavedElsewhere(t.folder, q.id, state, stored);
		return { ...q, stored, state: { ...q.state, quizLastResult: state.quizLastResult, quizAttempts: state.quizAttempts, quizPlays: state.quizPlays } };
	}

	private async submit(t: IFoundTicket, r: RequestOf<'submit'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		const questions = q.config.quizQuestions ?? [];
		const now = this.view(t, q, true);
		const last = q.state.quizLastResult;
		if (!questions.length) {
			throw new Error('This quiz has no questions, so there is nothing to submit.');
		}
		const attempts = quizAttempts(q.state);
		if (now.rev !== r.rev) {
			return { submitted: false, reason: r.attempt > attempts ? 'changed' : 'elsewhere', quiz: now };
		}
		const read = readWebQuizAnswers(questions, r.answers);
		if (!read.ok) {
			throw new Error(read.error);
		}
		if (r.attempt !== attempts + 1) {
			// sent twice (a double tap, or again after a lost answer): it counts once
			if (last && r.attempt === last.attempt && sameQuizAnswers(questions, last.answers, read.answers)) {
				return { submitted: true, quiz: this.view(t, q, false) };
			}
			return { submitted: false, reason: 'elsewhere', quiz: now };
		}
		const submittedAt = Date.now();
		const result = scoreQuiz(questions, read.answers, { attempt: r.attempt, startedAt: submittedAt - r.elapsedMs, submittedAt });
		const saved = await this.save(t, q, { quizLastResult: result, quizAttempts: r.attempt, quizPlays: q.state.quizPlays });
		for (const k of [...this.scoring.keys()].filter(k => k.startsWith(this.scoringKey(t, q.id, '')))) {
			this.scoring.delete(k);
		}
		this.logService.info('[AnyAgentWeb] quiz.submit: a quiz was submitted from the website');
		this.notificationService.info(`The quiz '${q.label}' of ticket ${t.ticketId} was submitted from AnyAgent Web.`);
		return { submitted: true, quiz: this.view(t, saved, false) };
	}

	private async play(t: IFoundTicket, r: RequestOf<'play'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		const m = findWebQuizMedia(q.config, q.state.quizLastResult, r.questionId, r.media);
		if (!m || m.part.type === 'image') {
			throw new Error('This question has no such sound or video. Refresh the page.');
		}
		const played = q.state.quizPlays?.[m.playKey] ?? 0;
		const id = `${ticketRunKey(t.folder)}#${q.id}#${r.playId}`;
		if (this.playIds.has(id)) {
			return { counted: true, played };
		}
		const limit = m.afterSubmit ? undefined : q.config.quizQuestions?.find(x => x.id === r.questionId)?.playLimit;
		if (limit && played >= limit) {
			return { counted: false, played };
		}
		await this.save(t, q, { quizLastResult: q.state.quizLastResult, quizAttempts: q.state.quizAttempts, quizPlays: { ...q.state.quizPlays, [m.playKey]: played + 1 } });
		this.playIds.add(id);
		if (this.playIds.size > PLAY_IDS_KEPT) {
			this.playIds.delete(this.playIds.values().next().value!);
		}
		return { counted: true, played: played + 1 };
	}

	/** Try again: the plays start anew; the last result stays until the next submit. */
	private async again(t: IFoundTicket, r: RequestOf<'again'>): Promise<unknown> {
		let q = await this.load(t, r.cardId);
		if (!q.state.quizLastResult) {
			throw new Error('This quiz has not been submitted yet, so there is nothing to try again.');
		}
		// asked again after a lost answer, or another attempt was submitted meanwhile: nothing to reset
		if (r.attempt === quizAttempts(q.state) && Object.keys(q.state.quizPlays ?? {}).length) {
			q = await this.save(t, q, { quizLastResult: q.state.quizLastResult, quizAttempts: q.state.quizAttempts, quizPlays: undefined });
		}
		return { quiz: this.view(t, q, true) };
	}

	/** One piece of a media file of a question: the ticket's attachments, else its template's media (never a link). */
	private async media(t: IFoundTicket, r: RequestOf<'media'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		const m = findWebQuizMedia(q.config, q.state.quizLastResult, r.questionId, r.media);
		if (!m || !isSafeMediaFile(m.part.file)) {
			throw new Error('This question has no such picture, sound or video. Refresh the page.');
		}
		const kind = m.part.type;
		const what = kind === 'image' ? 'picture' : kind === 'audio' ? 'sound' : 'video';
		const file = await this.mediaFile(t, q.templateId, m.part.file, what);
		if (file.size > WEB_QUIZ_MEDIA_MAX[kind]) {
			throw new Error(`The ${what} of this question is too large to show on the web (at most ${WEB_QUIZ_MEDIA_MAX[kind] / (1024 * 1024)} MB). Open it on the computer.`);
		}
		if (r.offset >= file.size) {
			throw new Error(`The ${what} of this question is empty or changed while it was loading. Try again.`);
		}
		const head = await this.fileService.readFile(file.uri, { position: 0, length: 256 });
		if (!looksLikeQuizMedia(kind, head.value.buffer)) {
			throw new Error(`The ${what} file of this question is not a ${what}, so it is not sent to the web.`);
		}
		const bytes = (await this.fileService.readFile(file.uri, { position: r.offset, length: Math.min(WEB_QUIZ_MEDIA_CHUNK_BYTES, file.size - r.offset) })).value;
		return { mime: mimeOf(m.part.file), size: file.size, offset: r.offset, length: bytes.byteLength, done: r.offset + bytes.byteLength >= file.size, data: encodeBase64(bytes) };
	}

	private async mediaFile(t: IFoundTicket, templateId: string | undefined, name: string, what: string): Promise<{ uri: URI; size: number }> {
		const roots = [joinPath(t.folder, 'attachments')];
		if (templateId && isSafeMediaFile(templateId) && !templateId.includes('/') && !isFreestyleTicketType(t.node?.type)) {
			const folder = `${templateId}${QUIZ_TEMPLATE_MEDIA_SUFFIX}`;
			roots.push(joinPath(t.workspaceUri, '.agents', 'entity_type', folder), joinPath(t.workspaceUri, '.agents', 'entity_types', folder), joinPath(this.customModulesService.getGlobalEntityTypeDir(), folder));
		}
		for (const root of roots) {
			let uri = root;
			let stat;
			try {
				stat = await this.fileService.stat(root);
				for (const part of name.split('/')) {
					if (stat.isSymbolicLink) {
						break;
					}
					uri = joinPath(uri, part);
					stat = await this.fileService.stat(uri);
				}
			} catch {
				continue;
			}
			if (stat.isSymbolicLink) {
				throw new Error(`The ${what} of this question is a link to somewhere else, so it is not sent to the web.`);
			}
			if (stat.isFile) {
				return { uri, size: stat.size };
			}
		}
		throw new Error(`The ${what} of this question is missing on the computer.`);
	}

	private scoringKey(t: IFoundTicket, cardId: string, questionId: string): string {
		return `${ticketRunKey(t.folder)}#${cardId}#${questionId}`;
	}

	/** Score with AI: starts (the website asks quiz.get until it is done). Allowed like running an AI card. */
	private async score(t: IFoundTicket, r: RequestOf<'score'>): Promise<unknown> {
		const refused = this.actions.refusal(t);
		if (refused) {
			throw new Error(refused);
		}
		const q = await this.load(t, r.cardId);
		const last = q.state.quizLastResult;
		const question = (q.config.quizQuestions ?? []).find(x => x.id === r.questionId);
		if (!last || question?.type !== 'open' || !last.questions.some(x => x.id === question.id)) {
			throw new Error('Submit your answers first; then a written answer can be scored.');
		}
		const key = this.scoringKey(t, q.id, question.id);
		if (this.scoring.get(key)?.state !== 'running') {
			this.scoring.set(key, { state: 'running' });
			this.logService.info('[AnyAgentWeb] quiz.score: scoring a written answer was started from the website');
			const answer = last.answers[question.id];
			void (async () => {
				try {
					const open = await scoreOpenAnswerWithAi({ fileService: this.fileService, credentialService: this.credentialService }, q.config, question, typeof answer === 'string' ? answer : '');
					await this.changes.queue(ticketRunKey(t.folder), async () => {
						const now = await this.load(t, r.cardId);
						const result = now.state.quizLastResult;
						// another attempt was submitted meanwhile: this score is not its
						if (result?.submittedAt === last.submittedAt && result.attempt === last.attempt) {
							await this.save(t, now, { quizLastResult: applyOpenScore(result, question, open), quizAttempts: now.state.quizAttempts, quizPlays: now.state.quizPlays });
						}
					});
					this.scoring.delete(key);
				} catch (e) {
					this.scoring.set(key, { state: 'failed', error: maskSecretsInTextForWeb(e instanceof Error ? e.message : String(e)) });
				}
			})();
		}
		return { quiz: this.view(t, q, false) };
	}
}
