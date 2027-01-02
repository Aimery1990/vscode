/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { EditorInput } from '../../../common/editor/editorInput.js';
import { IUntypedEditorInput, EditorInputCapabilities } from '../../../common/editor.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { localize } from '../../../../nls.js';
import { Emitter } from '../../../../base/common/event.js';
import { ICustomModule, ICustomField } from '../../entityPersistence/common/entityPersistence.js';
import type { IMediaSubtitleStore } from '../../voiceModels/browser/mediaSubtitleJob.js';
import type { ITemplateTracking } from '../common/templateLiveMerge.js';
import type { IComponentNameReference, IComponentNames } from '../common/componentNames.js';
import type { INodeText, INodeTextPatch } from '../../workflowsManager/common/workflowNodeText.js';

export const customModulesViewIcon = registerIcon(
	'custom-modules-view-icon',
	Codicon.layout,
	localize('customModulesViewIcon', 'View icon of the Custom Modules & Data Types view.')
);

export class CustomModuleSchemaEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.customModuleSchema';

	private readonly _resource: URI;
	public draftModule?: ICustomModule;
	/** UI-265: what `draftModule` started from; what others save meanwhile is merged with it (template designer only). */
	public tracking?: ITemplateTracking;
	public isFlowchartNodeMode?: boolean;
	public nodeId?: string;
	/** Flowchart node mode (CI-254): the workflow this node belongs to (the logs of its AI Agent cards are next to it). */
	public workflowUriProvider?: () => URI | undefined;
	public workflowVariablesProvider?: () => Array<{ label: string; type: string; ticketType?: string }>;
	public workflowRuntimeContextProvider?: () => Record<string, unknown>;
	/** Same variables as `workflowRuntimeContextProvider`, with large spilled variables (`__anyagentVarRef__`) loaded back to their real values. */
	public hydratedWorkflowRuntimeContextProvider?: () => Promise<Record<string, unknown>>;
	public subWorkflowRefreshProvider?: (subWorkflowId: string) => Promise<{
		name: string;
		inputs: Array<{ name: string; defaultValue?: string; description?: string }>;
		outputs: Array<{ label: string; varName: string; defaultFormat?: string }>;
	} | undefined>;
	public onNodeFieldsChange?: (fields: ICustomField[], immediate?: boolean) => void;
	/**
	 * Flowchart node mode (CI-82): where the whole workflow (this node's other components, the other nodes, the lines'
	 * conditions) uses the current name of component `fieldId` of this node, for the rename confirmation.
	 */
	public workflowNameReferencesProvider?: (fieldId: string, names: IComponentNames) => IComponentNameReference[];
	public focusFieldId?: string;
	/**
	 * Flowchart node mode (UI-134): the node's text (title and the line under it) as the canvas has it now, and where the
	 * panel's "Node text" section writes an edit (the canvas saves it at once, as one undo step).
	 */
	public nodeText?: INodeText;
	public onNodeTextChange?: (patch: INodeTextPatch) => void;
	/**
	 * Embedded single-component mode: the designer is hosted inside another page (not as an editor tab) and shows
	 * only the configuration of this component of `draftModule`. The designer never saves in this mode; edits stay
	 * in `draftModule` and the host saves them.
	 */
	public embeddedFieldId?: string;
	/** Embedded mode opened from a ticket (CI-210): what "Allow for this card" of a skill is stored under. */
	public skillPlace?: (card: string) => Promise<string>;
	/**
	 * Embedded mode opened from a ticket: the media fields of the `embeddedFieldId` component in `draftModule` hold
	 * the ticket's current media (not the structure's default), and the host applies a changed file to the ticket.
	 */
	public embeddedTicketMedia?: boolean;
	/**
	 * Embedded mode opened from a ticket (CI-46): where the Extract button of the `embeddedFieldId` media player's
	 * subtitle settings saves its result (the ticket's subtitles file and field value), and the ticket folder that
	 * relative media paths are resolved against. Undefined in the template designer: there is no ticket to save into.
	 */
	public embeddedSubtitleStore?: IMediaSubtitleStore;
	public embeddedTicketFolder?: URI;
	/**
	 * UI-166: the Market "Set up" preview: the designer shows `draftModule` read-only (the host makes it inert) and
	 * never saves anything.
	 */
	public readOnlyPreview?: boolean;

	private readonly _onDidUpdateExternalDraft = this._register(new Emitter<string | undefined>());
	public readonly onDidUpdateExternalDraft = this._onDidUpdateExternalDraft.event;

	private readonly _onDidStartComponent = this._register(new Emitter<{ readonly id: string; readonly startedAt: string }>());
	/** CI-357: a component of this workflow node starts to run. Its panel changes only the line with the times. */
	public readonly onDidStartComponent = this._onDidStartComponent.event;

	public notifyComponentStarted(id: string, startedAt: string): void {
		this._onDidStartComponent.fire({ id, startedAt });
	}

	private readonly _onDidChangeNodeText = this._register(new Emitter<INodeText>());
	/** UI-134: the node's text changed on the canvas (panel edit, inline edit, undo, an AI edit). */
	public readonly onDidChangeNodeText = this._onDidChangeNodeText.event;

	/** UI-134: the canvas tells the panel the node's current text; the tab name follows the title. */
	public setNodeText(text: INodeText, panelName: string): void {
		const prev = this.nodeText;
		this.nodeText = text;
		if (this.moduleName !== panelName) {
			this.moduleName = panelName;
			if (this.draftModule) {
				this.draftModule.name = panelName;
			}
			this._onDidChangeLabel.fire();
		}
		if (prev && (prev.title !== text.title || prev.secondLine !== text.secondLine)) {
			this._onDidChangeNodeText.fire(text);
		}
	}

	public notifyExternalDraftUpdated(focusFieldId?: string): void {
		this.focusFieldId = focusFieldId;
		this._onDidUpdateExternalDraft.fire(focusFieldId);
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Singleton;
	}

	constructor(
		public readonly moduleId: string,
		public moduleName: string,
		public readonly workspaceUri?: URI
	) {
		super();
		this._resource = URI.from({
			scheme: 'vscode-custom-module-schema',
			path: `/${encodeURIComponent(moduleId)}`
		});
	}

	override get typeId(): string {
		return CustomModuleSchemaEditorInput.ID;
	}

	override get resource(): URI {
		return this._resource;
	}

	override getName(): string {
		return this.isFlowchartNodeMode
			? `Node: ${this.moduleName}`
			: `Edit Module Schema: ${this.moduleName}`;
	}

	override getDescription(): string {
		return this.isFlowchartNodeMode ? 'Flowchart Node Components' : 'Schema Designer';
	}

	override getIcon(): ThemeIcon {
		return customModulesViewIcon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (other instanceof CustomModuleSchemaEditorInput) {
			return other.moduleId.toLowerCase() === this.moduleId.toLowerCase();
		}
		return false;
	}
}
