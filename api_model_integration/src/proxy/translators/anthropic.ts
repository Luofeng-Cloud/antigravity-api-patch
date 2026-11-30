/**
 * Anthropic provider translator.
 * Handles Gemini ↔ Anthropic request/response mapping and streaming SSE events.
 */
import { readFileSync } from 'fs';

import log from 'electron-log';
import {
  assertUserImageParts,
  getImageSource,
  ImageSource,
  localFilePath,
  nestedFunctionResponseParts,
} from './images';
import {
  deriveDeterministicToolCallId,
  normalizeToolSchema,
  translateToolCallToNative,
  formatTranslatedResponse,
  normalizeToolArgs,
  ToolCallArgs,
  ToolSchemas,
} from './utils';
import {
  modelToolCallIds,
  activeStreamContexts,
  translatedToolCalls,
  stateTimestamps,
  touchStateTimestamp,
  StreamContext,
} from '../shared';
import { detectModelCapabilitiesByName } from '../modelUtils';

// ─── Types ────────────────────────────────────────────────────────────────

interface GeminiTool {
  functionDeclarations?: GeminiFunctionDeclaration[];
}

interface GeminiFunctionDeclaration {
  name: string;
  description?: string;
  parameters?: GeminiParameters;
  parametersJsonSchema?: Record<string, unknown>;
}

interface GeminiParameters {
  type: string;
  properties?: Record<string, unknown>;
}

interface AnthropicCacheControl {
  type: 'ephemeral';
}

interface AnthropicSystemBlock {
  type: 'text';
  text: string;
  cache_control?: AnthropicCacheControl;
}

interface AnthropicTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  cache_control?: AnthropicCacheControl;
}

interface GeminiContent {
  role?: string;
  parts?: GeminiPart[];
}

interface GeminiPart {
  text?: string;
  thought?: boolean;
  functionCall?: GeminiFunctionCall;
  functionResponse?: GeminiFunctionResponse;
  fileData?: { mimeType?: string; fileUri: string };
  inlineData?: { mimeType: string; data: string };
}

interface GeminiFunctionCall {
  name: string;
  args: Record<string, unknown>;
  id?: string;
}

interface GeminiFunctionResponse {
  name: string;
  response: unknown;
  id?: string;
  /** Media produced by the tool; the language server nests images here. */
  parts?: GeminiPart[];
}

interface GeminiRequestBody {
  systemInstruction?: { parts: GeminiPart[] };
  contents?: GeminiContent[];
  tools?: GeminiTool[];
  generationConfig?: {
    temperature?: number;
    maxOutputTokens?: number;
  };
}

interface AnthropicContentBlock {
  type: 'text' | 'tool_use' | 'tool_result' | 'thinking' | 'image';
  text?: string;
  thinking?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: string | AnthropicContentBlock[];
  source?: ImageSource;
  cache_control?: AnthropicCacheControl;
}

type AnthropicMessageRole = 'user' | 'assistant';

interface AnthropicMessage {
  role: AnthropicMessageRole;
  content: string | AnthropicContentBlock[];
}

interface AnthropicRequestBody {
  model: string;
  messages: AnthropicMessage[];
  system?: string | AnthropicSystemBlock[];
  max_tokens: number;
  temperature?: number;
  tools?: AnthropicTool[];
}

interface AnthropicResponse {
  content?: AnthropicContentBlock[];
  usage?: {
    input_tokens: number;
    output_tokens: number;
  };
  stop_reason?: string;
  type?: string;
  message?: { id: string };
  index?: number;
  content_block?: AnthropicContentBlock;
  delta?: {
    type?: string;
    text?: string;
    thinking?: string;
    partial_json?: string;
    stop_reason?: string;
  };
}

interface GeminiGenerateContentResponse {
  candidates: GeminiCandidate[];
  usageMetadata?: GeminiUsageMetadata;
}

interface GeminiCandidate {
  content: {
    parts: GeminiPart[];
    role: string;
  };
  finishReason: string;
  index: number;
}

