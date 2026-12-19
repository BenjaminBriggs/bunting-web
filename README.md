# Bunting Web SDK

The web packages for [Bunting](https://benjaminbriggs.github.io/Bunting-Documentation/), a self-hosted, open-source feature flag and rollout system. Your server downloads the signed config, verifies it and evaluates flags for each request. Browsers get only the values your server chose for them, for the flags you made available to web, and never see rules, test definitions or other flags.

> [!NOTE]
> Pre-release. The packages aren't on npm yet.

## Packages

| Package                     | Runs on                        | Purpose                                                                                                                                                                      |
| --------------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@sidetable/bunting-server` | Node, Bun, Deno, edge runtimes | Fetches and verifies the config, evaluates per request, sets the visitor ID cookie, and sends browsers their values in the page (the handoff) or from a route handler        |
| `@sidetable/bunting-web`    | Browsers                       | Reads the values the server sent. Synchronous reads, no rules and no crypto                                                                                                  |
| `@sidetable/bunting-react`  | Browsers and server rendering  | `BuntingProvider` and `useFlag` for `@sidetable/bunting-web`                                                                                                                 |
| `@sidetable/bunting-cli`    | Node                           | `bunting codegen` writes typed accessors (every flag for the server, web flags for the browser); `bunting fetch-config` downloads and verifies a config for builds and tests |
| `@sidetable/bunting-core`   | Anywhere with `crypto.subtle`  | Decoding, signature checks, bucketing, evaluation and the browser document. `@sidetable/bunting-server` is built on it                                                       |

## Requirements

- Node 22 or later for `@sidetable/bunting-server` and `@sidetable/bunting-cli`; Bun, Deno and Cloudflare Workers also pass the conformance suite
- React 18 or later for `@sidetable/bunting-react`
- A deployed [Bunting admin](https://github.com/BenjaminBriggs/Bunting-Admin) with an app, and **Available to web** turned on for each flag browsers may read

## Quick start

1. **Install the packages.** The CLI is a development dependency:

   ```bash
   npm install @sidetable/bunting-server @sidetable/bunting-web
   npm install --save-dev @sidetable/bunting-cli
   ```

   Add `@sidetable/bunting-react` for React. Install the CLI before running `npx bunting`: without it, npx looks for an unrelated npm package called `bunting`.

2. **Get the bootstrap file.** In the dashboard, open your app's **Settings → SDK Integration** tab and download `bunting_config.json`. It holds your config URL and public signing keys.

3. **Generate typed accessors** from a verified config:

   ```bash
   npx bunting fetch-config --bootstrap bunting_config.json --out bunting/config.json
   npx bunting codegen --config bunting/config.json --out-dir src/bunting
   ```

4. **Evaluate on the server.** With Express or Node's `http`:

   ```ts
   import { createBuntingServer } from '@sidetable/bunting-server';
   import { middleware, nodeHandler } from '@sidetable/bunting-server/node';
   import bootstrap from './bunting_config.json' with { type: 'json' };
   import { checkoutBanner } from './bunting/flags.server.js';

   const bunting = createBuntingServer({
   	bootstrap,
   	environment: 'production',
   });
   await bunting.ready();

   app.get('/api/bunting', nodeHandler(bunting));
   app.use(middleware(bunting));
   app.get('/', (req, res) => {
   	const flags = res.locals.bunting;
   	res.send(
   		`<p>${escapeHtml(flags.get(checkoutBanner))}</p>${flags.handoffTag()}`,
   	);
   });
   ```

   Frameworks built on the Fetch API call `await bunting.for(request)` and add `flags.setCookie` to the response.

5. **Read in the browser.** Reads are synchronous; the first comes from the handoff in the page:

   ```ts
   import { Bunting } from '@sidetable/bunting-web';
   import { storeNewPaywall } from './bunting/flags.web.js';

   const bunting = new Bunting();
   if (bunting.get(storeNewPaywall)) showNewPaywall();

   // After sign-in or a settings change, ask the server again.
   await bunting.refresh();
   ```

   With React, wrap the app in `<BuntingProvider>` and call `useFlag(storeNewPaywall)`.

## Documentation

- [Browser Document](https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/browser-document/): what the server sends and how a reader treats it
- [Config Artifact](https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/config-artifact/): the signed config the server evaluates
- [Concepts](https://benjaminbriggs.github.io/Bunting-Documentation/latest/concepts/) and [Troubleshooting](https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/troubleshooting/)

In this repo: [`CHANGELOG.md`](CHANGELOG.md) and [`CONTRIBUTING.md`](CONTRIBUTING.md).

## License

MIT. See [LICENSE](LICENSE).
