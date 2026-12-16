/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IDisposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IEditorGroup } from '../../../services/editor/common/editorGroupsService.js';
import { ComponentPreviewView, IComponentDetailPreview } from '../common/componentDetail.js';

/*
 * UI-165: the Market details page shows a read-only preview of the REAL card. The ticket page (workspacesExplorer's
 * EntityDetailEditor) renders it; it registers itself here so this folder does not import the ticket page.
 * UI-166: `view` picks the "Set up" view (the settings / template editor) or the "Use" view (the card on a ticket).
 */

export type ComponentCardPreviewFactory = (instantiationService: IInstantiationService, group: IEditorGroup, parent: HTMLElement, preview: IComponentDetailPreview, view: ComponentPreviewView) => IDisposable;

let factory: ComponentCardPreviewFactory | undefined;

/** Called once by the ticket page's contribution. */
export function setComponentCardPreviewFactory(f: ComponentCardPreviewFactory | undefined): void {
	factory = f;
}

/** The registered renderer (undefined in unit tests without the ticket page). */
export function getComponentCardPreviewFactory(): ComponentCardPreviewFactory | undefined {
	return factory;
}
