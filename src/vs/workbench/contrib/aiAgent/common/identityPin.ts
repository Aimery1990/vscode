/*---------------------------------------------------------------------------------------------
 *  Copyright (c) 2026 Urbay Inc. All rights reserved.
 *--------------------------------------------------------------------------------------------*/

import { fromHex, randomBytes, toHex } from './agentProtection.js';

/*
 * CI-216 (ANYAG-0927): the identity check before the user allows a protected location or shows the protected list.
 * A 6-digit PIN set the first time it is needed. Only a slow salted hash is stored: PBKDF2-HMAC-SHA256 with 600,000
 * iterations (Web Crypto), a random 16-byte salt, and the installation's secret key as a pepper (so the stored hash
 * alone cannot be tried offline). The PIN itself is never stored or logged.
 * Wrong tries: the 2nd waits 1 s, the 3rd 2 s, the 4th 4 s; the 5th locks the check for 5 minutes.
 * On a Mac with Touch ID the system check can be used instead; the PIN always works too (see IPlatformIdentity).
 */

export const PIN_LENGTH = 6;
export const PIN_ITERATIONS = 600_000;
export const PIN_MAX_TRIES = 5;
export const PIN_LOCK_MS = 5 * 60_000;

export interface IPinHash {
	readonly v: 1;
	readonly alg: 'pbkdf2-sha256';
	readonly iter: number;
	/** hex */
	readonly salt: string;
	/** hex, 32 bytes */
	readonly hash: string;
}

/** A PIN is exactly 6 digits. */
export function isValidPin(pin: string): boolean {
	return new RegExp(`^\\d{${PIN_LENGTH}}$`).test(pin);
}

/** Why a new PIN is not accepted ('' when it is). */
export function newPinProblem(pin: string, repeat: string): string {
	if (!isValidPin(pin)) {
		return `The PIN must be exactly ${PIN_LENGTH} digits.`;
	}
	if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) {
		return 'Choose a PIN that is harder to guess (not all the same digit, not 123456).';
	}
	if (pin !== repeat) {
		return 'The two PINs are not the same.';
	}
	return '';
}

async function derive(pin: string, salt: Uint8Array, iterations: number, pepper: Uint8Array | undefined): Promise<Uint8Array> {
	const subtle = globalThis.crypto.subtle;
	const material = await subtle.importKey('raw', new TextEncoder().encode(pin) as BufferSource, 'PBKDF2', false, ['deriveBits']);
	const fullSalt = new Uint8Array(salt.length + (pepper?.length ?? 0));
	fullSalt.set(salt, 0);
	if (pepper) {
		fullSalt.set(pepper, salt.length);
	}
	const bits = await subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fullSalt as BufferSource, iterations }, material, 256);
	return new Uint8Array(bits);
}

/** The stored form of a new PIN. */
export async function hashPin(pin: string, pepper?: Uint8Array, iterations = PIN_ITERATIONS): Promise<IPinHash> {
	if (!isValidPin(pin)) {
		throw new Error(`A PIN must be ${PIN_LENGTH} digits.`);
	}
	const salt = randomBytes(16);
	return { v: 1, alg: 'pbkdf2-sha256', iter: iterations, salt: toHex(salt), hash: toHex(await derive(pin, salt, iterations, pepper)) };
}

/** True when `pin` is the PIN of `stored` (compared in constant time). */
export async function verifyPinHash(pin: string, stored: IPinHash, pepper?: Uint8Array): Promise<boolean> {
	if (!isValidPin(pin) || stored.v !== 1 || stored.alg !== 'pbkdf2-sha256') {
		return false;
	}
	const got = await derive(pin, fromHex(stored.salt), stored.iter, pepper);
	const want = fromHex(stored.hash);
	let diff = got.length ^ want.length;
	for (let i = 0; i < Math.max(got.length, want.length); i++) {
		diff |= (got[i] ?? 0) ^ (want[i] ?? 0);
	}
	return diff === 0;
}

