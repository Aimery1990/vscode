/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { applyWorkflowEdits, describeWorkflowForAi, emptyWorkflowCanvas } from '../../common/workflowAiCanvas.js';
import { canonicalCanvas } from '../../common/workflowCanvasLock.js';
import {
	chooseRunFolder, describeRunFolder, formatRunFolderLog, formatRunFolderName, isRunFolderName, isRunFoldersOn, nextRunFolderNumber, parseRunFolderName,
	RUN_FOLDERS_SETTING_LABEL, runFolderNameOf
} from '../../common/workflowRunFolder.js';

suite('CI-155 run folders', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	test('the folder name: zero-padded run number, then the local start time', () => {
		assert.strictEqual(formatRunFolderName(3, new Date(2026, 11, 14, 1, 57, 33)), 'run-003_2026-12-14_0157');
		assert.strictEqual(formatRunFolderName(1, new Date(2026, 0, 2, 23, 5)), 'run-001_2026-01-02_2305');
		assert.strictEqual(formatRunFolderName(1234, new Date(2026, 0, 2, 3, 4)), 'run-1234_2026-01-02_0304');
	});

	test('parsing and recognising run folder names', () => {
		assert.deepStrictEqual(parseRunFolderName('run-003_2026-12-14_0157'), { runNumber: 3, startedText: '2026-12-14 01:57' });
		assert.strictEqual(describeRunFolder('run-012_2026-12-14_0957'), 'Run 12, started 2026-12-14 09:57');
		assert.ok(isRunFolderName('run-1000_2026-12-14_0157'));
		for (const other of ['run-3_2026-12-14_0157', 'runs', 'run-003', 'job_search', 'CITT-0003', 'run-003_2026-12-14_01577', 'xrun-003_2026-12-14_0157']) {
			assert.ok(!isRunFolderName(other), other);
			assert.strictEqual(describeRunFolder(other), undefined, other);
		}
		assert.strictEqual(runFolderNameOf('file:///ws/WF-0001/run-002_2026-12-14_0158/'), 'run-002_2026-12-14_0158');
	});

	test('the next number counts up per workflow folder, from the highest run folder there', () => {
		assert.strictEqual(nextRunFolderNumber([]), 1);
		assert.strictEqual(nextRunFolderNumber(['.agents', 'attachments', 'CITT-0002']), 1);
		assert.strictEqual(nextRunFolderNumber(['run-001_2026-12-14_0157', 'run-002_2026-12-14_0158']), 3);
		// a deleted run folder in between does not reuse its number; the highest wins
		assert.strictEqual(nextRunFolderNumber(['run-005_2026-12-14_0157', 'run-002_2026-12-14_0158']), 6);
	});

	test('the setting: only true is on; a canvas without it (every workflow made before) is off', () => {
		assert.strictEqual(isRunFoldersOn({ nodes: [], links: [], runFolders: true }), true);
		for (const off of [{ nodes: [], links: [] }, { runFolders: false }, { runFolders: 'true' }, { runFolders: 1 }, undefined, null, [], 'x']) {
			assert.strictEqual(isRunFoldersOn(off), false, JSON.stringify(off));
		}
		assert.strictEqual(RUN_FOLDERS_SETTING_LABEL, 'Put each run\'s results in its own folder');
	});

	test('folder rules: off, a fresh run, "Run from here" reuses the continued run\'s folder', () => {
		assert.deepStrictEqual(chooseRunFolder(false, false, undefined), { kind: 'off' });
		assert.deepStrictEqual(chooseRunFolder(false, true, 'file:///wf/run-001_2026-12-14_0157'), { kind: 'off' });
		assert.deepStrictEqual(chooseRunFolder(true, false, 'file:///wf/run-001_2026-12-14_0157'), { kind: 'new' });
		assert.deepStrictEqual(chooseRunFolder(true, true, 'file:///wf/run-001_2026-12-14_0157'), { kind: 'reuse', folderUri: 'file:///wf/run-001_2026-12-14_0157' });
		// the continued run had no folder (it ran while the setting was off): a new one
		assert.deepStrictEqual(chooseRunFolder(true, true, undefined), { kind: 'new' });
	});

	test('run-log.txt: the run facts, then one line per log entry', () => {
		const text = formatRunFolderLog({
			runNumber: 2, workflowName: 'Demo', status: 'failed', startedAt: new Date(2026, 11, 14, 1, 57, 1).getTime(), completedAt: new Date(2026, 11, 14, 1, 57, 9).getTime(), error: 'boom',
			logs: [{ timestamp: new Date(2026, 11, 14, 1, 57, 2).getTime(), level: 'info', message: 'started' }, { timestamp: new Date(2026, 11, 14, 1, 57, 8).getTime(), level: 'error', message: 'boom', nodeLabel: 'Make' }]
		}, 'run-002_2026-12-14_0157');
		assert.strictEqual(text, [
			'Workflow: Demo', 'Run folder: run-002_2026-12-14_0157', 'Status: failed', 'Started: 2026-12-14 01:57:01', 'Ended: 2026-12-14 01:57:09', 'Error: boom', '',
			'2026-12-14 01:57:02 [INFO] started', '2026-12-14 01:57:08 [ERROR] Make: boom', ''
		].join('\n'));
	});

	test('the AI tools: a new canvas is on; get shows settings.run_folders; set_workflow_settings changes only the setting', () => {
		assert.strictEqual(isRunFoldersOn(emptyWorkflowCanvas()), true);
		const old = { nodes: [{ id: 'start', type: 'circle', x: 0, y: 0, width: 64, height: 64, label: 'Start' }], links: [] };
		assert.deepStrictEqual(describeWorkflowForAi(old, 'workflow').settings, { run_folders: false });
		assert.deepStrictEqual(describeWorkflowForAi({ ...old, runFolders: true }, 'workflow').settings, { run_folders: true });
		assert.strictEqual(describeWorkflowForAi(old, 'sub_workflow').settings, undefined);
		const on = applyWorkflowEdits(old, [{ op: 'set_workflow_settings', run_folders: true }]);
		assert.ok(on.ok, on.error);
		assert.strictEqual(on.data?.runFolders, true);
		assert.deepStrictEqual(on.done, ['set "Put each run\'s results in its own folder" on']);
		assert.deepStrictEqual(on.data?.nodes, old.nodes);
		const offAgain = applyWorkflowEdits(on.data, [{ op: 'set_workflow_settings', run_folders: false }]);
		assert.strictEqual(offAgain.data?.runFolders, false);
		assert.strictEqual(isRunFoldersOn(offAgain.data), false);
		const bad = applyWorkflowEdits(old, [{ op: 'set_workflow_settings', run_folders: 'yes' }]);
		assert.ok(!bad.ok && /"run_folders" must be true or false\. Nothing was changed\./.test(bad.error ?? ''), bad.error);
		const missing = applyWorkflowEdits(old, [{ op: 'set_workflow_settings' }]);
		assert.ok(!missing.ok && /needs "run_folders"/.test(missing.error ?? ''), missing.error);
		// other edits keep the setting as stored (and a canvas without it stays without it)
		const edited = applyWorkflowEdits(old, [{ op: 'add_node', id: 'a', title: 'A' }]);
		assert.ok(edited.ok && !Object.keys(edited.data ?? {}).includes('runFolders'));
		const editedOn = applyWorkflowEdits({ ...old, runFolders: true }, [{ op: 'add_node', id: 'a', title: 'A' }]);
		assert.strictEqual(editedOn.data?.runFolders, true);
	});

	test('the setting is part of the canvas definition (a locked canvas refuses a change of it)', () => {
		const base = { nodes: [], links: [] };
		assert.notStrictEqual(canonicalCanvas({ ...base, runFolders: true }), canonicalCanvas(base));
		assert.strictEqual(canonicalCanvas({ ...base, runFolders: true }, { withSettings: false }), canonicalCanvas(base, { withSettings: false }));
	});
});
