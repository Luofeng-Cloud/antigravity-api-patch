import * as nodeCrypto from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as http from 'node:http';
import * as zlib from 'node:zlib';
import { tmpdir } from 'node:os';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { listenProxy } from '../proxy/listen';
import { CloudCodeRouting } from '../proxy/cloudCodeRouting';
import {
  DEFAULT_NATIVE_ORCHESTRATOR_ROLES,
  EXTRA_NATIVE_ORCHESTRATOR_ROLES,
  ensureNativeI18nFlag,
  ensureNonEmptyCatalogRoleIntersection,
  ensureOrchestratorSelectionFlag,
  extractEnabledCatalogRoleCandidates,
  mergeCloudCodeCatalog,
  mergeOrchestratorModelRoles,
} from '../proxy/modelCatalog';
import * as modelCatalog from '../proxy/modelCatalog';
import * as modelUtils from '../proxy/modelUtils';
import * as modelIdentity from '../modelIdentity';
import * as customRequest from '../proxy/customRequest';
import * as loopbackSecurity from '../proxy/loopbackSecurity';
import * as subagentRoutingModule from '../proxy/subagentRouting';
import * as subagentModels from '../proxy/subagentModels';
import * as nativeSubagentResponse from '../proxy/nativeSubagentResponse';
import { loadHermesModels } from '../hermes/configLoader';
import { listProviderStates, toggleProviderModel, updateModelConfig } from '../hermes/configWriter';
import type { ProxyStartOptions } from '../proxy';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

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
    if (path.dirname(directory) !== path.resolve(tmpdir()) || !path.basename(directory).startsWith('agy-orch-roles-')) {
      throw new Error('Unexpected fixture cleanup path');
    }
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-orch-roles-'));
  directories.push(directory);
  return directory;
}

async function serve(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  return `http://127.0.0.1:${await listenProxy(server, 0)}`;
}

async function proxyFixture(
  upstream: string,
  models: Record<string, unknown>[],
  ideCloudCodeRouting = false,
  lookup?: ConstructorParameters<typeof CloudCodeRouting>[1],
) {
  const directory = makeTempDir();
  const forwarded: { target: string; headers: http.OutgoingHttpHeaders }[] = [];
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
      request: (target: URL, options: http.RequestOptions, callback: (response: http.IncomingMessage) => void) => {
        forwarded.push({ target: target.href, headers: { ...options.headers } });
        return http.request(new URL(target.pathname + target.search, upstream), options, callback);
      },
    },
    fs,
    path,
    crypto: nodeCrypto,
    zlib,
    electron: { app: { getAppPath: () => path.resolve('scratch/orchestrator-roles-fixture') } },
    'electron-log': log,
    './proxy/shared': { startCleanupInterval: vi.fn(), stopCleanupInterval: vi.fn() },
    './proxy/modelUtils': modelUtils,
    './proxy/modelCatalog': modelCatalog,
    './modelIdentity': modelIdentity,
    './hermes/configLoader': {
      loadHermesModels: () => ({
        models,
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
    './proxy/cloudCodeRouting': {
      CloudCodeRouting: class extends CloudCodeRouting {
        constructor() {
          super(Date.now, lookup);
        }
      },
    },
    './proxy/customRequest': customRequest,
    './proxy/loopbackSecurity': loopbackSecurity,
    './proxy/listen': {
      getRequiredProxyPort: () => undefined,
      listenProxy: (server: http.Server) => listenProxy(server, 0),
    },
  };
  const module = {
    exports: {} as { startProxy(options: ProxyStartOptions): Promise<number>; stopProxy(): Promise<void> },
  };
  runInNewContext(compiledProxy, {
    module,
    exports: module.exports,
    URL,
    Buffer,
    AbortController,
    process,
    setTimeout,
    clearTimeout,
    require: (id: string) => {
      if (!Object.hasOwn(dependencies, id)) throw new Error(`Unexpected proxy dependency: ${id}`);
      return dependencies[id];
    },
  });
  proxies.push(module.exports);
  return {
    url: `http://127.0.0.1:${await module.exports.startProxy({ dataDirectory: directory, ideCloudCodeRouting })}`,
    directory,
    forwarded,
    log,
  };
}

function post(url: string, body = '{}') {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const request = http.request(
      url,
      {
        method: 'POST',
        headers: {
          authorization: 'Bearer fixture-token',
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(body)),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('end', () =>
          resolve({ status: response.statusCode || 0, headers: response.headers, body: Buffer.concat(chunks) }),
        );
        response.on('error', reject);
      },
    );
    request.setTimeout(3000, () => request.destroy(new Error('Request timed out')));
    request.on('error', reject);
    request.end(body);
  });
}

