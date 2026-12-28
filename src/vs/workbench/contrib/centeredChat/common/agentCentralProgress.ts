/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { AgentLoopEvent, AgentStopReason, IAgentUsage } from '../../aiAgent/common/agentLoop.js';
import { formatUsageByModel } from '../../aiAgent/common/modelRouting.js';
import { toolArgsProblemSummary } from '../../aiAgent/common/toolArgs.js';
import { notRunRowReason, SKIPPED_READ_WORDS } from '../../aiAgent/common/notRun.js';
import { IReachState, reachStatusText, reachStepText } from '../../aiAgent/common/modelReach.js';
import { NOTE_TOOL } from '../../aiAgent/common/orchestration/aims.js';
import { REPORT_BLOCKED_TOOL, SPLIT_TASK_TOOL, SUBMIT_PLAN_TOOL, SUBMIT_STEP_TOOL } from '../../aiAgent/common/orchestration/workerText.js';
import { AgentCentralThinking, parseThinking, thinkingSummaryLabel } from './agentCentralThinking.js';

/*
 * UI-154 (ANYAG-0762): what an Agent Central answer is doing right now, step by step (like Claude Code).
 * The shared agent loop's events (step_start, thinking, text_delta, tool_call, tool_result, usage) become:
 * - a live status line: "Step 3 / 40", what happens now in plain words ("Waiting for the model…", "Thinking…",
 *   "Writing the answer…", "Running: Reading the workflow…"), seconds since the start, tokens so far;
 * - one row per model call and per tool call (time, what it did, success or failure, duration);
 * - the thinking text of each step (models that send none: nothing);
 * - when the answer is finished, one summary line ("8 steps · 12 tool calls · 46 s · 31k tokens").
 * The rows and the summary are saved with the answer (IAgentProgressRecord, small) and shown again after a reload.
 */

/** Plain names of the Agent Central tools (what the user reads in "Running: …" and in the step rows). */
export const AGENT_CENTRAL_TOOL_PLAIN_NAMES: Readonly<Record<string, string>> = {
	anyagent_list_workspaces: 'Listing the workspaces',
	anyagent_create_workspace: 'Creating a workspace',
	anyagent_add_existing_workspace: 'Adding a workspace',
	anyagent_get_ticket_data: 'Reading a ticket',
	anyagent_get_ticket_history: 'Reading the ticket history',
	anyagent_query_workspace_tree: 'Searching the workspace',
	anyagent_create_ticket: 'Creating a ticket',
	anyagent_update_ticket: 'Changing a ticket',
	anyagent_delete_ticket: 'Removing a ticket',
	anyagent_move_ticket: 'Moving a ticket',
	anyagent_manage_links: 'Changing ticket links',
	anyagent_check_ticket_relations: 'Checking ticket links',
	anyagent_run_ticket: 'Running a ticket',
	anyagent_operate_ticket_table: 'Working on a data table',
	anyagent_manage_attachments: 'Working on attachments',
	anyagent_list_custom_modules: 'Reading the templates',
	anyagent_generate_custom_module: 'Changing a template',
	anyagent_toggle_custom_module_status: 'Turning a template on or off',
	anyagent_delete_custom_module: 'Deleting a template',
	anyagent_list_credentials: 'Listing the credential names',
	anyagent_get_workflow_context: 'Reading what is around the workflow',
	anyagent_get_workflow: 'Reading the workflow',
	anyagent_edit_workflow: 'Changing the workflow',
	anyagent_workflow_code: 'Working on the workflow as code',
	anyagent_execute_workflow: 'Starting the workflow',
	anyagent_get_workflow_state: 'Checking the workflow run',
	anyagent_resume_workflow_step: 'Continuing the workflow run',
	anyagent_stop_workflow: 'Stopping the workflow run',
	anyagent_read_run_log: 'Reading the run log',
	anyagent_list_files: 'Listing files',
	anyagent_read_file: 'Reading a file',
	anyagent_look_at_image: 'Looking at a picture',
	anyagent_search_files: 'Searching files',
	// CI-192: the project map
	anyagent_project_map: 'Looking at the project map',
	anyagent_find_symbol: 'Finding where something is defined',
	anyagent_file_outline: 'Reading a file\'s outline',
	anyagent_save_project_note: 'Saving a project note',
	anyagent_write_file: 'Writing a file',
	anyagent_edit_file: 'Changing a file',
	anyagent_copy_lines: 'Copying lines',
	anyagent_delete_file: 'Deleting a file',
	anyagent_run_command: 'Running a command',
	anyagent_list_components: 'Listing the components',
	anyagent_get_component_spec: 'Reading a component\'s settings',
	anyagent_validate_component_config: 'Checking a component\'s settings',
	anyagent_edit_components: 'Changing the cards',
	anyagent_run_component: 'Running a component',
	anyagent_memory_list: 'Listing the memories',
	anyagent_memory_read: 'Reading a memory',
	anyagent_memory_write: 'Saving a memory',
	anyagent_search_chat_history: 'Searching earlier chats',
	// CI-193
	anyagent_explore: 'Looking it up with a helper',
	CREATE_TICKETS: 'Creating a ticket',
	GET_TICKET: 'Reading a ticket',
	GET_TICKETS: 'Reading tickets',
	GET_OUTPUTS: 'Reading outputs',
	GET_PRIMITIVES_CATALOG: 'Reading the card types',
};

