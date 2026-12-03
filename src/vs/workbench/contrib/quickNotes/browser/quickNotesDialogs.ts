/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, addDisposableListener, append, getWindow } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { DisposableStore } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { accButton, accDialogFrame, accField, accLink, accSelectWrap } from '../../customModules/browser/componentCardStyles.js';
import { IStatusOption } from '../../workspacesExplorer/common/ticketStatusPicker.js';
import { IQuickNoteConversion, QuickNoteFileFormat, QuickNoteStatus } from '../common/quickNotes.js';
import { FILE_FORMAT_LABELS, fileBaseNameFromTitle, pickTicketStatusForNote } from '../common/quickNotesConversion.js';

/*
 * UI-88: the Quick Notes dialogs (polish preview, convert / title preview, default conversion), built with the shared
 * component card style layer (accDialogFrame, accButton, accField, accSelectWrap) so they look like the rest.
 */

/** A ticket type offered for conversion (a template). */
export interface IQuickNoteTicketType {
	readonly id: string;
	readonly name: string;
	readonly icon: ThemeIcon;
	readonly color?: string;
}

/** A place a note can be converted into. */
export interface IQuickNoteConvertLocation {
	readonly id: string;
	/** What the location select shows. */
	readonly label: string;
	/** The folder a ticket is created in (a ticket folder or the workspace root). */
	readonly ticketParent: URI;
	readonly ticketParentLabel: string;
	/** The folder a file is created in. */
	readonly fileFolder: URI;
	readonly fileFolderLabel: string;
	/** Shown under the location when a ticket cannot go exactly where the note was dropped (a plain folder or file). */
	readonly ticketNote?: string;
}

export interface IQuickNoteConvertResult {
	readonly conversion: IQuickNoteConversion;
	readonly title: string;
	readonly location: IQuickNoteConvertLocation;
}

export interface IQuickNoteTitleSuggestion {
	readonly title: string;
	/** Why the model was not used (no Default Model, an error): the title is the note's first line. */
	readonly message?: string;
}

interface IDialogButton {
	readonly id: string;
	readonly label: string;
	readonly variant: 'primary' | 'secondary';
	readonly icon?: ThemeIcon;
	readonly className?: string;
	readonly title?: string;
}

interface IDialogHandle {
	readonly body: HTMLElement;
	readonly buttons: ReadonlyMap<string, HTMLButtonElement>;
	readonly store: DisposableStore;
	/** Resolves with the id of the button pressed, or undefined (Escape, close, a click outside). */
	readonly result: Promise<string | undefined>;
	close(id: string | undefined): void;
}

function openDialog(host: HTMLElement, options: { icon: ThemeIcon; title: string; className: string; body: HTMLElement; footerStart?: Node[]; buttons: readonly IDialogButton[] }): IDialogHandle {
	const store = new DisposableStore();
	const buttons = new Map<string, HTMLButtonElement>();
	const footerEnd = options.buttons.map(b => {
		const btn = accButton(b.label, b.variant, { icon: b.icon, className: `quick-notes-dialog-btn ${b.className ?? ''}`, attrs: { 'data-button-id': b.id, title: b.title } });
		buttons.set(b.id, btn);
		return btn;
	});
	let resolve!: (id: string | undefined) => void;
	const result = new Promise<string | undefined>(r => resolve = r);
	let overlay: HTMLElement | undefined;
	const close = (id: string | undefined) => {
		if (!overlay) {
			return;
		}
		overlay.remove();
		overlay = undefined;
		store.dispose();
		resolve(id);
	};
	const frame = accDialogFrame({
		icon: options.icon,
		title: options.title,
		className: `quick-notes-dialog ${options.className}`,
		body: options.body,
		footerStart: options.footerStart,
		footerEnd,
		onClose: () => close(undefined)
	});
	overlay = $('div.quick-notes-dialog-overlay', undefined, frame.element);
	host.appendChild(overlay);
	for (const [id, btn] of buttons) {
		store.add(addDisposableListener(btn, 'click', e => {
			e.preventDefault();
			if (!btn.disabled) {
				close(id);
			}
		}));
	}
	store.add(addDisposableListener(overlay, 'mousedown', e => {
		if (e.target === overlay) {
			close(undefined);
		}
	}));
	store.add(addDisposableListener(overlay, 'keydown', e => {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			close(undefined);
		}
	}));
	return { body: options.body, buttons, store, result, close };
}

