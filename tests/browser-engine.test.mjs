// The REAL audio engine path in Chromium. The app exposes no offline engine render, so a test-only shim
// replaces window.AudioContext with an OfflineAudioContext whose currentTime runs on performance.now().
// The app's own scheduler (lead-in carrier, mid-minute join, per-minute re-anchor via getOutputTimestamp,
// 1-second template buffers) schedules into it in real time; the test then renders the whole schedule
// offline and demodulates it in-page with the independent tests/decoder.mjs.
// Also: renderMinuteSamples played through a plain OfflineAudioContext (not the engine path).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startServer, launchChromium } from './_env.mjs';
import * as D from './decoder.mjs';
import { gcd } from './_signal.mjs';

let server, browser;
before(async () => { server = await startServer(); browser = await launchChromium(); });
after(async () => { await browser?.close(); await server?.close(); });

function shim(durSec) {
  window.AudioContext = function (opts) {
    const sr = (opts && opts.sampleRate) || 48000;
    const oc = new OfflineAudioContext(1, Math.round(durSec * sr), sr);
    const t0 = performance.now();
    const ct = () => (performance.now() - t0) / 1000;
    Object.defineProperty(oc, 'currentTime', { get: ct });
    Object.defineProperty(oc, 'state', { get: () => 'running' });
    Object.defineProperty(oc, 'outputLatency', { value: 0 });
    Object.defineProperty(oc, 'baseLatency', { value: 0 });
    oc.getOutputTimestamp = () => { const p = performance.now(); return { contextTime: (p - t0) / 1000, performanceTime: p }; };
    oc.resume = () => Promise.resolve();
    oc.close = () => Promise.resolve();
    window.__oc = oc;
    return oc;
  };
  window.webkitAudioContext = window.AudioContext;
}

async function analyse(page) {
  return page.evaluate(async () => {
    const D = await import('/__test/decoder.mjs');
    const S = await import('/__test/_signal.mjs');
    const e = WWVB.engine;
    const buf = await window.__oc.startRendering();
    const x = buf.getChannelData(0), sr = buf.sampleRate;
    // f0 is where minute 1's second 0 would sit (before Start, so negative); keying joins at sF = second k.
    const k = e.minutes[0].fromSec;
    const f0 = Math.round(e.minutes[0].startTime * sr), f1 = Math.round(e.minutes[1].startTime * sr), sF = f0 + k * sr;
    const end = f1 + 60 * sr;
    let lead = 0; while (lead < x.length && Math.abs(x[lead]) < 1e-4) lead++;
    let tail = 0; for (let i = end; i < x.length; i++) tail = Math.max(tail, Math.abs(x[i]));
    let peak = 0; for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    const W = S.phaseWindow(sr, 20000, 0.001);
    // Envelope over [first whole window after the lead-in start, chain end).
    const from = Math.ceil((lead + 1) / W) * W;
    const env = S.envelope(x.subarray(from, end - ((end - from) % W)), sr, 20000, W);
    // (envelope() phases its reference from index 0 of the subarray: amplitude only, so that is fine.)
    let envMin = Infinity, envMax = 0;
    for (const v of env) { envMin = Math.min(envMin, v); envMax = Math.max(envMax, v); }
    const ph = S.phaseDeviation(x, sr, 20000, { from: lead, to: end, minAmp: 0.05 });
    // Phase on each side of the two seams that the scheduler creates: lead-in -> first keyed second, minute -> minute.
    const side = (a, b) => S.phaseDeviation(x, sr, 20000, { from: a, to: b, minAmp: 0.05 });
    const seamLead = side(sF - 20 * W, sF + 4 * W);
    const seamMin = side(Math.min(f1, f0 + 60 * sr) - 20 * W, f1 + 4 * W);
    // Carrier level over the 100 ms before the first keyed low: the fade-in must be over by then.
    const pre = S.envelope(x.subarray(sF - Math.floor(0.1 * sr / W) * W, sF), sr, 20000, W);
    let preMin = Infinity; for (const v of pre) preMin = Math.min(preMin, v);
    const dem = D.demodulate(x, sr, 20000);
    const starts = D.findFrameStarts(dem.widths);
    const frames = starts.map((i) => { const r = D.decodeWidths(dem.widths.slice(i, i + 60)); return { i, errors: r.errors, utc: D.toUtcMs(r) }; });
    return { sr, k, f0, f1, sF, preMin, end, lead, tail, peak, envMin, envMax, phaseMax: ph.maxDev, phaseAt: ph.at,
      seamLead: seamLead.maxDev, seamMin: seamMin.maxDev, seamLeadN: seamLead.windows, seamMinN: seamMin.windows,
      edges: Array.from(dem.edges), widths: Array.from(dem.widths), frames, len: x.length,
      minutes: e.minutes, firstFrameUtc: e.firstFrameUtc, missedTotal: e.missedTotal, tOpts: e.templateOpts };
  });
}

