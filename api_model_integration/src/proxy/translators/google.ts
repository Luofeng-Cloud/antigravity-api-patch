/**
 * Google AI Studio Translator.
 *
 * Google AI Studio speaks Gemini format natively, so request/response
 * translation is a passthrough. The main addition is SSE streaming chunk
 * parsing and proper endpoint URL handling.
 */


import { isGeminiLevelFamily } from '../requestOptions';
import {
  buildGeminiEndpointUrl,
  geminiSamplingDeprecated,
} from '../../hermes/geminiNativeAdapter';

// ─── Types ────────────────────────────────────────────────────────────────

interface GeminiPart {
  text?: string;
  functionCall?: { name: string; args: Record<string, unknown> };
  functionResponse?: { name: string; response: Record<string, unknown> };
  thought?: boolean;
  thoughtSignature?: string;
  thought_signature?: string;
  inlineData?: { mimeType: string; data: string };
  fileData?: { mimeType: string; fileUri: string };
}

interface GeminiContent {
  parts?: GeminiPart[];
  role?: string;
}

interface GeminiCandidate {
  content?: GeminiContent;
  finishReason?: string;
  index?: number;
  safetyRatings?: unknown[];
}

interface GeminiStreamChunk {
  candidates?: GeminiCandidate[];
  usageMetadata?: unknown;
  modelVersion?: string;
}

interface GeminiRequestBody {
  model?: string;
  modelId?: string;
  contents?: GeminiContent[];
  systemInstruction?: { parts: { text?: string }[] };
  tools?: unknown[];
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
    topP?: number;
    topK?: number;
    stopSequences?: string[];
  };
}

// ─── Thought Signature Handling ───────────────────────────────────────────

/** Value the Gemini thought-signature validator recognizes as "skip validation". */
const THOUGHT_SIGNATURE_SENTINEL = 'skip_thought_signature_validator';

const THOUGHT_SIGNATURE_FIELDS = ['thoughtSignature', 'thought_signature'] as const;

const hasThoughtSignature = (part: GeminiPart): boolean =>
  THOUGHT_SIGNATURE_FIELDS.some((field) => typeof part[field] === 'string' && part[field].length > 0);

/** Stamp the first functionCall part of one model turn with the skip sentinel. */
const sentinelizeModelTurn = (content: GeminiContent): GeminiContent => {
  let patchedFirst = false;
  return {
    ...content,
    parts: (content.parts ?? []).map((part) => {
      if (!patchedFirst && part && typeof part === 'object' && part.functionCall) {
        patchedFirst = true;
        return { ...part, thoughtSignature: THOUGHT_SIGNATURE_SENTINEL };
      }
      return part;
    }),
  };
};

// ─── Request Translation (Passthrough) ────────────────────────────────────

/**
 * Google AI Studio uses the same Gemini format — just pass through.
 * The caller handles URL routing (streamGenerateContent vs generateContent).
 */
