/**
 * OpenAI Responses API adapter.
 *
 * The Hermes custom-model pipeline already translates Gemini <-> OpenAI Chat
 * Completions. Responses uses a different request shape and a different SSE
 * event vocabulary, so this module converts into/out of the Chat Completions
 * shape and reuses the mature OpenAI translator for tools, reasoning and
 * stream state.
 */
import { mapGeminiToOpenAI, mapOpenAIChunkToGemini, mapOpenAIToGemini } from './openai';
import type { ToolSchemas } from './utils';

type ChatContentPart = {
  type?: string;
  text?: string;
  image_url?: { url?: string };
};

type ChatToolCall = {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: string };
};

type ChatMessage = {
  role?: string;
  content?: string | ChatContentPart[] | null;
  tool_calls?: ChatToolCall[];
  tool_call_id?: string;
  reasoning_content?: string;
};

type ChatTool = {
  type?: string;
  function?: { name?: string; description?: string; parameters?: unknown };
};

type ChatPayload = {
  model?: string;
  messages?: ChatMessage[];
  max_tokens?: number;
  max_completion_tokens?: number;
  temperature?: number;
  tools?: ChatTool[];
  stream?: boolean;
};

type ResponsesUsage = {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  input_tokens_details?: { cached_tokens?: number };
};

type ResponsesOutputItem = {
  type?: string;
  id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  content?: Array<{ type?: string; text?: string; refusal?: string }>;
  summary?: Array<{ type?: string; text?: string }>;
};

type ResponsesResponse = {
  id?: string;
  status?: string;
  output?: ResponsesOutputItem[];
  usage?: ResponsesUsage;
  incomplete_details?: { reason?: string };
  error?: { message?: string };
};

type ResponsesEvent = Record<string, unknown> & {
  type?: string;
  delta?: string;
  arguments?: string;
  output_index?: number;
  item?: ResponsesOutputItem;
  response?: ResponsesResponse;
  error?: { message?: string };
};

interface ResponsesStreamState {
  emittedText: boolean;
  emittedReasoning: boolean;
  seenToolIndexes: Set<number>;
  seenToolCallIds: Set<string>;
  callIdToIndex: Map<string, number>;
  streamedArgIndexes: Set<number>;
}

const responsesStreamStates = new Map<string, ResponsesStreamState>();

function getResponsesStreamState(key: string): ResponsesStreamState {
  let state = responsesStreamStates.get(key);
  if (!state) {
    while (responsesStreamStates.size >= 1024) {
      const oldest = responsesStreamStates.keys().next().value;
      if (oldest === undefined) break;
      responsesStreamStates.delete(oldest);
    }
    state = {
      emittedText: false,
      emittedReasoning: false,
      seenToolIndexes: new Set(),
      seenToolCallIds: new Set(),
      callIdToIndex: new Map(),
      streamedArgIndexes: new Set(),
    };
    responsesStreamStates.set(key, state);
  }
  return state;
}

function recordSeenToolCall(state: ResponsesStreamState, outputIndex: number, item?: ResponsesOutputItem): void {
  state.seenToolIndexes.add(outputIndex);
  const callId = item?.call_id || item?.id || '';
  if (callId) {
    state.seenToolCallIds.add(callId);
    if (!state.callIdToIndex.has(callId)) state.callIdToIndex.set(callId, outputIndex);
  }
}

function extractResponsesMessageText(content?: Array<{ type?: string; text?: string; refusal?: string }>): string {
  const parts: string[] = [];
  for (const part of content || []) {
    if (part?.type === 'output_text' && typeof part.text === 'string' && part.text) {
      parts.push(part.text);
    } else if (part?.type === 'refusal') {
      const refusalText = typeof part.refusal === 'string' ? part.refusal : typeof part.text === 'string' ? part.text : '';
      if (refusalText) parts.push(refusalText);
    }
  }
  return parts.join('');
}

function extractResponsesReasoningText(item: ResponsesOutputItem): string {
  const parts: string[] = [];
  for (const part of item.summary || []) {
    if (typeof part?.text === 'string' && part.text) parts.push(part.text);
  }
  for (const part of item.content || []) {
    if (typeof part?.text === 'string' && part.text) parts.push(part.text);
  }
  return parts.join('');
}

