/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/accountSettings.css';
import './media/webBrowserSettings.css';
import { $, append } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { toErrorMessage } from '../../../../base/common/errorMessage.js';
import { Disposable } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IChromeLinkService, IChromeLinkState } from '../../../../platform/chromeLink/common/chromeLink.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { ICommandService } from '../../../../platform/commands/common/commands.js';
import { ConfigurationTarget, IConfigurationService } from '../../../../platform/configuration/common/configuration.js';
import { WEB_BROWSER_SETTING } from '../../aiAgent/common/webPages.js';
import { accButton, accIconButton, accPill } from '../../customModules/browser/componentCardStyles.js';

const EXTENSIONS_PAGE = 'chrome://extensions';

/** CI-355: Settings > Web Browser: where the AI works on web pages, and the connection to the user's own Chrome. */
export class WebBrowserSettingsTab extends Disposable {

	private readonly pill = $('span.web-browser-pill');
	private readonly now = $('div.aas-desc.web-browser-now', { role: 'status' });
	private readonly problem = $('div.web-browser-problem', { role: 'alert' });
	private readonly connect = accButton('', 'primary', { small: true, className: 'web-browser-connect' });
	private state: IChromeLinkState | undefined;

	constructor(
		@IChromeLinkService private readonly chrome: IChromeLinkService,
		@IConfigurationService private readonly configuration: IConfigurationService,
		@IClipboardService private readonly clipboard: IClipboardService,
		@ICommandService private readonly commands: ICommandService,
	) {
		super();
	}

