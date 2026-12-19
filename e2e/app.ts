// The browser side of the plain page: what a customer's bundle does. It reads
// synchronously from the server's handoff, and refreshes only when the page
// came without one.

import { Bunting } from '@sidetable/bunting-web';
import {
	checkoutBanner,
	editorBetaEditor,
	limitsMaxItems,
	promoEndsAt,
	storeNewPaywall,
	uiTagline,
	uiTheme,
} from './flags.web.js';

declare global {
	interface Window {
		__results: Record<string, unknown>;
		__bunting: Bunting;
		__read: () => Record<string, unknown>;
		__ready: Promise<void>;
	}
}

const bunting = new Bunting();
const read = () => ({
	paywall: bunting.get(storeNewPaywall),
	beta: bunting.get(editorBetaEditor),
	banner: bunting.get(checkoutBanner),
	tagline: bunting.get(uiTagline),
	theme: bunting.get(uiTheme),
	endsAt: bunting.get(promoEndsAt).toISOString(),
	maxItems: bunting.get(limitsMaxItems),
});

// Synchronous: no await between construction and the first read.
const t0 = performance.now();
const initial = read();
const readMs = performance.now() - t0;
const ssrBanner = document.getElementById('banner')?.textContent ?? null;

window.__bunting = bunting;
window.__read = read;
window.__results = {
	initial,
	readMs,
	status: bunting.status(),
	assignments: bunting.assignments(),
	flagKeys: Object.keys(bunting.document()?.flags ?? {}),
	documentCookie: document.cookie,
	// The server's HTML and the client's first read agree, so hydration has
	// nothing to correct.
	ssrBannerMatches: ssrBanner === null ? null : ssrBanner === initial.banner,
};

window.__ready = (async () => {
	if (bunting.status().source === 'none') {
		// A cached or static page carries no handoff: ask the route handler once.
		const result = await bunting.refresh();
		window.__results.afterRefresh = {
			result,
			values: read(),
			status: bunting.status(),
		};
	}
})();
