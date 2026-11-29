/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ICustomModule } from '../../entityPersistence/common/entityPersistence.js';
import { templateVersionOf, versionLabel } from '../../customModules/common/templateSnapshot.js';

/** CI-84: the title of a template preview, with its version ("Task v4"). */
export function versionedTemplateTitle(template: Pick<ICustomModule, 'id' | 'name' | 'version'>): string {
	return `${template.name || template.id} ${versionLabel(templateVersionOf(template))}`;
}
