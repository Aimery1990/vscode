/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/**
 * CI-319 (ANYAG-1292): several SQL statements in one SQLite Data Table card. They run in order; when one fails, all of
 * them are undone. Python source, part of the SQLite runner of the ticket runtime (needs `re`, `sqlite3`).
 *
 * - One statement: `several` is false and nothing here changes how it runs.
 * - PRAGMA, VACUUM, ATTACH and DETACH do not work inside a transaction: before the first and after the last other
 *   statement they run outside of it.
 * - A script with its own BEGIN / COMMIT keeps its own transactions.
 */
export const SQLITE_SCRIPT_PYTHON: readonly string[] = [
	'class SqliteScript:',
	'    SKIP = re.compile(r"(?:--[^\\n]*(?:\\n|$)|/\\*[\\s\\S]*?(?:\\*/|$)|[\\s;])+")',
	'',
	'    def __init__(self, conn, sql, res):',
	'        self.conn = conn',
	'        self.res = res',
	'        self.statements = self.split(sql)',
	'        self.several = len(self.statements) > 1',
	'        verbs = [self.verb(st) for st in self.statements]',
	'        self.own = any(v in ("BEGIN", "COMMIT", "END", "ROLLBACK", "SAVEPOINT", "RELEASE") for v in verbs)',
	'        inside = [i for i, v in enumerate(verbs) if v not in ("PRAGMA", "VACUUM", "ATTACH", "DETACH")]',
	'        self.first = inside[0] if inside else -1',
	'        self.last = inside[-1] if inside else -1',
	'        if self.several and not self.own:',
	'            conn.commit()',
	'            conn.isolation_level = None',
	'',
	'    @classmethod',
	'    def verb(cls, st):',
	'        m = cls.SKIP.match(st)',
	'        word = re.match(r"[A-Za-z]+", st[m.end():] if m else st)',
	'        return word.group(0).upper() if word else ""',
	'',
	'    # A statement ends at a ";" where SQLite says it is complete: not inside quotes, comments or the body of a trigger',
	'    @classmethod',
	'    def split(cls, sql):',
	'        out = []',
	'        start = 0',
	'        at = sql.find(";")',
	'        while at >= 0:',
	'            if sqlite3.complete_statement(sql[start:at + 1]):',
	'                out.append(sql[start:at + 1])',
	'                start = at + 1',
	'            at = sql.find(";", at + 1)',
	'        out.append(sql[start:])',
	'        # empty statements and a comment at the end are nothing to run',
	'        return [st.strip() for st in out if cls.SKIP.sub("", st, count=1)]',
	'',
	'    def run(self, i, work):',
	'        if not self.several:',
	'            return work()',
	'        saving = False',
	'        try:',
	'            if i == self.first and not self.own:',
	'                self.conn.execute("BEGIN")',
	'            out = work()',
	'            if i == self.last and not self.own:',
	'                saving = True',
	'                self.conn.execute("COMMIT")',
	'            return out',
	'        except Exception as ex:',
	'            if self.conn.in_transaction:',
	'                self.conn.rollback()',
	'            what = "The statements could not be saved" if saving else f"Statement {i + 1} of {len(self.statements)} failed"',
	'            if self.own:',
	'                note = ". The script has its own BEGIN or COMMIT: what it saved before this statement stays."',
	'            elif self.first >= 0 and i > self.last:',
	'                note = ". The statements before it are saved."',
	'            else:',
	'                self.res["rolledBack"] = True',
	'                note = ". All statements were undone, so the database is unchanged."',
	'            at = "" if saving else f"\\nStatement {i + 1}: {self.statements[i]}"',
	'            raise RuntimeError(f"{what}{note}{at}\\nOriginal error: {ex}") from ex',
	''
];
