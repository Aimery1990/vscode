/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-194 / UI-209: the permission requests of this window answered from AnyAgent Web, whoever asks: an Agent Central
 * chat (key `central:<chat>`), an AI Agent card of a ticket or of a workflow node (the key of aiAgentLiveRuns). The one
 * place that shows a request to the website, takes its answer, checks the PIN on this computer and stores the grant.
 * The caller has already checked that the key is one the website may answer (its chat, its ticket). The first answer
 * wins; a request is always named by its own ID, so an answer never reaches another request.
 */

import { webAnsweredRequests } from '../../centeredChat/common/webAnsweredRequests.js';
import { answeredNote, answeredOnText, IWebAccessPanel, IWebPermissionAnswered, IWebPermissionState, mayAnswerWithoutCall, parseWebAccessChoice, parseWebPrivateChoice, webRequestWithoutCall, WEB_ACCESS_DURATIONS, WEB_ANSWERED_ON_COMPUTER, WEB_ANSWERED_ON_WEB, WEB_PRIVATE_DURATIONS, WEB_SET_PIN_FIRST, webPermissionAnswer, webPermissionRequest, webPin } from '../../centeredChat/common/agentCentralWebPermission.js';
import { webHideHomeFolder, webSafeText } from '../../centeredChat/common/agentCentralWebChat.js';
import { onceMark, ProtectedGrantLength } from '../common/agentProtection.js';
import { allowNotAllowed, ILeftOutCall, leftOutCallOf, notAllowedCallOf, notAllowedOnWeb } from '../common/leftOutCalls.js';
import { countsDown, endedByItselfText, IPermissionAnswer, IPermissionRequest } from '../common/permissionRequest.js';
import { agentPermissionsForViews } from './agentPermissionsService.js';
import { aiAgentLiveRuns, IRunWithProtection } from './aiAgentLiveRuns.js';
import { permissionRequests } from './permissionRequests.js';

/** What "Allow access…" is for: a waiting request, or the left-out call of a step. */
export type WebAccessTarget = { readonly type: 'request' | 'leftOut'; readonly id: string };

const GONE = 'This request is not waiting any more.';
/** How many chats and cards the last answer is kept for. */
const ANSWERED_KEPT = 200;

class WebPermissionAnswers {
	/** Who answered the last request of each chat / card ("Answered on <device>"). */
	private readonly answered = new Map<string, IWebPermissionAnswered>();
	/** CI-246: the requests nobody answered in time, with what happened then. */
	private readonly endedNotes = new Map<string, string>();
	/** AI-07: the waiting requests the website got without their call: not every answer may come from there. */
	private readonly withoutCall = new Set<string>();
	/** The left-out calls (CI-217 step note) of each chat's latest answers (a card has them on its live run). */
	private readonly leftOut = new Map<string, string[]>();
	/**
	 * The access panel the website has open after the PIN (one at a time): the plaintext paths are kept here, on this
	 * computer, only until the choice comes back or it is cancelled.
	 */
	private open: { readonly key: string; readonly target: string; readonly plain: Map<string, string>; readonly project?: string; readonly workspace?: string; readonly who: string } | undefined;

	constructor() {
		// (for the life of the window, like permissionRequests)
		permissionRequests.onDidEndByItself(r => this.endedNotes.set(r.id, endedByItselfText(r)));
		permissionRequests.onDidChange(r => {
			if (permissionRequests.isWaiting(r.id)) {
				return;
			}
			const note = this.endedNotes.get(r.id);
			this.endedNotes.delete(r.id);
			this.withoutCall.delete(r.id);
			this.answered.delete(r.key);
			this.answered.set(r.key, { id: r.id, by: webAnsweredRequests.has(r.id) ? WEB_ANSWERED_ON_WEB : WEB_ANSWERED_ON_COMPUTER, ...(note ? { note } : {}) });
			if (this.answered.size > ANSWERED_KEPT) {
				this.answered.delete(this.answered.keys().next().value!);
			}
			if (this.open?.target === `request:${r.id}`) {
				this.open = undefined;
			}
		});
	}