interface GeminiUsageMetadata {
  promptTokenCount: number;
  candidatesTokenCount: number;
  totalTokenCount: number;
}

// ─── REQUEST: Gemini → Anthropic ──────────────────────────────────────────

function mapContentParts(parts: GeminiPart[]): AnthropicContentBlock[] {
  const content: AnthropicContentBlock[] = [];
  for (const part of parts) {
    if (part.thought) continue;
    const image = getImageSource(part);
    if (image) {
      content.push({ type: 'image', source: image });
    } else if (part.text) {
      content.push({ type: 'text', text: part.text });
    } else if (part.fileData) {
      const file = part.fileData;
      let text = `[File: ${file.fileUri} (${file.mimeType})]`;
      let url: URL | undefined;
      try {
        url = new URL(file.fileUri);
      } catch {
        // Preserve the existing reference fallback for non-image files.
      }
      if (url?.protocol === 'file:') {
        const localPath = localFilePath(url);
        try {
          text = `[File:\n${readFileSync(localPath, 'utf-8')}\n]`;
        } catch {
          // Preserve the reference fallback for unreadable local text files.
        }
      }
      content.push({ type: 'text', text });
    } else if (part.inlineData) {
      content.push({ type: 'text', text: `[${part.inlineData.mimeType}: ${part.inlineData.data}]` });
    }
  }
  return content;
}

function mapGeminiToolsToAnthropic(geminiTools: GeminiTool[]): AnthropicTool[] {
  if (!geminiTools || !Array.isArray(geminiTools)) return [];
  const anthropicTools: AnthropicTool[] = [];
  for (const toolGroup of geminiTools) {
    if (toolGroup.functionDeclarations && Array.isArray(toolGroup.functionDeclarations)) {
      for (const func of toolGroup.functionDeclarations) {
        const declaration = func.parametersJsonSchema ?? func.parameters;
        const params = normalizeToolSchema(declaration ?? { type: 'object', properties: {} });
        anthropicTools.push({
          name: func.name,
          description: func.description || '',
          input_schema: params,
        });
      }
    }
  }
  return anthropicTools;
}

function toAnthropicBlocks(content: string | AnthropicContentBlock[]): AnthropicContentBlock[] {
  return typeof content === 'string' ? [{ type: 'text', text: content }] : content;
}

function pushAnthropicMessage(
  messages: AnthropicMessage[],
  role: AnthropicMessageRole,
  content: string | AnthropicContentBlock[],
): void {
  if (content.length === 0) return;
  const last = messages[messages.length - 1];
  if (!last || last.role !== role) {
    messages.push({ role, content });
    return;
  }
  if (typeof last.content === 'string' && typeof content === 'string') {
    last.content = `${last.content}\n${content}`;
    return;
  }
  last.content = [...toAnthropicBlocks(last.content), ...toAnthropicBlocks(content)];
}