async function runEngine(sr, shiftMs) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(shim, 130);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (er) => errors.push(er.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  try {
    await page.goto(`${server.base}/?sr=${sr}`);
    await page.waitForFunction(() => WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
    // Corrected UTC = hh:mm:15.000 now: keying joins this minute at ~second 16, and the next minute is
    // scheduled (30 s lookahead) only after the clock move below.
    const base = await page.evaluate(() => { const n = Date.now(); const off = Math.floor(n / 60000) * 60000 + 15000 - n; WWVB.setClockOffsetForTest(off); return off; });
    const off0 = await page.evaluate(() => WWVB.timeSync.offsetMs);
    await page.click('#go');
    await page.waitForFunction(() => WWVB.engine.phase === 'armed', null, { timeout: 5000 });
    // Mapping check for minute 1: the frame start on the audio clock vs corrected UTC, read together.
    const map0 = await page.evaluate(() => (WWVB.engine.minutes[0].startTime - window.__oc.currentTime) - (WWVB.engine.minutes[0].utc - WWVB.utcNow()) / 1000);
    // Move the network clock by shiftMs: the next minute's re-anchor must absorb it at the minute seam.
    await page.evaluate((o) => WWVB.setClockOffsetForTest(o), base + shiftMs);
    // The exact move in the app's working clock (setClockOffsetForTest re-reads Date.now(), which can
    // slew against performance.now() by ~1 ms over the test).
    const moved = (await page.evaluate(() => WWVB.timeSync.offsetMs)) - off0;
    await page.waitForFunction(() => WWVB.engine.minutes.length >= 2, null, { timeout: 50000, polling: 250 });
    const map1 = await page.evaluate(() => (WWVB.engine.minutes[1].startTime - window.__oc.currentTime) - (WWVB.engine.minutes[1].utc - WWVB.utcNow()) / 1000);
    const ui = await page.evaluate(() => ({ now: [...document.querySelectorAll('.cell')].findIndex((c) => c.classList.contains('now')),
      sec: new Date(WWVB.utcNow()).getUTCSeconds(), detail: document.getElementById('status-detail').textContent,
      status: document.getElementById('statusline').textContent }));
    const r = await analyse(page);
    return { ...r, map0, map1, moved, errors, ui };
  } finally { await ctx.close(); }
}

// ±15 ms: larger than the 441-frame (10 ms) grid at 44.1 kHz, so the re-anchor always applies a non-zero
// correction; under the ~20 ms single-step limit in research/critic.md.
const CASES = [[48000, 15], [48000, -15], [44100, 15], [44100, -15]];
let results;
const pending = () => (results ??= Promise.all(CASES.map(([sr, sh]) => runEngine(sr, sh))));

for (const [k, [sr, shift]] of CASES.entries()) {
  test(`engine path @${sr} Hz, clock moved ${shift > 0 ? '+' : ''}${shift} ms between minutes`, { timeout: 90000 }, async () => {
    const r = (await pending())[k];
    if (process.env.WWVB_DEBUG) console.error(JSON.stringify({ ...r, edges: r.edges.slice(0, 3).concat(r.edges.slice(58, 62)), widths: undefined }));
    assert.deepEqual(r.errors, []);
    assert.equal(r.sr, sr);
    assert.equal(r.missedTotal, 0);
    // Phase grid: whole 20 kHz cycles, and whole 1 kHz debug-tone cycles (12/48 -> 48 frames @48k, 441 @44.1k).
    const p20 = sr / gcd(sr, 20000), p1 = sr / gcd(sr, 1000), G = p20 / gcd(p20, p1) * p1;
    // Mapping: second 0 of each frame sits where corrected UTC says (within half a grid step + 1 ms).
    const tol = G / sr / 2 + 0.001;
    assert.ok(Math.abs(r.map0) <= tol, `minute 1 mapping error ${(r.map0 * 1000).toFixed(2)} ms`);
    assert.ok(Math.abs(r.map1) <= tol, `minute 2 mapping error ${(r.map1 * 1000).toFixed(2)} ms`);
    // Lead-in starts promptly; keying joins the current minute at the next whole second after the settle
    // (~0.5 s) and only once the 0.3 s fade-in is over; nothing plays after the chain end.
    assert.ok(r.lead < 0.25 * sr, `lead-in starts at ${r.lead / sr} s`);
    assert.ok(r.sF - r.lead > 0.5 * sr && r.sF - r.lead < 2 * sr, `first keyed second ${(r.sF - r.lead) / sr} s after carrier`);
    assert.ok(r.sF / sr >= 0.35, `first keyed low at ${r.sF / sr} s, before the fade-in ended`);
    assert.ok(r.preMin > 0.95, `carrier level before the first keyed low ${r.preMin}`);
    assert.ok(r.k >= 15 && r.k <= 18, `joined at second ${r.k}`);
    assert.equal(r.firstFrameUtc, r.minutes[0].utc + r.k * 1000);
    assert.equal(r.tail, 0, 'silence after the last scheduled minute (nothing doubled or left running)');
    // Never silent from the first carrier sample to the end of minute 2; never above full scale (overlap).
    assert.ok(r.envMin > 0.13, `min carrier amplitude ${r.envMin}`);
    assert.ok(r.envMax < 1.0 && r.peak <= 1.0, `max amplitude ${r.envMax} / peak ${r.peak}`);
    // Decoding: seconds k..59 of minute 1, then one full frame.
    const n0 = 60 - r.k;
    assert.equal(r.edges.length, n0 + 60, `${r.edges.length} falling edges`);
    assert.deepEqual(r.frames.map((f) => f.i), [n0], 'the full minute starts right after the partial one');
    const M0 = r.minutes[0].utc, t = new Date(M0), y = t.getUTCFullYear();
    const ref = D.encodeReference({ minute: t.getUTCMinutes(), hour: t.getUTCHours(), year: y,
      doy: Math.floor((M0 - Date.UTC(y, 0, 1)) / 86400000) + 1,
      leapYear: (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 1 : 0, ...D.expectedDstBits(M0) });
    for (let j = 0; j < n0; j++) {
      const want = ref.bits[r.k + j] === 2 ? 'M' : ref.bits[r.k + j];
      assert.equal(D.classifyWidth(r.widths[j]), want, `partial minute, second ${r.k + j}`);
      assert.ok(Math.abs(r.widths[j] - ref.widths[r.k + j]) <= 0.005, `width ${r.widths[j]} at second ${r.k + j}`);
    }
    const d = D.decodeWidths(r.widths.slice(n0, n0 + 60));
    assert.deepEqual(d.errors, [], 'full minute');
    assert.equal(D.toUtcMs(d), M0 + 60000);
    d.symbols.forEach((sym, j) => {
      const nominal = sym === 'M' ? 0.8 : sym === 1 ? 0.5 : 0.2;
      assert.ok(Math.abs(r.widths[n0 + j] - nominal) <= 0.005, `width ${r.widths[n0 + j]} at ${n0 + j}`);
    });
    assert.deepEqual(r.minutes.map((m) => m.utc), [M0, M0 + 60000]);
    assert.deepEqual(r.minutes.map((m) => m.fromSec), [r.k, 0]);
    // Edges: first at the scheduled first keyed second, then exactly 1.000 s apart inside each minute.
    assert.ok(Math.abs(r.edges[0] - r.sF) < 0.002 * sr, `first edge ${r.edges[0]} vs scheduled ${r.sF}`);
    for (let i = 1; i < n0 + 60; i++) {
      if (i === n0) continue;
      assert.ok(Math.abs(r.edges[i] - r.edges[i - 1] - sr) <= 0.5, `edge spacing ${r.edges[i] - r.edges[i - 1]} at ${i}`);
    }
    // The UI is live from the joined second: the grid highlights the current second.
    // (read ~14 s in, still in the joined minute; allow the rAF to lag a second boundary)
    assert.ok(r.ui.now >= r.k && (r.ui.sec - r.ui.now + 60) % 60 <= 1, `highlighted ${r.ui.now} at second ${r.ui.sec}`);
    assert.match(r.ui.status, /^Sending · minute 1 of ~10$/);
    assert.match(r.ui.detail, new RegExp(`^Joined this minute at second ${r.k},`));
    // Minute seam: the re-anchor moved second 0 by the clock change, rounded to the carrier's phase grid.
    const corr = r.f1 - (r.f0 + 60 * sr);
    assert.ok(Math.abs(r.edges[n0] - r.edges[n0 - 1] - sr - corr) <= 0.5, 'seam edge spacing equals the applied correction');
    assert.ok(Math.abs(r.moved - shift) < 3, `clock moved ${r.moved} ms`);
    // Both minute starts are rounded to the grid independently (each within G/2 of its true instant, as the
    // mapping checks above assert), so the correction between them is within one grid step of the move.
    assert.ok(Math.abs(corr + r.moved / 1000 * sr) <= G + 0.0005 * sr, `correction ${corr} samples for a ${r.moved} ms clock move`);
    assert.ok(corr % G === 0, 'correction is whole grid steps');
    // Clock moved later -> minute 2 comes earlier on the audio clock -> cut path (corr < 0);
    // moved earlier -> fill path (corr > 0, carrier held across the gap).
    assert.ok(shift > 0 ? corr < 0 : corr > 0, `re-anchor path exercised: corr ${corr} for shift ${shift}`);
    assert.ok(r.f0 % G === 0 && r.sF % G === 0, 'minute 1 and its first keyed second are on the phase grid');
    assert.equal(r.f1 % G, 0, 'minute 2 starts on the phase grid');
    assert.equal((r.lead - 1) % G, 0, 'lead-in starts on the phase grid'); // lead = first non-zero sample (sin(0) = 0)
    assert.ok(Math.abs(r.minutes[1].correctionMs - corr / sr * 1000) < 0.01);
    // Phase continuity of the 20 kHz carrier across everything the scheduler stitched together.
    assert.ok(r.seamLeadN >= 2 && r.seamMinN >= 2);
    assert.ok(r.seamLead < 0.01, `lead-in -> first keyed second phase jump ${r.seamLead.toFixed(3)} rad`);
    assert.ok(r.seamMin < 0.01, `minute seam phase jump ${r.seamMin.toFixed(3)} rad`);
    assert.ok(r.phaseMax < 0.01, `phase deviation ${r.phaseMax.toFixed(3)} rad at sample ${r.phaseAt} (f0 ${r.f0}, f1 ${r.f1})`);
  });
}

for (const sr of [44100, 48000]) {
  test(`renderMinuteSamples through a plain OfflineAudioContext decodes @${sr} Hz (not the engine path)`, async () => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    try {
      await page.goto(server.base + '/');
      const r = await page.evaluate(async (sr) => {
        const D = await import('/__test/decoder.mjs');
        const ms = Date.parse('2028-12-31T23:59:00Z');
        const oc = new OfflineAudioContext(1, sr * 61, sr);
        const b = oc.createBuffer(1, sr * 61, sr);
        b.copyToChannel(WWVB.renderSecond(0, sr), 0, 0);
        b.copyToChannel(WWVB.renderMinuteSamples(ms, sr), 0, sr);
        const s = oc.createBufferSource(); s.buffer = b; s.connect(oc.destination); s.start();
        const out = await oc.startRendering();
        const dem = D.demodulate(out.getChannelData(0), sr, 20000);
        const d = D.decodeWidths(dem.widths);
        return { n: dem.length, errors: d.errors, utc: D.toUtcMs(d), ms, doy: d.doy, ly: d.leapYear };
      }, sr);
      assert.equal(r.n, 60);
      assert.deepEqual(r.errors, []);
      assert.equal(r.utc, r.ms);
      assert.equal(r.doy, 366);
      assert.equal(r.ly, 1);
    } finally { await ctx.close(); }
  });
}

// Joining at the end of a minute: the last second (a marker) is keyed, then full frames; a join that
// rounds past :59 starts with a whole frame. Corrected UTC is set to hh:mm:ss.s just before Start.
async function runJoin(atSec, minutes) {
  const ctx = await browser.newContext();
  await ctx.addInitScript(shim, 64);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (er) => errors.push(er.message));
  try {
    await page.goto(`${server.base}/?sr=48000`);
    await page.waitForFunction(() => WWVB.timeSync.state === 'ok', null, { timeout: 15000 });
    await page.evaluate((s) => { const n = Date.now(); WWVB.setClockOffsetForTest(Math.floor(n / 60000) * 60000 + s * 1000 - n); }, atSec);
    await page.click('#go');
    await page.waitForFunction((n) => WWVB.engine.phase === 'armed' && WWVB.engine.minutes.length >= n, minutes, { timeout: 5000 });
    const e = await page.evaluate(() => { const e = WWVB.engine; return { minutes: e.minutes, first: e.firstFrameUtc, missed: e.missedTotal }; });
    const a = await page.evaluate(async () => {
      const D = await import('/__test/decoder.mjs');
      const buf = await window.__oc.startRendering();
      const dem = D.demodulate(buf.getChannelData(0), buf.sampleRate, 20000);
      return { widths: Array.from(dem.widths), edges: Array.from(dem.edges), sr: buf.sampleRate };
    });
    return { e, a, errors };
  } finally { await ctx.close(); }
}

