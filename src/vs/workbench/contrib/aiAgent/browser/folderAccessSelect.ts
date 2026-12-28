/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $ } from '../../../../base/browser/dom.js';
import { isMacintosh } from '../../../../base/common/platform.js';
import { accSelectWrap } from '../../customModules/browser/componentCardStyles.js';

/*
 * CI-276 (ANYAG-1093): what an AI may do in a folder of its list, on the AI Agent card and for Agent Central: one control.
 */

/** What the choice means here (the system holds programs to it on macOS only). */
export const FOLDER_ACCESS_EXPLAINED = isMacintosh
	? '"Can change": the AI may create, change and delete files there. "Read only": it may only look. Programs the AI starts are held to this too: when one wants to change a file anywhere else, it is stopped and you are asked.'
	: '"Can change": the AI may create, change and delete files there. "Read only": the AI does not change files there. A program it starts can still write there: check the commands you allow.';

export function folderAccessSelect(folder: string, readOnly: boolean, disabled: boolean, onChange: (readOnly: boolean) => void): HTMLElement {
	const select = $<HTMLSelectElement>('select.anyagent-folder-access', { 'aria-label': `What the AI may do in ${folder}`, title: FOLDER_ACCESS_EXPLAINED });
	select.appendChild($<HTMLOptionElement>('option', { value: 'change' }, 'Can change'));
	select.appendChild($<HTMLOptionElement>('option', { value: 'read' }, 'Read only'));
	select.value = readOnly ? 'read' : 'change';
	select.disabled = disabled;
	select.onchange = () => onChange(select.value === 'read');
	const wrap = accSelectWrap(select);
	wrap.style.flex = 'none';
	wrap.style.width = '116px';
	return wrap;
}
