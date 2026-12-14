/** Wire-format dispatch, independent from provider branding and authentication. */
import * as openai from './translators/openai';
import * as anthropic from './translators/anthropic';
import * as google from './translators/google';
import * as responses from './translators/responses';
import { ApiFormat, getHermesProvider, resolveApiFormat } from '../hermes/providerRegistry';
import type { ToolSchemas } from './translators/utils';
import { normalizeArtifactCandidate, normalizeArtifactResponse, type ArtifactContext } from './artifactMetadata';

export interface TranslatorModule {
  [key: string]: unknown;
}
export interface ProviderHeaders {
  'Content-Type': string;
  [key: string]: string | undefined;
}

export function getTranslator(provider: string, apiFormat?: ApiFormat, apiUrl = ''): TranslatorModule {
  const format = resolveApiFormat(provider, apiFormat, apiUrl);
  return format === 'google'
    ? google
    : format === 'anthropic'
      ? anthropic
      : format === 'responses'
        ? responses
        : openai;
}

export function translateRequest(
  provider: string,
  body: unknown,
  modelName: string,
  apiFormat?: ApiFormat,
  stateKey?: string,
  apiUrl = '',
): unknown {
  const format = resolveApiFormat(provider, apiFormat, apiUrl);
  if (format === 'google') return google.mapGeminiToGoogle(body as never, modelName);
  if (format === 'anthropic') return anthropic.mapGeminiToAnthropic(body as never, modelName, stateKey);
  if (format === 'responses') return responses.mapGeminiToResponses(body, modelName, stateKey);
  return openai.mapGeminiToOpenAI(body as never, modelName, stateKey);
}

export function translateResponse(
  provider: string,
  response: unknown,
  stateKey: string,
  apiFormat?: ApiFormat,
  toolSchemas?: ToolSchemas,
  artifactContext?: ArtifactContext,
  apiUrl = '',
): unknown {
  const format = resolveApiFormat(provider, apiFormat, apiUrl);
  const mapped =
    format === 'google'
      ? google.mapGoogleToGemini(response, stateKey)
      : format === 'anthropic'
        ? anthropic.mapAnthropicToGemini(response as never, stateKey, toolSchemas)
        : format === 'responses'
          ? responses.mapResponsesToGemini(response, stateKey, toolSchemas)
          : openai.mapOpenAIToGemini(response as never, stateKey, toolSchemas);
  return normalizeArtifactResponse(mapped, artifactContext);
}

export function translateStreamChunk(
  provider: string,
  chunk: unknown,
  stateKey: string,
  apiFormat?: ApiFormat,
  streamKey?: string,
  toolSchemas?: ToolSchemas,
  artifactContext?: ArtifactContext,
  apiUrl = '',
): unknown {
  const format = resolveApiFormat(provider, apiFormat, apiUrl);
  const mapped =
    format === 'google'
      ? google.mapGoogleChunkToGemini(chunk, stateKey)
      : format === 'anthropic'
        ? anthropic.mapAnthropicChunkToGemini(chunk as never, stateKey, streamKey, toolSchemas)
        : format === 'responses'
          ? responses.mapResponsesChunkToGemini(chunk, stateKey, streamKey, toolSchemas)
          : openai.mapOpenAIChunkToGemini(chunk as never, stateKey, streamKey, toolSchemas);
  // Normalize before customRequest records reasoning against the emitted arguments.
  return normalizeArtifactCandidate(mapped, artifactContext);
}

function isCodexResponsesEndpoint(provider: string, apiUrl = ''): boolean {
  const normProvider = (provider || '').trim().toLowerCase();
  if (normProvider === 'codex' || normProvider === 'openai-codex') return true;
  if (!apiUrl) return false;
  try {
    const parsed = new URL(apiUrl);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.toLowerCase();
    return host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || pathname.includes('/codex');
  } catch {
    return /\/codex\b/i.test(apiUrl);
  }
}

export function getProviderHeaders(provider: string, apiKey = '', apiFormat?: ApiFormat, apiUrl = ''): ProviderHeaders {
  const headers: ProviderHeaders = { 'Content-Type': 'application/json' };
  const format = resolveApiFormat(provider, apiFormat, apiUrl);
  if (format === 'anthropic') headers['anthropic-version'] = '2023-06-01';
  // Only attach Codex CLI identity headers for Codex Responses endpoints, keeping official
  // OpenAI /v1/responses and generic third-party Responses gateways clean (users can still override via extra_headers).
  if (format === 'responses' && isCodexResponsesEndpoint(provider, apiUrl)) {
    headers.originator = 'codex_cli_rs';
    headers['User-Agent'] = 'codex_cli_rs/0.50.0';
  }
  if (apiKey && apiKey !== 'none') {
    if (format === 'google') headers['x-goog-api-key'] = apiKey;
    else if (format === 'anthropic') headers['x-api-key'] = apiKey;
    else headers.Authorization = `Bearer ${apiKey}`;
  }
  const preset = getHermesProvider(provider);
  if (preset?.defaultHeaders) {
    Object.assign(headers, preset.defaultHeaders);
  }
  return headers;
}

export function getProviderUrl(
  baseUrl: string,
  modelName: string,
  isStream: boolean,
  translator: TranslatorModule | null,
): string {
  if (typeof translator?.getGoogleApiUrl === 'function')
    return translator.getGoogleApiUrl(baseUrl, modelName, isStream);
  const url = new URL(baseUrl);
  let pathname = url.pathname.replace(/\/+$/, '');
  const anthropicFormat = translator === anthropic;
  const responsesFormat = translator === responses;
  pathname = pathname.replace(/\/(?:chat\/completions|completions|messages|responses)$/, '');
  if (!pathname) pathname = '/v1';
  else if (anthropicFormat && !/\/v\d+(?:alpha|beta)?\d*$/i.test(pathname)) pathname += '/v1';
  else if (responsesFormat && !/(?:\/v\d+(?:alpha|beta)?\d*|\/codex)$/i.test(pathname)) pathname += '/v1';
  pathname += anthropicFormat ? '/messages' : responsesFormat ? '/responses' : '/chat/completions';
  url.pathname = pathname;
  return url.toString();
}