function select(className: string, ariaLabel: string): HTMLSelectElement {
	return $<HTMLSelectElement>(`select.${className}`, { 'aria-label': ariaLabel });
}

function option(value: string, label: string, selected = false): HTMLOptionElement {
	const opt = $<HTMLOptionElement>('option', { value }, label);
	opt.selected = selected;
	return opt;
}

/** Fills a status select with the template's statuses (grouped label "Status (Category)"), selecting `selected`. */
function fillStatusSelect(el: HTMLSelectElement, options: readonly IStatusOption[], selected: string | undefined): void {
	el.textContent = '';
	for (const o of options) {
		el.appendChild(option(o.status, o.category === o.status ? o.status : `${o.status} (${o.category})`, o.status === selected));
	}
}

function fillFormatSelect(el: HTMLSelectElement, selected: QuickNoteFileFormat): void {
	el.textContent = '';
	for (const format of ['md', 'txt'] as const) {
		el.appendChild(option(format, FILE_FORMAT_LABELS[format], format === selected));
	}
}

/** The value of the type select for a file conversion. */
const FILE_TYPE_VALUE = '__file__';

function fillTypeSelect(el: HTMLSelectElement, types: readonly IQuickNoteTicketType[], selected: string, placeholder?: string): void {
	el.textContent = '';
	if (placeholder !== undefined) {
		el.appendChild(option('', placeholder, selected === ''));
	}
	const tickets = $<HTMLOptGroupElement>('optgroup', { label: 'Ticket types' });
	for (const t of types) {
		tickets.appendChild(option(t.id, t.name, t.id.toLowerCase() === selected.toLowerCase()));
	}
	el.appendChild(tickets);
	const files = $<HTMLOptGroupElement>('optgroup', { label: 'File' });
	files.appendChild(option(FILE_TYPE_VALUE, 'File', selected === FILE_TYPE_VALUE));
	el.appendChild(files);
}

// ---------------------------------------------------------------------------------------------------------------
// Polish
// ---------------------------------------------------------------------------------------------------------------

export interface IPolishDialogOptions {
	readonly host: HTMLElement;
	readonly original: string;
	readonly modelLabel: string;
	/** Runs the model; the dialog shows the answer for review. */
	readonly polish: () => Promise<{ readonly text?: string; readonly error?: string }>;
}

/** Shows the polished text next to the original: "Replace" returns the (editable) polished text, else undefined. */
export async function showPolishDialog(options: IPolishDialogOptions): Promise<string | undefined> {
	const body = $('div.quick-notes-dialog-content');
	const originalBox = $('div.quick-notes-polish-original', undefined, options.original);
	const status = $('div.quick-notes-dialog-status', { role: 'status' });
	const result = $<HTMLTextAreaElement>('textarea.quick-notes-polish-result', { 'aria-label': 'Polished text', spellcheck: 'false' });
	result.disabled = true;
	append(body, accField('Original', originalBox), accField('Polished (you can edit it before replacing)', result), status);
	const dialog = openDialog(options.host, {
		icon: Codicon.sparkle,
		title: 'Polish Note',
		className: 'quick-notes-polish-dialog',
		body,
		buttons: [
			{ id: 'keep', label: 'Keep Original', variant: 'secondary', className: 'quick-notes-polish-keep', title: 'Close and leave the note as it is' },
			{ id: 'replace', label: 'Replace', variant: 'primary', icon: Codicon.check, className: 'quick-notes-polish-replace', title: 'Replace the note text with the polished text' }
		]
	});
	const replaceBtn = dialog.buttons.get('replace')!;
	replaceBtn.disabled = true;
	status.classList.add('busy');
	append(status, $(`span${ThemeIcon.asCSSSelector(Codicon.loading)}.codicon-modifier-spin`), $('span', undefined, `Polishing with ${options.modelLabel}...`));
	void options.polish().then(res => {
		status.textContent = '';
		status.classList.remove('busy');
		if (res.text) {
			result.value = res.text;
			result.disabled = false;
			replaceBtn.disabled = false;
			status.textContent = `Polished by ${options.modelLabel}. Review it, then Replace or Keep Original.`;
			result.focus();
		} else {
			status.classList.add('error');
			status.textContent = res.error || 'The model returned no text.';
		}
	});
	const pressed = await dialog.result;
	return pressed === 'replace' && result.value.trim() ? result.value : undefined;
}

