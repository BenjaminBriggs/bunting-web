// The decoded v1 config artifact. Names and shapes follow the admin's types,
// which define the wire contract:
// https://benjaminbriggs.github.io/Bunting-Documentation/latest/reference/config-artifact/

export type FlagType = 'bool' | 'string' | 'int' | 'double' | 'date' | 'json';
export type Environment = 'development' | 'beta' | 'production';

/** A value in the artifact's wire encoding: dates and json are strings. */
export type WireValue = boolean | number | string;

export type ConditionType =
	| 'app_version'
	| 'os_version'
	| 'build_number'
	| 'platform'
	| 'device_class'
	| 'device_model'
	| 'region'
	| 'language'
	| 'custom_attribute';

export type ConditionOperator =
	| 'equals'
	| 'does_not_equals'
	| 'in'
	| 'not_in'
	| 'greater_than'
	| 'less_than'
	| 'greater_than_or_equal'
	| 'less_than_or_equal'
	| 'between'
	| 'custom';

export interface Condition {
	/** `unrecognized` when the decoder couldn't read it; it never matches. */
	type: ConditionType;
	operator: ConditionOperator;
	values: string[];
}

export interface FlagVariant {
	/** `unrecognized` when the decoder couldn't read it; it never matches. */
	type: 'conditional' | 'test' | 'rollout';
	order: number;
	value?: WireValue;
	conditions?: Condition[];
	test?: string;
	values?: Record<string, WireValue>;
	rollout?: string;
}

export interface EnvironmentFlagConfig {
	default: WireValue;
	variants?: FlagVariant[];
}

export interface EnvironmentFlag {
	type: FlagType;
	description?: string;
	deprecated?: boolean;
	/** True when the flag is available to web: its value may go to browsers. */
	browser?: boolean;
	development: EnvironmentFlagConfig;
	beta: EnvironmentFlagConfig;
	production: EnvironmentFlagConfig;
}

export interface TestGroup {
	name: string;
	percentage: number;
}

export interface Test {
	name: string;
	type: 'test';
	salt: string;
	conditions: Condition[];
	groups?: TestGroup[];
}

export interface Rollout {
	name: string;
	type: 'rollout';
	salt: string;
	conditions: Condition[];
	percentage: number;
}

export interface ConfigArtifact {
	schema_version: 1;
	config_version: string;
	published_at: string;
	app_identifier: string;
	flags: Record<string, EnvironmentFlag>;
	tests: Record<string, Test>;
	rollouts: Record<string, Rollout>;
}
