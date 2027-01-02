/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import './media/dataTableView.css';
import { $, append, clearNode } from '../../../../base/browser/dom.js';
import { Codicon } from '../../../../base/common/codicons.js';
import { URI } from '../../../../base/common/uri.js';
import { databaseKindOf, databaseLabel, describeDatabaseAddress, isServerDatabase, parseDatabaseAddress, ServerDatabaseKind } from '../../../../platform/databases/common/databaseAddress.js';
import { serverColumnTypes } from '../../../../platform/databases/common/sqlDialect.js';
import { IClipboardService } from '../../../../platform/clipboard/common/clipboardService.js';
import { IDialogService } from '../../../../platform/dialogs/common/dialogs.js';
import { IInstantiationService } from '../../../../platform/instantiation/common/instantiation.js';
import { copyIconButton, showCopied } from '../../../browser/copyIconButton.js';
import { ITableColumnDefinition, ITableDbRelation, storedTableColumns } from '../../entityPersistence/common/entityPersistence.js';
import type { ISqliteTableOperationOptions, ISqliteTableOperationResult } from '../../workflowsManager/browser/ticketWorkflowRuntime.js';
import { confirmedTableDbWriteOperation, IPendingTableDbWrite, ITableDbWriteChoice, rowsAfterConfirmedWrite, TABLE_AUTO_WRITE_DB_HINT, TABLE_AUTO_WRITE_DB_LABEL, TABLE_DB_SKIP_BUTTON, TABLE_DB_WRITE_BUTTON, tableAutoWriteDbStateText } from '../common/tableDbWrite.js';
import { cellInputValue, describeTableRowCounts, describeTableRowStatements, isReadOnlyCellType, ITableRowChange, planTableRowEdits, tableCellText } from '../common/tableRowEdits.js';
import { describeTableHeaderPlan, PAGE_SQL_READ_ONLY_TEXT, planTableHeaderUpdate, serverKindOf, writingSqlStatements } from '../common/tableSqlLog.js';
import { accButton, accChip, accChipRow, accIconButton, accInfoButton, accSelectWrap } from './componentCardStyles.js';
import { IDatabaseConnectionChoice, relationBadge, ResultBox, showDatabaseConnectionDialog, showDatabaseTablesDialog } from './databaseDialogs.js';

/*
 * CI-316 (ANYAG-1287): the content of a Data Table card that is connected to a database server or holds several tables
 * and views; the same on the ticket page and in the template designer. A SQLite card with one table keeps its own view.
 */

export interface IDataTableState {
	dbPath: string;
	dbEngine: string;
	drafts?: Record<string, string>;
	/** The tables and views; the first is the card's table. */
	tables: ITableDbRelation[];
	/** The columns and rows of the data area. */
	columns: ITableColumnDefinition[];
	rows: Record<string, unknown>[];
	/** `sql`: the data area holds what the SQL statement returned. */
	rowsFrom?: 'sql' | 'table';
	sqlQuery: string;
	/** The text of the last SQL run (statement, result or error). */
	sqlOutput: string;
	autoSyncDb: boolean;
	pageSize: number;
	pendingDbWrites: IPendingTableDbWrite[];
	lastDbWrite?: ITableDbWriteChoice;
	lastSynced?: string;
}

/** What was read from the database, kept by the page while it is open: a redraw shows it again without connecting. */
export interface IDataTableMemory {
	dbPath?: string;
	/** The saved rows the page data belongs to (a run replaces them). */
	saved?: string;
	/** table name -> its last description */
	tables: Map<string, ISqliteTableOperationResult>;
	selected?: string;
	columnEdits?: { readonly table: string; readonly columns: ITableColumnDefinition[]; readonly renames: Map<string, string> };
	/** The last page read from the first table, with its row keys. */
	page?: ISqliteTableOperationResult;
	pageNumber: number;
	error?: string;
	/** The view that is on the page now. */
	view?: object;
}

export function newDataTableMemory(): IDataTableMemory {
	return { tables: new Map(), pageNumber: 1 };
}

export interface IDataTableSaveOptions {
	readonly resolved?: readonly string[];
	readonly typing?: boolean;
}

export interface IDataTableHost {
	readonly state: IDataTableState;
	readonly memory: IDataTableMemory;
	/** The name of the card. */
	readonly label: string;
	readonly baseUri?: URI;
	/** Undefined: the rows can be edited. Else why not. */
	readonly rowsReadOnlyReason?: string;
	readonly autoWriteDb: { get(): boolean; set(on: boolean): void };
	/** Saves `state`. `resolved`: pending writes the person decided on here. `typing`: called for every key. */
	save(options?: IDataTableSaveOptions): void;
	/** Runs one operation on the card's database; `action` is what the work log says. */
	operate(options: Pick<ISqliteTableOperationOptions, 'action' | 'tableName'> & Partial<ISqliteTableOperationOptions>, action: string): Promise<ISqliteTableOperationResult>;
	referenceTokens(): readonly string[];
	/** `sql` with its {references} filled in. */
	resolveReferences(sql: string): string | Promise<string>;
	/** CI-357: the SQL statement starts to run / is done (the card shows the times of this run). */
	sqlRuns?(on: boolean): void;
	/** Row changes not saved yet: the page must not redraw the card. */
	setUnsaved(unsaved: boolean): void;
	/** The database or the number of tables changed: draw the card's content again (this view or the SQLite view). */
	redraw(): void;
}

/** Whether the card uses this view: a database server, or several tables. */
export function usesDataTableView(dbPath: string | undefined, tables: readonly ITableDbRelation[] | undefined): boolean {
	return isServerDatabase(dbPath) || (tables?.length ?? 0) > 1;
}

/** The small text next to the card's title. */
export function dataTableSummary(dbPath: string, columns: number, rows: number, tables: number): string {
	const address = parseDatabaseAddress(dbPath)?.address;
	const where = address ? ` · ${databaseLabel(address.kind)}: ${address.database || address.host}` : dbPath ? ` · SQLite: ${dbPath.split(/[/\\]/).pop()}` : '';
	return `${tables > 1 ? `${tables} tables · ` : ''}${columns} cols · ${rows} rows${where}`;
}

/** The list to save: a SQLite card with one table keeps only its table name, as before. */
export function savedDataTables(state: IDataTableState): ITableDbRelation[] | undefined {
	return usesDataTableView(state.dbPath, state.tables) ? state.tables : undefined;
}

const PAGE_SIZES = [10, 20, 50, 100, 200, 500];
const SQLITE_TYPES = ['TEXT', 'VARCHAR(255)', 'INTEGER', 'REAL', 'NUMERIC', 'BOOLEAN', 'DATE', 'DATETIME', 'JSON', 'BLOB'];

function sameDatabase(a: string, b: string): boolean {
	const x = parseDatabaseAddress(a)?.address;
	const y = parseDatabaseAddress(b)?.address;
	return x && y ? x.kind === y.kind && x.host.toLowerCase() === y.host.toLowerCase() && x.port === y.port && x.database === y.database : !x && !y && a.trim() === b.trim();
}

