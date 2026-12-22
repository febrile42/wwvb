// The app's time sync (Worker /time NTP-style, /cdn-cgi/trace fallback, device clock),
// driven in Chromium with fetch mocked in-page before the app's own scripts run.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
after(async () => { await browser?.close(); await server?.close(); });

// Installed via addInitScript. cfg: {offset, time: 'ok'|'503'|'reject', trace: 'ms'|'sec'|'503'|'reject',
// delays: [[up, down], ...] cycled per call, stored}. Server time is stamped from the page's own monotonic
// clock (performance.timeOrigin + performance.now(), which the app's offset is defined against) plus
// cfg.offset, between the up and down delays.
function mockInit(cfg) {
  if (cfg.stored) localStorage.setItem('wwvb.sync', JSON.stringify(cfg.stored));
  const realFetch = window.fetch.bind(window);
  const mono = () => performance.timeOrigin + performance.now();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (window.__mockLog = []);
  window.__timeCalls = 0;
  let n = 0;
  window.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' ? input : input.url, location.href);
    let kind = url.pathname === '/time' ? cfg.time : url.pathname === '/cdn-cgi/trace' ? cfg.trace : null;
    if (kind == null) return realFetch(input, init);
    if (url.pathname === '/time' && cfg.failEvery && ++window.__timeCalls % cfg.failEvery === 0) kind = 'reject';
    if (kind === 'reject') { log.push({ path: url.pathname, rejected: true }); throw new TypeError('Failed to fetch'); }
    if (kind === '503') { log.push({ path: url.pathname, status: 503 }); return new Response('nope', { status: 503 }); }
    const [up, down] = cfg.delays[n++ % cfg.delays.length];
    await sleep(up);
    const t = mono() + cfg.offset;
    await sleep(down);
    log.push({ path: url.pathname, up, down, t });
    if (url.pathname === '/time') return new Response(JSON.stringify({ t }), { headers: { 'content-type': 'application/json' } });
    let ts = cfg.trace === 'sec' ? String(Math.floor(t / 1000)) : (t / 1000).toFixed(3);
    if (cfg.trace === 'ms' && ts.endsWith('.000')) ts = ts.slice(0, -3) + '001';
    return new Response(`fl=1\nh=example\nip=203.0.113.9\nts=${ts}\nvisit_scheme=https\nloc=US\n`, { headers: { 'content-type': 'text/plain' } });
  };
}

async function syncedPage(cfg) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(mockInit, cfg);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.base + '/');
  const ts = await page.evaluate(async () => { await WWVB.syncTime(); return WWVB.timeSync; });
  return { ctx, page, ts, errors };
}

const OFFSET = 123456.7; // network clock ahead of the device by ~2 minutes

test('NTP-style /time: lowest-RTT sample chosen, error within RTT/2 under asymmetric delays', async () => {
  // Asymmetric: up and down legs differ, so the midpoint estimate is biased by (up - down)/2.
  const delays = [[70, 10], [8, 45], [40, 90], [12, 70], [60, 60], [90, 5], [30, 80], [50, 25], [20, 100]];
  const { ctx, page, ts, errors } = await syncedPage({ offset: OFFSET, time: 'ok', trace: 'reject', delays });
  try {
    assert.deepEqual(errors, []);
    assert.equal(ts.source, 'ntp');
    assert.equal(ts.state, 'ok');
    assert.equal(ts.samples, 8);
    const err = ts.offsetMs - OFFSET;
    assert.ok(Math.abs(err) <= ts.rttMs / 2, `offset error ${err.toFixed(2)} ms > RTT/2 ${(ts.rttMs / 2).toFixed(2)}`);
    assert.ok(Math.abs(err) <= ts.uncertaintyMs, 'reported ± covers the error');
    // The chosen sample is the [8, 45] one (lowest RTT among the 8 timed calls after the warm-up).
    assert.ok(ts.rttMs >= 53 && ts.rttMs < 53 + 15, `rtt ${ts.rttMs}`);
    assert.ok(err < -10 && err > -30, `asymmetry exercised: expected about -18.5 ms, got ${err.toFixed(2)}`);
    const log = await page.evaluate(() => window.__mockLog);
    assert.equal(log.filter((l) => l.path === '/time').length, 9, 'one warm-up plus 8 samples');
    assert.equal(log.filter((l) => l.path === '/cdn-cgi/trace').length, 0);
    const chip = await page.textContent('#chip');
    assert.match(chip, /Synced ±\d+ ms · NTP via Cloudflare/);
    const stored = await page.evaluate(() => JSON.parse(localStorage.getItem('wwvb.sync')));
    assert.equal(stored.source, 'ntp');
    // Corrected UTC really is the network clock.
    const drift = await page.evaluate((off) => WWVB.utcNow() - (performance.timeOrigin + performance.now() + off), OFFSET);
    assert.ok(Math.abs(drift - err) < 2);
  } finally { await ctx.close(); }
});

test('symmetric delays give a near-exact offset', async () => {
  const { ctx, ts } = await syncedPage({ offset: -98765.4, time: 'ok', trace: 'reject', delays: [[15, 15]] });
  try {
    assert.equal(ts.source, 'ntp');
    assert.ok(Math.abs(ts.offsetMs + 98765.4) <= Math.min(5, ts.rttMs / 2), `err ${ts.offsetMs + 98765.4}`);
  } finally { await ctx.close(); }
});

