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
    source: 'passthrough' | 'static' | 'runtime';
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
    source: 'passthrough' | 'static' | 'runtime';
    badgeText?: string;
    reason?: string;
}
export declare function normalizeEffortToken(raw?: string): ReasoningEffortLevel | undefined;
/** Clamp a requested effort onto the target model's supported ladder. */
export declare function clampEffort(requested: ReasoningEffortLevel, supported: readonly ReasoningEffortLevel[], overrides?: Partial<Record<ReasoningEffortLevel, ReasoningEffortLevel>>): ReasoningEffortLevel;
export declare function getRuntimeEffortCap(apiUrl: string, modelName: string): RuntimeEffortCap | undefined;
export declare function recordRuntimeEffortCap(apiUrl: string, modelName: string, cap: Omit<RuntimeEffortCap, 'updatedAt'>): void;
export declare function clearRuntimeEffortCaps(): void;
export declare function levelsUpTo(maxEffort: ReasoningEffortLevel): ReasoningEffortLevel[];
export declare function resolveEffectiveEffort(provider: string, modelName: string, apiUrl: string, requestedEffort: ReasoningEffortLevel, apiFormat?: ApiFormat, bypassStaticClamp?: boolean): EffectiveEffortResolution;
export declare function getProviderEffortRouteMap(provider: string, modelName: string, apiUrl: string, apiFormat?: ApiFormat): Record<ThinkingLevelKey, EffortRoutePreview>;
export declare function isReasoningRejectionError(status: number, errorBody: string): boolean;
export declare function parseAllowedEffortsFromError(errorBody: string): ReasoningEffortLevel[];
export declare function computeNextDowngradeAttempt(current: ReasoningEffortLevel, errorBody: string): {
    nextEffort?: ReasoningEffortLevel;
    strip: boolean;
    learnedAllowed?: ReasoningEffortLevel[];
};
export declare function formatEffortRouteNotice(resolution?: EffectiveEffortResolution): string | undefined;
//# sourceMappingURL=reasoningPolicy.d.ts.map