test('a join at second 59 keys that marker, then the next minute decodes', { timeout: 60000 }, async () => {
  const { e, a, errors } = await runJoin(57.5, 2);
  assert.deepEqual(errors, []);
  const M0 = e.minutes[0].utc;
  assert.equal(e.first, M0 + 59000);
  assert.deepEqual(e.minutes.map((m) => [m.utc, m.fromSec]), [[M0, 59], [M0 + 60000, 0]]);
  assert.equal(e.missed, 0);
  assert.equal(D.classifyWidth(a.widths[0]), 'M', `first keyed second ${a.widths[0]}`);
  assert.deepEqual(D.findFrameStarts(a.widths).slice(0, 1), [1]);
  const d = D.decodeWidths(a.widths.slice(1, 61));
  assert.deepEqual(d.errors, []);
  assert.equal(D.toUtcMs(d), M0 + 60000);
  // 59 -> 0 is a minute seam: 1 s plus the re-anchor correction the scheduler applied there.
  const corr = e.minutes[1].correctionMs / 1000 * a.sr;
  assert.ok(Math.abs(corr) <= 0.002 * a.sr, `seam correction ${e.minutes[1].correctionMs} ms`);
  assert.ok(Math.abs(a.edges[1] - a.edges[0] - a.sr - corr) <= 0.5, 'marker 59 -> second 0 is 1 s plus the correction');
});

test('a join that rounds past :59 starts with a whole frame', { timeout: 60000 }, async () => {
  const { e, a, errors } = await runJoin(58.4, 1);
  assert.deepEqual(errors, []);
  const M = e.minutes[0].utc;
  assert.equal(e.first, M);
  assert.equal(M % 60000, 0);
  assert.equal(e.minutes[0].fromSec, 0);
  assert.equal(e.missed, 0);
  const d = D.decodeWidths(a.widths.slice(0, 60));
  assert.deepEqual(d.errors, []);
  assert.equal(D.toUtcMs(d), M);
});
