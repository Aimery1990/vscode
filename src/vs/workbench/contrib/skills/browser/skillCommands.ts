/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/skills.css';
import { $, addDisposableListener, append, clearNode } from '../../../../base/browser/dom.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ISkillPickHost, pickSkills, SKILLS_ICON } from './skillPicker.js';

const MAX_SHOWN = 8;

interface ICommandRow {
	readonly id: string;
	readonly about: string;
	run(): void;
}

/**
 * CI-210: `/` at the start of an empty message: "/skills" and the installed skills, above the input box. Up and Down
 * choose, Enter or Tab takes, Escape closes. It lies over the chat: nothing moves.
 */
export class SkillCommandMenu extends Disposable {
	private readonly box: HTMLElement;
	private rows: ICommandRow[] = [];
	private chosen = 0;
	private closedFor: string | undefined;

	constructor(private readonly input: HTMLTextAreaElement, parent: HTMLElement, private readonly host: ISkillPickHost, private readonly openPicker: () => void) {
		super();
		this.box = append(parent, $('div.skill-commands', { role: 'listbox', 'aria-label': 'Skills' }));
		this.box.style.display = 'none';
		this._register(addDisposableListener(input, 'input', () => this.refresh()));
		this._register(addDisposableListener(input, 'focus', () => this.refresh()));
		this._register(addDisposableListener(input, 'blur', () => this.hide()));
		this._register(host.service.onDidChange(() => { if (this.isOpen) { this.refresh(); } }));
		// (a click must not take the focus from the input box)
		this._register(addDisposableListener(this.box, 'mousedown', e => e.preventDefault()));
	}

	get isOpen(): boolean {
		return this.box.style.display !== 'none';
	}

	/** Whether the key was for the menu. */
	onKey(e: KeyboardEvent): boolean {
		if (!this.isOpen || e.isComposing || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey) {
			return false;
		}
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			this.chosen = (this.chosen + (e.key === 'ArrowDown' ? 1 : -1) + this.rows.length) % this.rows.length;
			this.mark();
		} else if (e.key === 'Enter' || e.key === 'Tab') {
			this.take(this.rows[this.chosen]);
		} else if (e.key === 'Escape') {
			this.closedFor = this.input.value;
			this.hide();
		} else {
			return false;
		}
		e.preventDefault();
		return true;
	}

	private hide(): void {
		this.box.style.display = 'none';
	}

	private refresh(): void {
		const typed = this.input.value;
		if (typed !== this.closedFor) {
			this.closedFor = undefined;
		}
		const m = /^\/([\w.-]*)$/.exec(typed);
		// (/mcp is a command of its own)
		if (!m || m[1] === 'mcp' || this.closedFor !== undefined) {
			this.hide();
			return;
		}
		void this.host.service.whenLoaded();
		const wanted = m[1].toLowerCase();
		const all: ICommandRow[] = [
			{ id: 'skills', about: 'Choose the skills for this chat', run: () => this.openPicker() },
			...this.host.service.skills.map(s => ({ id: s.id, about: s.description, run: () => { void pickSkills(this.host, [s]).finally(() => this.input.focus()); } }))
		];
		const starts = all.filter(r => r.id.startsWith(wanted));
		const before = this.rows[this.chosen]?.id;
		this.rows = [...starts, ...all.filter(r => !starts.includes(r) && r.id.includes(wanted))];
		if (!this.rows.length) {
			this.hide();
			return;
		}
		this.chosen = this.isOpen ? Math.max(0, this.rows.findIndex(r => r.id === before)) : 0;
		if (starts.length && !this.rows[this.chosen].id.startsWith(wanted)) {
			this.chosen = 0;
		}
		clearNode(this.box);
		for (const row of this.rows) {
			const el = append(this.box, $('div.skill-command', { role: 'option', 'data-command': row.id, title: row.about },
				$(`span${ThemeIcon.asCSSSelector(SKILLS_ICON)}`, { 'aria-hidden': 'true' }), $('span.skill-command-name', undefined, `/${row.id}`), $('span.skill-command-about', undefined, row.about)));
			el.onclick = () => this.take(row);
		}
		this.box.style.maxHeight = `${MAX_SHOWN * 26 + 8}px`;
		this.box.style.display = '';
		this.mark();
	}

	private mark(): void {
		this.rows.forEach((_, i) => {
			const el = this.box.children[i];
			el.classList.toggle('chosen', i === this.chosen);
			el.setAttribute('aria-selected', String(i === this.chosen));
		});
		this.box.children[this.chosen]?.scrollIntoView({ block: 'nearest' });
	}

	private take(row: ICommandRow): void {
		this.input.value = '';
		this.input.dispatchEvent(new Event('input', { bubbles: true }));
		this.hide();
		row.run();
	}
}
