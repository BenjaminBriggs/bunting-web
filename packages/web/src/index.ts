// @sidetable/bunting-web reads the flag values the site's own server evaluated for this
// browser. It has no config, no rules, no evaluator and no crypto: the
// server sends a browser document, either in the page (the handoff) or from
// its route handler, and every read is synchronous.
//
// The document format and the rules a reader follows:
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/browser-document/

export type FlagType = 'bool' | 'string' | 'int' | 'double' | 'date' | 'json';

/** A value in the wire encoding: date and json values are strings. */
export type WireValue = boolean | number | string;

export interface BrowserDocumentFlag {
	type: FlagType;
	value: WireValue;
	/** The test and group that decided the value, when a test did. */
	test?: string;
	group?: string;
}

export interface BrowserDocument {
	format: 1;
	app_identifier: string;
	environment: string;
	config_version: string;
	flags: Record<string, BrowserDocumentFlag>;
	debug?: { reasons: Record<string, string>; fingerprint: string };
}

/**
 * A generated accessor (`bunting codegen`): one export per flag, so a bundler
 * keeps only the flags a page imports.
 */
export interface FlagRef<T> {
	readonly key: string;
	readonly type: FlagType;
	readonly fallback: T;
}

/** Where the current values came from. */
export type ValuesSource = 'handoff' | 'server' | 'saved' | 'initial' | 'none';

export type RefreshResult = 'updated' | 'unchanged' | 'failed';

export interface BuntingOptions {
	/**
	 * A document to start from, such as one passed down from a server render.
	 * When absent, the client reads the handoff tag the server put in the page.
	 */
	initial?: BrowserDocument | null;
	/** The site's route handler. Same origin, so the HttpOnly ID cookie goes along. */
	endpoint?: string;
	/** The handoff tag's id. */
	handoffId?: string;
	/**
	 * Keep the last document in localStorage for starts with no handoff.
	 * Off by default: it's storage on the visitor's device, which may need
	 * consent.
	 */
	persist?: 'none' | 'local';
	/** Refresh when the tab comes back after being hidden this long. 0 turns it off. */
	refreshOnReturnAfterMs?: number;
	/** Refresh on a timer as well. Off by default. */
	refreshIntervalMs?: number;
	/** Allows local overrides. Never enable it in production builds. */
	debug?: boolean;
}

export const HANDOFF_ID = 'bunting-handoff';
const STORAGE_KEY = 'bunting:document';
const FIVE_MINUTES = 5 * 60 * 1000;

const isRecord = (v: unknown): v is Record<string, unknown> =>
	typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * The reader's acceptance rule: a document is usable when `format` is 1 and
 * `flags` is an object. Anything else in it is ignored.
 */
export function isBrowserDocument(value: unknown): value is BrowserDocument {
	return isRecord(value) && value.format === 1 && isRecord(value.flags);
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
const INSTANT = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(\.\d{1,3})?Z$/;

/** An ISO-8601 UTC instant on a real calendar date, as the artifact encodes dates. */
function isInstant(value: string): boolean {
	const m = INSTANT.exec(value);
	if (!m) {
		return false;
	}
	const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number) as number[];
	const leap = (y! % 4 === 0 && y! % 100 !== 0) || y! % 400 === 0;
	return (
		y! >= 1 &&
		mo! >= 1 &&
		mo! <= 12 &&
		d! >= 1 &&
		d! <= (mo === 2 && !leap ? 28 : DAYS[mo! - 1]!) &&
		h! < 24 &&
		mi! < 60 &&
		s! < 60
	);
}

/** Whether `value` is a valid wire value for `type`; otherwise reads fall back. */
export function isValidValue(type: FlagType, value: unknown): boolean {
	switch (type) {
		case 'bool':
			return typeof value === 'boolean';
		case 'int':
			return Number.isSafeInteger(value);
		case 'double':
			return typeof value === 'number' && Number.isFinite(value);
		case 'date':
			return typeof value === 'string' && isInstant(value);
		case 'string':
		case 'json':
			return typeof value === 'string';
		default:
			return false;
	}
}

/** Read the handoff the server put in the page, if there is a usable one. */
export function readHandoff(
	id = HANDOFF_ID,
): { document: BrowserDocument; etag?: string } | null {
	const el =
		typeof document === 'undefined' ? null : document.getElementById(id);
	if (!el?.textContent) {
		return null;
	}
	try {
		const parsed: unknown = JSON.parse(el.textContent);
		return isBrowserDocument(parsed)
			? { document: parsed, etag: el.dataset.etag || undefined }
			: null;
	} catch {
		return null;
	}
}

