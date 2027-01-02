/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { ServicesAccessor } from '../../../../platform/instantiation/common/instantiation.js';
import { CommandsRegistry } from '../../../../platform/commands/common/commands.js';
import { registerMainProcessRemoteService } from '../../../../platform/ipc/electron-browser/services.js';
import { ANYAGENT_INSTALLATION_CHANNEL, BEGIN_INSTALLATION_REPORT_COMMAND, END_INSTALLATION_REPORT_COMMAND, IAnyAgentInstallationService } from '../../../../platform/anyagentInstallation/common/installation.js';

registerMainProcessRemoteService(IAnyAgentInstallationService, ANYAGENT_INSTALLATION_CHANNEL);

CommandsRegistry.registerCommand(BEGIN_INSTALLATION_REPORT_COMMAND, (accessor: ServicesAccessor, accounts: unknown, signedInNow: unknown) => {
	const known = Array.isArray(accounts) ? accounts.filter(a => typeof a === 'string') : [];
	return accessor.get(IAnyAgentInstallationService).beginReport(known, typeof signedInNow === 'string' ? signedInNow : undefined);
});
CommandsRegistry.registerCommand(END_INSTALLATION_REPORT_COMMAND, (accessor: ServicesAccessor, account: unknown, sent: unknown) => accessor.get(IAnyAgentInstallationService).endReport(String(account), sent === true));
