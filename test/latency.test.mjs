import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { WebSocket, WebSocketServer } from 'ws';
import { measureLatency } from '../latency-client.mjs';

async function startServer(t, config = {}) {
  const serverFile = fileURLToPath(new URL('../server.mjs', import.meta.url));
  const child = spawn(process.execPath, [serverFile], {
    env: { ...process.env, PORT: '0', ALLOWED_ORIGINS: '*', MAX_CONNECTIONS: '1024', ...config },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  t.after(async () => {
    child.kill();
    await closed;
  });

  const lines = createInterface({ input: child.stdout });
  for await (const line of lines) {
    const port = line.match(/listening on port (\d+)/)?.[1];
    if (port) return { http: `http://127.0.0.1:${port}`, ws: `ws://127.0.0.1:${port}/ws` };
  }
  throw new Error('Latency server stopped before listening');
}

function upgradeStatus(url, origin) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, { origin });
    socket.once('error', reject);
    socket.once('unexpected-response', (request, response) => {
      response.resume();
      resolve(response.statusCode);
    });
    socket.once('open', () => {
      socket.close();
      reject(new Error('Upgrade unexpectedly succeeded'));
    });
  });
}

test('HTTP fallback has an empty uncached body and accepts any origin', { timeout: 8000 }, async t => {
  const { http } = await startServer(t);
  for (const [path, origin] of [['/', 'https://first.example'], ['/ping?v=1', 'https://other.example']]) {
    const response = await fetch(http + path, { headers: { Origin: origin } });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('access-control-allow-origin'), '*');
    assert.equal(response.headers.get('timing-allow-origin'), '*');
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(response.headers.get('content-length'), '0');
    assert.equal(await response.text(), '');
  }

  const preflight = await fetch(`${http}/ping`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://other.example',
      'Access-Control-Request-Method': 'GET',
      'Access-Control-Request-Headers': 'x-probe',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.match(preflight.headers.get('access-control-allow-methods'), /\bGET\b/);
  assert.equal(preflight.headers.get('access-control-allow-headers'), '*');
  assert.equal((await fetch(`${http}/ping`, { method: 'HEAD' })).status, 200);
  assert.equal((await fetch(`${http}/ping`, { method: 'POST' })).status, 405);
  assert.equal(await (await fetch(`${http}/healthz`)).text(), 'ok\n');
});

test('browser helper measures WebSocket RTT and falls back after a failed upgrade', { timeout: 8000 }, async t => {
  const { http, ws } = await startServer(t);
  const options = { websocketUrl: ws, httpUrl: `${http}/ping`, samples: 3 };
  const websocket = await measureLatency(options);
  assert.equal(websocket.transport, 'websocket');
  assert(websocket.connectMs >= 0);
  assert.equal(websocket.samplesMs.length, 3);
  assert.equal(websocket.medianMs, [...websocket.samplesMs].sort((a, b) => a - b)[1]);

  const fallback = await measureLatency({ ...options, websocketUrl: `${ws}/missing` });
  assert.equal(fallback.transport, 'http');
  assert.equal(fallback.connectMs, null);
  assert.equal(fallback.samplesMs.length, 3);
  assert(fallback.medianMs >= 0);
});

test('browser helper falls back if the socket opens and then stops responding', { timeout: 8000 }, async t => {
  const { http } = await startServer(t);
  const stalled = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  t.after(() => {
    for (const socket of stalled.clients) socket.terminate();
    return new Promise(resolve => stalled.close(resolve));
  });
  await once(stalled, 'listening');
  const result = await measureLatency({
    websocketUrl: `ws://127.0.0.1:${stalled.address().port}/ws`,
    httpUrl: `${http}/ping`,
    samples: 2,
    timeoutMs: 200,
  });
  assert.equal(result.transport, 'http');
  assert.equal(result.samplesMs.length, 2);
});

test('WebSocket origins and connection caps are independent of HTTP CORS', { timeout: 8000 }, async t => {
  const origin = 'https://allowed.example';
  const { http, ws } = await startServer(t, { ALLOWED_ORIGINS: origin, MAX_CONNECTIONS: '1' });
  assert.equal(await upgradeStatus(ws, 'https://denied.example'), 403);
  const allowed = new WebSocket(ws, { origin });
  t.after(() => allowed.terminate());
  await once(allowed, 'open');
  assert.equal(await upgradeStatus(ws, origin), 503);
  const response = await fetch(`${http}/ping`, { headers: { Origin: 'https://denied.example' } });
  assert.equal(response.headers.get('access-control-allow-origin'), '*');
});

test('WebSocket refuses unexpected messages and oversized payloads', { timeout: 8000 }, async t => {
  const { ws } = await startServer(t);
  const cases = [
    { payload: 'unexpected', status: 1008 },
    { payload: Buffer.from('ping'), status: 1008 },
    { payload: 'x'.repeat(17), status: 1009 },
  ];
  for (const { payload, status } of cases) {
    const socket = new WebSocket(ws);
    t.after(() => socket.terminate());
    await once(socket, 'open');
    const closed = once(socket, 'close');
    socket.send(payload);
    const [code] = await closed;
    assert.equal(code, status);
  }
});