	/** Keeps a chat's left-out call for the website's "Allow access…" (its latest five). */
	addLeftOut(key: string, leftOutKey: string): void {
		this.leftOut.set(key, [...(this.leftOut.get(key) ?? []), leftOutKey].slice(-5));
	}

	private leftOutOf(key: string): string[] {
		const live = aiAgentLiveRuns.get(key);
		return [...(this.leftOut.get(key) ?? []), ...(live && !live.result ? live.leftOut ?? [] : [])].filter(k => !!leftOutCallOf(k)).slice(-5);
	}

	/** The keys (chats, cards) that wait now or whose last request was answered. */
	keys(): string[] {
		return [...new Set([...permissionRequests.all().map(r => r.key), ...this.answered.keys()])];
	}

	/** The chat or card a request (waiting or the last one answered) or a left-out call of a card belongs to. */
	keyOf(target: WebAccessTarget): string | undefined {
		if (target.type === 'request') {
			return notAllowedCallOf(target.id)?.request.key ?? permissionRequests.all().find(r => r.id === target.id)?.key ?? [...this.answered].find(([, a]) => a.id === target.id)?.[0];
		}
		return [...aiAgentLiveRuns.running()].find(k => this.leftOutOf(k).includes(target.id));
	}

	/**
	 * What the website shows of a chat or card: its waiting request (without protected paths), who answered the last, the
	 * left-out calls. `mask`: of the run that asks (a call may repeat what the run got from a protected location).
	 */
	state(key: string, home: string | undefined, mask: (text: string) => string = t => t): IWebPermissionState {
		const r = permissionRequests.waitingFor(key);
		if (r) {
			// CI-284: the website has it now
			permissionRequests.shown(r.id);
		}
		const answered = this.answered.get(key);
		const leftOut = this.leftOutOf(key);
		// CI-284: (a card: of its last run only)
		const live = aiAgentLiveRuns.get(key);
		const notAllowed = notAllowedOnWeb(key).filter(n => !live || live.notAllowed?.includes(n.key)).map(n => ({ key: n.key, text: webSafeText(n.text, home), label: webSafeText(n.label, home), covers: webSafeText(n.covers, home) }));
		return {
			...(r ? { permission: webPermissionRequest(r, permissionRequests.countdownEnd(r.id), Date.now(), t => webSafeText(mask(t), home), permissionRequests.aiWords(r.id)) } : {}),
			...(answered ? { permission_answered: answered } : {}),
			...(leftOut.length ? { left_out: leftOut } : {}),
			...(notAllowed.length ? { not_allowed: notAllowed } : {})
		};
	}

	/** AI-07: {@link state} of a run that knows its protected locations: of a call that names one, neither the call nor the path. */
	async stateOf(key: string, home: string | undefined, run: IRunWithProtection | undefined): Promise<IWebPermissionState> {
		const mask = await run?.masker() ?? (t => t);
		const request = permissionRequests.waitingFor(key);
		// (the masker leaves a file that is protected by its name, .env, until the run used it)
		const paths = request && await run?.isNamedIn(request) ? await run!.pathMasker() : undefined;
		const { permission, ...state } = this.state(key, home, t => mask(paths ? paths(t) : t));
		if (request && paths && permissionRequests.isWaiting(request.id)) {
			this.withoutCall.add(request.id);
		}
		// (another one that came meanwhile was not looked at: the next poll has it)
		return !permission || permission.id !== request?.id ? state : { ...state, permission: paths ? webRequestWithoutCall(permission, request) : permission };
	}

	private waiting(key: string, id: string): IPermissionRequest {
		const r = permissionRequests.all().find(x => x.id === id && x.key === key);
		if (!r) {
			const by = this.answered.get(key);
			throw new Error(by?.id === id ? answeredNote(by) : GONE);
		}
		return r;
	}