/**
 * Opens the connection settings and puts the answer into the card. Tables the new database does not have leave the list
 * (all stay when it can not be read now, unless the type of the database changed). True: changed.
 */
export async function changeDataTableConnection(instantiationService: IInstantiationService, host: IDataTableHost, kind?: IDatabaseConnectionChoice['kind']): Promise<boolean> {
	const { state } = host;
	const choice = await showDatabaseConnectionDialog(instantiationService, {
		dbPath: state.dbPath, drafts: state.drafts, kind, baseUri: host.baseUri,
		listTables: dbPath => host.operate({ action: 'list_tables', tableName: '', dbPath }, 'Test the connection')
	});
	if (!choice) {
		return false;
	}
	const other = !sameDatabase(choice.dbPath, state.dbPath);
	const before = state.dbPath;
	state.dbPath = choice.dbPath;
	state.dbEngine = choice.kind;
	state.drafts = Object.keys(choice.drafts).length > 0 ? choice.drafts : undefined;
	Object.assign(host.memory, newDataTableMemory(), { selected: undefined, columnEdits: undefined, page: undefined, error: undefined, saved: undefined });
	if (other) {
		const otherKind = databaseKindOf(before) !== choice.kind;
		state.rows = [];
		state.columns = [];
		state.rowsFrom = undefined;
		state.sqlOutput = '';
		if (!before.trim()) {
			// only the name a new card starts with
			state.tables = [];
		} else if (state.tables.length > 0 && choice.dbPath && (choice.kind !== 'sqlite' || state.tables.length > 1)) {
			const list = await host.operate({ action: 'list_tables', tableName: '' }, 'Read the tables');
			if (list.success && list.tableList) {
				state.tables = state.tables.flatMap(t => list.tableList!.filter(a => a.name === t.name));
			} else if (otherKind) {
				state.tables = [];
			}
		}
	}
	host.save();
	host.redraw();
	return true;
}

/** Chooses the tables and views of the card. True: changed. */
export async function changeDataTableTables(instantiationService: IInstantiationService, host: IDataTableHost): Promise<boolean> {
	const { state } = host;
	const chosen = await showDatabaseTablesDialog(instantiationService, `Tables and Views of '${host.label}'`, state.tables, !usesDataTableView(state.dbPath, state.tables), () => host.operate({ action: 'list_tables', tableName: '' }, 'Read the tables'));
	if (!chosen) {
		return false;
	}
	const first = state.tables[0]?.name;
	state.tables = chosen;
	if (chosen[0]?.name !== first && state.rowsFrom !== 'sql') {
		state.rows = [];
		state.columns = [];
	}
	host.memory.page = chosen[0]?.name === first ? host.memory.page : undefined;
	host.save();
	host.redraw();
	return true;
}

export class DataTableView {
	private readonly state: IDataTableState;
	private readonly memory: IDataTableMemory;
	private readonly server: ServerDatabaseKind | undefined;
	private readonly root = $('div.dt-view');

	// the columns area
	private readonly tableSelect = $<HTMLSelectElement>('select', { 'aria-label': 'Table or view to look at', 'data-dt': 'table-select' });
	private readonly columnsHead = $('span.dt-line');
	private readonly columnsButtons = $('span.dt-line');
	private readonly columnsStatus = $('span.dt-status', { 'data-dt': 'columns-status' });
	private readonly columnList = $('div.dt-column-list', { 'data-dt': 'columns' });
	private columnsRequest = 0;

	// the data area
	private readonly dataTitle = $('span.dt-target', { 'data-dt': 'data-title' });
	private readonly dataStatus = $('span.dt-status', { 'data-dt': 'data-status' });
	private readonly dataButtons = $('span.dt-line');
	private readonly pageText = $('span', { 'data-dt': 'page' });
	private readonly grid = $('div.dt-grid', { 'data-dt': 'grid' });
	private readonly sqlStatus = $('span.dt-status', { 'data-dt': 'sql-status' });
	private dataRequest = 0;
	private busy = false;

	// row changes not saved yet: row index of the page -> column -> text
	private readonly cells = new Map<number, Record<string, string>>();
	private readonly deleted = new Set<number>();
	private added: Record<string, string>[] = [];

	constructor(
		container: HTMLElement,
		private readonly host: IDataTableHost,
		@IInstantiationService private readonly instantiationService: IInstantiationService,
		@IClipboardService private readonly clipboardService: IClipboardService,
		@IDialogService private readonly dialogService: IDialogService
	) {
		this.state = host.state;
		this.memory = host.memory;
		this.memory.view = this;
		this.server = serverKindOf(this.state.dbPath);
		const saved = this.savedMark();
		if (this.memory.dbPath !== this.state.dbPath || this.memory.saved !== saved) {
			// another database, or a run wrote new rows since
			this.memory.page = undefined;
			this.memory.error = undefined;
			this.memory.pageNumber = 1;
			if (this.memory.dbPath !== this.state.dbPath) {
				this.memory.tables.clear();
				this.memory.columnEdits = undefined;
			}
		}
		this.memory.dbPath = this.state.dbPath;
		this.memory.saved = saved;
		if (this.memory.page && this.state.rowsFrom !== 'sql') {
			this.showPage(this.memory.page);
		}
		if (!this.state.tables.some(t => t.name === this.memory.selected)) {
			this.memory.selected = this.state.tables[0]?.name;
		}
		append(this.root, ...this.pendingWrites(), this.connectionSection(), this.sqlSection(), this.columnsSection(), this.dataSection());
		container.appendChild(this.root);
		this.drawColumns();
		this.drawData();
		if (this.state.dbPath && !this.memory.error) {
			void this.readAtStart();
		}
	}

	private async readAtStart(): Promise<void> {
		// one connection after the other: a server that does not answer is asked once
		if (this.state.rowsFrom !== 'sql' && this.state.tables.length > 0 && !this.memory.page && !await this.loadPage(false)) {
			return;
		}
		if (this.memory.selected && !this.memory.tables.has(this.memory.selected)) {
			await this.loadColumns();
		}
	}

	/** Changes when a run, AI or another page wrote new rows. */
	private savedMark(): string {
		return JSON.stringify([this.state.rowsFrom, this.state.lastSynced, this.state.sqlOutput.length, this.state.rows.length]);
	}

	private showPage(page: ISqliteTableOperationResult): void {
		this.state.rowsFrom = 'table';
		this.state.rows = page.rows ?? [];
		this.state.columns = storedTableColumns(page.columns ?? []);
	}

	/** False when a newer request was started, or the card was drawn again since. */
	private isLast(request: number, last: number): boolean {
		return request === last && this.memory.view === this;
	}

	private save(options?: IDataTableSaveOptions): void {
		this.memory.saved = this.savedMark();
		this.host.save(options);
	}

