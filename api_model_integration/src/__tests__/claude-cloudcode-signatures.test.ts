import * as nodeCrypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import * as zlib from 'node:zlib';
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as modelIdentity from '../modelIdentity';
import { CloudCodeRouting } from '../proxy/cloudCodeRouting';
import * as customRequest from '../proxy/customRequest';
import { listenProxy } from '../proxy/listen';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as modelCatalog from '../proxy/modelCatalog';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import * as subagentModels from '../proxy/subagentModels';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import {
  classifyCloudCodeSignatureError,
  ensureCloudCodeFunctionCallSignatures,
  rewriteAnthropicThinkingSignatures,
  type ProxyStartOptions,
} from '../proxy';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

describe('ensureCloudCodeFunctionCallSignatures', () => {
  it('leaves native Claude tool-call requests completely untouched without stamping Gemini skip sentinel', () => {
    for (const model of ['claude-sonnet-5-5-medium', 'claude-opus-5-5-high', 'anthropic/claude-4-sonnet', 'fable-high']) {
      const payload = {
        model,
        project: 'p',
        request: {
          contents: [
            { role: 'user', parts: [{ text: 'check skills' }] },
            {
              role: 'model',
              parts: [
                { text: 'checking versions', thought: true, thoughtSignature: 'CAQS3wUK_real_claude_sig' },
                { text: 'Let me check.' },
                { functionCall: { name: 'run_command', args: { CommandLine: 'ls' } } },
              ],
            },
            {
              role: 'user',
              parts: [{ functionResponse: { name: 'run_command', response: { output: 'ok' } } }],
            },
          ],
        },
      };
      const raw = Buffer.from(JSON.stringify(payload), 'utf8');
      const result = ensureCloudCodeFunctionCallSignatures(raw);
      expect(result).toBe(raw);
      expect(result.toString('utf8')).not.toContain('skip_thought_signature_validator');
    }
  });

  it('never stamps Gemini skip sentinel on unsigned historical tool turns when target model is Claude', () => {
    const payload = {
      model: 'claude-sonnet-5-5-high',
      project: 'p',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'earlier mimo turn' }] },
          {
            role: 'model',
            parts: [{ functionCall: { name: 'read_file', args: { Path: 'a.ts' } } }],
          },
          {
            role: 'user',
            parts: [{ functionResponse: { name: 'read_file', response: { content: 'hi' } } }],
          },
        ],
      },
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const result = ensureCloudCodeFunctionCallSignatures(raw);
    expect(result).toBe(raw);
    expect(result.toString('utf8')).not.toContain('skip_thought_signature_validator');
  });

  it('skips stamping when a model turn already carries a thoughtSignature on a thought: true part even if model name is omitted', () => {
    const payload = {
      request: {
        contents: [
          {
            role: 'model',
            parts: [
              { text: 'reasoning', thought: true, thoughtSignature: 'CAQS_sig_on_thought' },
              { functionCall: { name: 'run_command', args: {} } },
            ],
          },
        ],
      },
    };
    const raw = Buffer.from(JSON.stringify(payload), 'utf8');
    const result = ensureCloudCodeFunctionCallSignatures(raw);
    expect(result).toBe(raw);
  });

  it('continues stamping skip_thought_signature_validator on unsigned Gemini tool calls', () => {
    const payload = {
      model: 'gemini-4-neon-high',
      project: 'p',
      request: {
        contents: [
          {
            role: 'model',
            parts: [{ functionCall: { name: 'run_command', args: { CommandLine: 'ls' } } }],
          },
        ],
      },
    };
    const result = ensureCloudCodeFunctionCallSignatures(Buffer.from(JSON.stringify(payload), 'utf8'));
    const parsed = JSON.parse(result.toString('utf8')) as {
      request: { contents: { parts: Record<string, unknown>[] }[] };
    };
    expect(parsed.request.contents[0].parts[0].thoughtSignature).toBe('skip_thought_signature_validator');
  });
});

