/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { AgentFocusView, IAgentFocusLink, IAgentFocusNode, IAgentFocusSelection, IAgentFocusService } from '../../centeredChat/common/agentFocusContext.js';

/** The parts of a canvas node / link the selection needs (IFlowchartNode / IFlowchartLink). */
export interface ICanvasSelectionNodeLike {
	readonly id: string;
	readonly type?: string;
	readonly label?: string;
	readonly width?: number;
	readonly height?: number;
	readonly pipeline?: readonly { readonly component?: { readonly label?: string } }[];
}

export interface ICanvasSelectionLinkLike {
	readonly id: string;
	readonly from: string;
	readonly to: string;
	readonly label?: string;
}

/** CI-117: by shape and links only (titles are not read): a circle nothing links to is the start, any other circle an end. */
function shapeName(n: ICanvasSelectionNodeLike, links: readonly ICanvasSelectionLinkLike[]): string {
	if (n.type === 'diamond') {
		return 'decision';
	}
	if (n.type === 'circle') {
		return links.some(l => l.to === n.id) ? 'end' : 'start';
	}
	return 'step';
}

/**
 * CI-147: the selection of a workflow canvas (nodes and links, in the order they were picked) as Agent Central sees it.
 * Pure: the workflow editor passes its data and its selected ids.
 */
export function canvasSelectionOf(nodes: readonly ICanvasSelectionNodeLike[], links: readonly ICanvasSelectionLinkLike[], nodeIds: Iterable<string>, linkIds: Iterable<string>): IAgentFocusSelection | undefined {
	const byId = new Map(nodes.map(n => [n.id, n]));
	const selNodes: IAgentFocusNode[] = [];
	for (const id of nodeIds) {
		const n = byId.get(id);
		if (n) {
			const cards = (n.pipeline ?? []).map(s => (s.component?.label || '').trim()).filter(Boolean);
			selNodes.push({
				id: n.id, title: (n.label || '').trim(), shape: shapeName(n, links),
				...(n.width && n.height ? { width: Math.round(n.width), height: Math.round(n.height) } : {}),
				...(cards.length ? { cards } : {})
			});
		}
	}
	const selLinks: IAgentFocusLink[] = [];
	for (const id of linkIds) {
		const l = links.find(x => x.id === id);
		if (l) {
			selLinks.push({ id: l.id, from: l.from, to: l.to, fromTitle: (byId.get(l.from)?.label || l.from).trim(), toTitle: (byId.get(l.to)?.label || l.to).trim(), ...(l.label?.trim() ? { condition: l.label.trim() } : {}) });
		}
	}
	return selNodes.length || selLinks.length ? { kind: 'canvas', nodes: selNodes, links: selLinks } : undefined;
}

/**
 * CI-147: publishes a workflow editor's canvas selection and view to {@link IAgentFocusService} (a short delay, so a drag
 * or a box selection publishes once it settles). Disposing it clears what it published.
 */
export class AgentCanvasSelectionPublisher extends Disposable {
	private _folder: URI | undefined;
	private _view: AgentFocusView | undefined;
	private _timer: ReturnType<typeof setTimeout> | undefined;
	private _pending: (() => IAgentFocusSelection | undefined) | undefined;

	constructor(@IAgentFocusService private readonly _focusService: IAgentFocusService) {
		super();
		this._register(toDisposable(() => this.clear()));
	}

	/** The canvas shows another ticket (or none): the old one's selection is cleared. */
	setFolder(folder: URI | undefined): void {
		if (this._folder && folder?.toString() !== this._folder.toString()) {
			this.clear();
		}
		this._folder = folder;
	}

	setView(view: AgentFocusView): void {
		if (this._view !== undefined && this._view !== view) {
			// the canvas selection is not what the Details / Board view shows
			this.clear();
		}
		this._view = view;
		if (this._folder) {
			this._focusService.setView(this._folder, view);
		}
	}

	/** `compute` is called once the selection settles. */
	publish(compute: () => IAgentFocusSelection | undefined): void {
		if (!this._folder) {
			return;
		}
		this._pending = compute;
		if (this._timer === undefined) {
			this._timer = setTimeout(() => {
				this._timer = undefined;
				const fn = this._pending;
				this._pending = undefined;
				if (fn && this._folder) {
					this._focusService.setSelection(this._folder, fn());
				}
			}, 120);
		}
	}

	clear(): void {
		if (this._timer !== undefined) {
			clearTimeout(this._timer);
			this._timer = undefined;
		}
		this._pending = undefined;
		if (this._folder) {
			this._focusService.setSelection(this._folder, undefined);
		}
	}
}
