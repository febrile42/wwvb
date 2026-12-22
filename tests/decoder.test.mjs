// node --test tests/decoder.test.mjs
// Proves the independent decoder on hand-built frames (frame.md §7) and synthetic audio.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  decodeWidths, toUtcMs, demodulate, expectedDstBits, intlDstBits, encodeReference,
  parseFrameString, findFrameStarts, classifyWidth,
} from './decoder.mjs';

const DAY = 86400000;
const LOW_17DB = 0.14125375;

// frame.md §7 worked frames
const WORKED = {
  '2001-258 18:42': 'M10000010M 000101000M 001000101M 100000010M 011100000M 000100011M',
  '2026-03-07 23:59': 'M10101001M 001000011M 000000110M 011000101M 000000010M 011000000M',
  '2026-03-08 00:00': 'M00000000M 000000000M 000000110M 011100101M 000000010M 011000010M',
  '2026-11-01 06:30': 'M01100000M 000000110M 001100000M 010100101M 000000010M 011000001M',
  '2026-12-19 17:05': 'M00000101M 000100111M 001100101M 001100101M 000000010M 011000000M',
};

test('worked example 2026-12-19 17:05 UTC decodes exactly', () => {
  const d = decodeWidths(parseFrameString(WORKED['2026-12-19 17:05']));
  assert.deepEqual(d.errors, []);
  assert.equal(d.minute, 5);
  assert.equal(d.hour, 17);
  assert.equal(d.doy, 353);
  assert.equal(d.year, 26);
  assert.equal(d.dut1Sign, '+');
  assert.equal(d.dut1, 0);
  assert.equal(d.leapYear, 0);
  assert.equal(d.leapSecondWarning, 0);
  assert.equal(d.dst57, 0);
  assert.equal(d.dst58, 0);
  assert.equal(toUtcMs(d), Date.UTC(2026, 11, 19, 17, 5));
  assert.deepEqual(expectedDstBits(toUtcMs(d)), { dst57: 0, dst58: 0 });
});

test('SP432 example 2001-258 18:42, DUT1 -0.7, DST 11', () => {
  const d = decodeWidths(parseFrameString(WORKED['2001-258 18:42']));
  assert.deepEqual(d.errors, []);
  assert.deepEqual([d.minute, d.hour, d.doy, d.year], [42, 18, 258, 1]);
  assert.equal(d.dut1Sign, '-');
  assert.ok(Math.abs(d.dut1 + 0.7) < 1e-9);
  assert.deepEqual([d.dst57, d.dst58], [1, 1]);
  assert.equal(toUtcMs(d), Date.UTC(2001, 8, 15, 18, 42)); // DOY 258 of 2001 = Sep 15
});

test('DST transition worked frames match both the hard-coded rule and Intl', () => {
  const cases = [
    ['2026-03-07 23:59', Date.UTC(2026, 2, 7, 23, 59), [0, 0]],
    ['2026-03-08 00:00', Date.UTC(2026, 2, 8, 0, 0), [1, 0]],
    ['2026-11-01 06:30', Date.UTC(2026, 10, 1, 6, 30), [0, 1]],
  ];
  for (const [key, ms, [b57, b58]] of cases) {
    const d = decodeWidths(parseFrameString(WORKED[key]));
    assert.deepEqual(d.errors, [], key);
    assert.equal(toUtcMs(d), ms, key);
    assert.deepEqual([d.dst57, d.dst58], [b57, b58], key);
    assert.deepEqual(expectedDstBits(ms), { dst57: b57, dst58: b58 }, key);
    assert.deepEqual(intlDstBits(ms), { dst57: b57, dst58: b58 }, key);
  }
  assert.deepEqual(expectedDstBits(Date.UTC(2026, 2, 9)), { dst57: 1, dst58: 1 });
  assert.deepEqual(expectedDstBits(Date.UTC(2026, 10, 2)), { dst57: 0, dst58: 0 });
  assert.deepEqual(expectedDstBits(Date.UTC(2027, 2, 14, 12)), { dst57: 1, dst58: 0 });
  assert.deepEqual(expectedDstBits(Date.UTC(2027, 10, 7, 12)), { dst57: 0, dst58: 1 });
});

test('hard-coded US rule equals the Intl America/New_York oracle every day 2007-2040', () => {
  let n = 0;
  for (let ms = Date.UTC(2007, 0, 1, 12); ms < Date.UTC(2041, 0, 1); ms += DAY) {
    assert.deepEqual(expectedDstBits(ms), intlDstBits(ms), new Date(ms).toISOString());
    // first and last minute of the UTC day give the same bits
    const d0 = Math.floor(ms / DAY) * DAY;
    assert.deepEqual(expectedDstBits(d0), expectedDstBits(d0 + DAY - 60000));
    n++;
  }
  assert.ok(n > 12000);
});

