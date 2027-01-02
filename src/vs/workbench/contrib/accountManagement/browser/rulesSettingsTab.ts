/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSettings.css';
import './media/rulesSettings.css';
import { $, append } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { Disposable, toDisposable } from '../../../../base/common/lifecycle.js';
import { generateUuid } from '../../../../base/common/uuid.js';
import { localize } from '../../../../nls.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { ILayoutService } from '../../../../platform/layout/browser/layoutService.js';
import { IWebRulesService } from '../../aiAgent/browser/webRulesService.js';
import { WEB_RISK_IDS, WebRisk } from '../../aiAgent/common/webRisk.js';
import { IWebRule, IWebRulesState, readRuleSite, WEB_RULE_SECRETS_WORDS, WEB_RULE_WORDS, WEB_RULES_AGREEMENT, WEB_RULES_AGREEMENT_VERSION } from '../../aiAgent/common/webRules.js';
import { accButton, accField, accIconButton, accPill, accToggle } from '../../customModules/browser/componentCardStyles.js';

const SHOWN: readonly WebRisk[] = ['pay_or_order', 'send', 'publish', 'delete', 'change_account'];

/** CI-351: Settings > Rules. The first kind: what the AI may do on which web site without a question. */
export class RulesSettingsTab extends Disposable {

	private readonly agreement = $('section.aas-section.rules-agreement');
	private readonly list = $('div.aas-list.rules-list');
	private readonly uses = $('section.aas-section.rules-uses');
	private readonly form = $('div.rules-form-area');
	private readonly addButton = accButton(localize('rulesTab.add', "Add rule"), 'primary', { icon: Codicon.add, small: true });
	private state: IWebRulesState = { rules: [], uses: [] };
	private shown = '';

	constructor(
		@IWebRulesService private readonly rules: IWebRulesService,
		@IDialogService private readonly dialogs: IDialogService,
		@ILayoutService private readonly layout: ILayoutService,
	) {
		super();
	}

