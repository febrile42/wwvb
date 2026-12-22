# Time source for a browser WWVB emulator on Cloudflare

Goal: get UTC into the page accurate to roughly tens of ms (WWVB frame bits are
200/500/800 ms pulses that start on the UTC second; a watch tolerates some offset but
we want the second edge right to well under 100 ms). Browsers cannot speak NTP/UDP, so
everything is HTTP(S) round trips. Researched 2026-12-19; live probes made from
the US.

## TL;DR

- `/cdn-cgi/trace` exists on every Cloudflare-proxied hostname tested, including
  `*.pages.dev`, `workers.dev`, custom domains on Pages and on Workers. It is
  `Access-Control-Allow-Origin: *` and would be same-origin for our own page anyway.
  **But `ts=` is now whole seconds** (always `NNNNNNNNNN.000`, live-verified, 25+
  samples). In mid-2025 it had real ms (community post showing `ts=1752074387.355`).
  The change is undocumented, so it could change again either way. Do not rely on
  its decimal part.
- A tiny Worker returning `Date.now()` gives **ms resolution**. Workers freeze the clock
  during execution and advance it only on I/O, but a handler that does no I/O returns the
  time at which the request arrived. That is exactly the server timestamp an NTP-style
  exchange wants. This is materially better than whole-second sources.
- Public CORS time APIs are unreliable: worldtimeapi.org did not answer the connection,
  and timeapi.io returned 502 after 5.4 s (both live today). time.now answered with
  µs-formatted time and CORS reflection, but it is a third party that no one controls.
  Use one only as an optional fallback.
- The HTTP `Date` header gives 1 s resolution. It can be read **only same-origin**: `Date`
  is not a CORS-safelisted response header, so a cross-origin `fetch()` cannot read it
  unless the server sends `Access-Control-Expose-Headers: Date`.
- Whole-second sources (trace `ts`, `Date`) can still give tens-of-ms accuracy
  through **second-edge detection** (see below). It costs many requests and several
  seconds. This is the fallback that a pure static single-file deployment can use.

**Recommendation:** ship a single HTML file served as static assets **plus a ~10-line
Worker route** (`/api/time`) in the same Workers project (same origin, so no CORS). Fall
back to same-origin `/cdn-cgi/trace` edge detection if the Worker route fails, and then
to the uncorrected device clock with a visible warning. A static file alone works, but it
needs about 5-10 s of edge-detection probing to reach about ±(RTT/2 + jitter). With the
Worker, the same accuracy comes in about 1 s from 8 samples.

## (a) `/cdn-cgi/trace`

Live results 2026-12-19 ~17:55 UTC (`curl -D -`, with an `Origin:` header):

| URL | status | ACAO | ts |
|---|---|---|---|
| https://www.cloudflare.com/cdn-cgi/trace | 200 | `*` | `1797702907.000` |
| https://developers.cloudflare.com/cdn-cgi/trace | 200 | `*` | `.000` |
| https://react.pages.dev/cdn-cgi/trace (Pages) | 200 | `*` | `.000` |
| https://pages.dev/cdn-cgi/trace | 200 | `*` | `.000` |
| https://workers.dev/cdn-cgi/trace | 200 | `*` | `.000` |
| https://1.1.1.1/cdn-cgi/trace | 200 | `*` | `.000` |
| custom domain on a Worker | 200 | — | `.000` |
| custom domain on Pages/Worker | 200 | — | `.000` |
| https://blog.cloudflare.com/cdn-cgi/trace | 200 | `https://dash.cloudflare.com` | `.000` |

- Takeaway: it is served by the edge before any Pages/Worker code, on any proxied
  hostname. Because our page is served from the same host, the request is same-origin
  and CORS is irrelevant. ACAO is normally `*`, but blog.cloudflare.com shows that a zone
  can override it.
- Repeated sampling (15 requests ~70 ms apart) gave only integer ts values that ticked
  over at the second boundary. The `.000` is formatting, not precision.
- Historic ms precision: https://www.answeroverflow.com/m/1392443065742004348 (2025
  output `ts=1752074387.355`). I found no changelog entry for the change. Treat ts as
  1 s resolution, but parse the fraction anyway: if it is ever non-zero, use it directly.
- The body is `text/plain` key=value lines. Pass `cache: "no-store"` and a cache-busting
  query string (`/cdn-cgi/trace?r=<rand>`). The edge answers it directly, so the RTT is
  short (same PoP as the page).
- Workers and Pages free plan: `/cdn-cgi/trace` is not a Worker invocation and costs
  nothing.

## (b) Tiny Worker returning `Date.now()`

