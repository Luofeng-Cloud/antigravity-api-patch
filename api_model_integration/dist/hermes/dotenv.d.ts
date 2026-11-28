/** Matches Hermes `hermes_cli.auth.has_usable_secret` validation. */
export declare function hasUsableSecret(value: unknown, minLength?: number): boolean;
export declare function parseDotEnv(content: string): Record<string, string>;
export declare function loadHermesDotEnv(dataDirectory: string): Record<string, string>;
/** Prefer `.env` over `process.env` so key updates are not shadowed by stale shell exports. */
export declare function getEnvPreferDotEnv(key: string, dotEnv: Record<string, string>, processEnv?: NodeJS.ProcessEnv): string;
//# sourceMappingURL=dotenv.d.ts.map