	private give(r: IPermissionRequest, a: IPermissionAnswer): void {
		webAnsweredRequests.add(r.id);
		if (!permissionRequests.answer(r.id, a)) {
			webAnsweredRequests.delete(r.id);
			throw new Error(answeredOnText(WEB_ANSWERED_ON_COMPUTER));
		}
	}

	/** A button of a request tapped on the website (or Pause); the first answer wins. */
	answer(key: string, requestId: string, action: string): { answered: true } | { paused: true } | Promise<{ answered: true; status: string }> {
		if (action === 'always' && notAllowedOnWeb(key).some(n => n.key === requestId)) {
			// CI-284: a request nobody answered, allowed now for the next time
			return allowNotAllowed(requestId).then(status => ({ answered: true, status }));
		}
		const r = this.waiting(key, requestId);
		if (action === 'pause' && countsDown(r)) {
			// CI-246: the countdown stops here, so every view of the request waits
			permissionRequests.holdCountdown(r.id);
			return { paused: true };
		}
		const a = this.withoutCall.has(r.id) && !mayAnswerWithoutCall(r, action) ? undefined : webPermissionAnswer(r, action);
		if (!a) {
			throw new Error('This request has no such button.');
		}
		this.give(r, a);
		return { answered: true };
	}

	/** What "Allow access…" is for: a waiting protected request, or a left-out call. */
	private accessTarget(key: string, target: WebAccessTarget): { target: string; entries: readonly string[]; project?: string; workspace?: string; level: 'read' | 'change'; who: string; request?: IPermissionRequest; call?: ILeftOutCall } {
		if (target.type === 'request') {
			const r = this.waiting(key, target.id);
			if (r.kind !== 'protected' && r.kind !== 'wait' && r.kind !== 'private') {
				throw new Error('This request has no "Allow access…".');
			}
			if (r.kind === 'private') {
				// CI-222: private memories: the PIN, then Once / For this chat
				return { target: `request:${r.id}`, entries: [], level: 'read', who: r.who, request: r };
			}
			const entries = r.kind === 'wait' ? [...(r.waitEntries ?? [])] : r.hit ? [r.hit.entry] : [];
			const level = (r.kind === 'wait' ? r.level : r.hit?.access) === 'change' ? 'change' : 'read';
			return { target: `request:${r.id}`, entries, project: r.hit?.project ?? r.project, workspace: r.workspace, level, who: r.who, request: r };
		}
		const call = this.leftOutOf(key).includes(target.id) ? leftOutCallOf(target.id) : undefined;
		if (!call) {
			throw new Error('This result can no longer be run again. Run the request again instead.');
		}
		return { target: `leftOut:${target.id}`, entries: call.entries, project: call.project, workspace: call.workspace, level: call.level ?? 'read', who: call.who, call };
	}

