/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * ANYAG-0610 (UI-116): a workflow ticket's canvas for AnyAgent Web (read only). The flowchart file is read the way the
 * Workflow Editor loads it (same defaults for missing sizes / shapes / link fields), and everything the website needs to
 * draw it like the desktop canvas is worked out here: node boxes (shape, place, size, colours), the capsules inside a
 * node (icon, colours, text), the connection lines (the same SVG path, arrow marker and colour the canvas draws), the
 * condition labels and the state of each node in the workflow's current / last run. Free text is masked with `mask`
 * and the web never gets local paths, file links or the canvas's own click handlers.
 */

import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { AI_PROMPT_ICON } from '../../customModules/common/componentRegistry.js';
import { getSubWorkflowTicketVisual } from '../../customModules/common/subWorkflowType.js';
import { generateSmartPythonVarName, normalizeLegacyFieldTypes } from '../../entityPersistence/common/entityPersistence.js';
import { maskCardValueObjectForAi } from '../../workspacesExplorer/common/aiSecretMask.js';
import { closestPorts, IPlacedLinkLabel, linkPathData, placeLinkLabels, portCoords, WfPort } from '../../workflowsManager/common/workflowLinkLabels.js';
import { effectiveWaypoints, routeLinks } from '../../workflowsManager/common/workflowLinkRouting.js';
import { CapsuleRunStatus, resolveCapsuleRunState } from '../../workflowsManager/common/capsuleRunState.js';
import type { IWorkflowStepRunState } from '../../workflowsManager/common/workflowExecutionModel.js';
import { buildComponentOutputModel, explainComponentError } from '../../customModules/common/componentOutputModel.js';
import { WORKFLOW_ICON } from '../../workflowsManager/common/workflowIcon.js';

// UI-118: the line geometry now lives in workflowsManager/common/workflowLinkLabels.ts (shared with the Workflow Editor)
export { closestPorts, linkPathData, linkPointAt, orthogonalWaypoints, pointsToSvgPath, portCoords } from '../../workflowsManager/common/workflowLinkLabels.js';
export type { WfPort } from '../../workflowsManager/common/workflowLinkLabels.js';
export type WfShape = 'rect' | 'round-rect' | 'circle' | 'diamond';
type Pt = { x: number; y: number };
type Json = Record<string, unknown>;

export interface IWebWfStep {
	readonly id?: string;
	readonly type?: string;
	readonly ticketName?: string;
	readonly ticketType?: string;
	readonly parameters?: string;
	readonly expression?: string;
	readonly functionName?: string;
	readonly targetVariable?: string;
	readonly label?: string;
	readonly disabled?: boolean;
	readonly component?: Json & { readonly type?: string; readonly label?: string; readonly id?: string };
}

export interface IWebWfNode {
	readonly id: string;
	readonly type: WfShape;
	readonly x: number;
	readonly y: number;
	readonly width: number;
	readonly height: number;
	readonly label: string;
	/** CI-144: what the step should do, in plain words (the desktop canvas shows it under the title). */
	readonly description?: string;
	readonly groupId?: string;
	readonly color?: string;
	readonly textColor?: string;
	readonly textAlign?: string;
	readonly titleTextAlign?: string;
	readonly verticalAlign?: string;
	readonly isBold?: boolean;
	readonly isItalic?: boolean;
	readonly isUnderline?: boolean;
	readonly isStrikethrough?: boolean;
	readonly imports?: readonly { type?: string; name?: string; parameters?: string }[];
	readonly outputVariables?: readonly { name?: string }[];
	readonly pipeline?: readonly IWebWfStep[];
}

export interface IWebWfLink {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly fromPort?: WfPort;
	readonly toPort?: WfPort;
	readonly style: 'arrow-single' | 'arrow-double' | 'arrow-none' | 'dashed';
	readonly routing?: 'orthogonal' | 'curved';
	readonly color?: string;
	readonly label?: string;
	readonly labelPosition?: number;
	/** UI-118: the place was worked out by AnyAgent (the AI canvas tools), not chosen by a person. */
	readonly labelPositionAuto?: boolean;
	readonly labelWidth?: number;
	readonly labelHeight?: number;
	readonly waypoints?: readonly Pt[];
}

export interface IWebWfData {
	readonly nodes: IWebWfNode[];
	readonly links: IWebWfLink[];
	readonly routingMode: 'orthogonal' | 'curved';
}

const PORTS = new Set(['top', 'right', 'bottom', 'left']);
const port = (v: unknown): WfPort | undefined => (typeof v === 'string' && PORTS.has(v) ? v as WfPort : undefined);
const numOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const strOr = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);

/**
 * The flowchart file as the Workflow Editor loads it (`_loadFlowchartData`): node shapes `start`/`decision` map to
 * `circle`/`diamond`, missing places and sizes get the editor's defaults, links may be `links`, `connections` or `edges`.
 */
