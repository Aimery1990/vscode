/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { workflowCodeBuildGuidance } from '../../workflowsManager/common/workflowCode.js';
import { isCodingTool } from '../../aiAgent/common/codingTools.js';
import { agentToolEntry, toolAllowedBy } from '../../aiAgent/common/agentToolRegistry.js';

/*
 * CI-219 (ANYAG-0933): how Agent Central builds workflows:
 * - canvas: with anyagent_edit_workflow operations; anyagent_workflow_code is not offered;
 * - code: it reads the flow as code and writes the whole flow with ONE anyagent_workflow_code call.
 * CI-218 (2026-12-21, the user's decision): this is AnyAgent's implementation choice, not a user option. There is no
 * setting: Agent Central always uses BUILD_WORKFLOWS_BY (the method judged best, today canvas). The code path stays in
 * the code base (tool, compiler, read-back) so both can be improved; automated tests and the CI-173 benchmark switch it
 * with the dev-only environment variable ANYAGENT_AUTOTEST_BUILD_WORKFLOWS_BY (dev builds only, never shown to users).
 */

export type BuildWorkflowsBy = 'canvas' | 'code';
/** The method Agent Central uses (change here to switch it for everyone). */
export const BUILD_WORKFLOWS_BY: BuildWorkflowsBy = 'canvas';
/** Dev builds only (tests, benchmark): "code" or "canvas" overrides BUILD_WORKFLOWS_BY. */
export const ANYAGENT_AUTOTEST_BUILD_MODE_ENV = 'ANYAGENT_AUTOTEST_BUILD_WORKFLOWS_BY';

/** The method of this run: BUILD_WORKFLOWS_BY, or (dev builds only) the test environment variable. */
export function effectiveBuildMode(isBuilt: boolean, envValue: string | undefined): BuildWorkflowsBy {
	return !isBuilt && (envValue === 'code' || envValue === 'canvas') ? envValue : BUILD_WORKFLOWS_BY;
}
export const WORKFLOW_CODE_TOOL_ID = 'anyagent_workflow_code';

export function buildWorkflowsBy(value: unknown): BuildWorkflowsBy {
	return value === 'code' ? 'code' : 'canvas';
}

/** The workflow-building rules of the system prompt: the canvas rules as they are, or the Code mode rules. */
export function centralBuildGuidance(mode: BuildWorkflowsBy, canvasGuidance: string): string {
	return mode === 'code' ? workflowCodeBuildGuidance(canvasGuidance) : canvasGuidance;
}

/**
 * The canvas tools Code mode does not offer: the code is read and written whole by anyagent_workflow_code (benchmark
 * round 1: with them offered, the model built by canvas edits again and never wrote code).
 */
export const CODE_MODE_HIDDEN_TOOLS: readonly string[] = ['anyagent_edit_workflow', 'anyagent_get_workflow', 'anyagent_get_workflow_context'];

/** The tools of Agent Central for the mode: Canvas edits without anyagent_workflow_code; Code without the canvas tools. */
export function toolsForBuildMode<T extends { readonly id: string }>(tools: readonly T[], mode: BuildWorkflowsBy): T[] {
	return mode === 'code' ? tools.filter(t => !CODE_MODE_HIDDEN_TOOLS.includes(t.id)) : tools.filter(t => t.id !== WORKFLOW_CODE_TOOL_ID);
}

/**
 * CI-189 / CI-202: the tools an Agent Central answer gets: the ones its settings (`permissions`) allow, every file and
 * command tool (a call the settings do not allow asks the user), and the tools of the build mode. CI-223: the same for
 * a chat from AnyAgent Web (before CI-223 it got only read tools).
 */
export function agentCentralChatTools<T extends { readonly id: string }>(tools: readonly T[], permissions: readonly string[], mode: BuildWorkflowsBy): T[] {
	const allowed = tools.filter(t => {
		const entry = agentToolEntry(t.id);
		return !entry || toolAllowedBy(entry, permissions) || isCodingTool(t.id);
	});
	return toolsForBuildMode(allowed, mode);
}

/**
 * The system prompt for the mode: Canvas edits as it is; Code: the code rules in place of the canvas rules, the code
 * tool's line in place of the lines of the canvas tools it hides.
 */
export function promptForBuildMode(prompt: string, mode: BuildWorkflowsBy, canvasGuidance: string, codeToolUse: string): string {
	if (mode !== 'code') {
		return prompt;
	}
	const lines = prompt.replace(canvasGuidance, centralBuildGuidance(mode, canvasGuidance)).split('\n');
	const at = lines.findIndex(l => CODE_MODE_HIDDEN_TOOLS.some(id => l.startsWith(`- ${id}: `)));
	const kept = lines.filter(l => !CODE_MODE_HIDDEN_TOOLS.some(id => l.startsWith(`- ${id}: `)));
	if (at >= 0) {
		kept.splice(at, 0, buildModeToolLine(mode, codeToolUse));
	}
	return kept.join('\n');
}

/** The tool line of the system prompt in Code mode (the tool list leaves it out, so Canvas mode does not see it). */
export function buildModeToolLine(mode: BuildWorkflowsBy, use: string): string {
	return mode === 'code' ? `- ${WORKFLOW_CODE_TOOL_ID}: ${use}` : '';
}
