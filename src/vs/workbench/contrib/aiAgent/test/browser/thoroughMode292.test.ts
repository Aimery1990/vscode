/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { $ } from '../../../../../base/browser/dom.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { bindThinkingSelect } from '../../browser/thinkingSelect.js';
import { AI_AGENT_DEFAULTS, pickAiAgentConfig } from '../../common/aiAgentConfig.js';
import { BUILT_IN_MODEL_LEVELS } from '../../common/builtInModelLevels.js';
import { cardEffortLabel, parseCardEffort, parseModelLevelTable, parseThinkingStrength, strengthOf } from '../../common/thinkingLevels.js';
import { thinkingMemory } from '../../common/thinkingMemory.js';

suite('CI-292 the mode Thorough of the AI Agent card', () => {
	ensureNoDisposablesAreLeakedInTestSuite();
	setup(() => { thinkingMemory.attach(undefined); thinkingMemory.setTable(parseModelLevelTable(BUILT_IN_MODEL_LEVELS)!); });

	const bind = (model: string, saved: string, thorough: boolean) => {
		let value = saved;
		const box = $('select') as HTMLSelectElement;
		const hint = $('div');
		bindThinkingSelect(box, hint, { value: () => value, target: () => ({ providerId: 'anthropic', model }), withTools: true, modes: thorough, set: v => { value = v; } });
		const pick = (v: string) => { box.value = v; box.onchange!(new Event('change')); };
		return { box, hint, pick, value: () => value, labels: () => [...box.options].map(o => o.text) };
	};

	test('stored as thorough, read in any case, thinks like Deep; the default stays Standard', () => {
		assert.deepStrictEqual(['Thorough', ' thorough', 'deep', 'x'].map(parseCardEffort), ['thorough', 'thorough', 'high', undefined]);
		assert.strictEqual(parseThinkingStrength('thorough'), undefined);
		assert.deepStrictEqual([strengthOf('thorough'), strengthOf('low'), cardEffortLabel('thorough')], ['high', 'low', 'Thorough']);
		assert.deepStrictEqual([pickAiAgentConfig({ agentEffort: 'Thorough' }).agentEffort, AI_AGENT_DEFAULTS.agentEffort], ['thorough', 'medium']);
	});

	test('the AI Agent card offers it beside the three others and keeps what was picked', () => {
		const s = bind('claude-opus-5-6', 'medium', true);
		assert.deepStrictEqual([s.labels(), s.box.value], [['Quick', 'Standard', 'Deep', 'Thorough', 'One AI (Beta)'], 'medium']);
		s.pick('thorough');
		assert.deepStrictEqual([s.value(), s.box.value], ['thorough', 'thorough']);
		assert.ok(/tasks/.test(s.hint.textContent ?? ''));
		s.pick('low');
		assert.strictEqual(s.value(), 'low');
	});

	test('a model whose levels are not known: Thorough can be picked and left again', () => {
		const s = bind('no-such-model', 'medium', true);
		assert.deepStrictEqual([s.labels(), s.box.value, s.box.disabled], [['Model default', 'Thorough', 'One AI (Beta)'], 'default', false]);
		s.pick('thorough');
		assert.deepStrictEqual([s.value(), s.box.value], ['thorough', 'thorough']);
		s.pick('default');
		assert.deepStrictEqual([s.value(), s.box.value], ['medium', 'default']);
	});

	test('AI-66: One AI (Beta) is stored as one, thinks like Standard and can be left again', () => {
		assert.deepStrictEqual(['one', 'One AI (Beta)', 'ONE'].map(parseCardEffort), ['one', 'one', 'one']);
		assert.deepStrictEqual([strengthOf('one'), cardEffortLabel('one'), parseThinkingStrength('one'), pickAiAgentConfig({ agentEffort: 'one' }).agentEffort], ['medium', 'One AI (Beta)', undefined, 'one']);
		const s = bind('no-such-model', 'medium', true);
		s.pick('one');
		assert.deepStrictEqual([s.value(), s.box.value, /One AI does the whole job/.test(s.hint.textContent ?? '')], ['one', 'one', true]);
		s.pick('default');
		assert.deepStrictEqual([s.value(), s.box.value], ['medium', 'default']);
	});

	test('an AI Prompt card does not have it', () => {
		assert.deepStrictEqual(bind('claude-opus-5-6', 'medium', false).labels(), ['Quick', 'Standard', 'Deep']);
		assert.strictEqual(bind('no-such-model', 'medium', false).box.disabled, true);
	});
});