// ---------------------------------------------------------------------------------------------------------------
// Convert (title preview / conversion dialog)
// ---------------------------------------------------------------------------------------------------------------

export interface IConvertDialogOptions {
	readonly host: HTMLElement;
	/** `preview`: the type was chosen before the drop: type, status and location fold behind a link. */
	readonly mode: 'preview' | 'full';
	readonly noteStatus: QuickNoteStatus;
	readonly types: readonly IQuickNoteTicketType[];
	readonly initial?: IQuickNoteConversion;
	/** The first one is selected. */
	readonly locations: readonly IQuickNoteConvertLocation[];
	readonly getStatusOptions: (ticketType: string, location: IQuickNoteConvertLocation) => Promise<readonly IStatusOption[]>;
	/** The note's own title (no model call when set). */
	readonly initialTitle?: string;
	readonly modelLabel?: string;
	readonly generateTitle: () => Promise<IQuickNoteTitleSuggestion>;
}

export async function showConvertDialog(options: IConvertDialogOptions): Promise<IQuickNoteConvertResult | undefined> {
	const body = $('div.quick-notes-dialog-content');
	const summary = $('div.quick-notes-convert-summary');
	const fields = $('div.quick-notes-convert-fields');

	const typeSelect = select('quick-notes-convert-type', 'Convert to');
	const initialType = options.initial ? (options.initial.kind === 'file' ? FILE_TYPE_VALUE : options.initial.ticketType) : '';
	fillTypeSelect(typeSelect, options.types, initialType, initialType ? undefined : 'Choose a type...');
	const statusSelect = select('quick-notes-convert-status', 'Status');
	const formatSelect = select('quick-notes-convert-format', 'File format');
	fillFormatSelect(formatSelect, options.initial?.kind === 'file' ? options.initial.format : 'md');
	const locationSelect = select('quick-notes-convert-location', 'Location');
	for (const loc of options.locations) {
		locationSelect.appendChild(option(loc.id, loc.label));
	}
	const statusField = accField('Status', accSelectWrap(statusSelect));
	const formatField = accField('Format', accSelectWrap(formatSelect));
	const locationNote = $('div.quick-notes-convert-location-note');
	append(fields,
		accField('Convert to', accSelectWrap(typeSelect)),
		statusField,
		formatField,
		accField('Location', accSelectWrap(locationSelect)),
		locationNote
	);

	const titleInput = $<HTMLInputElement>('input.quick-notes-convert-title', { type: 'text', 'aria-label': 'Title', spellcheck: 'false' });
	const generateBtn = accButton('Generate with AI', 'secondary', { icon: Codicon.sparkle, small: true, className: 'quick-notes-generate-title', attrs: { title: `Generate a title from the note with the Default Model${options.modelLabel ? ` (${options.modelLabel})` : ''}` } });
	const titleStatus = $('div.quick-notes-dialog-status.quick-notes-title-status', { role: 'status' });
	const fileName = $('div.quick-notes-convert-filename');
	const titleRow = $('div.quick-notes-title-row', undefined, titleInput, generateBtn);
	append(body, summary);
	if (options.mode === 'preview') {
		fields.classList.add('collapsed');
		append(body, accLink('Change type, status or location', () => {
			fields.classList.toggle('collapsed');
		}, 'Show the type, status and location of the new ticket or file'));
	}
	append(body, fields, accField('Title', titleRow), titleStatus, fileName);

	const dialog = openDialog(options.host, {
		icon: Codicon.arrowSwap,
		title: options.mode === 'preview' ? 'Create from Note' : 'Convert Note',
		className: 'quick-notes-convert-dialog',
		body,
		buttons: [
			{ id: 'cancel', label: 'Cancel', variant: 'secondary', className: 'quick-notes-convert-cancel' },
			{ id: 'create', label: 'Create', variant: 'primary', icon: Codicon.check, className: 'quick-notes-convert-create', title: 'Create the ticket or file' }
		]
	});
	const createBtn = dialog.buttons.get('create')!;

	let generating = false;
	const locationOf = () => options.locations.find(l => l.id === locationSelect.value) ?? options.locations[0];
	const isFile = () => typeSelect.value === FILE_TYPE_VALUE;
	const typeName = () => options.types.find(t => t.id === typeSelect.value)?.name ?? typeSelect.value;
	const update = () => {
		const loc = locationOf();
		const file = isFile();
		statusField.classList.toggle('acc-hidden', file || !typeSelect.value);
		formatField.classList.toggle('acc-hidden', !file);
		fileName.classList.toggle('acc-hidden', !file);
		locationNote.textContent = !file && loc?.ticketNote ? loc.ticketNote : '';
		locationNote.classList.toggle('acc-hidden', !locationNote.textContent);
		const ext = formatSelect.value as QuickNoteFileFormat;
		fileName.textContent = `File name: ${fileBaseNameFromTitle(titleInput.value)}.${ext} (a number is added if the name is taken)`;
		if (!typeSelect.value) {
			summary.textContent = 'Choose what to convert the note into.';
		} else if (file) {
			summary.textContent = `File · ${FILE_FORMAT_LABELS[ext]}  ->  ${loc?.fileFolderLabel ?? ''}`;
		} else {
			summary.textContent = `${typeName()} · ${statusSelect.value || '...'}  ->  ${loc?.ticketParentLabel ?? ''}`;
		}
		createBtn.disabled = generating || !typeSelect.value || !titleInput.value.trim() || (!file && !statusSelect.value);
	};
	let statusToken = 0;
	const refreshStatuses = async (requested?: string) => {
		const type = typeSelect.value;
		if (!type || isFile()) {
			update();
			return;
		}
		const token = ++statusToken;
		statusSelect.disabled = true;
		const statusOptions = await options.getStatusOptions(type, locationOf());
		if (token !== statusToken) {
			return;
		}
		statusSelect.disabled = false;
		fillStatusSelect(statusSelect, statusOptions, pickTicketStatusForNote(statusOptions, options.noteStatus, requested ?? statusSelect.value));
		update();
	};
	const generate = async () => {
		generating = true;
		generateBtn.disabled = true;
		titleInput.disabled = true;
		titleStatus.className = 'quick-notes-dialog-status quick-notes-title-status busy';
		titleStatus.textContent = '';
		append(titleStatus, $(`span${ThemeIcon.asCSSSelector(Codicon.loading)}.codicon-modifier-spin`), $('span', undefined, `Generating a title${options.modelLabel ? ` with ${options.modelLabel}` : ''}...`));
		update();
		const suggestion = await options.generateTitle();
		generating = false;
		generateBtn.disabled = false;
		titleInput.disabled = false;
		titleStatus.className = `quick-notes-dialog-status quick-notes-title-status${suggestion.message ? ' warning' : ''}`;
		titleStatus.textContent = suggestion.message ?? 'Generated from the note. Edit it if needed.';
		titleInput.value = suggestion.title;
		update();
		titleInput.focus();
		titleInput.select();
	};

	dialog.store.add(addDisposableListener(typeSelect, 'change', () => void refreshStatuses()));
	dialog.store.add(addDisposableListener(locationSelect, 'change', () => void refreshStatuses()));
	dialog.store.add(addDisposableListener(statusSelect, 'change', update));
	dialog.store.add(addDisposableListener(formatSelect, 'change', update));
	dialog.store.add(addDisposableListener(titleInput, 'input', update));
	dialog.store.add(addDisposableListener(titleInput, 'keydown', e => {
		if (e.key === 'Enter' && !createBtn.disabled) {
			e.preventDefault();
			dialog.close('create');
		}
	}));
	dialog.store.add(addDisposableListener(generateBtn, 'click', e => {
		e.preventDefault();
		void generate();
	}));

	void refreshStatuses(options.initial?.kind === 'ticket' ? options.initial.status : undefined);
	if (options.initialTitle?.trim()) {
		titleInput.value = options.initialTitle.trim();
		titleStatus.textContent = 'The note\'s own title. Edit it, or Generate with AI.';
		update();
		getWindow(titleInput).setTimeout(() => titleInput.focus(), 0);
	} else {
		void generate();
	}

	const pressed = await dialog.result;
	if (pressed !== 'create') {
		return undefined;
	}
	const location = locationOf();
	const conversion: IQuickNoteConversion = isFile()
		? { kind: 'file', format: formatSelect.value as QuickNoteFileFormat }
		: { kind: 'ticket', ticketType: typeSelect.value, status: statusSelect.value || undefined };
	return { conversion, title: titleInput.value.trim(), location };
}

