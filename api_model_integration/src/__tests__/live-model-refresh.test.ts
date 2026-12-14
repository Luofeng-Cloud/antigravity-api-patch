import { afterEach, describe, expect, it, vi } from 'vitest';
import * as fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { EventEmitter } from 'node:events';
import * as http from 'node:http';
import { runInContext, runInNewContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { allocateModelIdentities, NATIVE_MODEL_CAPACITY } from '../modelIdentity';
import { loadHermesModels } from '../hermes/configLoader';
import * as hermesConfigWriter from '../hermes/configWriter';
import { discoverProviderModels } from '../hermes/modelDiscovery';
import * as providerRegistry from '../hermes/providerRegistry';
import * as modelUtils from '../proxy/modelUtils';

const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const customIpcCompiled = ts.transpileModule(readFileSync(path.resolve('src/customIpc.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
}).outputText;

const customPreloadCompiled = ts.transpileModule(readFileSync(path.resolve('src/customPreload.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;

function loadCustomIpc(options: {
  homePath: string;
  httpsRequest: ReturnType<typeof vi.fn>;
  allWebContents?: unknown[];
}) {
  const handlers = new Map<string, (...args: unknown[]) => unknown>();
  const electron = {
    app: { getPath: () => options.homePath },
    ipcMain: { handle: (channel: string, fn: (...args: unknown[]) => unknown) => handlers.set(channel, fn) },
    shell: { showItemInFolder: vi.fn(), openPath: vi.fn(async () => '') },
    webContents: { getAllWebContents: () => options.allWebContents ?? [] },
  };
  const deps: Record<string, unknown> = {
    electron,
    'node:fs': fs,
    'node:path': path,
    https: { request: options.httpsRequest },
    http: { request: options.httpsRequest },
    './modelIdentity': { allocateModelIdentities, NATIVE_MODEL_CAPACITY },
    './hermes/configLoader': { loadHermesModels },
    './hermes/configWriter': hermesConfigWriter,
    './hermes/modelDiscovery': { discoverProviderModels },
    './hermes/providerRegistry': providerRegistry,
    './proxy/modelUtils': modelUtils,
  };
  const mod = { exports: {} as Record<string, unknown> };
  runInNewContext(customIpcCompiled, {
    module: mod,
    exports: mod.exports,
    require: (id: string) => {
      if (!Object.hasOwn(deps, id)) throw new Error(`Unexpected dep: ${id}`);
      return deps[id];
    },
    URL,
    setTimeout,
    clearTimeout,
    console,
    process,
  });
  return {
    handlers,
    exports: mod.exports as {
      registerCustomModelHandlers: () => void;
      configureLiveModelRefresh: (runtime: Record<string, unknown>) => void;
      refreshLiveAntigravityModels: (sender?: unknown) => Promise<Record<string, unknown>>;
      RENDERER_MODEL_REFRESH_SCRIPT: string;
      buildRendererRefreshScript: (roleIds?: { orchestrators: string[]; executors: string[] }) => string;
    },
  };
}

describe('live model hot-refresh (no Antigravity restart)', () => {
  it('forces LS GetAvailableModels(forceRefresh:true) and refreshes only same-origin Hub WebContents', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'agy-live-refresh-'));
    tempDirs.push(home);
    const sentRequests: Array<{ options: Record<string, unknown>; body: string }> = [];
    const httpsRequest = vi.fn((reqOpts: Record<string, unknown>, onRes: (res: unknown) => void) => {
      const req = new EventEmitter() as EventEmitter & { end: (body?: string) => void; destroy: () => void };
      req.destroy = vi.fn();
      req.end = (body = '') => {
        sentRequests.push({ options: reqOpts, body });
        onRes({ statusCode: 200, resume: vi.fn() });
      };
      return req;
    });

    const senderExec = vi.fn(async () => ({ ok: true, method: 'refreshModels' }));
    const secondHubExec = vi.fn(async () => ({ ok: true, method: 'agentService+redux' }));
    const webviewExec = vi.fn(async () => ({ ok: true }));
    const externalExec = vi.fn(async () => ({ ok: true }));
    const mcpAppExec = vi.fn(async () => ({ ok: true }));

    const senderWc = {
      id: 1,
      isDestroyed: () => false,
      getType: () => 'window',
      getURL: () => 'https://127.0.0.1:13979/c/abc',
      executeJavaScript: senderExec,
    };
    const allWebContents = [
      senderWc,
      {
        id: 2,
        isDestroyed: () => false,
        getType: () => 'window',
        getURL: () => 'https://127.0.0.1:13979/',
        executeJavaScript: secondHubExec,
      },
      {
        id: 3,
        isDestroyed: () => false,
        getType: () => 'webview',
        getURL: () => 'https://127.0.0.1:13979/',
        executeJavaScript: webviewExec,
      },
      {
        id: 4,
        isDestroyed: () => false,
        getType: () => 'window',
        getURL: () => 'https://example.com/',
        executeJavaScript: externalExec,
      },
      {
        id: 5,
        isDestroyed: () => false,
        getType: () => 'window',
        getURL: () => 'agy-mcp-app://plugin/index.html',
        executeJavaScript: mcpAppExec,
      },
    ];

    const markFastRefresh = vi.fn();
    const loaded = loadCustomIpc({ homePath: home, httpsRequest, allWebContents });
    loaded.exports.configureLiveModelRefresh({
      getLsPort: () => 13979,
      getLsCsrfToken: () => 'csrf-secret-123',
      getLsBaseUrl: () => 'https://127.0.0.1:13979',
      markFastRefresh,
    });
    loaded.exports.registerCustomModelHandlers();

    const reloadHandler = loaded.handlers.get('hermes:reload-models')!;
    const response = (await reloadHandler({ sender: senderWc })) as {
      success: boolean;
      liveRefresh: Record<string, unknown>;
    };

    expect(response.success).toBe(true);
    expect(markFastRefresh).toHaveBeenCalledTimes(1);
    expect(sentRequests).toHaveLength(1);
    expect(sentRequests[0].options.port).toBe(13979);
    expect(sentRequests[0].options.path).toBe('/exa.language_server_pb.LanguageServerService/GetAvailableModels');
    expect((sentRequests[0].options.headers as Record<string, string>)['x-codeium-csrf-token']).toBe('csrf-secret-123');
    expect((sentRequests[0].options.headers as Record<string, string>)['connect-protocol-version']).toBe('1');
    expect(JSON.parse(sentRequests[0].body)).toEqual({ forceRefresh: true });

    expect(senderExec).toHaveBeenCalledTimes(1);
    expect(secondHubExec).toHaveBeenCalledTimes(1);
    expect(webviewExec).not.toHaveBeenCalled();
    expect(externalExec).not.toHaveBeenCalled();
    expect(mcpAppExec).not.toHaveBeenCalled();

    expect(response.liveRefresh).toEqual({
      attempted: true,
      refreshed: true,
      lsRefreshed: true,
      uiRefreshed: true,
      uiMethod: 'refreshModels',
    });
  });

  it('coalesces overlapping live refreshes into single-flight + one trailing rerun', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'agy-live-coalesce-'));
    tempDirs.push(home);
    const pendingResolvers: Array<() => void> = [];
    const httpsRequest = vi.fn((_opts: Record<string, unknown>, onRes: (res: unknown) => void) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void; destroy: () => void };
      req.destroy = vi.fn();
      req.end = () => {
        pendingResolvers.push(() => onRes({ statusCode: 200, resume: vi.fn() }));
      };
      return req;
    });
    const senderWc = {
      id: 1,
      isDestroyed: () => false,
      getType: () => 'window',
      getURL: () => 'https://127.0.0.1:13979/',
      executeJavaScript: vi.fn(async () => ({ ok: true, method: 'refreshModels' })),
    };

    const loaded = loadCustomIpc({ homePath: home, httpsRequest, allWebContents: [senderWc] });
    loaded.exports.configureLiveModelRefresh({
      getLsPort: () => 13979,
      getLsCsrfToken: () => 'tok',
      markFastRefresh: vi.fn(),
    });

    const p1 = loaded.exports.refreshLiveAntigravityModels(senderWc);
    const p2 = loaded.exports.refreshLiveAntigravityModels(senderWc);
    const p3 = loaded.exports.refreshLiveAntigravityModels(senderWc);

    // Only 1 request in flight while p1/p2/p3 overlap
    expect(httpsRequest).toHaveBeenCalledTimes(1);
    pendingResolvers.shift()!();
    await vi.waitFor(() => expect(httpsRequest).toHaveBeenCalledTimes(2));
    pendingResolvers.shift()!();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(httpsRequest).toHaveBeenCalledTimes(2);
    expect(r1.refreshed).toBe(true);
    expect(r2.refreshed).toBe(true);
    expect(r3.refreshed).toBe(true);
  });

  it('RENDERER_MODEL_REFRESH_SCRIPT triggers refreshModels() first and falls back to agentService + Redux dispatch', async () => {
    const home = mkdtempSync(path.join(tmpdir(), 'agy-live-script-'));
    tempDirs.push(home);
    const loaded = loadCustomIpc({ homePath: home, httpsRequest: vi.fn() });
    const script = loaded.exports.RENDERER_MODEL_REFRESH_SCRIPT;

    // Case 1: ModelSelector fiber with refreshModels prop
    const dom1 = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      runScripts: 'outside-only',
    });
    const refreshModels = vi.fn(async () => undefined);
    const root1 = dom1.window.document.getElementById('root') as unknown as Record<string, unknown>;
    const childFiber1 = { memoizedProps: { refreshModels, modelOptions: [] }, child: null, sibling: null };
    const hostRoot1 = { memoizedProps: {}, child: childFiber1, sibling: null, return: null };
    root1['__reactContainer$abc123'] = { stateNode: { current: hostRoot1 } };
    const res1 = await runInContext(script, dom1.getInternalVMContext());
    expect(res1).toEqual({ ok: true, method: 'refreshModels' });
    expect(refreshModels).toHaveBeenCalledTimes(1);
    dom1.window.close();

    // Case 2: Fallback to agentService.getUserStatus() + store.dispatch('userStatus/setUserStatus')
    const dom2 = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      runScripts: 'outside-only',
    });
    const fakeUserStatus = { email: 'user@example.com', cascadeModelConfigData: { clientModelConfigs: [] } };
    const getUserStatus = vi.fn(async () => ({ userStatus: fakeUserStatus }));
    const dispatch = vi.fn();
    const store = { dispatch, getState: () => ({ userStatus: {} }) };
    const root2 = dom2.window.document.getElementById('root') as unknown as Record<string, unknown>;
    const agentFiber = { memoizedProps: { value: { getUserStatus } }, child: null, sibling: null };
    const reduxFiber = { memoizedProps: { value: { store } }, child: agentFiber, sibling: null };
    const hostRoot2 = { memoizedProps: {}, child: reduxFiber, sibling: null, return: null };
    root2['__reactContainer$xyz789'] = { stateNode: { current: hostRoot2 } };
    const res2 = await runInContext(script, dom2.getInternalVMContext());
    expect(res2).toEqual({ ok: true, method: 'agentService+redux' });
    expect(getUserStatus).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledWith({ type: 'userStatus/setUserStatus', payload: fakeUserStatus });
    dom2.window.close();

    // Case 3: Graceful degradation when no React Fiber exists
    const dom3 = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      runScripts: 'outside-only',
    });
    const res3 = await runInContext(script, dom3.getInternalVMContext());
    expect(res3).toEqual({ ok: false, reason: 'no-react-fiber' });
    dom3.window.close();

    // Case 4: buildRendererRefreshScript live-patches Mendel role provider and getMendelFlags on toggle/untoggle
    const dom4 = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
      runScripts: 'outside-only',
    });
    const baseRolesJson = JSON.stringify({
      orchestrators: ['gemini-4-neon'],
      executors: ['gemini-4-hydrogen'],
    });
    const roleProvider = {
      getState: () => baseRolesJson,
      onDidChange: (_cb: (v: string) => void) => ({ dispose: () => undefined }),
    };
    const lsClient = {
      getMendelFlags: async () => ({
        experimentConfig: {
          experiments: [
            {
              keyString: 'orchestrator-model-roles',
              payload: { case: 'string', value: baseRolesJson },
            },
          ],
        },
      }),
    };
    const refreshModels4 = vi.fn(async () => undefined);
    const root4 = dom4.window.document.getElementById('root') as unknown as Record<string, unknown>;
    const childFiber4 = { memoizedProps: { refreshModels: refreshModels4, modelOptions: [] }, child: null, sibling: null };
    const hostRoot4 = {
      memoizedProps: { value: lsClient },
      memoizedState: { memoizedState: [roleProvider], next: null },
      child: childFiber4,
      sibling: null,
      return: null,
    };
    root4['__reactContainer$roles'] = { stateNode: { current: hostRoot4 } };

    const addRes = await runInContext(
      loaded.exports.buildRendererRefreshScript({ orchestrators: ['custom-mimo'], executors: ['custom-mimo'] }),
      dom4.getInternalVMContext(),
    );
    expect(addRes).toEqual({ ok: true, method: 'refreshModels' });
    expect(refreshModels4).toHaveBeenCalledTimes(1);
    expect(JSON.parse(roleProvider.getState())).toEqual({
      orchestrators: ['gemini-4-neon', 'custom-mimo'],
      executors: ['gemini-4-hydrogen', 'custom-mimo'],
    });
    const patchedMendel = await lsClient.getMendelFlags();
    expect(JSON.parse(patchedMendel.experimentConfig.experiments[0].payload.value)).toEqual({
      orchestrators: ['gemini-4-neon', 'custom-mimo'],
      executors: ['gemini-4-hydrogen', 'custom-mimo'],
    });

    const listener = vi.fn();
    roleProvider.onDidChange(listener);
    await runInContext(
      loaded.exports.buildRendererRefreshScript({ orchestrators: [], executors: [] }),
      dom4.getInternalVMContext(),
    );
    expect(JSON.parse(roleProvider.getState())).toEqual({
      orchestrators: ['gemini-4-neon'],
      executors: ['gemini-4-hydrogen'],
    });
    expect(listener).toHaveBeenCalledWith(
      JSON.stringify({ orchestrators: ['gemini-4-neon'], executors: ['gemini-4-hydrogen'] }),
    );
    dom4.window.close();
  });

  it('customPreload skips redundant native quota Refresh click when liveRefresh succeeded', async () => {
    const dom = new JSDOM(
      '<!doctype html><html><head></head><body><section id="settings"><h2>Models &amp; Usage</h2><button id="native-refresh">Refresh</button></section></body></html>',
      { url: 'http://127.0.0.1:54321/settings', runScripts: 'outside-only', pretendToBeVisual: true },
    );
    await new Promise<void>((done) => dom.window.addEventListener('DOMContentLoaded', () => done(), { once: true }));
    const refreshClick = vi.fn();
    dom.window.document.getElementById('native-refresh')!.addEventListener('click', refreshClick);

    const invoke = vi.fn(async (channel: string) => {
      if (channel === 'hermes:reload-models') {
        return {
          success: true,
          yamlPath: 'C:\\hermes_models.yaml',
          envPath: 'C:\\.env',
          yamlExists: true,
          envExists: true,
          models: [],
          warnings: [],
          liveRefresh: { attempted: true, refreshed: true, lsRefreshed: true, uiRefreshed: true },
        };
      }
      if (channel === 'hermes:get-status') {
        return { success: true, yamlPath: 'C:\\hermes_models.yaml', envPath: 'C:\\.env', yamlExists: true, envExists: true, models: [], warnings: [] };
      }
      return { success: false };
    });
    const ctx = dom.getInternalVMContext();
    Object.assign(ctx, {
      exports: {},
      require: (id: string) => {
        if (id !== 'electron') throw new Error(id);
        return { ipcRenderer: { invoke } };
      },
      Response,
      Request,
    });
    runInContext(customPreloadCompiled, ctx);
    dom.window.dispatchEvent(new dom.window.Event('DOMContentLoaded'));
    await new Promise<void>((done) => setImmediate(done));

    const reloadBtn = dom.window.document.getElementById('agy-reload-hermes') as HTMLButtonElement;
    expect(reloadBtn).toBeTruthy();
    reloadBtn.click();
    await vi.waitFor(() =>
      expect(dom.window.document.getElementById('agy-main-status')!.textContent).toContain('已实时生效'),
    );
    expect(refreshClick).not.toHaveBeenCalled();
    dom.window.dispatchEvent(new dom.window.Event('pagehide'));
    dom.window.close();
  });

  it('proxy markLocalCatalogFastRefresh merges updated YAML onto cached native catalog without hitting upstream', async () => {
    const dataDir = mkdtempSync(path.join(tmpdir(), 'agy-proxy-fast-'));
    tempDirs.push(dataDir);
    writeFileSync(path.join(dataDir, '.env'), 'XIAOMI_API_KEY=sk-test-123456\n', 'utf8');
    writeFileSync(
      path.join(dataDir, 'hermes_models.yaml'),
      'providers:\n  xiaomi:\n    enabled: true\n    models:\n      mimo-a:\n        display_name: "MiMo A"\n',
      'utf8',
    );

    const proxyCompiled = ts.transpileModule(readFileSync(path.resolve('src/proxy.ts'), 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    }).outputText;

    let upstreamCalls = 0;
    const httpsMock = {
      request: vi.fn((_url: unknown, _opts: unknown, cb: (res: unknown) => void) => {
        upstreamCalls++;
        const req = new EventEmitter() as EventEmitter & {
          setTimeout: () => void;
          write: () => void;
          end: () => void;
          destroy: () => void;
        };
        req.setTimeout = vi.fn();
        req.write = vi.fn();
        req.destroy = vi.fn();
        req.end = () => {
          const res = new EventEmitter() as EventEmitter & { statusCode: number; headers: Record<string, string> };
          res.statusCode = 200;
          res.headers = { 'content-type': 'application/json' };
          cb(res);
          res.emit(
            'data',
            Buffer.from(
              JSON.stringify({
                models: {
                  'gemini-native-1': { displayName: 'Gemini Native', model: 'MODEL_PLACEHOLDER_M1' },
                },
              }),
            ),
          );
          res.emit('end');
        };
        return req;
      }),
    };

    const mod = { exports: {} as Record<string, unknown> };
    const reqLocal = (id: string) => {
      if (id === 'https') return httpsMock;
      if (id === 'electron-log') return { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
      if (id === 'electron') return { app: { getPath: () => dataDir, getAppPath: () => dataDir } };
      if (id.startsWith('./')) {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require(path.resolve('dist', id));
      }
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      return require(id);
    };
    runInNewContext(proxyCompiled, {
      module: mod,
      exports: mod.exports,
      require: reqLocal,
      process,
      Buffer,
      URL,
      AbortController,
      setTimeout,
      clearTimeout,
      setInterval,
      clearInterval,
      console,
    });

    const proxyExports = mod.exports as {
      startProxy: (opts: { port?: number; dataDirectory?: string }) => Promise<number>;
      stopProxy: () => Promise<void>;
      markLocalCatalogFastRefresh: (ttlMs?: number) => void;
    };

    const port = await proxyExports.startProxy({ dataDirectory: dataDir });
    const fetchCatalog = () =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const req = http.request(
          { hostname: '127.0.0.1', port, path: '/v1internal:fetchAvailableModels', method: 'POST', headers: { 'Content-Type': 'application/json' } },
          (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (c) => chunks.push(Buffer.from(c)));
            res.on('end', () => resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))));
          },
        );
        req.on('error', reject);
        req.end('{}');
      });

    try {
      // 1. Initial call warms native catalog from upstream
      const first = (await fetchCatalog()) as { models: Record<string, { displayName: string }> };
      expect(upstreamCalls).toBe(1);
      expect(Object.values(first.models).some((m) => m.displayName === 'MiMo A')).toBe(true);
      expect(Object.values(first.models).some((m) => m.displayName === 'Gemini Native')).toBe(true);

      // 2. Edit YAML + mark fast refresh -> returns new model immediately without calling upstream
      writeFileSync(
        path.join(dataDir, 'hermes_models.yaml'),
        'providers:\n  xiaomi:\n    enabled: true\n    models:\n      mimo-a:\n        display_name: "MiMo A"\n      mimo-b:\n        display_name: "MiMo B"\n',
        'utf8',
      );
      proxyExports.markLocalCatalogFastRefresh(10_000);
      const second = (await fetchCatalog()) as { models: Record<string, { displayName: string }> };
      expect(upstreamCalls).toBe(1);
      expect(Object.values(second.models).some((m) => m.displayName === 'MiMo B')).toBe(true);
      expect(Object.values(second.models).some((m) => m.displayName === 'Gemini Native')).toBe(true);

      // 3. Subsequent normal poll (after fast-refresh consumed) still queries upstream normally
      await fetchCatalog();
      expect(upstreamCalls).toBe(2);
    } finally {
      await proxyExports.stopProxy();
    }
  });

  it('strips explicit /responses or /chat/completions suffix when probing /models', async () => {
    const requestedPaths: string[] = [];
    const server = http.createServer((req, res) => {
      requestedPaths.push(req.url || '');
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ id: 'gpt-5.4' }] }));
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as { port: number }).port;
    try {
      const result = await discoverProviderModels({
        providerId: 'openai-api',
        scopeKey: 'openai-api',
        baseUrl: `http://127.0.0.1:${port}/v1/responses`,
        apiKey: 'test-key-1234',
        forceRefresh: true,
      });
      expect(result.success).toBe(true);
      expect(result.models.map((m) => m.id)).toContain('gpt-5.4');
      expect(requestedPaths).toEqual(['/v1/models']);
    } finally {
      await new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      });
    }
  });
});
