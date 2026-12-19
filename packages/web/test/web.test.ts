// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadBundle } from '../../core/test/bundle.js';
import {
	Bunting,
	createTestBunting,
	HANDOFF_ID,
	type BrowserDocument,
} from '../src/index.js';

const bundle = loadBundle();
const produced: BrowserDocument = bundle.browser_document.cases[0].expected;

function putHandoff(doc: unknown, etag?: string) {
	const el = document.createElement('script');
	el.type = 'application/json';
	el.id = HANDOFF_ID;
	if (etag) {
		el.dataset.etag = etag;
	}
	el.textContent = typeof doc === 'string' ? doc : JSON.stringify(doc);
	document.body.append(el);
}

beforeEach(() => {
	document.body.innerHTML = '';
	localStorage.clear();
});
afterEach(() => {
	vi.restoreAllMocks();
});

describe('consumer cases from the conformance bundle', () => {
	interface ConsumerCase {
		name: string;
		document: unknown;
		expected: {
			accepted: boolean;
			readable: Record<
				string,
				{ type: 'date' | 'json' | 'string'; value: string }
			>;
		};
	}
	const cases: ConsumerCase[] = bundle.browser_document.consumer_cases;
	it.each(cases)('$name', (c) => {
		const client = new Bunting({ initial: c.document as BrowserDocument });
		if (!c.expected.accepted) {
			expect(client.document()).toBeNull();
			expect(client.status().source).toBe('none');
			return;
		}
		const doc = client.document()!;
		const readable = Object.keys(c.expected.readable).sort();
		const keys = Object.keys(doc.flags).sort();
		const sentinel = Symbol('fallback');
		const reads = keys.filter((key) => {
			const flag = doc.flags[key] as { type?: string } | undefined;
			const type = typeof flag?.type === 'string' ? flag.type : 'string';
			const got = client.get({
				key,
				type: type as never,
				fallback: sentinel as never,
			});
			return got !== sentinel;
		});
		expect(reads.sort()).toEqual(readable);
		for (const key of readable) {
			const { type, value } = c.expected.readable[key];
			const got = client.get({ key, type, fallback: undefined as never });
			if (type === 'date') {
				expect((got as Date).getTime()).toBe(Date.parse(value));
			} else if (type === 'json') {
				expect(got).toEqual(JSON.parse(value));
			} else {
				expect(got).toBe(value);
			}
		}
	});
});

