import assert from 'node:assert/strict';
import test from 'node:test';
import { once } from 'node:events';
import net from 'node:net';
import { WebSocket } from 'ws';

import { createDevServer } from '../backend/dev-server.js';
import worker, { RoomDO } from '../backend/worker.js';

function open(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
}

function next(ws, type, timeout = 1000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${type}`)), timeout);
    const handler = (raw) => {
      const message = JSON.parse(raw.toString());
      if (!type || message.t === type) {
        clearTimeout(timer);
        ws.off('message', handler);
        resolve(message);
      }
    };
    ws.on('message', handler);
  });
}

async function closeServer(server) {
  for (const client of server.wss.clients) client.terminate();
  await new Promise((resolve) => server.close(resolve));
}

test('dev server has health endpoint, validates websocket route, and relays safely', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();

  const health = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, service: 'wavesync-signal' });
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/room?code=ABC234`)).status, 426);
  assert.equal((await fetch(`http://127.0.0.1:${port}/missing`)).status, 404);

  const bad = new WebSocket(`ws://127.0.0.1:${port}/api/room?code=BAD`);
  const [, response] = await once(bad, 'unexpected-response');
  assert.equal(response.statusCode, 400);

  const host = await open(`ws://127.0.0.1:${port}/api/room?code=ABC234`);
  host.send(JSON.stringify({ t: 'create', name: 'Host' }));
  const created = await next(host, 'created');
  assert.equal(created.role, 'host');

  const guest = await open(`ws://127.0.0.1:${port}/api/room?code=ABC234`);
  guest.send(JSON.stringify({ t: 'join', name: 'Guest' }));
  const joined = await next(guest, 'joined');
  assert.equal(joined.host, created.id);
  const peerJoin = await next(host, 'peer-join');
  assert.equal(peerJoin.id, joined.id);

  const signalPromise = next(host, 'signal');
  guest.send(JSON.stringify({ t: 'signal', to: created.id, data: { candidate: { candidate: 'candidate:1' } } }));
  assert.equal((await signalPromise).from, joined.id);

  host.close(1000);
  assert.equal((await next(guest, 'host-left')).recovering, true);
  guest.close();
});

test('stale room cleanup cannot delete a replacement room', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();
  const url = `ws://127.0.0.1:${port}/api/room?code=ABC234`;

  const oldHost = await open(url);
  oldHost.send(JSON.stringify({ t: 'create', name: 'Old host' }));
  await next(oldHost, 'created');
  const oldGuest = await open(url);
  oldGuest.send(JSON.stringify({ t: 'join', name: 'Old guest' }));
  await next(oldGuest, 'joined');
  oldHost.send(JSON.stringify({ t: 'leave' }));
  await once(oldHost, 'close');

  const replacement = await open(url);
  replacement.send(JSON.stringify({ t: 'create', name: 'Replacement' }));
  const created = await next(replacement, 'created');
  oldGuest.close();
  await once(oldGuest, 'close');

  const newcomer = await open(url);
  newcomer.send(JSON.stringify({ t: 'join', name: 'New guest' }));
  assert.equal((await next(newcomer, 'joined')).host, created.id);
  newcomer.close();
  replacement.close();
});

test('pending socket survives cleanup of another empty socket for the same room', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1', handshakeTimeoutMs: 1000 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();
  const url = `ws://127.0.0.1:${port}/api/room?code=ABC234`;

  const first = await open(url);
  const pending = await open(url);
  first.close();
  await once(first, 'close');
  pending.send(JSON.stringify({ t: 'create', name: 'Host' }));
  const created = await next(pending, 'created');

  const guest = await open(url);
  guest.send(JSON.stringify({ t: 'join', name: 'Guest' }));
  assert.equal((await next(guest, 'joined')).host, created.id);
  guest.close();
  pending.close();
});

test('dev server enforces handshake timeout and 64KiB payload limit before registration', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1', handshakeTimeoutMs: 1000 });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();

  const idle = await open(`ws://127.0.0.1:${port}/api/room?code=ABC234`);
  const [code] = await once(idle, 'close');
  assert.equal(code, 1008);

  const oversized = await open(`ws://127.0.0.1:${port}/api/room?code=ABC234`);
  oversized.send(JSON.stringify({ t: 'create', name: 'x'.repeat(65_536) }));
  const [largeCode] = await once(oversized, 'close');
  assert.equal(largeCode, 1009);
});

function rawHttp(port, payload) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let response = '';
    socket.setEncoding('utf8');
    socket.setTimeout(2000, () => {
      socket.destroy();
      reject(new Error('raw HTTP request timed out'));
    });
    socket.on('connect', () => socket.write(payload));
    socket.on('data', (chunk) => { response += chunk; });
    socket.on('end', () => resolve(response));
    socket.on('error', reject);
  });
}

