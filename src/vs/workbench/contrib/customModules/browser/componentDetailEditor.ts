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
import { ComponentDetailEditorInput } from './componentDetailEditorInput.js';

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
 * Renders the detail page of a component into `parent` (exported for tests). With `copy`, the header gets a
 * "Copy all information" icon button (UI-78) that hands the page as Markdown to `copy`.
 */
export function renderComponentDetail(parent: HTMLElement, d: IComponentDetail, copy?: (markdown: string) => Promise<void>, disposables?: DisposableStore): void {
	const page = append(parent, $('div.anyag-cdt-page', { 'data-type': d.type }));

	// Header
	const header = append(page, $('div.anyag-cdt-header'));
	append(header, $(`span.anyag-cdt-header-icon${ThemeIcon.asCSSSelector(d.icon)}`));
	const headerText = append(header, $('div.anyag-cdt-header-text'));
	append(headerText, $('h1.anyag-cdt-title')).textContent = d.name;
	const chips = append(headerText, $('div.anyag-cdt-chips'));
	if (d.category) {
		append(chips, $('span.anyag-cdt-chip', { title: 'Category' })).textContent = d.category;
	}
	if (d.group) {
		append(chips, $('span.anyag-cdt-chip', { title: 'Group' })).textContent = d.group;
	}
	if (d.builtIn) {
		append(chips, $('span.anyag-cdt-chip.builtin', { title: 'Ships with AnyAgent' })).textContent = 'Built-in';
	}
	if (d.purpose && d.purpose !== d.summary) {
		append(headerText, $('div.anyag-cdt-purpose')).textContent = d.purpose;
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
	fact('Category', d.group && d.category ? `${d.category} (${d.group})` : (d.category || d.group));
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
		@IClipboardService private readonly _clipboardService: IClipboardService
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
		renderComponentDetail(this._root, input.detail, text => this._clipboardService.writeText(text), this._renderDisposables);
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