/** AI-07: how the AI talks to the engine that runs its job: rows like the others, but nothing it did for the user (no tool call that counts). */
const ENGINE_TOOL_PLAIN_NAMES: ReadonlyMap<string, string> = new Map([
	[SUBMIT_PLAN_TOOL, 'Planning the steps'],
	[SUBMIT_STEP_TOOL, 'Handing in a step'],
	[SPLIT_TASK_TOOL, 'Splitting the task into parts'],
	[REPORT_BLOCKED_TOOL, 'Saying why it cannot go on'],
	[NOTE_TOOL, 'Noting what it knows now']
]);

/** The plain name of a tool; a tool without one keeps its id. */
export function plainToolName(toolId: string): string {
	return Object.prototype.hasOwnProperty.call(AGENT_CENTRAL_TOOL_PLAIN_NAMES, toolId) ? AGENT_CENTRAL_TOOL_PLAIN_NAMES[toolId] : ENGINE_TOOL_PLAIN_NAMES.get(toolId) ?? toolId;
}

export type AgentProgressActivity = 'waiting' | 'thinking' | 'writing' | 'tool' | 'done';
/** CI-215: 'warning': a check of the answer flagged something (no evidence, an estimate that does not add up). */
export type AgentStepRowState = 'running' | 'ok' | 'failed' | 'blocked' | 'stopped' | 'warning';

/** One row of the step list: a model call or a tool call. */
export interface IAgentStepRow {
	readonly kind: 'model' | 'tool';
	readonly step: number;
	/** When it started: ms after the answer started. */
	readonly at: number;
	state: AgentStepRowState;
	/** How long it took (ms), once it is finished. */
	ms?: number;
	/** Tool rows: the tool id. */
	readonly tool?: string;
	/** Tool rows: the id of the call its result has too (never saved). */
	readonly call?: string;
	/** Model rows: tokens of this model call. */
	tokens?: number;
	/** Model rows: text came back / thinking came back / the tools it picked. */
	wrote?: boolean;
	thought?: boolean;
	tools?: number;
	/** A saved row: its words as they were saved. */
	label?: string;
	/** CI-175: tool rows that were not run: why, in plain words ("The AI's tool request was not valid JSON (…)"). */
	reason?: string;
	/** CI-205: a row with no tool call (the reference check): its whole text, what the row's Copy copies. */
	detail?: string;
	/** CI-216: a short muted note after the words ("Read-only command, allowed automatically"). */
	note?: string;
	/** CI-217: the result left protected items out: the key of the call (the row offers "Allow access…"; never saved). */
	leftOutKey?: string;
	/** AI-07: a saved row whose words are not the same for the website: what the website gets. */
	web?: IRowWords;
}

/** AI-07: the words of a row. */
interface IRowWords {
	readonly label: string;
	readonly detail?: string;
	readonly note?: string;
}

