/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { EditorInput } from '../../../common/editor/editorInput.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { WORKFLOW_ICON } from '../common/workflowIcon.js';

export class WorkflowEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.workflowEditor';

	private _resource: URI;
	private _name: string;

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton;
	}

	constructor(
		public readonly workflowUri: URI,
		public readonly workflowName: string
	) {
		super();
		this._resource = URI.from({
			scheme: 'vscode-workflow-editor',
			path: `/${encodeURIComponent(workflowUri.toString())}`,
		});
		this._name = `${workflowName} (Workflow)`;
	}

	override get typeId(): string {
		return WorkflowEditorInput.ID;
	}

	override get resource(): URI {
		return this._resource;
	}

	override getName(): string {
		return this._name;
	}

	override getIcon(): ThemeIcon {
		return WORKFLOW_ICON;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (other instanceof WorkflowEditorInput) {
			// Subclasses (e.g. a Sub-Workflow focused canvas) are different editors of the same workflow
			return other.typeId === this.typeId && other.workflowUri.toString() === this.workflowUri.toString();
		}
		return false;
	}
}
