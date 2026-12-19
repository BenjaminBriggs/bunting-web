// Measure what each package costs the code that imports it, and fail when a
// bundle passes its budget or when tree-shaking stops working.
//
//   pnpm run build && node scripts/size.mjs
//
// Each bundle is the built ESM (packages/*/dist) with its dependencies,
// minified by esbuild. React stays external: the page already has it.
// Budgets are brotli bytes, the way most sites serve scripts.

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { brotliCompressSync, constants, gzipSync } from 'node:zlib';
import { build } from 'esbuild';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = resolve(ROOT, 'dist/size');
const dist = (pkg) => resolve(ROOT, `packages/${pkg}/dist/index.js`);

mkdirSync(OUT, { recursive: true });

// A page that reads one generated flag should carry only that flag's key.
const { generate, identifierFor } = await import(dist('cli'));
const { decodeArtifact } = await import(dist('core'));
const bundle = JSON.parse(
	readFileSync(resolve(ROOT, 'conformance/browser_document.json'), 'utf8'),
);
const artifact = decodeArtifact(JSON.stringify(bundle.artifact)).artifact;
const generated = generate(artifact, { environment: 'production' });
writeFileSync(resolve(OUT, 'flags.web.ts'), generated.web);
const webKeys = Object.keys(artifact.flags).filter(
	(k) => artifact.flags[k].browser,
);
const imported = webKeys[0];

const bundles = [
	{
		name: '@sidetable/bunting-web (whole API)',
		entry: `export * from ${JSON.stringify(dist('web'))};`,
		budget: 2560,
	},
	{
		name: '@sidetable/bunting-web + @sidetable/bunting-react (react external)',
		entry: `export * from ${JSON.stringify(dist('web'))};\nexport * from ${JSON.stringify(dist('react'))};`,
		budget: 3072,
	},
	{
		name: `page reading 1 of ${webKeys.length} generated web flags`,
		entry: [
			`import { Bunting } from ${JSON.stringify(dist('web'))};`,
			`import { ${identifierFor(imported)} } from './flags.web.ts';`,
			`console.log(new Bunting().get(${identifierFor(imported)}));`,
		].join('\n'),
		budget: 2560,
		onlyKey: imported,
	},
	{
		name: '@sidetable/bunting-server with @sidetable/bunting-core',
		entry: `export * from ${JSON.stringify(resolve(ROOT, 'packages/server/dist/index.js'))};`,
		budget: 12288,
	},
];

const rows = [];
let failed = false;
for (const b of bundles) {
	const result = await build({
		stdin: { contents: b.entry, resolveDir: OUT, loader: 'ts' },
		bundle: true,
		minify: true,
		format: 'esm',
		platform: 'neutral',
		mainFields: ['module', 'main'],
		target: 'es2022',
		external: ['react', 'react/*'],
		write: false,
		logLevel: 'warning',
	});
	const code = result.outputFiles[0].contents;
	const row = {
		name: b.name,
		min: code.length,
		gzip: gzipSync(code, { level: 9 }).length,
		brotli: brotliCompressSync(code, {
			params: { [constants.BROTLI_PARAM_QUALITY]: 11 },
		}).length,
		budget: b.budget,
	};
	const problems = [];
	if (row.brotli > b.budget) {
		problems.push(`over budget by ${row.brotli - b.budget} B`);
	}
	if (b.onlyKey) {
		const text = new TextDecoder().decode(code);
		const extra = webKeys.filter(
			(k) => k !== b.onlyKey && text.includes(JSON.stringify(k)),
		);
		if (!text.includes(JSON.stringify(b.onlyKey))) {
			problems.push(`the imported key ${b.onlyKey} is missing`);
		}
		if (extra.length) {
			problems.push(`carries keys it never imports: ${extra.join(', ')}`);
		}
	}
	row.problems = problems;
	failed ||= problems.length > 0;
	rows.push(row);
}

const kb = (n) => `${(n / 1024).toFixed(1)} KB`.padStart(8);
const width = Math.max(...rows.map((r) => r.name.length));
for (const r of rows) {
	console.log(
		`${r.problems.length ? 'FAIL' : 'pass'}  ${r.name.padEnd(width)} min ${kb(r.min)}  gzip ${kb(r.gzip)}  brotli ${kb(r.brotli)} / ${kb(r.budget)}` +
			(r.problems.length ? `\n      ${r.problems.join('; ')}` : ''),
	);
}
writeFileSync(
	resolve(OUT, 'sizes.json'),
	`${JSON.stringify(rows, null, '\t')}\n`,
);
process.exitCode = failed ? 1 : 0;
