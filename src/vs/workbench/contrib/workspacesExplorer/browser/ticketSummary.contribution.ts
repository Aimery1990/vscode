/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable } from '../../../../base/common/lifecycle.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { ITicketSummaryService } from '../common/ticketSummary.js';
import { TicketSummaryService } from './ticketSummaryService.js';

registerSingleton(ITicketSummaryService, TicketSummaryService, InstantiationType.Delayed);

/** CI-163: starts the ticket summary service so it hears new work log entries and status changes of this window. */
class TicketSummaryContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentTicketSummary';

	constructor(@ITicketSummaryService ticketSummaryService: ITicketSummaryService) {
		super();
		// instantiating the service is all it takes (it listens from its constructor)
		void ticketSummaryService;
	}
}

registerWorkbenchContribution2(TicketSummaryContribution.ID, TicketSummaryContribution, WorkbenchPhase.Eventually);
