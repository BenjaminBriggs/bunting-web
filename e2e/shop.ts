// The config for the end-to-end shop, signed with the conformance bundle's
// test-only key. Never real key material.

import { createSign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

export const APP_IDENTIFIER = 'e2e-shop';
export const KID = 'conformance-key';
// Run from the repository root, like the rest of the tooling.
const KEYS = resolve(process.cwd(), 'conformance/keys');

/** A value that tries to end the handoff's script element, plus U+2028. */
export const HOSTILE_TAGLINE =
	'</script><script>window.__xss=1</script>' + String.fromCharCode(0x2028);

const env = (value: unknown, variants: unknown[] = []) => ({
	development: { default: value, variants: [] },
	beta: { default: value, variants: [] },
	production: { default: value, variants },
});

export function shopConfig(): string {
	return JSON.stringify({
		schema_version: 1,
		config_version: '2026-12-19.1',
		published_at: '2026-12-19T09:00:00.000Z',
		app_identifier: APP_IDENTIFIER,
		flags: {
			'checkout/banner': {
				type: 'string',
				browser: true,
				description: 'The banner above the basket.',
				...env('Free shipping', [
					{
						type: 'conditional',
						order: 1,
						value: 'Free shipping in the UK',
						conditions: [{ type: 'region', operator: 'in', values: ['GB'] }],
					},
				]),
			},
			'store/new_paywall': {
				type: 'bool',
				browser: true,
				...env(false, [
					{
						type: 'test',
						order: 1,
						test: 'paywall_test',
						values: { control: false, treatment: true },
					},
				]),
			},
			'editor/beta_editor': {
				type: 'bool',
				browser: true,
				...env(false, [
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
			'limits/max_items': { type: 'int', browser: true, ...env(20) },
			'promo/ends_at': {
				type: 'date',
				browser: true,
				...env('2027-01-31T00:00:00Z'),
			},
			'ui/tagline': { type: 'string', browser: true, ...env(HOSTILE_TAGLINE) },
			'ui/theme': { type: 'json', browser: true, ...env('{"accent":"blue"}') },
			'ops/db_pool_size': {
				type: 'int',
				description: 'Server only: browsers must never see it.',
				...env(40),
			},
		},
		tests: {
			paywall_test: {
				name: 'paywall_test',
				type: 'test',
				salt: 'paywall-salt',
				conditions: [],
				groups: [
					{ name: 'control', percentage: 50 },
					{ name: 'treatment', percentage: 50 },
				],
			},
		},
		rollouts: {},
	});
}

export function publicKey(): string {
	return readFileSync(resolve(KEYS, 'test-signing-key.pub.pem'), 'utf8');
}

/** A detached RS256 JWS with b64 false over the exact bytes. */
export function sign(config: string): string {
	const header = Buffer.from(
		JSON.stringify({ alg: 'RS256', kid: KID, b64: false, crit: ['b64'] }),
	).toString('base64url');
	const signer = createSign('RSA-SHA256');
	signer.update(
		Buffer.concat([Buffer.from(`${header}.`), Buffer.from(config)]),
	);
	const key = readFileSync(resolve(KEYS, 'test-signing-key.pem'), 'utf8');
	return `${header}..${signer.sign(key).toString('base64url')}`;
}
