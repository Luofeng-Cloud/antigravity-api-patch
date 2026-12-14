/** Unit tests for the OpenAI Responses API adapter. */
import { describe, it, expect, beforeEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as shared from '../proxy/shared';
import { applyRequestOptions } from '../proxy/requestOptions';
import { loadHermesModels } from '../hermes/configLoader';
import { saveCustomProvider, saveProviderCredentials } from '../hermes/configWriter';
import { mapGeminiToResponses, mapResponsesChunkToGemini, mapResponsesToGemini } from '../proxy/translators/responses';

beforeEach(() => {
  shared.modelToolCallIds.clear();
  shared.modelReasoningContent.clear();
  shared.activeStreamContexts.clear();
  shared.translatedToolCalls.clear();
  shared.stateTimestamps.toolCallIds.clear();
  shared.stateTimestamps.reasoning.clear();
  shared.stateTimestamps.streamCtx.clear();
  shared.stateTimestamps.translatedCalls.clear();
});

describe('mapGeminiToResponses', () => {
  it('maps system instructions, user content, tools and output budget', () => {
    const result = mapGeminiToResponses(
      {
        systemInstruction: { parts: [{ text: 'You are helpful.' }] },
        contents: [{ role: 'user', parts: [{ text: 'Hello' }] }],
        tools: [
          {
            functionDeclarations: [
              {
                name: 'read_file',
                description: 'Read a file',
                parameters: { type: 'object', properties: { path: { type: 'string' } } },
              },
            ],
          },
        ],
        generationConfig: { maxOutputTokens: 1234, temperature: 0.3 },
      },
      'gpt-test',
    );

    expect(result.instructions).toBe('You are helpful.');
    expect(result.input).toEqual([{ role: 'user', content: [{ type: 'input_text', text: 'Hello' }] }]);
    expect(result.tools).toEqual([
      {
        type: 'function',
        name: 'read_file',
        description: 'Read a file',
        parameters: { type: 'object', properties: { path: { type: 'string' } } },
      },
    ]);
    expect(result.max_output_tokens).toBe(1234);
    expect(result.temperature).toBe(0.3);
  });

  it('maps assistant tool calls and tool outputs to Responses input items', () => {
    const result = mapGeminiToResponses(
      {
        contents: [
          {
            role: 'model',
            parts: [{ functionCall: { name: 'read_file', args: { path: 'a.txt' }, id: 'call_1' } }],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { result: 'ok' } } }] },
        ],
      },
      'gpt-test',
    );

    expect(result.input).toEqual([
      { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
      { type: 'function_call_output', call_id: 'call_1', output: '{"result":"ok"}' },
    ]);
  });
});

describe('mapResponsesToGemini', () => {
  it('maps output text, tool calls, finish reason and cached usage', () => {
    const result = mapResponsesToGemini(
      {
        id: 'resp_1',
        status: 'completed',
        output: [
          { type: 'message', content: [{ type: 'output_text', text: 'done' }] },
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
        ],
        usage: {
          input_tokens: 100,
          output_tokens: 20,
          total_tokens: 120,
          input_tokens_details: { cached_tokens: 64 },
        },
      },
      'state-1',
    ) as {
      candidates: Array<{ content: { parts: Array<Record<string, unknown>> }; finishReason: string }>;
      usageMetadata: Record<string, unknown>;
    };

    expect(result.candidates[0].content.parts).toEqual([
      { text: 'done' },
      expect.objectContaining({ functionCall: expect.objectContaining({ name: 'read_file', id: 'call_1' }) }),
    ]);
    expect(result.candidates[0].finishReason).toBe('STOP');
    expect(result.usageMetadata).toMatchObject({
      promptTokenCount: 100,
      candidatesTokenCount: 20,
      totalTokenCount: 120,
      cachedContentTokenCount: 64,
    });
  });
});

