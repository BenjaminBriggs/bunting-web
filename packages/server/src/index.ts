// @sidetable/bunting-server evaluates flags on the site's own server, or an edge
// function in front of it, and gives each browser only its own values.
//
// It fetches config.json and its detached signature from the CDN, verifies
// the exact bytes against the bootstrap's trusted keys, decodes, and keeps
// the last verified config. Each request is evaluated against that config.
// Browsers never see the config: they get a browser document with the flags
// marked available to web. Fetch API only (Request, Response, fetch,
// WebCrypto), so the same code runs on Node, Bun, Deno and workerd.

import {
	decodeArtifact,
	parseBootstrap,
	RESERVED_ATTRIBUTES,
	utf8,
	verifyDetachedJws,
	type Bootstrap,
	type ConfigArtifact,
	type Environment,
	type EvaluationContext,
	type EvaluationInputs,
} from '@sidetable/bunting-core';
import { RequestFlags } from './flags.js';
import {
	clearIdCookie,
	existingId,
	idCookie,
	mintId,
	requestContext,
	type CookieOptions,
} from './request.js';

export { HANDOFF_ID, RequestFlags, type FlagRef } from './flags.js';
export {
	GEO_HEADERS,
	ID_COOKIE_MAX_AGE,
	preferredLanguage,
	requestContext,
	type CookieOptions,
} from './request.js';
export type {
	Bootstrap,
	BrowserDocument,
	BrowserDocumentFlag,
	Environment,
	Evaluation,
	EvaluationContext,
	FlagType,
} from '@sidetable/bunting-core';

type MaybePromise<T> = T | Promise<T>;

export interface BuntingServerOptions {
	/**
	 * The app's bootstrap: the JSON from the admin's
	 * GET /api/bootstrap/json, as downloaded, or already parsed.
	 */
	bootstrap: unknown;
	/** Which environment's values to serve. */
	environment: Environment;
	/** This deploy's version and build, for app_version and build_number conditions. */
	appVersion?: string;
	buildNumber?: string;
	/**
	 * Anything else the server knows about the request, merged over the
	 * context it works out itself (platform, language, region).
	 */
	context?: (request: Request) => MaybePromise<Partial<EvaluationContext>>;
	/**
	 * Answers custom attributes from the server's own state: the session,
	 * the database, entitlements. Called only when the config has
	 * custom_attribute conditions, with the attribute names they use.
	 * Unanswered names are false. A browser can never claim an attribute.
	 */
	attributes?: (
		request: Request,
		names: readonly string[],
	) => MaybePromise<Readonly<Record<string, boolean>>>;
	/**
	 * Whether this visitor allows the ID cookie. Without consent no cookie is
	 * set or read, and the visitor is in no test and no partial rollout.
	 * Defaults to allowing it; sites that need consent must supply this.
	 */
	mayPersistId?: (request: Request) => MaybePromise<boolean>;
	/** The ID cookie. Its name defaults to `bunting_id`. */
	cookie?: Partial<CookieOptions>;
	/** How often to check the CDN for a new config. Defaults to 60 seconds. */
	refreshIntervalMs?: number;
	/**
	 * A signed config to start from, such as one fetched at build time. It is
	 * verified like a downloaded one.
	 */
	seed?: { config: string | Uint8Array; signature: string };
	/**
	 * Adds each flag's resolution path and the config fingerprint to browser
	 * documents. The fingerprint covers every flag, so keep this to
	 * development.
	 */
	debug?: boolean;
	/** The fetch to use. Defaults to the global one. */
	fetch?: typeof fetch;
	/** Told about config changes and failures, for logging. */
	onEvent?: (event: BuntingServerEvent) => void;
}

export type BuntingServerEvent =
	| { type: 'config-updated'; configVersion: string; from: 'network' | 'seed' }
	| { type: 'config-unchanged' }
	| { type: 'config-rejected'; reason: string; from: 'network' | 'seed' }
	| { type: 'fetch-failed'; reason: string };

export type ConfigRefreshResult =
	'updated' | 'unchanged' | 'rejected' | 'failed';

interface ActiveConfig {
	artifact: ConfigArtifact;
	/** Non-reserved custom attribute names the config's conditions use. */
	attributeNames: string[];
	etag?: string;
	lastModified?: string;
}

const SIGNATURE_HEADER = 'x-bunting-signature';
const FETCH_TIMEOUT_MS = 10_000;

function attributeNames(artifact: ConfigArtifact): string[] {
	const names = new Set<string>();
	const visit = (conditions: readonly { type: string; values: string[] }[]) => {
		for (const c of conditions) {
			const name = c.values[0];
			if (
				c.type === 'custom_attribute' &&
				name &&
				!RESERVED_ATTRIBUTES.has(name)
			) {
				names.add(name);
			}
		}
	};
	for (const flag of Object.values(artifact.flags)) {
		for (const env of ['development', 'beta', 'production'] as const) {
			for (const variant of flag[env].variants ?? []) {
				visit(variant.conditions ?? []);
			}
		}
	}
	for (const test of Object.values(artifact.tests)) {
		visit(test.conditions);
	}
	for (const rollout of Object.values(artifact.rollouts)) {
		visit(rollout.conditions);
	}
	return [...names].sort();
}

