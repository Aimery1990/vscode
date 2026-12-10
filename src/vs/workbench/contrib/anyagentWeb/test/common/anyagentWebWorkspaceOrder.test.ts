/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { orderByPins, parseWorkspacePins, pinWorkspace, serializeWorkspacePins, unpinWorkspace } from '../../../workspacesExplorer/common/workspacePins.js';
import { workspacesResultForWeb } from '../../common/anyagentWebRequests.js';

/** The panel's getCanonicalId for a workspace id (uri.toString()). */
function paneCanonicalId(id: string): string {
	return id.startsWith('file://') ? URI.parse(id).fsPath.toLowerCase() : id.toLowerCase();
}

const FOLDERS = ['/tmp/ui112/Alpha', '/tmp/ui112/Beta', '/tmp/ui112/Gamma', '/tmp/ui112/Delta', '/tmp/ui112/Epsilon'];

/** What anyagent_list_workspaces returns for FOLDERS (same order as getWorkspaces()), plus one missing workspace. */
function toolResult() {
	const workspaces: Record<string, unknown>[] = FOLDERS.map((f, i) => ({ name: f.split('/').pop(), code: `W${i}`, workspace_id: `W${i}-0000`, path: URI.file(f).fsPath }));
	workspaces.push({ name: 'Gone', code: 'GONE', workspace_id: 'GONE-0000', path: URI.file('/tmp/ui112/Gone').fsPath, missing: true, missing_reason: 'gone' });
	return { count: workspaces.length, workspaces };
}

function names(result: unknown): string[] {
	return ((result as { workspaces: { name: string }[] }).workspaces).map(w => w.name);
}

function pinnedNames(result: unknown): string[] {
	return ((result as { workspaces: { name: string; pinned?: boolean }[] }).workspaces).filter(w => w.pinned).map(w => w.name);
}

suite('AnyAgent Web: workspaces in the Managed Workspaces panel order (ANYAG-0588 / UI-112)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('no pins: the panel order, nothing marked pinned, the missing one last', () => {
		for (const raw of [undefined, '', 'not json', '{}', '[]']) {
			const r = workspacesResultForWeb(toolResult(), raw);
			assert.deepStrictEqual(names(r), ['Alpha', 'Beta', 'Gamma', 'Delta', 'Epsilon', 'Gone'], String(raw));
			assert.deepStrictEqual(pinnedNames(r), []);
		}
	});

	test('pinned first, earliest pin on top, the rest in panel order, each pinned one marked', () => {
		let pins = pinWorkspace([], paneCanonicalId(URI.file(FOLDERS[3]).toString()), 1000); // Delta first
		pins = pinWorkspace(pins, paneCanonicalId(URI.file(FOLDERS[1]).toString()), 2000); // then Beta
		const r = workspacesResultForWeb(toolResult(), serializeWorkspacePins(pins)) as { count: number; workspaces: Record<string, unknown>[] };
		assert.deepStrictEqual(names(r), ['Delta', 'Beta', 'Alpha', 'Gamma', 'Epsilon', 'Gone']);
		assert.deepStrictEqual(pinnedNames(r), ['Delta', 'Beta']);
		assert.strictEqual(r.count, 6);
		assert.strictEqual(r.workspaces[0].workspace_id, 'W3-0000');
		assert.strictEqual(r.workspaces[0].path, URI.file(FOLDERS[3]).fsPath);
	});

	test('the same order as the panel draws it (orderByPins with getCanonicalId)', () => {
		const paneItems = FOLDERS.map(f => ({ id: URI.file(f).toString(), name: f.split('/').pop()! }));
		const raw = JSON.stringify([
			{ id: paneCanonicalId(paneItems[4].id), pinnedAt: 30 },
			{ id: paneCanonicalId(paneItems[2].id), pinnedAt: 10 },
			{ id: '/tmp/ui112/not-listed', pinnedAt: 5 }
		]);
		const pane = orderByPins(paneItems, parseWorkspacePins(raw), w => paneCanonicalId(w.id)).map(w => w.name);
		const web = names(workspacesResultForWeb(toolResult(), raw)).filter(n => n !== 'Gone');
		assert.deepStrictEqual(web, pane);
		assert.deepStrictEqual(web, ['Gamma', 'Epsilon', 'Alpha', 'Beta', 'Delta']);
	});

	test('unpinning one moves it back to its panel place', () => {
		const ids = FOLDERS.map(f => paneCanonicalId(URI.file(f).toString()));
		let pins = pinWorkspace(pinWorkspace([], ids[3], 1), ids[1], 2);
		pins = unpinWorkspace(pins, ids[3]);
		const r = workspacesResultForWeb(toolResult(), serializeWorkspacePins(pins));
		assert.deepStrictEqual(names(r), ['Beta', 'Alpha', 'Gamma', 'Delta', 'Epsilon', 'Gone']);
		assert.deepStrictEqual(pinnedNames(r), ['Beta']);
	});

	test('pins match case-insensitively like the panel; a missing workspace is never marked pinned', () => {
		const raw = JSON.stringify([{ id: '/tmp/ui112/gone', pinnedAt: 1 }, { id: '/tmp/ui112/epsilon', pinnedAt: 2 }]);
		const r = workspacesResultForWeb(toolResult(), raw);
		assert.deepStrictEqual(names(r), ['Epsilon', 'Alpha', 'Beta', 'Gamma', 'Delta', 'Gone']);
		assert.deepStrictEqual(pinnedNames(r), ['Epsilon']);
	});

	test('anything that is not a workspace list is returned as it is', () => {
		const raw = JSON.stringify([{ id: '/x', pinnedAt: 1 }]);
		for (const v of [undefined, null, 'text', [1, 2], { count: 0 }]) {
			assert.strictEqual(workspacesResultForWeb(v, raw), v);
		}
	});
});
