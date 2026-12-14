/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, getWindow } from '../../../../base/browser/dom.js';
import { themedOverlayHost } from '../../workspacesExplorer/browser/workspaceLabelsEditor.js';
import { RUN_FOLDERS_SETTING_HELP, RUN_FOLDERS_SETTING_LABEL } from '../common/workflowRunFolder.js';
import { IToolboxToggleState } from './toolboxToggle.js';

/**
 * CI-155: the workflow setting "Put each run's results in its own folder" as a checkbox with its help text, in a small
 * popover under the canvas toolbox button "Run Folders". Closes on a click outside or Escape.
 */

export interface IRunFolderSettingOptions {
	readonly on: boolean;
	readonly onChange: (on: boolean) => void;
}

let openPopoverClose: (() => void) | undefined;

/** UI-135: the toolbox button's state and tooltip ("Run folders: On" plus one plain line). */
export function runFoldersToggleState(on: boolean): IToolboxToggleState {
	return on
		? { on, title: 'Run folders: On', detail: 'Each run puts its results in a new folder of its own under this workflow.' }
		: { on, title: 'Run folders: Off', detail: 'Runs put their results straight into this workflow\'s folder. Click to change.' };
}

export function showRunFolderSettingPopover(anchor: HTMLElement, opts: IRunFolderSettingOptions): () => void {
	const win = getWindow(anchor);
	const doc = win.document;
	openPopoverClose?.();
	const rect = anchor.getBoundingClientRect();
	const width = 300;
	const left = Math.max(8, Math.min(Math.round(rect.right + 6), win.innerWidth - width - 8));
	const top = Math.max(8, Math.min(Math.round(rect.top), win.innerHeight - 240));
	const checkbox = $<HTMLInputElement>('input.run-folders-setting-checkbox', { type: 'checkbox', 'data-run-folders-setting': 'true', style: 'margin: 2px 0 0; flex-shrink: 0; cursor: pointer;' });
	checkbox.checked = opts.on;
	const state = $('span.run-folders-setting-state', { style: 'font-size: 11px; color: var(--vscode-descriptionForeground);' }, opts.on ? 'On' : 'Off');
	checkbox.onchange = () => {
		state.textContent = checkbox.checked ? 'On' : 'Off';
		opts.onChange(checkbox.checked);
	};
	checkbox.onmousedown = e => e.stopPropagation();
	checkbox.onclick = e => e.stopPropagation();
	const popover = $('div.run-folders-settings-popover', {
		role: 'dialog', 'aria-label': 'Run Folders',
		style: `position: fixed; top: ${top}px; left: ${left}px; width: ${width}px; z-index: 10000; box-sizing: border-box; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; border-radius: 8px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-editorWidget-border, var(--vscode-widget-border, transparent)); box-shadow: 0 8px 24px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.36));`
	},
		$('div', { style: 'display: flex; align-items: center; gap: 8px;' },
			$('span', { style: 'font-size: 12px; font-weight: 600; flex: 1 1 auto;' }, 'Run Folders'),
			state
		),
		$('label.run-folders-setting', { style: 'display: flex; align-items: flex-start; gap: 8px; font-size: 12px; cursor: pointer; line-height: 1.35;' },
			checkbox,
			$('span.run-folders-setting-label', undefined, RUN_FOLDERS_SETTING_LABEL)
		),
		$('div.run-folders-setting-help', { style: 'font-size: 11px; line-height: 1.45; color: var(--vscode-descriptionForeground);' }, RUN_FOLDERS_SETTING_HELP)
	);
	const close = () => {
		if (openPopoverClose === close) {
			openPopoverClose = undefined;
		}
		doc.removeEventListener('mousedown', onOutside, true);
		doc.removeEventListener('keydown', onKey, true);
		popover.remove();
	};
	const onOutside = (e: MouseEvent) => {
		if (!popover.contains(e.target as Node) && !anchor.contains(e.target as Node)) {
			close();
		}
	};
	const onKey = (e: KeyboardEvent) => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close();
			anchor.focus();
		}
	};
	themedOverlayHost(anchor).appendChild(popover);
	doc.addEventListener('mousedown', onOutside, true);
	doc.addEventListener('keydown', onKey, true);
	openPopoverClose = close;
	checkbox.focus();
	return close;
}
