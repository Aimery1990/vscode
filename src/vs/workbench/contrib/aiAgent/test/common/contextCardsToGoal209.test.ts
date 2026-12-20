/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { AI_AGENT_CONFIG_KEYS, buildAiAgentTicketValue, effectiveAiAgentConfig, goalWithCardReferences, insertCardReference, migrateAiAgentContextCards, pickAiAgentConfig, shownAiAgentConfig, takeOldContextCards, ticketContextCardsMarker } from '../../common/aiAgentConfig.js';
import { aiAgentSettingsFromAi } from '../../common/aiAgentCardSettings.js';
import { AI_AGENT_VALUE_LIMIT, aiAgentValueForGoal, unresolvedCardTitles } from '../../common/aiAgentGoalValues.js';
import { getComponentSpec } from '../../../customModules/common/componentRegistry.js';
import { checkRunnableCardValue } from '../../../customModules/common/ticketCardValues.js';

/*
 * CI-209 (ANYAG-0894): "Cards the agent can read" (agentContextCards) was removed; {card title} in the goal is the one way
 * to give the agent a card's value. Old lists become visible references in the goal, with the same values for the run.
 */
suite('AI Agent card: card values only through {card title} (CI-209)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the old list is no longer a setting key, but is still read from old cards', () => {
		assert.ok(!(AI_AGENT_CONFIG_KEYS as readonly string[]).includes('agentContextCards'));
		assert.deepStrictEqual(pickAiAgentConfig({ agentGoal: 'G', agentContextCards: ['Build log', ' '] }).agentContextCards, ['Build log']);
		// a ticket value built from settings never writes it
		assert.ok(!Object.keys(buildAiAgentTicketValue({ agentGoal: 'G', agentContextCards: ['X'] }, undefined)).includes('agentContextCards'));
	});

	test('goalWithCardReferences: a blank line, one {title} per line, titles already referenced are skipped', () => {
		assert.strictEqual(goalWithCardReferences('Summarize the log.', ['Build log', 'AI Agent 开发阅读器组件']), 'Summarize the log.\n\n{Build log}\n{AI Agent 开发阅读器组件}');
		assert.strictEqual(goalWithCardReferences('Read {build  LOG} first.\n', ['Build log', 'Notes']), 'Read {build  LOG} first.\n\n{Notes}');
		assert.strictEqual(goalWithCardReferences('Done {Notes}', ['notes']), 'Done {Notes}');
		assert.strictEqual(goalWithCardReferences('', ['A', 'A']), '{A}');
	});

	test('migration: a template list goes into the template goal', () => {
		const m = migrateAiAgentContextCards({ agentGoal: 'Fix it.', agentContextCards: ['Error'] }, {});
		assert.strictEqual(m.template.agentGoal, 'Fix it.\n\n{Error}');
		assert.ok(!(Object.keys(m.template).includes('agentContextCards')));
		assert.deepStrictEqual(m.ticket, {});
	});

	test('migration: a ticket with its own goal gets the list that applied (its own, else the template\'s)', () => {
		const own = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentGoal: 'Mine', agentContextCards: ['B'] });
		assert.strictEqual(own.ticket.agentGoal, 'Mine\n\n{B}');
		assert.strictEqual(own.template.agentGoal, 'T\n\n{A}');
		const inherited = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentGoal: 'Mine' });
		assert.strictEqual(inherited.ticket.agentGoal, 'Mine\n\n{A}');
		// an explicit empty list on the ticket meant "none of the template's"
		const none = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentGoal: 'Mine', agentContextCards: [] });
		assert.strictEqual(none.ticket.agentGoal, 'Mine');
	});

	test('migration: a ticket without its own goal but its own list gets the template goal with its list', () => {
		const m = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentContextCards: ['B'] });
		assert.strictEqual(m.ticket.agentGoal, 'T\n\n{B}');
		const same = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentContextCards: ['A'] });
		assert.strictEqual(same.ticket.agentGoal, undefined, 'the same list: the template goal is used');
		const off = migrateAiAgentContextCards({ agentGoal: 'T', agentContextCards: ['A'] }, { agentContextCards: [] });
		assert.strictEqual(off.ticket.agentGoal, 'T');
	});

	test('the run and the panel see the same goal for an old config, with no list left', () => {
		const tpl = pickAiAgentConfig({ agentGoal: 'Review.', agentContextCards: ['Build log'] });
		const tkt = pickAiAgentConfig({ agentInstructions: 'Be short.' });
		const run = effectiveAiAgentConfig(tpl, tkt);
		assert.strictEqual(run.agentGoal, 'Review.\n\n{Build log}');
		assert.ok(!(Object.keys(run).includes('agentContextCards')));
		const shown = shownAiAgentConfig(tpl, tkt);
		assert.strictEqual(shown.agentGoal, run.agentGoal);
		assert.ok(!(Object.keys(shown).includes('agentContextCards')));
	});

	test('a saved ticket goal is not given the template\'s references twice (marker)', () => {
		const tpl = { agentGoal: 'T', agentContextCards: ['A'] };
		assert.deepStrictEqual(ticketContextCardsMarker(tpl, 'T\n\n{A}'), []);
		assert.strictEqual(ticketContextCardsMarker(tpl, ''), undefined);
		assert.strictEqual(ticketContextCardsMarker({ agentGoal: 'T' }, 'Mine'), undefined);
		// with the marker the user may remove a reference and it stays removed
		assert.strictEqual(effectiveAiAgentConfig(tpl, { agentGoal: 'Mine only', agentContextCards: [] }).agentGoal, 'Mine only');
	});

	test('insertCardReference: at the cursor, replacing a selection, or on a new line', () => {
		assert.deepStrictEqual(insertCardReference('Read  now', 'Log', { start: 5, end: 5 }), { value: 'Read {Log} now', caret: 10 });
		assert.deepStrictEqual(insertCardReference('Read X now', 'Log', { start: 5, end: 6 }), { value: 'Read {Log} now', caret: 10 });
		assert.deepStrictEqual(insertCardReference('Read this.\n', 'AI Agent 开发阅读器组件', undefined), { value: 'Read this.\n{AI Agent 开发阅读器组件}', caret: 'Read this.\n{AI Agent 开发阅读器组件}'.length });
		assert.deepStrictEqual(insertCardReference('', 'A', undefined), { value: '{A}', caret: 3 });
		assert.deepStrictEqual(insertCardReference('Summarize the build.', 'Build log', { start: 10, end: 10 }), { value: 'Summarize {Build log} the build.', caret: 21 });
		assert.deepStrictEqual(insertCardReference('See.', 'Log', { start: 3, end: 3 }), { value: 'See {Log}.', caret: 9 });
	});

	test('takeOldContextCards: from the card or its config, in every spelling; removed from them', () => {
		const card: Record<string, unknown> = { label: 'Agent', context_cards: 'A, B', config: { agentContextCards: ['C'] } };
		assert.deepStrictEqual(takeOldContextCards(card), ['A', 'B', 'C']);
		assert.ok(!(Object.keys(card).includes('context_cards')));
		assert.deepStrictEqual(card.config, {});
		assert.strictEqual(takeOldContextCards({ label: 'x' }), undefined);
	});

	test('an AI that still sends context_cards: accepted (mapped for the conversion), not offered', () => {
		const r = aiAgentSettingsFromAi({ goal: 'G', context_cards: ['Log'] });
		assert.ok(Object.keys(r).includes('settings'));
		assert.deepStrictEqual((r as { settings: Record<string, unknown> }).settings.agentContextCards, ['Log']);
		const spec = getComponentSpec('ai_agent');
		assert.ok(spec && !spec.props.some(p => p.name === 'agentContextCards'));
		assert.ok(!JSON.stringify(spec).includes('Cards the agent can read'));
		// a ticket value read back with the old key can still be written
		assert.doesNotThrow(() => checkRunnableCardValue('ai_agent', { agentGoal: 'G', agentContextCards: [] }, 'Agent'));
	});

	test('a value filled into the goal: secrets masked, long values cut with a note', () => {
		const key = 'sk-proj-abcdefghijklmnopqrstuvwxyz123456';
		const masked = aiAgentValueForGoal(`log line\napi_key=${key}\nBearer abcdefghijklmnop`);
		assert.ok(!masked.includes(key), masked);
		assert.ok(!masked.includes('abcdefghijklmnop'), masked);
		assert.ok(masked.includes('log line'));
		// a card value stored as JSON: secret keys masked
		const json = aiAgentValueForGoal(JSON.stringify({ output: 'ok', password: 'hunter2hunter2' }));
		assert.ok(!json.includes('hunter2hunter2'), json);
		const long = aiAgentValueForGoal('x'.repeat(AI_AGENT_VALUE_LIMIT + 500) + 'END');
		assert.ok(long.startsWith('x'.repeat(AI_AGENT_VALUE_LIMIT)));
		assert.ok(!long.includes('END'));
		assert.ok(/… \[cut: 503 more characters not shown\]$/.test(long), long.slice(-80));
		assert.strictEqual(aiAgentValueForGoal('short'), 'short');
	});

	test('a {card title} with spaces or Chinese that has no value stops the run (named), other braces do not', () => {
		const titles = ['Build log', 'AI Agent 开发阅读器组件', 'Agent'];
		assert.deepStrictEqual(unresolvedCardTitles(['Use {AI Agent 开发阅读器组件} and {build   log}.', 'Rules {a, b}'], ['Use {AI Agent 开发阅读器组件} and {build   log}.', 'Rules {a, b}'], titles), ['AI Agent 开发阅读器组件', 'Build log']);
		assert.deepStrictEqual(unresolvedCardTitles(['Use {AI Agent 开发阅读器组件}.'], ['Use the value.'], titles), []);
	});
});
