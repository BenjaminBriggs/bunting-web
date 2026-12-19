# Bunting Web SDK — AI Assistant Guide

Bunting is a self-hosted feature flag system; this repository holds its web packages. A customer's server (or edge function) verifies the signed config and evaluates flags per request; browsers receive only the values the server chose for them.

**See [README.md](README.md) for the overview, and the docs site (below) for everything else.**

## Source tree

```
packages/
  core/      # @sidetable/bunting-core: decoder (a port of the admin's reference), JWS check, bucketing,
             # evaluator, fingerprint, browser document. CONFORMANCE_BUNDLE_VERSION in src/version.ts.
             # test/runner.ts runs the vendored bundle; conformance-{cli,worker}.ts run it outside Vitest.
  server/    # @sidetable/bunting-server: BuntingServer (config refresh, per-request evaluation, ID cookie,
             # consent hook, route handler, handoff tag) and ./node adapters for http and Express.
  web/       # @sidetable/bunting-web: the browser client. No rules, no crypto, no config.
  react/     # @sidetable/bunting-react: BuntingProvider, useBunting, useFlag.
  cli/       # @sidetable/bunting-cli: `bunting codegen` and `bunting fetch-config`.
conformance/ # Vendored from the admin. Never edit by hand.
e2e/         # A Node site plus Playwright checks in Chromium, Firefox and WebKit.
scripts/     # conformance.mjs (Node, Bun, Deno, workerd), size.mjs (budgets), vendor-conformance.sh.
```

## Dev commands

```bash
pnpm install --frozen-lockfile
pnpm run build          # tsc -b for every package
pnpm test               # build, then Vitest
pnpm run typecheck      # build, then tests and e2e against tsconfig.check.json
pnpm run lint           # eslint
pnpm run format         # prettier --check
pnpm run conformance    # the bundle on Node, Bun, Deno and workerd (needs a build)
pnpm run size           # bundle sizes against budgets, and tree-shaking (needs a build)
pnpm run e2e            # real browsers (needs a build and Playwright's browsers)
```

On a machine without pnpm, use `npx -y pnpm@11.7.0` (the version in `packageManager`).

## Documentation

Product documentation lives on the docs site, not in this repository: https://benjaminbriggs.github.io/Bunting-Documentation/latest/ (source: https://github.com/BenjaminBriggs/Bunting-Documentation, usually checked out at `../bunting-documentation`). It is the single source of truth for environments, flag types, the wire contract, the browser document, signing, the bootstrap file and every SDK guide. Don't restate those facts here, in READMEs or in code comments; link to the page with an absolute `/latest/` URL instead. Never link out of this repository with a relative path.

This repository keeps only this file, `README.md`, `CHANGELOG.md`, `CONTRIBUTING.md` and `SECURITY.md`.

When a change is user-facing (anything someone using or running Bunting could notice), update the docs in the same piece of work: find the page in https://benjaminbriggs.github.io/Bunting-Documentation/latest/contributing/writing-docs/#which-page-to-update, open a pull request in Bunting-Documentation, and link it in this pull request's **Docs** section.

## Key conventions

**Browsers are untrusted.** Nothing reaches a browser except a browser document built on the server from flags marked `browser: true`. Never add rules, test definitions, salts, the config, the signature or crypto to `@sidetable/bunting-web` or `@sidetable/bunting-react`, and never let a browser state a custom attribute or its own ID. The e2e run removes `crypto.subtle` from every page to hold this.

**The visitor ID cookie is HttpOnly and server-minted.** Without consent (`mayPersistId`) there is no cookie and no bucketing ID, so the visitor is in no test and only in 100% rollouts.

**Evaluation is the wire contract**, defined in [Config Artifact](https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/config-artifact/) and pinned by the conformance bundle. `packages/core/src/decoder.ts` is a port of the admin's `artifact-decoder.ts`; keep it in step. Change behavior only through [Changing the Wire Contract](https://benjaminbriggs.github.io/Bunting-Documentation/latest/contributing/changing-the-contract/).

**Conformance vectors come from the admin.** Re-vendor with `scripts/vendor-conformance.sh <ref>` and bump `CONFORMANCE_BUNDLE_VERSION`. Never edit a vector to make a test pass; fix the code or change the admin's generator.

**Synchronous reads.** Flag reads on `RequestFlags` and `Bunting` never return promises. Only `ready()`, `refresh()`, `for()` and `handle()` are async.

**Runtime-neutral server code.** `@sidetable/bunting-server`'s main entry uses only the Fetch API, Web Crypto and timers, so it runs on Node, Bun, Deno and Workers. Node-only code goes in `./node`.

**Libraries don't log.** `no-console` is an error in `packages/{core,server,web,react}/src`; report through return values and `onEvent`.

**Size is a gate.** `scripts/size.mjs` fails when a bundle passes its brotli budget or when a page importing one generated flag carries another flag's key. Raise a budget only with a reason in the pull request.
