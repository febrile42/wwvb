// WWVB.renderMinuteSamples -> independent demodulator/decoder (tests/decoder.mjs).
// Two consecutive minutes after one second of unkeyed carrier, so every second-0 edge is a real
// falling edge and the minute seam is checked too.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './load-core.mjs';
import { demodulate, decodeWidths, toUtcMs, findFrameStarts, expectedDstBits } from './decoder.mjs';
import { phaseDeviation, phaseWindow, envelope, maxStep } from './_signal.mjs';

const M = Date.parse('2026-03-08T06:59:00Z'); // minute 2 crosses into 07:00 on the DST-start day
const LOW = 0.14125375;   // spec value (-17 dB), deliberately not read from the app

function twoMinutes(sr, opts) {
  const x = new Float32Array(sr * 121);
  x.set(core.renderSecond(0, sr, opts), 0);
  x.set(core.renderMinuteSamples(M, sr, opts), sr);
  x.set(core.renderMinuteSamples(M + 60000, sr, opts), sr * 61);
  return x;
}

for (const sr of [44100, 48000]) {
  for (const keying of ['db17', 'off']) {
    const opts = keying === 'off' ? { lowGain: 0 } : {};
    test(`audio round-trip @${sr} Hz, ${keying} keying`, () => {
      const x = twoMinutes(sr, opts);
      const dem = demodulate(x, sr, 20000);
      assert.equal(dem.length, 120, 'one falling edge per second');
      assert.deepEqual(findFrameStarts(dem.widths), [60]);
      for (const [k, minute] of [[0, M], [1, M + 60000]]) {
        const widths = dem.widths.slice(k * 60, k * 60 + 60);
        const r = decodeWidths(widths);
        assert.deepEqual(r.errors, []);
        assert.equal(toUtcMs(r), minute);
        assert.deepEqual({ dst57: r.dst57, dst58: r.dst58 }, expectedDstBits(minute));
        const f = core.encodeMinute(minute);
        widths.forEach((w, s) => assert.ok(Math.abs(w - f.widths[s]) <= 0.005, `min ${k} sec ${s}: ${w} vs ${f.widths[s]}`));
      }
      // Falling edges exactly 1.000 s apart (within half a sample), including across the minute seam.
      for (let i = 1; i < dem.edges.length; i++) {
        const d = dem.edges[i] - dem.edges[i - 1];
        assert.ok(Math.abs(d - sr) <= 0.5, `edge ${i} spacing ${d} samples`);
      }
      // ...and in absolute position: a constant offset (mid-ramp) from each second's first sample.
      const off0 = dem.edges[0] - sr;
      assert.ok(off0 >= 0 && off0 < sr * 0.002, `edge offset ${off0}`);
      // Keying depth from the envelope levels.
      // (Exact levels are measured below with whole-period windows; the decoder's 2 ms boxcar is not a
      // whole number of 20 kHz periods at 44.1 kHz, so its percentiles carry ripple.)
      if (keying === 'off') assert.ok(dem.low / dem.high < 1e-3, `full-off low ${dem.low}`);
      else assert.ok(Math.abs(20 * Math.log10(dem.low / dem.high) + 17) <= 0.5);
      const lows = [], highs = [];
      // No zero-carrier spans outside the keyed lows: per 1 ms-ish window, high parts are at full
      // amplitude; with -17 dB keying nothing anywhere drops below ~ -17 dB.
      const W = phaseWindow(sr, 20000, 0.001);
      const env = envelope(x, sr, 20000, W);
      for (let k = 0; k < env.length; k++) {
        const t0 = (k * W) / sr, t1 = ((k + 1) * W) / sr; // seconds from buffer start
        const sec = Math.floor(t0), within0 = t0 - sec, within1 = t1 - sec;
        let lowEnd = 0;
        if (sec >= 1 && sec < 121 && Math.floor(t1 - 1e-12) === sec) {
          const f = core.encodeMinute(sec <= 60 ? M : M + 60000);
          lowEnd = f.widths[(sec - 1) % 60] + 0.0016; // + ramp
        } else if (sec >= 1) continue; // window straddles a second edge: covered by the phase/depth checks
        if (within0 >= lowEnd) { assert.ok(env[k] > 0.99, `high window at ${t0.toFixed(4)} s: ${env[k]}`); highs.push(env[k]); }
        else if (within1 <= lowEnd - 0.0032 && within0 >= 0.0016) {
          lows.push(env[k]);
          if (keying === 'db17') assert.ok(Math.abs(env[k] - LOW * 0.999) < 0.002, `low window at ${t0.toFixed(4)} s: ${env[k]}`);
          else assert.ok(env[k] < 1e-3, `off window at ${t0.toFixed(4)} s: ${env[k]}`);
        }
        if (keying === 'db17') assert.ok(env[k] > 0.13, `never silent: ${t0.toFixed(4)} s ${env[k]}`);
      }
      const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
      assert.ok(lows.length > 1000 && highs.length > 1000);
      if (keying === 'db17') {
        const db = 20 * Math.log10(med(lows) / med(highs));
        assert.ok(Math.abs(db + 17) <= 0.05, `depth ${db.toFixed(3)} dB`);
      }
    });

    test(`20 kHz phase-continuous over 121 s incl. every seam @${sr} Hz, ${keying} keying`, () => {
      const x = twoMinutes(sr, opts);
      const r = phaseDeviation(x, sr, 20000, { minAmp: 0.05 });
      assert.ok(r.windows > 100, 'enough windows analysed');
      assert.ok(r.maxDev < 0.01, `max phase deviation ${r.maxDev} rad at sample ${r.at}`);
      // Windows centred exactly on each second seam.
      const W = phaseWindow(sr, 20000, 0.001);
      for (let s = 1; s < 121; s++) {
        const seam = phaseDeviation(x, sr, 20000, { from: s * sr - W, to: s * sr + 3 * W, hop: W / 2, minAmp: 0.05 });
        assert.ok(seam.windows >= (keying === 'off' ? 1 : 2), `seam ${s}: steady windows on both sides`);
        assert.ok(seam.maxDev < 0.01, `seam ${s}: ${seam.maxDev} rad`);
      }
    });
  }

  test(`no clicks: 1 kHz audible render never steps more than a clean sine @${sr} Hz`, () => {
    for (const lowGain of [LOW, 0]) {
      const x = core.renderMinuteSamples(M, sr, { freq: 1000, lowGain });
      const q = core.defaultQuantScale(sr);
      const bound = 2 * 0.999 * Math.sin(Math.PI * 1000 / sr) * 1.01 + 2 / q;
      // Include the seams: append the next minute's first second.
      const y = new Float32Array(x.length + sr);
      y.set(x); y.set(core.renderSecond(0.8, sr, { freq: 1000, lowGain }), x.length);
      const m = maxStep(y);
      assert.ok(m <= bound, `max step ${m} > ${bound} (lowGain ${lowGain})`);
      const p = phaseDeviation(y, sr, 1000, { W: phaseWindow(sr, 1000, 0.004), minAmp: 0.05 });
      assert.ok(p.maxDev < 0.01, `1 kHz phase deviation ${p.maxDev}`);
    }
    // 20 kHz: the same bound (a clean tone already steps ~2*sin(pi*f/sr)), checked for completeness.
    const x20 = core.renderMinuteSamples(M, sr);
    assert.ok(maxStep(x20) <= 2 * 0.999 * Math.sin(Math.PI * 20000 / sr) + 2 / core.defaultQuantScale(sr) + 1e-6);
  });
}
