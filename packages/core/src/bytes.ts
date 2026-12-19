// Byte helpers that work in every runtime the server package supports (Node,
// Bun, Deno, workerd): no Buffer and no Node imports.

const ALPHABET =
	'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
const LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < ALPHABET.length; i++) {
	LOOKUP[ALPHABET.charCodeAt(i)] = i;
}
// The standard alphabet too, so the same decoder reads PEM bodies.
LOOKUP['+'.charCodeAt(0)] = 62;
LOOKUP['/'.charCodeAt(0)] = 63;

/** Decode base64 or base64url, padding optional. Throws on anything else. */
export function base64Decode(input: string): Uint8Array {
	const clean = input.replace(/=+$/, '');
	const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
	let bits = 0;
	let acc = 0;
	let o = 0;
	for (let i = 0; i < clean.length; i++) {
		const code = clean.charCodeAt(i);
		const v = code < 128 ? (LOOKUP[code] ?? -1) : -1;
		if (v < 0) {
			throw new Error('invalid base64');
		}
		acc = ((acc << 6) | v) & 0xffffff;
		bits += 6;
		if (bits >= 8) {
			bits -= 8;
			out[o++] = (acc >> bits) & 0xff;
		}
	}
	return out.subarray(0, o);
}

/** Encode as unpadded base64url. */
export function base64UrlEncode(bytes: Uint8Array): string {
	let out = '';
	let i = 0;
	for (; i + 2 < bytes.length; i += 3) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
		out +=
			ALPHABET[(n >> 18) & 63]! +
			ALPHABET[(n >> 12) & 63]! +
			ALPHABET[(n >> 6) & 63]! +
			ALPHABET[n & 63]!;
	}
	const rest = bytes.length - i;
	if (rest === 1) {
		const n = bytes[i]! << 16;
		out += ALPHABET[(n >> 18) & 63]! + ALPHABET[(n >> 12) & 63]!;
	} else if (rest === 2) {
		const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8);
		out +=
			ALPHABET[(n >> 18) & 63]! +
			ALPHABET[(n >> 12) & 63]! +
			ALPHABET[(n >> 6) & 63]!;
	}
	return out;
}

export const utf8 = new TextEncoder();
export const utf8Decoder = new TextDecoder('utf-8', { fatal: true });

export function concat(...parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

/** A PEM SPKI public key's DER bytes. */
export function pemToDer(pem: string): Uint8Array {
	const body = pem
		.replace(/-----BEGIN PUBLIC KEY-----/, '')
		.replace(/-----END PUBLIC KEY-----/, '')
		.replace(/\s+/g, '');
	return base64Decode(body);
}
