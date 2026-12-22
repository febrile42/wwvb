import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/worker.js';

const env = { ASSETS: { fetch: (req) => new Response('asset:' + new URL(req.url).pathname) } };

test('GET /time returns {t} with no-store', async () => {
  const before = Date.now();
  const res = await worker.fetch(new Request('https://x.test/time?r=1'), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.match(res.headers.get('content-type'), /application\/json/);
  const j = await res.json();
  assert.equal(typeof j.t, 'number');
  assert.ok(j.t >= before && j.t <= Date.now());
});

test('HEAD /time has no body', async () => {
  const res = await worker.fetch(new Request('https://x.test/time', { method: 'HEAD' }), env);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(await res.text(), '');
});

test('POST /time is 405', async () => {
  const res = await worker.fetch(new Request('https://x.test/time', { method: 'POST' }), env);
  assert.equal(res.status, 405);
});

test('everything else goes to assets', async () => {
  const res = await worker.fetch(new Request('https://x.test/index.html'), env);
  assert.equal(await res.text(), 'asset:/index.html');
});
