// Flag evaluation, pure and synchronous: it reads a decoded artifact and never
// touches the network. The rules are the wire contract:
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/config-artifact/

import { bucketFor } from './bucketing.js';
import { UNRECOGNIZED } from './decoder.js';
import type {
	Condition,
	ConfigArtifact,
	Environment,
	FlagVariant,
	Rollout,
	Test,
	WireValue,
} from './types.js';

/** Custom attributes the SDK answers itself, from `reservedAttributes`. */
export const RESERVED_ATTRIBUTES: ReadonlySet<string> = new Set([
	'manufacturer',
]);

/**
 * What conditions compare against. Every field is optional: a server can't
 * see a browser's OS version or device model, and a condition on a field
 * with no value never matches, whatever its operator. An empty string counts
 * as no value.
 */
export interface EvaluationContext {
	platform?: string;
	language?: string;
	region?: string;
	appVersion?: string;
	buildNumber?: string;
	osVersion?: string;
	deviceModel?: string;
	deviceClass?: string;
	reservedAttributes?: Readonly<Record<string, string>>;
}

export interface EvaluationInputs {
	artifact: ConfigArtifact;
	environment: Environment;
	context: EvaluationContext;
	/**
	 * The identifier tests and rollouts hash: the canonical upper-case device
	 * UUID. Without one the visitor is in no test and no partial rollout.
	 */
	bucketingId?: string;
	/** Answers a non-reserved `custom_attribute` condition. Defaults to false. */
	customAttribute?: (name: string) => boolean;
}

export type EvaluationReason = 'default' | 'conditional' | 'test' | 'rollout';

export interface Evaluation {
	value: WireValue;
	reason: EvaluationReason;
	/** The resolution path, labelled as in the conformance bundle and the fingerprint. */
	source: string;
	/** The index of that path in the fingerprint's path list for this flag. */
	pathIndex: number;
	/** The test and group that decided the value, when a test did. */
	test?: string;
	group?: string;
}

function parseVersion(v: string): number[] {
	return (v.match(/\d+/g) ?? []).map(Number);
}

function compareVersions(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const l = a[i] ?? 0;
		const r = b[i] ?? 0;
		if (l !== r) {
			return l < r ? -1 : 1;
		}
	}
	return 0;
}

function parseIntStrict(s: string | undefined): number | undefined {
	if (s === undefined || !/^[+-]?\d+$/.test(s)) {
		return undefined;
	}
	const n = Number(s);
	return Number.isSafeInteger(n) ? n : undefined;
}

function compare(
	operator: Condition['operator'],
	cmp: (target: string) => number,
	values: readonly string[],
): boolean {
	const first = values[0] ?? '';
	switch (operator) {
		case 'equals':
			return cmp(first) === 0;
		case 'does_not_equals':
			return cmp(first) !== 0;
		case 'greater_than':
			return cmp(first) > 0;
		case 'greater_than_or_equal':
			return cmp(first) >= 0;
		case 'less_than':
			return cmp(first) < 0;
		case 'less_than_or_equal':
			return cmp(first) <= 0;
		case 'between':
			return values.length === 2 && cmp(first) >= 0 && cmp(values[1]!) <= 0;
		default:
			return false;
	}
}

/** A missing or empty context value. A condition on one never matches. */
function missing(value: string | undefined): value is undefined | '' {
	return value === undefined || value === '';
}

// A missing value never matches, for every operator. An empty string is
// missing too: compared as a version it would be 0, which `less_than` matches.
function versionCondition(c: Condition, actual: string | undefined): boolean {
	if (missing(actual)) {
		return false;
	}
	const a = parseVersion(actual);
	return compare(
		c.operator,
		(t) => compareVersions(a, parseVersion(t)),
		c.values,
	);
}

function buildNumberCondition(
	c: Condition,
	actual: string | undefined,
): boolean {
	if (missing(actual)) {
		return false;
	}
	// A build number that isn't an integer compares as 0, as on mobile.
	const a = parseIntStrict(actual) ?? 0;
	const targets = c.operator === 'between' ? c.values : c.values.slice(0, 1);
	if (
		targets.length === 0 ||
		targets.some((t) => parseIntStrict(t) === undefined)
	) {
		return false;
	}
	return compare(
		c.operator,
		(t) => Math.sign(a - (parseIntStrict(t) ?? 0)),
		c.values,
	);
}

function listCondition(c: Condition, actual: string | undefined): boolean {
	if (missing(actual)) {
		return false;
	}
	if (c.operator === 'in') {
		return c.values.includes(actual);
	}
	if (c.operator === 'not_in') {
		return !c.values.includes(actual);
	}
	return false;
}

