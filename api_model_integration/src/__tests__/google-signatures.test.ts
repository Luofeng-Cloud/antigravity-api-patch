import { describe, expect, it } from 'vitest';
import { forceThoughtSignatureSentinel, mapGeminiToGoogle } from '../proxy/translators/google';

describe('mapGeminiToGoogle thought signature sentinel', () => {
  it('stamps the skip sentinel on the first functionCall of model turns replaying unsigned tool calls', () => {
    const body = mapGeminiToGoogle(
      {
        contents: [
          {
            role: 'model',
            parts: [
              { functionCall: { name: 'read_file', args: { Path: 'a' } } },
              { functionCall: { name: 'write_file', args: {} } },
            ],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: {} } }] },
        ],
      },
      'models/gemini-4-argon',
    );
    const modelTurn = body.contents?.[0];
    expect(modelTurn?.parts?.[0].thoughtSignature).toBe('skip_thought_signature_validator');
    expect(modelTurn?.parts?.[1].thoughtSignature).toBeUndefined();
  });

  it('keeps real signatures untouched at translation time', () => {
    const body = mapGeminiToGoogle(
      {
        contents: [
          {
            role: 'model',
            parts: [
              { functionCall: { name: 'read_file', args: {} }, thoughtSignature: 'real-sig' },
              { functionCall: { name: 'write_file', args: {} } },
            ],
          },
        ],
      },
      'models/gemini-4-argon',
    );
    const modelTurn = body.contents?.[0];
    expect(modelTurn?.parts?.[0].thoughtSignature).toBe('real-sig');
    expect(modelTurn?.parts?.[1].thoughtSignature).toBeUndefined();
  });

  it('leaves models outside the Gemini 3/4 and Argon/Carbon families alone', () => {
    const body = mapGeminiToGoogle(
      {
        contents: [{ role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] }],
      },
      'models/test-model',
    );
    expect(body.contents?.[0].parts?.[0].thoughtSignature).toBeUndefined();
  });

  it('recognizes shorthand carbon-*, argon-*, and hydrogen-* model names for thinkingLevel and signature sentinel', () => {
    for (const modelName of ['models/carbon-high', 'models/argon-high', 'models/hydrogen-high']) {
      const body = mapGeminiToGoogle(
        {
          generationConfig: { thinkingConfig: { thinkingBudget: 32768 } } as Record<string, unknown>,
          contents: [{ role: 'model', parts: [{ functionCall: { name: 'read_file', args: {} } }] }],
        },
        modelName,
      );
      expect((body.generationConfig as { thinkingConfig?: unknown } | undefined)?.thinkingConfig).toEqual({
        thinkingLevel: 'high',
      });
      expect(body.contents?.[0].parts?.[0].thoughtSignature).toBe('skip_thought_signature_validator');
    }
  });
});

