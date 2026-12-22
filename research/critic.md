# Completeness critique of the WWVB-emulator research (carrier, frame, timesrc, policy, audio)

Critique, 2026-12-19. I read all five notes in full. I re-checked the three claims that carry
the most weight against primary sources: the meaning of DST bits 57/58, the frame/minute
convention, and the carrier approach (20 kHz sub-harmonic, quantization, -17 dB). The verdict
column says which claims I checked myself.

## 0. Bottom line

The research is consistent on the things that decide whether a watch syncs: the bit map, the
DST semantics, sending UTC, the 20 kHz third-harmonic approach and -17 dB keying. I found
**no contradiction that would produce a wrong frame**. The open problems are:

1. Three design disagreements between notes that need one binding decision each (§2).
2. Two gaps that bear directly on the acceptance test: **offline operation** and a
   **diagnostic plan for when the watch does not sync** (§3).
3. One code bug in the audio sketch: a late second is skipped, which leaves a gap with no
   carrier (§2.4).

## 1. What I verified myself

| # | Claim | Notes making it | Verdict | Evidence |
|---|---|---|---|---|
| V1 | Bit 57 changes at 00:00 UTC on the transition day and bit 58 changes 24 h later. So 57 = DST at 24:00 UTC of the current UTC day, 58 = DST at 00:00 UTC; 10 = begins today, 01 = ends today | frame §6, policy §1 | **CONFIRMED** | NIST SP 432 text quoted verbatim in the time-nuts post: "On the day of a change from ST to DST bit 57 changes from 0 to 1 at 0000 UTC, and bit 58 changes from 0 to 1 exactly 24 hours later" (and the same for DST→ST). https://www.mail-archive.com/time-nuts@febo.com/msg77671.html . Wikipedia: bit 57 "set if DST will be in effect at 24:00 Z, the end of the current UTC day"; bit 58 "set if DST was in effect at 00:00 Z". https://en.wikipedia.org/wiki/WWVB . Independent code check: timestation `src/wasm/datetime.h` `tsig_datetime_is_us_dst()` gives `out_end` (→ bit 57) = `day >= change_day` in March and `day < change_day` in November, and gives the return value (→ bit 58) = `day > change_day` / `day <= change_day`. That is exactly frame.md's `start <= D < end` / `start < D <= end`. Timestation issue #2 ("DST bit for WWVB") closes with the reporter confirming that their WWVB device then set the correct DST. (The NIST PDFs were not text-extracted, so the SP 432 wording is therefore taken via the verbatim quote, and it matches frame.md's quote word for word.) |
| V2 | The frame encodes the UTC minute that **starts** at its Pr marker, not the next minute | frame §3 | **CONFIRMED** | timestation `waveform.h`: the WWVB station has `utc_offset = 0` and `tsig_xmit_wwvb` encodes `datetime` directly. DCF77 and MSF explicitly add `xmit_offset = TSIG_DATETIME_MSECS_MIN` ("time at the next UTC minute"); WWVB does not. This agrees with ENH §4.3 as quoted in frame.md. |
| V3 | Carrier: 20 kHz = 60/3; timestation picks the 3rd sub-harmonic when `target/3 <= 20000`; post-gain quantization with `scale = sampleRate / subharmonic`; WWVB low = 0.14125375 (-17 dB); DUT1 sign `101` for ≥0 | carrier §2.1, audio §0 | **CONFIRMED** in source | Fetched `src/wasm/waveform.h` (main): `tsig_calculate_subharmonic`, `ctx->scale = sample_rate / subharmonic;`, `int lpcm_sample = sample * ctx->gain * ctx->scale;` (C float→int truncates toward zero, so audio.md's `Math.trunc` is the faithful port), `.xmit_low = 0.14125375F /* -17 dB */`, `bits[36] = dut1 >= 0; bits[37] = dut1 < 0; bits[38] = dut1 >= 0;`. The bit map in `tsig_xmit_wwvb` matches frame.md §5 bit for bit (markers 0/9/19/29/39/49/59; reserved bits left 0; LYI from `is_leap(year)` for the whole year). |
| V4 | Frame.md worked example 2026-12-19 17:05 UTC | frame §7 | **CONFIRMED** by hand | Minute 05, hour 17, DOY 353, DUT1 `101`/0000, year 26, LYI 0, LSW 0, DST 00 all decode correctly from the printed bit string. |
| V5 | Real 17 dB depth, 10 dB before 2005 | frame §1, carrier §5 | CONFIRMED (secondary) | Wikipedia: reduced "by 17 dB (to 1.4 kW ERP)"; "before July 12, 2005 ... 10 dB". |

**New fact found while verifying (it bears on timesrc.md):** timestation's network time
(`src/shared/servertimeworker.ts`) does a same-origin `HEAD` to a random path
(`serverTime.<rand>`) and reads the **`Date` header** (1 s resolution), followed by its
"NTP-like" refinement. So the 1-second-resolution edge-detection fallback in timesrc.md §B is
the *exact* method of the one browser emulator with a WWVB success report. It is proven in the
field, not only theoretical. timesrc.md's Worker `/api/time` is an improvement on it, not a
requirement.

**Second new fact:** timestation ships as a **PWA with a Workbox service worker**
(`package.json`: `vite-plugin-pwa`, `workbox-precaching`; `src/shared/sw.ts`). The prior art
treated offline use as a requirement. See gap G1.

## 2. Contradictions between notes (each needs one binding decision)

### 2.1 Forcing the AudioContext sample rate: carrier says "consider 48000", audio says "do not"
- carrier §3: consider `new AudioContext({sampleRate: 48000})`, because 20 kHz sits at the
  ~0.454·fs passband edge of a 44.1 kHz DAC filter. Make it A/B-testable.
- audio §1: **do not** force it, because a browser resampler's anti-alias filter could
  attenuate 20 kHz. Use the hardware rate.
- Both are reasoning, not measurements. Timestation (the one with field success) uses the
  default rate.
- **Proposed rule:** use the default rate. Log `ctx.sampleRate` visibly in a debug panel. Add a
  hidden `?sr=48000` switch for A/B testing on a device that reports 44100. Do not add more
  than that until a real device fails.

### 2.2 How to compute DST bits 57/58: hard-coded US rule (frame) vs `Intl` with `America/New_York` (policy)
- frame §6: hard-code "2nd Sunday of March to 1st Sunday of November" on the UTC date. Do
  **not** use the phone's tzdata.
- policy §4: `dstBits(utc, 'America/New_York')` via `Intl`, i.e. browser tzdata.
- I checked both against the 2026 transitions (Mar 8 → `10`, Nov 1 → `01`, the day after →
  `11` / `00`). **They give the same result today**, because US transitions fall at 06:00-10:00
  UTC and never on a UTC midnight. They differ only if US law changes. Then tzdata follows the
  law once the browser updates, and the hard-coded rule does not.
- **Proposed rule:** hard-code the federal rule in the encoder. It is what timestation does, it
  does not depend on tzdata, and it is what NIST describes. Use policy.md's
  `dstBits(…, 'America/New_York')` only in a unit test as a cross-check oracle. Keep policy.md's
  `offsetMin` and `isDST` for Mode B and for the auto-selection logic. Those genuinely need the
  device zone.

### 2.3 Default keying depth and "both reportedly work"
- carrier TL;DR says the -17 dB (timestation) and full-off (web-multiband) approaches "Both
  reportedly work". But carrier §2.2 itself says "I found no report of its WWVB mode syncing a
  watch". The full-off claim therefore rests on JJY/MSF experience, not on WWVB.
- No contradiction on the decision (default -17 dB with an on-off toggle). The supporting
  sentence is just overstated. Keep the toggle; it is a real diagnostic knob.

### 2.4 Bug in the audio sketch: skipping a late second produces a carrier gap, not a "0"
- audio §4 `scheduleMinute`: `if (when < ctx.currentTime + 0.05) continue;`. A skipped second
  plays **nothing**: no carrier at all for 1 s. A receiver sees a dropout in the middle of a
  frame, which corrupts that frame and may trip its signal-loss logic.
- **Proposed rule:** never start mid-minute. Always begin transmitting at the next minute
  boundary (audio already suggests a countdown). Before that, play a steady **full-carrier
  lead-in** (unkeyed 20 kHz at gain 1.0) so the receiver's AGC can settle. If a re-anchor runs
  late, substitute a continuous carrier for the missed span and mark that minute as bad.
  Never leave silence.
- Related: real WWVB is never silent. Between "Start" and the first :00, send unkeyed carrier.
  Do not start the tone at :00 from silence.

### 2.5 Minor / wording
- audio §1 says that at 44.1 kHz "a 20 kHz tone still fits (Nyquist 22.05 kHz)". That
  understates carrier §3's point that 20 kHz is at the edge of the DAC's interpolation-filter
  passband. Carry carrier's caution forward as risk R3.
- audio §3 fallback "`t + outputLatency (+ baseLatency)`" leaves open whether `baseLatency` is
  double-counted. That is moot if `getOutputTimestamp()` is primary, as audio recommends.
- policy §1 repeats Wikipedia's "leap second was abolished in 2026". That is wrong or at least
  unsupported (CGPM 2022 Res. 4 targets 2035 or earlier). It has no effect: LSW = 0 is
  correct per IERS Bulletin C 72. Do not put that phrase in UI or docs.
- carrier §5 cites "web-multiband claims ~±100 ms is fine". I did not verify this, and the
  design does not depend on it.

## 3. Gaps that matter for the acceptance test ("sync a watch where there is no public signal")

### G1. Offline operation is named as a risk in three notes but designed in none
- carrier risk 5 and timesrc risk 3 both say "no WWVB" may also mean "no internet", but no
  note says how the page loads and runs offline.
- Hard constraint (Service Worker spec): a service
  worker must be registered from a **same-origin script URL**. Blob and data URLs are not
  allowed, so a literally single-file deliverable cannot be offline-capable by itself.
  Timestation solved this with a Workbox SW (verified above).
- Options: (a) `index.html` plus a tiny `sw.js` that caches the page (and, with the Worker,
  the `/api/time` route stays network-only). (b) Accept "works offline only if the tab or
  browser cache still has it" and say so. (c) A downloadable HTML file opened from `file://`.
  Wake Lock and AudioWorklet need a secure context, and iOS `file://` behaviour is
  untested. Not recommended.
- **Decision needed:** I recommend (a). "Single self-contained HTML"
  then means "no external dependencies; one HTML plus a 10-line SW plus an optional 10-line
  Worker". This interacts with timesrc's Worker recommendation, which already adds a second
  file.
- Offline time quality: with no network, the only source is the device clock. That is
  usually fine (carrier NITZ or recent NTP), but the UI must show "Device clock, last
  verified N h ago (offset was X ms)". Persist the last offset and its timestamp in
  localStorage.

### G2. No diagnostic plan for "the watch didn't sync"
A failed sync currently cannot be told apart from three causes: (i) the phone emits no usable
60 kHz, (ii) the frame or timing is wrong, (iii) the watch setup is wrong (home city,
DST, manual receive). Needed, in this order:
1. **Hardware control first:** before debugging our code, run timestation.pages.dev (WWVB, max
   volume, speaker 1-5 cm from the watch) on the *same phone and watch*. If that fails, the
   phone/watch pair is the problem and no code of ours fixes it. Try another phone, iPad, or
   wired earbuds next to the watch. If it succeeds, our implementation must match it.
2. **Frame correctness offline:** unit-test the encoder against frame.md §7's worked frames
   **and** against a port of timestation's `tsig_xmit_wwvb` over a sweep of dates (all of
   2026-2028, including both DST transition days, Dec 31/Jan 1, Feb 29 2028).
