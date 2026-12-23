import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { getEnvPreferDotEnv, hasUsableSecret, parseDotEnv } from '../hermes/dotenv';
import { parseYaml } from '../hermes/yamlParser';
import {
  detectApiModeForUrl,
  formatCompactModelDisplayName,
  hasUnreplacedUrlPlaceholder,
  HERMES_PROVIDERS,
  normalizeProviderId,
  resolveApiFormat,
  SHORT_PROVIDER_TAGS,
  VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL,
} from '../hermes/providerRegistry';
import {
  buildGeminiEndpointUrl,
  describeGeminiSurfaceError,
  geminiSamplingDeprecated,
  geminiUsesThinkingLevel,
  longDecodeMaxOutputTokens,
  mergeHopUsage,
  normalizeGeminiBaseUrl,
  splitStreamContinuation,
} from '../hermes/geminiNativeAdapter';
import { applyAnthropicThinkingPolicy, getAnthropicMaxOutput } from '../hermes/anthropicAdapter';
import { getHermesConfigCacheStats, invalidateHermesModelsCache, loadHermesModels } from '../hermes/configLoader';
import {
  deleteCustomProvider,
  listProviderStates,
  maskSecret,
  saveCustomProvider,
  saveProviderCredentials,
  serializeYaml,
  toggleProviderModel,
  updateModelConfig,
  upsertDotEnvVars,
} from '../hermes/configWriter';
import { getProviderUrl, getTranslator } from '../proxy/registry';
import { discoverProviderModels, readDiscoveryCache } from '../hermes/modelDiscovery';
import {
  clearRuntimeEffortCaps,
  computeNextDowngradeAttempt,
  getProviderEffortRouteMap,
  isReasoningRejectionError,
  parseAllowedEffortsFromError,
  resolveEffectiveEffort,
} from '../hermes/reasoningPolicy';
import { applyRequestOptions } from '../proxy/requestOptions';
import { runCustomModelRequest, stopCustomRequests } from '../proxy/customRequest';
import type { CustomModel } from '../proxy';
import {
  buildCustomGroupedModels,
  catalogModelSlug,
  legacyLocalModelSlug,
  localModelSlug,
  matchesModelSlug,
  mergeCloudCodeCatalog,
  parseThinkingVariantName,
} from '../proxy/modelCatalog';
import { resolveConfiguredSubagentModel } from '../proxy/subagentModels';
import { mapGeminiToGoogle } from '../proxy/translators/google';

const tempDirs: string[] = [];
const mockServers: http.Server[] = [];
function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hermes-agy-test-'));
  tempDirs.push(dir);
  return dir;
}

async function startMockServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  mockServers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  clearRuntimeEffortCaps();
  stopCustomRequests();
  while (mockServers.length) {
    const srv = mockServers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Hermes dotenv & secret validation', () => {
  it('parses quoted, exported, and commented entries and prefers .env over process.env', () => {
    const parsed = parseDotEnv(
      '\uFEFF# comment\nexport GEMINI_API_KEY="AQ.realkey123"\nXIAOMI_API_KEY=\'sk-mimo-secret\' # inline\nEMPTY=\n',
    );
    expect(parsed.GEMINI_API_KEY).toBe('AQ.realkey123');
    expect(parsed.XIAOMI_API_KEY).toBe('sk-mimo-secret');
    expect(parsed.EMPTY).toBe('');
    expect(getEnvPreferDotEnv('GEMINI_API_KEY', parsed, { GEMINI_API_KEY: 'stale-shell-key' })).toBe('AQ.realkey123');
    expect(getEnvPreferDotEnv('OTHER_KEY', parsed, { OTHER_KEY: 'from-env' })).toBe('from-env');
  });

  it('rejects placeholder secrets matching Hermes auth rules', () => {
    expect(hasUsableSecret('')).toBe(false);
    expect(hasUsableSecret('your_api_key_here')).toBe(false);
    expect(hasUsableSecret('sk-xxxxxxx')).toBe(false);
    expect(hasUsableSecret('placeholder')).toBe(false);
    expect(hasUsableSecret('AQ.AbcDef123456')).toBe(true);
  });
});

describe('Hermes YAML parser', () => {
  it('parses Hermes model, providers, empty {}, and custom_providers sequences', () => {
    const yaml = `
model:
  default: mimo-v2.6-pro
  provider: xiaomi
  base_url: https://api.xiaomimimo.com/v1
  api_mode: chat_completions

providers:
  sensenova:
    name: 商汤
    base_url: https://token.sensenova.cn/v1
    key_env: SENSENOVA_KEY
    models:
      deepseek-v4-pro: {}
      kimi-k3:
        context_length: 262144
  empty_section: {}

custom_providers:
  - name: local-proxy
    base_url: http://127.0.0.1:3000/v1
    model: deepseek-v4.1-flash
    discover_models: false
`;
    const parsed = parseYaml(yaml);
    expect((parsed.model as Record<string, unknown>).default).toBe('mimo-v2.6-pro');
    const providers = parsed.providers as Record<string, Record<string, unknown>>;
    expect(providers.sensenova.name).toBe('商汤');
    expect((providers.sensenova.models as Record<string, unknown>)['deepseek-v4-pro']).toEqual({});
    expect(
      ((providers.sensenova.models as Record<string, unknown>)['kimi-k3'] as Record<string, unknown>).context_length,
    ).toBe(262144);
    expect(providers.empty_section).toEqual({});
    expect(Array.isArray(parsed.custom_providers)).toBe(true);
    expect((parsed.custom_providers as Record<string, unknown>[])[0].base_url).toBe('http://127.0.0.1:3000/v1');
  });
});

describe('Hermes provider registry & adapters', () => {
  it('resolves aliases and URL-based api_mode identically to Hermes', () => {
    expect(normalizeProviderId('mimo')).toBe('xiaomi');
    expect(normalizeProviderId('google')).toBe('gemini');
    expect(normalizeProviderId('glm')).toBe('zai');
    expect(
      detectApiModeForUrl('https://aiplatform.googleapis.com/v1/projects/p1/locations/global/publishers/google'),
    ).toBe('gemini_native');
    expect(detectApiModeForUrl('https://generativelanguage.googleapis.com/v1beta')).toBe('gemini_native');
    expect(detectApiModeForUrl('https://api.minimax.io/anthropic')).toBe('anthropic_messages');
    expect(resolveApiFormat('custom', undefined, 'https://api.anthropic.com')).toBe('anthropic');
    expect(resolveApiFormat('xiaomi')).toBe('openai');
  });

  it('handles Vertex Express vs AI Studio normalization, sampling deprecation, and Long Decode', () => {
    expect(
      normalizeGeminiBaseUrl('https://aiplatform.googleapis.com/v1/projects/proj-1/locations/global/publishers/google'),
    ).toBe('https://aiplatform.googleapis.com/v1/projects/proj-1/locations/global/publishers/google');
    expect(normalizeGeminiBaseUrl('https://aiplatform.googleapis.com')).toBe(
      'https://aiplatform.googleapis.com/v1beta1/publishers/google',
    );
    expect(buildGeminiEndpointUrl('https://generativelanguage.googleapis.com', 'gemini-4-hydrogen', true)).toBe(
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-4-hydrogen:streamGenerateContent?alt=sse',
    );
    expect(geminiUsesThinkingLevel('gemini-4-argon')).toBe(true);
    expect(geminiSamplingDeprecated('gemini-4-argon')).toBe(true);
    expect(geminiSamplingDeprecated('gemini-2.5-pro')).toBe(false);

    const translated = mapGeminiToGoogle(
      {
        contents: [{ role: 'user', parts: [{ text: 'hi' }] }],
        generationConfig: { temperature: 0.7, topP: 0.9, maxOutputTokens: 65536 },
      },
      'gemini-4-argon',
    );
    expect(translated.generationConfig?.temperature).toBeUndefined();
    expect(translated.generationConfig?.topP).toBeUndefined();

    expect(
      describeGeminiSurfaceError(
        403,
        '{"error":{"status":"PERMISSION_DENIED"}}',
        'https://generativelanguage.googleapis.com/v1beta',
        'AQ.testkey',
      ),
    ).toContain('Vertex AI Express');

    expect(longDecodeMaxOutputTokens('gemini-4-argon', 'xhigh')).toBe(262_144);
    const hopUsage: Record<string, unknown>[] = [];
    const firstHop = splitStreamContinuation(
      {
        candidates: [
          {
            content: { parts: [{ text: 'part1' }], role: 'model' },
            finishReason: 'CONTINUATION',
            continuationToken: 'tok-1',
          },
        ],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 30000, totalTokenCount: 30100 },
      },
      hopUsage,
    );
    expect(firstHop.token).toBe('tok-1');
    expect((firstHop.event.candidates as Record<string, unknown>[])[0].finishReason).toBeUndefined();
    const secondHop = splitStreamContinuation(
      {
        candidates: [{ content: { parts: [{ text: 'part2' }], role: 'model' }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 30100, candidatesTokenCount: 500, totalTokenCount: 30600 },
      },
      hopUsage,
    );
    expect(secondHop.token).toBeUndefined();
    const merged = secondHop.event.usageMetadata as Record<string, number>;
    expect(merged.initialPromptTokenCount).toBe(100);
    expect(merged.candidatesTokenCount).toBe(30500);
    expect(mergeHopUsage([{ promptTokenCount: 10 }, { promptTokenCount: 20 }]).initialPromptTokenCount).toBe(10);
  });

  it('applies Anthropic adaptive thinking on Claude 4.6+ and manual thinking on legacy Claude', () => {
    expect(getAnthropicMaxOutput('claude-opus-4-7')).toBe(128_000);
    const modern: Record<string, unknown> = { max_tokens: 16000, temperature: 0.7 };
    applyAnthropicThinkingPolicy(modern, 'claude-opus-4-7', 'xhigh');
    expect(modern.thinking).toEqual({ type: 'adaptive' });
    expect(modern.output_config).toEqual({ effort: 'xhigh' });
    expect(modern.temperature).toBeUndefined();

    const legacy: Record<string, unknown> = { max_tokens: 32000, temperature: 0.7 };
    applyAnthropicThinkingPolicy(legacy, 'claude-3-7-sonnet', 'high');
    expect(legacy.thinking).toEqual({ type: 'enabled', budget_tokens: 16000 });
    expect(legacy.temperature).toBeUndefined();
  });
});