describe('mergeOrchestratorModelRoles', () => {
  const sampleResponse = () => ({
    experimentIds: ['101', '202'],
    flags: [
      { name: 'use-aicode-mendel', boolValue: false },
      {
        name: 'orchestrator-model-roles',
        flagId: '42',
        stringValue: JSON.stringify({
          orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
          executors: ['gemini-4-hydrogen'],
        }),
      },
      { name: 'other-flag', intValue: '7' },
    ],
  });

  it('appends opted-in catalog IDs to requested roles only, keeping existing order and other flags intact', () => {
    const upstream = sampleResponse();
    const orchOnly = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['custom-planner'],
      executors: [],
    });
    expect(orchOnly.changed).toBe(true);
    const flags = (orchOnly.payload as { flags: Record<string, unknown>[] }).flags;
    expect(flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(flags[2]).toEqual({ name: 'other-flag', intValue: '7' });
    expect(flags[1].flagId).toBe('42');
    expect(JSON.parse(flags[1].stringValue as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5', 'custom-planner'],
      executors: ['gemini-4-hydrogen'],
    });

    const execOnly = mergeOrchestratorModelRoles(upstream, {
      orchestrators: [],
      executors: ['custom-worker'],
    });
    expect(execOnly.changed).toBe(true);
    const execFlags = (execOnly.payload as { flags: Record<string, unknown>[] }).flags;
    expect(JSON.parse(execFlags[1].stringValue as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
      executors: ['gemini-4-hydrogen', 'custom-worker'],
    });
  });

  it('supports snake_case string_value while preserving field name', () => {
    const upstream = {
      flags: [
        {
          name: 'orchestrator-model-roles',
          string_value: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
        },
      ],
    };
    const merged = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['custom-a'],
      executors: ['custom-b'],
    });
    expect(merged.changed).toBe(true);
    const flag = (merged.payload as { flags: Record<string, unknown>[] }).flags[0];
    expect(flag.stringValue).toBeUndefined();
    expect(JSON.parse(flag.string_value as string)).toEqual({
      orchestrators: ['gemini-4-neon', 'custom-a'],
      executors: ['gemini-4-hydrogen', 'custom-b'],
    });
  });

  it('adds no duplicates and never reorders or removes existing entries', () => {
    const upstream = sampleResponse();
    const alreadyPresent = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
      executors: ['gemini-4-hydrogen'],
    });
    expect(alreadyPresent.changed).toBe(false);
    expect(alreadyPresent.payload).toBe(upstream);

    const mixed = mergeOrchestratorModelRoles(upstream, {
      orchestrators: ['claude-opus-5-5', 'custom-new', 'custom-new'],
      executors: ['gemini-4-hydrogen', 'custom-exec', 'custom-exec'],
    });
    expect(mixed.changed).toBe(true);
    const parsed = JSON.parse((mixed.payload as { flags: Record<string, unknown>[] }).flags[1].stringValue as string);
    expect(parsed.orchestrators).toEqual(['gemini-4-neon', 'claude-opus-5-5', 'custom-new']);
    expect(parsed.executors).toEqual(['gemini-4-hydrogen', 'custom-exec']);
  });

  it('synthesizes orchestrator-model-roles from built-in defaults when upstream flags omit it', () => {
    const roles = { orchestrators: ['custom-a'], executors: ['custom-b'] };
    const camel = mergeOrchestratorModelRoles({ flags: [{ name: 'other-flag', stringValue: '{}' }] }, roles);
    expect(camel.changed).toBe(true);
    const camelFlags = (camel.payload as { flags: Record<string, unknown>[] }).flags;
    expect(camelFlags).toHaveLength(2);
    expect(camelFlags[1].name).toBe('orchestrator-model-roles');
    expect(JSON.parse(camelFlags[1].stringValue as string)).toEqual({
      orchestrators: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators, 'custom-a'],
      executors: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, 'custom-b'],
    });

    const snake = mergeOrchestratorModelRoles({ flags: [{ name: 'other-flag', bool_value: true }] }, roles);
    expect(snake.changed).toBe(true);
    const snakeFlags = (snake.payload as { flags: Record<string, unknown>[] }).flags;
    expect(snakeFlags[1].stringValue).toBeUndefined();
    expect(JSON.parse(snakeFlags[1].string_value as string)).toEqual({
      orchestrators: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators, 'custom-a'],
      executors: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, 'custom-b'],
    });
  });

  it('pins use-aicode-mendel to false (camelCase and snake_case) so LS stays on proxied listExperiments', () => {
    const roles = { orchestrators: [], executors: ['custom-mimo'] };

    // Case 1: upstream omits orchestrator-model-roles but enables use-aicode-mendel
    const synth = mergeOrchestratorModelRoles(
      {
        flags: [
          { name: 'use-aicode-mendel', boolValue: true },
          { name: 'other', boolValue: true },
        ],
      },
      roles,
    );
    expect(synth.changed).toBe(true);
    const synthFlags = (synth.payload as { flags: Record<string, unknown>[] }).flags;
    expect(synthFlags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(synthFlags[1]).toEqual({ name: 'other', boolValue: true });
    expect(synthFlags[2].name).toBe('orchestrator-model-roles');

    // Case 2: upstream includes orchestrator-model-roles + snake_case use-aicode-mendel: true
    const existing = mergeOrchestratorModelRoles(
      {
        flags: [
          { name: 'use-aicode-mendel', bool_value: true },
          {
            name: 'orchestrator-model-roles',
            string_value: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
          },
        ],
      },
      roles,
    );
    expect(existing.changed).toBe(true);
    const existingFlags = (existing.payload as { flags: Record<string, unknown>[] }).flags;
    expect(existingFlags[0]).toEqual({ name: 'use-aicode-mendel', bool_value: false });
    expect(JSON.parse(existingFlags[1].string_value as string).executors).toEqual(['gemini-4-hydrogen', 'custom-mimo']);

    // Case 3: role IDs already present, but use-aicode-mendel flipped to true -> still pins to false
    const alreadyMerged = mergeOrchestratorModelRoles(
      {
        flags: [
          { name: 'use-aicode-mendel', boolValue: true },
          {
            name: 'orchestrator-model-roles',
            stringValue: JSON.stringify({
              orchestrators: ['gemini-4-neon'],
              executors: ['gemini-4-hydrogen', 'custom-mimo'],
            }),
          },
        ],
      },
      roles,
    );
    expect(alreadyMerged.changed).toBe(true);
    expect((alreadyMerged.payload as { flags: Record<string, unknown>[] }).flags[0]).toEqual({
      name: 'use-aicode-mendel',
      boolValue: false,
    });
  });

  it('leaves response unchanged when flag is malformed or response has unexpected shape', () => {
    const roles = { orchestrators: ['custom-a'], executors: ['custom-b'] };
    const cases: unknown[] = [
      null,
      [],
      {},
      { flags: 'not-an-array' },
      { flags: [{ name: 'orchestrator-model-roles', boolValue: true }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{not-valid-json' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '[]' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":["a"]}' }] },
      { flags: [{ name: 'orchestrator-model-roles', stringValue: '{"orchestrators":"a","executors":[]}' }] },
    ];
    for (const payload of cases) {
      const result = mergeOrchestratorModelRoles(payload, roles);
      expect(result.changed).toBe(false);
      expect(result.payload).toBe(payload);
    }
  });
});

