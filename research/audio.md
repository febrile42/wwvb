# Audio engineering notes: emitting a WWVB look-alike from a phone browser

Scope: how to make a mobile browser emit a keyed near-ultrasonic tone for several minutes,
aligned to UTC seconds, robustly enough that a radio-controlled watch held against the phone
decodes it. Researched 2026-12-19. Items marked **UNVERIFIED** were not confirmed against a
primary source or a device and must be tested.

---

## 0. How a phone can "transmit" 60 kHz at all (the physics constraint everything hangs on)

- A phone DAC runs at 44.1 or 48 kHz, so it cannot synthesise 60 kHz directly (Nyquist is
  22.05 / 24 kHz).
- Prior art (kangtastic's **Time Station Emulator**, MIT, live at timestation.pages.dev, which is also
  Cloudflare Pages) plays the **highest odd sub-harmonic of the carrier that falls below
  Nyquist**: for WWVB that is 60/3 = **20 kHz**. Real-world DAC + amplifier + speaker-wiring
  nonlinearity produces a 3rd harmonic at 60 kHz. The wires and traces act as a tiny
  magnetic/electric near-field antenna. Their README:
  > "it generates and modulates the highest odd-numbered subharmonic that also falls below the
  > Nyquist frequencies of common playback sample rates. One of the higher-frequency harmonics
  > inevitably created by any real-world DAC during playback will then be the original
  > fundamental, which should leak to the environment as a short-range radio transmission via
  > the ad-hoc antenna formed by the physical wires and circuit traces in the audio output path."
  — https://github.com/kangtastic/timestation (README, "Technical Details")
