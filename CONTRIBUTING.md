# Contributing to the Bunting Web SDK

## Setup

You need Node 22 or later and pnpm (the version in `package.json`'s `packageManager`; `corepack enable` picks it up, or run `npx -y pnpm@<version>`).

```bash
pnpm install --frozen-lockfile
pnpm test
```

## Before you open a pull request

Every check below runs in CI. Run them locally first:

```bash
pnpm run typecheck
pnpm test
pnpm run lint
pnpm run format         # pnpm run format:write fixes it
pnpm run conformance    # Node, Bun, Deno and workerd
pnpm run size
pnpm run e2e
```

`pnpm run conformance` runs Bun and Deno through `npx` when they aren't installed, and workerd through Miniflare.

`pnpm run e2e` needs Playwright's browsers once:

```bash
pnpm exec playwright-core install chromium-headless-shell firefox webkit
```

Run one browser with `node e2e/run.mjs webkit`. `CHROMIUM_PATH` points Chromium at another build.

## Conformance bundle

`conformance/` is a copy of the bundle the admin generates. To update it:

```bash
scripts/vendor-conformance.sh <admin ref>   # defaults to ../bunting-admin at HEAD
```

Then set `CONFORMANCE_BUNDLE_VERSION` in `packages/core/src/version.ts` to the bundle's version and run the checks. Never edit a vector by hand. If one fails, fix the code, or change the admin's generator and re-vendor.

## Changelog and docs

Add user-facing changes to `CHANGELOG.md` under `[Unreleased]`. If someone using Bunting could notice the change, update the docs site in the same piece of work: see [Which page to update](https://benjaminbriggs.github.io/Bunting-Documentation/latest/contributing/writing-docs/#which-page-to-update).
