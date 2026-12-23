export interface CatalogIdentity {
    name: string;
    externalModelName?: string;
    displayName?: string;
}
export declare const THINKING_LEVEL_ORDER: readonly ["low", "medium", "high", "xhigh", "max"];
export type ThinkingLevelSuffix = (typeof THINKING_LEVEL_ORDER)[number];
export interface ParsedThinkingVariantName {
    baseName: string;
    level: ThinkingLevelSuffix;
}
export declare function parseThinkingVariantName(name: string): ParsedThinkingVariantName | undefined;
export declare function legacyModelSlug(model: CatalogIdentity): string;
export declare function legacyLocalModelSlug(model: CatalogIdentity): string;
/** An always-available routing alias tied to the saved model; thinking variants share `<groupKey>-<level>`. */
export declare function localModelSlug(model: CatalogIdentity): string;
export declare function catalogModelSlug(model: CatalogIdentity, models: CatalogIdentity[]): string;
export declare function matchesModelSlug(model: CatalogIdentity, value: string, models: CatalogIdentity[]): boolean;
/** The native IDE resolves sorted options by label, so display labels must also be unique. */
export declare function catalogDisplayNames(models: CatalogIdentity[], upstream?: unknown): Map<string, string>;
export interface CatalogEntry {
    slug: string;
    mapEntry: Record<string, unknown>;
    listEntry: Record<string, unknown>;
}
export type NativeModelRole = 'orchestrator' | 'executor';
export interface OrchestratorRoleIds {
    orchestrators: string[];
    executors: string[];
}
/**
 * Built-in native Orchestrator/Executor role defaults embedded in Antigravity 2.40.0–2.41.1
 * (`language_server` default Mendel table). Used as the base when upstream
 * `/v1internal:listExperiments` omits an explicit `orchestrator-model-roles` override.
 */
export declare const DEFAULT_NATIVE_ORCHESTRATOR_ROLES: OrchestratorRoleIds;
/**
 * Additional built-in Antigravity models not included in upstream's default
 * `orchestrator-model-roles` table for each role, appended without reordering
 * existing upstream entries or changing default first choices (`gemini-4-neon` /
 * `gemini-4-hydrogen`).
 */
export declare const EXTRA_NATIVE_ORCHESTRATOR_ROLES: OrchestratorRoleIds;
/** Combine extra built-in native role IDs with opted-in custom role IDs (deduplicated). */
export declare function withBuiltInOrchestratorRoles(customRoles: OrchestratorRoleIds): OrchestratorRoleIds;
export interface OptedInRoleModelLike {
    name: string;
    enabled?: boolean;
    nativeRoles?: NativeModelRole[];
}
export interface RoleIdentityLike {
    placeholderId?: string;
    catalogId?: string;
}
/**
 * Collect unique base catalog IDs for enabled custom models that opted into native
 * Orchestrator/Executor pickers. Thinking-level variants collapse to their shared base ID
 * because the Hub strips `-(low|medium|high|xhigh|max)` before matching this flag.
 */
export declare function collectOptedInOrchestratorRoleIds(models: OptedInRoleModelLike[], identities: Map<string, RoleIdentityLike>): OrchestratorRoleIds;
/**
 * Append opted-in custom catalog IDs to the `orchestrator-model-roles` flag in a
 * Cloud Code `ListExperimentsResponse` without touching unrelated flags or order.
 * If upstream omits `orchestrator-model-roles` (falling back to the binary's built-in
 * defaults), synthesize the override flag from `DEFAULT_NATIVE_ORCHESTRATOR_ROLES` plus
 * the opted-in custom IDs so native models remain intact and custom models appear.
 * Also pins any `use-aicode-mendel: true` flag to `false` while custom roles are active
 * so `language_server` stays on the proxied `/v1internal:listExperiments` path instead of
 * switching to direct AICode Mendel fetches that would overwrite the injected role list.
 */
export declare function mergeOrchestratorModelRoles(upstream: unknown, roles: OrchestratorRoleIds): {
    changed: boolean;
    payload: unknown;
};
/**
 * Ensure `enable-orchestrator-model-selection` is enabled in a Cloud Code
 * `ListExperimentsResponse` so non-Pro (`Starter Quota` / free) accounts also
 * expose the native Orchestrator/Executor role pickers and Settings UI.
 */
export declare function ensureOrchestratorSelectionFlag(upstream: unknown): {
    changed: boolean;
    payload: unknown;
};
/**
 * Ensure `enable-i18n` is enabled in a Cloud Code `ListExperimentsResponse` so
 * Antigravity unlocks its built-in native `/i18n/zh-CN.json` catalog and language selector.
 */
export declare function ensureNativeI18nFlag(upstream: unknown): {
    changed: boolean;
    payload: unknown;
};
export declare const DEFAULT_GROUPED_THINKING_SUFFIX: ThinkingLevelSuffix;
export interface SupportedThinkingLevelEntry {
    thinkingSuffix: ThinkingLevelSuffix;
    thinkingDisplayName: string;
}
export interface GroupedModelEntry {
    displayName: string;
    supportedThinkingLevels: SupportedThinkingLevelEntry[];
    defaultThinkingSuffix?: ThinkingLevelSuffix;
}
/**
 * Populate `defaultThinkingSuffix` (or `default_thinking_suffix`) on grouped model entries
 * that support the preferred effort level, leaving families without that level untouched.
 */
export declare function applyDefaultThinkingSuffix(groupedModels: Record<string, unknown>, preferred?: ThinkingLevelSuffix): Record<string, unknown>;
export interface GroupedModelSourceItem {
    name: string;
    slug: string;
    displayName: string;
}
/** Group multi-level `@effort` custom models into Antigravity 2.34.0+ `groupedModels` families. */
export declare function buildCustomGroupedModels(items: GroupedModelSourceItem[]): Record<string, GroupedModelEntry>;
export interface MergeCloudCodeCatalogOptions {
    /**
     * When true and upstream returns a real native catalog without an enabled
     * `gemini-pro-coordinator` / `gemini-pro-orchestrator*` row (e.g. non-Pro accounts),
     * inject a lightweight `gemini-pro-orchestrator` UI container into `models` + `agentModelSorts`.
     */
    ensureOrchestratorContainer?: boolean;
}
export declare function isOrchestratorContainerId(id: string): boolean;
export interface CatalogEnabledRoleCandidates {
    nativeIds: string[];
    customIds: string[];
}
/**
 * Extract enabled, non-container base model IDs listed in a merged catalog's
 * `agentModelSorts` (or `models` map) for role-intersection fallback on limited tiers.
 */
export declare function extractEnabledCatalogRoleCandidates(catalog: unknown): CatalogEnabledRoleCandidates;
/**
 * Ensure `orchestrators` and `executors` each have at least one enabled candidate
 * in `candidates` so restricted free accounts never collapse the entire UI.
 */
export declare function ensureNonEmptyCatalogRoleIntersection(roles: OrchestratorRoleIds, candidates?: CatalogEnabledRoleCandidates): OrchestratorRoleIds;
/** Preserve native metadata while advertising only configured custom models in every response shape. */
export declare function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[], groupedModels?: Record<string, GroupedModelEntry>, options?: MergeCloudCodeCatalogOptions): Record<string, unknown>;
//# sourceMappingURL=modelCatalog.d.ts.map