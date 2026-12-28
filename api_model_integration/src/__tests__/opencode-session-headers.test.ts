import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import {
  OPENCODE_SESSION_HEADER,
  applyOpenCodeSessionHeaders,
  configuredSessionHosts,
  isOpenCodeSessionHost,
  normalizeHost,
  openCodeSessionId,
} from '../proxy/opencodeSession';
import { runCustomModelRequest, stopCustomRequests } from '../proxy/customRequest';
import type { CustomModel } from '../proxy';

const servers: http.Server[] = [];

async function startMockServer(handler: http.RequestListener): Promise<string> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const address = server.address() as { port: number };
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  stopCustomRequests();
  delete process.env.AGY_OPENCODE_SESSION_HOSTS;
  while (servers.length > 0) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

describe('OpenCode session identity helpers', () => {
  it('normalizes bracketed/trailing-dot hosts and matches configured gateway hosts', () => {
    expect(normalizeHost('[2001:db8::1]')).toBe('2001:db8::1');
    expect(normalizeHost('OpenCode.AI.')).toBe('opencode.ai');
    const env = {} as NodeJS.ProcessEnv;
    expect(isOpenCodeSessionHost('opencode.ai', env)).toBe(true);
    expect(isOpenCodeSessionHost('sub.opencode.ai', env)).toBe(true);
    expect(isOpenCodeSessionHost('opencode.ai.evil.test', env)).toBe(false);
    expect(isOpenCodeSessionHost('127.0.0.1', env)).toBe(false);
    expect(configuredSessionHosts({ AGY_OPENCODE_SESSION_HOSTS: '127.0.0.1, ::1' } as NodeJS.ProcessEnv)).toEqual([
      '127.0.0.1',
      '::1',
    ]);
    expect(isOpenCodeSessionHost('2001:db8::1', { AGY_OPENCODE_SESSION_HOSTS: '2001:db8::1' } as NodeJS.ProcessEnv)).toBe(
      true,
    );
    expect(
      isOpenCodeSessionHost('2001:db8::11', { AGY_OPENCODE_SESSION_HOSTS: '2001:db8::1' } as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it('prefers labels.cascade_id and produces session-… ids', () => {
    expect(openCodeSessionId({ labels: { cascade_id: 'conv-123' }, contents: [] })).toBe('session-conv-123');
    expect(openCodeSessionId({ conversationId: 'c-1' })).toBe('session-c-1');
    expect(openCodeSessionId({ sessionId: 'session-already' })).toBe('session-already');
  });

  it('falls back to a stable first-user-turn hash per conversation', () => {
    const a1 = openCodeSessionId({ contents: [{ role: 'user', parts: [{ text: 'hello A' }] }] });
    const a2 = openCodeSessionId({
      contents: [
        { role: 'user', parts: [{ text: 'hello A' }] },
        { role: 'model', parts: [{ text: 'reply' }] },
      ],
    });
    const b = openCodeSessionId({ contents: [{ role: 'user', parts: [{ text: 'hello B' }] }] });
    expect(a1).toMatch(/^session-agy-[0-9a-f]{24}$/);
    expect(a1).toBe(a2);
    expect(b).not.toBe(a1);
  });

  it('injects on matching hosts or when a placeholder header is configured, normalizing header casing', () => {
    const env = {} as NodeJS.ProcessEnv;

    const unrelated: Record<string, string> = {};
    expect(
      applyOpenCodeSessionHeaders(unrelated, { labels: { cascade_id: 'conv-abc' } }, new URL('http://127.0.0.1:3012/v1'), env),
    ).toBeUndefined();
    expect(unrelated[OPENCODE_SESSION_HEADER]).toBeUndefined();

    const matchedHost: Record<string, string> = {};
    expect(
      applyOpenCodeSessionHeaders(matchedHost, { labels: { cascade_id: 'conv-abc' } }, new URL('https://opencode.ai/v1'), env),
    ).toBe('session-conv-abc');
    expect(matchedHost[OPENCODE_SESSION_HEADER]).toBe('session-conv-abc');

    const withPlaceholder: Record<string, string> = { 'X-OpenCode-Session': 'agy-desktop-session' };
    expect(
      applyOpenCodeSessionHeaders(
        withPlaceholder,
        { labels: { cascade_id: 'conv-xyz' } },
        new URL('https://relay.example.com/v1'),
        env,
      ),
    ).toBe('session-conv-xyz');
    expect(withPlaceholder[OPENCODE_SESSION_HEADER]).toBe('session-conv-xyz');
    expect(withPlaceholder['X-OpenCode-Session']).toBeUndefined();
  });
});

describe('custom model request injects per-conversation x-opencode-session header', () => {
  function modelFor(apiUrl: string, customHeaders?: Record<string, string>): CustomModel {
    return {
      name: 'models/hermes/test/relay-model@high',
      displayName: 'Relay (High)',
      description: '',
      provider: 'custom',
      apiFormat: 'openai',
      apiKey: 'fixture-token',
      apiUrl,
      externalModelName: 'relay-model',
      reasoningEffort: 'high',
      ...(customHeaders ? { customHeaders } : {}),
    };
  }

  async function runCase(cascadeId: string, customHeaders?: Record<string, string>) {
    const seen: http.IncomingHttpHeaders[] = [];
    const upstream = await startMockServer((req, res) => {
      seen.push(req.headers);
      req.resume();
      req.on('end', () => {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ id: 'c1', choices: [{ delta: { content: 'ok' }, index: 0 }] })}\n\n`);
        res.write(
          `data: ${JSON.stringify({ id: 'c1', choices: [{ delta: {}, finish_reason: 'stop', index: 0 }] })}\n\n`,
        );
        res.write('data: [DONE]\n\n');
        res.end();
      });
    });
    const cfg = modelFor(upstream, customHeaders);
    const proxy = await startMockServer((_req, res) => {
      void runCustomModelRequest(
        res,
        cfg,
        {
          contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
          labels: { cascade_id: cascadeId },
        } as never,
        true,
        [cfg],
        false,
      );
    });
    const res = await fetch(proxy);
    const body = await res.text();
    return { status: res.status, body, seen };
  }

  it('injects distinct per-conversation headers on configured hosts', async () => {
    process.env.AGY_OPENCODE_SESSION_HOSTS = '127.0.0.1';
    const first = await runCase('conv-a');
    const second = await runCase('conv-b');
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.seen[0][OPENCODE_SESSION_HEADER]).toBe('session-conv-a');
    expect(second.seen[0][OPENCODE_SESSION_HEADER]).toBe('session-conv-b');
  });

  it('upgrades a static extra_headers placeholder into a per-conversation id on custom relays', async () => {
    delete process.env.AGY_OPENCODE_SESSION_HOSTS;
    const first = await runCase('conv-relay-1', { [OPENCODE_SESSION_HEADER]: 'agy-desktop-session' });
    const second = await runCase('conv-relay-2', { [OPENCODE_SESSION_HEADER]: 'agy-desktop-session' });
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.seen[0][OPENCODE_SESSION_HEADER]).toBe('session-conv-relay-1');
    expect(second.seen[0][OPENCODE_SESSION_HEADER]).toBe('session-conv-relay-2');
  });

  it('does not inject the header when neither host nor extra_headers opt in', async () => {
    delete process.env.AGY_OPENCODE_SESSION_HOSTS;
    const r = await runCase('conv-plain');
    expect(r.status).toBe(200);
    expect(r.seen[0][OPENCODE_SESSION_HEADER]).toBeUndefined();
  });
});
