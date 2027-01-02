/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Sequencer } from '../../../../base/common/async.js';
import { Emitter, Event } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { createDecorator } from '../../../../platform/instantiation/common/instantiation.js';
import { ISecretStorageService } from '../../../../platform/secrets/common/secrets.js';
import { IStorageService } from '../../../../platform/storage/common/storage.js';
import { accountSecretKey } from '../../customModules/common/anyagentAccountData.js';
import { IWebRule, IWebRulesState, readWebRules, rulesFor, WEB_RULES_AGREEMENT_VERSION } from '../common/webRules.js';

export const IWebRulesService = createDecorator<IWebRulesService>('anyagentWebRulesService');

/** CI-351: the user's rules for the AI on web pages. They belong to the account and are encrypted as a whole. */
export interface IWebRulesService {
	readonly _serviceBrand: undefined;
	readonly onDidChange: Event<void>;
	read(): Promise<IWebRulesState>;
	agree(yes: boolean): Promise<void>;
	/** Adds the rule or replaces the one with its id. */
	save(rule: IWebRule): Promise<void>;
	remove(id: string): Promise<void>;
	/** The rules that count for this page now. */
	rulesFor(address: string): Promise<readonly IWebRule[]>;
	/** Notes what was done without a question. */
	used(site: string, what: string): void;
}

const KEY = 'anyagent.webRules.v1';

export class WebRulesService extends Disposable implements IWebRulesService {
	declare readonly _serviceBrand: undefined;
	private readonly _onDidChange = this._register(new Emitter<void>());
	readonly onDidChange = this._onDidChange.event;
	private readonly changes = new Sequencer();

	constructor(
		@ISecretStorageService private readonly secrets: ISecretStorageService,
		@IStorageService private readonly storage: IStorageService,
	) {
		super();
		// (also a change in another window)
		this._register(this.secrets.onDidChangeSecret(key => {
			if (key === this.key()) {
				this._onDidChange.fire();
			}
		}));
	}

	private key(): string {
		return accountSecretKey(KEY, this.storage);
	}

	async read(): Promise<IWebRulesState> {
		return readWebRules(await this.secrets.get(this.key()));
	}

	private change(how: (s: IWebRulesState) => IWebRulesState): Promise<void> {
		return this.changes.queue(async () => this.secrets.set(this.key(), JSON.stringify(how(await this.read()))));
	}

	agree(yes: boolean): Promise<void> {
		return this.change(({ rules, uses }) => ({ rules, uses, ...(yes ? { agreed: { version: WEB_RULES_AGREEMENT_VERSION, at: Date.now() } } : {}) }));
	}

	save(rule: IWebRule): Promise<void> {
		return this.change(s => ({ ...s, rules: s.rules.some(r => r.id === rule.id) ? s.rules.map(r => r.id === rule.id ? rule : r) : [...s.rules, rule] }));
	}

	remove(id: string): Promise<void> {
		return this.change(s => ({ ...s, rules: s.rules.filter(r => r.id !== id) }));
	}

	async rulesFor(address: string): Promise<readonly IWebRule[]> {
		// (when they cannot be read, AnyAgent asks as without rules)
		return rulesFor(await this.read().catch(() => readWebRules(undefined)), address);
	}

	used(site: string, what: string): void {
		this.change(s => ({ ...s, uses: [{ at: Date.now(), site, what: what.slice(0, 200) }, ...s.uses].slice(0, 50) })).catch(() => { /* (only a note) */ });
	}
}
