import * as http from 'http';
import type { CustomModel } from '../proxy';
import { GeminiBody } from './requestOptions';
import { subagentRouting } from './subagentRouting';
export declare const DEFAULT_CUSTOM_REQUEST_TIMEOUT_MS = 300000;
export declare function clearCompatibilityCache(): void;
export declare function getProxyMetrics(): {
    circuits: {
        tracked: number;
        open: number;
        probing: number;
    };
    requests: number;
    active: number;
    succeeded: number;
    failed: number;
    cancelled: number;
    upstreamAttempts: number;
    retries: number;
    signatureSentinelRetries: number;
    fallbacks: number;
    circuitSkips: number;
};
export declare function stopCustomRequests(): void;
export interface UsageMetadata {
    promptTokenCount?: number;
    candidatesTokenCount?: number;
    totalTokenCount?: number;
    cachedContentTokenCount?: number;
    [key: string]: unknown;
}
/** Parse structured provider error metadata or truncate plain text while redacting secrets. */
export declare function summarizeUpstreamErrorForLog(errorBody: string): string;
/** Return a copy of an outgoing request payload with inlineData base64 blobs stripped. */
export declare function sanitizePayloadForDump(value: unknown): unknown;
/** Accumulates provider usage across streaming SSE events (including null-mapped usage chunks). */
export declare class StreamUsageTracker {
    private hasData;
    private format;
    private prompt;
    private candidates;
    private total;
    private cached;
    private googleMeta;
    private anthInput;
    private anthCacheRead;
    private anthCacheCreate;
    observe(chunk: Record<string, unknown>, format: 'openai' | 'anthropic' | 'google' | 'responses'): boolean;
    snapshot(): UsageMetadata | undefined;
    hasCompletionUsage(): boolean;
}
export declare function buildFallbackChain(primary: CustomModel, allModels: CustomModel[]): CustomModel[];
/** The sole retry/fallback owner; nothing is retried after any model output was received. */
export declare function runCustomModelRequest(res: http.ServerResponse, primary: CustomModel, originalBody: GeminiBody, isStream: boolean, allModels: CustomModel[], cloudEnvelope?: boolean, kind?: 'request' | 'generation-test', preparedRequest?: ReturnType<typeof subagentRouting.prepareRequest>): Promise<void>;
//# sourceMappingURL=customRequest.d.ts.map