/** What is saved with a finished answer (short keys: it is stored with every answer of every chat). */
export interface IAgentProgressRecord {
	/** started (epoch ms) */
	readonly s: number;
	/** duration (ms) */
	readonly d: number;
	/** model calls */
	readonly n: number;
	/** tool calls */
	readonly t: number;
	/** tokens (input + output) */
	readonly k: number;
	/** tokens were estimated */
	readonly e?: 1;
	/** stop reason when it was not 'done' */
	readonly r?: AgentStopReason;
	/**
	 * rows: [ms after start, 'm' model | 't' tool, words, state, ms it took, tool id ('' none), CI-205: whole text of a row
	 * with no tool ('' none), UI-199: the row's note (older records have it in the words after " · "), AI-07: the words,
	 * whole text and note this computer shows, when those before are without what came from a protected location]
	 */
	readonly rows?: readonly IAgentProgressRecordRow[];
	/** CI-193: tokens per model name: [input, output, cached] */
	readonly m?: Readonly<Record<string, readonly [number, number, number]>>;
	/** UI-196: the Thinking level of the answer */
	readonly l?: AgentCentralThinking;
}

export type IAgentProgressRecordRow = readonly [number, 'm' | 't', string, AgentStepRowState, number, string?, string?, string?, IRowWords?];

/** At most this many rows are saved with an answer (the summary keeps the real counts). */
export const AGENT_PROGRESS_MAX_SAVED_ROWS = 120;

/** One step row for AnyAgent Web (chat.poll). */
export interface IWebChatProgressRow {
	/** "14:02:07" (the computer's clock) */
	readonly time: string;
	readonly kind: 'model' | 'tool';
	readonly label: string;
	readonly tool?: string;
	readonly state: AgentStepRowState;
	/** "0.4 s", "" while it runs */
	readonly duration: string;
	/**
	 * UI-160 (ANYAG-0789): tool rows: the complete original of the call as the answer has it (the tool, the whole
	 * parameters, the whole result or error), what the row's Copy copies. Only when it says more than `label`.
	 */
	readonly full_text?: string;
}

/** CI-212: the status line words of an answer without a step limit (its model runs on the user's own server). */
export const OWN_SERVER_NO_STEP_LIMIT_TEXT = 'no step limit (own server)';

/** The progress of an answer for AnyAgent Web (chat.poll). */
export interface IWebChatProgress {
	readonly done: boolean;
	readonly step: number;
	readonly step_limit: number;
	/** "Waiting for the model…", "Running: Reading the workflow…" ('' when done) */
	readonly activity: string;
	/** "Step 3 / 40 · 12 s · 4.1k tokens" */
	readonly meta: string;
	/** seconds since the start, to 0.1 s (the website adds the time since the poll so the seconds go on) */
	readonly elapsed_s: number;
	readonly tokens: number;
	/** "4.1k tokens" ("about …" when estimated) */
	readonly tokens_text: string;
	readonly rows: readonly IWebChatProgressRow[];
	/** "8 steps · 12 tool calls · 46 s · 31k tokens" (when done) */
	readonly summary: string;
	/** CI-193: "By model: <model>: input N (cached N), output N · ..." when a model reported tokens */
	readonly models?: string;
}

const pad = (n: number) => String(n).padStart(2, '0');

