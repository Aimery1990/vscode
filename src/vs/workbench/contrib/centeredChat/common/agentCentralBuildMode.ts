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

/** The tools of Agent Central for the mode: anyagent_workflow_code only in Code mode. */
export function toolsForBuildMode<T extends { readonly id: string }>(tools: readonly T[], mode: BuildWorkflowsBy): T[] {
	return mode === 'code' ? [...tools] : tools.filter(t => t.id !== WORKFLOW_CODE_TOOL_ID);
}

/** The tool line of the system prompt in Code mode (the tool list leaves it out, so Canvas mode does not see it). */
export function buildModeToolLine(mode: BuildWorkflowsBy, use: string): string {
	return mode === 'code' ? `- ${WORKFLOW_CODE_TOOL_ID}: ${use}` : '';
}
