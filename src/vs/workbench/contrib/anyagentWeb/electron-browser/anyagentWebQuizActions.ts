/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-214 (ANYAG-1069): taking a ticket's Quiz card in AnyAgent Web (see anyagentWebQuiz.ts for what is sent and checked).
 * The attempts, plays and result are written to ticket.md like the desktop card writes them (through the change
 * recorder, as `User (AnyAgent Web)`); the changes of one ticket run one after another, so a submit sent twice counts
 * once. An open ticket page of this window takes the new state over at once.
 */

import { encodeBase64, VSBuffer } from '../../../../base/common/buffer.js';
import { joinPath } from '../../../../base/common/resources.js';
import { URI } from '../../../../base/common/uri.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentCredentialService } from '../../agentsManager/common/agentsManager.js';
import { noteQuizSavedElsewhere } from '../../customModules/browser/quizComponentView.js';
import { mimeOf, scoreOpenAnswerWithAi } from '../../customModules/browser/quizEngine.js';
import { inQuizTurn, noteQuizBegun, quizBegunAfter } from '../../customModules/browser/quizTurns.js';
import { quizCardKey, tryQuizPassword } from '../../customModules/browser/quizUnlock.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { quizAttemptName, quizAttemptsOf, quizGate, quizPasswordName, quizTries } from '../../customModules/common/quizAccess.js';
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
import { accessForWeb, findQuizField, findWebQuizMedia, gatedQuizForWeb, looksLikeQuizMedia, quizForWeb, quizOfTicket, quizValueWithState, readWebQuizAnswers, sameQuizAnswers, triesForWeb, WEB_QUIZ_MEDIA_CHUNK_BYTES, WEB_QUIZ_MEDIA_MAX, WebQuizRequest, webQuizRefusal, webQuizRev, webSubmitInTime } from '../common/anyagentWebQuiz.js';
import { ANYAGENT_WEB_RUN_BY_NAME } from '../common/anyagentWebRequests.js';
import { scheduleValueKey, setTicketMdCustomValue } from '../common/anyagentWebSchedule.js';
import { AnyAgentWebActions, IFoundTicket } from './anyagentWebActions.js';

/** Play ids remembered, so a play sent again after a lost answer counts once. */
const PLAY_IDS_KEPT = 300;
/** Unlocks remembered (one per phone and card; only while this window is open). */
const UNLOCKS_KEPT = 200;

type RequestOf<A extends WebQuizRequest['action']> = Extract<WebQuizRequest, { action: A }>;
/** The AI scoring a written answer: going on, or why it failed (kept until the next try). */
interface IQuizScoring { readonly state: 'running' | 'failed'; readonly error?: string }