function textOf(content: ChatMessage['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content.map((part) => (part && typeof part.text === 'string' ? part.text : '')).join('');
}

function inputContent(content: ChatMessage['content']): Array<Record<string, unknown>> {
  if (typeof content === 'string') return content ? [{ type: 'input_text', text: content }] : [];
  if (!Array.isArray(content)) return [];
  const out: Array<Record<string, unknown>> = [];
  for (const part of content) {
    if (!part) continue;
    if (part.type === 'image_url') {
      const url = part.image_url?.url;
      if (url) out.push({ type: 'input_image', image_url: url });
      continue;
    }
    if (typeof part.text === 'string' && part.text) {
      out.push({ type: 'input_text', text: part.text });
    }
  }
  return out;
}

function chatToResponses(chat: ChatPayload): Record<string, unknown> {
  const input: Array<Record<string, unknown>> = [];
  const instructions: string[] = [];

  for (const message of chat.messages || []) {
    const role = message.role || 'user';
    if (role === 'system' || role === 'developer') {
      const text = textOf(message.content);
      if (text) instructions.push(text);
      continue;
    }
    if (role === 'tool') {
      input.push({
        type: 'function_call_output',
        call_id: message.tool_call_id || '',
        output: textOf(message.content),
      });
      continue;
    }
    if (role === 'assistant') {
      const text = textOf(message.content);
      if (text) {
        input.push({
          role: 'assistant',
          content: [{ type: 'output_text', text }],
        });
      }
      for (const call of message.tool_calls || []) {
        input.push({
          type: 'function_call',
          call_id: call.id || '',
          name: call.function?.name || '',
          arguments: call.function?.arguments || '{}',
        });
      }
      continue;
    }
    const content = inputContent(message.content);
    if (content.length) input.push({ role: 'user', content });
  }

  const payload: Record<string, unknown> = {
    model: chat.model,
    input,
  };
  if (instructions.length) payload.instructions = instructions.join('\n\n');
  if (Array.isArray(chat.tools) && chat.tools.length) {
    payload.tools = chat.tools
      .filter((tool) => tool?.function?.name)
      .map((tool) => ({
        type: 'function',
        name: tool.function?.name,
        description: tool.function?.description || '',
        parameters: tool.function?.parameters || { type: 'object', properties: {} },
      }));
  }
  const maxOutput = chat.max_completion_tokens ?? chat.max_tokens;
  if (typeof maxOutput === 'number' && maxOutput > 0) payload.max_output_tokens = maxOutput;
  if (typeof chat.temperature === 'number') payload.temperature = chat.temperature;
  if (chat.stream !== undefined) payload.stream = chat.stream;
  return payload;
}

function responsesOutputToChat(response: ResponsesResponse): Record<string, unknown> {
  const output = Array.isArray(response.output) ? response.output : [];
  const textParts: string[] = [];
  const reasoningParts: string[] = [];
  const toolCalls: Array<Record<string, unknown>> = [];

  for (const item of output) {
    if (!item || typeof item !== 'object') continue;
    if (item.type === 'message') {
      const msgText = extractResponsesMessageText(item.content);
      if (msgText) textParts.push(msgText);
      continue;
    }
    if (item.type === 'reasoning') {
      const reasonText = extractResponsesReasoningText(item);
      if (reasonText) reasoningParts.push(reasonText);
      continue;
    }
    if (item.type === 'function_call') {
      toolCalls.push({
        id: item.call_id || item.id || '',
        type: 'function',
        function: {
          name: item.name || '',
          arguments: item.arguments || '{}',
        },
      });
    }
  }

  const usage: ResponsesUsage = response.usage || {};
  const promptTokens = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
  const completionTokens = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
  const totalTokens = typeof usage.total_tokens === 'number' ? usage.total_tokens : promptTokens + completionTokens;
  const cachedTokens =
    typeof usage.input_tokens_details?.cached_tokens === 'number'
      ? usage.input_tokens_details.cached_tokens
      : undefined;

  const finishReason = toolCalls.length
    ? 'tool_calls'
    : response.incomplete_details?.reason === 'max_output_tokens'
      ? 'length'
      : response.incomplete_details?.reason === 'content_filter'
        ? 'content_filter'
        : 'stop';

  return {
    id: response.id || 'responses',
    object: 'chat.completion',
    model: '',
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: textParts.length ? textParts.join('') : toolCalls.length ? null : '',
          ...(reasoningParts.length ? { reasoning_content: reasoningParts.join('') } : {}),
          ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: finishReason,
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: totalTokens,
      ...(cachedTokens !== undefined ? { prompt_tokens_details: { cached_tokens: cachedTokens } } : {}),
    },
  };
}

