/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import type { ISubWorkflowCallChain } from './subWorkflowCallGraph.js';

export type WorkflowRunStatus =
	| 'idle'
	| 'running'
	| 'paused'
	| 'waiting_human'
	| 'completed'
	| 'failed'
	| 'stopped';

/** CI-103: why a run was stopped. */
export type WorkflowRunStopReason = 'user' | 'parent' | 'interrupted';

export type WorkflowNodeStatus =
	| 'pending'
	| 'running'
	| 'waiting_human'
	| 'success'
	| 'failed'
	| 'skipped';


export interface IWorkflowLogEntry {
	id: string;
	timestamp: number;
	level: 'info' | 'warn' | 'error' | 'debug';
	nodeId?: string;
	ticketId?: string;
	message: string;
	data?: unknown;
}

export interface IPrimitiveExecutionStepResult {
	fieldId: string;
	fieldLabel: string;
	fieldType: string;
	output?: unknown;
	/** `skipped`: the card did not run (see `skipReason`); neither a success nor a failure (CI-78). */
	status: 'success' | 'skipped' | 'failed';
	/** CI-78: why a skipped card did not run, e.g. `disabled`. */
	skipReason?: string;
	durationMs: number;
	error?: string;
	/** CI-71: failed, but "Ignore error" was on (a reported error result): counted as success. */
	failureIgnored?: boolean;
	/** CI-71: "Ignore error" was on, but the failure was an exception, so it was not ignored. */
	ignoreRefused?: string;
	details?: Record<string, unknown>;
}

export interface IExecutedTicketRecord {
	ticketId: string;
	ticketName: string;
	ticketType?: string;
	agentName?: string;
	/** `running` marks an in-flight record shown in the live run view; it is replaced once the ticket finishes. */
	status: 'success' | 'failed' | 'running';
	output?: unknown;
	outputSpecs?: unknown[];
	stepResults?: IPrimitiveExecutionStepResult[];
	contextVariables?: Record<string, unknown>;
	durationMs?: number;
}

export interface IWorkflowHumanPrompt {
	nodeId: string;
	prompt: string;
	options?: string[];
	defaultOption?: string;
	schema?: Record<string, 'string' | 'number' | 'boolean' | 'options'>;
	/** Set when a Button Group gate waits (CI-25): `options` are its button labels; resume with one of them. */
	decisionId?: string;
	/** Short waiting text (the Button Group's Waiting Prompt). */
	waitingText?: string;
	ticketId?: string;
	ticketUri?: string;
	/** CI-145: the gate's "Let the AI press these buttons" (shown on the canvas node when on). */
	allowAiPress?: boolean;
}

/** UI-126: how one capsule (pipeline step) of a node did in the node's latest pass. */
export type WorkflowStepRunStatus = 'running' | 'success' | 'failed' | 'skipped' | 'ignored' | 'stopped';

export interface IWorkflowStepRunState {
	status: WorkflowStepRunStatus;
	/** The step's id when it ran (a capsule moved or replaced since then does not take this state). */
	stepId?: string;
	startedAt?: number;
	completedAt?: number;
	/** Attempt number (a step may be retried). */
	attempt?: number;
	/** `failed`: the error; `ignored`: the failure "Ignore error" let through. */
	error?: string;
	/** `skipped`: why it did not run, e.g. `disabled`. */
	skipReason?: string;
}

export interface IWorkflowNodeExecutionState {
	nodeId: string;
	nodeLabel: string;
	nodeType?: string;
	status: WorkflowNodeStatus;
	startedAt?: number;
	completedAt?: number;
	durationMs?: number;
	input?: unknown;
	output?: unknown;
	error?: string;
	failedStepIndex?: number;
	failedStepId?: string;
	failedStepError?: string;
	failedStage?: string;
	/**
	 * UI-126: run state of each capsule (pipeline step) in this node's latest pass, keyed by pipeline index. Reset each
	 * time the node starts (a loop iteration shows only its own pass); a step without an entry has not run in this pass.
	 */
	stepStates?: Record<number, IWorkflowStepRunState>;
	executedTickets: IExecutedTicketRecord[];
	waitingHumanPrompt?: IWorkflowHumanPrompt;
	/**
	 * Set when this state was copied from an earlier run by a partial run (run from a mid-workflow node / selected nodes):
	 * the node did not run in this run. Cleared when the node runs again (CI-57).
	 */
	carriedOverFromRunId?: string;
	/** Run number of `carriedOverFromRunId` (shown as "From run #N" on the canvas). */
	carriedOverFromRunNumber?: number;
}

