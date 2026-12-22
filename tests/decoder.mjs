// Independent WWVB legacy AM/PWM decoder, written only from research/frame.md,
// research/critic.md and DESIGN.md (never from the app code), so it can check the app.
// ES module, no dependencies.
//
// Exports:
//   classifyWidth(w)            -> 0 | 1 | 'M' | null
//   decodeWidths(widths[60])    -> {minute,hour,doy,year,dut1Sign,dut1,leapYear,
//                                   leapSecondWarning,dst57,dst58,symbols,errors[]}
//   toUtcMs(decoded)            -> epoch ms of the encoded minute (its second-0 edge)
//   findFrameStarts(widths)     -> indices i where widths[i-1] and widths[i] are markers
//   demodulate(samples, sampleRate, carrierHz=20000, opts{windowMs=2, edgeAtStart=false})
//                               -> Array of {edge, width} (edge = falling-edge sample index,
//                                  fractional, filter delay compensated; width in seconds).
//                                  The array also carries .widths, .edges, .high, .low, .threshold.
//   expectedDstBits(utcMs)      -> {dst57, dst58}  hard-coded US federal rule (2nd Sun Mar .. 1st Sun Nov)
//   intlDstBits(utcMs)          -> {dst57, dst58}  oracle from Intl / America/New_York
//   encodeReference(fields)     -> {bits, widths} a tiny reference encoder used by the tests
//   parseFrameString(str)       -> widths[60] from frame.md §7 notation ("M10000010M 000101000M ...")

export const MARKERS = [0, 9, 19, 29, 39, 49, 59];
export const RESERVED = [4, 10, 11, 14, 20, 21, 24, 34, 35, 44, 54];
export const TOLERANCE = 0.1; // seconds either side of the nominal width

const DAY_MS = 86400000;

export function classifyWidth(w) {
  if (typeof w !== 'number' || !Number.isFinite(w)) return null;
  if (Math.abs(w - 0.2) <= TOLERANCE) return 0;
  if (Math.abs(w - 0.5) <= TOLERANCE) return 1;
  if (Math.abs(w - 0.8) <= TOLERANCE) return 'M';
  return null;
}

function bcd(sym, groups, errors, label) {
  // groups: array of [[sec, weight], ...] per decimal digit, MSB first.
  let total = 0;
  for (const digit of groups) {
    let d = 0;
    for (const [sec, weight] of digit) if (sym[sec] === 1) d += weight;
    const scale = Math.min(...digit.map(([, w]) => w)); // 1, 10 or 100
    const digitVal = d / scale;
    if (digitVal > 9) errors.push(`${label}: BCD digit ${digitVal} > 9 (sec ${digit[0][0]})`);
    total += d;
  }
  return total;
}

export function decodeWidths(widths) {
  const errors = [];
  if (!Array.isArray(widths) && !(ArrayBuffer.isView(widths))) {
    return { errors: ['widths is not an array'] };
  }
  if (widths.length !== 60) errors.push(`expected 60 widths, got ${widths.length}`);
  const sym = [];
  for (let s = 0; s < 60; s++) {
    const c = classifyWidth(widths[s]);
    if (c === null) errors.push(`sec ${s}: width ${widths[s]} not 0.2/0.5/0.8 within ±${TOLERANCE}`);
    sym.push(c);
  }
  for (let s = 0; s < 60; s++) {
    const isMarkerPos = MARKERS.includes(s);
    if (isMarkerPos && sym[s] !== 'M') errors.push(`sec ${s}: expected marker, got ${sym[s]}`);
    if (!isMarkerPos && sym[s] === 'M') errors.push(`sec ${s}: unexpected marker`);
  }
  for (const s of RESERVED) if (sym[s] === 1) errors.push(`sec ${s}: reserved bit is 1`);

  const minute = bcd(sym, [[[1, 40], [2, 20], [3, 10]], [[5, 8], [6, 4], [7, 2], [8, 1]]], errors, 'minute');
  const hour = bcd(sym, [[[12, 20], [13, 10]], [[15, 8], [16, 4], [17, 2], [18, 1]]], errors, 'hour');
  const doy = bcd(sym, [[[22, 200], [23, 100]], [[25, 80], [26, 40], [27, 20], [28, 10]],
    [[30, 8], [31, 4], [32, 2], [33, 1]]], errors, 'doy');
  const year = bcd(sym, [[[45, 80], [46, 40], [47, 20], [48, 10]], [[50, 8], [51, 4], [52, 2], [53, 1]]],
    errors, 'year');
  const dut1Mag = bcd(sym, [[[40, 8], [41, 4], [42, 2], [43, 1]]], errors, 'dut1');

  const signBits = [sym[36], sym[37], sym[38]].join('');
  let dut1Sign = null;
  if (signBits === '101') dut1Sign = '+';
  else if (signBits === '010') dut1Sign = '-';
  else errors.push(`DUT1 sign bits ${signBits} are neither 101 nor 010`);

  const leapYear = sym[55] === 1 ? 1 : 0;
  const leapSecondWarning = sym[56] === 1 ? 1 : 0;
  const dst57 = sym[57] === 1 ? 1 : 0;
  const dst58 = sym[58] === 1 ? 1 : 0;

  if (minute > 59) errors.push(`minute ${minute} > 59`);
  if (hour > 23) errors.push(`hour ${hour} > 23`);
  const fullYear = 2000 + year;
  const isLeap = (fullYear % 4 === 0 && fullYear % 100 !== 0) || fullYear % 400 === 0;
  if (doy < 1 || doy > (isLeap ? 366 : 365)) errors.push(`doy ${doy} out of range for ${fullYear}`);
  if (leapYear !== (isLeap ? 1 : 0)) errors.push(`leap-year bit ${leapYear} but ${fullYear} leap=${isLeap}`);
  if (dut1Mag > 9) errors.push(`DUT1 magnitude ${dut1Mag / 10} > 0.9`);

  const dut1 = dut1Sign === null ? null : (dut1Sign === '-' ? -1 : 1) * dut1Mag / 10;
  return { minute, hour, doy, year, dut1Sign, dut1, leapYear, leapSecondWarning, dst57, dst58,
    symbols: sym, errors };
}

