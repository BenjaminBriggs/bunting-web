// Signed configs for server tests, made with the conformance bundle's
// test-only signing key. Never real key material.

import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadBundle } from '../../core/test/bundle.js';

const KEYS = join(process.cwd(), 'conformance', 'keys');
const PRIVATE_KEY = readFileSync(join(KEYS, 'test-signing-key.pem'), 'utf8');
export const PUBLIC_KEY = readFileSync(
	join(KEYS, 'test-signing-key.pub.pem'),
	'utf8',
);
export const KID = 'conformance-key';
export const ENDPOINT = 'https://cdn.example.com/conformance/config.json';

export const bootstrap = {
	app_identifier: 'conformance-app',
	endpoint_url: ENDPOINT,
	public_keys: [{ kid: KID, pem: PUBLIC_KEY }],
	fetch_policy: { min_interval_seconds: 21600, hard_ttl_days: 7 },
};

const b64url = (data: string | Buffer) =>
	Buffer.from(data).toString('base64url');

/** A detached RS256 JWS with b64 false over the exact bytes. */
export function sign(config: string, kid = KID): string {
	const header = b64url(
		JSON.stringify({ alg: 'RS256', kid, b64: false, crit: ['b64'] }),
	);
	const signer = createSign('RSA-SHA256');
	signer.update(
		Buffer.concat([Buffer.from(`${header}.`), Buffer.from(config)]),
	);
	return `${header}..${signer.sign(PRIVATE_KEY).toString('base64url')}`;
}

const flag = (
	type: string,
	value: unknown,
	extra: Record<string, unknown> = {},
	variants: unknown[] = [],
) => ({
	type,
	...extra,
	development: { default: value, variants },
	beta: { default: value, variants },
	production: { default: value, variants },
});

/**
 * The conformance browser fixture plus flags these tests need. Returns the
 * exact config.json text.
 */
export function configText(
	overrides: { config_version?: string; app_identifier?: string } = {},
): string {
	const base = loadBundle().browser_document.artifact;
	return JSON.stringify({
		...base,
		...overrides,
		flags: {
			...base.flags,
			'web/script_breaker': flag(
				'string',
				'</script><script>alert(1)</script>\u2028',
				{
					browser: true,
				},
			),
			'server/secret': flag('string', 'only-on-the-server'),
			'web/beta_feature': flag('bool', false, { browser: true }, [
				{
					type: 'conditional',
					order: 1,
					value: true,
					conditions: [
						{
							type: 'custom_attribute',
							operator: 'custom',
							values: ['beta_tester'],
						},
					],
				},
			]),
		},
	});
}

export interface FakeCdn {
	fetch: typeof fetch;
	requests: Array<{ url: string; headers: Headers }>;
	publish(text: string, signature?: string): void;
	signatureInHeader: boolean;
	down: boolean;
}

/** A CDN serving config.json and config.json.sig, with ETags. */
export function fakeCdn(): FakeCdn {
	let text = '';
	let signature = '';
	let version = 0;
	const cdn: FakeCdn = {
		requests: [],
		signatureInHeader: false,
		down: false,
		publish(next, sig = sign(next)) {
			text = next;
			signature = sig;
			version++;
		},
		fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = String(input);
			const headers = new Headers(init?.headers);
			cdn.requests.push({ url, headers });
			if (cdn.down) {
				throw new TypeError('fetch failed');
			}
			const etag = `"v${version}"`;
			if (url === ENDPOINT) {
				if (headers.get('if-none-match') === etag) {
					return new Response(null, { status: 304, headers: { etag } });
				}
				const responseHeaders = new Headers({ etag });
				if (cdn.signatureInHeader) {
					responseHeaders.set('x-bunting-signature', signature);
				}
				return new Response(text, { status: 200, headers: responseHeaders });
			}
			if (url === `${ENDPOINT}.sig`) {
				return new Response(signature, { status: 200 });
			}
			return new Response('not found', { status: 404 });
		}) as typeof fetch,
	};
	return cdn;
}