export interface IWorkflowNodeOperation {
	type: 'create_ticket' | 'run_ticket' | 'set_variable' | 'call_function' | 'display' | 'general';
	label: string;
	details?: Record<string, unknown>;
	executedTicket?: IExecutedTicketRecord;
	durationMs?: number;
}

export interface IWorkflowStepTransition {
	fromNodeId: string;
	fromNodeLabel: string;
	toNodeId?: string;
	toNodeLabel?: string;
	conditionLabel?: string;
	conditionEvaluation?: boolean;
	explanation?: string;
}

export interface IWorkflowPathStep {
	stepIndex: number;
	nodeId: string;
	nodeLabel: string;
	nodeType: string;
	startedAt: number;
	completedAt?: number;
	durationMs?: number;
	status: 'success' | 'failed' | 'running';
	error?: string;
	operations: IWorkflowNodeOperation[];
	transition?: IWorkflowStepTransition;
}

export interface IWorkflowInputParamDef {
	name: string;
	label: string;
	defaultValue: string;
	options?: string[];
	description?: string;
	componentId: string;
	componentLabel: string;
}

export interface IWorkflowOutputDef {
	label: string;
	fieldKey: string;
	varName: string;
	defaultFormat: 'json' | 'table' | 'markdown' | 'text' | string;
	sourceExpression?: string;
	isCustom?: boolean;
	componentId: string;
	componentLabel: string;
}

export const SUB_WORKFLOWS_STORAGE_KEY = 'anyagent.subWorkflows.library';

/**
 * A Sub-Workflow (CI-23). Since CI-23 every Sub-Workflow is a ticket of type `sub_workflow` created by encapsulating
 * nodes; `id` is that ticket ID (e.g. `FINDJ-0042`) and the definition is stored in the ticket folder
 * (`.agents/sub_workflow.json`). Sub-Workflows created before CI-23 had a random `subwf_...` id and lived only in profile
 * storage (`SUB_WORKFLOWS_STORAGE_KEY`); after their one-time migration that old id is kept as `legacyId`.
 */
export interface ISubWorkflowDefinition {
	/** The Sub-Workflow ticket ID (or, for a not yet migrated legacy definition, its `subwf_...` id). */
	id: string;
	/** The pre-ticket `subwf_...` id of a migrated Sub-Workflow; Call Sub-Workflow steps that store it still resolve. */
	legacyId?: string;
	/** Runtime only (never written to the definition file): the Sub-Workflow ticket folder. */
	ticketFolderUri?: string;
	name: string;
	namespace?: string;
	description?: string;
	sourceWorkflowUri?: string;
	sourceWorkflowName?: string;
	nodeIds: string[];
	nodes: unknown[];
	links: unknown[];
	inputs: IWorkflowInputParamDef[];
	outputs: IWorkflowOutputDef[];
	isHiddenInSource?: boolean;
	/** CI-100: the canvas is locked (read-only; programmatic writers are refused). Stored in sub_workflow.json. */
	locked?: boolean;
	lockedAt?: string;
	lockedBy?: string;
	createdAt: number;
	updatedAt: number;
}

export interface IWorkflowIOContract {
	isValid: boolean;
	inputNodeId?: string;
	inputNodeLabel?: string;
	inputError?: string;
	inputs: IWorkflowInputParamDef[];
	outputNodeId?: string;
	outputNodeLabel?: string;
	outputError?: string;
	outputs: IWorkflowOutputDef[];
	errors: string[];
}

