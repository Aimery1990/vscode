/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorInputCapabilities, IUntypedEditorInput } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { getComponentDetail, getTemplateDetail, IComponentDetail } from '../common/componentDetail.js';
import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';

/**
 * UI-77: the editor tab that shows everything about one component type (opened from the Market list and from the
 * info buttons of the designers). One tab per component type (per class for Reusable Classes): opening the same
 * component again reveals its tab.
 */
export class ComponentDetailEditorInput extends EditorInput {
	static readonly ID = 'workbench.input.anyagentComponentDetail';
	static readonly SCHEME = 'anyagent-component-detail';

	readonly detail: IComponentDetail;
	private readonly _resource: URI;

	constructor(
		readonly componentType: string,
		readonly label?: string,
		readonly componentRef?: string,
		template?: ICustomModule
	) {
		super();
		this.detail = template ? getTemplateDetail(template) : getComponentDetail(componentType, label, componentRef);
		this._resource = URI.from({
			scheme: ComponentDetailEditorInput.SCHEME,
			path: template ? `/template/${encodeURIComponent(template.storageScope ?? 'global')}/${encodeURIComponent(template.id)}`
				: componentRef ? `/class/${encodeURIComponent(componentRef)}` : `/${encodeURIComponent(this.detail.type)}`
		});
	}

	override get typeId(): string {
		return ComponentDetailEditorInput.ID;
	}

	override get resource(): URI {
		return this._resource;
	}

	override get capabilities(): EditorInputCapabilities {
		return super.capabilities | EditorInputCapabilities.Readonly | EditorInputCapabilities.Singleton;
	}

	override getName(): string {
		return this.detail.name;
	}

	override getDescription(): string {
		return this.detail.kind === 'template' ? 'Template' : 'Component';
	}

	override getTitle(): string {
		return `${this.detail.name} (${this.detail.kind === 'template' ? 'template' : 'component'})`;
	}

	override getIcon(): ThemeIcon {
		return this.detail.icon;
	}

	override matches(other: EditorInput | IUntypedEditorInput): boolean {
		if (other instanceof ComponentDetailEditorInput) {
			return other._resource.toString() === this._resource.toString();
		}
		return super.matches(other);
	}
}

/** Opens (or reveals) the detail tab of a component type in the active editor group. */
export async function openComponentDetail(editorService: IEditorService, componentType: string, label?: string, componentRef?: string): Promise<void> {
	await editorService.openEditor(new ComponentDetailEditorInput(componentType, label, componentRef), { pinned: true });
}

/** UI-165: opens (or reveals) the details tab of a ticket template (Market > Templates). */
export async function openTemplateDetail(editorService: IEditorService, template: ICustomModule): Promise<void> {
	await editorService.openEditor(new ComponentDetailEditorInput(template.id, template.name, undefined, template), { pinned: true });
}