3. **End-to-end keying check without RF:** the audible 1 kHz debug mode (audio §6). Record it
   with a second device's microphone and decode the envelope (a small script) to confirm the
   widths and the second-edge alignment against a reference clock. This tests everything except
   the 60 kHz harmonic.
4. Optional RF check: a hand-wound coil into a 96/192 kHz USB audio interface, or an SDR, to
   see whether a 60 kHz line is present. Only if steps 1-3 leave doubt.

### G3. The target watch model is unknown
Several conclusions depend on the brand and module: whether AUTO DST follows the bits or an
internal table (policy risk 1), the manual-receive procedure, which home cities receive WWVB,
and whether the module accepts a weak signal. **Get the exact watch model (Casio
module number from the caseback)** and put the module-specific receive steps in the UI copy
or the FAQ.

### G4. Smaller missing items
- **Carrier lead-in and AGC:** see §2.4. Nothing in the notes covers what the receiver hears
  before the first frame.
- **Phone speaker DSP:** "smart amp" speaker-protection and EQ chains on modern phones may
  low-pass or limit near 20 kHz. All notes treat this as "hardware-dependent", which is
  right, but the UI's failure copy should suggest wired earbuds held against the watch as the
  second path. Two native-app reviewers found earbuds better.
- **Re-anchor seam:** audio re-anchors at second 0, whose falling edge *is* the on-time minute
  mark, the single most important edge. A few ms of correction there is fine. A correction
  larger than ~20 ms should be applied gradually across several minutes rather than as one
  jump, or the watch may reject one frame as inconsistent. This is a minor tuning matter.
