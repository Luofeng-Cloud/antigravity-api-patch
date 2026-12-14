/**
 * Atomic, secret-safe reader/writer for Hermes-style Antigravity configs
 * (`hermes_models.yaml` and `.env`). Never stores raw API keys in YAML or caches,
 * and never exposes raw API keys to the renderer process.
 */
import { type HermesApiMode, type ThinkingLevelKey } from './providerRegistry';
import type { NativeModelRole } from '../proxy/modelCatalog';
import { type DiscoveredModel } from './modelDiscovery';
import { type EffortRoutePreview } from './reasoningPolicy';
export type LogicalThinkingMode = 'multi' | 'fixed' | 'off';
export interface SelectedModelState {
    modelKey: string;
    externalModelName: string;
    displayName: string;
    defaultDisplayName?: string;
    hasCustomDisplayName?: boolean;
    contextWindow?: number;
    maxOutputTokens?: number;
    supportsThinking: boolean;
    supportsVision: boolean;
    thinkingMode: LogicalThinkingMode;
    thinkingLevels: ThinkingLevelKey[];
    fixedEffort?: ThinkingLevelKey;
    variantCount: number;
    nativeRoles?: NativeModelRole[];
    effortRoutes?: Record<ThinkingLevelKey, EffortRoutePreview>;
}
export interface ProviderUiState {
    scopeKey: string;
    providerId: string;
    name: string;
    description: string;
    apiMode: HermesApiMode;
    baseUrl: string;
    defaultBaseUrl: string;
    isBaseUrlOverridden: boolean;
    keyEnv: string;
    keyRequired: boolean;
    hasApiKey: boolean;
    maskedKey: string;
    configured: boolean;
    isCustom: boolean;
    enabled: boolean;
    selectedModels: SelectedModelState[];
    cachedModels?: DiscoveredModel[];
    cachedFetchedAt?: number;
    cachedUsedFallback?: boolean;
}
export declare function maskSecret(secret: string): string;
export declare function upsertDotEnvVars(dataDirectory: string, updates: Record<string, string | null>): void;
export declare function serializeYaml(doc: Record<string, unknown>): string;
export declare function listProviderStates(dataDirectory: string): ProviderUiState[];
export declare function resolveProviderSecretForDiscovery(dataDirectory: string, scopeKey: string, isCustom?: boolean): {
    providerId: string;
    apiKey: string;
    baseUrl: string;
    apiMode: HermesApiMode;
    headers?: Record<string, string>;
    allowUnauthorized?: boolean;
};
export interface SaveCredentialsInput {
    scopeKey: string;
    providerId?: string;
    isCustom?: boolean;
    apiKey?: string;
    clearApiKey?: boolean;
    baseUrl?: string;
    displayName?: string;
    apiMode?: HermesApiMode;
}
export declare function saveProviderCredentials(dataDirectory: string, input: SaveCredentialsInput): ProviderUiState | undefined;
export interface SaveCustomProviderInput {
    name: string;
    baseUrl: string;
    apiKey?: string;
    apiMode?: HermesApiMode;
    previousName?: string;
}
export declare function saveCustomProvider(dataDirectory: string, input: SaveCustomProviderInput): ProviderUiState;
export declare function deleteCustomProvider(dataDirectory: string, scopeKey: string): void;
export interface ToggleModelInput {
    scopeKey: string;
    modelId: string;
    enabled: boolean;
    isCustom?: boolean;
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    supportsThinking?: boolean;
    supportsVision?: boolean;
    thinkingLevels?: ThinkingLevelKey[];
}
export declare function toggleProviderModel(dataDirectory: string, input: ToggleModelInput): ProviderUiState | undefined;
export interface UpdateModelThinkingInput {
    scopeKey: string;
    modelKey: string;
    isCustom?: boolean;
    thinkingMode?: LogicalThinkingMode;
    thinkingLevels?: ThinkingLevelKey[];
    fixedEffort?: ThinkingLevelKey;
    displayName?: string;
    nativeRoles?: NativeModelRole[];
}
export declare function updateModelConfig(dataDirectory: string, input: UpdateModelThinkingInput): ProviderUiState | undefined;
export declare function getYamlAndEnvSummary(dataDirectory: string): {
    yamlPath: string;
    envPath: string;
    yamlExists: boolean;
    envExists: boolean;
    warnings: string[];
    models: import("./configLoader").RedactedHermesModel[];
};
//# sourceMappingURL=configWriter.d.ts.map