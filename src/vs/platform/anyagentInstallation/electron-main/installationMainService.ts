/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2027 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { hostname, release } from 'os';
import { isMacintosh, isWindows } from '../../../base/common/platform.js';
import { generateUuid, isUUID } from '../../../base/common/uuid.js';
import { IProductService } from '../../product/common/productService.js';
import { IStateService } from '../../state/node/state.js';
import { anyAgentVersion, IAnyAgentInstallation, IAnyAgentInstallationService, IInstallationReport, ILastInstallationReport, InstallationReports } from '../common/installation.js';

/** In the state of the main process: one file for all profiles that an update keeps. */
const ID_KEY = 'anyagent.installationId';
const LAST_REPORT_KEY = 'anyagent.installationLastReport';

/** The name this computer has in its system. */
export function computerName(): string {
	return hostname().replace(/\.local$/i, '').replace(/\p{C}/gu, '').trim().slice(0, 80) || 'My computer';
}

export class AnyAgentInstallationMainService implements IAnyAgentInstallationService {
	declare readonly _serviceBrand: undefined;

	readonly installationId: string;
	private readonly reports: InstallationReports;

	constructor(
		@IStateService stateService: IStateService,
		@IProductService private readonly productService: IProductService
	) {
		const kept = stateService.getItem<string>(ID_KEY);
		this.installationId = typeof kept === 'string' && isUUID(kept) ? kept : generateUuid();
		if (this.installationId !== kept) {
			stateService.setItem(ID_KEY, this.installationId);
		}
		this.reports = new InstallationReports(() => stateService.getItem<ILastInstallationReport>(LAST_REPORT_KEY), last => stateService.setItem(LAST_REPORT_KEY, last));
	}

	async getInstallation(): Promise<IAnyAgentInstallation> {
		return {
			installationId: this.installationId,
			appVersion: anyAgentVersion(this.productService),
			os: isMacintosh ? 'macOS' : isWindows ? 'Windows' : 'Linux',
			osVersion: isMacintosh || isWindows ? process.getSystemVersion() : release(),
			computerName: computerName()
		};
	}

	async beginReport(accounts: readonly string[], signedInNow: string | undefined): Promise<IInstallationReport | undefined> {
		const account = this.reports.begin(accounts, signedInNow);
		return account === undefined ? undefined : { account, installation: await this.getInstallation() };
	}

	async endReport(account: string, sent: boolean): Promise<void> {
		this.reports.end(account, sent);
	}
}
