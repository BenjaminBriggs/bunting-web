// A customer's site for the end-to-end run, in Node: a CDN holding the signed
// config, and an origin that verifies it with @sidetable/bunting-server. The origin
// server-renders a plain page and a React page with the handoff, serves a
// cached static page, mounts the route handler, and has sign-in, sign-out
// and a consent cookie.

import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import {
	createBuntingServer,
	type BuntingServerEvent,
} from '@sidetable/bunting-server';
import { sendResponse, toRequest } from '@sidetable/bunting-server/node';
import { BuntingProvider } from '@sidetable/bunting-react';
import { checkoutBanner } from './flags.server.js';
import {
	APP_IDENTIFIER,
	HOSTILE_TAGLINE,
	KID,
	publicKey,
	shopConfig,
	sign,
} from './shop.js';
import { ShopView } from './view.js';

const CSP =
	"default-src 'self'; script-src 'self'; object-src 'none'; base-uri 'none'";
const hasCookie = (request: Request, pair: string) =>
	new RegExp(`(?:^|;\\s*)${pair}(?:;|$)`).test(
		request.headers.get('cookie') ?? '',
	);

async function listen(server: Server): Promise<number> {
	await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
	return (server.address() as AddressInfo).port;
}

function escapeHtml(s: string): string {
	return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

function page(title: string, body: string, script: string): string {
	return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title></head><body>
${body}
<script src="${script}"></script>
</body></html>`;
}

export async function start(assets: { app: string; react: string }) {
	const config = shopConfig();
	const signature = sign(config);
	const cdnLog: string[] = [];
	const events: BuntingServerEvent[] = [];

	const cdn = createServer((req, res) => {
		cdnLog.push(`${req.method} ${req.url}`);
		if (req.url === `/${APP_IDENTIFIER}/config.json.sig`) {
			res.end(signature);
		} else if (req.url !== `/${APP_IDENTIFIER}/config.json`) {
			res.writeHead(404).end();
		} else if (req.headers['if-none-match'] === '"v1"') {
			res.writeHead(304, { etag: '"v1"' }).end();
		} else {
			res
				.writeHead(200, { etag: '"v1"', 'content-type': 'application/json' })
				.end(config);
		}
	});
	const cdnPort = await listen(cdn);

	const bunting = createBuntingServer({
		bootstrap: {
			app_identifier: APP_IDENTIFIER,
			endpoint_url: `http://127.0.0.1:${cdnPort}/${APP_IDENTIFIER}/config.json`,
			public_keys: [{ kid: KID, pem: publicKey() }],
		},
		environment: 'production',
		// The server answers custom attributes from its own session; the
		// browser never states them.
		attributes: (request) => ({
			beta_tester: hasCookie(request, 'session=alice'),
		}),
		mayPersistId: (request) => !hasCookie(request, 'consent=no'),
		onEvent: (event) => events.push(event),
	});
	if (!(await bunting.ready())) {
		throw new Error(`config did not load: ${JSON.stringify(events)}`);
	}
	const appJs = readFileSync(assets.app);
	const reactJs = readFileSync(assets.react);

	const origin = createServer((req, res) => {
		const request = toRequest(req);
		const url = new URL(request.url);
		const html = (
			body: string,
			cookies: readonly string[],
			cache = 'private, no-cache',
		) => {
			res.writeHead(200, {
				'content-type': 'text/html; charset=utf-8',
				'cache-control': cache,
				'content-security-policy': CSP,
				...(cookies.length ? { 'set-cookie': [...cookies] } : {}),
			});
			res.end(body);
		};
		const route = async () => {
			switch (url.pathname) {
				case '/': {
					// Values computed once, used for the HTML and handed to the client.
					const flags = await bunting.for(request);
					const banner = flags.get(checkoutBanner);
					return html(
						page(
							'Shop',
							`<p id="banner">${escapeHtml(banner)}</p>\n${flags.handoffTag()}`,
							'/app.js',
						),
						flags.setCookie,
					);
				}
				case '/react': {
					const flags = await bunting.for(request);
					const markup = renderToString(
						createElement(
							BuntingProvider,
							{ document: flags.document() ?? null },
							createElement(ShopView),
						),
					);
					return html(
						page(
							'Shop',
							`<div id="root">${markup}</div>\n${flags.handoffTag()}`,
							'/react.js',
						),
						flags.setCookie,
					);
				}
				case '/static':
					// The same app shell from a shared cache: nothing per visitor in it.
					return html(page('Shop', '', '/app.js'), [], 'public, max-age=3600');
				case '/api/bunting':
					return sendResponse(res, await bunting.handle(request));
				case '/login':
				case '/logout': {
					if (request.method !== 'POST') {
						return res.writeHead(405).end();
					}
					const value =
						url.pathname === '/login' ? 'session=alice' : 'session=; Max-Age=0';
					return res
						.writeHead(204, {
							'set-cookie': `${value}; Path=/; HttpOnly; SameSite=Lax`,
						})
						.end();
				}
				case '/app.js':
				case '/react.js':
					return res
						.writeHead(200, {
							'content-type': 'text/javascript',
							'cache-control': 'public, max-age=3600',
						})
						.end(url.pathname === '/app.js' ? appJs : reactJs);
				default:
					return res.writeHead(404).end();
			}
		};
		route().catch((error: unknown) => {
			res.writeHead(500).end(String(error));
		});
	});
	const port = await listen(origin);

	return {
		url: `http://localhost:${port}`,
		cdnOrigin: `http://127.0.0.1:${cdnPort}`,
		cdnLog,
		events,
		hostileTagline: HOSTILE_TAGLINE,
		close() {
			bunting.close();
			origin.closeAllConnections();
			cdn.closeAllConnections();
			origin.close();
			cdn.close();
		},
	};
}
