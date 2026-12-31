/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IContextKeyService } from '../../../../platform/contextkey/common/contextkey.js';
import { IContextMenuService } from '../../../../platform/contextview/browser/contextView.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IHoverService } from '../../../../platform/hover/browser/hover.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { IKeybindingService } from '../../../../platform/keybinding/common/keybinding.js';
import { IOpenerService } from '../../../../platform/opener/common/opener.js';
import { ISkillFile, ISkillRecord, skillSourceText, skillVersionText } from '../../../../platform/skills/common/skills.js';
import { IThemeService } from '../../../../platform/theme/common/themeService.js';
import { IViewPaneOptions, ViewPane } from '../../../browser/parts/views/viewPane.js';
import { IViewDescriptorService } from '../../../common/views.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { accButton } from '../../customModules/browser/componentCardStyles.js';
import { drawKeeping } from '../../workspacesExplorer/browser/keepBoard.js';
import { licenseText, skillTitle } from '../common/skillText.js';
import { ISkillsService, ISkillUpdate } from '../common/skillsService.js';
import { countText, showAddSkillsDialog } from './addSkillsDialog.js';

const icon = (id: ThemeIcon) => $(`span${ThemeIcon.asCSSSelector(id)}`, { 'aria-hidden': 'true' });

/** What a card of the view shows besides the skill. */
interface ICardState {
	files?: readonly ISkillFile[];
	/** The line at the bottom: what the last button did. */
	said?: { readonly text: string; readonly kind: 'info' | 'busy' | 'error' };
	update?: ISkillUpdate;
}

/** CI-210 (ANYAG-1302): the "Skills" view: [Add Skills] and one card per installed skill. */
export class SkillsView extends ViewPane {
	private list: HTMLElement | undefined;
	private readonly states = new Map<string, ICardState>();

	constructor(
		options: IViewPaneOptions,
		@IKeybindingService keybindingService: IKeybindingService,
		@IContextMenuService contextMenuService: IContextMenuService,
		@IConfigurationService configurationService: IConfigurationService,
		@IContextKeyService contextKeyService: IContextKeyService,
		@IViewDescriptorService viewDescriptorService: IViewDescriptorService,
		@IInstantiationService instantiationService: IInstantiationService,
		@IOpenerService openerService: IOpenerService,
		@IThemeService themeService: IThemeService,
		@IHoverService hoverService: IHoverService,
		@ISkillsService private readonly skillsService: ISkillsService,
		@IEditorService private readonly editorService: IEditorService,
		@IDialogService private readonly dialogService: IDialogService,
	) {
		super(options, keybindingService, contextMenuService, configurationService, contextKeyService, viewDescriptorService, instantiationService, openerService, themeService, hoverService);
		this._register(skillsService.onDidChange(() => this.draw()));
	}

	protected override renderBody(container: HTMLElement): void {
		super.renderBody(container);
		const add = accButton('Add Skills', 'primary', { icon: Codicon.add, className: 'skills-add-button' });
		add.onclick = () => showAddSkillsDialog(this.instantiationService);
		this.list = $('div.skills-list', { role: 'list' });
		append(container, $('div.skills-view', { role: 'region', 'aria-label': 'Skills' }, add, this.list));
		this.draw();
		void this.skillsService.whenLoaded().then(() => this.draw());
	}

	/** Only what is different changes on the page. */
	private draw(): void {
		if (this.list) {
			drawKeeping(this.list, next => this.drawList(next));
		}
	}

	private drawList(list: HTMLElement): void {
		const { skills, problem } = this.skillsService;
		if (problem) {
			append(list, $('div.skills-empty.error', undefined, problem));
		} else if (!skills.length) {
			append(list, $('div.skills-empty', undefined, 'No skill is installed yet. A skill teaches the AI a way of working: instructions, files and scripts. Add one from GitHub or from a folder, then pick it in a chat (type /skills) or in the Skills row of an AI Agent card.'));
		}
		for (const s of skills) {
			append(list, this.card(s));
		}
	}

	private stateOf(id: string): ICardState {
		let s = this.states.get(id);
		if (!s) {
			this.states.set(id, s = {});
		}
		return s;
	}

	private card(s: ISkillRecord): HTMLElement {
		const state = this.stateOf(s.id);
		const button = (label: string, run: () => Promise<void> | void) => {
			const b = accButton(label, 'secondary', { small: true });
			b.disabled = state.said?.kind === 'busy';
			b.onclick = () => { void run(); };
			return b;
		};
		const card = $('div.skill-card', { role: 'listitem', 'data-skill': s.id },
			$('div.skill-name', undefined, skillTitle(s), ...(s.id !== skillTitle(s) ? [$('span.skill-id', undefined, `/${s.id}`)] : [])),
			$('div.skill-about', { title: s.description }, s.description || 'No description'),
			$('div.skill-facts', undefined, `${skillSourceText(s.source)} \u00b7 ${licenseText(s)}`),
			$('div.skill-facts', undefined, `Added ${s.addedAt.slice(0, 10)} \u00b7 ${countText(s.scripts, 'script')}`),
			$('div.skill-buttons', undefined,
				button(state.files ? 'Hide' : 'View', () => this.view(s, state)),
				button('Check for update', () => this.check(s, state)),
				button('Remove', () => this.remove(s, state))));
		if (s.allowed?.always) {
			append(card, $('div.skill-allowed', undefined, $('span.skill-facts', undefined, 'Always allowed: any chat or card may use it without a question.'), button('Ask Again', () => this.skillsService.allow([{ id: s.id, allow: false }]))));
		}
		if (state.said) {
			append(card, $('div.skill-said', { 'data-state': state.said.kind, role: 'status' }, state.said.text));
		}
		if (state.update) {
			append(card, this.updatePart(s, state, state.update));
		}
		if (state.files) {
			append(card, this.details(s, state.files));
		}
		return card;
	}

