// End-to-end: the built packages in real browsers against a real origin.
//
//   pnpm run build && node e2e/run.mjs                 # chromium, firefox, webkit
//   node e2e/run.mjs webkit                            # just these
//
// Each browser runs with crypto.subtle removed, so anything on the browser
// side that tried to verify or hash would throw. Browsers come from
// Playwright's cache (`npx playwright-core install chromium-headless-shell
// firefox webkit`); CHROMIUM_PATH points Chromium at another build.

import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium, firefox, webkit } from 'playwright-core';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(ROOT, 'dist/e2e');
const DIST = {
	'@sidetable/bunting-core': 'packages/core/dist/index.js',
	'@sidetable/bunting-server': 'packages/server/dist/index.js',
	'@sidetable/bunting-server/node': 'packages/server/dist/node.js',
	'@sidetable/bunting-web': 'packages/web/dist/index.js',
	'@sidetable/bunting-react': 'packages/react/dist/index.js',
	'@sidetable/bunting-cli': 'packages/cli/dist/index.js',
};
for (const file of Object.values(DIST)) {
	if (!existsSync(resolve(ROOT, file))) {
		console.error(`${file} is missing: run pnpm run build first`);
		process.exit(1);
	}
}

// Resolve the workspace packages to their built output, as an app would.
const workspace = {
	name: 'workspace',
	setup(b) {
		b.onResolve({ filter: /^@sidetable\/bunting-/ }, (args) => ({
			path: resolve(ROOT, DIST[args.path]),
		}));
	},
};
const common = {
	bundle: true,
	format: 'esm',
	target: 'es2022',
	logLevel: 'warning',
	jsx: 'automatic',
	plugins: [workspace],
};

// 1. Generate the flag accessors from the shop's config, as `bunting codegen` would.
mkdirSync(OUT, { recursive: true });
await build({
	...common,
	entryPoints: ['e2e/shop.ts'],
	outfile: `${OUT}/shop.mjs`,
	platform: 'node',
});
const { shopConfig } = await import(`${OUT}/shop.mjs`);
const { decodeArtifact } = await import(
	resolve(ROOT, DIST['@sidetable/bunting-core'])
);
const { generate } = await import(
	resolve(ROOT, DIST['@sidetable/bunting-cli'])
);
const generated = generate(decodeArtifact(shopConfig()).artifact, {
	environment: 'production',
});
writeFileSync('e2e/flags.web.ts', generated.web);
writeFileSync('e2e/flags.server.ts', generated.server);

// 2. Bundle the site for Node and the two pages for the browser.
await build({
	...common,
	entryPoints: ['e2e/site.ts'],
	outfile: `${OUT}/site.mjs`,
	platform: 'node',
	external: ['react', 'react-dom', 'react-dom/*'],
});
for (const [entry, out] of [
	['e2e/app.ts', 'app.js'],
	['e2e/react-app.tsx', 'react.js'],
]) {
	await build({
		...common,
		entryPoints: [entry],
		outfile: `${OUT}/${out}`,
		platform: 'browser',
		minify: true,
		define: { 'process.env.NODE_ENV': '"production"' },
	});
}

const { start } = await import(`${OUT}/site.mjs`);
const site = await start({ app: `${OUT}/app.js`, react: `${OUT}/react.js` });

const ENGINES = { chromium, firefox, webkit };
const wanted = process.argv.slice(2).length
	? process.argv.slice(2)
	: (process.env.BROWSERS ?? 'chromium,firefox,webkit').split(',');

let failures = 0;
for (const name of wanted) {
	const engine = ENGINES[name];
	if (!engine) {
		console.error(`Unknown browser ${name}`);
		failures++;
		continue;
	}
	const launch =
		name === 'chromium' && process.env.CHROMIUM_PATH
			? { executablePath: process.env.CHROMIUM_PATH }
			: {};
	const browser = await engine.launch(launch);
	console.log(`\n${name} ${browser.version()}`);
	try {
		failures += await runChecks(browser, (ok, label) => {
			console.log(`  ${ok ? 'pass' : 'FAIL'}  ${label}`);
			return ok ? 0 : 1;
		});
	} finally {
		await browser.close();
	}
}

console.log(
	`\nCDN requests, all from the server: ${site.cdnLog.length} (${site.cdnLog.join(', ')})`,
);
site.close();
console.log(failures ? `${failures} FAILED` : 'all passed');
process.exitCode = failures ? 1 : 0;