	private static status(el: HTMLElement, text: string, kind: 'info' | 'error' | 'warning' = 'info'): void {
		const line = text.split('\n')[0];
		el.textContent = line;
		el.title = text;
		el.dataset.state = kind;
	}

	// ---- changes by a run or AI that wait for the person (CI-123) ----

	private pendingWrites(): HTMLElement[] {
		const pending = this.state.pendingDbWrites;
		if (pending.length === 0) {
			return [];
		}
		const write = accButton(TABLE_DB_WRITE_BUTTON.label, 'primary', { small: true, icon: Codicon.database, className: 'table-db-write-confirm' });
		const skip = accButton(TABLE_DB_SKIP_BUTTON.label, 'secondary', { small: true, className: 'table-db-write-skip' });
		skip.onclick = () => {
			this.state.lastDbWrite = { choice: 'skipped_by_user', by: 'User', at: new Date().toISOString(), summary: pending.map(p => p.summary).join('; '), statements: pending.flatMap(p => p.statements) };
			this.state.pendingDbWrites = [];
			this.save({ resolved: pending.map(p => p.id) });
			this.host.redraw();
		};
		write.onclick = async () => {
			write.disabled = skip.disabled = true;
			const written: IPendingTableDbWrite[] = [];
			let error: string | undefined;
			for (const p of pending) {
				// exactly the statements shown
				const op = confirmedTableDbWriteOperation(p);
				const res = await this.host.operate({ action: op.action, tableName: p.tableName, dbPath: p.dbPath, ddlStatements: op.ddlStatements, sqlQuery: op.sqlQuery }, `Write to Database (confirmed: ${p.summary})`);
				if (!res.success) {
					error = `${p.summary}: ${res.error || 'failed'}`;
					break;
				}
				this.state.rows = rowsAfterConfirmedWrite(p.op, this.state.rows, res.rows);
				written.push(p);
			}
			this.state.pendingDbWrites = pending.filter(p => !written.includes(p));
			this.state.lastDbWrite = { choice: error ? 'failed' : 'written', by: 'User', at: new Date().toISOString(), summary: written.map(p => p.summary).join('; '), statements: written.flatMap(p => p.statements), ...(error ? { error } : {}) };
			this.state.lastSynced = new Date().toISOString();
			this.memory.page = undefined;
			this.memory.tables.clear();
			this.host.save({ resolved: written.map(p => p.id) });
			if (error) {
				await this.dialogService.error('The changes were not written to the database.', error);
			}
			this.host.redraw();
		};
		return [$('div.dt-pending.table-db-pending-banner', undefined,
			$('strong', undefined, `Not written to the database yet: ${pending.length} change(s) wait for your confirmation`),
			...pending.map(p => $('div', undefined, `${p.summary} (${p.by}, ${new Date(p.at).toLocaleString()})`)),
			$('pre', undefined, pending.flatMap(p => p.statements).map(s => `${s.replace(/;\s*$/, '')};`).join('\n')),
			$('div.dt-head', undefined, write, skip))];
	}

	// ---- connection and table list ----

	private connectionSection(): HTMLElement {
		const address = parseDatabaseAddress(this.state.dbPath)?.address;
		const target = address ? `${describeDatabaseAddress(address)}${address.ssl === 'off' ? '' : ' (SSL)'}` : this.state.dbPath || 'No SQLite file chosen';
		const gear = accIconButton(Codicon.gear, 'Connection settings', { 'data-dt': 'connection' });
		gear.onclick = () => { void this.whenNothingUnsaved(() => changeDataTableConnection(this.instantiationService, this.host)); };
		const choose = accButton('Add Tables or Views', 'secondary', { small: true, icon: Codicon.add, attrs: { 'data-dt': 'tables' } });
		choose.onclick = () => { void this.whenNothingUnsaved(() => changeDataTableTables(this.instantiationService, this.host)); };

		const list = $('div.dt-relations', { 'data-dt': 'relations' });
		this.state.tables.forEach((t, i) => {
			const up = accIconButton(Codicon.arrowUp, `Move '${t.name}' up. The first one is the card's own table: its rows are shown when the SQL returns none.`);
			up.style.visibility = i === 0 ? 'hidden' : '';
			up.onclick = () => this.changeTables(tables => { [tables[i - 1], tables[i]] = [tables[i], tables[i - 1]]; });
			const remove = accIconButton(Codicon.close, `Take '${t.name}' off this card. The database is not changed.`);
			remove.onclick = () => this.changeTables(tables => { tables.splice(i, 1); });
			append(list, $('div.dt-relation', undefined, $('span.db-table-name', { title: t.name }, t.name), relationBadge(t.kind), up, remove));
		});
		if (this.state.tables.length === 0) {
			append(list, $('div.db-empty', undefined, 'No table or view yet. Click "Add Tables or Views".'));
		}

		const check = (label: string, title: string, checked: boolean, onChange: (on: boolean) => void) => {
			const box = $<HTMLInputElement>('input', { type: 'checkbox' });
			box.checked = checked;
			box.onchange = () => onChange(box.checked);
			return $('label', { title }, box, $('span', undefined, label));
		};
		const writeState = $('span.dt-status', undefined, tableAutoWriteDbStateText(this.host.autoWriteDb.get()));
		return $('div.dt-section', undefined,
			$('div.dt-head', undefined, $('span.dt-title', undefined, databaseLabel(databaseKindOf(this.state.dbPath))), $('span.dt-target', { title: target, 'data-dt': 'target' }, target), choose, gear),
			list,
			$('div.dt-head', undefined,
				check('Create empty table if missing', 'When the workflow runs without an SQL statement and the first table does not exist yet, it is created empty with the columns of this card. No rows are written.', this.state.autoSyncDb, on => { this.state.autoSyncDb = on; this.save(); }),
				check(TABLE_AUTO_WRITE_DB_LABEL, TABLE_AUTO_WRITE_DB_HINT.replace('the bound SQLite file', 'the database'), this.host.autoWriteDb.get(), on => { this.host.autoWriteDb.set(on); writeState.textContent = tableAutoWriteDbStateText(on); }),
				writeState));
	}

	private changeTables(change: (tables: ITableDbRelation[]) => void): void {
		void this.whenNothingUnsaved(async () => {
			const first = this.state.tables[0]?.name;
			const tables = [...this.state.tables];
			change(tables);
			this.state.tables = tables;
			if (tables[0]?.name !== first) {
				this.memory.page = undefined;
				this.memory.pageNumber = 1;
				this.memory.error = undefined;
				if (this.state.rowsFrom !== 'sql') {
					this.state.rows = [];
					this.state.columns = [];
				}
			}
			this.save();
			this.host.redraw();
		});
	}

	private async whenNothingUnsaved(run: () => Promise<unknown>): Promise<void> {
		if (await this.mayDiscardRows() && await this.mayDiscardColumns()) {
			await run();
		}
	}

	// ---- SQL ----