export function mapGeminiToAnthropic(
  geminiBody: GeminiRequestBody,
  modelName: string,
  stateKey = modelName,
): AnthropicRequestBody {
  const messages: AnthropicMessage[] = [];
  const historyCallIds = new Map<string, string[]>();
  const pendingToolResults: AnthropicContentBlock[] = [];
  const pendingToolResponseContent: AnthropicContentBlock[] = [];
  const flushToolResults = () => {
    if (!pendingToolResults.length) return;
    pushAnthropicMessage(messages, 'user', [...pendingToolResults, ...pendingToolResponseContent]);
    pendingToolResults.length = 0;
    pendingToolResponseContent.length = 0;
  };
  let system: string | undefined = undefined;

  if (geminiBody.systemInstruction && geminiBody.systemInstruction.parts) {
    assertUserImageParts(geminiBody.systemInstruction.parts, 'system');
    system = geminiBody.systemInstruction.parts.map((p) => p.text || '').join('');
  }

  if (geminiBody.contents) {
    for (let turnIndex = 0; turnIndex < geminiBody.contents.length; turnIndex++) {
      const item = geminiBody.contents[turnIndex];
      if (item.parts) {
        assertUserImageParts(item.parts, item.role || 'user');
        const hasFunctionCall = item.parts.some((p) => p.functionCall);
        const hasFunctionResponse = item.parts.some((p) => p.functionResponse);
        if (!hasFunctionResponse) flushToolResults();

        if (hasFunctionCall && item.role === 'model') {
          const contentBlocks: AnthropicContentBlock[] = [];
          let callIndex = 0;
          for (const p of item.parts) {
            if (p.text && !p.thought) contentBlocks.push({ type: 'text', text: p.text });
            if (p.functionCall) {
              const callId =
                p.functionCall.id ||
                deriveDeterministicToolCallId(turnIndex, callIndex, p.functionCall.name, p.functionCall.args);
              callIndex += 1;
              const ids = historyCallIds.get(p.functionCall.name) || [];
              ids.push(callId);
              historyCallIds.set(p.functionCall.name, ids);
              let originalName = p.functionCall.name;
              let originalArgs = p.functionCall.args;
              const translatedInfo = translatedToolCalls.get(callId);
              if (translatedInfo) {
                originalName = translatedInfo.originalName;
                originalArgs = { CommandLine: translatedInfo.cmd, Cwd: translatedInfo.cwd };
              }
              contentBlocks.push({
                type: 'tool_use',
                id: callId,
                name: originalName,
                input:
                  typeof originalArgs === 'string'
                    ? (JSON.parse(originalArgs) as Record<string, unknown>)
                    : (originalArgs as Record<string, unknown>),
              });
            }
          }
          pushAnthropicMessage(messages, 'assistant', contentBlocks);
        } else if (hasFunctionResponse) {
          for (const p of item.parts) {
            if (!p.thought) pendingToolResponseContent.push(...mapContentParts([p]));
            if (p.functionResponse) {
              // Tool media arrives as nested parts, not as top-level image parts.
              const nestedContent = mapContentParts(nestedFunctionResponseParts(p));
              if (nestedContent.length) pendingToolResponseContent.push(...nestedContent);
              const funcName = p.functionResponse.name || '';
              const modelTCIds = modelToolCallIds.get(stateKey) || {};
              const ids = historyCallIds.get(funcName) || [];
              const toolCallId = p.functionResponse.id || ids.shift() || modelTCIds[funcName] || 'call_' + funcName;
              if (p.functionResponse.id) {
                const matched = ids.indexOf(p.functionResponse.id);
                if (matched >= 0) ids.splice(matched, 1);
              }
              const responseData = p.functionResponse.response;
              let contentStr = '';
              const translatedInfo = translatedToolCalls.get(toolCallId);
              if (translatedInfo) {
                contentStr = formatTranslatedResponse(translatedInfo, responseData);
              } else {
                contentStr = typeof responseData === 'string' ? responseData : JSON.stringify(responseData || {});
              }
              pendingToolResults.push({
                type: 'tool_result',
                tool_use_id: toolCallId,
                content: contentStr,
              });
            }
          }
        } else {
          const roleStr = item.role === 'model' ? 'assistant' : item.role || 'user';
          const parts = mapContentParts(item.parts);
          const content = parts.some((part) => part.type === 'image')
            ? parts
            : parts.map((part) => part.text || '').join('\n');
          if (roleStr === 'system') {
            if (content) system = (system || '') + '\n' + content;
          } else if (typeof content === 'string' ? content.length > 0 : content.length > 0) {
            pushAnthropicMessage(messages, roleStr as AnthropicMessageRole, content);
          }
        }
      }
    }
  }
  // Anthropic requires tool results before text, even when Gemini splits the results across items.
  flushToolResults();

  const result: AnthropicRequestBody = {
    model: modelName,
    messages,
    system,
    max_tokens: geminiBody.generationConfig?.maxOutputTokens ?? 16000,
  };

  // Claude thinking models don't support temperature (centralized detection)
  const { isThinkingModel } = detectModelCapabilitiesByName(modelName);
  if (!isThinkingModel) {
    const temp = geminiBody.generationConfig?.temperature;
    if (temp !== undefined && temp !== null) result.temperature = temp;
  }

  if (geminiBody.tools && Array.isArray(geminiBody.tools)) {
    const anthTools = mapGeminiToolsToAnthropic(geminiBody.tools);
    if (anthTools.length > 0) result.tools = anthTools;
  }

  applyAnthropicPromptCaching(result);

  return result;
}

