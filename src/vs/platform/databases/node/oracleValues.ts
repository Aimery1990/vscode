/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { createSign, generateKeyPairSync, randomBytes } from 'crypto';
import { createRequire } from 'module';
import type { OracleMetaData } from 'oracledb';
import { binaryText, exactInteger } from './databaseSession.js';

/*
 * CI-316 (ANYAG-1287): values of Oracle as the text the card shows and writes back, without losing anything. The driver
 * itself makes a JavaScript Date of a time: without its microseconds and zone, and moved by an hour where the clocks of
 * this computer change.
 */

/** A date or time as it is in the database. */
export class OracleMoment {
	constructor(private readonly text: string) { }
	toString(): string { return this.text; }
	toJSON(): string { return this.text; }
}

interface IDatabaseZone {
	/** Minutes. */
	readonly dbTzOffset?: number | null;
	readonly dbTzRegion?: string | null;
}

const two = (n: number) => String(n).padStart(2, '0');
const zoneText = (minutes: number) => `${minutes < 0 ? '-' : '+'}${two(Math.trunc(Math.abs(minutes) / 60))}:${two(Math.abs(minutes) % 60)}`;

/**
 * The 7 bytes of a DATE, 11 of a TIMESTAMP (7 without a fraction) or 13 of a TIMESTAMP WITH TIME ZONE as text. `zone`: the
 * time is WITH LOCAL TIME ZONE, which the server sends in its own zone.
 */
export function oracleMomentText(b: Buffer, zone?: IDatabaseZone): string {
	let [year, month, day, hour, minute, second] = [(b[0] - 100) * 100 + b[1] - 100, b[2], b[3], b[4] - 1, b[5] - 1, b[6] - 1];
	let suffix = zone ? ` ${zone.dbTzRegion || zoneText(zone.dbTzOffset ?? 0)}` : '';
	if (b.length >= 13) {
		// the time is in UTC; a zone with a name (its number only Oracle can read) stays in UTC, which is the same moment
		const offset = b[11] & 0x80 ? 0 : (b[11] - 20) * 60 + b[12] - 60;
		const local = new Date(0);
		local.setUTCFullYear(year, month - 1, day);
		local.setUTCHours(hour, minute + offset, second);
		[year, month, day, hour, minute, second] = [local.getUTCFullYear(), local.getUTCMonth() + 1, local.getUTCDate(), local.getUTCHours(), local.getUTCMinutes(), local.getUTCSeconds()];
		suffix = ` ${zoneText(offset)}`;
	}
	const fraction = b.length >= 11 ? String(b.readUInt32BE(7)).padStart(9, '0').replace(/0+$/, '') : '';
	return `${year < 0 ? '-' : ''}${String(Math.abs(year)).padStart(4, '0')}-${two(month)}-${two(day)} ${two(hour)}:${two(minute)}:${two(second)}${fraction ? `.${fraction}` : ''}${suffix}`;
}

interface IDriverBuffer {
	readonly BaseBuffer: { prototype: { readonly caps?: IDatabaseZone; parseOracleDate(bytes: Buffer, useLocalTime?: boolean, useDbTz?: boolean): unknown } };
}

/** Makes the driver give every date and time as it is in the database. */
export function keepOracleMoments(): void {
	// a part of the driver without an interface of its own: package.json fixes its version, the tests check that this still works
	const { BaseBuffer }: IDriverBuffer = createRequire(import.meta.url)('oracledb/lib/impl/datahandlers/buffer.js');
	BaseBuffer.prototype.parseOracleDate = function (bytes, _useLocalTime, useDbTz) {
		return new OracleMoment(oracleMomentText(bytes, useDbTz ? this.caps ?? {} : undefined));
	};
}

interface IInterval {
	readonly years?: number;
	readonly months?: number;
	readonly days?: number;
	readonly hours?: number;
	readonly minutes?: number;
	readonly seconds?: number;
	/** Nanoseconds. */
	readonly fseconds?: number;
}

