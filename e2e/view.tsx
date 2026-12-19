// The React shop page, rendered on the server and hydrated in the browser.

import { useFlag } from '@sidetable/bunting-react';
import {
	checkoutBanner,
	editorBetaEditor,
	storeNewPaywall,
	uiTheme,
} from './flags.web.js';

export function ShopView() {
	const banner = useFlag(checkoutBanner);
	const beta = useFlag(editorBetaEditor);
	const paywall = useFlag(storeNewPaywall);
	const theme = useFlag(uiTheme) as { accent?: string };
	return (
		<main>
			<p id="r-banner">{banner}</p>
			<p id="r-beta">{beta ? 'beta editor on' : 'beta editor off'}</p>
			<p id="r-paywall">{paywall ? 'new paywall' : 'old paywall'}</p>
			<p id="r-accent">{theme.accent ?? 'none'}</p>
		</main>
	);
}