	private sqlSection(): HTMLElement {
		const text = $<HTMLTextAreaElement>('textarea.dt-sql-text', { spellcheck: 'false', 'data-dt': 'sql', 'aria-label': 'SQL statement', placeholder: 'The SQL this card runs when the ticket or workflow runs. It can join the tables and views above. Without SQL, the card reads its first table or view. Use {Name} for the output of another component.' });
		text.value = this.state.sqlQuery;
		const typed = () => { this.state.sqlQuery = text.value; this.save({ typing: true }); };
		text.oninput = typed;
		const run = accButton('Run SQL', 'primary', { small: true, icon: Codicon.play, attrs: { title: 'Runs the SQL now, read-only. A statement that changes the database runs only when the ticket or workflow runs.', 'data-dt': 'run-sql' } });
		run.onclick = async () => {
			run.disabled = true;
			try {
				await this.runSql();
			} finally {
				run.disabled = false;
			}
		};
		const chips = this.host.referenceTokens().map(token => {
			const chip = accChip(`+ {${token}}`, { title: `Insert {${token}} into the SQL` });
			chip.onclick = () => {
				text.setRangeText(`{${token}}`, text.selectionStart, text.selectionEnd, 'end');
				text.focus();
				typed();
			};
			return chip;
		});
		const details = accInfoButton('The last SQL run in full', () => this.state.sqlOutput ? this.state.sqlOutput.split('\n') : ['The SQL was not run yet.']);
		const last = /^Status: (\S+)[\s\S]*?^(?:Result|SQL Error|Skipped): (.*)$/m.exec(this.state.sqlOutput);
		if (last) {
			DataTableView.status(this.sqlStatus, `Last run: ${last[2]}`, last[1] === 'FAILED' ? 'error' : 'info');
		}
		return $('div.dt-section.dt-sql', undefined,
			$('div.dt-head', undefined, $('span.dt-title', undefined, 'SQL Statement'), $('span.dt-spacer'), run),
			text,
			...(chips.length > 0 ? [accChipRow(chips, 'dt-chips')] : []),
			$('div.dt-line', undefined, this.sqlStatus, details));
	}

	private async runSql(): Promise<void> {
		const raw = this.state.sqlQuery.trim();
		if (!raw) {
			DataTableView.status(this.sqlStatus, 'Write an SQL statement first.', 'warning');
			return;
		}
		const sql = (await this.host.resolveReferences(raw)).replace(/^```(?:\w+)?[ \t]*\n?/, '').replace(/\n?```\s*$/, '').trim();
		if (writingSqlStatements(sql, this.server).length > 0) {
			DataTableView.status(this.sqlStatus, PAGE_SQL_READ_ONLY_TEXT, 'warning');
			await this.dialogService.info('This statement changes the database', PAGE_SQL_READ_ONLY_TEXT);
			return;
		}
		if (!await this.mayDiscardRows()) {
			return;
		}
		const mine = ++this.dataRequest;
		this.busy = false;
		const since = Date.now();
		DataTableView.status(this.sqlStatus, 'Running...');
		this.host.sqlRuns?.(true);
		const res = await this.host.operate({ action: 'query', tableName: this.state.tables[0]?.name ?? '', sqlQuery: sql }, 'Run SQL statement').finally(() => this.host.sqlRuns?.(false));
		if (!this.isLast(mine, this.dataRequest)) {
			return;
		}
		const time = ((Date.now() - since) / 1000).toFixed(1);
		const rows = res.success ? res.queryRows ?? [] : [];
		const PREVIEW = 10;
		this.state.rowsFrom = 'sql';
		this.state.rows = rows;
		this.state.columns = storedTableColumns(res.queryColumns?.length ? res.queryColumns : Object.keys(rows[0] ?? {}).map((name, i) => ({ id: `col_${i + 1}`, name, label: name, dataType: 'TEXT' })));
		this.state.lastSynced = new Date().toISOString();
		this.state.sqlOutput = [
			`Status: ${res.success ? 'SUCCESS' : 'FAILED'} (${time}s)`,
			`Database: ${this.state.dbPath}`,
			res.success ? `Result: ${rows.length} row(s)` : `SQL Error: ${res.error || 'Execution failed'}`,
			'', '--- [Resolved SQL Statement] ---', sql,
			...(rows.length > 0 ? ['', `--- [Query Rows Preview (${Math.min(PREVIEW, rows.length)} of ${rows.length} row(s))] ---`, JSON.stringify(rows.slice(0, PREVIEW), null, 2)] : [])
		].join('\n');
		this.memory.page = undefined;
		this.memory.error = res.success ? undefined : res.error || 'The SQL failed.';
		this.memory.pageNumber = 1;
		DataTableView.status(this.sqlStatus, res.success ? `Done in ${time} s: ${rows.length} row(s).` : 'The SQL failed. The whole error is in the data area below.', res.success ? 'info' : 'error');
		this.save();
		this.drawData();
	}

	// ---- the columns of one table or view ----

	private get selected(): ITableDbRelation | undefined {
		return this.state.tables.find(t => t.name === this.memory.selected);
	}

	private columnsSection(): HTMLElement {
		for (const t of this.state.tables) {
			append(this.tableSelect, $('option', { value: t.name }, `${t.name} (${t.kind})`));
		}
		this.tableSelect.value = this.memory.selected ?? '';
		this.tableSelect.disabled = this.state.tables.length === 0;
		this.tableSelect.onchange = async () => {
			if (!await this.mayDiscardColumns()) {
				this.tableSelect.value = this.memory.selected ?? '';
				return;
			}
			this.memory.selected = this.tableSelect.value;
			this.drawColumns();
			if (!this.memory.tables.has(this.tableSelect.value)) {
				await this.loadColumns();
			}
		};
		return $('div.dt-section.dt-columns', undefined,
			$('div.dt-line', undefined, $('span.dt-title', undefined, 'Columns'), accSelectWrap(this.tableSelect), $('span.dt-spacer'), this.columnsHead),
			this.columnList,
			$('div.dt-line', undefined, this.columnsStatus, this.columnsButtons));
	}

	private async loadColumns(): Promise<void> {
		const table = this.memory.selected;
		if (!table) {
			return;
		}
		const mine = ++this.columnsRequest;
		DataTableView.status(this.columnsStatus, `Reading '${table}'...`);
		// in a SQLite file 'inspect_schema' only knows tables
		const sqliteView = !this.server && this.selected?.kind === 'view';
		const res = await this.host.operate({ action: sqliteView ? 'load_schema' : 'inspect_schema', tableName: table }, 'Read the columns');
		if (!this.isLast(mine, this.columnsRequest)) {
			return;
		}
		if (res.success) {
			this.memory.tables.set(table, res);
			this.drawColumns();
		} else {
			clearNode(this.columnList);
			const box = new ResultBox(this.clipboardService);
			box.show('error', res.error || 'The columns could not be read.');
			append(this.columnList, box.element);
			DataTableView.status(this.columnsStatus, `The columns of '${table}' could not be read.`, 'error');
		}
	}