const EPHEMERAL_CACHE_CONTROL: AnthropicCacheControl = { type: 'ephemeral' };
const MAX_MESSAGE_CACHE_BREAKPOINTS = 2;

function isCacheableBlock(block: AnthropicContentBlock): boolean {
  if (block.type === 'thinking') return false;
  if (block.type === 'text') return typeof block.text === 'string' && block.text.length > 0;
  return true;
}

/**
 * Inject standard Anthropic ephemeral prompt-caching breakpoints (<= 4 total):
 * 1. Last tool definition (caches all tool schemas)
 * 2. System prompt block (caches system instructions)
 * 3. Up to 2 rolling breakpoints at the tail of recent non-empty messages
 */
function applyAnthropicPromptCaching(body: AnthropicRequestBody): void {
  if (body.tools && body.tools.length > 0) {
    const lastIdx = body.tools.length - 1;
    body.tools[lastIdx] = { ...body.tools[lastIdx], cache_control: { ...EPHEMERAL_CACHE_CONTROL } };
  }

  if (typeof body.system === 'string' && body.system.trim().length > 0) {
    body.system = [{ type: 'text', text: body.system, cache_control: { ...EPHEMERAL_CACHE_CONTROL } }];
  }

  let messageBreakpoints = 0;
  for (let i = body.messages.length - 1; i >= 0 && messageBreakpoints < MAX_MESSAGE_CACHE_BREAKPOINTS; i--) {
    const msg = body.messages[i];
    if (typeof msg.content === 'string') {
      if (msg.content.length === 0) continue;
      msg.content = [{ type: 'text', text: msg.content, cache_control: { ...EPHEMERAL_CACHE_CONTROL } }];
      messageBreakpoints += 1;
    } else if (Array.isArray(msg.content) && msg.content.length > 0) {
      let targetIdx = -1;
      for (let j = msg.content.length - 1; j >= 0; j--) {
        if (isCacheableBlock(msg.content[j])) {
          targetIdx = j;
          break;
        }
      }
      if (targetIdx >= 0) {
        const cloned = [...msg.content];
        cloned[targetIdx] = { ...cloned[targetIdx], cache_control: { ...EPHEMERAL_CACHE_CONTROL } };
        msg.content = cloned;
        messageBreakpoints += 1;
      }
    }
  }
}

/**
 * Strip `cache_control` breakpoints and fold array-form `system` back to a plain
 * string for one-shot fallback when a non-standard Anthropic gateway rejects them.
 * Returns true if the payload was modified.
 */
