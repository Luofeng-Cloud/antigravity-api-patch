/**
 * Unified 5-level reasoning effort routing policy (Hermes clamp_effort parity)
 * plus runtime HTTP 400/422 downgrade cache for unknown / relay endpoints.
 */
import { type ApiFormat, type ThinkingLevelKey } from './providerRegistry';
export type ReasoningEffortLevel = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export declare const EFFORT_LADDER: readonly ReasoningEffortLevel[];
export declare const UI_THINKING_LEVELS: readonly ThinkingLevelKey[];
export declare const EFFORT_DISPLAY_LABEL: Record<ReasoningEffortLevel, string>;
export type OpenAIWireMode = 'reasoning_effort' | 'openrouter_reasoning' | 'deepseek_v4' | 'minimax_adaptive';
export interface RuntimeEffortCap {
    allowedLevels?: ReasoningEffortLevel[];
    unsupported?: boolean;
    reason?: string;
    updatedAt: number;
}
export interface EffectiveEffortResolution {
    requested: ReasoningEffortLevel;
    effective?: ReasoningEffortLevel;
    stripped: boolean;
    adaptiveOnly?: boolean;
    redirected: boolean;
    source: 'passthrough' | 'static' | 'discovered' | 'runtime';
    wireMode: OpenAIWireMode;
    reason?: string;
    supportedLevels?: readonly ReasoningEffortLevel[];
}
export interface EffortRoutePreview {
    requested: ThinkingLevelKey;
    effective?: ReasoningEffortLevel;
    redirected: boolean;
    stripped: boolean;
    adaptiveOnly?: boolean;
    source: 'passthrough' | 'static' | 'discovered' | 'runtime';
    badgeText?: string;
    reason?: string;
}
export declare function normalizeEffortToken(raw?: string): ReasoningEffortLevel | undefined;
/** Clamp a requested effort onto the target model's supported ladder. */
export declare function clampEffort(requested: ReasoningEffortLevel, supported: readonly ReasoningEffortLevel[], overrides?: Partial<Record<ReasoningEffortLevel, ReasoningEffortLevel>>): ReasoningEffortLevel;
export declare function configureReasoningPolicyStorage(dataDirectory?: string): void;
export declare function setDiscoveredModelEfforts(apiUrl: string, modelName: string, levels: readonly ReasoningEffortLevel[]): void;
export declare function syncDiscoveredModelEfforts(apiUrl: string, models: ReadonlyArray<{
    id: string;
    supportedEfforts?: readonly ReasoningEffortLevel[];
}>): void;
export declare function getDiscoveredModelEfforts(apiUrl: string, modelName: string): readonly ReasoningEffortLevel[] | undefined;
export declare function getRuntimeEffortCap(apiUrl: string, modelName: string): RuntimeEffortCap | undefined;
export declare function recordRuntimeEffortCap(apiUrl: string, modelName: string, cap: Omit<RuntimeEffortCap, 'updatedAt'>): void;
export declare function clearRuntimeEffortCapsForUrl(apiUrl: string): number;
export declare function clearRuntimeEffortCaps(): void;
export declare function levelsUpTo(maxEffort: ReasoningEffortLevel): ReasoningEffortLevel[];
export declare function resolveEffectiveEffort(provider: string, modelName: string, apiUrl: string, requestedEffort: ReasoningEffortLevel, apiFormat?: ApiFormat, bypassStaticClamp?: boolean, discoveredSupportedEfforts?: readonly ReasoningEffortLevel[]): EffectiveEffortResolution;
export declare function getProviderEffortRouteMap(provider: string, modelName: string, apiUrl: string, apiFormat?: ApiFormat, discoveredSupportedEfforts?: readonly ReasoningEffortLevel[]): Record<ThinkingLevelKey, EffortRoutePreview>;
export declare function isReasoningRejectionError(status: number, errorBody: string): boolean;
export declare function parseAllowedEffortsFromError(errorBody: string): ReasoningEffortLevel[];
export declare function computeNextDowngradeAttempt(current: ReasoningEffortLevel, errorBody: string): {
    nextEffort?: ReasoningEffortLevel;
    strip: boolean;
    learnedAllowed?: ReasoningEffortLevel[];
};
/**
 * Extract status code and JSON body from an in-stream SSE error chunk or HTTP 200 JSON error envelope
 * (e.g. NVIDIA NIM returning HTTP 200 SSE with `{"error":{"code":400,"type":"invalid_request_error","message":"Invalid request"}}`).
 */
export declare function extractStreamErrorInfo(chunk: Record<string, unknown> | undefined): {
    status: number;
    body: string;
} | undefined;
/**
 * Returns true when an upstream returns a scrubbed/generic HTTP 400/422 (such as NVIDIA NIM's
 * `code=400 type=invalid_request_error Invalid request`) without naming any specific field or
 * indicating an unrelated error (auth, quota, context length, tool schema, images, etc.).
 * Callers may perform a bounded conservative downgrade probe and ONLY commit to cache on success.
 */
export declare function isAmbiguousGenericBadRequest(status: number, errorBody: string): boolean;
/**
 * Conservative probe step for scrubbed generic 400s:
 * - Non-standard extended efforts (`max`/`xhigh`) jump straight to classic `high` (1-hop recovery).
 * - Classic efforts (`high`/`medium`/`low`/`minimal`) probe once with reasoning parameters stripped.
 */
export declare function computeGenericBadRequestDowngrade(current: ReasoningEffortLevel): {
    nextEffort?: ReasoningEffortLevel;
    strip: boolean;
};
export declare function formatEffortRouteNotice(resolution?: EffectiveEffortResolution): string | undefined;
//# sourceMappingURL=reasoningPolicy.d.ts.map