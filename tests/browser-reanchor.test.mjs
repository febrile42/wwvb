// Engine re-anchors outside the once-a-minute path, on the real scheduler with an OfflineAudioContext
// shim (as in browser-engine.test.mjs) whose audio clock can be frozen:
//  1. an audio-clock stall shorter than the 1.5 s interruption limit is detected and corrected mid-minute;
//  2. a clock jump larger than the ~30 s scheduling lookahead skips straight to the current minute.
// Both must leave no silence and keep the 20 kHz carrier phase-continuous.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
after(async () => { await browser?.close(); await server?.close(); });

function shim(durSec) {
  window.AudioContext = function (opts) {
    const sr = (opts && opts.sampleRate) || 48000;
    const oc = new OfflineAudioContext(1, Math.round(durSec * sr), sr);
    const t0 = performance.now();
    let lost = 0, frozenAt = null;
    const ct = () => ((frozenAt ?? performance.now()) - t0 - lost) / 1000;
    window.__freeze = (ms) => { frozenAt = performance.now(); setTimeout(() => { lost += performance.now() - frozenAt; frozenAt = null; }, ms); };
    Object.defineProperty(oc, 'currentTime', { get: ct });
    Object.defineProperty(oc, 'state', { get: () => 'running' });
    Object.defineProperty(oc, 'outputLatency', { value: 0 });
    Object.defineProperty(oc, 'baseLatency', { value: 0 });
    oc.getOutputTimestamp = () => ({ contextTime: ct(), performanceTime: frozenAt ?? performance.now() });
    oc.resume = () => Promise.resolve();
    oc.close = () => Promise.resolve();
    window.__oc = oc;
    return oc;
  };
  window.webkitAudioContext = window.AudioContext;
}

// Renders the schedule and measures [first carrier sample, upTo s): min/max envelope and phase deviation.
async function analyse(page, upTo) {
  return page.evaluate(async (upTo) => {
    const S = await import('/__test/_signal.mjs');
    const D = await import('/__test/decoder.mjs');
    const buf = await window.__oc.startRendering();
    const x = buf.getChannelData(0), sr = buf.sampleRate;
    let lead = 0; while (lead < x.length && Math.abs(x[lead]) < 1e-4) lead++;
    const W = S.phaseWindow(sr, 20000, 0.001);
    const from = Math.ceil((lead + 1) / W) * W, to = Math.min(x.length, Math.floor(upTo * sr));
    const env = S.envelope(x.subarray(from, to - ((to - from) % W)), sr, 20000, W);
    let envMin = Infinity, envMax = 0, at = 0;
    env.forEach((v, i) => { if (v < envMin) { envMin = v; at = (from + i * W) / sr; } envMax = Math.max(envMax, v); });
    const ph = S.phaseDeviation(x, sr, 20000, { from: lead, to, minAmp: 0.05 });
    const dem = D.demodulate(x.subarray(0, to), sr, 20000);
    return { sr, envMin, envMinAt: at, envMax, phaseMax: ph.maxDev, edges: Array.from(dem.edges), widths: Array.from(dem.widths) };
  }, upTo);
}

async function openPage(durSec) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(shim, durSec);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(`${server.base}/?sr=48000`);
  await page.waitForFunction(() => WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
  return { ctx, page, errors };
}
// Mapping error of a scheduled minute: where its second 0 sits on the audio clock vs corrected UTC (ms).
const mapErr = (page, i) => page.evaluate((i) => {
  const e = WWVB.engine, r = e.minutes[i < 0 ? e.minutes.length + i : i];
  return ((r.startTime - window.__oc.currentTime) - (r.utc - WWVB.utcNow()) / 1000) * 1000;
}, i);

async function stallCase() {
  const { ctx, page, errors } = await openPage(14);
  try {
    // Corrected UTC = hh:mm:17: keying joins at ~second 18 and the stall lands well inside that minute,
    // before the next one is scheduled.
    await page.evaluate(() => { const n = Date.now(); WWVB.setClockOffsetForTest(Math.floor(n / 60000) * 60000 + 17000 - n); });
    await page.click('#go');
    await page.waitForFunction(() => WWVB.engine.phase === 'armed' && WWVB.utcNow() > WWVB.engine.firstFrameUtc + 2500, null, { timeout: 10000 });
    const before = await mapErr(page, 0);
    await page.evaluate(() => window.__freeze(400));         // audio clock stops for 400 ms, then runs on
    await page.waitForFunction(() => WWVB.engine.reanchors > 0, null, { timeout: 3000 });
    const after = await mapErr(page, -1);
    const e = await page.evaluate(() => { const e = WWVB.engine; return { interrupted: e.interrupted, reanchors: e.reanchors, minutes: e.minutes, first: e.firstFrameUtc, ct: e.currentTime }; });
    await page.waitForFunction(() => window.__oc.currentTime > 13.5, null, { timeout: 15000 });
    return { before, after, e, errors, a: await analyse(page, 13.5) };
  } finally { await ctx.close(); }
}

