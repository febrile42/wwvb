# WWVB legacy AM/PWM time code: frame reference

Research notes for the browser WWVB emulator. Every claim below comes from a NIST primary
source, quoted where the wording matters. Fetched 2026-12-19.

## Sources

| Tag | Document | URL |
|---|---|---|
| **SP432** | NIST SP 432, *NIST Time and Frequency Services*, 2002 ed. (Lombardi), Ch. 2, Table 2.3 and Fig. 2.6 | https://tf.nist.gov/general/pdf/1383.pdf |
| **SP250** | NIST SP 250-67, *NIST Time and Frequency Radio Stations: WWV, WWVH, and WWVB* (Jan 2005), pp. 60-62 | https://tf.nist.gov/general/pdf/1969.pdf |
| **SP960** | NIST SP 960-14, *WWVB Radio Controlled Clocks: Recommended Practices for Manufacturers and Consumers* (2009 ed.), §2, §6, §7 | https://tf.nist.gov/general/pdf/2422.pdf |
| **ENH** | Lowe, *Enhanced WWVB Broadcast Format*, Rev 1.01, 2013-11-06, Table 1, §4.3, §4.4 | https://www.nist.gov/document/nist-enhanced-wwvb-broadcast-format-101-2013-11-06pdf (Rev 1.0: https://tf.nist.gov/general/pdf/2705.pdf) |
| **WEB** | NIST "WWVB Time Code Format" page. It holds only the image `vb-time-code.jpg`, which is the same figure as SP432 Fig. 2.6. | https://www.nist.gov/pml/time-and-frequency-division/time-distribution/radio-station-wwvb/wwvb-time-code-format |

The 2013 ENH document adds phase modulation (BPSK). It states that the legacy AM/PWM code
is unchanged: "The new broadcast format maintains the modulation of the legacy broadcast
format (AM/PWM)". Consumer watches decode only the AM/PWM envelope. An audio or magnetic
emulator can produce only that envelope, so the PM layer does not matter for this project.
ENH Table 1 is still the most precise bit map, because it lists the legacy AM bits beside
the PM bits.

## 1. Per-second symbol (pulse-width modulation)

- Each second **starts with a power drop**. The falling edge is the on-time marker (OTM).
  SP250: "the downward or negative-going edge of each pulse indicates the beginning of each
  second. This negative-going edge is sometimes called the on-time marker, or OTM."
- The symbol value is set by **how long power stays reduced** before full power returns
  (SP432, SP250, SP960):

| Symbol | Reduced-power time | Full-power time (rest of the second) |
|---|---|---|
| `0` | 0.2 s (200 ms) | 0.8 s |
| `1` | 0.5 s (500 ms) | 0.5 s |
| Marker (`M`, P0-P5, Pr) | 0.8 s (800 ms) | 0.2 s |

- **Depth.** Older documents give 10 dB (SP432 2002, SP250 2005). SP960 (2009) gives
  **17 dB**: "reducing the power of the 60 kHz carrier frequency by 17 dB". ENH gives the
  amplitude ratio as "V_H / V_L ≈ 7", which is 20·log10(7) ≈ 16.9 dB. Use 17 dB (about 14 %
  of full amplitude during the low part) as the current value. ENH says that "an increase in
  the modulation factor" (with a power increase) was introduced "about a decade ago", i.e. in the mid-2000s. It does not give a dB figure.
- Emulator consequence: the low part is **not zero carrier**. Real WWVB keeps about 1/7
  amplitude. A receiver's AGC may expect some residual carrier, but full on/off keying also
  works with most envelope detectors. This is a design choice that needs testing.
- The hourly 45° carrier phase shift at minutes 10-15 (SP432, SP250) was **removed** in the
  2012/2013 format (ENH §2.1). It does not matter for AM receivers.

## 2. Markers and frame alignment

- There are **7 markers per frame**, at seconds **0, 9, 19, 29, 39, 49, 59**. All have the
  same 0.8 s low duration.
  - Seconds 9, 19, 29, 39, 49 are position markers **P1-P5**.
  - Second 59 is **P0**. Second 0 is the frame reference bit **Pr**. SP432 Table 2.3 says:
    "0 Frame Reference Bit, Pr ... 59 Frame Reference Bit, P0".
  - SP432: "The time code frame begins with a frame reference marker consisting of
    reference bits P0 and Pr. The on-time reference point of the time code frame is the
    leading edge of the reference bit Pr."
  - SP250: "The beginning of each minute is indicated by a frame reference marker consisting
    of two adjacent 800 ms position markers at seconds 59 and 0".
- **Two markers in a row (59 then 0)** are the only way a receiver finds the minute boundary.
  The emulator must reproduce them exactly. The falling edge at the start of the second
  marker (second 0) is the exact minute.