function responsesEventToChatChunk(event: ResponsesEvent, streamKey?: string): Record<string, unknown> | null {
  const type = event.type;
  const stateKey = streamKey || event.response?.id || 'default_responses_stream';
  const state = getResponsesStreamState(stateKey);

  if ((type === 'response.output_text.delta' || type === 'response.refusal.delta') && typeof event.delta === 'string') {
    if (event.delta) state.emittedText = true;
    return {
      id: event.response?.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: event.delta }, finish_reason: null }],
    };
  }
  if (
    (type === 'response.reasoning_summary_text.delta' || type === 'response.reasoning_text.delta') &&
    typeof event.delta === 'string'
  ) {
    if (event.delta) state.emittedReasoning = true;
    return {
      id: event.response?.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { reasoning_content: event.delta }, finish_reason: null }],
    };
  }
  if (type === 'response.output_item.added' && event.item?.type === 'function_call') {
    const item = event.item;
    const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
    recordSeenToolCall(state, outputIndex, item);
    const initialArgs = typeof item.arguments === 'string' && item.arguments.length > 0 ? item.arguments : '';
    if (initialArgs) state.streamedArgIndexes.add(outputIndex);
    return {
      id: event.response?.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: outputIndex,
                id: item.call_id || item.id || '',
                type: 'function',
                function: { name: item.name || '', arguments: initialArgs },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
  }
  if (type === 'response.function_call_arguments.delta' && typeof event.delta === 'string') {
    const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
    if (event.delta) state.streamedArgIndexes.add(outputIndex);
    return {
      id: event.response?.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: outputIndex,
                function: { arguments: event.delta },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
  }
  if (type === 'response.function_call_arguments.done' && typeof event.arguments === 'string') {
    const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
    if (state.streamedArgIndexes.has(outputIndex)) return null;
    state.streamedArgIndexes.add(outputIndex);
    return {
      id: event.response?.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: outputIndex,
                function: { arguments: event.arguments },
              },
            ],
          },
          finish_reason: null,
        },
      ],
    };
  }
  if (type === 'response.output_item.done' && event.item) {
    const item = event.item;
    const outputIndex = typeof event.output_index === 'number' ? event.output_index : 0;
    if (item.type === 'function_call') {
      const hasLateArgs = typeof item.arguments === 'string' && item.arguments.length > 0;
      const callId = item.call_id || item.id || '';
      const resolvedIndex = (callId ? state.callIdToIndex.get(callId) : undefined) ?? outputIndex;
      const alreadySeen = state.seenToolIndexes.has(resolvedIndex) || (Boolean(callId) && state.seenToolCallIds.has(callId));
      if (!alreadySeen) {
        recordSeenToolCall(state, resolvedIndex, item);
        if (hasLateArgs) state.streamedArgIndexes.add(resolvedIndex);
        return {
          id: event.response?.id || 'responses',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: resolvedIndex,
                    id: callId,
                    type: 'function',
                    function: { name: item.name || '', arguments: item.arguments || '' },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        };
      }
      if (callId) {
        state.seenToolCallIds.add(callId);
        if (!state.callIdToIndex.has(callId)) state.callIdToIndex.set(callId, resolvedIndex);
      }
      if (hasLateArgs && !state.streamedArgIndexes.has(resolvedIndex)) {
        state.streamedArgIndexes.add(resolvedIndex);
        return {
          id: event.response?.id || 'responses',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [
                  {
                    index: resolvedIndex,
                    function: { arguments: item.arguments },
                  },
                ],
              },
              finish_reason: null,
            },
          ],
        };
      }
      return null;
    }
    if (item.type === 'reasoning' && !state.emittedReasoning) {
      const reasonText = extractResponsesReasoningText(item);
      if (reasonText) {
        state.emittedReasoning = true;
        return {
          id: event.response?.id || 'responses',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { reasoning_content: reasonText }, finish_reason: null }],
        };
      }
    }
    if (item.type === 'message' && !state.emittedText) {
      const text = extractResponsesMessageText(item.content);
      if (text) {
        state.emittedText = true;
        return {
          id: event.response?.id || 'responses',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
        };
      }
    }
    return null;
  }
  if (type === 'response.completed' || type === 'response.incomplete') {
    responsesStreamStates.delete(stateKey);
    const response = event.response || {};
    const output = Array.isArray(response.output) ? response.output : [];
    const usage: ResponsesUsage = response.usage || {};
    const promptTokens = typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
    const completionTokens = typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
    if (type === 'response.incomplete' && output.length === 0 && promptTokens === 0 && completionTokens === 0) {
      const reason = response.incomplete_details?.reason || 'incomplete';
      throw new Error(`Responses upstream terminated before generating output (reason: ${reason}).`);
    }

    const fallbackTextParts: string[] = [];
    const fallbackReasoningParts: string[] = [];
    const fallbackToolCalls: Array<Record<string, unknown>> = [];
    let nextFallbackIndex = Math.max(0, ...state.seenToolIndexes) + (state.seenToolIndexes.size ? 1 : 0);
    for (let i = 0; i < output.length; i++) {
      const item = output[i];
      if (!item || typeof item !== 'object') continue;
      if (item.type === 'message' && !state.emittedText) {
        const msgText = extractResponsesMessageText(item.content);
        if (msgText) fallbackTextParts.push(msgText);
      } else if (item.type === 'reasoning' && !state.emittedReasoning) {
        const reasonText = extractResponsesReasoningText(item);
        if (reasonText) fallbackReasoningParts.push(reasonText);
      } else if (item.type === 'function_call') {
        const callId = item.call_id || item.id || '';
        // Deduplicate by call_id when present (falling back to output_index only when call_id
        // is absent), so omitting reasoning items from final `response.output` neither duplicates
        // an already-streamed tool call nor drops an unstreamed fallback tool call whose array
        // index happens to collide with an earlier streamed output_index.
        if (callId ? state.seenToolCallIds.has(callId) : state.seenToolIndexes.has(i)) {
          const existingIdx = callId ? state.callIdToIndex.get(callId) : i;
          if (
            existingIdx !== undefined &&
            !state.streamedArgIndexes.has(existingIdx) &&
            typeof item.arguments === 'string' &&
            item.arguments.length > 0
          ) {
            state.streamedArgIndexes.add(existingIdx);
            fallbackToolCalls.push({
              index: existingIdx,
              function: { arguments: item.arguments },
            });
          }
          continue;
        }
        const assignedIndex = state.seenToolIndexes.has(i) ? nextFallbackIndex++ : i;
        recordSeenToolCall(state, assignedIndex, item);
        fallbackToolCalls.push({
          index: assignedIndex,
          id: callId,
          type: 'function',
          function: { name: item.name || '', arguments: item.arguments || '{}' },
        });
      }
    }
    const delta: Record<string, unknown> = {};
    if (fallbackReasoningParts.length) delta.reasoning_content = fallbackReasoningParts.join('');
    if (fallbackTextParts.length) delta.content = fallbackTextParts.join('');
    if (fallbackToolCalls.length) delta.tool_calls = fallbackToolCalls;

    const hasToolCalls = output.some((item) => item?.type === 'function_call') || state.seenToolIndexes.size > 0;
    const finishReason = hasToolCalls
      ? 'tool_calls'
      : response.incomplete_details?.reason === 'max_output_tokens'
        ? 'length'
        : response.incomplete_details?.reason === 'content_filter'
          ? 'content_filter'
          : 'stop';
    return {
      id: response.id || 'responses',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta, finish_reason: finishReason }],
      usage: {
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
        total_tokens: typeof usage.total_tokens === 'number' ? usage.total_tokens : promptTokens + completionTokens,
        ...(typeof usage.input_tokens_details?.cached_tokens === 'number'
          ? { prompt_tokens_details: { cached_tokens: usage.input_tokens_details.cached_tokens } }
          : {}),
      },
    };
  }
  if (type === 'response.failed' || type === 'error') {
    responsesStreamStates.delete(stateKey);
    const message = event.error?.message || event.response?.error?.message || 'Responses upstream failed';
    throw new Error(message);
  }
  return null;
}

