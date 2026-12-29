/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { contextSizeOf } from '../../common/contextLimits.js';

/* AI-98: one context size for every model. */
suite('AI-98 context size', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('150k tokens for every model; less only when the server reports less; a name that says small keeps the usual limits', () => {
		const of = (model: string, reported?: number, providerId = 'custom-openai') => { const { tokens, says } = contextSizeOf({ providerId, model }, reported); return [tokens, says]; };
		const DEFAULT = [250_000, 'Context size: 150,000 tokens (Default).'];
		assert.deepStrictEqual([of('qwen4-max'), of('claude-haiku-5-5', undefined, 'anthropic'), of('gpu-llm'), of('gpu-llm', 1_048_576), of('gpu-llm', 250_000)], [DEFAULT, DEFAULT, DEFAULT, DEFAULT, DEFAULT]);
		assert.deepStrictEqual(of('gpu-llm', 32_768), [32_768, 'Context size: inside the 32,768 tokens that the model can read, as its server says.']);
		assert.deepStrictEqual(of('moonshot-v1-8k'), [undefined, 'Context size: small, as the name of the model says.']);
		assert.deepStrictEqual([of('mine-32k', 1_000_000), of('mine-32k', 32_768)[0]], [DEFAULT, 32_768], 'what the server reports counts more than the name');
	});
});