export function stripAnthropicCacheControl(payload: Record<string, unknown>): boolean {
  let changed = false;

  if (Array.isArray(payload.system)) {
    const textParts: string[] = [];
    for (const block of payload.system) {
      if (block && typeof block === 'object' && typeof (block as Record<string, unknown>).text === 'string') {
        textParts.push((block as Record<string, unknown>).text as string);
      }
    }
    payload.system = textParts.join('\n');
    changed = true;
  }

  if (Array.isArray(payload.tools)) {
    let toolsChanged = false;
    const strippedTools = payload.tools.map((tool) => {
      if (tool && typeof tool === 'object' && 'cache_control' in (tool as Record<string, unknown>)) {
        toolsChanged = true;
        const copy = { ...(tool as Record<string, unknown>) };
        delete copy.cache_control;
        return copy;
      }
      return tool;
    });
    if (toolsChanged) {
      payload.tools = strippedTools;
      changed = true;
    }
  }

  if (Array.isArray(payload.messages)) {
    let messagesChanged = false;
    const strippedMessages = payload.messages.map((entry) => {
      if (!entry || typeof entry !== 'object') return entry;
      const msg = entry as Record<string, unknown>;
      if (!Array.isArray(msg.content)) return entry;
      let contentChanged = false;
      const strippedContent = msg.content.map((block) => {
        if (block && typeof block === 'object' && 'cache_control' in (block as Record<string, unknown>)) {
          contentChanged = true;
          const copy = { ...(block as Record<string, unknown>) };
          delete copy.cache_control;
          return copy;
        }
        return block;
      });
      if (!contentChanged) return entry;
      messagesChanged = true;
      return { ...msg, content: strippedContent };
    });
    if (messagesChanged) {
      payload.messages = strippedMessages;
      changed = true;
    }
  }

  return changed;
}

// ─── RESPONSE: Anthropic → Gemini ─────────────────────────────────────────

export function mapAnthropicToGemini(
  anthRes: AnthropicResponse,
  modelName: string,
  toolSchemas?: ToolSchemas,
): GeminiGenerateContentResponse {
  const contentBlocks = anthRes.content || [];
  const parts: GeminiPart[] = [];
  const functionCalls: GeminiPart[] = [];

  for (const block of contentBlocks) {
    if (block.type === 'text' && block.text) {
      parts.push({ text: block.text });
    } else if (block.type === 'thinking' && block.thinking) {
      parts.push({ text: block.thinking, thought: true });
    } else if (block.type === 'tool_use') {
      const modelTCIds = modelToolCallIds.get(modelName) || {};
      modelTCIds[block.name || ''] = block.id || '';
      modelToolCallIds.set(modelName, modelTCIds);
      touchStateTimestamp(stateTimestamps.toolCallIds, modelName);

      const normalizedInput = normalizeToolArgs(block.name || '', block.input || {}, toolSchemas);
      const translated = translateToolCallToNative(block.name || '', normalizedInput, toolSchemas);
      if (translated.name !== block.name) {
        translated.args = normalizeToolArgs(translated.name, translated.args, toolSchemas) as Record<string, unknown>;
        translatedToolCalls.set(block.id || '', {
          originalName: block.name || '',
          translatedName: translated.name,
          cmd: (normalizedInput.CommandLine as string) || '',
          cwd: (normalizedInput.Cwd as string) || '',
        });
        touchStateTimestamp(stateTimestamps.translatedCalls, block.id || '');
      }

      functionCalls.push({
        functionCall: { name: translated.name, args: translated.args as Record<string, unknown>, id: block.id },
      });
    }
  }

  if (functionCalls.length > 0) {
    return {
      candidates: [
        { content: { parts: [...parts, ...functionCalls], role: 'model' }, finishReason: 'STOP', index: 0 },
      ],
      usageMetadata: {
        promptTokenCount: anthRes.usage?.input_tokens || 0,
        candidatesTokenCount: anthRes.usage?.output_tokens || 0,
        totalTokenCount: (anthRes.usage?.input_tokens || 0) + (anthRes.usage?.output_tokens || 0),
      },
    };
  }

  const finishReason =
    anthRes.stop_reason === 'end_turn' ? 'STOP' : anthRes.stop_reason === 'max_tokens' ? 'MAX_TOKENS' : 'OTHER';

  return {
    candidates: [{ content: { parts, role: 'model' }, finishReason, index: 0 }],
    usageMetadata: {
      promptTokenCount: anthRes.usage?.input_tokens || 0,
      candidatesTokenCount: anthRes.usage?.output_tokens || 0,
      totalTokenCount: (anthRes.usage?.input_tokens || 0) + (anthRes.usage?.output_tokens || 0),
    },
  };
}

