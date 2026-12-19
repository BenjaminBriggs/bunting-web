// Bucketing is synchronous, because evaluation is: a flag read during a render
// can't await. WebCrypto's digest() is async, so this uses a small audited
// synchronous SHA-256 instead.

import { sha256 } from '@noble/hashes/sha2.js';
import { utf8 } from './bytes.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True when `id` is a UUID in 8-4-4-4-12 form, in either case. */
export function isUuid(id: string): boolean {
	return UUID.test(id);
}

/**
 * A device identifier in the form the bucketing hash uses on every platform:
 * an upper-case 8-4-4-4-12 UUID. `crypto.randomUUID()` returns lower case,
 * which would land in different buckets from the Swift and Android SDKs.
 */
export function canonicalDeviceId(id: string): string {
	if (!isUuid(id)) {
		throw new Error('device identifier must be a UUID');
	}
	return id.toUpperCase();
}

/** The contract's bucket, 1 to 100: SHA-256(`salt:id`), first 8 bytes big-endian, mod 100, plus 1. */
export function bucketFor(salt: string, identifier: string): number {
	const digest = sha256(utf8.encode(`${salt}:${identifier}`));
	let v = 0n;
	for (let i = 0; i < 8; i++) {
		v = (v << 8n) | BigInt(digest[i]!);
	}
	return Number(v % 100n) + 1;
}