Docs:
- https://developers.cloudflare.com/workers/reference/security-model/ — "`Date.now()`
  returns the time of the last I/O. It does not advance during code execution." "No other
  timers are provided." (This was a timing side-channel mitigation from 2017. It is not
  noise or coarsening. The value has ms granularity.)
- https://developers.cloudflare.com/workers/runtime-apis/performance/ — `performance.now()`
  and `Date.now()` "only advance or increment after I/O occurs". `timeOrigin` is 0 in
  Workers.

Implications:
- The request's arrival is the "last I/O", so `Date.now()` in a handler that does no I/O
  equals the request-receive time at ms resolution. There is no server-side processing
  interval to report, so the response timestamp is effectively t2 = t3 in NTP terms, and
  the midpoint assumption covers it.
- Do not `await` anything before reading the clock. Read `Date.now()` first.
- The clock is not frozen across requests. Each request gets a fresh value.
- Accuracy of the edge clock itself: Cloudflare operates time.cloudflare.com (NTP/NTS,
  Roughtime), and its edge hosts are presumably disciplined to ms or better. I found no
  public SLA for the Workers `Date.now()` accuracy. ASSUMPTION: error ≪ 10 ms. We can
  verify this empirically by comparing against an NTP-synced machine (`chronyc tracking`)
  with the same algorithm.

Suggested Worker (static assets + one route, same project, same origin):

```js
export default {
  async fetch(req, env) {
    const now = Date.now();               // read before any await
    const url = new URL(req.url);
    if (url.pathname === "/api/time") {
      return new Response(JSON.stringify({ t: now }), {
        headers: { "content-type": "application/json",
                   "cache-control": "no-store" } });
    }
    return env.ASSETS.fetch(req);         // or use run_worker_first only for /api/*
  }
};
```

With Workers static assets, set `assets.run_worker_first = ["/api/*"]` (or just route
everything through the Worker). Asset requests stay free and do not count as Worker
invocations. The free plan allows 100k Worker requests/day, and 8-16 per sync is
negligible. Pages Functions (`functions/api/time.js`) is equivalent if the project stays
on Pages.

## (c) Public CORS time APIs (live 2026-12-19)

| API | result |
|---|---|
| worldtimeapi.org `/api/timezone/Etc/UTC` | connection failed (HTTP 000, 0.18 s). It has a long history of outages and rate-limiting. |
| timeapi.io `/api/time/current/zone?timeZone=UTC` | 502 Bad Gateway after 5.4 s |
| time.now `/developer/api/timezone/Etc/UTC` | 200 in 0.22 s, reflects the Origin as ACAO, `utc_datetime` with µs digits, `unixtime` |

Verdict: a third-party service has no SLA, can rate-limit or disappear, sends the user's
IP to a third party, and its own clock discipline is unknown. At most, use one as an
opt-in last resort. The Worker endpoint is strictly better and costs nothing.

## (d) HTTP `Date` header

- RFC 9110 §6.6.1: second resolution.
- Cross-origin: `Date` is not in the CORS-safelisted response headers (Cache-Control,
  Content-Language, Content-Length, Content-Type, Expires, Last-Modified, Pragma), so
  `res.headers.get("date")` returns null cross-origin unless the server exposes it.
  Same-origin (a HEAD of our own page with `cache: "no-store"`) works.
- Cached responses carry a stale Date. Always use no-store plus a cache-busting query.
- Usable only with edge detection, exactly like trace `ts`. Trace is preferable
  because it is guaranteed uncached and answered directly at the edge.

## Algorithm

