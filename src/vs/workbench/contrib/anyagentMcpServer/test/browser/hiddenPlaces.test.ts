/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IHiddenPlace, withoutHiddenPlaces } from '../../common/hiddenPlaces.js';

const ROOT = '/Users/me/My Space';
const PLACE: IHiddenPlace = { root: ROOT, paths: [`${ROOT}/DEMO-0001/DEMO-0002`.toLowerCase(), `/private${ROOT}/DEMO-0001/DEMO-0002`] };
const clean = (v: unknown) => JSON.parse(withoutHiddenPlaces(JSON.stringify(v), [PLACE]));

suite('Protected places in answers for other AI apps', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('entries about it are left out, the others stay', () => {
		assert.deepStrictEqual(clean({
			count: 3, tree: [
				{ ticket_id: 'DEMO-0001', title: 'Open', children: [{ ticket_id: 'DEMO-0002', title: 'Secret' }, { ticket_id: 'DEMO-0003', path: `${ROOT}/DEMO-0001/DEMO-0002/DEMO-0003`, title: 'Secret child' }, { ticket_id: 'DEMO-00021', title: 'Other' }] }],
			link_to: ['DEMO-0002', 'DEMO-0004']
		}), { count: 3, tree: [{ ticket_id: 'DEMO-0001', title: 'Open', children: [{ ticket_id: 'DEMO-00021', title: 'Other' }] }], link_to: ['DEMO-0004'] });
	});

	test('mentions are masked, also as an address', () => {
		assert.deepStrictEqual(clean({ error: `No ticket at '${ROOT}/DEMO-0001/DEMO-0002'`, note: `file://${encodeURI(ROOT)}/DEMO-0001/DEMO-0002/.agents/ticket.md and DEMO-0002.` }),
			{ error: 'No ticket at \'(protected)\'', note: '(protected) and (protected).' });
	});

	test('a drawn tree loses the lines, also of the tickets inside', () => {
		assert.deepStrictEqual(JSON.parse(withoutHiddenPlaces(JSON.stringify({ tree_view: '- DEMO-0001 Open\n  - DEMO-0002 Secret\n    - DEMO-0003 Secret child\n- DEMO-0004 Fine' }), [{ ...PLACE, tickets: ['DEMO-0003'] }])),
			{ tree_view: '- DEMO-0001 Open\n- DEMO-0004 Fine' });
	});

	test('plain text loses the lines about it', () => {
		assert.strictEqual(withoutHiddenPlaces('- DEMO-0001 Open\n  - DEMO-0002 Secret\n- DEMO-0004 Fine', [PLACE]), '- DEMO-0001 Open\n- DEMO-0004 Fine');
		assert.strictEqual(withoutHiddenPlaces('DEMO-0002', []), 'DEMO-0002');
	});
});