describe('forceThoughtSignatureSentinel', () => {
  it('strips stale signatures, cleans orphaned thought: true flags, and stamps the skip sentinel on each model turn', () => {
    const payload: Record<string, unknown> = {
      contents: [
        {
          role: 'model',
          parts: [
            { text: '', thought: true, thoughtSignature: 'stale-empty-thought' },
            { functionCall: { name: 'read_file', args: {} }, thoughtSignature: 'stale-1' },
            { text: 'thinking', thought: true, thought_signature: 'stale-2' },
            { functionCall: { name: 'write_file', args: {} }, thoughtSignature: 'stale-3' },
          ],
        },
        {
          role: 'user',
          parts: [{ functionResponse: { name: 'read_file', response: {} }, thoughtSignature: 'stale-4' }],
        },
        {
          role: 'model',
          parts: [{ functionCall: { name: 'list_dir', args: {} }, thought_signature: 'stale-5' }],
        },
        {
          role: 'model',
          parts: [{ text: '   ', thought: true }],
        },
      ],
    };
    expect(forceThoughtSignatureSentinel(payload)).toBe(true);
    const contents = payload.contents as { role?: string; parts: Record<string, unknown>[] }[];
    const [first, userTurn, second, emptyThoughtTurn] = contents;
    // Empty thought part was dropped; first functionCall part carries the sentinel;
    // non-empty thought text kept its text but dropped `thought: true` and stale signatures.
    expect(first.parts).toHaveLength(3);
    expect(first.parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
    expect(first.parts[1].text).toBe('thinking');
    expect(first.parts[1].thought).toBeUndefined();
    expect(first.parts[1].thoughtSignature).toBeUndefined();
    expect(first.parts[1].thought_signature).toBeUndefined();
    expect(first.parts[2].thoughtSignature).toBeUndefined();
    expect(userTurn.parts[0].thoughtSignature).toBeUndefined();
    expect(second.parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
    expect(second.parts[0].thought_signature).toBeUndefined();
    // Model turn whose only part was an empty thought block falls back to placeholder text.
    expect(emptyThoughtTurn.parts).toEqual([{ text: '...' }]);
    // Rewriting again leaves the canonical shape unchanged.
    const snapshot = JSON.stringify(payload);
    forceThoughtSignatureSentinel(payload);
    expect(JSON.stringify(payload)).toBe(snapshot);
  });

  it('rewrites the Cloud Code { request } envelope without touching the wrapper', () => {
    const payload: Record<string, unknown> = {
      model: 'gemini-4-argon',
      project: 'p',
      request: {
        contents: [
          {
            role: 'model',
            parts: [{ functionCall: { name: 'read_file', args: {} }, thoughtSignature: 'stale-1' }],
          },
        ],
      },
    };
    expect(forceThoughtSignatureSentinel(payload)).toBe(true);
    const request = payload.request as { contents: { parts: Record<string, unknown>[] }[] };
    expect(request.contents[0].parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
    expect(request.contents[0].parts[0].thought_signature).toBeUndefined();
    expect(payload.model).toBe('gemini-4-argon');
    expect(payload.project).toBe('p');
  });

  it('reports false when no replayed signatures or tool turns exist', () => {
    const payload: Record<string, unknown> = { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] };
    expect(forceThoughtSignatureSentinel(payload)).toBe(false);
    const contents = payload.contents as { parts: Record<string, unknown>[] }[];
    expect(contents[0].parts[0].thoughtSignature).toBeUndefined();
  });

  it('stamps the skip sentinel across newer Gemini level families like gemini-3.5-pro', () => {
    const body = mapGeminiToGoogle(
      {
        contents: [{ role: 'model', parts: [{ functionCall: { name: 'read_file', args: { Path: 'a' } } }] }],
      },
      'models/gemini-3.5-pro-preview',
    );
    expect(body.contents?.[0].parts?.[0].thoughtSignature).toBe('skip_thought_signature_validator');
  });

  it('returns false from forceThoughtSignatureSentinel when parts already match the canonical sentinel shape', () => {
    const canonical: Record<string, unknown> = {
      contents: [
        {
          role: 'model',
          parts: [{ functionCall: { name: 'read_file', args: {} }, thoughtSignature: 'skip_thought_signature_validator' }],
        },
      ],
    };
    expect(forceThoughtSignatureSentinel(canonical)).toBe(false);

    const extraSecondSentinel: Record<string, unknown> = {
      contents: [
        {
          role: 'model',
          parts: [
            { functionCall: { name: 'read_file', args: {} }, thoughtSignature: 'skip_thought_signature_validator' },
            { functionCall: { name: 'write_file', args: {} }, thoughtSignature: 'skip_thought_signature_validator' },
          ],
        },
      ],
    };
    expect(forceThoughtSignatureSentinel(extraSecondSentinel)).toBe(true);
    const parts = (extraSecondSentinel.contents as { parts: Record<string, unknown>[] }[])[0].parts;
    expect(parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
    expect(parts[1].thoughtSignature).toBeUndefined();
  });
});
