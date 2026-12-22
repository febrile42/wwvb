# WWVB Emulator

Sync a radio-controlled watch from a phone's speaker in places where the real WWVB 60 kHz
signal does not reach.

**Live:** https://wwvb.joshgister.com — tested end to end with a Citizen radio-controlled watch and an Android phone
(sync took about 10 minutes, which is normal for these watches).

The page plays a 20 kHz tone. Its third harmonic is 60 kHz, and it is keyed with the NIST
WWVB legacy AM time code: true UTC, with the US DST bits 57/58. The phone's clock is checked
against Cloudflare's time and corrected NTP-style. A service worker keeps the app usable
offline once it has been loaded.

## Use

1. Set the watch's home city to a US city. Watches only listen for WWVB with a US home city.
2. Disconnect Bluetooth and headphones, and turn the phone to maximum volume.
3. Tap **Start** and put the watch right beside the phone's speaker: a few cm away, speaker
   facing it. On a desk is fine; touching works too.
4. Start a manual receive on the watch, keep the screen on, and wait 3–10 minutes.

## Layout

- `public/index.html`: the whole app, inline. `window.WWVB` exposes the encoder for testing.
- `public/sw.js`: offline cache. The `/time` route is never cached.
- `src/worker.js`: `GET /time` returns `{t}` in ms. Every other path is served from static assets.
- `DESIGN.md`: binding design decisions. `research/`: notes with sources.

## Develop

```
npm test          # node --test tests/*.test.mjs (Playwright + Chromium needed for browser tests)
npm run dev       # wrangler dev
```

Setup on a fresh clone: `npm install && npx playwright install chromium` (Node 20 or later).
The browser tests find Playwright as the project's devDependency first; to use an existing
install instead, point `NODE_PATH` at the `node_modules` directory that contains it, or set
`WWVB_PLAYWRIGHT` to the playwright package directory itself. `WWVB_CHROMIUM` overrides the
Chromium executable.

`wrangler.jsonc` binds this deployment's custom domain. To deploy your own copy, remove or
replace its `routes` line first.

## Credits

The approach (a 20 kHz tone whose third harmonic reaches the watch, -17 dB keying, and
post-gain amplitude quantization at sample rate ÷ 3) follows
[timestation](https://github.com/kangtastic/timestation) (MIT), which credits the
quantization idea to Luxferre's JJY.js (ISC). No code was copied; the encoder here was
written from the NIST WWVB documentation (SP 432, SP 250-67, and the 2013 enhanced-format
spec). Research notes with sources are in `research/`.

## License

MIT. See `LICENSE`.
