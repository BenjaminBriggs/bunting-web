// Download a config and its signature at build time and check them, so the
// codegen input (and a server's optional seed) is a config the admin signed.

import {
	decodeArtifact,
	parseBootstrap,
	verifyDetachedJws,
	type ConfigArtifact,
} from '@sidetable/bunting-core';

export interface FetchedConfig {
	/** The exact bytes of config.json. */
	bytes: Uint8Array;
	signature: string;
	artifact: ConfigArtifact;
}

export async function fetchConfig(
	bootstrapJson: unknown,
	fetchImpl: typeof fetch = fetch,
): Promise<FetchedConfig> {
	const bootstrap = parseBootstrap(bootstrapJson);
	const response = await fetchImpl(bootstrap.endpointUrl);
	if (!response.ok) {
		throw new Error(
			`config: HTTP ${response.status} from ${bootstrap.endpointUrl}`,
		);
	}
	const bytes = new Uint8Array(await response.arrayBuffer());
	let signature = response.headers.get('x-bunting-signature')?.trim();
	if (!signature) {
		const sig = await fetchImpl(`${bootstrap.endpointUrl}.sig`);
		if (!sig.ok) {
			throw new Error(`signature: HTTP ${sig.status}`);
		}
		signature = (await sig.text()).trim();
	}
	if (!(await verifyDetachedJws(signature, bytes, bootstrap.publicKeys))) {
		throw new Error('the config did not verify against the bootstrap keys');
	}
	const decoded = decodeArtifact(
		new TextDecoder('utf-8', { fatal: true }).decode(bytes),
	);
	if (!decoded.artifact) {
		throw new Error(
			`the config was rejected: ${decoded.rejection ?? 'unknown reason'}`,
		);
	}
	if (decoded.artifact.app_identifier !== bootstrap.appIdentifier) {
		throw new Error(
			`the config is for "${decoded.artifact.app_identifier}", not "${bootstrap.appIdentifier}"`,
		);
	}
	return { bytes, signature, artifact: decoded.artifact };
}
