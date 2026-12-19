// The conformance runner. It takes the parsed bundle files and touches no
// file system, so the same code runs under Vitest on Node and, bundled by
// scripts/conformance.mjs, on Bun, Deno and workerd.
//
// What a runner must check is listed in conformance/README.md.

import {
	bucketFor,
	buildBrowserDocument,
	CONFORMANCE_BUNDLE_VERSION,
	decodeArtifact,
	evaluateFlag,
	fingerprintFor,
	isLossless,
	parseBootstrap,
	verifyDetachedJws,
	type ConfigArtifact,
	type Environment,
	type EvaluationContext,
	type EvaluationInputs,
	type FlagType,
} from '../src/index.js';
import { base64Decode, utf8Decoder } from '../src/bytes.js';

// The bundle is untyped JSON.

type Json = any;

export interface SetResult {
	set: string;
	passed: number;
	failed: number;
	skipped: number;
	failures: string[];
	note?: string;
}

/** Every set this runner covers: the manifest must list exactly these. */
export const COVERED_SETS = [
	'bucketing',
	'evaluation',
	'fingerprint',
	'signature',
	'bootstrap',
	'decoding',
	'empty_fields',
] as const;
export const COVERED_SERVER_SETS = [
	'absent_fields',
	'browser_document',
] as const;

function inputsFor(
	artifact: ConfigArtifact,
	environment: Environment,
	wire: Json,
): EvaluationInputs {
	const context: EvaluationContext = {
		platform: wire.platform,
		language: wire.language,
		region: wire.region,
		appVersion: wire.app_version,
		buildNumber: wire.build_number,
		osVersion: wire.os_version,
		deviceModel: wire.device_model,
		deviceClass: wire.device_class,
		reservedAttributes: wire.reserved_attributes,
	};
	return {
		artifact,
		environment,
		context,
		bucketingId: wire.local_id,
		customAttribute: () => false,
	};
}

function sameValue(type: FlagType, a: unknown, b: unknown): boolean {
	if (type === 'date') {
		return Date.parse(String(a)) === Date.parse(String(b));
	}
	if (type === 'int' || type === 'double') {
		return typeof a === 'number' && typeof b === 'number' && a === b;
	}
	return a === b;
}

/** Deep equality of JSON values; numbers compare numerically. */
export function jsonEqual(a: unknown, b: unknown): boolean {
	if (a === b) {
		return true;
	}
	if (
		typeof a !== 'object' ||
		typeof b !== 'object' ||
		a === null ||
		b === null ||
		Array.isArray(a) !== Array.isArray(b)
	) {
		return false;
	}
	const ak = Object.keys(a);
	const bk = Object.keys(b);
	return (
		ak.length === bk.length &&
		ak.every(
			(k) =>
				Object.prototype.hasOwnProperty.call(b, k) &&
				jsonEqual(
					(a as Record<string, unknown>)[k],
					(b as Record<string, unknown>)[k],
				),
		)
	);
}

function evaluationCase(artifact: ConfigArtifact, c: Json): string | undefined {
	const result = evaluateFlag(
		c.flag_key,
		inputsFor(artifact, c.environment, c.context),
	);
	const type = artifact.flags[c.flag_key]?.type;
	if (!result || !type) {
		return `${c.flag_key}: flag missing`;
	}
	if (!sameValue(type, result.value, c.expected_value)) {
		return `${c.flag_key} [${c.environment}]: got ${JSON.stringify(result.value)}, want ${JSON.stringify(c.expected_value)}`;
	}
	if (c.expected_source !== undefined && result.source !== c.expected_source) {
		return `${c.flag_key} [${c.environment}]: source "${result.source}", want "${c.expected_source}"`;
	}
	return undefined;
}

function fingerprintCase(
	artifact: ConfigArtifact,
	c: Json,
): string | undefined {
	const code = fingerprintFor(inputsFor(artifact, c.environment, c.context));
	return code === c.code ? undefined : `fingerprint ${code}, want ${c.code}`;
}

