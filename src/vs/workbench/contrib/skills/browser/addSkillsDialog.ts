/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IFoundSkill, isSameSkillSource, ISkillsFound, skillFolderName } from '../../../../platform/skills/common/skills.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { closeOnEscapeAndOutsideClick, overlayHostOf } from '../../../browser/overlayHost.js';
import { accButton, accDialogFrame, accLink } from '../../customModules/browser/componentCardStyles.js';
import { describeSkill, licenseText, skillTitle } from '../common/skillText.js';
import { ISkillsService } from '../common/skillsService.js';
import { SKILLS_ICON } from './skillPicker.js';

const icon = (id: ThemeIcon) => $(`span${ThemeIcon.asCSSSelector(id)}`, { 'aria-hidden': 'true' });
/** As much of a file as its preview shows. */
const PREVIEW_CHARS = 200_000;

export function countText(n: number, one: string): string {
	return `${n} ${one}${n === 1 ? '' : 's'}`;
}

/**
 * CI-210: "Add Skills": an address, the skills found there, a tick for each, Add. Nothing is run. The window has a fixed
 * size: the list, the files of one skill and the messages take the same place. Closes a window that is open already.
 */
export function showAddSkillsDialog(instantiationService: IInstantiationService): Promise<void> {
	const { skills, files, clipboard, fileDialogs } = instantiationService.invokeFunction(a => ({
		skills: a.get(ISkillsService), files: a.get(IFileService), clipboard: a.get(IClipboardService), fileDialogs: a.get(IFileDialogService)
	}));
	const address = $<HTMLInputElement>('input.acc-input', { type: 'text', spellcheck: 'false', autocomplete: 'off', placeholder: 'github.com/owner/repo, or the address of a folder in it', 'aria-label': 'Address of the skills' });
	const find = accButton('Find Skills', 'primary', { icon: Codicon.search, className: 'skill-find' });
	const chooseFolder = accButton('Choose Folder', 'secondary', { icon: Codicon.folderOpened, className: 'skill-choose-folder' });
	const place = $('div.skill-add-place');
	const note = $('div.skill-add-note', { role: 'status' });
	const add = accButton('Add', 'primary', { className: 'skill-add' });
	const cancel = accButton('Close', 'secondary');
	let found: ISkillsFound | undefined;
	let ticked = new Set<string>();
	/** The newest search or Add: what an earlier one brings is not shown. */
	let turn = 0;
	let isOpen = true;

	const message = (text: string, kind: 'info' | 'busy' | 'error') => {
		clearNode(place);
		const box = append(place, $('div.skill-add-message', { 'data-state': kind }, icon(kind === 'busy' ? ThemeIcon.modify(Codicon.loading, 'spin') : kind === 'error' ? Codicon.error : Codicon.info), $('span.skill-add-message-text', undefined, text)));
		if (kind === 'error') {
			const copy = append(box, copyIconButton('acc-icon-btn', 'Copy the whole message'));
			copy.onclick = () => clipboard.writeText(text).then(() => showCopied(copy), () => showCopied(copy, false));
		}
	};
	const paintAdd = () => {
		add.disabled = !ticked.size;
		add.lastElementChild!.textContent = ticked.size ? `Add ${countText(ticked.size, 'Skill')}` : 'Add';
	};
	const isInstalled = (s: IFoundSkill) => skills.skills.some(r => isSameSkillSource(r.source, s.source) && (r.source.kind === 'folder' || (s.source.kind === 'github' && r.source.commit === s.source.commit)));

	const drawList = (top = 0) => {
		clearNode(place);
		const list = append(place, $('div.skill-add-list', { role: 'group', 'aria-label': 'Skills found' }));
		let first: HTMLElement | undefined;
		for (const s of found!.skills) {
			const about = describeSkill(s, found!.license);
			const scripts = s.files.filter(f => f.script).length;
			const installed = isInstalled(s);
			const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-skill': about.name });
			box.checked = ticked.has(s.path);
			first ??= box.checked ? box : undefined;
			box.onchange = () => { ticked[box.checked ? 'add' : 'delete'](s.path); paintAdd(); };
			const older = !installed && skills.skills.some(r => isSameSkillSource(r.source, s.source));
			append(list, $('div.skill-add-row', undefined,
				$('label.skill-add-pick', undefined, box, $('span.skill-add-words', undefined,
					$('span.skill-name', undefined, skillTitle(about), ...(installed ? [$('span.skill-badge', undefined, 'Installed')] : older ? [$('span.skill-badge', undefined, 'Other version installed')] : [])),
					$('span.skill-about', { title: about.description }, about.description || 'No description'),
					$('span.skill-facts', undefined, [licenseText(about), countText(scripts, 'script'), countText(s.files.length, 'file')].join(' \u00b7 ')),
					...(about.notes ?? []).map(n => $('span.skill-facts', undefined, n)))),
				accLink('View Files', () => drawFiles(s, list.scrollTop))));
		}
		list.scrollTop = top;
		if (!top) {
			first?.scrollIntoView({ block: 'nearest' });
		}
	};
	const drawFiles = (s: IFoundSkill, top: number) => {
		clearNode(place);
		const text = $('pre.skill-file-text');
		const names = $('div.skill-file-names');
		append(place, $('div.skill-files-page', undefined,
			$('div.skill-files-head', undefined, accLink('Back to the list', () => drawList(top)), $('span', undefined, `${describeSkill(s).name}: ${countText(s.files.length, 'file')}`)),
			$('div.skill-files-body', undefined, names, text)));
		const buttons = new Map<string, HTMLElement>();
		let open = '';
		const show = async (path: string) => {
			open = path;
			buttons.forEach((b, name) => b.setAttribute('aria-pressed', String(name === path)));
			let shown: string;
			try {
				const value = (await files.readFile(URI.joinPath(URI.file(s.folder), path), { limits: { size: 20 * 1024 * 1024 } })).value;
				shown = value.slice(0, Math.min(8000, value.byteLength)).buffer.includes(0) ? 'This is not a text file.' : value.toString();
			} catch (err) {
				shown = `This file could not be read. Original error: ${err instanceof Error ? err.message : String(err)}`;
			}
			if (open === path) {
				text.textContent = shown.length > PREVIEW_CHARS ? `${shown.slice(0, PREVIEW_CHARS)}\n\n(only the beginning is shown)` : shown;
				text.scrollTop = 0;
			}
		};
		for (const f of s.files) {
			const b = append(names, $<HTMLButtonElement>('button.skill-file-name', { type: 'button', title: f.path, 'data-file': f.path, 'aria-pressed': 'false' }, icon(f.script ? Codicon.terminal : Codicon.file), $('span', undefined, f.path)));
			buttons.set(f.path, b);
			b.onclick = () => show(f.path);
		}
		void show('SKILL.md');
	};

	const forget = () => {
		if (found) {
			void skills.drop(found.stage);
		}
		found = undefined;
		ticked = new Set();
		paintAdd();
	};
	const search = async () => {
		const parsed = skills.parse(address.value);
		const mine = ++turn;
		forget();
		note.textContent = '';
		if (typeof parsed === 'string') {
			message(parsed, 'error');
			return;
		}
		message(parsed.kind === 'github' ? `Downloading github.com/${parsed.owner}/${parsed.repo} to look for skills. Nothing of it is run.` : `Looking for skills in ${parsed.path}`, 'busy');
		try {
			const result = await skills.look(parsed);
			if (mine !== turn || !isOpen) {
				void skills.drop(result.stage);
				return;
			}
			found = result;
			const wanted = parsed.kind === 'github' && parsed.skill ? skillFolderName(parsed.skill) : undefined;
			ticked = new Set(result.skills.filter(s => !isInstalled(s) && (result.skills.length === 1 || (!!wanted && [describeSkill(s).name, s.path.split('/').pop()!].some(n => skillFolderName(n) === wanted)))).map(s => s.path));
			note.textContent = [`${countText(result.skills.length, 'skill')} found.`, ...result.leftOut].join(' ');
			note.title = result.leftOut.join('\n');
			drawList();
			paintAdd();
		} catch (err) {
			if (mine === turn) {
				message(err instanceof Error ? err.message : String(err), 'error');
			}
		}
	};
	find.onclick = search;
	address.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); void search(); } };
	chooseFolder.onclick = async () => {
		const picked = await fileDialogs.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: 'Choose a Folder with Skills' });
		if (picked?.[0]) {
			address.value = picked[0].fsPath;
			await search();
		}
	};
	message('Skills are folders with instructions (SKILL.md), files and scripts for an AI. Type an address and press Find Skills.\n\nAn address can be a GitHub repository, a folder in it, owner/repo, a line like "npx skills add owner/repo" (the command is not run) or a folder on this computer.', 'info');
	paintAdd();

	const body = $('div.skill-add-body', undefined, $('div.db-row', undefined, address, find, chooseFolder), place, note);
	return new Promise<void>(done => {
		const { element } = accDialogFrame({ icon: SKILLS_ICON, title: 'Add Skills', className: 'skill-add-dialog', body, footerStart: [$('span.skill-add-hint', undefined, 'Adding only downloads the files. The AI uses a skill when you pick it in a chat or a card.')], footerEnd: [cancel, add], onClose: () => close() });
		const overlay = $('div.skill-dialog-overlay', undefined, element);
		overlayHostOf(mainWindow).appendChild(overlay);
		const close = closeOnEscapeAndOutsideClick(overlay, overlay, () => {
			isOpen = false;
			forget();
			overlay.remove();
			done();
		});
		cancel.onclick = close;
		add.onclick = async () => {
			if (!found || !ticked.size) {
				return;
			}
			const mine = ++turn;
			add.disabled = true;
			try {
				await skills.install(found, [...ticked]);
				if (isOpen && mine === turn) {
					close();
				}
			} catch (err) {
				if (isOpen && mine === turn) {
					message(err instanceof Error ? err.message : String(err), 'error');
				}
			}
		};
		address.focus();
	});
}