export function normalizeWorkflowFlowchart(raw: unknown): IWebWfData {
	const parsed = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? normalizeLegacyFieldTypes(JSON.parse(JSON.stringify(raw)) as Json) : {};
	const rawNodes = Array.isArray(parsed.nodes) ? parsed.nodes as Json[] : [];
	const nodes: IWebWfNode[] = rawNodes.filter(n => n && typeof n === 'object').map((n, idx) => {
		const t = n.type;
		const isCircle = t === 'circle' || t === 'start';
		const isDiamond = t === 'diamond' || t === 'decision';
		const pos = (n.position && typeof n.position === 'object') ? n.position as Json : {};
		return {
			id: String(n.id || `node-${idx}`),
			groupId: n.groupId ? String(n.groupId) : undefined,
			type: isCircle ? 'circle' : isDiamond ? 'diamond' : t === 'rect' ? 'rect' : 'round-rect',
			x: typeof n.x === 'number' ? n.x : numOr(pos.x, 80 + idx * 150),
			y: typeof n.y === 'number' ? n.y : numOr(pos.y, 150),
			width: numOr(n.width, isCircle ? 64 : isDiamond ? 120 : 180),
			height: numOr(n.height, isCircle ? 64 : isDiamond ? 120 : 80),
			label: String(n.label || n.name || n.id || 'Node'),
			description: typeof n.description === 'string' && n.description.trim() ? n.description.trim() : undefined,
			color: strOr(n.color),
			textColor: strOr(n.textColor),
			textAlign: strOr(n.textAlign),
			titleTextAlign: strOr(n.titleTextAlign),
			verticalAlign: strOr(n.verticalAlign),
			isBold: !!n.isBold,
			isItalic: !!n.isItalic,
			isUnderline: !!n.isUnderline,
			isStrikethrough: !!n.isStrikethrough,
			imports: Array.isArray(n.imports) ? n.imports as IWebWfNode['imports'] : undefined,
			outputVariables: Array.isArray(n.outputVariables) ? n.outputVariables as { name?: string }[] : (n.outputVariable && typeof n.outputVariable === 'object' ? [n.outputVariable as { name?: string }] : undefined),
			pipeline: Array.isArray(n.pipeline) ? (n.pipeline as IWebWfStep[]).filter(s => s && typeof s === 'object') : undefined
		};
	});
	const rawLinks = (Array.isArray(parsed.links) ? parsed.links : Array.isArray(parsed.connections) ? parsed.connections : Array.isArray(parsed.edges) ? parsed.edges : []) as Json[];
	const links: IWebWfLink[] = rawLinks.filter(l => l && typeof l === 'object').map((l, idx) => ({
		id: String(l.id || `link-${idx}`),
		from: String(l.from || l.fromNodeId || l.source || ''),
		to: String(l.to || l.toNodeId || l.target || ''),
		fromPort: port(l.fromPort),
		toPort: port(l.toPort),
		style: (l.style === 'arrow-double' || l.style === 'arrow-none' || l.style === 'dashed') ? l.style : 'arrow-single',
		routing: l.routing === 'curved' || l.routing === 'orthogonal' ? l.routing : undefined,
		color: strOr(l.color),
		label: strOr(l.label) ?? strOr(l.condition),
		labelPosition: typeof l.labelPosition === 'number' ? l.labelPosition : undefined,
		labelPositionAuto: l.labelPositionAuto === true || undefined,
		labelWidth: typeof l.labelWidth === 'number' ? l.labelWidth : undefined,
		labelHeight: typeof l.labelHeight === 'number' ? l.labelHeight : undefined,
		waypoints: Array.isArray(l.waypoints) ? (l.waypoints as Json[]).filter(p => p && typeof p.x === 'number' && typeof p.y === 'number').map(p => ({ x: p.x as number, y: p.y as number })) : undefined
	}));
	return { nodes, links, routingMode: parsed.routingMode === 'curved' ? 'curved' : 'orthogonal' };
}

// ---------------------------------------------------------------------------------------------------------------------
// Look of nodes and capsules (the Workflow Editor's capsule themes and entity badge colours)
// ---------------------------------------------------------------------------------------------------------------------

