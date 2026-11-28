"use strict";
/**
 * Hermes Native Gemini Adapter & Gemini 4 Long-Decode utilities.
 * Ported from Hermes Agent (`agent/gemini_native_adapter.py` & `agent/gemini_long_decode.py`).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.VERTEX_EXPRESS_BASE_URL = exports.DEFAULT_GEMINI_BASE_URL = void 0;
exports.bareGeminiModelId = bareGeminiModelId;
exports.getGeminiVersion = getGeminiVersion;
exports.geminiUsesThinkingLevel = geminiUsesThinkingLevel;
exports.geminiSamplingDeprecated = geminiSamplingDeprecated;
exports.geminiRequiresToolCallIds = geminiRequiresToolCallIds;
exports.normalizeGeminiBaseUrl = normalizeGeminiBaseUrl;
exports.buildGeminiEndpointUrl = buildGeminiEndpointUrl;
exports.describeGeminiSurfaceError = describeGeminiSurfaceError;
exports.longDecodeMaxOutputTokens = longDecodeMaxOutputTokens;
exports.longDecodeHops = longDecodeHops;
exports.extractContinuationToken = extractContinuationToken;
exports.mergeHopUsage = mergeHopUsage;
exports.splitStreamContinuation = splitStreamContinuation;
const providerRegistry_1 = require("./providerRegistry");
exports.DEFAULT_GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
exports.VERTEX_EXPRESS_BASE_URL = 'https://aiplatform.googleapis.com/v1beta1/publishers/google';
const API_VERSION_SEGMENT = /^v\d+(?:alpha|beta)?\d*$/i;
const LONG_DECODE_BUDGETS = {
    xhigh: 262144,
    max: 1048576,
    ultra: 1048576,
};
const HOP_TOKENS = 32768;
const USAGE_COUNT_KEYS = [
    'promptTokenCount',
    'cachedContentTokenCount',
    'candidatesTokenCount',
    'thoughtsTokenCount',
    'toolUsePromptTokenCount',
    'totalTokenCount',
];
function bareGeminiModelId(model) {
    let name = (model || '').trim().replace(/^models\//i, '');
    for (const prefix of ['google/', 'gemini/']) {
        if (name.toLowerCase().startsWith(prefix)) {
            name = name.slice(prefix.length).trim() || name;
            break;
        }
    }
    return name;
}
function getGeminiVersion(model) {
    const bare = bareGeminiModelId(model).toLowerCase();
    const match = bare.match(/^gemini-(\d+)(?:\.(\d+))?/);
    if (match) {
        return [Number(match[1]), Number(match[2] || 0)];
    }
    if (/(?:^|[-/])(?:argon|carbon|hydrogen|neon)(?:$|[-/])/i.test(bare)) {
        return [4, 0];
    }
    return [0, 0];
}
function geminiUsesThinkingLevel(model) {
    const bare = bareGeminiModelId(model).toLowerCase();
    if (bare.startsWith('gemini-') && bare.endsWith('-latest'))
        return true;
    const [major] = getGeminiVersion(bare);
    return major >= 3;
}
/** Gemini 3.6+ (including Gemini 4 Argon/Carbon/Hydrogen) deprecates temperature/topP/topK. */
function geminiSamplingDeprecated(model) {
    const [major, minor] = getGeminiVersion(model);
    return major > 3 || (major === 3 && minor >= 6);
}
function geminiRequiresToolCallIds(model) {
    const [major] = getGeminiVersion(model);
    return major >= 3;
}
function normalizeGeminiBaseUrl(baseUrl) {
    let trimmed = (baseUrl || '').trim().replace(/\/+$/, '');
    if (!trimmed)
        return exports.DEFAULT_GEMINI_BASE_URL;
    // Strip query string only when normalizing base path, then reattach in buildGeminiEndpointUrl
    const qIndex = trimmed.indexOf('?');
    const pathPart = (qIndex >= 0 ? trimmed.slice(0, qIndex) : trimmed).replace(/\/+$/, '');
    let normalized = pathPart.replace(/\/openai$/i, '').replace(/\/models$/i, '').replace(/\/+$/, '');
    if ((0, providerRegistry_1.isVertexExpressUrl)(normalized)) {
        if (normalized.toLowerCase().endsWith('/publishers/google'))
            return normalized;
        const lastSegment = normalized.slice(normalized.lastIndexOf('/') + 1);
        if (!normalized.toLowerCase().includes('/projects/') && !API_VERSION_SEGMENT.test(lastSegment)) {
            normalized = `${normalized}/v1beta1`;
        }
        return `${normalized}/publishers/google`;
    }
    const lastSegment = normalized.slice(normalized.lastIndexOf('/') + 1);
    if (API_VERSION_SEGMENT.test(lastSegment))
        return normalized;
    return `${normalized}/v1beta`;
}
function buildGeminiEndpointUrl(baseUrl, modelName, isStream) {
    const qIndex = (baseUrl || '').indexOf('?');
    const existingQuery = qIndex >= 0 ? baseUrl.slice(qIndex + 1) : '';
    const normalizedBase = normalizeGeminiBaseUrl(qIndex >= 0 ? baseUrl.slice(0, qIndex) : baseUrl);
    const modelId = encodeURIComponent(bareGeminiModelId(modelName));
    const action = isStream ? 'streamGenerateContent' : 'generateContent';
    const url = new URL(`${normalizedBase}/models/${modelId}:${action}`);
    if (existingQuery) {
        const extra = new URLSearchParams(existingQuery);
        extra.forEach((value, key) => url.searchParams.set(key, value));
    }
    if (isStream)
        url.searchParams.set('alt', 'sse');
    else if (url.searchParams.get('alt') === 'sse')
        url.searchParams.delete('alt');
    return url.toString();
}
function describeGeminiSurfaceError(status, errorBody, baseUrl, apiKey = '') {
    const lowerBody = (errorBody || '').toLowerCase();
    const normalizedUrl = (baseUrl || '').trim().toLowerCase();
    const trimmedKey = (apiKey || '').trim();
    if (status === 403 && (lowerBody.includes('permission_denied') || lowerBody.includes('permission denied'))) {
        if ((0, providerRegistry_1.isVertexExpressUrl)(normalizedUrl)) {
            return 'Vertex AI Express rejected this credential (HTTP 403). If your AIza key came from Google AI Studio, use https://generativelanguage.googleapis.com/v1beta instead.';
        }
        if (normalizedUrl.includes('generativelanguage.googleapis.com') && trimmedKey.toUpperCase().startsWith('AQ.')) {
            return 'Google AI Studio rejected this AQ. key (HTTP 403). If this key came from Vertex AI Express, set base_url to https://aiplatform.googleapis.com/v1/projects/<PROJECT_ID>/locations/global/publishers/google.';
        }
    }
    if (status === 401 &&
        (lowerBody.includes('access_token_type_unsupported') || lowerBody.includes('expected oauth 2 access token'))) {
        return 'Google rejected Bearer auth or a legacy Standard key (HTTP 401). Native Gemini requests must authenticate via x-goog-api-key with an AI Studio or Vertex Express key.';
    }
    if (status === 400 &&
        trimmedKey.startsWith('AIza') &&
        (lowerBody.includes('api_key_invalid') || lowerBody.includes('api key not valid'))) {
        return 'Google rejected this AIza API key (HTTP 400). Check whether the key belongs to Vertex Express (AQ. key) or is restricted/revoked.';
    }
    if (status === 429 && lowerBody.includes('free_tier')) {
        return 'Google AI Studio free-tier quota exhausted (HTTP 429). Retry later or switch to a billing-enabled project / Vertex Express key.';
    }
    return undefined;
}
/** Total output token budget for Gemini 4 Long Decode when effort is xhigh/max/ultra. */
function longDecodeMaxOutputTokens(model, reasoningEffort) {
    const [major] = getGeminiVersion(model);
    if (major < 4 || !reasoningEffort)
        return undefined;
    return LONG_DECODE_BUDGETS[reasoningEffort.trim().toLowerCase()];
}
function longDecodeHops(maxOutputTokens) {
    if (!Number.isFinite(maxOutputTokens) || (maxOutputTokens ?? 0) <= 0)
        return 1;
    return Math.max(1, Math.ceil(Number(maxOutputTokens) / HOP_TOKENS));
}
function firstCandidate(payload) {
    const candidates = payload.candidates;
    if (!Array.isArray(candidates) || !candidates.length)
        return {};
    const first = candidates[0];
    return first && typeof first === 'object' ? first : {};
}
function extractContinuationToken(payload) {
    const cand = firstCandidate(payload);
    const finishReason = String(cand.finishReason || '').toUpperCase();
    const token = cand.continuationToken;
    return finishReason === 'CONTINUATION' && typeof token === 'string' && token ? token : undefined;
}
function mergeHopUsage(hops) {
    const merged = {};
    for (const key of USAGE_COUNT_KEYS) {
        if (hops.some((hop) => key in hop)) {
            merged[key] = hops.reduce((sum, hop) => sum + Number(hop[key] || 0), 0);
        }
    }
    const first = hops[0] || {};
    merged.initialPromptTokenCount = Number(first.promptTokenCount || 0);
    merged.initialCachedContentTokenCount = Number(first.cachedContentTokenCount || 0);
    return merged;
}
function splitStreamContinuation(event, hopUsage) {
    const token = extractContinuationToken(event);
    if (token) {
        hopUsage.push(event.usageMetadata || {});
        const cand = { ...firstCandidate(event) };
        delete cand.finishReason;
        delete cand.continuationToken;
        const stripped = { ...event, candidates: [cand] };
        delete stripped.usageMetadata;
        return { event: stripped, token };
    }
    const cand = firstCandidate(event);
    if (hopUsage.length > 0 && cand.finishReason) {
        return {
            event: {
                ...event,
                usageMetadata: mergeHopUsage([...hopUsage, event.usageMetadata || {}]),
            },
        };
    }
    return { event };
}
//# sourceMappingURL=geminiNativeAdapter.js.map