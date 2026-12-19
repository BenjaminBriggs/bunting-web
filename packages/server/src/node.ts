// Adapters for Node's http module and Express-style frameworks, which use
// IncomingMessage and ServerResponse instead of the Fetch API.

import type { IncomingMessage, ServerResponse } from 'node:http';
import type { BuntingServer } from './index.js';
import type { RequestFlags } from './flags.js';

/**
 * A Fetch API Request with the incoming request's method, URL and headers.
 * The body isn't copied; Bunting only reads headers.
 */
export function toRequest(req: IncomingMessage): Request {
	const encrypted = (req.socket as { encrypted?: boolean } | undefined)
		?.encrypted;
	const host = req.headers.host ?? 'localhost';
	const url = new URL(
		req.url ?? '/',
		`${encrypted ? 'https' : 'http'}://${host}`,
	);
	const headers = new Headers();
	for (const [name, value] of Object.entries(req.headers)) {
		if (Array.isArray(value)) {
			for (const v of value) {
				headers.append(name, v);
			}
		} else if (value !== undefined) {
			headers.set(name, value);
		}
	}
	return new Request(url, { method: req.method ?? 'GET', headers });
}

/** Write a Fetch API Response to a ServerResponse. */
export async function sendResponse(
	res: ServerResponse,
	response: Response,
): Promise<void> {
	res.statusCode = response.status;
	for (const [name, value] of response.headers) {
		if (name !== 'set-cookie') {
			res.setHeader(name, value);
		}
	}
	const cookies = response.headers.getSetCookie();
	if (cookies.length > 0) {
		res.setHeader('set-cookie', cookies);
	}
	res.end(
		response.body ? Buffer.from(await response.arrayBuffer()) : undefined,
	);
}

/** The route handler for Node http or Express: `app.get('/api/bunting', handler)`. */
export function nodeHandler(server: BuntingServer) {
	return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
		await sendResponse(res, await server.handle(toRequest(req)));
	};
}

/** Evaluate for a request and add the ID cookie to the response. */
export async function flagsFor(
	server: BuntingServer,
	req: IncomingMessage,
	res: ServerResponse,
): Promise<RequestFlags> {
	const flags = await server.for(toRequest(req));
	if (flags.setCookie.length > 0) {
		res.appendHeader('set-cookie', [...flags.setCookie]);
	}
	return flags;
}

/**
 * Express or Connect middleware that evaluates once per request and puts
 * the result on `res.locals.bunting` (and `req.bunting`).
 */
export function middleware(server: BuntingServer) {
	return (
		req: IncomingMessage & { bunting?: RequestFlags },
		res: ServerResponse & { locals?: Record<string, unknown> },
		next: (error?: unknown) => void,
	): void => {
		flagsFor(server, req, res).then((flags) => {
			req.bunting = flags;
			if (res.locals) {
				res.locals.bunting = flags;
			}
			next();
		}, next);
	};
}
