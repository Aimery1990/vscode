/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { $, append } from '../../../../base/browser/dom.js';
import { renderIcon } from '../../../../base/browser/ui/iconLabel/iconLabels.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { INotificationService } from '../../../../platform/notification/common/notification.js';
import { IAgentPermissionsService } from '../../aiAgent/browser/agentPermissionsService.js';
import { renderIdentityCheck } from '../../aiAgent/browser/identityCheckView.js';
import { BUILT_IN_PROTECTED, grantLengthWords, grantScopeWords, IAgentGrant, MASKED_LOCATION, projectGrantWords, PROTECTED_WAIT_DEFAULT_SECONDS, PROTECTED_WAIT_SETTING } from '../../aiAgent/common/agentProtection.js';
import { FOLDER_ACCESS_EXPLAINED, folderAccessSelect } from '../../aiAgent/browser/folderAccessSelect.js';
import { CENTRAL_ALSO_ALLOWED_SETTING, CENTRAL_CODING_FOLDERS_SETTING, CENTRAL_CODING_SETTING, CENTRAL_READ_ONLY_FOLDERS_SETTING, CENTRAL_SSH_SETTING, CENTRAL_WEB_SETTING, centralAlsoAllowedOf, centralAlsoAllowedWords, centralModeOf } from '../../aiAgent/common/agentCentralSettings.js';
import { renderAccessPanel } from '../../aiAgent/browser/accessPanel.js';
import { RISK_KIND_WORDS } from '../../aiAgent/common/commandKind.js';
import { PIN_RECOVERY_TEXT } from '../../aiAgent/common/identityPin.js';
import { accButton, accPill } from '../../customModules/browser/componentCardStyles.js';

/*
 * CI-216 (ANYAG-0927): the access rules in Settings > Workspace Permissions:
 * 1. What each command kind does (read-only / change / high risk).
 * 2. Agent Central: "Allow all for Agent Central" (moved here from the permission request), and its folders: "Can change" /
 *    "Read only" (CI-276).
 * 3. Project grants (shared by Agent Central and every AI Agent card), with Revoke; a project folder that is gone shows
 *    "Project not found" with Clean up.
 * 4. Protected locations: only "N protected locations" and masked rows (••••••); Show needs the identity check and
 *    masks them again after 20 seconds; Add (typed path or Choose...) for all projects or one project; Remove.
 * 5. Granted access on protected locations (masked until verified), with Revoke.
 * 6. The identity check: set or change the PIN (the old PIN is needed), Touch ID, how a forgotten PIN is reset; the
 *    private access log after the check.
 */

/** How long Show keeps the plain paths visible. */
const SHOW_FOR_MS = 20_000;

export interface IAgentPermissionsSettingsDeps {
	readonly permissions: IAgentPermissionsService;
	readonly configuration: IConfigurationService;
	readonly fileDialog: IFileDialogService;
	readonly notifications: INotificationService;
	/** CI-217: the codes of the AnyAgent workspaces ("Allow in a workspace…"). */
	readonly workspaces?: () => Promise<string[]>;
	/** CI-276: the folders Agent Central may use, and those of them it may only read. */
	readonly centralFolders?: () => { readonly allowed: readonly string[]; readonly readOnly: readonly string[] };
	/** Draws the page again (after a change). */
	readonly redraw: () => void;
}

function button(label: string, kind: 'primary' | 'secondary' | 'danger', cls: string, icon?: ThemeIcon, title?: string): HTMLButtonElement {
	const b = accButton(label, kind === 'primary' ? 'primary' : 'secondary', { icon, small: true, className: `${cls}${kind === 'danger' ? ' aas-btn-danger' : ''}` });
	if (title) {
		b.title = title;
	}
	return b;
}

