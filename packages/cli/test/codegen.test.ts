import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { build } from 'esbuild';
import { describe, expect, it } from 'vitest';
import { decodeArtifact } from '@sidetable/bunting-core';
import { loadBundle } from '../../core/test/bundle.js';
import { CodegenError, generate, identifierFor } from '../src/codegen.js';
import { fetchConfig } from '../src/fetch-config.js';
import { bootstrap, configText, fakeCdn } from '../../server/test/fixture.js';

const artifact = decodeArtifact(
	JSON.stringify(loadBundle().browser_document.artifact),
).artifact!;

describe('codegen', () => {
	it('names accessors in camel case and avoids reserved words', () => {
		expect(identifierFor('store/new_paywall')).toBe('storeNewPaywall');
		expect(identifierFor('2fa/enabled')).toBe('flag2faEnabled');
		expect(identifierFor('default')).toBe('defaultFlag');
	});

	it('puts every flag in the server file and only web flags in the web file', () => {
		const files = generate(artifact, { environment: 'production' });
		const browser = Object.keys(artifact.flags).filter(
			(k) => artifact.flags[k]!.browser,
		);
		expect(files.counts).toEqual({
			server: Object.keys(artifact.flags).length,
			web: browser.length,
		});
		expect(files.web).toContain(
			"import type { FlagRef } from '@sidetable/bunting-web';",
		);
		expect(files.web).toContain('"types/fractional_date"');
		expect(files.web).not.toContain('"cond/app_version_equals"');
		expect(files.server).toContain('"cond/app_version_equals"');
		expect(files.server).toContain(
			'export const typesFractionalDate: FlagRef<Date> = /* @__PURE__ */ Object.freeze({',
		);
		expect(files.server).toContain(
			'fallback: new Date("2026-07-02T00:00:00.123Z"),',
		);
		expect(files.server).toContain(
			'fallback: {"sections":["home","profile"]},',
		);
	});

	it('refuses two keys that make the same name', () => {
		const clash = structuredClone(artifact);
		clash.flags['store/newPaywall'] = clash.flags['types/whole_int']!;
		clash.flags['store/new_paywall'] = clash.flags['types/whole_int']!;
		expect(() => generate(clash, { environment: 'production' })).toThrow(
			CodegenError,
		);
	});

	it('emits files a bundler tree-shakes down to the imported flag', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'bunting-codegen-'));
		const files = generate(artifact, {
			environment: 'production',
			webImport: './types.ts',
		});
		writeFileSync(join(dir, 'flags.web.ts'), files.web);
		writeFileSync(
			join(dir, 'types.ts'),
			'export type FlagRef<T> = { key: string; type: string; fallback: T };',
		);
		writeFileSync(
			join(dir, 'entry.ts'),
			"import { typesWholeInt } from './flags.web.ts'; console.log(typesWholeInt.key);",
		);
		const out = await build({
			entryPoints: [join(dir, 'entry.ts')],
			bundle: true,
			write: false,
			minify: true,
			format: 'esm',
		});
		const text = out.outputFiles[0]!.text;
		expect(text).toContain('types/whole_int');
		expect(text).not.toContain('types/json_flag');
	});
});

describe('fetchConfig', () => {
	it('returns the exact verified bytes', async () => {
		const cdn = fakeCdn();
		const text = configText();
		cdn.publish(text);
		const fetched = await fetchConfig(bootstrap, cdn.fetch);
		expect(new TextDecoder().decode(fetched.bytes)).toBe(text);
		expect(fetched.artifact.config_version).toBe('2026-12-19.1');
	});

	it('refuses a config that fails verification', async () => {
		const cdn = fakeCdn();
		cdn.publish(configText(), 'not.a.signature');
		await expect(fetchConfig(bootstrap, cdn.fetch)).rejects.toThrow(
			/did not verify/,
		);
	});
});

describe('the bunting command', () => {
	it('writes both files', () => {
		const dir = mkdtempSync(join(tmpdir(), 'bunting-cli-'));
		const config = join(dir, 'config.json');
		writeFileSync(config, configText());
		const out = execFileSync(
			process.execPath,
			// The built command: `pnpm test` builds first.
			[
				'packages/cli/dist/bin.js',
				'codegen',
				'--config',
				config,
				'--out-dir',
				join(dir, 'flags'),
			],
			{ encoding: 'utf8' },
		);
		expect(out).toMatch(/Generated \d+ server and \d+ web accessors/);
		expect(readFileSync(join(dir, 'flags', 'flags.web.ts'), 'utf8')).toContain(
			'webBetaFeature',
		);
	});
});