async function runChecks(browser, check) {
	let failed = 0;
	const pageErrors = [];
	const requests = [];
	const open = async (context) => {
		const page = await context.newPage();
		page.on('pageerror', (e) => pageErrors.push(String(e)));
		return page;
	};
	const newContext = async () => {
		// en-GB, so the server works out region GB from Accept-Language.
		const context = await browser.newContext({ locale: 'en-GB' });
		await context.addInitScript(() => {
			Object.defineProperty(globalThis.crypto, 'subtle', {
				configurable: true,
				get() {
					throw new Error('crypto.subtle is disabled in this test');
				},
			});
			window.__cspViolations = [];
			document.addEventListener('securitypolicyviolation', (e) =>
				window.__cspViolations.push(e.violatedDirective),
			);
		});
		context.on('request', (r) =>
			requests.push({ method: r.method(), url: r.url() }),
		);
		return context;
	};
	const idCookie = async (context) =>
		(await context.cookies()).find((c) => c.name === 'bunting_id');

	// 1. A server-rendered page with the handoff
	const context = await newContext();
	const page = await open(context);
	const response = await page.goto(`${site.url}/`);
	const html = await response.text();
	await page.evaluate(() => window.__ready);
	let r = await page.evaluate(() => window.__results);
	failed += check(
		await page.evaluate(() => {
			try {
				void crypto.subtle;
				return false;
			} catch {
				return true;
			}
		}),
		'crypto.subtle is unavailable to the page',
	);
	failed += check(
		r.status.source === 'handoff' && r.flagKeys.length === 7,
		`the first read comes from the handoff, synchronously (${r.flagKeys.length} flags, ${r.readMs.toFixed(2)} ms for 7 typed reads)`,
	);
	failed += check(
		!r.flagKeys.includes('ops/db_pool_size') &&
			!html.includes('ops/db_pool_size'),
		'a flag not available to web is in neither the document nor the page',
	);
	failed += check(
		r.initial.banner === 'Free shipping in the UK',
		`the server worked out region GB from Accept-Language: "${r.initial.banner}"`,
	);
	failed += check(
		r.initial.maxItems === 20 &&
			r.initial.endsAt === '2027-01-31T00:00:00.000Z' &&
			r.initial.theme?.accent === 'blue',
		'int, date and json values decode from the wire encoding',
	);
	failed += check(
		r.ssrBannerMatches === true,
		"the server's HTML and the first client read agree",
	);
	failed += check(
		r.initial.beta === false,
		'beta_editor is off for a signed-out visitor',
	);
	const group = r.assignments.paywall_test;
	failed += check(
		['control', 'treatment'].includes(group) &&
			r.initial.paywall === (group === 'treatment'),
		`the test assignment is reported for analytics and matches the value (paywall_test=${group})`,
	);
	failed += check(
		r.documentCookie === '',
		'the ID cookie is HttpOnly: document.cookie is empty',
	);
	const id = await idCookie(context);
	const days = id ? Math.round((id.expires - Date.now() / 1000) / 86400) : 0;
	// The server asks for 400 days. A browser may keep the cookie for less:
	// WebKit on Linux caps cookie lifetimes at 365 days.
	const setCookie = (await response.headerValue('set-cookie')) ?? '';
	failed += check(
		/(^|\n)bunting_id=[^\n]*Max-Age=34560000/.test(setCookie) &&
			!!id &&
			id.httpOnly &&
			id.sameSite === 'Lax' &&
			/^[0-9A-F-]{36}$/.test(id.value) &&
			days >= 365 &&
			days <= 400,
		`the server set bunting_id for 400 days (stored: HttpOnly, SameSite ${id?.sameSite}, ${days} days)`,
	);
	failed += check(
		r.initial.tagline === site.hostileTagline &&
			(await page.evaluate(() => window.__xss)) === undefined,
		'a value that tries to end the script element arrives intact and does not run',
	);
	const csp = await page.evaluate(() => window.__cspViolations);
	failed += check(
		csp.length === 0,
		`no CSP violations under script-src 'self' (the handoff is data, not script)`,
	);
	const before = r.initial;

	// 2. Sign in, then refresh through the route handler
	await page.evaluate(() => fetch('/login', { method: 'POST' }));
	const refreshed = await page.evaluate(() => window.__bunting.refresh());
	const now = await page.evaluate(() => window.__read());
	failed += check(
		refreshed === 'updated' && now.beta === true,
		`after sign-in, refresh() is ${refreshed} and beta_editor is on (the server decided from its session)`,
	);
	failed += check(
		now.paywall === before.paywall,
		'signing in leaves the test group alone',
	);
	const again = await page.evaluate(() => window.__bunting.refresh());
	failed += check(
		again === 'unchanged',
		`a second refresh with nothing new is a 304 (${again})`,
	);

	// 3. Reload: same visitor, same group
	await page.reload();
	await page.evaluate(() => window.__ready);
	r = await page.evaluate(() => window.__results);
	failed += check(
		r.status.source === 'handoff' &&
			r.initial.paywall === before.paywall &&
			r.initial.beta === true,
		'after a reload the group is the same and the signed-in value is in the handoff',
	);

	// 4. A page from a shared cache: no handoff, so one refresh
	const cached = await open(context);
	await cached.goto(`${site.url}/static`);
	await cached.evaluate(() => window.__ready);
	r = await cached.evaluate(() => window.__results);
	failed += check(
		r.status.source === 'none' &&
			r.initial.banner === 'Free shipping' &&
			r.initial.paywall === false,
		'a cached page starts on the generated fallbacks',
	);
	failed += check(
		r.afterRefresh?.result === 'updated' &&
			r.afterRefresh.status.source === 'server' &&
			r.afterRefresh.values.paywall === before.paywall,
		'one refresh() fills it in, in the same group',
	);

	// 5. React: server render, hydration, and a re-render after sign-out
	const react = await open(context);
	await react.goto(`${site.url}/react`);
	await react.waitForFunction(() => window.__hydrated);
	const text = (sel) =>
		react.evaluate((s) => document.querySelector(s)?.textContent, sel);
	const reactErrors = await react.evaluate(() => window.__reactErrors);
	failed += check(
		reactErrors.length === 0 &&
			(await react.evaluate(
				() => document.getElementById('root').innerHTML,
			)) === (await react.evaluate(() => window.__ssrHtml)),
		`React hydrates the server's markup with no mismatch${reactErrors.length ? `: ${reactErrors.join('; ')}` : ''}`,
	);
	failed += check(
		(await text('#r-beta')) === 'beta editor on' &&
			(await text('#r-paywall')) ===
				(before.paywall ? 'new paywall' : 'old paywall') &&
			(await text('#r-accent')) === 'blue',
		'useFlag reads the handoff on the first render',
	);
	await react.evaluate(() => fetch('/logout', { method: 'POST' }));
	const afterLogout = await react.evaluate(() => window.__bunting.refresh());
	await react
		.waitForFunction(
			() =>
				document.getElementById('r-beta')?.textContent === 'beta editor off',
			null,
			{
				timeout: 5000,
			},
		)
		.catch(() => {});
	failed += check(
		afterLogout === 'updated' && (await text('#r-beta')) === 'beta editor off',
		'after sign-out, refresh() re-renders useFlag with the new value',
	);

	// 6. Another visitor gets their own ID
	const other = await newContext();
	await (await open(other)).goto(`${site.url}/`);
	const otherId = await idCookie(other);
	failed += check(
		!!otherId && otherId.value !== id?.value,
		'a second visitor gets a different ID',
	);
	await other.close();

	// 7. Consent
	const declined = await newContext();
	await declined.addCookies([{ name: 'consent', value: 'no', url: site.url }]);
	const declinedPage = await open(declined);
	await declinedPage.goto(`${site.url}/`);
	await declinedPage.evaluate(() => window.__ready);
	r = await declinedPage.evaluate(() => window.__results);
	failed += check(
		!(await idCookie(declined)) &&
			Object.keys(r.assignments).length === 0 &&
			r.initial.paywall === false &&
			r.initial.banner === 'Free shipping in the UK',
		'without consent there is no ID cookie and no test, but targeting still works',
	);
	await declined.close();
	const withdrawn = await newContext();
	const withdrawnPage = await open(withdrawn);
	await withdrawnPage.goto(`${site.url}/`);
	const hadId = !!(await idCookie(withdrawn));
	await withdrawn.addCookies([{ name: 'consent', value: 'no', url: site.url }]);
	await withdrawnPage.reload();
	failed += check(
		hadId && !(await idCookie(withdrawn)),
		'withdrawing consent clears the ID cookie on the next request',
	);
	await withdrawn.close();

	// 8. What the browser asked for
	failed += check(
		!requests.some((q) => q.url.startsWith(site.cdnOrigin)),
		'the browser never requested config.json or its signature',
	);
	failed += check(
		requests.every((q) => q.method !== 'OPTIONS'),
		'no CORS preflight requests',
	);
	failed += check(
		pageErrors.length === 0,
		`no page errors${pageErrors.length ? `: ${pageErrors.join('; ')}` : ''}`,
	);
	const paths = [
		...new Set(requests.map((q) => `${q.method} ${new URL(q.url).pathname}`)),
	].sort();
	console.log(`  info  browser requests: ${paths.join(', ')}`);
	await context.close();
	return failed;
}
