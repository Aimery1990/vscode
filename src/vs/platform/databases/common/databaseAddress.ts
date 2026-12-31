/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

/*
 * CI-316 (ANYAG-1287): the database a Data Table card is connected to. SQLite is a file path (as before); a database
 * server is an address WITHOUT its password, e.g. `postgres://ann@db.example.com:5432/shop?ssl=verify`. The address is
 * what templates, tickets, logs and outputs show; the password is only in the encrypted storage of this computer.
 */

export type DatabaseKind = 'sqlite' | 'postgres' | 'mysql' | 'mariadb' | 'oracle';
export type ServerDatabaseKind = Exclude<DatabaseKind, 'sqlite'>;

/** `on`: encrypted, the certificate is not checked; `verify`: encrypted and the certificate must be valid. */
export type DatabaseSsl = 'off' | 'on' | 'verify';

/** How the SSH server is signed in to. The secret (password, or passphrase of the key file) is never part of an address. */
export type SshSignIn = 'key' | 'agent' | 'password';

/** CI-316: the SSH server the connection goes through; `host` of the database is then as that server sees it. */
export interface ISshServer {
	readonly host: string;
	readonly port: number;
	readonly user: string;
	readonly signIn: SshSignIn;
	/** `key`: the path of the private key file. */
	readonly keyFile?: string;
}

export interface IDatabaseAddress {
	readonly kind: ServerDatabaseKind;
	readonly host: string;
	readonly port: number;
	/** Oracle: the service name, or with `sid` the SID. */
	readonly database: string;
	/** Oracle: `database` is the SID of a server that has no service name. */
	readonly sid?: boolean;
	readonly user: string;
	readonly ssl: DatabaseSsl;
	/** `verify`: a certificate file (PEM) to trust besides the known authorities. */
	readonly caFile?: string;
	readonly ssh?: ISshServer;
}

export interface IServerDatabaseInfo {
	readonly kind: ServerDatabaseKind;
	readonly label: string;
	readonly defaultPort: number;
}

export const SERVER_DATABASES: readonly IServerDatabaseInfo[] = [
	{ kind: 'postgres', label: 'PostgreSQL', defaultPort: 5432 },
	{ kind: 'mysql', label: 'MySQL', defaultPort: 3306 },
	{ kind: 'mariadb', label: 'MariaDB', defaultPort: 3306 },
	{ kind: 'oracle', label: 'Oracle', defaultPort: 1521 }
];

export function serverDatabaseInfo(kind: ServerDatabaseKind): IServerDatabaseInfo {
	return SERVER_DATABASES.find(d => d.kind === kind)!;
}

export function databaseLabel(kind: DatabaseKind): string {
	return kind === 'sqlite' ? 'SQLite' : serverDatabaseInfo(kind).label;
}

export const DEFAULT_SSH_PORT = 22;

const KIND_BY_SCHEME: Readonly<Record<string, ServerDatabaseKind>> = {
	postgres: 'postgres',
	postgresql: 'postgres',
	mysql: 'mysql',
	mysql2: 'mysql',
	mariadb: 'mariadb',
	oracle: 'oracle'
};

const SCHEME = /^(?:jdbc:)?([a-z][a-z0-9+.-]*):\/\//i;

/** `jdbc:oracle:thin:[user/password]@[tcps:][//]host:port/service` (or `:SID`): how Oracle's own tools write an address. */
const ORACLE_JDBC = /^jdbc:oracle:[a-z0-9]+:(?:([^/@]*)\/([\s\S]*)|([^@]*))@(?:(tcps?):)?(?:\/\/)?([^@]*)$/i;

