/**
 * Hermes Native Gemini Adapter & Gemini 4 Long-Decode utilities.
 * Ported from Hermes Agent (`agent/gemini_native_adapter.py` & `agent/gemini_long_decode.py`).
 */
export declare const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
export declare const VERTEX_EXPRESS_BASE_URL = "https://aiplatform.googleapis.com/v1beta1/publishers/google";
export declare function bareGeminiModelId(model: string): string;
export declare function getGeminiVersion(model: string): [number, number];
export declare function geminiUsesThinkingLevel(model: string): boolean;
/** Gemini 3.6+ (including Gemini 4 Argon/Carbon/Hydrogen) deprecates temperature/topP/topK. */
export declare function geminiSamplingDeprecated(model: string): boolean;
export declare function geminiRequiresToolCallIds(model: string): boolean;
export declare function normalizeGeminiBaseUrl(baseUrl?: string): string;
export declare function buildGeminiEndpointUrl(baseUrl: string, modelName: string, isStream: boolean): string;
export declare function describeGeminiSurfaceError(status: number, errorBody: string, baseUrl: string, apiKey?: string): string | undefined;
/** Total output token budget for Gemini 4 Long Decode when effort is xhigh/max/ultra. */
export declare function longDecodeMaxOutputTokens(model: string, reasoningEffort?: string): number | undefined;
export declare function longDecodeHops(maxOutputTokens?: number): number;
export declare function extractContinuationToken(payload: Record<string, unknown>): string | undefined;
export declare function mergeHopUsage(hops: Record<string, unknown>[]): Record<string, unknown>;
export declare function splitStreamContinuation(event: Record<string, unknown>, hopUsage: Record<string, unknown>[]): {
    event: Record<string, unknown>;
    token?: string;
};
//# sourceMappingURL=geminiNativeAdapter.d.ts.map