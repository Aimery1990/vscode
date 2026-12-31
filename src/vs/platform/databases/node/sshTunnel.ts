/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { homedir } from 'os';
import type { AuthenticationType, ClientChannel, ConnectConfig, ParsedKey, ServerHostKeyAlgorithm } from 'ssh2';
import type { Duplex } from 'stream';
import { describeSshServer, ISshServer } from '../common/databaseAddress.js';
import { IDatabaseResponse, ISshHostKey } from '../common/databases.js';
import { PlainDatabaseError } from './databaseErrors.js';

/*
 * CI-316 (ANYAG-1287): the way to a database server through an SSH server. Nothing of the person (user, password, key) is
 * sent before the SSH server has shown the identity a person confirmed.
 */

interface ISshErrorDetails {
	/** `database`: the SSH server is fine, it could not reach the database. */
	readonly part?: 'ssh' | 'database';
	readonly signInFailed?: boolean;
	readonly hostKey?: IDatabaseResponse['sshHostKey'];
}

export class SshTunnelError extends PlainDatabaseError {
	readonly part: 'ssh' | 'database';
	readonly signInFailed: boolean;
	readonly hostKey: IDatabaseResponse['sshHostKey'];

	constructor(message: string, original?: unknown, details: ISshErrorDetails = {}) {
		super(message, original);
		this.part = details.part ?? 'ssh';
		this.signInFailed = details.signInFailed ?? false;
		this.hostKey = details.hostKey;
	}
}

export interface ISshTunnel {
	/** Set when the SSH connection broke after it was open. */
	readonly lost: SshTunnelError | undefined;
	/** A new connection to `host`:`port` as the SSH server sees them. */
	openStream(host: string, port: number): Promise<Duplex>;
}

export interface ISshTunnelOptions {
	readonly ssh: ISshServer;
	readonly secret: string | undefined;
	readonly hostKey: ISshHostKey | undefined;
	readonly timeoutMs: number;
	/** Gets, before connecting, what closes the connection at once. */
	readonly onDestroyer: (destroy: () => void) => void;
}

/** The identity in the raw key a server sends: its type is the first text in it. */
export function sshHostKeyOf(key: Buffer): ISshHostKey {
	const length = key.length >= 4 ? key.readUInt32BE(0) : 0;
	return { type: key.subarray(4, 4 + length).toString('latin1'), fingerprint: `SHA256:${createHash('sha256').update(key).digest('base64').replace(/=+$/, '')}` };
}

/** Ask only for the kind of key that was confirmed, else a server with several keys could look like a changed one. */
function algorithmsFor(type: string): ServerHostKeyAlgorithm[] {
	return type === 'ssh-rsa' ? ['rsa-sha2-512', 'rsa-sha2-256', 'ssh-rsa'] : [type as ServerHostKeyAlgorithm];
}

async function signInSettings(ssh: ISshServer, secret: string | undefined, parseKey: (data: Buffer, passphrase?: string) => ParsedKey | ParsedKey[] | Error): Promise<{ readonly config: ConnectConfig; readonly methods: AuthenticationType[] }> {
	if (ssh.signIn === 'password') {
		if (!secret) {
			throw new SshTunnelError(`The password of the SSH server ${describeSshServer(ssh)} is not saved on this computer. Type it in the connection settings of the card.`, undefined, { signInFailed: true });
		}
		return { config: { password: secret, tryKeyboard: true }, methods: ['password', 'keyboard-interactive'] };
	}
	if (ssh.signIn === 'agent') {
		const agent = process.env['SSH_AUTH_SOCK'] || (process.platform === 'win32' ? '\\\\.\\pipe\\openssh-ssh-agent' : undefined);
		if (!agent) {
			throw new SshTunnelError('No SSH agent is running on this computer. Start it, or sign in with a key file or a password.');
		}
		return { config: { agent }, methods: ['agent'] };
	}
	const path = (ssh.keyFile ?? '').replace(/^~(?=[\\/])/, homedir());
	let privateKey: Buffer;
	try {
		privateKey = await fs.readFile(path);
	} catch (err) {
		throw new SshTunnelError(`The SSH key file could not be read: ${ssh.keyFile}`, err);
	}
	const notPrivate = `${ssh.keyFile} is not a private SSH key AnyAgent can read. Choose the private key file, not the one that ends with .pub.`;
	const parsed = parseKey(privateKey, secret);
	const key = Array.isArray(parsed) ? parsed[0] : parsed;
	if (key instanceof Error) {
		if (/no passphrase given/i.test(key.message)) {
			throw new SshTunnelError(`The SSH key file ${ssh.keyFile} is protected with a passphrase, and none is saved on this computer. Type it in the connection settings of the card.`, key, { signInFailed: true });
		}
		if (secret && /passphrase|integrity|bad decrypt/i.test(key.message)) {
			throw new SshTunnelError(`The passphrase does not open the SSH key file ${ssh.keyFile}.`, key, { signInFailed: true });
		}
		throw new SshTunnelError(notPrivate, key);
	}
	if (!key?.isPrivateKey()) {
		throw new SshTunnelError(notPrivate);
	}
	return { config: { privateKey, ...(secret ? { passphrase: secret } : {}) }, methods: ['publickey'] };
}

