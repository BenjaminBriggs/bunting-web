// The browser side of the React page: hydrate the server's markup from the
// handoff, and report any hydration mismatch.

import { hydrateRoot } from 'react-dom/client';
import { Bunting } from '@sidetable/bunting-web';
import { BuntingProvider } from '@sidetable/bunting-react';
import { ShopView } from './view.js';

declare global {
	interface Window {
		__bunting: Bunting;
		__reactErrors: string[];
		__ssrHtml: string;
		__hydrated: boolean;
	}
}

const root = document.getElementById('root')!;
window.__ssrHtml = root.innerHTML;
window.__reactErrors = [];
const bunting = new Bunting();
window.__bunting = bunting;
hydrateRoot(
	root,
	<BuntingProvider client={bunting}>
		<ShopView />
	</BuntingProvider>,
	{
		onRecoverableError: (error) => window.__reactErrors.push(String(error)),
		onUncaughtError: (error) => window.__reactErrors.push(String(error)),
	},
);
requestAnimationFrame(() => {
	window.__hydrated = true;
});