export interface IWorkflowExecutionRun {
	runId: string;
	runNumber?: number;
	workflowUri: string;
	workflowName: string;
	status: WorkflowRunStatus;
	mode: 'standard' | 'daemon' | 'step';
	fullSpeed?: boolean;
	trigger?: 'manual' | 'schedule' | 'api' | 'button';
	currentNodeId?: string;
	visitedNodeIds: string[];
	startedAt: number;
	updatedAt: number;
	completedAt?: number;
	durationMs?: number;
	contextVariables: Record<string, unknown>;
	nodeStates: Record<string, IWorkflowNodeExecutionState>;
	linkStates?: Record<string, IWorkflowLinkExecutionState>;
	executionPath?: IWorkflowPathStep[];
	ioContract?: IWorkflowIOContract;
	workflowOutputs?: Record<string, unknown>;
	workflowOutputsByVarName?: Record<string, unknown>;
	isSubWorkflowRun?: boolean;
	subWorkflowNamespace?: string;
	/** Sub-Workflow runs only: the Sub-Workflow library id this run executes. */
	subWorkflowId?: string;
	/** Sub-Workflow runs only: the run that invoked this Sub-Workflow. */
	parentRunId?: string;
	/** Sub-Workflow runs only: workflow URI of the invoking run. */
	parentWorkflowUri?: string;
	/** Sub-Workflow runs only: id / label of the invoking (caller) node in the parent workflow. */
	callerNodeId?: string;
	callerNodeLabel?: string;
	logs: IWorkflowLogEntry[];
	error?: string;
	/** CI-252: work the AI Agent cards of the last run of each node left open, by "<node>#<step or ticket>". */
	openWork?: Record<string, string>;
	/**
	 * CI-103: why a `stopped` run stopped: `user` (its own Stop), `parent` (the run that called it was stopped, see
	 * `stoppedByRunId`) or `interrupted` (AnyAgent was closed or restarted while it ran).
	 */
	stopReason?: WorkflowRunStopReason;
	/** CI-103: the parent run whose Stop stopped this Sub-Workflow run. */
	stoppedByRunId?: string;
	/**
	 * CI-80: the run history record of this run when its caller keeps the record itself (a workflow ticket run as a
	 * ticket: the ticket run reports the end, with the status after the run); the engine's recorder then only reports
	 * progress and waits into that record.
	 */
	historyRecordId?: string;
	/**
	 * CI-155: the run folder (URI string) when the workflow has "Put each run's results in its own folder" on: tickets the
	 * run creates, files its Python / Shell cards write and run-log.txt go there. A Sub-Workflow run uses the folder of
	 * the run that called it. Unset: the setting is off (everything as before).
	 */
	runFolderUri?: string;
	/**
	 * CI-185: when the user pressed Reset (whole workflow) after this run (epoch ms). The run stays in Run History and in
	 * `.agents/workflow_runs.json`, but the canvas no longer shows it, a later "Run from here" / selected-nodes run does
	 * not continue from it, and it no longer marks the ticket as failed. Saved as the first key of the run.
	 */
	resetAt?: number;
}

export type WorkflowLinkStatus = 'passed' | 'rejected' | 'error';

export interface IWorkflowLinkExecutionState {
	linkId?: string;
	fromNodeId: string;
	toNodeId: string;
	status: WorkflowLinkStatus;
	conditionLabel?: string;
	evaluationResult?: boolean;
	error?: string;
	explanation?: string;
}

export interface IWorkflowEngineOptions {
	mode?: 'standard' | 'daemon' | 'step';
	fullSpeed?: boolean;
	initialInputs?: Record<string, unknown>;
	initialData?: unknown;
	entryNodeId?: string;
	selectedNodeIds?: string[];
	daemonIntervalMs?: number;
	maxSteps?: number;
	/** Set when this run is started from inside another run (CI-38 recursion / depth guard). */
	callChain?: ISubWorkflowCallChain;
	/** CI-80: the run history record the caller began for this run (see {@link IWorkflowExecutionRun.historyRecordId}). */
	historyRecordId?: string;
}

/**
 * A loosely-shaped JSON-like object (parsed JSON / YAML, workflow variables, tool arguments, ...).
 * Values are `unknown` and must be narrowed before use.
 */
export type IWorkflowRecord = Record<string, unknown>;

/**
 * `typeof value === 'object' && value !== null` as a type guard. Arrays are objects too, exactly
 * as with the plain `typeof` check, so callers that must exclude arrays still have to check that.
 */
export function isWorkflowRecord(value: unknown): value is IWorkflowRecord {
	return typeof value === 'object' && value !== null;
}

/**
 * Same semantics as `key in obj` (own or inherited property), usable as a type guard.
 */
export function hasWorkflowProperty<K extends PropertyKey>(obj: object, key: K): obj is Record<K, unknown> {
	return key in obj;
}