test('reference encoder round-trips through the decoder (sweep 2026-2028 incl. leap day)', () => {
  const step = 7 * 3600000 + 13 * 60000; // odd step hits many hours/minutes
  for (let ms = Date.UTC(2026, 0, 1); ms < Date.UTC(2029, 0, 1); ms += step) {
    const t = new Date(ms);
    const y = t.getUTCFullYear();
    const doy = Math.floor((ms - Date.UTC(y, 0, 1)) / DAY) + 1;
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 1 : 0;
    const { dst57, dst58 } = expectedDstBits(ms);
    const { widths } = encodeReference({ minute: t.getUTCMinutes(), hour: t.getUTCHours(), doy,
      year: y, leapYear: leap, dst57, dst58 });
    const d = decodeWidths(widths);
    assert.deepEqual(d.errors, [], t.toISOString());
    assert.equal(toUtcMs(d), Math.floor(ms / 60000) * 60000);
  }
  // explicit edges
  for (const ms of [Date.UTC(2028, 1, 29, 23, 59), Date.UTC(2028, 11, 31, 23, 59), Date.UTC(2027, 0, 1, 0, 0)]) {
    const t = new Date(ms);
    const y = t.getUTCFullYear();
    const doy = Math.floor((ms - Date.UTC(y, 0, 1)) / DAY) + 1;
    const leap = y === 2028 ? 1 : 0;
    const d = decodeWidths(encodeReference({ minute: t.getUTCMinutes(), hour: t.getUTCHours(), doy,
      year: y, leapYear: leap }).widths);
    assert.deepEqual(d.errors, []);
    assert.equal(toUtcMs(d), ms);
  }
});

test('decoder rejects malformed frames', () => {
  const good = parseFrameString(WORKED['2026-12-19 17:05']);
  const mutate = (fn) => { const w = good.slice(); fn(w); return decodeWidths(w).errors; };
  assert.ok(mutate((w) => { w[9] = 0.2; }).some((e) => /sec 9: expected marker/.test(e)));
  assert.ok(mutate((w) => { w[59] = 0.5; }).some((e) => /sec 59/.test(e)));
  assert.ok(mutate((w) => { w[1] = 0.8; }).some((e) => /unexpected marker/.test(e)));
  for (const r of [4, 10, 11, 14, 20, 21, 24, 34, 35, 44, 54]) {
    assert.ok(mutate((w) => { w[r] = 0.5; }).some((e) => e.includes(`sec ${r}: reserved`)), `reserved ${r}`);
  }
  // minute units digit 0b1010 = 10 -> BCD error
  assert.ok(mutate((w) => { w[5] = 0.5; w[6] = 0.2; w[7] = 0.5; w[8] = 0.2; }).some((e) => /BCD/.test(e)));
  // minute 60
  assert.ok(mutate((w) => { w[1] = 0.5; w[2] = 0.5; w[3] = 0.2; w[5] = w[6] = w[7] = w[8] = 0.2; })
    .some((e) => /minute 60/.test(e)));
  // hour 24
  assert.ok(mutate((w) => { w[12] = 0.5; w[13] = 0.2; w[15] = 0.2; w[16] = 0.5; w[17] = w[18] = 0.2; })
    .some((e) => /hour 24/.test(e)));
  // DUT1 sign 000
  assert.ok(mutate((w) => { w[36] = 0.2; w[38] = 0.2; }).some((e) => /DUT1 sign/.test(e)));
  // leap-year bit set in 2026
  assert.ok(mutate((w) => { w[55] = 0.5; }).some((e) => /leap-year/.test(e)));
  // doy 000
  assert.ok(mutate((w) => { for (const s of [22, 23, 25, 26, 27, 28, 30, 31, 32, 33]) w[s] = 0.2; })
    .some((e) => /doy 0/.test(e)));
  // width out of tolerance
  assert.ok(mutate((w) => { w[2] = 0.35; }).some((e) => /not 0.2\/0.5\/0.8/.test(e)));
  assert.equal(decodeWidths(good.slice(0, 59)).errors[0], 'expected 60 widths, got 59');
  // tolerance boundaries
  assert.equal(classifyWidth(0.29), 0);
  assert.equal(classifyWidth(0.41), 1);
  assert.equal(classifyWidth(0.71), 'M');
  assert.equal(classifyWidth(0.95), null);
});

// ---- synthetic audio ------------------------------------------------------------------

// Renders: leadIn seconds of unkeyed carrier, then each width as one keyed second, then tail
// seconds of carrier. Edge k is at sample round((leadIn + k) * sr).
function synth(widths, sr, { carrierHz = 20000, low = LOW_17DB, leadIn = 0.3137, tail = 0.25,
  noise = 0, quantize = false, phase = 0.4 } = {}) {
  const n = Math.round((leadIn + widths.length + tail) * sr);
  const out = new Float32Array(n);
  const scale = sr / carrierHz;
  let seed = 12345;
  const rnd = () => { seed = (seed * 1103515245 + 12345) >>> 0; return seed / 4294967296 - 0.5; };
  for (let i = 0; i < n; i++) {
    const t = i / sr - leadIn;
    let gain = 1;
    if (t >= 0) {
      const k = Math.floor(t);
      if (k < widths.length && t - k < widths[k]) gain = low;
    }
    let x = gain * Math.sin(2 * Math.PI * carrierHz * i / sr + phase);
    if (quantize) x = Math.trunc(x * scale) / scale;
    out[i] = x + noise * rnd();
  }
  return out;
}

