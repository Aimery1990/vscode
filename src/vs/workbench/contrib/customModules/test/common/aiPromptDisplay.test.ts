/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { formatPromptCount, formatPromptTargetLine, PROMPT_OUTPUT_PLACEHOLDER, promptProviderShortLabel } from '../../common/aiPromptDisplay.js';
import { AI_PROMPT_ICON, getComponentSpec } from '../../common/componentRegistry.js';

suite('aiPromptDisplay (UI-79)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('target line: "Provider / model", agent mode, unknown provider, no model', () => {
		assert.strictEqual(formatPromptTargetLine('model', 'aliyun', 'qwen3.7-flash'), 'Aliyun / qwen3.7-flash');
		assert.strictEqual(formatPromptTargetLine(undefined, 'custom-openai', 'm1'), 'Custom endpoint / m1');
		assert.strictEqual(formatPromptTargetLine('agent', 'openai', 'gpt-4o', 'Reviewer'), 'Agent / Reviewer');
		assert.strictEqual(formatPromptTargetLine('agent', 'openai', 'gpt-4o'), 'Agent / Unassigned');
		assert.strictEqual(promptProviderShortLabel('my-provider'), 'my-provider');
		assert.strictEqual(formatPromptTargetLine('model', '', ''), 'Default / default model');
	});

	test('prompt count', () => {
		assert.strictEqual(formatPromptCount(1), '1 prompt');
		assert.strictEqual(formatPromptCount(0), '0 prompts');
		assert.strictEqual(formatPromptCount(3), '3 prompts');
	});

	test('the empty output text keeps the prefix the page tests for', () => {
		assert.ok(PROMPT_OUTPUT_PLACEHOLDER.startsWith('No execution output yet.'));
	});

	test('the AI Prompt component uses the AI Prompt icon', () => {
		assert.strictEqual(getComponentSpec('prompt')?.icon, AI_PROMPT_ICON);
		assert.strictEqual(AI_PROMPT_ICON.id, 'anyagent-ai-prompt');
	});
});
