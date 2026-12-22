# Time and DST policy: what to encode so the watch shows the right local time

Research date: 2026-12-19. Scope: which time and which DST, leap-second and DUT1 bits the
emulator should send, how watches pick a station and apply DST, and the app modes and UX copy
that follow from that.

## 1. What WWVB itself carries (primary/secondary sources)

- WWVB broadcasts **UTC**. Clocks convert to local time using the time zone the user set.
  NIST: "The time broadcast by WWVB is Coordinated Universal Time (UTC)." Clocks apply a
  correction "based on the time zone setting that you supplied".
  https://www.nist.gov/pml/time-and-frequency-division/radio-stations/wwvb/help-wwvb-radio-controlled-clocks
- **DST bits 57/58** (from Wikipedia's WWVB article, which follows NIST's format docs; the NIST
  format page itself renders only as an image, and the NIST PDF that has the text could not be
  converted here, so the bit semantics below are cross-checked with a time-nuts post quoting the NIST text):
  - 00 = DST not in effect, 10 = DST begins today, 11 = DST in effect, 01 = DST ends today.
  - "The bits are updated daily during the minute starting at 00:00 UTC." Bit 57 changes at
    the start of the UTC day on which DST begins or ends. Bit 58 changes 24 h later.
  - Equivalent definition: **bit 57 = DST in effect at 24:00 UTC today (end of the UTC day);
    bit 58 = DST in effect at 00:00 UTC today (start of the UTC day).**
  - "It is up to the receiving clock to apply the change at the next 02:00 local time if it
    notices the bits differ."
  https://en.wikipedia.org/wiki/WWVB ;
  https://www.mail-archive.com/time-nuts@febo.com/msg77671.html (quotes the NIST definition)
- **NIST SP 960-14** ("WWVB Radio Controlled Clocks: Recommended Practices for Manufacturers
  and Consumers", 2005; https://tf.nist.gov/general/pdf/1976.pdf, text extracted from the PDF
  with zlib) is the primary source on how clocks should use the bits:
  - "RCCs must properly interpret the information in the time code ... and apply the time zone
    settings ... at exactly 2 a.m. local time. Special attention to the DST code is required ...
    as some manufacturers have misinterpreted the code."
  - "Manufacturers might elect to design products that implement the DST rule at the assigned
    time, even if the RCC has been unable to recently read the DST information ... we recommend
    that the DST information in the time code be used whenever possible and that the programmed
    rule only be used for backup or verification." **This confirms that some receivers carry
    internal US DST rules alongside the bits.**
  - "all RCC products must provide the consumer with the option to disable DST so that clocks
    located in those regions remain on ST throughout the year." (The dates it quotes are the
    pre-2007 April/October rule. The document predates the Energy Policy Act of 2005 change.)
- **Bit 55** = leap year. **Bit 56** = leap second warning (set during a month that ends with a
  leap second). Wikipedia now says the bit "is currently unused" and that the leap second was
  abolished in 2026. I could not verify the "abolished in 2026" part. CGPM 2022
  Resolution 4 set the end of leap seconds for 2035 or earlier. For us the result is the same:
  - IERS Bulletin C 72 (6 July 2026): "NO leap second will be introduced at the end of December
    2026." UTC-TAI = -37 s since 2017-01-01. https://hpiers.obspm.fr/iers/bul/bulc/bulletinc.dat
  - **So bit 56 = 0 is correct.** No leap second has been added since 2016-12-31, and none is scheduled.
- **DUT1** (UT1-UTC): sign in bits 36-38 (+ : 36 and 38 set; - : 37 set), magnitude in bits
  40-43 (0.8/0.4/0.2/0.1 s). Consumer watches ignore it. **Send +0.0 (bits 36 = 1, 37 = 0, 38 = 1,
  40-43 = 0), or all zero.** Either is harmless. Using +0.0 keeps the sign field well formed.
  Note: bits 50-53 are the year units digit, **not** DUT1. (Wikipedia, above.)
- The PM (phase) code added in 2012 has its own DST and advance-notice fields. Consumer watches
  (Casio, Citizen, Seiko) decode the legacy AM code, so only the AM bits matter here.

## 2. How watches choose a station and apply DST

