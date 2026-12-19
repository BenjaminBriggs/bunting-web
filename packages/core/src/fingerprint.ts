// The config fingerprint (format 1): a short code naming the resolution path
// of every flag for one context, which the admin decodes for support.
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/config-fingerprint/

import { evaluateFlag, type EvaluationInputs } from './evaluator.js';
import type { ConfigArtifact, Environment } from './types.js';

export const FINGERPRINT_FORMAT = 1;
const ENVIRONMENTS: readonly Environment[] = [
	'development',
	'beta',
	'production',
];

function pathCount(
	artifact: ConfigArtifact,
	key: string,
	env: Environment,
): number {
	let n = 1;
	for (const v of artifact.flags[key]![env].variants ?? []) {
		n +=
			v.type === 'test'
				? ((v.test ? artifact.tests[v.test]?.groups?.length : 0) ?? 0)
				: 1;
	}
	return n;
}

function bitWidth(count: number): number {
	let bits = 0;
	for (let n = count - 1; n > 0; n >>= 1) {
		bits++;
	}
	return bits;
}

function crc8(bytes: readonly number[]): number {
	let crc = 0;
	for (const byte of bytes) {
		crc ^= byte;
		for (let i = 0; i < 8; i++) {
			crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
		}
	}
	return crc;
}

/** Encode a fingerprint from each flag's winning path index. */
export function encodeFingerprint(
	artifact: ConfigArtifact,
	env: Environment,
	selection: (key: string) => number,
): string {
	const bits: number[] = [];
	const write = (v: number, width: number) => {
		for (let i = width - 1; i >= 0; i--) {
			bits.push((v >> i) & 1);
		}
	};
	write(FINGERPRINT_FORMAT, 4);
	write(ENVIRONMENTS.indexOf(env), 2);
	for (const key of Object.keys(artifact.flags).sort()) {
		write(selection(key), bitWidth(pathCount(artifact, key, env)));
	}
	const bytes: number[] = [];
	for (let i = 0; i < bits.length; i += 8) {
		let b = 0;
		for (let j = 0; j < 8; j++) {
			b = (b << 1) | (bits[i + j] ?? 0);
		}
		bytes.push(b);
	}
	bytes.push(crc8(bytes));
	const hex = bytes
		.map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
		.join('');
	return `${artifact.config_version}.${hex}`;
}

/** The fingerprint for one context: every flag in the artifact, evaluated. */
export function fingerprintFor(inputs: EvaluationInputs): string {
	return encodeFingerprint(
		inputs.artifact,
		inputs.environment,
		(key) => evaluateFlag(key, inputs)?.pathIndex ?? 0,
	);
}