export class Bunting {
	private doc: BrowserDocument | null;
	private src: ValuesSource;
	private etag: string | undefined;
	private inflight: Promise<RefreshResult> | undefined;
	private memo = new Map<string, unknown>();
	private readonly listeners = new Set<() => void>();
	private readonly overrides = new Map<string, WireValue>();
	private readonly cleanup: Array<() => void> = [];

	constructor(private readonly options: BuntingOptions = {}) {
		let doc: BrowserDocument | null = null;
		let src: ValuesSource = 'none';
		if (options.initial !== undefined) {
			doc = isBrowserDocument(options.initial) ? options.initial : null;
			src = doc ? 'initial' : 'none';
		} else {
			const handoff = readHandoff(options.handoffId);
			if (handoff) {
				doc = handoff.document;
				this.etag = handoff.etag;
				src = 'handoff';
			}
		}
		if (!doc && options.persist === 'local') {
			try {
				const saved: unknown = JSON.parse(
					localStorage.getItem(STORAGE_KEY) ?? 'null',
				);
				if (isBrowserDocument(saved)) {
					doc = saved;
					src = 'saved';
				}
			} catch {
				// Storage blocked or unreadable: start without it.
			}
		}
		this.doc = doc;
		this.src = src;
		this.watch();
	}

	bool(key: string, fallback: boolean): boolean {
		return this.read(key, 'bool', fallback, (v) => v as boolean);
	}

	string(key: string, fallback: string): string {
		return this.read(key, 'string', fallback, (v) => v as string);
	}

	int(key: string, fallback: number): number {
		return this.read(key, 'int', fallback, (v) => v as number);
	}

	double(key: string, fallback: number): number {
		return this.read(key, 'double', fallback, (v) => v as number);
	}

	/** The same Date object for the same document, so it's safe in React deps. */
	date(key: string, fallback: Date): Date {
		return this.read(key, 'date', fallback, (v) => new Date(v as string));
	}

	/** Parsed JSON; the same object for the same document. */
	json<T = unknown>(key: string, fallback: T): T {
		return this.read(
			key,
			'json',
			fallback,
			(v) => JSON.parse(v as string) as T,
		);
	}

	/** Read through a generated accessor. */
	get<T>(flag: FlagRef<T>): T {
		const fallback = flag.fallback as never;
		switch (flag.type) {
			case 'bool':
				return this.bool(flag.key, fallback) as T;
			case 'string':
				return this.string(flag.key, fallback) as T;
			case 'int':
				return this.int(flag.key, fallback) as T;
			case 'double':
				return this.double(flag.key, fallback) as T;
			case 'date':
				return this.date(flag.key, fallback) as T;
			default:
				return this.json<T>(flag.key, fallback);
		}
	}

	/** Test name to group, for each test that decided a value: for analytics. */
	assignments(): Record<string, string> {
		const out: Record<string, string> = {};
		for (const flag of Object.values(this.doc?.flags ?? {})) {
			if (isRecord(flag) && flag.test && flag.group) {
				out[flag.test] = flag.group;
			}
		}
		return out;
	}

	status(): {
		source: ValuesSource;
		configVersion?: string;
		environment?: string;
		fingerprint?: string;
	} {
		return {
			source: this.src,
			configVersion: this.doc?.config_version,
			environment: this.doc?.environment,
			fingerprint: this.doc?.debug?.fingerprint,
		};
	}

	/** The document the values come from, if there is one. */
	document(): BrowserDocument | null {
		return this.doc;
	}

	/**
	 * Ask the server again, after sign-in, sign-out or a settings change, or
	 * when a long-lived page wants fresh values. Values change when it
	 * resolves 'updated'. Concurrent calls share one request.
	 */
	refresh(): Promise<RefreshResult> {
		this.inflight ??= this.fetchDocument().finally(() => {
			this.inflight = undefined;
		});
		return this.inflight;
	}

	/** Debug builds only: force a value, in the wire encoding. `undefined` clears it. */
	setOverride(key: string, value: WireValue | undefined): void {
		if (!this.options.debug) {
			return;
		}
		if (value === undefined) {
			this.overrides.delete(key);
		} else {
			this.overrides.set(key, value);
		}
		this.changed();
	}

