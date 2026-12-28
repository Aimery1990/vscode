/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IJob } from '../../common/orchestration/jobModel.js';
import { repliesOf } from '../../common/orchestration/repliesNow.js';
import { IJobWorkerHost } from './jobHost.js';

/** UI-234: the same conversation; the screen learns too whether it waits for its model, or how far the reply is. `changed`: draw again. */
export function watchReplies(worker: IJobWorkerHost, job: IJob, changed: () => void): IJobWorkerHost {
	const replies = repliesOf(job);
	const drawn = (tell: () => void) => {
		const before = replies.version;
		tell();
		if (replies.version !== before) {
			changed();
		}
	};
	return {
		...worker,
		onEvent: (event, place) => {
			drawn(() => replies.event(worker, event, place));
			worker.onEvent(event, place);
		},
		onWriting: (reply, place) => {
			drawn(() => replies.writing(worker, reply, place));
			worker.onWriting?.(reply, place);
		},
		dispose: () => {
			drawn(() => replies.over(worker));
			worker.dispose();
		}
	};
}