describe('mapResponsesChunkToGemini', () => {
  it('maps text, reasoning, tool arguments and terminal finish without duplicating shifted output indices', () => {
    const text: string[] = [];
    const thoughts: string[] = [];
    let finish: string | undefined;
    const calls: Array<{ name?: string; id?: string }> = [];

    const observe = (event: unknown) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-1', 'stream-1') as {
        content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: { name?: string; id?: string } }> };
        finishReason?: string;
      } | null;
      if (!mapped) return;
      for (const part of mapped.content?.parts || []) {
        if (part.functionCall?.name) calls.push(part.functionCall);
        else if (part.thought) thoughts.push(part.text || '');
        else text.push(part.text || '');
      }
      if (mapped.finishReason) finish = mapped.finishReason;
    };

    observe({ type: 'response.reasoning_summary_text.delta', delta: 'think' });
    observe({ type: 'response.output_text.delta', delta: 'he' });
    observe({ type: 'response.output_text.delta', delta: 'llo' });
    // Streaming emits tool call at output_index: 1 (e.g. after reasoning at index 0),
    // while final response.output places the same call_1 at index 0.
    observe({
      type: 'response.output_item.added',
      output_index: 1,
      item: { type: 'function_call', call_id: 'call_1', name: 'read_file' },
    });
    observe({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"path":"a' });
    observe({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '.txt"}' });
    observe({
      type: 'response.completed',
      response: {
        id: 'resp_1',
        status: 'completed',
        output: [{ type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' }],
        usage: {
          input_tokens: 50,
          output_tokens: 5,
          total_tokens: 55,
          input_tokens_details: { cached_tokens: 40 },
        },
      },
    });

    expect(text.join('')).toBe('hello');
    expect(thoughts.join('')).toBe('think');
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toBe('read_file');
    expect(calls[0].id).toBe('call_1');
    expect(finish).toBe('STOP');
  });

  it('handles function_call_arguments.done and output_item.done without duplicating delta arguments', () => {
    const calls: unknown[] = [];
    const observe = (event: unknown, key: string) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-done', key) as {
        content?: { parts?: Array<{ functionCall?: unknown }> };
      } | null;
      for (const part of mapped?.content?.parts || []) {
        if (part.functionCall) calls.push(part.functionCall);
      }
    };

    observe(
      {
        type: 'response.output_item.added',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_done', name: 'read_file' },
      },
      'stream-late-args',
    );
    observe(
      { type: 'response.function_call_arguments.done', output_index: 0, arguments: '{"path":"late.txt"}' },
      'stream-late-args',
    );
    observe(
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_done', name: 'read_file', arguments: '{"path":"late.txt"}' },
      },
      'stream-late-args',
    );
    observe(
      {
        type: 'response.completed',
        response: { id: 'resp_done', status: 'completed', output: [{ type: 'function_call', call_id: 'c_done' }] },
      },
      'stream-late-args',
    );
    expect(calls).toEqual([{ name: 'read_file', args: { AbsolutePath: 'late.txt' }, id: 'c_done' }]);

    calls.length = 0;
    observe(
      {
        type: 'response.output_item.done',
        output_index: 0,
        item: { type: 'function_call', call_id: 'c_only_done', name: 'list_dir', arguments: '{"path":"."}' },
      },
      'stream-only-done',
    );
    observe(
      { type: 'response.completed', response: { id: 'resp_only_done', status: 'completed', output: [] } },
      'stream-only-done',
    );
    expect(calls).toEqual([{ name: 'list_dir', args: { DirectoryPath: '.' }, id: 'c_only_done' }]);
  });

  it('throws on zero-usage empty response.incomplete instead of masking pre-flight rejection as MAX_TOKENS', () => {
    expect(() =>
      mapResponsesChunkToGemini(
        {
          type: 'response.incomplete',
          response: {
            id: 'resp_reject',
            status: 'incomplete',
            incomplete_details: { reason: 'max_output_tokens' },
            output: [],
            usage: { input_tokens: 0, output_tokens: 0 },
          },
        },
        'state-incomplete',
        'stream-incomplete',
      ),
    ).toThrow(/before generating output/i);
  });

  it('falls back to response.completed output when no deltas were emitted', () => {
    const mapped = mapResponsesChunkToGemini(
      {
        type: 'response.completed',
        response: {
          id: 'resp_nodelta',
          status: 'completed',
          output: [{ type: 'message', content: [{ type: 'output_text', text: 'Direct completed text' }] }],
          usage: { input_tokens: 10, output_tokens: 4 },
        },
      },
      'state-nodelta',
      'stream-nodelta',
    ) as { content?: { parts?: Array<{ text?: string }> }; finishReason?: string };

    expect(mapped.content?.parts).toEqual([{ text: 'Direct completed text' }]);
    expect(mapped.finishReason).toBe('STOP');
  });

  it('preserves an unstreamed fallback tool call whose final output index collides with a streamed output_index', () => {
    const calls: Array<{ name?: string; id?: string }> = [];
    const observe = (event: unknown) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-collision', 'stream-collision') as {
        content?: { parts?: Array<{ functionCall?: { name?: string; id?: string } }> };
      } | null;
      for (const part of mapped?.content?.parts || []) {
        if (part.functionCall?.name) calls.push(part.functionCall);
      }
    };

    // Streaming emits call_1 at output_index 1 (e.g. after a reasoning item at index 0).
    observe({
      type: 'response.output_item.added',
      output_index: 1,
      item: { type: 'function_call', call_id: 'call_1', name: 'read_file' },
    });
    observe({ type: 'response.function_call_arguments.delta', output_index: 1, delta: '{"path":"a.txt"}' });
    // Final response.output omits reasoning so call_1 shifts to index 0, and an unstreamed call_2 lands at index 1.
    observe({
      type: 'response.completed',
      response: {
        id: 'resp_collision',
        status: 'completed',
        output: [
          { type: 'function_call', call_id: 'call_1', name: 'read_file', arguments: '{"path":"a.txt"}' },
          { type: 'function_call', call_id: 'call_2', name: 'list_dir', arguments: '{"path":"."}' },
        ],
        usage: { input_tokens: 20, output_tokens: 10 },
      },
    });

    expect(calls.map((c) => ({ name: c.name, id: c.id }))).toEqual([
      { name: 'read_file', id: 'call_1' },
      { name: 'list_dir', id: 'call_2' },
    ]);
  });

  it('supports refusal parts/deltas, content_filter SAFETY mapping, non-incremental reasoning, and late completed tool args', () => {
    const nonStream = mapResponsesToGemini(
      {
        id: 'resp_refusal',
        status: 'incomplete',
        incomplete_details: { reason: 'content_filter' },
        output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'Policy blocked' }] }],
        usage: { input_tokens: 5, output_tokens: 2 },
      },
      'state-refusal',
    ) as {
      candidates: Array<{ content: { parts: Array<{ text?: string }> }; finishReason: string }>;
    };
    expect(nonStream.candidates[0].content.parts).toEqual([{ text: 'Policy blocked' }]);
    expect(nonStream.candidates[0].finishReason).toBe('SAFETY');

    const streamTexts: string[] = [];
    const streamThoughts: string[] = [];
    const streamCalls: Array<{ name?: string; args?: unknown; id?: string }> = [];
    let streamFinish: string | undefined;
    const observe = (event: unknown, key: string) => {
      const mapped = mapResponsesChunkToGemini(event, 'state-edge', key) as {
        content?: { parts?: Array<{ text?: string; thought?: boolean; functionCall?: { name?: string; args?: unknown; id?: string } }> };
        finishReason?: string;
      } | null;
      if (!mapped) return;
      for (const part of mapped.content?.parts || []) {
        if (part.functionCall?.name) streamCalls.push(part.functionCall);
        else if (part.thought) streamThoughts.push(part.text || '');
        else if (part.text) streamTexts.push(part.text);
      }
      if (mapped.finishReason) streamFinish = mapped.finishReason;
    };

    observe({ type: 'response.refusal.delta', delta: 'Refused: ' }, 'stream-refusal');
    observe(
      {
        type: 'response.incomplete',
        response: {
          id: 'resp_sref',
          status: 'incomplete',
          incomplete_details: { reason: 'content_filter' },
          output: [{ type: 'reasoning', summary: [{ text: 'checked policy' }] }],
          usage: { input_tokens: 4, output_tokens: 1 },
        },
      },
      'stream-refusal',
    );
    expect(streamTexts.join('')).toBe('Refused: ');
    expect(streamThoughts.join('')).toBe('checked policy');
    expect(streamFinish).toBe('SAFETY');

    // output_item.added without arguments followed directly by response.completed with full arguments
    observe(
      {
        type: 'response.output_item.added',
        output_index: 1,
        item: { type: 'function_call', call_id: 'call_late_completed', name: 'read_file' },
      },
      'stream-late-completed',
    );
    observe(
      {
        type: 'response.completed',
        response: {
          id: 'resp_late_completed',
          status: 'completed',
          output: [
            { type: 'function_call', call_id: 'call_late_completed', name: 'read_file', arguments: '{"path":"z.txt"}' },
          ],
          usage: { input_tokens: 10, output_tokens: 5 },
        },
      },
      'stream-late-completed',
    );
    expect(streamCalls).toEqual([{ name: 'read_file', args: { AbsolutePath: 'z.txt' }, id: 'call_late_completed' }]);
  });
});

