/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Dimension } from '../../../../base/browser/dom.js';
import { CancellationToken } from '../../../../base/common/cancellation.js';
import { URI } from '../../../../base/common/uri.js';
import { IEditorOptions } from '../../../../platform/editor/common/editor.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { ITelemetryService } from '../../../../platform/telemetry/common/telemetry.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { EditorPane } from '../../../browser/parts/editor/editorPane.js';
import { IEditorOpenContext } from '../../../common/editor.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { EntityDetailEditor } from './entityDetailEditor.js';
import { EntityDetailEditorInput } from './entityDetailEditorInput.js';
import { followAnchor, KeptTicketPages } from './keptTicketPages.js';
import { ITicketPageNavigation } from './ticketCardOutline.js';

/**
 * UI-264: the editor pane of the ticket tabs. It draws nothing itself: each tab has its own page (an
 * {@link EntityDetailEditor}), kept while the tab is open, see {@link KeptTicketPages}.
 */
export class TicketPagesEditor extends EditorPane implements ITicketPageNavigation {

	private readonly pages: KeptTicketPages<EntityDetailEditor>;
	private anchor!: HTMLElement;
	private page: EntityDetailEditor | undefined;

	constructor(
		group: IEditorGroup,
		@ITelemetryService telemetryService: ITelemetryService,
		@IThemeService themeService: IThemeService,
		@IStorageService storageService: IStorageService,
		@IInstantiationService private readonly instantiationService: IInstantiationService
	) {
		super(EntityDetailEditor.ID, group, telemetryService, themeService, storageService);
		this.pages = KeptTicketPages.of<EntityDetailEditor>(group);
	}

	/** The page on the screen. */
	get activePage(): EntityDetailEditor | undefined {
		return this.page;
	}

	protected override createEditor(parent: HTMLElement): void {
		this.anchor = parent;
		this._register(followAnchor(parent, () => this.pages.layout()));
	}

	override async setInput(input: EntityDetailEditorInput, options: IEditorOptions | undefined, context: IEditorOpenContext, token: CancellationToken): Promise<void> {
		// (at once, not after the wait: the page left is hidden and this one shown in the same frame)
		const { page, isNew } = this.pages.show(input, this.anchor, slot => {
			const created = this.instantiationService.createInstance(EntityDetailEditor, this.group);
			created.create(slot);
			return created;
		});
		this.page = page;
		await super.setInput(input, options, context, token);
		if (isNew) {
			await page.setInput(input, options, context, token);
		} else {
			page.showAgain(input, !!options?.forceReload);
		}
	}

	override clearInput(): void {
		if (this.page) {
			this.pages.hide(this.page);
			this.page = undefined;
		}
		super.clearInput();
	}

	override layout(_dimension: Dimension): void {
		this.pages.layout();
	}

	override focus(): void {
		super.focus();
		if (this.page) {
			this.pages.focus(this.page);
		}
	}

	// ---- used by commands and by the workflow editor

	/** The ticket on the screen. */
	get _entityUri(): URI | undefined {
		return this.page?.pageTicketUri;
	}

	openFind(): void { this.page?.openFind(); }
	openCardOutline(): void { this.page?.openCardOutline(); }
	async copyTicketAsJson(): Promise<void> { await this.page?.copyTicketAsJson(); }
	async refreshPreviewModule(mod: ICustomModule): Promise<void> { await this.page?.refreshPreviewModule(mod); }
	/** Where the page's cards are: not in the container of this pane. */
	get pageElement(): HTMLElement | undefined { return this.page?.getContainer(); }
}