interface ICapsuleTheme { readonly icon: ThemeIcon; readonly color: string; readonly bg: string; readonly border: string; readonly textColor: string }
const CAPSULE_THEMES: Record<string, ICapsuleTheme> = {
	parameters: { icon: Codicon.symbolVariable, color: '#c084fc', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(192, 132, 252, 0.5)', textColor: '#f3e8ff' },
	output: { icon: Codicon.output, color: '#34d399', bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.5)', textColor: '#d1fae5' },
	create_tickets: { icon: Codicon.add, color: '#c084fc', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(192, 132, 252, 0.5)', textColor: '#f3e8ff' },
	run_tickets: { icon: Codicon.playCircle, color: '#a855f7', bg: 'rgba(168, 85, 247, 0.16)', border: 'rgba(168, 85, 247, 0.5)', textColor: '#f3e8ff' },
	get_outputs: { icon: Codicon.signOut, color: '#818cf8', bg: 'rgba(99, 102, 241, 0.16)', border: 'rgba(129, 140, 248, 0.5)', textColor: '#e0e7ff' },
	get_ticket: { icon: Codicon.tag, color: '#60a5fa', bg: 'rgba(59, 130, 246, 0.16)', border: 'rgba(96, 165, 250, 0.5)', textColor: '#dbeafe' },
	get_tickets: { icon: Codicon.search, color: '#60a5fa', bg: 'rgba(59, 130, 246, 0.16)', border: 'rgba(96, 165, 250, 0.5)', textColor: '#dbeafe' },
	display: { icon: Codicon.eye, color: '#f472b6', bg: 'rgba(236, 72, 153, 0.16)', border: 'rgba(244, 114, 182, 0.5)', textColor: '#fce7f3' },
	prompt: { icon: AI_PROMPT_ICON, color: '#2dd4bf', bg: 'rgba(20, 184, 166, 0.16)', border: 'rgba(45, 212, 191, 0.5)', textColor: '#ccfbf1' },
	table: { icon: Codicon.table, color: '#fb923c', bg: 'rgba(249, 115, 22, 0.16)', border: 'rgba(251, 146, 60, 0.5)', textColor: '#ffedd5' },
	browser: { icon: Codicon.globe, color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.16)', border: 'rgba(56, 189, 248, 0.5)', textColor: '#e0f2fe' },
	tts: { icon: Codicon.unmute, color: '#f87171', bg: 'rgba(239, 68, 68, 0.16)', border: 'rgba(248, 113, 113, 0.5)', textColor: '#fee2e2' },
	media_player: { icon: Codicon.deviceCameraVideo, color: '#fbbf24', bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(251, 191, 36, 0.5)', textColor: '#fef3c7' },
	voice_note: { icon: Codicon.mic, color: '#94a3b8', bg: 'rgba(148, 163, 184, 0.14)', border: 'rgba(148, 163, 184, 0.38)', textColor: '#e2e8f0' },
	sub_workflow: { icon: WORKFLOW_ICON, color: '#22d3ee', bg: 'rgba(6, 182, 212, 0.16)', border: 'rgba(34, 211, 238, 0.5)', textColor: '#cffafe' },
	ssh: { icon: Codicon.terminal, color: '#34d399', bg: 'rgba(16, 185, 129, 0.16)', border: 'rgba(52, 211, 153, 0.5)', textColor: '#d1fae5' },
	git: { icon: Codicon.gitMerge, color: '#a3e635', bg: 'rgba(132, 204, 22, 0.16)', border: 'rgba(163, 230, 53, 0.5)', textColor: '#ecfccb' },
	python: { icon: Codicon.python, color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.14)', border: 'rgba(56, 189, 248, 0.45)', textColor: '#e0f2fe' }
};

export function hexToRgba(hex: string | undefined, alpha = 0.12): string {
	if (!hex || !hex.startsWith('#')) { return `rgba(13, 148, 136, ${alpha})`; }
	const c = hex.slice(1);
	if (c.length === 3) {
		return `rgba(${parseInt(c[0] + c[0], 16)}, ${parseInt(c[1] + c[1], 16)}, ${parseInt(c[2] + c[2], 16)}, ${alpha})`;
	}
	if (c.length >= 6) {
		return `rgba(${parseInt(c.slice(0, 2), 16)}, ${parseInt(c.slice(2, 4), 16)}, ${parseInt(c.slice(4, 6), 16)}, ${alpha})`;
	}
	return `rgba(13, 148, 136, ${alpha})`;
}

const NAME_PALETTE = ['#38bdf8', '#a78bfa', '#f472b6', '#34d399', '#fbbf24', '#fb923c', '#2dd4bf', '#f87171', '#818cf8', '#c084fc', '#22d3ee', '#eab308'];
function colorForName(name: string | undefined): string {
	if (!name) { return '#38bdf8'; }
	let hash = 0;
	const s = String(name).trim();
	for (let i = 0; i < s.length; i++) {
		hash = s.charCodeAt(i) + ((hash << 5) - hash);
	}
	return NAME_PALETTE[Math.abs(hash) % NAME_PALETTE.length];
}

/** The Workflow Editor's getEntityBadgeStyle: colour, background and icon of a "run ticket" capsule. */
export function entityBadgeStyle(type?: string): { color: string; bg: string; icon: string } {
	const t = (type || 'task').toLowerCase();
	const sub = getSubWorkflowTicketVisual(t);
	if (sub) {
		return { color: sub.color, bg: hexToRgba(sub.color, 0.18), icon: sub.icon.id };
	}
	const known: Record<string, [string, string, ThemeIcon]> = {
		job: ['#fbbf24', 'rgba(251, 191, 36, 0.18)', Codicon.rocket],
		task: ['#a78bfa', 'rgba(167, 139, 250, 0.18)', Codicon.checklist],
		project: ['#60a5fa', 'rgba(96, 165, 250, 0.18)', Codicon.project],
		workflow: ['#0d9488', 'rgba(13, 148, 136, 0.18)', WORKFLOW_ICON],
		agent: ['#38bdf8', 'rgba(56, 189, 248, 0.18)', Codicon.robot],
		case: ['#f472b6', 'rgba(244, 114, 182, 0.18)', Codicon.beaker],
		issue: ['#ef4444', 'rgba(239, 68, 68, 0.18)', Codicon.bug],
		analysis: ['#34d399', 'rgba(52, 211, 153, 0.18)', Codicon.graph],
		note: ['#00b4d8', 'rgba(0, 180, 216, 0.18)', Codicon.package],
		workspace: ['#38bdf8', 'rgba(56, 189, 248, 0.18)', Codicon.rootFolder]
	};
	const k = known[t];
	if (k) {
		return { color: k[0], bg: k[1], icon: k[2].id };
	}
	const c = colorForName(type || 'custom');
	const lower = (type || '').toLowerCase();
	let icon = Codicon.package;
	if (/url|web|link|site|http/.test(lower)) {
		icon = Codicon.globe;
	} else if (/data|table|db|sql/.test(lower)) {
		icon = Codicon.database;
	} else if (/jd|position|career|hire/.test(lower)) {
		icon = Codicon.briefcase;
	}
	return { color: c, bg: hexToRgba(c, 0.18), icon: icon.id };
}

function componentVarName(comp: Json): string {
	return typeof comp.outputVariableName === 'string' && comp.outputVariableName ? comp.outputVariableName : generateSmartPythonVarName(String(comp.label || comp.id || ''), String(comp.type || ''));
}

/** The capsule text of a component step (the Workflow Editor's _formatNodeComponentSummary, short form). */
export function componentSummary(comp: Json): string {
	const type = String(comp.type || '');
	const title = String(comp.label || '').trim() || type;
	const v = type !== 'parameters' && type !== 'output' && type !== 'display' ? componentVarName(comp) : '';
	switch (type) {
		case 'parameters': {
			const params = Array.isArray(comp.parameters) ? comp.parameters as Json[] : [];
			if (!params.length) { return 'Inputs: (click to add parameters)'; }
			return `Inputs (${params.length}): ${params.map(p => (p.defaultValue !== undefined && p.defaultValue !== null && String(p.defaultValue).trim() !== '') ? `${p.name}=${p.defaultValue}` : `${p.name} (required)`).join(', ')}`;
		}
		case 'output': {
			const specs = (Array.isArray(comp.outputSpecs) ? comp.outputSpecs as Json[] : []).filter(s => s && s.enabled !== false);
			if (!specs.length) { return 'Output: (click to configure outputs)'; }
			return `Output (${specs.length}): ${specs.map(s => { const k = String(s.name || s.label || s.varName || s.fieldKey || ''); const val = String(s.sourceExpression || s.value || ''); return val ? `${k}=${val}` : k; }).join(', ')}`;
		}
		case 'prompt': return `${v} = ${title} (AI Prompt)`;
		case 'table': return `${v} = ${String(comp.tableDbTableName || comp.tableName || comp.label || '').trim() || 'Data Table'} (Data Table)`;
		case 'browser': return `${v} = ${title} (Browser)`;
		case 'tts': return `${v} = ${title} (O2 TTS)`;
		case 'media_player': return `${v} = ${comp.mediaFileName || title} (MP3 / MP4 Player)`;
		case 'voice_note': { const n = Array.isArray(comp.voiceClips) ? comp.voiceClips.length : 0; return `${v} = ${title} (${n} Voice Clip${n === 1 ? '' : 's'})`; }
		case 'sub_workflow': return `${v} = ${comp.subWorkflowName || title} (Sub-Workflow)`;
		case 'ssh': return `${v} = ${comp.sshHost ? `${comp.sshUser ? `${comp.sshUser}@` : ''}${comp.sshHost}` : title} (SSH Terminal)`;
		case 'http_request': return `${v} = [${comp.httpMethod || 'GET'}] ${comp.httpUrl || title} (HTTP Request)`;
		case 'git': return `${v} = ${title} (git ${comp.gitCommand || 'status'})`;
		case 'shell': return `${v} = ${title} (${comp.shellType || 'shell'} script)`;
		case 'python': return `${v} = ${title} (Python Script)`;
		case 'display': return `DISPLAY(${title})`;
		case 'create_tickets': return `${v} = CREATE_TICKETS(ticket_type=${JSON.stringify(String(comp.wfTicketType || ''))})`;
		case 'run_tickets': return `${v} = RUN_TICKETS(ticket=${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_outputs': return `${v} = GET_OUTPUTS(ticket=${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_ticket': return `${v} = GET_TICKET(${JSON.stringify(String(comp.wfTicketTarget || ''))})`;
		case 'get_tickets': return `${v} = GET_TICKETS()`;
		default: return v ? `${v} = ${title} (${type})` : `${title} (${type})`;
	}
}

const TICKET_ID = /^[A-Za-z][A-Za-z0-9]*-\d{4,}$/;

/** What the website draws for one capsule of a node. */
export interface IWebWfCapsule {
	readonly kind: 'ticket' | 'component' | 'python' | 'variable';
	readonly icon: string;
	readonly text: string;
	/** a ticket capsule's parameters, drawn after its name */
	readonly param?: string;
	readonly color: string;
	readonly bg?: string;
	readonly border?: string;
	readonly text_color?: string;
	readonly component_type?: string;
	readonly ticket_type?: string;
	readonly failed?: boolean;
	readonly disabled?: boolean;
	/** UI-126: the capsule's state in the node's latest pass (same as the desktop canvas); absent: normal look. */
	readonly run_state?: CapsuleRunStatus;
	/** codicon id of the run state icon (none for `not_run`) */
	readonly run_icon?: string;
	/** plain English tooltip of the run state (sentence first, raw error below; masked) */
	readonly run_title?: string;
}

export interface IWebWfRunState {
	readonly status: string;
	readonly started_at?: number;
	readonly completed_at?: number;
	readonly duration_ms?: number;
	readonly output?: string;
	readonly error?: string;
	readonly failed_step?: string;
	readonly from_run?: number;
}

interface INodeStateInput {
	status?: string;
	startedAt?: number;
	completedAt?: number;
	durationMs?: number;
	output?: unknown;
	error?: string;
	failedStepIndex?: number;
	failedStepId?: string;
	failedStepError?: string;
	failedStage?: string;
	stepStates?: Record<number, IWorkflowStepRunState | undefined>;
	carriedOverFromRunId?: string;
	carriedOverFromRunNumber?: number;
}

/** The current / last run of the workflow (the canvas shows its node and link states). */
export interface IWorkflowRunInput {
	readonly runNumber?: number;
	readonly status?: string;
	readonly startedAt?: number;
	readonly completedAt?: number;
	readonly nodeStates?: Record<string, INodeStateInput | undefined>;
	readonly linkStates?: Record<string, { status?: string } | undefined>;
	/** UI-159: the run's log lines (the Workflow Editor's Execution Logs); getWorkflowNode sends a node's own lines. */
	readonly logs?: readonly { readonly timestamp?: number; readonly level?: string; readonly nodeId?: string; readonly message?: string }[];
}

const LIVE_RUN = new Set(['running', 'waiting_human', 'paused']);
const VALID_MARKER_COLORS = new Set(['ffffff', '0d9488', '38bdf8', '7c3aed', 'facc15', 'f43f5e']);
const OUTPUT_MAX = 2000;
const SETTING_MAX = 300;
const SETTINGS_MAX = 14;
/** component keys that are bulky, internal or only meaningful on the computer */
const SKIP_SETTING = /^(id|type|required|voiceClips|audio.*|.*Uri|.*Path|.*Base64|.*Blob|capsuleWidth|outputVariableManual|lastExecution.*|lastStartedAt|lastExecutedAt|lastAiAgentRun)$/;
/**
 * UI-159: getWorkflowNode sends the node's texts whole (the web's Copy buttons copy them complete); only a text far
 * longer than any real error, output or log is cut, with a sentence saying so (the relay takes at most 5 MB a message).
 */
const FULL_TEXT_MAX = 400_000;
/** UI-159: the node's newest log lines sent (older ones are counted, not sent). */
const NODE_LOG_LINES_MAX = 1500;

function cut(text: string, max: number): string {
	return text.length > max ? `${text.slice(0, max)}…` : text;
}

function valueText(v: unknown): string {
	if (v === undefined) { return ''; }
	if (typeof v === 'string') { return v; }
	try {
		return JSON.stringify(v, null, 1) ?? String(v);
	} catch {
		return String(v);
	}
}

function stepSettings(step: IWebWfStep, mask: (t: string) => string): { name: string; value: string }[] {
	const out: { name: string; value: string }[] = [];
	if (step.component) {
		const masked = maskCardValueObjectForAi(step.component as Json) as Json;
		for (const [k, v] of Object.entries(masked)) {
			if (out.length >= SETTINGS_MAX || SKIP_SETTING.test(k) || v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) {
				continue;
			}
			if (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v as object).length) {
				continue;
			}
			out.push({ name: k, value: cut(mask(valueText(v)), SETTING_MAX) });
		}
	} else if (step.type === 'run_ticket') {
		out.push({ name: 'ticket', value: mask(String(step.ticketName || '')) });
		if (step.ticketType) { out.push({ name: 'ticketType', value: step.ticketType }); }
		if (step.parameters) { out.push({ name: 'parameters', value: cut(mask(step.parameters), SETTING_MAX) }); }
	} else {
		if (step.expression) { out.push({ name: 'expression', value: cut(mask(step.expression), SETTING_MAX * 3) }); }
		if (step.targetVariable) { out.push({ name: 'targetVariable', value: mask(step.targetVariable) }); }
	}
	return out;
}

const STEP_KIND_LABEL: Record<string, string> = { ticket: 'Run Ticket', python: 'Python Step', variable: 'Variable', component: 'Component' };

/**
 * The canvas for the website: nodes (box, capsules, run state, read-only details) and connection lines (path, marker,
 * colour, condition label), in the same canvas coordinates the desktop uses. `mask` hides secrets in all free text;
 * `run` is the workflow's current or last run (the one the canvas shows).
 */
export function workflowForWeb(data: IWebWfData, run: IWorkflowRunInput | undefined, mask: (text: string) => string): Json {
	const live = !!run && LIVE_RUN.has(String(run.status || ''));
	const byId = new Map(data.nodes.map(n => [n.id, n]));
	const knownVars = new Set<string>();
	for (const n of data.nodes) {
		for (const v of n.outputVariables ?? []) {
			if (v?.name) { knownVars.add(String(v.name).replace(/^@/, '')); }
		}
		for (const s of n.pipeline ?? []) {
			if (s.component && s.component.type !== 'parameters' && s.component.type !== 'output' && s.component.type !== 'display') {
				knownVars.add(componentVarName(s.component));
			}
			if (s.targetVariable) { knownVars.add(s.targetVariable.replace(/^@/, '')); }
		}
		for (const imp of n.imports ?? []) {
			if (imp?.name) { knownVars.add(String(imp.name).replace(/[^a-zA-Z0-9_]/g, '_')); }
		}
	}

	const nodes = data.nodes.map(node => {
		const st = run?.nodeStates?.[node.id];
		let status: string | undefined;
		if (st?.status === 'running') {
			status = live ? 'running' : undefined;
		} else if (st?.status === 'waiting_human') {
			status = live ? 'waiting_human' : undefined;
		} else if (st?.status === 'success' || st?.status === 'failed') {
			status = st.status;
		}
		const visible = (node.pipeline ?? []).map((step, index) => ({ step, index })).filter(({ step }) => !(step.component?.type === 'voice_note' && !step.component.voiceRunInFlow));
		const capsules: IWebWfCapsule[] = [];
		const components: Json[] = [];
		const openTickets: { ticket_id: string; label: string; kind: string }[] = [];
		visible.forEach(({ step, index }) => {
			// UI-126: the same capsule state as the desktop canvas, by pipeline index (it used to compare the failed
			// step index with the 1-based step number and mark the capsule after the failed one)
			const runView = resolveCapsuleRunState(run ? { status: String(run.status || '') } : undefined, st, index, step.id);
			const failed = runView?.status === 'failed';
			const runFields = runView ? { run_state: runView.status, ...(runView.icon ? { run_icon: runView.icon } : {}), run_title: cut(mask(`Step ${index + 1}: ${runView.tooltip}`), OUTPUT_MAX) } : {};
			let cap: IWebWfCapsule | undefined;
			if (step.type === 'run_ticket' && step.ticketName) {
				const s = entityBadgeStyle(step.ticketType);
				cap = { kind: 'ticket', icon: s.icon, text: mask(step.ticketName), param: step.parameters?.trim() ? mask(step.parameters.trim()) : undefined, color: s.color, bg: s.bg, border: `1px solid ${s.color}44`, ticket_type: step.ticketType };
				if (TICKET_ID.test(step.ticketName)) {
					openTickets.push({ ticket_id: step.ticketName, label: `Open ticket ${step.ticketName}`, kind: 'ticket' });
				}
			} else if (step.type === 'call_function' || step.type === 'set_variable' || step.type === 'component' || step.component || step.expression) {
				const comp = step.component;
				const theme = comp ? CAPSULE_THEMES[String(comp.type)] : undefined;
				let text: string;
				if (comp) {
					text = componentSummary(comp);
				} else {
					const cleanVar = step.targetVariable?.replace(/^@/, '');
					text = step.expression || (cleanVar && step.functionName && step.functionName !== 'PYTHON' ? `${cleanVar} = ${step.functionName}()` : 'Python Step');
					if (step.type === 'set_variable' && cleanVar && !/^[a-zA-Z_][a-zA-Z0-9_]*\s*(?::\s*[^=]+)?(?:\+|-|\*|\/)?=(?!=)/.test(text.trim())) {
						text = `${cleanVar} = ${text.trim()}`;
					}
				}
				text = text.replace(/(^|[^a-zA-Z0-9_])@([a-zA-Z_][a-zA-Z0-9_]*)/g, '$1$2');
				const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
				let shown = lines[0] || text;
				if (lines.length > 1) { shown = `${shown} (+${lines.length - 1} lines)`; }
				shown = cut(shown, 240);
				const builtin = /\b(RUN_TICKETS|CREATE_TICKETS|GET_TICKET|GET_TICKETS|GET_OUTPUTS|DISPLAY|PRINT|GET_PRIMITIVES_CATALOG)\s*\(/.test(text);
				const control = /^(?:for|while|if|elif|else|def|async\s+def|class|try|with|return|raise|import|from)\b/.test(text.trim());
				const isVar = !comp && !builtin && !control && (step.type === 'set_variable' || /^[a-zA-Z_][a-zA-Z0-9_]*(?:\s*,\s*[a-zA-Z_][a-zA-Z0-9_]*)*\s*(?::\s*[^=]+)?(?:\+|-|\*|\/)?=(?!=)/.test(text.trim()));
				cap = theme
					? { kind: 'component', icon: theme.icon.id, text: mask(shown), color: theme.color, bg: theme.bg, border: theme.border, text_color: theme.textColor, component_type: String(comp!.type) }
					: comp
						? { kind: 'component', icon: Codicon.python.id, text: mask(shown), color: '#c084fc', component_type: String(comp.type) }
						: isVar
							? { kind: 'variable', icon: Codicon.python.id, text: mask(shown), color: '#38bdf8', bg: 'rgba(14, 165, 233, 0.14)', border: 'rgba(56, 189, 248, 0.45)', text_color: '#bae6fd' }
							: { kind: 'python', icon: Codicon.python.id, text: mask(shown), color: '#c084fc' };
				if (comp?.type === 'sub_workflow') {
					const swId = String(comp.subWorkflowId || '');
					if (TICKET_ID.test(swId)) {
						openTickets.push({ ticket_id: swId, label: `Open sub-workflow ${swId}`, kind: 'sub_workflow' });
					}
				}
			}
			if (cap) {
				capsules.push({ ...cap, ...(failed ? { failed: true } : {}), ...(step.disabled ? { disabled: true } : {}), ...runFields });
				components.push({
					step_index: index,
					kind: cap.kind,
					kind_label: comp_label(cap, step),
					title: mask(String(step.component?.label || step.label || step.ticketName || cap.text)),
					icon: cap.icon,
					color: cap.color,
					...(step.disabled ? { disabled: true } : {}),
					...(failed ? { failed: true } : {}),
					...runFields,
					settings: stepSettings(step, mask)
				});
			}
		});
		if (!visible.length) {
			for (const imp of node.imports ?? []) {
				if (!imp?.name) { continue; }
				const s = entityBadgeStyle(imp.type);
				capsules.push({ kind: 'ticket', icon: s.icon, text: mask(imp.name), param: imp.parameters?.trim() ? mask(imp.parameters.trim()) : undefined, color: s.color, bg: s.bg, border: `1px solid ${s.color}44`, ticket_type: imp.type });
				if (TICKET_ID.test(imp.name)) {
					openTickets.push({ ticket_id: imp.name, label: `Open ticket ${imp.name}`, kind: 'ticket' });
				}
			}
		}
		const runState: IWebWfRunState | undefined = st && st.status && st.status !== 'pending' ? {
			status: status ?? (st.status === 'running' || st.status === 'waiting_human' ? 'interrupted' : st.status),
			started_at: st.startedAt,
			completed_at: st.completedAt,
			duration_ms: st.durationMs,
			output: st.output !== undefined ? cut(mask(valueText(st.output)), OUTPUT_MAX) : undefined,
			error: st.error ? cut(mask(st.error), OUTPUT_MAX) : undefined,
			failed_step: st.failedStepIndex !== undefined ? `Step #${st.failedStepIndex + 1}` : st.failedStage ? mask(st.failedStage) : undefined,
			from_run: st.carriedOverFromRunId ? (st.carriedOverFromRunNumber ?? 0) : undefined
		} : undefined;
		const failedBadge = status === 'failed' ? (st?.error && /condition/i.test(st.error) ? '[!] Condition Error [View Log]' : `[X] Failed${st?.failedStepIndex !== undefined ? ` (Step #${st.failedStepIndex + 1})` : st?.failedStage ? ` (${mask(st.failedStage)})` : ''} [View Log]`) : undefined;
		const label = node.label.length > 80 || node.label.startsWith('#') || node.label.startsWith('+ content') || node.label.includes('URL: https://') ? `${node.label.substring(0, 77)}...` : node.label;
		return clean({
			id: node.id,
			label: mask(label),
			full_label: mask(node.label),
			// CI-144: the step's description under the title (aligned like the desktop: the node's text alignment)
			description: node.description ? mask(node.description) : undefined,
			description_align: node.description ? (node.textAlign || 'center') : undefined,
			type: node.type,
			x: node.x, y: node.y, width: node.width, height: node.height,
			group_id: node.groupId,
			color: node.color,
			fill: node.type === 'diamond' ? (node.color ? hexToRgba(node.color, 0.12) : 'rgba(13, 148, 136, 0.12)') : node.color ? hexToRgba(node.color, 0.12) : undefined,
			stroke: node.type === 'diamond' ? (node.color || '#0d9488') : undefined,
			text_color: node.textColor,
			title_align: node.titleTextAlign || 'center',
			vertical_align: node.verticalAlign || (visible.length ? 'top' : 'center'),
			bold: node.isBold || undefined,
			italic: node.isItalic || undefined,
			text_decoration: [node.isUnderline ? 'underline' : '', node.isStrikethrough ? 'line-through' : ''].filter(Boolean).join(' ') || undefined,
			step_count: visible.length,
			capsules,
			status,
			carried_over_from_run: st?.carriedOverFromRunId && st.status !== 'running' ? (st.carriedOverFromRunNumber ?? 0) : undefined,
			failed_badge: failedBadge,
			failed_title: status === 'failed' ? (st?.error ? mask(st.error) : 'Click to view execution error log') : undefined,
			is_start: node.type === 'circle' && /^start$/i.test(node.label.trim()) || node.id === 'start' || undefined,
			is_end: node.type === 'circle' && /^end$/i.test(node.label.trim()) || node.id === 'end' || undefined,
			details: {
				kind_label: node.type === 'circle' ? 'Start / End (circle)' : node.type === 'diamond' ? 'Decision (diamond)' : node.type === 'rect' ? 'Step (rectangle)' : 'Step (rounded box)',
				components,
				run: runState
			},
			open_tickets: openTickets.length ? openTickets : undefined
		});
	});

	// UI-118: condition labels sit where the desktop canvas puts them (off nodes and off each other)
	const linkStatus = (link: { id: string; from: string; to: string }) => (run?.linkStates?.[link.id] || run?.linkStates?.[`${link.from}->${link.to}`])?.status;
	// UI-119: lines that would pass through a node go around it, as on the desktop canvas
	const routes = routeLinks(data.nodes, data.links, { routing: l => l.routing || data.routingMode || 'orthogonal' });
	const labelPlaces: Map<string, IPlacedLinkLabel> = placeLinkLabels(data.nodes, data.links, { routing: l => l.routing || data.routingMode || 'orthogonal', status: linkStatus, routes });
	const edges = data.links.map(link => {
		const a = byId.get(link.from);
		const b = byId.get(link.to);
		if (!a || !b) { return undefined; }
		const closest = closestPorts(a, b);
		const fromPort = link.fromPort || closest.fromPort;
		const toPort = link.toPort || closest.toPort;
		const s = portCoords(a, fromPort);
		const e = portCoords(b, toPort);
		let x1 = s.x, y1 = s.y, x2 = e.x, y2 = e.y;
		const waypoints = effectiveWaypoints(link, routes);
		const routedAround = waypoints !== undefined && waypoints !== link.waypoints;
		if (!routedAround && ((fromPort === 'right' && toPort === 'left') || (fromPort === 'left' && toPort === 'right')) && Math.abs(y1 - y2) <= 12) { y2 = y1; }
		if (!routedAround && ((fromPort === 'top' && toPort === 'bottom') || (fromPort === 'bottom' && toPort === 'top')) && Math.abs(x1 - x2) <= 12) { x2 = x1; }
		const endArrow = link.style === 'arrow-single' || link.style === 'arrow-double';
		if (link.style === 'arrow-double') {
			if (fromPort === 'right') { x1 += 8; } else if (fromPort === 'left') { x1 -= 8; } else if (fromPort === 'bottom') { y1 += 8; } else { y1 -= 8; }
		}
		if (endArrow) {
			if (toPort === 'left') { x2 -= 8; } else if (toPort === 'right') { x2 += 8; } else if (toPort === 'top') { y2 -= 8; } else { y2 += 8; }
		}
		const ls = run?.linkStates?.[link.id] || run?.linkStates?.[`${link.from}->${link.to}`];
		const lstatus = ls?.status === 'passed' || ls?.status === 'error' || ls?.status === 'rejected' ? ls.status : undefined;
		let hex = (link.color || '#0d9488').toLowerCase();
		if (lstatus === 'error') { hex = '#ef4444'; } else if (lstatus === 'passed') { hex = '#10b981'; }
		let marker = VALID_MARKER_COLORS.has(hex.replace('#', '')) ? `arrow-${hex.replace('#', '')}` : 'arrow';
		if (lstatus === 'error') { marker = 'arrow-f43f5e'; } else if (lstatus === 'passed') { marker = 'arrow-0d9488'; }
		const mode = link.routing || data.routingMode || 'orthogonal';
		const d = linkPathData(x1, y1, fromPort, x2, y2, toPort, mode, waypoints);
		let label: Json | undefined;
		if (link.label) {
			const pt = labelPlaces.get(link.id) ?? { x: 0, y: 0 };
			const dist = Math.hypot(e.x - s.x, e.y - s.y);
			const text = mask(link.label);
			label = clean({
				text,
				x: pt.x, y: pt.y,
				max_width: typeof link.labelWidth === 'number' ? undefined : Math.max(220, Math.min(360, Math.round(dist * 0.9))),
				width: link.labelWidth,
				height: link.labelHeight,
				parts: labelParts(text, knownVars)
			});
		}
		return clean({
			id: link.id,
			from: link.from,
			to: link.to,
			d,
			stroke: hex,
			stroke_width: lstatus === 'error' ? '2.5px' : lstatus === 'passed' ? '2px' : undefined,
			dashed: link.style === 'dashed' || undefined,
			marker_start: link.style === 'arrow-double' ? marker : undefined,
			marker_end: link.style === 'arrow-none' ? undefined : marker,
			status: lstatus,
			label
		});
	}).filter(Boolean);

	let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
	for (const n of data.nodes) {
		minX = Math.min(minX, n.x); minY = Math.min(minY, n.y);
		maxX = Math.max(maxX, n.x + n.width); maxY = Math.max(maxY, n.y + n.height);
	}
	return {
		routing_mode: data.routingMode,
		nodes,
		edges,
		bounds: data.nodes.length ? { min_x: minX, min_y: minY, max_x: maxX, max_y: maxY } : null,
		run: run ? clean({ run_number: run.runNumber, status: run.status, live, started_at: run.startedAt, completed_at: run.completedAt }) : null
	};
}

/** UI-159: a whole text for the web, cut only past FULL_TEXT_MAX (then it says how much was left out). */
export function fullTextForWeb(text: string, max = FULL_TEXT_MAX): string {
	return text.length > max ? `${text.slice(0, max)}\n\n[Cut here: ${text.length - max} more characters are on the computer.]` : text;
}

/**
 * UI-159 (ANYAG-0785): everything the website's node panel shows for ONE node, complete, so its Copy buttons copy the
 * whole text: the node (name, type, ID), its last run (status, times, the error as a plain sentence plus the original
 * error, the output), each card with its last output (the desktop node editor's Output area: status, when / how long,
 * value, error, run log; componentOutputModel.ts) and the node's lines of the run log (the Workflow Editor's Execution
 * Logs). Read only; every text masked with `mask`. Undefined when the canvas has no node with this ID.
 */
export function workflowNodeForWeb(data: IWebWfData, run: IWorkflowRunInput | undefined, nodeId: string, mask: (text: string) => string): Json | undefined {
	const node = data.nodes.find(n => n.id === nodeId);
	if (!node) {
		return undefined;
	}
	const canvas = workflowForWeb({ ...data, links: [] }, run, mask).nodes as Json[];
	const drawn = canvas.find(n => n.id === nodeId) as Json & { details: { kind_label: string; components: Json[]; run?: IWebWfRunState } };
	const st = run?.nodeStates?.[nodeId];
	const full = (text: string) => fullTextForWeb(mask(text));
	const pipeline = node.pipeline ?? [];
	const cards = drawn.details.components.map(c => {
		const index = Number(c.step_index);
		const step = pipeline[index] ?? {};
		const comp = (step.component ?? {}) as Json;
		const ss = st?.stepStates?.[index];
		const stepState = ss && (!ss.stepId || !step.id || ss.stepId === step.id) ? ss : undefined;
		const has = (k: string) => comp[k] !== undefined && comp[k] !== null && comp[k] !== '';
		const stepStatus = stepState?.status === 'ignored' ? 'failed' : stepState?.status;
		const model = buildComponentOutputModel({
			lastExecutionStatus: has('lastExecutionStatus') ? String(comp.lastExecutionStatus) : (stepStatus === 'success' || stepStatus === 'failed' || stepStatus === 'skipped' ? stepStatus : undefined),
			lastExecutionOutput: comp.lastExecutionOutput,
			lastExecutionLog: has('lastExecutionLog') ? comp.lastExecutionLog : (stepState?.status === 'ignored' && stepState.error ? `[Failed (ignored)]: ${stepState.error}` : undefined),
			lastExecutionDurationMs: comp.lastExecutionDurationMs ?? (stepState?.startedAt && stepState.completedAt ? stepState.completedAt - stepState.startedAt : undefined),
			lastStartedAt: comp.lastStartedAt,
			lastExecutedAt: comp.lastExecutedAt,
			error: stepState?.status === 'failed' && stepState.error ? stepState.error : undefined
		}, 'node');
		const type = typeof comp.type === 'string' ? comp.type : '';
		return clean({
			id: String(step.id ?? comp.id ?? `step-${index}`),
			step: index + 1,
			title: c.title,
			kind: c.kind,
			kind_label: c.kind_label,
			type: type || undefined,
			icon: c.icon,
			color: c.color,
			variable: type && type !== 'parameters' && type !== 'output' && type !== 'display' ? componentVarName(comp) : (step.targetVariable ? step.targetVariable.replace(/^@/, '') : undefined),
			disabled: c.disabled,
			state: model.state,
			status_label: model.statusLabel,
			meta: model.meta || undefined,
			value: model.valueText ? full(model.valueText) : undefined,
			value_is_json: model.valueIsJson || undefined,
			error_sentence: model.errorSentence ? mask(model.errorSentence) : undefined,
			original_error: model.originalError ? full(model.originalError) : undefined,
			log: model.logText && model.logText !== model.valueText ? full(model.logText) : undefined,
			empty_hint: model.emptyHint,
			settings: c.settings
		});
	});
	const r = drawn.details.run;
	const rawError = st?.error ? String(st.error) : '';
	const explained = rawError ? explainComponentError(rawError) : undefined;
	const allLines = (run?.logs ?? []).filter(l => l && l.nodeId === nodeId);
	const lines = allLines.slice(-NODE_LOG_LINES_MAX).map(l => clean({ time: typeof l.timestamp === 'number' ? l.timestamp : undefined, level: String(l.level || 'info'), message: full(String(l.message ?? '')) }));
	return clean({
		node_id: node.id,
		label: mask(node.label),
		kind_label: drawn.details.kind_label,
		description: node.description ? mask(node.description) : undefined,
		run: r ? clean({
			...r,
			output: st?.output !== undefined ? full(valueText(st.output)) : undefined,
			error: rawError ? full(rawError) : undefined,
			error_sentence: explained ? mask(explained.sentence.replace(/^This component failed/, 'This node failed')) : undefined,
			original_error: explained?.original ? full(explained.original) : undefined
		}) : undefined,
		run_number: run?.runNumber,
		cards,
		log_lines: lines,
		log_lines_left_out: allLines.length > lines.length ? allLines.length - lines.length : undefined,
		open_tickets: drawn.open_tickets
	});
}

function comp_label(cap: IWebWfCapsule, step: IWebWfStep): string {
	if (cap.kind === 'component' && step.component?.type) {
		return String(step.component.type) === 'sub_workflow' ? 'Sub-Workflow' : `Component: ${String(step.component.type)}`;
	}
	return STEP_KIND_LABEL[cap.kind] || cap.kind;
}

/** A condition label as the canvas draws it: text with chips for `@var` and known variables. */
export function labelParts(label: string, knownVars: ReadonlySet<string>): ({ text: string } | { var: string; undefined?: true })[] {
	const out: ({ text: string } | { var: string; undefined?: true })[] = [];
	for (const tok of label.split(/(\s+|==|!=|<=|>=|<|>)/)) {
		if (!tok) { continue; }
		const hasAt = tok.startsWith('@');
		const name = hasAt ? tok.slice(1) : knownVars.has(tok) ? tok : undefined;
		if (name && (hasAt || knownVars.has(name))) {
			out.push(knownVars.has(name) ? { var: name } : { var: name, undefined: true });
		} else {
			const lastText = (out[out.length - 1] as { text?: string } | undefined)?.text;
			if (typeof lastText === 'string') {
				out[out.length - 1] = { text: lastText + tok };
			} else {
				out.push({ text: tok });
			}
		}
	}
	return out;
}

function clean<T extends Json>(o: T): T {
	for (const k of Object.keys(o)) {
		if (o[k] === undefined) {
			delete o[k];
		}
	}
	return o;
}

const LOCAL_PATH = /(?:file:\/\/)?(?:\/(?:Users|home|private|var|tmp|Volumes|opt|root)\/|[A-Za-z]:\\(?:Users|Documents and Settings)\\)[^\s"'`,;)\]}]*/g;

/**
 * Text for the website without local paths: the workspace folder (as a path or a file link) becomes `.`, any other
 * absolute path on the computer becomes `<local path>`.
 */
export function stripLocalPaths(text: string, roots: readonly string[]): string {
	if (!text) {
		return text;
	}
	let out = text;
	for (const r of roots.filter(Boolean).sort((a, b) => b.length - a.length)) {
		out = out.split(r).join('.');
	}
	return out.replace(LOCAL_PATH, '<local path>');
}