function decodeFixture(artifact: Json): ConfigArtifact | string {
	const decoded = decodeArtifact(JSON.stringify(artifact));
	if (!decoded.artifact || !isLossless(decoded)) {
		return 'fixture artifact did not decode losslessly';
	}
	return decoded.artifact;
}

function summarize(text: string): Json {
	const result = decodeArtifact(text);
	if (!result.accepted || !result.artifact) {
		return { accepted: false, reason: result.rejection };
	}
	const artifact = result.artifact;
	const flags: Json = {};
	for (const [key, flag] of Object.entries(artifact.flags)) {
		const environments: Json = {};
		for (const env of ['development', 'beta', 'production'] as const) {
			environments[env] = {
				default: flag[env].default,
				variants: (flag[env].variants ?? []).map((v) => ({
					order: v.order,
					kind: v.type,
				})),
			};
		}
		flags[key] = { type: flag.type, environments };
	}
	return {
		accepted: true,
		flags,
		skipped_flags: result.skippedFlags
			.map((s) => /^flags\["(.*)"\]$/.exec(s.path)?.[1] ?? s.path)
			.sort(),
		tests: Object.keys(artifact.tests).sort(),
		rollouts: Object.keys(artifact.rollouts).sort(),
		artifact,
	};
}

function compareSummary(got: Json, want: Json): string | undefined {
	if (got.accepted !== want.accepted) {
		return `accepted ${got.accepted}, want ${want.accepted}`;
	}
	if (!want.accepted) {
		return got.reason === want.reason
			? undefined
			: `reason "${got.reason}", want "${want.reason}"`;
	}
	const gotKeys = Object.keys(got.flags).sort().join(',');
	const wantKeys = Object.keys(want.flags).sort().join(',');
	if (gotKeys !== wantKeys) {
		return `flags [${gotKeys}], want [${wantKeys}]`;
	}
	for (const key of Object.keys(want.flags)) {
		const g = got.flags[key];
		const w = want.flags[key];
		if (g.type !== w.type) {
			return `${key}: type ${g.type}, want ${w.type}`;
		}
		for (const env of Object.keys(w.environments)) {
			const ge = g.environments[env];
			const we = w.environments[env];
			if (!sameValue(w.type, ge.default, we.default)) {
				return `${key}.${env}.default`;
			}
			if (JSON.stringify(ge.variants) !== JSON.stringify(we.variants)) {
				return `${key}.${env}.variants ${JSON.stringify(ge.variants)}, want ${JSON.stringify(we.variants)}`;
			}
		}
	}
	for (const field of ['skipped_flags', 'tests', 'rollouts']) {
		if (
			JSON.stringify(got[field]) !== JSON.stringify([...want[field]].sort())
		) {
			return `${field} ${JSON.stringify(got[field])}, want ${JSON.stringify(want[field])}`;
		}
	}
	return undefined;
}

/**
 * Run every set. `bundle` maps each file's name without `.json` (manifest,
 * bucketing, browser_document, ...) to its parsed contents.
 */
