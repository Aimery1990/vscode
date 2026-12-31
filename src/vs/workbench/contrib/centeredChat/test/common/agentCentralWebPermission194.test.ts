/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { buildProtectedRequest, buildSkillRequest, buildWaitRequest, IPermissionRequest, skillChoicesOf } from '../../../aiAgent/common/permissionRequest.js';
import { coveredLater } from '../../../aiAgent/common/leftOutCalls.js';
import { answeredOnText, parseWebAccessChoice, webPermissionAnswer, webPermissionRequest, webPin } from '../../common/agentCentralWebPermission.js';
import { planAnyAgentWebRequest } from '../../../anyagentWeb/common/anyagentWebRequests.js';

const ordinary: IPermissionRequest = {
	id: 'r1', key: 'central:s1', asker: 'central', who: 'Agent Central', action: 'Run the command: mkdir out', kind: 'project', missing: 'project',
	sentence: 'Agent Central wants to run the command: mkdir out in /Users/me/proj.', tool: 'anyagent_run_command', args: '{"command":"mkdir out","cwd":"/Users/me/proj"}',
	alwaysLabel: 'Always allow changing files and running commands in this project', alwaysTitle: 'Allow until you revoke it', offerAll: false, heading: 'Change in this project', why: 'make the folder'
};
const safe = (t: string) => t.split('/Users/me').join('~');

