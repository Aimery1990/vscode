/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { ICustomModule, ICompositeComponent } from '../../entityPersistence/common/entityPersistence.js';

export const ICustomModulesService = createDecorator<ICustomModulesService>('customModulesService');

export interface ICustomModulesService {
	readonly _serviceBrand: undefined;
	readonly onDidChangeModules: Event<void>;

	/**
	 * The templates of a workspace (CI-84: a workspace's own copy of a template wins over the global one). With
	 * `preferGlobal` (template designer, AI template tools: they edit the global template), the global one is returned.
	 */
	getCustomModules(workspaceUri?: URI, options?: { preferGlobal?: boolean }): Promise<ICustomModule[]>;
	getSystemModules(): ICustomModule[];
	/** The global template folder: the user setting, or `<AnyAgent global folder>/entity_type` when unset. */
	getGlobalEntityTypeDir(): URI;
	/** CI-87: `autoSave` (the designer persisting each edit) keeps the version; other saves make a new version on a real change. */
	saveCustomModules(modules: ICustomModule[], workspaceUri?: URI, options?: { autoSave?: boolean }): Promise<void>;
	deleteCustomModule(moduleId: string, workspaceUri?: URI): Promise<void>;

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
