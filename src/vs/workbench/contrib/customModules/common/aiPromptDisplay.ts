/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * UI-79: texts of the AI Prompt card and its settings panel (ticket page, template designer, settings dialog).
 */

/** Empty state of the card's "Execution output" box. Starts with "No execution output yet." (callers test that prefix). */
export const PROMPT_OUTPUT_PLACEHOLDER = 'No execution output yet. Run with model to execute your instructions.';

/** Empty state of the settings panel's "Test preview" output. */
export const PROMPT_TEST_OUTPUT_PLACEHOLDER = 'No test response yet. Click "Test" to preview the response from the configured AI model.';

/** Title of the AI Prompt settings panel / dialog. */
export const PROMPT_SETTINGS_TITLE = 'AI prompt component settings';

const PROVIDER_SHORT_LABELS: Record<string, string> = {
	openai: 'OpenAI',
	gemini: 'Gemini',
	anthropic: 'Anthropic',
	aliyun: 'Aliyun',
	ollama: 'Ollama',
	'custom-openai': 'Custom endpoint'
};

/** Short provider name for the card's target line (e.g. aliyun -> "Aliyun"). */
export function promptProviderShortLabel(providerId: string | undefined): string {
	const id = (providerId || '').trim();
	if (!id) {
		return 'Default';
	}
	return PROVIDER_SHORT_LABELS[id.toLowerCase()] ?? id;
}

/** The card's target line: "Aliyun / qwen3.7-flash", or "Agent / <name>" in agent mode. */
export function formatPromptTargetLine(mode: string | undefined, providerId: string | undefined, model: string | undefined, agentName?: string): string {
	if (mode === 'agent') {
		return `Agent / ${agentName || 'Unassigned'}`;
	}
	return `${promptProviderShortLabel(providerId)} / ${(model || '').trim() || 'default model'}`;
}

/** "1 prompt", "3 prompts". */
export function formatPromptCount(count: number): string {
	return `${count} prompt${count === 1 ? '' : 's'}`;
}