function section(parent: HTMLElement, title: string, cls: string, ...aside: HTMLElement[]): HTMLElement {
	const sec = append(parent, $(`section.aas-section.${cls}`));
	const header = append(sec, $('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, title)));
	if (aside.length) {
		append(header, $('div.aas-section-aside', undefined, ...aside));
	}
	return sec;
}

function row(list: HTMLElement, cls: string, icon: ThemeIcon | undefined, name: string, desc: string | HTMLElement, ...pills: HTMLElement[]): { row: HTMLElement; actions: HTMLElement; main: HTMLElement } {
	const r = append(list, $(`div.aas-row.${cls}`));
	if (icon) {
		append(r, $('div.aas-row-lead', undefined, renderIcon(icon)));
	}
	const main = append(r, $('div.aas-row-main', { style: 'min-width: 0;' }));
	const title = append(main, $('div.aas-title-line', undefined, $('span.aas-name.aas-name-sm', { style: 'word-break: break-all;' }, name)));
	pills.forEach(p => append(title, p));
	append(main, typeof desc === 'string' ? $('div.aas-desc', undefined, desc) : desc);
	const actions = append(r, $('div.aas-row-actions'));
	return { row: r, actions, main };
}

function missingPill(): HTMLElement {
	const p = accPill('Project not found', 'neutral', Codicon.warning);
	p.classList.add('aas-project-missing');
	return p;
}

function when(ms: number): string {
	const d = new Date(ms);
	const pad = (n: number) => String(n).padStart(2, '0');
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Draws the CI-216 sections into the Workspace Permissions page. */
export async function renderAgentPermissionsSettings(page: HTMLElement, deps: IAgentPermissionsSettingsDeps): Promise<void> {
	const { permissions, configuration, notifications } = deps;

	// 1. command kinds
	const kinds = section(page, 'How AI commands are allowed', 'aas-command-kinds');
	const kindList = append(kinds, $('div.aas-list'));
	row(kindList, 'aas-kind-read', Codicon.eye, 'Read-only commands', 'cd, ls, cat, grep, find, git log, git status, git diff and similar. They run right away inside the project\'s folders. The step shows "Read-only command, allowed automatically". A read outside the project asks you and is listed at the end of the answer.', accPill('No request', 'success'));
	row(kindList, 'aas-kind-change', Codicon.edit, 'Change commands', 'Writing files, git add / commit / checkout / merge / stash, npm or pnpm install, builds and tests, and any command AnyAgent does not know. They ask once per project ("Always allow changing files and running commands in this project"). "Run commands" ticked on an AI Agent card, or Agent Central set to allow all, lets them run without asking.', accPill('Once per project'));
	row(kindList, 'aas-kind-high', Codicon.warning, 'High-risk commands', 'rm -r, sudo, git push, git reset --hard, git clean, chmod / chown on many files, curl or wget that send data, publishing, other computers, and changes outside the project. They ask each time, unless you always allow that kind in the project ("Always allow git push in this project", "Always allow deleting folders and many files (rm -r) in this project" ...): each kind on its own. "Run commands" ticked on an AI Agent card is your consent for these too. In Agent Central "Allow all" does not cover them.', accPill('Ask, or per kind'));
	// CI-217 / CI-284: how long a request waits before it is decided without the user
	const waitNow = configuration.getValue<unknown>(PROTECTED_WAIT_SETTING);
	const waitRow = row(kindList, 'aas-protected-wait-row', Codicon.clock, 'Wait for your answer', 'A permission request counts down these seconds. Then AnyAgent decides for this one call. Allowed once: reading outside the project where nothing is protected, and a plain git push of the card\'s own repository to its own branch. Not allowed: everything else, such as protected locations, changes elsewhere, deleting and sending data; the AI goes on without it. A command that would leave protected items out of its result runs with them left out. Click the request or Pause to stop the countdown and take your time. 0: requests wait until you answer, and for protected items there is no request (left out, or not run).');
	const waitLabel = append(waitRow.actions, $('label.aas-check', { title: 'Seconds (0 = no wait)' }));
	const waitInput = append(waitLabel, $<HTMLInputElement>('input.acc-input.aas-protected-wait', { type: 'number', min: '0', max: '120', step: '1', 'aria-label': 'Wait for your answer, in seconds', style: 'width: 64px;' }));
	waitInput.value = String(typeof waitNow === 'number' && Number.isFinite(waitNow) ? waitNow : PROTECTED_WAIT_DEFAULT_SECONDS);
	append(waitLabel, $('span', undefined, 's'));
	waitInput.onchange = async () => {
		const n = Math.max(0, Math.min(120, Math.round(Number(waitInput.value) || 0)));
		waitInput.value = String(n);
		await configuration.updateValue(PROTECTED_WAIT_SETTING, n, ConfigurationTarget.USER);
		notifications.status(n === 0 ? 'Requests wait until you answer. Protected items are left out at once, and calls that need them are not run.' : `Permission requests wait ${n} s for your answer.`, { hideAfter: 3000 });
	};
	row(kindList, 'aas-kind-protected', Codicon.lock, 'Protected locations', 'Always ask, also with "Run commands": only you can allow them, after your PIN. No answer in time (the wait above): not allowed. A command that would print or copy their contents without naming them (git diff, grep -r, tar ...) has those parts left out of its output, or asks first when that is not possible.', accPill('Always ask'));

	// 2. Agent Central: allow all (moved here from the permission request)
	const central = section(page, 'Agent Central', 'aas-central-allow-all');
	const centralList = append(central, $('div.aas-list'));
	// CI-239 (ANYAG-0999): the row shows what applies: Allow all, or the single actions always allowed (each its own row
	// with Remove); Turn off clears both, so Agent Central asks again before every change
	const mode = centralModeOf(configuration.getValue<unknown>(CENTRAL_CODING_SETTING));
	const full = mode === 'full';
	const also = full ? [] : centralAlsoAllowedOf(configuration.getValue<unknown>(CENTRAL_ALSO_ALLOWED_SETTING));
	// the project grants let Agent Central (and every AI Agent card) work without asking in that project: they count too
	const grants = permissions.grants();
	const projectGrants = grants.filter((g): g is Extract<IAgentGrant, { type: 'project' }> => g.type === 'project');
	const grantWords = projectGrants.map(g => `${projectGrantWords(g.what, RISK_KIND_WORDS).toLowerCase()} in ${g.project}`);
	const projectCount = new Set(projectGrants.map(g => g.project)).size;
	const grantsLine = projectGrants.length
		? ` ${also.length ? 'And in' : 'In'} ${projectCount === 1 ? 'one project' : `${projectCount} projects`} it works without asking because of the project grant${projectGrants.length === 1 ? '' : 's'} under "Project grants": ${grantWords.join('; ')}.`
		: '';
	const turnOffCards = projectGrants.length ? ' Turn off also revokes the project grants, so AI Agent cards that use those projects ask again too.' : '';
	const partly = also.length > 0 || projectGrants.length > 0;
	const reads = mode === 'off' ? 'Reading files is off, and Agent Central asks before it reads, changes or runs anything.' : 'Agent Central reads files in its folders.';
	const desc = full
		? `On: Agent Central may read, create, change and delete files in its folders and run change commands without asking. High-risk commands still ask (unless that kind is always allowed in the project), and protected locations always ask.${grantsLine}${turnOffCards}`
		: partly
			? `Partly on: ${reads}${also.length ? ` It also does ${also.length === 1 ? 'this' : 'these'} without asking, because you clicked "Always allow" in a request: ${also.map(id => centralAlsoAllowedWords(id).name.replace(/ without asking$/, '').toLowerCase()).join(', ')} (listed below).` : ''}${grantsLine} Turn off makes it ask again before every change.${turnOffCards}`
			: `Off: ${reads} ${mode === 'off' ? '' : 'It asks before it changes anything. '}Turn it on to let it change files and run change commands without asking (high-risk commands still ask unless that kind is always allowed in the project; protected locations always ask).`;
	const allRow = row(centralList, 'aas-allow-all-row', Codicon.shield, 'Allow all for Agent Central', desc,
		accPill(full ? 'On' : partly ? 'Partly on' : 'Off', full ? 'success' : 'neutral'));
	allRow.row.dataset.applies = [...(full ? ['all'] : also), ...projectGrants.map(g => `project:${g.what}`)].join(' ');
	const ssh = append(allRow.actions, $('label.aas-check', { title: 'Also SSH components (commands on other computers)' }));
	const sshBox = append(ssh, $<HTMLInputElement>('input.aas-allow-all-ssh', { type: 'checkbox' }));
	sshBox.checked = configuration.getValue<boolean>(CENTRAL_SSH_SETTING) === true;
	append(ssh, $('span', undefined, 'also SSH'));
	const web = append(allRow.actions, $('label.aas-check', { title: 'Also web requests that send data (POST, PUT, DELETE) and Browser components' }));
	const webBox = append(web, $<HTMLInputElement>('input.aas-allow-all-web', { type: 'checkbox' }));
	webBox.checked = configuration.getValue<boolean>(CENTRAL_WEB_SETTING) === true;
	append(web, $('span', undefined, 'also web requests'));
	sshBox.onchange = async () => { await configuration.updateValue(CENTRAL_SSH_SETTING, sshBox.checked, ConfigurationTarget.USER); deps.redraw(); };
	webBox.onchange = async () => { await configuration.updateValue(CENTRAL_WEB_SETTING, webBox.checked, ConfigurationTarget.USER); deps.redraw(); };
	if (!full) {
		const allow = append(allRow.actions, button('Allow all', 'primary', 'aas-allow-all-btn'));
		allow.onclick = async () => {
			// Allow all covers the single actions: they are cleared, so there is one record of what applies
			await configuration.updateValue(CENTRAL_CODING_SETTING, 'full', ConfigurationTarget.USER);
			await configuration.updateValue(CENTRAL_ALSO_ALLOWED_SETTING, undefined, ConfigurationTarget.USER);
			notifications.status('Agent Central may change files and run change commands without asking.', { hideAfter: 3000 });
			deps.redraw();
		};
	}
	if (full || partly) {
		const off = append(allRow.actions, button('Turn off', 'secondary', 'aas-allow-all-off', undefined, projectGrants.length ? 'Agent Central asks again before it changes files or runs commands; the project grants are revoked, so AI Agent cards that use those projects ask again too' : 'Agent Central asks again before it changes files or runs commands'));
		off.onclick = async () => {
			// "off" (no reading) stays off; "full" goes back to the default (reading only)
			if (full) {
				await configuration.updateValue(CENTRAL_CODING_SETTING, undefined, ConfigurationTarget.USER);
			}
			await configuration.updateValue(CENTRAL_ALSO_ALLOWED_SETTING, undefined, ConfigurationTarget.USER);
			// the project grants are shared with the AI Agent cards: they ask again in those projects too (said on the page)
			for (const g of projectGrants) {
				await permissions.revokeGrant(g.id);
			}
			notifications.status(projectGrants.length ? 'Agent Central asks again before it changes things. The project grants are revoked: AI Agent cards in those projects ask again too.' : 'Agent Central asks again before it changes things.', { hideAfter: 3000 });
			deps.redraw();
		};
	}
	for (const id of also) {
		const w = centralAlsoAllowedWords(id);
		const r = row(centralList, 'aas-also-allowed-row', Codicon.check, w.name, `${w.desc} Added when you clicked "Always allow" in a request.`);
		r.row.dataset.permission = id;
		const remove = append(r.actions, button('Remove', 'danger', 'aas-also-allowed-remove', undefined, 'Agent Central asks again before it does this'));
		remove.onclick = async () => {
			const left = centralAlsoAllowedOf(configuration.getValue<unknown>(CENTRAL_ALSO_ALLOWED_SETTING)).filter(p => p !== id);
			await configuration.updateValue(CENTRAL_ALSO_ALLOWED_SETTING, left.length ? left : undefined, ConfigurationTarget.USER);
			notifications.status(`Agent Central asks again before it does this: ${w.name.replace(/ without asking$/, '').toLowerCase()}.`, { hideAfter: 3000 });
			deps.redraw();
		};
	}

	// CI-276: Agent Central's folders: what it may do in each
	if (deps.centralFolders) {
		const { allowed, readOnly } = deps.centralFolders();
		const listOf = (setting: string) => { const v = configuration.getValue<unknown>(setting); return (Array.isArray(v) ? v : []).map(f => String(f ?? '').trim()).filter(Boolean); };
		const added = listOf(CENTRAL_CODING_FOLDERS_SETTING);
		row(centralList, 'aas-central-folders-row', Codicon.folderOpened, 'Folders Agent Central may use', FOLDER_ACCESS_EXPLAINED);
		for (const f of allowed) {
			const mine = added.includes(f);
			const r = row(centralList, 'aas-central-folder-row', Codicon.folder, f, mine ? 'Added to Agent Central\'s folders.' : 'Open in this window.');
			r.row.dataset.folder = f;
			append(r.actions, folderAccessSelect(f, readOnly.includes(f), false, async closed => {
				await configuration.updateValue(CENTRAL_READ_ONLY_FOLDERS_SETTING, [...listOf(CENTRAL_READ_ONLY_FOLDERS_SETTING).filter(x => x !== f), ...(closed ? [f] : [])], ConfigurationTarget.USER);
				notifications.status(closed ? `Agent Central may only read ${f}.` : `Agent Central may change files in ${f}.`, { hideAfter: 3000 });
			}));
			if (mine) {
				const remove = append(r.actions, button('Remove', 'danger', 'aas-central-folder-remove', undefined, `Agent Central does not use ${f} any more`));
				remove.onclick = async () => {
					await configuration.updateValue(CENTRAL_CODING_FOLDERS_SETTING, added.filter(x => x !== f), ConfigurationTarget.USER);
					await configuration.updateValue(CENTRAL_READ_ONLY_FOLDERS_SETTING, listOf(CENTRAL_READ_ONLY_FOLDERS_SETTING).filter(x => x !== f), ConfigurationTarget.USER);
					deps.redraw();
				};
			}
		}
		const addBar = append(central, $('div', { style: 'padding: 10px 16px;' }));
		const pick = append(addBar, button('Choose folder...', 'secondary', 'aas-central-folder-add', Codicon.folderOpened, 'Add a folder Agent Central may use'));
		pick.onclick = async () => {
			const picked = await deps.fileDialog.showOpenDialog({ canSelectFiles: false, canSelectFolders: true, canSelectMany: false, title: 'Choose a folder Agent Central may use', openLabel: 'Add' });
			const f = picked?.[0]?.fsPath;
			if (f && !added.includes(f)) {
				await configuration.updateValue(CENTRAL_CODING_FOLDERS_SETTING, [...added, f], ConfigurationTarget.USER);
				deps.redraw();
			}
		};
	}

	// 3. project grants
	const missing = new Set(await permissions.missingProjects());
	const projects = section(page, 'Project grants', 'aas-project-grants');
	const projectList = append(projects, $('div.aas-list'));
	if (projectGrants.length === 0) {
		append(projectList, $('div.aas-desc.aas-empty', { style: 'padding: 10px 16px;' }, 'No project grants yet. They are added when you click "Always allow ... in this project" in a request.'));
	}
	for (const g of projectGrants) {
		const gone = missing.has(g.project);
		const r = row(projectList, 'aas-project-grant-row', gone ? Codicon.warning : Codicon.folder, g.project, `${g.type === 'project' ? projectGrantWords(g.what, RISK_KIND_WORDS) : ''} without asking · since ${when(g.at)} · Agent Central and every AI Agent card`,
			...(gone ? [missingPill()] : []));
		r.row.dataset.project = g.project;
		if (g.type === 'project') {
			r.row.dataset.what = g.what;
		}
		if (gone) {
			const clean = append(r.actions, button('Clean up', 'secondary', 'aas-clean-up', Codicon.trash, 'The folder does not exist any more: remove its grants and protected locations'));
			clean.onclick = async () => { await permissions.removeProject(g.project); deps.redraw(); };
		}
		const revoke = append(r.actions, button('Revoke', 'danger', 'aas-revoke-project', undefined, 'The AI asks again in this project'));
		revoke.onclick = async () => { await permissions.revokeGrant(g.id); deps.redraw(); };
	}

	// 4. protected locations (masked; Show needs the identity check)
	const entries = permissions.entries();
	const showBtn = button('Show', 'secondary', 'aas-protected-show', Codicon.eye, 'Show the paths for 20 seconds (needs your PIN or Touch ID)');
	const protectedSec = section(page, 'Protected locations', 'aas-protected-locations', showBtn);
	append(protectedSec, $('div.aas-desc.aas-protected-count', { style: 'padding: 0 16px 6px;' }, `${entries.length} protected location${entries.length === 1 ? '' : 's'}`));
	append(protectedSec, $('div.aas-desc', { style: 'padding: 0 16px 8px;' }, 'The AI never sees these places: listings and searches leave them out, and a direct use is refused like any place outside its folders. When it needs one, you are asked on this computer and every choice needs your PIN. Only scrambled forms of the paths are stored; the readable list is kept encrypted.'));
	append(protectedSec, $('div.aas-desc.aas-protected-builtin', { style: 'padding: 0 16px 8px;' }, `Built in (they ask you first): ${BUILT_IN_PROTECTED.filter(b => !b.never).map(b => b.label).join('; ')}. Never readable by the AI: ${BUILT_IN_PROTECTED.filter(b => b.never).map(b => b.label).join(', ')} and AnyAgent's own accounts.`));
	const verifyHost = append(protectedSec, $('div.aas-protected-verify', { style: 'padding: 0 16px;' }));
	const entryList = append(protectedSec, $('div.aas-list.aas-protected-list'));
	const pathEls = new Map<string, HTMLElement>();
	for (const e of entries) {
		const pathEl = $('span.aas-name.aas-name-sm.aas-protected-path', { style: 'word-break: break-all;' }, MASKED_LOCATION);
		const gone = !!e.project && missing.has(e.project);
		const r = append(entryList, $('div.aas-row.aas-protected-row', { 'data-entry': e.id }));
		append(r, $('div.aas-row-lead', undefined, renderIcon(Codicon.lock)));
		const main = append(r, $('div.aas-row-main', { style: 'min-width: 0;' }));
		append(main, $('div.aas-title-line', undefined, pathEl, accPill(e.project ? 'One project' : 'All projects'), ...(gone ? [missingPill()] : [])));
		append(main, $('div.aas-desc', undefined, e.project ? `Project: ${e.project} · added ${when(e.at)}` : `Every project · added ${when(e.at)}`));
		const actions = append(r, $('div.aas-row-actions'));
		if (gone) {
			const clean = append(actions, button('Clean up', 'secondary', 'aas-clean-up', Codicon.trash, 'The project folder does not exist any more: remove its protected locations and grants'));
			clean.onclick = async () => { await permissions.removeProject(e.project!); deps.redraw(); };
		}
		// CI-217: allow it in a workspace or a project (identity check first; level and duration in the same panel)
		const panelHost = append(main, $('div.aas-protected-allow-host'));
		for (const [cls, text, where] of [['aas-protected-allow-ws', 'Allow in a workspace…', 'workspace'], ['aas-protected-allow-project', 'Allow in a project…', 'project']] as const) {
			const b = append(actions, button(text, 'secondary', cls, undefined, `Let the AI use this location in ${where === 'workspace' ? 'one AnyAgent workspace' : 'one project folder'} (after your PIN or Touch ID)`));
			b.onclick = async () => {
				if (panelHost.childElementCount) {
					return;
				}
				const workspaces = (await deps.workspaces?.()) ?? [];
				const result = await renderAccessPanel(panelHost, permissions, { entries: [e.id], ...(e.project ? { project: e.project } : {}), settings: { workspaces, where }, who: 'Settings', reason: 'allow this protected location' });
				if (result) {
					notifications.status(`Allowed in ${result.scope.workspace ? `workspace ${result.scope.workspace}` : `project ${result.scope.project}`}.`, { hideAfter: 3000 });
					deps.redraw();
				}
			};
		}
		const remove = append(actions, button('Remove', 'danger', 'aas-protected-remove', undefined, 'Stop protecting this location'));
		remove.onclick = async () => { await permissions.removeEntry(e.id); deps.redraw(); };
		pathEls.set(e.id, pathEl);
	}

	// 5. granted access on protected locations (masked until verified)
	const protectedGrants = grants.filter((g): g is Extract<IAgentGrant, { type: 'protected' }> => g.type === 'protected');
	const grantSec = section(page, 'Granted access', 'aas-protected-grants');
	const grantList = append(grantSec, $('div.aas-list'));
	if (protectedGrants.length === 0) {
		append(grantList, $('div.aas-desc.aas-empty', { style: 'padding: 10px 16px;' }, 'No access is granted on protected locations now.'));
	}
	const grantEls = new Map<string, HTMLElement>();
	for (const g of protectedGrants) {
		const name = $('span.aas-name.aas-name-sm.aas-grant-path', { style: 'word-break: break-all;' }, MASKED_LOCATION);
		const r = append(grantList, $('div.aas-row.aas-protected-grant-row', { 'data-grant': g.id }));
		append(r, $('div.aas-row-lead', undefined, renderIcon(Codicon.unlock)));
		const main = append(r, $('div.aas-row-main', { style: 'min-width: 0;' }));
		r.dataset.scope = g.workspace ? `workspace:${g.workspace}` : `project:${g.project}`;
		r.dataset.level = g.level ?? 'read';
		append(main, $('div.aas-title-line', undefined, name, accPill(grantScopeWords(g)), accPill(g.level === 'change' ? 'Read and change' : 'Read'), accPill(g.until ? `until ${when(g.until)}` : 'Always')));
		append(main, $('div.aas-desc', undefined, `Allowed ${grantLengthWords(g.length)} · ${grantScopeWords(g)} · ${g.level === 'change' ? 'read and change' : 'read'} · since ${when(g.at)}`));
		const revoke = append(append(r, $('div.aas-row-actions')), button('Revoke', 'danger', 'aas-revoke-protected', undefined, 'The AI is refused again; you are asked next time'));
		revoke.onclick = async () => { await permissions.revokeGrant(g.id); deps.redraw(); };
		grantEls.set(g.id, name);
	}

	let shown = false;
	showBtn.onclick = async () => {
		if (shown) {
			return;
		}
		showBtn.disabled = true;
		const ok = await renderIdentityCheck(verifyHost, permissions, 'show your protected locations');
		showBtn.disabled = false;
		if (!ok) {
			return;
		}
		const plain = await permissions.revealEntries();
		if (!plain) {
			return;
		}
		shown = true;
		for (const [id, el] of pathEls) {
			el.textContent = plain.get(id) ?? MASKED_LOCATION;
		}
		for (const g of protectedGrants) {
			grantEls.get(g.id)!.textContent = plain.get(g.entry) ?? MASKED_LOCATION;
		}
		protectedSec.dataset.shown = 'true';
		setTimeout(() => {
			shown = false;
			pathEls.forEach(el => el.textContent = MASKED_LOCATION);
			grantEls.forEach(el => el.textContent = MASKED_LOCATION);
			delete protectedSec.dataset.shown;
		}, SHOW_FOR_MS);
	};

	// add a location
	const add = append(protectedSec, $('div.aas-protected-add', { style: 'display: flex; flex-wrap: wrap; gap: 8px; align-items: center; padding: 10px 16px;' }));
	const pathInput = append(add, $<HTMLInputElement>('input.acc-input.aas-protected-add-path', { type: 'text', placeholder: 'Full path of a folder or file', 'aria-label': 'Path to protect', spellcheck: 'false', autocomplete: 'off', style: 'flex: 1 1 260px; min-width: 200px;' }));
	const choose = append(add, button('Choose...', 'secondary', 'aas-protected-choose', Codicon.folderOpened, 'Pick a folder or file'));
	const scope = append(add, $<HTMLSelectElement>('select.acc-select.aas-protected-scope', { 'aria-label': 'For which projects' }));
	scope.appendChild($<HTMLOptionElement>('option', { value: 'all' }, 'All projects'));
	scope.appendChild($<HTMLOptionElement>('option', { value: 'one' }, 'One project'));
	const projectInput = append(add, $<HTMLInputElement>('input.acc-input.aas-protected-add-project', { type: 'text', placeholder: 'Project folder', 'aria-label': 'Project folder', spellcheck: 'false', style: 'flex: 1 1 220px; min-width: 180px; display: none;' }));
	scope.onchange = () => { projectInput.style.display = scope.value === 'one' ? '' : 'none'; };
	const addBtn = append(add, button('Add', 'primary', 'aas-protected-add-btn', Codicon.add));
	const addMessage = append(protectedSec, $('div.aas-desc.aas-protected-add-message', { role: 'alert', style: 'padding: 0 16px 8px; color: var(--vscode-errorForeground);' }));
	choose.onclick = async () => {
		const picked = await deps.fileDialog.showOpenDialog({ canSelectFiles: true, canSelectFolders: true, canSelectMany: false, title: 'Choose a folder or file to protect', openLabel: 'Protect' });
		if (picked?.[0]) {
			pathInput.value = picked[0].fsPath;
		}
	};
	addBtn.onclick = async () => {
		addMessage.textContent = '';
		const problem = await permissions.addEntry(pathInput.value, scope.value === 'one' ? projectInput.value : undefined);
		if (problem) {
			addMessage.textContent = problem;
			return;
		}
		pathInput.value = '';
		notifications.status('The location is protected now.', { hideAfter: 3000 });
		deps.redraw();
	};

	// 6. the identity check
	const status = await permissions.identityStatus();
	const idSec = section(page, 'Identity check', 'aas-identity');
	const idList = append(idSec, $('div.aas-list'));
	const pinRow = row(idList, 'aas-pin-row', Codicon.lock, '6-digit PIN', status.hasPin ? 'Set. You enter it to allow a protected location, to show the protected list or the access log, and to show saved passwords (Credentials).' : 'Not set yet. Set it here: it is needed to allow protected locations and to show saved passwords.', accPill(status.hasPin ? 'Set' : 'Not set', status.hasPin ? 'success' : 'neutral'));
	const pinHost = append(pinRow.main, $('div.aas-pin-host'));
	const pinBtn = append(pinRow.actions, button(status.hasPin ? 'Change PIN' : 'Set PIN', 'secondary', 'aas-pin-btn'));
	pinBtn.onclick = async () => {
		pinBtn.disabled = true;
		if (status.hasPin && !status.resetAllowed) {
			// changing needs the old PIN: drawn as "Change your PIN" with the current PIN box
			const okChange = await renderIdentityChange(pinHost, permissions);
			pinBtn.disabled = false;
			if (okChange) {
				notifications.status('Your PIN was changed.', { hideAfter: 3000 });
				deps.redraw();
			}
			return;
		}
		const ok = await renderIdentityCheck(pinHost, permissions, 'allow protected locations');
		pinBtn.disabled = false;
		if (ok) {
			permissions.takeVerification();
			deps.redraw();
		}
	};
	if (status.locked || status.waitText) {
		append(pinRow.main, $('div.aas-desc.aas-pin-wait', { style: 'color: var(--vscode-errorForeground);' }, status.waitText));
	}
	row(idList, 'aas-touchid-row', Codicon.key, status.platform ?? 'Touch ID', status.platform ? `You can use ${status.platform} instead of the PIN on this computer. The PIN always works too.` : 'Not available on this computer: the PIN is used.', accPill(status.platform ? 'Available' : 'Not available', status.platform ? 'success' : 'neutral'));
	row(idList, 'aas-recovery-row', Codicon.question, 'Forgot your PIN?', PIN_RECOVERY_TEXT);
	const logRow = row(idList, 'aas-log-row', Codicon.history, 'Access log', 'Every grant and every use of a protected location on this computer. Kept encrypted; shown after the identity check.');
	const logHost = append(logRow.main, $('div.aas-log-host'));
	const logBtn = append(logRow.actions, button('Show log', 'secondary', 'aas-log-btn', Codicon.eye));
	logBtn.onclick = async () => {
		logBtn.disabled = true;
		const ok = await renderIdentityCheck(logHost, permissions, 'show the access log');
		logBtn.disabled = false;
		if (!ok) {
			return;
		}
		const lines = await permissions.readLog();
		logHost.textContent = '';
		const list = append(logHost, $('ol.aas-log-list', { style: 'margin: 6px 0 0; padding-left: 20px; font-size: 12px; max-height: 220px; overflow: auto;' }));
		for (const l of (lines ?? []).slice(-50).reverse()) {
			append(list, $('li', undefined, `${when(l.at)} · ${l.event}${l.path ? ` · ${l.path}` : ''}${l.who ? ` · ${l.who}` : ''}${l.detail ? ` · ${l.detail}` : ''}`));
		}
		if (!lines?.length) {
			append(list, $('li', undefined, 'Nothing yet.'));
		}
		setTimeout(() => { logHost.textContent = ''; }, SHOW_FOR_MS * 3);
	};
}

/** Changing the PIN: the current PIN and the new one twice (setPin checks the old one; wrong tries count). */
function renderIdentityChange(parent: HTMLElement, permissions: IAgentPermissionsService): Promise<boolean> {
	const box = append(parent, $('div.anyagent-identity-check.aas-pin-change', { style: 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding-top: 8px;' }));
	const input = (cls: string, label: string) => {
		const i = append(box, $<HTMLInputElement>(`input.acc-input.${cls}`, { type: 'password', inputmode: 'numeric', maxlength: '6', autocomplete: 'off', placeholder: label, 'aria-label': label, style: 'width: 120px; letter-spacing: 3px;' }));
		i.oninput = () => { i.value = i.value.replace(/\D/g, '').slice(0, 6); };
		return i;
	};
	const old = input('anyagent-identity-old', 'Current PIN');
	const pin = input('anyagent-identity-new', 'New PIN');
	const repeat = input('anyagent-identity-repeat', 'Repeat PIN');
	const ok = append(box, button('Change PIN', 'primary', 'anyagent-identity-set', Codicon.check));
	const cancel = append(box, button('Cancel', 'secondary', 'anyagent-identity-cancel', Codicon.close));
	const message = append(parent, $('div.anyagent-identity-message', { role: 'alert', style: 'color: var(--vscode-errorForeground); font-size: 12px;' }));
	old.focus();
	return new Promise<boolean>(resolve => {
		const done = (v: boolean) => { box.remove(); message.remove(); resolve(v); };
		cancel.onclick = () => done(false);
		ok.onclick = async () => {
			ok.disabled = true;
			const problem = await permissions.setPin(pin.value, repeat.value, old.value);
			old.value = pin.value = repeat.value = '';
			ok.disabled = false;
			if (problem) {
				message.textContent = problem;
				return;
			}
			permissions.takeVerification();
			done(true);
		};
	});
}
