/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { CanvasLockNoticeThrottle, WorkflowLockedError, applyCanvasLock, canonicalCanvas, decideCanvasWrite, decideExternalCanvasChange, describeCanvasChange, isWorkflowLockedError, readCanvasLock, readCanvasLockFromText } from '../../common/workflowCanvasLock.js';
import { normalizeSubWorkflowDefinition, serializeSubWorkflowDefinition } from '../../common/subWorkflowTicket.js';

interface ITestNode {
	id: string;
	label: string;
	x?: number;
	pipeline?: { id: string; component: Record<string, unknown> }[];
	[key: string]: unknown;
}
interface ITestCanvas {
	nodes: ITestNode[];
	links: Record<string, unknown>[];
	[key: string]: unknown;
}
const node = (id: string, label: string, extra: Partial<ITestNode> = {}): ITestNode => ({ id, label, type: 'round-rect', x: 0, y: 0, width: 100, height: 50, ...extra });
const canvas = (extra: Record<string, unknown> = {}): ITestCanvas => ({
	nodes: [node('a', 'Start'), node('b', 'Fetch', { pipeline: [{ id: 's1', component: { id: 'c1', type: 'python', pythonCode: 'x = 1' } }] })],
	links: [{ id: 'l1', from: 'a', to: 'b' }],
	routingMode: 'orthogonal',
	...extra
});
const locked = (extra: Record<string, unknown> = {}) => canvas({ locked: true, lockedAt: '2026-11-30T10:00:00.000Z', lockedBy: 'me@example.com', ...extra });