async function jumpCase() {
  const { ctx, page, errors } = await openPage(26);
  try {
    // Corrected UTC = hh:mm:17: the joined minute runs ~43 s, so its successor is scheduled ~13 s in, after the jump.
    await page.evaluate(() => { const n = Date.now(); WWVB.setClockOffsetForTest(Math.floor(n / 60000) * 60000 + 17000 - n); });
    await page.click('#go');
    await page.waitForFunction(() => WWVB.engine.phase === 'armed', null, { timeout: 5000 });
    await page.waitForTimeout(500);
    // Network clock moves 170 s later mid-run (e.g. a failed first sync, then the 10-min resync succeeds).
    // The successor is due at minute 1 + 30 s, so it lands at ~minute 1 + 200 s: two whole minutes skipped,
    // well clear of a minute boundary.
    await page.evaluate(() => WWVB.setClockOffsetForTest(WWVB.timeSync.deviceDeltaMs + 170000));
    await page.waitForFunction(() => WWVB.engine.minutes.length >= 2, null, { timeout: 25000, polling: 250 });
    const after = await mapErr(page, -1);
    const e = await page.evaluate(() => { const e = WWVB.engine; return { minutes: e.minutes, nextMinute: e.nextMinute, ct: e.currentTime }; });
    await page.waitForFunction(() => window.__oc.currentTime > 25.5, null, { timeout: 20000 });
    return { after, e, errors, a: await analyse(page, 25.5) };
  } finally { await ctx.close(); }
}

let runs;
const pending = () => (runs ??= Promise.all([stallCase(), jumpCase()]));

test('a 400 ms audio-clock stall is corrected mid-minute without silence', { timeout: 60000 }, async () => {
  const { before, after, e, errors, a } = (await pending())[0];
  assert.deepEqual(errors, []);
  assert.ok(Math.abs(before) < 1, `mapping before the stall ${before.toFixed(2)} ms`);
  assert.equal(e.interrupted, false);
  assert.equal(e.reanchors, 1);
  assert.ok(Math.abs(after) < 1, `mapping after the re-anchor ${after.toFixed(2)} ms (was ~400 ms late)`);
  assert.equal(e.minutes.length, 1, 'the current minute was rescheduled in place');
  assert.equal(e.minutes[0].utc, Math.floor(e.first / 60000) * 60000);
  assert.ok(e.minutes[0].missed <= 1, `only the second in progress counts as missed, got ${e.minutes[0].missed}`);
  assert.match(e.minutes[0].reanchor, /audio clock moved -\d+ ms/);
  assert.ok(a.envMin > 0.13, `min carrier amplitude ${a.envMin} at ${a.envMinAt.toFixed(3)} s (silence)`);
  assert.ok(a.envMax < 1.0, `max amplitude ${a.envMax} (overlap)`);
  assert.ok(a.phaseMax < 0.01, `phase deviation ${a.phaseMax.toFixed(3)} rad`);
  // Seconds after the re-anchor are keyed again, 1.000 s apart.
  const last = a.edges.slice(-4);
  for (let i = 1; i < last.length; i++) assert.ok(Math.abs(last[i] - last[i - 1] - a.sr) <= 0.5, `edge spacing ${last[i] - last[i - 1]}`);
});

test('a clock jump past the scheduling lookahead skips to the current minute without silence', { timeout: 90000 }, async () => {
  const { after, e, errors, a } = (await pending())[1];
  assert.deepEqual(errors, []);
  const [m0, m1] = e.minutes;
  assert.ok(m1.skipped >= 2, `skipped ${m1.skipped} minutes in the past`);
  assert.equal(m1.utc - m0.utc, (m1.skipped + 1) * 60000);
  assert.equal(e.nextMinute, m1.utc + 60000);
  assert.ok(Math.abs(after) < 1, `mapping of the skipped-to minute ${after.toFixed(2)} ms`);
  assert.ok(a.envMin > 0.13, `min carrier amplitude ${a.envMin} at ${a.envMinAt.toFixed(3)} s (silence)`);
  assert.ok(a.envMax < 1.0, `max amplitude ${a.envMax} (overlap)`);
  assert.ok(a.phaseMax < 0.01, `phase deviation ${a.phaseMax.toFixed(3)} rad`);
});