	async render(page: HTMLElement): Promise<void> {
		const state = await this.chrome.getState();
		append(page,
			$('div.aas-page-header', undefined, $('div.aas-page-heading', undefined,
				$('h2.aas-page-title', undefined, localize('webBrowserTab.title', "Web Browser")),
				$('p.aas-page-subtitle', undefined, localize('webBrowserTab.subtitle', "Where the AI (Agent Central and AI Agent cards) opens web pages, reads, clicks and types.")))),
			this.choice(),
			$('section.aas-section', undefined,
				$('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('webBrowserTab.connection', "Connection to Google Chrome")), $('div.aas-section-aside', undefined, this.pill, this.connect)),
				this.now, this.problem,
				$('div.aas-desc', undefined, localize('webBrowserTab.file', "Connect writes this file, so that Chrome can reach AnyAgent. Disconnect deletes it.")),
				this.path(state.file, localize('webBrowserTab.copyFile', "Copy the path of the file"))),
			this.steps(state),
			this.goodToKnow());
		this.connect.onclick = () => this.toggle();
		this.show(state);
		this._register(this.chrome.onDidChangeState(s => this.show(s)));
		// (it can have changed while the page was made)
		void this.chrome.getState().then(s => this.show(s), () => undefined);
	}

	private choice(): HTMLElement {
		const error = $('div.web-browser-problem', { role: 'alert' });
		const inputs: HTMLInputElement[] = [];
		const show = () => inputs.forEach(i => { i.checked = i.value === this.chosen; });
		const option = (value: string, name: string, text: string) => {
			const input = $<HTMLInputElement>('input', { type: 'radio', name: 'anyagent-web-browser', value });
			input.onchange = async () => {
				error.textContent = '';
				try {
					await this.configuration.updateValue(WEB_BROWSER_SETTING, value, ConfigurationTarget.USER);
				} catch (err) {
					error.textContent = localize('webBrowserTab.notSaved', "This was not saved. Original error: {0}", toErrorMessage(err));
				}
				show();
			};
			inputs.push(input);
			return $('label.aas-row.web-browser-option', undefined, input, $('div.aas-row-main', undefined, $('span.aas-name.aas-name-sm', undefined, name), $('div.aas-desc', undefined, text)));
		};
		const section = $('section.aas-section', undefined,
			$('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('webBrowserTab.choice', "The AI works in"))),
			$('div.aas-list', { role: 'radiogroup', 'aria-label': localize('webBrowserTab.choice', "The AI works in") },
				option('builtIn', localize('webBrowserTab.builtIn', "Built-in browser"), localize('webBrowserTab.builtInText', "The browser tabs of AnyAgent. Nothing to set up.")),
				option('chrome', localize('webBrowserTab.chrome', "My Google Chrome"), localize('webBrowserTab.chromeText', "Your own Chrome, where you are already signed in to your websites. It has to be connected below. When it is not connected or closed, the AI tells you so and does not use the built-in browser instead."))),
			error,
			$('div.aas-desc', undefined, localize('webBrowserTab.same', "The AI asks the same questions in both, and your rules count in both. You make this choice, not the AI.")));
		show();
		this._register(this.configuration.onDidChangeConfiguration(e => {
			if (e.affectsConfiguration(WEB_BROWSER_SETTING)) {
				show();
			}
		}));
		return section;
	}

	private get chosen(): string {
		return this.configuration.getValue(WEB_BROWSER_SETTING) === 'chrome' ? 'chrome' : 'builtIn';
	}

	private steps(state: IChromeLinkState): HTMLElement {
		const reveal = accButton(localize('webBrowserTab.finder', "Show in Finder"), 'secondary', { small: true });
		reveal.onclick = () => this.commands.executeCommand('revealFileInOS', URI.file(state.folder));
		return $('section.aas-section', undefined,
			$('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('webBrowserTab.steps', "Set up Chrome (once)"))),
			$('ol.web-browser-steps', undefined,
				$('li', undefined, localize('webBrowserTab.step1', "In Chrome, open this address and switch on Developer mode at the top right."),
					this.path(EXTENSIONS_PAGE, localize('webBrowserTab.copyAddress', "Copy the address"))),
				$('li', undefined, localize('webBrowserTab.step2', "Click \"Load unpacked\" there and choose this folder. In the window that opens, press Cmd+Shift+G to paste the path."),
					this.path(state.folder, localize('webBrowserTab.copyFolder', "Copy the path of the folder"), ...(state.folderVersion ? [reveal] : [])),
					...(state.folderVersion ? [] : [$('div.web-browser-problem', undefined, localize('webBrowserTab.noFolder', "The extension is not in this folder, so this copy of AnyAgent cannot be used with Chrome yet."))])),
				$('li', undefined, localize('webBrowserTab.step3', "Click Connect on this page.")),
				$('li', undefined, localize('webBrowserTab.step4', "In Chrome, open any web page and click the AnyAgent icon once. It is behind the puzzle piece at the top right. This connects Chrome and gives that page to the AI.")),
				$('li', undefined, localize('webBrowserTab.step5', "Choose \"My Google Chrome\" at the top of this page."))));
	}

	private goodToKnow(): HTMLElement {
		return $('section.aas-section', undefined,
			$('div.aas-section-header', undefined, $('h3.aas-section-title', undefined, localize('webBrowserTab.know', "What you see in Chrome"))),
			$('dl.web-browser-know', undefined, ...[
				[localize('webBrowserTab.group', "The tab group \"AnyAgent\""), localize('webBrowserTab.groupText', "The AI sees and uses only the tabs in this group: those it opened, and those you gave it. It learns nothing about your other tabs.")],
				[localize('webBrowserTab.give', "Give a page"), localize('webBrowserTab.giveText', "Click the AnyAgent icon on the page, or drag its tab into the group. A page that opens from a page in the group is in the group too, also while the AI is not working.")],
				[localize('webBrowserTab.take', "Take a page back"), localize('webBrowserTab.takeText', "Click the icon again, or drag the tab out of the group or into another window.")],
				[localize('webBrowserTab.bar', "The bar \"AnyAgent started debugging this browser\""), localize('webBrowserTab.barText', "Chrome shows it while the AI works, in all windows. It goes away when the AI is done. Cancel on this bar stops the AI.")],
				[localize('webBrowserTab.ask', "Before the AI pays, sends or deletes"), localize('webBrowserTab.askText', "AnyAgent asks you first and holds the page back until you answer, so the page can show an error for that time. After your OK the step is done again.")],
				[localize('webBrowserTab.restart', "After a restart"), localize('webBrowserTab.restartText', "When AnyAgent restarts, the pages you gave stay with the AI. When Chrome restarts, give them again.")],
				[localize('webBrowserTab.profiles', "Several Chrome profiles"), localize('webBrowserTab.profilesText', "AnyAgent works with one at a time. Click the AnyAgent icon in the profile you want.")]
			].flatMap(([name, text]) => [$('dt', undefined, name), $('dd', undefined, text)])));
	}

	private path(text: string, copyLabel: string, ...more: HTMLElement[]): HTMLElement {
		const copy = accIconButton(Codicon.copy, copyLabel);
		copy.onclick = () => this.clipboard.writeText(text);
		return $('div.web-browser-path', undefined, $('code', undefined, text), copy, ...more);
	}

	/** Only what is different is written again. */
	private show(state: IChromeLinkState): void {
		const last = this.state;
		if (this._store.isDisposed || last && last.isRegistered === state.isRegistered && last.extension === state.extension && last.folderVersion === state.folderVersion) {
			return;
		}
		this.state = state;
		this.pill.replaceChildren(state.extension ? accPill(localize('webBrowserTab.connected', "Connected"), 'success') : state.isRegistered ? accPill(localize('webBrowserTab.waiting', "Waiting for Chrome"), 'warning') : accPill(localize('webBrowserTab.off', "Not connected")));
		this.now.textContent = state.extension && state.folderVersion && state.extension !== state.folderVersion
			? localize('webBrowserTab.nowOther', "Chrome is connected, but it still runs version {0} of the AnyAgent extension. This AnyAgent comes with version {1}. In Chrome, open chrome://extensions and click the reload arrow of AnyAgent.", state.extension, state.folderVersion)
			: state.extension ? localize('webBrowserTab.nowConnected', "Chrome is connected. Version of the AnyAgent extension in Chrome: {0}", state.extension)
				: state.isRegistered ? localize('webBrowserTab.nowWaiting', "AnyAgent is ready. Open Chrome; the first time, also click the AnyAgent icon there once.")
					: localize('webBrowserTab.nowOff', "AnyAgent and Chrome are not connected.");
		this.connect.textContent = state.isRegistered ? localize('webBrowserTab.disconnect', "Disconnect") : localize('webBrowserTab.connect', "Connect");
		this.connect.classList.toggle('acc-btn-primary', !state.isRegistered);
		this.connect.classList.toggle('acc-btn-secondary', state.isRegistered);
	}

	private async toggle(): Promise<void> {
		this.problem.textContent = '';
		this.connect.disabled = true;
		try {
			this.show(await (this.state?.isRegistered ? this.chrome.disconnect() : this.chrome.connect()));
		} catch (err) {
			this.problem.textContent = toErrorMessage(err);
		} finally {
			this.connect.disabled = false;
		}
	}
}
