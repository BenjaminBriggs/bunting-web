// The flags for one request: typed reads for the server's own rendering
// (every flag), and the browser document, handoff tag and cookies to send.

import {
	base64UrlEncode,
	buildBrowserDocument,
	evaluateFlag,
	utf8,
	type BrowserDocument,
	type Evaluation,
	type EvaluationInputs,
	type FlagType,
	type WireValue,
} from '@sidetable/bunting-core';
import { sha256 } from '@noble/hashes/sha2.js';

/**
 * A generated accessor (`bunting codegen`). The same shape as in
 * @sidetable/bunting-web, so one generated file can serve both.
 */
export interface FlagRef<T> {
	readonly key: string;
	readonly type: FlagType;
	readonly fallback: T;
}

export const HANDOFF_ID = 'bunting-handoff';

function decode(type: FlagType, value: WireValue): unknown {
	switch (type) {
		case 'date':
			return new Date(value as string);
		case 'json':
			return JSON.parse(value as string) as unknown;
		default:
			return value;
	}
}

/** Escape JSON so no value can end the script element or break the page. */
function escapeForScript(json: string): string {
	return json
		.replace(/</g, '\\u003c')
		.replace(/>/g, '\\u003e')
		.replace(/&/g, '\\u0026')
		.replace(/\u2028/g, '\\u2028')
		.replace(/\u2029/g, '\\u2029');
}

export class RequestFlags {
	private readonly evaluations = new Map<string, Evaluation | undefined>();
	private serialized: { body: string; etag: string } | null | undefined;

	/** @internal Created by BuntingServer.for(). */
	constructor(
		private readonly inputs: EvaluationInputs | undefined,
		/** Set-Cookie header values to send with the response. */
		readonly setCookie: readonly string[],
		private readonly debug: boolean,
	) {}

	/** The visitor's ID, or undefined without consent. */
	get visitorId(): string | undefined {
		return this.inputs?.bucketingId;
	}

	/** The config version these values come from; undefined before a config loads. */
	get configVersion(): string | undefined {
		return this.inputs?.artifact.config_version;
	}

	/** How a flag resolved, including server-only flags. */
	evaluation(key: string): Evaluation | undefined {
		if (!this.inputs) {
			return undefined;
		}
		if (!this.evaluations.has(key)) {
			this.evaluations.set(key, evaluateFlag(key, this.inputs));
		}
		return this.evaluations.get(key);
	}

	/** Read through a generated accessor. Any flag, browser or not. */
	get<T>(flag: FlagRef<T>): T {
		return this.read(flag.key, flag.type, flag.fallback);
	}

	bool(key: string, fallback: boolean): boolean {
		return this.read(key, 'bool', fallback);
	}

	string(key: string, fallback: string): string {
		return this.read(key, 'string', fallback);
	}

	int(key: string, fallback: number): number {
		return this.read(key, 'int', fallback);
	}

	double(key: string, fallback: number): number {
		return this.read(key, 'double', fallback);
	}

	date(key: string, fallback: Date): Date {
		return this.read(key, 'date', fallback);
	}

	json<T = unknown>(key: string, fallback: T): T {
		return this.read(key, 'json', fallback);
	}

	/**
	 * The browser document: only flags available to web. Undefined until the
	 * server has a verified config.
	 */
	document(): BrowserDocument | undefined {
		return this.inputs
			? buildBrowserDocument(this.inputs, { debug: this.debug })
			: undefined;
	}

	/** The document as JSON, and its ETag. */
	serialize(): { body: string; etag: string } | undefined {
		if (this.serialized === undefined) {
			const document = this.document();
			if (document) {
				const body = JSON.stringify(document);
				const hash = sha256(utf8.encode(body)).subarray(0, 16);
				this.serialized = { body, etag: `"${base64UrlEncode(hash)}"` };
			} else {
				this.serialized = null;
			}
		}
		return this.serialized ?? undefined;
	}

	/**
	 * A `<script type="application/json">` tag carrying the document, for
	 * server-rendered HTML. It's data, not script, so it works under a strict
	 * `script-src`. Empty until the server has a config.
	 */
	handoffTag(id = HANDOFF_ID): string {
		const serialized = this.serialize();
		if (!serialized) {
			return '';
		}
		const etag = serialized.etag.replace(/"/g, '&quot;');
		return `<script type="application/json" id="${id}" data-etag="${etag}">${escapeForScript(serialized.body)}</script>`;
	}

	/** Add the Set-Cookie headers to a response's headers. */
	applyTo(headers: Headers): void {
		for (const cookie of this.setCookie) {
			headers.append('set-cookie', cookie);
		}
	}

	private read<T>(key: string, type: FlagType, fallback: T): T {
		const flag = this.inputs?.artifact.flags[key];
		if (!flag || flag.type !== type) {
			return fallback;
		}
		const result = this.evaluation(key);
		if (!result) {
			return fallback;
		}
		try {
			return decode(type, result.value) as T;
		} catch {
			return fallback;
		}
	}
}
