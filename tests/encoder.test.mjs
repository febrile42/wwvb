import test from 'node:test';
import assert from 'node:assert/strict';
import { core } from './load-core.mjs';

const U = (s) => Date.parse(s);
const enc = (s) => core.formatSymbols(core.encodeMinute(U(s)).symbols);

// Worked frames from research/frame.md §7.
test('frame.md worked frames (2026)', () => {
  assert.equal(enc('2026-03-07T23:59:00Z'), 'M10101001M 001000011M 000000110M 011000101M 000000010M 011000000M');
  assert.equal(enc('2026-03-08T00:00:00Z'), 'M00000000M 000000000M 000000110M 011100101M 000000010M 011000010M');
  assert.equal(enc('2026-11-01T06:30:00Z'), 'M01100000M 000000110M 001100000M 010100101M 000000010M 011000001M');
  assert.equal(enc('2026-12-19T17:05:00Z'), 'M00000101M 000100111M 001100101M 001100101M 000000010M 011000000M');
});

test('frame.md SP432 2001 example matches outside DUT1 (which is -0.7 there)', () => {
  const f = core.encodeMinute(U('2001-09-15T18:42:00Z'), { dut1: -7 });
  assert.equal(core.formatSymbols(f.symbols), 'M10000010M 000101000M 001000101M 100000010M 011100000M 000100011M');
});

test('any second inside the minute encodes that minute', () => {
  assert.equal(enc('2026-12-19T17:05:59.999Z'), enc('2026-12-19T17:05:00Z'));
});

test('DST bit cases on transition days', () => {
  const b = (s) => { const d = core.dstBits(U(s)); return `${d.b57}${d.b58}`; };
  assert.equal(b('2026-03-07T23:59:00Z'), '00');
  assert.equal(b('2026-03-08T00:00:00Z'), '10');
  assert.equal(b('2026-03-08T23:59:00Z'), '10');
  assert.equal(b('2026-03-09T00:00:00Z'), '11');
  assert.equal(b('2026-11-01T00:00:00Z'), '01');
  assert.equal(b('2026-11-01T06:30:00Z'), '01');
  assert.equal(b('2026-11-02T00:00:00Z'), '00');
  assert.equal(b('2027-03-14T12:00:00Z'), '10');
  assert.equal(b('2027-11-07T12:00:00Z'), '01');
});

// Hard-coded US rule vs Intl America/New_York, every UTC day 2024-2030.
test('DST bits agree with Intl America/New_York', () => {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', timeZoneName: 'short' });
  const isDst = (ms) => fmt.formatToParts(new Date(ms)).find((p) => p.type === 'timeZoneName').value === 'EDT';
  const DAY = 86400000;
  for (let D = U('2024-01-01T00:00:00Z') / DAY; D < U('2031-01-01T00:00:00Z') / DAY; D++) {
    const d = core.dstBits(D * DAY + 12 * 3600000);
    assert.equal(d.b58, isDst(D * DAY) ? 1 : 0, `bit58 on day ${new Date(D * DAY).toISOString()}`);
    assert.equal(d.b57, isDst((D + 1) * DAY) ? 1 : 0, `bit57 on day ${new Date(D * DAY).toISOString()}`);
  }
});

test('round-trip decode over a sweep incl. year ends and leap days', () => {
  const cases = ['2026-12-31T23:59:00Z', '2027-01-01T00:00:00Z', '2028-02-28T12:34:00Z', '2028-02-29T00:00:00Z',
    '2028-03-01T00:00:00Z', '2028-12-31T23:59:00Z', '2099-12-31T23:59:00Z', '2100-03-01T00:00:00Z'];
  for (let ms = U('2026-01-01T00:00:00Z'); ms < U('2029-01-01T00:00:00Z'); ms += 86400000 * 3 + 3600000 * 7 + 60000 * 13) {
    cases.push(new Date(ms).toISOString());
  }
  for (const s of cases) {
    const ms = U(s), d = new Date(ms);
    const f = core.encodeMinute(ms);
    const r = core.decodeFrame(f.bits);
    assert.ok(r.valid, s);
    assert.equal(r.minute, d.getUTCMinutes(), s);
    assert.equal(r.hour, d.getUTCHours(), s);
    assert.equal(r.doy, core.dayOfYear(ms), s);
    assert.equal(r.yy, d.getUTCFullYear() % 100, s);
    assert.equal(r.lyi, core.isLeapYear(d.getUTCFullYear()) ? 1 : 0, s);
    assert.equal(r.lsw, 0); assert.equal(r.dut1Sign, 1); assert.equal(r.dut1, 0);
    for (const i of [4, 10, 11, 14, 20, 21, 24, 34, 35, 44, 54, 56]) assert.equal(f.bits[i], 0, `${s} bit ${i}`);
    for (const i of core.MARKERS) assert.equal(f.bits[i], core.MARK);
    f.widths.forEach((w, i) => assert.equal(w, core.WIDTHS[f.bits[i]]));
  }
  assert.equal(core.dayOfYear(U('2028-12-31T00:00:00Z')), 366);
  assert.equal(core.dayOfYear(U('2026-12-31T00:00:00Z')), 365);
  assert.equal(core.decodeFrame(core.encodeMinute(U('2028-02-29T00:00:00Z')).bits).doy, 60);
});
