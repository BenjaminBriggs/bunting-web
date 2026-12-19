import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	BuntingServer,
	ID_COOKIE_MAX_AGE,
	type BuntingServerEvent,
	type BuntingServerOptions,
} from '../src/index.js';
import { flagsFor, nodeHandler } from '../src/node.js';
import {
	bootstrap,
	configText,
	ENDPOINT,
	fakeCdn,
	sign,
	type FakeCdn,
} from './fixture.js';

const servers: BuntingServer[] = [];
afterEach(() => {
	for (const s of servers.splice(0)) {
		s.close();
	}
	vi.useRealTimers();
});

async function setup(
	options: Partial<BuntingServerOptions> = {},
	publish = true,
): Promise<{
	cdn: FakeCdn;
	server: BuntingServer;
	events: BuntingServerEvent[];
}> {
	const cdn = fakeCdn();
	if (publish) {
		cdn.publish(configText());
	}
	const events: BuntingServerEvent[] = [];
	const server = new BuntingServer({
		bootstrap,
		environment: 'production',
		fetch: cdn.fetch,
		onEvent: (e) => events.push(e),
		...options,
	});
	servers.push(server);
	await server.ready();
	return { cdn, server, events };
}

const UUID =
	/^[0-9A-F]{8}-[0-9A-F]{4}-4[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/;

function request(
	headers: Record<string, string> = {},
	url = 'https://shop.example/',
	method = 'GET',
) {
	return new Request(url, { headers, method });
}

describe('config loading', () => {
	it('fetches, verifies and activates the config', async () => {
		const { server, cdn, events } = await setup();
		expect(server.configVersion).toBe('2026-12-19.1');
		expect(cdn.requests.map((r) => r.url)).toEqual([
			ENDPOINT,
			`${ENDPOINT}.sig`,
		]);
		expect(events).toEqual([
			{
				type: 'config-updated',
				configVersion: '2026-12-19.1',
				from: 'network',
			},
		]);
	});

	it('takes the signature from the response header when present', async () => {
		const cdn = fakeCdn();
		cdn.signatureInHeader = true;
		cdn.publish(configText());
		const server = new BuntingServer({
			bootstrap,
			environment: 'production',
			fetch: cdn.fetch,
		});
		servers.push(server);
		expect(await server.ready()).toBe(true);
		expect(cdn.requests.map((r) => r.url)).toEqual([ENDPOINT]);
	});

	it('sends the ETag back and handles 304', async () => {
		const { server, cdn } = await setup();
		await expect(server.refresh()).resolves.toBe('unchanged');
		expect(cdn.requests.at(-1)?.headers.get('if-none-match')).toBe('"v1"');
	});

	it('keeps the verified config when a new one fails the signature check', async () => {
		const { server, cdn, events } = await setup();
		const tampered = configText({ config_version: '2026-12-19.2' });
		cdn.publish(tampered, sign(configText()));
		await expect(server.refresh()).resolves.toBe('rejected');
		expect(server.configVersion).toBe('2026-12-19.1');
		expect(events.at(-1)).toMatchObject({ type: 'config-rejected' });
	});

	it('rejects a config signed by an unknown key', async () => {
		const { server, cdn } = await setup();
		const next = configText({ config_version: '2026-12-19.2' });
		cdn.publish(next, sign(next, 'someone-else'));
		await expect(server.refresh()).resolves.toBe('rejected');
		expect(server.configVersion).toBe('2026-12-19.1');
	});

	it("rejects another app's config", async () => {
		const { server, cdn } = await setup();
		cdn.publish(
			configText({ app_identifier: 'other-app', config_version: 'x' }),
		);
		await expect(server.refresh()).resolves.toBe('rejected');
		expect(server.configVersion).toBe('2026-12-19.1');
	});

	it('starts from a seed when the CDN is down', async () => {
		const cdn = fakeCdn();
		cdn.down = true;
		const text = configText();
		const server = new BuntingServer({
			bootstrap,
			environment: 'production',
			fetch: cdn.fetch,
			seed: { config: text, signature: sign(text) },
		});
		servers.push(server);
		expect(await server.ready()).toBe(true);
		expect(server.configVersion).toBe('2026-12-19.1');
	});

	it('never activates a seed that fails verification', async () => {
		const cdn = fakeCdn();
		cdn.down = true;
		const server = new BuntingServer({
			bootstrap,
			environment: 'production',
			fetch: cdn.fetch,
			seed: { config: configText(), signature: sign('something else') },
		});
		servers.push(server);
		expect(await server.ready()).toBe(false);
	});

	it('refreshes in the background once the interval has passed', async () => {
		const { server, cdn } = await setup({ refreshIntervalMs: 60_000 });
		const before = cdn.requests.length;
		await server.for(request());
		expect(cdn.requests.length).toBe(before);
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(Date.now() + 61_000);
		await server.for(request());
		expect(cdn.requests.length).toBe(before + 1);
	});
});

describe('identity and consent', () => {
	it('mints an HttpOnly, SameSite=Lax, Secure ID cookie', async () => {
		const { server } = await setup();
		const flags = await server.for(request());
		expect(flags.visitorId).toMatch(UUID);
		expect(flags.setCookie).toEqual([
			`bunting_id=${flags.visitorId}; Path=/; Max-Age=${ID_COOKIE_MAX_AGE}; SameSite=Lax; HttpOnly; Secure`,
		]);
	});

	it('reuses the visitor ID, upper-cased, and renews the cookie', async () => {
		const { server } = await setup();
		const id = 'aaaaaaaa-0000-4000-8000-000000000001';
		const flags = await server.for(
			request({ cookie: `a=1; bunting_id=${id}` }),
		);
		expect(flags.visitorId).toBe(id.toUpperCase());
		expect(flags.setCookie[0]).toContain(`bunting_id=${id.toUpperCase()};`);
	});

	it('replaces an ID that is not a UUID', async () => {
		const { server } = await setup();
		const flags = await server.for(request({ cookie: 'bunting_id=../../etc' }));
		expect(flags.visitorId).toMatch(UUID);
	});

	it('leaves Secure off for plain http', async () => {
		const { server } = await setup();
		const flags = await server.for(request({}, 'http://localhost:3000/'));
		expect(flags.setCookie[0]).not.toContain('Secure');
	});

	it('without consent sets no cookie, clears an old one, and keeps the visitor out of tests', async () => {
		const { server } = await setup({ mayPersistId: () => false });
		const fresh = await server.for(request());
		expect(fresh.setCookie).toEqual([]);
		expect(fresh.visitorId).toBeUndefined();
		const returning = await server.for(
			request({ cookie: 'bunting_id=AAAAAAAA-0000-4000-8000-000000000001' }),
		);
		expect(returning.setCookie).toEqual([
			'bunting_id=; Path=/; Max-Age=0; SameSite=Lax; HttpOnly; Secure',
		]);
		const doc = returning.document()!;
		expect(doc.flags['test/checkout_experiment']).toEqual({
			type: 'string',
			value: 'no-test-default',
		});
		// A rollout at 100% doesn't need a bucket, so it still applies.
		expect(doc.flags['rollout/enrolled']?.value).toBe(true);
	});
});

describe('evaluation', () => {
	it('works out language and region from the request', async () => {
		const { server } = await setup();
		const flags = await server.for(
			request({ 'accept-language': 'fr-CA;q=0.5, en-US, *;q=0.1' }),
		);
		expect(flags.evaluation('cond/region_in')?.value).toBe(true);
		const geo = await server.for(
			request({ 'accept-language': 'en-US', 'cf-ipcountry': 'GB' }),
		);
		expect(geo.evaluation('cond/region_in')?.value).toBe(false);
	});

	it('asks for custom attributes by name, only when used', async () => {
		const attributes = vi.fn(() => ({ beta_tester: true }));
		const { server } = await setup({ attributes });
		const flags = await server.for(request());
		expect(attributes).toHaveBeenCalledWith(expect.any(Request), [
			'beta_tester',
			'loyalty_tier',
		]);
		expect(flags.bool('web/beta_feature', false)).toBe(true);
	});

	it('reads server-only flags on the server, never in the document', async () => {
		const { server } = await setup();
		const flags = await server.for(request());
		expect(flags.string('server/secret', 'fallback')).toBe(
			'only-on-the-server',
		);
		expect(flags.document()?.flags['server/secret']).toBeUndefined();
		expect(flags.serialize()?.body).not.toContain('only-on-the-server');
	});

	it('decodes typed reads and falls back on a type mismatch', async () => {
		const { server } = await setup();
		const flags = await server.for(request());
		expect(flags.json('types/json_flag', null)).toEqual({
			sections: ['home', 'profile'],
		});
		expect(flags.date('types/fractional_date', new Date(0)).toISOString()).toBe(
			'2026-07-02T00:00:00.123Z',
		);
		expect(
			flags.get({ key: 'types/whole_int', type: 'string', fallback: 'x' }),
		).toBe('x');
		expect(flags.bool('missing', true)).toBe(true);
	});

	it('gives fallbacks and no document before a config loads', async () => {
		const { server } = await setup({}, false);
		const flags = await server.for(request());
		expect(flags.bool('cond/region_in', false)).toBe(false);
		expect(flags.document()).toBeUndefined();
		expect(flags.handoffTag()).toBe('');
		expect(flags.setCookie).toHaveLength(1);
	});
});

describe('handoff tag', () => {
	it('carries the document as inert, escaped JSON with its ETag', async () => {
		const { server } = await setup();
		const flags = await server.for(request());
		const tag = flags.handoffTag();
		const inner =
			/^<script type="application\/json" id="bunting-handoff" data-etag="&quot;[\w-]+&quot;">(.*)<\/script>$/s.exec(
				tag,
			);
		expect(inner).not.toBeNull();
		expect(inner![1]).not.toMatch(/[<>&\u2028\u2029]/);
		expect(JSON.parse(inner![1]!)).toEqual(flags.document());
	});
});

describe('route handler', () => {
	it('answers with the document, privately, with an ETag', async () => {
		const { server } = await setup({ debug: false });
		const res = await server.handle(request());
		expect(res.status).toBe(200);
		expect(res.headers.get('cache-control')).toBe('private, no-cache');
		expect(res.headers.get('vary')).toBe('Cookie');
		expect(res.headers.get('etag')).toMatch(/^"[\w-]{22}"$/);
		expect(res.headers.getSetCookie()).toHaveLength(1);
		const doc = await res.json();
		expect(doc.format).toBe(1);
		expect(Object.keys(doc.flags)).toContain('web/beta_feature');
		expect(doc.debug).toBeUndefined();
	});

	it('answers 304 when nothing changed', async () => {
		const { server } = await setup();
		const first = await server.handle(request());
		const cookie = first.headers.getSetCookie()[0]!.split(';')[0]!;
		const etag = first.headers.get('etag')!;
		const second = await server.handle(
			request({ cookie, 'if-none-match': `W/${etag}` }),
		);
		expect(second.status).toBe(304);
		expect(await second.text()).toBe('');
	});

	it('includes reasons and the fingerprint with debug on', async () => {
		const { server } = await setup({ debug: true });
		const doc = await (await server.handle(request())).json();
		expect(doc.debug.fingerprint).toMatch(/^2026-12-19\.1\./);
		expect(Object.keys(doc.debug.reasons)).toEqual(Object.keys(doc.flags));
	});

	it('refuses other methods', async () => {
		const { server } = await setup();
		const res = await server.handle(
			request({}, 'https://shop.example/', 'POST'),
		);
		expect(res.status).toBe(405);
		expect(res.headers.get('allow')).toBe('GET, HEAD');
	});

	it('answers 503 before a config loads', async () => {
		const { server } = await setup({}, false);
		const res = await server.handle(request());
		expect(res.status).toBe(503);
		expect(res.headers.get('cache-control')).toBe('no-store');
	});
});

describe('Node adapter', () => {
	it('serves the route and sets cookies through node:http', async () => {
		const { server } = await setup();
		const handler = nodeHandler(server);
		const http = createServer((req, res) => {
			if (req.url === '/page') {
				void flagsFor(server, req, res).then((flags) => {
					res.setHeader('content-type', 'text/html');
					res.end(flags.handoffTag());
				});
			} else {
				void handler(req, res);
			}
		});
		await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
		const { port } = http.address() as AddressInfo;
		try {
			const res = await fetch(`http://127.0.0.1:${port}/api/bunting`);
			expect(res.status).toBe(200);
			const cookie = res.headers.getSetCookie()[0]!;
			expect(cookie).not.toContain('Secure');
			const page = await fetch(`http://127.0.0.1:${port}/page`, {
				headers: { cookie: cookie.split(';')[0]! },
			});
			expect(await page.text()).toContain('id="bunting-handoff"');
		} finally {
			http.close();
		}
	});
});
