// The page in Chromium at 390x844, light and dark. Served through the real Worker
// (src/worker.js) so the page's own /time sync succeeds exactly as in production.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import { startServer, launchChromium } from './_env.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
// Screenshots for a human look; nothing asserts on them.
const SHOTS = mkdtempSync(path.join(os.tmpdir(), 'wwvb-ui-'));
after(async () => { await browser?.close(); await server?.close(); });

const swRequests = [];
const LIGHT_BG = 'rgb(244, 242, 238)', DARK_BG = 'rgb(21, 20, 18)';

async function open(colorScheme) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme });
  const requests = [], errors = [];
  ctx.on('request', (r) => { requests.push(r.url()); if (r.serviceWorker()) swRequests.push(r.url()); });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('requestfailed', (r) => errors.push('requestfailed: ' + r.url()));
  await page.goto(server.base + '/');
  await page.waitForFunction(() => window.WWVB && WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
  return { ctx, page, requests, errors };
}

function assertSameOrigin(requests) {
  assert.ok(requests.length > 0);
  for (const u of requests) {
    if (u.startsWith('data:') || u.startsWith('blob:')) continue;
    assert.equal(new URL(u).origin, server.base, `external request: ${u}`);
  }
}

const bg = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

for (const scheme of ['light', 'dark']) {
  test(`loads clean in ${scheme} mode at 390x844`, async () => {
    const { ctx, page, requests, errors } = await open(scheme);
    try {
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'system');
      assert.equal(await bg(page), scheme === 'dark' ? DARK_BG : LIGHT_BG, 'system theme follows the OS');
      assert.equal(await page.evaluate(() => WWVB.timeSync.source), 'ntp', 'synced against the Worker /time');
      assert.match(await page.textContent('#chip'), /Synced ±\d+ ms · NTP via Cloudflare/);
      // No horizontal overflow on a phone-sized viewport.
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 390));
      assert.equal(await page.locator('.cells .cell').count(), 60);
      assert.match(await page.textContent('#utc'), /^\d\d:\d\d:\d\d$/);
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(SHOTS, `ui-${scheme}.png`), fullPage: true });
      // Start and stop through the real AudioContext.
      await page.click('#go');
      await page.waitForFunction(() => WWVB.engine.running && WWVB.engine.phase === 'armed', null, { timeout: 5000 });
      assert.equal(await page.textContent('#go'), 'Stop');
      if (scheme === 'light') await page.screenshot({ path: path.join(SHOTS, 'ui-running-light.png') });
      await page.click('#go');
      assert.equal(await page.evaluate(() => WWVB.engine.running), false);
      await page.waitForTimeout(500);
      assert.deepEqual(errors, []);
      assertSameOrigin(requests);
    } finally { await ctx.close(); }
  });
}

test('theme switch cycles light / dark / system, persists, and system follows the OS', async () => {
  const { ctx, page, requests, errors } = await open('light');
  try {
    const choose = async (v) => {
      await page.click(`label[for="th-${v}"]`);
      assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), v);
      assert.equal(await page.evaluate(() => localStorage.getItem('wwvb.theme')), JSON.stringify(v));
      assert.equal(await page.isChecked(`#th-${v}`), true);
    };
    await choose('dark');
    assert.equal(await bg(page), DARK_BG);
    await choose('light');
    assert.equal(await bg(page), LIGHT_BG);
    await choose('system');
    assert.equal(await bg(page), LIGHT_BG);
    await page.emulateMedia({ colorScheme: 'dark' });
    assert.equal(await bg(page), DARK_BG, 'system -> dark when the OS goes dark');
    await page.emulateMedia({ colorScheme: 'light' });
    assert.equal(await bg(page), LIGHT_BG, 'and back');
    // Explicit choices ignore the OS.
    await choose('dark');
    await page.emulateMedia({ colorScheme: 'light' });
    assert.equal(await bg(page), DARK_BG);
    // Persisted across reload, applied before first paint (the inline head script).
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    assert.equal(await page.isChecked('#th-dark'), true);
    assert.equal(await bg(page), DARK_BG);
    await page.screenshot({ path: path.join(SHOTS, 'ui-forced-dark.png') });
    await choose('light');
    await page.reload();
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'light');
    assert.equal(await bg(page), LIGHT_BG);
    // Keyboard: arrow keys move within the radio group.
    await page.focus('#th-light');
    await page.keyboard.press('ArrowRight');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), 'dark');
    await page.waitForTimeout(300);
    assert.deepEqual(errors, []);
    assertSameOrigin(requests);
    // Service-worker fetches (shell caching) are observed at context level and covered by the same check.
    assert.ok(swRequests.length > 0, 'service-worker requests were observed');
  } finally { await ctx.close(); }
});

test('Start is keyboard reachable, has a visible focus ring, and toggles with Enter and Space', async () => {
  const { ctx, page, errors } = await open('light');
  try {
    let reached = false;
    for (let i = 0; i < 25 && !reached; i++) {
      await page.keyboard.press('Tab');
      reached = await page.evaluate(() => document.activeElement && document.activeElement.id === 'go');
    }
    assert.ok(reached, 'Tab reaches the Start button');
    const go = page.locator('#go');
    assert.equal(await go.getAttribute('type'), 'button');
    assert.equal(await go.textContent(), 'Start');
    const ring = await page.evaluate(() => { const s = getComputedStyle(document.activeElement); return { style: s.outlineStyle, width: parseFloat(s.outlineWidth) }; });
    assert.ok(ring.style !== 'none' && ring.width >= 2, `visible focus ring: ${JSON.stringify(ring)}`);
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => WWVB.engine.running, null, { timeout: 3000 });
    assert.equal(await go.getAttribute('aria-pressed'), 'true');
    assert.equal(await go.textContent(), 'Stop');
    await page.keyboard.press('Space');
    await page.waitForFunction(() => !WWVB.engine.running, null, { timeout: 3000 });
    assert.equal(await go.getAttribute('aria-pressed'), 'false');
    // Accessible names for the controls.
    for (const sel of ['#go', '#chip', '#th-light', '#th-dark', '#th-system', '#c-key', '#c-q', '#c-aud']) {
      const name = await page.locator(sel).evaluate((el) => (el.labels && el.labels[0] ? el.labels[0].textContent : el.textContent).trim());
      assert.ok(name.length > 0, `${sel} has an accessible name`);
    }
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});

test('service worker registers and never caches /time', async () => {
  const { ctx, page, requests, errors } = await open('light');
  try {
    await page.evaluate(() => navigator.serviceWorker.ready);
    await page.reload();
    await page.waitForFunction(() => navigator.serviceWorker.controller, null, { timeout: 5000 });
    await page.evaluate(async () => { await WWVB.syncTime(); });
    const keys = await page.evaluate(async () => {
      const out = [];
      for (const n of await caches.keys()) for (const r of await (await caches.open(n)).keys()) out.push(new URL(r.url).pathname);
      return out;
    });
    assert.ok(keys.includes('/'), `shell cached: ${keys}`);
    assert.ok(!keys.some((k) => k.startsWith('/time') || k.startsWith('/cdn-cgi')), `no /time in cache: ${keys}`);
    assert.equal(await page.evaluate(() => WWVB.timeSync.source), 'ntp');
    assert.deepEqual(errors, []);
    assertSameOrigin(requests);
    // Service-worker fetches (shell caching) are observed at context level and covered by the same check.
    assert.ok(swRequests.length > 0, 'service-worker requests were observed');
  } finally { await ctx.close(); }
});
