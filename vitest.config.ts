import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const src = (pkg: string) =>
	fileURLToPath(new URL(`./packages/${pkg}/src/index.ts`, import.meta.url));

export default defineConfig({
	resolve: {
		// Test the sources, not a stale build.
		alias: {
			'@sidetable/bunting-core': src('core'),
			'@sidetable/bunting-web': src('web'),
			'@sidetable/bunting-server': src('server'),
		},
	},
	test: {
		include: ['packages/*/test/**/*.test.{ts,tsx}'],
	},
});
