// The platform-neutral bootstrap document the admin serves at
// GET /api/bootstrap/json: where the config lives and which keys sign it.
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/admin-api/#bootstrap-files

import type { TrustedKey } from './jws.js';

export interface Bootstrap {
	appIdentifier: string;
	/** The config URL; the detached signature is at the same URL plus `.sig`. */
	endpointUrl: string;
	publicKeys: TrustedKey[];
}

export class BootstrapError extends Error {}

/**
 * Read a bootstrap document (the parsed JSON). Valid exactly when it has a
 * string `app_identifier` and an `endpoint_url` ending in `config.json`.
 * Public keys keep their order; entries without a string kid and pem are
 * dropped.
 */
export function parseBootstrap(document: unknown): Bootstrap {
	if (typeof document !== 'object' || document === null) {
		throw new BootstrapError('bootstrap must be an object');
	}
	const d = document as Record<string, unknown>;
	if (typeof d.app_identifier !== 'string') {
		throw new BootstrapError('app_identifier missing');
	}
	if (typeof d.endpoint_url !== 'string') {
		throw new BootstrapError('endpoint_url missing');
	}
	if (!d.endpoint_url.endsWith('config.json')) {
		throw new BootstrapError('endpoint_url must end with config.json');
	}
	const keys = Array.isArray(d.public_keys) ? d.public_keys : [];
	const publicKeys: TrustedKey[] = [];
	for (const key of keys as unknown[]) {
		if (typeof key === 'object' && key !== null) {
			const { kid, pem } = key as Record<string, unknown>;
			if (typeof kid === 'string' && typeof pem === 'string') {
				publicKeys.push({ kid, pem });
			}
		}
	}
	return {
		appIdentifier: d.app_identifier,
		endpointUrl: d.endpoint_url,
		publicKeys,
	};
}
