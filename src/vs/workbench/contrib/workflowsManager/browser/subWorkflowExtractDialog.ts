/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append } from '../../../../base/browser/dom.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { IExtractVariableReport, describeDownstreamUse } from '../common/subWorkflowExtract.js';

export const EXTRACT_INPUTS_INTRO = 'These variables are used inside the selection but defined outside it. They will become inputs of the sub-workflow and be passed from this workflow:';
export const EXTRACT_OUTPUTS_INTRO = 'These variables are set inside the selection and used after it in this workflow:';

/**
 * CI-101: confirms "Extract to Sub-Workflow" when variables cross the selection border. Lists the variables that will
 * become inputs (one per line with its source, all ticked) and notes the ones used after the selection. Resolves with
 * the ticked input names (Extract), or `undefined` (Cancel / Escape / click outside).
 */
export function showExtractVariablesDialog(host: HTMLElement, subWorkflowName: string, callResultVariable: string, report: IExtractVariableReport): Promise<string[] | undefined> {
	return new Promise(resolve => {
		const store = new DisposableStore();
		// Inside the workbench element: the theme colors (--vscode-*) are defined there, not on the body
		let root: HTMLElement = host;
		while (root.parentElement && !root.classList.contains('monaco-workbench')) {
			root = root.parentElement;
		}
		const overlay = append(root.classList.contains('monaco-workbench') ? root : host.ownerDocument.body, $('.wf-extract-vars-overlay'));
		const dialog = append(overlay, $('.wf-extract-vars-dialog', { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Extract to Sub-Workflow' }));
		const header = append(dialog, $('.wf-extract-vars-header'));
		append(header, $('span.wf-extract-vars-title', {}, 'Extract to Sub-Workflow'));
		append(header, $('span.wf-extract-vars-name', {}, subWorkflowName));
		const body = append(dialog, $('.wf-extract-vars-body'));

		const boxes: { name: string; box: HTMLInputElement }[] = [];
		if (report.inputs.length > 0) {
			append(body, $('.wf-extract-vars-intro', {}, EXTRACT_INPUTS_INTRO));
			const list = append(body, $('.wf-extract-vars-list.inputs'));
			for (const v of report.inputs) {
				const row = append(list, $('label.wf-extract-vars-row', { 'data-var': v.name }));
				const box = append(row, $('input.wf-extract-vars-check', { type: 'checkbox' })) as HTMLInputElement;
				box.checked = true;
				boxes.push({ name: v.name, box });
				const text = append(row, $('.wf-extract-vars-text'));
				const line = append(text, $('.wf-extract-vars-line'));
				append(line, $('code.wf-extract-vars-var', {}, `{${v.name}}`));
				append(line, $('span.wf-extract-vars-source', {}, `from ${v.setBy === v.nodeLabel ? `'${v.nodeLabel}'` : `'${v.setBy}' in '${v.nodeLabel}'`}`));
				if (v.type && v.type !== 'any') {
					append(line, $('span.wf-extract-vars-type', {}, v.type));
				}
				const details: string[] = [`Used in: ${v.usedIn.join(', ')}`];
				if (v.byTitle && v.title) {
					details.push(`TICKET_CONTEXT["${v.title}"] inside the selection becomes TICKET_CONTEXT["${v.name}"].`);
				}
				append(text, $('.wf-extract-vars-detail', {}, details.join(' · ')));
			}
		}
		if (report.outputs.length > 0) {
			append(body, $('.wf-extract-vars-intro', {}, EXTRACT_OUTPUTS_INTRO));
			const list = append(body, $('.wf-extract-vars-list.outputs'));
			for (const use of report.outputs) {
				const row = append(list, $(`.wf-extract-vars-row.note${use.resolvesThroughCall ? '' : '.warn'}`, { 'data-var': use.name }));
				const text = append(row, $('.wf-extract-vars-text'));
				const line = append(text, $('.wf-extract-vars-line'));
				append(line, $('code.wf-extract-vars-var', {}, `{${use.name}}`));
				append(line, $('span.wf-extract-vars-source', {}, `set by '${use.setBy}', used in ${use.usedIn.join(', ')}`));
				append(text, $('.wf-extract-vars-detail', {}, describeDownstreamUse(use, callResultVariable)));
			}
		}

		const footer = append(dialog, $('.wf-extract-vars-footer'));
		const cancelBtn = append(footer, $('button.wf-extract-vars-btn.secondary', { type: 'button' }, 'Cancel')) as HTMLButtonElement;
		const extractBtn = append(footer, $('button.wf-extract-vars-btn.primary', { type: 'button' }, 'Extract')) as HTMLButtonElement;

		let done = false;
		const close = (result: string[] | undefined) => {
			if (done) {
				return;
			}
			done = true;
			store.dispose();
			overlay.remove();
			resolve(result);
		};
		store.add(addDisposableListener(cancelBtn, 'click', () => close(undefined)));
		store.add(addDisposableListener(extractBtn, 'click', () => close(boxes.filter(b => b.box.checked).map(b => b.name))));
		store.add(addDisposableListener(overlay, 'mousedown', e => {
			if (e.target === overlay) {
				close(undefined);
			}
		}));
		store.add(addDisposableListener(overlay, 'keydown', (e: KeyboardEvent) => {
			e.stopPropagation();
			if (e.key === 'Escape') {
				e.preventDefault();
				close(undefined);
			} else if (e.key === 'Enter' && e.target !== cancelBtn) {
				e.preventDefault();
				close(boxes.filter(b => b.box.checked).map(b => b.name));
			}
		}));
		extractBtn.focus();
	});
}
