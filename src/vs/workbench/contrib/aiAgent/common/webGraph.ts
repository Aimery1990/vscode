/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-236 (ANYAG-1184): the graph of the tasks of an AI Agent card for AnyAgent Web. This computer works out the places
 * and the words, the phone only draws them; it asks for it only while the graph is open. Nothing here changes a run.
 */

export interface IWebGraphRequest {
	/** The inside of this task (else the graph). */
	readonly task?: string;
	/** With `task`: the rows that are not as they are at the start (else the step it is at is open). */
	readonly open?: readonly string[];
	/** The room for the graph on the page, in pixels. */
	readonly width?: number;
	/** IWebGraph.v of the answer the page has: when nothing changed since then, only that is said. */
	readonly known?: string;
}

/** Something to draw: a text, or an element with only these properties. The page makes it with `textContent`. */
export type WebPart = string | {
	/** div when it is not said */
	readonly t?: 'span' | 'ul' | 'li' | 'pre' | 'button' | 'details' | 'summary';
	readonly c?: string;
	/** A row that opens, or a button for the rest of a text: this name goes into `open` when it is tapped. */
	readonly k?: string;
	/** details: it is open. */
	readonly o?: true;
	/** A tap opens this task. */
	readonly task?: string;
	/** A time that counts up from here (the clock of this computer, as `at`). */
	readonly since?: number;
	/** The share of a piece of the progress bar. */
	readonly grow?: number;
	/** A button that copies this text (UI-254). */
	readonly copies?: string;
	/** What such a button says. */
	readonly say?: string;
	readonly n?: readonly WebPart[];
};

export interface IWebGraphBox {
	/** Of the tests that run again and the final check (UI-242): the name, and no title. */
	readonly id: string;
	readonly x: number;
	readonly y: number;
	readonly w: number;
	readonly h: number;
	readonly title: string;
	readonly icon: string;
	readonly tone: string;
	readonly spin?: true;
	/** It is no task but one of these two. */
	readonly check?: true;
	/** UI-259: other boxes stand in it: its words are one line at the top. */
	readonly frame?: true;
	/** UI-259: it has room for one line of its name only. */
	readonly low?: true;
	/** UI-259: a stage of the run that is still to come. */
	readonly toCome?: true;
	readonly lines: readonly string[];
	/** All of it in words, for a screen reader. */
	readonly label: string;
}

export interface IWebGraphPicture {
	readonly direction: 'down' | 'right';
	readonly width: number;
	readonly height: number;
	readonly boxes: readonly IWebGraphBox[];
	/** In the order they are drawn. */
	readonly lines: readonly { readonly d: string; readonly kind: string; readonly state: string; readonly slow?: true }[];
	readonly conditions: readonly { readonly x: number; readonly y: number; readonly w: number; readonly h: number; readonly text: string }[];
}

export interface IWebGraph {
	/** The time of this computer (ms): the phone counts with it, its own clock may differ. */
	readonly at: number;
	readonly v: string;
	/** Nothing changed since `known`. */
	readonly same?: true;
	readonly running: boolean;
	/** There is nothing to draw: why. */
	readonly none?: string;
	/** What goes on, and how far it is. */
	readonly head?: readonly WebPart[];
	readonly graph?: IWebGraphPicture;
	readonly task?: { readonly id: string; readonly open: readonly string[]; readonly parts: readonly WebPart[] };
}

const MAX_OPEN = 200;
const MAX_NAME = 200;

/** The request of the page; undefined: it is none. */
export function readWebGraphRequest(p: { readonly [name: string]: unknown }): IWebGraphRequest | undefined {
	const { task, open, width, known } = p;
	const name = (v: unknown): v is string => typeof v === 'string' && !!v && v.length <= MAX_NAME;
	if (task !== undefined && !name(task) || known !== undefined && !name(known) || width !== undefined && !(typeof width === 'number' && width >= 100 && width <= 10_000)
		|| open !== undefined && !(Array.isArray(open) && open.length <= MAX_OPEN && open.every(name))) {
		return undefined;
	}
	return { ...(task !== undefined ? { task } : {}), ...(open !== undefined ? { open } : {}), ...(width !== undefined ? { width } : {}), ...(known !== undefined ? { known } : {}) };
}
