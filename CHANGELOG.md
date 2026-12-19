# Changelog

All notable changes to the Bunting Web SDK are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

The first release. It implements the v1 config wire contract and the browser document (format 1), and is certified against conformance bundle `2026-12-19.1` on Node, Bun, Deno and workerd.

### Added

- `@sidetable/bunting-server`: fetches and verifies the signed config and keeps it fresh, evaluates flags per request, sets an HttpOnly visitor ID cookie (with a consent hook), and sends browsers their values in a handoff tag or from a route handler with ETags. Includes adapters for Node's `http` and Express.
- `@sidetable/bunting-web`: a browser client that reads the server's values synchronously and refreshes from the route handler. It holds no rules and does no crypto.
- `@sidetable/bunting-react`: `BuntingProvider`, `useBunting` and `useFlag`.
- `@sidetable/bunting-cli`: `bunting codegen` writes typed accessors, every flag for the server and only flags available to web for the browser; `bunting fetch-config` downloads and verifies a config.
- `@sidetable/bunting-core`: decoding, signature checks, bucketing, evaluation, the config fingerprint and the browser document.