	private startColumnEdit(): NonNullable<IDataTableMemory['columnEdits']> {
		const table = this.memory.selected!;
		if (this.memory.columnEdits?.table !== table) {
			const info = this.memory.tables.get(table);
			const columns = info?.tableExists ? info.columns ?? [] : this.newTableColumns(table);
			this.memory.columnEdits = { table, columns: columns.map(c => ({ ...c })), renames: new Map() };
		}
		return this.memory.columnEdits!;
	}

	/** The columns a table that does not exist yet would get. */
	private newTableColumns(table: string): ITableColumnDefinition[] {
		if (table === this.state.tables[0]?.name && this.state.rowsFrom !== 'sql' && this.state.columns.length > 0) {
			return this.state.columns;
		}
		const types = this.server ? serverColumnTypes(this.server) : SQLITE_TYPES;
		return [
			{ id: 'col_1', name: 'id', label: 'id', dataType: this.server ? 'bigint' : 'INTEGER', primaryKey: true, nullable: false },
			{ id: 'col_2', name: 'name', label: 'name', dataType: types[this.server ? 1 : 0], primaryKey: false, nullable: true }
		];
	}

	private drawColumns(): void {
		clearNode(this.columnList);
		clearNode(this.columnsHead);
		clearNode(this.columnsButtons);
		const relation = this.selected;
		if (!relation) {
			append(this.columnList, $('div.db-empty', undefined, 'Add a table or view above to see its columns.'));
			DataTableView.status(this.columnsStatus, '');
			return;
		}
		const info = this.memory.tables.get(relation.name);
		const reload = accIconButton(Codicon.refresh, 'Read the columns from the database again');
		reload.onclick = async () => {
			if (await this.mayDiscardColumns()) {
				this.drawColumns();
				await this.loadColumns();
			}
		};
		if (!info) {
			append(this.columnsHead, reload);
			append(this.columnList, $('div.db-empty', undefined, this.memory.error ? 'Not read: the database could not be read.' : 'Not read yet.'));
			DataTableView.status(this.columnsStatus, '');
			return;
		}
		const isView = (info.tableKind ?? relation.kind) === 'view';
		const missing = info.tableExists === false;
		const edits = this.memory.columnEdits?.table === relation.name ? this.memory.columnEdits : undefined;
		const columns = edits?.columns ?? (missing ? this.newTableColumns(relation.name) : info.columns ?? []);

		const copy = copyIconButton('acc-icon-btn', 'Copy the columns with their types');
		copy.onclick = () => this.clipboardService.writeText(columns.map(c => `${c.name} | ${c.dataType}${c.primaryKey ? ' | Primary key' : ''}${c.nullable === false && !c.primaryKey ? ' | Required' : ''}`).join('\n')).then(() => showCopied(copy), () => showCopied(copy, false));
		append(this.columnsHead, reload, copy);

		const apply = accButton(missing ? 'Create Table' : 'Apply Columns to Database', 'primary', { small: true, attrs: { title: 'Shows the SQL first and runs it after you confirm.', 'data-dt': 'apply-columns' } });
		const discard = accButton('Discard', 'secondary', { small: true });
		const showEdited = () => {
			const edited = this.memory.columnEdits?.table === relation.name;
			apply.style.display = edited || missing ? '' : 'none';
			discard.style.display = edited ? '' : 'none';
			DataTableView.status(this.columnsStatus, edited ? 'Changed here, not in the database yet.' : this.describeTable(relation, info), edited || missing ? 'warning' : 'info');
		};
		if (!isView) {
			const add = accButton('Add Column', 'secondary', { small: true, icon: Codicon.add, attrs: { 'data-dt': 'add-column' } });
			add.onclick = () => {
				const list = this.startColumnEdit().columns;
				let n = list.length + 1;
				while (list.some(c => c.name.toLowerCase() === `column_${n}`)) {
					n++;
				}
				list.push({ id: `col_${Date.now()}_${n}`, name: `column_${n}`, label: `column_${n}`, dataType: this.server ? serverColumnTypes(this.server)[this.server === 'postgres' || this.server === 'oracle' ? 1 : 0] : 'TEXT', primaryKey: false, nullable: true });
				this.drawColumns();
				this.columnList.scrollTop = this.columnList.scrollHeight;
			};
			apply.onclick = () => { void this.applyColumns(relation, info, missing); };
			discard.onclick = () => { this.memory.columnEdits = undefined; this.drawColumns(); };
			append(this.columnsButtons, add, discard, apply);
		}
		showEdited();

		const types = append(this.columnList, $('datalist', { id: `dt-types-${this.server ?? 'sqlite'}-${Date.now()}` }));
		for (const t of this.server ? serverColumnTypes(this.server) : SQLITE_TYPES) {
			append(types, $('option', { value: t }));
		}
		columns.forEach((c, i) => {
			const fixed = isView || Boolean(c.generated);
			const input = (value: string, label: string, onInput: (value: string) => void, attrs = {}) => {
				const el = $<HTMLInputElement>('input.acc-input.acc-input-mono', { type: 'text', spellcheck: 'false', 'aria-label': label, ...attrs });
				el.value = value;
				el.disabled = fixed;
				el.oninput = () => { onInput(el.value); showEdited(); };
				return el;
			};
			const name = input(c.name, `Name of column ${i + 1}`, value => {
				const { columns: list, renames } = this.startColumnEdit();
				const before = list[i].name;
				list[i] = { ...list[i], name: value.trim(), label: value.trim() };
				const origin = renames.get(before) ?? before;
				renames.delete(before);
				if (info.columns?.some(k => k.name === origin) && origin !== value.trim()) {
					renames.set(value.trim(), origin);
				}
			}, { 'data-dt': 'column-name' });
			const type = input(c.dataType, `Type of column ${i + 1}`, value => {
				const list = this.startColumnEdit().columns;
				list[i] = { ...list[i], dataType: value.trim() };
			}, { list: types.id, 'data-dt': 'column-type' });
			const flag = (label: string, title: string, on: boolean, disabled: boolean, change: (c: ITableColumnDefinition) => ITableColumnDefinition) => {
				const box = $<HTMLInputElement>('input', { type: 'checkbox' });
				box.checked = on;
				box.disabled = disabled;
				box.onchange = () => {
					const list = this.startColumnEdit().columns;
					list[i] = change(list[i]);
					this.drawColumns();
				};
				return $('label.dt-head', { title }, box, $('span', undefined, label));
			};
			const remove = accIconButton(Codicon.trash, `Delete column '${c.name}'. It leaves the database when you apply the columns.`);
			remove.style.visibility = fixed ? 'hidden' : '';
			remove.onclick = () => {
				const list = this.startColumnEdit().columns;
				if (list.length > 1) {
					list.splice(i, 1);
				}
				this.drawColumns();
			};
			append(this.columnList, $('div.dt-column', { title: c.generated ? 'The database computes this column.' : '' }, name, type,
				flag('Key', 'Primary key: tells one row from another', Boolean(c.primaryKey), fixed, k => ({ ...k, primaryKey: !k.primaryKey, nullable: k.primaryKey ? k.nullable : false })),
				flag('Required', 'NOT NULL: the cell can not be empty', c.nullable === false, fixed || Boolean(c.primaryKey), k => ({ ...k, nullable: k.nullable === false })),
				remove));
		});
	}

