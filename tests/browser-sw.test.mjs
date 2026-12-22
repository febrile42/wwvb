// Service worker: a stalled network must not hold the app shell hostage, /index.html (a 307 on
// Workers static assets) is not precached, and only a navigation to / refreshes the cached shell.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';

const stall = { ms: 0 };
let server, browser;
before(async () => { server = await startServer({ stall }); browser = await launchChromium(); });
after(async () => { stall.ms = 0; await browser?.close(); await server?.close(); });

test('navigation falls back to the cached shell within ~2.5 s when the network stalls', { timeout: 40000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(server.base + '/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
    const keys = await page.evaluate(async () => {
      const out = [];
      for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) out.push(new URL(r.url).pathname);
      return out;
    });
    assert.ok(keys.includes('/'), `shell cached: ${keys}`);
    assert.ok(!keys.includes('/index.html'), `/index.html not precached: ${keys}`);
    stall.ms = 15000;
    const t0 = Date.now();
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 10000 });
    const dt = Date.now() - t0;
    assert.ok(dt < 5000, `shell painted after ${dt} ms with a stalled network`);
    assert.equal(await page.locator('#go').textContent(), 'Start');
  } finally { stall.ms = 0; await ctx.close(); }
});

test('opening another asset in a tab does not replace the cached app shell', { timeout: 40000 }, async () => {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  try {
    await page.goto(server.base + '/');
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
    // A navigation (not a subresource fetch) to the icon and the manifest, under the same SW scope.
    // Checked from the asset's own document: navigating back to / would itself refresh the shell.
    for (const p of ['/icon.svg', '/manifest.webmanifest']) {
      await page.goto(server.base + p);
      // Give the service worker's background cache write time to land (it would within a few ms).
      await page.waitForTimeout(500);
      const type = await page.evaluate(async () => {
        const hit = await caches.match('/');
        return hit && hit.headers.get('content-type');
      });
      assert.match(String(type), /^text\/html/, `after opening ${p}, the cached shell is ${type}`);
    }
  } finally { await ctx.close(); }
});
