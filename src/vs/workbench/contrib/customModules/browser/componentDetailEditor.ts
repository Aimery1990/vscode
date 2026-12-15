/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode, Dimension } from '../../../../base/browser/dom.js';
import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { componentDetailToMarkdown, IComponentDetail } from '../common/componentDetail.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ComponentDetailEditorInput } from './componentDetailEditorInput.js';
import { componentTags } from '../../market/common/marketCatalog.js';
import { deleteConfirmDetail, marketInstalledState } from '../../market/common/marketInstalled.js';
import { IMarketComponentUsage, IMarketInstallService } from '../../market/common/marketInstallService.js';

/**
 * UI-77: one scrollable page with everything about a component type: overview, facts, inputs, outputs (published
 * variables), runtime pipeline, configuration, reference syntax, tips and notes. Replaces the inline details of the
 * Market list and the old "Full Guide" modal.
 */

const STYLE = `
.monaco-workbench .anyag-cdt:focus:not(:focus-visible) { outline: none; }
.anyag-cdt { height: 100%; overflow: auto; box-sizing: border-box; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-size: 13px; line-height: 1.5; }
.anyag-cdt-page { max-width: 880px; margin: 0 auto; padding: 20px 24px 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 22px; }
.anyag-cdt-header { display: flex; align-items: flex-start; gap: 12px; }
.anyag-cdt-header-icon { font-size: 28px !important; color: var(--vscode-symbolIcon-moduleForeground, var(--vscode-foreground)); flex-shrink: 0; margin-top: 2px; }
.anyag-cdt-header-text { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1 1 auto; }
.anyag-cdt-copy { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--vscode-icon-foreground, var(--vscode-foreground)); cursor: pointer; }
.anyag-cdt-copy:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-cdt-copy:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-cdt-copy.copied { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green, var(--vscode-foreground))); }
.anyag-cdt-copy .codicon { font-size: 16px; }
.anyag-cdt-title { margin: 0; font-size: 20px; font-weight: 600; line-height: 1.3; overflow-wrap: anywhere; }
.anyag-cdt-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.anyag-cdt-chip { font-size: 11px; line-height: 16px; padding: 0 6px; border-radius: 3px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); color: var(--vscode-descriptionForeground); }
.anyag-cdt-chip.builtin { border-color: transparent; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.anyag-cdt-purpose { color: var(--vscode-descriptionForeground); }
.anyag-cdt-market { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.anyag-cdt-market-state { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--vscode-descriptionForeground); }
.anyag-cdt-market-state .codicon { font-size: 14px; }
.anyag-cdt-market-state.installed .codicon { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green, var(--vscode-foreground))); }
.anyag-cdt-btn { display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: 12px; padding: 3px 12px; border-radius: 4px; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent); }
.anyag-cdt-btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.anyag-cdt-btn.primary:hover { background: var(--vscode-button-hoverBackground); }
.anyag-cdt-btn.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.anyag-cdt-btn.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-cdt-btn:disabled { opacity: 0.6; cursor: default; }
.anyag-cdt-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.anyag-cdt-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.anyag-cdt-tag { font-size: 11px; line-height: 16px; padding: 0 6px; border-radius: 8px; background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.12)); color: var(--vscode-foreground); }
.anyag-cdt-usage { font-size: 12px; color: var(--vscode-descriptionForeground); }
.anyag-cdt-section { display: flex; flex-direction: column; gap: 8px; }
.anyag-cdt-h { display: flex; align-items: center; gap: 8px; margin: 0; padding-bottom: 4px; font-size: 13px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); }
.anyag-cdt-h .codicon { font-size: 14px; color: var(--vscode-textLink-foreground); }
.anyag-cdt-count { font-weight: 400; letter-spacing: 0; padding: 0 6px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 11px; line-height: 16px; }
.anyag-cdt-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.anyag-cdt-muted { color: var(--vscode-descriptionForeground); }
.anyag-cdt-facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 16px; margin: 0; }
.anyag-cdt-facts dt { color: var(--vscode-descriptionForeground); }
.anyag-cdt-facts dd { margin: 0; overflow-wrap: anywhere; }
.anyag-cdt-props { display: flex; flex-direction: column; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); border-radius: 4px; }
.anyag-cdt-prop { display: flex; flex-direction: column; gap: 2px; padding: 8px 12px; }
.anyag-cdt-prop + .anyag-cdt-prop { border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.18)); }
.anyag-cdt-prop-head { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.anyag-cdt-mono { font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; overflow-wrap: anywhere; }
.anyag-cdt-prop-name { font-weight: 600; }
.anyag-cdt-req { font-size: 11px; line-height: 16px; padding: 0 6px; border-radius: 3px; border: 1px solid var(--vscode-inputValidation-warningBorder, rgba(234, 179, 8, 0.6)); color: var(--vscode-foreground); }
.anyag-cdt-prop-desc { color: var(--vscode-descriptionForeground); overflow-wrap: anywhere; }
.anyag-cdt-steps { display: flex; flex-direction: column; gap: 8px; margin: 0; padding: 0; list-style: none; }
.anyag-cdt-step { display: flex; flex-direction: column; gap: 2px; padding: 8px 12px; border-left: 2px solid var(--vscode-textLink-foreground); background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.08)); }
.anyag-cdt-step-title { font-weight: 600; }
.anyag-cdt-sub { font-weight: 600; margin-top: 4px; }
.anyag-cdt-config { display: grid; grid-template-columns: minmax(120px, 220px) 1fr; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); border-radius: 4px; }
.anyag-cdt-config > div { padding: 6px 12px; overflow-wrap: anywhere; }
.anyag-cdt-config > div:nth-child(n+3) { border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.18)); }
.anyag-cdt-config-name { font-weight: 600; }
.anyag-cdt-syntax { display: flex; flex-wrap: wrap; gap: 6px; }
.anyag-cdt-code { font-family: var(--vscode-editor-font-family, monospace); font-size: 12px; padding: 2px 8px; border-radius: 3px; background: var(--vscode-textCodeBlock-background, rgba(128, 128, 128, 0.15)); color: var(--vscode-textPreformat-foreground, var(--vscode-foreground)); white-space: pre-wrap; overflow-wrap: anywhere; max-width: 100%; box-sizing: border-box; }
.anyag-cdt-list { display: flex; flex-direction: column; gap: 6px; margin: 0; padding: 0; list-style: none; }
.anyag-cdt-list li { display: flex; align-items: flex-start; gap: 8px; overflow-wrap: anywhere; }
.anyag-cdt-list li .codicon { flex-shrink: 0; margin-top: 3px; color: var(--vscode-descriptionForeground); }
.anyag-cdt.narrow .anyag-cdt-page { padding: 14px 12px 28px; }
.anyag-cdt.narrow .anyag-cdt-config { grid-template-columns: 1fr; }
.anyag-cdt.narrow .anyag-cdt-config > div:nth-child(n+2) { border-top: none; }
.anyag-cdt.narrow .anyag-cdt-config > .anyag-cdt-config-name:nth-child(n+3) { border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.18)); }
.anyag-cdt.narrow .anyag-cdt-facts { grid-template-columns: 1fr; gap: 0; }
.anyag-cdt.narrow .anyag-cdt-facts dd { margin-bottom: 4px; }
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

const COPY_TITLE = 'Copy all information';
const COPIED_TITLE = 'Copied';
const COPIED_MS = 1500;

/**
 * UI-153: the Market part of a component's detail page (Get / Delete, tags, where it is used). Absent for a Reusable
 * Class (not a Market App).
 */
export interface IComponentDetailMarket {
	readonly tags: readonly string[];
	isInstalled(): boolean;
	readonly onDidChange: Event<void>;
	/** Installs the component (no download: every component ships with the app). */
	get(): Promise<void>;
	/** Deletes the component; asks first when something uses it. Resolves false when the user cancelled. */
	delete(): Promise<boolean>;
	/** Templates / workflows on this computer that use it. */
	usage(): Promise<IMarketComponentUsage>;
}

/** "Used in 3 templates / 1 workflow on this computer" (UI-153). */
export function usageLine(usage: IMarketComponentUsage): string {
	const t = usage.templates.length;
	const w = usage.workflows.length;
	return `Used in ${t} template${t === 1 ? '' : 's'} / ${w} workflow${w === 1 ? '' : 's'} on this computer`;
}

function renderMarketBar(headerText: HTMLElement, market: IComponentDetailMarket, disposables?: DisposableStore): void {
	const bar = append(headerText, $('div.anyag-cdt-market'));
	const tags = append(headerText, $('div.anyag-cdt-tags', { 'aria-label': 'Tags' }));
	for (const tag of market.tags) {
		append(tags, $('span.anyag-cdt-tag', { 'data-tag': tag, title: `Tag: ${tag}` })).textContent = tag;
	}
	const usageEl = append(headerText, $('div.anyag-cdt-usage', { title: 'Templates (global and workspace copies) and workflow canvases on this computer that have a card of this component' }));
	usageEl.textContent = 'Checking where it is used...';
	let usageSeq = 0;
	const refreshUsage = () => {
		const seq = ++usageSeq;
		market.usage().then(u => {
			if (seq === usageSeq) {
				usageEl.textContent = usageLine(u);
				usageEl.dataset.templates = String(u.templates.length);
				usageEl.dataset.workflows = String(u.workflows.length);
				usageEl.title = [...u.templates.map(n => `Template: ${n}`), ...u.workflows.map(n => `Workflow: ${n}`)].join('\n') || 'No template or workflow on this computer uses it.';
			}
		}, () => { if (seq === usageSeq) { usageEl.textContent = 'Could not check where it is used.'; } });
	};
	const draw = () => {
		clearNode(bar);
		const installed = market.isInstalled();
		bar.dataset.installed = String(installed);
		const state = append(bar, $(`span.anyag-cdt-market-state${installed ? '.installed' : ''}`));
		append(state, $(ThemeIcon.asCSSSelector(installed ? Codicon.passFilled : Codicon.circleLargeOutline)));
		append(state, $('span')).textContent = installed ? 'Installed' : 'Not installed';
		const btn = append(bar, $<HTMLButtonElement>(`button.anyag-cdt-btn.${installed ? 'secondary.anyag-cdt-delete' : 'primary.anyag-cdt-get'}`, {
			type: 'button',
			title: installed ? 'Delete this component: it is no longer offered for new cards; existing cards keep working' : 'Get this component: it is offered again for new cards'
		}));
		append(btn, $(ThemeIcon.asCSSSelector(installed ? Codicon.trash : Codicon.cloudDownload)));
		append(btn, $('span')).textContent = installed ? 'Delete' : 'Get';
		btn.onclick = async () => {
			btn.disabled = true;
			try {
				await (installed ? market.delete() : market.get());
			} finally {
				btn.disabled = false;
			}
		};
	};
	draw();
	refreshUsage();
	disposables?.add(market.onDidChange(() => draw()));
}

/**
 * Renders the detail page of a component into `parent` (exported for tests). With `copy`, the header gets a
 * "Copy all information" icon button (UI-78) that hands the page as Markdown to `copy`. With `market` (UI-153), the
 * header gets Get / Delete, the tags and where the component is used.
 */
export function renderComponentDetail(parent: HTMLElement, d: IComponentDetail, copy?: (markdown: string) => Promise<void>, disposables?: DisposableStore, market?: IComponentDetailMarket): void {
	const page = append(parent, $('div.anyag-cdt-page', { 'data-type': d.type }));

	// Header
	const header = append(page, $('div.anyag-cdt-header'));
	append(header, $(`span.anyag-cdt-header-icon${ThemeIcon.asCSSSelector(d.icon)}`));
	const headerText = append(header, $('div.anyag-cdt-header-text'));
	append(headerText, $('h1.anyag-cdt-title')).textContent = d.name;
	const chips = append(headerText, $('div.anyag-cdt-chips'));
	// UI-152: no Input / Processing / ... category chip; the group chip says what the component is
	if (d.group) {
		append(chips, $('span.anyag-cdt-chip', { title: 'Group' })).textContent = d.group;
	}
	if (d.builtIn) {
		append(chips, $('span.anyag-cdt-chip.builtin', { title: 'Ships with AnyAgent' })).textContent = 'Built-in';
	}
	if (d.purpose && d.purpose !== d.summary) {
		append(headerText, $('div.anyag-cdt-purpose')).textContent = d.purpose;
	}
	if (market) {
		renderMarketBar(headerText, market, disposables);
	}
	if (copy) {
		const btn = append(header, $<HTMLButtonElement>('button.anyag-cdt-copy', { type: 'button', title: COPY_TITLE, 'aria-label': COPY_TITLE }));
		const icon = append(btn, $(ThemeIcon.asCSSSelector(Codicon.copy)));
		let timer: ReturnType<typeof setTimeout> | undefined;
		const setState = (copied: boolean) => {
			icon.className = ThemeIcon.asClassName(copied ? Codicon.check : Codicon.copy);
			btn.classList.toggle('copied', copied);
			btn.title = copied ? COPIED_TITLE : COPY_TITLE;
			btn.setAttribute('aria-label', copied ? COPIED_TITLE : COPY_TITLE);
		};
		disposables?.add({ dispose: () => { if (timer) { clearTimeout(timer); } } });
		btn.onclick = async () => {
			await copy(componentDetailToMarkdown(d));
			setState(true);
			if (timer) {
				clearTimeout(timer);
			}
			timer = setTimeout(() => { timer = undefined; setState(false); }, COPIED_MS);
		};
	}

	const section = (id: string, icon: ThemeIcon, title: string, count?: number): HTMLElement => {
		const sec = append(page, $(`section.anyag-cdt-section.anyag-cdt-${id}`, { 'data-section': id }));
		const h = append(sec, $('h2.anyag-cdt-h'));
		append(h, $(ThemeIcon.asCSSSelector(icon)));
		append(h, $('span.anyag-cdt-h-text')).textContent = title;
		if (count !== undefined) {
			append(h, $('span.anyag-cdt-count')).textContent = String(count);
		}
		return sec;
	};
	const text = (sec: HTMLElement, value: string, cls = '') => { append(sec, $(`p.anyag-cdt-text${cls}`)).textContent = value; };

	// 1. Overview
	const overview = section('overview', Codicon.info, 'Overview');
	text(overview, d.summary);
	if (d.description) {
		text(overview, d.description, '.anyag-cdt-muted');
	}
	const facts = append(overview, $('dl.anyag-cdt-facts'));
	const fact = (key: string, value: string) => {
		append(facts, $('dt')).textContent = key;
		append(facts, $('dd')).textContent = value;
	};
	fact('Type', d.type);
	if (d.group) {
		fact('Group', d.group);
	}
	fact('Use in', d.usableIn.join(', '));
	fact('Source', d.source);

	// 2. Inputs
	const inputs = section('inputs', Codicon.settingsGear, 'Inputs', d.inputs.length);
	if (!d.inputs.length) {
		text(inputs, 'No settings besides the title.', '.anyag-cdt-muted');
	} else {
		const list = append(inputs, $('div.anyag-cdt-props', { role: 'list' }));
		for (const input of d.inputs) {
			const row = append(list, $('div.anyag-cdt-prop.anyag-cdt-input', { role: 'listitem', 'data-name': input.name }));
			const head = append(row, $('div.anyag-cdt-prop-head'));
			append(head, $('span.anyag-cdt-mono.anyag-cdt-prop-name')).textContent = input.name;
			append(head, $('span.anyag-cdt-chip.anyag-cdt-mono')).textContent = input.kind;
			if (input.required) {
				append(head, $('span.anyag-cdt-req')).textContent = 'Required';
			}
			if (input.defaultValue !== undefined && input.defaultValue !== '') {
				append(head, $('span.anyag-cdt-muted')).textContent = `Default: ${input.defaultValue}`;
			}
			append(row, $('div.anyag-cdt-prop-desc')).textContent = input.description;
			if (input.allowed?.length) {
				append(row, $('div.anyag-cdt-prop-desc')).textContent = `Allowed values: ${input.allowed.join(', ')}`;
			}
		}
	}

	// 3. Outputs (published variables)
	const outputs = section('outputs', Codicon.symbolVariable, 'Outputs (published variables)', d.outputs.length);
	if (!d.outputs.length) {
		text(outputs, 'Publishes no variable.', '.anyag-cdt-muted');
	} else {
		const list = append(outputs, $('div.anyag-cdt-props', { role: 'list' }));
		for (const output of d.outputs) {
			const row = append(list, $('div.anyag-cdt-prop.anyag-cdt-output', { role: 'listitem' }));
			const head = append(row, $('div.anyag-cdt-prop-head'));
			append(head, $('span.anyag-cdt-mono.anyag-cdt-prop-name')).textContent = output.name;
			if (output.type) {
				append(head, $('span.anyag-cdt-chip.anyag-cdt-mono')).textContent = output.type;
			}
			if (output.description) {
				append(row, $('div.anyag-cdt-prop-desc')).textContent = output.description;
			}
			if (output.example) {
				append(row, $('div.anyag-cdt-prop-desc.anyag-cdt-mono')).textContent = `Example: ${output.example}`;
			}
		}
	}

	// 4. Runtime pipeline
	const run = section('pipeline', Codicon.playCircle, 'How it runs');
	append(run, $('div.anyag-cdt-sub')).textContent = d.pipeline.headline;
	const steps = append(run, $('ol.anyag-cdt-steps'));
	for (const st of d.pipeline.steps) {
		const li = append(steps, $('li.anyag-cdt-step'));
		append(li, $('div.anyag-cdt-step-title')).textContent = st.step;
		append(li, $('div.anyag-cdt-prop-desc')).textContent = st.detail;
	}
	if (d.pipeline.downstreamPassing) {
		append(run, $('div.anyag-cdt-sub')).textContent = 'Downstream workflow propagation';
		text(run, d.pipeline.downstreamPassing);
	}

	// 5. Configuration (designer rows)
	if (d.configuration.length) {
		const config = section('configuration', Codicon.settings, 'Designer configuration', d.configuration.length);
		const grid = append(config, $('div.anyag-cdt-config', { role: 'table' }));
		for (const row of d.configuration) {
			append(grid, $('div.anyag-cdt-config-name', { role: 'cell' })).textContent = row.name;
			append(grid, $('div.anyag-cdt-muted', { role: 'cell' })).textContent = row.desc;
		}
	}

	// 6. Reference syntax
	const syntax = section('syntax', Codicon.code, 'Variable reference syntax');
	if (d.syntaxExamples.length) {
		const chipsEl = append(syntax, $('div.anyag-cdt-syntax'));
		for (const ex of d.syntaxExamples) {
			append(chipsEl, $('code.anyag-cdt-code')).textContent = ex;
		}
	}
	if (d.variableResolution) {
		text(syntax, d.variableResolution, '.anyag-cdt-muted');
	}

	// 7. Tips and notes
	if (d.tips.length || d.notes.length) {
		const tips = section('tips', Codicon.lightbulb, 'Tips and notes', d.tips.length + d.notes.length);
		const list = append(tips, $('ul.anyag-cdt-list'));
		for (const tip of d.tips) {
			const li = append(list, $('li.anyag-cdt-tip'));
			append(li, $(ThemeIcon.asCSSSelector(Codicon.lightbulb)));
			append(li, $('span')).textContent = tip;
		}
		for (const note of d.notes) {
			const li = append(list, $('li.anyag-cdt-note'));
			append(li, $(ThemeIcon.asCSSSelector(Codicon.note)));
			append(li, $('span')).textContent = note;
		}
	}
}

export class ComponentDetailEditor extends EditorPane {
	static readonly ID = 'workbench.editor.anyagentComponentDetail';

	private _root: HTMLElement | undefined;
	private readonly _renderDisposables = this._register(new DisposableStore());

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IClipboardService private readonly _clipboardService: IClipboardService,
		@IMarketInstallService private readonly _market: IMarketInstallService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService
	) {
		super(ComponentDetailEditor.ID, group, telemetryService, themeService, storageService);
	}

	protected createEditor(parent: HTMLElement): void {
		ensureStyle();
		this._root = append(parent, $('div.anyag-cdt', { tabIndex: 0, role: 'document', 'aria-label': 'Component details' }));
	}

	override async setInput(input: EditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		await super.setInput(input, options, context, token);
		if (!this._root || !(input instanceof ComponentDetailEditorInput)) {
			return;
		}
		clearNode(this._root);
		this._root.scrollTop = 0;
		this._renderDisposables.clear();
		renderComponentDetail(this._root, input.detail, text => this._clipboardService.writeText(text), this._renderDisposables, this._marketFor(input.detail));
	}

	/** UI-153: Get / Delete of a component (a Reusable Class is not a Market App: no Market part). */
	private _marketFor(d: IComponentDetail): IComponentDetailMarket | undefined {
		if (!d.builtIn) {
			return undefined;
		}
		const ref = { kind: 'component' as const, id: d.type };
		return {
			tags: componentTags(d.type),
			isInstalled: () => marketInstalledState.isInstalled(ref.kind, ref.id),
			onDidChange: this._market.onDidChange,
			usage: () => this._market.componentUsage(d.type),
			get: async () => {
				try {
					await this._market.install([ref], 'user');
				} catch (err) {
					this._notificationService.error(`Could not get ${d.name}. Original error: ${err instanceof Error ? err.message : String(err)}`);
				}
			},
			delete: async () => {
				const usage = await this._market.componentUsage(d.type).catch(() => ({ templates: [], workflows: [] }));
				const detail = deleteConfirmDetail(usage.templates.length, usage.workflows.length);
				if (detail) {
					const { confirmed } = await this._dialogService.confirm({
						type: 'warning',
						message: `Delete ${d.name}?`,
						detail,
						primaryButton: 'Delete',
						cancelButton: 'Cancel'
					});
					if (!confirmed) {
						return false;
					}
				}
				try {
					await this._market.uninstall(ref);
					return true;
				} catch (err) {
					this._notificationService.error(`Could not delete ${d.name}. Original error: ${err instanceof Error ? err.message : String(err)}`);
					return false;
				}
			}
		};
	}

	override clearInput(): void {
		this._renderDisposables.clear();
		if (this._root) {
			clearNode(this._root);
		}
		super.clearInput();
	}

	override focus(): void {
		super.focus();
		this._root?.focus();
	}

	layout(dimension: Dimension): void {
		if (this._root) {
			this._root.style.height = `${dimension.height}px`;
			this._root.style.width = `${dimension.width}px`;
			// narrow editor (e.g. split side by side): stack the two-column grids
			this._root.classList.toggle('narrow', dimension.width < 520);
		}
	}
}