- **Mode B correctness reminder** (verified reasoning): policy's shifted-instant formula is
  correct, and timestation issue #2 shows the real cost of that approach. A user who used an
  offset as a DST workaround got wrong world-time/UTC on the watch. policy.md already says
  this; keep that warning prominent, and default US users to Mode A.
- **Watch must be in manual receive mode** at the moment the countdown hits :00. The UX should
  say "start receive on the watch, then press Start" or the reverse. Either works, since
  receive windows are several minutes long, but say it.
- **Legal/safety:** covered adequately (hearing warning, no external antennas).

## 4. Ranked open risks (consolidated)

| Rank | Risk | Mitigation already planned? |
|---|---|---|
| R1 | Phone/watch pair does not couple at 60 kHz at all (hardware) | Partly. Add the G2 step-1 control test with timestation **before** building |
| R2 | iOS Safari: ringer switch, `interrupted` state, suspension, home-screen app | Yes (audio §2, §5). Test on a real iPhone early |
| R3 | 44.1 kHz route attenuates 20 kHz (DAC filter edge) | Partly. Debug readout plus a hidden `?sr=48000` switch (§2.1) |
| R4 | Offline / no-network use undesigned | **No.** See G1 |
| R5 | Watch AUTO DST uses an internal table rather than the bits | Mode A is correct either way for US zones; Mode B requires STD. Confirm on the physical watch |
| R6 | Silence gaps from late scheduling | **No.** Fix per §2.4 |
| R7 | Quantization trick is folklore | Toggle (already planned) |
| R8 | Workers `Date.now()` edge-clock accuracy undocumented | Validate vs a chrony host. The `Date`-header fallback is proven by timestation |

## 5. Sources consulted in this pass
- https://github.com/kangtastic/timestation : `src/wasm/waveform.h`, `src/wasm/datetime.h`,
  `src/shared/servertimeworker.ts`, `package.json`, repo tree (raw.githubusercontent.com, fetched 2026-12-19)
- https://github.com/kangtastic/timestation/issues/2 and its comment (GitHub API)
- https://www.mail-archive.com/time-nuts@febo.com/msg77671.html (verbatim NIST SP 432 DST text)
- https://en.wikipedia.org/wiki/WWVB (bits 57/58 definitions, 17 dB, leap-second footnote)
- https://tf.nist.gov/general/pdf/1383.pdf and https://tf.nist.gov/general/pdf/2422.pdf. I
  fetched both, but could not text-extract them, so their claims rest on the
  quotes above.