function conditionMatches(c: Condition, i: EvaluationInputs): boolean {
	if ((c.operator as string) === UNRECOGNIZED) {
		return false;
	}
	const ctx = i.context;
	switch (c.type) {
		case 'os_version':
			return versionCondition(c, ctx.osVersion);
		case 'app_version':
			return versionCondition(c, ctx.appVersion);
		case 'build_number':
			return buildNumberCondition(c, ctx.buildNumber);
		case 'platform':
			return listCondition(c, ctx.platform);
		case 'device_model':
			return listCondition(c, ctx.deviceModel);
		case 'device_class':
			return listCondition(c, ctx.deviceClass);
		case 'region':
			return listCondition(c, ctx.region);
		case 'language':
			return listCondition(c, ctx.language);
		case 'custom_attribute': {
			const name = c.values[0];
			if (name === undefined) {
				return false;
			}
			if (RESERVED_ATTRIBUTES.has(name)) {
				const v = ctx.reservedAttributes?.[name];
				return !missing(v) && c.values.slice(1).includes(v);
			}
			return i.customAttribute?.(name) === true;
		}
		default:
			// Unrecognized conditions fail closed.
			return false;
	}
}

function allMatch(conditions: readonly Condition[], i: EvaluationInputs) {
	return conditions.every((c) => conditionMatches(c, i));
}

/** The index of the visitor's group in `test.groups`, if they're in the test. */
function testGroupIndex(test: Test, i: EvaluationInputs): number | undefined {
	const groups = test.groups ?? [];
	if (i.bucketingId === undefined || groups.length === 0) {
		return undefined;
	}
	if (!allMatch(test.conditions, i)) {
		return undefined;
	}
	const bucket = bucketFor(test.salt, i.bucketingId);
	let cumulative = 0;
	for (let g = 0; g < groups.length; g++) {
		cumulative += groups[g]!.percentage;
		if (bucket <= cumulative) {
			return g;
		}
	}
	return undefined;
}

function inRollout(rollout: Rollout, i: EvaluationInputs): boolean {
	if (!allMatch(rollout.conditions, i)) {
		return false;
	}
	// With no identifier there's no bucket. A rollout at 100% includes every
	// bucket, so it still applies; any smaller rollout doesn't.
	if (i.bucketingId === undefined) {
		return rollout.percentage >= 100;
	}
	return bucketFor(rollout.salt, i.bucketingId) <= rollout.percentage;
}

/** Evaluate one flag. Undefined when the decoded artifact has no such flag. */
export function evaluateFlag(
	key: string,
	i: EvaluationInputs,
): Evaluation | undefined {
	const flag = Object.prototype.hasOwnProperty.call(i.artifact.flags, key)
		? i.artifact.flags[key]
		: undefined;
	if (!flag) {
		return undefined;
	}
	const env = flag[i.environment];
	// Array#sort is stable, so equal orders keep their artifact order.
	const variants: FlagVariant[] = [...(env.variants ?? [])].sort(
		(a, b) => a.order - b.order,
	);
	let path = 1; // path 0 is the environment default
	for (const v of variants) {
		switch (v.type as string) {
			case 'conditional':
				if (allMatch(v.conditions ?? [], i)) {
					return {
						value: v.value ?? env.default,
						reason: 'conditional',
						source: `conditional variant (order ${v.order})`,
						pathIndex: path,
					};
				}
				path += 1;
				break;
			case 'test': {
				const test = v.test ? i.artifact.tests[v.test] : undefined;
				const width = test?.groups?.length ?? 0;
				if (test) {
					const g = testGroupIndex(test, i);
					const name = g === undefined ? undefined : test.groups?.[g]?.name;
					if (
						g !== undefined &&
						name !== undefined &&
						v.values &&
						Object.prototype.hasOwnProperty.call(v.values, name)
					) {
						return {
							value: v.values[name]!,
							reason: 'test',
							source: `test "${v.test}" group "${name}"`,
							pathIndex: path + g,
							test: v.test!,
							group: name,
						};
					}
				}
				path += width;
				break;
			}
			case 'rollout': {
				const rollout = v.rollout ? i.artifact.rollouts[v.rollout] : undefined;
				if (rollout && v.value !== undefined && inRollout(rollout, i)) {
					return {
						value: v.value,
						reason: 'rollout',
						source: `rollout "${v.rollout}"`,
						pathIndex: path,
					};
				}
				path += 1;
				break;
			}
			default:
				// An unrecognized placeholder never matches but still counts as
				// one fingerprint path.
				path += 1;
		}
	}
	return {
		value: env.default,
		reason: 'default',
		source: `${i.environment} default`,
		pathIndex: 0,
	};
}
