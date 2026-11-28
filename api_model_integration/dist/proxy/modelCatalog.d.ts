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
export interface SupportedThinkingLevelEntry {
    thinkingSuffix: ThinkingLevelSuffix;
    thinkingDisplayName: string;
}
export interface GroupedModelEntry {
    displayName: string;
    supportedThinkingLevels: SupportedThinkingLevelEntry[];
}
export interface GroupedModelSourceItem {
    name: string;
    slug: string;
    displayName: string;
}
/** Group multi-level `@effort` custom models into Antigravity 2.34.0+ `groupedModels` families. */
export declare function buildCustomGroupedModels(items: GroupedModelSourceItem[]): Record<string, GroupedModelEntry>;
/** Preserve native metadata while advertising only configured custom models in every response shape. */
export declare function mergeCloudCodeCatalog(upstream: unknown, entries: CatalogEntry[], groupedModels?: Record<string, GroupedModelEntry>): Record<string, unknown>;
//# sourceMappingURL=modelCatalog.d.ts.map