export function mapGeminiToResponses(body: unknown, modelName: string, stateKey?: string): Record<string, unknown> {
  const chat = mapGeminiToOpenAI(body as never, modelName, stateKey) as ChatPayload;
  return chatToResponses(chat);
}

export function mapResponsesToGemini(response: unknown, modelName: string, toolSchemas?: ToolSchemas): unknown {
  const chat = responsesOutputToChat((response || {}) as ResponsesResponse);
  const mapped = mapOpenAIToGemini(chat as never, modelName, toolSchemas) as unknown as Record<string, unknown>;
  const usage = chat.usage as { prompt_tokens_details?: { cached_tokens?: number } } | undefined;
  const cached = usage?.prompt_tokens_details?.cached_tokens;
  if (typeof cached === 'number' && mapped.usageMetadata && typeof mapped.usageMetadata === 'object') {
    mapped.usageMetadata = {
      ...(mapped.usageMetadata as Record<string, unknown>),
      cachedContentTokenCount: cached,
    };
  }
  return mapped;
}

export function mapResponsesChunkToGemini(
  event: unknown,
  modelName: string,
  streamKey?: string,
  toolSchemas?: ToolSchemas,
): unknown {
  const chunk = responsesEventToChatChunk((event || {}) as ResponsesEvent, streamKey);
  if (!chunk) return null;
  return mapOpenAIChunkToGemini(chunk as never, modelName, streamKey, toolSchemas);
}
