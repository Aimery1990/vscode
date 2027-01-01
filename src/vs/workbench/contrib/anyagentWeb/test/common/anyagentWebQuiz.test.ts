/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { quizGate, quizTries } from '../../../customModules/common/quizAccess.js';
import { IQuizConfig, IQuizQuestion, scoreQuiz } from '../../../customModules/common/quizComponent.js';
import { accessForWeb, answersShown, findQuizField, findWebQuizMedia, gatedQuizForWeb, looksLikeQuizMedia, parseWebQuizRequest, QUIZ_HIDDEN_TEXT, quizForWeb, quizOfTicket, quizValueWithState, readWebQuizAnswers, sameQuizAnswers, stripQuizSecrets, triesForWeb, webQuizMedia, webQuizTokens, webSubmitInTime } from '../../common/anyagentWebQuiz.js';
import { planAnyAgentWebRequest } from '../../common/anyagentWebRequests.js';

const text = (t: string) => [{ type: 'text' as const, text: t }];
const QUESTIONS: IQuizQuestion[] = [
	{ id: 'q1', type: 'single', stem: [...text('Which one?'), { type: 'image', file: 'quiz/SECRETFILE.png' }], options: [{ id: 'SECRETID', content: text('North'), correct: true }, { id: 'b', content: text('South') }], explanation: text('SECRETexplain'), source: { material: 'SECRETbook', quote: 'SECRETquote' } },
	{ id: 'q2', type: 'multiple', stem: text('Which two?'), options: [{ id: 'a', content: text('One'), correct: true }, { id: 'b', content: text('Two'), correct: true }, { id: 'c', content: text('Three') }], points: 2 },
	{ id: 'q3', type: 'fill', stem: text('___ and ___'), blanks: [{ accepted: ['SECRETone'] }, { accepted: ['SECRETtwo'] }] },
	{ id: 'q4', type: 'open', stem: [...text('Why?'), { type: 'audio', file: 'quiz/a.mp3', transcript: 'SECRETtranscript', start: 1, end: 3 }], reference: [...text('SECRETref'), { type: 'image', file: 'quiz/ref.png' }], keyPoints: ['SECRETpoint'], playLimit: 2 },
	{ id: 'q5', type: 'order', stem: text('Sort'), items: [{ id: 'i1', content: text('First') }, { id: 'i2', content: text('Second') }, { id: 'i3', content: text('Third') }, { id: 'i4', content: text('Alien'), exclude: true }] }
];
const same = (t: string) => t;
const config = { quizQuestions: QUESTIONS };
const RIGHT = { q1: 'SECRETID', q2: ['b', 'a'], q3: ['SECRETone', 'x'], q4: 'my text', q5: ['i1', 'i2', 'i3'] };
const result = scoreQuiz(QUESTIONS, RIGHT, { attempt: 1, startedAt: 1000, submittedAt: 61000 });
/** The website's name of an option or item. */
const name = (q: number, id: string) => webQuizTokens(QUESTIONS[q]).find(t => t.id === id)!.token;

