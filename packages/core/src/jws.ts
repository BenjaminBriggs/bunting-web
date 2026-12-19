// Detached JWS verification (RS256, RFC 7797 with b64 false) using WebCrypto.
//
// The signature covers the exact bytes of config.json, so callers pass the
// response body's bytes (`await response.arrayBuffer()`), never text that
// was parsed and re-serialised. What the signature protects:
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/concepts/security-model/

import { base64Decode, concat, pemToDer, utf8, utf8Decoder } from './bytes.js';

export interface TrustedKey {
	kid: string;
	pem: string;
}

export interface ParsedJws {
	protectedB64: string;
	kid: string;
	signature: Uint8Array;
}

export class JwsError extends Error {}

/** Parse `<protected>..<signature>` and check the protected header strictly. */
export function parseDetachedJws(compact: string): ParsedJws {
	const parts = compact.trim().split('.');
	if (parts.length !== 3 || parts[1] !== '') {
		throw new JwsError('not a detached compact JWS');
	}
	const [protectedB64 = '', , sigB64 = ''] = parts;
	let header: unknown;
	try {
		header = JSON.parse(utf8Decoder.decode(base64Decode(protectedB64)));
	} catch {
		throw new JwsError('protected header is not base64url JSON');
	}
	if (typeof header !== 'object' || header === null || Array.isArray(header)) {
		throw new JwsError('protected header is not an object');
	}
	const h = header as Record<string, unknown>;
	if (h.alg !== 'RS256') {
		throw new JwsError('alg must be RS256');
	}
	if (h.b64 !== false) {
		throw new JwsError('b64 must be false');
	}
	if (!Array.isArray(h.crit) || h.crit.length !== 1 || h.crit[0] !== 'b64') {
		throw new JwsError('crit must be exactly ["b64"]');
	}
	if (typeof h.kid !== 'string' || !h.kid) {
		throw new JwsError('missing kid');
	}
	let signature: Uint8Array;
	try {
		signature = base64Decode(sigB64);
	} catch {
		throw new JwsError('signature is not base64url');
	}
	return { protectedB64, kid: h.kid, signature };
}

function signingInput(protectedB64: string, payload: Uint8Array): Uint8Array {
	return concat(utf8.encode(protectedB64 + '.'), payload);
}

const keyCache = new Map<string, Promise<CryptoKey>>();

function importKey(pem: string): Promise<CryptoKey> {
	let key = keyCache.get(pem);
	if (!key) {
		key = crypto.subtle.importKey(
			'spki',
			pemToDer(pem) as BufferSource,
			{ name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
			false,
			['verify'],
		);
		keyCache.set(pem, key);
		// A key that fails to import isn't cached, so a fixed bootstrap can retry.
		key.catch(() => keyCache.delete(pem));
	}
	return key;
}

/**
 * Verify a detached JWS over `payload` against the trusted keys. Resolves
 * false for anything that isn't a valid signature by a trusted key; never
 * throws.
 */
export async function verifyDetachedJws(
	compact: string,
	payload: Uint8Array,
	keys: readonly TrustedKey[],
): Promise<boolean> {
	let jws: ParsedJws;
	try {
		jws = parseDetachedJws(compact);
	} catch {
		return false;
	}
	const trusted = keys.find((k) => k.kid === jws.kid);
	if (!trusted) {
		return false;
	}
	try {
		const key = await importKey(trusted.pem);
		return await crypto.subtle.verify(
			'RSASSA-PKCS1-v1_5',
			key,
			jws.signature as BufferSource,
			signingInput(jws.protectedB64, payload) as BufferSource,
		);
	} catch {
		return false;
	}
}
