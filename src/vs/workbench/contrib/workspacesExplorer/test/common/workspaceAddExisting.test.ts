/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { decideExistingWorkspaceAdd, describeExistingWorkspaceAdd, IListedWorkspaceRef, parseWorkspaceFolderFacts, readWorkspaceCode } from '../../common/workspaceAddExisting.js';

suite('workspaceAddExisting (UI-85)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const WS_TICKET = '# Demo Space\n\n## Overview\n\n- **Workspace ID**: DEMO-0000\n- **Ticket ID**: DEMO-0000\n- **Ticket Type**: workspace\n\n### Profile Data\n- **Ticket Code**: DEMOW\n- **Status**: Todo\n';

	suite('parseWorkspaceFolderFacts', () => {
		test('a workspace ticket.md: type, Ticket Code wins over the Workspace ID prefix, heading as title', () => {
			assert.deepStrictEqual(parseWorkspaceFolderFacts(WS_TICKET), { isWorkspace: true, code: 'DEMOW', title: 'Demo Space' });
		});

		test('without Ticket Code the code is the Workspace ID prefix; the Ticket ID is not used (UI-86)', () => {
			assert.strictEqual(parseWorkspaceFolderFacts('- **Workspace ID**: abc-0000\n- **Ticket Type**: workspace\n').code, 'ABC');
			assert.deepStrictEqual(parseWorkspaceFolderFacts('- **Ticket ID**: XY1-0000\n- **Ticket Type**: `Workspace`\n'), { isWorkspace: true, code: undefined, title: undefined });
		});

		test('a README with the legacy Entity Type and a Title line', () => {
			const facts = parseWorkspaceFolderFacts('# x\n- **Entity Type**: workspace\n- **Title**: Real Title\n- **Ticket Code**: None\n');
			assert.deepStrictEqual(facts, { isWorkspace: true, code: undefined, title: 'Real Title' });
		});

		test('other ticket types, missing type or no text are not workspaces', () => {
			assert.strictEqual(parseWorkspaceFolderFacts('- **Ticket Type**: job\n- **Ticket Code**: ABC\n').isWorkspace, false);
			assert.strictEqual(parseWorkspaceFolderFacts('# Just a readme\n').isWorkspace, false);
			assert.strictEqual(parseWorkspaceFolderFacts('- **Ticket Type**: None\n').isWorkspace, false);
			assert.strictEqual(parseWorkspaceFolderFacts(undefined).isWorkspace, false);
		});
	});

	suite('readWorkspaceCode (UI-86)', () => {
		test('Ticket Code wins; it is not derived from the folder name', () => {
			assert.strictEqual(readWorkspaceCode(WS_TICKET), 'DEMOW');
			assert.strictEqual(readWorkspaceCode('# U85 Listed\n- **Workspace ID**: U85L-0000\n- **Ticket Type**: workspace\n### Profile Data\n- **Ticket Code**: U85L\n'), 'U85L');
		});

		test('Ticket Code missing or None: the Workspace ID prefix (like Find-Jobs / neoWorkspace)', () => {
			assert.strictEqual(readWorkspaceCode('- **Workspace ID**: FINDJ-0000\n- **Ticket ID**: FINDJ-0000\n- **Ticket Type**: workspace\n'), 'FINDJ');
			assert.strictEqual(readWorkspaceCode('- **Workspace ID**: NEOWO-0000\n- **Ticket ID**: neoWorkspace\n- **Ticket Code**: None\n'), 'NEOWO');
			assert.strictEqual(readWorkspaceCode('- **Workspace ID**: `abc-0000`\n'), 'ABC');
		});

		test('a ticket file gives its workspace code (same lines)', () => {
			assert.strictEqual(readWorkspaceCode('- **Workspace ID**: ANYAG-0000\n- **Ticket ID**: ANYAG-0001\n- **Ticket Type**: task\n- **Ticket Code**: ANYAG\n'), 'ANYAG');
		});

		test('no code lines, only None, or no text: undefined (the caller falls back)', () => {
			assert.strictEqual(readWorkspaceCode('# Title\n- **Ticket ID**: ABC-0000\n'), undefined);
			assert.strictEqual(readWorkspaceCode('- **Ticket Code**: None\n- **Workspace ID**: None\n'), undefined);
			assert.strictEqual(readWorkspaceCode(''), undefined);
			assert.strictEqual(readWorkspaceCode(undefined), undefined);
		});
	});

	suite('decideExistingWorkspaceAdd', () => {
		const ws = { isWorkspace: true, code: 'NEW' };
		const listed: IListedWorkspaceRef[] = [
			{ path: '/u/a/Alpha', name: 'Alpha', code: 'ALPHA' },
			{ path: '/u/b/Beta', name: 'Beta', code: 'BETA' }
		];

		test('not a workspace', () => {
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/x', { isWorkspace: false }, listed, [], true), { kind: 'notWorkspace' });
		});

		test('a new workspace is added; one on the removed list is added back', () => {
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/c/Gamma', ws, listed, [], true), { kind: 'add', readded: false });
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/c/Gamma/', ws, listed, ['/u/c/gamma'], true), { kind: 'add', readded: true });
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/c/Gamma', ws, listed, ['/u/c/gamma'], false), { kind: 'add', readded: false });
		});

		test('the same folder is already listed (trailing slash and case per platform)', () => {
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/a/Alpha/', { isWorkspace: true, code: 'ALPHA' }, listed, [], false), { kind: 'alreadyListed', workspace: listed[0] });
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/U/A/alpha', { isWorkspace: true, code: 'ALPHA' }, listed, [], true), { kind: 'alreadyListed', workspace: listed[0] });
			assert.strictEqual(decideExistingWorkspaceAdd('/U/A/alpha', { isWorkspace: true, code: 'OTHER' }, listed, [], false).kind, 'add');
		});

		test('inside or around a listed workspace is refused', () => {
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/a/Alpha/Sub', ws, listed, [], true), { kind: 'insideListed', workspace: listed[0] });
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/b', ws, listed, [], true), { kind: 'containsListed', workspace: listed[1] });
			assert.strictEqual(decideExistingWorkspaceAdd('/u/a/AlphaTwo', ws, listed, [], true).kind, 'add', 'a sibling with a common name prefix is not inside');
		});

		test('the code of a listed workspace is refused (case-insensitive); no code never clashes', () => {
			assert.deepStrictEqual(decideExistingWorkspaceAdd('/u/c/Copy', { isWorkspace: true, code: 'BETA' }, listed, [], true), { kind: 'codeClash', workspace: listed[1], code: 'BETA' });
			assert.strictEqual(decideExistingWorkspaceAdd('/u/c/Copy', { isWorkspace: true, code: 'BETA' }, [{ path: '/u/b/Beta', name: 'Beta', code: 'beta' }], [], true).kind, 'codeClash');
			assert.strictEqual(decideExistingWorkspaceAdd('/u/c/Copy', { isWorkspace: true }, listed, [], true).kind, 'add');
		});
	});

	suite('describeExistingWorkspaceAdd', () => {
		const alpha: IListedWorkspaceRef = { path: '/u/Alpha', name: 'Alpha', code: 'ALPHA' };

		test('added / added back say the files were not changed', () => {
			assert.deepStrictEqual(describeExistingWorkspaceAdd({ kind: 'add', readded: false }, 'Gamma'), { severity: 'info', message: `Workspace 'Gamma' was added to the list. Its files were not changed.` });
			assert.match(describeExistingWorkspaceAdd({ kind: 'add', readded: true }, 'Gamma').message, /added back to the list/);
		});

		test('not a workspace, with and without a nearby workspace', () => {
			const plain = describeExistingWorkspaceAdd({ kind: 'notWorkspace' }, 'docs');
			assert.strictEqual(plain.severity, 'warning');
			assert.match(plain.message, /'docs' is not a workspace folder/);
			assert.match(plain.message, /Pick the workspace's own folder/);
			assert.match(describeExistingWorkspaceAdd({ kind: 'notWorkspace' }, 'wrap', { name: 'Gamma', relation: 'child' }).message, /Did you mean a folder inside it 'Gamma'\?/);
			assert.match(describeExistingWorkspaceAdd({ kind: 'notWorkspace' }, '.agents', { name: 'Gamma', relation: 'parent' }).message, /Did you mean its parent folder 'Gamma'\?/);
		});

		test('already listed is information; clash, inside and around are warnings that say nothing was added', () => {
			assert.deepStrictEqual(describeExistingWorkspaceAdd({ kind: 'alreadyListed', workspace: alpha }, 'Alpha'), { severity: 'info', message: `Workspace 'Alpha' is already in the list. It is shown in the tree.` });
			const clash = describeExistingWorkspaceAdd({ kind: 'codeClash', workspace: alpha, code: 'ALPHA' }, 'Copy');
			assert.strictEqual(clash.severity, 'warning');
			assert.match(clash.message, /was not added: its code ALPHA is already used by the workspace 'Alpha'/);
			assert.match(describeExistingWorkspaceAdd({ kind: 'insideListed', workspace: alpha }, 'Sub').message, /inside the workspace 'Alpha'.*Nothing was added/);
			assert.match(describeExistingWorkspaceAdd({ kind: 'containsListed', workspace: alpha }, 'Parent').message, /contains the workspace 'Alpha'.*Nothing was added/);
		});
	});
});
