/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { createStyleSheet } from '../../../../base/browser/domStylesheets.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { ICustomModulesService } from '../../customModules/common/customModules.js';
import { openComponentDetail } from '../../customModules/browser/componentDetailEditorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { filterMarketComponents, getMarketComponents, IMarketComponentEntry, MARKET_BROWSE_ONLINE_MESSAGE, MARKET_SECTIONS, MarketSectionId } from '../common/marketCatalog.js';

/**
 * UI-53: the "Market" view (activity bar, right below Custom Modules), the first step of the future store. Three
 * sections as text tabs: Components (every built-in component type, generated from the component registry, with a
 * search box and a "Browse Online" button; UI-77: the list is a directory only, clicking a component opens its detail
 * editor tab), Templates (the installed templates, read-only, plus a
 * coming-soon note) and Workflows (a coming-soon note). There is no Tickets section: a ticket is an instance of a
 * template, so tickets are not shared.
 */

export const MARKET_VIEW_ID = 'workbench.view.anyagentMarket.main';

const STYLE = `
.anyag-mkt { display: flex; flex-direction: column; gap: 8px; padding: 6px 10px 0; box-sizing: border-box; height: 100%; overflow: hidden; font-size: 11px; color: var(--vscode-foreground); }
.anyag-mkt-body { flex: 1 1 auto; min-height: 0; overflow: auto; display: flex; flex-direction: column; gap: 8px; padding-bottom: 12px; }
.anyag-mkt-body > * { flex-shrink: 0; }
.anyag-mkt-tabs { display: inline-flex; flex-shrink: 0; align-self: flex-start; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); border-radius: 4px; overflow: hidden; flex-wrap: wrap; }
.anyag-mkt-tab { border: none; background: transparent; color: var(--vscode-foreground); font: inherit; font-size: 11px; padding: 2px 9px; cursor: pointer; }
.anyag-mkt-tab + .anyag-mkt-tab { border-left: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); }
.anyag-mkt-tab:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-mkt-tab[aria-selected="true"] { background: var(--vscode-inputOption-activeBackground, var(--vscode-button-background)); color: var(--vscode-inputOption-activeForeground, var(--vscode-button-foreground)); }
.anyag-mkt-toolbar { display: flex; align-items: center; gap: 6px; }
.anyag-mkt-body > .anyag-mkt-toolbar { position: sticky; top: 0; z-index: 1; padding-bottom: 2px; background: var(--vscode-sideBar-background); }
.anyag-mkt-search { flex: 1 1 auto; min-width: 0; box-sizing: border-box; font: inherit; font-size: 11px; padding: 3px 6px; border-radius: 3px; border: 1px solid var(--vscode-input-border, rgba(128, 128, 128, 0.35)); background: var(--vscode-input-background); color: var(--vscode-input-foreground); outline: none; }
.anyag-mkt-search:focus { border-color: var(--vscode-focusBorder); }
.anyag-mkt-btn { display: inline-flex; align-items: center; gap: 4px; flex-shrink: 0; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-secondaryBackground); color: var(--vscode-button-secondaryForeground); font: inherit; font-size: 11px; padding: 2px 8px; border-radius: 4px; cursor: pointer; white-space: nowrap; }
.anyag-mkt-btn:hover { background: var(--vscode-button-secondaryHoverBackground); }
.anyag-mkt-btn .codicon { font-size: 12px; }
.anyag-mkt-notice { display: flex; align-items: flex-start; gap: 6px; padding: 6px 8px; border-radius: 4px; border: 1px solid var(--vscode-inputValidation-infoBorder, rgba(56, 189, 248, 0.5)); background: var(--vscode-inputValidation-infoBackground, rgba(56, 189, 248, 0.08)); line-height: 1.45; }
.anyag-mkt-notice .codicon { font-size: 13px; margin-top: 1px; }
.anyag-mkt-notice-text { flex: 1 1 auto; }
.anyag-mkt-section-title { display: flex; align-items: center; gap: 6px; font-size: 10.5px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; color: var(--vscode-descriptionForeground); margin-top: 2px; }
.anyag-mkt-count { font-weight: 400; text-transform: none; letter-spacing: 0; padding: 0 5px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 9.5px; line-height: 14px; }
.anyag-mkt-list { display: flex; flex-direction: column; gap: 2px; }
.anyag-mkt-item { display: flex; flex-direction: column; gap: 2px; border-radius: 4px; padding: 4px 5px; cursor: pointer; min-width: 0; }
.anyag-mkt-item:hover { background: var(--vscode-list-hoverBackground); }
.anyag-mkt-item:focus-visible, .anyag-mkt-tab:focus-visible, .anyag-mkt-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-mkt-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.anyag-mkt-icon { font-size: 14px; flex-shrink: 0; color: var(--vscode-symbolIcon-moduleForeground, var(--vscode-foreground)); }
.anyag-mkt-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 600; }
.anyag-mkt-chip { flex-shrink: 0; font-size: 9.5px; line-height: 14px; padding: 0 5px; border-radius: 3px; border: 1px solid rgba(128, 128, 128, 0.35); color: var(--vscode-descriptionForeground); }
.anyag-mkt-builtin { border-color: transparent; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.anyag-mkt-empty { color: var(--vscode-descriptionForeground); line-height: 1.5; font-size: 10.5px; padding: 4px 2px; }
.anyag-mkt-template { display: flex; align-items: center; gap: 6px; padding: 3px 5px; min-width: 0; }
.anyag-mkt-template .codicon { font-size: 13px; flex-shrink: 0; }
`;

