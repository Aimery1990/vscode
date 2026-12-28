/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { generateUuid } from '../../../../base/common/uuid.js';

/*
 * CI-203 (ANYAG-0879, D3 / D5): a tool that needs the user's OK in the middle of its work (anyagent_edit_workflow on a
 * locked canvas, or ticking high-risk permissions on an AI Agent card) changes nothing and answers with
 * `needs_user_approval`. The AI host that called it (Agent Central, an AI Agent card) shows a permission request and
 * calls the SAME tool again with the user's answer in USER_APPROVAL_PARAM. That parameter holds a one-time code only the
 * host makes (issueToolApproval) after the user's click; a value the model writes itself is never a known code, so it
 * approves nothing.
 */

/** The parameter the host adds (never in a tool's input schema): CAN_ASK_USER on the first call, the answer's code on the repeated call. */
export const USER_APPROVAL_PARAM = 'anyagent_user_approval';

/**
 * The first call of a host that can ask the user: the tool may answer needs_user_approval. Without it (no host that can
 * ask) the tool does what it did before CI-203 (a locked canvas is refused, high-risk permissions are left unticked).
 */
export const CAN_ASK_USER = 'can_ask';

/** What a tool asks the user. */
export type ToolApprovalKind = 'unlock_canvas' | 'card_permissions';

export interface IToolApprovalNeed {
	readonly kind: ToolApprovalKind;
	/** What it wants to do, in plain words ("Unlock the canvas of DEMO-0007 and change it"). */
	readonly action: string;
	/** Why it needs the user's OK (one or two plain sentences). */
	readonly why: string;
	/** What the user allows, in a few words ("your OK to unlock the canvas"). */
	readonly needs: string;
	/** The text of the Allow button ("Unlock canvas"). */
	readonly allowLabel: string;
}

export type ToolApprovalAnswer = 'allow' | 'deny';

const issued = new Map<string, { readonly kind: ToolApprovalKind; readonly answer: ToolApprovalAnswer }>();

/** The host, after the user's click: a one-time code for the repeated call. */
export function issueToolApproval(kind: ToolApprovalKind, answer: ToolApprovalAnswer): string {
	const code = generateUuid();
	issued.set(code, { kind, answer });
	return code;
}

/** The tool: the user's answer carried by this call (used up), or undefined when there is none or the code is unknown. */
export function takeToolApproval(params: Readonly<Record<string, unknown>> | undefined, kind: ToolApprovalKind): ToolApprovalAnswer | undefined {
	const code = params?.[USER_APPROVAL_PARAM];
	if (typeof code !== 'string') {
		return undefined;
	}
	const a = issued.get(code);
	if (!a || a.kind !== kind) {
		return undefined;
	}
	issued.delete(code);
	return a.answer;
}

/** The tool: whether the host that called it can ask the user (so the tool may answer needs_user_approval). */
export function canAskUser(params: Readonly<Record<string, unknown>> | undefined): boolean {
	const v = params?.[USER_APPROVAL_PARAM];
	return v === CAN_ASK_USER || (typeof v === 'string' && issued.has(v));
}

/** The parameters without an approval the model wrote itself (the host adds its own). */
export function withoutToolApproval(params: Readonly<Record<string, unknown>>): Record<string, unknown> {
	if (!Object.prototype.hasOwnProperty.call(params, USER_APPROVAL_PARAM)) {
		return { ...params };
	}
	const out = { ...params };
	delete out[USER_APPROVAL_PARAM];
	return out;
}

/** The tool's answer when it needs the user's OK (nothing was changed). */
export function toolApprovalNeededResult(need: IToolApprovalNeed, extra?: Record<string, unknown>): Record<string, unknown> {
	return {
		success: false,
		error: `Nothing was changed yet: ${need.why}`,
		needs_user_approval: need,
		what_to_do: 'AnyAgent asks the user now and runs this same call again with the answer. If you read this, nobody could be asked: tell the user what needs their OK and stop this step.',
		...(extra ?? {})
	};
}

/** The approval a tool result asks for, or undefined. */
export function parseToolApprovalNeed(text: string | undefined): IToolApprovalNeed | undefined {
	if (!text || !text.includes('needs_user_approval')) {
		return undefined;
	}
	try {
		const n = (JSON.parse(text) as { needs_user_approval?: Partial<IToolApprovalNeed> })?.needs_user_approval;
		if (n && (n.kind === 'unlock_canvas' || n.kind === 'card_permissions') && typeof n.action === 'string' && typeof n.why === 'string') {
			return { kind: n.kind, action: n.action, why: n.why, needs: typeof n.needs === 'string' ? n.needs : 'your OK', allowLabel: typeof n.allowLabel === 'string' && n.allowLabel ? n.allowLabel : 'Allow once' };
		}
	} catch {
		// not JSON: no approval
	}
	return undefined;
}

/** One tool run of a host (its result text). */
export interface IApprovalRun {
	readonly text: string;
	readonly isError: boolean;
}

/**
 * CI-203: the host side: runs the call; when its result asks for the user's OK, `ask` shows the request (Allow / Don't
 * allow) and the SAME call runs again with the answer (at most 2 requests per call). `ask` returns undefined when nobody
 * can be asked: the tool's own answer is then returned. CI-284: `refused`: the result when nobody answered in time (the
 * tool is not run again; it is not a "no" of the user).
 */
export async function runAskingToolApproval<R extends IApprovalRun>(o: {
	readonly args: Readonly<Record<string, unknown>>;
	readonly run: (args: Record<string, unknown>) => Promise<R>;
	readonly ask: (need: IToolApprovalNeed) => Promise<ToolApprovalAnswer | 'cancelled' | { readonly refused: IApprovalRun } | undefined>;
}): Promise<R | IApprovalRun> {
	const args = withoutToolApproval(o.args);
	let result: R | IApprovalRun = await o.run({ ...args, [USER_APPROVAL_PARAM]: CAN_ASK_USER });
	for (let i = 0; i < 2; i++) {
		const need = parseToolApprovalNeed(result.text);
		if (!need) {
			break;
		}
		const answer = await o.ask(need);
		if (answer === undefined) {
			break;
		}
		if (typeof answer === 'object') {
			return answer.refused;
		}
		if (answer === 'cancelled') {
			return { text: JSON.stringify({ success: false, error: `Not run: the run stopped while it waited for the user's OK (${need.action}).` }, undefined, 2), isError: true };
		}
		result = await o.run({ ...args, [USER_APPROVAL_PARAM]: issueToolApproval(need.kind, answer) });
	}
	return result;
}