### Casio (Wave Ceptor, G-Shock / Oceanus Multiband 6)
- **The station is chosen by Home City.** Casio's "Time Signal Cities" table (module 5470):
  WWVB: NYC (-5), CHI (-6), DEN (-7), LAX (-8), ANC (-9), HNL (-10). MSF/DCF77: LON, PAR, ATH.
  JJY: TYO. BPC: HKG. **UTC and other cities are not in the list.**
  https://support.casio.com/global/en/wat/manual/5470_en/YLGNSYiidjrivf.html
- "Time signal reception will not be possible if your Home City setting is not correct", and
  you must select a city that "supports time signal reception".
  https://support.casio.com/global/en/wat/manual/5470_en/YLGNSYncmfhkpn.html ;
  https://support.casio.com/global/en/wat/manual/5756_en/UQIDSYbslrvlxi.html
- **Result: a Casio listens for WWVB only when its Home City is one of the US cities.** Set it
  to LON and it listens for MSF/DCF77. Set it to UTC or a non-signal city and it does not receive
  at all. So the common trick "set the watch to UTC and encode local time as UTC" **does not
  work on Casio with a WWVB signal.**
- DST: three settings, AUTO / DST (ON) / STD (OFF). Factory default is AUTO. Older modules
  (e.g. 3159) say AUTO switches between standard and summer time based on the received signal.
  https://www.manualsdir.com/manuals/72115/casio-3159.html?page=5 . Newer modules have a
  "Summer Time Table" and warn that DST is wrong "when the summer time start date and time, end
  date and time, or other rules are changed by authorities". This suggests that some newer
  modules use **internal rules** for AUTO, possibly together with the signal bits. "AUTO is valid only
  when the Home City is in an area where a time signal can be received."
  https://support.casio.com/global/en/wat/manual/3459_en/VPCVSYtgnsqmnp.html
  *(Evidence strength: the 3159 "AUTO follows signal" claim comes from a search-result summary
  of that manual, not a fetched page. The newer-module statements were fetched directly.)*
  **Open risk:** we cannot be sure an AUTO-mode Casio obeys our bits 57/58 rather than its own US
  rule table. Modes that need a fixed offset must tell the user to set DST to **STD/OFF**,
  not AUTO.

### Citizen (Eco-Drive Atomic / Radio-Controlled)
- Reception follows the selected city/region. Citizen U60 lists the cities whose automatic
  summer time follows the US signal: Anchorage, Los Angeles, Vancouver, Denver, Chicago, Mexico
  City, New York, Montreal. **The watch switches DST automatically "in all the time zone areas
  except for UTC"**, using the summer-time info in the signal.
  https://www.citizenwatch-global.com/support/html/en/u60/summertime_03_u60.html
- Same result as Casio: a US city is needed to receive WWVB. Citizen does follow the signal's DST
  bits in AUTO. A manual ON/OFF setting also exists.

### Seiko (Radio Wave Control, 7B/8B calibres)
- "The transmitting station from which to receive radio signals is changed by selecting the time
  zone." Outside a station's zones the watch does not receive. DST in these manuals is a manual
  +1 h setting. https://seikowatches.com/instructions/html/SEIKO_7B75_EN/CWVVSYwdudetsd ;
  https://www.seikowatches.com/instructions/html/SEIKO_7B62_7B72_EN/BONDSYmfdsbfps
  *(Evidence strength: Seiko claims come from search-result summaries of these manual pages,
  not fetched pages. Some Seiko calibres may have auto DST. Treat this as indicative only.)*
- Same result: the watch must be set to a US time zone to receive WWVB.

### Wall/desk clocks (La Crosse etc.)
- Some let you pick any zone, some only 4 US zones. NIST advises turning DST off in AZ/HI.
  (NIST help page above.)

### Existing phone emulators
- Clock Wave (iOS) has an option to "select the watch/clock timezone manually in app settings",
  and "options for using Japan and Germany domestic clocks in other regions". That means it encodes
  time so that a watch set to a fixed home zone shows the phone's local time. *This is my inference;
  the listing does not describe the encoding.* It matches the "shifted time" approach in Mode B below.
  https://apps.apple.com/us/app/clock-wave/id1073576068?l=en
- μWWVB (GPS-based stand) encodes real UTC and hard-codes US DST rules (2nd Sunday of March /
  1st Sunday of November). https://anishathalye.com/micro-wwvb/

## 3. Recommended modes

The governing fact: **to receive a WWVB signal at all, the watch's home city must be a US (North
American) city.** So "anywhere in the world" support must work *through* a US home city.

