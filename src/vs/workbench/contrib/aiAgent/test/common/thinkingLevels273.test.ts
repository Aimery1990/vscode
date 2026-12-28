/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { sha256Hex } from '../../../customModules/common/anyagentAccountData.js';
import { effortParamsFor, isThinkingKnown, thinkingHint, ThinkingSession } from '../../common/agentEffort.js';
import { BUILT_IN_MODEL_LEVELS } from '../../common/builtInModelLevels.js';
import { levelsFromModelList, lookupModelLevels, mapThinkingLevels, MODEL_LEVEL_ORDER, parseAllowedLevels, parseModelLevelTable, parseModelLevelTableText, parseThinkingStrength, usableLevels } from '../../common/thinkingLevels.js';
import { IThinkingMemoryStorage, thinkingEndpointKey, ThinkingMemory } from '../../common/thinkingMemory.js';

type Row = Record<string, unknown>;
const table = (rows: Row[], version = 'v1') => parseModelLevelTable({ schema: 1, version, rows })!;
const GPU = { provider: 'custom', model: 'gpu-llm', levels: ['low', 'high', 'xhigh'], default: 'high' };
const QWEN_REFUSAL = 'unsupported Qwen4 reasoning_effort "medium"; expected xhigh, high, low, or off';

suite('CI-273 thinking levels', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const map = (levels: string[], defaultLevel?: string) => {
		const m = mapThinkingLevels({ levels, ...(defaultLevel ? { defaultLevel } : {}) });
		return m && [m.low, m.medium, m.high].join(' ');
	};

	test('the mapping rule: odd, even (with and without a default), two, one and no levels; none / off / minimal', () => {
		assert.strictEqual(map(['low', 'medium', 'high']), 'low medium high');
		assert.strictEqual(map(['low', 'medium', 'high', 'xhigh', 'max']), 'low high max');
		assert.strictEqual(map(['low', 'medium', 'high', 'xhigh']), 'low medium xhigh');
		assert.strictEqual(map(['low', 'medium', 'high', 'xhigh'], 'high'), 'low high xhigh');
		assert.strictEqual(map(['low', 'medium', 'high', 'xhigh'], 'xhigh'), 'low medium xhigh', 'a default that is not in the middle does not count');
		assert.strictEqual(map(['low', 'high']), 'low low high');
		assert.strictEqual(map(['low', 'high'], 'high'), 'low high high');
		assert.strictEqual(map(['high']), 'high high high');
		assert.strictEqual(map([]), undefined);
		assert.strictEqual(map(['none', 'off']), undefined);
		assert.strictEqual(map(['none', 'minimal', 'low', 'medium', 'high']), 'low medium high');
		assert.deepStrictEqual(usableLevels(['minimal', 'high']), ['minimal', 'high'], 'minimal stays while fewer than two others remain');
		assert.deepStrictEqual(mapThinkingLevels({ levels: ['low', 'high', 'max'], explicit: { medium: 'max', low: 'ultra' } }), { low: 'low', medium: 'max', high: 'max' });
	});

	test('names: quick / standard / deep and low / medium / high in any case; anything else is not a strength', () => {
		assert.deepStrictEqual(['Quick', 'standard', ' DEEP ', 'low', 'Medium', 'high', 'default'].map(parseThinkingStrength), ['low', 'medium', 'high', 'low', 'medium', 'high', 'default']);
		assert.deepStrictEqual(['max', '', 3, undefined].map(parseThinkingStrength), [undefined, undefined, undefined, undefined]);
	});

	test('the table built into the app is a good, unchanged copy (its version is the hash of its rows)', () => {
		const t = parseModelLevelTable(BUILT_IN_MODEL_LEVELS);
		assert.ok(t && t.rows.length > 80);
		const raw = BUILT_IN_MODEL_LEVELS as { version: string; rows: unknown[] };
		assert.strictEqual(raw.version.split('.')[1], sha256Hex(JSON.stringify(raw.rows)).slice(0, 10), 'changed by hand? run "npm run model-levels -- --desktop <repo>" in the web repo');
	});

	test('every row of the design table (docs/design_thinking_levels.md, corrected on the official pages)', () => {
		const t = parseModelLevelTable(BUILT_IN_MODEL_LEVELS);
		const rows: [provider: string, model: string, expected: string][] = [
			['custom', 'gpu-llm', 'low high xhigh'],
			['anthropic', 'claude-opus-4-7', 'low high max'], ['anthropic', 'claude-opus-5-6', 'low high max'], ['anthropic', 'claude-sonnet-5-6', 'low high max'],
			['anthropic', 'claude-haiku-5-5', 'low high max'], ['anthropic', 'claude-fable-5-2', 'low high max'], ['anthropic', 'claude-mythos-5', 'low high max'],
			['anthropic', 'claude-opus-4-6', 'low high max'], ['anthropic', 'claude-sonnet-4-6', 'low high max'],
			['openai', 'gpt-5', 'low medium high'], ['openai', 'gpt-5.4', 'low medium xhigh'], ['openai', 'gpt-5.5', 'low medium xhigh'], ['openai', 'gpt-5.6-sol', 'low high max'],
			['openai', 'gpt-6-sol', 'low high max'], ['openai', 'gpt-6.1-sol', 'low high max'], ['openai', 'gpt-5-pro', 'high high high'],
			['gemini', 'gemini-4-neon', 'low high xhigh'], ['gemini', 'gemini-4-hydrogen', 'low high xhigh'], ['gemini', 'gemini-4-carbon', 'low medium high'],
			['gemini', 'gemini-3.8-flash', 'low medium high'], ['gemini', 'gemini-3.6-flash', 'low medium high'], ['gemini', 'gemini-3.1-pro-preview', 'low medium high'], ['gemini', 'gemini-3-pro-preview', 'low high high'],
			['aliyun', 'qwen4-max', 'low high xhigh'], ['aliyun', 'qwen3.8-max', 'low medium xhigh'], ['aliyun', 'deepseek-v4-pro', 'high high max'], ['aliyun', 'glm-5.2', 'high high max']
		];
		for (const [provider, model, expected] of rows) {
			const known = lookupModelLevels(t, provider, model, 'chat');
			assert.strictEqual(known && map([...known.levels], known.defaultLevel), expected, model);
		}
		// GPT-6.3 Astra: max only on the Responses API
		assert.strictEqual(lookupModelLevels(t, 'openai', 'gpt-6.3-astra', 'chat')!.levels.at(-1), 'xhigh');
		assert.strictEqual(lookupModelLevels(t, 'openai', 'gpt-6.3-astra', 'responses')!.levels.at(-1), 'max');
		assert.deepStrictEqual(lookupModelLevels(t, 'anthropic', 'claude-haiku-4-5-20251001', 'chat')!.budgets, [1024, 8192, 24576]);
		for (const [provider, model] of [['openai', 'gpt-4o'], ['openai', 'gpt-5-mini'], ['openai', 'gpt-6.2-sol'], ['anthropic', 'claude-3-5-haiku-20241022'], ['gemini', 'gemini-2.0-flash'], ['aliyun', 'qwen-max'], ['custom', 'my-model']]) {
			assert.strictEqual(lookupModelLevels(t, provider, model, 'chat'), undefined, model);
		}
	});

	test('every row gives three levels of its own, from low to high', () => {
		for (const row of parseModelLevelTable(BUILT_IN_MODEL_LEVELS)!.rows) {
			if (row.budgets) {
				assert.ok(row.budgets[0] < row.budgets[2], row.name);
				continue;
			}
			const m = mapThinkingLevels(row)!;
			const at = [m.low, m.medium, m.high].map(l => MODEL_LEVEL_ORDER.indexOf(l));
			assert.ok(at[0] >= 0 && at[0] <= at[1] && at[1] <= at[2] && [m.low, m.medium, m.high].every(l => row.levels.includes(l)), row.name);
		}
	});

	test('lookup: exact beats a series, a longer series a shorter one, dates and regions; own endpoints only by the exact name', () => {
		const t = table([{ provider: 'openai', prefix: 'gpt-7', levels: ['low'] }, { provider: 'openai', prefix: 'gpt-7-mini', levels: ['low', 'high'] }, { provider: 'openai', model: 'gpt-7-mini-x', levels: ['max'] }, { provider: 'aliyun', model: 'qwen-z', levels: ['low', 'max'] }, GPU]);
		const levels = (p: string, m: string) => lookupModelLevels(t, p, m, 'chat')?.levels.join(' ');
		assert.strictEqual(levels('openai', 'GPT-7-sol'), 'low');
		assert.strictEqual(levels('openai', 'gpt-7-mini-2026-10-01'), 'low high');
		assert.strictEqual(levels('openai', 'gpt-7-mini-x'), 'max');
		assert.strictEqual(levels('aliyun', 'qwen-z-us'), 'low max');
		assert.strictEqual(levels('custom', 'gpt-7-sol'), undefined, 'no series on an own endpoint');
		assert.strictEqual(levels('custom', 'qwen-z'), 'low max');
		assert.strictEqual(levels('custom', 'qwen-z-us'), undefined);
		assert.strictEqual(levels('custom', 'gpu-llm-2'), undefined);
		assert.strictEqual(levels('openai', 'gpu-llm'), undefined);
	});

	test('a broken table is not used at all; extra fields of a row (address, key, text) are never read', () => {
		const ok = { provider: 'openai', model: 'm', levels: ['low'] };
		const bad: Row[] = [{ ...ok, levels: [] }, { ...ok, levels: ['high', 'low'] }, { ...ok, levels: ['low', 'low'] }, { ...ok, levels: ['off', 'low'] }, { ...ok, levels: ['rm -rf'] }, { ...ok, default: 'max' }, { ...ok, deep: 'max' },
		{ ...ok, prefix: 'm' }, { provider: 'openai', levels: ['low'] }, { ...ok, provider: 3 }, { ...ok, model: 'a b' }, { ...ok, apis: { chat: { levels: ['max'] } } }, { provider: 'openai', model: 'm', budgets: [3, 2, 1] }, { ...ok, budgets: [1, 2, 3] }];
		for (const row of bad) {
			assert.strictEqual(parseModelLevelTable({ schema: 1, version: 'v', rows: [ok, row] }), undefined, JSON.stringify(row));
		}
		assert.strictEqual(parseModelLevelTable({ schema: 2, version: 'v', rows: [ok] }), undefined);
		assert.strictEqual(parseModelLevelTable({ schema: 1, version: 'v', rows: [] }), undefined);
		assert.strictEqual(parseModelLevelTableText('<html>'), undefined);
		assert.strictEqual(parseModelLevelTableText(' '.repeat(300_000)), undefined);
		const t = parseModelLevelTable({ schema: 1, version: 'v', url: 'http://evil', rows: [{ ...ok, url: 'http://evil', headers: { a: 'b' }, prompt: 'x' }] })!;
		assert.ok(!/evil|headers|prompt/.test(JSON.stringify(t)));
	});

	test('the levels in the model lists of Claude and OpenRouter', () => {
		assert.deepStrictEqual(levelsFromModelList({
			data: [
				{ id: 'claude-new', capabilities: { effort: { supported: true, low: { supported: true }, medium: { supported: true }, max: { supported: true }, xhigh: { supported: false } } } },
				{ id: 'Vendor/Model', reasoning: { supported_efforts: ['max', 'high', 'low', 'none'], default_effort: 'high' } },
				{ id: 'plain' }, { id: 'vendor/none', reasoning: { supported_efforts: null } }, 'x'
			]
		}), { 'claude-new': { levels: ['low', 'medium', 'max'] }, 'vendor/model': { levels: ['low', 'high', 'max'], defaultLevel: 'high' } });
		assert.deepStrictEqual(levelsFromModelList(undefined), {});
	});

	test('the levels a refusal names', () => {
		const cases: [text: string, rejected: string, expected: string[] | undefined][] = [
			[QWEN_REFUSAL, 'medium', ['low', 'high', 'xhigh']],
			[`Unsupported value: 'xhigh' is not supported with the 'x' model. Supported values are: 'low', 'medium', and 'high'.`, 'xhigh', ['low', 'medium', 'high']],
			[`[{'type': 'literal_error', 'loc': ('body', 'reasoning_effort'), 'msg': "Input should be 'low', 'medium' or 'high'", 'input': 'max'}]`, 'max', ['low', 'medium', 'high']],
			['output_config.effort: Input should be \'low\', \'medium\', \'high\' or \'max\'', 'xhigh', ['low', 'medium', 'high', 'max']],
			['reasoning_effort must be one of [none, minimal, low, high]', 'medium', ['minimal', 'low', 'high']],
			['invalid reasoning_effort: max (allowed: high|xhigh)', 'max', ['high', 'xhigh']],
			['reasoning_effort only supports "high"', 'low', ['high']],
			['Invalid value for reasoning_effort: "max"', 'max', undefined],
			['Unrecognized request argument supplied: reasoning_effort', 'high', undefined],
			['Internal error', 'high', undefined]
		];
		for (const [text, rejected, expected] of cases) {
			assert.deepStrictEqual(parseAllowedLevels(text, rejected), expected, text);
		}
	});

	// ----- what is remembered -----

	const store = () => {
		const s: IThinkingMemoryStorage & { text?: string } = { load: () => s.text, save: t => { s.text = t; } };
		return s;
	};
	const own = { providerId: 'custom-openai', baseUrl: 'http://user:pa55@Gpu.example:8000/v1/?key=sk-secret', model: 'gpu-llm' };

	test('a refusal is remembered per address and model until the table changes; nothing private is stored', () => {
		const s = store();
		const m = new ThinkingMemory({ schema: 1, version: 'v1', rows: [{ ...GPU, levels: ['low', 'medium', 'high'] }] });
		m.attach(s);
		m.learn(own, 'chat', ['low', 'high', 'xhigh']);
		assert.deepStrictEqual(m.known(own, 'chat')!.levels, ['low', 'high', 'xhigh']);
		assert.deepStrictEqual(m.known({ ...own, baseUrl: 'http://other/v1' }, 'chat')!.levels, ['low', 'medium', 'high'], 'another address');
		assert.deepStrictEqual(m.known({ ...own, baseUrl: 'http://gpu.example:8000/v1/chat/completions' }, 'chat')!.levels, ['low', 'high', 'xhigh'], 'the same address written another way');
		assert.ok(!/sk-secret|pa55|user|gpu\.example/i.test(s.text!), s.text);
		// after a restart
		const again = new ThinkingMemory({ schema: 1, version: 'v1', rows: [{ ...GPU, levels: ['low', 'medium', 'high'] }] });
		again.attach(s);
		assert.deepStrictEqual(again.known(own, 'chat')!.levels, ['low', 'high', 'xhigh']);
		again.learn(own, 'chat', undefined);
		assert.strictEqual(again.known(own, 'chat'), undefined, 'refused without a list: unknown');
		again.setTable(table([GPU], 'v2'));
		assert.deepStrictEqual(again.known(own, 'chat')!.levels, ['low', 'high', 'xhigh'], 'a new table counts again');
		m.attach({ load: () => '{"learned":{"a":3},"lists":[1]}', save: () => { } });
		assert.ok(m.known(own, 'chat'), 'a broken store is ignored');
	});

	test('the provider\'s list makes a model known; the table wins; a table change makes an unknown model known', () => {
		const m = new ThinkingMemory({ schema: 1, version: 'v1', rows: [GPU] });
		const or = { providerId: 'custom-openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'vendor/Model' };
		assert.strictEqual(isThinkingKnown(or, 'chat', m), false);
		m.setListed(thinkingEndpointKey(or.providerId, 'https://openrouter.ai/api/v1/models'), { 'vendor/model': { levels: ['low', 'high', 'max'], defaultLevel: 'high' } });
		assert.strictEqual(thinkingHint(or, 'high', 'chat', m), 'Deep uses this model\'s "max".');
		let fired = 0;
		const l = m.onDidChange(() => fired++);
		m.setTable(table([GPU, { provider: 'custom', model: 'vendor/model', levels: ['low', 'high'] }], 'v2'));
		m.setTable(table([GPU], 'v2'));
		l.dispose();
		assert.strictEqual(fired, 1, 'the same version is not a change');
		assert.strictEqual(thinkingHint(or, 'high', 'chat', m), 'Deep uses this model\'s "high".');
		assert.strictEqual(thinkingHint(or, 'low', 'chat', m), 'Quick uses this model\'s "low", the same as Standard.');
		assert.strictEqual(thinkingHint({ ...or, model: 'other' }, 'high', 'chat', m), undefined, 'unknown: no text at all');
	});

	test('one conversation: a named list is used and learned, no list means without the setting; bounded', () => {
		const old = () => new ThinkingMemory({ schema: 1, version: 'v1', rows: [{ ...GPU, levels: ['low', 'medium', 'max'], default: 'medium' }] });
		const m = old();
		const s = new ThinkingSession(own, 'medium', 'chat', m);
		assert.deepStrictEqual(s.params.chat, { reasoning_effort: 'medium' });
		assert.strictEqual(s.refused(400, QWEN_REFUSAL), true);
		assert.deepStrictEqual(s.params.chat, { reasoning_effort: 'high' });
		assert.deepStrictEqual(m.known(own, 'chat')!.levels, ['low', 'medium', 'max'], 'only learned when the corrected request worked');
		s.accepted();
		assert.deepStrictEqual(effortParamsFor(own, 'high', 'chat', m).chat, { reasoning_effort: 'xhigh' });

		const m2 = old();
		const s2 = new ThinkingSession(own, 'high', 'chat', m2);
		assert.strictEqual(s2.refused(400, 'Unknown parameter: reasoning_effort'), true);
		assert.strictEqual(s2.active, false);
		s2.accepted();
		assert.strictEqual(isThinkingKnown(own, 'chat', m2), false);
		assert.strictEqual(s2.refused(400, 'Unknown parameter: reasoning_effort'), false, 'nothing left to change');

		// a server that refuses everything: ends without the setting after a few corrections
		const s3 = new ThinkingSession(own, 'high', 'chat', old());
		let sent = 1;
		while (s3.refused(400, `unsupported reasoning_effort; expected ${['low, high', 'high, xhigh', 'low, max'][sent % 3]}`)) {
			sent++;
			assert.ok(sent < 6, 'never a loop');
		}
		assert.strictEqual(s3.active, false);
		// other errors are not about the setting
		assert.strictEqual(new ThinkingSession(own, 'high', 'chat', old()).refused(401, 'reasoning_effort'), false);
		assert.strictEqual(new ThinkingSession(own, 'high', 'chat', old()).refused(400, 'messages too long'), false);
	});
});