	private describeTable(relation: ITableDbRelation, info: ISqliteTableOperationResult): string {
		if (info.tableExists === false) {
			return `'${relation.name}' is not in the database yet. Set its columns, then click "Create Table".`;
		}
		const counts = `${info.columns?.length ?? 0} column(s), ${info.rowCountEstimated ? 'about ' : ''}${info.rowCount ?? 0} row(s)`;
		return (info.tableKind ?? relation.kind) === 'view' ? `${counts}. Look only: a view is a saved query, so its columns are changed in the query of the view.` : counts;
	}

	private async applyColumns(relation: ITableDbRelation, info: ISqliteTableOperationResult, missing: boolean): Promise<void> {
		const { columns, renames } = this.startColumnEdit();
		const before = missing ? [] : info.columns ?? [];
		const plan = planTableHeaderUpdate(relation.name, before, columns, renames, this.server);
		if (plan.error || plan.kind === 'none') {
			DataTableView.status(this.columnsStatus, plan.error ?? 'The table already has these columns.', plan.error ? 'error' : 'info');
			return;
		}
		const { confirmed } = await this.dialogService.confirm({
			type: plan.destructive ? 'warning' : 'info',
			message: missing ? `Create the table '${relation.name}'?` : `Change the columns of '${relation.name}'?`,
			detail: describeTableHeaderPlan(relation.name, plan, this.server),
			primaryButton: missing ? 'Create Table' : 'Apply Columns to Database',
			cancelIsDefault: plan.destructive
		});
		if (!confirmed || !await this.mayDiscardRows()) {
			return;
		}
		const mine = ++this.columnsRequest;
		DataTableView.status(this.columnsStatus, 'Writing the columns to the database...');
		const res = await this.host.operate({ action: 'update_header', tableName: relation.name, columns, ddlStatements: plan.statements }, missing ? 'Create table' : 'Apply columns to database');
		if (!this.isLast(mine, this.columnsRequest)) {
			return;
		}
		if (!res.success) {
			// a server that can not undo ALTER may have done a part of it: the columns are read again, the edits stay
			DataTableView.status(this.columnsStatus, `Not applied: ${res.error}`, 'error');
			await this.dialogService.error('The columns were not applied.', res.error);
			return;
		}
		this.memory.columnEdits = undefined;
		this.memory.tables.delete(relation.name);
		await this.loadColumns();
		if (relation.name === this.state.tables[0]?.name && this.state.rowsFrom !== 'sql') {
			await this.loadPage(true);
		}
	}

	private async mayDiscardColumns(): Promise<boolean> {
		if (!this.memory.columnEdits) {
			return true;
		}
		const { confirmed } = await this.dialogService.confirm({ type: 'warning', message: `Discard the column changes of '${this.memory.columnEdits.table}'?`, detail: 'They are not in the database yet.', primaryButton: 'Discard', cancelIsDefault: true });
		if (confirmed) {
			this.memory.columnEdits = undefined;
		}
		return confirmed;
	}

	// ---- the data ----

	private dataSection(): HTMLElement {
		const size = $<HTMLSelectElement>('select', { 'aria-label': 'Rows per page' });
		for (const n of PAGE_SIZES) {
			append(size, $('option', { value: String(n) }, `${n} rows`));
		}
		size.value = String(PAGE_SIZES.includes(this.state.pageSize) ? this.state.pageSize : 50);
		size.onchange = () => this.turnPage(() => { this.state.pageSize = Number(size.value); this.memory.pageNumber = 1; this.save(); }, () => { size.value = String(this.state.pageSize); });
		const wrap = accSelectWrap(size);
		wrap.classList.add('dt-page-size');
		const previous = accIconButton(Codicon.chevronLeft, 'Previous page', { 'data-dt': 'previous' });
		previous.onclick = () => { if (this.memory.pageNumber > 1) { this.turnPage(() => { this.memory.pageNumber--; }); } };
		const next = accIconButton(Codicon.chevronRight, 'Next page', { 'data-dt': 'next' });
		next.onclick = () => { if (this.memory.pageNumber < this.pageCount()) { this.turnPage(() => { this.memory.pageNumber++; }); } };
		return $('div.dt-section.dt-data', undefined,
			$('div.dt-line', undefined, $('span.dt-title', undefined, 'Data'), this.dataTitle, this.dataButtons),
			this.grid,
			$('div.dt-line', undefined, this.dataStatus, wrap, previous, this.pageText, next));
	}

	private get fromSql(): boolean {
		return this.state.rowsFrom === 'sql';
	}

	private totalRows(): number {
		return this.fromSql ? this.state.rows.length : this.memory.page?.rowCount ?? this.state.rows.length;
	}

	private pageCount(): number {
		return Math.max(1, Math.ceil(this.totalRows() / this.state.pageSize));
	}

	private turnPage(change: () => void, undo?: () => void): void {
		void (async () => {
			if (this.busy || !await this.mayDiscardRows()) {
				undo?.();
				return;
			}
			change();
			if (this.fromSql) {
				this.drawData();
			} else {
				await this.loadPage(true);
			}
		})();
	}

	/** Reads a page of the first table or view. `keep`: the person asked for it, so the card keeps the rows. */
	private async loadPage(keep: boolean): Promise<boolean> {
		const first = this.state.tables[0];
		if (!first) {
			return false;
		}
		const mine = ++this.dataRequest;
		this.busy = true;
		DataTableView.status(this.dataStatus, `Reading '${first.name}'...`);
		const res = await this.host.operate({ action: 'load', tableName: first.name, limit: this.state.pageSize, offset: (this.memory.pageNumber - 1) * this.state.pageSize }, 'Read the rows');
		if (!this.isLast(mine, this.dataRequest)) {
			return false;
		}
		this.busy = false;
		if (res.success) {
			this.memory.page = res;
			this.memory.tables.set(first.name, res);
			this.memory.error = undefined;
			this.showPage(res);
			if (keep) {
				this.state.lastSynced = new Date().toISOString();
				this.save();
			}
		} else if (res.tableExists === false) {
			this.memory.page = undefined;
			this.memory.error = undefined;
			this.memory.tables.set(first.name, res);
		} else {
			this.memory.error = res.error || 'The rows could not be read.';
		}
		if (this.memory.selected === first.name && !this.memory.columnEdits) {
			this.drawColumns();
		}
		this.drawData();
		return res.success || res.tableExists === false;
	}

