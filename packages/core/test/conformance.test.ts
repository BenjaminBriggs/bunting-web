import { Ajv2020 } from 'ajv/dist/2020.js';
import { describe, expect, it } from 'vitest';
import { buildBrowserDocument, decodeArtifact } from '../src/index.js';
import { loadBundle } from './bundle.js';
import { runConformance } from './runner.js';

const bundle = loadBundle();

describe('conformance bundle', async () => {
	const results = await runConformance(bundle);
	it.each(results.map((r) => [r.set, r] as const))('%s', (_set, result) => {
		expect(result.failures).toEqual([]);
		expect(result.passed).toBeGreaterThan(0);
	});
});

describe('browser document schema', () => {
	const ajv = new Ajv2020({ allErrors: true, strict: true });
	const validate = ajv.compile(bundle['browser-document.schema']);

	it('accepts every expected document', () => {
		for (const c of bundle.browser_document.cases) {
			expect(validate(c.expected), JSON.stringify(validate.errors)).toBe(true);
		}
	});

	it('accepts what this package builds for every evaluation context', () => {
		const artifact = decodeArtifact(
			JSON.stringify(bundle.browser_document.artifact),
		).artifact!;
		for (const c of bundle.evaluation.cases) {
			for (const debug of [false, true]) {
				const document = buildBrowserDocument(
					{
						artifact,
						environment: c.environment,
						context: { platform: c.context.platform },
						bucketingId: c.context.local_id,
					},
					{ debug },
				);
				expect(validate(document), JSON.stringify(validate.errors)).toBe(true);
			}
		}
	});

	it('rejects a document a producer must never send', () => {
		const valid = bundle.browser_document.cases[0].expected;
		const firstKey = Object.keys(valid.flags)[0]!;
		for (const bad of [
			{ ...valid, extra: true },
			{ ...valid, format: 2 },
			{
				...valid,
				flags: { ...valid.flags, [firstKey]: { type: 'bool', value: 'yes' } },
			},
			{
				...valid,
				flags: {
					...valid.flags,
					[firstKey]: { type: 'bool', value: true, test: 'only-test' },
				},
			},
			{
				...valid,
				flags: {
					...valid.flags,
					[firstKey]: { type: 'date', value: '2026-07-02T00:00:00+01:00' },
				},
			},
		]) {
			expect(validate(bad)).toBe(false);
		}
	});
});
