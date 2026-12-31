/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { isWindows } from '../../../../../base/common/platform.js';
import { buildGitPlan, formatGitCommandLine, pickGitConfig } from '../../../customModules/common/gitComponent.js';
import { writingSqlStatements } from '../../../customModules/common/tableSqlLog.js';
import { normalizeSshCommandsList } from '../../../entityPersistence/common/entityPersistence.js';
import { GOAL_NOT_REACHED_TOOL, IAgentToolCall } from '../../common/agentLoop.js';
import { permissionsOfTool } from '../../common/aiAgentToolGroups.js';
import { RUN_COMMAND_TOOL } from '../../common/codingTools.js';
import { classifyCommand } from '../../common/commandKind.js';
import { componentReadsFilesOnly, componentRunPolicy, RUN_COMPONENT_TOOL } from '../../common/componentTools.js';
import { RESTORE_POINTS_TOOL } from '../../common/restorePoints.js';
import { TOOL_HELP_TOOL } from '../../common/toolSlim.js';
import { READ_SKILL_TOOL } from '../../../skills/common/skillText.js';

/*
 * AI-07: what one tool call can change (IJobHost.changes), told from its name and arguments before it runs. A change has
 * to wait for the plan and for the test cases, and what it changes decides how the step is tested: files by commands,
 * everything else (tickets, workflows, templates, memories ...) by what was expected.
 *
 * What cannot be told counts as a change: a look that waits for the plan costs one turn, a change taken for a look would
 * be made before anybody wrote down how it is tested.
 */

/** They end a conversation, ask for a guide, or are the engine's own way to plan and report: nothing is changed by them. */
const NO_CHANGE: ReadonlySet<string> = new Set([
	TOOL_HELP_TOOL, GOAL_NOT_REACHED_TOOL, READ_SKILL_TOOL,
	// (SUBMIT_FINAL_ANSWER_TOOL of aiAgentCardRunner.ts, which loads the engine)
	'submit_final_answer',
	'submit_plan', 'submit_step_result', 'split_task', 'report_blocked', 'note_findings'
]);

type Args = Readonly<Record<string, unknown>>;
type Change = 'files' | 'other' | undefined;

export function changesOf(call: Pick<IAgentToolCall, 'name' | 'args'>, windows = isWindows): Change {
	const args = record(call.args);
	switch (call.name) {
		case RUN_COMMAND_TOOL:
			// background_id: a look at a command that was judged when it started
			return args.background_id ? undefined : ofCommand(args.command, windows);
		case RUN_COMPONENT_TOOL: return ofComponent(args, windows);
		// tools that look and change under one name
		case RESTORE_POINTS_TOOL: return ['list', 'compare'].includes(word(args.action)) ? undefined : 'files';
		case 'anyagent_manage_attachments': return word(args.action) === 'list' ? undefined : 'other';
		case 'anyagent_workflow_code': return word(args.action) === 'read' ? undefined : 'other';
		case 'anyagent_operate_ticket_table': return readsTable(args) ? undefined : 'other';
	}
	const permissions = permissionsOfTool(call.name);
	// (a tool with a permission that only reads needs no other one, so it only reads)
	if (NO_CHANGE.has(call.name) || permissions.some(p => !p.changes)) {
		return undefined;
	}
	return permissions.some(p => p.subject === 'files' || p.subject === 'commands') ? 'files' : 'other';
}

function ofCommand(command: unknown, windows: boolean): Change {
	// without a command the call is refused
	return typeof command !== 'string' || !command.trim() || classifyCommand(command, windows).kind === 'read' ? undefined : 'files';
}

/** A component that is run directly: its settings say what it does. */
function ofComponent(args: Args, windows: boolean): Change {
	const type = word(args.type);
	const config = record(args.config);
	const policy = componentRunPolicy(type, config);
	if (!policy.runnable || policy.readOnly) {
		return undefined;
	}
	switch (type) {
		case 'shell': return ofCommand(config.shellScript, windows);
		case 'git': {
			// (the value of a {variable} is always one argument, never a command of its own)
			const git = buildGitPlan(pickGitConfig(config), { resolve: text => text.replace(/\{[^{}]*\}/g, 'x'), baseDir: '/' });
			return git.ok ? ofCommand(formatGitCommandLine(git.plan.args), false) : 'files';
		}
		case 'python': return componentReadsFilesOnly(type, config) ? undefined : 'files';
		// an audio file
		case 'tts': return 'files';
		case 'ssh': {
			// (the value of a {variable} is pasted into the command, so it can be a command)
			const commands = normalizeSshCommandsList(config.sshCommands, String(config.sshCommand || config.defaultContent || ''));
			return commands.every(c => !/\{[^{}\s]+\}/.test(c) && !ofCommand(c, false)) ? undefined : 'other';
		}
		// a page in the browser, a request that sends data, tickets it makes or runs
		default: return 'other';
	}
}

function readsTable(args: Args): boolean {
	const operation = word(args.operation);
	return operation === 'get_table' || (operation === 'sql_query' && !writingSqlStatements(String(args.sql_query ?? '')).length);
}

/** The model wrote the arguments: they can be anything. */
function record(value: unknown): Args {
	return value && typeof value === 'object' && !Array.isArray(value) ? value as Args : {};
}

function word(value: unknown): string {
	return typeof value === 'string' ? value.trim().toLowerCase() : '';
}