### Mode A: "Real WWVB" (default when the device's time zone is in North America)
- Encode **true UTC** (NTP-corrected).
- Bits 57/58: what real WWVB sends, i.e. the **US rule**. Implement it as `dstBits(utc,
  'America/New_York')` (§4). Do **not** derive the bits from the device zone. Real WWVB sends US-rule bits
  even to Arizona and Hawaii, and those users set their watch to STD (NIST SP 960-14). If the
  device zone were used, a user who forces Mode A from Sydney or London would send 11 in the
  wrong season, and a bit-following watch on NYC would show +1 h.
  The device zone matters only for choosing the default mode (below) and for Mode B's offset.
- The watch applies its own home-city offset, so the user's watch home city must match their
  actual zone.
- Leave the watch's DST on AUTO.
- UX copy:
  > **Standard WWVB.** Sends real UTC, exactly as Fort Collins does. Set your watch's home city
  > to your own time zone (for example New York or Chicago) and leave daylight saving on
  > **Auto**. Your watch handles the rest.

### Mode B: "Match my phone" (default everywhere else; works anywhere)
- The user tells the app which US city the watch is set to (picker: New York -5, Chicago -6,
  Denver -7, Los Angeles -8, Anchorage -9, Honolulu -10). Default: **New York**. Remember the choice
  in localStorage.
- Encode a shifted instant so that the watch, after adding its fixed standard offset, shows the
  phone's local wall time:
  `E = nowUTC + deviceOffset(nowUTC) - watchStdOffset`
  (example: London in summer (+1), watch on LAX (-8): E = UTC + 9 h; watch shows E - 8 h = UTC + 1 h).
- **DST bits = 00 always.** The phone's DST is already included in deviceOffset.
- Every field (minute, hour, day-of-year, year, leap-year bit 55) is computed from **E**, not from
  true UTC. That includes the case where E falls on a different day or year than real UTC.
- The user must set the watch's DST to **STD / OFF** (not AUTO). This is needed because some newer
  Casio modules may apply their internal US rule table in AUTO (see §2).
- Side effects to state plainly: the watch's world-time/dual-time cities will be off by the shift.
  After the phone's own DST change, sync again.
- UX copy:
  > **Match my phone.** For use outside North America. Your watch only listens for WWVB when
  > its home city is a US city, so we send a signal that makes that city show *your* local time.
  > On your watch: set the home city to **New York** (or choose another below) and set daylight
  > saving to **Off / STD**. After your clocks change for summer or winter time, sync again.
  > World-time cities on the watch will be off while you use this mode.

### Rejected: "set the watch to UTC / zero-offset city"
- Casio and Citizen only listen for WWVB with US home cities. LON/UTC selects MSF/DCF77 or
  turns reception off. Citizen also excludes UTC from auto-DST. Do not offer this mode. At most,
  mention it in an FAQ ("Why not UTC?").

### Auto-selection (concrete predicate)
- Default to Mode A only if the device zone **behaves exactly like one of the six WWVB reference
  zones**: `offsetMin(device)` equals `offsetMin(ref)` at both Jan 1 and Jul 1 of the current
  year for some ref in America/New_York, America/Chicago, America/Denver, America/Los_Angeles,
  America/Anchorage, Pacific/Honolulu. Toronto and Vancouver pass. Phoenix, Mexico City, Halifax,
  St John's, Regina and everything outside North America go to Mode B. Phoenix in Mode B on DEN + STD is
  cleaner than "Mode A, but set STD". The Jan/Jul check could misjudge a zone whose
  transition dates differ from the US (e.g. pre-2007 tzdata, or a future rule split). This is acceptable
  because the user can switch.
- Pre-fill Mode B's watch-city picker with the reference city whose standard offset is nearest
  to the device's. The value does not matter for correctness, but it reduces surprise.
- Always let the user switch, and remember the choice.
- Mode A also covers a North American traveller whose watch is already set to home. Mode B covers
  everyone else and also a US user whose watch is "stuck" on a different US city.

## 4. Deriving bits 57/58 from the device IANA zone (Mode A)

Use offsets, not zone names. This handles the southern hemisphere, zones with no DST, and
"negative DST" zones (Europe/Dublin, Africa/Casablanca during Ramadan) without special cases.

