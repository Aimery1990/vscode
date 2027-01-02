/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { drawKeeping } from '../../workspacesExplorer/browser/keepBoard.js';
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
import { openComponentDetail, openTemplateDetail } from '../../customModules/browser/componentDetailEditorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getMarketComponents, groupMarketEntries, IMarketComponentEntry, MARKET_BROWSE_ONLINE_MESSAGE, MARKET_GROUPS, MARKET_SCOPES, MARKET_SECTIONS, MarketGroup, MarketScope, MarketSectionId, marketListEntries } from '../common/marketCatalog.js';
import { marketInstalledState } from '../common/marketInstalled.js';
import { IMarketInstallService } from '../common/marketInstallService.js';

/**
 * UI-53: the "Market" view (activity bar, right below Custom Modules), the first step of the future store. Three
 * sections as text tabs: Components (every built-in component type, generated from the component registry, with a
 * search box and a "Browse Online" button; UI-77: the list is a directory only, clicking a component opens its detail
 * editor tab), Templates (the installed templates, read-only, plus a
 * coming-soon note) and Workflows (a coming-soon note). There is no Tickets section: a ticket is an instance of a
 * template, so tickets are not shared.
 * UI-153: every component is an App: the Components section has the switch All / AnyAgent / Installed, a button per
 * group (UI-279), and per row the icon, name, one-line description and a Get button or "Installed".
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
.anyag-mkt-group { margin-top: 8px; padding: 0 5px; }
.anyag-mkt-group:first-child { margin-top: 0; }
.anyag-mkt-count { font-weight: 400; text-transform: none; letter-spacing: 0; padding: 0 5px; border-radius: 8px; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); font-size: 9.5px; line-height: 14px; }
.anyag-mkt-list { display: flex; flex-direction: column; gap: 2px; }
.anyag-mkt-item { display: flex; flex-direction: row; align-items: center; gap: 6px; border-radius: 4px; padding: 4px 5px; cursor: pointer; min-width: 0; }
.anyag-mkt-item:hover { background: var(--vscode-list-hoverBackground); }
.anyag-mkt-item:focus-visible, .anyag-mkt-tab:focus-visible, .anyag-mkt-btn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-mkt-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.anyag-mkt-icon { font-size: 14px; flex-shrink: 0; color: var(--vscode-symbolIcon-moduleForeground, var(--vscode-foreground)); }
.anyag-mkt-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11.5px; font-weight: 600; }
.anyag-mkt-chip { flex-shrink: 0; font-size: 9.5px; line-height: 14px; padding: 0 5px; border-radius: 3px; border: 1px solid rgba(128, 128, 128, 0.35); color: var(--vscode-descriptionForeground); }
.anyag-mkt-builtin { border-color: transparent; background: var(--vscode-badge-background); color: var(--vscode-badge-foreground); }
.anyag-mkt-scopes { display: inline-flex; flex-shrink: 0; align-self: flex-start; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); border-radius: 4px; overflow: hidden; }
.anyag-mkt-tagbar { display: flex; flex-wrap: wrap; gap: 4px; }
.anyag-mkt-tagbtn { border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); background: transparent; color: var(--vscode-foreground); font: inherit; font-size: 10.5px; line-height: 15px; padding: 0 7px; border-radius: 8px; cursor: pointer; }
.anyag-mkt-tagbtn:hover { background: var(--vscode-toolbar-hoverBackground); }
.anyag-mkt-tagbtn[aria-pressed="true"] { border-color: transparent; background: var(--vscode-inputOption-activeBackground, var(--vscode-button-background)); color: var(--vscode-inputOption-activeForeground, var(--vscode-button-foreground)); }
.anyag-mkt-tagbtn:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-mkt-text { display: flex; flex-direction: column; gap: 1px; flex: 1 1 auto; min-width: 0; }
.anyag-mkt-desc { color: var(--vscode-descriptionForeground); font-size: 10.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.anyag-mkt-get { flex-shrink: 0; border: 1px solid var(--vscode-button-border, transparent); background: var(--vscode-button-background); color: var(--vscode-button-foreground); font: inherit; font-size: 10.5px; font-weight: 600; padding: 1px 10px; border-radius: 10px; cursor: pointer; }
.anyag-mkt-get:hover { background: var(--vscode-button-hoverBackground); }
.anyag-mkt-get:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: 1px; }
.anyag-mkt-installed { flex-shrink: 0; display: inline-flex; align-items: center; gap: 3px; font-size: 10.5px; color: var(--vscode-descriptionForeground); padding: 1px 4px; }
.anyag-mkt-installed .codicon { font-size: 12px; color: var(--vscode-testing-iconPassed, var(--vscode-charts-green, var(--vscode-foreground))); }
.anyag-mkt-item.revealed { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
.anyag-mkt-empty { color: var(--vscode-descriptionForeground); line-height: 1.5; font-size: 10.5px; padding: 4px 2px; }
.anyag-mkt-template { display: flex; align-items: center; gap: 6px; padding: 3px 5px; min-width: 0; border-radius: 3px; cursor: pointer; }
.anyag-mkt-template:hover { background: var(--vscode-list-hoverBackground); }
.anyag-mkt-template:focus-visible { outline: 1px solid var(--vscode-focusBorder); outline-offset: -1px; }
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
	/** UI-153: the top switch (All / AnyAgent / Installed) and the group shown (UI-279). */
	private _scope: MarketScope = 'all';
	private _group: MarketGroup | undefined;
	private _revealId: string | undefined;
	private _showBrowseNotice = false;
	private readonly _components: readonly IMarketComponentEntry[] = getMarketComponents();
	private _templates: readonly ICustomModule[] | undefined;
	private _templatesSeq = 0;
	/** UI-265: reads the templates again and changes only the rows that differ. */
	private _refreshTemplates: (() => void) | undefined;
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
		@IEditorService private readonly _editorService: IEditorService,
		@IMarketInstallService private readonly _market: IMarketInstallService
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(this._market.onDidChange(() => { if (this._section === 'components') { this._renderComponentList(); } }));
		this._register(this._customModules.onDidChangeModules(() => { if (this._section === 'templates') { this._refreshTemplates?.(); } else { this._templates = undefined; } }));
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
		this._refreshTemplates = undefined;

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
		// UI-153: top switch All / AnyAgent / Installed (organizations come later)
		const scopes = append(body, $('div.anyag-mkt-scopes', { role: 'tablist', 'aria-label': 'Which Apps' }));
		for (const scope of MARKET_SCOPES) {
			const btn = append(scopes, $('button.anyag-mkt-tab.anyag-mkt-scope', { type: 'button', role: 'tab', 'data-scope': scope.id, 'aria-selected': String(scope.id === this._scope), title: scope.title }));
			btn.textContent = scope.label;
			btn.onclick = () => {
				if (this._scope !== scope.id) {
					this._scope = scope.id;
					this._render();
				}
			};
		}

		const toolbar = append(body, $('div.anyag-mkt-toolbar'));
		const search = append(toolbar, $<HTMLInputElement>('input.anyag-mkt-search', { type: 'search', placeholder: 'Search Apps or tags', 'aria-label': 'Search Apps or tags' }));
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

		// UI-279: one button per group (click again to show all)
		const groups = append(body, $('div.anyag-mkt-tagbar', { role: 'toolbar', 'aria-label': 'Show one group' }));
		for (const group of MARKET_GROUPS) {
			const pressed = this._group === group;
			const btn = append(groups, $('button.anyag-mkt-tagbtn', { type: 'button', 'data-group': group, 'aria-pressed': String(pressed), title: pressed ? 'Show every group again' : `Show only ${group}` }));
			btn.textContent = group;
			btn.onclick = () => {
				this._group = pressed ? undefined : group;
				this._render();
			};
		}

		if (this._showBrowseNotice) {
			const notice = this._appendNotice(body, Codicon.globe, MARKET_BROWSE_ONLINE_MESSAGE, 'anyag-mkt-browse-notice');
			const close = append(notice, $('button.anyag-mkt-btn', { type: 'button', title: 'Hide this message' }));
			close.textContent = 'OK';
			close.onclick = () => { this._showBrowseNotice = false; this._render(); };
		}

		const title = append(body, $('div.anyag-mkt-section-title'));
		append(title, $('span')).textContent = this._scope === 'installed' ? 'Installed components' : 'Components';
		this._countEl = append(title, $('span.anyag-mkt-count.anyag-mkt-components-count'));
		this._listEl = append(body, $('div.anyag-mkt-list.anyag-mkt-components', { role: 'list' }));
		this._renderComponentList();
	}

	private _renderComponentList(): void {
		if (this._listEl) {
			drawKeeping(this._listEl, next => this._drawComponentList(next));
		}
	}

	private _drawComponentList(list: HTMLElement): void {
		const inScope = marketListEntries(this._components, { scope: this._scope }, marketInstalledState);
		const shown = marketListEntries(this._components, { scope: this._scope, group: this._group, query: this._query }, marketInstalledState);
		if (this._countEl) {
			this._countEl.textContent = shown.length === inScope.length ? String(shown.length) : `${shown.length} of ${inScope.length}`;
			this._countEl.title = `${shown.length} shown`;
		}
		if (!shown.length) {
			const filters = [this._group ?? '', this._query.trim() ? `"${this._query.trim()}"` : ''].filter(x => !!x).join(' and ');
			append(list, $('div.anyag-mkt-empty')).textContent = filters ? `No component matches ${filters}.` : 'No component here yet.';
			return;
		}
		// UI-279: a heading per group
		for (const { group, entries } of groupMarketEntries(shown)) {
			const heading = append(list, $('div.anyag-mkt-section-title.anyag-mkt-group', { role: 'heading', 'aria-level': '3', 'data-group': group }));
			append(heading, $('span')).textContent = group;
			append(heading, $('span.anyag-mkt-count')).textContent = String(entries.length);
			for (const entry of entries) {
				this._renderComponent(list, entry);
			}
		}
	}

	private _renderComponent(list: HTMLElement, entry: IMarketComponentEntry): void {
		const installed = marketInstalledState.isInstalled(entry.kind, entry.id);
		const item = append(list, $('div.anyag-mkt-item', { role: 'listitem', tabIndex: 0, 'data-type': entry.type, 'data-id': entry.id, 'data-kind': entry.kind, 'data-installed': String(installed), 'data-tags': entry.tags.join(',') }));
		item.title = `${entry.name}: ${entry.description}\nTags: ${entry.tags.join(', ')}\nClick to open its details.`;
		append(item, $(`span.anyag-mkt-icon${ThemeIcon.asCSSSelector(entry.icon)}`));
		const text = append(item, $('div.anyag-mkt-text'));
		append(text, $('span.anyag-mkt-name')).textContent = entry.name;
		append(text, $('span.anyag-mkt-desc')).textContent = entry.description;
		// UI-153: Get (installs at once: every component ships with the app) or Installed (Delete is on the detail page)
		if (installed) {
			const state = append(item, $('span.anyag-mkt-installed', { title: 'Installed. Open the details to delete it.' }));
			append(state, $(ThemeIcon.asCSSSelector(Codicon.check)));
			append(state, $('span')).textContent = 'Installed';
		} else {
			const get = append(item, $<HTMLButtonElement>('button.anyag-mkt-get', { type: 'button', title: `Get ${entry.name}: it is offered for new cards again` }));
			get.textContent = 'Get';
			get.onclick = async e => {
				e.stopPropagation();
				const get = e.currentTarget as HTMLButtonElement;
				get.disabled = true;
				try {
					await this._market.install([{ kind: entry.kind, id: entry.id }], 'user');
				} catch (err) {
					get.disabled = false;
					this._notificationService.error(`Could not get ${entry.name}. Original error: ${err instanceof Error ? err.message : String(err)}`);
				}
			};
		}
		if (this._revealId === entry.id) {
			item.classList.add('revealed');
			this._revealId = undefined;
			setTimeout(() => item.scrollIntoView({ block: 'nearest' }), 0);
		}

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

	/** UI-153 ("Open in Market" on a card of a deleted component): shows the component's row (all filters cleared). */
	revealComponent(id: string): void {
		this._section = 'components';
		this._scope = 'all';
		this._group = undefined;
		this._query = '';
		this._revealId = id;
		this._render();
	}

	// ---- Templates (read-only) ----

	private _renderTemplates(body: HTMLElement): void {
		const title = append(body, $('div.anyag-mkt-section-title'));
		append(title, $('span')).textContent = 'Installed templates';
		const count = append(title, $('span.anyag-mkt-count.anyag-mkt-templates-count'));
		const list = append(body, $('div.anyag-mkt-list.anyag-mkt-templates', { role: 'list' }));
		const fill = (templates: readonly ICustomModule[]) => {
			count.textContent = String(templates.length);
			drawKeeping(list, next => rows(next, templates));
		};
		const rows = (list: HTMLElement, templates: readonly ICustomModule[]) => {
			if (!templates.length) {
				append(list, $('div.anyag-mkt-empty')).textContent = 'No templates yet. Create them in Custom Modules.';
				return;
			}
			for (const t of templates) {
				const row = append(list, $('div.anyag-mkt-template', { role: 'listitem', tabIndex: 0, 'data-template': t.id, title: `${t.description || t.name}\nClick to open its details.` }));
				// UI-165: a template opens the same details page as a component (with a preview of a new ticket)
				const open = () => { void openTemplateDetail(this._editorService, t); };
				row.onclick = open;
				row.onkeydown = e => {
					if (e.key === 'Enter' || e.key === ' ') {
						e.preventDefault();
						open();
					}
				};
				append(row, $(ThemeIcon.asCSSSelector(Codicon.layout)));
				append(row, $('span.anyag-mkt-name')).textContent = t.name;
				if (t.category) {
					append(row, $('span.anyag-mkt-chip')).textContent = t.category;
				}
			}
		};
		const read = () => {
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
		};
		this._refreshTemplates = read;
		if (this._templates) {
			fill(this._templates);
			return;
		}
		append(list, $('div.anyag-mkt-empty')).textContent = 'Loading...';
		read();
	}
}