## 3. Which minute the frame describes

The frame describes **the UTC time at its own start**, that is, at the OTM of second 0 (Pr).
It does not describe the next minute.

- SP432 (Fig. 2.6 example): "The decoded UTC at the start of the frame is 2001, 258 days,
  18 hours, and 42 minutes."
- ENH §4.3: "The binary representation ... will appear within the one-minute frame that
  starts at that instance (i.e., the 21:30:00 UTC instance is announced after it has already
  occurred). This timing of the frame contents with respect to the beginning of the minute
  frame (the 'on time' mark at the beginning of the first second of the minute) is aligned
  with the convention defined in the legacy broadcast format."
- Consequence: a receiver finishes decoding at second 59 of the frame for minute M. It then
  sets HH:MM to M+1, at :00, on the next Pr falling edge. The emulator encodes
  `floor(now_utc to the minute)` for the frame that starts at that minute.
- **All fields are UTC.** The code carries no local time and no time-zone information. The
  watch adds its own zone offset, and adds +1 h when the DST bits tell it to (see §6).

## 4. Encoding rules

- BCD with weights 8-4-2-1, **MSB first** (SP432: "The most significant bit is sent first";
  SP250 Table 2.4).
- Minute 00-59 (2 BCD digits). Hour 00-23. Day of year 001-366, where 1 January = 001
  (3 digits). Year 00-99, the last two digits only (SP432).
- **Unused/reserved bits are 0.** SP432: "Unused bits are set to 0." ENH: "Bits 4, 14, 24, 34,
  44 and 54 in the legacy AM system were historically reserved for future use, but have been
  set permanently to 0". ENH Table 1 also shows 10, 11, 20, 21 and 35 as constant 0.
  A 0 is a 0.2 s low pulse. It is never "no pulse": every second has a falling edge.
- **DUT1 (UT1 − UTC).** Sign is at seconds 36-38. Magnitude is at 40-43, BCD in 0.1 s steps,
  range ±0.9 s (SP250).
  - SP432: "If 1 bits are sent at seconds 36 and 38, the UT1 correction is positive. If a 1
    bit is sent at second 37, the UT1 correction is negative." The NIST figure labels them
    ADD / SUB / ADD. Positive = `1 0 1`. Negative = `0 1 0`.
  - Sources do not say which sign goes with DUT1 = 0.0. Recommendation: send `1 0 1` (+) with
    magnitude 0. This is never `000`, so a strict decoder that checks the sign pattern still
    passes. Consumer watches ignore DUT1. Optional: take the current value from IERS
    Bulletin D.
- **Bit 55, leap-year indicator (LYI).** 1 if the current year is a leap year. SP432: "set to
  1 during each leap year after January 1 but before February 29. It is set back to 0 on
  January 1 of the year following the leap year." SP250: "usually sometime in January".
  An emulator should set it for the **whole** leap year (Gregorian rule). That matches the
  station after its January update, and the day-of-year field needs it to be correct after
  28 February. SP960 §7.B: clocks "must decode the leap year indicator".
- **Bit 56, leap-second warning (LSW).** SP432: "If this bit is high, it indicates that a
  leap second will be added to UTC at the end of the current month. The bit is set to 1 near
  the start of the month ... set to 0 immediately after the leap second insertion." SP960
  §7.A gives the same. No leap second has been inserted since 2016-12-31. Emulator: **send 0**
  unless an IERS Bulletin C announcement says otherwise; it is not worth automating.
  - For reference (ENH §4.4): in a 61-second minute (23:59 UTC), "bit 59 [is] repeated (a
    marker in the legacy broadcast ...)". That gives markers at 59 and 60, then Pr at 0 of
    the next minute, which is three markers in a row.

## 5. Full 60-second table

`M` = marker (0.8 s low). Reduced power always begins at the start of the second.