export class BuntingServer {
	private readonly bootstrap: Bootstrap;
	private readonly cookie: CookieOptions;
	private readonly fetchImpl: typeof fetch;
	private active: ActiveConfig | undefined;
	private lastCheck = 0;
	private inflight: Promise<ConfigRefreshResult> | undefined;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly options: BuntingServerOptions) {
		const raw =
			typeof options.bootstrap === 'string'
				? (JSON.parse(options.bootstrap) as unknown)
				: options.bootstrap;
		this.bootstrap =
			raw && typeof raw === 'object' && 'endpointUrl' in raw
				? (raw as Bootstrap)
				: parseBootstrap(raw);
		this.cookie = { name: 'bunting_id', ...options.cookie };
		this.fetchImpl = options.fetch ?? ((...args) => fetch(...args));
	}

	/** The active config's version, once one is verified. */
	get configVersion(): string | undefined {
		return this.active?.artifact.config_version;
	}

	/**
	 * Load a config: the seed, if there is one, then the CDN. Resolves true
	 * once a verified config is active; false if none could be loaded, in
	 * which case requests get fallbacks until a later refresh succeeds.
	 * Never rejects. On runtimes with long-lived timers (Node, Bun, Deno) it
	 * also starts refreshing in the background.
	 */
	async ready(): Promise<boolean> {
		if (!this.active && this.options.seed) {
			const { config, signature } = this.options.seed;
			const bytes = typeof config === 'string' ? utf8.encode(config) : config;
			await this.accept(bytes, signature, 'seed', undefined);
		}
		await this.refresh();
		this.startTimer();
		return this.active !== undefined;
	}

	/** Check the CDN now. Concurrent calls share one check. */
	refresh(): Promise<ConfigRefreshResult> {
		this.inflight ??= this.fetchConfig().finally(() => {
			this.inflight = undefined;
		});
		return this.inflight;
	}

	/** Stop the background refresh timer. */
	close(): void {
		if (this.timer !== undefined) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}

	/**
	 * Evaluate for one request. Reads on the result are synchronous. Send its
	 * `setCookie` values with the response (`applyTo` adds them).
	 */
	async for(
		request: Request,
		hooks: { waitUntil?: (promise: Promise<unknown>) => void } = {},
	): Promise<RequestFlags> {
		this.refreshIfDue(hooks.waitUntil);
		const setCookie: string[] = [];
		const consent = (await this.options.mayPersistId?.(request)) ?? true;
		const existing = existingId(request, this.cookie.name);
		let id: string | undefined;
		if (consent) {
			id = existing ?? mintId();
			// Sent every time, so the 400-day lifetime runs from the last visit.
			setCookie.push(idCookie(request, id, this.cookie));
		} else if (existing !== undefined) {
			setCookie.push(clearIdCookie(request, this.cookie));
		}

		const active = this.active;
		if (!active) {
			return new RequestFlags(undefined, setCookie, false);
		}
		const context: EvaluationContext = {
			...requestContext(request, this.options),
			...(await this.options.context?.(request)),
		};
		let answers: Readonly<Record<string, boolean>> = {};
		if (active.attributeNames.length > 0 && this.options.attributes) {
			answers = await this.options.attributes(request, active.attributeNames);
		}
		const inputs: EvaluationInputs = {
			artifact: active.artifact,
			environment: this.options.environment,
			context,
			bucketingId: id,
			customAttribute: (name) =>
				Object.prototype.hasOwnProperty.call(answers, name) &&
				answers[name] === true,
		};
		return new RequestFlags(inputs, setCookie, this.options.debug === true);
	}

	/**
	 * The route handler, for example at /api/bunting. Answers GET with this
	 * visitor's browser document: private, revalidated every time, and a 304
	 * when it hasn't changed. Same origin, so there's no CORS to set up.
	 */
	async handle(
		request: Request,
		hooks: { waitUntil?: (promise: Promise<unknown>) => void } = {},
	): Promise<Response> {
		if (request.method !== 'GET' && request.method !== 'HEAD') {
			return new Response(null, {
				status: 405,
				headers: { allow: 'GET, HEAD' },
			});
		}
		const flags = await this.for(request, hooks);
		const headers = new Headers({
			'cache-control': 'private, no-cache',
			vary: 'Cookie',
			'x-content-type-options': 'nosniff',
		});
		flags.applyTo(headers);
		const serialized = flags.serialize();
		if (!serialized) {
			headers.set('cache-control', 'no-store');
			headers.set('retry-after', '5');
			headers.set('content-type', 'application/json; charset=utf-8');
			return new Response(JSON.stringify({ error: 'No config loaded yet' }), {
				status: 503,
				headers,
			});
		}
		headers.set('etag', serialized.etag);
		const ifNoneMatch = request.headers.get('if-none-match');
		if (
			ifNoneMatch &&
			ifNoneMatch
				.split(',')
				.some((tag) => tag.trim().replace(/^W\//, '') === serialized.etag)
		) {
			return new Response(null, { status: 304, headers });
		}
		headers.set('content-type', 'application/json; charset=utf-8');
		return new Response(request.method === 'HEAD' ? null : serialized.body, {
			status: 200,
			headers,
		});
	}

	private refreshIfDue(waitUntil?: (promise: Promise<unknown>) => void): void {
		const interval = this.options.refreshIntervalMs ?? 60_000;
		if (Date.now() - this.lastCheck >= interval && !this.inflight) {
			const pending = this.refresh();
			waitUntil?.(pending);
		}
	}

	private startTimer(): void {
		if (this.timer !== undefined) {
			return;
		}
		const timer = setInterval(
			() => void this.refresh(),
			this.options.refreshIntervalMs ?? 60_000,
		);
		const unref = (timer as { unref?: () => void }).unref;
		if (typeof unref === 'function') {
			unref.call(timer);
			this.timer = timer;
		} else {
			// No way to keep the timer from holding the process or isolate open:
			// rely on refreshing as requests arrive instead.
			clearInterval(timer);
		}
	}

	private emit(event: BuntingServerEvent): void {
		try {
			this.options.onEvent?.(event);
		} catch {
			// A logging hook must never break serving.
		}
	}

	private async fetchConfig(): Promise<ConfigRefreshResult> {
		this.lastCheck = Date.now();
		const url = this.bootstrap.endpointUrl;
		const headers: Record<string, string> = {};
		if (this.active?.etag) {
			headers['if-none-match'] = this.active.etag;
		}
		if (this.active?.lastModified) {
			headers['if-modified-since'] = this.active.lastModified;
		}
		const signal =
			typeof AbortSignal.timeout === 'function'
				? AbortSignal.timeout(FETCH_TIMEOUT_MS)
				: undefined;
		try {
			const response = await this.fetchImpl(url, { headers, signal });
			if (response.status === 304) {
				this.emit({ type: 'config-unchanged' });
				return 'unchanged';
			}
			if (!response.ok) {
				this.emit({
					type: 'fetch-failed',
					reason: `config HTTP ${response.status}`,
				});
				return 'failed';
			}
			const bytes = new Uint8Array(await response.arrayBuffer());
			let signature = response.headers.get(SIGNATURE_HEADER)?.trim();
			if (!signature) {
				const sig = await this.fetchImpl(`${url}.sig`, { signal });
				if (!sig.ok) {
					this.emit({
						type: 'fetch-failed',
						reason: `signature HTTP ${sig.status}`,
					});
					return 'failed';
				}
				signature = (await sig.text()).trim();
			}
			return await this.accept(bytes, signature, 'network', response);
		} catch (error) {
			this.emit({ type: 'fetch-failed', reason: String(error) });
			return 'failed';
		}
	}

	/** Verify, then decode, then keep. A config that fails is never kept. */
	private async accept(
		bytes: Uint8Array,
		signature: string,
		from: 'network' | 'seed',
		response: Response | undefined,
	): Promise<ConfigRefreshResult> {
		const reject = (reason: string): ConfigRefreshResult => {
			this.emit({ type: 'config-rejected', reason, from });
			return 'rejected';
		};
		if (
			!(await verifyDetachedJws(signature, bytes, this.bootstrap.publicKeys))
		) {
			return reject('signature did not verify against a trusted key');
		}
		let text: string;
		try {
			text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
		} catch {
			return reject('config is not UTF-8');
		}
		const decoded = decodeArtifact(text);
		if (!decoded.artifact) {
			return reject(decoded.rejection ?? 'config was rejected by the decoder');
		}
		if (decoded.artifact.app_identifier !== this.bootstrap.appIdentifier) {
			return reject(
				`config is for app "${decoded.artifact.app_identifier}", not "${this.bootstrap.appIdentifier}"`,
			);
		}
		this.active = {
			artifact: decoded.artifact,
			attributeNames: attributeNames(decoded.artifact),
			etag: response?.headers.get('etag') ?? undefined,
			lastModified: response?.headers.get('last-modified') ?? undefined,
		};
		this.emit({
			type: 'config-updated',
			configVersion: decoded.artifact.config_version,
			from,
		});
		return 'updated';
	}
}

export function createBuntingServer(
	options: BuntingServerOptions,
): BuntingServer {
	return new BuntingServer(options);
}