describe('native_roles configuration and Settings UI writer', () => {
  it('parses, deduplicates, validates and allows model-level opt-out of provider default native_roles', () => {
    const directory = makeTempDir();
    fs.writeFileSync(
      path.join(directory, 'hermes_models.yaml'),
      [
        'providers:',
        '  demo:',
        '    name: Demo',
        '    base_url: http://127.0.0.1:9999/v1',
        '    api_mode: chat_completions',
        '    native_roles: [executor]',
        '    models:',
        '      planner-alpha:',
        '        native_roles: [orchestrator]',
        '      dual-gamma:',
        '        native_roles: [orchestrator, executor, orchestrator, planner]',
        '      inherited-beta: {}',
        '      opted-out-delta:',
        '        native_roles: []',
        '',
      ].join('\n'),
      'utf8',
    );
    const snapshot = loadHermesModels(directory);
    expect(snapshot.warnings).toEqual([]);
    const bySlug = (slug: string) => snapshot.models.find((model) => model.name.endsWith(`/${slug}`));
    expect(bySlug('planner-alpha')?.nativeRoles).toEqual(['orchestrator']);
    expect(bySlug('dual-gamma')?.nativeRoles).toEqual(['orchestrator', 'executor']);
    expect(bySlug('inherited-beta')?.nativeRoles).toEqual(['executor']);
    expect(bySlug('opted-out-delta')?.nativeRoles).toBeUndefined();
    expect(snapshot.redactedModels.find((model) => model.name === bySlug('dual-gamma')?.name)?.nativeRoles).toEqual([
      'orchestrator',
      'executor',
    ]);
  });

  it('persists nativeRoles updates via updateModelConfig and surfaces them in listProviderStates', () => {
    const directory = makeTempDir();
    toggleProviderModel(directory, { scopeKey: 'deepseek', modelId: 'deepseek-chat', enabled: true });

    updateModelConfig(directory, {
      scopeKey: 'deepseek',
      modelKey: 'deepseek-chat',
      nativeRoles: ['executor', 'orchestrator'],
    });

    const afterEnable = listProviderStates(directory).find((p) => p.scopeKey === 'deepseek');
    expect(afterEnable?.selectedModels[0]?.nativeRoles).toEqual(['orchestrator', 'executor']);
    expect(loadHermesModels(directory).models[0]?.nativeRoles).toEqual(['orchestrator', 'executor']);

    updateModelConfig(directory, {
      scopeKey: 'deepseek',
      modelKey: 'deepseek-chat',
      nativeRoles: [],
    });

    const afterClear = listProviderStates(directory).find((p) => p.scopeKey === 'deepseek');
    expect(afterClear?.selectedModels[0]?.nativeRoles).toBeUndefined();
    expect(loadHermesModels(directory).models[0]?.nativeRoles).toBeUndefined();
  });
});

