// Runs conformance and exits non-zero on any failure (Node, Bun, Deno).
import { report, run } from './conformance-main.js';

declare const Deno:
	{ exit(code: number): never; version: { deno: string } } | undefined;
declare const Bun: { version: string } | undefined;

const runtime =
	typeof Deno !== 'undefined'
		? `Deno ${Deno.version.deno}`
		: typeof Bun !== 'undefined'
			? `Bun ${Bun.version}`
			: `Node ${(globalThis as { process?: { version: string } }).process?.version}`;

const { text, ok } = report(await run(), runtime);
console.log(text);
if (!ok) {
	if (typeof Deno !== 'undefined') {
		Deno.exit(1);
	}
	(globalThis as { process?: { exitCode?: number } }).process!.exitCode = 1;
}
