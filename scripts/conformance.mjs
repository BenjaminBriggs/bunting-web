// Run the conformance bundle on other runtimes. Vitest already runs it on
// Node; this proves the same code passes on Bun, Deno and workerd.
//
//   node scripts/conformance.mjs                 # node, bun, deno and workerd
//   node scripts/conformance.mjs node deno       # just these
//
// Bun and Deno run through npx unless they're installed. workerd runs
// through Miniflare.

import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { build } from 'esbuild';

const OUT = 'dist/conformance';
const runtimes = process.argv.slice(2).length
	? process.argv.slice(2)
	: ['node', 'bun', 'deno', 'workerd'];

mkdirSync(OUT, { recursive: true });
const common = {
	bundle: true,
	format: 'esm',
	platform: 'neutral',
	mainFields: ['module', 'main'],
	target: 'es2022',
	logLevel: 'warning',
};
await build({
	...common,
	entryPoints: ['packages/core/test/conformance-cli.ts'],
	outfile: `${OUT}/cli.mjs`,
});
await build({
	...common,
	entryPoints: ['packages/core/test/conformance-worker.ts'],
	outfile: `${OUT}/worker.mjs`,
});

function has(command) {
	return spawnSync(command, ['--version'], { stdio: 'ignore' }).status === 0;
}

const commands = {
	node: ['node', [`${OUT}/cli.mjs`]],
	bun: has('bun')
		? ['bun', [`${OUT}/cli.mjs`]]
		: ['npx', ['-y', 'bun@1', `${OUT}/cli.mjs`]],
	deno: has('deno')
		? ['deno', ['run', `${OUT}/cli.mjs`]]
		: ['npx', ['-y', 'deno@2', 'run', `${OUT}/cli.mjs`]],
};

let failed = false;
for (const runtime of runtimes) {
	if (runtime === 'workerd') {
		const { Miniflare } = await import('miniflare');
		const mf = new Miniflare({
			workers: [
				{
					config: {
						name: 'conformance',
						compatibilityDate: '2026-12-01',
						manifest: {
							mainModule: 'worker.mjs',
							modules: {
								'worker.mjs': {
									type: 'esm',
									contents: readFileSync(`${OUT}/worker.mjs`, 'utf8'),
								},
							},
						},
					},
				},
			],
		});
		try {
			const res = await mf.dispatchFetch('http://conformance/');
			console.log(await res.text());
			failed ||= res.status !== 200;
		} finally {
			await mf.dispose();
		}
		continue;
	}
	const command = commands[runtime];
	if (!command) {
		console.error(`Unknown runtime ${runtime}`);
		failed = true;
		continue;
	}
	const result = spawnSync(command[0], command[1], { stdio: 'inherit' });
	failed ||= result.status !== 0;
}
process.exitCode = failed ? 1 : 0;