describe('Cloud Code /v1internal:listExperiments proxy boundary', () => {
  const makeModel = (
    name: string,
    externalModelName: string,
    extra: Record<string, unknown> = {},
  ): Record<string, unknown> => ({
    name,
    displayName: externalModelName,
    description: '',
    provider: 'openai',
    apiUrl: 'https://provider.example/v1',
    apiKey: 'secret-key',
    externalModelName,
    enabled: true,
    ...extra,
  });

  it('exposes all built-in native models and allocates no identities when no enabled custom model opts in', async () => {
    const rawUpstream = JSON.stringify({
      flags: [
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
        },
        { name: 'use-aicode-mendel', boolValue: true },
      ],
    });
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(rawUpstream);
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/ordinary', 'ordinary-model'),
      makeModel('models/disabled-opted', 'disabled-model', {
        enabled: false,
        nativeRoles: ['orchestrator', 'executor'],
      }),
    ]);

    for (let poll = 0; poll < 3; poll++) {
      const result = await post(`${proxy.url}/v1internal:listExperiments`);
      expect(result.status).toBe(200);
      const parsed = JSON.parse(result.body.toString('utf8')) as { flags: Record<string, unknown>[] };
      expect(parsed.flags[1]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
      expect(JSON.parse(parsed.flags[0].stringValue as string)).toEqual({
        orchestrators: ['gemini-4-neon', ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators],
        executors: ['gemini-4-hydrogen', ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors],
      });
    }
    // Even with built-in role expansion and a disabled model carrying nativeRoles, no identity lock/file is created.
    expect(fs.readdirSync(proxy.directory).filter((name) => name.startsWith('custom_model_identities'))).toEqual([]);
  });

  it('synthesizes orchestrator-model-roles with all built-in models when upstream omits it and no custom model opts in', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ flags: [{ name: 'use-aicode-mendel', boolValue: true }] }));
      });
    });
    const proxy = await proxyFixture(upstream, []);

    const result = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(result.status).toBe(200);
    const flags = (JSON.parse(result.body.toString('utf8')) as { flags: Record<string, unknown>[] }).flags;
    expect(flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(flags[1].name).toBe('orchestrator-model-roles');
    expect(JSON.parse(flags[1].stringValue as string)).toEqual({
      orchestrators: [
        ...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
        ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
      ],
      executors: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors],
    });
    expect(fs.readdirSync(proxy.directory).filter((name) => name.startsWith('custom_model_identities'))).toEqual([]);
  });

  it('appends exact catalog IDs for opted-in roles only on the same cloudCodeRouting route', async () => {
    const upstreamExperiments = {
      experimentIds: ['9001'],
      flags: [
        { name: 'use-aicode-mendel', boolValue: false },
        {
          name: 'orchestrator-model-roles',
          stringValue: JSON.stringify({
            orchestrators: ['gemini-4-neon', 'claude-opus-5-5'],
            executors: ['gemini-4-hydrogen'],
          }),
        },
        { name: 'keep-me', stringValue: 'untouched' },
      ],
    };
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url?.includes('/v1internal:fetchAvailableModels')) {
          res.end(JSON.stringify({ models: { 'gemini-4-neon': { displayName: 'Gemini 4 Neon' } } }));
          return;
        }
        res.end(JSON.stringify(upstreamExperiments));
      });
    });
    const lookup = vi.fn().mockResolvedValue({ status: 200, body: { paidTier: { usesGcpTos: true } } });
    const proxy = await proxyFixture(
      upstream,
      [
        makeModel('models/orch-only', 'planner-alpha', { nativeRoles: ['orchestrator'] }),
        makeModel('models/exec-only', 'worker-beta', { nativeRoles: ['executor'] }),
        makeModel('models/both-roles', 'dual-gamma', { nativeRoles: ['orchestrator', 'executor'] }),
        makeModel('models/default-off', 'plain-delta'),
        makeModel('models/disabled-dual', 'disabled-eps', {
          enabled: false,
          nativeRoles: ['orchestrator', 'executor'],
        }),
      ],
      true,
      lookup,
    );

    const catalogRes = await post(`${proxy.url}/v1internal:fetchAvailableModels`);
    expect(catalogRes.status).toBe(200);
    const catalogModels = Object.keys(
      (JSON.parse(catalogRes.body.toString('utf8')) as { models: Record<string, unknown> }).models,
    );

    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(expRes.status).toBe(200);
    expect(proxy.log.error).not.toHaveBeenCalled();

    expect(proxy.forwarded.map((entry) => entry.target)).toEqual([
      'https://cloudcode-pa.googleapis.com/v1internal:fetchAvailableModels',
      'https://cloudcode-pa.googleapis.com/v1internal:listExperiments',
    ]);
    expect(proxy.forwarded[1].headers['accept-encoding']).toBeUndefined();

    const parsed = JSON.parse(expRes.body.toString('utf8')) as {
      experimentIds: string[];
      flags: Record<string, unknown>[];
    };
    expect(parsed.experimentIds).toEqual(['9001']);
    expect(parsed.flags[0]).toEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(parsed.flags[2]).toEqual({ name: 'keep-me', stringValue: 'untouched' });

    const roles = JSON.parse(parsed.flags[1].stringValue as string) as {
      orchestrators: string[];
      executors: string[];
    };
    expect(roles.orchestrators).toEqual([
      'gemini-4-neon',
      'claude-opus-5-5',
      ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
      'custom-planner-alpha',
      'custom-dual-gamma',
    ]);
    expect(roles.executors).toEqual([
      'gemini-4-hydrogen',
      ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors,
      'custom-worker-beta',
      'custom-dual-gamma',
    ]);

    for (const id of ['custom-planner-alpha', 'custom-worker-beta', 'custom-dual-gamma']) {
      expect(catalogModels).toContain(id);
    }
    expect(roles.orchestrators).not.toContain('custom-worker-beta');
    expect(roles.executors).not.toContain('custom-planner-alpha');
    expect(roles.orchestrators).not.toContain('custom-plain-delta');
    expect(roles.executors).not.toContain('custom-plain-delta');
    expect(roles.orchestrators).not.toContain('custom-disabled-eps');
    expect(roles.executors).not.toContain('custom-disabled-eps');
  });

  it('decompresses gzip upstream listExperiments responses before merging roles', async () => {
    const gzipPayload = zlib.gzipSync(
      Buffer.from(
        JSON.stringify({
          flags: [
            {
              name: 'orchestrator-model-roles',
              stringValue: JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: [] }),
            },
          ],
        }),
        'utf8',
      ),
    );
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' });
        res.end(gzipPayload);
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/orch', 'planner-gzip', { nativeRoles: ['orchestrator'] }),
    ]);

    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(expRes.status).toBe(200);
    expect(expRes.headers['content-encoding']).toBeUndefined();
    const parsed = JSON.parse(expRes.body.toString('utf8')) as { flags: Record<string, unknown>[] };
    const roles = JSON.parse(parsed.flags[0].stringValue as string) as { orchestrators: string[] };
    expect(roles.orchestrators).toEqual([
      'gemini-4-neon',
      ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
      'custom-planner-gzip',
    ]);
  });

  it('synthesizes missing flag on 200 and passes malformed JSON and non-200 responses through unchanged', async () => {
    const responses = [
      { status: 200, body: '{"flags":[{"name":"other","boolValue":true}]}' },
      { status: 200, body: '{"flags":[{"name":"orchestrator-model-roles","stringValue":"{broken"}]}' },
      { status: 403, body: '{"error":{"status":"PERMISSION_DENIED"}}' },
    ];
    let index = 0;
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        const next = responses[index++];
        res.writeHead(next.status, { 'content-type': 'application/json' });
        res.end(next.body);
      });
    });
    const proxy = await proxyFixture(upstream, [
      makeModel('models/orch', 'planner-alpha', { nativeRoles: ['orchestrator'] }),
    ]);

    const synthesized = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(synthesized.status).toBe(200);
    const synthFlags = (JSON.parse(synthesized.body.toString('utf8')) as { flags: Record<string, unknown>[] }).flags;
    expect(synthFlags).toHaveLength(4);
    expect(synthFlags[1].name).toBe('orchestrator-model-roles');
    expect(synthFlags[2]).toEqual({ name: 'enable-orchestrator-model-selection', boolValue: true });
    expect(synthFlags[3]).toEqual({ name: 'enable-i18n', boolValue: true });
    expect(JSON.parse(synthFlags[1].stringValue as string)).toEqual({
      orchestrators: [
        ...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
        ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.orchestrators,
        'custom-planner-alpha',
      ],
      executors: [...DEFAULT_NATIVE_ORCHESTRATOR_ROLES.executors, ...EXTRA_NATIVE_ORCHESTRATOR_ROLES.executors],
    });

    const malformed = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(malformed.status).toBe(200);
    const malformedFlags = (JSON.parse(malformed.body.toString('utf8')) as { flags: Record<string, unknown>[] }).flags;
    expect(malformedFlags[0]).toEqual({ name: 'orchestrator-model-roles', stringValue: '{broken' });
    expect(malformedFlags[1]).toEqual({ name: 'enable-orchestrator-model-selection', boolValue: true });

    const forbidden = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(forbidden.status).toBe(responses[2].status);
    expect(forbidden.body.toString('utf8')).toBe(responses[2].body);
  });

  it('collapses thinking-level variants to the shared base role ID the Hub matches against', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            flags: [
              {
                name: 'orchestrator-model-roles',
                stringValue: JSON.stringify({ orchestrators: [], executors: [] }),
              },
            ],
          }),
        );
      });
    });
    const proxy = await proxyFixture(
      upstream,
      ['low', 'medium', 'high', 'xhigh', 'max'].map((level) =>
        makeModel(`models/hermes/demo/planner@${level}`, 'planner-alpha', {
          displayName: `Planner (${level})`,
          nativeRoles: ['orchestrator'],
        }),
      ),
    );

    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(expRes.status).toBe(200);
    const parsed = JSON.parse(expRes.body.toString('utf8')) as { flags: Record<string, unknown>[] };
    const roles = JSON.parse(parsed.flags[0].stringValue as string) as { orchestrators: string[] };
    const custom = roles.orchestrators.filter((id) => id.startsWith('custom-'));
    expect(custom).toHaveLength(1);
    expect(custom[0]).not.toMatch(/-(?:low|medium|high|xhigh|max)$/);
  });

  it('enables Orchestrator/Executor on non-Pro Starter Quota accounts end-to-end', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url?.includes('/v1internal:fetchAvailableModels')) {
          res.end(
            JSON.stringify({
              models: {
                'gemini-4-hydrogen-tiered-high': {
                  displayName: 'Gemini 4 Hydrogen (High)',
                  model: 'MODEL_PLACEHOLDER_M530',
                },
                'gemini-4-neon-high': {
                  displayName: 'Gemini 4 Neon (High)',
                  model: 'MODEL_PLACEHOLDER_M532',
                  disabled: true,
                },
              },
              agentModelSorts: [
                {
                  displayName: 'Recommended',
                  groups: [{ modelIds: ['gemini-4-hydrogen-tiered-high', 'gemini-4-neon-high'] }],
                },
              ],
            }),
          );
          return;
        }
        res.end(
          JSON.stringify({
            flags: [
              { name: 'use-aicode-mendel', boolValue: true },
              { name: 'enable-orchestrator-model-selection', boolValue: false },
            ],
          }),
        );
      });
    });

    const proxy = await proxyFixture(upstream, [
      makeModel('models/exec-only', 'minimax-m3.1-flash', { nativeRoles: ['executor'] }),
    ]);

    const catRes = await post(`${proxy.url}/v1internal:fetchAvailableModels`);
    expect(catRes.status).toBe(200);
    const catalog = JSON.parse(catRes.body.toString('utf8')) as {
      models: Record<string, { displayName: string; model: string }>;
      agentModelSorts: Array<{ groups: Array<{ modelIds: string[] }> }>;
    };
    expect(catalog.models['gemini-pro-orchestrator']).toBeDefined();
    expect(catalog.models['gemini-pro-orchestrator'].model).toBe('MODEL_PLACEHOLDER_M667');
    const sortIds = catalog.agentModelSorts[0].groups[0].modelIds;
    expect(sortIds.indexOf('gemini-pro-orchestrator')).toBeGreaterThan(
      sortIds.indexOf('gemini-4-hydrogen-tiered-high'),
    );
    expect(sortIds.indexOf('gemini-pro-orchestrator')).toBeLessThan(sortIds.indexOf('custom-minimax-m3-1-flash'));

    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    expect(expRes.status).toBe(200);
    const exp = JSON.parse(expRes.body.toString('utf8')) as { flags: Record<string, unknown>[] };
    expect(exp.flags).toContainEqual({ name: 'use-aicode-mendel', boolValue: false });
    expect(exp.flags).toContainEqual({ name: 'enable-orchestrator-model-selection', boolValue: true });
    const rolesFlag = exp.flags.find((f) => f.name === 'orchestrator-model-roles') as { stringValue: string };
    const roles = JSON.parse(rolesFlag.stringValue) as { orchestrators: string[]; executors: string[] };
    expect(roles.orchestrators).toContain('gemini-4-hydrogen-tiered');
    expect(roles.executors).toContain('custom-minimax-m3-1-flash');
  });

  it('falls back to available free-tier models when none of the default role IDs are enabled', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'application/json' });
        if (req.url?.includes('/v1internal:fetchAvailableModels')) {
          res.end(
            JSON.stringify({
              models: {
                'gemini-3-flash': { displayName: 'Gemini 3 Flash', model: 'MODEL_PLACEHOLDER_M18' },
              },
              agentModelSorts: [{ displayName: 'Recommended', groups: [{ modelIds: ['gemini-3-flash'] }] }],
            }),
          );
          return;
        }
        res.end(JSON.stringify({ flags: [{ name: 'other', boolValue: true }] }));
      });
    });

    const proxy = await proxyFixture(upstream, []);
    await post(`${proxy.url}/v1internal:fetchAvailableModels`);
    const expRes = await post(`${proxy.url}/v1internal:listExperiments`);
    const exp = JSON.parse(expRes.body.toString('utf8')) as { flags: Record<string, unknown>[] };
    const rolesFlag = exp.flags.find((f) => f.name === 'orchestrator-model-roles') as { stringValue: string };
    const roles = JSON.parse(rolesFlag.stringValue) as { orchestrators: string[]; executors: string[] };
    expect(roles.orchestrators).toContain('gemini-3-flash');
    expect(roles.executors).toContain('gemini-3-flash');
  });
});

