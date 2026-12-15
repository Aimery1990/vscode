/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Event } from '../../../../base/common/event.js';
import { URI } from '../../../../base/common/uri.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { IMarketItemRef, MarketFirstRunOrigin, MarketInstallSource } from './marketInstalled.js';

/** Where a component is used on this computer (detail page, Delete confirmation). */
export interface IMarketComponentUsage {
	/** Template names (global templates and workspace copies, each counted once by id). */
	readonly templates: readonly string[];
	/** Workflow titles whose canvas has a card of the component. */
	readonly workflows: readonly string[];
}

/**
 * UI-153: the installed Market Apps of this user (installed.json) and Get / Delete. The state itself is
 * `marketInstalledState` (marketInstalled.ts), which palettes and AI tools read synchronously.
 */
export interface IMarketInstallService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	/** Resolves once installed.json was read (or created on the first run). */
	whenLoaded(): Promise<void>;
	/** How the first installed list was made (undefined until loaded, or when the file has no origin). */
	readonly origin: MarketFirstRunOrigin | undefined;
	/** The installed.json file of this user. */
	installedFile(): URI;
	isInstalled(ref: IMarketItemRef): boolean;
	/** Installs the Apps; returns the ones that were not installed before. */
	install(refs: readonly IMarketItemRef[], by: MarketInstallSource): Promise<IMarketItemRef[]>;
	/** Deletes (uninstalls) an App; returns false when it was not installed. */
	uninstall(ref: IMarketItemRef): Promise<boolean>;
	/** Templates and workflows on this computer with a card of the component. */
	componentUsage(type: string): Promise<IMarketComponentUsage>;
}

export const IMarketInstallService = createDecorator<IMarketInstallService>('marketInstallService');
