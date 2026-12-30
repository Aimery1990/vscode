/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ICustomModule, ICompositeComponent } from '../../entityPersistence/common/entityPersistence.js';

export const ICustomModulesService = createDecorator<ICustomModulesService>('customModulesService');

/** UI-265: what a change of the templates is about. */
export interface ICustomModulesChange {
	/** The ids (lower case) of the templates whose content is another one now; none: saved as it was. Not given: anything can have changed. */
	readonly templates?: readonly string[];
}

export interface ICustomModulesService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeModules: Event<ICustomModulesChange | void>;

	/**
	 * The templates of a workspace (CI-84: a workspace's own copy of a template wins over the global one). With
	 * `preferGlobal` (template designer, AI template tools: they edit the global template), the global one is returned.
	 */
	getCustomModules(workspaceUri?: URI, options?: { preferGlobal?: boolean }): Promise<ICustomModule[]>;
	getSystemModules(): ICustomModule[];
	/** The global template folder: the user setting, or `<AnyAgent global folder>/entity_type` when unset. */
	getGlobalEntityTypeDir(): URI;
	/** CI-87: `autoSave` (the designer persisting each edit) keeps the version; other saves make a new version on a real change. */
	/** `throwOnError` (CI-136, AI tools): a template file that could not be written makes the call fail (the notification is shown either way). */
	saveCustomModules(modules: ICustomModule[], workspaceUri?: URI, options?: { autoSave?: boolean; throwOnError?: boolean }): Promise<void>;
	/**
	 * CI-164: where {@link saveCustomModules} writes this template (`file`) and keeps its earlier versions
	 * (`historyDir`, the template's Version History): its workspace copy when it was loaded from one, else the global
	 * template (or the workspace's own folder for a workspace-scoped template).
	 */
	getTemplateSaveLocation(module: ICustomModule, workspaceUri?: URI): Promise<{ readonly file: URI; readonly historyDir: URI }>;
	/**
	 * CI-124: deletes the template YAML files named `<moduleId>.yaml`/`.yml` (case-insensitive) in ONE scope: no
	 * `workspaceUri` = the global template folder only; a `workspaceUri` = only that workspace's own copy
	 * (`.agents/entity_type` and `.agents/entity_types`). Other workspaces' copies and ticket folders are never touched.
	 * Returns the deleted files (empty: nothing had that name in that scope).
	 */
	deleteCustomModule(moduleId: string, workspaceUri?: URI): Promise<URI[]>;
	/** CI-124: the folders {@link deleteCustomModule} looks in for this scope. */
	templateDeleteDirs(workspaceUri?: URI): URI[];
	/** CI-124: every template file named `<moduleId>.yaml`/`.yml`: the global folder and every known workspace's copies. */
	findCustomModuleFiles(moduleId: string): Promise<URI[]>;

	getCategories(): Promise<string[]>;
	addCategory(category: string): Promise<void>;
	deleteCategory(category: string): Promise<void>;
	renameCategory(oldName: string, newName: string): Promise<void>;
	setModuleCategory(moduleId: string, category?: string): Promise<void>;

	getCompositeComponents(workspaceUri?: URI): Promise<ICompositeComponent[]>;
	saveCompositeComponent(component: ICompositeComponent, workspaceUri?: URI): Promise<void>;
	deleteCompositeComponent(component: ICompositeComponent, workspaceUri?: URI): Promise<void>;

	openSchemaDesigner(options?: { targetModuleId?: string; workspaceUri?: URI; onUpdate?: () => void }): Promise<void>;
	openModuleTicketPreview(moduleOrId: string | ICustomModule, workspaceUri?: URI): Promise<void>;
}
