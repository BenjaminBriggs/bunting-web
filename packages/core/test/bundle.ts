// Loads the vendored conformance bundle from disk, for tests on Node. Tests
// run from the repository root.

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CONFORMANCE_DIR = join(process.cwd(), 'conformance');

export function loadBundle(): Record<string, any> {
	const bundle: Record<string, unknown> = {};
	for (const file of readdirSync(CONFORMANCE_DIR)) {
		if (file.endsWith('.json')) {
			bundle[file.replace(/\.json$/, '')] = JSON.parse(
				readFileSync(join(CONFORMANCE_DIR, file), 'utf8'),
			);
		}
	}
	return bundle;
}