suite('AnyAgent Web - Quiz (UI-214)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('before Submit nothing of the answers is sent', () => {
		const json = JSON.stringify(quizForWeb('quiz', config, {}, false, same));
		assert.ok(!json.includes('SECRET'), json);
		assert.ok(!/correct|exclude|accepted|"i[0-9]+":|explanation|reference|key_points|source|quiz\//.test(json), json);
		const q = quizForWeb('quiz', config, {}, false, same).questions;
		assert.deepStrictEqual(q.map(x => [x.type, x.points, x.choices?.length, x.blanks, x.play_limit]), [['single', 1, 2, undefined, undefined], ['multiple', 2, 3, undefined, undefined], ['fill', 1, undefined, 2, undefined], ['open', 1, undefined, undefined, 2], ['order', 1, 4, undefined, undefined]]);
		assert.deepStrictEqual(q[3].stem[1], { type: 'audio', media: 's0', start: 1, end: 3, has_transcript: true, played: 0 });
	});

	test('the order and names of items do not depend on the right order', () => {
		const turned = { ...QUESTIONS[4], items: [...QUESTIONS[4].items!].reverse() };
		const shown = (q: IQuizQuestion) => JSON.stringify(quizForWeb('quiz', { quizQuestions: [q] }, {}, false, same));
		assert.strictEqual(shown(turned), shown(QUESTIONS[4]));
		// neither the version of a question
		const other = { ...QUESTIONS[0], options: QUESTIONS[0].options!.map(o => ({ id: o.id, content: o.content, ...(o.correct ? {} : { correct: true }) })), explanation: text('x') };
		assert.strictEqual(shown(other), shown(QUESTIONS[0]));
	});

	test('after Submit the answers are sent; not while answering again, not for new questions', () => {
		const q = quizForWeb('quiz', config, { quizLastResult: result }, false, same);
		const a = q.result!.answers!;
		assert.deepStrictEqual(a.q1, { answer: [name(0, 'SECRETID')], right: [name(0, 'SECRETID')], explanation: text('SECRETexplain'), source: 'SECRETbook - "SECRETquote"' });
		assert.deepStrictEqual(a.q3, { answer: ['SECRETone', 'x'], accepted: [['SECRETone'], ['SECRETtwo']], blanks_right: [true, false] });
		assert.deepStrictEqual(a.q4.transcripts, { s0: 'SECRETtranscript' });
		assert.deepStrictEqual(a.q5.order, ['i1', 'i2', 'i3'].map(i => name(4, i)));
		assert.strictEqual(q.result!.line, 'Score 4.5 / 6 (attempt 1, 1:00) - 1 written answer not scored yet');
		const again = quizForWeb('quiz', config, { quizLastResult: result }, true, same);
		assert.strictEqual(again.result!.answers, undefined);
		assert.ok(!JSON.stringify(again).includes('SECRET'));
		const newer: IQuizQuestion = { ...QUESTIONS[0], generatedBy: { at: new Date(90000).toISOString() } };
		assert.deepStrictEqual([answersShown(newer, result), answersShown(QUESTIONS[0], result), answersShown({ ...QUESTIONS[0], id: 'q9' }, result), answersShown(QUESTIONS[0], undefined)], [false, true, false, false]);
	});

	const PW = { salt: 'SECRETsalt', hash: 'SECREThash', iterations: 1000 };
	const limited: IQuizConfig = { ...config, quizAccess: { from: new Date(100000).toISOString(), until: new Date(200000).toISOString() }, quizPassword: PW };
	const accessAt = (c: IQuizConfig, unlocked: boolean, now: number, submitted = false) => accessForWeb(quizGate(c, unlocked, now), c, submitted ? { quizLastResult: result } : {}, now);

	test('CI-302: not open or locked: the state and the times, nothing of the quiz', () => {
		const sent = (c: IQuizConfig, unlocked: boolean, now: number, submitted: boolean) => gatedQuizForWeb('quiz', accessAt(c, unlocked, now, submitted), submitted ? { quizLastResult: result, quizAttempts: 1, quizPlays: { 'q4#0': 1 } } : {});
		assert.deepStrictEqual(sent(limited, false, 50000, true), { card_id: 'quiz', rev: '', attempts: 0, questions: [], access: { state: 'not-open-yet', now: 50000, opens_at: 100000, closes_at: 200000 } });
		assert.deepStrictEqual(sent(limited, false, 100000, true), { card_id: 'quiz', rev: '', attempts: 0, questions: [], access: { state: 'password', now: 100000, opens_at: 100000, closes_at: 200000, needs_password: true } });
		// closed: the total only; the password only when there is something to see with it
		assert.deepStrictEqual(sent(limited, false, 200000, true), { card_id: 'quiz', rev: '', attempts: 0, questions: [], access: { state: 'closed', now: 200000, opens_at: 100000, closes_at: 200000, needs_password: true }, result: { attempt: 1, line: 'Score 4.5 / 6 (attempt 1, 1:00) - 1 written answer not scored yet', submitted: quizForWeb('quiz', config, { quizLastResult: result }, true, same).result!.submitted, scores: [] } });
		assert.deepStrictEqual([accessAt(limited, false, 200000).needs_password, accessAt({ ...limited, quizShowAnswers: false }, false, 200000, true).needs_password], [undefined, undefined]);
		assert.deepStrictEqual([accessAt(limited, true, 150000).state, accessAt(limited, true, 200000, true).state, accessAt({ ...limited, quizShowAnswers: false }, true, 200000, true).state, accessAt({ quizAccess: { from: 'x' } }, true, 0).state], ['open', 'review', 'closed', 'invalid']);
		for (const now of [50000, 150000, 250000]) {
			assert.ok(!/SECRET|quiz\/|Which|Sort/.test(JSON.stringify(sent(limited, false, now, true))));
		}
	});

	test('CI-302: answers count until one minute after closing time', () => {
		const inTime = (now: number, unlocked = true) => webSubmitInTime(quizGate(limited, unlocked, now), now);
		assert.deepStrictEqual([inTime(99999), inTime(100000), inTime(199999), inTime(200000), inTime(260000), inTime(260001), inTime(150000, false), inTime(230000, false)], [false, true, true, true, true, false, false, false]);
	});

	test('CI-305: answers not shown: only the total and what is not scored, after Submit, when answering again and in media', () => {
		const hidden: IQuizConfig = { ...config, quizShowAnswers: false };
		const scored = { ...result, questions: result.questions.map(q => q.id === 'q4' ? { ...q, feedback: 'SECRETfeedback' } : q) };
		for (const answering of [false, true]) {
			const q = quizForWeb('quiz', hidden, { quizLastResult: scored, quizAttempts: 1 }, answering, same);
			assert.deepStrictEqual(Object.keys(q.result!), ['attempt', 'line', 'submitted', 'scores']);
			assert.deepStrictEqual([q.result!.scores, q.answers_hidden, q.to_score], [[], true, answering ? undefined : ['q4']]);
			const json = JSON.stringify(q);
			assert.ok(!json.includes('SECRET') && !/"(correct|right|order|accepted|blanks_right|answers|feedback|transcripts|explanation|key_points|score)":/.test(json), json);
		}
		assert.strictEqual(findWebQuizMedia(hidden, result, 'q4', 'r0'), undefined);
		assert.strictEqual(findWebQuizMedia(hidden, result, 'q4', 's0')?.part.file, 'quiz/a.mp3');
		// switched on later: the same attempt shows its answers
		assert.ok(quizForWeb('quiz', { ...hidden, quizShowAnswers: true }, { quizLastResult: scored }, false, same).result!.answers!.q1.right);
	});

	test('CI-307: the limit: what the phone is told; without a result and an attempt left nothing of the quiz', () => {
		assert.strictEqual(triesForWeb(quizTries({}, { quizAttempts: 3 })), undefined);
		assert.deepStrictEqual(triesForWeb(quizTries({ quizAttemptsAllowed: 3 }, { quizAttempts: 1 })), { used: 1, may_start: true, may_submit: true, answering_text: 'Attempt 2 of 3, 1 more after this one', text: '2 of 3 attempts left' });
		assert.deepStrictEqual(triesForWeb(quizTries({ quizAttemptsAllowed: 1 }, { quizLastResult: result })), { used: 1, may_start: false, may_submit: false, answering_text: '1 of 1 attempts used', text: '1 of 1 attempts used' });
		assert.ok(/cannot be read/.test(triesForWeb(quizTries({ quizAttemptsAllowed: 'x' }, {}))?.problem ?? ''));
		const access = (allowed: number | string, state: object) => { const c: IQuizConfig = { ...config, quizAttemptsAllowed: allowed }; return accessForWeb(quizGate(c, false, 5), c, state, 5, quizTries(c, state)); };
		assert.deepStrictEqual([access(1, {}).state, access(1, { quizAttempts: 1 }).state, access(1, { quizLastResult: result }).state, access('x', {}).state], ['open', 'no-attempts', 'open', 'no-attempts']);
		assert.deepStrictEqual(gatedQuizForWeb('quiz', access(1, { quizAttempts: 1 }), { quizAttempts: 1 }), { card_id: 'quiz', rev: '', attempts: 0, questions: [], access: { state: 'no-attempts', now: 5 } });
		// a count that cannot be read is not taken away by another save
		assert.strictEqual(quizValueWithState('{"quizAttempts":"many"}', { quizPlays: { a: 1 } }), '{"quizAttempts":"many","quizPlays":{"a":1}}');
	});

	test('CI-302: the password hash is in no other answer to the website', () => {
		const out = stripQuizSecrets({ fields: [{ type: 'quiz', quizPassword: PW, quizAccess: { until: 'x' } }], text: `a ${JSON.stringify({ quizPassword: PW })}`, value: JSON.stringify({ quizPassword: PW, quizAttempts: 1 }) });
		assert.deepStrictEqual(out, { fields: [{ type: 'quiz', quizAccess: { until: 'x' } }], text: QUIZ_HIDDEN_TEXT, value: '{"quizAttempts":1}' });
		assert.strictEqual(stripQuizSecrets({ diff: '+ "salt": "SECRETsalt",' }, true).diff, QUIZ_HIDDEN_TEXT);
	});

	const MATCH: IQuizQuestion = {
		id: 'm1', type: 'match', points: 3, stem: text('Match'),
		pairs: [{ id: 'p1', left: text('Cat'), right: text('Meow') }, { id: 'p2', left: text('Dog'), right: [{ type: 'audio', file: 'quiz/SECRETbark.mp3', transcript: 'SECRETwoof' }] }, { id: 'p3', left: text('Cow'), right: text('Moo') }],
		extras: [{ id: 'x1', content: text('Tweet') }], explanation: text('SECRETexplain')
	};

	test('CI-303 matching: both sides in an order of their own, nothing tells what belongs together before Submit', () => {
		const cfg: IQuizConfig = { quizQuestions: [MATCH] };
		const before = quizForWeb('quiz', cfg, {}, true, same);
		const q = before.questions[0];
		assert.deepStrictEqual([q.left?.map(x => x.id), q.right?.map(x => x.id), q.choices], [['a1', 'a2', 'a3'], ['b1', 'b2', 'b3', 'b4'], undefined]);
		assert.ok(!/SECRET|"p\d"|"x1"|pairs|extras/.test(JSON.stringify(before)), JSON.stringify(before));
		// the stored order and the ids change nothing of what is sent
		const other: IQuizQuestion = { ...MATCH, pairs: [...MATCH.pairs!].reverse().map((p, i) => ({ ...p, id: `z${i}` })) };
		assert.deepStrictEqual(quizForWeb('quiz', { quizQuestions: [other] }, {}, true, same), before);
		const name = (list: typeof q.left, s: string) => list!.find(x => JSON.stringify(x.content).includes(s))!.id;
		const at = (s: string) => q.left!.findIndex(x => JSON.stringify(x.content).includes(s));
		const answer = ['', '', ''];
		answer[at('Cat')] = name(q.right, 'Meow');
		answer[at('Cow')] = name(q.right, 'Tweet');
		assert.deepStrictEqual(readWebQuizAnswers([MATCH], { m1: answer }), { ok: true, answers: { m1: ['p1', '', 'x1'] } });
		for (const bad of [['b1', 'b1', ''], ['b9'], ['a1'], ['', '', '', 'b1'], 'b1', [1]]) {
			assert.strictEqual(readWebQuizAnswers([MATCH], { m1: bad }).ok, false, JSON.stringify(bad));
		}
		const r = scoreQuiz([MATCH], { m1: ['p1', '', 'x1'] }, { attempt: 1, startedAt: 0, submittedAt: 60000 });
		const after = quizForWeb('quiz', cfg, { quizLastResult: r }, false, same).result!.answers!.m1;
		assert.deepStrictEqual([after.answer, r.score], [answer, 1]);
		assert.strictEqual(after.matches![at('Cat')], name(q.right, 'Meow'));
		assert.strictEqual(after.matches![at('Cow')], name(q.right, 'Moo'));
		assert.deepStrictEqual(Object.values(after.transcripts!), ['SECRETwoof']);
		const hidden = JSON.stringify(quizForWeb('quiz', { ...cfg, quizShowAnswers: false }, { quizLastResult: r }, false, same));
		assert.ok(!/SECRET|matches|"answer"/.test(hidden), hidden);
		// its media have names the website may ask for
		const m = webQuizMedia(MATCH)[0];
		assert.deepStrictEqual([m.playKey, parseWebQuizRequest('quiz.media', { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'quiz', question_id: 'm1', media: m.token }).ok], ['m1.p2.r#0', true]);
		for (const piece of ['+ "pairs": [', '"left": "Cat", "right": "Meow"', '{\\"left\\":[{\\"type\\":\\"text\\"}],\\"right\\":[']) { assert.strictEqual(stripQuizSecrets({ d: piece }, true).d, QUIZ_HIDDEN_TEXT, piece); }
		assert.strictEqual(stripQuizSecrets({ d: '{"left": 4, "right": 8}' }, true).d, '{"left": 4, "right": 8}');
	});

	test('media are named by their place; reference media only after Submit', () => {
		assert.strictEqual(findWebQuizMedia(config, undefined, 'q1', 's0')?.part.file, 'quiz/SECRETFILE.png');
		assert.strictEqual(findWebQuizMedia(config, undefined, 'q4', 's0')?.playKey, 'q4#0');
		assert.strictEqual(findWebQuizMedia(config, undefined, 'q4', 'r0'), undefined);
		assert.strictEqual(findWebQuizMedia(config, result, 'q4', 'r0')?.part.file, 'quiz/ref.png');
		assert.strictEqual(findWebQuizMedia(config, result, 'q4', 's5'), undefined);
	});

	test('answers are checked and turned into the real ids', () => {
		const ok = readWebQuizAnswers(QUESTIONS, { q1: name(0, 'b'), q2: [name(1, 'a')], q3: ['x', ''], q4: 'text', q5: [name(4, 'i2'), name(4, 'i4')] });
		assert.deepStrictEqual(ok, { ok: true, answers: { q1: 'b', q2: ['a'], q3: ['x', ''], q4: 'text', q5: ['i2', 'i4'] } });
		for (const bad of [undefined, [], { nope: 'o1' }, { q1: 'SECRETID' }, { q1: ['o1'] }, { q2: ['o1', 'o1'] }, { q2: ['o9'] }, { q2: 'o1' }, { q3: ['a', 'b', 'c'] }, { q3: 'a' }, { q3: ['x'.repeat(1001)] }, { q4: ['x'] }, { q4: 'x'.repeat(20001) }, { q5: ['i1', 5] }, { q1: { toString: 'o1' } }]) {
			assert.strictEqual(readWebQuizAnswers(QUESTIONS, bad).ok, false, JSON.stringify(bad)?.slice(0, 80));
		}
		assert.ok(sameQuizAnswers(QUESTIONS, RIGHT, { ...RIGHT, q2: ['a', 'b'] }));
		assert.ok(!sameQuizAnswers(QUESTIONS, RIGHT, { ...RIGHT, q5: ['i2', 'i1', 'i3'] }));
		assert.ok(sameQuizAnswers(QUESTIONS, { q3: ['', ''] }, {}));
	});

	test('only the learner state of the stored value changes', () => {
		const before = JSON.stringify({ quizMaterialText: 'kept', targetModel: 'm', other: 1, quizPlays: { a: 1 } });
		assert.deepStrictEqual(JSON.parse(quizValueWithState(before, { quizLastResult: result, quizAttempts: 1 })), { quizMaterialText: 'kept', targetModel: 'm', other: 1, quizLastResult: JSON.parse(JSON.stringify(result)), quizAttempts: 1 });
		assert.strictEqual(quizValueWithState(undefined, { quizPlays: { 'q4#0': 1 } }), '{"quizPlays":{"q4#0":1}}');
		assert.throws(() => quizValueWithState('{broken', { quizAttempts: 1 }));
	});

	test('settings: Freestyle from the structure, a template ticket its own first', () => {
		const field = { id: 'quiz_1', label: 'My quiz', type: 'quiz', quizQuestions: QUESTIONS };
		assert.strictEqual(quizOfTicket(field, '{"quizAttempts":2}', true).config.quizQuestions?.length, 5);
		assert.strictEqual(quizOfTicket(field, JSON.stringify({ quizQuestions: QUESTIONS.slice(0, 2) }), false).config.quizQuestions?.length, 2);
		assert.strictEqual(findQuizField([{ id: 'x', type: 'text' }, field], 'my quiz'), field);
		assert.strictEqual(findQuizField([{ id: 'x', type: 'text' }], 'x'), undefined);
	});

	test('no other answer to the website holds a quiz', () => {
		const secret = { quizQuestions: QUESTIONS, quizMaterialText: 'SECRETbook', quizAttempts: 1, quizLastResult: result };
		const out = stripQuizSecrets({
			title: 'My "quizQuestions" note', schema_definition: { fields: [{ id: 'quiz_1', label: 'Q', type: 'quiz', ...secret }, { id: 't', correct: true }] },
			self_defined_data: { Q: JSON.stringify(secret), Other: '{"correct":true}' }, ticket_json: JSON.stringify({ fields: { Q: JSON.stringify(secret) } }, null, 2), text: `before ${JSON.stringify(secret)}`
		});
		const json = JSON.stringify(out);
		assert.ok(!json.includes('SECRET'), json);
		assert.strictEqual(out.title, 'My "quizQuestions" note');
		assert.strictEqual(out.self_defined_data.Other, '{"correct":true}');
		assert.strictEqual(out.text, QUIZ_HIDDEN_TEXT);
		assert.deepStrictEqual(JSON.parse(out.self_defined_data.Q), { quizAttempts: 1, quizLastResult: { attempt: 1, submittedAt: result.submittedAt, durationMs: 60000, score: 4.5, maxScore: 6, pending: 1 } });
		// a cut history diff
		assert.strictEqual(stripQuizSecrets({ diff: '+ "content": "North", "correct": true' }, true).diff, QUIZ_HIDDEN_TEXT);
	});

	test('requests', () => {
		const of = { workspace_id: 'W-0000', ticket_id: 'W-0001', card_id: 'quiz_1' };
		const action = (m: string, p: Record<string, unknown>) => { const r = parseWebQuizRequest(m, { ...of, ...p }); return r.ok ? r.request.action : r.error; };
		assert.deepStrictEqual([
			action('quiz.get', {}), action('quiz.submit', { rev: 'x', attempt: 1, answers: {} }), action('quiz.submit', { rev: 'x', attempt: '1' }), action('quiz.media', { question_id: 'q1', media: '../x' }),
			action('quiz.media', { question_id: 'q1', media: 'o2.0', offset: -1 }), action('quiz.media', { question_id: 'q1', media: 'o2.0' }), action('quiz.play', { question_id: 'q1', media: 's0' }), action('quiz.again', {}), action('quiz.score', {}),
			action('quiz.unlock', { password: ' pass word ' }), action('quiz.unlock', { password: '' }), action('quiz.unlock', { password: 'x'.repeat(201) }), action('quiz.unlock', { password: 5 })
		], ['get', 'submit', 'attempt is missing.', 'media is missing.', 'offset must be a whole number.', 'media', 'play_id is missing.', 'attempt is missing.', 'question_id is missing.', 'unlock', 'password is missing.', 'password is missing.', 'password is missing.']);
		const unlock = parseWebQuizRequest('quiz.unlock', { ...of, password: ' pass word ', access: 'abc' });
		assert.ok(unlock.ok && unlock.request.action === 'unlock' && unlock.request.password === ' pass word ' && unlock.request.access === 'abc');
		const long = parseWebQuizRequest('quiz.submit', { ...of, rev: 'x', attempt: 1, elapsed_ms: 1e15 });
		assert.ok(long.ok && long.request.action === 'submit' && long.request.elapsedMs === 7 * 86400000);
		assert.strictEqual(planAnyAgentWebRequest('quiz.get', of).kind, 'quiz');
		assert.strictEqual(planAnyAgentWebRequest('quiz.edit', of).kind, 'error');
	});

	test('media files are what their question says', () => {
		const bytes = (s: string) => Uint8Array.from(s, c => c.charCodeAt(0));
		assert.deepStrictEqual([
			looksLikeQuizMedia('image', bytes('\u0089PNG....')), looksLikeQuizMedia('image', bytes('<svg xmlns=')), looksLikeQuizMedia('image', bytes('SECRET=abc')), looksLikeQuizMedia('image', bytes('<html>')),
			looksLikeQuizMedia('audio', bytes('RIFF0000WAVE')), looksLikeQuizMedia('audio', bytes('RIFF0000WEBP')), looksLikeQuizMedia('video', bytes('0000ftypisom')), looksLikeQuizMedia('video', bytes('hello world!'))
		], [true, true, false, false, true, false, true, false]);
	});
});
