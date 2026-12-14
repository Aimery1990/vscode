/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize } from '../../../../nls.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IDiagramsManagerService } from '../common/diagramsManager.js';
import { DiagramsManagerService } from './diagramsManagerService.js';
import { DiagramEditorInput } from './diagramEditorInput.js';
import { WorkflowEditor } from '../../workflowsManager/browser/workflowEditor.js';
import { EditorPaneDescriptor, IEditorPaneRegistry } from '../../../browser/editor.js';
import { EditorExtensions, IEditorFactoryRegistry, IEditorSerializer } from '../../../common/editor.js';

// UI-128 (ANYAG-0670): Diagrams no longer has any UI entry point. The activity-bar
// view container ("Diagrams" / "All Diagrams"), its View-menu item and "View: Show
// Diagrams" command (both came from `openCommandActionDescriptor`) and the
// "New Diagram..." action are not registered any more. The pane, dialog and CSS files
// stay in the tree but are not loaded. Users' diagram files are never touched.
//
// Kept: the service (no UI, lazily created) and the Diagram Editor pane + serializer,
// so a `DiagramEditorInput` created by anything still resolves to the shared
// WorkflowEditor instead of failing. The serializer never serializes, so no Diagram
// tab is ever written to a session and none can be restored.

// 1. Register Service
registerSingleton(IDiagramsManagerService, DiagramsManagerService, InstantiationType.Delayed);

// 2. Register Diagram Editor Pane (reusing the shared WorkflowEditor engine)
Registry.as<IEditorPaneRegistry>(EditorExtensions.EditorPane).registerEditorPane(
	EditorPaneDescriptor.create(
		WorkflowEditor,
		'workbench.editor.diagramEditor',
		localize('diagramEditor', "Diagram Editor")
	),
	[
		new SyncDescriptor(DiagramEditorInput)
	]
);

class DiagramEditorInputSerializer implements IEditorSerializer {
	canSerialize(): boolean {
		return false;
	}

	serialize(): string | undefined {
		return undefined;
	}

	deserialize(): DiagramEditorInput | undefined {
		return undefined;
	}
}

Registry.as<IEditorFactoryRegistry>(EditorExtensions.EditorFactory)
	.registerEditorSerializer(DiagramEditorInput.ID, DiagramEditorInputSerializer);
