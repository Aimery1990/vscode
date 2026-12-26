/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { VSBufferReadableStream } from '../../../common/buffer.js';

const offlineName = 'Offline';

/**
 * Checks if the given error is offline error
 */
export function isOfflineError(error: unknown): boolean {
	if (error instanceof OfflineError) {
		return true;
	}
	return error instanceof Error && error.name === offlineName && error.message === offlineName;
}

export class OfflineError extends Error {
	constructor() {
		super(offlineName);
		this.name = this.message;
	}
}

export interface IHeaders {
	'Proxy-Authorization'?: string;
	'x-operation-id'?: string;
	'retry-after'?: string;
	etag?: string;
	'Content-Length'?: string;
	'activityid'?: string;
	'X-Market-User-Id'?: string;
	[header: string]: string | string[] | undefined;
}

export interface IRequestOptions {
	type?: string;
	url?: string;
	user?: string;
	password?: string;
	headers?: IHeaders;
	timeout?: number;
	data?: string;
	followRedirects?: number;
	proxyAuthorization?: string;
	/**
	 * A signal to not cache the response. This may not
	 * be supported in all implementations.
	 */
	disableCache?: boolean;
	/**
	 * Identifies the call site making this request, used for telemetry.
	 * Use "NO_FETCH_TELEMETRY" to opt out of request telemetry.
	 */
	callSite: string;
	/**
	 * AI-37: a cancel also ends a request whose reply is being read (else only one whose reply has not begun), so the
	 * server hears that nobody reads it any more. Not supported in all implementations.
	 */
	endsReply?: boolean;
	/**
	 * AI-37: it does not wait for the connections other requests hold. Chromium opens six to a server without HTTP/2, and
	 * replies of a model that are being written can hold them all for minutes. Sent without cookies. Not supported in all
	 * implementations.
	 */
	ownConnection?: boolean;
}

export interface IRequestContext {
	res: {
		headers: IHeaders;
		statusCode?: number;
	};
	stream: VSBufferReadableStream;
}
