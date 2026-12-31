/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/dataTableView.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { ThemeIcon } from '../../../../base/common/themables.js';
import { URI } from '../../../../base/common/uri.js';
import { databaseAddressProblem, DatabaseKind, databaseKindOf, databaseLabel, DatabaseSsl, formatDatabaseAddress, IDatabaseAddress, isNetworkAddress, parseDatabaseAddress, SERVER_DATABASES, ServerDatabaseKind, serverDatabaseInfo } from '../../../../platform/databases/common/databaseAddress.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IFileDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { closeOnEscapeAndOutsideClick, overlayHostOf } from '../../../browser/overlayHost.js';
import type { ITableDbRelation } from '../../entityPersistence/common/entityPersistence.js';
import type { ISqliteTableOperationResult } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { IDatabaseConnectionsService } from '../common/databaseConnections.js';
import { accButton, accDialogFrame, accField, accIconButton, accLink, accPill, accSelectWrap } from './componentCardStyles.js';

/*
 * CI-316 (ANYAG-1287): the windows of a Data Table card: its database connection, and which tables and views it holds.
 * Both have a fixed size, so nothing moves while something is tested or loaded.
 */

const icon = (id: ThemeIcon, className = '') => $(`span${ThemeIcon.asCSSSelector(id)}${className}`, { 'aria-hidden': 'true' });

/** A box with a fixed height for a result: one status line, then the details; the copy button copies all of it. */
export class ResultBox {
	readonly element = $('div.db-result', { role: 'status' });

	constructor(private readonly clipboardService: IClipboardService) { }

	show(kind: 'info' | 'busy' | 'ok' | 'error', text: string): void {
		clearNode(this.element);
		this.element.dataset.state = kind;
		const symbol = kind === 'busy' ? ThemeIcon.modify(Codicon.loading, 'spin') : kind === 'ok' ? Codicon.pass : kind === 'error' ? Codicon.error : Codicon.info;
		append(this.element, icon(symbol), $('div.db-result-text', undefined, text));
		if (kind === 'error') {
			const copy = append(this.element, copyIconButton('acc-icon-btn', 'Copy the whole message'));
			copy.onclick = () => this.clipboardService.writeText(text).then(() => showCopied(copy), () => showCopied(copy, false));
		}
	}
}

function openOverlay(frame: HTMLElement, closeOutside: boolean, onClose: () => void): () => void {
	const overlay = $('div.db-dialog-overlay', undefined, frame);
	overlayHostOf(mainWindow).appendChild(overlay);
	return closeOnEscapeAndOutsideClick(overlay, closeOutside ? frame : overlay, () => {
		overlay.remove();
		onClose();
	});
}

const seconds = (since: number) => `${((Date.now() - since) / 1000).toFixed(1)} s`;

// ---------------------------------------------------------------------------------------------------------------
// The connection
// ---------------------------------------------------------------------------------------------------------------

export interface IDatabaseConnectionInput {
	/** The card's `tableDbPath`: a file, or an address without its password. */
	readonly dbPath: string;
	/** What was filled in for the other types. */
	readonly drafts?: Readonly<Record<string, string>>;
	/** Show this type first (the person picked it in the card). */
	readonly kind?: DatabaseKind;
	/** A relative SQLite path starts here (the ticket's folder). */
	readonly baseUri?: URI;
	/** Lists the tables of a SQLite file. */
	listTables(dbPath: string): Promise<ISqliteTableOperationResult>;
}

export interface IDatabaseConnectionChoice {
	readonly kind: DatabaseKind;
	readonly dbPath: string;
	readonly drafts: Record<string, string>;
}

type ServerForm = { host: string; port: string; database: string; user: string; ssl: DatabaseSsl; caFile: string; password: string };

const SQLITE_FILTERS = [{ name: 'SQLite Database', extensions: ['sqlite', 'db', 'sqlite3'] }, { name: 'All Files', extensions: ['*'] }];

