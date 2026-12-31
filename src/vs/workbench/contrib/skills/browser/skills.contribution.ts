/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainerLocation } from '../../../common/views.js';
import { SKILLS_VIEW_ID, SKILLS_VIEWLET_ID } from '../common/skillsService.js';
import { SKILLS_ICON } from './skillPicker.js';
import './skillsService.js';
import { SkillsView } from './skillsView.js';

/** CI-210 (ANYAG-1302): "Skills" in the activity bar, right below the Market (8.5). */
const skillsIcon = registerIcon('anyagent-skills-view-icon', SKILLS_ICON, localize('anyagentSkillsIcon', "View icon of the Skills view."));

const container = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: SKILLS_VIEWLET_ID,
	title: localize2('anyagentSkills', "Skills"),
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [SKILLS_VIEWLET_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: 'workbench.anyagentSkills.views.state',
	icon: skillsIcon,
	hideIfEmpty: false,
	order: 8.6,
	openCommandActionDescriptor: { id: SKILLS_VIEWLET_ID, title: localize2('anyagentSkills', "Skills"), order: 8.6 }
}, ViewContainerLocation.Sidebar);

Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
	id: SKILLS_VIEW_ID,
	name: localize2('anyagentSkillsView', "Skills"),
	ctorDescriptor: new SyncDescriptor(SkillsView),
	order: 1,
	canToggleVisibility: false,
	canMoveView: true,
	containerIcon: skillsIcon
}], container);
