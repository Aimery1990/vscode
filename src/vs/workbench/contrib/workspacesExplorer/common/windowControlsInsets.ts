/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-139: room to leave for the window's own buttons (macOS traffic lights on the left, Windows / Linux
 * window controls on the right) when a full-window overlay is drawn over the custom title bar.
 */
export interface IWindowControlsInsets {
	/** Width covered by window buttons on the left (macOS traffic lights). */
	readonly left: number;
	/** Width covered by window buttons on the right (Windows / Linux controls). */
	readonly right: number;
	/** Height of the band the buttons sit in (0 when there are none). */
	readonly height: number;
}

/** Width of the macOS traffic-light area: the same as the title bar's `.mac .window-controls-container { width: 70px }`. */
export const MAC_TRAFFIC_LIGHTS_WIDTH = 70;

export const NO_WINDOW_CONTROLS_INSETS: IWindowControlsInsets = { left: 0, right: 0, height: 0 };

/**
 * @param titlebarAreaRect `navigator.windowControlsOverlay.getTitlebarAreaRect()` (the part of the title bar NOT
 * covered by window buttons), or undefined when the window has no controls overlay.
 * @param windowWidth the window's inner width (CSS px).
 * @param macCustomTitlebar desktop macOS, custom title bar, not in native fullscreen: the traffic lights are drawn
 * over the page. Used only when the overlay rect is not available.
 * @param titlebarHeight the custom title bar height, for the fallback.
 */
export function computeWindowControlsInsets(
	titlebarAreaRect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number } | undefined,
	windowWidth: number,
	macCustomTitlebar: boolean,
	titlebarHeight: number
): IWindowControlsInsets {
	if (titlebarAreaRect && titlebarAreaRect.width > 0 && titlebarAreaRect.height > 0 && windowWidth > 0) {
		const left = Math.max(0, Math.round(titlebarAreaRect.x));
		const right = Math.max(0, Math.round(windowWidth - (titlebarAreaRect.x + titlebarAreaRect.width)));
		// Buttons wider than half the window are a bad reading, never a real layout.
		if (left + right < windowWidth / 2) {
			return left === 0 && right === 0 ? NO_WINDOW_CONTROLS_INSETS : { left, right, height: Math.round(titlebarAreaRect.y + titlebarAreaRect.height) };
		}
	}
	return macCustomTitlebar ? { left: MAC_TRAFFIC_LIGHTS_WIDTH, right: 0, height: titlebarHeight } : NO_WINDOW_CONTROLS_INSETS;
}