/** The connection settings of a card. Undefined: cancelled. A typed password goes to the encrypted storage on Save, nowhere else. */
export function showDatabaseConnectionDialog(instantiationService: IInstantiationService, input: IDatabaseConnectionInput): Promise<IDatabaseConnectionChoice | undefined> {
	const { connections, clipboard, fileDialogs, files } = instantiationService.invokeFunction(a => ({
		connections: a.get(IDatabaseConnectionsService), clipboard: a.get(IClipboardService), fileDialogs: a.get(IFileDialogService), files: a.get(IFileService)
	}));

	let sqlitePath = databaseKindOf(input.dbPath) === 'sqlite' ? input.dbPath : input.drafts?.sqlite ?? '';
	const forms = new Map<ServerDatabaseKind, ServerForm>();
	for (const { kind, defaultPort } of SERVER_DATABASES) {
		const a = parseDatabaseAddress(databaseKindOf(input.dbPath) === kind ? input.dbPath : input.drafts?.[kind])?.address;
		forms.set(kind, { host: a?.host ?? '', port: String(a?.port ?? defaultPort), database: a?.database ?? '', user: a?.user ?? '', ssl: a?.ssl ?? 'off', caFile: a?.caFile ?? '', password: '' });
	}
	let kind = input.kind ?? databaseKindOf(input.dbPath);

	const addressOf = (k: ServerDatabaseKind): IDatabaseAddress => {
		const f = forms.get(k)!;
		return { kind: k, host: f.host.trim(), port: Number(f.port), database: f.database.trim(), user: f.user.trim(), ssl: f.ssl, ...(f.caFile.trim() ? { caFile: f.caFile.trim() } : {}) };
	};
	const isFilledIn = (k: ServerDatabaseKind) => { const f = forms.get(k)!; return Boolean(f.host.trim() || f.user.trim() || f.database.trim()); };

	const result = new ResultBox(clipboard);
	const notTested = () => result.show('info', 'Not tested with these settings yet.');
	notTested();
	let testNumber = 0;
	const changed = () => { testNumber++; testButton.disabled = false; notTested(); };

	const typeSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Database type', 'data-db-field': 'type' });
	for (const k of ['sqlite', ...SERVER_DATABASES.map(d => d.kind)] as DatabaseKind[]) {
		append(typeSelect, $('option', { value: k }, databaseLabel(k)));
	}
	const form = $('div.db-form');

	const textInput = (field: string, value: string, placeholder: string, onInput: (value: string) => void, type = 'text'): HTMLInputElement => {
		const el = $<HTMLInputElement>('input.acc-input', { type, placeholder, spellcheck: 'false', autocomplete: 'off', 'data-db-field': field });
		el.value = value;
		el.oninput = () => { onInput(el.value); changed(); };
		return el;
	};

	const drawSqlite = () => {
		const path = textInput('path', sqlitePath, 'For example Jobs.sqlite or /Users/me/data/shop.db', v => { sqlitePath = v; });
		const choose = accButton('Choose File', 'secondary', { icon: Codicon.folderOpened });
		choose.onclick = async () => {
			const uris = await fileDialogs.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, defaultUri: input.baseUri, title: 'Choose a SQLite Database File', filters: SQLITE_FILTERS });
			if (uris?.[0]) {
				path.value = sqlitePath = uris[0].fsPath;
				changed();
			}
		};
		append(form, accField('SQLite file', $('div.db-row', undefined, path, choose)),
			$('div.db-note', undefined, 'A SQLite database is one file on this computer. It has no user and no password.'));
	};

	const drawServer = (k: ServerDatabaseKind) => {
		const f = forms.get(k)!;
		const info = serverDatabaseInfo(k);
		const url = $<HTMLInputElement>('input.acc-input.acc-input-mono', { type: 'text', spellcheck: 'false', autocomplete: 'off', 'data-db-field': 'url', placeholder: `Paste an address here, for example ${k}://user:password@host:${info.defaultPort}/database` });
		const note = $('div.db-note');
		const showUrl = () => { url.value = isFilledIn(k) ? formatDatabaseAddress(addressOf(k)) : ''; };
		const edit = (field: 'host' | 'port' | 'database' | 'user' | 'caFile') => (value: string) => { f[field] = value; showUrl(); void showSaved(); };

		const password = textInput('password', f.password, '', v => { f.password = v; }, 'password');
		const eye = accIconButton(Codicon.eye, 'Show or hide the password');
		eye.onclick = () => { password.type = password.type === 'password' ? 'text' : 'password'; };
		const forget = accLink('Forget the saved password', () => { void connections.savePassword(formatDatabaseAddress(addressOf(k)), '').then(showSaved); });
		const showSaved = async () => {
			const target = formatDatabaseAddress(addressOf(k));
			const saved = await connections.hasPassword(target);
			if (target === formatDatabaseAddress(addressOf(k))) {
				password.placeholder = saved ? 'Saved on this computer' : 'Not saved on this computer yet';
				forget.style.visibility = saved ? '' : 'hidden';
			}
		};
		forget.style.visibility = 'hidden';

		const ssl = $<HTMLSelectElement>('select', { 'data-db-field': 'ssl' },
			$('option', { value: 'off' }, 'Off'),
			$('option', { value: 'on' }, 'On'),
			$('option', { value: 'verify' }, 'On and check the certificate'));
		ssl.value = f.ssl;
		const ca = textInput('ca', f.caFile, 'Only for a certificate this computer does not know', edit('caFile'));
		const chooseCa = accButton('Choose File', 'secondary', { icon: Codicon.folderOpened });
		chooseCa.onclick = async () => {
			const uris = await fileDialogs.showOpenDialog({ canSelectFiles: true, canSelectFolders: false, canSelectMany: false, title: 'Choose a Certificate File (PEM)' });
			if (uris?.[0]) {
				ca.value = f.caFile = uris[0].fsPath;
				showUrl();
				changed();
			}
		};
		const paintCa = () => { ca.disabled = chooseCa.disabled = f.ssl !== 'verify'; };
		paintCa();
		ssl.onchange = () => { f.ssl = ssl.value === 'verify' ? 'verify' : ssl.value === 'on' ? 'on' : 'off'; paintCa(); showUrl(); void showSaved(); changed(); };

		const readUrl = () => {
			const parsed = parseDatabaseAddress(url.value);
			if (!parsed) {
				note.textContent = url.value.trim() ? `This is not an address of ${info.label}. It starts with ${k}://` : '';
				return;
			}
			const a = parsed.address;
			// MySQL and MariaDB share addresses: a mysql:// address does not change MariaDB to MySQL
			const to = a.kind === 'mysql' && k === 'mariadb' ? k : a.kind;
			forms.set(to, { host: a.host, port: String(a.port), database: a.database, user: a.user, ssl: a.ssl, caFile: a.caFile ?? '', password: parsed.password ?? '' });
			kind = to;
			typeSelect.value = to;
			changed();
			draw(parsed.ignored.length > 0 ? `Not used from the address: ${parsed.ignored.join(', ')}.` : '');
		};
		url.onchange = readUrl;
		url.onpaste = () => { mainWindow.setTimeout(readUrl, 0); };

		append(form,
			accField('Connection URL (optional, fills in the fields below)', url), note,
			$('div.db-row', undefined,
				$('div.db-grow', undefined, accField('Host', textInput('host', f.host, 'db.example.com', edit('host')))),
				$('div.db-port', undefined, accField('Port', textInput('port', f.port, String(info.defaultPort), edit('port'))))),
			accField('Database', textInput('database', f.database, 'The name of the database on the server', edit('database'))),
			$('div.db-row', undefined,
				$('div.db-grow', undefined, accField('User', textInput('user', f.user, '', edit('user')))),
				$('div.db-grow', undefined, accField('Password', $('div.db-row', undefined, password, eye)))),
			$('div.db-note.db-row', undefined, $('span', undefined, 'The password is kept only in the encrypted storage of this computer.'), forget),
			$('div.db-row', undefined,
				$('div.db-ssl', undefined, accField('SSL', accSelectWrap(ssl))),
				$('div.db-grow', undefined, accField('Certificate file (optional)', $('div.db-row', undefined, ca, chooseCa)))));
		showUrl();
		void showSaved();
		return note;
	};

	const draw = (message = '') => {
		clearNode(form);
		if (kind === 'sqlite') {
			drawSqlite();
		} else {
			drawServer(kind).textContent = message;
		}
	};
	typeSelect.value = kind;
	typeSelect.onchange = () => { kind = typeSelect.value as DatabaseKind; changed(); draw(); };

	/** Why these settings can not be used, in plain words. */
	const problem = (): string | undefined => {
		if (kind !== 'sqlite') {
			return databaseAddressProblem(addressOf(kind));
		}
		return isNetworkAddress(sqlitePath) ? 'This is the address of a server, not a SQLite file. Choose the type of the database above.' : undefined;
	};

	const testButton = accButton('Test Connection', 'secondary', { icon: Codicon.debugDisconnect, attrs: { 'data-db-action': 'test' } });
	testButton.onclick = async () => {
		const wrong = problem() ?? (kind === 'sqlite' && !sqlitePath.trim() ? 'Fill in the SQLite file first.' : undefined);
		if (wrong) {
			result.show('error', wrong);
			return;
		}
		const mine = ++testNumber;
		const since = Date.now();
		testButton.disabled = true;
		result.show('busy', 'Connecting...');
		let state: 'ok' | 'error' = 'ok';
		let text: string;
		if (kind === 'sqlite') {
			const path = sqlitePath.trim();
			const uri = path.startsWith('file://') ? URI.parse(path) : /^(\/|[a-z]:[\\/])/i.test(path) || !input.baseUri ? URI.file(path) : URI.joinPath(input.baseUri, path);
			if (!await files.exists(uri).catch(() => false)) {
				state = 'error';
				text = `There is no file ${uri.fsPath}. A new SQLite file is made when a table is created in it.`;
			} else {
				const res = await input.listTables(path);
				const views = res.tableList?.filter(t => t.kind === 'view').length ?? 0;
				state = res.success ? 'ok' : 'error';
				text = res.success ? `Opened in ${seconds(since)}: ${(res.tableList?.length ?? 0) - views} table(s), ${views} view(s).` : res.error || 'The file could not be opened.';
			}
		} else {
			const res = await connections.test(formatDatabaseAddress(addressOf(kind)), forms.get(kind)!.password || undefined);
			state = res.ok ? 'ok' : 'error';
			text = res.ok ? `Connected in ${seconds(since)}: ${res.version ?? databaseLabel(kind)}.` : `Not connected (${seconds(since)}). ${res.error ?? ''}`;
		}
		if (mine === testNumber) {
			testButton.disabled = false;
			result.show(state, text);
		}
	};

	return new Promise(resolve => {
		let answer: IDatabaseConnectionChoice | undefined;
		const cancel = accButton('Cancel', 'secondary', { attrs: { 'data-db-action': 'cancel' } });
		const save = accButton('Save', 'primary', { attrs: { 'data-db-action': 'save' } });
		const frame = accDialogFrame({
			icon: Codicon.database, title: 'Database Connection', className: 'db-dialog db-connection-dialog',
			body: $('div', undefined, accField('Database type', accSelectWrap(typeSelect)), form, result.element),
			footerStart: [testButton], footerEnd: [cancel, save], onClose: () => close()
		});
		const close = openOverlay(frame.element, false, () => { testNumber++; resolve(answer); });
		cancel.onclick = () => close();
		save.onclick = async () => {
			const wrong = problem();
			if (wrong) {
				result.show('error', wrong);
				return;
			}
			const drafts: Record<string, string> = {};
			if (kind !== 'sqlite' && sqlitePath.trim()) {
				drafts.sqlite = sqlitePath.trim();
			}
			for (const { kind: k } of SERVER_DATABASES) {
				if (k !== kind && isFilledIn(k)) {
					drafts[k] = formatDatabaseAddress(addressOf(k));
				}
			}
			const dbPath = kind === 'sqlite' ? sqlitePath.trim() : formatDatabaseAddress(addressOf(kind));
			const typed = kind === 'sqlite' ? '' : forms.get(kind)!.password;
			try {
				if (typed) {
					await connections.savePassword(dbPath, typed);
				}
			} catch (err) {
				result.show('error', `The password could not be saved in the encrypted storage. Original error: ${err instanceof Error ? err.message : String(err)}`);
				return;
			}
			answer = { kind, dbPath, drafts };
			close();
		};
		draw();
		typeSelect.focus();
	});
}

