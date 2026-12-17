/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { Emitter } from '../../../../../base/common/event.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { allowsAnyAgentAutotestHooks, AnyAgentIdentityState, AnyAgentIdentityStateMachine, assertAnyAgentWriteAllowed, decideEditorAccess, IResolvedIdentity, isAnyAgentDataPath, isAnyAgentSourceBuild, isAnyAgentWriteAllowed, isUnknownOwner, normalizeAccountIdentifier, NOT_SIGNED_IN_WRITE_MESSAGE, NotSignedInError, readOwnerAccount, setAnyAgentWriteGateSource, whenAnyAgentWriteAllowed } from '../../common/anyagentIdentity.js';

const ALICE: IResolvedIdentity = { email: 'alice@x.com', accountLabel: 'Alice (alice@x.com)', providerId: 'google' };
const BOB: IResolvedIdentity = { email: 'bob@x.com', accountLabel: 'Bob (bob@x.com)', providerId: 'google' };

suite('AnyAgent identity — UI-40 state machine', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('starts resolving; an inconclusive pass without account keeps resolving', () => {
		const m = new AnyAgentIdentityStateMachine();
		assert.strictEqual(m.state, 'resolving');
		assert.strictEqual(m.applyPass({ identity: undefined, conclusive: false }), false);
		assert.strictEqual(m.state, 'resolving');
		assert.strictEqual(m.identity, undefined);
	});

	test('an account found signs in; the same account again is no change', () => {
		const m = new AnyAgentIdentityStateMachine();
		assert.strictEqual(m.applyPass({ identity: ALICE, conclusive: true }), true);
		assert.strictEqual(m.state, 'signedIn');
		assert.deepStrictEqual(m.identity, ALICE);
		assert.strictEqual(m.applyPass({ identity: { ...ALICE }, conclusive: true }), false);
	});

	test('a conclusive pass without account signs out; an inconclusive one never does', () => {
		const m = new AnyAgentIdentityStateMachine();
		m.applyPass({ identity: ALICE, conclusive: true });
		assert.strictEqual(m.applyPass({ identity: undefined, conclusive: false }), false, 'a slow provider does not sign the user out');
		assert.strictEqual(m.state, 'signedIn');
		assert.strictEqual(m.applyPass({ identity: undefined, conclusive: true }), true);
		assert.strictEqual(m.state, 'signedOut');
		assert.strictEqual(m.identity, undefined);
		assert.strictEqual(m.applyPass({ identity: undefined, conclusive: true }), false);
	});

	test('switching accounts is a change', () => {
		const m = new AnyAgentIdentityStateMachine();
		m.applyPass({ identity: ALICE, conclusive: true });
		assert.strictEqual(m.applyPass({ identity: BOB, conclusive: true }), true);
		assert.deepStrictEqual(m.identity, BOB);
	});

	test('settle turns only a resolving state into signed out; a later pass can still sign in', () => {
		const m = new AnyAgentIdentityStateMachine();
		assert.strictEqual(m.settle(), true);
		assert.strictEqual(m.state, 'signedOut');
		assert.strictEqual(m.settle(), false);
		assert.strictEqual(m.applyPass({ identity: ALICE, conclusive: true }), true);
		assert.strictEqual(m.state, 'signedIn');
		assert.strictEqual(m.settle(), false);
		assert.strictEqual(m.state, 'signedIn');
	});

	test('a pinned (test) identity ignores later passes', () => {
		const m = new AnyAgentIdentityStateMachine();
		m.pin({ email: 'autotest', accountLabel: 'autotest', providerId: 'autotest', isTestIdentity: true });
		assert.strictEqual(m.state, 'signedIn');
		assert.strictEqual(m.applyPass({ identity: undefined, conclusive: true }), false);
		assert.strictEqual(m.applyPass({ identity: BOB, conclusive: true }), false);
		assert.strictEqual(m.identity?.email, 'autotest');
	});
});

suite('AnyAgent identity — UI-40 editor access decision', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('resolving waits, signed out is denied', () => {
		assert.strictEqual(decideEditorAccess('resolving', undefined, undefined), 'resolving');
		assert.strictEqual(decideEditorAccess('resolving', ALICE, 'alice@x.com'), 'resolving');
		assert.strictEqual(decideEditorAccess('signedOut', undefined, undefined), 'denied');
		assert.strictEqual(decideEditorAccess('signedIn', undefined, undefined), 'denied', 'signed in without identity is not trusted');
	});

	test('signed in: the owner and unknown owners are allowed, another owner is denied', () => {
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, 'alice@x.com'), 'allowed');
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, 'google:Alice (ALICE@x.com)'), 'allowed');
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, undefined), 'allowed');
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, 'unauthenticated'), 'allowed');
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, 'None'), 'allowed');
		assert.strictEqual(decideEditorAccess('signedIn', ALICE, 'bob@x.com'), 'denied');
		assert.strictEqual(decideEditorAccess('signedIn', { ...BOB, isTestIdentity: true }, 'alice@x.com'), 'allowed');
	});

	test('account identifiers and owners are normalized like the per-user services', () => {
		assert.strictEqual(normalizeAccountIdentifier('Aimery Wei (Aimery@Example.com)'), 'aimery@example.com');
		assert.strictEqual(normalizeAccountIdentifier('google:Aimery Wei (aimery@example.com)'), 'aimery@example.com');
		assert.strictEqual(normalizeAccountIdentifier('google:aimery@example.com'), 'aimery@example.com');
		assert.strictEqual(normalizeAccountIdentifier(' Bob@X.com '), 'bob@x.com');
		assert.strictEqual(normalizeAccountIdentifier(undefined), '');
		assert.strictEqual(isUnknownOwner(''), true);
		assert.strictEqual(isUnknownOwner('Preview Mode'), true);
		assert.strictEqual(isUnknownOwner('bob@x.com'), false);
	});

	test('reads the Owner Account of a ticket.md', () => {
		const md = '# WS\n\n## Overview\n\n- **Ticket Type**: workspace\n\n### Profile Data\n- **Created By**: User\n- **Owner Account**: alice@x.com\n- **Created At**: now\n';
		assert.strictEqual(readOwnerAccount(md), 'alice@x.com');
		assert.strictEqual(readOwnerAccount('- **Owner Account**:   \n'), undefined);
		assert.strictEqual(readOwnerAccount('# no owner'), undefined);
	});
});

