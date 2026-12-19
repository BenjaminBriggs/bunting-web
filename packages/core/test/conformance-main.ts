// Entry point for running conformance outside Vitest. scripts/conformance.mjs
// bundles this with the vectors inlined, so it needs no file system and runs
// the same on Node, Bun, Deno and workerd.

import absent_fields from '../../../conformance/absent_fields.json' with { type: 'json' };
import bootstrap from '../../../conformance/bootstrap.json' with { type: 'json' };
import browser_document from '../../../conformance/browser_document.json' with { type: 'json' };
import bucketing from '../../../conformance/bucketing.json' with { type: 'json' };
import decoding from '../../../conformance/decoding.json' with { type: 'json' };
import empty_fields from '../../../conformance/empty_fields.json' with { type: 'json' };
import evaluation from '../../../conformance/evaluation.json' with { type: 'json' };
import fingerprint from '../../../conformance/fingerprint.json' with { type: 'json' };
import manifest from '../../../conformance/manifest.json' with { type: 'json' };
import signature from '../../../conformance/signature.json' with { type: 'json' };
import { runConformance, type SetResult } from './runner.js';

export const bundle = {
	manifest,
	bucketing,
	evaluation,
	fingerprint,
	signature,
	bootstrap,
	decoding,
	empty_fields,
	absent_fields,
	browser_document,
};

export function run(): Promise<SetResult[]> {
	return runConformance(bundle);
}

/** A plain-text report and whether every set passed. */
export function report(
	results: SetResult[],
	runtime: string,
): { text: string; ok: boolean } {
	const lines = [`Conformance ${manifest.version} on ${runtime}`];
	let ok = true;
	for (const r of results) {
		ok &&= r.failed === 0;
		lines.push(
			`  ${r.failed === 0 ? 'pass' : 'FAIL'}  ${r.set.padEnd(18)} ${r.passed} passed` +
				(r.failed ? `, ${r.failed} failed` : '') +
				(r.skipped ? `, ${r.skipped} skipped` : '') +
				(r.note ? `  (${r.note})` : ''),
		);
		for (const f of r.failures.slice(0, 10)) {
			lines.push(`        ${f}`);
		}
	}
	return { text: lines.join('\n'), ok };
}
