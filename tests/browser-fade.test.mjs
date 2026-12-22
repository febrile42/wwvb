// Start and Stop must fade the carrier, not switch it: a full-scale 20 kHz step makes the speaker pop.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
after(async () => { await browser?.close(); await server?.close(); });

test('Start fades in from 0 and Stop fades to 0 before closing the context', async () => {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    window.__gain = [];
    const P = AudioParam.prototype;
    for (const m of ['setValueAtTime', 'linearRampToValueAtTime']) {
      const orig = P[m];
      P[m] = function (v, t) { window.__gain.push([m, v]); return orig.call(this, v, t); };
    }
    const close = AudioContext.prototype.close;
    AudioContext.prototype.close = function () { window.__gain.push(['close']); return close.call(this); };
  });
  try {
    await page.goto(server.base + '/');
    await page.waitForFunction(() => window.WWVB && WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
    await page.click('#go');
    await page.waitForTimeout(800);
    const startLog = await page.evaluate(() => __gain.slice());
    assert.deepEqual(startLog.slice(0, 2), [['setValueAtTime', 0], ['linearRampToValueAtTime', 1]], 'fade in from 0');
    await page.evaluate(() => { __gain.length = 0; });
    await page.click('#go');
    await page.waitForTimeout(100);
    let log = await page.evaluate(() => __gain.slice());
    assert.ok(log.some(([m, v]) => m === 'linearRampToValueAtTime' && v === 0), 'fade out to 0');
    assert.ok(!log.some(([m]) => m === 'close'), 'context not closed before the fade ends');
    await page.waitForTimeout(600);
    log = await page.evaluate(() => __gain.slice());
    assert.ok(log.some(([m]) => m === 'close'), 'context closed after the fade');
    // A quick restart works.
    await page.click('#go');
    await page.waitForFunction(() => WWVB.engine.running, null, { timeout: 3000 });
    assert.deepEqual(errors, []);
  } finally { await ctx.close(); }
});
