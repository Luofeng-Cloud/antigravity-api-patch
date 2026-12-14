"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.getTranslator = getTranslator;
exports.translateRequest = translateRequest;
exports.translateResponse = translateResponse;
exports.translateStreamChunk = translateStreamChunk;
exports.getProviderHeaders = getProviderHeaders;
exports.getProviderUrl = getProviderUrl;
/** Wire-format dispatch, independent from provider branding and authentication. */
const openai = __importStar(require("./translators/openai"));
const anthropic = __importStar(require("./translators/anthropic"));
const google = __importStar(require("./translators/google"));
const responses = __importStar(require("./translators/responses"));
const providerRegistry_1 = require("../hermes/providerRegistry");
const artifactMetadata_1 = require("./artifactMetadata");
function getTranslator(provider, apiFormat, apiUrl = '') {
    const format = (0, providerRegistry_1.resolveApiFormat)(provider, apiFormat, apiUrl);
    return format === 'google'
        ? google
        : format === 'anthropic'
            ? anthropic
            : format === 'responses'
                ? responses
                : openai;
}
function translateRequest(provider, body, modelName, apiFormat, stateKey, apiUrl = '') {
    const format = (0, providerRegistry_1.resolveApiFormat)(provider, apiFormat, apiUrl);
    if (format === 'google')
        return google.mapGeminiToGoogle(body, modelName);
    if (format === 'anthropic')
        return anthropic.mapGeminiToAnthropic(body, modelName, stateKey);
    if (format === 'responses')
        return responses.mapGeminiToResponses(body, modelName, stateKey);
    return openai.mapGeminiToOpenAI(body, modelName, stateKey);
}
function translateResponse(provider, response, stateKey, apiFormat, toolSchemas, artifactContext, apiUrl = '') {
    const format = (0, providerRegistry_1.resolveApiFormat)(provider, apiFormat, apiUrl);
    const mapped = format === 'google'
        ? google.mapGoogleToGemini(response, stateKey)
        : format === 'anthropic'
            ? anthropic.mapAnthropicToGemini(response, stateKey, toolSchemas)
            : format === 'responses'
                ? responses.mapResponsesToGemini(response, stateKey, toolSchemas)
                : openai.mapOpenAIToGemini(response, stateKey, toolSchemas);
    return (0, artifactMetadata_1.normalizeArtifactResponse)(mapped, artifactContext);
}
function translateStreamChunk(provider, chunk, stateKey, apiFormat, streamKey, toolSchemas, artifactContext, apiUrl = '') {
    const format = (0, providerRegistry_1.resolveApiFormat)(provider, apiFormat, apiUrl);
    const mapped = format === 'google'
        ? google.mapGoogleChunkToGemini(chunk, stateKey)
        : format === 'anthropic'
            ? anthropic.mapAnthropicChunkToGemini(chunk, stateKey, streamKey, toolSchemas)
            : format === 'responses'
                ? responses.mapResponsesChunkToGemini(chunk, stateKey, streamKey, toolSchemas)
                : openai.mapOpenAIChunkToGemini(chunk, stateKey, streamKey, toolSchemas);
    // Normalize before customRequest records reasoning against the emitted arguments.
    return (0, artifactMetadata_1.normalizeArtifactCandidate)(mapped, artifactContext);
}
function isCodexResponsesEndpoint(provider, apiUrl = '') {
    const normProvider = (provider || '').trim().toLowerCase();
    if (normProvider === 'codex' || normProvider === 'openai-codex')
        return true;
    if (!apiUrl)
        return false;
    try {
        const parsed = new URL(apiUrl);
        const host = parsed.hostname.toLowerCase();
        const pathname = parsed.pathname.toLowerCase();
        return host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || pathname.includes('/codex');
    }
    catch {
        return /\/codex\b/i.test(apiUrl);
    }
}
function getProviderHeaders(provider, apiKey = '', apiFormat, apiUrl = '') {
    const headers = { 'Content-Type': 'application/json' };
    const format = (0, providerRegistry_1.resolveApiFormat)(provider, apiFormat, apiUrl);
    if (format === 'anthropic')
        headers['anthropic-version'] = '2023-06-01';
    // Only attach Codex CLI identity headers for Codex Responses endpoints, keeping official
    // OpenAI /v1/responses and generic third-party Responses gateways clean (users can still override via extra_headers).
    if (format === 'responses' && isCodexResponsesEndpoint(provider, apiUrl)) {
        headers.originator = 'codex_cli_rs';
        headers['User-Agent'] = 'codex_cli_rs/0.50.0';
    }
    if (apiKey && apiKey !== 'none') {
        if (format === 'google')
            headers['x-goog-api-key'] = apiKey;
        else if (format === 'anthropic')
            headers['x-api-key'] = apiKey;
        else
            headers.Authorization = `Bearer ${apiKey}`;
    }
    const preset = (0, providerRegistry_1.getHermesProvider)(provider);
    if (preset?.defaultHeaders) {
        Object.assign(headers, preset.defaultHeaders);
    }
    return headers;
}
function getProviderUrl(baseUrl, modelName, isStream, translator) {
    if (typeof translator?.getGoogleApiUrl === 'function')
        return translator.getGoogleApiUrl(baseUrl, modelName, isStream);
    const url = new URL(baseUrl);
    let pathname = url.pathname.replace(/\/+$/, '');
    const anthropicFormat = translator === anthropic;
    const responsesFormat = translator === responses;
    pathname = pathname.replace(/\/(?:chat\/completions|completions|messages|responses)$/, '');
    if (!pathname)
        pathname = '/v1';
    else if (anthropicFormat && !/\/v\d+(?:alpha|beta)?\d*$/i.test(pathname))
        pathname += '/v1';
    else if (responsesFormat && !/(?:\/v\d+(?:alpha|beta)?\d*|\/codex)$/i.test(pathname))
        pathname += '/v1';
    pathname += anthropicFormat ? '/messages' : responsesFormat ? '/responses' : '/chat/completions';
    url.pathname = pathname;
    return url.toString();
}
//# sourceMappingURL=registry.js.map