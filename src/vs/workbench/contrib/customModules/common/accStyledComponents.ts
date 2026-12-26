/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ACC_INPUT_COMPONENT_TYPES } from './inputComponentDisplay.js';

/**
 * UI-79 / UI-80: the component types whose settings panel uses the shared component settings style
 * (browser/componentCardStyles.ts): in the template designer their card shows "Field label" / "Output variable" as a
 * boxed section, and a Freestyle ticket opens their settings in the shared dialog frame ("Enabled" in the header,
 * "Ignore errors" + Cancel / Save changes in the footer). One entry per line, so parallel UI-80 groups can add theirs.
 */
export const ACC_STYLED_SETTINGS_TYPES: ReadonlySet<string> = new Set([
	'prompt',
	// UI-80 group A
	'python',
	'shell',
	'git',
	'ssh',
	'http_request',
	// UI-80 group B (browser/componentCardAdopt.ts)
	'browser',
	'check',
	'table',
	'attachment',
	'media_player',
	// UI-178 Reader: same shared settings style as media_player (a display card of the same family)
	'reader',
	'tts',
	'voice_note',
	'sub_workflow',
	'run_tickets',
	'create_tickets',
	'get_ticket',
	'get_tickets',
	'get_outputs',
	// CI-140
	'ai_agent',
	// UI-80 group C (inputComponentDisplay.ts)
	...ACC_INPUT_COMPONENT_TYPES,
]);

/** Title of the shared settings dialog of a component type ("Shell component settings"). */
export function accSettingsTitle(type: string, typeLabel: string): string {
	return type === 'prompt' ? 'AI prompt component settings' : `${typeLabel} component settings`;
}

const TYPE_LABELS: Record<string, string> = {
	prompt: 'AI prompt',
	python: 'Python',
	shell: 'Shell',
	git: 'Git',
	ssh: 'SSH',
	http_request: 'HTTP request',
	// UI-80 group B
	browser: 'Browser',
	check: 'Check',
	table: 'Data table',
	attachment: 'Attachment',
	media_player: 'MP3 / MP4 player',
	// UI-178 Reader: a readable name for the shared settings dialog title ("Reader component settings")
	reader: 'Reader',
	tts: 'Audio / TTS',
	voice_note: 'Voice note',
	sub_workflow: 'Call sub-workflow',
	run_tickets: 'Run tickets',
	create_tickets: 'Create tickets',
	get_ticket: 'Get ticket',
	get_tickets: 'Get tickets',
	get_outputs: 'Get outputs',
	ai_agent: 'AI agent',
};

/** Short name of a component type in sentence case ("HTTP request"); unknown types: the type id with spaces. */
export function componentTypeLabel(type: string): string {
	return TYPE_LABELS[type] ?? type.replace(/_/g, ' ');
}
