// @vitest-environment happy-dom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
	Bunting,
	createTestBunting,
	type FlagRef,
} from '@sidetable/bunting-web';
import { BuntingProvider, useFlag } from '../src/index.js';

// Tell React this is a test environment that supports act().
(
	globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

const banner: FlagRef<string> = Object.freeze({
	key: 'web/banner',
	type: 'string',
	fallback: 'off',
});

function Banner() {
	return createElement('p', null, useFlag(banner));
}

const doc = (value: string) => ({
	format: 1 as const,
	app_identifier: 'app',
	environment: 'production',
	config_version: 'v1',
	flags: { 'web/banner': { type: 'string' as const, value } },
});

describe('@sidetable/bunting-react', () => {
	it('renders the same value on the server and in the first client render', () => {
		const html = renderToString(
			createElement(
				BuntingProvider,
				{ document: doc('sale') },
				createElement(Banner),
			),
		);
		expect(html).toBe('<p>sale</p>');
	});

	it('uses the fallback without a document', () => {
		const html = renderToString(
			createElement(BuntingProvider, { document: null }, createElement(Banner)),
		);
		expect(html).toBe('<p>off</p>');
	});

	it('re-renders when the client refreshes', async () => {
		vi.spyOn(globalThis, 'fetch').mockResolvedValue(
			new Response(JSON.stringify(doc('new')), { status: 200 }),
		);
		const client = new Bunting({
			initial: doc('old'),
			refreshOnReturnAfterMs: 0,
		});
		const container = document.createElement('div');
		const root = createRoot(container);
		await act(async () => {
			root.render(
				createElement(BuntingProvider, { client }, createElement(Banner)),
			);
		});
		expect(container.textContent).toBe('old');
		await act(async () => {
			await client.refresh();
		});
		expect(container.textContent).toBe('new');
		root.unmount();
	});

	it('works with test clients', () => {
		const html = renderToString(
			createElement(
				BuntingProvider,
				{ client: createTestBunting({ 'web/banner': 'test' }) },
				createElement(Banner),
			),
		);
		expect(html).toBe('<p>test</p>');
	});
});