suite('workflowCanvasLock (CI-100)', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the lock is read from the file: only locked: true counts', () => {
		assert.deepStrictEqual(readCanvasLock(locked()), { locked: true, lockedAt: '2026-11-30T10:00:00.000Z', lockedBy: 'me@example.com' });
		assert.strictEqual(readCanvasLock(canvas()).locked, false);
		assert.strictEqual(readCanvasLock({ locked: 'true' }).locked, false);
		assert.strictEqual(readCanvasLock(undefined).locked, false);
		assert.strictEqual(readCanvasLockFromText(JSON.stringify(locked())).locked, true);
		assert.strictEqual(readCanvasLockFromText('{ not json').locked, false);
	});

	test('applyCanvasLock sets and clears only the lock keys', () => {
		const c = canvas();
		applyCanvasLock(c, { locked: true, lockedBy: 'me' });
		assert.strictEqual(readCanvasLock(c).locked, true);
		assert.strictEqual(readCanvasLock(c).lockedBy, 'me');
		assert.ok(typeof readCanvasLock(c).lockedAt === 'string');
		applyCanvasLock(c, { locked: false });
		assert.deepStrictEqual(c, canvas());
	});

	test('canonical form ignores key order, run telemetry and Voice Note audio, keeps the definition and the lock', () => {
		const a = canvas();
		const reordered = { routingMode: 'orthogonal', links: [{ to: 'b', from: 'a', id: 'l1' }], nodes: a.nodes.map(n => ({ ...n })) };
		assert.strictEqual(canonicalCanvas(a), canonicalCanvas(reordered));
		const ran = canvas();
		Object.assign(ran.nodes[1].pipeline![0].component, { lastExecutionStatus: 'success', lastExecutionOutput: '1', pythonOutput: 'ok' });
		assert.strictEqual(canonicalCanvas(ran), canonicalCanvas(a));
		const edited = canvas();
		edited.nodes[1].pipeline![0].component.pythonCode = 'x = 2';
		assert.notStrictEqual(canonicalCanvas(edited), canonicalCanvas(a));
		assert.notStrictEqual(canonicalCanvas(locked()), canonicalCanvas(a));
		assert.strictEqual(canonicalCanvas(locked(), { withLock: false }), canonicalCanvas(a, { withLock: false }));
		const voice = (audio: Record<string, unknown>) => ({ nodes: [node('v', 'V', { pipeline: [{ id: 's', component: { id: 'c', type: 'voice_note', voiceClips: [{ id: 'k', transcript: 't', ...audio }] } }] })], links: [] });
		assert.strictEqual(canonicalCanvas(voice({ audioDataUrl: 'data:audio/wav;base64,AAAA' })), canonicalCanvas(voice({ audioFile: '.agents/voice_notes/v/k.wav', audioBytes: 3 })));
		// a Sub-Workflow canvas saves nodes and links only
		assert.strictEqual(canonicalCanvas(a, { withSettings: false }), canonicalCanvas({ nodes: a.nodes, links: a.links }, { withSettings: false }));
		assert.notStrictEqual(canonicalCanvas(a), canonicalCanvas({ ...a, pythonPath: '/usr/bin/python3' }));
	});

	test('decideCanvasWrite: unlocked files take any write', () => {
		assert.deepStrictEqual(decideCanvasWrite(canvas(), { nodes: [], links: [] }), { allowed: true, kind: 'unlocked' });
		assert.deepStrictEqual(decideCanvasWrite(undefined, canvas()), { allowed: true, kind: 'unlocked' });
	});

	test('decideCanvasWrite: a locked file refuses definition changes from every writer', () => {
		const edited = locked();
		edited.nodes.push(node('c', 'New'));
		assert.deepStrictEqual(decideCanvasWrite(locked(), edited), { allowed: false, kind: 'locked' });
		assert.deepStrictEqual(decideCanvasWrite(locked(), edited, { allowRunStateOnly: true }), { allowed: false, kind: 'locked' });
		assert.deepStrictEqual(decideCanvasWrite(locked(), edited, { allowLockChange: true }), { allowed: false, kind: 'locked' });
		// delete (no content) is refused
		assert.deepStrictEqual(decideCanvasWrite(locked(), undefined), { allowed: false, kind: 'locked' });
		// a writer that drops the lock keys (stale copy) is refused too
		assert.deepStrictEqual(decideCanvasWrite(locked(), canvas()), { allowed: false, kind: 'locked' });
		// settings are part of the definition
		assert.deepStrictEqual(decideCanvasWrite(locked(), locked({ pythonPath: '/x' }), { allowRunStateOnly: true }), { allowed: false, kind: 'locked' });
	});

	test('decideCanvasWrite: the run engine may write run telemetry only; the Lock button may change the lock only', () => {
		const ran = locked();
		Object.assign(ran.nodes[1].pipeline![0].component, { lastExecutionStatus: 'success', lastExecutedAt: 1 });
		assert.deepStrictEqual(decideCanvasWrite(locked(), ran, { allowRunStateOnly: true }), { allowed: true, kind: 'runStateOnly' });
		assert.deepStrictEqual(decideCanvasWrite(locked(), ran), { allowed: false, kind: 'locked' });
		assert.deepStrictEqual(decideCanvasWrite(locked(), locked()), { allowed: true, kind: 'unchanged' });
		assert.deepStrictEqual(decideCanvasWrite(locked(), canvas(), { allowLockChange: true }), { allowed: true, kind: 'lockChange' });
	});

	test('describeCanvasChange names added, removed and changed nodes and links', () => {
		const next = canvas();
		next.nodes = [next.nodes[0], node('c', 'Summarize')];
		next.nodes[0].x = 50;
		next.links = [];
		const text = describeCanvasChange(canvas(), next);
		assert.ok(text.includes('nodes added: "Summarize"'), text);
		assert.ok(text.includes('nodes removed: "Fetch"'), text);
		assert.ok(text.includes('nodes changed: "Start"'), text);
		assert.ok(text.includes('links removed: l1'), text);
		assert.strictEqual(describeCanvasChange(locked(), canvas()), 'unlock it');
		assert.strictEqual(describeCanvasChange(canvas(), canvas()), 'rewrite the canvas (no node or link change)');
	});

	test('WorkflowLockedError has the message the caller / the AI sees', () => {
		const err = new WorkflowLockedError('FINDJ-0042', 'AI tool anyagent_delete_ticket');
		assert.strictEqual(err.message, 'Workflow FINDJ-0042 is locked; unlock it first.');
		assert.ok(isWorkflowLockedError(err));
		const plain = new Error('x');
		plain.name = 'WorkflowLockedError';
		assert.ok(isWorkflowLockedError(plain));
		assert.ok(!isWorkflowLockedError(new Error('x')));
	});

	test('notices are throttled per key and window', () => {
		const t = new CanvasLockNoticeThrottle(10_000);
		assert.strictEqual(t.shouldNotify('ai|wf', 1000), true);
		assert.strictEqual(t.shouldNotify('ai|wf', 5000), false);
		assert.strictEqual(t.shouldNotify('script|wf', 5000), true);
		assert.strictEqual(t.shouldNotify('ai|wf', 11_001), true);
	});

	test('reload decision: own content is ignored, no edits or a locked canvas reload, local edits ask', () => {
		const known = ['A', 'B'];
		assert.strictEqual(decideExternalCanvasChange({ diskCanonical: 'B', knownCanonicals: known, hasLocalEdits: true, canvasLocked: false }), 'ignore');
		assert.strictEqual(decideExternalCanvasChange({ diskCanonical: 'C', knownCanonicals: known, hasLocalEdits: false, canvasLocked: false }), 'reload');
		assert.strictEqual(decideExternalCanvasChange({ diskCanonical: 'C', knownCanonicals: known, hasLocalEdits: true, canvasLocked: false }), 'ask');
		assert.strictEqual(decideExternalCanvasChange({ diskCanonical: 'C', knownCanonicals: known, hasLocalEdits: true, canvasLocked: true }), 'reload');
	});

	test('a Sub-Workflow definition keeps its lock through parse and serialize', () => {
		const def = normalizeSubWorkflowDefinition({ id: 'WS-0002', name: 'Sub', nodes: [], links: [], locked: true, lockedAt: '2026-11-30T10:00:00.000Z', lockedBy: 'me' });
		assert.strictEqual(def?.locked, true);
		assert.strictEqual(def?.lockedBy, 'me');
		const text = serializeSubWorkflowDefinition(def!);
		assert.strictEqual(readCanvasLockFromText(text).locked, true);
		const unlocked = normalizeSubWorkflowDefinition({ id: 'WS-0002', name: 'Sub', nodes: [], links: [] });
		assert.strictEqual(unlocked?.locked, undefined);
		assert.ok(!serializeSubWorkflowDefinition(unlocked!).includes('locked'));
	});
});
