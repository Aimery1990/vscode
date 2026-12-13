/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Emitter } from '../../../../base/common/event.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { InstantiationType, registerSingleton } from '../../../../platform/instantiation/common/extensions.js';
import { AgentFocusView, agentFocusKey, IAgentFocusSelection, IAgentFocusService, isEmptySelection, selectionSignature } from '../common/agentFocusContext.js';

/** CI-147: the view and the selection of each ticket editor, by ticket folder (see {@link IAgentFocusService}). */
export class AgentFocusService extends Disposable implements IAgentFocusService {
	declare readonly _serviceBrand: undefined;

	private readonly _onDidChange = this._register(new Emitter<string>());
	readonly onDidChange = this._onDidChange.event;

	private readonly _views = new Map<string, AgentFocusView>();
	private readonly _selections = new Map<string, IAgentFocusSelection>();

	setView(folder: URI, view: AgentFocusView): void {
		const key = agentFocusKey(folder);
		if (this._views.get(key) === view) {
			return;
		}
		this._views.set(key, view);
		this._onDidChange.fire(key);
	}

	getView(folderKey: string): AgentFocusView | undefined {
		return this._views.get(agentFocusKey(folderKey));
	}

	setSelection(folder: URI, selection: IAgentFocusSelection | undefined): void {
		const key = agentFocusKey(folder);
		const before = this._selections.get(key);
		if (selectionSignature(before) === selectionSignature(selection)) {
			return;
		}
		if (!selection || isEmptySelection(selection)) {
			this._selections.delete(key);
		} else {
			this._selections.set(key, selection);
		}
		this._onDidChange.fire(key);
	}

	getSelection(folderKey: string): IAgentFocusSelection | undefined {
		return this._selections.get(agentFocusKey(folderKey));
	}
}

registerSingleton(IAgentFocusService, AgentFocusService, InstantiationType.Delayed);
