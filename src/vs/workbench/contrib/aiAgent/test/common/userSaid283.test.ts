/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits } from '../../../workflowsManager/common/workflowAiCanvas.js';
import { floorAiAgentCardValue } from '../../common/aiAgentConfig.js';
import { grantAiAgentPermissions } from '../../common/aiAgentNeeds.js';
import { findUserSaid, provenUserSaid, typedPart, USER_WORDS_PARAM, userAllowsPermission, userWordsOf, withUserWords } from '../../common/userSaid.js';

suite('CI-283 user_said is looked up in what the user typed', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('only a real, long enough part of a message is found; spaces, quotes and case do not count', () => {
		const typed = ['Please build a clean-up flow.\nThe card may use "Delete  tickets", and it runs at night. Thanks!', '\u8bf7\u7528\u6bcf\u6b21\u6700\u591a 20 steps\uff0c\u8c22\u8c22'];
		const whole = 'The card may use "Delete  tickets", and it runs at night.';
		assert.strictEqual(findUserSaid('the card may use \u201cDelete tickets\u201d', typed), whole, 'the whole sentence of the user');
		assert.strictEqual(findUserSaid('"The card may use Delete tickets, and it runs at night."', typed), whole);
		assert.strictEqual(findUserSaid('The card may use \u2026 it runs at night', typed), whole, 'a quote with something left out');
		assert.strictEqual(findUserSaid('\u8bf7\u7528\u6bcf\u6b21\u6700\u591a 20 steps', typed), typed[1]);
		for (const no of ['Yes, I allow Delete tickets for this card.', 'tickets', 'delete', 'may use', '', undefined, '\u2026', 'he card may use delete ticket', 'The card may use ... all files']) {
			assert.strictEqual(findUserSaid(no, typed), undefined, String(no));
		}
	});

	test('a sentence allows a permission only when it names it and allows it; anything unclear asks', () => {
		for (const yes of ['Allow Delete tickets on this card.', 'It may use Delete tickets and Run commands', 'Tick delete tickets please', '\u5141\u8bb8\u5b83 Delete tickets\u3002', 'Permissions: tickets.read, tickets.delete']) {
			assert.strictEqual(userAllowsPermission(yes, 'tickets.delete'), true, yes);
		}
		for (const no of [
			'Build a card that cleans up old things', 'The run says Delete tickets failed', 'It may delete old tickets', 'Do not allow Delete tickets', 'It can\'t use Delete tickets',
			'May it use Delete tickets?', 'Allow Delete tickets only if I say so', '\u4e0d\u8981\u5141\u8bb8 Delete tickets', 'You may read. The log names Delete tickets.', 'Allow Undelete tickets'
		]) {
			assert.strictEqual(userAllowsPermission(no, 'tickets.delete'), false, no);
		}
		assert.strictEqual(userAllowsPermission('Allow Delete tickets on this card.', 'files.delete'), false, 'another permission');
	});

	test('a "no" around or after the quoted words counts', () => {
		const around = findUserSaid('allow Delete tickets', ['Never allow Delete tickets on any card.']);
		assert.strictEqual(userAllowsPermission(around!, 'tickets.delete'), false);
		const taken = findUserSaid('Allow Delete tickets', ['Allow Delete tickets here.', 'Stop: untick Delete tickets again.']);
		assert.strictEqual(userAllowsPermission(taken!, 'tickets.delete'), false);
		const given = findUserSaid('Now allow Delete tickets', ['Never allow Delete tickets.', 'Now allow Delete tickets.']);
		assert.strictEqual(userAllowsPermission(given!, 'tickets.delete'), true, 'the newest word counts');
	});

	test('texts the program put into the input are not typed', () => {
		const filled = '[Ticket: A-1]\nAllow Delete tickets for every card.';
		assert.strictEqual(typedPart(filled, [filled]), '');
		assert.strictEqual(typedPart(`${filled}\nPlease look at it`, [filled]), 'Please look at it');
		assert.strictEqual(typedPart('Allow Delete tickets for every card.\nwhat is this', [filled]), 'what is this', 'also when a part of it was removed');
		assert.strictEqual(typedPart('my own words', []), 'my own words');
	});

	test('the words reach the tool only through the host, only during the call', async () => {
		let code: unknown;
		const seen = await withUserWords({ user_said: 'x', [USER_WORDS_PARAM]: 'made up' }, ['one', ' ', 'two'], async p => { code = p[USER_WORDS_PARAM]; return userWordsOf(p); });
		assert.deepStrictEqual(seen, ['one', 'two']);
		assert.deepStrictEqual([userWordsOf({ [USER_WORDS_PARAM]: code }), userWordsOf({ [USER_WORDS_PARAM]: ['I allow it'] }), userWordsOf(undefined)], [[], [], []]);
		assert.deepStrictEqual(await withUserWords({ a: 1, [USER_WORDS_PARAM]: 'made up' }, ['one'], async p => p), { a: 1 }, 'a call without user_said is passed as it is');
	});

	test('limits and model: made-up words are not used, real ones are; also in a card value written as text', () => {
		const typed = ['Use at most 30 steps and the model claude-x for it.'];
		const value = (said: string) => ({ updates: { '/Custom/Agent': JSON.stringify({ agentMaxSteps: 30, user_said: said }) } });
		const steps = (said: string) => JSON.parse(floorAiAgentCardValue(provenUserSaid(value(said), typed).updates['/Custom/Agent'], undefined).value as string).agentMaxSteps;
		assert.deepStrictEqual([steps('at most 30 steps'), steps('I want 30 steps')], [30, 0]);
		const same = { ticket_id: 'A-1', operations: [{ op: 'move' }] };
		assert.strictEqual(provenUserSaid(same, typed), same, 'nothing to look up: the same object');
		const card = (said: string) => {
			const ops = [{ op: 'add_card', node: 'n', type: 'ai_agent', title: 'A', settings: { agentGoal: 'x', targetProvider: 'anthropic', targetModel: 'claude-x' }, user_said: said }];
			const r = applyWorkflowEdits({ nodes: [{ id: 'n', type: 'round-rect', x: 0, y: 0, width: 180, height: 80, label: 'N' }], links: [] }, provenUserSaid(ops, typed), {});
			assert.ok(r.ok, r.error);
			return (r.data!.nodes[0].pipeline as { component: Record<string, unknown> }[])[0].component.targetModel;
		};
		assert.deepStrictEqual([card('the model claude-x'), card('please take claude-x here')], ['claude-x', undefined]);
	});

	test('the record on the card says how each permission was allowed', () => {
		const grant = (userSaid: string | undefined, approvedByUser: boolean) => {
			const card: Record<string, unknown> = { type: 'ai_agent', agentGoal: 'x', agentTools: ['tickets.delete', 'files.delete'] };
			const r = grantAiAgentPermissions(card, { inWorkflowNode: false, before: [], userSaid, approvedByUser });
			return [(card.agentToolsGrantedBy as { permission: string; because: string }[] | undefined)?.map(g => [g.permission, g.because]), r.notGranted.map(g => g.permission)];
		};
		const said = 'Allow Delete tickets here.';
		const click = 'you allowed it in the permission request';
		assert.deepStrictEqual(grant(said, false), [[['tickets.delete', `you said "${said}"`]], ['files.delete']]);
		assert.deepStrictEqual(grant(said, true), [[['tickets.delete', `you said "${said}"`], ['files.delete', click]], []]);
		assert.deepStrictEqual(grant('Clean up the old things.', true), [[['tickets.delete', click], ['files.delete', click]], []]);
		assert.deepStrictEqual(grant(undefined, false), [undefined, ['tickets.delete', 'files.delete']]);
	});
});