suite('UI-194: permission requests answered from AnyAgent Web', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('an ordinary request: the computer\'s heading, sentence, reason, call and buttons (home as ~)', () => {
		const w = webPermissionRequest(ordinary, undefined, 0, safe);
		assert.strictEqual(w.heading, 'Change in this project');
		assert.strictEqual(w.icon, 'shield');
		assert.strictEqual(w.sentence, 'Agent Central wants to run the command: mkdir out in ~/proj.');
		assert.strictEqual(w.why, 'make the folder');
		assert.deepStrictEqual(w.details, { summary: 'The call: anyagent_run_command', text: '{"command":"mkdir out","cwd":"~/proj"}', open: false });
		assert.deepStrictEqual(w.buttons.map(b => [b.action, b.label, b.primary]), [['once', 'Allow once', true], ['always', 'Always allow changing files and running commands in this project', false], ['deny', 'Don\'t allow', false]]);
		assert.deepStrictEqual(webPermissionAnswer(ordinary, 'always'), { answer: 'always' });
		assert.deepStrictEqual(webPermissionAnswer(ordinary, 'deny'), { answer: 'deny' });
		assert.strictEqual(webPermissionAnswer(ordinary, 'run_now'), undefined);
		assert.strictEqual(webPermissionAnswer({ ...ordinary, alwaysLabel: '' }, 'always'), undefined);
	});

	test('CI-210: skills: the order of the computer, and one answer for all of them, which the page says', () => {
		const skills = ['pdf', 'report'].map(id => ({ id, name: id, from: `github.com/abc/${id}` }));
		const many = buildSkillRequest({ id: 's', key: 'k', asker: 'card', who: 'AI Agent "A"', skills });
		const w = webPermissionRequest(many, undefined, 0, safe);
		assert.deepStrictEqual(w.buttons.map(b => [b.action, b.label]), [['always', 'Always allow'], ['once', 'Allow for this card'], ['deny', 'Remove']]);
		assert.ok(/^Your answer here is for all 2 skills\. On your computer you can answer for each one\./.test(w.plain!.covers), w.plain!.covers);
		assert.ok(/"pdf".*"report"/.test(w.plain!.title) && !/Do not run it/.test(JSON.stringify(w.buttons)));
		assert.deepStrictEqual(skillChoicesOf(skills, webPermissionAnswer(many, 'once')!), { pdf: 'here', report: 'here' });
		assert.deepStrictEqual(skillChoicesOf(skills, webPermissionAnswer(many, 'deny')!), { pdf: 'remove', report: 'remove' });
		assert.ok(/^"Always allow" covers: all 2 skills, in every chat and every card/.test(coveredLater(many)), coveredLater(many));
		const one = webPermissionRequest(buildSkillRequest({ id: 's', key: 'k', asker: 'central', who: 'Agent Central', skills: skills.slice(0, 1) }), undefined, 0, safe);
		assert.ok(one.buttons[1].label === 'Allow for this chat' && !/for all/.test(one.plain!.covers), JSON.stringify(one));
	});

	test('a protected location never sends its path or the call; only "Allow access…" and "Don\'t allow"', () => {
		const r = buildProtectedRequest({ id: 'p1', key: 'central:s1', asker: 'central', who: 'Agent Central', tool: 'anyagent_read_file', args: { path: '/Users/me/proj/.env' }, hit: { entry: 'builtin-env', path: '/Users/me/proj/.env', builtIn: '.env files' }, neutralFolder: '/Users/me/proj' });
		const w = webPermissionRequest(r, undefined, 0, safe);
		assert.ok(!JSON.stringify(w).includes('.env') && !JSON.stringify(w).includes('/proj'), JSON.stringify(w));
		assert.strictEqual(w.icon, 'lock');
		assert.deepStrictEqual(w.buttons.map(b => b.action), ['access', 'deny']);
		assert.strictEqual(webPermissionAnswer(r, 'once'), undefined, 'allowed only with the PIN');
		assert.strictEqual(w.countdown, undefined, 'no wait given: it waits until it is answered');
		// CI-246: with the wait: an older website reads the countdown in the sentence and never "Running in ..." (no countdown_ms)
		const c = webPermissionRequest({ ...r, autoAnswerMs: 10_000 }, 9_000, 1_500, safe);
		assert.match(c.sentence, /shows what it is\. Not allowed after 10 s without an answer$/);
		assert.strictEqual(webPermissionRequest({ ...r, autoAnswerMs: 10_000 }, 9_000, 6_500, safe).sentence, c.sentence, 'CI-284: the same text while it counts');
		assert.strictEqual(c.countdown_ms, undefined);
		assert.deepStrictEqual([c.countdown?.ms, c.countdown?.text], [7_500, 'Not allowed in {s} s']);
		assert.ok(!/Not allowed/.test(c.countdown!.sentence));
		assert.deepStrictEqual(webPermissionAnswer(r, 'deny'), { answer: 'deny' });
	});

	test('the 10 s card: countdown, Run now / Allow access… / Don\'t ask again in this chat', () => {
		const r = buildWaitRequest({ id: 'w1', key: 'central:s1', asker: 'central', who: 'Agent Central', tool: 'anyagent_run_command', args: { command: 'grep -rn x .' }, entries: ['e1'], waitMs: 10_000 });
		const w = webPermissionRequest(r, 10_000, 2_500, safe);
		assert.strictEqual(w.countdown_ms, 7_500);
		assert.strictEqual(w.sentence, 'Running in 8 s with them left out.');
		assert.deepStrictEqual(w.buttons.map(b => b.label), ['Run now', 'Allow access…', 'Don\'t ask again in this chat']);
		assert.strictEqual(webPermissionRequest(r, undefined, 0, safe).sentence, 'Paused. Waiting for your choice.');
		// CI-246: a website that can pause gets the countdown on its own
		assert.deepStrictEqual(w.countdown, { ms: 7_500, text: 'Running in {s} s with them left out.', sentence: '' });
		assert.deepStrictEqual(webPermissionRequest(r, undefined, 0, safe).countdown, { text: 'Paused. Waiting for your choice.', sentence: '' });
		assert.deepStrictEqual(webPermissionAnswer(r, 'run_now'), { answer: 'once' });
		assert.deepStrictEqual(webPermissionAnswer(r, 'no_wait'), { answer: 'once', noWaitAgain: true });
		assert.strictEqual(webPermissionAnswer(r, 'deny'), undefined);
		assert.strictEqual(answeredOnText('your computer'), 'Answered on your computer.');
	});

	test('the access panel\'s choice is checked: offered items, a duration, a future date, an offered scope', () => {
		const now = new Date(2026, 11, 21, 12).getTime();
		const scopes = { workspace: 'C194', project: '/p' };
		assert.deepStrictEqual(parseWebAccessChoice({ entries: ['e1', 'x'], duration: 'once', scope: 'workspace', level: 'read' }, ['e1'], scopes, now), { ok: true, choice: { entries: ['e1'], duration: 'once', scope: 'workspace', level: 'read' } });
		assert.deepStrictEqual(parseWebAccessChoice({ entries: ['x'], duration: 'once', scope: 'project' }, ['e1'], scopes, now), { ok: false, error: 'Pick at least one item.' });
		assert.deepStrictEqual(parseWebAccessChoice({ entries: ['e1'], duration: 'forever', scope: 'project' }, ['e1'], scopes, now), { ok: false, error: 'Pick for how long.' });
		assert.deepStrictEqual(parseWebAccessChoice({ entries: ['e1'], duration: 'until', until: '2026-12-20', scope: 'project' }, ['e1'], scopes, now), { ok: false, error: 'Pick a date that is not in the past.' });
		const until = parseWebAccessChoice({ entries: ['e1'], duration: 'until', until: '2026-12-24', scope: 'project', level: 'change' }, ['e1'], scopes, now);
		assert.ok(until.ok && until.choice.until! > now && until.choice.level === 'change');
		assert.deepStrictEqual(parseWebAccessChoice({ entries: ['e1'], duration: 'once', scope: 'workspace' }, ['e1'], { project: '/p' }, now), { ok: false, error: 'Pick where the access counts.' });
		assert.strictEqual(webPin('123456'), '123456');
		assert.strictEqual(webPin('12345'), undefined);
		assert.strictEqual(webPin('12345a'), undefined);
	});

	test('the relay methods: only the request / left-out call of a chat, the PIN passed as typed', () => {
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.answer', { session_id: 's1', request_id: 'r-1', action: 'once', extra: 1 }), { kind: 'permissionAnswer', sessionId: 's1', requestId: 'r-1', action: 'once' });
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.access', { session_id: 's1', request_id: 'r-1', pin: '123456' }), { kind: 'permissionAccess', sessionId: 's1', target: { type: 'request', id: 'r-1' }, pin: '123456' });
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.access', { session_id: 's1', left_out_key: 'leftout-a-b', cancel: true }), { kind: 'permissionAccess', sessionId: 's1', target: { type: 'leftOut', id: 'leftout-a-b' }, cancel: true });
		assert.deepStrictEqual(planAnyAgentWebRequest('permission.grant', { session_id: 's1', request_id: 'r-1', choice: { a: 1 } }), { kind: 'permissionGrant', sessionId: 's1', target: { type: 'request', id: 'r-1' }, choice: { a: 1 } });
		assert.strictEqual(planAnyAgentWebRequest('permission.answer', { session_id: 's1' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('permission.access', { session_id: 's1', request_id: '../x' }).kind, 'error');
		assert.strictEqual(planAnyAgentWebRequest('permission.grant', { request_id: 'r' }).kind, 'error');
	});
});
