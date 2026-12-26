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
  DEFAULT_GOOGLE_GENERATION_IDLE_TIMEOUT_MS,
  GOOGLE_METADATA_TIMEOUT_MS,
  LARGE_GOOGLE_REQUEST_WARN_BYTES,
  resolveGoogleProxyTimeoutMs,
  type ProxyStartOptions,
} from '../proxy';

vi.mock('electron-log', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));

describe('proxy timeout policy', () => {
  it('defaults generation idle timeout to 300s aligned with custom requests while keeping metadata at 120s', () => {
    expect(GOOGLE_METADATA_TIMEOUT_MS).toBe(120_000);
    expect(DEFAULT_GOOGLE_GENERATION_IDLE_TIMEOUT_MS).toBe(300_000);
    expect(customRequest.DEFAULT_CUSTOM_REQUEST_TIMEOUT_MS).toBe(300_000);
    expect(LARGE_GOOGLE_REQUEST_WARN_BYTES).toBe(20 * 1024 * 1024);

    expect(resolveGoogleProxyTimeoutMs(false, {})).toBe(120_000);
    expect(resolveGoogleProxyTimeoutMs(true, {})).toBe(300_000);
  });

  it('respects ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS only for generation calls and rejects invalid values', () => {
    expect(resolveGoogleProxyTimeoutMs(true, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: '180000' })).toBe(
      180_000,
    );
    expect(resolveGoogleProxyTimeoutMs(true, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: ' 80.9 ' })).toBe(80);
    expect(resolveGoogleProxyTimeoutMs(false, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: '180000' })).toBe(
      120_000,
    );
    for (const invalid of ['', 'abc', '0', '-500', '49', 'Infinity', 'NaN']) {
      expect(resolveGoogleProxyTimeoutMs(true, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: invalid })).toBe(
        300_000,
      );
    }
  });
});

// ─── End-to-End Native Google Forwarding Timeout Tests ───────────────────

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

async function createProxyFixture(upstream: string, envOverrides: Record<string, string> = {}) {
  const directory = fs.mkdtempSync(path.join(tmpdir(), 'agy-timeout-'));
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
    electron: { app: { getAppPath: () => path.resolve('scratch/timeout-fixture') } },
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
  const sandboxProcess = Object.create(process, {
    env: {
      value: { ...process.env, ...envOverrides },
      enumerable: true,
      configurable: true,
    },
  });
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
    process: sandboxProcess,
    require: (id: string) => {
      if (id in dependencies) return dependencies[id];
      throw new Error(`Unexpected dependency in test fixture: ${id}`);
    },
  });
  const port = await mod.exports.startProxy({ dataDirectory: directory, allowLanguageServerRouting: false });
  proxies.push(mod.exports);
  return { url: `http://127.0.0.1:${port}`, log };
}

function postJsonRaw(url: string, payload: unknown): Promise<{ status: number; body: string; aborted: boolean }> {
  const data = JSON.stringify(payload);
  return new Promise((resolve, reject) => {
    let status = 0;
    let settled = false;
    const chunks: Buffer[] = [];
    const finish = (aborted: boolean) => {
      if (settled) return;
      settled = true;
      resolve({ status, body: Buffer.concat(chunks).toString('utf8'), aborted });
    };
    const req = http.request(
      url,
      {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) },
      },
      (res) => {
        status = res.statusCode || 0;
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => finish(false));
        res.on('close', () => finish(!res.complete));
        res.on('error', () => finish(true));
      },
    );
    req.on('error', (err) => {
      if (status > 0) finish(true);
      else reject(err);
    });
    req.end(data);
  });
}

describe('forwardToGoogle idle timeout and diagnostics', () => {
  it('returns 504 with phase=before-headers and bodyMB diagnostics when generation stalls before first byte', async () => {
    const upstream = await serve((req, _res) => {
      req.resume();
      // Intentionally never send response headers.
    });
    const proxy = await createProxyFixture(upstream, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: '80' });

    const response = await postJsonRaw(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'gemini-4-hydrogen-high',
      project: 'p',
      request: { contents: [{ role: 'user', parts: [{ text: 'hello' }] }] },
    });

    expect(response.status).toBe(504);
    expect(response.body).toContain('Google API request timed out');
    const errorCalls = proxy.log.error.mock.calls.map((args) => args.map(String).join(' '));
    expect(
      errorCalls.some(
        (line) =>
          line.includes('timed out after 80ms') &&
          line.includes('phase=before-headers') &&
          line.includes('bodyMB=') &&
          line.includes('url=/v1internal:streamGenerateContent?alt=sse'),
      ),
    ).toBe(true);
  });

  it('keeps an active SSE generation stream alive well past the idle timeout while chunks keep arriving', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const parts = ['thought-1', 'thought-2', 'thought-3', 'thought-4', 'answer'];
        parts.forEach((part, index) => {
          setTimeout(() => {
            if (res.writableEnded) return;
            res.write(`data: {"response":{"candidates":[{"content":{"parts":[{"text":"${part}"}]}}]}}\n\n`);
            if (index === parts.length - 1) res.end();
          }, index * 40);
        });
      });
    });
    const proxy = await createProxyFixture(upstream, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: '100' });

    const response = await postJsonRaw(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'gemini-4-hydrogen-high',
      project: 'p',
      request: { contents: [{ role: 'user', parts: [{ text: 'think deeply' }] }] },
    });

    expect(response.status).toBe(200);
    expect(response.aborted).toBe(false);
    expect(response.body).toContain('thought-1');
    expect(response.body).toContain('answer');
    expect(proxy.log.error).not.toHaveBeenCalled();
  });

  it('logs phase=mid-stream and destroys stalled SSE stream after idle timeout', async () => {
    const upstream = await serve((req, res) => {
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write('data: {"response":{"candidates":[{"content":{"parts":[{"text":"first-chunk"}]}}]}}\n\n');
        // Intentionally stall mid-stream.
      });
    });
    const proxy = await createProxyFixture(upstream, { ANTIGRAVITY_GOOGLE_GENERATION_IDLE_TIMEOUT_MS: '80' });

    const response = await postJsonRaw(proxy.url + '/v1internal:streamGenerateContent?alt=sse', {
      model: 'gemini-4-hydrogen-high',
      project: 'p',
      request: { contents: [{ role: 'user', parts: [{ text: 'stall mid stream' }] }] },
    });

    expect(response.status).toBe(200);
    expect(response.body).toContain('first-chunk');
    expect(response.aborted).toBe(true);
    const errorCalls = proxy.log.error.mock.calls.map((args) => args.map(String).join(' '));
    expect(errorCalls.some((line) => line.includes('phase=mid-stream') && line.includes('bodyMB='))).toBe(true);
  });
});
