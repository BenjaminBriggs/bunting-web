#!/usr/bin/env node
// The bunting command.
//
//   bunting fetch-config --bootstrap bunting_config.json --out config.json
//   bunting codegen --config config.json --out-dir src/flags

import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { parseArgs } from 'node:util';
import { decodeArtifact, type Environment } from '@sidetable/bunting-core';
import { generate } from './codegen.js';
import { fetchConfig } from './fetch-config.js';

const USAGE = `Usage:
  bunting fetch-config --bootstrap <bunting_config.json> --out <config.json>
      Download the config and its signature, check them against the
      bootstrap's keys, and write config.json and config.json.sig.

  bunting codegen --config <config.json> [--out-dir <dir>] [--environment <env>]
      Write flags.server.ts (every flag) and flags.web.ts (flags available
      to web) to --out-dir (default: src/bunting). Fallbacks are the
      environment's defaults (default: production).
`;

const ENVIRONMENTS = ['development', 'beta', 'production'];

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	const { values } = parseArgs({
		args: rest,
		options: {
			bootstrap: { type: 'string' },
			out: { type: 'string' },
			config: { type: 'string' },
			'out-dir': { type: 'string', default: 'src/bunting' },
			environment: { type: 'string', default: 'production' },
			help: { type: 'boolean', short: 'h' },
		},
	});
	if (values.help || !command) {
		process.stdout.write(USAGE);
		return command ? 0 : 1;
	}
	if (command === 'fetch-config') {
		if (!values.bootstrap || !values.out) {
			process.stderr.write(USAGE);
			return 1;
		}
		const bootstrap = JSON.parse(
			await readFile(values.bootstrap, 'utf8'),
		) as unknown;
		const fetched = await fetchConfig(bootstrap);
		await mkdir(dirname(values.out), { recursive: true });
		await writeFile(values.out, fetched.bytes);
		await writeFile(`${values.out}.sig`, `${fetched.signature}\n`);
		process.stdout.write(
			`Verified config ${fetched.artifact.config_version} and wrote ${values.out}\n`,
		);
		return 0;
	}
	if (command === 'codegen') {
		if (!values.config) {
			process.stderr.write(USAGE);
			return 1;
		}
		const environment = values.environment as Environment;
		if (!ENVIRONMENTS.includes(environment)) {
			process.stderr.write(`Unknown environment "${values.environment}"\n`);
			return 1;
		}
		const decoded = decodeArtifact(await readFile(values.config, 'utf8'));
		if (!decoded.artifact) {
			process.stderr.write(`The config was rejected: ${decoded.rejection}\n`);
			return 1;
		}
		for (const skipped of decoded.skippedFlags) {
			process.stderr.write(`Skipped ${skipped.path}: ${skipped.reason}\n`);
		}
		const files = generate(decoded.artifact, { environment });
		const dir = values['out-dir'];
		await mkdir(dir, { recursive: true });
		await writeFile(join(dir, 'flags.server.ts'), files.server);
		await writeFile(join(dir, 'flags.web.ts'), files.web);
		process.stdout.write(
			`Generated ${files.counts.server} server and ${files.counts.web} web accessors in ${dir}\n`,
		);
		return 0;
	}
	process.stderr.write(`Unknown command "${command}"\n\n${USAGE}`);
	return 1;
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(error: unknown) => {
		process.stderr.write(
			`bunting: ${error instanceof Error ? error.message : String(error)}\n`,
		);
		process.exitCode = 1;
	},
);
