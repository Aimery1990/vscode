/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { ITicketSubtreeNode } from '../../../workspacesExplorer/common/ticketSubtreeCount.js';
import { CanonicalStatusCategory } from '../../../workspacesExplorer/common/workspacesExplorer.js';
import { AnyAgentWebDetails } from '../../electron-browser/anyagentWebDetails.js';

suite('AnyAgentWebDetails count pill (UI-170)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ws = URI.file('/tmp/ui170-web');
	const t = (id: string, title: string, status: string, category: CanonicalStatusCategory, extra: Partial<ITicketSubtreeNode> = {}, children: ITicketSubtreeNode[] = []): ITicketSubtreeNode =>
		({ ticketId: id, title, label: `${id} ${title}`, status, category, removed: false, children, resource: URI.joinPath(ws, id), ...extra });

	test('the red pill carries the problem list with IDs, reasons, categories and the ancestor IDs', () => {
		const failed = t('W-3', 'Done but failed', 'Done', 'Done', { failure: { reasons: ['Last run failed'] }, lastRun: { status: 'Failed', at: '2026-12-16T05:00:00.000Z', error: 'Result is empty' } });
		const children = [t('W-1', 'Epic', 'In Progress', 'In Progress', {}, [t('W-2', 'Parent', 'Done', 'Done', {}, [failed])]), t('W-4', 'Waiting', 'Blocked', 'Blocked'), t('W-5', 'Fine', 'Todo', 'Todo')];
		const ancestors = new Map<string, string[]>([[failed.resource!.toString(), ['W-1', 'W-2']]]);
		const pill = AnyAgentWebDetails.countPill(children, false, r => ancestors.get(r.toString()) ?? [])!;
		assert.strictEqual(pill.problems, '2');
		assert.ok(pill.tooltip.includes('• W-3 Done but failed — Last run failed') && pill.tooltip.includes('Click the red number to list them and go to one'), pill.tooltip);
		assert.deepStrictEqual(pill.problem_list, [
			{ ticket_id: 'W-3', title: 'Done but failed', reason: 'Last run failed: Result is empty', kind: 'failing', status: 'Done', status_category: 'Done', ancestors: ['W-1', 'W-2'] },
			{ ticket_id: 'W-4', title: 'Waiting', reason: 'Blocked', kind: 'blocked', status: 'Blocked', status_category: 'Blocked', ancestors: [] }
		]);
		// no problems: no list
		assert.strictEqual(AnyAgentWebDetails.countPill([t('W-5', 'Fine', 'Todo', 'Todo')], false)?.problem_list, undefined);
	});
});