describe('classifyCloudCodeSignatureError', () => {
  it('routes Anthropic thinking-signature errors (with or without backticks) to anthropic', () => {
    expect(
      classifyCloudCodeSignatureError(
        400,
        '{"type":"error","error":{"type":"invalid_request_error","message":"messages.5.content.0: Invalid `signature` in `thinking` block"}}',
      ),
    ).toBe('anthropic');
    expect(
      classifyCloudCodeSignatureError(400, 'Invalid signature in thinking block at messages.3.content.0'),
    ).toBe('anthropic');
    expect(
      classifyCloudCodeSignatureError(
        400,
        'messages.5.content.0: `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified.',
      ),
    ).toBe('anthropic');
    expect(
      classifyCloudCodeSignatureError(
        400,
        'Expected `thinking` or `redacted_thinking`, but found `tool_use`. To avoid this requirement, disable thinking.',
      ),
    ).toBe('anthropic');
    expect(
      classifyCloudCodeSignatureError(400, 'Error validating signature on redacted_thinking entry'),
    ).toBe('anthropic');
  });

  it('keeps Gemini thought_signature errors on the gemini branch', () => {
    expect(classifyCloudCodeSignatureError(400, '{"error":{"message":"Corrupted thought signature."}}')).toBe(
      'gemini',
    );
    expect(classifyCloudCodeSignatureError(400, '{"error":{"message":"Invalid thought_signature on part"}}')).toBe(
      'gemini',
    );
  });

  it('returns null for content safety, non-400 statuses, and unrelated 400 errors', () => {
    expect(classifyCloudCodeSignatureError(400, 'response was blocked by content safety filters')).toBeNull();
    expect(classifyCloudCodeSignatureError(400, 'Invalid signature on webhook header')).toBeNull();
    expect(classifyCloudCodeSignatureError(400, 'thinking budget must be at least 1024')).toBeNull();
    expect(
      classifyCloudCodeSignatureError(403, 'messages.5.content.0: Invalid `signature` in `thinking` block'),
    ).toBeNull();
    expect(
      classifyCloudCodeSignatureError(429, 'messages.5.content.0: Invalid `signature` in `thinking` block'),
    ).toBeNull();
  });
});

