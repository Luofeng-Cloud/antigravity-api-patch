/**
 * Standalone Hermes-style model configuration loader.
 * Reads `~/.gemini/antigravity/hermes_models.yaml` (or `models.yaml`) and `.env`.
 * Zero runtime dependency on Hermes Agent installation or Python.
 */
import type { CustomModel } from '../proxy';
import type { NativeModelRole } from '../proxy/modelCatalog';
import { type ApiFormat, type HermesApiMode, type ThinkingLevelKey } from './providerRegistry';
export interface RedactedHermesModel {
    name: string;
    displayName: string;
    baseDisplayName: string;
    scopeKey: string;
    modelKey: string;
    provider: string;
    apiFormat: ApiFormat;
    apiMode: HermesApiMode;
    apiUrl: string;
    externalModelName: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    reasoningEffort?: string;
    thinkingBudget?: number;
    thinkingLevels?: ThinkingLevelKey[];
    thinkingLevelVariant?: ThinkingLevelKey;
    nativeThinkingLevel?: number;
    supportsThinking?: boolean;
    supportsVision?: boolean;
    hasApiKey: boolean;
    nativeRoles?: NativeModelRole[];
    source: 'model' | 'providers' | 'custom_providers';
}
export interface HermesConfigSnapshot {
    dataDirectory: string;
    yamlPath: string;
    envPath: string;
    yamlExists: boolean;
    envExists: boolean;
    models: CustomModel[];
    redactedModels: RedactedHermesModel[];
    warnings: string[];
}
/** Diagnostic counters for verifying `loadHermesModels` cache effectiveness. */
export declare function getHermesConfigCacheStats(): {
    entries: number;
    hits: number;
    misses: number;
};
/** Clear cached `loadHermesModels` snapshots (all directories when omitted, or one directory). */
export declare function invalidateHermesModelsCache(dataDirectory?: string): void;
type ParsedThinkingLevels = {
    mode: 'inherit';
} | {
    mode: 'off';
} | {
    mode: 'levels';
    levels: ThinkingLevelKey[];
};
export declare function stripTrailingThinkingSuffix(label: string): string;
export declare function parseThinkingLevels(raw: unknown): ParsedThinkingLevels;
export declare function loadHermesModels(dataDirectory: string): HermesConfigSnapshot;
export {};
//# sourceMappingURL=configLoader.d.ts.map