describe('Responses request options, config defaults, and writer validation', () => {
  it('applies compaction reasoning effort using Responses schema without leaking generationConfig', () => {
    const payload = applyRequestOptions(
      { model: 'gpt-5.4', input: [], temperature: 0.7 },
      {
        name: 'models/hermes/codex/gpt-5.4',
        displayName: 'gpt-5.4',
        description: '',
        provider: 'openai',
        apiFormat: 'responses',
        apiUrl: 'https://api.openai.com/v1',
        apiKey: 'k',
        externalModelName: 'gpt-5.4',
        compactionReasoningEffort: 'low',
      },
      'responses',
      true,
      'low',
    );
    expect(payload.reasoning).toEqual({ effort: 'low' });
    expect(payload.generationConfig).toBeUndefined();
    expect(payload.temperature).toBeUndefined();

    expect(() =>
      applyRequestOptions(
        { model: 'gpt-5.4', input: [] },
        {
          name: 'models/hermes/codex/gpt-5.4',
          displayName: 'gpt-5.4',
          description: '',
          provider: 'openai',
          apiFormat: 'responses',
          apiUrl: 'https://api.openai.com/v1',
          apiKey: 'k',
          externalModelName: 'gpt-5.4',
          extraBody: { input: 'override' },
        },
        'responses',
        true,
      ),
    ).toThrow(/cannot override input/i);
  });

  it('elevates default maxOutputTokens for responses thinking models and validates apiMode in configWriter', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-resp-cfg-'));
    try {
      fs.writeFileSync(
        path.join(dir, 'hermes_models.yaml'),
        [
          'custom_providers:',
          '  - name: codex-relay',
          '    base_url: https://relay.example.com/v1',
          '    api_mode: codex_responses',
          '    api_key: sk-test-valid-key-123456',
          '    models:',
          '      gpt-5.4:',
          '        supports_thinking: true',
          '',
        ].join('\n'),
        'utf8',
      );
      const snapshot = loadHermesModels(dir);
      expect(snapshot.models[0]?.apiFormat).toBe('responses');
      expect(snapshot.models[0]?.maxOutputTokens).toBe(32768);

      expect(() =>
        saveCustomProvider(dir, {
          name: 'bad-node',
          baseUrl: 'https://relay.example.com/v1',
          apiMode: 'invalid_mode' as never,
        }),
      ).toThrow(/不支持的接口协议模式/);

      expect(() =>
        saveProviderCredentials(dir, {
          scopeKey: 'codex-relay',
          isCustom: true,
          apiMode: 'invalid_mode' as never,
        }),
      ).toThrow(/不支持的接口协议模式/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
