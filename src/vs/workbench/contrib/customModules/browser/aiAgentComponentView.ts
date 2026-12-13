/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { AGENT_EFFORTS, AgentEffort, describeStopReason } from '../../aiAgent/common/agentLoop.js';
import { isEffortKnownUnsupported } from '../../aiAgent/common/agentEffort.js';
import { AI_AGENT_DEFAULTS, AI_AGENT_LIMITS, AiAgentConfigKey, AiAgentScope, formatRunStatusLine, formatTokens, IAiAgentConfig, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../aiAgent/common/aiAgentConfig.js';
import { AI_AGENT_TOOL_GROUPS, AiAgentToolGroupId } from '../../aiAgent/common/aiAgentToolGroups.js';
import { AI_AGENT_CHANGE_GROUPS, AiAgentChangeKind, IAiAgentChange } from '../../aiAgent/common/aiAgentChanges.js';
import { accButton, accPill } from './componentCardStyles.js';

/*
 * CI-140: DOM of the AI Agent component, shared by the template designer and the ticket card:
 * - the settings form (goal, rules, cards to show, model, thinking strength, tools, change scope, limits, answer
 *   format);
 * - the run view (status line, notices, what it changed (CI-141: from the successful tool calls, each item opens what
 *   it names), the steps (collapsed, expandable), the final answer with Copy).
 * Plain-language labels, codicons only, text buttons for the less known actions.
 */

const INPUT_STYLE = 'width: 100%; box-sizing: border-box; padding: 5px 8px; font-size: 12px; font-family: inherit; border-radius: 4px; border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-input-background); color: var(--vscode-input-foreground);';
const LABEL_STYLE = 'font-size: 11px; font-weight: 600; opacity: 0.85;';
const HINT_STYLE = 'font-size: 11px; opacity: 0.7; line-height: 1.4;';
const MONO = 'font-family: var(--monaco-monospace-font, var(--vscode-editor-font-family, monospace));';

export const AI_AGENT_SETTINGS_TITLE = 'AI agent component settings';

const EFFORT_LABELS: Readonly<Record<AgentEffort, string>> = { default: 'Model default', low: 'Low', medium: 'Medium', high: 'High' };
const SCOPE_LABELS: Readonly<Record<AiAgentScope, string>> = { ticket: 'This ticket', children: 'This ticket and its children', workspace: 'Whole workspace' };

/** A credential the model picker offers (no key: the picker never sees secrets). */
export interface IAiAgentModelChoice {
	readonly credentialId: string;
	readonly name: string;
	readonly providerId: string;
	readonly models: readonly string[];
}

export interface IAiAgentConfigFormOptions {
	/** Template values shown as placeholders / defaults on a ticket. */
	readonly fallback?: IAiAgentConfig;
	readonly readOnly?: boolean;
	/** Titles of the cards before this one (for "Show it these cards"). */
	readonly cardChoices?: readonly string[];
	readonly modelChoices?: readonly IAiAgentModelChoice[];
	/** Shown for "Model default" in the model picker, e.g. "Default model (gpt-5.5)". */
	readonly defaultModelLabel?: string;
}

function field(parent: HTMLElement, label: string, hint?: string): HTMLElement {
	const box = append(parent, $('div.ai-agent-field', { style: 'display: flex; flex-direction: column; gap: 3px;' }));
	append(box, $('label', { style: LABEL_STYLE }, label));
	if (hint) {
		append(box, $('div', { style: HINT_STYLE }, hint));
	}
	return box;
}

/** Renders the settings form; `onChange` gets the new settings and the changed key after every edit. */
export function renderAiAgentConfigForm(parent: HTMLElement, initial: IAiAgentConfig, onChange: (config: IAiAgentConfig, changed: AiAgentConfigKey) => void, options: IAiAgentConfigFormOptions = {}): void {
	const config: IAiAgentConfig = { ...initial };
	const fb = options.fallback ?? {};
	const ro = !!options.readOnly;
	const root = append(parent, $('div.ai-agent-config-form', { style: 'display: flex; flex-direction: column; gap: 10px;' }));
	const emit = (key: AiAgentConfigKey) => onChange({ ...config }, key);

	// 1. Goal
	const goalBox = field(root, 'Goal');
	const goal = append(goalBox, $('textarea.ai-agent-goal-input', { rows: '4', spellcheck: 'true', style: `${INPUT_STYLE} resize: vertical; line-height: 1.45;` })) as HTMLTextAreaElement;
	goal.value = config.agentGoal ?? '';
	goal.placeholder = fb.agentGoal ? `${fb.agentGoal}\n(template)` : 'What should the agent do? Say when it is done. You can use {variables}.';
	goal.readOnly = ro;
	goal.oninput = () => { config.agentGoal = goal.value; emit('agentGoal'); };

	// 2. Rules
	const rulesBox = field(root, 'Rules (optional)');
	const rules = append(rulesBox, $('textarea.ai-agent-rules-input', { rows: '2', style: `${INPUT_STYLE} resize: vertical; line-height: 1.45;` })) as HTMLTextAreaElement;
	rules.value = config.agentInstructions ?? '';
	rules.placeholder = fb.agentInstructions ? `${fb.agentInstructions} (template)` : 'How it should work, e.g. "Only look at tickets with status In Progress."';
	rules.readOnly = ro;
	rules.oninput = () => { config.agentInstructions = rules.value; emit('agentInstructions'); };

	// 3. Show it these cards
	const cardsBox = field(root, 'Show it these cards', 'Their current values are given to it with the goal (secrets hidden).');
	const cardList = append(cardsBox, $('div.ai-agent-context-cards', { style: 'display: flex; flex-wrap: wrap; gap: 4px 12px;' }));
	const chosenCards = () => config.agentContextCards ?? fb.agentContextCards ?? [];
	const choices = [...new Set([...(options.cardChoices ?? []), ...chosenCards()])];
	if (choices.length === 0) {
		append(cardList, $('span', { style: HINT_STYLE }, 'No earlier cards.'));
	}
	for (const title of choices) {
		const row = append(cardList, $('label', { style: 'display: inline-flex; align-items: center; gap: 4px; font-size: 12px;' }));
		const cb = append(row, $('input', { type: 'checkbox' })) as HTMLInputElement;
		cb.checked = chosenCards().includes(title);
		cb.disabled = ro;
		cb.setAttribute('data-card', title);
		append(row, $('span', undefined, title));
		cb.onchange = () => {
			const set = new Set(chosenCards());
			if (cb.checked) { set.add(title); } else { set.delete(title); }
			config.agentContextCards = choices.filter(c => set.has(c));
			emit('agentContextCards');
		};
	}

	// 4. Model
	const modelBox = field(root, 'Model');
	const modelRow = append(modelBox, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' }));
	const credSelect = append(modelRow, $('select.ai-agent-credential-select', { style: `${INPUT_STYLE} flex: 1 1 180px; width: auto;`, 'aria-label': 'Provider and credential' })) as HTMLSelectElement;
	append(credSelect, $('option', { value: '' }, fb.targetProvider || fb.targetCredentialId ? `Template setting (${fb.targetProvider || 'credential'})` : (options.defaultModelLabel || 'Default model')));
	for (const c of options.modelChoices ?? []) {
		append(credSelect, $('option', { value: c.credentialId }, `${c.name} (${c.providerId})`));
	}
	const modelInput = append(modelRow, $('input.ai-agent-model-input', { type: 'text', style: `${INPUT_STYLE} flex: 1 1 180px; width: auto;`, 'aria-label': 'Model ID', list: '' })) as HTMLInputElement;
	const datalist = append(modelRow, $('datalist')) as HTMLDataListElement;
	datalist.id = `ai-agent-models-${Math.random().toString(36).slice(2, 9)}`;
	modelInput.setAttribute('list', datalist.id);
	const fillModels = () => {
		clearNode(datalist);
		const choice = (options.modelChoices ?? []).find(c => c.credentialId === credSelect.value);
		for (const m of choice?.models ?? []) {
			append(datalist, $('option', { value: m }));
		}
		modelInput.disabled = ro || !credSelect.value;
		modelInput.placeholder = credSelect.value ? 'Model ID (empty: the first model of this credential)' : (fb.targetModel ? `${fb.targetModel} (template)` : 'Uses the default model');
	};
	credSelect.value = config.targetCredentialId ?? '';
	if (credSelect.value !== (config.targetCredentialId ?? '')) {
		// a credential that no longer exists: keep it visible so the run error is understandable
		append(credSelect, $('option', { value: config.targetCredentialId ?? '' }, `Missing credential (${config.targetCredentialId})`));
		credSelect.value = config.targetCredentialId ?? '';
	}
	modelInput.value = config.targetModel ?? '';
	credSelect.disabled = ro;
	fillModels();
	credSelect.onchange = () => {
		const choice = (options.modelChoices ?? []).find(c => c.credentialId === credSelect.value);
		config.targetCredentialId = credSelect.value || undefined;
		config.targetProvider = choice?.providerId;
		if (!choice) {
			config.targetModel = undefined;
			modelInput.value = '';
		} else if (!modelInput.value || !choice.models.includes(modelInput.value)) {
			config.targetModel = choice.models[0];
			modelInput.value = choice.models[0] ?? '';
		}
		fillModels();
		updateEffort();
		emit('targetCredentialId');
	};
	modelInput.onchange = () => {
		config.targetModel = modelInput.value.trim() || undefined;
		updateEffort();
		emit('targetModel');
	};

	// 5. Thinking strength
	const effortBox = field(root, 'Thinking strength');
	const segment = append(effortBox, $('div.acc-segment.ai-agent-effort', { role: 'group', 'aria-label': 'Thinking strength' }));
	const effortHint = append(effortBox, $('div.ai-agent-effort-hint', { style: HINT_STYLE }));
	const effortButtons = AGENT_EFFORTS.map(e => {
		const b = append(segment, $('button', { type: 'button', 'data-effort': e }, EFFORT_LABELS[e])) as HTMLButtonElement;
		b.onclick = ev => {
			ev.preventDefault();
			if (ro || b.disabled) {
				return;
			}
			config.agentEffort = e;
			updateEffort();
			emit('agentEffort');
		};
		return b;
	});
	function updateEffort(): void {
		const current = config.agentEffort ?? fb.agentEffort ?? AI_AGENT_DEFAULTS.agentEffort;
		const provider = config.targetProvider ?? fb.targetProvider;
		const model = config.targetModel ?? fb.targetModel;
		const unsupported = isEffortKnownUnsupported(provider, model);
		for (const b of effortButtons) {
			const e = b.getAttribute('data-effort') as AgentEffort;
			b.setAttribute('aria-pressed', String(e === current));
			b.disabled = ro || (unsupported && e !== 'default');
		}
		effortHint.textContent = unsupported ? 'This model has no thinking setting.' : 'Higher thinks longer and costs more.';
	}
	updateEffort();

	// 6. Tools it may use + change scope
	const toolsBox = field(root, 'Tools it may use');
	const groups = (): AiAgentToolGroupId[] => [...(config.agentTools ?? fb.agentTools ?? AI_AGENT_DEFAULTS.agentTools)];
	for (const g of AI_AGENT_TOOL_GROUPS) {
		const row = append(toolsBox, $('div.ai-agent-tool-group', { style: 'display: flex; flex-direction: column; gap: 1px; padding: 2px 0;', 'data-group': g.id }));
		const line = append(row, $('label', { style: `display: inline-flex; align-items: center; gap: 6px; font-size: 12px;${g.available ? '' : ' opacity: 0.55;'}` }));
		const cb = append(line, $('input', { type: 'checkbox' })) as HTMLInputElement;
		cb.checked = g.available && groups().includes(g.id);
		cb.disabled = ro || !g.available;
		append(line, $('span', undefined, g.label));
		if (g.changes) {
			append(line, accPill('changes things', 'warning'));
		}
		if (!g.available) {
			append(line, accPill('not available', 'neutral'));
		}
		append(row, $('div', { style: `${HINT_STYLE} padding-left: 20px;` }, g.help));
		cb.onchange = () => {
			const set = new Set(groups());
			if (cb.checked) { set.add(g.id); } else { set.delete(g.id); }
			config.agentTools = AI_AGENT_TOOL_GROUPS.filter(x => set.has(x.id)).map(x => x.id);
			emit('agentTools');
		};
	}
	const scopeBox = field(root, 'It may change', 'Which tickets it may change, delete or run. Templates and workspaces are not tickets: this does not limit them. Reading is not limited. Ticked tools act without asking.');
	const scopeSelect = append(scopeBox, $('select.ai-agent-scope-select', { style: INPUT_STYLE, 'aria-label': 'Change scope' })) as HTMLSelectElement;
	for (const [value, label] of Object.entries(SCOPE_LABELS)) {
		append(scopeSelect, $('option', { value }, label));
	}
	scopeSelect.value = config.agentScope ?? fb.agentScope ?? AI_AGENT_DEFAULTS.agentScope;
	scopeSelect.disabled = ro;
	scopeSelect.onchange = () => { config.agentScope = scopeSelect.value as AiAgentScope; emit('agentScope'); };

	// 7. Limits
	const limitsBox = field(root, 'Limits', 'Reaching a limit stops the run and the card fails (the partial answer is kept).');
	const limitsRow = append(limitsBox, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' }));
	const limit = (key: 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens', label: string) => {
		const box = append(limitsRow, $('label', { style: 'display: flex; flex-direction: column; gap: 2px; flex: 1 1 110px; font-size: 11px;' }, label));
		const input = append(box, $('input', { type: 'number', style: INPUT_STYLE, min: String(AI_AGENT_LIMITS[key].min), max: String(AI_AGENT_LIMITS[key].max), 'data-limit': key })) as HTMLInputElement;
		input.value = config[key] !== undefined ? String(config[key]) : '';
		input.placeholder = String(fb[key] ?? AI_AGENT_DEFAULTS[key]);
		input.readOnly = ro;
		input.onchange = () => {
			const n = Number(input.value);
			if (input.value.trim() === '' || !Number.isFinite(n)) {
				config[key] = undefined;
			} else {
				const r = AI_AGENT_LIMITS[key];
				config[key] = Math.min(r.max, Math.max(r.min, Math.round(n)));
				input.value = String(config[key]);
			}
			emit(key);
		};
	};
	limit('agentMaxSteps', 'Max steps');
	limit('agentTimeLimitSec', 'Time limit (seconds)');
	limit('agentMaxTokens', 'Token limit');

	// 8. Answer format
	const formatBox = field(root, 'Answer format');
	append(formatBox, $('div.ai-agent-format-help', { style: HINT_STYLE },
		$('div', undefined, 'The answer is what later cards get from {variable}. The real work is done with the tools; the card lists what they changed.'),
		$('div', undefined, '1. Text: a written summary of the result.'),
		$('div', undefined, '2. JSON: a structured result for later cards, checked against the JSON Schema below.')));
	const formatSegment = append(formatBox, $('div.acc-segment.ai-agent-format', { role: 'group', 'aria-label': 'Answer format' }));
	const schemaBox = append(formatBox, $('div', { style: 'display: flex; flex-direction: column; gap: 3px; margin-top: 4px;' }));
	append(schemaBox, $('div', { style: HINT_STYLE }, 'JSON Schema (optional): the shape the answer must have. An answer that does not match goes back to the AI to fix (within the step limit); if it still does not match, the card fails.'));
	const schema = append(schemaBox, $('textarea.ai-agent-schema-input', { rows: '3', spellcheck: 'false', style: `${INPUT_STYLE} ${MONO} resize: vertical;` })) as HTMLTextAreaElement;
	schema.value = config.agentAnswerSchema ?? '';
	schema.placeholder = fb.agentAnswerSchema || '{"type": "object", "properties": {...}}';
	schema.readOnly = ro;
	schema.oninput = () => { config.agentAnswerSchema = schema.value; emit('agentAnswerSchema'); };
	const formatButtons = (['text', 'json'] as const).map(f => {
		const b = append(formatSegment, $('button', { type: 'button', 'data-format': f }, f === 'text' ? 'Text' : 'JSON')) as HTMLButtonElement;
		b.onclick = ev => {
			ev.preventDefault();
			if (ro) {
				return;
			}
			config.agentAnswerFormat = f;
			updateFormat();
			emit('agentAnswerFormat');
		};
		return b;
	});
	function updateFormat(): void {
		const current = config.agentAnswerFormat ?? fb.agentAnswerFormat ?? AI_AGENT_DEFAULTS.agentAnswerFormat;
		formatButtons.forEach(b => b.setAttribute('aria-pressed', String(b.getAttribute('data-format') === current)));
		schemaBox.style.display = current === 'json' ? 'flex' : 'none';
	}
	updateFormat();
}

/** What the run view shows: a run going on (live) or the last stored run. */
export interface IAiAgentRunViewState {
	readonly running: boolean;
	readonly step?: number;
	readonly maxSteps: number;
	readonly toolCalls?: number;
	readonly tokens?: number;
	readonly startedAt?: number;
	readonly trace: readonly IAiAgentTraceEntry[];
	readonly notices: readonly string[];
	readonly streamingText?: string;
	readonly record?: IAiAgentRunRecord;
	/** CI-141: what the running run changed so far (a finished run: `record.changes`). */
	readonly changes?: readonly IAiAgentChange[];
}

const CHANGE_ICONS: Readonly<Record<AiAgentChangeKind, ThemeIcon>> = {
	created: Codicon.add,
	changed: Codicon.edit,
	removed: Codicon.trash,
	template: Codicon.symbolClass,
	ran: Codicon.play,
	workspace: Codicon.folder
};

const OPEN_TITLES: Readonly<Record<IAiAgentChange['open'], string>> = {
	ticket: 'Open the ticket',
	template: 'Open the template',
	workflow: 'Open the workflow',
	workspace: 'Open the workspace'
};

/** CI-141: "What it changed": the changes of the successful tool calls, grouped; each item opens what it names. */
function renderChanges(root: HTMLElement, changes: readonly IAiAgentChange[], running: boolean, onOpen: ((change: IAiAgentChange) => void) | undefined): void {
	const box = append(root, $('div.ai-agent-changes', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
	const head = append(box, $('div', { style: 'display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap;' }));
	append(head, $('span', { style: LABEL_STYLE }, 'What it changed'));
	append(head, $('span', { style: HINT_STYLE }, 'From the tool calls that ran and succeeded, not from the answer.'));
	if (changes.length === 0) {
		append(box, $('div.ai-agent-changes-empty', { style: HINT_STYLE }, running ? 'Nothing yet.' : 'Nothing was changed in this run.'));
		return;
	}
	for (const group of AI_AGENT_CHANGE_GROUPS) {
		const items = changes.filter(c => c.kind === group.kind);
		if (items.length === 0) {
			continue;
		}
		const section = append(box, $('div.ai-agent-change-group', { 'data-kind': group.kind, style: 'display: flex; flex-direction: column; gap: 2px;' }));
		append(section, $('div', { style: 'font-size: 11.5px; opacity: 0.85;' }, `${group.label} (${items.length})`));
		for (const c of items) {
			const row = append(section, $('div.ai-agent-change', { 'data-kind': c.kind, 'data-id': c.id, style: 'display: flex; align-items: center; gap: 6px; font-size: 12px; padding-left: 8px; min-width: 0;' }));
			append(row, $(`span${ThemeIcon.asCSSSelector(CHANGE_ICONS[c.kind])}`, { 'aria-hidden': 'true', style: 'opacity: 0.75;' }));
			const label = `${c.id}${c.title ? ` · ${c.title}` : ''}`;
			if (onOpen && c.target) {
				const link = append(row, $('a.ai-agent-change-open', { role: 'button', tabindex: '0', title: OPEN_TITLES[c.open], style: 'cursor: pointer; color: var(--vscode-textLink-foreground); text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;' }, label));
				const open = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); onOpen(c); };
				link.onclick = open;
				link.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { open(ev); } };
			} else {
				append(row, $('span', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;' }, label));
			}
			if (c.what) {
				append(row, $('span.ai-agent-change-what', { style: `${HINT_STYLE} white-space: nowrap;` }, c.what));
			}
		}
	}
}

function stepTitle(t: IAiAgentTraceEntry): { text: string; blocked: boolean } {
	switch (t.kind) {
		case 'tool': return { text: `Step ${t.step} · Used tool: ${t.tool}${t.isError ? ' (failed)' : ''}`, blocked: false };
		case 'blocked': return { text: `Step ${t.step} · Not allowed: ${t.tool}`, blocked: true };
		case 'thinking': return { text: `Step ${t.step} · Thinking: ${(t.text || '').replace(/\s+/g, ' ').slice(0, 120)}`, blocked: false };
		case 'notice': return { text: `Note: ${t.text}`, blocked: false };
		case 'text': return { text: `Step ${t.step} · Said: ${(t.text || '').replace(/\s+/g, ' ').slice(0, 120)}`, blocked: false };
	}
}

/** Renders the run part of the card (status line, notices, steps, answer) into `parent` (replaces its content). */
export function renderAiAgentRunView(parent: HTMLElement, state: IAiAgentRunViewState, onCopy: (text: string) => void, onOpen?: (change: IAiAgentChange) => void): void {
	clearNode(parent);
	const root = append(parent, $('div.ai-agent-run-view', { style: 'display: flex; flex-direction: column; gap: 8px; min-width: 0;' }));
	const rec = state.record;
	if (!state.running && !rec) {
		append(root, $('div.ai-agent-run-empty', { style: HINT_STYLE }, 'Not run yet. Click Run, or run the ticket.'));
		return;
	}
	// status line
	const statusRow = append(root, $('div.ai-agent-status', { style: 'display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 12px;' }));
	if (state.running) {
		append(statusRow, $(`span${ThemeIcon.asCSSSelector(Codicon.loading)}.codicon-modifier-spin`, { 'aria-hidden': 'true' }));
		append(statusRow, $('span.ai-agent-status-text', undefined, formatRunStatusLine({ step: state.step ?? 0, maxSteps: state.maxSteps, toolCalls: state.toolCalls ?? 0, durationMs: Date.now() - (state.startedAt ?? Date.now()), tokens: state.tokens ?? 0 })));
	} else if (rec) {
		const ok = rec.stopReason === 'done';
		append(statusRow, accPill(ok ? 'Done' : (rec.stopReason === 'error' ? 'Failed' : describeStopReason(rec.stopReason)), ok ? 'success' : 'warning', ok ? Codicon.check : Codicon.warning, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': rec.stopReason }));
		append(statusRow, $('span.ai-agent-status-text', undefined, `${rec.steps} step${rec.steps === 1 ? '' : 's'} · ${rec.toolCalls} tool call${rec.toolCalls === 1 ? '' : 's'} · ${Math.round(rec.durationMs / 1000)} s · ${formatTokens(rec.usage.total)} tokens${rec.usage.estimated ? ' (estimated)' : ''}${rec.model ? ` · ${rec.model}` : ''}`));
		if (rec.error && !ok) {
			append(root, $('div.ai-agent-error', { style: 'font-size: 12px; color: var(--vscode-errorForeground);' }, rec.error));
		}
	}
	// notices
	for (const n of (state.running ? state.notices : (rec?.notices ?? []))) {
		const answerWarning = n.startsWith('Check the answer:');
		append(root, $(`div.ai-agent-notice${answerWarning ? '.ai-agent-answer-warning' : ''}`, { style: 'display: flex; gap: 6px; align-items: center; font-size: 11.5px; color: var(--vscode-editorWarning-foreground, #d7ba7d);' },
			$(`span${ThemeIcon.asCSSSelector(answerWarning ? Codicon.warning : Codicon.info)}`, { 'aria-hidden': 'true' }), $('span', undefined, n)));
	}
	renderChanges(root, state.running ? (state.changes ?? []) : (rec?.changes ?? []), state.running, onOpen);
	// steps (collapsed list; each step expands)
	const trace = state.running ? state.trace : (rec?.trace ?? []);
	if (trace.length > 0) {
		const steps = append(root, $('details.ai-agent-steps', { ...(state.running ? { open: '' } : {}) })) as HTMLDetailsElement;
		const callCount = trace.filter(t => t.kind === 'tool' || t.kind === 'blocked').length;
		append(steps, $('summary', { style: 'cursor: pointer; font-size: 12px; font-weight: 600;' }, `Steps (${callCount} tool call${callCount === 1 ? '' : 's'})`));
		const list = append(steps, $('div.ai-agent-step-list', { style: 'display: flex; flex-direction: column; gap: 3px; margin-top: 4px;' }));
		for (const t of trace) {
			const head = stepTitle(t);
			const item = append(list, $('details.ai-agent-step', { 'data-kind': t.kind })) as HTMLDetailsElement;
			const summary = append(item, $('summary', { style: 'cursor: pointer; font-size: 12px; display: flex; gap: 6px; align-items: center;' }));
			if (head.blocked) {
				append(summary, accPill('Not allowed', 'warning', Codicon.circleSlash));
			}
			append(summary, $('span.ai-agent-step-title', { style: `overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;${t.kind === 'thinking' ? ' opacity: 0.7;' : ''}` }, head.text));
			const body = append(item, $('div', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 4px 0 6px 14px;' }));
			if (t.args) {
				append(body, $('div', { style: LABEL_STYLE }, 'Arguments'));
				append(body, $('pre', { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 200px; overflow: auto;` }, t.args));
			}
			if (t.text) {
				append(body, $('div', { style: LABEL_STYLE }, t.kind === 'blocked' ? 'Why it was not run' : t.kind === 'tool' ? `Result${t.durationMs !== undefined ? ` (${t.durationMs} ms)` : ''}` : 'Text'));
				append(body, $('pre', { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 240px; overflow: auto;` }, t.text));
				const copy = append(body, accButton('Copy', 'secondary', { small: true, icon: Codicon.copy })) as HTMLButtonElement;
				copy.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); onCopy(t.text || ''); };
			}
		}
	}
	// answer
	const answer = state.running ? (state.streamingText || '') : (rec ? (typeof rec.output === 'string' ? rec.output : JSON.stringify(rec.output, null, 2)) : '');
	if (answer) {
		const box = append(root, $('div.ai-agent-answer-box', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
		const head = append(box, $('div', { style: 'display: flex; align-items: center; justify-content: space-between; gap: 8px;' }));
		append(head, $('span', { style: LABEL_STYLE }, state.running ? 'Writing…' : (rec?.stopReason === 'done' ? 'Answer' : 'Partial answer')));
		if (!state.running) {
			const copy = append(head, accButton('Copy answer', 'secondary', { small: true, icon: Codicon.copy, className: 'ai-agent-copy-answer' })) as HTMLButtonElement;
			copy.onclick = ev => { ev.preventDefault(); ev.stopPropagation(); onCopy(answer); };
		}
		append(box, $('div.ai-agent-answer', { style: `font-size: 12.5px; line-height: 1.5; white-space: pre-wrap; word-break: break-word; max-height: 360px; overflow: auto;${typeof rec?.output === 'string' || state.running ? '' : ` ${MONO}`}` }, answer));
	}
}
