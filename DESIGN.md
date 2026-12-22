# WWVB Emulator — binding design (2026-12-19)

Goal and acceptance test: a phone placed beside a radio-controlled watch (tested with a
**Citizen** radio-controlled watch) makes it sync in a place with no real WWVB signal. Research notes, with sources,
are in `research/`. `research/critic.md` resolves the conflicts between them. Where that file and
this one disagree, **this file wins**.

## Decisions (settled; do not reopen)

1. **Packaging:** one Cloudflare Workers project on the free tier, with three parts:
   - `public/index.html`: all UI, CSS and JS inline. No external requests, fonts or CDNs.
   - `public/sw.js`: a small service worker that caches the app shell for offline use. `/time` is never cached.
   - `src/worker.js`: serves `GET /time` and hands everything else to static assets.
   - Plus `wrangler.jsonc`, a `manifest.webmanifest` and an inline SVG icon.
2. **Encoding:** send true UTC, corrected against the network clock. The watch applies its own
   home-city offset, and its home city must be a US city for it to listen for WWVB. Nothing else is
   offered: no "local time as UTC" and no "match my phone" mode.
3. **DST bits 57/58:** follow the federal US rule, hard-coded: DST runs from the 2nd Sunday in March
   to the 1st Sunday in November.
   - Bit 57 = DST in effect at 24:00 UTC of the current UTC date.
   - Bit 58 = DST in effect at 00:00 UTC of the current UTC date.
   - "In effect on a date" means `start <= date < end` for bit 57 and `start < date <= end` for bit 58,
     as in `research/frame.md` §6 and timestation.
   - Tests check the hard-coded rule against `Intl` for `America/New_York`.
   - The UI shows the device's timezone and DST status for information only.
4. **Frame:** NIST legacy AM code exactly as in `research/frame.md`.
   - Each frame encodes the UTC minute that starts at its second-0 marker.
   - Markers at seconds 0, 9, 19, 29, 39, 49 and 59.
   - Low (reduced-power) lengths: 0.2 s for a 0, 0.5 s for a 1, 0.8 s for a marker.
   - Leap-year bit 55 from the year. Bit 56 = 0. DUT1 sign = `101`, magnitude 0.
   - Unused bits are sent as 0.
   - No phase modulation.
5. **Carrier:** a 20 kHz sine, whose third harmonic is 60 kHz.
   - Use the device's default sample rate, show it in Diagnostics, and allow a hidden `?sr=48000` override.
   - Keying: full amplitude, dropped to -17 dB (×0.14125375) during the low part. A Diagnostics toggle
     switches to full-off keying.
   - Amplitude quantization as in timestation: `scale = sampleRate/3` (16000 at 48 kHz, from timestation source), keep it adjustable; 0 = off.
   - Keep 20 kHz exactly phase-continuous across buffer seams. It has a whole number of cycles per
     second at any whole-number sample rate.
6. **Placement:** use the phone's **built-in speaker** only. The setup reminder tells the user to turn
   Bluetooth off. Do not guess the output device from latency: an Android phone's built-in speaker can report
   ~310 ms with latencyHint 'playback', as high as Bluetooth. Latency is compensated and shown in
   Diagnostics. The on-screen guidance is:
   max volume, watch right beside the speaker (a few cm, speaker facing it; on a desk is fine,
   touching works too), start a manual receive on the watch, and wait 3–10 min.
7. **Audio engine:** pre-rendered 1-second AudioBuffers started at exact audio-clock times
   (`research/audio.md` Option B), mapped to corrected UTC.
   - Map the audio clock with `getOutputTimestamp()` as the primary path; its `contextTime` is the frame
     being heard now, so it already includes output latency (add nothing). Fallback only: `currentTime`
     plus `outputLatency`, else plus `baseLatency`.
   - Re-anchor every minute so drift is corrected.
   - Never leave silence. After Start, play unkeyed full carrier for a short settle (and until the 0.3 s
     fade-in has finished), then key from the next whole UTC second with the current minute's frame from
     that second on, as a watch hears the real station mid-minute; full frames follow. If any span is
     missed, fill it with carrier and flag that minute.
   - Use a Wake Lock while running. Set `navigator.audioSession.type='playback'` where available, so iOS
     plays through the silent switch.
   - The AudioContext is created inside the user's gesture.
8. **Time source**, in order of preference:
   1. Worker `/time`, NTP-style: 8 samples, keep the one with the lowest round trip, offset from the
      midpoint, uncertainty ± half the round trip.
   2. Fallback: second-boundary detection on same-origin `/cdn-cgi/trace` `ts=`.
   3. Fallback: the device clock.
   - If a re-check fails after a good sync in this page, keep that offset (it is against the monotonic clock) and show its age; never step the time base mid-transmission.
   - Keep the last offset and its timestamp in localStorage. Show the source, the offset and the ±
     uncertainty, plus how long ago the clock was last verified.
   - Re-sync quietly every 10 min while running and online.
9. **UX:** a single screen that fits 390x844 without scrolling, idle and transmitting (v2 "Instrument", approved 2026-12-19).
   - Header: the WWVB wordmark and a Light / Dark / Auto switch (44 px targets), stored in localStorage and defaulting to system.
   - The UTC time is the hero, in monospaced numerals, labelled "UTC · sent to the watch", with a local time line
     (local time with seconds, zone abbreviation, local date) under it.
   - Centre: a ~280 px round **Start / Stop** control ringed by 60 ticks, one per second of the real current frame.
     Marker seconds (0, 9, 19, 29, 39, 49, 59) are longer. While keying, ticks for seconds already sent this minute are
     filled in the single teal accent (the first minute from the second keying joined it) and the current second is
     highlighted; idle and lead-in leave the ring neutral. Caption: "this minute's time code". While transmitting, the
     elapsed time since keying began shows inside the circle as e.g. "4 min 12 s" (not mm:ss). The Stop ring meets 3:1.
   - A status line, e.g. "Sending · minute 4 of ~10" (whole minutes since keying began, 1-based). Only the phase word
     is a live region.
   - A sync status chip (a 44 px button; tap = sync again), e.g. "Synced ±18 ms · NTP via Cloudflare".
   - One reminder line: idle "US home city · volume max · Bluetooth off"; transmitting "Watch beside the speaker ·
     start a manual receive · ~10 min". The watch goes beside the speaker, never on the screen.
   - Two quiet footer links, "How it works" and "Diagnostics", open and scroll to the how-to card and the Diagnostics
     drawer below the first screen.
   - A Diagnostics drawer: sample rate, output latency, keying depth, carrier frequency, a 1 kHz
     audible-debug toggle, time zone and DST status, and a 60-bit dump.
   - Accessible: proper labels, follows `prefers-reduced-motion`, visible focus states, AA contrast.
   - Calm, minimal and typographic: a warm-grey palette (a tuned dark palette, not an inversion) with one teal accent,
     a system font stack, no gradients.
10. **Testability:** the HTML exposes `window.WWVB` with:
    - `encodeMinute(utcMs) -> {bits:int[60], widths:number[60]}`, where widths are the low duration in seconds;
    - `dstBits(utcMs)`;
    - `renderSecond(...)`;
    - a pure `renderMinuteSamples(utcMs, sampleRate)` so `OfflineAudioContext` and Node tests can render
      and demodulate the samples.