describe('Bunting', () => {
	it('reads the handoff synchronously', () => {
		putHandoff(produced, '"abc"');
		const client = new Bunting();
		expect(client.status()).toMatchObject({
			source: 'handoff',
			configVersion: produced.config_version,
		});
		expect(client.bool('cond/platform_web_only', false)).toBe(true);
		expect(client.int('types/whole_int', 0)).toBe(42);
		expect(client.double('types/whole_double', 0)).toBe(2);
		expect(client.json('types/json_flag', null)).toEqual({
			sections: ['home', 'profile'],
		});
		expect(
			client.date('types/fractional_date', new Date(0)).toISOString(),
		).toBe('2026-07-02T00:00:00.123Z');
	});

	it('gives the fallback for missing flags and other types', () => {
		const client = new Bunting({ initial: produced });
		expect(client.bool('missing', true)).toBe(true);
		expect(client.string('cond/platform_web_only', 'x')).toBe('x');
	});

	it('keeps object identity for the same document', () => {
		const client = new Bunting({ initial: produced });
		expect(client.json('types/json_flag', null)).toBe(
			client.json('types/json_flag', null),
		);
	});

	it('ignores a broken handoff', () => {
		putHandoff('{not json');
		expect(new Bunting().status().source).toBe('none');
	});

	it('lists test assignments', () => {
		const client = new Bunting({ initial: produced });
		const expected: Record<string, string> = {};
		for (const flag of Object.values(produced.flags)) {
			if (flag.test && flag.group) {
				expected[flag.test] = flag.group;
			}
		}
		expect(Object.keys(expected).length).toBeGreaterThan(0);
		expect(client.assignments()).toEqual(expected);
	});

	it('refreshes with the handoff etag and handles 304', async () => {
		putHandoff(produced, '"v1"');
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(null, { status: 304 }));
		const client = new Bunting();
		await expect(client.refresh()).resolves.toBe('unchanged');
		const [url, init] = fetch.mock.calls[0]!;
		expect(url).toBe('/api/bunting');
		expect(init).toMatchObject({
			credentials: 'same-origin',
			headers: { 'if-none-match': '"v1"' },
		});
	});

	it('applies a new document and notifies subscribers once', async () => {
		const next = {
			...produced,
			flags: { 'web/new': { type: 'bool', value: true } },
		};
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify(next), {
				status: 200,
				headers: { etag: '"v2"' },
			}),
		);
		const client = new Bunting({ initial: produced });
		const listener = vi.fn();
		client.subscribe(listener);
		const [a, b] = await Promise.all([client.refresh(), client.refresh()]);
		expect(a).toBe('updated');
		expect(b).toBe('updated');
		expect(listener).toHaveBeenCalledTimes(1);
		expect(client.bool('web/new', false)).toBe(true);
		expect(client.status().source).toBe('server');
	});

	it('reports failure and keeps values when the server errors', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response('nope', { status: 503 }),
		);
		const client = new Bunting({ initial: produced });
		await expect(client.refresh()).resolves.toBe('failed');
		expect(client.bool('cond/platform_web_only', false)).toBe(true);
	});

	it('only saves to localStorage when asked', async () => {
		vi.spyOn(globalThis, 'fetch').mockImplementation(
			async () => new Response(JSON.stringify(produced), { status: 200 }),
		);
		await new Bunting({ initial: null }).refresh();
		expect(localStorage.length).toBe(0);
		await new Bunting({ initial: null, persist: 'local' }).refresh();
		expect(new Bunting({ persist: 'local' }).status().source).toBe('saved');
	});

	it('allows overrides only in debug', () => {
		const off = new Bunting({ initial: produced });
		off.setOverride('cond/platform_web_only', false);
		expect(off.bool('cond/platform_web_only', true)).toBe(true);
		const on = new Bunting({ initial: produced, debug: true });
		on.setOverride('cond/platform_web_only', false);
		expect(on.bool('cond/platform_web_only', true)).toBe(false);
		on.clearOverrides();
		expect(on.bool('cond/platform_web_only', false)).toBe(true);
	});

	it('refreshes when a tab comes back after the threshold', async () => {
		const fetch = vi
			.spyOn(globalThis, 'fetch')
			.mockResolvedValue(new Response(null, { status: 304 }));
		const client = new Bunting({
			initial: produced,
			refreshOnReturnAfterMs: 1,
		});
		const state = vi.spyOn(document, 'visibilityState', 'get');
		state.mockReturnValue('hidden');
		document.dispatchEvent(new Event('visibilitychange'));
		await new Promise((r) => setTimeout(r, 5));
		state.mockReturnValue('visible');
		document.dispatchEvent(new Event('visibilitychange'));
		expect(fetch).toHaveBeenCalledTimes(1);
		client.close();
	});
});

describe('createTestBunting', () => {
	it('infers types from values', () => {
		const when = new Date('2026-12-19T00:00:00Z');
		const client = createTestBunting({
			on: true,
			count: 3,
			ratio: 0.5,
			name: 'x',
			when,
			config: { a: 1 },
		});
		expect(client.bool('on', false)).toBe(true);
		expect(client.int('count', 0)).toBe(3);
		expect(client.double('ratio', 0)).toBe(0.5);
		expect(client.string('name', '')).toBe('x');
		expect(client.date('when', new Date(0)).getTime()).toBe(when.getTime());
		expect(client.json('config', null)).toEqual({ a: 1 });
	});
});
