/**
 * Multi-protocol automatic model discovery and disk cache (standalone pure TypeScript).
 * Ports Hermes `probe_api_models` + capability inference for OpenAI / Anthropic / Gemini / Ollama.
 * Zero runtime dependency on Hermes Agent or Python; never persists raw secrets in cache.
 */
import { type HermesApiMode } from './providerRegistry';
import { type ReasoningEffortLevel } from './reasoningPolicy';
export interface DiscoveredModel {
    id: string;
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    supportsThinking: boolean;
    supportsVision: boolean;
    isChatModel: boolean;
    supportedEfforts?: ReasoningEffortLevel[];
    source: 'live' | 'static-fallback';
}
export interface DiscoveryResult {
    success: boolean;
    scopeKey: string;
    providerId: string;
    models: DiscoveredModel[];
    resolvedBaseUrl: string;
    probedUrl?: string;
    usedFallback?: boolean;
    fromCache?: boolean;
    fetchedAt: number;
    error?: string;
}
export interface DiscoverModelsOptions {
    dataDirectory?: string;
    scopeKey: string;
    providerId: string;
    baseUrl: string;
    apiKey?: string;
    apiMode?: HermesApiMode;
    headers?: Record<string, string>;
    allowUnauthorized?: boolean;
    forceRefresh?: boolean;
    timeoutMs?: number;
    ttlMs?: number;
}
export declare function isNonChatModelId(modelId: string): boolean;
export declare function readDiscoveryCache(dataDirectory: string, scopeKey: string, baseUrl: string, apiKey?: string, ttlMs?: number): DiscoveryResult | undefined;
export declare function lookupCachedSupportedEfforts(dataDirectory: string, apiUrl: string, modelId: string): ReasoningEffortLevel[] | undefined;
export declare function discoverProviderModels(options: DiscoverModelsOptions): Promise<DiscoveryResult>;
//# sourceMappingURL=modelDiscovery.d.ts.map