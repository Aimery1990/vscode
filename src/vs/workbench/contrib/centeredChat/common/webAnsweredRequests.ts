/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { answeredOnText, WEB_ANSWERED_ON_WEB } from './agentCentralWebPermission.js';

/** UI-194 / UI-209: the IDs of the permission requests of this window that were answered on AnyAgent Web (the latest 500). */
class WebAnsweredRequestIds {
	private readonly ids = new Set<string>();

	add(id: string): void {
		this.ids.add(id);
		if (this.ids.size > 500) {
			this.ids.delete(this.ids.values().next().value!);
		}
	}

	delete(id: string): void {
		this.ids.delete(id);
	}

	has(id: string): boolean {
		return this.ids.has(id);
	}

	/** " Answered on AnyAgent Web." for the permission line of a chat or a card's steps ('': answered on this computer). */
	suffix(id: string): string {
		return this.ids.has(id) ? ` ${answeredOnText(WEB_ANSWERED_ON_WEB)}` : '';
	}
}

export const webAnsweredRequests = new WebAnsweredRequestIds();
