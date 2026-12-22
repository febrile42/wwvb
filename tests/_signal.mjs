// Pure signal-analysis helpers shared by the Node audio tests and the in-browser engine test
// (served to the page at /__test/_signal.mjs). No imports, no side effects.

export function gcd(a, b) { while (b) [a, b] = [b, a % b]; return a; }

// Carrier phase grid: the smallest number of samples holding a whole number of carrier cycles.
export function phasePeriod(sampleRate, freq) { return sampleRate / gcd(sampleRate, freq); }

// Window length (samples) that is a whole number of carrier periods and at least minSec long,
// so the 2f mixing product cancels exactly and the I/Q phase is ripple-free.
// Always an even number of periods, so each half-window is whole periods too (see phaseDeviation).
export function phaseWindow(sampleRate, freq, minSec = 0.001) {
  const P2 = 2 * phasePeriod(sampleRate, freq);
  return P2 * Math.max(1, Math.ceil(minSec * sampleRate / P2));
}

// I/Q of samples[start .. start+W) against an absolute-index reference sin(2*pi*f*i/sr).
// A phase-continuous carrier gives the same phase in every window, whatever the keying gain.
export function iq(samples, sampleRate, freq, start, W) {
  let a = 0, b = 0;
  for (let i = start; i < start + W; i++) {
    const ph = 2 * Math.PI * ((freq * i) % sampleRate) / sampleRate;
    a += samples[i] * Math.sin(ph);
    b += samples[i] * Math.cos(ph);
  }
  return { amp: 2 * Math.hypot(a, b) / W, phase: Math.atan2(b, a) };
}

// Largest carrier phase deviation (radians, circular) from the first window with amplitude >= minAmp,
// over sliding windows from `from` to `to` with hop W/2. Returns {maxDev, at, windows}.
// Only steady windows count (both halves within 1% amplitude): inside a keying ramp the 2f mixing
// product no longer cancels and the windowed phase is biased, though the carrier itself is clean.
// A seam discontinuity still shows, as the phase of the steady windows on either side differs.
export function phaseDeviation(samples, sampleRate, freq, opts = {}) {
  const W = opts.W ?? phaseWindow(sampleRate, freq);
  const hop = opts.hop ?? Math.max(1, Math.floor(W / 2));
  const from = opts.from ?? 0;
  const to = Math.min(opts.to ?? samples.length, samples.length);
  const minAmp = opts.minAmp ?? 0.05;
  let ref = null, maxDev = 0, at = -1, windows = 0;
  for (let s = from; s + W <= to; s += hop) {
    const r = iq(samples, sampleRate, freq, s, W);
    if (r.amp < minAmp) continue;
    const h1 = iq(samples, sampleRate, freq, s, W / 2).amp, h2 = iq(samples, sampleRate, freq, s + W / 2, W / 2).amp;
    if (Math.abs(h1 - h2) > 0.01 * r.amp) continue;
    windows++;
    if (ref === null) { ref = r.phase; continue; }
    let d = r.phase - ref;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    if (Math.abs(d) > maxDev) { maxDev = Math.abs(d); at = s; }
  }
  return { maxDev, at, windows, W };
}

// Carrier amplitude envelope in consecutive windows of W samples: Float32Array of amplitudes.
export function envelope(samples, sampleRate, freq, W) {
  const n = Math.floor(samples.length / W);
  const out = new Float32Array(n);
  for (let k = 0; k < n; k++) out[k] = iq(samples, sampleRate, freq, k * W, W).amp;
  return out;
}

// Largest sample-to-sample step.
export function maxStep(samples, from = 1, to = samples.length) {
  let m = 0;
  for (let i = Math.max(1, from); i < to; i++) { const d = Math.abs(samples[i] - samples[i - 1]); if (d > m) m = d; }
  return m;
}
