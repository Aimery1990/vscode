/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, reset } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { ensureThemedControlRules, THEMED_DESCRIPTION_COLOR, THEMED_PRIMARY_BUTTON_COLORS, THEMED_SECONDARY_BUTTON_COLORS, themedOverlayHost } from '../../workspacesExplorer/browser/workspaceLifecycleEditor.js';
import { describeRunCount, IExternalTicket, IRunPlan, IRunTreeNode, RunWithChildrenSelection } from '../common/ticketRunWithChildren.js';
import { IPreparedRunWithChildren } from './runTicketWithChildren.js';

/**
 * CI-75: the confirmation panel of "Run Ticket and Its Children". Nothing runs until Run is clicked.
 * - A tree mirroring the workspace tree, one checkbox per ticket (unchecking a ticket unchecks its sub-tree; a parent
 *   whose sub-tree is partly unchecked shows a mixed checkbox). Each row: ID, title, status, and a tag for tickets that
 *   wait for a person (Button Group) or have nothing to run (greyed, kept only for the tree's shape). Removed tickets
 *   are shown disabled.
 * - "Also needed (dependencies outside this tree)": the tickets the selection depends on outside the tree
 *   (transitively, without their children), checked by default.
 * - The planned order, numbered, with a note on a ticket that runs twice (a cycle, see planRunGraph).
 * - "N tickets will run", Run / Cancel. Escape cancels. Theme colors; the lists scroll.
 * `container`: the workbench element (theme colors). Resolves the plan to run, or undefined when cancelled.
 */