```js
const TZ = Intl.DateTimeFormat().resolvedOptions().timeZone;

// UTC offset in minutes of `tz` at instant `ms`
function offsetMin(ms, tz = TZ) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  }).formatToParts(ms).map(x => [x.type, x.value]));
  const asUTC = Date.UTC(+p.year, p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
  return Math.round((asUTC - Math.floor(ms / 1000) * 1000) / 60000);
}

// DST in effect at instant ms? Standard offset = the smaller of Jan 1 / Jul 1 offsets
// (works for both hemispheres; equal offsets => zone has no DST => always false).
function isDST(ms, tz = TZ) {
  const y = new Date(ms).getUTCFullYear();
  const std = Math.min(offsetMin(Date.UTC(y, 0, 1), tz), offsetMin(Date.UTC(y, 6, 1), tz));
  return offsetMin(ms, tz) > std;
}

// Bits for the UTC day containing instant `utcMs` (true UTC in Mode A)
function dstBits(utcMs, tz = TZ) {
  const day0 = Math.floor(utcMs / 86400000) * 86400000;   // 00:00 UTC today
  const b58 = isDST(day0, tz) ? 1 : 0;                     // DST at start of UTC day
  const b57 = isDST(day0 + 86400000, tz) ? 1 : 0;          // DST at 24:00 UTC today
  return { b57, b58 };   // 00 none, 10 begins today, 11 in effect, 01 ends today
}
```

Notes:
- `24:00 UTC today` = `00:00 UTC tomorrow`. Sample exactly on that instant. US transitions happen
  at 07:00-10:00 UTC, so they are never on a UTC day boundary and there is no ambiguity.
- `timeZoneName: 'longOffset'` is a simpler way to get the offset in modern browsers. The
  formatToParts version works on older Safari. Both use the browser's own tzdata copy.
- Edge: a zone that changes its *standard* offset during the year can fool the Jan/Jul
  minimum. This is irrelevant in Mode A (North American zones) and not used in Mode B.
- Mode B does not need `dstBits`: bits are always 00. It only needs `offsetMin(nowUTC, deviceTZ)`.
- `isDST` with the device zone has one more use: showing "summer time" status in the UI.
- Sanity tests for the build: America/New_York 2026-03-08 -> 10, 2026-03-09 -> 11,
  2026-11-01 -> 01, 2026-11-02 -> 00; America/Phoenix any day -> 00;
  Australia/Sydney 2026-01-15 -> 11 (shown only to prove the function handles the southern
  hemisphere. Mode A never calls it with a non-US zone: it always passes America/New_York).
  **Verified 2026-12-19 in Node with this exact code:** all of the above pass, and so do
  Europe/Dublin July -> 11, Africa/Casablanca 2026-02-25 (Ramadan) -> 00, and
  America/Mexico_City July -> 00.

## 5. Other bits and summary table

| Field | Mode A | Mode B |
|---|---|---|
| Time/date (min, hour, DOY, year) | true UTC (NTP-corrected) | shifted instant E |
| Bit 55 leap year | from UTC year | from E's year |
| Bit 56 leap second warning | 0 | 0 |
| Bits 57/58 DST | US rule: dstBits(utc, 'America/New_York') | 00 |
| DUT1 sign/magnitude | +0.0 | +0.0 |
| Watch DST setting to tell the user | AUTO (STD where no DST) | STD / OFF |

## 6. Open risks

1. **AUTO-DST source on newer Casio modules is unconfirmed.** They may use the bits or an internal
   US table. Mode B avoids this by requiring STD. Mode A is correct either way for US zones.
   Confirm on the physical watch: sync in Mode A with bits forced to 11 in winter and see whether
   the watch shows DST.
2. **The rule that a WWVB home city is needed comes from Casio's table, Citizen U60 and Seiko 7B
   manuals.** Other modules may differ (for example, Casio modules that list ANC/HNL as fringe).
   The physical test settles it.
3. **Watches typically need DST bits stable over the frames they decode.** Do not let bits change
   mid-transmission. Compute once per minute from the frame's own instant.
4. Mode B makes world time on the watch wrong. Users must re-sync after the phone's DST change.
   If real WWVB is weakly receivable at night (fringe areas), the watch's auto-receive will reset
   it to real US time.
5. The Wikipedia claim "leap second abolished in 2026" is unverified. It has no effect: bit 56 = 0
   is correct regardless (IERS C72).
6. Device clock/timezone: the device's IANA zone is the source of truth for both modes. If the
   phone has automatic time zone off while travelling, results will be wrong. Show the detected zone
   and offset in the UI ("Your phone: Europe/London, UTC+1").
