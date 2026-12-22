// src/worker.js fetch handler with a fake env.ASSETS.
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

function fakeEnv() {
  const calls = [];
  return { calls, ASSETS: { fetch: async (req) => { calls.push(req); return new Response('asset', { headers: { 'x-from': 'assets' } }); } } };
}

test('GET /time: JSON with a finite numeric t, no-store, and never touches ASSETS', async () => {
  const env = fakeEnv();
  for (const url of ['https://x.test/time', 'https://x.test/time?r=abc123', 'https://x.test/time?w=1&x=2']) {
    const before = Date.now();
    const res = await worker.fetch(new Request(url), env);
    const after = Date.now();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /^application\/json/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    const text = await res.text();
    const body = JSON.parse(text);
    assert.equal(typeof body.t, 'number');
    assert.ok(Number.isFinite(body.t) && Number.isInteger(body.t));
    assert.ok(body.t >= before && body.t <= after, 'server time is the request time');
    assert.equal(res.headers.get('x-server-time'), String(body.t));
  }
  assert.equal(env.calls.length, 0);
});

test('HEAD /time: same headers, empty body', async () => {
  const env = fakeEnv();
  const res = await worker.fetch(new Request('https://x.test/time?r=1', { method: 'HEAD' }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type'), /^application\/json/);
  assert.ok(Number.isFinite(Number(res.headers.get('x-server-time'))));
  assert.equal(res.body, null);
  assert.equal(env.calls.length, 0);
});

test('other methods on /time are 405 with Allow and no-store', async () => {
  for (const method of ['POST', 'PUT', 'DELETE']) {
    const res = await worker.fetch(new Request('https://x.test/time', { method, body: method === 'DELETE' ? undefined : 'x' }), fakeEnv());
    assert.equal(res.status, 405);
    assert.equal(res.headers.get('allow'), 'GET, HEAD');
    assert.equal(res.headers.get('cache-control'), 'no-store');
  }
});

test('every other path delegates the unchanged request to ASSETS', async () => {
  for (const [method, path] of [['GET', '/'], ['GET', '/index.html'], ['GET', '/sw.js'], ['HEAD', '/icon.svg'],
    ['GET', '/time/'], ['GET', '/timex'], ['GET', '/TIME'], ['GET', '/cdn-cgi/trace'], ['GET', '/x/time'], ['POST', '/manifest.webmanifest']]) {
    const env = fakeEnv();
    const req = new Request('https://x.test' + path + '?q=1', { method, body: method === 'POST' ? 'b' : undefined });
    const res = await worker.fetch(req, env);
    assert.equal(env.calls.length, 1, `${method} ${path}`);
    assert.equal(env.calls[0], req, 'the original Request object is passed through');
    assert.equal(res.headers.get('x-from'), 'assets');
  }
});