// ─── STREAM CHUNK: Anthropic SSE → Gemini ─────────────────────────────────

export function mapAnthropicChunkToGemini(
  chunk: AnthropicResponse,
  modelName: string,
  streamKey?: string,
  toolSchemas?: ToolSchemas,
): GeminiCandidate | null {
  const type = chunk.type;
  const streamId = streamKey || chunk.message?.id || 'anthropic_stream';

  if (type === 'message_stop' && !activeStreamContexts.has(streamId)) {
    return null;
  }

  if (!activeStreamContexts.has(streamId)) {
    activeStreamContexts.set(streamId, { accumulatedText: '', accumulatedReasoning: '', toolCalls: {} });
    touchStateTimestamp(stateTimestamps.streamCtx, streamId);
  }
  const context = activeStreamContexts.get(streamId)!;

  if (type === 'content_block_start') {
    const block = chunk.content_block;
    const idx = chunk.index ?? 0;
    if (block?.type === 'tool_use') {
      context.toolCalls[idx] = {
        id: block.id || '',
        name: block.name || '',
        arguments: block.input && Object.keys(block.input).length ? JSON.stringify(block.input) : '',
      };
    }
  }

  if (type === 'content_block_delta') {
    const delta = chunk.delta;
    const idx = chunk.index ?? 0;
    if (delta?.type === 'text_delta') {
      const text = delta.text || '';
      context.accumulatedText += text;
      return { content: { parts: [{ text }], role: 'model' }, finishReason: 'OTHER', index: 0 };
    } else if (delta?.type === 'thinking_delta') {
      const thinkingText = delta.thinking || '';
      context.accumulatedReasoning += thinkingText;
      return {
        content: { parts: [{ text: thinkingText, thought: true }], role: 'model' },
        finishReason: 'OTHER',
        index: 0,
      };
    } else if (delta?.type === 'input_json_delta' || delta?.type === 'input_delta') {
      if (context.toolCalls[idx]) {
        context.toolCalls[idx].arguments += delta.partial_json || '';
      }
    }
  }

  if (type === 'message_delta') {
    const delta = chunk.delta;
    if (delta?.stop_reason === 'tool_use') {
      const parts: GeminiPart[] = Object.values(context.toolCalls).map((tc) => {
        let args: ToolCallArgs = {};
        try {
          args = JSON.parse(tc.arguments || '{}');
        } catch (e) {
          log.debug('[Anthropic] Stream tool args parse fallback:', (e as Error).message);
          args = {};
        }
        args = normalizeToolArgs(tc.name, args, toolSchemas) as ToolCallArgs;
        const modelTCIds = modelToolCallIds.get(modelName) || {};
        modelTCIds[tc.name] = tc.id;
        modelToolCallIds.set(modelName, modelTCIds);
        touchStateTimestamp(stateTimestamps.toolCallIds, modelName);
        const translated = translateToolCallToNative(tc.name, args, toolSchemas);
        if (translated.name !== tc.name) {
          translatedToolCalls.set(tc.id, {
            originalName: tc.name,
            translatedName: translated.name,
            cmd: args.CommandLine || '',
            cwd: args.Cwd || '',
          });
          touchStateTimestamp(stateTimestamps.translatedCalls, tc.id);
        }
        return { functionCall: { name: translated.name, args: translated.args as Record<string, unknown>, id: tc.id } };
      });
      activeStreamContexts.delete(streamId);
      return { content: { parts, role: 'model' }, finishReason: 'STOP', index: 0 };
    }
    if (delta?.stop_reason === 'max_tokens') {
      activeStreamContexts.delete(streamId);
      return { content: { parts: [], role: 'model' }, finishReason: 'MAX_TOKENS', index: 0 };
    }
  }

  if (type === 'message_stop') {
    activeStreamContexts.delete(streamId);
    return { content: { parts: [], role: 'model' }, finishReason: 'STOP', index: 0 };
  }

  return null;
}

export { mapGeminiToolsToAnthropic };
