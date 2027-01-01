/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IReachState, reachStatusText } from '../../aiAgent/common/modelReach.js';
import { IPermissionRequest } from '../../aiAgent/common/permissionRequest.js';
import { permissionRequests, renderLeftOutNote, renderPermissionRequest, isAccessPanelOpen, isRequestFocused } from '../../aiAgent/browser/permissionRequests.js';
import { notRunHead, notRunOf, notRunReason, SKIPPED_READ_WORDS } from '../../aiAgent/common/notRun.js';
import { isMacintosh, isWindows } from '../../../../base/common/platform.js';
import { $, append, clearNode, getWindow, isHTMLElement } from '../../../../base/browser/dom.js';
import { IAiAgentRunInProgress, interruptedRunText } from '../../aiAgent/common/aiAgentRunInProgress.js';
import { aiAgentLiveRuns, IAiAgentLiveRun } from '../../aiAgent/browser/aiAgentLiveRuns.js';
import { leftOutCallOf } from '../../aiAgent/common/leftOutCalls.js';
import { DrawBudget, drawKeyed, IKeyedPart, objectSig } from '../../aiAgent/browser/liveDraw.js';
import { CodeWindow } from '../../../../base/browser/window.js';
import { copyIconButton as sharedCopyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { describeStopReason } from '../../aiAgent/common/agentLoop.js';
import { bindThinkingSelect } from '../../aiAgent/browser/thinkingSelect.js';
import { IThinkingTarget, thinkingMemory } from '../../aiAgent/common/thinkingMemory.js';
import { GETTING_READY } from '../../aiAgent/common/orchestration/atWork.js';
import { AI_AGENT_DEFAULTS, AI_AGENT_SCOPE_LABELS, AI_AGENT_LIMIT_KEYS, AI_AGENT_TOOLS_VERSION, aiAgentTicks, AI_AGENT_NO_LIMIT, AI_AGENT_NO_MAX, aiAgentLimitsFor, AI_AGENT_NO_ANSWER_TEXT, AiAgentConfigKey, AiAgentScope, concurrentTasksOf, CONTEXT_TOKENS_MIN, contextTokensOf, describeLimitsRecord, explainAiAgentError, IErrorPoint, pointsOfError, insertCardReference, allRoundsSteps, thisRoundCalls, formatAiAgentAnswer, formatRunStatusLine, formatStartingLine, formatTokens, IAiAgentConfig, IAiAgentRunRecord, IAiAgentTraceEntry } from '../../aiAgent/common/aiAgentConfig.js';
import { issueRepairs, IRepairPlace } from '../../aiAgent/browser/issueRepairs.js';
import { IRepairsView, issuesOutside } from '../../aiAgent/common/issueRepairs.js';
import { IOtherProblemsRecord, IOtherProblemTicket, IProblemWithoutTicket, issueRemark, issuesTitle, OTHER_PROBLEMS_HERE, OTHER_PROBLEMS_OFF } from '../../aiAgent/common/otherProblems.js';
import { cardEffortLabel, ONE_AI_MODE } from '../../aiAgent/common/thinkingLevels.js';
import { AI_AGENT_GRID_COLUMNS, AI_AGENT_GRID_ROWS, AI_AGENT_PERMISSIONS, AiAgentPermissionId, hasCodingPermission, permissionAt, permissionById, summarizePermissions } from '../../aiAgent/common/aiAgentToolGroups.js';
import { DEFAULT_FOLD_AT_TOKENS } from '../../aiAgent/common/contextLimits.js';
import { thingsToLookAt, withAsked } from '../../aiAgent/common/deliveryState.js';
import { NoteTone, noteTone } from '../../aiAgent/common/noteTone.js';
import { AI_AGENT_CHANGE_GROUPS, AiAgentChangeKind, IAiAgentChange, isFileChange } from '../../aiAgent/common/aiAgentChanges.js';
import { maskSecretsInTextForWeb } from '../../workspacesExplorer/common/aiSecretMask.js';
import { FOLDER_ACCESS_EXPLAINED, folderAccessSelect } from '../../aiAgent/browser/folderAccessSelect.js';
import { AccInfoLine, accButton, accChip, accChipRow, accInfoButton, accLink, accOutputPlaceholder, accPill, accSection, accSectionHeader, accSelectWrap, accShortenedHint, accToggle, accToggleRow } from './componentCardStyles.js';
import { drawSkillChips, ISkillPickHost, showSkillPicker, SKILLS_ICON } from '../../skills/browser/skillPicker.js';
import type { ISkillsService } from '../../skills/common/skillsService.js';
import { isSkillsNotUsed } from '../../skills/common/skillText.js';
import { activeToolGrants, aiAgentPermissionProblem, describeToolSources } from '../../aiAgent/common/aiAgentNeeds.js';
import { IProjectMapFormHost, IProjectMapStatus, PROJECT_MAP_EXPLAINED, projectMapPanelLine, projectPlaceLine } from '../../aiAgent/common/projectMapTools.js';
import { aiAgentRunStatus, aiAgentUsageLines, callOfSteps, formatAiAgentLiveLog, formatAiAgentLog, formatAiAgentStep, isTrimmedStep, subStepLabel, toolsUsedOfTrace } from '../../aiAgent/common/aiAgentOutput.js';
import { errorWords, renderRunLog } from './componentOutputView.js';
import { COMPLETION_CHECK } from '../../aiAgent/common/completionCheck.js';
import { DELIVERY_CHECK } from '../../aiAgent/common/deliveryCheck.js';
import { REFERENCE_CHECK } from '../../aiAgent/common/referenceCheck.js';
import { ANSWER_CHECK } from '../../aiAgent/common/answerAccuracy.js';
import { IPermissionHint } from '../../aiAgent/common/permissionHint.js';
import { IPermissionHintCard } from '../../aiAgent/browser/permissionHintRunner.js';
import { IRunListSource, runListButton } from './aiAgentRunListView.js';
import { createModelPickerField } from './modelPickerField.js';
import { intentStepLinks, LAZY_FROM, renderIntentTimeline, treeKey } from '../../aiAgent/browser/intentTimelineView.js';
import { appendAnswerWithStepLinks, appendWithStepLinks, IStepLinks, linkOwnStepLines } from '../../aiAgent/browser/stepLinks.js';
import { IOutputFormatHost, OutputFormatView } from './outputFormatView.js';
import { IIntentTimeline, readIntentTimeline } from '../../aiAgent/common/intentPlan.js';
import { IJobQuestion, JobStore } from '../../aiAgent/common/orchestration/jobModel.js';
import { withoutError } from '../../aiAgent/common/orchestration/wholeTexts.js';
import { IJobRef } from '../../aiAgent/common/aiAgentProgress.js';
import { URI } from '../../../../base/common/uri.js';
import { AiAgentRunHistory } from '../../aiAgent/browser/aiAgentRunHistory.js';
import { jobWindow, replyTo, startIn } from '../../aiAgent/browser/orchestration/jobEditor.js';
import { JobPanel, JobPanelState, shownPathOf } from '../../aiAgent/browser/orchestration/jobPanel.js';
import { AUTO_MODEL_HELP, AUTO_MODEL_LABEL, routingStatusLine, tierModelsOf } from '../../aiAgent/common/modelRouting.js';
import { isOwnServerKey, OWN_SERVER_NO_LIMIT_TEXT } from '../../agentsManager/common/ownServer.js';
import { attachVoiceInput } from '../../voiceModels/browser/textAreaVoiceInput.js';
import { durationText } from '../../workspacesExplorer/common/durationText.js';

/*
 * CI-140: DOM of the AI Agent component, shared by the template designer and the ticket card:
 * - the settings form (goal, rules, cards the agent can read, model, thinking strength, tools (CI-143: a dropdown with
 *   the permission grid), change scope, limits, tasks at the same time, answer format);
 * - the run view (CI-152: first the Answer section like the AI Prompt card's output, with the run status, Copy and a failed
 *   run's error; then the notes (UI-239: closed, its title has the colour of the most important one), what the agent changed (CI-141: from the successful tool calls, each item opens what
 *   it names), the steps (collapsed, expandable)). AI-07: a run of the agent engine has a job: its view (jobView.ts) stands
 *   under the answer, instead of the timeline and the steps.
 * Plain-language labels, codicons only, text buttons for the less known actions.
 */

const INPUT_STYLE = 'width: 100%; box-sizing: border-box; padding: 5px 8px; font-size: 12px; font-family: inherit; border-radius: 4px; border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-input-background); color: var(--vscode-input-foreground);';
const LABEL_STYLE = 'font-size: 11px; font-weight: 600; opacity: 0.85;';
const HINT_STYLE = 'font-size: 11px; opacity: 0.7; line-height: 1.4;';
const MONO = 'font-family: var(--monaco-monospace-font, var(--vscode-editor-font-family, monospace));';

export const AI_AGENT_SETTINGS_TITLE = 'AI agent component settings';

/** UI-183 (ANYAG-0899): the explanations of the settings form, shown by the "i" next to each section title. */
const TOOLS_LIMITS_EXPLAINED: readonly string[] = [
	'1. Tickets: create, change, delete and run only inside "Tickets the agent may change".',
	'2. Templates: only the templates of the agent\'s own workspace. No tool can run a template.',
	'3. If the agent runs a ticket that has its own AI Agent card, that one may not start a third. A ticket can have any number of AI Agent cards.',
	'4. Files and Commands: only inside "Folders the agent may use". The workspace folder of the ticket can always be read. Files that likely hold secrets (.env, keys) are never used. Commands run with your own permissions on this computer.',
	'5. Components: run one card directly, without a ticket. Shell, Python and Git also need Commands; SSH needs Remote computers (SSH); Browser and HTTP requests that send data need Web requests.'
];
const ENV_EXPLAINED = 'Commands get your environment variables, except the ones whose names look like secrets (TOKEN, PASSWORD, API_KEY ...). To pass some of those on, list their names under the folders (comma separated).';
const LIMITS_EXPLAINED: readonly string[] = [
	'Each limit can be "No limit".',
	'Close to a limit the AI is told to finish and give its result so far.',
	'When a limit is reached, the run stops, keeps its partial answer and saves its progress, so Continue can go on from there.',
	'With no limits, the run goes on until the goal is done or you press Stop.'
];
/** CI-313 */
const OTHER_PROBLEMS_EXPLAINED: readonly string[] = [
	'1. When the agent finds a problem that is not its task, it does not repair it. When the run ends, a ticket is created for it.',
	'2. A problem that your task asks for, or that this run caused, is still repaired.',
	'3. Under another ticket: each new ticket gets a link (Link To) back to the ticket of this card.',
	'4. When a later run finds the same problem again, a line is added to its ticket. No second ticket is created.',
	'5. This works only with the thinking strength "One AI (Beta)".'
];
const OTHER_PROBLEMS_FIELD = 'Create tickets for other problems under';
/** CI-321 */
const FIX_NEW_ISSUES = 'Fix new issues automatically';
const FIX_NEW_ISSUES_EXPLAINED: readonly string[] = [
	'1. Each new ticket gets an AI Agent card with the model, folders and permissions of this card, and with this switch on.',
	'2. On: when this run is over, the tickets of issues this run caused are run one after another, each only once. An issue that was there before only gets its ticket.',
	'3. Off: the new tickets stay. You run them when you want.',
	'4. Your own runs go first: a repair waits for them, or stops for them and goes on afterwards.',
	'5. "Stop" beside the list of issues ends the repair that is running and all that wait.'
];

const CONCURRENT_EXPLAINED: readonly string[] = [
	'How many tasks of one run the agent works on at the same time, at most. A larger goal is split into tasks; tasks that do not wait for each other can run together.',
	'Tasks that change the same files are done one after the other.',
	'A small goal is one task: this setting changes nothing for it.',
	'The limits above count for the whole run.',
	'1 = one after the other. A larger number is only faster when the model server answers that many requests at once.'
];
const tokensInWords = (n: number) => n.toLocaleString('en-US');
/** CI-311: "Context size" (agentContextTokens): the sentence on the panel, and what is behind its "i". */
const CONTEXT_SIZE_HINT = 'How much the AI keeps in mind before it shortens the earlier steps to notes. Larger: it remembers more, but each step costs more or takes longer.';
const CONTEXT_SIZE_EXPLAINED: readonly string[] = [
	`Default is ${tokensInWords(DEFAULT_FOLD_AT_TOKENS)} tokens, the same for every model. A token is a piece of a word: 1,000 tokens are about 750 English words.`,
	`For another size type a number, for example 300000 or 1000000: at least ${tokensInWords(CONTEXT_TOKENS_MIN)}, as large as you like. Tick Default to go back.`,
	'When your own server says that the model can read less than that, the run uses what the model can read, and its log says so.'
];
const FORMAT_EXPLAINED: readonly AccInfoLine[] = [
	'The answer is what later cards get from {variable}. The agent does the real work with its tools; the card lists what they changed.',
	'1. Text: a written summary of the result.',
	'2. JSON: a structured result for later cards, checked against the JSON Schema.',
	'If a JSON answer does not match the schema, it goes back to the agent to fix (within the step limit). If it still does not match, the card fails.'
];
/** Makes the ids of a form's elements unique (aria-describedby). */
let formSeq = 0;

const SCOPE_LABELS = AI_AGENT_SCOPE_LABELS;

/** A credential the model picker offers (no key: the picker never sees secrets). */
export interface IAiAgentModelChoice {
	readonly credentialId: string;
	readonly name: string;
	readonly providerId: string;
	readonly models: readonly string[];
	/** CI-193: the key's Fast model (the user's choice in Settings > AI LLM Providers, else the default by rule). */
	readonly fastModel?: string;
	/** CI-193: the Default Model's ID when it belongs to this key (the model of a card set to "Default model"). */
	readonly defaultModelId?: string;
	/** CI-193: the key's Strong model (the model of a card that picked this key but no model, while the switch is on). */
	readonly strongModel?: string;
	/** CI-196: the estimated input price of a model of this key (from the saved price table), when known. */
	readonly priceOf?: (model: string) => number | undefined;
	/** CI-212: the key runs on the user's own server (no per-token cost): steps and tokens have no limit unless set. */
	readonly ownServer?: boolean;
	/** CI-273: the address of an own endpoint (the thinking levels of its models are looked up with it). */
	readonly baseUrl?: string;
}

/** CI-193: the model choice of a key for the settings form, with its Fast model. */
export function aiAgentModelChoiceOf(cred: { readonly id: string; readonly name: string; readonly providerId: string; readonly cachedModels?: string[]; readonly fastModel?: string; readonly strongModel?: string; readonly customUrl?: string; readonly ownServer?: boolean }, defaultModel: { readonly providerId: string; readonly modelId: string; readonly credentialId?: string } | undefined, priceOf?: (model: string) => number | undefined): IAiAgentModelChoice {
	const defaultModelId = defaultModel && defaultModel.providerId === cred.providerId && (!defaultModel.credentialId || defaultModel.credentialId === cred.id) ? defaultModel.modelId : undefined;
	const tiers = tierModelsOf(cred, defaultModelId);
	return { credentialId: cred.id, name: cred.name, providerId: cred.providerId, models: cred.cachedModels ?? [], ...(tiers.fast ? { fastModel: tiers.fast } : {}), ...(tiers.strong ? { strongModel: tiers.strong } : {}), ...(defaultModelId ? { defaultModelId } : {}), ...(priceOf ? { priceOf } : {}), ...(isOwnServerKey(cred) ? { ownServer: true } : {}), ...(cred.customUrl ? { baseUrl: cred.customUrl } : {}) };
}

export interface IAiAgentConfigFormOptions {
	/** Template values shown as placeholders / defaults on a ticket. */
	readonly fallback?: IAiAgentConfig;
	readonly readOnly?: boolean;
	/** Titles of the cards before this one (CI-209: the buttons of "Use a card's result" under the goal). */
	readonly cardChoices?: readonly string[];
	readonly modelChoices?: readonly IAiAgentModelChoice[];
	/** Shown for "Model default" in the model picker, e.g. "Default model (gpt-5.5)". */
	readonly defaultModelLabel?: string;
	/** CI-167: the card is in a workflow node (no ticket of its own: ticket changes need the "Whole workspace" scope). */
	readonly inWorkflowNode?: boolean;
	/** CI-167: the card's title (named in the permission warning). */
	readonly cardTitle?: string;
	/** CI-188: opens a folder picker for "Folders the agent may use" (undefined: the path is typed only). */
	readonly pickFolder?: () => Promise<string | undefined>;
	/** CI-188: the workspace folder of the ticket, shown in "Folders the agent may use". */
	readonly workspaceFolder?: string;
	/** CI-192: the project map of each folder (the status line, Rebuild map, Open map, where it is kept); undefined: not shown. */
	readonly projectMap?: IProjectMapFormHost;
	/** CI-196: the permission hint judged by meaning (cached; checked again when the goal, rules or permissions change). */
	readonly permissionHint?: IAiAgentPermissionHintHost;
	/** CI-313: chooses the ticket the tickets for other problems go under; undefined: there is no workspace to choose from. */
	readonly ticketChoice?: ITicketChoiceHost;
	/** CI-210: the installed skills; undefined: this window has none to pick from. */
	readonly skills?: ISkillsService;
	/** CI-210: what "Allow for this card" is stored under; undefined: the card of a template. */
	readonly skillPlace?: () => Promise<string | undefined>;
}

/** CI-313 */
export interface ITicketChoiceHost {
	open(anchor: HTMLElement, current: string, picked: (ref: string) => void): void;
	titleOf(ref: string): Promise<string | undefined>;
}

/** CI-196: what the form needs to show the permission hint. */
export interface IAiAgentPermissionHintHost {
	cached(card: IPermissionHintCard): IPermissionHint | undefined;
	check(card: IPermissionHintCard): Promise<IPermissionHint | undefined>;
}

/** UI-183: the details of a section, behind the "i" button next to its title. */
interface IFieldInfo {
	/** The button's aria-label / tooltip, e.g. "About the limits". */
	readonly label: string;
	readonly lines: () => readonly AccInfoLine[];
	/** data-role of the button (tests). */
	readonly role: string;
}

/** UI-183: the "i" button of a section (its details in a popup). */
function infoButton(info: IFieldInfo): HTMLButtonElement {
	return accInfoButton(info.label, info.lines, { 'data-role': info.role });
}

const SKILLS_EXPLAINED: readonly string[] = [
	'A skill teaches the agent a way of working: instructions, files and scripts. You add skills in the Skills view (the side bar), from GitHub or from a folder.',
	'The agent gets only the skills you choose here. A run says which skill and which version it used.',
	'A skill gives no permission: its scripts run like any other command, only with "Run commands", and only inside the folders the agent may use.',
	'A skill that is not installed on this computer stops the card before it starts.'
];

function field(parent: HTMLElement, label: string, hint?: string, info?: IFieldInfo): HTMLElement {
	const box = append(parent, $('div.ai-agent-field', { style: 'display: flex; flex-direction: column; gap: 3px;' }));
	if (info) {
		const head = append(box, $('div.ai-agent-field-head', { style: 'display: flex; align-items: center; gap: 4px; min-width: 0;' }));
		append(head, $('label', { style: LABEL_STYLE }, label));
		append(head, infoButton(info));
	} else {
		append(box, $('label', { style: LABEL_STYLE }, label));
	}
	if (hint) {
		append(box, $('div', { style: HINT_STYLE }, hint));
	}
	return box;
}

/** A native select drawn like the other component settings (UI-79 acc-select with its chevron). */
function select(parent: HTMLElement, className: string, ariaLabel: string): HTMLSelectElement {
	const el = $(`select.${className}`, { 'aria-label': ariaLabel }) as HTMLSelectElement;
	append(parent, accSelectWrap(el));
	return el;
}

/**
 * CI-143: an option with a checkbox: the title and the description below it start at the same left edge (a two-column
 * grid: the checkbox, then title over description).
 */
function checkOption(parent: HTMLElement, className: string, title: string, description: string | undefined, attrs: Record<string, string> = {}): { checkbox: HTMLInputElement; titleEl: HTMLElement } {
	const row = append(parent, $(`label.ai-agent-option.${className}`, { ...attrs, style: 'display: grid; grid-template-columns: 14px minmax(0, 1fr); column-gap: 8px; row-gap: 1px; align-items: center; cursor: pointer;' }));
	const checkbox = append(row, $('input', { type: 'checkbox', style: 'width: 14px; height: 14px; margin: 0; accent-color: var(--vscode-button-background); grid-column: 1; grid-row: 1;' })) as HTMLInputElement;
	const titleEl = append(row, $('span.ai-agent-option-title', { style: 'font-size: 12px; grid-column: 2; grid-row: 1; min-width: 0;' }, title));
	if (description) {
		append(row, $('span.ai-agent-option-desc', { style: `${HINT_STYLE} grid-column: 2; grid-row: 2; min-width: 0; white-space: pre-line;` }, description));
	}
	return { checkbox, titleEl };
}

/** CI-143: the small mark of a permission that changes things (grid columns, Add workspaces, the legend). */
function changesMark(): HTMLElement {
	return $(`span.ai-agent-changes-mark${ThemeIcon.asCSSSelector(Codicon.circleSmallFilled)}`, { title: 'Changes things', 'aria-label': 'changes things', style: 'font-size: 12px; color: var(--vscode-editorWarning-foreground, #d7ba7d); vertical-align: middle;' });
}

/**
 * CI-192: what AnyAgent knows about a folder the agent may use. UI-181 (ANYAG-0896): called its "index" for people
 * ("Index: 17,604 files, 9,812 with outlines, updated 2 min ago", Rebuild index / Open index), shown only inside the
 * collapsed "Details" of the folders (ordinary users see just the folder and Remove), the folder named above it. The
 * line only reads the index's status and never makes one (a run makes it when it needs it, or Rebuild index). Under it:
 * "Saved in <folder>/.anyagent" (the index is the folder's own, shared by every workspace) with Reveal in Finder.
 */
function renderProjectMapLine(parent: HTMLElement, folder: string, host: IProjectMapFormHost): void {
	const box = append(parent, $('div.ai-agent-project-map', { 'data-role': 'ai-agent-project-map', 'data-folder': folder, style: 'display: flex; flex-direction: column; gap: 4px; min-width: 0;' }));
	const head = append(box, $('div.ai-agent-project-map-folder', { style: 'display: flex; align-items: center; gap: 6px; min-width: 0;' }));
	append(head, $(`span${ThemeIcon.asCSSSelector(Codicon.folder)}`, { 'aria-hidden': 'true', style: 'opacity: 0.75; flex: none;' }));
	append(head, $('span.ai-agent-project-map-folder-path', { title: folder, style: `${MONO} font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;` }, folder));
	const status = append(box, $('span.ai-agent-project-map-status', { 'data-role': 'ai-agent-project-map-status', role: 'status', style: `${HINT_STYLE} opacity: 0.85; min-width: 0; overflow-wrap: anywhere; padding-left: 22px;` }, 'Index: checking...'));
	const actions = append(box, $('div.ai-agent-project-map-actions', { style: 'display: flex; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; padding-left: 22px;' }));
	const rebuild = append(actions, accButton('Rebuild index', 'secondary', { small: true, className: 'ai-agent-project-map-rebuild', attrs: { title: `Read every file of ${folder} again and make its index anew`, 'data-role': 'ai-agent-project-map-rebuild' } })) as HTMLButtonElement;
	const open = append(actions, accButton('Open index', 'secondary', { small: true, className: 'ai-agent-project-map-open', attrs: { title: 'Open the index as a readable file: what the AI is given about this folder', 'data-role': 'ai-agent-project-map-open' } })) as HTMLButtonElement;
	// CI-198 / CI-199: where the map file is kept (inside the workspace), with Reveal in Finder / Explorer; hidden when not on disk
	const placeRow = append(box, $('div.ai-agent-project-map-place', { 'data-role': 'ai-agent-project-map-place', style: 'display: none; flex-wrap: wrap; align-items: center; gap: 6px; min-width: 0; padding-left: 22px;' }));
	const placeText = append(placeRow, $('span.ai-agent-project-map-place-text', { 'data-role': 'ai-agent-project-map-place-text', style: `${HINT_STYLE} opacity: 0.85; min-width: 0; overflow-wrap: anywhere; flex: 1 1 220px;` }));
	const reveal = append(placeRow, accButton(isMacintosh ? 'Reveal in Finder' : isWindows ? 'Reveal in File Explorer' : 'Open Containing Folder', 'secondary', { small: true, className: 'ai-agent-project-map-reveal', attrs: { title: 'Show the index file in its folder', 'data-role': 'ai-agent-project-map-reveal' } })) as HTMLButtonElement;
	const problem = append(box, $('div.ai-agent-project-map-problem', { role: 'alert', style: `${HINT_STYLE} display: none; padding-left: 22px; color: var(--vscode-errorForeground); overflow-wrap: anywhere;` }));
	const say = (text: string | undefined) => { problem.textContent = text ?? ''; problem.style.display = text ? 'block' : 'none'; };
	const show = (s: IProjectMapStatus) => {
		status.textContent = projectMapPanelLine(s, Date.now());
		box.setAttribute('data-state', s.state);
		rebuild.disabled = s.state === 'unavailable';
		open.disabled = s.state !== 'ready';
		say(s.problem);
	};
	const guarded = (work: () => Promise<void>) => {
		work().catch(err => say(`That did not work. Original error: ${err instanceof Error ? err.message : String(err)}`));
	};
	const showPlace = () => guarded(async () => {
		const p = await host.place(folder);
		placeRow.setAttribute('data-kept', p.mapFile ? (p.inFolder ? 'folder' : 'app-data') : 'none');
		if (p.mapFile) {
			placeRow.setAttribute('data-map-file', p.mapFile);
			placeText.textContent = projectPlaceLine(p);
			placeRow.style.display = 'flex';
		} else {
			placeRow.removeAttribute('data-map-file');
			placeText.textContent = '';
			placeRow.style.display = 'none';
		}
	});
	rebuild.onclick = ev => {
		ev.preventDefault();
		status.textContent = 'Index: making...';
		rebuild.disabled = true;
		guarded(async () => { show(await host.rebuild(folder)); showPlace(); });
	};
	reveal.onclick = ev => { ev.preventDefault(); guarded(async () => say(await host.revealPlace(folder))); };
	open.onclick = ev => { ev.preventDefault(); guarded(async () => say(await host.openMap(folder))); };
	guarded(async () => show(await host.status(folder)));
	showPlace();
}

/** CI-209: the insert chips shown at once ("+N More..." shows the rest). */
const MAX_VISIBLE_CHIPS = 4;

export interface IInsertChipsOptions {
	/** What can be referenced: Title, Description and the cards before this one (duplicates and blanks are dropped). */
	readonly titles: readonly string[];
	readonly readOnly: boolean;
	/** The template's text: a ticket's box that is still empty starts from it. */
	readonly templateText?: string;
	/** data-role of the chip row (tests). */
	readonly role: string;
	/** After a chip put a reference in: the new text (save it like typing). */
	readonly onInsert: (value: string) => void;
}

/**
 * CI-209 / UI-183 (ANYAG-0899): the "+ {Title}" insert chips under a text box (the Goal and the Rules of the AI Agent
 * card, like the AI Prompt card): Title, Description and the cards before this one; 4 shown, "+N More..." for the rest.
 * A click puts the reference where the box's cursor was (or on a new line at the end, when the box never had the
 * cursor) and calls `onInsert` (saved like typing); the run fills in that card's current value (secrets hidden).
 */
export function renderInsertChips(parent: HTMLElement, input: HTMLTextAreaElement, options: IInsertChipsOptions): HTMLElement {
	let selection: { start: number; end: number } | undefined;
	const remember = () => { selection = { start: input.selectionStart, end: input.selectionEnd }; };
	for (const ev of ['focus', 'select', 'keyup', 'mouseup', 'input']) {
		input.addEventListener(ev, remember);
	}
	const titles = [...new Set(options.titles.map(t => t.trim()).filter(Boolean))];
	const chip = (title: string) => {
		const btn = accChip(`+ {${title}}`, { 'data-card': title, title: `Insert {${title}}` }, 'ai-agent-card-ref');
		btn.disabled = options.readOnly;
		// keep the box's cursor (a click would otherwise move the focus first)
		btn.onmousedown = ev => ev.preventDefault();
		btn.onclick = ev => {
			ev.preventDefault();
			if (options.readOnly) {
				return;
			}
			// a ticket's box that is still the template's starts from the template's text
			const current = input.value === '' && options.templateText ? options.templateText : input.value;
			const { value, caret } = insertCardReference(current, title, input.value === '' ? undefined : selection);
			input.value = value;
			options.onInsert(value);
			input.focus();
			input.setSelectionRange(caret, caret);
			remember();
		};
		return btn;
	};
	const hiddenTitles = titles.slice(MAX_VISIBLE_CHIPS);
	const hiddenGroup = $('span.ai-agent-card-ref-hidden', { style: 'display: none;' }, ...hiddenTitles.map(chip));
	const chipNodes: Node[] = titles.slice(0, MAX_VISIBLE_CHIPS).map(chip);
	if (hiddenTitles.length > 0) {
		const more = accChip(`+${hiddenTitles.length} More...`, { title: 'Show / hide more referenceable fields' }, 'acc-chip-more');
		more.onclick = ev => {
			ev.preventDefault();
			const show = hiddenGroup.style.display === 'none';
			hiddenGroup.style.display = show ? 'contents' : 'none';
			more.textContent = show ? 'Less' : `+${hiddenTitles.length} More...`;
		};
		chipNodes.push(hiddenGroup, more);
	}
	const row = append(parent, accChipRow(chipNodes, 'ai-agent-card-refs'));
	row.setAttribute('data-role', options.role);
	row.style.marginTop = '4px';
	return row;
}

/** Renders the settings form; `onChange` gets the new settings and the changed key after every edit. */
export function renderAiAgentConfigForm(parent: HTMLElement, initial: IAiAgentConfig, onChange: (config: IAiAgentConfig, changed: AiAgentConfigKey) => void, options: IAiAgentConfigFormOptions = {}): void {
	const config: IAiAgentConfig = { ...initial };
	const fb = options.fallback ?? {};
	const ro = !!options.readOnly;
	// CI-197: the ticks shown and used (a card saved before CI-197 gets "Read memory" from its old memory switch)
	const ticks = (): AiAgentPermissionId[] => aiAgentTicks(fb, config);
	// CI-197: ticks set on the card are saved as a CI-197 list; the old memory switch is dropped
	const setTicks = (list: readonly AiAgentPermissionId[]) => {
		config.agentTools = [...list];
		config.agentToolsVersion = AI_AGENT_TOOLS_VERSION;
		config.useWorkspaceMemory = undefined;
	};
	const root = append(parent, $('div.ai-agent-config-form', { style: 'display: flex; flex-direction: column; gap: 10px;' }));
	// CI-167: the permission warning (goal / rules need a permission that is not ticked); placed under the tools below
	let refreshPermissionWarning = () => { };
	const emit = (key: AiAgentConfigKey) => { onChange({ ...config }, key); refreshPermissionWarning(); if (key === 'agentTools') { askPermissionHint(); } };
	// CI-196: the permission hint is judged by meaning when the goal, rules or permissions are saved (changed), never on
	// every key press; the result is cached by the text
	let hintTimer: ReturnType<typeof setTimeout> | undefined;
	const hintCard = (): IPermissionHintCard => ({
		goal: String(config.agentGoal ?? fb.agentGoal ?? ''),
		rules: String(config.agentInstructions ?? fb.agentInstructions ?? ''),
		tools: ticks(),
		credentialId: config.targetCredentialId ?? fb.targetCredentialId,
		providerId: config.targetProvider ?? fb.targetProvider,
		modelId: config.targetModel ?? fb.targetModel,
		auto: config.agentAutoModel ?? fb.agentAutoModel ?? true
	});
	const askPermissionHint = () => {
		if (!options.permissionHint || ro) {
			return;
		}
		if (hintTimer) {
			clearTimeout(hintTimer);
		}
		hintTimer = setTimeout(() => {
			hintTimer = undefined;
			options.permissionHint!.check(hintCard()).then(() => refreshPermissionWarning(), () => { /* a hint never blocks anything */ });
		}, 600);
	};

	// 1. Goal
	const goalBox = field(root, 'Goal');
	const goal = append(goalBox, $('textarea.ai-agent-goal-input', { rows: '4', spellcheck: 'true', style: `${INPUT_STYLE} resize: vertical; line-height: 1.45;` })) as HTMLTextAreaElement;
	goal.value = config.agentGoal ?? '';
	goal.placeholder = fb.agentGoal ? `${fb.agentGoal}\n(template)` : 'What should the agent do, and when is it done? You can use {variables}.';
	goal.readOnly = ro;
	attachVoiceInput(goal); // CI-224: talk instead of typing
	if (config.agentGoalBy) {
		append(goalBox, $('div.ai-agent-goal-by', { style: HINT_STYLE }, 'Written by Any Agent from the issue another card found. {names} in it are text: nothing is filled in.'));
	}
	goal.oninput = () => { config.agentGoal = goal.value; emit('agentGoal'); };
	goal.onchange = () => askPermissionHint();
	// CI-209: the same "+ {Title}" insert chips as the AI Prompt card, right under the goal (UI-183: shared with the rules)
	const refTitles = ['Title', 'Description', ...(options.cardChoices ?? [])];
	renderInsertChips(goalBox, goal, {
		titles: refTitles, readOnly: ro, templateText: fb.agentGoal, role: 'ai-agent-card-refs',
		onInsert: value => { config.agentGoal = value; emit('agentGoal'); askPermissionHint(); }
	});

	// 2. Rules
	const rulesBox = field(root, 'Rules (optional)');
	const rules = append(rulesBox, $('textarea.ai-agent-rules-input', { rows: '2', style: `${INPUT_STYLE} resize: vertical; line-height: 1.45;` })) as HTMLTextAreaElement;
	rules.value = config.agentInstructions ?? '';
	rules.placeholder = fb.agentInstructions ? `${fb.agentInstructions} (template)` : 'How the agent should work, e.g. "Only look at tickets with status In Progress."';
	rules.readOnly = ro;
	attachVoiceInput(rules); // CI-224
	rules.oninput = () => { config.agentInstructions = rules.value; emit('agentInstructions'); };
	rules.onchange = () => askPermissionHint();
	// UI-183 (ANYAG-0899): the same insert chips under the rules; the run fills {card} in the rules too (secrets hidden)
	renderInsertChips(rulesBox, rules, {
		titles: refTitles, readOnly: ro, templateText: fb.agentInstructions, role: 'ai-agent-rules-refs',
		onInsert: value => { config.agentInstructions = value; emit('agentInstructions'); askPermissionHint(); }
	});

	// CI-212: the Limits area shows "No limit (own server)" when the model's key runs on the user's own server (set below)
	let refreshOwnServerLimits = () => { };

	// 3. Model
	// UI-183: the explanation of "Choose the model automatically" is behind the "i" next to the title
	const modelBox = field(root, 'Model', undefined, { label: 'About the model', role: 'ai-agent-model-info', lines: () => [`${AUTO_MODEL_LABEL}: ${AUTO_MODEL_HELP}`, 'The Fast model of a key is set in Settings > AI LLM Providers.'] });
	const modelRow = append(modelBox, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' }));
	const credSlot = append(modelRow, $('div', { style: 'flex: 1 1 180px; min-width: 0; display: flex;' }));
	const credSelect = select(credSlot, 'ai-agent-credential-select', 'Provider and credential');
	append(credSelect, $('option', { value: '' }, fb.targetProvider || fb.targetCredentialId ? `Template setting (${fb.targetProvider || 'credential'})` : (options.defaultModelLabel || 'Default model')));
	for (const c of options.modelChoices ?? []) {
		append(credSelect, $('option', { value: c.credentialId }, `${c.name} (${c.providerId})`));
	}
	// UI-172: a picker that lists every model of the chosen credential (the old `<input list>` only showed the models
	// matching the text already in the box, i.e. only the current model)
	const modelPicker = createModelPickerField(modelRow, {
		className: 'ai-agent-model-picker',
		ariaLabel: 'Model ID',
		onPick: model => {
			config.targetModel = model;
			emit('targetModel');
			refreshAutoModel();
			thinkingMemory.modelPicked(config.targetCredentialId ?? fb.targetCredentialId);
		},
		onPickSame: () => thinkingMemory.modelPicked(config.targetCredentialId ?? fb.targetCredentialId)
	});
	const fillModels = () => {
		const choice = (options.modelChoices ?? []).find(c => c.credentialId === credSelect.value);
		modelPicker.update({
			models: choice?.models ?? [],
			value: credSelect.value ? config.targetModel : undefined,
			placeholder: credSelect.value ? 'The first model of this credential' : (fb.targetModel ? `${fb.targetModel} (template)` : 'Uses the default model'),
			disabled: ro || !credSelect.value
		});
	};
	credSelect.value = config.targetCredentialId ?? '';
	if (credSelect.value !== (config.targetCredentialId ?? '')) {
		// a credential that no longer exists: keep it visible so the run error is understandable
		append(credSelect, $('option', { value: config.targetCredentialId ?? '' }, `Missing credential (${config.targetCredentialId})`));
		credSelect.value = config.targetCredentialId ?? '';
	}
	credSelect.disabled = ro;
	fillModels();
	credSelect.onchange = () => {
		const choice = (options.modelChoices ?? []).find(c => c.credentialId === credSelect.value);
		config.targetCredentialId = credSelect.value || undefined;
		config.targetProvider = choice?.providerId;
		if (!choice) {
			config.targetModel = undefined;
		} else if (!config.targetModel || !choice.models.includes(config.targetModel)) {
			config.targetModel = choice.models[0];
		}
		fillModels();
		emit('targetCredentialId');
		refreshAutoModel();
		thinkingMemory.modelPicked(config.targetCredentialId);
	};

	// 4b. CI-193: "Choose the model automatically by task" (default on), with one line on which model does what now
	const autoOn = () => config.agentAutoModel ?? fb.agentAutoModel ?? true;
	const autoToggle = accToggle({
		checked: autoOn(),
		ariaLabel: AUTO_MODEL_LABEL,
		title: AUTO_MODEL_HELP,
		className: 'ai-agent-auto-model-toggle',
		disabled: ro,
		onChange: on => { config.agentAutoModel = on; emit('agentAutoModel'); refreshAutoModel(); }
	});
	append(modelBox, accToggleRow(AUTO_MODEL_LABEL, autoToggle, 'default', 'ai-agent-auto-model-row'));
	const autoStatus = append(modelBox, $('div.ai-agent-auto-model-status', { style: `${HINT_STYLE} overflow-wrap: anywhere;` }));
	/** The key that runs: the card's credential; else the provider's key (the Default Model's first); else the Default Model's key. */
	function runningChoice(): IAiAgentModelChoice | undefined {
		const choices = options.modelChoices ?? [];
		const credId = config.targetCredentialId ?? fb.targetCredentialId;
		const provider = config.targetProvider ?? fb.targetProvider;
		return credId ? choices.find(c => c.credentialId === credId)
			: provider ? (choices.find(c => c.providerId === provider && c.defaultModelId) ?? choices.find(c => c.providerId === provider))
				: choices.find(c => c.defaultModelId);
	}
	/** No model picked: (switch on) the key's Strong model, as the run does (CI-195: not a small Default Model), else the Default Model of the key, else its first model. */
	function runningModel(): string {
		const choice = runningChoice();
		const pinned = (config.targetCredentialId ?? fb.targetCredentialId) || (config.targetProvider ?? fb.targetProvider);
		return config.targetModel ?? fb.targetModel ?? (autoOn() ? choice?.strongModel : undefined) ?? choice?.defaultModelId ?? (pinned ? choice?.models[0] : undefined) ?? '';
	}
	/** CI-273: shows the thinking strength of the model that runs (set below). */
	let refreshThinking = () => { };
	function refreshAutoModel(): void {
		refreshThinking();
		const choice = runningChoice();
		refreshOwnServerLimits();
		const selected = runningModel();
		if (!choice) {
			autoStatus.textContent = autoOn() ? 'The Fast model comes from the key of the model that runs (Settings > AI LLM Providers).' : '';
			autoStatus.removeAttribute('data-fast-model');
			return;
		}
		autoStatus.textContent = routingStatusLine({ auto: autoOn(), selectedModel: selected, tiers: { fast: choice.fastModel }, models: choice.models, ...(choice.priceOf ? { priceOf: choice.priceOf } : {}) });
		autoStatus.setAttribute('data-fast-model', choice.fastModel ?? '');
		autoStatus.setAttribute('data-selected-model', selected);
	}
	refreshAutoModel();

	let refreshOtherProblems = () => { };
	// 4. Thinking strength (CI-143: the app's select, like Model and the change scope)
	const effortBox = field(root, 'Thinking strength');
	const effortSelect = select(effortBox, 'ai-agent-effort-select', 'Thinking strength');
	const effortHint = append(effortBox, $('div.ai-agent-effort-hint', { style: HINT_STYLE }));
	refreshThinking = bindThinkingSelect(effortSelect, effortHint, {
		value: () => config.agentEffort ?? fb.agentEffort ?? AI_AGENT_DEFAULTS.agentEffort,
		target: (): IThinkingTarget | undefined => {
			const choice = runningChoice();
			const model = runningModel();
			return choice && model ? { providerId: choice.providerId, model, ...(choice.baseUrl ? { baseUrl: choice.baseUrl } : {}) } : undefined;
		},
		withTools: true,
		modes: true,
		readOnly: ro,
		set: value => { config.agentEffort = value; emit('agentEffort'); refreshOtherProblems(); }
	}).refresh;

	// 5. Tools the agent may use (CI-143: an inline collapsible section, collapsed by default: one header row with the
	// chevron, the title and a summary line; open: the permission grid in place below it)
	const toolsBox = append(root, $('div.ai-agent-field.ai-agent-tools', { style: 'display: flex; flex-direction: column; gap: 4px;' }));
	const permissions = ticks;
	// UI-183 (ANYAG-0899): the header row is the toggle (chevron + title), the "i" button with where the ticks came from
	// and how the tools are limited, then the summary of what is ticked (wraps, never cut with "...")
	const head = append(toolsBox, $('div.ai-agent-tools-head', { style: 'display: flex; align-items: flex-start; gap: 6px; min-width: 0;' }));
	const toggle = append(head, $('button.ai-agent-tools-toggle', { type: 'button', 'aria-expanded': 'false', style: 'display: flex; align-items: center; gap: 6px; flex: none; padding: 2px 0; border: none; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer;' }));
	const chevron = append(toggle, $(`span.ai-agent-tools-chevron${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true', style: 'font-size: 14px; flex: none;' }));
	append(toggle, $('span.ai-agent-tools-title', { style: 'font-size: 12px; font-weight: 600; white-space: nowrap; flex: none;' }, 'Tools the agent may use'));
	const toolsInfo = append(head, infoButton({ label: 'Where the ticks came from', role: 'ai-agent-tools-info', lines: () => toolsInfoLines() }));
	toolsInfo.style.marginTop = '2px';
	const summaryText = append(head, $('span.ai-agent-tools-summary', { id: `ai-agent-tools-summary-${++formSeq}`, style: `${HINT_STYLE} padding-top: 3px; white-space: normal; overflow-wrap: anywhere; min-width: 0; flex: 1 1 auto; cursor: pointer;` }));
	toggle.setAttribute('aria-describedby', summaryText.id);
	const panel = append(toolsBox, $('div.ai-agent-tools-panel', { style: 'display: none; flex-direction: column; gap: 6px; padding: 4px 0 2px 20px;' }));
	const setOpen = (open: boolean) => {
		panel.style.display = open ? 'flex' : 'none';
		toggle.setAttribute('aria-expanded', String(open));
		chevron.className = `ai-agent-tools-chevron ${ThemeIcon.asClassName(open ? Codicon.chevronDown : Codicon.chevronRight)}`;
	};
	toggle.onclick = ev => { ev.preventDefault(); setOpen(panel.style.display === 'none'); };
	summaryText.onclick = ev => { ev.preventDefault(); setOpen(panel.style.display === 'none'); };
	const boxes = new Map<AiAgentPermissionId, HTMLInputElement>();
	// CI-169 / CI-171: where every ticked permission came from (UI-183: in the "i" popup, an AI's reason said once)
	const toolsInfoLines = (): AccInfoLine[] => {
		const sources = describeToolSources(permissions(), config.agentToolsGrantedBy ?? fb.agentToolsGrantedBy).map(l => l.detail ? `${l.text} (${l.detail})` : l.text);
		return [
			{ heading: 'Where the ticks came from', lines: sources.length ? sources : ['Nothing is ticked.'] },
			{ heading: 'How the tools are limited', lines: TOOLS_LIMITS_EXPLAINED }
		];
	};
	const refresh = () => {
		const now = permissions();
		summaryText.textContent = summarizePermissions(now);
		boxes.forEach((cb, id) => cb.checked = now.includes(id));
	};
	const tick = (id: AiAgentPermissionId, on: boolean) => {
		const set = new Set(permissions());
		if (on) { set.add(id); } else { set.delete(id); }
		setTicks(AI_AGENT_PERMISSIONS.filter(p => set.has(p.id)).map(p => p.id));
		if (!on && (config.agentToolsGrantedBy ?? fb.agentToolsGrantedBy)?.some(g => g.permission === id)) {
			// CI-169: unticked by a person: the record of who ticked it goes away
			const left = activeToolGrants(config.agentToolsGrantedBy ?? fb.agentToolsGrantedBy, permissions());
			config.agentToolsGrantedBy = left.length ? left : undefined;
		}
		refresh();
		emit('agentTools');
		refreshCoding();
	};
	let refreshCoding = () => { };
	const table = append(panel, $('table.ai-agent-tools-grid', { role: 'grid', style: 'border-collapse: collapse; font-size: 12px; width: 100%; max-width: 420px;' }));
	const headRow = append(append(table, $('thead')), $('tr'));
	append(headRow, $('th', { style: 'text-align: left; font-weight: 400; padding: 2px 6px 4px 0;' }));
	for (const col of AI_AGENT_GRID_COLUMNS) {
		const th = append(headRow, $('th.ai-agent-grid-col', { 'data-action': col.action, style: 'font-weight: 600; font-size: 11.5px; padding: 2px 4px 4px; text-align: center; white-space: nowrap;' }, col.label));
		if (col.changes) {
			append(th, changesMark());
		}
	}
	const body = append(table, $('tbody'));
	for (const row of AI_AGENT_GRID_ROWS) {
		const tr = append(body, $('tr.ai-agent-grid-row', { 'data-subject': row.subject }));
		append(tr, $('th', { scope: 'row', style: 'text-align: left; font-weight: 600; font-size: 11.5px; padding: 3px 6px 3px 0; white-space: nowrap;' }, row.label));
		for (const col of AI_AGENT_GRID_COLUMNS) {
			const td = append(tr, $('td', { style: 'text-align: center; padding: 3px 4px;' }));
			const perm = permissionAt(row.subject, col.action);
			if (!perm) {
				td.setAttribute('data-empty', 'true');
				td.title = `No tool can ${col.action} ${row.label.toLowerCase()}.`;
				append(td, $('span', { style: 'opacity: 0.4;', 'aria-label': 'not possible' }, '-'));
				continue;
			}
			const cb = append(td, $('input.ai-agent-permission', { type: 'checkbox', 'data-permission': perm.id, 'aria-label': perm.label, title: perm.help, style: 'width: 14px; height: 14px; margin: 0; accent-color: var(--vscode-button-background); cursor: pointer;' })) as HTMLInputElement;
			cb.disabled = ro;
			cb.onchange = () => tick(perm.id, cb.checked);
			boxes.set(perm.id, cb);
		}
	}
	// CI-167: off (default): the agent stays in its own workspace
	const wsRead = permissionById('workspaces.read')!;
	const wsReadOption = checkOption(panel, 'ai-agent-workspaces-read-option', wsRead.label, 'The agent can list all workspaces and read tickets and templates of other workspaces. Off: it only sees its own workspace.', { 'data-permission-row': wsRead.id });
	wsReadOption.checkbox.classList.add('ai-agent-permission');
	wsReadOption.checkbox.setAttribute('data-permission', wsRead.id);
	wsReadOption.checkbox.disabled = ro;
	wsReadOption.checkbox.onchange = () => tick(wsRead.id, wsReadOption.checkbox.checked);
	boxes.set(wsRead.id, wsReadOption.checkbox);
	const ws = permissionById('workspaces.add')!;
	const wsOption = checkOption(panel, 'ai-agent-workspaces-option', ws.label, 'The agent can create a new workspace, or add an existing workspace folder.', { 'data-permission-row': ws.id });
	wsOption.checkbox.classList.add('ai-agent-permission');
	wsOption.checkbox.setAttribute('data-permission', ws.id);
	wsOption.checkbox.disabled = ro;
	wsOption.checkbox.onchange = () => tick(ws.id, wsOption.checkbox.checked);
	append(wsOption.titleEl, changesMark());
	boxes.set(ws.id, wsOption.checkbox);
	// UI-183: the mark's meaning stays here; the numbered limits are in the "i" popup of the section
	append(panel, $('div.ai-agent-tools-legend', { style: `${HINT_STYLE} display: flex; flex-direction: column; gap: 2px;` },
		$('div', undefined, changesMark(), ' Changes things. Ticked tools run without asking.')));
	refresh();

	const scopeBox = field(root, 'Tickets the agent may change', undefined, { label: 'About the tickets the agent may change', role: 'ai-agent-scope-info', lines: () => ['Limits creating, changing, deleting and running tickets. Reading is not limited.', 'Templates and workspaces are not tickets, so this does not limit them.', ...(options.inWorkflowNode ? ['In a workflow node there is no ticket of its own, so the agent works on the whole workspace. Anything outside it asks you first.'] : [])] });
	const scopeSelect = select(scopeBox, 'ai-agent-scope-select', 'Change scope');
	for (const [value, label] of Object.entries(SCOPE_LABELS)) {
		append(scopeSelect, $('option', { value }, label));
	}
	// CI-171: in a workflow node a card without a scope works on the whole workspace. CI-203 (B3): a node has no ticket of
	// its own, so there it always works on the whole workspace (the other two choices are shown but cannot be picked)
	scopeSelect.value = options.inWorkflowNode ? 'workspace' : config.agentScope ?? fb.agentScope ?? AI_AGENT_DEFAULTS.agentScope;
	if (options.inWorkflowNode) {
		for (const opt of Array.from(scopeSelect.options)) {
			opt.disabled = opt.value !== 'workspace';
		}
		scopeSelect.title = 'In a workflow node there is no ticket of its own, so the agent works on the whole workspace. Anything outside it asks you first.';
	}
	scopeSelect.disabled = ro;
	scopeSelect.onchange = () => { config.agentScope = scopeSelect.value as AiAgentScope; emit('agentScope'); };

	// CI-210: "Skills": only the picked ones reach the agent
	if (options.skills) {
		const service = options.skills;
		const skillsBox = field(root, 'Skills', undefined, { label: 'About skills', role: 'ai-agent-skills-info', lines: () => SKILLS_EXPLAINED });
		const chips = $('div.skill-chips.ai-agent-skill-chips');
		const choose = accButton('Choose Skills', 'secondary', { small: true, icon: SKILLS_ICON, className: 'ai-agent-skills-choose' });
		choose.disabled = ro;
		append(skillsBox, $('div.ai-agent-skills-row', { style: 'display: flex; align-items: center; gap: 6px; flex-wrap: wrap;' }, choose, chips));
		const host: ISkillPickHost = {
			service,
			place: async () => ({ where: 'card', key: await options.skillPlace?.() }),
			picked: () => config.agentSkills ?? fb.agentSkills ?? [],
			pick: refs => {
				config.agentSkills = [...refs];
				drawChips();
				emit('agentSkills');
			}
		};
		const drawChips = () => drawSkillChips(chips, host, { readOnly: ro });
		choose.onclick = e => { e.preventDefault(); showSkillPicker(choose, host); };
		drawChips();
		let shown = false;
		const listener = service.onDidChange(() => {
			// (the form is thrown away without a word when it is drawn again)
			shown ||= skillsBox.isConnected;
			if (shown && !skillsBox.isConnected) {
				listener.dispose();
			} else {
				drawChips();
			}
		});
		void service.whenLoaded();
	}

	// CI-188: "Folders the agent may use" (shown when Files or Commands is ticked)
	const foldersBox = field(root, 'Folders the agent may use', 'Files and commands work only inside these folders. The workspace folder of the ticket can always be read.', { label: 'About the folders', role: 'ai-agent-folders-info', lines: () => ['Files and commands work only inside these folders. Files that likely hold secrets (.env, keys) are never used.', FOLDER_ACCESS_EXPLAINED, 'The agent can always read the workspace folder of its ticket, also when it is not ticked: files with "Read files", and commands that only read. Private memories there stay closed. It asks you before it changes files there.', 'Commands run with your own permissions on this computer, so tick "Run commands" only for goals you trust.', ENV_EXPLAINED] });
	foldersBox.classList.add('ai-agent-folders-field');
	foldersBox.setAttribute('data-role', 'ai-agent-folders');
	const useWs = () => config.agentUseWorkspaceFolder ?? fb.agentUseWorkspaceFolder ?? true;
	const wsFolderOption = checkOption(foldersBox, 'ai-agent-folders-workspace', 'The workspace folder of the ticket', `${options.workspaceFolder ?? 'The folder of the workspace the ticket is in.'}\nThe agent can always read it. Tick it to let the agent also change files there.`, { 'data-role': 'ai-agent-folders-workspace' });
	wsFolderOption.checkbox.checked = useWs();
	wsFolderOption.checkbox.disabled = ro;
	wsFolderOption.checkbox.onchange = () => { config.agentUseWorkspaceFolder = wsFolderOption.checkbox.checked; emit('agentUseWorkspaceFolder'); renderMapDetails(); };
	const folderList = append(foldersBox, $('div.ai-agent-folder-list', { style: 'display: flex; flex-direction: column; gap: 3px;' }));
	const folders = () => [...(config.agentFolders ?? fb.agentFolders ?? [])];
	const readOnlyFolders = () => [...(config.agentReadOnlyFolders ?? fb.agentReadOnlyFolders ?? [])];
	// UI-181 (ANYAG-0896): a folder row is the folder, "Can change" / "Read only" (CI-276) and Remove; the project map (CI-192) is behind one small
	// "Details" toggle under the list, collapsed by default (made when first opened; it never builds a map by itself)
	let renderMapDetails = () => { };
	const renderFolders = () => {
		clearNode(folderList);
		for (const f of folders()) {
			const row = append(folderList, $('div.ai-agent-folder-row', { 'data-folder': f, style: 'display: flex; align-items: center; gap: 6px; min-width: 0;' }));
			append(row, $(`span${ThemeIcon.asCSSSelector(Codicon.folder)}`, { 'aria-hidden': 'true', style: 'opacity: 0.75; flex: none;' }));
			append(row, $('span.ai-agent-folder-path', { title: f, style: `${MONO} font-size: 11.5px; overflow-wrap: anywhere; min-width: 0; flex: 1 1 auto;` }, f));
			append(row, folderAccessSelect(f, readOnlyFolders().includes(f), ro, closed => {
				config.agentReadOnlyFolders = [...readOnlyFolders().filter(x => x !== f), ...(closed ? [f] : [])];
				emit('agentReadOnlyFolders');
			}));
			if (!ro) {
				const remove = append(row, accButton('Remove', 'secondary', { small: true, className: 'ai-agent-folder-remove', attrs: { title: `Remove ${f} from the folders the agent may use` } })) as HTMLButtonElement;
				remove.onclick = ev => {
					ev.preventDefault();
					config.agentFolders = folders().filter(x => x !== f);
					if (readOnlyFolders().includes(f)) {
						config.agentReadOnlyFolders = readOnlyFolders().filter(x => x !== f);
						emit('agentReadOnlyFolders');
					}
					renderFolders();
					emit('agentFolders');
				};
			}
		}
		renderMapDetails();
	};
	const addFolder = (path: string) => {
		const p = path.trim();
		if (!p) {
			return;
		}
		const list = folders();
		if (!list.includes(p)) {
			config.agentFolders = [...list, p];
			renderFolders();
			emit('agentFolders');
		}
	};
	// UI-181: one way to add a folder: the folder picker (AI tools still set folders by path)
	if (!ro && options.pickFolder) {
		const addRow = append(foldersBox, $('div.ai-agent-folder-add', { style: 'display: flex; gap: 6px; align-items: center; flex-wrap: wrap;' }));
		const pick = append(addRow, accButton('Choose folder...', 'secondary', { small: true, icon: Codicon.folderOpened, className: 'ai-agent-folder-pick-btn', attrs: { title: 'Choose a folder on this computer' } })) as HTMLButtonElement;
		pick.onclick = async ev => { ev.preventDefault(); const f = await options.pickFolder!(); if (f) { addFolder(f); } };
	}
	if (options.projectMap) {
		const host = options.projectMap;
		const mapBox = append(foldersBox, $('div.ai-agent-map-details', { 'data-role': 'ai-agent-map-details', style: 'display: none; flex-direction: column; gap: 4px; min-width: 0;' }));
		const mapToggle = append(mapBox, $('button.ai-agent-map-details-toggle', { type: 'button', 'aria-expanded': 'false', 'data-role': 'ai-agent-map-details-toggle', title: 'Show the index the AI keeps of the files in these folders', style: `${HINT_STYLE} display: inline-flex; align-items: center; gap: 4px; align-self: flex-start; padding: 0; border: none; background: transparent; color: inherit; cursor: pointer;` }));
		const mapChevron = append(mapToggle, $(`span${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true', style: 'font-size: 12px;' }));
		append(mapToggle, $('span', undefined, 'Details'));
		const mapPanel = append(mapBox, $('div.ai-agent-map-details-panel', { 'data-role': 'ai-agent-map-details-panel', style: 'display: none; flex-direction: column; gap: 8px; padding: 2px 0 2px 16px; min-width: 0;' }));
		let mapOpen = false;
		/** The folders the details are about: the workspace folder (while ticked), then the added folders. */
		const mapFolders = () => [...new Set([...(options.workspaceFolder && wsFolderOption.checkbox.checked ? [options.workspaceFolder] : []), ...folders()])];
		renderMapDetails = () => {
			const list = mapFolders();
			mapBox.style.display = list.length ? 'flex' : 'none';
			clearNode(mapPanel);
			if (!mapOpen || !list.length) {
				return;
			}
			append(mapPanel, $('div.ai-agent-map-details-text', { 'data-role': 'ai-agent-map-details-text', style: HINT_STYLE }, PROJECT_MAP_EXPLAINED));
			for (const f of list) {
				renderProjectMapLine(mapPanel, f, host);
			}
		};
		mapToggle.onclick = ev => {
			ev.preventDefault();
			mapOpen = !mapOpen;
			mapToggle.setAttribute('aria-expanded', String(mapOpen));
			mapChevron.className = ThemeIcon.asClassName(mapOpen ? Codicon.chevronDown : Codicon.chevronRight);
			mapPanel.style.display = mapOpen ? 'flex' : 'none';
			renderMapDetails();
		};
	}
	const envBox = append(foldersBox, $('div.ai-agent-keep-env', { style: 'display: flex; flex-direction: column; gap: 2px; margin-top: 4px;' }));
	// UI-183: one short line; the full explanation is in the folders' "i" popup
	append(envBox, $('div.ai-agent-keep-env-label', { style: HINT_STYLE }, 'Secret-looking variables to pass to commands (comma separated):'));
	const envInput = append(envBox, $('input.acc-input.ai-agent-keep-env-input', { type: 'text', spellcheck: 'false', placeholder: 'e.g. NPM_TOKEN', 'aria-label': 'Secret-looking variables passed to commands' })) as HTMLInputElement;
	envInput.value = (config.agentKeepEnv ?? fb.agentKeepEnv ?? []).join(', ');
	envInput.readOnly = ro;
	envInput.onchange = () => { const names = envInput.value.split(/[,\s]+/).map(n => n.trim()).filter(Boolean); config.agentKeepEnv = names.length ? names : undefined; emit('agentKeepEnv'); };
	renderFolders();
	refreshCoding = () => {
		foldersBox.style.display = hasCodingPermission(permissions()) || permissions().includes('components.run') ? 'flex' : 'none';
		refreshLimitRanges();
	};

	// CI-167: the same problem anyagent_edit_workflow reports (agent_missing_permission), on the card. UI-150: for people:
	// the warning icon and a short title on the first row, then the body over the full width (what is wrong, the
	// numbered steps, a tip, the one-click fix); long words wrap, nothing runs out of the box. No JSON here: the AI gets
	// the full message with the exact fix in the tool results.
	const permWarning = append(root, $('div.ai-agent-permission-warning', { role: 'status', 'data-role': 'ai-agent-permission-warning', style: 'display: none; flex-direction: column; gap: 4px; box-sizing: border-box; width: 100%; max-width: 100%; min-width: 0; overflow-wrap: anywhere; word-break: break-word; font-size: 11.5px; line-height: 1.45; padding: 6px 8px; border-radius: 4px; border: 1px solid var(--vscode-editorWarning-foreground, #d7ba7d); color: var(--vscode-foreground);' }));
	refreshPermissionWarning = () => {
		const problem = aiAgentPermissionProblem({
			agentGoal: config.agentGoal ?? fb.agentGoal,
			agentInstructions: config.agentInstructions ?? fb.agentInstructions,
			agentTools: ticks(),
			agentScope: config.agentScope ?? fb.agentScope
		}, !!options.inWorkflowNode, options.cardTitle || 'AI Agent', undefined, options.permissionHint?.cached(hintCard()));
		clearNode(permWarning);
		permWarning.style.display = problem ? 'flex' : 'none';
		if (!problem) {
			permWarning.removeAttribute('data-missing');
			return;
		}
		const text = problem.ui;
		const head = append(permWarning, $('div.ai-agent-permission-warning-head', { style: 'display: flex; align-items: flex-start; gap: 6px; min-width: 0;' }));
		// the icon stays on the title's first line when the title wraps
		append(head, $(`span.ai-agent-permission-warning-icon${ThemeIcon.asCSSSelector(Codicon.warning)}`, { 'aria-hidden': 'true', style: 'color: var(--vscode-editorWarning-foreground, #d7ba7d); flex: none; margin-top: 1px;' }));
		append(head, $('span.ai-agent-permission-warning-title', { style: 'font-weight: 600; min-width: 0;' }, text.title));
		const body = append(permWarning, $('div.ai-agent-permission-warning-body', { style: 'display: flex; flex-direction: column; gap: 2px; min-width: 0;' }));
		for (const line of text.problems) {
			append(body, $('div.ai-agent-permission-warning-problem', undefined, line));
		}
		if (text.steps.length > 0) {
			append(body, $('div.ai-agent-permission-warning-steps-title', { style: 'font-weight: 600; margin-top: 4px;' }, 'How to fix:'));
			text.steps.forEach((step, i) => append(body, $('div.ai-agent-permission-warning-step', undefined, `${i + 1}. ${step}`)));
		}
		if (text.tip) {
			append(body, $('div.ai-agent-permission-warning-tip', { style: `${HINT_STYLE} margin-top: 4px;` }, text.tip));
		}
		if (text.fixButton && !ro) {
			const row = append(body, $('div.ai-agent-permission-warning-actions', { style: 'display: flex; flex-wrap: wrap; margin-top: 6px; min-width: 0;' }));
			const fix = append(row, accButton(text.fixButton, 'secondary', { small: true, className: 'ai-agent-permission-fix-btn', attrs: { title: problem.scopeFix ? 'Ticks the missing permissions under "Tools the agent may use" and sets "Tickets the agent may change" to "Whole workspace".' : 'Ticks the missing permissions under "Tools the agent may use".' } }));
			fix.style.maxWidth = '100%';
			fix.style.whiteSpace = 'normal';
			fix.style.textAlign = 'left';
			fix.style.height = 'auto'; // a long label may wrap at a narrow width (the shared small button is one line high)
			fix.style.minHeight = '24px';
			fix.style.padding = '3px 10px';
			fix.onclick = ev => {
				ev.preventDefault();
				setTicks(problem.fixTools);
				refresh();
				emit('agentTools');
				if (problem.scopeFix) {
					config.agentScope = problem.scopeFix;
					scopeSelect.value = problem.scopeFix;
					emit('agentScope');
				}
			};
		}
		permWarning.setAttribute('data-missing', problem.missing.join(','));
	};
	refreshPermissionWarning();

	// 6. Limits
	// CI-191: each limit is the user's choice and can be "No limit" (steps and tokens have none by default; AI-18: the
	// time 2 hours, and none on the user's own server)
	// UI-183: the explanation, the allowed ranges and the limits an AI set are behind the "i" next to the title
	const limitsBox = field(root, 'Limits', undefined, { label: 'About the limits', role: 'ai-agent-limits-info', lines: () => limitsInfoLines() });
	const limitsRow = append(limitsBox, $('div', { style: 'display: flex; gap: 8px; flex-wrap: wrap;' }));
	// CI-188: the ranges grow when Files or Commands is ticked
	const ranges = () => aiAgentLimitsFor(permissions());
	const limitInputs: { key: 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens'; input: HTMLInputElement }[] = [];
	const limitShows: (() => void)[] = [];
	/** CI-212, AI-18: a limit the card and its template did not set, with a model on the user's own server: No limit. */
	const ownServerFree = (key: 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens') => fb[key] === undefined && !!runningChoice()?.ownServer;
	/** CI-191: the number a limit gets when "No limit" is unticked and nothing else gives one. */
	const SUGGESTED_LIMIT: Readonly<Record<'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens', number>> = { agentMaxSteps: 100, agentTimeLimitSec: AI_AGENT_DEFAULTS.agentTimeLimitSec, agentMaxTokens: 2000000 };
	const limit = (key: 'agentMaxSteps' | 'agentTimeLimitSec' | 'agentMaxTokens', label: string) => {
		const r0 = ranges()[key];
		const box = append(limitsRow, $('div.ai-agent-limit', { 'data-limit-box': key, style: 'display: flex; flex-direction: column; gap: 2px; flex: 1 1 130px; font-size: 11px; min-width: 0;' }));
		append(box, $('span', undefined, label));
		const input = append(box, $('input.acc-input', { type: 'number', style: 'width: 100%;', min: String(r0.min), ...(r0.max !== AI_AGENT_NO_MAX ? { max: String(r0.max) } : {}), 'data-limit': key, title: rangeWords(r0), 'aria-label': label })) as HTMLInputElement;
		const noLimitRow = append(box, $('label.ai-agent-no-limit', { style: 'display: flex; align-items: center; gap: 4px; cursor: pointer; opacity: 0.9;' }));
		const noLimit = append(noLimitRow, $('input', { type: 'checkbox', 'data-no-limit': key, style: 'width: 13px; height: 13px; margin: 0; accent-color: var(--vscode-button-background);' })) as HTMLInputElement;
		const noLimitText = append(noLimitRow, $('span.ai-agent-no-limit-text', undefined, 'No limit'));
		limitInputs.push({ key, input });
		const problem = append(box, $('span.ai-agent-limit-problem', { style: 'font-size: 11px; color: var(--vscode-errorForeground); display: none;' }));
		/** The value without this card's own one (the template's, else the default); 0 = No limit. */
		const inherited = () => ownServerFree(key) ? AI_AGENT_NO_LIMIT : fb[key] ?? AI_AGENT_DEFAULTS[key];
		const show = () => {
			const effective = config[key] ?? inherited();
			const unlimited = effective === AI_AGENT_NO_LIMIT;
			// CI-212: not set on the card, and the model runs on the user's own server
			const own = ownServerFree(key) && config[key] === undefined;
			noLimit.checked = unlimited;
			input.disabled = ro || unlimited;
			input.value = !unlimited && config[key] !== undefined ? String(config[key]) : '';
			input.placeholder = own ? OWN_SERVER_NO_LIMIT_TEXT : unlimited || inherited() === AI_AGENT_NO_LIMIT ? 'No limit' : String(inherited());
			noLimitText.textContent = own ? OWN_SERVER_NO_LIMIT_TEXT : 'No limit';
			box.toggleAttribute('data-own-server', own);
		};
		limitShows.push(show);
		show();
		input.readOnly = ro;
		noLimit.disabled = ro;
		noLimit.onchange = () => {
			problem.style.display = 'none';
			if (noLimit.checked) {
				config[key] = AI_AGENT_NO_LIMIT;
			} else {
				// a number again: the template's / default number, else a suggestion to change
				config[key] = inherited() !== AI_AGENT_NO_LIMIT ? undefined : SUGGESTED_LIMIT[key];
			}
			show();
			if (!noLimit.checked) {
				input.focus();
			}
			emit(key);
		};
		input.onchange = () => {
			const n = Number(input.value);
			problem.style.display = 'none';
			const r = ranges()[key];
			if (input.value.trim() === '' || !Number.isFinite(n)) {
				config[key] = undefined;
			} else {
				const v = Math.min(r.max, Math.max(r.min, Math.round(n)));
				if (v !== Math.round(n)) {
					// CI-143: out of range: set to the nearest allowed value and say so
					problem.textContent = `Allowed: ${rangeWords(r)}. Set to ${v}.`;
					problem.style.display = 'block';
				}
				config[key] = v;
			}
			show();
			emit(key);
		};
	};
	limit('agentMaxSteps', 'Max steps');
	limit('agentTimeLimitSec', 'Time limit (seconds)');
	limit('agentMaxTokens', 'Token limit');
	// CI-212: one plain line under the limits while the model runs on the user's own server
	const ownServerLine = append(limitsBox, $('div.ai-agent-own-server-limits', { style: `${HINT_STYLE} display: none;`, 'data-role': 'ai-agent-own-server-limits' }));
	refreshOwnServerLimits = () => {
		const choice = runningChoice();
		const on = !!choice?.ownServer;
		ownServerLine.style.display = on ? '' : 'none';
		ownServerLine.textContent = on ? `${choice!.name} runs on your own server (no per-token cost), so a run has no limit unless you set one.` : '';
		limitShows.forEach(f => f());
	};
	refreshOwnServerLimits();
	// CI-188: the allowed ranges (higher with Files or Commands)
	let rangeText = '';
	const refreshLimitRanges = () => {
		const r = ranges();
		for (const li of limitInputs) {
			li.input.min = String(r[li.key].min);
			if (r[li.key].max !== AI_AGENT_NO_MAX) {
				li.input.max = String(r[li.key].max);
			}
			li.input.title = rangeWords(r[li.key]);
		}
		// CI-191: limits are the user's choice: only a minimum (and at most 24 hours for the time)
		rangeText = `When set: at least ${r.agentMaxSteps.min} step, ${r.agentTimeLimitSec.min} seconds, ${r.agentMaxTokens.min} tokens; time at most 24 hours.`;
	};
	// CI-170: the limits the AI that built the workflow set, with why (while the values are still the ones it set).
	// CI-176: also says when the AI asked for less than the defaults without the user asking, and the defaults were kept.
	// UI-183: in the "i" popup of the limits, with the explanation and the allowed ranges
	const limitsInfoLines = (): AccInfoLine[] => {
		const setBy = describeLimitsRecord(config.limitsSetBy ?? fb.limitsSetBy, k => (AI_AGENT_LIMIT_KEYS as readonly string[]).includes(k) ? (config[k as 'agentMaxSteps'] ?? fb[k as 'agentMaxSteps']) : undefined);
		return [...LIMITS_EXPLAINED, rangeText, ...(setBy ? [setBy] : [])];
	};
	refreshCoding();

	// 6a. CI-311: "Context size": at how many tokens the earlier steps are folded into notes. 0 or not set: Default
	const contextBox = field(root, 'Context size', CONTEXT_SIZE_HINT, { label: 'About the context size', role: 'ai-agent-context-info', lines: () => CONTEXT_SIZE_EXPLAINED });
	const contextRow = append(contextBox, $('div', { style: 'display: flex; align-items: center; gap: 4px 10px; flex-wrap: wrap; font-size: 11px;' }));
	const context = append(contextRow, $('input.acc-input.ai-agent-context-input', { type: 'number', min: String(CONTEXT_TOKENS_MIN), step: '10000', style: 'width: 130px;', placeholder: String(DEFAULT_FOLD_AT_TOKENS), title: `At least ${tokensInWords(CONTEXT_TOKENS_MIN)} tokens`, 'aria-label': 'Context size in tokens' })) as HTMLInputElement;
	const contextDefaultRow = append(contextRow, $('label.ai-agent-no-limit', { style: 'display: flex; align-items: center; gap: 4px; cursor: pointer; opacity: 0.9;' }));
	const contextDefault = append(contextDefaultRow, $('input.ai-agent-context-default', { type: 'checkbox', style: 'width: 13px; height: 13px; margin: 0; accent-color: var(--vscode-button-background);' })) as HTMLInputElement;
	append(contextDefaultRow, $('span', undefined, `Default (${tokensInWords(DEFAULT_FOLD_AT_TOKENS)} tokens)`));
	// (the same place says the least, and that a number was raised to it: words that come and go would move all below them)
	const contextLeast = append(contextRow, $('span.ai-agent-context-least', { style: 'min-width: 150px; white-space: nowrap;' }));
	const showContext = (raised: boolean) => {
		const size = config.agentContextTokens ?? fb.agentContextTokens ?? AI_AGENT_DEFAULTS.agentContextTokens;
		context.value = size ? String(size) : '';
		contextDefault.checked = !size;
		contextLeast.textContent = raised ? `Too small. Set to ${tokensInWords(CONTEXT_TOKENS_MIN)}.` : `At least ${tokensInWords(CONTEXT_TOKENS_MIN)}.`;
		contextLeast.style.color = raised ? 'var(--vscode-errorForeground)' : 'var(--vscode-descriptionForeground)';
	};
	/** `size` undefined: what the template says, else Default. */
	const setContext = (size: number | undefined, raised = false) => {
		config.agentContextTokens = size;
		showContext(raised);
		emit('agentContextTokens');
	};
	showContext(false);
	context.disabled = contextDefault.disabled = ro;
	context.onchange = () => {
		const typed = context.value.trim();
		const size = typed ? contextTokensOf(typed) ?? CONTEXT_TOKENS_MIN : undefined;
		setContext(size, !!size && Number(typed) < CONTEXT_TOKENS_MIN);
	};
	contextDefault.onchange = () => {
		if (contextDefault.checked) {
			// (a ticket says it itself when its template has a number)
			setContext(fb.agentContextTokens ? 0 : undefined);
		} else {
			setContext(fb.agentContextTokens ? undefined : DEFAULT_FOLD_AT_TOKENS);
			context.focus();
			context.select();
		}
	};

	// 6b. AI-07: how many tasks of the run may be worked on at the same time
	const concurrentBox = field(root, 'Concurrent tasks', undefined, { label: 'About concurrent tasks', role: 'ai-agent-concurrent-info', lines: () => CONCURRENT_EXPLAINED });
	const concurrent = append(concurrentBox, $('input.acc-input.ai-agent-concurrent-input', { type: 'number', min: '1', step: '1', style: 'width: 130px;', 'aria-label': 'Concurrent tasks' })) as HTMLInputElement;
	const concurrentProblem = append(concurrentBox, $('span.ai-agent-limit-problem', { style: 'font-size: 11px; color: var(--vscode-errorForeground); display: none;' }));
	// (the number that counts is always shown; an empty field takes the one of the template, or the default, again)
	const showConcurrent = () => { concurrent.value = String(config.agentConcurrentTasks ?? fb.agentConcurrentTasks ?? AI_AGENT_DEFAULTS.agentConcurrentTasks); };
	showConcurrent();
	concurrent.disabled = ro;
	concurrent.onchange = () => {
		const typed = concurrent.value.trim();
		config.agentConcurrentTasks = typed ? concurrentTasksOf(typed) ?? 1 : undefined;
		const tooSmall = !!typed && Number(typed) < 1;
		concurrentProblem.textContent = tooSmall ? 'At least 1. Set to 1.' : '';
		concurrentProblem.style.display = tooSmall ? 'block' : 'none';
		showConcurrent();
		emit('agentConcurrentTasks');
	};

	// 6c. CI-313: where the tickets for problems that are not the task go
	const problemsBox = field(root, OTHER_PROBLEMS_FIELD, undefined, { label: 'About tickets for other problems', role: 'ai-agent-other-problems-info', lines: () => OTHER_PROBLEMS_EXPLAINED });
	const problemsSelect = select(problemsBox, 'ai-agent-other-problems-select', OTHER_PROBLEMS_FIELD);
	const fixToggle = accToggle({
		checked: config.agentFixNewIssues ?? fb.agentFixNewIssues ?? AI_AGENT_DEFAULTS.agentFixNewIssues, ariaLabel: FIX_NEW_ISSUES, className: 'ai-agent-fix-issues-toggle', disabled: ro,
		onChange: on => { config.agentFixNewIssues = on; emit('agentFixNewIssues'); }
	});
	append(problemsBox, $('div.ai-agent-fix-issues', { style: 'display: flex; align-items: center; gap: 4px; margin-top: 4px;' }, accToggleRow(FIX_NEW_ISSUES, fixToggle), infoButton({ label: 'About fixing new issues', role: 'ai-agent-fix-issues-info', lines: () => FIX_NEW_ISSUES_EXPLAINED })));
	const CHOOSE = 'choose';
	let chosenTitle = '';
	refreshOtherProblems = () => {
		const place = config.agentOtherProblems ?? fb.agentOtherProblems ?? AI_AGENT_DEFAULTS.agentOtherProblems;
		const isTicket = place !== OTHER_PROBLEMS_HERE && place !== OTHER_PROBLEMS_OFF;
		clearNode(problemsSelect);
		append(problemsSelect, $('option', { value: OTHER_PROBLEMS_HERE }, options.inWorkflowNode ? 'The ticket of this workflow' : 'This ticket'));
		if (isTicket) {
			append(problemsSelect, $('option', { value: place }, `${place}${chosenTitle ? ` · ${chosenTitle}` : ''}`));
		}
		if (options.ticketChoice) {
			append(problemsSelect, $('option', { value: CHOOSE }, isTicket ? 'Choose a different ticket...' : 'Choose another ticket...'));
		}
		append(problemsSelect, $('option', { value: OTHER_PROBLEMS_OFF }, 'Do not create'));
		problemsSelect.value = place;
		const usable = (config.agentEffort ?? fb.agentEffort ?? AI_AGENT_DEFAULTS.agentEffort) === ONE_AI_MODE;
		problemsSelect.disabled = ro || !usable;
		problemsSelect.title = usable ? '' : `Works only with the thinking strength "${cardEffortLabel(ONE_AI_MODE)}".`;
		const why = !usable ? problemsSelect.title : place === OTHER_PROBLEMS_OFF ? `"${OTHER_PROBLEMS_FIELD}" is "Do not create": there is no ticket to repair.` : '';
		fixToggle.element.disabled = ro || !!why;
		fixToggle.element.title = why || FIX_NEW_ISSUES;
	};
	const loadChosenTitle = () => {
		const place = config.agentOtherProblems ?? fb.agentOtherProblems;
		chosenTitle = '';
		if (place && place !== OTHER_PROBLEMS_HERE && place !== OTHER_PROBLEMS_OFF) {
			options.ticketChoice?.titleOf(place).then(title => {
				if (title && (config.agentOtherProblems ?? fb.agentOtherProblems) === place) {
					chosenTitle = title;
					refreshOtherProblems();
				}
			}, () => { /* the ID says enough */ });
		}
	};
	const setProblemsPlace = (place: string) => {
		config.agentOtherProblems = place;
		loadChosenTitle();
		refreshOtherProblems();
		emit('agentOtherProblems');
	};
	problemsSelect.onchange = () => {
		const picked = problemsSelect.value;
		if (picked === CHOOSE) {
			// (the list shows the saved choice until another one is made)
			refreshOtherProblems();
			options.ticketChoice?.open(problemsSelect, problemsSelect.value === OTHER_PROBLEMS_HERE || problemsSelect.value === OTHER_PROBLEMS_OFF ? '' : problemsSelect.value, setProblemsPlace);
			return;
		}
		setProblemsPlace(picked);
	};
	loadChosenTitle();
	refreshOtherProblems();

	// 7. Answer format (CI-143: the app's select)
	const formatBox = field(root, 'Answer format', undefined, { label: 'About the answer format', role: 'ai-agent-format-info', lines: () => FORMAT_EXPLAINED });
	const formatSelect = select(formatBox, 'ai-agent-format-select', 'Answer format');
	append(formatSelect, $('option', { value: 'text' }, 'Text'));
	append(formatSelect, $('option', { value: 'json' }, 'JSON'));
	formatSelect.disabled = ro;
	const schemaBox = append(formatBox, $('div', { style: 'display: flex; flex-direction: column; gap: 3px; margin-top: 4px;' }));
	append(schemaBox, $('div.ai-agent-schema-label', { style: HINT_STYLE }, 'JSON Schema (optional): the shape the answer must have.'));
	const schema = append(schemaBox, $('textarea.ai-agent-schema-input', { rows: '3', spellcheck: 'false', style: `${INPUT_STYLE} ${MONO} resize: vertical;` })) as HTMLTextAreaElement;
	schema.value = config.agentAnswerSchema ?? '';
	schema.placeholder = fb.agentAnswerSchema || '{"type": "object", "properties": {...}}';
	schema.readOnly = ro;
	schema.oninput = () => { config.agentAnswerSchema = schema.value; emit('agentAnswerSchema'); };
	formatSelect.onchange = () => {
		if (ro) {
			return;
		}
		config.agentAnswerFormat = formatSelect.value as 'text' | 'json';
		updateFormat();
		emit('agentAnswerFormat');
	};
	function updateFormat(): void {
		const current = config.agentAnswerFormat ?? fb.agentAnswerFormat ?? AI_AGENT_DEFAULTS.agentAnswerFormat;
		formatSelect.value = current;
		schemaBox.style.display = current === 'json' ? 'flex' : 'none';
	}
	updateFormat();
}

/** What the run view shows: a run going on (live) or the last stored run. */
export interface IAiAgentRunViewState {
	readonly running: boolean;
	/** UI-218: Run / Continue was pressed, the run has not started yet (`running` is true too). */
	readonly starting?: boolean;
	/** CI-321: ... and what it waits for before it starts. */
	readonly startWaits?: string;
	/** UI-218: the last start failed before there was a run: the error as it came. */
	readonly startError?: string;
	/** CI-202: the permission request the running run waits on (shown with its buttons; status "Waiting for your permission"). */
	readonly permissionRequest?: IPermissionRequest;
	/** UI-212: the model cannot be reached now; the run tries again (the status line says it, with the original error). */
	readonly reach?: IReachState;
	/** CI-217: calls of the running run that left protected items out (each shows the note with "Allow access…"). */
	readonly leftOut?: readonly string[];
	/** CI-284: requests nobody answered that were not allowed (also of the run that ended last): each offers "Always allow". */
	readonly notAllowed?: readonly string[];
	readonly step?: number;
	readonly maxSteps: number;
	readonly toolCalls?: number;
	readonly tokens?: number;
	readonly startedAt?: number;
	readonly trace: readonly IAiAgentTraceEntry[];
	readonly notices: readonly string[];
	/** CI-236: the running run's model, key, thinking and limits (a finished run: `record.usedSettings`). */
	readonly usedSettings?: string;
	readonly streamingText?: string;
	readonly record?: IAiAgentRunRecord;
	/** CI-141: what the running run changed so far (a finished run: `record.changes`). */
	readonly changes?: readonly IAiAgentChange[];
	/** CI-168: the step log text of a workflow node run (Copy log; shown when the record has no steps). */
	readonly logText?: string;
	/** CI-168: the tools used, when the record has no steps (runs from before CI-168). */
	readonly toolsUsed?: readonly string[];
	/** CI-168: the sentence of a card that never ran (by place: ticket, workflow node, template designer). */
	readonly emptyHint?: string;
	/** CI-168: the card title (first line of Copy log). */
	readonly title?: string;
	/** UI-208: the card this is: "All steps" stays chosen when its page is drawn anew (a run that ends saves the ticket). */
	readonly viewKey?: string;
	/** UI-217: the page's formatted / plain text choice of this card and how a link in the answer opens. */
	readonly format?: { readonly host: IOutputFormatHost; readonly card: string };
	/**
	 * UI-173: a workflow node: the full record of the shown run (its file), or the node record with a note that it was
	 * trimmed. Copy and Copy all steps use it, so they copy the full steps although the node keeps shortened ones.
	 */
	readonly loadFull?: () => Promise<{ readonly record: IAiAgentRunRecord; readonly note?: string }>;
	/** CI-191: a running run: the cached part of its input tokens so far, and its round (2 and up: Continue). */
	readonly cached?: number;
	readonly round?: number;
	/**
	 * UI-175: the state now (a running card: the live run). The copy buttons read it when clicked, so a running card's
	 * "Copy all steps" copies every step produced up to the click, not the steps of the last re-render.
	 */
	readonly current?: () => IAiAgentRunViewState;
	/** UI-188: a running run: its plan and timeline so far (a finished run: `record.intent`). */
	readonly intent?: IIntentTimeline;
	/** AI-07: a running run: its job (a finished run: `record.job` names it, its run log has it). */
	readonly job?: JobStore;
	/** AI-07: the folder that holds the logs of the card's runs (a card of a workflow node; a ticket's is in `viewKey`). */
	readonly logFolder?: URI;
	/** CI-248: the last run was interrupted (AnyAgent closed or stopped working): what the card says about it. */
	readonly interrupted?: IAiAgentRunInProgress;
	/** CI-254: the card has a run log (also while it runs): opens it (undefined: no log, no button). */
	readonly openLog?: () => void;
	/** UI-211: all runs of the card (the arrow next to "Open run log"). */
	readonly runList?: IRunListSource;
	/** UI-211: a running continued run: the steps of the rounds before this one. */
	readonly earlierSteps?: number;
	/** CI-321: how the repairs of the issues it found stand. */
	readonly repairs?: { readonly view: IRepairsView; readonly stop: () => void; readonly goOn: () => void };
}

/** CI-321: the repairs of the card on `place`, for its run view. */
export function repairsOf(place: IRepairPlace | undefined): Pick<IAiAgentRunViewState, 'repairs'> {
	const repairs = place && issueRepairs(), view = repairs?.viewOf(place!);
	return repairs && view ? { repairs: { view, stop: () => { void repairs.stop(place!); }, goOn: () => { void repairs.goOn(place!); } } } : {};
}

/** CI-284: what a run going on or the last one was not allowed because nobody answered (kept until the card runs again). */
export function notAllowedOf(live: IAiAgentLiveRun | undefined): string[] | undefined {
	// (a protected location nobody answered for has its "Allow access…" there, also after the run)
	const all = [...(live?.result ? (live.leftOut ?? []).filter(k => leftOutCallOf(k)?.note) : []), ...live?.notAllowed ?? []];
	return all.length ? all : undefined;
}

/** UI-218: the view state of a run going on (the ticket's card and the settings of a workflow node). */
export function liveRunViewState(live: IAiAgentLiveRun, maxSteps = live.maxSteps): IAiAgentRunViewState {
	return {
		running: true, step: live.step, maxSteps, toolCalls: live.toolCalls, tokens: live.tokens, cached: live.cached, round: live.round, startedAt: live.startedAt,
		trace: [...live.trace], notices: [...live.notices], usedSettings: live.usedSettings, streamingText: live.text, changes: live.changes, permissionRequest: live.permissionRequest, reach: live.reach,
		leftOut: live.leftOut ? [...live.leftOut] : undefined, notAllowed: notAllowedOf(live), intent: live.intent, job: live.job, earlierSteps: live.earlierSteps
	};
}

const CHANGE_ICONS: Readonly<Record<AiAgentChangeKind, ThemeIcon>> = {
	created: Codicon.add,
	changed: Codicon.edit,
	removed: Codicon.trash,
	template: Codicon.symbolClass,
	ran: Codicon.play,
	workspace: Codicon.folder,
	file_created: Codicon.newFile,
	file_changed: Codicon.diff,
	file_deleted: Codicon.trash,
	command: Codicon.terminal,
	component: Codicon.symbolMisc
};

const OPEN_TITLES: Readonly<Record<IAiAgentChange['open'], string>> = {
	ticket: 'Open the ticket',
	template: 'Open the template',
	workflow: 'Open the workflow',
	workspace: 'Open the workspace',
	file: 'Open the file',
	command: ''
};

/** UI-223: a record at the bottom of the card, closed until the user opens it; what is in it is made only then (`isSmall`: at once). Looks like the rows of the job. `tone`: the colour of its title. */
function recordPart(view: IRunView, key: RecordKey, cls: string, title: string, body: () => readonly IKeyedPart[], budget: DrawBudget | undefined, copy?: () => HTMLElement, tone?: NoteTone, isSmall?: boolean): IKeyedPart {
	const { opened } = view.kept;
	const set = (open: boolean) => {
		if (opened.has(key) !== open) {
			if (open) {
				opened.add(key);
			} else {
				opened.delete(key);
			}
			drawRunView(view);
		}
	};
	return {
		key, sig: '',
		create: () => {
			const el = $<HTMLDetailsElement>(`details.job-fold.job-record.${cls}`);
			// (opened by something else than a click, for example a search in the page)
			el.ontoggle = () => {
				if (view.root.contains(el)) {
					set(el.open);
				}
			};
			return el;
		},
		update: el => {
			const open = opened.has(key);
			(el as HTMLDetailsElement).open = open;
			if (tone) {
				el.dataset.tone = tone;
			}
			drawKeyed(el, [
				{
					key: 'summary', sig: '',
					create: () => {
						const summary = $('summary', undefined, $('div.job-row', undefined,
							$(`span.job-chevron${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true' }), $('div.job-words', undefined, $('span.job-title'), ...(copy ? [copy()] : []))));
						summary.onclick = ev => {
							ev.preventDefault();
							set(!opened.has(key));
						};
						return summary;
					},
					update: summary => {
						const words = summary.firstElementChild?.lastElementChild?.firstElementChild;
						if (words) {
							setText(words, title);
						}
					}
				},
				...(open || isSmall ? [{ key: 'body', sig: '', create: () => $('div.job-body'), update: (box: HTMLElement) => drawKeyed(box, body(), budget) }] : [])
			]);
		}
	};
}

/** CI-141: "What the agent changed": the changes of the successful tool calls, grouped; each item opens what it names. */
function changesPart(view: IRunView, changes: readonly IAiAgentChange[]): IKeyedPart {
	const running = view.state.running;
	const budget = new DrawBudget(view.parent.isConnected ? CHANGES_PER_DRAW : undefined);
	const part = recordPart(view, 'changes', 'ai-agent-changes', `What the agent changed (${changes.length})`, () => [
		still('from', '', () => $('div', { style: HINT_STYLE }, 'From the tool calls that ran and succeeded, not from the answer.')),
		...(changes.length ? [] : [still('empty', running, () => $('div.ai-agent-changes-empty', { style: HINT_STYLE }, running ? 'Nothing yet.' : 'The agent changed nothing in this run.'))]),
		...AI_AGENT_CHANGE_GROUPS.map(group => ({ group, items: changes.filter(c => c.kind === group.kind) })).filter(g => g.items.length).map(({ group, items }): IKeyedPart => ({
			key: group.kind, sig: '',
			create: () => $('div.ai-agent-change-group', { 'data-kind': group.kind, style: 'display: flex; flex-direction: column; gap: 2px;' }),
			update: section => {
				const open = view.kept.more.has(group.kind);
				const text = `${group.label} (${items.length})`;
				drawKeyed(section, [
					still('label', text, () => $('div', { style: 'font-size: 11.5px; opacity: 0.85;' }, text)),
					...items.map((c, i): IKeyedPart => ({
						key: `r${i}`, sig: objectSig(c), row: true, create: () => changeRow(view, c),
						// UI-174: a long list shows its first entries; "Show all N" shows the rest (per-row Copy stays on every row)
						update: row => { row.style.display = i < CHANGES_SHOWN || open ? 'flex' : 'none'; }
					})),
					...(items.length > CHANGES_SHOWN ? [showAllPart(view, group.kind, items.length, open)] : [])
				], budget);
			}
		}))
	], undefined);
	return {
		...part, update: el => {
			part.update?.(el);
			if (budget.more && view.budget) {
				view.budget.more = true;
			}
		}
	};
}

/** CI-320: the problems the run found besides its task, in red under its status: each ticket opens; then what did not go as the setting says. */
function issuesPart(view: IRunView, found: IOtherProblemsRecord): HTMLElement {
	const box = $('div.ai-agent-issues');
	const issue = (host: HTMLElement, { t, ticket }: { readonly t: IProblemWithoutTicket; readonly ticket?: IOtherProblemTicket }) => {
		if (ticket) {
			append(host, issueLink(view, ticket));
		}
		append(host, $('span', undefined, `${ticket ? ' ' : ''}${t.title}`));
		const remark = issueRemark(found, t);
		if (remark) {
			append(host, $('span.ai-agent-issue-remark', undefined, ` (${remark})`));
		}
		return host;
	};
	const all = [...found.tickets.map(ticket => ({ t: ticket, ticket })), ...(found.noTicket ?? []).map(t => ({ t }))];
	if (all.length === 1) {
		append(box, issue($('div.ai-agent-issue', undefined, $('span.ai-agent-issues-title', undefined, `${issuesTitle(found)}: `)), all[0]));
	} else if (all.length) {
		append(box, $('div.ai-agent-issues-title', undefined, `${issuesTitle(found)}:`), $('ul.ai-agent-issue-list', undefined, ...all.map(t => issue($('li.ai-agent-issue'), t))));
	}
	for (const note of found.notes ?? []) {
		append(box, $('div.ai-agent-issues-note', undefined, note));
	}
	return box;
}

/**
 * CI-321: the issues with how their repairs stand. The part keeps its height whatever happens in it, and a list that grows
 * or changes scrolls inside: nothing below it moves.
 */
function repairsPart(view: IRunView, found: IOtherProblemsRecord | undefined): IKeyedPart {
	return {
		key: 'repairs', sig: '', create: () => {
			// (the same buttons as the card's own)
			const button = (label: string, icon: ThemeIcon, className: string, title: string, press: () => void) => {
				const b = accButton(label, 'secondary', { icon, className, attrs: { title, 'aria-label': `${label} the repairs` } });
				b.onclick = e => {
					e.preventDefault();
					e.stopPropagation();
					press();
				};
				return b;
			};
			return $('div.ai-agent-issues.ai-agent-repairs', undefined,
				$('div.ai-agent-repairs-head', undefined, $('span.ai-agent-issues-title'), $('span.ai-agent-repairs-now', { role: 'status' }),
					button('Stop', Codicon.debugStop, 'ai-agent-repairs-stop', 'Stop the repair that is running and all that wait', () => view.state.repairs?.stop()),
					button('Continue', Codicon.debugContinue, 'ai-agent-repairs-continue', 'Go on with the repairs that are left, one after another', () => view.state.repairs?.goOn())), $('div.ai-agent-repairs-list', undefined, $('div.ai-agent-repairs-pause'), $('div.ai-agent-repairs-rows')));
		}, update: el => {
			const repairs = view.state.repairs?.view;
			const [title, now, stop, goOn] = el.firstElementChild!.children, [why, list] = el.lastElementChild!.children;
			if (!repairs) {
				return;
			}
			setText(title, `New issue${repairs.rows.length > 1 ? 's' : ''} found:`);
			setText(now, repairs.now ?? '');
			(stop as HTMLElement).style.display = repairs.canStop ? '' : 'none';
			(goOn as HTMLElement).style.display = repairs.canGoOn && !repairs.canStop ? '' : 'none';
			const row = (id: string, path: string, words: string, state: string, text: string): IKeyedPart => ({
				key: id || text, sig: JSON.stringify([id, text]), row: true,
				create: () => $('div.ai-agent-repair', undefined, $('span.ai-agent-repair-state'), ...(id ? [issueLink(view, { id, path, title: text }), ' '] : []), $('span.ai-agent-repair-title', { title: text }, text)),
				update: r => {
					r.setAttribute('data-state', state);
					setText(r.firstElementChild!, words);
					r.firstElementChild!.setAttribute('title', state === 'came_back' ? 'It was repaired, and a later run saw it again. It is not repaired a second time: look at it yourself.' : words);
				}
			});
			const { pause } = repairs;
			drawKeyed(why as HTMLElement, pause ? [stillBy('pause', pause, host => renderErrorBox(host, pause.sentence, pause.original, view.copy))] : []);
			drawKeyed(list as HTMLElement, [
				...repairs.rows.map(r => {
					const t = found?.tickets.find(x => x.id === r.ticket);
					return row(r.ticket, r.path, r.words, r.state, `${r.title}${t?.byThisRun ? ' (caused by this run)' : ''}`);
				}),
				...(found ? issuesOutside(found, repairs).map(t => row(t.id, t.path, t.again ? 'Found again' : 'Ticket only', 'known', `${t.title}${t.byThisRun ? ' (caused by this run)' : ''}`)) : []),
				...(found?.noTicket ?? []).map(t => row('', '', 'No ticket', 'known', t.title)),
				...(found?.notes ?? []).map((note, i) => still(`note${i}`, note, () => $('div.ai-agent-issues-note', undefined, note)))
			]);
		}
	};
}

function issueLink(view: IRunView, ticket: Pick<IOtherProblemTicket, 'id' | 'path' | 'title'>): HTMLElement {
	if (!view.onOpen) {
		return $('span', undefined, ticket.id);
	}
	const link = $('a.ai-agent-issue-open', { role: 'button', tabindex: '0', title: OPEN_TITLES.ticket, 'data-ticket': ticket.id }, ticket.id);
	const open = (ev: Event) => {
		ev.preventDefault();
		ev.stopPropagation();
		view.onOpen?.({ kind: 'created', id: ticket.id, title: ticket.title, open: 'ticket', target: ticket.path, tool: '' });
	};
	link.onclick = open;
	link.onkeydown = ev => {
		if (ev.key === 'Enter' || ev.key === ' ') {
			open(ev);
		}
	};
	return link;
}

function showAllPart(view: IRunView, kind: string, count: number, open: boolean): IKeyedPart {
	return {
		key: 'more', sig: '', create: () => {
			const more = accButton('', 'secondary', { small: true, className: 'ai-agent-changes-more' }) as HTMLButtonElement;
			more.style.alignSelf = 'flex-start';
			more.style.marginLeft = '8px';
			more.onclick = ev => {
				ev.preventDefault();
				ev.stopPropagation();
				// UI-175: a running card keeps the list open across its re-renders
				if (!view.kept.more.delete(kind)) {
					view.kept.more.add(kind);
				}
				drawRunView(view);
			};
			return more;
		},
		update: more => {
			more.setAttribute('aria-expanded', String(open));
			setText(more.lastElementChild ?? more, open ? 'Show fewer' : `Show all ${count}`);
		}
	};
}

/** One change: a file, command or component ({@link renderCodingChange}), else what it names with its link. */
function changeRow(view: IRunView, c: IAiAgentChange): HTMLElement {
	const host = $('div');
	if (isFileChange(c.kind) || c.kind === 'command' || c.kind === 'component') {
		return renderCodingChange(host, c, view.onOpen, view.copy);
	}
	const onOpen = view.onOpen;
	const row = append(host, $('div.ai-agent-change', { 'data-kind': c.kind, 'data-id': c.id, style: 'display: flex; align-items: center; gap: 6px; font-size: 12px; padding-left: 8px; min-width: 0;' }));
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
	return row;
}

/**
 * CI-188: a file the agent created / changed / deleted (its path opens the file; "Show diff" shows the diff from before
 * the run, "Copy diff" copies all of it), or a command it ran with its exit code.
 */
function renderCodingChange(section: HTMLElement, c: IAiAgentChange, onOpen: ((change: IAiAgentChange) => void) | undefined, copy: ICopyContext | undefined): HTMLElement {
	const item = append(section, $('div.ai-agent-change.ai-agent-coding-change', { 'data-kind': c.kind, 'data-id': c.id, style: 'display: flex; flex-direction: column; gap: 2px; padding-left: 8px; min-width: 0;' }));
	const row = append(item, $('div', { style: 'display: flex; align-items: center; gap: 6px; font-size: 12px; min-width: 0;' }));
	append(row, $(`span${ThemeIcon.asCSSSelector(CHANGE_ICONS[c.kind])}`, { 'aria-hidden': 'true', style: 'opacity: 0.75; flex: none;' }));
	if (c.kind === 'component') {
		// CI-189: a component the agent ran directly: its title and type, status and time
		append(row, $('span.ai-agent-component-text', { style: 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto;' }, c.title ?? ''));
		append(row, $('span.ai-agent-change-what', { 'data-status': c.what ?? '', style: `${HINT_STYLE} white-space: nowrap; flex: none;` }, c.what ?? ''));
		return item;
	}
	if (c.kind === 'command') {
		const failed = c.exitCode !== 0;
		append(row, $('span.ai-agent-command-text', { title: `${c.title ?? ''}\nin ${c.target}`, style: `${MONO} font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto;` }, `$ ${c.title ?? ''}`));
		append(row, $('span.ai-agent-command-exit', { 'data-exit-code': String(c.exitCode ?? ''), style: `${HINT_STYLE} white-space: nowrap; flex: none;${failed ? ' color: var(--vscode-editorWarning-foreground, #d7ba7d);' : ''}` }, `exit ${c.exitCode ?? '?'}${c.what && c.what !== 'succeeded' ? ` · ${c.what}` : ''}`));
		if (copy) {
			append(row, copyIconButton(copy, `command:${c.id}`, 'Copy command', 'Copy command (the whole command line)', 'ai-agent-copy-command', true, () => c.title ?? ''));
		}
		return item;
	}
	// the path inside the agent's folder; the full path in the tooltip
	const label = c.title || c.target || c.id;
	const full = c.target || c.id;
	// UI-184: the path takes the free width so the counts and buttons of every row line up on the right
	const pathStyle = `${MONO} font-size: 11.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0; flex: 1 1 auto;`;
	if (onOpen && c.kind !== 'file_deleted') {
		const link = append(row, $('a.ai-agent-change-open', { role: 'button', tabindex: '0', title: `${OPEN_TITLES.file}: ${full}`, style: `${pathStyle} cursor: pointer; color: var(--vscode-textLink-foreground); text-decoration: none;` }, label));
		const open = (ev: Event) => { ev.preventDefault(); ev.stopPropagation(); onOpen(c); };
		link.onclick = open;
		link.onkeydown = ev => { if (ev.key === 'Enter' || ev.key === ' ') { open(ev); } };
	} else {
		append(row, $('span', { title: full, style: pathStyle }, label));
	}
	if (c.what) {
		append(row, $('span.ai-agent-change-what', { style: `${HINT_STYLE} white-space: nowrap; flex: none; min-width: 52px; text-align: right; font-variant-numeric: tabular-nums;` }, c.what));
	}
	if (c.diff) {
		const toggle = append(row, accButton('Show diff', 'secondary', { small: true, className: 'ai-agent-show-diff' })) as HTMLButtonElement;
		toggle.style.flex = 'none';
		const pre = append(item, $('pre.ai-agent-diff', { style: `${MONO} display: none; font-size: 11px; white-space: pre; margin: 2px 0 4px; max-height: 320px; overflow: auto; padding: 4px 6px; border-radius: 4px; background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.1));` }));
		const diff = c.diff;
		// CI-248: the lines are made when the diff is shown
		const fill = () => {
			for (const line of diff.split('\n')) {
				const color = line.startsWith('+') && !line.startsWith('+++') ? 'var(--vscode-gitDecoration-addedResourceForeground, #81b88b)' : line.startsWith('-') && !line.startsWith('---') ? 'var(--vscode-gitDecoration-deletedResourceForeground, #c74e39)' : line.startsWith('@@') ? 'var(--vscode-textLink-foreground)' : '';
				append(pre, $('div', { style: color ? `color: ${color};` : '' }, line || ' '));
			}
		};
		toggle.onclick = ev => {
			ev.preventDefault();
			ev.stopPropagation();
			const open = pre.style.display === 'none';
			if (open && !pre.firstChild) {
				fill();
			}
			pre.style.display = open ? 'block' : 'none';
			toggle.textContent = open ? 'Hide diff' : 'Show diff';
		};
		if (copy) {
			// UI-175: an icon button like every copy button of the card (the tooltip says what it copies)
			append(row, copyIconButton(copy, `diff:${c.id}`, 'Copy diff', 'Copy diff (the whole diff from before the run)', 'ai-agent-copy-diff', true, () => c.diff!));
		}
	}
	return item;
}

/**
 * UI-175 (ANYAG-0853): a copy button of the run view: the copy icon only (no words), the tooltip and aria-label say what it
 * copies; after a click the icon is a check for 2 s ("Copied"). `ctx.scope` keeps that check across the re-renders of a
 * running card (the button is drawn again each second); `key` names the button within the card.
 */
interface ICopyContext {
	readonly scope: HTMLElement;
	readonly onCopy: (text: string) => void;
}

function copyIconButton(ctx: ICopyContext, key: string, label: string, title: string, className: string, small: boolean, text: () => string | Promise<string>): HTMLButtonElement {
	// UI-178: the shared copy icon button; `persist` keeps the check across the redraws of a running card
	const btn = sharedCopyIconButton(`acc-icon-btn ${className} ai-agent-copy-icon${small ? ' acc-icon-btn-small' : ''}`, title, { ariaLabel: label, persist: { scope: ctx.scope, key }, attrs: { 'data-copy-key': key } });
	btn.onmousedown = ev => ev.stopPropagation();
	btn.onclick = ev => {
		ev.preventDefault();
		ev.stopPropagation();
		const t = text();
		if (typeof t === 'string') {
			ctx.onCopy(t);
		} else {
			void t.then(v => ctx.onCopy(v));
		}
		showCopied(btn);
	};
	return btn;
}

/**
 * UI-174 / UI-175: "Copy all steps": the whole run (formatAiAgentLog: header, answer, error, notes, what changed, every
 * step in full; a workflow node reads its full-run file first). While the run goes on it copies the steps so far
 * (formatAiAgentLiveLog), read at click time from `state.current`, so it never copies an old snapshot.
 */
function copyRunButton(ctx: ICopyContext, state: () => IAiAgentRunViewState, key: string, className: string, title: string): HTMLButtonElement {
	return copyIconButton(ctx, key, 'Copy all steps', title, className, false, () => aiAgentRunCopyText(state()));
}

/** UI-175: the text of "Copy all steps" now: the run so far while it goes on, else the whole stored run. */
export function aiAgentRunCopyText(state: IAiAgentRunViewState): string | Promise<string> {
	const s = state.current?.() ?? state;
	const title = s.title ?? state.title;
	if (s.running) {
		return formatAiAgentLiveLog({
			step: s.step ?? 0, maxSteps: s.maxSteps, toolCalls: s.toolCalls ?? s.trace.filter(t => (t.kind === 'tool' || t.kind === 'blocked') && !t.sub).length,
			tokens: s.tokens ?? 0, durationMs: Date.now() - (s.startedAt ?? Date.now()), trace: s.trace, notices: s.notices, text: s.streamingText, changes: s.changes
		}, title);
	}
	const rec = s.record;
	if (!rec) {
		return '';
	}
	if (s.loadFull && rec.trace.length) {
		return s.loadFull().then(full => formatAiAgentLog(full.record, title, full.note));
	}
	return formatAiAgentLog(rec, title, undefined, s.logText);
}

/** UI-174: how many entries a list of "What the agent changed" shows before "Show all N". */
const CHANGES_SHOWN = 5;


function stepTitle(t: IAiAgentTraceEntry): { text: string; blocked: boolean; skipped?: boolean } {
	if (t.sub?.tool === COMPLETION_CHECK) {
		// CI-196: the completion check: its verdict in the title, the model as a pill
		return { text: `Completion check ${t.sub.step}: ${(t.text || '').split('\n')[0].slice(0, 160)}`, blocked: false };
	}
	if (t.sub?.tool === DELIVERY_CHECK) {
		// CI-252: the review of the finished work: what it found in the title ("2 not checked, 1 left out (sent back)")
		return { text: `Work review ${t.sub.step}: ${(t.text || '').split('\n')[0].slice(0, 160)}`, blocked: false };
	}
	if (t.sub?.tool === REFERENCE_CHECK) {
		// CI-201: the reference check: its counts in the title ("37 checked, 2 not found (sent back)")
		return { text: `Reference check ${t.sub.step}: ${(t.text || '').split('\n')[0].slice(0, 160)}`, blocked: false };
	}
	if (t.sub?.tool === ANSWER_CHECK) {
		// CI-215: the answer check: what it found in the title ("1 done claim without evidence (sent back)")
		return { text: `Answer check ${t.sub.step}: ${(t.text || '').split('\n')[0].slice(0, 160)}`, blocked: false };
	}
	if (t.sub) {
		// CI-193: a helper's step: the row shows the model as a pill, the title what it did
		const what = t.kind === 'tool' ? `Used tool: ${t.tool}${t.isError ? ' (failed)' : ''}` : t.kind === 'notice' ? `Note: ${t.text}` : `Said: ${(t.text || '').replace(/\s+/g, ' ').slice(0, 120)}`;
		return { text: `Helper step ${t.sub.step} · ${what}`, blocked: false };
	}
	switch (t.kind) {
		case 'tool': return { text: `Step ${t.step} · Used tool: ${t.tool}${t.isError ? ' (failed)' : ''}`, blocked: false };
		case 'blocked': {
			// CI-246: a repeated read that was skipped is no refusal; a refused call says when nobody answered
			const n = notRunOf(t);
			return { text: `Step ${t.step} · ${notRunHead(n)}: ${t.tool}`, blocked: true, skipped: n?.by === 'skipped' };
		}
		case 'thinking': return { text: `Step ${t.step} · Thinking: ${(t.text || '').replace(/\s+/g, ' ').slice(0, 120)}`, blocked: false };
		case 'notice': return { text: `Note: ${t.text}`, blocked: false };
		case 'text': return { text: `Step ${t.step} · Said: ${(t.text || '').replace(/\s+/g, ' ').slice(0, 120)}`, blocked: false };
	}
}

/** "2026-12-13 23:40:12" (local time) of an ISO time; the text as it is when it is not a time. */
function formatRunTime(iso: string): string {
	const d = new Date(iso);
	if (!iso || isNaN(d.getTime())) {
		return iso;
	}
	const p = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** "Original error:" and the error as it came. */
/** `whole`: UI-254: gives a text whose end was cut with its end. */
function appendOriginalError(box: HTMLElement, original: string, copy?: ICopyContext, whole = (t: string) => t): void {
	const text = maskSecretsInTextForWeb(original);
	const points = pointsOfError(text);
	append(box, $('div.ai-agent-error-original-label', { style: HINT_STYLE }, $('span', undefined, 'Original error:'),
		...(copy ? [copyIconButton(copy, 'error', 'Copy the original error', 'Copy the original error', 'ai-agent-copy-error', true, () => whole(text))] : [])));
	append(box, points ? $('div.ai-agent-error-original.ai-agent-error-points', undefined, ...points.map((p, i) => errorPoint({ ...p, title: whole(p.title), text: whole(p.text) }, i, copy)))
		: $('pre.ai-agent-error-original', { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 200px; overflow: auto; opacity: 0.9;` }, whole(text)));
}

/** UI-249: a requirement that is open: one line, all of its text when it is opened. */
function errorPoint({ title, state, text }: IErrorPoint, i: number, copy: ICopyContext | undefined): HTMLElement {
	return $('details.ai-agent-error-point', undefined,
		$('summary', { title }, $(`span${ThemeIcon.asCSSSelector(Codicon.chevronRight)}`, { 'aria-hidden': 'true' }), $('span.ai-agent-error-point-title', undefined, title), $('span.ai-agent-error-point-state', undefined, state),
			...(copy ? [copyIconButton(copy, `error:${i}`, 'Copy all of this point', 'Copy all of this point', 'ai-agent-copy-point', true, () => text)] : [])),
		$('div.ai-agent-error-point-text', undefined, text));
}

/**
 * CI-152: a failed / stopped run's error: one plain sentence first, then "Original error:" with the error as it came
 * (secrets masked), never left out.
 */
function renderRunError(parent: HTMLElement, rec: IAiAgentRunRecord, copy: ICopyContext, whole: (t: string) => string): void {
	const { sentence, original } = explainAiAgentError(rec.stopReason, rec.error);
	renderErrorBox(parent, sentence, original, copy, whole);
}

function renderErrorBox(parent: HTMLElement, sentence: string, original: string | undefined, copy?: ICopyContext, whole?: (t: string) => string): void {
	const box = append(parent, $('div.ai-agent-error', { role: 'alert', style: 'display: flex; flex-direction: column; gap: 4px; font-size: 12px;' }));
	append(box, $('div.ai-agent-error-sentence', { style: 'display: flex; gap: 6px; align-items: flex-start; color: var(--vscode-errorForeground);' },
		$(`span${ThemeIcon.asCSSSelector(Codicon.error)}`, { 'aria-hidden': 'true', style: 'margin-top: 1px; color: inherit;' }), errorWords(sentence)));
	if (original) {
		appendOriginalError(box, original, copy, whole);
	}
}

/**
 * Renders the run part of the card into `parent` (replaces its content). CI-152: first the "Answer" section, drawn like
 * the AI Prompt card's "Execution output" (header with the run status and Copy, the answer box: a text answer as it is,
 * a JSON answer pretty-printed; the empty state of a card that never ran); a failed run's error (plain sentence, then
 * the original error); then the notices, what the agent changed and the steps (collapsed).
 */
export function renderAiAgentRunView(parent: HTMLElement, state: IAiAgentRunViewState, onCopy: (text: string) => void, onOpen?: (change: IAiAgentChange) => void): void {
	// UI-175: a running card is drawn again each second; a mouse press inside it holds that until the press ends, so a
	// click on a button (Copy all steps) is never lost to a button drawn again between press and release
	if (holdWhilePressed(parent, () => renderAiAgentRunView(parent, state, onCopy, onOpen))) {
		return;
	}
	// CI-235: the user is answering a request in its "Allow access…" panel (PIN, For, Where): no redraw until it closes
	// (the next redraw after it closes draws the new state)
	// CI-246: nor while the user's focus is on the request (after Pause, a click or Tab)
	if (state.running && state.permissionRequest && (isAccessPanelOpen(state.permissionRequest.id) || isRequestFocused(state.permissionRequest.id, parent)) && parent.isConnected && parent.childElementCount > 0) {
		return;
	}
	const old = runViews.get(parent);
	/** AI-07: what the user types in is taken over by the new drawing. */
	let focus: HTMLElement | undefined;
	const kept = openStateOf(parent, state.running, state.viewKey);
	let view: IRunView;
	if (old && old.kept === kept && old.root.parentElement === parent) {
		// CI-248: the same running card: only what changed is drawn
		view = old;
		view.state = state;
		view.onCopy = onCopy;
		view.onOpen = onOpen;
	} else {
		cancelNextRows(old);
		focus = focusInside(jobPanels.get(parent)?.element);
		clearNode(parent);
		const root = append(parent, $('div.ai-agent-run-view', { style: 'display: flex; flex-direction: column; gap: 10px; min-width: 0;' }));
		const created: IRunView = { parent, root, kept, state, onCopy, onOpen, budget: undefined, format: new OutputFormatView(state.format?.host, state.format?.card ?? ''), copy: { scope: parent, onCopy: text => created.onCopy(text) } };
		view = created;
		runViews.set(parent, view);
	}
	drawRunView(view);
	if (focus?.isConnected) {
		focus.focus({ preventScroll: true });
	}
}

function focusInside(el: HTMLElement | undefined): HTMLElement | undefined {
	const active = el?.ownerDocument.activeElement;
	return el && isHTMLElement(active) && el.contains(active) ? active : undefined;
}

/** CI-248: a drawn run view: kept while its card runs; its elements read the state now from here. */
interface IRunView {
	readonly parent: HTMLElement;
	readonly root: HTMLElement;
	readonly kept: IOpenState;
	readonly copy: ICopyContext;
	state: IAiAgentRunViewState;
	onCopy: (text: string) => void;
	onOpen: ((change: IAiAgentChange) => void) | undefined;
	budget: DrawBudget | undefined;
	/** UI-217: the answer formatted or as plain text. */
	readonly format: OutputFormatView;
	/** AI-07: how the job of the run is drawn (undefined: the run has none). */
	job?: JobPanelState;
	/** The tool call (index in the trace) of each step of the timeline, looked up when it is needed. */
	callOfStep?: Map<number, number>;
	/** The next rows of a long list. */
	frame?: { readonly win: CodeWindow; readonly id: number };
}
const runViews = new WeakMap<HTMLElement, IRunView>();

/** CI-248: lets go of what was drawn in `parent` (its card is closed, but the run it started may still hold `parent`). */
export function releaseAiAgentRunView(parent: HTMLElement): void {
	cancelNextRows(runViews.get(parent));
	runViews.delete(parent);
	jobPanels.get(parent)?.dispose();
	jobPanels.delete(parent);
	clearNode(parent);
}

// ----- AI-07: the job of a run of the agent engine -----

/** The job view of a card: the same one while the run goes on, after it, and in its next round. */
const jobPanels = new WeakMap<HTMLElement, JobPanel>();

/** The folder that holds the logs of the card: of a ticket's card the ticket's own (its key begins with it). */
function logFolderOf(state: IAiAgentRunViewState): URI | undefined {
	const { runList, viewKey } = state;
	return state.logFolder ?? (runList instanceof AiAgentRunHistory ? runList.place.folder : viewKey?.includes('#') ? URI.file(viewKey.slice(0, viewKey.lastIndexOf('#'))) : undefined);
}

/** The job the card shows when no run goes on: of the run that was cut off, else of the last one that ended. */
const savedJobRef = (state: IAiAgentRunViewState): IJobRef | undefined => state.interrupted?.progress.job ?? state.record?.job;

/** The id or the title of the ticket's card, when this job of it goes on or can be continued. */
function cardToContinue(state: IAiAgentRunViewState, job: string | undefined): string | undefined {
	const start = `${logFolderOf(state)?.fsPath}#`;
	const saved = (state.interrupted ?? state.record)?.progress?.job?.id;
	return state.viewKey?.startsWith(start) && job && (state.running || saved === job) ? state.viewKey.slice(start.length) : undefined;
}

/** The user's answer goes to the run that goes on, or starts the next round of a ticket's card that can go on. */
function replyOf(state: IAiAgentRunViewState, panel: JobPanel): ((question: IJobQuestion, text: string) => Promise<void>) | undefined {
	if (state.running) {
		const run = liveRunOf(state);
		return run && replyTo(run);
	}
	const { job } = panel;
	const folder = logFolderOf(state);
	const card = cardToContinue(state, job);
	const tabs = jobWindow;
	if (!tabs || !folder || !job || card === undefined) {
		return undefined;
	}
	return async (question, text) => {
		panel.goesOn = true;
		try {
			await tabs.goOn({ folder, card, job }, question.id, text);
		} finally {
			panel.goesOn = false;
		}
	};
}

/** The run in this window that is or was the one shown. */
function liveRunOf(state: IAiAgentRunViewState): IAiAgentLiveRun | undefined {
	const run = state.viewKey ? aiAgentLiveRuns.get(state.viewKey) : state.job && [...aiAgentLiveRuns.running()].map(key => aiAgentLiveRuns.get(key)).find(r => r?.job === state.job);
	return run?.job && (state.job ? run.job === state.job : run.job.job.id === savedJobRef(state)?.id) ? run : undefined;
}

function jobPanelOf(view: IRunView): JobPanel {
	const { parent } = view;
	let panel = jobPanels.get(parent);
	if (!panel) {
		const now = () => runViews.get(parent) ?? view;
		const changes = () => now().state.changes ?? now().state.record?.changes ?? [];
		const redraw = () => {
			const v = runViews.get(parent);
			if (v && !holdWhilePressed(parent, redraw)) {
				drawRunView(v);
			}
		};
		const created: JobPanel = new JobPanel({
			place: view.state.viewKey ? 'card' : 'node', files: jobWindow?.files,
			copy: text => now().onCopy(text),
			runText: () => {
				const { state } = now();
				// (its steps are the job)
				return state.running || !state.record ? '' : formatAiAgentLog({ ...withAsked(state.record, created.asked), trace: [] }, state.title);
			},
			read: redraw,
			shownPath: path => shownPathOf(path, changes()),
			openFile: path => {
				const { onOpen } = now();
				if (onOpen) {
					onOpen({ kind: 'file_changed', id: path, target: path, open: 'file', tool: '' });
				} else {
					jobWindow?.openFile(path);
				}
			},
			openTab: () => {
				const { state } = now();
				const folder = logFolderOf(state);
				const id = created.job;
				const tabs = jobWindow;
				const { ticket = undefined } = state.runList instanceof AiAgentRunHistory ? state.runList.place : {};
				return tabs && folder && id ? () => { void created.logName().then(log => tabs.openTab({ id, folder, log, title: [ticket, state.title ?? 'AI Agent'].filter(x => x).join(' '), card: cardToContinue(state, id) })); } : undefined;
			},
			reply: () => replyOf(now().state, created),
			startNow: () => {
				const { state } = now();
				const run = state.running ? liveRunOf(state) : undefined;
				return run && startIn(run);
			}
		});
		panel = created;
		jobPanels.set(parent, created);
	}
	return panel;
}

/** Draws the job of the run; undefined: the run has none (a run from before the agent engine, or it has not begun to plan). */
function drawJob(view: IRunView): JobPanelState | undefined {
	const { state } = view;
	const ref = state.running ? undefined : savedJobRef(state);
	const store = state.running ? state.job : liveRunOf(state)?.job;
	if (store || ref) {
		return jobPanelOf(view).draw({
			running: state.running, store, ref, folder: logFolderOf(state), at: (state.interrupted?.progress.savedAt ?? state.record?.lastExecuted),
			isWhySaid: !state.running && !!state.record && state.record.stopReason !== 'done',
			logs: state.runList instanceof AiAgentRunHistory ? state.runList.place.base : undefined
		});
	}
	const panel = jobPanels.get(view.parent);
	return state.running && panel?.goesOn ? panel.drawAgain() : undefined;
}

/** What is said in place of the job. */
function jobNote(state: IAiAgentRunViewState, job: JobPanelState): string {
	// (the overview has numbers of its own)
	const { tasks, done } = !state.interrupted?.progress.job && !state.record?.intent && state.record?.job || { tasks: 0, done: 0 };
	return job === 'reading' ? 'Reading the run log...' : `The log of this run is not there any more, so only this short overview is left${tasks > 1 ? `: ${done} of ${tasks} tasks were done` : ''}. The tests and the decisions were in the log.`;
}

/** CI-248: rows (steps, changes) one drawing makes at most; the rest follows in the next frames. */
const ROWS_PER_DRAW = 60;
/** CI-248: the same for "What the agent changed" (small rows). */
const CHANGES_PER_DRAW = 200;

function cancelNextRows(view: IRunView | undefined): void {
	if (view?.frame) {
		view.frame.win.cancelAnimationFrame(view.frame.id);
		view.frame = undefined;
	}
}

/** A part with nothing to update: a new element when `sig` changes. */
function still(key: string, sig: unknown, create: () => HTMLElement): IKeyedPart {
	return { key, sig: JSON.stringify(sig), create };
}

/** The part of a function that appends one element to its parent. */
function stillBy(key: string, sig: unknown, render: (host: HTMLElement) => void): IKeyedPart {
	return still(key, sig, () => {
		const host = $('div');
		render(host);
		return isHTMLElement(host.firstElementChild) ? host.firstElementChild : host;
	});
}

function setText(el: Element, text: string): void {
	if (el.textContent !== text) {
		el.textContent = text;
	}
}

/** Draws `view.state`: new and changed parts only. */
function drawRunView(view: IRunView): void {
	const { parent, root, state } = view;
	cancelNextRows(view);
	view.budget = new DrawBudget(parent.isConnected ? ROWS_PER_DRAW : undefined);
	view.callOfStep = undefined;
	root.setAttribute('data-running', String(state.running));
	root.setAttribute('data-max-steps', state.maxSteps > 0 ? String(state.maxSteps) : 'none');
	drawKeyed(root, runViewParts(view));
	if (view.budget.more) {
		const win = getWindow(parent);
		view.frame = {
			win, id: win.requestAnimationFrame(() => {
				view.frame = undefined;
				if (parent.isConnected && runViews.get(parent) === view && !holdWhilePressed(parent, () => drawRunView(view))) {
					drawRunView(view);
				}
			})
		};
	}
}

/** UI-257: the saved run; what an older one does not say of its checks comes from its log. */
function shownRecord(view: IRunView): IAiAgentRunRecord | undefined {
	const { record, running } = view.state;
	return record && view.job === 'shown' && !running ? withAsked(record, jobPanelOf(view).asked) : record;
}

function runViewParts(view: IRunView): IKeyedPart[] {
	const { state } = view;
	const interrupted = state.running ? undefined : state.interrupted;
	// (first: the step numbers in the answer go to it)
	const job = view.job = drawJob(view);
	const rec = state.running ? undefined : shownRecord(view);
	const parts: IKeyedPart[] = [
		...(!state.running && state.startError !== undefined ? [stillBy('startError', state.startError, host => renderErrorBox(host, 'The AI Agent could not be started. Please try again.', state.startError))] : []),
		...(interrupted ? [still('interrupted', job === 'shown', () => interruptedNote(interrupted, !!rec, job === 'shown'))] : []),
		// CI-210: the answer was made without the skills of the card: not only in the closed notes
		...(rec?.notices ?? []).filter(isSkillsNotUsed).map(n => still('skills not used', n, () => $('div.ai-agent-skills-not-used', { role: 'status', style: 'font-size: 12.5px; line-height: 1.45;' }, n))),
		// 1. Answer (the AI Prompt card's output section)
		{ key: 'answer', sig: '', create: () => accSection('acc-output-section ai-agent-answer-box'), update: section => drawAnswerSection(view, section, rec) }
	];
	// AI-07: the job with its tasks, steps, tests and decisions. While its log is read, nothing else is drawn that it would push down
	if (job === 'shown') {
		parts.push({ key: 'job', sig: '', create: () => jobPanelOf(view).element });
	} else if (job) {
		parts.push(still(`job ${job}`, '', () => $('div.ai-agent-job-note', { role: 'status', style: HINT_STYLE }, jobNote(state, job))));
	}
	if (job === 'reading' || state.starting || (!state.running && !rec)) {
		return parts;
	}

	// UI-188: how the agent worked on its Goal: the items, the order and the steps per item (the same view as Agent Central)
	const intent = readIntentTimeline(state.running ? state.intent : rec?.intent);
	if (intent && job !== 'shown') {
		parts.push({
			key: 'intent', sig: '', create: () => $('div.ai-agent-intent'), update: host => renderIntentTimeline(host, intent, {
				stepText: index => stepCallText(view, intent, index),
				write: text => view.onCopy(text),
				open: view.kept.intent,
				running: state.running
			})
		});
	}

	// 2. the notes
	parts.push(...notesPart(view, rec));
	// 3. what the agent changed
	parts.push(changesPart(view, state.running ? (state.changes ?? []) : (rec?.changes ?? [])));
	// 4. all steps (each step expands)
	const trace = traceOf(state);
	if (job === 'shown') {
		// AI-07: every call is in its step and in the list of the job
		const panel = jobPanelOf(view);
		if (panel.callCount) {
			parts.push({ key: 'all steps', sig: '', create: () => panel.steps });
		}
	} else if (trace.length > 0) {
		parts.push(stepsPart(view, trace));
	} else if (rec && state.logText) {
		// CI-168: a workflow node run from before CI-168 kept only its step log text
		const logText = state.logText;
		parts.push(stillBy('log', '', host => renderRunLog(host, logText, text => view.onCopy(text), 'ai-agent')));
	}
	return parts;
}

/**
 * UI-239: everything the run has to say beside its answer, in one record that is closed until the user opens it: the model,
 * key, thinking and limits it really uses (CI-236), its notes, and the protected items and requests that can be allowed.
 * Its title has the colour of the most important one in it.
 */
function notesPart(view: IRunView, rec: IAiAgentRunRecord | undefined): IKeyedPart[] {
	const { state } = view;
	const usedSettings = state.running ? state.usedSettings : rec?.usedSettings;
	const notes = state.running ? state.notices : (rec?.notices ?? []).filter(n => !isSkillsNotUsed(n));
	// CI-217: "Some protected items were left out of this result." with "Allow access…" (for the user only)
	const toAllow = [...(state.running ? state.leftOut ?? [] : []), ...state.notAllowed ?? []];
	const count = (usedSettings ? 1 : 0) + notes.length + toAllow.length;
	if (!count) {
		return [];
	}
	const line = (cls: string, icon: ThemeIcon, tone: NoteTone, text: HTMLElement) => $(`div.ai-agent-note-line.${cls}`, { 'data-tone': tone }, $(`span${ThemeIcon.asCSSSelector(icon)}`, { 'aria-hidden': 'true' }), text);
	const noteText = (note: string) => {
		const el = $('span');
		const links = stepLinksOf(view);
		if (links) {
			appendWithStepLinks(el, note, links);
		} else {
			el.textContent = note;
		}
		return el;
	};
	const tone: NoteTone = toAllow.length || notes.some(n => noteTone(n) === 'warning') ? 'warning' : 'info';
	return [recordPart(view, 'notes', 'ai-agent-notes', `Notes (${count})`, () => [
		...(usedSettings ? [still('settings', usedSettings, () => line('ai-agent-run-settings-line', Codicon.info, 'info', $('span', undefined, usedSettings)))] : []),
		...notes.map((n, i) => still(`notice${i}`, n, () => {
			const answerWarning = n.startsWith('Check the answer:');
			return line(`ai-agent-notice${answerWarning ? '.ai-agent-answer-warning' : ''}`, answerWarning ? Codicon.warning : Codicon.info, noteTone(n), noteText(n));
		})),
		...toAllow.map((key, i) => still(`left${i}`, key, () => {
			const el = $('div.ai-agent-left-out', { style: 'display: flex; align-items: center;' });
			renderLeftOutNote(el, key);
			return el;
		}))
	], undefined, undefined, tone)];
}

/** UI-208: the step numbers in the answer and the notes go to the step in the timeline of the same card (AI-07: to the call in its job). */
function stepLinksOf(view: IRunView): IStepLinks | undefined {
	const { state } = view;
	if (view.job === 'shown') {
		const panel = jobPanelOf(view);
		return { has: no => panel.hasCall(no), go: no => { panel.revealCall(no); } };
	}
	const intent = readIntentTimeline(state.running ? state.intent : state.record?.intent);
	return intent && intentStepLinks(intent, () => Array.from(view.root.children).find((el): el is HTMLElement => isHTMLElement(el) && el.classList.contains('ai-agent-intent')));
}

/** CI-248: the last run was interrupted: what happened, what Continue does, and what it had done. */
function interruptedNote(run: IAiAgentRunInProgress, hasResult: boolean, hasJob: boolean): HTMLElement {
	const el = $('div.ai-agent-interrupted', { role: 'status', style: 'display: flex; flex-direction: column; gap: 4px; font-size: 12px; min-width: 0;' },
		$('div', { style: 'display: flex; gap: 6px; align-items: flex-start;' },
			$(`span${ThemeIcon.asCSSSelector(Codicon.warning)}`, { 'aria-hidden': 'true', style: 'margin-top: 1px; flex: none; color: var(--vscode-editorWarning-foreground, #d7ba7d);' }),
			$('span.ai-agent-interrupted-text', { style: 'line-height: 1.45;' }, interruptedRunText(run, formatRunTime(run.savedAt), hasResult))));
	if (run.whatWasDone && !hasJob) {
		append(el, $('details.ai-agent-interrupted-done', undefined,
			$('summary', { style: 'cursor: pointer; font-weight: 600;' }, 'What was done'),
			$('div', { style: 'white-space: pre-wrap; word-break: break-word; margin: 4px 0 0 18px; max-height: 240px; overflow: auto;' }, run.whatWasDone)));
	}
	return el;
}

function traceOf(state: IAiAgentRunViewState): readonly IAiAgentTraceEntry[] {
	return state.running ? state.trace : (state.record?.trace ?? []);
}

/** The full call and result of step `index` of the timeline. */
function stepCallText(view: IRunView, intent: IIntentTimeline, index: number): string | undefined {
	const trace = traceOf(view.state);
	view.callOfStep ??= callOfSteps(intent, trace);
	const at = view.callOfStep.get(index);
	return at === undefined ? undefined : at < 0 ? '' : formatAiAgentStep(trace[at]);
}

/** UI-248: the same things stand in "Checks" of the job: they are not listed a second time. (A test of the project that did not run is only in the record.) */
const looksAreInJob = (view: IRunView, rec: IAiAgentRunRecord | undefined) => view.job === 'shown' && !rec?.intent?.testsNotRun?.length && jobPanelOf(view).hasChecks;

/** UI-243: beside "Done conditionally": how many things there are to look at; a click shows them under it, or opens "Checks" (`inJob`). */
function lookButton(view: IRunView, n: number, inJob: boolean): HTMLElement {
	const words = `${n} thing${n === 1 ? '' : 's'} to look at`;
	if (inJob) {
		const link = accLink(words, () => jobPanelOf(view).revealChecks(), 'Open Checks');
		link.classList.add('ai-agent-to-look');
		return link;
	}
	const { opened } = view.kept;
	const open = opened.has('look');
	const button = $<HTMLButtonElement>('button.ai-agent-to-look', { type: 'button', 'aria-expanded': String(open) },
		$(`span${ThemeIcon.asCSSSelector(open ? Codicon.chevronDown : Codicon.chevronRight)}`, { 'aria-hidden': 'true' }), words);
	button.onclick = e => {
		e.preventDefault();
		e.stopPropagation();
		if (!opened.delete('look')) {
			opened.add('look');
		}
		drawRunView(view);
	};
	return button;
}

/** UI-252: what changes while the run goes on is one line: nothing below it moves. */
const ONE_LINE = 'overflow: hidden; white-space: nowrap; text-overflow: ellipsis;';
/** The height of the answer box while the run goes on: what the AI writes grows inside it. */
const LIVE_ANSWER_PX = 110;

function drawAnswerSection(view: IRunView, section: HTMLElement, rec: IAiAgentRunRecord | undefined): void {
	const { state } = view;
	const isJobShown = view.job === 'shown' && !state.running;
	const whole = (t: string) => isJobShown ? jobPanelOf(view).whole(t) : t;
	const kept = state.running ? { text: state.streamingText || '', json: false } : formatAiAgentAnswer(rec?.output);
	const answer = kept.json || state.running ? kept : { ...kept, text: whole(kept.text) };
	const hasFailed = isJobShown && jobPanelOf(view).hasFailed;
	const done = rec?.stopReason === 'done';
	// UI-256: what the error above says already is not said again (the copy button copies all of the answer)
	const shownText = !rec || done || state.running || answer.json ? answer.text : whole(withoutError(kept.text, explainAiAgentError(rec.stopReason, rec.error).sentence));
	const toLook = rec && done && !state.running ? thingsToLookAt(rec.intent) : [];
	const inJob = toLook.length > 0 && looksAreInJob(view, rec);
	const looks = !inJob && view.kept.opened.has('look');
	section.setAttribute('data-answer-format', answer.json ? 'json' : 'text');
	const parts: IKeyedPart[] = [still('header', [state.running, !!state.starting, !!state.startWaits, !!state.permissionRequest, !!state.reach, toLook.length, looks, inJob, hasFailed, rec && aiAgentRunStatus(rec).label], () => {
		let statusPill: HTMLElement;
		if (state.starting) {
			statusPill = accPill(state.startWaits ? 'Waiting' : 'Starting', state.startWaits ? 'warning' : 'accent', undefined, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': 'running' });
		} else if (state.running && state.permissionRequest) {
			statusPill = accPill('Waiting for your permission', 'warning', Codicon.shield, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': 'waiting' });
		} else if (state.running && state.reach) {
			statusPill = accPill('Waiting for the model', 'warning', Codicon.debugDisconnect, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': 'no_model' });
		} else if (state.running) {
			statusPill = accPill('Running', 'accent', undefined, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': 'running' });
		} else if (rec) {
			// CI-168: Succeeded / Failed / Goal not reached / Stopped at limit / Stopped
			const st = aiAgentRunStatus(rec);
			const good = done && !hasFailed && (!st.partial || !!st.conditional);
			statusPill = accPill(st.label, good ? 'success' : hasFailed ? 'error' : 'warning', good ? (st.conditional ? Codicon.pass : Codicon.check) : st.notChecked && !hasFailed ? Codicon.question : (hasFailed || st.state === 'failed' ? Codicon.error : Codicon.warning), { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': rec.stopReason, 'data-run-state': st.state, title: rec.stopReason === 'error' ? 'Failed' : describeStopReason(rec.stopReason) });
		} else {
			statusPill = accPill('Ready', 'neutral', undefined, { 'data-role': 'ai-agent-stop-pill', 'data-stop-reason': 'none' });
		}
		// UI-175 (user): no copy buttons in this header; "Copy answer" sits inside the answer box, "Copy all steps" on the
		// Steps header only
		return accSectionHeader(state.running && !state.starting ? 'Answer (writing)' : (rec && !done && answer.text ? 'Partial answer' : 'Answer'), { titleExtras: [statusPill, ...(toLook.length ? [lookButton(view, toLook.length, inJob)] : [])], aside: [view.format.button] })[0];
	})];
	const issues = rec?.otherProblems;
	if (state.repairs) {
		parts.push(repairsPart(view, issues));
	} else if (issues) {
		parts.push(still('issues', issues, () => issuesPart(view, issues)));
	}
	if (looks && toLook.length) {
		parts.push(still('look', toLook, () => $('ul.ai-agent-look-list', undefined, ...toLook.map(x => $('li', undefined, x)))));
	}
	if (state.running || rec) {
		const statusText = state.startWaits ?? (state.starting ? formatStartingLine(Date.now() - (state.startedAt ?? Date.now())) : state.running
			? `${state.job || state.step || state.toolCalls ? '' : `${GETTING_READY} · `}${formatRunStatusLine({ step: state.step ?? 0, maxSteps: state.maxSteps, toolCalls: state.toolCalls ?? 0, durationMs: Date.now() - (state.startedAt ?? Date.now()), tokens: state.tokens ?? 0, earlierSteps: state.earlierSteps })}`
			: `${rec!.steps} step${rec!.steps === 1 ? '' : 's'}${allRoundsSteps(rec!.steps, rec!.allRounds && rec!.allRounds.steps - rec!.steps)} · ${rec!.toolCalls} tool call${rec!.toolCalls === 1 ? '' : 's'}${thisRoundCalls(rec!.allRounds && rec!.allRounds.steps - rec!.steps)} · ${durationText(Math.round(rec!.durationMs / 1000) * 1000)} · ${formatTokens(rec!.usage.total)} tokens${rec!.usage.estimated ? ' (estimated)' : ''}${rec!.model ? ` · ${rec!.model}` : ''}${rec!.lastExecuted ? ` · Executed: ${formatRunTime(rec!.lastExecuted)}` : ''}`);
		parts.push({
			key: 'status', sig: '', create: () => {
				const statusRow = $('div.ai-agent-status', { style: `${HINT_STYLE} display: flex; align-items: center; gap: 6px;` });
				if (state.running) {
					append(statusRow, $(`span${ThemeIcon.asCSSSelector(Codicon.loading)}.codicon-modifier-spin`, { 'aria-hidden': 'true' }));
				}
				append(statusRow, $('span.ai-agent-status-text', { style: `flex: 1; min-width: 0;${state.running ? ` ${ONE_LINE}` : ''}` }));
				return statusRow;
			}, update: row => {
				const el = row.lastElementChild ?? row;
				setText(el, statusText);
				if (state.running) {
					el.setAttribute('title', statusText);
				}
			}
		});
		// CI-191: the rounds of a continued task and the saved progress
		parts.push(stillBy('usage', [state.round, state.cached], host => renderUsageAndProgress(host, state, rec)));
		// CI-168: the tools the run used
		const tools = state.running ? toolsUsedOfTrace(state.trace) : (rec!.trace.length ? toolsUsedOfTrace(rec!.trace) : (state.toolsUsed ?? []));
		parts.push(...usePart(view, rec, tools));
	}
	if (state.openLog) {
		parts.push(still('log', state.runList?.key, () => {
			const row = $('div.acc-row.ai-agent-log-row', { style: 'display: flex;' });
			const open = append(row, accButton('Open run log', 'secondary', { icon: Codicon.output, small: true, className: 'ai-agent-open-log-btn', attrs: { title: 'Every step of this run by plan item, also while it runs' } })) as HTMLButtonElement;
			open.onclick = e => {
				e.preventDefault();
				e.stopPropagation();
				view.state.openLog?.();
			};
			if (state.runList) {
				row.classList.add('ai-agent-log-split');
				append(row, runListButton(() => view.state.runList));
			}
			return row;
		}));
	}
	if (state.running && state.reach) {
		const reach = state.reach;
		parts.push({
			key: 'reach', sig: reach.error, create: () => {
				const box = $('div.ai-agent-reach', { role: 'status', style: 'display: flex; flex-direction: column; gap: 4px; font-size: 12px;' });
				append(box, $('div.ai-agent-reach-text', { style: 'overflow-wrap: anywhere;' }));
				appendOriginalError(box, reach.error);
				return box;
			}, update: box => setText(box.firstElementChild ?? box, reachStatusText(reach, Date.now()))
		});
	}
	if (rec && !done) {
		parts.push(stillBy('error', view.job, host => renderRunError(host, rec, view.copy, whole)));
	}
	if (state.running && state.permissionRequest) {
		// CI-202: the run waits for the user's answer (the same request view as Agent Central). CI-248: made once per
		// request (what the user types in it stays), inside the page (its countdown stops when it is not)
		const request = state.permissionRequest;
		parts.push({
			key: 'permission', sig: request.id, create: () => $('div.ai-agent-permission-host'), update: host => {
				if (!host.firstChild) {
					renderPermissionRequest(host, request, a => permissionRequests.answer(request.id, a));
				}
			}
		});
	}
	parts.push({
		key: 'answer', sig: JSON.stringify([!!answer.text, answer.json, !!state.starting, !!state.startWaits, view.job === 'shown' && !state.running]), create: () => {
			const answerWrap = $('div.ai-agent-answer-wrap', { style: 'position: relative; min-width: 0;' });
			const box = append(answerWrap, $(`div.acc-output.ai-agent-answer${answer.json ? '.ai-agent-answer-json' : ''}`));
			view.format.release();
			if (state.running) {
				box.style.height = `${LIVE_ANSWER_PX}px`;
			}
			if (shownText) {
				if (!state.running) {
					if (answer.json) {
						box.textContent = shownText;
					} else {
						// UI-217: with Markdown it has the button "Format"; the links to steps work in both views
						const links = stepLinksOf(view);
						const hint = append(answerWrap, accShortenedHint());
						view.format.show(box, {
							text: shownText, hint,
							...(links ? { drawPlain: el => appendAnswerWithStepLinks(el, shownText, links), onFormatted: el => linkOwnStepLines(el, links) } : {})
						});
					}
					// UI-175: the answer's copy icon in the top right corner of the answer box (it stays there when the box scrolls)
					box.style.setProperty('padding-right', '34px', 'important');
					const copy = append(answerWrap, copyIconButton(view.copy, 'answer', 'Copy answer', 'Copy answer', 'ai-agent-copy-answer', true, () => answer.text));
					copy.style.cssText += 'position: absolute; top: 6px; right: 6px;';
				}
			} else if (state.running) {
				append(box, accOutputPlaceholder(state.startWaits ? 'The agent has not started yet. The answer appears here when it is done.' : state.starting ? 'The agent is starting. The answer appears here when it is done.' : 'The agent is working. The answer appears here when it is done.'));
			} else if (rec) {
				append(box, accOutputPlaceholder(done ? 'The agent gave an empty answer.' : 'No answer: the run did not finish. See the error above.'));
			} else {
				append(box, accOutputPlaceholder(state.emptyHint ?? AI_AGENT_NO_ANSWER_TEXT)).classList.add('ai-agent-run-empty');
			}
			return answerWrap;
		}, update: answerWrap => {
			if (state.running && answer.text && isHTMLElement(answerWrap.firstElementChild)) {
				const box = answerWrap.firstElementChild;
				// (its end is seen, unless the user scrolled up)
				const isAtEnd = box.scrollTop + box.clientHeight >= box.scrollHeight - 8;
				view.format.show(box, { text: answer.text, live: true });
				if (isAtEnd) {
					box.scrollTop = box.scrollHeight;
				}
			}
		}
	});
	drawKeyed(section, parts);
}

/** The steps of a run without a job (from before the agent engine, or its log is gone). */
function stepsPart(view: IRunView, trace: readonly IAiAgentTraceEntry[]): IKeyedPart {
	const callCount = trace.filter(t => (t.kind === 'tool' || t.kind === 'blocked') && !t.sub).length;
	return recordPart(view, 'steps', 'ai-agent-steps', `All steps (${callCount})`,
		() => trace.map((t, index): IKeyedPart => ({ key: String(index), sig: `${objectSig(t)}:${t.text?.length ?? 0}:${t.args?.length ?? 0}`, row: true, create: () => traceRow(view, t, index) })),
		view.budget,
		// CI-168 / UI-173 / UI-174: "Copy all steps" (the whole run); clicking it never opens or closes the list.
		// UI-175: the only copy-all button of the card, also while the run goes on (every step so far, read at the click)
		() => copyRunButton(view.copy, () => view.state, 'steps', 'ai-agent-copy-log ai-agent-copy-all-steps', view.state.running ? 'Copy all steps (so far)' : 'Copy all steps'));
}

/** One step of "All steps". */
function traceRow(view: IRunView, t: IAiAgentTraceEntry, index: number): HTMLElement {
	const { kept, copy: copyCtx } = view;
	const head = stepTitle(t);
	const item = $('details.ai-agent-step', { 'data-kind': t.kind, ...(kept.rows.has(index) ? { open: '' } : {}) }) as HTMLDetailsElement;
	item.addEventListener('toggle', () => { if (item.open) { kept.rows.add(index); } else { kept.rows.delete(index); } });
	const summary = append(item, $('summary', { style: 'cursor: pointer; font-size: 12px; display: flex; gap: 6px; align-items: center;' }));
	if (head.blocked) {
		const pill = append(summary, head.skipped ? accPill('Skipped', 'neutral', Codicon.debugStepOver, { title: SKIPPED_READ_WORDS }) : accPill('Not allowed', 'warning', Codicon.circleSlash));
		if (head.skipped) {
			// neutral, not the blue of the debug toolbar's icon
			(pill.firstElementChild as HTMLElement).style.color = 'inherit';
		}
	}
	if (t.sub) {
		// CI-193: nested under the step that called the helper, labelled with the model that made it
		item.classList.add('ai-agent-sub-step');
		item.setAttribute('data-sub-model', t.sub.model);
		item.style.marginLeft = '18px';
		const isAnswerCheck = t.sub.tool === ANSWER_CHECK;
		const isRef = t.sub.tool === REFERENCE_CHECK || isAnswerCheck;
		const isCheck = t.sub.tool === COMPLETION_CHECK || t.sub.tool === DELIVERY_CHECK || isRef;
		if (isCheck) {
			item.classList.add('ai-agent-check-step');
			item.style.marginLeft = '0';
		}
		if (isRef) {
			// CI-201: the reference check (no model): "Not found" in the warning color when something was missing
			// CI-215: the answer check (no model) has its own class and is always a warning (it only shows up with a finding)
			item.classList.add(isAnswerCheck ? 'ai-agent-answer-check-step' : 'ai-agent-reference-check-step');
		}
		const refMissing = isAnswerCheck || (isRef && / [1-9]\d* not found/.test((t.text || '').split('\n')[0]));
		const pill = append(summary, accPill(isRef ? 'No model' : t.sub.model, isCheck ? (t.isError || refMissing ? 'warning' : 'neutral') : 'neutral', isRef ? Codicon.references : isCheck ? Codicon.checklist : Codicon.search, { title: isAnswerCheck ? `${subStepLabel(t.sub)}: files the answer marks as done were looked for in the commits, diffs and file changes of this run, and its estimates were recomputed` : isRef ? `${subStepLabel(t.sub)}: the file paths and code names of the answer and of the documents the agent wrote were looked up in the project map of its folders` : t.sub.tool === DELIVERY_CHECK ? `${subStepLabel(t.sub)}: the plan, the steps and the changes were reviewed against the request, without the agent's own answer` : isCheck ? `${subStepLabel(t.sub)}: the answer was checked against the goal by the model ${t.sub.model}` : `${subStepLabel(t.sub)}: this step was made by the Fast model ${t.sub.model}` }));
		pill.classList.add('ai-agent-sub-step-model');
		pill.style.flex = 'none';
	}
	append(summary, $('span.ai-agent-step-title', { style: `flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;${t.kind === 'thinking' ? ' opacity: 0.7;' : ''}` }, head.text));
	// UI-173: each step row has a copy button: the step's complete text (arguments and full result), never the
	// shortened title. UI-175: a small icon button, so the title keeps the width
	append(summary, copyIconButton(copyCtx, `step:${index}`, 'Copy this step', 'Copy this step', 'ai-agent-step-copy', true, () => {
		const state = view.state;
		if (state.loadFull && !state.running) {
			// UI-173: the same step of the full record (a node keeps the last steps; they line up from the end)
			const shown = traceOf(state).length;
			return state.loadFull().then(full => {
				const at = full.record.trace.length - shown + index;
				const step = full.record.trace[at] ?? t;
				return full.note && isTrimmedStep(step) ? `${formatAiAgentStep(step)}\n\n${full.note}` : formatAiAgentStep(step);
			});
		}
		return formatAiAgentStep(t);
	}));
	const body = append(item, $('div', { style: 'display: flex; flex-direction: column; gap: 4px; padding: 4px 0 6px 14px;' }));
	const fill = () => {
		if (body.firstChild) {
			return;
		}
		if (t.args) {
			append(body, $('div', { style: LABEL_STYLE }, t.sub?.tool === COMPLETION_CHECK || t.sub?.tool === DELIVERY_CHECK ? 'Sent to the check' : t.sub?.tool === REFERENCE_CHECK || t.sub?.tool === ANSWER_CHECK ? 'Checked' : 'Arguments'));
			append(body, $('pre', { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 200px; overflow: auto;` }, t.args));
		}
		if (t.text) {
			append(body, $('div', { style: LABEL_STYLE }, t.sub?.tool === REFERENCE_CHECK || t.sub?.tool === ANSWER_CHECK ? `Result${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}` : t.sub?.tool === COMPLETION_CHECK || t.sub?.tool === DELIVERY_CHECK ? `Verdict${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}` : t.kind === 'blocked' ? 'Why the call was not run' : t.kind === 'tool' ? `Result${t.durationMs !== undefined ? ` (${durationText(t.durationMs)})` : ''}` : 'Text'));
			const reason = t.kind === 'blocked' ? notRunReason(notRunOf(t)) : undefined;
			if (reason) {
				// CI-246: who or what stopped it: the user, no answer, a setting, a protected location, or a skipped repeat
				append(body, $('div.ai-agent-step-not-run-reason', { style: 'font-size: 12px;' }, reason));
			}
			append(body, $('pre', { style: `${MONO} font-size: 11px; white-space: pre-wrap; word-break: break-word; margin: 0; max-height: 240px; overflow: auto;` }, t.text));
		}
	};
	if (index < LAZY_FROM || item.open) {
		fill();
	} else {
		summary.addEventListener('click', fill); // (before it opens, so it never shows empty)
		item.addEventListener('toggle', fill);
	}
	return item;
}

type RecordKey = 'notes' | 'changes' | 'steps' | 'look' | 'use';

/** UI-175: what the user opened in a running card (the step list, step rows, "Show all N" lists), kept across re-renders. */
interface IOpenState {
	running: boolean;
	/** UI-223: the records at the bottom of the card that are open. */
	readonly opened: Set<RecordKey>;
	readonly rows: Set<number>;
	readonly more: Set<string>;
	/** UI-188: the timeline steps the user opened */
	readonly intent: Set<number>;
}
const openStates = new WeakMap<HTMLElement, IOpenState>();
/** UI-208: the same per card, for a page that is drawn anew. */
const lastOpenStates = new Map<string, IOpenState>();

/** UI-175: the open state of `parent`'s run view: kept while the card stays running, new otherwise. */
function openStateOf(parent: HTMLElement, running: boolean, viewKey: string | undefined): IOpenState {
	const mine = openStates.get(parent);
	if (mine && mine.running && running) {
		return mine;
	}
	const old = mine ?? (viewKey ? lastOpenStates.get(viewKey) : undefined);
	// (the steps of a new run are others)
	const same = !!old && (old.running || !running);
	// UI-208: a run that ends stays in the view the user chose
	const fresh: IOpenState = { running, opened: new Set(old?.opened), rows: new Set(same ? old.rows : []), more: new Set(old?.more), intent: new Set(old?.intent.has(treeKey.flat) ? [...old.intent].filter(k => k < treeKey.steps(0) || k === treeKey.flat) : []) };
	openStates.set(parent, fresh);
	if (viewKey) {
		lastOpenStates.delete(viewKey);
		lastOpenStates.set(viewKey, fresh);
		if (lastOpenStates.size > 1000) { // (UI-264: cards, not tickets: a long ticket alone has twenty)
			lastOpenStates.delete([...lastOpenStates.keys()][0]);
		}
	}
	return fresh;
}

/** UI-175: per run view parent: whether a mouse press is going on in it, and the drawing held until it ends. */
const pressState = new WeakMap<HTMLElement, { pressed: boolean; pending?: () => void }>();

function holdWhilePressed(parent: HTMLElement, redraw: () => void): boolean {
	let st = pressState.get(parent);
	if (!st) {
		const created: { pressed: boolean; pending?: () => void } = { pressed: false };
		st = created;
		pressState.set(parent, created);
		parent.addEventListener('pointerdown', () => {
			created.pressed = true;
			const win = parent.ownerDocument.defaultView;
			let safety: ReturnType<typeof setTimeout> | undefined = undefined;
			const release = () => {
				win?.removeEventListener('pointerup', release, true);
				win?.removeEventListener('pointercancel', release, true);
				if (safety !== undefined) {
					clearTimeout(safety);
				}
				// after the click of this press
				setTimeout(() => {
					created.pressed = false;
					const pending = created.pending;
					created.pending = undefined;
					pending?.();
				}, 0);
			};
			win?.addEventListener('pointerup', release, true);
			win?.addEventListener('pointercancel', release, true);
			// never hold longer than 3 s (a press that ends outside the window)
			safety = setTimeout(release, 3000);
		}, true);
	}
	if (st.pressed) {
		st.pending = redraw;
		return true;
	}
	return false;
}

/** CI-191: "10 to 86400" or "at least 1" (steps and tokens have no upper bound). */
function rangeWords(r: { readonly min: number; readonly max: number }): string {
	return r.max === AI_AGENT_NO_MAX ? `at least ${r.min}` : `${r.min} to ${r.max}`;
}

/** CI-191: "1,234,567" */
function fullNumber(n: number): string {
	return Math.round(n).toLocaleString('en-US');
}

/**
 * CI-191: under the status line: the tokens of the run with the cached part and what counted toward the limit; for a
 * continued task the round and the totals of all rounds; when the run saved its progress, what Continue does.
 */
/** UI-249: the tokens (CI-191: with the cached part), those of each model (CI-193) and the tools: one line, closed until the user opens it. */
function usePart(view: IRunView, rec: IAiAgentRunRecord | undefined, tools: readonly string[]): IKeyedPart[] {
	const { tokens, models } = rec ? aiAgentUsageLines(rec) : {};
	const line = (key: string, cls: string, text: string | undefined, attrs?: Record<string, string>) => text ? [still(key, text, () => $(`div.${cls}`, { style: `${HINT_STYLE} overflow-wrap: anywhere;`, ...attrs }, text))] : [];
	const lines = [
		...line('tokens', 'ai-agent-usage-line', tokens, { 'data-cached': String(rec?.usage.cached ?? 0) }), ...line('models', 'ai-agent-usage-models', models),
		...line('tools', 'ai-agent-tools-used', tools.length ? `Tools used: ${tools.join(', ')}` : undefined)
	];
	return lines.length ? [recordPart(view, 'use', 'ai-agent-use', !tools.length ? 'Tokens' : tokens ? `Tokens and tools used (${tools.length})` : `Tools used (${tools.length})`, () => lines, undefined, undefined, 'info', true)] : [];
}

function renderUsageAndProgress(section: HTMLElement, state: IAiAgentRunViewState, rec: IAiAgentRunRecord | undefined): void {
	const lines = append(section, $('div.ai-agent-usage', { style: `${HINT_STYLE} display: flex; flex-direction: column; gap: 2px;` }));
	if (state.running) {
		if (state.round || state.cached) {
			append(lines, $('div.ai-agent-usage-line', { style: ONE_LINE }, `${state.round ? `Round ${state.round} (continued). ` : ''}${state.cached ? `Cached input so far: ${fullNumber(state.cached)} tokens.` : ''}`.trim()));
		}
		return;
	}
	if (!rec) {
		return;
	}
	const usage = aiAgentUsageLines(rec);
	if (usage.rounds) {
		append(lines, $('div.ai-agent-rounds-line', { 'data-round': String(rec.round) }, usage.rounds));
	}
	if (usage.progress) {
		append(lines, $('div.ai-agent-progress-saved', { style: 'display: flex; gap: 6px; align-items: center; color: var(--vscode-foreground);' },
			$(`span${ThemeIcon.asCSSSelector(Codicon.save)}`, { 'aria-hidden': 'true' }),
			$('span', undefined, usage.progress)));
	}
}