describe('non-Pro Mendel & catalog helpers', () => {
  it('ensureOrchestratorSelectionFlag enables false or omitted selection flags in camelCase and snake_case', () => {
    expect(
      ensureOrchestratorSelectionFlag({ flags: [{ name: 'enable-orchestrator-model-selection', boolValue: true }] })
        .changed,
    ).toBe(false);

    const flippedCamel = ensureOrchestratorSelectionFlag({
      flags: [{ name: 'enable-orchestrator-model-selection', boolValue: false }],
    });
    expect(flippedCamel.changed).toBe(true);
    expect((flippedCamel.payload as { flags: unknown[] }).flags[0]).toEqual({
      name: 'enable-orchestrator-model-selection',
      boolValue: true,
    });

    const flippedSnake = ensureOrchestratorSelectionFlag({
      flags: [{ name: 'enable-orchestrator-model-selection', bool_value: false }],
    });
    expect(flippedSnake.changed).toBe(true);
    expect((flippedSnake.payload as { flags: unknown[] }).flags[0]).toEqual({
      name: 'enable-orchestrator-model-selection',
      bool_value: true,
    });

    const addedSnake = ensureOrchestratorSelectionFlag({ flags: [{ name: 'other', bool_value: true }] });
    expect(addedSnake.changed).toBe(true);
    expect((addedSnake.payload as { flags: unknown[] }).flags[1]).toEqual({
      name: 'enable-orchestrator-model-selection',
      bool_value: true,
    });
  });

  it('ensureNativeI18nFlag enables false or omitted enable-i18n flags in camelCase and snake_case', () => {
    expect(ensureNativeI18nFlag({ flags: [{ name: 'enable-i18n', boolValue: true }] }).changed).toBe(false);

    const flippedCamel = ensureNativeI18nFlag({
      flags: [{ name: 'enable-i18n', boolValue: false }],
    });
    expect(flippedCamel.changed).toBe(true);
    expect((flippedCamel.payload as { flags: unknown[] }).flags[0]).toEqual({
      name: 'enable-i18n',
      boolValue: true,
    });

    const flippedSnake = ensureNativeI18nFlag({
      flags: [{ name: 'enable-i18n', bool_value: false }],
    });
    expect(flippedSnake.changed).toBe(true);
    expect((flippedSnake.payload as { flags: unknown[] }).flags[0]).toEqual({
      name: 'enable-i18n',
      bool_value: true,
    });

    const addedSnake = ensureNativeI18nFlag({ flags: [{ name: 'other', bool_value: true }] });
    expect(addedSnake.changed).toBe(true);
    expect((addedSnake.payload as { flags: unknown[] }).flags[1]).toEqual({
      name: 'enable-i18n',
      bool_value: true,
    });
  });

  it('customPreload main-world script unlocks enable-i18n and patches /i18n/zh-CN.json terminology', async () => {
    const preloadSource = fs.readFileSync(path.resolve('src/customPreload.ts'), 'utf8');
    const scriptMatch = preloadSource.match(/const MENDEL_POLLER_CAPTURE_SCRIPT = (`[\s\S]*?`);/);
    expect(scriptMatch).toBeTruthy();
    const captureScript = runInNewContext(`(${scriptMatch![1]})`, {}) as string;

    class OrigWS {
      _onmsg: ((ev: { data: string }) => void) | null = null;
      constructor(public url: string) {}
      send() {}
      emitMessage(raw: string) {
        if (this._onmsg) this._onmsg({ data: raw });
      }
    }
    Object.defineProperty(OrigWS.prototype, 'onmessage', {
      configurable: true,
      get() {
        return this._onmsg;
      },
      set(fn: ((ev: { data: string }) => void) | null) {
        this._onmsg = fn;
      },
    });
    class FakeEvent {
      type: string;
      data: unknown;
      origin: string;
      lastEventId: string;
      constructor(type: string, init?: { data?: unknown; origin?: string; lastEventId?: string }) {
        this.type = type;
        this.data = init?.data;
        this.origin = init?.origin || '';
        this.lastEventId = init?.lastEventId || '';
      }
    }
    const nativeFetch = vi.fn(async (url: string) => {
      if (String(url).includes('zh-CN.json')) {
        return new Response(
          JSON.stringify({
            a: { message: '编排器模型' },
            b: { message: '执行器模型' },
            c: { message: 'Loading PDF viewer' },
            d: { message: '其他正常' },
            e: { message: '将常规步骤交由更快的执行器处理。' },
            '7804136739694774178': { message: '高' },
            '6677704110634258611': { message: '极高' },
            '8994862757688248838': { message: '低' },
            '8203512856594066487': { message: '中' },
            '8565715711921200468': { message: '极高' },
            '568011029262335217': { message: '最大' },
            '5696981899281314975': { message: '无' },
            '6538099442894763933': { message: 'Beta 版' },
          }),
          {
            status: 200,
            headers: {
              'content-type': 'application/json',
              'content-length': '123',
              'content-encoding': 'gzip',
            },
          },
        );
      }
      return new Response(JSON.stringify({ keep: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const mainWindow: Record<string, unknown> = {
      WebSocket: OrigWS,
      fetch: nativeFetch,
      Response,
      Headers,
      URL,
      MessageEvent: FakeEvent,
      location: { href: 'http://127.0.0.1:54321/app' },
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
      setTimeout: vi.fn(() => 2),
      clearTimeout: vi.fn(),
    };
    runInNewContext(captureScript, {
      window: mainWindow,
      Function,
      Number,
      URL,
      MessageEvent: FakeEvent,
      Response,
      Headers,
    });

    // 1) GetMendelFlags interceptor enables enable-i18n on cold-start frames
    const WrappedWS = mainWindow.WebSocket as new (url: string) => OrigWS;
    const ws = new WrappedWS('ws://127.0.0.1:54321/connect-websocket');
    const received: string[] = [];
    ws.onmessage = (ev) => received.push(ev.data);
    ws.send(
      JSON.stringify({
        type: 'start',
        streamId: 's1',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(
      JSON.stringify({
        streamId: 's1',
        type: 'data',
        payload: {
          experimentConfig: {
            experiments: [{ keyString: 'enable-i18n', disabled: true }],
          },
        },
      }),
    );
    expect(received).toHaveLength(1);
    const patchedFrame = JSON.parse(received[0]) as {
      payload: { experimentConfig: { experiments: Array<{ keyString: string; disabled: boolean }> } };
    };
    expect(
      patchedFrame.payload.experimentConfig.experiments.find((entry) => entry.keyString === 'enable-i18n'),
    ).toEqual({ keyString: 'enable-i18n', disabled: false });

    // 2) /i18n/zh-CN.json fetch interceptor applies terminology corrections and omits stale headers
    const patchedRes = await (mainWindow.fetch as typeof fetch)('/i18n/zh-CN.json?v=3daa6e17');
    expect(patchedRes.headers.get('content-encoding')).toBeNull();
    expect(patchedRes.headers.get('content-type')).toContain('application/json');
    const patchedJson = (await patchedRes.json()) as Record<string, { message: string }>;
    expect(patchedJson.a.message).toBe('Orchestrator 模型');
    expect(patchedJson.b.message).toBe('Executor 模型');
    expect(patchedJson.c.message).toBe('正在加载 PDF 查看器');
    expect(patchedJson.d.message).toBe('其他正常');
    expect(patchedJson.e.message).toBe('将常规步骤交由更快的 Executor 处理。');
    expect(patchedJson['7804136739694774178'].message).toBe('High');
    expect(patchedJson['6677704110634258611'].message).toBe('Extra High');
    expect(patchedJson['8994862757688248838'].message).toBe('Low');
    expect(patchedJson['8203512856594066487'].message).toBe('Medium');
    expect(patchedJson['8565715711921200468'].message).toBe('Extra');
    expect(patchedJson['568011029262335217'].message).toBe('Max');
    expect(patchedJson['5696981899281314975'].message).toBe('None');
    expect(patchedJson['6538099442894763933'].message).toBe('Beta');

    // 3) Non-matching URLs pass through untouched
    const otherRes = await (mainWindow.fetch as typeof fetch)('/api/other');
    expect(await otherRes.json()).toEqual({ keep: true });
  });

  it('mergeCloudCodeCatalog skips synthetic container on Pro catalogs and avoids placeholder collisions on non-Pro', () => {
    const proCatalog = mergeCloudCodeCatalog(
      {
        models: {
          'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', model: 'MODEL_PLACEHOLDER_M532' },
          'gemini-pro-orchestrator-neon': { displayName: 'Orchestrator (Neon)', model: 'MODEL_PLACEHOLDER_M537' },
        },
        agentModelSorts: [{ groups: [{ modelIds: ['gemini-4-neon-high', 'gemini-pro-orchestrator-neon'] }] }],
      },
      [],
      undefined,
      { ensureOrchestratorContainer: true },
    );
    expect(proCatalog.models).not.toHaveProperty('gemini-pro-orchestrator');

    const claimedCatalog = mergeCloudCodeCatalog(
      {
        models: {
          'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen (High)', model: 'MODEL_PLACEHOLDER_M525' },
        },
        agentModelSorts: [{ groups: [{ modelIds: ['gemini-4-hydrogen-high'] }] }],
      },
      [
        {
          slug: 'custom-slot-667',
          mapEntry: { displayName: 'Custom', model: 'MODEL_PLACEHOLDER_M667' },
          listEntry: { name: 'models/custom-slot-667', displayName: 'Custom' },
        },
      ],
      undefined,
      { ensureOrchestratorContainer: true },
    );
    const synth = (claimedCatalog.models as Record<string, { model: string }>)['gemini-pro-orchestrator'];
    expect(synth).toBeDefined();
    expect(synth.model).toBe('MODEL_PLACEHOLDER_M537');

    const candidates = extractEnabledCatalogRoleCandidates(claimedCatalog);
    expect(candidates.nativeIds).toEqual(['gemini-4-hydrogen']);
    expect(candidates.customIds).toEqual(['custom-slot-667']);
    const fallback = ensureNonEmptyCatalogRoleIntersection(
      { orchestrators: ['gemini-4-neon'], executors: [] },
      candidates,
    );
    expect(fallback.orchestrators).toEqual(['gemini-4-neon', 'gemini-4-hydrogen']);
    expect(fallback.executors).toEqual(['gemini-4-hydrogen']);
  });
});