export function showRunWithChildrenDialog(prepared: IPreparedRunWithChildren, container: HTMLElement): Promise<IRunPlan | undefined> {
	ensureThemedControlRules();
	const doc = mainWindow.document;
	const host = themedOverlayHost(container);
	const model = new RunWithChildrenSelection(prepared.tree, prepared.infoById);
	const rootId = prepared.tree.id;
	const titleId = `anyag-run-children-title-${Date.now()}`;

	return new Promise<IRunPlan | undefined>(resolve => {
		const previousFocus = doc.activeElement as HTMLElement | null;
		const overlay = $('div.anyag-run-children-overlay', { style: 'position: fixed; inset: 0; z-index: 10000; display: flex; align-items: center; justify-content: center; background: rgba(0, 0, 0, 0.35);' });
		const treeBox = $('div.anyag-run-children-tree', { role: 'group', 'aria-label': 'Tickets in this tree', style: 'display: flex; flex-direction: column; gap: 1px;' });
		const externalBox = $('div.anyag-run-children-externals', { style: 'display: flex; flex-direction: column; gap: 1px;' });
		const orderBox = $('ol.anyag-run-children-order', { style: 'margin: 0; padding-left: 26px; display: flex; flex-direction: column; gap: 2px;' });
		const total = $('span.anyag-run-children-total', { style: 'font-weight: 600;', 'aria-live': 'polite' });
		const button = (label: string, primary: boolean) => $<HTMLButtonElement>(`button.${primary ? 'anyag-btn-primary' : 'anyag-btn-secondary'}`, { type: 'button', 'aria-label': label, style: `padding: 4px 14px; border-radius: 4px; cursor: pointer; font-size: 12px; ${primary ? THEMED_PRIMARY_BUTTON_COLORS : THEMED_SECONDARY_BUTTON_COLORS}` }, label);
		const runBtn = button('Run', true);
		const cancelBtn = button('Cancel', false);
		const section = (title: string, body: HTMLElement, extraStyle = '') => $('div', { style: `display: flex; flex-direction: column; gap: 4px; ${extraStyle}` },
			$('div', { style: `font-size: 11px; font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; ${THEMED_DESCRIPTION_COLOR}` }, title),
			body
		);
		const externalSection = section('Also needed (dependencies outside this tree)', externalBox);
		const dialog = $('div.anyag-run-children-dialog', {
			role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId,
			style: 'width: min(680px, 92vw); max-height: 82vh; display: flex; flex-direction: column; gap: 10px; padding: 14px 16px; box-sizing: border-box; border-radius: 8px; font-size: 12px; background: var(--vscode-editorWidget-background); color: var(--vscode-editorWidget-foreground, var(--vscode-foreground)); border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.35)); box-shadow: 0 8px 28px var(--vscode-widget-shadow, rgba(0, 0, 0, 0.4));'
		},
			$('div', { id: titleId, style: 'font-size: 13px; font-weight: 600;' }, `Run ${rootId} and its children`),
			$('div', { style: THEMED_DESCRIPTION_COLOR }, 'Choose the tickets to run. Children run before their parent and a dependency before the ticket that depends on it. A failing ticket does not stop the others; a ticket that waits for a person is left waiting.'),
			$('div.anyag-run-children-scroll', { style: 'flex: 1 1 auto; min-height: 80px; overflow: auto; display: flex; flex-direction: column; gap: 12px; padding-right: 4px;' },
				section('Tickets', treeBox),
				externalSection,
				section('Planned order', orderBox)
			),
			$('div', { style: 'display: flex; align-items: center; gap: 8px; border-top: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.25)); padding-top: 10px;' },
				total,
				$('span', { style: 'flex: 1;' }),
				cancelBtn,
				runBtn
			)
		);
		overlay.appendChild(dialog);

		/** The checkboxes of the current render, by key (focus restore, focus trap). */
		const boxes = new Map<string, HTMLInputElement>();
		const tag = (text: string, title: string) => $('span.anyag-run-children-tag', { title, style: 'flex-shrink: 0; font-size: 10px; padding: 0 5px; border-radius: 6px; border: 1px solid var(--vscode-widget-border, rgba(128, 128, 128, 0.4)); color: var(--vscode-descriptionForeground);' }, text);
		const row = (key: string, id: string, title: string | undefined, status: string | undefined, depth: number, info: { ownPart: boolean; waitsForPerson?: boolean; removed?: boolean }) => {
			const selectable = model.isSelectable(key) && !info.removed;
			const state = model.state(key);
			const box = $<HTMLInputElement>('input.anyag-run-children-check', { type: 'checkbox', 'aria-label': `Select ${id}`, 'data-key': key });
			box.checked = state !== 'unchecked';
			box.indeterminate = state === 'mixed';
			box.disabled = !selectable;
			boxes.set(key, box);
			box.onchange = () => {
				model.toggle(key);
				render(key);
			};
			const greyed = !info.ownPart || !!info.removed;
			return $('label.anyag-run-children-row', { 'data-ticket-id': id, style: `display: flex; align-items: center; gap: 6px; padding: 2px 4px 2px ${4 + depth * 16}px; border-radius: 4px; cursor: ${selectable ? 'pointer' : 'default'}; ${greyed ? 'opacity: 0.55;' : ''}` },
				box,
				$('span', { style: 'font-weight: 600; flex-shrink: 0;' }, id),
				$('span', { style: 'flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;', title: title || '' }, title || ''),
				...(info.waitsForPerson ? [tag('waits for a person', 'Its run stops at a Button Group until someone clicks; the others go on')] : []),
				...(info.removed ? [tag('Removed', 'Removed tickets never run')] : !info.ownPart ? [tag('nothing to run', 'No runnable cards: shown to keep the tree; its children decide its status')] : []),
				$('span', { style: `flex-shrink: 0; font-size: 10.5px; ${THEMED_DESCRIPTION_COLOR}` }, status || '')
			);
		};

		const render = (focusKey?: string) => {
			boxes.clear();
			const rows: HTMLElement[] = [];
			const visit = (n: IRunTreeNode, depth: number) => {
				rows.push(row(n.folder, n.id, n.title, n.status, depth, n));
				[...n.children].sort((a, b) => a.id.localeCompare(b.id, undefined, { numeric: true })).forEach(c => visit(c, depth + 1));
			};
			visit(prepared.tree, 0);
			reset(treeBox, ...rows);
			const externals: readonly IExternalTicket[] = model.externals;
			externalSection.style.display = externals.length > 0 ? 'flex' : 'none';
			reset(externalBox, ...externals.map(e => row(e.folder, e.id, e.title, e.status, 0, e)));
			const plan = model.plan();
			reset(orderBox, ...plan.order.map(e => $('li', { 'data-ticket-id': e.id, 'data-pass': String(e.pass) },
				$('span', { style: 'font-weight: 600;' }, e.id),
				e.external ? $('span', { style: THEMED_DESCRIPTION_COLOR }, ' (dependency outside this tree)') : '',
				e.pass === 2 ? $('span', { style: THEMED_DESCRIPTION_COLOR }, ' (second run)') : '',
				...(e.note ? [$('div.anyag-run-children-note', { style: `font-size: 11px; ${THEMED_DESCRIPTION_COLOR}` }, e.note)] : [])
			)));
			if (plan.order.length === 0) {
				reset(orderBox, $('li', { style: `list-style: none; margin-left: -26px; ${THEMED_DESCRIPTION_COLOR}` }, 'Nothing selected has runnable cards.'));
			}
			total.textContent = describeRunCount(plan);
			runBtn.disabled = plan.order.length === 0;
			runBtn.style.opacity = runBtn.disabled ? '0.5' : '1';
			if (focusKey) {
				boxes.get(focusKey)?.focus();
			}
		};

		const close = (plan: IRunPlan | undefined) => {
			overlay.remove();
			previousFocus?.focus?.();
			resolve(plan);
		};
		runBtn.onclick = () => {
			const plan = model.plan();
			if (plan.order.length > 0) {
				close(plan);
			}
		};
		cancelBtn.onclick = () => close(undefined);
		overlay.onmousedown = e => {
			if (e.target === overlay) {
				close(undefined);
			}
		};
		dialog.onkeydown = e => {
			e.stopPropagation();
			if (e.key === 'Escape') {
				e.preventDefault();
				close(undefined);
			} else if (e.key === 'Tab') {
				// keep the focus inside the dialog
				const focusable: HTMLElement[] = [...boxes.values(), cancelBtn, runBtn].filter(el => !el.disabled);
				if (focusable.length > 0) {
					const first = focusable[0];
					const last = focusable[focusable.length - 1];
					if (e.shiftKey && doc.activeElement === first) {
						e.preventDefault();
						last.focus();
					} else if (!e.shiftKey && doc.activeElement === last) {
						e.preventDefault();
						first.focus();
					}
				}
			}
		};
		render();
		host.appendChild(overlay);
		runBtn.focus();
	});
}