| Sec | Content | Weight | | Sec | Content | Weight |
|---|---|---|---|---|---|---|
| 0 | **Pr** frame reference marker (OTM = minute start) | M | | 30 | Day of year | 8 |
| 1 | Minutes | 40 | | 31 | Day of year | 4 |
| 2 | Minutes | 20 | | 32 | Day of year | 2 |
| 3 | Minutes | 10 | | 33 | Day of year | 1 |
| 4 | Unused, always 0 | – | | 34 | Unused, always 0 | – |
| 5 | Minutes | 8 | | 35 | Unused, always 0 | – |
| 6 | Minutes | 4 | | 36 | DUT1 sign "+" (ADD) | – |
| 7 | Minutes | 2 | | 37 | DUT1 sign "−" (SUB) | – |
| 8 | Minutes | 1 | | 38 | DUT1 sign "+" (ADD) | – |
| 9 | **P1** position marker | M | | 39 | **P4** position marker | M |
| 10 | Unused, always 0 | – | | 40 | DUT1 magnitude | 0.8 s |
| 11 | Unused, always 0 | – | | 41 | DUT1 magnitude | 0.4 s |
| 12 | Hours | 20 | | 42 | DUT1 magnitude | 0.2 s |
| 13 | Hours | 10 | | 43 | DUT1 magnitude | 0.1 s |
| 14 | Unused, always 0 | – | | 44 | Unused, always 0 | – |
| 15 | Hours | 8 | | 45 | Year | 80 |
| 16 | Hours | 4 | | 46 | Year | 40 |
| 17 | Hours | 2 | | 47 | Year | 20 |
| 18 | Hours | 1 | | 48 | Year | 10 |
| 19 | **P2** position marker | M | | 49 | **P5** position marker | M |
| 20 | Unused, always 0 | – | | 50 | Year | 8 |
| 21 | Unused, always 0 | – | | 51 | Year | 4 |
| 22 | Day of year | 200 | | 52 | Year | 2 |
| 23 | Day of year | 100 | | 53 | Year | 1 |
| 24 | Unused, always 0 | – | | 54 | Unused, always 0 | – |
| 25 | Day of year | 80 | | 55 | Leap-year indicator (LYI) | – |
| 26 | Day of year | 40 | | 56 | Leap-second warning (LSW) | – |
| 27 | Day of year | 20 | | 57 | DST bit "DST[1]": DST status at **24:00 UTC** (end of the current UTC day) | – |
| 28 | Day of year | 10 | | 58 | DST bit "DST[0]": DST status at **00:00 UTC** (start of the current UTC day) | – |
| 29 | **P3** position marker | M | | 59 | **P0** position marker (first half of the frame reference) | M |

Sources: SP432 Table 2.3; ENH Table 1 (row "Legacy AM/PWM"). They agree bit for bit. ENH
names 57 = `DST[1]` and 58 = `DST[0]`.

## 6. DST bits 57 and 58: exact semantics

Primary text:

- SP432: "When ST is in effect, bits 57 and 58 are set to 0. When DST is in effect, bits 57
  and 58 are set to 1. On the day of a change from ST to DST bit 57 changes from 0 to 1 at
  0000 UTC, and bit 58 changes from 0 to 1 exactly 24 hours later. On the day of a change
  from DST back to ST bit 57 changes from 1 to 0 at 0000 UTC, and bit 58 changes from 1 to 0
  exactly 24 hours later."
- SP250 says the same thing in other words.
- ENH §4.4 (the PM `dst_on` bits) is "in alignment with the corresponding 2-bit indication of
  the legacy AM/PWM broadcast format". It explains why there are two bits: "since 00:00 UTC
  occurs a few hours before midnight in all time zones in the United States, and the DST
  transitions are to be implemented after midnight, the transitions ... occur a number of
  hours before the time at which the transition is to be implemented".

So bit 57 changes first, at 00:00 UTC on the transition Sunday (UTC date). In effect, bit 57
tells whether DST is in effect at the **end** of today's UTC date (24:00 UTC). Bit 58 lags by
24 hours, so it tells whether DST was in effect at the **start** of today's UTC date
(00:00 UTC).

| Bit 57 | Bit 58 | Meaning (from the ENH Table 5 wording, which is the same as the legacy meaning) | Watch action |
|---|---|---|---|
| 0 | 0 | Standard time in effect | local = UTC + zone offset |
| 1 | 0 | **DST starts today** | stay on ST; go forward +1 h at the next **02:00 local standard time** |
| 1 | 1 | DST in effect | local = UTC + zone offset + 1 h |
| 0 | 1 | **DST ends today** | stay on DST; go back 1 h at the next **02:00 local daylight time** (01:00 ST) |

**How watches switch at 2 a.m. local.** SP960 §6.A says clocks "should advance one hour at
2 a.m. local time on the second Sunday of March ... and move back one hour at 2 a.m. local
time on the first Sunday of November", and "must properly interpret the information in the
time code ... so the transition takes place at exactly 2 a.m. local time. Special attention
to the DST code is required ... as some manufacturers have misinterpreted the code."

The "today" flag is first seen at 00:00 UTC Sunday. That is still Saturday evening in every
US zone (19:00 EST, 16:00 PST, 15:00 AKST). It stays until 00:00 UTC Monday, which is after
02:00 local Sunday in every US zone. So "apply at the next 02:00 local while 57≠58" always
lands on Sunday 02:00. ENH warns against the naive design: a receiver that applies the new
state as soon as it sees it, Saturday evening, "might incorrectly apply the DST time change
a few hours" early. Zones that do not observe DST (Arizona, Hawaii, territories) use a DST
on/off setting on the clock (SP960 §6.B). The bits are the same for everyone.

