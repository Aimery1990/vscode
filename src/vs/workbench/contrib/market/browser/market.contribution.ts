/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Codicon } from '../../../../base/common/codicons.js';
import { localize, localize2 } from '../../../../nls.js';
import { SyncDescriptor } from '../../../../platform/instantiation/common/descriptors.js';
import { Registry } from '../../../../platform/registry/common/platform.js';
import { registerIcon } from '../../../../platform/theme/common/iconRegistry.js';
import { ViewPaneContainer } from '../../../browser/parts/views/viewPaneContainer.js';
import { Extensions as ViewExtensions, IViewContainersRegistry, IViewsRegistry, ViewContainer, ViewContainerLocation } from '../../../common/views.js';
import { MARKET_VIEW_ID, MarketView } from './marketView.js';

/**
 * UI-53: the "Market" channel (activity bar, a package icon), the first step of the future store: built-in
 * components today; templates and workflows shared by the AnyAgent team and the community later.
 */

export const MARKET_VIEWLET_ID = 'workbench.view.anyagentMarket';

const marketIcon = registerIcon('anyagent-market-view-icon', Codicon.package, localize('anyagentMarketIcon', "View icon of the Market view."));

// order 8.5: right below Custom Modules (8), above Extensions (9)
const marketContainer: ViewContainer = Registry.as<IViewContainersRegistry>(ViewExtensions.ViewContainersRegistry).registerViewContainer({
	id: MARKET_VIEWLET_ID,
	title: localize2('anyagentMarket', "Market"),
	ctorDescriptor: new SyncDescriptor(ViewPaneContainer, [MARKET_VIEWLET_ID, { mergeViewWithContainerWhenSingleView: true }]),
	storageId: 'workbench.anyagentMarket.views.state',
	icon: marketIcon,
	hideIfEmpty: false,
	order: 8.5,
	openCommandActionDescriptor: {
		id: MARKET_VIEWLET_ID,
		title: localize2('anyagentMarket', "Market"),
		mnemonicTitle: localize({ key: 'miViewAnyagentMarket', comment: ['&& denotes a mnemonic'] }, "&&Market"),
		order: 8.5
	}
}, ViewContainerLocation.Sidebar, { isDefault: true });

Registry.as<IViewsRegistry>(ViewExtensions.ViewsRegistry).registerViews([{
	id: MARKET_VIEW_ID,
	name: localize2('anyagentMarketView', "Market"),
	ctorDescriptor: new SyncDescriptor(MarketView),
	order: 1,
	canToggleVisibility: false,
	canMoveView: true,
	containerIcon: marketIcon
}], marketContainer);