export function toUtcMs(d) {
  const fullYear = d.year < 100 ? 2000 + d.year : d.year;
  return Date.UTC(fullYear, 0, 1) + (d.doy - 1) * DAY_MS + d.hour * 3600000 + d.minute * 60000;
}

// Indices i such that the pulse at i-1 (P0, sec 59) and at i (Pr, sec 0) are both markers.
export function findFrameStarts(widths) {
  const out = [];
  for (let i = 1; i < widths.length; i++) {
    if (classifyWidth(widths[i - 1]) === 'M' && classifyWidth(widths[i]) === 'M') out.push(i);
  }
  return out;
}

// --- Demodulator --------------------------------------------------------------------------

function percentile(sortedArr, p) {
  const i = Math.min(sortedArr.length - 1, Math.max(0, Math.round(p * (sortedArr.length - 1))));
  return sortedArr[i];
}

export function demodulate(samples, sampleRate, carrierHz = 20000, opts = {}) {
  const n = samples.length;
  const windowMs = opts.windowMs ?? 2;
  // Boxcar length: ~windowMs, rounded to a whole number of carrier periods when possible
  // (that nulls the 2f mixing product exactly when sampleRate/carrierHz is rational-friendly).
  let win = Math.max(1, Math.round(sampleRate * windowMs / 1000));
  const perCycle = sampleRate / carrierHz;
  for (let k = win; k < win * 2; k++) {
    const cycles = k / perCycle;
    if (Math.abs(cycles - Math.round(cycles)) < 1e-9) { win = k; break; }
  }

  // I/Q mix and running-sum boxcar of I and Q -> envelope magnitude.
  const w = 2 * Math.PI * carrierHz / sampleRate;
  const I = new Float64Array(n + 1);
  const Q = new Float64Array(n + 1);
  // Recompute the phase from the index each time to avoid drift over long buffers.
  for (let i = 0; i < n; i++) {
    const ph = w * (i % sampleRate); // carrierHz integer -> whole cycles per second
    const x = samples[i];
    I[i + 1] = I[i] + x * Math.cos(ph);
    Q[i + 1] = Q[i] + x * Math.sin(ph);
  }
  const envLen = n - win + 1;
  if (envLen <= 0) return Object.assign([], { widths: [], edges: [], high: 0, low: 0, threshold: 0 });
  const env = new Float32Array(envLen);
  for (let i = 0; i < envLen; i++) {
    const a = I[i + win] - I[i];
    const b = Q[i + win] - Q[i];
    env[i] = 2 * Math.sqrt(a * a + b * b) / win; // ~ carrier amplitude
  }
  // env[i] averages samples i .. i+win-1; its centre is i + (win-1)/2.
  const delay = (win - 1) / 2;

  const sorted = Float32Array.from(env).sort();
  const high = opts.high ?? percentile(sorted, 0.98);
  const low = opts.low ?? percentile(sorted, 0.02);
  const threshold = opts.threshold ?? (high + low) / 2;
  const hyst = (high - low) * 0.05;

  const pulses = [];
  let state = env[0] > threshold ? 'high' : 'low';
  // opts.edgeAtStart: a buffer that begins already low (e.g. renderMinuteSamples, whose second-0
  // edge is sample 0) gets its first falling edge at sample 0 instead of being skipped.
  let fallAt = state === 'low' && opts.edgeAtStart ? 0 : null;
  const crossing = (i, level) => {
    // Walk back to the sample pair that straddles the threshold (hysteresis means we may
    // have triggered a few samples after the true crossing), then interpolate linearly.
    const falling = env[i] < level;
    let j = i;
    while (j > 1 && (falling ? env[j - 1] < level : env[j - 1] > level)) j--;
    const a = env[j - 1], b = env[j];
    const frac = b === a ? 0 : (level - a) / (b - a);
    return j - 1 + frac + delay;
  };
  for (let i = 1; i < envLen; i++) {
    if (state === 'high' && env[i] < threshold - hyst) {
      state = 'low';
      fallAt = crossing(i, threshold);
    } else if (state === 'low' && env[i] > threshold + hyst) {
      state = 'high';
      if (fallAt !== null) {
        const riseAt = crossing(i, threshold);
        pulses.push({ edge: fallAt, width: (riseAt - fallAt) / sampleRate });
      }
      fallAt = null;
    }
  }
  return Object.assign(pulses, {
    widths: pulses.map((p) => p.width),
    edges: pulses.map((p) => p.edge),
    high, low, threshold, window: win,
  });
}