Monotonic base: `mono() = performance.timeOrigin + performance.now()`. Do not use
`Date.now()`, because the device wall clock can step (NTP, the user, carrier time) during
a session. Keep everything in the `mono` timebase and store a single
`offset = serverUTC − mono`. Displayed and emitted UTC = `mono() + offset`.
(`timeOrigin + now()` is itself epoch-like but not corrected. It is just a stable
anchor.) Note that `performance.now()` may be clamped to 100 µs, or to 5 µs when
cross-origin isolated (https://w3c.github.io/hr-time/#clock-resolution). That is
irrelevant at our scale. Also note that `performance.now()` can pause while the device is
asleep on some platforms, so re-sync after `visibilitychange`.

### A. ms-resolution source (Worker)
1. Do 1 warm-up request (TLS/H2 connection reuse) and discard it.
2. Take N = 8 samples (16 if the spread is bad), spaced 50-100 ms apart. For each:
   `t0 = mono(); r = await fetch('/api/time?'+rand, {cache:'no-store'}); t1 = mono();`
   `rtt = t1 − t0; off = r.t − (t0 + t1)/2`.
3. Choose the minimum-RTT sample (the NTP clock-filter idea: the least queuing gives
   the least asymmetry). Optionally average the offsets of the samples within
   min-RTT + 5 ms.
4. Uncertainty bound = `minRTT/2` (the worst case if all the delay were on one leg) +
   0.5 ms server resolution. Typical 4G/5G RTTs of 30-80 ms give ±15-40 ms. Wi-Fi to a
   nearby PoP gives about ±5-15 ms.
5. Re-sync every few minutes while transmitting and on `visibilitychange`. Track drift
   (offset change ÷ elapsed time) if the sessions are long.

### B. 1 s-resolution source (trace `ts` or same-origin `Date`): edge detection
A response with ts = S means that server time was in [S, S+1) at some instant in
[t0, t1] (mono). That implies offset ∈ [S − t1, S + 1 − t0). Intersect these intervals
across samples (Marzullo-style) to get [lo, hi], estimate = (lo+hi)/2, and uncertainty =
(hi−lo)/2.
1. Coarse step: 2-3 samples give offset to about ±0.5 s.
2. Fine step: schedule each next request so that its expected arrival lands near the
   predicted second boundary (`send at boundary − rtt/2`), then bisect: whether the
   reply shows S or S+1 cuts the interval. Each sample can tighten the bound to about
   RTT/2 plus jitter. Since there is one boundary per second, about 6-10 s of probing
   gets close to the RTT/2 limit. Running several staggered requests per second
   speeds it up.
3. Interval intersection is robust to the midpoint assumption. If the intersection ever
   comes out empty (asymmetric route, clock step), discard the oldest samples and
   restart.

### UX for uncertainty
Show "Synced ±23 ms via cloudflare edge (8 samples, best RTT 46 ms)". If there is no
source, show "Using device clock (unverified)" with the device's offset if known. Show
amber above ±100 ms and red if unsynced. Also show the device-vs-server difference
(`offset` vs `Date.now() − mono()`). That tells the user whether their phone clock was
already right, and the phone usually is, via carrier/NITZ or NTP.

## Conclusion

- A **single HTML file alone** is viable. Same-origin `/cdn-cgi/trace` exists on Pages,
  Workers and custom domains. With edge detection it reaches about ±(RTT/2 + jitter),
  but it needs several seconds of probing and depends on undocumented behaviour of
  `/cdn-cgi/trace`, which already changed once.
- A **Worker endpoint is materially better**: it has ms resolution, converges in about
  1 s, has a documented clock semantics we control, is same-origin, and is free. The
  deliverable can stay a single HTML file. The Worker is a separate ~10-line script in
  the same deploy. Implement both, with the Worker first and trace edge detection as
  fallback.
- Note for the real acceptance test: the phone's own clock is already NTP or carrier
  synced to within tens of ms most of the time. Network correction is a safety net.
  Audio output latency (`AudioContext.outputLatency`/`baseLatency`, Bluetooth!) is
  likely a bigger error term than the time source, and it is out of scope here.

## Open risks
1. Accuracy of the Workers edge clock is assumed, not documented. Verify it against a
   chrony-synced host.
2. The `/cdn-cgi/trace` format and precision are undocumented and changed from ms to
   whole seconds sometime after mid-2025. A zone setting or a future change could
   alter the CORS header or the path.
3. In the "no public signal" use case (remote area), the phone may have **no
   internet**. Then only the device clock is available (GPS-derived time on some phones,
   or the last NITZ). The app must sync while online and keep working offline, showing
   the time since the last sync and an estimated drift.
4. Asymmetric mobile routes break the RTT/2 assumption. The bound is honest (±RTT/2) but
   the estimate can be biased by up to that much.
5. Background tabs throttle timers and fetches. Probe only while the page is visible.

## Sources
- https://developers.cloudflare.com/workers/reference/security-model/
- https://developers.cloudflare.com/workers/runtime-apis/performance/
- https://developers.cloudflare.com/workers/static-assets/ (run_worker_first, free asset requests)
- https://www.answeroverflow.com/m/1392443065742004348 (2025 trace output with ms ts)
- https://fetch.spec.whatwg.org/#cors-safelisted-response-header-name
- https://www.rfc-editor.org/rfc/rfc9110#section-6.6.1
- https://w3c.github.io/hr-time/
- RFC 5905 (NTPv4) clock filter / min-delay selection: https://www.rfc-editor.org/rfc/rfc5905
- Live curl probes 2026-12-19 (results tabulated above)