// ---------------------------------------------------------------------------------------------------------------
// Default conversion
// ---------------------------------------------------------------------------------------------------------------

export interface IDefaultConversionDialogOptions {
	readonly host: HTMLElement;
	readonly types: readonly IQuickNoteTicketType[];
	readonly current?: IQuickNoteConversion;
	readonly getStatusOptions: (ticketType: string) => Promise<readonly IStatusOption[]>;
}

/** Edits the remembered conversion. Returns `{ conversion }` on Save (undefined conversion: cleared), undefined on Cancel. */
export async function showDefaultConversionDialog(options: IDefaultConversionDialogOptions): Promise<{ conversion: IQuickNoteConversion | undefined } | undefined> {
	const body = $('div.quick-notes-dialog-content');
	const typeSelect = select('quick-notes-default-type', 'Default type');
	const current = options.current;
	fillTypeSelect(typeSelect, options.types, current ? (current.kind === 'file' ? FILE_TYPE_VALUE : current.ticketType) : '', 'None (ask on every drop)');
	const statusSelect = select('quick-notes-default-status', 'Default status');
	const formatSelect = select('quick-notes-default-format', 'Default file format');
	fillFormatSelect(formatSelect, current?.kind === 'file' ? current.format : 'md');
	const statusField = accField('Status', accSelectWrap(statusSelect));
	const formatField = accField('Format', accSelectWrap(formatSelect));
	append(body,
		$('div.quick-notes-dialog-hint', undefined, 'Notes without a type of their own use this when dropped on the Workspaces tree. The status of each ticket type comes from its template.'),
		accField('Convert to', accSelectWrap(typeSelect)),
		statusField,
		formatField
	);
	const dialog = openDialog(options.host, {
		icon: Codicon.settingsGear,
		title: 'Default Conversion',
		className: 'quick-notes-default-dialog',
		body,
		buttons: [
			{ id: 'cancel', label: 'Cancel', variant: 'secondary' },
			{ id: 'save', label: 'Save', variant: 'primary', icon: Codicon.check, className: 'quick-notes-default-save' }
		]
	});
	const update = async () => {
		const value = typeSelect.value;
		statusField.classList.toggle('acc-hidden', !value || value === FILE_TYPE_VALUE);
		formatField.classList.toggle('acc-hidden', value !== FILE_TYPE_VALUE);
		if (value && value !== FILE_TYPE_VALUE) {
			const statusOptions = await options.getStatusOptions(value);
			const requested = statusSelect.value || (current?.kind === 'ticket' ? current.status : undefined);
			fillStatusSelect(statusSelect, statusOptions, pickTicketStatusForNote(statusOptions, 'todo', requested));
		}
	};
	dialog.store.add(addDisposableListener(typeSelect, 'change', () => void update()));
	void update();
	const pressed = await dialog.result;
	if (pressed !== 'save') {
		return undefined;
	}
	const value = typeSelect.value;
	if (!value) {
		return { conversion: undefined };
	}
	return {
		conversion: value === FILE_TYPE_VALUE
			? { kind: 'file', format: formatSelect.value as QuickNoteFileFormat }
			: { kind: 'ticket', ticketType: value, status: statusSelect.value || undefined }
	};
}