function checkDemod(widths, sr, opts, edgeTolSamples, widthTolS) {
  const leadIn = opts.leadIn ?? 0.3137;
  const pulses = demodulate(synth(widths, sr, opts), sr, opts.carrierHz ?? 20000);
  assert.equal(pulses.length, widths.length, `pulse count sr=${sr} ${JSON.stringify(opts)}`);
  let maxEdge = 0, maxW = 0;
  pulses.forEach((p, k) => {
    const expEdge = (leadIn + k) * sr;
    maxEdge = Math.max(maxEdge, Math.abs(p.edge - expEdge));
    maxW = Math.max(maxW, Math.abs(p.width - widths[k]));
  });
  assert.ok(maxEdge <= edgeTolSamples, `edge error ${maxEdge} samples > ${edgeTolSamples}`);
  assert.ok(maxW <= widthTolS, `width error ${maxW}s > ${widthTolS}`);
  return pulses;
}

test('demodulate + decode a full synthetic minute at 48 kHz, -17 dB keying', () => {
  const widths = parseFrameString(WORKED['2026-12-19 17:05']);
  const pulses = checkDemod(widths, 48000, {}, 2, 0.001);
  const d = decodeWidths(pulses.widths);
  assert.deepEqual(d.errors, []);
  assert.equal(toUtcMs(d), Date.UTC(2026, 11, 19, 17, 5));
  // successive falling edges exactly one second apart
  for (let k = 1; k < pulses.edges.length; k++) {
    assert.ok(Math.abs(pulses.edges[k] - pulses.edges[k - 1] - 48000) < 2);
  }
});

test('demodulate at 44.1 kHz, full-off keying, with noise', () => {
  const widths = parseFrameString(WORKED['2026-03-08 00:00']);
  const pulses = checkDemod(widths, 44100, { low: 0, noise: 0.2 }, 10, 0.002);
  const d = decodeWidths(pulses.widths);
  assert.deepEqual(d.errors, []);
  assert.deepEqual([d.dst57, d.dst58], [1, 0]);
});

test('demodulate with timestation-style amplitude quantization (scale = sr/20000)', () => {
  const widths = parseFrameString(WORKED['2026-11-01 06:30']);
  for (const sr of [44100, 48000, 96000]) {
    const pulses = checkDemod(widths, sr, { quantize: true }, 4, 0.002);
    const d = decodeWidths(pulses.widths);
    assert.deepEqual(d.errors, [], `sr=${sr}`);
    assert.equal(toUtcMs(d), Date.UTC(2026, 10, 1, 6, 30));
  }
});

test('two consecutive frames: find the 59/0 double marker and decode both', () => {
  const a = encodeReference({ minute: 59, hour: 23, doy: 365, year: 2026 }).widths;
  const b = encodeReference({ minute: 0, hour: 0, doy: 1, year: 2027 }).widths;
  const tailOfPrev = encodeReference({ minute: 58, hour: 23, doy: 365, year: 2026 }).widths.slice(50);
  const all = [...tailOfPrev, ...a, ...b];
  const pulses = demodulate(synth(all, 48000, { noise: 0.05 }), 48000);
  assert.equal(pulses.length, all.length);
  const starts = findFrameStarts(pulses.widths);
  assert.deepEqual(starts, [10, 70]);
  const d1 = decodeWidths(pulses.widths.slice(10, 70));
  const d2 = decodeWidths(pulses.widths.slice(70, 130));
  assert.deepEqual(d1.errors, []);
  assert.deepEqual(d2.errors, []);
  assert.equal(toUtcMs(d1), Date.UTC(2026, 11, 31, 23, 59));
  assert.equal(toUtcMs(d2), Date.UTC(2027, 0, 1, 0, 0));
  assert.equal(toUtcMs(d2) - toUtcMs(d1), 60000);
  // edge of second 0 of frame 2 is exactly 60 s after edge of second 0 of frame 1
  assert.ok(Math.abs(pulses.edges[70] - pulses.edges[10] - 60 * 48000) < 2);
});

test('demodulator detects a wrong carrier (no envelope at 20 kHz from a 15 kHz tone)', () => {
  const widths = parseFrameString(WORKED['2026-12-19 17:05']).slice(0, 5);
  const pulses = demodulate(synth(widths, 48000, { carrierHz: 15000, noise: 0.01 }), 48000, 20000);
  assert.notEqual(pulses.length, widths.length);
});

test('buffer that starts on the second-0 falling edge (no lead-in) with edgeAtStart', () => {
  const widths = parseFrameString(WORKED['2026-12-19 17:05']);
  const samples = synth(widths, 48000, { leadIn: 0, tail: 0 });
  assert.equal(demodulate(samples, 48000).length, 59); // first pulse has no visible falling edge
  const pulses = demodulate(samples, 48000, 20000, { edgeAtStart: true });
  assert.equal(pulses.length, 60);
  assert.equal(pulses.edges[0], 0);
  assert.ok(Math.abs(pulses.widths[0] - 0.8) < 0.002);
  assert.deepEqual(decodeWidths(pulses.widths).errors, []);
});
