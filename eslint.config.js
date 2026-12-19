import js from '@eslint/js';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default defineConfig(
	globalIgnores([
		'**/dist/',
		'node_modules/',
		'conformance/',
		'coverage/',
		'e2e/flags.*.ts',
	]),
	js.configs.recommended,
	tseslint.configs.recommended,
	{
		languageOptions: { globals: { ...globals.node } },
		rules: {
			'@typescript-eslint/no-unused-vars': [
				'error',
				{ argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
			],
		},
	},
	{
		files: ['packages/web/**', 'packages/react/**', 'e2e/**'],
		languageOptions: { globals: { ...globals.browser } },
	},
	{
		// Libraries report through return values and onEvent, never the console.
		files: ['packages/{core,server,web,react}/src/**'],
		rules: { 'no-console': 'error' },
	},
	{
		files: ['packages/*/test/**'],
		rules: { '@typescript-eslint/no-explicit-any': 'off' },
	},
);
