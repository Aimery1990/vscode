/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * UI-70: the ticket page in a narrow editor (e.g. a right split of ~400 px). The page root gets width classes from
 * the editor's width (see `ticketPageWidthClasses`); the rules below apply only under them, so the normal width
 * keeps its look:
 *  - `edp-stacked` (< 840 px): the Attributes panel goes below the content instead of a 320 px column beside it;
 *  - `edp-narrow` (< 640 px): smaller page / card paddings, a smaller title, label / value rows stacked (name above a
 *    full-width value), card toolbars wrap;
 *  - `edp-xnarrow` (< 440 px): tighter still.
 * Many card parts carry inline styles, hence the `!important` overrides.
 */

export const TICKET_PAGE_STACKED_MAX_WIDTH = 840;
export const TICKET_PAGE_NARROW_MAX_WIDTH = 640;
export const TICKET_PAGE_XNARROW_MAX_WIDTH = 440;

export const TICKET_PAGE_WIDTH_CLASSES = ['edp-stacked', 'edp-narrow', 'edp-xnarrow'] as const;

/** The width classes of a ticket page `width` px wide (0: not laid out yet, no class). */
export function ticketPageWidthClasses(width: number): string[] {
	if (!(width > 0)) {
		return [];
	}
	const classes: string[] = [];
	if (width < TICKET_PAGE_STACKED_MAX_WIDTH) {
		classes.push('edp-stacked');
	}
	if (width < TICKET_PAGE_NARROW_MAX_WIDTH) {
		classes.push('edp-narrow');
	}
	if (width < TICKET_PAGE_XNARROW_MAX_WIDTH) {
		classes.push('edp-xnarrow');
	}
	return classes;
}

/**
 * The page padding (the editor's scroll container) for a width. `embeddedTop`: the top padding of a ticket page shown
 * inside a workflow canvas (room for the canvas toolbar above it).
 */
export function ticketPagePadding(width: number, embeddedTop?: number): string {
	const [vertical, horizontal] = width > 0 && width < TICKET_PAGE_XNARROW_MAX_WIDTH ? ['12px', '10px']
		: width > 0 && width < TICKET_PAGE_NARROW_MAX_WIDTH ? ['16px', '14px']
			: ['24px', '32px'];
	return embeddedTop !== undefined ? `${embeddedTop}px ${horizontal} ${vertical} ${horizontal}` : `${vertical} ${horizontal}`;
}

const R = '.entity-detail-root';
const N = `${R}.edp-narrow`;
const X = `${R}.edp-xnarrow`;

export const TICKET_PAGE_NARROW_CSS = `
/* ---- every width: the breadcrumb truncates its segments instead of wrapping (UI-70) ---- */
${R} .header-breadcrumb {
	flex-wrap: nowrap !important;
	min-width: 0;
}
${R} .header-breadcrumb > .breadcrumb-item {
	/* the ancestors give way first (shrink 20x faster), then the current ticket and the type chip */
	flex: 0 20 auto;
	min-width: 2.5em;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
${R} .header-breadcrumb > .breadcrumb-item.breadcrumb-item-current {
	flex: 0 1 auto;
	min-width: 4em;
}
${R} .header-breadcrumb > .ticket-type-badge-trigger {
	flex: 0 1 auto;
}
${R} .header-breadcrumb > .breadcrumb-sep,
${R} .header-breadcrumb > .ticket-template-version-controls {
	flex: 0 0 auto;
}
/* chips that insert a reference (Check, prompt, ...) are cut with an ellipsis, the tooltip names them */
${R} .check-insert-chip {
	max-width: 100%;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
${R} .header-breadcrumb > .ticket-type-badge-trigger {
	min-width: 2.5em;
	overflow: hidden;
}
${R} .header-breadcrumb > .ticket-type-badge-trigger > span:last-child {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
/* Parameters: long names and chips are cut with an ellipsis (full text in the tooltip), never past the card */
${R} .ticket-parameter-row {
	min-width: 0;
}
${R} .ticket-parameter-row > .ticket-parameter-name {
	min-width: 0 !important;
	flex: 0 1 auto;
	max-width: 50%;
}
${R} .ticket-parameter-name > .ticket-parameter-name-line {
	min-width: 0;
	max-width: 100%;
}
${R} .ticket-parameter-name .ticket-parameter-name-text,
${R} .ticket-parameter-name .ticket-param-copy-tag {
	min-width: 0;
	overflow: hidden;
	text-overflow: ellipsis;
	white-space: nowrap;
}
${R} .ticket-parameter-name .ticket-param-copy-tag {
	flex: 0 1 auto;
}
${R} .ticket-parameter-row > .ticket-parameter-control {
	min-width: 0;
}
${R} .ticket-parameter-control > .ticket-parameter-input {
	min-width: 0 !important;
	width: 100%;
}
${R} .ticket-parameters-title-group {
	flex-wrap: wrap;
	min-width: 0;
	row-gap: 4px;
}

/* ---- stacked: the Attributes panel below the content ---- */
${R}.edp-stacked .layout-container {
	grid-template-columns: minmax(0, 1fr) !important;
	gap: 20px !important;
}
${R}.edp-stacked .layout-container .sidebar {
	position: static !important;
	min-width: 0;
}

/* ---- narrow ---- */
${N} .section-card {
	padding: 14px 12px !important;
	/* UI-79: the full-bleed dividers of the shared card style follow this padding */
	--acc-card-pad-x: 12px;
}
${N} .sidebar {
	padding: 14px 12px !important;
}
${N} .ticket-title {
	font-size: 1.3em !important;
	overflow-wrap: anywhere;
}
${N} .header-title-row {
	gap: 6px !important;
}
${N} .desc-content-box {
	padding: 10px 12px !important;
}
${N} .section-title {
	flex-wrap: wrap;
	row-gap: 6px;
	min-width: 0;
}
${N} .section-title > * {
	min-width: 0;
	max-width: 100%;
}
${N} .ticket-parameter-row {
	flex-direction: column !important;
	align-items: stretch !important;
	gap: 6px !important;
	padding: 8px 10px !important;
}
${N} .ticket-parameter-row > .ticket-parameter-name {
	max-width: 100%;
}
${N} .ticket-parameter-row > .ticket-parameter-control {
	max-width: none !important;
	width: 100%;
}

${N} .header-breadcrumb {
	gap: 3px !important;
}
${N} .header-breadcrumb > .breadcrumb-sep {
	margin: 0 1px !important;
}
${N} .header-breadcrumb > .ticket-type-badge-trigger {
	margin-left: 2px !important;
}

/* long code lines wrap in a narrow card; the line number gutter can not follow wrapped lines, so it is hidden */
${N} .python-line-numbers-gutter {
	display: none !important;
}

/* ---- extra narrow ---- */
${X} .section-card {
	padding: 12px 10px !important;
	--acc-card-pad-x: 10px;
}
${X} .ticket-title {
	font-size: 1.2em !important;
}
`;