/** The text with an address as Oracle's tools write it in the usual form. */
function usualForm(text: string | undefined): string {
	const raw = String(text ?? '').trim();
	const m = ORACLE_JDBC.exec(raw);
	if (!m || m[5].startsWith('(')) {
		return raw;
	}
	const encode = (part: string | undefined) => encodeURIComponent((part ?? '').replace(/^"([\s\S]*)"$/, '$1'));
	const user = m[1] ?? m[3];
	const sid = /^(\[[^\]]*\]|[^:/?]*):(\d+):([^/?]+)(.*)$/.exec(m[5]);
	const query = [sid ? 'sid=true' : '', m[4]?.toLowerCase() === 'tcps' ? 'ssl=verify' : ''].filter(Boolean).join('&');
	const rest = sid ? `${sid[1]}:${sid[2]}/${sid[3]}${sid[4]}` : m[5];
	return `oracle://${user ? `${encode(user)}${m[2] ? `:${encode(m[2])}` : ''}@` : ''}${rest}${query ? `${rest.includes('?') ? '&' : '?'}${query}` : ''}`;
}

/** True for `something://...` other than `file://`: never a file name (a Windows path has one `:` and no `//`). */
export function isNetworkAddress(text: string | undefined): boolean {
	const raw = String(text ?? '').trim();
	const m = SCHEME.exec(raw);
	return !!m && m[1].toLowerCase() !== 'file' || /^jdbc:oracle:/i.test(raw);
}

/** The kind of database `target` (the card's `tableDbPath`) names: a known server address, else a SQLite file. */
export function databaseKindOf(target: string | undefined): DatabaseKind {
	const m = SCHEME.exec(usualForm(target));
	return m ? KIND_BY_SCHEME[m[1].toLowerCase()] ?? 'sqlite' : 'sqlite';
}

export function isServerDatabase(target: string | undefined): boolean {
	return databaseKindOf(target) !== 'sqlite';
}

export interface IParsedDatabaseAddress {
	readonly address: IDatabaseAddress;
	/** The password that was in the text; it is never part of `address`. */
	readonly password?: string;
	/** Settings of the text that are not used (names only, never their values). */
	readonly ignored: readonly string[];
}

function decode(text: string): string {
	try {
		return decodeURIComponent(text);
	} catch {
		return text;
	}
}