test('dev server rejects malformed Host headers and non-GET health requests without crashing', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();

  const malformed = await rawHttp(port,
    'GET /api/health HTTP/1.1\r\nHost: [\r\nConnection: close\r\n\r\n');
  assert.match(malformed, /^HTTP\/1\.1 400 /);
  assert.match(malformed, /cache-control: no-store/i);

  const status = await fetch(`http://127.0.0.1:${port}/api/health`, { method: 'POST' });
  assert.equal(status.status, 405);
  assert.equal(status.headers.get('allow'), 'GET');
  assert.equal(status.headers.get('cache-control'), 'no-store');

  const roomHttp = await fetch(`http://127.0.0.1:${port}/api/room?code=ABC234`);
  assert.equal(roomHttp.status, 426);
  assert.equal(roomHttp.headers.get('cache-control'), 'no-store');

  // The server must still serve health after the malformed request.
  const healthy = await fetch(`http://127.0.0.1:${port}/api/health`);
  assert.equal(healthy.status, 200);
});

test('dev server validates websocket Origin while allowing same-host and loopback origins', async (t) => {
  const server = createDevServer({ port: 0, host: '127.0.0.1' });
  await once(server, 'listening');
  t.after(() => closeServer(server));
  const { port } = server.address();
  const url = `ws://127.0.0.1:${port}/api/room?code=ABC234`;

  const rejected = new WebSocket(url, { origin: 'https://evil.example' });
  const [, response] = await once(rejected, 'unexpected-response');
  assert.equal(response.statusCode, 403);

  const allowed = await new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { origin: `http://localhost:${port}` });
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
  });
  allowed.send(JSON.stringify({ t: 'create', name: 'Host' }));
  assert.equal((await next(allowed, 'created')).role, 'host');
  allowed.close();
});

test('worker enforces methods, upgrades, and cache headers without cross-origin regression', async () => {
  let forwarded = null;
  const env = {
    ROOMS: {
      idFromName: (name) => `do-${name}`,
      get: (id) => ({
        fetch: async (request) => {
          forwarded = { id, request };
          return new Response(null, { status: 200 });
        }
      })
    }
  };

  const healthPost = await worker.fetch(new Request('https://signal.example/api/health', { method: 'POST' }), env);
  assert.equal(healthPost.status, 405);
  assert.equal(healthPost.headers.get('allow'), 'GET');
  assert.equal(healthPost.headers.get('cache-control'), 'no-store');

  const roomPost = await worker.fetch(new Request('https://signal.example/api/room?code=ABC234', { method: 'POST' }), env);
  assert.equal(roomPost.status, 405);
  assert.equal(roomPost.headers.get('allow'), 'GET');
  assert.equal(roomPost.headers.get('cache-control'), 'no-store');

  const plainGet = await worker.fetch(new Request('https://signal.example/api/room?code=ABC234'), env);
  assert.equal(plainGet.status, 426);
  assert.equal(plainGet.headers.get('cache-control'), 'no-store');

  const badCode = await worker.fetch(new Request('https://signal.example/api/room?code=BAD', {
    headers: { Upgrade: 'websocket' }
  }), env);
  assert.equal(badCode.status, 400);
  assert.equal(badCode.headers.get('cache-control'), 'no-store');

  const unavailable = await worker.fetch(new Request('https://signal.example/api/room?code=ABC234', {
    headers: { Upgrade: 'websocket' }
  }), {});
  assert.equal(unavailable.status, 503);
  assert.equal(unavailable.headers.get('cache-control'), 'no-store');

  const crossOrigin = await worker.fetch(new Request('https://signal.example/api/room?code=ABC234', {
    headers: { Origin: 'https://dharshan-s-code.github.io', Upgrade: 'websocket' }
  }), env);
  assert.equal(crossOrigin.status, 200);
  assert.equal(forwarded.id, 'do-ABC234');
  assert.equal(forwarded.request.headers.get('origin'), 'https://dharshan-s-code.github.io');
});

test('room durable object rejects invalid code, method, and upgrade before accepting a socket', async () => {
  const room = new RoomDO({ storage: {} });
  const badCode = await room.fetch(new Request('https://do.example/api/room?code=BAD', {
    headers: { Upgrade: 'websocket' }
  }));
  assert.equal(badCode.status, 400);
  assert.equal(badCode.headers.get('cache-control'), 'no-store');

  const wrongMethod = await room.fetch(new Request('https://do.example/api/room?code=ABC234', {
    method: 'POST', headers: { Upgrade: 'websocket' }
  }));
  assert.equal(wrongMethod.status, 405);
  assert.equal(wrongMethod.headers.get('allow'), 'GET');
  assert.equal(wrongMethod.headers.get('cache-control'), 'no-store');

  const noUpgrade = await room.fetch(new Request('https://do.example/api/room?code=ABC234'));
  assert.equal(noUpgrade.status, 426);
  assert.equal(noUpgrade.headers.get('cache-control'), 'no-store');
});