// --- DST ---------------------------------------------------------------------------------

function nthSundayUtcDay(year, monthIdx, nth) {
  const first = new Date(Date.UTC(year, monthIdx, 1));
  const dow = first.getUTCDay(); // 0 = Sunday
  const firstSunday = 1 + ((7 - dow) % 7);
  return Date.UTC(year, monthIdx, firstSunday + 7 * (nth - 1)) / DAY_MS;
}

export function expectedDstBits(utcMs) {
  const D = Math.floor(utcMs / DAY_MS); // UTC day number of the frame start
  const year = new Date(D * DAY_MS).getUTCFullYear();
  const start = nthSundayUtcDay(year, 2, 2); // 2nd Sunday of March
  const end = nthSundayUtcDay(year, 10, 1); // 1st Sunday of November
  return {
    dst57: start <= D && D < end ? 1 : 0, // DST at 24:00 UTC of D
    dst58: start < D && D <= end ? 1 : 0, // DST at 00:00 UTC of D
  };
}

const nyFmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', hourCycle: 'h23',
  year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
});

function nyOffsetMinutes(ms) {
  const p = Object.fromEntries(nyFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  const asUtc = Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUtc - Math.floor(ms / 1000) * 1000) / 60000);
}

export function nyIsDst(ms) {
  return nyOffsetMinutes(ms) === -240; // EDT; EST is -300
}

export function intlDstBits(utcMs) {
  const D0 = Math.floor(utcMs / DAY_MS) * DAY_MS;
  return { dst57: nyIsDst(D0 + DAY_MS) ? 1 : 0, dst58: nyIsDst(D0) ? 1 : 0 };
}

// --- Tiny reference encoder (for building test frames) ---------------------------------

export function encodeReference({ minute, hour, doy, year, dut1 = 0, leapYear = 0, lsw = 0,
  dst57 = 0, dst58 = 0 }) {
  const bits = new Array(60).fill(0);
  const put = (pairs, v) => { for (const [s, wt] of pairs) if (v >= wt) { bits[s] = 1; v -= wt; } };
  const yy = year % 100;
  put([[1, 40], [2, 20], [3, 10]], Math.floor(minute / 10) * 10); put([[5, 8], [6, 4], [7, 2], [8, 1]], minute % 10);
  put([[12, 20], [13, 10]], Math.floor(hour / 10) * 10); put([[15, 8], [16, 4], [17, 2], [18, 1]], hour % 10);
  put([[22, 200], [23, 100]], Math.floor(doy / 100) * 100);
  put([[25, 80], [26, 40], [27, 20], [28, 10]], Math.floor(doy / 10) % 10 * 10);
  put([[30, 8], [31, 4], [32, 2], [33, 1]], doy % 10);
  const mag = Math.round(Math.abs(dut1) * 10);
  if (dut1 >= 0) { bits[36] = 1; bits[38] = 1; } else bits[37] = 1;
  put([[40, 8], [41, 4], [42, 2], [43, 1]], mag);
  put([[45, 80], [46, 40], [47, 20], [48, 10]], Math.floor(yy / 10) * 10); put([[50, 8], [51, 4], [52, 2], [53, 1]], yy % 10);
  bits[55] = leapYear; bits[56] = lsw; bits[57] = dst57; bits[58] = dst58;
  for (const m of MARKERS) bits[m] = 2;
  const widths = bits.map((b) => (b === 2 ? 0.8 : b === 1 ? 0.5 : 0.2));
  return { bits, widths };
}

// Parse frame.md §7 notation ("M10000010M 000101000M ...") into 60 widths.
export function parseFrameString(str) {
  const chars = str.replace(/\s+/g, '').split('');
  if (chars.length !== 60) throw new Error(`frame string has ${chars.length} symbols`);
  return chars.map((c) => (c === 'M' ? 0.8 : c === '1' ? 0.5 : c === '0' ? 0.2 : NaN));
}