describe('Hermes standalone configLoader', () => {
  it('returns empty models cleanly when hermes_models.yaml is empty template', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, 'hermes_models.yaml'), 'providers: {}\ncustom_providers: []\n', 'utf8');
    const snapshot = loadHermesModels(dir);
    expect(snapshot.yamlExists).toBe(true);
    expect(snapshot.models).toEqual([]);
    expect(snapshot.warnings).toEqual([]);
  });

  it('expands providers, custom_providers, and .env credentials with zero external dependency', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'VERTEX_AQ_KEY=AQ.testvertexkey99\nXIAOMI_API_KEY=sk-xiaomi-99\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      `
providers:
  vertex_express:
    name: Vertex Express
    provider: gemini
    base_url: https://aiplatform.googleapis.com/v1/projects/my-proj/locations/global/publishers/google
    key_env: VERTEX_AQ_KEY
    models:
      gemini-4-argon-high:
        model: gemini-4-argon
        reasoning_effort: high
  xiaomi:
    name: Xiaomi MiMo
    base_url: https://api.xiaomimimo.com/v1
    models:
      mimo-v2.6-pro:
        supports_vision: true
custom_providers:
  - name: local-ds
    base_url: http://127.0.0.1:3000/v1
    context_length: 131072
    max_output_tokens: 8192
    models:
      deepseek-v4.1-flash: {}
`,
      'utf8',
    );
    const snapshot = loadHermesModels(dir);
    expect(snapshot.warnings).toEqual([]);
    expect(snapshot.models).toHaveLength(3);

    const argon = snapshot.models.find((m) => m.externalModelName === 'gemini-4-argon')!;
    expect(argon.apiFormat).toBe('google');
    expect(argon.apiKey).toBe('AQ.testvertexkey99');
    expect(argon.contextWindow).toBe(1_048_576);
    expect(argon.maxOutputTokens).toBe(65_536);
    expect(argon.reasoningEffort).toBe('high');

    const mimo = snapshot.models.find((m) => m.externalModelName === 'mimo-v2.6-pro')!;
    expect(mimo.apiFormat).toBe('openai');
    expect(mimo.apiKey).toBe('sk-xiaomi-99');

    const ds = snapshot.models.find((m) => m.externalModelName === 'deepseek-v4.1-flash')!;
    expect(ds.apiFormat).toBe('openai');
    expect(ds.apiUrl).toBe('http://127.0.0.1:3000/v1');
    expect(ds.contextWindow).toBe(131_072);
  });

  it('expands multi-level thinking_levels into Antigravity native submenu variants', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      'XIAOMI_API_KEY=sk-xiaomi-levels\nOPENAI_API_KEY=sk-openai-levels\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      `
providers:
  xiaomi:
    name: Xiaomi MiMo
    models:
      mimo-v2.6-pro:
        thinking_levels: [xhigh, low, high, medium]
      mimo-v2.6-flash:
        thinking_levels: auto
      mimo-v2.6-pro-ultraspeed:
        thinking_levels: [high]
  openai:
    name: OpenAI
    models:
      gpt-4o-mini:
        thinking_levels: off
`,
      'utf8',
    );
    const snap = loadHermesModels(dir);
    expect(snap.warnings).toEqual([]);
    // 4 + 4 + 1 + 1 = 10 models
    expect(snap.models).toHaveLength(10);

    const proVariants = snap.models.filter((m) => m.externalModelName === 'mimo-v2.6-pro');
    expect(proVariants.map((m) => [m.displayName, m.reasoningEffort, m.nativeThinkingLevel])).toEqual([
      ['mimo-v2.6-pro (MiMo) (Low)', 'low', 1],
      ['mimo-v2.6-pro (MiMo) (Medium)', 'medium', 2],
      ['mimo-v2.6-pro (MiMo) (High)', 'high', 3],
      ['mimo-v2.6-pro (MiMo) (XHigh)', 'xhigh', 100],
    ]);

    const flashVariants = snap.models.filter((m) => m.externalModelName === 'mimo-v2.6-flash');
    expect(flashVariants).toHaveLength(4);

    const ultra = snap.models.find((m) => m.externalModelName === 'mimo-v2.6-pro-ultraspeed')!;
    expect(ultra.displayName).toBe('mimo-v2.6-pro-ultraspeed (MiMo)');
    expect(ultra.reasoningEffort).toBe('high');
    expect(ultra.nativeThinkingLevel).toBe(3);

    const plain = snap.models.find((m) => m.externalModelName === 'gpt-4o-mini')!;
    expect(plain.supportsThinking).toBe(false);
    expect(plain.reasoningEffort).toBeUndefined();
  });
});

describe('Hermes YAML serializer, .env upserter, and model discovery', () => {
  it('round-trips complex YAML structures with serializeYaml and parseYaml', () => {
    const doc = {
      providers: {
        vertex_express: {
          name: 'Vertex Express (Gemini)',
          base_url: '${GEMINI_BASE_URL}',
          models: {
            'gemini-4-argon': {
              thinking_levels: ['low', 'medium', 'high', 'xhigh'],
              supports_vision: true,
            },
            'gemma4:31b': {},
            'nvidia/nemotron-3-ultra': { context_length: 262144 },
          },
        },
      },
      custom_providers: [
        {
          name: '我的中转站:节点1',
          base_url: 'http://127.0.0.1:3000/v1',
          models: { 'deepseek-chat': {} },
        },
      ],
    };
    const serialized = serializeYaml(doc);
    expect(parseYaml(serialized)).toEqual(doc);
  });

  it('updates and deletes .env keys cleanly while preserving comments and formatting secrets with maskSecret', () => {
    const dir = makeTempDir();
    fs.writeFileSync(
      path.join(dir, '.env'),
      '# header comment\nKEEP_ME=unchanged\nUPDATE_ME=old\nREMOVE_ME=gone\n',
      'utf8',
    );
    upsertDotEnvVars(dir, {
      UPDATE_ME: 'new-value-1234',
      REMOVE_ME: null,
      ADDED_VAR: 'hello world # keep',
    });
    const raw = fs.readFileSync(path.join(dir, '.env'), 'utf8');
    expect(raw).toContain('# header comment');
    expect(raw).toContain('KEEP_ME=unchanged');
    expect(raw).toContain('UPDATE_ME=new-value-1234');
    expect(raw).not.toContain('REMOVE_ME');
    expect(parseDotEnv(raw)).toEqual({
      KEEP_ME: 'unchanged',
      UPDATE_ME: 'new-value-1234',
      ADDED_VAR: 'hello world # keep',
    });
    expect(maskSecret('')).toBe('');
    expect(maskSecret('abc')).toBe('****');
    expect(maskSecret('nvapi-abcdef-0000')).toBe('nvap...0000');
  });

  it('discovers models across OpenAI (with /v1 fallback), Anthropic, Google AI Studio, Vertex fallback, and Ollama', async () => {
    const dir = makeTempDir();
    let openAiHits = 0;
    const baseOpenAi = await startMockServer((req, res) => {
      openAiHits++;
      if (req.url === '/v1/models') {
        expect(req.headers.authorization).toBe('Bearer sk-oa-test');
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            data: [{ id: 'deepseek-r1', context_length: 131072 }, { id: 'text-embedding-3-large' }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const oaResult = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'custom-oa',
      providerId: 'openai-api',
      baseUrl: baseOpenAi, // lacks /v1 -> auto-tries /v1/models
      apiKey: 'sk-oa-test',
    });
    expect(oaResult.success).toBe(true);
    expect(oaResult.resolvedBaseUrl).toBe(`${baseOpenAi}/v1`);
    expect(oaResult.models.find((m) => m.id === 'deepseek-r1')).toMatchObject({
      isChatModel: true,
      supportsThinking: true,
      contextWindow: 131072,
    });
    expect(oaResult.models.find((m) => m.id === 'text-embedding-3-large')?.isChatModel).toBe(false);

    // Subsequent call without forceRefresh hits disk cache and does NOT leak secret in cache
    const cached = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'custom-oa',
      providerId: 'openai-api',
      baseUrl: baseOpenAi,
      apiKey: 'sk-oa-test',
      forceRefresh: false,
    });
    expect(cached.fromCache).toBe(true);
    expect(openAiHits).toBe(2); // initial root 404 + /v1 200; cached hit made 0 HTTP requests
    expect(readDiscoveryCache(dir, 'custom-oa', baseOpenAi, 'sk-oa-test')?.models).toHaveLength(2);
    expect(fs.readFileSync(path.join(dir, 'provider_models_cache.json'), 'utf8')).not.toContain('sk-oa-test');

    // Anthropic discovery
    const baseAnthropic = await startMockServer((req, res) => {
      expect(req.headers['x-api-key']).toBe('sk-ant-test');
      expect(req.headers['anthropic-version']).toBe('2023-06-01');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ data: [{ id: 'claude-opus-4-7', display_name: 'Claude Opus 4.7' }] }));
    });
    const antResult = await discoverProviderModels({
      scopeKey: 'anthropic',
      providerId: 'anthropic',
      baseUrl: baseAnthropic,
      apiKey: 'sk-ant-test',
      apiMode: 'anthropic_messages',
    });
    expect(antResult.success).toBe(true);
    expect(antResult.models[0]).toMatchObject({
      id: 'claude-opus-4-7',
      maxOutputTokens: 128_000,
      supportsThinking: true,
      supportsVision: true,
    });

    // Google AI Studio discovery (key header)
    const baseGemini = await startMockServer((req, res) => {
      expect(req.headers['x-goog-api-key']).toBe('AIzaTestStudioKey');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          models: [
            {
              name: 'models/gemini-2.5-pro',
              inputTokenLimit: 1048576,
              outputTokenLimit: 65536,
              supportedGenerationMethods: ['generateContent'],
            },
            { name: 'models/embedding-001', supportedGenerationMethods: ['embedContent'] },
          ],
        }),
      );
    });
    const gemResult = await discoverProviderModels({
      scopeKey: 'gemini',
      providerId: 'gemini',
      baseUrl: `${baseGemini}/v1beta`,
      apiKey: 'AIzaTestStudioKey',
      apiMode: 'gemini_native',
    });
    expect(gemResult.success).toBe(true);
    expect(gemResult.models.find((m) => m.id === 'gemini-2.5-pro')?.isChatModel).toBe(true);
    expect(gemResult.models.find((m) => m.id === 'embedding-001')?.isChatModel).toBe(false);

    // 404 on endpoint without /models for Gemini falls back cleanly to staticFallbackModels
    const baseNoList = await startMockServer((_req, res) => {
      res.writeHead(404).end();
    });
    const fallbackGem = await discoverProviderModels({
      scopeKey: 'gemini',
      providerId: 'gemini',
      baseUrl: `${baseNoList}/v1beta`,
      apiKey: 'AQ.VertexTestKey',
      apiMode: 'gemini_native',
    });
    expect(fallbackGem.success).toBe(true);
    expect(fallbackGem.usedFallback).toBe(true);
    expect(fallbackGem.models.some((m) => m.id === 'gemini-4-argon')).toBe(true);
    expect(fallbackGem.models.some((m) => m.id === 'gemini-4-neon')).toBe(true);
    expect(fallbackGem.models.some((m) => m.id === 'gemini-4-hydrogen')).toBe(true);

    // Ollama /api/tags fallback
    const baseOllama = await startMockServer((req, res) => {
      if (req.url === '/api/tags') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ models: [{ name: 'qwen3:32b' }] }));
        return;
      }
      res.writeHead(404).end();
    });
    const olResult = await discoverProviderModels({
      scopeKey: 'ollama',
      providerId: 'ollama',
      baseUrl: `${baseOllama}/v1`,
    });
    expect(olResult.success).toBe(true);
    expect(olResult.models[0]).toMatchObject({ id: 'qwen3:32b', supportsThinking: true });
  });

  it('maps reasoningEffort to thinkingBudget for Gemini 2.5 family in applyRequestOptions', () => {
    const outPro = applyRequestOptions(
      { generationConfig: { thinkingConfig: { thinkingLevel: 'HIGH' } } },
      {
        name: 'models/gem25',
        displayName: 'Gemini 2.5 Pro',
        description: '',
        provider: 'gemini',
        apiFormat: 'google',
        apiKey: 'k',
        apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
        externalModelName: 'gemini-2.5-pro',
        reasoningEffort: 'none',
      },
      'google',
      true,
    );
    expect((outPro.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 128 });

    const outFlash = applyRequestOptions(
      {},
      {
        name: 'models/gem25f',
        displayName: 'Gemini 2.5 Flash',
        description: '',
        provider: 'gemini',
        apiFormat: 'google',
        apiKey: 'k',
        apiUrl: 'https://generativelanguage.googleapis.com/v1beta',
        externalModelName: 'gemini-2.5-flash',
        reasoningEffort: 'medium',
      },
      'google',
      true,
    );
    expect((outFlash.generationConfig as Record<string, unknown>).thinkingConfig).toEqual({ thinkingBudget: 4096 });
  });
});

describe('Hermes 5-level reasoning policy, config defaults & runtime 400 downgrade', () => {
  it('preserves max as a distinct 5th level and infers safe maxOutputTokens for OpenAI thinking models', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'NVIDIA_API_KEY=nvapi-test-1234\nOLLAMA_API_KEY=oll-test-1234\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      `
providers:
  nvidia:
    name: NVIDIA NIM
    models:
      nvidia/nemotron-3-ultra-550b-a55b:
        thinking_levels: [low, medium, high, xhigh, max]
      google/gemma-4-31b-it: {}
  ollama-cloud:
    name: Ollama Cloud
    models:
      deepseek-v4:
        thinking_levels: [low, medium, high, xhigh, max]
`,
      'utf8',
    );
    const snap = loadHermesModels(dir);
    expect(snap.warnings).toEqual([]);
    const nemotronVariants = snap.models.filter((m) => m.externalModelName === 'nvidia/nemotron-3-ultra-550b-a55b');
    expect(nemotronVariants).toHaveLength(5);
    expect(nemotronVariants.map((m) => [m.displayName, m.reasoningEffort, m.maxOutputTokens])).toEqual([
      ['nemotron-3-ultra-550b-a55b (NIM) (Low)', 'low', 16384],
      ['nemotron-3-ultra-550b-a55b (NIM) (Medium)', 'medium', 16384],
      ['nemotron-3-ultra-550b-a55b (NIM) (High)', 'high', 16384],
      ['nemotron-3-ultra-550b-a55b (NIM) (XHigh)', 'xhigh', 16384],
      ['nemotron-3-ultra-550b-a55b (NIM) (Max)', 'max', 16384],
    ]);

    const gemma = snap.models.find((m) => m.externalModelName === 'google/gemma-4-31b-it')!;
    expect(gemma.maxOutputTokens).toBeUndefined();

    const ollamaMax = snap.models.find((m) => m.name.endsWith('@max') && m.externalModelName === 'deepseek-v4')!;
    expect(ollamaMax.reasoningEffort).toBe('max');
    expect(ollamaMax.maxOutputTokens).toBe(32768);
  });

  it('applies vendor clamping, OpenRouter/DeepSeek/MiniMax wire shapes, and passthrough for unknown models', () => {
    const mk = (overrides: Partial<CustomModel>): CustomModel => ({
      name: 'models/test',
      displayName: 'Test',
      description: '',
      provider: 'openai',
      apiFormat: 'openai',
      apiKey: 'k',
      apiUrl: 'https://api.example.com/v1',
      externalModelName: 'custom-reasoner',
      reasoningEffort: 'xhigh',
      ...overrides,
    });

    // Xiaomi MiMo caps xhigh & max -> high
    expect(resolveEffectiveEffort('xiaomi', 'mimo-v2.6-pro', 'https://api.xiaomimimo.com/v1', 'xhigh')).toMatchObject({
      effective: 'high',
      redirected: true,
      source: 'static',
    });
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'xiaomi',
          apiUrl: 'https://api.xiaomimimo.com/v1',
          externalModelName: 'mimo-v2.6-pro',
          reasoningEffort: 'max',
        }),
        'openai',
        false,
      ),
    ).toMatchObject({ reasoning_effort: 'high' });

    // Ollama Cloud & GLM-5.3 clamp xhigh -> max, keep max -> max
    expect(resolveEffectiveEffort('ollama-cloud', 'deepseek-v4', 'https://ollama.com/v1', 'xhigh').effective).toBe(
      'max',
    );
    expect(resolveEffectiveEffort('zai', 'glm-5.3', 'https://api.z.ai/api/paas/v4', 'xhigh').effective).toBe('max');
    expect(resolveEffectiveEffort('zai', 'glm-5.2', 'https://api.z.ai/api/paas/v4', 'low').effective).toBe('high');

    // Kimi K3 clamps medium -> high and xhigh -> max
    expect(resolveEffectiveEffort('kimi-coding', 'kimi-k3', 'https://api.kimi.com/v1', 'medium').effective).toBe(
      'high',
    );
    expect(resolveEffectiveEffort('kimi-coding', 'kimi-k3', 'https://api.kimi.com/v1', 'xhigh').effective).toBe('max');

    // DeepSeek V4 sends thinking: { type: 'enabled' } alongside clamped effort
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'deepseek',
          apiUrl: 'https://api.deepseek.com/v1',
          externalModelName: 'deepseek-v4',
          reasoningEffort: 'xhigh',
        }),
        'openai',
        false,
      ),
    ).toMatchObject({ thinking: { type: 'enabled' }, reasoning_effort: 'max' });

    // OpenRouter wraps effort inside reasoning object
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'openrouter',
          apiUrl: 'https://openrouter.ai/api/v1',
          externalModelName: 'openai/gpt-5',
          reasoningEffort: 'xhigh',
        }),
        'openai',
        false,
      ),
    ).toEqual({ reasoning: { effort: 'xhigh', enabled: true }, stream: false });

    // MiniMax M3 uses adaptive thinking + reasoning_split on OpenAI format
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'minimax',
          apiUrl: 'https://api.minimax.io/v1',
          externalModelName: 'MiniMax-M3',
          reasoningEffort: 'high',
        }),
        'openai',
        false,
      ),
    ).toEqual({ thinking: { type: 'adaptive' }, reasoning_split: true, stream: false });
    expect(
      getProviderEffortRouteMap('minimax', 'MiniMax-M3', 'https://api.minimax.io/v1', 'openai').max.badgeText,
    ).toBe('→ 自适应');

    // MiniMax M3.1-Flash / M3 on Anthropic format emits adaptive thinking + output_config.effort (and clamps none -> low)
    for (const [reqEffort, expectedEffort] of [
      ['low', 'low'],
      ['xhigh', 'xhigh'],
      ['max', 'max'],
      ['none', 'low'],
    ] as const) {
      expect(
        applyRequestOptions(
          {},
          mk({
            provider: 'custom',
            apiFormat: 'anthropic',
            apiUrl: 'http://localhost:3000/anthropic',
            externalModelName: 'MiniMax-M3.1-Flash',
            reasoningEffort: reqEffort,
          }),
          'anthropic',
          false,
        ),
      ).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: expectedEffort } });
    }
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'minimax',
          apiFormat: 'anthropic',
          apiUrl: 'https://api.minimax.io/anthropic',
          externalModelName: 'MiniMax-M3.1-Flash',
          reasoningEffort: 'xhigh',
        }),
        'anthropic',
        false,
      ),
    ).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'xhigh' } });
    expect(
      getProviderEffortRouteMap('custom', 'MiniMax-M3.1-Flash', 'http://localhost:3000/anthropic', 'anthropic').xhigh
        .badgeText,
    ).toBeUndefined();

    // Claude 4.6 clamps xhigh -> max, Claude 4.7 distinguishes xhigh & max
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'anthropic',
          apiFormat: 'anthropic',
          apiUrl: 'https://api.anthropic.com',
          externalModelName: 'claude-opus-4-6',
          reasoningEffort: 'xhigh',
        }),
        'anthropic',
        false,
      ),
    ).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'max' } });
    expect(
      applyRequestOptions(
        {},
        mk({
          provider: 'anthropic',
          apiFormat: 'anthropic',
          apiUrl: 'https://api.anthropic.com',
          externalModelName: 'claude-opus-4-7',
          reasoningEffort: 'xhigh',
        }),
        'anthropic',
        false,
      ),
    ).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'xhigh' } });

    // Unknown relay / future model passes through verbatim
    expect(resolveEffectiveEffort('custom', 'future-model-2027', 'https://relay.example.com/v1', 'max')).toMatchObject({
      effective: 'max',
      redirected: false,
      source: 'passthrough',
    });
  });

  it('classifies reasoning HTTP 400 errors and extracts allowed levels without picking up thought_signature or tool schema errors', () => {
    const mimoErr = JSON.stringify({
      error: {
        message: "Param Incorrect: reasoning_effort must be one of 'none', 'low', 'medium' or 'high'.",
        type: 'invalid_request_error',
        param: 'reasoning_effort',
      },
    });
    expect(isReasoningRejectionError(400, mimoErr)).toBe(true);
    expect(parseAllowedEffortsFromError(mimoErr)).toEqual(['none', 'low', 'medium', 'high']);
    expect(computeNextDowngradeAttempt('xhigh', mimoErr)).toEqual({
      nextEffort: 'high',
      strip: false,
      learnedAllowed: ['none', 'low', 'medium', 'high'],
    });
    expect(isReasoningRejectionError(400, '{"error":{"message":"Invalid thought_signature on part"}}')).toBe(false);
    expect(isReasoningRejectionError(400, '{"error":{"message":"Tool schema parameters invalid minLength"}}')).toBe(
      false,
    );
  });

  it('auto-downgrades HTTP 400 enum rejections on unknown endpoints, caches the learned cap, and prepends a thought-only route notice', async () => {
    const seenEfforts: unknown[] = [];
    const upstream = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenEfforts.push(payload.reasoning_effort);
      if (payload.reasoning_effort === 'xhigh') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: {
              message: "Invalid parameter: reasoning_effort must be one of 'low', 'medium', 'high'.",
              param: 'reasoning_effort',
            },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'Final answer.' }, index: 0 }] })}\n\n`,
      );
      res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: {}, finish_reason: 'stop', index: 0 }] })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });

    const cfg: CustomModel = {
      name: 'models/hermes/custom/new-relay-model@xhigh',
      displayName: 'Relay (XHigh)',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'test-key',
      apiUrl: upstream,
      externalModelName: 'new-relay-model',
      reasoningEffort: 'xhigh',
    };

    const proxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        cfg,
        { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] },
        true,
        [cfg],
        false,
      );
    });

    const firstRes = await fetch(proxy);
    expect(firstRes.status).toBe(200);
    const sseText = await firstRes.text();
    expect(seenEfforts).toEqual(['xhigh', 'high']);
    expect(sseText).toContain('[思考强度路由]');
    expect(sseText).toContain('"thought":true');
    expect(sseText).toContain('Final answer.');
    // Ensure the route notice is inside a thought part and NOT concatenated into the visible text part.
    expect(sseText).not.toContain('[思考强度路由]Final answer');

    // Runtime learned cap should now be cached for UI previews and future turns without hitting HTTP 400 again
    const routes = getProviderEffortRouteMap('custom', 'new-relay-model', upstream, 'openai');
    expect(routes.xhigh).toMatchObject({ effective: 'high', redirected: true, source: 'runtime', badgeText: '→ High' });

    const secondRes = await fetch(proxy);
    expect(secondRes.status).toBe(200);
    await secondRes.text();
    expect(seenEfforts).toEqual(['xhigh', 'high', 'high']);
  });

  it('auto-strips unsupported reasoning_effort parameters on HTTP 400 and caches unsupported status', async () => {
    const seenPayloads: Record<string, unknown>[] = [];
    const upstream = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      seenPayloads.push(payload);
      if ('reasoning_effort' in payload) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: 'Unrecognized request argument supplied: reasoning_effort' },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK.' }, finish_reason: 'stop' }] }));
    });

    const cfg: CustomModel = {
      name: 'models/hermes/custom/no-effort-model@high',
      displayName: 'No Effort',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'test-key',
      apiUrl: upstream,
      externalModelName: 'no-effort-model',
      reasoningEffort: 'high',
    };

    const proxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        cfg,
        { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
        false,
        [cfg],
        false,
      );
    });

    const res1 = (await (await fetch(proxy)).json()) as {
      candidates: Array<{ content: { parts: Array<{ text?: string; thought?: boolean }> } }>;
    };
    expect(seenPayloads).toHaveLength(2);
    expect('reasoning_effort' in seenPayloads[0]).toBe(true);
    expect('reasoning_effort' in seenPayloads[1]).toBe(false);
    expect(res1.candidates[0].content.parts).toEqual([
      { text: expect.stringContaining('[思考强度路由]'), thought: true },
      { text: 'OK.' },
    ]);

    await fetch(proxy);
    expect(seenPayloads).toHaveLength(3);
    expect('reasoning_effort' in seenPayloads[2]).toBe(false);
  });

  it('formats compact model display names with short channel tags, handles duplicate short slugs, and supports rename-only updates', () => {
    expect(
      formatCompactModelDisplayName({
        modelKey: 'gemini-4-argon',
        scopeKey: 'vertex_express',
        providerId: 'gemini',
        providerName: 'Vertex Express (Gemini)',
        apiUrl: 'https://aiplatform.googleapis.com/v1/projects/p1/locations/global/publishers/google',
      }),
    ).toBe('gemini-4-argon (Vertex)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'mimo-v2.6-pro',
        scopeKey: 'openai',
        providerId: 'openai-api',
        providerName: '本地代理 (DeepSeek & MiMo)',
        apiUrl: 'http://localhost:3000/v1',
      }),
    ).toBe('mimo-v2.6-pro (local)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'minimax-m3.1-flash',
        scopeKey: 'openai',
        providerId: 'openai-api',
        providerName: 'local LMM',
        apiUrl: 'http://localhost:3000/v1',
      }),
    ).toBe('minimax-m3.1-flash (local)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'deepseek-r1',
        scopeKey: 'openai',
        providerId: 'openai-api',
        providerName: 'OpenAI API',
        apiUrl: 'http://127.0.0.1:8080/v1',
      }),
    ).toBe('deepseek-r1 (local)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'gpt-5',
        scopeKey: 'openai',
        providerId: 'openai-api',
        providerName: 'OpenAI API',
        apiUrl: 'https://api.openai.com/v1',
      }),
    ).toBe('gpt-5 (OpenAI)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'qwen3:8b',
        scopeKey: 'ollama',
        providerId: 'ollama',
        providerName: 'Ollama (Local)',
        apiUrl: 'http://127.0.0.1:11434/v1',
      }),
    ).toBe('qwen3:8b (Ollama-Local)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'qwen3-8b',
        scopeKey: 'lmstudio',
        providerId: 'lmstudio',
        providerName: 'LM Studio',
        apiUrl: 'http://127.0.0.1:1234/v1',
      }),
    ).toBe('qwen3-8b (LMStudio)');

    expect(
      formatCompactModelDisplayName({
        modelKey: 'z-ai/glm-5.3-flash',
        scopeKey: 'nvidia',
        providerId: 'nvidia',
        providerName: 'NVIDIA NIM',
        apiUrl: 'https://integrate.api.nvidia.com/v1',
      }),
    ).toBe('glm-5.3-flash (NIM)');

    // Duplicate short slugs in the same provider fall back to preserving namespace
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'OPENROUTER_API_KEY=sk-or-test123\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      `
providers:
  openrouter:
    name: OpenRouter
    models:
      openai/mimo-v2.6:
        thinking_levels: [low, high]
      xiaomi/mimo-v2.6:
        thinking_levels: [low, high]