export function mapGeminiToGoogle(geminiBody: GeminiRequestBody, modelName: string): GeminiRequestBody {
  // Native Gemini identifies the model and streaming method in the URL.
  const body = { ...geminiBody } as GeminiRequestBody & { stream?: boolean; model_id?: string; sessionId?: string; conversationId?: string };
  delete body.model;
  delete body.modelId;
  delete body.model_id;
  delete body.stream;
  delete body.sessionId;
  delete body.conversationId;
  // Gemini 4 (gemini-4-*) removed `thinkingBudget`; the model rejects the field with
  // "Thinking budget is not supported for this model. Use thinking level instead."
  // Translate the legacy budget into a thinking level for those models only — older
  // Gemini models still require the budget field and must be left untouched.
  const bareModel = modelName.replace(/^models\//, '').split('/').pop() ?? '';
  if (isGeminiLevelFamily(bareModel) && body.generationConfig) {
    const config = body.generationConfig as GeminiRequestBody['generationConfig'] & {
      thinkingConfig?: { thinkingBudget?: number; thinkingLevel?: string; includeThoughts?: boolean };
    };
    const thinking = config.thinkingConfig;
    if (thinking && typeof thinking === 'object' && 'thinkingBudget' in thinking) {
      const { thinkingBudget, ...rest } = thinking;
      if (rest.thinkingLevel === undefined && typeof thinkingBudget === 'number') {
        rest.thinkingLevel = thinkingBudget <= 0 ? 'low' : thinkingBudget >= 8192 ? 'high' : 'medium';
      }
      if (Object.keys(rest).length > 0) config.thinkingConfig = rest;
      else delete config.thinkingConfig;
    }
    if (geminiSamplingDeprecated(bareModel)) {
      delete config.temperature;
      delete config.topP;
      delete config.topK;
    }
  }
  // Cross-provider tool calls (e.g. from OpenAI/Anthropic fallback or mid-session model switch)
  // carry no Gemini thoughtSignature. Without the skip sentinel on the first functionCall part
  // of a model turn, Gemini 3/4 thinking models reject replayed tool history with HTTP 400.
  if (isGeminiLevelFamily(bareModel) && Array.isArray(body.contents)) {
    body.contents = body.contents.map((content) => {
      if (!content || content.role !== 'model' || !Array.isArray(content.parts)) return content;
      const callParts = content.parts.filter((part) => part && typeof part === 'object' && part.functionCall);
      if (!callParts.length) return content;
      const hasSig = callParts.some((part) => part && typeof part === 'object' && hasThoughtSignature(part));
      if (hasSig) return content;
      return sentinelizeModelTurn(content);
    });
  }
  // Zero-argument tools can carry `{ type: 'object' }` without `properties`; strict
  // providers reject that shape. The OpenAI/Anthropic translators already normalize
  // this — ensure the Google passthrough path normalizes it too. Gemini tool schemas
  // use UPPERCASE types, so match case-insensitively.
  if (Array.isArray(body.tools)) {
    body.tools = body.tools.map((group) => {
      const candidate = group as { functionDeclarations?: unknown[] } | null;
      if (!candidate || !Array.isArray(candidate.functionDeclarations)) return group;
      return {
        ...candidate,
        functionDeclarations: candidate.functionDeclarations.map((entry) => {
          const declaration = entry as { parameters?: Record<string, unknown> } | null;
          const parameters = declaration?.parameters;
          const parameterType =
            parameters && typeof parameters.type === 'string' ? parameters.type.toLowerCase() : undefined;
          if (
            declaration &&
            parameters &&
            (parameterType === 'object' || parameterType === undefined) &&
            parameters.properties === undefined
          ) {
            return { ...declaration, parameters: { ...parameters, properties: {} } };
          }
          return entry;
        }),
      };
    });
  }
  return body;
}

/**
 * Replace every replayed thoughtSignature/thought_signature with the skip
 * sentinel and stamp the first functionCall part of each model turn.
 *
 * A mid-session model switch leaves real-but-stale signatures (bound to the
 * previous model or context) in history; the upstream answers HTTP 400
 * "Invalid thought signature" for them. The translation-time patch above only
 * covers fully missing signatures, so this runs as a one-shot recovery before
 * a retry. Rewrites both the plain Gemini body and the Cloud Code
 * `{ request }` envelope, and never mutates shared part objects — the next
 * attempt re-reads pristine history. Returns true when anything changed.
 */
export function forceThoughtSignatureSentinel(payload: Record<string, unknown>): boolean {
  let changed = false;
  const rewriteContents = (node: Record<string, unknown>): void => {
    const contents = node.contents;
    if (!Array.isArray(contents)) return;
    let contentsChanged = false;
    const newContents = contents.map((entry) => {
      if (!entry || typeof entry !== 'object' || !Array.isArray((entry as { parts?: unknown }).parts)) return entry;
      const content = entry as { role?: unknown; parts: unknown[] };
      const isModelTurn = content.role === 'model';
      let entryChanged = false;
      let stampedFirst = false;
      const newParts: unknown[] = [];
      for (const part of content.parts) {
        if (!part || typeof part !== 'object') {
          newParts.push(part);
          continue;
        }
        const source = part as Record<string, unknown>;
        const isCall = Boolean(source.functionCall);
        const hadSig = THOUGHT_SIGNATURE_FIELDS.some((field) => field in source);
        const hadThought = source.thought === true;
        const stampsHere = isModelTurn && isCall;
        if (!hadSig && !hadThought && !stampsHere) {
          newParts.push(part);
          continue;
        }
        const copy = { ...source };
        for (const field of THOUGHT_SIGNATURE_FIELDS) delete copy[field];
        if (hadThought) {
          delete copy.thought;
        }
        if (
          (hadThought || hadSig) &&
          !isCall &&
          !copy.functionResponse &&
          !copy.inlineData &&
          !copy.fileData &&
          !copy.executableCode &&
          !copy.codeExecutionResult &&
          (typeof copy.text !== 'string' || !copy.text.trim())
        ) {
          entryChanged = true;
          continue;
        }
        if (stampsHere && !stampedFirst) {
          stampedFirst = true;
          copy.thoughtSignature = THOUGHT_SIGNATURE_SENTINEL;
        }
        const partChanged =
          hadThought ||
          'thought_signature' in source ||
          source.thoughtSignature !== copy.thoughtSignature ||
          ('thoughtSignature' in source) !== ('thoughtSignature' in copy);
        if (partChanged) {
          entryChanged = true;
          newParts.push(copy);
        } else {
          newParts.push(part);
        }
      }
      if (isModelTurn && newParts.length === 0) {
        newParts.push({ text: '...' });
        entryChanged = true;
      }
      if (!entryChanged) return entry;
      contentsChanged = true;
      return { ...content, parts: newParts };
    });
    if (contentsChanged) {
      changed = true;
      node.contents = newContents;
    }
  };
  rewriteContents(payload);
  const envelope = payload.request;
  if (envelope && typeof envelope === 'object' && !Array.isArray(envelope))
    rewriteContents(envelope as Record<string, unknown>);
  return changed;
}

// ─── Response Translation (Passthrough) ───────────────────────────────────

/**
 * Google AI Studio returns Gemini-format responses directly.
 * Just pass through — the proxy wraps it in the Cloud Code envelope.
 */
export function mapGoogleToGemini(googleRes: unknown, _modelName: string): unknown {
  // Google AI Studio response is already in Gemini format
  // Wrapped by caller in { response, traceId, metadata }
  return googleRes;
}

// ─── Streaming Chunk Translation ──────────────────────────────────────────

/**
 * Parse a Google AI Studio SSE streaming chunk into a Gemini candidate.
 *
 * Google AI Studio streams JSON chunks like:
 *   {"candidates":[{"content":{"parts":[{"text":"Hello"}],"role":"model"},...}]}
 *
 * Each chunk contains complete candidate objects (not deltas).
 */
export function mapGoogleChunkToGemini(chunk: unknown, _modelName: string): GeminiCandidate | null {
  if (!chunk || typeof chunk !== 'object') return null;

  const data = chunk as GeminiStreamChunk;

  // Extract first candidate
  if (!data.candidates || data.candidates.length === 0) return null;

  const candidate = data.candidates[0];

  // Check if there's actual content to emit
  const parts = candidate.content?.parts;
  if (!parts || parts.length === 0) {
    // Might be a final chunk with just finishReason
    if (candidate.finishReason) {
      return {
        content: { parts: [], role: 'model' },
        finishReason: candidate.finishReason,
        index: candidate.index ?? 0,
      };
    }
    return null;
  }

  return {
    content: candidate.content,
    finishReason: candidate.finishReason || 'OTHER',
    index: candidate.index ?? 0,
    safetyRatings: candidate.safetyRatings,
  };
}

// ─── URL Helpers ──────────────────────────────────────────────────────────

/**
 * Constructs the correct Google AI Studio endpoint URL based on streaming mode.
 *
 * Google AI Studio uses different endpoints:
 *   - Non-streaming: :generateContent
 *   - Streaming:     :streamGenerateContent
 *
 * If the user's URL already contains one of these endpoints, it's kept as-is.
 */
export function getGoogleApiUrl(baseUrl: string, modelName: string, isStream: boolean): string {
  const url = new URL(baseUrl);
  const rawPath = url.pathname.replace(/\/+$/, '');
  if (/:(?:streamGenerateContent|generateContent)$/.test(rawPath)) {
    const stripped = rawPath.replace(/:(?:streamGenerateContent|generateContent)$/, '');
    const modelsIndex = stripped.lastIndexOf('/models/');
    const existingModel = modelsIndex >= 0 ? stripped.slice(modelsIndex + 8) : '';
    const chosenModel = (modelName || '').replace(/^models\//, '') || decodeURIComponent(existingModel);
    if (!chosenModel) throw new Error('Google endpoint requires a model name');
    const prefix = modelsIndex >= 0 ? stripped.slice(0, modelsIndex) : stripped;
    url.pathname = `${prefix || '/v1beta'}/models/${encodeURIComponent(chosenModel)}:${isStream ? 'streamGenerateContent' : 'generateContent'}`;
    if (isStream) url.searchParams.set('alt', 'sse');
    else if (url.searchParams.get('alt') === 'sse') url.searchParams.delete('alt');
    return url.toString();
  }
  if (!modelName?.replace(/^models\//, '')) {
    throw new Error('Google endpoint requires a model name');
  }
  return buildGeminiEndpointUrl(baseUrl, modelName, isStream);
}
