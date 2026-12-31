/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { mainWindow } from '../../../../base/browser/window.js';
import { IReaderAudioClip } from '../common/reader.js';

/**
 * UI-178 Reader: the readings of this window that are alive (DEMOW-0147): the voice is being made, it plays, or the
 * user paused it.
 *
 * Why they live here and not in the card: the browser lets a page play sound only through an audio element that was
 * started during a click, and it remembers that for this ONE element. A new element needs a new click
 * (`NotAllowedError: play() can only be initiated by a user gesture`). The ticket page throws a card away and builds
 * a new one whenever it draws itself again (the note of a reading arrives, a file of the ticket changes), so an
 * element that belongs to a card is lost with it, and with it the permission to play. A reading therefore keeps its
 * one element from the click to the end of the sound; the rows only show it. Between two cards the element waits in
 * the page body, where it goes on playing.
 */
export interface IReaderReading {
	/** The Reader card it belongs to; undefined: a row that belongs to no card and is never kept. */
	readonly card: string | undefined;
	/** The clip of this reading; undefined while its voice is still being made. */
	clip?: IReaderAudioClip;
	/** The audio element of this reading; undefined: the row that shows it brings its own. */
	audio?: HTMLAudioElement;
	/** The blob URL the element plays from (first the silence of the click, then the voice). */
	url?: string;
	/** True once the element has the voice itself. */
	loaded: boolean;
	/** True while it should sound: from the click until its end, a pause, or the start of another reading. */
	wantsPlay: boolean;
	/** True once a card was drawn from a saved value that has this clip. */
	saved?: boolean;
	/** The row that shows it now; undefined between two cards. */
	row?: object;
	/** How far the read aloud box was scrolled when its card went away. */
	boxTop?: number;
}

/** A reading without a row is given up after this time (its card never came back). */
const READER_READING_WAIT_MS = 5_000;
/** The silent clip of a click: its samples are all zero, and it may end before the voice is ready. */
const READER_SILENCE_SECONDS = 1;

function silentWavUrl(): string | undefined {
	try {
		const rate = 16000;
		const n = rate * READER_SILENCE_SECONDS;
		const buf = new ArrayBuffer(44 + n * 2);
		const dv = new DataView(buf);
		const ascii = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) { dv.setUint8(o + i, s.charCodeAt(i)); } };
		ascii(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
		dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
		dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true);
		ascii(36, 'data'); dv.setUint32(40, n * 2, true);
		return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
	} catch {
		return undefined; // no Blob / URL here: the row brings its own element
	}
}

export class ReaderReadings {

	private readonly all = new Set<IReaderReading>();
	private readonly timers = new Map<IReaderReading, number>();

	/** A reading of this card begins. Call it inside the click: the element starts there, without a sound, so the
	 * browser lets it play the voice later, however long the speech service takes. */
	begin(card: string, log?: (line: string) => void): IReaderReading {
		const reading: IReaderReading = { card, loaded: false, wantsPlay: true };
		this.all.add(reading);
		const AudioCtor = (mainWindow as unknown as { Audio?: new (src?: string) => HTMLAudioElement }).Audio;
		const url = typeof AudioCtor === 'function' ? silentWavUrl() : undefined;
		if (!url || !AudioCtor) {
			return reading;
		}
		reading.url = url;
		reading.audio = new AudioCtor(url);
		reading.audio.play().then(
			() => log?.('[Reader] reading: the browser lets this element play'),
			err => log?.(`[Reader] reading: the silent start did not finish (${String((err as Error | undefined)?.name || err)})`)
		);
		return reading;
	}

	/** The living reading of this clip that no row shows. */
	find(card: string, clip: IReaderAudioClip): IReaderReading | undefined {
		return this.ofCard(card).find(r => !r.row && r.clip?.fileName === clip.fileName && r.clip.text === clip.text);
	}

	ofCard(card: string): IReaderReading[] {
		return [...this.all].filter(r => r.card === card);
	}

	has(reading: IReaderReading): boolean {
		return this.all.has(reading);
	}

	/** Keeps a reading (a saved clip the user started) alive when its card is drawn again. */
	keep(reading: IReaderReading): void {
		if (reading.card !== undefined) {
			this.all.add(reading);
		}
	}

	/** `row` shows this reading from now on. */
	attach(reading: IReaderReading, row: object): void {
		this.stopTimer(reading);
		reading.row = row;
	}

	/** No row shows this reading now: the element goes on in the page body until the next row takes it. The move
	 * happens in one step, so the browser does not pause it. */
	park(reading: IReaderReading): void {
		this.stopTimer(reading);
		reading.row = undefined;
		if (reading.card === undefined) {
			return; // never kept: whoever took the element has it now
		}
		if (reading.audio) {
			mainWindow.document.body.appendChild(reading.audio);
		}
		this.timers.set(reading, mainWindow.setTimeout(() => this.release(reading), READER_READING_WAIT_MS));
	}

	/** Only one reading sounds at a time: stops every other one. A voice that is still being made is left alone. */
	stopOthers(reading: IReaderReading): void {
		for (const other of this.all) {
			if (other !== reading && other.loaded && other.audio && (other.wantsPlay || !other.audio.paused)) {
				other.wantsPlay = false;
				other.audio.pause();
			}
		}
	}

	/** The user left this card (another tab, the ticket closed): what no row shows falls silent for good, and a voice
	 * that is still being made will not start by itself. */
	leave(card: string): void {
		for (const reading of this.ofCard(card)) {
			if (reading.clip && !reading.row) {
				this.release(reading);
			} else if (!reading.clip) {
				reading.wantsPlay = false;
			}
		}
	}

	/** Ends a reading: the sound stops and its bytes are given back. */
	release(reading: IReaderReading): void {
		this.stopTimer(reading);
		this.all.delete(reading);
		reading.wantsPlay = false;
		const { audio, url } = reading;
		if (audio) {
			audio.pause();
			if (!reading.row) {
				audio.remove();
			}
		}
		if (url) {
			URL.revokeObjectURL(url);
			reading.url = undefined;
		}
	}

	private stopTimer(reading: IReaderReading): void {
		const timer = this.timers.get(reading);
		if (timer !== undefined) {
			mainWindow.clearTimeout(timer);
			this.timers.delete(reading);
		}
	}
}

/** The living readings of this window (never saved: after a restart there are none, so nothing sounds by itself). */
export const readerReadings = new ReaderReadings();