	clearOverrides(): void {
		if (this.overrides.size > 0) {
			this.overrides.clear();
			this.changed();
		}
	}

	/** Called after values change. Returns an unsubscribe function. */
	subscribe = (listener: () => void): (() => void) => {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	};

	/** Stop the refresh timer and listeners. */
	close(): void {
		for (const stop of this.cleanup.splice(0)) {
			stop();
		}
	}

	private async fetchDocument(): Promise<RefreshResult> {
		try {
			const res = await fetch(this.options.endpoint ?? '/api/bunting', {
				credentials: 'same-origin',
				cache: 'no-store',
				headers: this.etag ? { 'if-none-match': this.etag } : {},
			});
			if (res.status === 304) {
				return 'unchanged';
			}
			if (!res.ok) {
				return 'failed';
			}
			const doc: unknown = await res.json();
			if (!isBrowserDocument(doc)) {
				return 'failed';
			}
			this.etag = res.headers.get('etag') ?? undefined;
			this.doc = doc;
			this.src = 'server';
			if (this.options.persist === 'local') {
				try {
					localStorage.setItem(STORAGE_KEY, JSON.stringify(doc));
				} catch {
					// Storage full or blocked: carry on in memory.
				}
			}
			this.changed();
			return 'updated';
		} catch {
			return 'failed';
		}
	}

	private watch(): void {
		if (typeof document === 'undefined') {
			return;
		}
		const after = this.options.refreshOnReturnAfterMs ?? FIVE_MINUTES;
		if (after > 0) {
			let hiddenAt = 0;
			const onVisibility = () => {
				if (document.visibilityState === 'hidden') {
					hiddenAt = Date.now();
				} else if (hiddenAt && Date.now() - hiddenAt >= after) {
					hiddenAt = 0;
					void this.refresh();
				}
			};
			document.addEventListener('visibilitychange', onVisibility);
			this.cleanup.push(() =>
				document.removeEventListener('visibilitychange', onVisibility),
			);
		}
		const every = this.options.refreshIntervalMs ?? 0;
		if (every > 0) {
			const timer = setInterval(() => void this.refresh(), every);
			this.cleanup.push(() => clearInterval(timer));
		}
	}

	private changed(): void {
		this.memo = new Map();
		for (const listener of this.listeners) {
			listener();
		}
	}

	/**
	 * A typed read. A missing flag, another type or an invalid value gives the
	 * fallback. Decoded values are memoised per document, so object and Date
	 * values keep their identity between reads.
	 */
	private read<T>(
		key: string,
		type: FlagType,
		fallback: T,
		decode: (value: WireValue) => T,
	): T {
		const memoKey = type + ':' + key;
		if (this.memo.has(memoKey)) {
			const hit = this.memo.get(memoKey);
			return hit === undefined ? fallback : (hit as T);
		}
		const flag = this.doc?.flags[key];
		const value = this.overrides.has(key)
			? this.overrides.get(key)
			: isRecord(flag) && flag.type === type
				? flag.value
				: undefined;
		let out: T | undefined;
		if (isValidValue(type, value)) {
			try {
				out = decode(value as WireValue);
			} catch {
				out = undefined;
			}
		}
		this.memo.set(memoKey, out);
		return out === undefined ? fallback : out;
	}
}

/**
 * A client with fixed values, for unit tests. Types follow the values:
 * booleans are bool, integers int, other numbers double, Dates date, other
 * objects json.
 */
export function createTestBunting(
	values: Record<string, boolean | number | string | Date | object>,
	options: Omit<BuntingOptions, 'initial'> = {},
): Bunting {
	const flags: Record<string, BrowserDocumentFlag> = {};
	for (const [key, v] of Object.entries(values)) {
		flags[key] =
			typeof v === 'boolean'
				? { type: 'bool', value: v }
				: typeof v === 'number'
					? { type: Number.isInteger(v) ? 'int' : 'double', value: v }
					: typeof v === 'string'
						? { type: 'string', value: v }
						: v instanceof Date
							? { type: 'date', value: v.toISOString() }
							: { type: 'json', value: JSON.stringify(v) };
	}
	return new Bunting({
		refreshOnReturnAfterMs: 0,
		...options,
		initial: {
			format: 1,
			app_identifier: 'test',
			environment: 'development',
			config_version: 'test',
			flags,
		},
	});
}
