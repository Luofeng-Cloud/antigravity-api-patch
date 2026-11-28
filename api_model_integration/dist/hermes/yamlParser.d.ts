/**
 * Zero-dependency YAML parser covering the Hermes `config.yaml` / `hermes_models.yaml` subset:
 * nested maps, sequences (including map items), flow `{}` / `[]`, quoted/unquoted scalars, booleans,
 * numbers, null, and comments.
 */
export declare function parseYaml(input: string): Record<string, unknown>;
//# sourceMappingURL=yamlParser.d.ts.map