/**
 * Antigravity Local Proxy Server.
 * Routes requests to Google, OpenAI, Anthropic, Ollama, and custom provider endpoints.
 * Intercepts model lists to inject user-defined custom models.
 */
import * as http from 'http';
export interface CustomModel {
    name: string;
    displayName: string;
    description: string;
    provider: string;
    apiKey: string;
    apiUrl: string;
    externalModelName: string;
    allowUnauthorized?: boolean;
    _slug?: string;
    timeout?: number;
    maxRetries?: number;
    enabled?: boolean;
    /** Opt this model into the native Orchestrator/Executor role pickers. */
    nativeRoles?: import('./proxy/modelCatalog').NativeModelRole[];
    apiFormat?: import('./hermes/providerRegistry').ApiFormat;
    fallbackModels?: string[];
    reasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    compactionReasoningEffort?: 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
    compactionThresholdPercent?: number;
    thinkingBudget?: number;
    maxOutputTokens?: number;
    contextWindow?: number;
    idleTimeout?: number;
    retryBudgetMs?: number;
    circuitBreaker?: import('./proxy/circuitBreaker').CircuitBreakerOptions;
    customHeaders?: Record<string, string>;
    extraBody?: Record<string, unknown>;
    /** Extra instructions appended after Antigravity's own system instruction for this model. */
    systemPrompt?: string;
    rawUrl?: boolean;
    gateway?: boolean;
    supportsVision?: boolean;
    supportsThinking?: boolean;
    nativeThinkingLevel?: number;
    supportedEfforts?: import('./hermes/reasoningPolicy').ReasoningEffortLevel[];
}
/**
 * Allow the next `/v1internal:fetchAvailableModels` request within `ttlMs` to merge
 * updated local Hermes models onto the already-cached native Cloud Code catalog without
 * waiting for an upstream round-trip. Falls back to normal upstream forwarding when no
 * cached native catalog exists yet.
 */
export declare function markLocalCatalogFastRefresh(ttlMs?: number): void;
export interface ProxyStartOptions {
    /** Fixed loopback port for the IDE service; no automatic port fallback. */
    port?: number;
    dataDirectory?: string;
    /** Addon-owned HTTP management routes. Return true when handled. */
    handleManagement?: (req: http.IncomingMessage, res: http.ServerResponse) => boolean;
    /** IDE service has no owned desktop LS; never reuse desktop routing/origin exceptions. */
    allowLanguageServerRouting?: boolean;
    /** Bound draining of unfinished requests on shutdown (default 1500 ms). */
    shutdownGraceMs?: number;
    /** IDE account bootstrap uses PROD, then the account's declared Cloud Code tier. */
    ideCloudCodeRouting?: boolean;
}
import { type HermesConfigSnapshot } from './hermes/configLoader';
/** Registered by the desktop with its own live language-server port getter. */
export declare function setLanguageServerPortResolver(resolve: () => number | undefined): void;
export declare function getDataDirectory(): string;
export declare function getHermesConfigSnapshot(dataDirectory?: string): HermesConfigSnapshot;
export declare function loadCustomModels(): CustomModel[];
export type CloudCodeSignatureErrorKind = 'gemini' | 'anthropic' | null;
export interface AnthropicThinkingRewriteOptions {
    scope?: 'completed_only' | 'all';
    disableThinkingIfTailMissing?: boolean;
}
export interface AnthropicThinkingRewriteResult {
    payload: Record<string, unknown>;
    changed: boolean;
    strippedCount: number;
    disabledThinking: boolean;
}
export declare function classifyCloudCodeSignatureError(status: number, bodyText: string): CloudCodeSignatureErrorKind;
/**
 * Strip Anthropic/Claude thinking blocks and thought signatures from a cloned
 * request payload without ever writing Gemini's `skip_thought_signature_validator`
 * sentinel. Supports both Cloud Code `contents[].parts[]` envelopes and native
 * Anthropic `messages[].content[]` payloads.
 */
export declare function rewriteAnthropicThinkingSignatures(payload: Record<string, unknown>, options?: AnthropicThinkingRewriteOptions): AnthropicThinkingRewriteResult;
/**
 * Ensure every model turn with functionCall parts in a Gemini Cloud Code payload has
 * at least one thoughtSignature. Genuine signatures are preserved untouched so
 * native multi-turn tool loops never lose their reasoning context; only
 * unsigned tool turns (e.g. replayed from an OpenAI/Anthropic model) receive
 * the skip sentinel on their first functionCall part.
 *
 * Native Claude requests routed through Cloud Code MUST NOT be stamped with
 * Gemini's `skip_thought_signature_validator` sentinel — Claude attaches its
 * cryptographic signature to `thought: true` parts rather than `functionCall`
 * parts, and Cloud Code forwarding that sentinel to Anthropic/Vertex triggers
 * HTTP 400 `Invalid \`signature\` in \`thinking\` block`.
 */
export declare function ensureCloudCodeFunctionCallSignatures(reqBody: Buffer): Buffer;
export declare const GOOGLE_METADATA_TIMEOUT_MS = 120000;
export declare const DEFAULT_GOOGLE_GENERATION_IDLE_TIMEOUT_MS = 300000;
export declare const LARGE_GOOGLE_REQUEST_WARN_BYTES: number;
export declare function resolveGoogleProxyTimeoutMs(isGeneration: boolean, env?: Record<string, string | undefined> | undefined): number;
export declare function startProxy(options?: ProxyStartOptions): Promise<number>;
export declare function stopProxy(): Promise<void>;
export declare function getProxyPort(): number;
//# sourceMappingURL=proxy.d.ts.map