	/** Why the rows can not be changed here (undefined: they can). */
	private readOnlyReason(): string | undefined {
		const page = this.memory.page;
		if (this.fromSql) {
			return 'Look only: this is the result of the SQL. Show the table to change its rows.';
		}
		if (this.host.rowsReadOnlyReason) {
			return this.host.rowsReadOnlyReason;
		}
		if (!page) {
			return this.state.tables.length > 0 ? 'Click "Read again" to read the rows from the database.' : '';
		}
		return page.rowKey?.kind === 'none' || !page.rowKey ? `Look only: ${page.rowKey?.reason ?? 'the rows can not be told apart.'}` : undefined;
	}

	private get unsavedRows(): number {
		return this.cells.size + [...this.deleted].filter(i => !this.cells.has(i)).length + this.added.length;
	}

	private drawData(): void {
		clearNode(this.grid);
		clearNode(this.dataButtons);
		const first = this.state.tables[0];
		const error = this.memory.error ?? (this.fromSql && this.state.sqlOutput.startsWith('Status: FAILED') ? this.state.sqlOutput : undefined);
		DataTableView.status(this.dataTitle, this.fromSql ? 'Result of the SQL' : first ? `${first.kind === 'view' ? 'View' : 'Table'} ${first.name}` : 'Nothing to show yet');

		const showTable = accButton(`Show First ${first?.kind === 'view' ? 'View' : 'Table'}`, 'secondary', { small: true, attrs: { title: first ? `Shows the rows of '${first.name}' in place of the SQL result.` : '', 'data-dt': 'show-table' } });
		showTable.onclick = () => { this.state.rowsFrom = 'table'; this.memory.error = undefined; this.memory.pageNumber = 1; void this.loadPage(true); };
		const reload = accIconButton(Codicon.refresh, 'Read again', { 'data-dt': 'reload' });
		reload.onclick = () => { void (async () => { if (await this.mayDiscardRows()) { await (this.fromSql ? this.runSql() : this.loadPage(true)); } })(); };
		const copyMarkdown = copyIconButton('acc-icon-btn', 'Copy the rows as a Markdown table');
		copyMarkdown.onclick = () => {
			const cell = (v: unknown) => tableCellText(v).replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
			const names = this.state.columns.map(c => c.name);
			const lines = [names, names.map(() => '---'), ...this.state.rows.map(r => names.map(n => cell(r[n])))].map(l => `| ${l.join(' | ')} |`);
			return this.clipboardService.writeText(lines.join('\n')).then(() => showCopied(copyMarkdown), () => showCopied(copyMarkdown, false));
		};
		const copyJson = copyIconButton('acc-icon-btn', 'Copy the rows as JSON');
		copyJson.onclick = () => this.clipboardService.writeText(JSON.stringify(this.state.rows, null, 2)).then(() => showCopied(copyJson), () => showCopied(copyJson, false));

		const about = !this.fromSql && this.memory.page?.rowCountEstimated ? 'about ' : '';
		this.pageText.textContent = `Page ${this.memory.pageNumber} / ${this.pageCount()}, ${about}${this.totalRows()} row(s)`;

		const reason = this.readOnlyReason();
		if (this.fromSql && first) {
			append(this.dataButtons, showTable);
		}
		if (reason === undefined && !error) {
			const add = accButton('Add Row', 'secondary', { small: true, icon: Codicon.add, className: 'anyagent-table-add-row' });
			add.onclick = () => {
				this.added.push({});
				this.drawData();
				this.grid.scrollTop = this.grid.scrollHeight;
			};
			const discard = accButton('Discard', 'secondary', { small: true, className: 'anyagent-table-discard-rows' });
			discard.onclick = () => { this.clearRowChanges(); this.drawData(); };
			const saveRows = accButton('Save Changes', 'primary', { small: true, icon: Codicon.save, className: 'anyagent-table-save-rows' });
			saveRows.onclick = () => { void this.saveRows(); };
			this.onRowsChanged = () => {
				const n = this.unsavedRows;
				discard.style.display = saveRows.style.display = n > 0 ? '' : 'none';
				DataTableView.status(this.dataStatus, n > 0 ? `${n} change(s) not saved yet.` : 'Click a cell to change it.', n > 0 ? 'warning' : 'info');
				this.host.setUnsaved(n > 0);
			};
			append(this.dataButtons, discard, saveRows, add);
			this.onRowsChanged();
		} else {
			this.onRowsChanged = undefined;
			DataTableView.status(this.dataStatus, reason ?? '');
		}
		append(this.dataButtons, reload, copyMarkdown, copyJson);

		if (error) {
			const box = new ResultBox(this.clipboardService);
			box.show('error', error);
			append(this.grid, box.element);
			DataTableView.status(this.dataStatus, this.fromSql ? 'The SQL failed.' : 'The rows could not be read.', 'error');
			return;
		}
		const missing = !this.fromSql && first && this.memory.tables.get(first.name)?.tableExists === false;
		if (missing || this.state.columns.length === 0) {
			append(this.grid, $('div.db-empty', undefined, missing ? `'${first.name}' is not in the database yet.` : this.fromSql ? 'The SQL returned no rows.' : first ? 'No rows read yet.' : 'Add a table or view, or run an SQL statement.'));
			return;
		}
		this.drawGrid(reason === undefined);
	}

	private onRowsChanged: (() => void) | undefined;