	async render(page: HTMLElement): Promise<void> {
		// (questions of the workbench come in front of Settings, as on the page of the MCP servers)
		const workbench = this.layout.activeContainer;
		workbench.classList.add('anyagent-mcp-tab-open');
		this._register(toDisposable(() => workbench.classList.remove('anyagent-mcp-tab-open')));
		this.addButton.onclick = () => this.edit(undefined);
		append(page,
			$('div.aas-page-header', undefined, $('div.aas-page-heading', undefined,
				$('h2.aas-page-title', undefined, localize('rulesTab.title', "Rules")),
				$('p.aas-page-subtitle', undefined, localize('rulesTab.subtitle', "What the AI (Agent Central and AI Agent cards) may do without asking you.")))),
			$('section.aas-section', undefined,
				$('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('rulesTab.web', "AI on web pages")), $('div.aas-section-aside', undefined, this.addButton)),
				$('p.aas-desc', undefined, localize('rulesTab.webText', "The AI opens pages, reads, clicks and types without asking. It asks before it pays, sends, publishes, deletes or changes an account, and you type passwords yourself. Add a rule for a website where it does these things by itself."))),
			this.agreement, this.form, this.list, this.uses);
		await this.refresh();
		this._register(this.rules.onDidChange(() => { void this.refresh(); }));
	}

	private async refresh(): Promise<void> {
		let state: IWebRulesState;
		try {
			state = await this.rules.read();
		} catch (err) {
			this.list.replaceChildren($('div.aas-desc.rules-error', { role: 'alert' }, localize('rulesTab.unreadable', "The rules could not be read from the secure storage of this computer, so none of them counts now."), $('pre', undefined, err instanceof Error ? err.message : String(err))));
			return;
		}
		// (only what is different is drawn again)
		const now = JSON.stringify(state);
		if (this._store.isDisposed || now === this.shown) {
			return;
		}
		this.shown = now;
		this.state = state;
		this.drawAgreement();
		this.drawList();
		this.drawUses();
	}

	private get isAgreed(): boolean {
		return this.state.agreed?.version === WEB_RULES_AGREEMENT_VERSION;
	}

	private drawAgreement(): void {
		const box = $<HTMLInputElement>('input.rules-agree', { type: 'checkbox' });
		box.checked = this.isAgreed;
		box.onchange = async () => {
			try { await this.rules.agree(box.checked); } catch (err) { await this.dialogs.error(localize('rulesTab.agreeFailed', "Your answer could not be saved."), err instanceof Error ? err.message : String(err)); }
			this.shown = '';
			await this.refresh();
		};
		this.agreement.replaceChildren($(`div.aas-card${this.isAgreed ? '' : '.aas-card-highlight'}`, undefined,
			$('div.aas-title-line', undefined, $('span.aas-name.aas-name-sm', undefined, localize('rulesTab.agreement', "User agreement")),
				this.isAgreed ? accPill(localize('rulesTab.agreedOn', "Accepted {0}", when(this.state.agreed!.at)), 'success') : accPill(localize('rulesTab.notAgreed', "Rules do not work until you agree"), 'warning')),
			$('ol.rules-agreement-text', undefined, ...WEB_RULES_AGREEMENT.map(t => $('li', undefined, t))),
			$('label.aas-check.rules-agree-row', undefined, box, $('span', undefined, localize('rulesTab.agree', "I have read this and agree")))));
	}

	private drawList(): void {
		if (!this.state.rules.length) {
			this.list.replaceChildren($('div.aas-desc.rules-empty', undefined, localize('rulesTab.none', "No rules yet.")));
			return;
		}
		this.list.replaceChildren(...this.state.rules.map(rule => {
			const toggle = accToggle({ checked: rule.on, ariaLabel: localize('rulesTab.on', "Rule for {0}", rule.site), onChange: on => { void this.store({ ...rule, on }); } });
			const edit = accButton(localize('rulesTab.edit', "Edit"), 'secondary', { small: true });
			edit.onclick = () => this.edit(rule);
			const remove = accButton(localize('rulesTab.delete', "Delete"), 'secondary', { small: true, className: 'aas-btn-danger' });
			remove.onclick = async () => {
				const { confirmed } = await this.dialogs.confirm({ message: localize('rulesTab.deleteAsk', "Delete the rule for {0}?", rule.site), detail: rule.values.length ? localize('rulesTab.deleteValues', "The values saved with it are deleted too.") : undefined, primaryButton: localize('rulesTab.delete', "Delete") });
				if (confirmed) {
					await this.rules.remove(rule.id);
				}
			};
			const words = [...SHOWN.filter(k => rule.may.includes(k)).map(k => WEB_RULE_WORDS[k]), ...(rule.secrets ? [WEB_RULE_SECRETS_WORDS] : [])];
			return $('div.aas-row.rules-row', { 'data-site': rule.site }, $('div.aas-row-lead', undefined, renderIcon(Codicon.globe)),
				$('div.aas-row-main', undefined, $('div.aas-title-line', undefined, $('span.aas-name.aas-name-sm', undefined, rule.site)), $('div.aas-desc', undefined, `${words.join(' · ')}${rule.values.length ? `\n${localize('rulesTab.saved', "Saved: {0}", rule.values.map(v => v.name).join(', '))}` : ''}`)),
				$('div.aas-row-actions', undefined, toggle.element, edit, remove));
		}));
	}

	private drawUses(): void {
		if (!this.state.uses.length) {
			this.uses.replaceChildren();
			return;
		}
		this.uses.replaceChildren($('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('rulesTab.uses', "Done without asking, because of your rules"))),
			$('div.rules-uses-list', undefined, ...this.state.uses.map(u => $('div.rules-use', undefined, $('span.rules-use-at', undefined, when(u.at)), $('span.rules-use-site', undefined, u.site), $('span.rules-use-what', undefined, u.what)))));
	}

	private async store(rule: IWebRule): Promise<boolean> {
		try {
			await this.rules.save(rule);
			return true;
		} catch (err) {
			await this.dialogs.error(localize('rulesTab.saveFailed', "The rule could not be saved."), err instanceof Error ? err.message : String(err));
			this.shown = '';
			await this.refresh();
			return false;
		}
	}

	private edit(rule: IWebRule | undefined): void {
		const site = $<HTMLInputElement>('input.acc-input.rules-site', { type: 'text', placeholder: 'shop.com', spellcheck: 'false', 'aria-label': localize('rulesTab.site', "Website or page") });
		site.value = rule?.site ?? '';
		const problem = $('div.rules-error', { role: 'alert' });
		const tick = (words: string, id: string, checked: boolean) => {
			const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-may': id });
			box.checked = checked;
			return { box, element: $('label.aas-check', undefined, box, $('span', undefined, words)) };
		};
		const may = SHOWN.map(k => ({ k, ...tick(WEB_RULE_WORDS[k], k, rule?.may.includes(k) ?? false) }));
		const secrets = tick(WEB_RULE_SECRETS_WORDS, 'secrets', rule?.secrets ?? false);
		const all = accButton(localize('rulesTab.all', "Tick all"), 'secondary', { small: true, className: 'rules-all' });

		const values: { readonly name: HTMLInputElement; readonly value: HTMLInputElement; readonly old: string; readonly element: HTMLElement }[] = [];
		const rows = $('div.rules-values');
		const addValue = (name = '', old = '') => {
			const n = $<HTMLInputElement>('input.acc-input.rules-value-name', { type: 'text', placeholder: localize('rulesTab.valueName', "Name, e.g. Password"), 'aria-label': localize('rulesTab.valueNameLabel', "Name of the value") });
			const v = $<HTMLInputElement>('input.acc-input.rules-value', { type: 'password', autocomplete: 'off', placeholder: old ? localize('rulesTab.keep', "Saved. Type to replace it") : localize('rulesTab.value', "Value"), 'aria-label': localize('rulesTab.valueLabel', "Value") });
			n.value = name;
			const remove = accIconButton(Codicon.trash, localize('rulesTab.removeValue', "Remove this value"));
			const row = { name: n, value: v, old, element: $('div.rules-value-row', undefined, n, v, remove) };
			remove.onclick = () => { values.splice(values.indexOf(row), 1); row.element.remove(); };
			values.push(row);
			append(rows, row.element);
			return n;
		};
		rule?.values.forEach(v => addValue(v.name, v.value));
		const add = accButton(localize('rulesTab.addValue', "Add value"), 'secondary', { icon: Codicon.add, small: true, className: 'rules-add-value' });
		add.onclick = () => addValue().focus();
		const saved = $('div.rules-saved', undefined,
			$('div.aas-desc', undefined, localize('rulesTab.savedText', "Values AnyAgent fills in for the AI, such as a user name, a password or a card number. They are encrypted on this computer and are not shown again. Without them the AI types codes it reads or that you tell it, and asks you for the rest.")), rows, add);
		const sync = () => { saved.style.display = secrets.box.checked ? '' : 'none'; };
		secrets.box.onchange = sync;
		sync();
		all.onclick = () => { [...may, secrets].forEach(t => { t.box.checked = true; }); sync(); };

		const save = accButton(rule ? localize('rulesTab.save', "Save") : localize('rulesTab.add', "Add rule"), 'primary', { small: true, className: 'rules-save' });
		const cancel = accButton(localize('rulesTab.cancel', "Cancel"), 'secondary', { small: true });
		const close = () => { this.form.replaceChildren(); this.addButton.disabled = false; };
		cancel.onclick = close;
		save.onclick = async () => {
			const read = readRuleSite(site.value), filled = values.map(v => ({ name: v.name.value.replace(/[{}]/g, '').trim(), value: v.value.value || v.old })).filter(v => v.name || v.value);
			const chosen = WEB_RISK_IDS.filter(k => may.some(m => m.k === k && m.box.checked));
			const error = 'error' in read ? read.error
				: this.state.rules.some(r => r.site === read.site && r.id !== rule?.id) ? localize('rulesTab.twice', "There is already a rule for {0}. Edit that one.", read.site)
					: !chosen.length && !secrets.box.checked ? localize('rulesTab.nothing', "Tick at least one thing the AI may do.")
						: secrets.box.checked && filled.some(v => !v.name || !v.value) ? localize('rulesTab.half', "Every saved value needs a name and a value.")
							: secrets.box.checked && new Set(filled.map(v => v.name.toLowerCase())).size < filled.length ? localize('rulesTab.sameName', "Two saved values have the same name.") : '';
			problem.textContent = error;
			if (error || 'error' in read) {
				return;
			}
			if (await this.store({ id: rule?.id ?? generateUuid(), site: read.site, on: rule?.on ?? true, may: chosen, secrets: secrets.box.checked, values: secrets.box.checked ? filled : [] })) {
				close();
			}
		};
		this.form.oninput = () => { problem.textContent = ''; };
		all.addEventListener('click', () => { problem.textContent = ''; });
		this.addButton.disabled = true;
		this.form.replaceChildren($('div.aas-card.rules-form', undefined,
			accField(localize('rulesTab.site', "Website or page"), site),
			$('div.aas-desc', undefined, localize('rulesTab.siteText', "shop.com also covers www.shop.com. shop.com/orders covers only the pages below that address. A payment page of another company needs a rule of its own.")),
			$('div.rules-may', undefined, $('div.rules-may-title', undefined, $('span', undefined, localize('rulesTab.may', "The AI may do this without asking")), all), ...may.map(m => m.element), secrets.element),
			saved, problem, $('div.rules-form-actions', undefined, save, cancel)));
		site.focus();
		this.form.scrollIntoView({ block: 'nearest' });
	}
}

function when(ms: number): string {
	const d = new Date(ms), pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
