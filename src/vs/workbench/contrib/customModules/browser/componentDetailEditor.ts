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
import { ComponentPreviewView, componentDetailToMarkdown, IComponentDetail } from '../common/componentDetail.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { DisposableMap, DisposableStore, IDisposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { Event } from '../../../../base/common/event.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { ComponentDetailEditorInput } from './componentDetailEditorInput.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { getComponentCardPreviewFactory } from './componentCardPreview.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { componentTags } from '../../market/common/marketCatalog.js';
import { deleteConfirmDetail, marketInstalledState } from '../../market/common/marketInstalled.js';
import { IMarketComponentUsage, IMarketInstallService } from '../../market/common/marketInstallService.js';

/**
 * UI-77 / UI-164 / UI-165: the details page of a Market item (component, reusable class, template), laid out like an
 * extension page of VS Code. Plain user text only; the technical texts for the AI are never shown here.
 */

const STYLE = `
.monaco-workbench .anyag-cdt:focus:not(:focus-visible) { outline: none; }
.anyag-cdt { height: 100%; overflow: auto; box-sizing: border-box; color: var(--vscode-foreground); background: var(--vscode-editor-background); font-size: 13px; line-height: 1.5; }
.anyag-cdt-page { max-width: 1100px; margin: 0 auto; padding: 20px 24px 40px; box-sizing: border-box; display: flex; flex-direction: column; gap: 16px; }
.anyag-cdt-header { display: flex; align-items: flex-start; gap: 18px; }
.anyag-cdt-header-icon-box { flex-shrink: 0; width: 88px; height: 88px; display: flex; align-items: center; justify-content: center; border-radius: 12px; background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.12)); }
.anyag-cdt-header-icon { font-size: 56px !important; color: var(--vscode-textLink-foreground, var(--vscode-foreground)); }
.anyag-cdt-header-text { display: flex; flex-direction: column; gap: 6px; min-width: 0; flex: 1 1 auto; }
.anyag-cdt-copy { flex-shrink: 0; display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--vscode-icon-foreground, var(--vscode-foreground)); cursor: pointer; }
.anyag-cdt-copy:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-cdt-copy:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-cdt-copy.copied { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green, var(--vscode-foreground))); }
.anyag-cdt-copy .codicon { font-size: 16px; }
.anyag-cdt-title { margin: 0; font-size: 24px; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; }
.anyag-cdt-publisher { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12.5px; color: var(--vscode-descriptionForeground); }
.anyag-cdt-publisher-name { color: var(--vscode-textLink-foreground); }
.anyag-cdt-sep { opacity: 0.6; }
.anyag-cdt-chip { font-size: 11px; line-height: 16px; padding: 0 6px; border-radius: 3px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); color: var(--vscode-descriptionForeground); }
.anyag-cdt-chip.builtin { border-color: transparent; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.anyag-cdt-tagline { font-size: 13.5px; color: var(--vscode-foreground); overflow-wrap: anywhere; }
.anyag-cdt-market { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.anyag-cdt-market-state { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--vscode-descriptionForeground); }
.anyag-cdt-market-state .codicon { font-size: 14px; }
.anyag-cdt-market-state.installed .codicon { color: var(--vscode-testing-iconPassed, var(--vscode-charts-green, var(--vscode-foreground))); }
.anyag-cdt-btn { display: inline-flex; align-items: center; gap: 4px; font: inherit; font-size: 12px; padding: 3px 12px; border-radius: 2px; cursor: pointer; border: 1px solid var(--vscode-button-border, transparent); }
.anyag-cdt-btn.primary { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.anyag-cdt-btn.primary:hover { background: var(--vscode-button-hoverBackground); }
.anyag-cdt-btn.secondary { background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); }
.anyag-cdt-btn.secondary:hover { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-cdt-btn:disabled { opacity: 0.6; cursor: default; }
.anyag-cdt-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.anyag-cdt-tags { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.anyag-cdt-tag { font-size: 11px; line-height: 16px; padding: 0 6px; border-radius: 8px; background: var(--vscode-textBlockQuote-background, rgba(128, 128, 128, 0.12)); color: var(--vscode-foreground); }
.anyag-cdt-usage { font-size: 12px; color: var(--vscode-descriptionForeground); }
.anyag-cdt-tabs { display: flex; gap: 22px; border-bottom: 1px solid var(--vscode-panelSectionHeader-border, var(--vscode-widget-border, rgba(128, 128, 128, 0.25))); }
.anyag-cdt-tab { font: inherit; font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; padding: 6px 0 5px; margin-bottom: -1px; border: none; border-bottom: 1px solid transparent; background: transparent; color: var(--vscode-panelTitle-inactiveForeground, var(--vscode-descriptionForeground)); cursor: pointer; }
.anyag-cdt-tab:hover { color: var(--vscode-panelTitle-activeForeground, var(--vscode-foreground)); }
.anyag-cdt-tab[aria-selected="true"] { color: var(--vscode-panelTitle-activeForeground, var(--vscode-foreground)); border-bottom-color: var(--vscode-panelTitle-activeBorder, var(--vscode-focusBorder)); }
.anyag-cdt-tab:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 2px; }
.anyag-cdt-body { display: flex; align-items: flex-start; gap: 28px; }
.anyag-cdt-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 18px; }
.anyag-cdt-panel { display: flex; flex-direction: column; gap: 18px; }
.anyag-cdt-panel[hidden] { display: none; }
.anyag-cdt-aside { flex: 0 0 220px; display: flex; flex-direction: column; gap: 6px; font-size: 12px; }
.anyag-cdt-aside-title { font-size: 11px; font-weight: 600; letter-spacing: 0.04em; text-transform: uppercase; padding-bottom: 4px; border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); }
.anyag-cdt-facts { display: grid; grid-template-columns: max-content 1fr; gap: 4px 12px; margin: 0; }
.anyag-cdt-facts dt { color: var(--vscode-descriptionForeground); }
.anyag-cdt-facts dd { margin: 0; overflow-wrap: anywhere; }
.anyag-cdt-section { display: flex; flex-direction: column; gap: 8px; }
.anyag-cdt-h { margin: 0; font-size: 15px; font-weight: 600; }
.anyag-cdt-text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }
.anyag-cdt-muted { color: var(--vscode-descriptionForeground); }
.anyag-cdt-steps { margin: 0; padding-left: 22px; display: flex; flex-direction: column; gap: 4px; }
.anyag-cdt-features { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.anyag-cdt-preview-frame { border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.3)); border-radius: 6px; overflow: hidden; }
.anyag-cdt-preview-bar { display: flex; align-items: center; gap: 6px; padding: 4px 10px; font-size: 11px; color: var(--vscode-descriptionForeground); background: var(--vscode-sideBarSectionHeader-background, rgba(128, 128, 128, 0.08)); border-bottom: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.2)); }
.anyag-cdt-preview-bar .codicon { font-size: 13px; }
.anyag-cdt-preview-host { max-height: 560px; overflow: auto; background: var(--vscode-editor-background); }
.anyag-cdt-preview-host-setup { max-height: 640px; overflow: auto; background: var(--vscode-editor-background); }
.anyag-cdt-preview-host[hidden], .anyag-cdt-preview-host-setup[hidden] { display: none; }
.anyag-cdt-preview-host-setup .entity-setup-preview { pointer-events: none; }
.anyag-cdt-views { display: inline-flex; align-self: flex-start; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); border-radius: 4px; overflow: hidden; }
.anyag-cdt-view { font: inherit; font-size: 12px; padding: 3px 14px; border: none; background: transparent; color: var(--vscode-foreground); cursor: pointer; }
.anyag-cdt-view + .anyag-cdt-view { border-left: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); }
.anyag-cdt-view:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-cdt-view[aria-selected="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
.anyag-cdt-view:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-cdt-preview-host .entity-card-preview { pointer-events: none; }
.anyag-cdt-preview-empty { padding: 12px; }
.anyag-cdt.narrow .anyag-cdt-page { padding: 14px 12px 28px; }
.anyag-cdt.narrow .anyag-cdt-body { flex-direction: column; }
.anyag-cdt.narrow .anyag-cdt-aside { flex-basis: auto; width: 100%; }
.anyag-cdt.narrow .anyag-cdt-header-icon-box { width: 56px; height: 56px; }
.anyag-cdt.narrow .anyag-cdt-header-icon { font-size: 36px !important; }
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

const COPY_TITLE = 'Copy all information';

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
	const usageEl = append(headerText, $('div.anyag-cdt-usage', { title: 'Templates and workflow canvases on this computer that have a card of this component' }));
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

/** UI-165: the tabs of the page (VS Code extension page style). */
export type ComponentDetailTab = 'details' | 'features';
const TABS: readonly { readonly id: ComponentDetailTab; readonly label: string }[] = [
	{ id: 'details', label: 'Details' },
	{ id: 'features', label: 'Features' }
];

/** UI-166: the two views of the preview, "Set up" first. */
export const PREVIEW_VIEWS: readonly ComponentPreviewView[] = ['setup', 'use'];

/** UI-166: the label, the sentence saying who sees the view and when, and the frame caption of a preview view. */
export function previewViewText(kind: IComponentDetail['kind'], view: ComponentPreviewView): { readonly label: string; readonly sentence: string; readonly caption: string } {
	if (kind === 'template') {
		return view === 'setup'
			? { label: 'Set up', sentence: 'Template admins set up the template here: its cards and their settings.', caption: 'The template editor (preview, read-only)' }
			: { label: 'Use', sentence: 'A new ticket made from this template looks like this.', caption: 'A new ticket of this template (preview, read-only)' };
	}
	return view === 'setup'
		? { label: 'Set up', sentence: 'When you add this card to a template or a Freestyle ticket, you set it up here.', caption: 'The card\'s settings (preview, read-only)' }
		: { label: 'Use', sentence: 'On a ticket, people see and use it like this.', caption: 'The card as it looks on a ticket (preview, read-only)' };
}

/**
 * UI-166: the Preview section: a "Set up | Use" switch, one sentence on who sees the selected view and when, and the
 * read-only preview of that view (rendered by the real editors when first shown, then kept).
 */
function renderPreviewViews(sec: HTMLElement, d: IComponentDetail, renderPreview?: (host: HTMLElement, view: ComponentPreviewView) => void): void {
	const switcher = append(sec, $('div.anyag-cdt-views', { role: 'tablist', 'aria-label': 'Preview' }));
	const sentence = append(sec, $('p.anyag-cdt-text.anyag-cdt-muted.anyag-cdt-view-sentence'));
	const frame = append(sec, $('div.anyag-cdt-preview-frame'));
	const bar = append(frame, $('div.anyag-cdt-preview-bar'));
	append(bar, $(ThemeIcon.asCSSSelector(Codicon.eye)));
	const caption = append(bar, $('span.anyag-cdt-preview-caption'));
	const buttons = new Map<ComponentPreviewView, HTMLButtonElement>();
	const hosts = new Map<ComponentPreviewView, HTMLElement>();
	const select = (view: ComponentPreviewView) => {
		const text = previewViewText(d.kind, view);
		sentence.textContent = text.sentence;
		caption.textContent = text.caption;
		frame.dataset.view = view;
		for (const [v, btn] of buttons) {
			btn.setAttribute('aria-selected', String(v === view));
			btn.tabIndex = v === view ? 0 : -1;
		}
		let host = hosts.get(view);
		if (!host) {
			host = append(frame, $(view === 'use' ? 'div.anyag-cdt-preview-host' : 'div.anyag-cdt-preview-host-setup', { 'data-view': view }));
			hosts.set(view, host);
			if (d.preview && renderPreview) {
				renderPreview(host, view);
			} else {
				append(host, $('div.anyag-cdt-preview-empty.anyag-cdt-muted')).textContent = 'No preview available.';
			}
		}
		for (const [v, el] of hosts) {
			el.hidden = v !== view;
		}
	};
	for (const view of PREVIEW_VIEWS) {
		const text = previewViewText(d.kind, view);
		const btn = append(switcher, $<HTMLButtonElement>('button.anyag-cdt-view', { type: 'button', role: 'tab', 'data-view': view, title: text.sentence }));
		btn.textContent = text.label;
		btn.onclick = () => select(view);
		btn.onkeydown = e => {
			if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
				e.preventDefault();
				const next = PREVIEW_VIEWS[(PREVIEW_VIEWS.indexOf(view) + 1) % PREVIEW_VIEWS.length];
				select(next);
				buttons.get(next)?.focus();
			}
		};
		buttons.set(view, btn);
	}
	select('setup');
}

/**
 * Renders the detail page into `parent` (exported for tests). UI-164 / UI-165, like an extension page of VS Code:
 * header (icon, name, publisher, one-sentence tagline, Get / Delete, tags), then the tabs Details (a read-only preview of
 * the real card, what it is, how to use it) and Features (what it can do), with a "More info" column. Only plain user
 * text. With `copy`, the header gets a "Copy all information" button (UI-78). `renderPreview` draws the card preview
 * into the host it gets (the real ticket page renders it; without it the page says no preview is available).
 */
export function renderComponentDetail(parent: HTMLElement, d: IComponentDetail, copy?: (markdown: string) => Promise<void>, disposables?: DisposableStore, market?: IComponentDetailMarket, renderPreview?: (host: HTMLElement, view: ComponentPreviewView) => void): void {
	const page = append(parent, $('div.anyag-cdt-page', { 'data-type': d.type, 'data-kind': d.kind }));

	// Header
	const header = append(page, $('div.anyag-cdt-header'));
	const iconBox = append(header, $('div.anyag-cdt-header-icon-box'));
	append(iconBox, $(`span.anyag-cdt-header-icon${ThemeIcon.asCSSSelector(d.icon)}`));
	const headerText = append(header, $('div.anyag-cdt-header-text'));
	append(headerText, $('h1.anyag-cdt-title')).textContent = d.name;
	const publisher = append(headerText, $('div.anyag-cdt-publisher'));
	append(publisher, $('span.anyag-cdt-publisher-name', { title: 'Made by' })).textContent = d.publisher;
	if (d.builtIn) {
		append(publisher, $('span.anyag-cdt-sep')).textContent = '|';
		append(publisher, $('span.anyag-cdt-chip.builtin', { title: 'Ships with AnyAgent' })).textContent = 'Built-in';
	}
	if (d.group) {
		append(publisher, $('span.anyag-cdt-sep')).textContent = '|';
		append(publisher, $('span.anyag-cdt-group', { title: 'Group' })).textContent = d.group;
	}
	append(headerText, $('div.anyag-cdt-tagline')).textContent = d.tagline;
	if (market) {
		renderMarketBar(headerText, market, disposables);
	}
	if (copy) {
		// UI-178: the shared copy icon button (check icon for 2 s after a copy, error icon on failure)
		const btn = append(header, copyIconButton('anyag-cdt-copy', COPY_TITLE));
		btn.onclick = async () => {
			try {
				await copy(componentDetailToMarkdown(d));
				showCopied(btn);
			} catch {
				showCopied(btn, false);
			}
		};
	}

	// Tabs
	const tabBar = append(page, $('div.anyag-cdt-tabs', { role: 'tablist', 'aria-label': 'Details' }));
	const body = append(page, $('div.anyag-cdt-body'));
	const main = append(body, $('div.anyag-cdt-main'));
	const panels = new Map<ComponentDetailTab, HTMLElement>();
	const tabButtons = new Map<ComponentDetailTab, HTMLButtonElement>();
	const select = (id: ComponentDetailTab) => {
		for (const [tabId, btn] of tabButtons) {
			btn.setAttribute('aria-selected', String(tabId === id));
			btn.tabIndex = tabId === id ? 0 : -1;
		}
		for (const [tabId, panel] of panels) {
			panel.hidden = tabId !== id;
		}
	};
	for (const tab of TABS) {
		const btn = append(tabBar, $<HTMLButtonElement>('button.anyag-cdt-tab', { type: 'button', role: 'tab', 'data-tab': tab.id, id: `anyag-cdt-tab-${tab.id}` }));
		btn.textContent = tab.label;
		btn.onclick = () => select(tab.id);
		btn.onkeydown = e => {
			if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
				e.preventDefault();
				const next = TABS[(TABS.indexOf(tab) + (e.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length];
				select(next.id);
				tabButtons.get(next.id)?.focus();
			}
		};
		tabButtons.set(tab.id, btn);
		panels.set(tab.id, append(main, $(`div.anyag-cdt-panel.anyag-cdt-panel-${tab.id}`, { role: 'tabpanel', 'data-panel': tab.id, 'aria-labelledby': `anyag-cdt-tab-${tab.id}` })));
	}

	const section = (panel: HTMLElement, id: string, title: string): HTMLElement => {
		const sec = append(panel, $(`section.anyag-cdt-section.anyag-cdt-${id}`, { 'data-section': id }));
		append(sec, $('h2.anyag-cdt-h')).textContent = title;
		return sec;
	};

	// Details: preview of the real card, what it is, how to use it
	const details = panels.get('details')!;
	const previewSec = section(details, 'preview', 'Preview');
	renderPreviewViews(previewSec, d, renderPreview);
	append(section(details, 'about', 'What it is'), $('p.anyag-cdt-text')).textContent = d.about;
	if (d.howToUse.length) {
		const steps = append(section(details, 'how', 'How to use'), $('ol.anyag-cdt-steps'));
		for (const step of d.howToUse) {
			append(steps, $('li.anyag-cdt-step')).textContent = step;
		}
	}

	// Features
	const features = panels.get('features')!;
	const featSec = section(features, 'features', 'Features');
	if (d.features.length) {
		const list = append(featSec, $('ul.anyag-cdt-features'));
		for (const f of d.features) {
			append(list, $('li.anyag-cdt-feature')).textContent = f;
		}
	} else {
		append(featSec, $('p.anyag-cdt-text.anyag-cdt-muted')).textContent = 'No features listed.';
	}

	// More info
	const aside = append(body, $('aside.anyag-cdt-aside', { 'aria-label': 'More info' }));
	append(aside, $('div.anyag-cdt-aside-title')).textContent = 'More info';
	const facts = append(aside, $('dl.anyag-cdt-facts'));
	const fact = (key: string, value: string) => {
		if (value) {
			append(facts, $('dt')).textContent = key;
			append(facts, $('dd')).textContent = value;
		}
	};
	fact('Kind', d.kind === 'template' ? 'Template' : d.kind === 'class' ? 'Reusable class' : 'Component');
	fact('Group', d.group);
	fact('Use in', d.usableIn.join(', '));
	fact('Made by', d.publisher);
	fact('Source', d.source);

	select('details');
}

interface IComponentPage extends IDisposable {
	readonly element: HTMLElement;
	readonly store: DisposableStore;
	scrollTop: number;
}

export class ComponentDetailEditor extends EditorPane {
	static readonly ID = 'workbench.editor.anyagentComponentDetail';

	private _root: HTMLElement | undefined;
	/** UI-265: the page of every open tab, kept as the person left it. */
	private readonly _pages = this._register(new DisposableMap<ComponentDetailEditorInput, IComponentPage>());
	private _page: IComponentPage | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IClipboardService private readonly _clipboardService: IClipboardService,
		@IMarketInstallService private readonly _market: IMarketInstallService,
		@IDialogService private readonly _dialogService: IDialogService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IInstantiationService private readonly _instantiationService: IInstantiationService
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
		this._leavePage();
		let page = this._pages.get(input);
		if (!page) {
			page = this._drawPage(this._root, input.detail);
			this._pages.set(input, page);
			page.store.add(input.onWillDispose(() => this._pages.deleteAndDispose(input)));
		}
		this._page = page;
		page.element.style.display = '';
		this._root.scrollTop = page.scrollTop;
	}

	private _leavePage(): void {
		if (this._page && this._root) {
			this._page.scrollTop = this._root.scrollTop;
			this._page.element.style.display = 'none';
			this._page = undefined;
		}
	}

	private _drawPage(root: HTMLElement, d: IComponentDetail): IComponentPage {
		const store = new DisposableStore(), element = append(root, $('div'));
		store.add(toDisposable(() => element.remove()));
		const factory = getComponentCardPreviewFactory();
		const renderPreview = factory && d.preview ? (host: HTMLElement, view: ComponentPreviewView) => { store.add(factory(this._instantiationService, this.group, host, d.preview!, view)); } : undefined;
		renderComponentDetail(element, d, text => this._clipboardService.writeText(text), store, this._marketFor(d), renderPreview);
		return { element, store, scrollTop: 0, dispose: () => store.dispose() };
	}

	/** UI-153: Get / Delete of a component (a Reusable Class is not a Market App: no Market part). */
	private _marketFor(d: IComponentDetail): IComponentDetailMarket | undefined {
		if (!d.builtIn || d.kind !== 'component') {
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
		this._leavePage();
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