	private drawGrid(editable: boolean): void {
		const columns = this.state.columns;
		const offset = (this.memory.pageNumber - 1) * this.state.pageSize;
		// the SQL result is here as a whole; of a table only the page that was read
		const rows = this.fromSql || this.state.rows.length > this.state.pageSize ? this.state.rows.slice(offset, offset + this.state.pageSize) : this.state.rows;
		const definitions = new Map((this.memory.page?.columns ?? []).map(c => [c.name, c]));
		const key = this.memory.page?.rowKey;

		const head = $('tr', undefined, $('th', undefined, '#'), ...(editable ? [$('th')] : []),
			...columns.map(c => $('th', { title: `${c.name}: ${c.dataType}` }, c.name, $('span.dt-type', undefined, `${c.dataType}${c.primaryKey ? ', key' : ''}${editable && c.nullable === false && !c.primaryKey ? ', required' : ''}`))));
		const body = $('tbody');

		const input = (column: ITableColumnDefinition, mode: 'insert' | 'update', value: string, original: string | undefined, label: string, onInput: (value: string) => void) => {
			const el = $<HTMLInputElement>('input.anyagent-table-cell-input', { type: 'text', spellcheck: 'false', 'aria-label': label });
			el.value = value;
			el.style.minWidth = `${Math.min(40, Math.max(6, value.length)) + 2}ch`;
			const check = () => {
				const changed = mode === 'insert' ? el.value !== '' : el.value !== original;
				const parsed = changed && key ? cellInputValue(el.value, column, key, mode, this.server) : undefined;
				const wrong = parsed?.kind === 'error' ? parsed.error : undefined;
				el.setAttribute('aria-invalid', String(!!wrong));
				el.title = wrong ?? el.value;
				el.parentElement?.classList.toggle('dt-changed', mode === 'update' && changed);
			};
			el.oninput = () => { onInput(el.value); check(); this.onRowsChanged?.(); };
			return { el, check };
		};

		rows.forEach((row, i) => {
			const removed = this.deleted.has(i);
			const line = $(`tr${removed ? '.dt-deleted' : ''}`, undefined, $('td', undefined, String(offset + i + 1)));
			if (editable) {
				const button = accIconButton(removed ? Codicon.discard : Codicon.trash, removed ? 'Keep this row' : 'Delete this row (when you save the changes)', undefined, 'anyagent-table-row-action');
				button.onclick = () => {
					if (!this.deleted.delete(i)) {
						this.deleted.add(i);
					}
					this.drawData();
				};
				append(line, $('td', undefined, button));
			}
			for (const c of columns) {
				const definition = definitions.get(c.name);
				const text = tableCellText(row[c.name]);
				const isNull = row[c.name] === null || row[c.name] === undefined;
				if (editable && !removed && definition && !definition.generated && !isReadOnlyCellType(definition.dataType, this.server)) {
					const { el, check } = input(definition, 'update', this.cells.get(i)?.[c.name] ?? text, text, `${c.name}, row ${offset + i + 1}`, value => {
						const cells = { ...this.cells.get(i) };
						if (value === text) {
							delete cells[c.name];
						} else {
							cells[c.name] = value;
						}
						if (Object.keys(cells).length > 0) {
							this.cells.set(i, cells);
						} else {
							this.cells.delete(i);
						}
					});
					el.placeholder = isNull ? 'NULL' : '';
					append(line, $('td', { 'data-col': c.name }, el));
					check();
				} else {
					append(line, $(`td${isNull ? '.dt-null' : ''}`, { title: text, 'data-col': c.name }, isNull ? 'NULL' : text));
				}
			}
			append(body, line);
		});
		if (editable && key) {
			this.added.forEach((cells, i) => {
				const button = accIconButton(Codicon.close, 'Remove this new row', undefined, 'anyagent-table-row-action');
				button.onclick = () => { this.added.splice(i, 1); this.drawData(); };
				const line = $('tr.dt-new', undefined, $('td', undefined, 'New'), $('td', undefined, button));
				for (const c of columns) {
					const definition = definitions.get(c.name);
					if (!definition || definition.generated || isReadOnlyCellType(definition.dataType, this.server)) {
						append(line, $('td.dt-null', undefined, 'not editable'));
						continue;
					}
					const { el, check } = input(definition, 'insert', cells[c.name] ?? '', undefined, `${c.name}, new row ${i + 1}`, value => { cells[c.name] = value; });
					const empty = cellInputValue('', definition, key, 'insert', this.server);
					el.placeholder = empty.kind === 'omit' ? (definition.defaultValue && !definition.autoValue ? `default: ${definition.defaultValue}` : 'automatic') : empty.kind === 'value' ? 'NULL' : 'required';
					append(line, $('td', { 'data-col': c.name }, el));
					check();
				}
				append(body, line);
			});
		}
		append(this.grid, $('table', undefined, $('thead', undefined, head), body));
		if (rows.length === 0 && this.added.length === 0) {
			append(this.grid, $('div.db-empty', undefined, this.fromSql ? 'The SQL returned no rows.' : 'There are no rows.'));
		}
	}

	private clearRowChanges(): void {
		this.cells.clear();
		this.deleted.clear();
		this.added = [];
		this.host.setUnsaved(false);
	}

	private async mayDiscardRows(): Promise<boolean> {
		const n = this.unsavedRows;
		if (n === 0) {
			return true;
		}
		const { confirmed } = await this.dialogService.confirm({ type: 'warning', message: `Discard ${n} row change(s)?`, detail: 'They are not in the database yet.', primaryButton: 'Discard', cancelIsDefault: true });
		if (confirmed) {
			this.clearRowChanges();
		}
		return confirmed;
	}

	private async saveRows(): Promise<void> {
		const page = this.memory.page;
		if (this.busy || !page?.rowKey || this.unsavedRows === 0) {
			return;
		}
		const offset = (this.memory.pageNumber - 1) * this.state.pageSize;
		const at = (i: number) => ({ original: this.state.rows[i], rowid: page.rowIds?.[i] ?? undefined, label: `Row ${offset + i + 1}` });
		const changes: ITableRowChange[] = [
			...[...this.deleted].sort((a, b) => a - b).map(i => ({ kind: 'delete' as const, ...at(i) })),
			...[...this.cells].filter(([i]) => !this.deleted.has(i)).sort(([a], [b]) => a - b).map(([i, cells]) => ({ kind: 'update' as const, ...at(i), cells })),
			...this.added.map((cells, i) => ({ kind: 'insert' as const, cells, label: `New row ${i + 1}` }))
		];
		const plan = planTableRowEdits(page.tableName, page.columns ?? [], page.rowKey, changes, this.server);
		if (plan.errors.length > 0) {
			DataTableView.status(this.dataStatus, `Not saved: ${plan.errors.join(' ')}`, 'error');
			await this.dialogService.error('Not saved. Fix these cells first.', plan.errors.join('\n'));
			return;
		}
		if (plan.statements.length === 0) {
			this.clearRowChanges();
			this.drawData();
			return;
		}
		const { confirmed } = await this.dialogService.confirm({
			type: plan.deletes > 0 ? 'warning' : 'info',
			message: `Save ${describeTableRowCounts(plan)} to '${page.tableName}'?`,
			detail: `The statements run in one transaction: if one fails, none is applied. They are written to the work log.\n\n${describeTableRowStatements(plan.statements)}`,
			primaryButton: 'Save to Database',
			cancelIsDefault: plan.deletes > 0
		});
		if (!confirmed) {
			return;
		}
		const mine = ++this.dataRequest;
		this.busy = true;
		DataTableView.status(this.dataStatus, 'Saving the changes...');
		const res = await this.host.operate({ action: 'edit_rows', tableName: page.tableName, rowStatements: plan.statements, limit: this.state.pageSize, offset }, 'Save row changes (edited by hand)');
		this.busy = false;
		if (!this.isLast(mine, this.dataRequest)) {
			return;
		}
		if (!res.success) {
			DataTableView.status(this.dataStatus, `Not saved: ${res.error}`, 'error');
			await this.dialogService.error('Nothing was saved.', `${res.error}\n\nYour changes are still on the card.`);
			return;
		}
		this.clearRowChanges();
		this.memory.page = res;
		this.memory.tables.set(page.tableName, res);
		this.showPage(res);
		this.state.lastSynced = new Date().toISOString();
		this.save();
		if (!this.memory.columnEdits) {
			this.drawColumns();
		}
		this.drawData();
	}
}
