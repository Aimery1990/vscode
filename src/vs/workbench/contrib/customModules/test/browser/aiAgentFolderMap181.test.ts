/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import assert from 'assert';
import { mainWindow } from '../../../../../base/browser/window.js';
import { ensureNoDisposablesAreLeakedInTestSuite } from '../../../../../base/test/common/utils.js';
import { IAiAgentConfig } from '../../../aiAgent/common/aiAgentConfig.js';
import { IProjectMapFormHost, IProjectMapStatus, PROJECT_MAP_EXPLAINED, projectMapPanelLine } from '../../../aiAgent/common/projectMapTools.js';
import { renderAiAgentConfigForm } from '../../browser/aiAgentComponentView.js';

/*
 * UI-181 (ANYAG-0896): "Folders the agent may use": a folder row is the folder and Remove only; the project map is behind
 * one collapsed "Details" toggle (a plain sentence, the status line, Rebuild map / Open map); the only way to add a folder
 * is "Choose folder..."; the panel never builds a map (status is asked without build) and never says "Not kept on disk".
 */
suite('UI-181 AI Agent folders and project map details', () => {
	ensureNoDisposablesAreLeakedInTestSuite();

	const flush = () => new Promise(resolve => setTimeout(resolve, 0));

	function fakeHost(state: IProjectMapStatus['state'], mapFile?: string) {
		const calls: string[] = [];
		const host: IProjectMapFormHost = {
			status: async (folder, build) => { calls.push(`status:${folder}:${build ? 'build' : 'read'}`); return state === 'ready' ? { state, files: 3, outlined: 2, builtAt: Date.now() } : { state, files: 0, outlined: 0, builtAt: 0 }; },
			rebuild: async folder => { calls.push(`rebuild:${folder}`); return { state: 'ready', files: 3, outlined: 2, builtAt: Date.now() }; },
			openMap: async folder => { calls.push(`open:${folder}`); return undefined; },
			place: async folder => { calls.push(`place:${folder}`); return mapFile ? { mapFile, memoryFolder: '/ws/.agents/memory' } : { problem: 'Not kept on disk: this run belongs to no AnyAgent workspace.' }; },
			revealPlace: async () => undefined
		};
		return { host, calls };
	}

	function render(config: IAiAgentConfig, host: IProjectMapFormHost, picked?: string) {
		const el = mainWindow.document.createElement('div');
		mainWindow.document.body.appendChild(el);
		const changes: IAiAgentConfig[] = [];
		renderAiAgentConfigForm(el, config, next => changes.push(next), { pickFolder: async () => picked, workspaceFolder: '/ws', projectMap: host });
		return { el, changes, dispose: () => el.remove() };
	}

	test('a folder row is the folder and Remove; one way to add a folder; the map is collapsed and not asked for', async () => {
		const { host, calls } = fakeHost('ready', '/ws/.agents/cache/code_map_app.json');
		const { el, dispose } = render({ agentTools: ['files.read'], agentFolders: ['/code/app'] }, host);
		try {
			await flush();
			const row = el.querySelector('.ai-agent-folder-row[data-folder="/code/app"]')!;
			assert.ok(row);
			assert.strictEqual(row.querySelector('.ai-agent-folder-path')?.textContent, '/code/app');
			assert.deepStrictEqual([...row.querySelectorAll('button')].map(b => b.textContent?.trim()), ['Remove']);
			assert.strictEqual(el.querySelector('input.ai-agent-folder-input'), null, 'no path text box');
			assert.strictEqual(el.querySelector('.ai-agent-folder-add-btn'), null, 'no "Add folder" button');
			assert.strictEqual(el.querySelector('.ai-agent-folder-pick-btn')?.textContent?.trim(), 'Choose folder...');
			const toggle = el.querySelector<HTMLButtonElement>('[data-role="ai-agent-map-details-toggle"]')!;
			assert.ok(toggle);
			assert.strictEqual(toggle.textContent?.trim(), 'Details');
			assert.strictEqual(toggle.getAttribute('aria-expanded'), 'false');
			assert.strictEqual(el.querySelector('[data-role="ai-agent-project-map"]'), null, 'nothing about the map while collapsed');
			assert.deepStrictEqual(calls, [], 'the map is not even asked for while collapsed');
			assert.ok(!/map|index/i.test(el.querySelector('[data-role="ai-agent-folders"]')!.textContent!.replace('Details', '')), 'no map / index words in the collapsed section');
		} finally {
			dispose();
		}
	});

	test('Details opens: the plain sentence, then per folder (workspace folder first) the status, Rebuild map / Open map; status is read, never built', async () => {
		const { host, calls } = fakeHost('ready', '/ws/.agents/cache/code_map_app.json');
		const { el, dispose } = render({ agentTools: ['files.read'], agentFolders: ['/code/app'] }, host);
		try {
			el.querySelector<HTMLButtonElement>('[data-role="ai-agent-map-details-toggle"]')!.click();
			await flush();
			await flush();
			assert.strictEqual(el.querySelector('[data-role="ai-agent-map-details-toggle"]')!.getAttribute('aria-expanded'), 'true');
			assert.strictEqual(el.querySelector('[data-role="ai-agent-map-details-text"]')?.textContent, PROJECT_MAP_EXPLAINED);
			const lines = [...el.querySelectorAll('[data-role="ai-agent-project-map"]')];
			assert.deepStrictEqual(lines.map(l => l.getAttribute('data-folder')), ['/ws', '/code/app']);
			const app = lines[1];
			assert.match(app.querySelector('[data-role="ai-agent-project-map-status"]')!.textContent!, /^Index: 3 files, 2 with outlines, updated just now$/);
			assert.deepStrictEqual([...app.querySelectorAll('.ai-agent-project-map-actions button')].map(b => b.textContent?.trim()), ['Rebuild index', 'Open index']);
			assert.strictEqual(app.querySelector('[data-role="ai-agent-project-map-place"]')!.getAttribute('data-map-file'), '/ws/.agents/cache/code_map_app.json');
			assert.ok(calls.includes('status:/code/app:read') && !calls.some(c => c.endsWith(':build')), calls.join(','));
		} finally {
			dispose();
		}
	});

	test('without a workspace: no "Not kept on disk" text anywhere, the place row is hidden; a missing map says it is made by the run', async () => {
		const { host } = fakeHost('none');
		const { el, dispose } = render({ agentTools: ['files.read'], agentFolders: ['/code/app'], agentUseWorkspaceFolder: false }, host);
		try {
			el.querySelector<HTMLButtonElement>('[data-role="ai-agent-map-details-toggle"]')!.click();
			await flush();
			await flush();
			assert.ok(!/Not kept on disk/.test(el.textContent ?? ''), el.textContent ?? '');
			const place = el.querySelector<HTMLElement>('[data-role="ai-agent-project-map-place"]')!;
			assert.strictEqual(place.style.display, 'none');
			assert.strictEqual(el.querySelector('[data-role="ai-agent-project-map-status"]')?.textContent, 'Index: not made yet. It is made the first time the agent runs.');
			assert.strictEqual(el.querySelectorAll('[data-role="ai-agent-project-map"]').length, 1, 'the unticked workspace folder is not listed');
		} finally {
			dispose();
		}
	});

	test('Choose folder... adds the picked folder; the details follow the list; no folder: no Details toggle', async () => {
		const { host } = fakeHost('none');
		const { el, changes, dispose } = render({ agentTools: ['files.read'], agentFolders: [], agentUseWorkspaceFolder: false }, host, '/code/new');
		try {
			const box = el.querySelector<HTMLElement>('[data-role="ai-agent-map-details"]')!;
			assert.strictEqual(box.style.display, 'none');
			el.querySelector<HTMLButtonElement>('.ai-agent-folder-pick-btn')!.click();
			await flush();
			assert.deepStrictEqual(changes.at(-1)?.agentFolders, ['/code/new']);
			assert.ok(el.querySelector('.ai-agent-folder-row[data-folder="/code/new"]'));
			assert.strictEqual(box.style.display, 'flex');
		} finally {
			dispose();
		}
	});

	test('projectMapPanelLine', () => {
		const now = Date.now();
		assert.strictEqual(projectMapPanelLine({ state: 'ready', files: 17685, outlined: 11183, builtAt: now }, now), 'Index: 17,685 files, 11,183 with outlines, updated just now');
		assert.strictEqual(projectMapPanelLine({ state: 'none', files: 0, outlined: 0, builtAt: 0 }, now), 'Index: not made yet. It is made the first time the agent runs.');
		assert.strictEqual(projectMapPanelLine({ state: 'unavailable', files: 0, outlined: 0, builtAt: 0 }, now), 'Index: not available here');
		assert.strictEqual(projectMapPanelLine({ state: 'none', files: 0, outlined: 0, builtAt: 0, temporary: true }, now), 'Index: none, because this is the computer\'s folder for temporary files. The agent can still use the files in it.');
	});
});