let styleCreated = false;
function ensureStyle(): void {
	if (!styleCreated) {
		styleCreated = true;
		createStyleSheet().textContent = STYLE;
	}
}

export class MarketView extends ViewPane {
	private _root: HTMLElement | undefined;
	private _section: MarketSectionId = 'components';
	private _query = '';
	private _showBrowseNotice = false;
	private readonly _components: readonly IMarketComponentEntry[] = getMarketComponents();
	private _templates: readonly ICustomModule[] | undefined;
	private _templatesSeq = 0;
	private _listEl: HTMLElement | undefined;
	private _countEl: HTMLElement | undefined;

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ICustomModulesService private readonly _customModules: ICustomModulesService,
		@INotificationService private readonly _notificationService: INotificationService,
		@IEditorService private readonly _editorService: IEditorService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(this._customModules.onDidChangeModules(() => { this._templates = undefined; if (this._section === 'templates') { this._render(); } }));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		ensureStyle();
		this._root = append(container, $('div.anyag-mkt', { role: 'region', 'aria-label': 'Market' }));
		this._render();
	}

	protected override layoutBody(height: number, width: number): void {
		super.layoutBody(height, width);
		if (this._root) {
			this._root.style.height = `${height}px`;
		}
	}

	private _render(): void {
		const root = this._root;
		if (!root) {
			return;
		}
		clearNode(root);
		this._listEl = undefined;
		this._countEl = undefined;

		const tabs = append(root, $('div.anyag-mkt-tabs', { role: 'tablist', 'aria-label': 'Market sections' }));
		for (const section of MARKET_SECTIONS) {
			const tab = append(tabs, $('button.anyag-mkt-tab', { type: 'button', role: 'tab', 'data-section': section.id, 'aria-selected': String(section.id === this._section) }));
			tab.textContent = section.label;
			tab.title = section.comingSoon ? `${section.label} (coming soon)` : section.label;
			tab.onclick = () => {
				if (this._section !== section.id) {
					this._section = section.id;
					this._render();
				}
			};
		}

		const body = append(root, $('div.anyag-mkt-body', { role: 'tabpanel', 'data-section': this._section }));
		if (this._section === 'components') {
			this._renderComponents(body);
		} else {
			const section = MARKET_SECTIONS.find(s => s.id === this._section);
			if (section?.comingSoon) {
				this._appendNotice(body, Codicon.info, section.comingSoon, 'anyag-mkt-coming-soon');
			}
			if (this._section === 'templates') {
				this._renderTemplates(body);
			}
		}
	}

	private _appendNotice(parent: HTMLElement, icon: ThemeIcon, text: string, cls: string): HTMLElement {
		const notice = append(parent, $(`div.anyag-mkt-notice.${cls}`, { role: 'note' }));
		append(notice, $(ThemeIcon.asCSSSelector(icon)));
		append(notice, $('span.anyag-mkt-notice-text')).textContent = text;
		return notice;
	}

	// ---- Components ----

	private _renderComponents(body: HTMLElement): void {
		const toolbar = append(body, $('div.anyag-mkt-toolbar'));
		const search = append(toolbar, $<HTMLInputElement>('input.anyag-mkt-search', { type: 'search', placeholder: 'Search components', 'aria-label': 'Search components' }));
		search.value = this._query;
		search.oninput = () => {
			this._query = search.value;
			this._renderComponentList();
		};
		const browse = append(toolbar, $('button.anyag-mkt-btn.anyag-mkt-browse', { type: 'button', title: 'Download new components from the official AnyAgent Market' }));
		append(browse, $(ThemeIcon.asCSSSelector(Codicon.globe)));
		append(browse, $('span')).textContent = 'Browse Online';
		browse.onclick = () => {
			this._showBrowseNotice = true;
			this._notificationService.info(MARKET_BROWSE_ONLINE_MESSAGE);
			this._render();
		};

		if (this._showBrowseNotice) {
			const notice = this._appendNotice(body, Codicon.globe, MARKET_BROWSE_ONLINE_MESSAGE, 'anyag-mkt-browse-notice');
			const close = append(notice, $('button.anyag-mkt-btn', { type: 'button', title: 'Hide this message' }));
			close.textContent = 'OK';
			close.onclick = () => { this._showBrowseNotice = false; this._render(); };
		}

		const title = append(body, $('div.anyag-mkt-section-title'));
		append(title, $('span')).textContent = 'Built-in components';
		this._countEl = append(title, $('span.anyag-mkt-count.anyag-mkt-components-count'));
		this._listEl = append(body, $('div.anyag-mkt-list.anyag-mkt-components', { role: 'list' }));
		this._renderComponentList();
	}

	private _renderComponentList(): void {
		const list = this._listEl;
		if (!list) {
			return;
		}
		clearNode(list);
		const shown = filterMarketComponents(this._components, this._query);
		if (this._countEl) {
			this._countEl.textContent = shown.length === this._components.length ? String(shown.length) : `${shown.length} of ${this._components.length}`;
			this._countEl.title = `${shown.length} shown`;
		}
		if (!shown.length) {
			append(list, $('div.anyag-mkt-empty')).textContent = `No component matches "${this._query.trim()}".`;
			return;
		}
		for (const entry of shown) {
			this._renderComponent(list, entry);
		}
	}

	private _renderComponent(list: HTMLElement, entry: IMarketComponentEntry): void {
		const item = append(list, $('div.anyag-mkt-item', { role: 'listitem', tabIndex: 0, 'data-type': entry.type }));
		item.title = `${entry.name}: ${entry.description}\nClick to open its details.`;
		const line = append(item, $('div.anyag-mkt-line'));
		append(line, $(`span.anyag-mkt-icon${ThemeIcon.asCSSSelector(entry.icon)}`));
		append(line, $('span.anyag-mkt-name')).textContent = entry.name;
		append(line, $('span.anyag-mkt-chip.anyag-mkt-category', { title: `Category: ${entry.category}` })).textContent = entry.category;
		append(line, $('span.anyag-mkt-chip.anyag-mkt-builtin', { title: 'Ships with AnyAgent' })).textContent = 'Built-in';

		// UI-77: the list is a directory; the details open in an editor tab (one tab per component)
		const open = () => { void openComponentDetail(this._editorService, entry.type); };
		item.onclick = open;
		item.onkeydown = e => {
			if (e.target === item && (e.key === 'Enter' || e.key === ' ')) {
				e.preventDefault();
				open();
			}
		};
	}

	// ---- Templates (read-only) ----

	private _renderTemplates(body: HTMLElement): void {
		const title = append(body, $('div.anyag-mkt-section-title'));
		append(title, $('span')).textContent = 'Installed templates';
		const count = append(title, $('span.anyag-mkt-count.anyag-mkt-templates-count'));
		const list = append(body, $('div.anyag-mkt-list.anyag-mkt-templates', { role: 'list' }));
		const fill = (templates: readonly ICustomModule[]) => {
			count.textContent = String(templates.length);
			clearNode(list);
			if (!templates.length) {
				append(list, $('div.anyag-mkt-empty')).textContent = 'No templates yet. Create them in Custom Modules.';
				return;
			}
			for (const t of templates) {
				const row = append(list, $('div.anyag-mkt-template', { role: 'listitem', title: t.description || t.name }));
				append(row, $(ThemeIcon.asCSSSelector(Codicon.layout)));
				append(row, $('span.anyag-mkt-name')).textContent = t.name;
				if (t.category) {
					append(row, $('span.anyag-mkt-chip')).textContent = t.category;
				}
			}
		};
		if (this._templates) {
			fill(this._templates);
			return;
		}
		append(list, $('div.anyag-mkt-empty')).textContent = 'Loading...';
		const seq = ++this._templatesSeq;
		this._customModules.getCustomModules().then(modules => {
			if (seq !== this._templatesSeq) {
				return;
			}
			this._templates = modules.filter(m => !m.isDeprecated).sort((a, b) => a.name.localeCompare(b.name));
			fill(this._templates);
		}, () => {
			if (seq === this._templatesSeq) {
				clearNode(list);
				append(list, $('div.anyag-mkt-empty')).textContent = 'Could not read the templates.';
			}
		});
	}
}