/** "14:02:07" */
export function clockTime(epochMs: number): string {
	const d = new Date(epochMs);
	return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

/** "0.4 s", "12 s", "2 min 5 s" */
export function formatDuration(ms: number, precise = false): string {
	const s = Math.max(0, ms) / 1000;
	if (precise && s < 10) {
		return `${s.toFixed(1)} s`;
	}
	const whole = Math.floor(s);
	if (whole < 60) {
		return `${whole} s`;
	}
	return `${Math.floor(whole / 60)} min ${whole % 60} s`;
}

/** "850 tokens", "4.1k tokens", "31k tokens" ("about …" when estimated) */
export function formatTokens(tokens: number, estimated = false): string {
	const n = Math.max(0, Math.round(tokens));
	const text = n < 1000 ? `${n}` : n < 9950 ? `${Math.round(n / 100) / 10}k` : `${Math.round(n / 1000)}k`;
	return `${estimated ? 'about ' : ''}${text} ${n === 1 ? 'token' : 'tokens'}`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "8 steps · 12 tool calls · 46 s · 31k tokens" (+ " · stopped" / " · step limit reached" / " · failed") */
export function progressSummary(steps: number, toolCalls: number, ms: number, tokens: number, estimated?: boolean, stopReason?: AgentStopReason): string {
	const parts = [plural(steps, 'step', 'steps'), plural(toolCalls, 'tool call', 'tool calls'), formatDuration(ms), formatTokens(tokens, estimated)];
	const end = stopReason === 'cancelled' ? 'stopped' : stopReason === 'max_steps' ? 'step limit reached' : stopReason === 'error' ? 'failed' : stopReason === 'timeout' ? 'time limit reached' : stopReason === 'token_budget' ? 'token budget reached' : '';
	if (end) {
		parts.push(end);
	}
	return parts.join(' · ');
}

/** The words of a row ("Model picked 2 tools", "Reading the workflow", …). */
export function stepRowLabel(row: IAgentStepRow, activity?: AgentProgressActivity): string {
	if (row.label !== undefined) {
		return row.label;
	}
	if (row.kind === 'tool') {
		const name = plainToolName(row.tool || '');
		if (row.reason) {
			return `${name}, not run: ${row.reason}`;
		}
		// CI-246: the same words as the AI Agent card's step
		return row.state === 'blocked' ? `${SKIPPED_READ_WORDS}: ${name}` : name;
	}
	if (row.state === 'running') {
		return activity === 'thinking' ? 'Thinking' : activity === 'writing' ? 'Writing' : 'Waiting for the model';
	}
	if (row.state === 'stopped') {
		return 'Model call stopped';
	}
	if (row.tools) {
		return `Model picked ${plural(row.tools, 'tool', 'tools')}`;
	}
	return row.wrote ? 'Model answered' : 'Model replied with nothing';
}

/** CI-216 / CI-223: the status line while a permission request of the answer waits (on the computer and AnyAgent Web). */
export const AGENT_CENTRAL_PERMISSION_WAIT_TEXT = 'Waiting for your permission…';

/**
 * The progress of one Agent Central answer. Feed it the loop's events ({@link handle}); {@link finish} when the answer
 * ended. `now` is injectable for tests.
 */
export class AgentCentralProgress {
	readonly startedAt: number;
	step = 0;
	stepLimit: number;
	activity: AgentProgressActivity = 'waiting';
	/** The tool running now ('tool' activity). */
	currentTool: string | undefined;
	tokens = 0;
	estimated = false;
	toolCalls = 0;
	readonly rows: IAgentStepRow[] = [];
	/** Thinking text per step (only steps whose model sent some). */
	readonly thinking = new Map<number, string>();
	finishedAt: number | undefined;
	stopReason: AgentStopReason | undefined;
	/** Saved answers: the counts as saved (the rows may be cut). */
	private savedSteps: number | undefined;
	/** UI-188: the row of the plan call was added. */
	private planRow = false;
	/** CI-216: a permission request waits for the user (on the computer). */
	waitingForPermission = false;
	/** UI-212: the model cannot be reached now: what the status line says (the same call is tried again). */
	private reach: IReachState | undefined;
	private reachRow: IAgentStepRow | undefined;
	/** CI-193: tokens per model name (the selected model; the Fast model of look-ups and summaries). */
	byModel: Readonly<Record<string, IAgentUsage>> = {};
	/** UI-196: the Thinking level the answer used (first in the summary line). */
	level: AgentCentralThinking | undefined;
	/** AI-07: the task and the step the work is at now ("Login page, step 2 of 4"); '': the answer has only one of them. */
	private where = '';
	/** AI-07: what goes on beside the work now ("Checking the answer"). */
	private beside: string | undefined;
	/** AI-07: takes out what came from a protected location, for the website and the saved record. This computer shows everything. */
	maskForWeb: (text: string) => string = t => t;

	constructor(stepLimit: number, private readonly now: () => number = Date.now, startedAt?: number) {
		this.stepLimit = stepLimit;
		this.startedAt = startedAt ?? now();
	}

	get done(): boolean {
		return this.finishedAt !== undefined;
	}

	get steps(): number {
		return this.savedSteps ?? this.step;
	}

	/** A whole reply came after it could not be reached: the next time it is away has a row of its own. */
	private modelIsBack(): void {
		if (this.reachRow?.state === 'ok') {
			this.reachRow = undefined;
		}
	}

	private modelRow(step: number): IAgentStepRow | undefined {
		for (let i = this.rows.length - 1; i >= 0; i--) {
			if (this.rows[i].kind === 'model' && this.rows[i].step === step) {
				return this.rows[i];
			}
		}
		return undefined;
	}

	private elapsedAt(): number {
		return Math.max(0, this.now() - this.startedAt);
	}

	/** `where`: the task and step of a job the event belongs to. */
	handle(e: AgentLoopEvent, where = ''): void {
		if (this.done) {
			return;
		}
		if (e.kind !== 'reach') {
			this.where = where;
			this.beside = undefined;
		}
		switch (e.kind) {
			case 'step_start':
				this.step = Math.max(this.step, e.step);
				this.activity = 'waiting';
				this.currentTool = undefined;
				this.rows.push({ kind: 'model', step: e.step, at: this.elapsedAt(), state: 'running' });
				this.modelIsBack();
				break;
			case 'thinking': {
				if (!e.text) {
					break;
				}
				this.activity = 'thinking';
				this.thinking.set(e.step, (this.thinking.get(e.step) ?? '') + e.text);
				const row = this.modelRow(e.step);
				if (row) {
					row.thought = true;
				}
				break;
			}
			case 'reply_dropped': {
				this.activity = 'waiting';
				this.thinking.delete(e.step);
				const row = this.modelRow(e.step);
				if (row) {
					row.thought = undefined;
					row.wrote = e.kept ? true : undefined;
				}
				break;
			}
			case 'text_delta': {
				if (!e.text) {
					break;
				}
				this.activity = 'writing';
				const row = this.modelRow(e.step);
				if (row) {
					row.wrote = true;
				}
				break;
			}
			case 'reach': {
				// one row for the whole time the model is away, also when its replies break off again (AI-37); its Copy has the original error
				const r = e.reach;
				const over = r.state === 'reached' || r.state === 'gave_up';
				if (!this.reachRow) {
					this.reachRow = { kind: 'tool', step: this.step, at: this.elapsedAt(), state: 'running' };
					this.rows.push(this.reachRow);
				}
				const row = this.reachRow;
				row.label = reachStepText(r, this.now());
				row.detail = `${row.label}\n\nOriginal error: ${r.error}`;
				row.state = !over ? 'running' : r.state === 'reached' ? 'ok' : 'failed';
				if (over) {
					row.ms = this.elapsedAt() - row.at;
				} else {
					delete row.ms;
				}
				if (r.state === 'gave_up') {
					this.reachRow = undefined;
				}
				this.reach = over ? undefined : r;
				break;
			}
			case 'usage': {
				if (e.failed) {
					// (paid for, but the step has no reply)
					this.countTokens(e);
					break;
				}
				this.modelIsBack();
				this.countTokens(e);
				const row = this.modelRow(e.step);
				if (row && row.state === 'running') {
					row.state = 'ok';
					row.ms = this.elapsedAt() - row.at;
					row.tokens = e.usage.input + e.usage.output;
				}
				this.activity = 'waiting';
				break;
			}
			case 'tool_call': {
				this.activity = 'tool';
				this.currentTool = e.call.name;
				const row = this.modelRow(e.step);
				if (row) {
					row.tools = (row.tools ?? 0) + 1;
				}
				this.rows.push({ kind: 'tool', step: e.step, at: this.elapsedAt(), state: 'running', tool: e.call.name, call: e.call.id });
				break;
			}
			case 'intent': {
				// UI-188: the plan call (no tools) made the items of the request: one row
				if (!this.planRow) {
					this.planRow = true;
					const n = e.timeline.items.length;
					this.rows.push({ kind: 'tool', step: this.step, at: this.elapsedAt(), state: e.timeline.planNote ? 'failed' : 'ok', ms: 0, label: `Understood the request: ${n} item${n === 1 ? '' : 's'}`, detail: [`Understood the request: ${n} item${n === 1 ? '' : 's'}`, ...e.timeline.items.map(i => `${i.n}. ${i.title}${i.doneWhen ? ` (done when: ${i.doneWhen})` : ''}`), ...(n > 1 ? [`Order: ${e.timeline.order.join(' -> ')}${e.timeline.orderWhy ? ` (${e.timeline.orderWhy})` : ''}`] : []), ...(e.timeline.planNote ? [e.timeline.planNote] : [])].join('\n') });
				}
				break;
			}
			case 'tool_result': {
				if (!ENGINE_TOOL_PLAIN_NAMES.has(e.call.name)) {
					this.toolCalls++;
				}
				let row: IAgentStepRow | undefined;
				for (let i = this.rows.length - 1; i >= 0; i--) {
					if (this.rows[i].kind === 'tool' && this.rows[i].state === 'running' && this.rows[i].tool === e.call.name && this.rows[i].call === e.call.id) {
						row = this.rows[i];
						break;
					}
				}
				if (row) {
					row.state = e.outcome.blocked ? 'blocked' : e.outcome.isError ? 'failed' : 'ok';
					row.ms = e.durationMs;
					if (e.call.argsProblem) {
						row.reason = toolArgsProblemSummary(e.call.argsProblem);
					} else if (e.outcome.notRun && !e.outcome.blocked) {
						// CI-246: "Running a command, not run: no answer in 10 s"
						row.reason = notRunRowReason(e.outcome.notRun);
					}
					if (e.outcome.note) {
						row.note = e.outcome.note;
					}
					if (e.outcome.leftOutKey) {
						row.leftOutKey = e.outcome.leftOutKey;
					}
				}
				this.activity = 'waiting';
				this.currentTool = undefined;
				break;
			}
		}
	}

	/**
	 * AI-07: an event of a model call beside the work of a job: its plan, its tests, their check, a decision. It is no step
	 * and has no row (addJobRow says what came out); its tokens count. `doing`: "Checking the answer".
	 */
	handleBeside(e: AgentLoopEvent, doing: string): void {
		if (this.done) {
			return;
		}
		if (e.kind === 'reach') {
			this.handle(e);
			return;
		}
		// (the work itself is where it was: the tests are prepared while its first change waits)
		this.beside = doing;
		if (e.kind === 'usage') {
			this.countTokens(e);
			this.beside = undefined;
		}
	}

	private countTokens(e: Extract<AgentLoopEvent, { readonly kind: 'usage' }>): void {
		this.tokens = e.total.input + e.total.output;
		this.estimated = this.estimated || !!e.total.estimated;
		if (e.byModel) {
			this.byModel = e.byModel;
		}
	}

	/** The answer ended (`stopReason` 'done' or how it stopped). Rows still running are marked stopped. */
	finish(stopReason: AgentStopReason = 'done'): void {
		if (this.done) {
			return;
		}
		this.finishedAt = this.now();
		this.stopReason = stopReason;
		this.activity = 'done';
		this.currentTool = undefined;
		for (const row of this.rows) {
			if (row.state === 'running') {
				row.state = 'stopped';
				row.ms = this.finishedAt - this.startedAt - row.at;
			}
		}
	}

	elapsedMs(): number {
		return Math.max(0, (this.finishedAt ?? this.now()) - this.startedAt);
	}

	/** What happens now, in plain words ('' when finished). `mask`: for the titles of the job in it. */
	activityText(mask: (text: string) => string = t => t): string {
		if (this.waitingForPermission && !this.done) {
			// CI-216: AnyAgent Web shows this too; CI-223: the request is answered on the computer or on the website
			return AGENT_CENTRAL_PERMISSION_WAIT_TEXT;
		}
		if (this.reach && !this.done) {
			return reachStatusText(this.reach, this.now());
		}
		if (this.beside && !this.done) {
			return `${mask(this.beside)}…`;
		}
		const at = this.where ? `${mask(this.where)} · ` : '';
		switch (this.activity) {
			case 'waiting': return `${at}Waiting for the model…`;
			case 'thinking': return `${at}Thinking…`;
			// (with several tasks the words of one of them are not the answer)
			case 'writing': return at ? `${at}Writing…` : 'Writing the answer…';
			case 'tool': return `${at}Running: ${plainToolName(this.currentTool || '')}…`;
			default: return '';
		}
	}

	/** "Step 3 / 40 · 12 s · 4.1k tokens" */
	metaText(): string {
		// CI-212: a model on the user's own server has no step limit (Infinity): the step without a limit
		const step = Number.isFinite(this.stepLimit) ? `Step ${Math.max(1, this.step)} / ${this.stepLimit}` : `Step ${Math.max(1, this.step)} · ${OWN_SERVER_NO_STEP_LIMIT_TEXT}`;
		return [step, formatDuration(this.elapsedMs()), formatTokens(this.tokens, this.estimated)].join(' · ');
	}

	summary(): string {
		// UI-196: "Quick · 1 step · 0 tool calls · 2 s · 850 tokens"
		const level = thinkingSummaryLabel(this.level);
		return (level ? `${level} · ` : '') + progressSummary(this.steps, this.toolCalls, this.elapsedMs(), this.tokens, this.estimated, this.stopReason === 'done' ? undefined : this.stopReason);
	}

	/** CI-193: "By model: qwen3.8-max: input 12,345 (cached 4,000), output 1,234 · qwen3.7-flash: ..." ('' when no model reported tokens). */
	modelsText(): string {
		const text = formatUsageByModel(this.byModel);
		return text ? `By model: ${text}` : '';
	}

	/**
	 * CI-193: a finished step of a helper (anyagent_explore) under the tool row that runs it, labelled with the model
	 * that made it. It has no tool id of its own (the row's Copy copies its words).
	 */
	addHelperRow(model: string, what: string, failed: boolean, ms: number): void {
		if (this.done) {
			return;
		}
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state: failed ? 'failed' : 'ok', ms, label: `Explore helper (${model}): ${what}` });
	}

	/** AI-07: something the job of the answer decided: the plan, a check of the work. `detail`: the whole of it (the row's Copy). */
	addJobRow(label: string, detail: string, ms: number, state: 'ok' | 'failed' | 'warning' = 'ok'): void {
		if (this.done) {
			return;
		}
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state, ms, label, detail });
	}

	/** CI-196: a finished completion check of the answer, labelled with the model that made it. */
	addCheckRow(model: string, what: string, failed: boolean, ms: number): void {
		if (this.done) {
			return;
		}
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state: failed ? 'failed' : 'ok', ms, label: `Completion check (${model}): ${what}` });
	}

	/**
	 * UI-185: the call that wrote the answer after the step limit (no tools), labelled with its model; `error`: it failed
	 * (the row's Copy copies the error).
	 */
	addConclusionRow(model: string, error: string | undefined, ms: number): void {
		if (this.done) {
			return;
		}
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state: error ? 'failed' : 'ok', ms, label: `Answer from what was read (${model})${error ? ': failed' : ''}`, ...(error ? { detail: error } : {}) });
	}

	/** UI-187: the call that rewrote the answer into the user's language (no tools); `error`: it failed. */
	addRewriteRow(model: string, lang: string, error: string | undefined, ms: number): void {
		if (this.done) {
			return;
		}
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state: error ? 'failed' : 'ok', ms, label: `Answer rewritten in ${lang}, the user's language (${model})${error ? ': failed' : ''}`, ...(error ? { detail: error } : {}) });
	}

	/** CI-205: a finished reference check of the answer (no model call): its label and its whole text (the row's Copy). */
	addReferenceRow(label: string, detail: string, ms: number, state: 'ok' | 'warning' = 'ok'): void {
		if (this.done) {
			return;
		}
		// CI-215: a check that flagged something is a warning row (the answer check), else the green tick
		this.rows.push({ kind: 'tool', step: this.step, at: Math.max(0, this.elapsedAt() - ms), state, ms, label, detail });
	}

	rowLabel(row: IAgentStepRow): string {
		const last = this.rows[this.rows.length - 1];
		return stepRowLabel(row, row === last || (row.kind === 'model' && row.step === this.step) ? this.activity : undefined);
	}

	private wordsOf(r: IAgentStepRow, mask: (text: string) => string = t => t): IRowWords {
		const label = this.rowLabel(r);
		// (AnyAgent's own words, "Reading a file", are no secret)
		return { label: r.label === undefined && !r.reason ? label : mask(label), ...(r.detail ? { detail: mask(r.detail) } : {}), ...(r.note ? { note: mask(r.note) } : {}) };
	}

	private wordsForWeb(r: IAgentStepRow): IRowWords {
		return r.web ?? this.wordsOf(r, this.maskForWeb);
	}

	/** The record saved with the finished answer. */
	toRecord(): IAgentProgressRecord {
		const rows: IAgentProgressRecordRow[] = this.rows.slice(0, AGENT_PROGRESS_MAX_SAVED_ROWS).map(r => {
			// UI-199: the note is kept apart from the words (the saved row is drawn like the live one: words + muted note)
			const w = this.wordsForWeb(r);
			const own = this.wordsOf(r);
			const differs = w.label !== own.label || w.detail !== own.detail || w.note !== own.note;
			const row: [number, 'm' | 't', string, AgentStepRowState, number, string?, string?, string?, IRowWords?] = [Math.round(r.at), r.kind === 'model' ? 'm' : 't', w.label, r.state, Math.round(r.ms ?? 0)];
			if (r.tool || r.detail || r.note || differs) {
				row.push(r.tool ?? '');
			}
			if (r.detail || r.note || differs) {
				row.push(w.detail ?? '');
			}
			if (r.note || differs) {
				row.push(w.note ?? '');
			}
			if (differs) {
				row.push(own);
			}
			return row;
		});
		return {
			s: this.startedAt, d: Math.round(this.elapsedMs()), n: this.steps, t: this.toolCalls, k: this.tokens,
			...(this.estimated ? { e: 1 as const } : {}),
			...(this.stopReason && this.stopReason !== 'done' ? { r: this.stopReason } : {}),
			rows,
			...(this.level ? { l: this.level } : {}),
			...(Object.keys(this.byModel).length ? { m: Object.fromEntries(Object.entries(this.byModel).map(([model, u]) => [model, [u.input, u.output, u.cached ?? 0] as const])) } : {})
		};
	}

	/** A finished progress from a saved record (undefined when the record is not usable). */
	static fromRecord(record: unknown): AgentCentralProgress | undefined {
		const r = record as IAgentProgressRecord | undefined;
		if (!r || typeof r !== 'object' || typeof r.s !== 'number' || typeof r.n !== 'number') {
			return undefined;
		}
		const p = new AgentCentralProgress(0, () => r.s + (Number(r.d) || 0), r.s);
		p.savedSteps = r.n;
		p.step = r.n;
		p.toolCalls = Number(r.t) || 0;
		p.tokens = Number(r.k) || 0;
		p.estimated = r.e === 1;
		p.level = parseThinking(r.l);
		for (const row of Array.isArray(r.rows) ? r.rows : []) {
			if (!Array.isArray(row) || typeof row[2] !== 'string') {
				continue;
			}
			const text = (v: unknown) => typeof v === 'string' && v ? v : undefined;
			const words = (label: string, detail: unknown, note: unknown): IRowWords => ({ label, ...(text(detail) ? { detail: text(detail) } : {}), ...(text(note) ? { note: text(note) } : {}) });
			const saved = words(row[2], row[6], row[7]);
			const own = row[8] as IRowWords | undefined;
			p.rows.push({
				kind: row[1] === 't' ? 'tool' : 'model', step: 0, at: Number(row[0]) || 0, state: row[3] || 'ok', ms: Number(row[4]) || 0, ...(text(row[5]) ? { tool: row[5] } : {}),
				...(text(own?.label) ? { ...words(own!.label, own!.detail, own!.note), web: saved } : saved)
			});
		}
		if (r.m && typeof r.m === 'object') {
			const byModel: Record<string, IAgentUsage> = {};
			for (const [model, u] of Object.entries(r.m)) {
				if (Array.isArray(u)) {
					byModel[model] = { input: Number(u[0]) || 0, output: Number(u[1]) || 0, ...(Number(u[2]) ? { cached: Number(u[2]) } : {}) };
				}
			}
			p.byModel = byModel;
		}
		p.finish(r.r ?? 'done');
		return p;
	}

	/** The progress for AnyAgent Web (chat.poll). `whole`: the same with every word, for this computer (the Copy of a row). */
	toWeb(whole = false): IWebChatProgress {
		return {
			done: this.done,
			step: this.steps,
			// CI-212: 0 = no step limit (AnyAgent Web then shows "Step n")
			step_limit: Number.isFinite(this.stepLimit) ? this.stepLimit : 0,
			activity: this.activityText(whole ? undefined : this.maskForWeb),
			meta: this.metaText(),
			elapsed_s: Math.round(this.elapsedMs() / 100) / 10,
			tokens: this.tokens,
			tokens_text: formatTokens(this.tokens, this.estimated),
			rows: this.rows.map(r => {
				const { label, detail, note } = whole ? this.wordsOf(r) : this.wordsForWeb(r);
				return {
					time: clockTime(this.startedAt + r.at),
					kind: r.kind,
					label: `${label}${note ? ` · ${note}` : ''}`,
					...(r.tool ? { tool: r.tool } : {}),
					state: r.state,
					duration: r.state === 'running' ? '' : formatDuration(r.ms ?? 0, true),
					...(detail && detail !== label ? { full_text: detail } : {})
				};
			}),
			summary: this.done ? this.summary() : '',
			...(this.modelsText() ? { models: this.modelsText() } : {})
		};
	}
}
