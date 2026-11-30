/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { TICKET_PAGE_NARROW_CSS, ticketPagePadding, ticketPageWidthClasses } from '../../browser/ticketPageNarrow.js';

suite('UI-70 ticket page at narrow widths', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('width classes: stacked < 840, narrow < 640, extra narrow < 440; none before layout', () => {
		assert.deepStrictEqual(ticketPageWidthClasses(0), []);
		assert.deepStrictEqual(ticketPageWidthClasses(1000), []);
		assert.deepStrictEqual(ticketPageWidthClasses(840), []);
		assert.deepStrictEqual(ticketPageWidthClasses(839), ['edp-stacked']);
		assert.deepStrictEqual(ticketPageWidthClasses(560), ['edp-stacked', 'edp-narrow']);
		assert.deepStrictEqual(ticketPageWidthClasses(400), ['edp-stacked', 'edp-narrow', 'edp-xnarrow']);
		assert.deepStrictEqual(ticketPageWidthClasses(320), ['edp-stacked', 'edp-narrow', 'edp-xnarrow']);
	});

	test('page padding: unchanged at normal width, smaller when narrow', () => {
		assert.strictEqual(ticketPagePadding(1000), '24px 32px');
		assert.strictEqual(ticketPagePadding(700), '24px 32px');
		assert.strictEqual(ticketPagePadding(560), '16px 14px');
		assert.strictEqual(ticketPagePadding(400), '12px 10px');
		assert.strictEqual(ticketPagePadding(0), '24px 32px');
		// a ticket page inside a workflow canvas keeps its 54 px top
		assert.strictEqual(ticketPagePadding(1000, 54), '54px 32px 24px 32px');
		assert.strictEqual(ticketPagePadding(400, 54), '54px 10px 12px 10px');
	});

	test('CSS: narrow rules are scoped to the width classes; the breadcrumb never wraps', () => {
		assert.match(TICKET_PAGE_NARROW_CSS, /\.entity-detail-root \.header-breadcrumb \{\s*flex-wrap: nowrap !important;/);
		assert.match(TICKET_PAGE_NARROW_CSS, /\.entity-detail-root\.edp-stacked \.layout-container \{\s*grid-template-columns: minmax\(0, 1fr\) !important;/);
		assert.match(TICKET_PAGE_NARROW_CSS, /\.entity-detail-root\.edp-narrow \.ticket-parameter-row \{\s*flex-direction: column !important;/);
		assert.match(TICKET_PAGE_NARROW_CSS, /\.entity-detail-root\.edp-narrow \.ticket-title \{\s*font-size: 1\.3em !important;/);
	});
});