describe('rewriteAnthropicThinkingSignatures', () => {
  it('strips Cloud Code thought parts and residual signatures without writing Gemini sentinel, preserving tools and text', () => {
    const original: Record<string, unknown> = {
      model: 'claude-sonnet-5-5-medium',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true, thinkingBudget: 8192 }, maxOutputTokens: 4096 },
        contents: [
          { role: 'user', parts: [{ text: 'turn 1' }] },
          {
            role: 'model',
            parts: [
              { text: 'foreign gemini thought', thought: true, thoughtSignature: 'gemini-sig-1' },
              { text: 'answer 1' },
              { functionCall: { name: 'read_file', args: { Path: 'x' } }, thoughtSignature: 'gemini-sig-2' },
            ],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { ok: true } } }] },
          { role: 'user', parts: [{ text: 'turn 2' }] },
        ],
      },
    };
    const snapshot = JSON.stringify(original);
    const result = rewriteAnthropicThinkingSignatures(original, { scope: 'all' });

    expect(JSON.stringify(original)).toBe(snapshot);
    expect(result.changed).toBe(true);
    expect(result.strippedCount).toBe(2);
    expect(result.disabledThinking).toBe(false);
    expect(JSON.stringify(result.payload)).not.toContain('skip_thought_signature_validator');

    const req = result.payload.request as {
      generationConfig: Record<string, unknown>;
      contents: { parts: Record<string, unknown>[] }[];
    };
    expect(req.generationConfig.thinkingConfig).toEqual({ includeThoughts: true, thinkingBudget: 8192 });
    expect(req.contents[1].parts).toEqual([
      { text: 'answer 1' },
      { functionCall: { name: 'read_file', args: { Path: 'x' } } },
    ]);
  });

  it('disables thinkingConfig when stripping hits an active tail tool chain in scope=all', () => {
    const payload: Record<string, unknown> = {
      model: 'claude-sonnet-5-5-medium',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true }, maxOutputTokens: 8192 },
        contents: [
          { role: 'user', parts: [{ text: 'check skills' }] },
          {
            role: 'model',
            parts: [
              { text: 'thinking', thought: true, thoughtSignature: 'corrupt-sig' },
              { functionCall: { name: 'run_command', args: { CommandLine: 'ls' } } },
            ],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'run_command', response: { out: 'ok' } } }] },
        ],
      },
    };

    const result = rewriteAnthropicThinkingSignatures(payload, { scope: 'all' });
    expect(result.changed).toBe(true);
    expect(result.strippedCount).toBe(1);
    expect(result.disabledThinking).toBe(true);
    const req = result.payload.request as {
      generationConfig: Record<string, unknown>;
      contents: { parts: Record<string, unknown>[] }[];
    };
    expect(req.generationConfig.thinkingConfig).toBeUndefined();
    expect(req.generationConfig.maxOutputTokens).toBe(8192);
    expect(req.contents[1].parts).toEqual([{ functionCall: { name: 'run_command', args: { CommandLine: 'ls' } } }]);
  });

  it('strips native Anthropic messages[] thinking and redacted_thinking blocks and disables top-level thinking on active tool chain', () => {
    const payload: Record<string, unknown> = {
      model: 'claude-sonnet-5-5',
      thinking: { type: 'enabled', budget_tokens: 4096 },
      messages: [
        { role: 'user', content: 'turn 1' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'old thought', signature: 'sig-old' },
            { type: 'redacted_thinking', data: 'opaque' },
            { type: 'text', text: 'done 1' },
          ],
        },
        { role: 'user', content: 'turn 2' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'active thought', signature: 'sig-bad' },
            { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { Path: 'a' } },
          ],
        },
        { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] },
      ],
    };

    const completedOnly = rewriteAnthropicThinkingSignatures(payload, { scope: 'completed_only' });
    expect(completedOnly.changed).toBe(true);
    expect(completedOnly.strippedCount).toBe(2);
    expect(completedOnly.disabledThinking).toBe(false);
    expect(completedOnly.payload.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
    const coMsgs = completedOnly.payload.messages as { content: Record<string, unknown>[] }[];
    expect(coMsgs[1].content).toEqual([{ type: 'text', text: 'done 1' }]);
    expect(coMsgs[3].content).toHaveLength(2);

    const allScope = rewriteAnthropicThinkingSignatures(payload, { scope: 'all' });
    expect(allScope.changed).toBe(true);
    expect(allScope.strippedCount).toBe(3);
    expect(allScope.disabledThinking).toBe(true);
    expect(allScope.payload.thinking).toBeUndefined();
    const allMsgs = allScope.payload.messages as { content: Record<string, unknown>[] }[];
    expect(allMsgs[3].content).toEqual([{ type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { Path: 'a' } }]);
  });

  it('inserts a non-whitespace placeholder when stripping leaves an assistant/model turn empty', () => {
    const cloudCodePayload: Record<string, unknown> = {
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'hi' }] },
          { role: 'model', parts: [{ text: 'only thought', thought: true, thoughtSignature: 'sig' }] },
          { role: 'user', parts: [{ text: 'next' }] },
        ],
      },
    };
    const ccRes = rewriteAnthropicThinkingSignatures(cloudCodePayload, { scope: 'all' });
    const ccParts = (ccRes.payload.request as { contents: { parts: { text?: string }[] }[] }).contents[1].parts;
    expect(ccParts).toHaveLength(1);
    expect(ccParts[0].text?.trim().length).toBeGreaterThan(0);

    const nativePayload: Record<string, unknown> = {
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: [{ type: 'thinking', thinking: 'only thought', signature: 'sig' }] },
        { role: 'user', content: 'next' },
      ],
    };
    const nativeRes = rewriteAnthropicThinkingSignatures(nativePayload, { scope: 'all' });
    const nativeBlocks = (nativeRes.payload.messages as { content: { type?: string; text?: string }[] }[])[1].content;
    expect(nativeBlocks).toHaveLength(1);
    expect(nativeBlocks[0].type).toBe('text');
    expect(nativeBlocks[0].text?.trim().length).toBeGreaterThan(0);
  });

  it('returns changed=false when there are no thinking blocks or signatures to strip', () => {
    const clean: Record<string, unknown> = {
      model: 'claude-sonnet-5-5-medium',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'hello' }] },
          { role: 'model', parts: [{ text: 'world' }] },
        ],
      },
    };
    const res = rewriteAnthropicThinkingSignatures(clean, { scope: 'all' });
    expect(res.changed).toBe(false);
    expect(res.strippedCount).toBe(0);
    expect(res.disabledThinking).toBe(false);
    expect(res.payload).toBe(clean);
  });

  it('disables thinking when disableThinkingIfTailMissing is set and an active tail tool turn already lacks thinking', () => {
    const nextHop: Record<string, unknown> = {
      model: 'claude-sonnet-5-5-medium',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true } },
        contents: [
          { role: 'user', parts: [{ text: 'run task' }] },
          { role: 'model', parts: [{ functionCall: { name: 'step1', args: {} } }] },
          { role: 'user', parts: [{ functionResponse: { name: 'step1', response: { ok: true } } }] },
        ],
      },
    };
    const res = rewriteAnthropicThinkingSignatures(nextHop, {
      scope: 'completed_only',
      disableThinkingIfTailMissing: true,
    });
    expect(res.changed).toBe(true);
    expect(res.strippedCount).toBe(0);
    expect(res.disabledThinking).toBe(true);
    expect(
      (res.payload.request as { generationConfig: Record<string, unknown> }).generationConfig.thinkingConfig,
    ).toBeUndefined();
  });

  it('treats tool-response turns containing extra text or images as active tool chains', () => {
    const cloudCodePayload: Record<string, unknown> = {
      model: 'claude-sonnet-5-5-medium',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true } },
        contents: [
          { role: 'user', parts: [{ text: 'old turn' }] },
          {
            role: 'model',
            parts: [{ text: 'old thought', thought: true, thoughtSignature: 'old-sig' }, { text: 'old reply' }],
          },
          { role: 'user', parts: [{ text: 'active turn' }] },
          {
            role: 'model',
            parts: [
              { text: 'active thought', thought: true, thoughtSignature: 'active-sig' },
              { functionCall: { name: 'read_file', args: { Path: 'a.ts' } } },
            ],
          },
          {
            role: 'user',
            parts: [
              { functionResponse: { name: 'read_file', response: { content: 'ok' } } },
              { text: '<system-reminder>keep working</system-reminder>' },
            ],
          },
        ],
      },
    };

    const coCloud = rewriteAnthropicThinkingSignatures(cloudCodePayload, { scope: 'completed_only' });
    expect(coCloud.changed).toBe(true);
    expect(coCloud.strippedCount).toBe(1);
    expect(coCloud.disabledThinking).toBe(false);
    const coCloudReq = coCloud.payload.request as { contents: { parts: Record<string, unknown>[] }[] };
    expect(coCloudReq.contents[3].parts[0].thought).toBe(true);

    const allCloud = rewriteAnthropicThinkingSignatures(cloudCodePayload, { scope: 'all' });
    expect(allCloud.changed).toBe(true);
    expect(allCloud.disabledThinking).toBe(true);
    expect((allCloud.payload.request as { generationConfig: Record<string, unknown> }).generationConfig.thinkingConfig).toBeUndefined();

    const nativePayload: Record<string, unknown> = {
      model: 'claude-sonnet-5-5',
      thinking: { type: 'enabled', budget_tokens: 4096 },
      messages: [
        { role: 'user', content: 'old turn' },
        {
          role: 'assistant',
          content: [{ type: 'thinking', thinking: 'old thought', signature: 'old-sig' }, { type: 'text', text: 'old' }],
        },
        { role: 'user', content: 'active turn' },
        {
          role: 'assistant',
          content: [
            { type: 'thinking', thinking: 'active thought', signature: 'active-sig' },
            { type: 'tool_use', id: 'toolu_1', name: 'read_file', input: { Path: 'a' } },
          ],
        },
        {
          role: 'user',
          content: [
            { type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' },
            { type: 'text', text: '<system-reminder>extra</system-reminder>' },
          ],
        },
      ],
    };

    const coNative = rewriteAnthropicThinkingSignatures(nativePayload, { scope: 'completed_only' });
    expect(coNative.changed).toBe(true);
    expect(coNative.strippedCount).toBe(1);
    expect(coNative.disabledThinking).toBe(false);
    expect((coNative.payload.messages as { content: Record<string, unknown>[] }[])[3].content).toHaveLength(2);

    const allNative = rewriteAnthropicThinkingSignatures(nativePayload, { scope: 'all' });
    expect(allNative.changed).toBe(true);
    expect(allNative.disabledThinking).toBe(true);
    expect(allNative.payload.thinking).toBeUndefined();
  });
});

