/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-187 (ANYAG-0915): the language of an answer. Real case (2026-12-21): a question in Chinese got a generic English
 * template, and every message AnyAgent itself added to the conversation (the wrap-up, the tools-off step, the completion
 * check's correction) was in English without saying which language to answer in. Now each of them names the language
 * (detected from the user's newest message with the UI-185 Chinese-character counting), and an answer in the wrong
 * language gets one rewrite.
 */

function counts(text: string): { han: number; latin: number } {
	const t = String(text ?? '');
	return { han: (t.match(/[\u3400-\u9fff]/g) ?? []).length, latin: (t.match(/[A-Za-z]/g) ?? []).length };
}

/** UI-185: whether a text is mostly Chinese (a Han character counts as much as 5 Latin letters, about one word). */
export function isMostlyChineseText(text: string): boolean {
	const { han, latin } = counts(text);
	return han > 0 && han * 5 >= latin;
}

/** The language AnyAgent asks for: Chinese, English, or undefined (no letters to tell). */
export type AnswerLanguage = 'Chinese' | 'English';

/** The language of the user's message: Chinese when mostly Chinese, English when it has Latin letters, else undefined. */
export function answerLanguageOf(userText: string): AnswerLanguage | undefined {
	if (isMostlyChineseText(userText)) {
		return 'Chinese';
	}
	return counts(userText).latin > 0 ? 'English' : undefined;
}

/**
 * UI-187: the language of an AI Agent card's Goal and Rules, only when it is clear: Chinese when mostly Chinese (the same
 * counting), English when there are Latin letters and (almost) no Chinese; undefined for a mixed text (then nothing is
 * added and nothing is rewritten).
 */
export function decidedAnswerLanguageOf(text: string): AnswerLanguage | undefined {
	const { han, latin } = counts(text);
	if (han > 0 && han * 5 >= latin) {
		return 'Chinese';
	}
	return latin > 0 && han * 50 < latin ? 'English' : undefined;
}

/** The language sentence for a known language ("Answer in Chinese (the user's language)."); '' when undefined. */
export function languageRuleFor(lang: AnswerLanguage | undefined, whose = 'the user\'s language'): string {
	return lang ? `Answer in ${lang} (${whose}).` : '';
}

/** The sentence every message AnyAgent adds to the conversation ends with ("Answer in Chinese (the user's language)."). */
export function answerLanguageRule(userText: string): string {
	const lang = answerLanguageOf(userText);
	return lang ? `Answer in ${lang} (the user's language).` : 'Answer in the language of the user\'s message.';
}

/** `text` with the language rule added (nothing added when the rule is empty). */
export function withLanguageRule(text: string, rule: string | undefined): string {
	return rule?.trim() ? `${text} ${rule.trim()}` : text;
}

/**
 * Whether an answer is mostly in another language than the user's (then it gets one rewrite). Only a clear case counts:
 * a Chinese question with an answer almost all in Latin letters (code names and paths in a Chinese answer are fine), or
 * an English question with an answer mostly in Chinese. Short answers (under 40 letters) never count.
 */
export function answerLanguageMismatch(userText: string, answer: string): AnswerLanguage | undefined {
	return answerNotIn(answerLanguageOf(userText), answer);
}

/** UI-187: `lang` when `answer` is clearly in another language (see {@link answerLanguageMismatch}), else undefined. */
export function answerNotIn(lang: AnswerLanguage | undefined, answer: string): AnswerLanguage | undefined {
	const { han, latin } = counts(answer);
	if (han + latin < 40) {
		return undefined;
	}
	if (lang === 'Chinese' && han * 10 < latin) {
		return 'Chinese';
	}
	if (lang === 'English' && han * 5 >= latin) {
		return 'English';
	}
	return undefined;
}

/** The system prompt of the one rewrite call (no tools). */
export function rewriteSystemPrompt(lang: AnswerLanguage): string {
	return `You rewrite an answer into ${lang}, the language of the user. Keep its meaning, order and structure (headings, numbered points, one per line), and keep every fact, number, name, ticket ID, file path, code and markdown exactly as it is. Do not add or remove anything. Reply with the rewritten answer only.`;
}

/** The user message of the rewrite call. */
export function rewriteRequest(lang: AnswerLanguage, question: string, answer: string): string {
	const q = String(question ?? '').trim();
	return [
		'=== THE USER\'S MESSAGE ===',
		q.length > 3000 ? `${q.slice(0, 3000)}\n... [cut]` : q,
		'',
		'=== THE ANSWER TO REWRITE ===',
		String(answer ?? '').trim(),
		'',
		`Rewrite the answer in ${lang} now.`
	].join('\n');
}