`,
      'utf8',
    );
    const snap = loadHermesModels(dir);
    expect(snap.models.filter((m) => m.name.endsWith('@low')).map((m) => m.displayName)).toEqual([
      'openai/mimo-v2.6 (OR) (Low)',
      'xiaomi/mimo-v2.6 (OR) (Low)',
    ]);

    // Rename without mutating thinking_levels, then reset back to default compact name
    const renamed = updateModelConfig(dir, {
      scopeKey: 'openrouter',
      modelKey: 'xiaomi/mimo-v2.6',
      displayName: '小米 OR',
    });
    const renamedModel = renamed?.selectedModels.find((m) => m.modelKey === 'xiaomi/mimo-v2.6');
    expect(renamedModel?.displayName).toBe('小米 OR');
    expect(renamedModel?.thinkingMode).toBe('multi');
    expect(renamedModel?.thinkingLevels).toEqual(['low', 'high']);

    const reset = updateModelConfig(dir, {
      scopeKey: 'openrouter',
      modelKey: 'xiaomi/mimo-v2.6',
      displayName: '',
    });
    expect(reset?.selectedModels.find((m) => m.modelKey === 'xiaomi/mimo-v2.6')?.displayName).toBe(
      'xiaomi/mimo-v2.6 (OR)',
    );
  });

  it('guards negation prefixes in 400 enum parsing, walks 5 downgrade steps from max without upward re-clamp, and clamps legacy Anthropic budgets', async () => {
    expect(parseAllowedEffortsFromError('Invalid reasoning_effort: xhigh')).toEqual([]);
    expect(computeNextDowngradeAttempt('xhigh', 'Invalid reasoning_effort: xhigh')).toEqual({
      nextEffort: 'high',
      strip: false,
    });
    expect(computeNextDowngradeAttempt('max', "Unsupported value 'max' for reasoning_effort")).toEqual({
      nextEffort: 'xhigh',
      strip: false,
    });
    expect(
      parseAllowedEffortsFromError(
        "Invalid parameter reasoning_effort='xhigh': must be one of 'low', 'medium', 'high'",
      ),
    ).toEqual(['low', 'medium', 'high']);
    expect(computeNextDowngradeAttempt('xhigh', 'reasoning_effort is not supported: xhigh')).toEqual({
      strip: true,
    });

    // Legacy Anthropic clamps non-explicit thinking budget below max_tokens instead of throwing
    const legacyClaude: Record<string, unknown> = { max_tokens: 8192 };
    applyAnthropicThinkingPolicy(legacyClaude, 'claude-3-5-sonnet-20241022', 'high');
    expect(legacyClaude.thinking).toEqual({ type: 'enabled', budget_tokens: 8191 });

    // Built-in Anthropic-compatible URLs preserve /v1/messages
    expect(
      getProviderUrl('https://api.minimax.io/anthropic', 'MiniMax-M3', false, getTranslator('minimax', 'anthropic')),
    ).toBe('https://api.minimax.io/anthropic/v1/messages');
    expect(
      getProviderUrl(
        'https://api.lkeap.cloud.tencent.com/plan/anthropic',
        'claude',
        false,
        getTranslator('tencent-tokenplan', 'anthropic'),
      ),
    ).toBe('https://api.lkeap.cloud.tencent.com/plan/anthropic/v1/messages');

    // Full 5-step downgrade from 'max' to parameter strip on unknown endpoint
    const seenUnknown: Array<string | undefined> = [];
    const upstreamUnknown = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenUnknown.push(payload.reasoning_effort);
      if (payload.reasoning_effort !== undefined) {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            error: { message: `Invalid value '${payload.reasoning_effort}'`, param: 'reasoning_effort' },
          }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Recovered.' }, finish_reason: 'stop' }] }));
    });
    const cfgMax: CustomModel = {
      name: 'models/hermes/custom/max-strip@max',
      displayName: 'Max Strip',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'k',
      apiUrl: upstreamUnknown,
      externalModelName: 'max-strip-model',
      reasoningEffort: 'max',
    };
    const proxyUnknown = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        cfgMax,
        { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
        false,
        [cfgMax],
        false,
      );
    });
    expect((await fetch(proxyUnknown)).status).toBe(200);
    expect(seenUnknown).toEqual(['max', 'xhigh', 'high', 'medium', 'low', undefined]);

    // Static upward override (ollama-cloud xhigh -> max) must NOT re-clamp downward retries back to max
    const seenOllama: Array<string | undefined> = [];
    const upstreamOllama = await startMockServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(Buffer.from(c));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { reasoning_effort?: string };
      seenOllama.push(payload.reasoning_effort);
      if (payload.reasoning_effort === 'max' || payload.reasoning_effort === 'xhigh') {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({ error: { message: 'Unsupported reasoning_effort value', param: 'reasoning_effort' } }),
        );
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }));
    });
    const cfgOllama: CustomModel = {
      name: 'models/hermes/ollama-cloud/ds@xhigh',
      displayName: 'Ollama DS',
      description: '',
      provider: 'ollama-cloud',
      apiFormat: 'openai',
      apiKey: 'k',
      apiUrl: upstreamOllama,
      externalModelName: 'deepseek-v4',
      reasoningEffort: 'xhigh',
    };
    const proxyOllama = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        cfgOllama,
        { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
        false,
        [cfgOllama],
        false,
      );
    });
    expect((await fetch(proxyOllama)).status).toBe(200);
    expect(seenOllama).toEqual(['max', 'xhigh', 'high']);
  });

  it('prevents non-ASCII custom provider collisions, surfaces discovery 401 errors, fixes escape round-trips, and validates short tags', async () => {
    // Non-ASCII custom providers get unique slugs & distinct env vars
    const dir = makeTempDir();
    const p1 = saveCustomProvider(dir, {
      name: '我的中转站',
      baseUrl: 'https://relay1.example.com/v1',
      apiKey: 'sk-relay1-aaaa',
      apiMode: 'chat_completions',
    });
    const p2 = saveCustomProvider(dir, {
      name: '另一个中转站',
      baseUrl: 'https://relay2.example.com/v1',
      apiKey: 'sk-relay2-bbbb',
      apiMode: 'chat_completions',
    });
    expect(p1.keyEnv).not.toBe(p2.keyEnv);
    toggleProviderModel(dir, { scopeKey: '我的中转站', modelId: 'shared-model', isCustom: true, enabled: true });
    toggleProviderModel(dir, { scopeKey: '另一个中转站', modelId: 'shared-model', isCustom: true, enabled: true });
    const loaded = loadHermesModels(dir);
    expect(loaded.models).toHaveLength(2);
    expect(loaded.models[0].name).not.toBe(loaded.models[1].name);
    deleteCustomProvider(dir, '我的中转站');
    const afterDelete = loadHermesModels(dir);
    expect(afterDelete.models).toHaveLength(1);
    expect(afterDelete.models[0].apiKey).toBe('sk-relay2-bbbb');

    // Discovery short-circuits on 401 before trying alternate /models or static fallbacks
    let hitCount = 0;
    const authServer = await startMockServer((req, res) => {
      hitCount += 1;
      if (req.url === '/v1/models') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key' } }));
        return;
      }
      res.writeHead(404).end();
    });
    const authDiscovery = await discoverProviderModels({
      scopeKey: 'xiaomi',
      providerId: 'xiaomi',
      baseUrl: `${authServer}/v1`,
      apiKey: 'sk-bad-key',
    });
    expect(hitCount).toBe(1);
    expect(authDiscovery.success).toBe(false);
    expect(authDiscovery.error).toContain('401');

    // YAML & dotenv backslash escape round-trips and inline commas
    const yamlText = serializeYaml({
      win_path: 'C:\\new\\test',
      trailing_slash: 'C:\\',
      items: ['a,b', 'c'],
    });
    expect(parseYaml(yamlText)).toEqual({
      win_path: 'C:\\new\\test',
      trailing_slash: 'C:\\',
      items: ['a,b', 'c'],
    });
    expect(parseDotEnv('WIN_PATH="C:\\\\new\\\\test"\n')).toEqual({ WIN_PATH: 'C:\\new\\test' });

    // Every built-in non-custom provider has a unique short tag
    for (const def of HERMES_PROVIDERS) {
      if (def.id === 'custom') continue;
      expect(SHORT_PROVIDER_TAGS[def.id]).toBeTruthy();
    }
    expect(SHORT_PROVIDER_TAGS.ollama).not.toBe(SHORT_PROVIDER_TAGS['ollama-cloud']);
    expect(SHORT_PROVIDER_TAGS.minimax).not.toBe(SHORT_PROVIDER_TAGS['minimax-cn']);
    expect(SHORT_PROVIDER_TAGS['kimi-coding']).not.toBe(SHORT_PROVIDER_TAGS['kimi-coding-cn']);
  });

  it('builds groupedModels families with shared groupKey prefixes while keeping legacy slug matching', () => {
    const variants: CustomModel[] = [
      {
        name: 'models/hermes/xiaomi/mimo-v2.6-pro@low',
        displayName: 'mimo-v2.6-pro (MiMo) (Low)',
        description: '',
        provider: 'xiaomi',
        apiKey: 'k',
        apiUrl: 'https://api.xiaomimimo.com/v1',
        externalModelName: 'mimo-v2.6-pro',
        reasoningEffort: 'low',
      },
      {
        name: 'models/hermes/xiaomi/mimo-v2.6-pro@xhigh',
        displayName: 'mimo-v2.6-pro (MiMo) (XHigh)',
        description: '',
        provider: 'xiaomi',
        apiKey: 'k',
        apiUrl: 'https://api.xiaomimimo.com/v1',
        externalModelName: 'mimo-v2.6-pro',
        reasoningEffort: 'xhigh',
      },
      {
        name: 'models/hermes/nvidia/gemma-4@high',
        displayName: 'gemma-4 (NVIDIA) (High)',
        description: '',
        provider: 'nvidia',
        apiKey: 'k',
        apiUrl: 'https://integrate.api.nvidia.com/v1',
        externalModelName: 'google/gemma-4-31b-it',
        reasoningEffort: 'high',
      },
    ];
    expect(parseThinkingVariantName(variants[0].name)).toEqual({
      baseName: 'models/hermes/xiaomi/mimo-v2.6-pro',
      level: 'low',
    });
    const lowSlug = catalogModelSlug(variants[0], variants);
    const xhighSlug = catalogModelSlug(variants[1], variants);
    expect(lowSlug.endsWith('-low')).toBe(true);
    expect(xhighSlug.endsWith('-xhigh')).toBe(true);
    expect(lowSlug.slice(0, -'-low'.length)).toBe(xhighSlug.slice(0, -'-xhigh'.length));

    const legacyLow = legacyLocalModelSlug(variants[0]);
    expect(matchesModelSlug(variants[0], legacyLow, variants)).toBe(true);
    expect(resolveConfiguredSubagentModel(variants, legacyLow)).toBe(variants[0]);
    expect(resolveConfiguredSubagentModel(variants, localModelSlug(variants[1]))).toBe(variants[1]);

    const grouped = buildCustomGroupedModels([
      { name: variants[0].name, slug: lowSlug, displayName: variants[0].displayName },
      { name: variants[1].name, slug: xhighSlug, displayName: variants[1].displayName },
      { name: variants[2].name, slug: catalogModelSlug(variants[2], variants), displayName: variants[2].displayName },
    ]);
    const groupKey = lowSlug.slice(0, -'-low'.length);
    expect(Object.keys(grouped)).toEqual([groupKey]);
    expect(grouped[groupKey]).toEqual({
      displayName: 'mimo-v2.6-pro (MiMo)',
      supportedThinkingLevels: [
        { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
        { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' },
      ],
    });
    expect(grouped[groupKey].defaultThinkingSuffix).toBeUndefined();
  });

  it('defaults groupedModels to high when high is supported for both custom and native families', () => {
    const grouped = buildCustomGroupedModels([
      {
        name: 'models/hermes/xiaomi/mimo-v2.6-pro@low',
        slug: 'custom-mimo-low',
        displayName: 'mimo-v2.6-pro (MiMo) (Low)',
      },
      {
        name: 'models/hermes/xiaomi/mimo-v2.6-pro@medium',
        slug: 'custom-mimo-medium',
        displayName: 'mimo-v2.6-pro (MiMo) (Medium)',
      },
      {
        name: 'models/hermes/xiaomi/mimo-v2.6-pro@high',
        slug: 'custom-mimo-high',
        displayName: 'mimo-v2.6-pro (MiMo) (High)',
      },
      {
        name: 'models/hermes/xiaomi/limited-lite@low',
        slug: 'custom-limited-low',
        displayName: 'limited-lite (Low)',
      },
      {
        name: 'models/hermes/xiaomi/limited-lite@medium',
        slug: 'custom-limited-medium',
        displayName: 'limited-lite (Medium)',
      },
    ]);
    expect(grouped['custom-mimo']?.defaultThinkingSuffix).toBe('high');
    expect(grouped['custom-limited']?.defaultThinkingSuffix).toBeUndefined();

    const mergedWithoutCustom = mergeCloudCodeCatalog(
      {
        models: { 'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)' } },
        groupedModels: {
          'gemini-4-neon': {
            displayName: 'Gemini 4 Neon',
            supportedThinkingLevels: [
              { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
              { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
              { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
            ],
          },
          'legacy-two-level': {
            displayName: 'Legacy Two Level',
            supportedThinkingLevels: [
              { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
              { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
            ],
          },
        },
      },
      [],
    );
    const mergedGroups = mergedWithoutCustom.groupedModels as Record<string, { defaultThinkingSuffix?: string }>;
    expect(mergedGroups['gemini-4-neon']?.defaultThinkingSuffix).toBe('high');
    expect(mergedGroups['legacy-two-level']?.defaultThinkingSuffix).toBeUndefined();
  });

  it('loads idle_timeout and timeout from hermes_models.yaml (seconds -> ms)', () => {
    const dir = makeTempDir();
    fs.writeFileSync(path.join(dir, '.env'), 'XIAOMI_API_KEY=sk-mimo-test\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      [
        'providers:',
        '  xiaomi:',
        '    base_url: https://api.xiaomimimo.com/v1',
        '    api_mode: chat_completions',
        '    key_env: XIAOMI_API_KEY',
        '    idle_timeout: 180',
        '    models:',
        '      mimo-v2.6-pro:',
        '        timeout: 300',
        '        thinking_levels: off',
      ].join('\n'),
      'utf8',
    );
    const loaded = loadHermesModels(dir);
    expect(loaded.models).toHaveLength(1);
    expect(loaded.models[0].timeout).toBe(300_000);
    expect(loaded.models[0].idleTimeout).toBe(180_000);
  });

  it('parses top-level input_modalities, effort.supported_levels, and model name during OpenAI discovery', async () => {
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
                id: 'custom-reasoner-vision',
                name: 'Custom Reasoner V2',
                input_modalities: ['text', 'image'],
                output_modalities: ['text'],
                effort: { supported_levels: ['low', 'high'] },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const res = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'deepseek',
      providerId: 'deepseek',
      baseUrl: `${baseUrl}/v1`,
      apiKey: 'sk-ds-test',
      forceRefresh: true,
    });
    expect(res.success).toBe(true);
    expect(res.models.find((m) => m.id === 'deepseek-flash')).toMatchObject({
      displayName: 'DeepSeek-V4.1-Flash',
      contextWindow: 1048576,
      maxOutputTokens: 393216,
      supportsThinking: true,
      supportsVision: true,
      isChatModel: true,
    });
    expect(res.models.find((m) => m.id === 'custom-reasoner-vision')).toMatchObject({
      displayName: 'Custom Reasoner V2',
      supportsThinking: true,
      supportsVision: true,
      isChatModel: true,
    });
  });

  it('classifies OpenAI model types via non-chat blocklist instead of dropping type=model/multimodal/chat_completion', async () => {
    const dir = makeTempDir();
    const baseUrl = await startMockServer((req, res) => {
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'deepseek-v4.1-flash-1214', type: 'model' },
              { id: 'glm-5.4', type: 'multimodal', output_modalities: ['text/plain'] },
              { id: 'minimax-m4', type: 'chat_completion' },
              { id: 'custom-embed', type: 'embedding' },
              { id: 'custom-gen-img', type: 'image-generation' },
              { id: 'custom-tts-only', type: 'tts' },
              { id: 'image-only-out', type: 'model', output_modalities: ['image'] },
              { id: 'qwen-audio-3.1-tts-next', type: 'model' },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });

    const res = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'mayi-test',
      providerId: 'custom',
      baseUrl: `${baseUrl}/v1`,
      apiKey: 'sk-test-mayi',
      forceRefresh: true,
    });
    expect(res.success).toBe(true);
    expect(res.models.find((m) => m.id === 'deepseek-v4.1-flash-1214')?.isChatModel).toBe(true);
    expect(res.models.find((m) => m.id === 'glm-5.4')?.isChatModel).toBe(true);
    expect(res.models.find((m) => m.id === 'minimax-m4')?.isChatModel).toBe(true);
    expect(res.models.find((m) => m.id === 'custom-embed')?.isChatModel).toBe(false);
    expect(res.models.find((m) => m.id === 'custom-gen-img')?.isChatModel).toBe(false);
    expect(res.models.find((m) => m.id === 'custom-tts-only')?.isChatModel).toBe(false);
    expect(res.models.find((m) => m.id === 'image-only-out')?.isChatModel).toBe(false);
    expect(res.models.find((m) => m.id === 'qwen-audio-3.1-tts-next')?.isChatModel).toBe(false);
  });

  it('exposes separate Google AI Studio and Google Vertex Express presets with <PROJECT_ID> guard and legacy coexistence', async () => {
    expect(HERMES_PROVIDERS.some((p) => p.id === 'gemini' && p.name === 'Google AI Studio')).toBe(true);
    const vertexPreset = HERMES_PROVIDERS.find((p) => p.id === 'vertex-express');
    expect(vertexPreset).toBeDefined();
    expect(vertexPreset?.defaultBaseUrl).toBe(VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL);
    expect(SHORT_PROVIDER_TAGS['vertex-express']).toBe('Vertex');
    expect(hasUnreplacedUrlPlaceholder(VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL)).toBe(true);
    expect(
      hasUnreplacedUrlPlaceholder(
        'https://aiplatform.googleapis.com/v1beta1/projects/my-gcp-123/locations/global/publishers/google',
      ),
    ).toBe(false);

    const dir = makeTempDir();
    // Unreplaced <PROJECT_ID> template is rejected cleanly before writing files or calling network
    expect(() =>
      saveProviderCredentials(dir, {
        scopeKey: 'vertex-express',
        apiKey: 'AQ.DemoVertexKey9999',
        baseUrl: VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL,
      }),
    ).toThrow(/<PROJECT_ID>/);

    const blockedDiscovery = await discoverProviderModels({
      dataDirectory: dir,
      scopeKey: 'vertex-express',
      providerId: 'vertex-express',
      baseUrl: VERTEX_EXPRESS_GLOBAL_TEMPLATE_URL,
      apiKey: 'AQ.DemoVertexKey9999',
      apiMode: 'gemini_native',
    });
    expect(blockedDiscovery.success).toBe(false);
    expect(blockedDiscovery.error).toContain('<PROJECT_ID>');

    // Legacy YAML with vertex_express using provider: gemini + GEMINI_API_KEY/GEMINI_BASE_URL
    // must keep working while still surfacing a clean, unclaimed Google AI Studio card (GOOGLE_API_KEY).
    fs.writeFileSync(
      path.join(dir, '.env'),
      'GEMINI_API_KEY=AQ.LegacyVertexKey1234\nGEMINI_BASE_URL=https://aiplatform.googleapis.com/v1beta1/projects/demo-proj/locations/global/publishers/google\n',
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'hermes_models.yaml'),
      [
        'providers:',
        '  vertex_express:',
        '    name: Vertex Express (Gemini)',
        '    provider: gemini',
        '    base_url: ${GEMINI_BASE_URL}',
        '    key_env: GEMINI_API_KEY',
        '    api_mode: gemini_native',
        '    models:',
        '      gemini-4-argon:',
        '        thinking_levels: [low, medium, high]',
      ].join('\n'),
      'utf8',
    );
    const states = listProviderStates(dir);
    const vertexCard = states.find((p) => p.scopeKey === 'vertex_express');
    const studioCard = states.find((p) => p.scopeKey === 'gemini');
    expect(vertexCard?.providerId).toBe('vertex-express');
    expect(vertexCard?.hasApiKey).toBe(true);
    expect(studioCard).toBeDefined();
    expect(studioCard?.name).toBe('Google AI Studio');
    expect(studioCard?.keyEnv).toBe('GOOGLE_API_KEY');
    expect(studioCard?.hasApiKey).toBe(false);
    expect(studioCard?.baseUrl).toBe('https://generativelanguage.googleapis.com/v1beta');

    // Saving an AI Studio key must write GOOGLE_API_KEY without clobbering vertex_express's GEMINI_API_KEY
    saveProviderCredentials(dir, {
      scopeKey: 'gemini',
      apiKey: 'AIzaSyDemoStudioKey1234567890',
    });
    const envAfter = parseDotEnv(fs.readFileSync(path.join(dir, '.env'), 'utf8'));
    expect(envAfter.GOOGLE_API_KEY).toBe('AIzaSyDemoStudioKey1234567890');
    expect(envAfter.GEMINI_API_KEY).toBe('AQ.LegacyVertexKey1234');

    // Overriding Google AI Studio card with a Vertex URL must keep its preset identity & defaultBaseUrl intact
    const studioOverridden = saveProviderCredentials(dir, {
      scopeKey: 'gemini',
      baseUrl: 'https://aiplatform.googleapis.com/v1beta1/projects/demo-proj/locations/global/publishers/google',
    });
    expect(studioOverridden?.providerId).toBe('gemini');
    expect(studioOverridden?.defaultBaseUrl).toBe('https://generativelanguage.googleapis.com/v1beta');
    expect(studioOverridden?.baseUrl).toBe(
      'https://aiplatform.googleapis.com/v1beta1/projects/demo-proj/locations/global/publishers/google',
    );
    expect(studioOverridden?.isBaseUrlOverridden).toBe(true);
  });

  it('falls back to static Gemini catalog when Vertex Express /models returns 401 OAuth2-only, while rejecting real auth failures', async () => {
    const oauthOnlyServer = await startMockServer((_req, res) => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(
        JSON.stringify({
          error: {
            code: 401,
            message:
              'API keys are not supported by this API. Expected OAuth2 access token or other authentication credentials that assert a principal.',
          },
        }),
      );
    });
    const okFallback = await discoverProviderModels({
      scopeKey: 'vertex-express',
      providerId: 'vertex-express',
      baseUrl: `${oauthOnlyServer}/v1beta1/publishers/google`,
      apiKey: 'AQ.DemoVertexKey9999',
      apiMode: 'gemini_native',
    });
    expect(okFallback.success).toBe(true);
    expect(okFallback.usedFallback).toBe(true);
    expect(okFallback.models.some((m) => m.id === 'gemini-4-argon')).toBe(true);
    expect(okFallback.models.some((m) => m.id === 'gemini-3.8-flash')).toBe(true);

    // Without an API key, 401 must still fail
    const missingKey = await discoverProviderModels({
      scopeKey: 'vertex-express',
      providerId: 'vertex-express',
      baseUrl: `${oauthOnlyServer}/v1beta1/publishers/google`,
      apiKey: '',
      apiMode: 'gemini_native',
    });
    expect(missingKey.success).toBe(false);

    // Real 403 permission denied must still fail loudly
    const forbiddenServer = await startMockServer((_req, res) => {
      res.writeHead(403, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 403, message: 'PERMISSION_DENIED: invalid key' } }));
    });
    const forbiddenRes = await discoverProviderModels({
      scopeKey: 'vertex-express',
      providerId: 'vertex-express',
      baseUrl: `${forbiddenServer}/v1beta1/publishers/google`,
      apiKey: 'AIzaWrongSurfaceKey',
      apiMode: 'gemini_native',
    });
    expect(forbiddenRes.success).toBe(false);
  });

  it('caches loadHermesModels across unchanged calls and invalidates on file, writer, or process.env updates', () => {
    const dir = makeTempDir();
    const envVar = 'AGY_TEST_CACHE_KEY_FIXTURE';
    const prevEnv = process.env[envVar];
    process.env[envVar] = 'fixture-secret-alpha-1234';

    try {
      const yamlFile = path.join(dir, 'hermes_models.yaml');
      fs.writeFileSync(
        yamlFile,
        [
          'providers:',
          '  openai:',
          '    base_url: https://api.example.invalid/v1',
          `    key_env: ${envVar}`,
          '    models:',
          '      demo-model:',
          '        display_name: Cached Demo',
          '        thinking_levels: off',
        ].join('\n'),
        'utf8',
      );

      const baseStats = getHermesConfigCacheStats();
      const first = loadHermesModels(dir);
      expect(getHermesConfigCacheStats().misses).toBe(baseStats.misses + 1);
      expect(first.models).toHaveLength(1);
      expect(first.models[0].displayName).toBe('Cached Demo');
      expect(first.models[0].apiKey).toBe('fixture-secret-alpha-1234');

      // Mutating the returned snapshot must never poison the resident cache.
      first.models[0].displayName = 'Mutated Outside';
      first.models.push({ ...first.models[0], name: 'models/injected' });

      const beforeSecond = getHermesConfigCacheStats();
      const second = loadHermesModels(dir);
      expect(getHermesConfigCacheStats().hits).toBe(beforeSecond.hits + 1);
      expect(getHermesConfigCacheStats().misses).toBe(beforeSecond.misses);
      expect(second.models).toHaveLength(1);
      expect(second.models[0].displayName).toBe('Cached Demo');

      // Changing a tracked process.env variable invalidates the cached snapshot automatically.
      process.env[envVar] = 'fixture-secret-beta-5678';
      const beforeEnvChange = getHermesConfigCacheStats();
      const afterEnvChange = loadHermesModels(dir);
      expect(getHermesConfigCacheStats().misses).toBe(beforeEnvChange.misses + 1);
      expect(afterEnvChange.models[0].apiKey).toBe('fixture-secret-beta-5678');

      // Atomic writes through configWriter invalidate immediately even within the same millisecond.
      upsertDotEnvVars(dir, { [envVar]: 'fixture-secret-gamma-9012' });
      const beforeDotEnvWrite = getHermesConfigCacheStats();
      const afterDotEnvWrite = loadHermesModels(dir);
      expect(getHermesConfigCacheStats().misses).toBe(beforeDotEnvWrite.misses + 1);
      expect(afterDotEnvWrite.models[0].apiKey).toBe('fixture-secret-gamma-9012');

      // Subsequent unchanged call hits the refreshed cache entry again.
      const beforeCachedAgain = getHermesConfigCacheStats();
      const cachedAgain = loadHermesModels(dir);
      expect(getHermesConfigCacheStats().hits).toBe(beforeCachedAgain.hits + 1);
      expect(getHermesConfigCacheStats().misses).toBe(beforeCachedAgain.misses);
      expect(cachedAgain.models[0].apiKey).toBe('fixture-secret-gamma-9012');

      // Explicit invalidation forces a fresh disk read.
      invalidateHermesModelsCache(dir);
      const beforeExplicit = getHermesConfigCacheStats();
      loadHermesModels(dir);
      expect(getHermesConfigCacheStats().misses).toBe(beforeExplicit.misses + 1);
    } finally {
      if (prevEnv === undefined) delete process.env[envVar];
      else process.env[envVar] = prevEnv;
      invalidateHermesModelsCache(dir);
    }
  });
});