export async function runConformance(
	bundle: Record<string, Json>,
): Promise<SetResult[]> {
	const results: SetResult[] = [];
	const tally = (set: string) => {
		const result: SetResult = {
			set,
			passed: 0,
			failed: 0,
			skipped: 0,
			failures: [],
		};
		results.push(result);
		const check = (failure: string | undefined) => {
			if (failure) {
				result.failed++;
				result.failures.push(failure);
			} else {
				result.passed++;
			}
		};
		return { check, result };
	};
	const manifest = bundle.manifest;

	{
		const { check } = tally('manifest');
		check(
			manifest.version === CONFORMANCE_BUNDLE_VERSION
				? undefined
				: `bundle ${manifest.version}, pinned ${CONFORMANCE_BUNDLE_VERSION}`,
		);
		for (const [group, covered] of [
			['sets', COVERED_SETS],
			['server_sets', COVERED_SERVER_SETS],
		] as const) {
			const listed = Object.keys(manifest[group] ?? {}).sort();
			check(
				listed.join(',') === [...covered].sort().join(',')
					? undefined
					: `${group} lists [${listed.join(', ')}], runner covers [${[...covered].sort().join(', ')}]`,
			);
			for (const [name, info] of Object.entries<Json>(manifest[group] ?? {})) {
				const file = bundle[name];
				if (!file) {
					check(`missing set ${name}`);
					continue;
				}
				check(
					file.version === manifest.version
						? undefined
						: `${name}: version ${file.version}`,
				);
				check(
					file.cases.length === info.count
						? undefined
						: `${name}: ${file.cases.length} cases, manifest says ${info.count}`,
				);
			}
		}
	}

	{
		// Every case, including identifiers that aren't UUIDs: the server hashes
		// the identifier as a string, as the admin does.
		const { check } = tally('bucketing');
		for (const c of bundle.bucketing.cases) {
			const bucket = bucketFor(c.salt, c.identifier);
			check(
				bucket === c.bucket
					? undefined
					: `${c.salt}:${c.identifier} -> ${bucket}, want ${c.bucket}`,
			);
		}
	}

	{
		const { check } = tally('signature');
		for (const c of bundle.signature.cases) {
			const ok = await verifyDetachedJws(c.jws, base64Decode(c.config_b64), [
				{ kid: c.verify_kid, pem: c.verify_pem },
			]);
			check(
				ok === c.expect_valid
					? undefined
					: `${c.kind}: got ${ok}, want ${c.expect_valid}`,
			);
		}
	}

	{
		const { check } = tally('bootstrap');
		for (const c of bundle.bootstrap.cases) {
			let failure: string | undefined;
			try {
				const parsed = parseBootstrap(c.document);
				if (!c.valid) {
					failure = `${c.name}: accepted, want rejected`;
				} else if (c.expected_kids) {
					const kids = parsed.publicKeys.map((k) => k.kid).join(',');
					if (kids !== c.expected_kids.join(',')) {
						failure = `${c.name}: kids ${kids}`;
					}
				}
			} catch (error) {
				if (c.valid) {
					failure = `${c.name}: rejected (${String(error)})`;
				}
			}
			check(failure);
		}
	}

	{
		const { check } = tally('decoding');
		for (const c of bundle.decoding.cases) {
			const got = summarize(utf8Decoder.decode(base64Decode(c.artifact_b64)));
			let failure = compareSummary(got, c.expected);
			if (!failure && got.accepted) {
				for (const e of c.evaluations ?? []) {
					failure ??= evaluationCase(got.artifact, e);
				}
				if (c.fingerprint) {
					failure ??= fingerprintCase(got.artifact, c.fingerprint);
				}
			}
			check(failure ? `${c.name}: ${failure}` : undefined);
		}
	}

	for (const set of ['evaluation', 'empty_fields', 'absent_fields'] as const) {
		const { check } = tally(set);
		const artifact = decodeFixture(bundle[set].artifact);
		if (typeof artifact === 'string') {
			check(artifact);
			continue;
		}
		for (const c of bundle[set].cases) {
			check(evaluationCase(artifact, c));
		}
	}

	{
		const { check, result } = tally('fingerprint');
		const artifact = decodeFixture(bundle.fingerprint.artifact);
		if (typeof artifact === 'string') {
			check(artifact);
		} else {
			for (const c of bundle.fingerprint.cases) {
				check(fingerprintCase(artifact, c));
			}
		}
		result.skipped = bundle.fingerprint.decode_cases.length;
		result.note = 'decode_cases skipped: servers encode fingerprints only';
	}

	{
		const { check, result } = tally('browser_document');
		const artifact = decodeFixture(bundle.browser_document.artifact);
		if (typeof artifact === 'string') {
			check(artifact);
		} else {
			for (const c of bundle.browser_document.cases) {
				const document = buildBrowserDocument(
					inputsFor(artifact, c.environment, c.context),
					{ debug: c.debug },
				);
				check(
					jsonEqual(document, c.expected)
						? undefined
						: `${c.name}: got ${JSON.stringify(document)}`,
				);
			}
		}
		result.note =
			'consumer_cases run in @sidetable/bunting-web; the schema is checked under Vitest';
	}

	return results;
}
