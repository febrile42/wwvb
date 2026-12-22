import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './load-core.mjs';

const MS = Date.parse('2026-12-19T17:05:00Z');

for (const sr of [44100, 48000]) {
  test(`renderMinuteSamples demodulates to the encoded frame @${sr}`, () => {
    const f = core.encodeMinute(MS);
    const x = core.renderMinuteSamples(MS, sr);
    assert.equal(x.length, 60 * sr);
    const dem = core.demodulate(x, sr);
    assert.equal(dem.length, 60);
    dem.forEach((d, i) => {
      assert.equal(core.classifyWidth(d.lowSec), f.bits[i], `second ${i}`);
      assert.ok(Math.abs(d.lowSec - f.widths[i]) <= 0.003, `second ${i} width ${d.lowSec}`);
      const ratioDb = 20 * Math.log10(d.lowRms / d.highRms);
      assert.ok(Math.abs(ratioDb + 17) < 0.3, `second ${i} depth ${ratioDb.toFixed(2)} dB`);
    });
    let peak = 0, minWinRms = Infinity;
    for (let i = 0; i < x.length; i++) peak = Math.max(peak, Math.abs(x[i]));
    assert.ok(peak <= 1 && peak > 0.99, `peak ${peak}`);
    // Never silent at -17 dB: every 5 ms window carries signal.
    const w = Math.round(sr * 0.005);
    for (let s = 0; s + w <= x.length; s += w) {
      let a = 0; for (let j = 0; j < w; j++) a += x[s + j] * x[s + j];
      minWinRms = Math.min(minWinRms, Math.sqrt(a / w));
    }
    assert.ok(minWinRms > 0.05, `min window rms ${minWinRms}`);
  });

  test(`20 kHz is phase-continuous across second seams @${sr}`, () => {
    const x = core.renderMinuteSamples(MS, sr, { quantScale: 0 });
    // Seconds end high (gain 1) and start with a falling ramp from gain 1, so the
    // sample after a seam equals the ideal continuous sine at that index.
    for (let s = 1; s < 60; s++) {
      const i = s * sr;
      const ideal = (k) => Math.sin(2 * Math.PI * ((20000 * k) % sr) / sr) * 0.999;
      assert.ok(Math.abs(x[i - 1] - ideal(i - 1)) < 1e-6, `before seam ${s}`);
      assert.ok(Math.abs(x[i] - ideal(i)) < 1e-6, `at seam ${s}`);
    }
  });
}

test('quantization: default sr/3 levels, adjustable, and off', () => {
  const sr = 48000;
  assert.equal(core.defaultQuantScale(sr), 16000);
  assert.equal(core.defaultQuantScale(44100), 14700);
  const q = core.renderSecond(0.5, sr);
  for (let i = 0; i < sr; i += 7) assert.ok(Math.abs(q[i] * 16000 - Math.round(q[i] * 16000)) < 1e-3);
  const q2 = core.renderSecond(0.5, sr, { quantScale: 100 });
  for (let i = 0; i < sr; i += 7) assert.ok(Math.abs(q2[i] * 100 - Math.round(q2[i] * 100)) < 1e-3);
  const raw = core.renderSecond(0.5, sr, { quantScale: 0 });
  assert.ok(raw.some((v) => Math.abs(v * 16000 - Math.round(v * 16000)) > 0.01));
});

test('full-off keying and 1 kHz audible carrier', () => {
  const sr = 48000;
  const off = core.renderSecond(0.8, sr, { lowGain: 0 });
  const r = core.demodulate(off, sr)[0];
  assert.equal(core.classifyWidth(r.lowSec), core.MARK);
  assert.ok(r.lowRms < 1e-3);
  const aud = core.renderSecond(0.2, sr, { freq: 1000 });
  assert.equal(core.classifyWidth(core.demodulate(aud, sr)[0].lowSec), 0);
  const carrier = core.renderSecond(0, sr);
  const c = core.demodulate(carrier, sr)[0];
  assert.ok(c.lowSec < 0.01, 'unkeyed carrier has no low part');
});