function intervalText(v: IInterval): string {
	const parts = [v.years, v.months, v.days, v.hours, v.minutes, v.seconds, v.fseconds];
	const sign = parts.some(p => (p ?? 0) < 0) ? '-' : '+';
	const n = (p: number | undefined) => Math.abs(p ?? 0);
	if (v.years !== undefined) {
		return `${sign}${two(n(v.years))}-${two(n(v.months))}`;
	}
	const fraction = String(n(v.fseconds)).padStart(9, '0').replace(/0+$/, '');
	return `${sign}${two(n(v.days))} ${two(n(v.hours))}:${two(n(v.minutes))}:${two(n(v.seconds))}${fraction ? `.${fraction}` : ''}`;
}

/** A 4-byte number with the digits it really has (0.1, not 0.10000000149011612). */
function shortFloat(value: number): number {
	for (let digits = 1; digits < 9; digits++) {
		const short = Number(value.toPrecision(digits));
		if (Math.fround(short) === value) {
			return short;
		}
	}
	return value;
}

/** One value as the card has it. */
export function oracleCell(value: unknown, column: OracleMetaData): unknown {
	const type = column.dbTypeName ?? '';
	if (value === null || value === undefined) {
		return null;
	}
	if (type === 'JSON') {
		return JSON.stringify(value);
	}
	if (typeof value === 'string') {
		// Oracle writes 0.1 as .1
		return type !== 'NUMBER' ? value : column.scale === 0 && column.precision ? exactInteger(value) : value.replace(/^(-?)\./, (_, sign) => `${sign}0.`);
	}
	if (typeof value === 'number') {
		return type === 'BINARY_FLOAT' ? shortFloat(value) : Number.isFinite(value) ? value : String(value);
	}
	if (typeof value !== 'object') {
		return value;
	}
	if (value instanceof OracleMoment) {
		return value.toString();
	}
	if (Buffer.isBuffer(value)) {
		return binaryText(value.length);
	}
	if (ArrayBuffer.isView(value)) {
		// a VECTOR
		return JSON.stringify(Array.from(value as Float64Array));
	}
	if (type.startsWith('INTERVAL')) {
		return intervalText(value as IInterval);
	}
	const length = (value as { readonly length?: unknown }).length;
	return type === 'BLOB' && typeof length === 'number' ? binaryText(length) : `(${type.toLowerCase() || 'object'})`;
}

function der(tag: number, ...parts: Buffer[]): Buffer {
	const body = Buffer.concat(parts);
	const size = body.length < 128 ? [body.length] : body.length < 256 ? [0x81, body.length] : [0x82, body.length >> 8, body.length & 0xff];
	return Buffer.concat([Buffer.from([tag, ...size]), body]);
}

/**
 * The certificates to trust as the driver takes them: it only reads a file that also has a certificate and a key of the
 * person. So one that means nothing is made for this connection; a server that asks for a real one refuses it.
 */
export function oracleTrust(ca: string): string {
	const trusted = ca.match(/-----BEGIN (?:TRUSTED |X509 )?CERTIFICATE-----[\s\S]*?-----END (?:TRUSTED |X509 )?CERTIFICATE-----/g) ?? [];
	const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
	const signature = der(0x30, Buffer.from('06082a8648ce3d040302', 'hex'));
	const name = der(0x30, der(0x31, der(0x30, Buffer.from('0603550403', 'hex'), der(0x0c, Buffer.from(`unused-${randomBytes(8).toString('hex')}`)))));
	const time = (text: string) => der(0x18, Buffer.from(text));
	const body = der(0x30, der(0xa0, der(2, Buffer.from([2]))), der(2, Buffer.from([1])), signature, name, der(0x30, time('20200101000000Z'), time('20990101000000Z')), name, publicKey.export({ type: 'spki', format: 'der' }));
	const own = der(0x30, body, signature, der(3, Buffer.from([0]), createSign('sha256').update(body).sign(privateKey)));
	return [`-----BEGIN CERTIFICATE-----\n${own.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----`, privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().trim(), ...trusted, ''].join('\n');
}
