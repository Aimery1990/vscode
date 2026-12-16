/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { INativeHostService } from '../../../../platform/native/common/native.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { TicketScheduler } from '../browser/ticketScheduler.js';

/**
 * CI-179: starts the Schedule cards' runs while AnyAgent is open. Every window has the scheduler, but only the open
 * window with the lowest id starts runs (checked at every check, so another window takes over when it closes): a
 * scheduled time never starts twice from two windows.
 */
class TicketSchedulerContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentTicketScheduler';

	constructor(
		@IInstantiationService instantiationService: IInstantiationService,
		@INativeHostService nativeHostService: INativeHostService,
		@ILogService logService: ILogService
	) {
		super();
		let lastOwner: boolean | undefined;
		const isOwner = async (): Promise<boolean> => {
			let owner = true;
			try {
				const windows = await nativeHostService.getWindows({ includeAuxiliaryWindows: false });
				owner = !windows.some(w => w.id < nativeHostService.windowId);
			} catch {
				owner = true;
			}
			if (owner !== lastOwner) {
				lastOwner = owner;
				logService.info(`[Schedule] this window ${owner ? 'starts' : 'does not start'} the scheduled runs (window ${nativeHostService.windowId})`);
			}
			return owner;
		};
		const scheduler = this._register(instantiationService.createInstance(TicketScheduler, isOwner, () => Date.now()));
		scheduler.start();
	}
}

registerWorkbenchContribution2(TicketSchedulerContribution.ID, TicketSchedulerContribution, WorkbenchPhase.Eventually);