function describeSshError(err: Error & { readonly level?: string; readonly code?: string }, ssh: ISshServer): SshTunnelError {
	const where = `${ssh.host}:${ssh.port}`;
	if (err.level === 'client-authentication') {
		const how = ssh.signIn === 'password' ? 'this password' : ssh.signIn === 'agent' ? 'the keys of the SSH agent' : 'this key file';
		return new SshTunnelError(`The SSH server did not accept the user "${ssh.user}" with ${how}.`, err, { signInFailed: true });
	}
	const text = err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN' ? `The SSH server "${ssh.host}" was not found. Check the host name and the network.`
		: err.code === 'ECONNREFUSED' ? `Nothing answers at ${where}. Check the host and the port of the SSH server.`
			: err.level === 'client-timeout' || err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH' || err.code === 'ENETUNREACH' ? `The SSH server ${where} did not answer in time. Check the host, the port, and whether a firewall or VPN is in the way.`
				: err.level === 'agent' ? 'The SSH agent of this computer could not be used.'
					: `Could not connect to the SSH server ${where}. Check that an SSH server listens there.`;
	return new SshTunnelError(text, err);
}

export async function openSshTunnel(options: ISshTunnelOptions): Promise<ISshTunnel> {
	const { ssh, hostKey } = options;
	const { Client, utils } = (await import('ssh2')).default;
	const { config, methods } = await signInSettings(ssh, options.secret, utils.parseKey);
	const client = new Client();
	options.onDestroyer(() => { try { client.destroy(); } catch { } });

	let refused: SshTunnelError | undefined;
	let lost: SshTunnelError | undefined;
	let open = false;
	const verify = (raw: Buffer): boolean => {
		const now = sshHostKeyOf(raw);
		if (!hostKey) {
			refused = new SshTunnelError(`The SSH server ${ssh.host}:${ssh.port} was not confirmed yet, so nothing was sent to it. Open the connection settings of the card and click Test Connection.\nIts key: ${now.type} ${now.fingerprint}`, undefined, { hostKey: { ...now, state: 'new' } });
		} else if (now.type !== hostKey.type || now.fingerprint !== hostKey.fingerprint) {
			refused = new SshTunnelError(changedText(ssh, hostKey, `${now.type} ${now.fingerprint}`), undefined, { hostKey: { ...now, state: 'changed' } });
		}
		return !refused;
	};
	await new Promise<void>((resolve, reject) => {
		client.on('ready', () => { open = true; resolve(); });
		client.on('error', err => {
			const known = refused ?? (hostKey && /no matching host key/i.test(err.message)
				? new SshTunnelError(changedText(ssh, hostKey, `no ${hostKey.type} key any more`), err, { hostKey: { type: '', fingerprint: '', state: 'changed' } })
				: describeSshError(err, ssh));
			if (open) {
				lost ??= new SshTunnelError(`The connection to the SSH server ${ssh.host}:${ssh.port} was lost.`, err);
			}
			reject(known);
		});
		client.on('close', () => {
			if (open) {
				lost ??= new SshTunnelError(`The connection to the SSH server ${ssh.host}:${ssh.port} was lost.`);
			}
			reject(refused ?? new SshTunnelError(`The SSH server ${ssh.host}:${ssh.port} closed the connection.`));
		});
		// a server that asks with a question instead of taking the password: only a single hidden question gets it
		client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => finish(prompts.length === 1 && !prompts[0].echo ? [options.secret ?? ''] : []));
		client.connect({
			host: ssh.host, port: ssh.port, username: ssh.user, ...config, authHandler: methods,
			readyTimeout: options.timeoutMs, keepaliveInterval: 10000, hostVerifier: verify,
			...(hostKey ? { algorithms: { serverHostKey: algorithmsFor(hostKey.type) } } : {})
		});
	});

	return {
		get lost() { return lost; },
		openStream: (host, port) => new Promise((resolve, reject) => {
			const timer = setTimeout(() => reject(new SshTunnelError(`The SSH server ${ssh.host} did not reach the database at ${host}:${port} in time. Check the host and the port as the SSH server sees them, and whether a firewall is in the way.`, undefined, { part: 'database' })), options.timeoutMs);
			client.forwardOut('127.0.0.1', 0, host, port, (err: (Error & { reason?: number | string }) | undefined, channel) => {
				clearTimeout(timer);
				if (!err) {
					resolve(asSocket(channel));
				} else if (lost) {
					reject(lost);
				} else if (/prohibited/i.test(`${err.reason} ${err.message}`) || err.reason === 1) {
					reject(new SshTunnelError(`The SSH server ${ssh.host} does not allow connections through it to ${host}:${port}. Its administrator can allow this (AllowTcpForwarding).`, err));
				} else {
					reject(new SshTunnelError(`The SSH server ${ssh.host} could not reach the database at ${host}:${port}. Host and port must be as the SSH server sees them ("localhost" is the SSH server itself), and the database must be running.`, err, { part: 'database' }));
				}
			});
		})
	};
}

function changedText(ssh: ISshServer, before: ISshHostKey, now: string): string {
	return `REFUSED: the SSH server ${ssh.host}:${ssh.port} identifies itself with another key than the one confirmed on this computer. It may be another server that wants the password. Nothing was sent to it.\nConfirmed: ${before.type} ${before.fingerprint}\nNow: ${now}\nIf the administrator says that the server was changed, click "Forget This Key" in the SSH settings of the card and test again.`;
}

/** The channel with the few socket methods a database driver calls on a connection of its own. */
function asSocket(channel: ClientChannel): Duplex {
	return Object.assign(channel, {
		setNoDelay: () => channel, setKeepAlive: () => channel, ref: () => channel, unref: () => channel,
		connect: () => { process.nextTick(() => channel.emit('connect')); return channel; }
	});
}