// ─── End-to-End Proxy Forwarding Integration Tests ────────────────────────

const compiledProxy = ts.transpileModule(fs.readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

const servers: http.Server[] = [];
const proxies: { stopProxy(): Promise<void> }[] = [];
const directories: string[] = [];

afterEach(async () => {
  for (const server of servers) server.closeAllConnections();
  for (const proxy of proxies.splice(0)) await proxy.stopProxy();
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  for (const directory of directories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return `http://127.0.0.1:${await listenProxy(server, 0)}`;
}

async function createProxyFixture(upstream: string) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-claude-sig-'));
  directories.push(directory);
  fs.writeFileSync(path.join(directory, 'custom_models.json'), '{"models":[]}');
  const log = { info: vi.fn(), error: vi.fn(), warn: vi.fn() };
  const dependencies: Record<string, unknown> = {
    http: {
      ...http,
      createServer: (handler: http.RequestListener) => {
        const server = http.createServer(handler);
        servers.push(server);
        return server;
      },
    },
    https: {
      request: (target: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) =>
        http.request(new URL(target.pathname + target.search, upstream), options, callback),
    },
    fs,
    path,
    crypto: nodeCrypto,
    zlib,
    electron: { app: { getAppPath: () => path.resolve('scratch/claude-sig-fixture') } },
    'electron-log': log,
    './proxy/shared': { startCleanupInterval: vi.fn(), stopCleanupInterval: vi.fn() },
    './proxy/modelUtils': {},
    './proxy/modelCatalog': modelCatalog,
    './modelIdentity': modelIdentity,
    './hermes/configLoader': {
      loadHermesModels: () => ({
        models: [],
        redactedModels: [],
        warnings: [],
        dataDirectory: directory,
        yamlPath: '',
        envPath: '',
        yamlExists: true,
        envExists: false,
      }),
    },
    './proxy/subagentRouting': subagentRoutingModule,
    './proxy/subagentModels': subagentModels,
    './proxy/nativeSubagentResponse': nativeSubagentResponse,
    './proxy/cloudCodeRouting': { CloudCodeRouting },
    './proxy/customRequest': customRequest,
    './proxy/loopbackSecurity': loopbackSecurity,
    './proxy/listen': {
      getRequiredProxyPort: () => undefined,
      listenProxy: (server: http.Server) => listenProxy(server, 0),
    },
  };
  const mod = {
    exports: {} as { startProxy(options: ProxyStartOptions): Promise<number>; stopProxy(): Promise<void> },
  };
  runInNewContext(compiledProxy, {
    module: mod,
    exports: mod.exports,
    URL,
    Buffer,
    AbortController,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console,
    process,
    require: (id: string) => {
      if (id in dependencies) return dependencies[id];
      throw new Error(`Unexpected dependency in test fixture: ${id}`);
    },
  });
  const port = await mod.exports.startProxy({ dataDirectory: directory, allowLanguageServerRouting: false });
  proxies.push(mod.exports);
  return { url: `http://127.0.0.1:${port}`, log };
}

function postJson(url: string, payload: unknown): Promise<{ status: number; body: string }> {
  const data = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}

describe('Cloud Code native Claude forwarding & 400 signature recovery', () => {
  it('forwards native Claude tool calls untouched on first try without injecting Gemini sentinel', async () => {
    const upstreamBodies: Record<string, unknown>[] = [];
    const upstream = await serve((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        upstreamBodies.push(JSON.parse(body));
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"candidates":[{"content":{"role":"model","parts":[{"text":"ok"}]}}]}');
      });
    });
    const proxy = await createProxyFixture(upstream);
    const result = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      project: 'p',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'inspect skills' }] },
          {
            role: 'model',
            parts: [
              { text: 'checking', thought: true, thoughtSignature: 'CAQS3wUK_valid_claude' },
              { functionCall: { name: 'run_command', args: { CommandLine: 'dir' } } },
            ],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'run_command', response: { out: 'ok' } } }] },
        ],
      },
    });
    expect(result.status).toBe(200);
    expect(upstreamBodies).toHaveLength(1);
    const modelParts = (upstreamBodies[0].request as { contents: { parts: Record<string, unknown>[] }[] }).contents[1]
      .parts;
    expect(modelParts[0].thoughtSignature).toBe('CAQS3wUK_valid_claude');
    expect(modelParts[1].thoughtSignature).toBeUndefined();
    expect(JSON.stringify(upstreamBodies[0])).not.toContain('skip_thought_signature_validator');
  });

  it('recovers once from Anthropic thinking signature 400 and proactively cleans only that damaged session on subsequent turns', async () => {
    const upstreamBodies: Record<string, unknown>[] = [];
    const upstream = await serve((req, res) => {
      let body = '';
      req.setEncoding('utf8');
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        const parsed = JSON.parse(body) as Record<string, unknown>;
        upstreamBodies.push(parsed);
        const raw = JSON.stringify(parsed);
        if (raw.includes('foreign-vertex-sig')) {
          res.writeHead(400, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              type: 'error',
              error: {
                type: 'invalid_request_error',
                message: 'messages.1.content.0: Invalid `signature` in `thinking` block',
              },
            }),
          );
          return;
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{"candidates":[{"content":{"role":"model","parts":[{"text":"recovered"}]}}]}');
      });
    });
    const proxy = await createProxyFixture(upstream);

    // Round 1 on damaged session: hits 400 once, strips foreign thought block, succeeds on retry.
    const round1 = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      sessionId: 'damaged-session-1',
      project: 'p',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true } },
        contents: [
          { role: 'user', parts: [{ text: 'first question' }] },
          {
            role: 'model',
            parts: [
              { text: 'vertex thought', thought: true, thoughtSignature: 'foreign-vertex-sig' },
              { text: 'vertex answer' },
            ],
          },
          { role: 'user', parts: [{ text: 'follow up' }] },
        ],
      },
    });
    expect(round1.status).toBe(200);
    expect(upstreamBodies).toHaveLength(2);
    expect(JSON.stringify(upstreamBodies[1])).not.toContain('foreign-vertex-sig');
    expect(JSON.stringify(upstreamBodies[1])).not.toContain('skip_thought_signature_validator');

    // Round 2 on same damaged session: proactively strips completed history with ZERO 400 round-trips,
    // while leaving a fresh active tail Claude thinking block intact!
    const round2 = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      sessionId: 'damaged-session-1',
      project: 'p',
      request: {
        generationConfig: { thinkingConfig: { includeThoughts: true } },
        contents: [
          { role: 'user', parts: [{ text: 'first question' }] },
          {
            role: 'model',
            parts: [
              { text: 'vertex thought', thought: true, thoughtSignature: 'foreign-vertex-sig' },
              { text: 'vertex answer' },
            ],
          },
          { role: 'user', parts: [{ text: 'follow up 2' }] },
          {
            role: 'model',
            parts: [
              { text: 'fresh claude thought', thought: true, thoughtSignature: 'CAQS_fresh_claude' },
              { functionCall: { name: 'read_file', args: { Path: 'a' } } },
            ],
          },
          { role: 'user', parts: [{ functionResponse: { name: 'read_file', response: { ok: true } } }] },
        ],
      },
    });
    expect(round2.status).toBe(200);
    // Only 1 upstream request for Round 2 (total 3)!
    expect(upstreamBodies).toHaveLength(3);
    const round2Contents = (upstreamBodies[2].request as { contents: { parts: Record<string, unknown>[] }[] })
      .contents;
    expect(round2Contents[1].parts).toEqual([{ text: 'vertex answer' }]);
    expect(round2Contents[3].parts[0].thoughtSignature).toBe('CAQS_fresh_claude');

    // Separate healthy session: zero proactive stripping!
    const healthy = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      sessionId: 'healthy-session-2',
      project: 'p',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'healthy question' }] },
          {
            role: 'model',
            parts: [
              { text: 'healthy thought', thought: true, thoughtSignature: 'CAQS_healthy_sig' },
              { text: 'healthy answer' },
            ],
          },
          { role: 'user', parts: [{ text: 'healthy follow up' }] },
        ],
      },
    });
    expect(healthy.status).toBe(200);
    expect(upstreamBodies).toHaveLength(4);
    const healthyContents = (upstreamBodies[3].request as { contents: { parts: Record<string, unknown>[] }[] })
      .contents;
    expect(healthyContents[1].parts[0].thoughtSignature).toBe('CAQS_healthy_sig');
  });

  it('caps Anthropic signature retry at 1 and passes through content safety 400s without retrying', async () => {
    let attempts = 0;
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        attempts += 1;
        res.writeHead(400, { 'content-type': 'application/json' });
        if (attempts <= 2) {
          res.end('{"error":{"message":"messages.1.content.0: Invalid `signature` in `thinking` block"}}');
        } else {
          res.end('{"error":{"message":"response was blocked by content safety filters"}}');
        }
      });
    });
    const proxy = await createProxyFixture(upstream);

    // Always-failing signature 400: retries at most once (2 total attempts).
    const sigFail = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      project: 'p',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'q' }] },
          { role: 'model', parts: [{ text: 't', thought: true, thoughtSignature: 'bad' }, { text: 'a' }] },
          { role: 'user', parts: [{ text: 'q2' }] },
        ],
      },
    });
    expect(sigFail.status).toBe(400);
    expect(attempts).toBe(2);

    // Content safety 400: zero retries (1 attempt, total 3).
    const safetyFail = await postJson(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'claude-sonnet-5-5-medium',
      project: 'p',
      request: {
        contents: [
          { role: 'user', parts: [{ text: 'q' }] },
          { role: 'model', parts: [{ text: 't', thought: true, thoughtSignature: 'sig' }, { text: 'a' }] },
        ],
      },
    });
    expect(safetyFail.status).toBe(400);
    expect(safetyFail.body).toContain('content safety');
    expect(attempts).toBe(3);
  });
});
