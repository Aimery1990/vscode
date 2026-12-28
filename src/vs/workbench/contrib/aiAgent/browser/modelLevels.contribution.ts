/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { timeout } from '../../../../base/common/async.js';
import { CancellationTokenSource } from '../../../../base/common/cancellation.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { IRequestContext } from '../../../../base/parts/request/common/request.js';
import { effectiveAnyAgentWebServerUrl } from '../../../../platform/anyagentWeb/common/anyagentWeb.js';
import { IMainProcessService } from '../../../../platform/ipc/common/mainProcessService.js';
import { ILogService } from '../../../../platform/log/common/log.js';
import { RequestChannelClient } from '../../../../platform/request/common/requestIpc.js';
import { IStorageService, StorageScope, StorageTarget } from '../../../../platform/storage/common/storage.js';
import { registerWorkbenchContribution2, WorkbenchPhase, IWorkbenchContribution } from '../../../common/contributions.js';
import { accountStorageKey } from '../../customModules/common/anyagentAccountData.js';
import { MODEL_LEVEL_TABLE_MAX_CHARS, MODEL_LEVEL_TABLE_SCHEMA, parseModelLevelTableText } from '../common/thinkingLevels.js';
import { ThinkingMemory, thinkingMemory } from '../common/thinkingMemory.js';
import { ILlmTransport, readBody } from './llmProviders/llmHttp.js';

/*
 * CI-273: gets the table of thinking levels per model from our server (the AnyAgent Web server; no sign-in): at start and
 * whenever a model is picked. The whole table is asked for and the model is looked up here, so the request never says
 * which model, endpoint or account is used. Nothing waits for it; the last good table is kept on this computer.
 */

const TABLE_KEY = 'anyagent.modelLevelTable.v1';
const MEMORY_KEY = 'anyagent.thinkingLevels.v1';
const SERVER_URL_KEY = 'anyagentWeb.serverUrl';
export const MODEL_LEVEL_TABLE_TIMEOUT_MS = 3000;

interface ISavedTable { readonly etag: string; readonly text: string }

/** Where the last good table is kept. */
export interface IModelLevelTableStorage {
	load(): string | undefined;
	save(text: string): void;
}

export class ModelLevelTableLoader {
	private etag = '';
	private running: Promise<void> | undefined;

	constructor(
		private readonly transport: ILlmTransport,
		private readonly serverUrl: () => string,
		private readonly storage: IModelLevelTableStorage,
		private readonly memory: ThinkingMemory = thinkingMemory,
		private readonly log: (text: string) => void = () => { },
		private readonly timeoutMs = MODEL_LEVEL_TABLE_TIMEOUT_MS
	) {
		try {
			const saved = JSON.parse(storage.load() ?? 'null') as ISavedTable | null;
			const table = typeof saved?.text === 'string' ? parseModelLevelTableText(saved.text) : undefined;
			if (saved && table) {
				memory.setTable(table);
				this.etag = String(saved.etag ?? '');
			}
		} catch { /* no saved copy that can be read: the table built into the app */ }
	}

	/** Asks for a newer table (requests at the same time share one). Never fails and never waits longer than the limit. */
	refresh(): Promise<void> {
		this.running ??= this.load().catch(err => this.log(`the table of thinking levels was not loaded: ${err instanceof Error ? err.message : String(err)}`)).finally(() => this.running = undefined);
		return this.running;
	}

	private async load(): Promise<void> {
		const cts = new CancellationTokenSource();
		try {
			const got = await Promise.race([this.request(cts), timeout(this.timeoutMs, cts.token).then(() => { throw new Error(`no answer within ${this.timeoutMs} ms`); })]);
			if (!got) {
				return;
			}
			const table = parseModelLevelTableText(got.text);
			if (!table) {
				this.log('the table of thinking levels from the server is not valid: the last good one stays');
				return;
			}
			this.etag = got.etag;
			this.storage.save(JSON.stringify({ etag: got.etag, text: got.text } satisfies ISavedTable));
			this.memory.setTable(table);
		} finally {
			cts.dispose(true);
		}
	}

	private async request(cts: CancellationTokenSource): Promise<ISavedTable | undefined> {
		const response: IRequestContext = await this.transport.request({
			type: 'GET',
			url: `${this.serverUrl().replace(/\/+$/, '')}/api/model-levels?schema=${MODEL_LEVEL_TABLE_SCHEMA}`,
			headers: { Accept: 'application/json', ...(this.etag ? { 'If-None-Match': this.etag } : {}) },
			timeout: this.timeoutMs,
			callSite: 'modelLevelTable'
		}, cts.token);
		if (response.res.statusCode === 304) {
			return undefined;
		}
		if (response.res.statusCode !== 200) {
			throw new Error(`HTTP ${response.res.statusCode}`);
		}
		let size = 0;
		const text = await readBody(response, cts.token, chunk => {
			size += chunk.length;
			if (size > MODEL_LEVEL_TABLE_MAX_CHARS) {
				cts.cancel();
			}
		});
		const etag = response.res.headers['etag'];
		return { etag: typeof etag === 'string' && etag.length <= 200 ? etag : '', text };
	}
}

export class ModelLevelsContribution extends Disposable implements IWorkbenchContribution {
	static readonly ID = 'workbench.contrib.anyagentModelLevels';

	constructor(
		@IStorageService storageService: IStorageService,
		@IMainProcessService mainProcessService: IMainProcessService,
		@ILogService logService: ILogService
	) {
		super();
		thinkingMemory.attach({
			load: () => storageService.get(accountStorageKey(MEMORY_KEY, storageService), StorageScope.PROFILE),
			save: text => storageService.store(accountStorageKey(MEMORY_KEY, storageService), text, StorageScope.PROFILE, StorageTarget.MACHINE)
		});
		// another window learned something or read a model list
		this._register(storageService.onDidChangeValue(StorageScope.PROFILE, undefined, this._store)(e => {
			if (e.external && e.key === accountStorageKey(MEMORY_KEY, storageService)) {
				thinkingMemory.reload();
			}
		}));
		const loader = new ModelLevelTableLoader(
			new RequestChannelClient(mainProcessService.getChannel('request')),
			() => effectiveAnyAgentWebServerUrl(storageService.get(SERVER_URL_KEY, StorageScope.APPLICATION)),
			{
				load: () => storageService.get(TABLE_KEY, StorageScope.APPLICATION),
				save: text => storageService.store(TABLE_KEY, text, StorageScope.APPLICATION, StorageTarget.MACHINE)
			},
			thinkingMemory,
			text => logService.info(`[ModelLevels] ${text}`)
		);
		this._register(thinkingMemory.onDidPickModel(() => { void loader.refresh(); }));
		void loader.refresh();
	}
}

registerWorkbenchContribution2(ModelLevelsContribution.ID, ModelLevelsContribution, WorkbenchPhase.AfterRestored);