/** A stored PIN hash read back (undefined: none or not valid). */
export function readPinHash(raw: string | undefined): IPinHash | undefined {
	try {
		const o = JSON.parse(raw || 'null') as IPinHash | null;
		return o && o.v === 1 && o.alg === 'pbkdf2-sha256' && typeof o.salt === 'string' && typeof o.hash === 'string' && Number.isFinite(o.iter) && o.iter >= 1000 ? o : undefined;
	} catch {
		return undefined;
	}
}

// ---------------------------------------------------------------------------------------------------------------------
// Wrong tries
// ---------------------------------------------------------------------------------------------------------------------

export interface IPinTries {
	/** Wrong tries in a row. */
	readonly fails: number;
	readonly lastFailAt: number;
	/** Epoch ms the lock ends. */
	readonly lockedUntil?: number;
}

export const NO_TRIES: IPinTries = { fails: 0, lastFailAt: 0 };

/** The wait after `fails` wrong tries in a row: 0, 1 s, 2 s, 4 s (then the lock). */
export function waitAfterFails(fails: number): number {
	return fails <= 1 ? 0 : 1000 * 2 ** (fails - 2);
}

/** Whether a try may be made now: locked (and until when), or how long to wait first. */
export function pinTryState(t: IPinTries, now: number): { readonly locked: boolean; readonly lockedUntil?: number; readonly waitMs: number; readonly triesLeft: number } {
	if (t.lockedUntil !== undefined && t.lockedUntil > now) {
		return { locked: true, lockedUntil: t.lockedUntil, waitMs: t.lockedUntil - now, triesLeft: 0 };
	}
	const fails = t.lockedUntil !== undefined ? 0 : t.fails;
	const wait = Math.max(0, t.lastFailAt + waitAfterFails(fails) - now);
	return { locked: false, waitMs: fails > 0 ? wait : 0, triesLeft: PIN_MAX_TRIES - fails };
}

/** The tries after a wrong PIN (the 5th in a row locks for 5 minutes). */
export function afterWrongPin(t: IPinTries, now: number): IPinTries {
	const fails = (t.lockedUntil !== undefined && t.lockedUntil <= now ? 0 : t.fails) + 1;
	return fails >= PIN_MAX_TRIES ? { fails, lastFailAt: now, lockedUntil: now + PIN_LOCK_MS } : { fails, lastFailAt: now };
}

export function readPinTries(raw: string | undefined): IPinTries {
	try {
		const o = JSON.parse(raw || 'null') as IPinTries | null;
		return o && Number.isFinite(o.fails) && Number.isFinite(o.lastFailAt) ? o : NO_TRIES;
	} catch {
		return NO_TRIES;
	}
}

/** The plain sentence of a try that may not be made now ('' when it may). */
export function pinWaitText(state: { readonly locked: boolean; readonly waitMs: number }): string {
	if (state.locked) {
		const min = Math.max(1, Math.ceil(state.waitMs / 60_000));
		return `Too many wrong PINs. Try again in ${min} minute${min === 1 ? '' : 's'}.`;
	}
	if (state.waitMs > 0) {
		const s = Math.max(1, Math.ceil(state.waitMs / 1000));
		return `Wait ${s} second${s === 1 ? '' : 's'} before the next try.`;
	}
	return '';
}

/**
 * A system identity check besides the PIN: Touch ID on a Mac today; Windows Hello could be added the same way. The
 * window registers what it has (electron-browser); nothing is registered on the web or when the computer has none.
 */
export interface IPlatformIdentity {
	/** "Touch ID" */
	readonly label: string;
	readonly available: () => Promise<boolean>;
	/** True when the user passed the system check. `reason` is shown by the system ("approve a protected location"). */
	readonly verify: (reason: string) => Promise<boolean>;
}

/** The text that explains how a forgotten PIN is reset. */
export const PIN_RECOVERY_TEXT = 'Forgot your PIN? Sign out of your AnyAgent account and sign in again (Account Profile). After you sign in again on this computer you can set a new PIN without the old one. Grants on protected locations end when you do this.';
