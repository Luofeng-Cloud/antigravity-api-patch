import * as http from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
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
  while (servers.length) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
});

function modelFor(apiUrl: string): CustomModel {
  return {
    name: 'models/hermes/test/relay-model@high',
    displayName: 'Relay (High)',
    description: '',
    provider: 'custom',
    apiFormat: 'openai',
    apiKey: 'fixture-invalid-token',
    apiUrl,
    externalModelName: 'relay-model',
    reasoningEffort: 'high',
  };
}

describe('custom model upstream auth status mapping', () => {
  for (const upstreamStatus of [401, 403]) {
    it(`remaps upstream ${upstreamStatus} to 400 so the language server does not treat it as its own auth failure`, async () => {
      const upstream = await startMockServer((req, res) => {
        req.resume();
        req.on('end', () => {
          res.writeHead(upstreamStatus, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'Invalid token' } }));
        });
      });
      const cfg = modelFor(upstream);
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
      const res = await fetch(proxy);
      expect(res.status).toBe(400);
      expect(res.status).not.toBe(upstreamStatus);
      const text = await res.text();
      expect(text).toContain(`HTTP ${upstreamStatus}`);
    });
  }
});