suite('AnyAgent identity — UI-40 protected paths and write gate', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('.agents folders and the global data folders are AnyAgent data', () => {
		const roots = ['/Users/a/.anyagent', '/Data/Templates'];
		assert.strictEqual(isAnyAgentDataPath('/ws/T-1/.agents/ticket.md', roots), true);
		assert.strictEqual(isAnyAgentDataPath('/ws/T-1/.agents', roots), true);
		assert.strictEqual(isAnyAgentDataPath('C:\\ws\\T-1\\.agents\\ticket.md', roots), true);
		assert.strictEqual(isAnyAgentDataPath('/Users/a/.anyagent/entity_type/task.yaml', roots), true);
		assert.strictEqual(isAnyAgentDataPath('/Users/a/.anyagent', roots), true);
		assert.strictEqual(isAnyAgentDataPath('/data/templates/x.yaml', roots), true, 'case-insensitive: blocks more, never less');
		assert.strictEqual(isAnyAgentDataPath('/ws/T-1/notes.md', roots), false);
		assert.strictEqual(isAnyAgentDataPath('/Users/a/.anyagentX/file', roots), false);
		assert.strictEqual(isAnyAgentDataPath('/ws/.agentsX/file', roots), false);
		assert.strictEqual(isAnyAgentDataPath('/anything', ['/']), false, 'a root folder setting never protects the whole disk');
	});

	test('without a source writes are allowed; with one they follow the identity state', async () => {
		assert.strictEqual(isAnyAgentWriteAllowed(), true);
		const changes = new Emitter<void>();
		let state: AnyAgentIdentityState = 'resolving';
		const source = {
			get identityState() { return state; },
			whenSignedIn: () => new Promise<void>(resolve => { const l = changes.event(() => { if (state === 'signedIn') { l.dispose(); resolve(); } }); })
		};
		const registration = setAnyAgentWriteGateSource(source);
		try {
			assert.strictEqual(isAnyAgentWriteAllowed(), false);
			assert.throws(() => assertAnyAgentWriteAllowed(), (err: Error) => err instanceof NotSignedInError && err.message === NOT_SIGNED_IN_WRITE_MESSAGE);
			let released = false;
			const waiting = whenAnyAgentWriteAllowed().then(() => { released = true; });
			state = 'signedOut';
			changes.fire();
			await Promise.resolve();
			assert.strictEqual(released, false, 'signed out still waits');
			state = 'signedIn';
			changes.fire();
			await waiting;
			assert.strictEqual(released, true);
			assert.doesNotThrow(() => assertAnyAgentWriteAllowed());
		} finally {
			registration.dispose();
			changes.dispose();
		}
		assert.strictEqual(isAnyAgentWriteAllowed(), true);
	});
});

suite('AnyAgent identity — CI-183 test hooks only in a source build', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('a source build (not built, no packaging stamp, no commit) honours the test hooks', () => {
		assert.strictEqual(isAnyAgentSourceBuild({ isBuilt: false }, {}), true);
		assert.strictEqual(allowsAnyAgentAutotestHooks({ isBuilt: false }, {}), true);
	});

	test('an installed app never honours them, even with --enable-smoke-test-driver', () => {
		const smokeFlag = { isBuilt: true, enableSmokeTestDriver: true };
		assert.strictEqual(allowsAnyAgentAutotestHooks(smokeFlag, { anyagentPackaged: true, commit: 'c4df9abad84' }), false);
		assert.strictEqual(allowsAnyAgentAutotestHooks({ isBuilt: true }, {}), false);
	});

	test('VSCODE_DEV in the env of an installed app does not turn the hooks on (product stamp or commit wins)', () => {
		// VSCODE_DEV=1 makes isBuilt false; the packaging stamp / commit in product.json still says "installed app"
		assert.strictEqual(allowsAnyAgentAutotestHooks({ isBuilt: false }, { anyagentPackaged: true }), false);
		assert.strictEqual(allowsAnyAgentAutotestHooks({ isBuilt: false }, { commit: 'c4df9abad84' }), false);
		assert.strictEqual(isAnyAgentSourceBuild({ isBuilt: false }, { anyagentPackaged: true, commit: 'c4df9abad84' }), false);
	});
});
