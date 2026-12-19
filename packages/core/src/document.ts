// The browser document: what a trusted server sends a browser instead of the
// config. Only the flags marked available to web, each with the value this
// visitor resolves to. The format is part of the wire contract:
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/browser-document/

import { evaluateFlag, type EvaluationInputs } from './evaluator.js';
import { fingerprintFor } from './fingerprint.js';
import type { Environment, FlagType, WireValue } from './types.js';

export const BROWSER_DOCUMENT_FORMAT = 1;

export interface BrowserDocumentFlag {
	type: FlagType;
	/** The artifact's wire encoding: date and json values are strings. */
	value: WireValue;
	/** Present, with `group`, only when a test decided the value. */
	test?: string;
	group?: string;
}

export interface BrowserDocument {
	format: typeof BROWSER_DOCUMENT_FORMAT;
	app_identifier: string;
	environment: Environment;
	config_version: string;
	flags: Record<string, BrowserDocumentFlag>;
	/** Only when the server runs with debugging on. */
	debug?: {
		reasons: Record<string, string>;
		/** The config fingerprint for this visitor, over every flag. */
		fingerprint: string;
	};
}

/** Whether a decoded flag may be sent to browsers. */
export function isBrowserFlag(
	inputs: Pick<EvaluationInputs, 'artifact'>,
	key: string,
): boolean {
	return (
		Object.prototype.hasOwnProperty.call(inputs.artifact.flags, key) &&
		inputs.artifact.flags[key]?.browser === true
	);
}

/**
 * Build the document for one visitor: the flags with `browser: true`, in
 * code-point order of their keys. With `debug`, each flag's resolution path
 * and the config fingerprint are added; the fingerprint covers every flag,
 * not just browser flags, so keep debugging to development.
 */
export function buildBrowserDocument(
	inputs: EvaluationInputs,
	options: { debug?: boolean } = {},
): BrowserDocument {
	const { artifact } = inputs;
	const flags: Record<string, BrowserDocumentFlag> = {};
	const reasons: Record<string, string> = {};
	for (const key of Object.keys(artifact.flags).sort()) {
		const flag = artifact.flags[key]!;
		if (flag.browser !== true) {
			continue;
		}
		const result = evaluateFlag(key, inputs)!;
		const entry: BrowserDocumentFlag = { type: flag.type, value: result.value };
		if (result.test !== undefined && result.group !== undefined) {
			entry.test = result.test;
			entry.group = result.group;
		}
		flags[key] = entry;
		reasons[key] = result.source;
	}
	const document: BrowserDocument = {
		format: BROWSER_DOCUMENT_FORMAT,
		app_identifier: artifact.app_identifier,
		environment: inputs.environment,
		config_version: artifact.config_version,
		flags,
	};
	if (options.debug) {
		document.debug = { reasons, fingerprint: fingerprintFor(inputs) };
	}
	return document;
}