export class AnyAgentWebQuiz {
	private readonly playIds = new Set<string>();
	/** CI-302: the random name given for a right password → the card and the password it was for. */
	private readonly unlocks = new Map<string, string>();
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
		const arrived = Date.now();
		const t = await this.actions.find(r.workspaceId, r.ticketId);
		const refused = webQuizRefusal({ removed: t.node?.removed, category: t.node?.category, isWorkspace: t.isWorkspace, isWorkflow: isWorkflowTicketType(t.node?.type) || isSubWorkflowTicketType(t.node?.type) });
		if (r.action === 'get') {
			// a removed ticket's quiz can still be looked at
			if (refused && !t.node?.removed && t.node?.category !== 'Removed') {
				throw new Error(refused);
			}
			return this.view(t, await this.load(t, r.cardId), r.access, r.answering, refused);
		}
		if (r.action === 'media') {
			return this.media(t, r);
		}
		if (refused) {
			throw new Error(refused);
		}
		const inTurn = <T>(task: () => Promise<T>) => inQuizTurn(t.folder, task);
		switch (r.action) {
			case 'unlock': return this.unlock(t, r);
			case 'submit': return inTurn(() => this.submit(t, r, arrived));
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

	private unlockOf(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>): string | undefined {
		return q.config.quizPassword ? `${quizCardKey(t.folder, q.id)}#${quizPasswordName(q.config.quizPassword)}` : undefined;
	}

	/** CI-302: may this caller see the questions now? Decided on this computer's clock for every call. */
	private gate(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>, access: string | undefined, now = Date.now()) {
		const unlock = this.unlockOf(t, q);
		return quizGate(q.config, !!access && !!unlock && this.unlocks.get(access) === unlock, now);
	}

	/** CI-307: may it be taken (once more)? Counted here, whatever the phone says. */
	private tries(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>) {
		return quizTries(q.config, q.state, quizBegunAfter(quizCardKey(t.folder, q.id)));
	}

	/** The questions may not be seen (any more): a plain sentence for the calls that need them. */
	private assertVisible(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>, access: string | undefined, alsoReview: boolean): void {
		const state = accessForWeb(this.gate(t, q, access), q.config, q.state, 0, this.tries(t, q)).state;
		if (state === 'open' || (alsoReview && state === 'review')) {
			return;
		}
		throw new Error(state === 'no-attempts' ? 'This quiz cannot be taken any more.' : state === 'password' ? 'This quiz has a password. Refresh the page and enter it.' : state === 'not-open-yet' ? 'This quiz is not open yet.' : state === 'invalid' ? 'This quiz cannot be opened: its times or password cannot be read.' : 'This quiz is closed.');
	}

	/** The password. It is only compared: never logged, kept or sent back. */
	private async unlock(t: IFoundTicket, r: RequestOf<'unlock'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		const password = q.config.quizPassword;
		if (!password || !accessForWeb(this.gate(t, q, undefined), q.config, q.state, 0).needs_password) {
			// no password (any more), or not the time for it: the page shows what is
			return { unlocked: false, reason: 'not_needed', quiz: this.view(t, q, undefined, true) };
		}
		const tried = await tryQuizPassword(quizCardKey(t.folder, q.id), password, r.password);
		if (!tried.ok) {
			return { unlocked: false, reason: tried.waitMs > 0 ? 'wait' : 'wrong', wait_ms: tried.waitMs };
		}
		const access = encodeBase64(VSBuffer.wrap(globalThis.crypto.getRandomValues(new Uint8Array(32))), false, true);
		this.unlocks.set(access, this.unlockOf(t, q)!);
		if (this.unlocks.size > UNLOCKS_KEPT) {
			this.unlocks.delete(this.unlocks.keys().next().value!);
		}
		return { unlocked: true, access };
	}

	private view(t: IFoundTicket, q: Awaited<ReturnType<AnyAgentWebQuiz['load']>>, name: string | undefined, answering: boolean, refused?: string): Record<string, unknown> {
		const prefix = this.scoringKey(t, q.id, '');
		const now = Date.now();
		const counted = this.tries(t, q);
		const access = accessForWeb(this.gate(t, q, name, now), q.config, q.state, now, counted);
		const tries = access.state === 'open' || access.state === 'no-attempts' ? triesForWeb(counted) : undefined;
		if (access.state !== 'open' && access.state !== 'review') {
			return { ticket_id: t.ticketId, ...gatedQuizForWeb(q.id, access, q.state), ...(tries ? { tries } : {}), can_take: !refused, ...(refused ? { cannot_take_reason: refused } : {}), scoring: {} };
		}
		const limited = !!q.config.quizPassword || access.opens_at !== undefined || access.closes_at !== undefined;
		return {
			ticket_id: t.ticketId,
			...quizForWeb(q.id, q.config, q.state, answering && access.state === 'open' && counted.maySubmit, maskSecretsInTextForWeb),
			...(limited ? { access } : {}),
			...(tries ? { tries } : {}),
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

	private async submit(t: IFoundTicket, r: RequestOf<'submit'>, arrived: number): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		const questions = q.config.quizQuestions ?? [];
		const gate = this.gate(t, q, r.access, arrived);
		if (gate.locked) {
			return { submitted: false, reason: 'password', quiz: this.view(t, q, r.access, true) };
		}
		const now = this.view(t, q, r.access, true);
		const rev = webQuizRev(quizForWeb(q.id, q.config, q.state, true, maskSecretsInTextForWeb).questions);
		const last = q.state.quizLastResult;
		if (!questions.length) {
			throw new Error('This quiz has no questions, so there is nothing to submit.');
		}
		const attempts = quizAttemptsOf(q.state);
		const read = readWebQuizAnswers(questions, r.answers);
		const sentTwice = !!last && r.attempt === last.attempt && read.ok && sameQuizAnswers(questions, last.answers, read.answers);
		if (!webSubmitInTime(gate, arrived)) {
			// (one that was counted in time and is asked about again is still counted)
			return sentTwice ? { submitted: true, quiz: this.view(t, q, r.access, false) } : { submitted: false, reason: gate.state === 'closed' ? 'closed' : 'not_open', quiz: now };
		}
		if (!sentTwice && !this.tries(t, q).maySubmit) {
			return { submitted: false, reason: 'used_up', quiz: now };
		}
		if (rev !== r.rev) {
			return { submitted: false, reason: r.attempt > attempts ? 'changed' : 'elsewhere', quiz: now };
		}
		if (!read.ok) {
			throw new Error(read.error);
		}
		if (r.attempt !== attempts + 1) {
			// sent twice (a double tap, or again after a lost answer): it counts once
			if (sentTwice) {
				return { submitted: true, quiz: this.view(t, q, r.access, false) };
			}
			return { submitted: false, reason: r.attempt > attempts ? 'reset' : 'elsewhere', quiz: now };
		}
		// (one that arrives in the time allowed after closing was given before it)
		const auto = gate.state === 'closed';
		const submittedAt = auto ? gate.until! : Date.now();
		const result = scoreQuiz(questions, read.answers, { attempt: r.attempt, startedAt: submittedAt - r.elapsedMs, submittedAt, ...(auto ? { auto } : {}) });
		const saved = await this.save(t, q, { quizLastResult: result, quizAttempts: r.attempt, quizPlays: q.state.quizPlays });
		for (const k of [...this.scoring.keys()].filter(k => k.startsWith(this.scoringKey(t, q.id, '')))) {
			this.scoring.delete(k);
		}
		this.logService.info('[AnyAgentWeb] quiz.submit: a quiz was submitted from the website');
		this.notificationService.info(`The quiz '${q.label}' of ticket ${t.ticketId} was submitted from AnyAgent Web.`);
		return { submitted: true, quiz: this.view(t, saved, r.access, false) };
	}

	private async play(t: IFoundTicket, r: RequestOf<'play'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		this.assertVisible(t, q, r.access, true);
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
		if (this.gate(t, q, r.access).state !== 'open' || !this.tries(t, q).mayStart) {
			return { quiz: this.view(t, q, r.access, true) };
		}
		if (!q.state.quizLastResult) {
			// (the attempts were reset on the computer: the first one)
			return { quiz: this.view(t, q, r.access, true) };
		}
		// asked again after a lost answer, or another attempt was submitted meanwhile: nothing to reset
		noteQuizBegun(quizCardKey(t.folder, q.id), quizAttemptName(q.state));
		if (r.attempt === quizAttemptsOf(q.state) && Object.keys(q.state.quizPlays ?? {}).length) {
			q = await this.save(t, q, { quizLastResult: q.state.quizLastResult, quizAttempts: q.state.quizAttempts, quizPlays: undefined });
		}
		return { quiz: this.view(t, q, r.access, true) };
	}

	/** One piece of a media file of a question: the ticket's attachments, else its template's media (never a link). */
	private async media(t: IFoundTicket, r: RequestOf<'media'>): Promise<unknown> {
		const q = await this.load(t, r.cardId);
		this.assertVisible(t, q, r.access, true);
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
		this.assertVisible(t, q, r.access, true);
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
					await inQuizTurn(t.folder, async () => {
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
		return { quiz: this.view(t, q, r.access, false) };
	}
}
