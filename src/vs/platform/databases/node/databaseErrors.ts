/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { databaseLabel, IDatabaseAddress } from '../common/databaseAddress.js';

/** An error whose text is already in plain words. */
export class PlainDatabaseError extends Error {
	constructor(message: string, readonly original?: unknown) {
		super(message);
	}
}

interface IDriverError {
	readonly message?: string;
	readonly code?: string;
	readonly errno?: number;
	readonly sqlMessage?: string;
	readonly detail?: string;
	readonly hint?: string;
	readonly position?: string;
	readonly errors?: readonly unknown[];
}

/** The complete original error of the driver or the server. */
export function rawDatabaseError(err: unknown): string {
	if (err instanceof PlainDatabaseError) {
		return err.original ? `${err.message}\nOriginal error: ${rawDatabaseError(err.original)}` : err.message;
	}
	const e = (err && typeof err === 'object' ? err : { message: String(err) }) as IDriverError;
	const inner = e.message || (Array.isArray(e.errors) ? e.errors.map(x => rawDatabaseError(x)).join('; ') : '') || String(e.code ?? 'Unknown error');
	return [
		`${inner}${e.code && !inner.includes(e.code) ? ` (${e.code})` : ''}`,
		e.detail ? `Detail: ${e.detail}` : '',
		e.hint ? `Hint: ${e.hint}` : ''
	].filter(Boolean).join('\n');
}

/** One plain sentence for the errors people meet when they connect, always followed by the original error. */
export function describeDatabaseError(err: unknown, a: IDatabaseAddress, phase: 'connect' | 'work', hasPassword: boolean): { readonly text: string; readonly signInFailed?: boolean } {
	const raw = rawDatabaseError(err);
	if (err instanceof PlainDatabaseError) {
		return { text: raw };
	}
	const e = (err && typeof err === 'object' ? err : {}) as IDriverError;
	const code = String(e.code ?? (Array.isArray(e.errors) ? (e.errors[0] as IDriverError | undefined)?.code : undefined) ?? '');
	const server = `${a.host}:${a.port}`;
	let plain: string | undefined;
	let signInFailed = false;
	if (/no pg_hba\.conf entry.*(no encryption|SSL off)/i.test(raw) || /insecure transport|SSL connection is required|requires? (an )?(SSL|secure|encrypted)|SSL\/TLS required/i.test(raw)) {
		plain = 'The server only accepts encrypted connections: set SSL to "On".';
	} else if (code === 'PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED') {
		plain = 'This server takes the password only over an encrypted connection: set SSL to "On".';
	} else if (a.kind === 'oracle' && a.ssl !== 'off' && /wrong.version.number|packet length too long|disconnected before secure TLS/i.test(raw)) {
		plain = `${server} does not offer encrypted connections. Oracle has another port for them, often 2484: fill it in, or set SSL to "Off".`;
	} else if (/does not support SSL|does not support secure/i.test(raw) || code === 'HANDSHAKE_NO_SSL_SUPPORT') {
		plain = 'The server does not offer encrypted connections: set SSL to "Off", or switch SSL on at the server.';
	} else if (/self.signed certificate|unable to (verify|get)|certificate has expired|Hostname\/IP does not match|ERR_TLS_CERT|NJS-508/i.test(`${raw} ${code}`)) {
		plain = a.kind === 'oracle' ? 'The certificate of the server could not be confirmed. Choose the certificate file of its authority, and check that the host is the name the certificate was made for.' : 'The certificate of the server could not be confirmed. Choose the certificate file of its authority, or set SSL to "On" (encrypted, without checking the certificate).';
	} else if (code === '28P01' || code === '28000' || code === 'ER_ACCESS_DENIED_ERROR' || code === 'ER_ACCESS_DENIED_NO_PASSWORD_ERROR' || code === 'ER_NOT_SUPPORTED_AUTH_MODE' || code === 'ORA-01017' || code === 'ORA-01005' || /SCRAM.*password/i.test(raw)) {
		plain = hasPassword
			? `The server did not accept the user "${a.user}" with this password.`
			: `The server asks for a password, and none is saved on this computer for "${a.user}" at ${server}. Enter it in the connection settings of the card.`;
		signInFailed = true;
	} else if (code === '3D000' || code === 'ER_BAD_DB_ERROR') {
		plain = `The server has no database named "${a.database}".`;
	} else if (code === 'ORA-28000' || code === 'ORA-28001') {
		plain = code === 'ORA-28000' ? `The server has locked the user "${a.user}". Its administrator can unlock it.` : `The password of "${a.user}" has expired. Set a new one with an Oracle tool, or ask the administrator of the server.`;
	} else if (/ORA-12514|ORA-12505|NJS-518|NJS-519/.test(raw)) {
		plain = `The server has no ${a.sid ? 'SID' : 'service name'} "${a.database}". Check the name, and whether it is a ${a.sid ? 'service name instead of a SID' : 'SID instead of a service name'}.`;
	} else if (code === 'ORA-00942' || code === 'ORA-00904') {
		plain = `Oracle does not know ${code === 'ORA-00942' ? 'this table or view (or the user may not read it)' : 'this column'}. It reads a name without quotes in capitals: a name with small letters needs double quotes.`;
	} else if (code === 'ER_DBACCESS_DENIED_ERROR') {
		plain = `The user "${a.user}" may not use the database "${a.database}" (or it does not exist).`;
	} else if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
		plain = `The server "${a.host}" was not found. Check the host name and the network.`;
	} else if (code === 'ECONNREFUSED') {
		plain = `Nothing answers at ${server}. Check the host and the port, and that the ${databaseLabel(a.kind)} server is running.`;
	} else if (code === 'ETIMEDOUT' || code === 'EHOSTUNREACH' || code === 'ENETUNREACH' || /timeout expired|connection timeout|connect ETIMEDOUT/i.test(raw)) {
		plain = `${server} did not answer in time. Check the host, the port, and whether a firewall or VPN is in the way.`;
	} else if (code === '25006' || code === 'ER_CANT_EXECUTE_IN_READ_ONLY_TRANSACTION' || code === 'ORA-01456') {
		plain = 'This statement changes the database, and it was run as read-only, so the database refused it.';
	} else if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'PROTOCOL_CONNECTION_LOST' || code === 'NJS-500' || /Connection terminated/i.test(raw)) {
		plain = phase === 'connect' ? `${server} closed the connection. Check that ${a.kind === 'oracle' ? 'an' : 'a'} ${databaseLabel(a.kind)} server listens there${a.kind === 'oracle' && a.ssl === 'off' ? ', and whether this port only takes encrypted connections (SSL)' : ''}.` : 'The connection to the database was lost.';
	} else if (phase === 'connect') {
		plain = `Could not connect to ${server}.`;
	}
	return { text: plain ? `${plain}\nOriginal error: ${raw}` : raw, ...(signInFailed ? { signInFailed } : {}) };
}