- Selection logic in source: `target_hz / 3 <= 20000 ? 3 : 5`
  (https://github.com/kangtastic/timestation/blob/main/src/wasm/waveform.h, `tsig_calculate_subharmonic`).
- Their guidance: **built-in speaker works best**, wired earbuds sometimes. **Bluetooth and
  audiophile gear are unlikely to work**, because codecs and good filters strip the
  >20 kHz content and harmonics. Max volume is usually best. The clock should sync within
  about 3 minutes.
- Field reports (HN thread https://hn.nuxt.dev/item/46786183): successes with Casio watches via the
  iOS "Clock Wave" app and Pixel 8 Pro via the Junghans app (same principle), partial
  successes, and a Pixel 8 failure. Hardware-dependent. **Only a physical watch test proves it.**
  The time-nuts list also confirms that harmonic-of-speaker apps exist:
  https://febo.com/pipermail/time-nuts_lists.febo.com/2022-January/104880.html

### Why not a square wave at 20 kHz? (asked in the brief: no)
- A square wave's energy at 60 kHz is its 3rd harmonic. But we are *sampling* at 48 kHz: any
  component above 24 kHz **aliases** rather than being emitted. At fs = 48 kHz, 60 kHz folds to
  |60 − 48| = **12 kHz** and 100 kHz (5th) folds to |100 − 96| = **4 kHz**. Both are loud and
  audible, and neither is RF.
- 60 kHz is not a DAC image of 20 kHz at 48 kHz either. The zero-order-hold images are at
  48 ± 20 = 28 / 68 kHz and 96 ± 20 = 76 / 116 kHz. So 60 kHz has to come from **analog
  nonlinearity** (amp/speaker driver distortion, class-D switching), not from anything we can
  put in the sample stream.
- With 48 kHz sampling, 20 kHz is a 12-sample period (5 cycles per 12 samples). Any "squaring" is
  limited to the 12 sample values; the reconstruction filter turns it back into roughly a sine
  plus aliases.
- **Conclusion: emit a clean, full-scale 20 kHz sine (peak ≤ 1.0, never digitally clipped).**
  Digital clipping adds aliased junk, not 60 kHz.

### The one waveform trick the prior art does use: post-gain integer quantization
From `tsig_gen_next_sample` in waveform.h:
```c
/* JS wants 32-bit floats, but pure floats may not work. Simulate integer
 * quantization by scaling by some integer factor, flooring, and dividing
 * back to float. Apparently, some devices won't pick up the fundamental we
 * hope we're creating when we play back a subharmonic otherwise. The "best"
 * scale factor varies, but the AudioContext's sample rate divided by the
 * number of the subharmonic we're using should work.  cf. https://jjy.luxferre.top/ */
int lpcm_sample = sample * ctx->gain * ctx->scale;   // scale = sampleRate / 3
return (float)lpcm_sample / ctx->scale;
```
(The luxferre page failed TLS when fetched, so this is cited from the timestation source.) For
48 kHz that gives a scale of 16000 levels. It is a heuristic with no stated theory. **Make it a
toggle and test both.** It matters for the architecture choice: an OscillatorNode → GainNode chain
cannot apply quantization *after* gain, but pre-rendered buffers and an AudioWorklet can.

### WWVB keying parameters (from the same source, consistent with NIST)
- Low (reduced-power) level −17 dB, giving an amplitude factor of **0.14125**.
  `xmit_low = 0.14125375F /* -17 dB */`
- Each second starts low. Low lasts **200 ms → bit 0, 500 ms → bit 1, 800 ms → marker** (the
  markers are seconds 0, 9, 19, 29, 39, 49 and 59). The rest of the second is high (1.0).
- Timestation smooths gain changes with a one-pole lerp (rate 0.015/sample, about 1.4 ms time
  constant at 48 kHz) when "noclip" is on, to avoid audible clicks. A **~1–2 ms raised-cosine ramp**
  at each edge is equivalent and harmless to decoding.

---

## 1. AudioContext lifecycle and the user gesture

- Autoplay policy: an `AudioContext` created outside a user gesture starts `suspended`. Create
  it *or* `resume()` it **synchronously inside the click/tap handler** (before any `await`).
  On iOS, also set `navigator.audioSession.type` and start any `<audio>` element in that same
  handler.
- Read `ctx.sampleRate` and generate everything at that rate. Require ≥ 44.1 kHz (timestation's
  stated hard requirement: "DAC support for ≥44.1 KHz PCM").
- **Do not force `sampleRate: 48000`** in the constructor. If the hardware rate differs, the browser
  inserts a resampler whose anti-alias low-pass can attenuate or distort a 20 kHz tone. Use the
  default (hardware-native) rate. Modern iPhones and most Android devices run at 48 kHz
  (**UNVERIFIED** per model; log `ctx.sampleRate` in the debug panel). At 44.1 kHz a 20 kHz tone still fits
  (Nyquist 22.05 kHz).
- `latencyHint: 'playback'` (timestation uses it) trades latency for robustness and bigger
  buffers. That is good for us, because we compensate latency explicitly.
- Handle `ctx.onstatechange`. Safari exposes a non-standard **`interrupted`** state (screen
  off, app switch, phone call), and a context can get stuck there. Treat anything other than `running`
  as "stopped". On return to foreground, `resume()`, re-anchor the clock and reschedule (§3).
  Sources: MDN BaseAudioContext.state
  https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/state , WebKit 217606, 273511,
  281955, 276016 (state reads `running` while `currentTime` is frozen), 263627.
  **Mitigation:** a watchdog that checks `currentTime` advancing once a second. If it is frozen for more than
  1.5 s, show "tap to restart".

## 2. iOS specifics

### Silent (ringer) switch
- By default Web Audio on iOS plays in an "ambient"-like session and is **muted by the ringer
  switch**. `<audio>`/`<video>` elements are not muted.
- **Fix 1 (Safari 16.4+):** `navigator.audioSession.type = 'playback'`. MDN BCD lists
  `AudioSession` as Safari / iOS Safari **16.4**, and it is unsupported in Chrome and Firefox.
  https://developer.mozilla.org/en-US/docs/Web/API/AudioSession/type ,
  https://w3c.github.io/audio-session/ . WebKit bug 261554 confirms that `playback` helps the
  silent-switch case but **does not** stop background suspension.
- **Fix 2 (older iOS, belt and braces):** in the same gesture, `play()` a looping, near-silent
  `<audio>` element (a tiny inline data-URI WAV is fine in a single file). This moves the
  page's session to playback category so Web Audio is no longer muted. This is the
  long-standing "unmute" trick (e.g. https://portfolio-2024-b6r.pages.dev/blog/web-audio-ios-unmute ;
  WebKit 237322 / 236219 threads). **UNVERIFIED** on iOS 18/26. Do both: feature-detect
  `navigator.audioSession` and also play the silent element.
- Also tell the user in the UI: "Turn the ringer on if you hear nothing" can't help, because the tone
  is inaudible. Show a visual level meter (an AnalyserNode, as timestation does) and a **test-tone
  (audible) mode**.

### Output route
- Bluetooth output will defeat the harmonic trick and adds 150–300 ms of latency. If
  `outputLatency` > ~0.1 s, warn "disconnect Bluetooth / use the phone speaker".

### Known iOS fragility
- Timestation README: "As of early 2024, Safari on iOS and Firefox on Android had multiple
  breaking issues… As of early 2026, these issues appear to have been resolved for at least
  some users." Their iOS path is AudioWorklet + Wasm. Our simpler buffer path may fare better,
  but **iOS is the highest-risk platform** and needs a real-device test early.
- Home-screen web apps on iOS 26: report of Web Audio working only on first launch (WebKit
  291892). Recommend plain Safari tabs, not "Add to Home Screen", until tested.

## 3. Timing: mapping the audio clock to corrected UTC

### Clocks involved
1. **Audio clock** `ctx.currentTime`: sample-counted, from the audio hardware crystal. All
   `start(when)` / `setValueAtTime` use this.
2. **Monotonic page clock** `performance.now()` (+ `performance.timeOrigin` gives an epoch).
3. **Corrected UTC**: `performance.timeOrigin + performance.now() + ntpOffsetMs`, where
   `ntpOffsetMs` comes from the network-time module (a separate research topic). Prefer
   `timeOrigin + now()` to `Date.now()`, because it is monotonic and unaffected by OS clock steps
   mid-session.

### Mapping: use exactly ONE of these (do not double-count latency)
- **Preferred: `ctx.getOutputTimestamp()`** → `{contextTime, performanceTime}`. `contextTime` is
  the audio-clock time of the frame *currently being output by the device* and `performanceTime` is
  when that happened on the `performance.now()` clock. Because it refers to the output
  frame, **it already includes output latency**. Do not add `outputLatency` on top.
  Baseline across browsers since April 2021, Safari 14.1+.
  https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp
  ```js
  // audio time at which corrected-UTC instant U (ms epoch) will be HEARD
  function audioTimeForUtc(U) {
    const ts = ctx.getOutputTimestamp();
    const utcAtTs = performance.timeOrigin + ts.performanceTime + ntpOffsetMs;
    return ts.contextTime + (U - utcAtTs) / 1000;
  }
  ```
  Sanity checks: the timestamp returns zeros until the context is running, and an old iOS 15
  report had `contextTime` about 10,000× too small (https://developer.apple.com/forums/thread/696356,
  2021, **UNVERIFIED** whether fixed). Reject the timestamp if `contextTime` is 0, or
  `|ctx.currentTime - ts.contextTime| > 0.5 s`, or `performanceTime` is more than 1 s away from
  `performance.now()`. Average a few samples taken across rAF ticks, using the median.
- **Fallback: `currentTime + outputLatency`.** Pair a read of `ctx.currentTime` with
  `performance.now()`, then treat sound scheduled at `t` as heard at
  `t + ctx.outputLatency (+ ctx.baseLatency)`.
  - `outputLatency` is supported in Chrome 102, Firefox 70 and **Safari 18.4** (web.dev
    https://web.dev/articles/audio-output-latency ; caniuse https://caniuse.com/mdn-api_audiocontext_outputlatency).
  - `baseLatency` is the context's own processing and buffering delay; `outputLatency` is from
    the destination to the hardware. **UNVERIFIED** whether each browser's `outputLatency`
    already folds in `baseLatency`. Since `getOutputTimestamp` sidesteps that question, prefer it.
  - Timestation's fallback detail: **outputLatency "becomes available and somewhat stable only
    well after audio playback has actually begun"**, so they render silence for **465 ms**
    (`TSIG_DELAY_MS`) before reading it
    (https://github.com/kangtastic/timestation/blob/main/src/shared/radiotimesignal.ts).
    Do the same: start the context, play silence or low level for about 0.5 s, then anchor.

### How much accuracy matters
- **Decoding** only needs pulse *widths* right (200/500/800 ms; receivers tolerate tens of ms).
  Those widths come from the sample clock and are essentially exact.
- **The time the watch sets** is off by our second-boundary alignment error. Phone-speaker
  latency is typically 10–50 ms, and Bluetooth can be hundreds. Compensating gets us to a few ms, which is far
  below what a watch displays. If compensation failed entirely, the watch would still be within about
  0.1 s, so this is polish, not a blocker.

### Drift between the audio clock and the system clock
- Audio crystal vs system clock: typically tens of ppm. **50 ppm × 300 s = 15 ms** over a 5-minute
  session. That is irrelevant to decoding and small for the final time. Chrome has reported
  Bluetooth-related AudioContext clock-rate bugs (WebKit 215591, Safari 15 with some BT speakers:
  `currentTime` ran at the wrong rate while `performanceTime` stayed correct). Another reason to
  refuse BT.
- **Resync strategy:** within a minute, schedule seconds at `t0 + i` (pure audio-clock offsets, so
  widths stay exact). **Re-anchor once per minute**: recompute `t0` for the next minute via
  `audioTimeForUtc`. Any correction lands at the minute seam, i.e. at the start of second 0, which
  is a low (−17 dB) segment, so a few-ms gap there is harmless. Prevent overlap (which would sum two
  sources and clip) by always calling `prev.stop(nextWhen)`.
- Also re-anchor on `statechange` → `running`, on `visibilitychange` → visible, and if the
  measured error exceeds 20 ms.
- Snap every `when` to a sample frame: `Math.round(t * sr) / sr`. Chrome implements sub-sample-
  accurate `AudioBufferSourceNode.start()` by interpolating (**from memory, UNVERIFIED**). Linear
  interpolation of a 20 kHz tone sampled at 48 kHz noticeably attenuates and distorts it. Snapping
  avoids any interpolation path.

## 4. Generation architecture options

| Option | Precise keying | Post-gain quantization | Single-file friendly | Main-thread dependency | Risk |
|---|---|---|---|---|---|
| A. OscillatorNode + GainNode automation | yes (`setValueAtTime` is sample-accurate) | **no** | trivial | schedule automation ahead | lowest code, but can't replicate the quantization heuristic. Oscillator is band-limited wavetable, fine for a sine |
| B. Pre-rendered AudioBuffers + `source.start(when)` | yes (keying baked into samples) | **yes** | trivial | schedule ≥1 min ahead | low; seams handled by phase-continuity (below) |
| C. AudioWorklet generating samples | yes | yes | Blob-URL module: works in Chrome; **Safari Blob-URL addModule UNVERIFIED** (WebKit 217059: data-URL worklet modules failed, 2020) | none once running | highest complexity; timestation's iOS troubles were on this path |

AudioWorklet notes: requires a secure context (Cloudflare serves HTTPS, so fine). `addModule` is on
Safari 14.1 / iOS 14.5+ (caniuse https://caniuse.com/mdn-api_worklet_addmodule). The inline
technique is `ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([src], {type:'text/javascript'})))`.
Gist examples: https://gist.github.com/lukaslihotzki/b50ccb61ff3a44b48fc4d5ed7e54303f . Keep it as a
fallback only if B fails on a device.

### Recommendation: Option B, with an A-style audible debug mode
Why B:
- **Phase-continuous seams for free.** 20 kHz has an integer number of cycles per second at any
  integer sample rate (20000 cycles in 48000 or 44100 samples). So a 1-second buffer starting at phase
  0 ends exactly where the next begins. At 48 kHz the period is exactly 12 samples, and all 3 templates
  share the same sample grid.
- **Only three templates** (bit 0, bit 1, marker). Each is 1 s of mono Float32, about 192 KB at 48 kHz.
- Quantization, edge ramps and gain are all baked in offline and are identical on every device.
- No worklet and no Blob-URL question. Works on every browser that has AudioBufferSourceNode.
- Scheduling a whole minute (60 nodes) ahead means main-thread throttling (background tabs, slow
  timers) can't cause gaps for up to about a minute. Schedule the *next* minute around second 30 of the current
  one, which gives about 90 s of buffer at all times.

### Code sketch (B)
```js
const LOW = 10 ** (-17 / 20);           // 0.14125
const RAMP_S = 0.0015;                  // edge ramp
let ctx, sr, templates, ntpOffsetMs = 0, quantize = true;

function makeTemplate(lowMs, carrierHz) {
  const n = sr;                                  // exactly 1 s
  const buf = ctx.createBuffer(1, n, sr);
  const d = buf.getChannelData(0);
  const scale = Math.floor(sr / 3);              // timestation heuristic
  const edge = Math.round(lowMs / 1000 * sr);
  const ramp = Math.max(1, Math.round(RAMP_S * sr));
  for (let i = 0; i < n; i++) {
    // gain envelope: LOW until edge, raised-cosine up, then 1.0; short ramp down at the end
    let g;
    if (i < edge) g = LOW;
    else if (i < edge + ramp) g = LOW + (1 - LOW) * 0.5 * (1 - Math.cos(Math.PI * (i - edge) / ramp));
    else g = 1;
    if (i >= n - ramp) g = LOW + (g - LOW) * 0.5 * (1 + Math.cos(Math.PI * (i - (n - ramp)) / ramp));
    let s = Math.sin(2 * Math.PI * carrierHz * i / sr) * g * 0.999;   // never exceed 1.0
    if (quantize) s = Math.trunc(s * scale) / scale;
    d[i] = s;
  }
  return buf;
}

async function start() {                         // called from the click handler
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
  silentAudioEl.play().catch(() => {});          // iOS ringer-switch belt & braces
  ctx ??= new AudioContext({ latencyHint: 'playback' });
  const resumed = ctx.resume();                  // called synchronously inside the gesture
  sr = ctx.sampleRate;
  const f = debugAudible ? 1000 : 20000;
  templates = { 0: makeTemplate(200, f), 1: makeTemplate(500, f), M: makeTemplate(800, f) };
  await resumed;
  await settle(500);                             // let latency figures stabilise (timestation: 465 ms)
  wakeLock();                                    // §5
  scheduleFromNextMinute();
}

let last = null;
function scheduleMinute(utcMinuteStartMs, symbols /* 60 x '0'|'1'|'M' from the WWVB encoder */) {
  const t0 = snap(audioTimeForUtc(utcMinuteStartMs));
  for (let s = 0; s < 60; s++) {
    const when = snap(t0 + s);
    if (when < ctx.currentTime + 0.05) continue; // late: skip this second rather than glitch
    const src = ctx.createBufferSource();
    src.buffer = templates[symbols[s]];
    src.connect(ctx.destination);                // optionally via an AnalyserNode for the meter
    if (last) last.stop(when);                   // never overlap two sources (would clip)
    src.start(when);
    last = src;
  }
}
const snap = t => Math.round(t * sr) / sr;
```
Notes on the sketch:
- The symbols for minute *m* must be encoded from that minute's UTC time and DST bits. The
  encoder lives in a separate module and is a separate research topic.
- A first partial minute is fine: skip seconds already past. Watches need full frames anyway,
  so starting cleanly at the next :00 is simplest. Show a countdown.
- `ntpOffsetMs` updates should only take effect at the next minute re-anchor.

### Option A sketch (simplest; keep for audible debug and as a no-quantization fallback)
```js
const osc = new OscillatorNode(ctx, { frequency: 20000 });   // sine
const g = new GainNode(ctx, { gain: LOW });
osc.connect(g).connect(ctx.destination); osc.start();
// per second s starting at audio time t (frame-snapped):
g.gain.setValueAtTime(LOW, t);
g.gain.setTargetAtTime(1, t + lowSec, 0.0005);  // or setValueAtTime for a hard edge
```
Valid and sample-accurate, but there is no way to quantize after gain in this graph. A WaveShaper
staircase curve could approximate quantization, but it interpolates, so don't bother.

## 5. Keeping it running: wake lock, backgrounding, screen off

- **Screen Wake Lock** `navigator.wakeLock.request('screen')`:
  - Chrome Android 84+ (BCD mirrors desktop Chrome).
  - iOS Safari **16.4+** in Safari tabs. In **Home Screen web apps it only works from iOS 18.4**
    (Safari 18.4 release notes: "Fixed Wake Lock API for Home Screen Web Apps"; MDN BCD notes
    bug 254545). https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes ,
    https://caniuse.com/wake-lock , https://bugs.webkit.org/show_bug.cgi?id=254545
  - The lock is released automatically when the page is hidden. **Re-request on
    `visibilitychange` → visible.** Requires a secure context (HTTPS).
- **Backgrounding / screen lock:**
  - **iOS:** assume audio **stops**. The AudioContext goes `interrupted`/`suspended`, even with
    `audioSession.type = 'playback'` (WebKit 261554), and may not resume cleanly (273511, 281955).
    There are reports that an `<audio>` element survives where Web Audio doesn't (276016). Design rule:
    **foreground, screen on, wake lock held** for the whole session, and detect interruption and
    restart. **UNVERIFIED** whether routing Web Audio through a
    `MediaStreamAudioDestinationNode` into an `<audio>` element survives screen lock on current iOS
    (suggested in WebKit 261554). This would also be a candidate fix for the ringer switch. It is worth a
    device experiment, but it adds another resampling/processing hop that might filter 20 kHz.
  - **Android Chrome:** an audible-playing tab is generally exempt from aggressive background
    throttling and Web Audio keeps playing with the screen off (**UNVERIFIED** on current Chrome;
    OEM battery savers vary). Timers are still throttled, which is why we schedule a minute ahead.
  - The UX should say "Keep this screen open, hold the phone's speaker against the watch,
    volume at max."
- Watchdog: every 1 s (rAF/setInterval), check `ctx.state === 'running'` and that `currentTime`
  advanced. On failure, stop, show "Tap to resume", and on the tap resume plus re-anchor at the next
  minute.

## 6. Level, clipping, safety

- High level is a peak of 0.999 (just under full scale); low is 0.14125 (−17 dB). Do not sum
  anything else into the destination while transmitting. Never exceed ±1.0: browsers hard-clip at
  the destination, which creates aliased audible products. Edge ramps of 1–2 ms remove clicks.
- Offer a toggle for **low = 0 (on-off keying)** as an experiment. Some receivers may lock more
  easily with deeper modulation when coupling is weak. Real WWVB and timestation use −17 dB, so that is the default.
- Volume: the OS volume must be at max, and the page can't set it. Show a reminder.
- **Hearing hazard:** a full-scale 20 kHz tone at max speaker volume can be harmful even though it is
  barely audible (timestation's README carries a bold warning). Pets hear it. Put a warning in
  the UI and never default to the earpiece.
- **Audible debug mode:** the same keying on a 1 kHz carrier, so the user or developer can hear
  the 0.2/0.5/0.8 s pattern and compare second ticks against a reference clock. Timestation has
  an equivalent "audible" setting (`TSIG_WAVEFORM_AUDIBLE_FREQ 1000`).

## 7. Open risks (ranked)

1. **Emission is hardware-dependent.** Whether a given phone's analog chain produces enough 60 kHz
   near-field is unknowable in software. This needs real watch tests on the target phone(s), and the
   quantize on/off and OOK toggles exist for this.
2. **iOS Safari fragility:** ringer switch, `interrupted` state, home-screen-app oddities, and
   timestation's history of iOS breakage. Test on a real iPhone first.
3. Bluetooth and some USB-C dongles will not work, so detect high `outputLatency` and warn.
4. Wake lock fails in iOS home-screen apps before 18.4, and is released on hide.
5. Blob-URL AudioWorklet on Safari is unverified (avoided by the recommendation).
6. `getOutputTimestamp` correctness on older iOS (2021 report); sanity-check and fall back.
7. Safety: high-amplitude near-ultrasonic output.

## Sources
- Timestation repo (README, `src/wasm/waveform.h`, `src/wasm/timesignal.c`,
  `src/wasm/timesignal.h`, `src/shared/radiotimesignal.ts`): https://github.com/kangtastic/timestation
- HN discussion with field reports: https://hn.nuxt.dev/item/46786183
- Hackaday coverage: https://hackaday.com/2024/01/14/simulating-a-time-keeping-radio-signal
- Web Multiband Simulator (similar browser approach): https://chuanjin-su.github.io/web-multiband
- time-nuts post: https://febo.com/pipermail/time-nuts_lists.febo.com/2022-January/104880.html
- MDN getOutputTimestamp: https://developer.mozilla.org/en-US/docs/Web/API/AudioContext/getOutputTimestamp
- MDN outputLatency: https://developer.mozilla.org/docs/Web/API/AudioContext/outputLatency
- web.dev audio output latency: https://web.dev/articles/audio-output-latency
- caniuse outputLatency / getOutputTimestamp / addModule / wake-lock:
  https://caniuse.com/mdn-api_audiocontext_outputlatency , https://caniuse.com/mdn-api_audiocontext_getoutputtimestamp ,
  https://caniuse.com/mdn-api_worklet_addmodule , https://caniuse.com/wake-lock
- Apple forum, iOS getOutputTimestamp scaling bug: https://developer.apple.com/forums/thread/696356
- WebKit BT clock-rate bug: https://bugs.webkit.org/show_bug.cgi?id=215591
- Audio Session API: https://w3c.github.io/audio-session/ ,
  https://developer.mozilla.org/docs/Web/API/AudioSession/type ; MDN BCD (AudioSession: Safari/iOS 16.4, Chrome no)
  https://github.com/mdn/browser-compat-data/blob/main/api/AudioSession.json
- WebKit audio-session and background bugs: https://bugs.webkit.org/show_bug.cgi?id=261554 , 264473, 251532, 237322
- WebKit interrupted/resume bugs: https://bugs.webkit.org/show_bug.cgi?id=217606 , 273511, 276016, 263627, 281955, 291892
- iOS unmute trick write-up: https://portfolio-2024-b6r.pages.dev/blog/web-audio-ios-unmute
- Wake lock: Safari 18.4 notes https://developer.apple.com/documentation/safari-release-notes/safari-18_4-release-notes ,
  https://bugs.webkit.org/show_bug.cgi?id=254545 , MDN BCD WakeLock.json
- Worklet data-URL bug: https://bugs.webkit.org/show_bug.cgi?id=217059 ; Blob worklet gist:
  https://gist.github.com/lukaslihotzki/b50ccb61ff3a44b48fc4d5ed7e54303f
