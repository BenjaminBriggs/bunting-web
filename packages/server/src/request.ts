// What a server can learn about a browser request: its ID cookie and the
// context conditions compare against. Fetch API only, so it runs anywhere.

import { isUuid, type EvaluationContext } from '@sidetable/bunting-core';

/** 400 days, the longest lifetime Chrome allows a cookie. */
export const ID_COOKIE_MAX_AGE = 34_560_000;

/** Country headers set by common CDNs, checked in order. */
export const GEO_HEADERS: readonly string[] = [
	'cf-ipcountry',
	'x-vercel-ip-country',
	'cloudfront-viewer-country',
	'x-country-code',
];

export function readCookie(request: Request, name: string): string | undefined {
	const header = request.headers.get('cookie');
	if (!header) {
		return undefined;
	}
	for (const part of header.split(';')) {
		const i = part.indexOf('=');
		if (i > 0 && part.slice(0, i).trim() === name) {
			const raw = part.slice(i + 1).trim();
			try {
				return decodeURIComponent(raw);
			} catch {
				return raw;
			}
		}
	}
	return undefined;
}

/** The visitor's existing ID, if the cookie holds a valid one. */
export function existingId(
	request: Request,
	cookieName: string,
): string | undefined {
	const raw = readCookie(request, cookieName);
	return raw !== undefined && isUuid(raw) ? raw.toUpperCase() : undefined;
}

export function mintId(): string {
	return crypto.randomUUID().toUpperCase();
}

export interface CookieOptions {
	name: string;
	/** Defaults to true for https requests, including behind a proxy that says so. */
	secure?: boolean;
	domain?: string;
	path?: string;
}

function isSecure(request: Request, options: CookieOptions): boolean {
	if (options.secure !== undefined) {
		return options.secure;
	}
	const forwarded = request.headers.get('x-forwarded-proto');
	return (
		new URL(request.url).protocol === 'https:' ||
		forwarded?.split(',')[0]?.trim() === 'https'
	);
}

function cookieAttributes(
	request: Request,
	options: CookieOptions,
	maxAge: number,
): string {
	return [
		`Path=${options.path ?? '/'}`,
		...(options.domain ? [`Domain=${options.domain}`] : []),
		`Max-Age=${maxAge}`,
		'SameSite=Lax',
		'HttpOnly',
		...(isSecure(request, options) ? ['Secure'] : []),
	].join('; ');
}

/**
 * The ID cookie. HttpOnly, so no script on the page can read it, and set by
 * the site's own server, so Safari doesn't cap its lifetime.
 */
export function idCookie(
	request: Request,
	id: string,
	options: CookieOptions,
): string {
	return `${options.name}=${id}; ${cookieAttributes(request, options, ID_COOKIE_MAX_AGE)}`;
}

/** Clears the ID cookie, for when the visitor withdraws consent. */
export function clearIdCookie(
	request: Request,
	options: CookieOptions,
): string {
	return `${options.name}=; ${cookieAttributes(request, options, 0)}`;
}

/** The first language in Accept-Language, as language and optional region. */
export function preferredLanguage(request: Request): {
	language?: string;
	region?: string;
} {
	const header = request.headers.get('accept-language');
	if (!header) {
		return {};
	}
	let best: { tag: string; q: number } | undefined;
	for (const entry of header.split(',')) {
		const [tag = '', ...params] = entry.trim().split(';');
		const qParam = params.find((p) => p.trim().startsWith('q='));
		const q = qParam ? Number(qParam.trim().slice(2)) : 1;
		if (
			tag &&
			tag !== '*' &&
			Number.isFinite(q) &&
			q > 0 &&
			(!best || q > best.q)
		) {
			best = { tag, q };
		}
	}
	if (!best) {
		return {};
	}
	const [language, ...rest] = best.tag.split('-');
	const region = rest.find((part) => /^[A-Za-z]{2}$/.test(part));
	return {
		language: language ? language.toLowerCase() : undefined,
		region: region?.toUpperCase(),
	};
}

/** The visitor's country from a CDN header. Ignores unknown and Tor codes. */
export function geoRegion(request: Request): string | undefined {
	for (const name of GEO_HEADERS) {
		const value = request.headers.get(name)?.trim().toUpperCase();
		if (value && /^[A-Z]{2}$/.test(value) && value !== 'XX' && value !== 'T1') {
			return value;
		}
	}
	return undefined;
}

/**
 * The context a server can see without help: platform `web`, the language
 * from Accept-Language, and the region from a CDN header or else the
 * language tag. OS version, device model and device class stay absent unless
 * the site supplies them; guessing from the User-Agent is unreliable.
 */
export function requestContext(
	request: Request,
	app: { appVersion?: string; buildNumber?: string },
): EvaluationContext {
	const { language, region } = preferredLanguage(request);
	const context: EvaluationContext = { platform: 'web' };
	if (language) {
		context.language = language;
	}
	const country = geoRegion(request) ?? region;
	if (country) {
		context.region = country;
	}
	if (app.appVersion) {
		context.appVersion = app.appVersion;
	}
	if (app.buildNumber) {
		context.buildNumber = app.buildNumber;
	}
	return context;
}
