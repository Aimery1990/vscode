/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-306: one rule for every model: a reply that was refused or blocked is an error, and so is one without an answer.
 *
 * The rule knows no model and no provider. It reads the fields in which a reply says why it ended (the few APIs in use name
 * them differently; almost every server speaks one of these APIs) and judges the word that stands there, so a model that was
 * never seen before is treated the same. The words of the answer itself are never judged: a model that says in ordinary
 * words that it cannot help has answered.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => v && typeof v === 'object' && !Array.isArray(v) ? v as Json : {};
const first = (v: unknown): Json => Array.isArray(v) ? obj(v[0]) : {};
const all = (v: unknown): Json[] => Array.isArray(v) ? v.map(obj) : [];
const str = (v: unknown): string => typeof v === 'string' ? v : '';

/** A reason why a reply ended that says it was refused or blocked ("refusal", "content_filter", "PROHIBITED_CONTENT"). */
const BLOCKED = /refus|filter|safety|prohibit|block|recitation|spii|policy|sensitive|inspection|moderation/i;

/** The code of an error that is about what was asked or written, not about the key, the limits or the form of the request. */
const CONTENT_ERROR = /content_?(?:filter|policy)|policy_violation|inspection|safety|sensitive|moderation/i;

/** What a reply says about its end; a streamed reply is read piece by piece. */
export class ReplyEnd {
	/** The fields that say it, as they came. */
	private readonly raw: Json = {};
	private blocked = false;
	/** The model's own words in the field for a refusal. */
	private said = '';
	private why = '';

	read(piece: unknown): void {
		const json = obj(piece);
		const choice = first(json.choices);
		const candidate = first(json.candidates);
		for (const [from, name, about] of [
			[json, 'stop_reason', 'stop_details'], [obj(json.delta), 'stop_reason', 'stop_details'],
			[choice, 'finish_reason', undefined],
			[candidate, 'finishReason', 'finishMessage'],
			[obj(json.incomplete_details), 'reason', undefined]
		] as const) {
			if (str(from[name])) {
				this.blocked ||= BLOCKED.test(str(from[name]));
				this.raw[name] = from[name];
				if (about && from[about] !== undefined) {
					this.raw[about] = from[about];
					this.why ||= str(from[about]) || str(obj(from[about]).explanation);
				}
			}
		}
		const asked = obj(json.promptFeedback);
		if (str(asked.blockReason)) {
			this.blocked = true; // the question itself: whatever the reason is called
			this.raw.promptFeedback = asked;
			this.why ||= str(asked.blockReasonMessage);
		}
		const refusals = [choice.message, choice.delta, ...all(json.output).flatMap(o => all(o.content))].map(m => str(obj(m).refusal));
		if (refusals.some(r => r)) {
			this.said += refusals.join('');
			this.raw.refusal = this.said;
		}
	}

	/**
	 * The message when the model refused: a plain sentence with its reason, then the original error. A part of an answer that
	 * came before a block counts for nothing. The field for a refusal alone counts only without an answer (some servers use it
	 * for a remark beside one).
	 */
	refused(model: string, hasAnswer: boolean): string | undefined {
		return this.blocked || (!hasAnswer && this.said.trim()) ? refusedMessage(model, this.why.trim() || this.said.trim(), JSON.stringify(this.raw)) : undefined;
	}
}

export function refusedMessage(model: string, why: string, original: string): string {
	return `The model "${model}" refused to answer this request${why ? `: ${why}` : '.'}\n\nOriginal error: ${original}`;
}

/** The message when a reply has no answer in it: its raw data is no answer. */
export function noAnswerMessage(model: string, reply: string): string {
	return `The model "${model}" sent no answer.\n\nOriginal error: ${reply}`;
}

/** Undefined: this failed request was not failed for what was asked. */
export function refusedByError(model: string, body: string): string | undefined {
	let json: Json;
	try {
		json = obj(JSON.parse(body));
	} catch {
		return undefined;
	}
	const error = json.error && typeof json.error === 'object' ? obj(json.error) : json;
	return CONTENT_ERROR.test(`${str(error.code)} ${str(error.type)}`) ? refusedMessage(model, str(error.message), body) : undefined;
}
