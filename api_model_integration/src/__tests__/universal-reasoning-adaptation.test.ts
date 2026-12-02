import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { CustomModel } from '../proxy';
import { discoverProviderModels } from '../hermes/modelDiscovery';
import { loadHermesModels } from '../hermes/configLoader';
import { listProviderStates, toggleProviderModel } from '../hermes/configWriter';
import { isVisionModelCandidate } from '../hermes/providerRegistry';
import {
  clearRuntimeEffortCaps,
  configureReasoningPolicyStorage,
  extractStreamErrorInfo,
  getProviderEffortRouteMap,
  getRuntimeEffortCap,
  isAmbiguousGenericBadRequest,
  recordRuntimeEffortCap,
  resolveEffectiveEffort,
} from '../hermes/reasoningPolicy';
import { applyRequestOptions } from '../proxy/requestOptions';
import { runCustomModelRequest, stopCustomRequests } from '../proxy/customRequest';

const servers: http.Server[] = [];
const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-universal-reasoning-'));
  tempDirs.push(dir);
  return dir;
}

async function startMockServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('Failed to bind mock server');
  return `http://127.0.0.1:${addr.port}`;
}

afterEach(async () => {
  stopCustomRequests();
  configureReasoningPolicyStorage(undefined);
  clearRuntimeEffortCaps();
  while (servers.length) {
    const s = servers.pop()!;
    await new Promise<void>((resolve) => s.close(() => resolve()));
  }
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('Universal vendor-agnostic reasoning adaptation', () => {
  it('preserves case-distinct display names, parses /models supportedEfforts, and routes unknown vendors without hardcoding', async () => {
    const dir = makeTempDir();
    const baseUrl = await startMockServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              {
                id: 'deepseek-flash',
                name: 'DeepSeek-V4.1-Flash',
                context_window: 1048576,
                max_output_tokens: 393216,
                input_modalities: ['text', 'image'],
                output_modalities: ['text'],
                effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
              },
              {
                id: 'deepseek-v4-pro',
                name: 'DeepSeek-V4-Pro',
                context_window: 1048576,
                max_output_tokens: 393216,
                input_modalities: ['text', 'image'],
                output_modalities: ['text'],
                effort: { supported_levels: ['low', 'high', 'max'], default_level: 'high' },
              },
              {
                id: 'future-brand-x',
                name: 'Future Brand X',
                context_window: 262144,
                input_modalities: ['text'],
                output_modalities: ['text'],
                supported_reasoning_efforts: ['low', 'medium', 'high'],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const discovery = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'custom-relay',
      providerId: 'custom',
      baseUrl: `${baseUrl}/v1`,
      apiKey: 'sk-test-1234',
      forceRefresh: true,
    });

    expect(discovery.success).toBe(true);
    const v4Pro = discovery.models.find((m) => m.id === 'deepseek-v4-pro');
    expect(v4Pro).toMatchObject({
      id: 'deepseek-v4-pro',
      displayName: 'DeepSeek-V4-Pro',
      supportsVision: true,
      supportsThinking: true,
      supportedEfforts: ['low', 'high', 'max'],
    });

    const brandX = discovery.models.find((m) => m.id === 'future-brand-x');
    expect(brandX?.supportedEfforts).toEqual(['low', 'medium', 'high']);

    // Unknown vendor automatically clamps xhigh/max -> high from /models metadata alone
    const resolvedXhigh = resolveEffectiveEffort('custom', 'future-brand-x', `${baseUrl}/v1`, 'xhigh');
    expect(resolvedXhigh).toMatchObject({
      effective: 'high',
      redirected: true,
      source: 'discovered',
      supportedLevels: ['low', 'medium', 'high'],
    });

    // Clear in-memory map to prove disk-cached provider_models_cache.json hydrates loadHermesModels & UI route map
    clearRuntimeEffortCaps();
    fs.writeFileSync(path.join(dir, '.env'), 'HERMES_CUSTOM_RELAY_API_KEY=sk-test-1234\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      `custom_providers:\n  - name: custom-relay\n    base_url: ${baseUrl}/v1\n    api_mode: chat_completions\n    key_env: HERMES_CUSTOM_RELAY_API_KEY\n    models:\n      future-brand-x:\n        thinking_levels: [low, medium, high, xhigh]\n`,
      'utf8',
    );
    const loaded = loadHermesModels(dir);
    expect(loaded.models.find((m) => m.name.endsWith('@xhigh'))?.supportedEfforts).toEqual(['low', 'medium', 'high']);

    const providers = listProviderStates(dir);
    const relay = providers.find((p) => p.scopeKey === 'custom-relay');
    expect(relay?.selectedModels[0]?.effortRoutes?.xhigh).toMatchObject({
      effective: 'high',
      redirected: true,
      source: 'discovered',
      badgeText: '→ High',
    });

    // Static DeepSeek priors also cover deepseek-flash + deepseek-v4-pro vision & low/high/max effort
    expect(isVisionModelCandidate('deepseek-v4-pro', 'openai')).toBe(true);
    expect(
      applyRequestOptions(
        {},
        {
          name: 'models/hermes/deepseek/deepseek-flash@medium',
          displayName: 'DeepSeek Flash',
          description: '',
          provider: 'deepseek',
          apiFormat: 'openai',
          apiKey: 'k',
          apiUrl: 'https://api.deepseek.com/v1',
          externalModelName: 'deepseek-flash',
          reasoningEffort: 'medium',
        },
        'openai',
        false,
      ),
    ).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'high' });
    expect(
      getProviderEffortRouteMap('deepseek', 'deepseek-flash', 'https://api.deepseek.com/v1', 'openai').xhigh.badgeText,
    ).toBe('→ Max');
  });

  it('auto-downgrades NVIDIA NIM style HTTP 200 SSE in-stream code=400 Invalid request from xhigh to high and caches it', async () => {
    const seenEfforts: Array<string | undefined> = [];
    const upstream = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenEfforts.push(payload.reasoning_effort);

      res.writeHead(200, { 'content-type': 'text/event-stream' });
      if (payload.reasoning_effort === 'xhigh') {
        res.write(
          `data: ${JSON.stringify({ error: { code: 400, type: 'invalid_request_error', message: 'Invalid request' } })}\n\n`,
        );
        res.end();
        return;
      }
      res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'NIM recovered.' }, index: 0 }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: {}, finish_reason: 'stop', index: 0 }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const cfg: CustomModel = {
      name: 'models/hermes/nvidia/stepfun-ai-step-5-preview@xhigh',
      displayName: 'step-5-preview (NIM) (XHigh)',
      description: '',
      provider: 'nvidia',
      apiFormat: 'openai',
      apiKey: 'nvapi-test',
      apiUrl: upstream,
      externalModelName: 'stepfun-ai/step-5-preview',
      reasoningEffort: 'xhigh',
    };

    const proxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(res, cfg, { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, true, [cfg], false);
    });

    const r1 = await fetch(proxy);
    expect(r1.status).toBe(200);
    const body1 = await r1.text();
    expect(body1).toContain('NIM recovered.');
    expect(body1).toContain('[思考强度路由]');
    expect(seenEfforts).toEqual(['xhigh', 'high']);

    // Second request uses cached runtime cap directly (zero extra 400s)
    const r2 = await fetch(proxy);
    expect(r2.status).toBe(200);
    expect(await r2.text()).toContain('NIM recovered.');
    expect(seenEfforts).toEqual(['xhigh', 'high', 'high']);
  });

  it('auto-downgrades HTTP 200 non-stream JSON error envelopes and avoids caching false-positive generic 400s', async () => {
    // 1. Non-stream HTTP 200 JSON error recovers max -> high
    const seenJsonEfforts: Array<string | undefined> = [];
    const jsonUpstream = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenJsonEfforts.push(payload.reasoning_effort);
      res.writeHead(200, { 'content-type': 'application/json' });
      if (payload.reasoning_effort === 'max') {
        res.end(JSON.stringify({ error: { code: 400, type: 'invalid_request_error', message: 'Invalid request' } }));
        return;
      }
      res.end(JSON.stringify({ choices: [{ message: { content: 'JSON OK' }, finish_reason: 'stop' }] }));
    });

    const jsonCfg: CustomModel = {
      name: 'models/hermes/custom/json-err@max',
      displayName: 'JSON Err',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'k',
      apiUrl: jsonUpstream,
      externalModelName: 'json-err-model',
      reasoningEffort: 'max',
    };
    const jsonProxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(res, jsonCfg, { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] }, false, [jsonCfg], false);
    });
    const rJson = await fetch(jsonProxy);
    expect(rJson.status).toBe(200);
    expect(seenJsonEfforts).toEqual(['max', 'high']);

    // 2. Persistent unrelated generic 400 must stop after 2 probes and NEVER poison runtimeEffortCaps
    const seenBroken: Array<string | undefined> = [];
    const brokenUpstream = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenBroken.push(payload.reasoning_effort);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ error: { code: 400, type: 'invalid_request_error', message: 'Invalid request' } })}\n\n`,
      );
      res.end();
    });

    const brokenCfg: CustomModel = {
      name: 'models/hermes/custom/always-broken@xhigh',
      displayName: 'Always Broken',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'k',
      apiUrl: brokenUpstream,
      externalModelName: 'always-broken-model',
      reasoningEffort: 'xhigh',
    };
    const brokenProxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        brokenCfg,
        { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
        true,
        [brokenCfg],
        false,
      );
    });
    const rBroken = await fetch(brokenProxy);
    expect(rBroken.status).toBe(400);
    expect(seenBroken).toEqual(['xhigh', 'high', undefined]);
    expect(getRuntimeEffortCap(brokenUpstream, 'always-broken-model')).toBeUndefined();

    // 3. Classifier exclusions for unrelated 400s
    expect(isAmbiguousGenericBadRequest(400, '{"error":{"code":400,"type":"invalid_request_error","message":"Invalid request"}}')).toBe(true);
    expect(isAmbiguousGenericBadRequest(400, '{"error":{"message":"Invalid API key"}}')).toBe(false);
    expect(isAmbiguousGenericBadRequest(400, '{"error":{"message":"Maximum context length exceeded"}}')).toBe(false);
    expect(isAmbiguousGenericBadRequest(400, '{"error":{"message":"Tool schema parameters invalid"}}')).toBe(false);
    expect(isAmbiguousGenericBadRequest(400, '{"error":{"message":"Invalid thought_signature"}}')).toBe(false);
    expect(extractStreamErrorInfo({ error: { code: 400, type: 'invalid_request_error', message: 'Invalid request' } })?.status).toBe(400);
    expect(extractStreamErrorInfo({ error: { code: 503, message: 'UNAVAILABLE' } })?.status).toBe(503);
  });

  it('persists learned runtime caps across restarts with TTL pruning and clears them on fresh /models discovery', async () => {
    const dir = makeTempDir();
    const baseUrl = await startMockServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'stepfun-ai/step-5-preview' }] }));
        return;
      }
      res.writeHead(404).end();
    });

    configureReasoningPolicyStorage(dir);
    recordRuntimeEffortCap(`${baseUrl}/v1`, 'stepfun-ai/step-5-preview', {
      allowedLevels: ['none', 'minimal', 'low', 'medium', 'high'],
      reason: '接口最高支持 high（流内 400 自动降级）',
    });

    const capsFile = path.join(dir, 'runtime_effort_caps.json');
    expect(fs.existsSync(capsFile)).toBe(true);

    // Inject an expired entry directly on disk to verify 7-day TTL pruning on reload
    const diskJson = JSON.parse(fs.readFileSync(capsFile, 'utf8')) as {
      version: 1;
      entries: Record<string, { allowedLevels?: string[]; reason?: string; updatedAt: number }>;
    };
    diskJson.entries['https://expired.example.com::old-model'] = {
      allowedLevels: ['low'],
      reason: 'expired',
      updatedAt: Date.now() - 8 * 24 * 60 * 60 * 1000,
    };
    fs.writeFileSync(capsFile, JSON.stringify(diskJson, null, 2), 'utf8');

    // Simulate process restart
    configureReasoningPolicyStorage(undefined);
    clearRuntimeEffortCaps();
    expect(getRuntimeEffortCap(`${baseUrl}/v1`, 'stepfun-ai/step-5-preview')).toBeUndefined();

    configureReasoningPolicyStorage(dir);
    expect(getRuntimeEffortCap(`${baseUrl}/v1`, 'stepfun-ai/step-5-preview')?.allowedLevels).toEqual([
      'none',
      'minimal',
      'low',
      'medium',
      'high',
    ]);
    expect(getRuntimeEffortCap('https://expired.example.com/v1', 'old-model')).toBeUndefined();

    // Fresh live discovery for this provider clears stale learned caps so upgraded models aren't locked out
    const disc = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'nvidia',
      providerId: 'nvidia',
      baseUrl: `${baseUrl}/v1`,
      apiKey: 'nvapi-test',
      forceRefresh: true,
    });
    expect(disc.success).toBe(true);
    expect(getRuntimeEffortCap(`${baseUrl}/v1`, 'stepfun-ai/step-5-preview')).toBeUndefined();

    // Sanity check toggleProviderModel still works cleanly
    const toggled = toggleProviderModel(dir, {
      scopeKey: 'nvidia',
      modelId: 'stepfun-ai/step-5-preview',
      enabled: true,
    });
    expect(toggled?.selectedModels.some((m) => m.modelKey === 'stepfun-ai/step-5-preview')).toBe(true);
  });
});
