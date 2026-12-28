/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { IChatFullText } from './agentCentralFullText.js';

/*
 * AI-07: the Markdown of one Agent Central answer while it is written. A tool call writes its block in two halves: the
 * header before it runs, the result after it. When several conversations work on one answer, the halves of two calls would
 * mix, and every reader of the blocks (the folded steps, the history for the model, the website, Copy) would get them
 * wrong. So each writer takes a place: what it writes there stays in one piece, whatever was written after it meanwhile.
 * The places stand in the order they were taken, so the blocks stand in the order the calls began, like the step rows and
 * the plan's steps they are matched with. Nothing waits for a slow call, and Stop finds everything written so far.
 * With one conversation every text goes to the end, as before.
 */

/** A place in the answer's text. */
export interface IAnswerPlace {
	write(text: string): void;
	/** CI-175: the complete originals of what the next text shows shortened: added here before it is written. */
	readonly fullTexts: IChatFullText[];
}

/** The place of a model's words: what it says may not stay. */
export interface IReplyPlace extends IAnswerPlace {
	/** AI-37: takes away the last `chars` characters it wrote. */
	takeBack(chars: number): void;
}

export class AgentCentralAnswerText {
	private _text = '';
	/** Where each place ends now (in the text and in `fullTexts`), in the order they were taken. */
	private readonly ends: { text: number; full: number }[] = [];

	/**
	 * @param onText gets the whole text after every change
	 * @param fullTexts CI-175: the originals of the shortened texts, kept in the order of the text (Copy puts them back in it)
	 */
	constructor(private readonly onText: (text: string) => void, private readonly fullTexts: IChatFullText[] = []) { }

	/** The whole text now. */
	get text(): string {
		return this._text;
	}

	/** Takes a place at the end of the text. */
	place(): IReplyPlace {
		const end = { text: this._text.length, full: this.fullTexts.length };
		this.ends.push(end);
		const fullTexts: IChatFullText[] = [];
		return {
			fullTexts,
			takeBack: chars => {
				const from = Math.max(0, end.text - chars);
				this._text = this._text.slice(0, from) + this._text.slice(end.text);
				const gone = end.text - from;
				for (let i = this.ends.lastIndexOf(end); i < this.ends.length; i++) {
					this.ends[i].text -= gone;
				}
				this.onText(this._text);
			},
			write: text => {
				const originals = fullTexts.splice(0);
				this.fullTexts.splice(end.full, 0, ...originals);
				this._text = this._text.slice(0, end.text) + text + this._text.slice(end.text);
				// the places taken after this one move along
				for (let i = this.ends.lastIndexOf(end); i < this.ends.length; i++) {
					this.ends[i].text += text.length;
					this.ends[i].full += originals.length;
				}
				this.onText(this._text);
			}
		};
	}
}
