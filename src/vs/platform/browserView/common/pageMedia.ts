/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/** CI-352: runs in each frame of a page. `play`: the one that was played last, else the biggest. */
export const PAGE_MEDIA = `async action => {
	const all = [...document.querySelectorAll('video,audio')], plays = m => !m.paused && !m.ended, loud = m => !m.muted && m.volume > 0;
	if (action === 'look') { const now = all.filter(plays); return { count: now.length, loud: now.some(loud) }; }
	if (action === 'play') {
		const size = m => m.clientWidth * m.clientHeight, m = all.filter(x => !plays(x) && (x.currentSrc || x.src)).sort((a, b) => (b.currentTime > 0) - (a.currentTime > 0) || size(b) - size(a))[0];
		if (!m) { return { count: all.filter(plays).length, loud: false }; }
		await Promise.race([m.play().catch(() => undefined), new Promise(r => setTimeout(r, 1000))]); return { count: 1, loud: loud(m) };
	}
	const now = all.filter(m => plays(m) && (action === 'pause' || loud(m))); now.forEach(m => m.pause()); return { count: now.length, loud: now.some(loud) };
}`;