	private details(s: ISkillRecord, files: readonly ISkillFile[]): HTMLElement {
		const facts = [
			`Version: ${s.source.kind === 'github' ? `${s.source.commit}${s.source.ref ? ` (${s.source.ref})` : ''}` : skillVersionText(s.source, s.addedAt)}`,
			...(s.compatibility ? [`Needs: ${s.compatibility}`] : []),
			...Object.entries(s.metadata ?? {}).map(([k, v]) => `${k}: ${v}`),
			...(s.notes ?? [])
		];
		return $('div.skill-details', undefined,
			...facts.map(f => $('div.skill-facts', undefined, f)),
			...files.map(f => this.fileButton(f.path, f.script ? Codicon.terminal : Codicon.file, () => this.editorService.openEditor({ resource: this.fileOf(s, f.path), options: { pinned: false } }))));
	}

	private fileOf(s: ISkillRecord, path: string): URI {
		return URI.joinPath(this.skillsService.folderOf(s.id), path);
	}

	private fileButton(path: string, symbol: ThemeIcon, open: () => unknown, said?: string): HTMLElement {
		const b = $<HTMLButtonElement>('button.skill-file-name', { type: 'button', title: `Open ${path}`, 'data-file': path }, icon(symbol), $('span', undefined, path), ...(said ? [$('span.skill-file-said', undefined, said)] : []));
		b.onclick = () => { open(); };
		return b;
	}

	private updatePart(s: ISkillRecord, state: ICardState, update: ISkillUpdate): HTMLElement {
		const end = async (work?: () => Promise<void>) => {
			state.update = undefined;
			if (work) {
				await this.doing(state, 'Updating...', async () => { await work(); return 'Updated.'; });
				if (state.files) {
					state.files = await this.skillsService.files(s.id).catch(() => undefined);
				}
			} else {
				state.said = undefined;
				void this.skillsService.drop(update.stage);
			}
			this.draw();
		};
		const now = accButton('Update', 'primary', { small: true });
		now.onclick = () => end(() => this.skillsService.update(s.id, update));
		const later = accButton('Keep This Version', 'secondary', { small: true });
		later.onclick = () => end();
		return $('div.skill-details.skill-update', undefined,
			$('div.skill-facts', undefined, 'Click a file to see what is different.'),
			...update.changes.map(c => this.fileButton(c.path, c.change === 'added' ? Codicon.diffAdded : c.change === 'removed' ? Codicon.diffRemoved : Codicon.diffModified, () => {
				const there = URI.joinPath(URI.file(update.found.folder), c.path);
				return c.change === 'changed'
					? this.editorService.openEditor({ original: { resource: this.fileOf(s, c.path) }, modified: { resource: there }, label: `${s.name}/${c.path}: installed and new` })
					: this.editorService.openEditor({ resource: c.change === 'added' ? there : this.fileOf(s, c.path) });
			}, c.change)),
			$('div.skill-buttons', undefined, now, later));
	}

	private async view(s: ISkillRecord, state: ICardState): Promise<void> {
		if (state.files) {
			state.files = undefined;
		} else {
			try {
				state.files = await this.skillsService.files(s.id);
			} catch (err) {
				state.said = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
			}
		}
		this.draw();
	}

	private async check(s: ISkillRecord, state: ICardState): Promise<void> {
		if (state.update) {
			void this.skillsService.drop(state.update.stage);
			state.update = undefined;
		}
		await this.doing(state, 'Looking for a newer version...', async () => {
			state.update = await this.skillsService.checkForUpdate(s.id);
			return state.update ? `A newer version is there: ${countText(state.update.changes.length, 'file')} different. Nothing was replaced yet.`
				: s.source.kind === 'github' && !s.source.ref ? 'You added a fixed version of this skill, so it has no updates.' : 'This is the newest version.';
		});
	}

	private async remove(s: ISkillRecord, state: ICardState): Promise<void> {
		const { confirmed } = await this.dialogService.confirm({
			message: `Remove the skill ${skillTitle(s)}?`,
			detail: 'Its downloaded files are deleted from this computer. A card that uses it does not start until you add the skill again or take it out of the card.',
			primaryButton: 'Remove'
		});
		if (confirmed) {
			await this.doing(state, 'Removing...', async () => { await this.skillsService.remove(s.id); this.states.delete(s.id); return ''; });
		}
	}

	private async doing(state: ICardState, busy: string, work: () => Promise<string>): Promise<void> {
		state.said = { kind: 'busy', text: busy };
		this.draw();
		try {
			const text = await work();
			state.said = text ? { kind: 'info', text } : undefined;
		} catch (err) {
			state.said = { kind: 'error', text: err instanceof Error ? err.message : String(err) };
		}
		this.draw();
	}
}
