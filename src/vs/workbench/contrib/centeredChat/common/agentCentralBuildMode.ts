/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { workflowCodeBuildGuidance } from '../../workflowsManager/common/workflowCode.js';

/*
 * CI-219 (ANYAG-0933): how Agent Central builds workflows (Settings > Agent Customizations > "Build workflows by"):
 * - canvas (default): with anyagent_edit_workflow operations, as before; anyagent_workflow_code is not offered;
 * - code: it reads the flow as code and writes the whole flow with ONE anyagent_workflow_code call.
 */

export const BUILD_WORKFLOWS_BY_SETTING = 'anyagent.agentCentral.buildWorkflowsBy';
export type BuildWorkflowsBy = 'canvas' | 'code';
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
