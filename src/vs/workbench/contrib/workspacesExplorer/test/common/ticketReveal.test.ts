/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { URI } from '../../../../../base/common/uri.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { computeTicketRevealPath, describeRevealHiddenByFilter, describeTicketRevealProblem, findMovedTicket, planTicketReveal, ticketFolderOf, workspaceFolderOf } from '../../common/ticketReveal.js';

suite('ticketReveal', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const ws = URI.file('/Users/me/Documents/Dev/Any-Agent-Development');
	const other = URI.file('/Users/me/Documents/Other');

	test('ticket folder: folders stay, ticket files and .agents paths map to their folder', () => {
		const folder = URI.file('/w/ANYAG-0001/ANYAG-0003');
		assert.strictEqual(ticketFolderOf(folder).toString(), folder.toString());
		assert.strictEqual(ticketFolderOf(URI.file('/w/ANYAG-0001/ANYAG-0003/ticket.md')).toString(), folder.toString());
		assert.strictEqual(ticketFolderOf(URI.file('/w/ANYAG-0001/ANYAG-0003/README.md')).toString(), folder.toString());
		assert.strictEqual(ticketFolderOf(URI.file('/w/ANYAG-0001/ANYAG-0003/.agents/ticket.md')).toString(), folder.toString());
		assert.strictEqual(ticketFolderOf(URI.file('/w/ANYAG-0001/ANYAG-0003/.agents')).toString(), folder.toString());
		assert.strictEqual(ticketFolderOf(URI.file('/w/ANYAG-0001/ANYAG-0003/notes.txt')).toString(), URI.file('/w/ANYAG-0001/ANYAG-0003/notes.txt').toString());
	});

	test('workspace folder: a .code-workspace file stands for its folder', () => {
		assert.strictEqual(workspaceFolderOf(URI.file('/w/Dev/Dev.code-workspace')).toString(), URI.file('/w/Dev').toString());
		assert.strictEqual(workspaceFolderOf(ws).toString(), ws.toString());
	});

	test('ancestor path between the workspace and the ticket, top-down', () => {
		const ticket = URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0003', 'ANYAG-0132');
		const path = computeTicketRevealPath(ticket, [other, ws]);
		assert.ok(path);
		assert.strictEqual(path.workspaceIndex, 1);
		assert.strictEqual(path.ticket.toString(), ticket.toString());
		assert.deepStrictEqual(path.ancestors.map(a => a.toString()), [
			URI.joinPath(ws, 'ANYAG-0001').toString(),
			URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0003').toString()
		]);
	});

	test('a top-level ticket has no ancestors; a ticket file maps to its folder', () => {
		const path = computeTicketRevealPath(URI.joinPath(ws, 'ANYAG-0001', '.agents', 'ticket.md'), [ws]);
		assert.ok(path);
		assert.strictEqual(path.ticket.toString(), URI.joinPath(ws, 'ANYAG-0001').toString());
		assert.deepStrictEqual(path.ancestors, []);
	});

	test('paths compare without case, like the tree keys', () => {
		const path = computeTicketRevealPath(URI.file('/users/ME/documents/dev/any-agent-development/ANYAG-0001/ANYAG-0003'), [ws]);
		assert.ok(path);
		assert.strictEqual(path.ancestors.length, 1);
	});

	test('the innermost containing workspace wins', () => {
		const inner = URI.joinPath(ws, 'ANYAG-0001');
		const path = computeTicketRevealPath(URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0003'), [ws, inner]);
		assert.ok(path);
		assert.strictEqual(path.workspaceIndex, 1);
		assert.deepStrictEqual(path.ancestors, []);
	});

	test('a .code-workspace workspace entry contains the tickets of its folder', () => {
		const path = computeTicketRevealPath(URI.file('/w/Dev/ANYAG-0001/ANYAG-0002'), [URI.file('/w/Dev/Dev.code-workspace')]);
		assert.ok(path);
		assert.deepStrictEqual(path.ancestors.map(a => a.toString()), [URI.file('/w/Dev/ANYAG-0001').toString()]);
	});

	test('no workspace contains it, a workspace folder itself, a sibling with a common prefix, another scheme', () => {
		assert.strictEqual(computeTicketRevealPath(URI.file('/elsewhere/ANYAG-0001'), [ws]), undefined);
		assert.strictEqual(computeTicketRevealPath(ws, [ws]), undefined);
		assert.strictEqual(computeTicketRevealPath(URI.file('/Users/me/Documents/Dev/Any-Agent-Development-2/X'), [ws]), undefined);
		assert.strictEqual(computeTicketRevealPath(ws.with({ scheme: 'vscode-remote' }).with({ path: ws.path + '/ANYAG-0001' }), [ws]), undefined);
		assert.strictEqual(computeTicketRevealPath(URI.joinPath(ws, 'A'), []), undefined);
	});

	test('hidden-by-filter hint', () => {
		assert.strictEqual(describeRevealHiddenByFilter('ANYAG-0003'), 'ANYAG-0003 is hidden by the status filter');
	});

	// --- UI-93: Show in Workspace ---

	test('plan: an existing ticket 3 levels deep reveals with every ancestor, top-down', () => {
		const deep = URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0002', 'ANYAG-0003');
		const plan = planTicketReveal(deep, true, [other, ws]);
		assert.strictEqual(plan.kind, 'reveal');
		if (plan.kind === 'reveal') {
			assert.strictEqual(plan.path.workspaceIndex, 1);
			assert.deepStrictEqual(plan.path.ancestors.map(a => a.path), [URI.joinPath(ws, 'ANYAG-0001').path, URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0002').path]);
			assert.strictEqual(describeTicketRevealProblem(plan, 'ANYAG-0003'), undefined);
		}
	});

	test('plan: a deleted / moved folder is missing (checked before the workspace)', () => {
		const gone = URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0009');
		const plan = planTicketReveal(gone, false, [ws]);
		assert.strictEqual(plan.kind, 'missing');
		assert.strictEqual(describeTicketRevealProblem(plan, 'ANYAG-0009'), `Cannot show ANYAG-0009 in the Workspaces view: its folder no longer exists (${gone.fsPath}). It was deleted or moved.`);
		const now = URI.joinPath(ws, 'ANYAG-0004', 'ANYAG-0009');
		assert.strictEqual(describeTicketRevealProblem(plan, 'ANYAG-0009', now), `ANYAG-0009 was moved: its folder ${gone.fsPath} no longer exists. It is now at ${now.fsPath}.`);
		assert.strictEqual(planTicketReveal(URI.file('/elsewhere/X-1'), false, [ws]).kind, 'missing');
	});

	test('plan: a ticket outside every listed workspace is not listed; a ticket.md path maps to its folder', () => {
		const outside = URI.file('/elsewhere/X-0001');
		const plan = planTicketReveal(outside, true, [ws]);
		assert.strictEqual(plan.kind, 'notListed');
		assert.strictEqual(describeTicketRevealProblem(plan, 'X-0001'), `Cannot show X-0001 in the Workspaces view: its workspace is not in the Workspaces list (${outside.fsPath}). Add the workspace to the list to see it there.`);
		const viaFile = planTicketReveal(URI.joinPath(ws, 'ANYAG-0001', '.agents', 'ticket.md'), true, [ws]);
		assert.strictEqual(viaFile.kind === 'reveal' && viaFile.path.ticket.path, URI.joinPath(ws, 'ANYAG-0001').path);
	});

	test('moved ticket: the one same-ID ticket of the same workspace; never another workspace, never ambiguous', () => {
		const old = URI.joinPath(ws, 'ANYAG-0001', 'ANYAG-0009');
		const entry = (resource: URI, workspaceResource: URI, ticketId = 'ANYAG-0009') => ({ ticketId, resource, workspaceResource });
		const moved = entry(URI.joinPath(ws, 'ANYAG-0004', 'ANYAG-0009'), ws);
		const elsewhere = entry(URI.joinPath(other, 'ANYAG-0009'), other);
		assert.strictEqual(findMovedTicket([elsewhere, moved, entry(URI.joinPath(ws, 'ANYAG-0004'), ws, 'ANYAG-0004')], 'anyag-0009', old), moved);
		assert.strictEqual(findMovedTicket([elsewhere], 'ANYAG-0009', old), undefined);
		assert.strictEqual(findMovedTicket([moved, entry(URI.joinPath(ws, 'ANYAG-0005', 'ANYAG-0009'), ws)], 'ANYAG-0009', old), undefined);
		assert.strictEqual(findMovedTicket([entry(old, ws)], 'ANYAG-0009', old), undefined);
		assert.strictEqual(findMovedTicket([moved], '', old), undefined);
	});
});