test('NTP-style /time survives lost samples: failed requests are skipped, not fatal', async () => {
  // Every 3rd /time request fails (calls 3, 6, 9): the warm-up succeeds, 5 of the 8 timed samples succeed.
  const { ctx, page, ts, errors } = await syncedPage({ offset: OFFSET, time: 'ok', trace: 'ms', delays: [[15, 15]], failEvery: 3 });
  try {
    assert.deepEqual(errors, []);
    assert.equal(ts.source, 'ntp');
    assert.equal(ts.state, 'ok');
    assert.equal(ts.samples, 5);
    assert.ok(Math.abs(ts.offsetMs - OFFSET) <= ts.uncertaintyMs, `err ${ts.offsetMs - OFFSET}`);
    const log = await page.evaluate(() => window.__mockLog);
    assert.equal(log.filter((l) => l.path === '/cdn-cgi/trace').length, 0, 'no fallback to trace');
  } finally { await ctx.close(); }
});

test('NTP-style /time gives up quickly when the first requests all fail', async () => {
  const { ctx, page, ts } = await syncedPage({ offset: OFFSET, time: 'reject', trace: 'ms', delays: [[10, 10]] });
  try {
    assert.equal(ts.source, 'trace');
    const log = await page.evaluate(() => window.__mockLog);
    // Only the first sync attempt: the page's own load-time sync may finish before syncedPage() calls
    // syncTime() again, which then makes a second, identical attempt.
    const first = log.slice(0, log.findIndex((l) => l.path === '/cdn-cgi/trace'));
    assert.equal(first.filter((l) => l.path === '/time').length, 2, 'warm-up plus one sample, then fall back');
  } finally { await ctx.close(); }
});

test('fallback to /cdn-cgi/trace with millisecond ts=', async () => {
  const { ctx, page, ts } = await syncedPage({ offset: OFFSET, time: '503', trace: 'ms', delays: [[10, 30]] });
  try {
    assert.equal(ts.source, 'trace');
    assert.equal(ts.state, 'ok');
    const err = ts.offsetMs - OFFSET;
    assert.ok(Math.abs(err) <= ts.rttMs / 2 + 1, `err ${err} rtt ${ts.rttMs}`); // +1: ts= has ms resolution
    assert.match(await page.textContent('#chip'), /Synced ±\d+ ms · Cloudflare edge/);
  } finally { await ctx.close(); }
});

test('fallback to /cdn-cgi/trace with whole-second ts= (second-edge detection)', { timeout: 40000 }, async () => {
  const { ctx, ts } = await syncedPage({ offset: OFFSET, time: 'reject', trace: 'sec', delays: [[6, 6], [9, 4], [4, 9]] });
  try {
    assert.equal(ts.source, 'trace');
    const err = ts.offsetMs - OFFSET;
    assert.ok(Math.abs(err) <= ts.uncertaintyMs + 1, `err ${err.toFixed(1)} vs ±${ts.uncertaintyMs}`);
    assert.ok(ts.uncertaintyMs <= 50, `edge detection should narrow to ~RTT, got ±${ts.uncertaintyMs}`);
    assert.ok(Math.abs(err) <= 25, `err ${err.toFixed(1)}`);
  } finally { await ctx.close(); }
});

// A stored sync from an hour ago, stamped when each test starts (the chip must read exactly "60 min ago").
const stale = () => ({ source: 'ntp', deviceDeltaMs: 5000, uncertaintyMs: 20, at: Date.now() - 3600000 });

test('fallback to the device clock when every network source fails; stale stored offset not applied', async () => {
  const { ctx, page, ts } = await syncedPage({ offset: OFFSET, time: 'reject', trace: 'reject', delays: [[1, 1]], stored: stale() });
  try {
    assert.equal(ts.source, 'device');
    assert.equal(ts.state, 'failed');
    assert.ok(ts.error && ts.error.length > 0);
    const d = await page.evaluate(() => WWVB.utcNow() - Date.now());
    assert.ok(Math.abs(d) < 5, `device clock used as-is, got ${d} ms`);
    assert.match(await page.textContent('#chip'), /Device clock · verified 60 min ago \(was \+5000 ms\)/);
  } finally { await ctx.close(); }
});

test('offline after a good sync in this page: no network attempt, the measured offset is kept', async () => {
  const { ctx, page } = await syncedPage({ offset: OFFSET, time: 'ok', trace: 'ms', delays: [[1, 1]], stored: stale() });
  try {
    const good = await page.evaluate(() => WWVB.timeSync);
    assert.equal(good.source, 'ntp');
    await ctx.setOffline(true);
    const before = await page.evaluate(() => window.__mockLog.length);
    const ts = await page.evaluate(async () => { await WWVB.syncTime(); return WWVB.timeSync; });
    assert.equal(await page.evaluate(() => navigator.onLine), false);
    assert.equal(await page.evaluate(() => window.__mockLog.length), before, 'no fetch while offline');
    // A failed re-check must not step the time base mid-transmission.
    assert.equal(ts.source, 'ntp');
    assert.equal(ts.state, 'stale');
    assert.match(ts.error, /offline/);
    assert.equal(ts.offsetMs, good.offsetMs);
    const d = await page.evaluate(() => WWVB.utcNow() - Date.now());
    assert.ok(Math.abs(d - OFFSET) <= good.rttMs / 2 + 5, `kept network offset, got ${d} ms`);
    assert.match(await page.textContent('#chip'), /^Synced ±\d+ ms · checked \d+ s ago/);
  } finally { await ctx.close(); }
});
