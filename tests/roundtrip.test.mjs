// App encoder (window.WWVB.encodeMinute, from public/index.html) -> independent decoder
// (tests/decoder.mjs). Every field must equal the UTC minute; DST bits must equal both oracles.
import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './load-core.mjs';
import { decodeWidths, toUtcMs, expectedDstBits, intlDstBits } from './decoder.mjs';

const MATRIX = [
  '2026-03-07T23:59Z',
  '2026-03-08T00:00Z', '2026-03-08T06:59Z', '2026-03-08T07:00Z', '2026-03-08T23:59Z',
  '2026-03-09T00:00Z',
  '2026-11-01T00:00Z', '2026-11-01T06:59Z', '2026-11-01T07:00Z', '2026-11-01T23:59Z',
  '2026-11-02T00:00Z',
  '2028-12-31T23:59Z', '2027-01-01T00:00Z', '2026-12-19T17:05Z', '2026-06-15T12:34Z',
];

for (const iso of MATRIX) {
  test(`round-trip ${iso}`, () => {
    const ms = Date.parse(iso.replace('Z', ':00Z'));
    const d = new Date(ms);
    // Any instant inside the minute must encode that minute.
    for (const probe of [ms, ms + 1, ms + 30000, ms + 59999]) {
      const f = core.encodeMinute(probe);
      assert.equal(f.widths.length, 60);
      const r = decodeWidths(Array.from(f.widths));
      assert.deepEqual(r.errors, [], `${iso} +${probe - ms} ms`);
      assert.equal(r.minute, d.getUTCMinutes());
      assert.equal(r.hour, d.getUTCHours());
      assert.equal(2000 + r.year, d.getUTCFullYear());
      const doy = (Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - Date.UTC(d.getUTCFullYear(), 0, 1)) / 86400000 + 1;
      assert.equal(r.doy, doy);
      assert.equal(toUtcMs(r), ms, 'decoded minute is the UTC minute');
      const y = d.getUTCFullYear();
      assert.equal(r.leapYear, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 1 : 0);
      assert.equal(r.leapSecondWarning, 0);
      assert.equal(r.dut1Sign, '+');
      assert.equal(r.dut1, 0);
      const rule = expectedDstBits(ms), intl = intlDstBits(ms);
      assert.deepEqual({ dst57: r.dst57, dst58: r.dst58 }, rule, 'DST bits vs hard-coded rule');
      assert.deepEqual({ dst57: r.dst57, dst58: r.dst58 }, intl, 'DST bits vs Intl America/New_York');
      const db = core.dstBits(probe);
      assert.deepEqual([db.b57, db.b58], [r.dst57, r.dst58], 'WWVB.dstBits agrees with the frame');
    }
  });
}

test('spot values from the matrix', () => {
  const dec = (iso) => decodeWidths(Array.from(core.encodeMinute(Date.parse(iso)).widths));
  assert.equal(dec('2028-12-31T23:59:00Z').doy, 366);
  assert.equal(dec('2028-12-31T23:59:00Z').leapYear, 1);
  assert.deepEqual([dec('2027-01-01T00:00:00Z').doy, dec('2027-01-01T00:00:00Z').year, dec('2027-01-01T00:00:00Z').leapYear], [1, 27, 0]);
  const b = (iso) => { const r = dec(iso); return `${r.dst57}${r.dst58}`; };
  assert.equal(b('2026-03-07T23:59:00Z'), '00');
  assert.equal(b('2026-03-08T06:59:00Z'), '10');
  assert.equal(b('2026-03-08T07:00:00Z'), '10');
  assert.equal(b('2026-03-09T00:00:00Z'), '11');
  assert.equal(b('2026-11-01T06:59:00Z'), '01');
  assert.equal(b('2026-11-01T07:00:00Z'), '01');
  assert.equal(b('2026-11-02T00:00:00Z'), '00');
  assert.equal(b('2026-06-15T12:34:00Z'), '11');
  assert.equal(b('2026-12-19T17:05:00Z'), '00');
});