// ---------------------------------------------------------------------------------------------------------------
// The tables and views
// ---------------------------------------------------------------------------------------------------------------

export function relationBadge(kind: 'table' | 'view'): HTMLElement {
	return accPill(kind === 'view' ? 'View' : 'Table', kind === 'view' ? 'accent' : 'neutral');
}

/** Choose tables and views from the ones the database has. `dropMissing`: a chosen name the database does not have leaves the list. Undefined: cancelled. */
export function showDatabaseTablesDialog(instantiationService: IInstantiationService, title: string, selected: readonly ITableDbRelation[], dropMissing: boolean, load: () => Promise<ISqliteTableOperationResult>): Promise<ITableDbRelation[] | undefined> {
	const clipboard = instantiationService.invokeFunction(a => a.get(IClipboardService));
	let chosen = [...selected];
	let available: readonly ITableDbRelation[] | undefined;
	const isNew = (t: ITableDbRelation) => !!available && !available.some(a => a.name === t.name);

	const search = $<HTMLInputElement>('input.acc-input', { type: 'text', placeholder: 'Search tables and views', spellcheck: 'false', 'data-db-field': 'search' });
	const list = $('div.db-table-list', { role: 'group', 'aria-label': 'Tables and views' });
	const count = $('div.db-note');
	const result = new ResultBox(clipboard);

	const drawList = () => {
		count.textContent = chosen.length === 0 ? 'Nothing chosen yet.' : `Chosen: ${chosen.map(t => t.name).join(', ')}`;
		count.title = count.textContent;
		if (!available) {
			return;
		}
		clearNode(list);
		const text = search.value.trim().toLowerCase();
		const all = [...chosen.filter(isNew), ...available].filter(t => t.name.toLowerCase().includes(text));
		for (const t of all) {
			const box = $<HTMLInputElement>('input', { type: 'checkbox', 'data-table-name': t.name });
			box.checked = chosen.some(c => c.name === t.name);
			box.onchange = () => {
				chosen = box.checked ? [...chosen, { name: t.name, kind: t.kind }] : chosen.filter(c => c.name !== t.name);
				if (isNew(t)) {
					drawList();
				} else {
					count.textContent = chosen.length === 0 ? 'Nothing chosen yet.' : `Chosen: ${chosen.map(c => c.name).join(', ')}`;
				}
			};
			append(list, $('label.db-table-row', { title: t.name }, box, $('span.db-table-name', undefined, t.name), ...(isNew(t) ? [accPill('Not in the database yet', 'warning')] : []), relationBadge(t.kind)));
		}
		if (all.length === 0) {
			append(list, $('div.db-empty', undefined, text ? 'No table or view has this in its name.' : 'This database has no tables or views yet.'));
		}
	};
	search.oninput = drawList;

	let loads = 0;
	const reload = accButton('Read Again', 'secondary', { icon: Codicon.refresh });
	const read = async () => {
		const mine = ++loads;
		const since = Date.now();
		reload.disabled = true;
		result.show('busy', 'Reading the tables and views...');
		const res = await load();
		if (mine !== loads) {
			return;
		}
		reload.disabled = false;
		if (res.success && res.tableList) {
			if (dropMissing && !available) {
				chosen = chosen.filter(t => res.tableList!.some(a => a.name === t.name));
			}
			available = res.tableList;
			result.show('ok', `${available.length} table(s) and view(s), read in ${seconds(since)}.`);
			drawList();
		} else {
			result.show('error', res.error || 'The tables could not be read.');
		}
	};
	reload.onclick = () => { void read(); };

	const newName = $<HTMLInputElement>('input.acc-input', { type: 'text', placeholder: 'Name of a new table', spellcheck: 'false', 'data-db-field': 'new-table' });
	const addNew = accButton('Add New Table', 'secondary', { icon: Codicon.add, attrs: { title: 'Adds the name to the card. The table is created when you set its columns and apply them.' } });
	addNew.onclick = () => {
		const name = newName.value.trim();
		if (name && !chosen.some(c => c.name === name)) {
			chosen = [...chosen, available?.find(a => a.name === name) ?? { name, kind: 'table' }];
			newName.value = '';
			drawList();
		}
	};

	return new Promise(resolve => {
		let answer: ITableDbRelation[] | undefined;
		const cancel = accButton('Cancel', 'secondary', { attrs: { 'data-db-action': 'cancel' } });
		const save = accButton('Use These', 'primary', { attrs: { 'data-db-action': 'save' } });
		const frame = accDialogFrame({
			icon: Codicon.table, title, className: 'db-dialog db-tables-dialog',
			body: $('div', undefined, search, list, count, $('div.db-row', undefined, newName, addNew), result.element),
			footerStart: [reload], footerEnd: [cancel, save], onClose: () => close()
		});
		const close = openOverlay(frame.element, false, () => { loads++; resolve(answer); });
		cancel.onclick = () => close();
		save.onclick = () => { answer = chosen; close(); };
		drawList();
		search.focus();
		void read();
	});
}