/** Splits `user:password@` from the rest, also when the password was pasted with `/`, `?`, `#` or `@` not encoded. */
function splitUserInfo(rest: string): { readonly userInfo?: string; readonly tail: string } {
	const authority = /^[^/?#]*/.exec(rest)![0];
	const at = authority.lastIndexOf('@');
	if (at >= 0) {
		// a password with an unencoded `/`, `?` or `#` after an unencoded `@`: the part after the last `@` is the server
		const later = lastServerAt(rest);
		const isServer = /^[^@/?#:]+(:\d+)?([/?#]|$)/.test(rest.slice(at + 1));
		// `ann:p@ss/w?rd@server:3307/shop`: a whole server with its database after the last `@`, which is not in a setting
		const laterIsWhole = /^(\[[^\]]+\]|[^@/?#:]+)(:\d+)?\/|^[^@/?#:]+:\d+$/.test(rest.slice(later + 1)) && !/[?&][\w.-]+=/.test(rest.slice(at + 1, later));
		if (later > at && (!isServer || laterIsWhole)) {
			return { userInfo: rest.slice(0, later), tail: rest.slice(later + 1) };
		}
		return { userInfo: rest.slice(0, at), tail: rest.slice(at + 1) };
	}
	const later = lastServerAt(rest);
	if (later > 0) {
		const before = rest.slice(0, later);
		if (before.includes(':') && !/^[^/?#:]*:\d+[/?#]/.test(before) && !/^\[[^\]]*\]/.test(before)) {
			return { userInfo: before, tail: rest.slice(later + 1) };
		}
	}
	return { tail: rest };
}

function lastServerAt(rest: string): number {
	for (let i = rest.lastIndexOf('@'); i >= 0; i = rest.lastIndexOf('@', i - 1)) {
		if (/^(\[[^\]]+\]|[^@/?#:]+)(:\d+)?([/?#]|$)/.test(rest.slice(i + 1))) {
			return i;
		}
		if (i === 0) {
			break;
		}
	}
	return -1;
}

const PASSWORD_PARAM = /^(password|passwd|pwd|pass)$/i;

function sslOf(name: string, value: string): DatabaseSsl | undefined {
	const n = name.toLowerCase().replace(/[-_]/g, '');
	const v = value.toLowerCase().replace(/[-_]/g, '');
	if (n === 'ssl' || n === 'usessl' || n === 'tls') {
		if (['off', 'false', '0', 'no', 'disable', 'disabled'].includes(v)) {
			return 'off';
		}
		return v === 'verify' || v === 'verifyca' || v === 'verifyfull' || /"?rejectunauthorized"?\s*:\s*true/.test(v) ? 'verify' : 'on';
	}
	if (n === 'sslmode') {
		return v === 'disable' || v === 'disabled' ? 'off' : v.startsWith('verify') ? 'verify' : 'on';
	}
	if (n === 'sslaccept') {
		return v === 'strict' ? 'verify' : 'on';
	}
	return undefined;
}

const SSL_LEVEL: Readonly<Record<DatabaseSsl, number>> = { off: 0, on: 1, verify: 2 };

/** True when `a` protects the connection less than `b`. */
export function isWeakerSsl(a: DatabaseSsl, b: DatabaseSsl): boolean {
	return SSL_LEVEL[a] < SSL_LEVEL[b];
}

/**
 * Reads a server address, also one pasted from a provider (postgresql://, jdbc:mysql://, ?sslmode=require ...). Only the
 * known settings are kept; a password is returned apart, wherever it was in the text. Undefined: not a known address.
 */
export function parseDatabaseAddress(text: string | undefined): IParsedDatabaseAddress | undefined {
	const raw = usualForm(text);
	const m = SCHEME.exec(raw);
	const kind = m ? KIND_BY_SCHEME[m[1].toLowerCase()] : undefined;
	if (!m || !kind) {
		return undefined;
	}
	const { userInfo, tail } = splitUserInfo(raw.slice(m[0].length));
	let user = '';
	let password: string | undefined;
	if (userInfo !== undefined) {
		const colon = userInfo.indexOf(':');
		user = decode(colon < 0 ? userInfo : userInfo.slice(0, colon));
		password = colon < 0 ? undefined : decode(userInfo.slice(colon + 1));
	}
	const parts = /^([^/?#]*)(?:\/([^?#]*))?(?:\?([^#]*))?/.exec(tail)!;
	const hostPort = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?/.exec(parts[1])!;
	const host = decode(hostPort[1].replace(/^\[|\]$/g, '')).trim();
	const port = Number(hostPort[2]) || serverDatabaseInfo(kind).defaultPort;
	let ssl: DatabaseSsl | undefined;
	let caFile: string | undefined;
	let sid = false;
	const sshSettings = new Map<string, string>();
	const ignored: string[] = [];
	for (const pair of (parts[3] ?? '').split('&')) {
		if (!pair) {
			continue;
		}
		const eq = pair.indexOf('=');
		const name = decode(eq < 0 ? pair : pair.slice(0, eq)).trim();
		const value = eq < 0 ? '' : decode(pair.slice(eq + 1).replace(/\+/g, ' '));
		const asSsl = sslOf(name, value);
		if (asSsl) {
			// two settings (ssl=true&sslmode=verify-full): the stricter one
			ssl = ssl && isWeakerSsl(asSsl, ssl) ? ssl : asSsl;
		} else if (/^(ca|sslrootcert|sslca|ssl-ca)$/i.test(name)) {
			caFile = value.trim() || undefined;
		} else if (/^ssh(auth|key)?$/i.test(name)) {
			sshSettings.set(name.toLowerCase(), value.trim());
		} else if (kind === 'oracle' && /^sid$/i.test(name)) {
			sid = !/^(false|0)$/i.test(value.trim());
		} else if (PASSWORD_PARAM.test(name)) {
			password = password || value;
		} else if (/^(user|username)$/i.test(name)) {
			user = user || value;
		} else {
			ignored.push(name);
		}
	}
	const ssh = readSshServer(sshSettings);
	if (kind === 'oracle' && ssl === 'on') {
		// Oracle's driver has no encryption without checking the certificate
		ssl = 'verify';
	}
	return {
		address: { kind, host, port, database: decode(parts[2] ?? '').trim(), user: user.trim(), ssl: ssl ?? 'off', ...(sid ? { sid } : {}), ...(caFile ? { caFile } : {}), ...(ssh ? { ssh } : {}) },
		...(password ? { password } : {}),
		ignored
	};
}

function readSshServer(settings: ReadonlyMap<string, string>): ISshServer | undefined {
	const target = settings.get('ssh');
	if (!target) {
		return undefined;
	}
	const at = target.lastIndexOf('@');
	// `user:password@host` is read, the password is dropped
	const user = at < 0 ? '' : target.slice(0, at).split(':')[0];
	const m = /^(\[[^\]]*\]|[^:]*)(?::(\d+))?$/.exec(target.slice(at + 1));
	const auth = settings.get('sshauth');
	const signIn: SshSignIn = auth === 'agent' || auth === 'password' ? auth : 'key';
	const keyFile = signIn === 'key' ? settings.get('sshkey') : undefined;
	return { host: (m?.[1] ?? '').replace(/^\[|\]$/g, '').trim(), port: Number(m?.[2]) || DEFAULT_SSH_PORT, user: user.trim(), signIn, ...(keyFile ? { keyFile } : {}) };
}

const hostPortText = (host: string, port: number) => `${host.includes(':') ? `[${host}]` : host}:${port}`;

/** The SSH server as settings of an address; also how a switched off tunnel is kept for later. */
export function formatSshServer(ssh: ISshServer): string {
	return [
		`ssh=${encodeURIComponent(`${ssh.user ? `${ssh.user}@` : ''}${hostPortText(ssh.host, ssh.port)}`)}`,
		`sshauth=${ssh.signIn}`,
		ssh.signIn === 'key' && ssh.keyFile ? `sshkey=${encodeURIComponent(ssh.keyFile)}` : ''
	].filter(Boolean).join('&');
}

export function parseSshServer(text: string | undefined): ISshServer | undefined {
	return parseDatabaseAddress(`postgres://h/d?${text ?? ''}`)?.address.ssh;
}

/** Whose secret it is: another SSH server, user or key file never gets it. */
export function sshSecretKey(ssh: ISshServer): string {
	return `anyagent.database.ssh:${formatSshServer({ ...ssh, host: ssh.host.toLowerCase() })}`;
}

/** Whose identity it is. */
export function sshHostKeyKey(ssh: ISshServer): string {
	return `anyagent.database.sshhost:${hostPortText(ssh.host.toLowerCase(), ssh.port)}`;
}

/** `ops@bastion.example.com:22` */
export function describeSshServer(ssh: ISshServer): string {
	return `${ssh.user ? `${ssh.user}@` : ''}${hostPortText(ssh.host, ssh.port)}`;
}

/** The address as it is stored and shown: never with a password. */
export function formatDatabaseAddress(a: IDatabaseAddress): string {
	const host = a.host.includes(':') ? `[${a.host}]` : encodeURIComponent(a.host);
	const query = [
		a.sid ? 'sid=true' : '',
		a.ssl !== 'off' ? `ssl=${a.ssl}` : '',
		a.ssl !== 'off' && a.caFile ? `ca=${encodeURIComponent(a.caFile)}` : '',
		a.ssh ? formatSshServer(a.ssh) : ''
	].filter(Boolean).join('&');
	return `${a.kind}://${a.user ? `${encodeURIComponent(a.user)}@` : ''}${host}:${a.port}/${encodeURIComponent(a.database)}${query ? `?${query}` : ''}`;
}

/** A card's `tableDbPath` as it may be saved: the text of a file path unchanged, a server address without any secret. */
export function safeDatabaseTarget(target: string | undefined): string {
	const text = String(target ?? '');
	const parsed = parseDatabaseAddress(text);
	return parsed ? formatDatabaseAddress(parsed.address) : text;
}

/**
 * Whose password it is: another server, port, database or user never gets it. SSL is not part (see isWeakerSsl). Behind
 * another SSH server the same host name (`localhost`) is another database server.
 */
export function databasePasswordKey(a: IDatabaseAddress): string {
	return `anyagent.database.password:${formatDatabaseAddress({ ...a, host: a.host.toLowerCase(), ssl: 'off', caFile: undefined, ssh: undefined })}${a.ssh ? `|${hostPortText(a.ssh.host.toLowerCase(), a.ssh.port)}` : ''}`;
}

/** Short text for a status line: `ann@db.example.com:5432/shop`. */
export function describeDatabaseAddress(a: IDatabaseAddress): string {
	return `${a.user ? `${a.user}@` : ''}${a.host}:${a.port}${a.database ? `/${a.database}` : ''}${a.ssh ? ` via ${describeSshServer(a.ssh)}` : ''}`;
}

/** What is missing before a connection can be tried, in plain words. */
export function databaseAddressProblem(a: IDatabaseAddress): string | undefined {
	const missing = [
		a.host ? '' : 'Host',
		a.user ? '' : 'User',
		a.database || (a.kind !== 'postgres' && a.kind !== 'oracle') ? '' : a.kind === 'postgres' ? 'Database' : a.sid ? 'SID' : 'Service name'
	].filter(Boolean);
	if (missing.length > 0) {
		return `Fill in ${missing.join(', ')} first.`;
	}
	if (!(a.port > 0 && a.port < 65536)) {
		return 'The port must be a number from 1 to 65535.';
	}
	if (a.kind === 'oracle' && /[()=\s'"\\]/.test(`${a.host}${a.database}`)) {
		// they would be read as another setting of the connection
		return `Host and ${a.sid ? 'SID' : 'Service name'} can not contain spaces, quotes, brackets, "=" or "\\".`;
	}
	if (!a.ssh) {
		return undefined;
	}
	const missingSsh = [a.ssh.host ? '' : 'Host', a.ssh.user ? '' : 'User', a.ssh.signIn !== 'key' || a.ssh.keyFile ? '' : 'Key file'].filter(Boolean);
	if (missingSsh.length > 0) {
		return `Fill in ${missingSsh.join(', ')} of the SSH server first.`;
	}
	return a.ssh.port > 0 && a.ssh.port < 65536 ? undefined : 'The port of the SSH server must be a number from 1 to 65535.';
}

/** `text` without the password, also in its percent-encoded forms. */
export function withoutPassword(text: string, password: string | undefined): string {
	let out = text;
	if (password) {
		const forms = new Set([password, encodeURIComponent(password), encodeURI(password), JSON.stringify(password).slice(1, -1)]);
		for (const form of [...forms].sort((x, y) => y.length - x.length)) {
			// a very short password is a part of ordinary words: only where it stands alone
			out = form.length >= 4
				? out.split(form).join('••••')
				: out.replace(new RegExp(`(^|[^A-Za-z0-9])${form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'g'), '$1••••');
		}
	}
	// any other password in an address: up to the last `@` of the word, for a password can have an `@` itself
	return out.replace(/([a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s]*@/gi, '$1:••••@').replace(/(jdbc:oracle:[a-z0-9]+:[^\s/@]*)\/[^\s]*@/gi, '$1/••••@');
}