	/**
	 * "Allow access…" from the website. Without a PIN: holds the countdown and says whether a PIN is set (it is set on
	 * this computer only). With a PIN: checks it here (the same tries, lockout and waits as on the computer) and gives the
	 * access panel with the items' paths. `cancel`: the panel was closed (the paths are dropped).
	 */
	async access(key: string, target: WebAccessTarget, pin: string | undefined, cancel: boolean, home?: string): Promise<{ has_pin: boolean; locked: boolean; message?: string; panel?: IWebAccessPanel }> {
		const service = agentPermissionsForViews();
		if (!service) {
			throw new Error('AnyAgent on the computer cannot check the PIN yet. Try again in a moment.');
		}
		if (cancel) {
			if (this.open?.key === key) {
				this.open = undefined;
			}
			return { has_pin: true, locked: false };
		}
		const t = this.accessTarget(key, target);
		if (t.request) {
			// the 10 s card waits for the choice now (as on the computer when "Allow access…" is opened)
			permissionRequests.holdCountdown(t.request.id);
		}
		const status = await service.identityStatus();
		if (!status.hasPin) {
			return { has_pin: false, locked: false, message: WEB_SET_PIN_FIRST };
		}
		if (pin === undefined) {
			return { has_pin: true, locked: status.locked, ...(status.waitText ? { message: status.waitText } : {}) };
		}
		const problem = webPin(pin) ? await service.verifyPin(pin) : (status.locked || status.waitMs > 0 ? status.waitText || 'Wait before you try again.' : 'Enter your 6-digit PIN.');
		if (problem) {
			const now = await service.identityStatus();
			return { has_pin: true, locked: now.locked, message: problem };
		}
		if (t.request?.kind === 'private') {
			// CI-222: no paths to show: what is asked for, then Once / For this chat
			this.open = { key, target: t.target, plain: new Map([['private', t.request.action]]), who: t.who };
			return { has_pin: true, locked: false, panel: { private: true, items: [{ id: 'private', path: webSafeText(t.request.action, home) }], durations: WEB_PRIVATE_DURATIONS, duration: 'once', scope: 'project', level: 'read' } };
		}
		const plain = await service.revealSome(t.entries);
		if (!plain || plain.size === 0) {
			return { has_pin: true, locked: false, message: 'Nothing to allow.' };
		}
		this.open = { key, target: t.target, plain, project: t.project, workspace: t.workspace, who: t.who };
		return {
			has_pin: true, locked: false,
			panel: {
				items: [...plain].map(([id, path]) => ({ id, path: webHideHomeFolder(path, home) })),
				durations: WEB_ACCESS_DURATIONS, duration: 'once',
				...(t.workspace ? { workspace: t.workspace } : {}), ...(t.project ? { project: webHideHomeFolder(t.project, home) } : {}),
				scope: t.workspace ? 'workspace' : 'project', level: t.level
			}
		};
	}

	/**
	 * The access panel's choice from the website: the grant is stored here (as the computer's panel does), then the
	 * request is answered with it, or the left-out call runs again. The paths are dropped after.
	 */
	async grant(key: string, target: WebAccessTarget, rawChoice: unknown): Promise<{ done: true; status: string }> {
		const service = agentPermissionsForViews();
		const t = this.accessTarget(key, target);
		const open = this.open;
		if (!service || !open || open.key !== key || open.target !== t.target) {
			throw new Error('Enter your PIN again first.');
		}
		if (t.request?.kind === 'private') {
			// CI-222: private memories: Once or For this chat (the PIN was checked by `access`)
			const d = parseWebPrivateChoice(rawChoice);
			if (!d) {
				throw new Error('Pick Once or For this chat.');
			}
			this.open = undefined;
			this.give(t.request, { answer: d === 'chat' ? 'always' : 'once' });
			return { done: true, status: d === 'chat' ? 'Allowed for this chat.' : 'Allowed once.' };
		}
		const parsed = parseWebAccessChoice(rawChoice, [...open.plain.keys()], { workspace: open.workspace, project: open.project }, Date.now());
		if (!parsed.ok) {
			throw new Error(parsed.error);
		}
		const c = parsed.choice;
		const project = c.scope === 'project' ? open.project : undefined;
		const workspace = c.scope === 'workspace' ? open.workspace : undefined;
		const length: ProtectedGrantLength | 'once' = c.duration === 'always' ? 'project' : c.duration;
		const hits = c.entries.map(id => ({ entry: id, path: open.plain.get(id)!, ...(project ? { project } : {}) }));
		const ok = await service.allowProtectedMany(hits, length, open.who, c.level, { ...(workspace ? { workspace } : {}), ...(c.until ? { until: c.until } : {}) });
		this.open = undefined;
		if (!ok) {
			throw new Error('Nothing was allowed: enter your PIN again.');
		}
		const marks = c.entries.map(id => onceMark(id, c.level));
		if (t.request) {
			this.give(t.request, { answer: 'once', marks, level: c.level });
			return { done: true, status: c.duration === 'once' ? 'Allowed for this call.' : 'Allowed. You can revoke it on your computer in Settings > Workspace Permissions.' };
		}
		return { done: true, status: await t.call!.rerun(marks) };
	}
}

export const webPermissionAnswers = new WebPermissionAnswers();
