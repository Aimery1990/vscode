/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { IAiJudgeStore } from '../common/aiJudgeCache.js';

/** CI-196: the saved verdicts of the "judge by meaning" calls (application storage, kept with the account's settings). */
export const AI_JUDGE_STORAGE_KEY = 'anyagent.aiJudgeCache.v1';

export function storageJudgeStore(storage: IStorageService | undefined): IAiJudgeStore | undefined {
	if (!storage) {
		return undefined;
	}
	return {
		read: () => {
			try {
				const raw = storage.get(AI_JUDGE_STORAGE_KEY, StorageScope.APPLICATION);
				const v = raw ? JSON.parse(raw) : {};
				return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, string> : {};
			} catch {
				return {};
			}
		},
		write: all => storage.store(AI_JUDGE_STORAGE_KEY, JSON.stringify(all), StorageScope.APPLICATION, StorageTarget.USER)
	};
}