**Emulator rule.** Compute this from the **UTC date** `D` of the frame start, with the
**US federal rule**. The device's local zone is not used. Since 2007 the rule is: DST starts
on the 2nd Sunday of March and ends on the 1st Sunday of November (SP960 §6.A):

```
start = 2nd Sunday of March (D.year); end = 1st Sunday of November (D.year)   // calendar dates
bit57 = (start <= D && D <  end) ? 1 : 0     // DST at 24:00 UTC of D
bit58 = (start <  D && D <= end) ? 1 : 0     // DST at 00:00 UTC of D
```

This rule follows SP432 exactly: 57 changes at 00:00 UTC on the transition day, and 58
changes 24 h later. Checked dates: 2026 runs Mar 8 → Nov 1; 2027 runs Mar 14 → Nov 7.

The US rule should be hard-coded. It should not come from the phone's Intl/time-zone
data: WWVB always sends the US schedule, whatever the listener's location (SP960 §6.A:
receivers outside the US "would be wrong at certain times of the year"). An option to
override the rule could be added later in case Congress changes it. SP960 notes changes in
1986 and 2007.

## 7. Worked frames (checked with a throwaway reference encoder)

Groups of 10 seconds (0-9, 10-19, …). `M` = marker.

```
2001-258 18:42 UTC, DUT1 −0.7  (SP432 Fig. 2.6 example; DST in effect → 57/58 = 1 1)
  M10000010M 000101000M 001000101M 100000010M 011100000M 000100011M
2026-03-07 23:59 UTC (Sat; ST)                      57/58 = 0 0
  M10101001M 001000011M 000000110M 011000101M 000000010M 011000000M
2026-03-08 00:00 UTC (DST-start Sunday, UTC date)   57/58 = 1 0
  M00000000M 000000000M 000000110M 011100101M 000000010M 011000010M
2026-03-09 00:00 UTC                                 57/58 = 1 1
2026-11-01 06:30 UTC (DST-end Sunday)                57/58 = 0 1
  M01100000M 000000110M 001100000M 010100101M 000000010M 011000001M
2026-11-02 00:00 UTC                                 57/58 = 0 0
2026-12-19 17:05 UTC                                 57/58 = 0 0
  M00000101M 000100111M 001100101M 001100101M 000000010M 011000000M
```

The 2001 example frame matches the minutes, hours, day, DUT1 and year groups in the SP432
figure. The pulse-by-pulse image in WEB is too small to check each bit visually.

## 8. Implications for the emulator (summary)

1. Every second starts with a falling edge at UTC :ss.000. Hold low for 200, 500 or 800 ms,
   then go high for the rest of the second. Timing accuracy matters mostly for the edge
   (start of second). The watch measures widths with wide tolerances. Those tolerances are
   not given in these docs and are vendor-specific.
2. The frame for minute M starts at M:00.000 UTC and encodes M. Pr is at second 0 and P0
   at second 59.
3. Send UTC, not local time. The watch's home-city/zone setting turns it into local time.
4. Bits 57/58 come from the US rule on the UTC date, as given above. LYI follows the
   Gregorian rule for the whole year. LSW = 0. DUT1 = `+0.0` (`101` / `0000`) unless real
   data is wired in. All reserved bits = 0.
5. A watch needs **at least 2 full frames** (SP960: "it usually takes at least two minutes to
   synchronize"). Many watches need 3 or more matching frames. Plan for a session of about
   3-6 minutes.

## Open questions and risks (not answered by these sources)

- **Pulse-width tolerances** that consumer watch chipsets accept are not in NIST documents.
  The exact durations above are the target. Audio-path latency or jitter on a phone could
  move edges by tens of ms. That is probably acceptable for widths (300 ms separate the
  classes), but every ms of constant delay shifts the set time by the same amount.
- **Modulation depth**: real WWVB is 17 dB down, not off. It is not known whether specific
  watch receivers (e.g. Casio's) need a residual carrier in the low part.
- **DUT1 = 0 sign pattern**: not specified. `101` is a safe guess. Watches ignore it.
- **Non-US users**: WWVB always sends the US DST schedule. A multiband watch usually
  chooses the station from its home-city setting. A watch set to a non-US city may not
  try to receive WWVB at all, and the DST it applies comes from the WWVB bits plus
  the watch's own settings. This is vendor behaviour, not NIST, and other research tracks
  should check it.
- **Leap seconds**: the CGPM plans to discontinue them. None have occurred since 2016. LSW
  is hard-coded to 0, which is low risk.
