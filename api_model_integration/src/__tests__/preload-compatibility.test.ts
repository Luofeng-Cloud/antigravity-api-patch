import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import * as path from 'node:path';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const preload = ts.transpileModule(readFileSync(path.resolve('src/customPreload.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText;
const modelsUrl = 'http://localhost:50999/fetchAvailableModels';
const customModel = { name: 'example', displayName: 'Example', externalModelName: 'example-model' };

function createFixture(
  response: Response,
  models: unknown[] = [customModel],
  options?: { href?: string; executeJavaScript?: (code: string) => unknown },
) {
  let onDomLoaded = () => {};
  const exposeInMainWorld = vi.fn();
  const vendorStorage = Object.freeze({ getItems: vi.fn(), updateItems: vi.fn() });
  const nativeFetch = vi.fn().mockResolvedValue(response);
  const getModels = vi.fn().mockResolvedValue(models);
  const nativeOpen = vi.fn();
  const nativeSend = vi.fn();
  class TestXHR {
    readyState = 0;
    status = 0;
    responseType = '';
    contentType = 'application/json';
    responseText = '{"models":{"existing":{"displayName":"Existing"}}}';
    response: unknown = this.responseText;
    onreadystatechange: ((event: Event) => unknown) | null = null;
    onload: (() => void) | null = null;
    open(...args: unknown[]) {
      nativeOpen(...args);
    }
    send(...args: unknown[]) {
      nativeSend(...args);
    }
    getResponseHeader() {
      return this.contentType;
    }
    complete() {
      this.readyState = 4;
      this.status = 200;
      const result = this.onreadystatechange?.(new Event('readystatechange'));
      this.onload?.();
      return result;
    }
  }
  const window = {
    location: { href: options?.href ?? 'http://localhost:54321/', pathname: '/', hash: '' },
    nativeStorage: vendorStorage,
    fetch: nativeFetch as typeof fetch,
    addEventListener: (name: string, callback: () => void) => {
      if (name === 'DOMContentLoaded') onDomLoaded = callback;
    },
  };
  runInNewContext(preload, {
    exports: {},
    require: (id: string) => {
      if (id !== 'electron') throw new Error(`Unexpected preload dependency: ${id}`);
      return {
        contextBridge: { exposeInMainWorld },
        ipcRenderer: { invoke: getModels },
        webFrame: options?.executeJavaScript ? { executeJavaScript: options.executeJavaScript } : {},
      };
    },
    window,
    document: { querySelectorAll: () => [], getElementById: () => null },
    location: window.location,
    setInterval: vi.fn(),
    XMLHttpRequest: TestXHR,
    URL,
    Request,
    Response,
    console,
  });
  onDomLoaded();
  return { window, nativeFetch, getModels, TestXHR, nativeOpen, nativeSend, exposeInMainWorld, vendorStorage };
}

describe('preload model-response compatibility', () => {
  it('runs with Electron alone and preserves APIs exposed by the vendor preload', () => {
    const fixture = createFixture(new Response());
    expect(fixture.exposeInMainWorld).not.toHaveBeenCalled();
    expect(fixture.window.nativeStorage).toBe(fixture.vendorStorage);
    expect(Object.keys(fixture.window.nativeStorage)).toEqual(['getItems', 'updateItems']);
  });

  it.each(['string', 'URL', 'Request'])('accepts %s fetch input and injects plain JSON model lists', async (kind) => {
    const original = new Response('{"models":{"existing":{"displayName":"Existing"}}}', {
      headers: { 'content-type': 'Application/JSON; charset=utf-8' },
    });
    const fixture = createFixture(original);
    const input = kind === 'URL' ? new URL(modelsUrl) : kind === 'Request' ? new Request(modelsUrl) : modelsUrl;
    const result = await fixture.window.fetch(input);
    expect(fixture.nativeFetch).toHaveBeenCalledWith(input, undefined);
    expect(await result.json()).toMatchObject({
      models: { existing: { displayName: 'Existing' }, 'custom-example-model': { displayName: 'Example' } },
    });
    expect(original.bodyUsed).toBe(false);
  });

  it.each([
    'http://localhost:54321/exa.language_server_pb.LanguageServerService/GetAvailableModels',
    'http://localhost:54321/LanguageServerService/GetAvailableModels',
  ])('leaves RPC responses untouched even when labeled JSON: %s', async (url) => {
    const original = new Response('\0\0\0\0\x02{}', { headers: { 'content-type': 'application/json' } });
    const clone = vi.spyOn(original, 'clone');
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(url)).toBe(original);
    expect(clone).not.toHaveBeenCalled();
    expect(fixture.getModels).not.toHaveBeenCalled();
    expect(original.bodyUsed).toBe(false);
  });

  it.each(['application/connect+json', 'application/proto', 'application/json-seq', 'text/event-stream', ''])(
    'does not read, clone, or replace a %s response',
    async (contentType) => {
      const original = new Response('protocol frame', { headers: { 'content-type': contentType } });
      const clone = vi.spyOn(original, 'clone');
      const fixture = createFixture(original);
      expect(await fixture.window.fetch(modelsUrl)).toBe(original);
      expect(clone).not.toHaveBeenCalled();
      expect(fixture.getModels).not.toHaveBeenCalled();
      expect(original.bodyUsed).toBe(false);
    },
  );

  it('preserves invalid JSON and its unread original body', async () => {
    const original = new Response('not valid JSON', { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
    expect(original.bodyUsed).toBe(false);
    expect(await original.text()).toBe('not valid JSON');
  });

  it('passes unrelated URLs and unsuccessful responses through', async () => {
    const original = new Response('forbidden', { status: 403, headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
    expect(await fixture.window.fetch(new URL('http://localhost:54321/health'))).toBe(original);
    expect(fixture.getModels).not.toHaveBeenCalled();
  });

  it('preserves the fetch rejection when the request fails', async () => {
    const fixture = createFixture(new Response());
    const failure = new TypeError('Network request failed');
    fixture.nativeFetch.mockRejectedValue(failure);
    await expect(fixture.window.fetch(new URL(modelsUrl))).rejects.toBe(failure);
  });

  it('preserves omitted and explicit synchronous XHR open modes', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    xhr.open('GET', modelsUrl);
    expect(fixture.nativeOpen).toHaveBeenLastCalledWith('GET', modelsUrl, true, undefined, undefined);
    xhr.open('GET', modelsUrl, false);
    expect(fixture.nativeOpen).toHaveBeenLastCalledWith('GET', modelsUrl, false, undefined, undefined);
  });

  it('never replaces a Connect-RPC XHR event handler', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const onReady = vi.fn();
    xhr.onreadystatechange = onReady;
    xhr.open('POST', 'http://localhost:54321/exa.language_server_pb.LanguageServerService/GetAvailableModels');
    xhr.send();
    expect(xhr.onreadystatechange).toBe(onReady);
    expect(fixture.getModels).not.toHaveBeenCalled();
  });

  it.each([
    { contentType: 'application/connect+json', responseType: '' },
    { contentType: 'text/event-stream', responseType: '' },
    { contentType: 'application/json', responseType: 'arraybuffer' },
    { contentType: 'application/json', responseType: 'json' },
  ])('does not read unsupported XHR responses and preserves native event order: %j', (options) => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    Object.assign(xhr, options);
    const readText = vi.fn(() => {
      throw new Error('Unsupported responseText access');
    });
    Object.defineProperty(xhr, 'responseText', { get: readText });
    const events: string[] = [];
    xhr.onreadystatechange = () => events.push('readystatechange');
    xhr.onload = () => events.push('load');
    xhr.open('GET', modelsUrl);
    xhr.send();
    expect(xhr.complete()).toBeUndefined();
    expect(events).toEqual(['readystatechange', 'load']);
    expect(readText).not.toHaveBeenCalled();
  });

  it('injects cached XHR JSON without delaying readystatechange behind load', async () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const events: string[] = [];
    xhr.onreadystatechange = () => events.push('readystatechange');
    xhr.onload = () => events.push('load');
    xhr.open('GET', modelsUrl);
    xhr.send();
    await new Promise((resolve) => setImmediate(resolve));
    xhr.complete();
    expect(JSON.parse(xhr.responseText)).toMatchObject({
      models: { existing: { displayName: 'Existing' }, 'custom-example-model': { displayName: 'Example' } },
    });
    expect(events).toEqual(['readystatechange', 'load']);
  });

  it('keeps synchronous XHR completion synchronous when the model cache is empty', () => {
    const fixture = createFixture(new Response());
    const xhr = new fixture.TestXHR();
    const original = xhr.responseText;
    const onReady = vi.fn();
    xhr.onreadystatechange = onReady;
    xhr.open('GET', modelsUrl, false);
    xhr.send();
    expect(xhr.complete()).toBeUndefined();
    expect(onReady).toHaveBeenCalledOnce();
    expect(fixture.getModels).not.toHaveBeenCalled();
    expect(xhr.responseText).toBe(original);
  });

  it.each(['fetch', 'xhr'])(
    'preserves authoritative proxy effort variants without duplicate injection through %s',
    async (transport) => {
      const models = ['low', 'medium', 'high'].map((effort, index) => ({
        ...customModel,
        name: `models/effort-${effort}`,
        displayName: `Example ${effort}`,
        nativeCatalogId: `custom-effort-${effort}-identity`,
        nativeModelId: `MODEL_PLACEHOLDER_M${30 + index}`,
        nativePickerAvailable: true,
      }));
      const catalog = {
        models: Object.fromEntries(
          models.map((model) => [
            model.nativeCatalogId,
            {
              displayName: model.displayName,
              model: model.nativeModelId,
              supportsImages: true,
              maxTokens: 32000,
              quotaInfo: { remainingFraction: 0.25 },
            },
          ]),
        ),
      };
      const responseText = JSON.stringify(catalog);
      const original = new Response(responseText, { headers: { 'content-type': 'application/json' } });
      const fixture = createFixture(original, models);
      if (transport === 'fetch') {
        const response = await fixture.window.fetch(modelsUrl);
        expect(response).toBe(original);
        expect(await response.json()).toEqual(catalog);
      } else {
        const xhr = new fixture.TestXHR();
        xhr.responseText = responseText;
        xhr.open('GET', modelsUrl);
        xhr.send();
        await new Promise((resolve) => setImmediate(resolve));
        xhr.complete();
        expect(xhr.responseText).toBe(responseText);
      }
    },
  );

  it('uses IPC-assigned identities and never guesses for an unavailable native picker slot', async () => {
    const fixture = createFixture(new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } }), [
      {
        ...customModel,
        nativeCatalogId: 'custom-assigned-id',
        nativeModelId: 'MODEL_PLACEHOLDER_M640',
        nativePickerAvailable: true,
      },
      { ...customModel, name: 'overflow', nativeCatalogId: 'custom-overflow', nativePickerAvailable: false },
    ]);
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(Object.keys(result.models)).toEqual(['custom-assigned-id']);
    expect(result.models['custom-assigned-id'].model).toBe('MODEL_PLACEHOLDER_M640');
  });

  it.each(['fetch', 'xhr'])(
    'preserves calculated checkpoint policy and real model limits in %s fallback',
    async (transport) => {
      const nativeModelExperiments = {
        experiments: {
          CASCADE_USE_EXPERIMENT_CHECKPOINTER: {
            stringValue: JSON.stringify({
              useLastPlannerModel: true,
              maxOutputTokens: 8192,
              maxTokenLimit: 75784,
              tokenThreshold: 68000,
            }),
          },
        },
      };
      const fixture = createFixture(
        new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } }),
        [
          {
            ...customModel,
            nativeCatalogId: 'custom-threshold',
            nativeModelId: 'MODEL_PLACEHOLDER_M640',
            nativePickerAvailable: true,
            contextWindow: 85000,
            nativeContextWindow: 90000,
            nativeMaxOutputTokens: 8192,
            nativeModelExperiments,
          },
        ],
      );
      let result: { models: Record<string, unknown> };
      if (transport === 'fetch')
        result = (await (await fixture.window.fetch(modelsUrl)).json()) as { models: Record<string, unknown> };
      else {
        const xhr = new fixture.TestXHR();
        xhr.open('GET', modelsUrl);
        xhr.send();
        await new Promise((resolve) => setImmediate(resolve));
        xhr.complete();
        result = JSON.parse(xhr.responseText);
      }
      expect(result.models['custom-threshold']).toMatchObject({
        maxTokens: 90000,
        maxOutputTokens: 8192,
        modelExperiments: nativeModelExperiments,
      });
    },
  );

  it('does not invent a shared legacy alias for older IPC effort variants', async () => {
    const original = new Response('{"models":{}}', { headers: { 'content-type': 'application/json' } });
    const fixture = createFixture(original, [customModel, { ...customModel, name: 'another-effort' }]);
    expect(await fixture.window.fetch(modelsUrl)).toBe(original);
  });

  it('disambiguates labels in plain JSON fallback while preserving native and already-injected entries', async () => {
    const native = { displayName: 'Example', model: 'NATIVE_MODEL' };
    const fixture = createFixture(
      new Response(JSON.stringify({ models: { native } }), { headers: { 'content-type': 'application/json' } }),
      [
        {
          ...customModel,
          name: 'models/one',
          nativeCatalogId: 'custom-one',
          nativeModelId: 'MODEL_PLACEHOLDER_M640',
          nativePickerAvailable: true,
        },
        {
          ...customModel,
          name: 'models/two',
          nativeCatalogId: 'custom-two',
          nativeModelId: 'MODEL_PLACEHOLDER_M641',
          nativePickerAvailable: true,
        },
      ],
    );
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(result.models.native).toEqual(native);
    expect(
      new Set(
        Object.values(result.models as Record<string, { displayName?: string }>).map((entry) => entry.displayName),
      ).size,
    ).toBe(3);
    expect(result.groupedModels).toBeUndefined();
  });

  it('populates groupedModels in plain JSON fallback for multi-level @effort variants while preserving native groups', async () => {
    const nativeGroup = {
      displayName: 'Gemini 4 Neon',
      supportedThinkingLevels: [{ thinkingSuffix: 'high', thinkingDisplayName: 'High' }],
    };
    const fixture = createFixture(
      new Response(
        JSON.stringify({
          models: { 'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', model: 'NATIVE' } },
          groupedModels: { 'gemini-4-neon': nativeGroup },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
      [
        {
          ...customModel,
          name: 'models/hermes/xiaomi/mimo-v2.6-pro@xhigh',
          displayName: 'mimo-v2.6-pro (MiMo) (XHigh)',
          nativeCatalogId: 'custom-mimo-v2-6-pro-abc123def456-xhigh',
          nativeModelId: 'MODEL_PLACEHOLDER_M640',
          nativePickerAvailable: true,
        },
        {
          ...customModel,
          name: 'models/hermes/xiaomi/mimo-v2.6-pro@low',
          displayName: 'mimo-v2.6-pro (MiMo) (Low)',
          nativeCatalogId: 'custom-mimo-v2-6-pro-abc123def456-low',
          nativeModelId: 'MODEL_PLACEHOLDER_M641',
          nativePickerAvailable: true,
        },
      ],
    );
    const result = await (await fixture.window.fetch(modelsUrl)).json();
    expect(result.groupedModels['gemini-4-neon']).toEqual({
      ...nativeGroup,
      defaultThinkingSuffix: 'high',
    });
    expect(result.groupedModels['custom-mimo-v2-6-pro-abc123def456']).toEqual({
      displayName: 'mimo-v2.6-pro (MiMo)',
      supportedThinkingLevels: [
        { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
        { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' },
      ],
    });
  });

  it('sets defaultThinkingSuffix=high on custom and native groupedModels when high is supported, even with no custom models', async () => {
    const withHighCustom = createFixture(
      new Response(JSON.stringify({ models: {} }), { headers: { 'content-type': 'application/json' } }),
      [
        {
          ...customModel,
          name: 'models/hermes/xiaomi/mimo-v2.6-pro@medium',
          displayName: 'mimo-v2.6-pro (MiMo) (Medium)',
          nativeCatalogId: 'custom-mimo-v2-6-pro-abc123def456-medium',
          nativeModelId: 'MODEL_PLACEHOLDER_M640',
          nativePickerAvailable: true,
        },
        {
          ...customModel,
          name: 'models/hermes/xiaomi/mimo-v2.6-pro@high',
          displayName: 'mimo-v2.6-pro (MiMo) (High)',
          nativeCatalogId: 'custom-mimo-v2-6-pro-abc123def456-high',
          nativeModelId: 'MODEL_PLACEHOLDER_M641',
          nativePickerAvailable: true,
        },
      ],
    );
    const customResult = await (await withHighCustom.window.fetch(modelsUrl)).json();
    expect(customResult.groupedModels['custom-mimo-v2-6-pro-abc123def456']?.defaultThinkingSuffix).toBe('high');

    const nativeOnly = createFixture(
      new Response(
        JSON.stringify({
          models: { 'gemini-4-neon-high': { displayName: 'Gemini 4 Neon (High)', model: 'NATIVE' } },
          groupedModels: {
            'gemini-4-neon': {
              displayName: 'Gemini 4 Neon',
              supportedThinkingLevels: [
                { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
                { thinkingSuffix: 'high', thinkingDisplayName: 'High' },
              ],
            },
            'no-high-family': {
              displayName: 'No High',
              supportedThinkingLevels: [
                { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
                { thinkingSuffix: 'medium', thinkingDisplayName: 'Medium' },
              ],
            },
          },
        }),
        { headers: { 'content-type': 'application/json' } },
      ),
      [],
    );
    const nativeResult = await (await nativeOnly.window.fetch(modelsUrl)).json();
    expect(nativeResult.groupedModels['gemini-4-neon']?.defaultThinkingSuffix).toBe('high');
    expect(nativeResult.groupedModels['no-high-family']?.defaultThinkingSuffix).toBeUndefined();

    const plainOriginal = new Response(JSON.stringify({ models: { existing: { displayName: 'Existing' } } }), {
      headers: { 'content-type': 'application/json' },
    });
    const passthrough = createFixture(plainOriginal, []);
    expect(await passthrough.window.fetch(modelsUrl)).toBe(plainOriginal);
  });

  it.each(['http://localhost:54321/', 'https://127.0.0.1:11783/c/demo'])(
    'injects main-world Mendel poller capture script on loopback Hub origin %s',
    (href) => {
      const executeJavaScript = vi.fn().mockResolvedValue(undefined);
      createFixture(new Response(), [customModel], { href, executeJavaScript });
      expect(executeJavaScript).toHaveBeenCalledTimes(1);
      expect(executeJavaScript.mock.calls[0][0]).toContain('__agMendelPollers');
    },
  );

  it('skips main-world Mendel poller capture script on non-loopback origins', () => {
    const executeJavaScript = vi.fn().mockResolvedValue(undefined);
    createFixture(new Response(), [customModel], { href: 'https://example.com/', executeJavaScript });
    expect(executeJavaScript).not.toHaveBeenCalled();
  });

  it('captures only 300000ms non-visibility intervals in main world, leaves fetch untouched, and cleans up safely', () => {
    const executeJavaScript = vi.fn().mockResolvedValue(undefined);
    createFixture(new Response(), [customModel], { href: 'http://localhost:54321/', executeJavaScript });
    const captureScript = executeJavaScript.mock.calls[0][0] as string;

    const createMainWorld = () => {
      let nextIntervalId = 100;
      let nextTimeoutId = 200;
      const intervalCalls: Array<{ id: number; args: unknown[] }> = [];
      const clearedIntervals: number[] = [];
      const scheduledTimeouts: Array<{ id: number; fn: () => void; delay: number }> = [];
      const clearedTimeouts: number[] = [];
      const nativeFetch = vi.fn();

      const origSetInterval = vi.fn((...args: unknown[]) => {
        const id = ++nextIntervalId;
        intervalCalls.push({ id, args });
        return id;
      });
      const origClearInterval = vi.fn((id: number) => {
        clearedIntervals.push(id);
      });
      const origSetTimeout = vi.fn((fn: () => void, delay: number) => {
        const id = ++nextTimeoutId;
        scheduledTimeouts.push({ id, fn, delay });
        return id;
      });
      const origClearTimeout = vi.fn((id: number) => {
        clearedTimeouts.push(id);
      });

      const mainWindow: Record<string, unknown> = {
        fetch: nativeFetch,
        setInterval: origSetInterval,
        clearInterval: origClearInterval,
        setTimeout: origSetTimeout,
        clearTimeout: origClearTimeout,
      };

      runInNewContext(captureScript, {
        window: mainWindow,
        Function,
        Number,
      });

      return {
        mainWindow,
        nativeFetch,
        origSetInterval,
        origClearInterval,
        origClearTimeout,
        intervalCalls,
        clearedIntervals,
        scheduledTimeouts,
        clearedTimeouts,
      };
    };

    // Scenario A: selective capture, clearInterval pruning, and 30s timer restoration preserving pollers
    const worldA = createMainWorld();
    expect(worldA.mainWindow.fetch).toBe(worldA.nativeFetch);
    expect(worldA.scheduledTimeouts).toHaveLength(1);
    expect(worldA.scheduledTimeouts[0].delay).toBe(30000);

    const setIntervalA = worldA.mainWindow.setInterval as (
      fn: (...args: unknown[]) => void,
      delay: number,
      ...rest: unknown[]
    ) => number;
    const clearIntervalA = worldA.mainWindow.clearInterval as (id: number) => void;

    const mendelFn = function (tag?: string) {
      return tag ?? 'polled';
    };
    const telemetryFn = function () {
      return 'visibilityState';
    };
    const shortFn = function () {
      return 'short';
    };
    const disposableFn = function () {
      return 'disposable';
    };

    const mendelId = setIntervalA(mendelFn, 300000, 'extra-arg');
    setIntervalA(telemetryFn, 300000);
    setIntervalA(shortFn, 60000);
    const disposableId = setIntervalA(disposableFn, 300000);

    expect(worldA.intervalCalls[0].args).toEqual([mendelFn, 300000, 'extra-arg']);
    expect(worldA.mainWindow.__agMendelPollers).toEqual([
      { id: mendelId, fn: mendelFn },
      { id: disposableId, fn: disposableFn },
    ]);

    clearIntervalA(disposableId);
    expect(worldA.clearedIntervals).toContain(disposableId);
    expect(worldA.mainWindow.__agMendelPollers).toEqual([{ id: mendelId, fn: mendelFn }]);

    // After 30s, native timers are restored while captured pollers remain available for 60s/120s retries.
    worldA.scheduledTimeouts[0].fn();
    expect(worldA.mainWindow.setInterval).toBe(worldA.origSetInterval);
    expect(worldA.mainWindow.clearInterval).toBe(worldA.origClearInterval);
    expect(worldA.mainWindow.__agMendelPollers).toEqual([{ id: mendelId, fn: mendelFn }]);

    // Scenario B: explicit cleanup before 30s restores timers, cancels timeout, and empties pollers
    const worldB = createMainWorld();
    const setIntervalB = worldB.mainWindow.setInterval as (fn: () => void, delay: number) => number;
    setIntervalB(mendelFn, 300000);
    expect((worldB.mainWindow.__agMendelPollers as unknown[]).length).toBe(1);

    (worldB.mainWindow.__agMendelPollerCleanup as () => void)();
    expect(worldB.clearedTimeouts).toEqual([worldB.scheduledTimeouts[0].id]);
    expect(worldB.mainWindow.setInterval).toBe(worldB.origSetInterval);
    expect(worldB.mainWindow.clearInterval).toBe(worldB.origClearInterval);
    expect(worldB.mainWindow.__agMendelPollers).toEqual([]);
  });

  it('intercepts loopback /connect-websocket GetMendelFlags responses for immediate orchestrator visibility without touching unrelated sockets', () => {
    const executeJavaScript = vi.fn().mockResolvedValue(undefined);
    createFixture(new Response(), [customModel], { href: 'http://127.0.0.1:54321/', executeJavaScript });
    const captureScript = executeJavaScript.mock.calls[0][0] as string;

    const createWsWorld = (withCustomRoles?: { orchestrators: string[]; executors: string[] }) => {
      const sentFrames: string[] = [];
      const nativeFetch = vi.fn();
      const origSetInterval = vi.fn(() => 1);
      const origClearInterval = vi.fn();
      const origSetTimeout = vi.fn(() => 2);
      const origClearTimeout = vi.fn();

      // Simulate Chromium's EventTarget prototype accessor for `onmessage` plus add/removeEventListener
      class FakeEvent {
        type: string;
        data: unknown;
        origin = '';
        lastEventId = '';
        constructor(type: string, init?: { data?: unknown }) {
          this.type = type;
          this.data = init?.data;
        }
      }

      class OrigWebSocket {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        url: string;
        protocols?: string | string[];
        private _onmessage: ((ev: FakeEvent) => void) | null = null;
        private _listeners = new Map<string, Set<unknown>>();

        constructor(url: string, protocols?: string | string[]) {
          this.url = url;
          this.protocols = protocols;
        }
        send(data: string) {
          sentFrames.push(data);
        }
        addEventListener(type: string, listener: unknown) {
          if (!this._listeners.has(type)) this._listeners.set(type, new Set());
          this._listeners.get(type)!.add(listener);
        }
        removeEventListener(type: string, listener: unknown) {
          this._listeners.get(type)?.delete(listener);
        }
        emitMessage(rawData: string) {
          const ev = new FakeEvent('message', { data: rawData });
          this._onmessage?.(ev);
          for (const listener of this._listeners.get('message') ?? []) {
            if (typeof listener === 'function') {
              (listener as (e: FakeEvent) => void).call(this, ev);
            } else if (
              listener &&
              typeof (listener as { handleEvent?: (e: FakeEvent) => void }).handleEvent === 'function'
            ) {
              (listener as { handleEvent: (e: FakeEvent) => void }).handleEvent(ev);
            }
          }
        }
        emitClose() {
          const ev = new FakeEvent('close');
          for (const listener of this._listeners.get('close') ?? []) {
            if (typeof listener === 'function') (listener as (e: FakeEvent) => void).call(this, ev);
          }
        }
      }
      Object.defineProperty(OrigWebSocket.prototype, 'onmessage', {
        configurable: true,
        enumerable: true,
        get(this: { _onmessage?: ((ev: FakeEvent) => void) | null }) {
          return this._onmessage ?? null;
        },
        set(this: { _onmessage?: ((ev: FakeEvent) => void) | null }, fn: ((ev: FakeEvent) => void) | null) {
          this._onmessage = fn;
        },
      });

      const mainWindow: Record<string, unknown> = {
        WebSocket: OrigWebSocket,
        MessageEvent: FakeEvent,
        URL,
        fetch: nativeFetch,
        setInterval: origSetInterval,
        clearInterval: origClearInterval,
        setTimeout: origSetTimeout,
        clearTimeout: origClearTimeout,
      };
      if (withCustomRoles) {
        mainWindow.__agCustomOrchestratorRoles = withCustomRoles;
      }

      runInNewContext(captureScript, {
        window: mainWindow,
        Function,
        Number,
        URL,
        MessageEvent: FakeEvent,
      });

      return { mainWindow, OrigWebSocket, sentFrames, nativeFetch };
    };

    // 1. Cold-start `data` frame with disabled/omitted flags via prototype-accessor `onmessage`
    const world = createWsWorld();
    const WrappedWS = world.mainWindow.WebSocket as unknown as {
      new (
        url: string,
        protocols?: string | string[],
      ): {
        url: string;
        send: (data: string) => void;
        onmessage: ((ev: { data: unknown }) => void) | null;
        addEventListener: (type: string, listener: unknown) => void;
        removeEventListener: (type: string, listener: unknown) => void;
        emitMessage: (raw: string) => void;
        emitClose: () => void;
      };
      CONNECTING: number;
      OPEN: number;
      CLOSING: number;
      CLOSED: number;
    };
    expect(WrappedWS.CONNECTING).toBe(0);
    expect(WrappedWS.OPEN).toBe(1);
    expect(WrappedWS.CLOSING).toBe(2);
    expect(WrappedWS.CLOSED).toBe(3);
    expect(world.mainWindow.fetch).toBe(world.nativeFetch);

    const ws = new WrappedWS('ws://127.0.0.1:54321/connect-websocket');
    expect(ws instanceof WrappedWS).toBe(true);
    expect(ws instanceof world.OrigWebSocket).toBe(true);

    const received: Array<{ type: string; streamId: string; payload?: Record<string, unknown>; statusCode?: number }> =
      [];
    const onMsg = (ev: { data: unknown }) => {
      received.push(JSON.parse(String(ev.data)) as (typeof received)[number]);
    };
    ws.onmessage = onMsg;
    expect(ws.onmessage).toBe(onMsg);

    ws.send(
      JSON.stringify({
        streamId: 's1',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(
      JSON.stringify({
        streamId: 's1',
        type: 'data',
        payload: {
          experimentConfig: {
            experiments: [
              { keyString: 'enable-orchestrator-model-selection', disabled: true, payload: {} },
              { keyString: 'unrelated-flag', disabled: false },
            ],
          },
        },
      }),
    );
    ws.emitMessage(JSON.stringify({ streamId: 's1', type: 'end', statusCode: 200 }));

    expect(received).toHaveLength(2);
    const exps1 = (received[0].payload?.experimentConfig as { experiments: Array<Record<string, unknown>> })
      .experiments;
    expect(exps1.find((e) => e.keyString === 'enable-orchestrator-model-selection')?.disabled).toBe(false);
    expect(exps1.find((e) => e.keyString === 'unrelated-flag')).toEqual({
      keyString: 'unrelated-flag',
      disabled: false,
    });
    const rolesExp1 = exps1.find((e) => e.keyString === 'orchestrator-model-roles');
    expect(rolesExp1?.disabled).toBe(false);
    const parsedRoles1 = JSON.parse(String(rolesExp1?.string));
    expect(parsedRoles1.orchestrators).toContain('gemini-4-neon');
    expect(parsedRoles1.orchestrators).toContain('gemini-4-hydrogen');
    expect(parsedRoles1.executors).toContain('gemini-4-hydrogen');
    expect(parsedRoles1.executors).toContain('claude-opus-5-5');
    expect(received[1]).toEqual({ streamId: 's1', type: 'end', statusCode: 200 });

    // 2. Empty `end` (no `data` frame) synthesizes `data` before `end`, shared cleanly across multiple listeners
    received.length = 0;
    const addListenerFrames: unknown[] = [];
    const handleEventFrames: unknown[] = [];
    const fnListener = (ev: { data: unknown }) => addListenerFrames.push(JSON.parse(String(ev.data)));
    const objListener = {
      handleEvent(ev: { data: unknown }) {
        handleEventFrames.push(JSON.parse(String(ev.data)));
      },
    };
    ws.addEventListener('message', fnListener);
    ws.addEventListener('message', objListener);

    ws.send(
      JSON.stringify({
        streamId: 's2',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(JSON.stringify({ streamId: 's2', type: 'end', statusCode: 200 }));

    expect(received).toHaveLength(2);
    expect(received[0].type).toBe('data');
    expect(received[1]).toEqual({ streamId: 's2', type: 'end', statusCode: 200 });
    expect(addListenerFrames).toEqual(received);
    expect(handleEventFrames).toEqual(received);

    // Removing the wrapped listener works cleanly
    addListenerFrames.length = 0;
    ws.removeEventListener('message', fnListener);

    // 3. RPC errors (statusCode >= 400 or msg.error) do NOT synthesize fake data
    received.length = 0;
    handleEventFrames.length = 0;
    ws.send(
      JSON.stringify({
        streamId: 's3',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(JSON.stringify({ streamId: 's3', type: 'end', statusCode: 500 }));
    ws.send(
      JSON.stringify({
        streamId: 's4',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(JSON.stringify({ streamId: 's4', type: 'end', error: { code: 'unavailable', message: 'booting' } }));

    expect(received).toEqual([
      { streamId: 's3', type: 'end', statusCode: 500 },
      { streamId: 's4', type: 'end', error: { code: 'unavailable', message: 'booting' } },
    ]);
    expect(addListenerFrames).toEqual([]);
    expect(handleEventFrames).toEqual(received);

    // 4. Merging upstream roles: without __agCustomOrchestratorRoles keeps upstream custom-*; snake_case supported
    received.length = 0;
    ws.send(
      JSON.stringify({
        streamId: 's5',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(
      JSON.stringify({
        streamId: 's5',
        type: 'data',
        payload: {
          experiment_config: {
            experiments: [
              {
                key_string: 'orchestrator-model-roles',
                disabled: true,
                string: JSON.stringify({
                  orchestrators: ['gemini-4-neon', 'custom-proxy-orch'],
                  executors: ['gemini-4-hydrogen', 'custom-proxy-exec'],
                  extraField: 'preserved',
                }),
              },
            ],
          },
        },
      }),
    );
    const snakeExps = (received[0].payload?.experiment_config as { experiments: Array<Record<string, unknown>> })
      .experiments;
    expect(snakeExps.find((e) => e.key_string === 'enable-orchestrator-model-selection')).toEqual({
      key_string: 'enable-orchestrator-model-selection',
      disabled: false,
    });
    const snakeRoles = JSON.parse(
      String(snakeExps.find((e) => e.key_string === 'orchestrator-model-roles')?.string),
    ) as { orchestrators: string[]; executors: string[]; extraField?: string };
    expect(snakeRoles.extraField).toBe('preserved');
    expect(snakeRoles.orchestrators).toContain('custom-proxy-orch');
    expect(snakeRoles.orchestrators).toContain('gemini-helium');
    expect(snakeRoles.executors).toContain('custom-proxy-exec');
    expect(snakeRoles.executors).toContain('gemini-4-carbon');

    // With __agCustomOrchestratorRoles set, stale custom-* IDs are replaced by active custom roles
    received.length = 0;
    world.mainWindow.__agCustomOrchestratorRoles = {
      orchestrators: ['custom-active-orch'],
      executors: ['custom-active-exec'],
    };
    ws.send(
      JSON.stringify({
        streamId: 's6',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    ws.emitMessage(
      JSON.stringify({
        streamId: 's6',
        type: 'data',
        payload: {
          experimentConfig: {
            experiments: [
              {
                keyString: 'orchestrator-model-roles',
                disabled: false,
                string: JSON.stringify({
                  orchestrators: ['gemini-4-neon', 'custom-stale-orch'],
                  executors: ['gemini-4-hydrogen', 'custom-stale-exec'],
                }),
              },
            ],
          },
        },
      }),
    );
    const replacedRoles = JSON.parse(
      String(
        (received[0].payload?.experimentConfig as { experiments: Array<Record<string, unknown>> }).experiments.find(
          (e) => e.keyString === 'orchestrator-model-roles',
        )?.string,
      ),
    ) as { orchestrators: string[]; executors: string[] };
    expect(replacedRoles.orchestrators).not.toContain('custom-stale-orch');
    expect(replacedRoles.orchestrators).toContain('custom-active-orch');
    expect(replacedRoles.executors).not.toContain('custom-stale-exec');
    expect(replacedRoles.executors).toContain('custom-active-exec');

    // 5. Unrelated RPC streams & malformed JSON pass through unmodified
    received.length = 0;
    ws.send(
      JSON.stringify({
        streamId: 'other-1',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/StreamCascadeReactiveUpdates',
      }),
    );
    const rawOther = JSON.stringify({ streamId: 'other-1', type: 'data', payload: { ok: true } });
    const rawDirectEvents: unknown[] = [];
    const directWs = new WrappedWS('ws://localhost:54321/connect-websocket');
    directWs.onmessage = (ev) => rawDirectEvents.push(ev.data);
    directWs.emitMessage(rawOther);
    directWs.emitMessage('{not-json');
    expect(rawDirectEvents).toEqual([rawOther, '{not-json']);

    // Non-/connect-websocket and non-loopback WebSockets remain completely unwrapped
    const otherPathWs = new WrappedWS('ws://127.0.0.1:54321/other-ws');
    const remoteWs = new WrappedWS('wss://example.com/connect-websocket');
    expect(otherPathWs.send).toBe(world.OrigWebSocket.prototype.send);
    expect(remoteWs.send).toBe(world.OrigWebSocket.prototype.send);
    expect(Object.getOwnPropertyDescriptor(otherPathWs, 'onmessage')).toBeUndefined();
    expect(Object.getOwnPropertyDescriptor(remoteWs, 'onmessage')).toBeUndefined();

    // Poller cleanup keeps WebSocket interception active for subsequent polls/reconnects
    (world.mainWindow.__agMendelPollerCleanup as () => void)();
    expect(world.mainWindow.WebSocket).toBe(WrappedWS);
    ws.emitClose();
    const reconnected = new WrappedWS('wss://[::1]:54321/connect-websocket');
    const reconnectedEvents: Array<Record<string, unknown>> = [];
    reconnected.onmessage = (ev) => reconnectedEvents.push(JSON.parse(String(ev.data)) as Record<string, unknown>);
    reconnected.send(
      JSON.stringify({
        streamId: 's7',
        type: 'start',
        procedure: '/exa.language_server_pb.LanguageServerService/GetMendelFlags',
      }),
    );
    reconnected.emitMessage(JSON.stringify({ streamId: 's7', type: 'end', statusCode: 200 }));
    expect(reconnectedEvents).toHaveLength(2);
    expect(reconnectedEvents[0].type).toBe('data');
  });
});
